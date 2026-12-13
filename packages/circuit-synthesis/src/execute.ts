/**
 * @veriboard/circuit-synthesis/execute
 * Three-step headless JLCEDA Pro synthesis execution engine:
 * 1. Phase 1 (`PHASE1_PLACE_AND_READBACK_JS`, `maxColdStartRetries: 0`, `300s`):
 *    Schematic synthesis -> `ensureSchAllDocsConsistent` -> PCB outline + `importChanges` + initial placement -> live pad readback.
 * 2. Phase 2a (`PHASE2A_SNAP_AND_READBACK_JS`, `maxColdStartRetries: 0`, `90s`):
 *    Explicit SCH -> PCB canvas warmup (`2000ms`), pad-relative decoupling snapping, live pose + pad-to-pad E06 readback,
 *    followed by **pre-route** Node-side board-margin, collision, and 2.6mm ring geometry verification!
 * 3. Phase 2b (`PHASE2B_ROUTE_DRC_AND_PERSIST_JS`, `maxColdStartRetries: 0`, `420s` / `540s`):
 *    Topology-aware dual-engine auto-routing (`COMPLETION` for USB-C `C165948`; `ULTRA_FAST -> COMPLETION` for non-USB)
 *    with exception-safe status polling + cooperative `cancelAutoJob` confirmation, shared `readNativePcbCheck()`,
 *    active-tab SCH DRC, and result-checked `ensureProjectPersistReady`.
 */

import { WIDTH_EPS_MIL } from "../../contract-ir/src/index.ts";
import {
  READ_FINITE_STATE_JS_FN,
  READ_NATIVE_PCB_CHECK_JS_FN,
  verifyStrictNativePcb,
  type LcedaCliAdapter,
  type NativePcbCheck,
} from "../../jlc-adapter/src/index.ts";
import {
  BOARD_EDGE_MARGIN_MM,
  centerFromAnchor,
  DECOUPLING_MATE_CLEARANCE_MM,
  DECOUPLING_RING_MM,
  inflate,
  insideBoard,
  isGroundNetName,
  mmToMil,
  overlaps,
  rotatedSize,
  rotatePcbVector,
  solveDecouplingSnap,
  type Point2D,
  type Rect,
} from "../../placement/src/index.ts";
import type { CompiledSynthesisPlan, RoutingProfile } from "./index.ts";

export interface SynthesisSelfCheckResult {
  engineUsed: RoutingProfile;
  routeAttempts?: number;
  routeDurationMs: number;
  ratlines: number;
  pcbDrc: number;
  schDrc: number;
  nativePcb: NativePcbCheck;
  e06Passed: boolean;
  postSnapGeometryPassed: boolean;
  powerWidthPassed: boolean;
  netBindingsPassed: boolean;
  missingNetBindings: string[];
  powerWidthFailures: string[];
  unsnapped: string[];
  importedComponentCount: number;
  importedNetPadCount: number;
  maxSnappedPowerPadDistMm: number;
  pcbDrcSample?: unknown[];
  schDrcSample?: unknown[];
  converged: boolean;
}

export interface ExecutePlanOutput {
  plan: CompiledSynthesisPlan;
  projectsRoot: string;
  projectDir: string;
  eprj3Path: string;
  routeStatus: unknown;
  selfCheck: SynthesisSelfCheckResult;
}

interface PcbPadReadback {
  padNumber: string;
  net: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
}

interface PcbComponentReadback {
  x: number;
  y: number;
  rotation: number;
  layer: number;
  pads: PcbPadReadback[];
}

interface Phase1Output {
  projUuid: string;
  pageUuid: string;
  pcbUuid: string;
  projectsRoot: string;
  projectDir: string;
  eprj3Path: string;
  pcbReadback: Record<string, PcbComponentReadback>;
}

interface Phase2aSnapOutput {
  measuredMaxE06Mm: number;
  postSnapComponents: Record<string, PcbComponentReadback>;
}

interface Phase2TraceSegment {
  net: string;
  layer: number;
  width: number;
}

interface Phase2bRouteOutput {
  engineUsed: RoutingProfile;
  routeAttempts: number;
  routeDurationMs: number;
  routeStatus: unknown;
  nativePcb: NativePcbCheck;
  schDrc: number;
  schDrcSample: unknown[];
  postRoutePowerTraces: Phase2TraceSegment[];
}

export function isUnconfirmedLifecycleError(msg: string): boolean {
  return (
    msg.includes("AUTO_ROUTE_CANCEL_UNCONFIRMED") ||
    msg.includes("AUTO_ROUTE_START_UNCONFIRMED") ||
    msg.includes("AUTO_ROUTE_NO_JOB_ID") ||
    msg.includes("lceda-pro CLI timed out")
  );
}

/**
 * Injectable headless JS helpers for bounded auto-routing job lifecycle, power-trace width verification,
 * post-snap pose/E06 verification, and dual-engine profile execution.
 * Exported so unit tests execute the literal headless JS logic against deterministic mocks.
 */
export const HEADLESS_PHASE2_HELPERS_JS = `
const WIDTH_EPS_MIL = ${WIDTH_EPS_MIL};
${READ_FINITE_STATE_JS_FN}
function isAutoJobTerminal(s) {
  return s != null && (s.state === 'completed' || s.state === 'failed' || s.state === 'canceled');
}

async function runBoundedAutoRouteJob(pcbDoc, props, maxSeconds) {
  const t0 = Date.now();
  const deadline = t0 + maxSeconds * 1000;
  let started;
  try {
    started = await pcbDoc.startAutoRouting(props);
  } catch (e) {
    throw new Error('AUTO_ROUTE_START_UNCONFIRMED: ' + String(e));
  }
  const id = started?.jobId;
  if (!id) throw new Error('AUTO_ROUTE_NO_JOB_ID');

  let missing = 0;
  let reason = 'deadline';
  try {
    while (Date.now() < deadline) {
      const st = await pcbDoc.getAutoJobStatus(id);
      if (isAutoJobTerminal(st))
        return { status: st, durationMs: Date.now() - t0 };
      missing = st == null ? missing + 1 : 0;
      if (missing >= 3) { reason = 'missing_status'; break; }
      await waitMs(1000);
    }
  } catch (e) {
    reason = 'poll_error: ' + String(e);
  }

  let cancelError = '';
  try {
    await pcbDoc.cancelAutoJob(id);
  } catch (e) {
    cancelError = String(e);
  }

  const until = Date.now() + 20000;
  while (Date.now() < until) {
    try {
      const st = await pcbDoc.getAutoJobStatus(id);
      if (isAutoJobTerminal(st)) {
        return {
          status: { ...st, cancelRequested: true, reason },
          durationMs: Date.now() - t0,
        };
      }
      await waitMs(1000);
    } catch (e) {
      cancelError = String(e);
      try { await waitMs(1000); } catch (_) { break; }
    }
  }
  throw new Error('AUTO_ROUTE_CANCEL_UNCONFIRMED: jobId=' +
    id + ' reason=' + reason + ' error=' + cancelError);
}

function checkPowerTraceWidthsInJs(rawLines, requiredPowerWidthsMil) {
  const powerNetNames = Object.keys(requiredPowerWidthsMil || {});
  const powerNetSet = new Set(powerNetNames);
  const postRoutePowerTraces = [];
  for (const ln of rawLines) {
    const net = String(ln.getState_Net ? (ln.getState_Net() || '') : '');
    if (!powerNetSet.has(net)) continue;
    const layer = readFiniteState(ln, 'getState_Layer', net + '.layer');
    const width = readFiniteState(ln, 'getState_LineWidth', net + '.width');
    if (width <= 0) {
      throw new Error('PCB_LINE_GEOMETRY_INVALID: non-positive width on ' + net);
    }
    postRoutePowerTraces.push({ net, layer, width });
  }

  let passed = true;
  for (const railNet of powerNetNames) {
    const reqMil = Number(requiredPowerWidthsMil[railNet]);
    if (!Number.isFinite(reqMil) || reqMil <= 0) {
      passed = false;
      continue;
    }
    const segs = postRoutePowerTraces.filter((t) => t.net === railNet && (t.layer === 1 || t.layer === 2));
    if (segs.length === 0 || segs.some((t) => t.width + WIDTH_EPS_MIL < reqMil)) {
      passed = false;
    }
  }
  return { passed, postRoutePowerTraces };
}

function verifyPostSnapPoseAndE06InJs(postSnapComponents, capMap, decouplingSnaps) {
  const angleDelta = (a, b) => Math.abs((((a - b + 180) % 360) + 360) % 360 - 180);
  for (const des of Object.keys(capMap)) {
    const comp = postSnapComponents[des];
    const target = capMap[des];
    if (!comp) {
      throw new Error('DECOUPLING_POSE_MISMATCH: missing component ' + des);
    }
    const dx = Math.abs(comp.x - target.xMil);
    const dy = Math.abs(comp.y - target.yMil);
    if (
      ![dx, dy, comp.rotation, comp.layer].every(Number.isFinite) ||
      dx > 0.05 ||
      dy > 0.05 ||
      angleDelta(comp.rotation, target.rotationDeg) > 0.001 ||
      comp.layer !== 1
    ) {
      throw new Error('DECOUPLING_POSE_MISMATCH: ' + des);
    }
  }

  let measuredMaxE06Mm = 0;
  for (const snap of decouplingSnaps || []) {
    const icComp = postSnapComponents[snap.icDesignator];
    const capComp = postSnapComponents[snap.capDesignator];
    const icPad = icComp?.pads?.find((p) => p.padNumber === String(snap.icPowerPadNumber));
    const capPad = capComp?.pads?.find((p) => p.padNumber === String(snap.capPowerPadNumber));
    if (!icPad || !capPad || !Number.isFinite(icPad.x) || !Number.isFinite(icPad.y) || !Number.isFinite(capPad.x) || !Number.isFinite(capPad.y)) {
      throw new Error('E06_READBACK_MISMATCH: missing or non-finite pad on ' + snap.capDesignator);
    }
    const actualMm = Math.hypot(capPad.x - icPad.x, capPad.y - icPad.y) * 0.0254;
    if (!Number.isFinite(actualMm) || actualMm > Number(snap.maxE06Mm) + 0.001) {
      throw new Error(
        'E06_READBACK_MISMATCH: ' +
          snap.capDesignator +
          ' actual=' +
          actualMm.toFixed(3) +
          'mm > ' +
          snap.maxE06Mm +
          'mm'
      );
    }
    if (actualMm > measuredMaxE06Mm) {
      measuredMaxE06Mm = actualMm;
    }
  }
  return Number(measuredMaxE06Mm.toFixed(3));
}

async function readSettledWidthCheck() {
  let consecutive = 0;
  let last = null;
  for (const delay of [200, 350, 600, 1000]) {
    await waitMs(delay);
    last = await readNativePcbCheck();
    consecutive = last.passed ? consecutive + 1 : 0;
    if (consecutive >= 2) return { stable: true, last };
  }
  return { stable: false, last };
}

async function readStableNative() {
  const { stable, last } = await readSettledWidthCheck();
  return stable ? last : { ...last, passed: false };
}

async function runDualEngineProfileLoop(pcbDoc, lineApi, viaApi, routingProfile, routeClasses, requiredPowerWidthsMil, strictEdit = false) {
  function buildEngineProps(profile) {
    if (profile === 'completion') {
      return {
        optimization: 1,
        existingPrimitiveMode: 'remove',
      };
    }
    return {
      optimization: 2,
      existingPrimitiveMode: 'remove',
      engineConfig: {
        rules: {
          clearance: 6.15,
          padClearance: 6.15,
          viaPadGap: 6.2,
          holeToHole: 12.2,
          edge: 12.2,
        },
        classes: routeClasses,
      },
    };
  }

  const profilesToRun = routingProfile === 'completion'
    ? ['completion', 'completion', 'completion']
    : (strictEdit ? ['ultra_fast', 'completion', 'completion'] : ['ultra_fast', 'completion']);
  let engineUsed = profilesToRun[0];
  let routeAttempts = 0;
  let routeStatus = null;
  let routeDurationMs = 0;
  let nativePcb = null;
  let postRoutePowerTraces = [];

  for (let pIdx = 0; pIdx < profilesToRun.length; pIdx++) {
    routeAttempts = pIdx + 1;
    const prof = profilesToRun[pIdx];
    if (pIdx > 0) {
      if (await pcbDoc.clearRouting('all') !== true) {
        throw new Error('CLEAR_ROUTING_REJECTED');
      }
      await waitMs(600);
      const remLines = await lineApi.getAll();
      const remVias = await viaApi.getAll();
      if (!Array.isArray(remLines) || !Array.isArray(remVias)) {
        throw new Error('CLEAR_ROUTING_READBACK_UNAVAILABLE');
      }
      const copperLines = remLines.filter((ln) => {
        const lyr = Number(ln.getState_Layer ? ln.getState_Layer() : NaN);
        return lyr === 1 || lyr === 2;
      });
      if (copperLines.length > 0 || remVias.length > 0) {
        throw new Error('CLEAR_ROUTING_INCOMPLETE: copperLines=' + copperLines.length + ' vias=' + remVias.length);
      }
    }

    const budgetSec = prof === 'completion' ? 180 : 90;
    const jobRes = await runBoundedAutoRouteJob(pcbDoc, buildEngineProps(prof), budgetSec);
    engineUsed = prof;
    routeStatus = jobRes.status?.cancelRequested
      ? { ...jobRes.status, state: 'canceled', terminalState: jobRes.status.state }
      : jobRes.status;
    routeDurationMs += jobRes.durationMs;
    await waitMs(1200);

    nativePcb = await readStableNative();
    if (strictEdit && routeStatus?.state === 'completed' && nativePcb.passed) {
      try {
        for (const [net, minimumMil] of Object.entries(requiredPowerWidthsMil)) {
          await applyRailPolicy({ net, minimumMil, targetMil: minimumMil });
        }
        nativePcb = await readStableNative();
      } catch (err) {
        const reason = String(err?.message || err);
        const retryable = /^(RAIL_HARD_WIDTH_FAILED|RAIL_GEOMETRY_INCOMPLETE|EMPTY_POWER_RAIL):/.test(reason);
        if (!retryable || pIdx + 1 >= profilesToRun.length) throw err;
        console.warn('STRICT_RAIL_RETRY:' + prof + ':' + reason);
        continue;
      }
    }
    const rawLines = await lineApi.getAll();
    if (!Array.isArray(rawLines)) {
      throw new Error('PCB_LINES_UNAVAILABLE');
    }
    const widthCheck = checkPowerTraceWidthsInJs(rawLines, requiredPowerWidthsMil);
    postRoutePowerTraces = widthCheck.postRoutePowerTraces;

    if (routeStatus?.state === 'completed' && nativePcb.passed && widthCheck.passed) {
      break;
    }
  }

  return {
    engineUsed,
    routeAttempts,
    routeStatus,
    routeDurationMs,
    nativePcb,
    postRoutePowerTraces,
  };
}
`;

export const BARRIER_HELPERS_JS = `
async function ensureSchAllDocsConsistent(timeoutMs) {
  if (typeof eda.sch_Document?.waitForAllDocsConsistent !== 'function') {
    throw new Error('SCH_CONSISTENCY_BARRIER_API_MISSING');
  }
  let lastRes = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    lastRes = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs });
    if (lastRes?.ok === true) return;
    await waitMs(1000);
  }
  throw new Error('SCH_CONSISTENCY_BARRIER_FAILED: ' + JSON.stringify(lastRes));
}

async function ensureProjectPersistReady(projectId) {
  if (typeof eda.sch_SourceDocument?.waitForPersistReady !== 'function') {
    throw new Error('PERSIST_BARRIER_API_MISSING');
  }
  let lastRes = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    lastRes = await eda.sch_SourceDocument.waitForPersistReady({ projectId });
    if (lastRes?.ok === true) return;
    await waitMs(1000);
  }
  throw new Error('PERSIST_BARRIER_FAILED: ' + JSON.stringify(lastRes));
}
`;

const PHASE1_PLACE_AND_READBACK_JS = `
const plan = __CLI__.args.plan;

function waitMs(ms) {
  return new Promise((resolve) => {
    eda.sys_Timer.setTimeoutTimer('vb-p1-' + Math.random(), ms, resolve);
  });
}

${BARRIER_HELPERS_JS}
${READ_FINITE_STATE_JS_FN}

async function attachAlignedNetPort(pinInfo, netName) {
  let isHorizontal;
  if (Math.abs(pinInfo.dx) < 5) {
    isHorizontal = false;
  } else if (Math.abs(pinInfo.dy) < 5 || (pinInfo.sameXCount ?? 0) > (pinInfo.sameYCount ?? 0)) {
    isHorizontal = true;
  } else if ((pinInfo.sameYCount ?? 0) > (pinInfo.sameXCount ?? 0)) {
    isHorizontal = false;
  } else {
    isHorizontal = Math.abs(pinInfo.dx) >= Math.abs(pinInfo.dy);
  }
  const rot = isHorizontal ? (pinInfo.dx > 0 ? 0 : 180) : (pinInfo.dy >= 0 ? 90 : 270);
  const endX = isHorizontal ? pinInfo.x + (pinInfo.dx > 0 ? 20 : -20) : pinInfo.x;
  const endY = isHorizontal ? pinInfo.y : pinInfo.y + (pinInfo.dy >= 0 ? 20 : -20);

  const port = await eda.sch_PrimitiveComponent.createNetPort('BI', netName, endX, endY, rot, false);
  const portPins = await port.getAllPins();
  if (portPins?.[0]) {
    const errX = Number(portPins[0].getState_X()) - endX;
    const errY = Number(portPins[0].getState_Y()) - endY;
    if (errX !== 0 || errY !== 0) {
      const pAsync = port.toAsync();
      pAsync.setState_X(endX - errX);
      pAsync.setState_Y(endY - errY);
      await pAsync.done();
    }
  }
  await eda.sch_PrimitiveWire.create([[pinInfo.x, pinInfo.y, endX, endY]]);
}

let sysLibReady = '';
for (let libTry = 0; libTry < 8; libTry++) {
  sysLibReady = String((await eda.lib_LibrariesList.getSystemLibraryUuid().catch(() => '')) || '');
  if (sysLibReady.length >= 16) break;
  await waitMs(600);
}
if (sysLibReady.length < 16) {
  throw new Error('READINESS_TIMEOUT: system library UUID unavailable after 8 retries');
}

const projUuid = await eda.dmt_Project.createProject(
  plan.projectSlug,
  plan.projectSlug,
  undefined,
  undefined,
  'VeriBoard Contract-Driven Synthesis: ' + plan.projectSlug,
  undefined,
  'eprj3'
);
await eda.dmt_Project.openProject(projUuid);
await eda.dmt_Project.waitForReady();
await waitMs(1500);

let projectsPaths = await eda.sys_FileSystem.getProjectsPaths().catch(() => []);
let pages = await eda.dmt_Schematic.getAllSchematicPagesInfo().catch(() => []);
if (!pages || pages.length === 0) {
  await eda.dmt_Board.createBoard();
  await eda.dmt_Project.waitForReady();
  await waitMs(1500);
  pages = await eda.dmt_Schematic.getAllSchematicPagesInfo().catch(() => []);
}
let pcbs = await eda.dmt_Pcb.getAllPcbsInfo().catch(() => []);

for (let retry = 0; retry < 3; retry++) {
  if (
    Array.isArray(projectsPaths) &&
    projectsPaths.length > 0 &&
    Array.isArray(pages) &&
    pages.length > 0 &&
    Array.isArray(pcbs) &&
    pcbs.length > 0
  ) {
    break;
  }
  await eda.dmt_Project.waitForReady().catch(() => null);
  await waitMs(1500);
  projectsPaths = await eda.sys_FileSystem.getProjectsPaths().catch(() => []);
  pages = await eda.dmt_Schematic.getAllSchematicPagesInfo().catch(() => []);
  pcbs = await eda.dmt_Pcb.getAllPcbsInfo().catch(() => []);
}

if (!projectsPaths?.[0] || !pages?.[0]?.uuid || !pcbs?.[0]?.uuid) {
  throw new Error('READINESS_TIMEOUT: project pages/pcbs/projectsPaths empty after 3 retries');
}

const projectsRoot = String(projectsPaths[0]).replace(/\\\\/g, '/');
const pageUuid = pages[0].uuid;
const pcbUuid = pcbs[0].uuid;

const schTab = await eda.dmt_EditorControl.openDocument(pageUuid);
await eda.dmt_EditorControl.waitForDocumentReady(schTab, 30000);
await waitMs(1500);

if (typeof eda.dmt_Schematic.modifySchematicPageTitleBlock !== 'function') {
  throw new Error('SCH_TITLE_BLOCK_API_MISSING');
}

const titleResult = await eda.dmt_Schematic.modifySchematicPageTitleBlock(
  true,
  { Size: { showTitle: false, showValue: false, value: 'A1' } }
);
if (titleResult === false) {
  throw new Error('SCH_TITLE_BLOCK_UPDATE_REJECTED');
}
await ensureSchAllDocsConsistent(30000);

const pinLookup = {};
for (const slot of plan.schematicSlots) {
  const libRef = {
    libraryType: '3',
    libraryUuid: slot.libraryUuid,
    uuid: slot.deviceUuid,
  };
  let c = null;
  let lastCreateErr = null;
  for (let createTry = 0; createTry < 3; createTry++) {
    try {
      c = await eda.sch_PrimitiveComponent.create(
        libRef,
        slot.x,
        slot.y,
        undefined,
        slot.rotation,
        false,
        true,
        true
      );
      if (c && typeof c.getState_PrimitiveId === 'function') break;
    } catch (e) {
      lastCreateErr = e;
    }
    await waitMs(700);
  }
  if (!c || typeof c.getState_PrimitiveId !== 'function') {
    throw new Error(
      'SCH_CREATE_FAILED: ' +
        slot.designator +
        (lastCreateErr ? ' (' + String(lastCreateErr?.message || lastCreateErr) + ')' : '')
    );
  }
  const pid = c.getState_PrimitiveId();
  let fetched = await eda.sch_PrimitiveComponent.get(pid).catch(() => null);
  if (!fetched) {
    await waitMs(300);
    fetched = await eda.sch_PrimitiveComponent.get(pid).catch(() => null);
  }
  const pre =
    (fetched && typeof fetched.getState_OtherProperty === 'function'
      ? fetched.getState_OtherProperty()
      : typeof c.getState_OtherProperty === 'function'
        ? c.getState_OtherProperty()
        : null) || {};
  const nativeNominal =
    plan.nativeCapValueByDesignator?.[slot.designator];

  const preserveNative =
    typeof nativeNominal === 'string' &&
    nativeNominal.length > 0 &&
    typeof pre['Value'] === 'string' &&
    pre['Value'] === nativeNominal;

  if (preserveNative) {
    await eda.sch_PrimitiveComponent.modify(pid, {
      designator: slot.designator,
    });
  } else {
    await eda.sch_PrimitiveComponent.modify(pid, {
      designator: slot.designator,
      otherProperty: { ...pre, Value: slot.valueText },
    });
  }

  const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
  if (!Array.isArray(pins)) {
    throw new Error('SCH_PINS_UNAVAILABLE: ' + slot.designator);
  }
  const rawPinCoords = pins.map((p) => {
    const num = String(p.getState_PinNumber());
    return {
      p,
      num,
      x: readFiniteState(p, 'getState_X', slot.designator + '.' + num + '.x'),
      y: readFiniteState(p, 'getState_Y', slot.designator + '.' + num + '.y'),
    };
  });
  pinLookup[slot.designator] = {};
  for (const item of rawPinCoords) {
    const sameXCount = rawPinCoords.filter((o) => Math.abs(o.x - item.x) < 1).length;
    const sameYCount = rawPinCoords.filter((o) => Math.abs(o.y - item.y) < 1).length;
    pinLookup[slot.designator][item.num] = {
      pinObj: item.p,
      x: item.x,
      y: item.y,
      dx: item.x - slot.x,
      dy: item.y - slot.y,
      sameXCount,
      sameYCount,
    };
  }
}

const boundPinKeys = new Set();
for (const b of plan.netBindings) {
  const info = pinLookup[b.designator]?.[String(b.pinNumber)];
  if (!info) {
    throw new Error('Pin lookup failed during schematic synthesis: ' + b.designator + '.' + b.pinNumber);
  }
  boundPinKeys.add(b.designator + '.' + b.pinNumber);
  await attachAlignedNetPort(info, b.netName);
}

for (const des of Object.keys(pinLookup)) {
  for (const pNum of Object.keys(pinLookup[des])) {
    if (!boundPinKeys.has(des + '.' + pNum)) {
      const pAsync = pinLookup[des][pNum].pinObj.toAsync();
      if (typeof pAsync.setState_NoConnected === 'function') {
        pAsync.setState_NoConnected(true);
        await pAsync.done();
      }
    }
  }
}

await eda.sch_Document.save();
await ensureSchAllDocsConsistent(30000);

const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 30000);

const wMil = plan.boardWidthMil;
const hMil = plan.boardHeightMil;
const poly = eda.pcb_MathPolygon.createPolygon([0, 0, 'L', wMil, 0, wMil, hMil, 0, hMil, 0, 0]);
await eda.pcb_PrimitivePolyline.create('', 11, poly, 10, false);

await eda.pcb_Document.importChanges(undefined, true);
await waitMs(1500);

const pcbSlotMap = {};
for (const s of plan.pcbSlots) {
  pcbSlotMap[s.designator] = s;
}

const pcbComps = await eda.pcb_PrimitiveComponent.getAll();
for (const pc of pcbComps) {
  const des = pc.getState_Designator ? pc.getState_Designator() : '';
  const slot = pcbSlotMap[des];
  if (slot) {
    await eda.pcb_PrimitiveComponent.modify(pc.getState_PrimitiveId(), {
      layer: slot.layerId,
      x: slot.xMil,
      y: slot.yMil,
      rotation: slot.rotationDeg,
    });
  }
}

await waitMs(400);
const refreshedComps = await eda.pcb_PrimitiveComponent.getAll();
const pcbReadback = {};
for (const pc of refreshedComps) {
  const des = pc.getState_Designator ? String(pc.getState_Designator() || '') : '';
  if (!des) continue;
  const pid = pc.getState_PrimitiveId();
  const rawPads = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
  if (!Array.isArray(rawPads)) {
    throw new Error('PCB_PADS_UNAVAILABLE: ' + des);
  }
  const cx = readFiniteState(pc, 'getState_X', des + '.x');
  const cy = readFiniteState(pc, 'getState_Y', des + '.y');
  const crot = readFiniteState(pc, 'getState_Rotation', des + '.rot');
  const clayer = readFiniteState(pc, 'getState_Layer', des + '.layer');
  pcbReadback[des] = {
    x: cx,
    y: cy,
    rotation: crot,
    layer: clayer,
    pads: rawPads.map((p) => {
      const pNum = String(p.getState_PadNumber ? p.getState_PadNumber() : '');
      const px = readFiniteState(p, 'getState_X', des + '.' + pNum + '.x');
      const py = readFiniteState(p, 'getState_Y', des + '.' + pNum + '.y');
      return {
        padNumber: pNum,
        net: String(p.getState_Net ? (p.getState_Net() || '') : ''),
        x: px,
        y: py,
        width: typeof p.getState_Width === 'function' ? Number(p.getState_Width()) : undefined,
        height: typeof p.getState_Height === 'function' ? Number(p.getState_Height()) : undefined,
      };
    }),
  };
}

return {
  projUuid,
  pageUuid,
  pcbUuid,
  projectsRoot,
  projectDir: projectsRoot + '/' + plan.projectSlug,
  eprj3Path: projectsRoot + '/' + plan.projectSlug + '/' + plan.projectSlug + '.eprj3',
  pcbReadback,
};
`;

const PHASE2A_SNAP_AND_READBACK_JS = `
const { pageUuid, pcbUuid, capPlacements, decouplingSnaps } = __CLI__.args;

function waitMs(ms) {
  return new Promise((resolve) => {
    eda.sys_Timer.setTimeoutTimer('vb-p2a-' + Math.random(), ms, resolve);
  });
}

${HEADLESS_PHASE2_HELPERS_JS}

// Explicit SCH -> PCB canvas readiness barrier before snapping and live readback
const schTabPre = await eda.dmt_EditorControl.openDocument(pageUuid);
if (schTabPre) {
  await eda.dmt_EditorControl.waitForDocumentReady(schTabPre, 30000);
}
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (pcbTab) {
  await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 30000);
}
await waitMs(2000);

const capMap = {};
for (const c of capPlacements) {
  capMap[c.designator] = c;
}

const comps = await eda.pcb_PrimitiveComponent.getAll();
for (const pc of comps) {
  const des = pc.getState_Designator ? String(pc.getState_Designator() || '') : '';
  const target = capMap[des];
  if (target) {
    await eda.pcb_PrimitiveComponent.modify(pc.getState_PrimitiveId(), {
      layer: 1,
      x: target.xMil,
      y: target.yMil,
      rotation: target.rotationDeg,
    });
  }
}

await waitMs(600);

const postSnapRawComps = await eda.pcb_PrimitiveComponent.getAll();
if (!Array.isArray(postSnapRawComps)) {
  throw new Error('PCB_POST_SNAP_COMPONENTS_UNAVAILABLE');
}
const postSnapComponents = {};
for (const pc of postSnapRawComps) {
  const des = pc.getState_Designator ? String(pc.getState_Designator() || '') : '';
  if (!des) continue;
  const pid = pc.getState_PrimitiveId();
  const rawPads = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
  if (!Array.isArray(rawPads)) {
    throw new Error('PCB_POST_SNAP_PADS_UNAVAILABLE: ' + des);
  }
  const cx = readFiniteState(pc, 'getState_X', des + '.x');
  const cy = readFiniteState(pc, 'getState_Y', des + '.y');
  const crot = readFiniteState(pc, 'getState_Rotation', des + '.rot');
  const clayer = readFiniteState(pc, 'getState_Layer', des + '.layer');
  postSnapComponents[des] = {
    x: cx,
    y: cy,
    rotation: crot,
    layer: clayer,
    pads: rawPads.map((p) => {
      const pNum = String(p.getState_PadNumber ? p.getState_PadNumber() : '');
      const px = readFiniteState(p, 'getState_X', des + '.' + pNum + '.x');
      const py = readFiniteState(p, 'getState_Y', des + '.' + pNum + '.y');
      return {
        padNumber: pNum,
        net: String(p.getState_Net ? (p.getState_Net() || '') : ''),
        x: px,
        y: py,
      };
    }),
  };
}

const measuredMaxE06Mm = verifyPostSnapPoseAndE06InJs(
  postSnapComponents,
  capMap,
  decouplingSnaps
);

return {
  measuredMaxE06Mm,
  postSnapComponents,
};
`;

const PHASE2B_ROUTE_DRC_AND_PERSIST_JS = (eco?: string) => `
const {
  pageUuid,
  pcbUuid,
  projUuid,
  routingProfile,
  routeClasses,
  requiredPowerWidthsMil,
} = __CLI__.args;

function waitMs(ms) {
  return new Promise((resolve) => {
    eda.sys_Timer.setTimeoutTimer('vb-p2b-' + Math.random(), ms, resolve);
  });
}

${eco ?? [READ_NATIVE_PCB_CHECK_JS_FN, HEADLESS_PHASE2_HELPERS_JS, BARRIER_HELPERS_JS].join("\n")}

const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (pcbTab) {
  await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 30000);
}

const loopRes = await runDualEngineProfileLoop(
  eda.pcb_Document,
  eda.pcb_PrimitiveLine,
  eda.pcb_PrimitiveVia,
  routingProfile,
  routeClasses,
  requiredPowerWidthsMil,
  ${Boolean(eco)}
);

await eda.pcb_Document.save();

// Switch to schematic document for active-tab SCH DRC check, consistency barrier, and save
const schTab = await eda.dmt_EditorControl.openDocument(pageUuid);
if (schTab) {
  await eda.dmt_EditorControl.waitForDocumentReady(schTab, 30000);
}
await ensureSchAllDocsConsistent(30000);

let schDrc = 0;
const schDrcSample = [];
const rawSchDrc = await eda.sch_Drc.check(true, false, true);
if (!Array.isArray(rawSchDrc)) {
  throw new Error('SCH_DRC_UNAVAILABLE: unexpected sch_Drc.check response shape');
}
for (const item of rawSchDrc) {
  const severity = String(item?.errorType || item?.type || '');
  if (severity.toLowerCase().includes('warn')) continue;
  schDrc += 1;
  if (schDrcSample.length < 8) schDrcSample.push(item);
}

await eda.sch_Document.save();
const pcbTabSave = await eda.dmt_EditorControl.openDocument(pcbUuid);
if (pcbTabSave) {
  await eda.dmt_EditorControl.waitForDocumentReady(pcbTabSave, 15000);
}
await eda.pcb_Document.save();
await ensureProjectPersistReady(projUuid);
await waitMs(1000);

if (loopRes.routeStatus?.state === 'completed' && loopRes.nativePcb.passed) {
  const persisted = await readStableNative();
  if (!persisted.passed) {
    throw new Error('POST_PERSIST_NATIVE_FAILED: ' + JSON.stringify({
      totalCount: persisted.totalCount, ratlines: persisted.ratlines,
      strict: persisted.strict, sample: persisted.sample.slice(0, 3),
    }));
  }
  loopRes.nativePcb = persisted;
  if (${Boolean(eco)}) {
    const raw = await eda.pcb_PrimitiveLine.getAll();
    if (!Array.isArray(raw)) throw new Error('PERSISTED_LINES_UNAVAILABLE');
    const check = checkPowerTraceWidthsInJs(raw, requiredPowerWidthsMil);
    if (!check.passed) throw new Error('PERSISTED_POWER_WIDTH_FAILED');
    loopRes.postRoutePowerTraces = check.postRoutePowerTraces;
  }
}

return {
  engineUsed: loopRes.engineUsed,
  routeAttempts: loopRes.routeAttempts,
  routeDurationMs: loopRes.routeDurationMs,
  routeStatus: loopRes.routeStatus,
  nativePcb: loopRes.nativePcb,
  schDrc,
  schDrcSample,
  postRoutePowerTraces: loopRes.postRoutePowerTraces,
};
`;

export function isTransientReadinessError(msg: string): boolean {
  if (isUnconfirmedLifecycleError(msg)) return false;
  if (msg.includes("phase 2b")) return false;

  const earlyPhase =
    msg.startsWith("Circuit synthesis phase 1 failed:") ||
    msg.startsWith("Circuit synthesis phase 2a (snap/readback) failed:");

  const openFailure = msg.startsWith("Failed to open headless JLCEDA session:");
  if (!earlyPhase && !openFailure) return false;

  if (/INVALID_PARAM|ACCESS_DENIED|PERMISSION_DENIED|ENOENT|EACCES/.test(msg)) {
    return false;
  }
  return openFailure ||
    /READINESS_TIMEOUT|NOT_READY|尚未初始化|没有相关订阅|SCH_CREATE_FAILED|reading ['"]0['"]/.test(msg);
}

function verifyPostSnapGeometryInNode(
  plan: CompiledSynthesisPlan,
  postSnapComponents: Record<string, PcbComponentReadback>
): { passed: boolean; failures: string[] } {
  const failures: string[] = [];
  const pairIcByCap = new Map(
    plan.decouplingSnaps.map((s) => [s.capDesignator, s.icDesignator])
  );
  const icWithDecouplingSet = new Set(plan.icWithDecouplingSet);
  const nonMateClearanceMil = mmToMil(plan.variant === "v2" ? 0.5 : 0.2);
  const mateClearanceMil = mmToMil(DECOUPLING_MATE_CLEARANCE_MM);
  const marginMil = mmToMil(BOARD_EDGE_MARGIN_MM);
  const ringMil = mmToMil(DECOUPLING_RING_MM);

  const rectsByDes = new Map<string, Rect>();
  for (const slot of plan.pcbSlots) {
    const rb = postSnapComponents[slot.designator];
    const env = plan.footprintEnvelopeByDesignator[slot.designator];
    if (!rb || !env) {
      failures.push(`Missing post-snap component or envelope: ${slot.designator}`);
      continue;
    }
    const center = centerFromAnchor(
      { x: rb.x, y: rb.y },
      { x: env.offsetXMil, y: env.offsetYMil },
      rb.rotation,
      "pcb"
    );
    const sz = rotatedSize(env.wMil, env.hMil, rb.rotation);
    const r: Rect = { cx: center.x, cy: center.y, w: sz.w, h: sz.h };
    if (!insideBoard(r, plan.boardWidthMil, plan.boardHeightMil, marginMil - 0.05)) {
      failures.push(`Post-snap component ${slot.designator} exceeds board margin`);
    }
    rectsByDes.set(slot.designator, r);
  }

  const allDes = [...rectsByDes.keys()];
  for (let i = 0; i < allDes.length; i++) {
    const dA = allDes[i]!;
    const rA = rectsByDes.get(dA)!;
    for (let j = i + 1; j < allDes.length; j++) {
      const dB = allDes[j]!;
      const rB = rectsByDes.get(dB)!;
      const isMate =
        pairIcByCap.get(dA) === dB ||
        pairIcByCap.get(dB) === dA ||
        (pairIcByCap.has(dA) && pairIcByCap.get(dA) === pairIcByCap.get(dB));
      const reqClearance = (isMate ? mateClearanceMil : nonMateClearanceMil) - 0.05;
      if (overlaps(rA, rB, reqClearance)) {
        failures.push(`Post-snap collision between ${dA} and ${dB}`);
      }
    }

    for (const icDes of icWithDecouplingSet) {
      if (dA === icDes || pairIcByCap.get(dA) === icDes) continue;
      const icRect = rectsByDes.get(icDes);
      if (icRect && overlaps(rA, inflate(icRect, ringMil - 0.05), 0)) {
        failures.push(`Post-snap component ${dA} invades 2.6mm decoupling ring of ${icDes}`);
      }
    }
  }

  return { passed: failures.length === 0, failures };
}

function buildAbortedBeforeRouteResult(
  plan: CompiledSynthesisPlan,
  phase1Val: Phase1Output,
  reasonState: string,
  opts: {
    unsnapped: string[];
    importedComponentCount: number;
    importedNetPadCount: number;
    e06Passed: boolean;
    postSnapGeometryPassed: boolean;
    missingNetBindings: string[];
    maxSnappedPowerPadDistMm: number;
  }
): ExecutePlanOutput {
  const skippedNative: NativePcbCheck = {
    state: "failed",
    totalCount: -1,
    failedItems: 0,
    strict: false,
    ratlines: -1,
    violations: [],
    sample: [],
    passed: false,
  };
  return {
    plan,
    projectsRoot: phase1Val.projectsRoot,
    projectDir: phase1Val.projectDir,
    eprj3Path: phase1Val.eprj3Path,
    routeStatus: { state: reasonState },
    selfCheck: {
      engineUsed: plan.routingProfile,
      routeDurationMs: 0,
      ratlines: -1,
      pcbDrc: -1,
      schDrc: -1,
      nativePcb: skippedNative,
      e06Passed: opts.e06Passed,
      postSnapGeometryPassed: opts.postSnapGeometryPassed,
      powerWidthPassed: false,
      netBindingsPassed: false,
      missingNetBindings: opts.missingNetBindings,
      powerWidthFailures: [],
      unsnapped: opts.unsnapped,
      importedComponentCount: opts.importedComponentCount,
      importedNetPadCount: opts.importedNetPadCount,
      maxSnappedPowerPadDistMm: opts.maxSnappedPowerPadDistMm,
      converged: false,
    },
  };
}

async function runSingleTwoPhaseSession(
  adapter: LcedaCliAdapter,
  plan: CompiledSynthesisPlan,
  onWriter?: (sid: string) => Promise<void>
): Promise<ExecutePlanOutput> {
  return adapter.withHeadlessSession(async (sid) => {
    await onWriter?.(sid);
    const phase1 = await adapter.invokeCode<Phase1Output>(
      sid,
      PHASE1_PLACE_AND_READBACK_JS,
      {
        args: { plan },
        timeoutMs: 300_000,
        maxColdStartRetries: 0,
      }
    );
    if (!phase1.ok) {
      throw new Error(`Circuit synthesis phase 1 failed: ${phase1.error.message}`);
    }

    const { pcbReadback, pcbUuid, pageUuid, projUuid } = phase1.value;
    const importedComponentCount = Object.keys(pcbReadback).length;
    let importedNetPadCount = 0;
    for (const rb of Object.values(pcbReadback)) {
      for (const pad of rb.pads) {
        if (pad.net && pad.net.trim().length > 0) {
          importedNetPadCount += 1;
        }
      }
    }

    const snapCapSet = new Set(plan.decouplingSnaps.map((s) => s.capDesignator));
    const icWithDecouplingSet = new Set(plan.icWithDecouplingSet);
    const nonMateClearanceMil = mmToMil(plan.variant === "v2" ? 0.5 : 0.2);
    const mateClearanceMil = mmToMil(DECOUPLING_MATE_CLEARANCE_MM);
    const decouplingRingMil = mmToMil(DECOUPLING_RING_MM);

    const baseRectsByDes = new Map<
      string,
      { rectMil: Rect; centerMil: Point2D; isSnapCap: boolean; hasDecouplingRing: boolean }
    >();

    for (const [des, rb] of Object.entries(pcbReadback)) {
      const env = plan.footprintEnvelopeByDesignator[des] ?? {
        wMil: 120,
        hMil: 67,
        offsetXMil: 0,
        offsetYMil: 0,
      };
      const center = centerFromAnchor(
        { x: rb.x, y: rb.y },
        { x: env.offsetXMil, y: env.offsetYMil },
        rb.rotation,
        "pcb"
      );
      const rotSz = rotatedSize(env.wMil, env.hMil, rb.rotation);
      baseRectsByDes.set(des, {
        rectMil: { cx: center.x, cy: center.y, w: rotSz.w, h: rotSz.h },
        centerMil: center,
        isSnapCap: snapCapSet.has(des),
        hasDecouplingRing: icWithDecouplingSet.has(des),
      });
    }

    const placedSnapRects: Array<{ icDes: string; rectMil: Rect }> = [];
    const unsnapped: string[] = [];

    const capPlacements: Array<{
      designator: string;
      xMil: number;
      yMil: number;
      rotationDeg: number;
    }> = [];

    for (const snap of plan.decouplingSnaps) {
      const icRb = pcbReadback[snap.icDesignator];
      const capRb = pcbReadback[snap.capDesignator];
      const icGeom = baseRectsByDes.get(snap.icDesignator);
      const capEnv = plan.footprintEnvelopeByDesignator[snap.capDesignator];

      if (!icRb || !capRb || !icGeom || !capEnv) {
        unsnapped.push(snap.capDesignator);
        continue;
      }

      const pwrPad =
        icRb.pads.find((p) => p.padNumber === String(snap.icPowerPadNumber)) ??
        icRb.pads.find((p) => p.padNumber === String(snap.icPowerPinNumber));
      if (!pwrPad) {
        unsnapped.push(snap.capDesignator);
        continue;
      }

      const railNet = pwrPad.net.trim();
      const gndPad = snap.icGndPinNumber
        ? icRb.pads.find((p) => p.padNumber === String(snap.icGndPinNumber))
        : icRb.pads.find((p) => isGroundNetName(p.net));

      const otherActiveIcPadsMil: Point2D[] = icRb.pads
        .filter((p) => {
          const n = p.net.trim();
          return Boolean(n) && n !== railNet && !isGroundNetName(n);
        })
        .map((p) => ({ x: p.x, y: p.y }));

      let capPowerPadLocalMil: Point2D | undefined;
      let capGndPadLocalMil: Point2D | undefined;
      for (const cp of capRb.pads) {
        const worldDelta = { x: cp.x - capRb.x, y: cp.y - capRb.y };
        const localVec = rotatePcbVector(worldDelta, -capRb.rotation);
        if (cp.padNumber === String(snap.capPowerPadNumber) && !capPowerPadLocalMil) {
          capPowerPadLocalMil = localVec;
        } else if (isGroundNetName(cp.net) && !capGndPadLocalMil) {
          capGndPadLocalMil = localVec;
        }
      }
      if (!capPowerPadLocalMil) {
        unsnapped.push(snap.capDesignator);
        continue;
      }

      const occupiedMil: Rect[] = [];
      const extraNonMate = Math.max(0, nonMateClearanceMil - mateClearanceMil);
      for (const [des, info] of baseRectsByDes.entries()) {
        if (des === snap.icDesignator || info.isSnapCap) continue;
        occupiedMil.push({
          cx: info.rectMil.cx,
          cy: info.rectMil.cy,
          w: info.rectMil.w + 2 * extraNonMate,
          h: info.rectMil.h + 2 * extraNonMate,
        });
        if (info.hasDecouplingRing) {
          occupiedMil.push(inflate(info.rectMil, decouplingRingMil));
        }
      }
      for (const prevSnap of placedSnapRects) {
        const extra = prevSnap.icDes === snap.icDesignator ? 0 : extraNonMate;
        occupiedMil.push({
          cx: prevSnap.rectMil.cx,
          cy: prevSnap.rectMil.cy,
          w: prevSnap.rectMil.w + 2 * extra,
          h: prevSnap.rectMil.h + 2 * extra,
        });
      }

      const solved = solveDecouplingSnap({
        padMil: pwrPad,
        icCenterMil: icGeom.centerMil,
        icRectMil: icGeom.rectMil,
        capSizeMil: { w: capEnv.wMil, h: capEnv.hMil },
        occupiedRectsMil: occupiedMil,
        maxDistMil: mmToMil(2.4),
        maxPowerPadDistMil: mmToMil(snap.maxE06Mm),
        capPowerPadLocalMil,
        capGndPadLocalMil,
        ...(gndPad ? { icGndPadMil: { x: gndPad.x, y: gndPad.y } } : {}),
        otherActiveIcPadsMil,
        boardSizeMil: {
          w: plan.boardWidthMil,
          h: plan.boardHeightMil,
          marginMil: mmToMil(BOARD_EDGE_MARGIN_MM),
        },
        capBboxCenterOffsetMil: {
          x: capEnv.offsetXMil,
          y: capEnv.offsetYMil,
        },
        icClearanceMil: mateClearanceMil,
        obstacleClearanceMil: mateClearanceMil,
        preferAlternateRank: plan.variant === "v1" ? 1 : 0,
      });

      if (!solved) {
        unsnapped.push(snap.capDesignator);
        continue;
      }

      placedSnapRects.push({
        icDes: snap.icDesignator,
        rectMil: solved.rectMil,
      });
      capPlacements.push({
        designator: snap.capDesignator,
        xMil: Number(solved.anchorMil.x.toFixed(3)),
        yMil: Number(solved.anchorMil.y.toFixed(3)),
        rotationDeg: solved.rotationDeg,
      });
    }

    if (unsnapped.length > 0) {
      return buildAbortedBeforeRouteResult(
        plan,
        phase1.value,
        "skipped_unsnapped_decoupling",
        {
          unsnapped,
          importedComponentCount,
          importedNetPadCount,
          e06Passed: false,
          postSnapGeometryPassed: false,
          missingNetBindings: [],
          maxSnappedPowerPadDistMm: -1,
        }
      );
    }

    // Phase 2a: Snap decoupling capacitors & verify live pose/E06 + Node geometry BEFORE auto-routing
    const phase2a = await adapter.invokeCode<Phase2aSnapOutput>(
      sid,
      PHASE2A_SNAP_AND_READBACK_JS,
      {
        args: {
          pageUuid,
          pcbUuid,
          capPlacements,
          decouplingSnaps: plan.decouplingSnaps,
        },
        timeoutMs: 90_000,
        maxColdStartRetries: 0,
      }
    );
    if (!phase2a.ok) {
      throw new Error(`Circuit synthesis phase 2a (snap/readback) failed: ${phase2a.error.message}`);
    }

    let e06Passed = true;
    let actualMaxE06Mm = 0;
    for (const snap of plan.decouplingSnaps) {
      const icComp = phase2a.value.postSnapComponents[snap.icDesignator];
      const capComp = phase2a.value.postSnapComponents[snap.capDesignator];
      const icPad = icComp?.pads.find((p) => p.padNumber === snap.icPowerPadNumber);
      const capPad = capComp?.pads.find((p) => p.padNumber === snap.capPowerPadNumber);
      if (!icPad || !capPad) {
        e06Passed = false;
        continue;
      }
      const distMm = Math.hypot(capPad.x - icPad.x, capPad.y - icPad.y) * 0.0254;
      if (!Number.isFinite(distMm) || distMm > snap.maxE06Mm + 0.001) {
        e06Passed = false;
      }
      if (Number.isFinite(distMm) && distMm > actualMaxE06Mm) {
        actualMaxE06Mm = distMm;
      }
    }

    const postSnapGeom = verifyPostSnapGeometryInNode(
      plan,
      phase2a.value.postSnapComponents
    );
    const measuredMaxDistMm = Number(
      Math.max(actualMaxE06Mm, phase2a.value.measuredMaxE06Mm).toFixed(3)
    );

    if (!e06Passed || !postSnapGeom.passed) {
      return buildAbortedBeforeRouteResult(
        plan,
        phase1.value,
        "skipped_post_snap_geometry_violation",
        {
          unsnapped: [],
          importedComponentCount,
          importedNetPadCount,
          e06Passed,
          postSnapGeometryPassed: postSnapGeom.passed,
          missingNetBindings: postSnapGeom.failures,
          maxSnappedPowerPadDistMm: measuredMaxDistMm,
        }
      );
    }

    // Phase 2b: Dual-engine auto-routing, native DRC, active-tab SCH DRC, and persist barrier
    const eco = plan.strictRailEdit
      ? await import("./completion-eco.ts")
      : undefined;
    const phase2bTimeoutMs = eco?.ECO_INVOKE_TIMEOUT_MS ??
      (plan.routingProfile === "completion" ? 900_000 : 540_000);
    const phase2b = await adapter.invokeCode<Phase2bRouteOutput>(
      sid,
      PHASE2B_ROUTE_DRC_AND_PERSIST_JS(eco?.COMPLETION_ECO_HELPERS_JS),
      {
        args: {
          pageUuid,
          pcbUuid,
          projUuid,
          routingProfile: plan.routingProfile,
          routeClasses: plan.routeClasses,
          requiredPowerWidthsMil: plan.requiredPowerWidthsMil,
        },
        timeoutMs: phase2bTimeoutMs,
        maxColdStartRetries: 0,
      }
    );
    if (!phase2b.ok) {
      throw new Error(`Circuit synthesis phase 2b (route/drc) failed: ${phase2b.error.message}`);
    }

    const routeState =
      phase2b.value.routeStatus &&
      typeof phase2b.value.routeStatus === "object" &&
      "state" in phase2b.value.routeStatus
        ? String((phase2b.value.routeStatus as { state?: unknown }).state ?? "")
        : "";

    const missingNetBindings: string[] = [];
    for (const slot of plan.pcbSlots) {
      if (!phase2a.value.postSnapComponents[slot.designator]) {
        missingNetBindings.push(`${slot.designator} (missing PCB component)`);
      }
    }
    for (const exp of plan.expectedPadNets) {
      const comp = phase2a.value.postSnapComponents[exp.designator];
      const pads = comp?.pads.filter((p) => p.padNumber === exp.padNumber) ?? [];
      if (pads.length === 0) {
        missingNetBindings.push(`${exp.designator}.${exp.padNumber} missing pad`);
      } else if (pads.some((p) => p.net.trim() !== exp.netName)) {
        missingNetBindings.push(
          `${exp.designator}.${exp.padNumber} expected '${exp.netName}' got [${pads.map((p) => p.net.trim()).join(",")}]`
        );
      }
    }
    const netBindingsPassed =
      importedComponentCount === plan.pcbSlots.length &&
      Object.keys(phase2a.value.postSnapComponents).length === plan.pcbSlots.length &&
      missingNetBindings.length === 0;

    const powerWidthFailures: string[] = [];
    for (const [railNet, requiredMil] of Object.entries(plan.requiredPowerWidthsMil)) {
      if (!Number.isFinite(requiredMil) || requiredMil <= 0) {
        powerWidthFailures.push(`${railNet}: invalid required width ${requiredMil}`);
        continue;
      }
      const segs = phase2b.value.postRoutePowerTraces.filter(
        (t) => t.net === railNet && (t.layer === 1 || t.layer === 2)
      );
      if (segs.length === 0) {
        powerWidthFailures.push(`${railNet}: 0 copper trace segments found on layers 1/2`);
        continue;
      }
      for (const seg of segs) {
        if (!Number.isFinite(seg.width) || seg.width + WIDTH_EPS_MIL < requiredMil) {
          powerWidthFailures.push(
            `${railNet}: segment width ${seg.width}mil < IPC-2221 required ${requiredMil}mil`
          );
          break;
        }
      }
    }
    const powerWidthPassed = powerWidthFailures.length === 0;

    const nativePcb = phase2b.value.nativePcb;
    const nativePassed = verifyStrictNativePcb(nativePcb);

    const converged =
      routeState === "completed" &&
      unsnapped.length === 0 &&
      e06Passed &&
      postSnapGeom.passed &&
      nativePassed &&
      phase2b.value.schDrc === 0 &&
      powerWidthPassed &&
      netBindingsPassed;

    return {
      plan,
      projectsRoot: phase1.value.projectsRoot,
      projectDir: phase1.value.projectDir,
      eprj3Path: phase1.value.eprj3Path,
      routeStatus: phase2b.value.routeStatus,
      selfCheck: {
        engineUsed: phase2b.value.engineUsed,
        routeAttempts: phase2b.value.routeAttempts,
        routeDurationMs: phase2b.value.routeDurationMs,
        ratlines: nativePcb.ratlines,
        pcbDrc: nativePcb.totalCount,
        schDrc: phase2b.value.schDrc,
        nativePcb,
        e06Passed,
        postSnapGeometryPassed: postSnapGeom.passed,
        powerWidthPassed,
        netBindingsPassed,
        missingNetBindings,
        powerWidthFailures,
        unsnapped,
        importedComponentCount,
        importedNetPadCount,
        maxSnappedPowerPadDistMm: measuredMaxDistMm,
        ...(nativePcb.sample.length > 0 ? { pcbDrcSample: nativePcb.sample } : {}),
        ...(phase2b.value.schDrcSample.length > 0
          ? { schDrcSample: phase2b.value.schDrcSample }
          : {}),
        converged,
      },
    };
  });
}

/**
 * Executes a single `CompiledSynthesisPlan`, automatically retrying once in a fresh
 * `-r1` project slug ONLY on confirmed cold-project readiness hiccups (never on unconfirmed
 * auto-router job cancellation or outer invoke timeouts).
 */
export async function executeCompiledSynthesisPlan(
  adapter: LcedaCliAdapter,
  plan: CompiledSynthesisPlan
): Promise<ExecutePlanOutput> {
  try {
    return await runSingleTwoPhaseSession(adapter, plan);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!isTransientReadinessError(msg)) {
      throw err;
    }
    console.warn(`[synthesis] SAME_VARIANT_RETRY variant=${plan.variant} cause=${msg.slice(0, 500)}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 1500));
    const retryPlan: CompiledSynthesisPlan = {
      ...plan,
      projectSlug: `${plan.projectSlug}-r1`,
    };
    return runSingleTwoPhaseSession(adapter, retryPlan);
  }
}

export {
  runSingleTwoPhaseSession as executeCompiledSynthesisPlanOnce,
};

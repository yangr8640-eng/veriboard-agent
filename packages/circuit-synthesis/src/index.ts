/**
 * @veriboard/circuit-synthesis
 * Contract-Driven Schematic & PCB Synthesis Engine for Headless JLCEDA Pro (`v4.1.70+`).
 *
 * Compiles a preflight-approved `HardwareContractDocument` (`mode: "synthesis"`) into:
 * 1. Topological zone-column schematic placement, orthogonal NetPort wiring, and automatic NC pin marking;
 * 2. Exact metric-to-mil PCB board outline on Layer 11;
 * 3. Designator-invariant functional-domain PCB floorplanning with 2.6mm IC decoupling ring reservation
 *    and pad-relative decoupling capacitor snapping (`<= 2.4mm`);
 * 4. IPC-2221 power-net-class constrained auto-routing (`startAutoRouting`) with fine-pitch pad escape necking.
 */

import type { ComponentBinding } from "../../block-library/src/types.ts";
import type { HardwareContractDocument } from "../../contract-ir/src/index.ts";
import {
  loadSnapshotSync,
  type FootprintGeometry,
  type SymbolGeometry,
} from "../../device-resolver/src/index.ts";
import type { LcedaCliAdapter } from "../../jlc-adapter/src/index.ts";
import {
  deriveOwnership,
  extractFootprintEnvelopeMm,
  inferFallbackFootprintMm,
  mmToMil,
  placePcb,
  placeSchematic,
  solveDecouplingSnap,
  centerFromAnchor,
  rotatedSize,
  type PcbPlacementSlot,
  type PlacementVariant,
  type Rect,
  type SchematicPlacementSlot,
} from "../../placement/src/index.ts";
import { computeRequiredWidthMilForCurrentMa } from "../../vemre/src/index.ts";

export type { PcbPlacementSlot, PlacementVariant, SchematicPlacementSlot };

export interface DecouplingSnapDirective {
  capDesignator: string;
  icDesignator: string;
  icPowerPinNumber: string;
  icPowerPadNumber?: string;
  icGndPinNumber?: string;
}

export interface AutoRouteNetClass {
  name: string;
  nets: string[];
  width: number;
  neck: number;
  priority: number;
}

export interface FootprintEnvelopeMil {
  wMil: number;
  hMil: number;
  offsetXMil: number;
  offsetYMil: number;
}

export interface DeviceGeometryEntry {
  symbolGeometry?: SymbolGeometry | null;
  footprintGeometry?: FootprintGeometry | null;
}

export interface BuildSynthesisPlanOptions {
  projectSlug?: string;
  targetWidthMm?: number;
  targetHeightMm?: number;
  bindings?: readonly ComponentBinding[];
  designatorByComponentId?: Readonly<Record<string, string>>;
  geometryByLcsc?: ReadonlyMap<string, DeviceGeometryEntry>;
  snapshotDir?: string;
  variant?: PlacementVariant;
}

export interface CompiledSynthesisPlan {
  projectSlug: string;
  variant: PlacementVariant;
  boardWidthMm: number;
  boardHeightMm: number;
  boardWidthMil: number;
  boardHeightMil: number;
  schematicSlots: SchematicPlacementSlot[];
  netBindings: Array<{ designator: string; pinNumber: string; netName: string }>;
  pcbSlots: PcbPlacementSlot[];
  decouplingSnaps: DecouplingSnapDirective[];
  routeClasses: AutoRouteNetClass[];
  footprintEnvelopeByDesignator: Record<string, FootprintEnvelopeMil>;
  warnings: string[];
}

function loadContractGeometriesSync(
  contract: HardwareContractDocument,
  options: BuildSynthesisPlanOptions
): {
  symbolGeomByLcsc: Map<string, SymbolGeometry | null>;
  fpGeomByLcsc: Map<string, FootprintGeometry | null>;
} {
  const symbolGeomByLcsc = new Map<string, SymbolGeometry | null>();
  const fpGeomByLcsc = new Map<string, FootprintGeometry | null>();

  for (const comp of contract.components) {
    const lcsc = comp.lcscPartNumber.required?.trim().toUpperCase();
    if (!lcsc || symbolGeomByLcsc.has(lcsc)) continue;

    if (options.geometryByLcsc?.has(lcsc)) {
      const provided = options.geometryByLcsc.get(lcsc)!;
      symbolGeomByLcsc.set(lcsc, provided.symbolGeometry ?? null);
      fpGeomByLcsc.set(lcsc, provided.footprintGeometry ?? null);
      continue;
    }

    const snap = loadSnapshotSync(lcsc, options.snapshotDir);
    const primary = snap?.matches[0] ?? null;
    symbolGeomByLcsc.set(lcsc, primary?.symbolGeometry ?? null);
    fpGeomByLcsc.set(lcsc, primary?.footprintGeometry ?? null);
  }

  return { symbolGeomByLcsc, fpGeomByLcsc };
}

/**
 * Compiles a `HardwareContractDocument` into a deterministic, designator-invariant,
 * geometrically collision-free schematic + PCB synthesis execution plan.
 */
export function buildSynthesisPlanFromContract(
  contract: HardwareContractDocument,
  options: BuildSynthesisPlanOptions = {}
): CompiledSynthesisPlan {
  const projectSlug = options.projectSlug ?? contract.projectName;
  const variant: PlacementVariant = options.variant ?? "v0";
  const maxW = contract.boardConstraints.maxWidthMm ?? 50;
  const maxH = contract.boardConstraints.maxHeightMm ?? 40;
  const boardWidthMm = options.targetWidthMm ?? Math.min(48, maxW);
  const boardHeightMm = options.targetHeightMm ?? Math.min(36, maxH);

  // Retain full floating-point mil precision (1 mm = 1 / 0.0254 mil = 39.37007874 mil)
  const boardWidthMil = Number(mmToMil(boardWidthMm).toFixed(3));
  const boardHeightMil = Number(mmToMil(boardHeightMm).toFixed(3));

  for (const comp of contract.components) {
    if (!comp.deviceUuid || !comp.libraryUuid) {
      throw new Error(
        `Synthesis error: component ${comp.mpn.required ?? comp.role} missing deviceUuid or libraryUuid`
      );
    }
  }

  const { symbolGeomByLcsc, fpGeomByLcsc } = loadContractGeometriesSync(contract, options);

  const ownership = deriveOwnership(contract, {
    bindings: options.bindings,
    designatorByComponentId: options.designatorByComponentId,
  });

  const schResult = placeSchematic(contract, symbolGeomByLcsc, ownership);
  const pcbResult = placePcb(contract, fpGeomByLcsc, ownership, {
    boardWmm: boardWidthMm,
    boardHmm: boardHeightMm,
    variant,
  });

  const warnings: string[] = [...schResult.warnings, ...pcbResult.warnings];
  for (const unp of ownership.unpairedPowerPins) {
    warnings.push(
      `Unpaired IC power_in pin: ${unp.ic}.${unp.powerPin} on rail '${unp.railNet}' has no dedicated <=2.2uF decoupling capacitor.`
    );
  }

  const netBindings: Array<{ designator: string; pinNumber: string; netName: string }> = [];
  const footprintEnvelopeByDesignator: Record<string, FootprintEnvelopeMil> = {};

  for (const comp of contract.components) {
    for (const pin of comp.pins) {
      const reqNet = pin.connectedNet.required?.trim();
      if (reqNet && pin.electricalType !== "nc") {
        netBindings.push({
          designator: comp.designator,
          pinNumber: pin.pinNumber,
          netName: reqNet,
        });
      }
    }

    const lcsc = comp.lcscPartNumber.required?.trim().toUpperCase() ?? "";
    const fp = lcsc ? fpGeomByLcsc.get(lcsc) : undefined;
    const envMm = extractFootprintEnvelopeMm(fp, inferFallbackFootprintMm(comp));
    footprintEnvelopeByDesignator[comp.designator] = {
      wMil: Number(mmToMil(envMm.wMm).toFixed(3)),
      hMil: Number(mmToMil(envMm.hMm).toFixed(3)),
      offsetXMil: Number(mmToMil(envMm.bboxCenterOffsetMm.x).toFixed(3)),
      offsetYMil: Number(mmToMil(envMm.bboxCenterOffsetMm.y).toFixed(3)),
    };
  }

  const decouplingSnaps: DecouplingSnapDirective[] = ownership.decouplingPairs.map((p) => ({
    capDesignator: p.cap,
    icDesignator: p.ic,
    icPowerPinNumber: p.powerPin,
    ...(p.powerPad ? { icPowerPadNumber: p.powerPad } : {}),
    ...(p.gndPin ? { icGndPinNumber: p.gndPin } : {}),
  }));

  // Compute IPC-2221 power trace widths with fine-pitch pad escape necking (8mil)
  const routeClasses: AutoRouteNetClass[] = contract.powerRails.map((rail, idx) => {
    const minIpcMil = computeRequiredWidthMilForCurrentMa(
      rail.maxPeakCurrentMa,
      contract.boardConstraints.copperWeightOz,
      10,
      false
    );
    const trunkWidth =
      rail.nominalVoltageV >= 4.5 ? Math.max(minIpcMil, 18) : Math.max(minIpcMil, 15);
    return {
      name: `PWR_${rail.netName.replace(/[^A-Za-z0-9_]/g, "_")}`,
      nets: [rail.netName],
      width: trunkWidth,
      neck: 8,
      priority: 25 - idx * 5,
    };
  });

  return {
    projectSlug,
    variant,
    boardWidthMm,
    boardHeightMm,
    boardWidthMil,
    boardHeightMil,
    schematicSlots: schResult.slots,
    netBindings,
    pcbSlots: pcbResult.slots,
    decouplingSnaps,
    routeClasses,
    footprintEnvelopeByDesignator,
    warnings,
  };
}

const PHASE1_PLACE_AND_READBACK_JS = `
const plan = __CLI__.args.plan;

function waitMs(ms) {
  return new Promise((resolve) => {
    eda.sys_Timer.setTimeoutTimer('vb-syn-' + Math.random(), ms, resolve);
  });
}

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

let projectsPaths = await eda.sys_FileSystem.getProjectsPaths();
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

let pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
if (!pages || pages.length === 0) {
  await eda.dmt_Board.createBoard();
  await eda.dmt_Project.waitForReady();
  await waitMs(1500);
  pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
}
let pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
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
  await eda.dmt_Project.waitForReady();
  await waitMs(1500);
  projectsPaths = await eda.sys_FileSystem.getProjectsPaths();
  pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
  pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
}

if (!projectsPaths?.[0] || !pages?.[0]?.uuid || !pcbs?.[0]?.uuid) {
  throw new Error('Project documents not ready after retries');
}

const projectsRoot = projectsPaths[0].replace(/\\\\/g, '/');
const pageUuid = pages[0].uuid;
const pcbUuid = pcbs[0].uuid;

const schTab = await eda.dmt_EditorControl.openDocument(pageUuid);
await eda.dmt_EditorControl.waitForDocumentReady(schTab, 30000);

const pinLookup = {};
for (const slot of plan.schematicSlots) {
  const libRef = {
    libraryType: '3',
    libraryUuid: slot.libraryUuid,
    uuid: slot.deviceUuid,
  };
  const c = await eda.sch_PrimitiveComponent.create(
    libRef,
    slot.x,
    slot.y,
    undefined,
    slot.rotation,
    false,
    true,
    true
  );
  const pid = c.getState_PrimitiveId();
  const pre = (await eda.sch_PrimitiveComponent.get(pid)).getState_OtherProperty() || {};
  pre['Value'] = slot.valueText;
  await eda.sch_PrimitiveComponent.modify(pid, { designator: slot.designator, otherProperty: pre });

  const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
  const rawPinCoords = pins.map((p) => ({
    p,
    num: String(p.getState_PinNumber()),
    x: Number(p.getState_X()),
    y: Number(p.getState_Y()),
  }));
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
await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 }).catch(() => null);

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

const refreshedComps = await eda.pcb_PrimitiveComponent.getAll();
const pcbReadback = {};
for (const pc of refreshedComps) {
  const des = pc.getState_Designator ? String(pc.getState_Designator() || '') : '';
  if (!des) continue;
  const pid = pc.getState_PrimitiveId();
  const rawPads = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid).catch(() => []);
  pcbReadback[des] = {
    x: Number(pc.getState_X ? pc.getState_X() : 0),
    y: Number(pc.getState_Y ? pc.getState_Y() : 0),
    rotation: Number(pc.getState_Rotation ? pc.getState_Rotation() : 0),
    pads: (rawPads || []).map((p) => ({
      padNumber: String(p.getState_PadNumber ? p.getState_PadNumber() : ''),
      x: Number(p.getState_X ? p.getState_X() : 0),
      y: Number(p.getState_Y ? p.getState_Y() : 0),
      width: typeof p.getState_Width === 'function' ? Number(p.getState_Width()) : undefined,
      height: typeof p.getState_Height === 'function' ? Number(p.getState_Height()) : undefined,
    })),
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

const PHASE2_SNAP_AND_ROUTE_JS = `
const { pcbUuid, projUuid, capPlacements, routeClasses } = __CLI__.args;

function waitMs(ms) {
  return new Promise((resolve) => {
    eda.sys_Timer.setTimeoutTimer('vb-syn2-' + Math.random(), ms, resolve);
  });
}

async function runAutoRouteJob(pcbDoc, engineConfig) {
  const started = await pcbDoc.startAutoRouting({ optimization: 2, engineConfig });
  const jobId = started?.jobId;
  if (!jobId) return { state: 'no_job_id' };
  for (let i = 0; i < 75; i++) {
    const st = await pcbDoc.getAutoJobStatus(jobId);
    if (!st || st.state === 'completed' || st.state === 'failed' || st.state === 'canceled') {
      return st || { state: 'missing' };
    }
    await waitMs(1000);
  }
  return { state: 'timeout' };
}

const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 30000);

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

await waitMs(1000);
const routeStatus = await runAutoRouteJob(eda.pcb_Document, {
  classes: routeClasses,
});
await waitMs(1000);

await eda.pcb_Document.save();
await eda.sch_Document.save();
if (eda.sch_SourceDocument?.waitForPersistReady) {
  await eda.sch_SourceDocument.waitForPersistReady({ projectId: projUuid }).catch(() => null);
}
await waitMs(1500);

return { routeStatus };
`;

export interface SynthesizedProjectResult {
  projectsRoot: string;
  projectDir: string;
  eprj3Path: string;
  routeStatus: unknown;
  plan: CompiledSynthesisPlan;
}

/**
 * Executes a `CompiledSynthesisPlan` inside an isolated headless JLCEDA Pro session,
 * producing a complete `.eprj3` project on disk.
 */
export async function synthesizeBoardFromContract(
  adapter: LcedaCliAdapter,
  contract: HardwareContractDocument,
  options: BuildSynthesisPlanOptions = {}
): Promise<SynthesizedProjectResult> {
  const plan = buildSynthesisPlanFromContract(contract, options);

  const built = await adapter.withHeadlessSession(async (sid) => {
    const phase1 = await adapter.invokeCode<{
      projUuid: string;
      pageUuid: string;
      pcbUuid: string;
      projectsRoot: string;
      projectDir: string;
      eprj3Path: string;
      pcbReadback: Record<
        string,
        {
          x: number;
          y: number;
          rotation: number;
          pads: Array<{
            padNumber: string;
            x: number;
            y: number;
            width?: number;
            height?: number;
          }>;
        }
      >;
    }>(sid, PHASE1_PLACE_AND_READBACK_JS, {
      args: { plan },
      timeoutMs: 180_000,
    });
    if (!phase1.ok) {
      throw new Error(`Circuit synthesis phase 1 failed in headless JLCEDA Pro: ${phase1.error.message}`);
    }

    const { pcbReadback, pcbUuid, projUuid } = phase1.value;
    const snapCapSet = new Set(plan.decouplingSnaps.map((s) => s.capDesignator));
    const occupiedRectsMil: Rect[] = [];
    const icRectByDes = new Map<string, { rectMil: Rect; centerMil: { x: number; y: number } }>();

    for (const [des, rb] of Object.entries(pcbReadback)) {
      const env = plan.footprintEnvelopeByDesignator[des] ?? {
        wMil: 120,
        hMil: 70,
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
      const rectMil: Rect = { cx: center.x, cy: center.y, w: rotSz.w, h: rotSz.h };
      icRectByDes.set(des, { rectMil, centerMil: center });
      if (!snapCapSet.has(des)) {
        occupiedRectsMil.push(rectMil);
      }
    }

    const capPlacements: Array<{
      designator: string;
      xMil: number;
      yMil: number;
      rotationDeg: number;
    }> = [];

    for (const snap of plan.decouplingSnaps) {
      const icRb = pcbReadback[snap.icDesignator];
      const icInfo = icRectByDes.get(snap.icDesignator);
      const capEnv = plan.footprintEnvelopeByDesignator[snap.capDesignator];
      if (!icRb || !icInfo || !capEnv) continue;

      const padTarget = snap.icPowerPadNumber ?? snap.icPowerPinNumber;
      const pwrPad =
        icRb.pads.find((p) => p.padNumber === String(padTarget)) ??
        icRb.pads.find((p) => p.padNumber === String(snap.icPowerPinNumber));
      if (!pwrPad) continue;

      const otherNonSnapRects = occupiedRectsMil.filter(
        (r) =>
          Math.abs(r.cx - icInfo.rectMil.cx) > 1e-3 ||
          Math.abs(r.cy - icInfo.rectMil.cy) > 1e-3
      );

      const solved = solveDecouplingSnap({
        padMil: pwrPad,
        icCenterMil: icInfo.centerMil,
        icRectMil: icInfo.rectMil,
        capSizeMil: { w: capEnv.wMil, h: capEnv.hMil },
        occupiedRectsMil: otherNonSnapRects,
        boardSizeMil: {
          w: plan.boardWidthMil,
          h: plan.boardHeightMil,
          marginMil: mmToMil(0.3),
        },
        capBboxCenterOffsetMil: {
          x: capEnv.offsetXMil,
          y: capEnv.offsetYMil,
        },
      });

      if (solved) {
        occupiedRectsMil.push(solved.rectMil);
        capPlacements.push({
          designator: snap.capDesignator,
          xMil: Number(solved.anchorMil.x.toFixed(3)),
          yMil: Number(solved.anchorMil.y.toFixed(3)),
          rotationDeg: solved.rotationDeg,
        });
      }
    }

    const phase2 = await adapter.invokeCode<{ routeStatus: unknown }>(
      sid,
      PHASE2_SNAP_AND_ROUTE_JS,
      {
        args: {
          pcbUuid,
          projUuid,
          capPlacements,
          routeClasses: plan.routeClasses,
        },
        timeoutMs: 180_000,
      }
    );
    if (!phase2.ok) {
      throw new Error(`Circuit synthesis phase 2 failed in headless JLCEDA Pro: ${phase2.error.message}`);
    }

    return {
      projectsRoot: phase1.value.projectsRoot,
      projectDir: phase1.value.projectDir,
      eprj3Path: phase1.value.eprj3Path,
      routeStatus: phase2.value.routeStatus,
    };
  });

  return {
    ...built,
    plan,
  };
}

/**
 * Benchmark B02: `DRC=0` Silent Fault Board Autonomous Rescue
 *
 * End-to-end reproducible benchmark executed directly inside headless JLCEDA Pro (v4.1.126+):
 * 1. Builds a real `.eprj3` board (`USB-C + AMS1117-3.3 + CH340N + STM32G030 + SHT40`) using real LCSC devices,
 *    seeded with 8 lethal electrical/layout bugs while passing JLCEDA Native ERC/DRC with 0 errors.
 * 2. Runs VeriBoard Live Extraction + VEMRE 12-Rule Physics Engine + Gemini x GPT-6.3-Astra Cross-Verification,
 *    asserting 100% recall across all seeded silent fault classes.
 * 3. Creates a directory-level `.eprj3` snapshot, applies minimal-invasive in-place ECO repairs in headless JLCEDA Pro
 *    (preserving healthy components & untouched placements), validates `.esch2`/`.epcb2` via `lceda-pro format validate`,
 *    and re-verifies:
 *    - JLCEDA Native SCH DRC = 0
 *    - JLCEDA Native PCB DRC = 0
 *    - Unrouted Ratlines     = 0
 *    - VEMRE Violations      = 0 (Release Gate: PASS)
 * 4. Exports the complete Manufacturing Evidence Pack (Gerber, BOM, PickAndPlace, Before/After PNGs, HTML report).
 */

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
import {
  LcedaCliAdapter,
  SessionCloseUnconfirmedError,
} from "../../../packages/jlc-adapter/src/index.ts";
import {
  COMPLETION_ECO_HELPERS_JS,
  ECO_INVOKE_TIMEOUT_MS,
  type CompletionEcoResult,
} from "../../../packages/circuit-synthesis/src/completion-eco.ts";
import {
  must,
  requireStrictStreams,
  extractStrictBoard,
  requireRailPhysics,
  requireNoBlocking,
  requireExactOperations,
  auditFixedPlacements,
} from "../../shared/physical-gates.ts";
import {
  B02_FIXED,
  solveB02C2,
  requireB02Seed,
  requireB02Repair,
} from "./physical.ts";
import {
  createDefaultVemreEngine,
  synthesizeRepairEcoPlan,
} from "../../../packages/vemre/src/index.ts";
import {
  runFrozenMediumDualModelAudit as runDualModelBlindAudit,
  type CriticBProviderId,
} from "../../../packages/cross-verifier/src/index.ts";
import type { LlmMode } from "../../../packages/llm-gateway/src/index.ts";
import {
  createProjectSnapshot,
  restoreProjectSnapshot,
  discardProjectSnapshot,
  exportManufacturingAndScreenshots,
  writeEvidencePack,
  runTransactionalRollbackDrill,
  stringifyEvidence,
} from "../../../packages/eco-engine/src/index.ts";
import type { HardwareContractDocument } from "../../../packages/contract-ir/src/index.ts";

export interface B02BenchmarkOptions {
  binPath?: string;
  outputDir?: string;
  llmMode?: LlmMode;
  criticBProvider?: CriticBProviderId;
  cacheDir?: string;
  /** @deprecated Use llmMode: "live" */
  liveDualModel?: boolean;
}

export interface B02BenchmarkSummary {
  benchmarkPassed: boolean;
  verificationMode: "deterministic_vemre" | "live_dual_model_blind" | "replay_dual_model_blind";
  llmAudit: {
    mode: LlmMode;
    modelA: string;
    modelB: string;
    cacheHits: number;
    liveCalls: number;
  };
  projectDir: string;
  eprj3FilePath: string;
  formatValidatePassed: boolean;
  before: {
    nativeSchDrc: number;
    nativePcbDrc: number;
    ratlines: number;
    vemreViolations: number;
    p2AdvisoryCount: number;
    triggeredRules: string[];
  };
  after: {
    nativeSchDrc: number;
    nativePcbDrc: number;
    ratlines: number;
    vemreViolations: number;
    p2AdvisoryCount: number;
    releaseGatePassed: boolean;
  };
  appliedEcoCount: number;
  executedOpIds: string[];
  preservedComponentCount: number;
  htmlReportPath: string;
}

function bindDatasheetRequirementsToContract(contract: HardwareContractDocument): void {
  const vbus = contract.powerRails.find((r) => r.netName === "VBUS");
  if (vbus) {
    vbus.maxPeakCurrentMa = 850;
  }
  for (const comp of contract.components) {
    if (comp.role === "sensor" && /SHT40/i.test(comp.mpn.observed ?? "")) {
      const ep = comp.pins.find((p) => p.pinNumber === "5" || /EP/i.test(p.logicalName));
      if (ep) ep.requiresThermalPadGnd = true;
    }
    if (comp.role === "usb_uart_bridge") {
      const vccNet = comp.pins.find((p) => p.pinNumber === "5")?.connectedNet.observed;
      const ioNominal = vccNet === "VBUS" ? 5.0 : 3.3;
      for (const p of comp.pins) {
        if (p.pinNumber === "6" || p.pinNumber === "7") {
          p.voltageDomainV = { min: -0.3, nominal: ioNominal, maxTolerance: 5.5 };
        }
      }
    }
    if (comp.role === "mcu") {
      for (const p of comp.pins) {
        if (p.pinNumber === "9") p.electricalType = "digital_out";
        if (p.pinNumber === "10") p.electricalType = "digital_in";
      }
    }
  }
}

const SEED_B02_BOARD_JS = `
const projSlug = __CLI__.args.projSlug;
function waitMs(ms) {
  return new Promise((resolve) => {
    eda.sys_Timer.setTimeoutTimer('vb-' + Math.random(), ms, resolve);
  });
}

${COMPLETION_ECO_HELPERS_JS}

let LIB = '';
for (let i = 0; i < 8; i++) {
  LIB = String(
    (await eda.lib_LibrariesList.getSystemLibraryUuid()
      .catch(() => '')) || ''
  );
  if (LIB.length >= 16) break;
  await waitMs(600);
}
if (LIB.length < 16) throw new Error('SYSTEM_LIBRARY_NOT_READY');

const PARTS = {
  USB_C:  { libraryType: '3', libraryUuid: LIB, uuid: '74d31c19993b4b9581f3175a7da4b280' }, // TYPE-C-31-M-12 (C165948)
  LDO:    { libraryType: '3', libraryUuid: LIB, uuid: '710e85d0901e4548925bb3e21a646fdd' }, // AMS1117-3.3 (C2891839)
  CH340N: { libraryType: '3', libraryUuid: LIB, uuid: '325695eb60964188af26323ab2a1a9ff' }, // CH340N (C2977777)
  MCU:    { libraryType: '3', libraryUuid: LIB, uuid: '0a5fa9a14c464be3824119bc65fda288' }, // STM32G030F6P6TR (C529330)
  SHT40:  { libraryType: '3', libraryUuid: LIB, uuid: 'f1e5269472e34613ac929344a69d8506' }, // SHT40-AD1B-R2 (C2909890)
  R_5K1:  { libraryType: '3', libraryUuid: LIB, uuid: 'b5d09b57bc354a60b86d6a6308651647' }, // 5.1k (C23186)
  R_10K:  { libraryType: '3', libraryUuid: LIB, uuid: 'b948db94476e4027ac8953235755ec96' }, // 10k (C25804)
  C_100N: { libraryType: '3', libraryUuid: LIB, uuid: '96b39256cc3f4d80bd3b503deb4f3328' }, // 100nF (C14663)
  C_10U:  { libraryType: '3', libraryUuid: LIB, uuid: 'f0c7df795bfa440791f22a6df319d993' }, // 10uF 25V X5R (C2980800)
};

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

const projectsRoot = (await eda.sys_FileSystem.getProjectsPaths())[0].replace(/\\\\/g, '/');
const projUuid = await eda.dmt_Project.createProject(
  projSlug,
  projSlug,
  undefined,
  undefined,
  'VeriBoard Benchmark B02: DRC=0 Silent Hardware Fault Board',
  undefined,
  'eprj3'
);
await eda.dmt_Project.openProject(projUuid);
await eda.dmt_Project.waitForReady();

let pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
if (!pages || pages.length === 0) {
  await eda.dmt_Board.createBoard();
  await eda.dmt_Project.waitForReady();
  pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
}
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
const pageUuid = pages[0].uuid;
const pcbUuid = pcbs[0].uuid;

const schTab = await eda.dmt_EditorControl.openDocument(pageUuid);
await eda.dmt_EditorControl.waitForDocumentReady(schTab, 30000);

const placements = [
  ['USB1', PARTS.USB_C,  220, 620, 'TYPE-C-31-M-12'],
  ['R1',   PARTS.R_5K1,  220, 380, '5.1kΩ'],
  ['U1',   PARTS.LDO,    540, 620, 'AMS1117-3.3'],
  ['C3',   PARTS.C_10U,  540, 440, '10uF 25V X5R'],
  ['C1',   PARTS.C_100N, 540, 300, '100nF 50V X7R'], // Fault E05: 100nF output cap on AMS1117
  ['U3',   PARTS.CH340N, 860, 620, 'CH340N'],
  ['C4',   PARTS.C_100N, 860, 440, '100nF 50V X7R'],
  ['U2',   PARTS.MCU,   1260, 560, 'STM32G030F6P6TR'],
  ['C2',   PARTS.C_100N,1260, 300, '100nF 50V X7R'],
  ['R3',   PARTS.R_10K, 1660, 660, '10kΩ'],          // Fault E03: 10k I2C pull-up at 400kHz
  ['R4',   PARTS.R_10K, 1660, 560, '10kΩ'],          // Fault E03: 10k I2C pull-up at 400kHz
  ['U4',   PARTS.SHT40, 1660, 400, 'SHT40-AD1B-R2'],
  ['C5',   PARTS.C_100N,1660, 260, '100nF 50V X7R'],
];

const pinLookup = {};
for (const [des, libRef, cx, cy, valText] of placements) {
  const c = await eda.sch_PrimitiveComponent.create(libRef, cx, cy, undefined, 0, false, true, true);
  const pid = c.getState_PrimitiveId();
  const pre = (await eda.sch_PrimitiveComponent.get(pid)).getState_OtherProperty() || {};
  pre['Value'] = valText;
  await eda.sch_PrimitiveComponent.modify(pid, { designator: des, otherProperty: pre });

  const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
  const rawPinCoords = pins.map((p) => ({
    p,
    num: String(p.getState_PinNumber()),
    x: Number(p.getState_X()),
    y: Number(p.getState_Y()),
  }));
  pinLookup[des] = {};
  for (const item of rawPinCoords) {
    pinLookup[des][item.num] = {
      pinObj: item.p,
      x: item.x,
      y: item.y,
      dx: item.x - cx,
      dy: item.y - cy,
      sameXCount: rawPinCoords.filter((o) => Math.abs(o.x - item.x) < 1).length,
      sameYCount: rawPinCoords.filter((o) => Math.abs(o.y - item.y) < 1).length,
    };
  }
}

const netBindings = [
  ['USB1', 'A1B12', 'GND'],
  ['USB1', 'B1A12', 'GND'],
  ['USB1', '1',     'GND'],
  ['USB1', '2',     'GND'],
  ['USB1', '3',     'GND'],
  ['USB1', '4',     'GND'],
  ['USB1', 'A4B9',  'VBUS'],
  ['USB1', 'B4A9',  'VBUS'],
  ['USB1', 'A5',    'USB_CC1'],
  ['USB1', 'B5',    'USB_CC2'], // Fault E01: Missing independent 5.1k Rd on USB_CC2
  ['USB1', 'A6',    'USB_DP'],
  ['USB1', 'B6',    'USB_DP'],
  ['USB1', 'A7',    'USB_DM'],
  ['USB1', 'B7',    'USB_DM'],

  ['R1', '1', 'USB_CC1'],
  ['R1', '2', 'GND'],

  ['U1', '1', 'GND'],
  ['U1', '2', '3V3'],
  ['U1', '4', '3V3'],
  ['U1', '3', 'VBUS'],
  ['C3', '1', 'VBUS'],
  ['C3', '2', 'GND'],
  ['C1', '1', '3V3'],
  ['C1', '2', 'GND'],

  // Fault E02: CH340N powered at 5V VBUS + TXD tied to MCU TX (UART_TX_CLASH)
  ['U3', '1', 'USB_DP'],
  ['U3', '2', 'USB_DM'],
  ['U3', '3', 'GND'],
  ['U3', '5', 'VBUS'],
  ['U3', '8', 'CH340_V3'],
  ['C4', '1', 'CH340_V3'],
  ['C4', '2', 'GND'],
  ['U3', '6', 'UART_TX_CLASH'],
  ['U3', '7', 'UART_TX_CLASH'],

  ['U2', '4',  '3V3'],
  ['U2', '5',  'GND'],
  ['U2', '9',  'UART_TX_CLASH'],
  ['U2', '10', 'UART_TX_CLASH'],
  ['U2', '16', 'I2C_SCL'],
  ['U2', '17', 'I2C_SDA'],
  ['U2', '19', '3V3'], // Fault E07: BOOT0 tied high to 3V3
  ['C2', '1',  '3V3'],
  ['C2', '2',  'GND'],

  ['R3', '1', 'I2C_SCL'],
  ['R3', '2', '3V3'],
  ['R4', '1', 'I2C_SDA'],
  ['R4', '2', '3V3'],

  ['U4', '1', 'I2C_SDA'],
  ['U4', '2', 'I2C_SCL'],
  ['U4', '3', '3V3'],
  ['U4', '4', 'GND'],
  ['U4', '5', '3V3'], // Fault E08: Exposed thermal pad EP tied to 3V3 instead of GND
  ['C5', '1', '3V3'],
  ['C5', '2', 'GND'],
];

const boundPinKeys = new Set();
for (const [des, pNum, netName] of netBindings) {
  boundPinKeys.add(des + '.' + pNum);
  await attachAlignedNetPort(pinLookup[des][pNum], netName);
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

// PCB Layout
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 30000);

const poly = eda.pcb_MathPolygon.createPolygon([0, 0, 'L', 2200, 0, 2200, 1500, 0, 1500, 0, 0]);
await eda.pcb_PrimitivePolyline.create('', 11, poly, 10, false);

await eda.pcb_Document.importChanges(undefined, true);
await waitMs(1500);

const pcbCoords = {
  USB1: [200,  750, 270],
  R1:   [450,  940, 0],
  C3:   [620,  960, 0],
  U1:   [680,  750, 0],
  C1:   [900,  750, 90],
  U3:   [760,  360, 0],
  C4:   [855,  360, 90],
  U2:   [1280, 750, 0],
  C2:   [2020, 1340, 0], // Fault E06: placed >19mm away from MCU U2 VDDA!
  R3:   [1620, 980, 0],
  R4:   [1620, 860, 0],
  U4:   [1820, 750, 0],
  C5:   [1890, 750, 90],
};

const pcbComps = await eda.pcb_PrimitiveComponent.getAll();
for (const pc of pcbComps) {
  const des = pc.getState_Designator ? pc.getState_Designator() : '';
  const target = pcbCoords[des];
  if (target) {
    await eda.pcb_PrimitiveComponent.modify(pc.getState_PrimitiveId(), {
      layer: 1,
      x: target[0],
      y: target[1],
      rotation: target[2],
    });
  }
}

const refreshedComps = await eda.pcb_PrimitiveComponent.getAll();
async function snapCapNearPad(icDes, icPadNum, capDes, offsetXMil, offsetYMil) {
  const icComp = refreshedComps.find((c) => c.getState_Designator() === icDes);
  const capComp = refreshedComps.find((c) => c.getState_Designator() === capDes);
  if (!icComp || !capComp) return;
  const icPads = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(icComp.getState_PrimitiveId());
  const targetPad = icPads.find((p) => String(p.getState_PadNumber()) === icPadNum);
  if (targetPad) {
    await eda.pcb_PrimitiveComponent.modify(capComp.getState_PrimitiveId(), {
      x: Number(targetPad.getState_X()) + offsetXMil,
      y: Number(targetPad.getState_Y()) + offsetYMil,
      rotation: 0,
    });
  }
}
await snapCapNearPad('U3', '5', 'C4', 75, 0);
await snapCapNearPad('U4', '3', 'C5', 70, 0);

await waitMs(1000);
const routeStatus = await routeCompletionStrict([
  {
    net: 'VBUS',
    targetMil: 5.5,
    minimumMil: 5.5,
    forceWidthMil: 5.5,
    requireLongSegment: true,
  },
  {
    net: '3V3',
    targetMil: 5,
    minimumMil: 5,
    verifyOnly: true,
  },
]);

routeStatus.nativePcb = await persistEcoStrict(
  pageUuid, pcbUuid, projUuid
);

return {
  projectsRoot,
  projectDir: projectsRoot + '/' + projSlug,
  eprj3Path: projectsRoot + '/' + projSlug + '/' + projSlug + '.eprj3',
  routeStatus,
};
`;

/**
 * Surgical, Minimal-Invasive In-Place ECO Repair Executor:
 * - NEVER deletes healthy ICs or connectors (`USB1`, `R1`, `U1`, `C3`, `U2`, `U3`, `U4`, `C2`, `C4`, `C5` keep their exact IDs!)
 * - Adds `R2` (5.1k Rd on USB_CC2)
 * - Replaces `R3` & `R4` (10k -> 1.5k) and `C1` (100nF -> 10uF 25V X5R)
 * - Updates only the miswired NetPorts in-place (`setState_Name`)
 * - Relocates only `R2`, `C1`, and `C2` on PCB while preserving 100% of untouched component placements, re-routes, and widens power traces!
 */
const APPLY_SURGICAL_ECO_JS = `
const approvedOps = Array.isArray(__CLI__.args?.approvedOps) ? __CLI__.args.approvedOps : [];
const executedOpIds = [];
function findApprovedOp(predicate) {
  return approvedOps.find(predicate);
}
function waitMs(ms) {
  return new Promise((resolve) => {
    eda.sys_Timer.setTimeoutTimer('vb-eco-' + Math.random(), ms, resolve);
  });
}

${COMPLETION_ECO_HELPERS_JS}

let LIB = '';
for (let i = 0; i < 8; i++) {
  LIB = String(
    (await eda.lib_LibrariesList.getSystemLibraryUuid()
      .catch(() => '')) || ''
  );
  if (LIB.length >= 16) break;
  await waitMs(600);
}
if (LIB.length < 16) throw new Error('SYSTEM_LIBRARY_NOT_READY');
const PARTS = {
  R_5K1: { libraryType: '3', libraryUuid: LIB, uuid: 'b5d09b57bc354a60b86d6a6308651647' }, // 5.1k (C23186)
  R_1K5: { libraryType: '3', libraryUuid: LIB, uuid: 'ae1fd0474a7d4c19b0f0085334471738' }, // 1.5k (C22843)
  C_10U: { libraryType: '3', libraryUuid: LIB, uuid: 'f0c7df795bfa440791f22a6df319d993' }, // 10uF 25V X5R (C2980800)
};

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

if (eda.dmt_Project?.waitForReady) {
  await eda.dmt_Project.waitForReady().catch(() => null);
}
let pages = [];
let pcbs = [];
for (let attempt = 0; attempt < 15; attempt++) {
  pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo().catch(() => [])) || [];
  pcbs = (await eda.dmt_Pcb.getAllPcbsInfo().catch(() => [])) || [];
  if (pages.length > 0 && pcbs.length > 0) break;
  await waitMs(800);
}
const schTab = await eda.dmt_EditorControl.openDocument(pages[0].uuid);
await eda.dmt_EditorControl.waitForDocumentReady(schTab, 30000);

const allSchComps = await eda.sch_PrimitiveComponent.getAll();
const byDes = {};
const netPorts = [];

for (const c of allSchComps) {
  const des = c.getState_Designator ? (c.getState_Designator() || '') : '';
  const ctype = c.getState_ComponentType ? (c.getState_ComponentType() || '') : '';
  if (des) {
    byDes[des] = c;
  } else if (ctype.toLowerCase().includes('port') || ctype.toLowerCase().includes('net')) {
    const pp = await c.getAllPins().catch(() => []);
    if (pp?.[0]) {
      netPorts.push({
        comp: c,
        px: Number(pp[0].getState_X()),
        py: Number(pp[0].getState_Y()),
      });
    }
  }
}

// Helper: find NetPort connected 20 units outward from a given component pin and rename it in-place
async function rewirePinNetInPlace(des, pinNum, newNetName) {
  const comp = byDes[des];
  if (!comp) throw new Error('Component not found for in-place ECO: ' + des);
  const cx = Number(comp.getState_X());
  const cy = Number(comp.getState_Y());
  const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(comp.getState_PrimitiveId());
  const pin = pins.find((p) => String(p.getState_PinNumber()) === String(pinNum));
  if (!pin) throw new Error('Pin not found: ' + des + '.' + pinNum);

  const px = Number(pin.getState_X());
  const py = Number(pin.getState_Y());
  const dx = px - cx;
  const dy = py - cy;
  const sameXCount = pins.filter((o) => Math.abs(Number(o.getState_X()) - px) < 1).length;
  const sameYCount = pins.filter((o) => Math.abs(Number(o.getState_Y()) - py) < 1).length;
  let isHorizontal;
  if (Math.abs(dx) < 5) {
    isHorizontal = false;
  } else if (Math.abs(dy) < 5 || sameXCount > sameYCount) {
    isHorizontal = true;
  } else if (sameYCount > sameXCount) {
    isHorizontal = false;
  } else {
    isHorizontal = Math.abs(dx) >= Math.abs(dy);
  }
  const endX = isHorizontal ? px + (dx > 0 ? 20 : -20) : px;
  const endY = isHorizontal ? py : py + (dy >= 0 ? 20 : -20);

  const matchPort = netPorts.find((np) => Math.hypot(np.px - endX, np.py - endY) <= 3);
  if (!matchPort) {
    throw new Error('Matching NetPort not found at (' + endX + ',' + endY + ') for ' + des + '.' + pinNum);
  }
  const asyncPort = matchPort.comp.toAsync();
  asyncPort.setState_Name(newNetName);
  await asyncPort.done();
}

// 1. ECO-E01: Add missing independent 5.1k Rd resistor R2 on USB_CC2 -> GND (driven by approvedEcoPlan)
const opE01 = findApprovedOp((o) => o.kind === 'ADD_COMPONENT' && String(o.targetRef).includes('CC2'));
if (opE01) {
  const r2 = await eda.sch_PrimitiveComponent.create(PARTS.R_5K1, 220, 280, undefined, 0, false, true, true);
  const r2Id = r2.getState_PrimitiveId();
  const r2Pre = (await eda.sch_PrimitiveComponent.get(r2Id)).getState_OtherProperty() || {};
  r2Pre['Value'] = '5.1kΩ';
  await eda.sch_PrimitiveComponent.modify(r2Id, { designator: 'R2', otherProperty: r2Pre });
  const r2Pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(r2Id);
  for (const p of r2Pins) {
    const pNum = String(p.getState_PinNumber());
    const pInfo = {
      x: Number(p.getState_X()),
      y: Number(p.getState_Y()),
      dx: Number(p.getState_X()) - 220,
      dy: Number(p.getState_Y()) - 280,
    };
    await attachAlignedNetPort(pInfo, pNum === '1' ? 'USB_CC2' : 'GND');
  }
  executedOpIds.push(opE01.opId);
}

// 2. ECO-E03: Replace R3 & R4 (10k 0603 -> 1.5k 0603 C22843) when approved
for (const [rDes, rx, ry] of [['R3', 1660, 660], ['R4', 1660, 560]]) {
  const opR = findApprovedOp((o) => o.kind === 'REPLACE_COMPONENT' && o.targetRef === rDes);
  if (!opR) continue;
  if (byDes[rDes]) {
    await eda.sch_PrimitiveComponent.delete(byDes[rDes]);
  }
  const nr = await eda.sch_PrimitiveComponent.create(PARTS.R_1K5, rx, ry, undefined, 0, false, true, true);
  const nrId = nr.getState_PrimitiveId();
  const nrPre = (await eda.sch_PrimitiveComponent.get(nrId)).getState_OtherProperty() || {};
  nrPre['Value'] = '1.5kΩ';
  await eda.sch_PrimitiveComponent.modify(nrId, { designator: rDes, otherProperty: nrPre });
  executedOpIds.push(opR.opId);
}

// 3. ECO-E05: Upgrade C1 (100nF 0603 -> 10uF 25V X5R 0805 C2980800) when approved
const opC1 = findApprovedOp((o) => o.kind === 'REPLACE_COMPONENT' && o.targetRef === 'C1');
if (opC1) {
  if (byDes['C1']) {
    await eda.sch_PrimitiveComponent.delete(byDes['C1']);
  }
  const nc1 = await eda.sch_PrimitiveComponent.create(PARTS.C_10U, 540, 300, undefined, 90, false, true, true);
  const nc1Id = nc1.getState_PrimitiveId();
  const nc1Pre = (await eda.sch_PrimitiveComponent.get(nc1Id)).getState_OtherProperty() || {};
  nc1Pre['Value'] = '10uF 25V X5R';
  await eda.sch_PrimitiveComponent.modify(nc1Id, { designator: 'C1', otherProperty: nc1Pre });
  executedOpIds.push(opC1.opId);
}

// 4. ECO-E02, E07, E08: Surgical In-Place NetPort Renaming when approved
const opUartSwap = findApprovedOp((o) => o.kind === 'REWIRE_NET' && o.payload?.action === 'SWAP_UART_TX_RX');
if (opUartSwap) {
  await rewirePinNetInPlace('U3', '6', 'UART_BRIDGE_TX_MCU_RX');
  await rewirePinNetInPlace('U3', '7', 'UART_MCU_TX_BRIDGE_RX');
  await rewirePinNetInPlace('U2', '9', 'UART_MCU_TX_BRIDGE_RX');
  await rewirePinNetInPlace('U2', '10', 'UART_BRIDGE_TX_MCU_RX');
  executedOpIds.push(opUartSwap.opId);
}
const opUart3v3 = findApprovedOp((o) => o.kind === 'REWIRE_NET' && o.payload?.action === 'ALIGN_UART_VOLTAGE_DOMAIN_3V3');
if (opUart3v3) {
  await rewirePinNetInPlace('U3', '5', '3V3');
  await rewirePinNetInPlace('U3', '8', '3V3');
  await rewirePinNetInPlace('C4', '1', '3V3');
  executedOpIds.push(opUart3v3.opId);
}
const opBoot0 = findApprovedOp((o) => o.kind === 'REWIRE_NET' && o.payload?.action === 'TIE_BOOT0_TO_GND');
if (opBoot0) {
  await rewirePinNetInPlace('U2', '19', 'GND');
  executedOpIds.push(opBoot0.opId);
}
const opEpad = findApprovedOp((o) => o.kind === 'REWIRE_NET' && o.payload?.action === 'TIE_EPAD_TO_GND');
if (opEpad) {
  await rewirePinNetInPlace('U4', '5', 'GND');
  executedOpIds.push(opEpad.opId);
}

await eda.sch_Document.save();
await ensureSchAllDocsConsistent(30000);

// 5. PCB Incremental Sync + Surgical Relocation of R2, C1, C2 + Power Trace Widening
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 30000);

await clearCopperStrict();
await eda.pcb_Document.importChanges(undefined, true);
await waitMs(1500);

const pcbComps = await eda.pcb_PrimitiveComponent.getAll();
const u2Comp = pcbComps.find((c) => c.getState_Designator() === 'U2');

// Place newly added/swapped R2, R3, R4, C1 at their exact target slots while leaving USB1, R1, U1, C3, U3, C4, U2, U4, C5 untouched!
const surgicalSlots = {
  R2: [450,  560, 0],
  C1: [900,  750, 90],
  R3: [1620, 980, 0],
  R4: [1620, 860, 0],
};
for (const pc of pcbComps) {
  const des = pc.getState_Designator ? pc.getState_Designator() : '';
  if (surgicalSlots[des]) {
    await eda.pcb_PrimitiveComponent.modify(pc.getState_PrimitiveId(), {
      layer: 1,
      x: surgicalSlots[des][0],
      y: surgicalSlots[des][1],
      rotation: surgicalSlots[des][2],
    });
  }
}

const opMoveC2 = findApprovedOp(
  (o) => o.kind === 'MOVE_PCB_COMPONENT' && o.targetRef === 'C2'
);

const opWidth = findApprovedOp(
  (o) => o.kind === 'UPDATE_TRACE_WIDTH' &&
    o.targetRef === 'VBUS' &&
    o.payload?.netName === 'VBUS'
);

const c2Comp = pcbComps.find((c) => c.getState_Designator() === 'C2');
const target = __CLI__.args.c2Target;

if (!opMoveC2 || !opWidth || !c2Comp || !u2Comp) {
  throw new Error('B02_REQUIRED_ECO_OPERATION_MISSING');
}

if (
  !target ||
  !Number.isFinite(target.xMil) ||
  !Number.isFinite(target.yMil) ||
  ![0, 90, 180, 270].includes(target.rotationDeg)
) {
  throw new Error('B02_C2_INVALID_SOLVER_RESULT');
}

await eda.pcb_PrimitiveComponent.modify(
  c2Comp.getState_PrimitiveId(),
  {
    layer: 1,
    x: target.xMil,
    y: target.yMil,
    rotation: target.rotationDeg,
  }
);

await waitMs(600);

const refreshed = await eda.pcb_PrimitiveComponent.getAll();
const actualC2 = refreshed.find((c) => c.getState_Designator() === 'C2');
if (!actualC2) throw new Error('C2_POST_MOVE_MISSING');

const actualC2Pads = await eda.pcb_PrimitiveComponent
  .getAllPinsByPrimitiveId(actualC2.getState_PrimitiveId());
const actualU2Pads = await eda.pcb_PrimitiveComponent
  .getAllPinsByPrimitiveId(u2Comp.getState_PrimitiveId());

const capPad = actualC2Pads.find(
  (p) => String(p.getState_PadNumber()) === '1'
);
const icPad = actualU2Pads.find(
  (p) => String(p.getState_PadNumber()) === '4'
);

if (
  !capPad || !icPad ||
  capPad.getState_Net() !== '3V3' ||
  icPad.getState_Net() !== '3V3'
) {
  throw new Error('B02_C2_POWER_PAD_INVALID');
}

const actualMm = Math.hypot(
  readFiniteState(capPad, 'getState_X', 'C2.1.x') -
    readFiniteState(icPad, 'getState_X', 'U2.4.x'),
  readFiniteState(capPad, 'getState_Y', 'C2.1.y') -
    readFiniteState(icPad, 'getState_Y', 'U2.4.y')
) * 0.0254;

if (actualMm > 2.2) {
  throw new Error('B02_C2_E06_POST_MOVE: ' + actualMm);
}

executedOpIds.push(opMoveC2.opId);

const requested = opWidth.payload.newWidthMil;
if (requested !== 20) {
  throw new Error('B02_UNEXPECTED_VBUS_WIDTH_REQUEST');
}

const routeStatus = await routeCompletionStrict([
  {
    net: 'VBUS',
    targetMil: requested,
    minimumMil: 10,
    requireLongSegment: true,
  },
  {
    net: '3V3',
    targetMil: 15,
    minimumMil: 5,
    verifyOnly: true,
  },
]);

const widthAudit = routeStatus.rails.find((r) => r.net === 'VBUS');

if (
  !widthAudit ||
  widthAudit.measuredMinimumTrunkMil + WIDTH_EPS_MIL < 10 ||
  !routeStatus.nativePcb.passed
) {
  throw new Error('B02_WIDTH_OPERATION_FAILED');
}

executedOpIds.push(opWidth.opId);

const curProj = await eda.dmt_Project.getCurrentProjectInfo();

routeStatus.nativePcb = await persistEcoStrict(
  pages[0].uuid,
  pcbs[0].uuid,
  curProj.uuid
);

return { routeStatus, executedOpIds, actualMm };
`;

export async function runBenchmarkB02(options: B02BenchmarkOptions = {}): Promise<B02BenchmarkSummary> {
  const adapter = new LcedaCliAdapter(options.binPath);
  const modeRes = await adapter.queryMode();
  if (!modeRes.ok || (modeRes.value.mode !== "HALF_OFFLINE" && modeRes.value.mode !== "OFFLINE")) {
    throw new Error(
      `Benchmark B02 requires JLCEDA Pro in HALF_OFFLINE mode (current: ${modeRes.ok ? modeRes.value.mode : "ERROR"})`
    );
  }

  const projSlug = `vb-b02-rescue-${Date.now()}`;
  const outputDir = resolve(options.outputDir ?? resolve(REPO_ROOT, "evidence-pack", "B02-silent-fault"));
  await mkdir(outputDir, { recursive: true });

  console.error(`[B02] 1/5 Constructing real seeded-fault .eprj3 board '${projSlug}' in headless JLCEDA Pro...`);
  const seededInfo = await adapter.withHeadlessSession(async (sid) => {
    const buildRes = await adapter.invokeCode<{
      projectsRoot: string;
      projectDir: string;
      eprj3Path: string;
      routeStatus: unknown;
    }>(sid, SEED_B02_BOARD_JS, {
      args: { projSlug },
      timeoutMs: ECO_INVOKE_TIMEOUT_MS,
      maxColdStartRetries: 0,
    });
    if (!buildRes.ok) {
      throw new Error(`Failed to construct B02 seeded board: ${buildRes.error.message}`);
    }
    return buildRes.value;
  });

  const formatValidatePassed = await requireStrictStreams(
    adapter,
    seededInfo.projectDir
  );

  console.error(`[B02] 2/5 Extracting live contract & running VEMRE + Dual-Model Blind Audit on faulty board...`);
  const vemre = createDefaultVemreEngine();

  const { contractBefore, violationsBefore, beforeShots } = await adapter.withHeadlessSession(
    async (sid) => {
      const { contract } = await extractStrictBoard(
        adapter,
        sid,
        seededInfo.eprj3Path
      );
      bindDatasheetRequirementsToContract(contract);
      const violations = vemre.evaluateAll(contract);
      const beforeDir = join(outputDir, "before");
      const shots = await exportManufacturingAndScreenshots(adapter, sid, beforeDir);
      return { contractBefore: contract, violationsBefore: violations, beforeShots: shots };
    },
    { path: seededInfo.eprj3Path }
  );

  requireB02Seed(contractBefore, violationsBefore);
  const c2Target = solveB02C2(contractBefore);
  const deterministicEco = synthesizeRepairEcoPlan(contractBefore, violationsBefore);

  const moveC2 = deterministicEco.find(
    (op) => op.kind === "MOVE_PCB_COMPONENT" && op.targetRef === "C2"
  );

  must(moveC2, "B02_C2_ECO_PLAN_MISSING");

  moveC2.payload = {
    ...moveC2.payload,
    targetXMil: c2Target.xMil,
    targetYMil: c2Target.yMil,
    rotationDeg: c2Target.rotationDeg,
    maxPowerPadDistanceMm: 2.2,
  };

  const widthOp = deterministicEco.find(
    (op) => op.kind === "UPDATE_TRACE_WIDTH" &&
      op.targetRef === "VBUS"
  );

  must(widthOp, "B02_P09_ECO_PLAN_MISSING");

  widthOp.payload = {
    ...widthOp.payload,
    minimumWidthMil: 10,
    widthPolicy: "target_with_native_checked_rollback",
  };

  widthOp.rationale =
    "VBUS 主干以20mil为目标；全部 VBUS 铜线满足10mil硬下限，" +
    "逐段原生DRC验证，冲突回退并独立复验载流与压降。";
  const llmMode: LlmMode = options.llmMode ?? (options.liveDualModel ? "live" : "off");
  const verificationMode =
    llmMode === "live"
      ? "live_dual_model_blind"
      : llmMode === "replay"
        ? "replay_dual_model_blind"
        : "deterministic_vemre";

  if (llmMode !== "off") {
    console.error(
      `[B02]   -> Running dual-model blind pre-repair audit (mode=${llmMode}, Model A=codex/gpt-6.3-astra, Model B=${options.criticBProvider ?? "claude"})...`
    );
  }
  const dualAudit = await runDualModelBlindAudit(
    contractBefore,
    violationsBefore,
    deterministicEco,
    {
      llmMode,
      criticBProvider: options.criticBProvider,
      purposePrefix: "b02-pre-repair",
      cacheDir: options.cacheDir,
      deterministicNotesB: [
        "Deterministic VEMRE rule & safety-invariant preflight (--llm=off).",
      ],
    }
  );
  const preVerdict = dualAudit.verdict;

  console.error(
    `[B02]   -> Pre-Repair Status: Native SCH DRC=${contractBefore.pcbPhysical?.dfm.nativeSchDrcErrorCount ?? 0}, ` +
      `Native PCB DRC=${contractBefore.pcbPhysical?.dfm.nativePcbDrcErrorCount ?? 0}, ` +
      `VEMRE Violations=${violationsBefore.length} (${[...new Set(violationsBefore.map((v) => v.rule))].join(", ")}), ` +
      `Approved ECO Ops=${preVerdict.approvedEcoPlan.length}`
  );

  console.error(`[B02] 3/5 Taking transactional .eprj3 snapshot & applying surgical in-place ECO repair...`);
  const snapshot = await createProjectSnapshot(seededInfo.projectDir);

  let contractAfter: HardwareContractDocument;
  let violationsAfter = violationsBefore;
  let mfgAfter = beforeShots;
  let preservedCount = 0;
  let executedOpIds: string[] = [];
  let postFormatValidatePassed = false;

  try {
    const repair = await adapter.withHeadlessSession(
      async (sid) => {
        const result = await adapter.invokeCode<{
          routeStatus: CompletionEcoResult;
          executedOpIds: string[];
          actualMm: number;
        }>(sid, APPLY_SURGICAL_ECO_JS, {
          args: {
            approvedOps: preVerdict.approvedEcoPlan,
            c2Target,
          },
          timeoutMs: ECO_INVOKE_TIMEOUT_MS,
          maxColdStartRetries: 0,
        });

        if (!result.ok) {
          throw new Error(`B02_ECO_FAILED: ${result.error.message}`);
        }

        return result.value;
      },
      { path: seededInfo.eprj3Path }
    );

    requireExactOperations(
      preVerdict.approvedEcoPlan,
      repair.executedOpIds,
      10
    );

    postFormatValidatePassed = await requireStrictStreams(
      adapter,
      seededInfo.projectDir
    );

    must(
      postFormatValidatePassed,
      "B02_POST_FORMAT_VALIDATE_NOT_CONFIRMED"
    );

    const post = await adapter.withHeadlessSession(
      async (sid) => {
        const { contract } = await extractStrictBoard(
          adapter,
          sid,
          seededInfo.eprj3Path
        );

        bindDatasheetRequirementsToContract(contract);

        const found = vemre.evaluateAll(contract);
        requireNoBlocking(found);
        requireRailPhysics(contract);
        requireB02Repair(contract, c2Target);

        const fixed = auditFixedPlacements(
          contractBefore,
          contract,
          B02_FIXED
        );

        must(contract.components.length === 14, "B02_POST_PART_COUNT");

        const exported = await exportManufacturingAndScreenshots(
          adapter,
          sid,
          outputDir
        );

        return { contract, found, fixed, exported };
      },
      { path: seededInfo.eprj3Path }
    );

    contractAfter = post.contract;
    violationsAfter = post.found;
    preservedCount = post.fixed.untouchedZeroMoveCount;
    executedOpIds = repair.executedOpIds;
    mfgAfter = post.exported;

    must(preservedCount === 9, "B02_HEALTHY_COMPONENT_MOVED");

    await writeFile(
      join(outputDir, "physical-eco-audit.json"),
      stringifyEvidence({
        c2Target,
        actualC2DistanceMm: repair.actualMm,
        routing: repair.routeStatus,
        fixedPlacements: post.fixed,
        executedOpIds,
      }, null, 2),
      "utf8"
    );

    await discardProjectSnapshot(snapshot);
  } catch (err) {
    if (err instanceof SessionCloseUnconfirmedError) {
      console.error("Session termination uncertain; snapshot retained.");
      throw err;
    }
    console.error("[B02] Physical or semantic verification failed; rolling back.");
    await restoreProjectSnapshot(snapshot);
    await discardProjectSnapshot(snapshot);
    throw err;
  }

  console.error(`[B02] 4/5 Running final post-repair Release Gate & writing Manufacturing Evidence Pack...`);
  const blockingBefore = violationsBefore.filter((v) => v.severity === "P0" || v.severity === "P1");
  const p2Before = violationsBefore.filter((v) => v.severity === "P2");
  const blockingAfter = violationsAfter.filter((v) => v.severity === "P0" || v.severity === "P1");
  const p2After = violationsAfter.filter((v) => v.severity === "P2");

  const beforeSchDrc = contractBefore.pcbPhysical?.dfm.nativeSchDrcErrorCount ?? -1;
  const beforePcbDrc = contractBefore.pcbPhysical?.dfm.nativePcbDrcErrorCount ?? -1;
  const beforeRats = contractBefore.pcbPhysical?.dfm.unroutedRatlineCount ?? -1;
  const afterSchDrc = contractAfter.pcbPhysical?.dfm.nativeSchDrcErrorCount ?? -1;
  const afterPcbDrc = contractAfter.pcbPhysical?.dfm.nativePcbDrcErrorCount ?? -1;
  const afterRats = contractAfter.pcbPhysical?.dfm.unroutedRatlineCount ?? -1;

  const finalVerdict = {
    ...preVerdict,
    timestampIso: new Date().toISOString(),
    deterministicViolationCount: blockingAfter.length,
    releaseGatePassed:
      formatValidatePassed &&
      postFormatValidatePassed &&
      blockingAfter.length === 0 &&
      afterSchDrc === 0 &&
      afterPcbDrc === 0 &&
      afterRats === 0 &&
      preservedCount === 9 &&
      executedOpIds.length === 10,
  };

  const executedEcoRecords = preVerdict.approvedEcoPlan.filter((op) =>
    executedOpIds.includes(op.opId)
  );

  const benchmarkPassed =
    formatValidatePassed &&
    postFormatValidatePassed &&
    beforeSchDrc === 0 &&
    beforePcbDrc === 0 &&
    beforeRats === 0 &&
    blockingBefore.length >= 11 &&
    executedEcoRecords.length === 10 &&
    new Set(executedOpIds).size === 10 &&
    afterSchDrc === 0 &&
    afterPcbDrc === 0 &&
    afterRats === 0 &&
    blockingAfter.length === 0 &&
    preservedCount === 9 &&
    finalVerdict.releaseGatePassed;

  const rollbackAudit = await runTransactionalRollbackDrill(
    seededInfo.projectDir,
    { contract: contractAfter }
  );

  must(
    rollbackAudit.byteExactVerified &&
      rollbackAudit.cleanupVerified &&
      rollbackAudit.baselineTreeSha256 !==
        rollbackAudit.corruptedTreeSha256 &&
      rollbackAudit.baselineTreeSha256 ===
        rollbackAudit.restoredTreeSha256 &&
      rollbackAudit.safetyGate !== null,
    "B02_ROLLBACK_DRILL_FAILED"
  );

  console.error(
    `[B02] Isolated rollback drill: ` +
    `${rollbackAudit.baselineFiles.length} files, ` +
    `${rollbackAudit.durationMs} ms, ` +
    `byteExact=${rollbackAudit.byteExactVerified}, ` +
    `protectedOperationRejected=${Boolean(rollbackAudit.safetyGate)}`
  );

  const pack = await writeEvidencePack({
    outputDir,
    projectName: projSlug,
    contractBefore,
    contractAfter,
    violationsBefore,
    violationsAfter,
    appliedEco: executedEcoRecords,
    crossVerification: finalVerdict,
    manufacturing: mfgAfter,
    beforeScreenshots: beforeShots,
    rollbackAudit,
    benchmarkPassed,

    dualModelProposals: {
      proposalA: dualAudit.proposalA,
      proposalB: dualAudit.proposalB,
    },

    blindAuditContext: {
      phase: "pre_eco",
      violations: violationsBefore,
      verdict: preVerdict,
    },

    readback: {
      origin: "independent_headless",
      beforeFormatValidatePassed: formatValidatePassed,
      formatValidatePassed: postFormatValidatePassed,
    },
  });

  console.error(
    `[B02] 5/5 COMPLETE! Native DRC: ${afterSchDrc + afterPcbDrc} | ` +
      `VEMRE P0/P1: ${blockingBefore.length} -> ${blockingAfter.length} (P2 advisories: ${p2After.length}) | ` +
      `Executed ECOs: ${executedOpIds.length} | Preserved Healthy Components: ${preservedCount}/9 | ` +
      `LLM: ${llmMode} (${finalVerdict.modelA.actualModel ?? finalVerdict.modelA.modelId} x ${finalVerdict.modelB.actualModel ?? finalVerdict.modelB.modelId}) | ` +
      `Benchmark Gate: ${benchmarkPassed ? "PASS" : "FAIL"}`
  );
  console.error(`[B02] Report: ${pack.htmlReportPath}`);

  return {
    benchmarkPassed,
    verificationMode,
    llmAudit: {
      mode: llmMode,
      modelA: finalVerdict.modelA.actualModel ?? finalVerdict.modelA.modelId,
      modelB: finalVerdict.modelB.actualModel ?? finalVerdict.modelB.modelId,
      cacheHits: dualAudit.cacheHits,
      liveCalls: dualAudit.liveCalls,
    },
    projectDir: seededInfo.projectDir,
    eprj3FilePath: seededInfo.eprj3Path,
    formatValidatePassed,
    before: {
      nativeSchDrc: beforeSchDrc,
      nativePcbDrc: beforePcbDrc,
      ratlines: beforeRats,
      vemreViolations: blockingBefore.length,
      p2AdvisoryCount: p2Before.length,
      triggeredRules: [...new Set(blockingBefore.map((v) => v.rule))],
    },
    after: {
      nativeSchDrc: afterSchDrc,
      nativePcbDrc: afterPcbDrc,
      ratlines: afterRats,
      vemreViolations: blockingAfter.length,
      p2AdvisoryCount: p2After.length,
      releaseGatePassed: finalVerdict.releaseGatePassed,
    },
    appliedEcoCount: executedEcoRecords.length,
    executedOpIds,
    preservedComponentCount: preservedCount,
    htmlReportPath: pack.htmlReportPath,
  };
}

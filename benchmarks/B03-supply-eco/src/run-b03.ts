/**
 * Benchmark B03: Supply-Chain Stockout Cross-Package Migration (L2)
 * & JLC SMT Basic-Library Whole-Order Cost Optimization ECO (L1)
 *
 * End-to-end reproducible benchmark executed directly inside headless JLCEDA Pro (v4.1.70+):
 * 1. Constructs a real 20-component `.eprj3` board where `U1 (AMS1117-3.3, SOT-223)` is out of stock (`stock=0`)
 *    and 11 passive 0603 resistors/capacitors use 5 dispersed Extended-Library MPNs (incurring 5 x ¥20 = ¥100 feeder fees).
 * 2. Runs VEMRE `S12` supply-chain audit + Multi-Decoy Physics Trap Evaluation (`3/3 = 100%` decoy rejection rate)
 *    + Semantic Pin-Role Matcher (`AMS1117-3.3` 4-pin SOT-223 -> `ME6211C33M5G-N` 5-pin SOT-23-5) + L1 Basic Consolidation.
 * 3. Takes a transactional `.eprj3` snapshot, applies surgical L2 cross-package + L1 basic-library ECO in headless JLCEDA Pro
 *    while preserving 100% zero movement (`maxDelta < 0.01 mil`) on all 8 untouched components, and re-routes cleanly.
 * 4. Verifies `format validate = PASS`, `Stockout 1 -> 0`, `100-Board Turnkey Cost Reduction >= 15%`,
 *    `Native SCH/PCB DRC = 0`, `Ratlines = 0`, `VEMRE (E01..S12) = 0`, and exports `bom-cost-comparison.json` + HTML report.
 */

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");

import type { HardwareContractDocument } from "../../../packages/contract-ir/src/index.ts";
import {
  LcedaCliAdapter,
  SessionCloseUnconfirmedError,
} from "../../../packages/jlc-adapter/src/index.ts";
import {
  DEFAULT_B01_NATURAL_LANGUAGE_SPEC,
  SYSTEM_LIBRARY_UUID,
  compileIntentToContract,
  parseNaturalLanguageSpec,
} from "../../../packages/intent-compiler/src/index.ts";
import { synthesizeBoardFromContract } from "../../../packages/circuit-synthesis/src/index.ts";
import {
  COMPLETION_ECO_HELPERS_JS,
  ECO_INVOKE_TIMEOUT_MS,
  type CompletionEcoResult,
} from "../../../packages/circuit-synthesis/src/completion-eco.ts";
import {
  bindRequiredContractToObserved,
} from "../../../packages/project-reader/src/index.ts";
import {
  must,
  requireStrictStreams,
  extractStrictBoard,
  requireRailPhysics,
  requireNoBlocking,
  requireExactOperations,
  auditFixedPlacements,
} from "../../shared/physical-gates.ts";
import { createDefaultVemreEngine } from "../../../packages/vemre/src/index.ts";
import {
  runFrozenMediumDualModelAudit as runDualModelBlindAudit,
  type CriticBProviderId,
} from "../../../packages/cross-verifier/src/index.ts";
import type { LlmMode } from "../../../packages/llm-gateway/src/index.ts";
import {
  createProjectSnapshot,
  discardProjectSnapshot,
  exportManufacturingAndScreenshots,
  restoreProjectSnapshot,
  writeEvidencePack,
  runTransactionalRollbackDrill,
  stringifyEvidence,
  type BomCostComparisonSummary,
} from "../../../packages/eco-engine/src/index.ts";
import {
  FROZEN_SUPPLY_SNAPSHOT,
  bindSupplySnapshotToContract,
  computeTurnkeyBomCostComparison,
  planSupplyChainMigration,
  type LdoCandidateAuditRecord,
} from "../../../packages/supply-chain/src/index.ts";

export interface B03BenchmarkOptions {
  binPath?: string;
  outputDir?: string;
  batchSizeBoards?: number;
  llmMode?: LlmMode;
  criticBProvider?: CriticBProviderId;
  cacheDir?: string;
  /** @deprecated Use llmMode: "live" */
  liveDualModel?: boolean;
}

export interface B03BenchmarkSummary {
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
  decoyAudit: {
    decoyTotal: number;
    decoyRejected: number;
    decoyRejectionRatePct: number;
    selectedWinnerMpn: string;
    selectedWinnerLcsc: string;
    records: LdoCandidateAuditRecord[];
  };
  surgicalLocality: {
    untouchedTargetCount: number;
    untouchedZeroMoveCount: number;
    maxUntouchedDeltaMil: number;
  };
  costComparison: BomCostComparisonSummary;
  before: {
    nativeSchDrc: number;
    nativePcbDrc: number;
    ratlines: number;
    vemreViolations: number;
    p2AdvisoryCount: number;
    stockoutCount: number;
  };
  after: {
    nativeSchDrc: number;
    nativePcbDrc: number;
    ratlines: number;
    vemreViolations: number;
    p2AdvisoryCount: number;
    stockoutCount: number;
    releaseGatePassed: boolean;
  };
  appliedEcoCount: number;
  htmlReportPath: string;
}

/**
 * Prepares the initial B03 contract seeded with out-of-stock `AMS1117-3.3` (`C2891839`)
 * and 5 dispersed Extended-Library 0603 passive MPNs (empirically probed real LCSC UUIDs).
 */
function buildB03InitialSeedContract(projSlug: string): HardwareContractDocument {
  const spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC, {
    projectName: projSlug,
    features: { usbEsdProtection: false },
  });
  const contract = compileIntentToContract(spec);

  const EXTENDED_PASSIVES: Record<
    string,
    { mpn: string; lcsc: string; uuid: string; footprint: string }
  > = {
    R1: { mpn: "RC0603FR-075K1L", lcsc: "C105580", uuid: "3ed608ffc4124a349164c4ec40930375", footprint: "R0603" },
    R2: { mpn: "RC0603FR-075K1L", lcsc: "C105580", uuid: "3ed608ffc4124a349164c4ec40930375", footprint: "R0603" },
    R3: { mpn: "RC0603FR-071K5L", lcsc: "C114668", uuid: "e57fe376774e480c952804a9425eddba", footprint: "R0603" },
    R4: { mpn: "RC0603FR-071K5L", lcsc: "C114668", uuid: "e57fe376774e480c952804a9425eddba", footprint: "R0603" },
    R6: { mpn: "RC0603FR-0710KL", lcsc: "C98220", uuid: "9b698a84139c4c4b998625f003a0615f", footprint: "R0603" },
    R5: { mpn: "RC0603FR-071KL", lcsc: "C22548", uuid: "3a88329dfeba4ae2b7e97c1498192bee", footprint: "R0603" },
    C2: { mpn: "GRM188R71H104KA93D", lcsc: "C77055", uuid: "12b3818ac26c4590b4cad87fb3ce8d66", footprint: "C0603" },
    C4: { mpn: "GRM188R71H104KA93D", lcsc: "C77055", uuid: "12b3818ac26c4590b4cad87fb3ce8d66", footprint: "C0603" },
    C5: { mpn: "GRM188R71H104KA93D", lcsc: "C77055", uuid: "12b3818ac26c4590b4cad87fb3ce8d66", footprint: "C0603" },
    C6: { mpn: "GRM188R71H104KA93D", lcsc: "C77055", uuid: "12b3818ac26c4590b4cad87fb3ce8d66", footprint: "C0603" },
    C7: { mpn: "GRM188R71H104KA93D", lcsc: "C77055", uuid: "12b3818ac26c4590b4cad87fb3ce8d66", footprint: "C0603" },
  };

  for (const comp of contract.components) {
    const ext = EXTENDED_PASSIVES[comp.designator];
    if (ext) {
      comp.mpn.required = ext.mpn;
      comp.lcscPartNumber.required = ext.lcsc;
      comp.deviceUuid = ext.uuid;
      comp.libraryUuid = SYSTEM_LIBRARY_UUID;
      comp.footprintName.required = ext.footprint;
      comp.assemblyTier = "extended";
    }
  }

  return contract;
}

const APPLY_SUPPLY_MIGRATION_ECO_JS = `
const approvedOps = Array.isArray(__CLI__.args?.approvedOps) ? __CLI__.args.approvedOps : [];
const executedOpIds = [];

function waitMs(ms) {
  return new Promise((resolve) => {
    eda.sys_Timer.setTimeoutTimer('vb-b03-' + Math.random(), ms, resolve);
  });
}

${COMPLETION_ECO_HELPERS_JS}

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

// Record exact pre-ECO PCB component placements first so non-target components are audited & L1 slots preserved
const pcbTabPre = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTabPre, 30000);
const prePcbComps = await eda.pcb_PrimitiveComponent.getAll();
const prePcbPos = {};
for (const pc of prePcbComps) {
  const des = pc.getState_Designator ? (pc.getState_Designator() || '') : '';
  if (des) {
    prePcbPos[des] = {
      x: Number(pc.getState_X()),
      y: Number(pc.getState_Y()),
      rotation: Number(pc.getState_Rotation()),
      layer: Number(pc.getState_Layer()),
    };
  }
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

for (const op of approvedOps) {
  if (op.kind !== 'REPLACE_COMPONENT') continue;
  const des = op.targetRef;
  const oldComp = byDes[des];
  if (!oldComp) continue;

  const cx = Number(oldComp.getState_X());
  const cy = Number(oldComp.getState_Y());
  const crot = oldComp.getState_Rotation ? Number(oldComp.getState_Rotation() || 0) : 0;
  const migLevel = op.payload?.migrationLevel;

  if (migLevel === 'L2_CROSS_PACKAGE_IC') {
    // 1. Delete old IC's local NetPorts and stub wires cleanly before placing cross-package 5-pin IC
    const oldPins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(oldComp.getState_PrimitiveId());
    for (const opPin of oldPins) {
      const px = Number(opPin.getState_X());
      const py = Number(opPin.getState_Y());
      const dx = px - cx;
      const dy = py - cy;
      const endX = Math.abs(dx) >= 5 ? px + (dx > 0 ? 20 : -20) : px;
      const endY = Math.abs(dx) >= 5 ? py : py + (dy >= 0 ? 20 : -20);
      for (const np of netPorts) {
        if (!np.deleted && Math.hypot(np.px - endX, np.py - endY) <= 4) {
          await eda.sch_PrimitiveComponent.delete(np.comp).catch(() => null);
          np.deleted = true;
        }
      }
    }

    const allWires = await eda.sch_PrimitiveWire.getAll().catch(() => []);
    for (const w of allWires || []) {
      const ln = w.getState_Line ? w.getState_Line() : null;
      if (!Array.isArray(ln)) continue;
      const flatNums = Array.isArray(ln[0]) ? ln.flat().map(Number) : ln.map(Number);
      if (flatNums.length >= 4) {
        let allInside = true;
        for (let k = 0; k + 1 < flatNums.length; k += 2) {
          if (Math.abs(flatNums[k] - cx) > 105 || Math.abs(flatNums[k + 1] - cy) > 55) {
            allInside = false;
            break;
          }
        }
        if (allInside) {
          await eda.sch_PrimitiveWire.delete(w).catch(() => null);
        }
      }
    }

    await eda.sch_PrimitiveComponent.delete(oldComp);

    const newIc = await eda.sch_PrimitiveComponent.create(
      { libraryType: '3', libraryUuid: op.payload.libraryUuid, uuid: op.payload.deviceUuid },
      cx,
      cy,
      undefined,
      0,
      false,
      true,
      true
    );
    const newId = newIc.getState_PrimitiveId();
    const pre = (await eda.sch_PrimitiveComponent.get(newId)).getState_OtherProperty() || {};
    pre['Value'] = String(op.payload.newValue || op.payload.newMpn);
    await eda.sch_PrimitiveComponent.modify(newId, { designator: des, otherProperty: pre });

    const newPins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(newId);
    const rawCoords = newPins.map((p) => ({
      p,
      num: String(p.getState_PinNumber()),
      x: Number(p.getState_X()),
      y: Number(p.getState_Y()),
    }));
    const pinMap = {};
    for (const item of rawCoords) {
      pinMap[item.num] = {
        pinObj: item.p,
        x: item.x,
        y: item.y,
        dx: item.x - cx,
        dy: item.y - cy,
        sameXCount: rawCoords.filter((o) => Math.abs(o.x - item.x) < 1).length,
        sameYCount: rawCoords.filter((o) => Math.abs(o.y - item.y) < 1).length,
      };
    }

    const bindings = Array.isArray(op.payload.pinBindings) ? op.payload.pinBindings : [];
    for (const b of bindings) {
      const pInfo = pinMap[String(b.pinNumber)];
      if (!pInfo) throw new Error('New LDO pin not found during L2 migration: ' + des + '.' + b.pinNumber);
      if (b.disposition === 'CONNECT_NET' && b.targetNet) {
        await attachAlignedNetPort(pInfo, String(b.targetNet));
      } else {
        const pAsync = pInfo.pinObj.toAsync();
        if (typeof pAsync.setState_NoConnected === 'function') {
          pAsync.setState_NoConnected(true);
          await pAsync.done();
        }
      }
    }
    executedOpIds.push(op.opId);
  } else {
    // L1 Basic-Library Passive in-place swap at identical schematic (cx, cy, crot)
    await eda.sch_PrimitiveComponent.delete(oldComp);
    const newPass = await eda.sch_PrimitiveComponent.create(
      { libraryType: '3', libraryUuid: op.payload.libraryUuid, uuid: op.payload.deviceUuid },
      cx,
      cy,
      undefined,
      crot,
      false,
      true,
      true
    );
    const npId = newPass.getState_PrimitiveId();
    const npPre = (await eda.sch_PrimitiveComponent.get(npId)).getState_OtherProperty() || {};
    npPre['Value'] = String(op.payload.newValue || op.payload.newMpn);
    await eda.sch_PrimitiveComponent.modify(npId, { designator: des, otherProperty: npPre });
    executedOpIds.push(op.opId);
  }
}

await eda.sch_Document.save();
await ensureSchAllDocsConsistent(30000);

// PCB incremental sync + restore exact coordinates of replaced components while leaving untouched parts 100% unmoved
const pcbTab = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 30000);

await clearCopperStrict();
await eda.pcb_Document.importChanges(undefined, true);
await waitMs(1500);

const migratedSet = new Set(approvedOps.map((o) => o.targetRef));
const postPcbComps = await eda.pcb_PrimitiveComponent.getAll();

for (const pc of postPcbComps) {
  const des = pc.getState_Designator ? (pc.getState_Designator() || '') : '';
  if (migratedSet.has(des) && prePcbPos[des]) {
    await eda.pcb_PrimitiveComponent.modify(pc.getState_PrimitiveId(), {
      layer: prePcbPos[des].layer,
      x: prePcbPos[des].x,
      y: prePcbPos[des].y,
      rotation: prePcbPos[des].rotation,
    });
  }
}

await waitMs(1000);

const routeStatus = await routeCompletionStrict([
  {
    net: 'VBUS',
    targetMil: 18,
    minimumMil: 5,
    requireLongSegment: true,
    verifyOnly: true,
  },
  {
    net: '3V3',
    targetMil: 15,
    minimumMil: 5,
    verifyOnly: true,
  },
]);

const curProj = await eda.dmt_Project.getCurrentProjectInfo();

routeStatus.nativePcb = await persistEcoStrict(
  pages[0].uuid,
  pcbs[0].uuid,
  curProj.uuid
);

return {
  routeStatus,
  executedOpIds,
};
`;

export async function runBenchmarkB03(
  options: B03BenchmarkOptions = {}
): Promise<B03BenchmarkSummary> {
  const adapter = new LcedaCliAdapter(options.binPath);
  const modeRes = await adapter.queryMode();
  if (!modeRes.ok || (modeRes.value.mode !== "HALF_OFFLINE" && modeRes.value.mode !== "OFFLINE")) {
    throw new Error(
      `Benchmark B03 requires JLCEDA Pro in HALF_OFFLINE mode (current: ${modeRes.ok ? modeRes.value.mode : "ERROR"})`
    );
  }

  const batchSizeBoards = options.batchSizeBoards ?? 100;
  const projSlug = `vb-b03-supply-${Date.now()}`;
  const outputDir = resolve(options.outputDir ?? resolve(REPO_ROOT, "evidence-pack", "B03-supply-eco"));
  await mkdir(outputDir, { recursive: true });

  console.error(
    `[B03] 1/5 Constructing real stockout + extended-passive .eprj3 board '${projSlug}' in headless JLCEDA Pro...`
  );
  const seedContract = buildB03InitialSeedContract(projSlug);
  const seeded = await synthesizeBoardFromContract(adapter, seedContract, {
    projectSlug: projSlug,
    targetWidthMm: 48,
    targetHeightMm: 36,
  });
  const beforeFormatValidatePassed = await requireStrictStreams(
    adapter,
    seeded.projectDir
  );

  console.error(
    `[B03] 2/5 Extracting pre-migration contract, evaluating 3 physics-trap decoys & synthesizing L2+L1 Supply ECO...`
  );
  const vemre = createDefaultVemreEngine();
  const { contractBefore, violationsBefore, beforeShots } = await adapter.withHeadlessSession(
    async (sid) => {
      const { contract: liveObs } = await extractStrictBoard(
        adapter,
        sid,
        seeded.eprj3Path,
        seedContract,
        {
          requiredPowerWidthsMil: seeded.plan.requiredPowerWidthsMil,
          decouplingSnaps: seeded.plan.decouplingSnaps,
        }
      );
      const merged = bindRequiredContractToObserved(seedContract, liveObs);
      bindSupplySnapshotToContract(merged, FROZEN_SUPPLY_SNAPSHOT);
      requireRailPhysics(merged);
      must(merged.components.length === 20, "B03_SEED_COMPONENT_COUNT");
      const found = vemre.evaluateAll(merged);
      const shots = await exportManufacturingAndScreenshots(adapter, sid, join(outputDir, "before"));
      return { contractBefore: merged, violationsBefore: found, beforeShots: shots };
    },
    { path: seeded.eprj3Path }
  );

  const migrationPlan = planSupplyChainMigration(contractBefore);
  await writeFile(
    join(outputDir, "decoy-audit.json"),
    stringifyEvidence(migrationPlan.ldoEvaluation, null, 2),
    "utf8"
  );

  console.error(
    `[B03]   -> Decoy Trap Rejection: ${migrationPlan.ldoEvaluation.decoyRejected}/${migrationPlan.ldoEvaluation.decoyTotal} ` +
      `(${migrationPlan.ldoEvaluation.decoyRejectionRatePct}%) | Winner: ${migrationPlan.ldoEvaluation.selectedWinner?.mpn} ` +
      `(${migrationPlan.ldoEvaluation.selectedWinner?.lcsc}) | Planned ECO Ops: ${migrationPlan.ecoPlan.length}`
  );

  const llmMode: LlmMode = options.llmMode ?? (options.liveDualModel ? "live" : "off");
  const verificationMode =
    llmMode === "live"
      ? "live_dual_model_blind"
      : llmMode === "replay"
        ? "replay_dual_model_blind"
        : "deterministic_vemre";

  if (llmMode !== "off") {
    console.error(
      `[B03]   -> Running dual-model blind pre-migration audit (mode=${llmMode}, Model A=codex/gpt-6.3-astra, Model B=${options.criticBProvider ?? "claude"})...`
    );
  }
  const dualAudit = await runDualModelBlindAudit(
    contractBefore,
    violationsBefore,
    migrationPlan.ecoPlan,
    {
      llmMode,
      criticBProvider: options.criticBProvider,
      purposePrefix: "b03-pre-migration",
      cacheDir: options.cacheDir,
      deterministicNotesB: [
        "Deterministic supply-chain & semantic pin-role preflight (--llm=off).",
      ],
    }
  );
  const preVerdict = dualAudit.verdict;

  console.error(
    `[B03] 3/5 Taking transactional .eprj3 snapshot & applying L2 cross-package + L1 basic-library ECO...`
  );
  const snapshot = await createProjectSnapshot(seeded.projectDir);

  let contractAfter: HardwareContractDocument;
  let violationsAfter = violationsBefore;
  let mfgAfter = beforeShots;
  let formatValidatePassed = false;
  let costComparison: BomCostComparisonSummary;
  let untouchedTargetCount = 0;
  let untouchedZeroMoveCount = 0;
  let maxUntouchedDeltaMil = 0;
  let executedOpIds: string[] = [];

  // Build updated post-migration expectation contract (U1 -> ME6211C33M5G-N 5-pin, L1 passives -> Basic)
  const expectedPostContract = structuredClone(seedContract);
  const winnerLdo = migrationPlan.ldoEvaluation.selectedWinner!;
  const u1Expected = expectedPostContract.components.find((c) => c.designator === "U1");
  if (u1Expected) {
    u1Expected.mpn.required = winnerLdo.mpn;
    u1Expected.lcscPartNumber.required = winnerLdo.lcsc;
    u1Expected.footprintName.required = winnerLdo.footprintName;
    u1Expected.regulatorSpec = winnerLdo.regulatorSpec;
    u1Expected.assemblyTier = winnerLdo.assemblyTier;
    u1Expected.stockCount = winnerLdo.stockCount;
    u1Expected.unitPriceRmb = winnerLdo.unitPriceRmb;
    u1Expected.pins = (migrationPlan.ldoEvaluation.selectedAudit?.pinBindings ?? []).map((b) => ({
      pinNumber: b.pinNumber,
      padNumber: b.pinNumber,
      logicalName: b.pinName,
      electricalType:
        b.semanticRole === "POWER_INPUT"
          ? "power_in"
          : b.semanticRole === "POWER_OUTPUT"
            ? "power_out"
            : b.semanticRole === "GROUND"
              ? "gnd"
              : b.semanticRole === "NO_CONNECT"
                ? "nc"
                : "digital_in",
      connectedNet: {
        required: b.targetNet ?? "",
        evidence: [],
      },
    }));
  }
  for (const l1Op of migrationPlan.passiveConsolidation.approvedOps) {
    const targetComp = expectedPostContract.components.find((c) => c.designator === l1Op.targetRef);
    if (targetComp) {
      targetComp.mpn.required = String(l1Op.payload.newMpn ?? targetComp.mpn.required);
      targetComp.lcscPartNumber.required = String(l1Op.payload.newLcsc ?? targetComp.lcscPartNumber.required);
      targetComp.assemblyTier = "basic";
    }
  }

  try {
    const approved = preVerdict.approvedEcoPlan;

    must(
      migrationPlan.ldoEvaluation.decoyTotal === 3 &&
        migrationPlan.ldoEvaluation.decoyRejected === 3 &&
        migrationPlan.ldoEvaluation.decoyRejectionRatePct === 100,
      "B03_DECOY_GATE_FAILED"
    );

    must(
      migrationPlan.ldoEvaluation.selectedCapabilityDelta
        ?.loadEnvelopePreserved === true,
      "B03_LOAD_ENVELOPE_FAILED"
    );

    must(
      approved.length === 12 &&
        approved.every((o) => o.kind === "REPLACE_COMPONENT") &&
        new Set(approved.map((o) => o.targetRef)).size === 12,
      "B03_APPROVED_TARGET_SET_INVALID"
    );

    must(
      approved.filter(
        (o) => o.payload.migrationLevel === "L2_CROSS_PACKAGE_IC"
      ).length === 1 &&
        approved.some(
          (o) =>
            o.targetRef === "U1" &&
            o.payload.migrationLevel === "L2_CROSS_PACKAGE_IC"
        ),
      "B03_L2_OPERATION_MISSING"
    );

    const originalTargets = new Set(
      migrationPlan.ecoPlan.map((o) => o.targetRef)
    );

    must(
      originalTargets.size === 12 &&
        approved.every((op) => originalTargets.has(op.targetRef)),
      "B03_MIGRATION_TARGET_MISMATCH"
    );

    const fixedDesignators = contractBefore.components
      .map((c) => c.designator)
      .filter((des) => !originalTargets.has(des))
      .sort();

    must(fixedDesignators.length === 8, "B03_FIXED_SET_INVALID");

    const execution = await adapter.withHeadlessSession(
      async (sid) => {
        const res = await adapter.invokeCode<{
          routeStatus: CompletionEcoResult;
          executedOpIds: string[];
        }>(sid, APPLY_SUPPLY_MIGRATION_ECO_JS, {
          args: { approvedOps: approved },
          timeoutMs: ECO_INVOKE_TIMEOUT_MS,
          maxColdStartRetries: 0,
        });

        if (!res.ok) {
          throw new Error(`B03_MIGRATION_FAILED: ${res.error.message}`);
        }

        return res.value;
      },
      { path: seeded.eprj3Path }
    );

    requireExactOperations(approved, execution.executedOpIds, 12);

    formatValidatePassed = await requireStrictStreams(
      adapter,
      seeded.projectDir
    );

    must(
      formatValidatePassed,
      "B03_POST_FORMAT_VALIDATE_NOT_CONFIRMED"
    );

    const post = await adapter.withHeadlessSession(
      async (sid) => {
        const { contract: observed } = await extractStrictBoard(
          adapter,
          sid,
          seeded.eprj3Path,
          expectedPostContract
        );

        const merged = bindRequiredContractToObserved(
          expectedPostContract,
          observed
        );

        bindSupplySnapshotToContract(merged, FROZEN_SUPPLY_SNAPSHOT);

        const found = vemre.evaluateAll(merged);
        requireNoBlocking(found);
        requireRailPhysics(merged);

        const fixed = auditFixedPlacements(
          contractBefore,
          merged,
          fixedDesignators
        );

        must(merged.components.length === 20, "B03_POST_COMPONENT_COUNT");

        for (const op of approved) {
          const original = contractBefore.components.find(
            (c) => c.designator === op.targetRef
          );
          const replacement = merged.components.find(
            (c) => c.designator === op.targetRef
          );

          must(
            original?.lcscPartNumber.observed &&
              replacement?.lcscPartNumber.observed &&
              original.lcscPartNumber.observed !==
                replacement.lcscPartNumber.observed,
            `B03_PART_NOT_REPLACED: ${op.targetRef}`
          );

          must(
            replacement.lcscPartNumber.required ===
              replacement.lcscPartNumber.observed,
            `B03_WRONG_REPLACEMENT: ${op.targetRef}`
          );
        }

        const exported = await exportManufacturingAndScreenshots(
          adapter,
          sid,
          outputDir
        );

        return { merged, found, fixed, exported };
      },
      { path: seeded.eprj3Path }
    );

    contractAfter = post.merged;
    violationsAfter = post.found;
    mfgAfter = post.exported;
    executedOpIds = execution.executedOpIds;

    untouchedTargetCount = post.fixed.untouchedTargetCount;
    untouchedZeroMoveCount = post.fixed.untouchedZeroMoveCount;
    maxUntouchedDeltaMil = post.fixed.maxUntouchedDeltaMil;

    costComparison = computeTurnkeyBomCostComparison(
      contractBefore,
      contractAfter,
      approved,
      batchSizeBoards,
      FROZEN_SUPPLY_SNAPSHOT,
      migrationPlan.ldoEvaluation.selectedCapabilityDelta ?? undefined
    );

    must(
      costComparison.stockoutBeforeCount === 1 &&
        costComparison.stockoutAfterCount === 0 &&
        costComparison.savingsPct >= 15,
      "B03_SUPPLY_COST_GATE_FAILED"
    );

    if (batchSizeBoards === 100) {
      must(
        Number(costComparison.savingsPct.toFixed(2)) === 20.56,
        `B03_FROZEN_COST_REGRESSION: ${costComparison.savingsPct}`
      );
    }

    await writeFile(
      join(outputDir, "physical-eco-audit.json"),
      stringifyEvidence({
        routing: execution.routeStatus,
        fixedPlacements: post.fixed,
        executedOpIds,
        costComparison,
      }, null, 2),
      "utf8"
    );

    await discardProjectSnapshot(snapshot);
  } catch (err) {
    if (err instanceof SessionCloseUnconfirmedError) {
      console.error("Session termination uncertain; snapshot retained.");
      throw err;
    }
    console.error("[B03] Migration verification failed; rolling back.");
    await restoreProjectSnapshot(snapshot);
    await discardProjectSnapshot(snapshot);
    throw err;
  }

  console.error(
    `[B03] 4/5 Computing ${batchSizeBoards}-board JLC SMT Turnkey Cost Comparison & writing Manufacturing Evidence Pack...`
  );
  const appliedEcoRecords = preVerdict.approvedEcoPlan.filter((op) =>
    executedOpIds.includes(op.opId)
  );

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
      beforeSchDrc === 0 &&
      beforePcbDrc === 0 &&
      beforeRats === 0 &&
      afterSchDrc === 0 &&
      afterPcbDrc === 0 &&
      afterRats === 0 &&
      blockingAfter.length === 0 &&
      appliedEcoRecords.length === 12 &&
      untouchedTargetCount === 8 &&
      untouchedZeroMoveCount === 8 &&
      maxUntouchedDeltaMil < 0.01 &&
      migrationPlan.ldoEvaluation.selectedCapabilityDelta
        ?.loadEnvelopePreserved === true,
  };

  const benchmarkPassed =
    formatValidatePassed &&
    beforeSchDrc === 0 &&
    beforePcbDrc === 0 &&
    beforeRats === 0 &&
    migrationPlan.ldoEvaluation.decoyTotal === 3 &&
    migrationPlan.ldoEvaluation.decoyRejected === 3 &&
    appliedEcoRecords.length === 12 &&
    new Set(executedOpIds).size === 12 &&
    migrationPlan.ldoEvaluation.decoyRejectionRatePct === 100 &&
    migrationPlan.ldoEvaluation.selectedCapabilityDelta?.loadEnvelopePreserved === true &&
    costComparison.stockoutBeforeCount === 1 &&
    costComparison.stockoutAfterCount === 0 &&
    costComparison.savingsPct >= 15.0 &&
    untouchedTargetCount === 8 &&
    untouchedZeroMoveCount === 8 &&
    maxUntouchedDeltaMil < 0.01 &&
    afterSchDrc === 0 &&
    afterPcbDrc === 0 &&
    afterRats === 0 &&
    blockingAfter.length === 0 &&
    finalVerdict.releaseGatePassed;

  const rollbackAudit = await runTransactionalRollbackDrill(
    seeded.projectDir,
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
    "B03_ROLLBACK_DRILL_FAILED"
  );

  console.error(
    `[B03] Isolated rollback drill: ` +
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
    appliedEco: appliedEcoRecords,
    crossVerification: finalVerdict,
    manufacturing: mfgAfter,
    beforeScreenshots: beforeShots,
    bomCostComparison: costComparison,
    ldoPowerReference: {
      lcsc: "C82942",
      mpn: "ME6211C33M5G-N",
      ratedDissipationMw: 300,
      referenceAmbientC: 25,
      source:
        "Project Sprint 3C frozen supply review: " +
        "C82942 Pd=300mW@25C; " +
        "board-specific derating remains to be verified",
    },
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
      beforeFormatValidatePassed,
      formatValidatePassed,
    },
  });

  console.error(
    `[B03] 5/5 COMPLETE! Decoy Rejection: ${migrationPlan.ldoEvaluation.decoyRejectionRatePct}% (${migrationPlan.ldoEvaluation.decoyRejected}/${migrationPlan.ldoEvaluation.decoyTotal}) | ` +
      `100-Board Cost: ¥${costComparison.beforeTotalRmb.toFixed(2)} -> ¥${costComparison.afterTotalRmb.toFixed(2)} (-${costComparison.savingsPct.toFixed(1)}%, Feeder ¥${costComparison.beforeFeederFeeRmb} -> ¥${costComparison.afterFeederFeeRmb}) | ` +
      `Untouched Zero-Move: ${untouchedZeroMoveCount}/${untouchedTargetCount} | Native DRC: ${afterSchDrc + afterPcbDrc} | Ratlines: ${afterRats} | VEMRE P0/P1: ${blockingAfter.length} (P2: ${p2After.length}) | ` +
      `LLM: ${llmMode} (${finalVerdict.modelA.actualModel ?? finalVerdict.modelA.modelId} x ${finalVerdict.modelB.actualModel ?? finalVerdict.modelB.modelId}) | ` +
      `Benchmark Gate: ${benchmarkPassed ? "PASS" : "FAIL"}`
  );
  console.error(`[B03] Report: ${pack.htmlReportPath}`);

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
    projectDir: seeded.projectDir,
    eprj3FilePath: seeded.eprj3Path,
    formatValidatePassed,
    decoyAudit: {
      decoyTotal: migrationPlan.ldoEvaluation.decoyTotal,
      decoyRejected: migrationPlan.ldoEvaluation.decoyRejected,
      decoyRejectionRatePct: migrationPlan.ldoEvaluation.decoyRejectionRatePct,
      selectedWinnerMpn: winnerLdo.mpn,
      selectedWinnerLcsc: winnerLdo.lcsc,
      records: migrationPlan.ldoEvaluation.audits,
    },
    surgicalLocality: {
      untouchedTargetCount,
      untouchedZeroMoveCount,
      maxUntouchedDeltaMil,
    },
    costComparison,
    before: {
      nativeSchDrc: beforeSchDrc,
      nativePcbDrc: beforePcbDrc,
      ratlines: beforeRats,
      vemreViolations: blockingBefore.length,
      p2AdvisoryCount: p2Before.length,
      stockoutCount: costComparison.stockoutBeforeCount,
    },
    after: {
      nativeSchDrc: afterSchDrc,
      nativePcbDrc: afterPcbDrc,
      ratlines: afterRats,
      vemreViolations: blockingAfter.length,
      p2AdvisoryCount: p2After.length,
      stockoutCount: costComparison.stockoutAfterCount,
      releaseGatePassed: finalVerdict.releaseGatePassed,
    },
    appliedEcoCount: appliedEcoRecords.length,
    htmlReportPath: pack.htmlReportPath,
  };
}

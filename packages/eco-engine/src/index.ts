/**
 * @veriboard/eco-engine
 * Transactional Engineering Change Order (ECO) coordinator, directory-level snapshot/rollback manager,
 * and Manufacturing Evidence Pack (Gerber / BOM / CPL / PNG / HTML Verification Report) exporter.
 */

import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import type { LcedaCliAdapter } from "../../jlc-adapter/src/index.ts";
import {
  executeRollbackDrill,
  type RollbackDrillOptions,
  type TransactionalRollbackAudit,
} from "./rollback-drill.ts";

export interface ProjectSnapshotHandle {
  snapshotId: string;
  sourceProjectDir: string;
  backupDir: string;
  createdAtIso: string;
}

export interface ManufacturingArtifactsSummary {
  bomCsvPath?: string;
  pickAndPlaceCsvPath?: string;
  gerberZipPath?: string;
  schematicPngPath?: string;
  pcbPngPath?: string;
}

export interface RequirementTraceabilityEntry {
  reqId: string;
  category: string;
  title: string;
  specification: string;
  targetRefs: string[];
  verified: boolean;
  measuredEvidence: string;
}

export interface LdoCapabilityDelta {
  sourceMpn: string;
  targetMpn: string;
  sourceRatedCurrentMa: number;
  targetRatedCurrentMa: number;
  systemPeakDemandMa: number;
  systemContinuousDemandMa: number;
  peakCurrentMarginRatio: number;
  continuousCurrentMarginRatio: number;
  worstCaseVinMaxV: number;
  targetVinMaxV: number;
  vinHeadroomV: number;
  worstCaseAmbientTempC: number;
  targetThetaJaCPerW?: number;
  worstCaseTjAt40C: number;
  maxAllowedTjC: number;
  loadEnvelopePreserved: boolean;
  disclosureNote: string;
}

export interface BomCostComparisonSummary {
  batchSizeBoards: number;
  beforeTotalRmb: number;
  afterTotalRmb: number;
  netSavingsRmb: number;
  savingsPct: number;
  beforeFeederFeeRmb: number;
  afterFeederFeeRmb: number;
  feederFeeSavingsRmb: number;
  stockoutBeforeCount: number;
  stockoutAfterCount: number;
  capabilityDelta?: LdoCapabilityDelta;
  lineItems: Array<{
    designators: string[];
    beforeMpn: string;
    beforeLcsc: string;
    beforeTier: string;
    afterMpn: string;
    afterLcsc: string;
    afterTier: string;
    migrationLevel: "UNCHANGED" | "L1_BASIC_CONSOLIDATION" | "L2_CROSS_PACKAGE_IC";
    note: string;
  }>;
}

export interface EvidencePackResult {
  outputDir: string;
  htmlReportPath: string;
  manufacturing: ManufacturingArtifactsSummary;
}

/**
 * Creates a full directory-level snapshot of a `.eprj3` project folder before applying any ECO.
 */
export async function createProjectSnapshot(
  projectDir: string
): Promise<ProjectSnapshotHandle> {
  const snapshotId = randomUUID();

  const backupDir = join(
    tmpdir(),
    `veriboard_snap_${snapshotId}`
  );

  await mkdir(backupDir);

  try {
    if (existsSync(projectDir)) {
      await cp(projectDir, backupDir, {
        recursive: true,
      });
    }

    return {
      snapshotId,
      sourceProjectDir: projectDir,
      backupDir,
      createdAtIso: new Date().toISOString(),
    };
  } catch (error) {
    await rm(backupDir, {
      recursive: true,
      force: true,
    }).catch(() => undefined);

    throw error;
  }
}

/**
 * Atomically restores a `.eprj3` project folder from a snapshot when verification fails or regresses.
 */
export async function restoreProjectSnapshot(handle: ProjectSnapshotHandle): Promise<void> {
  if (!existsSync(handle.backupDir)) {
    throw new Error(`Snapshot backup directory missing: ${handle.backupDir}`);
  }
  await rm(handle.sourceProjectDir, { recursive: true, force: true });
  await mkdir(handle.sourceProjectDir, { recursive: true });
  await cp(handle.backupDir, handle.sourceProjectDir, { recursive: true });
}

export async function discardProjectSnapshot(handle: ProjectSnapshotHandle): Promise<void> {
  await rm(handle.backupDir, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Exports real manufacturing files (BOM, Pick & Place, Gerber, Schematic PNG, PCB PNG)
 * from an open JLCEDA Pro session into `outputDir/manufacturing` and `outputDir/screenshots`.
 */
export async function exportManufacturingAndScreenshots(
  adapter: LcedaCliAdapter,
  sessionId: string,
  outputDir: string
): Promise<ManufacturingArtifactsSummary> {
  const mfgDir = join(outputDir, "manufacturing");
  const shotDir = join(outputDir, "screenshots");
  await mkdir(mfgDir, { recursive: true });
  await mkdir(shotDir, { recursive: true });

  const exported = await adapter.invokeCode<{
    bomCsv?: string;
    cplCsv?: string;
    gerberB64?: string;
    gerberName?: string;
    schPngB64?: string;
    pcbPngB64?: string;
  }>(
    sessionId,
    `
    function blobToB64(blob) {
      return new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result || '').split(',')[1] || '');
        fr.onerror = (e) => reject(e);
        fr.readAsDataURL(blob);
      });
    }

    const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo().catch(() => []);
    const pcbs = await eda.dmt_Pcb.getAllPcbsInfo().catch(() => []);
    const proj = await eda.dmt_Project.getCurrentProjectInfo().catch(() => null);
    const board = proj?.data?.[0];
    const schPageUuid = pages?.[0]?.uuid || board?.schematic?.page?.[0]?.uuid;
    const pcbUuid = pcbs?.[0]?.uuid || board?.pcb?.uuid;
    const out = {};

    if (schPageUuid) {
      const schTab = await eda.dmt_EditorControl.openDocument(schPageUuid);
      if (schTab) await eda.dmt_EditorControl.waitForDocumentReady(schTab, 30000);
      try {
        const bom = await eda.sch_ManufactureData.getBomFile('BOM', 'csv');
        out.bomCsv = await bom.text();
      } catch (_) {}
      try {
        const png = await eda.sch_ManufactureData.getPngFile('schematic', { width: 1600 });
        out.schPngB64 = await blobToB64(png);
      } catch (_) {
        try {
          await eda.dmt_EditorControl.zoomToAllPrimitives();
          const shot = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(schTab);
          out.schPngB64 = await blobToB64(shot);
        } catch (_) {}
      }
    }

    if (pcbUuid) {
      const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
      if (pcbTab) await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 30000);
      try {
        const cpl = await eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace', 'csv');
        out.cplCsv = await cpl.text();
      } catch (_) {}
      try {
        const gerber = await eda.pcb_ManufactureData.getGerberFile('Gerber');
        out.gerberName = gerber.name || 'Gerber.zip';
        out.gerberB64 = await blobToB64(gerber);
      } catch (_) {}
      try {
        await eda.pcb_Document.zoomToBoardOutline().catch(() => eda.dmt_EditorControl.zoomToAllPrimitives());
        const pcbShot = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(pcbTab);
        out.pcbPngB64 = await blobToB64(pcbShot);
      } catch (_) {}
    }

    return out;
    `,
    { timeoutMs: 90_000 }
  );

  const summary: ManufacturingArtifactsSummary = {};
  if (!exported.ok) {
    return summary;
  }

  const val = exported.value;
  if (val.bomCsv) {
    summary.bomCsvPath = join(mfgDir, "BOM.csv");
    await writeFile(summary.bomCsvPath, val.bomCsv, "utf8");
  }
  if (val.cplCsv) {
    summary.pickAndPlaceCsvPath = join(mfgDir, "PickAndPlace.csv");
    await writeFile(summary.pickAndPlaceCsvPath, val.cplCsv, "utf8");
  }
  if (val.gerberB64) {
    summary.gerberZipPath = join(mfgDir, "Gerber.zip");
    await writeFile(summary.gerberZipPath, Buffer.from(val.gerberB64, "base64"));
  }
  if (val.schPngB64) {
    summary.schematicPngPath = join(shotDir, "schematic.png");
    await writeFile(summary.schematicPngPath, Buffer.from(val.schPngB64, "base64"));
  }
  if (val.pcbPngB64) {
    summary.pcbPngPath = join(shotDir, "pcb.png");
    await writeFile(summary.pcbPngPath, Buffer.from(val.pcbPngB64, "base64"));
  }

  return summary;
}

/**
 * Isolated local rollback drill.
 *
 * Uses the same production snapshot operations as B02/B03.
 */
export async function runTransactionalRollbackDrill(
  sourceProjectDir: string,
  options: RollbackDrillOptions = {}
): Promise<TransactionalRollbackAudit> {
  return executeRollbackDrill(
    sourceProjectDir,
    options,
    {
      createProjectSnapshot,
      restoreProjectSnapshot,
      discardProjectSnapshot,
    }
  );
}

export {
  writeEvidencePack,
  type EvidencePackParams,
  type ReportArtifacts,
} from "./evidence-pack.ts";

export {
  publicEvidence,
  stringifyEvidence,
  encodeInlineEvidence,
  redactEvidenceText,
  assertPublicRelativePath,
} from "./public-evidence.ts";

export * from "./pcb-diff.ts";
export * from "./traceability-chain.ts";

export {
  computeRollbackTreeSha256,
  scanRollbackTree,
  verifyTransactionalRollbackAudit,
  type RollbackFileDigest,
  type RollbackDrillOptions,
  type TransactionalRollbackAudit,
} from "./rollback-drill.ts";

export {
  renderInteractiveReport,
} from "./interactive-report.ts";

export * from "./ablation-report.ts";

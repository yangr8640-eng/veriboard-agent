import {
  copyFile,
  lstat,
  mkdir,
  rm,
  writeFile,
} from "node:fs/promises";

import { join, resolve } from "node:path";

import type {
  EcoOperation,
  HardwareContractDocument,
  RuleViolation,
} from "../../contract-ir/src/index.ts";

import type {
  CrossVerificationReport,
  ModelAuditProposal,
} from "../../cross-verifier/src/index.ts";

import type {
  ManufacturingArtifactsSummary,
  RequirementTraceabilityEntry,
  BomCostComparisonSummary,
  EvidencePackResult,
} from "./index.ts";

import {
  computePcbGeometricDiff,
} from "./pcb-diff.ts";

import {
  buildEvidenceTraceabilityGraph,
  type ReportReadback,
} from "./traceability-chain.ts";

import {
  verifyTransactionalRollbackAudit,
  type TransactionalRollbackAudit,
} from "./rollback-drill.ts";

import {
  publicEvidence,
  stringifyEvidence,
} from "./public-evidence.ts";

import {
  renderInteractiveReport,
} from "./interactive-report.ts";

export interface EvidencePackParams {
  outputDir: string;
  projectName: string;
  contractBefore?: HardwareContractDocument;
  contractAfter: HardwareContractDocument;
  violationsBefore: RuleViolation[];
  violationsAfter: RuleViolation[];
  appliedEco: EcoOperation[];
  crossVerification: CrossVerificationReport;
  manufacturing: ManufacturingArtifactsSummary;
  requirementTraceability?: RequirementTraceabilityEntry[];
  bomCostComparison?: BomCostComparisonSummary;

  dualModelProposals?: {
    proposalA: ModelAuditProposal;
    proposalB: ModelAuditProposal;
  };

  blindAuditContext?: {
    phase: "pre_eco" | "post_synthesis" | "audit";
    violations: RuleViolation[];
    verdict: CrossVerificationReport;
  };

  rollbackAudit?: TransactionalRollbackAudit;
  beforeScreenshots?: ManufacturingArtifactsSummary;
  readback?: ReportReadback;
  benchmarkPassed?: boolean;
  ldoPowerReference?: {
    lcsc: string;
    mpn: string;
    ratedDissipationMw: number;
    referenceAmbientC: number;
    source: string;
  };
}

export interface ReportArtifacts {
  schematic: boolean;
  pcb: boolean;
  schematicBefore: boolean;
  pcbBefore: boolean;
  bom: boolean;
  cpl: boolean;
  gerber: boolean;
}

async function existingFile(
  path: string | undefined
): Promise<boolean> {
  if (!path) return false;

  try {
    const stat = await lstat(path);

    return (
      stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.size > 0
    );
  } catch {
    return false;
  }
}

async function prepareScreenshots(
  params: EvidencePackParams
): Promise<ReportArtifacts> {
  const directory = join(params.outputDir, "screenshots");

  await mkdir(directory, { recursive: true });

  const hasBefore = Boolean(params.contractBefore?.pcbPhysical);

  async function prepare(
    source: string | undefined,
    name: string,
    allowDiscovery: boolean
  ): Promise<boolean> {
    const destination = join(directory, name);

    if (source && await existingFile(source)) {
      if (resolve(source) !== resolve(destination)) {
        await rm(destination, { force: true });
        await copyFile(source, destination);
      }

      return existingFile(destination);
    }

    if (!allowDiscovery) return false;

    return existingFile(destination);
  }

  const [
    schematic,
    pcb,
    schematicBefore,
    pcbBefore,
    bom,
    cpl,
    gerber,
  ] = await Promise.all([
    prepare(
      params.manufacturing.schematicPngPath,
      "schematic.png",
      false
    ),
    prepare(
      params.manufacturing.pcbPngPath,
      "pcb.png",
      false
    ),
    hasBefore
      ? prepare(
          params.beforeScreenshots?.schematicPngPath,
          "schematic-before.png",
          params.beforeScreenshots === undefined
        )
      : Promise.resolve(false),
    hasBefore
      ? prepare(
          params.beforeScreenshots?.pcbPngPath,
          "pcb-before.png",
          params.beforeScreenshots === undefined
        )
      : Promise.resolve(false),
    existingFile(params.manufacturing.bomCsvPath),
    existingFile(params.manufacturing.pickAndPlaceCsvPath),
    existingFile(params.manufacturing.gerberZipPath),
  ]);

  return {
    schematic,
    pcb,
    schematicBefore,
    pcbBefore,
    bom,
    cpl,
    gerber,
  };
}

export function computeLdoPowerReview(
  contract: HardwareContractDocument,
  comparison: BomCostComparisonSummary | undefined,
  reference?: EvidencePackParams["ldoPowerReference"]
) {
  const delta = comparison?.capabilityDelta;

  if (!delta) return null;

  const matched = contract.components.filter(
    (component) =>
      component.role === "ldo" &&
      component.mpn.observed?.trim() ===
        delta.targetMpn.trim()
  );

  const target = matched.length === 1
    ? matched[0]
    : undefined;

  const regulator = target?.regulatorSpec;

  const lcsc =
    target?.lcscPartNumber.observed?.trim() || null;

  const vin = delta.worstCaseVinMaxV;
  const continuousMa = delta.systemContinuousDemandMa;
  const peakMa = delta.systemPeakDemandMa;
  const vout = regulator?.voutV;

  const usable =
    regulator?.topology === "LDO" &&
    vout !== undefined &&
    Number.isFinite(vout) &&
    vout > 0 &&
    Number.isFinite(vin) &&
    vin >= vout &&
    Number.isFinite(continuousMa) &&
    continuousMa >= 0 &&
    Number.isFinite(peakMa) &&
    peakMa >= continuousMa;

  const continuousDropLossMw = usable
    ? Number(((vin - vout!) * continuousMa).toFixed(6))
    : null;

  const peakDropLossMw = usable
    ? Number(((vin - vout!) * peakMa).toFixed(6))
    : null;

  const applicableReference =
    reference &&
    lcsc === reference.lcsc &&
    delta.targetMpn.trim() === reference.mpn.trim() &&
    Number.isFinite(reference.ratedDissipationMw) &&
    reference.ratedDissipationMw > 0 &&
    Number.isFinite(reference.referenceAmbientC)
      ? reference
      : null;

  const exceedsReference =
    applicableReference !== null &&
    continuousDropLossMw !== null
      ? continuousDropLossMw >
        applicableReference.ratedDissipationMw
      : null;

  return {
    targetDesignator: target?.designator ?? null,
    targetMpn: delta.targetMpn,
    targetLcsc: lcsc,
    vinMaxV: vin,
    voutNominalV: vout ?? null,
    continuousMa,
    peakMa,
    ambientC: delta.worstCaseAmbientTempC,
    continuousDropLossMw,
    peakDropLossMw,
    formula: "Pdrop_mW=(Vin_V-Vout_V)*Iout_mA",
    excludesQuiescentCurrent: true,
    reference: applicableReference,
    exceedsReference,
    benchmarkLoadEnvelopePreserved:
      delta.loadEnvelopePreserved,
    status: exceedsReference === true
      ? "EXCEEDS_REFERENCE_PD"
      : "THERMAL_QUALIFICATION_UNVERIFIED",
    hardwareThermalRelease: "HOLD",
  };
}

function resolveReportMode(
  params: EvidencePackParams
): HardwareContractDocument["mode"] {
  const phase = params.blindAuditContext?.phase;

  if (phase === "post_synthesis") {
    return "synthesis";
  }

  if (
    phase === "pre_eco" ||
    phase === "audit" ||
    params.readback?.origin === "audit_headless"
  ) {
    return "diagnosis_eco";
  }

  if (
    params.contractBefore?.mode === "synthesis" &&
    !params.contractBefore.pcbPhysical &&
    params.appliedEco.length === 0
  ) {
    return "synthesis";
  }

  return params.contractAfter.mode;
}

function drcMetrics(
  contract: HardwareContractDocument | undefined,
  violations: RuleViolation[]
) {
  const dfm = contract?.pcbPhysical?.dfm;

  return {
    nativeSchDrc: dfm?.nativeSchDrcErrorCount ?? null,
    nativePcbDrc: dfm?.nativePcbDrcErrorCount ?? null,
    ratlines: dfm?.unroutedRatlineCount ?? null,
    vemreTotal: violations.length,
    vemreP0: violations.filter((v) => v.severity === "P0").length,
    vemreP1: violations.filter((v) => v.severity === "P1").length,
    vemreP2: violations.filter((v) => v.severity === "P2").length,
  };
}

export async function writeEvidencePack(
  params: EvidencePackParams
): Promise<EvidencePackResult> {
  await mkdir(params.outputDir, { recursive: true });

  const assets = await prepareScreenshots(params);

  if (
    params.rollbackAudit &&
    !verifyTransactionalRollbackAudit(params.rollbackAudit)
  ) {
    throw new Error("EVIDENCE_ROLLBACK_AUDIT_INVALID");
  }

  const diff = computePcbGeometricDiff(
    params.contractBefore,
    params.contractAfter,
    params.appliedEco
  );

  const graph = buildEvidenceTraceabilityGraph({
    contractAfter: params.contractAfter,
    violationsBefore: params.violationsBefore,
    violationsAfter: params.violationsAfter,
    diff,
    ...(params.contractBefore
      ? { contractBefore: params.contractBefore }
      : {}),
    ...(params.requirementTraceability
      ? { requirementTraceability: params.requirementTraceability }
      : {}),
    ...(params.readback
      ? { readback: params.readback }
      : {}),
  });

  const drc = {
    before: drcMetrics(
      params.contractBefore,
      params.violationsBefore
    ),
    after: drcMetrics(
      params.contractAfter,
      params.violationsAfter
    ),
  };

  const data = publicEvidence({
    schemaVersion: "3E-E1",
    projectName: params.projectName,
    mode: resolveReportMode(params),
    contractAfterMode: params.contractAfter.mode,
    generatedAtIso: new Date().toISOString(),
    benchmarkPassed: params.benchmarkPassed ?? null,
    drc,
    diff,
    graph,
    assets,
    violationsBefore: params.violationsBefore,
    violationsAfter: params.violationsAfter,
    appliedEco: params.appliedEco,
    crossVerification: params.crossVerification,
    blindAuditContext: params.blindAuditContext ?? null,
    dualModelProposals: params.dualModelProposals ?? null,
    requirementTraceability: params.requirementTraceability ?? [],
    bomCostComparison: params.bomCostComparison ?? null,
    ldoPowerReview: computeLdoPowerReview(
      params.contractAfter,
      params.bomCostComparison,
      params.ldoPowerReference
    ),
    rollbackAudit: params.rollbackAudit ?? null,
    readback: params.readback ?? null,
  });

  if (
    data.rollbackAudit &&
    !verifyTransactionalRollbackAudit(data.rollbackAudit)
  ) {
    throw new Error("EVIDENCE_ROLLBACK_REDACTION_CONFLICT");
  }

  const documents = new Map<string, unknown>([
    ["hardware-contract.json", params.contractAfter],
    ["semantic-violations.json", {
      before: params.violationsBefore,
      after: params.violationsAfter,
    }],
    ["eco-diff.json", params.appliedEco],
    ["model-disagreements.json", params.crossVerification],
    ["drc-before-after.json", drc],
    ["pcb-geometric-diff.json", diff],
    ["evidence-traceability-graph.json", graph],
    ["evidence-metadata.json", {
      schemaVersion: data.schemaVersion,
      generatedAtIso: data.generatedAtIso,
      projectName: data.projectName,
      mode: data.mode,
      contractAfterMode: data.contractAfterMode,
      benchmarkPassed: data.benchmarkPassed,
      hardwareThermalRelease:
        data.ldoPowerReview?.hardwareThermalRelease ?? null,
      readback: data.readback,
      assets,
    }],
  ]);

  const optionalDocuments: Array<[string, unknown]> = [
    ["hardware-contract-before.json", params.contractBefore],
    ["requirement-traceability.json", params.requirementTraceability],
    ["bom-cost-comparison.json", params.bomCostComparison],
    ["ldo-power-review.json", data.ldoPowerReview ?? undefined],
    ["dual-model-proposals.json", params.dualModelProposals],
    ["blind-audit-context.json", params.blindAuditContext],
    ["rollback-audit.json", params.rollbackAudit],
  ];

  for (const [name, value] of optionalDocuments) {
    if (value !== undefined) {
      documents.set(name, value);
    } else {
      await rm(join(params.outputDir, name), { force: true });
    }
  }

  await Promise.all(
    [...documents.entries()].map(
      ([name, value]) =>
        writeFile(
          join(params.outputDir, name),
          stringifyEvidence(value),
          "utf8"
        )
    )
  );

  const htmlReportPath = join(
    params.outputDir,
    "verification-report.html"
  );

  await writeFile(
    htmlReportPath,
    renderInteractiveReport(data),
    "utf8"
  );

  return {
    outputDir: params.outputDir,
    htmlReportPath,
    manufacturing: params.manufacturing,
  };
}

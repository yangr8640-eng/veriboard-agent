import assert from "node:assert/strict";

import type {
  RuleDomain,
} from "../../../packages/contract-ir/src/index.ts";

import type {
  FormatEvidence,
} from "../../project-workspace/src/index.ts";

import {
  createBinding,
  issuePlan,
  type EngineeringPlan,
  type OperationDraft,
} from "./plan.ts";

import {
  classifySupport,
  type LoadEnvelope,
  type MutationAction,
  type SupportReport,
  type DomainQualification,
} from "./support.ts";

import type {
  ProductReadback,
} from "./reader.ts";

import type {
  ProductInspection,
} from "./inspection.ts";

import type {
  DeterministicAnalysis,
} from "./analysis.ts";

import type {
  ProductCatalog,
} from "./catalog.ts";

import type {
  SupplyPlanningResult,
} from "./supply.ts";

export const REPAIR_POLICY_VERSION =
  "rail-width-product-v1";

export interface ProductEvaluation {
  sourceTreeSha256: string;

  format: FormatEvidence;
  raw: ProductReadback;

  inspection: ProductInspection;
  analysis: DeterministicAnalysis;

  catalogDigest: string;
}

export function issueRepairPlan(
  evaluation: ProductEvaluation,
  envelope?: LoadEnvelope
): EngineeringPlan {
  const {
    sourceTreeSha256,
    inspection,
    analysis,
    catalogDigest,
  } = evaluation;

  const binding = createBinding(
    "repair",
    sourceTreeSha256,
    inspection.semanticSnapshot,

    {
      minimumMil: 10,
      temperatureClaim: false,
      policy: REPAIR_POLICY_VERSION,
      catalogDigest,

      ...(envelope
        ? {
            envelope: JSON.parse(
              JSON.stringify(envelope)
            ),
          }
        : {}),
    },

    REPAIR_POLICY_VERSION
  );

  const drafts: OperationDraft[] = [];

  for (const finding of analysis.railWidthFindings) {
    drafts.push({
      key: "RAIL_" + finding.net,

      kind: "UPDATE_TRACE_WIDTH",

      targetRef: finding.net,

      ruleKey: "PRODUCT_RAIL_MINIMUM_10MIL",

      precondition: {
        minimumObservedMil:
          finding.observedMinimumMil,

        segments: finding.segments.map((s) => ({
          id: s.id,
          layer: s.layer,
          width: s.width,
          startX: s.startX,
          startY: s.startY,
          endX: s.endX,
          endY: s.endY,
        })),
      },

      payload: {
        netName: finding.net,

        minimumWidthMil: finding.minimumMil,
        newWidthMil: finding.minimumMil,

        segmentIds: finding.segments
          .map((s) => s.id)
          .sort(),

        scope:
          "ONLY_LISTED_UNDERSIZED_SEGMENTS",

        requireNativeCleanAfterEachEdit: true,
      },

      rationale:
        `将 ${finding.net} 的 ` +
        `${finding.segments.length} 个不足 ` +
        `${finding.minimumMil} mil 的线段提升至工程下限`,

      addressesViolationIds: [
        "PRODUCT-WIDTH-" + finding.net,
      ],

      reversible: true,

      executable:
        !finding.locked &&
        inspection.geometryVerified &&
        inspection.connectivityVerified,

      writes: finding.segments.map(
        (s) => "pcb.trace.width:" + s.id
      ),
    });
  }

  return issuePlan(binding, drafts);
}

export function classifyEvaluation(
  evaluation: ProductEvaluation,
  action: MutationAction,
  catalog: ProductCatalog,
  options: {
    envelope?: LoadEnvelope;
    migration?: SupplyPlanningResult;

    // 由产品服务内部写执行器注册表提供。
    // 禁止直接映射 CLI 或 MCP 请求字段。
    executionStrategyAvailable: boolean;
  }
): SupportReport {
  const {
    raw,
    format,
    analysis,
    inspection,
    sourceTreeSha256,
  } = evaluation;

  assert.equal(
    catalog.digest,
    evaluation.catalogDigest,
    "CATALOG_CHANGED_DURING_EVALUATION"
  );

  const features = [
    ...analysis.unsupportedFeatures,
  ];

  const pcb = raw.pcbs[0];

  const requiredRules: RuleDomain[] = [
    "E08_PIN_PAD_MAP",
    "M11_JLC_DFM",
  ];

  const presentRails = [
    analysis.inputRail,
    analysis.regulatedRail,
    analysis.groundRail,
  ];

  const railCoverage =
    presentRails.every(
      (net) =>
        Boolean(net) &&
        pcb?.traces.some(
          (t) =>
            t.net === net &&
            (t.layer === 1 || t.layer === 2)
        ) === true
    );

  if (!railCoverage) {
    features.push(
      "ACTIVE_POWER_RAIL_GEOMETRY_MISSING"
    );
  }

  if (
    action === "migrate" &&
    pcb?.vias.some((v) => v.locked !== false)
  ) {
    features.push(
      "MIGRATION_VIA_LOCK_STATE_UNPROVEN"
    );
  }

  if (
    action === "migrate" &&
    !analysis.contract?.components.some(
      (c) =>
        c.designator === "U1" &&
        c.lcscPartNumber.observed === "C2891839"
    )
  ) {
    features.push("MIGRATION_SOURCE_NOT_QUALIFIED");
  }

  const strategyId = action === "repair"
    ? REPAIR_POLICY_VERSION
    : "whole-order-product-v1";

  const qualification: DomainQualification = {
    action,
    strategyId,

    sourceTreeSha256,

    semanticSha256:
      inspection.semanticSha256,

    requiredRules,

    topologyMatched:
      Boolean(analysis.contract) &&
      railCoverage &&
      inspection.connectivityVerified,

    geometryVerified:
      inspection.geometryVerified &&
      pcb?.outlineVerifiedRectangle === true,

    executionStrategyVerified:
      options.executionStrategyAvailable === true,

    ...(action === "migrate"
      ? {
          sourceBomMatched:
            options.migration !== undefined &&
            options.migration.rejectionReason !==
              "UNSUPPORTED_SOURCE_BOM" &&
            options.migration.rejectionReason !==
              "SOURCE_NET_CONFLICT",

          wholeOrderFeasible:
            (
              options.migration?.status ===
                "MIGRATE" ||
              options.migration?.status === "KEEP"
            ) &&
            options.migration.plan.operations.every(
              (op) => op.executable && op.reversible
            ),
        }
      : {}),
  };

  return classifySupport({
    action,

    sourceTreeSha256,

    semanticSha256:
      inspection.semanticSha256,

    projectUuid: raw.projectUuid,

    manifestReadable: format.manifestPassed,

    streamState:
      format.passed ? "PASSED" : "FAILED",

    boardCount: format.profile.boards.length,

    schematicCount:
      format.profile.schematics.length,

    sheetCount: format.profile.sheets.length,
    pcbCount: format.profile.pcbs.length,

    documentsMatched: raw.allDocumentsMatched,

    liveReadbackComplete:
      raw.documentErrors.length === 0 &&
      raw.pages.length ===
        format.profile.sheets.length &&
      raw.pcbs.length ===
        format.profile.pcbs.length,

    stackup: pcb?.stackup,

    components: inspection.bindings.map(
      (b) => b.observation
    ),

    componentSetsMatched:
      inspection.componentSetsMatched,

    connectivityVerified:
      inspection.connectivityVerified,

    unsupportedCopperCount:
      inspection.unsupportedCopperCount,

    observedInterfaces:
      analysis.observedInterfaces,

    executedRules: analysis.executedRules,

    unsupportedFeatures: [
      ...new Set(features),
    ].sort(),

    native: raw.native,

    qualification,

    ...(options.envelope
      ? { loadEnvelope: options.envelope }
      : {}),
  });
}

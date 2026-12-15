import assert from "node:assert/strict";

import {
  AssertionError,
} from "node:assert";

import {
  inspectProjectFormat,
  scanTree,

  type ProjectWorkspace,
  type ScopedLcedaAdapter,
  type SessionScope,
} from "../../project-workspace/src/index.ts";

import {
  nativeZero,
} from "./evidence.ts";

import {
  validateLoadEnvelope,
  type LoadEnvelope,
  type MutationAction,
} from "./support.ts";

import {
  selectOperations,
  type EngineeringPlan,
} from "./plan.ts";

import {
  loadProductCatalog,
  type ProductCatalog,
} from "./catalog.ts";

import {
  readProductProject,
} from "./reader.ts";

import {
  inspectProduct,
} from "./inspection.ts";

import {
  analyzeProduct,
} from "./analysis.ts";

import {
  issueRepairPlan,
  classifyEvaluation,
  type ProductEvaluation,
} from "./planning.ts";

import {
  planControlledMigration,
  supplyBoardFromInspection,
  type SupplyPlanningResult,
} from "./supply.ts";

import {
  writeSelectedWidths,
  writeSelectedMigration,
  readSurgicalBoard,
  type ProductWriteReceipt,
} from "./native-writers.ts";

import {
  verifyCandidateDelta,
} from "./verification.ts";

export interface MutationRequest {
  action: MutationAction;

  selectedOpIds?: readonly string[];

  planSha256?: string;
  dryRun: boolean;

  envelope?: LoadEnvelope;

  batch?: number;
  outOfStock?: readonly string[];
}

export function supportsMutationRuntime(
  mode: unknown,
  version: unknown
): boolean {
  return (
    mode === "HALF_OFFLINE" &&
    typeof version === "string" &&
    /\b4\.1\.128(?:\.|\b)/.test(version)
  );
}

export async function requireMutationRuntime(
  adapter: Pick<
    ScopedLcedaAdapter,
    "queryMode" | "getVersionBanner"
  >
): Promise<void> {
  const [mode, version] = await Promise.all([
    adapter.queryMode(),
    adapter.getVersionBanner(),
  ]);

  assert(
    mode.ok &&
      supportsMutationRuntime(
        mode.value.mode,
        version
      ),

    "UNSUPPORTED_MUTATION_DOMAIN:EDITOR_RUNTIME"
  );
}

function knownSupplySourceFailure(
  error: unknown
): boolean {
  return (
    error instanceof AssertionError &&

    /^(?:SUPPLY_SOURCE_BINDING_REQUIRED|SUPPLY_SOURCE_REGULATOR_MISSING|SOURCE_NET_CONFLICT|SUPPLY_BULK_TOPOLOGY)(?:$|:|\r?\n)/
      .test(error.message)
  );
}

export function migrationEnvelopePending(
  evaluation: ProductEvaluation,

  catalog: ProductCatalog,

  executorRegistered: boolean
): boolean {
  if (
    !executorRegistered ||

    !evaluation.format.passed ||

    !nativeZero(evaluation.raw.native) ||

    !evaluation.raw.allDocumentsMatched ||

    evaluation.raw.documentErrors.length !== 0 ||

    !evaluation.inspection.paired ||

    !evaluation.inspection.geometryVerified ||

    !evaluation.inspection.connectivityVerified ||

    !evaluation.inspection.componentSetsMatched ||

    evaluation.inspection
      .unknownOrCustom.length !== 0 ||

    evaluation.inspection
      .unsupportedCopperCount !== 0 ||

    !evaluation.inspection.stackup.valid ||

    evaluation.inspection.stackup
      .copperLayers !== 2 ||

    evaluation.raw.pcbs.length !== 1 ||

    !evaluation.raw.pcbs[0]!
      .outlineVerifiedRectangle ||

    !evaluation.analysis.contract ||

    evaluation.analysis.unsupportedFeatures
      .length !== 0 ||

    !evaluation.analysis.executedRules
      .includes("E08_PIN_PAD_MAP") ||

    !evaluation.analysis.executedRules
      .includes("M11_JLC_DFM") ||

    evaluation.analysis.findings.some(
      (finding) =>
        finding.severity === "P0" ||
        finding.severity === "P1"
    )
  ) {
    return false;
  }

  if (
    evaluation.analysis.executedRules.includes(
      "E06_DECOUPLING_3D"
    ) &&

    (
      evaluation.analysis.decoupling.length === 0 ||

      evaluation.analysis.decoupling.some(
        (d) =>
          d.measured !== true ||
          d.passed !== true ||
          d.distanceMm === null ||

          !Number.isFinite(d.distanceMm) ||
          d.distanceMm < 0 ||

          !Number.isFinite(d.limitMm) ||
          d.limitMm <= 0 ||

          d.distanceMm > d.limitMm
      )
    )
  ) {
    return false;
  }

  const preliminary = classifyEvaluation(
    evaluation,

    "migrate",

    catalog,

    {
      executionStrategyAvailable: true,
    }
  );

  // 缺失 envelope 时不可签发 L4。
  // 只有其余可独立核实的资格全部成立才允许追问。
  const pending = new Set([
    "LOAD_ENVELOPE_UNPROVEN",

    "WHOLE_ORDER_NOT_QUALIFIED",
  ]);

  if (
    preliminary.level !== "L3" ||

    preliminary.autoMutationAllowed ||

    !preliminary.blockedReasons.every(
      (reason) => pending.has(reason)
    )
  ) {
    return false;
  }

  try {
    const source = supplyBoardFromInspection(
      evaluation.inspection
    );

    if (source.components.U1 !== "C2891839") {
      return false;
    }

    for (const [
      refs,

      sourceId,
    ] of catalog.pricing.groups) {
      if (
        !refs.every(
          (ref) =>
            source.components[ref] === sourceId
        )
      ) {
        return false;
      }
    }

    return true;
  } catch (error) {
    if (knownSupplySourceFailure(error)) {
      return false;
    }

    throw error;
  }
}

export function mutationPreflightStatus(
  input: {
    action: MutationAction;

    level: "L0" | "L1" | "L2" | "L3" | "L4";

    autoMutationAllowed: boolean;

    envelopeSupplied: boolean;

    eligibleForEnvelope: boolean;

    migrationProblem: boolean;

    migrationStatus?:
      | "MIGRATE"
      | "KEEP"
      | "REFUSE"
      | "SELECTION_INFEASIBLE";

    requestedPlanSha256?: string;

    issuedPlanSha256?: string;

    operationCount: number;

    selectionCount: number;
  }
) {
  if (
    input.action === "migrate" &&

    !input.envelopeSupplied &&

    input.eligibleForEnvelope
  ) {
    return {
      status: "NEEDS_CLARIFICATION" as const,

      denialStage: "LOAD_ENVELOPE" as const,
    };
  }

  if (
    input.level !== "L4" ||

    input.autoMutationAllowed !== true ||

    input.migrationProblem
  ) {
    return {
      status: "UNSUPPORTED_DOMAIN" as const,

      denialStage: "SUPPORT_DOMAIN" as const,
    };
  }

  if (
    input.action === "migrate" &&
    !input.envelopeSupplied
  ) {
    return {
      status: "NEEDS_CLARIFICATION" as const,

      denialStage: "LOAD_ENVELOPE" as const,
    };
  }

  if (
    input.migrationStatus === "REFUSE" ||

    input.migrationStatus ===
      "SELECTION_INFEASIBLE"
  ) {
    return {
      status: "BLOCKED" as const,

      denialStage: "SUPPLY_FEASIBILITY" as const,
    };
  }

  if (
    input.requestedPlanSha256 !== undefined &&

    input.requestedPlanSha256 !==
      input.issuedPlanSha256
  ) {
    return {
      status: "STALE_PLAN" as const,

      denialStage: "PLAN_BINDING" as const,
    };
  }

  if (
    input.migrationStatus === "KEEP" ||

    input.operationCount === 0
  ) {
    return {
      status: "NO_CHANGE" as const,

      denialStage: null,
    };
  }

  if (input.selectionCount === 0) {
    return {
      status: "INVALID_REQUEST" as const,

      denialStage: "OPERATION_SELECTION" as const,
    };
  }

  return {
    status: "DRY_RUN" as const,

    denialStage: null,
  };
}

export function determineMutation(
  evaluation: ProductEvaluation,
  catalog: ProductCatalog,
  request: MutationRequest,

  executorRegistered: boolean
) {
  const envelope = request.envelope
    ? validateLoadEnvelope(
        request.envelope,
        evaluation.sourceTreeSha256
      )
    : undefined;

  let migration:
    | SupplyPlanningResult
    | undefined;

  let migrationProblem: string | undefined;

  let plan: EngineeringPlan | null = null;

  if (request.action === "migrate") {
    if (envelope) {
      try {
        const board = supplyBoardFromInspection(
          evaluation.inspection
        );

        migration = planControlledMigration(
          board,

          evaluation.sourceTreeSha256,

          evaluation.inspection.semanticSnapshot,

          catalog,

          {
            batchSizeBoards: request.batch ?? 100,

            outOfStock: request.outOfStock ?? [],

            envelope,

            selectedOpIds: request.selectedOpIds,
          }
        );

        plan = migration.plan;
      } catch (error) {
        const message = error instanceof Error
          ? error.message
          : String(error);

        if (knownSupplySourceFailure(error)) {
          migrationProblem = message;
        } else {
          throw error;
        }
      }
    }
  } else {
    plan = issueRepairPlan(
      evaluation,
      envelope
    );
  }

  const blockers =
    evaluation.analysis.findings.filter(
      (v) =>
        v.severity === "P0" ||
        v.severity === "P1"
    );

  const unresolved = blockers.filter((v) => {
    if (request.action !== "repair") return true;

    if (
      v.rule !== "P09_CURRENT_CAPACITY" &&
      v.id !== "M11-MINWIDTH"
    ) return true;

    if (v.id === "M11-MINWIDTH") {
      return !evaluation.analysis.railWidthFindings
        .some(
          (f) => f.observedMinimumMil < 5
        );
    }

    return !evaluation.analysis.railWidthFindings
      .some(
        (f) => v.affectedNets.includes(f.net)
      );
  });

  const needsDecoupling =
    evaluation.analysis.executedRules.includes(
      "E06_DECOUPLING_3D"
    );

  const completeDecoupling =
    !needsDecoupling ||
    (
      evaluation.analysis.decoupling.length > 0 &&
      evaluation.analysis.decoupling.every(
        (d) =>
          d.measured === true &&
          d.passed === true &&
          d.distanceMm !== null &&
          Number.isFinite(d.distanceMm) &&
          d.distanceMm >= 0 &&
          Number.isFinite(d.limitMm) &&
          d.limitMm > 0 &&
          d.distanceMm <= d.limitMm
      )
    );

  const supportedExecutor =
    executorRegistered &&
    unresolved.length === 0 &&
    completeDecoupling &&
    nativeZero(evaluation.raw.native) &&
    (
      request.action === "repair" ||
      (
        Boolean(envelope) &&
        migration !== undefined &&
        (
          migration.status === "MIGRATE" ||
          migration.status === "KEEP"
        )
      )
    );

  const support = classifyEvaluation(
    evaluation,
    request.action,
    catalog,

    {
      envelope,
      migration,

      executionStrategyAvailable:
        supportedExecutor,
    }
  );

  const available = Boolean(
    plan &&
    plan.operations.length > 0 &&
    support.autoMutationAllowed &&
    support.level === "L4"
  );

  const selection = (
    plan &&

    support.level === "L4" &&

    support.autoMutationAllowed === true &&

    (
      request.action === "repair" ||
      migration?.status === "MIGRATE"
    )
  )
    ? selectOperations(
        plan,
        plan.binding,
        support,

        {
          dryRun: request.dryRun || !available,

          selectedOpIds: request.selectedOpIds,

          expectedPlanSha256:
            request.planSha256,
        }
      )
    : null;

  return {
    plan,
    migration,
    migrationProblem,

    support,
    selection,

    unsupportedBlockingIds:
      unresolved.map((v) => v.id),

    available,
  };
}

async function evaluateScope(
  adapter: ScopedLcedaAdapter,
  scope: SessionScope,

  catalog: ProductCatalog,

  sourceTreeSha256: string,
  envelope?: LoadEnvelope
): Promise<ProductEvaluation> {
  const format = await inspectProjectFormat(
    adapter,
    scope.manifestPath
  );

  assert(
    format.passed,
    "TRANSACTION_FORMAT_FAILED"
  );

  const raw = await readProductProject(
    adapter,
    scope,
    format
  );

  const inspection = inspectProduct(raw, catalog);

  const analysis = analyzeProduct(
    raw,
    inspection,
    catalog,
    envelope
  );

  return {
    sourceTreeSha256,

    format,
    raw,
    inspection,
    analysis,

    catalogDigest: catalog.digest,
  };
}

export async function executeMutation(
  workspace: ProjectWorkspace,

  adapter: ScopedLcedaAdapter,

  initial: ProductEvaluation,

  catalog: ProductCatalog,

  request: MutationRequest
) {
  assert(
    request.dryRun === false,
    "MUTATION_REQUIRES_EXPLICIT_APPLY"
  );

  assert(
    typeof request.planSha256 === "string" &&
      /^[a-f0-9]{64}$/.test(request.planSha256),
    "STALE_OR_MISSING_PLAN_SHA256"
  );

  await requireMutationRuntime(adapter);

  const authorized = determineMutation(
    initial,
    catalog,
    request,
    true
  );

  assert(
    authorized.plan &&
      authorized.support.level === "L4" &&
      authorized.support.autoMutationAllowed &&
      authorized.selection?.authorizedToWrite &&
      authorized.selection.dryRun === false,
    "UNSUPPORTED_MUTATION_DOMAIN"
  );

  const approved = authorized.selection;
  const planSha256 = authorized.plan.planSha256;

  assert.equal(
    planSha256,
    request.planSha256,
    "STALE_PLAN_BINDING"
  );

  const tx = await workspace.transact({
    adapter,

    async write(scope): Promise<ProductWriteReceipt> {
      const freshCatalog = await loadProductCatalog();

      assert.equal(
        freshCatalog.digest,
        catalog.digest,
        "CATALOG_CHANGED_BEFORE_WRITE"
      );

      const fresh = await evaluateScope(
        adapter,
        scope,

        freshCatalog,

        workspace.originalTreeSha256,
        request.envelope
      );

      assert.equal(
        fresh.inspection.semanticSha256,
        initial.inspection.semanticSha256,
        "STALE_PLAN_SEMANTIC_SNAPSHOT"
      );

      assert.deepEqual(
        fresh.format.profile,
        initial.format.profile,
        "STALE_PROJECT_DOCUMENT_SET"
      );

      await requireMutationRuntime(adapter);

      await scope.assertLive();

      const freshAuthorization = determineMutation(
        fresh,
        freshCatalog,
        request,
        true
      );

      assert(
        freshAuthorization.selection
          ?.authorizedToWrite,

        "FRESH_MUTATION_NOT_AUTHORIZED"
      );

      assert.equal(
        freshAuthorization.plan?.planSha256,
        planSha256,
        "STALE_PLAN_RECOMPUTATION"
      );

      assert.deepEqual(
        freshAuthorization.selection
          .selectedOpIds,

        approved.selectedOpIds,

        "STALE_SELECTED_OPERATION_SET"
      );

      assert.equal(
        scanTree(scope.directory).treeSha256,
        workspace.originalTreeSha256,

        "WORKING_BYTES_CHANGED_BEFORE_WRITE"
      );

      scope.checkSource(
        "IMMEDIATELY_BEFORE_ECO"
      );

      await scope.assertLive();

      if (request.action === "repair") {
        return writeSelectedWidths(
          adapter,
          scope,
          fresh,
          freshAuthorization.selection
        );
      }

      assert(
        freshAuthorization.migration,
        "MIGRATION_PLAN_MISSING"
      );

      return writeSelectedMigration(
        adapter,
        scope,
        fresh,
        freshAuthorization.migration,
        freshAuthorization.selection,
        freshCatalog
      );
    },

    async verify(scope, receipt) {
      const candidateCatalog =
        await loadProductCatalog();

      assert.equal(
        candidateCatalog.digest,
        catalog.digest,
        "CATALOG_CHANGED_BEFORE_VERIFICATION"
      );

      const candidate = await evaluateScope(
        adapter,
        scope,

        candidateCatalog,

        workspace.originalTreeSha256,

        request.envelope
      );

      assert.notEqual(
        candidate.raw.projectUuid,
        initial.raw.projectUuid,
        "CANDIDATE_RUNTIME_PROJECT_ID_REUSED"
      );

      if (receipt.kind === "migrate") {
        const surgical = await readSurgicalBoard(
          adapter,
          scope
        );

        assert.deepEqual(
          surgical.sku,
          receipt.expectedSku,
          "CANDIDATE_SURGICAL_SKU_MISMATCH"
        );

        assert.deepEqual(
          surgical.nets,
          receipt.expectedNets,
          "CANDIDATE_SURGICAL_NET_MISMATCH"
        );

        assert.deepEqual(
          surgical.poses,
          receipt.expectedPoses,
          "CANDIDATE_SURGICAL_POSE_DRIFT"
        );
      }

      if (receipt.kind === "repair") {
        const candidateManifest = scanTree(
          scope.directory
        );

        const baseline = workspace.baseline;

        for (const old of baseline.entries) {
          if (
            old.kind !== "file" ||
            !/\.esch2$/i.test(old.path)
          ) continue;

          const actual =
            candidateManifest.entries.find(
              (e) => e.path === old.path
            );

          assert.deepEqual(
            actual,
            old,
            "WIDTH_REPAIR_CHANGED_SCHEMATIC"
          );
        }
      }

      const delta = verifyCandidateDelta(
        initial,

        candidate,

        approved,
        receipt,

        candidateCatalog,

        authorized.migration,

        request.batch ?? 100
      );

      scope.checkSource(
        "INDEPENDENT_VERIFICATION_COMPLETE"
      );

      return {
        ...delta,

        planSha256,

        sourceTreeSha256:
          workspace.originalTreeSha256,

        preSemanticSha256:
          initial.inspection.semanticSha256,

        postSemanticSha256:
          candidate.inspection.semanticSha256,

        candidateTreeSha256:
          scope.treeSha256,

        format: candidate.format,

        native: candidate.raw.native,

        bindings:
          candidate.inspection.bindings,

        contract:
          candidate.analysis.contract,

        findings:
          candidate.analysis.findings,

        decoupling:
          candidate.analysis.decoupling,

        executedRules:
          candidate.analysis.executedRules,

        limitations:
          candidate.analysis.limitations,

        unsupportedFeatures:
          candidate.analysis.unsupportedFeatures,

        railWidthFindings:
          candidate.analysis.railWidthFindings,

        postBinding: {
          componentSetsMatched:
            candidate.inspection.componentSetsMatched,

          geometryVerified:
            candidate.inspection.geometryVerified,

          connectivityVerified:
            candidate.inspection.connectivityVerified,

          unsupportedCopperCount:
            candidate.inspection.unsupportedCopperCount,

          unknownOrCustom:
            candidate.inspection.unknownOrCustom,

          lockedTraceIds:
            candidate.inspection.lockedTraceIds,

          records:
            candidate.inspection.bindings,

          problems:
            candidate.inspection.problems,
        },

        postObserved: {
          boardCount:
            candidate.format.profile.boards.length,

          sheetCount:
            candidate.raw.pages.length,

          pcbCount:
            candidate.raw.pcbs.length,

          componentCount:
            candidate.inspection.bindings.length,

          traceCount:
            candidate.raw.pcbs.reduce(
              (n, p) => n + p.traces.length,
              0
            ),

          viaCount:
            candidate.raw.pcbs.reduce(
              (n, p) => n + p.vias.length,
              0
            ),

          layers:
            candidate.inspection.stackup.copperLayers,

          stackup:
            candidate.inspection.stackup,
        },

        postPerDocument:
          candidate.raw.perDocument,

        postDocumentErrors:
          candidate.raw.documentErrors,

        hardwareRelease: "HOLD",

        writerReceipt: receipt,
      };
    },
  });

  return {
    status: "PASS" as const,

    applied: true,

    dryRun: false,

    scope:
      tx.verification.scope,

    sourceTreeSha256:
      workspace.originalTreeSha256,

    originalChangedBytes: 0,

    plan: authorized.plan,
    support: authorized.support,

    selectedOpIds: approved.selectedOpIds,

    executedOpIds:
      tx.verification.executedOpIds,

    resultDirectory: tx.resultDirectory,

    projectFile: tx.projectFile,

    workspaceRoot: tx.root,

    audit: tx.audit,

    verification: tx.verification,

    migration:
      authorized.migration ?? null,

    lifecycle: adapter.lifecycle,

    hardwareRelease: "HOLD",
  };
}

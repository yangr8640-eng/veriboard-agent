import assert from "node:assert/strict";

import { join } from "node:path";

import {
  createWorkspace,
  inspectProjectFormat,
  ScopedLcedaAdapter,
  writePrivate,
  type ProjectWorkspace,
} from "../../project-workspace/src/index.ts";

import {
  runDualModelBlindAudit,
  type CriticBProviderId,
} from "../../runtime/cross-verifier.ts";

import {
  planBoard,
} from "../../runtime/planner.ts";

import type {
  LlmMode,
} from "../../runtime/llm-gateway.ts";

import {
  assertMode,
} from "../../runtime/cache-policy.ts";

import {
  diagnoseEngine,
  exitCode,
  type EngineeringStatus,
} from "./evidence.ts";

import {
  auditWithExternal,
  createWithExternal,

  type ExternalEngineeringOptions,
} from "./external-engineering.ts";

import type {
  PlannerOutcome,
} from "../../runtime/planner.ts";

import {
  validateLoadEnvelope,
  type LoadEnvelope,
} from "./support.ts";

import {
  loadProductCatalog,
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
  supplyBoardFromInspection,
  planControlledMigration,
  validateBatchSize,
  normalizeOutOfStock,
  type SupplyPlanningResult,
} from "./supply.ts";

import {
  selectOperations,
} from "./plan.ts";

import {
  loadPlannerCatalogContext,
  extractRequirementLocks,
} from "../../runtime/planner.ts";

import {
  independentRejection,
  proveRegulatorLimits,
} from "./rejection.ts";

import {
  determineMutation,
  executeMutation,
  supportsMutationRuntime,

  type MutationRequest,
} from "./mutation.ts";

import {
  newSynthesisJournal,
  synthesizeAndPublish,
} from "./synthesis.ts";

export interface CommonOptions {
  bin?: string;
  out?: string;

  llm?: LlmMode;

  criticB?: CriticBProviderId;
  cacheDir?: string;
}

export interface ProjectOptions extends CommonOptions {
  project: string;

  envelope?: LoadEnvelope;

  external?: ExternalEngineeringOptions;
}

export interface RepairOptions extends ProjectOptions {
  dryRun?: boolean;
  selectedOpIds?: string[];

  planSha256?: string;
}

export interface MigrationOptions extends RepairOptions {
  batch?: number;
  outOfStock?: string[];
}

export interface CreateOptions extends CommonOptions {
  spec: string;

  dryRun?: boolean;

  external?: ExternalEngineeringOptions;
}

export type EngineeringCommand =
  | "doctor"
  | "audit"
  | "verify"
  | "create"
  | "repair"
  | "migrate";

export interface EngineeringResult {
  schemaVersion: "engineering-service-v1";

  command: EngineeringCommand;

  status: EngineeringStatus;
  exitCode: number;

  [key: string]: unknown;
}

export function engineeringResult(
  command: EngineeringCommand,
  status: EngineeringStatus,
  data: Record<string, unknown> = {}
): EngineeringResult {
  return {
    ...data,
    schemaVersion: "engineering-service-v1",
    command,
    status,
    exitCode: exitCode(status),
  };
}

function errorMessage(error: unknown): string {
  return (
    error instanceof Error
      ? error.message
      : String(error)
  ).slice(0, 2000);
}

function errorStatus(
  error: unknown,
  workspace?: ProjectWorkspace
): EngineeringStatus {
  const message = errorMessage(error);

  if (
    /EXTERNAL_OPTIONS_NOT_ALLOWED_ON_INTERNAL_EXECUTOR/
      .test(message)
  ) {
    return "INVALID_REQUEST";
  }

  if (
    workspace?.checkpoints.some(
      (c) => !c.identical
    ) ||
    /ORIGINAL_PROJECT_CHANGED/.test(message)
  ) {
    return "ORIGINAL_CHANGED";
  }

  if (
    /SESSION_CLOSE_UNCONFIRMED|SESSION_ID_REUSED|AUTO_ROUTE_CANCEL_UNCONFIRMED|AUTO_ROUTE_START_UNCONFIRMED|AUTO_ROUTE_NO_JOB_ID|CLI timed out/.test(
      message
    )
  ) {
    return "SESSION_UNCONFIRMED";
  }

  if (
    /STALE_|PLAN_SHA256|CATALOG_CHANGED/.test(
      message
    )
  ) {
    return "STALE_PLAN";
  }

  if (
    /UNSUPPORTED_MUTATION_DOMAIN|MUTATION_SUPPORT_GATE/.test(
      message
    )
  ) {
    return "UNSUPPORTED_DOMAIN";
  }

  if (
    /PRODUCT_LAYOUT_SEARCH_EXHAUSTED/.test(
      message
    )
  ) {
    return "SEARCH_EXHAUSTED";
  }

  if (
    /UNKNOWN_OR_UNAVAILABLE_MIGRATION|INVALID_PROJECT_ARGUMENT|INVALID_CREATE_SPEC|UNKNOWN_SELECTED_OPERATION|INVALID_DRY_RUN|INVALID_PLAN_ACTION/.test(
      message
    )
  ) {
    return "INVALID_REQUEST";
  }

  if (
    workspace?.state === "QUARANTINED"
  ) {
    return "ROLLBACK_FAILED";
  }

  if (
    /SESSION_CLOSE_UNCONFIRMED|SESSION_ID_REUSED/.test(
      message
    )
  ) {
    return "SESSION_UNCONFIRMED";
  }

  if (
    /STALE_PLAN|STALE_OR_MISSING_PLAN|STALE_SUPPORT/.test(
      message
    )
  ) {
    return "STALE_PLAN";
  }

  if (
    /INVALID_BATCH|INVALID_STOCKOUT|UNKNOWN_STOCKOUT|INVALID_MIGRATION_SELECTION|DUPLICATE_OR_INVALID_SELECTION|UNKNOWN_SELECTED_OPERATION|MISSING_SELECTED_DEPENDENCY|INCOMPLETE_ATOMIC_GROUP/.test(
      message
    )
  ) {
    return "INVALID_REQUEST";
  }

  if (
    /LOAD_ENVELOPE/.test(message)
  ) {
    return "NEEDS_CLARIFICATION";
  }

  if (
    /CACHE_MISS|LlmCacheMissError/.test(message)
  ) {
    return "CACHE_MISS";
  }

  return "EXECUTION_FAILED";
}

function validateOptions(options: CommonOptions): void {
  assertMode(options.llm ?? "off");

  assert(
    options.criticB === undefined ||
      options.criticB === "claude" ||
      options.criticB === "agy",
    "INVALID_CRITIC_B"
  );
}

export async function doctor(
  options: CommonOptions = {}
): Promise<EngineeringResult> {
  try {
    validateOptions(options);

    const adapter = new ScopedLcedaAdapter(
      options.bin
    );

    const [version, health, mode, sessions] =
      await Promise.all([
        adapter.getVersionBanner(),

        adapter.doctor(),

        adapter.queryMode(),

        adapter.listSessions(),
      ]);

    const nodeVersion = process.versions.node;

    const entries =
      sessions.ok &&
      Array.isArray(sessions.value) &&
      sessions.value.every(
        (s) =>
          s &&
          typeof s.sessionId === "string" &&
          s.sessionId.trim().length > 0
      )
        ? sessions.value
        : null;

    const alive = entries
      ? entries.filter(
          (s) => s.status !== "closed"
        )
      : null;

    const diagnosis = diagnoseEngine({
      nodeVersion,

      editorVersion: version,

      runMode: mode.ok
        ? mode.value.mode
        : null,

      health: health.ok
        ? health.value
        : null,

      sessionInventoryMeasured:
        entries !== null,

      activeSessions:
        alive?.length ?? null,

      allListedSessionsClosed:
        entries !== null &&
        entries.every(
          (s) => s.status === "closed"
        ),
    });

    return engineeringResult(
      "doctor",

      diagnosis.engineReady
        ? "READY"
        : "BLOCKED",

      {
        ...diagnosis,

        nodeVersion,

        editorVersion: version,

        cli: health.ok
          ? health.value
          : health.error,

        runMode: mode.ok
          ? mode.value.mode
          : null,

        activeSessions:
          alive?.length ?? null,

        userGuiSessions: alive
          ? alive.filter(
              (s) => s.origin === "user"
            ).length
          : null,

        cliHeadlessSessions: alive
          ? alive.filter(
              (s) =>
                s.origin === "cli" &&
                s.headless === true
            ).length
          : null,

        unknownOriginSessions: alive
          ? alive.filter(
              (s) =>
                s.origin !== "user" &&
                s.origin !== "cli"
            ).length
          : null,

        sessionInventoryMeasured:
          entries !== null,

        eprj3LocalReady:
          mode.ok &&
          (
            mode.value.mode === "HALF_OFFLINE" ||
            mode.value.mode === "OFFLINE"
          ),

        bridgeConnected:
          health.ok
            ? health.value.connected
            : null,

        hardwareRelease: "HOLD",
      }
    );
  } catch (error) {
    return engineeringResult(
      "doctor",

      "EXECUTION_FAILED",

      {
        nodeVersion: process.versions.node,

        engineReadiness: "UNAVAILABLE",

        engineReady: false,

        calibratedEditor: false,

        reason: "ENGINE_PROBE_FAILED",

        message:
          "无法执行本地EDA环境探测，请检查编辑器安装及二进制路径。",

        error: errorMessage(error),

        hardwareRelease: "HOLD",
      }
    );
  }
}

export async function evaluateExistingProject(
  workspace: ProjectWorkspace,
  adapter: ScopedLcedaAdapter,
  envelope?: LoadEnvelope
) {
  const catalog = await loadProductCatalog();

  const format = await inspectProjectFormat(
    adapter,
    workspace.workingDirectory
  );

  assert(
    format.passed,
    "PRIMARY_STREAM_FORMAT_FAILED"
  );

  const raw = await workspace.read(
    adapter,
    (scope) =>
      readProductProject(
        adapter,
        scope,
        format
      )
  );

  const inspection = inspectProduct(
    raw,
    catalog
  );

  const analysis = analyzeProduct(
    raw,
    inspection,
    catalog,
    envelope
  );

  const evaluation: ProductEvaluation = {
    sourceTreeSha256:
      workspace.originalTreeSha256,

    format,
    raw,

    inspection,
    analysis,

    catalogDigest: catalog.digest,
  };

  return { evaluation, catalog };
}

export function statusForInspection(
  evaluation: ProductEvaluation,
  level: "L0" | "L1" | "L2" | "L3" | "L4"
): EngineeringStatus {
  const {
    raw,
    analysis,
    inspection,
    format,
  } = evaluation;

  const native = raw.native;

  const positiveNativeFinding = [
    native.schDrc,
    native.pcbDrc,
    native.ratlines,
  ].some(
    (m) =>
      m.state === "MEASURED" &&
      m.value > 0
  );

  const blockingVemre = analysis.findings.some(
    (v) =>
      v.severity === "P0" ||
      v.severity === "P1"
  );

  const blockingDecoupling =
    analysis.decoupling.some(
      (d) =>
        d.measured === true &&
        d.passed === false
    );

  if (
    !format.passed ||
    positiveNativeFinding ||
    blockingVemre ||
    blockingDecoupling ||
    analysis.railWidthFindings.length > 0
  ) {
    return "BLOCKED";
  }

  if (level === "L0") {
    return "UNSUPPORTED_DOMAIN";
  }

  if (
    raw.documentErrors.length > 0 ||
    !native.complete ||
    !native.schWarningsIncluded ||
    !native.strictPcbPassed ||
    !native.passed
  ) {
    return "UNMEASURED";
  }

  if (
    level === "L1" ||
    level === "L2" ||
    !raw.allDocumentsMatched ||
    !inspection.paired ||
    !inspection.componentSetsMatched ||
    !inspection.connectivityVerified ||
    !inspection.geometryVerified ||
    inspection.unknownOrCustom.length > 0 ||
    !inspection.stackup.valid ||
    inspection.stackup.copperLayers !== 2 ||
    inspection.unsupportedCopperCount !== 0 ||
    analysis.contract === null ||
    analysis.unsupportedFeatures.length > 0
  ) {
    return "PARTIAL_SUPPORT";
  }

  if (
    !analysis.executedRules.includes(
      "E08_PIN_PAD_MAP"
    ) ||
    !analysis.executedRules.includes(
      "M11_JLC_DFM"
    )
  ) {
    return "UNMEASURED";
  }

  if (
    analysis.executedRules.includes(
      "E06_DECOUPLING_3D"
    ) &&
    (
      analysis.decoupling.length === 0 ||
      analysis.decoupling.some(
        (d) =>
          !d.measured ||
          d.passed === null ||
          d.distanceMm === null ||
          !Number.isFinite(d.distanceMm) ||
          d.distanceMm < 0
      )
    )
  ) {
    return "UNMEASURED";
  }

  return "PASS";
}

async function existing(
  command: "audit" | "verify" | "repair" | "migrate",

  options:
    | ProjectOptions
    | RepairOptions
    | MigrationOptions
): Promise<EngineeringResult> {
  let workspace: ProjectWorkspace | undefined;
  let adapter: ScopedLcedaAdapter | undefined;

  let transactionStarted = false;

  try {
    validateOptions(options);

    assert(
      options.external === undefined,

      "EXTERNAL_OPTIONS_NOT_ALLOWED_ON_INTERNAL_EXECUTOR"
    );

    assert(
      typeof options.project === "string" &&
        options.project.trim(),
      "INVALID_PROJECT_ARGUMENT"
    );

    const mutating =
      command === "repair" ||
      command === "migrate";

    const mutation = options as MigrationOptions;

    assert(
      mutation.selectedOpIds === undefined ||
        (
          Array.isArray(mutation.selectedOpIds) &&
          mutation.selectedOpIds.length > 0 &&
          mutation.selectedOpIds.every(
            (id) =>
              typeof id === "string" &&
              /^op_[a-f0-9]{64}$/.test(id)
          ) &&
          new Set(mutation.selectedOpIds).size ===
            mutation.selectedOpIds.length
        ),
      "DUPLICATE_OR_INVALID_SELECTION"
    );

    const apply =
      mutating && mutation.dryRun === false;

    assert(
      mutation.dryRun === undefined ||
        typeof mutation.dryRun === "boolean",
      "INVALID_DRY_RUN_FLAG"
    );

    if (apply) {
      assert(
        typeof mutation.planSha256 === "string" &&
          /^[a-f0-9]{64}$/.test(
            mutation.planSha256
          ),
        "STALE_OR_MISSING_PLAN_SHA256"
      );
    }

    adapter = new ScopedLcedaAdapter(options.bin);

    const mode = await adapter.queryMode();

    assert(
      mode.ok &&
        (
          mode.value.mode === "HALF_OFFLINE" ||
          mode.value.mode === "OFFLINE"
        ),
      "LOCAL_PROJECT_MODE_REQUIRED"
    );

    const version = await adapter.getVersionBanner();

    const registered = supportsMutationRuntime(
      mode.value.mode,
      version
    );

    workspace = createWorkspace(
      options.project,
      options.out
    );

    const envelope = options.envelope === undefined
      ? undefined
      : validateLoadEnvelope(
          options.envelope,
          workspace.originalTreeSha256
        );

    const { evaluation, catalog } =
      await evaluateExistingProject(
        workspace,
        adapter,
        envelope
      );

    const {
      raw,
      analysis,
      inspection,
    } = evaluation;

    const action =
      command === "migrate"
        ? "migrate"
        : "repair";

    const request: MutationRequest = {
      action,

      dryRun: !apply,

      selectedOpIds: mutating
        ? mutation.selectedOpIds
        : undefined,

      planSha256: mutating
        ? mutation.planSha256
        : undefined,

      envelope,

      ...(command === "migrate"
        ? {
            batch: mutation.batch ?? 100,
            outOfStock: mutation.outOfStock ?? [],
          }
        : {}),
    };

    if (command === "migrate") {
      validateBatchSize(request.batch);

      normalizeOutOfStock(
        request.outOfStock ?? []
      );
    }

    // 先生成无写权限的预演结果。
    // apply 的计划身份由下面独立校验。
    const prepared = determineMutation(
      evaluation,
      catalog,

      {
        ...request,
        dryRun: true,
        planSha256: undefined,
      },

      registered
    );

    const {
      support,
      plan,
      selection,
      migration,
      migrationProblem,
    } = prepared;

    const reportFile = join(
      workspace.root,
      "engineering-report.json"
    );

    const base = {
      editorVersion: version,

      originalTreeSha256:
        workspace.originalTreeSha256,

      semanticSha256:
        inspection.semanticSha256,

      catalogDigest:
        catalog.digest,

      catalogQuarantined:
        catalog.quarantined,

      format: evaluation.format,

      native: raw.native,
      perDocument: raw.perDocument,

      documentErrors: raw.documentErrors,

      support,

      observed: {
        boardCount:
          evaluation.format.profile.boards.length,

        sheetCount: raw.pages.length,

        pcbCount: raw.pcbs.length,

        componentCount:
          inspection.bindings.length,

        traceCount: raw.pcbs.reduce(
          (n, p) => n + p.traces.length,
          0
        ),

        viaCount: raw.pcbs.reduce(
          (n, p) => n + p.vias.length,
          0
        ),

        layers:
          inspection.stackup.copperLayers,

        stackup: inspection.stackup,
      },

      binding: {
        componentSetsMatched:
          inspection.componentSetsMatched,

        geometryVerified:
          inspection.geometryVerified,

        connectivityVerified:
          inspection.connectivityVerified,

        unsupportedCopperCount:
          inspection.unsupportedCopperCount,

        unknownOrCustom:
          inspection.unknownOrCustom,

        lockedTraceIds:
          inspection.lockedTraceIds,

        records: inspection.bindings,

        problems: inspection.problems,
      },

      findings: analysis.findings,

      executedRules:
        analysis.executedRules,

      railWidthFindings:
        analysis.railWidthFindings,

      decoupling:
        analysis.decoupling,

      limitations:
        analysis.limitations,

      plan,

      planSha256: plan?.planSha256 ?? null,

      selection,

      migration: migration ?? null,

      migrationProblem: migrationProblem ?? null,

      unsupportedBlockingIds:
        prepared.unsupportedBlockingIds,

      hardwareRelease: "HOLD",

      workspaceRoot: workspace.root,
    };

    let blindAudit = null;

    if (
      command !== "verify" &&
      (options.llm ?? "off") !== "off" &&
      analysis.contract &&
      inspection.connectivityVerified &&
      inspection.geometryVerified
    ) {
      const repairPlan = issueRepairPlan(
        evaluation,
        envelope
      );

      blindAudit = await runDualModelBlindAudit(
        analysis.contract,
        analysis.findings,

        repairPlan.operations.map((op) => ({
          opId: op.opId,

          kind: op.kind,
          targetRef: op.targetRef,

          reversible: op.reversible,
          rationale: op.rationale,

          addressesViolationIds:
            op.addressesViolationIds,

          payload:
            op.payload as Record<string, unknown>,
        })),

        {
          llmMode: options.llm ?? "off",

          criticBProvider:
            options.criticB ?? "claude",

          purposePrefix: "product-audit-v1",

          reasoningEffort: "ultra",

          ...(options.llm === "live"
            ? {
                cacheDir: join(
                  workspace.root,
                  "llm-live"
                ),
              }
            : options.cacheDir
              ? { cacheDir: options.cacheDir }
              : {}),
        }
      );
    }

    workspace.checkSource(
      "PRODUCT_EVALUATION_COMPLETE"
    );

    writePrivate(
      join(workspace.root, "readback.json"),

      JSON.stringify(raw, null, 2) + "\n"
    );

    if (analysis.contract) {
      writePrivate(
        join(
          workspace.root,
          "observed-contract.json"
        ),

        JSON.stringify(
          analysis.contract,
          null,
          2
        ) + "\n"
      );
    }

    let status = statusForInspection(
      evaluation,
      support.level
    );

    if (mutating) {
      if (command === "migrate" && !envelope) {
        status = "NEEDS_CLARIFICATION";
      } else if (migrationProblem) {
        status = "UNSUPPORTED_DOMAIN";
      } else if (
        migration?.status === "REFUSE" ||
        migration?.status === "SELECTION_INFEASIBLE"
      ) {
        status = "BLOCKED";
      } else if (
        !raw.native.complete
      ) {
        status = "UNMEASURED";
      } else if (
        !raw.native.passed ||
        prepared.unsupportedBlockingIds.length > 0
      ) {
        status = "BLOCKED";
      } else if (
        !support.autoMutationAllowed ||
        support.level !== "L4"
      ) {
        status = "UNSUPPORTED_DOMAIN";
      } else if (
        mutation.planSha256 !== undefined &&
        mutation.planSha256 !== plan?.planSha256
      ) {
        status = "STALE_PLAN";
      } else if (
        migration?.status === "KEEP" ||
        plan?.operations.length === 0
      ) {
        status = "NO_CHANGE";
      } else if (
        !selection ||
        selection.selectedOperations.length === 0
      ) {
        status = "INVALID_REQUEST";
      } else {
        status = "DRY_RUN";
      }
    }

    if (apply && status === "DRY_RUN") {
      assert(
        prepared.available &&
          plan &&
          plan.planSha256 === mutation.planSha256,
        "STALE_PLAN_BINDING"
      );

      writePrivate(
        join(
          workspace.root,
          "pre-apply-report.json"
        ),

        JSON.stringify({
          ...base,

          blindAudit,

          lifecycle: adapter.lifecycle,

          sourceCheckpoints:
            workspace.checkpoints,
        }, null, 2) + "\n"
      );

      transactionStarted = true;

      const result = await executeMutation(
        workspace,

        adapter,

        evaluation,
        catalog,

        request
      );

      const post = result.verification;

      const boardStatus: EngineeringStatus =
        post.findings.some(
          (v) =>
            v.severity === "P0" ||
            v.severity === "P1"
        ) ||
        post.railWidthFindings.length > 0
          ? "BLOCKED"
          : post.unsupportedFeatures.length > 0
            ? "PARTIAL_SUPPORT"
            : "PASS";

      return engineeringResult(
        command,
        "PASS",

        {
          ...result,

          editorVersion: version,

          operationStatus: "PASS",

          boardStatus,

          wholeBoardPolicySatisfied:
            boardStatus === "PASS",

          remainingOperationCount:
            post.railWidthFindings.length,

          evidenceScope:
            "INDEPENDENT_CANDIDATE_READBACK",

          supportScope:
            "SOURCE_MUTATION_AUTHORIZATION",

          // 原计划及原工程证据集中保留。
          before: base,

          originalTreeSha256:
            workspace.originalTreeSha256,

          originalChangedBytes: 0,

          catalogDigest: catalog.digest,

          semanticSha256:
            post.postSemanticSha256,

          preSemanticSha256:
            post.preSemanticSha256,

          candidateTreeSha256:
            post.candidateTreeSha256,

          format: post.format,

          native: post.native,

          perDocument: post.postPerDocument,

          documentErrors:
            post.postDocumentErrors,

          observed: post.postObserved,

          binding: post.postBinding,

          findings: post.findings,

          railWidthFindings:
            post.railWidthFindings,

          decoupling: post.decoupling,

          executedRules: post.executedRules,

          limitations: post.limitations,

          blindAudit,

          blindAuditScope:
            blindAudit
              ? "PRE_ECO_ONLY"
              : "NONE",

          planSha256:
            result.plan.planSha256,

          reportFile: join(
            result.resultDirectory,
            "verification.json"
          ),

          auditManifestFile: join(
            result.resultDirectory,
            "audit-manifest.json"
          ),

          sourceCheckpoints:
            workspace.checkpoints,

          sessions: adapter.receipts,

          lifecycle: adapter.lifecycle,

          selection: {
            dryRun: false,

            planSha256:
              result.plan.planSha256,

            selectedOpIds:
              result.selectedOpIds,

            executedOpIds:
              result.executedOpIds,

            applied: true,
          },

          hardwareRelease: "HOLD",
        }
      );
    }

    if (
      (options.llm ?? "off") !== "off" &&
      !blindAudit &&
      status === "PASS"
    ) {
      status = "PARTIAL_SUPPORT";
    }

    workspace.checkSource(
      "PRODUCT_REPORT_COMPLETE"
    );

    const result = engineeringResult(
      command,
      status,

      {
        ...base,

        blindAudit,

        modelRequested:
          options.llm ?? "off",

        modelParticipation:
          blindAudit
            ? "DUAL_BLIND_AUDIT"
            : "NONE",

        dryRun: mutating && !apply,

        applyRequested: apply,

        applied: false,

        originalChangedBytes: 0,

        sourceCheckpoints:
          workspace.checkpoints,

        sessions: adapter.receipts,
        lifecycle: adapter.lifecycle,

        reportFile,
      }
    );

    writePrivate(
      reportFile,
      JSON.stringify(result, null, 2) + "\n"
    );

    return result;
  } catch (error) {
    let sourceConfirmed = false;

    let secondaryError: string | undefined;

    if (workspace) {
      try {
        workspace.checkSource(
          "PRODUCT_ERROR_FINAL"
        );

        sourceConfirmed = true;
      } catch (secondary) {
        secondaryError =
          errorMessage(secondary);
      }
    }

    let status = errorStatus(
      error,
      workspace
    );

    if (
      transactionStarted &&
      workspace?.state === "ROLLED_BACK" &&
      status === "EXECUTION_FAILED"
    ) {
      status = "ROLLED_BACK";
    }

    if (
      adapter?.lifecycle.some(
        (r) =>
          r.status === "CLOSE_UNCONFIRMED"
      )
    ) {
      status = "SESSION_UNCONFIRMED";
    }

    if (
      workspace?.checkpoints.some(
        (c) => !c.identical
      )
    ) {
      status = "ORIGINAL_CHANGED";
    }

    const diagnostic = engineeringResult(
      command,
      status,

      {
        applied: false,

        transactionStarted,

        error: errorMessage(error),

        causes:
          error instanceof AggregateError
            ? error.errors.map(
                (e) => errorMessage(e)
              )
            : [],

        secondaryError,

        workspaceRoot:
          workspace?.root ?? null,

        workspaceState:
          workspace?.state ?? null,

        workspaceRecoveryMethod:
          workspace?.recoveryMethod ?? null,

        originalTreeSha256:
          workspace?.originalTreeSha256 ?? null,

        originalChangedBytes:
          sourceConfirmed &&
          workspace?.checkpoints.every(
            (c) => c.identical
          )
            ? 0
            : null,

        sourceCheckpoints:
          workspace?.checkpoints ?? [],

        sessions: adapter?.receipts ?? [],
        lifecycle: adapter?.lifecycle ?? [],

        hardwareRelease: "HOLD",
      }
    );

    if (workspace) {
      try {
        writePrivate(
          join(
            workspace.root,
            "failure-report.json"
          ),

          JSON.stringify(diagnostic, null, 2) +
            "\n"
        );
      } catch (reportError) {
        diagnostic.reportError =
          errorMessage(reportError);
      }
    }

    return diagnostic;
  }
}

export function audit(
  options: ProjectOptions
): Promise<EngineeringResult> {
  if (options.external === undefined) {
    return existing("audit", options);
  }

  const {
    external: _external,
    ...local
  } = options;

  return auditWithExternal(
    options,

    () => existing(
      "audit",

      {
        ...local,

        llm: "off",

        criticB: undefined,

        cacheDir: undefined,
      }
    )
  );
}

export function verify(
  options: ProjectOptions
): Promise<EngineeringResult> {
  return existing("verify", {
    ...options,
    llm: "off",
  });
}

export function repair(
  options: RepairOptions
): Promise<EngineeringResult> {
  return existing("repair", options);
}

export function migrate(
  options: MigrationOptions
): Promise<EngineeringResult> {
  return existing("migrate", options);
}

export async function planCreation(
  options: CreateOptions
) {
  validateOptions(options);

  assert(
    options.external === undefined,

    "USE_APPROVED_EXTERNAL_CREATE_ENTRYPOINT"
  );

  assert(
    typeof options.spec === "string" &&
      options.spec.trim().length > 0 &&
      options.spec.length <= 32_768,
    "INVALID_CREATE_SPEC"
  );

  const mode = options.llm ?? "off";

  const outcome = await planBoard(
    options.spec.trim(),

    {
      mode,

      reasoningEffort: "ultra",
      projectName: "veriboard-product",

      excludedLcscIds: ["C82942"],

      maxAttempts: 3,

      ...(options.cacheDir
        ? { cacheDir: options.cacheDir }
        : {}),
    }
  );

  return outcome;
}

async function createCore(
  options: CreateOptions,

  suppliedOutcome?: PlannerOutcome
): Promise<EngineeringResult> {
  const journal = newSynthesisJournal();

  let adapter:
    | ScopedLcedaAdapter
    | undefined;

  try {
    validateOptions(options);

    assert(
      typeof options.spec === "string" &&
        options.spec.trim().length > 0 &&
        options.spec.length <= 32_768,
      "INVALID_CREATE_SPEC"
    );

    const mode = options.llm ?? "off";

    const context =
      await loadPlannerCatalogContext();

    const locks = extractRequirementLocks(
      options.spec.trim(),
      context.admitted
    );

    if (
      mode === "off" &&
      suppliedOutcome === undefined
    ) {
      return engineeringResult(
        "create",
        "LLM_REQUIRED",

        {
          locks,

          clarificationNeeded:
            locks.clarificationNeeded ?? [],

          createdProjects: 0,
          modelCalls: 0,
          applied: false,

          message:
            "自然语言规划需要显式启用 live 或 replay。",
        }
      );
    }

    const earlyProof = independentRejection(
      locks,
      context.admitted
    );

    if (earlyProof) {
      return engineeringResult(
        "create",
        "REJECTED_INFEASIBLE",

        {
          locks,

          rejection: earlyProof.report,
          numericProof: earlyProof.proof,

          createdProjects: 0,
          modelCalls: 0,
          applied: false,
        }
      );
    }

    const outcome =
      suppliedOutcome ??
      await planCreation(options);

    const base = {
      locks: outcome.locks,
      llmMeta: outcome.llmMeta,

      createdProjects: 0,
      applied: false,
    };

    switch (outcome.status) {
      case "LLM_REQUIRED":
        return engineeringResult(
          "create",
          "LLM_REQUIRED",

          {
            ...base,
            message: outcome.message,
          }
        );

      case "NEEDS_CLARIFICATION":
        return engineeringResult(
          "create",
          "NEEDS_CLARIFICATION",

          {
            ...base,
            reasons: outcome.reasons,
          }
        );

      case "CACHE_MISS":
        return engineeringResult(
          "create",
          "CACHE_MISS",

          {
            ...base,
            requestHash: outcome.requestHash,
          }
        );

      case "SEARCH_EXHAUSTED":
        return engineeringResult(
          "create",
          "SEARCH_EXHAUSTED",

          {
            ...base,

            feedbackHistory:
              outcome.feedbackHistory,
          }
        );

      case "INFRA_ERROR":
        return engineeringResult(
          "create",
          "EXECUTION_FAILED",

          {
            ...base,
            error: outcome.message,
          }
        );

      case "REJECTED": {
        const proof = independentRejection(
          outcome.locks,

          context.admitted,

          outcome.rejection
        );

        const catalogScreen = proveRegulatorLimits(
          outcome.locks,
          context.admitted
        );

        return engineeringResult(
          "create",

          proof
            ? "REJECTED_INFEASIBLE"
            : "BLOCKED",

          {
            ...base,

            rejection:
              proof?.report ??
              outcome.rejection,

            numericProof:
              proof?.proof ?? null,

            catalogScreen,

            catalogScreenIsUniversalProof: false,

            independentNumericProof:
              proof
                ? "CONFIRMED"
                : "UNPROVEN",
          }
        );
      }

      case "FEASIBLE": {
        assert(
          outcome.preflight.passed &&
            !outcome.preflight
              .simulatedVemreViolations.some(
                (v) =>
                  v.severity === "P0" ||
                  v.severity === "P1"
              ),

          "CREATE_PREFLIGHT_REJECTED"
        );

        if (options.dryRun === true) {
          return engineeringResult(
            "create",
            "DRY_RUN",

            {
              ...base,

              dryRun: true,

              boardPlan: outcome.plan,
              contract: outcome.contract,

              preflight: outcome.preflight,

              selectedLcscByBlockId:
                outcome.selectedLcscByBlockId,
            }
          );
        }

        adapter = new ScopedLcedaAdapter(
          options.bin
        );

        const result =
          await synthesizeAndPublish(
            adapter,
            outcome,
            journal,
            options.out
          );

        return engineeringResult(
          "create",
          "PASS",

          {
            ...result,

            locks: outcome.locks,

            boardPlan: outcome.plan,

            llmMeta: outcome.llmMeta,

            selectedLcscByBlockId:
              outcome.selectedLcscByBlockId,

            preflight: outcome.preflight,

            native:
              result.verification.native,

            findings:
              result.verification.findings,

            synthesisJournal: journal,

            dryRun: false,
            applied: true,

            originalChangedBytes: null,

            originalProtectionScope:
              "NEWLY_CREATED_PROJECT_ONLY",

            reportFile: join(
              result.resultDirectory,
              "verification.json"
            ),
          }
        );
      }
    }
  } catch (error) {
    let status = errorStatus(error);

    if (
      adapter?.lifecycle.some(
        (r) =>
          r.status === "CLOSE_UNCONFIRMED"
      )
    ) {
      status = "SESSION_UNCONFIRMED";
    }

    return engineeringResult(
      "create",
      status,

      {
        error: errorMessage(error),

        createdProjects:
          journal.createdProjects,

        synthesisJournal: journal,

        lifecycle:
          adapter?.lifecycle ?? [],

        applied: false,

        hardwareRelease: "HOLD",
      }
    );
  }
}

export async function create(
  options: CreateOptions
): Promise<EngineeringResult> {
  if (options.external === undefined) {
    return createCore(options);
  }

  const {
    external: _external,
    ...local
  } = options;

  return createWithExternal(
    options,

    (outcome) =>
      createCore(
        {
          ...local,

          llm: "off",

          criticB: undefined,

          cacheDir: undefined,
        },

        outcome
      )
  );
}

export const engineeringService = Object.freeze({
  doctor,
  audit,
  verify,
  create,
  repair,
  migrate,
});

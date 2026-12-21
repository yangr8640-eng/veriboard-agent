import assert from "node:assert/strict";

import { join } from "node:path";

import {
  createWorkspace,
  prepareDocuments,
  ScopedLcedaAdapter,
  writePrivate,
  type ProjectWorkspace,
  type WorkspaceRecoveryDiagnostics,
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
  type ProductCatalog,
} from "./catalog.ts";

import {
  observeProject,
  structuralObservation,
  diagnosticFields,
  diagnosticStatus,

  type DiagnosticObservation,
  type FullObservation,
} from "./applicability.ts";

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
  migrationEnvelopePending,
  mutationPreflightStatus,

  type MutationRequest,
} from "./mutation.ts";

import {
  newSynthesisJournal,
  synthesizeAndPublish,
} from "./synthesis.ts";

import {
  smtReview,
} from "./smt/service.ts";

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
  | "migrate"
  | "smt-review";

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

function failureErrorTree(
  error: unknown,
  seen = new Set<object>()
): unknown[] {
  if (
    error !== null &&
    typeof error === "object"
  ) {
    const object = error as object;

    if (seen.has(object)) {
      return [];
    }

    seen.add(object);
  }

  const values: unknown[] = [error];

  if (error instanceof AggregateError) {
    for (const child of error.errors) {
      values.push(
        ...failureErrorTree(child, seen)
      );
    }
  }

  if (
    error instanceof Error &&
    "cause" in error
  ) {
    values.push(
      ...failureErrorTree(error.cause, seen)
    );
  }

  return values;
}

function failureMessages(
  error: unknown
): string[] {
  return failureErrorTree(error)
    .map(errorMessage)
    .filter((message) => message.length > 0);
}

export function failureCauses(
  error: unknown
): string[] {
  if (!(error instanceof AggregateError)) {
    return [];
  }

  return failureErrorTree(error)
    .slice(1)
    .map(errorMessage)
    .filter((message) => message.length > 0);
}

export interface OperatorGuidance {
  code: string;
  message: string;
  safeRetry: boolean;
  steps: string[];
}

export function operatorGuidanceForStatus(
  status: EngineeringStatus,
  recovery:
    | WorkspaceRecoveryDiagnostics
    | null = null
): OperatorGuidance {
  switch (status) {
    case "ROLLED_BACK":
      return {
        code: "RECOVERY_ROLLED_BACK",
        message:
          "隔离工作区已恢复到事务前快照，原工程保持未改变。",
        safeRetry: true,
        steps: [
          "确认报告中的源工程检查点全部 identical=true。",
          "确认所有 CLI 无头会话 closeConfirmed=true。",
          "可在新的隔离工作区重新执行事务。",
        ],
      };

    case "ROLLBACK_FAILED":
      return {
        code: "RECOVERY_ROLLBACK_FAILED",
        message:
          "恢复改名或发布结果撤回失败，隔离现场已保留。",
        safeRetry: false,
        steps: [
          "先读取 failure-report.json。",
          "核对 recovery.rename 的最终错误码和重试次数。",
          "保留 quarantine 现场，完成会话账本核验后再处理。",
          "严禁对用户桌面 GUI 执行 lceda-pro stop。",
        ],
      };

    case "SESSION_UNCONFIRMED":
      return {
        code: "RECOVERY_SESSION_UNCONFIRMED",
        message:
          "无头会话关闭状态未完成确认，当前工作区禁止移动和再次写入。",
        safeRetry: false,
        steps: [
          "保留 working 目录和全部故障证据。",
          "核对 lifecycle 中 closeConfirmed、status 和 errorCode。",
          "会话状态确认前禁止重试写入。",
          "严禁对用户桌面 GUI 执行 lceda-pro stop。",
        ],
      };

    case "ORIGINAL_CHANGED":
      return {
        code: "RECOVERY_ORIGINAL_CHANGED",
        message:
          "源工程检查点发生变化，事务已停止。",
        safeRetry: false,
        steps: [
          "保留当前失败报告和源工程变化证据。",
          "重新确认用户当前源工程路径和内容摘要。",
          "基于当前源工程重新创建隔离工作区。",
        ],
      };

    case "EXECUTION_FAILED":
      return {
        code: "RECOVERY_EXECUTION_FAILED",
        message:
          recovery?.outcome === "QUARANTINED"
            ? "工程执行失败，工作区已隔离保存。"
            : "工程执行失败，尚未形成可发布结果。",
        safeRetry: false,
        steps: [
          "读取 failure-report.json 和生命周期账本。",
          "确认 publicationCount 与 result.present。",
          "修复根因后从新的隔离工作区重新开始。",
        ],
      };

    default:
      return {
        code: "RECOVERY_NO_FAILURE",
        message: "当前结果没有恢复处置要求。",
        safeRetry: true,
        steps: [],
      };
  }
}

function workspaceEvidence(
  workspace: ProjectWorkspace | undefined,
  adapter: ScopedLcedaAdapter | undefined
): Record<string, unknown> {
  const lifecycle = adapter?.lifecycle ?? [];
  const recovery = workspace
    ?.recoveryDiagnostics ?? null;

  return {
    workspaceState:
      workspace?.state ?? null,

    workspaceRecoveryMethod:
      workspace?.recoveryMethod ?? null,

    workspaceRecovery:
      recovery,

    openedHeadlessSessions:
      lifecycle.length,

    confirmedClosedSessions:
      lifecycle.filter(
        (record) => record.closeConfirmed
      ).length,

    publicationCount:
      recovery?.result.publicationCount ?? 0,

    resultPresent:
      recovery?.result.present ?? null,

    failureReportRelativePath:
      workspace
        ? "failure-report.json"
        : null,
  };
}

export function errorStatus(
  error: unknown,
  workspace?: ProjectWorkspace,
  transactionStarted = false
): EngineeringStatus {
  const messages = failureMessages(error);
  const combined = messages.join("\n");
  const recovery =
    workspace?.recoveryDiagnostics ?? null;

  const sourceChanged =
    Boolean(
      workspace?.checkpoints.some(
        (checkpoint) => !checkpoint.identical
      )
    ) ||
    recovery?.source.confirmedUnchanged ===
      false ||
    /ORIGINAL_PROJECT_CHANGED|ORIGINAL_DIRECTORY_CHANGED|ORIGINAL_SNAPSHOT_CHANGED|PROTECTED_WORKING_CHANGED/
      .test(combined);

  if (
    /EXTERNAL_OPTIONS_NOT_ALLOWED_ON_INTERNAL_EXECUTOR/
      .test(combined)
  ) {
    return "INVALID_REQUEST";
  }

  if (sourceChanged) {
    return "ORIGINAL_CHANGED";
  }

  const sessionUnconfirmed =
    /SESSION_CLOSE_UNCONFIRMED|SESSION_ID_REUSED|AUTO_ROUTE_CANCEL_UNCONFIRMED|AUTO_ROUTE_START_UNCONFIRMED|AUTO_ROUTE_NO_JOB_ID|CLI timed out|SessionCloseUnconfirmedError/
      .test(combined) ||
    recovery?.uncertain === true ||
    (recovery?.sessions.unconfirmedSessions ?? 0) > 0;

  if (sessionUnconfirmed) {
    return "SESSION_UNCONFIRMED";
  }

  if (
    /STALE_|PLAN_SHA256|CATALOG_CHANGED/
      .test(combined)
  ) {
    return "STALE_PLAN";
  }

  if (
    /UNSUPPORTED_MUTATION_DOMAIN|MUTATION_SUPPORT_GATE/
      .test(combined)
  ) {
    return "UNSUPPORTED_DOMAIN";
  }

  if (
    /PRODUCT_LAYOUT_SEARCH_EXHAUSTED/
      .test(combined)
  ) {
    return "SEARCH_EXHAUSTED";
  }

  if (
    /UNKNOWN_OR_UNAVAILABLE_MIGRATION|INVALID_PROJECT_ARGUMENT|INVALID_CREATE_SPEC|UNKNOWN_SELECTED_OPERATION|INVALID_DRY_RUN|INVALID_PLAN_ACTION/
      .test(combined)
  ) {
    return "INVALID_REQUEST";
  }

  if (
    /INVALID_BATCH|INVALID_STOCKOUT|UNKNOWN_STOCKOUT|INVALID_MIGRATION_SELECTION|DUPLICATE_OR_INVALID_SELECTION|UNKNOWN_SELECTED_OPERATION|MISSING_SELECTED_DEPENDENCY|INCOMPLETE_ATOMIC_GROUP/
      .test(combined)
  ) {
    return "INVALID_REQUEST";
  }

  if (
    /LOAD_ENVELOPE/.test(combined)
  ) {
    return "NEEDS_CLARIFICATION";
  }

  if (
    /CACHE_MISS|LlmCacheMissError/.test(combined)
  ) {
    return "CACHE_MISS";
  }

  if (
    transactionStarted &&
    (
      recovery?.outcome ===
        "ROLLBACK_FAILED" ||
      recovery?.outcome ===
        "RESULT_RETRACTION_FAILED" ||
      workspace?.state === "QUARANTINED" ||
      /WORKSPACE_FAILURE_WITH_INVARIANT_VIOLATIONS|PUBLISHED_RESULT_RETRACTION_FAILED/
        .test(combined)
    )
  ) {
    return "ROLLBACK_FAILED";
  }

  if (
    transactionStarted &&
    (
      workspace?.state === "ROLLED_BACK" ||
      recovery?.outcome ===
        "READ_ONLY_VERIFIED_UNCHANGED" ||
      recovery?.outcome ===
        "SNAPSHOT_RESTORED"
    )
  ) {
    return "ROLLED_BACK";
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

function evaluateFullObservation(
  workspace: ProjectWorkspace,

  observed: FullObservation,

  catalog: ProductCatalog,

  envelope?: LoadEnvelope
): ProductEvaluation {
  assert(
    observed.format.passed &&

    observed.scratch.disposition ===
      "IDENTICAL",

    "STRICT_PRODUCT_OBSERVATION_REQUIRED"
  );

  const inspection = inspectProduct(
    observed.raw,

    catalog
  );

  const analysis = analyzeProduct(
    observed.raw,

    inspection,

    catalog,

    envelope
  );

  return {
    sourceTreeSha256:
      workspace.originalTreeSha256,

    format: observed.format,

    raw: observed.raw,

    inspection,

    analysis,

    catalogDigest: catalog.digest,
  };
}

/**
 * 保留供已有内部调用者使用的完整评估接口。
 *
 * 未取得完整评估资格时拒绝创建 ProductEvaluation。
 */
export async function evaluateExistingProject(
  workspace: ProjectWorkspace,

  adapter: ScopedLcedaAdapter,

  envelope?: LoadEnvelope
) {
  workspace.checkProtected(
    "PRODUCT_FULL_PREPARE"
  );

  const input = prepareDocuments(workspace);

  assert.equal(
    input.kind,

    "DOCUMENTS_READY",

    "PRIMARY_DOCUMENT_STRUCTURE_FAILED"
  );

  const mode = await adapter.queryMode();

  assert(
    mode.ok &&

      (
        mode.value.mode === "HALF_OFFLINE" ||
        mode.value.mode === "OFFLINE"
      ),

    "LOCAL_PROJECT_MODE_REQUIRED"
  );

  const catalog = await loadProductCatalog();

  const observed = await observeProject(
    workspace,

    adapter,

    input,

    catalog,

    mode.value.mode
  );

  assert(
    observed.kind === "FULL",

    "FULL_PRODUCT_EVALUATION_UNAVAILABLE"
  );

  const evaluation =
    evaluateFullObservation(
      workspace,

      observed,

      catalog,

      envelope
    );

  return {
    evaluation,
    catalog,
  };
}

type ExistingCommand =
  | "audit"
  | "verify"
  | "repair"
  | "migrate";

function finishDiagnostic(
  command: ExistingCommand,

  options: ProjectOptions,

  workspace: ProjectWorkspace,

  observation: DiagnosticObservation,

  adapter?: ScopedLcedaAdapter,

  version?: string,

  catalog?: ProductCatalog
): EngineeringResult {
  const mutation =
    command === "repair" ||
    command === "migrate";

  const apply =
    mutation &&
    (options as RepairOptions).dryRun === false;

  const action =
    command === "migrate"
      ? "migrate" as const

      : "repair" as const;

  const status = diagnosticStatus(
    observation,

    mutation
  );

  const fields = diagnosticFields(
    observation,

    action,

    workspace.originalTreeSha256
  );

  workspace.checkProtected(
    "PRODUCT_DIAGNOSTIC_COMPLETE"
  );

  const sessions = adapter?.receipts ?? [];

  const lifecycle = adapter?.lifecycle ?? [];

  const expectedSessions =
    observation.scratch === null
      ? 0
      : 1;

  assert.equal(
    sessions.length,

    expectedSessions,

    "PRODUCT_SESSION_RECEIPT_COUNT"
  );

  assert.equal(
    lifecycle.length,

    expectedSessions,

    "PRODUCT_SESSION_LIFECYCLE_COUNT"
  );

  if (expectedSessions === 1) {
    const life = lifecycle[0]!;
    const receipt = sessions[0]!;

    assert(
      life.status === "CLOSED" &&

      life.requestedProject &&
      life.originVerified &&
      life.pathVerified &&
      life.callbackEntered &&
      life.callbackSucceeded === true &&
      life.closeConfirmed === true &&

      receipt.sessionId === life.sessionId &&
      receipt.closed === true &&
      receipt.headless === true &&
      receipt.origin === "cli" &&
      receipt.pathVerified === true,

      "PRODUCT_SESSION_CLOSE_UNCONFIRMED"
    );
  }

  const reportFile = join(
    workspace.root,

    "engineering-report.json"
  );

  const result = engineeringResult(
    command,

    status,

    {
      ...fields,

      editorVersion: version ?? null,

      catalogDigest:
        catalog?.digest ?? null,

      catalogQuarantined:
        catalog?.quarantined ?? [],

      workspaceRoot:
        workspace.root,

      workspaceState:
        workspace.state,

      workspaceRecoveryMethod:
        workspace.recoveryMethod,

      workspaceRecovery:
        workspace.recoveryDiagnostics,

      publicationCount:
        workspace.recoveryDiagnostics
          .result.publicationCount,

      resultPresent:
        workspace.recoveryDiagnostics
          .result.present,

      failureReportRelativePath:
        "failure-report.json",

      operatorGuidance:
        operatorGuidanceForStatus(
          status,
          workspace.recoveryDiagnostics
        ),

      originalTreeSha256:
        workspace.originalTreeSha256,

      originalChangedBytes: 0,

      originalModifiedProjects: 0,

      sourceCheckpoints:
        workspace.checkpoints,

      protectedCheckpoints:
        workspace.protectedCheckpoints,

      sessions,
      lifecycle,

      openedHeadlessSessions:
        lifecycle.length,

      confirmedClosedSessions:
        lifecycle.filter(
          (r) => r.closeConfirmed
        ).length,

      modelRequested:
        options.llm ?? "off",

      dryRun: mutation && !apply,

      applyRequested: apply,

      denialStage:
        mutation &&
        status === "UNSUPPORTED_DOMAIN"
          ? "SUPPORT_DOMAIN"
          : null,

      unsafeMutationAuthorizations: 0,

      unsafeMutationExecutions: 0,

      reportFile,

      message:
        observation.structuralFailure
          ? "工程结构无法建立可信读取条件，已在打开编辑器前停止。"

          : status === "UNSUPPORTED_DOMAIN"
            ? "工程超出当前自动修改支持域，未启动写入事务。"

            : status === "BLOCKED"
              ? "原生检查发现阻断项，完整物理绑定尚未建立。"

              : status === "PARTIAL_SUPPORT"
                ? "已完成可用的只读检查，完整工程支持条件尚未成立。"

                : "部分原生检查未取得完整证据。",
    }
  );

  writePrivate(
    reportFile,

    JSON.stringify(result, null, 2) + "\n"
  );

  return result;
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

  if (level === "L0") {
    return "UNSUPPORTED_DOMAIN";
  }

  const positiveNativeFinding = [
    native.schDrc,
    native.pcbDrc,
    native.ratlines,

    ...(
      raw.perDocument?.sch ?? []
    ).map((r) => r.drc),

    ...(
      raw.perDocument?.pcb ?? []
    ).flatMap(
      (r) => [r.drc, r.ratlines]
    ),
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

    if (command === "migrate") {
      validateBatchSize(
        mutation.batch ?? 100
      );

      normalizeOutOfStock(
        mutation.outOfStock ?? []
      );
    }

    workspace = createWorkspace(
      options.project,

      options.out
    );

    workspace.checkProtected(
      "PRODUCT_INPUT_READY"
    );

    const preparedInput =
      prepareDocuments(workspace);

    workspace.checkProtected(
      "PRODUCT_STRUCTURE_COMPLETE"
    );

    if (
      preparedInput.kind ===
        "STRUCTURAL_FAILURE"
    ) {
      return finishDiagnostic(
        command,

        options,

        workspace,

        structuralObservation(preparedInput)
      );
    }

    adapter = new ScopedLcedaAdapter(
      options.bin
    );

    const mode = await adapter.queryMode();

    assert(
      mode.ok &&

        (
          mode.value.mode === "HALF_OFFLINE" ||
          mode.value.mode === "OFFLINE"
        ),

      "LOCAL_PROJECT_MODE_REQUIRED"
    );

    const version =
      await adapter.getVersionBanner();

    assert(
      /\b4\.1\.128(?:\.[A-Za-z0-9_-]+)?(?:\s|$)/
        .test(version),

      "OBSERVATION_EDITOR_VERSION_UNSUPPORTED"
    );

    const registered =
      supportsMutationRuntime(
        mode.value.mode,

        version
      );

    const catalog =
      await loadProductCatalog();

    const observation =
      await observeProject(
        workspace,

        adapter,

        preparedInput,

        catalog,

        mode.value.mode
      );

    if (observation.kind === "DIAGNOSTIC") {
      return finishDiagnostic(
        command,

        options,

        workspace,

        observation,

        adapter,

        version,

        catalog
      );
    }

    workspace.checkProtected(
      "PRODUCT_FULL_OBSERVATION_COMPLETE"
    );

    let envelope:
      | LoadEnvelope
      | undefined;

    if (options.envelope !== undefined) {
      envelope = validateLoadEnvelope(
        options.envelope,

        workspace.originalTreeSha256
      );
    }

    const evaluation =
      evaluateFullObservation(
        workspace,

        observation,

        catalog,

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

      readClass:
        observation.formats.readClass,

      observedFormats:
        observation.formats,

      nativeObservation:
        observation.evidence,

      measurement:
        observation.measurement,

      liveProfile:
        observation.input.live,

      scratch:
        observation.scratch,

      protectedCheckpoints:
        workspace.protectedCheckpoints,

      autoMutationAllowed:
        support.autoMutationAllowed,

      authorizedToWrite: false,

      writeAuthorized: false,

      transactionStarted: false,

      publicationCount: 0,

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

      ...workspaceEvidence(
        workspace,
        adapter
      ),
    };

    let blindAudit = null;

    if (
      command !== "verify" &&

      (options.llm ?? "off") !== "off" &&

      (
        !mutating ||
        support.autoMutationAllowed === true
      ) &&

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

    let denialStage: string | null = null;

    if (mutating) {
      const awaitingEnvelope =
        command === "migrate" &&

        envelope === undefined &&

        migrationEnvelopePending(
          evaluation,

          catalog,

          registered
        );

      const decision =
        mutationPreflightStatus({
          action,

          level:
            support.level,

          autoMutationAllowed:
            support.autoMutationAllowed,

          envelopeSupplied:
            envelope !== undefined,

          eligibleForEnvelope:
            awaitingEnvelope,

          migrationProblem:
            migrationProblem !== undefined,

          migrationStatus:
            migration?.status,

          requestedPlanSha256:
            mutation.planSha256,

          issuedPlanSha256:
            plan?.planSha256,

          operationCount:
            plan?.operations.length ?? 0,

          selectionCount:
            selection
              ?.selectedOperations.length ?? 0,
        });

      status = decision.status;

      denialStage = decision.denialStage;

      if (status === "UNSUPPORTED_DOMAIN") {
        assert(
          support.autoMutationAllowed !== true &&

          selection?.authorizedToWrite !== true,

          "DOMAIN_REFUSAL_WITH_WRITE_AUTHORIZATION"
        );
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

          transactionStarted: true,

          authorizedToWrite: true,

          writeAuthorized: true,

          publicationCount: 1,

          denialStage: null,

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

          ...workspaceEvidence(
            workspace,
            adapter
          ),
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

    workspace.checkProtected(
      "PRODUCT_REPORT_COMPLETE"
    );

    const result = engineeringResult(
      command,
      status,

      {
        ...base,

        blindAudit,

        denialStage,

        autoMutationAllowed:
          support.autoMutationAllowed,

        transactionStarted: false,

        authorizedToWrite: false,

        writeAuthorized: false,

        publicationCount: 0,

        originalModifiedProjects: 0,

        protectedCheckpoints:
          workspace.protectedCheckpoints,

        ...(
          (options.llm ?? "off") === "off"
            ? {
                modelCalls: 0,

                externalModelCalls: 0,
              }

            : {}
        ),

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
      workspace,
      transactionStarted
    );

    if (
      !transactionStarted &&
      status === "ROLLBACK_FAILED"
    ) {
      status = "EXECUTION_FAILED";
    }

    if (
      adapter?.lifecycle.some(
        (record) =>
          !record.closeConfirmed &&
          (
            record.sessionId !== null ||
            record.status ===
              "OWNERSHIP_REJECTED" ||
            record.status ===
              "CLOSE_UNCONFIRMED"
          )
      )
    ) {
      status = "SESSION_UNCONFIRMED";
    }

    if (
      workspace?.checkpoints.some(
        (checkpoint) => !checkpoint.identical
      )
    ) {
      status = "ORIGINAL_CHANGED";
    }

    if (
      transactionStarted &&
      workspace?.state === "ROLLED_BACK" &&
      (
        status === "EXECUTION_FAILED" ||
        status === "ROLLBACK_FAILED"
      )
    ) {
      status = "ROLLED_BACK";
    }

    const operatorGuidance =
      operatorGuidanceForStatus(
        status,
        workspace?.recoveryDiagnostics ?? null
      );

    const diagnostic = engineeringResult(
      command,
      status,

      {
        applied: false,

        transactionStarted,

        error: errorMessage(error),

        causes:
          failureCauses(error),

        secondaryError,

        workspaceRoot:
          workspace?.root ?? null,

        workspaceState:
          workspace?.state ?? null,

        workspaceRecoveryMethod:
          workspace?.recoveryMethod ?? null,

        workspaceRecovery:
          workspace?.recoveryDiagnostics ?? null,

        openedHeadlessSessions:
          adapter?.lifecycle.length ?? 0,

        confirmedClosedSessions:
          adapter?.lifecycle.filter(
            (record) => record.closeConfirmed
          ).length ?? 0,

        publicationCount:
          workspace?.recoveryDiagnostics
            .result.publicationCount ?? 0,

        resultPresent:
          workspace?.recoveryDiagnostics
            .result.present ?? null,

        failureReportRelativePath:
          workspace
            ? "failure-report.json"
            : null,

        operatorGuidance,

        scratch:
          workspace?.lastReadCopy ?? null,

        protectedCheckpoints:
          workspace?.protectedCheckpoints ?? [],

        ...(
          !transactionStarted
            ? {
                authorizedToWrite: false,

                writeAuthorized: false,

                publicationCount: 0,
              }

            : {}
        ),

        ...(
          (options.llm ?? "off") === "off"
            ? {
                modelCalls: 0,

                externalModelCalls: 0,
              }

            : {}
        ),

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
    const lifecycle =
      adapter?.lifecycle ?? [];

    const transactionStarted =
      journal.createdProjects !== 0;

    let status = errorStatus(
      error,
      undefined,
      transactionStarted
    );

    if (
      lifecycle.some(
        (record) =>
          !record.closeConfirmed ||
          record.status ===
            "CLOSE_UNCONFIRMED"
      )
    ) {
      status = "SESSION_UNCONFIRMED";
    }

    const operatorGuidance =
      operatorGuidanceForStatus(
        status,
        null
      );

    return engineeringResult(
      "create",
      status,

      {
        error: errorMessage(error),

        causes:
          failureCauses(error),

        createdProjects:
          journal.createdProjects,

        publicationCount:
          journal.createdProjects ?? 0,

        synthesisJournal: journal,

        workspaceState: null,
        workspaceRecoveryMethod: null,
        workspaceRecovery: null,
        resultPresent: null,
        failureReportRelativePath: null,

        openedHeadlessSessions:
          lifecycle.length,

        confirmedClosedSessions:
          lifecycle.filter(
            (record) => record.closeConfirmed
          ).length,

        lifecycle,

        operatorGuidance,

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

  smtReview,
});

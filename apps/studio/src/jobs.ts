import {
  randomUUID,
} from "node:crypto";

import {
  engineeringService,

  engineeringResult,

  type EngineeringResult,

  type ExternalEngineeringOptions,

  type LoadEnvelope,

  type MigrationOptions,

  type RepairOptions,
} from "../../engineering-service/src/index.ts";

import {
  ExternalModelGateway,

  EXTERNAL_PRESETS,

  externalDigest,

  externalErrorCode,

  parseStrictExternalJson,

  type ExternalModelConfig,

  type ExternalSlot,
} from "../../runtime/external.ts";

import {
  extractRequirementLocks,

  loadPlannerCatalogContext,
} from "../../runtime/planner.ts";

import {
  checkedRegular,
  within,
} from "../../project-workspace/src/tree.ts";

import {
  ProjectRegistry,

  type RegisteredProject,
} from "./projects.ts";

import {
  batchSize,
  check,
  digest,
  envelope,
  equalIds,
  exact,
  flag,
  object,
  safeError,
  selectedFields,
  selectedIds,
  stockouts,
  text,
  uuid,

  type Data,
} from "./guard.ts";

import {
  auditPinMatches,

  diagnosticStudioView,

  isDiagnosticResult,

  pinLocalAudit,

  type LocalAuditPin,
} from "./applicability.ts";

import {
  ManufacturingRegistry,
} from "./manufacturing.ts";

import {
  smtStudioView,
} from "./smt-view.ts";

import {
  validateSmtObservationOptions,

  validateSmtLocations,

  type SmtObservationOptions,
} from "../../engineering-service/src/index.ts";

export type StudioService =
  Omit<typeof engineeringService, "smtReview"> &

  Partial<
    Pick<typeof engineeringService, "smtReview">
  >;

export interface StudioJobOptions {
  registry: ProjectRegistry;

  bin?: string;

  service?: StudioService;

  replayDir?: string;
}

export type StudioJobState =
  | "RUNNING"
  | "COMPLETED"
  | "FAILED";

export type StudioCommand =
  | "doctor"
  | "audit"
  | "verify"
  | "repair"
  | "migrate"
  | "create"
  | "connection-test"
  | "smt-review";

export interface StudioJob {
  jobId: string;

  command: StudioCommand;

  projectId: string | null;

  state: StudioJobState;

  startedAtIso: string;

  finishedAtIso: string | null;

  result: Data | null;

  error: string | null;

  confirmation:
    | "REPAIR"
    | "MIGRATE"
    | "EXTERNAL"
    | "REPLAY"
    | null;

  confirmationExpiresAtIso: string | null;
}

type ConfirmationKind =
  NonNullable<StudioJob["confirmation"]>;

type NextAction =
  | "confirm"
  | "reprice";

interface FollowUp {
  kind: ConfirmationKind;

  expiresAt: number;

  prepare: (
    action: NextAction,

    body: Data
  ) => Task;
}

interface TaskOutput {
  result: Data;

  next?: FollowUp;

  localAuditReport?: LocalAuditPin;
}

interface Task {
  command: StudioCommand;

  projectId?: string;

  localAudit?: boolean;

  run: () => Promise<TaskOutput>;
}

interface InternalJob {
  view: StudioJob;

  localAudit?: boolean;

  next?: FollowUp;

  localAuditReport?: LocalAuditPin;
}

const MAX_JOBS = 32;

const CONFIRMATION_MS = 600_000;

const RESULT_KEYS = [
  "schemaVersion",
  "command",
  "status",
  "exitCode",

  "engineReadiness",
  "engineReady",
  "bridgeConnected",

  "nodeVersion",
  "editorVersion",
  "calibratedEditor",

  "reason",
  "message",

  "runMode",

  "activeSessions",
  "userGuiSessions",
  "cliHeadlessSessions",
  "unknownOriginSessions",

  "sessionInventoryMeasured",

  "originalTreeSha256",
  "originalChangedBytes",
  "readClass",

  "evidenceScope",

  "diagnosticSha256",

  "denialStage",

  "autoMutationAllowed",

  "authorizedToWrite",

  "writeAuthorized",

  "transactionStarted",

  "publicationCount",

  "applyRequested",

  "openedHeadlessSessions",

  "confirmedClosedSessions",

  "fabricationStackupCertified",

  "wholeBoardPassEstablished",

  "externalModelCalls",

  "originalModifiedProjects",
  "finalSourceVerification",
  "reportFileScope",

  "semanticSha256",
  "preSemanticSha256",
  "candidateTreeSha256",
  "catalogDigest",

  "support",

  "native",
  "perDocument",
  "observed",

  "findings",
  "railWidthFindings",
  "decoupling",
  "executedRules",
  "limitations",

  "plan",
  "planSha256",
  "selection",

  "migration",
  "migrationProblem",

  "unsupportedBlockingIds",

  "operationStatus",
  "boardStatus",
  "wholeBoardPolicySatisfied",

  "remainingOperationCount",

  "executedOpIds",
  "selectedOpIds",

  "applied",
  "dryRun",

  "projectFile",
  "resultDirectory",

  "createdProjects",

  "boardPlan",
  "preflight",

  "selectedLcscByBlockId",

  "requirementLocks",
  "locks",

  "lockSha256",
  "clarificationNeeded",

  "reasons",

  "rejection",
  "numericProof",
  "independentNumericProof",

  "feedbackHistory",

  "modelCalls",
  "modelRequested",
  "modelParticipation",
  "modelIdentity",
  "modelIdentities",

  "externalPreview",
  "externalReceipts",
  "externalReview",
  "externalStatus",
  "externalMode",

  "deterministicStatus",

  "advisoryOnly",

  "workspaceState",

  "workspaceRecoveryMethod",

  "workspaceRecovery",

  "openedHeadlessSessions",

  "confirmedClosedSessions",

  "publicationCount",

  "resultPresent",

  "failureReportRelativePath",

  "operatorGuidance",

  "causes",

  "secondaryError",

  "hardwareRelease",
] as const;

const STUDIO_WORKSPACE_STATES = new Set([
  "READY",
  "READING",
  "WRITING",
  "CANDIDATE",
  "VERIFYING",
  "PUBLISHING",
  "PUBLISHED",
  "ROLLED_BACK",
  "QUARANTINED",
]);

const STUDIO_RECOVERY_METHODS = new Set([
  "NONE",
  "READ_ONLY_VERIFIED_UNCHANGED",
  "SNAPSHOT_RESTORED",
]);

const STUDIO_RECOVERY_OUTCOMES = new Set([
  "NONE",
  "READ_ONLY_VERIFIED_UNCHANGED",
  "SNAPSHOT_RESTORED",
  "ROLLBACK_SKIPPED_SESSION_UNCONFIRMED",
  "ROLLBACK_SKIPPED_ORIGINAL_CHANGED",
  "ROLLBACK_FAILED",
  "RESULT_RETRACTION_FAILED",
  "QUARANTINED",
]);

function safeEngineeringCode(
  value: unknown
): string {
  if (typeof value !== "string") {
    return "ENGINEERING_DIAGNOSTIC_REDACTED";
  }

  if (
    value.includes("CLI timed out")
  ) {
    return "CLI_TIMEOUT";
  }

  const match =
    /^([A-Z][A-Z0-9_]{2,120})(?:\b|:)/
      .exec(value);

  return match?.[1] ??
    "ENGINEERING_DIAGNOSTIC_REDACTED";
}

function safeRelativeEvidencePath(
  value: unknown
): string | null {
  if (typeof value !== "string") {
    return null;
  }

  if (
    value.length === 0 ||
    value.length > 240 ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    value.startsWith("/") ||
    value.startsWith("\\") ||
    value.includes("\0") ||
    value === ".." ||
    value.startsWith("../") ||
    value.startsWith("..\\")
  ) {
    return null;
  }

  return value.replaceAll("\\", "/");
}

function safeInteger(
  value: unknown
): number | null {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  )
    ? value
    : null;
}

function safeBoolean(
  value: unknown
): boolean {
  return value === true;
}

function safeRecoveryView(
  value: unknown
): Data | null {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return null;
  }

  const source = value as Record<
    string,
    unknown
  >;

  const rename = Array.isArray(source.rename)
    ? source.rename.map((item) => {
        if (
          item === null ||
          typeof item !== "object" ||
          Array.isArray(item)
        ) {
          return null;
        }

        const row = item as Record<
          string,
          unknown
        >;

        return {
          operation:
            safeEngineeringCode(row.operation),

          profile:
            row.profile === "standard" ||
            row.profile === "recovery"
              ? row.profile
              : null,

          fromRelativePath:
            safeRelativeEvidencePath(
              row.fromRelativePath
            ),

          toRelativePath:
            safeRelativeEvidencePath(
              row.toRelativePath
            ),

          attempts:
            safeInteger(row.attempts),

          retryableErrorCodes:
            Array.isArray(
              row.retryableErrorCodes
            )
              ? row.retryableErrorCodes
                  .map(safeEngineeringCode)
                  .filter(
                    (code) =>
                      code !==
                      "ENGINEERING_DIAGNOSTIC_REDACTED"
                  )
              : [],

          totalWaitMs:
            safeInteger(row.totalWaitMs),

          finalErrorCode:
            row.finalErrorCode === null
              ? null
              : safeEngineeringCode(
                  row.finalErrorCode
                ),

          succeeded:
            safeBoolean(row.succeeded),
        };
      }).filter(Boolean)
    : [];

  const working =
    source.working &&
    typeof source.working === "object" &&
    !Array.isArray(source.working)
      ? source.working as Record<
          string,
          unknown
        >
      : {};

  const result =
    source.result &&
    typeof source.result === "object" &&
    !Array.isArray(source.result)
      ? source.result as Record<
          string,
          unknown
        >
      : {};

  const sessions =
    source.sessions &&
    typeof source.sessions === "object" &&
    !Array.isArray(source.sessions)
      ? source.sessions as Record<
          string,
          unknown
        >
      : {};

  const sourceEvidence =
    source.source &&
    typeof source.source === "object" &&
    !Array.isArray(source.source)
      ? source.source as Record<
          string,
          unknown
        >
      : {};

  const outcome =
    safeEngineeringCode(source.outcome);

  return {
    schemaVersion:
      source.schemaVersion ===
        "workspace-recovery-v1"
        ? "workspace-recovery-v1"
        : "workspace-recovery-v1",

    outcome:
      STUDIO_RECOVERY_OUTCOMES.has(outcome)
        ? outcome
        : "QUARANTINED",

    uncertain:
      safeBoolean(source.uncertain),

    rollbackAttempted:
      safeBoolean(source.rollbackAttempted),

    rollbackCompleted:
      safeBoolean(source.rollbackCompleted),

    rollbackSkippedReason:
      source.rollbackSkippedReason === null
        ? null
        : safeEngineeringCode(
            source.rollbackSkippedReason
          ),

    safeNextAction:
      source.safeNextAction ===
          "PRESERVE_WORKING_NO_DELETE" ||
      source.safeNextAction ===
          "PRESERVE_RESULT_NO_DELETE"
        ? source.safeNextAction
        : "NONE",

    rename,

    working: {
      preserved:
        safeBoolean(working.preserved),

      quarantined:
        safeBoolean(working.quarantined),

      restored:
        safeBoolean(working.restored),

      quarantineRelativePath:
        safeRelativeEvidencePath(
          working.quarantineRelativePath
        ),
    },

    result: {
      publicationCount:
        safeInteger(result.publicationCount) ?? 0,

      present:
        safeBoolean(result.present),

      retractionAttempted:
        safeBoolean(
          result.retractionAttempted
        ),

      retracted:
        safeBoolean(result.retracted),

      quarantineRelativePath:
        safeRelativeEvidencePath(
          result.quarantineRelativePath
        ),
    },

    sessions: {
      openedHeadlessSessions:
        safeInteger(
          sessions.openedHeadlessSessions
        ) ?? 0,

      confirmedClosedSessions:
        safeInteger(
          sessions.confirmedClosedSessions
        ) ?? 0,

      unconfirmedSessions:
        safeInteger(
          sessions.unconfirmedSessions
        ) ?? 0,

      autoRouteCancellationUnconfirmed:
        safeBoolean(
          sessions.autoRouteCancellationUnconfirmed
        ),
    },

    source: {
      lastCheckpointStage:
        typeof sourceEvidence
          .lastCheckpointStage === "string" &&
        sourceEvidence.lastCheckpointStage
          .length <= 120
          ? sourceEvidence.lastCheckpointStage
          : null,

      confirmedUnchanged:
        sourceEvidence.confirmedUnchanged === true
          ? true
          : sourceEvidence.confirmedUnchanged ===
              false
            ? false
            : null,

      originalChangedBytes:
        sourceEvidence.originalChangedBytes ===
          null
          ? null
          : safeInteger(
              sourceEvidence.originalChangedBytes
            ),
    },
  };
}

const SAFE_GUIDANCE: Record<
  string,
  {
    message: string;
    safeRetry: boolean;
    steps: string[];
  }
> = {
  RECOVERY_ROLLED_BACK: {
    message:
      "隔离工作区已恢复到事务前快照，原工程保持未改变。",
    safeRetry: true,
    steps: [
      "确认源工程检查点全部一致。",
      "确认所有 CLI 无头会话均已关闭。",
      "可在新的隔离工作区重新执行事务。",
    ],
  },

  RECOVERY_ROLLBACK_FAILED: {
    message:
      "恢复改名或发布结果撤回失败，隔离现场已保留。",
    safeRetry: false,
    steps: [
      "读取 failure-report.json。",
      "核对 recovery.rename 的错误码和重试次数。",
      "保留隔离现场并完成会话账本核验。",
      "严禁对用户桌面 GUI 执行 lceda-pro stop。",
    ],
  },

  RECOVERY_SESSION_UNCONFIRMED: {
    message:
      "无头会话关闭状态未完成确认，当前工作区禁止移动和再次写入。",
    safeRetry: false,
    steps: [
      "保留 working 目录和全部故障证据。",
      "核对 lifecycle 的 closeConfirmed、status 和 errorCode。",
      "会话状态确认前禁止重试写入。",
      "严禁对用户桌面 GUI 执行 lceda-pro stop。",
    ],
  },

  RECOVERY_ORIGINAL_CHANGED: {
    message:
      "源工程检查点发生变化，事务已停止。",
    safeRetry: false,
    steps: [
      "保留失败报告和源工程变化证据。",
      "重新确认当前源工程路径与内容摘要。",
      "基于当前源工程创建新的隔离工作区。",
    ],
  },

  RECOVERY_EXECUTION_FAILED: {
    message:
      "工程执行失败，当前结果不能作为发布依据。",
    safeRetry: false,
    steps: [
      "读取 failure-report.json 和生命周期账本。",
      "确认 publicationCount 与 result.present。",
      "从新的隔离工作区重新开始。",
    ],
  },
};

function safeGuidanceView(
  value: unknown
): Data | null {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return null;
  }

  const source = value as Record<
    string,
    unknown
  >;

  const code = safeEngineeringCode(
    source.code
  );

  const known = SAFE_GUIDANCE[code];

  if (!known) {
    return {
      code: "RECOVERY_EXECUTION_FAILED",
      ...SAFE_GUIDANCE.RECOVERY_EXECUTION_FAILED,
    };
  }

  return {
    code,
    message: known.message,
    safeRetry: known.safeRetry,
    steps: [...known.steps],
  };
}

function engineeringView(
  value: EngineeringResult
): Data {
  const output = isDiagnosticResult(value)
    ? diagnosticStudioView(value)
    : selectedFields(
        value,
        RESULT_KEYS
      );

  if (
    value.verification &&
    typeof value.verification === "object"
  ) {
    output.verification = selectedFields(
      object(value.verification),

      [
        "passed",
        "scope",
        "native",

        "widthMm",
        "heightMm",

        "measuredDecoupling",

        "poses",
        "changedRefs",

        "cost",

        "executedOpIds",

        "wholeBoardPolicySatisfied",

        "remainingWidthRecommendations",

        "hardwareRelease",
      ]
    );
  }

  for (const key of [
    "error",
    "externalError",
    "secondaryError",
  ]) {
    const raw = value[key];

    if (typeof raw === "string") {
      output[key] =
        safeEngineeringCode(raw);
    }
  }

  if (Array.isArray(value.causes)) {
    output.causes = value.causes
      .map(safeEngineeringCode)
      .filter(
        (code) =>
          code !==
          "ENGINEERING_DIAGNOSTIC_REDACTED"
      );
  }

  if (
    STUDIO_WORKSPACE_STATES.has(
      String(value.workspaceState)
    )
  ) {
    output.workspaceState =
      value.workspaceState;
  } else if (value.workspaceState !== null) {
    output.workspaceState = null;
  }

  if (
    STUDIO_RECOVERY_METHODS.has(
      String(value.workspaceRecoveryMethod)
    )
  ) {
    output.workspaceRecoveryMethod =
      value.workspaceRecoveryMethod;
  } else {
    output.workspaceRecoveryMethod = "NONE";
  }

  output.workspaceRecovery =
    safeRecoveryView(
      value.workspaceRecovery
    );

  output.openedHeadlessSessions =
    safeInteger(
      value.openedHeadlessSessions
    );

  output.confirmedClosedSessions =
    safeInteger(
      value.confirmedClosedSessions
    );

  output.publicationCount =
    safeInteger(value.publicationCount);

  output.resultPresent =
    value.resultPresent === true;

  output.failureReportRelativePath =
    safeRelativeEvidencePath(
      value.failureReportRelativePath
    );

  output.operatorGuidance =
    safeGuidanceView(
      value.operatorGuidance
    );

  output.hardwareRelease = "HOLD";

  return output;
}

function finish(
  value: EngineeringResult
): TaskOutput {
  return {
    result: engineeringView(value),
  };
}

function follow(
  kind: ConfirmationKind,

  prepare: FollowUp["prepare"],

  earlierExpiry?: string
): FollowUp {
  const expires = earlierExpiry
    ? Date.parse(earlierExpiry)
    : Number.POSITIVE_INFINITY;

  check(
    !Number.isNaN(expires),

    "STUDIO_APPROVAL_EXPIRY_INVALID"
  );

  return {
    kind,

    expiresAt: Math.min(
      Date.now() + CONFIRMATION_MS,

      expires
    ),

    prepare,
  };
}

function operationIds(
  result: EngineeringResult
): string[] {
  const plan = object(result.plan);

  check(
    Array.isArray(plan.operations),

    "STUDIO_PLAN_INVALID",

    500
  );

  return selectedIds(
    plan.operations.map(
      (operation) => object(operation).opId
    )
  );
}

function requirePlan(
  result: EngineeringResult,

  source: RegisteredProject
): void {
  const support = object(result.support);

  const plan = object(result.plan);

  check(
    result.status === "DRY_RUN" &&
      result.applied === false &&
      result.originalChangedBytes === 0 &&
      result.originalTreeSha256 ===
        source.treeSha256 &&
      !isDiagnosticResult(result) &&

      result.autoMutationAllowed !== false &&

      result.transactionStarted !== true &&

      result.authorizedToWrite !== true &&

      result.writeAuthorized !== true &&

      result.denialStage == null &&

      support.level === "L4" &&

      support.autoMutationAllowed === true &&
      digest(result.planSha256) ===
        digest(plan.planSha256),

    "STUDIO_PLAN_NOT_AUTHORIZED",

    409
  );
}

function externalConfirmation(
  gateway: ExternalModelGateway,

  prepared: EngineeringResult,

  buildTask: (approval: string) => Task
): TaskOutput {
  const output = finish(prepared);

  if (!prepared.externalPreview) {
    return output;
  }

  const preview = object(
    prepared.externalPreview
  );

  const expected = digest(
    preview.approvalSha256
  );

  const expectedLock = prepared.lockSha256;

  const revision =
    gateway.configurationRevision;

  output.next = follow(
    "EXTERNAL",

    (action, body) => {
      check(
        action === "confirm",

        "STUDIO_CONFIRMATION_ACTION_INVALID"
      );

      if (expectedLock === undefined) {
        exact(
          body,

          ["approvalSha256"],

          ["approvalSha256"]
        );
      } else {
        exact(
          body,

          ["approvalSha256", "lockSha256"],

          ["approvalSha256", "lockSha256"]
        );

        check(
          digest(body.lockSha256) === expectedLock,

          "STUDIO_REQUIREMENT_LOCK_CHANGED",

          409
        );
      }

      check(
        digest(body.approvalSha256) === expected,

        "STUDIO_APPROVAL_MISMATCH",

        409
      );

      check(
        revision === gateway.configurationRevision,

        "STUDIO_MODEL_CONFIGURATION_CHANGED",

        409
      );

      return buildTask(expected);
    },

    typeof preview.approvalExpiresAtIso === "string"
      ? preview.approvalExpiresAtIso
      : undefined
  );

  return output;
}

export class StudioJobs {
  readonly registry: ProjectRegistry;

  readonly manufacturing: ManufacturingRegistry;

  #service: StudioService;

  #gateway = new ExternalModelGateway();

  #bin?: string;

  #replayDir?: string;

  #jobs = new Map<string, InternalJob>();

  #active: Promise<void> | null = null;

  #activeId: string | null = null;

  #doctor: Data | null = null;

  #closing = false;

  constructor(options: StudioJobOptions) {
    this.registry = options.registry;

    this.manufacturing =
      new ManufacturingRegistry(
        options.registry.workDir
      );

    this.#service =
      options.service ?? engineeringService;

    this.#bin = options.bin;

    this.#replayDir = options.replayDir;
  }

  get busy(): boolean {
    return this.#active !== null;
  }

  requireIdle(): void {
    check(
      !this.#closing,

      "STUDIO_SHUTTING_DOWN",

      503
    );

    check(
      !this.busy,

      "STUDIO_TASK_BUSY",

      409
    );
  }

  models() {
    return {
      A: this.#gateway.describe("A"),

      B: this.#gateway.describe("B"),

      presets: EXTERNAL_PRESETS,

      revision:
        this.#gateway.configurationRevision,
    };
  }

  configureModel(
    slot: ExternalSlot,

    input: Data
  ) {
    this.requireIdle();

    const body = exact(
      input,

      ["config", "apiKey"],

      ["config"]
    );

    const config = exact(
      body.config,

      [
        "providerKind",
        "model",
        "endpoint",

        "allowLoopback",

        "timeoutMs",
        "temperature",
        "maxTokens",
      ],

      ["providerKind", "model"]
    );

    const key = body.apiKey;

    check(
      key === undefined ||
        (
          typeof key === "string" &&
          /^[\x21-\x7e]{1,4096}$/.test(key)
        ),

      "STUDIO_MODEL_KEY_INVALID"
    );

    if (typeof key === "string") {
      check(
        !JSON.stringify(config).includes(key),

        "STUDIO_KEY_IN_PUBLIC_CONFIGURATION"
      );
    }

    // 防止将现存凭据嵌入其他槽位的配置。
    this.#gateway.assertPublicValue({
      providerKind: config.providerKind,

      model: config.model,
    });

    if (config.endpoint !== undefined) {
      check(
        typeof config.endpoint === "string" &&
          config.endpoint.length <= 512,

        "STUDIO_MODEL_ENDPOINT_INVALID"
      );

      // endpoint 由 ExternalModelGateway.configure()
      // 的严格 URL 策略统一解析与校验。
    }

    try {
      this.#gateway.configure(
        slot,

        config as unknown as ExternalModelConfig,

        key
      );

      return this.#gateway.describe(slot);
    } finally {
      // 避免将请求对象留入任务历史。
      delete body.apiKey;
    }
  }

  clearModels(slot?: ExternalSlot) {
    this.#gateway.clear(slot);

    for (const job of this.#jobs.values()) {
      if (job.next?.kind === "EXTERNAL") {
        job.next = undefined;

        job.view.confirmation = null;

        job.view.confirmationExpiresAtIso = null;
      }
    }

    return this.models();
  }

  state() {
    return {
      schemaVersion: "studio-state-v1",

      busy: this.busy,

      activeJobId: this.#activeId,

      doctor: structuredClone(this.#doctor),

      projects: this.registry.list(),

      models: this.models(),

      jobs: this.list(),

      hardwareRelease: "HOLD",

      executionPolicy: {
        maxConcurrentTasks: 1,

        originalProjectWritesAllowed: false,

        modelWriteAuthority: false,

        maximumHistory: MAX_JOBS,

        persistentCredentials: false,
      },
    };
  }

  list() {
    return [...this.#jobs.values()]
      .reverse()
      .map((item) => {
        const { view } = item;

        return {
          jobId: view.jobId,

          projectId: view.projectId,

          command: view.command,

          state: view.state,

          startedAtIso: view.startedAtIso,

          finishedAtIso: view.finishedAtIso,

          status:
            view.result?.status ?? null,

          operationStatus:
            view.result?.operationStatus ??
              null,

          boardStatus:
            view.result?.boardStatus ??
              null,

          modelParticipation:
            view.result?.modelParticipation ??
              null,

          modelRequested:
            view.result?.modelRequested ??
              null,

          evidenceScope:
            view.result?.evidenceScope ??
              null,

          readClass:
            view.result?.readClass ??
              null,

          originalTreeSha256:
            view.result?.originalTreeSha256 ??
              null,

          localAudit:
            item.localAudit === true,

          externalReviewEligible:
            item.localAuditReport !== undefined &&

            view.state === "COMPLETED" &&

            view.command === "audit" &&

            view.result?.externalReviewEligible
              === true,

          confirmation:
            view.confirmation,

          error:
            view.error,
        };
      });
  }

  get(jobId: string): StudioJob {
    const job = this.#jobs.get(uuid(jobId));

    check(job, "STUDIO_JOB_NOT_FOUND", 404);

    return structuredClone(job.view);
  }

  #retireProjectEvidence(
    projectId: string,

    includeMutation: boolean
  ): void {
    for (const item of this.#jobs.values()) {
      if (item.view.projectId !== projectId) {
        continue;
      }

      item.localAuditReport = undefined;

      if (
        item.view.result
          ?.externalReviewEligible === true
      ) {
        item.view.result
          .externalReviewEligible = false;
      }

      const kind = item.next?.kind;

      if (
        kind === "EXTERNAL" ||

        (
          includeMutation &&

          (
            kind === "REPAIR" ||
            kind === "MIGRATE"
          )
        )
      ) {
        item.next = undefined;

        item.view.confirmation = null;

        item.view.confirmationExpiresAtIso =
          null;
      }
    }
  }

  invalidateProject(projectId: string): void {
    this.requireIdle();

    const id = uuid(projectId);

    this.registry.unregister(id);

    this.#retireProjectEvidence(
      id,

      true
    );
  }

  #start(task: Task): StudioJob {
    this.requireIdle();

    while (this.#jobs.size >= MAX_JOBS) {
      const oldest = this.#jobs.keys().next().value;

      check(
        oldest,

        "STUDIO_HISTORY_INVALID",

        500
      );

      this.#jobs.delete(oldest);
    }

    const view: StudioJob = {
      jobId: randomUUID(),

      command: task.command,

      projectId: task.projectId ?? null,

      state: "RUNNING",

      startedAtIso: new Date().toISOString(),

      finishedAtIso: null,

      result: null,

      error: null,

      confirmation: null,

      confirmationExpiresAtIso: null,
    };

    const item: InternalJob = {
      view,

      localAudit:
        task.localAudit === true,
    };

    this.#jobs.set(view.jobId, item);

    this.#activeId = view.jobId;

    this.#active = Promise.resolve()
      .then(task.run)
      .then((output) => {
        const diagnostic =
          isDiagnosticResult(output.result);

        if (diagnostic) {
          check(
            task.projectId &&

              output.next === undefined &&

              output.localAuditReport === undefined,

            "STUDIO_DIAGNOSTIC_FOLLOWUP_REJECTED",

            500
          );

          this.#retireProjectEvidence(
            task.projectId,

            true
          );
        }

        const result = structuredClone(
          output.result
        );

        result.hardwareRelease = "HOLD";

        if (task.command === "audit") {
          result.externalReviewEligible =
            task.localAudit === true &&

            !diagnostic &&

            output.localAuditReport !==
              undefined;
        }

        view.result = result;

        view.state = "COMPLETED";

        item.next = output.next;

        item.localAuditReport =
          output.localAuditReport;

        if (output.next) {
          view.confirmation = output.next.kind;

          view.confirmationExpiresAtIso =
            new Date(
              output.next.expiresAt
            ).toISOString();
        }

        if (task.command === "doctor") {
          this.#doctor = structuredClone(
            view.result
          );
        }
      })
      .catch((error: unknown) => {
        item.next = undefined;

        item.localAuditReport = undefined;

        view.confirmation = null;

        view.confirmationExpiresAtIso = null;

        view.state = "FAILED";

        view.error = safeError(error).code;

        view.result = {
          hardwareRelease: "HOLD",

          applied: false,

          error: view.error,
        };
      })
      .finally(() => {
        view.finishedAtIso =
          new Date().toISOString();

        this.#activeId = null;

        this.#active = null;
      });

    return structuredClone(view);
  }

  continueJob(
    jobId: string,

    action: NextAction,

    body: Data
  ): StudioJob {
    this.requireIdle();

    const previous = this.#jobs.get(
      uuid(jobId)
    );

    check(
      previous,

      "STUDIO_JOB_NOT_FOUND",

      404
    );

    const next = previous.next;

    check(
      previous.view.state === "COMPLETED" &&
        next,

      "STUDIO_CONFIRMATION_UNAVAILABLE",

      409
    );

    check(
      Date.now() < next.expiresAt,

      "STUDIO_CONFIRMATION_EXPIRED",

      409
    );

    const task = next.prepare(
      action,

      body
    );

    // 合法确认只消费一次。
    previous.next = undefined;

    previous.view.confirmation = null;

    previous.view.confirmationExpiresAtIso = null;

    return this.#start(task);
  }

  submit(
    body: Data,

    expectedProjectTreeSha256?: string
  ): StudioJob {
    this.requireIdle();

    const command = body.command;

    if (expectedProjectTreeSha256 !== undefined) {
      digest(expectedProjectTreeSha256);

      check(
        command === "doctor" ||

          (
            command === "audit" &&

            (
              body.mode === undefined ||
              body.mode === "off"
            ) &&

            body.reportJobId === undefined
          ) ||

          command === "verify",

        "STUDIO_COMPANION_READ_ONLY",

        403
      );
    }

    if (command === "doctor") {
      exact(body, ["command"], ["command"]);

      return this.#start({
        command,

        run: async () =>
          finish(
            await this.#service.doctor({
              bin: this.#bin,
            })
          ),
      });
    }

    if (command === "smt-review") {
      return this.#start(
        this.#smtReview(body)
      );
    }

    if (command === "connection-test") {
      exact(
        body,

        ["command", "slot"],

        ["command", "slot"]
      );

      const slot = body.slot;

      check(
        slot === "A" || slot === "B",

        "STUDIO_MODEL_SLOT_INVALID"
      );

      return this.#start(
        this.#connectionTest(slot)
      );
    }

    if (command === "create") {
      return this.#start(
        this.#creation(body)
      );
    }

    check(
      command === "audit" ||
        command === "verify" ||
        command === "repair" ||
        command === "migrate",

      "STUDIO_COMMAND_INVALID"
    );

    const source = this.registry.current(
      uuid(body.projectId),

      expectedProjectTreeSha256
    );

    if (
      command === "audit" ||
      command === "verify"
    ) {
      return this.#start(
        this.#inspection(
          command,

          source,

          body,

          expectedProjectTreeSha256
        )
      );
    }

    return this.#start(
      this.#mutation(
        command,

        source,

        body
      )
    );
  }

  #smtReview(
    body: Data
  ): Task {
    exact(
      body,

      [
        "command",

        "projectId",

        "manufacturingId",

        "dnpRefs",
      ],

      ["command"]
    );

    const service = this.#service.smtReview;

    check(
      typeof service === "function",

      "STUDIO_SMT_SERVICE_UNAVAILABLE",

      503
    );

    const source =
      body.projectId === undefined
        ? undefined

        : this.registry.current(
            uuid(body.projectId)
          );

    const pack =
      body.manufacturingId === undefined
        ? undefined

        : this.manufacturing.current(
            uuid(body.manufacturingId)
          );

    check(
      source || pack,

      "STUDIO_SMT_INPUT_REQUIRED"
    );

    const refs = body.dnpRefs;

    check(
      refs === undefined ||

      (
        Array.isArray(refs) &&

        refs.length <= 4096 &&

        refs.every(
          (r) =>
            typeof r === "string" &&

            /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
              .test(r)
        )
      ),

      "STUDIO_SMT_DNP_INVALID"
    );

    const options: SmtObservationOptions = {
      ...(source
        ? {
            project: source.manifestPath,

            bin: this.#bin,

            out:
              this.registry.allocateOutput(
                source
              ),
          }
        : {}),

      ...(pack
        ? {
            manufacturingDir:
              pack.directory,
          }
        : {}),

      policy: {
        dnpRefs:
          refs === undefined
            ? []
            : [...refs] as string[],
      },
    };

    try {
      validateSmtObservationOptions(options);

      if (source) {
        validateSmtLocations(
          source.manifestPath,

          pack?.directory,

          options.out
        );
      }
    } catch {
      check(
        false,

        "STUDIO_SMT_INPUT_REJECTED"
      );
    }

    return {
      command: "smt-review",

      projectId: source?.projectId,

      run: async () => {
        if (source) {
          this.registry.current(
            source.projectId,

            source.treeSha256
          );
        }

        if (pack) {
          this.manufacturing.current(
            pack.manufacturingId
          );
        }

        const value = await service(options);

        if (
          source &&

          value.status !== "ORIGINAL_CHANGED" &&

          value.status !== "SESSION_UNCONFIRMED"
        ) {
          this.registry.current(
            source.projectId,

            source.treeSha256
          );

          check(
            value.originalTreeSha256 ===
              source.treeSha256 ||

            (
              value.originalTreeSha256 === null &&

              (
                value.status === "EXECUTION_FAILED" ||
                value.status === "INVALID_REQUEST"
              )
            ),

            "STUDIO_SMT_SOURCE_CONFLICT",

            409
          );
        }

        if (
          pack &&

          value.status !== "ORIGINAL_CHANGED" &&

          value.status !== "SESSION_UNCONFIRMED"
        ) {
          this.manufacturing.verifyResult(
            pack.manufacturingId,

            value
          );
        }

        const projected = smtStudioView(
          value
        );

        this.#gateway.assertPublicValue(
          projected
        );

        return {
          result: projected,
        };
      },
    };
  }

  #connectionTest(
    slot: ExternalSlot
  ): Task {
    return {
      command: "connection-test",

      run: async () => {
        const test =
          this.#gateway.prepareConnectionTest(slot);

        const preview = test.preview;

        const revision =
          this.#gateway.configurationRevision;

        return {
          result: {
            status: "NEEDS_CLARIFICATION",

            externalStatus: "AWAITING_APPROVAL",

            externalPreview: preview,

            modelCalls: 0,

            slot,
          },

          next: follow(
            "EXTERNAL",

            (action, body) => {
              check(
                action === "confirm",

                "STUDIO_CONFIRMATION_ACTION_INVALID"
              );

              exact(
                body,

                ["approvalSha256"],

                ["approvalSha256"]
              );

              check(
                revision ===
                  this.#gateway.configurationRevision &&
                  digest(body.approvalSha256) ===
                    preview.approvalSha256,

                "STUDIO_CONNECTION_APPROVAL_INVALID",

                409
              );

              const execution = test.authorize(
                preview.approvalSha256
              );

              return {
                command: "connection-test",

                run: async () => {
                  try {
                    const reply =
                      await execution.call(0);

                    const parsed = exact(
                      parseStrictExternalJson(
                        reply.content
                      ),

                      ["ok"],

                      ["ok"]
                    );

                    check(
                      parsed.ok === true,

                      "STUDIO_CONNECTION_REPLY_INVALID"
                    );

                    return {
                      result: {
                        status: "PASS",

                        externalStatus: "COMPLETED",

                        modelIdentity: reply.identity,

                        externalReceipts:
                          execution.receipts,

                        modelCalls: 1,

                        slot,
                      },
                    };
                  } catch (error) {
                    return {
                      result: {
                        status: "EXECUTION_FAILED",

                        externalStatus: "FAILED",

                        error:
                          error instanceof Error &&
                          error.name === "StudioError"
                            ? safeError(error).code
                            : externalErrorCode(error),

                        externalReceipts:
                          execution.receipts,

                        modelCalls:
                          execution.receipts.filter(
                            (r) => r.dispatchAttempted
                          ).length,

                        slot,
                      },
                    };
                  }
                },
              };
            }
          ),
        };
      },
    };
  }

  #inspection(
    command: "audit" | "verify",

    source: RegisteredProject,

    body: Data,

    expectedProjectTreeSha256?: string
  ): Task {
    exact(
      body,

      command === "audit"
        ? [
            "command",
            "projectId",
            "envelope",
            "mode",
            "reportJobId",
          ]
        : [
            "command",
            "projectId",
            "envelope",
          ],

      ["command", "projectId"]
    );

    const mode = body.mode ?? "off";

    check(
      mode === "off" ||
        mode === "single" ||
        mode === "dual",

      "STUDIO_AUDIT_MODE_INVALID"
    );

    const load =
      body.envelope === undefined

        ? undefined

        : envelope(
            body.envelope,

            source.treeSha256
          );

    const out =
      this.registry.allocateOutput(source);

    const local = {
      bin: this.#bin,

      out,

      project: source.manifestPath,

      llm: "off" as const,

      envelope: load,
    };

    const projectId = source.projectId;

    if (mode === "off") {
      check(
        body.reportJobId === undefined,

        "STUDIO_REPORT_NOT_EXPECTED"
      );

      if (command === "audit") {
        // 新本地体检开始时撤销旧外审来源。
        // 即使新任务随后失败，也不能自动回退旧报告。
        this.#retireProjectEvidence(
          projectId,

          false
        );
      }

      return {
        command,

        projectId,

        localAudit:
          command === "audit",

        run: async () => {
          this.registry.current(
            projectId,

            source.treeSha256
          );

          const value =
            command === "verify"

              ? await this.#service.verify(local)

              : await this.#service.audit(local);

          if (
            expectedProjectTreeSha256 !== undefined &&

            value.status !== "ORIGINAL_CHANGED" &&

            value.status !== "SESSION_UNCONFIRMED"
          ) {
            if (
              value.originalTreeSha256 != null ||

              value.status === "PASS"
            ) {
              check(
                value.originalTreeSha256 ===
                  expectedProjectTreeSha256,

                "STUDIO_COMPANION_RESULT_CHANGED",

                409
              );
            }

            if (value.status === "PASS") {
              check(
                value.originalChangedBytes === 0,

                "STUDIO_COMPANION_RESULT_UNVERIFIED",

                409
              );
            }

            this.registry.current(
              projectId,

              expectedProjectTreeSha256
            );
          }

          const output = finish(value);

          if (
            command === "audit" &&

            !isDiagnosticResult(value) &&

            value.originalChangedBytes === 0 &&

            value.originalTreeSha256 ===
              source.treeSha256 &&

            typeof value.reportFile ===
              "string" &&

            value.modelParticipation ===
              "NONE"
          ) {
            const file = checkedRegular(
              value.reportFile
            );

            check(
              within(out, file),

              "STUDIO_REPORT_OUTSIDE_WORKSPACE",

              500
            );

            const pin = pinLocalAudit(
              value,

              source,

              out
            );

            if (pin) {
              this.registry.current(
                projectId,

                source.treeSha256
              );

              output.localAuditReport = pin;
            }
          }

          return output;
        },
      };
    }

    const priorId = uuid(
      body.reportJobId
    );

    const prior = this.#jobs.get(
      priorId
    );

    check(
      prior &&

        prior.localAudit === true &&

        prior.view.command === "audit" &&

        prior.view.projectId === projectId &&

        prior.view.state === "COMPLETED" &&

        prior.view.result &&

        !isDiagnosticResult(
          prior.view.result
        ) &&

        prior.view.result
          .externalReviewEligible === true &&

        prior.view.result
          .originalTreeSha256 ===
            source.treeSha256 &&

        prior.localAuditReport,

      "STUDIO_LOCAL_AUDIT_REQUIRED",

      409
    );

    const pin = prior.localAuditReport;

    const requireCurrentReport = (): void => {
      const current = this.#jobs.get(
        priorId
      );

      check(
        current === prior &&

          current.localAuditReport ===
            pin &&

          current.view.result
            ?.externalReviewEligible === true,

        "STUDIO_LOCAL_AUDIT_REQUIRED",

        409
      );

      this.registry.current(
        projectId,

        source.treeSha256
      );

      if (
        !auditPinMatches(
          pin,

          source.treeSha256
        )
      ) {
        this.#retireProjectEvidence(
          projectId,

          false
        );

        check(
          false,

          "STUDIO_AUDIT_EVIDENCE_CHANGED",

          409
        );
      }
    };

    requireCurrentReport();

    const execute = (
      approvalSha256?: string
    ) => {
      requireCurrentReport();

      const external:
        ExternalEngineeringOptions = {
          gateway: this.#gateway,

          mode,

          auditReportFile: pin.file,

          previewOnly:
            approvalSha256 === undefined,

          approvalSha256,
        };

      return this.#service.audit({
        ...local,

        external,
      });
    };

    return {
      command: "audit",

      projectId,

      run: async () => {
        const preview = await execute();

        if (isDiagnosticResult(preview)) {
          return finish(preview);
        }

        return externalConfirmation(
          this.#gateway,

          preview,

          (approval) => {
            requireCurrentReport();

            return {
              command: "audit",

              projectId,

              run: async () =>
                finish(
                  await execute(approval)
                ),
            };
          }
        );
      },
    };
  }

  #mutation(
    action: "repair" | "migrate",

    source: RegisteredProject,

    body: Data
  ): Task {
    exact(
      body,

      action === "repair"
        ? [
            "command",
            "projectId",
            "envelope",
          ]
        : [
            "command",
            "projectId",
            "envelope",
            "batch",
            "outOfStock",
          ],

      action === "repair"
        ? ["command", "projectId"]
        : ["command", "projectId", "envelope"]
    );

    const load: LoadEnvelope | undefined =
      body.envelope === undefined
        ? undefined
        : envelope(
            body.envelope,

            source.treeSha256
          );

    const migration = action === "migrate"
      ? {
          batch: batchSize(
            body.batch ?? 100
          ),

          outOfStock: stockouts(
            body.outOfStock
          ),
        }
      : {};

    const projectId = source.projectId;

    const perform = async (
      selection?: string[],

      approval?: string
    ): Promise<EngineeringResult> => {
      const fresh = this.registry.current(
        projectId,

        source.treeSha256
      );

      const options: RepairOptions = {
        bin: this.#bin,

        project: fresh.manifestPath,

        out: this.registry.allocateOutput(fresh),

        envelope: load,

        llm: "off",

        dryRun: approval === undefined,

        selectedOpIds: selection,

        planSha256: approval,
      };

      if (action === "repair") {
        return this.#service.repair(options);
      }

      const request: MigrationOptions = {
        ...options,

        ...migration,
      };

      return this.#service.migrate(request);
    };

    const previewTask = (
      restricted?: string[],

      predecessorHash?: string
    ): Task => ({
      command: action,

      projectId,

      run: async () => {
        const value = await perform(
          restricted
        );

        const output = finish(value);

        if (isDiagnosticResult(value)) {
          return output;
        }

        if (value.status !== "DRY_RUN") {
          return output;
        }

        requirePlan(value, source);

        const expected = digest(
          value.planSha256
        );

        const available = operationIds(value);

        if (restricted) {
          check(
            action === "migrate" &&
              predecessorHash !== expected &&
              equalIds(available, restricted),

            "STUDIO_MIGRATION_REPRICE_INVALID",

            409
          );

          output.result.requiresReconfirmation =
            true;

          output.result.previousPlanSha256 =
            predecessorHash;
        }

        output.next = follow(
          action === "repair"
            ? "REPAIR"
            : "MIGRATE",

          (verb, input) => {
            exact(
              input,

              [
                "projectId",

                "planSha256",

                "selectedOpIds",
              ],

              [
                "projectId",

                "planSha256",

                "selectedOpIds",
              ]
            );

            check(
              uuid(input.projectId) === projectId,

              "STUDIO_CROSS_PROJECT_CONFIRMATION",

              409
            );

            check(
              digest(input.planSha256) === expected,

              "STUDIO_STALE_PLAN",

              409
            );

            const chosen = selectedIds(
              input.selectedOpIds
            );

            const allowed = new Set(available);

            check(
              chosen.every(
                (id) => allowed.has(id)
              ),

              "STUDIO_UNKNOWN_OPERATION",

              409
            );

            this.registry.current(
              projectId,

              source.treeSha256
            );

            if (verb === "reprice") {
              check(
                action === "migrate" &&
                  restricted === undefined &&
                  chosen.length < available.length,

                "STUDIO_REPRICE_SUBSET_REQUIRED",

                409
              );

              return previewTask(
                chosen,

                expected
              );
            }

            check(
              verb === "confirm",

              "STUDIO_CONFIRMATION_ACTION_INVALID"
            );

            if (action === "migrate") {
              check(
                equalIds(chosen, available),

                "STUDIO_WHOLE_ORDER_REPLAN_REQUIRED",

                409
              );
            }

            return {
              command: action,

              projectId,

              run: async () => {
                // 完整整单沿用未受约束的原始请求。
                // 子集迁移必须沿用重算时的选项。
                const executionSelection =
                  action === "repair"
                    ? chosen
                    : restricted;

                const applied = await perform(
                  executionSelection,

                  expected
                );

                return finish(applied);
              },
            };
          }
        );

        return output;
      },
    });

    return previewTask();
  }

  #creation(body: Data): Task {
    exact(
      body,

      [
        "command",

        "spec",

        "mode",

        "dryRun",
      ],

      [
        "command",

        "spec",
      ]
    );

    const mode = body.mode ?? "off";

    check(
      mode === "off" ||
        mode === "replay" ||
        mode === "external",

      "STUDIO_CREATE_MODE_INVALID"
    );

    const spec = text(
      body.spec,
      32_768
    );

    this.#gateway.assertPublicValue(spec);

    const dryRun = flag(body.dryRun, true);

    const out = this.registry.allocateOutput();

    const base = {
      bin: this.#bin,

      spec,

      dryRun,

      out,
    };

    if (mode === "off") {
      return {
        command: "create",

        run: async () => {
          const response = await this.#service.create({
            ...base,

            llm: "off",
          });

          return {
            result: {
              ...engineeringView(response),

              requirementLocks:
                response.locks ?? null,
            },
          };
        },
      };
    }

    if (mode === "external") {
      const execute = (
        approvalSha256?: string
      ) => this.#service.create({
        ...base,

        llm: "off",

        external: {
          gateway: this.#gateway,

          mode: "single",

          previewOnly:
            approvalSha256 === undefined,

          approvalSha256,
        },
      });

      return {
        command: "create",

        run: async () => {
          const preview = await execute();

          return externalConfirmation(
            this.#gateway,

            preview,

            (approval) => ({
              command: "create",

              run: async () =>
                finish(
                  await execute(approval)
                ),
            })
          );
        },
      };
    }

    // replay 先确认冻结提取器得到的需求锁。
    // 不允许自动回退到 live 或外部模型。
    return {
      command: "create",

      run: async () => {
        const catalog =
          await loadPlannerCatalogContext();

        const locks = extractRequirementLocks(
          spec,

          catalog.admitted
        );

        const lockSha256 = externalDigest({
          schema: "studio-replay-lock-v1",

          mode: "replay",

          catalogDigest: catalog.catalogDigest,

          locks,

          dryRun,

          out,
        });

        const response = engineeringResult(
          "create",

          "NEEDS_CLARIFICATION",

          {
            requirementLocks: {
              ...locks,

              coverage: {
                exhaustiveNaturalLanguageCoverage:
                  false,

                engineerConfirmationRequired: true,
              },
            },

            lockSha256,

            dryRun,

            createdProjects: 0,

            applied: false,

            modelCalls: 0,

            hardwareRelease: "HOLD",
          }
        );

        const output = finish(response);

        output.result.planningMode = "replay";

        output.result.replayOnly = true;

        if (locks.clarificationNeeded?.length) {
          output.result.reasons =
            locks.clarificationNeeded;

          return output;
        }

        output.next = follow(
          "REPLAY",

          (verb, input) => {
            exact(
              input,

              ["lockSha256"],

              ["lockSha256"]
            );

            check(
              verb === "confirm" &&
                digest(input.lockSha256) ===
                  lockSha256,

              "STUDIO_REQUIREMENT_LOCK_CHANGED",

              409
            );

            return {
              command: "create",

              run: async () => {
                const fresh =
                  await loadPlannerCatalogContext();

                const currentLocks =
                  extractRequirementLocks(
                    spec,

                    fresh.admitted
                  );

                check(
                  externalDigest({
                    schema: "studio-replay-lock-v1",

                    mode: "replay",

                    catalogDigest:
                      fresh.catalogDigest,

                    locks: currentLocks,

                    dryRun,

                    out,
                  }) === lockSha256,

                  "STUDIO_REQUIREMENT_LOCK_CHANGED",

                  409
                );

                const actual =
                  await this.#service.create({
                    ...base,

                    llm: "replay",

                    ...(this.#replayDir
                      ? {
                          cacheDir:
                            this.#replayDir,
                        }
                      : {}),
                  });

                const finished = finish(actual);

                finished.result.planningMode =
                  "replay";

                finished.result.replayOnly = true;

                return finished;
              },
            };
          }
        );

        return output;
      },
    };
  }

  async close(): Promise<void> {
    this.#closing = true;

    try {
      await this.#active;
    } finally {
      this.#gateway.clear();

      this.#jobs.clear();

      this.#doctor = null;

      this.manufacturing.clear();
    }
  }
}

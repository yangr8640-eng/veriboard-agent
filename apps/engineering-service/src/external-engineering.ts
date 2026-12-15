import {
  lstatSync,
  readFileSync,
} from "node:fs";

import {
  basename,
  dirname,
  join,
  resolve,
} from "node:path";

import type {
  HardwareContractDocument,
  RuleViolation,
} from "../../../packages/contract-ir/src/index.ts";

import type {
  PlannerOutcome,
  RequirementLock,
} from "../../runtime/planner.ts";

import {
  loadPlannerCatalogContext,
} from "../../runtime/planner.ts";

import {
  ExternalModelGateway,
  ExternalModelError,

  externalDigest,
  externalErrorCode,

  prepareExternalPlanning,
  prepareExternalReview,

  type ExternalBatchPreview,
  type ExternalCallReceipt,

  type ExternalPlanningResult,
  type ExternalReviewResult,
} from "../../runtime/external.ts";

import {
  assertDisjoint,
  checkedDirectory,
  checkedRegular,

  resolveProject,
  samePath,
  scanTree,
} from "../../project-workspace/src/tree.ts";

import {
  approvalScope,
  consumeApproval,
  previewApproval,
  verifyApproval,
} from "./external-approval.ts";

import {
  exitCode,
  type EngineeringStatus,
} from "./evidence.ts";

import {
  independentRejection,
} from "./rejection.ts";

import type {
  CommonOptions,
  CreateOptions,
  ProjectOptions,

  EngineeringCommand,
  EngineeringResult,
} from "./service.ts";

export interface ExternalEngineeringOptions {
  gateway: ExternalModelGateway;

  mode: "single" | "dual";

  previewOnly?: boolean;

  approvalSha256?: string;

  /**
   * 仅 audit 使用。
   * 必须为先前确定性体检生成的 engineering-report.json。
   */
  auditReportFile?: string;
}

function result(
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

    hardwareRelease: "HOLD",
  };
}

function requireCondition(
  condition: unknown,
  code: string
): asserts condition {
  if (!condition) {
    throw new ExternalModelError(code);
  }
}

function validateExternal(
  options: CommonOptions,

  external: ExternalEngineeringOptions,

  command: "audit" | "create"
): void {
  requireCondition(
    external &&
      external.gateway instanceof ExternalModelGateway &&
      (
        external.mode === "single" ||
        external.mode === "dual"
      ),

    "EXTERNAL_OPTIONS_INVALID"
  );

  requireCondition(
    (options.llm ?? "off") === "off" &&
      options.cacheDir === undefined &&
      options.criticB === undefined,

    "EXTERNAL_LEGACY_MODE_CONFLICT"
  );

  requireCondition(
    external.previewOnly === undefined ||
      typeof external.previewOnly === "boolean",

    "EXTERNAL_PREVIEW_FLAG_INVALID"
  );

  requireCondition(
    !(
      external.previewOnly === true &&
      external.approvalSha256 !== undefined
    ),

    "EXTERNAL_PREVIEW_APPROVAL_CONFLICT"
  );

  if (external.approvalSha256 !== undefined) {
    requireCondition(
      typeof external.approvalSha256 === "string" &&
        /^[a-f0-9]{64}$/.test(
          external.approvalSha256
        ),

      "EXTERNAL_APPROVAL_INVALID"
    );
  }

  if (command === "create") {
    requireCondition(
      external.mode === "single" &&
        external.auditReportFile === undefined,

      "EXTERNAL_CREATE_REQUIRES_SINGLE_PLANNER"
    );
  }
}

function baseScope(
  options: CommonOptions,

  external: ExternalEngineeringOptions
) {
  return {
    mode: external.mode,

    gatewayRevision:
      external.gateway.configurationRevision,

    output: options.out
      ? resolve(options.out)
      : null,

    binary: options.bin
      ? resolve(options.bin)
      : process.env.LCEDA_PRO_BIN
        ? resolve(process.env.LCEDA_PRO_BIN)
        : null,
  };
}

function previewRequested(
  options: ExternalEngineeringOptions
): boolean {
  return (
    options.previewOnly === true ||
    options.approvalSha256 === undefined
  );
}

function lockDisclosure(
  locks: RequirementLock,

  additional: readonly string[] = []
) {
  return {
    ...structuredClone(locks),

    clarificationNeeded: [
      ...new Set([
        ...(locks.clarificationNeeded ?? []),
        ...additional,
      ]),
    ],

    coverage: {
      extractor: "frozen-requirement-lock",

      extractedItemCount: locks.items.length,

      exhaustiveNaturalLanguageCoverage: false,

      engineerConfirmationRequired: true,

      limitations: [
        "仅已提取并展示的约束获得对应的确定性检查。",

        "未识别的功能、指定料号及机械要求需要工程师复核。",

        "电气与热筛查不能替代实物上电、EMC 或制造认证。",
      ],
    },
  };
}

function receiptSummary(
  receipts: ExternalCallReceipt[]
) {
  return {
    externalReceipts: receipts,

    modelCalls: receipts.filter(
      (receipt) => receipt.dispatchAttempted
    ).length,

    modelIdentities: receipts.map(
      (receipt) => receipt.identity
    ),

    modelIdentity:
      receipts.at(-1)?.identity ?? null,
  };
}

function externalFailure(
  command: "audit" | "create",

  error: unknown
): EngineeringResult {
  const code = externalErrorCode(error);

  const status: EngineeringStatus =
    /APPROVAL|INVALID|CONFLICT|REQUIRES|NOT_CONFIGURED|PRIVACY|SECRET|EVIDENCE_REQUIRED|SAME|NOT_AUTHORIZED/
      .test(code)
      ? "INVALID_REQUEST"
      : /CHANGED|STALE/.test(code)
        ? "STALE_PLAN"
        : "EXECUTION_FAILED";

  return result(command, status, {
    error: code,

    applied: false,

    createdProjects: 0,

    externalPreview: null,

    modelParticipation: "NONE",

    ...receiptSummary([]),
  });
}

export async function createWithExternal(
  options: CreateOptions,

  materialize: (
    outcome: PlannerOutcome
  ) => Promise<EngineeringResult>
): Promise<EngineeringResult> {
  let completed: ExternalPlanningResult | undefined;

  let materializationStarted = false;

  try {
    const external = options.external!;

    validateExternal(
      options,
      external,
      "create"
    );

    requireCondition(
      options.dryRun === undefined ||
        typeof options.dryRun === "boolean",

      "EXTERNAL_DRY_RUN_INVALID"
    );

    const task = await prepareExternalPlanning(
      external.gateway,

      options.spec
    );

    const extra =
      task.immediate?.outcome.status ===
        "NEEDS_CLARIFICATION"
        ? task.immediate.outcome.reasons
        : [];

    const disclosure = lockDisclosure(
      task.locks,
      extra
    );

    const base = {
      requirementLocks: disclosure,

      locks: task.locks,

      lockSha256: task.lockSha256,

      catalogDigest: task.catalogDigest,

      externalMode: "single",

      dryRun: options.dryRun === true,

      externalPreview: null,

      applied: false,

      createdProjects: 0,

      hardwareRelease: "HOLD",
    };

    if (task.immediate) {
      const outcome = task.immediate.outcome;

      if (outcome.status === "REJECTED") {
        const context = await loadPlannerCatalogContext();

        requireCondition(
          context.catalogDigest === task.catalogDigest,

          "EXTERNAL_CATALOG_CHANGED"
        );

        const proof = independentRejection(
          outcome.locks,

          context.admitted,

          outcome.rejection
        );

        return result(
          "create",

          proof
            ? "REJECTED_INFEASIBLE"
            : "BLOCKED",

          {
            ...base,

            ...receiptSummary([]),

            modelParticipation: "NONE",

            rejection:
              proof?.report ?? outcome.rejection,

            numericProof: proof?.proof ?? null,

            independentNumericProof: proof
              ? "CONFIRMED"
              : "UNPROVEN",
          }
        );
      }

      requireCondition(
        outcome.status === "NEEDS_CLARIFICATION",

        "EXTERNAL_IMMEDIATE_RESULT_INVALID"
      );

      return result(
        "create",
        "NEEDS_CLARIFICATION",

        {
          ...base,

          ...receiptSummary([]),

          reasons: outcome.reasons,

          modelParticipation: "NONE",
        }
      );
    }

    requireCondition(
      task.preview,

      "EXTERNAL_PREVIEW_MISSING"
    );

    const scope = approvalScope(
      task.preview,

      {
        ...baseScope(options, external),

        command: "create",

        dryRun: options.dryRun === true,

        lockSha256: task.lockSha256,

        catalogDigest: task.catalogDigest,
      }
    );

    if (previewRequested(external)) {
      return result(
        "create",
        "NEEDS_CLARIFICATION",

        {
          ...base,

          ...receiptSummary([]),

          externalPreview: previewApproval(
            task.preview,
            scope
          ),

          modelParticipation: "NONE",

          externalStatus: "AWAITING_APPROVAL",

          reasons: [
            "REQUIREMENT_LOCK_AND_EGRESS_CONFIRMATION_REQUIRED",
          ],

          message:
            "请核对硬约束及外发正文，再确认本次规划请求。",
        }
      );
    }

    consumeApproval(
      external.approvalSha256!,
      scope
    );

    completed = await task.execute(
      task.preview.approvalSha256
    );

    const outcome = completed.outcome;

    const metadata = {
      ...receiptSummary(completed.receipts),

      modelParticipation:
        completed.modelParticipation,

      externalMode: external.mode,

      externalStatus:
        outcome.status === "INFRA_ERROR"
          ? "FAILED"
          : "COMPLETED",

      requirementLocks: disclosure,

      lockSha256: completed.lockSha256,

      catalogDigest: completed.catalogDigest,

      llmMeta: outcome.llmMeta,

      hardwareRelease: "HOLD",
    };

    if (outcome.status === "INFRA_ERROR") {
      return result(
        "create",
        "EXECUTION_FAILED",

        {
          ...base,
          ...metadata,

          error: outcome.message,
        }
      );
    }

    if (outcome.status === "SEARCH_EXHAUSTED") {
      return result(
        "create",
        "SEARCH_EXHAUSTED",

        {
          ...base,
          ...metadata,

          feedbackHistory: outcome.feedbackHistory,
        }
      );
    }

    if (outcome.status === "NEEDS_CLARIFICATION") {
      return result(
        "create",
        "NEEDS_CLARIFICATION",

        {
          ...base,
          ...metadata,

          reasons: outcome.reasons,
        }
      );
    }

    requireCondition(
      outcome.status === "FEASIBLE" ||
        outcome.status === "REJECTED",

      "EXTERNAL_PLANNER_OUTCOME_INVALID"
    );

    const fresh = await loadPlannerCatalogContext();

    requireCondition(
      fresh.catalogDigest === completed.catalogDigest,

      "EXTERNAL_CATALOG_CHANGED"
    );

    requireCondition(
      externalDigest(outcome.locks) ===
        externalDigest(task.locks),

      "EXTERNAL_LOCK_CHANGED"
    );

    const independent = independentRejection(
      outcome.locks,

      fresh.admitted,

      outcome.status === "REJECTED"
        ? outcome.rejection
        : undefined
    );

    if (outcome.status === "REJECTED") {
      return result(
        "create",

        independent
          ? "REJECTED_INFEASIBLE"
          : "BLOCKED",

        {
          ...base,
          ...metadata,

          rejection:
            independent?.report ??
            outcome.rejection,

          numericProof:
            independent?.proof ?? null,

          independentNumericProof: independent
            ? "CONFIRMED"
            : "UNPROVEN",
        }
      );
    }

    requireCondition(
      !independent &&
        outcome.preflight.passed === true &&
        outcome.preflight.gates.length === 11 &&
        outcome.preflight.gates.every(
          (g) =>
            g.verdict === "PASS" ||
            g.verdict === "WARN"
        ) &&
        !outcome.preflight.simulatedVemreViolations.some(
          (v) =>
            v.severity === "P0" ||
            v.severity === "P1"
        ),

      "EXTERNAL_FINAL_PREFLIGHT_REJECTED"
    );

    materializationStarted = options.dryRun !== true;

    const created = await materialize(outcome);

    return {
      ...created,

      ...metadata,

      hardwareRelease: "HOLD",
    };
  } catch (error) {
    const failure = externalFailure(
      "create",
      error
    );

    return {
      ...failure,

      ...receiptSummary(completed?.receipts ?? []),

      createdProjects:
        materializationStarted ? null : 0,

      modelParticipation:
        completed?.modelParticipation ?? "NONE",
    };
  }
}

interface AuditEvidence {
  report: EngineeringResult;

  contract: HardwareContractDocument;

  violations: RuleViolation[];

  sourceDirectory: string;

  sourceTreeSha256: string;

  semanticSha256: string;

  catalogDigest: string;

  root: string;
}

function readLocalJson(
  path: string
): unknown {
  const file = checkedRegular(path);

  const size = lstatSync(file).size;

  requireCondition(
    Number.isSafeInteger(size) &&
      size > 0 &&
      size <= 32 * 1024 * 1024,

    "EXTERNAL_AUDIT_EVIDENCE_SIZE_INVALID"
  );

  try {
    const bytes = readFileSync(file);

    requireCondition(
      bytes.length === size,

      "EXTERNAL_AUDIT_EVIDENCE_CHANGED"
    );

    return JSON.parse(
      new TextDecoder(
        "utf-8",
        { fatal: true }
      ).decode(bytes)
    );
  } catch {
    throw new ExternalModelError(
      "EXTERNAL_AUDIT_EVIDENCE_INVALID"
    );
  }
}

function isObject(
  value: unknown
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function isDigest(
  value: unknown
): value is string {
  return (
    typeof value === "string" &&
    /^[a-f0-9]{64}$/.test(value)
  );
}

function loadAuditEvidence(
  project: string,

  reportFile: string
): AuditEvidence {
  const source = resolveProject(project);

  const file = checkedRegular(reportFile);

  requireCondition(
    basename(file) === "engineering-report.json",

    "EXTERNAL_AUDIT_REPORT_NAME_INVALID"
  );

  const root = checkedDirectory(dirname(file));

  assertDisjoint(source.directory, root);

  const report = readLocalJson(file);

  requireCondition(
    isObject(report) &&
      report.schemaVersion === "engineering-service-v1" &&
      report.command === "audit" &&
      report.applied === false &&
      report.originalChangedBytes === 0 &&
      report.hardwareRelease === "HOLD" &&
      report.modelParticipation === "NONE" &&
      report.modelRequested === "off" &&
      typeof report.workspaceRoot === "string" &&
      samePath(report.workspaceRoot, root) &&
      isDigest(report.originalTreeSha256) &&
      isDigest(report.semanticSha256) &&
      isDigest(report.catalogDigest) &&
      Array.isArray(report.findings) &&
      isObject(report.binding) &&
      report.binding.connectivityVerified === true &&
      report.binding.geometryVerified === true &&
      Array.isArray(report.lifecycle) &&
      report.lifecycle.length > 0 &&
      report.lifecycle.every(
        (record) =>
          isObject(record) &&
          record.closeConfirmed === true &&
          record.callbackSucceeded === true
      ) &&
      Array.isArray(report.sourceCheckpoints) &&
      report.sourceCheckpoints.length > 0 &&
      report.sourceCheckpoints.every(
        (checkpoint) =>
          isObject(checkpoint) &&
          checkpoint.identical === true
      ),

    "EXTERNAL_AUDIT_EVIDENCE_INVALID"
  );

  const sourceTree = scanTree(source.directory);

  requireCondition(
    sourceTree.treeSha256 ===
      report.originalTreeSha256,

    "EXTERNAL_AUDIT_SOURCE_CHANGED"
  );

  const contract = readLocalJson(
    join(root, "observed-contract.json")
  );

  requireCondition(
    isObject(contract) &&
      Array.isArray(contract.components) &&
      Array.isArray(contract.powerRails) &&
      Array.isArray(contract.interfaces) &&
      isObject(contract.boardConstraints),

    "EXTERNAL_AUDIT_CONTRACT_INVALID"
  );

  return {
    report: report as unknown as EngineeringResult,

    contract:
      contract as unknown as HardwareContractDocument,

    violations:
      report.findings as RuleViolation[],

    sourceDirectory: source.directory,

    sourceTreeSha256: sourceTree.treeSha256,

    semanticSha256: report.semanticSha256,

    catalogDigest: report.catalogDigest,

    root,
  };
}

function auditScope(
  options: ProjectOptions,

  external: ExternalEngineeringOptions,

  evidence: AuditEvidence,

  preview: ExternalBatchPreview
): string {
  return approvalScope(
    preview,

    {
      ...baseScope(options, external),

      command: "audit",

      sourceDirectory:
        evidence.sourceDirectory,

      sourceTreeSha256:
        evidence.sourceTreeSha256,

      semanticSha256:
        evidence.semanticSha256,

      catalogDigest:
        evidence.catalogDigest,

      envelope:
        options.envelope ?? null,
    }
  );
}

function auditReviewResult(
  base: EngineeringResult,

  review: ExternalReviewResult
): EngineeringResult {
  return {
    ...base,

    deterministicStatus: base.status,

    boardStatus: base.status,

    modelRequested: "external",

    modelParticipation: review.participation,

    externalStatus: review.status,

    externalReview: review,

    ...receiptSummary(review.receipts),

    advisoryOnly: true,

    writeAuthorized: false,

    reportFileScope:
      "DETERMINISTIC_AUDIT_ONLY",

    hardwareRelease: "HOLD",
  };
}

function finalizeExternalAuditSource(
  evidence: Pick<
    AuditEvidence,

    | "sourceDirectory"
    | "sourceTreeSha256"
  >,

  value: EngineeringResult
): EngineeringResult {
  let finalTreeSha256: string;

  try {
    finalTreeSha256 = scanTree(
      evidence.sourceDirectory
    ).treeSha256;
  } catch {
    const protectedStatus = [
      "ORIGINAL_CHANGED",

      "SESSION_UNCONFIRMED",

      "ROLLBACK_FAILED",

      "ROLLED_BACK",
    ].includes(value.status);

    return result(
      "audit",

      protectedStatus
        ? value.status
        : "UNMEASURED",

      {
        ...value,

        deterministicStatus:
          value.deterministicStatus ??
          value.status,

        boardStatus: "UNMEASURED",

        wholeBoardPolicySatisfied: false,

        originalChangedBytes: null,

        finalSourceVerification: {
          state: "UNMEASURED",

          expectedTreeSha256:
            evidence.sourceTreeSha256,

          observedTreeSha256: null,

          reason:
            "EXTERNAL_AUDIT_SOURCE_FINAL_SCAN_FAILED",
        },

        priorError: value.error ?? null,

        error:
          "EXTERNAL_AUDIT_SOURCE_FINAL_SCAN_FAILED",

        advisoryOnly: true,

        writeAuthorized: false,

        hardwareRelease: "HOLD",
      }
    );
  }

  if (
    finalTreeSha256 !== evidence.sourceTreeSha256
  ) {
    return result(
      "audit",

      "ORIGINAL_CHANGED",

      {
        ...value,

        deterministicStatus:
          value.deterministicStatus ??
          value.status,

        boardStatus: "UNMEASURED",

        wholeBoardPolicySatisfied: false,

        originalChangedBytes: null,

        finalSourceVerification: {
          state: "CHANGED",

          expectedTreeSha256:
            evidence.sourceTreeSha256,

          observedTreeSha256:
            finalTreeSha256,

          reason:
            "EXTERNAL_AUDIT_SOURCE_CHANGED",
        },

        priorError: value.error ?? null,

        error:
          "EXTERNAL_AUDIT_SOURCE_CHANGED",

        advisoryOnly: true,

        writeAuthorized: false,

        hardwareRelease: "HOLD",
      }
    );
  }

  return {
    ...value,

    // 只保留已经由原工程服务证明的 0。
    // 禁止覆盖先前未测量或已检测到变化的结果。
    originalChangedBytes:
      value.originalChangedBytes === 0 &&
      value.status !== "ORIGINAL_CHANGED"
        ? 0
        : null,

    finalSourceVerification: {
      state: "IDENTICAL",

      expectedTreeSha256:
        evidence.sourceTreeSha256,

      observedTreeSha256:
        finalTreeSha256,

      reason: null,
    },

    hardwareRelease: "HOLD",
  };
}

export async function auditWithExternal(
  options: ProjectOptions,

  runDeterministicAudit:
    () => Promise<EngineeringResult>
): Promise<EngineeringResult> {
  let deterministic:
    | EngineeringResult
    | undefined;

  let sourceAnchor:
    | AuditEvidence
    | undefined;

  let runningReview:
    | ReturnType<typeof prepareExternalReview>
    | undefined;

  let receivedReview:
    | ExternalReviewResult
    | undefined;

  try {
    const external = options.external!;

    validateExternal(
      options,
      external,
      "audit"
    );

    if (!external.auditReportFile) {
      return result(
        "audit",
        "NEEDS_CLARIFICATION",

        {
          externalStatus:
            "LOCAL_AUDIT_EVIDENCE_REQUIRED",

          externalPreview: null,

          modelParticipation: "NONE",

          ...receiptSummary([]),

          applied: false,

          originalChangedBytes: null,

          reasons: [
            "DETERMINISTIC_AUDIT_REPORT_REQUIRED",
          ],

          message:
            "请先执行一次本地确定性体检，再指定该次生成的 engineering-report.json 进行外发预览。",
        }
      );
    }

    const prior = loadAuditEvidence(
      options.project,

      external.auditReportFile
    );

    sourceAnchor = prior;

    const task = prepareExternalReview(
      external.gateway,

      prior.contract,

      prior.violations,

      external.mode,

      prior.sourceTreeSha256
    );

    const scope = auditScope(
      options,

      external,

      prior,

      task.preview
    );

    if (previewRequested(external)) {
      return result(
        "audit",
        "NEEDS_CLARIFICATION",

        {
          externalMode: external.mode,

          externalStatus: "AWAITING_APPROVAL",

          externalPreview: previewApproval(
            task.preview,

            scope,

            prior.sourceDirectory
          ),

          sourceTreeSha256:
            prior.sourceTreeSha256,

          semanticSha256:
            prior.semanticSha256,

          catalogDigest:
            prior.catalogDigest,

          priorDeterministicStatus:
            prior.report.status,

          evidenceScope:
            "PREVIOUS_LOCAL_AUDIT",

          requirementLocks: null,

          modelParticipation: "NONE",

          ...receiptSummary([]),

          applied: false,

          originalChangedBytes: 0,

          advisoryOnly: true,
          writeAuthorized: false,

          message:
            "外发正文取自已完成的本地体检。授权后将重新无头回读，确认内容未变化后才允许发送。",
        }
      );
    }

    // 在启动任何新工作区或无头会话前拒绝错误审批。
    verifyApproval(
      external.approvalSha256!,

      scope,

      prior.sourceDirectory
    );

    deterministic = await runDeterministicAudit();

    if (
      deterministic.command !== "audit" ||
      deterministic.applied !== false ||
      deterministic.originalChangedBytes !== 0 ||
      typeof deterministic.reportFile !== "string" ||
      deterministic.originalTreeSha256 !==
        prior.sourceTreeSha256
    ) {
      return finalizeExternalAuditSource(
        prior,

        {
          ...deterministic,

          deterministicStatus:
            deterministic.status,

          externalStatus:
            "LOCAL_READBACK_NOT_ELIGIBLE",

          modelParticipation: "NONE",

          ...receiptSummary([]),

          advisoryOnly: true,

          writeAuthorized: false,

          hardwareRelease: "HOLD",
        }
      );
    }

    const fresh = loadAuditEvidence(
      options.project,

      deterministic.reportFile
    );

    requireCondition(
      !samePath(prior.root, fresh.root) &&
        fresh.semanticSha256 === prior.semanticSha256 &&
        fresh.catalogDigest === prior.catalogDigest &&
        fresh.sourceTreeSha256 === prior.sourceTreeSha256 &&
        fresh.report.status === deterministic.status,

      "EXTERNAL_AUDIT_EVIDENCE_CHANGED"
    );

    const confirmedTask = prepareExternalReview(
      external.gateway,

      fresh.contract,

      fresh.violations,

      external.mode,

      fresh.sourceTreeSha256
    );

    const confirmedScope = auditScope(
      options,

      external,

      fresh,

      confirmedTask.preview
    );

    requireCondition(
      scope === confirmedScope &&
        task.preview.approvalSha256 ===
          confirmedTask.preview.approvalSha256 &&
        task.summarySha256 ===
          confirmedTask.summarySha256,

      "EXTERNAL_AUDIT_PREVIEW_CHANGED"
    );

    requireCondition(
      scanTree(fresh.sourceDirectory).treeSha256 ===
        prior.sourceTreeSha256,

      "EXTERNAL_AUDIT_SOURCE_CHANGED"
    );

    consumeApproval(
      external.approvalSha256!,

      confirmedScope,

      fresh.sourceDirectory
    );

    runningReview = confirmedTask;

    receivedReview = await confirmedTask.execute(
      confirmedTask.preview.approvalSha256
    );

    const reviewed = auditReviewResult(
      deterministic,

      receivedReview
    );

    return finalizeExternalAuditSource(
      fresh,

      reviewed
    );
  } catch (error) {
    const failure = externalFailure(
      "audit",

      error
    );

    const receipts =
      receivedReview?.receipts ??
      runningReview?.receipts ??
      [];

    if (deterministic) {
      const previous = receivedReview
        ? auditReviewResult(
            deterministic,

            receivedReview
          )
        : deterministic;

      const failed: EngineeringResult = {
        ...previous,

        deterministicStatus:
          deterministic.status,

        externalStatus:
          receivedReview?.status ?? "FAILED",

        externalError: failure.error,

        modelParticipation:
          receivedReview?.participation ?? "NONE",

        ...receiptSummary(receipts),

        reportFileScope:
          "DETERMINISTIC_AUDIT_ONLY",

        advisoryOnly: true,

        writeAuthorized: false,

        hardwareRelease: "HOLD",
      };

      if (sourceAnchor) {
        return finalizeExternalAuditSource(
          sourceAnchor,

          failed
        );
      }

      return failed;
    }

    return {
      ...failure,

      ...receiptSummary(receipts),

      hardwareRelease: "HOLD",
    };
  }
}

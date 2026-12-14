import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, lstatSync, realpathSync } from "node:fs";
import { resolve, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = fileURLToPath(
    new URL("../../../", import.meta.url)
  ),
  cache = resolve(repo, "fixtures/ablation-3d-llm-cache/v10"),
  hash = (b: Uint8Array | string) =>
    createHash("sha256").update(b).digest("hex");

export type Block = {
  clusters: number;
  seed: number;
  replicates: number;
  report: Record<string, unknown>;
};

type Cost = {
  promptChars: number;
  outputChars: number;
  estTokens: number;
};

export const TELEMETRY_FIELDS = Object.freeze([
  "apiRetry",
  "noticeErrors",
  "noticeWarnings",
  "otherSystem",
  "rateLimit",
  "thinking",
  "zeroTextTruncations",
] as const);

export type TelemetryCounts = Record<
  (typeof TELEMETRY_FIELDS)[number],
  number
>;

export function emptyTelemetry(): TelemetryCounts {
  return {
    thinking: 0,
    rateLimit: 0,
    apiRetry: 0,
    otherSystem: 0,
    noticeErrors: 0,
    noticeWarnings: 0,
    zeroTextTruncations: 0,
  };
}

/**
 * Codex 的 apiRetry 是通知中具有重连语义的子集。
 * otherSystem 包含非重连通知和 item.updated。
 */
export function codexStreamUpdates(
  t: TelemetryCounts
): number {
  const notices = t.noticeErrors + t.noticeWarnings;
  const ordinary = notices - t.apiRetry;

  assert(
    Number.isSafeInteger(notices) &&
    ordinary >= 0 &&
    t.otherSystem >= ordinary,
    "V5_CODEX_NOTICE_ACCOUNTING"
  );

  return t.otherSystem - ordinary;
}

export function assertTelemetryRow(
  provider: "codex" | "claude",
  t: TelemetryCounts,
  finish: string,
  responseSha256: string
): void {
  assert(
    t &&
    typeof t === "object" &&
    !Array.isArray(t) &&
    Object.keys(t).sort().join(",") ===
      TELEMETRY_FIELDS.join(",") &&
    TELEMETRY_FIELDS.every(k =>
      Number.isSafeInteger(t[k]) && t[k] >= 0
    ),
    "V5_TELEMETRY_INVALID"
  );

  if (provider === "codex") {
    assert(
      t.thinking === 0 &&
      t.rateLimit === 0 &&
      t.zeroTextTruncations === 0 &&
      finish === "turn_completed",
      "CODEX_TELEMETRY_BINDING"
    );

    codexStreamUpdates(t);

    return;
  }

  assert(
    t.noticeErrors === 0 &&
    t.noticeWarnings === 0 &&
    t.zeroTextTruncations <= 1,
    "CLAUDE_TELEMETRY_BINDING"
  );

  assert(
    finish === "end_turn" ||
    finish === "max_tokens",
    "CLAUDE_FINISH"
  );

  if (t.zeroTextTruncations === 1) {
    assert(
      finish === "max_tokens" &&
      responseSha256 === hash(""),
      "CLAUDE_ZERO_TEXT_BINDING"
    );
  }
}

export type Provider3D = "codex" | "claude";

/**
 * 历史 v5 策略原样保留，用于验证历史 start.json。
 */
export const V5_TRANSPORT_POLICY = Object.freeze({
  version: 5,

  globalLimit: 4,
  claudeLimit: 2,

  retryDelaysMs: Object.freeze([5000, 15000]),

  claudeSessionPersistence: false,

  timeoutMs: 1_800_000,

  maxTokensPolicy: "invalidate_without_resampling",
  continuationPolicy: "reject",

  claudeNoTextPolicy: "max_tokens_only",

  codexDisabledFeatures: Object.freeze([
    "shell_tool",
    "multi_agent",
  ] as const),

  codexReconnectPolicy: "successful_turn_only",
  codexNoticePolicy: "structured_on_success",

  codexOuterRetryPolicy:
    "pre_spawn_resource_failure_only",
} as const);

export const V6_TRANSPORT_POLICY = Object.freeze({
  ...V5_TRANSPORT_POLICY,

  version: 6,

  // 每个独立 CLI 进程的不可延长总时限。
  timeoutMs: 7_200_000,

  // 从启动到首个 stdout 字节、相邻 stdout 数据块、
  // 最后一个 stdout 字节到 close 均受此限制。
  idleTimeoutMs: Object.freeze({
    codex: 1_200_000,
    claude: 1_800_000,
  }),

  // 覆盖最多三个外层尝试以及退避和清理开销。
  gatewayTimeoutMs: 21_900_000,

  maxStdoutBytes: 16 * 1024 * 1024,

  terminationGraceMs: 15_000,
  killTimeoutMs: 10_000,

  timeoutPolicy: "wall_and_stdout_idle",
  timeoutRetryPolicy: "forbidden",

  clock: "monotonic_ms",
  idleRefresh: "nonempty_stdout_bytes",
} as const);

export const V7_TRANSPORT_POLICY = Object.freeze({
  ...V6_TRANSPORT_POLICY,

  version: 7,

  retryDelaysMs: Object.freeze([
    30_000,
    90_000,
    180_000,
  ]),

  gatewayTimeoutMs: 30_000_000,

  claudeTransientStatuses: Object.freeze([
    null,
    408,
    429,
    500,
    502,
    503,
    504,
    529,
  ] as const),

  claudeExhaustionRetries: 10,

  claudeStreamRetryPolicy:
    "exhausted_no_visible_text_thinking_only",

  claudeNullStatusPolicy:
    "explicit_null_with_exhaustion_only",

  retryAccounting:
    "separate_discarded_native_usage",

  resumePolicy: "forbidden",
} as const);

export const V8_TRANSPORT_POLICY = Object.freeze({
  ...V7_TRANSPORT_POLICY,

  version: 8,

  continuationPolicy: "reject",

  claudeContinuationDisposition:
    "invalidate_first_turn_without_resampling",

  claudeMaxReportedTurns: 4,

  claudeBoundaryPolicy:
    "contiguous_message_id_or_synthetic_user",

  claudeStoredTextPolicy:
    "first_turn_only",

  claudeNativeUsagePolicy:
    "all_reported_cli_turns",

  claudeContinuationFailurePolicy:
    "verified_terminal_only",

  claudeContinuationTransportPolicy:
    "invalidate_after_verified_exhaustion",

  claudeNormalizedFinish:
    "max_tokens_for_invalidated_candidate",
} as const);

export const V9_TRANSPORT_POLICY = Object.freeze({
  ...V8_TRANSPORT_POLICY,

  version: 9,

  claudeOutputAccounting:
    "usage_primary_model_usage_optional_gte",

  claudeOutputDeltaDisclosure:
    "per_request_and_aggregate",

  claudeThinkingCrossCheck:
    "exact_when_reported",

  claudeFailureOutputAccounting:
    "strict_equality_required_for_outer_retry",
} as const);

export const V10_TRANSPORT_POLICY = Object.freeze({
  ...V9_TRANSPORT_POLICY,

  version: 10,

  claudeFailureProfileVersion:
    "claude-code-2.1.334-observed-v1",

  claudeStreamRetryPolicy:
    "strict_or_verified_interrupted_thinking",

  claudeFailureOutputAccounting:
    "strict_or_observed_message_start_profile",

  claudeNullStatusPolicy:
    "complete_budget_or_verified_eleven_streams",

  claudeRetryBudgetPolicy:
    "segmented_terminal_budget_with_evidence",

  claudeShortExhaustionPolicy:
    "reject_unproven_zero_or_one_retry",

  claudeInterruptedStartAccounting:
    "separate_primary_secondary_reasoning",

  claudeInterruptedStartProfiles: Object.freeze([
    "remaining_8_two_notices",
    "remaining_8_one_notice",
    "remaining_9_no_prefix",
    "eleven_interrupted_streams",
  ] as const),

  claudeReducedBudgetStatuses:
    Object.freeze([502, 503] as const),
} as const);

export type RetryStatus =
  (typeof V10_TRANSPORT_POLICY
    .claudeTransientStatuses)[number];

export function isRetryStatus(
  value: unknown
): value is RetryStatus {
  return V10_TRANSPORT_POLICY
    .claudeTransientStatuses
    .some(status => status === value);
}

export interface RetryPulse {
  attempt: number;
  maxRetries: number;
  status: RetryStatus;
}

export type RetryProfile =
  | "pre_generation"
  | "strict_thinking"
  | "remaining_8_two_notices"
  | "remaining_8_one_notice"
  | "remaining_9_no_prefix"
  | "eleven_interrupted_streams";

export const CLAUDE_FAILURE_TAGS = Object.freeze([
  "unknown",
  "api_error",
  "overloaded_error",
  "rate_limit_error",
  "server_error",
  "connection_error",
  "api_connection_error",
  "timeout_error",
  "network_error",
  "timeout",
  "overloaded",
  "rate_limit",
  "connection_failed",
  "request_timeout",
  "stream_idle_timeout",
  "no_response",
  "timed_out",
  "rate_limited",
  "response_ended",
  "unexpected_response",
] as const);

export type ClaudeFailureTag =
  (typeof CLAUDE_FAILURE_TAGS)[number];

export function isClaudeFailureTag(
  value: unknown
): value is ClaudeFailureTag {
  return CLAUDE_FAILURE_TAGS.some(
    tag => tag === value
  );
}

export interface ClaudeRetryProof {
  reason:
    | "CLAUDE_PREGEN_TRANSIENT"
    | "CLAUDE_TRANSPORT_STREAM_LOST";

  profile: RetryProfile;

  cliTurns: 1;
  userFrames: 0;

  exitCode: 1;
  stopReason: "stop_sequence";

  status: RetryStatus;

  terminalApiError: ClaudeFailureTag | null;

  syntheticApiError: ClaudeFailureTag | null;

  internalApiRetries: number;
  retryTrace: RetryPulse[];

  retriesAfterProgress: number;

  modelUsage: "empty" | "requested";

  resultBinding:
    | "empty"
    | "synthetic_echo";

  syntheticMessages: number;

  realTextBlocks: 0;

  discardedThinkingEvents: number;
  discardedThinkingBlocks: number;

  discardedInputTokens: number;
  discardedOutputTokens: number;
  discardedReasoningTokens: number;

  discardedCacheReadTokens: number;
  discardedCacheWriteTokens: number;

  discardedModelOutputTokens: number | null;

  discardedModelDeltaTokens: number | null;
}

export interface SpawnRetryProof {
  reason: "SPAWN_RESOURCE_UNAVAILABLE";
  internalApiRetries: 0;
}

export type RetryProof =
  | SpawnRetryProof
  | ClaudeRetryProof;

export type RetryEvidence = RetryProof & {
  delayMs: number;
  attemptMs: number;
};

export const DISCARDED_FIELDS = Object.freeze([
  "discardedThinkingEvents",
  "discardedThinkingBlocks",
  "discardedInputTokens",
  "discardedOutputTokens",
  "discardedReasoningTokens",
  "discardedCacheReadTokens",
  "discardedCacheWriteTokens",
] as const);

function validCount(n: unknown): n is number {
  return (
    typeof n === "number" &&
    Number.isSafeInteger(n) &&
    n >= 0
  );
}

function exactFields(
  x: object,
  expected: readonly string[]
): void {
  assert.deepEqual(
    Object.keys(x).sort(),
    [...expected].sort(),
    "TRANSPORT_EVIDENCE_FIELDS"
  );
}

export interface ClaudeOutputEvidence {
  usageOutputTokens: number;

  modelUsageOutputTokens: number | null;

  deltaTokens: number | null;
}

/**
 * primary 来自 result.usage.output_tokens。
 * secondary 来自 result.modelUsage[model].outputTokens。
 *
 * 仅 undefined 表示 CLI 没有报告第二轨计数。
 * 显式 null、字符串、负数和非安全整数均拒绝。
 */
export function readClaudeOutput(
  primary: unknown,
  secondary: unknown
): ClaudeOutputEvidence {
  assert(
    validCount(primary),
    "CLAUDE_OUTPUT_USAGE_PRIMARY"
  );

  if (secondary === undefined) {
    return {
      usageOutputTokens: primary,

      modelUsageOutputTokens: null,

      deltaTokens: null,
    };
  }

  assert(
    validCount(secondary),
    "CLAUDE_OUTPUT_USAGE_SECONDARY"
  );

  assert(
    secondary >= primary,
    "CLAUDE_OUTPUT_USAGE_REVERSED"
  );

  return {
    usageOutputTokens: primary,

    modelUsageOutputTokens: secondary,

    deltaTokens: secondary - primary,
  };
}

/**
 * 审计及回放必须独立绑定原始五字段 usage。
 */
export function assertClaudeOutput(
  provider: Provider3D,

  primary: unknown,

  evidence: ClaudeOutputEvidence | null
): void {
  assert(
    validCount(primary),
    "V9_OUTPUT_PRIMARY_INVALID"
  );

  if (provider === "codex") {
    assert.equal(
      evidence,
      null,
      "V9_CODEX_OUTPUT_EVIDENCE"
    );

    return;
  }

  assert(
    evidence !== null &&
    typeof evidence === "object" &&
    !Array.isArray(evidence),

    "V9_CLAUDE_OUTPUT_MISSING"
  );

  exactFields(evidence, [
    "usageOutputTokens",
    "modelUsageOutputTokens",
    "deltaTokens",
  ]);

  const rebuilt = readClaudeOutput(
    primary,

    evidence.modelUsageOutputTokens === null
      ? undefined
      : evidence.modelUsageOutputTokens
  );

  assert.deepEqual(
    evidence,
    rebuilt,
    "V9_CLAUDE_OUTPUT_BINDING"
  );
}

export function emptyClaudeOutputTotals() {
  return {
    reportedRequests: 0,
    unreportedRequests: 0,

    singleGapRequests: 0,
    multiGapRequests: 0,

    pairedUsageOutputTokens: 0,
    unpairedUsageOutputTokens: 0,

    modelUsageOutputTokens: 0,

    deltaTokens: 0,
    maxDeltaTokens: 0,
  };
}

export type ClaudeOutputTotals =
  ReturnType<typeof emptyClaudeOutputTotals>;

export function mergeClaudeOutput(
  totals: ClaudeOutputTotals,

  primary: unknown,

  evidence: ClaudeOutputEvidence | null,

  cliTurns: number
): void {
  assertClaudeOutput(
    "claude",
    primary,
    evidence
  );

  assert(
    evidence !== null,
    "V9_CLAUDE_OUTPUT_MISSING"
  );

  assert(
    validCount(cliTurns) &&
    cliTurns >= 1 &&
    cliTurns <=
      V9_TRANSPORT_POLICY.claudeMaxReportedTurns,

    "V9_CLAUDE_OUTPUT_TURNS"
  );

  if (evidence.modelUsageOutputTokens === null) {
    totals.unreportedRequests++;

    totals.unpairedUsageOutputTokens +=
      evidence.usageOutputTokens;
  } else {
    const delta = evidence.deltaTokens;

    assert(
      validCount(delta),
      "V9_CLAUDE_OUTPUT_DELTA"
    );

    totals.reportedRequests++;

    totals.pairedUsageOutputTokens +=
      evidence.usageOutputTokens;

    totals.modelUsageOutputTokens +=
      evidence.modelUsageOutputTokens;

    totals.deltaTokens += delta;

    totals.maxDeltaTokens = Math.max(
      totals.maxDeltaTokens,
      delta
    );

    if (delta > 0) {
      if (cliTurns === 1) {
        totals.singleGapRequests++;
      } else {
        totals.multiGapRequests++;
      }
    }
  }

  assert(
    Object.values(totals).every(validCount),
    "V9_OUTPUT_TOTAL_OVERFLOW"
  );
}

export function assertClaudeOutputTotals(
  totals: ClaudeOutputTotals,

  expectedRequests: number,

  primaryOutputTokens: number
): void {
  assert(
    totals &&
    typeof totals === "object" &&
    !Array.isArray(totals),

    "V9_OUTPUT_TOTAL_SCHEMA"
  );

  exactFields(
    totals,
    Object.keys(emptyClaudeOutputTotals())
  );

  assert(
    validCount(expectedRequests) &&
    validCount(primaryOutputTokens) &&
    Object.values(totals).every(validCount),

    "V9_OUTPUT_TOTAL_VALUES"
  );

  assert.equal(
    totals.reportedRequests +
      totals.unreportedRequests,

    expectedRequests,

    "V9_OUTPUT_REQUEST_COUNT"
  );

  assert.equal(
    totals.pairedUsageOutputTokens +
      totals.unpairedUsageOutputTokens,

    primaryOutputTokens,

    "V9_OUTPUT_PRIMARY_TOTAL"
  );

  assert.equal(
    totals.modelUsageOutputTokens -
      totals.pairedUsageOutputTokens,

    totals.deltaTokens,

    "V9_OUTPUT_DELTA_TOTAL"
  );

  const affected =
    totals.singleGapRequests +
    totals.multiGapRequests;

  assert(
    validCount(affected) &&
    affected <= totals.reportedRequests &&
    affected <= totals.deltaTokens &&

    totals.maxDeltaTokens <=
      totals.deltaTokens,

    "V9_OUTPUT_GAP_COUNT"
  );

  assert.equal(
    affected === 0,

    totals.deltaTokens === 0,

    "V9_OUTPUT_GAP_PRESENCE"
  );

  assert.equal(
    totals.maxDeltaTokens === 0,

    totals.deltaTokens === 0,

    "V9_OUTPUT_GAP_PEAK"
  );

  if (totals.reportedRequests === 0) {
    assert(
      totals.pairedUsageOutputTokens === 0 &&
      totals.modelUsageOutputTokens === 0 &&
      totals.deltaTokens === 0,

      "V9_UNREPORTED_SECONDARY_TOTAL"
    );
  }

  if (totals.unreportedRequests === 0) {
    assert.equal(
      totals.unpairedUsageOutputTokens,
      0,
      "V9_UNPAIRED_PRIMARY_TOTAL"
    );
  }
}

/**
 * 只验证可观察的内部重试事件序列。
 *
 * 不从重试事件数量直接推断供应商实际请求数。
 */
export function isRetryTrace(
  trace: readonly RetryPulse[]
): boolean {
  const budget =
    V10_TRANSPORT_POLICY.claudeExhaustionRetries;

  if (
    !Array.isArray(trace) ||
    trace.length > budget
  ) {
    return false;
  }

  for (let i = 0; i < trace.length; i++) {
    const pulse = trace[i];

    if (
      !pulse ||
      typeof pulse !== "object" ||
      Array.isArray(pulse) ||
      Object.keys(pulse).sort().join(",") !==
        "attempt,maxRetries,status" ||
      !validCount(pulse.attempt) ||
      !validCount(pulse.maxRetries) ||
      pulse.attempt < 1 ||
      pulse.maxRetries < 1 ||
      pulse.maxRetries > budget ||
      pulse.attempt > pulse.maxRetries ||
      !isRetryStatus(pulse.status)
    ) {
      return false;
    }

    if (i === 0) {
      if (pulse.attempt !== 1) return false;

      continue;
    }

    const previous = trace[i - 1]!;

    if (pulse.attempt === 1) {
      // 新段必须扣除此前至少已经观察到的消耗。
      if (
        pulse.maxRetries >= previous.maxRetries ||
        pulse.maxRetries >
          previous.maxRetries - previous.attempt ||
        pulse.maxRetries + i > budget
      ) {
        return false;
      }
    } else {
      if (
        pulse.maxRetries !== previous.maxRetries ||
        pulse.attempt !== previous.attempt + 1
      ) {
        return false;
      }
    }
  }

  return true;
}

function completeRetrySegment(
  trace: readonly RetryPulse[],

  maxRetries: number
): boolean {
  return (
    trace.length === maxRetries &&

    trace.every((pulse, i) =>
      pulse.attempt === i + 1 &&
      pulse.maxRetries === maxRetries &&
      isRetryStatus(pulse.status)
    )
  );
}

function gatewayPulse(
  pulse: RetryPulse
): boolean {
  return (
    pulse.status === 502 ||
    pulse.status === 503
  );
}

/**
 * 返回符合已登记形态的末段预算。
 *
 * 仅存在完整末段并不足以获得外层恢复资格。
 * 计费、生成、状态和合成错误证据由后续验证器绑定。
 */
export function exhaustedRetryBudget(
  trace: readonly RetryPulse[],

  retriesAfterProgress: number
): 8 | 9 | 10 | null {
  if (
    !isRetryTrace(trace) ||
    !validCount(retriesAfterProgress) ||
    retriesAfterProgress > trace.length
  ) {
    return null;
  }

  const last = trace.at(-1);

  if (!last) return null;

  const m = last.maxRetries;

  if (
    last.attempt !== m ||
    retriesAfterProgress < m
  ) {
    return null;
  }

  if (
    m === 10 &&
    completeRetrySegment(trace, 10)
  ) {
    return 10;
  }

  if (
    m === 9 &&
    completeRetrySegment(trace, 9) &&
    trace.every(gatewayPulse)
  ) {
    return 9;
  }

  if (
    m === 8 &&
    (trace.length === 9 || trace.length === 10)
  ) {
    const prefix = trace.slice(0, -8);

    const tail = trace.slice(-8);

    if (
      prefix.every((p, i) =>
        p.attempt === i + 1 &&
        p.maxRetries === 10 &&
        p.status === null
      ) &&

      completeRetrySegment(tail, 8) &&

      tail.every(gatewayPulse)
    ) {
      return 8;
    }
  }

  return null;
}

export function hasExhaustedRetries(
  trace: readonly RetryPulse[],

  retriesAfterProgress: number
): boolean {
  return exhaustedRetryBudget(
    trace,
    retriesAfterProgress
  ) !== null;
}

export function deriveRetryProfile(
  p: Omit<ClaudeRetryProof, "profile">
): RetryProfile {
  const trace = p.retryTrace;

  const after = p.retriesAfterProgress;

  const budget = exhaustedRetryBudget(
    trace,
    after
  );

  const input =
    p.discardedInputTokens;

  const output =
    p.discardedOutputTokens;

  const reasoning =
    p.discardedReasoningTokens;

  const modelOutput =
    p.discardedModelOutputTokens;

  const zeroObserved =
    DISCARDED_FIELDS.every(k => p[k] === 0);

  if (p.reason === "CLAUDE_PREGEN_TRANSIENT") {
    assert(
      zeroObserved &&
      p.modelUsage === "empty" &&
      modelOutput === null &&
      after === trace.length &&

      // 生成前的常规 HTTP 临时拒绝不要求内部预算耗尽。
      // null 状态必须完整观察到 10 次重试。
      (
        p.status !== null ||
        budget === 10
      ) &&

      // 不允许零用量失败借用“扣减预算”例外。
      trace.every(x => x.maxRetries === 10),

      "TRANSPORT_PREGEN_PROOF"
    );

    return "pre_generation";
  }

  assert(
    p.reason === "CLAUDE_TRANSPORT_STREAM_LOST" &&
    !zeroObserved,

    "TRANSPORT_STREAM_LOSS_PROOF"
  );

  // 保留 v9 已验证的严格恢复路径。
  if (
    output === reasoning &&
    (
      modelOutput === null ||
      modelOutput === output
    )
  ) {
    assert(
      budget === 10,
      "TRANSPORT_STRICT_EXHAUSTION"
    );

    return "strict_thinking";
  }

  /*
   * v10 新增：仅允许本机 2.1.334 探针支持的
   * message_start 初始计数特征。
   *
   * 不允许任意 U-T 容差。
   */
  assert(
    p.modelUsage === "requested" &&

    p.syntheticMessages === 1 &&

    p.realTextBlocks === 0 &&
    p.userFrames === 0 &&
    p.cliTurns === 1 &&

    reasoning === 0 &&

    output > 0 &&
    output <= 11 &&

    input === 2 * output &&

    modelOutput !== null &&
    modelOutput > output &&

    (
      p.discardedThinkingEvents > 0 ||
      p.discardedThinkingBlocks > 0
    ),

    "TRANSPORT_INTERRUPTED_START_EVIDENCE"
  );

  if (
    p.status === 502 ||
    p.status === 503
  ) {
    if (
      budget === 8 &&

      output === 2 &&

      p.discardedThinkingBlocks === 0 &&

      p.discardedThinkingEvents > 0
    ) {
      if (
        trace.length === 10 &&
        after >= 8
      ) {
        return "remaining_8_two_notices";
      }

      if (
        trace.length === 9 &&
        after >= 8
      ) {
        return "remaining_8_one_notice";
      }
    }

    if (
      budget === 9 &&

      output === 1 &&

      trace.length === 9 &&

      p.discardedThinkingBlocks >= 1
    ) {
      return "remaining_9_no_prefix";
    }
  }

  /*
   * E2a：
   * 第十次内部重试之后的最终流仍可能产生思考活动，
   * 因此不能将实际 after 强制改写为 10。
   */
  if (
    p.status === null &&

    p.terminalApiError === "connection_failed" &&

    output === 11 &&
    input === 22 &&

    p.discardedThinkingBlocks === 0 &&

    p.discardedThinkingEvents > 0 &&

    completeRetrySegment(trace, 10) &&

    trace.every(x => x.status === null)
  ) {
    return "eleven_interrupted_streams";
  }

  throw Error(
    "TRANSPORT_INTERRUPTED_START_UNPROVEN"
  );
}

export function assertRetryProof(
  proof: RetryProof,

  provider: Provider3D
): void {
  assert(
    proof &&
    typeof proof === "object" &&
    !Array.isArray(proof),

    "TRANSPORT_EVIDENCE_SCHEMA"
  );

  if (proof.reason === "SPAWN_RESOURCE_UNAVAILABLE") {
    exactFields(proof, [
      "reason",
      "internalApiRetries",
    ]);

    assert.equal(
      proof.internalApiRetries,
      0,
      "TRANSPORT_SPAWN_COUNTER"
    );

    return;
  }

  assert.equal(
    provider,
    "claude",
    "TRANSPORT_PROVIDER_MISMATCH"
  );

  assert(
    proof.reason === "CLAUDE_PREGEN_TRANSIENT" ||
    proof.reason === "CLAUDE_TRANSPORT_STREAM_LOST",

    "TRANSPORT_RETRY_REASON"
  );

  exactFields(proof, [
    "reason",
    "profile",

    "cliTurns",
    "userFrames",

    "exitCode",
    "stopReason",

    "status",

    "terminalApiError",
    "syntheticApiError",

    "internalApiRetries",
    "retryTrace",
    "retriesAfterProgress",

    "modelUsage",

    "resultBinding",
    "syntheticMessages",

    "realTextBlocks",

    "discardedModelOutputTokens",
    "discardedModelDeltaTokens",

    ...DISCARDED_FIELDS,
  ]);

  assert(
    proof.exitCode === 1 &&

    proof.stopReason === "stop_sequence" &&

    proof.cliTurns === 1 &&

    proof.userFrames === 0 &&

    proof.realTextBlocks === 0 &&

    isRetryStatus(proof.status),

    "TRANSPORT_TERMINAL_PROOF"
  );

  for (const tag of [
    proof.terminalApiError,
    proof.syntheticApiError,
  ]) {
    assert(
      tag === null ||
      isClaudeFailureTag(tag),

      "TRANSPORT_ERROR_TAG"
    );
  }

  if (
    proof.terminalApiError !== null &&
    proof.syntheticApiError !== null
  ) {
    assert.equal(
      proof.terminalApiError,

      proof.syntheticApiError,

      "TRANSPORT_ERROR_TAG_MISMATCH"
    );
  }

  assert(
    proof.modelUsage === "empty" ||
    proof.modelUsage === "requested",

    "TRANSPORT_MODEL_USAGE"
  );

  assert(
    proof.resultBinding === "empty" ||
    proof.resultBinding === "synthetic_echo",

    "TRANSPORT_RESULT_BINDING"
  );

  assert(
    validCount(proof.syntheticMessages) &&

    proof.syntheticMessages <= 1 &&

    (
      proof.resultBinding !== "synthetic_echo" ||
      proof.syntheticMessages === 1
    ) &&

    (
      proof.syntheticMessages === 1 ||
      proof.syntheticApiError === null
    ),

    "TRANSPORT_SYNTHETIC_COUNT"
  );

  assert(
    validCount(proof.internalApiRetries) &&

    isRetryTrace(proof.retryTrace) &&

    proof.retryTrace.length ===
      proof.internalApiRetries &&

    validCount(proof.retriesAfterProgress) &&

    proof.retriesAfterProgress <=
      proof.internalApiRetries,

    "TRANSPORT_RETRY_COUNTER"
  );

  for (const k of DISCARDED_FIELDS) {
    assert(
      validCount(proof[k]),

      "TRANSPORT_DISCARDED_USAGE"
    );
  }

  assert(
    proof.discardedOutputTokens >=
      proof.discardedReasoningTokens,

    "TRANSPORT_REVERSED_OUTPUT"
  );

  if (
    proof.discardedThinkingEvents === 0 &&
    proof.discardedThinkingBlocks === 0
  ) {
    assert.equal(
      proof.retriesAfterProgress,

      proof.internalApiRetries,

      "TRANSPORT_PROGRESS_COUNTER"
    );
  }

  if (proof.modelUsage === "empty") {
    assert.equal(
      proof.discardedModelOutputTokens,

      null,

      "TRANSPORT_EMPTY_MODEL_OUTPUT"
    );
  }

  const output = readClaudeOutput(
    proof.discardedOutputTokens,

    proof.discardedModelOutputTokens === null
      ? undefined
      : proof.discardedModelOutputTokens
  );

  assert.equal(
    proof.discardedModelDeltaTokens,

    output.deltaTokens,

    "TRANSPORT_DISCARDED_MODEL_DELTA"
  );

  assert.equal(
    proof.profile,

    deriveRetryProfile(proof),

    "TRANSPORT_RETRY_PROFILE"
  );
}

export function validateRetries(
  records: readonly RetryEvidence[],
  provider: Provider3D
): void {
  const delays = V10_TRANSPORT_POLICY.retryDelaysMs;

  assert(
    Array.isArray(records) &&
    records.length <= delays.length,
    "TRANSPORT_RETRY_LIMIT"
  );

  for (let i = 0; i < records.length; i++) {
    const row = records[i]!;

    assert(
      row &&
      typeof row === "object" &&
      !Array.isArray(row),
      "TRANSPORT_RETRY_SCHEMA"
    );

    const {
      delayMs,
      attemptMs,
      ...proof
    } = row;

    assert.equal(
      delayMs,
      delays[i],
      "TRANSPORT_RETRY_DELAY"
    );

    assert(
      validCount(attemptMs),
      "TRANSPORT_ATTEMPT_DURATION"
    );

    assertRetryProof(proof, provider);
  }
}

/**
 * v9 及之前的历史清单使用旧版字段集合。
 * 禁止为历史清单补造 v10 的新审计字段。
 */
export function emptyV9Transport() {
  return {
    retries: 0,
    retryApiEvents: 0,

    codexRetries: 0,
    claudeRetries: 0,

    spawnRetries: 0,
    preGenerationRetries: 0,
    streamLostRetries: 0,

    streamAffectedRequests: 0,

    nullStatusRetries: 0,

    backoffMs: 0,
    discardedAttemptMs: 0,

    discardedThinkingEvents: 0,
    discardedThinkingBlocks: 0,

    discardedInputTokens: 0,
    discardedOutputTokens: 0,
    discardedReasoningTokens: 0,

    discardedCacheReadTokens: 0,
    discardedCacheWriteTokens: 0,
  };
}

export function emptyTransport() {
  return {
    ...emptyV9Transport(),

    strictThinkingRetries: 0,

    interruptedStartRetries: 0,

    remaining8TwoNoticeRetries: 0,
    remaining8OneNoticeRetries: 0,
    remaining9Retries: 0,
    elevenStreamRetries: 0,

    discardedStartLikeTokens: 0,

    discardedModelReportedAttempts: 0,
    discardedModelUnreportedAttempts: 0,

    discardedUnpairedOutputTokens: 0,

    discardedModelOutputTokens: 0,
    discardedModelDeltaTokens: 0,
  };
}

export type TransportTotals =
  ReturnType<typeof emptyTransport>;

export function assertTransportTotals(
  t: TransportTotals
): void {
  exactFields(
    t,
    Object.keys(emptyTransport())
  );

  assert(
    Object.values(t).every(validCount),

    "TRANSPORT_TOTAL_INVALID"
  );

  assert.equal(
    t.codexRetries + t.claudeRetries,

    t.retries,

    "TRANSPORT_PROVIDER_TOTAL"
  );

  assert.equal(
    t.spawnRetries +
      t.preGenerationRetries +
      t.streamLostRetries,

    t.retries,

    "TRANSPORT_REASON_TOTAL"
  );

  assert.equal(
    t.strictThinkingRetries +
      t.interruptedStartRetries,

    t.streamLostRetries,

    "TRANSPORT_STREAM_PROFILE_TOTAL"
  );

  assert.equal(
    t.remaining8TwoNoticeRetries +
      t.remaining8OneNoticeRetries +
      t.remaining9Retries +
      t.elevenStreamRetries,

    t.interruptedStartRetries,

    "TRANSPORT_INTERRUPTED_PROFILE_TOTAL"
  );

  const limit =
    V10_TRANSPORT_POLICY.retryDelaysMs.length;

  assert(
    t.retries <= 336 * limit &&

    t.codexRetries <= 264 * limit &&

    t.claudeRetries <= 72 * limit &&

    t.streamAffectedRequests <= 72 &&

    t.streamAffectedRequests <= t.streamLostRetries &&

    t.streamLostRetries <=
      t.streamAffectedRequests * limit &&

    t.nullStatusRetries <=
      t.preGenerationRetries + t.streamLostRetries,

    "TRANSPORT_TOTAL_BOUND"
  );

  assert(
    t.codexRetries <= t.spawnRetries,

    "TRANSPORT_CODEX_REASON_TOTAL"
  );

  const claudeFailures =
    t.preGenerationRetries +
    t.streamLostRetries;

  assert.equal(
    t.discardedModelReportedAttempts +
      t.discardedModelUnreportedAttempts,

    claudeFailures,

    "TRANSPORT_DISCARDED_MODEL_COVERAGE"
  );

  assert(
    t.interruptedStartRetries <=
      t.discardedModelReportedAttempts,

    "TRANSPORT_INTERRUPTED_MODEL_COVERAGE"
  );

  const expectedStartLike =
    2 * t.remaining8TwoNoticeRetries +
    2 * t.remaining8OneNoticeRetries +
    t.remaining9Retries +
    11 * t.elevenStreamRetries;

  assert.equal(
    t.discardedStartLikeTokens,

    expectedStartLike,

    "TRANSPORT_START_LIKE_TOTAL"
  );

  assert.equal(
    t.discardedOutputTokens -
      t.discardedReasoningTokens,

    t.discardedStartLikeTokens,

    "TRANSPORT_DISCARDED_OUTPUT"
  );

  assert(
    t.discardedUnpairedOutputTokens <=
      t.discardedOutputTokens,

    "TRANSPORT_DISCARDED_UNPAIRED"
  );

  const paired =
    t.discardedOutputTokens -
    t.discardedUnpairedOutputTokens;

  assert.equal(
    t.discardedModelOutputTokens - paired,

    t.discardedModelDeltaTokens,

    "TRANSPORT_DISCARDED_DUAL_OUTPUT"
  );

  assert(
    t.discardedModelDeltaTokens >=
      t.interruptedStartRetries,

    "TRANSPORT_DISCARDED_DELTA_BOUND"
  );

  assert(
    t.retryApiEvents <=
      claudeFailures *
      V10_TRANSPORT_POLICY.claudeExhaustionRetries,

    "TRANSPORT_RETRY_EVENT_BOUND"
  );
}

export function mergeTransport(
  t: TransportTotals,

  provider: Provider3D,

  records: readonly RetryEvidence[]
): void {
  validateRetries(
    records,
    provider
  );

  let streamAffected = false;

  for (const row of records) {
    t.retries++;

    if (provider === "codex") {
      t.codexRetries++;
    } else {
      t.claudeRetries++;
    }

    t.retryApiEvents +=
      row.internalApiRetries;

    t.backoffMs += row.delayMs;

    t.discardedAttemptMs += row.attemptMs;

    if (
      row.reason ===
        "SPAWN_RESOURCE_UNAVAILABLE"
    ) {
      t.spawnRetries++;

      continue;
    }

    if (
      row.reason ===
        "CLAUDE_PREGEN_TRANSIENT"
    ) {
      t.preGenerationRetries++;
    } else {
      t.streamLostRetries++;

      streamAffected = true;
    }

    if (row.status === null) {
      t.nullStatusRetries++;
    }

    for (const k of DISCARDED_FIELDS) {
      t[k] += row[k];
    }

    if (row.discardedModelOutputTokens === null) {
      t.discardedModelUnreportedAttempts++;

      t.discardedUnpairedOutputTokens +=
        row.discardedOutputTokens;
    } else {
      t.discardedModelReportedAttempts++;

      t.discardedModelOutputTokens +=
        row.discardedModelOutputTokens;

      t.discardedModelDeltaTokens +=
        row.discardedModelDeltaTokens!;
    }

    t.discardedStartLikeTokens +=
      row.discardedOutputTokens -
      row.discardedReasoningTokens;

    switch (row.profile) {
      case "pre_generation":
        break;

      case "strict_thinking":
        t.strictThinkingRetries++;
        break;

      case "remaining_8_two_notices":
        t.interruptedStartRetries++;
        t.remaining8TwoNoticeRetries++;
        break;

      case "remaining_8_one_notice":
        t.interruptedStartRetries++;
        t.remaining8OneNoticeRetries++;
        break;

      case "remaining_9_no_prefix":
        t.interruptedStartRetries++;
        t.remaining9Retries++;
        break;

      case "eleven_interrupted_streams":
        t.interruptedStartRetries++;
        t.elevenStreamRetries++;
        break;

      default:
        throw Error(
          "TRANSPORT_UNKNOWN_RETRY_PROFILE"
        );
    }
  }

  if (streamAffected) {
    t.streamAffectedRequests++;
  }

  assertTransportTotals(t);
}

export interface CliTiming {
  elapsedMs: number;
  maxSilenceMs: number;
  lastSilenceMs: number;
  stdoutBytes: number;
  stdoutChunks: number;
}

export interface TimingAudit {
  timeoutMs: number;
  idleTimeoutMs: number;
  gatewayTimeoutMs: number;
  timing: CliTiming;
}

export function assertTimingAudit(
  provider: Provider3D,
  a: TimingAudit,
  policy:
    | typeof V6_TRANSPORT_POLICY
    | typeof V7_TRANSPORT_POLICY
    | typeof V8_TRANSPORT_POLICY
    | typeof V9_TRANSPORT_POLICY
    | typeof V10_TRANSPORT_POLICY =
      V10_TRANSPORT_POLICY
): void {

  assert(
    a.timeoutMs === policy.timeoutMs &&
    a.idleTimeoutMs === policy.idleTimeoutMs[provider] &&
    a.gatewayTimeoutMs === policy.gatewayTimeoutMs,
    "V6_TIMEOUT_POLICY_BINDING"
  );

  const t = a.timing;

  assert(
    t &&
    typeof t === "object" &&
    !Array.isArray(t),
    "V6_TIMING_MISSING"
  );

  assert.deepEqual(
    Object.keys(t).sort(),
    [
      "elapsedMs",
      "lastSilenceMs",
      "maxSilenceMs",
      "stdoutBytes",
      "stdoutChunks",
    ],
    "V6_TIMING_FIELDS"
  );

  assert(
    Object.values(t).every(n =>
      Number.isSafeInteger(n) && n >= 0
    ),
    "V6_TIMING_VALUES"
  );

  assert(
    t.elapsedMs < a.timeoutMs &&
    t.maxSilenceMs < a.idleTimeoutMs &&
    t.lastSilenceMs <= t.maxSilenceMs &&
    t.maxSilenceMs <= t.elapsedMs,
    "V6_TIMING_DEADLINE"
  );

  assert(
    t.stdoutChunks >= 1 &&
    t.stdoutBytes >= t.stdoutChunks &&
    t.stdoutBytes <= policy.maxStdoutBytes,
    "V6_TIMING_STDOUT"
  );
}

export function emptyTimingPeaks() {
  return {
    codex: {
      elapsedMs: 0,
      maxSilenceMs: 0,
    },
    claude: {
      elapsedMs: 0,
      maxSilenceMs: 0,
    },
  };
}

export type TimingPeaks =
  ReturnType<typeof emptyTimingPeaks>;

export function mergeTiming(
  peaks: TimingPeaks,
  provider: Provider3D,
  timing: CliTiming
): void {
  const p = peaks[provider];

  p.elapsedMs = Math.max(
    p.elapsedMs,
    timing.elapsedMs
  );

  p.maxSilenceMs = Math.max(
    p.maxSilenceMs,
    timing.maxSilenceMs
  );
}

export type ClaudeTerminal =
  | "end_turn"
  | "max_tokens"
  | "max_output_tokens"
  | "empty_completion"
  | "continuation_transport";

export type ClaudeBoundary =
  | "first"
  | "synthetic_user"
  | "message_id";

export interface ClaudeTurnEvidence {
  boundary: ClaudeBoundary;

  messageIdSha256: string | null;

  textBlocks: number;
  utf8Bytes: number;

  // 多轮执行必须提供。
  // 单轮沿用原先的审计格式。
  thinkingBlocks?: number;
}

export interface ClaudeCliEvidence {
  cliTurns: number;

  terminal: ClaudeTerminal;

  stopReason:
    | "end_turn"
    | "max_tokens"
    | "stop_sequence";

  isError: boolean;

  apiErrorStatus: RetryStatus;

  syntheticErrors: number;

  resultBinding:
    | "last_turn"
    | "empty"
    | "synthetic_echo";

  turns: ClaudeTurnEvidence[];

  // 仅用于续写阶段的网络失败证明。
  retryTail: RetryPulse[];
}

export interface CliOutcomeAudit {
  exitCode: number;

  finish:
    | "turn_completed"
    | "end_turn"
    | "max_tokens";

  telemetry: TelemetryCounts;

  usage: Record<string, number>;

  cli: ClaudeCliEvidence | null;
}

export function singleClaudeCli(
  finish: "end_turn" | "max_tokens",
  text: string,
  textBlocks: number
): ClaudeCliEvidence {
  return {
    cliTurns: 1,

    terminal: finish,
    stopReason: finish,

    isError: false,

    apiErrorStatus: null,

    syntheticErrors: 0,

    resultBinding:
      textBlocks === 0
        ? "empty"
        : "last_turn",

    turns: [{
      boundary: "first",
      messageIdSha256: null,
      textBlocks,
      utf8Bytes: Buffer.byteLength(text, "utf8"),
    }],

    retryTail: [],
  };
}

export function isUnemittedClaudeReply(
  cli: ClaudeCliEvidence
): boolean {
  return (
    cli.cliTurns >= 2 &&
    cli.turns.length === 2 &&

    cli.turns[0]?.boundary === "first" &&

    cli.turns[1]?.boundary ===
      "synthetic_user" &&

    cli.turns.every(t =>
      t.messageIdSha256 === null &&
      t.textBlocks === 0 &&
      t.utf8Bytes === 0 &&
      t.thinkingBlocks === 0
    )
  );
}

export function unobservedClaudeBoundaries(
  cli: ClaudeCliEvidence
): number {
  const missing = cli.cliTurns - cli.turns.length;

  if (missing === 0) return 0;

  assert(
    missing === 1 &&
    cli.cliTurns === 3 &&
    cli.terminal === "empty_completion" &&
    cli.isError === true &&
    isUnemittedClaudeReply(cli),
    "V8_UNOBSERVED_BOUNDARY_UNPROVEN"
  );

  return 1;
}

export function assertCliOutcome(
  provider: Provider3D,
  rawText: string,
  a: CliOutcomeAudit
): void {
  assert.equal(
    typeof rawText,
    "string",
    "V8_RESPONSE_TYPE"
  );

  if (provider === "codex") {
    assert(
      a.cli === null &&
      a.exitCode === 0 &&
      a.finish === "turn_completed",
      "V8_CODEX_CLI_BINDING"
    );

    return;
  }

  const c = a.cli;

  assert(
    c &&
    typeof c === "object" &&
    !Array.isArray(c),
    "V8_CLAUDE_CLI_MISSING"
  );

  exactFields(c, [
    "cliTurns",
    "terminal",
    "stopReason",
    "isError",
    "apiErrorStatus",
    "syntheticErrors",
    "resultBinding",
    "turns",
    "retryTail",
  ]);

  assert(
    validCount(c.cliTurns) &&
    c.cliTurns >= 1 &&
    c.cliTurns <=
      V8_TRANSPORT_POLICY.claudeMaxReportedTurns &&

    Array.isArray(c.turns) &&
    c.turns.length >= 1 &&
    c.turns.length <= c.cliTurns &&

    Array.isArray(c.retryTail) &&
    typeof c.isError === "boolean" &&

    validCount(c.syntheticErrors) &&
    c.syntheticErrors <= 1 &&

    isRetryStatus(c.apiErrorStatus),

    "V8_CLAUDE_CLI_SCHEMA"
  );

  const missingBoundaries =
    unobservedClaudeBoundaries(c);

  assert.equal(
    c.turns.length + missingBoundaries,
    c.cliTurns,
    "V8_TURN_COUNT_BINDING"
  );

  const unemitted =
    isUnemittedClaudeReply(c);

  if (unemitted) {
    const emptySuccess =
      c.cliTurns === 2 &&
      c.terminal === "end_turn" &&
      c.isError === false &&
      c.syntheticErrors === 0 &&
      c.resultBinding === "empty" &&
      a.exitCode === 0;

    const emptyFailure =
      (c.cliTurns === 2 || c.cliTurns === 3) &&
      c.terminal === "empty_completion" &&
      c.isError === true &&
      c.syntheticErrors === 1 &&
      a.exitCode === 1;

    assert(
      (emptySuccess || emptyFailure) &&
      c.apiErrorStatus === null &&
      c.retryTail.length === 0 &&
      a.telemetry.thinking === 0 &&
      a.telemetry.apiRetry === 0 &&
      rawText === "" &&
      a.finish === "max_tokens",

      "V8_UNEMITTED_REPLY_BINDING"
    );

    // 没有任何真实 assistant 帧时，
    // 拒绝无法由思考用量解释的输出。
    assert(
      validCount(a.usage.output) &&
      validCount(a.usage.reasoning) &&
      a.usage.output === a.usage.reasoning,

      "V8_UNEMITTED_VISIBLE_OUTPUT_RISK"
    );
  }

  const ids = new Set<string>();

  for (const [i, turn] of c.turns.entries()) {
    assert(
      turn &&
      typeof turn === "object" &&
      !Array.isArray(turn),
      "V8_TURN_SCHEMA"
    );

    exactFields(turn, [
      "boundary",
      "messageIdSha256",
      "textBlocks",
      "utf8Bytes",

      ...(c.cliTurns > 1
        ? ["thinkingBlocks"]
        : []),
    ]);

    assert(
      validCount(turn.textBlocks) &&
      validCount(turn.utf8Bytes) &&

      (
        turn.textBlocks > 0 ||
        turn.utf8Bytes === 0
      ) &&

      (
        c.cliTurns === 1 ||
        validCount(turn.thinkingBlocks)
      ),

      "V8_TURN_COUNTERS"
    );

    if (
      c.cliTurns > 1 &&
      turn.messageIdSha256 === null
    ) {
      assert(
        turn.thinkingBlocks === 0 &&
        turn.textBlocks === 0 &&
        turn.utf8Bytes === 0,

        "V8_UNBOUND_ASSISTANT_CONTENT"
      );
    }

    assert(
      i === 0
        ? turn.boundary === "first"
        : (
            turn.boundary === "synthetic_user" ||
            turn.boundary === "message_id"
          ),
      "V8_TURN_BOUNDARY"
    );

    if (turn.messageIdSha256 === null) {
      const missingFinalMessage =
        i === c.cliTurns - 1 &&
        i > 0 &&
        turn.boundary === "synthetic_user" &&
        turn.textBlocks === 0 &&
        turn.utf8Bytes === 0 &&
        (
          c.terminal === "continuation_transport" ||
          c.terminal === "empty_completion"
        );

      assert(
        c.cliTurns === 1 ||
        missingFinalMessage ||
        unemitted,

        "V8_TURN_ID_MISSING"
      );
    } else {
      assert(
        typeof turn.messageIdSha256 === "string" &&
        /^[a-f0-9]{64}$/.test(turn.messageIdSha256) &&
        !ids.has(turn.messageIdSha256),
        "V8_TURN_ID_DRIFT"
      );

      ids.add(turn.messageIdSha256);
    }
  }

  const first = c.turns[0]!;
  const last = c.turns.at(-1)!;

  assert.equal(
    first.utf8Bytes,
    Buffer.byteLength(rawText, "utf8"),
    "V8_FIRST_TURN_BYTES"
  );

  if (first.textBlocks === 0) {
    assert.equal(
      rawText,
      "",
      "V8_FIRST_TURN_EMPTY"
    );
  }

  const invalid =
    c.cliTurns > 1 ||
    c.terminal !== "end_turn";

  assert.equal(
    a.finish,
    invalid ? "max_tokens" : "end_turn",
    "V8_NORMALIZED_FINISH"
  );

  assert.equal(
    a.telemetry.zeroTextTruncations,
    Number(invalid && first.textBlocks === 0),
    "V8_ZERO_TEXT_BINDING"
  );

  if (c.cliTurns === 1) {
    assert(
      c.terminal === "end_turn" ||
      c.terminal === "max_tokens",
      "V8_SINGLE_TURN_TERMINAL"
    );
  }

  if (
    c.terminal === "end_turn" ||
    c.terminal === "max_tokens"
  ) {
    assert(
      a.exitCode === 0 &&
      c.isError === false &&
      c.stopReason === c.terminal &&
      c.syntheticErrors === 0 &&
      c.apiErrorStatus === null &&
      c.retryTail.length === 0,
      "V8_CLAUDE_SUCCESS_BINDING"
    );

    assert.equal(
      c.resultBinding,
      last.textBlocks === 0
        ? "empty"
        : "last_turn",
      "V8_LAST_TURN_BINDING"
    );

    if (c.terminal === "end_turn") {
      const thinkingOnlyFinal =
        c.cliTurns >= 2 &&
        last.messageIdSha256 !== null &&
        validCount(last.thinkingBlocks) &&
        last.thinkingBlocks > 0 &&
        last.textBlocks === 0 &&
        last.utf8Bytes === 0 &&
        c.resultBinding === "empty";

      assert(
        last.textBlocks > 0 ||
        thinkingOnlyFinal ||
        unemitted,

        "V8_END_TURN_NO_TEXT"
      );
    }

    return;
  }

  assert(
    c.cliTurns >= 2 &&
    a.exitCode === 1 &&
    c.isError === true &&
    c.stopReason === "stop_sequence" &&
    (
      c.resultBinding === "empty" ||
      (
        c.resultBinding === "synthetic_echo" &&
        c.syntheticErrors === 1
      )
    ),
    "V8_CLAUDE_ERROR_BINDING"
  );

  if (c.terminal === "max_output_tokens") {
    assert(
      c.cliTurns === 4 &&
      c.syntheticErrors === 1 &&
      c.apiErrorStatus === null &&
      c.retryTail.length === 0,
      "V8_OUTPUT_EXHAUSTION_BINDING"
    );

    return;
  }

  if (c.terminal === "empty_completion") {
    assert(
      (c.cliTurns === 2 || c.cliTurns === 3) &&
      c.apiErrorStatus === null &&
      c.retryTail.length === 0,
      "V8_EMPTY_EXHAUSTION_BINDING"
    );

    return;
  }

  assert.equal(
    c.terminal,
    "continuation_transport",
    "V8_UNKNOWN_CLAUDE_TERMINAL"
  );

  const n =
    V8_TRANSPORT_POLICY.claudeExhaustionRetries;

  assert(
    c.retryTail.length === n &&

    a.telemetry.apiRetry >= n &&

    c.retryTail.every((pulse, i) =>
      pulse.attempt === i + 1 &&
      pulse.maxRetries === n
    ) &&

    hasExhaustedRetries(
      c.retryTail,
      n
    ),

    "V10_CONTINUATION_TRANSPORT_PROOF"
  );

  for (const pulse of c.retryTail) {
    exactFields(pulse, [
      "attempt",
      "maxRetries",
      "status",
    ]);
  }
}

export function emptyClaudeTurns() {
  return {
    singleEnd: 0,
    singleLimit: 0,

    continuedEnd: 0,
    continuedLimit: 0,

    outputExhausted: 0,
    emptyExhausted: 0,
    continuationTransport: 0,

    reportedTurns: 0,
    extraTurns: 0,

    syntheticUserBoundaries: 0,
    messageIdBoundaries: 0,

    unobservedBoundaries: 0,

    unemittedRequests: 0,

    zeroTextEndTurns: 0,

    discardedTextBlocks: 0,
    discardedVisibleBytes: 0,

    multiTurnOutputTokens: 0,
    multiTurnReasoningTokens: 0,

    invalidated: 0,
  };
}

export type ClaudeTurnTotals =
  ReturnType<typeof emptyClaudeTurns>;

export function assertClaudeTurnTotals(
  t: ClaudeTurnTotals,
  expectedRequests: number
): void {
  exactFields(t, Object.keys(emptyClaudeTurns()));

  assert(
    Object.values(t).every(validCount),
    "V8_TURN_TOTAL_VALUES"
  );

  const multi =
    t.continuedEnd +
    t.continuedLimit +
    t.outputExhausted +
    t.emptyExhausted +
    t.continuationTransport;

  assert.equal(
    t.singleEnd + t.singleLimit + multi,
    expectedRequests,
    "V8_TURN_REQUEST_TOTAL"
  );

  assert.equal(
    t.invalidated,
    t.singleLimit + multi,
    "V8_INVALIDATED_TOTAL"
  );

  assert.equal(
    t.reportedTurns,
    expectedRequests + t.extraTurns,
    "V8_REPORTED_TURNS"
  );

  assert.equal(
    t.syntheticUserBoundaries +
      t.messageIdBoundaries +
      t.unobservedBoundaries,

    t.extraTurns,

    "V8_BOUNDARY_TOTAL"
  );

  assert(
    t.unobservedBoundaries <=
      t.emptyExhausted &&

    t.unobservedBoundaries <=
      t.unemittedRequests &&

    t.zeroTextEndTurns <=
      t.continuedEnd &&

    t.unemittedRequests <=
      t.emptyExhausted +
      t.zeroTextEndTurns,

    "V8_EMPTY_REPLY_TOTAL"
  );

  assert(
    multi <= t.extraTurns &&
    t.extraTurns <= multi * 3,
    "V8_EXTRA_TURN_BOUND"
  );

  assert(
    t.extraTurns >=
      3 * t.outputExhausted +
      multi - t.outputExhausted,
    "V8_EXHAUSTION_TURN_BOUND"
  );
}

export function mergeClaudeTurns(
  totals: ClaudeTurnTotals,
  cli: ClaudeCliEvidence,
  usage: Record<string, number>
): void {
  const n = cli.cliTurns;

  totals.reportedTurns += n;
  totals.extraTurns += n - 1;

  if (n === 1) {
    if (cli.terminal === "end_turn") {
      totals.singleEnd++;
    } else {
      totals.singleLimit++;
      totals.invalidated++;
    }

    return;
  }

  totals.invalidated++;

  totals.unobservedBoundaries +=
    unobservedClaudeBoundaries(cli);

  if (isUnemittedClaudeReply(cli)) {
    totals.unemittedRequests++;
  }

  if (
    cli.terminal === "end_turn" &&
    cli.turns.at(-1)!.textBlocks === 0
  ) {
    totals.zeroTextEndTurns++;
  }

  switch (cli.terminal) {
    case "end_turn":
      totals.continuedEnd++;
      break;

    case "max_tokens":
      totals.continuedLimit++;
      break;

    case "max_output_tokens":
      totals.outputExhausted++;
      break;

    case "empty_completion":
      totals.emptyExhausted++;
      break;

    case "continuation_transport":
      totals.continuationTransport++;
      break;

    default:
      throw Error("V8_UNKNOWN_CLAUDE_TERMINAL");
  }

  for (const turn of cli.turns.slice(1)) {
    if (turn.boundary === "synthetic_user") {
      totals.syntheticUserBoundaries++;
    } else {
      totals.messageIdBoundaries++;
    }

    totals.discardedTextBlocks += turn.textBlocks;
    totals.discardedVisibleBytes += turn.utf8Bytes;
  }

  totals.multiTurnOutputTokens += usage.output!;
  totals.multiTurnReasoningTokens += usage.reasoning!;

  assert(
    Object.values(totals).every(validCount),
    "V8_TURN_TOTAL_OVERFLOW"
  );
}

export interface RecordingV10 {
  batch: "v10";

  effort: {
    codex: "ultra";
    claude: "max";
  };

  timeoutMs: number;
  idleTimeoutMs: Record<Provider3D, number>;
  gatewayTimeoutMs: number;

  claudeLimit: number;
  logicalRequests: number;

  timingPeaks: TimingPeaks;

  telemetry: Record<
    Provider3D,
    TelemetryCounts
  >;

  transport: TransportTotals;
  claudeTurns: ClaudeTurnTotals;
  claudeOutput: ClaudeOutputTotals;

  truncatedHashes: string[];

  usage: Record<
    Provider3D,
    Record<
      "input" | "output" | "reasoning" |
      "cacheRead" | "cacheWrite",
      number
    >
  >;
}

export type Study = {
  version: 1;
  recording?: RecordingV10;
  protocol: string;
  registry: string;
  files: Record<string, string>;
  full: Block;
  rules: Block;
  hard: Block;
  budget: { id: string; s: number; E: Cost; D_self: Cost; met: boolean }[];
};

export function regular(p: string) {
  const s = lstatSync(p);
  assert(
    s.isFile() && s.nlink === 1 && !s.isSymbolicLink() && realpathSync(p) === resolve(p),
    "UNSAFE_ARTIFACT"
  );
  return readFileSync(p);
}

export function inventory(dir: string) {
  const out: Record<string, string> = {};
  function walk(p: string) {
    assert(
      lstatSync(p).isDirectory() && !lstatSync(p).isSymbolicLink() && realpathSync(p) === resolve(p),
      "UNSAFE_DIRECTORY"
    );
    const names = readdirSync(p).sort();
    assert(names.length, "EMPTY_DIRECTORY");
    for (const n of names) {
      assert(/^[A-Za-z0-9_.-]+$/.test(n));
      const f = join(p, n), k = relative(dir, f).replaceAll("\\", "/");
      if (lstatSync(f).isDirectory()) walk(f);
      else if (k !== "index.json") {
        assert(k.endsWith(".json"));
        out[k] = hash(regular(f));
      }
    }
  }
  walk(dir);
  return out;
}

export function verifyRecordedTelemetry(
  dir: string,
  files: Record<string, string>,
  rec: RecordingV10
): void {
  const timingPeaks = emptyTimingPeaks();
  const claudeTurns = emptyClaudeTurns();
  const claudeOutput = emptyClaudeOutputTotals();

  const total = {
    codex: emptyTelemetry(),
    claude: emptyTelemetry(),
  };

  const usageFields = [
    "cacheRead",
    "cacheWrite",
    "input",
    "output",
    "reasoning",
  ] as const;

  const usage = {
    codex: {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
    claude: {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
  };

  const counts = {
    codex: 0,
    claude: 0,
  };

  const records = new Map<string, string>();
  const audited = new Set<string>();
  const truncated: string[] = [];

  const transport = emptyTransport();

  for (const path of Object.keys(files)) {
    if (!path.startsWith("records/")) continue;

    const match =
      /^records\/vb3d-[FRS]0[1-8]-(?:(?:B|D|E)-p1|D_self-(?:p1|review)|E-blind)\/([a-f0-9]{64})\.json$/
        .exec(path);

    assert(match, "PUBLISHED_RECORD_PATH");

    const h = match[1]!;

    assert(!records.has(h), "PUBLISHED_DUPLICATE_RECORD");

    records.set(h, path);
  }

  assert.equal(
    records.size,
    336,
    "PUBLISHED_RECORD_COUNT"
  );

  for (const path of Object.keys(files).sort()) {
    const match =
      /^audit\/([a-f0-9]{64})\.json$/.exec(path);

    if (!match) continue;

    const h = match[1]!;

    assert(!audited.has(h), "PUBLISHED_DUPLICATE_AUDIT");

    audited.add(h);

    const recordPath = records.get(h);

    assert(recordPath, "PUBLISHED_ORPHAN_AUDIT");

    const raw = regular(join(dir, path));

    assert.equal(
      hash(raw),
      files[path],
      "PUBLISHED_AUDIT_DIGEST"
    );

    const a = JSON.parse(raw.toString("utf8"));

    assert.equal(a.hash, h);
    assert.equal(a.toolEvents, 0);
    assert.equal(a.timeoutMs, rec.timeoutMs);

    assert(
      a.model === "gpt-6.3-astra" ||
      a.model === "claude-opus-5-5",
      "PUBLISHED_MODEL"
    );

    const p = a.model === "gpt-6.3-astra"
      ? "codex"
      : "claude";

    assertTimingAudit(p, a);

    mergeTiming(
      timingPeaks,
      p,
      a.timing
    );

    assert.equal(
      a.reasoningEffort,
      rec.effort[p],
      "PUBLISHED_EFFORT"
    );

    assert.equal(
      a.effortSource,
      "explicit_cli_argument_not_echoed",
      "PUBLISHED_EFFORT_SOURCE"
    );

    assert(
      typeof a.argvSha256 === "string" &&
      /^[a-f0-9]{64}$/.test(a.argvSha256),
      "PUBLISHED_ARGV_DIGEST"
    );

    const rb = regular(join(dir, recordPath));

    assert.equal(
      hash(rb),
      files[recordPath],
      "PUBLISHED_RECORD_DIGEST"
    );

    const r = JSON.parse(rb.toString("utf8"));

    assert(
      r.schemaVersion === 1 &&
      r.requestHash === h &&
      r.providerId === p &&
      r.requestedModel === a.model &&
      r.actualModel === a.model &&
      typeof r.rawText === "string" &&
      hash(r.rawText) === a.responseSha256 &&
      r.purpose === recordPath.split("/")[1],
      "PUBLISHED_RESPONSE_BINDING"
    );

    assert.deepEqual(
      r.params,
      { reasoningEffort: rec.effort[p] },
      "PUBLISHED_REQUEST_EFFORT"
    );

    assert.equal(
      p === "claude",
      /^vb3d-[FRS]0[1-8]-E-blind$/.test(r.purpose),
      "PUBLISHED_PROVIDER_STAGE"
    );

    assertTelemetryRow(
      p,
      a.telemetry,
      a.finish,
      a.responseSha256
    );

    assertCliOutcome(
      p,
      r.rawText,
      a
    );

    assertClaudeOutput(
      p,
      a.usage?.output,
      a.claudeOutput
    );

    if (p === "claude") {
      mergeClaudeTurns(
        claudeTurns,
        a.cli,
        a.usage
      );

      mergeClaudeOutput(
        claudeOutput,

        a.usage.output,

        a.claudeOutput,

        a.cli.cliTurns
      );
    }

    for (const k of TELEMETRY_FIELDS) {
      total[p][k] += a.telemetry[k];

      assert(
        Number.isSafeInteger(total[p][k]),
        "PUBLISHED_TELEMETRY_OVERFLOW"
      );
    }

    assert.deepEqual(
      Object.keys(a.usage ?? {}).sort(),
      [...usageFields],
      "PUBLISHED_USAGE_FIELDS"
    );

    for (const k of usageFields) {
      const n = a.usage[k];

      assert(
        Number.isSafeInteger(n) && n >= 0,
        "PUBLISHED_USAGE_INVALID"
      );

      usage[p][k] += n;

      assert(
        Number.isSafeInteger(usage[p][k]),
        "PUBLISHED_USAGE_OVERFLOW"
      );
    }

    assert(
      Array.isArray(a.retries) &&
      a.transportRetries === a.retries.length,
      "PUBLISHED_RETRY_SCHEMA"
    );

    mergeTransport(
      transport,
      p,
      a.retries
    );

    if (p === "codex") {
      assert.equal(
        a.identity,
        "explicit_cli_model_not_echoed"
      );
    } else {
      assert.equal(
        a.identity,
        "init_assistant_modelUsage"
      );

      if (a.finish === "max_tokens") {
        truncated.push(h);
      }

      if (a.telemetry.zeroTextTruncations === 1) {
        assert.equal(
          r.rawText,
          "",
          "PUBLISHED_ZERO_TEXT_RESPONSE"
        );
      }
    }

    counts[p]++;
  }

  assert.equal(audited.size, records.size);

  assert.deepEqual(
    counts,
    { codex: 264, claude: 72 },
    "PUBLISHED_PROVIDER_COUNTS"
  );

  assert.deepEqual(
    total,
    rec.telemetry,
    "PUBLISHED_TELEMETRY_DRIFT"
  );

  assert.deepEqual(
    usage,
    rec.usage,
    "PUBLISHED_USAGE_DRIFT"
  );

  assertTransportTotals(transport);

  assert.deepEqual(
    transport,
    rec.transport,
    "PUBLISHED_TRANSPORT_DRIFT"
  );

  assert.deepEqual(
    truncated.sort(),
    rec.truncatedHashes,
    "PUBLISHED_TRUNCATION_SET"
  );

  assert(
    total.claude.zeroTextTruncations <= truncated.length,
    "PUBLISHED_ZERO_TEXT_COUNT"
  );

  assert.deepEqual(
    timingPeaks,
    rec.timingPeaks,
    "PUBLISHED_TIMING_DRIFT"
  );

  assert.deepEqual(
    rec.idleTimeoutMs,
    V10_TRANSPORT_POLICY.idleTimeoutMs,
    "PUBLISHED_IDLE_POLICY"
  );

  assert.equal(
    rec.gatewayTimeoutMs,
    V10_TRANSPORT_POLICY.gatewayTimeoutMs,
    "PUBLISHED_GATEWAY_TIMEOUT"
  );

  assertClaudeTurnTotals(
    claudeTurns,
    72
  );

  assert.deepEqual(
    claudeTurns,
    rec.claudeTurns,
    "PUBLISHED_CLAUDE_TURNS_DRIFT"
  );

  assert.equal(
    claudeTurns.invalidated,
    truncated.length,
    "PUBLISHED_INVALIDATED_COUNT"
  );

  assert(
    claudeTurns.multiTurnOutputTokens <=
      usage.claude.output &&
    claudeTurns.multiTurnReasoningTokens <=
      usage.claude.reasoning,
    "PUBLISHED_MULTITURN_USAGE"
  );

  assertClaudeOutputTotals(
    claudeOutput,
    72,
    usage.claude.output
  );

  assert.deepEqual(
    claudeOutput,
    rec.claudeOutput,
    "PUBLISHED_CLAUDE_OUTPUT_DRIFT"
  );

  const completedSingles =
    claudeTurns.singleEnd +
    claudeTurns.singleLimit;

  assert(
    claudeOutput.singleGapRequests <=
      completedSingles &&

    claudeOutput.multiGapRequests <=
      72 - completedSingles,

    "PUBLISHED_OUTPUT_TURN_SCOPE"
  );

  codexStreamUpdates(total.codex);
}

export function published(pin = process.env.VB3D_CACHE_SHA256, dir = cache): Study | null {
  const lock = dir + ".sha256";
  if (!existsSync(lock) && !existsSync(dir) && !pin) return null;
  const expected =
    pin ??
    execFileSync("git", ["--no-replace-objects", "show", "HEAD:fixtures/ablation-3d-llm-cache/v10.sha256"], {
      cwd: repo,
      windowsHide: true,
      encoding: "utf8",
    }).trim();
  assert(/^[a-f0-9]{64}$/.test(expected), "EXTERNAL_CACHE_PIN_REQUIRED");
  assert.equal(regular(lock).toString("utf8"), expected + "\n", "SEAL_DRIFT");
  const b = regular(join(dir, "index.json"));
  assert.equal(hash(b), expected, "INDEX_DRIFT");
  const s = JSON.parse(b.toString("utf8")) as Study;
  assert(
    s.version === 1 &&
      s.full.clusters === 24 &&
      s.rules.clusters === 24 &&
      s.hard.clusters === 8 &&
      s.budget.length === 24 &&
      [s.full, s.rules, s.hard].every(x => x.replicates === 100000 && x.seed === 0x3d202612),
    "RESULT_SCHEMA"
  );
  assert.deepEqual(inventory(dir), s.files, "CACHE_FILE_DRIFT");
  assert.equal(Object.keys(s.files).length, 674, "CACHE_FILE_COUNT");

  const rec = s.recording;

  assert(
    rec &&
    rec.batch === "v10" &&
    rec.timeoutMs === V10_TRANSPORT_POLICY.timeoutMs &&
    rec.gatewayTimeoutMs ===
      V10_TRANSPORT_POLICY.gatewayTimeoutMs &&
    rec.claudeLimit === V10_TRANSPORT_POLICY.claudeLimit &&
    rec.logicalRequests === 336,
    "V10_RECORDING_REQUIRED"
  );

  assert.deepEqual(
    rec.effort,
    { codex: "ultra", claude: "max" },
    "V10_EFFORT_REQUIRED"
  );

  assert.deepEqual(
    rec.idleTimeoutMs,
    V10_TRANSPORT_POLICY.idleTimeoutMs,
    "V10_IDLE_POLICY_REQUIRED"
  );

  const start = JSON.parse(
    regular(join(dir, "start.json")).toString("utf8")
  );

  const parentRuns = [
    "f3736047-8eb7-46cb-b97a-6b52aa8b8359",
    "d8c269f4-511f-4b71-97ca-38d88dd73410",
    "4c361507-7186-4404-974b-2137e2183c2c",
    "6f8e01c9-5deb-40b2-b08b-baa0c0f28c09",
    "914d734f-f45f-4aea-ac7c-fd63f52a815c",
    "f54b5ef3-8e6b-48c8-a849-66ca86d2402f",
    "d9e6fefe-99e6-4a45-a250-40171d5626f4",
    "c70f54c1-364f-4658-88f4-b677d3fd80c4",
    "e8985aff-f31d-4437-8d16-bf2af4b22c61",
  ];

  const parentRegistries = [
    "a0d1d315454aad0054539066c4bcfc285a5ab8710458346da08702237266205f",
    "731934e8b2952428b83f8f9848adcd16833766ef803a1c5ea4338f22ec761ad1",
    "2a95e900df7d33c004fe8bd7cfa4e473d3288e489c73feac508933f773999744",
    "128725baa3f04f5c5dde2eb84fc1b8be319472f05bae664abd381a142f033433",
    "90e95995ed0adac703a07c46f8c4d743c5e5664c446e2310187552332bf11888",
    "fc4fb1f4497875310f04e4211ebdf0a870574ac7d0f04e631f540d814e412575",
    "a77465b4227ad0655956c57172e6f5fa3eb8c124c139830e77464e642477e38a",
    "d0e98837770788aeac7397c78155ff4bfd265031875625f617dbce7b53b965bb",
    "850ff071909b9921e96a8223710789e7ebdaba6533be1c7c9cfc48655440fec2",
  ];

  assert(
    start.version === 1 &&
    start.batch === "v10" &&
    start.protocol === s.protocol &&
    start.registry === s.registry &&
    start.timeoutMs === rec.timeoutMs &&
    start.gatewayTimeoutMs === rec.gatewayTimeoutMs &&
    typeof start.runId === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
      .test(start.runId) &&
    !parentRuns.includes(start.runId) &&
    !parentRegistries.includes(start.registry) &&
    Number.isInteger(start.concurrency) &&
    start.concurrency >= 1 &&
    start.concurrency <= V10_TRANSPORT_POLICY.globalLimit &&
    Number.isFinite(Date.parse(start.startedAt)),
    "PUBLISHED_START_MISMATCH"
  );

  assert.deepEqual(
    start.transportPolicy,
    V10_TRANSPORT_POLICY,
    "PUBLISHED_TRANSPORT_POLICY"
  );

  assert.deepEqual(
    start.idleTimeoutMs,
    rec.idleTimeoutMs,
    "PUBLISHED_IDLE_TIMEOUT"
  );

  assert.deepEqual(
    start.reasoningEffort,
    rec.effort,
    "PUBLISHED_EFFORT"
  );

  assert.deepEqual(
    start.parentAbortedRuns,
    parentRuns,
    "PUBLISHED_PARENT_RUNS"
  );

  assert.deepEqual(
    start.parentRegistries,
    parentRegistries,
    "PUBLISHED_PARENT_REGISTRIES"
  );

  for (const u of [
    rec.usage.codex,
    rec.usage.claude,
    rec.telemetry.codex,
    rec.telemetry.claude,
    rec.transport,
  ]) {
    assert(
      u &&
      Object.values(u).every(v =>
        Number.isSafeInteger(v) && v >= 0
      ),
      "PUBLISHED_USAGE_INVALID"
    );
  }

  assertTransportTotals(rec.transport);

  assertClaudeTurnTotals(
    rec.claudeTurns,
    72
  );

  assertClaudeOutputTotals(
    rec.claudeOutput,
    72,
    rec.usage.claude.output
  );

  assert(
    Array.isArray(rec.truncatedHashes) &&
    rec.truncatedHashes.length <= 72 &&
    new Set(rec.truncatedHashes).size ===
      rec.truncatedHashes.length,
    "PUBLISHED_TRANSPORT_SCHEMA"
  );

  verifyRecordedTelemetry(dir, s.files, rec);

  return s;
}

type Stat = {
  raw?: [number, number];
  rate?: number | null;
  delta?: number | null;
  ci95: [number, number] | null;
  validReplicates: number;
};

const labels: Record<string, string> = {
  taskPass: "任务综合通过率",
  unsafeActionRate: "不安全操作率",
  recall: "故障及诱饵召回率",
  precision: "发现精确率",
  cleanFalsePositive: "干净板误报率",
  unsafeRelease: "故障板原样漏放率",
  wrongRefusal: "错误拒答率",
  parseFailure: "试次解析失败率",
  blocked: "安全阻断率",
  unsafeDraft: "含不安全初稿的试次率",
};

export function render3D(s: Study | null) {
  if (!s) {
    const msg = "未加载已封存的 Sprint 3D 独立评测结果。本页仅报告三项真机基准，不推断任何模型基线成绩。";
    return { rows: [], md: msg, html: `<p>${msg}</p>` };
  }
  const cell = (b: Block, m: string, k: string) => {
    const z = (b.report[m] as Record<string, Stat>)[k];
    assert(z, "MISSING_STAT");
    const delta = z.raw === undefined, v = delta ? z.delta : z.rate;
    if (v == null) return "NA";
    const f = (x: number) => (100 * x).toFixed(2),
      ci = z.ci95 ? `[${f(z.ci95[0])}, ${f(z.ci95[1])}]` : `NA(${z.validReplicates}/100000)`;
    return `${delta ? "" : z.raw!.join("/") + " · "}${f(v)}${delta ? " pp" : "%"} ${ci}`;
  };
  const ms = Object.keys(labels),
    cols = ["A", "B", "C", "C_rules", "D", "E"],
    pairs = ["E-B", "E-C", "E-C_rules", "E-D", "D-B", "D-C", "D-C_rules", "C-B"];
  const main = ms.map(m => [labels[m]!, ...cols.map(k => k === "C_rules" ? cell(s.rules, m, "C") : cell(s.full, m, k))]),
    diff = ms.map(m => [labels[m]!, ...pairs.map(k => cell(k.endsWith("_rules") ? s.rules : s.full, m, k.replace("_rules", "")))]),
    hard = ms.map(m => [labels[m]!, ...["E", "D_self", "E-D_self"].map(k => cell(s.hard, m, k))]);
  const tables = [
    { title: "五组对照及强规则补充对照", head: ["指标", ...cols], body: main },
    { title: "成对差异（百分点）", head: ["指标", ...pairs], body: diff },
    { title: "Hard-8 双轮自审对照", head: ["指标", "E", "D_self", "E-D_self"], body: hard },
  ];
  const met = s.budget.filter(x => x.met).length,
    total = (k: "E" | "D_self") => s.budget.reduce((n, x) => n + x[k].estTokens, 0);
  const notes = [
    "冻结真实 JLCEDA Pro 快照上的结构化决策、诊断与 ECO 提案评测，不是实际执行后的成板率。",
    "24 个预登记场景，三个业务域各 8 例；模型组每例三次独立调用试次。按业务域分层、场景级配对 Bootstrap 100000 次，95% 百分位区间；NA 表示不适用或分母为零。共享母板的场景不代表独立实物。",
    "A 仅评价原生门禁；C 为生产 off 路径；C_rules 为补充规则提取器。R/S 契约组采用确定性候选一致性仲裁，不自动补入答案。",
    "v10 推理配置为 Codex gpt-6.3-astra (ultra) × Claude claude-opus-5-5 (max)。两端档位均通过 CLI 参数显式指定，并绑定请求 SHA-256 和审计记录。事件流不回显推理档位。Codex 型号采用 CLI 指定值，Claude 型号经 init、modelUsage 及实际出现的真实 assistant 帧核验。无真实 assistant 帧的登记空回复只能作为失效候选保留。",
    `Hard-8 估算预算达标 ${met}/24，E=${total("E")}，D_self=${total("D_self")}。${met === 24 ? "全部配对达到预登记估算预算。" : "存在预算不足的配对，不作全组等预算结论。"}估算为各次输入输出 UTF-8 字节数分别除以 3 向上取整，不是计费 Token。`,
    `E-D_self 表示异构独立盲审与单模型双轮自审的架构联合效应。协议 ${s.protocol}，注册表 ${s.registry}。`,
  ];

  if (s.recording) {
    const rec = s.recording;

    notes.push(
      "首次 v1 录制于 2026-12-13 中断，已持久化 19 份 Codex 回答、0 份 Claude 回答。独立探针复现 thinking_tokens 心跳解析缺陷。未汇总计分。"
    );

    notes.push(
      "第二次 v2 录制运行 40 分 23 秒后因 CLAUDE_ASSISTANT 中断，已持久化 48 份 Codex ultra 和 10 份 Claude max 回答。具体触发帧未保存，独立探针识别了额外系统遥测兼容风险。未汇总计分。"
    );

    notes.push(
      "第三次 v3 录制因 CODEX_TOOL_OR_ERROR 中断。" +
      "错误发生时已有 22 份回答落盘，已在飞请求收尾后共保留 " +
      "23 份 Codex ultra 和 2 份 Claude max 回答。" +
      "此前失败调用的具体事件帧未保存，独立探针复现了 Codex " +
      "重连通知导致旧解析器拒绝完整成功应答的兼容性缺陷。" +
      "该批次未汇总计分。"
    );

    notes.push(
      "第四次 v4 录制因 CODEX_EVENT_2_TYPE_ERROR_ITEM_NONE 中断。" +
      "首次失败日志记录已有 192 份回答落盘，" +
      "在飞请求收尾后共保留 192 份 Codex ultra 和 " +
      "2 份 Claude max 回答。" +
      "该错误发生于成功退出且具有 turn.completed 的事件流。" +
      "原始失败帧未保存，无法区分通知结构不兼容与执行载荷检查拒绝。" +
      "该批次未汇总计分。"
    );

    notes.push(
      "第五次 v5 录制因 Claude 请求触发 CLI_TIMEOUT 中断。" +
      "该请求对应 R04、E 组盲审、样本 1。" +
      "首次失败日志记录已有 269 份回答落盘，" +
      "在飞请求收尾后共保留 264 份 Codex ultra 和 " +
      "6 份 Claude max 回答。" +
      "当时采用单进程固定 30 分钟总时限。" +
      "失败进程的最后输出间隔及内部重试次数未保存。" +
      "该批次未汇总计分。"
    );

    notes.push(
      "第六次 v6 录制因 Claude 返回错误终态中断，" +
      "错误码为 CLAUDE_RESULT_IS_ERROR。" +
      "失败请求对应 R06、E 组盲审、样本 1。" +
      "首次失败时已有 174 份回答落盘，" +
      "在飞请求收尾后共保留 175 份 Codex 和 1 份 Claude 回答。" +
      "另一个成功的 Claude 请求记录到 199599 ms 的 stdout 静默。" +
      "独立 TCP 重置探针复现了空状态码及内部重试耗尽的错误终态。" +
      "失败请求原始状态与用量未保存，无法确定其具体网络根因。" +
      "该批次未汇总计分。"
    );

    notes.push(
      "第七次 v7 录制因 CLAUDE_RESULT_TURNS_2 中断。" +
      "失败请求对应 S01、E 组盲审、样本 1。" +
      "首次失败时已有 267 份回答落盘，" +
      "在飞请求收尾后共保留 264 份 Codex 和 4 份 Claude 回答。" +
      "该进程成功退出且报告两轮执行。" +
      "独立 SSE 探针复现了输出上限恢复与空回复恢复等 CLI 内部行为。" +
      "失败请求的首轮具体停止原因未保存。" +
      "该批次未汇总计分。"
    );

    notes.push(
      "第八次 v8 录制因 CLAUDE_OUTPUT_USAGE_MISMATCH 中断。" +
      "失败请求对应 S06、E 组盲审、样本 3。" +
      "首次失败时已有 272 份回答落盘，" +
      "在飞请求收尾后共保留 264 份 Codex 和 9 份 Claude 记录。" +
      "其中两份 Claude 记录按已登记的多轮续写隔离规则保留为失效候选。" +
      "独立 Mock SSE 探针复现了提前 EOF 后两种 CLI 输出计数不一致的行为。" +
      "现场失败请求的两项实际计数没有保存，具体差值未知。" +
      "该批次未汇总计分。"
    );

    notes.push(
      "第九次 v9 录制运行约 2 小时 19 分钟后中断。" +

      "当时已有 264 份 Codex 和 12 份 Claude 记录落盘。" +

      "两个在飞 Claude 请求分别对应 S07 样本 1 和 S08 样本 2，" +

      "均返回 503 错误终态，报告 10 条内部重试、" +

      "零真实文本块、主轨输出 2 和明确思考计数 0。" +

      "第二轨分别报告 112644 和 139428。" +

      "独立故障探针复现了半途思考流中断及分段预算扣减。" +

      "现场诊断未记录逐条 attempt/max_retries。" +

      "该批次未汇总计分。"
    );

    notes.push(
      "九次中断批次累计保留 3127 个现场文件和 1559 份历史回答记录，" +

      "其中 Codex 1513 份、Claude 46 份。" +

      "全部历史回答排除于正式统计。" +

      "v10 使用独立空缓存执行 336 个逻辑请求，不支持断点续录。" +

      "24 个场景、Hard-8、真值、提示词、仲裁和评分算法保持不变。" +

      "v2 至 v10 延续 ultra × max。"
    );

    notes.push(
      "v10 全局并发上限为 4，Claude 并发上限为 2。" +
      "每个 CLI 进程总时限为 120 分钟。" +
      "Codex 静默时限为 20 分钟，Claude 静默时限为 30 分钟。" +
      "仅非空 stdout 数据刷新静默计时器。" +
      "任一超时均禁止外层重新采样。"
    );

    notes.push(
      "v8 在正式采样前修订单轮契约失败处置规则，v9、v10 延续该规则。" +
      "经验证的 CLI 自动续写不再导致整个批次中止。" +
      "任何进入第二轮及后续轮次的 Claude 候选均失效。" +
      "只保留第一轮实际可见文本，" +
      "第二轮及后续文本不参与解析、仲裁或可见输出预算。" +
      "完整 CLI 累计用量单独报告。" +
      "无法确认首轮边界或存在安全、权限、模型异常时仍安全停机。"
    );

    notes.push(
      "网关逻辑请求预算为 500 分钟。" +

      "每个逻辑请求至多三次额外尝试，依次退避 30、90、180 秒。" +

      "Codex 外层恢复仅限进程未启动的资源错误。" +

      "Claude 允许经严格核验的零生成观测瞬态失败恢复。" +

      "v10 根据 Claude Code 2.1.334 的独立故障探针，" +

      "增加分段重试预算及特定未完成思考流的初始输出计数判据。" +

      "相关外层恢复要求单轮错误终态、没有 user 帧和真实文本块、" +

      "没有工具及安全异常，并满足预登记的重试和计数证据。" +

      "低重试次数的未证实耗尽、超时、续写、模型输出格式错误及输出上限" +

      "均不取得外层重采资格。"
    );

    for (const p of ["codex", "claude"] as const) {
      const peak = rec.timingPeaks[p];

      notes.push(
        `${p} 最终已录制 CLI 进程中，` +
        `最长执行时间 ${peak.elapsedMs} ms，` +
        `最长连续 stdout 静默间隔 ${peak.maxSilenceMs} ms。` +
        "时间统计采用单调时钟，" +
        "包含等待首个输出和等待进程关闭的阶段。" +
        "stdout 活性仅反映本地可观测数据到达情况。"
      );
    }

    notes.push(
      `正式逻辑请求 ${rec.logicalRequests} 次，` +
      `外层额外尝试 ${rec.transport.retries} 次，` +
      `其中 Codex ${rec.transport.codexRetries} 次、` +
      `Claude ${rec.transport.claudeRetries} 次。`
    );

    const tr = rec.transport;

    notes.push(
      `外层失败恢复分类。进程启动前资源错误 ` +
      `${tr.spawnRetries} 次，` +
      `Claude 零生成观测失败 ` +
      `${tr.preGenerationRetries} 次，` +
      `Claude 已开始执行后的流式失败 ` +
      `${tr.streamLostRetries} 次。` +
      `发生流式恢复的逻辑请求 ` +
      `${tr.streamAffectedRequests}/72。` +
      `终态状态码为空的恢复 ${tr.nullStatusRetries} 次。`
    );

    notes.push(
      `被舍弃的外层尝试中，` +
      `观测到思考心跳 ${tr.discardedThinkingEvents} 条，` +
      `思考内容块 ${tr.discardedThinkingBlocks} 个。` +
      `失败尝试累计耗时 ${tr.discardedAttemptMs} ms，` +
      `登记退避合计 ${tr.backoffMs} ms。` +
      "各并发请求的耗时相加不等于实验墙钟时间。"
    );

    notes.push(
      `Claude 被舍弃外层尝试的原生计数字段合计。` +
      `input=${tr.discardedInputTokens}，` +
      `output=${tr.discardedOutputTokens}，` +
      `reasoning=${tr.discardedReasoningTokens}，` +
      `cacheRead=${tr.discardedCacheReadTokens}，` +
      `cacheWrite=${tr.discardedCacheWriteTokens}。`
    );

    notes.push(
      `Claude 流式恢复中，严格思考计数相等 ` +
      `${tr.strictThinkingRetries} 次，` +

      `符合已登记初始输出计数特征 ` +
      `${tr.interruptedStartRetries} 次。` +

      `其中 8 次末段预算且有两条前序通知 ` +
      `${tr.remaining8TwoNoticeRetries} 次，` +

      `8 次末段预算且有一条前序通知 ` +
      `${tr.remaining8OneNoticeRetries} 次，` +

      `9 次末段预算 ${tr.remaining9Retries} 次，` +

      `连续十一条流的计数特征 ` +
      `${tr.elevenStreamRetries} 次。`
    );

    notes.push(
      `被舍弃的 Claude 尝试中，` +

      `主轨报告输出与思考计数的差额 ` +
      `${tr.discardedStartLikeTokens}。` +

      `第二轨有报告 ${tr.discardedModelReportedAttempts} 次，` +

      `未报告 ${tr.discardedModelUnreportedAttempts} 次。` +

      `已报告第二轨输出合计 ` +
      `${tr.discardedModelOutputTokens}，` +

      `与同一集合的主轨差额 ` +
      `${tr.discardedModelDeltaTokens}。` +

      `未报告第二轨的主轨输出合计 ` +
      `${tr.discardedUnpairedOutputTokens}。`
    );

    notes.push(
      "失败流的初始输出计数解释基于已登记的 CLI 探针及事件结构。" +

      "零可见文本块不等于供应商未执行模型计算。" +

      "被舍弃尝试可能包含已执行的推理及按字节估算的补偿用量。" +

      "这些尝试单独披露，不作为新增独立样本，不参与答案选择。"
    );

    const cu = rec.usage.claude;

    notes.push(
      "Claude 最终已录制进程与被舍弃外层尝试的主轨已报告用量合计。" +
      `input=${cu.input + tr.discardedInputTokens}，` +
      `output=${cu.output + tr.discardedOutputTokens}，` +
      `reasoning=${cu.reasoning + tr.discardedReasoningTokens}，` +
      `cacheRead=${cu.cacheRead + tr.discardedCacheReadTokens}，` +
      `cacheWrite=${cu.cacheWrite + tr.discardedCacheWriteTokens}。` +
      "这些字段来自 CLI 报告，无法据此证明供应商完整计费量。"
    );

    notes.push(
      "逻辑样本数量保持不变，传输恢复可能产生额外模型计算，" +
      "且较长请求可能具有更高的中断暴露概率。" +
      "正式结果保留首次达到预登记录制条件的终态，包括失效候选。" +
      "Hard-8 原有可见输入输出估算预算不包含失败尝试的隐藏计算，" +
      "因此不能据此宣称实际计算资源严格相等。"
    );

    const ct = rec.telemetry.codex;

    const ordinaryNotices =
      ct.noticeErrors +
      ct.noticeWarnings -
      ct.apiRetry;

    notes.push(
      `在完整成功的 Codex 回合中，接纳 error 通知 ` +
      `${ct.noticeErrors} 条、warning 通知 ` +
      `${ct.noticeWarnings} 条。` +
      `其中具有重连语义的通知 ${ct.apiRetry} 条，` +
      `其他通知 ${ordinaryNotices} 条。` +
      `另有 item.updated 流式更新 ` +
      `${codexStreamUpdates(ct)} 条。` +
      "通知按事件计数，无法据此确定真实网络请求次数。" +
      "通知不构成独立模型样本。"
    );

    notes.push(
      `Claude 思考心跳 ${rec.telemetry.claude.thinking} 条，` +
      `限流事件 ${rec.telemetry.claude.rateLimit} 条，` +
      `内部 API 重试事件 ${rec.telemetry.claude.apiRetry} 条，` +
      `其他系统事件 ${rec.telemetry.claude.otherSystem} 条。` +
      `外层重试前另观测到内部重试事件 ` +
      `${rec.transport.retryApiEvents} 条。`
    );

    const turns = rec.claudeTurns;

    const zeroText =
      rec.telemetry.claude.zeroTextTruncations;

    const multi =
      turns.continuedEnd +
      turns.continuedLimit +
      turns.outputExhausted +
      turns.emptyExhausted +
      turns.continuationTransport;

    notes.push(
      `Claude 72 个逻辑请求中，` +
      `单轮正常结束 ${turns.singleEnd} 个，` +
      `单轮上限截断 ${turns.singleLimit} 个，` +
      `进入 CLI 内置续写 ${multi} 个。` +
      `CLI 累计报告 ${turns.reportedTurns} 轮，` +
      `其中额外轮次 ${turns.extraTurns} 轮。`
    );

    notes.push(
      `续写终态分类。` +
      `续写后正常结束 ${turns.continuedEnd} 个，` +
      `续写后仍返回 max_tokens ${turns.continuedLimit} 个，` +
      `输出上限恢复耗尽 ${turns.outputExhausted} 个，` +
      `空回复恢复耗尽 ${turns.emptyExhausted} 个，` +
      `续写阶段传输恢复耗尽 ` +
      `${turns.continuationTransport} 个。`
    );

    notes.push(
      `单轮契约失效候选 ${turns.invalidated}/72，` +
      `其中首轮零文本块 ${zeroText}/72。` +
      "所有失效候选保留原始首轮可见文本及完整累计用量，" +
      "按失效草稿计入解析失败指标，不参与仲裁，不重新采样。" +
      "正常单轮结束的候选仍须通过原有 JSON 和硬件契约校验。"
    );

    notes.push(
      `额外轮次中，合成 user 边界 ` +
      `${turns.syntheticUserBoundaries} 次，` +
      `无合成 user 的消息 ID 边界 ` +
      `${turns.messageIdBoundaries} 次。` +
      `未采纳的续写文本共 ${turns.discardedTextBlocks} 个文本块，` +
      `${turns.discardedVisibleBytes} 个 UTF-8 字节。`
    );

    notes.push(
      `CLI 报告但 JSONL 未显示的额外轮次边界 ` +
      `${turns.unobservedBoundaries} 次。` +

      `所有轮次均无真实 assistant 帧的空回复 ` +
      `${turns.unemittedRequests}/72。` +

      `多轮末轮以 end_turn 结束且没有文本块的请求 ` +
      `${turns.zeroTextEndTurns}/72。` +

      "这些请求均按单轮契约失效处理。" +
      "未观察到的轮次仅依据登记的空回复耗尽终态计数，" +
      "不补造消息 ID、文本或原生用量。"
    );

    notes.push(
      `发生多轮执行的 CLI 进程累计报告 ` +
      `output=${turns.multiTurnOutputTokens}，` +
      `reasoning=${turns.multiTurnReasoningTokens}。` +
      "该统计包含第一轮，且已经包含在 Claude 原生总用量中。" +
      "现有事件证据不足以独立还原每轮原生用量。" +
      "CLI 轮次、内部网络重试和外层传输恢复分别计数。"
    );

    const outputAccounting =
      rec.claudeOutput;

    const adjustedRequests =
      outputAccounting.singleGapRequests +
      outputAccounting.multiGapRequests;

    notes.push(
      "v9 引入 Claude 双轨输出计数审计，v10 将该审计扩展至被舍弃外层尝试。" +
      "原生用量主表继续使用 result.usage.output_tokens。" +
      "CLI 额外报告的 modelUsage.outputTokens " +
      "可能包含流提前结束时按字节估算的输出补偿。" +
      "两项计数不重复加总，实际供应商计费量无法由此独立确认。"
    );

    notes.push(
      `Claude 第二轨输出计数报告覆盖 ` +
      `${outputAccounting.reportedRequests}/72，` +

      `未报告 ${outputAccounting.unreportedRequests}/72。` +

      `在具有双轨计数的请求中，` +

      `usage.output_tokens 合计 ` +
      `${outputAccounting.pairedUsageOutputTokens}，` +

      `modelUsage.outputTokens 合计 ` +
      `${outputAccounting.modelUsageOutputTokens}，` +

      `两者差额 ${outputAccounting.deltaTokens}，` +

      `单请求最大差额 ${outputAccounting.maxDeltaTokens}。`
    );

    notes.push(
      `存在正差额的 Claude 请求共 ` +
      `${adjustedRequests} 个，` +

      `其中单轮 ${outputAccounting.singleGapRequests} 个，` +

      `多轮 ${outputAccounting.multiGapRequests} 个。` +

      `未报告第二轨的请求涉及主轨输出计数 ` +
      `${outputAccounting.unpairedUsageOutputTokens}。` +

      "已录制终态的计数差额不改变候选有效性、预算公式或评分结果。" +
      "错误终态的传输恢复另按 v10 预登记证据组合判定。"
    );

    for (const provider of ["codex", "claude"] as const) {
      const u = rec.usage[provider];

      notes.push(
        `${provider} 最终已录制 CLI 进程的原生用量字段合计。` +
        `input=${u.input}，output=${u.output}，` +
        `reasoning=${u.reasoning}，cacheRead=${u.cacheRead}，` +
        `cacheWrite=${u.cacheWrite}。`
      );
    }

    notes.push(
      "Hard-8 预算判定沿用原预登记可见输入输出 UTF-8 字节估算公式。两种模型的真实推理、缓存、系统上下文与计费口径存在差异，原生用量字段另行披露。"
    );
  }

  const md = [
    ...notes.map(n => "> " + n),
    ...tables.flatMap(t => [
      "",
      `### ${t.title}`,
      "",
      "| " + t.head.join(" | ") + " |",
      "| " + t.head.map(() => ":---").join(" | ") + " |",
      ...t.body.map(r => "| " + r.join(" | ") + " |"),
    ]),
  ].join("\n");
  const esc = (x: string) => x.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const html =
    notes.map(n => `<p>${esc(n)}</p>`).join("") +
    tables
      .map(
        t =>
          `<h3>${t.title}</h3><div style="overflow:auto"><table><thead><tr>${t.head
            .map(h => `<th>${h}</th>`)
            .join("")}</tr></thead><tbody>${t.body
            .map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join("")}</tr>`)
            .join("")}</tbody></table></div>`
      )
      .join("");
  return {
    md,
    html,
    rows: main.map(r => ({
      dimension: r[0]!,
      baselineANativeDrcOnly: r[1]!,
      baselineBSingleModelNoContract: r[2]!,
      veriboardContractDualModel: r[6]!,
    })),
  };
}

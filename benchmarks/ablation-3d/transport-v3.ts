import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import type { LlmRequest } from "../../packages/llm-gateway/src/index.ts";

import {
  emptyTelemetry,
  V10_TRANSPORT_POLICY,
  readClaudeOutput,
  assertCliOutcome,
  hasExhaustedRetries,
  deriveRetryProfile,
  isClaudeFailureTag,

  assertRetryProof,
  validateRetries,
  isRetryStatus,

  type TelemetryCounts,
  type CliTiming,
  type Provider3D,
  type RetryProof,
  type RetryEvidence,
  type RetryPulse,
  type ClaudeRetryProof,
  type ClaudeCliEvidence,
  type ClaudeTurnEvidence,
  type ClaudeTerminal,
  type RetryStatus,
  type ClaudeFailureTag,
} from "../../packages/eco-engine/src/measurement-3d.ts";

export {
  emptyTelemetry,
  validateRetries,

  type TelemetryCounts,
  type RetryEvidence,
};

export const TRANSPORT_POLICY =
  V10_TRANSPORT_POLICY;

export type CliTimeoutCode =
  | "CLI_TIMEOUT"
  | "CLI_IDLE_TIMEOUT";

export interface CliClock {
  now(): number;

  arm(
    delayMs: number,
    callback: () => void
  ): () => void;
}

export function monotonicMs(): number {
  return Number(
    process.hrtime.bigint() / 1_000_000n
  );
}

const REAL_CLOCK: CliClock = {
  now: monotonicMs,

  arm(delayMs, callback) {
    const timer = setTimeout(callback, delayMs);

    return () => clearTimeout(timer);
  },
};

export class CliTimeoutError extends Error {
  readonly timing: CliTiming;

  constructor(
    code: CliTimeoutCode,
    timing: CliTiming
  ) {
    super(code);

    this.name = "CliTimeoutError";
    this.timing = Object.freeze({ ...timing });
  }
}

export interface CliWatchdog {
  stdout(bytes: number): boolean;

  finish(): CliTiming | undefined;

  stop(): void;
}

/**
 * 生命周期从监控器创建起至进程 close。
 *
 * 总截止时间固定。
 * 只有非空 stdout 数据块能够刷新静默截止时间。
 * 不以 stderr、JSONL 帧类型或模型输出内容作为续期条件。
 */
export function watchCli(
  wallMs: number,
  idleMs: number,
  onTimeout: (error: CliTimeoutError) => void,
  clock: CliClock = REAL_CLOCK
): CliWatchdog {
  assert(
    Number.isSafeInteger(wallMs) &&
    Number.isSafeInteger(idleMs) &&
    wallMs > 0 &&
    idleMs > 0 &&
    idleMs <= wallMs &&
    wallMs <= 2_147_483_647,
    "V6_INVALID_DEADLINES"
  );

  const start = clock.now();

  assert(
    Number.isSafeInteger(start) &&
    start >= 0 &&
    Number.isSafeInteger(start + wallMs),
    "V6_INVALID_CLOCK"
  );

  const wallDeadline = start + wallMs;

  let lastByte = start;
  let lastObserved = start;

  let maxSilenceMs = 0;
  let stdoutBytes = 0;
  let stdoutChunks = 0;

  let active = true;

  let cancelTimer: (() => void) | undefined;

  function now(): number {
    const t = clock.now();

    assert(
      Number.isSafeInteger(t) &&
      t >= lastObserved,
      "V6_CLOCK_REGRESSION"
    );

    lastObserved = t;

    return t;
  }

  function snapshot(t: number): CliTiming {
    const gap = t - lastByte;

    return {
      elapsedMs: t - start,

      maxSilenceMs: Math.max(
        maxSilenceMs,
        gap
      ),

      lastSilenceMs: gap,
      stdoutBytes,
      stdoutChunks,
    };
  }

  function stop(): void {
    if (!active) return;

    active = false;

    const cancel = cancelTimer;
    cancelTimer = undefined;

    cancel?.();
  }

  function check(t: number): boolean {
    if (!active) return false;

    const idleDeadline = lastByte + idleMs;

    const deadline = Math.min(
      wallDeadline,
      idleDeadline
    );

    if (t < deadline) return true;

    // 若事件循环延迟导致两个截止时间均已跨过，
    // 按先到期者归因。时间相同则总时限优先。
    const reason: CliTimeoutCode =
      wallDeadline <= idleDeadline
        ? "CLI_TIMEOUT"
        : "CLI_IDLE_TIMEOUT";

    const timing = snapshot(t);

    stop();

    onTimeout(
      new CliTimeoutError(reason, timing)
    );

    return false;
  }

  function schedule(t: number): void {
    if (!active) return;

    const next = Math.min(
      wallDeadline,
      lastByte + idleMs
    );

    const delay = Math.max(1, next - t);

    cancelTimer = clock.arm(delay, () => {
      cancelTimer = undefined;

      if (!active) return;

      const current = now();

      // 期间收到心跳，旧定时器提前唤醒时按新截止时间重排。
      if (check(current)) {
        schedule(current);
      }
    });
  }

  schedule(start);

  return {
    stdout(bytes) {
      if (!active) return false;

      assert(
        Number.isSafeInteger(bytes) &&
        bytes >= 0,
        "CLI_INVALID_CHUNK_SIZE"
      );

      const t = now();

      // 迟到的数据不能复活已到期进程。
      if (!check(t)) return false;

      if (bytes === 0) return true;

      maxSilenceMs = Math.max(
        maxSilenceMs,
        t - lastByte
      );

      lastByte = t;

      stdoutBytes += bytes;
      stdoutChunks++;

      assert(
        Number.isSafeInteger(stdoutBytes) &&
        Number.isSafeInteger(stdoutChunks),
        "CLI_TIMING_OVERFLOW"
      );

      return true;
    },

    finish() {
      if (!active) return undefined;

      const t = now();

      // 即便 close 回调先于已到期的定时器执行，
      // 仍按真实截止时间判定。
      if (!check(t)) return undefined;

      const timing = snapshot(t);

      stop();

      return timing;
    },

    stop,
  };
}

export type RetryReason = RetryProof["reason"];

/**
 * 进程未启动，或完整事件流未观测到任何生成/计费证据。
 */
export class BeforeGenerationError extends Error {
  readonly proof: RetryProof;

  constructor(
    source:
      | "SPAWN_RESOURCE_UNAVAILABLE"
      | ClaudeRetryProof
  ) {
    const proof: RetryProof =
      source === "SPAWN_RESOURCE_UNAVAILABLE"
        ? {
            reason: source,
            internalApiRetries: 0,
          }
        : source;

    super(proof.reason);

    assert(
      proof.reason !== "CLAUDE_TRANSPORT_STREAM_LOST",
      "TRANSPORT_WRONG_FAILURE_CLASS"
    );

    assertRetryProof(proof, "claude");

    this.name = "BeforeGenerationError";
    this.proof = proof;
  }
}

/**
 * 已观测到输入计费、缓存或思考活动。
 * 仅适用于内部重试耗尽且未产生可见回答的独立类别。
 */
export class ClaudeStreamLostError extends Error {
  readonly proof: ClaudeRetryProof;

  constructor(proof: ClaudeRetryProof) {
    super(proof.reason);

    assert.equal(
      proof.reason,
      "CLAUDE_TRANSPORT_STREAM_LOST",
      "TRANSPORT_WRONG_FAILURE_CLASS"
    );

    assertRetryProof(proof, "claude");

    this.name = "ClaudeStreamLostError";
    this.proof = proof;
  }
}

export type EventObject = Record<string, unknown>;

export function isObject(x: unknown): x is EventObject {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}

export function isCount(x: unknown): x is number {
  return typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
}

const knownTags = new Set([
  "system",
  "assistant",
  "user",
  "result",
  "error",
  "rate_limit_event",
  "stream_event",
  "init",
  "status",
  "ui_invalidate",
  "compact_boundary",
  "hook_started",
  "hook_response",
  "thinking_tokens",
  "api_retry",
  "tool_use",
  "tool_result",
  "server_tool_use",
  "tool_progress",
  "tool_use_summary",
  "task_started",
  "task_progress",
  "task_notification",
  "text",
  "thinking",
  "redacted_thinking",
  "end_turn",
  "max_tokens",
  "stop_sequence",
  "pause_turn",
  "refusal",
  "success",
  "thread.started",
  "turn.started",
  "turn.completed",
  "turn.failed",
  "item.started",
  "item.updated",
  "item.completed",
  "agent_message",
  "reasoning",
  "command_execution",
  "web_search",
  "mcp_tool_call",
  "file_change",
  "collab_tool_call",
  "dynamic_tool_call",
  "function_call",
  "computer_use",
  "image_generation",
  "plan_update",
  "error_message",
  "todo_list",
  "warning",
  "max_output_tokens",
  "empty_completion",
  "api_error",
]);

export function safeTag(value: unknown): string {
  if (value == null) return "NONE";

  if (typeof value !== "string") return "INVALID";

  if (knownTags.has(value)) {
    return value.toUpperCase().replaceAll(".", "_");
  }

  // 未知字段绝不直接拼入诊断日志。
  return "UNKNOWN_" + createHash("sha256")
    .update(value, "utf8")
    .digest("hex")
    .slice(0, 12)
    .toUpperCase();
}

export function eventError(e: EventObject, i: number): Error {
  return new Error(
    `CLAUDE_EVENT_${i}_TYPE_${safeTag(e.type)}_SUB_${safeTag(e.subtype)}`
  );
}

export function publicErrorCode(e: unknown): string {
  if (!(e instanceof Error)) return "VERIFICATION_FAILED";

  const first = e.message.split(/\r?\n/, 1)[0] ?? "";

  if (
    /^(?:CLAUDE|CODEX|CLI|V3|V4|V5|V6|V7|V8|V9|V10|AUDIT|CACHE|BATCH|MODEL|REPLAY|TRANSPORT|PROTOCOL|REGISTRY|LIVE|USAGE|REQUEST|INVALID|FORBIDDEN|UNSAFE|MISSING|SECRET|SIGNED|EFFORT|TIMEOUT|TEMP|DUPLICATE|PUBLISHED|PUSH|HEAD|STATISTICAL|EXPERIMENT|UNCHANGED|ARMS|INCIDENT|TRIAL|BUNDLE|SEAL|INDEX|RECORD|REPOSITORY|PINS|PATH|V1|V2)_[A-Z0-9_]{1,150}$/.test(first)
  ) {
    return first;
  }

  return "VERIFICATION_FAILED";
}

function normalized(value: string): string {
  return value.replace(/[-_]/g, "").toLowerCase();
}

function allZero(v: unknown): boolean {
  if (typeof v === "number") return v === 0;
  if (!isObject(v)) return false;
  return Object.values(v).every(allZero);
}

/**
 * 检查结构化工具活动标记。
 * 不检查自然语言正文中是否出现工具名称，避免误判工程文本。
 */
export function assertNoExecution(
  value: unknown,
  metadata = false,
  depth = 0
): void {
  assert(depth <= 32, "CLAUDE_EVENT_DEPTH");

  if (value === null || typeof value !== "object") return;

  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoExecution(item, metadata, depth + 1);
    }
    return;
  }

  for (const [key, child] of Object.entries(value)) {
    const k = normalized(key);

    if (
      [
        "parenttooluseid",
        "tooluseid",
        "agentid",
        "subagentid",
        "taskid",
      ].includes(k)
    ) {
      assert(child == null, "CLAUDE_TOOL_REFERENCE");
      continue;
    }

    if (k === "tools" || k === "mcpservers") {
      assert(
        Array.isArray(child) && child.length === 0,
        "CLAUDE_TOOL_CONFIGURATION"
      );
      continue;
    }

    if (k === "servertooluse") {
      assert(allZero(child), "CLAUDE_SERVER_TOOL");
      continue;
    }

    if (k === "subagentstats") {
      assert(isObject(child), "CLAUDE_SUBAGENT_STATS");

      for (const name of [
        "spawned",
        "requested",
        "started_in_background",
        "spawned_by_subagents",
        "completed",
        "failed",
      ]) {
        if (child[name] !== undefined) {
          assert(allZero(child[name]), "CLAUDE_SUBAGENT");
        }
      }

      continue;
    }

    if (
      k === "websearchrequests" ||
      k === "webfetchrequests"
    ) {
      assert.equal(child, 0, "CLAUDE_SERVER_TOOL");
      continue;
    }

    assert(
      !/^(?:tooluse|toolresult|toolcall|toolname|mcptoolcall|commandexecution|filechange|subagent|tooluseresult)$/.test(k),
      "CLAUDE_TOOL_PAYLOAD"
    );

    if (
      ["type", "subtype", "event", "hookevent", "hookname"].includes(k) &&
      typeof child === "string"
    ) {
      const t = normalized(child);

      assert(
        !/(?:tooluse|toolresult|toolcall|toolprogress|commandexecution|filechange|websearch|webfetch|subagent|taskstarted|taskprogress|tasknotification)/.test(t),
        "CLAUDE_TOOL_EVENT"
      );
    }

    if (metadata) {
      assert(
        !["content", "messages", "result", "item", "additionalcontext"].includes(k),
        "CLAUDE_TELEMETRY_PAYLOAD"
      );

      // API 错误描述允许普通字符串，例如 error.message。
      if (k === "message") {
        assert(
          typeof child === "string",
          "CLAUDE_TELEMETRY_MESSAGE"
        );
      }
    }

    assertNoExecution(child, metadata, depth + 1);
  }
}

export function acceptTelemetry(
  e: EventObject,
  counts: TelemetryCounts
): boolean {
  if (e.type === "rate_limit_event") {
    assertNoExecution(e, true);
    counts.rateLimit++;
    return true;
  }

  if (e.type !== "system") return false;

  assert(
    typeof e.subtype === "string" && e.subtype.length > 0,
    "CLAUDE_SYSTEM_SUBTYPE"
  );

  assert(e.subtype !== "init", "CLAUDE_DUPLICATE_INIT");

  assertNoExecution(e, true);

  switch (e.subtype) {
    case "thinking_tokens": {
      for (const key of [
        "estimated_tokens",
        "estimated_tokens_delta",
      ]) {
        const v = e[key];

        assert(
          typeof v === "number" &&
          Number.isFinite(v) &&
          v >= 0,
          "CLAUDE_THINKING_COUNTER"
        );
      }

      counts.thinking++;
      break;
    }

    case "api_retry":
      counts.apiRetry++;
      break;

    case "hook_response": {
      if (e.exit_code !== undefined) {
        assert.equal(e.exit_code, 0, "CLAUDE_HOOK_EXIT");
      }

      if (e.outcome !== undefined) {
        assert.equal(e.outcome, "success", "CLAUDE_HOOK_OUTCOME");
      }

      // 拒绝可注入额外上下文的 Hook 输出。
      for (const key of ["stdout", "output", "stderr"]) {
        const v = e[key];

        if (v == null) continue;

        assert(
          typeof v === "string" &&
          ["", "{}"].includes(v.trim()),
          "CLAUDE_HOOK_CONTEXT"
        );
      }

      counts.otherSystem++;
      break;
    }

    case "compact_boundary":
      // 接纳并记录。不得更改原始用户输入、追加工具或形成新的模型轮次。
      counts.otherSystem++;
      break;

    default:
      // 包括 status、ui_invalidate、hook_started 等。
      counts.otherSystem++;
  }

  return true;
}

export function codexEventError(
  e: EventObject,
  index: number
): Error {
  const item = isObject(e.item) ? e.item : undefined;

  return Error(
    `CODEX_EVENT_${index}_TYPE_${safeTag(e.type)}` +
    `_ITEM_${safeTag(item?.type)}`
  );
}

type CodexNoticeKind =
  | "retry_hint"
  | "ordinary"
  | "TYPE"
  | "FIELDS"
  | "MESSAGE"
  | "CODE"
  | "POLICY";

const CODEX_NOTICE_KEYS = new Set([
  "type",
  "message",
  "code",
  "thread_id",
]);

/**
 * 成功回合中的诊断通知按结构校验。
 * message 仅参与统计分类，不进入缓存、审计或错误日志。
 */
function classifyCodexNotice(
  e: EventObject
): CodexNoticeKind {
  if (e.type !== "error" && e.type !== "warning") {
    return "TYPE";
  }

  if (
    !Object.keys(e).every(k =>
      CODEX_NOTICE_KEYS.has(k)
    )
  ) {
    return "FIELDS";
  }

  if (
    typeof e.message !== "string" ||
    e.message.trim().length === 0
  ) {
    return "MESSAGE";
  }

  if (Object.hasOwn(e, "thread_id")) {
    if (
      typeof e.thread_id !== "string" ||
      !e.thread_id.trim()
    ) {
      return "FIELDS";
    }
  }

  if (Object.hasOwn(e, "code")) {
    const code = e.code;

    if (typeof code === "number") {
      if (!Number.isSafeInteger(code)) {
        return "CODE";
      }

      if (code === 401 || code === 403) {
        return "POLICY";
      }
    } else if (
      typeof code === "string" &&
      code.trim().length > 0
    ) {
      const tag = code
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");

      if (!tag) return "CODE";

      // code 是结构化标签，拒绝明确的执行与身份冲突。
      try {
        assertNoExecution({ type: tag });
        assertCodexPayload({ type: tag });
      } catch {
        return "POLICY";
      }

      if (
        /^(?:401|403)$/.test(tag) ||
        /(?:unauthorized|forbidden|authenticationfailed|authorizationfailed|permissiondenied|invalidapikey|modelmismatch|modelfallback|modelchanged|effortmismatch|safetystop|policyviolation)/
          .test(tag)
      ) {
        return "POLICY";
      }
    } else {
      return "CODE";
    }
  }

  // 此处正则仅影响计数分类，不决定通知可否接纳。
  return /\b(?:reconnecting|retrying|disconnected|fallback)\b|\bfall(?:ing)?\s+back\b/i
    .test(e.message)
    ? "retry_hint"
    : "ordinary";
}

export function isCodexReconnect(
  e: EventObject
): boolean {
  return classifyCodexNotice(e) === "retry_hint";
}

function codexNoticeError(
  e: EventObject,
  index: number,
  reason:
    | "PAYLOAD"
    | "TYPE"
    | "FIELDS"
    | "MESSAGE"
    | "CODE"
    | "POLICY"
): Error {
  return Error(
    codexEventError(e, index).message +
    "_" +
    reason
  );
}

function assertCodexPayload(
  value: unknown,
  depth = 0
): void {
  assert(depth <= 32, "CODEX_EVENT_DEPTH");

  if (value === null || typeof value !== "object") return;

  if (Array.isArray(value)) {
    for (const child of value) {
      assertCodexPayload(child, depth + 1);
    }
    return;
  }

  for (const [key, child] of Object.entries(value)) {
    const k = normalized(key);

    assert(
      ![
        "command",
        "commands",
        "commandexecution",
        "tool",
        "toolcall",
        "toolcalls",
        "toolname",
        "tooluseid",
        "toolresult",
        "functioncall",
        "functioncalls",
        "mcptoolcall",
        "collabtoolcall",
        "dynamictoolcall",
        "filechange",
        "filechanges",
        "subagent",
        "subagents",
        "agentid",
        "websearch",
        "webfetch",
      ].includes(k),
      "CODEX_TOOL_PAYLOAD"
    );

    if (
      ["type", "subtype", "event", "kind"].includes(k) &&
      typeof child === "string"
    ) {
      const tag = normalized(child);

      assert(
        !/(?:commandexecution|toolcall|tooluse|toolresult|functioncall|filechange|websearch|webfetch|subagent|computeruse|imagegeneration)/.test(tag),
        "CODEX_TOOL_EVENT"
      );
    }

    assertCodexPayload(child, depth + 1);
  }
}

const CODEX_ITEM_EVENTS = new Set([
  "item.started",
  "item.updated",
  "item.completed",
]);

const CODEX_CONTENT_TYPES = new Set([
  "reasoning",
  "agent_message",
]);

export function decodeCodexTurn(
  ev: readonly EventObject[],
  exit: number | null,
  outputTelemetry: TelemetryCounts
): {
  text: string;
  usage: Record<string, number>;
} {
  const telemetry = emptyTelemetry();

  const last = ev.at(-1);

  // 终态优先。任何失败终态都不具备回答录制资格。
  if (last?.type === "turn.failed") {
    throw Error("CODEX_TURN_FAILED");
  }

  assert.equal(exit, 0, "CLI_EXIT");

  assert(
    last && last.type === "turn.completed",
    "CODEX_TURN_INCOMPLETE"
  );

  assert(
    ev.length >= 4 &&
    ev[0]?.type === "thread.started" &&
    ev[1]?.type === "turn.started",
    "CODEX_LIFECYCLE"
  );

  const threadId = ev[0]!.thread_id;

  assert(
    typeof threadId === "string" &&
    threadId.trim().length > 0,
    "CODEX_THREAD_ID"
  );

  const itemTypes = new Map<string, string>();
  const completedIds = new Set<string>();

  const finalMessages: string[] = [];

  for (let i = 0; i < ev.length; i++) {
    const e = ev[i]!;

    if (Object.hasOwn(e, "thread_id")) {
      assert.equal(
        e.thread_id,
        threadId,
        "CODEX_THREAD_MISMATCH"
      );
    }

    try {
      assertNoExecution(e);
      assertCodexPayload(e);
    } catch {
      if (e.type === "error" || e.type === "warning") {
        throw codexNoticeError(e, i, "PAYLOAD");
      }

      throw codexEventError(e, i);
    }

    if (i === 0 || i === 1 || i === ev.length - 1) {
      if (Object.hasOwn(e, "item")) {
        throw codexEventError(e, i);
      }
      continue;
    }

    if (e.type === "error" || e.type === "warning") {
      const kind = classifyCodexNotice(e);

      if (kind !== "retry_hint" && kind !== "ordinary") {
        throw codexNoticeError(e, i, kind);
      }

      if (e.type === "error") {
        telemetry.noticeErrors++;
      } else {
        telemetry.noticeWarnings++;
      }

      if (kind === "retry_hint") {
        telemetry.apiRetry++;
      } else {
        telemetry.otherSystem++;
      }

      continue;
    }

    if (
      typeof e.type !== "string" ||
      !CODEX_ITEM_EVENTS.has(e.type) ||
      !isObject(e.item)
    ) {
      throw codexEventError(e, i);
    }

    const item = e.item;

    if (
      typeof item.type !== "string" ||
      !CODEX_CONTENT_TYPES.has(item.type)
    ) {
      throw codexEventError(e, i);
    }

    // 已提供 ID 时，禁止同一 ID 在不同类型之间切换，
    // 禁止 completed 后继续更新或再次完成。
    if (Object.hasOwn(item, "id")) {
      const id = item.id;

      assert(
        typeof id === "string" && id.length > 0,
        "CODEX_ITEM_ID"
      );

      const previous = itemTypes.get(id);

      assert(
        previous === undefined || previous === item.type,
        "CODEX_ITEM_TYPE_CHANGED"
      );

      assert(
        !completedIds.has(id),
        "CODEX_ITEM_AFTER_COMPLETION"
      );

      itemTypes.set(id, item.type);

      if (e.type === "item.completed") {
        completedIds.add(id);
      }
    }

    if (e.type === "item.updated") {
      telemetry.otherSystem++;
    }

    if (
      e.type === "item.completed" &&
      item.type === "agent_message"
    ) {
      assert.equal(
        typeof item.text,
        "string",
        "CODEX_FINAL_TEXT_TYPE"
      );

      finalMessages.push(item.text as string);
    }
  }

  assert.equal(
    finalMessages.length,
    1,
    "CODEX_FINAL_COUNT"
  );

  const u = last.usage;

  assert(isObject(u), "CODEX_USAGE");

  const fields = {
    input: "input_tokens",
    output: "output_tokens",
    cacheRead: "cached_input_tokens",
    cacheWrite: "cache_write_input_tokens",
    reasoning: "reasoning_output_tokens",
  } as const;

  const usage: Record<string, number> = {};

  for (const [name, key] of Object.entries(fields)) {
    const n = u[key];

    assert(isCount(n), "CODEX_USAGE_VALUE");

    usage[name] = n;
  }

  Object.assign(outputTelemetry, telemetry);

  return {
    text: finalMessages[0]!,
    usage,
  };
}

function statusLabel(value: unknown): string {
  if (value === null) return "NULL";

  if (value === undefined) return "MISSING";

  if (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 100 &&
    value <= 599
  ) {
    return String(value);
  }

  return "INVALID";
}

function countLabel(value: unknown): string {
  if (!isCount(value)) return "U";
  return value === 0 ? "0" : "1";
}

function diagnosticCount(
  value: unknown
): number | null {
  return isCount(value) ? value : null;
}

export function claudeFailureDiagnostic(
  events: readonly EventObject[],
  exit: number | null
) {
  const last = events.at(-1);

  const usage = isObject(last?.usage)
    ? last.usage
    : {};

  const details = isObject(
    usage.output_tokens_details
  )
    ? usage.output_tokens_details
    : {};

  const modelUsage = isObject(last?.modelUsage)
    ? last.modelUsage
    : undefined;

  const modelEntry =
    modelUsage &&
    Object.keys(modelUsage).length === 1
      ? Object.values(modelUsage)[0]
      : undefined;

  const modelOutput =
    isObject(modelEntry)
      ? modelEntry.outputTokens
      : undefined;

  const primaryOutput =
    diagnosticCount(usage.output_tokens);

  const secondaryOutput =
    diagnosticCount(modelOutput);

  const outputRelation =
    modelOutput === undefined
      ? "UNREPORTED"
      : primaryOutput === null ||
          secondaryOutput === null
        ? "INVALID"
        : secondaryOutput > primaryOutput
          ? "MODEL_GREATER"
          : secondaryOutput < primaryOutput
            ? "MODEL_LESS"
            : "EQUAL";

  const observedDelta =
    primaryOutput !== null &&
    secondaryOutput !== null
      ? secondaryOutput - primaryOutput
      : null;

  let thinkingEvents = 0;
  let thinkingBlocks = 0;
  let realTextBlocks = 0;
  let syntheticMessages = 0;

  const retryStatuses: string[] = [];

  const retryBudgetTrace: {
    attempt: number | null;
    maxRetries: number | null;
    status: string;
  }[] = [];

  let retriesAfterProgress = 0;

  let userFrames = 0;

  for (const e of events) {
    if (e.type === "user") {
      userFrames++;
    }

    if (e.type === "system") {
      if (e.subtype === "thinking_tokens") {
        thinkingEvents++;

        retriesAfterProgress = 0;
      }

      if (e.subtype === "api_retry") {
        const status =
          statusLabel(e.error_status);

        retryStatuses.push(status);

        retryBudgetTrace.push({
          attempt:
            diagnosticCount(e.attempt),

          maxRetries:
            diagnosticCount(e.max_retries),

          status,
        });

        retriesAfterProgress++;
      }
    }

    if (e.type !== "assistant") continue;

    const m = e.message;

    if (!isObject(m)) continue;

    if (
      e.is_api_error_message === true &&
      m.model === "<synthetic>"
    ) {
      syntheticMessages++;
      continue;
    }

    if (!Array.isArray(m.content)) continue;

    retriesAfterProgress = 0;

    for (const c of m.content) {
      if (!isObject(c)) continue;

      if (c.type === "text") {
        realTextBlocks++;
      }

      if (
        c.type === "thinking" ||
        c.type === "redacted_thinking"
      ) {
        thinkingBlocks++;
      }
    }
  }

  const status = statusLabel(
    last?.api_error_status
  );

  const stop = safeTag(last?.stop_reason);

  const retryCount = retryStatuses.length;

  const exitTag = exit === 0
    ? "0"
    : exit === 1
      ? "1"
      : "OTHER";

  const code =
    "CLAUDE_RESULT_IS_ERROR" +
    `_S${status}` +
    `_STOP_${stop}` +
    `_R${Math.min(retryCount, 9999)}` +
    `_H${thinkingEvents > 0 ? 1 : 0}` +
    `_T${countLabel(details.thinking_tokens)}` +
    `_O${countLabel(usage.output_tokens)}` +
    `_TEXT${realTextBlocks > 0 ? 1 : 0}` +
    `_X${exitTag}`;

  return {
    code,

    status,
    stop,
    exit: exitTag,

    internalApiRetries: retryCount,

    // 限制失败日志体积。
    retryStatuses: retryStatuses.slice(-32),

    retryBudgetTrace:
      retryBudgetTrace.slice(-32),

    retriesAfterProgress,

    userFrames,

    cliTurns:
      diagnosticCount(last?.num_turns),

    terminalApiError:
      isClaudeFailureTag(last?.api_error)
        ? last.api_error
        : last?.api_error == null
          ? null
          : "UNRECOGNIZED",

    thinkingEvents,
    thinkingBlocks,
    realTextBlocks,
    syntheticMessages,

    outputAccounting: {
      usageOutputTokens:
        primaryOutput,

      modelUsageOutputTokens:
        secondaryOutput,

      deltaTokens:
        observedDelta,

      relation:
        outputRelation,
    },

    usage: {
      input: diagnosticCount(
        usage.input_tokens
      ),

      output: diagnosticCount(
        usage.output_tokens
      ),

      reasoning: diagnosticCount(
        details.thinking_tokens
      ),

      cacheRead: diagnosticCount(
        usage.cache_read_input_tokens
      ),

      cacheWrite: diagnosticCount(
        usage.cache_creation_input_tokens
      ),
    },
  };
}

export class ClaudeResultError extends Error {
  readonly diagnostic:
    ReturnType<typeof claudeFailureDiagnostic>;

  constructor(
    events: readonly EventObject[],
    exit: number | null
  ) {
    const diagnostic =
      claudeFailureDiagnostic(events, exit);

    super(diagnostic.code);

    this.name = "ClaudeResultError";
    this.diagnostic = diagnostic;
  }
}

function assertRetryMetadata(
  value: unknown,
  depth = 0
): void {
  assert(depth <= 32, "TRANSPORT_METADATA_DEPTH");

  if (value === null || typeof value !== "object") {
    return;
  }

  if (Array.isArray(value)) {
    for (const x of value) {
      assertRetryMetadata(x, depth + 1);
    }

    return;
  }

  for (const [key, child] of Object.entries(value)) {
    const k = normalized(key);

    if (
      k === "apierrorstatus" ||
      k === "errorstatus"
    ) {
      assert(
        isRetryStatus(child),
        "TRANSPORT_PERMANENT_STATUS"
      );
    }

    if (
      (k === "status" || k === "statuscode") &&
      typeof child === "number"
    ) {
      assert(
        isRetryStatus(child),
        "TRANSPORT_PERMANENT_STATUS"
      );
    }

    if (k === "permissiondenials") {
      assert(
        Array.isArray(child) &&
        child.length === 0,
        "TRANSPORT_PERMISSION_DENIAL"
      );
    }

    if (k === "safetystops") {
      assert.equal(
        child,
        0,
        "TRANSPORT_SAFETY_STOP"
      );
    }

    if (
      [
        "command",
        "commands",
        "commandexecution",
        "tool",
        "toolcalls",
        "functioncall",
        "functioncalls",
        "filechanges",
        "websearch",
        "webfetch",
        "subagents",
        "collabtoolcall",
        "dynamictoolcall",
      ].includes(k)
    ) {
      throw Error("TRANSPORT_EXECUTION_PAYLOAD");
    }

    if (
      [
        "type",
        "subtype",
        "code",
        "errorcode",
      ].includes(k) &&
      typeof child === "string"
    ) {
      const tag = child
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");

      assert(
        !/(?:authentication|unauthorized|forbidden|invalidapikey|permissiondenied|invalidrequest|notfound|accessdenied|billingerror|insufficientquota|policyviolation|safetystop|modelmismatch|modelfallback|tooluse|toolcall|toolresult|commandexecution|functioncall|filechange|websearch|webfetch|computeruse|imagegeneration|subagent)/
          .test(tag),
        "TRANSPORT_PERMANENT_OR_EXECUTION"
      );
    }

    assertRetryMetadata(child, depth + 1);
  }
}

function validRetryDescriptor(
  value: unknown
): boolean {
  // 某些版本只提供普通枚举，另一些提供错误对象。
  if (value === undefined || value === null) {
    return true;
  }

  const tag = isObject(value)
    ? value.type
    : value;

  if (typeof tag !== "string") {
    return false;
  }

  return [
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
  ].includes(tag);
}

const CONTINUATION_TRANSPORT_TAGS = new Set([
  "connection_failed",
  "request_timeout",
  "stream_idle_timeout",
  "no_response",
  "timed_out",
  "rate_limited",
  "overloaded",
  "server_error",
  "response_ended",
]);

function validContinuationDescriptor(
  value: unknown
): boolean {
  if (validRetryDescriptor(value)) {
    return true;
  }

  const tag = isObject(value)
    ? value.type
    : value;

  return (
    typeof tag === "string" &&
    CONTINUATION_TRANSPORT_TAGS.has(tag)
  );
}

function continuationDescriptorTag(
  value: unknown
): string | undefined {
  const tag = isObject(value)
    ? value.type
    : value;

  return typeof tag === "string"
    ? tag
    : undefined;
}

interface ClaudeRoundBuffer {
  boundary: ClaudeTurnEvidence["boundary"];

  id: string | null;

  texts: string[];

  thinkingBlocks: number;
}

interface ContinuationDecoded {
  rawText: string;

  usage: Record<string, number>;

  telemetry: TelemetryCounts;

  cli: ClaudeCliEvidence;

  exitCode: 0 | 1;

  finish: "max_tokens";
}

function messageIdDigest(id: string): string {
  return createHash("sha256")
    .update(id, "utf8")
    .digest("hex");
}

/**
 * 续写路径额外限制结构化工具、命令、权限及模型漂移字段。
 * 不检查自然语言中的工具名称。
 */
function assertContinuationMetadata(
  value: unknown,
  depth = 0
): void {
  assert(
    depth <= 32,
    "CLAUDE_CONTINUATION_DEPTH"
  );

  if (value === null || typeof value !== "object") {
    return;
  }

  if (Array.isArray(value)) {
    for (const child of value) {
      assertContinuationMetadata(child, depth + 1);
    }

    return;
  }

  for (const [key, child] of Object.entries(value)) {
    const k = normalized(key);

    if (
      [
        "command",
        "commands",
        "commandexecution",
        "tool",
        "toolcalls",
        "functioncall",
        "functioncalls",
        "filechanges",
        "websearch",
        "webfetch",
        "subagents",
        "collabtoolcall",
        "dynamictoolcall",
      ].includes(k)
    ) {
      throw Error("CLAUDE_CONTINUATION_TOOL_PAYLOAD");
    }

    if (k === "permissiondenials") {
      assert(
        Array.isArray(child) &&
        child.length === 0,
        "CLAUDE_PERMISSION_DENIAL"
      );
    }

    if (k === "safetystops") {
      assert.equal(
        child,
        0,
        "CLAUDE_SAFETY_STOP"
      );
    }

    if (
      [
        "type",
        "subtype",
        "kind",
        "event",
        "code",
        "errorcode",
      ].includes(k) &&
      typeof child === "string"
    ) {
      const tag = normalized(child);

      assert(
        !/(?:commandexecution|toolcall|tooluse|toolresult|functioncall|filechange|websearch|webfetch|subagent|computeruse|imagegeneration|modelfallback|modelmismatch|permissiondenied|safetystop)/
          .test(tag),
        "CLAUDE_CONTINUATION_TOOL_EVENT"
      );
    }

    assertContinuationMetadata(
      child,
      depth + 1
    );
  }
}

function assertSyntheticUser(
  e: EventObject
): void {
  assert(
    e.isSynthetic === true &&
    e.parent_tool_use_id === null &&
    isObject(e.message) &&
    e.message.role === "user",
    "CLAUDE_CONTINUATION_USER"
  );

  const content = e.message.content;

  assert(
    Array.isArray(content) &&
    content.length > 0 &&
    content.every(c =>
      isObject(c) &&
      c.type === "text" &&
      typeof c.text === "string" &&
      c.text.trim().length > 0 &&
      Object.keys(c).every(
        key => key === "type" || key === "text"
      )
    ),
    "CLAUDE_CONTINUATION_USER_CONTENT"
  );
}

function readContinuationUsage(
  last: EventObject,
  model: string
): Record<string, number> {
  const map = last.modelUsage;
  const u = last.usage;

  assert(
    isObject(map) &&
    Object.keys(map).length === 1 &&
    Object.hasOwn(map, model),
    "CLAUDE_MODEL"
  );

  const m = map[model];

  assert(
    isObject(m) &&
    m.canonicalModel === model,
    "CLAUDE_MODEL"
  );

  assert(isObject(u), "CLAUDE_USAGE");

  if (u.server_tool_use !== undefined) {
    assert(
      isObject(u.server_tool_use) &&
      allZero(u.server_tool_use),
      "CLAUDE_SERVER_TOOL"
    );
  }

  assert(
    (m.webSearchRequests ?? 0) === 0 &&
    (m.webFetchRequests ?? 0) === 0,
    "CLAUDE_SERVER_TOOL"
  );

  const input = u.input_tokens;
  const output = u.output_tokens;
  const cacheRead = u.cache_read_input_tokens;
  const cacheWrite = u.cache_creation_input_tokens;
  const reasoning = m.thinkingTokens;

  assert(
    isCount(input) &&
    isCount(output) &&
    isCount(cacheRead) &&
    isCount(cacheWrite) &&
    isCount(reasoning),
    "CLAUDE_CONTINUATION_USAGE"
  );

  if (u.output_tokens_details !== undefined) {
    assert(
      isObject(u.output_tokens_details),
      "CLAUDE_USAGE_DETAILS"
    );

    const n =
      u.output_tokens_details.thinking_tokens;

    if (n !== undefined) {
      assert.equal(
        n,
        reasoning,
        "CLAUDE_THINKING_USAGE_MISMATCH"
      );
    }
  }

  // CLI 的 modelUsage 可能包含流提前结束时的
  // 输出字节估算补偿。两轨必须分别保留。
  //
  // 计数差额不能用于推断 api_retry 次数，
  // 也不能决定候选是否有效。
  readClaudeOutput(
    output,
    m.outputTokens
  );

  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
  };
}

/**
 * 仅识别两个已有依据的全空形态。
 *
 * 1. 两轮均没有真实 assistant，
 *    一个合成 user，正常空结果结束。
 *
 * 2. 两至三轮均没有真实 assistant，
 *    一个合成 user，随后显式 empty_completion。
 *
 * 返回 true 仍须经过完整会话、模型、工具、
 * 用户帧结构、原生用量与错误消息绑定检查。
 */
function isUnemittedContinuationShape(
  events: readonly EventObject[],

  init: EventObject,

  last: EventObject,

  terminal: ClaudeTerminal,

  reportedTurns: number
): boolean {
  const body = events.filter(e => {
    if (e === init || e === last) {
      return false;
    }

    if (
      e.type === "system" &&
      (
        e.subtype === "hook_started" ||
        e.subtype === "hook_response" ||
        e.subtype === "status" ||
        e.subtype === "ui_invalidate"
      )
    ) {
      return false;
    }

    return true;
  });

  const user = body[0];

  if (
    !user ||
    user.type !== "user" ||
    user.isSynthetic !== true ||
    user.parent_tool_use_id !== null
  ) {
    return false;
  }

  if (terminal === "end_turn") {
    return (
      reportedTurns === 2 &&

      body.length === 1 &&

      last.is_error === false &&
      last.stop_reason === "end_turn" &&

      last.result === "" &&

      last.api_error == null &&
      last.api_error_status == null &&

      (
        last.terminal_reason === undefined ||
        last.terminal_reason === "completed"
      )
    );
  }

  if (terminal !== "empty_completion") {
    return false;
  }

  const synthetic = body[1];

  if (
    body.length !== 2 ||

    !synthetic ||

    synthetic.type !== "assistant" ||

    synthetic.is_api_error_message !== true ||

    synthetic.api_error !== "empty_completion" ||

    !isObject(synthetic.message) ||

    synthetic.message.model !== "<synthetic>"
  ) {
    return false;
  }

  return (
    (
      reportedTurns === 2 ||
      reportedTurns === 3
    ) &&

    last.is_error === true &&

    last.api_error === "empty_completion" &&

    last.stop_reason === "stop_sequence" &&

    last.api_error_status == null
  );
}

/**
 * 严格隔离 CLI 的自动续写。
 *
 * 返回值只能作为首轮失效候选存档。
 * 不拼接不同 message.id 的文本。
 * 不保存续写正文、合成 user 正文或合成 API 错误正文。
 */
export function decodeClaudeContinuation(
  events: readonly EventObject[],
  exit: number | null,
  model: string
): ContinuationDecoded {
  const last = events.at(-1);

  assert(
    last &&
    last.type === "result" &&
    last.subtype === "success" &&
    events.filter(e => e.type === "result").length === 1,
    "CLAUDE_CONTINUATION_RESULT"
  );

  const n = last.num_turns;

  assert(
    isCount(n) &&
    n >= 2 &&
    n <= TRANSPORT_POLICY.claudeMaxReportedTurns,
    "CLAUDE_CONTINUATION_TURNS"
  );

  assert(
    Array.isArray(last.permission_denials) &&
    last.permission_denials.length === 0,
    "CLAUDE_PERMISSION_DENIAL"
  );

  assert.equal(
    last.safety_stops ?? 0,
    0,
    "CLAUDE_SAFETY_STOP"
  );

  const error = last.is_error;

  assert(
    error === true || error === false,
    "CLAUDE_RESULT_ERROR_FLAG"
  );

  assert(
    error ? exit === 1 : exit === 0,
    "CLAUDE_CONTINUATION_EXIT"
  );

  let terminal: ClaudeTerminal;

  let stopReason:
    ClaudeCliEvidence["stopReason"];

  let status: RetryStatus = null;

  if (!error) {
    assert(
      last.stop_reason === "end_turn" ||
      last.stop_reason === "max_tokens",
      "CLAUDE_CONTINUATION_STOP"
    );

    assert(
      last.api_error == null &&
      last.api_error_status == null &&
      last.terminal_reason !== "api_error",
      "CLAUDE_CONTINUATION_SUCCESS_CONFLICT"
    );

    terminal = last.stop_reason;
    stopReason = last.stop_reason;
  } else {
    assert.equal(
      last.stop_reason,
      "stop_sequence",
      "CLAUDE_CONTINUATION_ERROR_STOP"
    );

    stopReason = "stop_sequence";

    if (last.api_error === "max_output_tokens") {
      assert(
        n === 4 &&
        last.api_error_status === null &&
        last.terminal_reason === "api_error",
        "CLAUDE_OUTPUT_EXHAUSTION"
      );

      terminal = "max_output_tokens";
    } else if (last.api_error === "empty_completion") {
      assert(
        (n === 2 || n === 3) &&
        last.api_error_status == null &&
        (
          last.terminal_reason == null ||
          last.terminal_reason === "api_error"
        ),
        "CLAUDE_EMPTY_EXHAUSTION"
      );

      terminal = "empty_completion";
    } else {
      assert(
        Object.hasOwn(last, "api_error_status") &&
        isRetryStatus(last.api_error_status) &&
        validContinuationDescriptor(last.api_error) &&
        (
          last.terminal_reason == null ||
          last.terminal_reason === "api_error"
        ),
        "CLAUDE_CONTINUATION_UNKNOWN_FAILURE"
      );

      terminal = "continuation_transport";

      status = last.api_error_status;

      if (
        continuationDescriptorTag(
          last.api_error
        ) === "connection_failed"
      ) {
        assert(
          status === null &&
          last.terminal_reason === "api_error",

          "CLAUDE_CONNECTION_TERMINAL_BINDING"
        );
      }
    }
  }

  const initializers = events.filter(e =>
    e.type === "system" &&
    e.subtype === "init"
  );

  assert.equal(
    initializers.length,
    1,
    "CLAUDE_INIT_COUNT"
  );

  const init = initializers[0]!;

  assert(
    init.model === model &&
    Array.isArray(init.tools) &&
    init.tools.length === 0 &&
    Array.isArray(init.mcp_servers) &&
    init.mcp_servers.length === 0,
    "CLAUDE_CONFIGURATION"
  );

  assert(
    typeof init.session_id === "string" &&
    init.session_id.length > 0 &&
    events.every(e =>
      e.session_id === init.session_id
    ),
    "CLAUDE_SESSION"
  );

  const usage = readContinuationUsage(
    last,
    model
  );

  const unemitted =
    isUnemittedContinuationShape(
      events,
      init,
      last,
      terminal,
      n
    );

  if (unemitted) {
    assert(
      isCount(usage.output) &&
      isCount(usage.reasoning) &&
      usage.output === usage.reasoning,

      "CLAUDE_UNEMITTED_VISIBLE_OUTPUT_RISK"
    );
  }

  const telemetry = emptyTelemetry();

  const rounds: ClaudeRoundBuffer[] = [];

  const seenIds = new Set<string>();

  let initialized = false;

  let syntheticErrors = 0;

  let syntheticText = "";

  let retryTail: RetryPulse[] = [];

  function beginRound(
    boundary: ClaudeTurnEvidence["boundary"],
    id: string | null
  ): ClaudeRoundBuffer {
    assert(
      rounds.length < n,
      "CLAUDE_CONTINUATION_EXTRA_TURN"
    );

    if (id !== null) {
      assert(
        !seenIds.has(id),
        "CLAUDE_CONTINUATION_REUSED_ID"
      );

      seenIds.add(id);
    }

    const round: ClaudeRoundBuffer = {
      boundary,
      id,

      texts: [],

      thinkingBlocks: 0,
    };

    rounds.push(round);

    retryTail = [];

    return round;
  }

  for (const [i, e] of events.entries()) {
    assertNoExecution(e);

    assertContinuationMetadata(e);

    if (terminal === "continuation_transport") {
      assertRetryMetadata(e);
    }

    if (e === init) {
      initialized = true;
      continue;
    }

    if (e === last) continue;

    if (e.type === "user") {
      if (unemitted) {
        assert(
          initialized &&
          syntheticErrors === 0 &&
          rounds.length === 0,

          "CLAUDE_UNEMITTED_USER_ORDER"
        );

        assertSyntheticUser(e);

        // 第一轮没有 emitted assistant。
        // 保留“无消息 ID”的事实，禁止生成虚构 ID。
        beginRound("first", null);

        // 唯一真实观察到的合成 user 切换。
        beginRound("synthetic_user", null);

        continue;
      }

      assert(
        initialized &&
        syntheticErrors === 0 &&
        rounds.length > 0 &&
        rounds.at(-1)!.id !== null,

        "CLAUDE_CONTINUATION_USER_ORDER"
      );

      assertSyntheticUser(e);

      beginRound("synthetic_user", null);

      continue;
    }

    if (
      e.type === "system" &&
      e.subtype === "thinking_tokens"
    ) {
      assert(
        initialized &&
        syntheticErrors === 0,
        "CLAUDE_CONTINUATION_PROGRESS_ORDER"
      );

      retryTail = [];
    }

    if (
      e.type === "system" &&
      e.subtype === "api_retry"
    ) {
      assert(
        initialized &&
        syntheticErrors === 0,
        "CLAUDE_CONTINUATION_RETRY_ORDER"
      );

      if (terminal === "continuation_transport") {
        assert(
          Object.hasOwn(e, "error_status") &&
          isRetryStatus(e.error_status) &&
          isCount(e.attempt) &&
          e.attempt >= 1 &&
          e.attempt <=
            TRANSPORT_POLICY.claudeExhaustionRetries &&
          e.max_retries ===
            TRANSPORT_POLICY.claudeExhaustionRetries &&
          validRetryDescriptor(e.error),
          "CLAUDE_CONTINUATION_RETRY_METADATA"
        );

        if (e.attempt === 1) {
          retryTail = [];
        }

        assert.equal(
          e.attempt,
          retryTail.length + 1,
          "CLAUDE_CONTINUATION_RETRY_SEQUENCE"
        );

        retryTail.push({
          attempt: e.attempt,
          maxRetries: e.max_retries,
          status: e.error_status,
        });
      }
    }

    if (acceptTelemetry(e, telemetry)) {
      continue;
    }

    if (e.type !== "assistant") {
      throw eventError(e, i);
    }

    assert(
      initialized &&
      e.parent_tool_use_id == null,
      "CLAUDE_CONTINUATION_ASSISTANT_ORDER"
    );

    const m = e.message;

    assert(
      isObject(m) &&
      Array.isArray(m.content) &&
      (
        m.role === undefined ||
        m.role === "assistant"
      ),
      "CLAUDE_CONTENT_SCHEMA"
    );

    if (e.is_api_error_message === true) {
      assert(
        error &&
        syntheticErrors === 0 &&
        rounds.length >= 1 &&
        m.model === "<synthetic>" &&
        m.content.length > 0 &&
        m.content.every(c =>
          isObject(c) &&
          c.type === "text" &&
          typeof c.text === "string"
        ),
        "CLAUDE_CONTINUATION_SYNTHETIC"
      );

      if (terminal === "max_output_tokens") {
        assert(
          e.error === "max_output_tokens" &&
          e.api_error === "max_output_tokens" &&
          isObject(e.api_error_params) &&
          e.api_error_params.cut === "output_limit",
          "CLAUDE_OUTPUT_ERROR_EVIDENCE"
        );
      } else if (terminal === "empty_completion") {
        assert(
          (
            e.error === undefined ||
            e.error === "empty_completion"
          ) &&
          (
            e.api_error === undefined ||
            e.api_error === "empty_completion"
          ),
          "CLAUDE_EMPTY_ERROR_EVIDENCE"
        );
      } else {
        assert(
          validContinuationDescriptor(e.error) &&
          validContinuationDescriptor(e.api_error),

          "CLAUDE_CONTINUATION_ERROR_DESCRIPTOR"
        );

        const terminalTag =
          continuationDescriptorTag(last.api_error);

        const frameTag =
          continuationDescriptorTag(e.api_error);

        if (
          terminalTag !== undefined &&
          frameTag !== undefined
        ) {
          assert.equal(
            frameTag,
            terminalTag,

            "CLAUDE_CONTINUATION_ERROR_MISMATCH"
          );
        }

        if (terminalTag === "connection_failed") {
          assert(
            e.error === "server_error" &&
            e.api_error === "connection_failed" &&

            (
              e.api_error_status === undefined ||
              e.api_error_status === null
            ),

            "CLAUDE_CONNECTION_FRAME_BINDING"
          );
        }
      }

      syntheticText = m.content
        .map(c => String(c.text))
        .join("");

      syntheticErrors++;

      continue;
    }

    assert(
      syntheticErrors === 0 &&
      e.isSynthetic !== true &&
      m.model === model,
      "CLAUDE_MODEL_ASSISTANT"
    );

    assert(
      m.stop_reason == null ||
      m.stop_reason === "end_turn" ||
      m.stop_reason === "max_tokens",
      "CLAUDE_CONTINUATION_ASSISTANT_STOP"
    );

    const id = m.id;

    assert(
      typeof id === "string" &&
      id.trim().length > 0,
      "CLAUDE_CONTINUATION_MESSAGE_ID"
    );

    let current = rounds.at(-1);

    if (!current) {
      current = beginRound("first", id);
    } else if (current.id === null) {
      assert(
        !seenIds.has(id),
        "CLAUDE_CONTINUATION_REUSED_ID"
      );

      current.id = id;

      seenIds.add(id);
    } else if (current.id !== id) {
      current = beginRound("message_id", id);
    }

    // 已观测到模型活动，之前的重试不再是末段耗尽证据。
    retryTail = [];

    for (const block of m.content) {
      assert(
        isObject(block),
        "CLAUDE_CONTENT_BLOCK"
      );

      if (
        block.type === "thinking" ||
        block.type === "redacted_thinking"
      ) {
        current.thinkingBlocks++;

        assert(
          Number.isSafeInteger(
            current.thinkingBlocks
          ),

          "CLAUDE_THINKING_BLOCK_OVERFLOW"
        );

        continue;
      }

      if (block.type !== "text") {
        throw Error(
          "CLAUDE_TOOL_OR_BLOCK_" +
          safeTag(block.type)
        );
      }

      assert(
        typeof block.text === "string",
        "CLAUDE_TEXT_TYPE"
      );

      current.texts.push(block.text);
    }
  }

  if (unemitted) {
    assert(
      initialized &&

      rounds.length === 2 &&

      rounds.every(round =>
        round.id === null &&
        round.texts.length === 0 &&
        round.thinkingBlocks === 0
      ) &&

      telemetry.thinking === 0 &&
      telemetry.apiRetry === 0 &&

      (
        (
          terminal === "end_turn" &&
          n === 2 &&
          syntheticErrors === 0
        ) ||

        (
          terminal === "empty_completion" &&
          (n === 2 || n === 3) &&
          syntheticErrors === 1
        )
      ),

      "CLAUDE_UNEMITTED_TURN_COUNT"
    );
  } else {
    assert(
      initialized &&
      rounds.length === n &&
      rounds[0]!.id !== null,

      "CLAUDE_CONTINUATION_TURN_COUNT"
    );
  }

  const firstRound = rounds[0]!;
  const finalRound = rounds.at(-1)!;

  const rawText = firstRound.texts.join("");

  const finalText = finalRound.texts.join("");

  let resultBinding:
    ClaudeCliEvidence["resultBinding"];

  if (!error) {
    assert(
      syntheticErrors === 0 &&
      (
        finalRound.id !== null ||
        unemitted
      ),

      "CLAUDE_CONTINUATION_FINAL_MESSAGE"
    );

    if (finalRound.texts.length === 0) {
      const truncatedEmpty =
        terminal === "max_tokens" &&

        (
          last.result === "" ||
          last.result === null ||
          last.result === undefined
        );

      const thinkingOnlyEnd =
        terminal === "end_turn" &&
        n >= 2 &&

        finalRound.id !== null &&

        finalRound.thinkingBlocks > 0 &&

        last.result === "" &&

        last.terminal_reason === "completed";

      const unemittedEnd =
        unemitted &&

        terminal === "end_turn" &&

        n === 2 &&

        last.result === "";

      assert(
        truncatedEmpty ||
        thinkingOnlyEnd ||
        unemittedEnd,

        "CLAUDE_CONTINUATION_FINAL_TEXT_MISSING"
      );

      resultBinding = "empty";
    } else {
      assert(
        typeof last.result === "string" &&
        last.result.trim() === finalText.trim(),

        "CLAUDE_CONTINUATION_RESULT_MISMATCH"
      );

      resultBinding = "last_turn";
    }
  } else {
    if (terminal === "max_output_tokens") {
      assert.equal(
        syntheticErrors,
        1,
        "CLAUDE_OUTPUT_ERROR_COUNT"
      );
    }

    if (
      last.result === "" ||
      last.result === null ||
      last.result === undefined
    ) {
      resultBinding = "empty";
    } else {
      assert(
        syntheticErrors === 1 &&
        syntheticText.length > 0 &&
        typeof last.result === "string" &&
        last.result === syntheticText,
        "CLAUDE_CONTINUATION_UNBOUND_ERROR_TEXT"
      );

      resultBinding = "synthetic_echo";
    }
  }

  if (terminal === "continuation_transport") {
    const tag =
      continuationDescriptorTag(last.api_error);

    if (
      tag !== undefined &&
      CONTINUATION_TRANSPORT_TAGS.has(tag)
    ) {
      assert(
        syntheticErrors === 1 &&
        resultBinding === "synthetic_echo",

        "CLAUDE_CONTINUATION_TRANSPORT_ECHO"
      );
    }

    const required =
      TRANSPORT_POLICY.claudeExhaustionRetries;

    assert(
      retryTail.length === required &&
      hasExhaustedRetries(retryTail, required) &&
      (
        finalRound.id !== null ||
        finalRound.boundary === "synthetic_user"
      ),
      "CLAUDE_CONTINUATION_TRANSPORT_UNPROVEN"
    );
  }

  if (firstRound.texts.length === 0) {
    telemetry.zeroTextTruncations = 1;
  }

  const cli: ClaudeCliEvidence = {
    cliTurns: n,

    terminal,
    stopReason,

    isError: error,

    apiErrorStatus: status,

    syntheticErrors,

    resultBinding,

    retryTail:
      terminal === "continuation_transport"
        ? retryTail
        : [],

    turns: rounds.map(round => ({
      boundary: round.boundary,

      messageIdSha256:
        round.id === null
          ? null
          : messageIdDigest(round.id),

      textBlocks: round.texts.length,
      thinkingBlocks: round.thinkingBlocks,

      utf8Bytes: Buffer.byteLength(
        round.texts.join(""),
        "utf8"
      ),
    })),
  };

  const decoded: ContinuationDecoded = {
    rawText,
    usage,
    telemetry,
    cli,

    exitCode: error ? 1 : 0,

    // 兼容旧账本的失效标记。
    finish: "max_tokens",
  };

  assertCliOutcome(
    "claude",
    rawText,
    decoded
  );

  return decoded;
}

function readFailureTag(
  value: unknown
): ClaudeFailureTag | null {
  if (
    value === undefined ||
    value === null
  ) {
    return null;
  }

  const tag = isObject(value)
    ? value.type
    : value;

  assert(
    isClaudeFailureTag(tag),

    "CLAUDE_FAILURE_DESCRIPTOR"
  );

  return tag;
}

function readFailurePulse(
  e: EventObject
): RetryPulse {
  const max = e.max_retries;

  const attempt = e.attempt;

  assert(
    Object.hasOwn(e, "error_status") &&

    isRetryStatus(e.error_status) &&

    isCount(max) &&
    max >= 1 &&
    max <= TRANSPORT_POLICY.claudeExhaustionRetries &&

    isCount(attempt) &&
    attempt >= 1 &&
    attempt <= max &&

    validRetryDescriptor(e.error),

    "CLAUDE_RETRY_PULSE_INVALID"
  );

  return {
    attempt,

    maxRetries: max,

    status: e.error_status,
  };
}

export function classifyClaudeFailure(
  events: readonly EventObject[],

  exit: number | null,

  model: string
):
  | BeforeGenerationError
  | ClaudeStreamLostError
  | null {
  try {
    const last = events.at(-1);

    if (
      exit !== 1 ||

      !last ||

      last.type !== "result" ||

      last.subtype !== "success" ||

      last.is_error !== true ||

      last.stop_reason !== "stop_sequence" ||

      last.num_turns !== 1 ||

      last.safety_stops !== 0 ||

      !Array.isArray(last.permission_denials) ||

      last.permission_denials.length !== 0 ||

      !Object.hasOwn(last, "api_error_status") ||

      !isRetryStatus(last.api_error_status)
    ) {
      return null;
    }

    if (
      events.filter(e =>
        e.type === "result"
      ).length !== 1
    ) {
      return null;
    }

    // 续写、上限截断及空回复严禁进入传输恢复。
    if (events.some(e => {
      const params =
        isObject(e.api_error_params)
          ? e.api_error_params
          : undefined;

      return (
        e.type === "user" ||

        e.api_error === "max_output_tokens" ||
        e.api_error === "empty_completion" ||

        e.error === "max_output_tokens" ||
        e.error === "empty_completion" ||

        params?.cut === "output_limit"
      );
    })) {
      return null;
    }

    if (
      last.terminal_reason !== undefined &&
      last.terminal_reason !== null &&
      last.terminal_reason !== "api_error"
    ) {
      return null;
    }

    const terminalApiError =
      readFailureTag(last.api_error);

    const status = last.api_error_status;

    if (
      terminalApiError === "unexpected_response"
    ) {
      // E3a 的低重试耗尽形态目前不具备恢复资格。
      return null;
    }

    const initializers = events.filter(e =>
      e.type === "system" &&
      e.subtype === "init"
    );

    if (initializers.length !== 1) {
      return null;
    }

    const init = initializers[0]!;

    if (
      init.model !== model ||

      typeof init.session_id !== "string" ||

      !init.session_id ||

      !Array.isArray(init.tools) ||
      init.tools.length !== 0 ||

      !Array.isArray(init.mcp_servers) ||
      init.mcp_servers.length !== 0 ||

      !events.every(e =>
        e.session_id === init.session_id
      )
    ) {
      return null;
    }

    const usage = last.usage;

    if (
      !isObject(usage) ||

      !isObject(usage.output_tokens_details) ||

      !isObject(usage.server_tool_use) ||

      usage.server_tool_use.web_search_requests !== 0 ||

      usage.server_tool_use.web_fetch_requests !== 0 ||

      !allZero(usage.server_tool_use)
    ) {
      return null;
    }

    const input = usage.input_tokens;

    const output = usage.output_tokens;

    const reasoning =
      usage.output_tokens_details.thinking_tokens;

    const cacheRead =
      usage.cache_read_input_tokens;

    const cacheWrite =
      usage.cache_creation_input_tokens;

    if (
      !isCount(input) ||

      !isCount(output) ||

      !isCount(reasoning) ||

      !isCount(cacheRead) ||

      !isCount(cacheWrite) ||

      output < reasoning
    ) {
      return null;
    }

    const usageMap = last.modelUsage;

    if (!isObject(usageMap)) {
      return null;
    }

    const models = Object.keys(usageMap);

    let modelUsage:
      | "empty"
      | "requested" = "empty";

    let modelOutput:
      number | undefined;

    if (models.length > 0) {
      if (
        models.length !== 1 ||
        models[0] !== model
      ) {
        return null;
      }

      const m = usageMap[model];

      if (
        !isObject(m) ||

        m.canonicalModel !== model ||

        m.thinkingTokens !== reasoning ||

        (m.webSearchRequests ?? 0) !== 0 ||

        (m.webFetchRequests ?? 0) !== 0
      ) {
        return null;
      }

      const secondary =
        readClaudeOutput(
          output,
          m.outputTokens
        );

      modelOutput =
        secondary.modelUsageOutputTokens ??
        undefined;

      modelUsage = "requested";
    }

    const accounting =
      readClaudeOutput(
        output,
        modelOutput
      );

    const telemetry =
      emptyTelemetry();

    const trace: RetryPulse[] = [];

    let initialized = false;

    let retriesAfterProgress = 0;

    let thinkingBlocks = 0;

    let syntheticMessages = 0;

    let syntheticText = "";

    let syntheticApiError:
      ClaudeFailureTag | null = null;

    for (const e of events) {
      // 覆盖 init、result、系统遥测及全部 assistant。
      assertNoExecution(e);

      assertRetryMetadata(e);

      assertContinuationMetadata(e);

      if (e === init) {
        initialized = true;

        continue;
      }

      if (e === last) {
        continue;
      }

      if (e.type === "assistant") {
        if (!initialized) {
          return null;
        }

        const m = e.message;

        if (
          !isObject(m) ||

          !Array.isArray(m.content) ||

          e.parent_tool_use_id != null ||

          (
            m.role !== undefined &&
            m.role !== "assistant"
          )
        ) {
          return null;
        }

        if (e.is_api_error_message === true) {
          if (
            m.model !== "<synthetic>" ||

            syntheticMessages !== 0 ||

            m.content.length === 0 ||

            !m.content.every(c =>
              isObject(c) &&

              c.type === "text" &&

              typeof c.text === "string"
            )
          ) {
            return null;
          }

          syntheticApiError =
            readFailureTag(e.api_error);

          if (
            !validContinuationDescriptor(
              e.error
            )
          ) {
            return null;
          }

          syntheticMessages++;

          syntheticText = m.content
            .map(c => String(c.text))
            .join("");

          continue;
        }

        // 只允许目标模型的真实思考块。
        // 任意真实文本块，即使为空字符串，也拒绝重采。
        if (
          syntheticMessages !== 0 ||

          e.isSynthetic === true ||

          m.model !== model ||

          m.stop_reason != null ||

          m.content.length === 0
        ) {
          return null;
        }

        for (const c of m.content) {
          if (
            !isObject(c) ||

            (
              c.type !== "thinking" &&
              c.type !== "redacted_thinking"
            )
          ) {
            return null;
          }

          thinkingBlocks++;
        }

        retriesAfterProgress = 0;

        continue;
      }

      if (
        e.type === "system" &&
        e.subtype === "api_retry"
      ) {
        if (
          !initialized ||
          syntheticMessages !== 0
        ) {
          return null;
        }

        trace.push(
          readFailurePulse(e)
        );

        if (
          trace.length >
            TRANSPORT_POLICY.claudeExhaustionRetries
        ) {
          return null;
        }

        retriesAfterProgress++;
      }

      if (
        e.type === "system" &&
        e.subtype === "thinking_tokens"
      ) {
        if (
          !initialized ||
          syntheticMessages !== 0
        ) {
          return null;
        }

        // 保留真实观测值，不能在判定耗尽后修正为预算上限。
        retriesAfterProgress = 0;
      }

      if (
        e.type === "system" &&

        ![
          "api_retry",
          "thinking_tokens",
          "status",
          "ui_invalidate",
          "hook_started",
          "hook_response",
        ].includes(
          typeof e.subtype === "string"
            ? e.subtype
            : ""
        )
      ) {
        return null;
      }

      if (!acceptTelemetry(e, telemetry)) {
        return null;
      }
    }

    if (
      !initialized ||

      trace.length !== telemetry.apiRetry
    ) {
      return null;
    }

    let resultBinding:
      | "empty"
      | "synthetic_echo";

    if (
      last.result === undefined ||

      last.result === null ||

      last.result === ""
    ) {
      resultBinding = "empty";
    } else if (
      syntheticMessages === 1 &&

      syntheticText.length > 0 &&

      typeof last.result === "string" &&

      last.result === syntheticText
    ) {
      resultBinding = "synthetic_echo";
    } else {
      return null;
    }

    const zeroObserved =
      input === 0 &&
      output === 0 &&
      reasoning === 0 &&
      cacheRead === 0 &&
      cacheWrite === 0 &&
      telemetry.thinking === 0 &&
      thinkingBlocks === 0;

    const base: Omit<
      ClaudeRetryProof,
      "profile"
    > = {
      reason: zeroObserved
        ? "CLAUDE_PREGEN_TRANSIENT"
        : "CLAUDE_TRANSPORT_STREAM_LOST",

      cliTurns: 1,

      userFrames: 0,

      exitCode: 1,

      stopReason: "stop_sequence",

      status,

      terminalApiError,

      syntheticApiError,

      internalApiRetries:
        telemetry.apiRetry,

      retryTrace: trace,

      retriesAfterProgress,

      modelUsage,

      resultBinding,

      syntheticMessages,

      realTextBlocks: 0,

      discardedThinkingEvents:
        telemetry.thinking,

      discardedThinkingBlocks:
        thinkingBlocks,

      discardedInputTokens:
        input,

      discardedOutputTokens:
        output,

      discardedReasoningTokens:
        reasoning,

      discardedCacheReadTokens:
        cacheRead,

      discardedCacheWriteTokens:
        cacheWrite,

      discardedModelOutputTokens:
        accounting.modelUsageOutputTokens,

      discardedModelDeltaTokens:
        accounting.deltaTokens,
    };

    const proof: ClaudeRetryProof = {
      ...base,

      profile:
        deriveRetryProfile(base),
    };

    assertRetryProof(
      proof,
      "claude"
    );

    return zeroObserved
      ? new BeforeGenerationError(proof)
      : new ClaudeStreamLostError(proof);
  } catch {
    return null;
  }
}

/**
 * 保留原接口，避免其他调用方将流式失败
 * 误归类为生成前失败。
 */
export function classifyPreGeneration(
  events: EventObject[],
  exit: number | null,
  model: string
): BeforeGenerationError | null {
  const failure = classifyClaudeFailure(
    events,
    exit,
    model
  );

  return failure instanceof BeforeGenerationError
    ? failure
    : null;
}

export interface TransportFailureNotice {
  attempt: number;

  decision:
    | "RETRY"
    | "EXHAUSTED"
    | "CANCELLED";

  delayMs: number | null;

  attemptMs: number;

  proof: RetryProof;
}

export async function boundedTransport<T>(
  attempt: () => Promise<T>,

  cancelled: () => boolean = () => false,

  pause: (ms: number) => Promise<void> =
    ms => new Promise<void>(
      resolve => setTimeout(resolve, ms)
    ),

  provider: Provider3D = "claude",

  onFailure: (
    notice: TransportFailureNotice
  ) => void = () => {}
): Promise<{
  value: T;
  retries: RetryEvidence[];
}> {
  const retries: RetryEvidence[] = [];

  while (true) {
    assert(!cancelled(), "BATCH_ABORTED");

    const started = monotonicMs();

    try {
      const value = await attempt();

      validateRetries(retries, provider);

      return { value, retries };
    } catch (e) {
      if (
        !(e instanceof BeforeGenerationError) &&
        !(e instanceof ClaudeStreamLostError)
      ) {
        throw e;
      }

      const proof = e.proof;

      assertRetryProof(proof, provider);

      const attemptMs =
        monotonicMs() - started;

      const delayMs =
        TRANSPORT_POLICY.retryDelaysMs[
          retries.length
        ];

      const stopped = cancelled();

      onFailure({
        attempt: retries.length + 1,

        decision: stopped
          ? "CANCELLED"
          : delayMs === undefined
            ? "EXHAUSTED"
            : "RETRY",

        delayMs:
          stopped || delayMs === undefined
            ? null
            : delayMs,

        attemptMs,

        proof,
      });

      if (stopped) {
        throw Error("BATCH_ABORTED");
      }

      if (delayMs === undefined) {
        const suffix =
          proof.reason === "SPAWN_RESOURCE_UNAVAILABLE"
            ? "SPAWN"
            : (
                proof.reason ===
                  "CLAUDE_TRANSPORT_STREAM_LOST"
                  ? "STREAM"
                  : "PREGEN"
              ) +
              "_S" +
              statusLabel(proof.status) +
              "_R" +
              Math.min(proof.internalApiRetries, 9999);

        throw Error(
          "TRANSPORT_RETRY_EXHAUSTED_" + suffix
        );
      }

      const row: RetryEvidence = {
        ...proof,
        delayMs,
        attemptMs,
      };

      retries.push(row);

      validateRetries(retries, provider);

      assert(!cancelled(), "BATCH_ABORTED");

      await pause(delayMs);

      // 退避过程中其他请求可能已触发首次失败。
      assert(!cancelled(), "BATCH_ABORTED");
    }
  }
}

type Ask = (q: LlmRequest) => Promise<string>;

interface Pending {
  q: LlmRequest;
  resolve: (value: string) => void;
  reject: (reason: unknown) => void;
}

/**
 * 限制实际在飞请求，而不是占用等待中的案例 Worker。
 * E 的第二阶段和 D_self 的复审仍由各自第一阶段完成后触发。
 */
export async function dispatch<T, R>(
  jobs: readonly T[],
  limit: number,
  execute: (
    q: LlmRequest,
    signalStop: (reason: unknown) => void
  ) => Promise<string>,
  work: (job: T, ask: Ask) => Promise<R>,
  onStop: () => void = () => {}
): Promise<R[]> {
  assert(
    Number.isInteger(limit) &&
    limit >= 1 &&
    limit <= TRANSPORT_POLICY.globalLimit,
    "BAD_CONCURRENCY"
  );

  const pending: Pending[] = [];

  let active = 0;
  let claudeActive = 0;
  let failed = false;
  let primary: unknown;

  const stop = (e: unknown) => {
    if (failed) return;

    failed = true;
    primary = e;
    onStop();

    for (const item of pending.splice(0)) {
      item.reject(primary);
    }
  };

  function pump(): void {
    while (!failed && active < limit && pending.length) {
      let i = -1;

      if (claudeActive < TRANSPORT_POLICY.claudeLimit) {
        i = pending.findIndex(t => t.q.providerId === "claude");
      }

      if (i < 0) {
        i = pending.findIndex(t => t.q.providerId === "codex");
      }

      if (i < 0) break;

      const item = pending.splice(i, 1)[0]!;
      const claude = item.q.providerId === "claude";

      active++;
      if (claude) claudeActive++;

      void (async () => {
        try {
          assert(!failed, "BATCH_ABORTED");
          item.resolve(
            await execute(item.q, stop)
          );
        } catch (e) {
          stop(e);
          item.reject(primary);
        } finally {
          active--;
          if (claude) claudeActive--;
          pump();
        }
      })();
    }
  }

  const ask: Ask = q => new Promise<string>((resolve, reject) => {
    if (failed) {
      reject(primary);
      return;
    }

    if (q.providerId !== "codex" && q.providerId !== "claude") {
      const e = Error("MODEL_POLICY");
      stop(e);
      reject(e);
      return;
    }

    pending.push({ q, resolve, reject });
    pump();
  });

  const output: R[] = new Array(jobs.length);

  await Promise.allSettled(jobs.map(async (job, i) => {
    try {
      output[i] = await work(job, ask);
    } catch (e) {
      stop(e);
      throw e;
    }
  }));

  if (failed) throw primary;

  assert(
    pending.length === 0 &&
    active === 0 &&
    claudeActive === 0,
    "BATCH_DISPATCH_INCOMPLETE"
  );

  return output;
}

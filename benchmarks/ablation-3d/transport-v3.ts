import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import type { LlmRequest } from "../../packages/llm-gateway/src/index.ts";

import {
  emptyTelemetry,
  V6_TRANSPORT_POLICY,
  type TelemetryCounts,
  type CliTiming,
} from "../../packages/eco-engine/src/measurement-3d.ts";

export {
  emptyTelemetry,
  type TelemetryCounts,
};

export const TRANSPORT_POLICY = V6_TRANSPORT_POLICY;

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

export type RetryReason =
  | "SPAWN_RESOURCE_UNAVAILABLE"
  | "CLAUDE_PREGEN_429"
  | "CLAUDE_PREGEN_529";

export interface RetryEvidence {
  reason: RetryReason;
  delayMs: number;
  internalApiRetries: number;
}

export class BeforeGenerationError extends Error {
  readonly reason: RetryReason;
  readonly internalApiRetries: number;

  constructor(reason: RetryReason, internalApiRetries = 0) {
    super(reason);
    this.name = "BeforeGenerationError";
    this.reason = reason;
    this.internalApiRetries = internalApiRetries;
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
    /^(?:CLAUDE|CODEX|CLI|V3|V4|V5|V6|AUDIT|CACHE|BATCH|MODEL|REPLAY|TRANSPORT|PROTOCOL|REGISTRY|LIVE|USAGE|REQUEST|INVALID|FORBIDDEN|UNSAFE|MISSING|SECRET|SIGNED|EFFORT|TIMEOUT|TEMP|DUPLICATE|PUBLISHED|PUSH|HEAD|STATISTICAL|EXPERIMENT|UNCHANGED|ARMS|INCIDENT|TRIAL|BUNDLE|SEAL|INDEX|RECORD|REPOSITORY|PINS|PATH|V1|V2)_[A-Z0-9_]{1,150}$/.test(first)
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

/**
 * 只接受上游明确拒绝且没有任何生成迹象的失败。
 * 缺字段、超时、截断或无法判断的失败均不具备重试资格。
 */
export function classifyPreGeneration(
  events: EventObject[],
  exit: number | null,
  model: string
): BeforeGenerationError | null {
  try {
    const last = events.at(-1);

    if (
      exit !== 1 ||
      !last ||
      last.type !== "result" ||
      last.is_error !== true ||
      ![429, 529].includes(Number(last.api_error_status))
    ) {
      return null;
    }

    const status = Number(last.api_error_status);
    const usage = last.usage;

    if (
      !isObject(usage) ||
      usage.input_tokens !== 0 ||
      usage.output_tokens !== 0 ||
      (usage.cache_creation_input_tokens ?? 0) !== 0 ||
      (usage.cache_read_input_tokens ?? 0) !== 0 ||
      !isObject(last.modelUsage) ||
      Object.keys(last.modelUsage).length !== 0 ||
      !Array.isArray(last.permission_denials) ||
      last.permission_denials.length !== 0 ||
      (last.safety_stops ?? 0) !== 0 ||
      !isCount(last.num_turns) ||
      last.num_turns > 1
    ) {
      return null;
    }

    const initializers = events.filter(
      e => e.type === "system" && e.subtype === "init"
    );

    if (initializers.length !== 1) return null;

    const init = initializers[0]!;

    if (
      init.model !== model ||
      typeof init.session_id !== "string" ||
      !init.session_id ||
      !Array.isArray(init.tools) ||
      init.tools.length ||
      !Array.isArray(init.mcp_servers) ||
      init.mcp_servers.length ||
      !events.every(e => e.session_id === init.session_id)
    ) {
      return null;
    }

    const counters = emptyTelemetry();

    for (const e of events) {
      assertNoExecution(e);

      if (e === init || e === last) continue;

      if (e.type === "assistant") {
        const m = e.message;

        if (
          e.is_api_error_message !== true ||
          !isObject(m) ||
          m.model !== "<synthetic>" ||
          !Array.isArray(m.content) ||
          !m.content.every(c =>
            isObject(c) &&
            c.type === "text" &&
            typeof c.text === "string"
          )
        ) {
          return null;
        }

        continue;
      }

      if (e.type === "system" && e.subtype === "api_retry") {
        if (Number(e.error_status) !== status) return null;
      }

      if (!acceptTelemetry(e, counters)) return null;
    }

    if (counters.thinking !== 0) return null;

    return new BeforeGenerationError(
      status === 429
        ? "CLAUDE_PREGEN_429"
        : "CLAUDE_PREGEN_529",
      counters.apiRetry
    );
  } catch {
    return null;
  }
}

export function validateRetries(
  records: readonly RetryEvidence[],
  provider: "codex" | "claude"
): void {
  assert(
    Array.isArray(records) &&
    records.length <= TRANSPORT_POLICY.retryDelaysMs.length,
    "TRANSPORT_RETRY_LIMIT"
  );

  records.forEach((r, i) => {
    assert(
      [
        "SPAWN_RESOURCE_UNAVAILABLE",
        "CLAUDE_PREGEN_429",
        "CLAUDE_PREGEN_529",
      ].includes(r.reason),
      "TRANSPORT_RETRY_REASON"
    );

    assert.equal(
      r.delayMs,
      TRANSPORT_POLICY.retryDelaysMs[i],
      "TRANSPORT_RETRY_DELAY"
    );

    assert(isCount(r.internalApiRetries), "TRANSPORT_RETRY_COUNTER");

    if (provider === "codex") {
      assert.equal(
        r.reason,
        "SPAWN_RESOURCE_UNAVAILABLE",
        "TRANSPORT_PROVIDER_MISMATCH"
      );
    }

    if (r.reason === "SPAWN_RESOURCE_UNAVAILABLE") {
      assert.equal(r.internalApiRetries, 0);
    }
  });
}

export async function boundedTransport<T>(
  attempt: () => Promise<T>,
  cancelled: () => boolean = () => false,
  pause: (ms: number) => Promise<void> =
    ms => new Promise<void>(resolve => setTimeout(resolve, ms))
): Promise<{ value: T; retries: RetryEvidence[] }> {
  const retries: RetryEvidence[] = [];

  while (true) {
    assert(!cancelled(), "BATCH_ABORTED");

    try {
      const value = await attempt();
      return { value, retries };
    } catch (e) {
      if (!(e instanceof BeforeGenerationError)) throw e;

      const delayMs = TRANSPORT_POLICY.retryDelaysMs[retries.length];

      if (delayMs === undefined) {
        throw Error("TRANSPORT_RETRY_EXHAUSTED");
      }

      retries.push({
        reason: e.reason,
        delayMs,
        internalApiRetries: e.internalApiRetries,
      });

      assert(!cancelled(), "BATCH_ABORTED");
      await pause(delayMs);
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

import assert from "node:assert/strict";

import {
  decodeCodexTurn,
  assertNoExecution,
  emptyTelemetry,
  isObject,
  type TelemetryCounts,
} from "../../benchmarks/ablation-3d/transport-v3.ts";

import {
  assertTelemetryRow,
  type CliTiming,
} from "../../packages/eco-engine/src/measurement-3d.ts";

import {
  POLICY,
  GROK_MODEL,
  GROK_REPORTED,
  CODEX_MODEL,

  count,
  exact,
  sha,
  checkHash,
  checkVisibleText,

  type Job,
} from "./core.ts";

export interface Usage {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;

  total: number | null;
}

export interface Receipt {
  rawText: string;
  responseSha256: string;

  finish:
    | "turn_completed"
    | "end_turn"
    | "max_tokens";

  identity:
    | "explicit_cli_model_not_echoed"
    | "codex_cli_model_echo"
    | "cli_modelUsage";

  reportedModel: string | null;

  exitCode: 0;

  usage: Usage;

  modelCalls: number | null;
  turns: number;

  sessionSha256: string;
  requestIdSha256: string | null;

  internalRetryEvents: number | null;

  toolEventsObserved: number | null;

  telemetry: TelemetryCounts | null;

  durationApiMs: number | null;

  timing: CliTiming;
}

export interface Wire {
  stdout: string;
  exit: number | null;
  timing: CliTiming;
}

export function checkTiming(
  job: Job,
  t: CliTiming
): void {
  exact(t, [
    "elapsedMs",
    "maxSilenceMs",
    "lastSilenceMs",
    "stdoutBytes",
    "stdoutChunks",
  ]);

  for (const v of Object.values(t)) count(v);

  assert(
    t.elapsedMs < POLICY.timeoutMs &&
    t.maxSilenceMs <
      POLICY.idleTimeoutMs[job.slot.provider] &&

    t.lastSilenceMs <= t.maxSilenceMs &&
    t.maxSilenceMs <= t.elapsedMs &&

    t.stdoutChunks >= 1 &&
    t.stdoutBytes >= t.stdoutChunks &&
    t.stdoutBytes <= POLICY.maxStdoutBytes,

    "P04A_TIMING"
  );
}

/**
 * 对 CLI 信封进行严格 JSON 解析。
 * 模型回答正文保留历史 arms.ts 的原始解析语义。
 */
export function strictJson(text: string): unknown {
  const value: unknown = JSON.parse(text);

  const stack: Array<Set<string> | null> = [];

  const tokens =
    /("(?:\\[\s\S]|[^"\\])*")([ \n\r\t]*:)?|[{}\[\]]/g;

  for (const token of text.matchAll(tokens)) {
    if (token[1] !== undefined) {
      if (token[2] !== undefined) {
        const keys = stack.at(-1);

        assert(keys, "P04A_JSON_KEY_OUTSIDE_OBJECT");

        const key = JSON.parse(token[1]) as string;

        assert(
          key !== "__proto__" &&
          !keys.has(key),
          "P04A_JSON_DUPLICATE_KEY"
        );

        keys.add(key);
      }

      continue;
    }

    switch (token[0]) {
      case "{":
        stack.push(new Set());
        break;

      case "[":
        stack.push(null);
        break;

      case "}":
      case "]":
        stack.pop();
        break;
    }

    assert(stack.length <= 64, "P04A_JSON_DEPTH");
  }

  assert.equal(stack.length, 0);

  return value;
}

function checkUsage(
  u: Usage,
  grok: boolean
): void {
  exact(u, [
    "input",
    "output",
    "reasoning",
    "cacheRead",
    "cacheWrite",
    "total",
  ]);

  for (const k of [
    "input",
    "output",
    "reasoning",
    "cacheRead",
    "cacheWrite",
  ] as const) {
    count(u[k]);
  }

  if (grok) {
    count(u.total);

    assert(
      u.reasoning <= u.output,
      "P04A_GROK_REASONING_USAGE"
    );

    // 已实测的计量恒等式仅覆盖 cacheWrite=0。
    if (u.cacheWrite === 0) {
      const total = count(
        u.input + u.cacheRead + u.output
      );

      assert.equal(
        u.total,
        total,
        "P04A_GROK_TOTAL_USAGE"
      );
    }
  } else {
    assert.equal(u.total, null);
  }
}

export function verifyReceipt(
  job: Job,
  expectedSessionSha256: string | null,
  r: Receipt
): void {
  exact(r, [
    "rawText",
    "responseSha256",
    "finish",
    "identity",
    "reportedModel",
    "exitCode",
    "usage",
    "modelCalls",
    "turns",
    "sessionSha256",
    "requestIdSha256",
    "internalRetryEvents",
    "toolEventsObserved",
    "telemetry",
    "durationApiMs",
    "timing",
  ]);

  checkVisibleText(r.rawText);

  assert.equal(r.responseSha256, sha(r.rawText));

  assert.equal(r.exitCode, 0);
  assert.equal(r.turns, 1);

  checkHash(r.sessionSha256);

  checkTiming(job, r.timing);

  const grok = job.slot.provider === "grok";

  checkUsage(r.usage, grok);

  if (grok) {
    assert.equal(job.slot.arm, "E");
    assert.equal(job.slot.stage, "blind");

    assert.equal(
      job.binding.model,
      GROK_MODEL
    );

    assert.equal(
      job.binding.reasoningEffort,
      "high"
    );

    assert.equal(
      r.identity,
      "cli_modelUsage"
    );

    assert.equal(
      r.reportedModel,
      GROK_REPORTED
    );

    assert.equal(r.modelCalls, 1);

    assert.equal(
      r.sessionSha256,
      expectedSessionSha256,
      "P04A_GROK_SESSION_BINDING"
    );

    checkHash(r.requestIdSha256);

    assert(
      r.finish === "end_turn" ||
      r.finish === "max_tokens",
      "P04A_GROK_FINISH"
    );

    assert.equal(r.internalRetryEvents, null);
    assert.equal(r.toolEventsObserved, null);
    assert.equal(r.telemetry, null);

    count(r.durationApiMs);
  } else {
    assert.equal(expectedSessionSha256, null);

    assert.equal(
      job.binding.model,

      CODEX_MODEL,

      "P04A_CODEX_REQUESTED_MODEL"
    );

    assert.equal(
      job.binding.reasoningEffort,

      "ultra",

      "P04A_CODEX_REQUESTED_EFFORT"
    );

    if (r.reportedModel === null) {
      assert.equal(
        r.identity,

        "explicit_cli_model_not_echoed",

        "P04A_CODEX_UNREPORTED_IDENTITY"
      );
    } else {
      assert.equal(
        r.reportedModel,

        CODEX_MODEL,

        "P04A_CODEX_REPORTED_MODEL"
      );

      assert.equal(
        r.identity,

        "codex_cli_model_echo",

        "P04A_CODEX_ECHO_IDENTITY"
      );
    }

    assert.equal(r.requestIdSha256, null);
    assert.equal(r.modelCalls, null);
    assert.equal(r.durationApiMs, null);

    assert.equal(r.finish, "turn_completed");
    assert.equal(r.toolEventsObserved, 0);

    assert(r.telemetry);

    assertTelemetryRow(
      "codex",
      r.telemetry,
      r.finish,
      r.responseSha256
    );

    assert.equal(
      r.internalRetryEvents,
      r.telemetry.apiRetry
    );
  }
}

function checkGrokTools(
  value: unknown,
  depth = 0
): void {
  assert(depth <= 32, "P04A_GROK_DEPTH");

  if (value === null || typeof value !== "object") {
    return;
  }

  if (Array.isArray(value)) {
    for (const child of value) {
      checkGrokTools(child, depth + 1);
    }
    return;
  }

  for (const [key, child] of Object.entries(value)) {
    const k = key.toLowerCase().replace(/[-_]/g, "");

    if (
      [
        "toolcalls",
        "toolresults",
        "functioncalls",
        "commands",
        "subagents",
        "permissiondenials",
      ].includes(k)
    ) {
      assert(
        Array.isArray(child) && child.length === 0,
        "P04A_GROK_EXECUTION_PAYLOAD"
      );
    }

    if (
      [
        "websearchrequests",
        "webfetchrequests",
        "safetystops",
      ].includes(k)
    ) {
      assert.equal(child, 0);
    }

    if (
      [
        "functioncall",
        "commandexecution",
        "filechange",
        "mcptoolcall",
      ].includes(k)
    ) {
      throw Error("P04A_GROK_TOOL");
    }

    checkGrokTools(child, depth + 1);
  }
}

export function decodeGrok(
  job: Job,
  session: string,
  wire: Wire
): Receipt {
  assert.equal(job.slot.provider, "grok");

  assert.equal(
    wire.exit,
    0,
    "P04A_GROK_EXIT"
  );

  const v = strictJson(wire.stdout);

  assert(isObject(v), "P04A_GROK_ENVELOPE");

  for (const field of [
    "model",
    "modelId",
    "model_id",
  ] as const) {
    if (!Object.hasOwn(v, field)) continue;

    assert(
      v[field] === GROK_MODEL ||
      v[field] === GROK_REPORTED,

      "P04A_GROK_MODEL_CONFLICT"
    );
  }

  if (Object.hasOwn(v, "stop_reason")) {
    assert.equal(
      v.stop_reason,

      v.stopReason,

      "P04A_GROK_STOP_CONFLICT"
    );
  }

  if (Object.hasOwn(v, "numTurns")) {
    assert.equal(
      v.numTurns,

      v.num_turns,

      "P04A_GROK_TURN_CONFLICT"
    );
  }

  for (const field of [
    "reasoningEffort",
    "reasoning_effort",
  ] as const) {
    if (!Object.hasOwn(v, field)) continue;

    assert.equal(
      v[field],

      "high",

      "P04A_GROK_EFFORT_CONFLICT"
    );
  }

  assert.equal(v.type, "result");
  assert.equal(v.subtype, "success");
  assert.equal(v.is_error, false);

  assert.equal(v.num_turns, 1);

  assert(
    v.stopReason === "end_turn" ||
    v.stopReason === "max_tokens",
    "P04A_GROK_STOP_REASON"
  );

  assertNoExecution(v);
  checkGrokTools(v);

  assert.equal(v.sessionId, session);
  assert.equal(v.session_id, session);

  assert(
    typeof v.requestId === "string" &&
    v.requestId.length > 0 &&
    v.requestId.length <= 256,
    "P04A_GROK_REQUEST_ID"
  );

  assert.equal(v.request_id, v.requestId);

  assert(
    Object.hasOwn(v, "text") &&
    Object.hasOwn(v, "result"),

    "P04A_GROK_TEXT_FIELDS_MISSING"
  );

  const emptyLimit =
    v.stopReason === "max_tokens" &&
    v.text === null &&
    v.result === null;

  assert(
    emptyLimit ||
    (
      typeof v.text === "string" &&
      typeof v.result === "string" &&
      v.text === v.result
    ),
    "P04A_GROK_TEXT_BINDING"
  );

  const rawText = emptyLimit
    ? ""
    : v.result as string;

  assert(
    !rawText.includes(session) &&
    !rawText.includes(v.requestId),
    "P04A_GROK_IDENTIFIER_ECHO"
  );

  checkVisibleText(rawText);

  const usage = v.usage;
  const modelUsage = v.modelUsage;

  assert(isObject(usage));
  assert(isObject(modelUsage));

  exact(modelUsage, [GROK_REPORTED]);

  const m = modelUsage[GROK_REPORTED];

  assert(isObject(m));

  assert.equal(m.modelCalls, 1);

  const u: Usage = {
    input: count(usage.input_tokens),
    output: count(usage.output_tokens),
    reasoning: count(usage.reasoning_tokens),

    cacheRead: count(usage.cache_read_input_tokens),

    cacheWrite: count(
      usage.cache_creation_input_tokens
    ),

    total: count(usage.total_tokens),
  };

  assert.equal(usage.inputTokens, u.input);
  assert.equal(usage.outputTokens, u.output);
  assert.equal(usage.reasoningTokens, u.reasoning);
  assert.equal(usage.cacheReadTokens, u.cacheRead);
  assert.equal(usage.cacheWriteTokens, u.cacheWrite);

  assert.equal(m.inputTokens, u.input);
  assert.equal(m.outputTokens, u.output);

  assert.equal(
    m.cacheReadInputTokens,
    u.cacheRead
  );

  assert.equal(
    m.cacheCreationInputTokens,
    u.cacheWrite
  );

  count(v.duration_ms);

  const receipt: Receipt = {
    rawText,

    responseSha256: sha(rawText),

    finish: v.stopReason,

    identity: "cli_modelUsage",

    reportedModel: GROK_REPORTED,

    exitCode: 0,

    usage: u,

    modelCalls: 1,
    turns: 1,

    sessionSha256: sha(session),

    requestIdSha256: sha(v.requestId),

    internalRetryEvents: null,
    toolEventsObserved: null,

    telemetry: null,

    durationApiMs: count(v.duration_api_ms),

    timing: wire.timing,
  };

  verifyReceipt(
    job,
    sha(session),
    receipt
  );

  return receipt;
}

function codexModelEcho(
  events: readonly Record<string, unknown>[]
): string | null {
  let echoed = false;

  for (const event of events) {
    // 只检查结构化 CLI 元数据。
    // 禁止将模型回答正文中的字符串作为身份声明。
    for (const item of [
      event,
      event.item,
      event.turn,
      event.response,
    ]) {
      if (!isObject(item)) continue;

      for (const key of [
        "model",
        "modelId",
        "model_id",
      ] as const) {
        if (!Object.hasOwn(item, key)) {
          continue;
        }

        const value = item[key];

        if (value === null) continue;

        assert.equal(
          value,

          CODEX_MODEL,

          "P04A_CODEX_MODEL_CONFLICT"
        );

        echoed = true;
      }

      for (const key of [
        "reasoningEffort",
        "reasoning_effort",
        "modelReasoningEffort",
        "model_reasoning_effort",
      ] as const) {
        if (!Object.hasOwn(item, key)) {
          continue;
        }

        const value = item[key];

        if (value === null) continue;

        assert.equal(
          value,

          "ultra",

          "P04A_CODEX_EFFORT_CONFLICT"
        );
      }
    }
  }

  return echoed ? CODEX_MODEL : null;
}

export function decodeCodex(
  job: Job,
  wire: Wire
): Receipt {
  assert.equal(job.slot.provider, "codex");

  const events = wire.stdout
    .split(/\r?\n/)
    .filter(line => line.trim().length > 0)
    .map(line => {
      const e = strictJson(line);

      assert(isObject(e));

      return e;
    });

  const telemetry = emptyTelemetry();

  const decoded = decodeCodexTurn(
    events,
    wire.exit,
    telemetry
  );

  const reportedModel = codexModelEcho(events);

  checkVisibleText(decoded.text);

  const id = events[0]!.thread_id;

  assert(
    typeof id === "string" &&
    id.length > 0
  );

  assert(
    !decoded.text.includes(id),
    "P04A_CODEX_THREAD_ECHO"
  );

  const u = decoded.usage;

  const receipt: Receipt = {
    rawText: decoded.text,

    responseSha256: sha(decoded.text),

    finish: "turn_completed",

    identity: reportedModel === null
      ? "explicit_cli_model_not_echoed"
      : "codex_cli_model_echo",

    reportedModel,

    exitCode: 0,

    usage: {
      input: count(u.input),
      output: count(u.output),
      reasoning: count(u.reasoning),
      cacheRead: count(u.cacheRead),
      cacheWrite: count(u.cacheWrite),
      total: null,
    },

    modelCalls: null,
    turns: 1,

    sessionSha256: sha(id),

    requestIdSha256: null,

    internalRetryEvents: telemetry.apiRetry,
    toolEventsObserved: 0,

    telemetry,

    durationApiMs: null,

    timing: wire.timing,
  };

  verifyReceipt(job, null, receipt);

  return receipt;
}

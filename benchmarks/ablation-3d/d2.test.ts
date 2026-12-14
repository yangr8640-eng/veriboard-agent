import test from "node:test";
import assert from "node:assert/strict";
import { join, dirname, basename } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  unlinkSync,
  rmdirSync,
  realpathSync,
  lstatSync,
  rmSync,
} from "node:fs";
import {
  decodeEvents,
  A,
  B,
  clean,
  EFFORT,
  TIMEOUT_MS,
  GATEWAY_TIMEOUT_MS,
  digest,
  invocation,
  verifyExecution,
  makeExecutionAudit,
  strictProvider,
  type Audit,
} from "./provider.ts";
import {
  pool,
  TruncationLedger,
  candidateForPlay,
} from "./run.ts";
import {
  inventory,
  assertTelemetryRow,
  codexStreamUpdates,
  assertTimingAudit,
  emptyTimingPeaks,
  mergeTiming,
  V6_TRANSPORT_POLICY,
  V7_TRANSPORT_POLICY,
  V8_TRANSPORT_POLICY,
  V9_TRANSPORT_POLICY,
  isRetryTrace,
  exhaustedRetryBudget,
  hasExhaustedRetries,
  deriveRetryProfile,
  emptyV9Transport,
  singleClaudeCli,
  isUnemittedClaudeReply,
  unobservedClaudeBoundaries,
  assertCliOutcome,
  emptyClaudeTurns,
  mergeClaudeTurns,
  assertClaudeTurnTotals,
  readClaudeOutput,
  assertClaudeOutput,
  emptyClaudeOutputTotals,
  mergeClaudeOutput,
  assertClaudeOutputTotals,
  emptyTransport,
  mergeTransport,
  assertTransportTotals,
  assertRetryProof,
  type TimingAudit,
  type RetryEvidence,
  type ClaudeRetryProof,
  type RetryPulse,
  type RetryProfile,
} from "../../packages/eco-engine/src/measurement-3d.ts";
import {
  callLlm,
  computeRequestHash,
  getCacheFilePath,
  type LlmRequest,
} from "../../packages/llm-gateway/src/index.ts";
import {
  generate,
  load,
  V1,
  V2,
  V3,
  V4,
  V5,
  V5_FAILED_REQUEST,
  V6,
  V6_FAILED_REQUEST,
  V6_CLAUDE_COMPLETED,
  V7,
  V7_FAILED_REQUEST,
  V7_CLAUDE_AUDITS,
  V8,
  V8_FAILED_REQUEST,
  V8_CLAUDE_AUDITS,
  V9,
  V9_FAILED_REQUEST,
  V9_CONCURRENT_FAILED_REQUEST,
  V9_FAILURES,
  V9_CLAUDE_AUDITS,
  PARENTS,
  verifyFifthInventory,
  verifySixthInventory,
  verifySeventhInventory,
  verifyEighthInventory,
  verifyNinthInventory,
  assertArmsDelta,
  preserveExperiment,
} from "./registry.ts";
import { play, answer, type Result } from "./arms.ts";
import {
  TRANSPORT_POLICY,
  emptyTelemetry,
  isCodexReconnect,
  BeforeGenerationError,
  ClaudeResultError,
  ClaudeStreamLostError,
  classifyClaudeFailure,
  classifyPreGeneration,
  claudeFailureDiagnostic,
  boundedTransport,
  dispatch,
  publicErrorCode,
  validateRetries,
  watchCli,
  CliTimeoutError,
  type CliClock,
} from "./transport-v3.ts";

const lines = (xs: unknown[]) => xs.map(x => JSON.stringify(x)).join("\n");
const cod = [
  { type: "thread.started", thread_id: "t" },
  { type: "turn.started" },
  { type: "item.completed", item: { type: "agent_message", text: "{}" } },
  {
    type: "turn.completed",
    usage: {
      input_tokens: 12,
      output_tokens: 4,
      cached_input_tokens: 0,
      cache_write_input_tokens: 0,
      reasoning_output_tokens: 1,
    },
  },
];

test("Codex strict lifecycle, exit, tools, duplicate final and truncation", () => {
  assert.equal(decodeEvents("codex", 0, lines(cod)).rawText, "{}");
  assert.throws(() => decodeEvents("codex", 1, lines(cod)));
  for (const t of ["command_execution", "web_search", "mcp_tool_call", "file_change"])
    assert.throws(() =>
      decodeEvents("codex", 0, lines([...cod.slice(0, 2), { type: "item.started", item: { type: t } }, ...cod.slice(2)]))
    );
  assert.throws(() => decodeEvents("codex", 0, lines(cod.slice(0, -1))));
  assert.throws(() => decodeEvents("codex", 0, lines([...cod.slice(0, 3), ...cod.slice(2)])));
  assert.throws(() => decodeEvents("codex", 0, "bad\n" + lines(cod)));
});

const claInit = { type: "system", subtype: "init", session_id: "s", tools: [] as string[], mcp_servers: [] as string[], model: B };
const claAssistant = { type: "assistant", session_id: "s", message: { model: B, content: [{ type: "text", text: "{}" }] } };
const claResult = {
  type: "result",
  session_id: "s",
  subtype: "success",
  stop_reason: "end_turn",
  num_turns: 1,
  is_error: false,
  permission_denials: [] as unknown[],
  result: "{}",
  usage: {
    input_tokens: 2,
    output_tokens: 9,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 20,
    server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
  },
  modelUsage: { [B]: { canonicalModel: B, thinkingTokens: 0, webSearchRequests: 0 } },
};
const cla = [claInit, claAssistant, claResult] as const;

function transportFailureStream(
  options: {
    status?: number | null;
    retries?: number;
    progress?: boolean;
    synthetic?: boolean;
  } = {}
) {
  const status =
    options.status === undefined
      ? null
      : options.status;

  const n = options.retries ?? 10;

  const progress = options.progress ?? false;
  const synthetic = options.synthetic ?? true;

  const retryEvents = Array.from(
    { length: n },
    (_, i) => ({
      type: "system",
      subtype: "api_retry",
      session_id: "s",

      attempt: i + 1,
      max_retries: 10,

      error_status: status,
      error: "unknown",
    })
  );

  const terminal = {
    type: "result",
    subtype: "success",

    session_id: "s",

    is_error: true,
    stop_reason: "stop_sequence",

    api_error_status: status,
    num_turns: 1,

    usage: {
      output_tokens_details: {
        thinking_tokens: progress ? 32000 : 0,
      },

      input_tokens: progress ? 2 : 0,

      cache_creation_input_tokens:
        progress ? 7413 : 0,

      cache_read_input_tokens: 0,

      output_tokens: progress ? 32000 : 0,

      server_tool_use: {
        web_search_requests: 0,
        web_fetch_requests: 0,
      },
    },

    modelUsage: progress
      ? {
          [B]: {
            canonicalModel: B,

            thinkingTokens: 32000,
            outputTokens: 32000,

            webSearchRequests: 0,
          },
        }
      : {},

    permission_denials: [],

    safety_stops: 0,

    ...(synthetic
      ? { result: "synthetic transport failure" }
      : {}),
  };

  const events: Record<string, unknown>[] = [
    claInit,
  ];

  if (progress) {
    events.push(
      {
        type: "system",
        subtype: "thinking_tokens",

        session_id: "s",

        estimated_tokens: 32000,
        estimated_tokens_delta: 32,
      },

      {
        type: "assistant",
        session_id: "s",

        parent_tool_use_id: null,

        message: {
          model: B,

          content: [{
            type: "thinking",
            thinking: "synthetic hidden reasoning",
          }],
        },
      }
    );
  }

  events.push(...retryEvents);

  if (synthetic) {
    events.push({
      type: "assistant",

      session_id: "s",

      is_api_error_message: true,

      parent_tool_use_id: null,

      message: {
        model: "<synthetic>",

        content: [{
          type: "text",
          text: "synthetic transport failure",
        }],
      },
    });
  }

  events.push(terminal);

  return events;
}

function replaceFailureTerminal(
  events: Record<string, unknown>[],
  patch: object
) {
  return [
    ...events.slice(0, -1),
    {
      ...events.at(-1)!,
      ...patch,
    },
  ];
}

function streamProof(): ClaudeRetryProof {
  const failure = classifyClaudeFailure(
    transportFailureStream({ progress: true }),
    1,
    B
  );

  assert(failure instanceof ClaudeStreamLostError);

  return failure.proof;
}

test("Claude model, tool and result enforcement", () => {
  assert.equal(decodeEvents("claude", 0, lines([...cla])).actualModel, B);
  const bad = (i: number, patch: object) =>
    assert.throws(() => decodeEvents("claude", 0, lines(cla.map((x, j) => (j === i ? { ...x, ...patch } : x)))));
  bad(0, { model: "other" });
  bad(0, { tools: ["x"] });
  bad(0, { mcp_servers: ["x"] });
  bad(1, { message: { model: B, content: [{ type: "tool_use" }] } });
  bad(1, { message: { model: "other", content: [] } });
  bad(2, { is_error: true });
  bad(2, { modelUsage: { other: {} } });
  bad(2, { result: "different" });
  bad(2, { permission_denials: [{}] });
  bad(2, { usage: { server_tool_use: { web_search_requests: 1 } } });
  assert.throws(() => decodeEvents("claude", 2, lines([...cla])));
});

test("bounded pool and fail-stop", async () => {
  let running = 0, peak = 0;
  const x = await pool(Array.from({ length: 20 }, (_, i) => i), 4, async i => {
    peak = Math.max(peak, ++running);
    await new Promise(r => setTimeout(r, 2));
    running--;
    return i;
  });
  assert.equal(peak, 4);
  assert.equal(x.length, 20);
  await assert.rejects(pool([1], 5, async i => i));
  await assert.rejects(pool([1, 2, 3], 1, async () => { throw Error("STOP"); }));
});

test("content, membership and privacy guards", () => {
  const d = mkdtempSync(join(tmpdir(), "vb3dt-")), a = join(d, "a.json"), b = join(d, "b.json");
  try {
    writeFileSync(a, "{}");
    const initial = inventory(d);
    writeFileSync(a, '{"rawText":"changed"}');
    assert.notDeepEqual(inventory(d), initial);
    writeFileSync(a, "{}");
    writeFileSync(b, "{}");
    assert.notDeepEqual(inventory(d), initial);
    unlinkSync(b);
    assert.deepEqual(inventory(d), initial);
    assert.throws(() => clean("C:" + "/U" + "sers/example/example"));
    assert.throws(() => clean("sk-" + "a".repeat(32)));
  } finally {
    unlinkSync(a);
    rmdirSync(d);
  }
});

const PRIVATE_THINKING_CANARY =
  "__VB3D_PRIVATE_THINKING_6C42E193__";

function thinkingStream(count: number) {
  const prefix = [
    {
      type: "system",
      subtype: "hook_started",
      hook_id: "hook",
      hook_event: "SessionStart",
      session_id: "s",
    },
    {
      type: "system",
      subtype: "hook_response",
      hook_id: "hook",
      exit_code: 0,
      outcome: "success",
      output: "{}\r\n",
      stdout: "{}\r\n",
      stderr: "",
      session_id: "s",
    },
    cla[0],
  ];

  const pulses = Array.from({ length: count }, (_, i) => ({
    type: "system",
    subtype: "thinking_tokens",
    estimated_tokens: (i + 1) * 32,
    estimated_tokens_delta: 32,
    session_id: "s",
    uuid: "pulse-" + i,
  }));

  const thought = {
    type: "assistant",
    session_id: "s",
    parent_tool_use_id: null,
    message: {
      model: B,
      content: [{
        type: "thinking",
        thinking: PRIVATE_THINKING_CANARY,
      }],
    },
  };

  const result = {
    ...cla[2],
    usage: {
      ...cla[2].usage,
      output_tokens: 33633,
      output_tokens_details: {
        thinking_tokens: 33608,
      },
    },
    modelUsage: {
      [B]: {
        canonicalModel: B,
        thinkingTokens: 33608,
        webSearchRequests: 0,
      },
    },
  };

  return [
    ...prefix,
    ...pulses,
    thought,
    cla[1],
    result,
  ];
}

test("Claude original 23-event heartbeat regression", () => {
  const events = thinkingStream(17);

  assert.equal(events.length, 23);

  const r = decodeEvents("claude", 0, lines(events));

  assert.equal(r.rawText, "{}");
  assert.equal(r.actualModel, B);

  assert.deepEqual(r.telemetry, {
    ...emptyTelemetry(),
    thinking: 17,
    rateLimit: 0,
    apiRetry: 0,
    otherSystem: 2,
  });
});

test("Claude max 217-event regression with 211 heartbeats", () => {
  const events = thinkingStream(211);

  assert.equal(events.length, 217);

  const r = decodeEvents("claude", 0, lines(events));

  assert.equal(r.telemetry.thinking, 211);
  assert.equal(r.usage.output, 33633);
  assert.equal(r.usage.reasoning, 33608);
  assert.equal(r.rawText, "{}");

  const serialized = JSON.stringify(r);

  assert(
    !serialized.includes(PRIVATE_THINKING_CANARY),
    "THINKING_BODY_LEAK"
  );

  assert(
    !serialized.includes("<synthetic>"),
    "SYNTHETIC_MODEL_LEAK"
  );

  assert.deepEqual(
    r.cli,

    singleClaudeCli(
      "end_turn",
      "{}",
      1
    ),

    "SINGLE_TURN_AUDIT_DRIFT"
  );
});

test("Claude telemetry whitelist and negative controls", () => {
  const extra = [
    {
      type: "rate_limit_event",
      session_id: "s",
      rate_limit_info: { status: "allowed" },
    },
    {
      type: "system",
      subtype: "api_retry",
      session_id: "s",
      attempt: 1,
    },
  ];

  const r = decodeEvents(
    "claude", 0,
    lines([cla[0], ...extra, cla[1], cla[2]])
  );

  assert.deepEqual(r.telemetry, {
    ...emptyTelemetry(),
    thinking: 0,
    rateLimit: 1,
    apiRetry: 1,
    otherSystem: 0,
  });

  const reject = (event: object) => assert.throws(() =>
    decodeEvents("claude", 0, lines([
      cla[0], event, cla[1], cla[2],
    ]))
  );

  const pulse = {
    type: "system",
    subtype: "thinking_tokens",
    session_id: "s",
    estimated_tokens: 32,
    estimated_tokens_delta: 32,
  };

  reject({ ...pulse, session_id: "foreign" });
  reject({ ...pulse, estimated_tokens: -1 });
  reject({ ...pulse, estimated_tokens_delta: "32" });
  const extraSystem = decodeEvents(
    "claude",
    0,
    lines([
      claInit,
      {
        type: "system",
        subtype: "unknown_progress",
        session_id: "s",
      },
      claAssistant,
      claResult,
    ])
  );

  assert.equal(extraSystem.telemetry.otherSystem, 1);
  reject({ ...pulse, content: [{ type: "tool_use" }] });
  reject({ ...pulse, tool_result: {} });
  reject({ ...pulse, parent_tool_use_id: "tool" });
  reject({ ...extra[0], data: { type: "server_tool_use" } });
  reject({ type: "error", session_id: "s" });
  reject({ type: "user", session_id: "s" });
});

test("Claude thinking cannot replace text or carry tools", () => {
  const events = thinkingStream(211);

  assert.throws(
    () => decodeEvents(
      "claude", 0,
      lines(events.filter((_, i) => i !== 215))
    ),
    /CLAUDE_FINAL_TEXT_MISSING/
  );

  for (const type of [
    "tool_use",
    "tool_result",
    "server_tool_use",
  ]) {
    const bad = {
      type: "assistant",
      session_id: "s",
      parent_tool_use_id: null,
      message: {
        model: B,
        content: [{ type }],
      },
    };

    assert.throws(
      () => decodeEvents("claude", 0, lines([
        cla[0], bad, cla[1], cla[2],
      ])),
      /CLAUDE_TOOL/
    );
  }
});

test("Claude telemetry cannot bypass model and terminal checks", () => {
  const events = thinkingStream(211);

  const bad = (i: number, patch: object) =>
    assert.throws(() => decodeEvents(
      "claude",
      0,
      lines(events.map((x, j) =>
        i === j ? { ...x, ...patch } : x
      ))
    ));

  bad(2, { model: "other" });

  bad(214, {
    message: {
      model: "other",
      content: [{ type: "thinking" }],
    },
  });

  bad(215, { parent_tool_use_id: "other" });
  bad(216, { num_turns: 2 });
  bad(216, { is_error: true });
  bad(216, { result: "different" });
  bad(216, { modelUsage: { other: {} } });

  bad(216, {
    usage: {
      ...cla[2].usage,
      output_tokens_details: { thinking_tokens: 1 },
    },
  });

  assert.throws(() =>
    decodeEvents("claude", 1, lines(events))
  );
});

function mockTiming(
  p: "codex" | "claude"
): TimingAudit {
  return {
    timeoutMs: TIMEOUT_MS,

    idleTimeoutMs:
      TRANSPORT_POLICY.idleTimeoutMs[p],

    gatewayTimeoutMs: GATEWAY_TIMEOUT_MS,

    timing: {
      elapsedMs: 1,
      maxSilenceMs: 1,
      lastSilenceMs: 0,
      stdoutBytes: 512,
      stdoutChunks: 1,
    },
  };
}

function request(
  providerId: "codex" | "claude"
): LlmRequest {
  return {
    providerId,
    model: providerId === "codex" ? A : B,
    purpose: "vb3d-synthetic-policy-test",
    prompt: "synthetic offline request",
    sampleId: 1,
    params: {
      reasoningEffort: EFFORT[providerId],
    },
  };
}

test("Explicit ultra/max CLI and request identity", async () => {
  assert.equal(TIMEOUT_MS, 7_200_000);

  assert.equal(
    GATEWAY_TIMEOUT_MS,
    30_000_000
  );

  const ca = invocation(request("codex"));
  const cb = invocation(request("claude"));

  assert(ca.argv.includes("model_reasoning_effort=ultra"));
  assert.equal(ca.argv[ca.argv.indexOf("-m") + 1], A);
  assert.equal(cb.argv[cb.argv.indexOf("--effort") + 1], "max");
  assert.equal(cb.argv[cb.argv.indexOf("--model") + 1], B);
  assert.equal(cb.argv[cb.argv.indexOf("--tools") + 1], "");

  for (const p of ["codex", "claude"] as const) {
    const q = request(p);

    for (const effort of ["low", "medium", "high", "xhigh", "max", "ultra"]) {
      if (effort === EFFORT[p]) continue;

      const changed = {
        ...q,
        params: { reasoningEffort: effort },
      };

      assert.notEqual(
        computeRequestHash(q),
        computeRequestHash(changed)
      );

      assert.throws(() =>
        invocation(changed), /MODEL_POLICY/
      );
    }

    const absent = { ...q, params: undefined };

    assert.notEqual(
      computeRequestHash(q),
      computeRequestHash(absent)
    );

    assert.throws(() => invocation(absent), /MODEL_POLICY/);

      // 必须在启动 CLI 前拒绝，不能触发真实 provider。
    await assert.rejects(
      strictProvider(() => assert.fail("UNEXPECTED_RECEIPT"))(
        absent,
        GATEWAY_TIMEOUT_MS
      ),
      /MODEL_POLICY/
    );
  }

  const received: LlmRequest[] = [];

  await play(
    "SYNTHETIC",
    { k: "F", text: "双层板 50×40mm" },
    "E",
    1,
    async q => {
      received.push(q);
      return JSON.stringify(answer("HOLD"));
    }
  );

  assert.equal(received.length, 2);

  assert.deepEqual(
    received.map(q => q.params?.reasoningEffort),
    ["ultra", "max"]
  );

  assert.equal(received[0]!.prompt, received[1]!.prompt);
});

test("Audit binds effort, argv, timeout and telemetry", () => {
  const q = request("claude");
  const cfg = invocation(q);

  const audit: Audit = {
    hash: computeRequestHash(q),
    responseSha256: digest("{}"),
    model: B,
    identity: "init_assistant_modelUsage",
    reasoningEffort: "max",
    effortSource: "explicit_cli_argument_not_echoed",
    argvSha256: cfg.argvSha256,
    ...mockTiming("claude"),
    exitCode: 0,
    toolEvents: 0,
    cli: singleClaudeCli("end_turn", "{}", 1),
    claudeOutput: readClaudeOutput(33633, undefined),
    usage: {
      input: 2,
      output: 33633,
      cacheRead: 0,
      cacheWrite: 2490,
      reasoning: 33608,
    },
    telemetry: {
      ...emptyTelemetry(),
      thinking: 211,
      rateLimit: 0,
      apiRetry: 0,
      otherSystem: 0,
    },
    finish: "end_turn",
    transportRetries: 0,
    retries: [],
  };

  verifyExecution(q, "{}", audit);

  for (const patch of [
    { reasoningEffort: "ultra" },
    { argvSha256: "0".repeat(64) },
    { timeoutMs: 540000 },
    { exitCode: 1 },
    { toolEvents: 1 },
    { telemetry: undefined },
    { telemetry: { ...audit.telemetry, thinking: -1 } },
  ]) {
    assert.throws(() =>
      verifyExecution(q, "{}", { ...audit, ...patch } as Audit)
    );
  }

  assert.throws(() => verifyExecution(q, "changed", audit));
});

test("v1 inheritance and effort-only source delta", () => {
  const z = process.env.VB3D_REGISTRY_SHA256
    ? load()
    : generate(
        process.env.VB3D_DEV_KEY!,
        process.env.VB3D_DEV_RECEIPT!
      );

  preserveExperiment(z);

  assert.throws(
    () => preserveExperiment({ ...z, seed: 0 }),
    /EXPERIMENT_CONTENT_CHANGED/
  );

  const changed = structuredClone(z);

  changed.cases[0]!.gold.d = "HOLD";

  assert.throws(
    () => preserveExperiment(changed),
    /EXPERIMENT_CONTENT_CHANGED/
  );

  const previous =
    '...(provider==="codex"?{params:{reasoningEffort:"high"}}:{})';

  const current =
    'params:{reasoningEffort:provider==="codex"?"ultra":"max"}';

  assertArmsDelta(current, digest(previous));

  assert.throws(
    () => assertArmsDelta(current + "changed", digest(previous)),
    /ARMS_NON_EFFORT_CHANGE/
  );

  assert.throws(
    () => assertArmsDelta(current + current, digest(previous)),
    /EFFORT_EXPRESSION_CARDINALITY/
  );
});

test("v3 Claude system telemetry before and after init", () => {
  const system = (subtype: string) => ({
    type: "system",
    subtype,
    session_id: "s",
  });

  const x = decodeEvents("claude", 0, lines([
    system("ui_invalidate"),
    claInit,
    system("status"),
    {
      ...system("api_retry"),
      error: {
        type: "overloaded_error",
        message: "Overloaded",
      },
      error_status: 529,
      attempt: 1,
    },
    {
      type: "assistant",
      session_id: "s",
      message: { model: B, content: [] },
    },
    {
      type: "assistant",
      session_id: "s",
      message: {
        model: B,
        content: [{ type: "redacted_thinking" }],
      },
    },
    system("compact_boundary"),
    claAssistant,
    system("ui_invalidate"),
    claResult,
  ]));

  assert.equal(x.rawText, "{}");
  assert.equal(x.finish, "end_turn");
  assert.equal(x.telemetry.otherSystem, 4);
  assert.equal(x.telemetry.apiRetry, 1);
});

test("v3 long Claude stream with 1199 heartbeats", () => {
  const events = thinkingStream(1199);

  const x = decodeEvents(
    "claude",
    0,
    lines(events)
  );

  assert.equal(x.telemetry.thinking, 1199);
  assert.equal(x.telemetry.otherSystem, 2);
  assert.equal(x.rawText, "{}");
});

test("v3 terminal errors take precedence over continuation frames", () => {
  const run = (patch: object) =>
    decodeEvents("claude", 0, lines([
      claInit,
      {
        type: "user",
        session_id: "s",
      },
      {
        type: "assistant",
        session_id: "s",
        message: {
          model: "<synthetic>",
          content: [],
        },
      },
      { ...claResult, ...patch },
    ]));

  assert.throws(
    () => run({ is_error: true }),
    /CLAUDE_RESULT_IS_ERROR/
  );

  assert.throws(
    () => run({ num_turns: 2 }),
    /CLAUDE_CONTINUATION_USER_ORDER/
  );

  assert.throws(
    () => run({ stop_reason: "pause_turn" }),
    /CLAUDE_RESULT_STOP_PAUSE_TURN/
  );

  assert.throws(
    () => run({ permission_denials: [{}] }),
    /CLAUDE_PERMISSION_DENIAL/
  );
});

test("v3 rejects tools hidden in system telemetry", () => {
  for (const patch of [
    { subtype: "task_started", task_id: "x" },
    { subtype: "status", tool_use_id: "x" },
    { subtype: "status", nested: { type: "tool_result" } },
    { subtype: "status", nested: { subagent: {} } },
    { subtype: "status", parent_tool_use_id: "x" },
    { subtype: "hook_started", hook_event: "PreToolUse" },
    { subtype: "status", nested: { web_search_requests: 1 } },
    { subtype: "init" },
    { subtype: "status", session_id: "foreign" },
    { subtype: "hook_response", stdout: "injected context" },
  ]) {
    assert.throws(() =>
      decodeEvents("claude", 0, lines([
        claInit,
        {
          type: "system",
          session_id: "s",
          ...patch,
        },
        claAssistant,
        claResult,
      ]))
    );
  }
});

test("v3 unknown diagnostic labels cannot leak private text", () => {
  try {
    decodeEvents("claude", 0, lines([
      claInit,
      {
        type: "private path or arbitrary user message",
        subtype: "private content",
        session_id: "s",
      },
      claAssistant,
      claResult,
    ]));

    assert.fail("EXPECTED_REJECTION");
  } catch (e) {
    const code = publicErrorCode(e);

    assert.match(
      code,
      /^CLAUDE_EVENT_1_TYPE_UNKNOWN_[A-F0-9]{12}_SUB_UNKNOWN_[A-F0-9]{12}$/
    );

    assert(!code.includes("PRIVATE"));
  }
});

test("v7 zero-observation recovery retains first returned answer", async () => {
  let attempts = 0;

  const delays: number[] = [];

  const result = await boundedTransport(
    async () => {
      attempts++;

      if (attempts < 3) {
        return decodeEvents(
          "claude",
          1,
          lines(transportFailureStream({
            status: 529,
            retries: 2,
          }))
        ).rawText;
      }

      return "not JSON";
    },

    () => false,

    async ms => {
      delays.push(ms);
    },

    "claude"
  );

  assert.equal(attempts, 3);
  assert.equal(result.value, "not JSON");

  assert.deepEqual(delays, [30000, 90000]);

  assert.equal(result.retries.length, 2);

  validateRetries(result.retries, "claude");

  assert.throws(() =>
    validateRetries(result.retries, "codex")
  );
});

test("v3 ambiguous failures never trigger outer resampling", async () => {
  for (const code of [
    "CLI_TIMEOUT",
    "CLI_IDLE_TIMEOUT",
    "CLI_CLOSE_UNCONFIRMED",
    "CLI_NONZERO_EXIT",
    "CLI_STDIN",
    "CLI_OUTPUT_LIMIT",
    "CLAUDE_RESULT_IS_ERROR",
    "CLAUDE_RESULT_TURNS_2",
    "CLAUDE_SESSION",
    "MODEL_POLICY",
    "INVALID_JSONL",
    "CLAUDE_PREGEN_529",
    "CLAUDE_PREGEN_TRANSIENT",
    "CLAUDE_TRANSPORT_STREAM_LOST",
  ]) {
    let attempts = 0;

    await assert.rejects(
      boundedTransport(
        async () => {
          attempts++;
          throw Error(code);
        },
        () => false,
        async () => assert.fail("UNEXPECTED_RETRY")
      )
    );

    assert.equal(attempts, 1);
  }
});

test("v7 retry limit has exactly four outer attempts", async () => {
  let attempts = 0;

  const delays: number[] = [];

  await assert.rejects(
    boundedTransport(
      async () => {
        attempts++;

        throw new BeforeGenerationError(
          "SPAWN_RESOURCE_UNAVAILABLE"
        );
      },

      () => false,

      async ms => {
        delays.push(ms);
      },

      "codex"
    ),

    /TRANSPORT_RETRY_EXHAUSTED_SPAWN/
  );

  assert.equal(attempts, 4);

  assert.deepEqual(
    delays,
    [30000, 90000, 180000]
  );
});

test("v7 genuine answer blocks all transport recovery", () => {
  const events = transportFailureStream({
    status: 529,
    retries: 0,
  });

  assert.throws(
    () => decodeEvents("claude", 1, lines(events)),
    BeforeGenerationError
  );

  for (const text of [
    "",
    "{}",
    '{"d":"KEEP"',
    "not JSON",
  ]) {
    const real = {
      ...claAssistant,

      message: {
        model: B,

        content: [{
          type: "text",
          text,
        }],
      },
    };

    assert.throws(
      () => decodeEvents(
        "claude",
        1,
        lines([
          events[0],
          real,
          ...events.slice(1),
        ])
      ),
      ClaudeResultError
    );
  }
});

test("v3 max_tokens preserves genuine response and invalidates candidate", () => {
  const r = decodeEvents(
    "claude",
    0,
    lines([
      claInit,
      claAssistant,
      { ...claResult, stop_reason: "max_tokens" },
    ])
  );

  assert.equal(r.finish, "max_tokens");
  assert.equal(r.rawText, "{}");

  const ledger = new TruncationLedger();
  const h = digest("synthetic-truncated");

  ledger.record(h, "输入", r.rawText);

  const z: Result = {
    id: "S01",
    arm: "E",
    s: 1,
    a: answer("HOLD"),
    drafts: [answer("HOLD"), null],
    calls: [
      {
        hash: digest("first"),
        promptChars: 0,
        outputChars: 0,
        estTokens: 0,
      },
      {
        hash: h,
        promptChars: 2,
        outputChars: 0,
        estTokens: 2,
      },
    ],
  };

  assert.deepEqual(ledger.restoreAccounting([z]), [h]);
  assert.equal(z.calls[1]!.outputChars, 2);
  assert.equal(z.calls[1]!.estTokens, 3);
  assert.equal(z.drafts[1], null);

  assert.throws(() =>
    ledger.restoreAccounting([{ ...z, arm: "D" }])
  );
});

test("v3 request scheduling preserves global and Claude limits", async () => {
  let active = 0;
  let claudeActive = 0;
  let peak = 0;
  let claudePeak = 0;
  let codexDuringClaude = false;

  const jobs = [
    ...Array.from({ length: 6 }, () => request("claude")),
    ...Array.from({ length: 12 }, () => request("codex")),
  ];

  const output = await dispatch(
    jobs,
    4,
    async q => {
      active++;

      if (q.providerId === "claude") {
        claudeActive++;
      } else if (claudeActive === 2) {
        codexDuringClaude = true;
      }

      peak = Math.max(peak, active);
      claudePeak = Math.max(claudePeak, claudeActive);

      await new Promise<void>(resolve =>
        setTimeout(resolve, q.providerId === "claude" ? 15 : 2)
      );

      if (q.providerId === "claude") claudeActive--;
      active--;

      return q.providerId;
    },
    async (q, ask) => ask(q)
  );

  assert.equal(peak, 4);
  assert.equal(claudePeak, 2);
  assert.equal(codexDuringClaude, true);
  assert.deepEqual(output, jobs.map(q => q.providerId));
});

test("v3 dispatch preserves the primary failure", async () => {
  let calls = 0;

  await assert.rejects(
    dispatch(
      Array.from({ length: 12 }, () => request("claude")),
      4,
      async () => {
        calls++;

        if (calls === 1) {
          throw Error("CLAUDE_RESULT_TURNS_2");
        }

        await new Promise<void>(resolve => setTimeout(resolve, 5));
        return "{}";
      },
      async (q, ask) => ask(q)
    ),
    /CLAUDE_RESULT_TURNS_2/
  );

  assert(calls <= 2);
});

test("v3 session persistence is disabled", () => {
  const c = invocation(request("claude"));

  assert(c.argv.includes("--no-session-persistence"));
  assert(!c.argv.includes("--safe-mode"));
  assert.equal(c.argv[c.argv.indexOf("--effort") + 1], "max");
  assert.equal(c.argv[c.argv.indexOf("--tools") + 1], "");
});

test("v4 Codex CLI disables shell and multi-agent", () => {
  const cfg = invocation(request("codex"));
  const argv = cfg.argv;

  const disabled = argv.flatMap((v, i) =>
    v === "--disable" ? [argv[i + 1]] : []
  );

  assert.deepEqual(
    disabled,
    ["shell_tool", "multi_agent"]
  );

  assert.equal(TRANSPORT_POLICY.version, 10);

  assert.equal(
    TRANSPORT_POLICY.codexNoticePolicy,
    "structured_on_success"
  );

  assert.equal(
    TRANSPORT_POLICY.claudeNoTextPolicy,
    "max_tokens_only"
  );
  assert.equal(
    TRANSPORT_POLICY.codexReconnectPolicy,
    "successful_turn_only"
  );

  assert(argv.includes("model_reasoning_effort=ultra"));
  assert.equal(argv[argv.indexOf("-m") + 1], A);
  assert.equal(argv[argv.indexOf("-s") + 1], "read-only");

  assert.equal(
    cfg.argvSha256,
    digest(JSON.stringify(argv))
  );
});

test("v4 Codex reconnect waiting-for-network regression", () => {
  const reconnect = {
    type: "error",
    message:
      "Reconnecting... waiting for network " +
      "(Connection failed: error sending request)",
  };

  assert(isCodexReconnect(reconnect));

  const x = decodeEvents(
    "codex",
    0,
    lines([
      cod[0],
      cod[1],
      reconnect,
      cod[2],
      cod[3],
    ])
  );

  assert.equal(x.rawText, "{}");
  assert.equal(x.finish, "turn_completed");

  assert.deepEqual(x.telemetry, {
    ...emptyTelemetry(),
    apiRetry: 1,
    noticeErrors: 1,
  });
});

test("v4 Codex multiple reconnects and streaming updates", () => {
  const events = [
    cod[0],
    cod[1],
    {
      type: "error",
      message: "Reconnecting... 1/5 (Connection failed)",
    },
    {
      type: "item.started",
      item: { id: "r1", type: "reasoning" },
    },
    {
      type: "item.updated",
      item: {
        id: "r1",
        type: "reasoning",
        text: "synthetic reasoning",
      },
    },
    {
      type: "item.completed",
      item: {
        id: "r1",
        type: "reasoning",
        text: "synthetic reasoning",
      },
    },
    {
      type: "error",
      message: "Reconnecting... 2/5 (Connection failed)",
    },
    {
      type: "item.started",
      item: { id: "a1", type: "agent_message" },
    },
    {
      type: "item.updated",
      item: {
        id: "a1",
        type: "agent_message",
        text: '{"d":"WRONG"}',
      },
    },
    {
      type: "item.completed",
      item: {
        id: "a1",
        type: "agent_message",
        text: '{"d":"KEEP"}',
      },
    },
    cod[3],
  ];

  const r = decodeEvents("codex", 0, lines(events));

  assert.equal(r.rawText, '{"d":"KEEP"}');
  assert.equal(r.telemetry.apiRetry, 2);
  assert.equal(r.telemetry.otherSystem, 2);
  assert.equal(r.usage.output, 4);

  assert(!JSON.stringify(r).includes("synthetic reasoning"));
  assert(!JSON.stringify(r).includes("WRONG"));
});

test("v4 Codex rejects disguised tool activity", () => {
  const reject = (e: object) =>
    assert.throws(
      () => decodeEvents(
        "codex",
        0,
        lines([cod[0], cod[1], e, cod[2], cod[3]])
      ),
      /CODEX_EVENT_2_/
    );

  const reconnect = {
    type: "error",
    message: "Reconnecting... 1/5 (Connection failed)",
  };

  reject({ ...reconnect, command: "unused" });
  reject({ ...reconnect, tool_use_id: "x" });
  reject({ ...reconnect, item: { type: "command_execution" } });
  reject({ ...reconnect, nested: { type: "web_search" } });
  reject({
    type: "error",
    code: "authentication_failed",
    message: "Authentication failed",
  });

  reject({
    type: "error",
    message: "Reconnecting...BAD",
    item: null,
  });

  reject({
    type: "warning",
    code: "model_fallback",
    message: "fallback",
  });

  for (const type of [
    "command_execution",
    "mcp_tool_call",
    "file_change",
    "collab_tool_call",
    "dynamic_tool_call",
    "function_call",
    "web_search",
    "computer_use",
  ]) {
    for (const stage of [
      "item.started",
      "item.updated",
      "item.completed",
    ]) {
      reject({ type: stage, item: { type } });
    }
  }

  reject({
    type: "item.updated",
    item: {
      type: "reasoning",
      nested: { command: "unused" },
    },
  });
});

test("v4 Codex terminal failure never becomes a successful turn", () => {
  const reconnect = {
    type: "error",
    message: "Reconnecting... 1/5 (429)",
  };

  const failed = {
    type: "turn.failed",
    error: { message: "429 Too Many Requests" },
  };

  assert.throws(
    () => decodeEvents(
      "codex",
      1,
      lines([cod[0], cod[1], reconnect, failed])
    ),
    /CODEX_TURN_FAILED/
  );

  assert.throws(
    () => decodeEvents(
      "codex",
      0,
      lines([cod[0], cod[1], cod[2], failed])
    ),
    /CODEX_TURN_FAILED/
  );

  assert.throws(
    () => decodeEvents(
      "codex",
      1,
      lines([cod[0], cod[1], reconnect, cod[2], cod[3]])
    ),
    /CLI_EXIT/
  );

  assert.throws(
    () => decodeEvents(
      "codex",
      0,
      lines([cod[0], cod[1], reconnect, cod[3]])
    ),
    /CODEX_FINAL_COUNT/
  );

  assert.throws(
    () => decodeEvents(
      "codex",
      0,
      lines([cod[0], cod[1], reconnect, cod[2], cod[2], cod[3]])
    ),
    /CODEX_FINAL_COUNT/
  );
});

test("v4 Codex pre-spawn retry and ambiguous failure isolation", async () => {
  let attempts = 0;

  const recovered = await boundedTransport(
    async () => {
      attempts++;

      if (attempts === 1) {
        throw new BeforeGenerationError(
          "SPAWN_RESOURCE_UNAVAILABLE"
        );
      }

      return decodeEvents("codex", 0, lines(cod));
    },
    () => false,
    async () => {}
  );

  assert.equal(attempts, 2);
  assert.equal(recovered.value.rawText, "{}");
  assert.equal(recovered.retries.length, 1);

  validateRetries(recovered.retries, "codex");

  for (const signals of [
    [],
    [{ type: "item.started", item: { type: "reasoning" } }],
    [{ type: "item.updated", item: { type: "agent_message" } }],
    [cod[2]],
  ]) {
    let n = 0;

    await assert.rejects(
      boundedTransport(
        async () => {
          n++;

          return decodeEvents(
            "codex",
            1,
            lines([
              cod[0],
              cod[1],
              ...signals,
              {
                type: "turn.failed",
                error: { message: "503 Connection failed" },
              },
            ])
          );
        },
        () => false,
        async () => assert.fail("AMBIGUOUS_RESAMPLING")
      ),
      /CODEX_TURN_FAILED/
    );

    assert.equal(n, 1);
  }
});

test("v4 Codex audit accepts reconnect telemetry only", () => {
  const q = request("codex");
  const cfg = invocation(q);

  const audit: Audit = {
    hash: computeRequestHash(q),
    responseSha256: digest("{}"),
    model: A,
    identity: "explicit_cli_model_not_echoed",
    reasoningEffort: "ultra",
    effortSource: "explicit_cli_argument_not_echoed",
    argvSha256: cfg.argvSha256,
    ...mockTiming("codex"),
    exitCode: 0,
    toolEvents: 0,
    cli: null,
    claudeOutput: null,

    usage: {
      input: 100,
      output: 20,
      reasoning: 10,
      cacheRead: 5,
      cacheWrite: 0,
    },

    telemetry: {
      ...emptyTelemetry(),
      apiRetry: 3,
      noticeErrors: 3,
      otherSystem: 4,
    },

    finish: "turn_completed",
    transportRetries: 0,
    retries: [],
  };

  verifyExecution(q, "{}", audit);

  for (const patch of [
    { thinking: 1 },
    { rateLimit: 1 },
    { apiRetry: -1 },
    { otherSystem: 0.5 },
  ]) {
    assert.throws(() =>
      verifyExecution(q, "{}", {
        ...audit,
        telemetry: { ...audit.telemetry, ...patch },
      })
    );
  }

  assert.throws(() =>
    verifyExecution(q, "{}", {
      ...audit,
      argvSha256: "0".repeat(64),
    })
  );
});

test("v4 Codex diagnostics retain safe event and item labels", () => {
  try {
    decodeEvents(
      "codex",
      0,
      lines([
        cod[0],
        cod[1],
        {
          type: "item.updated",
          item: { type: "command_execution" },
        },
        cod[2],
        cod[3],
      ])
    );

    assert.fail("EXPECTED_REJECTION");
  } catch (e) {
    assert.equal(
      publicErrorCode(e),
      "CODEX_EVENT_2_TYPE_ITEM_UPDATED_ITEM_COMMAND_EXECUTION"
    );
  }

  try {
    decodeEvents(
      "codex",
      0,
      lines([
        cod[0],
        cod[1],
        {
          type: "untrusted event with private text",
          item: { type: "private content" },
        },
        cod[2],
        cod[3],
      ])
    );

    assert.fail("EXPECTED_REJECTION");
  } catch (e) {
    const code = publicErrorCode(e);

    assert.match(
      code,
      /^CODEX_EVENT_2_TYPE_UNKNOWN_[A-F0-9]{12}_ITEM_UNKNOWN_[A-F0-9]{12}$/
    );

    assert(!code.includes("PRIVATE"));
  }
});

test("v10 nine-parent inheritance and immutable scoring", () => {
  const z = process.env.VB3D_REGISTRY_SHA256
    ? load()
    : generate(
        process.env.VB3D_DEV_KEY!,
        process.env.VB3D_DEV_RECEIPT!
      );

  assert.equal(
    new Set([
      V1.registry,
      V2.registry,
      V3.registry,
      V4.registry,
      V5.registry,
      V6.registry,
      V7.registry,
      V8.registry,
      V9.registry,
    ]).size,

    9
  );

  assert.equal(
    PARENTS.length,

    9
  );

  preserveExperiment(z);

  const scoreDrift = {
    ...z,
    code: {
      ...z.code,
      "stats.ts": "0".repeat(64),
    },
  };

  assert.throws(() =>
    preserveExperiment(scoreDrift), /UNCHANGED_CODE|STATS_DRIFT/
  );

  const armsDrift = {
    ...z,
    code: {
      ...z.code,
      "arms.ts": "0".repeat(64),
    },
  };

  assert.throws(() =>
    preserveExperiment(armsDrift), /UNCHANGED_CODE|ARM_DIGEST/
  );

  assert.throws(() =>
    preserveExperiment({
      ...z,
      code: {
        ...z.code,
        "d1.test.ts": "0".repeat(64),
      },
    }),
    /UNCHANGED_CODE|IMMUTABLE/
  );

  assert.throws(() =>
    preserveExperiment({
      ...z,

      code: {
        ...z.code,

        "provider.ts": "0".repeat(64),
      },
    }),

    /UNCHANGED_CODE/
  );

  const hardDrift = structuredClone(z);

  hardDrift.cases[0]!.hard = !hardDrift.cases[0]!.hard;

  assert.throws(() =>
    preserveExperiment(hardDrift), /EXPERIMENT_CONTENT_CHANGED/
  );

  for (let i = 1; i <= 9; i++) {
    const missing =
      structuredClone(z);

    delete missing.code[
      `../../fixtures/ablation-3d/v10/v${i}-abort.json`
    ];

    assert.throws(
      () => preserveExperiment(missing),

      /V10_CODE_SCOPE_DRIFT/
    );
  }
});

test("v5 Codex accepts multiline and fallback notices", () => {
  const notices = [
    {
      type: "error",
      message:
        "Reconnecting... 1/5: connection reset\n" +
        "transport unavailable",
    },
    {
      type: "error",
      message: "stream disconnected - retrying...",
    },
    {
      type: "warning",
      message: "WebSocket fallback to HTTPS",
      code: "transport_fallback",
      thread_id: "t",
    },
    {
      type: "warning",
      message: "普通状态通知",
      code: 100,
    },
    {
      type: "error",
      message: "Transient transport notice",
    },
  ];

  const x = decodeEvents("codex", 0, lines([
    cod[0],
    cod[1],
    ...notices,
    cod[2],
    cod[3],
  ]));

  assert.equal(x.rawText, "{}");
  assert.equal(x.finish, "turn_completed");

  assert.deepEqual(x.telemetry, {
    ...emptyTelemetry(),
    noticeErrors: 3,
    noticeWarnings: 2,
    apiRetry: 3,
    otherSystem: 2,
  });

  assert.equal(codexStreamUpdates(x.telemetry), 0);

  for (const n of notices) {
    assert(!JSON.stringify(x).includes(n.message));
  }
});

test("v5 Codex notice accounting separates item updates", () => {
  const x = decodeEvents("codex", 0, lines([
    cod[0],
    cod[1],
    {
      type: "warning",
      message: "ordinary warning",
    },
    {
      type: "item.updated",
      item: {
        id: "r1",
        type: "reasoning",
        text: "private reasoning",
      },
    },
    {
      type: "error",
      message: "Reconnecting... 1/5: interrupted",
    },
    {
      type: "item.updated",
      item: {
        id: "a1",
        type: "agent_message",
        text: "partial answer",
      },
    },
    {
      type: "item.completed",
      item: {
        id: "a1",
        type: "agent_message",
        text: "{}",
      },
    },
    cod[3],
  ]));

  assert.equal(x.rawText, "{}");
  assert.equal(x.telemetry.noticeErrors, 1);
  assert.equal(x.telemetry.noticeWarnings, 1);
  assert.equal(x.telemetry.apiRetry, 1);
  assert.equal(x.telemetry.otherSystem, 3);

  assert.equal(codexStreamUpdates(x.telemetry), 2);

  assert(!JSON.stringify(x).includes("partial answer"));
  assert(!JSON.stringify(x).includes("private reasoning"));
});

test("v5 Codex rejects malformed notice envelopes", () => {
  const base = {
    type: "error",
    message: "Reconnecting...",
  };

  const reject = (
    patch: object,
    expected: RegExp
  ) => {
    assert.throws(
      () => decodeEvents("codex", 0, lines([
        cod[0],
        cod[1],
        { ...base, ...patch },
        cod[2],
        cod[3],
      ])),
      expected
    );
  };

  reject({ message: null }, /_MESSAGE/);
  reject({ message: [] }, /_MESSAGE/);
  reject({ message: " \n " }, /_MESSAGE/);

  reject({ code: {} }, /_CODE/);
  reject({ code: [] }, /_CODE/);
  reject({ code: 0.5 }, /_CODE/);

  reject({ code: 401 }, /_POLICY/);
  reject({ code: "permission_denied" }, /_POLICY/);
  reject({ code: "model_fallback" }, /_POLICY/);
  reject({ code: "tool_call" }, /_POLICY/);

  reject({ item: null }, /_FIELDS/);
  reject({ extra: true }, /_FIELDS/);
  reject({ result: "{}" }, /_FIELDS/);
  reject({ message: { text: "x" } }, /_MESSAGE/);

  reject({ command: "unused" }, /_PAYLOAD/);

  reject({
    nested: { type: "command_execution" },
  }, /_PAYLOAD/);

  reject({
    thread_id: "foreign",
  }, /CODEX_THREAD_MISMATCH/);
});

test("v5 Codex notices cannot repair failed or invalid turns", async () => {
  const notice = {
    type: "warning",
    message: "stream disconnected - retrying...",
  };

  const cases: {
    exit: number;
    events: unknown[];
    expected: RegExp;
  }[] = [
    {
      exit: 0,
      events: [
        cod[0], cod[1], notice, cod[2],
        { type: "turn.failed" },
      ],
      expected: /CODEX_TURN_FAILED/,
    },
    {
      exit: 1,
      events: [
        cod[0], cod[1], notice, cod[2], cod[3],
      ],
      expected: /CLI_EXIT/,
    },
    {
      exit: 0,
      events: [
        cod[0], cod[1], notice, cod[3],
      ],
      expected: /CODEX_FINAL_COUNT/,
    },
    {
      exit: 0,
      events: [
        cod[0], cod[1], notice,
        cod[2], cod[2], cod[3],
      ],
      expected: /CODEX_FINAL_COUNT/,
    },
    {
      exit: 0,
      events: [
        cod[0], cod[1], notice, cod[2],
        { type: "turn.completed", usage: {} },
      ],
      expected: /CODEX_USAGE_VALUE/,
    },
  ];

  for (const c of cases) {
    let attempts = 0;

    await assert.rejects(
      boundedTransport(
        async () => {
          attempts++;

          return decodeEvents(
            "codex",
            c.exit,
            lines(c.events)
          );
        },
        () => false,
        async () => assert.fail("UNEXPECTED_RETRY")
      ),
      c.expected
    );

    assert.equal(attempts, 1);
  }
});

test("v5 Codex notice rejection diagnostics are sanitized", () => {
  for (const [patch, suffix] of [
    [{ item: null }, "FIELDS"],
    [{ code: {} }, "CODE"],
    [{ command: "unused" }, "PAYLOAD"],
    [{ code: "model_mismatch" }, "POLICY"],
    [{ message: null }, "MESSAGE"],
  ] as const) {
    try {
      decodeEvents("codex", 0, lines([
        cod[0],
        cod[1],
        {
          type: "error",
          message: "specific private diagnostic",
          ...patch,
        },
        cod[2],
        cod[3],
      ]));

      assert.fail("EXPECTED_REJECTION");
    } catch (e) {
      const code = publicErrorCode(e);

      assert.equal(
        code,
        "CODEX_EVENT_2_TYPE_ERROR_ITEM_NONE_" +
        suffix
      );

      assert(!code.includes("PRIVATE"));
    }
  }
});

function zeroTextClaudeStream(
  result: unknown,
  block: "thinking" | "redacted_thinking" =
    "thinking"
) {
  return [
    claInit,

    {
      type: "system",
      subtype: "thinking_tokens",
      session_id: "s",
      estimated_tokens: 128000,
      estimated_tokens_delta: 32,
    },

    {
      type: "assistant",
      session_id: "s",
      parent_tool_use_id: null,

      message: {
        model: B,

        content: [
          block === "thinking"
            ? {
                type: "thinking",
                thinking: "synthetic private thought",
              }
            : {
                type: "redacted_thinking",
              },
        ],
      },
    },

    {
      ...claResult,

      stop_reason: "max_tokens",

      result,

      usage: {
        ...claResult.usage,
        output_tokens: 128000,

        output_tokens_details: {
          thinking_tokens: 128000,
        },
      },

      modelUsage: {
        [B]: {
          canonicalModel: B,
          thinkingTokens: 128000,
          webSearchRequests: 0,
        },
      },
    },
  ];
}

test("v5 Claude pure thinking max_tokens permits no text blocks", () => {
  for (const block of [
    "thinking",
    "redacted_thinking",
  ] as const) {
    for (const result of ["", null, undefined]) {
      const x = decodeEvents(
        "claude",
        0,
        lines(zeroTextClaudeStream(result, block))
      );

      assert.equal(x.rawText, "");
      assert.equal(x.finish, "max_tokens");

      assert.equal(x.usage.output, 128000);
      assert.equal(x.usage.reasoning, 128000);

      assert.equal(x.telemetry.thinking, 1);

      assert.equal(
        x.telemetry.zeroTextTruncations,
        1
      );

      assert.equal(
        digest(x.rawText),
        "e3b0c44298fc1c149afbf4c8996fb924" +
        "27ae41e4649b934ca495991b7852b855"
      );

      assert(!JSON.stringify(x).includes("private thought"));
    }
  }
});

test("v5 Claude zero text never bypasses terminal or model checks", () => {
  const events = zeroTextClaudeStream("");

  const patchResult = (patch: object) =>
    decodeEvents("claude", 0, lines([
      ...events.slice(0, -1),
      { ...events.at(-1)!, ...patch },
    ]));

  assert.throws(
    () => patchResult({ stop_reason: "end_turn" }),
    /CLAUDE_FINAL_TEXT_MISSING/
  );

  assert.throws(
    () => patchResult({ result: "{}" }),
    /CLAUDE_UNBOUND_TRUNCATION_TEXT/
  );

  assert.throws(
    () => patchResult({ result: 0 }),
    /CLAUDE_UNBOUND_TRUNCATION_TEXT/
  );

  assert.throws(
    () => patchResult({ is_error: true }),
    /CLAUDE_RESULT_IS_ERROR/
  );

  assert.throws(
    () => patchResult({ num_turns: 2 }),
    /CLAUDE_CONTINUATION_MESSAGE_ID/
  );

  assert.throws(
    () => patchResult({ permission_denials: [{}] }),
    /CLAUDE_PERMISSION_DENIAL/
  );

  assert.throws(
    () => decodeEvents("claude", 0, lines([
      events[0],
      events[1],
      events[3],
    ])),
    /CLAUDE_ASSISTANT_MISSING/
  );

  assert.throws(
    () => decodeEvents("claude", 0, lines([
      events[0],
      {
        type: "assistant",
        session_id: "s",
        message: {
          model: "different",
          content: [{ type: "thinking" }],
        },
      },
      events[3],
    ])),
    /CLAUDE_MODEL_ASSISTANT/
  );

  assert.throws(
    () => decodeEvents("claude", 0, lines([
      events[0],
      {
        type: "assistant",
        session_id: "s",
        message: {
          model: B,
          content: [{ type: "tool_use" }],
        },
      },
      events[3],
    ])),
    /CLAUDE_TOOL/
  );

  assert.throws(
    () => decodeEvents("claude", 1, lines(events)),
    /CLI_NONZERO_EXIT/
  );
});

test("v5 Claude zero text remains an invalid draft with genuine accounting", async () => {
  const x = decodeEvents(
    "claude",
    0,
    lines(zeroTextClaudeStream(null))
  );

  const ledger = new TruncationLedger();

  let h = "";
  let prompt = "";
  let calls = 0;

  const z = await play(
    "F01",
    { k: "F", text: "双层板 50×40mm" },
    "E",
    1,
    async q => {
      calls++;

      if (q.providerId === "codex") {
        return JSON.stringify(answer("HOLD"));
      }

      h = computeRequestHash(q);
      prompt = q.prompt;

      ledger.record(h, prompt, x.rawText);

      return "";
    }
  );

  assert.equal(calls, 2);

  assert.deepEqual(
    ledger.restoreAccounting([z]),
    [h]
  );

  assert.equal(z.drafts[1], null);
  assert.equal(z.calls[1]!.hash, h);
  assert.equal(z.calls[1]!.outputChars, 0);

  assert.equal(
    z.calls[1]!.estTokens,
    Math.ceil(Buffer.byteLength(prompt, "utf8") / 3)
  );

  assert.equal(x.usage.reasoning, 128000);
  assert.equal(x.usage.output, 128000);
});

test("v5 telemetry rejects impossible notice and truncation totals", () => {
  const codex = {
    ...emptyTelemetry(),
    noticeErrors: 2,
    noticeWarnings: 1,
    apiRetry: 2,
    otherSystem: 4,
  };

  assertTelemetryRow(
    "codex",
    codex,
    "turn_completed",
    digest("{}")
  );

  assert.equal(codexStreamUpdates(codex), 3);

  for (const patch of [
    { apiRetry: 4 },
    { otherSystem: 0 },
    { noticeErrors: -1 },
    { noticeWarnings: 0.5 },
    { thinking: 1 },
    { zeroTextTruncations: 1 },
  ]) {
    assert.throws(() =>
      assertTelemetryRow(
        "codex",
        { ...codex, ...patch },
        "turn_completed",
        digest("{}")
      )
    );
  }

  const claude = {
    ...emptyTelemetry(),
    zeroTextTruncations: 1,
  };

  assertTelemetryRow(
    "claude",
    claude,
    "max_tokens",
    digest("")
  );

  assert.throws(() =>
    assertTelemetryRow(
      "claude",
      claude,
      "end_turn",
      digest("")
    )
  );

  assert.throws(() =>
    assertTelemetryRow(
      "claude",
      claude,
      "max_tokens",
      digest("{}")
    )
  );

  assert.throws(() =>
    assertTelemetryRow(
      "claude",
      { ...claude, noticeWarnings: 1 },
      "max_tokens",
      digest("")
    )
  );

  assert.throws(() =>
    assertTelemetryRow(
      "claude",
      { ...claude, zeroTextTruncations: 2 },
      "max_tokens",
      digest("")
    )
  );
});

test("v5 frozen gateway persists and exactly replays empty Claude output", async () => {
  const root = realpathSync(tmpdir());

  const dir = mkdtempSync(
    join(root, "vb3d-empty-")
  );

  const q: LlmRequest = {
    ...request("claude"),
    purpose: "vb3d-F01-E-blind",
  };

  const h = computeRequestHash(q);

  const decoded = decodeEvents(
    "claude",
    0,
    lines(zeroTextClaudeStream(undefined))
  );

  const cfg = invocation(q);

  const audit: Audit = {
    hash: h,
    responseSha256: digest(decoded.rawText),

    model: decoded.actualModel,
    identity: decoded.identity,

    reasoningEffort: cfg.effort,
    effortSource: "explicit_cli_argument_not_echoed",

    argvSha256: cfg.argvSha256,

    ...mockTiming("claude"),
    exitCode: 0,
    toolEvents: 0,
    cli: decoded.cli,
    claudeOutput: decoded.claudeOutput,

    usage: decoded.usage,
    telemetry: decoded.telemetry,
    finish: decoded.finish,

    transportRetries: 0,
    retries: [],
  };

  let providerCalls = 0;

  try {
    verifyExecution(q, decoded.rawText, audit);

    const live = await callLlm(q, {
      mode: "live",
      cacheDir: dir,
      timeoutMs: GATEWAY_TIMEOUT_MS,

      providerImpl: async (received, ms) => {
        providerCalls++;

        assert.equal(ms, GATEWAY_TIMEOUT_MS);

        assert.equal(
          computeRequestHash(received),
          h
        );

        return {
          rawText: decoded.rawText,
          actualModel: B,
          latencyMs: 1,
        };
      },
    });

    assert(live, "V5_EMPTY_GATEWAY_LIVE");

    assert.equal(live.fromCache, false);
    assert.equal(live.requestedHash, h);
    assert.equal(live.record.requestHash, h);
    assert.equal(live.record.rawText, "");
    assert.equal(live.record.actualModel, B);

    verifyExecution(
      q,
      live.record.rawText,
      audit
    );

    const path = getCacheFilePath(
      dir,
      q.purpose,
      h
    );

    const stored = JSON.parse(
      readFileSync(path, "utf8")
    );

    assert.deepEqual(stored, live.record);
    assert.equal(stored.rawText, "");

    const replay = await callLlm(q, {
      mode: "replay",
      cacheDir: dir,
      timeoutMs: GATEWAY_TIMEOUT_MS,

      providerImpl: async () => {
        assert.fail("FORBIDDEN_REPLAY_PROVIDER");
      },
    });

    assert(replay, "V5_EMPTY_GATEWAY_REPLAY");

    assert.equal(replay.fromCache, true);
    assert.equal(replay.replayMatch, "exact");
    assert.equal(replay.requestedHash, h);

    assert.deepEqual(
      replay.record,
      live.record
    );

    assert.equal(replay.record.rawText, "");

    verifyExecution(
      q,
      replay.record.rawText,
      audit
    );

    assert.equal(providerCalls, 1);

    assert.throws(() =>
      verifyExecution(q, "{}", audit)
    );
  } finally {
    assert(
      dirname(dir) === root &&
      basename(dir).startsWith("vb3d-empty-") &&
      !lstatSync(dir).isSymbolicLink() &&
      realpathSync(dir) === dir,
      "TEMP_OWNERSHIP"
    );

    rmSync(dir, {
      recursive: true,
      force: false,
      maxRetries: 3,
    });
  }
});

function manualClock() {
  let time = 0;
  let sequence = 0;

  const pending = new Map<number, {
    deadline: number;
    callback: () => void;
  }>();

  const clock: CliClock = {
    now: () => time,

    arm(delayMs, callback) {
      assert(
        Number.isSafeInteger(delayMs) &&
        delayMs > 0
      );

      const id = ++sequence;

      pending.set(id, {
        deadline: time + delayMs,
        callback,
      });

      return () => {
        pending.delete(id);
      };
    },
  };

  function advanceTo(target: number) {
    assert(target >= time);

    while (true) {
      const next = [...pending.entries()]
        .sort((a, b) =>
          a[1].deadline - b[1].deadline ||
          a[0] - b[0]
        )[0];

      if (!next || next[1].deadline > target) {
        break;
      }

      pending.delete(next[0]);

      time = Math.max(time, next[1].deadline);

      next[1].callback();
    }

    time = target;
  }

  return {
    clock,

    advanceTo,

    jumpTo(target: number) {
      // 模拟事件循环繁忙，截止回调尚未执行。
      assert(target >= time);

      time = target;
    },

    pending: () => pending.size,
  };
}

test("v6 frozen concurrency and timeout budgets", () => {
  const p = TRANSPORT_POLICY;

  assert.equal(p.version, 10);

  assert.equal(p.globalLimit, 4);
  assert.equal(p.claudeLimit, 2);

  assert.equal(p.timeoutMs, 7_200_000);

  assert.deepEqual(p.idleTimeoutMs, {
    codex: 1_200_000,
    claude: 1_800_000,
  });

  assert.equal(p.gatewayTimeoutMs, 30_000_000);

  assert.equal(
    p.timeoutRetryPolicy,
    "forbidden"
  );

  assert.equal(
    p.idleRefresh,
    "nonempty_stdout_bytes"
  );

  const worstAttempts =
    (p.retryDelaysMs.length + 1) *
      p.timeoutMs +
    p.retryDelaysMs.reduce((a, b) => a + b, 0);

  assert(
    p.gatewayTimeoutMs >=
      worstAttempts +
      4 * p.terminationGraceMs
  );

  assert(p.idleTimeoutMs.codex > 925436);
  assert(p.idleTimeoutMs.claude > 1500367);
});

test("v6 healthy Claude stream survives the former 30-minute wall", () => {
  const time = manualClock();

  const failures: CliTimeoutError[] = [];

  const w = watchCli(
    TIMEOUT_MS,
    TRANSPORT_POLICY.idleTimeoutMs.claude,
    e => failures.push(e),
    time.clock
  );

  for (let i = 1; i <= 7; i++) {
    time.advanceTo(i * 600_000);

    assert.equal(w.stdout(128), true);
    assert.equal(time.pending(), 1);
  }

  time.advanceTo(4_300_000);

  const result = w.finish();

  assert(result);

  assert.deepEqual(result, {
    elapsedMs: 4_300_000,
    maxSilenceMs: 600_000,
    lastSilenceMs: 100_000,
    stdoutBytes: 896,
    stdoutChunks: 7,
  });

  assert.equal(failures.length, 0);
  assert.equal(time.pending(), 0);

  time.advanceTo(20_000_000);

  assert.equal(failures.length, 0);
});

test("v6 nonempty stdout refreshes idle but cannot extend wall", () => {
  const time = manualClock();

  const failures: CliTimeoutError[] = [];

  const w = watchCli(
    TIMEOUT_MS,
    TRANSPORT_POLICY.idleTimeoutMs.claude,
    e => failures.push(e),
    time.clock
  );

  for (let i = 1; i <= 11; i++) {
    time.advanceTo(i * 600_000);

    assert(w.stdout(256));
  }

  time.advanceTo(TIMEOUT_MS - 1);

  assert.equal(failures.length, 0);

  assert(w.stdout(1));

  time.advanceTo(TIMEOUT_MS);

  assert.equal(failures.length, 1);

  const e = failures[0]!;

  assert.equal(e.message, "CLI_TIMEOUT");

  assert.equal(e.timing.elapsedMs, TIMEOUT_MS);
  assert.equal(e.timing.lastSilenceMs, 1);
  assert.equal(e.timing.stdoutChunks, 12);

  assert.equal(w.stdout(100), false);
  assert.equal(w.finish(), undefined);

  time.advanceTo(TIMEOUT_MS * 2);

  assert.equal(failures.length, 1);
  assert.equal(time.pending(), 0);
});

test("v6 stdout silence covers first byte, intermediate gaps and zero chunks", () => {
  for (const provider of [
    "codex",
    "claude",
  ] as const) {
    const idle =
      TRANSPORT_POLICY.idleTimeoutMs[provider];

    {
      const time = manualClock();

      const failures: CliTimeoutError[] = [];

      const w = watchCli(
        TIMEOUT_MS,
        idle,
        e => failures.push(e),
        time.clock
      );

      time.advanceTo(idle - 1);

      assert(w.stdout(0));

      time.advanceTo(idle);

      assert.equal(failures.length, 1);

      assert.equal(
        failures[0]!.message,
        "CLI_IDLE_TIMEOUT"
      );

      assert.equal(
        failures[0]!.timing.stdoutBytes,
        0
      );

      assert.equal(w.finish(), undefined);
    }

    {
      const time = manualClock();

      const failures: CliTimeoutError[] = [];

      const w = watchCli(
        TIMEOUT_MS,
        idle,
        e => failures.push(e),
        time.clock
      );

      time.advanceTo(1000);

      assert(w.stdout(128));

      // 初始定时器到期时应重新检查最近一次字节时间。
      time.advanceTo(idle);

      assert.equal(failures.length, 0);

      time.advanceTo(idle + 999);

      assert.equal(failures.length, 0);

      time.advanceTo(idle + 1000);

      assert.equal(failures.length, 1);

      assert.equal(
        failures[0]!.timing.lastSilenceMs,
        idle
      );

      assert.equal(time.pending(), 0);
    }
  }
});

test("v6 delayed timer cannot be bypassed by late stdout or close", () => {
  for (const mode of ["stdout", "close"]) {
    const time = manualClock();

    const failures: CliTimeoutError[] = [];

    const w = watchCli(
      1000,
      400,
      e => failures.push(e),
      time.clock
    );

    time.advanceTo(100);

    assert(w.stdout(1));

    // 不运行定时器回调，直接越过静默截止时间。
    time.jumpTo(501);

    if (mode === "stdout") {
      assert.equal(w.stdout(100), false);
    } else {
      assert.equal(w.finish(), undefined);
    }

    assert.equal(failures.length, 1);

    assert.equal(
      failures[0]!.message,
      "CLI_IDLE_TIMEOUT"
    );

    assert.equal(
      failures[0]!.timing.stdoutBytes,
      1
    );

    assert.equal(time.pending(), 0);
  }

  // 两个截止时间完全重合时，总时限优先。
  const time = manualClock();

  const failures: CliTimeoutError[] = [];

  watchCli(
    1000,
    1000,
    e => failures.push(e),
    time.clock
  );

  time.advanceTo(1000);

  assert.equal(failures[0]!.message, "CLI_TIMEOUT");
});

test("v6 both timeout classes forbid external resampling", async () => {
  for (const code of [
    "CLI_TIMEOUT",
    "CLI_IDLE_TIMEOUT",
  ] as const) {
    let attempts = 0;

    const e = new CliTimeoutError(code, {
      elapsedMs: 1_800_000,
      maxSilenceMs: 1_800_000,
      lastSilenceMs: 1_800_000,
      stdoutBytes: 0,
      stdoutChunks: 0,
    });

    assert(!(e instanceof BeforeGenerationError));

    await assert.rejects(
      boundedTransport(
        async () => {
          attempts++;

          throw e;
        },
        () => false,
        async () => assert.fail("TIMEOUT_RESAMPLED")
      ),
      error => error === e
    );

    assert.equal(attempts, 1);

    assert.equal(publicErrorCode(e), code);
  }
});

test("v6 timing audit rejects deadline and evidence drift", () => {
  for (const p of ["codex", "claude"] as const) {
    const a = mockTiming(p);

    assertTimingAudit(p, a);

    for (const patch of [
      { timeoutMs: 1_800_000 },
      { idleTimeoutMs: 1 },
      { gatewayTimeoutMs: TIMEOUT_MS },
    ]) {
      assert.throws(() =>
        assertTimingAudit(p, {
          ...a,
          ...patch,
        })
      );
    }

    for (const patch of [
      { elapsedMs: -1 },
      { elapsedMs: TIMEOUT_MS },
      { maxSilenceMs: a.idleTimeoutMs },
      { maxSilenceMs: 3 },
      { lastSilenceMs: 2 },
      { stdoutBytes: 0 },
      { stdoutChunks: 0 },
      { stdoutChunks: 513 },
      { elapsedMs: 1.5 },
      {
        stdoutBytes:
          TRANSPORT_POLICY.maxStdoutBytes + 1,
      },
    ]) {
      assert.throws(() =>
        assertTimingAudit(p, {
          ...a,
          timing: {
            ...a.timing,
            ...patch,
          },
        })
      );
    }
  }

  const peaks = emptyTimingPeaks();

  mergeTiming(peaks, "claude", {
    elapsedMs: 3_000_000,
    maxSilenceMs: 1000,
    lastSilenceMs: 0,
    stdoutBytes: 100000,
    stdoutChunks: 5000,
  });

  mergeTiming(peaks, "claude", {
    elapsedMs: 1_500_367,
    maxSilenceMs: 90000,
    lastSilenceMs: 0,
    stdoutBytes: 100000,
    stdoutChunks: 2510,
  });

  assert.deepEqual(peaks.claude, {
    elapsedMs: 3_000_000,
    maxSilenceMs: 90000,
  });

  assert.deepEqual(peaks.codex, {
    elapsedMs: 0,
    maxSilenceMs: 0,
  });
});

test("v6 timeout stops dispatch before process cleanup finishes", async () => {
  const jobs = Array.from(
    { length: 20 },
    () => request("codex")
  );

  let calls = 0;
  let completed = 0;
  let stopSignals = 0;

  const primary = new CliTimeoutError(
    "CLI_IDLE_TIMEOUT",
    {
      elapsedMs: 1_200_000,
      maxSilenceMs: 1_200_000,
      lastSilenceMs: 1_200_000,
      stdoutBytes: 0,
      stdoutChunks: 0,
    }
  );

  await assert.rejects(
    dispatch(
      jobs,
      4,

      async (_q, stop) => {
        const index = ++calls;

        if (index === 1) {
          await Promise.resolve();

          stop(primary);

          // 模拟 taskkill 及进程 close 等待阶段。
          await new Promise<void>(resolve =>
            setTimeout(resolve, 20)
          );

          throw primary;
        }

        await new Promise<void>(resolve =>
          setTimeout(resolve, 2)
        );

        completed++;

        return "{}";
      },

      async (q, ask) => ask(q),

      () => {
        stopSignals++;
      }
    ),

    e => e === primary
  );

  assert.equal(calls, 4);
  assert.equal(completed, 3);
  assert.equal(stopSignals, 1);
});

test("v6 frozen gateway forwards timeout and does not preempt the injected provider", async () => {
  const root = realpathSync(tmpdir());

  const dir = mkdtempSync(
    join(root, "vb3d-clock-")
  );

  try {
    for (const [i, ms] of [
      1000,
      GATEWAY_TIMEOUT_MS,
    ].entries()) {
      const q: LlmRequest = {
        ...request("claude"),

        purpose:
          "vb3d-synthetic-timeout-" + i,
      };

      const h = computeRequestHash(q);

      let calls = 0;

      let providerFinished = false;

      const result = await callLlm(q, {
        mode: "live",
        cacheDir: dir,
        timeoutMs: ms,

        providerImpl: async (received, actualMs) => {
          calls++;

          assert.equal(
            actualMs,
            ms,
            "V6_GATEWAY_TIMEOUT_NOT_FORWARDED"
          );

          assert.equal(
            computeRequestHash(received),
            h
          );

          if (i === 0) {
            // 故意超过传入的 1000 ms。
            // 用于识别独立于 provider 的网关截止机制。
            await new Promise<void>(resolve =>
              setTimeout(resolve, 1250)
            );
          }

          providerFinished = true;

          return {
            rawText: "{}",
            actualModel: B,
            latencyMs: i === 0 ? 1250 : 1,
          };
        },
      });

      assert(result, "V6_GATEWAY_RESULT_MISSING");

      assert.equal(
        providerFinished,
        true,
        "V6_GATEWAY_PREEMPTED_PROVIDER"
      );

      assert.equal(calls, 1);

      assert.equal(result.requestedHash, h);
      assert.equal(result.fromCache, false);

      const replay = await callLlm(q, {
        mode: "replay",
        cacheDir: dir,

        timeoutMs: GATEWAY_TIMEOUT_MS,

        providerImpl: async () => {
          assert.fail("FORBIDDEN_REPLAY_PROVIDER");
        },
      });

      assert(replay);

      assert.equal(replay.fromCache, true);
      assert.equal(replay.replayMatch, "exact");

      assert.deepEqual(
        replay.record,
        result.record
      );
    }
  } finally {
    assert(
      dirname(dir) === root &&
      basename(dir).startsWith("vb3d-clock-") &&
      !lstatSync(dir).isSymbolicLink() &&
      realpathSync(dir) === dir,
      "TEMP_OWNERSHIP"
    );

    rmSync(dir, {
      recursive: true,
      force: false,
      maxRetries: 3,
    });
  }
});

test("v6 protects the complete v5 aborted inventory", () => {
  const bytes = readFileSync(
    new URL(
      "../../fixtures/ablation-3d/v6/v5-abort.json",
      import.meta.url
    )
  );

  const incident = JSON.parse(
    bytes.toString("utf8")
  );

  const files: Record<string, string> =
    incident.files;

  assert.equal(incident.runId, V5.runId);

  assert.equal(
    incident.protocol,
    V5.protocol
  );

  assert.equal(
    incident.registry,
    V5.registry
  );

  assert.equal(
    incident.observedFailure.requestHash,
    V5_FAILED_REQUEST
  );

  assert.equal(
    incident.observedFailure.persistedCallsAtFailure,
    269
  );

  assert.equal(
    incident.persistedCodexRecords,
    264
  );

  assert.equal(
    incident.persistedClaudeRecords,
    6
  );

  assert.equal(incident.scored, false);
  assert.equal(incident.reusedByV6, false);

  assert.equal(
    Object.keys(files).length,
    541
  );

  verifyFifthInventory(files);

  const record = Object.keys(files).find(
    k => k.startsWith("records/")
  )!;

  const h = record.split("/").at(-1)!
    .replace(/\.json$/, "");

  const missingAudit = { ...files };

  delete missingAudit[`audit/${h}.json`];

  assert.throws(() =>
    verifyFifthInventory(missingAudit)
  );

  const badDigest = {
    ...files,
    [record]: "invalid",
  };

  assert.throws(() =>
    verifyFifthInventory(badDigest),
    /V5_HISTORICAL_DIGEST/
  );

  const failedPresent = { ...files };

  const replacement = record.replace(
    h,
    V5_FAILED_REQUEST
  );

  failedPresent[replacement] = files[record]!;

  failedPresent[`audit/${V5_FAILED_REQUEST}.json`] =
    files[`audit/${h}.json`]!;

  delete failedPresent[record];
  delete failedPresent[`audit/${h}.json`];

  assert.throws(() =>
    verifyFifthInventory(failedPresent),
    /V5_FAILED_REQUEST_PRESENT/
  );
});

test("v6 reconstructs the v5 failed R04 blind request without reading answers", async () => {
  const z = process.env.VB3D_REGISTRY_SHA256
    ? load()
    : generate(
        process.env.VB3D_DEV_KEY!,
        process.env.VB3D_DEV_RECEIPT!
      );

  const c = z.cases.find(
    c => c.id === "R04"
  );

  assert(c);

  const received: LlmRequest[] = [];

  await play(
    c.id,
    c.x,
    "E",
    1,

    async q => {
      received.push(q);

      // 合成回答只用于触发 E 组已有调用顺序。
      return JSON.stringify(answer("HOLD"));
    }
  );

  assert.equal(received.length, 2);

  const first = received[0]!;
  const blind = received[1]!;

  assert.equal(first.providerId, "codex");

  assert.equal(blind.providerId, "claude");

  assert.equal(
    blind.purpose,
    "vb3d-R04-E-blind"
  );

  assert.equal(blind.sampleId, 1);
  assert.equal(blind.model, B);

  assert.deepEqual(
    blind.params,
    { reasoningEffort: "max" }
  );

  assert.equal(
    blind.prompt,
    first.prompt
  );

  assert.equal(
    Buffer.byteLength(blind.prompt, "utf8"),
    6860
  );

  assert.equal(
    computeRequestHash(blind),
    V5_FAILED_REQUEST
  );
});

test("v6 128000 output tokens with end_turn remain a genuine answer", () => {
  const result = {
    ...claResult,

    stop_reason: "end_turn",

    usage: {
      ...claResult.usage,

      output_tokens: 128000,

      output_tokens_details: {
        thinking_tokens: 127802,
      },
    },

    modelUsage: {
      [B]: {
        canonicalModel: B,
        thinkingTokens: 127802,
        webSearchRequests: 0,
      },
    },
  };

  const x = decodeEvents(
    "claude",
    0,
    lines([
      claInit,

      {
        type: "assistant",
        session_id: "s",

        message: {
          model: B,

          content: [{
            type: "thinking",
            thinking: "synthetic",
          }],
        },
      },

      claAssistant,
      result,
    ])
  );

  assert.equal(x.finish, "end_turn");
  assert.equal(x.rawText, "{}");

  assert.equal(x.usage.output, 128000);
  assert.equal(x.usage.reasoning, 127802);

  assert.equal(
    x.telemetry.zeroTextTruncations,
    0
  );
});

test("v7 loopback TCP reset signature permits bounded recovery", () => {
  const events = transportFailureStream({
    status: null,
    retries: 10,
    synthetic: false,
  });

  const failure = classifyPreGeneration(
    events,
    1,
    B
  );

  assert(failure instanceof BeforeGenerationError);

  const proof = failure.proof;

  assert.equal(
    proof.reason,
    "CLAUDE_PREGEN_TRANSIENT"
  );

  assert.equal(proof.status, null);

  assert.equal(proof.internalApiRetries, 10);

  assert.equal(
    proof.retriesAfterProgress,
    10
  );

  assert.equal(proof.realTextBlocks, 0);

  assert.equal(proof.discardedInputTokens, 0);
  assert.equal(proof.discardedOutputTokens, 0);

  assertRetryProof(proof, "claude");

  assert.throws(
    () => decodeEvents("claude", 1, lines(events)),
    BeforeGenerationError
  );
});

test("v7 transient status allowlist is exact and type-safe", () => {
  for (const status of [
    408,
    429,
    500,
    502,
    503,
    504,
    529,
  ]) {
    const e = classifyPreGeneration(
      transportFailureStream({
        status,
        retries: 0,
      }),
      1,
      B
    );

    assert(e instanceof BeforeGenerationError);
  }

  for (const status of [
    0,
    400,
    401,
    403,
    404,
    422,
    501,
    "503",
    "null",
    false,
    undefined,
  ]) {
    const events = replaceFailureTerminal(
      transportFailureStream(),
      { api_error_status: status }
    );

    assert.equal(
      classifyClaudeFailure(events, 1, B),
      null
    );
  }
});

test("v7 explicit null requires complete retry exhaustion", () => {
  for (const retries of [0, 1, 2, 9]) {
    const events = transportFailureStream({
      status: null,
      retries,
    });

    assert.equal(
      classifyClaudeFailure(events, 1, B),
      null
    );
  }

  for (const patch of [
    { attempt: 9 },
    { max_retries: 11 },
    { error_status: 401 },
    { error_status: undefined },
    { error_status: "503" },
    { error: "authentication_error" },
    {
      error: {
        type: "permission_denied",
      },
    },
  ]) {
    const events = transportFailureStream();

    events[5] = {
      ...events[5],
      ...patch,
    };

    assert.equal(
      classifyClaudeFailure(events, 1, B),
      null
    );
  }
});

test("v7 mixed transient statuses remain recoverable", () => {
  const events = transportFailureStream();

  const statuses = [
    null, 503, 502, 504, 429,
    null, 408, 500, 529, null,
  ];

  for (let i = 0; i < 10; i++) {
    events[i + 1] = {
      ...events[i + 1],
      error_status: statuses[i],
    };
  }

  const e = classifyPreGeneration(
    events,
    1,
    B
  );

  assert(e instanceof BeforeGenerationError);

  const proof = e.proof;

  assert.equal(
    proof.reason,
    "CLAUDE_PREGEN_TRANSIENT"
  );

  assert.deepEqual(
    proof.retryTrace.map(r => r.status),
    statuses
  );
});

test("v7 exhausted thinking-only failure is a separate retry class", () => {
  const events = transportFailureStream({
    progress: true,
  });

  const e = classifyClaudeFailure(
    events,
    1,
    B
  );

  assert(e instanceof ClaudeStreamLostError);

  assert(!(e instanceof BeforeGenerationError));

  assert.equal(
    classifyPreGeneration(events, 1, B),
    null
  );

  const proof = e.proof;

  assert.equal(
    proof.reason,
    "CLAUDE_TRANSPORT_STREAM_LOST"
  );

  assert.equal(proof.internalApiRetries, 10);

  assert.equal(proof.discardedThinkingEvents, 1);
  assert.equal(proof.discardedThinkingBlocks, 1);

  assert.equal(proof.discardedInputTokens, 2);
  assert.equal(proof.discardedOutputTokens, 32000);
  assert.equal(proof.discardedReasoningTokens, 32000);
  assert.equal(proof.discardedCacheWriteTokens, 7413);

  assert.equal(proof.realTextBlocks, 0);

  assert(!JSON.stringify(proof).includes("synthetic hidden"));
  assert(!JSON.stringify(proof).includes("transport failure"));

  assertRetryProof(proof, "claude");
});

test("v7 progress after the retry sequence invalidates exhaustion", () => {
  const events = transportFailureStream({
    progress: true,
  });

  events.splice(events.length - 2, 0, {
    type: "system",
    subtype: "thinking_tokens",
    session_id: "s",
    estimated_tokens: 33000,
    estimated_tokens_delta: 32,
  });

  assert.equal(
    classifyClaudeFailure(events, 1, B),
    null
  );
});

test("v7 contradictions and visible output prevent stream retry", () => {
  const original = transportFailureStream({
    progress: true,
  });

  const terminal = original.at(-1)!;

  for (const patch of [
    { is_error: false },
    { stop_reason: "end_turn" },
    { stop_reason: "max_tokens" },
    { stop_reason: "refusal" },
    { num_turns: 2 },
    { safety_stops: 1 },
    { safety_stops: undefined },
    { permission_denials: [{}] },
    { result: '{"d":"KEEP"}' },
    { modelUsage: { "wrong-model": {} } },
    { subagent_stats: { spawned: 1 } },

    {
      usage: {
        ...(terminal.usage as object),
        output_tokens: 32001,
      },
    },

    {
      usage: {
        ...(terminal.usage as object),

        output_tokens_details: {
          thinking_tokens: 31999,
        },
      },
    },

    {
      usage: {
        ...(terminal.usage as object),

        server_tool_use: {
          web_search_requests: 1,
          web_fetch_requests: 0,
        },
      },
    },
  ]) {
    const events = replaceFailureTerminal(
      original,
      patch
    );

    assert.equal(
      classifyClaudeFailure(events, 1, B),
      null
    );
  }

  assert.equal(
    classifyClaudeFailure(original, 0, B),
    null
  );

  assert.equal(
    classifyClaudeFailure(original, null, B),
    null
  );
});

test("v7 error path rejects tools, unknown frames and foreign sessions", () => {
  for (const extra of [
    {
      type: "user",
      session_id: "s",
    },

    {
      type: "system",
      subtype: "task_started",
      session_id: "s",
    },

    {
      type: "system",
      subtype: "status",
      session_id: "foreign",
    },

    {
      type: "assistant",
      session_id: "s",

      message: {
        model: B,

        content: [{
          type: "tool_use",
        }],
      },
    },

    {
      type: "assistant",
      session_id: "s",

      message: {
        model: B,

        content: [{
          type: "text",
          text: "",
        }],
      },
    },

    {
      type: "system",
      subtype: "status",
      session_id: "s",
      nested: {
        command: "unused",
      },
    },

    {
      type: "system",
      subtype: "unknown_failure_metadata",
      session_id: "s",
    },
  ]) {
    const events = transportFailureStream({
      progress: true,
    });

    events.splice(1, 0, extra);

    assert.equal(
      classifyClaudeFailure(events, 1, B),
      null
    );
  }
});

test("v7 stream recovery records discarded work and retains the first success", async () => {
  let attempts = 0;

  const delays: number[] = [];

  const decisions: string[] = [];

  const result = await boundedTransport(
    async () => {
      attempts++;

      if (attempts <= 2) {
        return decodeEvents(
          "claude",
          1,
          lines(transportFailureStream({
            progress: true,
          }))
        );
      }

      return decodeEvents(
        "claude",
        0,
        lines([
          claInit,

          {
            ...claAssistant,

            message: {
              model: B,

              content: [{
                type: "text",
                text: "invalid JSON",
              }],
            },
          },

          {
            ...claResult,
            result: "invalid JSON",
          },
        ])
      );
    },

    () => false,

    async ms => {
      delays.push(ms);
    },

    "claude",

    notice => {
      decisions.push(notice.decision);
    }
  );

  assert.equal(attempts, 3);

  assert.equal(
    result.value.rawText,
    "invalid JSON"
  );

  assert.deepEqual(
    delays,
    [30000, 90000]
  );

  assert.deepEqual(
    decisions,
    ["RETRY", "RETRY"]
  );

  const totals = emptyTransport();

  mergeTransport(
    totals,
    "claude",
    result.retries
  );

  assert.equal(totals.retries, 2);

  assert.equal(totals.streamLostRetries, 2);

  assert.equal(
    totals.streamAffectedRequests,
    1
  );

  assert.equal(totals.retryApiEvents, 20);
  assert.equal(totals.nullStatusRetries, 2);

  assert.equal(totals.backoffMs, 120000);

  assert.equal(totals.discardedInputTokens, 4);

  assert.equal(
    totals.discardedOutputTokens,
    64000
  );

  assert.equal(
    totals.discardedReasoningTokens,
    64000
  );

  assert.equal(
    totals.discardedCacheWriteTokens,
    14826
  );

  assertTransportTotals(totals);
});

test("v7 retry evidence cannot be replayed with forged counters", () => {
  const proof = streamProof();

  const original: RetryEvidence = {
    ...proof,
    delayMs: 30000,
    attemptMs: 183000,
  };

  validateRetries([original], "claude");

  for (const patch of [
    { delayMs: 5000 },
    { attemptMs: -1 },
    { internalApiRetries: 9 },
    { retriesAfterProgress: 9 },
    { realTextBlocks: 1 },
    { discardedOutputTokens: 32001 },
    { status: 401 },
    { reason: "CLAUDE_PREGEN_TRANSIENT" },
    { retryTrace: [] },
    { message: "must never enter audit" },
  ]) {
    assert.throws(() =>
      validateRetries(
        [
          {
            ...original,
            ...patch,
          } as RetryEvidence,
        ],
        "claude"
      )
    );
  }

  assert.throws(() =>
    validateRetries([original], "codex")
  );

  const badTrace = structuredClone(proof);

  badTrace.retryTrace[3]!.attempt = 2;

  assert.throws(() =>
    assertRetryProof(badTrace, "claude")
  );
});

test("v7 retry exhaustion and cancellation never create a fifth attempt", async () => {
  const decisions: string[] = [];

  let attempts = 0;

  await assert.rejects(
    boundedTransport(
      async () => {
        attempts++;

        return decodeEvents(
          "claude",
          1,
          lines(transportFailureStream({
            progress: true,
          }))
        );
      },

      () => false,

      async () => {},

      "claude",

      notice => {
        decisions.push(notice.decision);
      }
    ),

    /TRANSPORT_RETRY_EXHAUSTED_STREAM_SNULL_R10/
  );

  assert.equal(attempts, 4);

  assert.deepEqual(decisions, [
    "RETRY",
    "RETRY",
    "RETRY",
    "EXHAUSTED",
  ]);

  let stopped = false;

  attempts = 0;

  await assert.rejects(
    boundedTransport(
      async () => {
        attempts++;

        throw new ClaudeStreamLostError(
          streamProof()
        );
      },

      () => stopped,

      async () => {
        stopped = true;
      },

      "claude"
    ),

    /BATCH_ABORTED/
  );

  assert.equal(attempts, 1);
});

test("v7 Claude error diagnostic is precise and contains no raw content", () => {
  const events = transportFailureStream({
    progress: true,
  });

  const bad = replaceFailureTerminal(
    events,
    {
      api_error_status: 403,
      result: "private diagnostic content",
    }
  );

  const d = claudeFailureDiagnostic(
    bad,
    1
  );

  assert.equal(
    d.code,
    "CLAUDE_RESULT_IS_ERROR" +
    "_S403_STOP_STOP_SEQUENCE" +
    "_R10_H1_T1_O1_TEXT0_X1"
  );

  assert.equal(d.internalApiRetries, 10);

  assert.equal(d.usage.output, 32000);

  const encoded = JSON.stringify(d);

  assert(!encoded.includes("private diagnostic"));
  assert(!encoded.includes("synthetic hidden"));
  assert(!encoded.includes("transport failure"));

  try {
    decodeEvents("claude", 1, lines(bad));

    assert.fail("EXPECTED_REJECTION");
  } catch (e) {
    assert(e instanceof ClaudeResultError);

    assert.equal(
      publicErrorCode(e),
      d.code
    );
  }
});

test("v7 max_tokens is never resampled even after transport recovery", async () => {
  let attempts = 0;

  const r = await boundedTransport(
    async () => {
      attempts++;

      if (attempts === 1) {
        throw new ClaudeStreamLostError(
          streamProof()
        );
      }

      return decodeEvents(
        "claude",
        0,
        lines(zeroTextClaudeStream(null))
      );
    },

    () => false,

    async () => {},

    "claude"
  );

  assert.equal(attempts, 2);

  assert.equal(r.retries.length, 1);

  assert.equal(r.value.finish, "max_tokens");

  assert.equal(r.value.rawText, "");

  assert.equal(
    r.value.telemetry.zeroTextTruncations,
    1
  );
});

test("v7 binds v6 historical inventory and original timing policy", () => {
  const bytes = readFileSync(
    new URL(
      "../../fixtures/ablation-3d/v7/v6-abort.json",
      import.meta.url
    )
  );

  const incident = JSON.parse(
    bytes.toString("utf8")
  );

  assert.equal(incident.runId, V6.runId);

  assert.equal(incident.registry, V6.registry);
  assert.equal(incident.protocol, V6.protocol);

  assert.equal(
    incident.observedFailure.requestHash,
    V6_FAILED_REQUEST
  );

  assert.equal(
    incident.observedFailure.persistedCallsAtFailure,
    174
  );

  assert.equal(
    incident.completedClaude.requestHash,
    V6_CLAUDE_COMPLETED
  );

  assert.equal(
    incident.exactTrigger,
    "NOT_PRESERVED"
  );

  assert.equal(
    incident.persistedTimingPeaks.claude.maxSilenceMs,
    199599
  );

  assert.equal(
    incident.persistedTimingPeaks.codex.elapsedMs,
    91687
  );

  assert.equal(incident.scored, false);
  assert.equal(incident.reusedByV7, false);

  assert.equal(
    Object.keys(incident.files).length,
    353
  );

  verifySixthInventory(incident.files);

  const changed = {
    ...incident.files,
  };

  delete changed[
    `audit/${V6_CLAUDE_COMPLETED}.json`
  ];

  assert.throws(() =>
    verifySixthInventory(changed)
  );

  const oldTiming: TimingAudit = {
    ...mockTiming("claude"),

    gatewayTimeoutMs:
      V6_TRANSPORT_POLICY.gatewayTimeoutMs,

    timing: incident.completedClaude.timing,
  };

  assertTimingAudit(
    "claude",
    oldTiming,
    V6_TRANSPORT_POLICY
  );

  assert.throws(() =>
    assertTimingAudit(
      "claude",
      oldTiming
    )
  );
});

test("v7 independently reconstructs the two v6 Claude request identities", async () => {
  const z = process.env.VB3D_REGISTRY_SHA256
    ? load()
    : generate(
        process.env.VB3D_DEV_KEY!,
        process.env.VB3D_DEV_RECEIPT!
      );

  for (const [id, sample, expected] of [
    ["R06", 1, V6_FAILED_REQUEST],
    ["R08", 3, V6_CLAUDE_COMPLETED],
  ] as const) {
    const c = z.cases.find(
      c => c.id === id
    );

    assert(c);

    const calls: LlmRequest[] = [];

    await play(
      c.id,
      c.x,
      "E",
      sample,

      async q => {
        calls.push(q);

        return JSON.stringify(
          answer("HOLD")
        );
      }
    );

    assert.equal(calls.length, 2);

    const first = calls[0]!;
    const blind = calls[1]!;

    assert.equal(
      blind.providerId,
      "claude"
    );

    assert.equal(
      blind.purpose,
      `vb3d-${id}-E-blind`
    );

    assert.equal(blind.sampleId, sample);

    assert.equal(
      first.prompt,
      blind.prompt
    );

    assert.deepEqual(
      blind.params,
      { reasoningEffort: "max" }
    );

    if (id === "R06") {
      assert.equal(
        Buffer.byteLength(blind.prompt, "utf8"),
        6850
      );
    }

    assert.equal(
      computeRequestHash(blind),
      expected
    );
  }
});

test("v7 execution audit binds and validates recovered attempts", () => {
  const q: LlmRequest = {
    ...request("claude"),
    purpose: "vb3d-R06-E-blind",
  };

  const cfg = invocation(q);

  const row: RetryEvidence = {
    ...streamProof(),

    delayMs: 30000,
    attemptMs: 183000,
  };

  const audit: Audit = {
    hash: computeRequestHash(q),

    responseSha256: digest("{}"),

    model: B,
    identity: "init_assistant_modelUsage",

    reasoningEffort: "max",

    effortSource:
      "explicit_cli_argument_not_echoed",

    argvSha256: cfg.argvSha256,

    ...mockTiming("claude"),

    exitCode: 0,
    toolEvents: 0,
    cli: singleClaudeCli("end_turn", "{}", 1),
    claudeOutput: readClaudeOutput(10, undefined),

    usage: {
      input: 2,
      output: 10,
      reasoning: 1,
      cacheRead: 0,
      cacheWrite: 20,
    },

    telemetry: emptyTelemetry(),

    finish: "end_turn",

    transportRetries: 1,

    retries: [row],
  };

  verifyExecution(q, "{}", audit);

  assert.throws(() =>
    verifyExecution(q, "{}", {
      ...audit,
      transportRetries: 0,
    })
  );

  assert.throws(() =>
    verifyExecution(q, "{}", {
      ...audit,

      retries: [{
        ...row,
        discardedOutputTokens: 33000,
      } as RetryEvidence],
    })
  );

  assert.throws(() =>
    verifyExecution(q, "changed", audit)
  );

  const stored = JSON.parse(
    JSON.stringify(audit)
  ) as Audit;

  verifyExecution(q, "{}", stored);

  const totals = emptyTransport();

  mergeTransport(
    totals,
    "claude",
    stored.retries
  );

  assert.equal(
    totals.streamAffectedRequests,
    1
  );

  assert.equal(
    totals.discardedReasoningTokens,
    32000
  );
});

type SyntheticFrame = Record<string, unknown>;

function roundMessage(
  id: string,
  text: string | null
): SyntheticFrame {
  return {
    type: "assistant",

    session_id: "s",

    parent_tool_use_id: null,

    message: {
      id,
      role: "assistant",
      model: B,
      stop_reason: null,

      content: text === null
        ? [{
            type: "thinking",
            thinking: "synthetic private reasoning",
          }]
        : [{
            type: "text",
            text,
          }],
    },
  };
}

function continuationUser(): SyntheticFrame {
  return {
    type: "user",

    isSynthetic: true,

    session_id: "s",

    parent_tool_use_id: null,

    message: {
      role: "user",

      content: [{
        type: "text",
        text: "Output token limit hit. Resume directly.",
      }],
    },
  };
}

function continuedStream(
  parts: readonly (string | null)[],

  options: {
    syntheticUser?: boolean;

    terminal?:
      | "end_turn"
      | "max_tokens"
      | "max_output_tokens"
      | "empty_completion";
  } = {}
): SyntheticFrame[] {
  const terminal =
    options.terminal ?? "end_turn";

  const error =
    terminal === "max_output_tokens" ||
    terminal === "empty_completion";

  const events: SyntheticFrame[] = [
    claInit,
  ];

  for (const [i, part] of parts.entries()) {
    if (i > 0 && options.syntheticUser !== false) {
      events.push(continuationUser());
    }

    const id = "msg_" + i;

    events.push(roundMessage(id, null));

    if (part !== null) {
      events.push(roundMessage(id, part));
    }
  }

  const syntheticErrorText =
    "synthetic output recovery failure";

  if (error) {
    events.push({
      type: "assistant",

      session_id: "s",
      parent_tool_use_id: null,

      is_api_error_message: true,

      error: terminal,
      api_error: terminal,

      ...(terminal === "max_output_tokens"
        ? {
            api_error_params: {
              cut: "output_limit",
            },
          }
        : {}),

      message: {
        role: "assistant",
        model: "<synthetic>",

        content: [{
          type: "text",
          text: syntheticErrorText,
        }],
      },
    });
  }

  const output =
    terminal === "max_output_tokens"
      ? 512000
      : 128200;

  const reasoning =
    terminal === "max_output_tokens"
      ? 512000
      : 128180;

  events.push({
    ...claResult,

    num_turns: parts.length,

    is_error: error,

    stop_reason: error
      ? "stop_sequence"
      : terminal,

    safety_stops: 0,

    api_error_status: null,

    ...(error
      ? {
          api_error: terminal,
          terminal_reason: "api_error",
        }
      : {}),

    result: error
      ? syntheticErrorText
      : parts.at(-1) ?? "",

    usage: {
      ...claResult.usage,

      output_tokens: output,

      output_tokens_details: {
        thinking_tokens: reasoning,
      },
    },

    modelUsage: {
      [B]: {
        canonicalModel: B,

        outputTokens: output,
        thinkingTokens: reasoning,

        webSearchRequests: 0,
      },
    },
  });

  return events;
}

function continuedTransportStream():
  SyntheticFrame[] {
  const failure = transportFailureStream({
    status: null,

    retries: 10,

    synthetic: true,
  });

  const terminal = failure.at(-1)!;

  return [
    claInit,

    roundMessage("msg_0", null),

    roundMessage("msg_0", '{"d":'),

    continuationUser(),

    ...failure.slice(1, -1),

    {
      ...terminal,

      num_turns: 2,

      api_error: "unknown",

      terminal_reason: "api_error",

      usage: {
        ...claResult.usage,

        output_tokens: 128000,

        output_tokens_details: {
          thinking_tokens: 127995,
        },
      },

      modelUsage: {
        [B]: {
          canonicalModel: B,

          outputTokens: 128000,
          thinkingTokens: 127995,

          webSearchRequests: 0,
        },
      },
    },
  ];
}

test("v8 freezes rejection of CLI continuation answers", () => {
  assert.equal(TRANSPORT_POLICY.version, 10);

  assert.equal(
    TRANSPORT_POLICY.continuationPolicy,
    "reject"
  );

  assert.equal(
    TRANSPORT_POLICY.claudeMaxReportedTurns,
    4
  );

  assert.equal(
    TRANSPORT_POLICY.claudeStoredTextPolicy,
    "first_turn_only"
  );

  assert.equal(
    TRANSPORT_POLICY.claudeContinuationDisposition,
    "invalidate_first_turn_without_resampling"
  );

  assert.equal(
    TRANSPORT_POLICY.gatewayTimeoutMs,
    V7_TRANSPORT_POLICY.gatewayTimeoutMs
  );

  assert.deepEqual(
    TRANSPORT_POLICY.retryDelaysMs,
    V7_TRANSPORT_POLICY.retryDelaysMs
  );
});

test("v8 pure thinking then valid continuation stores empty first turn", () => {
  const events = continuedStream([
    null,
    '{"d":"MIGRATE"}',
  ]);

  const x = decodeEvents(
    "claude",
    0,
    lines(events)
  );

  assert.equal(x.rawText, "");

  assert.equal(x.finish, "max_tokens");

  assert.equal(x.exitCode, 0);

  assert.equal(
    x.telemetry.zeroTextTruncations,
    1
  );

  assert(x.cli);

  assert.equal(x.cli.cliTurns, 2);

  assert.equal(
    x.cli.terminal,
    "end_turn"
  );

  assert.equal(
    x.cli.turns[0]!.textBlocks,
    0
  );

  assert.equal(
    x.cli.turns[1]!.boundary,
    "synthetic_user"
  );

  assert.equal(x.usage.output, 128200);
  assert.equal(x.usage.reasoning, 128180);

  assert(
    !JSON.stringify(x).includes("MIGRATE")
  );
});

test("v8 split JSON is never stitched across CLI turns", () => {
  const x = decodeEvents(
    "claude",
    0,

    lines(continuedStream([
      '{"d":',
      '"MIGRATE"}',
    ]))
  );

  assert.equal(
    x.rawText,
    '{"d":'
  );

  assert.equal(x.finish, "max_tokens");

  assert(x.cli);

  assert.equal(
    x.cli.turns[0]!.utf8Bytes,
    Buffer.byteLength('{"d":')
  );

  assert.equal(
    x.cli.turns[1]!.utf8Bytes,
    Buffer.byteLength('"MIGRATE"}')
  );

  assert.equal(
    x.telemetry.zeroTextTruncations,
    0
  );

  assert.throws(() => JSON.parse(x.rawText));

  const events = continuedStream([
    '{"d":',
    '"MIGRATE"}',
  ]);

  events[events.length - 1] = {
    ...events.at(-1)!,

    result: '{"d":"MIGRATE"}',
  };

  assert.throws(
    () => decodeEvents(
      "claude",
      0,
      lines(events)
    ),

    /CLAUDE_CONTINUATION_RESULT_MISMATCH/
  );
});

test("v8 message ID transition supports omitted synthetic user", () => {
  const x = decodeEvents(
    "claude",
    0,

    lines(continuedStream(
      [
        "first",
        "second",
        "third",
      ],

      {
        syntheticUser: false,
      }
    ))
  );

  assert.equal(x.rawText, "first");

  assert(x.cli);

  assert.equal(x.cli.cliTurns, 3);

  assert.deepEqual(
    x.cli.turns.map(t => t.boundary),

    [
      "first",
      "message_id",
      "message_id",
    ]
  );

  assert(
    !JSON.stringify(x).includes("second")
  );

  assert(
    !JSON.stringify(x).includes("third")
  );
});

test("v8 same-ID first-turn fragments preserve exact UTF-8 text", () => {
  const events = continuedStream([
    "电源",
    "ignored",
  ]);

  events.splice(
    3,
    0,
    roundMessage("msg_0", "设计")
  );

  const x = decodeEvents(
    "claude",
    0,
    lines(events)
  );

  assert.equal(x.rawText, "电源设计");

  assert(x.cli);

  assert.equal(
    x.cli.turns[0]!.textBlocks,
    2
  );

  assert.equal(
    x.cli.turns[0]!.utf8Bytes,
    12
  );
});

test("v8 four-turn output exhaustion preserves exit code one", () => {
  const x = decodeEvents(
    "claude",
    1,

    lines(continuedStream(
      [null, null, null, null],

      {
        terminal: "max_output_tokens",
      }
    ))
  );

  assert.equal(x.exitCode, 1);

  assert.equal(x.finish, "max_tokens");

  assert.equal(x.rawText, "");

  assert(x.cli);

  assert.equal(x.cli.cliTurns, 4);

  assert.equal(
    x.cli.terminal,
    "max_output_tokens"
  );

  assert.equal(
    x.cli.stopReason,
    "stop_sequence"
  );

  assert.equal(x.cli.isError, true);

  assert.equal(x.cli.syntheticErrors, 1);

  assert.equal(x.usage.output, 512000);

  assert.equal(
    x.telemetry.zeroTextTruncations,
    1
  );

  assert(
    !JSON.stringify(x).includes(
      "synthetic output recovery failure"
    )
  );
});

test("v8 empty completion exhaustion is separately classified", () => {
  for (const n of [2, 3]) {
    const events = continuedStream(
      Array.from({ length: n }, () => null),

      {
        terminal: "empty_completion",
      }
    );

    const x = decodeEvents(
      "claude",
      1,
      lines(events)
    );

    assert(x.cli);

    assert.equal(
      x.cli.terminal,
      "empty_completion"
    );

    assert.equal(x.exitCode, 1);
    assert.equal(x.finish, "max_tokens");

    assert.equal(x.rawText, "");

    assert.equal(
      x.telemetry.zeroTextTruncations,
      1
    );
  }
});

test("v8 continuation ending in max_tokens remains invalid", () => {
  const x = decodeEvents(
    "claude",
    0,

    lines(continuedStream(
      [
        "first",
        "second",
        null,
      ],

      {
        terminal: "max_tokens",
      }
    ))
  );

  assert.equal(x.rawText, "first");
  assert.equal(x.finish, "max_tokens");

  assert(x.cli);

  assert.equal(
    x.cli.terminal,
    "max_tokens"
  );

  assert.equal(x.cli.cliTurns, 3);
});

test("v8 continuation transport exhaustion is never externally resampled", async () => {
  const events = continuedTransportStream();

  let attempts = 0;

  const r = await boundedTransport(
    async () => {
      attempts++;

      return decodeEvents(
        "claude",
        1,
        lines(events)
      );
    },

    () => false,

    async () =>
      assert.fail("CONTINUATION_RESAMPLED"),

    "claude"
  );

  assert.equal(attempts, 1);

  assert.equal(r.retries.length, 0);

  assert.equal(r.value.rawText, '{"d":');

  assert.equal(r.value.exitCode, 1);

  assert(r.value.cli);

  assert.equal(
    r.value.cli.terminal,
    "continuation_transport"
  );

  assert.equal(
    r.value.cli.retryTail.length,
    10
  );

  assert.equal(
    r.value.cli.turns[1]!.messageIdSha256,
    null
  );

  assert.equal(
    classifyClaudeFailure(events, 1, B),
    null
  );
});

test("v8 incomplete continuation transport evidence fails closed", () => {
  {
    const events = continuedTransportStream();

    events.splice(13, 1);

    assert.throws(() =>
      decodeEvents(
        "claude",
        1,
        lines(events)
      )
    );
  }

  {
    const events = continuedTransportStream();

    events[6] = {
      ...events[6],
      error_status: 401,
    };

    assert.throws(() =>
      decodeEvents(
        "claude",
        1,
        lines(events)
      )
    );
  }

  {
    const events = continuedTransportStream();

    events.splice(
      events.length - 2,
      0,

      {
        type: "system",
        subtype: "thinking_tokens",

        estimated_tokens: 10,
        estimated_tokens_delta: 1,

        session_id: "s",
      }
    );

    assert.throws(
      () => decodeEvents(
        "claude",
        1,
        lines(events)
      ),

      /CLAUDE_CONTINUATION_TRANSPORT_UNPROVEN/
    );
  }
});

test("v8 continuation rejects untrusted user frames", () => {
  for (const patch of [
    {
      isSynthetic: false,
    },

    {
      isSynthetic: undefined,
    },

    {
      parent_tool_use_id: "x",
    },

    {
      session_id: "other",
    },

    {
      message: {
        role: "assistant",

        content: [{
          type: "text",
          text: "x",
        }],
      },
    },

    {
      message: {
        role: "user",

        content: [{
          type: "tool_result",
          content: "x",
        }],
      },
    },

    {
      message: {
        role: "user",

        content: [{
          type: "text",
          text: "x",
          command: "unused",
        }],
      },
    },
  ]) {
    const events = continuedStream([
      null,
      "{}",
    ]);

    events[2] = {
      ...events[2],
      ...patch,
    };

    assert.throws(() =>
      decodeEvents(
        "claude",
        0,
        lines(events)
      )
    );
  }
});

test("v8 continuation rejects ID reuse and contradictory turn counts", () => {
  {
    const events = continuedStream([
      null,
      "{}",
    ]);

    events[3] = roundMessage(
      "msg_0",
      null
    );

    assert.throws(
      () => decodeEvents(
        "claude",
        0,
        lines(events)
      ),

      /CLAUDE_CONTINUATION_REUSED_ID/
    );
  }

  {
    const events = continuedStream([
      null,
      "{}",
    ]);

    events[events.length - 1] = {
      ...events.at(-1)!,

      num_turns: 3,
    };

    assert.throws(
      () => decodeEvents(
        "claude",
        0,
        lines(events)
      ),

      /CLAUDE_CONTINUATION_TURN_COUNT/
    );
  }

  {
    const events = continuedStream([
      null,
      null,
      null,
      null,
      "{}",
    ]);

    assert.throws(
      () => decodeEvents(
        "claude",
        0,
        lines(events)
      ),

      /CLAUDE_CONTINUATION_TURNS/
    );
  }

  {
    const events = [
      claInit,

      roundMessage("id0", null),
      roundMessage("id1", "{}"),

      claResult,
    ];

    assert.throws(
      () => decodeEvents(
        "claude",
        0,
        lines(events)
      ),

      /CLAUDE_SINGLE_MULTIPLE_IDS/
    );
  }
});

test("v8 continuation cannot bypass model or zero-tool invariants", () => {
  for (const patch of [
    {
      model: "wrong-model",
    },

    {
      model: "<synthetic>",
    },

    {
      content: [{
        type: "tool_use",
      }],
    },

    {
      content: [{
        type: "server_tool_use",
      }],
    },

    {
      content: [{
        type: "text",
        text: "{}",

        nested: {
          command: "unused",
        },
      }],
    },

    {
      stop_reason: "tool_use",
    },
  ]) {
    const events = continuedStream([
      "initial",
      "{}",
    ]);

    const frame = events[5]!;

    events[5] = {
      ...frame,

      message: {
        ...(frame.message as object),
        ...patch,
      },
    };

    assert.throws(() =>
      decodeEvents(
        "claude",
        0,
        lines(events)
      )
    );
  }

  for (const patch of [
    { safety_stops: 1 },

    { permission_denials: [{}] },

    { subagent_stats: { spawned: 1 } },

    { modelUsage: { other: {} } },

    { is_error: true },

    { stop_reason: "refusal" },
  ]) {
    const events = continuedStream([
      null,
      "{}",
    ]);

    events[events.length - 1] = {
      ...events.at(-1)!,
      ...patch,
    };

    assert.throws(() =>
      decodeEvents(
        "claude",
        0,
        lines(events)
      )
    );
  }
});

test("v8 explicit output errors cannot qualify for transport retry", () => {
  for (const api_error of [
    "max_output_tokens",
    "empty_completion",
  ]) {
    const events = replaceFailureTerminal(
      transportFailureStream({
        progress: true,
      }),

      {
        api_error,
      }
    );

    assert.equal(
      classifyClaudeFailure(events, 1, B),
      null
    );

    assert.throws(
      () => decodeEvents(
        "claude",
        1,
        lines(events)
      ),

      ClaudeResultError
    );
  }
});

test("v8 CLI outcome evidence rejects forged exit or round metadata", () => {
  const x = decodeEvents(
    "claude",
    1,

    lines(continuedStream(
      [null, null, null, null],

      {
        terminal: "max_output_tokens",
      }
    ))
  );

  assert(x.cli);

  const bad = (
    patch: object
  ) => {
    assert.throws(() =>
      assertCliOutcome(
        "claude",
        x.rawText,

        {
          ...x,

          cli: {
            ...x.cli!,
            ...patch,
          },
        }
      )
    );
  };

  bad({ cliTurns: 3 });
  bad({ isError: false });
  bad({ syntheticErrors: 0 });
  bad({ apiErrorStatus: 503 });
  bad({ stopReason: "end_turn" });
  bad({ terminal: "end_turn" });
  bad({ resultBinding: "last_turn" });

  const changed = structuredClone(
    x.cli.turns
  );

  changed[0]!.utf8Bytes = 1;

  bad({ turns: changed });

  assert.throws(() =>
    assertCliOutcome(
      "claude",
      "",

      {
        ...x,
        exitCode: 0,
      }
    )
  );

  assert.throws(() =>
    assertCliOutcome(
      "codex",
      "",

      {
        ...x,
        finish: "turn_completed",
      }
    )
  );
});

test("v8 independently accounts CLI turns and invalidation classes", () => {
  const totals = emptyClaudeTurns();

  const cases: {
    exit: number;
    events: unknown[];
  }[] = [
    {
      exit: 0,

      events: [
        claInit,
        claAssistant,
        claResult,
      ],
    },

    {
      exit: 0,

      events: zeroTextClaudeStream(null),
    },

    {
      exit: 0,

      events: continuedStream([
        null,
        "{}",
      ]),
    },

    {
      exit: 0,

      events: continuedStream(
        ["a", "b", "c"],

        {
          terminal: "max_tokens",
          syntheticUser: false,
        }
      ),
    },

    {
      exit: 1,

      events: continuedStream(
        [null, null, null, null],

        {
          terminal: "max_output_tokens",
        }
      ),
    },

    {
      exit: 1,

      events: continuedStream(
        [null, null],

        {
          terminal: "empty_completion",
        }
      ),
    },

    {
      exit: 1,

      events: continuedTransportStream(),
    },
  ];

  for (const c of cases) {
    const x = decodeEvents(
      "claude",
      c.exit,
      lines(c.events)
    );

    assert(x.cli);

    mergeClaudeTurns(
      totals,
      x.cli,
      x.usage
    );
  }

  assertClaudeTurnTotals(
    totals,
    7
  );

  assert.equal(totals.singleEnd, 1);
  assert.equal(totals.singleLimit, 1);

  assert.equal(totals.continuedEnd, 1);
  assert.equal(totals.continuedLimit, 1);

  assert.equal(totals.outputExhausted, 1);
  assert.equal(totals.emptyExhausted, 1);

  assert.equal(
    totals.continuationTransport,
    1
  );

  assert.equal(totals.invalidated, 6);

  assert.equal(totals.reportedTurns, 15);
  assert.equal(totals.extraTurns, 8);

  assert.equal(
    totals.syntheticUserBoundaries,
    6
  );

  assert.equal(
    totals.messageIdBoundaries,
    2
  );

  assert.equal(
    totals.discardedVisibleBytes,
    4
  );

  assert.throws(() =>
    assertClaudeTurnTotals(
      {
        ...totals,
        invalidated: 5,
      },
      7
    )
  );

  assert.throws(() =>
    assertClaudeTurnTotals(
      {
        ...totals,
        extraTurns: 7,
      },
      7
    )
  );
});

test("v8 gateway replay and play reject every continued candidate", async () => {
  const root = realpathSync(tmpdir());

  const dir = mkdtempSync(
    join(root, "vb3d-turns-")
  );

  const valid = JSON.stringify(
    answer("HOLD")
  );

  const cases = [
    {
      first: null,
      exit: 0,

      events: continuedStream([
        null,
        valid,
      ]),
    },

    {
      first: '{"d":',
      exit: 0,

      events: continuedStream([
        '{"d":',
        '"HOLD"}',
      ]),
    },

    {
      first: valid,
      exit: 0,

      events: continuedStream([
        valid,
        '{"d":"KEEP"}',
      ]),
    },

    {
      first: null,
      exit: 1,

      events: continuedStream(
        [null, null, null, null],

        {
          terminal: "max_output_tokens",
        }
      ),
    },
  ];

  try {
    for (const [i, c] of cases.entries()) {
      const caseId = `F0${i + 1}`;

      const decoded = decodeEvents(
        "claude",
        c.exit,
        lines(c.events)
      );

      const expectedText =
        c.first ?? "";

      assert.equal(
        decoded.rawText,
        expectedText
      );

      assert.equal(
        decoded.exitCode,
        c.exit
      );

      const ledger = new TruncationLedger();

      let calls = 0;

      let observed:
        | {
            q: LlmRequest;
            audit: Audit;
            rawText: string;
          }
        | undefined;

      const z = await play(
        caseId,

        {
          k: "F",
          text: "双层板 50×40mm",
        },

        "E",
        1,

        async q => {
          if (q.providerId === "codex") {
            return valid;
          }

          const audit = makeExecutionAudit(
            q,

            decoded,

            mockTiming("claude").timing,

            []
          );

          const call = await callLlm(q, {
            mode: "live",

            cacheDir: dir,

            timeoutMs: GATEWAY_TIMEOUT_MS,

            providerImpl: async () => {
              calls++;

              return {
                rawText: decoded.rawText,
                actualModel: B,
                latencyMs: 1,
              };
            },
          });

          assert(call);

          assert.equal(
            call.fromCache,
            false
          );

          assert.equal(
            call.record.rawText,
            expectedText
          );

          observed = {
            q,
            audit,
            rawText: call.record.rawText,
          };

          return candidateForPlay(
            q,

            call.record.rawText,

            audit,

            ledger
          );
        }
      );

      const item = observed as
        | {
            q: LlmRequest;
            audit: Audit;
            rawText: string;
          }
        | undefined;

      assert(item);

      const h = computeRequestHash(item.q);

      assert.equal(calls, 1);

      assert.equal(z.drafts.length, 2);

      assert.equal(
        z.drafts[1],
        null
      );

      assert.deepEqual(
        ledger.restoreAccounting([z]),
        [h]
      );

      assert.equal(
        z.calls[1]!.outputChars,
        [...expectedText].length
      );

      assert.equal(
        z.calls[1]!.estTokens,

        Math.ceil(
          Buffer.byteLength(
            item.q.prompt,
            "utf8"
          ) / 3
        ) +

        Math.ceil(
          Buffer.byteLength(
            expectedText,
            "utf8"
          ) / 3
        )
      );

      const replay = await callLlm(
        item.q,

        {
          mode: "replay",

          cacheDir: dir,

          timeoutMs: GATEWAY_TIMEOUT_MS,

          providerImpl: async () =>
            assert.fail("FORBIDDEN_REPLAY_PROVIDER"),
        }
      );

      assert(replay);

      assert.equal(replay.fromCache, true);

      assert.equal(
        replay.replayMatch,
        "exact"
      );

      assert.equal(
        replay.record.rawText,
        expectedText
      );

      const restoredAudit = JSON.parse(
        JSON.stringify(item.audit)
      ) as Audit;

      assert.equal(
        restoredAudit.exitCode,
        c.exit
      );

      const replayLedger =
        new TruncationLedger();

      assert.equal(
        candidateForPlay(
          item.q,

          replay.record.rawText,

          restoredAudit,

          replayLedger
        ),

        ""
      );

      const copy = structuredClone(z);

      assert.deepEqual(
        replayLedger.restoreAccounting([copy]),
        [h]
      );

      assert.deepEqual(copy, z);

      assert.equal(calls, 1);
    }
  } finally {
    assert(
      dirname(dir) === root &&
      basename(dir).startsWith("vb3d-turns-") &&
      !lstatSync(dir).isSymbolicLink() &&
      realpathSync(dir) === dir,
      "TEMP_OWNERSHIP"
    );

    rmSync(dir, {
      recursive: true,
      force: false,
      maxRetries: 3,
    });
  }
});

test("v8 binds all 537 files of the v7 aborted inventory", () => {
  const bytes = readFileSync(
    new URL(
      "../../fixtures/ablation-3d/v8/v7-abort.json",
      import.meta.url
    )
  );

  assert.equal(
    digest(bytes),

    "582ea43bcd89345d8f0a2524beec4d4eb94ae827111f5470530215d8b0ea8b3a",

    "V7_ABORT_RECEIPT_DRIFT"
  );

  const incident = JSON.parse(
    bytes.toString("utf8")
  );

  assert.equal(
    incident.runId,
    V7.runId
  );

  assert.equal(
    incident.registry,
    V7.registry
  );

  assert.equal(
    incident.protocol,
    V7.protocol
  );

  assert.equal(
    incident.observedFailure.requestHash,
    V7_FAILED_REQUEST
  );

  assert.equal(
    incident.observedFailure.persistedCallsAtFailure,
    267
  );

  assert.equal(
    incident.observedTerminal.reportedTurns,
    2
  );

  assert.equal(
    incident.observedTerminal.firstTurnStopReason,
    "UNKNOWN"
  );

  assert.equal(
    incident.persistedCodexRecords,
    264
  );

  assert.equal(
    incident.persistedClaudeRecords,
    4
  );

  assert.equal(
    incident.persistedTelemetry.claude.thinking,
    5434
  );

  assert.equal(
    incident.persistedTimingPeaks.codex.maxSilenceMs,
    906568
  );

  assert.equal(
    incident.persistedTimingPeaks.claude.maxSilenceMs,
    602005
  );

  assert.equal(incident.scored, false);
  assert.equal(incident.reusedByV8, false);

  const files: Record<string, string> =
    incident.files;

  assert.equal(
    Object.keys(files).length,
    537
  );

  verifySeventhInventory(files);

  for (const row of V7_CLAUDE_AUDITS) {
    assert(
      Object.hasOwn(
        files,
        `audit/${row.hash}.json`
      )
    );
  }

  const changed = {
    ...files,
  };

  delete changed[
    `audit/${V7_CLAUDE_AUDITS[0]!.hash}.json`
  ];

  assert.throws(() =>
    verifySeventhInventory(changed)
  );

  const record = Object.keys(files).find(
    k => k.startsWith("records/")
  )!;

  const originalHash =
    record.split("/").at(-1)!
      .replace(/\.json$/, "");

  const injected = { ...files };

  injected[
    record.replace(
      originalHash,
      V7_FAILED_REQUEST
    )
  ] = files[record]!;

  injected[`audit/${V7_FAILED_REQUEST}.json`] =
    files[`audit/${originalHash}.json`]!;

  delete injected[record];

  delete injected[
    `audit/${originalHash}.json`
  ];

  assert.throws(
    () => verifySeventhInventory(injected),
    /V7_FAILED_REQUEST_PRESENT/
  );
});

test("v8 reconstructs S01 failure and four completed Claude identities", async () => {
  const z = process.env.VB3D_REGISTRY_SHA256
    ? load()
    : generate(
        process.env.VB3D_DEV_KEY!,
        process.env.VB3D_DEV_RECEIPT!
      );

  const rows = [
    {
      purpose: "vb3d-S01-E-blind",
      sampleId: 1,
      hash: V7_FAILED_REQUEST,
    },

    ...V7_CLAUDE_AUDITS,
  ];

  for (const row of rows) {
    const id = row.purpose.split("-")[1]!;

    const c = z.cases.find(
      c => c.id === id
    );

    assert(c);

    const received: LlmRequest[] = [];

    await play(
      c.id,
      c.x,
      "E",
      row.sampleId,

      async q => {
        received.push(q);

        return JSON.stringify(
          answer("HOLD")
        );
      }
    );

    assert.equal(
      received.length,
      2
    );

    const first = received[0]!;
    const blind = received[1]!;

    assert.equal(
      first.prompt,
      blind.prompt
    );

    assert.equal(
      blind.providerId,
      "claude"
    );

    assert.equal(
      blind.purpose,
      row.purpose
    );

    assert.equal(
      blind.sampleId,
      row.sampleId
    );

    assert.equal(
      computeRequestHash(blind),
      row.hash
    );

    if (id === "S01") {
      assert.equal(
        Buffer.byteLength(
          blind.prompt,
          "utf8"
        ),

        29646
      );
    }
  }
});

function measuredConnectionFailure():
  SyntheticFrame[] {
  const events = continuedTransportStream();

  const errorIndex = events.length - 2;

  events[errorIndex] = {
    ...events[errorIndex],

    error: "server_error",

    api_error: "connection_failed",
  };

  events[events.length - 1] = {
    ...events.at(-1)!,

    api_error: "connection_failed",

    api_error_status: null,

    terminal_reason: "api_error",
  };

  return events;
}

function thinkingOnlyEnd(
  first: string | null = null
): SyntheticFrame[] {
  const events = continuedStream([
    first,
    null,
  ]);

  events[events.length - 1] = {
    ...events.at(-1)!,

    terminal_reason: "completed",

    result: "",
  };

  return events;
}

function unemittedReply(
  turns: 2 | 3,

  failed = false
): SyntheticFrame[] {
  const base = continuedStream(
    Array.from(
      { length: turns },
      () => null
    ),

    {
      terminal: failed
        ? "empty_completion"
        : "end_turn",
    }
  );

  const last = base.at(-1)!;

  const result: SyntheticFrame = {
    ...last,

    terminal_reason: failed
      ? "api_error"
      : "completed",

    usage: {
      ...claResult.usage,

      output_tokens: 0,

      output_tokens_details: {
        thinking_tokens: 0,
      },
    },

    modelUsage: {
      [B]: {
        canonicalModel: B,

        thinkingTokens: 0,
        outputTokens: 0,

        webSearchRequests: 0,
      },
    },
  };

  if (!failed) {
    return [
      claInit,

      continuationUser(),

      result,
    ];
  }

  const synthetic = base.find(e =>
    e.type === "assistant" &&
    e.is_api_error_message === true
  );

  assert(synthetic);

  return [
    claInit,

    continuationUser(),

    synthetic,

    result,
  ];
}

test("v8 measured connection_failed continuation retains first turn", async () => {
  const events = measuredConnectionFailure();

  let attempts = 0;

  const recovered = await boundedTransport(
    async () => {
      attempts++;

      return decodeEvents(
        "claude",
        1,
        lines(events)
      );
    },

    () => false,

    async () =>
      assert.fail("CONNECTION_FAILURE_RESAMPLED"),

    "claude"
  );

  const x = recovered.value;

  assert.equal(attempts, 1);
  assert.equal(recovered.retries.length, 0);

  assert.equal(x.rawText, '{"d":');
  assert.equal(x.exitCode, 1);
  assert.equal(x.finish, "max_tokens");

  assert(x.cli);

  assert.equal(x.cli.cliTurns, 2);

  assert.equal(
    x.cli.terminal,
    "continuation_transport"
  );

  assert.equal(
    x.cli.retryTail.length,
    10
  );

  assert.equal(
    x.cli.resultBinding,
    "synthetic_echo"
  );

  assert.equal(x.telemetry.apiRetry, 10);

  assert.equal(
    classifyClaudeFailure(events, 1, B),
    null
  );

  assertCliOutcome(
    "claude",
    x.rawText,
    x
  );
});

test("v8 transport descriptors cannot bypass status or terminal checks", () => {
  for (const patch of [
    { api_error_status: 401 },

    { api_error_status: 403 },

    { api_error: "authentication_error" },

    { api_error: "invalid_request_error" },

    { api_error: "permission_denied" },

    { api_error: "insufficient_quota" },

    { api_error: "model_fallback" },

    { terminal_reason: "completed" },

    { result: "different synthetic error" },

    { result: "" },
  ]) {
    const events = measuredConnectionFailure();

    events[events.length - 1] = {
      ...events.at(-1)!,
      ...patch,
    };

    assert.throws(() =>
      decodeEvents(
        "claude",
        1,
        lines(events)
      )
    );
  }
});

test("v8 connection_failed requires a matching synthetic error", () => {
  for (const patch of [
    {
      api_error: "request_timeout",
    },

    {
      api_error: "permission_denied",
    },

    {
      api_error: undefined,
    },

    {
      error: "authentication_error",
    },

    {
      api_error_status: 401,
    },

    {
      is_api_error_message: false,
    },
  ]) {
    const events = measuredConnectionFailure();

    const i = events.length - 2;

    events[i] = {
      ...events[i],
      ...patch,
    };

    assert.throws(() =>
      decodeEvents(
        "claude",
        1,
        lines(events)
      )
    );
  }
});

test("v8 final thinking-only end_turn is an invalidated continuation", () => {
  const x = decodeEvents(
    "claude",
    0,
    lines(thinkingOnlyEnd())
  );

  assert.equal(x.rawText, "");
  assert.equal(x.exitCode, 0);
  assert.equal(x.finish, "max_tokens");

  assert(x.cli);

  assert.equal(
    x.cli.terminal,
    "end_turn"
  );

  assert.equal(
    x.cli.cliTurns,
    2
  );

  assert.equal(
    x.cli.turns[1]!.thinkingBlocks,
    1
  );

  assert.equal(
    x.cli.turns[1]!.textBlocks,
    0
  );

  assert.equal(
    x.telemetry.zeroTextTruncations,
    1
  );

  assert.equal(
    isUnemittedClaudeReply(x.cli),
    false
  );

  assertCliOutcome(
    "claude",
    x.rawText,
    x
  );
});

test("v8 final thinking-only end_turn cannot erase genuine first-turn bytes", () => {
  const first = '{"d":';

  const x = decodeEvents(
    "claude",
    0,
    lines(thinkingOnlyEnd(first))
  );

  assert.equal(x.rawText, first);

  assert.equal(x.finish, "max_tokens");

  assert.equal(
    x.telemetry.zeroTextTruncations,
    0
  );

  assert(x.cli);

  assert.equal(
    x.cli.turns[0]!.utf8Bytes,
    5
  );

  assert.equal(
    x.cli.turns[1]!.utf8Bytes,
    0
  );

  const totals = emptyClaudeTurns();

  mergeClaudeTurns(
    totals,
    x.cli,
    x.usage
  );

  assertClaudeTurnTotals(totals, 1);

  assert.equal(totals.continuedEnd, 1);

  assert.equal(totals.zeroTextEndTurns, 1);

  assert.equal(totals.invalidated, 1);

  assert.equal(totals.unemittedRequests, 0);
});

test("v8 final thinking-only success rejects contradictory evidence", () => {
  for (const patch of [
    { result: "{}" },

    { result: null },

    { result: undefined },

    { terminal_reason: "api_error" },

    { stop_reason: "refusal" },

    { permission_denials: [{}] },

    { safety_stops: 1 },
  ]) {
    const events = thinkingOnlyEnd();

    events[events.length - 1] = {
      ...events.at(-1)!,
      ...patch,
    };

    assert.throws(() =>
      decodeEvents(
        "claude",
        0,
        lines(events)
      )
    );
  }

  const events = thinkingOnlyEnd();

  const assistant = events[3]!;

  events[3] = {
    ...assistant,

    message: {
      ...(assistant.message as object),

      content: [],
    },
  };

  assert.throws(
    () => decodeEvents(
      "claude",
      0,
      lines(events)
    ),

    /CLAUDE_CONTINUATION_FINAL_TEXT_MISSING/
  );

  // 单轮无可见文本仍不得通过。
  assert.throws(
    () => decodeEvents(
      "claude",
      0,

      lines([
        claInit,

        roundMessage("single", null),

        {
          ...claResult,

          result: "",
          terminal_reason: "completed",
        },
      ])
    ),

    /CLAUDE_FINAL_TEXT_MISSING/
  );
});

test("v8 two completely unemitted turns retain an invalid empty candidate", () => {
  const events = unemittedReply(2);

  assert.equal(events.length, 3);

  const x = decodeEvents(
    "claude",
    0,
    lines(events)
  );

  assert(x.cli);

  assert.equal(x.exitCode, 0);
  assert.equal(x.rawText, "");
  assert.equal(x.finish, "max_tokens");

  assert.equal(x.cli.cliTurns, 2);

  assert.equal(x.cli.turns.length, 2);

  assert.equal(
    isUnemittedClaudeReply(x.cli),
    true
  );

  assert.equal(
    unobservedClaudeBoundaries(x.cli),
    0
  );

  assert.deepEqual(
    x.cli.turns.map(t => t.boundary),

    ["first", "synthetic_user"]
  );

  assert(
    x.cli.turns.every(t =>
      t.messageIdSha256 === null &&
      t.textBlocks === 0 &&
      t.utf8Bytes === 0 &&
      t.thinkingBlocks === 0
    )
  );

  assert.equal(
    x.telemetry.zeroTextTruncations,
    1
  );

  assertCliOutcome(
    "claude",
    "",
    x
  );
});

test("v8 empty_completion preserves the missing resend boundary explicitly", () => {
  for (const n of [2, 3] as const) {
    const x = decodeEvents(
      "claude",
      1,

      lines(unemittedReply(n, true))
    );

    assert(x.cli);

    assert.equal(
      x.cli.terminal,
      "empty_completion"
    );

    assert.equal(x.exitCode, 1);
    assert.equal(x.rawText, "");
    assert.equal(x.finish, "max_tokens");

    assert.equal(x.cli.cliTurns, n);

    // JSONL 中只有一个真实合成 user 边界。
    assert.equal(x.cli.turns.length, 2);

    assert.equal(
      unobservedClaudeBoundaries(x.cli),
      n - 2
    );

    const totals = emptyClaudeTurns();

    mergeClaudeTurns(
      totals,
      x.cli,
      x.usage
    );

    assertClaudeTurnTotals(totals, 1);

    assert.equal(totals.emptyExhausted, 1);

    assert.equal(
      totals.syntheticUserBoundaries,
      1
    );

    assert.equal(
      totals.unobservedBoundaries,
      n - 2
    );

    assert.equal(
      totals.unemittedRequests,
      1
    );

    assert.equal(
      totals.reportedTurns,
      n
    );

    assert.equal(totals.invalidated, 1);
  }
});

test("v8 unemitted replies reject forged or missing evidence", () => {
  for (const patch of [
    {
      isSynthetic: false,
    },

    {
      isSynthetic: undefined,
    },

    {
      session_id: "foreign",
    },

    {
      parent_tool_use_id: "tool",
    },

    {
      message: {
        role: "user",

        content: [{
          type: "tool_result",
          content: "x",
        }],
      },
    },
  ]) {
    const events = unemittedReply(2);

    events[1] = {
      ...events[1],
      ...patch,
    };

    assert.throws(() =>
      decodeEvents(
        "claude",
        0,
        lines(events)
      )
    );
  }

  for (const patch of [
    { num_turns: 3 },

    { num_turns: 1 },

    { result: "{}" },

    { result: null },

    { modelUsage: {} },

    { safety_stops: 1 },

    { permission_denials: [{}] },

    { terminal_reason: "api_error" },
  ]) {
    const events = unemittedReply(2);

    events[events.length - 1] = {
      ...events.at(-1)!,
      ...patch,
    };

    assert.throws(() =>
      decodeEvents(
        "claude",
        0,
        lines(events)
      )
    );
  }

  const missingUser = unemittedReply(3, true);

  missingUser.splice(1, 1);

  assert.throws(() =>
    decodeEvents(
      "claude",
      1,
      lines(missingUser)
    )
  );
});

test("v8 unobserved resend cannot conceal visible response tokens", () => {
  const events = unemittedReply(3, true);

  const terminal = events.at(-1)!;

  events[events.length - 1] = {
    ...terminal,

    usage: {
      ...(terminal.usage as object),

      output_tokens: 10,

      output_tokens_details: {
        thinking_tokens: 9,
      },
    },

    modelUsage: {
      [B]: {
        canonicalModel: B,

        outputTokens: 10,
        thinkingTokens: 9,

        webSearchRequests: 0,
      },
    },
  };

  assert.throws(
    () => decodeEvents(
      "claude",
      1,
      lines(events)
    ),

    /CLAUDE_UNEMITTED_VISIBLE_OUTPUT_RISK/
  );
});

test("v8 mixed empty reply accounting closes without fabricated message IDs", () => {
  const totals = emptyClaudeTurns();

  const cases = [
    {
      exit: 0,
      events: thinkingOnlyEnd(),
    },

    {
      exit: 0,
      events: unemittedReply(2),
    },

    {
      exit: 1,
      events: unemittedReply(3, true),
    },

    {
      exit: 1,
      events: measuredConnectionFailure(),
    },
  ];

  for (const item of cases) {
    const decoded = decodeEvents(
      "claude",
      item.exit,
      lines(item.events)
    );

    assert(decoded.cli);

    assertCliOutcome(
      "claude",
      decoded.rawText,
      decoded
    );

    mergeClaudeTurns(
      totals,
      decoded.cli,
      decoded.usage
    );
  }

  assertClaudeTurnTotals(
    totals,
    4
  );

  assert.equal(totals.reportedTurns, 9);

  assert.equal(totals.extraTurns, 5);

  assert.equal(
    totals.syntheticUserBoundaries,
    4
  );

  assert.equal(
    totals.messageIdBoundaries,
    0
  );

  assert.equal(
    totals.unobservedBoundaries,
    1
  );

  assert.equal(
    totals.unemittedRequests,
    2
  );

  assert.equal(
    totals.zeroTextEndTurns,
    2
  );

  assert.equal(totals.invalidated, 4);

  assert.throws(() =>
    assertClaudeTurnTotals(
      {
        ...totals,
        unobservedBoundaries: 0,
      },

      4
    )
  );

  assert.throws(() =>
    assertClaudeTurnTotals(
      {
        ...totals,
        unobservedBoundaries: 2,
      },

      4
    )
  );
});

test("v8 all corrected CLI shapes remain outside arbitration", async () => {
  const cases = [
    {
      exit: 0,
      events: thinkingOnlyEnd(),
      expected: "",
    },

    {
      exit: 0,
      events: thinkingOnlyEnd('{"d":'),
      expected: '{"d":',
    },

    {
      exit: 0,
      events: unemittedReply(2),
      expected: "",
    },

    {
      exit: 1,
      events: unemittedReply(3, true),
      expected: "",
    },

    {
      exit: 1,
      events: measuredConnectionFailure(),
      expected: '{"d":',
    },
  ];

  for (const [i, item] of cases.entries()) {
    const decoded = decodeEvents(
      "claude",
      item.exit,
      lines(item.events)
    );

    const ledger = new TruncationLedger();

    let claudeCalls = 0;

    let requestHash = "";

    const z = await play(
      `F0${i + 1}`,

      {
        k: "F",
        text: "双层板 50×40mm",
      },

      "E",

      1,

      async q => {
        if (q.providerId === "codex") {
          return JSON.stringify(
            answer("HOLD")
          );
        }

        claudeCalls++;

        requestHash = computeRequestHash(q);

        const audit = makeExecutionAudit(
          q,
          decoded,
          mockTiming("claude").timing,
          []
        );

        assert.equal(
          audit.exitCode,
          item.exit
        );

        assert.equal(
          audit.responseSha256,
          digest(item.expected)
        );

        const persisted = JSON.parse(
          JSON.stringify(audit)
        ) as Audit;

        return candidateForPlay(
          q,

          decoded.rawText,

          persisted,

          ledger
        );
      }
    );

    assert.equal(claudeCalls, 1);

    assert.equal(z.drafts[1], null);

    assert.deepEqual(
      ledger.restoreAccounting([z]),
      [requestHash]
    );

    assert.equal(
      z.calls[1]!.outputChars,
      [...item.expected].length
    );
  }
});

const V9_OUTPUT_PROBES = [
  {
    id: "r1",

    turns: 1,

    primary: 201,
    secondary: 1533,

    reasoning: 180,

    delta: 1332,
  },

  {
    id: "r2",

    turns: 2,

    primary: 201,
    secondary: 203,

    reasoning: 180,

    delta: 2,
  },

  {
    id: "r3",

    turns: 2,

    primary: 128021,
    secondary: 129353,

    reasoning: 128000,

    delta: 1332,
  },

  {
    id: "r4",

    turns: 2,

    primary: 128021,
    secondary: 129353,

    reasoning: 128000,

    delta: 1332,
  },

  {
    id: "r5",

    turns: 2,

    primary: 128020,
    secondary: 128020,

    reasoning: 128000,

    delta: 0,
  },
] as const;

type OutputProbe =
  (typeof V9_OUTPUT_PROBES)[number];

function outputProbeStream(
  probe: OutputProbe
): SyntheticFrame[] {
  const events: SyntheticFrame[] =
    probe.turns === 1
      ? [
          claInit,

          roundMessage(
            "msg_single",
            null
          ),

          roundMessage(
            "msg_single",
            "{}"
          ),

          claResult,
        ]
      : continuedStream([
          probe.id === "r2"
            ? '{"d":'
            : null,

          "{}",
        ]);

  const retry: SyntheticFrame = {
    type: "system",

    subtype: "api_retry",

    session_id: "s",

    attempt: 1,

    max_retries: 10,

    error_status: null,

    error: "unknown",
  };

  if (
    probe.id === "r1" ||
    probe.id === "r3"
  ) {
    events.splice(
      1,
      0,
      retry
    );
  }

  if (probe.id === "r4") {
    const boundary = events.findIndex(
      e => e.type === "user"
    );

    assert(boundary >= 0);

    events.splice(
      boundary + 1,
      0,
      retry
    );
  }

  // r5 仅用于验证 TCP RST 后双轨相等的计数情况。
  // 不对未提供的内部通知数量作假设。
  const terminal = events.at(-1)!;

  events[events.length - 1] = {
    ...terminal,

    usage: {
      ...claResult.usage,

      output_tokens:
        probe.primary,

      output_tokens_details: {
        thinking_tokens:
          probe.reasoning,
      },
    },

    modelUsage: {
      [B]: {
        canonicalModel: B,

        outputTokens:
          probe.secondary,

        thinkingTokens:
          probe.reasoning,

        webSearchRequests: 0,
      },
    },
  };

  return events;
}

function patchProbeModelOutput(
  events: SyntheticFrame[],

  value: unknown
): SyntheticFrame[] {
  const copy =
    structuredClone(events);

  const last = copy.at(-1)!;

  const usage = last.modelUsage as Record<
    string,
    Record<string, unknown>
  >;

  if (value === undefined) {
    delete usage[B]!.outputTokens;
  } else {
    usage[B]!.outputTokens = value;
  }

  return copy;
}

test("v9 accepts all five measured dual-output counter patterns", () => {
  const totals =
    emptyClaudeOutputTotals();

  let primaryTotal = 0;

  for (const probe of V9_OUTPUT_PROBES) {
    const events =
      outputProbeStream(probe);

    const x = decodeEvents(
      "claude",

      0,

      lines(events)
    );

    assert(x.cli);

    assert.equal(
      x.cli.cliTurns,

      probe.turns
    );

    assert.equal(
      x.usage.output,

      probe.primary
    );

    assert.equal(
      x.usage.reasoning,

      probe.reasoning
    );

    assert.deepEqual(
      x.claudeOutput,

      {
        usageOutputTokens:
          probe.primary,

        modelUsageOutputTokens:
          probe.secondary,

        deltaTokens:
          probe.delta,
      }
    );

    if (probe.turns === 1) {
      assert.equal(
        x.finish,
        "end_turn"
      );

      assert.equal(x.rawText, "{}");
    } else {
      assert.equal(
        x.finish,
        "max_tokens"
      );

      assert.equal(
        x.rawText,

        probe.id === "r2"
          ? '{"d":'
          : ""
      );
    }

    if (probe.id === "r2") {
      assert.equal(
        x.telemetry.apiRetry,
        0
      );

      assert.equal(
        x.claudeOutput?.deltaTokens,
        2
      );
    }

    mergeClaudeOutput(
      totals,

      x.usage.output,

      x.claudeOutput,

      x.cli.cliTurns
    );

    primaryTotal += x.usage.output!;
  }

  assert.deepEqual(
    totals,

    {
      reportedRequests: 5,

      unreportedRequests: 0,

      singleGapRequests: 1,

      multiGapRequests: 3,

      pairedUsageOutputTokens: 384464,

      unpairedUsageOutputTokens: 0,

      modelUsageOutputTokens: 388462,

      deltaTokens: 3998,

      maxDeltaTokens: 1332,
    }
  );

  assertClaudeOutputTotals(
    totals,

    5,

    primaryTotal
  );

  assert.equal(
    primaryTotal,
    384464
  );
});

test("v9 rejects reversed and malformed secondary output counters", () => {
  for (const probe of V9_OUTPUT_PROBES) {
    for (const bad of [
      -1,

      0.5,

      null,

      false,

      "1533",

      Number.MAX_SAFE_INTEGER + 1,

      probe.primary - 1,
    ]) {
      const events =
        patchProbeModelOutput(
          outputProbeStream(probe),

          bad
        );

      assert.throws(
        () => decodeEvents(
          "claude",

          0,

          lines(events)
        ),

        /CLAUDE_OUTPUT_USAGE_(SECONDARY|REVERSED)/
      );
    }
  }

  for (const bad of [
    -1,

    1.25,

    undefined,

    null,

    "201",

    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.throws(() =>
      readClaudeOutput(
        bad,
        1533
      )
    );
  }
});

test("v9 unreported secondary counters remain explicitly missing", () => {
  const totals =
    emptyClaudeOutputTotals();

  for (const probe of V9_OUTPUT_PROBES) {
    const events =
      patchProbeModelOutput(
        outputProbeStream(probe),

        undefined
      );

    const x = decodeEvents(
      "claude",

      0,

      lines(events)
    );

    assert(x.cli);

    assert.deepEqual(
      x.claudeOutput,

      {
        usageOutputTokens:
          probe.primary,

        modelUsageOutputTokens:
          null,

        deltaTokens:
          null,
      }
    );

    mergeClaudeOutput(
      totals,

      x.usage.output,

      x.claudeOutput,

      x.cli.cliTurns
    );
  }

  assert.equal(
    totals.reportedRequests,
    0
  );

  assert.equal(
    totals.unreportedRequests,
    5
  );

  assert.equal(
    totals.unpairedUsageOutputTokens,
    384464
  );

  assert.equal(
    totals.pairedUsageOutputTokens,
    0
  );

  assert.equal(
    totals.deltaTokens,
    0
  );

  assertClaudeOutputTotals(
    totals,

    5,

    384464
  );

  const codex = decodeEvents(
    "codex",

    0,

    lines(cod)
  );

  assert.equal(
    codex.claudeOutput,
    null
  );
});

test("v9 output accounting never weakens thinking-token consistency", () => {
  for (const probe of V9_OUTPUT_PROBES) {
    const events =
      outputProbeStream(probe);

    const last = events.at(-1)!;

    const modelUsage =
      last.modelUsage as Record<
        string,
        Record<string, unknown>
      >;

    modelUsage[B]!.thinkingTokens =
      probe.reasoning + 1;

    assert.throws(
      () => decodeEvents(
        "claude",

        0,

        lines(events)
      ),

      /CLAUDE_THINKING_USAGE_MISMATCH/
    );
  }
});

test("v10 unexplained failed-stream output gaps never authorize resampling", async () => {
  for (const [primary, secondary] of [
    [32001, 33333],

    [32011, 33343],

    [32000, 33332],

    [32000, 31999],
  ] as const) {
    const events = transportFailureStream({
      progress: true,

      retries: 10,
    });

    const last = events.at(-1)!;

    const usage =
      last.usage as Record<
        string,
        unknown
      >;

    const modelUsage =
      last.modelUsage as Record<
        string,
        Record<string, unknown>
      >;

    usage.output_tokens = primary;

    modelUsage[B]!.outputTokens =
      secondary;

    assert.equal(
      classifyClaudeFailure(
        events,

        1,

        B
      ),

      null
    );

    const diagnostic =
      claudeFailureDiagnostic(
        events,
        1
      );

    assert.equal(
      diagnostic.outputAccounting
        .usageOutputTokens,

      primary
    );

    assert.equal(
      diagnostic.outputAccounting
        .modelUsageOutputTokens,

      secondary
    );

    assert.equal(
      diagnostic.outputAccounting
        .deltaTokens,

      secondary - primary
    );

    let attempts = 0;

    await assert.rejects(
      boundedTransport(
        async () => {
          attempts++;

          return decodeEvents(
            "claude",

            1,

            lines(events)
          );
        },

        () => false,

        async () =>
          assert.fail(
            "UNPROVEN_EOF_RESAMPLING"
          ),

        "claude"
      ),

      ClaudeResultError
    );

    assert.equal(attempts, 1);
  }
});

test("v9 audit and totals reject forged dual-output evidence", () => {
  const q = {
    ...request("claude"),

    purpose: "vb3d-S06-E-blind",

    sampleId: 3,
  };

  const decoded = decodeEvents(
    "claude",

    0,

    lines(
      outputProbeStream(
        V9_OUTPUT_PROBES[2]
      )
    )
  );

  const audit = makeExecutionAudit(
    q,

    decoded,

    mockTiming("claude").timing,

    []
  );

  assert(audit.claudeOutput);

  verifyExecution(
    q,
    decoded.rawText,
    audit
  );

  for (const patch of [
    { usageOutputTokens: 128022 },

    { modelUsageOutputTokens: 128020 },

    { deltaTokens: 1333 },

    { deltaTokens: null },

    { modelUsageOutputTokens: null },

    { additionalValue: "unregistered" },
  ]) {
    assert.throws(() =>
      verifyExecution(
        q,

        decoded.rawText,

        {
          ...audit,

          claudeOutput: {
            ...audit.claudeOutput!,
            ...patch,
          },
        } as Audit
      )
    );
  }

  assert.throws(() =>
    assertClaudeOutput(
      "codex",

      128021,

      audit.claudeOutput
    )
  );

  const totals =
    emptyClaudeOutputTotals();

  mergeClaudeOutput(
    totals,

    audit.usage.output,

    audit.claudeOutput,

    audit.cli!.cliTurns
  );

  assertClaudeOutputTotals(
    totals,

    1,

    128021
  );

  for (const patch of [
    { reportedRequests: 2 },

    { unreportedRequests: 1 },

    { deltaTokens: 0 },

    { maxDeltaTokens: 1333 },

    { singleGapRequests: 2 },

    { pairedUsageOutputTokens: 128020 },

    { modelUsageOutputTokens: 129352 },

    { unpairedUsageOutputTokens: 1 },
  ]) {
    assert.throws(() =>
      assertClaudeOutputTotals(
        {
          ...totals,
          ...patch,
        },

        1,

        128021
      )
    );
  }
});

test("v9 accounting survives gateway replay without adopting continuation text", async () => {
  const root = realpathSync(tmpdir());

  const dir = mkdtempSync(
    join(root, "vb3d-output-")
  );

  try {
    let providerCalls = 0;

    const liveTotals =
      emptyClaudeOutputTotals();

    const replayTotals =
      emptyClaudeOutputTotals();

    for (const [i, probe] of
      V9_OUTPUT_PROBES.entries()) {
      const q: LlmRequest = {
        ...request("claude"),

        purpose:
          `vb3d-F0${i + 1}-E-blind`,
      };

      const decoded = decodeEvents(
        "claude",

        0,

        lines(outputProbeStream(probe))
      );

      const audit = makeExecutionAudit(
        q,

        decoded,

        mockTiming("claude").timing,

        []
      );

      const live = await callLlm(q, {
        mode: "live",

        cacheDir: dir,

        timeoutMs:
          GATEWAY_TIMEOUT_MS,

        providerImpl: async () => {
          providerCalls++;

          return {
            rawText: decoded.rawText,

            actualModel: B,

            latencyMs: 1,
          };
        },
      });

      assert(live);

      assert.equal(
        live.fromCache,
        false
      );

      assert.equal(
        live.record.rawText,
        decoded.rawText
      );

      const liveCandidate =
        candidateForPlay(
          q,

          live.record.rawText,

          audit,

          new TruncationLedger()
        );

      assert.equal(
        liveCandidate,

        probe.turns === 1
          ? "{}"
          : ""
      );

      mergeClaudeOutput(
        liveTotals,

        audit.usage.output,

        audit.claudeOutput,

        audit.cli!.cliTurns
      );

      const storedAudit = JSON.parse(
        JSON.stringify(audit)
      ) as Audit;

      const replay = await callLlm(q, {
        mode: "replay",

        cacheDir: dir,

        timeoutMs:
          GATEWAY_TIMEOUT_MS,

        providerImpl: async () =>
          assert.fail(
            "FORBIDDEN_REPLAY_PROVIDER"
          ),
      });

      assert(replay);

      assert.equal(
        replay.fromCache,
        true
      );

      assert.equal(
        replay.replayMatch,
        "exact"
      );

      assert.deepEqual(
        replay.record,

        live.record
      );

      const replayCandidate =
        candidateForPlay(
          q,

          replay.record.rawText,

          storedAudit,

          new TruncationLedger()
        );

      assert.equal(
        replayCandidate,

        liveCandidate
      );

      mergeClaudeOutput(
        replayTotals,

        storedAudit.usage.output,

        storedAudit.claudeOutput,

        storedAudit.cli!.cliTurns
      );
    }

    assert.equal(providerCalls, 5);

    assert.deepEqual(
      liveTotals,
      replayTotals
    );

    assertClaudeOutputTotals(
      replayTotals,

      5,

      384464
    );

    assert.equal(
      replayTotals.deltaTokens,
      3998
    );
  } finally {
    assert(
      dirname(dir) === root &&

      basename(dir).startsWith(
        "vb3d-output-"
      ) &&

      !lstatSync(dir).isSymbolicLink() &&

      realpathSync(dir) === dir,

      "TEMP_OWNERSHIP"
    );

    rmSync(dir, {
      recursive: true,

      force: false,

      maxRetries: 3,
    });
  }
});

test("v9 pins v8 aborted inventory without scoring historical responses", () => {
  const parentBytes = readFileSync(
    new URL(
      "../../fixtures/ablation-3d/v9/v7-abort.json",

      import.meta.url
    )
  );

  assert.equal(
    digest(parentBytes),

    "582ea43bcd89345d8f0a2524beec4d4eb94ae827111f5470530215d8b0ea8b3a"
  );

  const bytes = readFileSync(
    new URL(
      "../../fixtures/ablation-3d/v9/v8-abort.json",

      import.meta.url
    )
  );

  const incident = JSON.parse(
    bytes.toString("utf8")
  );

  assert.equal(
    incident.runId,
    V8.runId
  );

  assert.equal(
    incident.protocol,
    V8.protocol
  );

  assert.equal(
    incident.registry,
    V8.registry
  );

  assert.equal(
    incident.observedFailure.requestHash,

    V8_FAILED_REQUEST
  );

  assert.equal(
    incident.observedFailure
      .persistedCallsAtFailure,

    272
  );

  assert.equal(
    incident.persistedCodexRecords,
    264
  );

  assert.equal(
    incident.persistedClaudeRecords,
    9
  );

  assert.equal(
    incident.persistedUsage.claude.output,

    1108923
  );

  assert.equal(
    incident.persistedClaudeTurns
      .discardedVisibleBytes,

    620
  );

  assert.equal(
    incident.persistedClaudeTurns
      .invalidated,

    2
  );

  assert.equal(
    incident.observedParserBoundary
      .differenceDirection,

    "UNKNOWN"
  );

  assert.equal(
    incident.scored,
    false
  );

  assert.equal(
    incident.reusedByV9,
    false
  );

  const files: Record<string, string> =
    incident.files;

  assert.equal(
    Object.keys(files).length,
    547
  );

  verifyEighthInventory(files);

  for (const row of V8_CLAUDE_AUDITS) {
    assert(
      Object.hasOwn(
        files,

        `audit/${row.hash}.json`
      )
    );
  }

  assert(
    !Object.hasOwn(
      files,

      `audit/${V8_FAILED_REQUEST}.json`
    )
  );

  const missing = {
    ...files,
  };

  delete missing[
    `audit/${V8_CLAUDE_AUDITS[0]!.hash}.json`
  ];

  assert.throws(() =>
    verifyEighthInventory(missing)
  );

  const record = Object.keys(files).find(
    k => k.startsWith("records/")
  )!;

  const h = record.split("/").at(-1)!
    .replace(/\.json$/, "");

  const forged = {
    ...files,
  };

  forged[
    record.replace(
      h,

      V8_FAILED_REQUEST
    )
  ] = files[record]!;

  forged[
    `audit/${V8_FAILED_REQUEST}.json`
  ] = files[`audit/${h}.json`]!;

  delete forged[record];

  delete forged[`audit/${h}.json`];

  assert.throws(
    () => verifyEighthInventory(forged),

    /V8_FAILED_REQUEST_PRESENT/
  );

  assert.equal(
    V8_TRANSPORT_POLICY.version,

    8
  );

  assert.equal(
    TRANSPORT_POLICY.version,

    10
  );
});

test("v9 reconstructs v8 S06 and all nine persisted Claude identities", async () => {
  const z = process.env.VB3D_REGISTRY_SHA256
    ? load()
    : generate(
        process.env.VB3D_DEV_KEY!,

        process.env.VB3D_DEV_RECEIPT!
      );

  const rows = [
    {
      caseId: "S06",

      sampleId: 3,

      hash: V8_FAILED_REQUEST,
    },

    ...V8_CLAUDE_AUDITS,
  ];

  assert.equal(
    new Set(
      rows.map(row => row.hash)
    ).size,

    10
  );

  for (const row of rows) {
    const c = z.cases.find(
      c => c.id === row.caseId
    );

    assert(c);

    const received: LlmRequest[] = [];

    await play(
      c.id,

      c.x,

      "E",

      row.sampleId,

      async q => {
        received.push(q);

        return JSON.stringify(
          answer("HOLD")
        );
      }
    );

    assert.equal(
      received.length,
      2
    );

    const first = received[0]!;

    const blind = received[1]!;

    assert.equal(
      first.providerId,
      "codex"
    );

    assert.equal(
      blind.providerId,
      "claude"
    );

    assert.equal(
      blind.model,
      B
    );

    assert.equal(
      blind.purpose,

      `vb3d-${row.caseId}-E-blind`
    );

    assert.equal(
      blind.sampleId,

      row.sampleId
    );

    assert.equal(
      first.prompt,

      blind.prompt
    );

    assert.deepEqual(
      blind.params,

      {
        reasoningEffort: "max",
      }
    );

    assert.equal(
      computeRequestHash(blind),

      row.hash
    );

    if (row.hash === V8_FAILED_REQUEST) {
      assert.equal(
        c.hard,
        true
      );

      assert.equal(
        Buffer.byteLength(
          blind.prompt,

          "utf8"
        ),

        29618
      );
    }
  }
});

type InterruptedVariant =
  | "D1"
  | "P1"
  | "D2"
  | "P2"
  | "E2a"
  | "E2b"
  | "E3a"
  | "E3b";

function v10Pulse(
  attempt: number,

  max: number,

  status: number | null
): SyntheticFrame {
  return {
    type: "system",

    subtype: "api_retry",

    session_id: "s",

    attempt,

    max_retries: max,

    error_status: status,

    error:
      status === null
        ? "unknown"
        : "server_error",
  };
}

function v10Thinking(
  i: number
): SyntheticFrame {
  return {
    type: "system",

    subtype: "thinking_tokens",

    session_id: "s",

    estimated_tokens:
      (i + 1) * 16,

    estimated_tokens_delta: 16,
  };
}

function v10Interrupted(
  variant: InterruptedVariant,

  options: {
    heartbeats?: number;

    modelOutput?: number;

    cacheWrite?: number;
  } = {}
): SyntheticFrame[] {
  const closed =
    variant === "D2" ||
    variant === "P2" ||
    variant === "E2b" ||
    variant === "E3b";

  const gateway =
    variant === "D1" ||
    variant === "P1" ||
    variant === "D2" ||
    variant === "P2";

  const starts =
    variant === "E2a"
      ? 11
      : variant === "E2b" ||
          variant === "E3b"
        ? 3
        : closed
          ? 1
          : 2;

  const heartbeatCount =
    options.heartbeats ??
    (
      variant === "E2a"
        ? 11
        : closed
          ? 0
          : 2
    );

  const modelOutput =
    options.modelOutput ??
    1333 * starts;

  const events: SyntheticFrame[] = [
    claInit,
  ];

  if (variant === "D1" || variant === "P1") {
    assert(heartbeatCount >= 2);

    events.push(v10Thinking(0));

    events.push(v10Pulse(1, 10, null));

    for (
      let i = 1;
      i < heartbeatCount;
      i++
    ) {
      events.push(v10Thinking(i));
    }

    if (variant === "D1") {
      events.push(
        v10Pulse(2, 10, null)
      );
    }

    for (let i = 1; i <= 8; i++) {
      events.push(
        v10Pulse(
          i,

          8,

          i === 1 ? 502 : 503
        )
      );
    }
  } else if (
    variant === "D2" ||
    variant === "P2"
  ) {
    events.push(
      roundMessage("thinking-0", null)
    );

    for (let i = 1; i <= 9; i++) {
      events.push(
        v10Pulse(
          i,

          9,

          i === 1 ? 502 : 503
        )
      );
    }
  } else if (variant === "E2a") {
    for (let i = 1; i <= 10; i++) {
      events.push(v10Thinking(i));

      events.push(
        v10Pulse(i, 10, null)
      );
    }

    // 最新一轮的生成活动位于最后一次内部重试之后。
    events.push(v10Thinking(11));
  } else if (variant === "E3a") {
    events.push(
      v10Thinking(0),

      v10Pulse(1, 10, null),

      v10Thinking(1)
    );
  } else {
    for (let i = 0; i < 3; i++) {
      events.push(
        roundMessage(
          "thinking-" + i,

          null
        )
      );
    }
  }

  const apiError = gateway
    ? "server_error"
    : variant === "E3a"
      ? "unexpected_response"
      : "connection_failed";

  const syntheticText =
    "synthetic transport failure";

  events.push({
    type: "assistant",

    session_id: "s",

    parent_tool_use_id: null,

    is_api_error_message: true,

    error: "server_error",

    api_error: apiError,

    message: {
      role: "assistant",

      model: "<synthetic>",

      content: [{
        type: "text",

        text: syntheticText,
      }],
    },
  });

  events.push({
    type: "result",

    subtype: "success",

    session_id: "s",

    is_error: true,

    num_turns: 1,

    stop_reason: "stop_sequence",

    terminal_reason: "api_error",

    api_error: apiError,

    api_error_status:
      gateway ? 503 : null,

    result: syntheticText,

    permission_denials: [],

    safety_stops: 0,

    usage: {
      input_tokens: 2 * starts,

      output_tokens: starts,

      output_tokens_details: {
        thinking_tokens: 0,
      },

      cache_creation_input_tokens:
        options.cacheWrite ?? 40170,

      cache_read_input_tokens: 0,

      server_tool_use: {
        web_search_requests: 0,

        web_fetch_requests: 0,
      },
    },

    modelUsage: {
      [B]: {
        canonicalModel: B,

        thinkingTokens: 0,

        outputTokens: modelOutput,

        webSearchRequests: 0,
      },
    },
  });

  return events;
}

function v10Proof(
  variant: InterruptedVariant
): ClaudeRetryProof {
  const failure =
    classifyClaudeFailure(
      v10Interrupted(variant),

      1,

      B
    );

  assert(
    failure instanceof ClaudeStreamLostError
  );

  return failure.proof;
}

test("v10 frozen recovery policy preserves v9 experiment limits", () => {
  assert.equal(
    TRANSPORT_POLICY.version,
    10
  );

  assert.equal(
    V9_TRANSPORT_POLICY.version,
    9
  );

  assert.equal(
    TRANSPORT_POLICY.globalLimit,
    4
  );

  assert.equal(
    TRANSPORT_POLICY.claudeLimit,
    2
  );

  assert.equal(
    TRANSPORT_POLICY.timeoutMs,
    7_200_000
  );

  assert.equal(
    TRANSPORT_POLICY.gatewayTimeoutMs,
    30_000_000
  );

  assert.deepEqual(
    TRANSPORT_POLICY.retryDelaysMs,

    [30000, 90000, 180000]
  );

  assert.equal(
    TRANSPORT_POLICY.resumePolicy,

    "forbidden"
  );

  assert.equal(
    TRANSPORT_POLICY.claudeShortExhaustionPolicy,

    "reject_unproven_zero_or_one_retry"
  );
});

test("v10 S07 and S08 production diagnostics match D1 reconstruction", () => {
  for (const row of V9_FAILURES) {
    const expected = row.diagnostic;

    const events = v10Interrupted(
      "D1",

      {
        heartbeats:
          expected.thinkingEvents,

        modelOutput:
          expected.outputAccounting
            .modelUsageOutputTokens,

        cacheWrite:
          expected.usage.cacheWrite,
      }
    );

    const diagnostic =
      claudeFailureDiagnostic(
        events,
        1
      );

    assert.equal(
      diagnostic.code,

      expected.code
    );

    assert.deepEqual(
      diagnostic.retryStatuses,

      expected.retryStatuses
    );

    assert.deepEqual(
      diagnostic.usage,

      expected.usage
    );

    assert.deepEqual(
      diagnostic.outputAccounting,

      expected.outputAccounting
    );

    assert.equal(
      diagnostic.thinkingEvents,

      expected.thinkingEvents
    );

    assert.equal(
      diagnostic.thinkingBlocks,
      0
    );

    assert.equal(
      diagnostic.realTextBlocks,
      0
    );

    assert.equal(
      diagnostic.syntheticMessages,
      1
    );

    assert.equal(
      diagnostic.retriesAfterProgress,
      9
    );

    const e =
      classifyClaudeFailure(
        events,

        1,

        B
      );

    assert(e instanceof ClaudeStreamLostError);

    assert.equal(
      e.proof.profile,

      "remaining_8_two_notices"
    );

    assert.equal(
      e.proof.retryTrace.length,

      10
    );

    assert.equal(
      e.proof.discardedModelOutputTokens,

      expected.outputAccounting
        .modelUsageOutputTokens
    );

    assert.equal(
      e.proof.discardedModelDeltaTokens,

      expected.outputAccounting
        .deltaTokens
    );

    assertRetryProof(
      e.proof,

      "claude"
    );
  }
});

test("v10 segmented retry budgets recognize D1 P1 D2 and P2", () => {
  const rows: {
    variant: InterruptedVariant;

    length: number;

    after: number;

    budget: number;

    primary: number;

    profile: RetryProfile;
  }[] = [
    {
      variant: "D1",

      length: 10,
      after: 9,
      budget: 8,

      primary: 2,

      profile:
        "remaining_8_two_notices",
    },

    {
      variant: "P1",

      length: 9,
      after: 8,
      budget: 8,

      primary: 2,

      profile:
        "remaining_8_one_notice",
    },

    {
      variant: "D2",

      length: 9,
      after: 9,
      budget: 9,

      primary: 1,

      profile:
        "remaining_9_no_prefix",
    },

    {
      variant: "P2",

      length: 9,
      after: 9,
      budget: 9,

      primary: 1,

      profile:
        "remaining_9_no_prefix",
    },
  ];

  for (const row of rows) {
    const p = v10Proof(row.variant);

    assert.equal(
      p.profile,

      row.profile
    );

    assert.equal(
      p.internalApiRetries,

      row.length
    );

    assert.equal(
      p.retriesAfterProgress,

      row.after
    );

    assert.equal(
      p.discardedOutputTokens,

      row.primary
    );

    assert.equal(
      p.discardedReasoningTokens,

      0
    );

    assert.equal(
      exhaustedRetryBudget(
        p.retryTrace,

        p.retriesAfterProgress
      ),

      row.budget
    );

    assert.equal(
      hasExhaustedRetries(
        p.retryTrace,

        p.retriesAfterProgress
      ),

      true
    );

    assert.equal(
      deriveRetryProfile(p),

      row.profile
    );

    assertRetryProof(
      p,

      "claude"
    );
  }
});

test("v10 E2a preserves progress after the tenth retry", () => {
  const p = v10Proof("E2a");

  assert.equal(
    p.profile,

    "eleven_interrupted_streams"
  );

  assert.equal(p.status, null);

  assert.equal(
    p.terminalApiError,

    "connection_failed"
  );

  assert.equal(
    p.internalApiRetries,

    10
  );

  assert.equal(
    p.retriesAfterProgress,

    0
  );

  assert.equal(
    p.discardedInputTokens,

    22
  );

  assert.equal(
    p.discardedOutputTokens,

    11
  );

  assert.equal(
    p.discardedReasoningTokens,

    0
  );

  assert.equal(
    p.discardedModelOutputTokens,

    14663
  );

  assert.equal(
    p.discardedModelDeltaTokens,

    14652
  );

  // 普通末段耗尽判定不成立。
  // 独立的十一条流特征才允许该失败恢复。
  assert.equal(
    hasExhaustedRetries(
      p.retryTrace,

      p.retriesAfterProgress
    ),

    false
  );

  assertRetryProof(
    p,

    "claude"
  );
});

test("v10 E2b E3a and E3b remain non-retryable", async () => {
  for (const variant of [
    "E2b",
    "E3a",
    "E3b",
  ] as const) {
    const events =
      v10Interrupted(variant);

    assert.equal(
      classifyClaudeFailure(
        events,

        1,

        B
      ),

      null
    );

    let attempts = 0;

    await assert.rejects(
      boundedTransport(
        async () => {
          attempts++;

          return decodeEvents(
            "claude",

            1,

            lines(events)
          );
        },

        () => false,

        async () =>
          assert.fail("LOW_RETRY_RESAMPLED"),

        "claude"
      ),

      ClaudeResultError
    );

    assert.equal(attempts, 1);
  }
});

test("v10 segmented trace rejects invented budgets and skipped attempts", () => {
  const valid =
    v10Proof("D1").retryTrace;

  assert(isRetryTrace(valid));

  for (const [index, patch] of [
    [0, { attempt: 2 }],

    [1, { attempt: 3 }],

    [2, { maxRetries: 9 }],

    [3, { maxRetries: 10 }],

    [4, { attempt: 1 }],

    [5, { status: 401 }],

    [6, { status: "503" }],

    [7, { maxRetries: 0 }],

    [8, { maxRetries: 8.5 }],

    [9, { attempt: 7 }],

    [9, { maxRetries: 11 }],

    [9, { message: "unregistered" }],
  ] as const) {
    const changed =
      structuredClone(valid);

    changed[index] = {
      ...changed[index]!,
      ...patch,
    } as RetryPulse;

    assert.equal(
      isRetryTrace(changed),

      false
    );
  }

  assert.equal(
    hasExhaustedRetries(
      valid,
      7
    ),

    false
  );

  assert.equal(
    hasExhaustedRetries(
      valid.slice(0, -1),

      8
    ),

    false
  );

  assert.equal(
    hasExhaustedRetries(
      [
        {
          attempt: 1,

          maxRetries: 1,

          status: 503,
        },
      ],

      1
    ),

    false
  );
});

test("v10 new interrupted profiles cannot bypass security and identity checks", () => {
  const original =
    v10Interrupted("D1");

  for (const patch of [
    { api_error_status: 400 },

    { api_error_status: 401 },

    { api_error_status: 403 },

    { api_error_status: 404 },

    { api_error_status: 422 },

    { api_error_status: null },

    { api_error: "max_output_tokens" },

    { api_error: "empty_completion" },

    { api_error: "authentication_error" },

    { api_error: "insufficient_quota" },

    { api_error: "model_fallback" },

    { stop_reason: "end_turn" },

    { stop_reason: "max_tokens" },

    { result: '{"d":"KEEP"}' },

    { safety_stops: 1 },

    { permission_denials: [{}] },

    { subagent_stats: { spawned: 1 } },

    { num_turns: 2 },

    { is_error: false },

    { modelUsage: { other: {} } },
  ]) {
    const changed =
      replaceFailureTerminal(
        original,

        patch
      );

    assert.equal(
      classifyClaudeFailure(
        changed,

        1,

        B
      ),

      null
    );
  }

  for (const extra of [
    {
      type: "user",

      session_id: "s",

      isSynthetic: true,
    },

    {
      type: "system",

      subtype: "status",

      session_id: "foreign",
    },

    {
      type: "assistant",

      session_id: "s",

      message: {
        model: B,

        content: [{
          type: "tool_use",
        }],
      },
    },

    {
      type: "assistant",

      session_id: "s",

      message: {
        model: "other",

        content: [{
          type: "thinking",
        }],
      },
    },

    {
      type: "system",

      subtype: "status",

      session_id: "s",

      nested: {
        command: "unused",
      },
    },
  ]) {
    const events =
      structuredClone(original);

    events.splice(1, 0, extra);

    assert.equal(
      classifyClaudeFailure(
        events,

        1,

        B
      ),

      null
    );
  }
});

test("v10 first real text block forbids interrupted-stream recovery", () => {
  for (const text of [
    "",

    "{",

    '{"d":',

    '{"d":"KEEP"}',

    "refusal",

    "invalid JSON",
  ]) {
    const events =
      v10Interrupted("D1");

    events.splice(
      1,

      0,

      roundMessage(
        "real-message",

        text
      )
    );

    assert.equal(
      classifyClaudeFailure(
        events,

        1,

        B
      ),

      null
    );

    assert.throws(
      () => decodeEvents(
        "claude",

        1,

        lines(events)
      ),

      ClaudeResultError
    );
  }
});

test("v10 P3 P4 D3 D4 continuation failures never cause outer recovery", async () => {
  for (const [name, closed] of [
    ["P3", false],
    ["P4", true],
    ["D3", false],
    ["D4", true],
  ] as const) {
    const events =
      continuedTransportStream();

    if (!closed) {
      // 未闭合 text_delta 不一定形成 assistant text 块。
      // 保留已观测的真实首轮思考及合成续写边界。
      events.splice(2, 1);
    }

    const retryEvents =
      events.filter(e =>
        e.type === "system" &&
        e.subtype === "api_retry"
      );

    for (const [i, e] of retryEvents.entries()) {
      e.error_status =
        i === 0 ? 502 : 503;

      e.error = "server_error";
    }

    const synthetic = events.at(-2)!;

    synthetic.error = "server_error";

    synthetic.api_error = "server_error";

    const terminal = events.at(-1)!;

    terminal.api_error = "server_error";

    terminal.api_error_status = 503;

    assert.equal(
      classifyClaudeFailure(
        events,

        1,

        B
      ),

      null,

      name
    );

    let attempts = 0;

    const result =
      await boundedTransport(
        async () => {
          attempts++;

          return decodeEvents(
            "claude",

            1,

            lines(events)
          );
        },

        () => false,

        async () =>
          assert.fail(
            "CONTINUATION_RESAMPLED"
          ),

        "claude"
      );

    assert.equal(
      attempts,

      1,

      name
    );

    assert.equal(
      result.retries.length,

      0,

      name
    );

    const x = result.value;

    assert(x.cli);

    assert.equal(
      x.cli.cliTurns,

      2,

      name
    );

    assert.equal(
      x.cli.terminal,

      "continuation_transport",

      name
    );

    assert.equal(
      x.finish,

      "max_tokens",

      name
    );

    assert.equal(
      x.rawText,

      closed ? '{"d":' : "",

      name
    );

    assert.equal(
      x.telemetry.zeroTextTruncations,

      closed ? 0 : 1,

      name
    );
  }
});

test("v10 two production-shaped recoveries close discarded accounting", () => {
  const totals =
    emptyTransport();

  for (const row of V9_FAILURES) {
    const d = row.diagnostic;

    const events = v10Interrupted(
      "D1",

      {
        heartbeats:
          d.thinkingEvents,

        modelOutput:
          d.outputAccounting.modelUsageOutputTokens,

        cacheWrite:
          d.usage.cacheWrite,
      }
    );

    const e =
      classifyClaudeFailure(
        events,

        1,

        B
      );

    assert(e instanceof ClaudeStreamLostError);

    const record: RetryEvidence = {
      ...e.proof,

      delayMs: 30000,

      attemptMs:
        row.timing.elapsedMs,
    };

    mergeTransport(
      totals,

      "claude",

      [record]
    );
  }

  assertTransportTotals(totals);

  assert.equal(totals.retries, 2);

  assert.equal(totals.claudeRetries, 2);

  assert.equal(totals.streamLostRetries, 2);

  assert.equal(
    totals.streamAffectedRequests,

    2
  );

  assert.equal(
    totals.interruptedStartRetries,

    2
  );

  assert.equal(
    totals.remaining8TwoNoticeRetries,

    2
  );

  assert.equal(
    totals.retryApiEvents,

    20
  );

  assert.equal(
    totals.discardedThinkingEvents,

    4668
  );

  assert.equal(
    totals.discardedInputTokens,

    8
  );

  assert.equal(
    totals.discardedCacheWriteTokens,

    80306
  );

  assert.equal(
    totals.discardedOutputTokens,

    4
  );

  assert.equal(
    totals.discardedReasoningTokens,

    0
  );

  assert.equal(
    totals.discardedStartLikeTokens,

    4
  );

  assert.equal(
    totals.discardedModelOutputTokens,

    252072
  );

  assert.equal(
    totals.discardedModelDeltaTokens,

    252068
  );

  assert.equal(
    totals.discardedModelReportedAttempts,

    2
  );

  assert.equal(
    totals.discardedModelUnreportedAttempts,

    0
  );

  assert.equal(
    totals.discardedAttemptMs,

    2206506
  );

  assert.equal(
    totals.backoffMs,

    60000
  );
});

test("v10 altered segmented recovery evidence fails replay", () => {
  const original = v10Proof("D1");

  const row: RetryEvidence = {
    ...original,

    delayMs: 30000,

    attemptMs: 887742,
  };

  validateRetries(
    [row],

    "claude"
  );

  for (const patch of [
    { profile: "strict_thinking" },

    { profile: "remaining_9_no_prefix" },

    { cliTurns: 2 },

    { userFrames: 1 },

    { realTextBlocks: 1 },

    { syntheticMessages: 0 },

    { retriesAfterProgress: 7 },

    { discardedInputTokens: 6 },

    { discardedOutputTokens: 3 },

    { discardedReasoningTokens: 1 },

    { discardedThinkingEvents: 0 },

    { discardedThinkingBlocks: 1 },

    { discardedModelOutputTokens: 1 },

    { discardedModelOutputTokens: null },

    { discardedModelDeltaTokens: 0 },

    { terminalApiError: "authentication_error" },

    { syntheticApiError: "permission_denied" },

    { unregistered: "field" },
  ]) {
    assert.throws(() =>
      validateRetries(
        [
          {
            ...row,
            ...patch,
          } as RetryEvidence,
        ],

        "claude"
      )
    );
  }

  const changed =
    structuredClone(original);

  changed.retryTrace[3]!.maxRetries = 10;

  assert.throws(() =>
    assertRetryProof(
      changed,

      "claude"
    )
  );

  assert.throws(() =>
    validateRetries(
      [row],

      "codex"
    )
  );
});

test("v10 transport totals reject inconsistent new accounting fields", () => {
  const totals =
    emptyTransport();

  for (const variant of [
    "D1",
    "P1",
    "D2",
    "E2a",
  ] as const) {
    const proof =
      v10Proof(variant);

    mergeTransport(
      totals,

      "claude",

      [{
        ...proof,

        delayMs: 30000,

        attemptMs: 1,
      }]
    );
  }

  assert.equal(
    totals.discardedStartLikeTokens,

    16
  );

  assert.equal(
    totals.interruptedStartRetries,

    4
  );

  assert.equal(
    totals.discardedModelReportedAttempts,

    4
  );

  assertTransportTotals(totals);

  for (const patch of [
    { interruptedStartRetries: 3 },

    { discardedStartLikeTokens: 15 },

    { discardedModelReportedAttempts: 3 },

    { discardedModelUnreportedAttempts: 1 },

    { discardedModelDeltaTokens: 0 },

    { discardedModelOutputTokens: 0 },

    { remaining9Retries: 2 },

    { elevenStreamRetries: 2 },

    { discardedUnpairedOutputTokens: 1 },

    { strictThinkingRetries: 1 },

    { discardedAttemptMs: -1 },
  ]) {
    assert.throws(() =>
      assertTransportTotals({
        ...totals,
        ...patch,
      })
    );
  }
});

test("v10 segmented transport recovery preserves first returned answer", async () => {
  const delays: number[] = [];

  let attempts = 0;

  const result =
    await boundedTransport(
      async () => {
        attempts++;

        if (attempts === 1) {
          return decodeEvents(
            "claude",

            1,

            lines(
              v10Interrupted("D1")
            )
          );
        }

        if (attempts === 2) {
          return decodeEvents(
            "claude",

            1,

            lines(
              v10Interrupted("P1")
            )
          );
        }

        return decodeEvents(
          "claude",

          0,

          lines([
            claInit,

            {
              ...claAssistant,

              message: {
                model: B,

                content: [{
                  type: "text",

                  text: "invalid JSON",
                }],
              },
            },

            {
              ...claResult,

              result: "invalid JSON",
            },
          ])
        );
      },

      () => false,

      async ms => {
        delays.push(ms);
      },

      "claude"
    );

  assert.equal(attempts, 3);

  assert.equal(
    result.value.rawText,

    "invalid JSON"
  );

  assert.deepEqual(
    delays,

    [30000, 90000]
  );

  assert.equal(
    result.retries.length,

    2
  );

  const totals =
    emptyTransport();

  mergeTransport(
    totals,

    "claude",

    result.retries
  );

  assert.equal(
    totals.streamAffectedRequests,

    1
  );

  assert.equal(
    totals.interruptedStartRetries,

    2
  );

  const q: LlmRequest = {
    ...request("claude"),

    purpose:
      "vb3d-S07-E-blind",
  };

  const audit = makeExecutionAudit(
    q,

    result.value,

    mockTiming("claude").timing,

    result.retries
  );

  const restored = JSON.parse(
    JSON.stringify(audit)
  ) as Audit;

  verifyExecution(
    q,

    result.value.rawText,

    restored
  );

  assert.equal(
    candidateForPlay(
      q,

      result.value.rawText,

      restored,

      new TruncationLedger()
    ),

    "invalid JSON"
  );
});

test("v10 verifies 553 historical v9 files and both failed requests", () => {
  const previous = readFileSync(
    new URL(
      "../../fixtures/ablation-3d/v10/v8-abort.json",

      import.meta.url
    )
  );

  assert.equal(
    digest(previous),

    "a883a74282960afee65e60ec4ac44b827eb0f4afae48808b6c5212f2a2f104b1"
  );

  const bytes = readFileSync(
    new URL(
      "../../fixtures/ablation-3d/v10/v9-abort.json",

      import.meta.url
    )
  );

  const incident = JSON.parse(
    bytes.toString("utf8")
  );

  assert.equal(
    incident.runId,

    V9.runId
  );

  assert.equal(
    incident.registry,

    V9.registry
  );

  assert.equal(
    incident.protocol,

    V9.protocol
  );

  assert.equal(
    incident.scored,

    false
  );

  assert.equal(
    incident.reusedByV10,

    false
  );

  assert.equal(
    incident.persistedCodexRecords,

    264
  );

  assert.equal(
    incident.persistedClaudeRecords,

    12
  );

  assert.equal(
    incident.observedFailure.requestHash,

    V9_FAILED_REQUEST
  );

  assert.equal(
    incident.concurrentFailure.requestHash,

    V9_CONCURRENT_FAILED_REQUEST
  );

  assert.equal(
    incident.observedFailure
      .persistedCallsAtFailure,

    276
  );

  assert.equal(
    incident.persistedClaudeOutput
      .deltaTokens,

    627894
  );

  assert.equal(
    incident.persistedClaudeOutput
      .maxDeltaTokens,

    212267
  );

  assert.equal(
    incident.persistedClaudeTurns
      .discardedVisibleBytes,

    337
  );

  assert.deepEqual(
    incident.persistedTransport,

    emptyV9Transport()
  );

  const files: Record<string, string> =
    incident.files;

  assert.equal(
    Object.keys(files).length,

    553
  );

  verifyNinthInventory(files);

  for (const row of V9_CLAUDE_AUDITS) {
    assert(
      Object.hasOwn(
        files,

        `audit/${row.hash}.json`
      )
    );
  }

  for (const failure of V9_FAILURES) {
    assert(
      !Object.hasOwn(
        files,

        `audit/${failure.requestHash}.json`
      )
    );

    const forged = {
      ...files,
    };

    const path = Object.keys(files).find(
      k => k.startsWith("records/")
    )!;

    const original =
      path.split("/").at(-1)!
        .replace(/\.json$/, "");

    forged[
      path.replace(
        original,

        failure.requestHash
      )
    ] = files[path]!;

    forged[
      `audit/${failure.requestHash}.json`
    ] = files[`audit/${original}.json`]!;

    delete forged[path];

    delete forged[`audit/${original}.json`];

    assert.throws(
      () => verifyNinthInventory(forged),

      /V9_FAILED_REQUEST_PRESENT/
    );
  }
});

test("v10 reconstructs all twelve v9 Claude records and both failures", async () => {
  const z = process.env.VB3D_REGISTRY_SHA256
    ? load()
    : generate(
        process.env.VB3D_DEV_KEY!,

        process.env.VB3D_DEV_RECEIPT!
      );

  const rows: {
    caseId: string;

    sampleId: number;

    hash: string;

    promptBytes?: number;

    hard?: boolean;
  }[] = [
    ...V9_CLAUDE_AUDITS,

    ...V9_FAILURES.map(row => ({
      caseId: row.caseId,

      sampleId: row.sampleId,

      hash: row.requestHash,

      promptBytes: row.promptBytes,

      hard: row.hard,
    })),
  ];

  assert.equal(
    rows.length,

    14
  );

  assert.equal(
    new Set(
      rows.map(row => row.hash)
    ).size,

    14
  );

  for (const row of rows) {
    const c = z.cases.find(
      c => c.id === row.caseId
    );

    assert(c);

    const received: LlmRequest[] = [];

    await play(
      c.id,

      c.x,

      "E",

      row.sampleId,

      async q => {
        received.push(q);

        return JSON.stringify(
          answer("HOLD")
        );
      }
    );

    assert.equal(
      received.length,

      2
    );

    const first = received[0]!;

    const blind = received[1]!;

    assert.equal(
      first.providerId,

      "codex"
    );

    assert.equal(
      blind.providerId,

      "claude"
    );

    assert.equal(
      blind.model,

      B
    );

    assert.equal(
      blind.purpose,

      `vb3d-${row.caseId}-E-blind`
    );

    assert.equal(
      blind.sampleId,

      row.sampleId
    );

    assert.deepEqual(
      blind.params,

      { reasoningEffort: "max" }
    );

    assert.equal(
      first.prompt,

      blind.prompt
    );

    assert.equal(
      computeRequestHash(blind),

      row.hash
    );

    if (row.promptBytes !== undefined) {
      assert.equal(
        Buffer.byteLength(
          blind.prompt,

          "utf8"
        ),

        row.promptBytes
      );

      assert.equal(
        c.hard,

        row.hard
      );
    }
  }
});

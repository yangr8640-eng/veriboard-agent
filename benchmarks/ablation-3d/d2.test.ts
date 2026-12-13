import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import {
  decodeEvents,
  A,
  B,
  clean,
  EFFORT,
  TIMEOUT_MS,
  digest,
  invocation,
  verifyExecution,
  strictProvider,
  type Audit,
} from "./provider.ts";
import { pool, TruncationLedger } from "./run.ts";
import { inventory } from "../../packages/eco-engine/src/measurement-3d.ts";
import {
  computeRequestHash,
  type LlmRequest,
} from "../../packages/llm-gateway/src/index.ts";
import {
  generate,
  load,
  V1,
  V2,
  V3,
  assertArmsDelta,
  preserveExperiment,
} from "./registry.ts";
import { play, answer, type Result } from "./arms.ts";
import {
  TRANSPORT_POLICY,
  isCodexReconnect,
  BeforeGenerationError,
  boundedTransport,
  dispatch,
  publicErrorCode,
  validateRetries,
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
        thinking: "synthetic",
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

  assert(!JSON.stringify(r).includes("synthetic"));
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
  assert.equal(TIMEOUT_MS, 1_800_000);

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
        TIMEOUT_MS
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
    timeoutMs: TIMEOUT_MS,
    exitCode: 0,
    toolEvents: 0,
    usage: {
      input: 2,
      output: 33633,
      cacheRead: 0,
      cacheWrite: 2490,
      reasoning: 33608,
    },
    telemetry: {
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
    /CLAUDE_RESULT_TURNS_2/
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

test("v3 retries only before-generation transient failures", async () => {
  let attempts = 0;
  const delays: number[] = [];

  const result = await boundedTransport(
    async () => {
      attempts++;

      if (attempts < 3) {
        throw new BeforeGenerationError(
          "CLAUDE_PREGEN_529",
          2
        );
      }

      return "not JSON";
    },
    () => false,
    async ms => { delays.push(ms); }
  );

  assert.equal(attempts, 3);
  assert.equal(result.value, "not JSON");
  assert.deepEqual(delays, [5000, 15000]);
  assert.equal(result.retries.length, 2);

  validateRetries(result.retries, "claude");

  assert.throws(() =>
    validateRetries(result.retries, "codex")
  );
});

test("v3 ambiguous failures never trigger outer resampling", async () => {
  for (const code of [
    "CLI_TIMEOUT",
    "CLI_NONZERO_EXIT",
    "CLI_STDIN",
    "CLI_OUTPUT_LIMIT",
    "CLAUDE_RESULT_IS_ERROR",
    "CLAUDE_RESULT_TURNS_2",
    "CLAUDE_SESSION",
    "MODEL_POLICY",
    "INVALID_JSONL",
    "CLAUDE_PREGEN_529",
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

test("v3 retry limit has exactly three outer attempts", async () => {
  let attempts = 0;

  await assert.rejects(
    boundedTransport(
      async () => {
        attempts++;
        throw new BeforeGenerationError(
          "SPAWN_RESOURCE_UNAVAILABLE"
        );
      },
      () => false,
      async () => {}
    ),
    /TRANSPORT_RETRY_EXHAUSTED/
  );

  assert.equal(attempts, 3);
});

test("v3 rejects retry when genuine assistant output was observed", () => {
  const failure = {
    ...claResult,
    is_error: true,
    api_error_status: 529,
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
    modelUsage: {},
  };

  const synthetic = {
    type: "assistant",
    session_id: "s",
    is_api_error_message: true,
    message: {
      model: "<synthetic>",
      content: [{ type: "text", text: "error" }],
    },
  };

  assert.throws(
    () => decodeEvents(
      "claude",
      1,
      lines([claInit, synthetic, failure])
    ),
    BeforeGenerationError
  );

  assert.throws(
    () => decodeEvents(
      "claude",
      1,
      lines([claInit, claAssistant, failure])
    ),
    /CLAUDE_RESULT_IS_ERROR/
  );

  assert.throws(
    () => decodeEvents(
      "claude",
      1,
      lines([
        claInit,
        {
          type: "system",
          subtype: "thinking_tokens",
          estimated_tokens: 100,
          estimated_tokens_delta: 100,
          session_id: "s",
        },
        synthetic,
        failure,
      ])
    ),
    /CLAUDE_RESULT_IS_ERROR/
  );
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

  assert.equal(TRANSPORT_POLICY.version, 4);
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
    thinking: 0,
    rateLimit: 0,
    apiRetry: 1,
    otherSystem: 0,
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
  reject({ type: "error", message: "Authentication failed" });
  reject({ type: "error", message: "Reconnecting...BAD" });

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
    timeoutMs: TIMEOUT_MS,
    exitCode: 0,
    toolEvents: 0,

    usage: {
      input: 100,
      output: 20,
      reasoning: 10,
      cacheRead: 5,
      cacheWrite: 0,
    },

    telemetry: {
      thinking: 0,
      rateLimit: 0,
      apiRetry: 3,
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

test("v4 three-parent inheritance and immutable scoring", () => {
  const z = process.env.VB3D_REGISTRY_SHA256
    ? load()
    : generate(
        process.env.VB3D_DEV_KEY!,
        process.env.VB3D_DEV_RECEIPT!
      );

  assert.equal(
    new Set([V1.registry, V2.registry, V3.registry]).size,
    3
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

  const hardDrift = structuredClone(z);

  hardDrift.cases[0]!.hard = !hardDrift.cases[0]!.hard;

  assert.throws(() =>
    preserveExperiment(hardDrift), /EXPERIMENT_CONTENT_CHANGED/
  );

  const missingIncident = structuredClone(z);

  delete missingIncident.code[
    "../../fixtures/ablation-3d/v4/v3-abort.json"
  ];

  assert.throws(() =>
    preserveExperiment(missingIncident), /V4_CODE_SCOPE_DRIFT/
  );
});

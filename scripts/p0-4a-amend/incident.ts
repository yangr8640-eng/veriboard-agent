import assert from "node:assert/strict";

import {
  createReadStream,
} from "node:fs";

import {
  createInterface,
} from "node:readline";

import {
  join,
} from "node:path";

import {
  readBytes,
} from "../p0-4b/formal-base.ts";

import {
  checkedDirectory,
  checkedRegular,
} from "../../apps/project-workspace/src/tree.ts";

import {
  strictJson,
} from "../p0-4a/provider.ts";

import {
  publicText,
  type Plan,
} from "../p0-4a/core.ts";

import {
  P,
  RULES,

  sha,
  digest,
  encoded,
  exact,
  count,
  checkHash,

  grokJob,
  validateFailure,

  type Failure,
} from "./protocol.ts";

type Data = Record<string, any>;

export type NetworkKind =
  | "STREAM_DECODE"
  | "TLS_HANDSHAKE_EOF"
  | "CONNECTION_RESET_10054";

export interface RawWitness {
  usage: Buffer;
  signals: Buffer;
  history: Buffer;
  updates: Buffer;
  prompt: Buffer;

  unified: string[];
}

export interface Locations {
  sessionDirectory: string;

  promptFile: string;

  unifiedFile: string;
}

export interface Incident {
  version: "p04a-incident-v1.1";

  failure: Failure;

  slotId: string;

  cliVersion: "1.0.112";

  launcherSha256: string;

  witness: {
    usage: string;
    signals: string;
    history: string;
    updates: string;
    unified: string;
  };

  historyRecords: 4;

  updateRecords: number;
  unifiedRecords: number;

  thoughtChunks: number;

  toolPreparation: {
    eventCount: 1;

    reportedToolCount: 24;

    mcpWaitMs: number;

    totalPrepMs: number;
  };

  retryKinds: NetworkKind[];

  deadlineSeconds: 300;

  stopReason: "error";
  errorKind: "retry_deadline";

  isRateLimited: false;

  elapsedMs: number;

  observed: {
    turnCount: 1;
    userMessages: 1;

    assistantMessages: 0;
    answerChunks: 0;
    toolCalls: 0;
    toolFailures: 0;

    reportedModelCalls: 0;
    reportedTotalTokens: 0;

    inferenceStarted: true;

    providerBilledTokens: null;

    remoteGenerationExcluded: false;
  };
}

export const DEADLINE =
  "The model did not answer within 300s, " +
  "the headless retry deadline.";

const HOOK_ANNOTATION_KIND = "load_errors";

const HOOK_ANNOTATION_MESSAGE =
  "Hooks loaded with 1 error. See /hooks or grok inspect.";

const HOOK_NAMES = Object.freeze({
  session_start:
    "global/settings:session_start[0].hooks[0]",

  user_prompt_submit:
    "global/settings:user_prompt_submit[0].hooks[0]",

  stop_failure:
    "global/settings:stop_failure[0].hooks[0]",

  session_end:
    "global/settings:session_end[0].hooks[0]",

  stop:
    "global/settings:stop[0].hooks[0]",
} as const);

const HOOK_ORDER = [
  "session_start",
  "user_prompt_submit",
  "stop_failure",
  "session_end",
  "stop",
] as const;

function object(v: unknown): Data {
  assert(
    v !== null &&
    typeof v === "object" &&
    !Array.isArray(v),

    "AMEND_WITNESS_OBJECT"
  );

  return v as Data;
}

function text(bytes: Buffer): string {
  return new TextDecoder(
    "utf-8",

    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(bytes);
}

function parse(bytes: Buffer): Data {
  return object(strictJson(text(bytes)));
}

function lines(bytes: Buffer): Data[] {
  const source = text(bytes);

  assert(
    source.length > 0,

    "AMEND_EMPTY_WITNESS"
  );

  const rows = source.split(/\r?\n/);

  if (rows.at(-1) === "") rows.pop();

  assert(
    rows.length >= 1 &&
    rows.length <= 10000 &&
    rows.every(row => row.trim().length > 0),

    "AMEND_WITNESS_LINES"
  );

  return rows.map(row =>
    object(strictJson(row))
  );
}

function nonempty(v: unknown): string {
  assert(
    typeof v === "string" &&
    v.trim().length > 0,

    "AMEND_WITNESS_STRING"
  );

  return v;
}

function model(v: unknown): void {
  assert(
    v === RULES.model ||
    v === RULES.reportedModel,

    "AMEND_WITNESS_MODEL"
  );
}

function sessionId(raw: RawWitness): string {
  const usage = parse(raw.usage);

  const session = nonempty(usage.sessionId);

  assert.match(
    session,

    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
  );

  return session;
}

export function networkKind(
  reason: unknown
): NetworkKind {
  const value = nonempty(reason);

  assert(
    value.length <= 2048 &&
    !/unauthorized|forbidden|insufficient.?quota|rate.?limit|billing|authentication|invalid.?key|permission.?denied|max.?tokens|output.?limit|(?:^|\D)(?:401|403|429)(?:\D|$)/i
      .test(value),

    "AMEND_NETWORK_POLICY_ERROR"
  );

  if (
    value ===
      "reqwest error stream: Transport error: error decoding response body"
  ) {
    return "STREAM_DECODE";
  }

  const target =
    "https://cli-chat-proxy.grok.com/v1/responses";

  assert(
    value.includes(target),

    "AMEND_NETWORK_TARGET"
  );

  assert(
    value.includes("error sending request") &&
    value.includes("client error (Connect)"),

    "AMEND_NETWORK_CONNECT_TYPE"
  );

  if (/tls handshake eof/i.test(value)) {
    return "TLS_HANDSHAKE_EOF";
  }

  if (/\bos error 10054\b/i.test(value)) {
    return "CONNECTION_RESET_10054";
  }

  throw Error("AMEND_NETWORK_UNRECOGNIZED");
}

function unifiedSession(
  row: Data,
  session: string
): boolean {
  const ctx = row.ctx == null
    ? {}
    : object(row.ctx);

  const candidates = [
    row.sid,
    ctx.session_id,
    ctx.sessionId,
  ].filter(v => v !== undefined);

  if (!candidates.includes(session)) {
    return false;
  }

  assert(
    candidates.every(v => v === session),

    "AMEND_UNIFIED_SESSION_CONFLICT"
  );

  return true;
}

export async function readWitness(
  locations: Locations,

  failure: Failure
): Promise<RawWitness> {
  const dir = checkedDirectory(
    locations.sessionDirectory
  );

  const read = (name: string) =>
    readBytes(join(dir, name));

  const raw: RawWitness = {
    usage: read("usage.json"),

    signals: read("signals.json"),

    history: read("chat_history.jsonl"),

    updates: read("updates.jsonl"),

    prompt: readBytes(locations.promptFile),

    unified: [],
  };

  const session = sessionId(raw);

  assert.equal(
    sha(session),

    failure.sessionSha256,

    "AMEND_WITNESS_SESSION"
  );

  const file = checkedRegular(
    locations.unifiedFile
  );

  const stream = createReadStream(file, {
    encoding: "utf8",
  });

  const reader = createInterface({
    input: stream,

    crlfDelay: Infinity,
  });

  let retainedBytes = 0;

  try {
    for await (const line of reader) {
      if (!line.includes(session)) continue;

      const row = object(strictJson(line));

      assert(
        unifiedSession(row, session),

        "AMEND_UNIFIED_UNBOUND_MATCH"
      );

      retainedBytes += Buffer.byteLength(line);

      assert(
        retainedBytes <= 16 * 1024 * 1024 &&
        raw.unified.length < 10000,

        "AMEND_UNIFIED_RESOURCE_LIMIT"
      );

      raw.unified.push(line);
    }
  } finally {
    reader.close();

    stream.destroy();
  }

  for (const [name, bytes] of [
    ["usage.json", raw.usage],
    ["signals.json", raw.signals],
    ["chat_history.jsonl", raw.history],
    ["updates.jsonl", raw.updates],
  ] as const) {
    assert(
      read(name).equals(bytes),

      "AMEND_WITNESS_CHANGED"
    );
  }

  assert(
    readBytes(locations.promptFile)
      .equals(raw.prompt),

    "AMEND_PROMPT_CHANGED"
  );

  return raw;
}

function inspectUsage(u: Data): void {
  assert(
    Array.isArray(u.turns) &&
    u.turns.length === 1,

    "AMEND_USAGE_TURNS"
  );

  const fields = [
    "inputTokens",
    "outputTokens",
    "cachedReadTokens",
    "cacheCreationTokens",
    "reasoningTokens",
    "totalTokens",
    "modelCalls",
  ] as const;

  for (const item of [
    object(u.session),
    object(u.turns[0]),
  ]) {
    assert.equal(item.turnCount, 1);

    for (const field of fields) {
      assert.equal(
        item[field],

        0,

        "AMEND_NONZERO_USAGE"
      );
    }

    if (item.primaryModelId !== undefined) {
      model(item.primaryModelId);
    }

    if (item.modelUsage !== undefined) {
      assert.equal(
        Object.keys(object(item.modelUsage)).length,

        0,

        "AMEND_UNEXPECTED_MODEL_USAGE"
      );
    }
  }
}

export function inspectSignals(s: Data): void {
  assert.equal(
    s.turnCount,
    1,

    "AMEND_SIGNAL_TURN_COUNT"
  );

  assert.equal(
    s.userMessageCount,
    1,

    "AMEND_SIGNAL_USER_COUNT"
  );

  for (const field of [
    "assistantMessageCount",
    "totalChunkCount",
    "toolCallCount",
    "toolFailureCount",
  ] as const) {
    assert(
      Object.hasOwn(s, field),

      "AMEND_SIGNAL_COUNTER_MISSING"
    );

    assert.equal(
      s[field],

      0,

      "AMEND_VISIBLE_ACTIVITY"
    );
  }

  assert.deepEqual(
    s.toolsUsed,

    [],

    "AMEND_TOOLS_USED"
  );

  assert(
    Array.isArray(s.modelsUsed) &&
    s.modelsUsed.length === 1,

    "AMEND_SIGNAL_MODELS"
  );

  model(s.modelsUsed[0]);

  model(s.primaryModelId);

  for (const field of [
    "regenerationCount",
    "editAndRetryCount",
    "cancellationCount",
  ] as const) {
    if (Object.hasOwn(s, field)) {
      assert.equal(
        s[field],

        0,

        "AMEND_SIGNAL_CONFLICT"
      );
    }
  }
}

function inspectHistory(
  history: Data[],

  prompt: string
): void {
  assert.equal(
    history.length,

    4,

    "AMEND_HISTORY_SIZE"
  );

  assert.deepEqual(
    history.map(row => row.type),

    ["system", "user", "user", "user"],

    "AMEND_HISTORY_ROLE"
  );

  exact(history[0], ["type", "content"]);

  nonempty(history[0]!.content);

  exact(history[1], ["type", "content"]);

  exact(history[2], [
    "type",
    "content",
    "synthetic_reason",
  ]);

  assert.equal(
    history[2]!.synthetic_reason,

    "system_reminder"
  );

  exact(history[3], [
    "type",
    "content",
    "prompt_index",
  ]);

  assert.equal(history[3]!.prompt_index, 0);

  for (const item of history.slice(1)) {
    assert(
      Array.isArray(item.content) &&
      item.content.length === 1,

      "AMEND_HISTORY_CONTENT"
    );

    const c = object(item.content[0]);

    exact(c, ["type", "text"]);

    assert.equal(c.type, "text");

    assert.equal(typeof c.text, "string");
  }

  assert.equal(
    history[3]!.content[0].text,

    prompt,

    "AMEND_HISTORY_PROMPT"
  );
}

interface RetryItem {
  attempt: number;

  kind: NetworkKind;

  at: number;
}

export function inspectUpdateShape(
  value: unknown
): void {
  const update = object(value);

  const kind = nonempty(
    update.sessionUpdate
  );

  assert(
    kind !== "agent_message_chunk",

    "AMEND_VISIBLE_ANSWER"
  );

  assert(
    kind !== "tool_call" &&
    kind !== "tool_result" &&
    kind !== "tool_call_update",

    "AMEND_UPDATE_TOOL_ACTIVITY"
  );

  if (kind !== "turn_completed") {
    assert(
      !Object.hasOwn(update, "agent_result"),

      "AMEND_NONTERMINAL_AGENT_RESULT"
    );
  }

  for (const key of [
    "answer",
    "result",
    "output",
    "output_text",
    "assistant",
    "assistant_message",
    "tool_call",
    "toolCall",
    "tool_calls",
    "toolCalls",
    "tool_result",
    "toolResult",
    "tool_results",
    "toolResults",
  ] as const) {
    assert(
      !Object.hasOwn(update, key),

      "AMEND_UNEXPECTED_ANSWER_OR_TOOL_FIELD"
    );
  }

  switch (kind) {
    case "hook_annotation": {
      exact(update, [
        "sessionUpdate",
        "message",
        "kind",
      ]);

      assert.equal(
        update.kind,
        HOOK_ANNOTATION_KIND,
        "AMEND_HOOK_ANNOTATION_KIND"
      );

      assert.equal(
        update.message,
        HOOK_ANNOTATION_MESSAGE,
        "AMEND_HOOK_ANNOTATION_MESSAGE"
      );

      break;
    }

    case "hook_execution": {
      const eventName = nonempty(
        update.event_name
      );

      assert(
        Object.hasOwn(HOOK_NAMES, eventName),
        "AMEND_HOOK_EVENT_NAME"
      );

      const requiresPromptId =
        eventName === "user_prompt_submit" ||
        eventName === "stop_failure";

      const fields = [
        "sessionUpdate",
        "event_name",
        "runs",
      ];

      if (requiresPromptId) {
        fields.push("prompt_id");
        nonempty(update.prompt_id);
      } else {
        assert(
          !Object.hasOwn(update, "prompt_id"),
          "AMEND_HOOK_PROMPT_ID"
        );
      }

      exact(update, fields);

      assert(
        Array.isArray(update.runs) &&
        update.runs.length === 1,
        "AMEND_HOOK_RUN_COUNT"
      );

      const run = object(update.runs[0]);

      exact(run, [
        "name",
        "status",
      ]);

      assert.equal(
        run.name,
        HOOK_NAMES[
          eventName as keyof typeof HOOK_NAMES
        ],
        "AMEND_HOOK_RUN_NAME"
      );

      const status = object(run.status);

      exact(status, [
        "status",
        "elapsed_ms",
      ]);

      assert.equal(
        status.status,
        "success",
        "AMEND_HOOK_RUN_STATUS"
      );

      count(status.elapsed_ms);

      break;
    }

    case "user_message_chunk": {
      const fields = [
        "sessionUpdate",
        "content",
      ];

      if (Object.hasOwn(update, "_meta")) {
        fields.push("_meta");

        const meta = object(update._meta);

        exact(meta, [
          "modelId",
          "promptIndex",
        ]);

        model(meta.modelId);

        assert.equal(
          meta.promptIndex,

          0,

          "AMEND_USER_PROMPT_INDEX"
        );
      }

      if (Object.hasOwn(update, "prompt_id")) {
        fields.push("prompt_id");

        nonempty(update.prompt_id);
      }

      exact(update, fields);

      const content = object(
        update.content
      );

      exact(content, [
        "type",
        "text",
      ]);

      assert.equal(content.type, "text");

      assert.equal(
        typeof content.text,

        "string"
      );

      break;
    }

    case "agent_thought_chunk": {
      exact(update, [
        "sessionUpdate",
        "content",
      ]);

      const content = object(
        update.content
      );

      exact(content, [
        "type",
        "text",
      ]);

      assert.equal(content.type, "text");

      assert.equal(
        typeof content.text,

        "string"
      );

      // 不复制、不输出、不解释思考正文。
      break;
    }

    case "retry_state": {
      if (update.type === "retrying") {
        exact(update, [
          "sessionUpdate",
          "type",
          "attempt",
          "max_retries",
          "reason",
          "error_type",
        ]);
      } else {
        assert.equal(
          update.type,

          "exhausted",

          "AMEND_RETRY_STATE_TYPE"
        );

        exact(update, [
          "sessionUpdate",
          "type",
          "attempts",
          "reason",
          "is_rate_limited",
        ]);
      }

      break;
    }

    case "turn_completed": {
      exact(update, [
        "sessionUpdate",
        "prompt_id",
        "stop_reason",
        "agent_result",
        "error",
        "elapsed_ms",
      ]);

      assert.equal(
        update.stop_reason,

        "error",

        "AMEND_TERMINAL_STOP_REASON"
      );

      assert.equal(
        update.agent_result,

        DEADLINE,

        "AMEND_TERMINAL_AGENT_RESULT"
      );

      const error = object(update.error);

      exact(error, [
        "code",
        "message",
        "data",
      ]);

      const data = object(error.data);

      exact(data, [
        "message",
        "error_kind",
      ]);

      break;
    }

    default:
      throw Error("AMEND_UNKNOWN_UPDATE");
  }
}

function inspectUpdates(
  source: Data[],

  failure: Failure,

  session: string,

  prompt: string
) {
  const retries: RetryItem[] = [];

  const eventIds = new Set<string>();

  let hookAnnotation = 0;
  const hookExecutions: string[] = [];

  let user = 0;
  let thought = 0;

  let exhausted = 0;
  let terminal = 0;

  let elapsed = -1;

  let promptId: string | undefined;

  const bindPrompt = (value: unknown) => {
    const id = nonempty(value);

    if (promptId === undefined) {
      promptId = id;
    }

    assert.equal(
      id,

      promptId,

      "AMEND_UPDATE_PROMPT_ID"
    );
  };

  for (const row of source) {
    exact(row, [
      "timestamp",
      "timestamp_us",
      "method",
      "params",
    ]);

    assert(
      row.method === "session/update" ||
      row.method === "_x.ai/session/update",

      "AMEND_UPDATE_METHOD"
    );

    const at = Math.floor(
      count(row.timestamp_us) / 1000
    );

    assert(
      at >= failure.dispatchedAt &&
      at <= failure.failedAt,

      "AMEND_UPDATE_TIME"
    );

    const params = object(row.params);

    assert.equal(
      params.sessionId,

      session,

      "AMEND_UPDATE_SESSION"
    );

    exact(params, [
      "sessionId",
      "update",
      "_meta",
    ]);

    const update = object(params.update);

    const meta = object(params._meta);

    inspectUpdateShape(update);

    if (
      Object.hasOwn(update, "prompt_id")
    ) {
      bindPrompt(update.prompt_id);
    }

    if (
      update.sessionUpdate ===
        "agent_thought_chunk"
    ) {
      exact(meta, [
        "totalTokens",
        "requestTrimmedTokens",
        "eventId",
        "agentTimestampMs",
        "promptId",
        "streamStartMs",
        "turnStartMs",
        "updateType",
        "chunkId",
      ]);

      count(meta.totalTokens);

      count(meta.requestTrimmedTokens);

      count(meta.streamStartMs);

      count(meta.turnStartMs);

      count(meta.chunkId);
    } else {
      exact(meta, [
        "eventId",
        "agentTimestampMs",
      ]);
    }

    count(meta.agentTimestampMs);

    assert(
      !Object.hasOwn(update, "tool_call") &&
      !Object.hasOwn(update, "toolCall") &&
      !Object.hasOwn(update, "tool_result") &&
      !Object.hasOwn(update, "toolResult"),

      "AMEND_UPDATE_TOOL_ACTIVITY"
    );

    if (
      update.sessionUpdate !==
        "user_message_chunk" &&

      update.sessionUpdate !==
        "agent_thought_chunk"
    ) {
      assert(
        update.content === undefined,

        "AMEND_UNEXPECTED_CONTENT"
      );
    }

    const eventId = nonempty(meta.eventId);

    assert(
      !eventIds.has(eventId),

      "AMEND_DUPLICATE_EVENT"
    );

    eventIds.add(eventId);

    if (meta.promptId !== undefined) {
      bindPrompt(meta.promptId);
    }

    if (
      update.sessionUpdate === "agent_message_chunk" ||
      meta.updateType === "AgentMessageChunk"
    ) {
      throw Error("AMEND_VISIBLE_ANSWER");
    }

    if (
      update.sessionUpdate !== "agent_thought_chunk"
    ) {
      assert(
        meta.updateType !== "AgentThoughtChunk",

        "AMEND_UPDATE_TYPE_CONFLICT"
      );
    }

    switch (update.sessionUpdate) {
      case "hook_annotation": {
        assert.equal(
          hookAnnotation++,
          0,
          "AMEND_HOOK_ANNOTATION_COUNT"
        );

        assert.equal(
          user,
          0,
          "AMEND_HOOK_ANNOTATION_ORDER"
        );

        break;
      }

      case "hook_execution": {
        const eventName = nonempty(
          update.event_name
        );

        const expected =
          HOOK_ORDER[hookExecutions.length];

        assert(
          expected !== undefined,
          "AMEND_HOOK_EXECUTION_COUNT"
        );

        assert.equal(
          eventName,
          expected,
          "AMEND_HOOK_EXECUTION_ORDER"
        );

        hookExecutions.push(eventName);

        break;
      }

      case "user_message_chunk": {
        assert.equal(user++, 0);

        assert.equal(terminal, 0);

        const content = object(update.content);

        assert.equal(content.type, "text");

        assert.equal(
          content.text,

          prompt,

          "AMEND_UPDATE_PROMPT"
        );

        if (update._meta !== undefined) {
          const m = object(update._meta);

          assert.equal(m.promptIndex, 0);

          model(m.modelId);
        }

        break;
      }

      case "agent_thought_chunk": {
        assert.equal(user, 1);
        assert.equal(terminal, 0);

        const content = object(update.content);

        assert.equal(content.type, "text");

        assert.equal(typeof content.text, "string");

        assert.equal(
          meta.updateType,

          "AgentThoughtChunk"
        );

        bindPrompt(meta.promptId);

        // 仅计数，禁止复制思考正文。
        thought++;

        break;
      }

      case "retry_state": {
        assert.equal(user, 1);
        assert.equal(terminal, 0);

        assert.equal(
          update.content,

          undefined
        );

        if (update.type === "retrying") {
          assert.equal(exhausted, 0);

          assert.equal(
            update.attempt,

            retries.length + 1
          );

          assert.equal(
            update.max_retries,

            15
          );

          assert.equal(
            update.error_type,

            "http"
          );

          assert(
            update.attempt <= 15,

            "AMEND_RETRY_COUNT"
          );

          retries.push({
            attempt: update.attempt,

            kind: networkKind(update.reason),

            at,
          });
        } else {
          assert.equal(update.type, "exhausted");

          assert.equal(exhausted++, 0);

          assert.equal(
            update.is_rate_limited,

            false,

            "AMEND_RATE_LIMIT"
          );

          assert.equal(update.reason, DEADLINE);

          assert.equal(update.attempts, 0);
        }

        break;
      }

      case "turn_completed": {
        assert.equal(user, 1);
        assert.equal(exhausted, 1);
        assert.equal(terminal++, 0);

        bindPrompt(update.prompt_id);

        assert.equal(update.stop_reason, "error");

        assert.equal(update.agent_result, DEADLINE);

        const error = object(update.error);

        assert.equal(error.code, -32603);

        assert.equal(error.message, "Internal error");

        const data = object(error.data);

        assert.equal(data.message, DEADLINE);

        assert.equal(
          data.error_kind,

          "retry_deadline"
        );

        elapsed = count(update.elapsed_ms);

        break;
      }

      default:
        throw Error("AMEND_UNKNOWN_UPDATE");
    }
  }

  assert.equal(
    hookAnnotation,
    1,
    "AMEND_HOOK_ANNOTATION_COUNT"
  );

  assert.deepEqual(
    hookExecutions,
    [...HOOK_ORDER],
    "AMEND_HOOK_EXECUTION_SEQUENCE"
  );

  assert.equal(user, 1);
  assert.equal(terminal, 1);
  assert.equal(exhausted, 1);

  assert(
    retries.length >= 1 &&
    retries.length <= 15,

    "AMEND_NETWORK_EVIDENCE"
  );

  assert(promptId);

  assert(
    elapsed > 0 &&
    elapsed <=
      failure.failedAt - failure.dispatchedAt,

    "AMEND_ELAPSED_TIME"
  );

  return {
    retries,
    thought,
    elapsed,
    promptId,
  };
}

const TOOL_PREP_EVENT =
  "shell.turn.tool_prep_done";

const INFERENCE_START_EVENT =
  "shell.turn.inference_start";

export function inspectToolPreparation(
  rows: readonly unknown[],

  session: string
): Incident["toolPreparation"] {
  let preparation:
    | Incident["toolPreparation"]
    | undefined;

  let started = false;

  let preparedAt = -1;

  for (const source of rows) {
    const row = object(source);

    const ctx = row.ctx == null
      ? {}
      : object(row.ctx);

    const message = nonempty(row.msg);

    const hasToolCount =
      Object.hasOwn(ctx, "tool_count");

    if (message === TOOL_PREP_EVENT) {
      assert(
        preparation === undefined,

        "AMEND_TOOL_PREP_DUPLICATE"
      );

      assert(
        !started,

        "AMEND_TOOL_PREP_AFTER_INFERENCE"
      );

      assert(
        row.src === "shell" &&
        row.lvl === "info" &&
        row.ver === RULES.cliVersion &&
        row.sid === session,

        "AMEND_TOOL_PREP_IDENTITY"
      );

      exact(ctx, [
        "tool_count",
        "mcp_wait_ms",
        "total_prep_ms",
        "elapsed_since_turn_start_ms",
      ]);

      assert(
        hasToolCount,

        "AMEND_TOOL_PREP_COUNT_MISSING"
      );

      assert.equal(
        ctx.tool_count,

        24,

        "AMEND_TOOL_PREP_COUNT_DRIFT"
      );

      const mcpWaitMs = count(
        ctx.mcp_wait_ms
      );

      const totalPrepMs = count(
        ctx.total_prep_ms
      );

      count(ctx.elapsed_since_turn_start_ms);

      preparedAt = Date.parse(
        nonempty(row.ts)
      );

      assert(
        Number.isFinite(preparedAt),

        "AMEND_TOOL_PREP_TIMESTAMP"
      );

      preparation = {
        eventCount: 1,

        reportedToolCount: 24,

        mcpWaitMs,

        totalPrepMs,
      };

      continue;
    }

    assert(
      !hasToolCount,

      "AMEND_TOOL_COUNT_OUTSIDE_PREPARATION"
    );

    if (message === INFERENCE_START_EVENT) {
      assert(
        !started,

        "AMEND_INFERENCE_DUPLICATE"
      );

      assert(
        preparation !== undefined,

        "AMEND_TOOL_PREP_REQUIRED"
      );

      const inferenceAt = Date.parse(
        nonempty(row.ts)
      );

      assert(
        Number.isFinite(inferenceAt) &&
        preparedAt <= inferenceAt,

        "AMEND_TOOL_PREP_TIME_ORDER"
      );

      started = true;
    }
  }

  assert(
    preparation !== undefined &&
    started,

    "AMEND_TOOL_PREP_INCOMPLETE"
  );

  return preparation;
}

function inspectUnified(
  source: string[],

  session: string,

  failure: Failure,

  updates: ReturnType<typeof inspectUpdates>
): Incident["toolPreparation"] {
  const rows = source.map(line =>
    object(strictJson(line))
  );

  const preparation =
    inspectToolPreparation(
      rows,

      session
    );

  let started = 0;
  let deadline = 0;
  let done = 0;
  let created = 0;

  let modelObserved = false;

  const retryKinds: NetworkKind[] = [];

  const pids = new Set<number>();

  for (const row of rows) {

    assert(
      unifiedSession(row, session),

      "AMEND_UNIFIED_SESSION"
    );

    assert.equal(row.ver, RULES.cliVersion);

    const at = Date.parse(nonempty(row.ts));

    assert(
      Number.isFinite(at) &&
      at >= failure.dispatchedAt &&
      at <= failure.failedAt,

      "AMEND_UNIFIED_TIME"
    );

    const ctx = row.ctx == null
      ? {}
      : object(row.ctx);

    if (row.src === "shell") {
      pids.add(count(row.pid));
    }

    for (const field of [
      "model",
      "new_model",
    ]) {
      if (ctx[field] !== undefined) {
        model(ctx[field]);
        modelObserved = true;
      }
    }

    const message = nonempty(row.msg);

    const normalizedMessage = message
      .replace(/[^a-z0-9]/gi, "")
      .toLowerCase();

    assert(
      !/(?:toolcall|tooluse|toolresult|toolexecut|toolinvok|functioncall|mcptoolcall|commandexecut)/
        .test(normalizedMessage),

      "AMEND_UNIFIED_TOOL_EXECUTION"
    );

    for (const key of Object.keys(ctx)) {
      const normalizedKey = key
        .replace(/[^a-z0-9]/gi, "")
        .toLowerCase();

      assert(
        ![
          "toolcall",
          "toolcalls",
          "toolcallid",
          "tooluse",
          "tooluseid",
          "toolresult",
          "toolresults",
          "toolname",
          "functioncall",
          "functioncalls",
          "commandexecution",
          "mcptoolcall",
        ].includes(normalizedKey),

        "AMEND_UNIFIED_TOOL_PAYLOAD"
      );
    }

    assert(
      !/(?:unauthorized|invalid.?key|quota.?exceeded|rate.?limited|model.?fallback|model.?mismatch|tool.?called|tool.?executed|agent.?message.?chunk|max.?tokens)/i
        .test(message),

      "AMEND_UNIFIED_CONFLICT"
    );

    switch (message) {
      case "session created": {
        assert.equal(row.src, "shell");

        created++;

        break;
      }

      case "shell.turn.inference_start": {
        assert.equal(row.src, "shell");

        assert.equal(started++, 0);

        assert.equal(ctx.loop_index, 1);

        assert.equal(
          ctx.transient_retry_attempts,

          0
        );

        break;
      }

      case "shell.turn.inference_retry": {
        assert.equal(row.src, "shell");

        assert.equal(started, 1);
        assert.equal(deadline, 0);

        assert.equal(
          ctx.attempt,

          retryKinds.length + 1
        );

        assert.equal(ctx.max_retries, 15);
        assert.equal(ctx.kind, "http");

        nonempty(ctx.sampler_request_id);

        const kind = networkKind(ctx.reason);

        const update =
          updates.retries[retryKinds.length];

        assert(update);

        assert.equal(update.kind, kind);

        assert(
          Math.abs(update.at - at) <= 5000,

          "AMEND_RETRY_TIME_CONFLICT"
        );

        retryKinds.push(kind);

        break;
      }

      case "shell.turn.retry_deadline_reached": {
        assert.equal(row.src, "shell");

        assert.equal(deadline++, 0);

        assert.equal(ctx.deadline_secs, 300);

        break;
      }

      case "shell.handle_prompt.done": {
        assert.equal(row.src, "shell");

        assert.equal(deadline, 1);
        assert.equal(done++, 0);

        assert.equal(ctx.ok, false);

        assert.equal(
          ctx.prompt_id,

          updates.promptId
        );

        break;
      }
    }
  }

  assert.equal(created, 1);
  assert.equal(started, 1);
  assert.equal(deadline, 1);
  assert.equal(done, 1);

  assert.equal(pids.size, 1);

  assert(modelObserved);

  assert.deepEqual(
    retryKinds,

    updates.retries.map(r => r.kind),

    "AMEND_RETRY_CROSSCHECK"
  );

  return preparation;
}

function observation(): Incident["observed"] {
  return {
    turnCount: 1,
    userMessages: 1,

    assistantMessages: 0,
    answerChunks: 0,

    toolCalls: 0,
    toolFailures: 0,

    reportedModelCalls: 0,
    reportedTotalTokens: 0,

    inferenceStarted: true,

    providerBilledTokens: null,

    remoteGenerationExcluded: false,
  };
}

export function inspectIncident(
  plan: Plan,

  failure: Failure,

  raw: RawWitness
): Incident {
  validateFailure(plan, failure);

  const job = grokJob(plan, failure.ordinal);

  const session = sessionId(raw);

  assert.equal(
    sha(session),

    failure.sessionSha256
  );

  assert.equal(
    sha(raw.prompt),

    job.binding.promptSha256
  );

  assert.equal(
    raw.prompt.length,

    job.binding.promptBytes
  );

  assert.equal(
    text(raw.prompt),

    job.prompt
  );

  const witness = {
    usage: sha(raw.usage),

    signals: sha(raw.signals),

    history: sha(raw.history),

    updates: sha(raw.updates),

    unified: sha(
      raw.unified.join("\n") + "\n"
    ),
  };

  const historical =
    failure.ordinal === 277 &&
    failure.sessionSha256 === P.session;

  if (historical) {
    assert.deepEqual(
      witness,

      P.witnesses,

      "AMEND_HISTORICAL_WITNESS_DRIFT"
    );
  }

  inspectUsage(parse(raw.usage));

  inspectSignals(parse(raw.signals));

  inspectHistory(
    lines(raw.history),

    job.prompt
  );

  const updates = lines(raw.updates);

  const result = inspectUpdates(
    updates,
    failure,
    session,
    job.prompt
  );

  const toolPreparation = inspectUnified(
    raw.unified,
    session,
    failure,
    result
  );

  const incident: Incident = {
    version: "p04a-incident-v1.1",

    failure,

    slotId: job.slot.id,

    cliVersion: RULES.cliVersion,

    launcherSha256:
      RULES.launcherSha256,

    witness,

    historyRecords: 4,

    updateRecords: updates.length,

    unifiedRecords: raw.unified.length,

    thoughtChunks: result.thought,

    toolPreparation,

    retryKinds:
      result.retries.map(r => r.kind),

    deadlineSeconds: 300,

    stopReason: "error",

    errorKind: "retry_deadline",

    isRateLimited: false,

    elapsedMs: result.elapsed,

    observed: observation(),
  };

  verifyIncident(
    plan,
    failure,
    incident
  );

  publicText(encoded(incident));

  return incident;
}

export function verifyIncident(
  plan: Plan,

  failure: Failure,

  incident: Incident
): void {
  validateFailure(plan, failure);

  exact(incident, [
    "version",
    "failure",
    "slotId",
    "cliVersion",
    "launcherSha256",
    "witness",
    "historyRecords",
    "updateRecords",
    "unifiedRecords",
    "thoughtChunks",
    "toolPreparation",
    "retryKinds",
    "deadlineSeconds",
    "stopReason",
    "errorKind",
    "isRateLimited",
    "elapsedMs",
    "observed",
  ]);

  assert.deepEqual(
    incident.failure,

    failure
  );

  assert.equal(
    incident.version,

    "p04a-incident-v1.1"
  );

  assert.equal(
    incident.slotId,

    grokJob(plan, failure.ordinal).slot.id
  );

  assert.equal(
    incident.cliVersion,

    RULES.cliVersion
  );

  assert.equal(
    incident.launcherSha256,

    RULES.launcherSha256
  );

  exact(incident.witness, [
    "usage",
    "signals",
    "history",
    "updates",
    "unified",
  ]);

  for (const value of Object.values(
    incident.witness
  )) {
    checkHash(value);
  }

  assert.equal(incident.historyRecords, 4);

  count(incident.thoughtChunks);

  exact(incident.toolPreparation, [
    "eventCount",
    "reportedToolCount",
    "mcpWaitMs",
    "totalPrepMs",
  ]);

  assert.equal(
    incident.toolPreparation.eventCount,

    1,

    "AMEND_TOOL_PREP_EVENT_COUNT"
  );

  assert.equal(
    incident.toolPreparation.reportedToolCount,

    24,

    "AMEND_TOOL_PREP_PROJECTION"
  );

  count(
    incident.toolPreparation.mcpWaitMs
  );

  count(
    incident.toolPreparation.totalPrepMs
  );

  assert(
    Array.isArray(incident.retryKinds) &&
    incident.retryKinds.length >= 1 &&
    incident.retryKinds.length <= 15 &&
    incident.retryKinds.every(v =>
      [
        "STREAM_DECODE",
        "TLS_HANDSHAKE_EOF",
        "CONNECTION_RESET_10054",
      ].includes(v)
    ),

    "AMEND_RETRY_PROJECTION"
  );

  assert(
    count(incident.updateRecords) >=
      incident.retryKinds.length +
      incident.thoughtChunks + 3
  );

  assert(
    count(incident.unifiedRecords) >=
      incident.retryKinds.length + 5,

    "AMEND_UNIFIED_MINIMUM_RECORDS"
  );

  assert.equal(incident.deadlineSeconds, 300);

  assert.equal(incident.stopReason, "error");

  assert.equal(
    incident.errorKind,

    "retry_deadline"
  );

  assert.equal(incident.isRateLimited, false);

  assert(
    count(incident.elapsedMs) > 0 &&
    incident.elapsedMs <=
      failure.failedAt - failure.dispatchedAt
  );

  assert.deepEqual(
    incident.observed,

    observation()
  );

  if (
    failure.ordinal === 277 &&
    failure.sessionSha256 === P.session
  ) {
    assert.deepEqual(
      incident.witness,

      P.witnesses
    );

    assert.equal(incident.updateRecords, 21);
    assert.equal(incident.unifiedRecords, 47);

    assert.equal(incident.thoughtChunks, 1);
    assert.equal(incident.retryKinds.length, 11);

    assert.equal(
      incident.retryKinds[0],

      "STREAM_DECODE"
    );

    assert(
      incident.retryKinds.slice(1).every(k =>
        k === "TLS_HANDSHAKE_EOF" ||
        k === "CONNECTION_RESET_10054"
      )
    );

    assert.equal(incident.elapsedMs, 658057);

    assert.deepEqual(
      incident.toolPreparation,

      {
        eventCount: 1,

        reportedToolCount: 24,

        mcpWaitMs: 0,

        totalPrepMs: 0,
      },

      "AMEND_HISTORICAL_TOOL_PREP"
    );
  }
}

export function incidentDigest(
  incident: Incident
): string {
  return digest({
    domain: "p04a-incident-authorization-v1",

    predecessor: P.protocol,

    incident,
  });
}

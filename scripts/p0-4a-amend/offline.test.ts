import assert from "node:assert/strict";

import test from "node:test";

import {
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";

import {
  dirname,
  basename,
  join,
} from "node:path";

import {
  tmpdir,
} from "node:os";

import {
  randomUUID,
} from "node:crypto";

import {
  makePlan,
  publicText,
} from "../p0-4a/core.ts";

import {
  type Driver,
} from "../p0-4a/ledger.ts";

import {
  decodeGrok,
} from "../p0-4a/provider.ts";

import {
  InDoubt,
} from "../p0-4a/process.ts";

import {
  P,
  RULES,

  HISTORICAL_FAILURE,

  encoded,
  sha,
  digest,

  recoveryBudget,

  continuationHash,

  grokJob,
} from "./protocol.ts";

import {
  readPredecessor,
  verifyPrefix,
  assertOriginalBytes,
} from "./predecessor.ts";

import {
  inspectIncident,
  verifyIncident,
  incidentDigest,
  readWitness,
  networkKind,
  inspectToolPreparation,
  inspectSignals,
  inspectUpdateShape,
  DEADLINE,

  type RawWitness,
} from "./incident.ts";

import {
  withJournal,
  genesis,
  reduceJournal,
  type Context,
  type Journal,
} from "./journal.ts";

import {
  advanceGate,
  recoverOne,
  currentState,
  nextGate,
} from "./scheduler.ts";

import {
  evidence,
  verifyPublic,
} from "./evidence.ts";

function required(name: string): string {
  const v = process.env[name];

  assert(v);

  return v;
}

const setup = (async () => {
  const plan = await makePlan();

  const prefix = readPredecessor(plan);

  const raw = await readWitness(
    {
      sessionDirectory: required(
        "VB_P04A_INCIDENT_DIR"
      ),

      unifiedFile: required(
        "VB_P04A_UNIFIED_FILE"
      ),

      promptFile: required(
        "VB_P04A_INCIDENT_PROMPT"
      ),
    },

    HISTORICAL_FAILURE
  );

  const incident = inspectIncident(
    plan,

    HISTORICAL_FAILURE,

    raw
  );

  const ctx: Context = {
    plan,

    prefix,

    protocol: "a".repeat(40),

    registration: "b".repeat(64),

    historicalIncident: incident,
  };

  return {
    ctx,

    raw,

    incident,

    approval: incidentDigest(incident),
  };
})();

async function sandbox<T>(
  callback: (
    journal: Journal,

    ctx: Context
  ) => Promise<T>
): Promise<T> {
  const { ctx } = await setup;

  const root = realpathSync(tmpdir());

  const directory = mkdtempSync(
    join(root, "p04a-amend-test-")
  );

  try {
    return await withJournal(
      directory,
      true,

      async journal => {
        journal.append([
          genesis(ctx, P.failedAt + 1),
        ]);

        return await callback(
          journal,

          ctx
        );
      }
    );
  } finally {
    assert.equal(dirname(directory), root);

    assert(
      basename(directory)
        .startsWith("p04a-amend-test-")
    );

    assert.equal(
      realpathSync(directory),

      directory
    );

    rmSync(directory, {
      recursive: true,
      force: false,
      maxRetries: 5,
    });

    assertOriginalBytes();
  }
}

function mock() {
  let now = P.failedAt + 10000;

  const calls: string[] = [];

  const cleanups: boolean[] = [];

  const driver: Driver = {
    stopping: () => false,

    now: () => now,

    sleep: async ms => {
      now += ms;
    },

    prepare(job) {
      return {
        close(sealed) {
          cleanups.push(sealed);
        },

        async invoke(session) {
          assert(session);

          calls.push(job.slot.id);

          now += 100;

          const text =
            '{"d":"HOLD","e":{},"f":[],"r":"","n":null}';

          const request = randomUUID();

          const stdout = JSON.stringify({
            type: "result",

            subtype: "success",

            is_error: false,

            stopReason: "end_turn",

            num_turns: 1,

            text,
            result: text,

            sessionId: session,
            session_id: session,

            requestId: request,
            request_id: request,

            duration_ms: 95,

            duration_api_ms: 90,

            usage: {
              input_tokens: 100,

              output_tokens: 20,

              reasoning_tokens: 10,

              cache_read_input_tokens: 5,

              cache_creation_input_tokens: 0,

              total_tokens: 125,

              inputTokens: 100,

              outputTokens: 20,

              reasoningTokens: 10,

              cacheReadTokens: 5,

              cacheWriteTokens: 0,
            },

            modelUsage: {
              "grok-4.7-build": {
                inputTokens: 100,

                outputTokens: 20,

                cacheReadInputTokens: 5,

                cacheCreationInputTokens: 0,

                modelCalls: 1,
              },
            },
          });

          return decodeGrok(
            job,

            session,

            {
              exit: 0,
              stdout,

              timing: {
                elapsedMs: 100,

                maxSilenceMs: 90,

                lastSilenceMs: 10,

                stdoutBytes:
                  Buffer.byteLength(stdout),

                stdoutChunks: 1,
              },
            }
          );
        },
      };
    },
  };

  return {
    driver,

    calls,

    cleanups,
  };
}

test("A01 predecessor database pin", async () => {
  const { ctx } = await setup;

  verifyPrefix(ctx.plan, ctx.prefix);

  assert.equal(
    ctx.prefix.entries.length,

    276
  );

  assertOriginalBytes();
});

test("A02 historical incident independently derived", async () => {
  const { incident } = await setup;

  assert.deepEqual(
    incident.witness,

    P.witnesses
  );

  assert.equal(incident.retryKinds.length, 11);

  assert.equal(incident.thoughtChunks, 1);

  assert.deepEqual(
    incident.toolPreparation,

    {
      eventCount: 1,
      reportedToolCount: 24,
      mcpWaitMs: 0,
      totalPrepMs: 0,
    }
  );

  assert.equal(
    incident.observed.toolCalls,

    0
  );

  assert.equal(
    incident.observed.toolFailures,

    0
  );

  assert.equal(
    incident.observed.providerBilledTokens,

    null
  );

  assert.equal(
    incident.observed.assistantMessages,

    0
  );

  assert.equal(
    incident.observed.answerChunks,

    0
  );

  publicText(encoded(incident));

  console.log(JSON.stringify({
    historicalIncidentVerified: true,

    originalDatabaseSha256: P.database,

    originalSealed: 276,

    originalEvents: 832,

    incidentSha256:
      sha(encoded(incident)),

    recoveryApproval:
      incidentDigest(incident),

    externalModelCalls: 0,
  }));
});

test("A03 original prompt identity preserved", async () => {
  const { ctx } = await setup;

  const job = grokJob(ctx.plan, 277);

  assert.equal(job.slot.id, P.slot);

  assert.equal(
    job.binding.requestHash,

    P.request
  );

  assert.equal(
    job.binding.promptSha256,

    P.prompt
  );

  assert.equal(
    job.binding.promptBytes,

    6860
  );
});

test("A04 no Codex or sealed slot admitted", async () => {
  const { ctx } = await setup;

  for (const ordinal of [
    1,
    240,
    264,
    265,
    276,
    337,
  ]) {
    assert.throws(() =>
      grokJob(ctx.plan, ordinal)
    );
  }
});

test("A05 recovery accounting", () => {
  recoveryBudget(13, [], 277);

  recoveryBudget(15, [277], 278);

  recoveryBudget(17, [277, 278], 279);

  assert.throws(() =>
    recoveryBudget(
      19,

      [277, 278, 279],

      280
    )
  );

  assert.throws(() =>
    recoveryBudget(14, [277], 277)
  );

  assert.throws(() =>
    recoveryBudget(12, [], 277)
  );
});

test("A06 continuation genesis and limit", () => {
  const hash = continuationHash(
    1,

    P.terminal,

    { kind: "AMENDMENT" }
  );

  assert.match(hash, /^[a-f0-9]{64}$/);

  assert.throws(() =>
    continuationHash(
      1,
      P.prefix,
      {}
    )
  );

  assert.throws(() =>
    continuationHash(
      194,
      hash,
      {}
    )
  );

  assert.equal(
    P.sourceEvents +
    RULES.maxLocalEvents,

    1025
  );
});

test("A07 unknown and quota errors rejected", () => {
  for (const reason of [
    "HTTP 429 rate limited",

    "insufficient_quota",

    "HTTP 401",

    "HTTP 403",

    "max_tokens",

    "network error",

    "unknown failure",
  ]) {
    assert.throws(() =>
      networkKind(reason)
    );
  }
});

test("A08 forged visible-answer projection rejected", async () => {
  const { ctx, incident } = await setup;

  const altered = structuredClone(incident);

  Object.assign(
    altered.observed,

    {
      assistantMessages: 1,
    }
  );

  assert.throws(() =>
    verifyIncident(
      ctx.plan,

      HISTORICAL_FAILURE,

      altered
    )
  );
});

test("A09 raw witness mutation rejected", async () => {
  const { ctx, raw } = await setup;

  for (const key of [
    "usage",
    "signals",
    "history",
    "updates",
    "prompt",
  ] as const) {
    const altered: RawWitness = {
      ...raw,

      [key]: Buffer.concat([
        raw[key],

        Buffer.from(" "),
      ]),
    };

    assert.throws(() =>
      inspectIncident(
        ctx.plan,

        HISTORICAL_FAILURE,

        altered
      )
    );
  }
});

test("A10 normal scheduling cannot recover", async () => {
  await sandbox(async (journal, ctx) => {
    const m = mock();

    await assert.rejects(
      advanceGate(
        ctx,

        journal,

        m.driver,

        24
      )
    );

    assert.equal(m.calls.length, 0);

    assert.equal(journal.records.length, 1);
  });
});

test("A11 incorrect operator digest rejected", async () => {
  await sandbox(async (journal, ctx) => {
    const m = mock();

    await assert.rejects(
      recoverOne(
        ctx,

        journal,

        m.driver,

        ctx.historicalIncident,

        "0".repeat(64)
      )
    );

    assert.equal(m.calls.length, 0);
  });
});

test("A12 exactly one recovery attempt", async () => {
  const { approval } = await setup;

  await sandbox(async (journal, ctx) => {
    const m = mock();

    const state = await recoverOne(
      ctx,

      journal,

      m.driver,

      ctx.historicalIncident,

      approval
    );

    assert.equal(state.entries.length, 277);

    assert.equal(state.physical, 14);

    assert.deepEqual(state.recoveries, [277]);

    assert.equal(
      state.entries.at(-1)!.binding.requestHash,

      P.request
    );

    assert.notEqual(
      state.entries.at(-1)!
        .expectedSessionSha256,

      P.session
    );

    await assert.rejects(
      recoverOne(
        ctx,

        journal,

        m.driver,

        ctx.historicalIncident,

        approval
      )
    );

    assert.equal(m.calls.length, 1);

    assert.deepEqual(m.cleanups, [true]);
  });
});

test("A13 no skipping quota stages", async () => {
  const { approval } = await setup;

  await sandbox(async (journal, ctx) => {
    const m = mock();

    await recoverOne(
      ctx,
      journal,
      m.driver,
      ctx.historicalIncident,
      approval
    );

    await assert.rejects(
      advanceGate(
        ctx,
        journal,
        m.driver,
        72
      )
    );

    assert.equal(nextGate(13), 24);
    assert.equal(nextGate(24), 48);
    assert.equal(nextGate(48), 72);
    assert.equal(nextGate(72), null);

    assert.equal(m.calls.length, 1);
  });
});

test("A14 repeated gate cannot redispatch", async () => {
  const { approval } = await setup;

  await sandbox(async (journal, ctx) => {
    const m = mock();

    await recoverOne(
      ctx,
      journal,
      m.driver,
      ctx.historicalIncident,
      approval
    );

    await advanceGate(
      ctx,
      journal,
      m.driver,
      24
    );

    const before = m.calls.length;

    await advanceGate(
      ctx,
      journal,
      m.driver,
      24
    );

    assert.equal(before, 12);

    assert.equal(
      m.calls.length,

      before
    );
  });
});

test("A15 interrupted recovery cannot repeat", async () => {
  const { approval } = await setup;

  await sandbox(async (journal, ctx) => {
    const m = mock();

    m.driver.fault = stage => {
      if (stage === "BEFORE_SEAL") {
        throw Error("TEST_CRASH");
      }
    };

    await assert.rejects(
      recoverOne(
        ctx,
        journal,
        m.driver,
        ctx.historicalIncident,
        approval
      )
    );

    delete m.driver.fault;

    const state = currentState(ctx, journal);

    assert(state.pending);

    assert.equal(state.physical, 14);

    await assert.rejects(
      recoverOne(
        ctx,
        journal,
        m.driver,
        ctx.historicalIncident,
        approval
      )
    );

    assert.equal(m.calls.length, 1);

    assert.deepEqual(m.cleanups, [false]);
  });
});

test("A16 double transport failure is not reauthorized", async () => {
  const { approval } = await setup;

  await sandbox(async (journal, ctx) => {
    const m = mock();

    let attempts = 0;

    m.driver.prepare = () => ({
      close() {},

      async invoke() {
        attempts++;

        throw new InDoubt();
      },
    });

    await assert.rejects(
      recoverOne(
        ctx,
        journal,
        m.driver,
        ctx.historicalIncident,
        approval
      )
    );

    const state = currentState(ctx, journal);

    assert(state.failure);

    assert.equal(state.failure.ordinal, 277);

    assert.throws(() =>
      recoveryBudget(
        state.physical,

        state.recoveries,

        277
      )
    );

    assert.equal(attempts, 1);
  });
});

test("A17 SQL replacement prohibited", async () => {
  await sandbox(async journal => {
    assert.throws(() =>
      journal.db.exec(`
        INSERT OR REPLACE INTO events
        SELECT * FROM events
        WHERE seq=1
      `)
    );

    assert.throws(() =>
      journal.db.exec(`
        DELETE FROM events
        WHERE seq=1
      `)
    );

    assert.throws(() =>
      journal.db.exec(`
        UPDATE events
        SET payload='{}'
        WHERE seq=1
      `)
    );

    journal.reload();

    assert.equal(journal.records.length, 1);
  });
});

test("A18 public chain tampering rejected", async () => {
  await sandbox(async (journal, ctx) => {
    const copy = structuredClone(
      journal.records
    );

    copy[0]!.hash = "1".repeat(64);

    assert.throws(() =>
      reduceJournal(ctx, copy)
    );
  });
});

test("A19 full amended evidence and sensitivity replay", async () => {
  const { approval } = await setup;

  await sandbox(async (journal, ctx) => {
    const m = mock();

    await recoverOne(
      ctx,
      journal,
      m.driver,
      ctx.historicalIncident,
      approval
    );

    for (const gate of [
      24,
      48,
      72,
    ]) {
      await advanceGate(
        ctx,

        journal,

        m.driver,

        gate
      );
    }

    const final = currentState(
      ctx,

      journal
    );

    assert.equal(final.entries.length, 336);

    assert.equal(final.physical, 73);

    assert.equal(final.localEvents, 183);

    assert.equal(
      P.sourceEvents +
      final.localEvents,

      1015
    );

    assert.equal(m.calls.length, 60);

    assert.equal(new Set(m.calls).size, 60);

    assert.deepEqual(
      final.entries.slice(0, 276),

      ctx.prefix.entries
    );

    const report = await evidence(
      ctx,

      journal.records
    );

    const bytes = encoded(report);

    publicText(bytes);

    const replay = await verifyPublic(
      {
        plan: ctx.plan,

        protocol: ctx.protocol,

        registration: ctx.registration,

        historicalIncident:
          ctx.historicalIncident,
      },

      bytes,

      sha(bytes)
    );

    assert.deepEqual(replay, report);

    assert.equal(
      report.amendment.totalPublicEvents,

      1015
    );

    assert.equal(
      report.amendment.grokPhysicalAttemptSlots,

      73
    );

    assert.equal(
      report.primary.modelRequests,

      336
    );

    assert.deepEqual(
      report.sensitivity.affectedOrdinals,

      [277]
    );

    assert.equal(
      report.sensitivity.additionalModelCalls,

      0
    );

    console.log(JSON.stringify({
      amendedReplayVerified: true,

      historicalRecords: 276,

      syntheticNewRequests: 60,

      totalLogicalRequests: 336,

      simulatedGrokPhysicalAttempts: 73,

      events: 1015,

      syntheticEvidenceBytes:
        Buffer.byteLength(bytes),

      externalModelCalls: 0,
    }));
  });
});

test("A20 original database remains identical", async () => {
  const { ctx } = await setup;

  assertOriginalBytes();

  const again = readPredecessor(
    ctx.plan
  );

  assert.deepEqual(
    again,
    ctx.prefix
  );

  assert.equal(
    digest(again.header),

    P.anchor
  );
});

function syntheticToolPreparation() {
  const session = randomUUID();

  const prep = {
    ts: "2026-12-18T20:58:01.781Z",

    src: "shell",

    pid: 21312,

    ver: "1.0.112",

    lvl: "info",

    sid: session,

    msg: "shell.turn.tool_prep_done",

    ctx: {
      tool_count: 24,

      mcp_wait_ms: 0,

      total_prep_ms: 0,

      elapsed_since_turn_start_ms: 4,
    },
  };

  const start = {
    ts: "2026-12-18T20:58:01.784Z",

    src: "shell",

    pid: 21312,

    ver: "1.0.112",

    lvl: "info",

    sid: session,

    msg: "shell.turn.inference_start",

    ctx: {
      loop_index: 1,

      elapsed_since_turn_start_ms: 8,

      transient_retry_attempts: 0,
    },
  };

  return {
    session,
    prep,
    start,
  };
}

test("A21 preparation count is distinct from execution", () => {
  const {
    session,
    prep,
    start,
  } = syntheticToolPreparation();

  assert.deepEqual(
    inspectToolPreparation(
      [prep, start],

      session
    ),

    {
      eventCount: 1,
      reportedToolCount: 24,
      mcpWaitMs: 0,
      totalPrepMs: 0,
    }
  );

  const measured = structuredClone(prep);

  measured.ctx.mcp_wait_ms = 2;

  measured.ctx.total_prep_ms = 5;

  measured.ctx.elapsed_since_turn_start_ms = 7;

  assert.deepEqual(
    inspectToolPreparation(
      [measured, start],

      session
    ),

    {
      eventCount: 1,
      reportedToolCount: 24,
      mcpWaitMs: 2,
      totalPrepMs: 5,
    }
  );
});

test("A22 unexpected preparation cardinality rejected", () => {
  const {
    session,
    prep,
    start,
  } = syntheticToolPreparation();

  assert.throws(() =>
    inspectToolPreparation(
      [start],

      session
    )
  );

  assert.throws(() =>
    inspectToolPreparation(
      [prep, prep, start],

      session
    )
  );

  assert.throws(() =>
    inspectToolPreparation(
      [start, prep],

      session
    )
  );

  assert.throws(() =>
    inspectToolPreparation(
      [prep],

      session
    )
  );

  assert.throws(() =>
    inspectToolPreparation(
      [prep, start, start],

      session
    )
  );

  const late = structuredClone(prep);

  late.ts = "2026-12-18T20:58:01.785Z";

  assert.throws(() =>
    inspectToolPreparation(
      [late, start],

      session
    )
  );
});

test("A23 preparation identity and counter drift rejected", () => {
  const {
    session,
    prep,
    start,
  } = syntheticToolPreparation();

  const changes: Array<
    (row: Record<string, any>) => void
  > = [
    row => {
      row.src = "unknown";
    },

    row => {
      row.lvl = "warn";
    },

    row => {
      row.ver = "1.0.106";
    },

    row => {
      row.sid = randomUUID();
    },

    row => {
      row.ctx.tool_count = 0;
    },

    row => {
      row.ctx.tool_count = 23;
    },

    row => {
      row.ctx.tool_count = 25;
    },

    row => {
      row.ctx.tool_count = "24";
    },

    row => {
      row.ctx.mcp_wait_ms = -1;
    },

    row => {
      row.ctx.total_prep_ms = 1.5;
    },

    row => {
      delete row.ctx.tool_count;
    },

    row => {
      row.ctx.tool_call = {
        name: "unexpected",
      };
    },
  ];

  for (const change of changes) {
    const altered = structuredClone(
      prep
    );

    change(altered);

    assert.throws(() =>
      inspectToolPreparation(
        [altered, start],

        session
      )
    );
  }
});

test("A24 tool_count outside preparation is forbidden", () => {
  const {
    session,
    prep,
    start,
  } = syntheticToolPreparation();

  for (const value of [
    0,
    1,
    24,
    null,
    "24",
  ]) {
    const unexpected = {
      ...start,

      msg: "shell.turn.unregistered_event",

      ctx: {
        tool_count: value,
      },
    };

    assert.throws(
      () => inspectToolPreparation(
        [prep, start, unexpected],

        session
      ),

      /AMEND_TOOL_COUNT_OUTSIDE_PREPARATION/
    );
  }
});

test("A25 actual tool activity remains forbidden", () => {
  const clean = {
    turnCount: 1,

    userMessageCount: 1,

    assistantMessageCount: 0,

    totalChunkCount: 0,

    toolCallCount: 0,

    toolFailureCount: 0,

    toolsUsed: [],

    modelsUsed: ["grok-4.7"],

    primaryModelId: "grok-4.7",

    regenerationCount: 0,

    editAndRetryCount: 0,

    cancellationCount: 0,
  };

  assert.doesNotThrow(() =>
    inspectSignals(clean)
  );

  for (const key of [
    "toolCallCount",
    "toolFailureCount",
    "assistantMessageCount",
    "totalChunkCount",
  ]) {
    assert.throws(() =>
      inspectSignals({
        ...clean,

        [key]: 1,
      })
    );

    const missing: Record<string, unknown> = {
      ...clean,
    };

    delete missing[key];

    assert.throws(() =>
      inspectSignals(missing)
    );
  }

  assert.throws(() =>
    inspectSignals({
      ...clean,

      toolsUsed: ["unexpected"],
    })
  );
});

test("A26 retry records cannot carry answers", () => {
  const retry = {
    sessionUpdate: "retry_state",

    type: "retrying",

    attempt: 1,

    max_retries: 15,

    reason:
      "reqwest error stream: Transport error: error decoding response body",

    error_type: "http",
  };

  assert.doesNotThrow(() =>
    inspectUpdateShape(retry)
  );

  for (const key of [
    "agent_result",
    "answer",
    "result",
    "output",
    "output_text",
    "assistant",
    "assistant_message",
    "tool_call",
    "toolCalls",
    "tool_result",
    "unexpected_payload",
  ]) {
    for (const value of [
      "",
      null,
      "unexpected visible answer",
      { text: "unexpected" },
    ]) {
      assert.throws(() =>
        inspectUpdateShape({
          ...retry,

          [key]: value,
        })
      );
    }
  }
});

test("A27 exhausted records reject conflicting payloads", () => {
  const exhausted = {
    sessionUpdate: "retry_state",

    type: "exhausted",

    attempts: 0,

    reason: DEADLINE,

    is_rate_limited: false,
  };

  assert.doesNotThrow(() =>
    inspectUpdateShape(exhausted)
  );

  for (const key of [
    "agent_result",
    "content",
    "answer",
    "result",
    "tool_result",
    "response",
  ]) {
    assert.throws(() =>
      inspectUpdateShape({
        ...exhausted,

        [key]: "unexpected",
      })
    );
  }
});

test("A28 user and thought content reject hidden fields", () => {
  for (const sessionUpdate of [
    "user_message_chunk",
    "agent_thought_chunk",
  ]) {
    const clean = {
      sessionUpdate,

      content: {
        type: "text",

        text: "synthetic",
      },
    };

    assert.doesNotThrow(() =>
      inspectUpdateShape(clean)
    );

    assert.throws(() =>
      inspectUpdateShape({
        ...clean,

        agent_result: "unexpected",
      })
    );

    for (const key of [
      "answer",
      "result",
      "tool_call",
      "assistant",
      "output_text",
    ]) {
      assert.throws(() =>
        inspectUpdateShape({
          ...clean,

          content: {
            ...clean.content,

            [key]: "unexpected",
          },
        })
      );
    }
  }

  assert.throws(
    () => inspectUpdateShape({
      sessionUpdate: "agent_message_chunk",

      content: {
        type: "text",

        text: "",
      },
    }),

    /AMEND_VISIBLE_ANSWER/
  );
});

test("A29 terminal permits only the registered deadline result", () => {
  const terminal = {
    sessionUpdate: "turn_completed",

    prompt_id: randomUUID(),

    stop_reason: "error",

    agent_result: DEADLINE,

    error: {
      code: -32603,

      message: "Internal error",

      data: {
        message: DEADLINE,

        error_kind: "retry_deadline",
      },
    },

    elapsed_ms: 658057,
  };

  assert.doesNotThrow(() =>
    inspectUpdateShape(terminal)
  );

  for (const agent_result of [
    "",
    null,
    "unexpected answer",
    DEADLINE + "\nunexpected answer",
  ]) {
    assert.throws(() =>
      inspectUpdateShape({
        ...terminal,

        agent_result,
      })
    );
  }

  assert.throws(() =>
    inspectUpdateShape({
      ...terminal,

      stop_reason: "end_turn",
    })
  );

  assert.throws(() =>
    inspectUpdateShape({
      ...terminal,

      error: {
        ...terminal.error,

        data: {
          ...terminal.error.data,

          answer: "unexpected",
        },
      },
    })
  );
});

test("A30 hooks are restricted to observed static records", () => {
  const annotation = {
    sessionUpdate: "hook_annotation",
    kind: "load_errors",
    message:
      "Hooks loaded with 1 error. See /hooks or grok inspect.",
  };

  assert.doesNotThrow(() =>
    inspectUpdateShape(annotation)
  );

  for (const altered of [
    {
      ...annotation,
      message: "unexpected visible answer",
    },
    {
      ...annotation,
      message:
        "Hooks loaded with 1 error. See /hooks or grok inspect. extra",
    },
    {
      ...annotation,
      kind: "other",
    },
    {
      ...annotation,
      model_output: "unexpected",
    },
  ]) {
    assert.throws(() =>
      inspectUpdateShape(altered)
    );
  }

  const hook = (
    event_name: keyof typeof hookNames,
    prompt_id?: string
  ) => {
    const update: Record<string, unknown> = {
      sessionUpdate: "hook_execution",
      event_name,
      runs: [{
        name: hookNames[event_name],
        status: {
          status: "success",
          elapsed_ms: 0,
        },
      }],
    };

    if (prompt_id !== undefined) {
      update.prompt_id = prompt_id;
    }

    return update;
  };

  const hookNames = {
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
  } as const;

  const promptId = randomUUID();

  const valid = [
    hook("session_start"),
    hook("user_prompt_submit", promptId),
    hook("stop_failure", promptId),
    hook("session_end"),
    hook("stop"),
  ];

  for (const update of valid) {
    assert.doesNotThrow(() =>
      inspectUpdateShape(update)
    );
  }

  for (const altered of [
    hook("session_start", promptId),
    hook("user_prompt_submit"),
    hook("stop_failure"),
    hook("session_end", promptId),
    hook("stop", promptId),
    {
      ...hook("stop"),
      message: "unexpected",
    },
    {
      ...hook("stop"),
      runs: [{
        name: "unexpected hook",
        status: {
          status: "success",
          elapsed_ms: 0,
        },
      }],
    },
    {
      ...hook("stop"),
      runs: [{
        name: hookNames.stop,
        status: {
          status: "failed",
          elapsed_ms: 0,
        },
      }],
    },
    {
      ...hook("unknown" as keyof typeof hookNames),
    },
  ]) {
    assert.throws(() =>
      inspectUpdateShape(altered)
    );
  }
});

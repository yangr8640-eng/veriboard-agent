import assert from "node:assert/strict";

import test from "node:test";

import {
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import {
  join,
  dirname,
  basename,
} from "node:path";

import {
  tmpdir,
} from "node:os";

import {
  randomUUID,
} from "node:crypto";

import {
  makePlan,
  materialize,
  LAUNCHER_PINS,
  CODEX_MODEL,

  publicText,
  checkVisibleText,

  sha,
  encoded,

  grokArgv,

  type Plan,
  type Job,
} from "./core.ts";

import {
  decodeGrok,
  decodeCodex,

  verifyReceipt,

  strictJson,

  type Receipt,
  type Wire,
} from "./provider.ts";

import {
  initialHeader,
  withBook,
  inspect,
  advance,
  verifyEntries,
  targetOrdinal,
  assertJournalHead,
  rebuildJournalHead,
  checkHeader,

  type Book,
  type Driver,
} from "./ledger.ts";

import {
  InDoubt,
  Quarantined,
  environment,
  observeCliClose,
  cleanupAllowed,
} from "./process.ts";

import {
  candidate,
  replay,
  usageTotals,
  buildReport,
} from "./report.ts";

const PIN = "1".repeat(64);
const COMMIT = "2".repeat(40);

const LAUNCHERS = {
  ...LAUNCHER_PINS,
};

const planPromise = makePlan();

const GOOD =
  '{"d":"HOLD","e":{},"f":[],"r":"","n":null}';

function wire(
  stdout: string,
  exit = 0
): Wire {
  return {
    stdout,
    exit,

    timing: {
      elapsedMs: 100,

      maxSilenceMs: 90,
      lastSilenceMs: 10,

      stdoutBytes:
        Buffer.byteLength(stdout, "utf8"),

      stdoutChunks: 1,
    },
  };
}

function grokEnvelope(
  session: string,
  text = GOOD
) {
  const id = randomUUID();

  return {
    type: "result",
    subtype: "success",

    is_error: false,

    text,
    result: text,

    stopReason: "end_turn",

    sessionId: session,
    session_id: session,

    requestId: id,
    request_id: id,

    cwd: [
      "C:",
      "Users",
      "ProbeIdentity",
      "Temporary",
    ].join("\\"),

    num_turns: 1,

    duration_ms: 3439,
    duration_api_ms: 3439,

    usage: {
      input_tokens: 15329,
      output_tokens: 73,
      reasoning_tokens: 52,

      cache_read_input_tokens: 1664,
      cache_creation_input_tokens: 0,

      total_tokens: 17066,

      inputTokens: 15329,
      outputTokens: 73,
      reasoningTokens: 52,

      cacheReadTokens: 1664,
      cacheWriteTokens: 0,
    },

    modelUsage: {
      "grok-4.7-build": {
        inputTokens: 15329,
        outputTokens: 73,

        cacheReadInputTokens: 1664,
        cacheCreationInputTokens: 0,

        modelCalls: 1,
      },
    },
  };
}

function fakeCodex(
  job: Job,

  text = GOOD,

  terminalMetadata: Record<string, unknown> = {}
): Receipt {
  const events = [
    {
      type: "thread.started",
      thread_id: randomUUID(),
    },

    {
      type: "turn.started",
    },

    {
      type: "item.completed",

      item: {
        id: "a0",
        type: "agent_message",
        text,
      },
    },

    {
      ...terminalMetadata,

      type: "turn.completed",

      usage: {
        input_tokens: 100,

        output_tokens: 20,

        cached_input_tokens: 10,

        cache_write_input_tokens: 0,

        reasoning_output_tokens: 12,
      },
    },
  ];

  return decodeCodex(
    job,

    wire(
      events.map(e => JSON.stringify(e)).join("\n")
    )
  );
}

function grokJob(plan: Plan): Job {
  return materialize(
    plan.slots.find(
      s => s.provider === "grok"
    )!
  );
}

async function temporary<T>(
  fn: (dir: string) => Promise<T>
): Promise<T> {
  const root = realpathSync(tmpdir());

  const dir = mkdtempSync(
    join(root, "p04a-unit-")
  );

  try {
    return await fn(dir);
  } finally {
    assert.equal(dirname(dir), root);

    assert(
      basename(dir).startsWith("p04a-unit-")
    );

    assert.equal(realpathSync(dir), dir);

    rmSync(dir, {
      recursive: true,
      force: false,
      maxRetries: 5,
    });
  }
}

async function initialize(dir: string) {
  await withBook(dir, true, async book => {
    book.append({
      kind: "START",
      header: initialHeader(
        PIN,
        COMMIT,
        LAUNCHERS,
        1_000_000
      ),
    });
  });
}

function mockDriver() {
  let time = 1_000_000;

  const calls: string[] = [];
  const waits: number[] = [];

  const driver: Driver = {
    now: () => time,

    stopping: () => false,

    sleep: async ms => {
      waits.push(ms);
      time += ms;
    },

    prepare(job) {
      return {
        close() {},

        async invoke(session) {
          calls.push(job.slot.id);

          time += 100;

          if (job.slot.provider === "codex") {
            return fakeCodex(job);
          }

          assert(session);

          return decodeGrok(
            job,
            session,

            wire(JSON.stringify(
              grokEnvelope(session)
            ))
          );
        },
      };
    },
  };

  return {
    driver,
    calls,
    waits,
  };
}

test("L01 registered identity partition", async () => {
  const plan = await planPromise;

  assert.equal(plan.slots.length, 336);

  assert(
    plan.slots.slice(0, 240).every(
      s => s.provider === "codex" &&
        s.stage === "p1"
    )
  );

  assert(
    plan.slots.slice(240, 264).every(
      s => s.stage === "review"
    )
  );

  assert(
    plan.slots.slice(264).every(
      s => s.provider === "grok" &&
        s.arm === "E" &&
        s.stage === "blind"
    )
  );
});

test("L02 parent answer changes dependent identity", async () => {
  const plan = await planPromise;

  const slot = plan.slots[240]!;

  assert(slot.parentId);

  const parent = {
    id: slot.parentId,
    requestHash: "a".repeat(64),
    responseSha256: sha("first"),
    rawText: "first",
  };

  const a = materialize(slot, parent);

  const b = materialize(slot, {
    ...parent,
    responseSha256: sha("second"),
    rawText: "second",
  });

  assert.notEqual(
    a.binding.requestHash,
    b.binding.requestHash
  );

  assert.throws(() => materialize(slot));

  assert.throws(() => materialize(slot, {
    ...parent,
    rawText: "modified",
  }));
});

test("L03 Grok empty tool argument preserved", () => {
  const argv = grokArgv(
    "empty",
    "prompt",
    randomUUID()
  );

  assert.deepEqual(
    argv.slice(-2),
    ["--tools", ""]
  );

  assert.equal(
    argv[argv.indexOf("--max-turns") + 1],
    "1"
  );

  assert.equal(
    argv[argv.indexOf("--reasoning-effort") + 1],
    "high"
  );

  assert(!argv.includes("--resume"));
  assert(!argv.includes("--continue"));
});

test("L04 Grok identity and native usage", async () => {
  const job = grokJob(await planPromise);

  const session = randomUUID();

  const envelope = grokEnvelope(session);

  const result = decodeGrok(
    job,
    session,
    wire(JSON.stringify(envelope))
  );

  assert.equal(result.reportedModel, "grok-4.7-build");

  assert.equal(result.usage.input, 15329);
  assert.equal(result.usage.cacheRead, 1664);

  assert.equal(result.usage.output, 73);
  assert.equal(result.usage.reasoning, 52);

  assert.equal(result.usage.total, 17066);

  assert.equal(result.internalRetryEvents, null);

  const text = encoded(result);

  assert(!text.includes(envelope.cwd));
  assert(!text.includes(session));
  assert(!text.includes(envelope.requestId));
  assert(!text.includes("ProbeIdentity"));

  publicText(text);
});

test("L05 Grok invalid JSON remains a response", async () => {
  const job = grokJob(await planPromise);

  const session = randomUUID();

  const receipt = decodeGrok(
    job,
    session,
    wire(JSON.stringify(
      grokEnvelope(session, "not JSON")
    ))
  );

  assert.equal(receipt.rawText, "not JSON");

  assert.equal(
    receipt.responseSha256,
    sha("not JSON")
  );
});

test("L06 Grok truncation invalidates valid JSON", async () => {
  const plan = await planPromise;

  const job = grokJob(plan);

  const session = randomUUID();

  const envelope = grokEnvelope(session);

  envelope.stopReason = "max_tokens";

  const receipt = decodeGrok(
    job,
    session,

    wire(JSON.stringify(envelope))
  );

  assert.equal(receipt.rawText, GOOD);

  assert.equal(
    candidate({
      ordinal: 265,

      binding: job.binding,

      expectedSessionSha256: sha(session),

      reservedAt: 1,
      dispatchedAt: 2,
      sealedAt: 3,

      receipt,
    }),

    ""
  );
});

test("L07 Grok envelope tampering rejected", async () => {
  const job = grokJob(await planPromise);

  const session = randomUUID();

  const changes: Array<
    (v: Record<string, any>) => void
  > = [
    v => { v.num_turns = 2; },

    v => { v.is_error = true; },

    v => {
      v.modelUsage["grok-4.7-build"].modelCalls = 2;
    },

    v => {
      v.modelUsage["another-model"] = {};
    },

    v => { v.result = "different"; },

    v => { v.session_id = randomUUID(); },

    v => { v.request_id = randomUUID(); },

    v => { v.usage.total_tokens++; },

    v => { v.usage.inputTokens++; },

    v => { v.usage.reasoningTokens = -1; },

    v => { v.tool_calls = [{ name: "x" }]; },

    v => { v.stopReason = "unknown"; },

    v => { v.duration_ms = 1.5; },
  ];

  for (const change of changes) {
    const envelope = grokEnvelope(session);

    change(envelope);

    assert.throws(() =>
      decodeGrok(
        job,
        session,
        wire(JSON.stringify(envelope))
      )
    );
  }
});

test("L08 duplicate envelope keys rejected", () => {
  assert.throws(() =>
    strictJson('{"a":1,"a":2}')
  );

  assert.throws(() =>
    strictJson('{"a":1,"\\u0061":2}')
  );

  assert.throws(() =>
    strictJson('{"x":{"a":1,"a":2}}')
  );

  assert.deepEqual(
    strictJson('{"x":{"a":1},"y":{"a":2}}'),

    { x: { a: 1 }, y: { a: 2 } }
  );
});

test("L09 private paths and credentials rejected", () => {
  const path = [
    "C:",
    "Users",
    "ProbeIdentity",
    "file",
  ].join("\\");

  assert.throws(() =>
    checkVisibleText(path)
  );

  assert.throws(() =>
    checkVisibleText(
      JSON.stringify({ d: path })
    )
  );

  assert.throws(() =>
    checkVisibleText(
      "Bearer " + "X".repeat(36)
    )
  );

  assert.throws(() =>
    checkVisibleText(
      JSON.stringify({
        session_id: randomUUID(),
      })
    )
  );
});

test("L10 Codex successful transcript", async () => {
  const plan = await planPromise;

  const job = materialize(plan.slots[0]!);

  const r = fakeCodex(job);

  assert.equal(r.finish, "turn_completed");
  assert.equal(r.reportedModel, null);

  assert.equal(r.usage.output, 20);
  assert.equal(r.usage.reasoning, 12);

  verifyReceipt(job, null, r);
});

test("L11 Codex tool execution rejected", async () => {
  const plan = await planPromise;

  const job = materialize(plan.slots[0]!);

  const events = [
    {
      type: "thread.started",

      thread_id: randomUUID(),
    },

    { type: "turn.started" },

    {
      type: "item.completed",

      item: {
        type: "command_execution",
        command: "invalid",
      },
    },

    {
      type: "turn.completed",

      usage: {},
    },
  ];

  assert.throws(() =>
    decodeCodex(
      job,

      wire(
        events.map(e => JSON.stringify(e)).join("\n")
      )
    )
  );
});

test("L12 cumulative gate validation", () => {
  assert.equal(targetOrdinal("codex", 264), 264);

  for (const n of [1, 6, 12, 24, 48, 72]) {
    assert.equal(targetOrdinal("grok", n), 264 + n);
  }

  for (const n of [0, 2, 5, 7, 73, -1, 1.5]) {
    assert.throws(() => targetOrdinal("grok", n));
  }
});

test("L13 SQLite global execution exclusion", async () => {
  await temporary(async dir => {
    await initialize(dir);

    await withBook(dir, false, async () => {
      await assert.rejects(
        withBook(dir, false, async () => {})
      );
    });

    await withBook(dir, false, async () => {});
  });
});

test("L14 immutable SQL event rows", async () => {
  await temporary(async dir => {
    await initialize(dir);

    await withBook(dir, false, async book => {
      assert.throws(() =>
        book.db.exec(`
          UPDATE events
          SET payload = '{}'
          WHERE seq = 1
        `)
      );

      assert.throws(() =>
        book.db.exec(`
          DELETE FROM events
          WHERE seq = 1
        `)
      );

      assert.equal(book.events().length, 1);
    });
  });
});

test("L15 resume never replays sealed slots", async () => {
  const plan = await planPromise;

  await temporary(async dir => {
    await initialize(dir);

    const mock = mockDriver();

    await withBook(dir, false, async book => {
      const s = await advance(
        book, plan, PIN, COMMIT,
        "codex", 5, mock.driver
      );

      assert.equal(s.entries.length, 5);
    });

    await withBook(dir, false, async book => {
      const s = await advance(
        book, plan, PIN, COMMIT,
        "codex", 10, mock.driver
      );

      assert.equal(s.entries.length, 10);
    });

    await withBook(dir, false, async book => {
      await advance(
        book, plan, PIN, COMMIT,
        "codex", 10, mock.driver
      );
    });

    assert.equal(mock.calls.length, 10);

    assert.equal(new Set(mock.calls).size, 10);
  });
});

for (const [index, point] of [
  "RESERVED",
  "DISPATCHED",
  "BEFORE_SEAL",
].entries()) {
  test(
    `L${16 + index} crash at ${point} cannot resend`,

    async () => {
      const plan = await planPromise;

      await temporary(async dir => {
        await initialize(dir);

        const mock = mockDriver();

        mock.driver.fault = (stage, ordinal) => {
          if (ordinal === 3 && stage === point) {
            throw Error("SIMULATED_CRASH");
          }
        };

        await assert.rejects(
          withBook(dir, false, async book =>
            advance(
              book, plan, PIN, COMMIT,
              "codex", 5, mock.driver
            )
          )
        );

        const priorCalls = mock.calls.length;

        delete mock.driver.fault;

        await withBook(dir, false, async book => {
          const state = inspect(
            book, plan, PIN, COMMIT
          );

          assert.equal(state.entries.length, 2);

          assert.equal(
            state.blocked?.state,
            "IN_DOUBT"
          );

          await assert.rejects(
            advance(
              book, plan, PIN, COMMIT,
              "codex", 5, mock.driver
            )
          );
        });

        assert.equal(mock.calls.length, priorCalls);
      });
    }
  );
}

test("L19 transport uncertainty permanently blocks", async () => {
  const plan = await planPromise;

  await temporary(async dir => {
    await initialize(dir);

    const mock = mockDriver();

    let invocations = 0;

    mock.driver.prepare = () => ({
      close() {},

      async invoke() {
        invocations++;

        throw new InDoubt();
      },
    });

    await withBook(dir, false, async book => {
      await assert.rejects(
        advance(
          book, plan, PIN, COMMIT,
          "codex", 1, mock.driver
        )
      );

      await assert.rejects(
        advance(
          book, plan, PIN, COMMIT,
          "codex", 1, mock.driver
        )
      );

      const state = inspect(
        book, plan, PIN, COMMIT
      );

      assert.equal(
        state.blocked?.state,
        "IN_DOUBT"
      );
    });

    assert.equal(invocations, 1);
  });
});

test("L20 quarantine forbids replacement", async () => {
  const plan = await planPromise;

  await temporary(async dir => {
    await initialize(dir);

    const mock = mockDriver();

    mock.driver.prepare = () => ({
      close() {},

      async invoke() {
        throw new Quarantined(
          "P04A_MODEL_IDENTITY"
        );
      },
    });

    await withBook(dir, false, async book => {
      await assert.rejects(
        advance(
          book, plan, PIN, COMMIT,
          "codex", 1, mock.driver
        )
      );

      const state = inspect(
        book, plan, PIN, COMMIT
      );

      assert.equal(
        state.blocked?.state,
        "QUARANTINED"
      );
    });
  });
});

test("L21 unexpected consumption marker rejected", async () => {
  const plan = await planPromise;

  await temporary(async dir => {
    await initialize(dir);

    await withBook(dir, false, async book => {
      writeFileSync(
        join(book.claims, "001.claim"),
        "unexpected\n",

        { flag: "wx" }
      );

      assert.throws(() =>
        inspect(book, plan, PIN, COMMIT)
      );
    });
  });
});

test("L22 Grok cannot start before Codex phase", async () => {
  const plan = await planPromise;

  await temporary(async dir => {
    await initialize(dir);

    const mock = mockDriver();

    await withBook(dir, false, async book => {
      await assert.rejects(
        advance(
          book, plan, PIN, COMMIT,
          "grok", 1, mock.driver
        )
      );
    });

    assert.equal(mock.calls.length, 0);
  });
});

test("L23 preparation failure consumes no slot", async () => {
  const plan = await planPromise;

  await temporary(async dir => {
    await initialize(dir);

    const mock = mockDriver();

    mock.driver.prepare = () => {
      throw Error("SIMULATED_LOCAL_FAILURE");
    };

    await withBook(dir, false, async book => {
      await assert.rejects(
        advance(
          book, plan, PIN, COMMIT,
          "codex", 1, mock.driver
        )
      );

      const state = inspect(
        book, plan, PIN, COMMIT
      );

      assert.equal(state.blocked, null);
      assert.equal(state.entries.length, 0);

      assert.equal(book.events().length, 1);
    });
  });
});

test("L24 complete synthetic 336-slot replay", async () => {
  const plan = await planPromise;

  await temporary(async dir => {
    await initialize(dir);

    const mock = mockDriver();

    const run = async (
      book: Book,
      provider: "codex" | "grok",
      limit: number
    ) => advance(
      book,
      plan,
      PIN,
      COMMIT,
      provider,
      limit,
      mock.driver
    );

    await withBook(dir, false, async book => {
      const codex = await run(
        book,
        "codex",
        264
      );

      assert.equal(codex.entries.length, 264);

      assert.equal(
        usageTotals(codex.entries).grok.requests,
        0
      );

      for (const n of [1, 6, 12, 24, 48, 72]) {
        const state = await run(
          book,
          "grok",
          n
        );

        assert.equal(
          state.entries.length,
          264 + n
        );
      }
    });

    await withBook(dir, false, async book => {
      const state = inspect(
        book,
        plan,
        PIN,
        COMMIT
      );

      assert.equal(state.blocked, null);
      assert.equal(state.entries.length, 336);

      const usage = usageTotals(state.entries);

      assert.equal(usage.codex.requests, 264);
      assert.equal(usage.grok.requests, 72);

      assert.equal(
        usage.grok.reportedTotal,
        72 * 17066
      );

      const a = await replay(
        plan,
        state.header,
        state.entries
      );

      const b = await replay(
        plan,
        state.header,
        state.entries
      );

      assert.deepEqual(a, b);

      assert.equal(a.length, 288);

      assertJournalHead(
        state.header,

        state.entries,

        state.journalHead
      );

      assert.equal(
        book.events().length,

        1009
      );

      const reportA = await buildReport(
        plan,

        state.header,

        state.entries
      );

      const publicEvidence = {
        schemaVersion:
          "veriboard-p04a-evidence-v1",

        header: state.header,

        journalHead: state.journalHead,

        entries: state.entries,

        report: reportA,
      };

      const publicBytes = encoded(publicEvidence);

      publicText(publicBytes);

      assert(
        Buffer.byteLength(publicBytes, "utf8") <
          64 * 1024 * 1024,

        "P04A_SYNTHETIC_EVIDENCE_SIZE"
      );

      const restored = JSON.parse(
        publicBytes
      ) as typeof publicEvidence;

      assert.equal(
        encoded(restored),

        publicBytes
      );

      assertJournalHead(
        restored.header,

        restored.entries,

        restored.journalHead
      );

      verifyEntries(
        plan,

        restored.header,

        restored.entries
      );

      const reportB = await buildReport(
        plan,

        restored.header,

        restored.entries
      );

      assert.deepEqual(
        reportA,

        reportB,

        "P04A_FULL_STATISTICS_REPLAY"
      );

      assert.deepEqual(
        reportB,

        restored.report,

        "P04A_PUBLIC_STATISTICS_BINDING"
      );

      assert.equal(reportA.trials, 288);

      assert.equal(
        reportA.stats.full.clusters,
        24
      );

      assert.equal(
        reportA.stats.rules.clusters,
        24
      );

      assert.equal(
        reportA.stats.hard.clusters,
        8
      );

      for (const block of [
        reportA.stats.full,

        reportA.stats.rules,

        reportA.stats.hard,
      ]) {
        assert.equal(
          block.replicates,
          100000
        );

        assert.equal(
          block.seed,
          0x3d202612
        );

        assert.equal(
          Object.keys(block.report).length,
          10
        );
      }

      const task = reportA.stats.full.report
        .taskPass as Record<
          string,
          {
            raw?: [number, number];
            delta?: number | null;
          }
        >;

      assert.deepEqual(
        task.A!.raw,
        [0, 0]
      );

      assert.deepEqual(
        task.C!.raw,
        [20, 24]
      );

      assert.equal(
        task.D!.raw![1],
        72
      );

      assert.equal(
        task.E!.raw![1],
        72
      );

      assert.equal(
        task["E-D"]!.delta,
        0
      );

      const rulesTask = reportA.stats.rules.report
        .taskPass as Record<
          string,
          { raw: [number, number] }
        >;

      assert.deepEqual(
        rulesTask.C!.raw,

        [24, 24]
      );

      assert.equal(
        reportA.stats.budget.length,
        24
      );

      assert.equal(
        reportA.diagnostic.totals.pairs,
        72
      );

      assert.equal(
        reportA.diagnostic.totals.firstStageCorrect,

        reportA.diagnostic.totals.finalCorrect
      );

      assert.equal(
        reportA.diagnostic.totals.rescuedByBlindReview,
        0
      );

      assert.equal(
        reportA.diagnostic.totals.regressedAfterBlindReview,
        0
      );

      assert.equal(
        reportA.observedUsage.grok.retryEvents,
        null
      );

      assert.equal(
        reportA.observedUsage.codex.reportedTotal,
        null
      );

      assert.equal(
        reportA.disclosure.hardwareRelease,
        "HOLD"
      );

      console.log(JSON.stringify({
        fullStatisticsVerified: true,

        publicChainVerified: true,

        events: 1009,

        syntheticEvidenceBytes:
          Buffer.byteLength(publicBytes, "utf8"),

        syntheticEvidenceSha256:
          sha(publicBytes),

        bootstrapReplicates: 100000,

        externalModelCalls: 0,
      }));

      const tampered = structuredClone(
        state.entries
      );

      tampered[0]!.receipt.rawText += "x";

      assert.throws(() =>
        verifyEntries(
          plan,
          state.header,
          tampered
        )
      );

      const swapped = structuredClone(
        state.entries
      );

      [swapped[0], swapped[1]] =
        [swapped[1]!, swapped[0]!];

      assert.throws(() =>
        verifyEntries(
          plan,
          state.header,
          swapped
        )
      );

      const before = mock.calls.length;

      await run(book, "grok", 72);

      assert.equal(mock.calls.length, before);
    });

    assert.equal(mock.calls.length, 336);

    assert.equal(new Set(mock.calls).size, 336);

    assert.equal(mock.waits.length, 71);

    assert(mock.waits.every(ms => ms >= 1500));

    console.log(JSON.stringify({
      syntheticSlots: 336,
      syntheticTrials: 288,

      codex: 264,
      grok: 72,

      repeatedDispatches: 0,

      externalModelCalls: 0,
    }));
  });
});

test("L25 replacement and non-append SQL rejected", async () => {
  await temporary(async dir => {
    await initialize(dir);

    await withBook(dir, false, async book => {
      const before = book.events();

      assert.equal(before.length, 1);

      book.db.exec(
        "PRAGMA recursive_triggers = OFF"
      );

      assert.throws(
        () => book.db.exec(`
          INSERT OR REPLACE INTO events(
            seq,
            previous,
            payload,
            hash
          )
          SELECT
            seq,
            previous,
            payload,
            hash
          FROM events
          WHERE seq = 1
        `),

        /P04A_NOT_APPEND/
      );

      assert.throws(
        () => book.db.prepare(`
          INSERT INTO events(
            seq,
            previous,
            payload,
            hash
          )
          VALUES (?, ?, ?, ?)
        `).run(
          3,

          book.journalHead,

          "{}\n",

          "a".repeat(64)
        ),

        /P04A_NOT_APPEND/
      );

      assert.throws(
        () => book.db.prepare(`
          INSERT INTO events(
            seq,
            previous,
            payload,
            hash
          )
          VALUES (?, ?, ?, ?)
        `).run(
          2,

          "f".repeat(64),

          "{}\n",

          "b".repeat(64)
        ),

        /P04A_NOT_APPEND/
      );

      book.db.exec(
        "PRAGMA recursive_triggers = ON"
      );

      assert.deepEqual(
        book.events(),
        before
      );
    });
  });
});

test("L26 public journal reconstructs sealed prefix", async () => {
  const plan = await planPromise;

  await temporary(async dir => {
    await initialize(dir);

    const mock = mockDriver();

    await withBook(dir, false, async book => {
      const state = await advance(
        book,
        plan,
        PIN,
        COMMIT,
        "codex",
        6,
        mock.driver
      );

      assert.equal(
        rebuildJournalHead(
          state.header,
          state.entries
        ),

        state.journalHead
      );

      assert.throws(() =>
        assertJournalHead(
          state.header,

          state.entries,

          "f".repeat(64)
        )
      );

      const altered = structuredClone(
        state.entries
      );

      altered[0]!.receipt.rawText = "altered";

      altered[0]!.receipt.responseSha256 =
        sha("altered");

      assert.throws(() =>
        assertJournalHead(
          state.header,

          altered,

          state.journalHead
        )
      );

      const alteredHeader = {
        ...state.header,
        runId: randomUUID(),
      };

      assert.throws(() =>
        assertJournalHead(
          alteredHeader,

          state.entries,

          state.journalHead
        )
      );
    });
  });
});

test("L27 launcher drift rejected", () => {
  const header = initialHeader(
    PIN,

    COMMIT,

    LAUNCHERS,

    1_000_000
  );

  for (const provider of [
    "codex",
    "grok",
  ] as const) {
    const altered = structuredClone(header);

    altered.launchers[provider] =
      "f".repeat(64);

    assert.throws(
      () => checkHeader(altered),

      /P04A_UNREGISTERED_LAUNCHER/
    );
  }
});

test("L28 provider environment isolation", () => {
  const source = {
    PATH: "mock-path",
    SystemRoot: "mock-system",
    USERPROFILE: "mock-profile",

    CODEX_HOME: "mock-codex",

    XAI_API_KEY: "mock-xai",
    GROK_API_KEY: "mock-grok",
    OPENAI_API_KEY: "mock-openai",
    ANTHROPIC_API_KEY: "mock-anthropic",

    OPENAI_BASE_URL: "mock-base",
    NODE_OPTIONS: "mock-options",

    HTTPS_PROXY: "mock-proxy",

    VB_P04A_PROTOCOL_SHA: "mock-pin",
  };

  const grok = environment("grok", source);
  const codex = environment("codex", source);

  assert.equal(grok.PATH, source.PATH);

  assert.equal(
    grok.USERPROFILE,
    source.USERPROFILE
  );

  assert.equal(grok.CODEX_HOME, undefined);

  assert.equal(
    codex.CODEX_HOME,
    source.CODEX_HOME
  );

  for (const env of [grok, codex]) {
    for (const name of [
      "XAI_API_KEY",
      "GROK_API_KEY",
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "OPENAI_BASE_URL",
      "NODE_OPTIONS",
      "HTTPS_PROXY",
      "VB_P04A_PROTOCOL_SHA",
    ]) {
      assert.equal(env[name], undefined);
    }
  }

  assert.throws(() =>
    environment("grok", {
      PATH: "a",
      Path: "b",
    })
  );
});

test("L29 conflicting Grok identities rejected", async () => {
  const job = grokJob(await planPromise);

  const session = randomUUID();

  const mutations: Array<
    (v: Record<string, any>) => void
  > = [
    v => {
      v.model = "grok-4.6";
    },

    v => {
      v.model_id = "unregistered";
    },

    v => {
      v.reasoningEffort = "xhigh";
    },

    v => {
      v.stop_reason = "max_tokens";
    },

    v => {
      v.numTurns = 2;
    },

    v => {
      v.stopReason = "max_tokens";

      delete v.text;
      delete v.result;
    },
  ];

  for (const mutate of mutations) {
    const envelope = grokEnvelope(session);

    mutate(envelope);

    assert.throws(() =>
      decodeGrok(
        job,

        session,

        wire(JSON.stringify(envelope))
      )
    );
  }
});

test("L30 unavailable usage remains null", async () => {
  const empty = usageTotals([]);

  assert.equal(empty.grok.retryEvents, null);

  assert.equal(
    empty.codex.reportedTotal,
    null
  );

  assert.equal(
    empty.grok.retryEventCoverage,
    0
  );

  assert.equal(
    empty.codex.reportedTotalCoverage,
    0
  );
});

test("L31 abnormal CLI exits retain workspace", () => {
  const samples = [
    {
      exit: 0,
      signal: null,
      expected: "SUCCESS",
      retained: false,
    },

    {
      exit: 1,
      signal: null,
      expected: "NONZERO",
      retained: true,
    },

    {
      exit: 2,
      signal: null,
      expected: "NONZERO",
      retained: true,
    },

    {
      exit: -1,
      signal: null,
      expected: "NONZERO",
      retained: true,
    },

    {
      exit: null,
      signal: "SIGKILL",
      expected: "UNCERTAIN",
      retained: true,
    },

    {
      exit: null,
      signal: null,
      expected: "UNCERTAIN",
      retained: true,
    },

    {
      exit: 0,
      signal: "SIGTERM",
      expected: "UNCERTAIN",
      retained: true,
    },
  ] as const;

  for (const sample of samples) {
    let retained = false;

    const actual = observeCliClose(
      sample.exit,

      sample.signal,

      () => {
        retained = true;
      }
    );

    assert.equal(actual, sample.expected);

    assert.equal(retained, sample.retained);
  }
});

test("L32 conflicting Codex metadata rejected", async () => {
  const plan = await planPromise;

  const job = materialize(plan.slots[0]!);

  for (const metadata of [
    { model: "unexpected-model" },

    { model_id: "unexpected-model" },

    { modelId: "unexpected-model" },

    {
      model: CODEX_MODEL,
      model_id: "unexpected-model",
    },

    { reasoningEffort: "medium" },

    { reasoning_effort: "high" },

    { model_reasoning_effort: "xhigh" },

    {
      response: {
        model: "unexpected-model",
      },
    },

    {
      turn: {
        reasoningEffort: "low",
      },
    },
  ]) {
    assert.throws(
      () => fakeCodex(
        job,
        GOOD,
        metadata
      ),

      /P04A_CODEX_(?:MODEL|EFFORT)_CONFLICT/
    );
  }
});

test("L33 Codex echo and absent identity remain distinct", async () => {
  const plan = await planPromise;

  const job = materialize(plan.slots[0]!);

  const absent = fakeCodex(job);

  assert.equal(
    absent.identity,

    "explicit_cli_model_not_echoed"
  );

  assert.equal(
    absent.reportedModel,

    null
  );

  const echoed = fakeCodex(
    job,

    GOOD,

    {
      model: CODEX_MODEL,
      reasoning_effort: "ultra",
    }
  );

  assert.equal(
    echoed.identity,

    "codex_cli_model_echo"
  );

  assert.equal(
    echoed.reportedModel,

    CODEX_MODEL
  );

  verifyReceipt(job, null, echoed);

  assert.throws(() =>
    verifyReceipt(job, null, {
      ...echoed,

      reportedModel: null,
    })
  );

  assert.throws(() =>
    verifyReceipt(job, null, {
      ...absent,

      reportedModel: CODEX_MODEL,
    })
  );

  // 回答正文不参与 CLI 身份判定。
  const body = fakeCodex(
    job,

    JSON.stringify({
      model: "ordinary-response-data",
    })
  );

  assert.equal(
    body.reportedModel,

    null
  );
});

test("L34 cleanup requires a committed terminal receipt", async () => {
  const plan = await planPromise;

  assert.equal(
    cleanupAllowed(true, false, false),
    true
  );

  assert.equal(
    cleanupAllowed(true, true, false),
    false
  );

  assert.equal(
    cleanupAllowed(true, true, true),
    true
  );

  assert.equal(
    cleanupAllowed(false, true, true),
    false
  );

  for (const scenario of [
    "MISSING_TERMINAL",
    "BEFORE_SEAL",
    "INVALID_ANSWER_SEALED",
  ] as const) {
    await temporary(async dir => {
      await initialize(dir);

      const mock = mockDriver();

      let invoked = false;
      let cleanup = false;
      let closeCount = 0;

      let committed: boolean | undefined;

      mock.driver.prepare = job => ({
        async invoke() {
          invoked = true;

          if (scenario === "MISSING_TERMINAL") {
            return decodeCodex(
              job,

              wire(
                JSON.stringify({
                  type: "thread.started",

                  thread_id: randomUUID(),
                }),

                0
              )
            );
          }

          return fakeCodex(
            job,

            scenario === "INVALID_ANSWER_SEALED"
              ? "invalid model answer"
              : GOOD
          );
        },

        close(sealed) {
          closeCount++;

          committed = sealed;

          cleanup = cleanupAllowed(
            true,
            invoked,
            sealed
          );
        },
      });

      if (scenario === "BEFORE_SEAL") {
        mock.driver.fault = stage => {
          if (stage === "BEFORE_SEAL") {
            throw Error("SIMULATED_SEAL_FAILURE");
          }
        };
      }

      await withBook(dir, false, async book => {
        const execute = () => advance(
          book,
          plan,
          PIN,
          COMMIT,
          "codex",
          1,
          mock.driver
        );

        if (scenario === "INVALID_ANSWER_SEALED") {
          const state = await execute();

          assert.equal(state.entries.length, 1);
          assert.equal(state.blocked, null);

          assert.equal(
            state.entries[0]!.receipt.rawText,

            "invalid model answer"
          );

          assert.equal(committed, true);
          assert.equal(cleanup, true);
        } else {
          await assert.rejects(execute());

          const state = inspect(
            book,
            plan,
            PIN,
            COMMIT
          );

          assert.equal(state.entries.length, 0);

          assert.equal(
            state.blocked?.state,

            scenario === "MISSING_TERMINAL"
              ? "QUARANTINED"
              : "IN_DOUBT"
          );

          assert.equal(committed, false);
          assert.equal(cleanup, false);

          await assert.rejects(execute());
        }

        assert.equal(invoked, true);
        assert.equal(closeCount, 1);
      });
    });
  }
});

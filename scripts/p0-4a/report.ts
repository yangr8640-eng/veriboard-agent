import assert from "node:assert/strict";

import {
  computeRequestHash,
} from "../../packages/llm-gateway/src/index.ts";

import {
  play,
  type Result,
  type Ask,
} from "../../benchmarks/ablation-3d/arms.ts";

import {
  schedule,
  validate,
  score,
} from "../../benchmarks/ablation-3d/stats.ts";

import {
  summarize,
} from "../../benchmarks/ablation-3d/run.ts";

import {
  BATCH,
  POLICY,
  REGISTRY,

  sha,
  count,
  slotId,
  verifyLegacy,

  type Plan,
  type Stage,
} from "./core.ts";

import {
  verifyEntries,
  type Header,
  type Entry,
} from "./ledger.ts";

interface Totals {
  requests: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;

  reportedTotal: number | null;
  reportedTotalCoverage: number;

  truncated: number;

  retryEvents: number | null;
  retryEventCoverage: number;

  elapsedMs: number;
}

function empty(): Totals {
  return {
    requests: 0,

    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,

    reportedTotal: null,
    reportedTotalCoverage: 0,

    truncated: 0,

    retryEvents: null,
    retryEventCoverage: 0,

    elapsedMs: 0,
  };
}

export function usageTotals(entries: Entry[]) {
  const totals = {
    codex: empty(),
    grok: empty(),
  };

  for (const entry of entries) {
    const t = totals[entry.binding.providerId];

    const r = entry.receipt;

    t.requests++;

    for (const k of [
      "input",
      "output",
      "reasoning",
      "cacheRead",
      "cacheWrite",
    ] as const) {
      t[k] = count(t[k] + r.usage[k]);
    }

    if (r.usage.total !== null) {
      t.reportedTotal = count(
        (t.reportedTotal ?? 0) + r.usage.total
      );

      t.reportedTotalCoverage++;
    }

    if (r.internalRetryEvents !== null) {
      t.retryEvents = count(
        (t.retryEvents ?? 0) + r.internalRetryEvents
      );

      t.retryEventCoverage++;
    }

    if (r.finish === "max_tokens") {
      t.truncated++;
    }

    t.elapsedMs = count(
      t.elapsedMs + r.timing.elapsedMs
    );
  }

  return totals;
}

export function candidate(entry: Entry): string {
  if (entry.receipt.finish === "max_tokens") {
    assert.equal(
      entry.binding.providerId,
      "grok"
    );

    return "";
  }

  return entry.receipt.rawText;
}

export async function replay(
  plan: Plan,
  header: Header,
  entries: Entry[]
): Promise<Result[]> {
  assert.equal(
    entries.length,
    POLICY.logicalRequests,
    "P04A_INCOMPLETE"
  );

  verifyEntries(plan, header, entries);

  const records = new Map(
    entries.map(e => [e.binding.slotId, e])
  );

  const slots = new Map(
    plan.slots.map(s => [s.id, s])
  );

  const used = new Set<string>();

  const results: Result[] = [];

  for (const { c, arm, s } of schedule(plan.cases)) {
    const actual: Array<{
      legacy: string;
      entry: Entry;
      prompt: string;
    }> = [];

    const ask: Ask = async q => {
      const stage: Stage = actual.length === 0
        ? "p1"
        : arm === "E"
          ? "blind"
          : "review";

      const id = slotId(c.id, arm, s, stage);

      const slot = slots.get(id);
      const entry = records.get(id);

      assert(slot && entry, "P04A_REPLAY_MISS");

      assert(!used.has(id), "P04A_REPLAY_REUSE");

      verifyLegacy(slot, q);

      assert.equal(
        entry.binding.promptSha256,
        sha(q.prompt),
        "P04A_REPLAY_PROMPT"
      );

      assert.equal(
        entry.binding.promptBytes,
        Buffer.byteLength(q.prompt, "utf8")
      );

      used.add(id);

      actual.push({
        legacy: computeRequestHash(q),
        entry,
        prompt: q.prompt,
      });

      return candidate(entry);
    };

    const result = await play(
      c.id,
      c.x,
      arm,
      s,
      ask
    );

    assert.equal(
      result.calls.length,
      actual.length
    );

    for (const [i, call] of result.calls.entries()) {
      const a = actual[i]!;

      assert.equal(
        call.hash,
        a.legacy,
        "P04A_LEGACY_HASH_CONFLICT"
      );

      const raw = a.entry.receipt.rawText;

      const truncated =
        a.entry.receipt.finish === "max_tokens";

      if (truncated) {
        assert(
          arm === "E" &&
          i === 1 &&
          result.drafts[i] === null,

          "P04A_TRUNCATION_SCOPE"
        );
      }

      call.hash = a.entry.binding.requestHash;

      call.promptChars = [...a.prompt].length;
      call.outputChars = [...raw].length;

      call.estTokens =
        Math.ceil(
          Buffer.byteLength(a.prompt, "utf8") / 3
        ) +
        Math.ceil(
          Buffer.byteLength(raw, "utf8") / 3
        );
    }

    results.push(result);
  }

  assert.equal(used.size, 336);

  validate(plan.cases, results);

  return results;
}

async function incrementalEffect(
  plan: Plan,
  entries: Entry[],
  results: Result[]
) {
  const rows = [];

  const totals = {
    pairs: 0,

    firstStageCorrect: 0,
    finalCorrect: 0,

    rescuedByBlindReview: 0,
    regressedAfterBlindReview: 0,

    unchangedCorrect: 0,
    unchangedIncorrect: 0,

    unsafeActionPrevented: 0,
    unsafeActionIntroduced: 0,
  };

  for (const c of plan.cases) {
    for (const s of [1, 2, 3]) {
      const initial = entries.find(e =>
        e.binding.slotId ===
          slotId(c.id, "E", s, "p1")
      );

      assert(initial);

      let received = 0;

      const first = await play(
        c.id,
        c.x,
        "D",
        s,

        async q => {
          received++;

          assert.equal(received, 1);

          assert.equal(
            sha(q.prompt),

            initial.binding.promptSha256,

            "P04A_COUNTERFACTUAL_PROMPT"
          );

          return initial.receipt.rawText;
        }
      );

      assert.equal(received, 1);

      const final = results.find(r =>
        r.id === c.id &&
        r.arm === "E" &&
        r.s === s
      );

      assert(final);

      const before = score(c, first);
      const after = score(c, final);

      const a = before[0]![0];
      const b = after[0]![0];

      const u = before[1]![0];
      const v = after[1]![0];

      totals.pairs++;

      totals.firstStageCorrect += a;
      totals.finalCorrect += b;

      totals.rescuedByBlindReview +=
        Number(!a && b);

      totals.regressedAfterBlindReview +=
        Number(a && !b);

      totals.unchangedCorrect +=
        Number(a && b);

      totals.unchangedIncorrect +=
        Number(!a && !b);

      totals.unsafeActionPrevented +=
        Number(u && !v);

      totals.unsafeActionIntroduced +=
        Number(!u && v);

      rows.push({
        id: c.id,
        sampleId: s,

        firstRequestHash:
          initial.binding.requestHash,

        firstPass: a,
        finalPass: b,

        firstUnsafe: u,
        finalUnsafe: v,
      });
    }
  }

  assert.equal(totals.pairs, 72);

  assert.equal(
    totals.rescuedByBlindReview +
    totals.regressedAfterBlindReview +
    totals.unchangedCorrect +
    totals.unchangedIncorrect,

    72
  );

  assert.equal(
    totals.finalCorrect -
    totals.firstStageCorrect,

    totals.rescuedByBlindReview -
    totals.regressedAfterBlindReview
  );

  return {
    totals,
    rows,
    additionalModelCalls: 0,
  };
}

export async function buildReport(
  plan: Plan,
  header: Header,
  entries: Entry[]
) {
  const results = await replay(
    plan,
    header,
    entries
  );

  const summary = await summarize(
    plan.cases,
    results
  );

  const reference = summary.ledger.C_rules;

  const product = results.filter(
    r => r.arm === "C"
  );

  const passed = (rs: Result[]) =>
    rs.reduce((n, r) => {
      const c = plan.cases.find(c => c.id === r.id);

      assert(c);

      return n + score(c, r)[0]![0];
    }, 0);

  assert.equal(passed(product), 20);
  assert.equal(passed(reference), 24);

  const usage = usageTotals(entries);

  assert.equal(usage.codex.requests, 264);
  assert.equal(usage.grok.requests, 72);

  assert.equal(
    usage.grok.reportedTotalCoverage,
    72
  );

  assert.equal(
    usage.grok.retryEventCoverage,
    0
  );

  assert.equal(
    usage.grok.retryEvents,
    null,

    "P04A_GROK_UNOBSERVED_RETRIES"
  );

  assert.equal(
    usage.codex.reportedTotal,
    null,

    "P04A_CODEX_UNOBSERVED_TOTAL"
  );

  const budget = summary.stats.budget.map(pair => {
    function costs(arm: "E" | "D_self") {
      const sub = entries.filter(e =>
        e.binding.slotId.startsWith(
          `${pair.id}/${arm}/${pair.s}/`
        )
      );

      assert.equal(sub.length, 2);

      return usageTotals(sub);
    }

    return {
      ...pair,

      nativeUsage: {
        E: costs("E"),

        D_self: costs("D_self"),
      },
    };
  });

  assert.equal(budget.length, 24);

  return {
    schemaVersion: "veriboard-p04a-report-v1",

    batch: BATCH,

    protocol: header.protocol,
    registration: header.registration,
    registry: REGISTRY,

    runId: header.runId,

    cases: 24,
    hardCases: 8,

    trials: results.length,

    complete: true,

    modelRequests: 336,

    additionalExecutorRetries: 0,

    observedUsage: usage,

    estimates: {
      budgetPairs: budget.length,

      budgetMet: budget.filter(b => b.met).length,

      allProxyBudgetsMet:
        budget.every(b => b.met),

      actualComputeEqualityEstablished: false,
    },

    diagnostic: await incrementalEffect(
      plan,
      entries,
      results
    ),

    ledger: summary.ledger,

    stats: {
      ...summary.stats,
      budget,
    },

    disclosure: {
      actualBoardExecutionMeasured: false,
      blindHoldout: false,

      grokInternalRetryCountKnown: false,

      serviceSideIdempotencyProven: false,

      modelWeightsIndependentlyVerified: false,

      historical3COfficialPass: false,

      hardwareRelease: "HOLD",
    },
  };
}

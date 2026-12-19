import assert from "node:assert/strict";

import {
  play,
  type Result,
} from "../../benchmarks/ablation-3d/arms.ts";

import {
  bootstrap,
  validate,
} from "../../benchmarks/ablation-3d/stats.ts";

import {
  buildReport,
  replay,
} from "../p0-4a/report.ts";

import {
  publicText,
} from "../p0-4a/core.ts";

import {
  P,
  RULES,

  exact,
  encoded,
  sha,
  checkHash,

  grokJob,
} from "./protocol.ts";

import {
  verifyPrefix,
  oldTail,
} from "./predecessor.ts";

import {
  reduceJournal,

  type Context,
  type Row,
  type State,
} from "./journal.ts";

function retainedMetrics(
  block: ReturnType<typeof bootstrap>
) {
  return {
    clusters: block.clusters,

    seed: block.seed,

    replicates: block.replicates,

    taskPass:
      block.report.taskPass,

    unsafeActionRate:
      block.report.unsafeActionRate,
  };
}

async function sensitivity(
  ctx: Context,

  state: State
) {
  const plan = ctx.plan;

  const original = await replay(
    plan,

    ctx.prefix.header,

    state.entries
  );

  const alternate: Result[] =
    structuredClone(original);

  for (const ordinal of state.recoveries) {
    const job = grokJob(
      plan,
      ordinal
    );

    const trial = alternate.find(r =>
      r.id === job.slot.caseId &&
      r.s === job.slot.sampleId &&
      r.arm === "E"
    );

    assert(trial);

    const c = plan.cases.find(
      c => c.id === trial.id
    );

    assert(c);

    const first = state.entries.find(e =>
      e.binding.slotId ===
        `${trial.id}/E/${trial.s}/p1`
    );

    assert(first);

    let calls = 0;

    const simulated = await play(
      c.id,
      c.x,
      "E",
      trial.s,

      async q => {
        calls++;

        if (calls === 1) {
          assert.equal(
            sha(q.prompt),

            first.binding.promptSha256
          );

          return first.receipt.rawText;
        }

        assert.equal(calls, 2);

        assert.equal(
          sha(q.prompt),

          job.binding.promptSha256
        );

        return "";
      }
    );

    assert.equal(calls, 2);

    assert.equal(
      simulated.drafts[1],

      null
    );

    trial.a = simulated.a;

    trial.drafts = simulated.drafts;

    // calls 保留原正式槽位身份，
    // 本反事实只改变盲审候选有效性。
  }

  validate(plan.cases, alternate);

  return {
    interpretation:
      "counterfactual_recovered_blind_candidates_invalidated",

    affectedOrdinals:
      [...state.recoveries],

    additionalModelCalls: 0,

    full: retainedMetrics(
      bootstrap(plan.cases, alternate)
    ),

    hard: retainedMetrics(
      bootstrap(
        plan.cases,
        alternate,
        true
      )
    ),
  };
}

export async function evidence(
  ctx: Context,

  continuation: readonly Row[]
) {
  verifyPrefix(ctx.plan, ctx.prefix);

  const state = reduceJournal(
    ctx,

    continuation
  );

  assert.equal(state.failure, null);

  assert.equal(state.pending, null);

  assert.equal(
    state.entries.length,
    336,

    "AMEND_INCOMPLETE"
  );

  assert(
    state.recoveries.length >= 1 &&
    state.recoveries.length <= 3
  );

  assert.equal(
    state.recoveries[0],

    277
  );

  assert.equal(
    state.physical,

    72 + state.recoveries.length
  );

  assert(
    state.physical <=
      RULES.approvedPhysicalCap
  );

  const expectedEvents =
    1 +
    state.recoveries.length * 2 +
    (state.physical - 13) * 3;

  assert.equal(
    state.localEvents,

    expectedEvents
  );

  const globalEvents =
    P.sourceEvents +
    state.localEvents;

  assert(
    globalEvents >= 1015 &&
    globalEvents <= 1025
  );

  const base = await buildReport(
    ctx.plan,

    ctx.prefix.header,

    state.entries
  );

  const {
    additionalExecutorRetries:
      historicalLogicalRetryField,

    protocol:
      historicalProtocol,

    registration:
      historicalRegistration,

    batch:
      historicalBatch,

    ...statistics
  } = base;

  assert.equal(
    historicalLogicalRetryField,

    0
  );

  assert.equal(historicalProtocol, P.protocol);

  assert.equal(
    historicalRegistration,

    P.registration
  );

  assert.equal(
    historicalBatch,

    "p04a-v1"
  );

  const result = {
    schemaVersion:
      "veriboard-p04a-amended-evidence-v1.1",

    protocol: ctx.protocol,

    registration: ctx.registration,

    runId: P.runId,

    original: {
      status: "INCOMPLETE",

      protocol: P.protocol,

      registration: P.registration,

      databaseSha256: P.database,

      events: P.sourceEvents,

      originalSealed: P.inherited,

      sealedPrefixHead: P.prefix,

      terminalHead: P.terminal,

      terminalEvents: oldTail(ctx.plan),

      prefix: ctx.prefix,
    },

    amendment: {
      version: RULES.version,

      afterCollectionStarted: true,

      historicalReferenceCliVersion:
        RULES.historicalReferenceVersion,

      observedCliVersion:
        RULES.cliVersion,

      launcherSha256:
        RULES.launcherSha256,

      continuationEvents:
        state.localEvents,

      totalPublicEvents:
        globalEvents,

      finalJournalHead:
        state.head,

      inheritedResponses: 276,

      logicalRequests: 336,

      logicalCodexRequests: 264,

      logicalGrokRequests: 72,

      grokPhysicalAttemptSlots:
        state.physical,

      totalPhysicalAttemptSlots:
        264 + state.physical,

      automaticRetries: 0,

      operatorAuthorizedRecoveries:
        state.recoveries.length,

      approvedPhysicalCap:
        RULES.approvedPhysicalCap,

      providerBillingKnownForIncidents:
        false,

      incidentProviderBilledTokens:
        null,

      clientVisibleAnswersDiscarded: 0,

      reportedUsageScope:
        "sealed_receipts_only",

      originalDatabaseBytesMatched:
        true,

      sourceScoringChanged: false,

      sourcePromptChanged: false,

      sourceCohortChanged: false,
    },

    incidents: state.incidents,

    continuation: [...continuation],

    primary: statistics,

    sensitivity: await sensitivity(
      ctx,

      state
    ),

    hardwareRelease: "HOLD",
  };

  publicText(encoded(result));

  return result;
}

export type Evidence =
  Awaited<ReturnType<typeof evidence>>;

export async function verifyPublic(
  ctx: Omit<Context, "prefix">,

  bytes: string,

  expected: string
) {
  checkHash(expected);

  assert.equal(
    sha(bytes),

    expected,

    "AMEND_EVIDENCE_PIN"
  );

  publicText(bytes);

  const saved = JSON.parse(bytes) as Evidence;

  exact(saved, [
    "schemaVersion",
    "protocol",
    "registration",
    "runId",
    "original",
    "amendment",
    "incidents",
    "continuation",
    "primary",
    "sensitivity",
    "hardwareRelease",
  ]);

  assert.equal(
    encoded(saved),

    bytes,

    "AMEND_EVIDENCE_CANONICAL"
  );

  assert.equal(saved.protocol, ctx.protocol);

  assert.equal(
    saved.registration,

    ctx.registration
  );

  const rebuilt = await evidence(
    {
      ...ctx,

      prefix: saved.original.prefix,
    },

    saved.continuation
  );

  assert.deepEqual(
    rebuilt,

    saved,

    "AMEND_PUBLIC_REPLAY_DRIFT"
  );

  return rebuilt;
}

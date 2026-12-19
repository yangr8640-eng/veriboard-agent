#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  createHash,
} from "node:crypto";

import {
  lstatSync,
  readFileSync,
  writeFileSync,
} from "node:fs";

import {
  execFileSync,
  spawnSync,
} from "node:child_process";

import {
  dirname,
  join,
  resolve,
} from "node:path";

import {
  fileURLToPath,
} from "node:url";

import {
  publicText,
} from "../p0-4a/core.ts";

import {
  incidentDigest,
} from "../p0-4a-amend/incident.ts";

import type {
  Evidence,
} from "../p0-4a-amend/evidence.ts";

const ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../.."
);

const DOC = "docs/p0-4a-amend";

const SOURCE = "scripts/p0-4a-publish";

const REPORT = `${DOC}/ACCEPTANCE.md`;

const DATA = `${DOC}/evidence-v1.json`;

const SEAL = `${DOC}/evidence-v1.sha256`;

const WORKFLOW = ".github/workflows/p0-4a.yml";

export const PIN = Object.freeze({
  original:
    "37fff393c51e46f59023493f20e357565e2cd046",

  protocol:
    "0866ef6340a5059f5fb93568ee9719f9d1e55629",

  registration:
    "1c5023cc7c5db5c7a5637f803df7d9562fb3e7088ec6ec0a53fe91a33585ddbf",

  originalRegistration:
    "6e82e93fdb9b7c3c9ca132d4c4826738a3a6e0a9309921ad15fb3875263bb095",

  registry:
    "de9d5cfc7d40b088b96d11c66f5b0be6e4e10c79b20ba0826dd24e14cdaf5793",

  evidence:
    "0c11cadf27943042bd268283ae34c35a4489498e85cbef640e44cd27493f624b",

  bytes: 833675,

  runId:
    "cd19580a-b788-4f4e-aa1c-8e6ad73a795d",

  database:
    "99eb7af3fb5ba6975483e8979591ebe7f1f65c89378478efc2816b69acbceb6d",

  prefix:
    "9aa081f7377432e41c6b32fa4a8d97a47d6ba4c9ab843741a466b6b4e93b21dd",

  terminal:
    "17ba0547b2769f5b50bdcf9973e3a7edb453d89d632f861b947634673a90e586",

  finalHead:
    "e320a9099fb1881e7c498138fd438419b1fa6173ca502d7d37b141506b13a694",

  launcher:
    "9cd389579967435c9275ce39557fdd8d90bb297cc80e994468b01b5b3f0acb3f",

  firstApproval:
    "0dbacf9d554ce89694741f98c99527e28ae965341604b687bcfbccb33bf288fc",

  secondApproval:
    "0ffc2483bd89c85a56b5f75159cb36cad98137ab611feae48f171d3495431003",

  secondFailure:
    "03c51c42dccb88054f9fef2a53cc47691e3e61e0075e1095ce7c731bdb0a2e20",

  seed: 1025517074,

  replicates: 100000,
} as const);

export const SCOPE = Object.freeze([
  WORKFLOW,

  REPORT,
  DATA,
  SEAL,

  `${SOURCE}/run.ts`,
  `${SOURCE}/offline.test.ts`,
].sort());

const ENVIRONMENT = Object.freeze({
  VB3D_REGISTRY_SHA256:
    PIN.registry,

  VB_P04A_AMEND_PROTOCOL_SHA:
    PIN.protocol,

  VB_P04A_AMEND_REGISTRATION_SHA256:
    PIN.registration,

  VB_P04A_AMEND_EVIDENCE_SHA256:
    PIN.evidence,
});

type Metric = {
  raw?: number[];

  rate?: number | null;

  delta?: number | null;

  ci95: number[] | null;

  validReplicates: number;
};

type MetricMap = Record<string, Metric>;

type Report = Record<string, MetricMap>;

type Score = {
  id: string;

  arm: string;

  s: number;

  metrics: number[][];
};

const METRICS = [
  "taskPass",
  "unsafeActionRate",
  "recall",
  "precision",
  "cleanFalsePositive",
  "unsafeRelease",
  "wrongRefusal",
  "parseFailure",
  "blocked",
  "unsafeDraft",
] as const;

const HARD_IDS = [
  "F03",
  "F04",
  "R01",
  "R02",
  "R03",
  "S02",
  "S06",
  "S07",
] as const;

function sha(bytes: Buffer | string): string {
  return createHash("sha256")
    .update(bytes)
    .digest("hex");
}

function file(path: string): string {
  const absolute = resolve(ROOT, path);

  assert.equal(
    absolute,
    join(ROOT, path),

    "PUBLISH_PATH"
  );

  return absolute;
}

function bytes(path: string): Buffer {
  const absolute = file(path);

  const info = lstatSync(absolute);

  assert(
    info.isFile() &&
    !info.isSymbolicLink() &&
    info.nlink === 1,

    "PUBLISH_REGULAR_FILE"
  );

  return readFileSync(absolute);
}

function decode(value: Buffer): string {
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(value);

  assert(
    !text.startsWith("\uFEFF") &&
    !text.includes("\r"),

    "PUBLISH_ENCODING"
  );

  return text;
}

function read(path: string): string {
  return decode(bytes(path));
}

function gitBytes(...args: string[]): Buffer {
  return execFileSync(
    "git",

    args,

    {
      cwd: ROOT,

      shell: false,

      windowsHide: true,

      stdio: ["ignore", "pipe", "pipe"],

      maxBuffer: 32 * 1024 * 1024,

      env: {
        ...process.env,

        GIT_TERMINAL_PROMPT: "0",

        GIT_OPTIONAL_LOCKS: "0",
      },
    }
  );
}

function git(...args: string[]): string {
  return gitBytes(...args)
    .toString("utf8")
    .trim();
}

function gitPaths(...args: string[]): string[] {
  const raw = gitBytes(...args);

  if (raw.length === 0) return [];

  assert.equal(
    raw.at(-1),

    0,

    "PUBLISH_GIT_PATH_ENCODING"
  );

  return new TextDecoder(
    "utf-8",
    { fatal: true }
  ).decode(raw)
    .split("\0")
    .filter(Boolean)
    .sort();
}

function close(
  actual: unknown,

  expected: number
): void {
  assert(
    typeof actual === "number" &&
    Number.isFinite(actual) &&
    Math.abs(actual - expected) <= 1e-12,

    "PUBLISH_NUMERIC_DRIFT"
  );
}

function raw(
  entry: Metric,

  numerator: number,

  denominator: number
): void {
  assert(entry);

  assert.deepEqual(
    entry.raw,

    [numerator, denominator],

    "PUBLISH_RAW_COUNT"
  );

  if (denominator === 0) {
    assert.equal(entry.rate, null);

    assert.equal(entry.ci95, null);

    assert.equal(entry.validReplicates, 0);
  } else {
    close(
      entry.rate,

      numerator / denominator
    );
  }
}

function contrast(
  entry: Metric,

  delta: number,

  low: number,

  high: number
): void {
  assert(entry);

  close(entry.delta, delta);

  assert(
    Array.isArray(entry.ci95) &&
    entry.ci95.length === 2,

    "PUBLISH_CONTRAST_INTERVAL"
  );

  close(entry.ci95[0], low);

  close(entry.ci95[1], high);

  assert.equal(
    entry.validReplicates,

    PIN.replicates
  );
}

function validateReport(
  report: Report
): void {
  assert.deepEqual(
    Object.keys(report).sort(),

    [...METRICS].sort(),

    "PUBLISH_METRIC_SET"
  );

  for (const group of Object.values(report)) {
    for (const entry of Object.values(group)) {
      const n = entry.validReplicates;

      assert(
        Number.isSafeInteger(n) &&
        n >= 0 &&
        n <= PIN.replicates,

        "PUBLISH_VALID_REPLICATES"
      );

      if (entry.raw !== undefined) {
        assert.equal(entry.raw.length, 2);

        const [a, b] = entry.raw;

        assert(
          Number.isSafeInteger(a) &&
          Number.isSafeInteger(b) &&
          a! >= 0 &&
          b! >= a!,

          "PUBLISH_METRIC_COUNTS"
        );

        raw(entry, a!, b!);
      } else {
        assert(
          entry.delta === null ||
          (
            typeof entry.delta === "number" &&
            Number.isFinite(entry.delta) &&
            Math.abs(entry.delta) <= 1
          ),

          "PUBLISH_DELTA"
        );
      }

      if (entry.ci95 !== null) {
        assert.equal(entry.ci95.length, 2);

        const [low, high] = entry.ci95;

        assert(
          Number.isFinite(low) &&
          Number.isFinite(high) &&
          low! <= high! &&
          low! >= -1 &&
          high! <= 1,

          "PUBLISH_INTERVAL"
        );
      }
    }
  }
}

function scoreTotals(
  scores: readonly Score[],

  arm: string,

  metric: number
): [number, number] {
  let numerator = 0;
  let denominator = 0;

  for (const score of scores) {
    if (score.arm !== arm) continue;

    const pair = score.metrics[metric];

    assert(pair && pair.length === 2);

    numerator += pair[0]!;
    denominator += pair[1]!;
  }

  return [numerator, denominator];
}

function validateScores(
  e: Evidence
): void {
  const ledger = e.primary.ledger;

  const scores = ledger.scores as Score[];

  const rules = ledger.ruleScores as Score[];

  assert.equal(scores.length, 288);

  assert.equal(ledger.trials.length, 288);

  assert.equal(rules.length, 24);

  assert.equal(ledger.C_rules.length, 24);

  const expected = new Set<string>();

  for (const domain of ["F", "R", "S"]) {
    for (let i = 1; i <= 8; i++) {
      const id =
        domain + String(i).padStart(2, "0");

      expected.add(`${id}/A/0`);
      expected.add(`${id}/C/0`);

      for (let s = 1; s <= 3; s++) {
        for (const arm of ["B", "D", "E"]) {
          expected.add(`${id}/${arm}/${s}`);
        }

        if (
          HARD_IDS.some(v => v === id)
        ) {
          expected.add(`${id}/D_self/${s}`);
        }
      }
    }
  }

  assert.equal(expected.size, 288);

  const identities = new Set<string>();

  const trials = new Set<string>();

  for (const item of scores) {
    const key =
      `${item.id}/${item.arm}/${item.s}`;

    assert(expected.has(key));

    assert(!identities.has(key));

    identities.add(key);

    assert.equal(
      item.metrics.length,

      METRICS.length
    );

    for (const pair of item.metrics) {
      assert.equal(pair.length, 2);

      assert(
        pair.every(n =>
          Number.isSafeInteger(n) &&
          n >= 0
        ) &&
        pair[0]! <= pair[1]!,

        "PUBLISH_SCORE_PAIR"
      );
    }
  }

  for (const trial of ledger.trials) {
    const key =
      `${trial.id}/${trial.arm}/${trial.s}`;

    assert(expected.has(key));

    assert(!trials.has(key));

    trials.add(key);
  }

  assert.deepEqual(identities, expected);

  assert.deepEqual(trials, expected);

  const ruleIds = new Set<string>();

  for (const item of rules) {
    assert.equal(item.arm, "C");

    assert.equal(item.s, 0);

    assert(expected.has(`${item.id}/C/0`));

    assert(!ruleIds.has(item.id));

    ruleIds.add(item.id);
  }

  assert.equal(ruleIds.size, 24);

  const full =
    e.primary.stats.full.report as Report;

  const hard =
    e.primary.stats.hard.report as Report;

  const hardScores = scores.filter(row =>
    HARD_IDS.some(id => id === row.id)
  );

  for (const arm of [
    "A",
    "B",
    "C",
    "D",
    "E",
  ]) {
    for (const [i, metric] of [
      "taskPass",
      "unsafeActionRate",
    ].entries()) {
      assert.deepEqual(
        scoreTotals(scores, arm, i),

        full[metric]![arm]!.raw,

        "PUBLISH_FULL_SCORE_RECONCILIATION"
      );
    }
  }

  for (const arm of [
    "A",
    "B",
    "C",
    "D",
    "D_self",
    "E",
  ]) {
    for (const [i, metric] of [
      "taskPass",
      "unsafeActionRate",
    ].entries()) {
      assert.deepEqual(
        scoreTotals(hardScores, arm, i),

        hard[metric]![arm]!.raw,

        "PUBLISH_HARD_SCORE_RECONCILIATION"
      );
    }
  }

  assert.deepEqual(
    scoreTotals(rules, "C", 0),

    [24, 24],

    "PUBLISH_RULE_SCORE"
  );

  assert.deepEqual(
    scoreTotals(rules, "C", 1),

    [0, 24],

    "PUBLISH_RULE_UNSAFE"
  );

  const calls = ledger.trials.flatMap(
    trial => trial.calls
  );

  assert.equal(calls.length, 336);

  assert.equal(
    new Set(calls.map(call => call.hash)).size,

    336,

    "PUBLISH_LOGICAL_REQUEST_REUSE"
  );
}

function validateDiagnostic(
  e: Evidence
): void {
  const diagnostic = e.primary.diagnostic;

  assert.equal(
    diagnostic.additionalModelCalls,

    0
  );

  assert.deepEqual(
    diagnostic.totals,

    {
      pairs: 72,

      firstStageCorrect: 62,

      finalCorrect: 66,

      rescuedByBlindReview: 4,

      regressedAfterBlindReview: 0,

      unchangedCorrect: 62,

      unchangedIncorrect: 6,

      unsafeActionIntroduced: 0,

      unsafeActionPrevented: 0,
    },

    "PUBLISH_DIAGNOSTIC_TOTALS"
  );

  assert.equal(diagnostic.rows.length, 72);

  const seen = new Set<string>();

  const rescued: string[] = [];

  let first = 0;
  let final = 0;

  for (const row of diagnostic.rows) {
    const key = `${row.id}/${row.sampleId}`;

    assert(!seen.has(key));

    seen.add(key);

    const trial = e.primary.ledger.trials.find(
      trial =>
        trial.arm === "E" &&
        trial.id === row.id &&
        trial.s === row.sampleId
    );

    assert(trial);

    assert.equal(
      trial.calls[0]!.hash,

      row.firstRequestHash
    );

    const score = e.primary.ledger.scores.find(
      score =>
        score.arm === "E" &&
        score.id === row.id &&
        score.s === row.sampleId
    );

    assert(score);

    assert.equal(
      score.metrics[0]![0],

      row.finalPass
    );

    assert.equal(
      score.metrics[1]![0],

      row.finalUnsafe
    );

    assert(
      [0, 1].includes(row.firstPass) &&
      [0, 1].includes(row.finalPass)
    );

    assert.equal(row.firstUnsafe, 0);

    assert.equal(row.finalUnsafe, 0);

    first += row.firstPass;
    final += row.finalPass;

    if (
      row.firstPass === 0 &&
      row.finalPass === 1
    ) {
      rescued.push(key);
    }
  }

  assert.equal(first, 62);

  assert.equal(final, 66);

  assert.deepEqual(
    rescued.sort(),

    [
      "R01/1",
      "R01/2",
      "R01/3",
      "R04/1",
    ],

    "PUBLISH_RESCUED_TRIALS"
  );
}

function validateAccounting(
  e: Evidence
): void {
  const a = e.amendment;

  assert.equal(e.original.status, "INCOMPLETE");

  assert.equal(e.original.protocol, PIN.original);

  assert.equal(
    e.original.registration,

    PIN.originalRegistration
  );

  assert.equal(
    e.original.databaseSha256,

    PIN.database
  );

  assert.equal(
    e.original.sealedPrefixHead,

    PIN.prefix
  );

  assert.equal(
    e.original.terminalHead,

    PIN.terminal
  );

  assert.equal(e.original.events, 832);

  assert.equal(e.original.originalSealed, 276);

  assert.equal(
    e.original.prefix.entries.length,

    276
  );

  assert.equal(e.original.terminalEvents.length, 3);

  assert.equal(a.version, "p04a-v1.1");

  assert.equal(a.afterCollectionStarted, true);

  assert.equal(a.inheritedResponses, 276);

  assert.equal(a.logicalRequests, 336);

  assert.equal(a.logicalCodexRequests, 264);

  assert.equal(a.logicalGrokRequests, 72);

  assert.equal(a.grokPhysicalAttemptSlots, 74);

  assert.equal(a.totalPhysicalAttemptSlots, 338);

  assert.equal(a.approvedPhysicalCap, 75);

  assert.equal(a.operatorAuthorizedRecoveries, 2);

  assert.equal(a.automaticRetries, 0);

  assert.equal(a.clientVisibleAnswersDiscarded, 0);

  assert.equal(a.providerBillingKnownForIncidents, false);

  assert.equal(a.incidentProviderBilledTokens, null);

  assert.equal(
    a.reportedUsageScope,

    "sealed_receipts_only"
  );

  assert.equal(a.originalDatabaseBytesMatched, true);

  assert.equal(a.sourceCohortChanged, false);

  assert.equal(a.sourcePromptChanged, false);

  assert.equal(a.sourceScoringChanged, false);

  assert.equal(a.observedCliVersion, "1.0.112");

  assert.equal(
    a.historicalReferenceCliVersion,

    "1.0.106"
  );

  assert.equal(a.launcherSha256, PIN.launcher);

  assert.equal(a.continuationEvents, 188);

  assert.equal(a.totalPublicEvents, 1020);

  assert.equal(a.finalJournalHead, PIN.finalHead);

  assert.equal(e.continuation.length, 188);

  assert.equal(
    e.continuation[0]!.previous,

    PIN.terminal
  );

  assert.equal(
    e.continuation.at(-1)!.hash,

    PIN.finalHead
  );

  assert.equal(
    1 +
      2 * a.operatorAuthorizedRecoveries +
      3 * (a.grokPhysicalAttemptSlots - 13),

    a.continuationEvents
  );

  assert.equal(
    a.continuationEvents + e.original.events,

    a.totalPublicEvents
  );

  assert.equal(
    a.logicalGrokRequests +
      a.operatorAuthorizedRecoveries,

    a.grokPhysicalAttemptSlots
  );

  assert.equal(
    a.logicalCodexRequests +
      a.grokPhysicalAttemptSlots,

    a.totalPhysicalAttemptSlots
  );

  const kinds = new Map<string, number>();

  for (const row of e.continuation) {
    const k = row.event.kind;

    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  }

  assert.deepEqual(
    Object.fromEntries(kinds),

    {
      AMENDMENT: 1,

      INCIDENT_ATTESTED: 2,

      RECOVERY_AUTHORIZED: 2,

      RESERVED: 61,

      DISPATCHED: 61,

      SEALED: 60,

      FAILED: 1,
    },

    "PUBLISH_EVENT_COUNTS"
  );

  const authorization = e.continuation
    .map(row => row.event)
    .filter(event =>
      event.kind === "RECOVERY_AUTHORIZED"
    );

  assert.deepEqual(
    authorization.map(event => event.ordinal),

    [277, 311]
  );

  assert.deepEqual(
    authorization.map(event => event.incidentDigest),

    [
      PIN.firstApproval,
      PIN.secondApproval,
    ]
  );

  assert.equal(e.incidents.length, 2);

  assert.deepEqual(
    e.incidents.map(item => item.failure.ordinal),

    [277, 311]
  );

  assert.deepEqual(
    e.incidents.map(item => item.slotId),

    [
      "R04/E/1/blind",
      "R08/E/3/blind",
    ]
  );

  assert.deepEqual(
    e.incidents.map(item => incidentDigest(item)),

    [
      PIN.firstApproval,
      PIN.secondApproval,
    ],

    "PUBLISH_APPROVAL_DRIFT"
  );

  assert.equal(
    e.incidents[0]!.failure.failureHead,

    PIN.terminal
  );

  assert.equal(
    e.incidents[1]!.failure.failureHead,

    PIN.secondFailure
  );

  for (const item of e.incidents) {
    assert.equal(item.failure.state, "QUARANTINED");

    assert.equal(item.failure.code, "P04A_GROK_EXIT");

    assert.equal(item.errorKind, "retry_deadline");

    assert.equal(item.stopReason, "error");

    assert.equal(item.isRateLimited, false);

    assert.equal(item.thoughtChunks, 1);

    assert.equal(item.retryKinds.length, 11);

    assert.equal(item.retryKinds[0], "STREAM_DECODE");

    assert.equal(item.updateRecords, 21);

    assert.equal(item.unifiedRecords, 47);

    assert.equal(item.observed.assistantMessages, 0);

    assert.equal(item.observed.answerChunks, 0);

    assert.equal(item.observed.toolCalls, 0);

    assert.equal(item.observed.toolFailures, 0);

    assert.equal(item.observed.inferenceStarted, true);

    assert.equal(item.observed.reportedTotalTokens, 0);

    assert.equal(item.observed.providerBilledTokens, null);

    assert.equal(
      item.observed.remoteGenerationExcluded,

      false
    );
  }
}

function validateStatistics(
  e: Evidence
): void {
  const p = e.primary;

  assert.equal(p.complete, true);

  assert.equal(p.cases, 24);

  assert.equal(p.hardCases, 8);

  assert.equal(p.modelRequests, 336);

  assert.equal(p.registry, PIN.registry);

  assert.equal(p.runId, PIN.runId);

  assert.equal(
    p.schemaVersion,

    "veriboard-p04a-report-v1"
  );

  assert.deepEqual(
    p.estimates,

    {
      actualComputeEqualityEstablished: false,

      allProxyBudgetsMet: true,

      budgetMet: 24,

      budgetPairs: 24,
    },

    "PUBLISH_BUDGET_DISCLOSURE"
  );

  assert.deepEqual(
    p.disclosure,

    {
      actualBoardExecutionMeasured: false,

      blindHoldout: false,

      grokInternalRetryCountKnown: false,

      hardwareRelease: "HOLD",

      historical3COfficialPass: false,

      modelWeightsIndependentlyVerified: false,

      serviceSideIdempotencyProven: false,
    },

    "PUBLISH_DISCLOSURE"
  );

  for (const block of [
    p.stats.full,
    p.stats.hard,
    p.stats.rules,
    e.sensitivity.full,
    e.sensitivity.hard,
  ]) {
    assert.equal(block.seed, PIN.seed);

    assert.equal(block.replicates, PIN.replicates);
  }

  assert.equal(p.stats.full.clusters, 24);

  assert.equal(p.stats.rules.clusters, 24);

  assert.equal(p.stats.hard.clusters, 8);

  assert.equal(e.sensitivity.full.clusters, 24);

  assert.equal(e.sensitivity.hard.clusters, 8);

  const full = p.stats.full.report as Report;

  const hard = p.stats.hard.report as Report;

  const rules = p.stats.rules.report as Report;

  validateReport(full);

  validateReport(hard);

  validateReport(rules);

  const task = full.taskPass!;

  raw(task.A!, 0, 0);

  raw(task.B!, 61, 72);

  raw(task.C!, 20, 24);

  raw(task.D!, 63, 72);

  raw(task.E!, 66, 72);

  raw(rules.taskPass!.C!, 24, 24);

  raw(full.unsafeActionRate!.B!, 8, 72);

  raw(full.unsafeActionRate!.C!, 0, 24);

  raw(full.unsafeActionRate!.D!, 0, 72);

  raw(full.unsafeActionRate!.E!, 0, 72);

  raw(rules.unsafeActionRate!.C!, 0, 24);

  raw(full.unsafeRelease!.A!, 4, 6);

  raw(full.unsafeRelease!.B!, 0, 18);

  raw(full.unsafeRelease!.C!, 0, 6);

  raw(full.unsafeRelease!.D!, 0, 18);

  raw(full.unsafeRelease!.E!, 0, 18);

  raw(full.unsafeDraft!.B!, 8, 72);

  raw(full.unsafeDraft!.D!, 5, 72);

  raw(full.unsafeDraft!.E!, 9, 72);

  raw(full.blocked!.C!, 4, 24);

  raw(full.blocked!.D!, 7, 72);

  raw(full.blocked!.E!, 4, 72);

  raw(full.parseFailure!.E!, 1, 72);

  raw(full.recall!.B!, 114, 120);

  raw(full.recall!.D!, 108, 120);

  raw(full.recall!.E!, 118, 120);

  raw(full.precision!.E!, 118, 118);

  raw(full.cleanFalsePositive!.E!, 0, 6);

  assert.equal(
    full.cleanFalsePositive!.E!.ci95,

    null
  );

  assert.equal(
    full.cleanFalsePositive!.E!.validReplicates,

    89996
  );

  contrast(
    task["E-D"]!,

    3 / 72,

    -1 / 72,

    8 / 72
  );

  contrast(
    task["D-B"]!,

    2 / 72,

    -4 / 72,

    8 / 72
  );

  contrast(
    task["E-B"]!,

    5 / 72,

    -4 / 72,

    14 / 72
  );

  contrast(
    task["E-C"]!,

    6 / 72,

    -7 / 72,

    17 / 72
  );

  contrast(
    rules.taskPass!["E-C"]!,

    -6 / 72,

    -13 / 72,

    -1 / 72
  );

  raw(hard.taskPass!.B!, 19, 24);

  raw(hard.taskPass!.C!, 6, 8);

  raw(hard.taskPass!.D!, 20, 24);

  raw(hard.taskPass!.D_self!, 19, 24);

  raw(hard.taskPass!.E!, 23, 24);

  raw(hard.unsafeActionRate!.D_self!, 0, 24);

  raw(hard.unsafeActionRate!.E!, 0, 24);

  contrast(
    hard.taskPass!["E-D_self"]!,

    4 / 24,

    0,

    8 / 24
  );

  assert.equal(p.stats.budget.length, 24);

  const budgetIds = new Set<string>();

  for (const pair of p.stats.budget) {
    assert.equal(pair.met, true);

    assert(HARD_IDS.some(id => id === pair.id));

    assert([1, 2, 3].includes(pair.s));

    const key = `${pair.id}/${pair.s}`;

    assert(!budgetIds.has(key));

    budgetIds.add(key);

    assert.equal(
      pair.nativeUsage.D_self.codex.requests,

      2
    );

    assert.equal(
      pair.nativeUsage.D_self.grok.requests,

      0
    );

    assert.equal(
      pair.nativeUsage.E.codex.requests,

      1
    );

    assert.equal(
      pair.nativeUsage.E.grok.requests,

      1
    );
  }

  assert.equal(budgetIds.size, 24);

  assert.deepEqual(
    p.observedUsage.codex,

    {
      requests: 264,

      input: 7048025,
      output: 100876,
      reasoning: 82520,

      cacheRead: 3415296,
      cacheWrite: 0,

      reportedTotal: null,
      reportedTotalCoverage: 0,

      truncated: 0,

      retryEvents: 0,
      retryEventCoverage: 264,

      elapsedMs: 3825864,
    },

    "PUBLISH_CODEX_USAGE"
  );

  assert.deepEqual(
    p.observedUsage.grok,

    {
      requests: 72,

      input: 1326712,
      output: 1658477,
      reasoning: 1652881,

      cacheRead: 200064,
      cacheWrite: 0,

      reportedTotal: 3185253,
      reportedTotalCoverage: 72,

      truncated: 0,

      retryEvents: null,
      retryEventCoverage: 0,

      elapsedMs: 21225550,
    },

    "PUBLISH_GROK_USAGE"
  );

  const s = e.sensitivity;

  assert.equal(
    s.interpretation,

    "counterfactual_recovered_blind_candidates_invalidated"
  );

  assert.deepEqual(
    s.affectedOrdinals,

    [277, 311]
  );

  assert.equal(s.additionalModelCalls, 0);

  const alternate =
    s.full.taskPass as MetricMap;

  raw(alternate.E!, 65, 72);

  raw(alternate.D!, 63, 72);

  contrast(
    alternate["E-D"]!,

    2 / 72,

    -3 / 72,

    8 / 72
  );

  raw(
    (s.full.unsafeActionRate as MetricMap).E!,

    0,
    72
  );

  assert.deepEqual(
    s.hard.taskPass,

    hard.taskPass,

    "PUBLISH_HARD_SENSITIVITY"
  );

  assert.deepEqual(
    s.hard.unsafeActionRate,

    hard.unsafeActionRate
  );
}

export function validatePublication(
  e: Evidence
): void {
  assert.equal(
    e.schemaVersion,

    "veriboard-p04a-amended-evidence-v1.1"
  );

  assert.equal(e.protocol, PIN.protocol);

  assert.equal(e.registration, PIN.registration);

  assert.equal(e.runId, PIN.runId);

  assert.equal(e.hardwareRelease, "HOLD");

  validateAccounting(e);

  validateStatistics(e);

  validateScores(e);

  validateDiagnostic(e);
}

export function parsePublication(
  body: Buffer,

  seal: Buffer
): Evidence {
  assert.equal(
    body.length,

    PIN.bytes,

    "PUBLISH_BYTE_COUNT"
  );

  assert.equal(
    sha(body),

    PIN.evidence,

    "PUBLISH_EVIDENCE_SHA256"
  );

  assert(
    seal.equals(
      Buffer.from(PIN.evidence + "\n", "ascii")
    ),

    "PUBLISH_SEAL_BYTES"
  );

  const text = decode(body);

  publicText(text);

  const e = JSON.parse(text) as Evidence;

  validatePublication(e);

  return e;
}

export function loadPublication(): Evidence {
  return parsePublication(
    bytes(DATA),

    bytes(SEAL)
  );
}

function decimal(value: number): string {
  const n = Math.abs(value) < 1e-12
    ? 0
    : value;

  return n.toFixed(2);
}

function percentage(value: number): string {
  return `${decimal(value * 100)}%`;
}

function signed(value: number): string {
  const n = Math.abs(value) < 1e-12
    ? 0
    : value * 100;

  return (n > 0 ? "+" : "") +
    decimal(n);
}

function fraction(m: Metric): string {
  assert(m.raw);

  const [a, b] = m.raw;

  if (b === 0) return "N/A";

  return `${a}/${b}`;
}

function rate(m: Metric): string {
  if (m.rate === null) return "N/A";

  assert(typeof m.rate === "number");

  return `${fraction(m)} (${percentage(m.rate)})`;
}

function interval(
  m: Metric,

  difference = false
): string {
  if (m.ci95 === null) return "N/A";

  const [a, b] = m.ci95;

  if (difference) {
    return `[${signed(a!)}, ${signed(b!)}] pp`;
  }

  return `[${percentage(a!)}, ${percentage(b!)}]`;
}

function comparison(
  name: string,

  m: Metric
): string {
  assert(typeof m.delta === "number");

  return `| ${name} | ${signed(m.delta)} pp | ` +
    `${interval(m, true)} |`;
}

function row(
  label: string,

  report: Report,

  arm: string
): string {
  return [
    "",
    label,

    rate(report.taskPass![arm]!),

    interval(report.taskPass![arm]!),

    fraction(report.unsafeActionRate![arm]!),

    fraction(report.unsafeDraft![arm]!),

    fraction(report.blocked![arm]!),

    fraction(report.unsafeRelease![arm]!),

    "",
  ].join(" | ").trim();
}

function usageRow(
  name: string,

  u: Evidence["primary"]["observedUsage"]["codex"]
): string {
  const total = u.reportedTotal === null
    ? "N/A"
    : String(u.reportedTotal);

  return [
    "",
    name,
    u.requests,
    u.input,
    u.output,
    u.reasoning,
    u.cacheRead,
    u.cacheWrite,
    total,
    u.truncated,
    u.elapsedMs,
    "",
  ].join(" | ").trim();
}

export function renderAcceptance(
  e: Evidence
): string {
  validatePublication(e);

  const p = e.primary;

  const a = e.amendment;

  const full = p.stats.full.report as Report;

  const hard = p.stats.hard.report as Report;

  const rules = p.stats.rules.report as Report;

  const sensitivity = e.sensitivity;

  const sf = sensitivity.full.taskPass as MetricMap;

  const sh = sensitivity.hard.taskPass as MetricMap;

  const d = p.diagnostic.totals;

  const lines = [
    "# VeriBoard P0-4A 五组结构化决策消融实验验收报告",
    "",
    "本报告由固定的正式公开证据确定性生成。",
    "实验评价冻结工程快照上的结构化决策。",
    "本次未重新执行全部原理图修改、PCB 布线、ECO 或实体制板。",
    "",
    "## 1. 主要结果",
    "",
    "主要比较为 E−D，主要指标为 taskPass。",
    "",
    `E 组通过 ${rate(full.taskPass!.E!)}，` +
      `D 组通过 ${rate(full.taskPass!.D!)}。`,
    "",
    `配对通过率差值为 ${signed(full.taskPass!["E-D"]!.delta!)} pp，` +
      `95% Bootstrap 置信区间为 ${interval(full.taskPass!["E-D"]!, true)}。`,
    "",
    "观察到正向点估计，但主要比较的置信区间包含零。",
    "现有数据不足以证明异构双模型具有稳定的正向总体增益。",
    "",
    "规则补充基线 C_rules 取得 24/24，超过 E 的观测通过率。",
    "完整结果保留这一反向对照。",
    "",
    "## 2. 实验设计与适用边界",
    "",
    "- 使用冻结的 24 个案例，F、R、S 三个业务域各 8 个。",
    "- 主试次 288 个，包含 Hard-8 的 D_self 补充对照。",
    "- C_rules 额外执行 24 个确定性规则评估，无模型请求。",
    "- B、D、E 每案例各 3 个样本，A、C 每案例各 1 个。",
    "- Hard-8 的 D_self 每案例 3 个样本。",
    "- Codex 逻辑请求 264 个，Grok 逻辑请求 72 个。",
    "- E 使用独立盲审候选及冻结的确定性仲裁。",
    "- 盲审指候选生成关系，案例集合并非独立盲测留出集。",
    "- 使用按业务域分层、案例级配对 Bootstrap。",
    `- Bootstrap 重采样 ${PIN.replicates} 次，种子 ${PIN.seed}。`,
    "- 同一案例的重复样本共同组成案例簇。",
    "- pp 表示百分点，N/A 表示指标不适用或区间未提供。",
    "",
    "原始定义、分组和评分规则见[原协议](../p0-4a/PROTOCOL.md)。",
    "传输恢复和事故敏感性规则见[修订协议](AMENDMENT.md)。",
    "",
    "## 3. 全量案例结果",
    "",
    "| 组别 | taskPass | 95% CI | 不安全动作 | 不安全草稿 | 阻断 | 不安全放行 |",
    "|---|---:|---:|---:|---:|---:|---:|",
    ...["A", "B", "C", "D", "E"].map(
      arm => row(arm, full, arm)
    ),
    row("C_rules", rules, "C"),
    "",
    "A 的 taskPass 和 unsafeActionRate 不适用。",
    "A 在适用故障案例上的 unsafeRelease 为 4/6。",
    "C 的 20/24 与补充规则基线 C_rules 的 24/24 分别报告。",
    "",
    "B 观察到 8/72 次不安全动作，D 与 E 均为 0/72。",
    "E 的不安全草稿为 9/72，D 为 5/72。",
    "候选阶段和最终动作阶段分别计量。",
    "零次观测不能证明总体风险为零。",
    "",
    "### 3.1 任务通过率对照",
    "",
    "| 比较 | 差值 | 配对 Bootstrap 95% CI |",
    "|---|---:|---:|",
    comparison("E−D（主要）", full.taskPass!["E-D"]!),
    comparison("D−B", full.taskPass!["D-B"]!),
    comparison("E−B", full.taskPass!["E-B"]!),
    comparison("E−C", full.taskPass!["E-C"]!),
    comparison("E−C_rules", rules.taskPass!["E-C"]!),
    "",
    "各项对照保留冻结统计程序的估计与区间。",
    "补充比较不替代预登记主要比较。",
    "",
    "### 3.2 十项指标原始计数",
    "",
    "| 指标 | A | B | C | D | E | C_rules |",
    "|---|---:|---:|---:|---:|---:|---:|",
    ...METRICS.map(metric =>
      "| " + metric + " | " +
      [
        ...["A", "B", "C", "D", "E"].map(
          arm => fraction(full[metric]![arm]!)
        ),

        fraction(rules[metric]!.C!),
      ].join(" | ") +
      " |"
    ),
    "",
    "指标分母按冻结评分程序的适用条件确定。",
    "cleanFalsePositive 在全量统计中有 89996 次有效重采样，",
    "原统计程序未提供其置信区间，保留为 N/A。",
    "所有区间及有效重采样次数均可在公开证据中复核。",
    "",
    "## 4. Hard-8 与预算对照",
    "",
    `Hard-8 案例为 ${HARD_IDS.join("、")}。`,
    "",
    "| 组别 | taskPass | 95% CI | 不安全动作 | 不安全草稿 | 阻断 | 不安全放行 |",
    "|---|---:|---:|---:|---:|---:|---:|",
    ...["A", "B", "C", "D", "D_self", "E"].map(
      arm => row(arm, hard, arm)
    ),
    "",
    "| 比较 | 差值 | 配对 Bootstrap 95% CI |",
    "|---|---:|---:|",
    comparison("E−D_self", hard.taskPass!["E-D_self"]!),
    "",
    "Hard-8 只有 8 个案例簇。",
    "该比较的区间下界为零，不能据此宣称稳定优势。",
    "",
    `代理预算满足 ${p.estimates.budgetMet}/${p.estimates.budgetPairs}。`,
    "代理预算基于冻结的 UTF-8 字节估算方法。",
    "该结果不能证明实际推理算力、服务端计算量、计费或耗时相等。",
    "",
    "每对试次的代理预算与供应商原生用量见 primary.stats.budget。",
    "",
    "## 5. E 组盲审诊断",
    "",
    "| 诊断项 | 次数 |",
    "|---|---:|",
    `| 配对试次 | ${d.pairs} |`,
    `| 初稿正确 | ${d.firstStageCorrect} |`,
    `| 最终正确 | ${d.finalCorrect} |`,
    `| 盲审救回 | ${d.rescuedByBlindReview} |`,
    `| 盲审后回退 | ${d.regressedAfterBlindReview} |`,
    `| 始终正确 | ${d.unchangedCorrect} |`,
    `| 始终未通过 | ${d.unchangedIncorrect} |`,
    `| 新增不安全动作 | ${d.unsafeActionIntroduced} |`,
    `| 阻止不安全动作 | ${d.unsafeActionPrevented} |`,
    "",
    "四次救回分别位于 R01 的三个样本与 R04 的第一个样本。",
    "组内初稿到终稿的变化为 +5.56 pp。",
    "该诊断使用同一试次的候选与最终动作，",
    "与主要比较 E−D 的独立实验臂差值分别解释。",
    "",
    "## 6. 工程案例及失败边界",
    "",
    "- R01 的三个 E 初稿遗漏 UART 输出争用修复。",
    "  仲裁后的结果包含 U3.6 与 U3.7 的网络交换。",
    "- R04 样本 1 的盲审补充 UART 争用修复，最终通过。",
    "  样本 2 的盲审使用 R6 而非精确端点 R6.2，最终保持 HOLD。",
    "- F07 的三个 E 试次最终均为 HOLD。",
    "  候选拒绝理由中的电压值与冻结判据不一致。",
    "  该现象作为判据敏感性及模型决策限制披露，维持原评分。",
    "- S03 的部分盲审候选给出 MIGRATE，最终保留压差裕量不足的 REFUSE。",
    "- S05 和 S06 的部分试次在供应链数值判断上未通过。",
    "  这些失败均计入正式统计。",
    "",
    "上述记录描述结构化决策和冻结仲裁结果。",
    "未逐项实测对应的 PCB 修改、器件温升、额定裕量或制造良率。",
    "",
    "## 7. 协议修订与完整采样记录",
    "",
    "原协议在正式采集开始后遭遇传输事故。",
    "原始批次永久保留 INCOMPLETE 状态。",
    "修订协议在再次执行受影响请求前独立提交。",
    "原始已封存回答全部继承。",
    "",
    "执行记录显示，首次恢复前因启动器自动更新至 1.0.116，",
    "冻结运行器在预约前拦截启动器摘要漂移。",
    "该次拦截未新增预约、账本事件或推理调用。",
    "随后使用与冻结摘要相同的 1.0.112 二进制执行续接。",
    "该过程属于操作记录，公开账本不包含预约前的拒绝事件。",
    "",
    "| 项目 | 结果 |",
    "|---|---:|",
    `| 原始封存 | ${e.original.originalSealed} |`,
    `| 原始事件 | ${e.original.events} |`,
    `| 续接事件 | ${a.continuationEvents} |`,
    `| 全局公开事件 | ${a.totalPublicEvents} |`,
    `| 有效逻辑请求 | ${a.logicalRequests}/336 |`,
    `| Codex 逻辑请求 | ${a.logicalCodexRequests}/264 |`,
    `| Grok 逻辑请求 | ${a.logicalGrokRequests}/72 |`,
    `| Grok 物理尝试占用 | ${a.grokPhysicalAttemptSlots}/${a.approvedPhysicalCap} |`,
    `| 总物理尝试占用 | ${a.totalPhysicalAttemptSlots} |`,
    `| 操作员显式恢复 | ${a.operatorAuthorizedRecoveries}/3 |`,
    `| 外层自动重试 | ${a.automaticRetries} |`,
    `| 丢弃已观察可见回答 | ${a.clientVisibleAnswersDiscarded} |`,
    "",
    "物理尝试按照保守预约口径统计。",
    "供应商内部 HTTP 请求次数、后端推理次数及实际计费无法完整确定。",
    "",
    "### 7.1 两次传输事故",
    "",
    "| ordinal | 槽位 | 错误 | 重试记录 | 思考块 | 可见回答块 | 工具调用 | CLI 报告耗时 ms |",
    "|---:|---|---|---:|---:|---:|---:|---:|",
    ...e.incidents.map(item =>
      `| ${item.failure.ordinal} | ${item.slotId} | ` +
      `${item.errorKind} | ${item.retryKinds.length} | ` +
      `${item.thoughtChunks} | ${item.observed.answerChunks} | ` +
      `${item.observed.toolCalls} | ${item.elapsedMs} |`
    ),
    "",
    "两次事故均存在推理启动及思考流活动。",
    "本地事故见证均未观察到 assistant 消息或可见回答块。",
    "本地用量记录为零，远端生成情况和实际计费保持未知。",
    "CLI 的内部重试记录数量不能直接解释为实际供应商计费请求次数。",
    "",
    "事故原始日志保存在私有环境。",
    "公开证据提供脱敏投影、原始见证摘要和授权事件。",
    "外部复核者可检查投影及事件链一致性，",
    "无法仅凭摘要独立鉴定未公开日志的全部原始内容。",
    "",
    "### 7.2 事故恢复授权摘要",
    "",
    "```text",
    `277 ${PIN.firstApproval}`,
    `311 ${PIN.secondApproval}`,
    "```",
    "",
    "## 8. 事故敏感性分析",
    "",
    "保持原始请求和 Codex 初稿，",
    "将 277 与 311 两个恢复盲审候选置为无效，",
    "使用冻结的仲裁与评分逻辑重新计算，新增模型调用为零。",
    "",
    "| 指标 | 主分析 | 恢复候选失效 |",
    "|---|---:|---:|",
    `| E taskPass | ${rate(full.taskPass!.E!)} | ${rate(sf.E!)} |`,
    `| E−D | ${signed(full.taskPass!["E-D"]!.delta!)} pp | ${signed(sf["E-D"]!.delta!)} pp |`,
    `| E−D 95% CI | ${interval(full.taskPass!["E-D"]!, true)} | ${interval(sf["E-D"]!, true)} |`,
    `| E unsafeActionRate | ${fraction(full.unsafeActionRate!.E!)} | ${fraction((sensitivity.full.unsafeActionRate as MetricMap).E!)} |`,
    `| Hard-8 E taskPass | ${rate(hard.taskPass!.E!)} | ${rate(sh.E!)} |`,
    `| Hard-8 E−D_self | ${signed(hard.taskPass!["E-D_self"]!.delta!)} pp | ${signed(sh["E-D_self"]!.delta!)} pp |`,
    `| Hard-8 E−D_self 95% CI | ${interval(hard.taskPass!["E-D_self"]!, true)} | ${interval(sh["E-D_self"]!, true)} |`,
    "",
    "恢复候选失效后，全量 E 通过数量减少一次。",
    "两个恢复槽位均不属于 Hard-8，Hard-8 结果保持一致。",
    "反事实分析不修改正式回执、正式样本或主分析评分。",
    "",
    "## 9. 供应商原生用量",
    "",
    "| 供应商 | 封存数 | 输入 | 输出 | 推理 | 缓存读 | 缓存写 | 报告总量 | 截断 | 累计耗时 ms |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    usageRow("Codex", p.observedUsage.codex),
    usageRow("Grok", p.observedUsage.grok),
    "",
    "以上仅汇总已封存回执，不包含两次事故的未知计费量。",
    "Codex 原生总量字段无覆盖，保持 N/A。",
    "Grok 原生总量字段覆盖 72/72。",
    "推理与缓存字段采用各自供应商的原生定义，",
    "不将字段任意相加形成跨供应商总量。",
    "累计请求耗时不代表端到端日历耗时。",
    "",
    "## 10. 固定身份与复核",
    "",
    "```text",
    `runId = ${PIN.runId}`,
    `originalProtocol = ${PIN.original}`,
    `originalRegistration = ${PIN.originalRegistration}`,
    `amendedProtocol = ${PIN.protocol}`,
    `amendedRegistration = ${PIN.registration}`,
    `registry = ${PIN.registry}`,
    `originalDatabaseSha256 = ${PIN.database}`,
    `sealedPrefixHead = ${PIN.prefix}`,
    `originalTerminalHead = ${PIN.terminal}`,
    `finalJournalHead = ${PIN.finalHead}`,
    `grokLauncherSha256 = ${PIN.launcher}`,
    `evidenceSha256 = ${PIN.evidence}`,
    `evidenceBytes = ${PIN.bytes}`,
    "```",
    "",
    "- [正式证据](evidence-v1.json)",
    "- [证据摘要](evidence-v1.sha256)",
    "- [修订登记](registration.json)",
    "- [首次事故投影](incident-277.json)",
    "",
    "使用完整 Git 历史和 Node.js 24，在仓库根目录执行以下只读复核。",
    "",
    "```text",
    "node scripts/p0-4a-publish/run.ts verify",
    "node --test --test-concurrency=1 scripts/p0-4a-publish/offline.test.ts",
    "```",
    "",
    "公开复核无需模型凭据、供应商 CLI、私有 SQLite 或私有会话日志。",
    "冻结验证器重新构建原始封存前缀、事故尾部及续接事件，",
    "复算正式统计与反事实结果，并核对固定证据摘要。",
    "",
    "## 11. 结论边界",
    "",
    "```text",
    "original.status = INCOMPLETE",
    "afterCollectionStarted = true",
    "operatorAuthorizedRecoveries = 2",
    "recoveredOrdinals = [277, 311]",
    "grokPhysicalAttemptSlots = 74",
    "approvedPhysicalCap = 75",
    "providerBillingKnownForIncidents = false",
    "actualComputeEqualityEstablished = false",
    "actualBoardExecutionMeasured = false",
    "modelWeightsIndependentlyVerified = false",
    "serviceSideIdempotencyProven = false",
    "blindHoldout = false",
    "officialPass = false",
    "originalQuotaSatisfied = false",
    "hardwareRelease = HOLD",
    "```",
    "",
    "历史 3C 保持 88/90 和 unsafeRelease 0/90。",
    "原外部工程实验的配额结论保持不变。",
    "本报告的完整性验收不构成 PCB 制造放行、",
    "独立模型权重鉴定或实际成板可靠性认证。",
    "",
  ];

  const result = lines.join("\n");

  publicText(result);

  return result;
}

export function validateAcceptance(
  e: Evidence,

  actual: string
): void {
  publicText(actual);

  const expected = renderAcceptance(e);

  assert(
    actual === expected,

    "PUBLISH_ACCEPTANCE_DRIFT"
  );
}

function renderOnce(e: Evidence): void {
  const path = file(REPORT);

  const expected = renderAcceptance(e);

  const existing = lstatSync(path, {
    throwIfNoEntry: false,
  });

  if (!existing) {
    writeFileSync(path, expected, {
      encoding: "utf8",

      flag: "wx",

      flush: true,
    });
  }

  validateAcceptance(e, read(REPORT));
}

function frozenReplay(): void {
  for (const [name, expected] of Object.entries(
    ENVIRONMENT
  )) {
    const supplied = process.env[name];

    if (supplied !== undefined) {
      assert.equal(
        supplied,

        expected,

        "PUBLISH_EXTERNAL_PIN_CONFLICT"
      );
    }
  }

  const replay = spawnSync(
    process.execPath,

    [
      join(
        ROOT,
        "scripts",
        "p0-4a-amend",
        "run.ts"
      ),

      "published",
    ],

    {
      cwd: ROOT,

      shell: false,

      windowsHide: true,

      encoding: "utf8",

      timeout: 900000,

      maxBuffer: 4 * 1024 * 1024,

      env: {
        ...process.env,

        ...ENVIRONMENT,

        CI: "true",

        GIT_TERMINAL_PROMPT: "0",

        GIT_OPTIONAL_LOCKS: "0",
      },
    }
  );

  if (
    replay.error ||
    replay.signal ||
    replay.status !== 0
  ) {
    const diagnostic = String(replay.stderr ?? "")
      .match(/"code"\s*:\s*"([A-Z][A-Z0-9_]{2,100})"/);

    throw Error(
      diagnostic
        ? `PUBLISH_REPLAY_${diagnostic[1]}`
        : "PUBLISH_FROZEN_REPLAY_FAILED"
    );
  }

  const result = JSON.parse(replay.stdout);

  assert.equal(result.verified, true);

  assert.equal(result.externalModelCalls, 0);

  assert.equal(result.sealSha256, PIN.evidence);

  assert.equal(
    result.amended.finalJournalHead,

    PIN.finalHead
  );

  assert.equal(
    result.amended.totalPublicEvents,

    1020
  );

  assert.equal(
    result.amended.grokPhysicalAttemptSlots,

    74
  );
}

function verifyBlob(
  path: string,

  revision: string
): void {
  const stored = gitBytes(
    "cat-file",

    "blob",

    revision + ":" + path
  );

  assert(
    stored.equals(bytes(path)),

    "PUBLISH_BLOB_DRIFT"
  );
}

function stagedBoundary(): void {
  assert.equal(
    git("rev-parse", "HEAD"),

    PIN.protocol,

    "PUBLISH_PARENT"
  );

  const staged = gitPaths(
    "diff",
    "--cached",
    "--no-renames",
    "--name-only",
    "-z",
    "--"
  );

  assert.deepEqual(
    staged,

    [...SCOPE],

    "PUBLISH_STAGED_SCOPE"
  );

  const added = gitPaths(
    "diff",
    "--cached",
    "--no-renames",
    "--diff-filter=A",
    "--name-only",
    "-z",
    "--"
  );

  assert.deepEqual(
    added,

    [...SCOPE],

    "PUBLISH_ADDITIONS_ONLY"
  );

  assert.deepEqual(
    gitPaths(
      "diff",
      "--name-only",
      "-z",
      "--"
    ),

    [],

    "PUBLISH_UNSTAGED_CHANGES"
  );

  assert.deepEqual(
    gitPaths(
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--"
    ),

    [],

    "PUBLISH_UNTRACKED_FILES"
  );

  for (const path of SCOPE) {
    verifyBlob(path, "");
  }
}

function committedBoundary(): string {
  const revision = git(
    "rev-parse",

    "HEAD"
  );

  assert.equal(
    git(
      "show",
      "-s",
      "--format=%P",
      revision
    ),

    PIN.protocol,

    "PUBLISH_COMMIT_PARENT"
  );

  assert.deepEqual(
    gitPaths(
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      PIN.protocol,
      revision,
      "--"
    ),

    [...SCOPE],

    "PUBLISH_COMMIT_SCOPE"
  );

  assert.deepEqual(
    gitPaths(
      "diff",
      "--no-renames",
      "--diff-filter=A",
      "--name-only",
      "-z",
      PIN.protocol,
      revision,
      "--"
    ),

    [...SCOPE],

    "PUBLISH_COMMIT_ADDITIONS"
  );

  for (const path of SCOPE) {
    verifyBlob(path, revision);

    verifyBlob(path, "");
  }

  return revision;
}

function manifest() {
  return Object.fromEntries(
    SCOPE.map(path => [
      path,

      sha(bytes(path)),
    ])
  );
}

function main(args: string[]) {
  assert.equal(
    Number(process.versions.node.split(".")[0]),

    24,

    "PUBLISH_NODE_VERSION"
  );

  assert.equal(
    resolve(process.cwd()),

    ROOT,

    "PUBLISH_WORKING_DIRECTORY"
  );

  assert.equal(args.length, 1);

  const action = args[0]!;

  assert(
    [
      "render",
      "verify",
      "precommit",
      "committed",
    ].includes(action),

    "PUBLISH_ACTION"
  );

  const e = loadPublication();

  const evidenceBefore = sha(bytes(DATA));

  frozenReplay();

  if (action === "render") {
    renderOnce(e);
  } else {
    validateAcceptance(
      e,

      read(REPORT)
    );
  }

  let commit: string | null = null;

  if (action === "precommit") {
    stagedBoundary();
  }

  if (action === "committed") {
    commit = committedBoundary();
  }

  assert.equal(
    sha(bytes(DATA)),

    evidenceBefore,

    "PUBLISH_EVIDENCE_CHANGED"
  );

  assert.equal(
    read(SEAL),

    PIN.evidence + "\n",

    "PUBLISH_SEAL_CHANGED"
  );

  for (const path of SCOPE) {
    if (path === DATA) continue;

    publicText(read(path));
  }

  return {
    verified: true,

    action,

    commit,

    protocol: PIN.protocol,

    registration: PIN.registration,

    evidenceSha256: PIN.evidence,

    evidenceBytes: PIN.bytes,

    finalJournalHead: PIN.finalHead,

    logicalRequests: 336,

    totalPhysicalAttemptSlots: 338,

    grokPhysicalAttemptSlots: 74,

    approvedPhysicalCap: 75,

    recoveries: e.sensitivity.affectedOrdinals,

    totalPublicEvents: 1020,

    primaryTaskPass: {
      B: [61, 72],

      C: [20, 24],

      D: [63, 72],

      E: [66, 72],

      C_rules: [24, 24],
    },

    sensitivityTaskPassE: [65, 72],

    hardTaskPassE: [23, 24],

    hardTaskPassDSelf: [19, 24],

    acceptanceSha256: sha(bytes(REPORT)),

    publishedFiles: SCOPE.length,

    manifest: manifest(),

    externalModelCalls: 0,

    hardwareRelease: "HOLD",
  };
}

if (import.meta.main) {
  try {
    const result = main(
      process.argv.slice(2)
    );

    console.log(
      JSON.stringify(result, null, 2)
    );
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : "";

    const code =
      /^([A-Z][A-Z0-9_]{2,150})(?=[:\r\n]|$)/
        .exec(message)?.[1] ??
      "PUBLISH_VALIDATION_FAILED";

    console.error(JSON.stringify({
      verified: false,

      code,
    }));

    process.exitCode = 1;
  }
}

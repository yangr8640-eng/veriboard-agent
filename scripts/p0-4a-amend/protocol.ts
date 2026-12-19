import assert from "node:assert/strict";

import {
  digest,
  sha,
  encoded,
  count,
  exact,
  checkHash,
  materialize,
  LAUNCHER_PINS,
  type Job,
  type Plan,
} from "../p0-4a/core.ts";

export {
  digest,
  sha,
  encoded,
  count,
  exact,
  checkHash,
};

export const P = Object.freeze({
  version: "p04a-v1.1",

  protocol:
    "37fff393c51e46f59023493f20e357565e2cd046",

  registration:
    "6e82e93fdb9b7c3c9ca132d4c4826738a3a6e0a9309921ad15fb3875263bb095",

  registry:
    "de9d5cfc7d40b088b96d11c66f5b0be6e4e10c79b20ba0826dd24e14cdaf5793",

  runId:
    "cd19580a-b788-4f4e-aa1c-8e6ad73a795d",

  database:
    "99eb7af3fb5ba6975483e8979591ebe7f1f65c89378478efc2816b69acbceb6d",

  anchor:
    "c56243b0e778a8965e38b73095c717f1663355ec8cefaa873c24bfaf1c030dac",

  start:
    "b69a5c04503f6b3b6c21868aa997d3b8a4be5baa62347d138ace370c551cc184",

  prefix:
    "9aa081f7377432e41c6b32fa4a8d97a47d6ba4c9ab843741a466b6b4e93b21dd",

  terminal:
    "17ba0547b2769f5b50bdcf9973e3a7edb453d89d632f861b947634673a90e586",

  reservedHash:
    "7862d201f1612d9ea3b0903eb3b5549abc514e1d97a11f02c7feacda06940b7c",

  dispatchedHash:
    "7827374c9e3bd933ac27612e470ea7f7341f553b1a33e7b94126829238bbd1a8",

  ordinal: 277,

  slot: "R04/E/1/blind",

  request:
    "f8ae853a31c5ee8ba091036c7e60490c5633c1bfb02bbca28d60eb606e71563c",

  prompt:
    "9166797fffb7504933181539880773f8ba569945b6de97dddf57195b11e6167b",

  promptBytes: 6860,

  session:
    "df2f0f3824e8f46c1a2b8fc3f04d59ec01e6fc618da7a410c18fcac726ee1154",

  reservedAt: 1797627480905,
  dispatchedAt: 1797627480929,
  failedAt: 1797628146896,

  sourceEvents: 832,

  inherited: 276,

  codexSealed: 264,
  grokSealed: 12,

  previousGrokStarts: 13,

  witnesses: Object.freeze({
    usage:
      "8761cea8ac159bcccc238e6c106b205e62fab2fafe24621084ebae1d94e230f2",

    signals:
      "dacc9ae6dbf9aa2e0e86977025be5cca1c5b9dd55dc8ce4be8967664bd72aac1",

    history:
      "cd90c25e6405670ac442eaed891adeec075fc4062aa9ba9b0877ecdcbbc57a25",

    updates:
      "b2e3f6aaed97c3a75c1aba6767dd55476937cab7811fcd9bdd10b3791f9e4c79",

    unified:
      "888473d144b59ce57f8348af672b68fccb185ffe31161f5529fb87e3e9e5c061",
  }),
} as const);

export const RULES = Object.freeze({
  version: P.version,

  approvedPhysicalCap: 75,

  maximumRecoveries: 3,
  maximumRecoveriesPerSlot: 1,

  automaticRetries: 0,

  concurrentGrok: 1,

  minimumIntervalMs: 1500,

  logicalRequests: 336,

  logicalGrok: 72,

  inheritedRequests: 276,

  remainingRequests: 60,

  maxLocalEvents: 193,

  maxGlobalEvents: 1025,

  model: "grok-4.7",

  reportedModel: "grok-4.7-build",

  effort: "high",

  cliVersion: "1.0.112",

  historicalReferenceVersion: "1.0.106",

  launcherSha256: LAUNCHER_PINS.grok,

  gates: Object.freeze([24, 48, 72]),

  recoveryPolicy:
    "explicit_verified_transport_deadline_only",

  billingKnownForIncidents: false,

  sensitivity:
    "invalidate_recovered_blind_candidates",

  hardwareRelease: "HOLD",
} as const);

export type FailureState =
  | "QUARANTINED"
  | "IN_DOUBT";

export interface Failure {
  ordinal: number;

  sessionSha256: string;

  requestHash: string;

  promptSha256: string;

  promptBytes: number;

  reservedAt: number;

  dispatchedAt: number;

  failedAt: number;

  state: FailureState;

  code: string;

  previousHead: string;

  failureHead: string;
}

export const HISTORICAL_FAILURE: Failure =
  Object.freeze({
    ordinal: P.ordinal,

    sessionSha256: P.session,

    requestHash: P.request,

    promptSha256: P.prompt,

    promptBytes: P.promptBytes,

    reservedAt: P.reservedAt,

    dispatchedAt: P.dispatchedAt,

    failedAt: P.failedAt,

    state: "QUARANTINED",

    code: "P04A_GROK_EXIT",

    previousHead: P.prefix,

    failureHead: P.terminal,
  });

export function grokJob(
  plan: Plan,

  ordinal: number
): Job {
  assert(
    Number.isSafeInteger(ordinal) &&
    ordinal >= 277 &&
    ordinal <= 336,

    "AMEND_ORDINAL"
  );

  const slot = plan.slots[ordinal - 1];

  assert(
    slot &&
    slot.provider === "grok" &&
    slot.stage === "blind" &&
    slot.arm === "E" &&
    slot.parentId === null,

    "AMEND_GROK_SCOPE"
  );

  return materialize(slot);
}

export function validateFailure(
  plan: Plan,

  f: Failure
): void {
  exact(f, [
    "ordinal",
    "sessionSha256",
    "requestHash",
    "promptSha256",
    "promptBytes",
    "reservedAt",
    "dispatchedAt",
    "failedAt",
    "state",
    "code",
    "previousHead",
    "failureHead",
  ]);

  const job = grokJob(plan, f.ordinal);

  checkHash(f.sessionSha256);
  checkHash(f.previousHead);
  checkHash(f.failureHead);

  assert.equal(
    f.requestHash,
    job.binding.requestHash
  );

  assert.equal(
    f.promptSha256,
    job.binding.promptSha256
  );

  assert.equal(
    f.promptBytes,
    job.binding.promptBytes
  );

  assert(
    count(f.reservedAt) <= count(f.dispatchedAt) &&
    f.dispatchedAt <= count(f.failedAt),

    "AMEND_FAILURE_TIME"
  );

  assert(
    (
      f.state === "QUARANTINED" &&
      f.code === "P04A_GROK_EXIT"
    ) ||
    (
      f.state === "IN_DOUBT" &&
      f.code === "P04A_TRANSPORT_UNCERTAIN"
    ),

    "AMEND_FAILURE_NOT_ELIGIBLE"
  );

  if (
    f.ordinal === P.ordinal &&
    f.sessionSha256 === P.session
  ) {
    assert.deepEqual(f, HISTORICAL_FAILURE);
  }
}

export function recoveryBudget(
  physical: number,

  recovered: readonly number[],

  ordinal: number
): void {
  count(physical);

  assert(
    Number.isSafeInteger(ordinal) &&
    ordinal >= 277 &&
    ordinal <= 336,

    "AMEND_RECOVERY_RANGE"
  );

  assert(
    recovered.length < RULES.maximumRecoveries,

    "AMEND_RECOVERY_LIMIT"
  );

  assert(
    new Set(recovered).size === recovered.length &&
    recovered.every((n, i) =>
      Number.isSafeInteger(n) &&
      n >= 277 &&
      n < ordinal &&
      (i === 0 || n > recovered[i - 1]!)
    ),

    "AMEND_RECOVERY_REUSE"
  );

  assert.equal(
    physical,

    ordinal - 264 + recovered.length,

    "AMEND_DISPATCH_ACCOUNTING"
  );

  const remaining = 337 - ordinal;

  assert(
    physical + remaining <=
      RULES.approvedPhysicalCap,

    "AMEND_PHYSICAL_CAP"
  );
}

export function continuationHash(
  seq: number,

  previous: string,

  event: unknown
): string {
  assert(
    Number.isSafeInteger(seq) &&
    seq >= 1 &&
    seq <= RULES.maxLocalEvents,

    "AMEND_SEQUENCE"
  );

  checkHash(previous);

  if (seq === 1) {
    assert.equal(
      previous,
      P.terminal,

      "AMEND_GENESIS"
    );
  }

  return digest({
    domain:
      "veriboard-p04a-amend-journal-v1",

    localSeq: seq,

    globalSeq: P.sourceEvents + seq,

    previous,

    event,
  });
}

import assert from "node:assert/strict";

import {
  prepareLive,
  InDoubt,
  Quarantined,
} from "../p0-4a/process.ts";

import {
  productionClock,
  type Driver,
} from "../p0-4a/ledger.ts";

import {
  verifyReceipt,
} from "../p0-4a/provider.ts";

import {
  RULES,

  sha,
  count,
  checkHash,

  grokJob,
  recoveryBudget,
} from "./protocol.ts";

import {
  verifyIncident,
  incidentDigest,
  type Incident,
} from "./incident.ts";

import {
  reduceJournal,
  type Context,
  type Event,
  type Journal,
  type State,
} from "./journal.ts";

export function liveDriver(
  stopping: () => boolean
): Driver {
  return {
    ...productionClock,

    stopping,

    prepare(job) {
      return prepareLive(
        job,

        RULES.launcherSha256
      );
    },
  };
}

export function nextGate(
  sealedGrok: number
): number | null {
  count(sealedGrok);

  return RULES.gates.find(
    n => n > sealedGrok
  ) ?? null;
}

function project(
  ctx: Context,

  journal: Journal
) {
  return reduceJournal(
    ctx,

    journal.records
  );
}

export function currentState(
  ctx: Context,

  journal: Journal
): State {
  journal.reload();

  return project(ctx, journal);
}

async function one(
  ctx: Context,

  journal: Journal,

  driver: Driver,

  incident: Incident | null
): Promise<State> {
  const state = project(
    ctx,

    journal
  );

  assert(
    state.pending === null,

    "AMEND_UNRESOLVED_DISPATCH"
  );

  const ordinal =
    state.entries.length + 1;

  const job = grokJob(
    ctx.plan,

    ordinal
  );

  if (incident !== null) {
    assert(
      state.failure,

      "AMEND_RECOVERY_WITHOUT_FAILURE"
    );

    verifyIncident(
      ctx.plan,

      state.failure,

      incident
    );

    recoveryBudget(
      state.physical,

      state.recoveries,

      ordinal
    );

    if (ordinal === 277) {
      assert.deepEqual(
        incident,

        ctx.historicalIncident
      );
    }
  } else {
    assert.equal(
      state.failure,

      null,

      "AMEND_EXPLICIT_RECOVERY_REQUIRED"
    );
  }

  assert(
    state.physical <
      RULES.approvedPhysicalCap,

    "AMEND_GROK_CAP"
  );

  assert(
    state.physical + (337 - ordinal) <=
      RULES.approvedPhysicalCap,

    "AMEND_INSUFFICIENT_REMAINING_BUDGET"
  );

  assert(
    driver.now() >= state.lastAt,

    "AMEND_CLOCK_REGRESSION"
  );

  await driver.sleep(
    RULES.minimumIntervalMs
  );

  assert(
    driver.now() - state.lastAt >=
      RULES.minimumIntervalMs,

    "AMEND_MINIMUM_INTERVAL"
  );

  if (driver.stopping()) return state;

  const prepared = driver.prepare(job);

  let committed = false;

  try {
    if (driver.stopping()) return state;

    const suppliedSession =
      journal.newSession(state);

    const sessionSha256 =
      sha(suppliedSession);

    const physical = state.physical + 1;

    const at = count(driver.now());

    const authorization = incident === null
      ? null
      : incidentDigest(incident);

    const events: Event[] = [];

    if (incident !== null) {
      checkHash(authorization);

      events.push({
        kind: "INCIDENT_ATTESTED",

        incident,

        digest: authorization,

        at,
      });

      events.push({
        kind: "RECOVERY_AUTHORIZED",

        ordinal,

        incidentDigest: authorization,

        at,
      });
    }

    events.push({
      kind: "RESERVED",

      ordinal,
      physical,

      binding: job.binding,

      sessionSha256,

      recoveryDigest: authorization,

      at,
    });

    journal.append(
      events,

      suppliedSession
    );

    driver.fault?.("RESERVED", ordinal);

    const dispatchedAt = count(
      driver.now()
    );

    assert(dispatchedAt >= at);

    journal.append([{
      kind: "DISPATCHED",

      ordinal,
      physical,

      at: dispatchedAt,
    }]);

    driver.fault?.("DISPATCHED", ordinal);

    let receipt;

    try {
      receipt = await prepared.invoke(
        suppliedSession
      );

      verifyReceipt(
        job,

        sessionSha256,

        receipt
      );

      checkHash(receipt.requestIdSha256);

      assert(
        !state.entries.some(e =>
          e.receipt.requestIdSha256 ===
            receipt.requestIdSha256
        ),

        "AMEND_DUPLICATE_PROVIDER_REQUEST"
      );
    } catch (error) {
      const uncertain =
        error instanceof InDoubt;

      journal.append([{
        kind: "FAILED",

        ordinal,
        physical,

        state: uncertain
          ? "IN_DOUBT"
          : "QUARANTINED",

        code: uncertain
          ? "P04A_TRANSPORT_UNCERTAIN"
          : error instanceof Quarantined
            ? error.diagnostic
            : "AMEND_RECEIPT_REJECTED",

        at: Math.max(
          dispatchedAt,

          count(driver.now())
        ),
      }]);

      throw Error(
        uncertain
          ? "AMEND_IN_DOUBT"
          : "AMEND_QUARANTINED"
      );
    }

    driver.fault?.("BEFORE_SEAL", ordinal);

    const sealedAt = count(driver.now());

    assert(sealedAt >= dispatchedAt);

    journal.append([{
      kind: "SEALED",

      ordinal,
      physical,

      receipt,

      at: sealedAt,
    }]);

    committed = true;

    const next = project(
      ctx,

      journal
    );

    const entry = next.entries.at(-1)!;

    assert.equal(
      entry.ordinal,

      ordinal
    );

    driver.progress?.(entry);

    return next;
  } finally {
    prepared.close(committed);
  }
}

export async function recoverOne(
  ctx: Context,

  journal: Journal,

  driver: Driver,

  incident: Incident,

  approvedDigest: string
): Promise<State> {
  checkHash(approvedDigest);

  assert.equal(
    approvedDigest,

    incidentDigest(incident),

    "AMEND_RECOVERY_APPROVAL"
  );

  const before = currentState(
    ctx,

    journal
  );

  assert(before.failure);

  assert.equal(before.pending, null);

  assert.deepEqual(
    before.failure,

    incident.failure,

    "AMEND_STALE_APPROVAL"
  );

  const state = await one(
    ctx,
    journal,
    driver,
    incident
  );

  if (!driver.stopping()) {
    assert.equal(
      state.entries.length,

      before.entries.length + 1
    );
  }

  return state;
}

export async function advanceGate(
  ctx: Context,

  journal: Journal,

  driver: Driver,

  until: number
): Promise<State> {
  assert(
    RULES.gates.some(v => v === until),

    "AMEND_INVALID_GATE"
  );

  let state = currentState(
    ctx,

    journal
  );

  assert.equal(
    state.failure,

    null,

    "AMEND_EXPLICIT_RECOVERY_REQUIRED"
  );

  assert.equal(
    state.pending,

    null,

    "AMEND_UNRESOLVED_DISPATCH"
  );

  const sealed = state.entries.length - 264;

  if (sealed >= until) {
    return state;
  }

  assert.equal(
    nextGate(sealed),

    until,

    "AMEND_GATE_SKIPPED"
  );

  while (
    state.entries.length - 264 < until &&
    !driver.stopping()
  ) {
    const previousCount =
      state.entries.length;

    state = await one(
      ctx,

      journal,

      driver,

      null
    );

    if (
      state.entries.length === previousCount
    ) {
      assert(
        driver.stopping(),

        "AMEND_SCHEDULER_NO_PROGRESS"
      );

      break;
    }
  }

  return state;
}

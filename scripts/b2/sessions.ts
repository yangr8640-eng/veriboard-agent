import assert from "node:assert/strict";

import {
  LcedaCliAdapter,
  type SessionInfo,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  sleep,
} from "./process.ts";

export interface NormalizedSession {
  sessionId: string;
  renderId: number;
  status: string;
  headless: boolean;
  origin: string;
  isOpen: boolean;
  isUserGui: boolean;
}

export interface SessionSnapshot {
  records: NormalizedSession[];
  openHeadlessSessions: number;
  userGuiSessions: NormalizedSession[];
}

function isClosedStatus(
  status: string
): boolean {
  return new Set([
    "closed",
    "terminated",
    "destroyed",
    "dead",
    "stopped",
  ]).has(status.toLowerCase());
}

function normalize(
  session: SessionInfo
): NormalizedSession {
  assert.equal(
    typeof session.sessionId,
    "string"
  );
  assert.equal(
    typeof session.renderId,
    "number"
  );
  assert.equal(
    typeof session.headless,
    "boolean"
  );

  const status = String(
    session.status ?? "alive"
  ).toLowerCase();

  const origin = String(
    session.origin ?? "unknown"
  ).toLowerCase();

  const isOpen = !isClosedStatus(status);
  const isUserGui =
    origin === "user" &&
    session.headless === false;

  return {
    sessionId: session.sessionId,
    renderId: session.renderId,
    status,
    headless: session.headless,
    origin,
    isOpen,
    isUserGui,
  };
}

export async function readSessionSnapshot(
  adapter: LcedaCliAdapter
): Promise<SessionSnapshot> {
  const result = await adapter.listSessions();

  if (!result.ok) {
    throw new Error("B2_SESSION_LIST_FAILED");
  }

  assert(Array.isArray(result.value));

  const records = result.value.map(normalize);

  return {
    records,
    openHeadlessSessions: records.filter(
      (record) =>
        record.headless &&
        record.isOpen
    ).length,
    userGuiSessions: records.filter(
      (record) => record.isUserGui
    ),
  };
}

export function assertNoBaselineHeadlessSessions(
  snapshot: SessionSnapshot
): void {
  assert.equal(
    snapshot.openHeadlessSessions,
    0,
    "B2_BASELINE_HEADLESS_SESSION_PRESENT"
  );
}

function userGuiFingerprint(
  sessions: NormalizedSession[]
): string[] {
  return sessions
    .map((session) => [
      session.sessionId,
      String(session.renderId),
      session.status,
      session.origin,
      String(session.headless),
    ].join("|"))
    .sort();
}

export function userGuiSessionsPreserved(
  before: SessionSnapshot,
  after: SessionSnapshot
): boolean {
  return JSON.stringify(
    userGuiFingerprint(before.userGuiSessions)
  ) === JSON.stringify(
    userGuiFingerprint(after.userGuiSessions)
  );
}

export interface ClosedSessionProof {
  before: SessionSnapshot;
  after: SessionSnapshot;
  openedHeadlessSessions: number;
  confirmedClosedSessions: number;
  userGuiSessionsPreserved: boolean;
}

export async function waitForOwnedSessionsClosed(
  adapter: LcedaCliAdapter,
  before: SessionSnapshot,
  timeoutMs = 90_000
): Promise<ClosedSessionProof> {
  const baselineIds = new Set(
    before.records.map((record) => record.sessionId)
  );

  const observed = new Map<
    string,
    NormalizedSession
  >();

  const deadline = Date.now() + timeoutMs;
  let latest = before;

  while (Date.now() <= deadline) {
    latest = await readSessionSnapshot(adapter);

    for (const record of latest.records) {
      if (
        record.headless &&
        record.origin === "cli" &&
        !baselineIds.has(record.sessionId)
      ) {
        observed.set(record.sessionId, record);
      }
    }

    const allClosed =
      observed.size > 0 &&
      [...observed.values()].every(
        (record) =>
          record.status === "closed" &&
          record.headless &&
          record.origin === "cli"
      );

    const baselineOpenCountPreserved =
      latest.openHeadlessSessions ===
      before.openHeadlessSessions;

    if (allClosed && baselineOpenCountPreserved) {
      const preserved =
        userGuiSessionsPreserved(before, latest);

      assert.equal(
        preserved,
        true,
        "B2_USER_GUI_SESSION_CHANGED"
      );

      return {
        before,
        after: latest,
        openedHeadlessSessions: observed.size,
        confirmedClosedSessions: [...observed.values()]
          .filter((record) => record.status === "closed")
          .length,
        userGuiSessionsPreserved: preserved,
      };
    }

    await sleep(250);
  }

  throw new Error("B2_HEADLESS_SESSION_CLOSE_UNCONFIRMED");
}

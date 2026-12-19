import assert from "node:assert/strict";

import {
  DatabaseSync,
} from "node:sqlite";

import {
  randomUUID,
} from "node:crypto";

import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  lstatSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  checkedDirectory,
  checkedRegular,
} from "../../apps/project-workspace/src/tree.ts";

import {
  verifyReceipt,
  type Receipt,
  strictJson,
} from "../p0-4a/provider.ts";

import {
  verifyEntries,
  type Entry,
} from "../p0-4a/ledger.ts";

import {
  publicText,
  type Plan,
  type Binding,
} from "../p0-4a/core.ts";

import {
  P,
  RULES,
  HISTORICAL_FAILURE,

  sha,
  digest,
  encoded,
  exact,
  count,
  checkHash,

  grokJob,
  recoveryBudget,
  continuationHash,

  type Failure,
} from "./protocol.ts";

import {
  verifyIncident,
  incidentDigest,

  type Incident,
} from "./incident.ts";

import {
  type Prefix,
} from "./predecessor.ts";

export interface Context {
  plan: Plan;

  prefix: Prefix;

  protocol: string;

  registration: string;

  historicalIncident: Incident;
}

export type Event =
  | {
      kind: "AMENDMENT";

      protocol: string;
      registration: string;

      predecessorHead: string;
      runId: string;

      approvedPhysicalCap: number;

      at: number;
    }

  | {
      kind: "INCIDENT_ATTESTED";

      incident: Incident;

      digest: string;

      at: number;
    }

  | {
      kind: "RECOVERY_AUTHORIZED";

      ordinal: number;

      incidentDigest: string;

      at: number;
    }

  | {
      kind: "RESERVED";

      ordinal: number;

      physical: number;

      binding: Binding;

      sessionSha256: string;

      recoveryDigest: string | null;

      at: number;
    }

  | {
      kind: "DISPATCHED";

      ordinal: number;

      physical: number;

      at: number;
    }

  | {
      kind: "SEALED";

      ordinal: number;

      physical: number;

      receipt: Receipt;

      at: number;
    }

  | {
      kind: "FAILED";

      ordinal: number;

      physical: number;

      state: "IN_DOUBT" | "QUARANTINED";

      code: string;

      at: number;
    };

export interface Row {
  seq: number;
  previous: string;
  event: Event;
  hash: string;
}

type Reserved = Extract<Event, {
  kind: "RESERVED";
}>;

type Dispatched = Extract<Event, {
  kind: "DISPATCHED";
}>;

export interface Pending {
  reserved: Reserved;

  dispatch: Dispatched | null;

  previousHead: string;
}

export interface State {
  entries: Entry[];

  incidents: Incident[];

  recoveries: number[];

  physical: number;

  head: string;

  lastAt: number;

  pending: Pending | null;

  failure: Failure | null;

  localEvents: number;

  sessions: Set<string>;
}

const GENESIS = P.terminal;

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function genesis(
  ctx: Context,

  at: number
): Event {
  return {
    kind: "AMENDMENT",

    protocol: ctx.protocol,

    registration: ctx.registration,

    predecessorHead: P.terminal,

    runId: P.runId,

    approvedPhysicalCap:
      RULES.approvedPhysicalCap,

    at,
  };
}

export function buildRow(
  seq: number,

  previous: string,

  event: Event
): Row {
  return {
    seq,
    previous,
    event,

    hash: continuationHash(
      seq,
      previous,
      event
    ),
  };
}

export function reduceJournal(
  ctx: Context,

  rows: readonly Row[]
): State {
  assert(
    rows.length >= 1 &&
    rows.length <= RULES.maxLocalEvents,

    "AMEND_EVENT_COUNT"
  );

  assert.match(
    ctx.protocol,

    /^[a-f0-9]{40}$/
  );

  checkHash(ctx.registration);

  const entries = [
    ...ctx.prefix.entries,
  ];

  const incidents: Incident[] = [];

  const recoveries: number[] = [];

  const sessions = new Set(
    entries.map(e =>
      e.receipt.sessionSha256
    )
  );

  sessions.add(P.session);

  const requestIds = new Set(
    entries
      .map(e => e.receipt.requestIdSha256)
      .filter((v): v is string => v !== null)
  );

  let physical: number = P.previousGrokStarts;

  let previous: string = GENESIS;

  let lastAt: number = P.failedAt;

  let pending: Pending | null = null;

  let failure: Failure | null = {
    ...HISTORICAL_FAILURE,
  };

  let attested: Incident | null = null;

  let authorized: string | null = null;

  for (const [index, row] of rows.entries()) {
    exact(row, [
      "seq",
      "previous",
      "event",
      "hash",
    ]);

    const seq = index + 1;

    assert.deepEqual(
      row,

      buildRow(seq, previous, row.event),

      "AMEND_JOURNAL_CHAIN"
    );

    const event = row.event;

    assert(
      count(event.at) >= lastAt,

      "AMEND_CLOCK_REGRESSION"
    );

    if (index === 0) {
      assert.deepEqual(
        event,

        genesis(ctx, event.at),

        "AMEND_START_BINDING"
      );

      previous = row.hash;
      lastAt = event.at;

      continue;
    }

    const ordinal = entries.length + 1;

    assert(
      ordinal >= 277 &&
      ordinal <= 336,

      "AMEND_EXTRA_EVENT"
    );

    switch (event.kind) {
      case "AMENDMENT":
        throw Error("AMEND_DUPLICATE_START");

      case "INCIDENT_ATTESTED": {
        exact(event, [
          "kind",
          "incident",
          "digest",
          "at",
        ]);

        assert(
          failure &&
          !pending &&
          !attested &&
          !authorized,

          "AMEND_UNEXPECTED_INCIDENT"
        );

        recoveryBudget(
          physical,
          recoveries,
          ordinal
        );

        verifyIncident(
          ctx.plan,

          failure,

          event.incident
        );

        if (
          ordinal === 277 &&
          failure.sessionSha256 === P.session
        ) {
          assert.deepEqual(
            event.incident,

            ctx.historicalIncident,

            "AMEND_FIRST_INCIDENT_DRIFT"
          );
        }

        assert.equal(
          event.digest,

          incidentDigest(event.incident)
        );

        attested = event.incident;

        break;
      }

      case "RECOVERY_AUTHORIZED": {
        exact(event, [
          "kind",
          "ordinal",
          "incidentDigest",
          "at",
        ]);

        assert(
          failure &&
          attested &&
          !authorized &&
          !pending,

          "AMEND_UNEXPECTED_AUTHORIZATION"
        );

        assert.equal(event.ordinal, ordinal);

        assert.equal(
          event.incidentDigest,

          incidentDigest(attested)
        );

        recoveryBudget(
          physical,
          recoveries,
          ordinal
        );

        authorized = event.incidentDigest;

        break;
      }

      case "RESERVED": {
        exact(event, [
          "kind",
          "ordinal",
          "physical",
          "binding",
          "sessionSha256",
          "recoveryDigest",
          "at",
        ]);

        assert(!pending);

        assert.equal(event.ordinal, ordinal);

        assert.equal(
          event.physical,

          physical + 1
        );

        assert(
          event.physical <=
            RULES.approvedPhysicalCap,

          "AMEND_DISPATCH_CAP"
        );

        const job = grokJob(
          ctx.plan,
          ordinal
        );

        assert.deepEqual(
          event.binding,

          job.binding,

          "AMEND_BINDING_DRIFT"
        );

        checkHash(event.sessionSha256);

        assert(
          !sessions.has(event.sessionSha256),

          "AMEND_SESSION_REUSE"
        );

        sessions.add(event.sessionSha256);

        if (failure) {
          assert(attested && authorized);

          assert.equal(
            event.recoveryDigest,

            authorized
          );

          recoveryBudget(
            physical,
            recoveries,
            ordinal
          );

          incidents.push(attested);
          recoveries.push(ordinal);

          failure = null;
          attested = null;
          authorized = null;
        } else {
          assert(!attested && !authorized);

          assert.equal(event.recoveryDigest, null);
        }

        physical = event.physical;

        pending = {
          reserved: event,

          dispatch: null,

          previousHead: previous,
        };

        break;
      }

      case "DISPATCHED": {
        exact(event, [
          "kind",
          "ordinal",
          "physical",
          "at",
        ]);

        assert(
          pending &&
          !pending.dispatch &&
          !failure,

          "AMEND_DISPATCH_STATE"
        );

        assert.equal(event.ordinal, ordinal);
        assert.equal(event.physical, physical);

        const lastEnd = Math.max(
          entries.at(-1)!.sealedAt,

          incidents.at(-1)?.failure.failedAt ??
            P.failedAt
        );

        assert(
          event.at - lastEnd >=
            RULES.minimumIntervalMs,

          "AMEND_GROK_INTERVAL"
        );

        pending.dispatch = event;

        break;
      }

      case "SEALED": {
        exact(event, [
          "kind",
          "ordinal",
          "physical",
          "receipt",
          "at",
        ]);

        assert(
          pending &&
          pending.dispatch &&
          !failure,

          "AMEND_SEAL_STATE"
        );

        assert.equal(event.ordinal, ordinal);
        assert.equal(event.physical, physical);

        const r = pending.reserved;

        const job = grokJob(
          ctx.plan,
          ordinal
        );

        verifyReceipt(
          job,

          r.sessionSha256,

          event.receipt
        );

        const requestId =
          event.receipt.requestIdSha256;

        checkHash(requestId);

        assert(
          !requestIds.has(requestId),

          "AMEND_REQUEST_ID_REUSE"
        );

        requestIds.add(requestId);

        entries.push({
          ordinal,

          binding: r.binding,

          reservedAt: r.at,

          dispatchedAt:
            pending.dispatch.at,

          sealedAt: event.at,

          expectedSessionSha256:
            r.sessionSha256,

          receipt: event.receipt,
        });

        pending = null;

        break;
      }

      case "FAILED": {
        exact(event, [
          "kind",
          "ordinal",
          "physical",
          "state",
          "code",
          "at",
        ]);

        assert(
          pending &&
          pending.dispatch &&
          !failure,

          "AMEND_FAILURE_STATE"
        );

        assert.equal(event.ordinal, ordinal);
        assert.equal(event.physical, physical);

        assert(
          event.state === "IN_DOUBT" ||
          event.state === "QUARANTINED"
        );

        assert.match(
          event.code,

          /^[A-Z][A-Z0-9_]{2,100}$/
        );

        const r = pending.reserved;

        failure = {
          ordinal,

          sessionSha256:
            r.sessionSha256,

          requestHash:
            r.binding.requestHash,

          promptSha256:
            r.binding.promptSha256,

          promptBytes:
            r.binding.promptBytes,

          reservedAt: r.at,

          dispatchedAt:
            pending.dispatch.at,

          failedAt: event.at,

          state: event.state,

          code: event.code,

          previousHead:
            pending.previousHead,

          failureHead: row.hash,
        };

        pending = null;

        break;
      }

      default:
        throw Error("AMEND_UNKNOWN_EVENT");
    }

    previous = row.hash;
    lastAt = event.at;
  }

  assert(
    !attested && !authorized,

    "AMEND_PARTIAL_AUTHORIZATION"
  );

  verifyEntries(
    ctx.plan,
    ctx.prefix.header,
    entries
  );

  assert.equal(
    physical,

    entries.length - 264 +
      recoveries.length +
      Number(Boolean(failure)) +
      Number(Boolean(pending)),

    "AMEND_PHYSICAL_RECONCILIATION"
  );

  return {
    entries,

    incidents,

    recoveries,

    physical,

    head: previous,

    lastAt,

    pending,

    failure,

    localEvents: rows.length,

    sessions,
  };
}

function checkFile(path: string): void {
  const st = lstatSync(path, {
    throwIfNoEntry: false,
  });

  if (!st) return;

  assert(
    st.isFile() &&
    !st.isSymbolicLink() &&
    st.nlink === 1,

    "AMEND_UNSAFE_SQLITE"
  );

  checkedRegular(path);
}

function checkDatabase(path: string): void {
  for (const suffix of [
    "",
    "-journal",
    "-wal",
    "-shm",
  ]) {
    checkFile(path + suffix);
  }
}

const SCHEMA = `
  CREATE TABLE events (
    seq INTEGER PRIMARY KEY,
    previous TEXT NOT NULL,
    payload TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    private_session TEXT
  ) STRICT;

  CREATE TRIGGER append_only
  BEFORE INSERT ON events
  WHEN
    NEW.seq != COALESCE(
      (SELECT MAX(seq) FROM events), 0
    ) + 1

    OR NEW.seq < 1
    OR NEW.seq > 193

    OR NEW.previous != COALESCE(
      (
        SELECT hash FROM events
        ORDER BY seq DESC LIMIT 1
      ),
      '${P.terminal}'
    )

    OR length(NEW.hash) != 64

    OR NEW.hash GLOB '*[^0-9a-f]*'

    OR EXISTS (
      SELECT 1 FROM events
      WHERE hash = NEW.hash
    )

  BEGIN
    SELECT RAISE(ABORT, 'AMEND_NOT_APPEND');
  END;

  CREATE TRIGGER immutable_update
  BEFORE UPDATE ON events
  BEGIN
    SELECT RAISE(ABORT, 'AMEND_IMMUTABLE');
  END;

  CREATE TRIGGER immutable_delete
  BEFORE DELETE ON events
  BEGIN
    SELECT RAISE(ABORT, 'AMEND_IMMUTABLE');
  END;
`;

function schema(db: DatabaseSync) {
  return db.prepare(`
    SELECT type, name, sql
    FROM sqlite_schema
    WHERE sql IS NOT NULL
    ORDER BY type, name
  `).all().map(r => ({
    type: r.type,

    name: r.name,

    sql: r.sql,
  }));
}

function claimName(physical: number): string {
  assert(
    Number.isSafeInteger(physical) &&
    physical >= 14 &&
    physical <= 75
  );

  return String(physical)
    .padStart(3, "0") + ".claim";
}

export class Journal {
  readonly db: DatabaseSync;

  readonly claims: string;

  readonly records: Row[] = [];

  constructor(
    directory: string,

    create: boolean
  ) {
    const root = checkedDirectory(directory);

    this.claims = join(root, "claims");

    const file = join(root, "continuation.sqlite");

    if (create) {
      assert.equal(
        lstatSync(file, {
          throwIfNoEntry: false,
        }),

        undefined,

        "AMEND_DATABASE_EXISTS"
      );

      mkdirSync(this.claims, {
        mode: 0o700,
      });
    } else {
      checkedRegular(file);
    }

    checkDatabase(file);

    checkedDirectory(this.claims);

    this.db = new DatabaseSync(file);

    try {
      this.db.exec(`
        PRAGMA trusted_schema = OFF;
        PRAGMA busy_timeout = 0;
        PRAGMA journal_mode = DELETE;
        PRAGMA synchronous = FULL;
        PRAGMA recursive_triggers = ON;
      `);

      assert.equal(
        this.db.prepare(
          "PRAGMA synchronous"
        ).get()!.synchronous,

        2
      );

      assert.equal(
        this.db.prepare(
          "PRAGMA journal_mode"
        ).get()!.journal_mode,

        "delete"
      );

      if (create) this.db.exec(SCHEMA);

      const reference = new DatabaseSync(":memory:");

      try {
        reference.exec(SCHEMA);

        assert.deepEqual(
          schema(this.db),

          schema(reference),

          "AMEND_SCHEMA_DRIFT"
        );
      } finally {
        reference.close();
      }

      const check = this.db.prepare(
        "PRAGMA integrity_check"
      ).all();

      assert.equal(check.length, 1);
      assert.equal(check[0]!.integrity_check, "ok");

      this.reload();
    } catch (error) {
      this.db.close();

      throw error;
    }
  }

  reload(): void {
    const records: Row[] = [];

    const claims = new Set(
      readdirSync(
        checkedDirectory(this.claims)
      )
    );

    const rows = this.db.prepare(`
      SELECT seq, previous, payload, hash, private_session
      FROM events ORDER BY seq
    `).all();

    assert(rows.length <= RULES.maxLocalEvents);

    let previous: string = GENESIS;

    for (const [index, row] of rows.entries()) {
      const seq = index + 1;

      assert.equal(row.seq, seq);

      assert.equal(row.previous, previous);

      assert.equal(typeof row.payload, "string");

      const event = strictJson(
        row.payload as string
      ) as Event;

      assert.equal(
        encoded(event),

        row.payload
      );

      const expected = buildRow(
        seq,
        previous,
        event
      );

      assert.equal(
        expected.hash,

        row.hash,

        "AMEND_LOCAL_HASH"
      );

      if (event.kind === "RESERVED") {
        const session = row.private_session;

        assert(
          typeof session === "string" &&
          UUID.test(session)
        );

        assert.equal(
          sha(session),

          event.sessionSha256
        );

        const name = claimName(event.physical);

        assert(
          claims.delete(name),

          "AMEND_CLAIM_MISSING"
        );

        assert.equal(
          readFileSync(
            checkedRegular(
              join(this.claims, name)
            ),

            "utf8"
          ),

          digest({
            row: expected,

            session,
          }) + "\n",

          "AMEND_CLAIM_DRIFT"
        );
      } else {
        assert.equal(row.private_session, null);
      }

      records.push(expected);

      previous = expected.hash;
    }

    assert.equal(
      claims.size,
      0,

      "AMEND_ORPHAN_CLAIM"
    );

    this.records.splice(
      0,
      this.records.length,
      ...records
    );
  }

  append(
    items: readonly Event[],

    session: string | null = null
  ): void {
    assert(
      items.length >= 1 &&
      items.length <= 3
    );

    assert.equal(
      items.filter(
        item => item.kind === "RESERVED"
      ).length,

      session === null ? 0 : 1
    );

    if (session !== null) {
      assert.match(session, UUID);
    }

    const added: Row[] = [];

    let head =
      this.records.at(-1)?.hash ??
      GENESIS;

    this.db.exec("BEGIN IMMEDIATE");

    try {
      for (const event of items) {
        const row = buildRow(
          this.records.length + added.length + 1,

          head,

          event
        );

        const payload = encoded(event);

        publicText(payload);

        const result = this.db.prepare(`
          INSERT INTO events(
            seq,
            previous,
            payload,
            hash,
            private_session
          )
          VALUES (?, ?, ?, ?, ?)
        `).run(
          row.seq,
          row.previous,
          payload,
          row.hash,

          event.kind === "RESERVED"
            ? session
            : null
        );

        assert.equal(result.changes, 1);

        if (event.kind === "RESERVED") {
          assert(session);

          assert.equal(
            sha(session),

            event.sessionSha256
          );

          const path = join(
            checkedDirectory(this.claims),

            claimName(event.physical)
          );

          const bytes = digest({
            row,

            session,
          }) + "\n";

          writeFileSync(path, bytes, {
            encoding: "utf8",

            mode: 0o600,

            flag: "wx",

            flush: true,
          });

          assert.equal(
            readFileSync(
              checkedRegular(path),

              "utf8"
            ),

            bytes
          );
        }

        added.push(row);

        head = row.hash;
      }

      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // 事务状态不明，由下次只读复核判定。
      }

      // 禁止删除可能已经创建的消费标记。
      throw error;
    }

    this.records.push(...added);
  }

  newSession(
    state: State
  ): string {
    const session = randomUUID();

    assert(
      !state.sessions.has(sha(session)),

      "AMEND_UUID_COLLISION"
    );

    return session;
  }

  close(): void {
    this.db.close();
  }
}

export async function withJournal<T>(
  directory: string,

  create: boolean,

  callback: (j: Journal) => Promise<T>
): Promise<T> {
  const root = checkedDirectory(directory);

  const path = join(root, "lease.sqlite");

  checkDatabase(path);

  const lease = new DatabaseSync(path);

  let locked = false;

  try {
    lease.exec(`
      PRAGMA busy_timeout = 0;
      PRAGMA journal_mode = DELETE;
      BEGIN EXCLUSIVE;
    `);

    locked = true;

    const journal = new Journal(
      root,

      create
    );

    try {
      return await callback(journal);
    } finally {
      journal.close();
    }
  } finally {
    try {
      if (locked) lease.exec("ROLLBACK");
    } finally {
      lease.close();
    }
  }
}

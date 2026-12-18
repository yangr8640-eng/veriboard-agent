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
  setTimeout as delay,
} from "node:timers/promises";

import {
  checkedDirectory,
  checkedRegular,
} from "../../apps/project-workspace/src/tree.ts";

import {
  POLICY,
  GATES,
  BATCH,
  REGISTRY,
  LAUNCHER_PINS,

  encoded,
  digest,
  sha,
  count,
  exact,
  checkHash,

  materialize,

  type Binding,
  type Parent,
  type Job,
  type Plan,
  type Provider,
} from "./core.ts";

import {
  verifyReceipt,
  type Receipt,
} from "./provider.ts";

import {
  InDoubt,
  Quarantined,
  type Prepared,
} from "./process.ts";

export interface Header {
  batch: string;
  registry: string;
  registration: string;
  protocol: string;

  runId: string;
  startedAt: number;

  launchers: Record<Provider, string>;
}

export interface Entry {
  ordinal: number;
  binding: Binding;

  reservedAt: number;
  dispatchedAt: number;
  sealedAt: number;

  expectedSessionSha256: string | null;

  receipt: Receipt;
}

interface Reservation {
  kind: "RESERVED";
  ordinal: number;
  binding: Binding;
  session: string | null;
  at: number;
}

interface Dispatch {
  kind: "DISPATCHED";
  ordinal: number;
  at: number;
}

interface Sealed {
  kind: "SEALED";
  ordinal: number;
  receipt: Receipt;
  at: number;
}

interface Failure {
  kind: "IN_DOUBT" | "QUARANTINED";
  ordinal: number;
  code: string;
  at: number;
}

type Event =
  | {
      kind: "START";
      header: Header;
    }
  | Reservation
  | Dispatch
  | Sealed
  | Failure;

const GENESIS = "0".repeat(64);

function publicEvent(event: Event): unknown {
  if (event.kind !== "RESERVED") {
    return event;
  }

  const {
    session,
    ...rest
  } = event;

  return {
    ...rest,

    expectedSessionSha256:
      session === null
        ? null
        : sha(session),
  };
}

function chainStep(
  seq: number,
  previous: string,
  projection: unknown
): string {
  assert(
    Number.isSafeInteger(seq) &&
    seq >= 1 &&
    seq <= 1009,

    "P04A_CHAIN_SEQUENCE"
  );

  checkHash(previous);

  return digest({
    domain: "veriboard-p04a-public-journal-v1",

    seq,

    previous,

    payload: encoded(projection),
  });
}

export function rebuildJournalHead(
  header: Header,
  entries: readonly Entry[]
): string {
  checkHeader(header);

  assert(
    entries.length <= POLICY.logicalRequests,

    "P04A_PUBLIC_CHAIN_SIZE"
  );

  let seq = 0;
  let head = GENESIS;

  const append = (value: unknown): void => {
    head = chainStep(
      ++seq,
      head,
      value
    );
  };

  append({
    kind: "START",
    header,
  });

  for (const [index, entry] of entries.entries()) {
    assert.equal(
      entry.ordinal,
      index + 1,

      "P04A_PUBLIC_CHAIN_ORDINAL"
    );

    append({
      kind: "RESERVED",

      ordinal: entry.ordinal,

      binding: entry.binding,

      expectedSessionSha256:
        entry.expectedSessionSha256,

      at: entry.reservedAt,
    });

    append({
      kind: "DISPATCHED",

      ordinal: entry.ordinal,

      at: entry.dispatchedAt,
    });

    append({
      kind: "SEALED",

      ordinal: entry.ordinal,

      receipt: entry.receipt,

      at: entry.sealedAt,
    });
  }

  assert.equal(
    seq,

    1 + entries.length * 3,

    "P04A_PUBLIC_CHAIN_COUNT"
  );

  return head;
}

export function assertJournalHead(
  header: Header,
  entries: readonly Entry[],
  expected: string
): void {
  checkHash(expected);

  assert.equal(
    rebuildJournalHead(header, entries),

    expected,

    "P04A_PUBLIC_JOURNAL_HEAD_DRIFT"
  );
}

export interface State {
  header: Header;

  entries: Entry[];

  parents: Map<string, Parent>;

  blocked: {
    ordinal: number;
    state: "IN_DOUBT" | "QUARANTINED";
    code: string;
  } | null;

  journalHead: string;
}

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function checkHeader(h: Header): void {
  exact(h, [
    "batch",
    "registry",
    "registration",
    "protocol",
    "runId",
    "startedAt",
    "launchers",
  ]);

  assert.equal(h.batch, BATCH);
  assert.equal(h.registry, REGISTRY);

  checkHash(h.registration);

  assert.match(h.protocol, /^[a-f0-9]{40}$/);
  assert.match(h.runId, UUID);

  count(h.startedAt);

  exact(h.launchers, ["codex", "grok"]);

  checkHash(h.launchers.codex);
  checkHash(h.launchers.grok);

  assert.deepEqual(
    h.launchers,

    LAUNCHER_PINS,

    "P04A_UNREGISTERED_LAUNCHER"
  );
}

function claimName(ordinal: number): string {
  assert(
    Number.isSafeInteger(ordinal) &&
    ordinal >= 1 &&
    ordinal <= 336
  );

  return String(ordinal).padStart(3, "0") + ".claim";
}

function checkSqliteFile(path: string): void {
  const stat = lstatSync(path, {
    throwIfNoEntry: false,
  });

  if (stat === undefined) return;

  assert(
    stat.isFile() &&
    !stat.isSymbolicLink() &&
    stat.nlink === 1,

    "P04A_SQLITE_PATH"
  );

  checkedRegular(path);
}

export class Book {
  readonly db: DatabaseSync;
  readonly claims: string;

  private next = 1;
  private head = "0".repeat(64);

  constructor(dir: string, initialize: boolean) {
    const dbPath = join(
      checkedDirectory(dir),
      "journal.sqlite"
    );

    this.claims = join(dir, "claims");

    if (initialize) {
      assert(
        !lstatSync(dbPath, {
          throwIfNoEntry: false,
        }),
        "P04A_ALREADY_INITIALIZED"
      );

      mkdirSync(this.claims, { mode: 0o700 });
    } else {
      checkedRegular(dbPath);
    }

    checkedDirectory(this.claims);

    for (const suffix of [
      "",
      "-journal",
      "-wal",
      "-shm",
    ]) {
      checkSqliteFile(dbPath + suffix);
    }

    this.db = new DatabaseSync(dbPath);

    try {
      this.db.exec(`
        PRAGMA busy_timeout = 0;
        PRAGMA trusted_schema = OFF;
        PRAGMA journal_mode = DELETE;
        PRAGMA synchronous = FULL;
        PRAGMA foreign_keys = ON;
        PRAGMA recursive_triggers = ON;
      `);

      assert.equal(
        this.db.prepare(
          "PRAGMA synchronous"
        ).get()!.synchronous,

        2,

        "P04A_SQLITE_SYNC_MODE"
      );

      assert.equal(
        this.db.prepare(
          "PRAGMA journal_mode"
        ).get()!.journal_mode,

        "delete",

        "P04A_SQLITE_JOURNAL_MODE"
      );

      assert.equal(
        this.db.prepare(
          "PRAGMA recursive_triggers"
        ).get()!.recursive_triggers,

        1,

        "P04A_SQLITE_RECURSIVE_TRIGGERS"
      );

      if (initialize) {
        this.db.exec(`
          CREATE TABLE events (
            seq INTEGER PRIMARY KEY,
            previous TEXT NOT NULL,
            payload TEXT NOT NULL,
            hash TEXT NOT NULL UNIQUE
          ) STRICT;

          CREATE TRIGGER append_only
          BEFORE INSERT ON events
          WHEN
            NEW.seq != (
              SELECT COALESCE(MAX(seq), 0) + 1
              FROM events
            )

            OR NEW.seq < 1
            OR NEW.seq > 1009

            OR NEW.previous != COALESCE(
              (
                SELECT hash
                FROM events
                ORDER BY seq DESC
                LIMIT 1
              ),
              '${"0".repeat(64)}'
            )

            OR EXISTS (
              SELECT 1
              FROM events
              WHERE hash = NEW.hash
            )

            OR length(NEW.hash) != 64
            OR length(NEW.previous) != 64

            OR NEW.hash GLOB '*[^0-9a-f]*'
            OR NEW.previous GLOB '*[^0-9a-f]*'

          BEGIN
            SELECT RAISE(ABORT, 'P04A_NOT_APPEND');
          END;

          CREATE TRIGGER immutable_update
          BEFORE UPDATE ON events
          BEGIN
            SELECT RAISE(ABORT, 'IMMUTABLE_EVENT');
          END;

          CREATE TRIGGER immutable_delete
          BEFORE DELETE ON events
          BEGIN
            SELECT RAISE(ABORT, 'IMMUTABLE_EVENT');
          END;
        `);
      }

      const integrity = this.db
        .prepare("PRAGMA integrity_check")
        .all();

      assert.equal(integrity.length, 1);
      assert.equal(integrity[0]!.integrity_check, "ok");

      const triggers = this.db.prepare(`
        SELECT name
        FROM sqlite_schema
        WHERE type = 'trigger'
        ORDER BY name
      `).all();

      assert.deepEqual(
        triggers.map(r => r.name),

        [
          "append_only",
          "immutable_delete",
          "immutable_update",
        ],

        "P04A_SQLITE_TRIGGER_SET"
      );

      this.events();
    } catch (e) {
      this.db.close();
      throw e;
    }
  }

  close(): void {
    this.db.close();
  }

  events(): Event[] {
    const rows = this.db.prepare(`
      SELECT seq, previous, payload, hash
      FROM events
      ORDER BY seq
    `).all();

    assert(
      rows.length <= 1 + 336 * 3,
      "P04A_JOURNAL_SIZE"
    );

    let head = "0".repeat(64);

    const events: Event[] = [];

    for (const [index, row] of rows.entries()) {
      const seq = index + 1;

      assert.equal(row.seq, seq);
      assert.equal(row.previous, head);

      assert.equal(typeof row.payload, "string");

      const payload = row.payload as string;

      const event = JSON.parse(payload) as Event;

      assert.equal(
        encoded(event),
        payload,
        "P04A_EVENT_CANONICAL"
      );

      const expected = chainStep(
        seq,

        head,

        publicEvent(event)
      );

      assert.equal(
        row.hash,
        expected,
        "P04A_EVENT_CHAIN"
      );

      head = expected;

      events.push(event);
    }

    this.head = head;
    this.next = rows.length + 1;

    return events;
  }

  append(event: Event): void {
    const seq = this.next;

    const previous = this.head;

    const payload = encoded(event);

    const hash = chainStep(
      seq,

      previous,

      publicEvent(event)
    );

    // 每次 INSERT 都是独立的 FULL 同步事务。
    const result = this.db.prepare(`
      INSERT INTO events(seq, previous, payload, hash)
      VALUES (?, ?, ?, ?)
    `).run(
      seq,
      previous,
      payload,
      hash
    );

    assert.equal(result.changes, 1);

    this.head = hash;
    this.next++;
  }

  claim(r: Reservation): void {
    const path = join(
      checkedDirectory(this.claims),
      claimName(r.ordinal)
    );

    const bytes = digest(r) + "\n";

    writeFileSync(path, bytes, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
      flush: true,
    });

    assert.equal(
      readFileSync(checkedRegular(path), "utf8"),
      bytes
    );
  }

  get journalHead(): string {
    return this.head;
  }
}

export async function withBook<T>(
  directory: string,
  initialize: boolean,
  callback: (book: Book) => Promise<T>
): Promise<T> {
  const dir = checkedDirectory(directory);

  const lockPath = join(dir, "lease.sqlite");

  for (const suffix of [
    "",
    "-journal",
    "-wal",
    "-shm",
  ]) {
    checkSqliteFile(lockPath + suffix);
  }

  const lease = new DatabaseSync(lockPath);

  let locked = false;

  try {
    lease.exec(`
      PRAGMA busy_timeout = 0;
      PRAGMA journal_mode = DELETE;
      BEGIN EXCLUSIVE;
    `);

    locked = true;

    const book = new Book(dir, initialize);

    try {
      return await callback(book);
    } finally {
      book.close();
    }
  } finally {
    try {
      if (locked) lease.exec("ROLLBACK");
    } finally {
      lease.close();
    }
  }
}

export function parentOf(entry: Entry): Parent {
  return {
    id: entry.binding.slotId,
    requestHash: entry.binding.requestHash,
    responseSha256: entry.receipt.responseSha256,
    rawText: entry.receipt.rawText,
  };
}

export function jobAt(
  plan: Plan,
  ordinal: number,
  parents: Map<string, Parent>
): Job {
  const slot = plan.slots[ordinal - 1];

  assert(slot, "P04A_SLOT_RANGE");

  const parent = slot.parentId === null
    ? undefined
    : parents.get(slot.parentId);

  return materialize(slot, parent);
}

export function verifyEntries(
  plan: Plan,
  header: Header,
  entries: Entry[]
): Map<string, Parent> {
  checkHeader(header);

  assert(
    Array.isArray(entries) &&
    entries.length <= 336,
    "P04A_ENTRY_COUNT"
  );

  const parents = new Map<string, Parent>();

  const hashes = new Set<string>();
  const sessions = new Set<string>();
  const requests = new Set<string>();

  let previous = header.startedAt;

  let previousGrokEnd: number | null = null;

  for (const [index, entry] of entries.entries()) {
    exact(entry, [
      "ordinal",
      "binding",
      "reservedAt",
      "dispatchedAt",
      "sealedAt",
      "expectedSessionSha256",
      "receipt",
    ]);

    const ordinal = index + 1;

    assert.equal(entry.ordinal, ordinal);

    const job = jobAt(plan, ordinal, parents);

    assert.deepEqual(
      entry.binding,
      job.binding,
      "P04A_REQUEST_DRIFT"
    );

    assert(
      !hashes.has(entry.binding.requestHash),
      "P04A_REQUEST_REUSE"
    );

    hashes.add(entry.binding.requestHash);

    count(entry.reservedAt);
    count(entry.dispatchedAt);
    count(entry.sealedAt);

    assert(
      entry.reservedAt >= previous &&
      entry.dispatchedAt >= entry.reservedAt &&
      entry.sealedAt >= entry.dispatchedAt,
      "P04A_EVENT_TIME_ORDER"
    );

    if (job.slot.provider === "grok") {
      checkHash(entry.expectedSessionSha256);

      if (previousGrokEnd !== null) {
        assert(
          entry.dispatchedAt - previousGrokEnd >=
            POLICY.providers.grok.minimumIntervalMs,

          "P04A_GROK_INTERVAL"
        );
      }

      previousGrokEnd = entry.sealedAt;
    } else {
      assert.equal(entry.expectedSessionSha256, null);
    }

    verifyReceipt(
      job,
      entry.expectedSessionSha256,
      entry.receipt
    );

    const r = entry.receipt;

    assert(
      !sessions.has(r.sessionSha256),
      "P04A_SESSION_REUSE"
    );

    sessions.add(r.sessionSha256);

    if (r.requestIdSha256 !== null) {
      assert(
        !requests.has(r.requestIdSha256),
        "P04A_PROVIDER_REQUEST_REUSE"
      );

      requests.add(r.requestIdSha256);
    }

    parents.set(job.slot.id, parentOf(entry));

    previous = entry.sealedAt;
  }

  return parents;
}

export function inspect(
  book: Book,
  plan: Plan,
  registration: string,
  protocol: string
): State {
  const events = book.events();

  const first = events[0];

  assert(
    first?.kind === "START",
    "P04A_START_REQUIRED"
  );

  exact(first, ["kind", "header"]);

  const header = first.header;

  checkHeader(header);

  assert.equal(header.registration, registration);
  assert.equal(header.protocol, protocol);

  const entries: Entry[] = [];

  const parents = new Map<string, Parent>();

  const claims = new Set(
    readdirSync(
      checkedDirectory(book.claims)
    )
  );

  let blocked: State["blocked"] = null;

  let cursor = 1;

  while (cursor < events.length) {
    const r = events[cursor++]!;

    assert.equal(r.kind, "RESERVED");

    if (r.kind !== "RESERVED") {
      throw Error("P04A_RESERVATION_REQUIRED");
    }

    exact(r, [
      "kind",
      "ordinal",
      "binding",
      "session",
      "at",
    ]);

    const ordinal = entries.length + 1;

    assert.equal(r.ordinal, ordinal);

    const job = jobAt(plan, ordinal, parents);

    assert.deepEqual(
      r.binding,
      job.binding,
      "P04A_RESERVATION_DRIFT"
    );

    count(r.at);

    if (job.slot.provider === "grok") {
      assert(
        typeof r.session === "string" &&
        UUID.test(r.session),
        "P04A_SESSION_UUID"
      );
    } else {
      assert.equal(r.session, null);
    }

    const name = claimName(ordinal);

    const exists = claims.delete(name);

    if (exists) {
      assert.equal(
        readFileSync(
          checkedRegular(join(book.claims, name)),
          "utf8"
        ),

        digest(r) + "\n",

        "P04A_CLAIM_DRIFT"
      );
    }

    const d = events[cursor];

    if (d === undefined) {
      blocked = {
        ordinal,

        state: "IN_DOUBT",

        code: "P04A_INTERRUPTED_RESERVATION",
      };

      break;
    }

    assert(exists, "P04A_MISSING_CLAIM");

    assert.equal(d.kind, "DISPATCHED");

    if (d.kind !== "DISPATCHED") {
      throw Error("P04A_DISPATCH_REQUIRED");
    }

    exact(d, ["kind", "ordinal", "at"]);

    assert.equal(d.ordinal, ordinal);
    assert(count(d.at) >= r.at);

    cursor++;

    const result = events[cursor];

    if (result === undefined) {
      blocked = {
        ordinal,
        state: "IN_DOUBT",
        code: "P04A_INTERRUPTED_DISPATCH",
      };

      break;
    }

    cursor++;

    assert(
      result.kind === "SEALED" ||
      result.kind === "IN_DOUBT" ||
      result.kind === "QUARANTINED",
      "P04A_TERMINAL_REQUIRED"
    );

    assert.equal(result.ordinal, ordinal);
    assert(count(result.at) >= d.at);

    if (result.kind !== "SEALED") {
      exact(result, [
        "kind",
        "ordinal",
        "code",
        "at",
      ]);

      assert.match(
        result.code,
        /^[A-Z][A-Z0-9_]{2,100}$/
      );

      blocked = {
        ordinal,
        state: result.kind,
        code: result.code,
      };

      assert.equal(
        cursor,
        events.length,
        "P04A_EVENT_AFTER_FAILURE"
      );

      break;
    }

    exact(result, [
      "kind",
      "ordinal",
      "receipt",
      "at",
    ]);

    const entry: Entry = {
      ordinal,

      binding: r.binding,

      reservedAt: r.at,
      dispatchedAt: d.at,
      sealedAt: result.at,

      expectedSessionSha256: r.session === null
        ? null
        : sha(r.session),

      receipt: result.receipt,
    };

    verifyReceipt(
      job,
      entry.expectedSessionSha256,
      entry.receipt
    );

    entries.push(entry);

    parents.set(job.slot.id, parentOf(entry));
  }

  assert.equal(
    claims.size,
    0,
    "P04A_ORPHAN_CLAIM"
  );

  const verified = verifyEntries(
    plan,
    header,
    entries
  );

  if (blocked === null) {
    assertJournalHead(
      header,
      entries,
      book.journalHead
    );
  }

  return {
    header,
    entries,
    parents: verified,
    blocked,
    journalHead: book.journalHead,
  };
}

export interface Driver {
  now(): number;

  sleep(ms: number): Promise<void>;

  prepare(job: Job): Prepared;

  stopping(): boolean;

  progress?(entry: Entry): void;

  /**
   * 仅供离线故障注入。
   * 正式 CLI 不提供对应命令行参数。
   */
  fault?(
    stage: "RESERVED" | "DISPATCHED" | "BEFORE_SEAL",
    ordinal: number
  ): void;
}

export const productionClock = {
  now: () => Date.now(),

  sleep: async (ms: number) => {
    await delay(ms);
  },
};

export function initialHeader(
  registration: string,
  protocol: string,
  launchers: Header["launchers"],
  at = Date.now()
): Header {
  const header: Header = {
    batch: BATCH,
    registry: REGISTRY,
    registration,
    protocol,

    runId: randomUUID(),
    startedAt: at,

    launchers,
  };

  checkHeader(header);

  return header;
}

export function targetOrdinal(
  provider: Provider,
  limit: number
): number {
  count(limit);

  if (provider === "codex") {
    assert(
      limit >= 1 && limit <= 264,
      "P04A_CODEX_LIMIT"
    );

    return limit;
  }

  assert.equal(provider, "grok");

  assert(
    GATES.some(n => n === limit),
    "P04A_GROK_LIMIT"
  );

  return 264 + limit;
}

export async function advance(
  book: Book,

  plan: Plan,

  registration: string,

  protocol: string,

  provider: Provider,

  limit: number,

  driver: Driver
): Promise<State> {
  const state = inspect(
    book,
    plan,
    registration,
    protocol
  );

  assert.equal(
    state.blocked,
    null,
    "P04A_BLOCKED_UNRESOLVED"
  );

  const target = targetOrdinal(provider, limit);

  if (provider === "grok") {
    assert(
      state.entries.length >= 264,
      "P04A_CODEX_PHASE_INCOMPLETE"
    );
  }

  if (state.entries.length >= target) {
    return state;
  }

  const sessions = new Set(
    state.entries.map(e => e.receipt.sessionSha256)
  );

  const requests = new Set(
    state.entries
      .map(e => e.receipt.requestIdSha256)
      .filter((x): x is string => x !== null)
  );

  while (state.entries.length < target) {
    if (driver.stopping()) break;

    const ordinal = state.entries.length + 1;

    const job = jobAt(
      plan,
      ordinal,
      state.parents
    );

    assert.equal(
      job.slot.provider,
      provider,
      "P04A_PHASE_CROSSOVER"
    );

    const previous = state.entries.at(-1);

    const lastAt =
      previous?.sealedAt ??
      state.header.startedAt;

    assert(
      driver.now() >= lastAt,
      "P04A_CLOCK_REGRESSION"
    );

    if (
      provider === "grok" &&
      previous?.binding.providerId === "grok"
    ) {
      // 跨进程恢复时同样执行完整的保守间隔。
      await driver.sleep(
        POLICY.providers.grok.minimumIntervalMs
      );

      assert(
        driver.now() - previous.sealedAt >=
          POLICY.providers.grok.minimumIntervalMs,

        "P04A_GROK_INTERVAL"
      );
    }

    if (driver.stopping()) break;

    // 准备失败发生在 RESERVED 之前，不占用正式槽位。
    const prepared = driver.prepare(job);

    let sealedCommitted = false;

    try {
      if (driver.stopping()) break;

      const session =
        provider === "grok"
          ? randomUUID()
          : null;

      const reserved: Reservation = {
        kind: "RESERVED",
        ordinal,
        binding: job.binding,
        session,
        at: count(driver.now()),
      };

      book.append(reserved);

      book.claim(reserved);

      driver.fault?.("RESERVED", ordinal);

      const dispatched: Dispatch = {
        kind: "DISPATCHED",
        ordinal,
        at: count(driver.now()),
      };

      assert(dispatched.at >= reserved.at);

      book.append(dispatched);

      driver.fault?.("DISPATCHED", ordinal);

      let receipt: Receipt;

      try {
        receipt = await prepared.invoke(session);

        verifyReceipt(
          job,
          session === null ? null : sha(session),
          receipt
        );

        assert(
          !sessions.has(receipt.sessionSha256),
          "P04A_SESSION_REUSE"
        );

        if (receipt.requestIdSha256 !== null) {
          assert(
            !requests.has(receipt.requestIdSha256),
            "P04A_PROVIDER_REQUEST_REUSE"
          );
        }
      } catch (e) {
        const unknown = e instanceof InDoubt;

        const failure: Failure = {
          kind: unknown
            ? "IN_DOUBT"
            : "QUARANTINED",

          ordinal,

          code: unknown
            ? "P04A_TRANSPORT_UNCERTAIN"
            : e instanceof Quarantined
              ? e.diagnostic
              : "P04A_RECEIPT_REJECTED",

          at: Math.max(
            dispatched.at,
            count(driver.now())
          ),
        };

        book.append(failure);

        throw Error(
          unknown
            ? "P04A_IN_DOUBT"
            : "P04A_QUARANTINED"
        );
      }

      driver.fault?.("BEFORE_SEAL", ordinal);

      const sealed: Sealed = {
        kind: "SEALED",
        ordinal,
        receipt,
        at: count(driver.now()),
      };

      assert(
        sealed.at >= dispatched.at,
        "P04A_CLOCK_REGRESSION"
      );

      book.append(sealed);

      // 只有同步追加事务成功返回后才授予清理资格。
      sealedCommitted = true;

      const entry: Entry = {
        ordinal,

        binding: job.binding,

        reservedAt: reserved.at,
        dispatchedAt: dispatched.at,
        sealedAt: sealed.at,

        expectedSessionSha256:
          session === null ? null : sha(session),

        receipt,
      };

      sessions.add(receipt.sessionSha256);

      if (receipt.requestIdSha256 !== null) {
        requests.add(receipt.requestIdSha256);
      }

      state.entries.push(entry);

      state.parents.set(
        job.slot.id,
        parentOf(entry)
      );

      driver.progress?.(entry);
    } finally {
      prepared.close(sealedCommitted);
    }
  }

  return inspect(
    book,
    plan,
    registration,
    protocol
  );
}

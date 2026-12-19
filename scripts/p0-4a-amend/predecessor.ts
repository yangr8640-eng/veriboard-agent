import assert from "node:assert/strict";

import {
  DatabaseSync,
} from "node:sqlite";

import {
  lstatSync,
  readdirSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  ROOT,
} from "../p0-4b/registry.ts";

import {
  readBytes,
} from "../p0-4b/formal-base.ts";

import {
  checkedDirectory,
  checkedRegular,
} from "../../apps/project-workspace/src/tree.ts";

import {
  verifyEntries,
  assertJournalHead,

  type Header,
  type Entry,
} from "../p0-4a/ledger.ts";

import {
  usageTotals,
} from "../p0-4a/report.ts";

import {
  type Plan,
} from "../p0-4a/core.ts";

import {
  P,
  sha,
  digest,
  encoded,
  exact,
  grokJob,
} from "./protocol.ts";

export const ORIGINAL = join(
  ROOT,
  ".cache",
  "p0-4a",
  "first"
);

const DB = join(
  ORIGINAL,
  "journal.sqlite"
);

const ANCHOR = join(
  ROOT,
  ".cache",
  "p0-4a-first-run.anchor"
);

const CLAIMS = join(
  ORIGINAL,
  "claims"
);

export interface Prefix {
  header: Header;

  entries: Entry[];
}

export function oldHash(
  seq: number,
  previous: string,
  event: unknown
): string {
  return digest({
    domain:
      "veriboard-p04a-public-journal-v1",

    seq,

    previous,

    payload: encoded(event),
  });
}

export function oldTail(plan: Plan) {
  const job = grokJob(plan, 277);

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
    P.promptBytes
  );

  const reserved = {
    kind: "RESERVED",

    ordinal: 277,

    binding: job.binding,

    expectedSessionSha256: P.session,

    at: P.reservedAt,
  };

  const dispatched = {
    kind: "DISPATCHED",

    ordinal: 277,

    at: P.dispatchedAt,
  };

  const failed = {
    kind: "QUARANTINED",

    ordinal: 277,

    code: "P04A_GROK_EXIT",

    at: P.failedAt,
  };

  assert.equal(
    oldHash(830, P.prefix, reserved),

    P.reservedHash
  );

  assert.equal(
    oldHash(
      831,
      P.reservedHash,
      dispatched
    ),

    P.dispatchedHash
  );

  assert.equal(
    oldHash(
      832,
      P.dispatchedHash,
      failed
    ),

    P.terminal
  );

  return [reserved, dispatched, failed];
}

export function verifyPrefix(
  plan: Plan,

  prefix: Prefix
): void {
  exact(prefix, ["header", "entries"]);

  const h = prefix.header;

  assert.equal(h.protocol, P.protocol);
  assert.equal(h.registration, P.registration);
  assert.equal(h.registry, P.registry);
  assert.equal(h.runId, P.runId);

  assert.equal(
    digest(h),
    P.anchor,

    "AMEND_HEADER_ANCHOR"
  );

  assert.equal(
    oldHash(
      1,
      "0".repeat(64),
      {
        kind: "START",
        header: h,
      }
    ),

    P.start
  );

  assert.equal(prefix.entries.length, 276);

  verifyEntries(
    plan,
    h,
    prefix.entries
  );

  assertJournalHead(
    h,

    prefix.entries,

    P.prefix
  );

  const usage = usageTotals(
    prefix.entries
  );

  assert.deepEqual(
    usage.codex,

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

    "AMEND_CODEX_PREFIX_USAGE"
  );

  assert.deepEqual(
    usage.grok,

    {
      requests: 12,

      input: 242795,
      output: 279141,
      reasoning: 278132,

      cacheRead: 27008,
      cacheWrite: 0,

      reportedTotal: 548944,
      reportedTotalCoverage: 12,

      truncated: 0,

      retryEvents: null,
      retryEventCoverage: 0,

      elapsedMs: 3717586,
    },

    "AMEND_GROK_PREFIX_USAGE"
  );

  assert(
    prefix.entries.at(-1)!.sealedAt <=
      P.reservedAt,

    "AMEND_OLD_TIME_ORDER"
  );

  assert(
    !prefix.entries.some(e =>
      e.receipt.sessionSha256 === P.session
    ),

    "AMEND_OLD_SESSION_REUSE"
  );

  oldTail(plan);
}

export function assertOriginalBytes(): void {
  checkedDirectory(ORIGINAL);
  checkedDirectory(CLAIMS);

  checkedRegular(DB);

  for (const suffix of [
    "-wal",
    "-shm",
    "-journal",
  ]) {
    assert.equal(
      lstatSync(DB + suffix, {
        throwIfNoEntry: false,
      }),

      undefined,

      "AMEND_SOURCE_SIDECAR"
    );
  }

  assert.equal(
    sha(readBytes(DB)),

    P.database,

    "AMEND_SOURCE_DATABASE_DRIFT"
  );

  assert.equal(
    readBytes(ANCHOR).toString("utf8"),

    P.anchor + "\n",

    "AMEND_SOURCE_ANCHOR_DRIFT"
  );

  assert.deepEqual(
    readdirSync(CLAIMS).sort(),

    Array.from(
      { length: 277 },

      (_, i) =>
        String(i + 1).padStart(3, "0") +
        ".claim"
    ),

    "AMEND_SOURCE_CLAIM_SET"
  );
}

export function readPredecessor(
  plan: Plan
): Prefix {
  assertOriginalBytes();

  const db = new DatabaseSync(
    DB,

    {
      readOnly: true,
    }
  );

  try {
    db.exec(`
      PRAGMA query_only = ON;
      PRAGMA trusted_schema = OFF;
    `);

    assert.equal(
      db.prepare(
        "PRAGMA query_only"
      ).get()!.query_only,

      1
    );

    const integrity =
      db.prepare("PRAGMA integrity_check").all();

    assert.equal(integrity.length, 1);

    assert.equal(
      integrity[0]!.integrity_check,

      "ok"
    );

    const rows = db.prepare(`
      SELECT seq, previous, payload, hash
      FROM events
      ORDER BY seq
    `).all();

    assert.equal(rows.length, 832);

    let head = "0".repeat(64);

    const events: any[] = [];

    for (const [index, row] of rows.entries()) {
      const seq = index + 1;

      assert.equal(row.seq, seq);
      assert.equal(row.previous, head);

      assert.equal(typeof row.payload, "string");

      const payload = row.payload as string;

      const raw = JSON.parse(payload);

      assert.equal(
        encoded(raw),

        payload,

        "AMEND_OLD_EVENT_ENCODING"
      );

      let projection = raw;

      if (raw.kind === "RESERVED") {
        exact(raw, [
          "kind",
          "ordinal",
          "binding",
          "session",
          "at",
        ]);

        if (raw.session !== null) {
          assert.match(
            raw.session,

            /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
          );
        }

        const claim = join(
          CLAIMS,

          String(raw.ordinal)
            .padStart(3, "0") +
            ".claim"
        );

        assert.equal(
          readBytes(claim).toString("utf8"),

          digest(raw) + "\n",

          "AMEND_OLD_CLAIM_DRIFT"
        );

        const { session, ...rest } = raw;

        projection = {
          ...rest,

          expectedSessionSha256:
            session === null
              ? null
              : sha(session),
        };
      }

      head = oldHash(
        seq,
        head,
        projection
      );

      assert.equal(
        row.hash,
        head,

        "AMEND_OLD_CHAIN_DRIFT"
      );

      if (seq === 829) {
        assert.equal(head, P.prefix);
      }

      events.push(projection);
    }

    assert.equal(head, P.terminal);

    const first = events[0];

    exact(first, ["kind", "header"]);

    assert.equal(first.kind, "START");

    const entries: Entry[] = [];

    for (let i = 0; i < 276; i++) {
      const n = 1 + i * 3;

      const r = events[n];
      const d = events[n + 1];
      const s = events[n + 2];

      assert.equal(r.kind, "RESERVED");
      assert.equal(d.kind, "DISPATCHED");
      assert.equal(s.kind, "SEALED");

      assert.equal(r.ordinal, i + 1);
      assert.equal(d.ordinal, i + 1);
      assert.equal(s.ordinal, i + 1);

      exact(d, ["kind", "ordinal", "at"]);

      exact(s, [
        "kind",
        "ordinal",
        "receipt",
        "at",
      ]);

      entries.push({
        ordinal: r.ordinal,

        binding: r.binding,

        reservedAt: r.at,
        dispatchedAt: d.at,
        sealedAt: s.at,

        expectedSessionSha256:
          r.expectedSessionSha256,

        receipt: s.receipt,
      });
    }

    assert.deepEqual(
      events.slice(829),

      oldTail(plan),

      "AMEND_OLD_INCIDENT_DRIFT"
    );

    const prefix: Prefix = {
      header: first.header,
      entries,
    };

    verifyPrefix(plan, prefix);

    return prefix;
  } finally {
    db.close();

    assertOriginalBytes();
  }
}

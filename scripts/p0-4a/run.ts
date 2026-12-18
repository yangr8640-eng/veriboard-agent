#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  lstatSync,
} from "node:fs";

import {
  join,
  resolve,
} from "node:path";

import {
  ROOT,
  repoGit,
  gitObjectId,
} from "../p0-4b/registry.ts";

import {
  successorBoundary,
  readBytes,
  assertPublicText,
} from "../p0-4b/formal-base.ts";

import {
  checkedDirectory,
  checkedRegular,
} from "../../apps/project-workspace/src/tree.ts";

import {
  BASE,
  BATCH,
  REGISTRY,
  POLICY,

  sha,
  digest,
  encoded,
  publicText,
  checkHash,
  exact,

  makePlan,
  registrationSlots,

  type Plan,
  type Provider,
} from "./core.ts";

import {
  launcher,
  prepareLive,
} from "./process.ts";

import {
  withBook,
  initialHeader,
  inspect,
  advance,
  productionClock,
  verifyEntries,
  assertJournalHead,

  type Header,
  type Entry,
  type State,
} from "./ledger.ts";

import {
  buildReport,
  usageTotals,
} from "./report.ts";

import {
  load as loadLegacy,
  generate as generateLegacy,
} from "../../benchmarks/ablation-3d/registry.ts";

const SOURCE = "scripts/p0-4a";

const DOCUMENTS = "docs/p0-4a";

const FILES = [
  "core.ts",
  "provider.ts",
  "process.ts",
  "ledger.ts",
  "report.ts",
  "run.ts",
  "plan.test.ts",
  "offline.test.ts",
] as const;

const SOURCE_FILES = [
  ...FILES.map(name => SOURCE + "/" + name),

  DOCUMENTS + "/PROTOCOL.md",
];

const REG_FILE = DOCUMENTS + "/registration.json";

const REG_LOCK = DOCUMENTS + "/registration.sha256";

const FREEZE_FILES = [
  ...SOURCE_FILES,
  REG_FILE,
  REG_LOCK,
].sort();

const CACHE_PARENT = join(ROOT, ".cache");

const CACHE = join(CACHE_PARENT, "p0-4a");

const FIRST = join(CACHE, "first");

const START_LOCK = join(
  CACHE_PARENT,
  "p0-4a-first-run.anchor"
);

const EVIDENCE = "evidence-v1.json";

const EVIDENCE_LOCK = "evidence-v1.sha256";

let stopping = false;

function git(...args: string[]): string {
  return repoGit(...args).toString("utf8").trim();
}

function gitPaths(...args: string[]): string[] {
  const bytes = repoGit(...args);

  if (bytes.length === 0) return [];

  assert.equal(bytes.at(-1), 0);

  return new TextDecoder(
    "utf-8",
    { fatal: true }
  ).decode(bytes)
    .split("\0")
    .filter(Boolean);
}

function exists(file: string): boolean {
  return lstatSync(file, {
    throwIfNoEntry: false,
  }) !== undefined;
}

function directory(path: string): string {
  if (!exists(path)) {
    mkdirSync(path, { mode: 0o700 });
  }

  return checkedDirectory(path);
}

function safeRead(path: string): string {
  const bytes = readBytes(path);

  const text = new TextDecoder(
    "utf-8",
    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(bytes);

  assert(
    !text.startsWith("\uFEFF") &&
    !text.includes("\r"),
    "P04A_FILE_ENCODING"
  );

  return text;
}

function publicWrite(
  path: string,
  text: string
): void {
  assertPublicText(text);

  checkedDirectory(
    join(path, "..")
  );

  writeFileSync(path, text, {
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
    text
  );
}

export async function registration(plan: Plan) {
  const sources = Object.fromEntries(
    SOURCE_FILES
      .slice()
      .sort()
      .map(file => {
        const text = safeRead(
          join(ROOT, file)
        );

        assertPublicText(text);

        return [file, sha(text)];
      })
  );

  return {
    schemaVersion:
      "veriboard-p04a-registration-v1",

    batch: BATCH,

    historicalBaseCommit: BASE,

    historicalRegistry: REGISTRY,

    sourcePolicy:
      "frozen_v10_cases_prompts_scoring_no_record_reuse",

    policy: POLICY,

    sources,

    cohort: plan.cases.map(c => ({
      id: c.id,

      hard: c.hard,

      track: c.x.k,

      sourceId: c.source.id,

      caseSha256: digest(c),
    })),

    slots: registrationSlots(plan),
  };
}

async function freeze(
  plan: Plan
): Promise<string> {
  assert.equal(
    git("rev-parse", "HEAD"),
    BASE,
    "P04A_FREEZE_BASE"
  );

  directory(join(ROOT, "docs"));

  directory(join(ROOT, DOCUMENTS));

  const text = encoded(await registration(plan));

  publicText(text);

  const hash = sha(text);

  const file = join(ROOT, REG_FILE);
  const lock = join(ROOT, REG_LOCK);

  if (!exists(file)) {
    assert(!exists(lock), "P04A_ORPHAN_LOCK");

    publicWrite(file, text);
  }

  assert.equal(safeRead(file), text);

  if (!exists(lock)) {
    publicWrite(lock, hash + "\n");
  }

  assert.equal(safeRead(lock), hash + "\n");

  return hash;
}

async function verifyRegistration(
  plan: Plan
): Promise<string> {
  const text = encoded(await registration(plan));

  publicText(text);

  const hash = sha(text);

  assert.equal(
    safeRead(join(ROOT, REG_FILE)),
    text,
    "P04A_REGISTRATION_DRIFT"
  );

  assert.equal(
    safeRead(join(ROOT, REG_LOCK)),
    hash + "\n",
    "P04A_REGISTRATION_LOCK"
  );

  const pin =
    process.env.VB_P04A_REGISTRATION_SHA256;

  if (pin !== undefined) {
    assert.equal(
      pin,
      hash,
      "P04A_EXTERNAL_REGISTRATION_PIN"
    );
  }

  return hash;
}

function checkSources(): void {
  const dir = checkedDirectory(
    join(ROOT, SOURCE)
  );

  assert.deepEqual(
    readdirSync(dir).sort(),

    [...FILES].sort(),

    "P04A_SOURCE_CLOSURE"
  );

  for (const file of SOURCE_FILES) {
    assertPublicText(
      safeRead(join(ROOT, file))
    );
  }
}

function checkCommitted(
  registration: string,
  live: boolean
): string {
  const protocol = process.env.VB_P04A_PROTOCOL_SHA;

  assert(
    protocol &&
    /^[a-f0-9]{40}$/.test(protocol),
    "P04A_PROTOCOL_PIN_REQUIRED"
  );

  assert.equal(
    process.env.VB_P04A_REGISTRATION_SHA256,

    registration,

    "P04A_REGISTRATION_PIN_REQUIRED"
  );

  assert.equal(
    git("show", "-s", "--format=%P", protocol),

    BASE,

    "P04A_PROTOCOL_PARENT"
  );

  const changed = gitPaths(
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--name-only",
    "-z",
    BASE,
    protocol,
    "--"
  );

  assert.deepEqual(
    changed.sort(),
    FREEZE_FILES,
    "P04A_COMMIT_SCOPE"
  );

  repoGit(
    "merge-base",
    "--is-ancestor",
    protocol,
    "HEAD"
  );

  for (const file of FREEZE_FILES) {
    const bytes = readBytes(join(ROOT, file));

    const oid = gitObjectId("blob", bytes);

    const frozen = git(
      "rev-parse",
      protocol + ":" + file
    );

    assert.equal(
      oid,
      frozen,
      "P04A_FREEZE_BYTES"
    );

    assert.equal(
      git("rev-parse", "HEAD:" + file),
      frozen,
      "P04A_HEAD_BYTES"
    );

    assert.equal(
      git("rev-parse", ":" + file),
      frozen,
      "P04A_INDEX_BYTES"
    );
  }

  if (live) {
    assert.equal(
      git("rev-parse", "HEAD"),

      protocol,

      "P04A_LIVE_HEAD"
    );

    assert.equal(
      git("rev-parse", "refs/remotes/origin/main"),

      protocol,

      "P04A_PUSH_REQUIRED"
    );

    assert.equal(
      git(
        "status",
        "--porcelain=v1",
        "--untracked-files=no"
      ),

      "",

      "P04A_TRACKED_WORKTREE_DIRTY"
    );

    assert(
      process.env.CI !== "true",

      "P04A_CI_LIVE_FORBIDDEN"
    );
  }

  return protocol;
}

function checkAnchor(
  header: Header
): void {
  assert.equal(
    safeRead(START_LOCK),

    digest(header) + "\n",

    "P04A_FIRST_RUN_ANCHOR"
  );
}

function status(state: State) {
  return {
    batch: BATCH,

    runId: state.header.runId,

    sealed: state.entries.length,

    codexSealed: state.entries.filter(
      e => e.binding.providerId === "codex"
    ).length,

    grokSealed: state.entries.filter(
      e => e.binding.providerId === "grok"
    ).length,

    complete:
      state.blocked === null &&
      state.entries.length === 336,

    blocked: state.blocked,

    journalHead: state.journalHead,

    usage: usageTotals(state.entries),

    hardwareRelease: "HOLD",
  };
}

function verifySignedSource(): void {
  const registry = loadLegacy(REGISTRY);

  const regenerated = generateLegacy(
    registry.key,
    registry.receipt
  );

  assert.equal(
    sha(JSON.stringify(regenerated) + "\n"),

    REGISTRY,

    "P04A_SIGNED_SOURCE_DRIFT"
  );
}

async function initialize(
  registration: string,
  protocol: string
) {
  // 只读取启动器字节，不启动任何模型。
  const launchers = {
    codex: launcher("codex").sha256,
    grok: launcher("grok").sha256,
  };

  directory(CACHE_PARENT);
  directory(CACHE);

  assert(
    !exists(START_LOCK) &&
    !exists(FIRST),

    "P04A_FIRST_RUN_ALREADY_EXISTS"
  );

  const header = initialHeader(
    registration,
    protocol,
    launchers
  );

  mkdirSync(FIRST, { mode: 0o700 });

  await withBook(FIRST, true, async book => {
    book.append({
      kind: "START",
      header,
    });
  });

  publicWrite(
    START_LOCK,

    digest(header) + "\n"
  );

  checkAnchor(header);

  return {
    initialized: true,

    runId: header.runId,
    registration,
    protocol,
    launchers,

    externalModelCalls: 0,
  };
}

async function execute(
  plan: Plan,

  registration: string,

  protocol: string,

  provider: Provider,

  limit: number
) {
  process.on("SIGINT", () => {
    stopping = true;
  });

  process.on("SIGTERM", () => {
    stopping = true;
  });

  return withBook(
    FIRST,
    false,

    async book => {
      const old = inspect(
        book,
        plan,
        registration,
        protocol
      );

      checkAnchor(old.header);

      const state = await advance(
        book,
        plan,
        registration,
        protocol,
        provider,
        limit,

        {
          ...productionClock,

          stopping: () => stopping,

          prepare: job => prepareLive(
            job,

            old.header.launchers[
              job.slot.provider
            ]
          ),

          progress: entry => {
            console.log(JSON.stringify({
              event: "SEALED",

              ordinal: entry.ordinal,

              provider:
                entry.binding.providerId,

              requestHash:
                entry.binding.requestHash,

              elapsedMs:
                entry.receipt.timing.elapsedMs,

              usage: entry.receipt.usage,

              journalHead:
                book.journalHead,
            }));
          },
        }
      );

      checkAnchor(state.header);

      const target = provider === "codex"
        ? limit
        : 264 + limit;

      const stageComplete =
        state.blocked === null &&
        state.entries.length >= target;

      if (!stageComplete) {
        process.exitCode = stopping ? 130 : 1;
      }

      return {
        ...status(state),

        stopping,

        stageComplete,

        requestedCumulativeLimit: limit,

        targetOrdinal: target,
      };
    }
  );
}

interface Evidence {
  schemaVersion: string;
  header: Header;
  journalHead: string;
  entries: Entry[];
  report: Awaited<ReturnType<typeof buildReport>>;
}

async function seal(
  plan: Plan,
  registration: string,
  protocol: string
) {
  return withBook(
    FIRST,
    false,

    async book => {
      const state = inspect(
        book,
        plan,
        registration,
        protocol
      );

      checkAnchor(state.header);

      assert.equal(state.blocked, null);

      assert.equal(
        state.entries.length,
        336,
        "P04A_INCOMPLETE"
      );

      const first = await buildReport(
        plan,
        state.header,
        state.entries
      );

      const reread = inspect(
        book,
        plan,
        registration,
        protocol
      );

      assert.equal(
        reread.journalHead,
        state.journalHead
      );

      const second = await buildReport(
        plan,
        reread.header,
        reread.entries
      );

      assert.deepEqual(
        first,
        second,
        "P04A_REPLAY_DRIFT"
      );

      const evidence: Evidence = {
        schemaVersion:
          "veriboard-p04a-evidence-v1",

        header: state.header,

        journalHead: state.journalHead,

        entries: state.entries,

        report: first,
      };

      assertJournalHead(
        evidence.header,

        evidence.entries,

        evidence.journalHead
      );

      const bytes = encoded(evidence);

      publicText(bytes);

      const sealSha256 = sha(bytes);

      const file = join(CACHE, EVIDENCE);
      const lock = join(CACHE, EVIDENCE_LOCK);

      if (!exists(file)) {
        assert(!exists(lock));

        publicWrite(file, bytes);
      }

      assert.equal(safeRead(file), bytes);

      if (!exists(lock)) {
        publicWrite(lock, sealSha256 + "\n");
      }

      assert.equal(
        safeRead(lock),
        sealSha256 + "\n"
      );

      return {
        verified: true,
        complete: true,

        runId: state.header.runId,

        sealSha256,

        trials: first.trials,

        usage: first.observedUsage,

        budget: first.estimates,

        replayPasses: 2,

        externalModelCalls: 0,
      };
    }
  );
}

async function verifyEvidence(
  plan: Plan,
  registration: string,
  protocol: string,
  publicDirectory: boolean
) {
  const pin =
    process.env.VB_P04A_EVIDENCE_SHA256;

  checkHash(pin);

  const root = checkedDirectory(
    publicDirectory
      ? join(ROOT, DOCUMENTS)
      : CACHE
  );

  const bytes = safeRead(join(root, EVIDENCE));

  assert.equal(
    sha(bytes),
    pin,
    "P04A_EVIDENCE_DIGEST"
  );

  assert.equal(
    safeRead(join(root, EVIDENCE_LOCK)),
    pin + "\n"
  );

  publicText(bytes);

  const e = JSON.parse(bytes) as Evidence;

  assert.equal(
    encoded(e),
    bytes,
    "P04A_EVIDENCE_CANONICAL"
  );

  exact(e, [
    "schemaVersion",
    "header",
    "journalHead",
    "entries",
    "report",
  ]);

  assert.equal(
    e.schemaVersion,
    "veriboard-p04a-evidence-v1"
  );

  assert.equal(
    e.header.registration,
    registration
  );

  assert.equal(e.header.protocol, protocol);

  verifyEntries(
    plan,
    e.header,
    e.entries
  );

  assert.equal(
    e.entries.length,

    POLICY.logicalRequests,

    "P04A_PUBLIC_INCOMPLETE"
  );

  assertJournalHead(
    e.header,

    e.entries,

    e.journalHead
  );

  const report = await buildReport(
    plan,
    e.header,
    e.entries
  );

  assert.deepEqual(
    report,
    e.report,
    "P04A_STATISTICAL_DRIFT"
  );

  if (!publicDirectory) {
    await withBook(FIRST, false, async book => {
      const state = inspect(
        book,
        plan,
        registration,
        protocol
      );

      checkAnchor(state.header);

      assert.equal(state.blocked, null);

      assert.equal(
        state.journalHead,
        e.journalHead
      );

      assert.deepEqual(
        state.entries,
        e.entries
      );

      assert.deepEqual(
        state.header,
        e.header
      );
    });
  }

  return {
    verified: true,

    complete: true,

    publicDirectory,

    runId: e.header.runId,

    sealSha256: pin,

    trials: report.trials,

    usage: report.observedUsage,

    budget: report.estimates,

    externalModelCalls: 0,
  };
}

async function main(args: string[]) {
  assert.equal(
    Number(process.versions.node.split(".")[0]),
    24,
    "P04A_NODE_24_REQUIRED"
  );

  assert.equal(
    resolve(process.cwd()),
    resolve(ROOT),
    "P04A_REPOSITORY_ROOT"
  );

  const before = successorBoundary();

  for (const path of [
    CACHE_PARENT,
    CACHE,
    FIRST,
  ]) {
    if (exists(path)) {
      checkedDirectory(path);
    }
  }

  if (exists(START_LOCK)) {
    checkedRegular(START_LOCK);
  }

  const action = args.shift();

  try {
    checkSources();

    const plan = await makePlan();

    if (action === "freeze") {
      assert.equal(args.length, 0);

      const pin = await freeze(plan);

      return {
        frozen: true,

        registrationSha256: pin,

        slots: plan.slots.length,

        externalModelCalls: 0,
      };
    }

    const pin = await verifyRegistration(plan);

    if (action === "check" || action === "dry-run") {
      assert.equal(args.length, 0);

      return {
        verified: true,

        registrationSha256: pin,

        slots: plan.slots.length,

        protectedFiles: before.protectedFiles,

        policy: POLICY,

        externalModelCalls: 0,
      };
    }

    const live =
      action === "init" ||
      action === "codex" ||
      action === "grok";

    const protocol = checkCommitted(pin, live);

    switch (action) {
      case "committed": {
        assert.equal(args.length, 0);

        return {
          verified: true,
          registration: pin,
          protocol,
          externalModelCalls: 0,
        };
      }

      case "init": {
        assert.deepEqual(args, [
          "--initialize-first-run",
        ]);

        verifySignedSource();

        return await initialize(pin, protocol);
      }

      case "status": {
        assert.equal(args.length, 0);

        return await withBook(
          FIRST,
          false,

          async book => {
            const state = inspect(
              book,
              plan,
              pin,
              protocol
            );

            checkAnchor(state.header);

            return {
              ...status(state),
              externalModelCalls: 0,
            };
          }
        );
      }

      case "codex":
      case "grok": {
        assert.equal(args.length, 3);

        assert.equal(args[0], "--until");

        assert.match(
          args[1]!,
          /^[1-9][0-9]{0,2}$/
        );

        const limit = Number(args[1]);

        assert.equal(
          args[2],
          `--confirm-${action}-${limit}`,
          "P04A_LIVE_CONFIRMATION"
        );

        return await execute(
          plan,
          pin,
          protocol,
          action,
          limit
        );
      }

      case "seal": {
        assert.equal(args.length, 0);

        return await seal(
          plan,
          pin,
          protocol
        );
      }

      case "verify-local":
      case "published": {
        assert.equal(args.length, 0);

        return await verifyEvidence(
          plan,
          pin,
          protocol,
          action === "published"
        );
      }

      default:
        throw Error("P04A_UNKNOWN_COMMAND");
    }
  } finally {
    assert.deepEqual(
      successorBoundary(),

      before,

      "P04A_HISTORICAL_DRIFT"
    );

    checkSources();

    if (action !== "freeze") {
      assert.equal(
        await verifyRegistration(
          await makePlan()
        ),

        safeRead(
          join(ROOT, REG_LOCK)
        ).trim()
      );
    }
  }
}

if (import.meta.main) {
  try {
    const result = await main(
      process.argv.slice(2)
    );

    console.log(
      JSON.stringify(result, null, 2)
    );
  } catch (e) {
    const message =
      e instanceof Error
        ? e.message
        : "";

    const code =
      /^([A-Z][A-Z0-9_]{2,100})(?=[:\r\n]|$)/
        .exec(message)?.[1] ??
      "P04A_FAILURE";

    console.error(JSON.stringify({
      verified: false,
      batch: BATCH,
      code,
    }));

    process.exitCode = 1;
  }
}

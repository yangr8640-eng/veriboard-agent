#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  mkdirSync,
  writeFileSync,
  readdirSync,
  lstatSync,
} from "node:fs";

import {
  join,
  resolve,
  dirname,
} from "node:path";

import {
  ROOT,
  repoGit,
  gitObjectId,
} from "../p0-4b/registry.ts";

import {
  successorBoundary,
  assertPublicText,
  readBytes,
} from "../p0-4b/formal-base.ts";

import {
  checkedDirectory,
} from "../../apps/project-workspace/src/tree.ts";

import {
  makePlan,
  publicText,
  type Plan,
} from "../p0-4a/core.ts";

import {
  usageTotals,
} from "../p0-4a/report.ts";

import {
  P,
  RULES,
  HISTORICAL_FAILURE,

  sha,
  digest,
  encoded,
  checkHash,
} from "./protocol.ts";

import {
  readPredecessor,
  assertOriginalBytes,
} from "./predecessor.ts";

import {
  inspectIncident,
  verifyIncident,
  incidentDigest,
  readWitness,

  type Incident,
  type Locations,
} from "./incident.ts";

import {
  genesis,
  withJournal,
  reduceJournal,
  type Context,
  type State,
} from "./journal.ts";

import {
  liveDriver,
  advanceGate,
  recoverOne,
  currentState,
} from "./scheduler.ts";

import {
  evidence,
  verifyPublic,
} from "./evidence.ts";

const S = "scripts/p0-4a-amend";

const D = "docs/p0-4a-amend";

const SOURCE = [
  "protocol.ts",
  "predecessor.ts",
  "incident.ts",
  "journal.ts",
  "scheduler.ts",
  "evidence.ts",
  "run.ts",
  "offline.test.ts",
].map(name => `${S}/${name}`);

const DOC = D + "/AMENDMENT.md";

const INCIDENT = D + "/incident-277.json";

const REG = D + "/registration.json";

const LOCK = D + "/registration.sha256";

const SCOPE = [
  ...SOURCE,

  DOC,
  INCIDENT,
  REG,
  LOCK,
].sort();

const CACHE = join(
  ROOT,
  ".cache",
  "p0-4a-amend"
);

const FIRST = join(
  CACHE,
  "first"
);

const ANCHOR = join(
  ROOT,
  ".cache",
  "p0-4a-amend-first.anchor"
);

const EVIDENCE = "evidence-v1.json";

const SEAL = "evidence-v1.sha256";

const OLD_SOURCE = [
  "core.ts",
  "provider.ts",
  "process.ts",
  "ledger.ts",
  "report.ts",
  "run.ts",
  "plan.test.ts",
  "offline.test.ts",
].map(name => "scripts/p0-4a/" + name);

const ORIGINAL_FILES = [
  ...OLD_SOURCE,

  "docs/p0-4a/PROTOCOL.md",
  "docs/p0-4a/registration.json",
  "docs/p0-4a/registration.sha256",
].sort();

function exists(file: string): boolean {
  return lstatSync(file, {
    throwIfNoEntry: false,
  }) !== undefined;
}

function directory(path: string) {
  if (!exists(path)) {
    mkdirSync(path, {
      mode: 0o700,
    });
  }

  return checkedDirectory(path);
}

function git(...args: string[]) {
  return repoGit(...args)
    .toString("utf8")
    .trim();
}

function paths(...args: string[]) {
  const bytes = repoGit(...args);

  if (!bytes.length) return [];

  assert.equal(bytes.at(-1), 0);

  return new TextDecoder(
    "utf-8",
    { fatal: true }
  ).decode(bytes)
    .split("\0")
    .filter(Boolean)
    .sort();
}

function read(path: string): string {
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

    "AMEND_ENCODING"
  );

  return text;
}

function writeOnce(
  path: string,

  text: string
) {
  checkedDirectory(dirname(path));

  publicText(text);

  if (!exists(path)) {
    writeFileSync(path, text, {
      encoding: "utf8",

      flag: "wx",

      mode: 0o600,

      flush: true,
    });
  }

  assert.equal(
    read(path),

    text,

    "AMEND_WRITE_DRIFT"
  );
}

function env(name: string) {
  const value = process.env[name];

  assert(
    value && value.trim().length > 0,

    "AMEND_REQUIRED_ENV"
  );

  return value;
}

function locations(): Locations {
  return {
    sessionDirectory: env(
      "VB_P04A_INCIDENT_DIR"
    ),

    unifiedFile: env(
      "VB_P04A_UNIFIED_FILE"
    ),

    promptFile: env(
      "VB_P04A_INCIDENT_PROMPT"
    ),
  };
}

function verifyFile(
  file: string,

  revision: string
): void {
  const bytes = readBytes(join(ROOT, file));

  const oid = gitObjectId("blob", bytes);

  assert.equal(
    git(
      "rev-parse",
      revision + ":" + file
    ),

    oid,

    "AMEND_SOURCE_BLOB"
  );

  assert.equal(
    git("rev-parse", "HEAD:" + file),

    oid,

    "AMEND_HEAD_BLOB"
  );

  assert.equal(
    git("rev-parse", ":" + file),

    oid,

    "AMEND_INDEX_BLOB"
  );
}

export function originalBoundary(): void {
  repoGit(
    "merge-base",
    "--is-ancestor",
    P.protocol,
    "HEAD"
  );

  for (const file of ORIGINAL_FILES) {
    verifyFile(file, P.protocol);
  }

  assert.equal(
    sha(
      readBytes(join(
        ROOT,
        "docs/p0-4a/registration.json"
      ))
    ),

    P.registration
  );

  assert.deepEqual(
    readdirSync(
      checkedDirectory(
        join(ROOT, "scripts/p0-4a")
      )
    ).sort(),

    OLD_SOURCE.map(file =>
      file.split("/").at(-1)!
    ).sort()
  );

  assert.deepEqual(
    readdirSync(
      checkedDirectory(
        join(ROOT, "docs/p0-4a")
      )
    ).sort(),

    [
      "PROTOCOL.md",
      "registration.json",
      "registration.sha256",
    ].sort()
  );
}

function sourceBoundary(): void {
  assert.deepEqual(
    readdirSync(
      checkedDirectory(join(ROOT, S))
    ).sort(),

    SOURCE.map(file =>
      file.split("/").at(-1)!
    ).sort(),

    "AMEND_SOURCE_CLOSURE"
  );

  for (const file of [
    ...SOURCE,

    DOC,
  ]) {
    assertPublicText(
      read(join(ROOT, file))
    );
  }
}

function sources() {
  return Object.fromEntries(
    [...SOURCE, DOC]
      .sort()
      .map(file => [
        file,

        sha(read(join(ROOT, file))),
      ])
  );
}

function registration(
  incident: Incident
) {
  return {
    schemaVersion:
      "veriboard-p04a-amend-registration-v1",

    predecessor: P,

    rules: RULES,

    sourceSha256: sources(),

    firstIncidentSha256:
      sha(encoded(incident)),

    firstRecoveryApproval:
      incidentDigest(incident),

    originalAnswersReused: 276,

    originalCodexDispatches: 264,

    originalGrokDispatches: 13,

    originalStatus: "INCOMPLETE",

    amendmentAfterCollectionStarted: true,

    originalStudyPromptsChanged: false,

    originalScoringChanged: false,

    originalCohortChanged: false,

    externalModelCallsAtFreeze: 0,
  };
}

async function historicalProof(
  plan: Plan
) {
  const raw = await readWitness(
    locations(),

    HISTORICAL_FAILURE
  );

  return inspectIncident(
    plan,

    HISTORICAL_FAILURE,

    raw
  );
}

function registered(plan: Plan) {
  const bytes = read(join(ROOT, INCIDENT));

  publicText(bytes);

  const incident = JSON.parse(bytes) as Incident;

  verifyIncident(
    plan,

    HISTORICAL_FAILURE,

    incident
  );

  assert.equal(
    bytes,
    encoded(incident)
  );

  const source = encoded(
    registration(incident)
  );

  const hash = sha(source);

  assert.equal(
    read(join(ROOT, REG)),

    source,

    "AMEND_REGISTRATION_DRIFT"
  );

  assert.equal(
    read(join(ROOT, LOCK)),

    hash + "\n",

    "AMEND_REGISTRATION_LOCK"
  );

  const external =
    process.env.VB_P04A_AMEND_REGISTRATION_SHA256;

  if (external !== undefined) {
    assert.equal(external, hash);
  }

  return {
    incident,

    hash,
  };
}

function committed(
  registration: string,

  live: boolean
) {
  const protocol = env(
    "VB_P04A_AMEND_PROTOCOL_SHA"
  );

  assert.match(
    protocol,

    /^[a-f0-9]{40}$/
  );

  assert.equal(
    env("VB_P04A_AMEND_REGISTRATION_SHA256"),

    registration
  );

  assert.equal(
    git(
      "show",
      "-s",
      "--format=%P",
      protocol
    ),

    P.protocol,

    "AMEND_PARENT"
  );

  assert.deepEqual(
    paths(
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--name-only",
      "-z",
      P.protocol,
      protocol,
      "--"
    ),

    SCOPE,

    "AMEND_COMMIT_SCOPE"
  );

  repoGit(
    "merge-base",
    "--is-ancestor",

    protocol,
    "HEAD"
  );

  for (const file of SCOPE) {
    verifyFile(file, protocol);
  }

  if (live) {
    assert.equal(
      git("rev-parse", "HEAD"),

      protocol,

      "AMEND_LIVE_HEAD"
    );

    assert.equal(
      git(
        "rev-parse",

        "refs/remotes/origin/main"
      ),

      protocol,

      "AMEND_PUSH_REQUIRED"
    );

    assert.equal(
      git(
        "status",
        "--porcelain=v1",
        "--untracked-files=no"
      ),

      "",

      "AMEND_DIRTY_WORKTREE"
    );

    assert(
      process.env.CI !== "true",

      "AMEND_CI_LIVE_FORBIDDEN"
    );
  }

  return protocol;
}

function anchorOf(
  ctx: Context,

  start: string
): string {
  return digest({
    domain: "veriboard-p04a-amend-first",

    registration: ctx.registration,

    protocol: ctx.protocol,

    originalRunId: P.runId,

    originalHead: P.terminal,

    start,
  });
}

function status(state: State) {
  return {
    version: RULES.version,

    runId: P.runId,

    sealed: state.entries.length,

    grokSealed:
      state.entries.length - 264,

    grokPhysicalAttemptSlots:
      state.physical,

    remainingPhysicalBudget:
      RULES.approvedPhysicalCap -
      state.physical,

    recoveries: state.recoveries,

    failure: state.failure,

    pending: state.pending === null
      ? null
      : {
          ordinal:
            state.pending.reserved.ordinal,

          state: "IN_DOUBT",

          dispatchRecorded:
            state.pending.dispatch !== null,
        },

    events:
      P.sourceEvents + state.localEvents,

    journalHead: state.head,

    complete:
      state.entries.length === 336 &&
      !state.pending &&
      !state.failure,

    usage: usageTotals(state.entries),

    hardwareRelease: "HOLD",
  };
}

async function main(args: string[]) {
  assert.equal(
    Number(process.versions.node.split(".")[0]),

    24
  );

  assert.equal(
    resolve(process.cwd()),

    resolve(ROOT)
  );

  const action = args.shift();

  const before = successorBoundary();

  originalBoundary();

  sourceBoundary();

  const plan = await makePlan();

  let openedOriginal = false;

  try {
    if (
      action === "freeze" ||
      action === "precommit"
    ) {
      assert.equal(args.length, 0);

      assert.equal(
        git("rev-parse", "HEAD"),

        P.protocol,

        "AMEND_FREEZE_BASE"
      );

      assert(!exists(FIRST));
      assert(!exists(ANCHOR));

      openedOriginal = true;

      const prefix = readPredecessor(plan);

      const proof = await historicalProof(plan);

      if (action === "freeze") {
        directory(join(ROOT, D));

        const body = encoded(
          registration(proof)
        );

        writeOnce(
          join(ROOT, INCIDENT),

          encoded(proof)
        );

        writeOnce(
          join(ROOT, REG),

          body
        );

        writeOnce(
          join(ROOT, LOCK),

          sha(body) + "\n"
        );
      }

      const r = registered(plan);

      assert.deepEqual(
        proof,

        r.incident,

        "AMEND_HISTORICAL_PROOF_DRIFT"
      );

      if (action === "precommit") {
        const changed = new Set([
          ...paths(
            "diff",
            "--name-only",
            "-z",
            "HEAD",
            "--"
          ),

          ...paths(
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--"
          ),
        ]);

        assert.deepEqual(
          [...changed].sort(),

          SCOPE,

          "AMEND_WORKTREE_SCOPE"
        );
      }

      return {
        verified: true,

        action,

        registrationSha256: r.hash,

        recoveryApproval:
          incidentDigest(proof),

        originalSealed:
          prefix.entries.length,

        originalJournalHead: P.terminal,

        originalDatabaseSha256:
          P.database,

        files: SCOPE.length,

        protectedFiles:
          before.protectedFiles,

        originalDatabaseChangedBytes: 0,

        externalModelCalls: 0,
      };
    }

    const r = registered(plan);

    if (action === "check") {
      assert.equal(args.length, 0);

      return {
        verified: true,

        registrationSha256: r.hash,

        recoveryApproval:
          incidentDigest(r.incident),

        externalModelCalls: 0,
      };
    }

    const live = [
      "init",
      "recover",
      "grok",
    ].includes(action ?? "");

    const protocol = committed(
      r.hash,

      live
    );

    const base = {
      plan,

      protocol,

      registration: r.hash,

      historicalIncident: r.incident,
    };

    if (action === "committed") {
      assert.equal(args.length, 0);

      return {
        verified: true,

        protocol,

        registration: r.hash,

        externalModelCalls: 0,
      };
    }

    if (action === "published") {
      assert.equal(args.length, 0);

      const pin = env(
        "VB_P04A_AMEND_EVIDENCE_SHA256"
      );

      checkHash(pin);

      assert.equal(
        read(join(ROOT, D, SEAL)),

        pin + "\n"
      );

      const saved = await verifyPublic(
        base,

        read(join(ROOT, D, EVIDENCE)),

        pin
      );

      return {
        verified: true,

        amended: saved.amendment,

        sealSha256: pin,

        externalModelCalls: 0,
      };
    }

    openedOriginal = true;

    const prefix = readPredecessor(plan);

    const ctx: Context = {
      ...base,

      prefix,
    };

    if (action === "init") {
      assert.deepEqual(args, [
        "--confirm-continuation-75",
      ]);

      assert.deepEqual(
        await historicalProof(plan),

        r.incident,

        "AMEND_INITIAL_INCIDENT_DRIFT"
      );

      directory(join(ROOT, ".cache"));

      directory(CACHE);

      assert(
        !exists(FIRST) &&
        !exists(ANCHOR),

        "AMEND_ALREADY_INITIALIZED"
      );

      mkdirSync(FIRST, {
        mode: 0o700,
      });

      return await withJournal(
        FIRST,
        true,

        async journal => {
          journal.append([
            genesis(ctx, Date.now()),
          ]);

          const state = currentState(
            ctx,

            journal
          );

          writeOnce(
            ANCHOR,

            anchorOf(ctx, state.head) + "\n"
          );

          return {
            ...status(state),

            initialized: true,

            externalModelCalls: 0,
          };
        }
      );
    }

    checkedDirectory(CACHE);

    checkedDirectory(FIRST);

    return await withJournal(
      FIRST,
      false,

      async journal => {
        assert(journal.records.length >= 1);

        assert.equal(
          read(ANCHOR),

          anchorOf(
            ctx,

            journal.records[0]!.hash
          ) + "\n",

          "AMEND_FIRST_ANCHOR"
        );

        const initial = currentState(
          ctx,

          journal
        );

        if (action === "status") {
          assert.equal(args.length, 0);

          return {
            ...status(initial),

            externalModelCalls: 0,
          };
        }

        let stopping = false;

        const stop = () => {
          stopping = true;
        };

        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);

        const driver = liveDriver(
          () => stopping
        );

        driver.progress = entry => {
          console.log(JSON.stringify({
            event: "SEALED",

            ordinal: entry.ordinal,

            requestHash:
              entry.binding.requestHash,

            usage: entry.receipt.usage,

            elapsedMs:
              entry.receipt.timing.elapsedMs,

            journalHead:
              journal.records.at(-1)!.hash,
          }));
        };

        try {
          if (
            action === "diagnose" ||
            action === "recover"
          ) {
            const failure = initial.failure;

            assert(
              failure !== null &&
              !initial.recoveries.includes(
                failure.ordinal
              ),

              "AMEND_SLOT_ALREADY_RECOVERED"
            );

            assert(
              initial.recoveries.length <
                RULES.maximumRecoveries,

              "AMEND_RECOVERY_LIMIT"
            );

            assert(
              failure.state === "QUARANTINED"
                ? failure.code === "P04A_GROK_EXIT"
                : failure.state === "IN_DOUBT" &&
                  failure.code ===
                    "P04A_TRANSPORT_UNCERTAIN",

              "AMEND_FAILURE_NOT_RECOVERABLE"
            );

            assert(
              failure &&
              !initial.pending,

              "AMEND_NO_RECOVERABLE_TERMINAL"
            );

            const firstArg = args.shift();

            assert.equal(
              firstArg,

              String(failure.ordinal),

              "AMEND_WRONG_ORDINAL"
            );

            const raw = await readWitness(
              locations(),

              failure
            );

            const proof = inspectIncident(
              plan,

              failure,

              raw
            );

            const approval =
              incidentDigest(proof);

            if (action === "diagnose") {
              assert.equal(args.length, 0);

              return {
                verified: true,

                incident: proof,

                recoveryApproval: approval,

                externalModelCalls: 0,
              };
            }

            assert.deepEqual(args, [
              "--approve",
              approval,

              "--confirm-physical-cap-75",
            ]);

            assertOriginalBytes();

            const state = await recoverOne(
              ctx,

              journal,

              driver,

              proof,

              approval
            );

            const finished =
              state.entries.length ===
                initial.entries.length + 1 &&
              state.failure === null &&
              state.pending === null;

            if (!finished) {
              process.exitCode =
                stopping ? 130 : 1;
            }

            return {
              ...status(state),

              stageComplete: finished,
            };
          }

          if (action === "grok") {
            assert.equal(args.length, 3);

            assert.equal(args[0], "--until");

            assert.match(
              args[1]!,

              /^(24|48|72)$/
            );

            const limit = Number(args[1]);

            assert.equal(
              args[2],

              `--confirm-grok-${limit}`
            );

            const state = await advanceGate(
              ctx,

              journal,

              driver,

              limit
            );

            const completed =
              !state.failure &&
              !state.pending &&
              state.entries.length >=
                264 + limit;

            if (!completed) {
              process.exitCode =
                stopping ? 130 : 1;
            }

            return {
              ...status(state),

              stageComplete: completed,
            };
          }

          if (action === "seal") {
            assert.equal(args.length, 0);

            const first = await evidence(
              ctx,

              journal.records
            );

            journal.reload();

            const second = await evidence(
              ctx,

              journal.records
            );

            assert.deepEqual(first, second);

            const bytes = encoded(first);

            publicText(bytes);

            assert(
              Buffer.byteLength(bytes) <=
                64 * 1024 * 1024,

              "AMEND_EVIDENCE_TOO_LARGE"
            );

            const hash = sha(bytes);

            writeOnce(
              join(CACHE, EVIDENCE),

              bytes
            );

            writeOnce(
              join(CACHE, SEAL),

              hash + "\n"
            );

            return {
              verified: true,

              amended: first.amendment,

              primaryUsage:
                first.primary.observedUsage,

              budget:
                first.primary.estimates,

              sealSha256: hash,

              replayPasses: 2,

              externalModelCalls: 0,
            };
          }

          if (action === "verify-local") {
            assert.equal(args.length, 0);

            const pin = env(
              "VB_P04A_AMEND_EVIDENCE_SHA256"
            );

            checkHash(pin);

            assert.equal(
              read(join(CACHE, SEAL)),

              pin + "\n"
            );

            const saved = await verifyPublic(
              base,

              read(join(CACHE, EVIDENCE)),

              pin
            );

            assert.deepEqual(
              saved.original.prefix,

              prefix
            );

            assert.deepEqual(
              saved.continuation,

              journal.records
            );

            const state = reduceJournal(
              ctx,

              journal.records
            );

            assert.equal(
              saved.amendment.finalJournalHead,

              state.head
            );

            return {
              verified: true,

              amended: saved.amendment,

              sealSha256: pin,

              externalModelCalls: 0,
            };
          }

          throw Error("AMEND_UNKNOWN_COMMAND");
        } finally {
          process.removeListener(
            "SIGINT",
            stop
          );

          process.removeListener(
            "SIGTERM",
            stop
          );
        }
      }
    );
  } finally {
    if (openedOriginal) {
      assertOriginalBytes();
    }

    originalBoundary();

    sourceBoundary();

    assert.deepEqual(
      successorBoundary(),

      before,

      "AMEND_HISTORICAL_DRIFT"
    );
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
      e instanceof Error ? e.message : "";

    const code = /^([A-Z][A-Z0-9_]{2,100})(?=[:\r\n]|$)/
      .exec(message)?.[1] ??
      "AMEND_EXECUTION_FAILED";

    console.error(JSON.stringify({
      verified: false,

      code,
    }));

    process.exitCode = 1;
  }
}

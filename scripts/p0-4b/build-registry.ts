import assert from "node:assert/strict";

import {
  lstatSync,
  readFileSync,
} from "node:fs";

import {
  basename,
  join,
  relative,
  resolve,
} from "node:path";

import {
  checkedDirectory,
  checkedRegular,
  writePrivate,
  sha256,
} from "../../apps/project-workspace/src/tree.ts";

import {
  CANDIDATES,
  profileSketch,
} from "./screen.ts";

import {
  CATALOG_DIGEST,
  TREE_PINS,
  cohortManifest,

  type readOnlyFormatDecision,
} from "./supplement-policy.ts";

import {
  COHORT_SHA256,
  inspectProbeStackup,
} from "./probe-compat.ts";

import {
  classifyScreening,
  verifySessionLedger,

  type ProbeInput,
  type ProbeEvidence,
} from "./native-screen.ts";

import type {
  SessionLifecycleRecord,
  SessionReceipt,
} from "../../apps/project-workspace/src/session.ts";

import {
  BASE_COMMIT,
  HERE,
  ROOT,
  EDITOR,
  EXPECTED,
  FROZEN_BASELINE,

  STEP_FILES,
  STEP_LIMITS,

  artifactPin,
  assertPreProductState,
  jsonBytes,
  licensePaths,
  loadRegistration,
  makeProtocol,
  makeRegistration,
  parseCanonical,
  roleOf,

  verifyArtifactPins,
  verifyBundle,
  verifyRegistry,
  verifyScreeningHeader,
  verifyStepBytes,
  verifyTree,

  type NativeReference,
  type OfflineRecord,
  type ReferencePcb,
  type ReferenceSchematic,
  type Registry,
  type RegistryCase,

  type ScreeningArtifacts,
  type ScreeningSummary,
  type StepName,
} from "./registry.ts";

import {
  localGit,
  readPinnedBlob,
  readPinnedNotice,
  verifyUpstreamTree,
} from "./upstream.ts";

type Data = Record<string, unknown>;

interface NativeRow {
  schema: string;
  batchId: string;
  id: RegistryCase["id"];
  primary: boolean;

  source: OfflineRecord["source"];

  sourceTreeSha256: string;
  sourceTreeSha256After: string;

  status: string;
  fatal: boolean;

  upstreamVerified: boolean;
  protectedVerified: boolean;

  originalChangedBytes: number;

  sourceCheckpoints: Array<{
    identical: boolean;
    beforeSha256: string;
    afterSha256: string;
    changedBytes: number;
  }>;

  protectedCheckpoints: Array<{
    stage: string;
    source: string;
    snapshot: string;
    working: string;
    originalDirectory: string;
  }>;

  workspaceState: string;

  scratch: {
    disposition: string;

    beforeSha256: string;
    afterSha256: string;

    retainedForInspection: boolean;

    renamed: boolean;
    publicationAttempted: boolean;

    difference: {
      identical: boolean;

      beforeSha256: string;
      afterSha256: string;

      added: string[];
      removed: string[];
      modified: string[];

      changedBytes: number | null;
    };

    manifestBefore: {
      bytes: number;
      sha256: string;
    };

    manifestAfter: {
      bytes: number;
      sha256: string;
    };

    ecfgBackfill: {
      path: string;
      schematicUuid: string;

      ticket: number;

      beforeBytes: number;
      afterBytes: number;

      beforeSha256: string;
      afterSha256: string;

      insertedBytes: number;

      remainingBytesIdentical: boolean;
    } | null;
  } | null;

  input: ProbeInput;

  formats: Array<{
    path: string;

    observation: ReturnType<
      typeof readOnlyFormatDecision
    >;
  }>;

  decision: {
    allowed: boolean;

    readClass: string;

    negativeConfirmed: boolean;

    reasons: string[];
  };

  evidence: ProbeEvidence;

  measurement:
    | ReturnType<typeof classifyScreening>
    | null;

  lifecycle: SessionLifecycleRecord[];
  receipts: SessionReceipt[];

  openedHeadlessSessions: number;
  confirmedClosedSessions: number;

  sessionsVerified: boolean;
  openAttempted: boolean;

  editorVersion: string | null;
  runMode: string | null;

  catalogDigest: string;
  catalogSize: number;

  failure: unknown;
  invariantErrors: unknown[];

  modelGuard: {
    scope: string;

    blockedCalls: number;

    editorCliCalls: number;

    gitReads: number;
  };

  modelCalls: number;

  autoMutationAllowed: boolean;
  hardwareRelease: string;
  cohortSha256: string;
}

export function parseBuildArgs(
  args: readonly string[]
): {
  checkOnly: boolean;
  screeningDir: string;
} {
  let checkOnly = false;

  let screeningDir:
    | string
    | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;

    if (arg === "--check") {
      assert(
        !checkOnly,

        "DUPLICATE_BUILD_CHECK_FLAG"
      );

      checkOnly = true;

      continue;
    }

    if (arg === "--screening-dir") {
      assert(
        screeningDir === undefined,

        "DUPLICATE_SCREENING_DIRECTORY"
      );

      const value = args[++i];

      assert(
        typeof value === "string" &&
          value.length > 0 &&
          !value.startsWith("--") &&
          !/[\0\r\n]/.test(value),

        "INVALID_SCREENING_DIRECTORY_ARGUMENT"
      );

      screeningDir = value;

      continue;
    }

    assert.fail(
      "INVALID_BUILD_ARGUMENT:" + arg
    );
  }

  assert(
    screeningDir !== undefined,

    "SCREENING_DIRECTORY_REQUIRED"
  );

  return {
    checkOnly,
    screeningDir,
  };
}

const SCREENING_PARENT = join(
  ROOT,

  ".cache",
  "p0-4b",
  "screening"
);

export function resolveScreeningPath(
  raw: string
): string {
  assert(
    typeof raw === "string" &&
      raw.length > 0 &&
      raw.length <= 4096 &&
      !/[\0\r\n]/.test(raw) &&

      !raw.split(/[\\/]/)
        .some((part) => part === ".."),

    "INVALID_SCREENING_PATH"
  );

  const plain =
    /^supplement-[A-Za-z0-9]{6}$/.test(raw);

  const target = plain
    ? join(SCREENING_PARENT, raw)
    : resolve(ROOT, raw);

  const name = relative(
    SCREENING_PARENT,
    target
  );

  assert(
    /^supplement-[A-Za-z0-9]{6}$/
      .test(name),

    "SCREENING_DIRECTORY_OUTSIDE_CACHE"
  );

  return join(
    SCREENING_PARENT,

    name
  );
}

export function parseStepLines<T>(
  bytes: Buffer
): T[] {
  const text = new TextDecoder(
    "utf-8",
    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(bytes);

  assert(
    text.endsWith("\n") &&
      !text.includes("\r"),

    "INVALID_STEP_C_NDJSON_FRAMING"
  );

  const lines = text.slice(0, -1)
    .split("\n");

  assert.equal(
    lines.length,

    CANDIDATES.length,

    "STEP_C_NDJSON_POPULATION"
  );

  return lines.map((line) => {
    const value = JSON.parse(line) as T;

    assert.equal(
      JSON.stringify(value),

      line,

      "STEP_C_NDJSON_NOT_CANONICAL"
    );

    return value;
  });
}

function readStepFile(
  directory: string,

  name: StepName
): Buffer {
  const path = checkedRegular(
    join(directory, name)
  );

  const before = lstatSync(
    path,
    { bigint: true }
  );

  assert(
    before.isFile() &&
      before.nlink === 1n &&

      before.size > 0n &&

      before.size <=
        BigInt(STEP_LIMITS[name]),

    "STEP_C_INPUT_FILE_INVALID:" + name
  );

  const bytes = readFileSync(path);

  const after = lstatSync(
    checkedRegular(path),

    { bigint: true }
  );

  assert(
    after.isFile() &&
      after.nlink === 1n &&

      before.dev === after.dev &&
      before.ino === after.ino &&

      before.size === after.size &&

      before.mtimeNs === after.mtimeNs &&
      before.ctimeNs === after.ctimeNs &&

      BigInt(bytes.length) === before.size,

    "STEP_C_FILE_CHANGED_DURING_READ:" + name
  );

  return bytes;
}

export function verifyBatchLedger(
  summary: ScreeningSummary,

  rows: readonly Pick<
    NativeRow,

    "id" |
    "batchId" |
    "modelGuard"
  >[]
): void {
  assert.equal(
    rows.length,

    CANDIDATES.length,

    "STEP_C_LEDGER_POPULATION"
  );

  const capture = summary.capture;

  let editorCliCalls = integer(
    capture.setup.editorCliCalls
  );

  let gitReads = integer(
    capture.setup.gitReads
  );

  assert.equal(
    capture.setup.blockedCalls,
    0
  );

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;

    assert.equal(
      row.id,

      CANDIDATES[i]![0],

      "STEP_C_LEDGER_CASE_ORDER"
    );

    assert.equal(
      row.batchId,

      capture.batchId,

      "STEP_C_MIXED_NATIVE_BATCH:" + row.id
    );

    const guard = row.modelGuard;

    assert.equal(
      guard.scope,

      "NODE_PROCESS_CLI_AND_NETWORK_GUARD",

      "STEP_C_GUARD_SCOPE_CHANGED"
    );

    assert.equal(
      guard.blockedCalls,
      0,

      "STEP_C_BLOCKED_RUNTIME_CALL:" + row.id
    );

    const editor = integer(
      guard.editorCliCalls
    );

    const git = integer(
      guard.gitReads
    );

    assert(
      git > 0,

      "STEP_C_GIT_OBSERVATION_MISSING:" + row.id
    );

    if (roleOf(row.id) === "NEGATIVE_CONTROL") {
      assert.equal(
        editor,
        0,

        "NEGATIVE_CONTROL_EDITOR_CALL:" + row.id
      );
    } else {
      assert(
        editor > 0,

        "STEP_C_EDITOR_OBSERVATION_MISSING:" + row.id
      );
    }

    editorCliCalls = integer(
      editorCliCalls + editor
    );

    gitReads = integer(
      gitReads + git
    );
  }

  assert.deepEqual(
    summary.accounting,

    {
      blockedCalls: 0,

      editorCliCalls,

      gitReads,
    },

    "STEP_C_ACCOUNTING_RECONCILIATION_FAILED"
  );
}

function readInputs(
  directory: string,

  frozenPins?: ScreeningArtifacts
) {
  const files = {} as Record<
    StepName,
    Buffer
  >;

  const pins = {} as ScreeningArtifacts;

  for (const name of STEP_FILES) {
    const bytes = readStepFile(
      directory,

      name
    );

    files[name] = bytes;

    pins[name] = artifactPin(bytes);
  }

  verifyArtifactPins(pins);

  if (frozenPins !== undefined) {
    verifyArtifactPins(frozenPins);

    assert.deepEqual(
      pins,

      frozenPins,

      "STEP_C_FROZEN_ARTIFACT_DRIFT"
    );
  }

  assert.deepEqual(
    parseCanonical<unknown>(
      files["cohort-v1.json"]
    ),

    cohortManifest(),

    "STEP_C_COHORT_MISMATCH"
  );

  assert.deepEqual(
    parseCanonical<unknown>(
      files["frozen-boundary.json"]
    ),

    FROZEN_BASELINE,

    "STEP_C_FROZEN_BOUNDARY_MISMATCH"
  );

  const summary =
    parseCanonical<ScreeningSummary>(
      files["summary.json"]
    );

  verifyScreeningHeader(
    summary,

    pins,

    basename(directory)
  );

  const screens = parseStepLines<OfflineRecord>(
    files["screen-v2.ndjson"]
  );

  const natives = parseStepLines<NativeRow>(
    files["native-screen-v3.ndjson"]
  );

  verifyBatchLedger(
    summary,

    natives
  );

  for (let i = 0; i < CANDIDATES.length; i++) {
    const id = CANDIDATES[i]![0];

    assert.equal(
      screens[i]!.id,

      id,

      "STEP_C_OFFLINE_CASE_ORDER"
    );

    assert.equal(
      natives[i]!.id,

      id,

      "STEP_C_NATIVE_CASE_ORDER"
    );

    assert.equal(
      summary.rows[i]!.id,

      id,

      "STEP_C_SUMMARY_CASE_ORDER"
    );

    assert.equal(
      natives[i]!.cohortSha256,

      COHORT_SHA256,

      "STEP_C_NATIVE_COHORT_MISMATCH"
    );

    assert.equal(
      natives[i]!.decision.readClass,

      EXPECTED[id].readClass,

      "STEP_C_EXPECTED_READ_CLASS_DRIFT:" + id
    );
  }

  return {
    screens,

    natives,

    summary,

    pins,
  };
}

function verifyInputsStillIdentical(
  directory: string,

  pins: ScreeningArtifacts
): void {
  checkedDirectory(directory);

  for (const name of STEP_FILES) {
    verifyStepBytes(
      name,

      readStepFile(
        directory,

        name
      ),

      pins
    );
  }
}

function integer(value: unknown): number {
  assert(
    typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0,

    "INVALID_NATIVE_COUNT"
  );

  return value;
}

function string(value: unknown): string {
  assert(
    typeof value === "string" &&
      value.length > 0,

    "MISSING_NATIVE_IDENTITY"
  );

  return value;
}

function strings(value: unknown): string[] {
  assert(
    Array.isArray(value) &&
      value.every(
        (v) => typeof v === "string"
      ),

    "INVALID_NATIVE_IDENTITY_LIST"
  );

  return [...value];
}

function verifyFormatObservation(
  observation:
    ReturnType<typeof readOnlyFormatDecision>
): void {
  const o = observation;

  assert(
    o.readClass !== "REJECTED" &&

      o.eligibleForIsolatedObservation === true &&

      o.autoMutationAllowed === false,

    "FORMAT_OBSERVATION_REJECTED"
  );

  assert.deepEqual(
    o.reasons,

    [],

    "FORMAT_OBSERVATION_REASONS_PRESENT"
  );

  for (const result of [
    o.strict,
    o.lenient,
  ]) {
    assert.equal(result.complete, true);
    assert.equal(result.malformed, false);
    assert.equal(result.otherErrors, 0);

    const reported =
      integer(result.reportedErrors);

    assert(
      reported <= 10_000,

      "FORMAT_PROBLEM_LIMIT_EXCEEDED"
    );

    assert.equal(
      integer(result.returnedErrors),

      reported,

      "FORMAT_PROBLEM_LIST_TRUNCATED"
    );

    const categories =
      new Map<string, number>();

    for (const [code, rawCount] of
      result.categories
    ) {
      assert(
        code === "SCHEMA_REQUIRED" ||
          code === "REF_DANGLING" ||
          code === "LINE_GROUP_DANGLING",

        "FORMAT_UNKNOWN_ERROR_CATEGORY"
      );

      assert(
        !categories.has(code),

        "FORMAT_DUPLICATE_ERROR_CATEGORY"
      );

      const count = integer(rawCount);

      assert(
        count > 0,

        "FORMAT_EMPTY_ERROR_CATEGORY"
      );

      categories.set(code, count);
    }

    const schemaRequired =
      categories.get("SCHEMA_REQUIRED") ?? 0;

    const dangling =
      (categories.get("REF_DANGLING") ?? 0) +

      (
        categories.get(
          "LINE_GROUP_DANGLING"
        ) ?? 0
      );

    assert.equal(
      result.schemaRequired,

      schemaRequired
    );

    assert.equal(
      result.danglingCount,

      dangling
    );

    assert.equal(
      reported,

      schemaRequired + dangling,

      "FORMAT_ERROR_POPULATION_MISMATCH"
    );

    assert.match(
      result.danglingSha256,

      /^[a-f0-9]{64}$/
    );

    if (dangling === 0) {
      assert.equal(
        result.danglingSha256,

        sha256("[]")
      );
    }
  }

  assert.equal(
    o.lenient.schemaRequired,
    0
  );

  assert.equal(
    o.strict.danglingCount,

    o.lenient.danglingCount
  );

  assert.equal(
    o.strict.danglingSha256,

    o.lenient.danglingSha256,

    "FORMAT_DANGLING_SET_DRIFT"
  );

  assert.equal(
    o.readClass,

    o.strict.danglingCount > 0
      ? "DANGLING_DIAGNOSTIC"

      : o.strict.schemaRequired > 0
        ? "SCHEMA_ONLY"

        : "STRICT",

    "FORMAT_CLASSIFICATION_DRIFT"
  );
}

function verifyScratchRecord(
  n: NativeRow,

  screen: OfflineRecord
): void {
  const scratch = n.scratch;

  assert(
    scratch,

    "STEP_C_SCRATCH_MISSING"
  );

  const diff = scratch.difference;

  const original =
    screen.tree.treeSha256;

  assert.equal(
    scratch.beforeSha256,

    original
  );

  assert.equal(
    diff.beforeSha256,

    original
  );

  assert.equal(
    diff.afterSha256,

    scratch.afterSha256
  );

  assert.match(
    scratch.afterSha256,

    /^[a-f0-9]{64}$/
  );

  assert.equal(
    scratch.retainedForInspection,
    true
  );

  assert.equal(scratch.renamed, false);

  assert.equal(
    scratch.publicationAttempted,
    false
  );

  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);

  const name =
    screen.source.manifest
      .split("/")
      .at(-1)!;

  const manifest = screen.tree.entries.find(
    (entry) =>
      entry.path === name
  );

  assert(
    manifest &&
      manifest.kind === "file",

    "SCRATCH_MANIFEST_NOT_REGISTERED"
  );

  assert.deepEqual(
    scratch.manifestBefore,

    {
      bytes: manifest.bytes,

      sha256: manifest.sha256,
    },

    "SCRATCH_BASELINE_MANIFEST_MISMATCH"
  );

  if (scratch.disposition === "IDENTICAL") {
    assert.equal(diff.identical, true);

    assert.equal(
      scratch.afterSha256,

      original
    );

    assert.deepEqual(diff.modified, []);

    assert.equal(diff.changedBytes, 0);

    assert.equal(scratch.ecfgBackfill, null);

    assert.deepEqual(
      scratch.manifestAfter,

      scratch.manifestBefore
    );

    return;
  }

  assert.equal(diff.identical, false);

  assert.notEqual(
    scratch.afterSha256,

    original
  );

  assert.equal(
    diff.modified.length,
    1,

    "SCRATCH_MULTIPLE_FILES_CHANGED"
  );

  const path = diff.modified[0]!;

  const entry = screen.tree.entries.find(
    (v) => v.path === path
  );

  assert(
    entry &&
      entry.kind === "file",

    "SCRATCH_CHANGED_FILE_UNREGISTERED"
  );

  let bytes: number;
  let digest: string;

  if (
    scratch.disposition ===
      "MANIFEST_WHITESPACE_ONLY"
  ) {
    assert.equal(path, name);

    assert.equal(
      scratch.ecfgBackfill,

      null
    );

    bytes = integer(
      scratch.manifestAfter.bytes
    );

    digest =
      scratch.manifestAfter.sha256;
  } else {
    assert.equal(
      scratch.disposition,

      "ECFG_DOCHEAD_TICKET_BACKFILL",

      "SCRATCH_DISPOSITION_REJECTED"
    );

    const proof = scratch.ecfgBackfill;

    assert(
      proof &&
        proof.remainingBytesIdentical === true,

      "SCRATCH_ECFG_PROOF_MISSING"
    );

    assert.equal(proof.path, path);

    assert.match(
      proof.path,

      /^sch\/[^/]+\/[^/]+\.ecfg$/i
    );

    assert(
      Number.isSafeInteger(proof.ticket) &&
        proof.ticket > 0,

      "SCRATCH_ECFG_TICKET_INVALID"
    );

    assert.equal(
      proof.beforeBytes,

      entry.bytes
    );

    assert.equal(
      proof.beforeSha256,

      entry.sha256
    );

    assert.equal(
      proof.insertedBytes,

      Buffer.byteLength(
        `,"ticket":${proof.ticket}`,

        "utf8"
      ),

      "SCRATCH_ECFG_INSERTION_LENGTH"
    );

    assert.equal(
      proof.afterBytes,

      proof.beforeBytes + proof.insertedBytes
    );

    assert(
      n.input.profile.schematics.some(
        (s) => s.uuid === proof.schematicUuid
      ),

      "SCRATCH_ECFG_SCHEMATIC_UNKNOWN"
    );

    assert.deepEqual(
      scratch.manifestAfter,

      scratch.manifestBefore
    );

    bytes = integer(proof.afterBytes);

    digest = proof.afterSha256;
  }

  assert(
    bytes > 0 &&
      bytes <= 160 * 1024 * 1024,

    "SCRATCH_CHANGED_FILE_SIZE_INVALID"
  );

  assert.match(digest, /^[a-f0-9]{64}$/);

  assert.notEqual(
    digest,

    entry.sha256
  );

  const entries = screen.tree.entries.map(
    (v) =>
      v.path === path
        ? {
            path,
            kind: "file" as const,
            bytes,
            sha256: digest,
          }
        : v
  );

  const rebuilt = sha256(
    JSON.stringify([
      "veriboard-tree-v1",
      entries,
    ])
  );

  assert.equal(
    rebuilt,

    scratch.afterSha256,

    "SCRATCH_AFTER_TREE_RECONSTRUCTION_FAILED"
  );
}

function projectNative(
  n: NativeRow,

  s: OfflineRecord,

  summary: Data,

  seen: Set<string>
): NativeReference {
  const id = n.id;
  const expected = EXPECTED[id];

  const negative =
    roleOf(id) === "NEGATIVE_CONTROL";

  assert.equal(
    n.schema,
    "vb-p04b-native-screen-v3"
  );

  assert.equal(
    n.primary,
    roleOf(id) === "PRIMARY"
  );

  assert.equal(summary.id, id);
  assert.equal(summary.status, n.status);

  assert.equal(
    summary.primary,

    n.primary
  );

  assert.equal(
    summary.protectedVerified,

    n.protectedVerified
  );

  assert.equal(
    summary.upstreamVerified,

    n.upstreamVerified
  );

  assert.equal(
    summary.sessionsVerified,

    n.sessionsVerified
  );

  assert.equal(
    summary.originalChangedBytes,

    n.originalChangedBytes
  );

  assert.equal(
    summary.modelCalls,

    n.modelCalls
  );

  assert.equal(
    summary.sessions,

    n.openedHeadlessSessions
  );

  assert.equal(
    summary.closed,

    n.confirmedClosedSessions
  );

  assert.equal(
    summary.pages,

    n.evidence.schematicPages.length
  );

  assert.equal(
    summary.schematics,

    n.evidence.schematicChecks.length
  );

  assert.equal(
    summary.pcbs,

    n.evidence.pcbs.length
  );

  assert.equal(
    summary.declaredPages,

    n.input.profile.sheets.length
  );

  assert.equal(
    summary.activePages,

    n.input.live?.activePageCount ?? null
  );

  assert.equal(
    summary.omittedActivePages,

    n.measurement?.omittedActivePageCount ??
      null
  );

  assert.equal(
    summary.tombstones,

    n.input.live?.tombstoneCount ?? null
  );

  assert.equal(
    summary.orphanBoards,

    n.input.live?.boards.orphanBoardUuids
      .length ?? null
  );

  assert.equal(
    summary.scratch,

    n.scratch?.disposition ?? null
  );

  assert.equal(
    summary.readClass,
    n.decision.readClass
  );

  assert.deepEqual(n.source, s.source);

  assert.equal(
    n.cohortSha256,
    COHORT_SHA256
  );

  assert.equal(
    n.sourceTreeSha256,
    TREE_PINS[id]
  );

  assert.equal(
    n.sourceTreeSha256After,
    TREE_PINS[id]
  );

  assert.equal(n.catalogDigest, CATALOG_DIGEST);
  assert.equal(n.catalogSize, 61);

  assert.equal(n.fatal, false);
  assert.equal(n.failure, null);
  assert.deepEqual(n.invariantErrors, []);

  assert.equal(n.upstreamVerified, true);
  assert.equal(n.protectedVerified, true);
  assert.equal(n.sessionsVerified, true);

  assert.equal(n.originalChangedBytes, 0);

  assert.equal(n.workspaceState, "READY");

  assert.equal(n.modelCalls, 0);
  assert.equal(n.modelGuard.blockedCalls, 0);

  assert.equal(n.hardwareRelease, "HOLD");

  assert.equal(n.autoMutationAllowed, false);

  assert.equal(
    n.decision.readClass,
    expected.readClass
  );

  assert.equal(
    n.openAttempted,
    !negative
  );

  assert.equal(
    n.openedHeadlessSessions,

    negative ? 0 : 1
  );

  assert.equal(
    n.confirmedClosedSessions,

    negative ? 0 : 1
  );

  assert.equal(
    n.lifecycle.length,

    negative ? 0 : 1,

    "STEP_C_LIFECYCLE_POPULATION"
  );

  assert.equal(
    n.decision.negativeConfirmed,

    negative
  );

  assert.deepEqual(
    n.decision.reasons,

    id === "E02"
      ? ["V3_CONCATENATED_RECORDS"]

      : id === "D01"
        ? ["PRIMARY_STREAMS_MISSING"]

        : [],

    "STEP_C_DECISION_REASONS_CHANGED"
  );

  assert(
    n.sourceCheckpoints.length > 0 &&

    n.sourceCheckpoints.every(
      (c) =>
        c.identical === true &&
        c.beforeSha256 === TREE_PINS[id] &&
        c.afterSha256 === TREE_PINS[id] &&
        c.changedBytes === 0
    ),

    "STEP_C_SOURCE_CHECKPOINT_INVALID"
  );

  const stages = negative
    ? [
        "SUPPLEMENT_READY",
        "SUPPLEMENT_AFTER_FORMAT",
        "SUPPLEMENT_FINAL",
      ]
    : [
        "SUPPLEMENT_READY",
        "SUPPLEMENT_AFTER_FORMAT",
        "SUPPLEMENT_BEFORE_OPEN",
        "SUPPLEMENT_OWNED_SESSION",
        "SUPPLEMENT_READ_COMPLETE",
        "SUPPLEMENT_FINAL",
      ];

  assert.deepEqual(
    n.protectedCheckpoints.map((c) => c.stage),

    stages
  );

  assert(
    n.protectedCheckpoints.every(
      (c) =>
        c.source === TREE_PINS[id] &&
        c.snapshot === TREE_PINS[id] &&
        c.working === TREE_PINS[id] &&
        c.originalDirectory ===
          n.protectedCheckpoints[0]!
            .originalDirectory
    ),

    "STEP_C_PROTECTED_TREE_INVALID"
  );

  verifySessionLedger(
    negative
      ? null
      : string(n.lifecycle[0]?.sessionId),

    n.lifecycle,
    n.receipts,
    seen
  );

  if (negative) {
    assert.equal(
      n.status,
      "NEGATIVE_CONFIRMED"
    );

    assert.equal(n.decision.allowed, false);

    assert.equal(
      n.decision.negativeConfirmed,
      true
    );

    assert.equal(n.input.live, null);
    assert.equal(n.measurement, null);
    assert.equal(n.scratch, null);

    assert.deepEqual(n.formats, []);
    assert.deepEqual(n.evidence.invocations, []);

    assert.equal(n.editorVersion, null);
    assert.equal(n.runMode, null);

    assert.equal(n.evidence.inventory, null);

    assert.deepEqual(
      n.evidence.schematicPages,
      []
    );

    assert.deepEqual(
      n.evidence.schematicChecks,
      []
    );

    assert.deepEqual(
      n.evidence.pcbs,
      []
    );

    assert.equal(
      n.modelGuard.editorCliCalls,
      0
    );

    if (id === "D01") {
      assert.equal(
        n.input.inventory.missingCount,
        4
      );

      assert.equal(
        n.input.inventory.primaryCount,

        4
      );

      assert.equal(n.input.streams.length, 0);
    } else {
      const broken = n.input.streams.filter(
        (stream) => !stream.readable
      );

      assert.equal(broken.length, 1);

      assert.equal(
        broken[0]!.path,

        "sch/TraceveilV2/MCU.esch2"
      );

      assert.equal(
        broken[0]!.firstFailure?.bytes,

        501
      );

      assert.equal(
        broken[0]!.firstFailure?.code,

        "SYNTAX_ERROR"
      );

      assert.equal(
        broken[0]!.firstFailure?.line,
        579
      );

      assert.equal(
        broken[0]!.firstFailure?.lineSha256,

        "39d9074f0e619003d6bbb1f19f843420c373a837348fd62d856a11764a424f11"
      );
    }

    return {
      readClass: expected.readClass,

      declaredPages:
        n.input.profile.sheets.length,

      activePages: null,

      orphanBoardUuids: [],

      formats: [],
      schematics: [],
      pcbs: [],
    };
  }

  assert.equal(n.status, "OBSERVED");

  assert.equal(
    n.lifecycle[0]!.status,
    "CLOSED"
  );

  assert.equal(
    n.lifecycle[0]!.callbackSucceeded,
    true
  );

  assert.equal(n.editorVersion, EDITOR);

  assert.equal(
    n.runMode,
    "HALF_OFFLINE"
  );

  assert(n.decision.allowed);

  assert(
    n.input.live &&
    n.input.inventory.structurallyEligible
  );

  assert(
    n.scratch &&
      n.scratch.beforeSha256 === TREE_PINS[id] &&
      n.scratch.renamed === false &&
      n.scratch.publicationAttempted === false,

    "SCRATCH_EVIDENCE_INVALID"
  );

  assert.equal(
    summary.scratch,

    n.scratch.disposition
  );

  verifyScratchRecord(n, s);

  assert.equal(
    n.lifecycle[0]!.closeConfirmed,

    true
  );

  assert.equal(
    n.decision.allowed,

    true
  );

  assert.deepEqual(
    n.formats.map((f) => f.path),

    s.streams.map((v) => v.path),

    "STEP_C_FORMAT_STREAM_SET_MISMATCH"
  );

  assert.deepEqual(
    n.input.streams.map((v) => v.path),

    s.streams.map((v) => v.path),

    "STEP_C_INPUT_STREAM_SET_MISMATCH"
  );

  const measurement = classifyScreening(
    n.evidence,

    n.input.live.profile,

    n.input.profile
  );

  assert.deepEqual(
    measurement,

    n.measurement,

    "STEP_C_CLASSIFICATION_RECOMPUTE_FAILED"
  );

  assert(
    measurement.measurementsCompleteForProbeScope
  );

  assert.equal(
    measurement.wholeBoardPassEstablished,
    false
  );

  assert.equal(
    measurement.autoMutationAllowed,
    false
  );

  const formats: NativeReference["formats"] =
    n.formats.map(
    ({ path, observation: o }) => {
      verifyFormatObservation(o);
      assert(
        o.readClass !== "REJECTED" &&

          o.eligibleForIsolatedObservation &&

          o.autoMutationAllowed === false &&

          o.strict.complete &&
          o.lenient.complete &&

          o.strict.otherErrors === 0 &&
          o.lenient.otherErrors === 0 &&

          o.strict.danglingCount ===
            o.lenient.danglingCount &&

          o.strict.danglingSha256 ===
            o.lenient.danglingSha256,

        "FORMAT_OBSERVATION_INVALID"
      );

      return {
        path,

        readClass: o.readClass,

        strictErrors:
          integer(o.strict.reportedErrors),

        lenientErrors:
          integer(o.lenient.reportedErrors),

        schemaRequired:
          integer(o.strict.schemaRequired),

        danglingCount:
          integer(o.strict.danglingCount),

        danglingSha256:
          o.strict.danglingSha256,
      };
    }
  );

  const schematics: ReferenceSchematic[] =
    n.evidence.schematicChecks.map((r) => ({
      uuid: string(r.schematicUuid),

      sampledPages: strings(r.sampled),

      omittedActivePages: strings(r.omitted),

      tombstonePages:
        strings(r.tombstonePageUuids),

      fatalError: integer(r.fatalError),
      errorCount: integer(r.errorCount),
      warn: integer(r.warn),
      unknown: integer(r.unknown),

      drcCount: integer(r.drcCount),
    }));

  const pcbs: ReferencePcb[] =
    n.evidence.pcbs.map((r) => {
      const recomputedStackup =
        inspectProbeStackup(r.rawStackup);

      assert(
        recomputedStackup.valid === true &&

          recomputedStackup
            .fabricationStackupCertified === false,

        "STEP_C_PCB_STACKUP_UNPROVEN"
      );

      assert.deepEqual(
        r.stackup,

        recomputedStackup,

        "STEP_C_PCB_STACKUP_RECOMPUTE_FAILED"
      );

      assert.equal(
        r.copperLayers,

        recomputedStackup.copperLayers,

        "STEP_C_COPPER_LAYER_COUNT_CHANGED"
      );

      assert.equal(
        r.drcState,

        "MEASURED"
      );

      assert.equal(
        r.ratlineState,

        "MEASURED"
      );

      assert.equal(
        r.nativeConsistent,

        true
      );

      assert.equal(
        r.singleObservationOnly,

        true
      );

      assert.deepEqual(
        r.errors,

        []
      );

      const stack = r.stackup as {
        conductorZMil: Record<string, number>;

        orderBasis: ReferencePcb["orderBasis"];

        tiedZIndices: number[];
      };

      const components = r.components as Data;
      const copper = r.unsupportedCopper as Data;

      assert.equal(
        components.componentCount,

        r.componentCount
      );

      assert.equal(
        components.catalogCheckScope,

        "SKU_STRING_MATCH_ONLY"
      );

      assert.equal(
        components.physicalBindingVerified,

        false
      );

      assert.equal(
        typeof r.strict,
        "boolean"
      );

      return {
        uuid: string(r.uuid),

        boardUuid:
          r.boardUuid === null
            ? null
            : string(r.boardUuid),

        copperLayers:
          integer(r.copperLayers),

        componentCount:
          integer(r.componentCount),

        catalogSkuMatchCount:
          integer(components.catalogSkuMatchCount),

        traceCount:
          integer(r.traceCount),

        viaCount:
          integer(r.viaCount),

        unsupportedCopper: {
          Pour: integer(copper.Pour),
          Arc: integer(copper.Arc),
          Fill: integer(copper.Fill),
          Region: integer(copper.Region),
          Polyline: integer(copper.Polyline),
        },

        drcCount: integer(r.drcCount),

        ratlineCount:
          integer(r.ratlineCount),

        strict: r.strict as boolean,

        conductorZMil:
          structuredClone(stack.conductorZMil),

        orderBasis: stack.orderBasis,

        tiedZIndices:
          [...stack.tiedZIndices],
      };
    });

  return {
    readClass: expected.readClass,

    declaredPages:
      n.input.live.declaredPageCount,

    activePages:
      n.input.live.activePageCount,

    orphanBoardUuids:
      [...n.input.live.boards.orphanBoardUuids],

    formats,
    schematics,
    pcbs,
  };
}

function compile(
  directory: string,

  frozenPins?: ScreeningArtifacts
) {
  const {
    screens,
    natives,
    summary,
    pins,
  } = readInputs(
    directory,

    frozenPins
  );

  const seen = new Set<string>();

  const cases: RegistryCase[] = [];

  for (let i = 0; i < CANDIDATES.length; i++) {
    const row = CANDIDATES[i]!;

    const [
      id,
      repository,
      commit,

      ,
      manifest,
    ] = row;

    const s = screens[i]!;
    const n = natives[i]!;

    assert.equal(s.id, id);
    assert.equal(n.id, id);

    assert.equal(
      s.schema,

      "vb-p04b-screen-v2"
    );

    assert.equal(
      s.source.repository,

      repository
    );

    assert.equal(
      s.source.repositoryUrl,

      `https://github.com/${repository}`
    );

    assert.equal(
      s.source.commit,

      commit
    );

    assert.equal(
      s.source.manifest,

      manifest
    );

    assert.equal(
      s.sourceIdenticalAfterScreening,

      true
    );

    assert.equal(s.modelCalls, 0);

    verifyTree(
      s.tree,

      TREE_PINS[id]
    );

    const git = localGit(row);

    const gitFiles = verifyUpstreamTree(
      git,

      s
    );

    const files = new Map(
      gitFiles.map(
        (f) => [f.path, f] as const
      )
    );

    const manifestName =
      manifest.split("/").at(-1)!;

    let manifestVerified = false;

    for (const entry of s.tree.entries) {
      if (entry.kind !== "file") {
        continue;
      }

      const metadata =
        files.get(entry.path);

      assert(
        metadata,

        "MISSING_REGISTERED_GIT_FILE:" + id
      );

      const raw = readPinnedBlob(
        git,

        metadata.gitBlobOid,

        entry.bytes,

        entry.sha256
      );

      if (entry.path === manifestName) {
        assert(
          !manifestVerified,

          "DUPLICATE_REGISTERED_MANIFEST"
        );

        const evidence =
          s.manifestEvidence as {
            sha256: string;

            rawProfile: unknown;
          };

        assert.equal(
          evidence.sha256,

          sha256(raw),

          "STEP_C_MANIFEST_IDENTITY_CHANGED"
        );

        assert.deepEqual(
          evidence.rawProfile,

          {
            state: "OBSERVED",

            value: profileSketch(raw),
          },

          "STEP_C_MANIFEST_SKETCH_CHANGED"
        );

        manifestVerified = true;
      }
    }

    assert(
      manifestVerified,

      "REGISTERED_MANIFEST_NOT_VERIFIED:" + id
    );

    for (const notice of
      s.license.noticeCandidates
    ) {
      readPinnedNotice(
        git,

        commit,

        notice.path,

        notice.sha256
      );
    }

    const reference = projectNative(
      n,

      s,

      summary.rows[i]!,

      seen
    );

    cases.push({
      id,

      role: roleOf(id),

      hardwareSpdx:
        id === "N03"
          ? null
          : row[3],

      licenseEvidencePaths:
        licensePaths(id),

      screen: s,

      gitFiles,

      reference,
    });
  }

  assert.equal(
    seen.size,

    13,

    "SCREENING_SESSION_SET_CHANGED"
  );

  const registry: Registry = {
    schema: "vb-p04b-registry-v1",

    preProductCommit: BASE_COMMIT,

    cohortSha256: COHORT_SHA256,

    catalogDigest: CATALOG_DIGEST,

    screeningArtifacts: pins,

    screeningSummary: summary,

    upstreamDesignRedistributed: false,

    screeningPreviouslyObserved: true,

    originalQuotaSatisfied: false,

    cases,
  };

  verifyRegistry(registry);

  const protocol =
    makeProtocol(registry);

  const registryBytes =
    jsonBytes(registry);

  const protocolBytes =
    jsonBytes(protocol);

  const registrationBytes = jsonBytes(
    makeRegistration(
      registryBytes,

      protocolBytes
    )
  );

  const bundle = verifyBundle(
    registryBytes,

    protocolBytes,

    registrationBytes
  );

  assert.equal(
    bundle.protocol.requests.length,

    75
  );

  assert.equal(
    bundle.protocol.requests.filter(
      (r) => r.role === "PRIMARY"
    ).length,

    60
  );

  verifyInputsStillIdentical(
    directory,

    pins
  );

  const files = [
    ["registry-v1.json", registryBytes],

    ["protocol-v1.json", protocolBytes],

    ["registration-v1.json", registrationBytes],
  ] as const;

  return {
    files,

    pins,

    capture: summary.capture,

    registrationSha256:
      bundle.registrationSha256,
  };
}

const OUTPUT_NAMES = [
  "registry-v1.json",
  "protocol-v1.json",
  "registration-v1.json",
] as const;

function assertTargetsAbsent(): void {
  for (const name of OUTPUT_NAMES) {
    assert(
      !lstatSync(
        join(HERE, name),

        { throwIfNoEntry: false }
      ),

      "REGISTRATION_ALREADY_EXISTS:" + name
    );
  }
}

function main(): void {
  const {
    checkOnly,
    screeningDir,
  } = parseBuildArgs(
    process.argv.slice(2)
  );

  const directory = checkedDirectory(
    resolveScreeningPath(screeningDir)
  );

  if (!checkOnly) {
    assertPreProductState();

    assertTargetsAbsent();
  }

  const prior = checkOnly
    ? loadRegistration(
        process.env
          .VB_P04B_REGISTRATION_SHA256
      )
    : undefined;

  const result = compile(
    directory,

    prior?.registry.screeningArtifacts
  );

  const {
    files,
    pins,
    capture,
    registrationSha256,
  } = result;

  if (checkOnly) {
    assert(prior);

    assert.equal(
      registrationSha256,

      prior.registrationSha256,

      "REGISTRATION_REBUILD_DIGEST_DRIFT"
    );
  } else {
    assertPreProductState();

    assertTargetsAbsent();
  }

  verifyInputsStillIdentical(
    directory,

    pins
  );

  for (const [name, bytes] of files) {
    const path = join(
      HERE,

      name
    );

    if (checkOnly) {
      assert(
        readFileSync(
          checkedRegular(path)
        ).equals(bytes),

        "REGISTRATION_REBUILD_DRIFT:" + name
      );
    } else {
      writePrivate(path, bytes);

      assert(
        readFileSync(
          checkedRegular(path)
        ).equals(bytes),

        "REGISTRATION_WRITE_DRIFT:" + name
      );
    }
  }

  const sealed = loadRegistration(
    registrationSha256
  );

  assert.deepEqual(
    sealed.registry.screeningArtifacts,

    pins,

    "REGISTRATION_SEALED_INPUT_DRIFT"
  );

  assert.equal(
    sealed.registry.screeningSummary
      .capture.batchId,

    capture.batchId,

    "REGISTRATION_SEALED_BATCH_DRIFT"
  );

  verifyInputsStillIdentical(
    directory,

    pins
  );

  if (!checkOnly) {
    assertPreProductState();
  }

  console.log(JSON.stringify({
    verified: true,

    mode: checkOnly
      ? "REBUILD_COMPARE"
      : "INITIAL_FREEZE",

    preProductCommit: BASE_COMMIT,

    cohortSha256: COHORT_SHA256,

    screeningBatchId:
      capture.batchId,

    screeningBatchName:
      capture.batchName,

    unfiltered:
      capture.unfiltered,

    screeningArtifacts: pins,

    screeningArtifactsSha256:
      sealed.registration.screeningArtifactsSha256,

    registrationSha256,

    files: Object.fromEntries(
      files.map(([name, content]) => [
        name,

        artifactPin(content),
      ])
    ),

    primaryRequests: 60,
    auxiliaryRequests: 5,
    negativeRequests: 10,

    primaryLevelCounts:
      sealed.protocol.denominators
        .primaryLevelCounts,

    primaryReadClassCounts:
      sealed.protocol.denominators
        .primaryReadClassCounts,

    externalModelCalls: 0,
    editorSessions: 0,

    originalQuotaSatisfied: false,

    formalAcceptanceExecuted: false,

    hardwareRelease: "HOLD",
  }, null, 2));
}

if (import.meta.main) {
  main();
}

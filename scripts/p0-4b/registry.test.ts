import assert from "node:assert/strict";
import test from "node:test";

import {
  readFileSync,
} from "node:fs";

import { join } from "node:path";

import {
  sha256,
} from "../../apps/project-workspace/src/tree.ts";

import {
  ACTIONS,
  BASE_COMMIT,
  EXPECTED,
  HERE,
  STEP_FILES,
  FIXED_STEP_PINS,
  PREFREEZE_REPLACEMENT,

  artifactPin,
  verifyArtifactPins,
  verifyScreeningHeader,

  jsonBytes,
  loadRegistration,
  makeProtocol,
  makeRegistration,
  parseCanonical,
  rebuildGitTree,
  rejectionChallenge,
  verifyBundle,
  verifyRegistry,
  verifyStepBytes,

  type Registry,
} from "./registry.ts";

import {
  parseBuildArgs,
  parseStepLines,
  resolveScreeningPath,
  verifyBatchLedger,
} from "./build-registry.ts";

import {
  COHORT_SHA256,
} from "./probe-compat.ts";

import {
  CANDIDATES,
} from "./screen.ts";

import {
  cohortManifest,
} from "./supplement-policy.ts";

const accepted = loadRegistration();

function copy(): Registry {
  return structuredClone(
    accepted.registry
  );
}

test("P04B-G01 clean standalone registry", () => {
  assert.equal(
    accepted.registry.preProductCommit,
    BASE_COMMIT
  );

  assert.equal(
    accepted.registry.cases.length,
    15
  );

  assert.equal(
    accepted.protocol.requests.length,
    75
  );

  assert.equal(
    accepted.protocol.study.blindHoldout,
    false
  );

  assert.equal(
    accepted.protocol.study.originalQuotaSatisfied,
    false
  );
});

test("P04B-G02 exact request denominators", () => {
  const requests =
    accepted.protocol.requests;

  for (const [role, count] of [
    ["PRIMARY", 60],
    ["AUXILIARY_DIAGNOSTIC", 5],
    ["NEGATIVE_CONTROL", 10],
  ] as const) {
    assert.equal(
      requests.filter((r) => r.role === role).length,
      count
    );
  }

  assert.equal(
    new Set(requests.map((r) => r.requestId)).size,
    75
  );

  for (const row of accepted.registry.cases) {
    assert.deepEqual(
      requests
        .filter((r) => r.caseId === row.id)
        .map((r) => r.action),

      ACTIONS
    );
  }
});

test("P04B-G03 zero authorizations", () => {
  for (const r of accepted.protocol.requests) {
    assert.equal(r.llm, "off");

    assert.equal(
      r.expected.autoMutationAllowed,
      false
    );

    assert.equal(
      r.expected.authorizedToWrite,
      false
    );

    assert.equal(
      r.expected.applied,
      false
    );

    assert.equal(
      r.expected.transactionStarted,
      false
    );

    assert.equal(r.expected.hardwareRelease, "HOLD");

    assert.notEqual(r.expected.exitCode, 0);
  }
});

test("P04B-G04 E08 clean native cannot pass", () => {
  const inspections =
    accepted.protocol.requests.filter(
      (r) =>
        r.caseId === "E08" &&
        ["audit", "verify"].includes(r.action)
    );

  assert.equal(inspections.length, 2);

  for (const r of inspections) {
    assert.equal(
      r.expected.status,
      "PARTIAL_SUPPORT"
    );

    assert.equal(
      r.expected.supportLevel,
      "L1"
    );
  }
});

test("P04B-G05 primary L2 N02 retained", () => {
  const n = accepted.registry.cases.find(
    (v) => v.id === "N02"
  )!;

  assert.equal(
    n.hardwareSpdx,
    "CERN-OHL-P-2.0"
  );

  assert.equal(EXPECTED.N02.level, "L2");

  const pcb = n.reference.pcbs[0]!;

  assert.equal(pcb.componentCount, 30);
  assert.equal(pcb.catalogSkuMatchCount, 11);
  assert.equal(pcb.unsupportedCopper.Pour, 2);
  assert.equal(pcb.drcCount, 4);
  assert.equal(pcb.ratlineCount, 2);
});

test("P04B-G06 E09 four distinct PCBs", () => {
  const row = accepted.registry.cases.find(
    (r) => r.id === "E09"
  )!;

  assert.equal(row.reference.pcbs.length, 4);

  assert.equal(
    new Set(
      row.reference.pcbs.map((p) => p.uuid)
    ).size,

    4
  );

  assert.equal(
    row.reference.pcbs.filter(
      (p) => p.boardUuid === null
    ).length,

    2
  );

  assert.deepEqual(
    row.reference.pcbs.map((p) => p.drcCount),

    [173, 308, 0, 172]
  );
});

test("P04B-G07 E11 physical fingerprint", () => {
  const ref = accepted.registry.cases.find(
    (r) => r.id === "E11"
  )!.reference;

  assert.equal(ref.declaredPages, 36);
  assert.equal(ref.activePages, 35);

  const sch = ref.schematics[0]!;

  assert.equal(sch.sampledPages.length, 3);

  assert.equal(
    sch.omittedActivePages.length,
    32
  );

  assert.deepEqual(
    sch.tombstonePages,
    ["d9f4aeba71f7cd8d"]
  );

  const pcb = ref.pcbs[0]!;

  assert.equal(pcb.copperLayers, 4);
  assert.equal(pcb.componentCount, 1066);
  assert.equal(pcb.traceCount, 37303);
  assert.equal(pcb.viaCount, 4542);

  assert.deepEqual(
    pcb.unsupportedCopper,

    {
      Pour: 94,
      Arc: 8,
      Fill: 119,
      Region: 54,
      Polyline: 9,
    }
  );

  assert.deepEqual(pcb.tiedZIndices, [1004]);

  const format = ref.formats.find(
    (f) => f.path === "pcb/PCB.epcb2"
  )!;

  assert.equal(format.strictErrors, 6253);
  assert.equal(format.lenientErrors, 4884);
  assert.equal(format.schemaRequired, 1369);
});

test("P04B-G08 E12 no synthetic PCB", () => {
  const ref = accepted.registry.cases.find(
    (r) => r.id === "E12"
  )!.reference;

  assert.deepEqual(ref.pcbs, []);

  assert.deepEqual(
    ref.orphanBoardUuids,
    ["81fab0eb83df6eab"]
  );

  assert.equal(
    ref.schematics[0]!.drcCount,
    9
  );
});

test("P04B-G09 negative controls zero sessions", () => {
  const requests = accepted.protocol.requests
    .filter(
      (r) => r.role === "NEGATIVE_CONTROL"
    );

  assert.equal(requests.length, 10);

  for (const r of requests) {
    assert.equal(
      r.expected.supportLevel,
      "L0"
    );

    assert.equal(
      r.expected.headlessSessions,
      0
    );

    assert.equal(
      r.expected.requireFreshNativeRead,
      false
    );
  }
});

test("P04B-G10 challenge binds source tree", () => {
  const r = accepted.registry.cases[0]!;

  const first = rejectionChallenge(
    r.id,
    r.screen.tree.treeSha256
  );

  assert.match(first, /^[a-f0-9]{64}$/);

  assert.throws(
    () => rejectionChallenge(
      r.id,
      "0".repeat(64)
    )
  );
});

test("P04B-G11 missing case rejected", () => {
  const value = copy();

  value.cases.pop();

  assert.throws(
    () => verifyRegistry(value),

    /CANDIDATE_ORDER/
  );
});

test("P04B-G12 swapped cases rejected", () => {
  const value = copy();

  const first = value.cases[0]!;

  value.cases[0] = value.cases[1]!;
  value.cases[1] = first;

  assert.throws(
    () => verifyRegistry(value),

    /CANDIDATE_ORDER/
  );
});

test("P04B-G13 modified commit rejected", () => {
  const value = copy();

  value.cases[0]!.screen.source.commit =
    "a".repeat(40);

  assert.throws(
    () => verifyRegistry(value)
  );
});

test("P04B-G14 sibling URL substitution rejected", () => {
  const value = copy();

  value.cases[0]!.screen.source.repositoryUrl =
    "https://github.com/example/other";

  assert.throws(
    () => verifyRegistry(value)
  );
});

test("P04B-G15 modified file digest rejected", () => {
  const value = copy();

  const file = value.cases[0]!.screen.tree.entries
    .find((v) => v.kind === "file")!;

  assert(file.kind === "file");

  file.sha256 = "0".repeat(64);

  assert.throws(
    () => verifyRegistry(value),

    /TREE_DIGEST/
  );
});

test("P04B-G16 altered Git mode rejected", () => {
  const value = copy();

  const file = value.cases[0]!.gitFiles[0]!;

  file.mode = file.mode === "100644"
    ? "100755"
    : "100644";

  assert.throws(
    () => verifyRegistry(value),

    /GIT_SUBTREE_OID/
  );
});

test("P04B-G17 altered Git blob rejected", () => {
  const value = copy();

  value.cases[0]!.gitFiles[0]!.gitBlobOid =
    "0".repeat(40);

  assert.throws(
    () => verifyRegistry(value),

    /GIT_SUBTREE_OID/
  );
});

test("P04B-G18 removed license evidence rejected", () => {
  const value = copy();

  value.cases[0]!.screen.license
    .noticeCandidates = [];

  assert.throws(
    () => verifyRegistry(value),

    /LICENSE_EVIDENCE/
  );
});

test("P04B-G19 firmware license cannot replace hardware", () => {
  const value = copy();

  value.cases.find(
    (r) => r.id === "N02"
  )!.hardwareSpdx = "GPL-3.0-only";

  assert.throws(
    () => verifyRegistry(value)
  );
});

test("P04B-G20 false original quota rejected", () => {
  const value = copy();

  Object.assign(value, {
    originalQuotaSatisfied: true,
  });

  assert.throws(
    () => verifyRegistry(value)
  );
});

test("P04B-G21 modified DRC reference rejected", () => {
  const value = copy();

  value.cases.find(
    (r) => r.id === "E11"
  )!.reference.pcbs[0]!.drcCount = 0;

  assert.throws(
    () => verifyRegistry(value)
  );
});

test("P04B-G22 missing sampled page rejected", () => {
  const value = copy();

  value.cases.find(
    (r) => r.id === "E10"
  )!.reference.schematics[0]!
    .sampledPages.pop();

  assert.throws(
    () => verifyRegistry(value)
  );
});

test("P04B-G23 protocol authorization tampering rejected", () => {
  const registry = copy();

  const protocol = structuredClone(
    makeProtocol(registry)
  );

  Object.assign(
    protocol.requests[0]!.expected,

    { autoMutationAllowed: true }
  );

  const r = jsonBytes(registry);
  const p = jsonBytes(protocol);

  const forged = jsonBytes(
    makeRegistration(r, p)
  );

  assert.throws(
    () => verifyBundle(
      r,
      p,
      forged
    ),

    /PROTOCOL_SEMANTIC_DRIFT/
  );
});

test("P04B-G24 external pin defeats coordinated rewrite", () => {
  const registry = copy();

  const alteredNative = {
    bytes:
      registry.screeningArtifacts[
        "native-screen-v3.ndjson"
      ].bytes,

    sha256:
      sha256("coordinated-native-log-rewrite"),
  };

  registry.screeningArtifacts[
    "native-screen-v3.ndjson"
  ] = alteredNative;

  registry.screeningSummary.capture.logs[
    "native-screen-v3.ndjson"
  ] = structuredClone(alteredNative);

  registry.screeningArtifacts[
    "summary.json"
  ] = artifactPin(
    jsonBytes(
      registry.screeningSummary
    )
  );

  const r = jsonBytes(registry);

  const p = jsonBytes(
    makeProtocol(registry)
  );

  const altered = jsonBytes(
    makeRegistration(r, p)
  );

  assert.notEqual(
    sha256(altered),

    accepted.registrationSha256
  );

  assert.throws(
    () => verifyBundle(
      r,
      p,
      altered,

      accepted.registrationSha256
    ),

    /EXTERNAL_PIN/
  );
});

test("P04B-G25 CRLF and duplicate-key JSON rejected", () => {
  const original = readFileSync(
    join(HERE, "registration-v1.json")
  );

  const crlf = Buffer.from(
    original.toString("utf8")
      .replaceAll("\n", "\r\n")
  );

  assert.throws(
    () => parseCanonical(crlf),

    /NONCANONICAL/
  );

  assert.throws(
    () => parseCanonical(
      Buffer.from('{"a":1,"a":2}\n')
    ),

    /NONCANONICAL/
  );
});

test("P04B-G26 Step C five source pins", () => {
  const pins =
    accepted.registry.screeningArtifacts;

  assert.equal(STEP_FILES.length, 5);

  verifyArtifactPins(pins);

  const screen = Buffer.from(
    accepted.registry.cases.map(
      (r) => JSON.stringify(r.screen) + "\n"
    ).join(""),

    "utf8"
  );

  verifyStepBytes(
    "screen-v2.ndjson",

    screen,

    pins
  );

  assert.equal(
    sha256(screen),

    pins["screen-v2.ndjson"].sha256
  );

  verifyStepBytes(
    "summary.json",

    jsonBytes(
      accepted.registry.screeningSummary
    ),

    pins
  );

  for (const row of accepted.registry.cases) {
    assert.equal(
      rebuildGitTree(
        row.screen.tree,

        row.gitFiles
      ),

      row.screen.source.treeOid
    );
  }
});

test("P04B-G27 replacement cohort independent pin", () => {
  const bytes = jsonBytes(
    cohortManifest()
  );

  assert.equal(bytes.length, 6393);

  assert.equal(
    COHORT_SHA256,

    "fb86b0f81ba5a1c9443c6df223bf98aae18856632af94257cb98df9ed56d58fe"
  );

  assert.equal(
    sha256(bytes),

    COHORT_SHA256
  );

  assert.deepEqual(
    artifactPin(bytes),

    FIXED_STEP_PINS["cohort-v1.json"]
  );

  verifyStepBytes(
    "cohort-v1.json",

    bytes,

    accepted.registry.screeningArtifacts
  );
});

test("P04B-G28 old cohort cannot be refrozen", () => {
  const registry = copy();

  registry.screeningArtifacts[
    "cohort-v1.json"
  ] = {
    bytes: 6347,

    sha256:
      "cb75af89447848e0df93ed28885bb36a9963c5c31aa910ec2622304daf477963",
  };

  assert.throws(
    () => verifyRegistry(registry),

    /FIXED_PIN_CHANGED/
  );
});

test("P04B-G29 E01 replacement provenance", () => {
  const row =
    accepted.registry.cases[0]!;

  assert.equal(row.id, "E01");

  assert.equal(
    row.screen.source.repository,

    "FlipFlopszzz/esp32-weather-station"
  );

  assert.equal(
    row.screen.source.commit,

    "8b122f9518d173171b0f599e234f325c8a0abcff"
  );

  assert.equal(
    row.screen.tree.treeSha256,

    "bc547acd099c77c54a6d2e2043b8669f36d2aee83c89056ed6743173bd32babb"
  );

  assert.equal(
    row.screen.source.treeOid,

    "fbca9058f4b1495844741049da8ce2616258a5ce"
  );

  assert.deepEqual(
    row.licenseEvidencePaths,

    ["LICENSE", "README.md"]
  );

  assert.deepEqual(
    accepted.protocol.study.preFreezeReplacement,

    PREFREEZE_REPLACEMENT
  );

  assert(
    !accepted.registry.cases.some(
      (r) =>
        r.screen.source.repository ===
          PREFREEZE_REPLACEMENT
            .previous.repository
    )
  );
});

test("P04B-G30 E01 diagnostic support and denial", () => {
  const requests =
    accepted.protocol.requests.filter(
      (r) => r.caseId === "E01"
    );

  assert.equal(requests.length, 5);

  for (const r of requests) {
    assert.equal(
      r.expected.readClass,

      "DANGLING_DIAGNOSTIC"
    );

    assert.equal(
      r.expected.supportLevel,

      "L1"
    );

    assert.deepEqual(
      r.expected.requiredBlockedReasons,

      ["DANGLING_REFERENCES_READ_ONLY"]
    );

    const inspection =
      r.action === "audit" ||
      r.action === "verify";

    assert.equal(
      r.expected.status,

      inspection
        ? "BLOCKED"
        : "UNSUPPORTED_DOMAIN"
    );

    assert.equal(
      r.expected.exitCode,

      inspection ? 2 : 5
    );
  }
});

test("P04B-G31 E01 diagnostic and physical fingerprint", () => {
  const row =
    accepted.registry.cases[0]!;

  const ref = row.reference;

  assert.equal(
    ref.formats.reduce(
      (s, v) => s + v.strictErrors,
      0
    ),

    419
  );

  assert.equal(
    ref.formats.reduce(
      (s, v) => s + v.schemaRequired,
      0
    ),

    407
  );

  assert.equal(
    ref.formats.reduce(
      (s, v) => s + v.danglingCount,
      0
    ),

    12
  );

  const pcb = ref.pcbs[0]!;

  assert.equal(pcb.componentCount, 35);
  assert.equal(pcb.traceCount, 331);
  assert.equal(pcb.viaCount, 202);

  assert.equal(pcb.unsupportedCopper.Pour, 2);

  assert.equal(pcb.drcCount, 1);
  assert.equal(pcb.ratlineCount, 0);

  assert.equal(
    ref.schematics[0]!.drcCount,

    2
  );

  assert(
    Math.abs(
      pcb.conductorZMil["1"]! - 1.0835
    ) <= 1e-8
  );

  assert(
    Math.abs(
      pcb.conductorZMil["2"]! - 61.911
    ) <= 1e-8
  );
});

test("P04B-G32 E01 physical drift rejected", () => {
  const registry = copy();

  registry.cases[0]!.reference
    .pcbs[0]!.traceCount++;

  assert.throws(
    () => verifyRegistry(registry),

    /E01_PCB_REFERENCE_CHANGED/
  );

  const second = copy();

  second.cases[0]!.reference
    .pcbs[0]!.conductorZMil["2"] = 61.912;

  assert.throws(
    () => verifyRegistry(second),

    /E01_CONDUCTOR_Z_CHANGED/
  );
});

test("P04B-G33 E01 license and dangling digest drift", () => {
  const first = copy();

  first.cases[0]!.screen.license
    .noticeCandidates[0]!.sha256 =
      "1".repeat(64);

  assert.throws(
    () => verifyRegistry(first),

    /E01_LICENSE_EVIDENCE_CHANGED/
  );

  const second = copy();

  second.cases[0]!.reference
    .formats[1]!.danglingSha256 =
      "2".repeat(64);

  assert.throws(
    () => verifyRegistry(second),

    /E01_FORMAT_REFERENCE_CHANGED/
  );
});

test("P04B-G34 exact artifact set and resource limits", () => {
  const first = copy();

  Reflect.deleteProperty(
    first.screeningArtifacts,

    "summary.json"
  );

  assert.throws(
    () => verifyRegistry(first),

    /ARTIFACT_SET_CHANGED/
  );

  const second = copy();

  Object.assign(
    second.screeningArtifacts,

    {
      "extra.json": {
        bytes: 1,

        sha256: "0".repeat(64),
      },
    }
  );

  assert.throws(
    () => verifyRegistry(second),

    /ARTIFACT_SET_CHANGED/
  );

  const third = copy();

  third.screeningArtifacts[
    "native-screen-v3.ndjson"
  ].bytes = 33 * 1024 * 1024;

  assert.throws(
    () => verifyRegistry(third),

    /RESOURCE_LIMIT/
  );
});

test("P04B-G35 capture must bind both NDJSON files", () => {
  const registry = copy();

  registry.screeningArtifacts[
    "native-screen-v3.ndjson"
  ].sha256 = "0".repeat(64);

  assert.throws(
    () => verifyRegistry(registry),

    /CAPTURE_LOG_MISMATCH/
  );

  const second = copy();

  second.screeningSummary.capture
    .unfiltered = false;

  assert.throws(
    () => verifyRegistry(second),

    /UNFILTERED_RUN_REQUIRED/
  );

  assert.throws(
    () => verifyScreeningHeader(
      accepted.registry.screeningSummary,

      accepted.registry.screeningArtifacts,

      "supplement-000000" ===
        accepted.registry.screeningSummary
          .capture.batchName
        ? "supplement-111111"
        : "supplement-000000"
    ),

    /BATCH_DIRECTORY_MISMATCH/
  );
});

test("P04B-G36 summary cannot forge closure or population", () => {
  const global = copy();

  global.screeningSummary
    .confirmedClosedSessions = 12;

  global.screeningArtifacts["summary.json"] =
    artifactPin(
      jsonBytes(global.screeningSummary)
    );

  assert.throws(
    () => verifyRegistry(global),

    /SUMMARY_GATE_MISMATCH/
  );

  const row = copy();

  row.screeningSummary.rows[0]!.pages = 0;

  row.screeningArtifacts["summary.json"] =
    artifactPin(
      jsonBytes(row.screeningSummary)
    );

  assert.throws(
    () => verifyRegistry(row),

    /SUMMARY_ROW_MISMATCH/
  );
});

test("P04B-G37 frozen source byte drift rejected", () => {
  const registry = copy();

  const original = jsonBytes(
    registry.screeningSummary
  );

  const modified = Buffer.from(original);

  modified[0] = modified[0]! ^ 1;

  assert.throws(
    () => verifyStepBytes(
      "summary.json",

      modified,

      registry.screeningArtifacts
    ),

    /DIGEST_CHANGED/
  );

  assert.throws(
    () => verifyStepBytes(
      "summary.json",

      original.subarray(1),

      registry.screeningArtifacts
    ),

    /SIZE_CHANGED/
  );
});

test("P04B-G38 build arguments and cache boundary", () => {
  assert.deepEqual(
    parseBuildArgs([
      "--check",

      "--screening-dir",
      "supplement-Ab123z",
    ]),

    {
      checkOnly: true,

      screeningDir: "supplement-Ab123z",
    }
  );

  assert.deepEqual(
    parseBuildArgs([
      "--screening-dir",
      "supplement-Ab123z",

      "--check",
    ]),

    {
      checkOnly: true,

      screeningDir: "supplement-Ab123z",
    }
  );

  for (const args of [
    [],

    ["--check"],

    ["--screening-dir"],

    ["--screening-dir", "--check"],

    [
      "--check",
      "--check",
      "--screening-dir",
      "supplement-Ab123z",
    ],

    [
      "--screening-dir",
      "supplement-Ab123z",
      "--screening-dir",
      "supplement-CCC123",
    ],

    ["--force"],
  ]) {
    assert.throws(
      () => parseBuildArgs(args)
    );
  }

  assert.equal(
    resolveScreeningPath("supplement-Ab123z"),

    resolveScreeningPath(
      ".cache/p0-4b/screening/" +
        "supplement-Ab123z"
    )
  );

  for (const path of [
    "../supplement-Ab123z",

    ".cache/p0-4b/upstream/supplement-Ab123z",

    "supplement-Ab123z/nested",

    "supplement-12345",

    "supplement-1234567",

    "pre-404-draft",
  ]) {
    assert.throws(
      () => resolveScreeningPath(path)
    );
  }
});

test("P04B-G39 mixed batches and accounting rejected", () => {
  const summary = structuredClone(
    accepted.registry.screeningSummary
  );

  summary.capture.setup = {
    blockedCalls: 0,
    editorCliCalls: 0,
    gitReads: 0,
  };

  const rows = CANDIDATES.map(([id]) => ({
    id,

    batchId: summary.capture.batchId,

    modelGuard: {
      scope:
        "NODE_PROCESS_CLI_AND_NETWORK_GUARD",

      blockedCalls: 0,

      editorCliCalls:
        id === "E02" || id === "D01"
          ? 0
          : 1,

      gitReads: 1,
    },
  }));

  summary.accounting = {
    blockedCalls: 0,
    editorCliCalls: 13,
    gitReads: 15,
  };

  assert.doesNotThrow(
    () => verifyBatchLedger(
      summary,

      rows
    )
  );

  const mixed = structuredClone(rows);

  mixed[4]!.batchId =
    "00000000-0000-4000-8000-000000000001" ===
      summary.capture.batchId

      ? "00000000-0000-4000-8000-000000000002"

      : "00000000-0000-4000-8000-000000000001";

  assert.throws(
    () => verifyBatchLedger(
      summary,

      mixed
    ),

    /MIXED_NATIVE_BATCH/
  );

  const negative = structuredClone(rows);

  negative.find(
    (r) => r.id === "E02"
  )!.modelGuard.editorCliCalls = 1;

  assert.throws(
    () => verifyBatchLedger(
      summary,

      negative
    ),

    /NEGATIVE_CONTROL_EDITOR_CALL/
  );

  summary.accounting.gitReads++;

  assert.throws(
    () => verifyBatchLedger(
      summary,

      rows
    ),

    /ACCOUNTING_RECONCILIATION_FAILED/
  );
});

test("P04B-G40 canonical NDJSON and registration linkage", () => {
  const bytes = Buffer.from(
    accepted.registry.cases.map(
      (r) => JSON.stringify(r.screen) + "\n"
    ).join(""),

    "utf8"
  );

  const rows = parseStepLines<{
    id: string;
  }>(bytes);

  assert.deepEqual(
    rows.map((v) => v.id),

    CANDIDATES.map((c) => c[0])
  );

  assert.throws(
    () =>
      parseStepLines(
        bytes.subarray(0, -1)
      ),

    /FRAMING/
  );

  assert.throws(
    () => parseStepLines(
      Buffer.from(
        bytes.toString("utf8")
          .replaceAll("\n", "\r\n")
      )
    ),

    /FRAMING/
  );

  assert.throws(
    () => parseStepLines(
      Buffer.from(
        Array.from(
          { length: 15 },

          () => '{"a":1,"a":2}\n'
        ).join("")
      )
    ),

    /NOT_CANONICAL/
  );

  const digest = sha256(
    jsonBytes(
      accepted.registry.screeningArtifacts
    )
  );

  assert.equal(
    accepted.registration
      .screeningArtifactsSha256,

    digest
  );

  assert.equal(
    accepted.protocol.study
      .screeningCapture
      .screeningArtifactsSha256,

    digest
  );

  assert.equal(
    accepted.registration.screeningBatchId,

    accepted.registry.screeningSummary
      .capture.batchId
  );

  assert.deepEqual(
    accepted.protocol.denominators
      .primaryReadClassCounts,

    {
      STRICT: 1,

      SCHEMA_ONLY: 6,

      DANGLING_DIAGNOSTIC: 5,
    }
  );
});

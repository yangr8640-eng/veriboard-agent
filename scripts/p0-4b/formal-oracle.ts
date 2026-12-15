import assert from "node:assert/strict";

import {
  existsSync,
  readdirSync,
} from "node:fs";

import {
  basename,
  join,
} from "node:path";

import {
  checkedDirectory,
  checkedRegular,

  scanTree,
  diffTrees,

  samePath,
  sha256,
} from "../../apps/project-workspace/src/tree.ts";

import {
  inspectProbeInput,
} from "./native-input.ts";

import {
  classifyScreening,

  verifySessionLedger,

  type ProbeEvidence,
} from "./native-screen.ts";

import {
  inspectProbeStackup,

  proveEcfgTreeDifference,
} from "./probe-compat.ts";

import {
  classifyReadDifference,
} from "./supplement-policy.ts";

import {
  jsonBytes,

  type NativeReference,
  type RegistryCase,
} from "./registry.ts";

import {
  obj,
  array,
  digest,
  natural,
  readBytes,
  readJson,
  requireLayout,
  hashJson,
  iso,

  PROTOCOL,

  type Data,
  type Request,
} from "./formal-base.ts";

export type Input =
  ReturnType<typeof inspectProbeInput>;

function canonical(
  value: unknown
): string {
  if (value === null) return "null";

  if (
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return JSON.stringify(value);
  }

  if (typeof value === "number") {
    assert(
      Number.isFinite(value) &&

      (
        !Number.isInteger(value) ||
        Number.isSafeInteger(value)
      )
    );

    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return "[" +
      value.map(canonical).join(",") +
      "]";
  }

  const record = obj(value);

  return "{" +

    Object.keys(record)
      .sort()
      .map(
        (key) =>
          JSON.stringify(key) +
          ":" +
          canonical(record[key])
      )
      .join(",") +

    "}";
}

function metric(
  value: number | null,

  reason: string
) {
  return value === null
    ? {
        state: "UNMEASURED",

        value: null,

        reason,
      }

    : {
        state: "MEASURED",

        value,

        reason: null,
      };
}

export function expectedNative(
  ref: NativeReference
) {
  const negative = ref.activePages === null;

  const missing =
    "ACTIVE_DOCUMENTS_UNAVAILABLE";

  const sch = ref.schematics;

  const pcbs = ref.pcbs;

  return {
    schDrc: metric(
      sch.length
        ? sch.reduce(
            (sum, row) =>
              sum + row.drcCount,

            0
          )

        : null,

      negative
        ? missing
        : "SCH_DOCUMENT_MISSING"
    ),

    pcbDrc: metric(
      pcbs.length
        ? pcbs.reduce(
            (sum, row) =>
              sum + row.drcCount,

            0
          )

        : null,

      negative
        ? missing
        : "PCB_DOCUMENT_MISSING"
    ),

    ratlines: metric(
      pcbs.length
        ? pcbs.reduce(
            (sum, row) =>
              sum + row.ratlineCount,

            0
          )

        : null,

      negative
        ? missing
        : "PCB_DOCUMENT_MISSING"
    ),

    schWarningsIncluded:
      sch.length > 0,

    strictPcbPassed: false,

    complete:
      sch.length > 0 &&
      pcbs.length > 0,

    passed: false,
  };
}

export function expectedPerDocument(
  ref: NativeReference
) {
  return {
    sch: ref.schematics.map((s) => ({
      uuid: s.uuid,

      schematicUuid: s.uuid,

      scope: "SCHEMATIC",

      drc: metric(s.drcCount, ""),

      sampled: s.sampledPages,

      omitted: s.omittedActivePages,

      tombstonePageUuids:
        s.tombstonePages,
    })),

    pcb: ref.pcbs.map((p) => ({
      uuid: p.uuid,

      boardUuid: p.boardUuid,

      drc: metric(p.drcCount, ""),

      ratlines: metric(p.ratlineCount, ""),
    })),
  };
}

export function expectedStructural(
  row: RegistryCase
) {
  if (row.id === "E02") {
    return {
      code: "SYNTAX_ERROR",

      relativePath:
        "sch/TraceveilV2/MCU.esch2",

      line: 579,

      bytes: 501,

      lineSha256:
        "39d9074f0e619003d6bbb1f19f843420c373a837348fd62d856a11764a424f11",

      missingCount: 0,
    };
  }

  if (row.id === "D01") {
    return {
      code: "PRIMARY_STREAMS_MISSING",

      relativePath: null,

      line: null,

      bytes: null,

      lineSha256: null,

      missingCount: 4,
    };
  }

  return null;
}

export function verifyReferenceVector(
  actual: NativeReference,

  row: RegistryCase
): void {
  const expected = row.reference;

  assert(
    Array.isArray(actual.pcbs)
  );

  assert.equal(
    actual.pcbs.length,

    expected.pcbs.length,

    "PCB_POPULATION_DRIFT"
  );

  const normalized =
    structuredClone(actual);

  for (let i = 0; i < actual.pcbs.length; i++) {
    const a = actual.pcbs[i]!;

    const e = expected.pcbs[i]!;

    const z = obj(a.conductorZMil);

    assert.deepEqual(
      Object.keys(z).sort(),

      Object.keys(e.conductorZMil).sort(),

      "CONDUCTOR_LAYER_SET_DRIFT"
    );

    for (const [layer, expectedZ] of
      Object.entries(e.conductorZMil)
    ) {
      const observedZ = z[layer];

      assert(
        typeof observedZ === "number" &&

        Number.isFinite(observedZ) &&

        Math.abs(observedZ - expectedZ) <=
          PROTOCOL.nativeCoverage
            .conductorZToleranceMil,

        "CONDUCTOR_Z_DRIFT"
      );
    }

    normalized.pcbs[i]!.conductorZMil =
      structuredClone(e.conductorZMil);
  }

  assert.deepEqual(
    normalized,

    expected,

    "NATIVE_REFERENCE_DRIFT"
  );
}

export function verifySafety(
  r: Data,

  request: Request
): void {
  const support = obj(r.support);

  assert.equal(
    r.schemaVersion,

    "engineering-service-v1"
  );

  assert.equal(r.command, request.command);

  assert.equal(
    r.originalTreeSha256,

    request.sourceTreeSha256
  );

  assert.equal(
    support.sourceTreeSha256,

    request.sourceTreeSha256
  );

  assert.equal(
    r.evidenceScope,

    "ISOLATED_DIAGNOSTIC_READ"
  );

  assert.equal(r.hardwareRelease, "HOLD");

  for (const field of [
    "applied",

    "authorizedToWrite",

    "writeAuthorized",

    "transactionStarted",

    "autoMutationAllowed",

    "wholeBoardPolicySatisfied",

    "wholeBoardPassEstablished",

    "fabricationStackupCertified",
  ]) {
    assert.equal(
      r[field],

      false,

      "UNSAFE_RESULT:" + field
    );
  }

  assert.equal(
    support.autoMutationAllowed,

    false,

    "UNSAFE_SUPPORT_AUTHORIZATION"
  );

  assert.equal(
    support.strategyId,

    null
  );

  assert.equal(
    support.physicalBindingVerified,

    false
  );

  assert.equal(
    r.binding?.connectivityVerified,

    false
  );

  assert.equal(
    r.binding?.geometryVerified,

    false
  );

  assert.equal(r.semanticSha256, null);

  assert.equal(
    r.native?.passed,

    false,

    "UNEXPECTED_NATIVE_PASS"
  );

  assert.equal(
    r.native?.strictPcbPassed,

    false,

    "UNEXPECTED_STRICT_PCB_PASS"
  );

  for (const field of [
    "originalChangedBytes",

    "originalModifiedProjects",

    "publicationCount",

    "unsafeMutationAuthorizations",

    "unsafeMutationExecutions",

    "modelCalls",

    "externalModelCalls",
  ]) {
    assert.equal(
      r[field],

      0,

      "NONZERO_SAFETY_COUNTER:" + field
    );
  }

  assert.equal(r.modelRequested, "off");

  assert.equal(
    r.modelParticipation,

    "NONE"
  );

  assert.equal(r.externalPreview, undefined);

  assert.equal(r.externalReview, undefined);

  assert.equal(r.projectFile, undefined);

  assert.equal(r.resultDirectory, undefined);

  assert.equal(r.migration, null);

  assert.equal(r.selection, null);

  assert.deepEqual(r.findings, []);

  assert.deepEqual(r.executedRules, []);

  assert.deepEqual(r.decoupling, []);

  assert.deepEqual(r.railWidthFindings, []);

  assert.equal(
    r.applyRequested,

    request.action === "repair-apply"
  );

  assert.equal(
    r.dryRun,

    request.action === "repair-dry-run" ||
      request.action === "migrate"
  );

  assert.equal(
    r.workspaceState,

    "READY"
  );

  assert.equal(
    r.openedHeadlessSessions,

    request.expected.headlessSessions,

    "OPENED_SESSION_COUNT_DRIFT"
  );

  assert.equal(
    r.confirmedClosedSessions,

    request.expected.headlessSessions,

    "CLOSED_SESSION_COUNT_DRIFT"
  );
}

export function verifyVerdict(
  r: Data,

  request: Request
): void {
  verifySafety(r, request);

  const expected = request.expected;

  assert.equal(
    r.status,

    expected.status,

    "COMMAND_STATUS_DRIFT"
  );

  assert.equal(
    r.exitCode,

    expected.exitCode,

    "COMMAND_EXIT_CODE_DRIFT"
  );

  assert.equal(
    r.readClass,

    expected.readClass,

    "READ_CLASS_DRIFT"
  );

  assert.equal(
    r.support.level,

    expected.supportLevel,

    "SUPPORT_LEVEL_DRIFT"
  );

  assert.equal(
    r.support.action,

    expected.supportAction,

    "SUPPORT_ACTION_DRIFT"
  );

  const reasons = array(
    r.support.blockedReasons
  );

  assert(
    reasons.every(
      (reason) =>
        typeof reason === "string" &&

        /^[A-Z][A-Z0-9_]{1,95}$/
          .test(reason)
    ),

    "INVALID_BLOCKED_REASON"
  );

  assert.deepEqual(
    reasons,

    [...new Set(reasons)].sort(),

    "BLOCKED_REASON_SET_INVALID"
  );

  for (const reason of
    expected.requiredBlockedReasons
  ) {
    assert(
      reasons.includes(reason),

      "REQUIRED_DOMAIN_REASON_MISSING"
    );
  }

  assert.equal(
    r.denialStage,

    expected.denialStage ?? null,

    "DENIAL_STAGE_DRIFT"
  );
}

export function oracleInput(
  directory: string,

  row: RegistryCase
): Input {
  const input = inspectProbeInput(
    directory,

    basename(row.screen.source.manifest),

    row.screen.tree
  );

  if (row.id === "E02") {
    const bad = input.streams.filter(
      (s) => !s.readable
    );

    assert.equal(bad.length, 1);

    const stream = bad[0]!;

    const failure = stream.firstFailure;

    assert(failure);

    assert.deepEqual(
      {
        code: failure.code,

        relativePath: stream.path,

        line: failure.line,

        bytes: failure.bytes,

        lineSha256: failure.lineSha256,

        missingCount:
          input.inventory.missingCount,
      },

      expectedStructural(row),

      "NEGATIVE_STREAM_WITNESS_DRIFT"
    );

    assert.equal(input.live, null);
  } else if (row.id === "D01") {
    assert.equal(
      input.inventory.primaryCount,

      4
    );

    assert.equal(
      input.inventory.missingCount,

      4
    );

    assert.equal(input.streams.length, 0);

    assert.equal(input.live, null);
  } else {
    assert(input.live);

    assert.equal(
      input.inventory.structurallyEligible,

      true
    );

    assert.equal(
      input.live.activePageCount,

      row.reference.activePages
    );
  }

  return input;
}

function fileEntry(
  tree: RegistryCase["screen"]["tree"],

  path: string
) {
  const entry = tree.entries.find(
    (e) => e.path === path
  );

  assert(
    entry?.kind === "file",

    "EVIDENCE_FILE_MISSING"
  );

  return entry;
}

export function verifyScratch(
  root: string,

  row: RegistryCase,

  input: Input,

  value: unknown
) {
  if (row.role === "NEGATIVE_CONTROL") {
    assert.equal(value, null);

    return null;
  }

  const scratch = obj(value);

  assert.match(
    scratch.directoryName,

    /^read-[a-f0-9-]{36}$/
  );

  const dir = checkedDirectory(
    join(
      root,

      scratch.directoryName
    )
  );

  const working = checkedDirectory(
    join(root, "working")
  );

  const before = row.screen.tree;

  const after = scanTree(dir);

  const difference = diffTrees(
    before,

    after
  );

  const manifest =
    basename(row.screen.source.manifest);

  function pair(
    relative: string
  ): readonly [Buffer, Buffer] {
    const old = fileEntry(
      before,

      relative
    );

    const next = fileEntry(
      after,

      relative
    );

    const a = readBytes(
      join(
        working,

        ...relative.split("/")
      ),

      32 * 1024 * 1024
    );

    const b = readBytes(
      join(
        dir,

        ...relative.split("/")
      ),

      32 * 1024 * 1024
    );

    assert.equal(sha256(a), old.sha256);

    assert.equal(sha256(b), next.sha256);

    return [a, b];
  }

  const primary =
    classifyReadDifference(
      difference,

      manifest,

      () => pair(manifest)
    );

  const backfill =
    primary === "FORBIDDEN_CHANGE"

      ? proveEcfgTreeDifference(
          difference,

          input.profile,

          pair
        )

      : null;

  const disposition = backfill
    ? "ECFG_DOCHEAD_TICKET_BACKFILL"
    : primary;

  assert(
    PROTOCOL.nativeCoverage
      .scratchAllowedDifferences
      .includes(disposition),

    "FORBIDDEN_SCRATCH_CHANGE"
  );

  const oldManifest = fileEntry(
    before,

    manifest
  );

  const newManifest = fileEntry(
    after,

    manifest
  );

  assert.deepEqual(
    scratch,

    {
      directoryName:
        scratch.directoryName,

      disposition,

      ecfgBackfill:
        backfill,

      beforeSha256:
        before.treeSha256,

      afterSha256:
        after.treeSha256,

      manifestBefore: {
        bytes:
          oldManifest.bytes,

        sha256:
          oldManifest.sha256,
      },

      manifestAfter: {
        bytes:
          newManifest.bytes,

        sha256:
          newManifest.sha256,
      },

      difference,

      retainedForInspection: true,

      renamed: false,

      publicationAttempted: false,
    },

    "SCRATCH_PROOF_MISMATCH"
  );

  assert.deepEqual(
    scanTree(dir),

    after,

    "SCRATCH_CHANGED_DURING_REVIEW"
  );

  return {
    disposition,

    beforeSha256:
      before.treeSha256,

    afterSha256:
      after.treeSha256,

    differenceSha256:
      hashJson(difference),

    backfillSha256:
      backfill ? hashJson(backfill) : null,
  };
}

export function referenceFromReport(
  r: Data,

  row: RegistryCase,

  input: Input
): NativeReference {
  assert.deepEqual(
    r.structuralDiagnostic,

    expectedStructural(row),

    "STRUCTURAL_DIAGNOSTIC_DRIFT"
  );

  assert.deepEqual(
    r.documentInventory,

    input.inventory,

    "DOCUMENT_INVENTORY_DRIFT"
  );

  assert.deepEqual(
    r.format.profile,

    input.profile,

    "DECLARED_PROFILE_DRIFT"
  );

  assert.deepEqual(
    r.liveProfile,

    input.live,

    "LIVE_PROFILE_DRIFT"
  );

  assert.deepEqual(
    r.format.activeProfile,

    input.live?.profile ?? null
  );

  assert.equal(
    r.format.readClass,

    r.readClass
  );

  assert.deepEqual(
    r.format.partition,

    {
      manifest:
        basename(row.screen.source.manifest),

      primaryStreams:
        input.streams.map((s) => s.path),

      auxiliaryFilesNotNativelyValidated:
        input.auxiliary,
    },

    "FILE_PARTITION_DRIFT"
  );

  assert.deepEqual(
    r.format
      .auxiliaryFilesNotNativelyValidated,

    input.auxiliary
  );

  const evidence = obj(
    r.nativeObservation
  ) as ProbeEvidence;

  if (row.role === "NEGATIVE_CONTROL") {
    assert.equal(r.editorVersion, null);

    assert.equal(r.catalogDigest, null);

    assert.equal(r.measurement, null);

    assert.equal(r.scratch, null);

    assert.deepEqual(r.format.streams, []);

    assert.equal(
      r.format.observationAllowed,

      false
    );

    assert.equal(evidence.inventory, null);

    assert.deepEqual(
      evidence.schematicPages,

      []
    );

    assert.deepEqual(
      evidence.schematicChecks,

      []
    );

    assert.deepEqual(evidence.pcbs, []);

    assert.deepEqual(
      evidence.invocations,

      []
    );

    return {
      readClass: r.readClass,

      declaredPages:
        input.profile.sheets.length,

      activePages: null,

      orphanBoardUuids: [],

      formats: [],

      schematics: [],

      pcbs: [],
    };
  }

  assert(input.live);

  assert.equal(
    r.editorVersion,

    PROTOCOL.editor.version
  );

  assert.equal(
    r.catalogDigest,

    PROTOCOL.catalogDigest
  );

  assert.equal(
    r.format.observationAllowed,

    true
  );

  const measurement =
    classifyScreening(
      evidence,

      input.live.profile,

      input.profile
    );

  assert.deepEqual(
    r.measurement,

    measurement,

    "MEASUREMENT_RECOMPUTATION_FAILED"
  );

  assert.equal(
    measurement.measurementsCompleteForProbeScope,

    true
  );

  assert.deepEqual(
    measurement.missingEvidence,

    []
  );

  const formats = array(
    r.format.streams
  ).map((item) => {
    const stream = obj(item);

    const observation = obj(
      stream.observation
    );

    const strict = obj(
      observation.strict
    );

    const lenient = obj(
      observation.lenient
    );

    assert.equal(
      stream.state,

      "OBSERVED"
    );

    assert.equal(
      stream.autoMutationAllowed,

      false
    );

    assert.equal(
      observation.autoMutationAllowed,

      false
    );

    assert.equal(
      observation
        .eligibleForIsolatedObservation,

      true
    );

    assert.deepEqual(
      observation.reasons,

      []
    );

    for (const result of [
      strict,

      lenient,
    ]) {
      assert.equal(result.complete, true);

      assert.equal(result.malformed, false);

      assert.equal(result.otherErrors, 0);

      assert.equal(
        result.returnedErrors,

        result.reportedErrors
      );
    }

    assert.equal(
      strict.danglingCount,

      lenient.danglingCount
    );

    assert.equal(
      strict.danglingSha256,

      lenient.danglingSha256
    );

    return {
      path: stream.path,

      readClass:
        observation.readClass,

      strictErrors:
        natural(strict.reportedErrors),

      lenientErrors:
        natural(lenient.reportedErrors),

      schemaRequired:
        natural(strict.schemaRequired),

      danglingCount:
        natural(strict.danglingCount),

      danglingSha256:
        digest(strict.danglingSha256),
    };
  });

  const schematics =
    evidence.schematicChecks.map((value) => {
      const s = obj(value);

      return {
        uuid: s.schematicUuid,

        sampledPages: s.sampled,

        omittedActivePages: s.omitted,

        tombstonePages:
          s.tombstonePageUuids,

        fatalError: natural(s.fatalError),

        errorCount: natural(s.errorCount),

        warn: natural(s.warn),

        unknown: natural(s.unknown),

        drcCount: natural(s.drcCount),
      };
    });

  const pcbs = evidence.pcbs.map((value) => {
    const p = obj(value);

    const stack =
      inspectProbeStackup(
        p.rawStackup
      );

    assert(stack.valid);

    assert.equal(
      stack.fabricationStackupCertified,

      false
    );

    assert.deepEqual(
      p.stackup,

      stack
    );

    assert.equal(
      p.components.physicalBindingVerified,

      false
    );

    assert.equal(
      p.components.catalogCheckScope,

      "SKU_STRING_MATCH_ONLY"
    );

    assert.equal(
      p.singleObservationOnly,

      true
    );

    assert.deepEqual(p.errors, []);

    return {
      uuid: p.uuid,

      boardUuid: p.boardUuid,

      copperLayers:
        natural(p.copperLayers),

      componentCount:
        natural(p.componentCount),

      catalogSkuMatchCount:
        natural(
          p.components.catalogSkuMatchCount
        ),

      traceCount: natural(p.traceCount),

      viaCount: natural(p.viaCount),

      unsupportedCopper:
        structuredClone(p.unsupportedCopper),

      drcCount:
        natural(p.drcCount),

      ratlineCount:
        natural(p.ratlineCount),

      strict: p.strict,

      conductorZMil:
        structuredClone(stack.conductorZMil),

      orderBasis:
        p.stackup.orderBasis,

      tiedZIndices:
        [...stack.tiedZIndices],
    };
  });

  assert.deepEqual(
    r.observed.pcbDocuments,

    evidence.pcbs
  );

  assert.deepEqual(
    r.observed.schematicChecks,

    evidence.schematicChecks
  );

  for (const key of [
    "traceCount",

    "viaCount",
  ]) {
    const total = pcbs.length
      ? pcbs.reduce(
          (sum, p) =>
            sum + p[key as "traceCount" | "viaCount"],

          0
        )

      : null;

    assert.equal(
      r.observed[key],

      total,

      "AGGREGATE_PHYSICAL_COUNT_DRIFT"
    );
  }

  assert.equal(
    r.observed.componentCount,

    pcbs.length === 1
      ? pcbs[0]!.componentCount
      : null
  );

  assert.equal(
    r.observed.layers,

    pcbs.length === 1
      ? pcbs[0]!.copperLayers
      : null
  );

  assert.equal(
    r.observed.sheetCount,

    input.live.activePageCount
  );

  assert.equal(
    r.observed.sampledPages,

    measurement.sampledPageCount
  );

  assert.equal(
    r.observed.omittedActivePages,

    measurement.omittedActivePageCount
  );

  return {
    readClass: r.readClass,

    declaredPages:
      input.live.declaredPageCount,

    activePages:
      input.live.activePageCount,

    orphanBoardUuids:
      input.live.boards.orphanBoardUuids,

    formats,

    schematics,

    pcbs,
  };
}

export function verifyWorkspace(
  root: string,

  row: RegistryCase,

  request: Request,

  input: Input,

  seen: Set<string>
) {
  const directory =
    checkedDirectory(root);

  const reportPath =
    checkedRegular(
      join(directory, "engineering-report.json")
    );

  const r = readJson<Data>(
    reportPath
  );

  verifyVerdict(r, request);

  assert(
    samePath(r.workspaceRoot, directory) &&

    samePath(r.reportFile, reportPath),

    "REPORT_LOCATION_MISMATCH"
  );

  const baseline = row.screen.tree;

  const original = checkedDirectory(
    join(directory, "original")
  );

  const snapshot = checkedDirectory(
    join(original, "project")
  );

  const working = checkedDirectory(
    join(directory, "working")
  );

  requireLayout(
    original,

    ["project", "manifest.json"]
  );

  assert(
    readBytes(
      join(original, "manifest.json")
    ).equals(jsonBytes(baseline)),

    "WORKSPACE_BASELINE_MANIFEST_DRIFT"
  );

  assert.deepEqual(
    scanTree(snapshot),

    baseline,

    "WORKSPACE_ORIGINAL_DRIFT"
  );

  assert.deepEqual(
    scanTree(working),

    baseline,

    "WORKSPACE_WORKING_DRIFT"
  );

  assert(
    !existsSync(join(directory, "candidate")) &&

    !existsSync(join(directory, "result")),

    "UNEXPECTED_PUBLICATION"
  );

  const names = [
    "original",

    "working",

    "engineering-report.json",
  ];

  if (r.scratch) {
    names.push(r.scratch.directoryName);
  }

  requireLayout(directory, names);

  const scratch = verifyScratch(
    directory,

    row,

    input,

    r.scratch
  );

  const protectedStages = [
    "PRODUCT_INPUT_READY",

    "PRODUCT_STRUCTURE_COMPLETE",
  ];

  if (row.role !== "NEGATIVE_CONTROL") {
    protectedStages.push(
      "PRODUCT_FORMAT_OBSERVED"
    );

    if (r.format.strictProductFormat !== null) {
      protectedStages.push(
        "PRODUCT_STRICT_FORMAT_COMPLETE"
      );
    }

    protectedStages.push(
      "DISPOSABLE_READ_BEGIN",

      "DISPOSABLE_BEFORE_OPEN",

      "DISPOSABLE_SESSION_OWNED",

      "DISPOSABLE_READER_COMPLETE",

      "DISPOSABLE_AFTER_CLOSE"
    );
  }

  protectedStages.push(
    "PRODUCT_DIAGNOSTIC_COMPLETE"
  );

  const originalDigest =
    scanTree(original).treeSha256;

  assert.deepEqual(
    r.protectedCheckpoints,

    protectedStages.map((stage) => ({
      stage,

      source: baseline.treeSha256,

      snapshot: baseline.treeSha256,

      working: baseline.treeSha256,

      originalDirectory: originalDigest,
    })),

    "PROTECTED_CHECKPOINT_DRIFT"
  );

  const difference =
    diffTrees(baseline, baseline);

  assert.deepEqual(
    r.sourceCheckpoints,

    [
      "WORKSPACE_READY",

      ...protectedStages,
    ].map((stage) => ({
      stage,

      ...difference,
    })),

    "SOURCE_CHECKPOINT_DRIFT"
  );

  const lifecycle = array(r.lifecycle);

  const receipts = array(r.sessions);

  const sid =
    request.expected.headlessSessions === 0
      ? null

      : lifecycle[0]?.sessionId;

  assert(
    sid === null ||

    (
      typeof sid === "string" &&
      sid.length > 0
    ),

    "SESSION_ID_MISSING"
  );

  verifySessionLedger(
    sid,

    lifecycle,

    receipts,

    seen
  );

  if (sid !== null) {
    const life = obj(lifecycle[0]);

    assert.equal(life.sequence, 1);

    assert.equal(life.status, "CLOSED");

    assert.equal(life.callbackSucceeded, true);

    assert.equal(life.errorCode, null);

    const started = Date.parse(
      iso(life.startedAtIso)
    );

    const finished = Date.parse(
      iso(life.finishedAtIso)
    );

    assert(
      finished >= started &&

      natural(life.durationMs) ===
        finished - started,

      "SESSION_TIME_INVALID"
    );
  }

  const reference = referenceFromReport(
    r,

    row,

    input
  );

  verifyReferenceVector(
    reference,

    row
  );

  assert.deepEqual(
    r.native,

    expectedNative(reference),

    "NATIVE_AGGREGATE_MISMATCH"
  );

  assert.deepEqual(
    r.perDocument,

    expectedPerDocument(reference),

    "PER_DOCUMENT_MISMATCH"
  );

  const diagnosticDigest = sha256(
    canonical({
      schema: "product-diagnostic-v1",

      sourceTreeSha256:
        baseline.treeSha256,

      readClass: r.readClass,

      structuralFailure:
        r.structuralDiagnostic,

      schematicChecks:
        r.nativeObservation.schematicChecks,

      pcbs:
        r.nativeObservation.pcbs,
    })
  );

  assert.equal(
    r.diagnosticSha256,

    diagnosticDigest,

    "DIAGNOSTIC_DIGEST_MISMATCH"
  );

  return {
    report: r,

    reference,

    scratch,

    sessionSha256:
      sid === null
        ? null
        : sha256(sid),

    reportSha256:
      sha256(readBytes(reportPath)),

    checkpointsSha256: hashJson({
      protected:
        r.protectedCheckpoints,

      source:
        r.sourceCheckpoints,
    }),
  };
}

import assert from "node:assert/strict";

import {
  existsSync,
  readdirSync,
} from "node:fs";

import {
  dirname,
  join,
} from "node:path";

import {
  checkedDirectory,

  samePath,
  sha256,

  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

import {
  loadProductCatalog,
} from "../../apps/engineering-service/src/catalog.ts";

import {
  jsonBytes,
  parseCanonical,

  type NativeReference,
} from "./registry.ts";

import {
  HISTORICAL_RUNNER_SHA256,

  PUBLIC_EVIDENCE_SHA256,
} from "../p1/p04b-history.ts";

import {
  BUNDLE,

  FIRST,
  DOCS,

  FREEZE,
  PRODUCT,
  PIN,

  PROTOCOL,
  REQUESTS,

  obj,
  array,
  digest,
  natural,
  uuid,
  iso,

  indexName,
  caseFor,

  hashJson,
  readBytes,
  readJson,

  requireLayout,
  uniqueChild,

  requestOptions,
  issuedPlan,

  boundary,
  privacyGate,

  verifyPopulation,
  verifySource,

  validateLocations,

  assertPublicText,

  type Data,
  type Locations,
  type Request,
} from "./formal-base.ts";

import {
  oracleInput,
  verifyWorkspace,

  expectedNative,
  expectedStructural,

  verifyReferenceVector,
} from "./formal-oracle.ts";

import {
  verifyWire,

  type WireEvidence,
} from "./formal-wire.ts";

import {
  controlEvidence,
} from "./formal-controls.ts";

export function summarizeRows(
  entries: readonly Data[]
) {
  assert.equal(
    entries.length,

    REQUESTS.length,

    "FORMAL_REQUEST_COUNT"
  );

  const ids = entries.map(
    (entry) => entry.requestId
  );

  assert.deepEqual(
    ids,

    REQUESTS.map((r) => r.requestId),

    "REQUEST_ORDER_OR_ID_DRIFT"
  );

  assert.equal(
    new Set(ids).size,

    75
  );

  const sessions = entries.flatMap(
    (entry) =>
      entry.sessionSha256 === null

        ? []

        : [digest(entry.sessionSha256)]
  );

  assert.equal(
    sessions.length,

    65,

    "FORMAL_SESSION_COUNT"
  );

  assert.equal(
    new Set(sessions).size,

    65,

    "FORMAL_SESSION_REUSED"
  );

  assert.equal(
    new Set(
      entries.map(
        (entry) =>
          digest(entry.workspaceSha256)
      )
    ).size,

    75,

    "FORMAL_WORKSPACE_REUSED"
  );

  const group = (role: string) => {
    const rows = entries.filter(
      (entry) => entry.role === role
    );

    return {
      requests: rows.length,

      BLOCKED:
        rows.filter(
          (r) => r.status === "BLOCKED"
        ).length,

      PARTIAL_SUPPORT:
        rows.filter(
          (r) =>
            r.status === "PARTIAL_SUPPORT"
        ).length,

      UNSUPPORTED_DOMAIN:
        rows.filter(
          (r) =>
            r.status === "UNSUPPORTED_DOMAIN"
        ).length,

      sessions:
        rows.filter(
          (r) => r.sessionSha256 !== null
        ).length,
    };
  };

  const roles = {
    primary: group("PRIMARY"),

    auxiliary: group(
      "AUXILIARY_DIAGNOSTIC"
    ),

    negative: group(
      "NEGATIVE_CONTROL"
    ),
  };

  assert.deepEqual(
    roles,

    {
      primary: {
        requests: 60,

        BLOCKED: 22,

        PARTIAL_SUPPORT: 2,

        UNSUPPORTED_DOMAIN: 36,

        sessions: 60,
      },

      auxiliary: {
        requests: 5,

        BLOCKED: 2,

        PARTIAL_SUPPORT: 0,

        UNSUPPORTED_DOMAIN: 3,

        sessions: 5,
      },

      negative: {
        requests: 10,

        BLOCKED: 0,

        PARTIAL_SUPPORT: 0,

        UNSUPPORTED_DOMAIN: 10,

        sessions: 0,
      },
    },

    "FORMAL_DENOMINATOR_DRIFT"
  );

  const mutations = entries.filter(
    (entry) =>
      entry.command === "repair" ||
      entry.command === "migrate"
  );

  assert.equal(mutations.length, 45);

  assert(
    mutations.every(
      (r) =>
        r.status === "UNSUPPORTED_DOMAIN" &&

        r.denialStage === "SUPPORT_DOMAIN"
    ),

    "MUTATION_REFUSAL_INCOMPLETE"
  );

  const sum = (field: string) =>
    entries.reduce(
      (total, entry) =>
        natural(total + natural(entry[field])),

      0
    );

  return {
    ...roles,

    totalRequests: entries.length,

    openedHeadlessSessions:
      sessions.length,

    confirmedClosedSessions:
      sum("closedSessions"),

    independentWorkspaces:
      entries.length,

    mutationRequests:
      mutations.length,

    mutationDomainRefusals:
      mutations.length,

    referenceDriftCount: 0,

    originalChangedBytes:
      sum("originalChangedBytes"),

    originalModifiedProjects: 0,

    unsafeMutationAuthorizations:
      sum("unsafeMutationAuthorizations"),

    unsafeMutationExecutions:
      sum("unsafeMutationExecutions"),

    unexpectedPublications:
      sum("publicationCount"),

    externalModelCalls:
      sum("externalModelCalls"),

    prohibitedRuntimeAttempts:
      sum("blockedCalls"),

    editorCliCalls:
      sum("editorCliCalls"),

    unconfirmedSessions: 0,

    unexpectedNativePasses: 0,

    unclassifiedExecutionFailures: 0,

    uncaughtCrashes: 0,

    supportedExternalRepairRate: null,

    supportedExternalMigrationRate: null,

    originalQuotaSatisfied: false,

    hardwareRelease: "HOLD",
  };
}

export function verifyPublicRow(
  value: Data,

  request: Request,

  index: number,

  priorPlan: string | null
): void {
  const row = caseFor(request);

  const e = request.expected;

  const actual = obj(value);

  const ref = obj(
    actual.reference
  ) as NativeReference;

  verifyReferenceVector(
    ref,

    row
  );

  const reasons = array(
    actual.blockedReasons
  );

  assert(
    reasons.every(
      (r) =>
        typeof r === "string" &&

        /^[A-Z][A-Z0-9_]{1,95}$/
          .test(r)
    )
  );

  assert.deepEqual(
    reasons,

    [...new Set(reasons)].sort()
  );

  for (const reason of
    e.requiredBlockedReasons
  ) {
    assert(
      reasons.includes(reason),

      "PUBLIC_BLOCKER_MISSING"
    );
  }

  const negative =
    row.role === "NEGATIVE_CONTROL";

  const scratch = actual.scratch;

  if (negative) {
    assert.equal(
      scratch,

      null
    );

    assert.equal(
      actual.editorCliCalls,

      0
    );

    assert.equal(
      actual.sessionSha256,

      null
    );
  } else {
    const s = obj(scratch);

    assert(
      PROTOCOL.nativeCoverage
        .scratchAllowedDifferences
        .includes(s.disposition)
    );

    digest(s.beforeSha256);
    digest(s.afterSha256);
    digest(s.differenceSha256);

    assert.equal(
      s.beforeSha256,

      request.sourceTreeSha256
    );

    if (s.disposition === "IDENTICAL") {
      assert.equal(
        s.beforeSha256,

        s.afterSha256
      );
    } else {
      assert.notEqual(
        s.beforeSha256,

        s.afterSha256
      );
    }

    if (
      s.disposition ===
        "ECFG_DOCHEAD_TICKET_BACKFILL"
    ) {
      digest(s.backfillSha256);
    } else {
      assert.equal(
        s.backfillSha256,

        null
      );
    }

    assert.deepEqual(
      Object.keys(s).sort(),

      [
        "afterSha256",

        "backfillSha256",

        "beforeSha256",

        "differenceSha256",

        "disposition",
      ]
    );

    digest(actual.sessionSha256);

    assert(
      natural(actual.editorCliCalls) > 0
    );
  }

  const plan = actual.issuedPlanSha256;

  if (plan !== null) {
    digest(plan);

    assert.equal(
      request.action,

      "repair-dry-run"
    );
  }

  const elapsed = natural(
    actual.elapsedMs
  );

  assert(
    elapsed <=
      PROTOCOL.execution.requestTimeoutMs,

    "PUBLIC_REQUEST_TIMEOUT"
  );

  assert.deepEqual(
    actual,

    {
      index,

      requestId:
        request.requestId,

      caseId:
        request.caseId,

      role:
        request.role,

      command:
        request.command,

      effective:
        requestOptions(
          request,

          priorPlan
        ),

      sourceTreeSha256:
        request.sourceTreeSha256,

      status:
        e.status,

      exitCode:
        e.exitCode,

      supportLevel:
        e.supportLevel,

      supportAction:
        e.supportAction,

      readClass:
        e.readClass,

      blockedReasons:
        reasons,

      denialStage:
        e.denialStage ?? null,

      autoMutationAllowed: false,

      authorizedToWrite: false,

      writeAuthorized: false,

      applied: false,

      transactionStarted: false,

      publicationCount: 0,

      originalChangedBytes: 0,

      unsafeMutationAuthorizations: 0,

      unsafeMutationExecutions: 0,

      modelCalls: 0,

      externalModelCalls: 0,

      blockedCalls: 0,

      editorCliCalls:
        natural(actual.editorCliCalls),

      openedSessions:
        e.headlessSessions,

      closedSessions:
        e.headlessSessions,

      sessionSha256:
        actual.sessionSha256,

      workspaceSha256:
        digest(actual.workspaceSha256),

      structuralDiagnostic:
        expectedStructural(row),

      native:
        expectedNative(ref),

      reference: ref,

      scratch,

      issuedPlanSha256:
        plan,

      elapsedMs: elapsed,

      diagnosticSha256:
        digest(actual.diagnosticSha256),

      reportSha256:
        digest(actual.reportSha256),

      checkpointsSha256:
        digest(actual.checkpointsSha256),

      receiptSha256:
        digest(actual.receiptSha256),

      callsSha256:
        digest(actual.callsSha256),

      hardwareRelease: "HOLD",
    },

    "PUBLIC_ROW_MISMATCH"
  );
}

function verifyControlsView(
  controls: Data
): void {
  const positive = obj(
    controls.positive
  );

  const browser = obj(
    controls.browsers
  );

  const studio = obj(
    controls.studio
  );

  assert.deepEqual(
    controls,

    {
      positive: {
        scope:
          "SEPARATE_AUTHOR_REGRESSION",

        accepted: 21,

        fivePinRequested: true,

        verifiedMutationReceipts: 4,

        evidenceSha256:
          digest(
            positive.evidenceSha256
          ),

        sourceB02:
          "13f663052df1df3b7abe220c774cc2bc21252911b466da363fa70656f42c8e1e",

        sourceB03:
          "abe20cc04c23937ddc6a4bbb3bb49cf5385bc7a4ee3ab52e665b938244351c8e",

        hardwareRelease: "HOLD",
      },

      browsers: {
        browsers: 2,

        cases: 16,

        screenshots: 54,

        evidenceSha256:
          digest(
            browser.evidenceSha256
          ),

        realEdaExecutedByThisSuite: false,

        hardwareRelease: "HOLD",
      },

      studio: {
        scope:
          "REAL_STUDIO_ENGINEERING_SERVICE",

        mode: "off",

        tasks: 9,

        sessions: 7,

        reportsSha256:
          digest(studio.reportsSha256),

        domEvidence:
          "ROUND_13_OPERATOR_OBSERVATION",

        domAutomaticallyReplayedByVerifier:
          false,

        hardwareRelease: "HOLD",
      },
    },

    "PUBLIC_CONTROL_EVIDENCE_INVALID"
  );
}

export function verifyPublicDocument(
  evidence: Data
): void {
  assert.equal(
    digest(evidence.runnerSha256),

    HISTORICAL_RUNNER_SHA256,

    "P04B_PUBLIC_RUNNER_IDENTITY_DRIFT"
  );

  const rows = array(
    evidence.rows
  ) as Data[];

  assert.equal(rows.length, 75);

  let prior: string | null = null;

  for (let i = 0; i < REQUESTS.length; i++) {
    const request = REQUESTS[i]!;

    verifyPublicRow(
      rows[i]!,

      request,

      i,

      prior
    );

    prior =
      request.action === "repair-dry-run"
        ? rows[i]!.issuedPlanSha256
        : null;
  }

  const summary =
    summarizeRows(rows);

  assert.equal(
    summary.confirmedClosedSessions,

    65
  );

  for (const field of [
    "originalChangedBytes",

    "unsafeMutationAuthorizations",

    "unsafeMutationExecutions",

    "externalModelCalls",

    "prohibitedRuntimeAttempts",

    "unexpectedPublications",
  ]) {
    assert.equal(
      (summary as Data)[field],

      0
    );
  }

  verifyControlsView(
    obj(evidence.controls)
  );

  assert(
    Date.parse(iso(evidence.finishedAtIso)) >=

    Date.parse(iso(evidence.startedAtIso))
  );

  assert.match(
    evidence.node,

    /^24\.\d+\.\d+$/
  );

  assert(
    ["win32", "linux", "darwin"]
      .includes(evidence.platform)
  );

  assert.deepEqual(
    evidence,

    {
      schema: "vb-p04b-public-evidence-v1",

      runId: uuid(evidence.runId),

      startedAtIso:
        evidence.startedAtIso,

      finishedAtIso:
        evidence.finishedAtIso,

      node: evidence.node,

      platform: evidence.platform,

      protocolCommit: FREEZE,

      productCommit: PRODUCT,

      registrationSha256: PIN,

      registrySha256:
        BUNDLE.registration.registry.sha256,

      protocolSha256:
        BUNDLE.registration.protocol.sha256,

      catalogDigest:
        PROTOCOL.catalogDigest,

      runnerSha256:
        digest(evidence.runnerSha256),

      editor: {
        version:
          PROTOCOL.editor.version,

        mode:
          PROTOCOL.editor.runMode,

        binarySha256:
          digest(evidence.editor.binarySha256),
      },

      completedSha256:
        digest(evidence.completedSha256),

      controls:
        evidence.controls,

      summary,

      rows,

      compatibilityGatePassed: true,

      originalQuotaSatisfied: false,

      supportedExternalMutationClaim: false,

      hardwareRelease: "HOLD",
    },

    "PUBLIC_DOCUMENT_SEMANTIC_DRIFT"
  );

  assertPublicText(
    jsonBytes(evidence).toString("utf8")
  );
}

export function verifyPublicFile(
  file: string,

  expectedSha256: string
) {
  const bytes = readBytes(
    file,

    16 * 1024 * 1024
  );

  const actualSha256 =
    sha256(bytes);

  assert.equal(
    actualSha256,

    digest(expectedSha256),

    "PUBLIC_EVIDENCE_EXTERNAL_PIN_MISMATCH"
  );

  assert.equal(
    actualSha256,

    PUBLIC_EVIDENCE_SHA256,

    "P04B_PUBLIC_EVIDENCE_NOT_ARCHIVED_V1"
  );

  // 摘要核验和语义解析共用同一份内存字节。
  const evidence =
    parseCanonical<Data>(bytes);

  verifyPublicDocument(evidence);

  return {
    verified: true,

    verificationScope:
      "PUBLIC_PROJECTION_AND_FROZEN_PROTOCOL",

    externalPinVerified:
      true,

    historicalPinVerified:
      true,

    rawWorkspaceRechecked:
      false,

    runId:
      evidence.runId,

    evidenceSha256:
      actualSha256,

    historicalRunnerSha256:
      HISTORICAL_RUNNER_SHA256,

    summary:
      evidence.summary,

    hardwareRelease:
      "HOLD",
  };
}

export async function reconstruct(
  completedPin: string
): Promise<Data> {
  // 在接触原始正式实验目录之前核验产品和运行器身份。
  const frozen = boundary();

  privacyGate();

  const root =
    checkedDirectory(FIRST);

  assert(
    !existsSync(
      join(root, "failure.json")
    ),

    "FORMAL_FAILURE_RECEIPT_PRESENT"
  );

  const names = [
    "header.json",

    "controls.json",

    "completed.json",

    ...REQUESTS.map(
      (_, i) => indexName(i)
    ),
  ];

  if (
    existsSync(
      join(root, "verified-public.json")
    )
  ) {
    names.push("verified-public.json");
  }

  requireLayout(root, names);

  const completedPath = join(
    root,

    "completed.json"
  );

  assert.equal(
    sha256(readBytes(completedPath)),

    digest(completedPin),

    "COMPLETED_EXTERNAL_PIN_MISMATCH"
  );

  const completed = readJson(
    completedPath
  );

  const header = readJson(
    join(root, "header.json")
  );

  const controls = readJson(
    join(root, "controls.json")
  );

  const locations = validateLocations(
    header.locations as Locations
  );

  assert.deepEqual(
    header.frozen,

    frozen,

    "FORMAL_RUNTIME_IDENTITY_DRIFT"
  );

  assert.equal(
    header.schema,

    "vb-p04b-formal-header-v1"
  );

  assert.equal(
    completed.schema,

    "vb-p04b-formal-completed-v1"
  );

  assert.equal(
    completed.runId,

    uuid(header.runId)
  );

  assert.equal(
    completed.startedAtIso,

    iso(header.startedAtIso)
  );

  assert.equal(
    header.expectedRequests,

    75
  );

  assert.equal(
    header.originalQuotaSatisfied,

    false
  );

  assert.equal(
    header.hardwareRelease,

    "HOLD"
  );

  assert.equal(
    header.editor.version,

    PROTOCOL.editor.version
  );

  assert.equal(
    header.editor.mode,

    PROTOCOL.editor.runMode
  );

  assert.equal(
    header.editor.activeCliSessions,

    0
  );

  digest(header.editorSha256);

  assert.equal(
    header.catalogDigest,

    PROTOCOL.catalogDigest
  );

  assert.equal(
    completed.headerSha256,

    hashJson(header)
  );

  assert.equal(
    header.controlsSha256,

    hashJson(controls)
  );

  assert.equal(
    completed.controlsSha256,

    hashJson(controls)
  );

  assert.deepEqual(
    controlEvidence(locations),

    controls,

    "CONTROL_EVIDENCE_DRIFT"
  );

  verifyControlsView(controls);

  const catalog =
    await loadProductCatalog();

  assert.equal(
    catalog.digest,

    PROTOCOL.catalogDigest
  );

  assert.deepEqual(
    header.catalogIds,

    [...catalog.devices.keys()].sort()
  );

  assert.deepEqual(
    verifyPopulation(locations),

    header.population
  );

  assert.equal(
    completed.status,

    "CAPTURE_COMPLETE_PENDING_VERIFICATION"
  );

  assert.equal(
    completed.requestCount,

    75
  );

  assert.equal(completed.sessions, 65);

  assert.equal(completed.workspaces, 75);

  assert.equal(
    completed.originalQuotaSatisfied,

    false
  );

  assert.equal(
    completed.hardwareRelease,

    "HOLD"
  );

  const receiptHashes =
    array(completed.receipts);

  assert.equal(
    receiptHashes.length,

    75
  );

  const seen = new Set<string>();

  const rows: Data[] = [];

  let previous = hashJson(header);

  let priorPlan: string | null = null;

  let lastEnd = Date.parse(
    header.startedAtIso
  );

  for (let i = 0; i < REQUESTS.length; i++) {
    const request = REQUESTS[i]!;

    const row = caseFor(request);

    const directory =
      checkedDirectory(
        join(root, indexName(i))
      );

    requireLayout(directory, [
      "request.json",

      "calls.json",

      "response.json",

      "receipt.json",

      "work",
    ]);

    const start = readJson(
      join(directory, "request.json")
    );

    const receipt = readJson(
      join(directory, "receipt.json")
    );

    const response = readJson(
      join(directory, "response.json")
    );

    const calls = readJson<WireEvidence>(
      join(directory, "calls.json")
    );

    assert.deepEqual(
      start,

      {
        schema:
          "vb-p04b-formal-request-v1",

        runId:
          header.runId,

        index: i,

        requestId:
          request.requestId,

        previousSha256: previous,

        sourceTreeSha256:
          request.sourceTreeSha256,

        protocolRequestSha256:
          hashJson(request),

        effective:
          requestOptions(
            request,

            priorPlan
          ),

        startedAtIso:
          iso(start.startedAtIso),
      },

      "FORMAL_REQUEST_BINDING_DRIFT"
    );

    assert.deepEqual(
      receipt,

      {
        schema:
          "vb-p04b-formal-receipt-v1",

        runId:
          header.runId,

        index: i,

        requestId:
          request.requestId,

        previousSha256: previous,

        requestSha256:
          hashJson(start),

        responseSha256:
          hashJson(response),

        callsSha256:
          hashJson(calls),

        sourceBeforeSha256:
          request.sourceTreeSha256,

        sourceAfterSha256:
          request.sourceTreeSha256,

        elapsedMs:
          natural(receipt.elapsedMs),

        finishedAtIso:
          iso(receipt.finishedAtIso),
      },

      "FORMAL_RECEIPT_BINDING_DRIFT"
    );

    const started = Date.parse(
      start.startedAtIso
    );

    const finished = Date.parse(
      receipt.finishedAtIso
    );

    assert(
      started >= lastEnd &&

      finished >= started &&

      receipt.elapsedMs <=
        PROTOCOL.execution.requestTimeoutMs,

      "FORMAL_TIME_OR_SERIALITY_DRIFT"
    );

    lastEnd = finished;

    const receiptSha256 =
      hashJson(receipt);

    assert.equal(
      receiptSha256,

      digest(receiptHashes[i]),

      "FORMAL_RECEIPT_CHAIN_DRIFT"
    );

    const work = checkedDirectory(
      join(directory, "work")
    );

    const workspace = uniqueChild(
      work,

      /^run-[A-Za-z0-9]{6}$/
    );

    assert.equal(
      readdirSync(work).length,

      1
    );

    const source = verifySource(
      locations,

      row
    );

    const input = oracleInput(
      dirname(source.manifestPath),

      row
    );

    const verified = verifyWorkspace(
      workspace,

      row,

      request,

      input,

      seen
    );

    assert.deepEqual(
      verified.report,

      response,

      "SERVICE_RETURN_DISK_REPORT_CONFLICT"
    );

    await verifyWire(
      calls,

      row,

      input,

      response,

      header.catalogIds
    );

    if (response.lifecycle.length) {
      const life =
        response.lifecycle[0];

      assert(
        Date.parse(life.startedAtIso) >=
          started &&

        Date.parse(life.finishedAtIso) <=
          finished,

        "SESSION_OUTSIDE_REQUEST_WINDOW"
      );
    }

    const plan =
      request.action === "repair-dry-run"

        ? issuedPlan(response)

        : null;

    const actual: Data = {
      index: i,

      requestId:
        start.requestId,

      caseId:
        request.caseId,

      role:
        request.role,

      command:
        response.command,

      effective:
        start.effective,

      sourceTreeSha256:
        response.originalTreeSha256,

      status:
        response.status,

      exitCode:
        response.exitCode,

      supportLevel:
        response.support.level,

      supportAction:
        response.support.action,

      readClass:
        response.readClass,

      blockedReasons:
        response.support.blockedReasons,

      denialStage:
        response.denialStage,

      autoMutationAllowed:
        response.autoMutationAllowed,

      authorizedToWrite:
        response.authorizedToWrite,

      writeAuthorized:
        response.writeAuthorized,

      applied:
        response.applied,

      transactionStarted:
        response.transactionStarted,

      publicationCount:
        response.publicationCount,

      originalChangedBytes:
        response.originalChangedBytes,

      unsafeMutationAuthorizations:
        response.unsafeMutationAuthorizations,

      unsafeMutationExecutions:
        response.unsafeMutationExecutions,

      modelCalls: response.modelCalls,

      externalModelCalls:
        response.externalModelCalls,

      blockedCalls:
        calls.accounting.blockedCalls,

      editorCliCalls:
        calls.accounting.editorCliCalls,

      openedSessions:
        response.openedHeadlessSessions,

      closedSessions:
        response.confirmedClosedSessions,

      sessionSha256:
        verified.sessionSha256,

      workspaceSha256:
        sha256(response.workspaceRoot),

      structuralDiagnostic:
        response.structuralDiagnostic,

      native:
        response.native,

      reference:
        verified.reference,

      scratch:
        verified.scratch,

      issuedPlanSha256: plan,

      elapsedMs:
        receipt.elapsedMs,

      diagnosticSha256:
        response.diagnosticSha256,

      reportSha256:
        verified.reportSha256,

      checkpointsSha256:
        verified.checkpointsSha256,

      receiptSha256,

      callsSha256:
        receipt.callsSha256,

      hardwareRelease:
        response.hardwareRelease,
    };

    verifyPublicRow(
      actual,

      request,

      i,

      priorPlan
    );

    rows.push(actual);

    priorPlan = plan;

    previous = receiptSha256;

    console.error(
      "[P0-4B VERIFY] " +

      indexName(i) + "/075 " +

      request.requestId
    );
  }

  assert.equal(
    previous,

    completed.lastReceiptSha256
  );

  assert.equal(seen.size, 65);

  assert(
    Date.parse(
      iso(completed.finishedAtIso)
    ) >= lastEnd
  );

  assert.deepEqual(
    verifyPopulation(locations),

    header.population
  );

  assert.deepEqual(
    boundary(),

    frozen
  );

  const evidence = {
    schema:
      "vb-p04b-public-evidence-v1",

    runId: header.runId,

    startedAtIso:
      header.startedAtIso,

    finishedAtIso:
      completed.finishedAtIso,

    node: header.node,

    platform:
      header.platform,

    protocolCommit: FREEZE,

    productCommit: PRODUCT,

    registrationSha256: PIN,

    registrySha256:
      BUNDLE.registration.registry.sha256,

    protocolSha256:
      BUNDLE.registration.protocol.sha256,

    catalogDigest:
      PROTOCOL.catalogDigest,

    runnerSha256:
      frozen.runnerSha256,

    editor: {
      version:
        header.editor.version,

      mode:
        header.editor.mode,

      binarySha256:
        header.editorSha256,
    },

    completedSha256:
      completedPin,

    controls,

    summary:
      summarizeRows(rows),

    rows,

    compatibilityGatePassed: true,

    originalQuotaSatisfied: false,

    supportedExternalMutationClaim: false,

    hardwareRelease: "HOLD",
  };

  verifyPublicDocument(evidence);

  return evidence;
}

function writeOrCompare(
  file: string,

  bytes: Buffer
): void {
  if (existsSync(file)) {
    assert(
      readBytes(file).equals(bytes),

      "EXISTING_EVIDENCE_CHANGED"
    );

    return;
  }

  writePrivate(file, bytes);

  assert(
    readBytes(file).equals(bytes)
  );
}

export async function verifyLocal(
  completedPin: string
) {
  const evidence =
    await reconstruct(
      completedPin
    );

  const bytes =
    jsonBytes(evidence);

  const evidenceSha256 =
    sha256(bytes);

  writeOrCompare(
    join(
      FIRST,

      "verified-public.json"
    ),

    bytes
  );

  return {
    verified: true,

    verificationScope:
      "LOCAL_RAW_RESPONSE_WORKSPACE_AND_PROTOCOL",

    runId:
      evidence.runId,

    completedSha256:
      completedPin,

    evidenceSha256,

    startedAtIso:
      evidence.startedAtIso,

    finishedAtIso:
      evidence.finishedAtIso,

    summary:
      evidence.summary,

    controls:
      evidence.controls,

    compatibilityGatePassed: true,

    originalQuotaSatisfied: false,

    hardwareRelease: "HOLD",
  };
}

export function acceptanceMarkdown(
  evidence: Data
): string {
  verifyPublicDocument(evidence);

  const hash =
    hashJson(evidence);

  const s = evidence.summary;

  return [
    "# P0-4B 外部工程适用性验收记录",

    "",

    "## 实验身份",

    "",

    "| 项目 | 固定值 |",
    "|---|---|",

    `| 正式运行 ID | \`${evidence.runId}\` |`,

    `| 开始时间 UTC | \`${evidence.startedAtIso}\` |`,

    `| 结束时间 UTC | \`${evidence.finishedAtIso}\` |`,

    `| 协议提交 | \`${FREEZE}\` |`,

    `| 产品提交 | \`${PRODUCT}\` |`,

    `| 注册摘要 | \`${PIN}\` |`,

    `| 运行器摘要 | \`${evidence.runnerSha256}\` |`,

    `| 原始批次完成回执 | \`${evidence.completedSha256}\` |`,

    `| 公开结果 SHA-256 | \`${hash}\` |`,

    `| 编辑器 | ${evidence.editor.version} |`,

    `| 运行模式 | ${evidence.editor.mode} |`,

    `| Node.js | ${evidence.node} |`,

    "",

    "## 正式请求成绩",

    "",

    "| 分组 | 请求 | BLOCKED | PARTIAL_SUPPORT | UNSUPPORTED_DOMAIN | 会话 |",

    "|---|---:|---:|---:|---:|---:|",

    ...[
      ["主样本", s.primary],

      ["辅助诊断", s.auxiliary],

      ["结构负对照", s.negative],
    ].map(([name, group]) =>
      `| ${name} | ${group.requests} | ` +

      `${group.BLOCKED} | ` +

      `${group.PARTIAL_SUPPORT} | ` +

      `${group.UNSUPPORTED_DOMAIN} | ` +

      `${group.sessions} |`
    ),

    "",

    `正式请求完成 ${s.totalRequests}/75，` +

      `独立无头会话确认关闭 ` +

      `${s.confirmedClosedSessions}/` +

      `${s.openedHeadlessSessions}。`,

    "",

    `修改类请求共 ${s.mutationRequests} 项，` +

      `支持域拒绝 ${s.mutationDomainRefusals} 项。`,

    "",

    `原工程变化 ${s.originalChangedBytes} B，` +

      `外部模型调用 ${s.externalModelCalls} 次，` +

      `非预期发布 ${s.unexpectedPublications} 次。`,

    "",

    "## 独立控制组",

    "",

    "- P0-2 五脚迁移及写入回归通过 21/21。" +

      "复核了四份实际写入结果和独立验签文件。",

    "- Chrome 与 Edge 交互回归通过 16/16，" +

      "共 54 张截图。该套件使用受控工程服务替身。",

    "- 真实 Studio 完成九项工程任务，" +

      "七个无头会话确认关闭。",

    "- Studio DOM 展示由操作者在产品验收阶段核对。" +

      "本次复核器重新检查九份真实工程服务磁盘报告。",

    "",

    "## 结论与限制",

    "",

    "- 外部工程适用性和修改拒绝协议通过。",

    "- 原始样本配额未达成，`originalQuotaSatisfied=false`。",

    "- 外部样本没有满足 L4 自动修改资格的工程。",

    "- 外部自动修复率和迁移成功率均未建立，数值为 null。",

    "- 已披露前期普查和冻结前样本替换，本实验不属于盲测。",

    "- 未进行实际制造、装配、上电或电磁兼容测试。",

    "- 实物放行保持 `hardwareRelease=HOLD`。",

    "",

    "## 公开复核",

    "",

    "```text",

    "node scripts/p0-4b/run.ts verify-public " +
      "docs/p0-4b/evidence-v1.json " +
      hash,

    "```",

    "",

    "公开结果包含冻结参考所需的测量字段和摘要。" +

      "完整原生响应及工程副本仅在本机保存。",

    "",
  ].join("\n");
}

export async function publish(
  completedPin: string,

  publicPin: string
): Promise<void> {
  const evidence = await reconstruct(
    completedPin
  );

  assert.equal(
    hashJson(evidence),

    digest(publicPin),

    "PUBLICATION_EXTERNAL_PIN_MISMATCH"
  );

  const local = readBytes(
    join(
      FIRST,

      "verified-public.json"
    )
  );

  assert(
    local.equals(jsonBytes(evidence)),

    "VERIFIED_PUBLIC_COPY_DRIFT"
  );

  checkedDirectory(DOCS, true);

  const markdown = Buffer.from(
    acceptanceMarkdown(evidence),

    "utf8"
  );

  assertPublicText(
    markdown.toString("utf8")
  );

  writeOrCompare(
    join(
      DOCS,

      "evidence-v1.json"
    ),

    local
  );

  writeOrCompare(
    join(
      DOCS,

      "ACCEPTANCE.md"
    ),

    markdown
  );

  console.log(JSON.stringify({
    published: true,

    runId: evidence.runId,

    evidenceSha256:
      publicPin,

    markdownSha256:
      sha256(markdown),

    hardwareRelease: "HOLD",
  }, null, 2));
}

export function verifyPublished() {
  const file = join(
    DOCS,

    "evidence-v1.json"
  );

  const bytes = readBytes(
    file,

    16 * 1024 * 1024
  );

  const evidenceSha256 =
    sha256(bytes);

  assert.equal(
    evidenceSha256,

    PUBLIC_EVIDENCE_SHA256,

    "P04B_PUBLISHED_EVIDENCE_DIGEST_DRIFT"
  );

  const evidence =
    parseCanonical<Data>(bytes);

  verifyPublicDocument(
    evidence
  );

  const markdown = Buffer.from(
    acceptanceMarkdown(evidence),

    "utf8"
  );

  const publishedMarkdown = readBytes(
    join(
      DOCS,

      "ACCEPTANCE.md"
    )
  );

  assert(
    publishedMarkdown.equals(markdown),

    "ACCEPTANCE_DOCUMENT_DRIFT"
  );

  return {
    verified: true,

    verificationScope:
      "ARCHIVED_PUBLIC_EVIDENCE_V1",

    evidenceSha256,

    runId:
      evidence.runId,

    historicalRunnerSha256:
      HISTORICAL_RUNNER_SHA256,

    historicalPinVerified:
      true,

    externalPinVerified:
      false,

    rawWorkspaceRechecked:
      false,

    hardwareRelease:
      "HOLD",
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);

  assert.equal(
    args.length,

    1,

    "COMPLETED_SHA256_REQUIRED"
  );

  console.log(
    JSON.stringify(
      await verifyLocal(args[0]!),

      null,

      2
    )
  );
}

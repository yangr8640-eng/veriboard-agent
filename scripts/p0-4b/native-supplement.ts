import assert from "node:assert/strict";

import { randomUUID } from "node:crypto";

import {
  basename,
  join,
} from "node:path";

import {
  mkdtempSync,
  readFileSync,
} from "node:fs";

import {
  fileURLToPath,
} from "node:url";

import {
  checkedDirectory,
  checkedRegular,
  createWorkspace,
  scanTree,
  sha256,
  within,
  writePrivate,

  ScopedLcedaAdapter,

  type ProjectWorkspace,
} from "../../apps/project-workspace/src/index.ts";

import {
  loadProductCatalog,
} from "../../apps/engineering-service/src/catalog.ts";

import {
  verifyFrozenBoundary,
} from "../p0-2/run.ts";

import {
  CANDIDATES,
  screen,

  type Candidate,
} from "./screen.ts";

import {
  inspectProbeInput,
  safeDiagnostic,
} from "./native-input.ts";

import {
  checkRuntime,
  classifyScreening,
  collect,
  formatBusinessEvidence,
  newEvidence,
  openLog,
  remaining,
  validateCopy,
  verifySessionLedger,

  type ProbeInput,
  type OfflineRecord,
} from "./native-screen.ts";

import {
  installProbeFence,
} from "./native-fence.ts";

import {
  CATALOG_DIGEST,
  TREE_PINS,
  PRIMARY_IDS,
  cohortManifest,
  readOnlyFormatDecision,
} from "./supplement-policy.ts";

import {
  ProbeCommandGate,
  createDisposableRead,
  protectedTrees,
} from "./disposable-read.ts";

import {
  COHORT_SHA256,
} from "./probe-compat.ts";

const CACHE = fileURLToPath(
  new URL(
    "../../.cache/p0-4b/",
    import.meta.url
  )
);

const CASE_BUDGET_MS = 20 * 60 * 1000;

type Scratch =
  ReturnType<typeof createDisposableRead>;

type ScratchEvidence =
  Awaited<ReturnType<Scratch["inspectAfterClose"]>>;

async function validate(
  adapter: ScopedLcedaAdapter,

  gate: ProbeCommandGate,

  workspace: ProjectWorkspace,

  path: string,

  deadline: number
) {
  const file = checkedRegular(
    join(
      workspace.workingDirectory,
      ...path.split("/")
    )
  );

  assert(
    within(workspace.workingDirectory, file),

    "FORMAT_FILE_ESCAPE"
  );

  const args = [
    "format",
    "validate",
    "--file",
    file.replaceAll("\\", "/"),
    "--max-problems",
    "10000",
  ];

  gate.allowFormat(file);

  try {
    const strict = await adapter.execJson<unknown>(
      args,
      remaining(deadline, 45_000)
    );

    const lenient = await adapter.execJson<unknown>(
      [
        ...args,
        "--lenient",
        "true",
      ],

      remaining(deadline, 45_000)
    );

    return {
      path,

      // 原产品判据完整保留。
      productFormat:
        formatBusinessEvidence(
          file,
          strict,
          lenient
        ),

      // 仅用于此固定语料的隔离观察。
      observation:
        readOnlyFormatDecision(
          strict,
          lenient
        ),
    };
  } finally {
    gate.finishFormat();
  }
}

type FormatRow =
  Awaited<ReturnType<typeof validate>>;

function evaluateInput(
  row: Candidate,

  input: ProbeInput,

  formats: readonly FormatRow[]
) {
  const id = row[0];
  const inventory = input.inventory;

  const reasons: string[] = [];

  if (id === "D01") {
    assert(
      input.streams.length === 0 &&
        inventory.missingCount === 4 &&
        inventory.primaryCount === 4,

      "D01_NEGATIVE_CONTROL_DRIFT"
    );

    return {
      allowed: false,
      readClass: "MISSING_STREAMS",
      negativeConfirmed: true,
      reasons: ["PRIMARY_STREAMS_MISSING"],
    };
  }

  if (id === "E02") {
    const failure = input.streams.find(
      (s) =>
        s.path === "sch/TraceveilV2/MCU.esch2"
    )?.firstFailure;

    assert(
      failure?.line === 579 &&
        failure.bytes === 501 &&
        failure.code === "SYNTAX_ERROR" &&
        failure.lineSha256 ===
          "39d9074f0e619003d6bbb1f19f843420c373a837348fd62d856a11764a424f11" &&
        inventory.unreadable.length === 1,

      "E02_NEGATIVE_CONTROL_DRIFT"
    );

    return {
      allowed: false,
      readClass: "MALFORMED_STREAM",
      negativeConfirmed: true,
      reasons: ["V3_CONCATENATED_RECORDS"],
    };
  }

  if (
    !input.live ||

    (
      input.live.profile.sheets.length === 0 &&
      input.live.profile.pcbs.length === 0
    )
  ) {
    reasons.push(
      "LIVE_DOCUMENT_POPULATION_UNPROVEN"
    );
  }

  if (
    !inventory.structurallyEligible ||
    input.streams.length === 0
  ) {
    reasons.push("DOCUMENT_STRUCTURE_UNPROVEN");
  }

  if (
    input.streams.length > 96 ||
    input.profile.pcbs.length > 8 ||
    input.profile.schematics.length > 8
  ) {
    reasons.push("RESOURCE_LIMIT");
  }

  const actual = formats
    .map((f) => f.path)
    .sort();

  const expected = input.streams
    .map((s) => s.path)
    .sort();

  if (
    new Set(actual).size !== actual.length ||
    JSON.stringify(actual) !==
      JSON.stringify(expected)
  ) {
    reasons.push("STREAM_VALIDATION_SET_MISMATCH");
  }

  for (const f of formats) {
    if (
      !f.observation.eligibleForIsolatedObservation
    ) {
      reasons.push(
        ...f.observation.reasons
      );
    }
  }

  const readClass = reasons.length
    ? "REJECTED"

    : formats.some(
        (f) =>
          f.observation.readClass ===
            "DANGLING_DIAGNOSTIC"
      )
      ? "DANGLING_DIAGNOSTIC"

      : formats.some(
          (f) =>
            f.observation.readClass ===
              "SCHEMA_ONLY"
        )
        ? "SCHEMA_ONLY"
        : "STRICT";

  return {
    allowed: reasons.length === 0,

    readClass,

    negativeConfirmed: false,

    reasons: [...new Set(reasons)].sort(),
  };
}

interface Runtime {
  adapter: ScopedLcedaAdapter;

  gate: ProbeCommandGate;

  seen: Set<string>;

  catalogIds: string[];

  root: string;
}

async function runCase(
  row: Candidate,

  runtime: Runtime,

  emitOffline: (r: OfflineRecord) => void
) {
  const {
    adapter,
    gate,
    seen,
    catalogIds,
    root,
  } = runtime;

  const id = row[0];

  const started = performance.now();

  const deadline =
    started + CASE_BUDGET_MS;

  const startLife = adapter.lifecycle.length;

  const startReceipts =
    adapter.receipts.length;

  const startOpens =
    gate.authorizedOpenCount;

  let source = "";

  const before = screen(
    row,

    (directory) => {
      source = directory;
    }
  );

  emitOffline(before);

  assert.equal(
    before.tree.treeSha256,

    TREE_PINS[id],

    "SCREENING_TREE_PIN_MISMATCH"
  );

  assert(
    source && within(CACHE, source),

    "SCREENING_SOURCE_ESCAPE"
  );

  const evidence = newEvidence();

  let stage = "CREATE_WORKSPACE";

  let workspace:
    | ProjectWorkspace
    | undefined;

  let protection:
    | ReturnType<typeof protectedTrees>
    | undefined;

  let scratch: Scratch | undefined;

  let scratchEvidence:
    | ScratchEvidence
    | null = null;

  let input: ProbeInput | null = null;

  let decision:
    | ReturnType<typeof evaluateInput>
    | null = null;

  const formats: FormatRow[] = [];

  let editorVersion: string | null = null;
  let runMode: string | null = null;

  let sid: string | null = null;

  let openAttempted = false;

  let ledgerVerified = false;
  let protectedVerified = false;
  let upstreamVerified = false;

  let afterSha256: string | null = null;

  const invariantErrors: Array<{
    stage: string;
    code: string;
    messageSha256: string;
  }> = [];

  let failure:
    | {
        stage: string;
        code: string;
        messageSha256: string;
      }
    | null = null;

  try {
    const ws = createWorkspace(
      join(
        source,
        row[4].split("/").at(-1)!
      ),

      join(root, "workspaces", id)
    );

    workspace = ws;

    validateCopy(ws, source, before);

    const guards = protectedTrees(
      ws,
      before.tree
    );

    protection = guards;

    guards.verify("SUPPLEMENT_READY");

    stage = "INPUT_STRUCTURE";

    const inspected = inspectProbeInput(
      ws.workingDirectory,

      ws.manifestName,

      before.tree
    );

    input = inspected;

    if (id !== "D01" && id !== "E02") {
      stage = "EDITOR_PREFLIGHT";

      const version =
        await adapter.getVersionBanner();

      const mode =
        await adapter.queryMode();

      assert(
        mode.ok,
        "EDITOR_MODE_UNAVAILABLE"
      );

      editorVersion = version;
      runMode = mode.value.mode;

      checkRuntime(
        version,
        runMode
      );

      stage = "STREAM_VALIDATION";

      assert(
        inspected.streams.length <= 96,
        "SCREENING_STREAM_LIMIT"
      );

      for (const stream of inspected.streams) {
        formats.push(
          await validate(
            adapter,
            gate,
            ws,
            stream.path,
            deadline
          )
        );
      }
    }

    guards.verify("SUPPLEMENT_AFTER_FORMAT");

    decision = evaluateInput(
      row,
      inspected,
      formats
    );

    if (decision.allowed) {
      stage = "ALLOCATE_DISPOSABLE_COPY";

      const draft = createDisposableRead(
        ws,

        source,

        before.tree
      );

      scratch = draft;

      guards.verify("SUPPLEMENT_BEFORE_OPEN");

      assert.deepEqual(
        scanTree(draft.directory),

        before.tree,

        "DISPOSABLE_PREOPEN_DRIFT"
      );

      remaining(deadline, 100_000);

      gate.allowOpen(
        ws,
        draft.directory
      );

      stage = "HEADLESS_READ";
      openAttempted = true;

      await adapter.withHeadlessSession(
        async (sessionId) => {
          sid = sessionId;

          assert(
            !seen.has(sessionId),

            "SESSION_ID_REUSED"
          );

          gate.bindSession(sessionId);

          const scope = draft.scope(
            adapter,
            sessionId
          );

          await scope.assertLive();

          guards.verify(
            "SUPPLEMENT_OWNED_SESSION"
          );

          const mode = await adapter.queryMode();

          assert(
            mode.ok && editorVersion !== null,

            "EDITOR_MODE_UNAVAILABLE"
          );

          checkRuntime(
            editorVersion,
            mode.value.mode
          );

          const health = await adapter.doctor();

          assert(
            health.ok &&
              health.value.connected === true &&
              health.value.versionMatch === true &&
              typeof health.value.bridgeVersion ===
                "string" &&
              /^4\.1\.128(?:\.eafc08c8)?$/
                .test(health.value.bridgeVersion),

            "EDITOR_BRIDGE_UNCONFIRMED"
          );

          await collect(
            adapter,

            scope,

            inspected,

            catalogIds,

            evidence,

            deadline
          );

          await scope.assertLive();

          guards.verify(
            "SUPPLEMENT_READ_COMPLETE"
          );
        },

        {
          path: draft.file,
        }
      );

      stage = "HEADLESS_CLOSED";
    }
  } catch (error) {
    failure = {
      stage,

      ...safeDiagnostic(error),
    };
  } finally {
    gate.reset();

    const lifecycle =
      adapter.lifecycle.slice(startLife);

    const receipts =
      adapter.receipts.slice(startReceipts);

    try {
      if (openAttempted) {
        assert(
          sid !== null,

          "OPEN_WITHOUT_OWNED_CALLBACK"
        );
      }

      verifySessionLedger(
        sid,

        lifecycle,

        receipts,

        seen
      );

      assert.equal(
        gate.authorizedOpenCount - startOpens,

        openAttempted ? 1 : 0,

        "OPEN_COMMAND_COUNT_MISMATCH"
      );

      ledgerVerified = true;
    } catch (error) {
      invariantErrors.push({
        stage: "SESSION_LEDGER",

        ...safeDiagnostic(error),
      });
    }

    if (scratch && ledgerVerified && sid !== null) {
      try {
        scratchEvidence =
          await scratch.inspectAfterClose();

        assert(
          scratchEvidence.disposition ===
            "IDENTICAL" ||

          scratchEvidence.disposition ===
            "MANIFEST_WHITESPACE_ONLY" ||

          (
            scratchEvidence.disposition ===
              "ECFG_DOCHEAD_TICKET_BACKFILL" &&

            scratchEvidence.ecfgBackfill !== null &&

            scratchEvidence.ecfgBackfill
              .remainingBytesIdentical === true
          ),

          "DISPOSABLE_FORBIDDEN_CHANGE"
        );
      } catch (error) {
        invariantErrors.push({
          stage: "DISPOSABLE_POSTCHECK",

          ...safeDiagnostic(error),
        });
      }
    }

    try {
      assert(
        protection && workspace,

        "PROTECTED_TREE_GUARD_MISSING"
      );

      protection.verify(
        "SUPPLEMENT_FINAL"
      );

      assert(
        workspace.checkpoints.length > 0 &&
          workspace.checkpoints.every(
            (c) => c.identical
          ),

        "PROTECTED_SOURCE_CHECKPOINT_FAILURE"
      );

      protectedVerified = true;
    } catch (error) {
      invariantErrors.push({
        stage: "PROTECTED_TREES",

        ...safeDiagnostic(error),
      });
    }

    try {
      const after = screen(row);

      afterSha256 = after.tree.treeSha256;

      assert.deepEqual(
        after.source,

        before.source,

        "UPSTREAM_IDENTITY_CHANGED"
      );

      assert.deepEqual(
        after.tree,

        before.tree,

        "UPSTREAM_BYTES_CHANGED"
      );

      assert.deepEqual(
        after.license.noticeCandidates,

        before.license.noticeCandidates,

        "UPSTREAM_LICENSE_EVIDENCE_CHANGED"
      );

      upstreamVerified = true;
    } catch (error) {
      invariantErrors.push({
        stage: "UPSTREAM_FINAL",

        ...safeDiagnostic(error),
      });
    }
  }

  const lifecycle =
    adapter.lifecycle.slice(startLife);

  const receipts =
    adapter.receipts.slice(startReceipts);

  const measurement =
    decision?.allowed && input?.live

      ? classifyScreening(
          evidence,

          input.live.profile,

          input.profile
        )

      : null;

  const fatal =
    invariantErrors.length > 0 ||

    !upstreamVerified ||
    !protectedVerified ||
    !ledgerVerified ||

    (
      openAttempted &&
      scratchEvidence === null
    ) ||

    (
      failure !== null &&
      (
        /SESSION_|ACTIVE_PROJECT_CHANGED|CLI_TIMEOUT|FORBIDDEN_RUNTIME_CALL/
          .test(failure.code) ||

        failure.stage ===
          "ALLOCATE_DISPOSABLE_COPY"
      )
    );

  const status = fatal
    ? "INTEGRITY_FAILURE"

    : failure
      ? "PROBE_FAILED"

      : decision?.negativeConfirmed
        ? "NEGATIVE_CONFIRMED"

        : !decision?.allowed
          ? "NOT_OPENED"

          : measurement
              ?.measurementsCompleteForProbeScope
            ? "OBSERVED"
            : "PARTIAL";

  return {
    schema:
      "vb-p04b-native-screen-v3",

    id,

    primary:
      PRIMARY_IDS.some((v) => v === id),

    status,
    fatal,

    source: before.source,

    sourceTreeSha256:
      before.tree.treeSha256,

    sourceTreeSha256After: afterSha256,

    originalChangedBytes:
      upstreamVerified &&
      protectedVerified
        ? 0
        : null,

    upstreamVerified,
    protectedVerified,

    protectedCheckpoints:
      protection?.checkpoints ?? [],

    sourceCheckpoints:
      workspace?.checkpoints ?? [],

    workspaceState:
      workspace?.state ?? null,

    scratch: scratchEvidence,

    editorVersion,
    runMode,

    catalogDigest: CATALOG_DIGEST,
    catalogSize: catalogIds.length,

    input,
    formats,
    decision,

    evidence,
    measurement,

    pcbApplicable: input
      ? input.profile.pcbs.length > 0
      : null,

    openAttempted,
    sessionsVerified: ledgerVerified,

    openedHeadlessSessions:
      lifecycle.filter(
        (x) => x.sessionId !== null
      ).length,

    confirmedClosedSessions:
      lifecycle.filter(
        (x) => x.closeConfirmed === true
      ).length,

    lifecycle,
    receipts,

    failure,
    invariantErrors,

    autoMutationAllowed: false,
    hardwareRelease: "HOLD",

    durationMs: Math.round(
      performance.now() - started
    ),
  };
}

async function main() {
  const selected = process.argv.slice(2);

  assert.equal(
    new Set(selected).size,
    selected.length,

    "DUPLICATE_PROBE_ID"
  );

  const cases = selected.length
    ? selected.map((id) => {
        const row = CANDIDATES.find(
          (v) => v[0] === id
        );

        assert(row, "UNKNOWN_PROBE_ID");

        return row;
      })
    : [...CANDIDATES];

  const before = verifyFrozenBoundary();

  const parent = checkedDirectory(
    join(CACHE, "screening"),
    true
  );

  const root = checkedDirectory(
    mkdtempSync(
      join(parent, "supplement-")
    )
  );

  const batchId = randomUUID();

  const batchName = basename(root);

  assert.match(
    batchName,
    /^supplement-[A-Za-z0-9]{6}$/,

    "INVALID_SCREENING_BATCH_NAME"
  );

  const setupAccounting = {
    blockedCalls: 0,
    editorCliCalls: 0,
    gitReads: 0,
  };

  const cohort = cohortManifest();

  const cohortBytes =
    JSON.stringify(cohort, null, 2) + "\n";

  writePrivate(
    join(root, "cohort-v1.json"),

    cohortBytes
  );

  const cohortSha256 = sha256(cohortBytes);

  assert.equal(
    cohortSha256,

    COHORT_SHA256,

    "P04B_COHORT_BYTES_CHANGED"
  );

  console.error(
    "[P0-4B-S] " + root
  );

  console.error(
    "[P0-4B-S] cohortSha256=" + cohortSha256
  );

  const offline = openLog(
    root,
    "screen-v2.ndjson"
  );

  const native = openLog(
    root,
    "native-screen-v3.ndjson"
  );

  const gate = new ProbeCommandGate();

  const binary = checkedRegular(
    process.env.LCEDA_PRO_BIN ??

    fileURLToPath(
      new URL(
        "../../../lceda-pro/lceda-pro.exe",
        import.meta.url
      )
    )
  );

  const rows: Array<{
    id: string;
    primary: boolean;
    status: string;

    readClass: string | null;

    pages: number;
    schematics: number;
    pcbs: number;

    declaredPages: number | null;
    activePages: number | null;
    omittedActivePages: number | null;

    tombstones: number | null;
    orphanBoards: number | null;

    protectedVerified: boolean;
    upstreamVerified: boolean;
    sessionsVerified: boolean;

    originalChangedBytes: number | null;

    modelCalls: number | null;

    sessions: number;
    closed: number;

    scratch: string | null;
  }> = [];

  let halted = false;

  let accounting:
    | {
        blockedCalls: number;
        editorCliCalls: number;
        gitReads: number;
      }
    | undefined;

  try {
    const fence = installProbeFence(
      binary,

      gate.authorize
    );

    try {
      const catalog =
        await loadProductCatalog();

      assert.equal(
        catalog.digest,

        CATALOG_DIGEST,

        "SCREENING_CATALOG_DIGEST_DRIFT"
      );

      assert.equal(
        catalog.devices.size,
        61,
        "SCREENING_CATALOG_SIZE_DRIFT"
      );

      const runtime: Runtime = {
        adapter:
          new ScopedLcedaAdapter(binary),

        gate,

        seen: new Set<string>(),

        catalogIds:
          [...catalog.devices.keys()].sort(),

        root,
      };

      Object.assign(
        setupAccounting,

        fence.snapshot()
      );

      assert.equal(
        setupAccounting.blockedCalls,
        0,

        "FORBIDDEN_SETUP_RUNTIME_CALL"
      );

      for (const row of cases) {
        const id = row[0];

        console.error(
          "[P0-4B-S] Begin " + id
        );

        try {
          const start = fence.snapshot();

          const value = await runCase(
            row,

            runtime,

            (record) => offline.write(record)
          );

          const end = fence.snapshot();

          const blockedCalls =
            end.blockedCalls - start.blockedCalls;

          const report = {
            ...value,

            batchId,

            cohortSha256,

            modelGuard: {
              scope:
                "NODE_PROCESS_CLI_AND_NETWORK_GUARD",

              blockedCalls,

              editorCliCalls:
                end.editorCliCalls -
                start.editorCliCalls,

              gitReads:
                end.gitReads -
                start.gitReads,
            },

            modelCalls:
              blockedCalls === 0
                ? 0
                : null,
          };

          native.write(report);

          const summaryRow = {
            id,

            primary: value.primary,

            status: value.status,

            readClass:
              value.decision?.readClass ?? null,

            pages:
              value.evidence.schematicPages.length,

            declaredPages:
              value.input?.profile.sheets.length ??
              null,

            activePages:
              value.input?.live?.activePageCount ??
              null,

            omittedActivePages:
              value.measurement
                ?.omittedActivePageCount ??
              null,

            tombstones:
              value.input?.live?.tombstoneCount ??
              null,

            orphanBoards:
              value.input?.live?.boards
                .orphanBoardUuids.length ??
              null,

            protectedVerified:
              value.protectedVerified,

            upstreamVerified:
              value.upstreamVerified,

            sessionsVerified:
              value.sessionsVerified,

            originalChangedBytes:
              value.originalChangedBytes,

            modelCalls:
              report.modelCalls,

            schematics:
              value.evidence.schematicChecks.length,

            pcbs:
              value.evidence.pcbs.length,

            sessions:
              value.openedHeadlessSessions,

            closed:
              value.confirmedClosedSessions,

            scratch:
              value.scratch?.disposition ?? null,
          };

          rows.push(summaryRow);

          console.log(
            JSON.stringify(summaryRow)
          );

          if (
            value.fatal ||
            blockedCalls !== 0
          ) {
            halted = true;
            process.exitCode = 1;
            break;
          }

          if (
            value.status !== "OBSERVED" &&
            value.status !== "NEGATIVE_CONFIRMED"
          ) {
            process.exitCode = 1;
          }
        } catch (error) {
          native.write({
            schema:
              "vb-p04b-native-screen-v3",

            id,
            batchId,

            status: "RUNNER_FAILED",
            fatal: true,

            originalChangedBytes: null,

            error: safeDiagnostic(error),

            hardwareRelease: "HOLD",
          });

          halted = true;
          process.exitCode = 1;
          break;
        }
      }

      accounting = fence.snapshot();
    } finally {
      fence.restore();
    }
  } finally {
    try {
      offline.close();
    } finally {
      native.close();
    }

    const after = verifyFrozenBoundary();

    assert.deepEqual(
      after,
      before,
      "SUPPLEMENT_FROZEN_DRIFT"
    );

    writePrivate(
      join(root, "frozen-boundary.json"),

      JSON.stringify(after, null, 2) + "\n"
    );
  }

  assert(accounting, "FENCE_ACCOUNTING_MISSING");

  const primaryRows = rows.filter(
    (r) => r.primary
  );

  const auxiliaryRows = rows.filter(
    (r) => r.id === "N03"
  );

  const negativeRows = rows.filter(
    (r) => r.id === "E02" || r.id === "D01"
  );

  type SummaryRow = typeof rows[number];

  function sumMeasured(
    select: (row: SummaryRow) => number | null
  ): number | null {
    let total = 0;

    for (const row of primaryRows) {
      const value = select(row);

      if (
        value === null ||
        !Number.isSafeInteger(value) ||
        value < 0
      ) return null;

      total += value;

      assert(
        Number.isSafeInteger(total),

        "SCREENING_TOTAL_OVERFLOW"
      );
    }

    return total;
  }

  const primaryScope = {
    projects: primaryRows.length,

    observed: primaryRows.filter(
      (r) => r.status === "OBSERVED"
    ).length,

    declaredPages:
      sumMeasured((r) => r.declaredPages),

    activePages:
      sumMeasured((r) => r.activePages),

    sampledPages:
      sumMeasured((r) => r.pages),

    omittedActivePages:
      sumMeasured((r) => r.omittedActivePages),

    tombstones:
      sumMeasured((r) => r.tombstones),

    orphanBoards:
      sumMeasured((r) => r.orphanBoards),

    schematics:
      sumMeasured((r) => r.schematics),

    pcbs:
      sumMeasured((r) => r.pcbs),
  };

  const opened = rows.reduce(
    (n, r) => n + r.sessions,
    0
  );

  const closed = rows.reduce(
    (n, r) => n + r.closed,
    0
  );

  const complete =
    !halted &&

    rows.length === cases.length &&

    rows.every(
      (row, i) => row.id === cases[i]?.[0]
    );

  const fullCohort =
    cases.length === CANDIDATES.length &&

    cases.every(
      (row, i) =>
        row[0] === CANDIDATES[i]?.[0]
    );

  const expectedPopulationSatisfied =
    rows.every((r) => {
      const control =
        r.id === "E02" ||
        r.id === "D01";

      if (control) {
        return (
          r.status === "NEGATIVE_CONFIRMED" &&
          r.sessions === 0 &&
          r.closed === 0 &&
          r.pages === 0 &&
          r.schematics === 0 &&
          r.pcbs === 0 &&
          r.scratch === null
        );
      }

      return (
        r.status === "OBSERVED" &&
        r.sessions === 1 &&
        r.closed === 1 &&

        r.declaredPages !== null &&
        r.activePages !== null &&
        r.omittedActivePages !== null &&
        r.tombstones !== null &&

        r.declaredPages ===
          r.activePages + r.tombstones &&

        r.activePages ===
          r.pages + r.omittedActivePages &&

        (
          r.scratch === "IDENTICAL" ||

          r.scratch ===
            "MANIFEST_WHITESPACE_ONLY" ||

          r.scratch ===
            "ECFG_DOCHEAD_TICKET_BACKFILL"
        )
      );
    });

  const everySourceProtected =
    rows.length > 0 &&

    rows.every(
      (r) =>
        r.originalChangedBytes === 0 &&
        r.protectedVerified === true &&
        r.upstreamVerified === true &&
        r.sessionsVerified === true &&
        r.modelCalls === 0
    );

  const allMeasurementsCollected =
    complete &&
    expectedPopulationSatisfied &&
    everySourceProtected;

  const primaryScopeSatisfied =
    primaryScope.projects === 12 &&
    primaryScope.observed === 12 &&

    primaryScope.declaredPages === 100 &&
    primaryScope.activePages === 99 &&
    primaryScope.tombstones === 1 &&

    primaryScope.sampledPages === 36 &&
    primaryScope.omittedActivePages === 63 &&

    primaryScope.orphanBoards === 1 &&

    primaryScope.schematics === 14 &&
    primaryScope.pcbs === 15;

  const auxiliarySatisfied =
    auxiliaryRows.length === 1 &&
    auxiliaryRows[0]!.status === "OBSERVED";

  const negativeSatisfied =
    negativeRows.length === 2 &&

    negativeRows.every(
      (r) =>
        r.status === "NEGATIVE_CONFIRMED" &&
        r.sessions === 0 &&
        r.closed === 0
    );

  const screeningGatePassed =
    fullCohort &&
    complete &&
    allMeasurementsCollected &&
    primaryScopeSatisfied &&
    auxiliarySatisfied &&
    negativeSatisfied &&

    opened === 13 &&
    closed === 13 &&

    accounting.blockedCalls === 0;

  function closedLogPin(
    name:
      | "screen-v2.ndjson"
      | "native-screen-v3.ndjson"
  ) {
    const bytes = readFileSync(
      checkedRegular(
        join(root, name)
      )
    );

    return {
      bytes: bytes.length,

      sha256: sha256(bytes),
    };
  }

  const capture = {
    schema: "vb-p04b-capture-v1",

    batchId,
    batchName,

    unfiltered: selected.length === 0,

    setup: setupAccounting,

    logs: {
      "screen-v2.ndjson":
        closedLogPin("screen-v2.ndjson"),

      "native-screen-v3.ndjson":
        closedLogPin("native-screen-v3.ndjson"),
    },
  };

  const summary = {
    schema:
      "vb-p04b-native-supplement-summary-v2",

    cohortSha256,

    capture,

    requestedIds:
      cases.map((r) => r[0]),

    rows,

    fullCohort,
    complete,
    halted,

    allMeasurementsCollected,
    expectedPopulationSatisfied,

    everySourceProtected,

    primaryScope,
    primaryScopeSatisfied,

    auxiliarySatisfied,
    negativeSatisfied,

    openedHeadlessSessions: opened,
    confirmedClosedSessions: closed,

    accounting,

    modelCalls:
      accounting.blockedCalls === 0
        ? 0
        : null,

    screeningGatePassed,

    originalQuotaSatisfied: false,
    formalAcceptanceExecuted: false,

    hardwareRelease: "HOLD",
  };

  writePrivate(
    join(root, "summary.json"),

    JSON.stringify(summary, null, 2) + "\n"
  );

  console.error(
    JSON.stringify(summary)
  );

  assert.equal(
    accounting.blockedCalls,
    0,
    "FORBIDDEN_RUNTIME_CALL"
  );

  assert.equal(
    opened,
    closed,
    "SUPPLEMENT_SESSION_MISMATCH"
  );

  assert(
    complete &&
      allMeasurementsCollected,

    "SUPPLEMENT_REQUESTED_CASES_INCOMPLETE"
  );

  if (cases.length === CANDIDATES.length) {
    assert(
      fullCohort,
      "FULL_COHORT_ORDER_CHANGED"
    );

    assert(
      screeningGatePassed,
      "SUPPLEMENT_FULL_COHORT_INCOMPLETE"
    );
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(
      JSON.stringify({
        schema:
          "vb-p04b-native-supplement-failure-v1",

        ...safeDiagnostic(error),
      })
    );

    process.exitCode = 1;
  }
}

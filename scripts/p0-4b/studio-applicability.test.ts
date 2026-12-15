import assert from "node:assert/strict";

import {
  test,

  type TestContext,
} from "node:test";

import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import {
  basename,
  dirname,
  join,
} from "node:path";

import {
  tmpdir,
} from "node:os";

import {
  setTimeout as sleep,
} from "node:timers/promises";

import {
  runInNewContext,
} from "node:vm";

import {
  ProjectRegistry,

  type RegisteredProject,
} from "../../apps/studio/src/projects.ts";

import {
  StudioJobs,

  type StudioJob,
  type StudioService,
} from "../../apps/studio/src/jobs.ts";

import {
  DIAGNOSTIC_SCOPE,

  diagnosticStudioView,

  pinLocalAudit,

  auditPinMatches,

  studioMeasurement,
} from "../../apps/studio/src/applicability.ts";

import {
  renderReport,

  staticAsset,
} from "../../apps/studio/src/assets.ts";

import {
  engineeringResult,
  engineeringService,

  type EngineeringResult,
  type EngineeringCommand,
  type ProjectOptions,
} from "../../apps/engineering-service/src/index.ts";

import {
  checkedDirectory,

  samePath,

  scanTree,
  sha256,

  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

type Data = Record<string, unknown>;

const DIGEST = "a".repeat(64);

function sandbox(t: TestContext) {
  const parent =
    checkedDirectory(tmpdir());

  const root = checkedDirectory(
    mkdtempSync(
      join(parent, "vb-studio-applicability-")
    )
  );

  const initial = lstatSync(
    root,

    { bigint: true }
  );

  t.after(() => {
    const actual = checkedDirectory(root);

    const current = lstatSync(
      actual,

      { bigint: true }
    );

    assert(current.isDirectory());

    assert(!current.isSymbolicLink());

    assert.equal(current.dev, initial.dev);

    assert.equal(current.ino, initial.ino);

    assert(samePath(root, actual));

    assert(
      samePath(
        dirname(actual),

        parent
      )
    );

    assert(
      basename(actual).startsWith(
        "vb-studio-applicability-"
      )
    );

    rmSync(actual, {
      recursive: true,

      force: true,

      maxRetries: 3,

      retryDelay: 100,
    });
  });

  const source = join(
    root,

    "source"
  );

  mkdirSync(source);

  const manifestPath = join(
    source,

    "demo.eprj3"
  );

  writeFileSync(
    manifestPath,

    JSON.stringify({
      name: "offline-project",

      format: "folder",

      profile: {
        boards: {
          b: { uuid: "b" },
        },

        schematics: {
          s: {
            uuid: "s",

            board: "b",
          },
        },

        sheets: {
          p: {
            uuid: "p",

            schematic_uuid: "s",
          },
        },

        pcbs: {
          x: {
            uuid: "x",

            board: "b",
          },
        },
      },
    })
  );

  const registry = new ProjectRegistry(
    join(root, "studio")
  );

  const project = registry.register(
    manifestPath
  );

  return {
    root,
    source,

    manifestPath,

    registry,

    project,
  };
}

function metric(
  value: number | null,

  reason = "PCB_DOCUMENT_MISSING"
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

function diagnostic(
  project: RegisteredProject,

  command: EngineeringCommand = "audit"
): EngineeringResult {
  const mutation =
    command === "repair" ||
    command === "migrate";

  return engineeringResult(
    command,

    mutation
      ? "UNSUPPORTED_DOMAIN"

      : "BLOCKED",

    {
      evidenceScope: DIAGNOSTIC_SCOPE,

      readClass: "DANGLING_DIAGNOSTIC",

      originalTreeSha256:
        project.treeSha256,

      originalChangedBytes: 0,

      semanticSha256: null,

      diagnosticSha256: DIGEST,

      structuralDiagnostic: null,

      denialStage:
        mutation ? "SUPPORT_DOMAIN" : null,

      support: {
        action:
          command === "migrate"
            ? "migrate"
            : "repair",

        level: "L1",

        copperLayers: 4,

        autoMutationAllowed: false,

        blockedReasons: [
          "DANGLING_REFERENCES_READ_ONLY",

          "SINGLE_PAIRED_DOCUMENT_REQUIRED",
        ],

        coveredChecks: [
          "NATIVE_SCH_DRC",

          "NATIVE_PCB_DRC",
        ],

        uncoveredAreas: [
          "NO_FULL_PIN_PAD_BINDING",
        ],
      },

      native: {
        schDrc: metric(156),

        pcbDrc: metric(53),

        ratlines: metric(0),

        complete: true,

        passed: false,

        schWarningsIncluded: true,

        strictPcbPassed: false,
      },

      perDocument: {
        sch: [{
          uuid: "s",

          schematicUuid: "s",

          scope: "SCHEMATIC",

          drc: metric(156),

          sampled: ["p01", "p18", "p35"],

          omitted: Array.from(
            { length: 32 },

            (_, i) => "omitted-" + i
          ),

          tombstonePageUuids: [
            "deleted-page",
          ],
        }],

        pcb: [{
          uuid: "x",

          boardUuid: "b",

          drc: metric(53),

          ratlines: metric(0),
        }],
      },

      liveProfile: {
        tombstoneCount: 1,

        boards: {
          orphanBoardUuids: [],
        },
      },

      observed: {
        boardCount: 1,

        declaredBoardCount: 1,

        declaredPages: 36,

        sheetCount: 35,

        sampledPages: 3,

        omittedActivePages: 32,

        schematicCount: 1,

        pcbCount: 1,

        componentCount: 1066,

        sampledSchComponentCount: 82,

        traceCount: 37303,

        viaCount: 4542,

        layers: 4,

        schematicChecks: [{
          schematicUuid: "s",

          activePageUuid: "p35",

          mode: "DETERMINISTIC_SAMPLE",

          declaredPages: 36,

          activePages: 35,

          fatalError: 0,

          errorCount: 5,

          warn: 151,

          unknown: 0,

          drcCount: 156,

          fullPageInventoryMeasured: false,
        }],

        pcbDocuments: [{
          uuid: "x",

          boardUuid: "b",

          detached: false,

          copperLayers: 4,

          componentCount: 1066,

          components: {
            catalogSkuMatchCount: 16,
          },

          traceCount: 37303,

          viaCount: 4542,

          unsupportedCopper: {
            Pour: 94,
            Arc: 8,
            Fill: 119,
            Region: 54,
            Polyline: 9,
          },

          stackup: {
            valid: true,

            copperLayers: 4,

            orderBasis:
              "NATIVE_ARRAY_DIELECTRIC_COPPER_TIE",

            conductorZMil: {
              "1": 1.083,

              "15": 21.359,

              "16": 49.635,

              "2": 69.911,
            },

            tiedZIndices: [1004],

            fabricationStackupCertified: false,
          },

          strict: false,

          singleObservationOnly: true,
        }],
      },

      measurement: {
        measurementsCompleteForProbeScope: true,

        declaredPageCount: 36,

        activePageCount: 35,

        sampledPageCount: 3,

        omittedActivePageCount: 32,

        sampledProject: true,

        missingEvidence: [],
      },

      scratch: {
        disposition: "IDENTICAL",

        beforeSha256:
          project.treeSha256,

        afterSha256:
          project.treeSha256,

        retainedForInspection: true,

        renamed: false,

        publicationAttempted: false,
      },

      plan: null,

      selection: null,

      migration: null,

      limitations: [
        "NO_WHOLE_BOARD_PASS_CLAIM",
      ],

      findings: [],

      executedRules: [],

      autoMutationAllowed: false,

      authorizedToWrite: false,

      writeAuthorized: false,

      transactionStarted: false,

      publicationCount: 0,

      applied: false,

      dryRun: mutation,

      applyRequested: false,

      openedHeadlessSessions: 1,

      confirmedClosedSessions: 1,

      modelRequested: "off",

      modelParticipation: "NONE",

      modelCalls: 0,

      externalModelCalls: 0,

      hardwareRelease: "HOLD",
    }
  );
}

function schOnly(
  project: RegisteredProject
): EngineeringResult {
  const value = diagnostic(project);

  value.readClass = "SCHEMA_ONLY";

  value.native = {
    schDrc: metric(9),

    pcbDrc: metric(null),

    ratlines: metric(null),

    schWarningsIncluded: true,

    strictPcbPassed: false,

    complete: false,

    passed: false,
  };

  value.perDocument = {
    sch: [{
      uuid: "s",

      schematicUuid: "s",

      scope: "SCHEMATIC",

      drc: metric(9),

      sampled: ["p"],

      omitted: [],

      tombstonePageUuids: [],
    }],

    pcb: [],
  };

  value.observed = {
    boardCount: 1,

    declaredBoardCount: 2,

    declaredPages: 1,

    sheetCount: 1,

    sampledPages: 1,

    omittedActivePages: 0,

    schematicCount: 1,

    pcbCount: 0,

    schematicChecks: [{
      schematicUuid: "s",

      declaredPages: 1,

      activePages: 1,

      drcCount: 9,

      fatalError: 7,

      errorCount: 0,

      warn: 2,

      unknown: 0,
    }],

    pcbDocuments: [],
  };

  value.liveProfile = {
    tombstoneCount: 0,

    boards: {
      orphanBoardUuids: ["empty-board"],
    },
  };

  value.measurement = {
    measurementsCompleteForProbeScope: true,

    declaredPageCount: 1,

    activePageCount: 1,

    sampledPageCount: 1,

    omittedActivePageCount: 0,

    sampledProject: false,

    missingEvidence: [],
  };

  return value;
}

function jobsFor(
  t: TestContext,

  registry: ProjectRegistry,

  service: StudioService
) {
  const jobs = new StudioJobs({
    registry,

    service,
  });

  t.after(async () => {
    await jobs.close();
  });

  return jobs;
}

async function settled(
  jobs: StudioJobs,

  initial: StudioJob
): Promise<StudioJob> {
  for (let i = 0; i < 500; i++) {
    if (!jobs.busy) {
      const job = jobs.get(
        initial.jobId
      );

      assert.notEqual(
        job.state,

        "RUNNING"
      );

      return job;
    }

    await sleep(10);
  }

  assert.fail(
    "STUDIO_OFFLINE_JOB_TIMEOUT"
  );
}

function fullAudit(
  source: RegisteredProject,

  options: ProjectOptions
): EngineeringResult {
  assert(options.out);

  const root = checkedDirectory(
    join(options.out, "run-full"),

    true
  );

  const reportFile = join(
    root,

    "engineering-report.json"
  );

  const value = engineeringResult(
    "audit",

    "BLOCKED",

    {
      originalTreeSha256:
        source.treeSha256,

      semanticSha256:
        "b".repeat(64),

      catalogDigest:
        "c".repeat(64),

      originalChangedBytes: 0,

      applied: false,

      workspaceRoot: root,

      reportFile,

      modelRequested: "off",

      modelParticipation: "NONE",

      transactionStarted: false,

      hardwareRelease: "HOLD",

      findings: [],

      binding: {
        connectivityVerified: true,

        geometryVerified: true,
      },

      lifecycle: [{
        callbackSucceeded: true,

        closeConfirmed: true,
      }],

      sourceCheckpoints: [{
        identical: true,
      }],
    }
  );

  writePrivate(
    reportFile,

    JSON.stringify(value, null, 2) + "\n"
  );

  writePrivate(
    join(root, "observed-contract.json"),

    JSON.stringify({
      components: [],

      powerRails: [],

      interfaces: [],

      boardConstraints: {
        layers: 2,
      },
    })
  );

  return value;
}

test("BB01 未测量不得转换成零", () => {
  for (const value of [
    null,

    undefined,

    {},

    {
      state: "MEASURED",

      value: null,
    },

    {
      state: "FAILED",

      value: 0,
    },

    {
      state: "UNMEASURED",

      value: 0,
    },

    {
      state: "MEASURED",

      value: false,
    },

    {
      state: "MEASURED",

      value: "0",
    },
  ]) {
    assert.equal(
      studioMeasurement(value).value,

      null
    );
  }

  assert.deepEqual(
    studioMeasurement(metric(0)),

    metric(0)
  );
});

test("BB02 结构缺流走真实服务，零会话", async (t) => {
  const s = sandbox(t);

  const before = scanTree(s.source);

  const jobs = jobsFor(
    t,

    s.registry,

    engineeringService
  );

  const job = await settled(
    jobs,

    jobs.submit({
      command: "audit",

      mode: "off",

      projectId: s.project.projectId,
    })
  );

  assert.equal(job.state, "COMPLETED");

  assert.equal(
    job.result?.status,

    "UNSUPPORTED_DOMAIN"
  );

  assert.equal(
    job.result?.readClass,

    "MISSING_STREAMS"
  );

  assert.equal(
    (job.result?.support as Data).level,

    "L0"
  );

  assert.equal(
    job.result?.openedHeadlessSessions,

    0
  );

  assert.equal(
    job.result?.externalReviewEligible,

    false
  );

  assert.equal(job.confirmation, null);

  assert.deepEqual(
    scanTree(s.source),

    before
  );
});

test("BB03 真实损坏 V3 记录保留行号与摘要", async (t) => {
  const s = sandbox(t);

  const bad =
    '{"type":"ATTR"}||{"a":1}|' +
    '{"type":"ATTR"}||{"b":2}|';

  writeFileSync(
    join(s.source, "sheet.esch2"),

    '{"type":"DOCHEAD"}||' +
      '{"docType":"SCH_PAGE","uuid":"p"}|\n' +
      bad +
      "\n"
  );

  writeFileSync(
    join(s.source, "board.epcb2"),

    '{"type":"DOCHEAD"}||' +
      '{"docType":"PCB","uuid":"x"}|\n'
  );

  const jobs = jobsFor(
    t,

    s.registry,

    engineeringService
  );

  const job = await settled(
    jobs,

    jobs.submit({
      command: "repair",

      projectId: s.project.projectId,
    })
  );

  assert.equal(job.state, "COMPLETED");

  assert.equal(
    job.result?.readClass,

    "MALFORMED_STREAM"
  );

  const evidence =
    job.result?.structuralDiagnostic as Data;

  assert.equal(evidence.line, 2);

  assert.equal(
    evidence.lineSha256,

    sha256(bad)
  );

  assert.equal(
    evidence.relativePath,

    "sheet.esch2"
  );

  assert.equal(
    job.result?.denialStage,

    "SUPPORT_DOMAIN"
  );

  assert.equal(job.confirmation, null);
});

test("BB04 保留抽样、墓碑和逐 PCB 物理数据", (t) => {
  const s = sandbox(t);

  const view = diagnosticStudioView(
    diagnostic(s.project)
  );

  const measurement =
    view.measurement as Data;

  assert.equal(
    measurement.declaredPageCount,

    36
  );

  assert.equal(
    measurement.activePageCount,

    35
  );

  assert.equal(
    measurement.sampledPageCount,

    3
  );

  assert.equal(
    measurement.omittedActivePageCount,

    32
  );

  const observed = view.observed as Data;

  const pcb = (
    observed.pcbDocuments as Data[]
  )[0]!;

  assert.equal(pcb.traceCount, 37303);

  assert.equal(pcb.viaCount, 4542);

  assert.equal(pcb.componentCount, 1066);

  const stack = pcb.stackup as Data;

  assert.deepEqual(
    stack.tiedZIndices,

    [1004]
  );

  assert.equal(
    stack.fabricationStackupCertified,

    false
  );

  assert.equal(
    (stack.conductorZMil as Data)["16"],

    49.635
  );
});

test("BB05 SCH-only 保留 null 与孤立板", (t) => {
  const s = sandbox(t);

  const view = diagnosticStudioView(
    schOnly(s.project)
  );

  const native = view.native as Data;

  assert.deepEqual(
    native.pcbDrc,

    metric(null)
  );

  assert.deepEqual(
    native.ratlines,

    metric(null)
  );

  assert.equal(native.complete, false);

  assert.deepEqual(
    (view.documentCoverage as Data)
      .orphanBoardUuids,

    ["empty-board"]
  );

  assert.equal(
    (view.observed as Data).traceCount,

    null
  );
});

test("BB06 诊断投影不泄漏原始工作区与会话", (t) => {
  const s = sandbox(t);

  const value = diagnostic(s.project);

  const sentinel =
    "PRIVATE_EVIDENCE_SENTINEL_3417";

  value.workspaceRoot = sentinel;

  value.reportFile = sentinel;

  value.lifecycle = [{
    sessionId: sentinel,
  }];

  value.sourceCheckpoints = [{
    absolutePath: sentinel,
  }];

  value.nativeObservation = {
    raw: sentinel,
  };

  const observed = value.observed as Data;

  const pcb = (
    observed.pcbDocuments as Data[]
  )[0]!;

  pcb.rawStackup = {
    private: sentinel,
  };

  pcb.unregisteredPrimitiveDump = sentinel;

  const scratch = value.scratch as Data;

  scratch.directoryName = sentinel;

  const serialized = JSON.stringify(
    diagnosticStudioView(value)
  );

  assert(!serialized.includes(sentinel));

  assert(!serialized.includes(s.source));

  assert(!serialized.includes("rawStackup"));

  assert(!serialized.includes("workspaceRoot"));
});

test("BB07 结构诊断只允许工程内相对路径", (t) => {
  const s = sandbox(t);

  for (const path of [
    "../outside",

    "C:\\outside\\secret",

    "/home/private",

    "sch/../outside",

    ".git/config",
  ]) {
    const value = diagnostic(s.project);

    value.structuralDiagnostic = {
      code: "SYNTAX_ERROR",

      relativePath: path,

      line: 12,
    };

    const view =
      diagnosticStudioView(value);

    assert.equal(
      (view.structuralDiagnostic as Data)
        .relativePath,

      null
    );
  }
});

test("BB08 诊断禁止建立 ECO 确认", async (t) => {
  const s = sandbox(t);

  const jobs = jobsFor(
    t,

    s.registry,

    {
      ...engineeringService,

      async repair() {
        return diagnostic(
          s.project,

          "repair"
        );
      },
    }
  );

  const job = await settled(
    jobs,

    jobs.submit({
      command: "repair",

      projectId: s.project.projectId,
    })
  );

  assert.equal(job.state, "COMPLETED");

  assert.equal(job.confirmation, null);

  assert.equal(
    job.result?.transactionStarted,

    false
  );

  assert.equal(
    job.result?.publicationCount,

    0
  );

  assert.throws(
    () => jobs.continueJob(
      job.jobId,

      "confirm",

      {}
    ),

    /STUDIO_CONFIRMATION_UNAVAILABLE/
  );
});

test("BB09 迁移仍要求合法包络，超域后无报价确认", async (t) => {
  const s = sandbox(t);

  let calls = 0;

  const jobs = jobsFor(
    t,

    s.registry,

    {
      ...engineeringService,

      async migrate(options) {
        calls++;

        assert.equal(
          options.envelope?.sourceTreeSha256,

          s.project.treeSha256
        );

        assert.equal(options.dryRun, true);

        return diagnostic(
          s.project,

          "migrate"
        );
      },
    }
  );

  assert.throws(
    () => jobs.submit({
      command: "migrate",

      projectId: s.project.projectId,
    }),

    /STUDIO_MISSING_FIELD/
  );

  assert.equal(calls, 0);

  const job = await settled(
    jobs,

    jobs.submit({
      command: "migrate",

      projectId: s.project.projectId,

      envelope: {
        schemaVersion:
          "electrical-envelope-v1",

        provenance: "user_confirmed",

        evidenceId:
          "offline-test-only",

        sourceTreeSha256:
          s.project.treeSha256,

        vinMinMv: 4900,

        vinMaxMv: 5000,

        continuousMa: 75,

        peakMa: 180,

        ambientC: 25,

        outputRangeMv: [3135, 3465],

        loadAbsoluteMaximumMv: 3600,

        enableRequirement: {
          mode: "always_on",
        },
      },
    })
  );

  assert.equal(calls, 1);

  assert.equal(
    job.result?.status,

    "UNSUPPORTED_DOMAIN"
  );

  assert.equal(
    job.result?.denialStage,

    "SUPPORT_DOMAIN"
  );

  assert.equal(job.result?.migration, null);

  assert.equal(job.confirmation, null);

  assert.throws(
    () => jobs.continueJob(
      job.jobId,

      "reprice",

      {}
    ),

    /STUDIO_CONFIRMATION_UNAVAILABLE/
  );
});

test("BB10 同一诊断来源禁止单审和双审", async (t) => {
  const s = sandbox(t);

  let calls = 0;

  const jobs = jobsFor(
    t,

    s.registry,

    {
      ...engineeringService,

      async audit(options) {
        calls++;

        assert.equal(
          options.external,

          undefined
        );

        return diagnostic(s.project);
      },
    }
  );

  const audit = await settled(
    jobs,

    jobs.submit({
      command: "audit",

      mode: "off",

      projectId: s.project.projectId,
    })
  );

  for (const mode of [
    "single",
    "dual",
  ]) {
    assert.throws(
      () => jobs.submit({
        command: "audit",

        projectId: s.project.projectId,

        mode,

        reportJobId: audit.jobId,
      }),

      /STUDIO_LOCAL_AUDIT_REQUIRED/
    );
  }

  assert.equal(calls, 1);

  assert.equal(jobs.busy, false);
});

test("BB11 完整物理绑定的 BLOCKED 体检可登记审查来源", (t) => {
  const s = sandbox(t);

  const out = s.registry.allocateOutput(
    s.project
  );

  const value = fullAudit(
    s.project,

    {
      project: s.project.manifestPath,

      out,
    }
  );

  const pin = pinLocalAudit(
    value,

    s.project,

    out
  );

  assert(pin);

  assert.equal(
    auditPinMatches(
      pin,

      s.project.treeSha256
    ),

    true
  );

  assert.equal(
    auditPinMatches(
      pin,

      "d".repeat(64)
    ),

    false
  );

  writeFileSync(
    pin.contractFile,

    "{}"
  );

  assert.equal(
    auditPinMatches(
      pin,

      s.project.treeSha256
    ),

    false
  );
});

test("BB12 新诊断结果撤销旧报告和待确认外审", async (t) => {
  const s = sandbox(t);

  let localCalls = 0;

  let previewCalls = 0;

  const jobs = jobsFor(
    t,

    s.registry,

    {
      ...engineeringService,

      async audit(options) {
        if (options.external) {
          previewCalls++;

          assert.equal(
            options.external.previewOnly,

            true
          );

          return engineeringResult(
            "audit",

            "NEEDS_CLARIFICATION",

            {
              externalPreview: {
                approvalSha256:
                  "c".repeat(64),
              },

              modelParticipation: "NONE",

              applied: false,

              hardwareRelease: "HOLD",
            }
          );
        }

        localCalls++;

        return localCalls === 1
          ? fullAudit(
              s.project,

              options
            )

          : diagnostic(s.project);
      },
    }
  );

  const initial = await settled(
    jobs,

    jobs.submit({
      command: "audit",

      projectId: s.project.projectId,
    })
  );

  assert.equal(
    initial.result?.externalReviewEligible,

    true
  );

  const preview = await settled(
    jobs,

    jobs.submit({
      command: "audit",

      mode: "single",

      projectId: s.project.projectId,

      reportJobId: initial.jobId,
    })
  );

  assert.equal(
    preview.confirmation,

    "EXTERNAL"
  );

  const latest = await settled(
    jobs,

    jobs.submit({
      command: "audit",

      projectId: s.project.projectId,
    })
  );

  assert.equal(
    latest.result?.externalReviewEligible,

    false
  );

  assert.equal(
    jobs.get(initial.jobId)
      .result?.externalReviewEligible,

    false
  );

  assert.equal(
    jobs.get(preview.jobId)
      .confirmation,

    null
  );

  assert.throws(
    () => jobs.submit({
      command: "audit",

      mode: "dual",

      projectId: s.project.projectId,

      reportJobId: initial.jobId,
    }),

    /STUDIO_LOCAL_AUDIT_REQUIRED/
  );

  assert.throws(
    () => jobs.continueJob(
      preview.jobId,

      "confirm",

      {
        approvalSha256:
          "c".repeat(64),
      }
    ),

    /STUDIO_CONFIRMATION_UNAVAILABLE/
  );

  assert.equal(localCalls, 2);

  assert.equal(previewCalls, 1);
});

test("BB13 诊断与写入资格矛盾时拒绝", (t) => {
  const s = sandbox(t);

  for (const override of [
    { applied: true },

    { autoMutationAllowed: true },

    { authorizedToWrite: true },

    { writeAuthorized: true },

    { transactionStarted: true },

    { publicationCount: 1 },

    { plan: { operations: [] } },

    { externalPreview: {} },

    { hardwareRelease: "PASS" },
  ]) {
    const value = diagnostic(s.project);

    Object.assign(value, override);

    assert.throws(
      () => diagnosticStudioView(value),

      /DIAGNOSTIC_CONTRADICTION/
    );
  }
});

test("BB14 会话不闭合与外部调用不允许虚报", (t) => {
  const s = sandbox(t);

  const first = diagnostic(s.project);

  first.confirmedClosedSessions = 0;

  assert.throws(
    () => diagnosticStudioView(first),

    /DIAGNOSTIC_SESSION_MISMATCH/
  );

  const second = diagnostic(s.project);

  second.externalModelCalls = 1;

  assert.throws(
    () => diagnosticStudioView(second),

    /DIAGNOSTIC_INTEGRITY_FAILURE/
  );
});

test("BB15 ECFG 回填证据和诊断报告保留", async (t) => {
  const s = sandbox(t);

  const value = diagnostic(s.project);

  value.scratch = {
    disposition:
      "ECFG_DOCHEAD_TICKET_BACKFILL",

    beforeSha256:
      s.project.treeSha256,

    afterSha256:
      "b".repeat(64),

    directoryName: "PRIVATE-SCRATCH-NAME",

    ecfgBackfill: {
      path:
        "sch/Schematic2/Schematic2.ecfg",

      schematicUuid: "s",

      ticket: 11166,

      beforeBytes: 298,

      afterBytes: 313,

      insertedBytes: 15,

      remainingBytesIdentical: true,
    },
  };

  const jobs = jobsFor(
    t,

    s.registry,

    {
      ...engineeringService,

      async audit() {
        return value;
      },
    }
  );

  const job = await settled(
    jobs,

    jobs.submit({
      command: "audit",

      projectId: s.project.projectId,
    })
  );

  const html = renderReport(job);

  assert(
    html.includes(
      "ECFG_DOCHEAD_TICKET_BACKFILL"
    )
  );

  assert(html.includes("11166"));

  assert(
    !html.includes(
      "PRIVATE-SCRATCH-NAME"
    )
  );

  assert(
    !html.includes(
      "approvalSha256"
    )
  );
});

test("BB16 真实结构负对照的所有非外审命令均禁止修改", async (t) => {
  const s = sandbox(t);

  const jobs = jobsFor(
    t,

    s.registry,

    engineeringService
  );

  for (const command of [
    "audit",

    "verify",

    "repair",
  ]) {
    const job = await settled(
      jobs,

      jobs.submit({
        command,

        projectId: s.project.projectId,
      })
    );

    assert.equal(
      job.result?.readClass,

      "MISSING_STREAMS"
    );

    assert.equal(
      job.result?.transactionStarted,

      false
    );

    assert.equal(
      job.result?.publicationCount,

      0
    );

    assert.equal(job.confirmation, null);

    assert.equal(
      job.result?.hardwareRelease,

      "HOLD"
    );
  }
});

/**
 * 最小 DOM 测试替身。
 *
 * 只在离线测试进程中加载真实 app.js 的函数定义。
 * 不修改交付的浏览器脚本，不执行网络请求。
 */
class OfflineNode {
  tagName: string;

  className = "";

  id = "";

  title = "";

  disabled = false;

  hidden = false;

  open = false;

  tabIndex = -1;

  type = "";

  dataset: Record<string, string> = {};

  children: OfflineNode[] = [];

  attributes: Record<string, string> = {};

  #text = "";

  constructor(tag: string) {
    this.tagName = tag;
  }

  get textContent(): string {
    return (
      this.#text +

      this.children.map(
        (v) => v.textContent
      ).join(" ")
    );
  }

  set textContent(value: string) {
    this.#text = String(value);

    this.children = [];
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get classList() {
    return {
      add: (...values: string[]) => {
        this.className = [
          ...new Set([
            ...this.className.split(" "),

            ...values,
          ]),
        ].filter(Boolean).join(" ");
      },

      toggle: (
        value: string,

        enabled: boolean
      ) => {
        const current = new Set(
          this.className.split(" ")
        );

        if (enabled) current.add(value);

        else current.delete(value);

        this.className =
          [...current].filter(Boolean).join(" ");
      },
    };
  }

  append(...nodes: OfflineNode[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(
    ...nodes: OfflineNode[]
  ): void {
    this.#text = "";

    this.children = [...nodes];
  }

  setAttribute(
    key: string,

    value: string
  ): void {
    this.attributes[key] = String(value);
  }

  hasAttribute(key: string): boolean {
    return Object.hasOwn(
      this.attributes,

      key
    );
  }

  addEventListener(): void {}

  querySelector(): null {
    return null;
  }

  find(id: string): OfflineNode | undefined {
    if (this.id === id) return this;

    for (const child of this.children) {
      const found = child.find(id);

      if (found) return found;
    }

    return undefined;
  }

  all(): OfflineNode[] {
    return [
      this,

      ...this.children.flatMap(
        (child) => child.all()
      ),
    ];
  }
}

interface OfflineStudio {
  renderInspection(job: StudioJob): void;

  renderOperations(
    job: StudioJob,

    prefix: string
  ): void;

  setProject(
    project: RegisteredProject,

    jobs: Data[]
  ): void;
}

function offlineUi() {
  const roots = new Map<string, OfflineNode>();

  function root(id: string): OfflineNode {
    let node = roots.get(id);

    if (!node) {
      node = new OfflineNode("div");

      node.id = id;

      roots.set(id, node);
    }

    return node;
  }

  for (const name of [
    "audit-single",

    "audit-dual",
  ]) {
    const item = root(name);

    item.setAttribute("data-run", "");

    item.setAttribute("data-project", "");
  }

  const script = staticAsset("/app.js");

  assert(script);

  const source = script.bytes.toString(
    "utf8"
  );

  const marker = "  initialize().catch(";

  const end = source.lastIndexOf(marker);

  assert(end > 0);

  const instrumented =
    source.slice(0, end) +

    `
  globalThis.studioTest = {
    renderInspection,

    renderOperations,

    setProject(p, jobs) {
      sessionValid = true;

      activeId = p.projectId;

      state = {
        projects: [p],
        jobs,
        models: {},
        busy: false,
        doctor: null
      };

      renderAuditSource();
    }
  };
})();
`;

  const context: {
    studioTest?: OfflineStudio;

    [key: string]: unknown;
  } = {
    Node: OfflineNode,

    URLSearchParams,

    location: {
      hash: "",
    },

    history: {
      replaceState() {},
    },

    document: {
      getElementById(id: string) {
        return root(id);
      },

      createElement(tag: string) {
        return new OfflineNode(tag);
      },

      querySelectorAll(selector: string) {
        if (selector === "[data-run]") {
          return [
            root("audit-single"),

            root("audit-dual"),
          ];
        }

        return [];
      },
    },
  };

  runInNewContext(
    instrumented,

    context,

    {
      timeout: 3000,
    }
  );

  assert(context.studioTest);

  return {
    api: context.studioTest,

    root,
  };
}

function displayedJob(
  project: RegisteredProject,

  input: EngineeringResult
): StudioJob {
  return {
    jobId:
      "00000000-0000-4000-8000-000000000001",

    projectId: project.projectId,

    command: input.command,

    state: "COMPLETED",

    startedAtIso:
      "2026-12-16T00:00:00.000Z",

    finishedAtIso:
      "2026-12-16T00:01:00.000Z",

    result:
      diagnosticStudioView(input),

    error: null,

    confirmation: null,

    confirmationExpiresAtIso: null,
  };
}

test("BB17 实际 app.js 展示大型工程抽样与原生证据", (t) => {
  const s = sandbox(t);

  const ui = offlineUi();

  ui.api.renderInspection(
    displayedJob(
      s.project,

      diagnostic(s.project)
    )
  );

  const area = ui.root("audit-result");

  assert(
    area.find("support-level")
      ?.textContent.includes("L1")
  );

  assert(
    area.find("audit-read-class")
      ?.textContent.includes(
        "DANGLING_DIAGNOSTIC"
      )
  );

  assert(
    area.find("audit-sampling-warning")
      ?.textContent.includes("32")
  );

  assert(
    area.find("audit-tombstone-pages")
      ?.textContent.includes("1")
  );

  assert(
    area.find("audit-physical-table")
      ?.textContent.includes("37303")
  );

  assert(
    area.find("audit-physical-table")
      ?.textContent.includes("4542")
  );

  assert(
    area.find("audit-copper-table")
      ?.textContent.includes("119")
  );

  assert(
    area.textContent.includes(
      "未获制造叠层认证"
    )
  );

  assert(
    !area.textContent.includes(
      "已执行范围内未返回 VEMRE 违规记录"
    )
  );
});

test("BB18 实际 app.js 的 SCH-only 未测量展示", (t) => {
  const s = sandbox(t);

  const ui = offlineUi();

  ui.api.renderInspection(
    displayedJob(
      s.project,

      schOnly(s.project)
    )
  );

  const area = ui.root("audit-result");

  const metrics = area
    .find("audit-native")!
    .all();

  for (const key of [
    "pcbDrc",

    "ratlines",
  ]) {
    const item = metrics.find(
      (node) =>
        node.dataset.measurement === key
    );

    assert(item);

    assert.equal(
      item.dataset.state,

      "UNMEASURED"
    );

    assert(
      item.textContent.includes("未测量")
    );

    assert(
      !item.textContent.includes("MEASURED 0")
    );
  }

  assert(
    area.find("audit-pcb-unmeasured")
      ?.textContent.includes(
        "PCB DRC 与飞线均为 UNMEASURED"
      )
  );

  assert(
    area.find("audit-orphan-board-warning")
  );
});

test("BB19 实际 app.js 拒绝修复与迁移确认面板", (t) => {
  const s = sandbox(t);

  const ui = offlineUi();

  for (const prefix of [
    "repair",

    "migrate",
  ] as const) {
    const job = displayedJob(
      s.project,

      diagnostic(
        s.project,

        prefix
      )
    );

    ui.api.renderOperations(
      job,

      prefix
    );

    const area = ui.root(
      prefix + "-result"
    );

    assert(
      area.find(
        prefix + "-denial-stage"
      )?.textContent.includes(
        "SUPPORT_DOMAIN"
      )
    );

    assert.equal(
      area.find(prefix + "-confirm"),

      undefined
    );

    assert.equal(
      area.find(prefix + "-reprice"),

      undefined
    );

    assert.equal(
      area.find(prefix + "-operations"),

      undefined
    );

    assert(
      !area.textContent.includes(
        "受控供应目录 · 整单报价"
      )
    );
  }
});

test("BB20 实际 app.js 外审按钮依赖服务端资格", (t) => {
  const s = sandbox(t);

  const ui = offlineUi();

  const initial = {
    jobId:
      "00000000-0000-4000-8000-000000000001",

    projectId: s.project.projectId,

    command: "audit",

    state: "COMPLETED",

    originalTreeSha256:
      s.project.treeSha256,

    modelRequested: "off",

    modelParticipation: "NONE",

    localAudit: true,

    externalReviewEligible: true,
  };

  ui.api.setProject(
    s.project,

    [initial]
  );

  assert.equal(
    ui.root("audit-single").disabled,

    false
  );

  assert.equal(
    ui.root("audit-dual").disabled,

    false
  );

  const next = {
    ...initial,

    jobId:
      "00000000-0000-4000-8000-000000000002",

    evidenceScope:
      DIAGNOSTIC_SCOPE,

    externalReviewEligible: false,
  };

  ui.api.setProject(
    s.project,

    [next, initial]
  );

  for (const id of [
    "audit-single",

    "audit-dual",
  ]) {
    assert.equal(
      ui.root(id).disabled,

      true
    );
  }

  assert.equal(
    ui.root("audit-source")
      .dataset.reviewState,

    "DIAGNOSTIC"
  );

  ui.api.setProject(
    {
      ...s.project,

      treeSha256:
        "d".repeat(64),
    },

    [initial]
  );

  assert.equal(
    ui.root("audit-dual").disabled,

    true
  );
});

test("BB21 报告与浏览器资源保留原有 DOM 契约", () => {
  const html = staticAsset("/");

  const js = staticAsset("/app.js");

  assert(html);
  assert(js);

  const page = html.bytes.toString("utf8");

  const script = js.bytes.toString("utf8");

  for (const id of [
    "audit-local",

    "verify-local",

    "audit-single",

    "audit-dual",

    "repair-preview",

    "migrate-preview",

    "migration-form",

    "load-confirmed",

    "report-frame",

    "demo-frame",
  ]) {
    assert(
      page.includes(`id="${id}"`),

      id
    );
  }

  assert(
    page.includes('sandbox=""')
  );

  assert(
    script.includes(
      "ISOLATED_DIAGNOSTIC_READ"
    )
  );

  assert(
    !script.includes("localAudits.get(")
  );

  assert(
    !script.includes("localAudits.set(")
  );

  assert(
    !script.includes("auditLookupVersion")
  );
});

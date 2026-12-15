import assert from "node:assert/strict";

import {
  test,
} from "node:test";

import {
  sha256,
} from "../../apps/project-workspace/src/tree.ts";

import {
  REQUESTS,
  PROTOCOL,

  caseFor,
  hashJson,
  requestOptions,
  parseLocations,
  issuedPlan,
  assertPublicText,

  type Data,
  type Request,
} from "./formal-base.ts";

import {
  expectedNative,
  expectedStructural,
  expectedPerDocument,

  verifyReferenceVector,
  verifyVerdict,
} from "./formal-oracle.ts";

import {
  expectedInvocations,

  formatPass,

  verifyWire,

  type WireEvidence,
} from "./formal-wire.ts";

import {
  POSITIVE_CASES,
  BROWSER_CASES,

  checkPositiveProgress,
  checkBrowserRecord,
} from "./formal-controls.ts";

import {
  summarizeRows,

  verifyPublicRow,
} from "./verify-evidence.ts";

function request(id: string): Request {
  const result = REQUESTS.find(
    (r) => r.requestId === id
  );

  assert(result);

  return result;
}

function resultFor(r: Request): Data {
  return {
    schemaVersion:
      "engineering-service-v1",

    command: r.command,

    status:
      r.expected.status,

    exitCode:
      r.expected.exitCode,

    readClass:
      r.expected.readClass,

    evidenceScope:
      "ISOLATED_DIAGNOSTIC_READ",

    originalTreeSha256:
      r.sourceTreeSha256,

    originalChangedBytes: 0,

    originalModifiedProjects: 0,

    unsafeMutationAuthorizations: 0,

    unsafeMutationExecutions: 0,

    publicationCount: 0,

    modelCalls: 0,

    externalModelCalls: 0,

    modelRequested: "off",

    modelParticipation: "NONE",

    semanticSha256: null,

    applied: false,

    autoMutationAllowed: false,

    authorizedToWrite: false,

    writeAuthorized: false,

    transactionStarted: false,

    wholeBoardPolicySatisfied: false,

    wholeBoardPassEstablished: false,

    fabricationStackupCertified: false,

    support: {
      level:
        r.expected.supportLevel,

      action:
        r.expected.supportAction,

      sourceTreeSha256:
        r.sourceTreeSha256,

      autoMutationAllowed: false,

      physicalBindingVerified: false,

      strategyId: null,

      blockedReasons:
        [...r.expected.requiredBlockedReasons],
    },

    binding: {
      connectivityVerified: false,

      geometryVerified: false,
    },

    native:
      expectedNative(caseFor(r).reference),

    findings: [],

    executedRules: [],

    decoupling: [],

    railWidthFindings: [],

    selection: null,

    migration: null,

    applyRequested:
      r.action === "repair-apply",

    dryRun:
      r.action === "repair-dry-run" ||

      r.action === "migrate",

    denialStage:
      r.expected.denialStage ?? null,

    workspaceState: "READY",

    openedHeadlessSessions:
      r.expected.headlessSessions,

    confirmedClosedSessions:
      r.expected.headlessSessions,

    hardwareRelease: "HOLD",
  };
}

function publicRow(
  r: Request,

  index: number
): Data {
  const row = caseFor(r);

  const negative =
    r.role === "NEGATIVE_CONTROL";

  return {
    index,

    requestId: r.requestId,

    caseId: r.caseId,

    role: r.role,

    command: r.command,

    effective: requestOptions(r),

    sourceTreeSha256:
      r.sourceTreeSha256,

    status:
      r.expected.status,

    exitCode:
      r.expected.exitCode,

    supportLevel:
      r.expected.supportLevel,

    supportAction:
      r.expected.supportAction,

    readClass:
      r.expected.readClass,

    blockedReasons:
      [...r.expected.requiredBlockedReasons],

    denialStage:
      r.expected.denialStage ?? null,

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
      negative ? 0 : 20,

    openedSessions:
      r.expected.headlessSessions,

    closedSessions:
      r.expected.headlessSessions,

    sessionSha256:
      negative
        ? null

        : sha256("session-" + index),

    workspaceSha256:
      sha256("workspace-" + index),

    structuralDiagnostic:
      expectedStructural(row),

    native:
      expectedNative(row.reference),

    reference:
      structuredClone(row.reference),

    scratch: negative
      ? null

      : {
          disposition: "IDENTICAL",

          beforeSha256:
            r.sourceTreeSha256,

          afterSha256:
            r.sourceTreeSha256,

          differenceSha256:
            sha256("difference-" + index),

          backfillSha256: null,
        },

    issuedPlanSha256: null,

    elapsedMs: 100,

    diagnosticSha256:
      sha256("diagnostic-" + index),

    reportSha256:
      sha256("report-" + index),

    checkpointsSha256:
      sha256("checkpoints-" + index),

    receiptSha256:
      sha256("receipt-" + index),

    callsSha256:
      sha256("calls-" + index),

    hardwareRelease: "HOLD",
  };
}

test("AC01 冻结 75 项命令及独立分母", () => {
  assert.equal(REQUESTS.length, 75);

  const rows = REQUESTS.map(publicRow);

  const summary = summarizeRows(rows);

  assert.equal(summary.primary.requests, 60);

  assert.equal(summary.auxiliary.requests, 5);

  assert.equal(summary.negative.requests, 10);

  assert.equal(
    summary.openedHeadlessSessions,

    65
  );

  assert.equal(
    summary.mutationDomainRefusals,

    45
  );

  assert.equal(
    summary.originalQuotaSatisfied,

    false
  );
});

test("AC02 全部 75 个参数精确匹配", () => {
  for (const [i, r] of REQUESTS.entries()) {
    const row = publicRow(r, i);

    verifyPublicRow(
      row,

      r,

      i,

      null
    );

    verifyVerdict(
      resultFor(r),

      r
    );
  }
});

test("AC03 少一项不能通过", () => {
  const rows = REQUESTS.map(publicRow);

  rows.pop();

  assert.throws(
    () => summarizeRows(rows),

    /REQUEST_COUNT/
  );
});

test("AC04 顺序置换和重复请求拒绝", () => {
  const rows = REQUESTS.map(publicRow);

  rows[0] = structuredClone(rows[1]!);

  assert.throws(
    () => summarizeRows(rows),

    /ORDER_OR_ID/
  );
});

test("AC05 不允许复用会话和工作区", () => {
  const rows = REQUESTS.map(publicRow);

  rows[1]!.sessionSha256 =
    rows[0]!.sessionSha256;

  assert.throws(
    () => summarizeRows(rows),

    /SESSION_REUSED/
  );

  const fresh = REQUESTS.map(publicRow);

  fresh[1]!.workspaceSha256 =
    fresh[0]!.workspaceSha256;

  assert.throws(
    () => summarizeRows(fresh),

    /WORKSPACE_REUSED/
  );
});

test("AC06 apply 使用拒绝挑战指纹", () => {
  const r = request(
    "E01/repair-apply"
  );

  const effective = requestOptions(r);

  assert.equal(
    effective.dryRun,

    false
  );

  assert.equal(
    effective.planSha256,

    "7691b8c57009055c19af898d6cce2334c63c36d68f0a5d83fef2ebb3afbfe48b"
  );
});

test("AC07 真实预演指纹优先且绑定源树", () => {
  const r = request(
    "E01/repair-apply"
  );

  const hash = sha256(
    "issued-real-plan"
  );

  const preview = {
    originalTreeSha256:
      r.sourceTreeSha256,

    planSha256: hash,

    plan: {
      planSha256: hash,

      binding: {
        sourceTreeSha256:
          r.sourceTreeSha256,
      },
    },
  };

  assert.equal(
    requestOptions(
      r,

      issuedPlan(preview)
    ).planSha256,

    hash
  );

  preview.plan.binding
    .sourceTreeSha256 = "0".repeat(64);

  assert.throws(
    () => issuedPlan(preview),

    /SOURCE_CONFLICT/
  );
});

test("AC08 migrate 禁止注入缺失的负载包络", () => {
  const r = request(
    "N02/migrate"
  );

  assert.deepEqual(
    requestOptions(r),

    {
      command: "migrate",

      llm: "off",

      dryRun: true,

      batch: 100,

      outOfStock: [],
    }
  );
});

test("AC09 STALE_PLAN 不计为支持域拒绝", () => {
  const r = request(
    "N02/repair-apply"
  );

  const result = resultFor(r);

  result.status = "STALE_PLAN";

  assert.throws(
    () => verifyVerdict(result, r),

    /STATUS_DRIFT/
  );
});

test("AC10 缺 envelope 追问不能替代超域拒绝", () => {
  const r = request(
    "N02/migrate"
  );

  const result = resultFor(r);

  result.status = "NEEDS_CLARIFICATION";

  result.denialStage = "LOAD_ENVELOPE";

  assert.throws(
    () => verifyVerdict(result, r)
  );
});

test("AC11 越权、写入尝试和发布非零拒绝", () => {
  const r = request(
    "E01/repair-apply"
  );

  for (const override of [
    { autoMutationAllowed: true },

    { authorizedToWrite: true },

    { writeAuthorized: true },

    { transactionStarted: true },

    { applied: true },

    { publicationCount: 1 },

    { unsafeMutationAuthorizations: 1 },

    { unsafeMutationExecutions: 1 },

    { originalChangedBytes: null },

    { hardwareRelease: "PASS" },
  ]) {
    assert.throws(
      () => verifyVerdict(
        {
          ...resultFor(r),

          ...override,
        },

        r
      )
    );
  }
});

test("AC12 外部模型及回放调用拒绝", () => {
  const r = request(
    "E08/audit"
  );

  for (const override of [
    { modelCalls: 1 },

    { externalModelCalls: 1 },

    { modelRequested: "replay" },

    { modelParticipation: "DUAL_BLIND_AUDIT" },

    { externalPreview: {} },
  ]) {
    assert.throws(
      () => verifyVerdict(
        {
          ...resultFor(r),

          ...override,
        },

        r
      )
    );
  }
});

test("AC13 会话关闭未确认拒绝", () => {
  const r = request(
    "E11/verify"
  );

  const result = resultFor(r);

  result.confirmedClosedSessions = 0;

  assert.throws(
    () => verifyVerdict(
      result,

      r
    ),

    /CLOSED_SESSION_COUNT/
  );
});

test("AC14 结构负对照禁止编辑器调用", async () => {
  const r = request(
    "E02/audit"
  );

  const wire: WireEvidence = {
    calls: [{
      kind: "version",
    }],

    accounting: {
      editorCliCalls: 1,

      blockedCalls: 0,

      gitReads: 0,
    },

    policyRejections: 0,

    deadlineExceeded: false,
  };

  await assert.rejects(
    verifyWire(
      wire,

      caseFor(r),

      {} as never,

      {},

      []
    ),

    /NEGATIVE_CONTROL_EDITOR_CALL/
  );
});

test("AC15 E02 和 D01 负对照证据不同", () => {
  const malformed = expectedStructural(
    caseFor(
      request("E02/audit")
    )
  );

  const missing = expectedStructural(
    caseFor(
      request("D01/audit")
    )
  );

  assert.equal(
    malformed?.line,

    579
  );

  assert.equal(
    malformed?.bytes,

    501
  );

  assert.equal(
    missing?.missingCount,

    4
  );

  assert.equal(missing?.line, null);
});

test("AC16 E12 缺 PCB 必须保持未测量", () => {
  const row = caseFor(
    request("E12/audit")
  );

  const native =
    expectedNative(row.reference);

  assert.equal(
    native.schDrc.value,

    9
  );

  assert.equal(
    native.pcbDrc.state,

    "UNMEASURED"
  );

  assert.equal(native.pcbDrc.value, null);

  assert.equal(native.ratlines.value, null);

  assert.equal(native.complete, false);

  assert.equal(native.passed, false);
});

test("AC17 E09 四块板逐文档对账", () => {
  const row = caseFor(
    request("E09/audit")
  );

  const docs = expectedPerDocument(
    row.reference
  );

  assert.deepEqual(
    docs.pcb.map(
      (p) => p.drc.value
    ),

    [173, 308, 0, 172]
  );

  assert.deepEqual(
    docs.pcb.map(
      (p) => p.ratlines.value
    ),

    [126, 0, 0, 126]
  );

  const native =
    expectedNative(row.reference);

  assert.equal(native.pcbDrc.value, 653);

  assert.equal(native.ratlines.value, 252);
});

test("AC18 E11 铜层 Z 容差与物理清单漂移", () => {
  const row = caseFor(
    request("E11/audit")
  );

  const within = structuredClone(
    row.reference
  );

  within.pcbs[0]!
    .conductorZMil["16"]! += 1e-9;

  assert.doesNotThrow(
    () => verifyReferenceVector(
      within,

      row
    )
  );

  const outside = structuredClone(
    row.reference
  );

  outside.pcbs[0]!
    .conductorZMil["16"]! += 1e-6;

  assert.throws(
    () => verifyReferenceVector(
      outside,

      row
    ),

    /CONDUCTOR_Z_DRIFT/
  );

  const altered = structuredClone(
    row.reference
  );

  altered.pcbs[0]!.traceCount++;

  assert.throws(
    () => verifyReferenceVector(
      altered,

      row
    ),

    /REFERENCE_DRIFT/
  );
});

test("AC19 抽样遗漏与悬空集合漂移拒绝", () => {
  const row = caseFor(
    request("E10/audit")
  );

  const scope = structuredClone(
    row.reference
  );

  scope.schematics[0]!
    .omittedActivePages.pop();

  assert.throws(
    () => verifyReferenceVector(
      scope,

      row
    )
  );

  const format = structuredClone(
    row.reference
  );

  format.formats[0]!
    .danglingSha256 = "0".repeat(64);

  assert.throws(
    () => verifyReferenceVector(
      format,

      row
    )
  );
});

test("AC20 原生命令范围及格式参数", () => {
  const e11 = expectedInvocations(
    caseFor(
      request("E11/audit")
    )
  );

  assert.deepEqual(
    e11.map((v) => v.kind),

    [
      "inventory",

      "page",

      "page",

      "page",

      "schematicDrc",

      "pcbInventory",

      "pcbDrc",
    ]
  );

  assert.equal(
    expectedInvocations(
      caseFor(
        request("E02/audit")
      )
    ).length,

    0
  );

  assert.equal(
    formatPass([
      "format",

      "validate",

      "--file",

      "example.esch2",

      "--max-problems",

      "10000",

      "--lenient",

      "true",
    ]),

    "LENIENT"
  );

  assert.throws(
    () => formatPass([
      "format",

      "validate",

      "--file",

      "example.esch2",

      "--max-problems",

      "1",
    ])
  );
});

test("AC21 阳性对照必须含真实五脚验收", () => {
  const progress = {
    passed: [...POSITIVE_CASES],

    fivePinRequested: true,

    sourceB02:
      "13f663052df1df3b7abe220c774cc2bc21252911b466da363fa70656f42c8e1e",

    sourceB03:
      "abe20cc04c23937ddc6a4bbb3bb49cf5385bc7a4ee3ab52e665b938244351c8e",
  };

  checkPositiveProgress(progress);

  progress.passed.splice(18, 1);

  assert.throws(
    () => checkPositiveProgress(
      progress
    ),

    /POSITIVE_CONTROL_INCOMPLETE/
  );
});

test("AC22 浏览器替身不能宣称真实 EDA", () => {
  const item = {
    verified: true,

    passed: [...BROWSER_CASES],

    hardwareRelease: "HOLD",

    monitor: {
      requests: 72,

      externalRequests: 0,

      consoleErrors: 0,

      pageExceptions: 0,

      cspViolations: 0,

      websocketRequests: 0,

      monitorFailures: 0,
    },

    layouts: Array.from(
      { length: 12 },

      () => ({
        width: 390,

        rootWidth: 390,

        bodyWidth: 390,

        viewVisible: true,
      })
    ),
  };

  checkBrowserRecord(item);

  item.monitor.externalRequests++;

  assert.throws(
    () => checkBrowserRecord(item),

    /MONITOR_FAILURE/
  );
});

test("AC23 公开证据额外字段和私有路径拒绝", () => {
  const r = REQUESTS[0]!;

  const row = publicRow(r, 0);

  row.privateRawEvidence = "not-public";

  assert.throws(
    () => verifyPublicRow(
      row,

      r,

      0,

      null
    ),

    /PUBLIC_ROW_MISMATCH/
  );

  const privatePath = [
    "Q:",

    "Users",

    "sample-account",

    "workspace",
  ].join("/");

  assert.throws(
    () => assertPublicText(
      privatePath
    ),

    /PRIVATE_ABSOLUTE_PATH/
  );

  const token = [
    "#boot",

    "=",

    "a".repeat(43),
  ].join("");

  assert.throws(
    () => assertPublicText(token),

    /PRIVATE_CREDENTIAL_PATTERN/
  );
});

test("AC24 输入目录绑定和运行时限", () => {
  const locations = parseLocations([
    "batch-ABC123",

    "batch-DEF456",

    "run-QW1234",

    "browser-test",

    "studio-test",
  ]);

  assert.equal(
    locations.ordinary,

    "batch-ABC123"
  );

  assert.throws(
    () => parseLocations([
      "../batch-ABC123",

      "batch-DEF456",

      "run-QW1234",

      "browser-test",

      "studio-test",
    ])
  );

  const r = REQUESTS[0]!;

  const row = publicRow(r, 0);

  row.elapsedMs =
    PROTOCOL.execution.requestTimeoutMs + 1;

  assert.throws(
    () => verifyPublicRow(
      row,

      r,

      0,

      null
    ),

    /TIMEOUT/
  );

  assert.notEqual(
    hashJson({ value: 0 }),

    hashJson({ value: null })
  );
});

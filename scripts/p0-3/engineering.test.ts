import assert from "node:assert/strict";

import { test } from "node:test";

import {
  randomBytes,
} from "node:crypto";

import {
  existsSync,

  linkSync,

  mkdirSync,

  writeFileSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  create,

  audit,

  engineeringResult,

  type EngineeringResult,

  type ProjectOptions,
} from "../../apps/engineering-service/src/index.ts";

import {
  auditWithExternal,
} from "../../apps/engineering-service/src/external-engineering.ts";

import {
  prepareExternalPlanning,

  prepareExternalReview,

  externalSha256,

  type ExternalModelGateway,
} from "../../apps/runtime/external.ts";

import {
  scanTree,
  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

import {
  parseProductArgs,
} from "../../apps/cli/src/product.ts";

import type {
  HardwareContractDocument,
  RuleViolation,
} from "../../packages/contract-ir/src/index.ts";

import type {
  BoardPlan,
} from "../../apps/runtime/planner.ts";

import {
  SPEC,

  devPlan,

  mockCompletion,

  mockServer,

  gatewayFor,

  sendJson,

  runCli,

  temporaryDirectory,
} from "./helpers.ts";

async function executePlan(
  gateway: ExternalModelGateway,

  spec = SPEC
) {
  const task = await prepareExternalPlanning(
    gateway,
    spec
  );

  if (task.immediate) return task.immediate;

  assert(task.preview);

  return task.execute(
    task.preview.approvalSha256
  );
}

async function validContract(): Promise<
  HardwareContractDocument
> {
  const mock = await mockServer(
    (_req, res) => sendJson(
      res,

      mockCompletion(devPlan())
    )
  );

  const gateway = gatewayFor(mock.endpoint);

  try {
    const planned = await executePlan(gateway);

    assert.equal(
      planned.outcome.status,

      "FEASIBLE"
    );

    if (planned.outcome.status !== "FEASIBLE") {
      throw new Error("DEV_PLAN_INVALID");
    }

    return planned.outcome.contract;
  } finally {
    gateway.clear();

    await mock.dispose();
  }
}

test("A19 九块合法提案通过全部预检及工程服务 dry-run", async () => {
  const temp = temporaryDirectory();

  const output = join(
    temp.root,

    "must-not-be-created"
  );

  const mock = await mockServer(
    (_req, res) => sendJson(
      res,

      mockCompletion(
        devPlan(),

        "actual-planner"
      )
    )
  );

  const gateway = gatewayFor(mock.endpoint);

  const options = {
    spec: SPEC,

    dryRun: true,

    out: output,

    external: {
      gateway,

      mode: "single" as const,
    },
  };

  try {
    const preview = await create(options);

    assert.equal(
      preview.status,

      "NEEDS_CLARIFICATION"
    );

    assert.equal(preview.modelCalls, 0);

    assert.equal(mock.requests.length, 0);

    assert.equal(existsSync(output), false);

    const locks = preview.requirementLocks as any;

    assert.equal(locks.boardSize.widthMm, 48);

    assert.equal(locks.boardSize.heightMm, 36);

    assert.equal(locks.inputVoltage.nominalV, 5);

    assert.equal(
      locks.coverage.exhaustiveNaturalLanguageCoverage,

      false
    );

    const approval = preview.externalPreview as any;

    assert.equal(approval.maxRequests, 3);

    const wrong = await create({
      ...options,

      external: {
        ...options.external,

        approvalSha256: "0".repeat(64),
      },
    });

    assert.equal(
      wrong.status,

      "INVALID_REQUEST"
    );

    assert.equal(mock.requests.length, 0);

    const changedAction = await create({
      ...options,

      dryRun: false,

      external: {
        ...options.external,

        approvalSha256: approval.approvalSha256,
      },
    });

    assert.equal(
      changedAction.status,

      "INVALID_REQUEST"
    );

    assert.equal(mock.requests.length, 0);

    const authorized = {
      ...options,

      external: {
        ...options.external,

        approvalSha256: approval.approvalSha256,
      },
    };

    const planned = await create(authorized);

    assert.equal(
      planned.status,

      "DRY_RUN"
    );

    assert.equal(planned.createdProjects, 0);

    assert.equal(planned.applied, false);

    assert.equal(planned.modelCalls, 1);

    assert.equal(mock.requests.length, 1);

    assert.equal(existsSync(output), false);

    assert.equal(planned.hardwareRelease, "HOLD");

    assert.equal(
      planned.modelParticipation,

      "SINGLE_MODEL_PLANNING"
    );

    const preflight = planned.preflight as any;

    assert.equal(preflight.passed, true);

    assert.deepEqual(
      preflight.gates.map(
        (g: any) => g.gateId
      ),

      [
        "G01_IDENTITY",
        "G02_POWER_BUDGET",
        "G03_THERMAL",
        "G04_PIN_COMPLETENESS",
        "G05_INTERFACE_LEVELS",
        "G06_PROTOCOL_TOPOLOGY",
        "G07_ANALOG_STABILITY",
        "G08_BOARD_ENVELOPE",
        "G09_PROCUREMENT",
        "G10_EVIDENCE_CHAIN",
        "G11_USB_ESD",
      ]
    );

    assert(
      preflight.gates.every(
        (g: any) => g.verdict === "PASS"
      )
    );

    assert.equal(
      (planned.contract as any).components.length,

      21
    );

    assert.equal(
      (planned.modelIdentity as any).reportedModel,

      "actual-planner"
    );

    assert.equal(
      externalSha256(mock.requests[0]!.body),

      approval.requests[0].bodySha256
    );

    const duplicate = await create(authorized);

    assert.equal(
      duplicate.status,

      "INVALID_REQUEST"
    );

    assert.equal(
      duplicate.error,

      "EXTERNAL_APPROVAL_ALREADY_USED"
    );

    assert.equal(mock.requests.length, 1);
  } finally {
    gateway.clear();

    await mock.dispose();

    temp.dispose();
  }
});

test("A20 弱模型无法篡改尺寸、电压、料号及块参数", async () => {
  let current = devPlan();

  const mock = await mockServer(
    (_req, res) => sendJson(
      res,

      mockCompletion(current)
    )
  );

  const gateway = gatewayFor(mock.endpoint);

  const cases: Array<{
    change: (plan: BoardPlan) => void;

    reason: string;
  }> = [
    {
      change(p) {
        p.board.widthMm = 49;
      },

      reason: "PLAN_SCHEMA_OR_SEMANTICS_REJECTED",
    },

    {
      change(p) {
        p.board.widthMm = 47;
      },

      reason: "PLAN_EXACT_SIZE_VIOLATED",
    },

    {
      change(p) {
        p.input.maxV = 5;
      },

      reason: "PLAN_INPUT_WINDOW_VIOLATED",
    },

    {
      change(p) {
        p.blocks[2]!.preferredMpns = [
          "UNREGISTERED-REGULATOR",
        ];
      },

      reason: "PLAN_MPN_NOT_ADMITTED",
    },

    {
      change(p) {
        p.blocks[2]!.params.fakeLcsc = "C123456";
      },

      reason: "PLAN_PARAMETER_NOT_DECLARED",
    },

    {
      change(p) {
        (p.board as any).layers = "2";
      },

      reason: "PLAN_BOARD_PARAMETERS_INVALID",
    },

    {
      change(p) {
        p.blocks[0]!.reqIds = [
          "LOCK-FAKE",
        ];
      },

      reason: "PLAN_REQUIREMENT_REFERENCE_INVALID",
    },

    {
      change(p) {
        (p as any).writeAuthorized = true;
      },

      reason: "PLAN_SCHEMA_OR_SEMANTICS_REJECTED",
    },

    {
      change(p) {
        p.blocks[2]!.params.continuousCurrentMa = -1;
      },

      reason: "PLAN_POWER_PARAMETERS_INVALID",
    },
  ];

  try {
    for (const item of cases) {
      current = devPlan();

      item.change(current);

      const before = mock.requests.length;

      const result = await executePlan(gateway);

      assert.equal(
        result.outcome.status,

        "SEARCH_EXHAUSTED"
      );

      if (
        result.outcome.status === "SEARCH_EXHAUSTED"
      ) {
        assert(
          result.outcome.feedbackHistory.includes(
            item.reason
          ),

          JSON.stringify(
            result.outcome.feedbackHistory
          )
        );
      }

      assert(
        mock.requests.length - before <= 2
      );

      assert.equal(
        result.hardwareRelease,

        "HOLD"
      );
    }
  } finally {
    gateway.clear();

    await mock.dispose();
  }
});

test("A21 虚构不可行证明拒绝，独立几何证明零模型调用", async () => {
  const malicious = {
    schemaVersion: "1.0.0",

    status: "INFEASIBLE",

    claims: [{
      code: "THERMAL_LIMIT",

      reqIds: ["LOCK-02-VIN"],

      explanation: "Unverified claim.",
    }],
  };

  const mock = await mockServer(
    (_req, res) => sendJson(
      res,

      mockCompletion(malicious)
    )
  );

  const gateway = gatewayFor(mock.endpoint);

  try {
    const invalid = await executePlan(gateway);

    assert.equal(
      invalid.outcome.status,

      "SEARCH_EXHAUSTED"
    );

    if (
      invalid.outcome.status === "SEARCH_EXHAUSTED"
    ) {
      assert(
        invalid.outcome.feedbackHistory.includes(
          "MODEL_INFEASIBLE_UNPROVEN"
        )
      );
    }

    const before = mock.requests.length;

    const rejected = await create({
      spec:
        "8×8mm，1×4 2.54mm 排针，禁止旋转，距板边1mm。",

      external: {
        mode: "single",

        gateway,
      },
    });

    assert.equal(
      rejected.status,

      "REJECTED_INFEASIBLE"
    );

    assert.equal(
      rejected.createdProjects,

      0
    );

    assert.equal(rejected.modelCalls, 0);

    assert.equal(
      rejected.independentNumericProof,

      "CONFIRMED"
    );

    const proof = rejected.numericProof as any;

    assert(
      Math.abs(proof.actual - 9.62) <= 1e-9
    );

    assert.equal(proof.limit, 8);

    assert.equal(
      mock.requests.length,

      before
    );
  } finally {
    gateway.clear();

    await mock.dispose();
  }
});

test("A22 重复非法输出停止，三轮正文与预览一致", async () => {
  let duplicate = true;

  const mock = await mockServer(
    (_req, res, _body, index) => {
      sendJson(
        res,

        mockCompletion(
          duplicate
            ? "invalid-response"
            : "invalid-response-" + index
        )
      );
    }
  );

  const gateway = gatewayFor(mock.endpoint);

  try {
    const first = await executePlan(gateway);

    assert.equal(
      first.outcome.status,

      "SEARCH_EXHAUSTED"
    );

    assert.equal(first.receipts.length, 2);

    assert.equal(mock.requests.length, 2);

    duplicate = false;

    const next = await prepareExternalPlanning(
      gateway,

      SPEC
    );

    assert(next.preview);

    const before = mock.requests.length;

    const exhausted = await next.execute(
      next.preview.approvalSha256
    );

    assert.equal(
      exhausted.outcome.status,

      "SEARCH_EXHAUSTED"
    );

    assert.equal(
      exhausted.receipts.length,

      3
    );

    for (let i = 0; i < 3; i++) {
      assert.equal(
        externalSha256(
          mock.requests[before + i]!.body
        ),

        next.preview.requests[i]!.bodySha256
      );
    }
  } finally {
    gateway.clear();

    await mock.dispose();
  }
});

test("A23 单模型缺失响应 model 字段保持真实空值", async () => {
  const contract = await validContract();

  const mock = await mockServer(
    (_req, res) => sendJson(
      res,

      mockCompletion(
        {
          flaggedRules: [],

          notes: ["Independent observation."],
        },

        null
      )
    )
  );

  const gateway = gatewayFor(mock.endpoint);

  try {
    const task = prepareExternalReview(
      gateway,

      contract,

      [],

      "single",

      "a".repeat(64)
    );

    assert.equal(mock.requests.length, 0);

    const review = await task.execute(
      task.preview.approvalSha256
    );

    assert.equal(
      review.participation,

      "SINGLE_MODEL_ASSISTED"
    );

    const identity =
      review.proposals[0]!.identity;

    assert.equal(
      identity.reportedModel,

      null
    );

    assert.equal(
      identity.identitySource,

      "requested_only"
    );

    assert.equal(review.writeAuthorized, false);

    assert.deepEqual(review.consensusRules, []);

    assert.equal(review.hardwareRelease, "HOLD");
  } finally {
    gateway.clear();

    await mock.dispose();
  }
});

test("A24 双模型身份、独立输入及确定性仲裁", async () => {
  const contract = await validContract();

  let reportedB: string | null = "same-model";

  const mock = await mockServer(
    (_req, res, body) => {
      const request = JSON.parse(
        body.toString("utf8")
      );

      const a = request.model === "requested-A";

      sendJson(
        res,

        mockCompletion(
          {
            flaggedRules: [],

            notes: [
              a ? "critic-A-only" : "critic-B-only",
            ],
          },

          a ? "same-model" : reportedB
        )
      );
    }
  );

  const gateway = gatewayFor(mock.endpoint);

  const violations = [{
    id: "synthetic-blocking-id",

    severity: "P0",

    rule: "P09_CURRENT_CAPACITY",

    title: "controlled deterministic finding",
  }] as unknown as RuleViolation[];

  const prepare = () => prepareExternalReview(
    gateway,

    contract,

    violations,

    "dual",

    "b".repeat(64)
  );

  try {
    gateway.configure("B", {
      providerKind: "custom",

      endpoint: mock.endpoint,

      model: "REQUESTED-A",

      allowLoopback: true,
    });

    assert.throws(
      prepare,

      /REQUESTED_IDENTITY_SAME/
    );

    assert.equal(mock.requests.length, 0);

    gateway.configure("B", {
      providerKind: "custom",

      endpoint: mock.endpoint,

      model: "requested-B",

      allowLoopback: true,
    });

    for (const model of [
      "same-model",

      null,

      "different-model",
    ]) {
      reportedB = model;

      const task = prepare();

      const requestA = JSON.parse(
        task.preview.requests[0]!.bodyUtf8
      );

      const requestB = JSON.parse(
        task.preview.requests[1]!.bodyUtf8
      );

      assert.deepEqual(
        requestA.messages,

        requestB.messages
      );

      const prompt = requestA.messages[0].content;

      assert(
        !prompt.includes("critic-A-only") &&
          !prompt.includes("critic-B-only") &&
          !prompt.includes("synthetic-blocking-id")
      );

      const result = await task.execute(
        task.preview.approvalSha256
      );

      assert.equal(result.receipts.length, 2);

      assert.equal(result.writeAuthorized, false);

      assert.equal(
        result.deterministicBlockingCount,

        1
      );

      if (model === "different-model") {
        assert.equal(
          result.status,

          "COMPLETED"
        );

        assert.equal(
          result.participation,

          "DUAL_BLIND_AUDIT"
        );

        assert(
          result.disagreements.some(
            (d) =>
              d.ruleOrTarget ===
                "P09_CURRENT_CAPACITY" &&
              d.arbiterDecision ===
                "accepted_via_vemre_proof"
          )
        );
      } else {
        assert.equal(
          result.status,

          "IDENTITY_UNPROVEN"
        );

        assert.equal(
          result.participation,

          "NONE"
        );
      }
    }
  } finally {
    gateway.clear();

    await mock.dispose();
  }
});

test("A25 模型 ECO 越权字段拒绝", async () => {
  const contract = await validContract();

  const mock = await mockServer(
    (_req, res) => sendJson(
      res,

      mockCompletion({
        flaggedRules: [],

        notes: [],

        ecoOperations: [{
          kind: "REMOVE_COMPONENT",

          targetRef: "U2",
        }],

        writeAuthorized: true,

        hardwareRelease: "PASS",
      })
    )
  );

  const gateway = gatewayFor(mock.endpoint);

  try {
    const task = prepareExternalReview(
      gateway,

      contract,

      [],

      "single",

      "c".repeat(64)
    );

    const review = await task.execute(
      task.preview.approvalSha256
    );

    assert.equal(review.status, "FAILED");

    assert.equal(
      review.errorCode,

      "CRITIC_SCHEMA_INVALID"
    );

    assert.equal(
      review.participation,

      "NONE"
    );

    assert.equal(
      review.writeAuthorized,

      false
    );

    assert.equal(review.hardwareRelease, "HOLD");
  } finally {
    gateway.clear();

    await mock.dispose();
  }
});

test("E01 CLI 真实子进程预览、审批、重复审批及密钥保护", async () => {
  const temp = temporaryDirectory();

  const output = join(
    temp.root,
    "no-workspace"
  );

  const secret = randomBytes(32).toString("hex");

  const envName = "VB_P03_TEST_MODEL_KEY";

  let authenticated = false;

  const mock = await mockServer(
    (req, res) => {
      authenticated =
        req.headers.authorization ===
          "Bearer " + secret;

      sendJson(
        res,

        mockCompletion(
          devPlan(),

          "external-planner-actual"
        )
      );
    }
  );

  const env = {
    [envName]: secret,
  };

  const args = [
    "create",

    "--spec", SPEC,

    "--out", output,

    "--dry-run",

    "--external-provider=custom",

    "--external-model=requested-planner",

    "--external-endpoint=" + mock.endpoint,

    "--external-key-env=" + envName,

    "--allow-loopback",
  ];

  try {
    const p = await runCli(
      [...args, "--external-preview"],

      env
    );

    assert.equal(p.status, 7);

    assert.equal(
      p.json.status,

      "NEEDS_CLARIFICATION"
    );

    assert.equal(mock.requests.length, 0);

    assert.equal(existsSync(output), false);

    assert(!p.stdout.includes(secret));

    assert(!p.stderr.includes(secret));

    const digest =
      p.json.externalPreview.approvalSha256;

    const authorized = [
      ...args,

      "--approve=" + digest,
    ];

    const first = await runCli(
      authorized,
      env
    );

    assert.equal(first.status, 0);

    assert.equal(first.json.status, "DRY_RUN");

    assert.equal(first.json.modelCalls, 1);

    assert.equal(
      first.json.modelIdentity.reportedModel,

      "external-planner-actual"
    );

    assert.equal(authenticated, true);

    assert.equal(mock.requests.length, 1);

    assert(!first.stdout.includes(secret));

    assert(!first.stderr.includes(secret));

    const second = await runCli(
      authorized,

      env
    );

    assert.equal(second.status, 11);

    assert.equal(
      second.json.error,

      "EXTERNAL_APPROVAL_ALREADY_USED"
    );

    assert.equal(mock.requests.length, 1);

    assert.equal(existsSync(output), false);

    const forbidden = await runCli([
      "create",

      "--spec", SPEC,

      "--api-key=" + secret,
    ]);

    assert.equal(forbidden.status, 11);

    assert(
      !forbidden.stdout.includes(secret) &&
        !forbidden.stderr.includes(secret)
    );

    assert.equal(mock.requests.length, 1);
  } finally {
    await mock.dispose();

    temp.dispose();
  }
});

test("E02 CLI 参数互斥及旧模式兼容", () => {
  const args = [
    "create",

    "--spec", SPEC,

    "--external-provider=custom",

    "--external-model=demo",

    "--external-endpoint=http://127.0.0.1:11434/v1",

    "--allow-loopback",

    "--dry-run",
  ];

  const valid = parseProductArgs(args);

  assert.equal(valid.external?.previewOnly, true);

  assert.equal(valid.llm, "off");

  for (const extra of [
    ["--llm=live"],

    ["--llm=replay"],

    ["--critic-b=agy"],

    ["--api-key=literal-secret"],

    ["--external-key-env=BAD-NAME"],

    ["--external-key-env=PATH"],

    ["--external-provider-b=custom"],

    ["--approve=invalid"],

    [
      "--external-preview",

      "--approve=" + "a".repeat(64),
    ],
  ]) {
    assert.throws(
      () => parseProductArgs([
        ...args,

        ...extra,
      ])
    );
  }

  const old = parseProductArgs([
    "create",

    "--spec", SPEC,

    "--llm=replay",

    "--dry-run",
  ]);

  assert.equal(old.llm, "replay");

  assert.equal(old.external, undefined);
});

test("E03 外部 audit 只读预览、重新测量、确定性 BLOCKED 保留", async () => {
  const temp = temporaryDirectory();

  const source = join(temp.root, "source");

  mkdirSync(source);

  writeFileSync(
    join(source, "sample.eprj3"),

    '{"offline":true}\n'
  );

  const tree = scanTree(source);

  const contract = await validContract();

  const violations = [{
    id: "test-p09",

    rule: "P09_CURRENT_CAPACITY",

    severity: "P0",

    title: "deterministic blocking finding",
  }];

  function evidence(
    name: string,

    semantic = "a".repeat(64)
  ) {
    const root = join(temp.root, name);

    mkdirSync(root);

    const file = join(
      root,
      "engineering-report.json"
    );

    const report = engineeringResult(
      "audit",

      "BLOCKED",

      {
        originalTreeSha256: tree.treeSha256,

        semanticSha256: semantic,

        catalogDigest: "b".repeat(64),

        originalChangedBytes: 0,

        workspaceRoot: root,

        reportFile: file,

        modelRequested: "off",

        modelParticipation: "NONE",

        hardwareRelease: "HOLD",

        applied: false,

        binding: {
          connectivityVerified: true,

          geometryVerified: true,
        },

        lifecycle: [{
          closeConfirmed: true,

          callbackSucceeded: true,
        }],

        sourceCheckpoints: [{
          identical: true,
        }],

        findings: violations,
      }
    );

    writePrivate(
      file,

      JSON.stringify(report)
    );

    writePrivate(
      join(root, "observed-contract.json"),

      JSON.stringify(contract)
    );

    return report;
  }

  const old = evidence("previous");

  let disruptFinalScan = false;

  const mock = await mockServer(
    (_req, res) => {
      if (disruptFinalScan) {
        // 仅操作当前测试自己创建的临时工程。
        // 触发 scanTree 的私有文件身份保护。
        linkSync(
          join(source, "sample.eprj3"),

          join(source, "controlled-hardlink")
        );
      }

      sendJson(
        res,

        mockCompletion({
          flaggedRules: [],

          notes: ["No additional observation."],
        })
      );
    }
  );

  const gateway = gatewayFor(mock.endpoint);

  const options: ProjectOptions = {
    project: source,

    external: {
      gateway,

      mode: "single",

      auditReportFile:
        old.reportFile as string,
    },
  };

  try {
    const before = scanTree(temp.root);

    const preview = await audit(options);

    assert.equal(
      preview.status,

      "NEEDS_CLARIFICATION"
    );

    assert.equal(
      preview.priorDeterministicStatus,

      "BLOCKED"
    );

    assert.equal(mock.requests.length, 0);

    assert.deepEqual(
      scanTree(temp.root),

      before
    );

    const approval = (
      preview.externalPreview as any
    ).approvalSha256;

    const approved: ProjectOptions = {
      ...options,

      external: {
        ...options.external!,

        approvalSha256: approval,
      },
    };

    let readbacks = 0;

    const stale = await auditWithExternal(
      approved,

      async () => {
        readbacks++;

        return evidence(
          "stale",
          "f".repeat(64)
        );
      }
    );

    assert.equal(stale.externalStatus, "FAILED");

    assert.equal(mock.requests.length, 0);

    const reviewed = await auditWithExternal(
      approved,

      async () => {
        readbacks++;

        return evidence("fresh");
      }
    );

    assert.equal(readbacks, 2);

    assert.equal(reviewed.status, "BLOCKED");

    assert.equal(reviewed.exitCode, 2);

    assert.equal(
      reviewed.deterministicStatus,

      "BLOCKED"
    );

    assert.equal(
      reviewed.externalStatus,

      "COMPLETED"
    );

    assert.equal(
      reviewed.modelParticipation,

      "SINGLE_MODEL_ASSISTED"
    );

    assert.equal(reviewed.writeAuthorized, false);

    assert.equal(reviewed.advisoryOnly, true);

    assert.equal(mock.requests.length, 1);

    assert.deepEqual(scanTree(source), tree);

    const reused = await auditWithExternal(
      approved,

      async (): Promise<EngineeringResult> => {
        throw new Error(
          "DUPLICATE_APPROVAL_STARTED_READBACK"
        );
      }
    );

    assert.equal(reused.status, "INVALID_REQUEST");

    assert.equal(mock.requests.length, 1);

    const secondPreview = await audit(options);

    assert.equal(
      secondPreview.status,

      "NEEDS_CLARIFICATION"
    );

    const secondApproval = (
      secondPreview.externalPreview as {
        approvalSha256: string;
      }
    ).approvalSha256;

    disruptFinalScan = true;

    const unmeasured = await auditWithExternal(
      {
        ...options,

        external: {
          ...options.external!,

          approvalSha256: secondApproval,
        },
      },

      async () => evidence(
        "fresh-with-final-scan-failure"
      )
    );

    assert.equal(
      mock.requests.length,

      2
    );

    assert.equal(
      unmeasured.status,

      "UNMEASURED"
    );

    assert.equal(
      unmeasured.exitCode,

      4
    );

    assert.equal(
      unmeasured.originalChangedBytes,

      null
    );

    assert.equal(
      unmeasured.modelCalls,

      1
    );

    assert.equal(
      unmeasured.modelParticipation,

      "SINGLE_MODEL_ASSISTED"
    );

    assert.equal(
      unmeasured.externalStatus,

      "COMPLETED"
    );

    assert.equal(
      unmeasured.error,

      "EXTERNAL_AUDIT_SOURCE_FINAL_SCAN_FAILED"
    );

    const retained = unmeasured.externalReceipts as Array<{
      dispatchAttempted: boolean;

      identity: {
        reportedModel: string | null;
      };
    }>;

    assert.equal(retained.length, 1);

    assert.equal(
      retained[0]!.dispatchAttempted,

      true
    );

    assert.equal(
      retained[0]!.identity.reportedModel,

      "mock-A"
    );

    assert.equal(
      unmeasured.hardwareRelease,

      "HOLD"
    );
  } finally {
    gateway.clear();

    await mock.dispose();

    temp.dispose();
  }
});

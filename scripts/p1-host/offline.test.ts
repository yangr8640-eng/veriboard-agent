import assert from "node:assert/strict";

import {
  test,
} from "node:test";

import {
  sha256,
} from "../../apps/project-workspace/src/tree.ts";

import {
  CASES,
  classifyFrame,
  nativeZero,
  NdjsonFrames,
  readOnlyRejection,
  schemaRejection,
  TOOL_NAMES,
  toolResult,
  verifyDiscovery,
  verifyPreview,
  verifySessions,

  type Row,
} from "./protocol.ts";

import {
  checkTransport,
} from "./codex-host.ts";

import {
  buildReceipt,
  CHECKPOINTS,
  encode,
  EXPECTED_CALLS,
  motherTrees,
  PROJECT_CASES,
  validateBytes,
  validateCollection,
  validateReceipt,

  type Collection,
} from "./evidence.ts";

import {
  A1_PIN,
  disclosureFacts,
  loadAcceptanceDocument,
  loadPublishedReceipt,
  reproduceManufacturingTree,
  validateAcceptanceDocument,
  validatePublishedBytes,
  verifyPublishedEvidence,
  verifyPublishedFacts,
  verifyPublishedSources,
} from "./evidence.ts";

function frame(
  value: Row,
  isError = false
): Row {
  return {
    id: 1,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify(value),
        },
      ],
      structuredContent: structuredClone(value),
      isError,
    },
  };
}

function discovery(): Row {
  const tools = Object.fromEntries(
    TOOL_NAMES.map((name) => {
      const mutation =
        name === "veriboard_repair" ||
        name === "veriboard_migrate";

      return [
        name,
        {
          name,
          description: "offline fixture",
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          annotations: {
            readOnlyHint: !mutation,
            destructiveHint: mutation,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
      ];
    })
  );

  return {
    id: 2,
    result: {
      nextCursor: null,
      data: [
        {
          name: "veriboard",
          pluginId: null,
          httpUrl: null,
          authStatus: "unsupported",
          toolsError: null,
          serverInfo: {
            name: "veriboard",
            version: "1.0.0",
          },
          serverCapabilities: {
            tools: {
              listChanged: false,
            },
          },
          tools,
        },
      ],
    },
  };
}

function native(): Row {
  const zero = {
    state: "MEASURED",
    value: 0,
    reason: null,
  };

  return {
    schDrc: { ...zero },
    pcbDrc: { ...zero },
    ratlines: { ...zero },
    complete: true,
    passed: true,
    strictPcbPassed: true,
    schWarningsIncluded: true,
  };
}

function collection(): Collection {
  const trees = {
    board: sha256("offline-board"),
    supply: sha256("offline-supply"),
    manufacturing: sha256("offline-twin"),
  };

  return {
    runId: "11111111-2222-4333-8444-555555555555",
    startedAt: "2026-12-20T00:00:00.000Z",
    finishedAt: "2026-12-20T00:10:00.000Z",
    nodeVersion: "24.22.1",
    trees,
    cases: [...CASES],
    discovered: [...TOOL_NAMES],
    calls: [...EXPECTED_CALLS],
    readiness: "COLD_STANDBY",
    userGuiSessions: 0,
    selectedOperationCount: 2,
    hostExitCode: 0,
    hostSignal: null,
    rpcRequests: 13,
    notifications: 4,
    stderrBytes: 128,
    websocketFailureObserved: true,

    projects: PROJECT_CASES.map(
      (spec, index) => ({
        ...spec,
        sourceTreeSha256: trees[spec.project],
        semanticSha256: sha256("semantic-" + spec.project),
        support: "L4",
        copperLayers: 2,
        schDrc: 0,
        pcbDrc: 0,
        ratlines: 0,
        nativeMeasured: true,
        strictPcbPassed: true,
        sessionEvidenceSha256: sha256("session-" + index),
        opened: 1,
        closed: 1,
        originalChangedBytes: 0,
        applied: false,
        publications: 0,
        modelCalls: 0,
        externalModelCalls: 0,
      })
    ),

    checkpoints: CHECKPOINTS.map(
      (name, index) => ({
        name,
        at: new Date(
          Date.parse("2026-12-20T00:00:00.000Z") +
            (index + 1) * 1000
        ).toISOString(),
        boardMother: trees.board,
        boardCopy: trees.board,
        supplyMother: trees.supply,
        supplyCopy: trees.supply,
        manufacturing: trees.manufacturing,
      })
    ),
  };
}

function receipt(): Row {
  return structuredClone(
    buildReceipt(collection())
  ) as Row;
}

test("A101 UTF-8 跨字节拆帧与 CRLF", () => {
  const decoder = new NdjsonFrames();

  const source = Buffer.from(
    '{"id":1,"result":{"message":"中文"}}\r\n' +
    '{"method":"thread/started","params":{}}\n'
  );

  const frames: Row[] = [];

  for (const byte of source) {
    frames.push(
      ...decoder.push(Uint8Array.of(byte))
    );
  }

  decoder.finish();

  assert.equal(frames.length, 2);

  assert.equal(frames[0]!.result.message, "中文");

  assert.equal(classifyFrame(frames[0]!), "response");

  assert.equal(classifyFrame(frames[1]!), "notification");
});

test("A102 重复键、非法 UTF-8 与截断帧拒绝", () => {
  for (const raw of [
    Buffer.from('{"id":1,"id":2,"result":{}}\n'),
    Buffer.from([0xc3, 0x28, 0x0a]),
    Buffer.from('\uFEFF{"id":1,"result":{}}\n'),
  ]) {
    assert.throws(() => new NdjsonFrames().push(raw));
  }

  const decoder = new NdjsonFrames();

  decoder.push(Buffer.from('{"id":1'));

  assert.throws(() => decoder.finish());
});

test("A103 RPC 结果与错误层严格互斥", () => {
  for (const invalid of [
    { id: 1, result: {}, error: {} },
    { id: 1 },
    { id: null, result: {} },
    { id: 1, method: "unexpected", params: {} },
    { result: {} },
  ]) {
    assert.throws(() => classifyFrame(invalid));
  }
});

test("A104 七工具与五只读两修改声明", () => {
  assert.deepEqual(
    verifyDiscovery(discovery()),
    [...TOOL_NAMES]
  );

  const missing = discovery();

  delete missing.result.data[0].tools.veriboard_audit;

  assert.throws(() => verifyDiscovery(missing));

  const changed = discovery();

  changed.result.data[0].tools
    .veriboard_repair.annotations.readOnlyHint = true;

  assert.throws(() => verifyDiscovery(changed));
});

test("A105 发现分页、重复服务及工具错误拒绝", () => {
  const paged = discovery();

  paged.result.nextCursor = "more";

  assert.throws(() => verifyDiscovery(paged));

  const duplicate = discovery();

  duplicate.result.data.push(duplicate.result.data[0]);

  assert.throws(() => verifyDiscovery(duplicate));

  const failed = discovery();

  failed.result.data[0].toolsError = "failed";

  assert.throws(() => verifyDiscovery(failed));
});

test("A106 MCP 双通道内容必须一致", () => {
  const response = frame({
    status: "READY",
    hardwareRelease: "HOLD",
  });

  assert.equal(toolResult(response).status, "READY");

  response.result.structuredContent.status = "PASS";

  assert.throws(() => toolResult(response));
});

test("A107 Schema 拒绝不可冒充服务端策略拒绝", () => {
  const schema = {
    id: 4,
    error: {
      code: -32602,
      message: "PREVIEW_REQUIRED",
    },
  };

  schemaRejection(schema, "PREVIEW_REQUIRED");

  assert.throws(() => readOnlyRejection(schema));

  const policy = frame({
    status: "MCP_TOOL_ERROR",
    error: "SERVER_READ_ONLY",
    hardwareRelease: "HOLD",
  }, true);

  readOnlyRejection(policy);

  assert.throws(
    () => schemaRejection(policy, "PREVIEW_REQUIRED")
  );

  policy.result.isError = false;

  assert.throws(() => readOnlyRejection(policy));
});

test("A108 未测量和测量失败不得计为零", () => {
  nativeZero(native());

  for (const measurement of [
    { state: "UNMEASURED", value: null, reason: "ABSENT" },
    { state: "FAILED", value: null, reason: "FAILED" },
    { state: "MEASURED", value: null, reason: null },
    { state: "MEASURED", value: 1, reason: null },
    { state: "MEASURED", value: 0, reason: "INVALID" },
  ]) {
    const changed = native();

    changed.schDrc = measurement;

    assert.throws(() => nativeZero(changed));
  }
});

test("A109 无头会话关闭与重复 ID 守卫", () => {
  const seen = new Set<string>();

  const row = {
    openedHeadlessSessions: 1,
    confirmedClosedSessions: 1,
    sessionSha256: [sha256("unique")],
  };

  verifySessions(row, seen, 1);

  assert.throws(() => verifySessions(row, seen, 1));

  assert.throws(
    () => verifySessions(
      { ...row, confirmedClosedSessions: 0 },
      new Set(),
      1
    )
  );

  assert.throws(
    () => verifySessions({}, new Set(), 0)
  );
});

test("A110 启动配置回读必须逐参数一致", () => {
  const launch = {
    command: "node",
    args: ["entry", "--work-dir", "workspace"],
  };

  const entry = {
    name: "veriboard",
    enabled: true,
    disabled_reason: null,
    startup_timeout_sec: 60,
    tool_timeout_sec: 1800,
    transport: {
      type: "stdio",
      command: launch.command,
      args: [...launch.args],
      env: null,
      env_vars: [],
      cwd: null,
    },
  };

  checkTransport(entry, launch);

  entry.transport.args.push("--allow-apply");

  assert.throws(() => checkTransport(entry, launch));
});

test("A111 B03 预演选择集合与受控报价绑定", () => {
  const operationId = "op_" + sha256("offline-operation");

  const preview = {
    status: "DRY_RUN",
    dryRun: true,
    applied: false,
    applyEnabled: false,
    requiresReconfirmation: false,
    previousPlanSha256: null,
    constraintsSha256: sha256("constraints"),
    planSha256: sha256("plan"),
    quote: {
      winnerLdo: "C5446",
      totalMicro: 271_384_200,
      batch: 5,
      quoteIsLive: false,
    },
    preview: {
      previewId: sha256("offline-preview"),
      planSha256: sha256("plan"),
      selectedOpIds: [operationId],
    },
    operations: [{
      opId: operationId,
      targetRef: ["U1"],
      executable: true,
      reversible: true,
    }],
  };

  assert.equal(
    verifyPreview(preview).selectedOpIds.length,
    1
  );

  assert.throws(
    () => verifyPreview({
      ...preview,
      quote: {
        ...preview.quote,
        totalMicro: 271_384_201,
      },
    })
  );

  assert.throws(
    () => verifyPreview({
      ...preview,
      applyEnabled: true,
    })
  );
});

test("A112 合成回执离线规范化复算", () => {
  const input = collection();

  validateCollection(input);

  const expected = buildReceipt(input);

  const bytes = encode(expected);

  const value = validateBytes(bytes, sha256(bytes));

  assert.equal(value.openedHeadlessSessions, 5);

  assert.equal(value.confirmedClosedSessions, 5);

  assert.equal(value.hardwareRelease, "HOLD");
});

test("A113 拒绝历史覆盖及 GUI 审批夸大", () => {
  for (const patch of [
    { interactiveHostGuiApprovalUiVerified: true },
    { historicalV040ThirdPartyHostExecution: true },
    { hardwareRelease: "PASS" },
    { thirdPartyHostCliRuntimeVerified: false },
    { independentBillingVerification: true },
    { externalModelCalls: 1 },
    { grokCalls: 1 },
    { userSessionsUnchanged: false },
    { publicationCount: 1 },
  ]) {
    assert.throws(
      () => validateReceipt({
        ...receipt(),
        ...patch,
      })
    );
  }
});

test("A114 拒绝重复会话、错误状态和工程漂移", () => {
  const reused = receipt();

  reused.projects[1].sessionEvidenceSha256 =
    reused.projects[0].sessionEvidenceSha256;

  assert.throws(() => validateReceipt(reused));

  const clean = receipt();

  clean.projects[3].status = "DRY_RUN";

  assert.throws(() => validateReceipt(clean));

  const drift = receipt();

  drift.checkpoints[4].boardCopy = sha256("changed");

  assert.throws(() => validateReceipt(drift));

  const changed = receipt();

  changed.projects[0].originalChangedBytes = 1;

  assert.throws(() => validateReceipt(changed));
});

test("A115 拒绝未知字段及敏感回执字段", () => {
  const extra = receipt();

  extra.unregisteredField = true;

  assert.throws(() => validateBytes(encode(extra)));

  const privateField = receipt();

  privateField.previewId = sha256("private");

  assert.throws(() => validateBytes(encode(privateField)));

  const privateNested = receipt();

  privateNested.projects[2].selectedOpIds = ["invalid"];

  assert.throws(() => validateBytes(encode(privateNested)));
});

test("A116 拒绝非规范字节与摘要不匹配", () => {
  const bytes = encode(receipt());

  assert.throws(
    () => validateBytes(bytes, sha256("different"))
  );

  assert.throws(
    () => validateBytes(
      Buffer.from(
        bytes.toString("utf8").replaceAll("\n", "\r\n")
      )
    )
  );

  assert.throws(
    () => validateBytes(
      Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        bytes,
      ])
    )
  );

  assert.throws(
    () => validateBytes(bytes.subarray(0, -1))
  );
});

test("A117 不得宣称宿主零网络连接尝试", () => {
  const overclaim = receipt();

  overclaim.host.zeroNetworkAttemptsClaimed = true;

  assert.throws(() => validateReceipt(overclaim));

  const contradictory = receipt();

  contradictory.host.websocketFailureObserved = true;

  contradictory.host.stderrBytes = 0;

  assert.throws(() => validateReceipt(contradictory));

  const unknown = receipt();

  delete unknown.host.websocketFailureObserved;

  assert.throws(() => validateReceipt(unknown));
});

test("A118 B02 和 B03 冻结母板可独立读取", () => {
  const trees = motherTrees();

  assert.equal(trees.board.length, 64);

  assert.equal(trees.supply.length, 64);

  assert.notEqual(trees.board, trees.supply);
});

function publishedFixture(): Row {
  return structuredClone(
    loadPublishedReceipt()
  ) as Row;
}

function mutatePublished(
  mutate: (value: Row) => void
): Row {
  const value = publishedFixture();

  mutate(value);

  return value;
}

test("A119 首次正式公开回执字节身份", () => {
  const value = loadPublishedReceipt();

  const bytes = encode(value);

  assert.equal(bytes.length, 14_364);

  assert.equal(
    sha256(bytes),
    A1_PIN.sha256
  );

  assert.equal(
    value.runId,
    "89bff9dc-c67c-4223-9282-65e1171282c5"
  );

  assert.equal(
    value.baselineCommit,
    A1_PIN.baseline
  );

  assert.deepEqual(
    validatePublishedBytes(bytes),
    value
  );
});

test("A120 等长度变异不得绕过正式摘要", () => {
  const source = encode(loadPublishedReceipt());

  const changed = Buffer.from(
    source.toString("utf8").replace(
      '"notifications": 4',
      '"notifications": 5'
    )
  );

  assert.equal(changed.length, source.length);

  assert.notDeepEqual(changed, source);

  assert.throws(
    () => validatePublishedBytes(changed),
    /A1_RECEIPT_SHA256/
  );

  assert.throws(
    () => validatePublishedBytes(
      source.subarray(0, -1)
    ),
    /A1_PUBLISHED_RECEIPT_SIZE/
  );
});

test("A121 自洽替换批次身份不能冒充首次采集", () => {
  const changed = mutatePublished((value) => {
    value.runId =
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  });

  assert.doesNotThrow(
    () => validateReceipt(changed)
  );

  assert.throws(
    () => verifyPublishedFacts(changed),
    /A1_PUBLISHED_RUN_ID/
  );
});

test("A122 正式采集 UTC 时间窗精确复算", () => {
  const receipt = loadPublishedReceipt();

  assert.equal(
    Date.parse(receipt.finishedAt) -
      Date.parse(receipt.startedAt),
    416_554
  );

  const changed = mutatePublished((value) => {
    value.finishedAt =
      "2026-12-21T04:03:49.301Z";
  });

  assert.throws(
    () => verifyPublishedFacts(changed),
    /A1_PUBLISHED_FINISH/
  );

  const reversed = mutatePublished((value) => {
    value.checkpoints[8].at =
      value.checkpoints[0].at;
  });

  assert.throws(
    () => verifyPublishedFacts(reversed),
    /A1_CHECKPOINT_CHRONOLOGY/
  );
});

test("A123 B02 B03 与制造包三棵输入树独立复算", () => {
  verifyPublishedSources();

  const trees = motherTrees();

  assert.equal(trees.board, A1_PIN.boardTree);

  assert.equal(trees.supply, A1_PIN.supplyTree);

  assert.equal(
    reproduceManufacturingTree(),
    A1_PIN.manufacturingTree
  );
});

test("A124 自洽替换供货母板树仍须拒绝", () => {
  const other = sha256("different-frozen-supply");

  const changed = mutatePublished((value) => {
    value.trees.supply = other;

    for (const project of value.projects) {
      if (project.project === "supply") {
        project.sourceTreeSha256 = other;
      }
    }

    for (const checkpoint of value.checkpoints) {
      checkpoint.supplyMother = other;

      checkpoint.supplyCopy = other;
    }
  });

  assert.doesNotThrow(
    () => validateReceipt(changed)
  );

  assert.throws(
    () => verifyPublishedFacts(changed),
    /A1_PUBLISHED_INPUT_TREES/
  );
});

test("A125 四次 B02 一致伪换语义摘要拒绝", () => {
  const other = sha256("changed-semantic");

  const changed = mutatePublished((value) => {
    for (const project of value.projects) {
      if (project.project === "board") {
        project.semanticSha256 = other;
      }
    }
  });

  assert.doesNotThrow(
    () => validateReceipt(changed)
  );

  assert.throws(
    () => verifyPublishedFacts(changed),
    /A1_PUBLISHED_PROJECT_SEMANTICS/
  );
});

test("A126 制造包不得升级为实板验证或官方认证", () => {
  for (const patch of [
    { status: "PASS" },
    { factorySmdPads: 83 },
    { originalChangedBytes: 0 },
    { opened: 1, closed: 1 },
    { officialDfmCertified: true },
    { physicalBoardVerificationClaimed: true },
    { publications: 1 },
  ]) {
    const changed = mutatePublished((value) => {
      Object.assign(value.manufacturing, patch);
    });

    assert.throws(
      () => verifyPublishedFacts(changed)
    );
  }
});

test("A127 整单选中操作数和受控报价不可替换", () => {
  for (const patch of [
    { selectedOperationCount: 5 },
    { selectedOperationCount: 7 },
    { winnerLdo: "C404027" },
    { totalMicro: 370_430_400 },
    { quoteIsLive: true },
    { originalBindingFieldsSubmitted: false },
    { previewConsumptionVerified: true },
    { applyEnabled: true },
  ]) {
    const changed = mutatePublished((value) => {
      Object.assign(value.migration, patch);
    });

    assert.throws(
      () => verifyPublishedFacts(changed)
    );
  }
});

test("A128 三项拒绝证据的层次与顺序不可交换", () => {
  const reordered = mutatePublished((value) => {
    value.denials.reverse();
  });

  assert.throws(
    () => verifyPublishedFacts(reordered)
  );

  const layer = mutatePublished((value) => {
    value.denials[0].layer = "RPC_SCHEMA";
  });

  assert.throws(
    () => verifyPublishedFacts(layer)
  );

  const consumption = mutatePublished((value) => {
    value.denials[0].beforePreviewConsumption = false;
  });

  assert.throws(
    () => verifyPublishedFacts(consumption)
  );

  const reason = mutatePublished((value) => {
    value.denials[1].code = "SERVER_READ_ONLY";
  });

  assert.throws(
    () => verifyPublishedFacts(reason)
  );
});

test("A129 宿主实际网络背景和诊断状态不可抹除", () => {
  for (const patch of [
    { websocketFailureObserved: false },
    { stderrBytes: 179 },
    { notifications: 5 },
    { rpcRequests: 12 },
    { turnStartRequests: 1 },
    { networkCapturePerformed: true },
    { zeroNetworkAttemptsClaimed: true },
  ]) {
    const changed = mutatePublished((value) => {
      Object.assign(value.host, patch);
    });

    assert.throws(
      () => verifyPublishedFacts(changed)
    );
  }

  const standby = mutatePublished((value) => {
    value.doctor.engineReadiness = "COLD_STANDBY";
  });

  assert.throws(
    () => verifyPublishedFacts(standby),
    /A1_PUBLISHED_ENGINE_READINESS/
  );
});

test("A130 正式会话证据必须五个互异且全部关闭", () => {
  const receipt = loadPublishedReceipt();

  assert.equal(
    new Set(
      receipt.projects.map(
        (item) => item.sessionEvidenceSha256
      )
    ).size,
    5
  );

  for (const patch of [
    { opened: 0 },
    { closed: 0 },
    { closed: 2 },
    { nativeMeasured: false },
    { strictPcbPassed: false },
    { schDrc: 1 },
    { pcbDrc: 1 },
    { ratlines: null },
    { support: "L3" },
  ]) {
    const changed = mutatePublished((value) => {
      Object.assign(value.projects[1], patch);
    });

    assert.throws(
      () => verifyPublishedFacts(changed)
    );
  }
});

test("A131 文档事实块与真实回执逐行对账", () => {
  const receipt = loadPublishedReceipt();

  const text = loadAcceptanceDocument();

  validateAcceptanceDocument(text, receipt);

  const facts = disclosureFacts(receipt);

  assert(facts.length > 40);

  assert(
    facts.includes(
      "thirdPartyHostCliRuntimeVerified=true"
    )
  );

  assert(
    facts.includes(
      "interactiveHostGuiApprovalUiVerified=false"
    )
  );

  assert(
    facts.includes(
      "historicalV040ThirdPartyHostExecution=false"
    )
  );
});

test("A132 文档事实篡改、删除及重复块拒绝", () => {
  const receipt = loadPublishedReceipt();

  const source = loadAcceptanceDocument();

  for (const changed of [
    source.replace(
      "selectedOperationCount=6",
      "selectedOperationCount=7"
    ),

    source.replace(
      "treeChecks=60",
      "treeChecks=59"
    ),

    source.replace(
      "durationMs=416554",
      "durationMs=416555"
    ),

    source.replace(
      "websocketFailureObserved=true",
      "websocketFailureObserved=false"
    ),

    source.replace(
      "<!-- A1-FACTS-END -->",
      ""
    ),

    source + "<!-- A1-FACTS-BEGIN -->\n",
  ]) {
    assert.notEqual(changed, source);

    assert.throws(
      () => validateAcceptanceDocument(
        changed,
        receipt
      )
    );
  }
});

test("A133 正文不得删除限制或追加相反声明", () => {
  const receipt = loadPublishedReceipt();

  const source = loadAcceptanceDocument();

  for (const changed of [
    source.replace(
      "未验证交互式 GUI/TUI 审批弹窗",
      "已完成全部人工审批"
    ),

    source.replace(
      "未独立核验供应商计费后台",
      "已独立核验全部账单"
    ),

    source.replace(
      "不是实际 PCB 三方对账",
      "已完成实际 PCB 三方对账"
    ),

    source +
      "\ninteractiveHostGuiApprovalUiVerified=true\n",

    source +
      '\nhardwareRelease="PASS"\n',

    source +
      "\nexternalModelCalls=1\n",

    source +
      "\nzeroNetworkAttemptsClaimed=true\n",
  ]) {
    assert.notEqual(changed, source);

    assert.throws(
      () => validateAcceptanceDocument(
        changed,
        receipt
      )
    );
  }
});

test("A134 正式证据发布入口不得冒充现场执行", () => {
  const result = verifyPublishedEvidence();

  assert.equal(result.verified, true);

  assert.equal(
    result.receiptSha256,
    A1_PIN.sha256
  );

  assert.equal(result.publishedCases, 18);

  assert.equal(result.discoveredTools, 7);

  assert.equal(result.distinctCalledTools, 7);

  assert.equal(result.toolCalls, 10);

  assert.equal(result.publishedInputTreesRecomputed, 3);

  assert.equal(result.sourceTreeChecks, 60);

  assert.equal(result.realHostExecutedByVerification, false);

  assert.equal(result.realEdaExecutedByVerification, false);

  assert.equal(result.newExternalModelCalls, 0);

  assert.equal(result.hardwareRelease, "HOLD");
});

import assert from "node:assert/strict";

import { test } from "node:test";

import {
  parseProductArgs,
} from "../../apps/cli/src/product.ts";

import {
  verifyWidthDelta,
  assertHealthyPoses,
  recomputeControlledCost,
  loadProductCatalog,
  proveHeaderEnvelope,
  independentRejection,
  create,
  statusForInspection,
  supportsMutationRuntime,

  type ObservedTrace,
  type ProductReadback,
  type ProductEvaluation,
  type NativeEvidence,
} from "../../apps/engineering-service/src/index.ts";

import {
  requireMutationRuntime,
} from "../../apps/engineering-service/src/mutation.ts";

import {
  extractRequirementLocks,
  loadPlannerCatalogContext,
  type RequirementLock,
} from "../../apps/runtime/planner.ts";

function line(
  id: string,
  width: number
): ObservedTrace {
  return {
    id,
    width,

    net: "VBUS",

    layer: 1,

    startX: 0,
    startY: 0,

    endX: 100,
    endY: 0,

    locked: false,
  };
}

const hash = "a".repeat(64);
const opId = "op_" + "b".repeat(64);

test("X01 repair 默认预演", () => {
  const f = parseProductArgs([
    "repair",
    "--project", "test.eprj3",
  ]);

  assert.equal(f.dryRun, true);
  assert.equal(f.apply, false);
});

test("X02 migrate 默认预演", () => {
  const f = parseProductArgs([
    "migrate",
    "--project", "test.eprj3",
    "--batch", "5",
    "--out-of-stock", "c2891839",
  ]);

  assert.equal(f.dryRun, true);
  assert.equal(f.batch, 5);

  assert.deepEqual(
    f.outOfStock,
    ["C2891839"]
  );
});

test("X03 apply 缺计划指纹拒绝", () => {
  assert.throws(
    () => parseProductArgs([
      "repair",
      "--project", "test.eprj3",
      "--apply",
    ]),

    /APPLY_REQUIRES_PLAN_SHA256/
  );
});

test("X04 apply 和 dry-run 互斥", () => {
  assert.throws(
    () => parseProductArgs([
      "repair",
      "--project", "test.eprj3",

      "--apply",
      "--dry-run",

      "--plan-sha256", hash,
    ]),

    /APPLY_DRY_RUN_CONFLICT/
  );
});

test("X05 显式 apply 与稳定操作身份", () => {
  const f = parseProductArgs([
    "repair",
    "--project", "test.eprj3",

    "--apply",
    "--plan-sha256", hash,
    "--select", opId,
    "--json",
  ]);

  assert.equal(f.apply, true);
  assert.equal(f.dryRun, false);

  assert.deepEqual(f.selectedOpIds, [opId]);
});

test("X06 重复参数及非法操作集合拒绝", () => {
  assert.throws(
    () => parseProductArgs([
      "repair",
      "--project", "a",
      "--project", "b",
    ])
  );

  assert.throws(
    () => parseProductArgs([
      "repair",
      "--project", "a",

      "--select",
      opId + "," + opId,
    ])
  );

  assert.throws(
    () => parseProductArgs([
      "repair",
      "--project", "a",

      "--select",
      "ECO-001",
    ])
  );
});

test("X07 非法跨命令参数拒绝", () => {
  assert.throws(
    () => parseProductArgs([
      "verify",
      "--project", "a",
      "--apply",
    ])
  );

  assert.throws(
    () => parseProductArgs([
      "doctor",
      "--spec", "hello",
    ])
  );

  assert.throws(
    () => parseProductArgs([
      "create",
      "--project", "a",
    ])
  );
});

test("X08 --llm 三模式与 live 别名", () => {
  for (const mode of [
    "off",
    "replay",
    "live",
  ]) {
    const args = parseProductArgs([
      "audit",
      "--project", "a",
      "--llm=" + mode,
    ]);

    assert.equal(args.llm, mode);
  }

  assert.equal(
    parseProductArgs([
      "audit",
      "--project", "a",
      "--live-llm",
    ]).llm,
    "live"
  );

  assert.throws(
    () => parseProductArgs([
      "audit",
      "--project", "a",
      "--llm=unknown",
    ])
  );
});

test("X09 只允许被授权线段改变宽度", () => {
  const a = [
    line("a", 5.5),
    line("b", 18),
  ];

  const b = [
    line("a", 10),
    line("b", 18),
  ];

  const changed = verifyWidthDelta(
    a,
    b,

    new Map([
      ["a", {
        net: "VBUS",
        targetMil: 10,
      }],
    ])
  );

  assert.deepEqual(changed, ["a"]);
});

test("X10 未选走线被修改必须阻断", () => {
  assert.throws(
    () => verifyWidthDelta(
      [
        line("a", 5.5),
        line("b", 18),
      ],

      [
        line("a", 10),
        line("b", 19),
      ],

      new Map([
        ["a", {
          net: "VBUS",
          targetMil: 10,
        }],
      ])
    ),

    /UNAUTHORIZED_TRACE_CHANGE/
  );
});

test("X11 走线端点漂移必须阻断", () => {
  const old = line("a", 5.5);

  const changed = {
    ...line("a", 10),
    endX: old.endX + 0.001,
  };

  assert.throws(
    () => verifyWidthDelta(
      [old],
      [changed],

      new Map([
        ["a", {
          net: "VBUS",
          targetMil: 10,
        }],
      ])
    ),

    /WIDTH_EDIT_CHANGED_GEOMETRY/
  );
});

test("X12 锁定线段不得视为已授权", () => {
  assert.throws(
    () => verifyWidthDelta(
      [{ ...line("a", 5.5), locked: true }],
      [line("a", 10)],

      new Map([
        ["a", {
          net: "VBUS",
          targetMil: 10,
        }],
      ])
    ),

    /WIDTH_TARGET_IDENTITY/
  );
});

test("X13 零漂移要求拒绝 0.000001 mil 变化", () => {
  const a = {
    pages: [{
      components: [{
        ref: "U1",
        x: 100,
        y: 200,
        rotation: 0,
        mirror: false,
      }],
    }],

    pcbs: [{
      components: [{
        ref: "U1",

        primitiveId: "p",
        uniqueId: "id",

        lcsc: "C2891839",
        mpn: "AMS1117-3.3",

        component: { uuid: "device" },

        footprint: {
          uuid: "fp",
          name: "SOT-223",
        },

        x: 100,
        y: 200,
        rotation: 0,
        layer: 1,
        locked: false,
      }],
    }],
  } as unknown as ProductReadback;

  const b = structuredClone(a);

  assert.equal(
    assertHealthyPoses(
      a,
      b,
      new Set()
    ).maxUntouchedDeltaMil,
    0
  );

  b.pcbs[0]!.components[0]!.x += 0.000001;

  assert.throws(
    () => assertHealthyPoses(
      a,
      b,
      new Set()
    ),

    /PCB_POSE_DRIFT/
  );
});

test("X14 受控供应用量与整单微元独立复算", async () => {
  const catalog = await loadProductCatalog();

  const bom: Record<string, string> = {
    USB1: "C165948",

    U1: "C5446",
    U2: "C529330",
    U3: "C2977777",
    U4: "C2909890",
    U5: "C7519",

    J1: "C2691448",
    LED1: "C72043",

    C1: "C2980800",
    C3: "C2980800",
  };

  for (const [
    refs,
    ,
    target,
  ] of catalog.pricing.groups) {
    for (const ref of refs) {
      bom[ref] = target;
    }
  }

  const cost = recomputeControlledCost(
    bom,
    5,
    catalog
  );

  assert.equal(cost.totalMicro, 271384200);
  assert.equal(cost.smtPadsPerBoard, 86);
  assert.equal(cost.extendedSkuCount, 7);

  assert.equal(cost.quantities.C14663, 25);
  assert.equal(cost.quantities.C5446, 5);
});

test("X15 排针跨度独立数值拒答", () => {
  const proof = proveHeaderEnvelope({
    userText: "test",
    items: [],

    boardSize: {
      widthMm: 8,
      heightMm: 8,
      isUpperBound: true,
      reqId: "board",
    },

    headerConstraints: {
      pinCount: 4,
      pitchMm: 2.54,
      noRotate: true,
      reqId: "header",
    },

    edgeClearanceMm: {
      value: 1,
      reqId: "edge",
    },

    allowedPackages: [],
    requiredMpns: [],

    forbiddenFeatures: [],
    directConnections: [],
  });

  assert(proof);

  assert.equal(
    proof.code,
    "BOARD_ENVELOPE_UNSAT"
  );

  assert(
    Math.abs(proof.actual - 9.62) < 1e-9
  );

  assert.equal(proof.limit, 8);
});

test("X16 允许旋转时不得仅按板宽宣称无解", () => {
  const proof = proveHeaderEnvelope({
    userText: "test",
    items: [],

    boardSize: {
      widthMm: 8,
      heightMm: 20,
      isUpperBound: true,
      reqId: "board",
    },

    headerConstraints: {
      pinCount: 4,
      pitchMm: 2.54,
      noRotate: false,
      reqId: "header",
    },

    edgeClearanceMm: {
      value: 1,
      reqId: "edge",
    },

    allowedPackages: [],
    requiredMpns: [],

    forbiddenFeatures: [],
    directConnections: [],
  });

  assert.equal(proof, null);
});

test("X17 部件不存在时不可凭模型声明物理无解", async () => {
  const context =
    await loadPlannerCatalogContext();

  const locks = extractRequirementLocks(
    "48×36mm USB-C 温湿度采集板",
    context.admitted
  );

  const proof = independentRejection(
    locks,
    context.admitted
  );

  assert.equal(proof, null);
});

test("X18 off 优先级确保物理问题也零建板", async () => {
  const result = await create({
    spec:
      "8×8mm，1×4 2.54mm 排针，" +
      "禁止旋转，距板边1mm。",

    llm: "off",
  });

  assert.equal(result.status, "LLM_REQUIRED");
  assert.equal(result.createdProjects, 0);
  assert.equal(result.modelCalls, 0);
});

test("X19 物理几何冲突在模型调用前完成拒答", async () => {
  const result = await create({
    spec:
      "8×8mm，1×4 2.54mm 排针，" +
      "禁止旋转，距板边1mm。",

    llm: "replay",
  });

  assert.equal(
    result.status,
    "REJECTED_INFEASIBLE"
  );

  assert.equal(result.createdProjects, 0);
  assert.equal(result.modelCalls, 0);
});

test("X20 禁止将非法批量转换成默认值", () => {
  for (const n of [
    "0",
    "-1",
    "1.5",
    "1e3",
    "1000001",
  ]) {
    assert.throws(
      () => parseProductArgs([
        "migrate",
        "--project", "a",
        "--batch", n,
      ])
    );
  }
});

function inspectionGateSample(): ProductEvaluation {
  const zero = {
    state: "MEASURED" as const,
    value: 0,
    reason: null,
  };

  const native: NativeEvidence = {
    schDrc: { ...zero },
    pcbDrc: { ...zero },
    ratlines: { ...zero },

    schWarningsIncluded: true,
    strictPcbPassed: true,

    complete: true,
    passed: true,
  };

  return {
    format: {
      passed: true,
    },

    raw: {
      native,
      documentErrors: [],
      allDocumentsMatched: true,
    },

    inspection: {
      paired: true,
      componentSetsMatched: true,
      connectivityVerified: true,
      geometryVerified: true,

      unknownOrCustom: [],

      unsupportedCopperCount: 0,

      stackup: {
        valid: true,
        copperLayers: 2,
      },
    },

    analysis: {
      contract: {},

      executedRules: [
        "E08_PIN_PAD_MAP",
        "M11_JLC_DFM",
      ],

      findings: [],
      decoupling: [],

      railWidthFindings: [],
      unsupportedFeatures: [],
    },
  } as unknown as ProductEvaluation;
}

test("X21 四层工程不得返回顶层 PASS", () => {
  const e = inspectionGateSample();

  e.inspection.stackup.copperLayers = 4;

  assert.equal(
    statusForInspection(e, "L2"),
    "PARTIAL_SUPPORT"
  );
});

test("X22 未建模铜图元不得返回顶层 PASS", () => {
  const e = inspectionGateSample();

  e.inspection.unsupportedCopperCount = 1;

  assert.equal(
    statusForInspection(e, "L2"),
    "PARTIAL_SUPPORT"
  );
});

test("X23 铜图元枚举未完成不得返回 PASS", () => {
  const e = inspectionGateSample();

  e.inspection.unsupportedCopperCount = null;

  assert.equal(
    statusForInspection(e, "L2"),
    "PARTIAL_SUPPORT"
  );
});

test("X24 E06 已登记但没有测量对象不得放行", () => {
  const e = inspectionGateSample();

  e.analysis.executedRules.push(
    "E06_DECOUPLING_3D"
  );

  assert.equal(
    statusForInspection(e, "L4"),
    "UNMEASURED"
  );
});

test("X25 E06 缺少有效三维距离不得放行", () => {
  const e = inspectionGateSample();

  e.analysis.executedRules.push(
    "E06_DECOUPLING_3D"
  );

  e.analysis.decoupling.push({
    pinRef: "U1.1",
    rail: "3V3",
    capRef: null,

    distanceMm: null,
    limitMm: 3,

    measured: false,
    passed: null,
  });

  assert.equal(
    statusForInspection(e, "L4"),
    "UNMEASURED"
  );
});

test("X26 健康双层板原有通过路径保持", () => {
  const e = inspectionGateSample();

  assert.equal(
    statusForInspection(e, "L4"),
    "PASS"
  );
});

test("X27 单个LED不能证明稳压器必须单颗承担整板电流", async () => {
  const context =
    await loadPlannerCatalogContext();

  const locks: RequirementLock = {
    userText:
      "设计电源板，单个状态LED，" +
      "各支路分别供电，连续输出10A。",

    items: [],

    continuousCurrentMa: {
      value: 10_000,
      reqId: "I",
    },

    requiredMpns: [],
    allowedPackages: [],
    forbiddenFeatures: [],
    directConnections: [],
  };

  assert.equal(
    independentRejection(
      locks,
      context.admitted
    ),
    null
  );
});

test("X28 禁止Buck不能单独证明全部LDO实现无解", async () => {
  const context =
    await loadPlannerCatalogContext();

  const locks: RequirementLock = {
    userText:
      "禁止Buck，连续输出10A，" +
      "多个负载允许独立电源分别供电。",

    items: [],

    continuousCurrentMa: {
      value: 10_000,
      reqId: "I",
    },

    requiredMpns: [],
    allowedPackages: [],

    forbiddenFeatures: [{
      feature: "buck",
      reqId: "NO_BUCK",
      sourceSnippet: "禁止Buck",
    }],

    directConnections: [],
  };

  assert.equal(
    independentRejection(
      locks,
      context.admitted
    ),
    null
  );
});

test("X29 明确锁定单颗稳压器可进行额定电流拒答", async () => {
  const context =
    await loadPlannerCatalogContext();

  const locks: RequirementLock = {
    userText:
      "必须使用单颗AMS1117-3.3连续输出2A",

    items: [],

    continuousCurrentMa: {
      value: 2000,
      reqId: "I",
    },

    requiredMpns: [{
      mpn: "AMS1117-3.3",
      reqId: "REG",
      sourceSnippet: "AMS1117-3.3",
    }],

    allowedPackages: [],
    forbiddenFeatures: [],
    directConnections: [],
  };

  const result = independentRejection(
    locks,
    context.admitted
  );

  assert(result);

  assert.equal(
    result.proof.code,
    "CURRENT_LIMIT"
  );

  assert.equal(
    result.proof.scope,
    "locked_single_regulator_rating"
  );

  assert.equal(result.proof.actual, 2000);

  assert(
    result.proof.actual >
    result.proof.limit
  );
});

test("X30 写入运行环境资格必须由真实版本与模式共同决定", () => {
  assert.equal(
    supportsMutationRuntime(
      "HALF_OFFLINE",
      "JLCEDA Pro 4.1.128.eafc08c8"
    ),
    true
  );

  for (const mode of [
    "OFFLINE",
    "ONLINE",
    "UNKNOWN",
    null,
  ]) {
    assert.equal(
      supportsMutationRuntime(
        mode,
        "JLCEDA Pro 4.1.128.eafc08c8"
      ),
      false
    );
  }

  assert.equal(
    supportsMutationRuntime(
      "HALF_OFFLINE",
      "JLCEDA Pro 4.1.1280"
    ),
    false
  );

  assert.equal(
    supportsMutationRuntime(
      "HALF_OFFLINE",
      "JLCEDA Pro 4.1.129"
    ),
    false
  );
});

test("X31 实际写入入口运行模式读取失败必须阻断", async () => {
  await assert.rejects(
    requireMutationRuntime({
      async queryMode() {
        return {
          ok: false as const,

          error: {
            code: "CLI_ERROR",
            message: "unavailable",
          },
        };
      },

      async getVersionBanner() {
        return "JLCEDA Pro 4.1.128.eafc08c8";
      },
    }),

    /UNSUPPORTED_MUTATION_DOMAIN/
  );
});

test("X32 运行期间切换至ONLINE必须阻断", async () => {
  await assert.rejects(
    requireMutationRuntime({
      async queryMode() {
        return {
          ok: true as const,

          value: {
            mode: "ONLINE" as const,
          },
        };
      },

      async getVersionBanner() {
        return "JLCEDA Pro 4.1.128.eafc08c8";
      },
    }),

    /UNSUPPORTED_MUTATION_DOMAIN/
  );
});

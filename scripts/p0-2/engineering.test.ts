import assert from "node:assert/strict";
import { test } from "node:test";

import {
  collectNativeEvidence,
  formatMeasurement,
  nativeZero,
  measured,
  decideRelease,
  EngineeringRun,
  EXIT_CODES,
  exitCode,
  inspectStackup,
  classifySupport,
  SYSTEM_LIBRARY_UUID,
  validateLoadEnvelope,
  contentHash,
  canonicalJson,
  createBinding,
  issuePlan,
  selectOperations,
  verifyExecutedOperations,
  type OperationDraft,
  type SupportInput,
  type PlanBinding,
  type ReleaseEvidence,
} from "../../apps/engineering-service/src/index.ts";

import type {
  NativePcbCheck,
} from "../../packages/jlc-adapter/src/index.ts";

const TREE = "a".repeat(64);

const nativePcb: NativePcbCheck = {
  state: "passed",
  totalCount: 0,
  failedItems: 0,
  strict: true,
  ratlines: 0,
  violations: [],
  sample: [],
  passed: true,
};

function raw() {
  return {
    schPageUuid: "page-1",
    pcbUuid: "pcb-1",
    schDrcViolations: [],
    nativePcb: structuredClone(nativePcb),
    pcbDrcViolationCount: 0,
    ratlineCount: 0,
  };
}

function cleanNative() {
  return collectNativeEvidence(
    raw(),
    { includeSchWarnings: true }
  );
}

function stack() {
  return {
    unit: "mil",
    totalThickness: 62.206,
    layers: [
      {
        layerId: 1,
        zIndex: 1000,
        layerType: "TOP",
        kind: "copper",
        thickness: 1.379,
      },
      {
        layerId: 361,
        zIndex: 1001,
        layerType: "SUBSTRATE",
        kind: "dielectric",
        thickness: 59.449,
      },
      {
        layerId: 2,
        zIndex: 9000,
        layerType: "BOTTOM",
        kind: "copper",
        thickness: 1.378,
      },
    ],
  };
}

function binding(
  action: "repair" | "migrate" = "repair"
) {
  return createBinding(
    action,
    TREE,
    {
      components: [
        { ref: "U1", lcsc: "C2891839" },
      ],
    },
    { batch: 5 },
    "p02-v1"
  );
}

function envelope() {
  return {
    schemaVersion: "electrical-envelope-v1" as const,
    provenance: "user_confirmed" as const,
    evidenceId: "electrical-01",
    sourceTreeSha256: TREE,
    vinMinMv: 4900,
    vinMaxMv: 5000,
    continuousMa: 75,
    peakMa: 180,
    ambientC: 25,
    outputRangeMv: [3135, 3465] as [number, number],
    loadAbsoluteMaximumMv: 3600,
    enableRequirement: {
      mode: "always_on" as const,
    },
  };
}

function supported(
  b: PlanBinding = binding()
): SupportInput {
  return {
    action: b.action,
    sourceTreeSha256: TREE,
    semanticSha256: b.semanticSha256,

    projectUuid: "b".repeat(64),

    manifestReadable: true,
    streamState: "PASSED",

    boardCount: 1,
    schematicCount: 1,
    sheetCount: 1,
    pcbCount: 1,

    documentsMatched: true,
    liveReadbackComplete: true,

    stackup: stack(),

    components: [
      {
        ref: "U1",
        schLcsc: "C2891839",
        pcbLcsc: "C2891839",
        schMpn: "AMS1117-3.3",
        pcbMpn: "AMS1117-3.3",

        schLibraryUuid: SYSTEM_LIBRARY_UUID,
        pcbLibraryUuid: "b".repeat(64),

        pcbLocked: false,

        catalogMatch: {
          lcsc: "C2891839",
          mpn: "AMS1117-3.3",
          role: "ldo",
          pinMapVerified: true,
          footprintVerified: true,
        },
      },
    ],

    componentSetsMatched: true,
    connectivityVerified: true,

    unsupportedCopperCount: 0,

    observedInterfaces: [],

    executedRules: [
      "E04_POWER_TREE",
      "E05_LDO_STABILITY",
      "P09_CURRENT_CAPACITY",
      "M11_JLC_DFM",
      "S12_BOM_SUPPLY",
    ],

    unsupportedFeatures: [],

    native: cleanNative(),

    qualification: {
      action: b.action,
      strategyId: "unit-test-strategy",
      sourceTreeSha256: TREE,
      semanticSha256: b.semanticSha256,
      requiredRules: [
        "E04_POWER_TREE",
        "E05_LDO_STABILITY",
      ],
      topologyMatched: true,
      geometryVerified: true,
      executionStrategyVerified: true,
      sourceBomMatched: true,
      wholeOrderFeasible: true,
    },

    loadEnvelope: envelope(),
  };
}

function operation(
  key: string,
  target: string
): OperationDraft {
  return {
    key,
    kind: "UPDATE_TRACE_WIDTH",
    targetRef: target,
    ruleKey: "P09_CURRENT_CAPACITY",
    precondition: {
      widthMil: 5.5,
      layer: 1,
    },
    payload: {
      newWidthMil: 18,
      net: target,
    },
    rationale: "restore verified width",
    addressesViolationIds: ["P09-1"],
    reversible: true,
    executable: true,
    writes: ["pcb.trace:" + target],
  };
}

function release(): ReleaseEvidence {
  return {
    originalUnchanged: true,
    sessionsConfirmedClosed: true,
    independentReadback: true,
    formatPassed: true,
    native: cleanNative(),
    deterministicRulesExecuted: true,
    blockingViolations: 0,
    operationPostconditionsPassed: true,
    untouchedPosePassed: true,
    fullDomainCoverage: true,
  };
}

test("E01 缺失原理图不得由空数组推断零 DRC", () => {
  const result = collectNativeEvidence(
    { ...raw(), schPageUuid: null },
    { includeSchWarnings: true }
  );

  assert.equal(result.schDrc.value, null);
  assert.equal(result.schDrc.state, "UNMEASURED");
  assert.equal(result.passed, false);

  assert.match(
    formatMeasurement(result.schDrc),
    /UNMEASURED/
  );
});

test("E02 PCB 缺失与跳过不得变成零", () => {
  const empty = collectNativeEvidence(
    { ...raw(), nativePcb: null },
    { includeSchWarnings: true }
  );

  assert.equal(empty.pcbDrc.value, null);
  assert.equal(empty.ratlines.value, null);

  const skipped = collectNativeEvidence(
    {
      ...raw(),
      nativePcb: {
        ...nativePcb,
        state: "failed",
        totalCount: -1,
        ratlines: -1,
        strict: false,
        passed: false,
      },
    },
    { includeSchWarnings: true }
  );

  assert.equal(skipped.pcbDrc.state, "UNMEASURED");
  assert.equal(skipped.pcbDrc.value, null);
});

test("E03 真机完整零值证据可放行", () => {
  const result = cleanNative();

  assert.equal(result.schDrc.value, 0);
  assert.equal(result.pcbDrc.value, 0);
  assert.equal(result.ratlines.value, 0);

  assert(nativeZero(result));
  assert.equal(formatMeasurement(result.schDrc), "0");
});

test("E04 原生计数矛盾与 failedItems 阻断", () => {
  const a = collectNativeEvidence(
    {
      ...raw(),
      pcbDrcViolationCount: 1,
    },
    { includeSchWarnings: true }
  );

  assert.equal(a.pcbDrc.state, "FAILED");
  assert.equal(a.pcbDrc.value, null);

  const b = collectNativeEvidence(
    {
      ...raw(),
      nativePcb: {
        ...nativePcb,
        failedItems: 1,
      },
    },
    { includeSchWarnings: true }
  );

  assert.equal(b.passed, false);
  assert.equal(b.pcbDrc.value, null);
});

test("E05 未采集 SCH warnings 不得签严格零", () => {
  const n = collectNativeEvidence(
    raw(),
    { includeSchWarnings: false }
  );

  assert.equal(n.schDrc.value, null);
  assert.equal(n.passed, false);
});

test("E06 非法原生数值不得转换为零", () => {
  for (const value of [
    null,
    undefined,
    "",
    false,
    -1,
    NaN,
    Infinity,
    0.5,
  ]) {
    const m = measured(value);

    assert.equal(m.value, null);
    assert.equal(m.state, "FAILED");
  }
});

test("E07 层叠按真实铜中心坐标计算", () => {
  const s = inspectStackup(stack());

  assert.equal(s.valid, true);
  assert.equal(s.copperLayers, 2);

  const zMm = (
    s.conductorZMil["2"]! -
    s.conductorZMil["1"]!
  ) * 0.0254;

  assert(Math.abs(zMm - 1.545) < 0.001);
});

test("E08 无层叠证据和厚度矛盾拒绝", () => {
  assert.equal(inspectStackup(null).valid, false);

  assert.equal(
    inspectStackup({
      ...stack(),
      totalThickness: 100,
    }).valid,
    false
  );

  assert.equal(
    inspectStackup({
      ...stack(),
      unit: "mm",
    }).valid,
    false
  );
});

test("E09 L0 到 L4 各级边界", () => {
  const a = supported();

  assert.equal(
    classifySupport({
      ...a,
      manifestReadable: false,
    }).level,
    "L0"
  );

  assert.equal(
    classifySupport({
      ...a,
      sheetCount: 2,
    }).level,
    "L1"
  );

  assert.equal(
    classifySupport({
      ...a,
      stackup: null,
    }).level,
    "L2"
  );

  const l3 = classifySupport({
    ...a,
    qualification: undefined,
  });

  assert.equal(l3.level, "L3");
  assert.equal(l3.autoMutationAllowed, false);

  const l4 = classifySupport(a);

  assert.equal(l4.level, "L4");
  assert.equal(l4.autoMutationAllowed, true);
});

test("E10 四层铜板只读且如实报告四层", () => {
  const s = stack();

  const multilayer = {
    unit: "mil",
    totalThickness: 62.206,
    layers: [
      s.layers[0]!,
      {
        layerId: 361,
        zIndex: 1100,
        layerType: "SUBSTRATE",
        kind: "dielectric",
        thickness: 10,
      },
      {
        layerId: 15,
        zIndex: 1200,
        layerType: "INNER",
        kind: "copper",
        thickness: 1,
      },
      {
        layerId: 362,
        zIndex: 1300,
        layerType: "SUBSTRATE",
        kind: "dielectric",
        thickness: 37.449,
      },
      {
        layerId: 16,
        zIndex: 1400,
        layerType: "INNER",
        kind: "copper",
        thickness: 1,
      },
      {
        layerId: 363,
        zIndex: 1500,
        layerType: "SUBSTRATE",
        kind: "dielectric",
        thickness: 10,
      },
      s.layers[2]!,
    ],
  };

  const result = classifySupport({
    ...supported(),
    stackup: multilayer,
  });

  assert.equal(result.copperLayers, 4);
  assert.equal(result.level, "L2");
  assert.equal(result.autoMutationAllowed, false);
});

test("E11 未知器件、自定义库、锁定器件禁止自动写入", () => {
  const s = supported();
  const c = s.components[0]!;

  for (const component of [
    { ...c, catalogMatch: null },
    { ...c, schLibraryUuid: "custom" },
    { ...c, pcbLocked: true },
    { ...c, pcbLocked: null },
    { ...c, pcbMpn: "different" },
  ]) {
    assert.equal(
      classifySupport({
        ...s,
        components: [component],
      }).autoMutationAllowed,
      false
    );
  }
});

test("E12 migration 缺少负载包络禁止写入", () => {
  const s = supported(binding("migrate"));

  assert.equal(
    classifySupport({
      ...s,
      loadEnvelope: undefined,
    }).autoMutationAllowed,
    false
  );

  assert.throws(
    () => validateLoadEnvelope(
      { ...envelope(), continuousMa: 181 },
      TREE
    ),
    /CURRENT_OR_AMBIENT/
  );

  assert.throws(
    () => validateLoadEnvelope(
      {
        ...envelope(),
        loadAbsoluteMaximumMv: 3300,
      },
      TREE
    ),
    /OUTPUT_INVALID/
  );

  assert.throws(
    () => validateLoadEnvelope(
      envelope(),
      "f".repeat(64)
    ),
    /PROVENANCE/
  );
});

test("E13 canonical JSON 键序无关", () => {
  assert.equal(
    contentHash({ a: 1, b: 2 }),
    contentHash({ b: 2, a: 1 })
  );

  assert.notEqual(
    contentHash([1, 2]),
    contentHash([2, 1])
  );

  assert.throws(() => canonicalJson(NaN));
  assert.throws(() => canonicalJson({ a: undefined }));
  assert.throws(() => canonicalJson(new Date()));
});

test("E14 opId 不受计划顺序及解释文案影响", () => {
  const a = operation("one", "VBUS");
  const b = operation("two", "GND");

  const first = issuePlan(binding(), [a, b]);

  const second = issuePlan(binding(), [
    {
      ...b,
      rationale: "different explanation",
      addressesViolationIds: ["new-diagnostic"],
    },
    a,
  ]);

  assert.deepEqual(
    first.operations.map((x) => x.opId),
    second.operations.map((x) => x.opId)
  );

  assert.equal(
    first.planSha256,
    second.planSha256
  );
});

test("E15 前置状态改变必须改变 opId", () => {
  const a = operation("one", "VBUS");

  const p = issuePlan(binding(), [a]);

  const q = issuePlan(binding(), [{
    ...a,
    precondition: { widthMil: 6 },
  }]);

  assert.notEqual(
    p.operations[0]!.opId,
    q.operations[0]!.opId
  );
});

test("E16 默认 dryRun 且不授权写入", () => {
  const b = binding();
  const p = issuePlan(b, [operation("a", "VBUS")]);

  const selected = selectOperations(
    p,
    b,
    classifySupport(supported(b))
  );

  assert.equal(selected.dryRun, true);
  assert.equal(selected.authorizedToWrite, false);

  assert.throws(
    () => verifyExecutedOperations(
      selected,
      selected.selectedOpIds
    ),
    /WITHOUT_AUTHORIZATION/
  );
});

test("E17 指定选择仅允许执行选中的 opId", () => {
  const b = binding();

  const p = issuePlan(b, [
    operation("a", "VBUS"),
    operation("b", "GND"),
  ]);

  const id = p.operations[0]!.opId;

  const chosen = selectOperations(
    p,
    b,
    classifySupport(supported(b)),
    {
      dryRun: false,
      expectedPlanSha256: p.planSha256,
      selectedOpIds: [id],
    }
  );

  assert(chosen.authorizedToWrite);
  assert.deepEqual(chosen.selectedOpIds, [id]);

  verifyExecutedOperations(chosen, [id]);

  assert.throws(
    () => verifyExecutedOperations(
      chosen,
      p.operations.map((x) => x.opId)
    ),
    /SET_MISMATCH/
  );
});

test("E18 未知、重复、空选择必须阻断 apply", () => {
  const b = binding();

  const p = issuePlan(b, [operation("a", "VBUS")]);

  const report = classifySupport(supported(b));
  const id = p.operations[0]!.opId;

  for (const ids of [["unknown"], [id, id], []]) {
    assert.throws(
      () => selectOperations(p, b, report, {
        dryRun: false,
        expectedPlanSha256: p.planSha256,
        selectedOpIds: ids,
      })
    );
  }
});

test("E19 缺失依赖与循环依赖必须阻断", () => {
  const b = binding();

  const a = operation("a", "VBUS");
  const c = {
    ...operation("c", "GND"),
    requires: ["a"],
  };

  const p = issuePlan(b, [a, c]);

  const dependent = p.operations.find(
    (op) => op.targetRef === "GND"
  )!;

  assert.throws(
    () => selectOperations(
      p,
      b,
      classifySupport(supported(b)),
      { selectedOpIds: [dependent.opId] }
    ),
    /MISSING_SELECTED_DEPENDENCY/
  );

  assert.throws(
    () => issuePlan(b, [
      { ...a, requires: ["c"] },
      c,
    ]),
    /CYCLIC_OPERATION/
  );
});

test("E20 写集合重叠禁止执行", () => {
  const b = binding();

  const p = issuePlan(b, [
    operation("a", "VBUS"),
    {
      ...operation("b", "GND"),
      writes: ["pcb.trace:VBUS"],
    },
  ]);

  assert.throws(
    () => selectOperations(
      p,
      b,
      classifySupport(supported(b))
    ),
    /OVERLAPPING_ECO_WRITE/
  );
});

test("E21 计划过期与缺失确认哈希必须阻断", () => {
  const b = binding();

  const p = issuePlan(b, [operation("a", "VBUS")]);

  const report = classifySupport(supported(b));

  assert.throws(
    () => selectOperations(
      p,
      { ...b, semanticSha256: "0".repeat(64) },
      report
    ),
    /STALE_PLAN_BINDING/
  );

  assert.throws(
    () => selectOperations(
      p,
      b,
      report,
      { dryRun: false }
    ),
    /STALE_OR_MISSING/
  );
});

test("E22 反序列化计划和伪造支持报告不得直接执行", () => {
  const b = binding();
  const p = issuePlan(b, [operation("a", "VBUS")]);
  const report = classifySupport(supported(b));

  assert.throws(
    () => selectOperations(
      structuredClone(p),
      b,
      report
    ),
    /REGENERATED_BY_SERVICE/
  );

  assert.throws(
    () => selectOperations(
      p,
      b,
      structuredClone(report)
    ),
    /REGENERATED_BY_SERVICE/
  );
});

test("E23 整单迁移不能截取未经重算的子集", () => {
  const b = binding("migrate");

  const p = issuePlan(b, [
    operation("a", "VBUS"),
    operation("b", "GND"),
  ]);

  const report = classifySupport(supported(b));

  const ids = [p.operations[0]!.opId];

  const preview = selectOperations(
    p,
    b,
    report,
    { selectedOpIds: ids }
  );

  assert(
    preview.blockedReasons.includes(
      "WHOLE_ORDER_REPLAN_REQUIRED"
    )
  );

  assert.throws(
    () => selectOperations(p, b, report, {
      dryRun: false,
      selectedOpIds: ids,
      expectedPlanSha256: p.planSha256,
    }),
    /WHOLE_ORDER_REPLAN_REQUIRED/
  );
});

test("E24 原子组必须完整选择", () => {
  const b = binding();

  const p = issuePlan(b, [
    {
      ...operation("a", "VBUS"),
      atomicGroup: "pair",
    },
    {
      ...operation("b", "GND"),
      atomicGroup: "pair",
    },
  ]);

  assert.throws(
    () => selectOperations(
      p,
      b,
      classifySupport(supported(b)),
      {
        selectedOpIds: [p.operations[0]!.opId],
      }
    ),
    /INCOMPLETE_ATOMIC_GROUP/
  );
});

test("E25 工程状态机不得提前 PASS", () => {
  const run = new EngineeringRun();

  assert.throws(() => run.finish("PASS", release()));

  run.advance("PREFLIGHT");
  run.advance("OBSERVED");
  run.advance("VERIFYING");

  assert.throws(
    () => run.finish("PASS", {
      ...release(),
      independentReadback: false,
    }),
    /WITHOUT_RELEASE_EVIDENCE/
  );

  run.finish("PASS", release());

  assert.equal(run.status, "PASS");

  assert.throws(() => run.advance("PLANNED"));
  assert.throws(() => run.finish("BLOCKED"));
});

test("E26 原工程、会话及未测优先级", () => {
  const good = release();

  assert.equal(decideRelease(good), "PASS");

  assert.equal(
    decideRelease({
      ...good,
      originalUnchanged: false,
      sessionsConfirmedClosed: false,
    }),
    "ORIGINAL_CHANGED"
  );

  assert.equal(
    decideRelease({
      ...good,
      sessionsConfirmedClosed: false,
    }),
    "SESSION_UNCONFIRMED"
  );

  assert.equal(
    decideRelease({
      ...good,
      formatPassed: null,
    }),
    "UNMEASURED"
  );

  assert.equal(
    decideRelease({
      ...good,
      fullDomainCoverage: false,
    }),
    "PARTIAL_SUPPORT"
  );

  assert.equal(
    decideRelease({
      ...good,
      blockingViolations: 1,
    }),
    "BLOCKED"
  );
});

test("E27 退出码稳定且错误状态全部非零", () => {
  assert.equal(exitCode("PASS"), 0);
  assert.equal(exitCode("DRY_RUN"), 0);
  assert.equal(exitCode("LLM_REQUIRED"), 6);
  assert.equal(exitCode("ORIGINAL_CHANGED"), 24);

  const successes = new Set([
    "READY",
    "PASS",
    "DRY_RUN",
    "NO_CHANGE",
  ]);

  for (const [status, code] of Object.entries(EXIT_CODES)) {
    assert.equal(code === 0, successes.has(status));
  }
});

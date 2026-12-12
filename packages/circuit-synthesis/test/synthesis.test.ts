import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_B01_NATURAL_LANGUAGE_SPEC,
  compileIntentToContract,
  parseNaturalLanguageSpec,
} from "../../intent-compiler/src/index.ts";
import {
  classifyStrictFormatPayload,
  isFormatValidatePassed,
  LcedaCliAdapter,
  READ_FINITE_STATE_JS_FN,
  READ_NATIVE_PCB_CHECK_JS_FN,
  verifyStrictNativePcb,
} from "../../jlc-adapter/src/index.ts";
import {
  buildSynthesisPlanFromContract,
  HEADLESS_PHASE2_HELPERS_JS,
  SynthesisConvergenceError,
  synthesizeBoardWithRetry,
} from "../src/index.ts";

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...callArgs: unknown[]) => Promise<unknown>;

test("buildSynthesisPlanFromContract compiles 48x36mm board, 4 non-NRST decoupling snaps, IPC-2221 power classes, and topology routingProfile", () => {
  const spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC);
  const contract = compileIntentToContract(spec);
  const plan = buildSynthesisPlanFromContract(contract, {
    projectSlug: "vb-b01-unit-test",
    targetWidthMm: spec.targetWidthMm,
    targetHeightMm: spec.targetHeightMm,
  });

  assert.equal(plan.boardWidthMm, 48);
  assert.equal(plan.boardHeightMm, 36);
  assert.equal(plan.routingProfile, "completion");
  assert.ok(Math.abs(plan.boardWidthMil - 1889.764) < 0.01);
  assert.ok(Math.abs(plan.boardHeightMil - 1417.323) < 0.01);
  assert.equal(plan.schematicSlots.length, 21);
  assert.equal(plan.pcbSlots.length, 21);

  // Non-USB board selects ultra_fast primary profile (with automatic completion fallback)
  const nonUsbContract = {
    ...contract,
    components: contract.components.filter(
      (c) =>
        c.role !== "usb_c_receptacle" &&
        c.role !== "esd_diode" &&
        c.lcscPartNumber.required?.trim().toUpperCase() !== "C165948"
    ),
  };
  const nonUsbPlan = buildSynthesisPlanFromContract(nonUsbContract, {
    projectSlug: "vb-non-usb-unit-test",
    targetWidthMm: 48,
    targetHeightMm: 36,
  });
  assert.equal(nonUsbPlan.routingProfile, "ultra_fast");

  // All 4 IC supply pins receive automatic pad-relative decoupling snaps, and zero snaps use NRST filter caps
  assert.equal(plan.decouplingSnaps.length, 4);
  const uniqueCaps = new Set(plan.decouplingSnaps.map((s) => s.capDesignator));
  assert.equal(uniqueCaps.size, 4);
  const compByDes = new Map(contract.components.map((c) => [c.designator, c]));
  for (const snap of plan.decouplingSnaps) {
    const cap = compByDes.get(snap.capDesignator);
    assert.ok(cap, `Missing paired cap ${snap.capDesignator}`);
    const nets = cap.pins.map((p) => p.connectedNet.required ?? "");
    assert.ok(
      !nets.some((n) => /NRST|RESET/i.test(n)),
      `Expected decoupling snap not to use NRST capacitor (${snap.capDesignator})`
    );
  }

  // Power net classes enforce >=18mil on VBUS and >=15mil on 3V3 with 8mil pad escape neck
  const vbusCls = plan.routeClasses.find((c) => c.nets.includes("VBUS"));
  const v33Cls = plan.routeClasses.find((c) => c.nets.includes("3V3"));
  assert.ok(vbusCls && vbusCls.width >= 18 && vbusCls.neck === 8);
  assert.ok(v33Cls && v33Cls.width >= 15 && v33Cls.neck === 8);
  assert.ok((plan.requiredPowerWidthsMil["VBUS"] ?? 0) >= 1);
  assert.ok((plan.requiredPowerWidthsMil["3V3"] ?? 0) >= 1);
});

test("isFormatValidatePassed and verifyStrictNativePcb reject false-pass envelopes and incomplete DRC", () => {
  assert.equal(
    isFormatValidatePassed({
      ok: true,
      value: { ok: false, summary: { error: 2, warning: 0, info: 0 } },
    }),
    false,
    "Corrupt stream with outer ok:true and inner value.ok:false must fail"
  );
  assert.equal(
    isFormatValidatePassed({
      ok: true,
      value: { ok: true, summary: { error: 0, warning: 2, info: 1 } },
    }),
    true
  );

  assert.equal(
    verifyStrictNativePcb({
      state: "passed",
      totalCount: 0,
      failedItems: 0,
      strict: true,
      ratlines: 0,
      violations: [],
      sample: [],
      passed: true,
    }),
    true
  );
  assert.equal(
    verifyStrictNativePcb({
      state: "failed",
      totalCount: 4,
      failedItems: 0,
      strict: false,
      ratlines: 0,
      violations: [{ ruleName: "copperThickness1oz" }],
      sample: [{ ruleName: "copperThickness1oz" }],
      passed: false,
    }),
    false
  );

  const err = new SynthesisConvergenceError("vb-test", [
    { variant: "v0", projectSlug: "vb-test-v0", status: "unconverged" },
  ]);
  assert.equal(err.attempts.length, 1);
  assert.match(err.message, /vb-test/);
});

test("Mock Regression 1: persistently undefined job status triggers cancel, throws AUTO_ROUTE_CANCEL_UNCONFIRMED, and halts variant retry", async () => {
  let startCalls = 0;
  let cancelCalls = 0;
  let clearCalls = 0;
  let fakeNow = 1_000_000;
  const origNow = Date.now;
  Date.now = () => fakeNow;
  try {
    const fn = new AsyncFunction(
      "pcbDoc",
      "lineApi",
      "viaApi",
      "waitMs",
      "readNativePcbCheck",
      `
      ${HEADLESS_PHASE2_HELPERS_JS}
      return runDualEngineProfileLoop(pcbDoc, lineApi, viaApi, 'ultra_fast', [], { '3V3': 4 });
      `
    );

    const mockPcbDoc = {
      startAutoRouting: async () => {
        startCalls += 1;
        return { jobId: "job-lost-1" };
      },
      getAutoJobStatus: async () => undefined,
      cancelAutoJob: async () => {
        cancelCalls += 1;
        return true;
      },
      clearRouting: async () => {
        clearCalls += 1;
      },
    };
    const mockWaitMs = async (ms: number) => {
      fakeNow += ms;
    };

    await assert.rejects(
      () =>
        fn(
          mockPcbDoc,
          { getAll: async () => [] },
          { getAll: async () => [] },
          mockWaitMs,
          async () => ({ passed: true })
        ),
      /AUTO_ROUTE_CANCEL_UNCONFIRMED/
    );
    assert.equal(startCalls, 1, "Must NOT enter next profile C after unconfirmed cancel");
    assert.equal(cancelCalls, 1);
    assert.equal(clearCalls, 0);
  } finally {
    Date.now = origNow;
  }

  // Also verify synthesizeBoardWithRetry immediately rethrows without trying v1 or v2
  const spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC);
  const contract = compileIntentToContract(spec);
  let variantSessionsOpened = 0;
  const mockAdapter = {
    withHeadlessSession: async <T>(cb: (sid: string) => Promise<T>): Promise<T> => {
      variantSessionsOpened += 1;
      return cb("mock-sid");
    },
    invokeCode: async () => ({
      ok: false as const,
      error: {
        code: "INVOKE_ERR",
        message: "AUTO_ROUTE_CANCEL_UNCONFIRMED: jobId=job-lost-1",
      },
    }),
  } as unknown as LcedaCliAdapter;

  await assert.rejects(
    () =>
      synthesizeBoardWithRetry(mockAdapter, contract, {
        projectSlug: "vb-halt-test",
        targetWidthMm: 48,
        targetHeightMm: 36,
      }),
    /AUTO_ROUTE_CANCEL_UNCONFIRMED/
  );
  assert.equal(variantSessionsOpened, 1, "Must NOT continue to v1/v2 when background job cancel is unconfirmed");
});

test("Mock Regression 2: profile A passing native DRC but failing power trace width must clear copper and continue to profile C", async () => {
  const startedOptimizations: number[] = [];
  let clearCalls = 0;
  let currentWidth = 3.5; // Profile A routes 3.5mil (< required 6mil); Profile C routes 12mil (>= 6mil)

  const fn = new AsyncFunction(
    "pcbDoc",
    "lineApi",
    "viaApi",
    "waitMs",
    "readNativePcbCheck",
    `
    ${HEADLESS_PHASE2_HELPERS_JS}
    return runDualEngineProfileLoop(pcbDoc, lineApi, viaApi, 'ultra_fast', [], { '3V3': 6 });
    `
  );

  let linesCleared = false;
  const mockPcbDoc = {
    startAutoRouting: async (props: { optimization: number }) => {
      startedOptimizations.push(props.optimization);
      linesCleared = false;
      currentWidth = props.optimization === 2 ? 3.5 : 12.0;
      return { jobId: `job-${props.optimization}` };
    },
    getAutoJobStatus: async () => ({ state: "completed" }),
    cancelAutoJob: async () => true,
    clearRouting: async () => {
      clearCalls += 1;
      linesCleared = true;
      return true;
    },
  };
  const mockLineApi = {
    getAll: async () =>
      linesCleared
        ? [
            // Non-copper silkscreen line on layer 3 must NOT falsely fail clearRouting check (P1-2)
            {
              getState_Net: () => "",
              getState_Layer: () => 3,
              getState_LineWidth: () => 6,
            },
          ]
        : [
            {
              getState_Net: () => "3V3",
              getState_Layer: () => 1,
              getState_LineWidth: () => currentWidth,
            },
          ],
  };

  const res = (await fn(
    mockPcbDoc,
    mockLineApi,
    { getAll: async () => [] },
    async () => {},
    async () => ({
      state: "passed",
      totalCount: 0,
      failedItems: 0,
      strict: true,
      ratlines: 0,
      violations: [],
      sample: [],
      passed: true,
    })
  )) as { engineUsed: string; postRoutePowerTraces: Array<{ width: number }> };

  assert.deepEqual(startedOptimizations, [2, 1], "Must run A (opt=2) then fallback to C (opt=1)");
  assert.equal(clearCalls, 1);
  assert.equal(res.engineUsed, "completion");
  assert.equal(res.postRoutePowerTraces[0]?.width, 12);
});

test("Mock Regression 4: post-snap capacitor with valid XY but wrong rotation or E06 > limit must fail", async () => {
  const fn = new AsyncFunction(
    "postSnapComponents",
    "capMap",
    "decouplingSnaps",
    `
    ${HEADLESS_PHASE2_HELPERS_JS}
    return verifyPostSnapPoseAndE06InJs(postSnapComponents, capMap, decouplingSnaps);
    `
  );

  // Case 4a: XY exact, rotation off by 90 deg -> DECOUPLING_POSE_MISMATCH
  await assert.rejects(
    () =>
      fn(
        {
          IC_A: { x: 500, y: 500, rotation: 0, layer: 1, pads: [{ padNumber: "1", net: "3V3", x: 500, y: 500 }] },
          CAP_A: { x: 550, y: 500, rotation: 0, layer: 1, pads: [{ padNumber: "1", net: "3V3", x: 550, y: 500 }] },
        },
        { CAP_A: { designator: "CAP_A", xMil: 550, yMil: 500, rotationDeg: 90 } },
        [{ capDesignator: "CAP_A", icDesignator: "IC_A", icPowerPadNumber: "1", capPowerPadNumber: "1", maxE06Mm: 2.4 }]
      ),
    /DECOUPLING_POSE_MISMATCH/
  );

  // Case 4b: XY and rotation exact (-90 === 270 mod 360), but actual pad-to-pad distance is 130 mil (3.302mm > 2.4mm) -> E06_READBACK_MISMATCH
  await assert.rejects(
    () =>
      fn(
        {
          IC_A: { x: 500, y: 500, rotation: 0, layer: 1, pads: [{ padNumber: "1", net: "3V3", x: 500, y: 500 }] },
          CAP_A: { x: 550, y: 500, rotation: -90, layer: 1, pads: [{ padNumber: "1", net: "3V3", x: 630, y: 500 }] },
        },
        { CAP_A: { designator: "CAP_A", xMil: 550, yMil: 500, rotationDeg: 270 } },
        [{ capDesignator: "CAP_A", icDesignator: "IC_A", icPowerPadNumber: "1", capPowerPadNumber: "1", maxE06Mm: 2.4 }]
      ),
    /E06_READBACK_MISMATCH/
  );
});

test("Mock Regression 5: complete passed DRC with invalid ratline total must throw", async () => {
  const fn = new AsyncFunction(
    "eda",
    "waitMs",
    `
    ${READ_NATIVE_PCB_CHECK_JS_FN}
    return readNativePcbCheck();
    `
  );

  const makeMockEda = (ratlinesResp: unknown) => ({
    pcb_Drc: {
      checkDetailed: async () => ({
        state: "passed",
        totalCount: 0,
        failedItems: 0,
        violations: [],
      }),
      check: async () => true,
    },
    pcb_Document: {
      getRatlines: async () => ratlinesResp,
    },
  });

  // Negative total
  await assert.rejects(
    () => fn(makeMockEda({ items: [], hasMore: false, total: -1 }), async () => {}),
    /RATLINES_TOTAL_INVALID/
  );
  // Fractional total
  await assert.rejects(
    () => fn(makeMockEda({ items: [], hasMore: false, total: 1.5 }), async () => {}),
    /RATLINES_TOTAL_INVALID/
  );
  // Contradictory total vs items when hasMore=false
  await assert.rejects(
    () => fn(makeMockEda({ items: [], hasMore: false, total: 2 }), async () => {}),
    /RATLINES_INCOMPLETE/
  );
  // Empty first page with hasMore=true (without total) must NOT fall through to rats=0
  await assert.rejects(
    () =>
      fn(
        makeMockEda({ items: [], hasMore: true, nextCursor: "cur-2" }),
        async () => {}
      ),
    /RATLINES_EMPTY_INTERMEDIATE_PAGE/
  );

  // Strict readFiniteState must reject null / '' / false that Number(...) would coerce to 0
  const readFn = new AsyncFunction(
    "obj",
    "getter",
    "label",
    `
    ${READ_FINITE_STATE_JS_FN}
    return readFiniteState(obj, getter, label);
    `
  );
  await assert.rejects(
    () => readFn({ getState_X: () => null }, "getState_X", "PAD.x"),
    /GEOMETRY_VALUE_INVALID: PAD\.x value=null/
  );
  await assert.rejects(
    () => readFn({ getState_X: () => "" }, "getState_X", "PAD.x"),
    /GEOMETRY_VALUE_INVALID/
  );
  await assert.rejects(
    () => readFn({ getState_X: () => false }, "getState_X", "PAD.x"),
    /GEOMETRY_VALUE_INVALID/
  );
  assert.equal(await readFn({ getState_X: () => 125.5 }, "getState_X", "PAD.x"), 125.5);
});

test("Mock Regression 6: getAutoJobStatus or cancelAutoJob throwing during polling triggers cancel flow and throws AUTO_ROUTE_CANCEL_UNCONFIRMED if unconfirmed", async () => {
  let fakeNow = 5_000_000;
  const origNow = Date.now;
  Date.now = () => fakeNow;
  try {
    const fn = new AsyncFunction(
      "pcbDoc",
      "waitMs",
      `
      ${HEADLESS_PHASE2_HELPERS_JS}
      return runBoundedAutoRouteJob(pcbDoc, { optimization: 1 }, 60);
      `
    );

    let cancelCalls = 0;
    const throwingPcbDoc = {
      startAutoRouting: async () => ({ jobId: "job-throw-1" }),
      getAutoJobStatus: async () => {
        throw new Error("IPC_CHANNEL_DISCONNECTED");
      },
      cancelAutoJob: async () => {
        cancelCalls += 1;
        throw new Error("CANCEL_IPC_ERROR");
      },
    };
    const mockWaitMs = async (ms: number) => {
      fakeNow += ms;
    };

    await assert.rejects(
      () => fn(throwingPcbDoc, mockWaitMs),
      /AUTO_ROUTE_CANCEL_UNCONFIRMED: jobId=job-throw-1 reason=poll_error:.*IPC_CHANNEL_DISCONNECTED/
    );
    assert.equal(cancelCalls, 1);

    // Also verify classifyStrictFormatPayload distinguishes strict_clean vs native_style_compat vs structural ATTR failure
    const cleanEpcb = classifyStrictFormatPayload("PCB1.epcb2", {
      ok: true,
      value: { ok: true, summary: { error: 0 }, problems: [] },
    });
    assert.deepEqual(cleanEpcb, {
      passed: true,
      mode: "strict_clean",
      exemptedAttrStyleCount: 0,
    });

    const styleCompatEsch = classifyStrictFormatPayload(
      "P1.esch2",
      {
        ok: true,
        value: {
          ok: false,
          summary: { error: 2 },
          problems: [
            { severity: "error", code: "SCHEMA_REQUIRED", docType: "SCH_PAGE", type: "ATTR", field: "keyVisible" },
            { severity: "error", code: "SCHEMA_REQUIRED", docType: "SCH_PAGE", type: "ATTR", field: "fontWeight" },
          ],
        },
      },
      { ok: true, value: { ok: true, summary: { error: 0 }, problems: [] } }
    );
    assert.deepEqual(styleCompatEsch, {
      passed: true,
      mode: "native_style_compat",
      exemptedAttrStyleCount: 2,
    });

    const structuralAttrFail = classifyStrictFormatPayload(
      "P1.esch2",
      {
        ok: true,
        value: {
          ok: false,
          summary: { error: 1 },
          problems: [
            { severity: "error", code: "SCHEMA_REQUIRED", docType: "SCH_PAGE", type: "ATTR", field: "parentId" },
          ],
        },
      },
      { ok: true, value: { ok: true, summary: { error: 0 }, problems: [] } }
    );
    assert.equal(structuralAttrFail.passed, false, "Missing structural ATTR field 'parentId' must NEVER be exempted");
    assert.equal(structuralAttrFail.mode, "failed");
  } finally {
    Date.now = origNow;
  }
});

test("Mock Regression 7: PCB UI compatibility requires exact signatures", () => {
  const errors = [
    ["PREFERENCE", "preferenceConfig", "PREFERENCE"],
    ["PRIMITIVE", "display", '["PRIMITIVE","DRC",0]'],
    ["PRIMITIVE", "display", '["PRIMITIVE","PROHIBITEDREGION",0]'],
    ["PRIMITIVE", "display", '["PRIMITIVE","PARTITION",0]'],
  ].map(([type, field, id]) => ({
    severity: "error",
    code: "SCHEMA_REQUIRED",
    docType: "PCB",
    type,
    field,
    id,
  }));

  const check = (
    problems: unknown[],
    count = problems.length,
    clean = true,
    file = "PCB1.epcb2"
  ) =>
    classifyStrictFormatPayload(
      file,
      { ok: true, value: { ok: false, summary: { error: count }, problems } },
      {
        ok: true,
        value: {
          ok: clean,
          summary: { error: clean ? 0 : 1, warning: 4 },
        },
      }
    );

  assert.deepEqual(check([...errors].reverse()), {
    passed: true,
    mode: "native_pcb_ui_compat",
    exemptedAttrStyleCount: 0,
    exemptedPcbUiCount: 4,
  });
  assert.equal(check(errors.slice(1)).passed, false);
  assert.equal(check([...errors.slice(1), errors[1]]).passed, false);
  assert.equal(check(errors, 5).passed, false);
  assert.equal(check(errors, 4, false).passed, false);
  assert.equal(check(errors, 4, true, "P1.esch2").passed, false);

  for (const type of [
    "COMPONENT",
    "PAD",
    "LINE",
    "VIA",
    "NET",
    "POLYLINE",
    "COPPER",
    "RULE",
  ]) {
    assert.equal(
      check([...errors.slice(0, 3), { ...errors[3], type }]).passed,
      false
    );
  }

  for (const patch of [
    { id: '["PRIMITIVE","DRC",1]' },
    { field: "netName" },
    { code: "REF_INVALID" },
    { docType: "FOOTPRINT" },
  ]) {
    assert.equal(
      check([...errors.slice(0, 3), { ...errors[3], ...patch }]).passed,
      false
    );
  }
});

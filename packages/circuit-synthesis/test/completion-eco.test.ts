import test from "node:test";
import assert from "node:assert/strict";

import {
  COMPLETION_ECO_HELPERS_JS,
} from "../src/completion-eco.ts";
import { isTransientReadinessError } from "../src/execute.ts";

import {
  auditFixedPlacements,
  requireExactOperations,
} from "../../../benchmarks/shared/physical-gates.ts";

import type {
  HardwareContractDocument,
  EcoOperation,
} from "../../contract-ir/src/index.ts";

function mockWidthEngine(rejectAbove: number, failRestore = false) {
  let width = 10;
  let saved = width, open = false;

  const line = {
    getState_PrimitiveId: () => "trace-1",
    getState_Net: () => "VBUS",
    getState_Layer: () => 1,
    getState_LineWidth: () => width,
    getState_StartX: () => 0,
    getState_StartY: () => 0,
    getState_EndX: () => 200,
    getState_EndY: () => 0,
  };

  const eda = {
    pcb_PrimitiveLine: {
      getAll: async () => [line],
      get: async () => line,
      modify: async (_id: string, property: { lineWidth: number }) => {
        if (failRestore && property.lineWidth === 10 && width === 20) {
          throw new Error("restore rejected");
        }
        width = property.lineWidth;
        return line;
      },
    },

    pcb_Drc: {
      checkDetailed: async () => (assert.equal(open, false), {
        state: width > rejectAbove ? "failed" : "passed",
        totalCount: width > rejectAbove ? 1 : 0,
        failedItems: 0,
        violations: width > rejectAbove ? [{ type: "clearance" }] : [],
      }),
      check: async () => width <= rejectAbove,
    },

    pcb_Document: {
      getRatlines: async () => ({
        items: [],
        total: 0,
        hasMore: false,
      }),
      beginCommandGroup: async () => { assert.equal(open, false); open = true; saved = width; return { groupId: "g" }; },
      commitCommandGroup: async () => { assert.equal(open, true); open = false; return true; },
      rollbackCommandGroup: async () => { assert.equal(open, true); open = false; width = saved; return true; },
      undoLastCommandGroup: async () => { assert.equal(open, false); if (failRestore) return false; width = saved; return true; },
    },
  };

  const factory = new Function(
    "eda",
    `
      async function waitMs() {}
      ${COMPLETION_ECO_HELPERS_JS}
      return { applyRailPolicy };
    `
  );

  const helpers = factory(eda) as {
    applyRailPolicy: (policy: {
      net: string;
      targetMil: number;
      minimumMil: number;
      forceWidthMil?: number;
      verifyOnly?: boolean;
    }) => Promise<{
      measuredMinimumMil: number;
      rollbackSegments: number;
      widenedSegments: number;
      targetReached: boolean;
      verifyOnly: boolean;
    }>;
  };

  return { ...helpers, getWidth: () => width };
}

test("native clearance conflict restores the original width", async () => {
  const engine = mockWidthEngine(12);

  const result = await engine.applyRailPolicy({
    net: "VBUS",
    targetMil: 20,
    minimumMil: 10,
  });

  assert.equal(engine.getWidth(), 10);
  assert.equal(result.rollbackSegments, 1);
  assert.equal(result.widenedSegments, 0);
  assert.equal(result.targetReached, false);
});

test("legal 20mil widening is retained", async () => {
  const engine = mockWidthEngine(25);

  const result = await engine.applyRailPolicy({
    net: "VBUS",
    targetMil: 20,
    minimumMil: 10,
  });

  assert.equal(engine.getWidth(), 20);
  assert.equal(result.widenedSegments, 1);
  assert.equal(result.targetReached, true);
});

test("failed width rollback is fatal", async () => {
  const engine = mockWidthEngine(12, true);

  await assert.rejects(
    engine.applyRailPolicy({
      net: "VBUS",
      targetMil: 20,
      minimumMil: 10,
    }),
    /WIDTH_ROLLBACK_FAILED/
  );
});

test("explicit fault injection really modifies physical copper", async () => {
  const engine = mockWidthEngine(25);

  const result = await engine.applyRailPolicy({
    net: "VBUS",
    targetMil: 5.5,
    minimumMil: 5.5,
    forceWidthMil: 5.5,
  });

  assert.equal(engine.getWidth(), 5.5);
  assert.equal(result.measuredMinimumMil, 5.5);
});

function placementFixture(): HardwareContractDocument {
  return {
    schemaVersion: "0.1.0",
    projectName: "placement-test",
    mode: "diagnosis_eco",
    boardConstraints: { layers: 2, copperWeightOz: 1 },
    powerRails: [],
    interfaces: [],
    components: [{
      designator: "U1",
      role: "ldo",
      mpn: { observed: "LDO", evidence: [] },
      lcscPartNumber: { observed: "C2891839", evidence: [] },
      footprintName: { observed: "SOT-223", evidence: [] },
      valueText: { observed: "3.3V", evidence: [] },
      pins: [],
      pcbPlacement: {
        xMil: 0,
        yMil: 0,
        rotationDeg: 0,
        layerId: 1,
        pads: [],
      },
    }],
    violations: [],
    proposedEcoPlan: [],
  };
}

test("locality audit rejects 0.01mil, rotation and layer changes", async () => {
  const before = placementFixture();
  const after = structuredClone(before);
  const p = after.components[0]!.pcbPlacement!;

  p.xMil = 0.009;
  assert.equal(
    auditFixedPlacements(before, after, ["U1"]).untouchedZeroMoveCount,
    1
  );

  p.xMil = 0.01;
  assert.throws(() => auditFixedPlacements(before, after, ["U1"]));

  p.xMil = 0;
  p.rotationDeg = 90;
  assert.throws(() => auditFixedPlacements(before, after, ["U1"]));

  p.rotationDeg = 0;
  p.layerId = 2;
  assert.throws(() => auditFixedPlacements(before, after, ["U1"]));
});

test("ECO operation receipts cannot omit or duplicate an approved ID", () => {
  const ops: EcoOperation[] = ["A", "B"].map((opId) => ({
    opId,
    kind: "UPDATE_TRACE_WIDTH",
    targetRef: opId,
    rationale: "test",
    reversible: true,
    addressesViolationIds: [],
    payload: {},
  }));

  assert.doesNotThrow(() => requireExactOperations(ops, ["B", "A"], 2));
  assert.throws(() => requireExactOperations(ops, ["A"], 2));
  assert.throws(() => requireExactOperations(ops, ["A", "A"], 2));
  assert.throws(() => requireExactOperations(ops, ["A", "C"], 2));
});

test("width DRC requires two consecutive clean observations", async () => {
  const run = new Function("probe", `
    async function waitMs() {}
    ${COMPLETION_ECO_HELPERS_JS}
    readNativePcbCheck = probe;
    return readSettledWidthCheck();
  `);
  const sequence = [true, false, true, true];
  const result = await run(async () => ({ passed: sequence.shift() }));
  assert.equal(result.stable, true);
  assert.equal(sequence.length, 0);
  const dirty = await run(async () => ({ passed: false }));
  assert.equal(dirty.stable, false);
  await assert.rejects(run(async () => {
    throw new Error("PCB_DRC_INCOMPLETE");
  }), /PCB_DRC_INCOMPLETE/);
});

test("verify-only never widens compliant copper", async () => {
  const e = mockWidthEngine(25);
  const r = await e.applyRailPolicy({ net: "VBUS", minimumMil: 5, targetMil: 20, verifyOnly: true });
  assert.equal(e.getWidth(), 10); assert.equal(r.widenedSegments, 0); assert.equal(r.targetReached, false);
});

test("same-variant retry excludes lifecycle and physical failures", () => {
  const retry = isTransientReadinessError;
  assert.equal(retry("Failed to open headless JLCEDA session: NOT_READY"), true);
  assert.equal(retry("Circuit synthesis phase 1 failed: SCH_CREATE_FAILED: U1"), true);
  assert.equal(retry("Circuit synthesis phase 2a (snap/readback) failed: NOT_READY"), true);
  assert.equal(retry("Circuit synthesis phase 2b (route/drc) failed: NOT_READY"), false);
  assert.equal(retry("Circuit synthesis phase 1 failed: INVALID_PARAM"), false);
  for (const msg of ["AUTO_ROUTE_NO_JOB_ID", "AUTO_ROUTE_CANCEL_UNCONFIRMED",
    "AUTO_ROUTE_START_UNCONFIRMED", "lceda-pro CLI timed out"]) {
    assert.equal(retry("Circuit synthesis phase 1 failed: NOT_READY " + msg), false);
  }
});

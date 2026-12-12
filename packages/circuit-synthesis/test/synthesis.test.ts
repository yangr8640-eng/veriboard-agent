import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_B01_NATURAL_LANGUAGE_SPEC,
  compileIntentToContract,
  parseNaturalLanguageSpec,
} from "../../intent-compiler/src/index.ts";
import { buildSynthesisPlanFromContract } from "../src/index.ts";

test("buildSynthesisPlanFromContract compiles 48x36mm board, 4 non-NRST decoupling snaps, and IPC-2221 power classes", () => {
  const spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC);
  const contract = compileIntentToContract(spec);
  const plan = buildSynthesisPlanFromContract(contract, {
    projectSlug: "vb-b01-unit-test",
    targetWidthMm: spec.targetWidthMm,
    targetHeightMm: spec.targetHeightMm,
  });

  assert.equal(plan.boardWidthMm, 48);
  assert.equal(plan.boardHeightMm, 36);
  assert.ok(Math.abs(plan.boardWidthMil - 1889.764) < 0.01);
  assert.ok(Math.abs(plan.boardHeightMil - 1417.323) < 0.01);
  assert.equal(plan.schematicSlots.length, 21);
  assert.equal(plan.pcbSlots.length, 21);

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
});

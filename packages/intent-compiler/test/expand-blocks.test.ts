import test from "node:test";
import assert from "node:assert/strict";
import { loadAdmittedCatalog } from "../../device-resolver/src/index.ts";
import type { BoardPlan } from "../../planner/src/types.ts";
import {
  DEFAULT_B01_NATURAL_LANGUAGE_SPEC,
  compileIntentToContract,
  expandBoardPlan,
  parseNaturalLanguageSpec,
  runContractPreflight,
} from "../src/index.ts";
import {
  buildB01EquivalentPlan,
  canonicalElectricalGraphDigest,
} from "./canonical-plans.ts";

test("B01 equivalence: block-expanded plan matches compileIntentToContract LCSC multiset, connectivity isomorphism, and 11/11 preflight", async () => {
  const { admitted } = await loadAdmittedCatalog();
  const b01Spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC);
  const legacyContract = compileIntentToContract(b01Spec);

  const plan = buildB01EquivalentPlan();
  const expanded = expandBoardPlan(plan, admitted);
  assert.equal(expanded.ok, true, expanded.ok ? "" : expanded.detail);
  if (!expanded.ok) return;

  // 1. Exact LCSC multiset match (all 21 components)
  const legacyLcscs = legacyContract.components
    .map((c) => c.lcscPartNumber.required ?? "")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const expandedLcscs = expanded.contract.components
    .map((c) => c.lcscPartNumber.required ?? "")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(expandedLcscs, legacyLcscs);

  // 2. Designator-independent electrical graph isomorphism
  assert.equal(
    canonicalElectricalGraphDigest(expanded.contract),
    canonicalElectricalGraphDigest(legacyContract)
  );

  // 3. All 11 preflight gates PASS + 0 simulated VEMRE P0/P1
  const preflight = runContractPreflight(
    expanded.contract,
    {
      targetWidthMm: plan.board.widthMm,
      targetHeightMm: plan.board.heightMm,
      parameters: { i2cSpeedHz: 400_000, ledForwardVoltageV: 2.0, ledResistorOhms: 1000 },
    },
    { footprintSizeMmByDesignator: expanded.footprintSizeMmByDesignator }
  );
  assert.equal(preflight.gates.length, 11);
  assert.equal(
    preflight.passed,
    true,
    `B01-equivalent preflight failed: ${JSON.stringify(preflight.gates.filter((g) => g.verdict !== "PASS"), null, 2)}`
  );
  const p01 = preflight.simulatedVemreViolations.filter((v) => v.severity === "P0" || v.severity === "P1");
  assert.equal(p01.length, 0);
});

test("metamorphic invariance: shuffling plan.blocks preserves canonical electrical graph digest", async () => {
  const { admitted } = await loadAdmittedCatalog();
  const orig = buildB01EquivalentPlan();
  const shuffled: BoardPlan = {
    ...orig,
    blocks: [...orig.blocks].reverse(),
  };

  const e1 = expandBoardPlan(orig, admitted);
  const e2 = expandBoardPlan(shuffled, admitted);
  assert.equal(e1.ok, true);
  assert.equal(e2.ok, true);
  if (e1.ok && e2.ok) {
    assert.equal(
      canonicalElectricalGraphDigest(e1.contract),
      canonicalElectricalGraphDigest(e2.contract)
    );
  }
});

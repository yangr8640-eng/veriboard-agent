import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_B01_NATURAL_LANGUAGE_SPEC,
  compileIntentToContract,
  parseNaturalLanguageSpec,
  runContractPreflight,
} from "../src/index.ts";

test("parseNaturalLanguageSpec + compileIntentToContract passes all 10 preflight gates on B01 spec", () => {
  const spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC);
  assert.equal(spec.maxWidthMm, 50);
  assert.equal(spec.maxHeightMm, 40);
  assert.equal(spec.targetWidthMm, 48);
  assert.equal(spec.targetHeightMm, 36);
  assert.equal(spec.layers, 2);

  const contract = compileIntentToContract(spec);
  assert.equal(contract.mode, "synthesis");
  assert.equal(contract.components.length, 20);
  assert.equal(contract.requirements?.length, 8);

  const preflight = runContractPreflight(contract, spec);
  assert.equal(preflight.passed, true, JSON.stringify(preflight.gates, null, 2));
  assert.equal(preflight.gates.length, 10);
  for (const g of preflight.gates) {
    assert.equal(g.verdict, "PASS", `Gate ${g.gateId} failed: ${g.detail}`);
  }
});

test("runContractPreflight catches shorted CC1/CC2, oversized board, and dangerous LED resistor before EDA run", () => {
  const badSpec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC, {
    targetWidthMm: 54,
    ledResistorOhms: 50,
  });
  const badContract = compileIntentToContract(badSpec);

  // Also inject shorted CC1/CC2 fault
  const usb = badContract.components.find((c) => c.designator === "USB1")!;
  const cc2Pin = usb.pins.find((p) => p.pinNumber === "B5")!;
  cc2Pin.connectedNet.required = "USB_CC1";

  const preflight = runContractPreflight(badContract, badSpec);
  assert.equal(preflight.passed, false);

  const failedGateIds = preflight.gates.filter((g) => g.verdict === "FAIL").map((g) => g.gateId);
  assert.ok(failedGateIds.includes("G05_INTERFACE_LEVELS"));
  assert.ok(failedGateIds.includes("G06_PROTOCOL_TOPOLOGY"));
  assert.ok(failedGateIds.includes("G08_BOARD_ENVELOPE"));
});

import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_B01_NATURAL_LANGUAGE_SPEC,
  compileIntentToContract,
  parseNaturalLanguageSpec,
  projectRequiredToObservedForSimulation,
} from "../../intent-compiler/src/index.ts";
import {
  DEFAULT_LDO_CANDIDATE_CATALOG,
  bindSupplySnapshotToContract,
  evaluateLdoMigrationCandidates,
  planPassiveBasicConsolidation,
  synthesizeSemanticPinMapping,
} from "../src/index.ts";

test("evaluateLdoMigrationCandidates achieves 100% decoy rejection (3/3) and selects ME6211C33M5G-N with 5-pin semantic mapping", () => {
  const spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC);
  const contract = projectRequiredToObservedForSimulation(compileIntentToContract(spec));
  bindSupplySnapshotToContract(contract);

  const res = evaluateLdoMigrationCandidates(contract, "U1", DEFAULT_LDO_CANDIDATE_CATALOG);
  assert.equal(res.decoyTotal, 3);
  assert.equal(res.decoyRejected, 3);
  assert.equal(res.decoyRejectionRatePct, 100);
  assert.equal(res.selectedWinner?.mpn, "ME6211C33M5G-N");
  assert.equal(res.selectedWinner?.lcsc, "C82942");

  const bindings = res.selectedAudit?.pinBindings ?? [];
  assert.equal(bindings.length, 5);
  assert.equal(bindings.find((b) => b.pinNumber === "1")?.targetNet, "VBUS"); // VIN
  assert.equal(bindings.find((b) => b.pinNumber === "2")?.targetNet, "GND");  // VSS
  assert.equal(bindings.find((b) => b.pinNumber === "3")?.targetNet, "VBUS"); // CE active-high
  assert.equal(bindings.find((b) => b.pinNumber === "4")?.disposition, "NO_CONNECT"); // NC isolated
  assert.equal(bindings.find((b) => b.pinNumber === "5")?.targetNet, "3V3");  // VOUT collapsed from 2 & 4
});

test("GPT 6.3-Astra regression checks: thermal overload at 250mA@40C, split VOUT net merge block, and incompatible passive footprint rejection", () => {
  const spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC, { ambientTempC: 40 });
  const contract = projectRequiredToObservedForSimulation(compileIntentToContract(spec));
  bindSupplySnapshotToContract(contract);

  // 1) Thermal overload at 5.5V worst-case VBUS, 250mA continuous, 40°C ambient -> ME6211 (180°C/W) reaches 139°C > 120°C limit!
  const rail3v3 = contract.powerRails.find((r) => r.netName === "3V3")!;
  rail3v3.continuousCurrentMa = 250;
  const thermalEval = evaluateLdoMigrationCandidates(contract, "U1", DEFAULT_LDO_CANDIDATE_CATALOG);
  assert.equal(thermalEval.selectedWinner, null, "Must reject SOT-23-5 LDO when continuous thermal dissipation exceeds Tj limit");

  // Restore realistic 150mA continuous load and test 2) Split VOUT silent net merge prohibition
  rail3v3.continuousCurrentMa = 150;
  const u1 = contract.components.find((c) => c.designator === "U1")!;
  u1.pins.find((p) => p.pinNumber === "4")!.connectedNet.observed = "3V3_SPLIT_SENSE";
  const me6211 = DEFAULT_LDO_CANDIDATE_CATALOG.find((c) => c.lcsc === "C82942")!;
  const mergeRes = synthesizeSemanticPinMapping(u1, me6211, 5.5);
  assert.equal(mergeRes.ok, false);

  // 3) Incompatible passive footprint (0805 extended 100nF vs 0603 basic C14663) must be rejected
  const c2 = contract.components.find((c) => c.designator === "C2")!;
  c2.assemblyTier = "extended";
  c2.footprintName.observed = "C0805";
  const l1Res = planPassiveBasicConsolidation(contract);
  assert.ok(l1Res.rejectedPassiveSwaps.some((r) => r.designator === "C2"));
});

test("capabilityDelta discloses 800mA->500mA load envelope and blocks migration when loadEnvelopePreserved is false", () => {
  const spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC);
  const contract = projectRequiredToObservedForSimulation(compileIntentToContract(spec));
  bindSupplySnapshotToContract(contract);

  const okEval = evaluateLdoMigrationCandidates(contract, "U1", DEFAULT_LDO_CANDIDATE_CATALOG);
  const delta = okEval.selectedCapabilityDelta;
  assert.ok(delta);
  assert.equal(delta.sourceRatedCurrentMa, 800);
  assert.equal(delta.targetRatedCurrentMa, 500);
  assert.equal(delta.systemPeakDemandMa, 250);
  assert.equal(delta.systemContinuousDemandMa, 150);
  assert.equal(delta.peakCurrentMarginRatio, 2);
  assert.equal(delta.vinHeadroomV, 0.5);
  assert.equal(delta.worstCaseTjAt40C, 99.4);
  assert.equal(delta.loadEnvelopePreserved, true);

  // Increase peak demand above 500mA -> loadEnvelopePreserved must become false and reject migration
  const rail3v3 = contract.powerRails.find((r) => r.netName === "3V3")!;
  rail3v3.maxPeakCurrentMa = 600;
  const overEval = evaluateLdoMigrationCandidates(contract, "U1", DEFAULT_LDO_CANDIDATE_CATALOG);
  assert.equal(overEval.selectedWinner, null);
  const meAudit = overEval.audits.find((a) => a.lcsc === "C82942");
  assert.ok(meAudit?.capabilityDelta);
  assert.equal(meAudit.capabilityDelta.loadEnvelopePreserved, false);
  assert.equal(meAudit.approved, false);
});

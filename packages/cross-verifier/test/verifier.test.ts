import test from "node:test";
import assert from "node:assert/strict";
import { arbitrateDualModelProposals } from "../src/index.ts";
import type { HardwareContractDocument, RuleViolation } from "../../contract-ir/src/index.ts";

test("arbitrateDualModelProposals blocks unsafe IC deletion and arbitrates disagreements via VEMRE", () => {
  const contract: HardwareContractDocument = {
    schemaVersion: "0.1.0",
    projectName: "ArbiterTest",
    mode: "diagnosis_eco",
    boardConstraints: { layers: 2, copperWeightOz: 1 },
    powerRails: [],
    interfaces: [],
    components: [
      {
        designator: "U1",
        role: "mcu",
        mpn: { observed: "STM32G030", evidence: [] },
        lcscPartNumber: { observed: "C529331", evidence: [] },
        footprintName: { observed: "TSSOP-20", evidence: [] },
        valueText: { observed: "STM32G030", evidence: [] },
        pins: [],
      },
    ],
    pcbPhysical: {
      traces: [],
      vias: [],
      differentialPairs: [],
      dfm: { nativeSchDrcErrorCount: 0, nativePcbDrcErrorCount: 0, unroutedRatlineCount: 0 },
    },
    violations: [],
    proposedEcoPlan: [],
  };

  const violations: RuleViolation[] = [
    {
      id: "V-E01-1",
      rule: "E01_USBC_CC",
      severity: "P0",
      title: "Missing CC2 5.1k pulldown",
      detail: "USB1 CC2 has no 5.1k resistor to GND",
      affectedDesignators: ["USB1"],
      affectedNets: ["CC2"],
      evidence: [],
    },
  ];

  const verdict = arbitrateDualModelProposals(
    contract,
    violations,
    {
      provider: "google",
      modelId: "gemini-4-carbon-high",
      flaggedRules: ["E01_USBC_CC", "P10_SI_RETURN_PATH"],
      notes: ["Add R_CC2 5.1k to GND"],
      proposedEco: [
        {
          opId: "eco-add-rcc2",
          kind: "ADD_COMPONENT",
          rationale: "Add independent 5.1k Rd on CC2",
          addressesViolationIds: ["V-E01-1"],
          targetRef: "R_CC2",
          payload: { value: "5.1kΩ", net1: "CC2", net2: "GND" },
          reversible: true,
        },
      ],
    },
    {
      provider: "openai",
      modelId: "gpt-6.3-astra",
      flaggedRules: ["E01_USBC_CC"],
      notes: ["Confirmed missing CC2 Rd"],
      proposedEco: [
        {
          opId: "eco-bad-delete-mcu",
          kind: "REMOVE_COMPONENT",
          rationale: "Unsafe shortcut",
          addressesViolationIds: ["V-E01-1"],
          targetRef: "U1",
          payload: {},
          reversible: true,
        },
      ],
    }
  );

  assert.equal(verdict.releaseGatePassed, false, "P0 violation must block release gate");
  assert.equal(verdict.approvedEcoPlan.length, 1);
  assert.equal(verdict.approvedEcoPlan[0]?.opId, "eco-add-rcc2");
  assert.equal(verdict.rejectedEcoOps.length, 1, "Deleting MCU must be blocked by safety preflight");
  assert.ok(verdict.disagreements.some((d) => d.ruleOrTarget === "P10_SI_RETURN_PATH"));
});

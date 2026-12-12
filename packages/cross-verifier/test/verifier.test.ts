import test from "node:test";
import assert from "node:assert/strict";
import {
  arbitrateDualModelProposals,
  buildCanonicalCriticSummary,
} from "../src/index.ts";
import { canonicalJsonStringify } from "../../llm-gateway/src/index.ts";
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
      provider: "codex",
      modelId: "gpt-6.3-astra",
      actualModel: "gpt-6.3-astra",
      llmMode: "replay",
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
      provider: "claude",
      modelId: "claude-opus-5-5",
      actualModel: "claude-opus-5-5",
      llmMode: "replay",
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

test("buildCanonicalCriticSummary ignores timestamps, paths, primitive IDs, and ordering", () => {
  const makeContract = (stamp: string, primPrefix: string, reverseOrder: boolean): HardwareContractDocument => {
    const comps: HardwareContractDocument["components"] = [
      {
        designator: "R1",
        schematicPrimitiveId: `${primPrefix}-r1`,
        role: "resistor",
        mpn: { observed: "0603WAF5101T5E", evidence: [] },
        lcscPartNumber: { observed: "C23186", evidence: [] },
        footprintName: { observed: "R0603", evidence: [] },
        valueText: { observed: "5.1k", evidence: [] },
        pins: [
          { pinNumber: "2", padNumber: "2", logicalName: "2", electricalType: "passive", connectedNet: { observed: "GND", evidence: [] } },
          { pinNumber: "1", padNumber: "1", logicalName: "1", electricalType: "passive", connectedNet: { observed: "CC1", evidence: [] } },
        ],
        pcbPlacement: {
          primitiveId: `${primPrefix}-pcb-r1`,
          xMil: 440.12,
          yMil: 910.48,
          layerId: 1,
          rotationDeg: 0,
          pads: [
            { padNumber: "2", netName: "GND", xMil: 470.11, yMil: 910.42, layerId: 1 },
            { padNumber: "1", netName: "CC1", xMil: 410.14, yMil: 910.39, layerId: 1 },
          ],
        },
      },
      {
        designator: "C1",
        schematicPrimitiveId: `${primPrefix}-c1`,
        role: "capacitor",
        mpn: { observed: "CL21A106KAYNNNE", evidence: [] },
        lcscPartNumber: { observed: "C2980800", evidence: [] },
        footprintName: { observed: "C0805", evidence: [] },
        valueText: { observed: "10uF", evidence: [] },
        pins: [],
      },
    ];
    return {
      schemaVersion: "0.1.0",
      projectName: `vb-b01-${stamp}`,
      projectPath: `/tmp/run-${stamp}/board.eprj3`,
      mode: "synthesis",
      boardConstraints: { layers: 2, copperWeightOz: 1, maxWidthMm: 50, maxHeightMm: 40 },
      powerRails: [],
      interfaces: [],
      components: reverseOrder ? [...comps].reverse() : comps,
      pcbPhysical: {
        outlineBoundsMil: { minX: 0.04, minY: 0.01, maxX: 1889.76, maxY: 1417.32 },
        traces: [
          { id: `${primPrefix}-t1`, netName: "VBUS", layerId: 1, widthMil: 18.02, startXMil: 0, startYMil: 0, endXMil: 100, endYMil: 0 },
        ],
        vias: [],
        differentialPairs: [],
        dfm: { nativeSchDrcErrorCount: 0, nativePcbDrcErrorCount: 0, unroutedRatlineCount: 0 },
      },
      violations: [],
      proposedEcoPlan: [],
    };
  };

  const c1 = canonicalJsonStringify(buildCanonicalCriticSummary(makeContract("111", "aaa", false)));
  const c2 = canonicalJsonStringify(buildCanonicalCriticSummary(makeContract("999", "zzz", true)));
  assert.equal(c1, c2);
  assert.ok(!c1.includes("111"));
  assert.ok(!c1.includes("aaa"));
});

test("arbitrateDualModelProposals blocks releaseGatePassed on P1 violation or missing dfm metrics", () => {
  const baseContract: HardwareContractDocument = {
    schemaVersion: "0.1.0",
    projectName: "StrictGateTest",
    mode: "synthesis",
    boardConstraints: { layers: 2, copperWeightOz: 1 },
    powerRails: [],
    interfaces: [],
    components: [],
    violations: [],
    proposedEcoPlan: [],
  };
  const emptyProposal = {
    provider: "vemre-deterministic",
    modelId: "vemre",
    flaggedRules: [] as [],
    notes: [],
    proposedEco: [],
  };

  // Missing pcbPhysical.dfm must NOT default to 0 and pass release gate
  const missingDfmVerdict = arbitrateDualModelProposals(
    baseContract,
    [],
    emptyProposal,
    emptyProposal
  );
  assert.equal(missingDfmVerdict.releaseGatePassed, false);

  // P1 violation must also block release gate even when native DRC counts are 0
  const p1Verdict = arbitrateDualModelProposals(
    {
      ...baseContract,
      pcbPhysical: {
        traces: [],
        vias: [],
        differentialPairs: [],
        dfm: {
          nativeSchDrcErrorCount: 0,
          nativePcbDrcErrorCount: 0,
          unroutedRatlineCount: 0,
        },
      },
    },
    [
      {
        id: "V-P1-1",
        rule: "E03_I2C_PULLUP",
        severity: "P1",
        title: "Pull-up rise time exceeded",
        detail: "10k at 400kHz",
        affectedDesignators: [],
        affectedNets: [],
        evidence: [],
      },
    ],
    emptyProposal,
    emptyProposal
  );
  assert.equal(p1Verdict.releaseGatePassed, false);
});

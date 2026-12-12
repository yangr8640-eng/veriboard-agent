import test from "node:test";
import assert from "node:assert/strict";
import {
  arbitrateDualModelProposals,
  buildCanonicalCriticSummary,
  buildCanonicalRoutingEvidence,
  summarizeRailPhysics,
} from "../src/index.ts";
import {
  canonicalJsonStringify,
  computeRequestHash,
} from "../../llm-gateway/src/index.ts";
import type {
  HardwareContractDocument,
  PcbTraceSegment,
  RuleViolation,
} from "../../contract-ir/src/index.ts";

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

function trace(
  netName: string,
  widthMil: number,
  lengthMil: number,
  id: string,
  layerId = 1
): PcbTraceSegment {
  return {
    id,
    netName,
    widthMil,
    layerId,
    startXMil: 0,
    startYMil: 0,
    endXMil: lengthMil,
    endYMil: 0,
  };
}

function completionFixture(
  variant: 1 | 2
): HardwareContractDocument {
  const signal = variant === 1 ? 7 : 10;

  const power = variant === 1
    ? [
        trace("VBUS", 10, 132.29, "a"),
        trace("VBUS", 18.82, 184.16, "b"),
        trace("VBUS", 19.9999, 188.73, "c"),
        trace("3V3", 10, 49.33, "d"),
        trace("3V3", 12.88, 283.19, "e"),
        trace("3V3", 19.9999, 687.29, "f"),
      ]
    : [
        trace("VBUS", 18.82, 78.56, "g", 2),
        trace("VBUS", 19.9999, 239.74, "h"),
        trace("3V3", 10, 302.19, "i"),
        trace("3V3", 12.88, 212.74, "j"),
        trace("3V3", 19.9999, 527.65, "k", 2),
      ];

  return {
    schemaVersion: "0.1.0",
    projectName: `random-${variant}`,
    mode: "diagnosis_eco",
    boardConstraints: { layers: 2, copperWeightOz: 1 },
    powerRails: [
      {
        netName: "VBUS",
        nominalVoltageV: 5,
        tolerancePct: 10,
        maxPeakCurrentMa: 500,
        maxAllowedDropMv: 50,
        loadPinRefs: ["U1.3"],
      },
      {
        netName: "3V3",
        nominalVoltageV: 3.3,
        tolerancePct: 5,
        maxPeakCurrentMa: 250,
        maxAllowedDropMv: 40,
        loadPinRefs: ["U2.4"],
      },
    ],
    interfaces: [],
    components: [],
    violations: [],
    proposedEcoPlan: [],
    pcbPhysical: {
      traces: [
        ...power,
        trace("I2C_SCL", signal, 415.41, "signal"),
        ...Array.from(
          { length: variant === 1 ? 85 : 80 },
          (_, i) => trace("GND", 10, 20 + i, `gnd-${i}`)
        ),
      ],
      vias: [],
      differentialPairs: [],
      dfm: {
        minTrackWidthMil: signal,
        nativeSchDrcErrorCount: 0,
        nativePcbDrcErrorCount: 0,
        unroutedRatlineCount: 0,
      },
    },
  };
}

function summaryHash(c: HardwareContractDocument): string {
  return computeRequestHash({
    providerId: "codex",
    model: "gpt-6.3-astra",
    purpose: "physical-canonical-regression",
    params: { reasoningEffort: "medium" },
    prompt: canonicalJsonStringify(buildCanonicalCriticSummary(c)),
    sampleId: 0,
  });
}

test("COMPLETION width and segmentation jitter preserves canonical bytes", () => {
  const a = completionFixture(1);
  const b = completionFixture(2);

  assert.equal(
    canonicalJsonStringify(buildCanonicalCriticSummary(a)),
    canonicalJsonStringify(buildCanonicalCriticSummary(b))
  );
  assert.equal(summaryHash(a), summaryHash(b));

  const summary = canonicalJsonStringify(buildCanonicalCriticSummary(a));
  assert.ok(!summary.includes("segmentCount"));
  assert.ok(!summary.includes("random-1"));
});

test("5.5mil VBUS bottleneck remains visible and changes hash", () => {
  const healthy = completionFixture(1);
  healthy.powerRails[0]!.maxPeakCurrentMa = 850;

  const faulty = structuredClone(healthy);
  for (const t of faulty.pcbPhysical!.traces) {
    if (t.netName === "VBUS") t.widthMil = 5.5;
  }

  faulty.pcbPhysical!.dfm.minTrackWidthMil = 5.5;

  const physics = summarizeRailPhysics(
    faulty.pcbPhysical!.traces.filter((t) => t.netName === "VBUS"),
    faulty.powerRails[0]!,
    1
  );

  assert.equal(physics.ampacityPassed, false);
  assert.equal(physics.actualBottleneckMil, 5.5);
  assert.equal(physics.capacityMa, 574);
  assert.notEqual(summaryHash(healthy), summaryHash(faulty));
});

test("4.999mil must never round into a DFM pass", () => {
  const a = completionFixture(1);
  const b = structuredClone(a);
  b.pcbPhysical!.traces.find(
    (t) => t.netName === "I2C_SCL"
  )!.widthMil = 4.999;

  const summary = buildCanonicalRoutingEvidence(b);
  assert.equal(summary.dfm?.dfmFloorPassed, false);
  assert.notEqual(summaryHash(a), summaryHash(b));
});

test("80mil is included in the P09 trunk candidate set", () => {
  const rail = completionFixture(1).powerRails[0]!;
  rail.maxPeakCurrentMa = 850;

  const a = summarizeRailPhysics(
    [trace("VBUS", 5.5, 80, "a"), trace("VBUS", 20, 150, "b")],
    rail,
    1
  );
  assert.equal(a.ampacityPassed, false);

  const b = summarizeRailPhysics(
    [trace("VBUS", 5.5, 79.999, "a"), trace("VBUS", 20, 150, "b")],
    rail,
    1
  );
  assert.equal(b.ampacityPassed, true);
});

test("all-short rail falls back to actual copper, not an empty pass", () => {
  const rail = completionFixture(1).powerRails[0]!;
  rail.maxPeakCurrentMa = 850;

  assert.equal(
    summarizeRailPhysics(
      [trace("VBUS", 5.5, 30, "a")],
      rail,
      1
    ).ampacityPassed,
    false
  );

  assert.equal(
    summarizeRailPhysics([], rail, 1).ampacityPassed,
    null
  );
});

test("IR drop and inner-layer derating cannot disappear from summary", () => {
  const rail = completionFixture(1).powerRails[0]!;
  rail.maxPeakCurrentMa = 850;

  const drop = summarizeRailPhysics(
    [trace("VBUS", 10, 2000, "long")],
    rail,
    1
  );
  assert.equal(drop.irDropPassed, false);

  const inner = summarizeRailPhysics(
    [trace("VBUS", 10, 100, "internal", 15)],
    rail,
    1
  );
  assert.equal(inner.ampacityPassed, false);
});

test("ratline, DRC, missing copper and invalid widths fail distinguishability", () => {
  const base = completionFixture(1);
  const rats = structuredClone(base);
  rats.pcbPhysical!.dfm.unroutedRatlineCount = 1;
  assert.notEqual(summaryHash(base), summaryHash(rats));

  const drc = structuredClone(base);
  drc.pcbPhysical!.dfm.nativePcbDrcErrorCount = 1;
  assert.notEqual(summaryHash(base), summaryHash(drc));

  const missing = structuredClone(base);
  missing.pcbPhysical!.traces =
    missing.pcbPhysical!.traces.filter((t) => t.netName !== "VBUS");
  assert.notEqual(summaryHash(base), summaryHash(missing));

  const bad = structuredClone(base);
  bad.pcbPhysical!.traces[0]!.widthMil = Number.NaN;
  assert.throws(() => summaryHash(bad), /CRITIC_INVALID_TRACE/);
});

test("metric roundtrip preserves compliant width hashes", () => {
  const a = completionFixture(1);
  a.powerRails[0]!.maxPeakCurrentMa = 850;
  const b = structuredClone(a);
  for (const t of b.pcbPhysical!.traces) {
    if (t.netName === "VBUS") t.widthMil = 9.999974600013715;
  }
  assert.equal(summaryHash(a), summaryHash(b));
  b.pcbPhysical!.dfm.minTrackWidthMil = 4.999987300006858;
  assert.equal(buildCanonicalRoutingEvidence(b).dfm?.dfmFloorPassed, true);
  b.pcbPhysical!.dfm.minTrackWidthMil = 4.999;
  assert.equal(buildCanonicalRoutingEvidence(b).dfm?.dfmFloorPassed, false);
});

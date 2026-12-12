import test from "node:test";
import assert from "node:assert/strict";
import {
  auditRawSynthesisReadback,
  parseResistanceOhms,
  parseCapacitanceUf,
  inferComponentRole,
  parseProtel2PinNets,
  buildContractFromRawExtraction,
} from "../src/index.ts";
import type { HardwareContractDocument } from "../../contract-ir/src/index.ts";

test("value parsers accurately extract resistance, capacitance, and component roles", () => {
  assert.equal(parseResistanceOhms("5.1kΩ"), 5100);
  assert.equal(parseResistanceOhms("4K7"), 4700);
  assert.equal(parseResistanceOhms("100R"), 100);

  const cap = parseCapacitanceUf("10uF 16V X5R");
  assert.ok(cap);
  assert.equal(cap.nominalUf, 10);
  assert.equal(cap.ratedVoltageV, 16);
  assert.equal(cap.dielectric, "X5R");

  assert.equal(inferComponentRole("U1", "AMS1117-3.3"), "ldo");
  assert.equal(inferComponentRole("U2", "STM32G030F6P6"), "mcu");
  assert.equal(inferComponentRole("USB1", "TYPE-C-16P"), "usb_c_receptacle");
});

test("buildContractFromRawExtraction hydrates Protel2 nets, specs, and PCB pad geometry", () => {
  const protel = [
    "(",
    "CC1",
    "USB1-A5 TYPEC-A5 Passive",
    "R1-1 5.1k-1 Passive",
    ")",
    "(",
    "GND",
    "R1-2 5.1k-2 Passive",
    ")",
  ].join("\n");

  const map = parseProtel2PinNets(protel);
  assert.equal(map.get("USB1.A5"), "CC1");
  assert.equal(map.get("R1.2"), "GND");

  const contract = buildContractFromRawExtraction({
    projectName: "TestBoard",
    projectUuid: "proj-1",
    schPageUuid: "sch-1",
    pcbUuid: "pcb-1",
    schComponents: [
      {
        primitiveId: "p1",
        designator: "R1",
        componentType: "part",
        name: "0603WAF5101T5E",
        value: "5.1kΩ",
        mpn: "0603WAF5101T5E",
        lcsc: "C23186",
        footprint: "R0603",
        pins: [
          { pinNumber: "1", pinName: "1", net: "", x: 100, y: 200 },
          { pinNumber: "2", pinName: "2", net: "", x: 100, y: 160 },
        ],
      },
    ],
    protelNetlistText: protel,
    schDrcViolations: [],
    pcbComponents: [
      {
        primitiveId: "pcb-r1",
        designator: "R1",
        layer: 1,
        x: 500,
        y: 300,
        rotation: 0,
        pads: [
          { padNumber: "1", net: "CC1", x: 470, y: 300 },
          { padNumber: "2", net: "GND", x: 530, y: 300 },
        ],
      },
    ],
    pcbTraces: [],
    pcbVias: [],
    ratlineCount: 0,
    pcbDrcViolationCount: 0,
  });

  assert.equal(contract.components.length, 1);
  assert.equal(contract.components[0]?.resistorSpec?.resistanceOhms, 5100);
  assert.equal(contract.components[0]?.pins[0]?.connectedNet.observed, "CC1");
  assert.equal(contract.components[0]?.pcbPlacement?.pads.length, 2);

  // When raw.nativePcb is present, buildContractFromRawExtraction maps real checkDetailed totalCount and ratlines directly
  const contractWithFailedDrc = buildContractFromRawExtraction({
    projectName: "FailedDrcBoard",
    projectUuid: "proj-2",
    schPageUuid: "sch-2",
    pcbUuid: "pcb-2",
    schComponents: [],
    protelNetlistText: "",
    schDrcViolations: [],
    pcbComponents: [],
    pcbTraces: [],
    pcbVias: [],
    ratlineCount: 0,
    pcbDrcViolationCount: 0,
    nativePcb: {
      state: "failed",
      totalCount: 6,
      failedItems: 0,
      strict: false,
      ratlines: 1,
      violations: [{}],
      sample: [{}],
      passed: false,
    },
  });
  assert.equal(contractWithFailedDrc.pcbPhysical?.dfm.nativePcbDrcErrorCount, 6);
  assert.equal(contractWithFailedDrc.pcbPhysical?.dfm.unroutedRatlineCount, 1);
});

test("Mock Regression 3: auditRawSynthesisReadback fails when SCH pin and Protel2 nets are missing even if PCB pad net is correct", () => {
  const requiredContract: HardwareContractDocument = {
    schemaVersion: "0.1.0",
    projectName: "SchSelfProofGuard",
    mode: "synthesis",
    boardConstraints: { layers: 2, copperWeightOz: 1 },
    powerRails: [
      {
        netName: "3V3",
        nominalVoltageV: 3.3,
        tolerancePct: 5,
        maxPeakCurrentMa: 120,
        loadPinRefs: ["U1.1"],
      },
    ],
    interfaces: [],
    components: [
      {
        designator: "U1",
        role: "mcu",
        mpn: { required: "STM32G030F6P6TR", evidence: [] },
        lcscPartNumber: { required: "C529330", evidence: [] },
        footprintName: { required: "TSSOP-20", evidence: [] },
        valueText: { required: "STM32G030F6P6TR", evidence: [] },
        pins: [
          {
            pinNumber: "1",
            padNumber: "1",
            logicalName: "VDD",
            electricalType: "power_in",
            connectedNet: { required: "3V3", evidence: [] },
          },
        ],
      },
      {
        designator: "C1",
        role: "capacitor",
        mpn: { required: "CC0603KRX7R9BB104", evidence: [] },
        lcscPartNumber: { required: "C14663", evidence: [] },
        footprintName: { required: "C0603", evidence: [] },
        valueText: { required: "100nF", evidence: [] },
        pins: [
          {
            pinNumber: "1",
            padNumber: "1",
            logicalName: "1",
            electricalType: "passive",
            connectedNet: { required: "3V3", evidence: [] },
          },
        ],
      },
    ],
    violations: [],
    proposedEcoPlan: [],
  };

  const audit = auditRawSynthesisReadback(
    requiredContract,
    {
      projectName: "SchSelfProofGuard",
      projectUuid: "p-guard",
      schPageUuid: "s-guard",
      pcbUuid: "b-guard",
      schComponents: [
        {
          primitiveId: "s1",
          designator: "U1",
          componentType: "part",
          name: "STM32G030F6P6TR",
          value: "STM32G030F6P6TR",
          mpn: "STM32G030F6P6TR",
          lcsc: "C529330",
          footprint: "TSSOP-20",
          // SCH pin net is empty!
          pins: [{ pinNumber: "1", pinName: "VDD", net: "", x: 0, y: 0 }],
        },
        {
          primitiveId: "s2",
          designator: "C1",
          componentType: "part",
          name: "CC0603KRX7R9BB104",
          value: "100nF",
          mpn: "CC0603KRX7R9BB104",
          lcsc: "C14663",
          footprint: "C0603",
          pins: [{ pinNumber: "1", pinName: "1", net: "3V3", x: 10, y: 0 }],
        },
      ],
      // Protel2 netlist ALSO misses U1-1!
      protelNetlistText: "(\n3V3\nC1-1 100nF-1 Passive\n)",
      schDrcViolations: [],
      pcbComponents: [
        {
          primitiveId: "pcb-u1",
          designator: "U1",
          layer: 1,
          x: 500,
          y: 500,
          rotation: 0,
          // PCB pad HAS '3V3', which previously masked missing SCH wiring!
          pads: [{ padNumber: "1", net: "3V3", x: 500, y: 500 }],
        },
        {
          primitiveId: "pcb-c1",
          designator: "C1",
          layer: 1,
          x: 650,
          y: 500,
          rotation: 0,
          // Also place pad 150 mil (3.81mm > 2.4mm) away to verify E06 readback failure
          pads: [{ padNumber: "1", net: "3V3", x: 650, y: 500 }],
        },
      ],
      pcbTraces: [
        { id: "t1", net: "3V3", layer: 1, width: 12, startX: 500, startY: 500, endX: 650, endY: 500 },
      ],
      pcbVias: [],
      ratlineCount: 0,
      pcbDrcViolationCount: 0,
    },
    {
      decouplingSnaps: [
        {
          capDesignator: "C1",
          icDesignator: "U1",
          icPowerPadNumber: "1",
          capPowerPadNumber: "1",
          maxE06Mm: 2.4,
        },
      ],
    }
  );

  assert.equal(audit.netBindingsPassed, false, "Missing SCH net must fail even when PCB pad has net");
  assert.equal(audit.e06Passed, false, "3.81mm E06 pad-to-pad readback must fail <= 2.4mm gate");
  assert.ok(audit.diagnostics.some((d) => d.includes("SCH net mismatch on U1.1")));
});

test("auditRawSynthesisReadback rejects miswired NC pin and missing NC pad", () => {
  const makeNcContract = (): HardwareContractDocument => ({
    schemaVersion: "0.1.0",
    projectName: "NcPinGuard",
    mode: "synthesis",
    boardConstraints: { layers: 2, copperWeightOz: 1 },
    powerRails: [],
    interfaces: [],
    components: [
      {
        designator: "U1",
        role: "ldo",
        mpn: { required: "ME6211C33M5G-N", evidence: [] },
        lcscPartNumber: { required: "C82942", evidence: [] },
        footprintName: { required: "SOT-23-5", evidence: [] },
        valueText: { required: "ME6211C33M5G-N", evidence: [] },
        pins: [
          {
            pinNumber: "1",
            padNumber: "1",
            logicalName: "VIN",
            electricalType: "power_in",
            connectedNet: { required: "VBUS", evidence: [] },
          },
          {
            pinNumber: "4",
            padNumber: "4",
            logicalName: "NC",
            electricalType: "nc",
            connectedNet: { required: "", evidence: [] },
          },
        ],
      },
    ],
    violations: [],
    proposedEcoPlan: [],
  });

  const makeRaw = (opts: {
    ncSchNet?: string;
    ncProtelNet?: string;
    ncPcbNet?: string;
    omitNcPad?: boolean;
    noConnected?: boolean | null;
  }) => ({
    projectName: "NcPinGuard",
    projectUuid: "p-nc",
    schPageUuid: "s-nc",
    pcbUuid: "b-nc",
    schComponents: [
      {
        primitiveId: "s-u1",
        designator: "U1",
        componentType: "part",
        name: "ME6211C33M5G-N",
        value: "ME6211C33M5G-N",
        mpn: "ME6211C33M5G-N",
        lcsc: "C82942",
        footprint: "SOT-23-5",
        pins: [
          { pinNumber: "1", pinName: "VIN", net: "VBUS", x: 0, y: 0 },
          {
            pinNumber: "4",
            pinName: "NC",
            net: opts.ncSchNet ?? "",
            x: 10,
            y: 0,
            noConnected: opts.noConnected === null ? undefined : (opts.noConnected ?? true),
          },
        ],
      },
    ],
    protelNetlistText: opts.ncProtelNet
      ? `(\nVBUS\nU1-1 VIN Power\nU1-4 NC Passive\n)`
      : `(\nVBUS\nU1-1 VIN Power\n)`,
    schDrcViolations: [],
    pcbComponents: [
      {
        primitiveId: "pcb-u1",
        designator: "U1",
        layer: 1,
        x: 500,
        y: 500,
        rotation: 0,
        pads: opts.omitNcPad
          ? [{ padNumber: "1", net: "VBUS", x: 500, y: 500 }]
          : [
              { padNumber: "1", net: "VBUS", x: 500, y: 500 },
              { padNumber: "4", net: opts.ncPcbNet ?? "", x: 520, y: 500 },
            ],
      },
    ],
    pcbTraces: [],
    pcbVias: [],
    ratlineCount: 0,
    pcbDrcViolationCount: 0,
  });

  // Positive control: clean unconnected NC pin + present empty NC pad passes
  const clean = auditRawSynthesisReadback(makeNcContract(), makeRaw({}));
  assert.equal(clean.netBindingsPassed, true);

  for (const noConnected of [false, null] as const) {
    assert.equal(
      auditRawSynthesisReadback(makeNcContract(), makeRaw({ noConnected })).netBindingsPassed,
      false
    );
  }

  // Negative 1: NC pin accidentally wired to VBUS (PCB/SCH/Protel) must fail
  const miswiredPcb = auditRawSynthesisReadback(makeNcContract(), makeRaw({ ncPcbNet: "VBUS" }));
  assert.equal(miswiredPcb.netBindingsPassed, false);
  assert.ok(miswiredPcb.diagnostics.some((d) => d.includes("NC binding violation: U1.4")));

  const miswiredSch = auditRawSynthesisReadback(
    makeNcContract(),
    makeRaw({ ncSchNet: "VBUS", ncProtelNet: "VBUS" })
  );
  assert.equal(miswiredSch.netBindingsPassed, false);
  assert.ok(miswiredSch.diagnostics.some((d) => d.includes("NC binding violation: U1.4")));

  // Negative 2: NC pad missing on PCB footprint must fail
  const missingPad = auditRawSynthesisReadback(makeNcContract(), makeRaw({ omitNcPad: true }));
  assert.equal(missingPad.netBindingsPassed, false);
  assert.ok(missingPad.diagnostics.some((d) => d.includes("NC binding violation: U1.4")));
});

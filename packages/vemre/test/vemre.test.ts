import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultVemreEngine, synthesizeRepairEcoPlan } from "../src/index.ts";
import type { HardwareContractDocument } from "../../contract-ir/src/index.ts";

function makeGoldenContract(): HardwareContractDocument {
  return {
    schemaVersion: "0.1.0",
    projectName: "GoldenBoard",
    mode: "diagnosis_eco",
    boardConstraints: { layers: 2, copperWeightOz: 1, ambientTempC: 25 },
    powerRails: [
      { netName: "VBUS", nominalVoltageV: 5.0, tolerancePct: 10, maxPeakCurrentMa: 800, loadPinRefs: [] },
      { netName: "3V3", nominalVoltageV: 3.3, tolerancePct: 5, maxPeakCurrentMa: 300, loadPinRefs: [] },
    ],
    interfaces: [
      {
        id: "i2c0",
        protocol: "I2C",
        nets: { scl: "I2C_SCL", sda: "I2C_SDA", vpu: "3V3" },
        parameters: { speedHz: 400_000, estimatedBusCapPf: 120, vpuV: 3.3, volMaxV: 0.4, iolMa: 3 },
        evidence: [],
      },
    ],
    components: [
      {
        designator: "USB1",
        role: "usb_c_receptacle",
        mpn: { observed: "TYPE-C-31-M-12", evidence: [] },
        lcscPartNumber: { observed: "C165948", evidence: [] },
        footprintName: { observed: "USB-C-16P", evidence: [] },
        valueText: { observed: "TYPE-C-31-M-12", evidence: [] },
        usbSpec: { role: "sink_only" },
        pins: [
          { pinNumber: "A4B9", padNumber: "A4B9", logicalName: "VBUS", electricalType: "power_out", connectedNet: { observed: "VBUS", evidence: [] } },
          { pinNumber: "A1B12", padNumber: "A1B12", logicalName: "GND", electricalType: "gnd", connectedNet: { observed: "GND", evidence: [] } },
          { pinNumber: "A5", padNumber: "A5", logicalName: "CC1", electricalType: "passive", connectedNet: { observed: "USB_CC1", evidence: [] } },
          { pinNumber: "B5", padNumber: "B5", logicalName: "CC2", electricalType: "passive", connectedNet: { observed: "USB_CC2", evidence: [] } },
        ],
      },
      {
        designator: "R1",
        role: "resistor",
        mpn: { observed: "0603WAF5101T5E", evidence: [] },
        lcscPartNumber: { observed: "C23186", evidence: [] },
        footprintName: { observed: "R0603", evidence: [] },
        valueText: { observed: "5.1kΩ", evidence: [] },
        assemblyTier: "basic",
        resistorSpec: { resistanceOhms: 5100 },
        pins: [
          { pinNumber: "1", padNumber: "1", logicalName: "1", electricalType: "passive", connectedNet: { observed: "USB_CC1", evidence: [] } },
          { pinNumber: "2", padNumber: "2", logicalName: "2", electricalType: "passive", connectedNet: { observed: "GND", evidence: [] } },
        ],
      },
      {
        designator: "R2",
        role: "resistor",
        mpn: { observed: "0603WAF5101T5E", evidence: [] },
        lcscPartNumber: { observed: "C23186", evidence: [] },
        footprintName: { observed: "R0603", evidence: [] },
        valueText: { observed: "5.1kΩ", evidence: [] },
        assemblyTier: "basic",
        resistorSpec: { resistanceOhms: 5100 },
        pins: [
          { pinNumber: "1", padNumber: "1", logicalName: "1", electricalType: "passive", connectedNet: { observed: "USB_CC2", evidence: [] } },
          { pinNumber: "2", padNumber: "2", logicalName: "2", electricalType: "passive", connectedNet: { observed: "GND", evidence: [] } },
        ],
      },
      {
        designator: "U1",
        role: "ldo",
        mpn: { observed: "AMS1117-3.3", evidence: [] },
        lcscPartNumber: { observed: "C2891839", evidence: [] },
        footprintName: { observed: "SOT-223", evidence: [] },
        valueText: { observed: "AMS1117-3.3", evidence: [] },
        regulatorSpec: {
          topology: "LDO",
          vinMinV: 4.5,
          vinMaxV: 12,
          voutV: 3.3,
          maxOutputCurrentMa: 800,
          minEffectiveOutputCapUf: 4.7,
        },
        pins: [
          { pinNumber: "1", padNumber: "1", logicalName: "GND", electricalType: "gnd", connectedNet: { observed: "GND", evidence: [] } },
          { pinNumber: "2", padNumber: "2", logicalName: "VOUT", electricalType: "power_out", connectedNet: { observed: "3V3", evidence: [] } },
          { pinNumber: "3", padNumber: "3", logicalName: "VIN", electricalType: "power_in", connectedNet: { observed: "VBUS", evidence: [] } },
        ],
      },
      {
        designator: "C1",
        role: "capacitor",
        mpn: { observed: "CL21A106KAYNNNE", evidence: [] },
        lcscPartNumber: { observed: "C2980800", evidence: [] },
        footprintName: { observed: "C0805", evidence: [] },
        valueText: { observed: "10uF 25V X5R", evidence: [] },
        assemblyTier: "basic",
        capacitorSpec: { nominalUf: 10, ratedVoltageV: 25, dielectric: "X5R" },
        pins: [
          { pinNumber: "1", padNumber: "1", logicalName: "1", electricalType: "passive", connectedNet: { observed: "3V3", evidence: [] } },
          { pinNumber: "2", padNumber: "2", logicalName: "2", electricalType: "passive", connectedNet: { observed: "GND", evidence: [] } },
        ],
      },
      {
        designator: "R3",
        role: "resistor",
        mpn: { observed: "0603WAF1501T5E", evidence: [] },
        lcscPartNumber: { observed: "C22843", evidence: [] },
        footprintName: { observed: "R0603", evidence: [] },
        valueText: { observed: "1.5kΩ", evidence: [] },
        assemblyTier: "basic",
        resistorSpec: { resistanceOhms: 1500 },
        pins: [
          { pinNumber: "1", padNumber: "1", logicalName: "1", electricalType: "passive", connectedNet: { observed: "I2C_SCL", evidence: [] } },
          { pinNumber: "2", padNumber: "2", logicalName: "2", electricalType: "passive", connectedNet: { observed: "3V3", evidence: [] } },
        ],
      },
      {
        designator: "R4",
        role: "resistor",
        mpn: { observed: "0603WAF1501T5E", evidence: [] },
        lcscPartNumber: { observed: "C22843", evidence: [] },
        footprintName: { observed: "R0603", evidence: [] },
        valueText: { observed: "1.5kΩ", evidence: [] },
        assemblyTier: "basic",
        resistorSpec: { resistanceOhms: 1500 },
        pins: [
          { pinNumber: "1", padNumber: "1", logicalName: "1", electricalType: "passive", connectedNet: { observed: "I2C_SDA", evidence: [] } },
          { pinNumber: "2", padNumber: "2", logicalName: "2", electricalType: "passive", connectedNet: { observed: "3V3", evidence: [] } },
        ],
      },
      {
        designator: "U2",
        role: "mcu",
        mpn: { observed: "STM32G030F6P6TR", evidence: [] },
        lcscPartNumber: { observed: "C529330", evidence: [] },
        footprintName: { observed: "TSSOP-20", evidence: [] },
        valueText: { observed: "STM32G030F6P6TR", evidence: [] },
        mcuSpec: { expectedBoot0Pull: "GND", maxDecouplingDistanceMm: 3.0 },
        pcbPlacement: {
          xMil: 1000,
          yMil: 1000,
          layerId: 1,
          rotationDeg: 0,
          pads: [{ padNumber: "4", netName: "3V3", xMil: 950, yMil: 1000 }],
        },
        pins: [
          { pinNumber: "4", padNumber: "4", logicalName: "VDDA", electricalType: "power_in", voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 }, connectedNet: { observed: "3V3", evidence: [] } },
          { pinNumber: "5", padNumber: "5", logicalName: "VSSA", electricalType: "gnd", connectedNet: { observed: "GND", evidence: [] } },
          { pinNumber: "9", padNumber: "9", logicalName: "USART2_TX", electricalType: "digital_out", voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 }, connectedNet: { observed: "MCU_TX_TO_BRIDGE_RX", evidence: [] } },
          { pinNumber: "10", padNumber: "10", logicalName: "USART2_RX", electricalType: "digital_in", voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 }, connectedNet: { observed: "BRIDGE_TX_TO_MCU_RX", evidence: [] } },
          { pinNumber: "19", padNumber: "19", logicalName: "PA14-BOOT0", electricalType: "digital_in", connectedNet: { observed: "GND", evidence: [] } },
        ],
      },
      {
        designator: "C2",
        role: "capacitor",
        mpn: { observed: "CC0603KRX7R9BB104", evidence: [] },
        lcscPartNumber: { observed: "C14663", evidence: [] },
        footprintName: { observed: "C0603", evidence: [] },
        valueText: { observed: "100nF 50V X7R", evidence: [] },
        assemblyTier: "basic",
        capacitorSpec: { nominalUf: 0.1, ratedVoltageV: 50, dielectric: "X7R" },
        pcbPlacement: {
          xMil: 900,
          yMil: 1000,
          layerId: 1,
          rotationDeg: 0,
          pads: [{ padNumber: "1", netName: "3V3", xMil: 900, yMil: 1000 }],
        },
        pins: [
          { pinNumber: "1", padNumber: "1", logicalName: "1", electricalType: "passive", connectedNet: { observed: "3V3", evidence: [] } },
          { pinNumber: "2", padNumber: "2", logicalName: "2", electricalType: "passive", connectedNet: { observed: "GND", evidence: [] } },
        ],
      },
      {
        designator: "U3",
        role: "usb_uart_bridge",
        mpn: { observed: "CH340N", evidence: [] },
        lcscPartNumber: { observed: "C2977777", evidence: [] },
        footprintName: { observed: "SOP-8", evidence: [] },
        valueText: { observed: "CH340N", evidence: [] },
        pcbPlacement: {
          xMil: 920,
          yMil: 1050,
          layerId: 1,
          rotationDeg: 0,
          pads: [{ padNumber: "5", netName: "3V3", xMil: 920, yMil: 1040 }],
        },
        pins: [
          { pinNumber: "3", padNumber: "3", logicalName: "GND", electricalType: "gnd", connectedNet: { observed: "GND", evidence: [] } },
          { pinNumber: "5", padNumber: "5", logicalName: "VCC", electricalType: "power_in", voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 5.5 }, connectedNet: { observed: "3V3", evidence: [] } },
          { pinNumber: "6", padNumber: "6", logicalName: "TXD", electricalType: "digital_out", voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 5.5 }, connectedNet: { observed: "BRIDGE_TX_TO_MCU_RX", evidence: [] } },
          { pinNumber: "7", padNumber: "7", logicalName: "RXD", electricalType: "digital_in", voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 5.5 }, connectedNet: { observed: "MCU_TX_TO_BRIDGE_RX", evidence: [] } },
        ],
      },
      {
        designator: "U4",
        role: "sensor",
        mpn: { observed: "SHT40-AD1B-R2", evidence: [] },
        lcscPartNumber: { observed: "C2909890", evidence: [] },
        footprintName: { observed: "DFN-4", evidence: [] },
        valueText: { observed: "SHT40-AD1B-R2", evidence: [] },
        pcbPlacement: {
          xMil: 880,
          yMil: 980,
          layerId: 1,
          rotationDeg: 0,
          pads: [{ padNumber: "3", netName: "3V3", xMil: 880, yMil: 980 }],
        },
        pins: [
          { pinNumber: "1", padNumber: "1", logicalName: "SDA", electricalType: "open_drain", connectedNet: { observed: "I2C_SDA", evidence: [] } },
          { pinNumber: "2", padNumber: "2", logicalName: "SCL", electricalType: "open_drain", connectedNet: { observed: "I2C_SCL", evidence: [] } },
          { pinNumber: "3", padNumber: "3", logicalName: "VDD", electricalType: "power_in", connectedNet: { observed: "3V3", evidence: [] } },
          { pinNumber: "4", padNumber: "4", logicalName: "VSS", electricalType: "gnd", connectedNet: { observed: "GND", evidence: [] } },
          { pinNumber: "5", padNumber: "5", logicalName: "EP", electricalType: "gnd", requiresThermalPadGnd: true, connectedNet: { observed: "GND", evidence: [] } },
        ],
      },
    ],
    pcbPhysical: {
      traces: [
        { id: "t1", netName: "VBUS", layerId: 1, widthMil: 24, startXMil: 0, startYMil: 0, endXMil: 200, endYMil: 0 },
        { id: "t2", netName: "3V3", layerId: 1, widthMil: 20, startXMil: 200, startYMil: 0, endXMil: 500, endYMil: 0 },
      ],
      vias: [],
      differentialPairs: [],
      dfm: {
        minTrackWidthMil: 8,
        minClearanceMil: 6,
        minViaHoleMil: 12,
        minAnnularRingMil: 6,
        minCopperToBoardEdgeMil: 15,
        unroutedRatlineCount: 0,
        nativeSchDrcErrorCount: 0,
        nativePcbDrcErrorCount: 0,
      },
    },
    violations: [],
    proposedEcoPlan: [],
  };
}

test("golden HardwareContract passes all 12 VEMRE rules with 0 false positives", () => {
  const engine = createDefaultVemreEngine();
  const violations = engine.evaluateAll(makeGoldenContract());
  assert.deepEqual(violations, []);
});

test("B02 faulty contract triggers all 8 silent electrical/layout killers and synthesizes reversible ECO plan", () => {
  const faulty = makeGoldenContract();

  // 1. E01: Remove R2 (CC2 missing Rd)
  faulty.components = faulty.components.filter((c) => c.designator !== "R2");

  // 2. E02: Wire CH340N TXD to MCU TX (contention) AND set CH340N TXD to 5V driving 3.6V max MCU RX
  const mcu = faulty.components.find((c) => c.designator === "U2")!;
  const ch340 = faulty.components.find((c) => c.designator === "U3")!;
  mcu.pins.find((p) => p.pinNumber === "9")!.connectedNet.observed = "UART_TX_CLASH";
  ch340.pins.find((p) => p.pinNumber === "6")!.connectedNet.observed = "UART_TX_CLASH";
  ch340.pins.find((p) => p.pinNumber === "6")!.voltageDomainV = { min: -0.3, nominal: 5.0, maxTolerance: 5.5 };
  mcu.pins.find((p) => p.pinNumber === "10")!.connectedNet.observed = "UART_TX_CLASH";

  // 3. E03: Oversize I2C pullups to 10kΩ at 400kHz / 120pF
  for (const rDes of ["R3", "R4"]) {
    const r = faulty.components.find((c) => c.designator === rDes)!;
    r.resistorSpec = { resistanceOhms: 10_000 };
    r.valueText.observed = "10kΩ";
  }

  // 4. E05: Shrink LDO output cap C1 to 100nF (effective 0.07uF < 4.7uF)
  const c1 = faulty.components.find((c) => c.designator === "C1")!;
  c1.capacitorSpec = { nominalUf: 0.1, ratedVoltageV: 50, dielectric: "X7R" };
  c1.valueText.observed = "100nF";

  // 5. E06: Move decoupling cap C2 500mil (12.7mm > 3.0mm) away from MCU VDDA
  const c2 = faulty.components.find((c) => c.designator === "C2")!;
  c2.pcbPlacement!.pads[0]!.xMil = 1500;

  // 6. E07: Tie MCU BOOT0 to 3V3 instead of GND
  mcu.pins.find((p) => p.pinNumber === "19")!.connectedNet.observed = "3V3";

  // 7. E08: Miswire SHT40 exposed pad EP to 3V3 instead of GND
  const sht = faulty.components.find((c) => c.designator === "U4")!;
  sht.pins.find((p) => p.pinNumber === "5")!.connectedNet.observed = "3V3";

  // 8. P09: Narrow VBUS trunk trace to 5mil (535mA capacity < 800mA peak demand)
  faulty.pcbPhysical!.traces[0]!.widthMil = 5;
  faulty.pcbPhysical!.traces[0]!.isMainTrunk = true;

  const engine = createDefaultVemreEngine();
  const violations = engine.evaluateAll(faulty);
  const rulesTriggered = new Set(violations.map((v) => v.rule));

  for (const expectedRule of [
    "E01_USBC_CC",
    "E02_UART_IO",
    "E03_I2C_PULLUP",
    "E05_LDO_STABILITY",
    "E06_DECOUPLING_3D",
    "E07_MCU_MINSYS",
    "E08_PIN_PAD_MAP",
    "P09_CURRENT_CAPACITY",
  ] as const) {
    assert.ok(rulesTriggered.has(expectedRule), `Expected rule ${expectedRule} to trigger`);
  }

  const ecoPlan = synthesizeRepairEcoPlan(faulty, violations);
  assert.ok(ecoPlan.length >= 8, `Expected >=8 ECO operations, got ${ecoPlan.length}`);
  assert.ok(ecoPlan.every((op) => op.reversible));
});

test("E09_USB_ESD flags missing USB ESD as P2, passes when near connector, and flags >10mm placement", () => {
  const c = makeGoldenContract();
  const usb = c.components.find((comp) => comp.designator === "USB1")!;
  usb.pcbPlacement = { xMil: 200, yMil: 700, layerId: 1, rotationDeg: 270, pads: [] };
  usb.pins.push(
    { pinNumber: "A6", padNumber: "A6", logicalName: "DP1", electricalType: "diff_p", connectedNet: { observed: "USB_DP", evidence: [] } },
    { pinNumber: "A7", padNumber: "A7", logicalName: "DN1", electricalType: "diff_n", connectedNet: { observed: "USB_DM", evidence: [] } }
  );

  const engine = createDefaultVemreEngine();
  const missing = engine.evaluateAll(c).filter((v) => v.rule === "E09_USB_ESD");
  assert.equal(missing.length, 1);
  assert.equal(missing[0]?.severity, "P2");
  assert.equal(missing[0]?.id, "E09-NOESD-USB1");

  // Add USBLC6-2SC6 near connector (220 mil = 5.59mm <= 10mm)
  c.components.push({
    designator: "U5",
    role: "esd_diode",
    mpn: { observed: "USBLC6-2SC6", evidence: [] },
    lcscPartNumber: { observed: "C7519", evidence: [] },
    footprintName: { observed: "SOT-23-6L", evidence: [] },
    valueText: { observed: "USBLC6-2SC6", evidence: [] },
    pcbPlacement: { xMil: 420, yMil: 700, layerId: 1, rotationDeg: 0, pads: [] },
    pins: [
      { pinNumber: "1", padNumber: "1", logicalName: "1", electricalType: "diff_p", connectedNet: { observed: "USB_DP", evidence: [] } },
      { pinNumber: "2", padNumber: "2", logicalName: "2", electricalType: "gnd", connectedNet: { observed: "GND", evidence: [] } },
      { pinNumber: "3", padNumber: "3", logicalName: "3", electricalType: "diff_n", connectedNet: { observed: "USB_DM", evidence: [] } },
      { pinNumber: "4", padNumber: "4", logicalName: "4", electricalType: "diff_n", connectedNet: { observed: "USB_DM", evidence: [] } },
      { pinNumber: "5", padNumber: "5", logicalName: "5", electricalType: "power_in", connectedNet: { observed: "VBUS", evidence: [] } },
      { pinNumber: "6", padNumber: "6", logicalName: "6", electricalType: "diff_p", connectedNet: { observed: "USB_DP", evidence: [] } },
    ],
  });
  const okRes = engine.evaluateAll(c).filter((v) => v.rule === "E09_USB_ESD");
  assert.equal(okRes.length, 0);

  // Move ESD > 10mm away (600 mil = 15.24mm)
  const u5 = c.components.find((comp) => comp.designator === "U5")!;
  u5.pcbPlacement!.xMil = 800;
  const farRes = engine.evaluateAll(c).filter((v) => v.rule === "E09_USB_ESD");
  assert.equal(farRes.length, 1);
  assert.equal(farRes[0]?.severity, "P2");
  assert.equal(farRes[0]?.id, "E09-FAR-USB1-U5");

  // Ungrounded ESD diode must NOT satisfy E09
  u5.pcbPlacement!.xMil = 420;
  u5.pins.find((p) => p.pinNumber === "2")!.connectedNet.observed = "NC_FLOAT";
  const ungrounded = engine.evaluateAll(c).filter((v) => v.rule === "E09_USB_ESD");
  assert.equal(ungrounded.length, 1);
  assert.equal(ungrounded[0]?.id, "E09-NOESD-USB1");
});

test("E04 validates Buck Vin window and inductor-coupled current budget while E05 skips Buck", () => {
  const c: HardwareContractDocument = {
    schemaVersion: "0.1.0",
    projectName: "buck-vemre-test",
    mode: "diagnosis_eco",
    boardConstraints: { layers: 2, copperWeightOz: 1, ambientTempC: 25 },
    powerRails: [
      { netName: "VIN_12V", nominalVoltageV: 12.0, tolerancePct: 10, maxPeakCurrentMa: 500, loadPinRefs: ["U1.3"] },
      { netName: "3V3", nominalVoltageV: 3.3, tolerancePct: 5, maxPeakCurrentMa: 500, loadPinRefs: [] },
    ],
    interfaces: [],
    components: [
      {
        designator: "U1",
        role: "dcdc",
        mpn: { observed: "TPS54302DDCR", evidence: [] },
        lcscPartNumber: { observed: "C311983", evidence: [] },
        footprintName: { observed: "TSOT-23-6", evidence: [] },
        valueText: { observed: "TPS54302DDCR", evidence: [] },
        regulatorSpec: {
          topology: "BUCK",
          vinMinV: 4.5,
          vinMaxV: 28.0,
          voutV: 3.3,
          maxOutputCurrentMa: 3000,
          minEffectiveOutputCapUf: 10,
          thetaJaCPerW: 118.9,
          maxJunctionTempC: 125,
          efficiencyMinPct: 87,
        },
        pins: [
          { pinNumber: "1", padNumber: "1", logicalName: "GND", electricalType: "gnd", connectedNet: { observed: "GND", evidence: [] } },
          { pinNumber: "2", padNumber: "2", logicalName: "SW", electricalType: "power_out", connectedNet: { observed: "BUCK_SW", evidence: [] } },
          { pinNumber: "3", padNumber: "3", logicalName: "VIN", electricalType: "power_in", connectedNet: { observed: "VIN_12V", evidence: [] } },
        ],
      },
      {
        designator: "L1",
        role: "inductor",
        mpn: { observed: "SWPA5040S100MT", evidence: [] },
        lcscPartNumber: { observed: "C84608", evidence: [] },
        footprintName: { observed: "SMD,5x5mm", evidence: [] },
        valueText: { observed: "10uH", evidence: [] },
        inductorSpec: { inductanceUh: 10, saturationCurrentMa: 2350, dcrMohm: 83 },
        pins: [
          { pinNumber: "1", padNumber: "1", logicalName: "1", electricalType: "passive", connectedNet: { observed: "BUCK_SW", evidence: [] } },
          { pinNumber: "2", padNumber: "2", logicalName: "2", electricalType: "passive", connectedNet: { observed: "3V3", evidence: [] } },
        ],
      },
    ],
    violations: [],
    proposedEcoPlan: [],
  };

  const engine = createDefaultVemreEngine();
  const okViolations = engine.evaluateAll(c).filter((v) => v.rule === "E04_POWER_TREE" || v.rule === "E05_LDO_STABILITY");
  assert.equal(okViolations.length, 0);

  // Overvoltage input rail (30V * 1.1 = 33V > 28V) + overcurrent output (3500mA > 3000mA) must trigger E04
  c.powerRails[0]!.nominalVoltageV = 30.0;
  c.powerRails[1]!.maxPeakCurrentMa = 3500;
  const badViolations = engine.evaluateAll(c).filter((v) => v.rule === "E04_POWER_TREE");
  assert.ok(badViolations.some((v) => v.id === "E04-BUCKVIN-U1"));
  assert.ok(badViolations.some((v) => v.id === "E04-OVERCURR-U1"));
});

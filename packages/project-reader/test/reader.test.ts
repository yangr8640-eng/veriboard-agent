import test from "node:test";
import assert from "node:assert/strict";
import {
  parseResistanceOhms,
  parseCapacitanceUf,
  inferComponentRole,
  parseProtel2PinNets,
  buildContractFromRawExtraction,
} from "../src/index.ts";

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
});

import test from "node:test";
import assert from "node:assert/strict";
import {
  assembleBoard,
  inspectPhysics,
  MOTHER,
  REGULATORS,
  BASELINE_MODEL,
  parts,
  boardPart,
  frozenRows,
  type PCB,
  type SchBlob,
  type Stack,
  type Requirements,
  type Mutation,
} from "../src/index.ts";

const stack: Stack = {
  unit: "mil",
  totalThickness: 62,
  layers: [
    { layerId: 1, zIndex: 1, kind: "copper", thickness: 1.4 },
    { layerId: 361, zIndex: 2, kind: "dielectric", thickness: 59.2 },
    { layerId: 2, zIndex: 3, kind: "copper", thickness: 1.4 },
  ],
};
function synthetic(
  q: Requirements,
  mutations: Mutation[] = [],
  mpnOverrides: Readonly<Record<string, string>> = {}
) {
  const db = new Map<string, { id: string; n: Record<string, string>; x: number; y?: number }>();
  function add(d: string, id: string, n: string | Record<string, string>, x = 100) {
    db.set(d, {
      id,
      x,
      n:
        typeof n === "string"
          ? Object.fromEntries(n.split(" ").map((v, i) => [String(i + 1), v === "-" ? "" : v]))
          : n,
    });
  }
  const industrial = q.family === "industrial",
    standalone = q.family === "standalone";
  if (!industrial) {
    add("USB1", "C165948", {
      A1B12: "GND",
      B1A12: "GND",
      A4B9: "VBUS",
      B4A9: "VBUS",
      A5: "USB_CC1",
      B5: "USB_CC2",
      A6: "USB_DP",
      B6: "USB_DP",
      A7: "USB_DM",
      B7: "USB_DM",
      A8: "",
      B8: "",
      "1": "GND",
      "2": "GND",
      "3": "GND",
      "4": "GND",
    });
    add("U5", "C7519", "USB_DP GND USB_DM USB_DM VBUS USB_DP");
    add("R1", "C23186", "USB_CC1 GND");
    add("R2", "C23186", "USB_CC2 GND");
    add("U1", "C2891839", "GND 3V3 VBUS 3V3");
    add("C1", "C2980800", "3V3 GND");
    add("C3", "C2980800", "VBUS GND");
    const c = q.uart === "CH340C";
    const tx = standalone ? "UART_TXD" : "UART_BRIDGE_TX_MCU_RX";
    const rx = standalone ? "UART_RXD" : "UART_MCU_TX_BRIDGE_RX";
    add(
      "U3",
      c ? "C84681" : "C2977777",
      c
        ? `GND ${tx} ${rx} 3V3 USB_DP USB_DM - - - - - - - - - 3V3`
        : `USB_DP USB_DM GND - 3V3 ${tx} ${rx} 3V3`,
      700
    );
    add("C4", "C14663", "3V3 GND", 730);
    add("C7", "C14663", "3V3 GND", 670);
    if (standalone) add("J1", "C2691448", "GND UART_TXD UART_RXD 3V3");
  } else {
    const mid = q.power === "BUCK_5V_LDO_3V3",
      v = mid ? "5V" : "3V3";
    add("J2", "C2691448", "VIN VIN GND GND");
    add("UB", "C311983", "GND BUCK_SW VIN BUCK_FB - BUCK_BOOT");
    add("L1", "C84608", `BUCK_SW ${v}`);
    add("CB1", "C2980800", "VIN GND");
    add("CB2", "C14663", "VIN GND");
    add("CB3", "C45783", `${v} GND`);
    add("CB4", "C14663", "BUCK_BOOT BUCK_SW");
    add("RB1", mid ? "C14890" : "C23058", `${v} BUCK_FB`);
    add("RB2", "C25804", "BUCK_FB GND");
    if (mid) {
      add("U1", "C2891839", "GND 3V3 5V 3V3");
      add("C1", "C2980800", "3V3 GND");
      add("C3", "C2980800", "5V GND");
    }
  }
  if (!standalone) {
    const uart = industrial ? "- -" : "UART_MCU_TX_BRIDGE_RX UART_BRIDGE_TX_MCU_RX";
    add(
      "U2",
      "C529330",
      `- - - 3V3 GND RESET LED_DRV - ${uart} - - - - - I2C_SCL I2C_SDA SWD_DIO SWD_CLK_BOOT0 -`,
      1000
    );
    const aht = q.sensor === "AHT20";
    add(
      "U4",
      aht ? "C2757850" : "C2909890",
      aht ? "- 3V3 I2C_SCL I2C_SDA GND -" : "I2C_SDA I2C_SCL 3V3 GND GND",
      1400
    );
    add("C2", "C14663", "3V3 GND", 1030);
    add("C5", "C14663", "3V3 GND", 1430);
    add("C6", "C14663", "RESET GND");
    add("R3", "C22843", "I2C_SCL 3V3");
    add("R4", "C22843", "I2C_SDA 3V3");
    add("R6", "C25804", "SWD_CLK_BOOT0 GND");
    add("J1", "C2691448", "3V3 SWD_DIO SWD_CLK_BOOT0 GND");
  }
  for (let i = 0; i < q.leds; i++) {
    add("LED" + (i + 1), "C72043", `GND LED_A${i}`);
    add("RL" + i, "C21190", `${standalone || i ? "3V3" : "LED_DRV"} LED_A${i}`);
  }
  let vbusWidth = 10;
  for (const { op, target, args } of mutations) {
    const [d, p] = target.split(".");
    const item = db.get(d!)!;
    if (op === "REMOVE") db.delete(target);
    if (op === "REPLACE") item.id = String(args[0]);
    if (op === "MOVE") {
      item.x = Number(args[0]);
      item.y = Number(args[1]);
    }
    if (op === "WIDTH_ALL") vbusWidth = Number(args[0]);
    if (op === "REWIRE") item.n[p!] = String(args[0]);
    if (op === "SWAP_NETS") {
      const other = String(args[0]).split(".")[1]!;
      [item.n[p!], item.n[other]] = [item.n[other]!, item.n[p!]!];
    }
  }
  const sch: SchBlob = { pins: [], ports: [], wires: [], jlc: { components: {} } };
  const pcb: PCB = {
    parts: [],
    pads: [],
    lines: [],
    vias: [],
    unsupportedCopperCount: 0,
    outline: { minX: 0, minY: 0, maxX: 1800, maxY: 1200 },
  };
  const groups = new Map<string, string[]>();
  let count = 0;
  for (const [d, v] of db) {
    const props = {
      Designator: d,
      "Supplier Part": v.id,
      "Manufacturer Part": mpnOverrides[d] ?? boardPart(v.id).mpn,
    };
    const pinInfoMap: Record<string, { number: string; net: string }> = {};
    sch.jlc.components[d] = { props, pinInfoMap };
    pcb.parts.push({ id: d, designator: d, x: v.x, y: v.y ?? 100, rotation: 0, layer: 1 });
    for (const [num, n] of Object.entries(v.n)) {
      const ref = d + "." + num,
        y = ++count;
      pinInfoMap[num] = { number: num, net: n };
      sch.pins.push({ ref, x: 10, y, noConnected: !n });
      pcb.pads.push({
        id: ref,
        ref,
        net: n,
        x: v.x,
        y: (v.y ?? 100) + y * 0.01,
        layer: 1,
        contacts: [],
        metallization: true,
        hole: null,
      });
      if (n) {
        sch.ports.push({ x: 20, y, name: n, net: n });
        sch.wires.push({ line: [10, y, 20, y], net: "" });
        const arr = groups.get(n) ?? [];
        arr.push(ref);
        groups.set(n, arr);
      }
    }
  }
  let text = "PROTEL NETLIST 2.0\n";
  for (const [n, refs] of groups) {
    text += "(\n" + n + "\n" + refs.map((r) => r.replace(".", "-") + " X Passive").join("\n") + "\n)\n";
    for (let i = 1; i < refs.length; i++) {
      const id = "trace" + pcb.lines.length;
      const a = pcb.pads.find((p) => p.id === refs[0])!,
        b = pcb.pads.find((p) => p.id === refs[i])!;
      a.contacts.push(id);
      b.contacts.push(id);
      pcb.lines.push({
        id,
        net: n,
        layer: 1,
        width: n === "VBUS" ? vbusWidth : 10,
        a: { x: a.x, y: a.y },
        b: { x: b.x, y: b.y },
        contacts: [],
      });
    }
  }
  return assembleBoard(sch, text, pcb, stack);
}

test("all feasible dev topology requirements", () => {
  const cases = frozenRows("dev").filter((r) => r.track === "B01" && r.kind === "feasible");
  assert.equal(cases.length, 16);
  for (const r of cases) {
    const q = r.truth.requirements!;
    assert.deepEqual(inspectPhysics(synthetic(q), q).faults, [], r.id);
  }
});

test("twelve independent mutation mechanisms and clean restoration", () => {
  const seen = new Set<string>();
  const cases = frozenRows("dev").filter((r) => r.track === "B02");
  for (const r of cases) {
    const b = synthetic(MOTHER, r.setup.mutations);
    const result = inspectPhysics(b, MOTHER, r.input, "repair");
    assert.deepEqual(result.faults, [...r.truth.faults!].sort(), r.id);
    for (const k of result.faults) seen.add(k);
    assert.deepEqual(inspectPhysics(synthetic(MOTHER), MOTHER, r.input, "repair").faults, []);
  }
  assert.equal(seen.size, 12);
});

test("board supplement does not expand procurement catalog", () => {
  assert.equal(parts.size, 45);
  assert.equal(parts.has("C23058"), false);
  assert.equal(parts.has("C14890"), false);
  assert.equal(boardPart("C23058").value, "45.3kΩ");
  assert.equal(boardPart("C14890").value, "73.2kΩ");
  assert.equal(boardPart("C2980800").role, "capacitor");
  assert.equal(boardPart("C45783").role, "capacitor");
  assert.equal(boardPart("C311983").mpn, "TPS54302DDCR");
  assert.throws(() => boardPart("INVALID"), /UNKNOWN_BOARD_SKU/);
});

test("both Buck divider reference voltages are independently reproduced", () => {
  for (const [power, expected] of [
    ["BUCK_3V3", 3.29588],
    ["BUCK_5V_LDO_3V3", 4.95872],
  ] as const) {
    const q = frozenRows("dev").find(
      (r) => r.track === "B01" && r.truth.requirements?.power === power
    )!.truth.requirements!;
    const result = inspectPhysics(synthetic(q), q);
    const buck = result.measurements.buck as { voltage: number };
    assert.deepEqual(result.faults, []);
    assert(Math.abs(buck.voltage - expected) < 1e-9);
  }
});

test("valid resistor SKU in wrong divider must not pass", () => {
  const q = frozenRows("dev").find(
    (r) => r.track === "B01" && r.truth.requirements?.power === "BUCK_3V3"
  )!.truth.requirements!;
  const wrong = synthetic(q, [{ op: "REPLACE", target: "RB1", args: ["C14890"] }]);
  assert.throws(() => inspectPhysics(wrong, q), /BUCK_VOUT/);
});

test("supplemental SKU cannot conceal forged manufacturer part", () => {
  const q = frozenRows("dev").find(
    (r) => r.track === "B01" && r.truth.requirements?.power === "BUCK_3V3"
  )!.truth.requirements!;
  assert.throws(
    () => synthetic(q, [], { UB: "TPS54302DDCR-FAKE" }),
    /MPN_MISMATCH:UB:C311983/
  );
  assert.throws(() => synthetic(q, [], { RB1: "0603WAF7322T5E" }), /MPN_MISMATCH:RB1:C23058/);
  assert.throws(
    () => synthetic(MOTHER, [], { U2: "STM32G030F6P6TR-FAKE" }),
    /MPN_MISMATCH:U2:C529330/
  );
  assert.throws(
    () => synthetic(MOTHER, [], { C1: "CL21A106KAYNNNE-FAKE" }),
    /MPN_MISMATCH:C1:C2980800/
  );
});

test("CC resistor on VBUS is not an independent Rd", () => {
  const b = synthetic(MOTHER, [
    { op: "REWIRE", target: "USB1.A5", args: ["VBUS"] },
    { op: "REWIRE", target: "R1.1", args: ["VBUS"] },
  ]);
  assert.throws(() => inspectPhysics(b), /CC_NET_NOT_PRIVATE/);
});

test("UART cannot silently merge with USB_DP", () => {
  const b = synthetic(MOTHER, [
    { op: "REWIRE", target: "U3.6", args: ["USB_DP"] },
    { op: "REWIRE", target: "U2.10", args: ["USB_DP"] },
  ]);
  assert.throws(() => inspectPhysics(b), /UART_UNEXPECTED_ENDPOINT/);
});

test("Buck switch node cannot alias downstream 3V3", () => {
  const q = frozenRows("dev").find(
    (r) => r.truth.requirements?.power === "BUCK_5V_LDO_3V3"
  )!.truth.requirements!;
  const b = synthetic(
    q,
    ["UB.2", "L1.1", "CB4.2"].map((target) => ({
      op: "REWIRE",
      target,
      args: ["3V3"],
    }))
  );
  assert.throws(() => inspectPhysics(b, q), /BUCK_SHORT/);
});

test("I2C and SWDIO cannot share one copper network", () => {
  const b = synthetic(
    MOTHER,
    ["U2.18", "J1.2"].map((target) => ({
      op: "REWIRE",
      target,
      args: ["I2C_SCL"],
    }))
  );
  assert.throws(() => inspectPhysics(b), /MCU_NET_ALIAS/);
});

test("NRST filter cannot conceal direct VBUS connection", () => {
  const b = synthetic(
    MOTHER,
    ["U2.6", "C6.1"].map((target) => ({
      op: "REWIRE",
      target,
      args: ["VBUS"],
    }))
  );
  assert.throws(() => inspectPhysics(b), /DIGITAL_RAIL_OVERVOLTAGE:U2\.6:VBUS/);
});

test("LED cannot bypass its resistor by tying anode to VBUS", () => {
  const b = synthetic(
    MOTHER,
    ["LED1.2", "RL0.2"].map((target) => ({
      op: "REWIRE",
      target,
      args: ["VBUS"],
    }))
  );
  assert.throws(() => inspectPhysics(b), /LED_ANODE_NOT_PRIVATE/);
});

test("industrial VIN cannot energize an unused MCU GPIO", () => {
  const q = frozenRows("dev").find(
    (r) => r.truth.requirements?.power === "BUCK_3V3"
  )!.truth.requirements!;
  const b = synthetic(q, [
    { op: "REWIRE", target: "U2.1", args: ["VIN"] },
  ]);
  assert.throws(() => inspectPhysics(b, q), /DIGITAL_RAIL_OVERVOLTAGE:U2\.1:VIN/);
});

test("USB VBUS cannot energize an unused bridge output", () => {
  const b = synthetic(MOTHER, [
    { op: "REWIRE", target: "U3.4", args: ["VBUS"] },
  ]);
  assert.throws(() => inspectPhysics(b), /DIGITAL_RAIL_OVERVOLTAGE:U3\.4:VBUS/);
});

test("exported physical policy cannot be weakened at runtime", () => {
  for (const value of [MOTHER, REGULATORS, BASELINE_MODEL, BASELINE_MODEL.esrMilliOhm])
    assert(Object.isFrozen(value));
  assert.equal(Reflect.set(MOTHER, "maxPadDistanceUm", 99999), false);
  assert.equal(Reflect.set(REGULATORS, "length", 0), false);
  assert.equal(MOTHER.maxPadDistanceUm, 3000);
});

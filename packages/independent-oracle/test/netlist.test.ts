import test from "node:test";
import assert from "node:assert/strict";
import { verifyFourWay, canvasNets, type SchBlob } from "../src/netlist.ts";

const sch: SchBlob = {
  pins: [
    { ref: "USB1.B5", x: 285, y: 865, noConnected: false },
    { ref: "USB1.B8", x: 285, y: 935, noConnected: true },
  ],
  ports: [{ x: 265, y: 865, name: "USB_CC2", net: "USB_CC2" }],
  wires: [{ line: [265, 865, 285, 865], net: "" }],
  jlc: {
    components: {
      a: {
        props: { Designator: "USB1" },
        pinInfoMap: {
          B5: { number: "B5", net: "USB_CC2" },
          B8: { number: "B8", net: "" },
        },
      },
    },
  },
};
const text = "PROTEL NETLIST 2.0\r\n(\r\nUSB_CC2 \r\nUSB1-B5 TYPE-C-CC2 Passive\r\n)";
const pads = [
  { ref: "USB1.B5", net: "USB_CC2", contacts: [] as string[] },
  { ref: "USB1.B8", net: "", contacts: [] as string[] },
];

test("native singleton CC net remains observable", () => {
  assert.equal(verifyFourWay(sch, text, pads).get("USB1.B5"), "USB_CC2");
});
test("PCB cannot conceal inconsistent Protel2", () => {
  assert.throws(() => verifyFourWay(sch, text.replace("USB_CC2", "GND"), pads));
});
test("JLC disagreement and NC copper contact must fail", () => {
  const a = structuredClone(sch),
    b = structuredClone(pads);
  a.jlc.components.a!.pinInfoMap.B5!.net = "GND";
  b[1]!.contacts.push("copper");
  assert.throws(() => verifyFourWay(a, text, pads));
  assert.throws(() => verifyFourWay(sch, text, b));
});
test("T junction is connected; conflicting labels are rejected", () => {
  const a = structuredClone(sch);
  a.wires.push({ line: [275, 865, 275, 885], net: "" });
  a.ports.push({ x: 275, y: 885, name: "GND", net: "GND" });
  assert.throws(() => canvasNets(a), /SCH_SHORT/);
});
test("duplicate Protel membership is rejected", () => {
  assert.throws(() => verifyFourWay(sch, text + "\n(\nGND\nUSB1-B5\n)", pads));
});

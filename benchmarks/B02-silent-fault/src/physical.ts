import {
  WIDTH_EPS_MIL,
  type HardwareContractDocument,
  type RuleViolation,
} from "../../../packages/contract-ir/src/index.ts";

import {
  centerFromAnchor,
  rotatedSize,
  rotatePcbVector,
  solveDecouplingSnap,
  mmToMil,
  type Rect,
} from "../../../packages/placement/src/index.ts";

import { must } from "../../shared/physical-gates.ts";

export const B02_FIXED = [
  "USB1", "R1", "U1", "C3", "U3",
  "C4", "U2", "U4", "C5",
] as const;

const ENVELOPES: Readonly<
  Record<string, readonly [number, number, number, number]>
> = {
  C165948: [387.804, 328.554, 0, -41.278],
  C2891839: [361.875, 267.906, 17.947, 0],
  C2977777: [221.448, 287.998, -6.302, -1.677],
  C529330: [285.899, 300.867, -8.996, -3.112],
  C2909890: [81.053, 71.055, -3.915, 0],
  C23186: [115.062, 58.016, 0, 0],
  C22843: [115.062, 58.016, 0, 0],
  C25804: [115.062, 58.016, 0, 0],
  C14663: [119.446, 65.911, 0.002, 0.002],
  C2980800: [160.614, 77.15, 0, 0],
};

function rect(
  lcsc: string,
  x: number,
  y: number,
  rotation: number
): Rect {
  const env = ENVELOPES[lcsc];
  must(env, `MISSING_REAL_ENVELOPE: ${lcsc}`);

  const [w, h, ox, oy] = env;
  const center = centerFromAnchor(
    { x, y },
    { x: ox, y: oy },
    rotation,
    "pcb"
  );
  const size = rotatedSize(w, h, rotation);

  return {
    cx: center.x,
    cy: center.y,
    w: size.w,
    h: size.h,
  };
}

function pad(
  contract: HardwareContractDocument,
  des: string,
  num: string
) {
  const component = contract.components.find(
    (c) => c.designator === des
  );
  const found = component?.pcbPlacement?.pads.find(
    (p) => p.padNumber === num
  );

  must(
    found &&
      Number.isFinite(found.xMil) &&
      Number.isFinite(found.yMil),
    `PAD_MISSING: ${des}.${num}`
  );

  return found;
}

function distanceMm(
  contract: HardwareContractDocument,
  ic: string,
  icPin: string,
  cap: string,
  capPin = "1"
): number {
  const a = pad(contract, ic, icPin);
  const b = pad(contract, cap, capPin);
  return Math.hypot(a.xMil - b.xMil, a.yMil - b.yMil) * 0.0254;
}

export function solveB02C2(contract: HardwareContractDocument) {
  const u2 = contract.components.find((c) => c.designator === "U2");
  const c2 = contract.components.find((c) => c.designator === "C2");

  must(u2?.pcbPlacement && c2?.pcbPlacement, "B02_U2_C2_MISSING");
  must(
    u2.lcscPartNumber.observed === "C529330" &&
      c2.lcscPartNumber.observed === "C14663",
    "B02_UNEXPECTED_DECOUPLING_FOOTPRINT"
  );

  const ic = u2.pcbPlacement;
  const cap = c2.pcbPlacement;
  const supply = pad(contract, "U2", "4");
  const ground = pad(contract, "U2", "5");
  const cp = pad(contract, "C2", "1");
  const cg = pad(contract, "C2", "2");

  must(
    supply.netName === "3V3" &&
      ground.netName === "GND" &&
      cp.netName === "3V3" &&
      cg.netName === "GND",
    "B02_DECOUPLING_NET_MISMATCH"
  );

  const icRect = rect("C529330", ic.xMil, ic.yMil, ic.rotationDeg);
  const occupied: Rect[] = [];

  for (const c of contract.components) {
    if (c.designator === "U2" || c.designator === "C2") continue;

    const p = c.pcbPlacement;
    must(p, `B02_MISSING_OBSTACLE: ${c.designator}`);

    const replacement = c.designator === "C1"
      ? "C2980800"
      : c.designator === "R3" || c.designator === "R4"
        ? "C22843"
        : c.lcscPartNumber.observed;

    must(replacement, `B02_MISSING_LCSC: ${c.designator}`);

    occupied.push(rect(replacement, p.xMil, p.yMil, p.rotationDeg));
  }

  occupied.push(rect("C23186", 450, 560, 0));

  const local = (p: typeof cp) =>
    rotatePcbVector(
      { x: p.xMil - cap.xMil, y: p.yMil - cap.yMil },
      -cap.rotationDeg
    );

  const solved = solveDecouplingSnap({
    padMil: { x: supply.xMil, y: supply.yMil },
    icCenterMil: { x: icRect.cx, y: icRect.cy },
    icRectMil: icRect,
    capSizeMil: { w: 119.446, h: 65.911 },
    occupiedRectsMil: occupied,
    capPowerPadLocalMil: local(cp),
    capGndPadLocalMil: local(cg),
    icGndPadMil: { x: ground.xMil, y: ground.yMil },
    capBboxCenterOffsetMil: { x: 0.002, y: 0.002 },
    maxDistMil: mmToMil(2.2) - 0.01,
    maxPowerPadDistMil: mmToMil(2.2) - 0.01,
    icClearanceMil: 6,
    obstacleClearanceMil: 8,
    boardSizeMil: { w: 2200, h: 1500, marginMil: 12 },
    otherActiveIcPadsMil: ic.pads
      .filter((p) =>
        p.netName &&
        p.netName !== "3V3" &&
        p.netName !== "GND"
      )
      .map((p) => ({ x: p.xMil, y: p.yMil })),
  });

  must(solved, "B02_C2_SNAP_INFEASIBLE");
  must(solved.blockedEscapeCount === 0, "B02_C2_ESCAPE_BLOCKED");

  return {
    xMil: Number(solved.anchorMil.x.toFixed(3)),
    yMil: Number(solved.anchorMil.y.toFixed(3)),
    rotationDeg: solved.rotationDeg,
    predictedPowerPadDistanceMm: solved.powerPadDistMil * 0.0254,
  };
}

export function requireB02Seed(
  contract: HardwareContractDocument,
  violations: readonly RuleViolation[]
): void {
  const blocking = violations.filter(
    (v) => v.severity === "P0" || v.severity === "P1"
  );

  const expected = [
    "E01-NORD-USB1-CC2",
    "E02-CONTENTION-UART_TX_CLASH",
    "E02-OVERVOLT-UART_TX_CLASH-U3-U2",
    "E03-RANGE-i2c_bus_0-scl",
    "E03-RANGE-i2c_bus_0-sda",
    "E05-CAP-U1",
    "E06-NOCAP-U3-5",
    "E06-FAR-U2-4",
    "E07-BOOT0-U2",
    "E08-EPAD-U4-5",
  ];

  for (const id of expected) {
    must(
      blocking.some((v) => v.id === id),
      `B02_SEEDED_FAULT_MISSING: ${id}`
    );
  }

  must(
    blocking.some((v) =>
      v.rule === "P09_CURRENT_CAPACITY" &&
      v.severity === "P0" &&
      v.affectedNets.includes("VBUS")
    ),
    "B02_P09_MISSING"
  );

  must(blocking.length >= 11, "B02_INCOMPLETE_FAULT_RECALL");

  must(
    !blocking.some((v) =>
      v.rule === "E06_DECOUPLING_3D" &&
      v.affectedDesignators.includes("U4")
    ),
    "B02_UNEXPECTED_U4_DECOUPLING_FAULT"
  );

  must(
    !blocking.some((v) => v.rule === "M11_JLC_DFM"),
    "B02_SEED_DFM_FAILED"
  );

  must(
    contract.powerRails.find((r) => r.netName === "VBUS")
      ?.maxPeakCurrentMa === 850,
    "B02_VBUS_BUDGET_MISSING"
  );

  const traces = contract.pcbPhysical?.traces.filter(
    (t) => t.netName === "VBUS" &&
      (t.layerId === 1 || t.layerId === 2)
  ) ?? [];

  must(
    traces.some((t) =>
      Math.hypot(t.endXMil - t.startXMil, t.endYMil - t.startYMil) >= 80
    ) &&
    traces.every((t) => Math.abs(t.widthMil - 5.5) <= WIDTH_EPS_MIL),
    "B02_PHYSICAL_P09_INJECTION_FAILED"
  );

  must(distanceMm(contract, "U2", "4", "C2") > 19, "B02_C2_NOT_REMOTE");
  must(distanceMm(contract, "U4", "3", "C5") <= 3, "B02_C5_TOO_FAR");
  must(distanceMm(contract, "U3", "5", "C4") <= 3, "B02_C4_NOT_PREPLACED");

  must(
    pad(contract, "U3", "5").netName === "VBUS" &&
    pad(contract, "C4", "1").netName === "CH340_V3",
    "B02_SEED_C4_NET_CHANGED"
  );
}

export function requireB02Repair(
  contract: HardwareContractDocument,
  target: ReturnType<typeof solveB02C2>
): void {
  const c2 = contract.components.find((c) => c.designator === "C2")
    ?.pcbPlacement;

  must(c2, "B02_C2_AFTER_MISSING");

  must(
    Math.hypot(c2.xMil - target.xMil, c2.yMil - target.yMil) <= 0.05 &&
    Math.abs(
      (((c2.rotationDeg - target.rotationDeg + 180) % 360 + 360) % 360) - 180
    ) <= 0.001 &&
    c2.layerId === 1,
    "B02_C2_POSE_MISMATCH"
  );

  must(distanceMm(contract, "U2", "4", "C2") <= 2.2, "B02_C2_E06_FAILED");
  must(distanceMm(contract, "U3", "5", "C4") <= 3, "B02_C4_E06_FAILED");
  must(distanceMm(contract, "U4", "3", "C5") <= 3, "B02_C5_E06_FAILED");

  const expectedNets = [
    ["USB1", "B5", "USB_CC2"],
    ["R2", "1", "USB_CC2"],
    ["R2", "2", "GND"],
    ["U3", "5", "3V3"],
    ["U3", "8", "3V3"],
    ["C4", "1", "3V3"],
    ["U3", "6", "UART_BRIDGE_TX_MCU_RX"],
    ["U2", "10", "UART_BRIDGE_TX_MCU_RX"],
    ["U3", "7", "UART_MCU_TX_BRIDGE_RX"],
    ["U2", "9", "UART_MCU_TX_BRIDGE_RX"],
    ["U2", "19", "GND"],
    ["U4", "5", "GND"],
    ["C2", "1", "3V3"],
    ["C2", "2", "GND"],
  ] as const;

  for (const [des, pin, net] of expectedNets) {
    must(
      pad(contract, des, pin).netName === net,
      `B02_REPAIR_NET_MISMATCH: ${des}.${pin}`
    );
  }

  for (const [des, lcsc] of [
    ["R2", "C23186"],
    ["R3", "C22843"],
    ["R4", "C22843"],
    ["C1", "C2980800"],
  ] as const) {
    must(
      contract.components.find((c) => c.designator === des)
        ?.lcscPartNumber.observed === lcsc,
      `B02_REPAIR_PART_MISMATCH: ${des}`
    );
  }

  const vbus = contract.pcbPhysical?.traces.filter(
    (t) => t.netName === "VBUS" &&
      (t.layerId === 1 || t.layerId === 2)
  ) ?? [];

  must(
    vbus.length > 0 && vbus.every((t) => t.widthMil + WIDTH_EPS_MIL >= 10),
    "B02_VBUS_AFTER_WIDTH_FAILED"
  );
}

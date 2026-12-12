/**
 * @veriboard/placement/schematic
 * Zone-column topological schematic layout engine using real library symbol geometry
 * and NetPort text-corridor width reservations (zero hardcoded designators or slots).
 */

import type {
  ComponentContract,
  HardwareContractDocument,
} from "../../contract-ir/src/index.ts";
import type { SymbolGeometry } from "../../device-resolver/src/geometry.ts";
import { anchorFromCenter, extractSymbolEnvelope } from "./geometry.ts";
import {
  computeStructuralKey,
  isGroundNetName,
  PRIMARY_ROLES,
  type OwnershipResult,
} from "./ownership.ts";

export interface SchematicPlacementSlot {
  designator: string;
  libraryUuid: string;
  deviceUuid: string;
  x: number;
  y: number;
  rotation: number;
  valueText: string;
}

export type FunctionalZoneId =
  | "entry"
  | "protection"
  | "power"
  | "bridge"
  | "compute"
  | "debug"
  | "peripheral";

export const ORDERED_ZONES: readonly FunctionalZoneId[] = [
  "entry",
  "protection",
  "power",
  "bridge",
  "compute",
  "debug",
  "peripheral",
];

export interface SchematicPlacementResult {
  slots: SchematicPlacementSlot[];
  warnings: string[];
}

export function isPowerEntryHeader(
  comp: ComponentContract,
  contract: HardwareContractDocument
): boolean {
  if (comp.role !== "header") return false;
  if (comp.pins.some((p) => p.electricalType === "power_out")) {
    return true;
  }
  const railSet = new Set(contract.powerRails.map((r) => r.netName.trim()));
  const ifaceNets = new Set<string>();
  for (const iface of contract.interfaces) {
    for (const n of Object.values(iface.nets)) {
      if (n) ifaceNets.add(n.trim());
    }
  }
  const nonGndNets = comp.pins
    .map((p) => p.connectedNet.required?.trim() ?? "")
    .filter((n) => Boolean(n) && !isGroundNetName(n));
  if (nonGndNets.length === 0) return false;
  return (
    nonGndNets.every((n) => railSet.has(n) && !ifaceNets.has(n)) &&
    comp.pins.some((p) => isGroundNetName(p.connectedNet.required))
  );
}

export function classifyPrimaryZone(
  comp: ComponentContract,
  contract: HardwareContractDocument
): FunctionalZoneId {
  switch (comp.role) {
    case "usb_c_receptacle":
      return "entry";
    case "header":
      return isPowerEntryHeader(comp, contract) ? "entry" : "debug";
    case "esd_diode":
      return "protection";
    case "ldo":
    case "dcdc":
      return "power";
    case "usb_uart_bridge":
      return "bridge";
    case "mcu":
      return "compute";
    case "led":
      return "debug";
    case "sensor":
      return "peripheral";
    default:
      return "power";
  }
}

function classifyOrphanPassiveZone(
  comp: ComponentContract,
  contract: HardwareContractDocument
): FunctionalZoneId {
  if (comp.role === "inductor") return "power";
  const i2cNets = new Set<string>();
  for (const iface of contract.interfaces) {
    if (iface.protocol === "I2C") {
      if (iface.nets.scl) i2cNets.add(iface.nets.scl.trim());
      if (iface.nets.sda) i2cNets.add(iface.nets.sda.trim());
    }
  }
  for (const p of comp.pins) {
    const net = p.connectedNet.required?.trim();
    if (net && i2cNets.has(net)) {
      return "peripheral";
    }
  }
  return "power";
}

const PRIMARY_ZONE_ROLE_RANK: Readonly<Record<string, number>> = {
  usb_c_receptacle: 0,
  esd_diode: 1,
  dcdc: 2,
  ldo: 3,
  usb_uart_bridge: 4,
  mcu: 5,
  header: 6,
  led: 7,
  sensor: 8,
};

const PASSIVE_ROLE_RANK: Readonly<Record<string, number>> = {
  inductor: 0,
  capacitor: 1,
  resistor: 2,
};

function snapGrid10(val: number): number {
  return Math.round(val / 10) * 10;
}

export function placeSchematic(
  contract: HardwareContractDocument,
  symbolGeomByLcsc: ReadonlyMap<string, SymbolGeometry | null | undefined>,
  ownership: OwnershipResult
): SchematicPlacementResult {
  const warnings: string[] = [];

  const indexed = contract.components.map((comp, idx) => ({
    comp,
    idx,
    structKey: computeStructuralKey(comp),
  }));

  const primaries = indexed
    .filter(({ comp }) => PRIMARY_ROLES.has(comp.role))
    .sort((a, b) => {
      const ra = PRIMARY_ZONE_ROLE_RANK[a.comp.role] ?? 99;
      const rb = PRIMARY_ZONE_ROLE_RANK[b.comp.role] ?? 99;
      if (ra !== rb) return ra - rb;
      if (a.structKey !== b.structKey) return a.structKey < b.structKey ? -1 : 1;
      return a.idx - b.idx;
    });

  const ownedPassivesByPrimary = new Map<
    string,
    Array<{ comp: ComponentContract; idx: number; structKey: string }>
  >();
  const orphanPassives: Array<{ comp: ComponentContract; idx: number; structKey: string }> = [];

  for (const item of indexed) {
    if (PRIMARY_ROLES.has(item.comp.role)) continue;
    const owner = ownership.ownerByDesignator.get(item.comp.designator) ?? null;
    if (owner) {
      const list = ownedPassivesByPrimary.get(owner) ?? [];
      list.push(item);
      ownedPassivesByPrimary.set(owner, list);
    } else {
      orphanPassives.push(item);
    }
  }

  for (const list of ownedPassivesByPrimary.values()) {
    list.sort((a, b) => {
      const ra = PASSIVE_ROLE_RANK[a.comp.role] ?? 99;
      const rb = PASSIVE_ROLE_RANK[b.comp.role] ?? 99;
      if (ra !== rb) return ra - rb;
      if (a.structKey !== b.structKey) return a.structKey < b.structKey ? -1 : 1;
      return a.idx - b.idx;
    });
  }
  orphanPassives.sort((a, b) => {
    const ra = PASSIVE_ROLE_RANK[a.comp.role] ?? 99;
    const rb = PASSIVE_ROLE_RANK[b.comp.role] ?? 99;
    if (ra !== rb) return ra - rb;
    if (a.structKey !== b.structKey) return a.structKey < b.structKey ? -1 : 1;
    return a.idx - b.idx;
  });

  const columns = new Map<FunctionalZoneId, ComponentContract[]>();
  for (const z of ORDERED_ZONES) {
    columns.set(z, []);
  }

  for (const p of primaries) {
    const zone = classifyPrimaryZone(p.comp, contract);
    const col = columns.get(zone)!;
    col.push(p.comp);
    const owned = ownedPassivesByPrimary.get(p.comp.designator) ?? [];
    for (const ow of owned) {
      col.push(ow.comp);
    }
  }

  for (const orph of orphanPassives) {
    const zone = classifyOrphanPassiveZone(orph.comp, contract);
    columns.get(zone)!.push(orph.comp);
  }

  const envelopeByDes = new Map<
    string,
    { w: number; h: number; offsetX: number; offsetY: number }
  >();
  for (const comp of contract.components) {
    const lcsc = comp.lcscPartNumber.required?.trim().toUpperCase() ?? "";
    const sym = lcsc ? symbolGeomByLcsc.get(lcsc) : undefined;
    const env = extractSymbolEnvelope(sym, { w: 80, h: 60 });
    if (env.isFallback) {
      warnings.push(
        `Missing symbolGeometry for ${lcsc || "UNSPECIFIED_LCSC"} (${comp.mpn.required ?? comp.role}); using 80x60 fallback.`
      );
    }
    envelopeByDes.set(comp.designator, {
      w: env.w,
      h: env.h,
      offsetX: env.bboxCenterOffset.x,
      offsetY: env.bboxCenterOffset.y,
    });
  }

  // Determine maximum vertical column span so all placed coordinates stay cleanly inside positive canvas space
  let maxColumnSpan = 0;
  for (const z of ORDERED_ZONES) {
    const items = columns.get(z)!;
    if (items.length <= 1) continue;
    let span = 0;
    for (let i = 0; i < items.length - 1; i++) {
      const curEnv = envelopeByDes.get(items[i]!.designator)!;
      const nextEnv = envelopeByDes.get(items[i + 1]!.designator)!;
      const step = snapGrid10(Math.max(curEnv.h + 60, curEnv.h / 2 + nextEnv.h / 2 + 100));
      span += step;
    }
    if (span > maxColumnSpan) maxColumnSpan = span;
  }

  const startY = Math.max(900, snapGrid10(maxColumnSpan + 200));
  let cursorX = 200;
  const slotByDes = new Map<string, SchematicPlacementSlot>();

  for (const z of ORDERED_ZONES) {
    const items = columns.get(z)!;
    if (items.length === 0) continue;

    let maxBBoxW = 80;
    let maxNetChars = 4;
    for (const comp of items) {
      const env = envelopeByDes.get(comp.designator)!;
      if (env.w > maxBBoxW) maxBBoxW = env.w;
      for (const pin of comp.pins) {
        const net = pin.connectedNet.required?.trim() ?? "";
        if (net.length > maxNetChars) maxNetChars = net.length;
      }
    }

    const colWidth = maxBBoxW + 2 * (maxNetChars * 6 + 40);
    const colCenterX = snapGrid10(cursorX + colWidth / 2);

    let cursorY = startY;
    for (let i = 0; i < items.length; i++) {
      const comp = items[i]!;
      if (!comp.deviceUuid || !comp.libraryUuid) {
        throw new Error(
          `Schematic placement error: component ${comp.mpn.required ?? comp.role} missing deviceUuid or libraryUuid`
        );
      }
      const env = envelopeByDes.get(comp.designator)!;
      const anchor = anchorFromCenter(
        { x: colCenterX, y: cursorY },
        { x: env.offsetX, y: env.offsetY },
        0,
        "sch"
      );

      slotByDes.set(comp.designator, {
        designator: comp.designator,
        libraryUuid: comp.libraryUuid,
        deviceUuid: comp.deviceUuid,
        x: snapGrid10(anchor.x),
        y: snapGrid10(anchor.y),
        rotation: 0,
        valueText: comp.valueText.required ?? comp.mpn.required ?? comp.role,
      });

      if (i < items.length - 1) {
        const nextEnv = envelopeByDes.get(items[i + 1]!.designator)!;
        const step = snapGrid10(Math.max(env.h + 60, env.h / 2 + nextEnv.h / 2 + 100));
        cursorY -= step;
      }
    }

    cursorX += snapGrid10(colWidth + 40);
  }

  // Emit slots preserving input `contract.components` order
  const slots: SchematicPlacementSlot[] = contract.components.map((c) => {
    const s = slotByDes.get(c.designator);
    if (!s) {
      throw new Error(`Internal schematic placement missing slot for ${c.mpn.required ?? c.role}`);
    }
    return s;
  });

  return { slots, warnings };
}

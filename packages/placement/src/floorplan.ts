/**
 * @veriboard/placement/floorplan
 * Metric (`mm`) functional-zone PCB floorplanner with:
 * - Edge connector docking (`usb_c_receptacle`, `dc_input`, `swd`/`uart_header`),
 * - `2.6mm` IC decoupling-ring keepout reservation & escape-aware pad-side capacitor placement,
 * - Adaptive column allocation with `v0` / `v1` / `v2` deterministic layout variants,
 * - Strict board-envelope (`0.3mm` margin), copper-to-edge (`>= 10.5mil`), E09 (`<= 9.8mm`),
 *   and unified pairwise collision rejection (`PlacementInfeasibleError`),
 * - Thermal keepout (`10mm`) warning audit between heat sources (`ldo`/`dcdc`) and `sensor`s.
 */

import type {
  ComponentContract,
  HardwareContractDocument,
} from "../../contract-ir/src/index.ts";
import type { FootprintGeometry } from "../../device-resolver/src/geometry.ts";
import { solveDecouplingSnap } from "./decoupling.ts";
import {
  anchorFromCenter,
  extractFootprintEnvelopeMm,
  inflate,
  insideBoard,
  mmToMil,
  normalizeRotation,
  overlaps,
  rotatedSize,
  rotatePcbVector,
  type NormalizedFootprintEnvelopeMm,
  type OrthogonalRotation,
  type Point2D,
  type Rect,
} from "./geometry.ts";
import {
  computeStructuralKey,
  IC_ROLES,
  isGroundNetName,
  PRIMARY_ROLES,
  type DecouplingPair,
  type OwnershipResult,
} from "./ownership.ts";
import {
  classifyPrimaryZone,
  isPowerEntryHeader,
  type FunctionalZoneId,
} from "./schematic.ts";

export type PlacementVariant = "v0" | "v1" | "v2";

export const HEAT_KEEPOUT_MM = 10.0;
export const DECOUPLING_RING_MM = 2.6;
export const DECOUPLING_MATE_CLEARANCE_MM = 0.16;
export const BOARD_EDGE_MARGIN_MM = 0.3;
export const MIN_COPPER_EDGE_MM = 0.32; // > 0.29972mm (11.8mil) JLCEDA 1oz boardOutlineClearance & 10mil M11-EDGE

export interface PcbPlacementSlot {
  designator: string;
  xMil: number;
  yMil: number;
  rotationDeg: number;
  layerId: number;
}

export interface PlacePcbOptions {
  boardWmm: number;
  boardHmm: number;
  variant?: PlacementVariant;
}

export interface PcbPlacementResult {
  slots: PcbPlacementSlot[];
  rectsMmByDesignator: Map<string, Rect>;
  centersMmByDesignator: Map<string, Point2D>;
  warnings: string[];
}

export class PlacementInfeasibleError extends Error {
  public readonly conflictingDesignators: string[];
  public readonly boardWmm: number;
  public readonly boardHmm: number;
  public readonly requiredWidthMm: number;
  public readonly requiredHeightMm: number;
  public readonly deficitMm: { widthMm: number; heightMm: number };

  public constructor(args: {
    message: string;
    conflictingDesignators: string[];
    boardWmm: number;
    boardHmm: number;
    requiredWidthMm: number;
    requiredHeightMm: number;
  }) {
    super(args.message);
    this.name = "PlacementInfeasibleError";
    this.conflictingDesignators = args.conflictingDesignators;
    this.boardWmm = args.boardWmm;
    this.boardHmm = args.boardHmm;
    this.requiredWidthMm = Number(args.requiredWidthMm.toFixed(2));
    this.requiredHeightMm = Number(args.requiredHeightMm.toFixed(2));
    this.deficitMm = {
      widthMm: Number(Math.max(0, args.requiredWidthMm - args.boardWmm).toFixed(2)),
      heightMm: Number(Math.max(0, args.requiredHeightMm - args.boardHmm).toFixed(2)),
    };
  }
}

export function inferFallbackFootprintMm(comp: ComponentContract): {
  wMm: number;
  hMm: number;
} {
  const fpName = (comp.footprintName.required ?? "").toUpperCase();
  if (fpName.includes("0402")) return { wMm: 2.0, hMm: 1.2 };
  if (fpName.includes("0805")) return { wMm: 4.1, hMm: 2.0 };
  if (fpName.includes("1206")) return { wMm: 5.0, hMm: 2.6 };
  if (
    fpName.includes("0603") ||
    comp.role === "resistor" ||
    comp.role === "capacitor" ||
    comp.role === "led"
  ) {
    return { wMm: 3.05, hMm: 1.7 };
  }
  return { wMm: 5.0, hMm: 5.0 };
}

interface PrimaryGroupSpec {
  primary: ComponentContract;
  isVirtualPassiveAnchor?: boolean;
  zone: FunctionalZoneId;
  hasDecoupling: boolean;
  decouplingPairs: DecouplingPair[];
  nonDecouplingPassives: ComponentContract[];
  primaryRot: OrthogonalRotation;
  primaryRotW: number;
  primaryRotH: number;
  keepoutW: number;
  keepoutH: number;
}

interface PackedPassiveOffset {
  comp: ComponentContract;
  rot: OrthogonalRotation;
  w: number;
  h: number;
  dx: number;
  dyFromGroupTop: number;
}

interface PackedPrimaryGroup {
  spec: PrimaryGroupSpec;
  groupW: number;
  groupH: number;
  primaryDyFromTop: number;
  passiveOffsets: PackedPassiveOffset[];
}

const PRIMARY_ROLE_ORDER: Readonly<Record<string, number>> = {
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

const PASSIVE_ROLE_ORDER: Readonly<Record<string, number>> = {
  inductor: 0,
  capacitor: 1,
  resistor: 2,
};

function packPrimaryGroup(
  spec: PrimaryGroupSpec,
  envByDes: ReadonlyMap<string, NormalizedFootprintEnvelopeMm>,
  passiveGapMm: number,
  extraWrapWidthMm = 0
): PackedPrimaryGroup {
  const rowWrapWidth =
    Math.max(
      spec.keepoutW,
      ...spec.nonDecouplingPassives.map((p) => {
        const e = envByDes.get(p.designator)!;
        return Math.max(e.wMm, e.hMm);
      }),
      2.0
    ) + extraWrapWidthMm;

  const rows: Array<
    Array<{ comp: ComponentContract; rot: OrthogonalRotation; w: number; h: number }>
  > = [];
  let currentRow: Array<{
    comp: ComponentContract;
    rot: OrthogonalRotation;
    w: number;
    h: number;
  }> = [];
  let currentRowW = 0;

  for (const pass of spec.nonDecouplingPassives) {
    const env = envByDes.get(pass.designator)!;
    let rot: OrthogonalRotation = env.wMm >= env.hMm ? 0 : 90;
    let sz = rotatedSize(env.wMm, env.hMm, rot);
    if (sz.w > rowWrapWidth && sz.h <= rowWrapWidth) {
      rot = normalizeRotation(rot + 90);
      sz = rotatedSize(env.wMm, env.hMm, rot);
    }

    const neededW = currentRow.length === 0 ? sz.w : currentRowW + passiveGapMm + sz.w;
    if (currentRow.length > 0 && neededW > rowWrapWidth + 1e-6) {
      rows.push(currentRow);
      currentRow = [{ comp: pass, rot, w: sz.w, h: sz.h }];
      currentRowW = sz.w;
    } else {
      currentRow.push({ comp: pass, rot, w: sz.w, h: sz.h });
      currentRowW = neededW;
    }
  }
  if (currentRow.length > 0) {
    rows.push(currentRow);
  }

  let maxRowW = spec.keepoutW;
  let cursorYFromTop = spec.isVirtualPassiveAnchor ? 0 : spec.keepoutH;
  const passiveOffsets: PackedPassiveOffset[] = [];

  for (const row of rows) {
    const rowW =
      row.reduce((acc, it) => acc + it.w, 0) + passiveGapMm * Math.max(0, row.length - 1);
    const rowH = Math.max(...row.map((it) => it.h));
    if (rowW > maxRowW) maxRowW = rowW;

    if (cursorYFromTop > 0) {
      cursorYFromTop += passiveGapMm;
    }
    const rowCenterYFromTop = cursorYFromTop + rowH / 2;
    let xCursor = -rowW / 2;
    for (const it of row) {
      passiveOffsets.push({
        comp: it.comp,
        rot: it.rot,
        w: it.w,
        h: it.h,
        dx: xCursor + it.w / 2,
        dyFromGroupTop: rowCenterYFromTop,
      });
      xCursor += it.w + passiveGapMm;
    }
    cursorYFromTop += rowH;
  }

  return {
    spec,
    groupW: maxRowW,
    groupH: cursorYFromTop,
    primaryDyFromTop: spec.keepoutH / 2,
    passiveOffsets,
  };
}

function checkCopperPadsInsideBoard(
  anchorMm: Point2D,
  rot: OrthogonalRotation,
  env: NormalizedFootprintEnvelopeMm,
  boardWmm: number,
  boardHmm: number,
  minEdgeMm: number
): boolean {
  for (const pad of env.padsMm) {
    const rp = rotatePcbVector({ x: pad.xMm, y: pad.yMm }, rot);
    const rsz = rotatedSize(pad.wMm, pad.hMm, rot);
    const px = anchorMm.x + rp.x;
    const py = anchorMm.y + rp.y;
    if (
      px - rsz.w / 2 < minEdgeMm - 1e-6 ||
      px + rsz.w / 2 > boardWmm - minEdgeMm + 1e-6 ||
      py - rsz.h / 2 < minEdgeMm - 1e-6 ||
      py + rsz.h / 2 > boardHmm - minEdgeMm + 1e-6
    ) {
      return false;
    }
  }
  return true;
}

export function placePcb(
  contract: HardwareContractDocument,
  fpGeomByLcsc: ReadonlyMap<string, FootprintGeometry | null | undefined>,
  ownership: OwnershipResult,
  options: PlacePcbOptions
): PcbPlacementResult {
  const { boardWmm, boardHmm, variant = "v0" } = options;
  const warnings: string[] = [];

  // Unified pairwise clearance thresholds used identically in offline solver, live snap, and final gate
  const nonMateClearanceMm = variant === "v2" ? 0.5 : 0.2;
  const decoupleMateClearanceMm = DECOUPLING_MATE_CLEARANCE_MM;
  const passiveGapMm = variant === "v2" ? 0.65 : 0.6;
  const groupStackGapMm = variant === "v2" ? 1.0 : 0.9;
  const colChannelMinMm = variant === "v2" ? 0.9 : 0.8;

  const envByDes = new Map<string, NormalizedFootprintEnvelopeMm>();
  const compByDes = new Map<string, ComponentContract>();
  let totalMinComponentAreaMm2 = 0;

  for (const comp of contract.components) {
    compByDes.set(comp.designator, comp);
    const lcsc = comp.lcscPartNumber.required?.trim().toUpperCase() ?? "";
    const fp = lcsc ? fpGeomByLcsc.get(lcsc) : undefined;
    const fallback = inferFallbackFootprintMm(comp);
    const env = extractFootprintEnvelopeMm(fp, fallback);
    if (env.isFallback) {
      warnings.push(
        `Missing footprintGeometry for ${lcsc || "UNSPECIFIED_LCSC"} (${comp.mpn.required ?? comp.role}); using ${fallback.wMm}x${fallback.hMm}mm fallback.`
      );
    }
    envByDes.set(comp.designator, env);
    totalMinComponentAreaMm2 += env.wMm * env.hMm;

    const minDim = Math.min(env.wMm, env.hMm) + 2 * BOARD_EDGE_MARGIN_MM;
    const maxDim = Math.max(env.wMm, env.hMm) + 2 * BOARD_EDGE_MARGIN_MM;
    if (
      minDim > Math.min(boardWmm, boardHmm) + 1e-6 ||
      maxDim > Math.max(boardWmm, boardHmm) + 2e-6
    ) {
      throw new PlacementInfeasibleError({
        message: `Component ${comp.designator} (${env.wMm.toFixed(2)}x${env.hMm.toFixed(2)}mm) exceeds board envelope ${boardWmm}x${boardHmm}mm`,
        conflictingDesignators: [comp.designator],
        boardWmm,
        boardHmm,
        requiredWidthMm: Math.max(boardWmm, maxDim),
        requiredHeightMm: Math.max(boardHmm, minDim),
      });
    }
  }

  const usableBoardArea = Math.max(
    0.01,
    (boardWmm - 2 * BOARD_EDGE_MARGIN_MM) * (boardHmm - 2 * BOARD_EDGE_MARGIN_MM)
  );
  if (totalMinComponentAreaMm2 > usableBoardArea) {
    const scale = Math.sqrt(totalMinComponentAreaMm2 / usableBoardArea) * 1.15;
    throw new PlacementInfeasibleError({
      message: `Total component courtyard area (${totalMinComponentAreaMm2.toFixed(1)}mm^2) exceeds usable board area (${usableBoardArea.toFixed(1)}mm^2 on ${boardWmm}x${boardHmm}mm)`,
      conflictingDesignators: contract.components.map((c) => c.designator),
      boardWmm,
      boardHmm,
      requiredWidthMm: boardWmm * scale,
      requiredHeightMm: boardHmm * scale,
    });
  }

  const indexed = contract.components.map((comp, idx) => ({
    comp,
    idx,
    structKey: computeStructuralKey(comp),
  }));

  const decouplingCapSet = new Set(ownership.decouplingPairs.map((p) => p.cap));
  const decouplingPairsByIc = new Map<string, DecouplingPair[]>();
  for (const pair of ownership.decouplingPairs) {
    const list = decouplingPairsByIc.get(pair.ic) ?? [];
    list.push(pair);
    decouplingPairsByIc.set(pair.ic, list);
  }

  const nonDecouplingPassivesByOwner = new Map<string, ComponentContract[]>();
  const orphanNonDecouplingPassives: ComponentContract[] = [];

  const sortedPassives = indexed
    .filter(({ comp }) => !PRIMARY_ROLES.has(comp.role) && !decouplingCapSet.has(comp.designator))
    .sort((a, b) => {
      const ra = PASSIVE_ROLE_ORDER[a.comp.role] ?? 99;
      const rb = PASSIVE_ROLE_ORDER[b.comp.role] ?? 99;
      if (ra !== rb) return ra - rb;
      if (a.structKey !== b.structKey) return a.structKey < b.structKey ? -1 : 1;
      return a.idx - b.idx;
    });

  for (const item of sortedPassives) {
    const owner = ownership.ownerByDesignator.get(item.comp.designator) ?? null;
    if (owner) {
      const list = nonDecouplingPassivesByOwner.get(owner) ?? [];
      list.push(item.comp);
      nonDecouplingPassivesByOwner.set(owner, list);
    } else {
      orphanNonDecouplingPassives.push(item.comp);
    }
  }

  const sortedPrimaries = indexed
    .filter(({ comp }) => PRIMARY_ROLES.has(comp.role))
    .sort((a, b) => {
      const ra = PRIMARY_ROLE_ORDER[a.comp.role] ?? 99;
      const rb = PRIMARY_ROLE_ORDER[b.comp.role] ?? 99;
      if (ra !== rb) return ra - rb;
      if (a.structKey !== b.structKey) return a.structKey < b.structKey ? -1 : 1;
      return a.idx - b.idx;
    })
    .map((x) => x.comp);

  const leftEdgePrimaries: ComponentContract[] = [];
  const edgeDebugHeaders: ComponentContract[] = [];
  const interiorPrimaries: ComponentContract[] = [];

  for (const prim of sortedPrimaries) {
    if (prim.role === "usb_c_receptacle" || isPowerEntryHeader(prim, contract)) {
      leftEdgePrimaries.push(prim);
    } else if (prim.role === "header") {
      edgeDebugHeaders.push(prim);
      // Re-home any passives owned by edgeDebugHeaders so they are never dropped
      const hdrOwned = nonDecouplingPassivesByOwner.get(prim.designator);
      if (hdrOwned && hdrOwned.length > 0) {
        orphanNonDecouplingPassives.push(...hdrOwned);
        nonDecouplingPassivesByOwner.delete(prim.designator);
      }
    } else {
      interiorPrimaries.push(prim);
    }
  }

  const centersMm = new Map<string, Point2D>();
  const rectsMm = new Map<string, Rect>();
  const rotationsDeg = new Map<string, OrthogonalRotation>();
  const keepoutRectsForNonDecoupling: Array<{ ownerIc: string | null; rect: Rect }> = [];

  function commitComponentMm(
    des: string,
    center: Point2D,
    rot: OrthogonalRotation,
    keepoutOwnerIc: string | null = null,
    keepoutInflateMm = 0
  ): Rect {
    const env = envByDes.get(des)!;
    const sz = rotatedSize(env.wMm, env.hMm, rot);
    const r: Rect = { cx: center.x, cy: center.y, w: sz.w, h: sz.h };
    centersMm.set(des, center);
    rectsMm.set(des, r);
    rotationsDeg.set(des, rot);
    keepoutRectsForNonDecoupling.push({
      ownerIc: keepoutOwnerIc,
      rect: keepoutInflateMm > 0 ? inflate(r, keepoutInflateMm) : r,
    });
    return r;
  }

  // 1. Place left-edge entry connectors (keep space behind connector pad row completely clear of passives
  //    so auto-router never routes CC1/CC2/VIN traces backward across USB-C shield slots or NPTH pegs!)
  let leftEntryRightX = BOARD_EDGE_MARGIN_MM;
  let firstUsbDes: string | null = null;
  let primaryUsbCenterY = boardHmm / 2;
  interface DeferredEntryPassiveItem {
    pass: ComponentContract;
    targetWorldY: number | null;
    connCenterY: number;
  }
  const deferredEntryPassives: DeferredEntryPassiveItem[] = [];

  if (leftEdgePrimaries.length > 0) {
    const count = leftEdgePrimaries.length;
    leftEdgePrimaries.forEach((conn, idx) => {
      const env = envByDes.get(conn.designator)!;
      let rot: OrthogonalRotation = 0;
      if (conn.role === "usb_c_receptacle") {
        rot = 270;
      } else {
        rot = env.wMm > env.hMm ? 90 : 0;
      }
      const sz = rotatedSize(env.wMm, env.hMm, rot);
      let edgeOffset = conn.role === "usb_c_receptacle" ? 0.37 : 0.5;
      let cx = sz.w / 2 + edgeOffset;
      const cy =
        count === 1
          ? boardHmm / 2
          : boardHmm * (1 - (idx + 1) / (count + 1));

      // Snap connector anchor cleanly to 5-mil grid so fine-pitch USB-C pads align with router grid
      let rawAnchor = anchorFromCenter({ x: cx, y: cy }, env.bboxCenterOffsetMm, rot, "pcb");
      let snappedAnchor = {
        x: (Math.ceil(mmToMil(rawAnchor.x) / 5) * 5) * 0.0254,
        y: (Math.round(mmToMil(rawAnchor.y) / 5) * 5) * 0.0254,
      };
      while (
        !checkCopperPadsInsideBoard(snappedAnchor, rot, env, boardWmm, boardHmm, MIN_COPPER_EDGE_MM) &&
        edgeOffset < 1.5
      ) {
        edgeOffset += 0.127;
        cx = sz.w / 2 + edgeOffset;
        rawAnchor = anchorFromCenter({ x: cx, y: cy }, env.bboxCenterOffsetMm, rot, "pcb");
        snappedAnchor = {
          x: (Math.ceil(mmToMil(rawAnchor.x) / 5) * 5) * 0.0254,
          y: (Math.round(mmToMil(rawAnchor.y) / 5) * 5) * 0.0254,
        };
      }
      const rotOffset = rotatePcbVector(env.bboxCenterOffsetMm, rot);
      const alignedCenter = {
        x: snappedAnchor.x + rotOffset.x,
        y: snappedAnchor.y + rotOffset.y,
      };

      const connRect = commitComponentMm(conn.designator, alignedCenter, rot);
      if (conn.role === "usb_c_receptacle" && firstUsbDes === null) {
        firstUsbDes = conn.designator;
        primaryUsbCenterY = alignedCenter.y;
      }
      leftEntryRightX = Math.max(leftEntryRightX, connRect.cx + connRect.w / 2);

      const owned = nonDecouplingPassivesByOwner.get(conn.designator) ?? [];
      // Align entry passives (e.g. USB-C CC1/CC2 5.1k pull-downs) with the vertical order of the
      // connector pads they connect to (higher world Y -> top slot, lower world Y -> bottom slot)
      // across ALL variants, preserving each connector's own center Y.
      const connPadWorldYByNet = new Map<string, number>();
      for (const cp of conn.pins) {
        const pNet = cp.connectedNet.required?.trim() ?? "";
        if (!pNet || isGroundNetName(pNet)) continue;
        const padId = cp.padNumber || cp.pinNumber;
        const padGeom =
          env.padsMm.find((p) => p.padNumber === padId) ??
          env.padsMm.find((p) => p.padNumber === cp.pinNumber);
        if (padGeom) {
          const rotVec = rotatePcbVector({ x: padGeom.xMm, y: padGeom.yMm }, rot);
          const worldY = snappedAnchor.y + rotVec.y;
          const prev = connPadWorldYByNet.get(pNet);
          if (prev === undefined || worldY > prev) {
            connPadWorldYByNet.set(pNet, worldY);
          }
        }
      }
      const annotatedOwned: DeferredEntryPassiveItem[] = owned.map((pass) => {
        const targetWorldY = pass.pins.reduce<number | null>((best, p) => {
          const n = p.connectedNet.required?.trim() ?? "";
          const y = connPadWorldYByNet.get(n);
          return y === undefined ? best : best === null ? y : Math.max(best, y);
        }, null);
        return {
          pass,
          targetWorldY,
          connCenterY: alignedCenter.y,
        };
      });
      annotatedOwned.sort((a, b) => {
        if (
          a.targetWorldY !== null &&
          b.targetWorldY !== null &&
          Math.abs(a.targetWorldY - b.targetWorldY) > 1e-4
        ) {
          return b.targetWorldY - a.targetWorldY;
        }
        return 0;
      });
      deferredEntryPassives.push(...annotatedOwned);
    });
  }

  // Attach any orphan passives to an interior primary if present; if none exist, create a virtual passive group
  let standaloneOrphanPassives: ComponentContract[] = [];
  if (orphanNonDecouplingPassives.length > 0) {
    if (interiorPrimaries.length > 0) {
      const fallbackPrim =
        interiorPrimaries.find((p) => p.role === "ldo" || p.role === "dcdc") ??
        interiorPrimaries.find((p) => p.role !== "esd_diode") ??
        interiorPrimaries[0]!;
      const list = nonDecouplingPassivesByOwner.get(fallbackPrim.designator) ?? [];
      list.push(...orphanNonDecouplingPassives);
      nonDecouplingPassivesByOwner.set(fallbackPrim.designator, list);
    } else {
      standaloneOrphanPassives = [...orphanNonDecouplingPassives];
    }
  }

  // Helper to build interior zone groups under a given IC rotation policy (`all_90` vs `width_preserving_rot`)
  const buildInteriorGroups = (
    v2Mode: "none" | "all_90" | "compact_rot"
  ): Map<FunctionalZoneId, PackedPrimaryGroup[]> => {
    const map = new Map<FunctionalZoneId, PackedPrimaryGroup[]>();
    for (const z of [
      "protection",
      "power",
      "bridge",
      "compute",
      "debug",
      "peripheral",
    ] as FunctionalZoneId[]) {
      map.set(z, []);
    }

    for (const prim of interiorPrimaries) {
      const zone = classifyPrimaryZone(prim, contract);
      const env = envByDes.get(prim.designator)!;
      let primaryRot: OrthogonalRotation = 0;
      if (IC_ROLES.has(prim.role)) {
        if (v2Mode === "all_90") {
          primaryRot = 90;
        } else if (v2Mode === "compact_rot") {
          // Rotate wide/square ICs by 90° and tall-narrow ICs by 180° so every IC rotates without expanding column width
          primaryRot = env.wMm >= env.hMm - 0.1 ? 90 : 180;
        }
      }

      const sz = rotatedSize(env.wMm, env.hMm, primaryRot);
      const dPairs = decouplingPairsByIc.get(prim.designator) ?? [];
      const hasDecoupling = dPairs.length > 0;
      const ring = hasDecoupling ? DECOUPLING_RING_MM : 0;
      const passives = nonDecouplingPassivesByOwner.get(prim.designator) ?? [];

      const spec: PrimaryGroupSpec = {
        primary: prim,
        zone,
        hasDecoupling,
        decouplingPairs: dPairs,
        nonDecouplingPassives: variant === "v1" ? [...passives].reverse() : passives,
        primaryRot,
        primaryRotW: sz.w,
        primaryRotH: sz.h,
        keepoutW: sz.w + 2 * ring,
        keepoutH: sz.h + 2 * ring,
      };
      map.get(zone)!.push(packPrimaryGroup(spec, envByDes, passiveGapMm));
    }

    if (standaloneOrphanPassives.length > 0) {
      const anchorComp = standaloneOrphanPassives[0]!;
      const virtualSpec: PrimaryGroupSpec = {
        primary: anchorComp,
        isVirtualPassiveAnchor: true,
        zone: "power",
        hasDecoupling: false,
        decouplingPairs: [],
        nonDecouplingPassives:
          variant === "v1"
            ? [...standaloneOrphanPassives].reverse()
            : standaloneOrphanPassives,
        primaryRot: 0,
        primaryRotW: 0,
        primaryRotH: 0,
        keepoutW: 2.0,
        keepoutH: 0,
      };
      map.get("power")!.push(packPrimaryGroup(virtualSpec, envByDes, passiveGapMm));
    }

    return map;
  };

  let maxHeaderRotH = 0;
  for (const hdr of edgeDebugHeaders) {
    const hEnv = envByDes.get(hdr.designator)!;
    const hRot: OrthogonalRotation = hEnv.wMm >= hEnv.hMm ? 0 : 90;
    const hSz = rotatedSize(hEnv.wMm, hEnv.hMm, hRot);
    if (hSz.h > maxHeaderRotH) maxHeaderRotH = hSz.h;
  }
  const headerBandReserveMm =
    edgeDebugHeaders.length > 0
      ? maxHeaderRotH + 0.5 + Math.max(0.7, nonMateClearanceMm)
      : 0.6;
  const fullColUsableH = boardHmm - 1.2;
  const underHeaderUsableH = boardHmm - headerBandReserveMm - 0.6;

  const usbEscapeApronMm = leftEdgePrimaries.some((c) => c.role === "usb_c_receptacle")
    ? 1.8
    : colChannelMinMm;

  let groupsByZone = buildInteriorGroups(variant === "v2" ? "all_90" : "none");

  // Estimate whether `all_90` in `v2` overflows horizontal width; if so, switch to `compact_rot` (`90°`/`180°`)
  if (variant === "v2") {
    const protG = groupsByZone.get("protection")!;
    const entryPassMaxW = deferredEntryPassives.reduce((m, item) => {
      const e = envByDes.get(item.pass.designator)!;
      return Math.max(m, Math.max(e.wMm, e.hMm));
    }, 0);
    const frontBandW = Math.max(
      protG.length > 0 ? Math.max(...protG.map((g) => g.groupW)) : 0,
      entryPassMaxW
    );
    const protSpan = frontBandW > 0 ? frontBandW + colChannelMinMm : 0;
    const baseStartX =
      (leftEdgePrimaries.length > 0 ? leftEntryRightX + usbEscapeApronMm : 0.6) + protSpan;
    const availW = boardWmm - 0.6 - baseStartX;

    // Check minimum achievable width even after merging debug & power+bridge
    const testMiddle = (["power", "bridge", "compute", "debug"] as FunctionalZoneId[])
      .filter((z) => groupsByZone.get(z)!.length > 0)
      .map((z) => ({ tags: [z], groups: [...groupsByZone.get(z)!] }));
    const periphG = groupsByZone.get("peripheral")!;
    let estCols = [...testMiddle];
    const mergeSim = (a: FunctionalZoneId, b: FunctionalZoneId, maxH: number) => {
      const ia = estCols.findIndex((c) => c.tags.includes(a));
      const ib = estCols.findIndex((c) => c.tags.includes(b));
      if (ia < 0 || ib < 0 || ia === ib) return;
      const mg = [...estCols[ia]!.groups, ...estCols[ib]!.groups];
      const mh =
        mg.reduce((s, g) => s + g.groupH, 0) +
        groupStackGapMm * Math.max(0, mg.length - 1);
      if (mh <= maxH) {
        const lo = Math.min(ia, ib);
        const hi = Math.max(ia, ib);
        estCols[lo] = { tags: [...estCols[ia]!.tags, ...estCols[ib]!.tags], groups: mg };
        estCols = estCols.filter((_, idx) => idx !== hi);
      }
    };
    if (estCols.some((c) => c.tags.includes("compute"))) {
      mergeSim("compute", "debug", underHeaderUsableH);
    } else {
      mergeSim("power", "debug", fullColUsableH);
    }
    mergeSim(
      "power",
      "bridge",
      estCols.some((c) => c.tags.includes("compute")) ? fullColUsableH : underHeaderUsableH
    );
    if (periphG.length > 0) {
      estCols.push({ tags: ["peripheral"], groups: periphG });
    }
    const estNeedW =
      estCols.reduce((s, c) => s + Math.max(...c.groups.map((g) => g.groupW)), 0) +
      colChannelMinMm * Math.max(0, estCols.length - 1);
    if (estNeedW > availW) {
      groupsByZone = buildInteriorGroups("compact_rot");
    }
  }

  // 3. Place `protection` (`esd_diode`) AND `deferredEntryPassives` (e.g. USB-C CC1/CC2 5.1k resistors)
  //    in a clean forward band strictly to the right (`+X`, >= 1.8mm USB fanout gap) of `leftEdgePrimaries`
  let interiorStartX =
    leftEdgePrimaries.length > 0 ? leftEntryRightX + usbEscapeApronMm : 0.6;

  const protectionGroups = groupsByZone.get("protection")!;
  if (protectionGroups.length > 0 || deferredEntryPassives.length > 0) {
    const orderedProt =
      variant === "v1" ? [...protectionGroups].reverse() : protectionGroups;
    const protMaxW =
      orderedProt.length > 0 ? Math.max(...orderedProt.map((g) => g.groupW)) : 0;
    const entryPassW = deferredEntryPassives.reduce((m, item) => {
      const e = envByDes.get(item.pass.designator)!;
      return Math.max(m, Math.max(e.wMm, e.hMm));
    }, 0);
    const bandW = Math.max(protMaxW, entryPassW);
    const protCx = interiorStartX + bandW / 2;
    let overflowRight = protCx + bandW / 2;

    let protTopExtentY = primaryUsbCenterY;
    let protBotExtentY = primaryUsbCenterY;

    if (orderedProt.length > 0) {
      const protTotalH =
        orderedProt.reduce((s, g) => s + g.groupH, 0) +
        groupStackGapMm * Math.max(0, orderedProt.length - 1);
      let startTopY = Math.min(
        boardHmm - 0.6,
        Math.max(0.6 + protTotalH, primaryUsbCenterY + protTotalH / 2)
      );
      protTopExtentY = startTopY;
      for (const grp of orderedProt) {
        if (!grp.spec.isVirtualPassiveAnchor) {
          const primCy = startTopY - grp.primaryDyFromTop;
          commitComponentMm(
            grp.spec.primary.designator,
            { x: protCx, y: primCy },
            grp.spec.primaryRot,
            grp.spec.hasDecoupling ? grp.spec.primary.designator : null,
            grp.spec.hasDecoupling ? DECOUPLING_RING_MM : 0
          );
        }
        for (const po of grp.passiveOffsets) {
          commitComponentMm(
            po.comp.designator,
            { x: protCx + po.dx, y: startTopY - po.dyFromGroupTop },
            po.rot
          );
        }
        protBotExtentY = startTopY - grp.groupH;
        startTopY -= grp.groupH + groupStackGapMm;
      }
    }

    // Place deferred entry passives (CC1/CC2 pull-downs) cleanly above and below the protection group
    // according to each passive's connected connector pad world Y relative to its owner connector center Y.
    if (deferredEntryPassives.length > 0) {
      const refCenterY =
        orderedProt.length > 0
          ? (protTopExtentY + protBotExtentY) / 2
          : deferredEntryPassives[0]!.connCenterY;
      let topPassY =
        (orderedProt.length > 0 ? protTopExtentY : refCenterY) +
        Math.max(1.2, passiveGapMm);
      let botPassY =
        (orderedProt.length > 0 ? protBotExtentY : refCenterY) -
        Math.max(1.2, passiveGapMm);

      const topItems = deferredEntryPassives.filter((item, pIdx) =>
        item.targetWorldY !== null
          ? item.targetWorldY >= item.connCenterY
          : pIdx % 2 === 0
      );
      topItems.sort((a, b) => (a.targetWorldY ?? 0) - (b.targetWorldY ?? 0));

      const botItems = deferredEntryPassives.filter((item, pIdx) =>
        !(item.targetWorldY !== null
          ? item.targetWorldY >= item.connCenterY
          : pIdx % 2 === 0)
      );
      botItems.sort((a, b) => (b.targetWorldY ?? 0) - (a.targetWorldY ?? 0));

      const placeEntryItem = (item: DeferredEntryPassiveItem, preferTop: boolean): void => {
        const pEnv = envByDes.get(item.pass.designator)!;
        const pRot: OrthogonalRotation = pEnv.wMm >= pEnv.hMm ? 0 : 90;
        const pSz = rotatedSize(pEnv.wMm, pEnv.hMm, pRot);

        if (preferTop && topPassY + pSz.h <= boardHmm - 0.6) {
          const py = topPassY + pSz.h / 2;
          commitComponentMm(item.pass.designator, { x: protCx, y: py }, pRot);
          topPassY = py + pSz.h / 2 + passiveGapMm;
        } else if (!preferTop && botPassY - pSz.h >= 0.6) {
          const py = botPassY - pSz.h / 2;
          commitComponentMm(item.pass.designator, { x: protCx, y: py }, pRot);
          botPassY = py - pSz.h / 2 - passiveGapMm;
        } else if (topPassY + pSz.h <= boardHmm - 0.6) {
          const py = topPassY + pSz.h / 2;
          commitComponentMm(item.pass.designator, { x: protCx, y: py }, pRot);
          topPassY = py + pSz.h / 2 + passiveGapMm;
        } else if (botPassY - pSz.h >= 0.6) {
          const py = botPassY - pSz.h / 2;
          commitComponentMm(item.pass.designator, { x: protCx, y: py }, pRot);
          botPassY = py - pSz.h / 2 - passiveGapMm;
        } else {
          // Ultra-short board fallback: advance horizontal cursor per overflow item so multiple items never overlap
          const py = Math.min(
            boardHmm - 0.6 - pSz.h / 2,
            Math.max(0.6 + pSz.h / 2, item.connCenterY)
          );
          const px = overflowRight + passiveGapMm + pSz.w / 2;
          commitComponentMm(item.pass.designator, { x: px, y: py }, pRot);
          overflowRight = px + pSz.w / 2;
        }
      };

      for (const item of topItems) placeEntryItem(item, true);
      for (const item of botItems) placeEntryItem(item, false);
    }

    interiorStartX = overflowRight + colChannelMinMm;
  }

  // 4. Form adaptive vertical columns for `[power, bridge, compute, debug, peripheral]`
  interface InteriorColumn {
    tags: FunctionalZoneId[];
    groups: PackedPrimaryGroup[];
  }

  const rawMiddleZones: FunctionalZoneId[] = ["power", "bridge", "compute", "debug"];
  let middleCols: InteriorColumn[] = rawMiddleZones
    .filter((z) => groupsByZone.get(z)!.length > 0)
    .map((z) => ({
      tags: [z],
      groups: [...groupsByZone.get(z)!],
    }));

  const periphGroups = groupsByZone.get("peripheral")!;
  const periphCol: InteriorColumn | null =
    periphGroups.length > 0
      ? { tags: ["peripheral"], groups: [...periphGroups] }
      : null;

  const colWidthOf = (col: InteriorColumn): number =>
    Math.max(...col.groups.map((g) => g.groupW));
  const colHeightOf = (col: InteriorColumn): number =>
    col.groups.reduce((s, g) => s + g.groupH, 0) +
    groupStackGapMm * Math.max(0, col.groups.length - 1);

  const availableInteriorW = boardWmm - 0.6 - interiorStartX;

  const totalRequiredMiddlePlusPeriphW = (cols: InteriorColumn[]): number => {
    const all = periphCol ? [...cols, periphCol] : cols;
    if (all.length === 0) return 0;
    const sumW = all.reduce((s, c) => s + colWidthOf(c), 0);
    return sumW + colChannelMinMm * Math.max(0, all.length - 1);
  };

  const tryMergeZones = (zA: FunctionalZoneId, zB: FunctionalZoneId, maxAllowedH: number): boolean => {
    const idxA = middleCols.findIndex((c) => c.tags.includes(zA));
    const idxB = middleCols.findIndex((c) => c.tags.includes(zB));
    if (idxA < 0 || idxB < 0 || idxA === idxB) return false;
    const colA = middleCols[idxA]!;
    const colB = middleCols[idxB]!;
    const mergedGroups = [...colA.groups, ...colB.groups];
    const mergedH =
      mergedGroups.reduce((s, g) => s + g.groupH, 0) +
      groupStackGapMm * Math.max(0, mergedGroups.length - 1);
    if (mergedH > maxAllowedH) return false;

    const lo = Math.min(idxA, idxB);
    const hi = Math.max(idxA, idxB);
    const mergedCol: InteriorColumn = {
      tags: [...colA.tags, ...colB.tags],
      groups: mergedGroups,
    };
    middleCols = middleCols
      .map((c, i) => (i === lo ? mergedCol : c))
      .filter((_, i) => i !== hi);
    return true;
  };

  if (middleCols.some((c) => c.tags.includes("debug"))) {
    if (middleCols.some((c) => c.tags.includes("compute"))) {
      tryMergeZones("compute", "debug", underHeaderUsableH);
    } else if (middleCols.some((c) => c.tags.includes("power"))) {
      tryMergeZones("power", "debug", fullColUsableH);
    }
  }

  if (totalRequiredMiddlePlusPeriphW(middleCols) > availableInteriorW - 2.0) {
    const pbMaxH = middleCols.some((c) => c.tags.includes("compute"))
      ? fullColUsableH
      : underHeaderUsableH;
    tryMergeZones("power", "bridge", pbMaxH);
  }

  const allInteriorCols: InteriorColumn[] = periphCol
    ? [...middleCols, periphCol]
    : [...middleCols];

  for (const col of allInteriorCols) {
    const colMatchesHeader =
      col.tags.includes("compute") ||
      (!allInteriorCols.some((c) => c.tags.includes("compute")) &&
        col.tags.includes("bridge"));
    const limitH = colMatchesHeader ? underHeaderUsableH : fullColUsableH;
    if (colHeightOf(col) > limitH) {
      col.groups = col.groups.map((g) =>
        packPrimaryGroup(g.spec, envByDes, passiveGapMm, 4.5)
      );
    }
  }

  let anchorHeaderX = boardWmm / 2;

  if (allInteriorCols.length > 0) {
    const minWidths = allInteriorCols.map((c) => colWidthOf(c));
    const minTotalW =
      minWidths.reduce((a, b) => a + b, 0) +
      colChannelMinMm * Math.max(0, allInteriorCols.length - 1);

    if (minTotalW > availableInteriorW + 1e-6) {
      throw new PlacementInfeasibleError({
        message: `Board width ${boardWmm}mm insufficient for non-overlapping column layout (need >= ${(boardWmm + (minTotalW - availableInteriorW)).toFixed(2)}mm)`,
        conflictingDesignators: allInteriorCols.flatMap((c) =>
          c.groups.map((g) => g.spec.primary.designator)
        ),
        boardWmm,
        boardHmm,
        requiredWidthMm: boardWmm + (minTotalW - availableInteriorW),
        requiredHeightMm: boardHmm,
      });
    }

    const slackW = Math.max(0, availableInteriorW - minTotalW);
    const colAreas = allInteriorCols.map((c) =>
      Math.max(1, colWidthOf(c) * colHeightOf(c))
    );
    const sumAreas = colAreas.reduce((a, b) => a + b, 0);

    const allocatedWidths = allInteriorCols.map((_, idx) => {
      return minWidths[idx]! + slackW * (colAreas[idx]! / sumAreas);
    });

    let colLeftX = interiorStartX;
    const colCentersX: number[] = [];

    for (let cIdx = 0; cIdx < allInteriorCols.length; cIdx++) {
      const col = allInteriorCols[cIdx]!;
      const allocW = allocatedWidths[cIdx]!;
      const reqW = minWidths[cIdx]!;
      const colCx =
        col.tags.includes("peripheral") && allInteriorCols.length > 1
          ? colLeftX + allocW - reqW / 2
          : colLeftX + allocW / 2;
      colCentersX.push(colCx);
      colLeftX += allocW + colChannelMinMm;
    }

    const computeColIdx = allInteriorCols.findIndex((c) => c.tags.includes("compute"));
    const bridgeColIdx = allInteriorCols.findIndex((c) => c.tags.includes("bridge"));
    if (computeColIdx >= 0) {
      anchorHeaderX = colCentersX[computeColIdx]!;
    } else if (bridgeColIdx >= 0) {
      anchorHeaderX = colCentersX[bridgeColIdx]!;
    } else {
      anchorHeaderX = colCentersX[0]!;
    }

    // 5. Place top/bottom debug/UART edge headers
    const placedHeaderRects: Rect[] = [];
    if (edgeDebugHeaders.length > 0) {
      const hdrSpecs = edgeDebugHeaders.map((hdr) => {
        const hEnv = envByDes.get(hdr.designator)!;
        const hRot: OrthogonalRotation = hEnv.wMm >= hEnv.hMm ? 0 : 90;
        const hSz = rotatedSize(hEnv.wMm, hEnv.hMm, hRot);
        return { hdr, hRot, w: hSz.w, h: hSz.h };
      });
      const totalHdrW =
        hdrSpecs.reduce((s, x) => s + x.w, 0) +
        1.0 * Math.max(0, hdrSpecs.length - 1);
      let startHdrLeft = Math.min(
        Math.max(0.5, anchorHeaderX - totalHdrW / 2),
        Math.max(0.5, boardWmm - 0.5 - totalHdrW)
      );

      for (const hs of hdrSpecs) {
        const hCx = Math.min(
          boardWmm - 0.5 - hs.w / 2,
          Math.max(0.5 + hs.w / 2, startHdrLeft + hs.w / 2)
        );
        const hCy =
          variant === "v1"
            ? hs.h / 2 + 0.5
            : boardHmm - hs.h / 2 - 0.5;
        const hr = commitComponentMm(hs.hdr.designator, { x: hCx, y: hCy }, hs.hRot);
        placedHeaderRects.push(hr);
        startHdrLeft = hCx + hs.w / 2 + 1.0;
      }
    }

    // 6. Place each interior column's stacked primary groups
    for (let cIdx = 0; cIdx < allInteriorCols.length; cIdx++) {
      const col = allInteriorCols[cIdx]!;
      const colCx = colCentersX[cIdx]!;
      const colReqW = minWidths[cIdx]!;
      const colMinX = colCx - colReqW / 2;
      const colMaxX = colCx + colReqW / 2;

      let yLow = 0.6;
      let yHigh = boardHmm - 0.6;
      for (const hr of placedHeaderRects) {
        const hrMinX = hr.cx - hr.w / 2 - nonMateClearanceMm;
        const hrMaxX = hr.cx + hr.w / 2 + nonMateClearanceMm;
        if (colMaxX > hrMinX && colMinX < hrMaxX) {
          if (variant === "v1") {
            yLow = Math.max(yLow, hr.cy + hr.h / 2 + Math.max(0.7, nonMateClearanceMm));
          } else {
            yHigh = Math.min(yHigh, hr.cy - hr.h / 2 - Math.max(0.7, nonMateClearanceMm));
          }
        }
      }

      const orderedGroups =
        variant === "v1" ? [...col.groups].reverse() : col.groups;
      const totalColH =
        orderedGroups.reduce((s, g) => s + g.groupH, 0) +
        groupStackGapMm * Math.max(0, orderedGroups.length - 1);
      const availH = yHigh - yLow;

      if (totalColH > availH + 1e-6) {
        throw new PlacementInfeasibleError({
          message: `Board height ${boardHmm}mm insufficient for column [${col.tags.join("+")}] (need ${totalColH.toFixed(2)}mm, available ${availH.toFixed(2)}mm)`,
          conflictingDesignators: orderedGroups.map((g) => g.spec.primary.designator),
          boardWmm,
          boardHmm,
          requiredWidthMm: boardWmm,
          requiredHeightMm: boardHmm + (totalColH - availH),
        });
      }

      const extraY = Math.max(0, availH - totalColH);
      const interGap =
        orderedGroups.length > 1
          ? groupStackGapMm + (extraY * 0.45) / (orderedGroups.length - 1)
          : groupStackGapMm;
      const usedWithInter =
        orderedGroups.reduce((s, g) => s + g.groupH, 0) +
        interGap * Math.max(0, orderedGroups.length - 1);
      let topCursorY = yHigh - Math.max(0, (availH - usedWithInter) / 2);

      for (const grp of orderedGroups) {
        if (!grp.spec.isVirtualPassiveAnchor) {
          const primCy = topCursorY - grp.primaryDyFromTop;
          commitComponentMm(
            grp.spec.primary.designator,
            { x: colCx, y: primCy },
            grp.spec.primaryRot,
            grp.spec.hasDecoupling ? grp.spec.primary.designator : null,
            grp.spec.hasDecoupling ? DECOUPLING_RING_MM : 0
          );
        }

        for (const po of grp.passiveOffsets) {
          commitComponentMm(
            po.comp.designator,
            { x: colCx + po.dx, y: topCursorY - po.dyFromGroupTop },
            po.rot
          );
        }

        topCursorY -= grp.groupH + interGap;
      }
    }
  } else if (edgeDebugHeaders.length > 0) {
    let startHdrLeft = 0.5 + leftEntryRightX + colChannelMinMm;
    for (const hdr of edgeDebugHeaders) {
      const hEnv = envByDes.get(hdr.designator)!;
      const hRot: OrthogonalRotation = hEnv.wMm >= hEnv.hMm ? 0 : 90;
      const hSz = rotatedSize(hEnv.wMm, hEnv.hMm, hRot);
      const hCx = Math.min(
        boardWmm - 0.5 - hSz.w / 2,
        Math.max(0.5 + hSz.w / 2, startHdrLeft + hSz.w / 2)
      );
      const hCy = variant === "v1" ? hSz.h / 2 + 0.5 : boardHmm - hSz.h / 2 - 0.5;
      commitComponentMm(hdr.designator, { x: hCx, y: hCy }, hRot);
      startHdrLeft = hCx + hSz.w / 2 + 1.0;
    }
  }

  // 7. Place every paired decoupling capacitor inside its IC's `2.6mm` ring with escape-corridor scoring
  //    and unified clearance against other placed components AND other ICs' keepout rings!
  const boardWmil = mmToMil(boardWmm);
  const boardHmil = mmToMil(boardHmm);
  const pairIcByCap = new Map<string, string>(
    ownership.decouplingPairs.map((p) => [p.cap, p.ic])
  );

  for (const pair of ownership.decouplingPairs) {
    const icComp = compByDes.get(pair.ic);
    const capComp = compByDes.get(pair.cap);
    const icCenterMm = centersMm.get(pair.ic);
    const icRectMm = rectsMm.get(pair.ic);
    const icRot = rotationsDeg.get(pair.ic) ?? 0;
    const icEnv = envByDes.get(pair.ic);
    const capEnv = envByDes.get(pair.cap);

    if (!icComp || !capComp || !icCenterMm || !icRectMm || !icEnv || !capEnv) {
      throw new PlacementInfeasibleError({
        message: `Missing IC or decoupling capacitor geometry for pair ${pair.ic}.${pair.powerPin} <-> ${pair.cap}`,
        conflictingDesignators: [pair.ic, pair.cap],
        boardWmm,
        boardHmm,
        requiredWidthMm: boardWmm,
        requiredHeightMm: boardHmm,
      });
    }

    const icAnchorMm = anchorFromCenter(
      icCenterMm,
      icEnv.bboxCenterOffsetMm,
      icRot,
      "pcb"
    );
    const padKey = pair.powerPad ?? pair.powerPin;
    const matchedPad =
      icEnv.padsMm.find((p) => p.padNumber === padKey) ??
      icEnv.padsMm.find((p) => p.padNumber === pair.powerPin);

    let padMil = {
      x: mmToMil(icCenterMm.x),
      y: mmToMil(icCenterMm.y - icRectMm.h / 2 + 0.5),
      width: 20,
      height: 40,
    };
    if (matchedPad) {
      const rotPadVec = rotatePcbVector(
        { x: matchedPad.xMm, y: matchedPad.yMm },
        icRot
      );
      const rotPadSz = rotatedSize(matchedPad.wMm, matchedPad.hMm, icRot);
      padMil = {
        x: mmToMil(icAnchorMm.x + rotPadVec.x),
        y: mmToMil(icAnchorMm.y + rotPadVec.y),
        width: mmToMil(rotPadSz.w),
        height: mmToMil(rotPadSz.h),
      };
    }

    // Extract active non-power/non-GND signal pad coordinates of this IC so solver avoids blocking their escape rays
    const otherActiveIcPadsMil: Point2D[] = [];
    for (const icPin of icComp.pins) {
      const net = icPin.connectedNet.required?.trim();
      if (!net || icPin.electricalType === "nc") continue;
      if (net === pair.railNet || isGroundNetName(net)) continue;
      const pKey = icPin.padNumber || icPin.pinNumber;
      const pGeom =
        icEnv.padsMm.find((p) => p.padNumber === pKey) ??
        icEnv.padsMm.find((p) => p.padNumber === icPin.pinNumber);
      if (!pGeom) continue;
      const rv = rotatePcbVector({ x: pGeom.xMm, y: pGeom.yMm }, icRot);
      otherActiveIcPadsMil.push({
        x: mmToMil(icAnchorMm.x + rv.x),
        y: mmToMil(icAnchorMm.y + rv.y),
      });
    }

    // Identify IC GND pad and capacitor local power/GND pad offsets for exact E06 pad-to-pad distance
    let icGndPadMil: Point2D | undefined;
    if (pair.gndPin) {
      const gPinObj = icComp.pins.find((p) => p.pinNumber === pair.gndPin);
      const gPadKey = gPinObj?.padNumber || pair.gndPin;
      const gPad = icEnv.padsMm.find((p) => p.padNumber === gPadKey);
      if (gPad) {
        const rv = rotatePcbVector({ x: gPad.xMm, y: gPad.yMm }, icRot);
        icGndPadMil = {
          x: mmToMil(icAnchorMm.x + rv.x),
          y: mmToMil(icAnchorMm.y + rv.y),
        };
      }
    }

    let capPowerPadLocalMil: Point2D | undefined;
    let capGndPadLocalMil: Point2D | undefined;
    for (const cp of capComp.pins) {
      const net = cp.connectedNet.required?.trim();
      const padId = cp.padNumber || cp.pinNumber;
      const cg = capEnv.padsMm.find((p) => p.padNumber === padId);
      if (!cg) continue;
      if (net === pair.railNet && !capPowerPadLocalMil) {
        capPowerPadLocalMil = { x: mmToMil(cg.xMm), y: mmToMil(cg.yMm) };
      } else if (isGroundNetName(net) && !capGndPadLocalMil) {
        capGndPadLocalMil = { x: mmToMil(cg.xMm), y: mmToMil(cg.yMm) };
      }
    }

    const maxE06Mm = Math.min(
      2.4,
      (icComp.mcuSpec?.maxDecouplingDistanceMm ?? 3.0) - 0.1
    );

    const occupiedMil: Rect[] = [];
    for (const [otherDes, rMm] of rectsMm.entries()) {
      if (otherDes === pair.ic || otherDes === pair.cap) continue;
      // Inflate non-mate obstacles by the delta between nonMateClearanceMm and decoupleMateClearanceMm
      // so solver obstacle check matches the final verification gate 1:1!
      const isSameIcMate = pairIcByCap.get(otherDes) === pair.ic;
      const extraMm = isSameIcMate
        ? 0
        : Math.max(0, nonMateClearanceMm - decoupleMateClearanceMm);
      const eff = extraMm > 0 ? inflate(rMm, extraMm) : rMm;
      occupiedMil.push({
        cx: mmToMil(eff.cx),
        cy: mmToMil(eff.cy),
        w: mmToMil(eff.w),
        h: mmToMil(eff.h),
      });
    }
    // Also prevent invading OTHER ICs' 2.6mm decoupling rings
    for (const ko of keepoutRectsForNonDecoupling) {
      if (!ko.ownerIc || ko.ownerIc === pair.ic) continue;
      occupiedMil.push({
        cx: mmToMil(ko.rect.cx),
        cy: mmToMil(ko.rect.cy),
        w: mmToMil(ko.rect.w),
        h: mmToMil(ko.rect.h),
      });
    }

    const icRectMil: Rect = {
      cx: mmToMil(icRectMm.cx),
      cy: mmToMil(icRectMm.cy),
      w: mmToMil(icRectMm.w),
      h: mmToMil(icRectMm.h),
    };

    const solved = solveDecouplingSnap({
      padMil,
      icCenterMil: { x: mmToMil(icCenterMm.x), y: mmToMil(icCenterMm.y) },
      icRectMil,
      capSizeMil: { w: mmToMil(capEnv.wMm), h: mmToMil(capEnv.hMm) },
      occupiedRectsMil: occupiedMil,
      maxDistMil: mmToMil(2.4),
      maxPowerPadDistMil: mmToMil(maxE06Mm),
      capPowerPadLocalMil,
      capGndPadLocalMil,
      icGndPadMil,
      otherActiveIcPadsMil,
      boardSizeMil: {
        w: boardWmil,
        h: boardHmil,
        marginMil: mmToMil(BOARD_EDGE_MARGIN_MM),
      },
      capBboxCenterOffsetMil: {
        x: mmToMil(capEnv.bboxCenterOffsetMm.x),
        y: mmToMil(capEnv.bboxCenterOffsetMm.y),
      },
      icClearanceMil: mmToMil(decoupleMateClearanceMm),
      obstacleClearanceMil: mmToMil(decoupleMateClearanceMm),
      preferAlternateRank: variant === "v1" ? 1 : 0,
    });

    if (!solved) {
      throw new PlacementInfeasibleError({
        message: `Cannot snap decoupling capacitor ${pair.cap} within 2.4mm of ${pair.ic} pin ${pair.powerPin} on ${boardWmm}x${boardHmm}mm (${variant})`,
        conflictingDesignators: [pair.ic, pair.cap],
        boardWmm,
        boardHmm,
        requiredWidthMm: boardWmm + 4,
        requiredHeightMm: boardHmm + 4,
      });
    }

    commitComponentMm(
      pair.cap,
      { x: solved.centerMil.x * 0.0254, y: solved.centerMil.y * 0.0254 },
      solved.rotationDeg
    );
  }

  // 8. Hard Verification Gate:
  //    (a) Every component placed & bbox inside board (`margin = 0.3mm`),
  //    (b) Every copper pad `>= MIN_COPPER_EDGE_MM` (`> 10mil` M11-EDGE),
  //    (c) Unified pairwise collision check & decoupling ring protection,
  //    (d) E09 USB-to-ESD anchor distance `<= 9.8mm`.
  const allDes = contract.components.map((c) => c.designator);
  for (const des of allDes) {
    const r = rectsMm.get(des);
    const center = centersMm.get(des);
    const rot = rotationsDeg.get(des) ?? 0;
    const env = envByDes.get(des)!;

    if (!r || !center) {
      throw new PlacementInfeasibleError({
        message: `Component ${des} could not be placed on ${boardWmm}x${boardHmm}mm`,
        conflictingDesignators: [des],
        boardWmm,
        boardHmm,
        requiredWidthMm: boardWmm + 5,
        requiredHeightMm: boardHmm + 5,
      });
    }
    if (!insideBoard(r, boardWmm, boardHmm, BOARD_EDGE_MARGIN_MM)) {
      const overX = Math.max(
        0,
        BOARD_EDGE_MARGIN_MM - (r.cx - r.w / 2),
        r.cx + r.w / 2 - (boardWmm - BOARD_EDGE_MARGIN_MM)
      );
      const overY = Math.max(
        0,
        BOARD_EDGE_MARGIN_MM - (r.cy - r.h / 2),
        r.cy + r.h / 2 - (boardHmm - BOARD_EDGE_MARGIN_MM)
      );
      throw new PlacementInfeasibleError({
        message: `Component ${des} falls outside ${boardWmm}x${boardHmm}mm board envelope (margin=${BOARD_EDGE_MARGIN_MM}mm)`,
        conflictingDesignators: [des],
        boardWmm,
        boardHmm,
        requiredWidthMm: boardWmm + 2 * overX + 1,
        requiredHeightMm: boardHmm + 2 * overY + 1,
      });
    }

    const anchorMm = anchorFromCenter(center, env.bboxCenterOffsetMm, rot, "pcb");
    if (!checkCopperPadsInsideBoard(anchorMm, rot, env, boardWmm, boardHmm, MIN_COPPER_EDGE_MM)) {
      throw new PlacementInfeasibleError({
        message: `Component ${des} has copper pads closer than ${MIN_COPPER_EDGE_MM}mm (>10mil M11-EDGE) to board outline`,
        conflictingDesignators: [des],
        boardWmm,
        boardHmm,
        requiredWidthMm: boardWmm + 2,
        requiredHeightMm: boardHmm + 2,
      });
    }
  }

  for (let i = 0; i < allDes.length; i++) {
    const dA = allDes[i]!;
    const rA = rectsMm.get(dA)!;
    for (let j = i + 1; j < allDes.length; j++) {
      const dB = allDes[j]!;
      const rB = rectsMm.get(dB)!;
      const isDecoupleMate =
        pairIcByCap.get(dA) === dB ||
        pairIcByCap.get(dB) === dA ||
        (pairIcByCap.has(dA) && pairIcByCap.get(dA) === pairIcByCap.get(dB));
      const reqClearance = isDecoupleMate ? decoupleMateClearanceMm : nonMateClearanceMm;

      if (overlaps(rA, rB, reqClearance)) {
        throw new PlacementInfeasibleError({
          message: `Collision detected between ${dA} and ${dB} on ${boardWmm}x${boardHmm}mm (${variant})`,
          conflictingDesignators: [dA, dB],
          boardWmm,
          boardHmm,
          requiredWidthMm: boardWmm + 4,
          requiredHeightMm: boardHmm + 4,
        });
      }
    }

    for (const ko of keepoutRectsForNonDecoupling) {
      if (!ko.ownerIc) continue;
      if (dA === ko.ownerIc || pairIcByCap.get(dA) === ko.ownerIc) continue;
      if (overlaps(rA, ko.rect, 0)) {
        throw new PlacementInfeasibleError({
          message: `Component ${dA} invades 2.6mm decoupling ring of ${ko.ownerIc} on ${boardWmm}x${boardHmm}mm`,
          conflictingDesignators: [dA, ko.ownerIc],
          boardWmm,
          boardHmm,
          requiredWidthMm: boardWmm + 4,
          requiredHeightMm: boardHmm + 4,
        });
      }
    }
  }

  // 9. Thermal isolation warning audit (`sensor` vs `ldo` / `dcdc`)
  const sensors = contract.components.filter((c) => c.role === "sensor");
  const regulators = contract.components.filter(
    (c) => c.role === "ldo" || c.role === "dcdc"
  );
  for (const s of sensors) {
    const sc = centersMm.get(s.designator)!;
    for (const reg of regulators) {
      const rc = centersMm.get(reg.designator)!;
      const distMm = Math.hypot(sc.x - rc.x, sc.y - rc.y);
      if (distMm < HEAT_KEEPOUT_MM) {
        warnings.push(
          `Thermal proximity warning: sensor ${s.designator} is ${distMm.toFixed(2)}mm (< ${HEAT_KEEPOUT_MM}mm) from regulator ${reg.designator}.`
        );
      }
    }
  }

  // 10. Convert true bbox centers -> JLCEDA PCB anchor coordinates in `mil` & check E09 anchor distance (`<= 9.8mm`)
  const slotByDes = new Map<string, PcbPlacementSlot>();
  const slots: PcbPlacementSlot[] = contract.components.map((comp) => {
    const centerMm = centersMm.get(comp.designator)!;
    const rot = rotationsDeg.get(comp.designator) ?? 0;
    const env = envByDes.get(comp.designator)!;
    const anchorMm = anchorFromCenter(
      centerMm,
      env.bboxCenterOffsetMm,
      rot,
      "pcb"
    );
    const slot: PcbPlacementSlot = {
      designator: comp.designator,
      xMil: Number(mmToMil(anchorMm.x).toFixed(3)),
      yMil: Number(mmToMil(anchorMm.y).toFixed(3)),
      rotationDeg: rot,
      layerId: 1,
    };
    slotByDes.set(comp.designator, slot);
    return slot;
  });

  // E09 hard anchor proximity gate between USB-C receptacles and connected USB ESD diodes
  const usbComps = contract.components.filter((c) => c.role === "usb_c_receptacle");
  const esdComps = contract.components.filter((c) => c.role === "esd_diode");
  for (const usb of usbComps) {
    const usbNets = new Set(
      usb.pins
        .map((p) => p.connectedNet.required?.trim() ?? "")
        .filter((n) => Boolean(n) && !isGroundNetName(n))
    );
    const usbSlot = slotByDes.get(usb.designator)!;
    for (const esd of esdComps) {
      const sharesUsbNet = esd.pins.some((p) => {
        const n = p.connectedNet.required?.trim() ?? "";
        return Boolean(n) && !isGroundNetName(n) && usbNets.has(n);
      });
      if (!sharesUsbNet) continue;
      const esdSlot = slotByDes.get(esd.designator)!;
      const distMm =
        Math.hypot(esdSlot.xMil - usbSlot.xMil, esdSlot.yMil - usbSlot.yMil) *
        0.0254;
      if (distMm > 9.8) {
        throw new PlacementInfeasibleError({
          message: `USB ESD diode ${esd.designator} anchor distance to ${usb.designator} is ${distMm.toFixed(2)}mm (> 9.8mm E09 threshold)`,
          conflictingDesignators: [usb.designator, esd.designator],
          boardWmm,
          boardHmm,
          requiredWidthMm: boardWmm,
          requiredHeightMm: boardHmm,
        });
      }
    }
  }

  return {
    slots,
    rectsMmByDesignator: rectsMm,
    centersMmByDesignator: centersMm,
    warnings,
  };
}

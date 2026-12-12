/**
 * @veriboard/placement/geometry
 * Pure 2D metric/mil bounding-box primitives, collision & board-envelope predicates,
 * and empirically calibrated JLCEDA PCB (`ccw_plus_y_up`) & Schematic (`cw_plus_y_up`)
 * anchor/center offset transforms.
 */

import type {
  BBox,
  FootprintGeometry,
  SymbolGeometry,
} from "../../device-resolver/src/geometry.ts";

export const MIL_TO_MM = 0.0254;
export const MM_TO_MIL = 1 / MIL_TO_MM;

export interface Point2D {
  x: number;
  y: number;
}

export interface Rect {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

export type OrthogonalRotation = 0 | 90 | 180 | 270;

export interface NormalizedPadGeometryMm {
  padNumber: string;
  xMm: number;
  yMm: number;
  wMm: number;
  hMm: number;
}

export interface NormalizedFootprintEnvelopeMm {
  wMm: number;
  hMm: number;
  bboxCenterOffsetMm: Point2D;
  padsMm: NormalizedPadGeometryMm[];
  isFallback: boolean;
}

export interface NormalizedSymbolEnvelope {
  w: number;
  h: number;
  bboxCenterOffset: Point2D;
  isFallback: boolean;
}

export function mmToMil(mm: number): number {
  return mm / MIL_TO_MM;
}

export function milToMm(mil: number): number {
  return mil * MIL_TO_MM;
}

export function normalizeRotation(rot: number): OrthogonalRotation {
  const norm = (((Math.round(rot) % 360) + 360) % 360);
  if (norm === 90) return 90;
  if (norm === 180) return 180;
  if (norm === 270) return 270;
  return 0;
}

export function rotatedSize(
  w: number,
  h: number,
  rot: number
): { w: number; h: number } {
  const norm = normalizeRotation(rot);
  if (norm === 90 || norm === 270) {
    return { w: h, h: w };
  }
  return { w, h };
}

export function inflate(r: Rect, deltaMm: number): Rect {
  return {
    cx: r.cx,
    cy: r.cy,
    w: Math.max(0, r.w + 2 * deltaMm),
    h: Math.max(0, r.h + 2 * deltaMm),
  };
}

export function overlaps(a: Rect, b: Rect, clearanceMm = 0): boolean {
  const eps = 1e-6;
  const minDx = (a.w + b.w) / 2 + clearanceMm - eps;
  const minDy = (a.h + b.h) / 2 + clearanceMm - eps;
  return Math.abs(a.cx - b.cx) < minDx && Math.abs(a.cy - b.cy) < minDy;
}

export function insideBoard(
  r: Rect,
  boardWmm: number,
  boardHmm: number,
  marginMm = 0.3
): boolean {
  const eps = 1e-6;
  return (
    r.cx - r.w / 2 >= marginMm - eps &&
    r.cx + r.w / 2 <= boardWmm - marginMm + eps &&
    r.cy - r.h / 2 >= marginMm - eps &&
    r.cy + r.h / 2 <= boardHmm - marginMm + eps
  );
}

/**
 * Rotates a relative 2D vector in JLCEDA PCB coordinates (`ccw_plus_y_up`):
 *   0°   -> (x, y)
 *   90°  -> (-y, x)
 *   180° -> (-x, -y)
 *   270° -> (y, -x)
 */
export function rotatePcbVector(v: Point2D, rot: number): Point2D {
  const norm = normalizeRotation(rot);
  if (norm === 90) return { x: -v.y, y: v.x };
  if (norm === 180) return { x: -v.x, y: -v.y };
  if (norm === 270) return { x: v.y, y: -v.x };
  return { x: v.x, y: v.y };
}

/**
 * Rotates a relative 2D vector in JLCEDA Schematic coordinates (`cw_plus_y_up`):
 *   0°   -> (x, y)
 *   90°  -> (y, -x)
 *   180° -> (-x, -y)
 *   270° -> (-y, x)
 */
export function rotateSchVector(v: Point2D, rot: number): Point2D {
  const norm = normalizeRotation(rot);
  if (norm === 90) return { x: v.y, y: -v.x };
  if (norm === 180) return { x: -v.x, y: -v.y };
  if (norm === 270) return { x: -v.y, y: v.x };
  return { x: v.x, y: v.y };
}

/**
 * Computes the JLCEDA placement anchor point from a desired bounding-box center
 * by subtracting the rotated bounding-box center offset.
 */
export function anchorFromCenter(
  center: Point2D,
  bboxCenterOffset: Point2D,
  rot: number,
  domain: "pcb" | "sch" = "pcb"
): Point2D {
  const rotated =
    domain === "sch"
      ? rotateSchVector(bboxCenterOffset, rot)
      : rotatePcbVector(bboxCenterOffset, rot);
  return {
    x: center.x - rotated.x,
    y: center.y - rotated.y,
  };
}

/**
 * Inverse of `anchorFromCenter`: recovers the true bounding-box center from
 * a component anchor point and its library bounding-box center offset.
 */
export function centerFromAnchor(
  anchor: Point2D,
  bboxCenterOffset: Point2D,
  rot: number,
  domain: "pcb" | "sch" = "pcb"
): Point2D {
  const rotated =
    domain === "sch"
      ? rotateSchVector(bboxCenterOffset, rot)
      : rotatePcbVector(bboxCenterOffset, rot);
  return {
    x: anchor.x + rotated.x,
    y: anchor.y + rotated.y,
  };
}

function selectBBox(
  courtyard: BBox | null | undefined,
  full: BBox | null | undefined,
  body: BBox | null | undefined
): BBox | null {
  return courtyard ?? full ?? body ?? null;
}

export function extractFootprintEnvelopeMm(
  fp: FootprintGeometry | null | undefined,
  fallbackMm: { wMm: number; hMm: number } = { wMm: 5.0, hMm: 5.0 }
): NormalizedFootprintEnvelopeMm {
  const box = fp ? selectBBox(fp.courtyardBBox, fp.fullBBox, fp.bodyBBox) : null;
  if (!box) {
    return {
      wMm: fallbackMm.wMm,
      hMm: fallbackMm.hMm,
      bboxCenterOffsetMm: { x: 0, y: 0 },
      padsMm: [],
      isFallback: true,
    };
  }
  const wMil = Math.max(15.748, Math.abs(box.maxX - box.minX));
  const hMil = Math.max(15.748, Math.abs(box.maxY - box.minY));
  const cxMil = (box.minX + box.maxX) / 2;
  const cyMil = (box.minY + box.maxY) / 2;
  const padsMm: NormalizedPadGeometryMm[] = (fp?.pads ?? []).map((p) => {
    const pwMil =
      typeof p.width === "number" && p.width > 0
        ? p.width
        : p.bbox
          ? Math.abs(p.bbox.maxX - p.bbox.minX)
          : 24;
    const phMil =
      typeof p.height === "number" && p.height > 0
        ? p.height
        : p.bbox
          ? Math.abs(p.bbox.maxY - p.bbox.minY)
          : 24;
    return {
      padNumber: String(p.padNumber),
      xMm: Number(p.x) * MIL_TO_MM,
      yMm: Number(p.y) * MIL_TO_MM,
      wMm: pwMil * MIL_TO_MM,
      hMm: phMil * MIL_TO_MM,
    };
  });

  return {
    wMm: wMil * MIL_TO_MM,
    hMm: hMil * MIL_TO_MM,
    bboxCenterOffsetMm: {
      x: cxMil * MIL_TO_MM,
      y: cyMil * MIL_TO_MM,
    },
    padsMm,
    isFallback: false,
  };
}

export function extractSymbolEnvelope(
  sym: SymbolGeometry | null | undefined,
  fallback: { w: number; h: number } = { w: 80, h: 60 }
): NormalizedSymbolEnvelope {
  const box = sym ? (sym.fullBBox ?? sym.bodyBBox) : null;
  if (!box) {
    return {
      w: fallback.w,
      h: fallback.h,
      bboxCenterOffset: { x: 0, y: 0 },
      isFallback: true,
    };
  }
  return {
    w: Math.max(20, Math.abs(box.maxX - box.minX)),
    h: Math.max(16, Math.abs(box.maxY - box.minY)),
    bboxCenterOffset: {
      x: (box.minX + box.maxX) / 2,
      y: (box.minY + box.maxY) / 2,
    },
    isFallback: false,
  };
}

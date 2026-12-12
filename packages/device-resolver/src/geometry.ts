/**
 * @veriboard/device-resolver/geometry
 * Normalized JLCEDA symbol/footprint geometry types, canonical geometry hashing,
 * and empirically calibrated schematic coordinate transform (`cw_plus_y_up`).
 */

import { createHash } from "node:crypto";
import { canonicalJsonStringify } from "../../llm-gateway/src/index.ts";

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface SymbolPinGeometry {
  pinId: string;
  pinNumber: string;
  pinName: string;
  x: number;
  y: number;
  rotation: number;
  side: string | null;
  length: number | null;
  direction: string | null;
}

export interface SymbolGeometry {
  uuid: string;
  subPartName: string | null;
  bodyBBox: BBox | null;
  fullBBox: BBox | null;
  pins: SymbolPinGeometry[];
}

export interface FootprintPadGeometry {
  padId?: string;
  padNumber: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  rotation?: number;
  shape?: string;
  type?: string;
  plated?: boolean;
  layerIds?: number[];
  bbox?: BBox;
  [key: string]: unknown;
}

export interface FootprintGeometry {
  uuid: string;
  bodyBBox: BBox | null;
  fullBBox: BBox | null;
  courtyardBBox: BBox | null;
  pads: FootprintPadGeometry[];
}

export interface SchCalibrationRotationSample {
  anchorX: number;
  anchorY: number;
  rotation: number;
  pins: Array<{
    pinNumber: string;
    pinName: string;
    x: number;
    y: number;
  }>;
}

export interface SchCalibrationData {
  matchedTransformId: string;
  maxError: number | null;
  rotations: Record<string, SchCalibrationRotationSample>;
}

export function computeGeometryHash(
  symbolGeometry: SymbolGeometry | null | undefined,
  footprintGeometry: FootprintGeometry | null | undefined
): string {
  const canonical = canonicalJsonStringify({
    symbolGeometry: symbolGeometry ?? null,
    footprintGeometry: footprintGeometry ?? null,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Maps a library symbol pin coordinate `(pin.x, pin.y)` to absolute schematic canvas
 * coordinates given component anchor `(anchor.x, anchor.y)` and `rotation` in degrees.
 *
 * Calibrated empirically on JLCEDA Pro v4.1.128 across 5 core parts (CH340N, STM32G030,
 * SHT40, USBLC6-2SC6, AMS1117-3.3) at 0/90/180/270 degrees with 0.000000 max error:
 * JLCEDA schematic rotation is clockwise in a Y-up coordinate frame (`cw_plus_y_up`):
 *   0°   -> (ax + px, ay + py)
 *   90°  -> (ax + py, ay - px)
 *   180° -> (ax - px, ay - py)
 *   270° -> (ax - py, ay + px)
 */
export function applySchTransform(
  pin: { x: number; y: number },
  anchor: { x: number; y: number },
  rotation: number
): { x: number; y: number } {
  const norm = ((rotation % 360) + 360) % 360;
  if (Math.abs(norm - 0) < 1e-9 || Math.abs(norm - 360) < 1e-9) {
    return { x: anchor.x + pin.x, y: anchor.y + pin.y };
  }
  if (Math.abs(norm - 90) < 1e-9) {
    return { x: anchor.x + pin.y, y: anchor.y - pin.x };
  }
  if (Math.abs(norm - 180) < 1e-9) {
    return { x: anchor.x - pin.x, y: anchor.y - pin.y };
  }
  if (Math.abs(norm - 270) < 1e-9) {
    return { x: anchor.x - pin.y, y: anchor.y + pin.x };
  }
  const rad = (-norm * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return {
    x: anchor.x + pin.x * c - pin.y * s,
    y: anchor.y + pin.x * s + pin.y * c,
  };
}

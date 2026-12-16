import type {
  ProductCatalog,
} from "../catalog.ts";

import type {
  ProductReadback,
} from "../reader.ts";

export type Tier =
  | "BASIC"
  | "EXTENDED"
  | "UNKNOWN";

export interface PartClass {
  tier: Tier;

  source:
    | "supply_3c_device"
    | "supply_3c_catalog"
    | "e2_verified_snapshot"
    | "unknown";

  mpn: string | null;

  snapshotSha256: string | null;
}

export interface SmtCatalog {
  product: ProductCatalog;

  classes: ReadonlyMap<string, PartClass>;
}

export interface BomItem {
  line: number;

  quantity: number;

  refs: string[];

  footprint: string;

  mpn: string;

  lcsc: string;

  supplier: string;

  value: string;
}

export interface Point {
  x: number;
  y: number;
}

export interface CplItem {
  line: number;

  ref: string;
  device: string;
  footprint: string;

  mid: Point;
  origin: Point;
  pad: Point;

  pins: number;

  layer: "T" | "B";

  rotation: number;

  smd: boolean;
}

export interface ManufacturingBytes {
  bom: Uint8Array;

  cpl: Uint8Array;

  gerber?: Uint8Array;
}

export interface AssemblyPolicy {
  /**
   * 工程师明确指定的不贴位号。
   * 不根据位号前缀或 SMD=No 自动生成。
   */
  dnpRefs?: readonly string[];
}

export interface ReviewInput {
  artifacts: ManufacturingBytes;

  catalog: SmtCatalog;

  policy?: AssemblyPolicy;

  /**
   * 仅由受信任进程内采集层提供。
   * 不开放给 HTTP/MCP 客户端直接注入。
   */
  raw?: ProductReadback;
}

export interface Finding {
  level: "BLOCK" | "REVIEW" | "GAP" | "INFO";

  code: string;

  ref: string | null;

  detail: string;
}

export interface Drill {
  a: Point;

  b: Point;

  diameterMm: number;

  slot: boolean;
}

export interface Aperture {
  shape: "R" | "O" | "C" | "ROUND_RECT";

  width: number;

  height: number;

  radius: number;
}

export interface Flash extends Point, Aperture {}

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface RegionBox extends Box {
  polygon: Point[];

  /**
   * 每段圆弧以整圆包络记录。
   * 若待判断点落入圆弧包络，
   * 不用直线弦替代真实弧线作肯定判断。
   */
  arcDisks: Array<{
    x: number;

    y: number;

    radius: number;
  }>;
}

export interface CamLayer {
  flashes: Flash[];

  regions: RegionBox[];
}

export interface CamData {
  files: string[];

  outline: Box;

  topMask: CamLayer;

  bottomMask: CamLayer;

  topPaste: CamLayer | null;

  bottomPaste: CamLayer | null;

  pth: Drill[];

  npth: Drill[];

  vias: Drill[] | null;

  physicalHoles: number;

  pthSlots: number;

  viaSubsetVerified: boolean | null;
}

export const MIL_MM = 0.0254;

/**
 * CPL 为 0.001 mm 量化，
 * 既有 PCB 绑定最大轴误差 0.055 mil。
 *
 * 另保留 0.001 mm 用于两次量化及浮点转换。
 */
export const POSITION_EPS_MM = 0.0025;

export function normalizeAngle(
  degrees: number
): number {
  const value =
    ((degrees % 360) + 360) % 360;

  return Math.abs(value - 360) < 1e-8 ||
    Math.abs(value) < 1e-8
    ? 0
    : value;
}

export function angleDifference(
  a: number,
  b: number
): number {
  const d = Math.abs(
    normalizeAngle(a) -
    normalizeAngle(b)
  );

  return Math.min(d, 360 - d);
}

export function rotate(
  point: Point,

  angle: number
): Point {
  const rad =
    normalizeAngle(angle) * Math.PI / 180;

  const c = Math.cos(rad);
  const s = Math.sin(rad);

  return {
    x: point.x * c - point.y * s,

    y: point.x * s + point.y * c,
  };
}

export function axisError(
  a: Point,
  b: Point
): number {
  return Math.max(
    Math.abs(a.x - b.x),

    Math.abs(a.y - b.y)
  );
}

export function near(
  a: Point,
  b: Point,

  eps = POSITION_EPS_MM
): boolean {
  return axisError(a, b) <= eps;
}

export function round(
  value: number
): number {
  return Number(value.toFixed(6));
}

export function direction(
  p: Point,

  eps = POSITION_EPS_MM
): string {
  const horizontal = Math.abs(p.x) <= eps
    ? ""
    : p.x > 0 ? "R" : "L";

  const vertical = Math.abs(p.y) <= eps
    ? ""
    : p.y > 0 ? "T" : "B";

  return vertical + horizontal || "CENTER";
}

export function validSku(
  value: string
): boolean {
  return /^C(?!99)[1-9]\d{0,15}$/
    .test(value);
}

export function validRef(
  value: string
): boolean {
  return (
    /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
      .test(value) &&

    ![
      "constructor",
      "prototype",
      "__proto__",
    ].includes(value.toLowerCase())
  );
}

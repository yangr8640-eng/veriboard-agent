import assert from "node:assert/strict";

import {
  readGerberZip,
} from "./zip.ts";

import {
  near,
  round,

  type Aperture,
  type Box,
  type CamData,
  type CamLayer,
  type Drill,
  type Flash,
  type Point,
  type RegionBox,
} from "./types.ts";

const SCALE = 100_000;

const LIMIT_COMMANDS = 300_000;

const ROUND_RECT_MACRO = [
  "AMRoundRect",

  "1,1,$1,$2,$3",
  "1,1,$1,$4,$5",

  "1,1,$1,0-$2,0-$3",
  "1,1,$1,0-$4,0-$5",

  "20,1,$1,$2,$3,$4,$5,0",

  "20,1,$1,$4,$5,0-$2,0-$3,0",

  "20,1,$1,0-$2,0-$3,0-$4,0-$5,0",

  "20,1,$1,0-$4,0-$5,$2,$3,0",

  "4,1,4,$2,$3,$4,$5,0-$2,0-$3,0-$4,0-$5,$2,$3,0",
].join("*");

function decoded(
  input: Uint8Array
): string {
  assert(
    input.byteLength > 0 &&
      input.byteLength <= 16 * 1024 * 1024,

    "SMT_CAM_SIZE"
  );

  const value = new TextDecoder(
    "utf-8",

    { fatal: true }
  ).decode(input);

  assert(
    !value.includes("\0"),

    "SMT_CAM_NUL"
  );

  return value;
}

function decimal(
  value: string
): number {
  assert(
    /^[+-]?\d{1,5}(?:\.\d{1,8})?$/
      .test(value),

    "SMT_CAM_DECIMAL"
  );

  const n = Number(value);

  assert(
    Number.isFinite(n) &&
      Math.abs(n) <= 10000,

    "SMT_CAM_DECIMAL_RANGE"
  );

  return n;
}

function drillCoord(
  value: string
): number {
  assert(
    /^[+-]?(?:0|\d{1,4}\.\d{1,5})$/
      .test(value),

    "SMT_EXCELLON_COORDINATE"
  );

  return decimal(value);
}

function coordinateKey(
  p: Point
): string {
  return (
    Math.round(p.x * SCALE) + "," +

    Math.round(p.y * SCALE)
  );
}

function drillKey(
  d: Drill,

  diameter = true
): string {
  const ends = [
    coordinateKey(d.a),

    coordinateKey(d.b),
  ].sort();

  return (
    ends.join("/") +

    (
      diameter
        ? "/" + Math.round(d.diameterMm * SCALE)
        : ""
    )
  );
}

export function drillCenter(
  d: Drill
): Point {
  return {
    x: (d.a.x + d.b.x) / 2,

    y: (d.a.y + d.b.y) / 2,
  };
}

export function drillLength(
  d: Drill
): number {
  return round(
    Math.hypot(
      d.a.x - d.b.x,

      d.a.y - d.b.y
    ) + d.diameterMm
  );
}

export function parseDrill(
  input: Uint8Array,

  plated: boolean
): Drill[] {
  const text = decoded(input);

  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  assert(
    lines.length <= LIMIT_COMMANDS,

    "SMT_EXCELLON_COMMAND_LIMIT"
  );

  const type = lines.filter(
    (v) => v.startsWith(";TYPE=")
  );

  assert.deepEqual(
    type,

    [
      plated
        ? ";TYPE=PLATED"
        : ";TYPE=NON_PLATED",
    ],

    "SMT_EXCELLON_PLATING_CONFLICT"
  );

  const commands = lines.filter(
    (line) => !line.startsWith(";")
  );

  assert.equal(
    commands[0],

    "M48",

    "SMT_EXCELLON_HEADER"
  );

  assert.equal(
    commands[1],

    "METRIC,LZ,0000.00000",

    "SMT_EXCELLON_FORMAT"
  );

  const tools = new Map<string, number>();

  let i = 2;

  while (i < commands.length) {
    const line = commands[i]!;

    if (line === "%") break;

    const match =
      /^T(\d{1,3})C(\d+\.\d{1,5})$/
        .exec(line);

    assert(
      match,

      "SMT_EXCELLON_TOOL_INVALID"
    );

    const id = match[1]!;

    const diameter = decimal(match[2]!);

    assert(
      !tools.has(id) &&
        diameter > 0 &&
        diameter <= 100,

      "SMT_EXCELLON_TOOL_DUPLICATE"
    );

    tools.set(id, diameter);

    i++;
  }

  assert(
    commands[i++] === "%" &&
      commands[i++] === "G05" &&
      commands[i++] === "G90" &&
      commands.at(-1) === "M30",

    "SMT_EXCELLON_MODAL_STATE"
  );

  const result: Drill[] = [];

  const seen = new Set<string>();

  let diameter: number | undefined;

  for (; i < commands.length - 1; i++) {
    const line = commands[i]!;

    const select =
      /^T(\d{1,3})$/.exec(line);

    if (select) {
      diameter = tools.get(select[1]!);

      assert(
        diameter !== undefined,

        "SMT_EXCELLON_UNKNOWN_TOOL"
      );

      continue;
    }

    const hit =
      /^X([-+\d.]+)Y([-+\d.]+)(?:G85X([-+\d.]+)Y([-+\d.]+))?$/
        .exec(line);

    assert(
      hit && diameter !== undefined,

      "SMT_EXCELLON_UNSUPPORTED_COMMAND"
    );

    const a = {
      x: drillCoord(hit[1]!),

      y: drillCoord(hit[2]!),
    };

    const slot = hit[3] !== undefined;

    const b = slot
      ? {
          x: drillCoord(hit[3]!),

          y: drillCoord(hit[4]!),
        }

      : { ...a };

    if (slot) {
      assert(
        coordinateKey(a) !== coordinateKey(b),

        "SMT_EXCELLON_ZERO_SLOT"
      );
    }

    const drill = {
      a,
      b,

      diameterMm: diameter,

      slot,
    };

    const key = drillKey(
      drill,

      false
    );

    assert(
      !seen.has(key),

      "SMT_EXCELLON_DUPLICATE_LOCATION"
    );

    seen.add(key);

    result.push(drill);
  }

  return result;
}

export function reconcileDrills(
  pth: Drill[],

  npth: Drill[],

  vias: Drill[] | null
) {
  const plated = new Set(
    pth.map((d) => drillKey(d))
  );

  const locations = new Set(
    pth.map((d) => drillKey(d, false))
  );

  for (const d of npth) {
    assert(
      !locations.has(drillKey(d, false)),

      "SMT_PTH_NPTH_LOCATION_CONFLICT"
    );
  }

  if (vias !== null) {
    for (const via of vias) {
      assert(
        !via.slot &&
          plated.has(drillKey(via)),

        "SMT_VIA_NOT_PTH_SUBSET"
      );
    }
  }

  return {
    physicalHoles:
      pth.length + npth.length,

    pthSlots:
      pth.filter((d) => d.slot).length,

    viaSubsetVerified:
      vias === null ? null : true,
  };
}

/**
 * 支持本轮实测 EasyEDA Pro v4.1.128
 * FSLAX45Y45 / MOMM Gerber 子集。
 */
function gerberCommands(
  bytes: Uint8Array
): string[] {
  const text = decoded(bytes);

  const result: string[] = [];

  let i = 0;

  while (i < text.length) {
    const c = text[i]!;

    if (/\s/.test(c)) {
      i++;
      continue;
    }

    let command: string;

    if (c === "%") {
      const end = text.indexOf("%", i + 1);

      assert(
        end > i + 1 &&
          text[end - 1] === "*",

        "SMT_GERBER_PARAMETER"
      );

      command = text.slice(i + 1, end - 1);

      i = end + 1;
    } else {
      const end = text.indexOf("*", i);

      assert(
        end > i,

        "SMT_GERBER_COMMAND"
      );

      command = text.slice(i, end);

      i = end + 1;
    }

    command = command.trim();

    assert(
      command.length > 0 &&
        command.length <= 32_768,

      "SMT_GERBER_COMMAND_SIZE"
    );

    if (/^G04(?:\s|$)/.test(command)) {
      continue;
    }

    result.push(command);

    assert(
      result.length <= LIMIT_COMMANDS,

      "SMT_GERBER_COMMAND_LIMIT"
    );
  }

  assert(
    result[0] === "FSLAX45Y45" &&
      result[1] === "MOMM" &&
      result.at(-1) === "M02",

    "SMT_GERBER_FORMAT"
  );

  return result.slice(2, -1);
}

function point(
  x: string,

  y: string
): Point {
  assert(
    /^-?\d{1,9}$/.test(x) &&
      /^-?\d{1,9}$/.test(y),

    "SMT_GERBER_COORDINATE"
  );

  return {
    x: Number(x) / SCALE,

    y: Number(y) / SCALE,
  };
}

function aperture(
  kind: string,

  data: string,

  roundRectDefined: boolean
): Aperture {
  const args = data.split("X")
    .map(decimal);

  if (kind === "C") {
    assert.equal(args.length, 1);

    assert(args[0]! > 0);

    return {
      shape: "C",

      width: args[0]!,

      height: args[0]!,

      radius: args[0]! / 2,
    };
  }

  if (kind === "R" || kind === "O") {
    assert.equal(args.length, 2);

    const [width, height] = args as [
      number,
      number,
    ];

    assert(width > 0 && height > 0);

    return {
      shape: kind,

      width,

      height,

      radius: kind === "O"
        ? Math.min(width, height) / 2
        : 0,
    };
  }

  assert(
    kind === "RoundRect" &&
      roundRectDefined &&
      args.length === 5,

    "SMT_GERBER_APERTURE_UNSUPPORTED"
  );

  const [diameter, x1, y1, x2, y2] =
    args as [
      number,
      number,
      number,
      number,
      number,
    ];

  assert(
    diameter > 0 &&

    (
      (
        x1 === -x2 &&
        y1 === y2
      ) ||
      (
        x1 === x2 &&
        y1 === -y2
      )
    ) &&

    x1 !== 0 &&
    y1 !== 0,

    "SMT_GERBER_ROUND_RECT_PARAMETERS"
  );

  return {
    shape: "ROUND_RECT",

    width: round(
      2 * Math.abs(x1) + diameter
    ),

    height: round(
      2 * Math.abs(y1) + diameter
    ),

    radius: diameter / 2,
  };
}

export function parseOutline(
  bytes: Uint8Array
): Box {
  const vertices: Point[] = [];

  const known = new Set<string>();

  let selected = false;

  for (const command of gerberCommands(bytes)) {
    if (command === "G75") continue;

    const definition =
      /^ADD(\d+)C,([\d.]+)$/.exec(command);

    if (definition) {
      assert(
        !known.has(definition[1]!) &&
          decimal(definition[2]!) > 0,

        "SMT_GKO_APERTURE"
      );

      known.add(definition[1]!);

      continue;
    }

    const select =
      /^(?:G54)?D(\d+)$/.exec(command);

    if (select) {
      assert(known.has(select[1]!));

      selected = true;
      continue;
    }

    const hit =
      /^G01X(-?\d+)Y(-?\d+)D0([12])$/
        .exec(command);

    assert(
      hit && selected &&

      (
        vertices.length === 0
          ? hit[3] === "2"
          : hit[3] === "1"
      ),

      "SMT_GKO_UNSUPPORTED_PATH"
    );

    vertices.push(
      point(hit[1]!, hit[2]!)
    );
  }

  assert.equal(
    vertices.length,

    5,

    "SMT_GKO_RECTANGLE_REQUIRED"
  );

  assert.deepEqual(
    vertices[0],

    vertices[4],

    "SMT_GKO_NOT_CLOSED"
  );

  vertices.pop();

  const box = {
    minX: Math.min(...vertices.map((p) => p.x)),

    minY: Math.min(...vertices.map((p) => p.y)),

    maxX: Math.max(...vertices.map((p) => p.x)),

    maxY: Math.max(...vertices.map((p) => p.y)),
  };

  assert(
    box.maxX > box.minX &&
      box.maxY > box.minY &&

      new Set(
        vertices.map(coordinateKey)
      ).size === 4 &&

      vertices.every((p, i) => {
        const next = vertices[(i + 1) % 4]!;

        return (
          (p.x === box.minX || p.x === box.maxX) &&
          (p.y === box.minY || p.y === box.maxY) &&

          ((p.x === next.x) !== (p.y === next.y))
        );
      }),

    "SMT_GKO_RECTANGLE_INVALID"
  );

  return box;
}

/**
 * Flash 按已验证宏和光圈精确解析。
 * Region 仅保留保守包围盒，不伪造任意多边形面积。
 */
export function parseImageLayer(
  bytes: Uint8Array
): CamLayer {
  const apertures = new Map<string, Aperture>();

  const flashes: Flash[] = [];

  const regions: RegionBox[] = [];

  let roundRectDefined = false;

  let active: Aperture | undefined;

  let region: RegionBox | null = null;

  let first: Point | null = null;

  let last: Point | null = null;

  let vertices = 0;

  for (const command of gerberCommands(bytes)) {
    if (
      command === "G75" ||
      command === "LPD"
    ) {
      assert(!region);

      continue;
    }

    if (command.startsWith("AM")) {
      assert(
        !region &&
          !roundRectDefined &&
          command === ROUND_RECT_MACRO,

        "SMT_GERBER_UNKNOWN_MACRO"
      );

      roundRectDefined = true;

      continue;
    }

    const definition =
      /^ADD(\d+)(RoundRect|R|O|C),(.+)$/
        .exec(command);

    if (definition) {
      assert(
        !region &&
          !apertures.has(definition[1]!),

        "SMT_GERBER_DUPLICATE_APERTURE"
      );

      apertures.set(
        definition[1]!,

        aperture(
          definition[2]!,

          definition[3]!,

          roundRectDefined
        )
      );

      continue;
    }

    const select =
      /^(?:G54)?D(\d+)$/.exec(command);

    if (select) {
      assert(!region);

      active = apertures.get(select[1]!);

      assert(
        active,

        "SMT_GERBER_UNKNOWN_APERTURE"
      );

      continue;
    }

    if (command === "G36") {
      assert(
        !region,

        "SMT_GERBER_NESTED_REGION"
      );

      region = {
        minX: Infinity,

        minY: Infinity,

        maxX: -Infinity,

        maxY: -Infinity,

        polygon: [],

        arcDisks: [],
      };

      vertices = 0;
      first = null;
      last = null;

      continue;
    }

    if (command === "G37") {
      assert(
        region &&
          first &&
          last &&
          vertices >= 4 &&

          near(first, last, 0.000001),

        "SMT_GERBER_REGION_NOT_CLOSED"
      );

      regions.push(region);

      region = null;

      continue;
    }

    const hit =
      /^G0([123])X(-?\d+)Y(-?\d+)(?:I(-?\d+)J(-?\d+))?D0([123])$/
        .exec(command);

    assert(
      hit,

      "SMT_GERBER_UNSUPPORTED_DRAW"
    );

    const p = point(
      hit[2]!,

      hit[3]!
    );

    if (!region) {
      assert(
        hit[1] === "1" &&
          hit[6] === "3" &&
          hit[4] === undefined &&
          active,

        "SMT_GERBER_FLASH_REQUIRED"
      );

      flashes.push({
        ...p,

        ...active,
      });

      continue;
    }

    const initial = vertices === 0;

    assert(
      initial
        ? hit[6] === "2" && hit[1] === "1"
        : hit[6] === "1",

      "SMT_GERBER_REGION_DRAW_MODE"
    );

    region.minX = Math.min(region.minX, p.x);

    region.minY = Math.min(region.minY, p.y);

    region.maxX = Math.max(region.maxX, p.x);

    region.maxY = Math.max(region.maxY, p.y);

    if (hit[1] !== "1") {
      assert(
        last &&
          hit[4] !== undefined &&
          hit[5] !== undefined,

        "SMT_GERBER_ARC_CENTER"
      );

      const offset = point(
        hit[4],

        hit[5]
      );

      const cx = last.x + offset.x;

      const cy = last.y + offset.y;

      const r = Math.hypot(
        offset.x,

        offset.y
      );

      assert(
        r > 0 &&
          Math.abs(
            r - Math.hypot(p.x - cx, p.y - cy)
          ) <= 0.00015,

        "SMT_GERBER_ARC_RADIUS_CONFLICT"
      );

      region.arcDisks.push({
        x: cx,

        y: cy,

        radius: r,
      });

      // 使用整圆包围盒，避免忽略弧线极值。
      region.minX = Math.min(region.minX, cx - r);

      region.maxX = Math.max(region.maxX, cx + r);

      region.minY = Math.min(region.minY, cy - r);

      region.maxY = Math.max(region.maxY, cy + r);
    } else {
      assert.equal(
        hit[4],

        undefined,

        "SMT_GERBER_LINEAR_WITH_ARC_OFFSET"
      );
    }

    region.polygon.push(p);

    if (initial) first = p;

    last = p;

    vertices++;
  }

  assert(
    !region,

    "SMT_GERBER_UNTERMINATED_REGION"
  );

  return {
    flashes,

    regions,
  };
}

export function readCam(
  bytes: Uint8Array
): CamData {
  const zip = readGerberZip(bytes);

  return readCamEntries(zip);
}

export function readCamEntries(
  files: ReadonlyMap<string, Buffer>
): CamData {
  const names = [...files.keys()].sort();

  function layer(
    extension: string,

    required: true
  ): Buffer;

  function layer(
    extension: string,

    required: false
  ): Buffer | null;

  function layer(
    extension: string,

    required: boolean
  ): Buffer | null {
    const matches = names.filter(
      (n) =>
        n.toUpperCase()
          .endsWith("." + extension)
    );

    assert(
      matches.length <= 1,

      "SMT_CAM_AMBIGUOUS_LAYER:" + extension
    );

    if (!matches.length) {
      assert(
        !required,

        "SMT_CAM_MISSING_LAYER:" + extension
      );

      return null;
    }

    const value = files.get(matches[0]!);

    assert(
      value && value.length > 0,

      "SMT_CAM_EMPTY_LAYER:" + extension
    );

    return value;
  }

  function exact(
    name: string
  ): Buffer {
    const value = files.get(name);

    assert(
      value,

      "SMT_CAM_DRILL_FILE_MISSING:" + name
    );

    return value;
  }

  for (const ext of ["GTL", "GBL"]) {
    const copper = decoded(layer(ext, true));

    assert(
      copper.includes("%FSLAX45Y45*%") &&
        copper.includes("%MOMM*%") &&
        /M02\*\s*$/.test(copper),

      "SMT_CAM_COPPER_HEADER:" + ext
    );
  }

  const pthName =
    "Drill_PTH_Through.DRL";

  const npthName =
    "Drill_NPTH_Through.DRL";

  const viaName =
    "Drill_PTH_Through_Via.DRL";

  for (const name of names) {
    if (/\.DRL$/i.test(name)) {
      assert(
        [pthName, npthName, viaName]
          .includes(name),

        "SMT_CAM_UNCLASSIFIED_DRILL_FILE"
      );
    }
  }

  const pth = parseDrill(
    exact(pthName),

    true
  );

  const npth = files.has(npthName)
    ? parseDrill(exact(npthName), false)

    : [];

  const vias = files.has(viaName)
    ? parseDrill(exact(viaName), true)

    : null;

  const gtp = layer("GTP", false);

  const gbp = layer("GBP", false);

  const outline = parseOutline(
    layer("GKO", true)
  );

  const topMask = parseImageLayer(
    layer("GTS", true)
  );

  const bottomMask = parseImageLayer(
    layer("GBS", true)
  );

  for (const drill of [...pth, ...npth]) {
    const r = drill.diameterMm / 2;

    for (const p of [drill.a, drill.b]) {
      assert(
        p.x - r >= outline.minX &&
          p.x + r <= outline.maxX &&
          p.y - r >= outline.minY &&
          p.y + r <= outline.maxY,

        "SMT_CAM_DRILL_OUTSIDE_OUTLINE"
      );
    }
  }

  return {
    files: names,

    outline,

    topMask,
    bottomMask,

    topPaste:
      gtp ? parseImageLayer(gtp) : null,

    bottomPaste:
      gbp ? parseImageLayer(gbp) : null,

    pth,
    npth,
    vias,

    ...reconcileDrills(pth, npth, vias),
  };
}

export function flashAt(
  layer: CamLayer,

  p: Point
): Flash | null {
  const hits = layer.flashes.filter(
    (f) => near(f, p)
  );

  return hits.length === 1
    ? hits[0]!
    : null;
}

export type RegionMembership =
  | "INSIDE"
  | "OUTSIDE"
  | "UNMEASURED";

export function regionMembership(
  region: RegionBox,

  point: Point
): RegionMembership {
  const eps = 0.00002;

  if (
    point.x < region.minX - eps ||
    point.x > region.maxX + eps ||
    point.y < region.minY - eps ||
    point.y > region.maxY + eps
  ) {
    return "OUTSIDE";
  }

  if (
    region.polygon.length < 4
  ) {
    return "UNMEASURED";
  }

  for (const arc of region.arcDisks) {
    if (
      Math.hypot(
        point.x - arc.x,

        point.y - arc.y
      ) <= arc.radius + eps
    ) {
      return "UNMEASURED";
    }
  }

  let inside = false;

  const polygon = region.polygon;

  for (let i = 1; i < polygon.length; i++) {
    const a = polygon[i - 1]!;

    const b = polygon[i]!;

    const dx = b.x - a.x;

    const dy = b.y - a.y;

    const length2 = dx * dx + dy * dy;

    let t = length2 === 0
      ? 0

      : (
          (point.x - a.x) * dx +

          (point.y - a.y) * dy
        ) / length2;

    t = Math.min(1, Math.max(0, t));

    const distance = Math.hypot(
      point.x - a.x - t * dx,

      point.y - a.y - t * dy
    );

    if (distance <= eps) {
      return "UNMEASURED";
    }

    if (
      (a.y > point.y) !==
        (b.y > point.y)
    ) {
      const crossX =
        a.x +
        (point.y - a.y) * dx / dy;

      if (point.x < crossX) {
        inside = !inside;
      }
    }
  }

  return inside
    ? "INSIDE"
    : "OUTSIDE";
}

export function regionEvidenceAt(
  layer: CamLayer,

  point: Point
): RegionMembership {
  let ambiguous = false;

  for (const region of layer.regions) {
    const result = regionMembership(
      region,

      point
    );

    if (result === "INSIDE") {
      return result;
    }

    if (result === "UNMEASURED") {
      ambiguous = true;
    }
  }

  return ambiguous
    ? "UNMEASURED"
    : "OUTSIDE";
}

export function regionAt(
  layer: CamLayer,

  point: Point
): boolean {
  return (
    regionEvidenceAt(layer, point) ===
      "INSIDE"
  );
}

/**
 * 两个轴对齐圆角矩形的边界间距。
 * 核心矩形间距减去两个圆角半径。
 */
export function maskBridge(
  a: Flash,

  b: Flash
): number {
  const dx = Math.max(
    0,

    Math.abs(a.x - b.x) -

      (a.width / 2 - a.radius) -

      (b.width / 2 - b.radius)
  );

  const dy = Math.max(
    0,

    Math.abs(a.y - b.y) -

      (a.height / 2 - a.radius) -

      (b.height / 2 - b.radius)
  );

  return round(
    Math.hypot(dx, dy) -
      a.radius - b.radius
  );
}

export function slotEdgeDistance(
  slot: Drill,

  box: Box
): number {
  assert(
    slot.slot,

    "SMT_SLOT_REQUIRED"
  );

  return round(
    Math.min(
      Math.min(slot.a.x, slot.b.x) - box.minX,

      box.maxX - Math.max(slot.a.x, slot.b.x),

      Math.min(slot.a.y, slot.b.y) - box.minY,

      box.maxY - Math.max(slot.a.y, slot.b.y)
    ) - slot.diameterMm / 2
  );
}

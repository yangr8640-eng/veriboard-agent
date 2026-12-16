import assert from "node:assert/strict";

import {
  sha256,
} from "../../../project-workspace/src/tree.ts";

import {
  inspectProduct,
} from "../inspection.ts";

import type {
  QualifiedDevice,
} from "../catalog.ts";

import type {
  ObservedPcbPart,
} from "../reader.ts";

import type {
  FootprintPadGeometry,
} from "../../../../packages/device-resolver/src/index.ts";

import {
  parseBom,
  parseCpl,
} from "./csv.ts";

import {
  resolvePartClass,
} from "./part-class.ts";

import {
  drillCenter,
  drillLength,
  flashAt,
  maskBridge,
  readCam,
  regionAt,
  regionEvidenceAt,
  slotEdgeDistance,
} from "./cam.ts";

import {
  MIL_MM,
  POSITION_EPS_MM,

  angleDifference,
  axisError,
  direction,
  near,
  rotate,
  round,
  validRef,
  validSku,

  type BomItem,
  type CamData,
  type CamLayer,
  type CplItem,
  type Finding,
  type Flash,
  type PartClass,
  type Point,
  type ReviewInput,
} from "./types.ts";

type Emit = (
  level: Finding["level"],

  code: string,

  detail: string,

  ref?: string
) => void;

interface ProjectedPad extends Point {
  number: string;

  kind: "SMD" | "PTH" | "UNKNOWN";

  library: FootprintPadGeometry;
}

const CONFIRMED_FOOTPRINTS =
  new Map<string, string>([
    [
      "C404027",

      "SOT-23-5_L3.0-W1.7-P0.95-LS2.8-BR",
    ],

    [
      "C2891839",

      "SOT-223-3_L6.5-W3.4-P2.30-LS7.0-BR",
    ],

    [
      "C2909890",

      "DFN-4_L1.5-W1.5-P0.8-TL-EP",
    ],

    [
      "C72043",

      "LED0603-RD",
    ],

    [
      "C165948",

      "USB-C_SMD-TYPE-C-31-M-12_1",
    ],

    [
      "C7519",

      "SOT-23-6_L2.9-W1.6-P0.95-LS2.8-BL",
    ],

    [
      "C2691448",

      "HDR-TH_4P-P2.54-V-M",
    ],
  ]);

function group<T>(
  values: readonly T[],

  key: (item: T) => string
): Map<string, T[]> {
  const out = new Map<string, T[]>();

  for (const value of values) {
    const id = key(value);

    const row = out.get(id) ?? [];

    row.push(value);

    out.set(id, row);
  }

  return out;
}

function padKind(
  pad: FootprintPadGeometry
): ProjectedPad["kind"] {
  const layers = pad.layerIds ?? [];

  if (
    layers.includes(1) &&
    layers.includes(2) &&
    pad.plated === true &&
    (
      pad.holeType === "SLOT" ||
      pad.holeType === "ROUND"
    )
  ) {
    return "PTH";
  }

  if (
    layers.length === 1 &&
    layers[0] === 1 &&
    pad.holeType == null
  ) {
    return "SMD";
  }

  return "UNKNOWN";
}

function projectedPads(
  device: QualifiedDevice,

  item: CplItem
): ProjectedPad[] {
  return device.footprint.pads.map(
    (pad) => {
      const vector = rotate(
        {
          x: pad.x * MIL_MM,

          y: pad.y * MIL_MM,
        },

        item.rotation
      );

      return {
        number: pad.padNumber,

        x: item.origin.x + vector.x,

        y: item.origin.y + vector.y,

        kind: padKind(pad),

        library: pad,
      };
    }
  );
}

function deviceMatches(
  b: BomItem,

  c: CplItem
): boolean {
  if (!b.mpn) return false;

  return (
    c.device === b.mpn ||

    c.device === b.mpn + "_" + b.lcsc
  );
}

function polarityReview(
  item: CplItem,

  device: QualifiedDevice,

  pads: ProjectedPad[],

  emit: Emit
) {
  const ref = item.ref;

  const measured = {
    x: item.pad.x - item.origin.x,

    y: item.pad.y - item.origin.y,
  };

  const passive =
    device.role === "resistor" ||
    device.role === "inductor";

  const pin1 = pads.filter(
    (p) => p.number === "1"
  );

  if (
    item.layer === "B" ||
    pin1.length !== 1
  ) {
    emit(
      "GAP",

      item.layer === "B"
        ? "BOTTOM_ROTATION_UNCALIBRATED"
        : "PIN1_REFERENCE_AMBIGUOUS",

      "缺少可验证的参考焊盘或底层镜像校准。",

      ref
    );

    return {
      state: "UNMEASURED" as const,

      reference: null,

      expectedDirection: null,

      observedDirection: direction(measured),

      zeroDirection: null,

      errorMm: null,

      cathodeDirection: null,
    };
  }

  const actual = pin1[0]!;

  const expected = {
    x: actual.x - item.origin.x,

    y: actual.y - item.origin.y,
  };

  const zero = {
    x: actual.library.x * MIL_MM,

    y: actual.library.y * MIL_MM,
  };

  const error = axisError(
    item.pad,

    actual
  );

  let passed =
    error <= POSITION_EPS_MM;

  if (!passed) {
    emit(
      "BLOCK",

      "CPL_PIN1_VECTOR_MISMATCH",

      `参考焊盘最大轴残差 ${round(error)} mm。`,

      ref
    );
  }

  const suffix =
    /-(BR|BL|TR|TL)(?:-EP)?$/i
      .exec(item.footprint)?.[1]
      ?.toUpperCase();

  if (
    suffix &&
    suffix !== direction(zero)
  ) {
    passed = false;

    emit(
      "BLOCK",

      "FOOTPRINT_ZERO_REFERENCE_CONFLICT",

      `封装后缀 ${suffix} 与库零度焊盘 ` +
        `${direction(zero)} 不一致。`,

      ref
    );
  }

  const pins = device.symbol.pins;

  const cathodes = pins.filter(
    (p) =>
      /^(?:K|C|CATHODE)$/i
        .test(p.pinName.trim())
  );

  const anodes = pins.filter(
    (p) =>
      /^(?:A|ANODE)$/i
        .test(p.pinName.trim())
  );

  let cathodeDirection: string | null = null;

  if (
    pins.length === 2 &&
    cathodes.length === 1 &&
    anodes.length === 1
  ) {
    const cathode = pads.filter(
      (p) =>
        p.number === cathodes[0]!.pinNumber
    );

    if (cathode.length === 1) {
      cathodeDirection = direction({
        x: cathode[0]!.x - item.mid.x,

        y: cathode[0]!.y - item.mid.y,
      });

      emit(
        "REVIEW",

        "CATHODE_PREVIEW_REQUIRED",

        `阴极为 Pad ${cathode[0]!.number}，` +
          `工程顶视方向 ${cathodeDirection}，` +
          "须复核实际贴装图。",

        ref
      );
    } else {
      emit(
        "GAP",

        "CATHODE_PAD_UNPROVEN",

        "阴极没有唯一物理焊盘绑定。",

        ref
      );
    }
  } else if (
    device.role === "led" ||
    (
      device.role === "esd_diode" &&
      pins.length === 2
    )
  ) {
    emit(
      "GAP",

      "DIODE_POLARITY_UNPROVEN",

      "未取得唯一阳极与阴极符号绑定。",

      ref
    );
  }

  if (
    device.lcsc === "C72043" &&
    (
      cathodes.length !== 1 ||
      cathodes[0]?.pinNumber !== "1" ||
      anodes.length !== 1 ||
      anodes[0]?.pinNumber !== "2" ||
      cathodeDirection === null
    )
  ) {
    passed = false;

    emit(
      "BLOCK",

      "LED_REFERENCE_BINDING_CONFLICT",

      "C72043 应为 1=C、2=A。",

      ref
    );
  }

  if (
    device.lcsc === "C404027" &&
    (
      direction(zero) !== "BR" ||
      suffix !== "BR"
    )
  ) {
    passed = false;

    emit(
      "BLOCK",

      "TLV755_BR_REFERENCE_REQUIRED",

      "TLV75533PDBVR 必须匹配已核验的 BR 参考封装。",

      ref
    );
  }

  return {
    state: passed
      ? "MATCH" as const
      : "MISMATCH" as const,

    reference:
      device.lcsc === "C165948"
        ? "SHELL_PAD_1"
        : passive
          ? "GEOMETRIC_PAD_1"
          : "PAD_1",

    expectedDirection: direction(expected),

    observedDirection: direction(measured),

    zeroDirection: direction(zero),

    errorMm: round(error),

    cathodeDirection,
  };
}

function reviewObservedPads(
  part: ObservedPcbPart,

  pads: ProjectedPad[],

  emit: Emit
): boolean {
  let valid = true;

  const ref = part.ref;

  const unused = new Set(
    part.pads.map((_, i) => i)
  );

  for (const expected of pads) {
    const matches = [...unused].filter(
      (i) => {
        const p = part.pads[i]!;

        return (
          p.padNumber === expected.number &&

          near(
            {
              x: p.x * MIL_MM,

              y: p.y * MIL_MM,
            },

            expected
          )
        );
      }
    );

    if (matches.length !== 1) {
      valid = false;

      emit(
        "BLOCK",

        "PCB_PAD_GEOMETRY_MISMATCH",

        `Pad ${expected.number} 无唯一位置匹配。`,

        ref
      );

      continue;
    }

    const index = matches[0]!;

    unused.delete(index);

    const observed = part.pads[index]!;

    if (expected.kind === "SMD") {
      if (observed.layer !== 1) {
        valid = false;

        emit(
          "BLOCK",

          "PCB_SMD_PAD_LAYER_CONFLICT",

          `Pad ${expected.number} 未位于预期顶层。`,

          ref
        );
      }

      if (observed.hole !== null) {
        if (
          expected.library.shape === "POLYGON" &&
          Array.isArray(observed.hole) &&
          observed.hole[0] === "ROUND"
        ) {
          emit(
            "INFO",

            "SINGLE_LAYER_POLYGON_HOLE_METADATA",

            `Pad ${expected.number} 单层多边形含 hole 元数据，` +
              "未据此重复计为插件孔。",

            ref
          );
        } else {
          valid = false;

          emit(
            "BLOCK",

            "UNEXPECTED_SMD_HOLE",

            `Pad ${expected.number} 出现未解释孔数据。`,

            ref
          );
        }
      }
    } else if (expected.kind === "PTH") {
      const hole = observed.hole;

      const library = expected.library;

      let matched =
        observed.layer === 12 &&
        observed.metallization === true &&
        Array.isArray(hole) &&
        hole[0] === library.holeType;

      if (
        matched &&
        Array.isArray(hole)
      ) {
        if (library.holeType === "ROUND") {
          matched =
            typeof hole[1] === "number" &&

            typeof library.holeDiameter ===
              "number" &&

            Math.abs(
              hole[1] - library.holeDiameter
            ) <= 0.055;
        } else {
          const slot = library.slotSize as {
            width: number;
            length: number;
          } | undefined;

          matched =
            !!slot &&

            typeof hole[1] === "number" &&
            typeof hole[2] === "number" &&

            Math.abs(hole[1] - slot.width) <= 0.055 &&

            Math.abs(hole[2] - slot.length) <= 0.055;
        }
      }

      if (!matched) {
        valid = false;

        emit(
          "BLOCK",

          "PCB_THROUGH_PAD_CONFLICT",

          `Pad ${expected.number} 插件孔属性不一致。`,

          ref
        );
      }
    } else {
      valid = false;

      emit(
        "GAP",

        "PAD_TECHNOLOGY_UNPROVEN",

        "无法确认焊盘制造类型。",

        ref
      );
    }
  }

  if (unused.size > 0) {
    valid = false;

    emit(
      "BLOCK",

      "PCB_EXTRA_PHYSICAL_PADS",

      `存在 ${unused.size} 个未匹配 PCB 焊盘。`,

      ref
    );
  }

  return valid;
}

function flashBounds(
  f: Flash
) {
  return {
    minX: f.x - f.width / 2,

    maxX: f.x + f.width / 2,

    minY: f.y - f.height / 2,

    maxY: f.y + f.height / 2,
  };
}

function sensorReview(
  ref: string,

  device: QualifiedDevice,

  item: CplItem,

  pads: ProjectedPad[],

  cam: CamData | null,

  part: ObservedPcbPart | undefined,

  emit: Emit
) {
  const ep = pads.find(
    (p) => p.number === "5"
  );

  const notMeasured = {
    maskBridgeMm: null,

    maskBridgeMil: null,

    maskExpansionMm: null,

    pasteAreaRatio: null,

    pasteOneToOne: null,
  };

  emit(
    "REVIEW",

    "SHT40_NO_CLEAN_REQUIRED",

    "强制适用的免洗锡膏及助焊剂，" +
      "严禁水洗、溶剂洗板和超声波清洗，" +
      "不得遮挡、污染或喷涂顶部感湿开口。",

    ref
  );

  emit(
    "REVIEW",

    "SHT40_EP_CAM_CONFIRMATION",

    "中央 EP 阻焊桥、钢网覆盖率和回流浮高须由 CAM 确认。",

    ref
  );

  if (part) {
    const ground = part.pads.filter(
      (p) => p.padNumber === "4"
    );

    const exposed = part.pads.filter(
      (p) => p.padNumber === "5"
    );

    if (
      ground.length !== 1 ||
      exposed.length !== 1 ||
      !ground[0]!.net ||
      ground[0]!.net !== exposed[0]!.net
    ) {
      emit(
        "BLOCK",

        "SHT40_EP_VSS_CONFLICT",

        "EP 与 VSS 没有建立相同的非空网络。",

        ref
      );
    } else if (
      !/^(?:GND|0V|VSS)$/i
        .test(ground[0]!.net)
    ) {
      emit(
        "REVIEW",

        "SHT40_GROUND_ALIAS_REVIEW",

        "EP 与 VSS 同网，但仍需确认该网络的接地语义。",

        ref
      );
    }
  }

  if (
    !cam ||
    !ep ||
    item.layer !== "T" ||
    !cam.topPaste ||
    pads.length !== 5 ||
    device.footprint.pads.length !== 5
  ) {
    emit(
      "GAP",

      "SHT40_CAM_UNMEASURED",

      "缺少完整的已校准 EP 阻焊与钢网证据。",

      ref
    );

    return notMeasured;
  }

  const center = flashAt(
    cam.topMask,

    ep
  );

  const paste = flashAt(
    cam.topPaste,

    ep
  );

  const outside = pads
    .filter((p) => p.number !== "5")
    .map((p) => flashAt(cam.topMask, p));

  if (
    !center ||
    !paste ||

    outside.length !== 4 ||
    outside.some((v) => !v) ||

    center.shape !== "ROUND_RECT" ||
    outside.some(
      (v) => v?.shape !== "ROUND_RECT"
    ) ||

    paste.shape !== "R" ||

    typeof ep.library.width !== "number" ||
    typeof ep.library.height !== "number"
  ) {
    emit(
      "GAP",

      "SHT40_APERTURE_UNRESOLVED",

      "无法唯一解析 EP 及四个外围焊盘光圈。",

      ref
    );

    return notMeasured;
  }

  const expectedPoints = pads.map(
    (p) => ({ x: p.x, y: p.y })
  );

  for (const layer of [
    cam.topMask,

    cam.topPaste,
  ]) {
    const extraFlash = layer.flashes.some(
      (f) => {
        const b = flashBounds(f);

        const nearby =
          b.minX < ep.x + 1.05 &&
          b.maxX > ep.x - 1.05 &&
          b.minY < ep.y + 1.05 &&
          b.maxY > ep.y - 1.05;

        return (
          nearby &&

          !expectedPoints.some(
            (p) => near(p, f)
          )
        );
      }
    );

    const region = layer.regions.some(
      (b) =>
        b.minX < ep.x + 1.05 &&
        b.maxX > ep.x - 1.05 &&
        b.minY < ep.y + 1.05 &&
        b.maxY > ep.y - 1.05
    );

    if (extraFlash || region) {
      emit(
        "GAP",

        "SHT40_COMPLEX_LOCAL_APERTURES",

        "EP 邻域存在额外曝光或复杂区域，需人工 CAM 复核。",

        ref
      );

      return notMeasured;
    }
  }

  const rightAngle =
    Math.round(item.rotation / 90) * 90;

  if (
    angleDifference(
      rightAngle,

      item.rotation
    ) > 1e-6
  ) {
    emit(
      "GAP",

      "SHT40_NON_ORTHOGONAL_APERTURE",

      "非正交旋转钢网面积映射尚未校准。",

      ref
    );

    return notMeasured;
  }

  const swapped =
    Math.abs(rightAngle / 90) % 2 === 1;

  const copperWidth =
    (
      swapped
        ? ep.library.height
        : ep.library.width
    ) * MIL_MM;

  const copperHeight =
    (
      swapped
        ? ep.library.width
        : ep.library.height
    ) * MIL_MM;

  assert(
    copperWidth > 0 &&
      copperHeight > 0,

    "SMT_SENSOR_COPPER_DIMENSIONS"
  );

  const bridge = Math.min(
    ...outside.map(
      (f) => maskBridge(
        center,

        f!
      )
    )
  );

  if (bridge <= 0) {
    emit(
      "BLOCK",

      "SHT40_MASK_OPENINGS_MERGED",

      "当前 Gerber 未保留独立 EP 阻焊桥，须工程确认。",

      ref
    );
  }

  const ratio =
    paste.width * paste.height /
    (copperWidth * copperHeight);

  const oneToOne =
    Math.abs(paste.width - copperWidth) <= 0.0001 &&
    Math.abs(paste.height - copperHeight) <= 0.0001;

  if (oneToOne || ratio >= 0.999) {
    emit(
      "REVIEW",

      "SHT40_FULL_PASTE_FLOAT_RISK",

      "EP 钢网接近全覆盖，须复核锡膏量与回流浮高风险。",

      ref
    );
  }

  if (
    center.width + 0.0001 < copperWidth ||
    center.height + 0.0001 < copperHeight
  ) {
    emit(
      "REVIEW",

      "SHT40_MASK_DEFINED_EP",

      "EP 阻焊窗口小于库铜盘，须复核阻焊定义工艺。",

      ref
    );
  }

  return {
    maskBridgeMm: round(bridge),

    maskBridgeMil: round(bridge / MIL_MM),

    maskExpansionMm: {
      x: round(
        (center.width - copperWidth) / 2
      ),

      y: round(
        (center.height - copperHeight) / 2
      ),
    },

    pasteAreaRatio:
      round(ratio),

    pasteOneToOne:
      oneToOne,

    maskOpeningMm: {
      width: center.width,

      height: center.height,
    },

    pasteOpeningMm: {
      width: paste.width,

      height: paste.height,
    },

    copperBasis:
      "VERIFIED_LIBRARY_FOOTPRINT",

    openingBasis:
      "GERBER_FLASH_GEOMETRY",
  };
}

function usbReview(
  item: CplItem,

  device: QualifiedDevice,

  pads: ProjectedPad[],

  cam: CamData | null,

  emit: Emit
) {
  const ref = item.ref;

  const smd = pads.filter(
    (p) => p.kind === "SMD"
  );

  const shell = pads.filter(
    (p) => p.kind === "PTH"
  );

  if (
    smd.length !== 12 ||
    shell.length !== 4 ||
    shell.some(
      (p) => p.library.holeType !== "SLOT"
    )
  ) {
    emit(
      "BLOCK",

      "USB_C165948_PAD_INVENTORY",

      "C165948 应包含 12 个表贴焊盘及 4 个金属化槽脚。",

      ref
    );
  }

  if (!item.smd) {
    emit(
      "REVIEW",

      "MIXED_CONNECTOR_SMD_NO",

      "CPL 标记 SMD=No，存在下单系统默认漏贴风险。",

      ref
    );
  }

  emit(
    "REVIEW",

    "USB_SHELL_POST_SOLDER_REQUIRED",

    "确认全部信号焊盘回流焊与四个外壳槽脚后焊。",

    ref
  );

  emit(
    "REVIEW",

    "USB_EDGE_MECHANICAL_CONFIRMATION",

    "复核母座开口方向、实体前唇、定位柱及插头护套净空。",

    ref
  );

  const facing = item.layer === "T"
    ? direction(
        rotate(
          { x: 0, y: -1 },

          item.rotation
        )
      )
    : null;

  const result = {
    smdPads: smd.length,

    shellPads: shell.length,

    facing,

    matchedShellSlots:
      null as number | null,

    matchedLocatorHoles:
      null as number | null,

    nearestSlotEdgeMm:
      null as number | null,

    shellPasteRegionCandidates:
      null as number | null,

    libraryEnvelopeEdgeMm:
      null as number | null,

    mechanicalClearanceCertified:
      false,
  };

  if (
    !cam ||
    item.layer !== "T"
  ) {
    emit(
      "GAP",

      "USB_DRILL_GEOMETRY_UNMEASURED",

      "未取得已校准的 USB 槽孔与定位孔制造证据。",

      ref
    );

    return result;
  }

  const used = new Set<number>();

  const distances: number[] = [];

  for (const pad of shell) {
    const slot = pad.library.slotSize as {
      width: number;

      length: number;
    } | undefined;

    const matches = cam.pth
      .map((drill, index) => ({
        drill,

        index,
      }))
      .filter(({ drill, index }) =>
        !used.has(index) &&

        drill.slot &&
        slot &&

        near(drillCenter(drill), pad) &&

        Math.abs(
          drill.diameterMm -
            slot.width * MIL_MM
        ) <= POSITION_EPS_MM &&

        Math.abs(
          drillLength(drill) -
            slot.length * MIL_MM
        ) <= POSITION_EPS_MM
      );

    if (matches.length !== 1) {
      emit(
        "BLOCK",

        "USB_SHELL_DRILL_MISMATCH",

        `外壳 Pad ${pad.number} 的槽孔位置或尺寸不匹配。`,

        ref
      );

      continue;
    }

    const match = matches[0]!;

    const vector = rotate(
      { x: 0, y: 1 },

      item.rotation
    );

    const dx = match.drill.b.x - match.drill.a.x;
    const dy = match.drill.b.y - match.drill.a.y;

    if (
      Math.abs(
        dx * vector.y - dy * vector.x
      ) > POSITION_EPS_MM
    ) {
      emit(
        "BLOCK",

        "USB_SLOT_AXIS_CONFLICT",

        "外壳长槽方向与库封装不一致。",

        ref
      );

      continue;
    }

    used.add(match.index);

    distances.push(
      slotEdgeDistance(
        match.drill,

        cam.outline
      )
    );
  }

  result.matchedShellSlots = used.size;

  if (distances.length === 4) {
    result.nearestSlotEdgeMm =
      Math.min(...distances);
  }

  // E2 原生 NPTH 钻孔反变换得到的器件局部坐标，
  // 未将这两个机械孔伪装成系统库电气焊盘。
  const locatorPattern: Point[] = [
    { x: -2.89992, y: 1.20561 },

    { x: 2.89992, y: 1.20561 },
  ];

  let locators = 0;

  for (const p of locatorPattern) {
    const v = rotate(
      p,

      item.rotation
    );

    const desired = {
      x: item.origin.x + v.x,

      y: item.origin.y + v.y,
    };

    const hits = cam.npth.filter(
      (d) =>
        !d.slot &&
        Math.abs(d.diameterMm - 0.6) <= 0.0001 &&
        near(drillCenter(d), desired)
    );

    if (hits.length === 1) {
      locators++;
    }
  }

  result.matchedLocatorHoles = locators;

  if (locators !== 2) {
    emit(
      "BLOCK",

      "USB_LOCATOR_PATTERN_MISMATCH",

      "未匹配已核验的两个 0.6 mm 非金属化定位孔。",

      ref
    );
  }

  if (cam.topPaste) {
    result.shellPasteRegionCandidates =
      shell.filter(
        (pad) => regionAt(cam.topPaste!, pad)
      ).length;

    if (result.shellPasteRegionCandidates > 0) {
      emit(
        "REVIEW",

        "USB_SHELL_PASTE_REGION_REVIEW",

        "外壳槽脚附近存在钢网区域，" +
          "请确认实际印刷与后焊安排。",

        ref
      );
    }
  }

  const box = device.footprint.bodyBBox;

  if (box) {
    const corners = [
      { x: box.minX, y: box.minY },

      { x: box.minX, y: box.maxY },

      { x: box.maxX, y: box.minY },

      { x: box.maxX, y: box.maxY },
    ].map(
      (p) => rotate(
        {
          x: p.x * MIL_MM,

          y: p.y * MIL_MM,
        },

        item.rotation
      )
    );

    result.libraryEnvelopeEdgeMm = round(
      Math.min(
        ...corners.map(
          (p) => Math.min(
            item.origin.x + p.x -
              cam.outline.minX,

            cam.outline.maxX -
              item.origin.x - p.x,

            item.origin.y + p.y -
              cam.outline.minY,

            cam.outline.maxY -
              item.origin.y - p.y
          )
        )
      )
    );

    if (result.libraryEnvelopeEdgeMm < 0) {
      emit(
        "REVIEW",

        "USB_LIBRARY_ENVELOPE_OVERHANG",

        "库外形包围盒越过板框，需依据机械图确认。",

        ref
      );
    }
  }

  return result;
}

function requireOpeningCenter(
  layer: CamLayer,

  pad: ProjectedPad,

  ref: string,

  code: string,

  emit: Emit
): void {
  const flash = flashAt(layer, pad);

  if (flash) return;

  const state = regionEvidenceAt(
    layer,

    pad
  );

  if (state === "INSIDE") return;

  if (state === "UNMEASURED") {
    emit(
      "GAP",

      "CAM_REGION_CENTER_UNMEASURED",

      `Pad ${pad.number} 位于圆弧或区域边界附近，` +
        "未取得可靠开窗中心包含性证明。",

      ref
    );

    return;
  }

  emit(
    "BLOCK",

    code,

    `Pad ${pad.number} 中心未匹配有效开窗。`,

    ref
  );
}

function checkCamPads(
  item: CplItem,

  pads: ProjectedPad[],

  cam: CamData,

  dnp: boolean,

  emit: Emit
): void {
  if (item.layer !== "T") return;

  for (const pad of pads) {
    if (pad.kind === "UNKNOWN") continue;

    requireOpeningCenter(
      cam.topMask,

      pad,

      item.ref,

      "CAM_TOP_MASK_PAD_MISSING",

      emit
    );

    if (pad.kind === "PTH") {
      requireOpeningCenter(
        cam.bottomMask,

        pad,

        item.ref,

        "CAM_BOTTOM_MASK_THROUGH_PAD_MISSING",

        emit
      );

      if (pad.library.holeType === "ROUND") {
        const diameter = pad.library.holeDiameter;

        const holes = cam.pth.filter(
          (d) =>
            !d.slot &&
            near(drillCenter(d), pad) &&

            typeof diameter === "number" &&

            Math.abs(
              d.diameterMm -
                diameter * MIL_MM
            ) <= POSITION_EPS_MM
        );

        if (holes.length !== 1) {
          emit(
            "BLOCK",

            "CAM_ROUND_PTH_MISMATCH",

            `Pad ${pad.number} 插件圆孔未唯一匹配。`,

            item.ref
          );
        }
      }

      continue;
    }

    if (
      cam.pth.some(
        (d) => near(drillCenter(d), pad)
      ) ||

      cam.npth.some(
        (d) => near(drillCenter(d), pad)
      )
    ) {
      emit(
        "REVIEW",

        "CAM_DRILL_AT_SMD_CENTER",

        `Pad ${pad.number} 中心存在钻孔，` +
          "须复核盘中孔及塞孔工艺。",

        item.ref
      );
    }

    if (!dnp && cam.topPaste) {
      requireOpeningCenter(
        cam.topPaste,

        pad,

        item.ref,

        "CAM_PASTE_PAD_MISSING",

        emit
      );
    }
  }
}

function productionNotes(
  rows: readonly {
    ref: string;

    lcsc: string | null;

    dnp: boolean;

    polarity: ReturnType<
      typeof polarityReview
    > | null;
  }[],

  blocked: boolean
): string {
  const lines = [
    blocked
      ? "【当前存在阻断项，禁止直接作为放行生产指令】"
      : "【生产工程确认草稿，须经工程师复核】",

    "请严格按 BOM 指定立创编号匹配物料，禁止未经确认自动替代。",

    "请提供生产稿、元件匹配清单及首件贴装方向预览。",

    "工程导出旋转角与贴装模型零度参考系须逐项核对。",
  ];

  for (const row of rows) {
    if (row.dnp) {
      lines.push(
        `${row.ref} 本次明确不贴不焊，保留设计焊盘和开窗。`
      );

      continue;
    }

    if (row.lcsc === "C165948") {
      lines.push(
        `${row.ref} / C165948 为混装 Type-C 母座，` +
          "确认 12 个表贴信号焊盘及 4 个金属化槽脚焊接，" +
          "复核定位孔、插口方向和板边净空。"
      );
    }

    if (row.lcsc === "C2909890") {
      lines.push(
        `${row.ref} / C2909890 须使用适用的免洗锡膏和助焊剂。` +
          "严禁水洗、溶剂洗板及超声波清洗。" +
          "禁止污染、喷涂或遮挡顶部感湿开口。" +
          "复核中央 EP 接地、阻焊桥、钢网开窗及浮高风险。"
      );
    }

    if (row.lcsc === "C2891839") {
      lines.push(
        `${row.ref} 按 C2891839 永裕泰 AMS1117-3.3 贴装，` +
          "不得自动替换为其他厂商同名器件。"
      );
    }

    if (row.lcsc === "C404027") {
      const direction =
        row.polarity?.state === "MATCH"

          ? `工程顶视 Pin 1 方向为 ` +
            `${row.polarity.expectedDirection}。`

          : "Pin 1 当前方向尚未获得一致性证明。";

      lines.push(
        `${row.ref} 按 C404027 TI TLV75533PDBVR 贴装，` +

        "核对 BR 封装零度参考，4 脚为 NC。" +

        direction +

        "禁止套用历史 BL 封装贴装方向。"
      );
    }

    if (
      row.polarity?.state === "MATCH" &&
      row.polarity.cathodeDirection
    ) {
      lines.push(
        `${row.ref} 阴极工程顶视方向为 ` +
          `${row.polarity.cathodeDirection}，请复核贴装图。`
      );
    }
  }

  return lines.join("\n");
}

export interface ViaObservation {
  x: number;
  y: number;
  holeDiameter: number;
}

export function reconcilePhysicalVias(
  observed: readonly ViaObservation[],

  drills: NonNullable<CamData["vias"]>
) {
  const cell = POSITION_EPS_MM;

  function key(
    x: number,
    y: number
  ): string {
    return `${x},${y}`;
  }

  const buckets = new Map<string, number[]>();

  const centers = drills.map((drill, index) => {
    const center = drillCenter(drill);

    const k = key(
      Math.floor(center.x / cell),

      Math.floor(center.y / cell)
    );

    const group = buckets.get(k) ?? [];

    group.push(index);

    buckets.set(k, group);

    return center;
  });

  const reverse = new Uint32Array(
    drills.length
  );

  const candidates = observed.map((via) => {
    assert(
      Number.isFinite(via.x) &&
        Number.isFinite(via.y) &&
        Number.isFinite(via.holeDiameter) &&
        via.holeDiameter > 0,

      "SMT_INVALID_NATIVE_VIA"
    );

    const p = {
      x: via.x * MIL_MM,

      y: via.y * MIL_MM,
    };

    const ix = Math.floor(p.x / cell);
    const iy = Math.floor(p.y / cell);

    const matches: number[] = [];

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const ids = buckets.get(
          key(ix + dx, iy + dy)
        );

        if (!ids) continue;

        for (const index of ids) {
          const drill = drills[index]!;

          if (
            !drill.slot &&

            near(centers[index]!, p) &&

            Math.abs(
              drill.diameterMm -
                via.holeDiameter * MIL_MM
            ) <= POSITION_EPS_MM
          ) {
            reverse[index]++;

            matches.push(index);
          }
        }
      }
    }

    return matches;
  });

  let matched = 0;
  let missingFromCam = 0;
  let ambiguousObserved = 0;

  for (const ids of candidates) {
    if (ids.length === 0) {
      missingFromCam++;

      continue;
    }

    if (
      ids.length === 1 &&
      reverse[ids[0]!] === 1
    ) {
      matched++;

      continue;
    }

    ambiguousObserved++;
  }

  let extraInCam = 0;

  for (const n of reverse) {
    if (n === 0) extraInCam++;
  }

  const ambiguousCam =
    drills.length - matched - extraInCam;

  return {
    observedCount: observed.length,

    camCount: drills.length,

    matched,

    missingFromCam,

    extraInCam,

    ambiguousObserved,

    ambiguousCam,

    verified:
      matched === observed.length &&
      matched === drills.length,
  };
}

export function reviewSmt(
  input: ReviewInput
) {
  const {
    artifacts,
    catalog,
    raw,
  } = input;

  const findings: Finding[] = [];

  const emit: Emit = (
    level,

    code,

    detail,

    ref
  ) => {
    assert(
      findings.length < 100_000,

      "SMT_FINDING_RESOURCE_LIMIT"
    );

    findings.push({
      level,
      code,
      detail,

      ref: ref ?? null,
    });
  };

  const bom = parseBom(artifacts.bom);

  const cpl = parseCpl(artifacts.cpl);

  const dnpList = input.policy?.dnpRefs ?? [];

  assert(
    Array.isArray(dnpList) &&

    dnpList.every(
      (ref) =>
        typeof ref === "string" &&
        validRef(ref)
    ) &&

    new Set(dnpList).size === dnpList.length,

    "SMT_DNP_POLICY_INVALID"
  );

  const dnp = new Set(dnpList);

  const bomPairs = bom.flatMap(
    (item) => item.refs.map(
      (ref) => ({ ref, item })
    )
  );

  const byBom = group(
    bomPairs,

    (r) => r.ref
  );

  const byCpl = group(
    cpl,

    (r) => r.ref
  );

  for (const item of bom) {
    if (item.quantity !== item.refs.length) {
      emit(
        "BLOCK",

        "BOM_QUANTITY_MISMATCH",

        `BOM 第 ${item.line} 行数量与位号展开数不同。`
      );
    }

    if (
      !validSku(item.lcsc) ||
      item.supplier.toUpperCase() !== "LCSC"
    ) {
      emit(
        "BLOCK",

        "BOM_LCSC_IDENTITY_INVALID",

        `BOM 第 ${item.line} 行未取得有效立创供应身份。`
      );
    }

    if (!item.mpn || !item.footprint) {
      emit(
        "BLOCK",

        "BOM_MANUFACTURING_IDENTITY_MISSING",

        `BOM 第 ${item.line} 行缺少 MPN 或封装。`
      );
    }
  }

  for (const ref of dnp) {
    assert(
      byBom.has(ref),

      "SMT_DNP_REFERENCE_NOT_FOUND"
    );
  }

  let cam: CamData | null = null;

  if (artifacts.gerber !== undefined) {
    try {
      cam = readCam(artifacts.gerber);
    } catch (error) {
      const code = error instanceof Error
        ? /^SMT_[A-Z0-9_]+/.exec(error.message)?.[0]
        : null;

      emit(
        "BLOCK",

        code ?? "SMT_CAM_INPUT_INVALID",

        "制造压缩包损坏、缺层、数据冲突或使用未支持的格式。"
      );
    }
  } else {
    emit(
      "GAP",

      "CAM_NOT_PROVIDED",

      "未提供 Gerber，未核验钻孔、阻焊及钢网。"
    );
  }

  if (cam) {
    if (cam.vias === null) {
      emit(
        "GAP",

        "VIA_FILE_NOT_PROVIDED",

        "缺少 Via 专用钻孔文件，不能独立确认过孔子集。"
      );
    }

    for (const side of ["T", "B"] as const) {
      const required = cpl.some(
        (c) =>
          c.layer === side &&
          !dnp.has(c.ref) &&

          (
            c.smd ||

            byBom.get(c.ref)?.some(
              (b) =>
                catalog.product.devices
                  .get(b.item.lcsc)
                  ?.footprint.pads
                  .some(
                    (p) => padKind(p) === "SMD"
                  )
            )
          )
      );

      const paste =
        side === "T"
          ? cam.topPaste
          : cam.bottomPaste;

      if (
        required &&

        (
          !paste ||

          (
            paste.flashes.length === 0 &&
            paste.regions.length === 0
          )
        )
      ) {
        emit(
          "BLOCK",

          "CAM_REQUIRED_PASTE_LAYER_MISSING",

          `${side} 面存在贴装需求，但缺少有效钢网层。`
        );
      }
    }
  }

  const inspection = raw
    ? inspectProduct(raw, catalog.product)
    : null;

  const board =
    raw &&
    raw.allDocumentsMatched &&
    raw.pages.length === 1 &&
    raw.pcbs.length === 1 &&
    raw.documentErrors.length === 0
      ? raw.pcbs[0]!
      : null;

  if (!raw) {
    emit(
      "GAP",

      "PCB_READBACK_NOT_PROVIDED",

      "当前焊盘统计依据 BOM、CPL 和库快照投影，" +
        "尚未完成原生 PCB 三方物理对账。"
    );
  } else if (
    !board ||
    !inspection?.paired ||
    !inspection.componentSetsMatched
  ) {
    emit(
      "BLOCK",

      "PCB_DOCUMENT_OR_COMPONENT_SET_CONFLICT",

      "原生回读文档或原理图与 PCB 器件集合不一致。"
    );
  }

  const byPcb = group(
    board?.components ?? [],

    (p) => p.ref
  );

  const bindings = group(
    inspection?.bindings ?? [],

    (p) => p.ref
  );

  const refs = [...new Set([
    ...byBom.keys(),

    ...byCpl.keys(),

    ...byPcb.keys(),
  ])].sort();

  assert(
    refs.length > 0 &&
      refs.length <= 50_000,

    "SMT_REFERENCE_LIMIT"
  );

  const folded = new Set<string>();

  const skuDefinitions = new Map<
    string,

    string
  >();

  const allSkus = new Map<string, PartClass>();

  const assemblySkus = new Map<
    string,

    PartClass
  >();

  const rows: Array<{
    ref: string;

    lcsc: string | null;

    mpn: string | null;

    footprint: string | null;

    dnp: boolean;

    layer: "T" | "B" | null;

    rotation: number | null;

    smdFlag: boolean | null;

    partClass: PartClass | null;

    smdPads: number | null;

    throughPads: number | null;

    physicalBindingVerified: boolean;

    polarity:
      | ReturnType<typeof polarityReview>
      | null;

    sensor:
      | ReturnType<typeof sensorReview>
      | null;

    connector:
      | ReturnType<typeof usbReview>
      | null;
  }> = [];

  let expectedSmd = 0;

  let expectedPth = 0;

  let selectedSmd = 0;

  let selectedPth = 0;

  let countComplete = true;

  let allPhysical = Boolean(
    board &&
    inspection?.geometryVerified &&
    inspection.connectivityVerified
  );

  for (const ref of refs) {
    const bRows = byBom.get(ref) ?? [];

    const cRows = byCpl.get(ref) ?? [];

    const pRows = byPcb.get(ref) ?? [];

    const ignored = dnp.has(ref);

    const foldedRef = ref.toUpperCase();

    if (
      !validRef(ref) ||
      folded.has(foldedRef)
    ) {
      emit(
        "BLOCK",

        "REFERENCE_CASE_OR_SYNTAX_CONFLICT",

        "位号非法或存在大小写碰撞。",

        validRef(ref) ? ref : undefined
      );
    }

    folded.add(foldedRef);

    if (bRows.length !== 1) {
      emit(
        "BLOCK",

        bRows.length
          ? "BOM_DUPLICATE_REFERENCE"
          : "BOM_REFERENCE_MISSING",

        "BOM 位号必须唯一存在。",

        ref
      );
    }

    if (cRows.length !== 1) {
      emit(
        ignored && !cRows.length
          ? "INFO"
          : "BLOCK",

        cRows.length
          ? "CPL_DUPLICATE_REFERENCE"
          : "CPL_REFERENCE_MISSING",

        ignored
          ? "核对不贴策略与 CPL 位号。"
          : "CPL 位号必须唯一存在。",

        ref
      );
    }

    if (
      board &&
      pRows.length !== 1
    ) {
      emit(
        "BLOCK",

        pRows.length
          ? "PCB_DUPLICATE_REFERENCE"
          : "PCB_REFERENCE_MISSING",

        "PCB 位号必须唯一存在。",

        ref
      );
    }

    const b = bRows.length === 1
      ? bRows[0]!.item
      : undefined;

    const c = cRows.length === 1
      ? cRows[0]
      : undefined;

    const p = pRows.length === 1
      ? pRows[0]
      : undefined;

    const row: (typeof rows)[number] = {
      ref,

      lcsc: b?.lcsc ?? null,

      mpn: b?.mpn ?? null,

      footprint: b?.footprint ?? null,

      dnp: ignored,

      layer: c?.layer ?? null,

      rotation: c?.rotation ?? null,

      smdFlag: c?.smd ?? null,

      partClass: null,

      smdPads: null,

      throughPads: null,

      physicalBindingVerified: false,

      polarity: null,

      sensor: null,

      connector: null,
    };

    rows.push(row);

    if (!b) {
      countComplete = false;
      allPhysical = false;

      continue;
    }

    const tier = resolvePartClass(
      catalog,

      b.lcsc,

      b.mpn
    );

    row.partClass = tier;

    if (tier.tier === "UNKNOWN") {
      emit(
        "GAP",

        "ASSEMBLY_TIER_UNKNOWN",

        "未取得该 SKU 与 MPN 对应的实测贴装库别。",

        ref
      );
    }

    if (validSku(b.lcsc)) {
      const identity = JSON.stringify([
        b.mpn,

        b.footprint,
      ]);

      const prior = skuDefinitions.get(b.lcsc);

      if (
        prior !== undefined &&
        prior !== identity
      ) {
        emit(
          "BLOCK",

          "SKU_MULTIPLE_IDENTITIES",

          "同一立创料号对应不同的 MPN 或封装。",

          ref
        );
      }

      skuDefinitions.set(
        b.lcsc,

        identity
      );

      allSkus.set(b.lcsc, tier);

      if (!ignored) {
        assemblySkus.set(b.lcsc, tier);
      }
    }

    if (ignored) {
      emit(
        "INFO",

        "EXPLICIT_DNP",

        "已按工程师明确策略排除工厂装配。",

        ref
      );
    }

    if (!c) {
      countComplete = false;

      allPhysical = false;

      if (
        ignored &&
        cRows.length === 0
      ) {
        emit(
          "GAP",

          "DNP_CPL_GEOMETRY_UNMEASURED",

          "明确不贴件未出现在 CPL，" +
            "整板焊盘与方向统计不完整。",

          ref
        );
      }

      continue;
    }

    if (b.footprint !== c.footprint) {
      emit(
        "BLOCK",

        "BOM_CPL_FOOTPRINT_CONFLICT",

        "BOM 和 CPL 封装名称不一致。",

        ref
      );
    }

    if (!deviceMatches(b, c)) {
      emit(
        "BLOCK",

        "BOM_CPL_DEVICE_CONFLICT",

        "CPL Device 与 BOM MPN 或料号后缀不一致。",

        ref
      );
    }

    const model =
      catalog.product.devices.get(b.lcsc);

    if (!model) {
      emit(
        "GAP",

        "SYSTEM_FOOTPRINT_NOT_VERIFIED",

        "缺少合格的系统库封装几何。",

        ref
      );

      countComplete = false;
      allPhysical = false;

      continue;
    }

    if (model.mpn !== b.mpn) {
      emit(
        "BLOCK",

        "CATALOG_MPN_CONFLICT",

        "BOM MPN 与系统库快照不一致。",

        ref
      );

      countComplete = false;
      allPhysical = false;

      continue;
    }

    const knownFootprint =
      CONFIRMED_FOOTPRINTS.get(b.lcsc);

    if (
      knownFootprint &&
      b.footprint !== knownFootprint
    ) {
      emit(
        "BLOCK",

        "VERIFIED_FOOTPRINT_NAME_CONFLICT",

        "封装名称与已核验的工程导出封装不一致。",

        ref
      );
    }

    if (!near(c.mid, c.origin)) {
      emit(
        "GAP",

        "CPL_ORIGIN_OFFSET_UNCALIBRATED",

        "封装原点与中心不重合，保留独立参考原点核查。",

        ref
      );
    }

    const libraryPads = model.footprint.pads;

    if (c.pins !== libraryPads.length) {
      emit(
        "BLOCK",

        "CPL_PIN_COUNT_CONFLICT",

        `CPL=${c.pins}，库物理焊盘=${libraryPads.length}。`,

        ref
      );
    }

    const pads = projectedPads(
      model,

      c
    );

    const smdCount = pads.filter(
      (q) => q.kind === "SMD"
    ).length;

    const throughCount = pads.filter(
      (q) => q.kind === "PTH"
    ).length;

    if (
      smdCount + throughCount !== pads.length
    ) {
      countComplete = false;

      emit(
        "GAP",

        "PAD_TECHNOLOGY_UNPROVEN",

        "存在未完成制造类型归类的物理焊盘。",

        ref
      );
    } else {
      row.smdPads = smdCount;

      row.throughPads = throughCount;

      expectedSmd += smdCount;

      expectedPth += throughCount;

      if (!ignored) {
        selectedSmd += smdCount;

        selectedPth += throughCount;
      }
    }

    if (
      smdCount > 0 &&
      throughCount === 0 &&
      !c.smd
    ) {
      emit(
        "BLOCK",

        "PURE_SMD_MARKED_NO",

        "纯表贴器件的 CPL 标记为 SMD=No。",

        ref
      );
    }

    if (
      throughCount > 0 &&
      smdCount === 0 &&
      c.smd
    ) {
      emit(
        "BLOCK",

        "PURE_PTH_MARKED_YES",

        "纯插件器件被标记为 SMD=Yes。",

        ref
      );
    }

    if (
      !ignored &&
      smdCount === 0 &&
      throughCount > 0
    ) {
      emit(
        "REVIEW",

        "THROUGH_HOLE_ASSEMBLY_CONFIRMATION",

        "插件器件须明确后焊或自焊安排。",

        ref
      );
    }

    if (
      model.lcsc !== "C165948" &&
      smdCount > 0 &&
      throughCount > 0
    ) {
      emit(
        "REVIEW",

        "MIXED_ASSEMBLY_CONFIRMATION",

        "混装器件须确认 SMT 与插件焊接工序。",

        ref
      );
    }

    row.polarity = polarityReview(
      c,

      model,

      pads,

      emit
    );

    if (p) {
      let verified = true;

      if (
        p.lcsc !== b.lcsc ||
        p.mpn !== b.mpn ||
        p.footprint.name !== b.footprint
      ) {
        verified = false;

        emit(
          "BLOCK",

          "PCB_BOM_IDENTITY_CONFLICT",

          "PCB 回读料号、MPN 或封装与 BOM 不一致。",

          ref
        );
      }

      if (
        p.layer !== (
          c.layer === "T" ? 1 : 2
        )
      ) {
        verified = false;

        emit(
          "BLOCK",

          "PCB_CPL_LAYER_CONFLICT",

          "PCB 所在层与 CPL 不一致。",

          ref
        );
      }

      if (p.pads.length !== c.pins) {
        verified = false;

        emit(
          "BLOCK",

          "PCB_CPL_PAD_COUNT_CONFLICT",

          "PCB 焊盘数量与 CPL Pins 不一致。",

          ref
        );
      }

      const binding = bindings.get(ref);

      if (
        binding?.length !== 1 ||
        !binding[0]!.identityPassed ||
        !binding[0]!.pinMapPassed ||
        !binding[0]!.footprintPassed ||
        !binding[0]!.connectivityPassed
      ) {
        verified = false;

        emit(
          c.layer === "B"
            ? "GAP"
            : "BLOCK",

          "PCB_SYSTEM_BINDING_UNPROVEN",

          "原理图、PCB、导出网表与系统库未完成严格绑定。",

          ref
        );
      }

      if (c.layer === "T") {
        if (
          !near(
            {
              x: p.x * MIL_MM,

              y: p.y * MIL_MM,
            },

            c.origin
          ) ||

          angleDifference(
            p.rotation,

            c.rotation
          ) > 0.001
        ) {
          verified = false;

          emit(
            "BLOCK",

            "PCB_CPL_POSE_CONFLICT",

            "PCB 实际中心或旋转与 CPL 不一致。",

            ref
          );
        }

        if (
          !reviewObservedPads(
            p,

            pads,

            emit
          )
        ) {
          verified = false;
        }
      } else {
        verified = false;
      }

      if (
        model.lcsc === "C404027" &&

        p.lcsc === model.lcsc &&

        p.mpn === model.mpn &&

        p.footprint.name === b.footprint &&

        b.footprint ===
          CONFIRMED_FOOTPRINTS.get("C404027") &&

        binding?.length === 1 &&

        binding[0]!.identityPassed &&

        binding[0]!.footprintPassed &&

        binding[0]!.pinMapPassed
      ) {
        const nc = p.pads.filter(
          (q) => q.padNumber === "4"
        );

        if (
          nc.length !== 1 ||
          nc[0]!.net !== "" ||
          nc[0]!.connectedCount !== 0
        ) {
          verified = false;

          emit(
            "BLOCK",

            "TLV755_NC_NOT_ISOLATED",

            "4 脚必须为空网且原生连接图元数量为零。",

            ref
          );
        }
      }

      row.physicalBindingVerified = verified;

      if (!verified) {
        allPhysical = false;
      }
    } else {
      allPhysical = false;
    }

    if (cam) {
      checkCamPads(
        c,

        pads,

        cam,

        ignored,

        emit
      );
    }

    if (model.lcsc === "C165948") {
      row.connector = usbReview(
        c,

        model,

        pads,

        cam,

        emit
      );
    }

    if (
      model.lcsc === "C2909890" &&
      !ignored
    ) {
      row.sensor = sensorReview(
        ref,

        model,

        c,

        pads,

        cam,

        p,

        emit
      );
    }

    if (
      model.lcsc === "C2891839" &&
      !ignored
    ) {
      emit(
        "REVIEW",

        "AMS1117_OUTPUT_STABILITY_REVIEW",

        "不得自动替换同名料号，" +
          "低 ESR MLCC 输出稳定性仍需独立验证。",

        ref
      );
    }

    if (
      model.lcsc === "C82942" &&
      !ignored
    ) {
      emit(
        "REVIEW",

        "C82942_THERMAL_AND_REFERENCE_REVIEW",

        "须重新核定功耗包络、压差及 BL 参考方向，" +
          "不能沿用 TLV755 的 BR 贴装方向。",

        ref
      );
    }
  }

  if (board && cam) {
    if (cam.vias !== null) {
      const check = reconcilePhysicalVias(
        board.vias,

        cam.vias
      );

      if (check.missingFromCam > 0) {
        emit(
          "BLOCK",

          "PCB_CAM_VIA_MISMATCH",

          `${check.missingFromCam} 个 PCB 过孔` +
            "未找到同坐标、同孔径的 CAM 过孔。"
        );
      }

      if (check.extraInCam > 0) {
        emit(
          "BLOCK",

          "CAM_EXTRA_VIAS",

          `${check.extraInCam} 个 CAM 过孔` +
            "未找到对应的 PCB 过孔。"
        );
      }

      if (
        check.ambiguousObserved > 0 ||
        check.ambiguousCam > 0
      ) {
        emit(
          "BLOCK",

          "PCB_CAM_VIA_BINDING_AMBIGUOUS",

          `PCB 侧 ${check.ambiguousObserved} 个、` +
            `CAM 侧 ${check.ambiguousCam} 个过孔` +
            "存在非唯一匹配。"
        );
      }

      if (!check.verified) {
        allPhysical = false;
      }
    }

    if (
      board.outlineVerifiedRectangle &&
      board.outlineBounds
    ) {
      for (const key of [
        "minX", "minY", "maxX", "maxY",
      ] as const) {
        if (
          Math.abs(
            board.outlineBounds[key] *
              MIL_MM -

            cam.outline[key]
          ) > POSITION_EPS_MM
        ) {
          emit(
            "BLOCK",

            "PCB_CAM_OUTLINE_CONFLICT",

            "PCB 与 CAM 矩形板框坐标不一致。"
          );

          break;
        }
      }
    } else {
      emit(
        "GAP",

        "PCB_OUTLINE_UNMEASURED",

        "原生板框未取得已核验的矩形几何。"
      );
    }
  }

  function skuSummary(
    map: ReadonlyMap<string, PartClass>
  ) {
    const values = [...map.values()];

    return {
      total: map.size,

      basic: values.filter(
        (p) => p.tier === "BASIC"
      ).length,

      extended: values.filter(
        (p) => p.tier === "EXTENDED"
      ).length,

      unknown: values.filter(
        (p) => p.tier === "UNKNOWN"
      ).length,
    };
  }

  if (raw && inspection) {
    if (
      !inspection.geometryVerified ||

      !inspection.connectivityVerified ||

      !inspection.componentSetsMatched
    ) {
      emit(
        "GAP",

        "FULL_PHYSICAL_BINDING_NOT_ESTABLISHED",

        "整体封装几何或连通性证明不完整，" +
          "禁止签发完整三方对账结论。"
      );

      allPhysical = false;
    }

    if (
      inspection.unsupportedCopperCount !== 0 ||

      !inspection.stackup.valid ||

      inspection.stackup.copperLayers !== 2
    ) {
      emit(
        "GAP",

        "SMT_PHYSICAL_SCOPE_INCOMPLETE",

        "当前铜层或图元范围超出已校准制造审查域。"
      );
    }
  }

  if (
    !countComplete &&

    !findings.some(
      (f) =>
        f.level === "BLOCK" ||
        f.level === "GAP"
    )
  ) {
    emit(
      "GAP",

      "SMT_PAD_INVENTORY_INCOMPLETE",

      "物理焊盘分类未完成。"
    );
  }

  const count = (
    level: Finding["level"]
  ) => findings.filter(
    (f) => f.level === level
  ).length;

  const blocking = count("BLOCK");
  const gaps = count("GAP");
  const review = count("REVIEW");

  const threeWay =
    allPhysical &&
    countComplete &&
    blocking === 0 &&
    rows.length > 0 &&

    rows.every(
      (r) => r.physicalBindingVerified
    );

  const status =
    blocking > 0
      ? "BLOCKED" as const

      : gaps > 0 ||
        !threeWay ||
        !countComplete ||
        cam === null
        ? "PARTIAL_SUPPORT" as const

        : "PASS" as const;

  assert(
    status !== "PASS" ||

    (
      threeWay &&
      countComplete &&
      cam !== null &&

      blocking === 0 &&
      gaps === 0 &&

      inspection?.paired === true &&
      inspection.geometryVerified === true &&
      inspection.connectivityVerified === true &&

      inspection.stackup.valid === true &&
      inspection.stackup.copperLayers === 2 &&
      inspection.unsupportedCopperCount === 0
    ),

    "SMT_PASS_WITHOUT_COMPLETE_EVIDENCE"
  );

  return {
    schemaVersion:
      "smt-review-v1" as const,

    status,

    scope:
      "DETERMINISTIC_PRE_ASSEMBLY_REVIEW",

    hashes: {
      bomSha256: sha256(artifacts.bom),

      cplSha256: sha256(artifacts.cpl),

      gerberSha256:
        artifacts.gerber
          ? sha256(artifacts.gerber)
          : null,

      catalogDigest:
        catalog.product.digest,

      physicalSemanticSha256:
        inspection?.semanticSha256 ?? null,
    },

    summary: {
      bomRows: bom.length,

      bomPlacements: bomPairs.length,

      cplPlacements: cpl.length,

      pcbPlacements:
        board?.components.length ?? null,

      cplPins: cpl.reduce(
        (sum, c) => sum + c.pins,

        0
      ),

      factoryPlacements:
        rows.filter(
          (r) => r.lcsc && !r.dnp
        ).length,

      explicitDnp:
        [...dnp].sort(),

      bomSkus: skuSummary(allSkus),

      factorySkus:
        skuSummary(assemblySkus),

      expectedSmdPads:
        countComplete ? expectedSmd : null,

      expectedThroughPads:
        countComplete ? expectedPth : null,

      factorySmdPads:
        countComplete ? selectedSmd : null,

      factoryThroughPads:
        countComplete ? selectedPth : null,

      observedSmdPads:
        threeWay ? expectedSmd : null,

      observedThroughPads:
        threeWay ? expectedPth : null,

      threeWayReconciled: threeWay,

      blocking,

      gaps,

      manualReviewItems: review,

      factoryBillingEquivalentEstablished:
        false,
    },

    manufacturingEvidence: {
      M1: {
        scope: "NATIVE_READBACK_ONLY",

        native: raw?.native ?? null,

        establishedByThisReport: false,
      },

      M2: {
        scope: "PIN_PAD_BINDING_SUBSET",

        establishedByThisReport: false,
      },

      M3: {
        scope:
          "OUTLINE_DRILLS_MASK_PASTE_SUBSET",

        checked: cam !== null,

        completeCopperClearanceRecomputed:
          false,

        establishedByThisReport:
          false,
      },

      M4: {
        established: false,

        reason:
          "OFFICIAL_DFM_AND_SMT_PREVIEW_NOT_OBTAINED",
      },

      M5: {
        established: false,

        reason:
          "PHYSICAL_BOARD_NOT_TESTED",
      },
    },

    cam: cam
      ? {
          files: cam.files,

          outline: cam.outline,

          widthMm: round(
            cam.outline.maxX -
              cam.outline.minX
          ),

          heightMm: round(
            cam.outline.maxY -
              cam.outline.minY
          ),

          pth: cam.pth.length,

          npth:
            cam.files.includes(
              "Drill_NPTH_Through.DRL"
            )
              ? cam.npth.length
              : null,

          vias: cam.vias?.length ?? null,

          viaSubsetVerified:
            cam.viaSubsetVerified,

          physicalHolesInProvidedDrills:
            cam.physicalHoles,

          platedSlots:
            cam.pthSlots,

          topPasteProvided:
            cam.topPaste !== null,

          bottomPasteProvided:
            cam.bottomPaste !== null,

          regionEvidence:
            "CENTER_CONTAINMENT_WITH_CONSERVATIVE_ARC_EXCLUSION",
        }

      : null,

    nativeBinding:
      inspection
        ? {
            geometryVerified:
              inspection.geometryVerified,

            connectivityVerified:
              inspection.connectivityVerified,

            componentSetsMatched:
              inspection.componentSetsMatched,

            problemCount:
              inspection.problems.length,
          }

        : null,

    rows,

    findings,

    productionNotes:
      productionNotes(
        rows,

        blocking > 0
      ),

    manualConfirmationRequired: true,

    officialDfmCertified: false,

    placementModelZeroVerified: false,

    hardwareRelease: "HOLD" as const,

    modelCalls: 0 as const,

    externalModelCalls: 0 as const,
  };
}

export type SmtReport =
  ReturnType<typeof reviewSmt>;

import assert from "node:assert/strict";

import {
  inspectStackup,
} from "./support.ts";

type Data = Record<string, unknown>;

function object(
  value: unknown,
  code: string
): Data {
  assert(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value),

    code
  );

  return value as Data;
}


type LayerKind =
  | "other"
  | "dielectric"
  | "copper";

interface ProbeLayer {
  layerId: number;

  zIndex: number;

  kind: LayerKind;

  layerType: string;

  thickness: number;
}

function parseProbeLayer(
  value: unknown
): ProbeLayer {
  const layer = object(
    value,
    "STACKUP_LAYER_INVALID"
  );

  const {
    layerId,
    zIndex,
    kind,
    layerType,
    thickness,
  } = layer;

  assert(
    typeof layerId === "number" &&
      Number.isSafeInteger(layerId) &&

      typeof zIndex === "number" &&
      Number.isSafeInteger(zIndex) &&

      (
        kind === "other" ||
        kind === "dielectric" ||
        kind === "copper"
      ) &&

      typeof layerType === "string" &&
      layerType.length > 0 &&

      typeof thickness === "number" &&
      Number.isFinite(thickness) &&
      thickness >= 0,

    "STACKUP_LAYER_INVALID"
  );

  assert(
    kind === "other" ||
      thickness > 0,

    "STACKUP_ZERO_PHYSICAL_THICKNESS"
  );

  return {
    layerId,
    zIndex,
    kind,
    layerType,
    thickness,
  };
}

/**
 * 证明原生数组中的并列索引具有唯一可解释的物理次序。
 *
 * 每个并列只允许两项。
 * 前一项必须是 SUBSTRATE 介质。
 * 后一项必须是 SIGNAL 内铜。
 *
 * 允许多个互不重叠的并列组。
 */
function inspectTiedIndices(
  layers: readonly ProbeLayer[]
): number[] {
  const ids = new Set<number>();

  const ties: number[] = [];

  const tiedValues = new Set<number>();

  for (let i = 0; i < layers.length; i++) {
    const current = layers[i]!;

    assert(
      !ids.has(current.layerId),

      "STACKUP_DUPLICATE_LAYER_ID"
    );

    ids.add(current.layerId);

    if (i === 0) continue;

    const previous = layers[i - 1]!;

    assert(
      previous.zIndex <= current.zIndex,

      "STACKUP_ORDER_INVERTED"
    );

    if (previous.zIndex !== current.zIndex) {
      continue;
    }

    assert(
      !tiedValues.has(current.zIndex) &&

        previous.kind === "dielectric" &&
        previous.layerType === "SUBSTRATE" &&

        current.kind === "copper" &&
        current.layerType === "SIGNAL" &&

        current.layerId !== 1 &&
        current.layerId !== 2,

      "STACKUP_AMBIGUOUS_TIE"
    );

    assert(
      (
        i < 2 ||
        layers[i - 2]!.zIndex !== current.zIndex
      ) &&

      (
        i + 1 >= layers.length ||
        layers[i + 1]!.zIndex !== current.zIndex
      ),

      "STACKUP_TIE_GROUP_NOT_PAIR"
    );

    tiedValues.add(current.zIndex);
    ties.push(current.zIndex);
  }

  assert(
    ties.length >= 1,

    "STACKUP_TIE_NOT_ESTABLISHED"
  );

  return ties;
}

/**
 * 物理语法
 *
 * other* TOP (SUBSTRATE+ SIGNAL){2,}
 * SUBSTRATE+ BOTTOM other*
 *
 * 所有连续介质子层分别保留厚度。
 * 兼容分支不对原始物理顺序进行重排。
 */
function inspectPhysicalSequence(
  layers: readonly ProbeLayer[]
): number[] {
  const copperIds: number[] = [];

  let dielectricCount = 0;
  let bottomSeen = false;

  for (const layer of layers) {
    const {
      layerId,
      layerType,
      kind,
    } = layer;

    if (kind === "other") {
      assert(
        copperIds.length === 0 ||
          bottomSeen,

        "STACKUP_NONPHYSICAL_LAYER_INSIDE_CORE"
      );

      continue;
    }

    assert(
      !bottomSeen,

      "STACKUP_PHYSICAL_LAYER_AFTER_BOTTOM"
    );

    if (kind === "dielectric") {
      assert(
        copperIds.length > 0 &&
          layerType === "SUBSTRATE",

        "STACKUP_DIELECTRIC_ROLE_INVALID"
      );

      dielectricCount++;
      continue;
    }

    if (copperIds.length === 0) {
      assert(
        layerId === 1 &&
          layerType === "TOP",

        "STACKUP_TOP_COPPER_MISSING"
      );

      copperIds.push(layerId);

      continue;
    }

    assert(
      dielectricCount >= 1,

      "STACKUP_DIELECTRIC_GAP_MISSING"
    );

    if (layerId === 2) {
      assert.equal(
        layerType,
        "BOTTOM",

        "STACKUP_BOTTOM_ROLE_INVALID"
      );

      bottomSeen = true;
    } else {
      assert(
        layerId !== 1 &&
          layerType === "SIGNAL",

        "STACKUP_INNER_COPPER_ROLE_INVALID"
      );
    }

    copperIds.push(layerId);

    dielectricCount = 0;
  }

  assert(
    bottomSeen &&
      copperIds.length >= 4 &&

      copperIds[0] === 1 &&
      copperIds.at(-1) === 2 &&

      dielectricCount === 0,

    "STACKUP_PHYSICAL_SEQUENCE_INCOMPLETE"
  );

  return copperIds;
}

/**
 * 校验累计物理厚度和全部铜中心。
 * 每个物理层必须实际推进深度坐标。
 */
function verifyConductorPositions(
  layers: readonly ProbeLayer[],

  copperIds: readonly number[],

  totalThickness: number,

  conductorZMil: Record<string, number>
): void {
  assert.equal(
    Object.keys(conductorZMil).length,

    copperIds.length,

    "STACKUP_CONDUCTOR_COUNT_MISMATCH"
  );

  let depth = 0;
  let previousCopperZ = -Infinity;
  let copperIndex = 0;

  for (const layer of layers) {
    const next = depth + layer.thickness;

    assert(
      Number.isFinite(next) &&
        next >= depth &&

        (
          layer.kind === "other" ||
          next > depth
        ),

      "STACKUP_ACCUMULATED_DEPTH_INVALID"
    );

    if (layer.kind === "copper") {
      const expected =
        depth + layer.thickness / 2;

      const actual =
        conductorZMil[String(layer.layerId)];

      assert(
        copperIds[copperIndex] ===
          layer.layerId &&

        typeof actual === "number" &&
        Number.isFinite(actual) &&

        actual > previousCopperZ &&
        actual > depth &&
        actual < next &&

        Math.abs(actual - expected) <= 1e-9,

        "STACKUP_CONDUCTOR_Z_INVALID"
      );

      previousCopperZ = actual;
      copperIndex++;
    }

    depth = next;
  }

  assert(
    copperIndex === copperIds.length &&

      Number.isFinite(totalThickness) &&
      totalThickness > 0 &&

      Math.abs(
        depth - totalThickness
      ) <= 0.01,

    "STACKUP_PHYSICAL_CLOSURE_FAILED"
  );
}

/**
 * 优先使用已有严格叠层验证。
 *
 * 兼容分支仅用于具有非歧义介质/内铜并列索引的
 * 多层工程只读普查。
 *
 * 不修改原始数组或 rawStackup。
 * 不授予制造认证或自动修改权限。
 */
export function inspectProbeStackup(
  input: unknown
) {
  const strict = inspectStackup(input);

  const original = {
    ...strict,

    orderBasis: strict.valid
      ? "UNIQUE_NATIVE_Z_INDEX"
      : "UNPROVEN",

    nativeStrictReason: strict.reason,

    tiedZIndices: [] as number[],

    fabricationStackupCertified: false,
  };

  if (
    strict.valid ||
    strict.reason !== "STACKUP_LAYER_INVALID"
  ) {
    return original;
  }

  try {
    const raw = object(
      input,
      "STACKUP_INVALID"
    );

    const totalThickness = raw.totalThickness;

    assert(
      raw.unit === "mil" &&

        typeof totalThickness === "number" &&
        Number.isFinite(totalThickness) &&
        totalThickness > 0 &&

        Array.isArray(raw.layers) &&
        raw.layers.length >= 7 &&
        raw.layers.length <= 256,

      "STACKUP_SHAPE_INVALID"
    );

    const layers = raw.layers.map(
      parseProbeLayer
    );

    const ties = inspectTiedIndices(layers);

    const copperIds =
      inspectPhysicalSequence(layers);

    assert(
      ties.length <= copperIds.length - 2,

      "STACKUP_TIE_COUNT_INVALID"
    );

    // 仅建立独立的内存物理序列。
    // 保留每一层原始 thickness 与 layerId。
    const physicalOrder = {
      unit: "mil",

      totalThickness,

      layers: layers.map(
        (layer, index) => ({
          ...layer,

          zIndex: index,
        })
      ),
    };

    const normalized =
      inspectStackup(physicalOrder);

    assert(
      normalized.valid &&
        normalized.copperLayers ===
          copperIds.length,

      "STACKUP_PHYSICAL_VALIDATION_FAILED"
    );

    verifyConductorPositions(
      layers,

      copperIds,

      totalThickness,

      normalized.conductorZMil
    );

    return {
      ...normalized,

      orderBasis:
        "NATIVE_ARRAY_DIELECTRIC_COPPER_TIE",

      nativeStrictReason: strict.reason,

      tiedZIndices: ties,

      fabricationStackupCertified: false,
    };
  } catch {
    // 兼容分支证明不成立时，恢复原始严格失败结论。
    return original;
  }
}

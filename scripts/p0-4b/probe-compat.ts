import assert from "node:assert/strict";

import {
  sha256,
  type TreeDifference,
} from "../../apps/project-workspace/src/tree.ts";

import {
  inspectStackup,
} from "../../apps/engineering-service/src/support.ts";

import type {
  ProbeProfile,
} from "./native-input.ts";

export const COHORT_SHA256 =
  "fb86b0f81ba5a1c9443c6df223bf98aae18856632af94257cb98df9ed56d58fe";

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

function positiveTicket(
  value: unknown
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder(
    "utf-8",
    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(bytes);
}

/**
 * 仅解析已经有原生证据支持的短文档形态。
 * 不承担通用 V3 日志合并职责。
 */
function witnessRecords(
  bytes: Uint8Array,
  expectedCount: number
) {
  assert(
    bytes.length > 0 &&
      bytes.length <= 1024 * 1024,

    "WITNESS_DOCUMENT_SIZE_INVALID"
  );

  const lines = decode(bytes)
    .split(/\r?\n/);

  if (lines.at(-1) === "") lines.pop();

  assert.equal(
    lines.length,
    expectedCount,
    "WITNESS_RECORD_COUNT_INVALID"
  );

  return lines.map((line, index) => {
    const split = line.indexOf("||");

    assert(
      split > 0,
      "WITNESS_SEPARATOR_MISSING"
    );

    const shell = line.slice(0, split);

    let payload = line.slice(split + 2);

    if (index < lines.length - 1) {
      assert(
        payload.endsWith("|"),
        "WITNESS_TERMINATOR_MISSING"
      );
    }

    if (payload.endsWith("|")) {
      payload = payload.slice(0, -1);
    }

    const outer = object(
      JSON.parse(shell),
      "WITNESS_OUTER_INVALID"
    );

    const body = object(
      JSON.parse(payload),
      "WITNESS_PAYLOAD_INVALID"
    );

    // 仅允许可精确重编码的紧凑 JSON。
    // 防止重复键、数值截断或额外字节被忽略。
    assert.equal(
      JSON.stringify(outer),
      shell,
      "WITNESS_OUTER_NONCANONICAL"
    );

    assert.equal(
      JSON.stringify(body),
      payload,
      "WITNESS_PAYLOAD_NONCANONICAL"
    );

    return {
      outer,
      body,
    };
  });
}

export interface PageTombstone {
  path: string;
  uuid: string;
  schematicUuid: string;

  ticket: number;
  metaTicket: number;

  streamSha256: string;
}

export function provePageTombstone(
  profile: ProbeProfile,
  path: string,
  bytes: Uint8Array
): PageTombstone {
  assert(
    /\.esch2$/i.test(path),

    "DELETE_DOC_NON_SCHEMATIC_STREAM"
  );

  const records = witnessRecords(bytes, 3);

  const head = records[0]!;
  const deletion = records[1]!;
  const meta = records[2]!;

  assert(
    head.outer.type === "DOCHEAD" &&
      head.body.docType === "SCH_PAGE" &&
      typeof head.body.uuid === "string" &&

      deletion.outer.type === "DELETE_DOC" &&
      deletion.outer.id === "DELETE_DOC" &&

      meta.outer.type === "META" &&
      meta.outer.id === "META",

    "DELETE_DOC_WITNESS_INVALID"
  );

  assert.deepEqual(
    deletion.body,
    { isDelete: true },

    "DELETE_DOC_FLAG_INVALID"
  );

  const ticket = deletion.outer.ticket;
  const metaTicket = meta.outer.ticket;

  assert(
    positiveTicket(ticket) &&
      positiveTicket(metaTicket) &&

      head.outer.ticket === ticket &&
      metaTicket < ticket,

    "DELETE_DOC_TICKET_UNPROVEN"
  );

  assert.deepEqual(
    Object.keys(deletion.outer).sort(),

    ["id", "ticket", "type"],

    "DELETE_DOC_OUTER_UNEXPECTED_FIELDS"
  );

  const uuid = head.body.uuid;

  const matches = profile.sheets.filter(
    (p) => p.uuid === uuid
  );

  assert(
    matches.length === 1 &&
      meta.body.schematic ===
        matches[0]!.schematicUuid,

    "DELETE_DOC_PARENT_MISMATCH"
  );

  return {
    path,
    uuid,

    schematicUuid:
      matches[0]!.schematicUuid,

    ticket,
    metaTicket,

    streamSha256: sha256(bytes),
  };
}

export function boardPopulation(
  profile: ProbeProfile
) {
  const declared = new Set(profile.boards);

  assert.equal(
    declared.size,
    profile.boards.length,
    "DUPLICATE_DECLARED_BOARD"
  );

  const referenced = new Set<string>();

  for (const doc of [
    ...profile.schematics,
    ...profile.pcbs,
  ]) {
    if (doc.board === null) continue;

    assert(
      declared.has(doc.board),
      "UNDECLARED_BOARD_REFERENCE"
    );

    referenced.add(doc.board);
  }

  return {
    declaredCount: declared.size,

    referencedCount: referenced.size,

    referencedBoardUuids:
      [...referenced].sort(),

    orphanBoardUuids:
      [...declared]
        .filter((id) => !referenced.has(id))
        .sort(),
  };
}

export function matchBoardCount(
  profile: ProbeProfile,

  observed: unknown
) {
  const population = boardPopulation(profile);

  const basis =
    observed === population.declaredCount

      ? "DECLARED_COUNT"

      : population.orphanBoardUuids.length > 0 &&
        population.referencedCount > 0 &&
        observed === population.referencedCount

        ? "REFERENCED_COUNT"

        : "UNPROVEN";

  return {
    ...population,

    nativeCount:
      typeof observed === "number" &&
      Number.isSafeInteger(observed) &&
      observed >= 0
        ? observed
        : null,

    basis,

    matched: basis !== "UNPROVEN",

    nativeBoardUuidsVerified: false,
  };
}

interface ProjectedStream {
  path: string;

  readable: boolean;

  records: number;

  deleteDocCount: number;

  documentHeads: Array<{
    docType: string;
    uuid: string;
  }>;
}

export function projectLiveProfile(
  declared: ProbeProfile,

  streams: readonly ProjectedStream[],

  load: (path: string) => Uint8Array
) {
  const tombstones: PageTombstone[] = [];

  const deleted = new Set<string>();

  for (const stream of streams) {
    assert(
      stream.readable &&
        Number.isSafeInteger(stream.deleteDocCount) &&
        stream.deleteDocCount >= 0,

      "LIVE_PROFILE_STREAM_UNPROVEN"
    );

    if (stream.deleteDocCount === 0) {
      continue;
    }

    assert(
      stream.deleteDocCount === 1 &&
        stream.records === 3 &&
        stream.documentHeads.length === 1 &&
        stream.documentHeads[0]!.docType ===
          "SCH_PAGE",

      "DELETE_DOC_STRUCTURE_UNPROVEN"
    );

    const proof = provePageTombstone(
      declared,

      stream.path,

      load(stream.path)
    );

    assert(
      stream.documentHeads[0]!.uuid ===
        proof.uuid &&
        !deleted.has(proof.uuid),

      "DELETE_DOC_IDENTITY_CONFLICT"
    );

    deleted.add(proof.uuid);
    tombstones.push(proof);
  }

  const profile = structuredClone(declared);

  profile.sheets = profile.sheets.filter(
    (p) => !deleted.has(p.uuid)
  );

  assert.equal(
    declared.sheets.length,

    profile.sheets.length + tombstones.length,

    "LIVE_PAGE_POPULATION_MISMATCH"
  );

  for (const t of tombstones) {
    assert(
      profile.sheets.some(
        (p) =>
          p.schematicUuid === t.schematicUuid
      ),

      "SCHEMATIC_WITHOUT_ACTIVE_PAGE_UNPROVEN"
    );
  }

  return {
    profile,

    declaredPageCount:
      declared.sheets.length,

    activePageCount:
      profile.sheets.length,

    tombstoneCount:
      tombstones.length,

    tombstones,

    boards:
      boardPopulation(declared),

    autoMutationAllowed: false,
  };
}

export interface EcfgBackfillProof {
  path: string;
  schematicUuid: string;

  ticket: number;

  beforeBytes: number;
  afterBytes: number;

  beforeSha256: string;
  afterSha256: string;

  insertedBytes: number;

  remainingBytesIdentical: true;
}

function validEcfgPath(path: string): boolean {
  return (
    /^sch\/[^/]+\/[^/]+\.ecfg$/i.test(path) &&

    !path.split("/").some(
      (v) =>
        v === "." ||
        v === ".." ||
        v.includes("\\")
    )
  );
}

/**
 * 仅承认严格可重建的 DOCHEAD.ticket 插入。
 */
export function proveEcfgBackfill(
  path: string,

  before: Uint8Array,
  after: Uint8Array,

  profile: ProbeProfile
): EcfgBackfillProof | null {
  if (!validEcfgPath(path)) return null;

  try {
    const rows = witnessRecords(before, 2);

    const head = rows[0]!;
    const meta = rows[1]!;

    assert.deepEqual(
      head.outer,
      { type: "DOCHEAD" }
    );

    assert(
      head.body.docType === "SCH" &&
        typeof head.body.uuid === "string" &&

        meta.outer.type === "META" &&
        meta.outer.id === "META" &&
        positiveTicket(meta.outer.ticket),

      "ECFG_BACKFILL_SOURCE_INVALID"
    );

    const ticket = meta.outer.ticket;
    const schematicUuid = head.body.uuid;

    assert.deepEqual(
      Object.keys(meta.outer).sort(),

      ["id", "ticket", "type"]
    );

    const matches = profile.schematics.filter(
      (s) => s.uuid === schematicUuid
    );

    assert(
      matches.length === 1 &&
        matches[0]!.board !== null &&
        matches[0]!.board === meta.body.board &&
        profile.boards.includes(
          matches[0]!.board!
        ) &&
        profile.sheets.some(
          (p) =>
            p.schematicUuid === schematicUuid
        ) &&

        (
          meta.body.source === "" ||
          meta.body.source === null ||
          meta.body.source === undefined
        ),

      "ECFG_BACKFILL_DOCUMENT_MISMATCH"
    );

    const oldPrefix = Buffer.from(
      '{"type":"DOCHEAD"}||'
    );

    const newPrefix = Buffer.from(
      `{"type":"DOCHEAD","ticket":${ticket}}||`
    );

    const oldBytes = Buffer.from(before);
    const newBytes = Buffer.from(after);

    assert(
      oldBytes.subarray(0, oldPrefix.length)
        .equals(oldPrefix),

      "ECFG_BACKFILL_PREFIX_INVALID"
    );

    const expected = Buffer.concat([
      newPrefix,

      oldBytes.subarray(oldPrefix.length),
    ]);

    assert(
      expected.equals(newBytes),

      "ECFG_BACKFILL_ADDITIONAL_CHANGE"
    );

    return {
      path,

      schematicUuid,

      ticket,

      beforeBytes: oldBytes.length,
      afterBytes: newBytes.length,

      beforeSha256: sha256(oldBytes),
      afterSha256: sha256(newBytes),

      insertedBytes:
        newBytes.length - oldBytes.length,

      remainingBytesIdentical: true,
    };
  } catch {
    return null;
  }
}

export function proveEcfgTreeDifference(
  difference: TreeDifference,

  profile: ProbeProfile,

  load: (
    path: string
  ) => readonly [Uint8Array, Uint8Array]
): EcfgBackfillProof | null {
  if (
    difference.identical ||
    difference.added.length !== 0 ||
    difference.removed.length !== 0 ||
    difference.modified.length !== 1
  ) {
    return null;
  }

  const path = difference.modified[0]!;

  if (!validEcfgPath(path)) return null;

  const [before, after] = load(path);

  return proveEcfgBackfill(
    path,
    before,
    after,
    profile
  );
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

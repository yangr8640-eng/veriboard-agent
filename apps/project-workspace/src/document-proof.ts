import {
  sha256,
  type TreeDifference,
} from "./tree.ts";

import type {
  ProbeProfile,
} from "./document-input.ts";


import {
  ProjectDataError,
  requireData,
  sameData,
  parseProjectJson,
  decodeProjectText,
  atProjectFile,
} from "./document-error.ts";


type Data = Record<string, unknown>;

function object(
  value: unknown,
  code: string
): Data {
  requireData(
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
  return decodeProjectText(bytes, true);
}

/**
 * 仅解析已经有原生证据支持的短文档形态。
 * 不承担通用 V3 日志合并职责。
 */
function witnessRecords(
  bytes: Uint8Array,
  expectedCount: number
) {
  requireData(
    bytes.length > 0 &&
      bytes.length <= 1024 * 1024,

    "WITNESS_DOCUMENT_SIZE_INVALID"
  );

  const lines = decode(bytes)
    .split(/\r?\n/);

  if (lines.at(-1) === "") lines.pop();

  sameData(
    lines.length,
    expectedCount,
    "WITNESS_RECORD_COUNT_INVALID"
  );

  return lines.map((line, index) => {
    const split = line.indexOf("||");

    requireData(
      split > 0,
      "WITNESS_SEPARATOR_MISSING"
    );

    const shell = line.slice(0, split);

    let payload = line.slice(split + 2);

    if (index < lines.length - 1) {
      requireData(
        payload.endsWith("|"),
        "WITNESS_TERMINATOR_MISSING"
      );
    }

    if (payload.endsWith("|")) {
      payload = payload.slice(0, -1);
    }

    const outer = object(
      parseProjectJson(shell),
      "WITNESS_OUTER_INVALID"
    );

    const body = object(
      parseProjectJson(payload),
      "WITNESS_PAYLOAD_INVALID"
    );

    // 仅允许可精确重编码的紧凑 JSON。
    // 防止重复键、数值截断或额外字节被忽略。
    sameData(
      JSON.stringify(outer),
      shell,
      "WITNESS_OUTER_NONCANONICAL"
    );

    sameData(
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
  requireData(
    /\.esch2$/i.test(path),

    "DELETE_DOC_NON_SCHEMATIC_STREAM"
  );

  const records = witnessRecords(bytes, 3);

  const head = records[0]!;
  const deletion = records[1]!;
  const meta = records[2]!;

  requireData(
    head.outer.type === "DOCHEAD" &&
      head.body.docType === "SCH_PAGE" &&
      typeof head.body.uuid === "string" &&

      deletion.outer.type === "DELETE_DOC" &&
      deletion.outer.id === "DELETE_DOC" &&

      meta.outer.type === "META" &&
      meta.outer.id === "META",

    "DELETE_DOC_WITNESS_INVALID"
  );

  sameData(
    deletion.body,
    { isDelete: true },

    "DELETE_DOC_FLAG_INVALID"
  );

  const ticket = deletion.outer.ticket;
  const metaTicket = meta.outer.ticket;

  requireData(
    positiveTicket(ticket) &&
      positiveTicket(metaTicket) &&

      head.outer.ticket === ticket &&
      metaTicket < ticket,

    "DELETE_DOC_TICKET_UNPROVEN"
  );

  sameData(
    Object.keys(deletion.outer).sort(),

    ["id", "ticket", "type"],

    "DELETE_DOC_OUTER_UNEXPECTED_FIELDS"
  );

  const uuid = head.body.uuid;

  const matches = profile.sheets.filter(
    (p) => p.uuid === uuid
  );

  requireData(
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

  sameData(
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

    requireData(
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
    requireData(
      stream.readable &&
        Number.isSafeInteger(stream.deleteDocCount) &&
        stream.deleteDocCount >= 0,

      "LIVE_PROFILE_STREAM_UNPROVEN"
    );

    if (stream.deleteDocCount === 0) {
      continue;
    }

    requireData(
      stream.deleteDocCount === 1 &&
        stream.records === 3 &&
        stream.documentHeads.length === 1 &&
        stream.documentHeads[0]!.docType ===
          "SCH_PAGE",

      "DELETE_DOC_STRUCTURE_UNPROVEN"
    );

    const proof = atProjectFile(
      stream.path,

      () => provePageTombstone(
        declared,
        stream.path,
        load(stream.path)
      )
    );

    requireData(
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

  sameData(
    declared.sheets.length,

    profile.sheets.length + tombstones.length,

    "LIVE_PAGE_POPULATION_MISMATCH"
  );

  for (const t of tombstones) {
    requireData(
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

    sameData(
      head.outer,
      { type: "DOCHEAD" }
    );

    requireData(
      head.body.docType === "SCH" &&
        typeof head.body.uuid === "string" &&

        meta.outer.type === "META" &&
        meta.outer.id === "META" &&
        positiveTicket(meta.outer.ticket),

      "ECFG_BACKFILL_SOURCE_INVALID"
    );

    const ticket = meta.outer.ticket;
    const schematicUuid = head.body.uuid;

    sameData(
      Object.keys(meta.outer).sort(),

      ["id", "ticket", "type"]
    );

    const matches = profile.schematics.filter(
      (s) => s.uuid === schematicUuid
    );

    requireData(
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

    requireData(
      oldBytes.subarray(0, oldPrefix.length)
        .equals(oldPrefix),

      "ECFG_BACKFILL_PREFIX_INVALID"
    );

    const expected = Buffer.concat([
      newPrefix,

      oldBytes.subarray(oldPrefix.length),
    ]);

    requireData(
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
  } catch (error) {
    if (error instanceof ProjectDataError) {
      return null;
    }

    throw error;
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

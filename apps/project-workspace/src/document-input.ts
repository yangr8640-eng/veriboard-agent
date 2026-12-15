import assert from "node:assert/strict";

import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  checkedRegular,
  compareText,
  sha256,
  type TreeManifest,
} from "./tree.ts";

import {
  projectLiveProfile,
} from "./document-proof.ts";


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

function uuid(value: unknown): string {
  requireData(
    typeof value === "string" &&
      /^[A-Za-z0-9_-]{1,128}$/.test(value),
    "INVALID_DOCUMENT_UUID"
  );

  return value;
}

function text(bytes: Uint8Array): string {
  return decodeProjectText(bytes);
}

export function safeDiagnostic(error: unknown) {
  const message = error instanceof Error
    ? error.message
    : String(error);

  const prefix =
    /^([A-Z][A-Z0-9_]{2,95})(?:\b|:)/
      .exec(message)?.[1];

  return {
    code:
      prefix ??
      (
        message.includes("CLI timed out")
          ? "CLI_TIMEOUT"
          : error instanceof SyntaxError
            ? "SYNTAX_ERROR"
            : "PROBE_EXCEPTION"
      ),

    messageSha256: sha256(message),
  };
}

export interface ProbeProfile {
  name: string;

  boards: string[];

  schematics: Array<{
    uuid: string;
    board: string | null;
  }>;

  sheets: Array<{
    uuid: string;
    schematicUuid: string;
  }>;

  pcbs: Array<{
    uuid: string;
    board: string | null;
  }>;

  provenancePairCount: number;
  displayLabelSpecialCount: number;
}

export function probeProfile(
  bytes: Uint8Array
): ProbeProfile {
  requireData(
    bytes.length > 0 &&
      bytes.length <= 32 * 1024 * 1024,
    "MANIFEST_SIZE_INVALID"
  );

  const root = object(
    parseProjectJson(text(bytes)),
    "INVALID_MANIFEST"
  );

  sameData(
    root.format,
    "folder",
    "NOT_FOLDER_EPRJ3"
  );

  requireData(
    typeof root.name === "string" &&
      root.name.trim().length > 0,
    "PROJECT_NAME_MISSING"
  );

  requireData(
    root.name.length <= 4096 &&
      !/[\u0000-\u001f]/u.test(root.name) &&
      Buffer.from(root.name, "utf8")
        .toString("utf8") === root.name,

    "INVALID_PROJECT_DISPLAY_NAME"
  );

  const profile = object(
    root.profile,
    "PROFILE_MISSING"
  );

  let provenancePairCount = 0;
  let displayLabelSpecialCount = 0;

  function records(name: string) {
    const table = object(
      profile[name],
      "PROFILE_TABLE_MISSING"
    );

    return Object.keys(table)
      .sort(compareText)
      .map((key) => {
        const item = object(
          table[key],
          "PROFILE_ENTRY_INVALID"
        );

        sameData(
          uuid(item.uuid),
          uuid(key),
          "PROFILE_UUID_MISMATCH"
        );

        const source = item.source;

        if (
          source !== undefined &&
          source !== null &&
          source !== ""
        ) {
          requireData(
            typeof source === "string" &&
              /^(?:[a-fA-F0-9]{16}|[a-fA-F0-9]{32}|[a-fA-F0-9]{64})\|(?:[a-fA-F0-9]{16}|[a-fA-F0-9]{32}|[a-fA-F0-9]{64})$/
                .test(source),
            "EXTERNAL_DOCUMENT_SOURCE_UNSUPPORTED"
          );

          provenancePairCount++;
        }

        for (const key of ["name", "title"]) {
          const label = item[key];

          if (typeof label !== "string") continue;

          requireData(
            label.length <= 4096 &&
              !/[\u0000-\u001f]/u.test(label) &&
              Buffer.from(label, "utf8")
                .toString("utf8") === label,

            "INVALID_DISPLAY_METADATA"
          );

          if (
            label.length === 0 ||

            /[\\/:*?"<>|]/u.test(label) ||

            /[. ]$/u.test(label) ||

            /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
              .test(label)
          ) {
            displayLabelSpecialCount++;
          }
        }

        return item;
      });
  }

  function boardRef(
    value: unknown
  ): string | null {
    return value === "" ? null : uuid(value);
  }

  const boards = records("boards")
    .map((v) => uuid(v.uuid));

  const schematics = records("schematics")
    .map((v) => ({
      uuid: uuid(v.uuid),
      board: boardRef(v.board),
    }));

  const sheets = records("sheets")
    .map((v) => ({
      uuid: uuid(v.uuid),
      schematicUuid: uuid(v.schematic_uuid),
    }));

  const pcbs = records("pcbs")
    .map((v) => ({
      uuid: uuid(v.uuid),
      board: boardRef(v.board),
    }));

  const all = [
    ...boards,
    ...schematics.map((v) => v.uuid),
    ...sheets.map((v) => v.uuid),
    ...pcbs.map((v) => v.uuid),
  ];

  sameData(
    new Set(all).size,
    all.length,
    "PROFILE_DUPLICATE_UUID"
  );

  for (const item of [
    ...schematics,
    ...pcbs,
  ]) {
    requireData(
      item.board === null ||
        boards.includes(item.board),
      "PROFILE_BOARD_REFERENCE_MISSING"
    );
  }

  for (const page of sheets) {
    requireData(
      schematics.some(
        (v) => v.uuid === page.schematicUuid
      ),
      "PROFILE_SCHEMATIC_REFERENCE_MISSING"
    );
  }

  return {
    name: root.name,
    boards,
    schematics,
    sheets,
    pcbs,
    provenancePairCount,
    displayLabelSpecialCount,
  };
}

/**
 * 找到 JSON outer shell 结束之后的 ||。
 * 忽略 JSON 字符串内部的任何竖线。
 */
function shellSeparator(line: string): number {
  let quoted = false;
  let escaped = false;

  for (let i = 0; i < line.length - 1; i++) {
    const c = line[i]!;

    if (quoted) {
      if (escaped) {
        escaped = false;
      } else if (c === "\\") {
        escaped = true;
      } else if (c === '"') {
        quoted = false;
      }

      continue;
    }

    if (c === '"') {
      quoted = true;
      continue;
    }

    if (c === "|" && line[i + 1] === "|") {
      return i;
    }
  }

  throw new ProjectDataError("V3_SEPARATOR_MISSING");
}

export function parseProbeRecord(raw: string) {
  const line = raw.trim();

  const separator = shellSeparator(line);

  const outer = object(
    parseProjectJson(line.slice(0, separator)),
    "V3_OUTER_INVALID"
  );

  requireData(
    typeof outer.type === "string" &&
      outer.type.length > 0 &&
      outer.type.length <= 128,
    "V3_RECORD_TYPE_INVALID"
  );

  let inner = line.slice(separator + 2);

  // 必须在定位 || 之后剥离记录终止符。
  const terminated = inner.endsWith("|");

  if (terminated) {
    inner = inner.slice(0, -1);
  }

  const deleted = inner === "" || inner === '""';

  const payload: unknown = deleted
    ? ""
    : parseProjectJson(inner);

  if (outer.type === "DOCHEAD") {
    requireData(!deleted, "DOCHEAD_DELETION");

    const header = object(
      payload,
      "DOCHEAD_PAYLOAD_INVALID"
    );

    requireData(
      typeof header.docType === "string" &&
        header.docType.length > 0,
      "DOCHEAD_TYPE_MISSING"
    );

    return {
      type: outer.type,
      terminated,
      deleted,

      header: {
        docType: header.docType,
        uuid: uuid(header.uuid),
      },
    };
  }

  return {
    type: outer.type,
    terminated,
    deleted,
    header: null,
  };
}

export function scanProbeStream(
  bytes: Uint8Array
) {
  const body = text(bytes);

  const documentHeads: Array<{
    docType: string;
    uuid: string;
  }> = [];

  let legacyCodecCompatible = true;

  let records = 0;
  let deleted = 0;

  let deleteDocCount = 0;

  let lineNumber = 0;

  let crlf = 0;
  let lf = 0;
  let bareCr = 0;

  let lastRecord:
    | ReturnType<typeof parseProbeRecord>
    | undefined;

  let firstFailure: {
    line: number;
    bytes: number;
    lineSha256: string;
    code: string;
    messageSha256: string;
  } | null = null;

  let start = 0;

  while (start < body.length) {
    let end = start;

    while (
      end < body.length &&
      body[end] !== "\n" &&
      body[end] !== "\r"
    ) {
      end++;
    }

    const raw = body.slice(start, end);

    lineNumber++;

    if (body[end] === "\r") {
      if (body[end + 1] === "\n") {
        crlf++;
        start = end + 2;
      } else {
        bareCr++;
        start = end + 1;
      }
    } else if (body[end] === "\n") {
      lf++;
      start = end + 1;
    } else {
      start = end;
    }

    if (!raw.trim()) continue;

    try {
      const record = parseProbeRecord(raw);

      const normalized = raw.trim();

      if (
        normalized.indexOf("||") !==
          shellSeparator(normalized) ||

        (
          record.deleted &&
          !record.terminated &&
          normalized.endsWith("||")
        )
      ) {
        legacyCodecCompatible = false;
      }

      if (record.header) {
        documentHeads.push(record.header);
      } else {
        requireData(
          documentHeads.length > 0,
          "V3_RECORD_BEFORE_DOCHEAD"
        );
      }

      records++;

      if (record.deleted) deleted++;

      if (record.type === "DELETE_DOC") {
        deleteDocCount++;
      }

      lastRecord = record;
    } catch (error) {
      if (!(error instanceof ProjectDataError)) {
        throw error;
      }

      firstFailure = {
        line: lineNumber,
        bytes: Buffer.byteLength(raw),
        lineSha256: sha256(raw),
        ...safeDiagnostic(error),
      };

      break;
    }
  }

  return {
    readable:
      firstFailure === null &&
      documentHeads.length > 0,

    legacyCodecCompatible:
      legacyCodecCompatible && bareCr === 0,

    records,
    deleted,

    deleteDocCount,

    newlineCountsThroughScan: {
      crlf,
      lf,
      bareCr,
    },

    finalDeletionWithoutTerminator:
      firstFailure === null &&
      lastRecord?.deleted === true &&
      lastRecord.terminated === false,

    documentHeads,

    firstFailure,
  };
}

export interface StreamIdentity {
  path: string;
  readable: boolean;
  documentHeads: Array<{
    docType: string;
    uuid: string;
  }>;
}

export function compareInventory(
  profile: ProbeProfile,
  streams: readonly StreamIdentity[]
) {
  const expectedSch = new Set(
    profile.sheets.map((p) => p.uuid)
  );

  const expectedPcb = new Set(
    profile.pcbs.map((p) => p.uuid)
  );

  const sch = new Map<string, string[]>();
  const pcb = new Map<string, string[]>();

  const otherHeads: Array<{
    path: string;
    docType: string;
    uuid: string;
  }> = [];

  const typeMismatches: string[] = [];

  for (const stream of streams) {
    const seen = new Set<string>();

    for (const h of stream.documentHeads) {
      const key = h.docType + ":" + h.uuid;

      if (seen.has(key)) continue;
      seen.add(key);

      if (
        h.docType !== "SCH_PAGE" &&
        h.docType !== "PCB"
      ) {
        otherHeads.push({
          path: stream.path,
          ...h,
        });

        continue;
      }

      const schematic = h.docType === "SCH_PAGE";

      if (
        schematic !== /\.esch2$/i.test(stream.path)
      ) {
        typeMismatches.push(stream.path);
        continue;
      }

      const map = schematic ? sch : pcb;

      const paths = map.get(h.uuid) ?? [];

      paths.push(stream.path);
      map.set(h.uuid, paths);
    }
  }

  function diff(
    expected: Set<string>,
    actual: Map<string, string[]>
  ) {
    return {
      missing: [...expected]
        .filter((id) => !actual.has(id))
        .sort(compareText),

      extra: [...actual.keys()]
        .filter((id) => !expected.has(id))
        .sort(compareText),

      duplicate: [...actual.entries()]
        .filter(([, paths]) => paths.length > 1)
        .map(([id]) => id)
        .sort(compareText),
    };
  }

  const schematic = diff(expectedSch, sch);
  const board = diff(expectedPcb, pcb);

  const unreadable = streams
    .filter((s) => !s.readable)
    .map((s) => s.path)
    .sort(compareText);

  const missingCount =
    schematic.missing.length +
    board.missing.length;

  const duplicateCount =
    schematic.duplicate.length +
    board.duplicate.length;

  const extraCount =
    schematic.extra.length +
    board.extra.length;

  const primaryCount =
    expectedSch.size + expectedPcb.size;

  return {
    schematic,
    pcb: board,

    unreadable,

    typeMismatches: [
      ...new Set(typeMismatches),
    ].sort(compareText),

    otherHeads,

    missingCount,
    duplicateCount,
    extraCount,

    primaryCount,

    structurallyEligible:
      primaryCount > 0 &&
      unreadable.length === 0 &&
      typeMismatches.length === 0 &&
      missingCount === 0 &&
      duplicateCount === 0 &&
      extraCount === 0,
  };
}


export function inspectProbeInput(
  directory: string,
  manifestName: string,
  tree: TreeManifest
) {
  function bytes(path: string) {
    const entry = tree.entries.find(
      (e) => e.path === path
    );

    assert(
      entry?.kind === "file",
      "PROBE_FILE_MISSING"
    );

    assert(
      entry.bytes <= 160 * 1024 * 1024,

      "PROJECT_STREAM_RESOURCE_LIMIT"
    );

    const value = readFileSync(
      checkedRegular(
        join(directory, ...path.split("/"))
      )
    );

    assert.equal(
      value.length,

      entry.bytes,

      "PROJECT_INPUT_SIZE_CHANGED"
    );

    assert.equal(
      sha256(value),
      entry.sha256,
      "PROBE_INPUT_BYTES_CHANGED"
    );

    return value;
  }

  const profile = atProjectFile(
    manifestName,

    () => probeProfile(
      bytes(manifestName)
    )
  );

  const streams = tree.entries
    .filter(
      (e) => e.kind === "file" &&
        /\.(esch2|epcb2)$/i.test(e.path)
    )
    .map((e) => ({
      path: e.path,
      ...atProjectFile(
        e.path,

        () => scanProbeStream(bytes(e.path))
      ),
    }));

  const auxiliary = tree.entries
    .filter(
      (e) => e.kind === "file" &&
        e.path !== manifestName &&
        !/\.(esch2|epcb2)$/i.test(e.path)
    )
    .map((e) => e.path);

  assert.equal(
    1 + streams.length + auxiliary.length,
    tree.fileCount,
    "PROBE_FILE_PARTITION_INCOMPLETE"
  );

  const inventory = compareInventory(
    profile,
    streams
  );

  // 原声明清单与原始磁盘流保持完整。
  // 只有完成全部主文档身份对账，才生成活跃文档视图。
  const live = inventory.structurallyEligible
    ? projectLiveProfile(
        profile,
        streams,
        bytes
      )
    : null;

  return {
    profile,
    streams,
    auxiliary,
    inventory,
    live,
  };
}

export function samplePages(
  profile: ProbeProfile
) {
  return [...profile.schematics]
    .sort((a, b) => compareText(a.uuid, b.uuid))
    .map((sch) => {
      const ids = profile.sheets
        .filter((p) => p.schematicUuid === sch.uuid)
        .map((p) => p.uuid)
        .sort(compareText);

      const sampled = ids.length <= 8
        ? [...ids]
        : [
            ids[0]!,
            ids[Math.floor((ids.length - 1) / 2)]!,
            ids[ids.length - 1]!,
          ];

      return {
        schematicUuid: sch.uuid,

        declaredPages: ids.length,

        mode: ids.length <= 8
          ? "ALL_PAGES" as const
          : "DETERMINISTIC_SAMPLE" as const,

        sampled,

        omitted: ids.filter(
          (id) => !sampled.includes(id)
        ),
      };
    });
}


export type DocumentInput =
  ReturnType<typeof inspectProbeInput>;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  validateEprj3StreamStrict,
  type LcedaCliAdapter,
  type StreamFormatValidationResult,
} from "../../../packages/jlc-adapter/src/index.ts";

import {
  parseEprj3Stream,
} from "../../../packages/eprj3-codec/src/index.ts";

import {
  assertSegment,
  checkedRegular,
  compareText,
  resolveProject,
  scanTree,
} from "./tree.ts";

export interface ProjectProfile {
  name: string;
  boards: string[];
  schematics: Array<{
    uuid: string;
    board: string;
  }>;
  sheets: Array<{
    uuid: string;
    schematicUuid: string;
  }>;
  pcbs: Array<{
    uuid: string;
    board: string;
  }>;
}

export interface FormatEvidence {
  manifestPassed: true;
  profile: ProjectProfile;
  streams: Array<
    StreamFormatValidationResult & {
      relativePath: string;
      documentUuids: string[];
    }
  >;
  auxiliaryFilesNotNativelyValidated: string[];
  schemaScope: "folder-manifest-and-sch-pcb-streams";
  passed: boolean;
}

function object(
  value: unknown,
  code: string
): Record<string, unknown> {
  assert(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value),
    code
  );

  return value as Record<string, unknown>;
}

function documentId(value: unknown): string {
  assert(
    typeof value === "string" &&
      /^[A-Za-z0-9_-]{1,128}$/.test(value),
    "INVALID_DOCUMENT_UUID"
  );

  return value;
}

function records(value: unknown) {
  const table = object(value, "INVALID_PROFILE_TABLE");

  return Object.keys(table)
    .sort(compareText)
    .map((key) => {
      const item = object(
        table[key],
        "INVALID_PROFILE_ENTRY"
      );

      assert.equal(
        documentId(item.uuid),
        documentId(key),
        "PROFILE_UUID_MISMATCH"
      );

      return item;
    });
}

export function readProjectProfile(
  manifestPath: string
): ProjectProfile {
  const bytes = readFileSync(
    checkedRegular(manifestPath)
  );

  assert(
    bytes.length > 0 &&
      bytes.length <= 32 * 1024 * 1024,
    "MANIFEST_SIZE_INVALID"
  );

  const text = new TextDecoder(
    "utf-8",
    { fatal: true }
  ).decode(bytes);

  const root = object(
    JSON.parse(text),
    "PROJECT_JSON_INVALID"
  );

  assert.equal(root.format, "folder", "NOT_FOLDER_EPRJ3");

  assert(
    typeof root.name === "string" &&
      root.name.trim().length > 0,
    "PROJECT_NAME_MISSING"
  );

  const p = object(root.profile, "PROJECT_PROFILE_MISSING");

  const boards = records(p.boards)
    .map((x) => documentId(x.uuid));

  const schematicRecords = records(p.schematics);
  const sheetRecords = records(p.sheets);
  const pcbRecords = records(p.pcbs);

  for (const item of [
    ...schematicRecords,
    ...sheetRecords,
    ...pcbRecords,
  ]) {
    if (item.source !== undefined) {
      assert(
        item.source === "" || item.source === null,
        "EXTERNAL_DOCUMENT_SOURCE_UNSUPPORTED"
      );
    }

    for (const key of ["name", "title"]) {
      if (typeof item[key] === "string") {
        assertSegment(item[key] as string);
      }
    }
  }

  const schematics = schematicRecords.map((x) => ({
    uuid: documentId(x.uuid),
    board: documentId(x.board),
  }));

  const sheets = sheetRecords.map((x) => ({
    uuid: documentId(x.uuid),
    schematicUuid: documentId(x.schematic_uuid),
  }));

  const pcbs = pcbRecords.map((x) => ({
    uuid: documentId(x.uuid),
    board: documentId(x.board),
  }));

  const ids = [
    ...boards,
    ...schematics.map((x) => x.uuid),
    ...sheets.map((x) => x.uuid),
    ...pcbs.map((x) => x.uuid),
  ];

  assert.equal(
    new Set(ids).size,
    ids.length,
    "PROFILE_DUPLICATE_UUID"
  );

  for (const item of [...schematics, ...pcbs]) {
    assert(
      boards.includes(item.board),
      "PROFILE_BOARD_REFERENCE_MISSING"
    );
  }

  for (const sheet of sheets) {
    assert(
      schematics.some(
        (s) => s.uuid === sheet.schematicUuid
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
  };
}

export function singleBoardProfile(
  profile: ProjectProfile
): {
  boardUuid: string;
  schematicUuid: string;
  pageUuid: string;
  pcbUuid: string;
} {
  assert(
    profile.boards.length === 1 &&
      profile.schematics.length === 1 &&
      profile.sheets.length === 1 &&
      profile.pcbs.length === 1,
    "SINGLE_BOARD_PROFILE_REQUIRED"
  );

  return {
    boardUuid: profile.boards[0]!,
    schematicUuid: profile.schematics[0]!.uuid,
    pageUuid: profile.sheets[0]!.uuid,
    pcbUuid: profile.pcbs[0]!.uuid,
  };
}

export async function inspectProjectFormat(
  adapter: LcedaCliAdapter,
  input: string
): Promise<FormatEvidence> {
  const project = resolveProject(input);
  const tree = scanTree(project.directory);

  const profile = readProjectProfile(
    project.manifestPath
  );

  const streams: FormatEvidence["streams"] = [];
  const auxiliaryFilesNotNativelyValidated: string[] = [];

  const schIds: string[] = [];
  const pcbIds: string[] = [];

  for (const entry of tree.entries) {
    if (entry.kind !== "file") continue;

    if (entry.path === project.manifestName) {
      continue;
    }

    if (!/\.(esch2|epcb2)$/i.test(entry.path)) {
      auxiliaryFilesNotNativelyValidated.push(
        entry.path
      );

      continue;
    }

    const file = checkedRegular(
      join(project.directory, entry.path)
    );

    const isSch = /\.esch2$/i.test(file);

    const data = new TextDecoder(
      "utf-8",
      { fatal: true }
    ).decode(readFileSync(file));

    const blocks = parseEprj3Stream(data);

    const docType = isSch ? "SCH_PAGE" : "PCB";

    const documentUuids = [
      ...new Set(
        blocks
          .filter((b) => b.header.docType === docType)
          .map((b) => documentId(b.header.uuid))
      ),
    ].sort(compareText);

    assert(
      documentUuids.length > 0,
      "PRIMARY_DOCUMENT_HEAD_MISSING:" + entry.path
    );

    if (isSch) schIds.push(...documentUuids);
    else pcbIds.push(...documentUuids);

    const validation = await validateEprj3StreamStrict(
      adapter,
      file
    );

    streams.push({
      relativePath: entry.path,
      documentUuids,
      ...validation,
    });
  }

  assert.deepEqual(
    schIds.sort(compareText),
    profile.sheets.map((s) => s.uuid).sort(compareText),
    "SCH_PROFILE_STREAM_MISMATCH"
  );

  assert.deepEqual(
    pcbIds.sort(compareText),
    profile.pcbs.map((p) => p.uuid).sort(compareText),
    "PCB_PROFILE_STREAM_MISMATCH"
  );

  assert.deepEqual(
    scanTree(project.directory),
    tree,
    "FORMAT_VALIDATION_CHANGED_PROJECT"
  );

  assert.equal(
    1 +
      streams.length +
      auxiliaryFilesNotNativelyValidated.length,

    tree.fileCount,

    "STRICT_FORMAT_PARTITION_INCOMPLETE"
  );

  return {
    manifestPassed: true,
    profile,
    streams,
    auxiliaryFilesNotNativelyValidated,
    schemaScope: "folder-manifest-and-sch-pcb-streams",
    passed:
      streams.length > 0 &&
      streams.every(
        (s) => s.passed === true && s.mode !== "failed"
      ),
  };
}

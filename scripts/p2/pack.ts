import assert from "node:assert/strict";

import {
  lstatSync,
  readFileSync,
} from "node:fs";

import {
  join,
  relative,
} from "node:path";

import {
  crc32,
} from "node:zlib";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  checkedDirectory,
  checkedRegular,
  sha256,
  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

import {
  CALLBACKS,
  ENTRY,
  EXTENSION_UUID,
  EXTENSION_VERSION,
  makeManifest,
} from "../../extensions/veriboard-companion/manifest.ts";

const SOURCE = join(
  ROOT,
  "extensions",
  "veriboard-companion",
  ENTRY
);

const MAX_ENTRY = 256 * 1024;

const MAX_ARCHIVE = 512 * 1024;

const DOS_DATE = 33;

export const ARCHIVE_ENTRIES = [
  "extension.json",
  ENTRY,
] as const;

function u16(value: number): Buffer {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return bytes;
}

function u32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

export function lintEntry(source: string): void {
  assert(
    source.length > 0 &&
      Buffer.byteLength(source) <= MAX_ENTRY,
    "P2_ENTRY_SIZE"
  );

  assert(
    !/\b(?:import|export|require|eval|Function|globalThis|window|document|navigator|fetch|WebSocket|XMLHttpRequest|URL|URLSearchParams|process|module|Buffer|structuredClone)\b/
      .test(source),
    "P2_FORBIDDEN_GLOBAL"
  );

  assert(
    !/(?:sys_ClientUrl|sys_FileSystem|sys_HeaderMenu|sys_RightClickMenu|sys_WebSocket|sys_Window|sys_IFrame)/
      .test(source),
    "P2_EXTERNAL_INTERACTION"
  );

  const allowed = new Set([
    "dmt_SelectControl.getCurrentDocumentInfo",
    "dmt_Project.getCurrentProjectInfo",
    "dmt_Schematic.getAllSchematicPagesInfo",
    "dmt_Pcb.getAllPcbsInfo",

    "sch_PrimitiveComponent.getAll",
    "pcb_PrimitiveComponent.getAll",
    "pcb_PrimitiveComponent.getAllPinsByPrimitiveId",

    "pcb_Net.getAllNetsName",
    "pcb_Net.getAllPrimitivesByNet",

    "sch_SelectControl.clearSelected",
    "pcb_SelectControl.clearSelected",

    "sch_SelectControl.doSelectPrimitives",
    "pcb_SelectControl.doCrossProbeSelect",

    "sch_SelectControl.getAllSelectedPrimitives_PrimitiveId",
    "pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId",

    "dmt_EditorControl.zoomToSelectedPrimitives",

    "sys_Dialog.showInputDialog",
    "sys_Dialog.showInformationMessage",
    "sys_Message.showToastMessage",
  ]);

  const remaining = source.replace(
    /\beda\s*\.\s*([A-Za-z0-9_]+)\s*\.\s*([A-Za-z0-9_]+)\s*(?=\()/g,
    (_match, group: string, method: string) => {
      assert(
        allowed.has(group + "." + method),
        "P2_EDA_API_NOT_ALLOWED"
      );

      return "approvedCall";
    }
  );

  assert(
    !/\beda\b/.test(remaining),
    "P2_DYNAMIC_EDA_ACCESS"
  );

  assert(
    !/\.\s*(?:save|done|modify|remove|delete|create|toAsync|setState_[A-Za-z0-9_]+)\s*\(/
      .test(source),
    "P2_MUTATING_API"
  );

  assert(
    !/\b(?:constructor|__proto__)\b/.test(source),
    "P2_DYNAMIC_EXECUTION"
  );

  for (const callback of CALLBACKS) {
    assert.equal(
      [...source.matchAll(
        new RegExp(
          "^async function " + callback +
            "\\(\\)\\s*\\{",
          "gm"
        )
      )].length,
      1,
      "P2_CALLBACK_DECLARATION"
    );
  }

  const AsyncFunction =
    Object.getPrototypeOf(async function () {})
      .constructor;

  new AsyncFunction(
    "sandbox",
    "with (sandbox) {\n" + source + "\n}"
  );
}

export function sourceText(): string {
  const file = checkedRegular(SOURCE);
  const stat = lstatSync(file);

  assert(
    stat.size > 0 &&
      stat.size <= MAX_ENTRY,
    "P2_ENTRY_SIZE"
  );

  const text = new TextDecoder(
    "utf-8",
    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(readFileSync(file))
    .replaceAll("\r\n", "\n");

  assert(
    !text.includes("\r") &&
      !text.startsWith("\uFEFF"),
    "P2_SOURCE_ENCODING"
  );

  lintEntry(text);

  return text;
}

export function manifestText(): string {
  const manifest = makeManifest();

  assert.match(
    manifest.name,
    /^[a-z0-9-]{5,30}$/
  );

  assert.match(
    manifest.uuid,
    /^[a-z0-9]{32}$/
  );

  assert.equal(manifest.uuid, EXTENSION_UUID);

  assert(
    !manifest.uuid.startsWith("builtin") &&
      !/^0+$/.test(manifest.uuid)
  );

  assert.equal(
    manifest.version,
    EXTENSION_VERSION
  );

  assert.equal(manifest.entry, ENTRY);

  assert.equal(manifest.engines.eda, "^4.1.0");

  assert.deepEqual(
    Object.keys(manifest.headerMenus).sort(),
    ["pcb", "schematic"]
  );

  const ids = new Set<string>();
  const callbacks = new Set<string>();

  for (const groups of Object.values(
    manifest.headerMenus
  )) {
    assert.equal(groups.length, 1);

    for (const group of groups) {
      assert(!ids.has(group.id));
      ids.add(group.id);

      assert(group.title.trim());

      for (const item of group.menuItems) {
        assert(!ids.has(item.id));
        ids.add(item.id);

        assert(item.title.trim());

        assert(
          /^[A-Za-z][A-Za-z0-9]*$/
            .test(item.registerFn)
        );

        assert(
          CALLBACKS.includes(item.registerFn)
        );

        callbacks.add(item.registerFn);
      }
    }
  }

  assert.equal(ids.size, 10);

  assert.deepEqual(
    [...callbacks].sort(),
    [...CALLBACKS].sort()
  );

  return JSON.stringify(manifest, null, 2) + "\n";
}

function entries() {
  return [
    {
      name: ARCHIVE_ENTRIES[0],
      data: Buffer.from(manifestText(), "utf8"),
    },
    {
      name: ARCHIVE_ENTRIES[1],
      data: Buffer.from(sourceText(), "utf8"),
    },
  ];
}

export function buildArchive(): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];

  let offset = 0;

  const files = entries();

  for (const file of files) {
    const name = Buffer.from(file.name, "ascii");
    const data = file.data;
    const checksum = crc32(data);

    assert(
      data.length > 0 &&
        data.length <= MAX_ENTRY
    );

    const local = Buffer.concat([
      u32(0x04034b50),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(DOS_DATE),
      u32(checksum),
      u32(data.length),
      u32(data.length),
      u16(name.length),
      u16(0),
      name,
      data,
    ]);

    const record = Buffer.concat([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(DOS_DATE),
      u32(checksum),
      u32(data.length),
      u32(data.length),
      u16(name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      name,
    ]);

    locals.push(local);
    central.push(record);

    offset += local.length;
  }

  const directory = Buffer.concat(central);

  const archive = Buffer.concat([
    ...locals,

    directory,

    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(files.length),
    u16(files.length),
    u32(directory.length),
    u32(offset),
    u16(0),
  ]);

  assert(archive.length <= MAX_ARCHIVE);

  return archive;
}

export function inspectArchive(archive: Buffer) {
  assert(
    Buffer.isBuffer(archive) &&
      archive.length >= 22 &&
      archive.length <= MAX_ARCHIVE,
    "P2_ARCHIVE_SIZE"
  );

  const expected = entries();

  const eocd = archive.length - 22;

  const r16 = (offset: number) =>
    archive.readUInt16LE(offset);

  const r32 = (offset: number) =>
    archive.readUInt32LE(offset);

  assert.equal(r32(eocd), 0x06054b50);

  assert.equal(r16(eocd + 4), 0);
  assert.equal(r16(eocd + 6), 0);
  assert.equal(r16(eocd + 8), 2);
  assert.equal(r16(eocd + 10), 2);
  assert.equal(r16(eocd + 20), 0);

  const directorySize = r32(eocd + 12);
  const directoryOffset = r32(eocd + 16);

  assert.equal(
    directoryOffset + directorySize,
    eocd,
    "P2_CENTRAL_BOUNDARY"
  );

  let local = 0;
  let central = directoryOffset;

  const extracted = new Map<string, Buffer>();

  for (const file of expected) {
    assert(
      local + 30 <= directoryOffset &&
        central + 46 <= eocd,
      "P2_TRUNCATED_HEADER"
    );

    assert.equal(r32(local), 0x04034b50);

    assert.equal(r16(local + 4), 20);
    assert.equal(r16(local + 6), 0);
    assert.equal(r16(local + 8), 0);
    assert.equal(r16(local + 10), 0);
    assert.equal(r16(local + 12), DOS_DATE);

    const checksum = r32(local + 14);
    const length = r32(local + 18);
    const nameLength = r16(local + 26);

    assert.equal(r32(local + 22), length);

    assert.equal(r16(local + 28), 0);

    assert(
      length > 0 &&
        length <= MAX_ENTRY &&
        length === file.data.length
    );

    const name = Buffer.from(file.name, "ascii");

    assert.equal(nameLength, name.length);

    assert(
      archive.subarray(
        local + 30,
        local + 30 + nameLength
      ).equals(name),
      "P2_LOCAL_NAME"
    );

    const start = local + 30 + nameLength;

    assert(start + length <= directoryOffset);

    const data = archive.subarray(
      start,
      start + length
    );

    assert.equal(
      crc32(data),
      checksum,
      "P2_LOCAL_CRC"
    );

    assert(
      data.equals(file.data),
      "P2_PACKAGED_SOURCE_DRIFT"
    );

    assert.equal(r32(central), 0x02014b50);
    assert.equal(r16(central + 4), 20);
    assert.equal(r16(central + 6), 20);
    assert.equal(r16(central + 8), 0);
    assert.equal(r16(central + 10), 0);
    assert.equal(r16(central + 12), 0);
    assert.equal(r16(central + 14), DOS_DATE);

    assert.equal(r32(central + 16), checksum);
    assert.equal(r32(central + 20), length);
    assert.equal(r32(central + 24), length);
    assert.equal(r16(central + 28), name.length);

    for (const shift of [30, 32, 34, 36]) {
      assert.equal(r16(central + shift), 0);
    }

    assert.equal(r32(central + 38), 0);
    assert.equal(r32(central + 42), local);

    assert(
      archive.subarray(
        central + 46,
        central + 46 + name.length
      ).equals(name),
      "P2_CENTRAL_NAME"
    );

    assert(!extracted.has(file.name));

    extracted.set(file.name, Buffer.from(data));

    local = start + length;
    central += 46 + name.length;
  }

  assert.equal(local, directoryOffset);
  assert.equal(central, eocd);

  const manifest = extracted
    .get("extension.json")!
    .toString("utf8");

  assert.deepEqual(
    JSON.parse(manifest),
    makeManifest()
  );

  const source = extracted
    .get(ENTRY)!
    .toString("utf8");

  lintEntry(source);

  return {
    source,
    sha256: sha256(archive),
    bytes: archive.length,
    entrySha256: sha256(source),
    manifestSha256: sha256(manifest),
    files: [...extracted.keys()],
  };
}

export function pack() {
  const first = buildArchive();
  const second = buildArchive();

  assert(
    first.equals(second),
    "P2_NONDETERMINISTIC_ARCHIVE"
  );

  const verified = inspectArchive(first);

  const parent = checkedDirectory(
    join(ROOT, ".cache", "p2", "artifacts"),
    true
  );

  const name =
    "veriboard-companion-" +
    EXTENSION_VERSION +
    "-" +
    verified.sha256.slice(0, 16) +
    ".eext";

  const path = join(parent, name);

  if (!lstatSync(path, { throwIfNoEntry: false })) {
    writePrivate(path, first);
  }

  const persisted = readFileSync(
    checkedRegular(path)
  );

  assert(
    persisted.equals(first),
    "P2_PERSISTED_ARCHIVE_DRIFT"
  );

  const result = inspectArchive(persisted);

  return {
    path,
    source: result.source,

    public: {
      archive: relative(ROOT, path)
        .replaceAll("\\", "/"),

      bytes: result.bytes,
      sha256: result.sha256,
      entrySha256: result.entrySha256,
      manifestSha256: result.manifestSha256,

      files: result.files,

      deterministic: true,
      compressionMethod: "STORE",
      externalInteractionRequired: false,
      guiImportVerified: false,
      headerMenuInteractionVerified: false,
      hardwareRelease: "HOLD",
    },
  };
}

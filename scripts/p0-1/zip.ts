import assert from "node:assert/strict";

import {
  crc32,
  deflateRawSync,
  inflateRawSync,
} from "node:zlib";

import { compareText } from "./common.ts";

export interface ZipEntry {
  name: string;
  bytes: Buffer;
}

const MAX_FILES = 4096;
const MAX_BYTES = 256 * 1024 * 1024;
const MAX_FILE = 64 * 1024 * 1024;

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;

const UTF8 = 0x0800;
const DEFLATE = 8;
const DOS_DATE = 33;

export function validateZipName(name: string): void {
  assert(
    typeof name === "string" &&
      name.length > 0 &&
      name.length <= 1024 &&
      Buffer.byteLength(name, "utf8") <= 4096 &&
      !name.startsWith("/") &&
      !name.endsWith("/") &&
      !name.includes("\\") &&
      !/[:*?"<>|\u0000-\u001f\u007f]/.test(name),
    "ZIP_UNSAFE_NAME"
  );

  for (const part of name.split("/")) {
    assert(
      part.length > 0 &&
        part !== "." &&
        part !== ".." &&
        !/[. ]$/.test(part) &&
        !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(
          part
        ),
      "ZIP_UNSAFE_COMPONENT"
    );
  }
}

function checkUniqueNames(entries: ZipEntry[]): void {
  const seen = new Set<string>();

  for (const entry of entries) {
    validateZipName(entry.name);

    const key = entry.name.normalize("NFC").toLowerCase();

    assert(!seen.has(key), "ZIP_DUPLICATE_NAME");

    seen.add(key);
  }

  for (const name of seen) {
    const parts = name.split("/");

    for (let i = 1; i < parts.length; i++) {
      assert(
        !seen.has(parts.slice(0, i).join("/")),
        "ZIP_FILE_DIRECTORY_CONFLICT"
      );
    }
  }
}

function headers(
  name: string,
  bytes: Buffer,
  compressedSize: number,
  offset: number
) {
  const filename = Buffer.from(name, "utf8");

  const local = Buffer.alloc(30);

  local.writeUInt32LE(LOCAL_SIGNATURE, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(UTF8, 6);
  local.writeUInt16LE(DEFLATE, 8);
  local.writeUInt16LE(0, 10);
  local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc32(bytes), 14);
  local.writeUInt32LE(compressedSize, 18);
  local.writeUInt32LE(bytes.length, 22);
  local.writeUInt16LE(filename.length, 26);
  local.writeUInt16LE(0, 28);

  const central = Buffer.alloc(46);

  central.writeUInt32LE(CENTRAL_SIGNATURE, 0);
  central.writeUInt16LE(20, 4);

  local.copy(central, 6, 4, 30);

  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(offset, 42);

  return {
    local: Buffer.concat([local, filename]),
    central: Buffer.concat([central, filename]),
  };
}

function endRecord(
  count: number,
  centralSize: number,
  centralOffset: number
): Buffer {
  const end = Buffer.alloc(22);

  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralOffset, 16);
  end.writeUInt16LE(0, 20);

  return end;
}

export function encodeZip(
  original: readonly ZipEntry[]
): Buffer {
  const entries = [...original].sort(
    (a, b) => compareText(a.name, b.name)
  );

  assert(
    entries.length > 0 && entries.length <= MAX_FILES,
    "ZIP_FILE_COUNT_OUT_OF_RANGE"
  );

  checkUniqueNames(entries);

  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];

  let offset = 0;
  let total = 0;

  for (const entry of entries) {
    assert(Buffer.isBuffer(entry.bytes));

    assert(
      entry.bytes.length <= MAX_FILE,
      "ZIP_FILE_TOO_LARGE"
    );

    total += entry.bytes.length;

    assert(total <= MAX_BYTES, "ZIP_TOTAL_TOO_LARGE");

    const compressed = deflateRawSync(entry.bytes, {
      level: 9,
    });

    const header = headers(
      entry.name,
      entry.bytes,
      compressed.length,
      offset
    );

    locals.push(header.local, compressed);
    centrals.push(header.central);

    offset += header.local.length + compressed.length;

    assert(offset <= MAX_BYTES, "ZIP_OFFSET_OUT_OF_RANGE");
  }

  const central = Buffer.concat(centrals);

  const result = Buffer.concat([
    ...locals,
    central,
    endRecord(entries.length, central.length, offset),
  ]);

  assert(result.length <= MAX_BYTES, "ZIP_TOO_LARGE");

  return result;
}

/**
 * Decoder for the canonical ZIP profile generated above.
 * It intentionally does not accept arbitrary ZIP variants.
 */
export function decodeZip(zip: Buffer): ZipEntry[] {
  assert(
    zip.length >= 22 && zip.length <= MAX_BYTES,
    "ZIP_SIZE_INVALID"
  );

  const end = zip.subarray(zip.length - 22);

  assert.equal(
    end.readUInt32LE(0),
    END_SIGNATURE,
    "ZIP_END_SIGNATURE"
  );

  const count = end.readUInt16LE(10);
  const centralSize = end.readUInt32LE(12);
  const centralOffset = end.readUInt32LE(16);

  assert(
    count > 0 && count <= MAX_FILES,
    "ZIP_COUNT_INVALID"
  );

  assert.equal(
    centralOffset + centralSize + 22,
    zip.length,
    "ZIP_CENTRAL_BOUNDARY"
  );

  assert(
    end.equals(
      endRecord(count, centralSize, centralOffset)
    ),
    "ZIP_END_RECORD_NONCANONICAL"
  );

  const entries: ZipEntry[] = [];
  const expectedCentral: Buffer[] = [];

  let offset = 0;
  let total = 0;
  let previous = "";

  const decoder = new TextDecoder("utf-8", {
    fatal: true,
  });

  for (let i = 0; i < count; i++) {
    assert(
      offset + 30 <= centralOffset,
      "ZIP_TRUNCATED_LOCAL_HEADER"
    );

    assert.equal(
      zip.readUInt32LE(offset),
      LOCAL_SIGNATURE,
      "ZIP_LOCAL_SIGNATURE"
    );

    const compressedSize = zip.readUInt32LE(offset + 18);
    const size = zip.readUInt32LE(offset + 22);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);

    assert.equal(extraLength, 0, "ZIP_EXTRA_FIELD");

    assert(
      nameLength > 0 && nameLength <= 4096,
      "ZIP_NAME_LENGTH"
    );

    assert(
      size <= MAX_FILE &&
        compressedSize <= MAX_BYTES,
      "ZIP_ENTRY_SIZE"
    );

    total += size;

    assert(
      total <= MAX_BYTES,
      "ZIP_DECOMPRESSED_LIMIT"
    );

    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength;
    const dataEnd = dataStart + compressedSize;

    assert(
      dataEnd <= centralOffset,
      "ZIP_ENTRY_BOUNDARY"
    );

    const nameBytes = zip.subarray(nameStart, dataStart);

    const name = decoder.decode(nameBytes);

    assert(
      Buffer.from(name, "utf8").equals(nameBytes),
      "ZIP_NAME_ENCODING"
    );

    validateZipName(name);

    assert(
      i === 0 || compareText(previous, name) < 0,
      "ZIP_ENTRY_ORDER"
    );

    previous = name;

    const data = inflateRawSync(
      zip.subarray(dataStart, dataEnd),
      {
        maxOutputLength: Math.max(1, size),
      }
    );

    assert.equal(
      data.length,
      size,
      "ZIP_UNCOMPRESSED_SIZE"
    );

    const expected = headers(
      name,
      data,
      compressedSize,
      offset
    );

    assert(
      zip.subarray(offset, dataStart).equals(
        expected.local
      ),
      "ZIP_LOCAL_HEADER_OR_CRC_MISMATCH"
    );

    expectedCentral.push(expected.central);

    entries.push({
      name,
      bytes: data,
    });

    offset = dataEnd;
  }

  assert.equal(
    offset,
    centralOffset,
    "ZIP_LOCAL_REGION_MISMATCH"
  );

  assert(
    Buffer.concat(expectedCentral).equals(
      zip.subarray(centralOffset, zip.length - 22)
    ),
    "ZIP_CENTRAL_DIRECTORY_MISMATCH"
  );

  checkUniqueNames(entries);

  return entries;
}

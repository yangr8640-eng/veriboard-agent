import assert from "node:assert/strict";

import {
  crc32,

  inflateRawSync,
} from "node:zlib";

import {
  assertSegment,
} from "../../../project-workspace/src/tree.ts";

const MAX_ZIP = 32 * 1024 * 1024;

const MAX_ENTRY = 16 * 1024 * 1024;

const MAX_TOTAL = 64 * 1024 * 1024;

const MAX_ENTRIES = 256;

const MAX_RATIO = 250;

function requireRange(
  start: number,

  length: number,

  limit: number
): void {
  assert(
    Number.isSafeInteger(start) &&
      Number.isSafeInteger(length) &&
      start >= 0 &&
      length >= 0 &&
      start <= limit &&
      length <= limit - start,

    "SMT_ZIP_RANGE"
  );
}

export function readGerberZip(
  input: Uint8Array
): ReadonlyMap<string, Buffer> {
  assert(
    input instanceof Uint8Array &&
      input.length >= 22 &&
      input.length <= MAX_ZIP,

    "SMT_ZIP_SIZE"
  );

  const bytes = Buffer.from(input);

  function u16(at: number): number {
    requireRange(at, 2, bytes.length);

    return bytes.readUInt16LE(at);
  }

  function u32(at: number): number {
    requireRange(at, 4, bytes.length);

    return bytes.readUInt32LE(at);
  }

  let end = -1;

  const first = Math.max(
    0,

    bytes.length - 65557
  );

  for (
    let i = bytes.length - 22;
    i >= first;
    i--
  ) {
    if (
      u32(i) === 0x06054b50 &&
      i + 22 + u16(i + 20) === bytes.length
    ) {
      assert.equal(
        end,

        -1,

        "SMT_ZIP_AMBIGUOUS_EOCD"
      );

      end = i;
    }
  }

  assert(end >= 0, "SMT_ZIP_EOCD");

  const count = u16(end + 10);

  const centralSize = u32(end + 12);

  const centralStart = u32(end + 16);

  assert(
    u16(end + 4) === 0 &&
      u16(end + 6) === 0 &&

      u16(end + 8) === count &&

      count > 0 &&
      count <= MAX_ENTRIES &&

      centralStart + centralSize === end,

    "SMT_ZIP_DIRECTORY"
  );

  const result = new Map<string, Buffer>();

  const names = new Set<string>();

  const spans: Array<{
    start: number;
    end: number;
  }> = [];

  let cursor = centralStart;

  let total = 0;

  for (let i = 0; i < count; i++) {
    requireRange(cursor, 46, end);

    assert.equal(
      u32(cursor),

      0x02014b50,

      "SMT_ZIP_CENTRAL_SIGNATURE"
    );

    const flags = u16(cursor + 8);

    const method = u16(cursor + 10);

    const checksum = u32(cursor + 16);

    const compressed = u32(cursor + 20);

    const size = u32(cursor + 24);

    const nameSize = u16(cursor + 28);

    const extraSize = u16(cursor + 30);

    const commentSize = u16(cursor + 32);

    const disk = u16(cursor + 34);

    const attrs = u32(cursor + 38);

    const offset = u32(cursor + 42);

    assert(
      (flags === 0 || flags === 0x800) &&

      (method === 0 || method === 8) &&

      disk === 0 &&

      nameSize > 0 &&
      nameSize <= 512 &&

      size > 0 &&
      size <= MAX_ENTRY &&

      compressed > 0 &&
      compressed <= MAX_ZIP &&

      size <= compressed * MAX_RATIO,

      "SMT_ZIP_UNSUPPORTED_OR_LIMIT"
    );

    const kind = (attrs >>> 16) & 0xf000;

    assert(
      (kind === 0 || kind === 0x8000) &&
        (attrs & 0x10) === 0,

      "SMT_ZIP_NON_REGULAR_ENTRY"
    );

    total += size;

    assert(
      total <= MAX_TOTAL,

      "SMT_ZIP_TOTAL_LIMIT"
    );

    const next =
      cursor + 46 +
      nameSize + extraSize + commentSize;

    requireRange(
      cursor,

      next - cursor,

      end
    );

    const nameBytes = bytes.subarray(
      cursor + 46,

      cursor + 46 + nameSize
    );

    if (flags === 0) {
      assert(
        nameBytes.every((b) => b < 128),

        "SMT_ZIP_FILENAME_ENCODING"
      );
    }

    const name = new TextDecoder(
      "utf-8",

      {
        fatal: true,

        ignoreBOM: true,
      }
    ).decode(nameBytes);

    assert(
      !name.includes("\uFEFF") &&
        !/[\u202a-\u202e\u2066-\u2069]/u
          .test(name),

      "SMT_ZIP_FILENAME_INVALID"
    );

    assertSegment(name);

    const key =
      name.normalize("NFC").toLowerCase();

    assert(
      !names.has(key),

      "SMT_ZIP_DUPLICATE_NAME"
    );

    names.add(key);

    requireRange(
      offset,

      30,

      centralStart
    );

    assert(
      u32(offset) === 0x04034b50 &&

      u16(offset + 6) === flags &&

      u16(offset + 8) === method &&

      u32(offset + 14) === checksum &&

      u32(offset + 18) === compressed &&

      u32(offset + 22) === size &&

      u16(offset + 26) === nameSize,

      "SMT_ZIP_LOCAL_HEADER_CONFLICT"
    );

    const localExtra =
      u16(offset + 28);

    const dataStart =
      offset + 30 + nameSize + localExtra;

    requireRange(
      offset,

      dataStart - offset,

      centralStart
    );

    assert(
      bytes.subarray(
        offset + 30,

        offset + 30 + nameSize
      ).equals(nameBytes),

      "SMT_ZIP_LOCAL_NAME_CONFLICT"
    );

    requireRange(
      dataStart,

      compressed,

      centralStart
    );

    const dataEnd =
      dataStart + compressed;

    spans.push({
      start: offset,

      end: dataEnd,
    });

    const source = bytes.subarray(
      dataStart,

      dataEnd
    );

    let output: Buffer;

    if (method === 0) {
      assert.equal(
        compressed,

        size,

        "SMT_ZIP_STORED_SIZE"
      );

      output = Buffer.from(source);
    } else {
      try {
        const decoded = inflateRawSync(
          source,

          {
            maxOutputLength: size,

            info: true,
          }
        ) as unknown as {
          buffer: Buffer;

          engine: {
            bytesWritten: number;
          };
        };

        assert.equal(
          decoded.engine.bytesWritten,

          compressed,

          "SMT_ZIP_TRAILING_DEFLATE_DATA"
        );

        output = decoded.buffer;
      } catch {
        throw new Error(
          "SMT_ZIP_DEFLATE_INVALID"
        );
      }
    }

    assert.equal(
      output.length,

      size,

      "SMT_ZIP_SIZE_MISMATCH"
    );

    assert.equal(
      crc32(output) >>> 0,

      checksum,

      "SMT_ZIP_CRC_MISMATCH"
    );

    result.set(name, output);

    cursor = next;
  }

  assert.equal(
    cursor,

    end,

    "SMT_ZIP_DIRECTORY_TRAILING_BYTES"
  );

  spans.sort((a, b) => a.start - b.start);

  let expected = 0;

  for (const span of spans) {
    assert.equal(
      span.start,

      expected,

      "SMT_ZIP_OVERLAP_OR_GAP"
    );

    expected = span.end;
  }

  assert.equal(
    expected,

    centralStart,

    "SMT_ZIP_LOCAL_DIRECTORY_GAP"
  );

  return result;
}

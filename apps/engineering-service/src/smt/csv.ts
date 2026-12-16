import assert from "node:assert/strict";

import {
  normalizeAngle,

  validRef,

  type BomItem,
  type CplItem,
} from "./types.ts";

const MAX_BYTES =
  8 * 1024 * 1024;

const MAX_ROWS = 20_000;

const MAX_FIELD = 16_384;

const MAX_PLACEMENTS = 50_000;

export const BOM_HEADER = Object.freeze([
  "No.",
  "Quantity",
  "Comment",
  "Designator",
  "Footprint",
  "Value",
  "Manufacturer Part",
  "Manufacturer",
  "Supplier Part",
  "Supplier",
]);

export const CPL_HEADER = Object.freeze([
  "Designator",
  "Device",
  "Footprint",
  "Mid X",
  "Mid Y",
  "Ref X",
  "Ref Y",
  "Pad X",
  "Pad Y",
  "Pins",
  "Layer",
  "Rotation",
  "SMD",
  "Comment",
  "Value",
  "Type",
  "Supplier",
  "Datasheet",
]);

interface Row {
  line: number;

  cells: string[];
}

/**
 * JLCEDA Pro 制造 TSV 的字节解码边界。
 *
 * 支持：
 *   UTF-8，无 BOM 或单个 EF BB BF
 *   UTF-16LE，必须具有单个 FF FE
 *
 * 所有资源限制均针对原始输入字节。
 * 不改写源 Buffer，不规范化文本，不改变制造文件摘要。
 */
function decodeText(
  bytes: Uint8Array
): string {
  assert(
    bytes instanceof Uint8Array &&
      bytes.byteLength > 0 &&
      bytes.byteLength <= MAX_BYTES,

    "SMT_TSV_SIZE"
  );

  const b0 = bytes[0];
  const b1 = bytes[1];
  const b2 = bytes[2];
  const b3 = bytes[3];

  const utf32le =
    b0 === 0xff &&
    b1 === 0xfe &&
    b2 === 0x00 &&
    b3 === 0x00;

  const utf32be =
    b0 === 0x00 &&
    b1 === 0x00 &&
    b2 === 0xfe &&
    b3 === 0xff;

  const utf16be =
    b0 === 0xfe &&
    b1 === 0xff;

  assert(
    !utf32le &&
      !utf32be &&
      !utf16be,

    "SMT_TSV_UNSUPPORTED_BOM"
  );

  const utf16le =
    b0 === 0xff &&
    b1 === 0xfe;

  const utf8Bom =
    b0 === 0xef &&
    b1 === 0xbb &&
    b2 === 0xbf;

  const offset = utf16le
    ? 2
    : utf8Bom
      ? 3
      : 0;

  assert(
    bytes.byteLength > offset,

    "SMT_TSV_EMPTY"
  );

  const payload = bytes.subarray(offset);

  if (utf16le) {
    assert.equal(
      payload.byteLength % 2,

      0,

      "SMT_TSV_UTF16LE_LENGTH"
    );
  }

  let text: string;

  try {
    /*
     * BOM 已由上方明确消费一次。
     *
     * ignoreBOM:true 让解码器保留后续 U+FEFF，
     * 以便识别重复 BOM 和字段内嵌入 BOM。
     */
    const decoder = new TextDecoder(
      utf16le ? "utf-16le" : "utf-8",

      {
        fatal: true,

        ignoreBOM: true,
      }
    );

    text = decoder.decode(payload);
  } catch {
    throw new Error(
      utf16le
        ? "SMT_TSV_UTF16LE"
        : "SMT_TSV_UTF8"
    );
  }

  assert(
    text.length > 0,

    "SMT_TSV_EMPTY"
  );

  // Unicode 模式下，合法代理对作为完整代码点处理。
  assert(
    !/[\uD800-\uDFFF]/u.test(text),

    utf16le
      ? "SMT_TSV_UTF16LE"
      : "SMT_TSV_UTF8"
  );

  assert(
    !/[\uFEFF\uFFFE]/u.test(text),

    "SMT_TSV_EMBEDDED_BOM"
  );

  /*
   * 必须检查解码后的字符。
   * UTF-16LE ASCII 字符的高位零字节本身合法。
   */
  assert(
    !text.includes("\u0000"),

    "SMT_TSV_NUL"
  );

  return text;
}

/**
 * JLCEDA Pro TSV 方言。
 *
 * 支持双引号字段、双写引号、
 * 引号内制表符和换行、UTF-8、带 BOM 的 UTF-16LE、LF/CRLF。
 */
export function parseTsv(
  bytes: Uint8Array,

  header: readonly string[]
): Row[] {
  const text = decodeText(bytes);

  assert(
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/
      .test(text),

    "SMT_TSV_CONTROL_CHARACTER"
  );

  const rows: Row[] = [];

  let state:
    | "START"
    | "PLAIN"
    | "QUOTED"
    | "CLOSED" = "START";

  let line = 1;
  let start = 1;

  let field = "";
  let cells: string[] = [];

  function pushField(): void {
    assert(
      cells.length < header.length,

      "SMT_TSV_TOO_MANY_COLUMNS"
    );

    cells.push(field);

    field = "";
  }

  function pushRow(): void {
    pushField();

    assert.equal(
      cells.length,

      header.length,

      "SMT_TSV_COLUMN_COUNT"
    );

    assert(
      rows.length <= MAX_ROWS,

      "SMT_TSV_ROW_LIMIT"
    );

    rows.push({
      line: start,

      cells,
    });

    cells = [];
  }

  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;

    if (state === "QUOTED") {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          state = "CLOSED";
        }
      } else if (c === "\r") {
        assert.equal(
          text[i + 1],

          "\n",

          "SMT_TSV_BARE_CR"
        );

        field += "\n";
        line++;
        i++;
      } else {
        field += c;

        if (c === "\n") line++;
      }
    } else if (c === "\t") {
      pushField();

      state = "START";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r") {
        assert.equal(
          text[i + 1],

          "\n",

          "SMT_TSV_BARE_CR"
        );

        i++;
      }

      pushRow();

      state = "START";

      line++;
      start = line;
    } else if (c === '"') {
      assert.equal(
        state,

        "START",

        "SMT_TSV_UNEXPECTED_QUOTE"
      );

      state = "QUOTED";
    } else {
      assert(
        state !== "CLOSED",

        "SMT_TSV_TEXT_AFTER_QUOTE"
      );

      state = "PLAIN";
      field += c;
    }

    assert(
      field.length <= MAX_FIELD,

      "SMT_TSV_FIELD_LIMIT"
    );
  }

  assert(
    state !== "QUOTED",

    "SMT_TSV_UNCLOSED_QUOTE"
  );

  if (
    cells.length ||
    field.length ||
    state === "CLOSED"
  ) {
    pushRow();
  }

  assert(
    rows.length >= 2,

    "SMT_TSV_EMPTY"
  );

  assert.deepEqual(
    rows.shift()!.cells,

    [...header],

    "SMT_TSV_HEADER_MISMATCH"
  );

  return rows;
}

function token(
  value: string,

  max = 512
): string {
  const text = value.trim();

  assert(
    text.length <= max &&
      !/[\u0000-\u001f\u007f]/.test(text),

    "SMT_FIELD_INVALID"
  );

  return text;
}

function positive(
  value: string
): number {
  const v = token(value, 8);

  assert(
    /^[1-9]\d{0,6}$/.test(v),

    "SMT_POSITIVE_INTEGER_REQUIRED"
  );

  return Number(v);
}

function reference(
  value: string
): string {
  const ref = token(value, 64);

  assert(
    validRef(ref),

    "SMT_REFERENCE_INVALID"
  );

  return ref;
}

function millimeters(
  value: string
): number {
  const match =
    /^([+-]?\d{1,6}(?:\.\d{1,8})?)mm$/
      .exec(value.trim());

  assert(
    match,

    "SMT_CPL_MM_REQUIRED"
  );

  const n = Number(match[1]);

  assert(
    Number.isFinite(n) &&
      Math.abs(n) <= 100_000,

    "SMT_CPL_POSITION_INVALID"
  );

  return n;
}

function degrees(
  value: string
): number {
  const s = value.trim();

  assert(
    /^[+-]?\d{1,3}(?:\.\d{1,8})?$/
      .test(s),

    "SMT_CPL_ROTATION_INVALID"
  );

  const n = Number(s);

  assert(
    Math.abs(n) <= 360,

    "SMT_CPL_ROTATION_RANGE"
  );

  return normalizeAngle(n);
}

export function parseBom(
  bytes: Uint8Array
): BomItem[] {
  let total = 0;

  return parseTsv(
    bytes,

    BOM_HEADER
  ).map(({ line, cells: c }) => {
    positive(c[0]!);

    const refs = c[3]!
      .split(",")
      .map(reference);

    total += refs.length;

    assert(
      total <= MAX_PLACEMENTS,

      "SMT_BOM_PLACEMENT_LIMIT"
    );

    return {
      line,

      quantity: positive(c[1]!),

      refs,

      footprint: token(c[4]!),

      value: token(c[5]!),

      mpn: token(c[6]!),

      lcsc: token(c[8]!, 64)
        .toUpperCase(),

      supplier: token(c[9]!, 128),
    };
  });
}

export function parseCpl(
  bytes: Uint8Array
): CplItem[] {
  return parseTsv(
    bytes,

    CPL_HEADER
  ).map(({ line, cells: c }) => {
    const layer = token(c[10]!);

    const smd = token(c[12]!);

    assert(
      layer === "T" ||
        layer === "B",

      "SMT_CPL_LAYER_INVALID"
    );

    assert(
      smd === "Yes" ||
        smd === "No",

      "SMT_CPL_SMD_INVALID"
    );

    return {
      line,

      ref: reference(c[0]!),

      device: token(c[1]!),

      footprint: token(c[2]!),

      mid: {
        x: millimeters(c[3]!),
        y: millimeters(c[4]!),
      },

      origin: {
        x: millimeters(c[5]!),
        y: millimeters(c[6]!),
      },

      pad: {
        x: millimeters(c[7]!),
        y: millimeters(c[8]!),
      },

      pins: positive(c[9]!),

      layer,

      rotation: degrees(c[11]!),

      smd: smd === "Yes",
    };
  });
}

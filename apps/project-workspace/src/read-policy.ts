import assert from "node:assert/strict";

import {
  sha256,
  type TreeDifference,
} from "./tree.ts";

import type {
  LcedaEnvelope,
} from "../../../packages/jlc-adapter/src/index.ts";

export type ReadClass =
  | "STRICT"
  | "SCHEMA_ONLY"
  | "DANGLING_DIAGNOSTIC"
  | "REJECTED";

type Data = Record<string, unknown>;

function record(v: unknown): Data | null {
  return v !== null &&
    typeof v === "object" &&
    !Array.isArray(v)
    ? v as Data
    : null;
}

function count(v: unknown): v is number {
  return (
    typeof v === "number" &&
    Number.isSafeInteger(v) &&
    v >= 0
  );
}

const DANGLING = new Set([
  "REF_DANGLING",
  "LINE_GROUP_DANGLING",
]);

export function inspectValidationPayload(
  result: LcedaEnvelope<unknown>
) {
  const p = result.ok === true
    ? record(result.value)
    : null;

  const summary = record(p?.summary);
  const reported = summary?.error;

  const problems =
    p?.problems === undefined &&
    reported === 0
      ? []
      : p?.problems;

  const errors: Data[] = [];

  let malformed = false;

  if (Array.isArray(problems)) {
    for (const value of problems) {
      const problem = record(value);

      if (
        !problem ||
        typeof problem.severity !== "string"
      ) {
        malformed = true;
        continue;
      }

      if (problem.severity === "error") {
        errors.push(problem);
      } else if (
        !["warning", "warn", "info"].includes(
          problem.severity
        )
      ) {
        malformed = true;
      }
    }
  } else {
    malformed = true;
  }

  const references: string[] = [];

  const categories = new Map<string, number>();

  let schemaRequired = 0;
  let otherErrors = 0;

  for (const problem of errors) {
    const code = problem.code;

    if (
      typeof code !== "string" ||
      !/^[A-Z0-9_]{1,100}$/.test(code)
    ) {
      malformed = true;
      continue;
    }

    categories.set(
      code,
      (categories.get(code) ?? 0) + 1
    );

    if (code === "SCHEMA_REQUIRED") {
      if (
        typeof problem.docType !== "string" ||
        typeof problem.type !== "string" ||
        typeof problem.field !== "string" ||
        !problem.field
      ) {
        malformed = true;
      }

      schemaRequired++;

      continue;
    }

    if (DANGLING.has(code)) {
      if (
        typeof problem.docType !== "string" ||
        typeof problem.type !== "string"
      ) {
        malformed = true;
      }

      references.push(
        JSON.stringify([
          code,

          problem.docType ?? null,
          problem.type ?? null,
          problem.field ?? null,
          problem.id ?? null,
        ])
      );

      continue;
    }

    otherErrors++;
  }

  const complete =
    !malformed &&
    count(reported) &&
    reported <= 10_000 &&
    errors.length === reported &&
    (
      (
        p?.ok === true &&
        reported === 0
      ) ||
      (
        p?.ok === false &&
        reported > 0
      )
    );

  return {
    complete,

    reportedErrors:
      count(reported) ? reported : null,

    returnedErrors: errors.length,

    schemaRequired,

    danglingCount: references.length,

    danglingSha256: sha256(
      JSON.stringify(references.sort())
    ),

    otherErrors,

    categories: [...categories.entries()]
      .sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0
      ),

    malformed,
  };
}

export function readOnlyFormatDecision(
  strict: LcedaEnvelope<unknown>,

  lenient: LcedaEnvelope<unknown>
) {
  const s = inspectValidationPayload(strict);
  const l = inspectValidationPayload(lenient);

  const reasons: string[] = [];

  if (!s.complete || !l.complete) {
    reasons.push("FORMAT_PROBLEM_LIST_INCOMPLETE");
  }

  if (s.otherErrors || l.otherErrors) {
    reasons.push("UNAPPROVED_FORMAT_ERROR");
  }

  if (l.schemaRequired !== 0) {
    reasons.push("LENIENT_SCHEMA_ERROR");
  }

  if (
    s.danglingCount !== l.danglingCount ||
    s.danglingSha256 !== l.danglingSha256
  ) {
    reasons.push("DANGLING_REFERENCE_SET_MISMATCH");
  }

  let readClass: ReadClass = "REJECTED";

  if (reasons.length === 0) {
    readClass = s.danglingCount > 0
      ? "DANGLING_DIAGNOSTIC"
      : s.schemaRequired > 0
        ? "SCHEMA_ONLY"
        : "STRICT";
  }

  return {
    readClass,
    reasons,

    strict: s,
    lenient: l,

    eligibleForIsolatedObservation:
      readClass !== "REJECTED",

    autoMutationAllowed: false,
  };
}

/**
 * 仅删除 JSON 字符串外的四种合法 JSON 空白。
 *
 * 保留键序、数字词法、反斜杠转义、字符串内容、
 * Unicode 表示以及全部其他可见字符。
 */
function nonWhitespaceTokens(
  bytes: Uint8Array
): Buffer {
  const decoded = new TextDecoder(
    "utf-8",
    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(bytes);

  const parsed: unknown = JSON.parse(decoded);

  assert(
    record(parsed),
    "MANIFEST_ROOT_INVALID"
  );

  const out = Buffer.allocUnsafe(bytes.length);

  let written = 0;

  let quoted = false;
  let escaped = false;

  for (const b of bytes) {
    if (quoted) {
      out[written++] = b;

      if (escaped) {
        escaped = false;
      } else if (b === 0x5c) {
        escaped = true;
      } else if (b === 0x22) {
        quoted = false;
      }

      continue;
    }

    if (b === 0x22) {
      quoted = true;
    }

    if (
      b !== 0x20 &&
      b !== 0x09 &&
      b !== 0x0a &&
      b !== 0x0d
    ) {
      out[written++] = b;
    }
  }

  assert(
    !quoted && !escaped,
    "MANIFEST_STRING_UNTERMINATED"
  );

  return out.subarray(0, written);
}

export function manifestWhitespaceOnly(
  before: Uint8Array,
  after: Uint8Array
): boolean {
  return nonWhitespaceTokens(before)
    .equals(nonWhitespaceTokens(after));
}

export function classifyReadDifference(
  difference: TreeDifference,
  manifestName: string,

  loadManifestPair:
    () => readonly [Uint8Array, Uint8Array]
) {
  if (difference.identical) {
    assert(
      difference.beforeSha256 ===
        difference.afterSha256 &&
      difference.added.length === 0 &&
      difference.removed.length === 0 &&
      difference.modified.length === 0,

      "INCONSISTENT_IDENTICAL_TREE"
    );

    return "IDENTICAL" as const;
  }

  if (
    difference.added.length !== 0 ||
    difference.removed.length !== 0 ||
    difference.modified.length !== 1 ||
    difference.modified[0] !== manifestName
  ) {
    return "FORBIDDEN_CHANGE" as const;
  }

  const [before, after] = loadManifestPair();

  return manifestWhitespaceOnly(before, after)
    ? "MANIFEST_WHITESPACE_ONLY" as const
    : "FORBIDDEN_CHANGE" as const;
}

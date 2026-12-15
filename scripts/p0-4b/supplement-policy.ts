import assert from "node:assert/strict";

import {
  sha256,
  type TreeDifference,
} from "../../apps/project-workspace/src/tree.ts";

import type {
  LcedaEnvelope,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  CANDIDATES,
  type Candidate,
} from "./screen.ts";

export const CATALOG_DIGEST =
  "6c712d62805e7b3755e77628647f6313ad4f186ee31d71fc7590f74f34fca46e";

export const PRIMARY_IDS = Object.freeze([
  "E01",
  "E03",
  "E05",
  "E08",
  "E09",
  "E10",
  "E11",
  "E12",
  "N01",
  "N02",
  "N04",
  "N05",
] as const);

export const DIAGNOSTIC_IDS = Object.freeze([
  "N03",
  "E02",
  "D01",
] as const);

export const TREE_PINS = Object.freeze({
  E01: "bc547acd099c77c54a6d2e2043b8669f36d2aee83c89056ed6743173bd32babb",
  E02: "ad872e8c84c4eff813ddfb2364d6aa61acebfe4245e15986b80374066a6c7486",
  E03: "a496455b0b20d508da76ce789691129eab49a7e79dfc15cd0b34873affbcb401",
  E05: "065fb766018aa10f5341e43b7717c695cc1f0400011607d2c708ec850321a554",
  E08: "f71473450344d883ff247700eed254117913568f103b2bf502ae55cfb600a039",
  E09: "031f74bdc04abeee2c924b0bac9b169dab0069a81a903265bf67f9c72cd7bb14",
  E10: "bd8a1583181239e81efdce598b4449fae8424747b8e41f5367df9e88ee41b38e",
  E11: "46f5f17eca0a92fcfb7c18a7a7f762f2fc79eeb51e8762448ab11c16761ed3fc",
  E12: "b2e0fbb503dd2dabe28c360534030b9aa4e1a688054cf6f68095f2084f1cffe6",

  N01: "f2519fde27760c04eec7402ed649a6792e2269905dc26a7b634ebc0fc60e4d8b",
  N02: "5d696da1040eff77d6701b5e905e36523ed2d206c9aa6fccc14fcfce07ada103",
  N03: "a8100d29f8b19986f0d6cbb334b093a62dd3ec516988dc244d6370bb0f22630b",
  N04: "3775c14ed091eb9aa8b8e20991c95040aec2aa88f1ee2a0caf4b72559005942a",
  N05: "dcbdf1c31560221352aef387d88c385a6a558bb1ae3a03865a79d8c963dc3c29",

  D01: "8351c186cc7b12945bf732a4dc9232813247636efe2ae451d0e072be68661379",
} satisfies Record<Candidate[0], string>);

export function cohortManifest() {
  const primary = new Set<string>(PRIMARY_IDS);

  const rows = CANDIDATES.map(
    ([id, repository, commit, license, manifest]) => ({
      id,

      role: primary.has(id)
        ? "PRIMARY"
        : id === "N03"
          ? "AUXILIARY_DIAGNOSTIC"
          : "NEGATIVE_CONTROL",

      repository,
      commit,
      manifest,

      treeSha256: TREE_PINS[id],

      hardwareSpdx:
        id === "N03" ? null : license,

      nativeSessionPermittedByRole:
        id !== "E02" && id !== "D01",
    })
  );

  assert.equal(rows.length, 15);

  assert.equal(
    rows.filter((r) => r.role === "PRIMARY").length,
    12
  );

  assert.equal(
    new Set(
      rows
        .filter((r) => r.role === "PRIMARY")
        .map((r) => r.repository)
    ).size,
    10
  );

  for (const row of rows) {
    assert.match(row.commit, /^[a-f0-9]{40}$/);

    assert.match(
      row.treeSha256,
      /^[a-f0-9]{64}$/
    );
  }

  assert.equal(
    new Set(rows.map((r) => r.treeSha256)).size,
    rows.length
  );

  return {
    schema: "vb-p04b-cohort-v1",

    purpose:
      "EXTERNAL_PROJECT_APPLICABILITY_SCREENING",

    historicalScreeningDisclosed: true,

    formalAcceptanceProtocolFrozen: false,

    originalQuotaSatisfied: false,

    catalogDigest: CATALOG_DIGEST,

    expectedPrimaryScope: {
      projects: 12,
      repositories: 10,
      pages: 100,
      sampledPages: 36,
      schematics: 14,
      pcbs: 15,
    },

    rows,
  };
}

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

/**
 * 只对已固定完整 Git 身份及整树摘要的普查语料使用。
 * 不产生产品格式通过证据，不产生任何写权限。
 */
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

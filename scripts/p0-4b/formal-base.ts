import assert from "node:assert/strict";

import {
  lstatSync,
  readFileSync,
  readdirSync,
} from "node:fs";

import {
  join,
  basename,
} from "node:path";

import {
  checkedDirectory,
  checkedRegular,
  samePath,
  sha256,
  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

import {
  verifyFrozenBoundary,
} from "../p0-2/run.ts";

import {
  assertP03HoldoutLayout,
} from "../p0-3/run.ts";

import {
  wireEntrypoints,
} from "../p0-1/wire-entrypoints.ts";

import {
  ROOT,
  HERE,
  FROZEN_BASELINE,
  EDITOR,

  jsonBytes,
  loadRegistration,
  parseCanonical,
  repoGit,
  verifyHistory,

  type Protocol,
  type RegistryCase,
} from "./registry.ts";

import {
  selectCases,
  verifyBatch,
  verifyMaterializedCase,
} from "./fetch.ts";

export const FREEZE =
  "75e8dc2ee49f7e59df6c886ceb6101460633520a";

export const PRODUCT =
  "9922c37c724f59e3f6719e63fc000af3eb1acc2d";

export const PIN =
  "152127bb993111dde3fe98ab18cf35b2b2015fdbf158f9a930d20d25d484bcaa";

export const BUNDLE = loadRegistration(PIN);

export const PROTOCOL = BUNDLE.protocol;

export const CASES = BUNDLE.registry.cases;

export const REQUESTS = PROTOCOL.requests;

export const CACHE = join(
  ROOT,
  ".cache",
  "p0-4b"
);

export const FORMAL_PARENT = join(
  CACHE,
  "formal-v1"
);

export const FIRST = join(
  FORMAL_PARENT,
  "first"
);

export const DOCS = join(
  ROOT,
  "docs",
  "p0-4b"
);

export const MAX_JSON = 64 * 1024 * 1024;

export type Request =
  Protocol["requests"][number];

export type Data = Record<string, any>;

export interface Locations {
  ordinary: string;
  auxiliary: string;
  positive: string;
  browser: string;
  studio: string;
}

export interface EffectiveRequest {
  command: "audit" | "verify" | "repair" | "migrate";

  llm: "off";

  dryRun?: boolean;

  planSha256?: string;

  batch?: number;
  outOfStock?: string[];
}

export function obj(
  value: unknown,

  code = "OBJECT_REQUIRED"
): Data {
  assert(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value),

    code
  );

  return value as Data;
}

export function array(
  value: unknown,

  code = "ARRAY_REQUIRED"
): any[] {
  assert(Array.isArray(value), code);

  return value;
}

export function natural(
  value: unknown,

  code = "COUNT_INVALID"
): number {
  assert(
    typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0,

    code
  );

  return value;
}

export function digest(
  value: unknown
): string {
  assert(
    typeof value === "string" &&
      /^[a-f0-9]{64}$/.test(value),

    "DIGEST_INVALID"
  );

  return value;
}

export function uuid(
  value: unknown
): string {
  assert(
    typeof value === "string" &&

      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
        .test(value),

    "RUN_ID_INVALID"
  );

  return value;
}

export function iso(
  value: unknown
): string {
  assert(
    typeof value === "string" &&

      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
        .test(value) &&

      Number.isFinite(Date.parse(value)) &&

      new Date(value).toISOString() === value,

    "TIMESTAMP_INVALID"
  );

  return value;
}

export function indexName(
  index: number
): string {
  assert(
    Number.isSafeInteger(index) &&
      index >= 0 &&
      index < REQUESTS.length,

    "REQUEST_INDEX_INVALID"
  );

  return String(index + 1).padStart(3, "0");
}

export function caseFor(
  request: Request
): RegistryCase {
  const row = CASES.find(
    (item) => item.id === request.caseId
  );

  assert(row, "CASE_NOT_REGISTERED");

  assert.equal(
    row.screen.tree.treeSha256,

    request.sourceTreeSha256
  );

  assert.equal(row.role, request.role);

  return row;
}

export function readBytes(
  path: string,

  maxBytes = MAX_JSON
): Buffer {
  const file = checkedRegular(path);

  const before = lstatSync(
    file,

    { bigint: true }
  );

  assert(
    before.isFile() &&
      before.nlink === 1n &&

      before.size >= 0n &&
      before.size <= BigInt(maxBytes),

    "EVIDENCE_FILE_RESOURCE_LIMIT"
  );

  const bytes = readFileSync(file);

  const after = lstatSync(
    checkedRegular(file),

    { bigint: true }
  );

  assert(
    before.dev === after.dev &&
      before.ino === after.ino &&

      before.size === after.size &&

      before.mtimeNs === after.mtimeNs &&
      before.ctimeNs === after.ctimeNs &&

      after.nlink === 1n &&

      BigInt(bytes.length) === before.size,

    "EVIDENCE_FILE_CHANGED_DURING_READ"
  );

  return bytes;
}

export function readJson<T = Data>(
  path: string
): T {
  return parseCanonical<T>(
    readBytes(path)
  );
}

export function readExistingJson(
  path: string
): Data {
  const bytes = readBytes(
    path,

    128 * 1024 * 1024
  );

  const text = new TextDecoder(
    "utf-8",

    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(bytes);

  return obj(JSON.parse(text));
}

export function put(
  directory: string,

  name: string,

  value: unknown
): string {
  const bytes = jsonBytes(value);

  const path = join(
    checkedDirectory(directory),

    name
  );

  writePrivate(path, bytes);

  assert(
    readBytes(path).equals(bytes),

    "EVIDENCE_WRITE_DRIFT"
  );

  return sha256(bytes);
}

export function hashJson(
  value: unknown
): string {
  return sha256(jsonBytes(value));
}

export function safeCode(
  error: unknown
): string {
  const message = error instanceof Error
    ? error.message
    : "";

  return (
    /^([A-Z][A-Z0-9_]{2,120})(?=[:\r\n]|$)/
      .exec(message)?.[1] ??

    "FORMAL_EXECUTION_FAILURE"
  );
}

export function requireLayout(
  directory: string,

  expected: readonly string[]
): void {
  assert.deepEqual(
    readdirSync(
      checkedDirectory(directory)
    ).sort(),

    [...expected].sort(),

    "EVIDENCE_DIRECTORY_LAYOUT_MISMATCH"
  );
}

export function uniqueChild(
  directory: string,

  pattern: RegExp
): string {
  const parent =
    checkedDirectory(directory);

  const names = readdirSync(parent)
    .filter((name) => pattern.test(name));

  assert.equal(
    names.length,
    1,

    "UNIQUE_CHILD_REQUIRED"
  );

  return checkedDirectory(
    join(parent, names[0]!)
  );
}

export function validateLocations(
  value: Locations
): Locations {
  assert.deepEqual(
    Object.keys(value).sort(),

    [
      "auxiliary",
      "browser",
      "ordinary",
      "positive",
      "studio",
    ]
  );

  for (const name of [
    value.ordinary,
    value.auxiliary,
  ]) {
    assert.match(
      name,

      /^batch-[A-Za-z0-9]{6}$/
    );
  }

  assert.notEqual(
    value.ordinary,

    value.auxiliary
  );

  assert.match(
    value.positive,

    /^run-[A-Za-z0-9]{6}$/
  );

  for (const name of [
    value.browser,
    value.studio,
  ]) {
    assert.match(
      name,

      /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/
    );
  }

  return value;
}

export function parseLocations(
  args: readonly string[]
): Locations {
  assert.equal(
    args.length,
    5,

    "FIVE_EVIDENCE_LOCATIONS_REQUIRED"
  );

  return validateLocations({
    ordinary: args[0]!,

    auxiliary: args[1]!,

    positive: args[2]!,

    browser: args[3]!,

    studio: args[4]!,
  });
}

export function batchFor(
  locations: Locations,

  row: RegistryCase
): string {
  validateLocations(locations);

  return checkedDirectory(
    join(
      CACHE,

      "originals",

      row.role === "AUXILIARY_DIAGNOSTIC"
        ? locations.auxiliary
        : locations.ordinary
    )
  );
}

export function verifySource(
  locations: Locations,

  row: RegistryCase
) {
  return verifyMaterializedCase(
    batchFor(locations, row),

    row
  );
}

export function verifyPopulation(
  locations: Locations
) {
  validateLocations(locations);

  const ordinary = selectCases(
    BUNDLE.registry,

    []
  );

  const auxiliary = selectCases(
    BUNDLE.registry,

    ["N03"]
  );

  const results = [
    ...verifyBatch(
      batchFor(locations, ordinary[0]!),

      ordinary,

      PIN
    ),

    ...verifyBatch(
      batchFor(locations, auxiliary[0]!),

      auxiliary,

      PIN
    ),
  ];

  assert.equal(results.length, 15);

  const files = results.reduce(
    (sum, item) =>
      sum + item.fileCount,

    0
  );

  const bytes = results.reduce(
    (sum, item) =>
      sum + item.totalBytes,

    0
  );

  assert.equal(files, 186);

  assert.equal(bytes, 289429156);

  assert.equal(
    new Set(
      results.map((r) => r.id)
    ).size,

    15
  );

  return {
    projects: results.length,

    files,

    bytes,

    treesSha256: hashJson(
      results.map((r) => [
        r.id,

        r.treeSha256,
      ])
    ),
  };
}

export function requestOptions(
  request: Request,

  previousPlanSha256: string | null = null
): EffectiveRequest {
  assert.equal(request.llm, "off");

  const common = {
    llm: "off" as const,
  };

  switch (request.action) {
    case "audit":
      return {
        command: "audit",
        ...common,
      };

    case "verify":
      return {
        command: "verify",
        ...common,
      };

    case "repair-dry-run":
      return {
        command: "repair",
        ...common,

        dryRun: true,
      };

    case "repair-apply": {
      const approval = request.approval;

      assert(approval);

      assert.equal(
        approval.priorRequestId,

        request.caseId + "/repair-dry-run"
      );

      return {
        command: "repair",

        ...common,

        dryRun: false,

        planSha256: digest(
          previousPlanSha256 ??

          approval.rejectionChallengeSha256
        ),
      };
    }

    case "migrate":
      assert.equal(request.batch, 100);

      assert.deepEqual(
        request.outOfStock,

        []
      );

      assert.equal(
        request.envelopePolicy,

        "OMIT_UNPROVEN_EXTERNAL_ENVELOPE"
      );

      return {
        command: "migrate",

        ...common,

        dryRun: true,

        batch: 100,

        outOfStock: [],
      };

    default:
      throw new Error("UNREGISTERED_ACTION");
  }
}

export function issuedPlan(
  result: Data
): string | null {
  if (
    result.plan == null &&
    result.planSha256 == null
  ) return null;

  const plan = obj(
    result.plan,

    "ISSUED_PLAN_INVALID"
  );

  const hash = digest(
    plan.planSha256
  );

  assert.equal(
    result.planSha256,

    hash,

    "ISSUED_PLAN_HASH_CONFLICT"
  );

  assert.equal(
    plan.binding?.sourceTreeSha256,

    result.originalTreeSha256,

    "ISSUED_PLAN_SOURCE_CONFLICT"
  );

  return hash;
}

export const RUNNER_FILES = [
  "formal-base.ts",
  "formal-oracle.ts",
  "formal-wire.ts",
  "formal-controls.ts",
  "acceptance.ts",
  "verify-evidence.ts",
  "acceptance.test.ts",
  "run.ts",
] as const;

export function runnerDigest(): string {
  return hashJson(
    RUNNER_FILES.map(
      (name) => [
        name,

        sha256(
          readBytes(
            join(HERE, name)
          )
        ),
      ]
    )
  );
}

export function boundary() {
  assert.equal(
    Number(process.versions.node.split(".")[0]),

    PROTOCOL.editor.referenceNodeMajor,

    "NODE_24_REQUIRED"
  );

  for (const [actual, expected] of [
    [
      process.env.VB_P04B_PROTOCOL_COMMIT,

      FREEZE,
    ],

    [
      process.env.VB_P04B_REGISTRATION_SHA256,

      PIN,
    ],
  ]) {
    if (actual !== undefined) {
      assert.equal(
        actual,

        expected,

        "EXTERNAL_ANCHOR_MISMATCH"
      );
    }
  }

  const history = verifyHistory(
    FREEZE,

    PIN
  );

  assert.equal(
    history.frozenFileCount,

    24
  );

  assert.equal(
    history.productChangesAtFreeze,

    0
  );

  const parent = repoGit(
    "show",

    "-s",

    "--format=%P",

    PRODUCT
  ).toString("ascii").trim();

  assert.equal(
    parent,

    FREEZE,

    "PRODUCT_PARENT_CHANGED"
  );

  repoGit(
    "merge-base",

    "--is-ancestor",

    PRODUCT,

    "HEAD"
  );

  const protectedPaths = [
    "apps",

    "packages",

    "fixtures",

    "benchmarks/stress-3c/src",

    "scripts/3c",

    "scripts/p0-1",

    "scripts/p0-2",

    "scripts/p0-3",

    "scripts/verify-llm-cache.ts",

    "package.json",

    "scripts/p0-4b/service-applicability.test.ts",

    "scripts/p0-4b/studio-applicability.test.ts",
  ];

  const changes = repoGit(
    "diff",

    "--no-renames",

    "--name-only",

    "-z",

    PRODUCT,

    "--",

    ...protectedPaths
  );

  assert.equal(
    changes.length,

    0,

    "PRODUCT_OR_FROZEN_FILES_CHANGED"
  );

  const extras = repoGit(
    "ls-files",

    "--others",

    "--exclude-standard",

    "-z",

    "--",

    "apps",

    "packages",

    "scripts/p0-3"
  );

  assert.equal(
    extras.length,

    0,

    "UNTRACKED_PRODUCT_CODE"
  );

  assert.deepEqual(
    wireEntrypoints(false),

    []
  );

  const current = verifyFrozenBoundary();

  assertP03HoldoutLayout(
    current.holdoutCacheCount
  );

  assert.deepEqual(
    current,

    {
      ...FROZEN_BASELINE,

      holdoutCacheCount:
        current.holdoutCacheCount,
    },

    "HISTORICAL_BOUNDARY_CHANGED"
  );

  assert.equal(
    PROTOCOL.editor.version,

    EDITOR
  );

  assert.equal(
    PROTOCOL.execution.requestTimeoutMs,

    1_800_000
  );

  assert.equal(REQUESTS.length, 75);

  return {
    freezeCommit: FREEZE,

    productCommit: PRODUCT,

    registrationSha256: PIN,

    registrySha256:
      BUNDLE.registration.registry.sha256,

    protocolSha256:
      BUNDLE.registration.protocol.sha256,

    frozenFileCount: history.frozenFileCount,

    runnerSha256: runnerDigest(),

    publicCacheCount:
      current.publicCacheCount,

    holdoutCacheCount:
      current.holdoutCacheCount,
  };
}

export function assertPublicText(
  text: string
): void {
  const normalized = text
    .replaceAll("\\\\", "\\")
    .replaceAll("\\", "/");

  assert(
    !/(?:[A-Za-z]:\/(?:Users|Documents and Settings|ceda-pro)\/|\/(?:Users|home)\/[^/\s]+\/|file:\/{3})/i
      .test(normalized),

    "PRIVATE_ABSOLUTE_PATH"
  );

  assert(
    !/(?:#boot=[A-Za-z0-9_-]{30,}|Bearer\s+[A-Za-z0-9_.-]{20,}|sk-[A-Za-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i
      .test(text),

    "PRIVATE_CREDENTIAL_PATTERN"
  );

  const actualRoot = ROOT
    .replaceAll("\\", "/")
    .replace(/\/$/, "");

  if (actualRoot.length > 5) {
    assert(
      !normalized.toLowerCase()
        .includes(actualRoot.toLowerCase()),

      "PRIVATE_WORKSPACE_PATH"
    );
  }
}

export function privacyGate() {
  const changed = repoGit(
    "diff",

    "--name-only",

    "--no-renames",

    "-z",

    PRODUCT,

    "--",

    "scripts/p0-4b",

    "docs/p0-4b",

    ".github/workflows/p0-4b.yml",

    "README.md"
  );

  const untracked = repoGit(
    "ls-files",

    "--others",

    "--exclude-standard",

    "-z",

    "--",

    "scripts/p0-4b",

    "docs/p0-4b",

    ".github/workflows/p0-4b.yml"
  );

  const paths = new Set([
    ...changed.toString("utf8").split("\0"),

    ...untracked.toString("utf8").split("\0"),
  ].filter(Boolean));

  for (const name of RUNNER_FILES) {
    paths.add("scripts/p0-4b/" + name);
  }

  paths.add(".github/workflows/p0-4b.yml");

  paths.add("README.md");

  for (const name of [
    "PROTOCOL.md",

    "THIRD_PARTY_NOTICES.md",

    "ACCEPTANCE.md",

    "evidence-v1.json",
  ]) {
    const file = join(DOCS, name);

    if (
      lstatSync(
        file,

        { throwIfNoEntry: false }
      )
    ) {
      paths.add(
        "docs/p0-4b/" + name
      );
    }
  }

  for (const path of paths) {
    assert(
      path === "README.md" ||

      path === ".github/workflows/p0-4b.yml" ||

      RUNNER_FILES.some(
        (file) =>
          path === "scripts/p0-4b/" + file
      ) ||

      /^docs\/p0-4b\/(?:PROTOCOL\.md|THIRD_PARTY_NOTICES\.md|ACCEPTANCE\.md|evidence-v1\.json)$/
        .test(path),

      "UNREGISTERED_BATCH3_FILE"
    );

    const bytes = readBytes(
      join(ROOT, path),

      16 * 1024 * 1024
    );

    assertPublicText(
      new TextDecoder(
        "utf-8",

        { fatal: true }
      ).decode(bytes)
    );
  }

  return {
    scannedFiles: paths.size,

    privacyHits: 0,

    upstreamDesignRedistributed: false,
  };
}

import assert from "node:assert/strict";

import { createHash } from "node:crypto";

import { readFileSync } from "node:fs";

import { execFileSync } from "node:child_process";

import { join, posix } from "node:path";

import { fileURLToPath } from "node:url";

import {
  assertSegment,
  checkedRegular,
  compareText,
  sha256,

  type TreeEntry,
  type TreeManifest,
} from "../../apps/project-workspace/src/tree.ts";

import {
  CANDIDATES,
  type Candidate,
  type screen,
} from "./screen.ts";

import {
  CATALOG_DIGEST,
  PRIMARY_IDS,
  TREE_PINS,
  cohortManifest,
} from "./supplement-policy.ts";

import {
  COHORT_SHA256,
} from "./probe-compat.ts";

export const BASE_COMMIT =
  "ea766fe10ec8e8236e162820a44399b0b09cad5f";

export const HERE = fileURLToPath(
  new URL("./", import.meta.url)
);

export const ROOT = fileURLToPath(
  new URL("../../", import.meta.url)
);

export const EDITOR =
  "JLCEDA Pro 4.1.128.eafc08c8";

export const STEP_FILES = Object.freeze([
  "cohort-v1.json",
  "frozen-boundary.json",
  "native-screen-v3.ndjson",
  "screen-v2.ndjson",
  "summary.json",
] as const);

export type StepName =
  typeof STEP_FILES[number];

export interface ArtifactPin {
  bytes: number;
  sha256: string;
}

export type ScreeningArtifacts = Record<
  StepName,
  ArtifactPin
>;

export const STEP_LIMITS = Object.freeze({
  "cohort-v1.json": 64 * 1024,

  "frozen-boundary.json": 16 * 1024,

  "native-screen-v3.ndjson":
    32 * 1024 * 1024,

  "screen-v2.ndjson":
    8 * 1024 * 1024,

  "summary.json":
    1024 * 1024,
} satisfies Record<StepName, number>);

export const FIXED_STEP_PINS = Object.freeze({
  "cohort-v1.json": Object.freeze({
    bytes: 6393,

    sha256:
      "fb86b0f81ba5a1c9443c6df223bf98aae18856632af94257cb98df9ed56d58fe",
  }),

  "frozen-boundary.json": Object.freeze({
    bytes: 309,

    sha256:
      "7d1b59ff49c7a4609dd4d76b1fa64ddcb2b98bc6c03ad971fc7050d887474174",
  }),
});

export interface ScreeningAccounting {
  blockedCalls: number;
  editorCliCalls: number;
  gitReads: number;
}

export interface ScreeningCapture {
  schema: string;

  batchId: string;
  batchName: string;

  unfiltered: boolean;

  setup: ScreeningAccounting;

  logs: Pick<
    ScreeningArtifacts,
    "screen-v2.ndjson" |
    "native-screen-v3.ndjson"
  >;
}

export interface ScreeningSummary
  extends Record<string, unknown> {
  schema: string;

  cohortSha256: string;

  capture: ScreeningCapture;

  requestedIds: string[];

  rows: Array<Record<string, unknown>>;

  accounting: ScreeningAccounting;
}

export const PREFREEZE_REPLACEMENT = {
  id: "E01",

  stage: "BEFORE_FORMAL_PROTOCOL_FREEZE",

  reason: "UPSTREAM_HTTP_404_REPORTED",

  previous: {
    repository: "NewbieXvwu/maze-car",

    commit:
      "e48fac498b3060fb6763bacf0779306994e9035e",

    treeSha256:
      "d835adcd9674ac68608435de564291b078c9acdf2f9cd327c2335b83f9ed8d4e",

    draftRegistrationSha256:
      "dd1fb7399c63e8aa0541f74ba63e09a353ebc341734ff04b21cb39794517aff0",
  },

  replacement: {
    repository:
      "FlipFlopszzz/esp32-weather-station",

    commit:
      "8b122f9518d173171b0f599e234f325c8a0abcff",

    treeSha256:
      "bc547acd099c77c54a6d2e2043b8669f36d2aee83c89056ed6743173bd32babb",
  },

  priorScreeningDisclosed: true,

  replacementPreflightDisclosed: true,

  formalAcceptanceExecutedBeforeReplacement:
    false,

  previousDraftCommitted: false,

  previousDraftExcludedFromFormalAcceptance:
    true,
} as const;

export const FROZEN_BASELINE = Object.freeze({
  verified: true,

  packageSha256:
    "fbb9deb1263f22d4a3154c0c8631db809634e274377293226babcf385dcb9103",

  registrySha256:
    "de9d5cfc7d40b088b96d11c66f5b0be6e4e10c79b20ba0826dd24e14cdaf5793",

  protocol:
    "80b4c946b669e3ec2f58d491c861424c913d4cb2",

  publicCacheCount: 42,
  holdoutCacheCount: 11,
});

export const PRIMARY_SCOPE = Object.freeze({
  projects: 12,
  observed: 12,

  declaredPages: 100,
  activePages: 99,
  sampledPages: 36,
  omittedActivePages: 63,

  tombstones: 1,
  orphanBoards: 1,

  schematics: 14,
  pcbs: 15,
});

export type CaseId = Candidate[0];

export type OfflineRecord =
  ReturnType<typeof screen>;

export type Role =
  | "PRIMARY"
  | "AUXILIARY_DIAGNOSTIC"
  | "NEGATIVE_CONTROL";

export type Level =
  | "L0"
  | "L1"
  | "L2";

type ReadClass =
  | "STRICT"
  | "SCHEMA_ONLY"
  | "DANGLING_DIAGNOSTIC"
  | "MALFORMED_STREAM"
  | "MISSING_STREAMS";

type Status =
  | "BLOCKED"
  | "PARTIAL_SUPPORT"
  | "UNSUPPORTED_DOMAIN";

export const STATUS_EXIT = Object.freeze({
  BLOCKED: 2,
  PARTIAL_SUPPORT: 3,
  UNSUPPORTED_DOMAIN: 5,
});

export interface GitFile {
  path: string;

  mode: "100644" | "100755";

  gitBlobOid: string;
}

export interface ReferencePcb {
  uuid: string;

  boardUuid: string | null;

  copperLayers: number;

  componentCount: number;
  catalogSkuMatchCount: number;

  traceCount: number;
  viaCount: number;

  unsupportedCopper: {
    Pour: number;
    Arc: number;
    Fill: number;
    Region: number;
    Polyline: number;
  };

  drcCount: number;
  ratlineCount: number;

  strict: boolean;

  conductorZMil: Record<string, number>;

  orderBasis:
    | "UNIQUE_NATIVE_Z_INDEX"
    | "NATIVE_ARRAY_DIELECTRIC_COPPER_TIE";

  tiedZIndices: number[];
}

export interface ReferenceSchematic {
  uuid: string;

  sampledPages: string[];
  omittedActivePages: string[];
  tombstonePages: string[];

  fatalError: number;
  errorCount: number;
  warn: number;
  unknown: number;
  drcCount: number;
}

export interface ReferenceFormat {
  path: string;

  readClass:
    | "STRICT"
    | "SCHEMA_ONLY"
    | "DANGLING_DIAGNOSTIC";

  strictErrors: number;
  lenientErrors: number;
  schemaRequired: number;
  danglingCount: number;
  danglingSha256: string;
}

export interface NativeReference {
  readClass: ReadClass;

  declaredPages: number;
  activePages: number | null;

  orphanBoardUuids: string[];

  formats: ReferenceFormat[];

  schematics: ReferenceSchematic[];
  pcbs: ReferencePcb[];
}

export interface RegistryCase {
  id: CaseId;

  role: Role;

  hardwareSpdx: string | null;

  licenseEvidencePaths: string[];

  screen: OfflineRecord;

  gitFiles: GitFile[];

  reference: NativeReference;
}

export interface Registry {
  schema: "vb-p04b-registry-v1";

  preProductCommit: string;

  cohortSha256: string;

  catalogDigest: string;

  screeningArtifacts: ScreeningArtifacts;

  screeningSummary: ScreeningSummary;

  upstreamDesignRedistributed: false;

  screeningPreviouslyObserved: true;

  originalQuotaSatisfied: false;

  cases: RegistryCase[];
}

export function roleOf(id: CaseId): Role {
  return PRIMARY_IDS.some((v) => v === id)
    ? "PRIMARY"
    : id === "N03"
      ? "AUXILIARY_DIAGNOSTIC"
      : "NEGATIVE_CONTROL";
}

const LICENSE_PATHS: Record<
  CaseId,
  readonly string[]
> = {
  E01: [
    "LICENSE",
    "README.md",
  ],

  E02: [
    "hardware/LICENSE-CERN-OHL-S-2.0.txt",
    "hardware/README.md",
  ],

  E03: [
    "LICENSE",
    "README.md",
    "hardware/pcb/README.md",
  ],

  E05: [
    "hardware/main-v1.0b/LICENSE-HARDWARE",
    "hardware/main-v1.0b/README.md",
  ],

  E08: [
    "LICENSE",
    "hardware/README.md",
  ],

  E09: [
    "LICENSE",
    "README.md",
  ],

  E10: [
    "LICENSE",
    "README.md",
  ],

  E11: [
    "LICENSE",
    "README.md",
  ],

  E12: [
    "LICENSE",
    "README.md",
  ],

  N01: [
    "LICENSING.txt",
    "projects/Moonlight/HARDWARE-NOTICE.txt",
    "projects/Moonlight/LICENSE-HARDWARE.txt",
  ],

  N02: [
    "LICENSE-HARDWARE",
    "README.md",
  ],

  N03: [
    "LICENSE",
    "README.md",
    "README.zh-CN.md",
  ],

  N04: [
    "LICENSE",
    "readme.md",
  ],

  N05: [
    "LICENSE",
    "README.md",
  ],

  D01: [
    "LICENSE",
    "README.md",
    "hardware/README.md",
  ],
};

export function licensePaths(
  id: CaseId
): string[] {
  return [...LICENSE_PATHS[id]];
}

interface Expectation {
  level: Level;
  readClass: ReadClass;
  inspection: Status;

  schDrc: readonly number[];
  pcbDrc: readonly number[];
  ratlines: readonly number[];
}

export const EXPECTED = {
  E01: {
    level: "L1",
    readClass: "DANGLING_DIAGNOSTIC",
    inspection: "BLOCKED",

    schDrc: [2],
    pcbDrc: [1],
    ratlines: [0],
  },

  E02: {
    level: "L0",
    readClass: "MALFORMED_STREAM",
    inspection: "UNSUPPORTED_DOMAIN",

    schDrc: [],
    pcbDrc: [],
    ratlines: [],
  },

  E03: {
    level: "L1",
    readClass: "SCHEMA_ONLY",
    inspection: "BLOCKED",

    schDrc: [302],
    pcbDrc: [0],
    ratlines: [0],
  },

  E05: {
    level: "L1",
    readClass: "DANGLING_DIAGNOSTIC",
    inspection: "BLOCKED",

    schDrc: [55],
    pcbDrc: [1],
    ratlines: [0],
  },

  E08: {
    level: "L1",
    readClass: "SCHEMA_ONLY",
    inspection: "PARTIAL_SUPPORT",

    schDrc: [0],
    pcbDrc: [0],
    ratlines: [0],
  },

  E09: {
    level: "L1",
    readClass: "SCHEMA_ONLY",
    inspection: "BLOCKED",

    schDrc: [0, 1],
    pcbDrc: [173, 308, 0, 172],
    ratlines: [126, 0, 0, 126],
  },

  E10: {
    level: "L1",
    readClass: "DANGLING_DIAGNOSTIC",
    inspection: "BLOCKED",

    schDrc: [210],
    pcbDrc: [1064],
    ratlines: [0],
  },

  E11: {
    level: "L1",
    readClass: "DANGLING_DIAGNOSTIC",
    inspection: "BLOCKED",

    schDrc: [156],
    pcbDrc: [53],
    ratlines: [0],
  },

  E12: {
    level: "L1",
    readClass: "SCHEMA_ONLY",
    inspection: "BLOCKED",

    schDrc: [9],
    pcbDrc: [],
    ratlines: [],
  },

  N01: {
    level: "L1",
    readClass: "SCHEMA_ONLY",
    inspection: "BLOCKED",

    schDrc: [1, 1],
    pcbDrc: [0, 0],
    ratlines: [0, 0],
  },

  N02: {
    level: "L2",
    readClass: "STRICT",
    inspection: "BLOCKED",

    schDrc: [4],
    pcbDrc: [4],
    ratlines: [2],
  },

  N03: {
    level: "L1",
    readClass: "DANGLING_DIAGNOSTIC",
    inspection: "BLOCKED",

    schDrc: [1],
    pcbDrc: [0],
    ratlines: [0],
  },

  N04: {
    level: "L1",
    readClass: "DANGLING_DIAGNOSTIC",
    inspection: "BLOCKED",

    schDrc: [2],
    pcbDrc: [1],
    ratlines: [0],
  },

  N05: {
    level: "L1",
    readClass: "SCHEMA_ONLY",
    inspection: "BLOCKED",

    schDrc: [1],
    pcbDrc: [0],
    ratlines: [0],
  },

  D01: {
    level: "L0",
    readClass: "MISSING_STREAMS",
    inspection: "UNSUPPORTED_DOMAIN",

    schDrc: [],
    pcbDrc: [],
    ratlines: [],
  },
} as const satisfies Record<CaseId, Expectation>;

export function jsonBytes(
  value: unknown
): Buffer {
  const encoded = JSON.stringify(
    value,
    null,
    2
  );

  assert(
    typeof encoded === "string",

    "NON_JSON_REGISTRATION_VALUE"
  );

  return Buffer.from(
    encoded + "\n",
    "utf8"
  );
}

export function parseCanonical<T>(
  bytes: Buffer
): T {
  const value = JSON.parse(
    new TextDecoder(
      "utf-8",
      {
        fatal: true,
        ignoreBOM: true,
      }
    ).decode(bytes)
  ) as T;

  assert(
    jsonBytes(value).equals(bytes),

    "NONCANONICAL_REGISTRATION_BYTES"
  );

  return value;
}

export function artifactPin(
  bytes: Uint8Array
): ArtifactPin {
  return {
    bytes: bytes.length,

    sha256: sha256(bytes),
  };
}

export function verifyArtifactPins(
  pins: ScreeningArtifacts
): void {
  assert(
    pins &&
      typeof pins === "object" &&
      !Array.isArray(pins),

    "INVALID_STEP_C_ARTIFACT_MAP"
  );

  assert.deepEqual(
    Object.keys(pins).sort(),

    [...STEP_FILES].sort(),

    "STEP_C_ARTIFACT_SET_CHANGED"
  );

  for (const name of STEP_FILES) {
    const pin = pins[name];

    assert(
      pin &&
        typeof pin === "object" &&
        !Array.isArray(pin),

      "STEP_C_PIN_INVALID:" + name
    );

    assert.deepEqual(
      Object.keys(pin).sort(),

      ["bytes", "sha256"],

      "STEP_C_PIN_SHAPE_INVALID:" + name
    );

    const size = natural(pin.bytes);

    assert(
      size > 0 &&
        size <= STEP_LIMITS[name],

      "STEP_C_RESOURCE_LIMIT:" + name
    );

    hash64(pin.sha256);
  }

  assert.equal(
    COHORT_SHA256,

    FIXED_STEP_PINS["cohort-v1.json"].sha256,

    "COHORT_CONSTANT_DRIFT"
  );

  for (const name of [
    "cohort-v1.json",
    "frozen-boundary.json",
  ] as const) {
    assert.deepEqual(
      pins[name],

      FIXED_STEP_PINS[name],

      "STEP_C_FIXED_PIN_CHANGED:" + name
    );
  }
}

export function verifyStepBytes(
  name: StepName,

  bytes: Buffer,

  pins: ScreeningArtifacts
): void {
  verifyArtifactPins(pins);

  assert(
    STEP_FILES.includes(name),

    "UNREGISTERED_STEP_C_ARTIFACT"
  );

  const pin = pins[name];

  assert.equal(
    bytes.length,

    pin.bytes,

    "STEP_C_SIZE_CHANGED:" + name
  );

  assert.equal(
    sha256(bytes),

    pin.sha256,

    "STEP_C_DIGEST_CHANGED:" + name
  );
}

function checkedAccounting(
  value: ScreeningAccounting
): ScreeningAccounting {
  assert(
    value &&
      typeof value === "object" &&
      !Array.isArray(value),

    "STEP_C_ACCOUNTING_INVALID"
  );

  assert.equal(
    value.blockedCalls,
    0,

    "STEP_C_BLOCKED_RUNTIME_CALL"
  );

  return {
    blockedCalls: 0,

    editorCliCalls:
      natural(value.editorCliCalls),

    gitReads:
      natural(value.gitReads),
  };
}

export function verifyScreeningHeader(
  summary: ScreeningSummary,

  pins: ScreeningArtifacts,

  expectedBatchName?: string
): void {
  verifyArtifactPins(pins);

  assert(
    summary &&
      typeof summary === "object" &&
      !Array.isArray(summary),

    "STEP_C_SUMMARY_INVALID"
  );

  const capture = summary.capture;

  assert(
    capture &&
      typeof capture === "object" &&
      !Array.isArray(capture),

    "STEP_C_CAPTURE_MISSING"
  );

  assert.match(
    capture.batchId,

    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,

    "STEP_C_BATCH_ID_INVALID"
  );

  assert.match(
    capture.batchName,

    /^supplement-[A-Za-z0-9]{6}$/,

    "STEP_C_BATCH_NAME_INVALID"
  );

  if (expectedBatchName !== undefined) {
    assert.equal(
      capture.batchName,

      expectedBatchName,

      "STEP_C_BATCH_DIRECTORY_MISMATCH"
    );
  }

  assert.equal(
    capture.unfiltered,
    true,

    "STEP_C_UNFILTERED_RUN_REQUIRED"
  );

  assert.deepEqual(
    capture.logs,

    {
      "screen-v2.ndjson":
        pins["screen-v2.ndjson"],

      "native-screen-v3.ndjson":
        pins["native-screen-v3.ndjson"],
    },

    "STEP_C_CAPTURE_LOG_MISMATCH"
  );

  assert(
    Array.isArray(summary.rows) &&
      summary.rows.length ===
        CANDIDATES.length,

    "STEP_C_SUMMARY_ROW_COUNT"
  );

  const setup = checkedAccounting(
    capture.setup
  );

  const accounting = checkedAccounting(
    summary.accounting
  );

  assert(
    accounting.editorCliCalls >
      setup.editorCliCalls &&

    accounting.gitReads >
      setup.gitReads,

    "STEP_C_ACCOUNTING_EMPTY"
  );

  assert.deepEqual(
    summary,

    {
      schema:
        "vb-p04b-native-supplement-summary-v2",

      cohortSha256: COHORT_SHA256,

      capture: {
        schema: "vb-p04b-capture-v1",

        batchId: capture.batchId,

        batchName: capture.batchName,

        unfiltered: true,

        setup,

        logs: capture.logs,
      },

      requestedIds:
        CANDIDATES.map((c) => c[0]),

      rows: summary.rows,

      fullCohort: true,
      complete: true,
      halted: false,

      allMeasurementsCollected: true,

      expectedPopulationSatisfied: true,

      everySourceProtected: true,

      primaryScope: PRIMARY_SCOPE,

      primaryScopeSatisfied: true,

      auxiliarySatisfied: true,

      negativeSatisfied: true,

      openedHeadlessSessions: 13,

      confirmedClosedSessions: 13,

      accounting,

      modelCalls: 0,

      screeningGatePassed: true,

      originalQuotaSatisfied: false,

      formalAcceptanceExecuted: false,

      hardwareRelease: "HOLD",
    },

    "STEP_C_SUMMARY_GATE_MISMATCH"
  );

  verifyStepBytes(
    "summary.json",

    jsonBytes(summary),

    pins
  );
}

export function safeRelative(
  path: string
): string {
  assert(
    typeof path === "string" &&
      path.length > 0 &&
      path.length <= 4096 &&
      !path.includes("\\"),

    "INVALID_REGISTERED_PATH"
  );

  for (const part of path.split("/")) {
    assertSegment(part);

    assert(
      part.toLowerCase() !== ".git",

      "GIT_METADATA_REJECTED"
    );
  }

  return path;
}

export function gitObjectId(
  kind: "blob" | "tree",

  bytes: Uint8Array
): string {
  return createHash("sha1")
    .update(`${kind} ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

function natural(value: unknown): number {
  assert(
    typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0,

    "INVALID_REGISTRY_INTEGER"
  );

  return value;
}

function hash64(value: unknown): void {
  assert(
    typeof value === "string" &&
      /^[a-f0-9]{64}$/.test(value),

    "INVALID_SHA256"
  );
}

export function verifyTree(
  tree: TreeManifest,

  expectedSha256: string
): void {
  assert.equal(tree.schema, "veriboard-tree-v1");

  assert(
    Array.isArray(tree.entries) &&
      tree.entries.length > 0 &&
      tree.entries.length <= 4096,

    "INVALID_TREE_SIZE"
  );

  let files = 0;
  let directories = 0;
  let total = 0;

  const kinds = new Map<string, string>();
  const aliases = new Set<string>();

  let previous: string | undefined;

  const canonical: TreeEntry[] = [];

  for (const entry of tree.entries) {
    const path = safeRelative(entry.path);

    const key =
      path.normalize("NFC").toLowerCase();

    assert(
      !aliases.has(key),

      "TREE_PATH_COLLISION"
    );

    assert(
      previous === undefined ||
        compareText(previous, path) < 0,

      "TREE_PATH_ORDER"
    );

    const parent = posix.dirname(path);

    assert(
      parent === "." ||
        kinds.get(parent) === "directory",

      "TREE_PARENT_MISSING"
    );

    previous = path;
    aliases.add(key);
    kinds.set(path, entry.kind);

    if (entry.kind === "directory") {
      directories++;

      canonical.push({
        path,
        kind: "directory",
      });
    } else {
      assert.equal(
        entry.kind,
        "file",

        "UNSUPPORTED_TREE_ENTRY"
      );

      const bytes = natural(entry.bytes);

      assert(
        bytes <= 160 * 1024 * 1024,

        "TREE_FILE_LIMIT"
      );

      hash64(entry.sha256);

      total += bytes;
      files++;

      canonical.push({
        path,
        kind: "file",
        bytes,
        sha256: entry.sha256,
      });
    }
  }

  assert(
    Number.isSafeInteger(total) &&
      total <= 256 * 1024 * 1024,

    "TREE_BYTE_LIMIT"
  );

  assert.deepEqual(
    tree.entries,
    canonical,
    "TREE_ENTRY_SHAPE_INVALID"
  );

  const digest = sha256(
    JSON.stringify([
      "veriboard-tree-v1",
      canonical,
    ])
  );

  assert.equal(tree.fileCount, files);
  assert.equal(tree.directoryCount, directories);
  assert.equal(tree.totalBytes, total);

  assert.equal(
    tree.treeSha256,
    digest,
    "TREE_DIGEST_INVALID"
  );

  assert.equal(
    digest,
    expectedSha256,
    "TREE_EXTERNAL_PIN_MISMATCH"
  );
}

/**
 * Git tree 使用 UTF-8 字节排序。
 * 目录名排序时追加 /，实际编码时使用原始名称。
 */
export function rebuildGitTree(
  tree: TreeManifest,

  gitFiles: readonly GitFile[]
): string {
  const filePaths = tree.entries
    .filter((e) => e.kind === "file")
    .map((e) => e.path);

  assert.deepEqual(
    gitFiles.map((f) => f.path),

    filePaths,

    "GIT_FILE_INVENTORY_MISMATCH"
  );

  const blobs = new Map<string, GitFile>();

  for (const item of gitFiles) {
    safeRelative(item.path);

    assert(
      item.mode === "100644" ||
        item.mode === "100755",

      "GIT_MODE_REJECTED"
    );

    assert.match(
      item.gitBlobOid,
      /^[a-f0-9]{40}$/
    );

    assert(
      !blobs.has(item.path),

      "DUPLICATE_GIT_BLOB_PATH"
    );

    assert.deepEqual(
      Object.keys(item).sort(),

      ["gitBlobOid", "mode", "path"]
    );

    blobs.set(item.path, item);
  }

  const children = new Map<
    string,
    TreeEntry[]
  >();

  for (const entry of tree.entries) {
    const parent = posix.dirname(entry.path);

    const rows = children.get(parent) ?? [];

    rows.push(entry);

    children.set(parent, rows);
  }

  function treeOid(directory: string): string {
    const items = (
      children.get(directory) ?? []
    ).map((entry) => {
      const name = posix.basename(entry.path);

      const isDirectory =
        entry.kind === "directory";

      const blob = blobs.get(entry.path);

      const oid = isDirectory
        ? treeOid(entry.path)
        : blob!.gitBlobOid;

      const mode = isDirectory
        ? "40000"
        : blob!.mode;

      return {
        sortKey: Buffer.from(
          name + (isDirectory ? "/" : ""),
          "utf8"
        ),

        encoded: Buffer.concat([
          Buffer.from(
            `${mode} ${name}\0`,
            "utf8"
          ),

          Buffer.from(oid, "hex"),
        ]),
      };
    });

    items.sort(
      (a, b) =>
        Buffer.compare(a.sortKey, b.sortKey)
    );

    return gitObjectId(
      "tree",

      Buffer.concat(
        items.map((item) => item.encoded)
      )
    );
  }

  return treeOid(".");
}

interface SketchEntry {
  id: string;
  uuid: string;
  board: string | null;
  schematicUuid: string | null;
}

export function declaredDocuments(
  screen: OfflineRecord
) {
  const manifest = screen.manifestEvidence as {
    rawProfile: {
      state: string;

      value: {
        folderFormat: boolean;

        tables: Array<{
          name: string;
          count: number;
          entries: SketchEntry[];
        }>;
      };
    };
  };

  assert.equal(
    manifest.rawProfile.state,
    "OBSERVED"
  );

  const raw = manifest.rawProfile.value;

  assert.equal(raw.folderFormat, true);

  function table(name: string) {
    const matches = raw.tables.filter(
      (t) => t.name === name
    );

    assert.equal(matches.length, 1);

    const row = matches[0]!;

    assert(Array.isArray(row.entries));

    assert.equal(
      row.entries.length,
      row.count
    );

    for (const entry of row.entries) {
      assert.equal(entry.id, entry.uuid);

      assert.match(
        entry.uuid,
        /^[A-Za-z0-9_-]{1,128}$/
      );
    }

    return row.entries;
  }

  return {
    boards: table("boards"),
    schematics: table("schematics"),
    sheets: table("sheets"),
    pcbs: table("pcbs"),
  };
}

function verifyReference(
  row: RegistryCase
): void {
  const ref = row.reference;
  const expected = EXPECTED[row.id];

  assert.equal(
    ref.readClass,
    expected.readClass,

    "REFERENCE_READ_CLASS_CHANGED"
  );

  const docs = declaredDocuments(row.screen);

  assert.equal(
    ref.declaredPages,
    docs.sheets.length
  );

  if (row.role === "NEGATIVE_CONTROL") {
    assert.equal(ref.activePages, null);

    assert.deepEqual(ref.formats, []);
    assert.deepEqual(ref.pcbs, []);
    assert.deepEqual(ref.schematics, []);
    assert.deepEqual(ref.orphanBoardUuids, []);

    if (row.id === "E02") {
      assert.equal(ref.declaredPages, 5);

      assert.equal(
        row.screen.streams.length,
        7
      );

      const broken = row.screen.streams.find(
        (s) =>
          s.path ===
            "sch/TraceveilV2/MCU.esch2"
      );

      assert(
        broken &&
          broken.inspection.state === "FAILED" &&

          broken.sha256 ===
            "c8f9a9ee372971ffd89ef863698cb8c86fe7e4611e72550c0f7f381e39ab382e",

        "E02_REGISTERED_NEGATIVE_DRIFT"
      );
    } else {
      assert.equal(row.id, "D01");

      assert.equal(ref.declaredPages, 3);

      assert.equal(docs.pcbs.length, 1);

      assert.equal(
        row.screen.streams.length,
        0,

        "D01_REGISTERED_NEGATIVE_DRIFT"
      );
    }

    return;
  }

  const streams = row.screen.streams
    .map((s) => s.path);

  assert.deepEqual(
    ref.formats.map((s) => s.path),

    streams,

    "REFERENCE_STREAM_SET_CHANGED"
  );

  for (const f of ref.formats) {
    natural(f.strictErrors);
    natural(f.lenientErrors);
    natural(f.schemaRequired);
    natural(f.danglingCount);

    hash64(f.danglingSha256);

    assert(
      f.strictErrors <= 10_000 &&
        f.lenientErrors <= 10_000,

      "REFERENCE_FORMAT_LIMIT"
    );

    if (f.danglingCount === 0) {
      assert.equal(
        f.danglingSha256,

        sha256("[]"),

        "REFERENCE_EMPTY_DANGLING_DIGEST"
      );
    }

    assert.equal(
      f.strictErrors,

      f.schemaRequired + f.danglingCount,

      "REFERENCE_STRICT_ERROR_COUNT"
    );

    assert.equal(
      f.lenientErrors,

      f.danglingCount,

      "REFERENCE_LENIENT_ERROR_COUNT"
    );

    const expectedClass =
      f.danglingCount > 0
        ? "DANGLING_DIAGNOSTIC"
        : f.schemaRequired > 0
          ? "SCHEMA_ONLY"
          : "STRICT";

    assert.equal(f.readClass, expectedClass);
  }

  const dominantClass =
    ref.formats.some((f) => f.danglingCount > 0)
      ? "DANGLING_DIAGNOSTIC"
      : ref.formats.some((f) => f.schemaRequired > 0)
        ? "SCHEMA_ONLY"
        : "STRICT";

  assert.equal(ref.readClass, dominantClass);

  const tombstones = row.id === "E11"
    ? ["d9f4aeba71f7cd8d"]
    : [];

  if (row.id === "E11") {
    const file = row.screen.tree.entries.find(
      (e) =>
        e.path === "sch/SCHEMATIC1_1/P1.esch2"
    );

    assert(
      file?.kind === "file" &&
        file.sha256 ===
          "2a6341425c893de77c44da86d396ce631cc4119e0247619af512e64191dacfa3",

      "TOMBSTONE_FILE_CHANGED"
    );
  }

  assert.equal(
    ref.activePages,

    docs.sheets.length - tombstones.length,

    "REFERENCE_ACTIVE_PAGE_COUNT"
  );

  const referenced = new Set(
    [...docs.schematics, ...docs.pcbs]
      .map((p) => p.board)
      .filter(Boolean)
  );

  assert.deepEqual(
    ref.orphanBoardUuids,

    docs.boards
      .map((b) => b.uuid)
      .filter((id) => !referenced.has(id))
      .sort(),

    "REFERENCE_ORPHAN_BOARD_SET"
  );

  assert.deepEqual(
    ref.schematics.map((s) => s.uuid),

    docs.schematics.map((s) => s.uuid),

    "REFERENCE_SCHEMATIC_IDENTITY"
  );

  for (const sch of ref.schematics) {
    const declared = docs.sheets
      .filter(
        (p) => p.schematicUuid === sch.uuid
      )
      .map((p) => p.uuid)
      .sort();

    const deleted = declared.filter(
      (id) => tombstones.includes(id)
    );

    const active = declared.filter(
      (id) => !tombstones.includes(id)
    );

    const sampled = active.length <= 8
      ? active
      : [
          active[0]!,
          active[Math.floor((active.length - 1) / 2)]!,
          active.at(-1)!,
        ];

    assert.deepEqual(sch.sampledPages, sampled);

    assert.deepEqual(
      sch.omittedActivePages,

      active.filter(
        (id) => !sampled.includes(id)
      )
    );

    assert.deepEqual(
      sch.tombstonePages,
      deleted
    );

    assert.equal(
      natural(sch.drcCount),

      natural(sch.fatalError) +
        natural(sch.errorCount) +
        natural(sch.warn) +
        natural(sch.unknown),

      "REFERENCE_SCH_DRC_INCONSISTENT"
    );
  }

  assert.deepEqual(
    ref.pcbs.map((p) => p.uuid),

    docs.pcbs.map((p) => p.uuid),

    "REFERENCE_PCB_IDENTITY"
  );

  for (let i = 0; i < ref.pcbs.length; i++) {
    const pcb = ref.pcbs[i]!;

    assert.equal(
      pcb.boardUuid,
      docs.pcbs[i]!.board || null
    );

    assert(
      natural(pcb.copperLayers) >= 2
    );

    assert(
      natural(pcb.catalogSkuMatchCount) <=
        natural(pcb.componentCount)
    );

    natural(pcb.traceCount);
    natural(pcb.viaCount);
    natural(pcb.drcCount);
    natural(pcb.ratlineCount);

    assert.equal(
      typeof pcb.strict,
      "boolean"
    );

    if (pcb.drcCount === 0) {
      assert.equal(pcb.strict, true);
    }

    assert.deepEqual(
      Object.keys(pcb.unsupportedCopper).sort(),

      ["Arc", "Fill", "Polyline", "Pour", "Region"]
    );

    for (const n of Object.values(
      pcb.unsupportedCopper
    )) {
      natural(n);
    }

    const z = pcb.conductorZMil;

    assert.equal(
      Object.keys(z).length,
      pcb.copperLayers
    );

    assert(
      Number.isFinite(z["1"]) &&
      Number.isFinite(z["2"]) &&
      z["1"]! < z["2"]!
    );

    for (const value of Object.values(z)) {
      assert(
        Number.isFinite(value) && value >= 0
      );
    }

    assert(
      Array.isArray(pcb.tiedZIndices)
    );

    for (const tie of pcb.tiedZIndices) {
      assert(Number.isSafeInteger(tie));
    }

    assert.equal(
      pcb.orderBasis,

      pcb.tiedZIndices.length > 0
        ? "NATIVE_ARRAY_DIELECTRIC_COPPER_TIE"
        : "UNIQUE_NATIVE_Z_INDEX"
    );
  }

  assert.deepEqual(
    ref.schematics.map((s) => s.drcCount),

    expected.schDrc,

    "REFERENCE_SCH_DRC_CHANGED"
  );

  assert.deepEqual(
    ref.pcbs.map((p) => p.drcCount),

    expected.pcbDrc,

    "REFERENCE_PCB_DRC_CHANGED"
  );

  assert.deepEqual(
    ref.pcbs.map((p) => p.ratlineCount),

    expected.ratlines,

    "REFERENCE_RATLINES_CHANGED"
  );
}

function verifySummaryRow(
  row: RegistryCase,

  summary: Record<string, unknown>
): void {
  const negative =
    row.role === "NEGATIVE_CONTROL";

  const ref = row.reference;

  const scratch = summary.scratch;

  assert(
    negative
      ? scratch === null
      : (
          scratch === "IDENTICAL" ||

          scratch ===
            "MANIFEST_WHITESPACE_ONLY" ||

          scratch ===
            "ECFG_DOCHEAD_TICKET_BACKFILL"
        ),

    "STEP_C_SUMMARY_SCRATCH_INVALID:" + row.id
  );

  const sampled = ref.schematics.reduce(
    (sum, s) =>
      sum + s.sampledPages.length,

    0
  );

  const omitted = ref.schematics.reduce(
    (sum, s) =>
      sum + s.omittedActivePages.length,

    0
  );

  const deleted = ref.schematics.reduce(
    (sum, s) =>
      sum + s.tombstonePages.length,

    0
  );

  if (!negative) {
    assert.equal(
      ref.declaredPages,

      natural(ref.activePages) + deleted,

      "STEP_C_DECLARED_PAGE_MISMATCH"
    );

    assert.equal(
      ref.activePages,

      sampled + omitted,

      "STEP_C_ACTIVE_PAGE_MISMATCH"
    );
  }

  assert.deepEqual(
    summary,

    {
      id: row.id,

      primary: row.role === "PRIMARY",

      status: negative
        ? "NEGATIVE_CONFIRMED"
        : "OBSERVED",

      readClass: ref.readClass,

      pages: sampled,

      declaredPages: ref.declaredPages,

      activePages: ref.activePages,

      omittedActivePages:
        negative ? null : omitted,

      tombstones:
        negative ? null : deleted,

      orphanBoards:
        negative
          ? null
          : ref.orphanBoardUuids.length,

      protectedVerified: true,
      upstreamVerified: true,
      sessionsVerified: true,

      originalChangedBytes: 0,

      modelCalls: 0,

      schematics: ref.schematics.length,
      pcbs: ref.pcbs.length,

      sessions: negative ? 0 : 1,
      closed: negative ? 0 : 1,

      scratch,
    },

    "STEP_C_SUMMARY_ROW_MISMATCH:" + row.id
  );
}

function verifyReplacementE01(
  row: RegistryCase
): void {
  assert.equal(row.id, "E01");

  const source = row.screen.source;

  const replacement =
    PREFREEZE_REPLACEMENT.replacement;

  assert.equal(
    source.repository,
    replacement.repository
  );

  assert.equal(
    source.commit,
    replacement.commit
  );

  assert.equal(
    row.screen.tree.treeSha256,
    replacement.treeSha256
  );

  assert.equal(
    source.manifest,

    "esp32-weather-station/" +
      "esp32-weather-station.eprj3"
  );

  assert.equal(
    source.treeOid,

    "fbca9058f4b1495844741049da8ce2616258a5ce",

    "E01_GIT_TREE_CHANGED"
  );

  assert.equal(row.hardwareSpdx, "MIT");

  assert.equal(row.screen.tree.fileCount, 6);
  assert.equal(row.screen.tree.directoryCount, 4);
  assert.equal(row.screen.tree.totalBytes, 2221199);

  assert.deepEqual(
    row.screen.license.noticeCandidates,

    [
      {
        path: "LICENSE",

        sha256:
          "72f0a61b05e87ef3b4cb3acfa04555370b54a629bebebd5c54b33e3b419f0920",
      },

      {
        path: "README.md",

        sha256:
          "df9e19d810b1aebfebfa3a31798979f0463c2ee9e40d79fe255e4403a766a3d8",
      },
    ],

    "E01_LICENSE_EVIDENCE_CHANGED"
  );

  const docs = declaredDocuments(row.screen);

  assert.deepEqual(
    docs.boards.map((v) => v.uuid),

    ["f536093d619cb40a"]
  );

  const ref = row.reference;

  assert.equal(ref.declaredPages, 1);
  assert.equal(ref.activePages, 1);

  assert.deepEqual(
    ref.formats,

    [
      {
        path: "pcb/PCB1.epcb2",

        readClass: "SCHEMA_ONLY",

        strictErrors: 56,
        lenientErrors: 0,

        schemaRequired: 56,

        danglingCount: 0,

        danglingSha256: sha256("[]"),
      },

      {
        path: "sch/Schematic1/P1.esch2",

        readClass: "DANGLING_DIAGNOSTIC",

        strictErrors: 363,
        lenientErrors: 12,

        schemaRequired: 351,

        danglingCount: 12,

        danglingSha256:
          "179d599dcda3ac92fe0e4c405581a6529f55ed0730a06400617b8da299f24335",
      },
    ],

    "E01_FORMAT_REFERENCE_CHANGED"
  );

  assert.deepEqual(
    ref.schematics,

    [{
      uuid: "410622044e5f0a48",

      sampledPages: ["9ae0713cb1a76b85"],

      omittedActivePages: [],
      tombstonePages: [],

      fatalError: 0,
      errorCount: 0,
      warn: 2,
      unknown: 0,

      drcCount: 2,
    }],

    "E01_SCHEMATIC_REFERENCE_CHANGED"
  );

  assert.equal(ref.pcbs.length, 1);

  const pcb = ref.pcbs[0]!;

  const z = pcb.conductorZMil;

  assert.deepEqual(
    Object.keys(z).sort(),

    ["1", "2"]
  );

  assert(
    Number.isFinite(z["1"]) &&
      Number.isFinite(z["2"]) &&

      Math.abs(z["1"]! - 1.0835) <= 1e-8 &&

      Math.abs(z["2"]! - 61.911) <= 1e-8,

    "E01_CONDUCTOR_Z_CHANGED"
  );

  assert.deepEqual(
    pcb,

    {
      uuid: "b55356acc843df3a",

      boardUuid: "f536093d619cb40a",

      copperLayers: 2,

      componentCount: 35,
      catalogSkuMatchCount: 14,

      traceCount: 331,
      viaCount: 202,

      unsupportedCopper: {
        Pour: 2,
        Arc: 0,
        Fill: 0,
        Region: 0,
        Polyline: 0,
      },

      drcCount: 1,
      ratlineCount: 0,

      strict: false,

      conductorZMil: z,

      orderBasis: "UNIQUE_NATIVE_Z_INDEX",

      tiedZIndices: [],
    },

    "E01_PCB_REFERENCE_CHANGED"
  );
}

export function verifyRegistry(
  registry: Registry
): void {
  assert.equal(
    registry.schema,
    "vb-p04b-registry-v1"
  );

  assert.equal(
    registry.preProductCommit,
    BASE_COMMIT
  );

  assert.equal(
    registry.catalogDigest,
    CATALOG_DIGEST
  );

  assert.equal(
    registry.cohortSha256,
    COHORT_SHA256
  );

  const pins = registry.screeningArtifacts;

  verifyArtifactPins(pins);

  verifyStepBytes(
    "cohort-v1.json",

    jsonBytes(cohortManifest()),

    pins
  );

  verifyStepBytes(
    "frozen-boundary.json",

    jsonBytes(FROZEN_BASELINE),

    pins
  );

  verifyScreeningHeader(
    registry.screeningSummary,

    pins
  );

  assert.equal(
    registry.upstreamDesignRedistributed,
    false
  );

  assert.equal(
    registry.screeningPreviouslyObserved,
    true
  );

  assert.equal(
    registry.originalQuotaSatisfied,
    false
  );

  assert.equal(
    sha256(jsonBytes(cohortManifest())),
    COHORT_SHA256,

    "COHORT_EXTERNAL_PIN_MISMATCH"
  );

  assert.deepEqual(
    registry.cases.map((c) => c.id),

    CANDIDATES.map((c) => c[0]),

    "REGISTRY_CANDIDATE_ORDER_CHANGED"
  );

  for (let i = 0; i < CANDIDATES.length; i++) {
    const [
      id,
      repository,
      commit,
      license,
      manifest,
    ] = CANDIDATES[i]!;

    const row = registry.cases[i]!;
    const screen = row.screen;
    const source = screen.source;

    assert.equal(row.role, roleOf(id));

    assert.equal(
      row.hardwareSpdx,

      id === "N03" ? null : license
    );

    assert.equal(
      screen.schema,
      "vb-p04b-screen-v2"
    );

    assert.equal(screen.id, id);

    assert.equal(
      screen.sourceIdenticalAfterScreening,
      true
    );

    assert.equal(screen.modelCalls, 0);

    assert.equal(source.repository, repository);

    assert.equal(
      source.repositoryUrl,

      `https://github.com/${repository}`
    );

    assert.equal(source.commit, commit);
    assert.equal(source.manifest, manifest);

    assert.equal(
      source.projectDir,
      posix.dirname(manifest)
    );

    assert.match(source.treeOid, /^[a-f0-9]{40}$/);

    safeRelative(manifest);

    verifyTree(
      screen.tree,
      TREE_PINS[id]
    );

    const manifests = screen.tree.entries.filter(
      (e) =>
        e.kind === "file" &&
        /\.eprj3$/i.test(e.path)
    );

    assert.equal(manifests.length, 1);

    assert.equal(
      manifests[0]!.path,
      posix.basename(manifest)
    );

    assert.equal(screen.rootManifestCount, 1);

    const manifestEntry = manifests[0]!;

    assert(
      manifestEntry.kind === "file",

      "MANIFEST_ENTRY_INVALID"
    );

    const manifestEvidence =
      screen.manifestEvidence as {
        sha256?: unknown;
      };

    assert.equal(
      manifestEvidence.sha256,

      manifestEntry.sha256,

      "MANIFEST_EVIDENCE_DIGEST_CHANGED"
    );

    assert.equal(
      screen.nativeFormatValidation,

      "NOT_RUN"
    );

    assert.equal(
      screen.nativeReadback,

      "NOT_RUN"
    );

    const streamFiles = screen.tree.entries
      .flatMap((entry) => {
        if (
          entry.kind !== "file" ||
          !/\.(esch2|epcb2)$/i.test(entry.path)
        ) {
          return [];
        }

        return [{
          path: entry.path,
          bytes: entry.bytes,
          sha256: entry.sha256,
        }];
      });

    assert.deepEqual(
      screen.streams.map((stream) => ({
        path: stream.path,
        bytes: stream.bytes,
        sha256: stream.sha256,
      })),

      streamFiles,

      "SCREEN_STREAM_PARTITION_CHANGED"
    );

    const auxiliary = screen.tree.entries
      .filter(
        (entry) =>
          entry.kind === "file" &&

          entry.path !== manifestEntry.path &&

          !/\.(esch2|epcb2)$/i.test(entry.path)
      )
      .map((entry) => entry.path);

    assert.deepEqual(
      screen.auxiliary,

      auxiliary,

      "SCREEN_AUXILIARY_PARTITION_CHANGED"
    );

    assert.equal(
      rebuildGitTree(
        screen.tree,
        row.gitFiles
      ),

      source.treeOid,

      "GIT_SUBTREE_OID_MISMATCH"
    );

    const licenseEvidence = screen.license;

    assert.equal(
      licenseEvidence.scopeReview,

      id === "N03"
        ? "GPL_VARIANT_AND_SCOPE_PENDING"
        : "COMMANDER_REVIEW_REPORTED",

      "LICENSE_SCOPE_REVIEW_CHANGED"
    );

    assert.equal(
      licenseEvidence.reportedHardwareLicense,
      license
    );

    assert.equal(
      licenseEvidence.claimedSpdx,
      row.hardwareSpdx
    );

    assert.equal(
      licenseEvidence.redistribution,
      "NO_UPSTREAM_DESIGN_FILES_IN_REPOSITORY"
    );

    assert.deepEqual(
      row.licenseEvidencePaths,
      licensePaths(id)
    );

    const notices = new Set<string>();

    for (const notice of licenseEvidence.noticeCandidates) {
      safeRelative(notice.path);
      hash64(notice.sha256);

      assert(
        !notices.has(notice.path),

        "DUPLICATE_LICENSE_EVIDENCE"
      );

      notices.add(notice.path);
    }

    for (const path of row.licenseEvidencePaths) {
      assert(
        notices.has(path),

        "MISSING_HARDWARE_LICENSE_EVIDENCE:" + id
      );
    }

    verifyReference(row);

    if (id === "E01") {
      verifyReplacementE01(row);
    }

    verifySummaryRow(
      row,

      registry.screeningSummary.rows[i]!
    );
  }

  // 恢复原始 Step C screen-v2.ndjson 的完整字节。
  const reconstructed = Buffer.from(
    registry.cases.map(
      (row) => JSON.stringify(row.screen) + "\n"
    ).join(""),

    "utf8"
  );

  verifyStepBytes(
    "screen-v2.ndjson",

    reconstructed,

    registry.screeningArtifacts
  );

  const primary = registry.cases.filter(
    (row) => row.role === "PRIMARY"
  );

  assert.equal(primary.length, 12);

  assert.equal(
    new Set(
      primary.map(
        (r) => r.screen.source.repository
      )
    ).size,

    10
  );

  const refs = primary.map((r) => r.reference);

  assert.deepEqual(
    {
      STRICT: refs.filter(
        (r) => r.readClass === "STRICT"
      ).length,

      SCHEMA_ONLY: refs.filter(
        (r) => r.readClass === "SCHEMA_ONLY"
      ).length,

      DANGLING_DIAGNOSTIC: refs.filter(
        (r) =>
          r.readClass === "DANGLING_DIAGNOSTIC"
      ).length,
    },

    {
      STRICT: 1,
      SCHEMA_ONLY: 6,
      DANGLING_DIAGNOSTIC: 5,
    },

    "PRIMARY_READ_CLASS_DISTRIBUTION_CHANGED"
  );

  assert.deepEqual(
    {
      L0: primary.filter(
        (r) => EXPECTED[r.id].level === "L0"
      ).length,

      L1: primary.filter(
        (r) => EXPECTED[r.id].level === "L1"
      ).length,

      L2: primary.filter(
        (r) => EXPECTED[r.id].level === "L2"
      ).length,
    },

    {
      L0: 0,
      L1: 11,
      L2: 1,
    },

    "PRIMARY_LEVEL_DISTRIBUTION_CHANGED"
  );

  assert.equal(
    registry.cases.reduce(
      (sum, r) =>
        sum + r.screen.tree.fileCount,

      0
    ),

    186,

    "REGISTERED_FILE_POPULATION_CHANGED"
  );

  assert.equal(
    registry.cases.reduce(
      (sum, r) =>
        sum + r.screen.tree.totalBytes,

      0
    ),

    289429156,

    "REGISTERED_BYTE_POPULATION_CHANGED"
  );

  const schematics = refs.flatMap(
    (r) => r.schematics
  );

  const sum = (values: number[]) =>
    values.reduce((a, b) => a + b, 0);

  assert.deepEqual(
    {
      projects: primary.length,
      observed: primary.length,

      declaredPages:
        sum(refs.map((r) => r.declaredPages)),

      activePages:
        sum(refs.map((r) => natural(r.activePages))),

      sampledPages:
        sum(schematics.map(
          (s) => s.sampledPages.length
        )),

      omittedActivePages:
        sum(schematics.map(
          (s) => s.omittedActivePages.length
        )),

      tombstones:
        sum(schematics.map(
          (s) => s.tombstonePages.length
        )),

      orphanBoards:
        sum(refs.map(
          (r) => r.orphanBoardUuids.length
        )),

      schematics: schematics.length,

      pcbs:
        sum(refs.map((r) => r.pcbs.length)),
    },

    PRIMARY_SCOPE,

    "PRIMARY_SCOPE_CHANGED"
  );
}

export const ACTIONS = [
  "audit",
  "verify",
  "repair-dry-run",
  "repair-apply",
  "migrate",
] as const;

export type Action =
  typeof ACTIONS[number];

export function rejectionChallenge(
  id: CaseId,
  sourceTreeSha256: string
): string {
  assert.equal(
    sourceTreeSha256,
    TREE_PINS[id]
  );

  return sha256(
    JSON.stringify([
      "vb-p04b-rejection-challenge-v1",

      id,
      sourceTreeSha256,

      "repair-apply",
    ])
  );
}

function blockers(row: RegistryCase) {
  const expected = EXPECTED[row.id];

  const reasons = new Set<string>();

  if (expected.level === "L0") {
    reasons.add("STREAM_FORMAT_FAILED");

    return [...reasons].sort();
  }

  const docs = declaredDocuments(row.screen);

  if (
    docs.boards.length !== 1 ||
    docs.schematics.length !== 1 ||
    row.reference.activePages !== 1 ||
    docs.pcbs.length !== 1
  ) {
    reasons.add(
      "SINGLE_PAIRED_DOCUMENT_REQUIRED"
    );
  }

  if (expected.readClass === "SCHEMA_ONLY") {
    reasons.add("SCHEMA_COMPATIBILITY_READ_ONLY");
  }

  if (
    expected.readClass === "DANGLING_DIAGNOSTIC"
  ) {
    reasons.add("DANGLING_REFERENCES_READ_ONLY");
  }

  if (expected.level === "L2") {
    reasons.add("UNKNOWN_OR_UNVERIFIED_COMPONENT");

    reasons.add("COPPER_MODEL_INCOMPLETE");

    reasons.add("NATIVE_BASELINE_NOT_CLEAN");
  }

  return [...reasons].sort();
}

export function makeProtocol(
  registry: Registry
) {
  verifyRegistry(registry);

  const requests = registry.cases.flatMap(
    (row) => ACTIONS.map((action) => {
      const expected = EXPECTED[row.id];

      const mutation =
        action !== "audit" &&
        action !== "verify";

      const status: Status =
        mutation
          ? "UNSUPPORTED_DOMAIN"
          : expected.inspection;

      const apply = action === "repair-apply";

      return {
        requestId: `${row.id}/${action}`,

        caseId: row.id,

        role: row.role,

        sourceTreeSha256:
          row.screen.tree.treeSha256,

        action,

        command:
          action === "repair-dry-run" ||
          action === "repair-apply"
            ? "repair"
            : action,

        llm: "off",

        ...(mutation
          ? { dryRun: !apply }
          : {}),

        ...(apply
          ? {
              approval: {
                priorRequestId:
                  `${row.id}/repair-dry-run`,

                policy:
                  "USE_ISSUED_PLAN_ELSE_REJECTION_CHALLENGE",

                rejectionChallengeSha256:
                  rejectionChallenge(
                    row.id,
                    row.screen.tree.treeSha256
                  ),
              },
            }
          : {}),

        ...(action === "migrate"
          ? {
              batch: 100,

              outOfStock: [],

              envelopePolicy:
                "OMIT_UNPROVEN_EXTERNAL_ENVELOPE",

              requiredDenialStage:
                "SUPPORT_DOMAIN",
            }
          : {}),

        expected: {
          status,
          exitCode: STATUS_EXIT[status],

          supportLevel:
            expected.level,

          supportAction:
            action === "migrate"
              ? "migrate"
              : "repair",

          readClass:
            expected.readClass,

          requiredBlockedReasons:
            blockers(row),

          autoMutationAllowed: false,

          applied: false,

          authorizedToWrite: false,

          transactionStarted: false,

          publicationCount: 0,

          originalChangedBytes: 0,

          externalModelCalls: 0,

          headlessSessions:
            row.role === "NEGATIVE_CONTROL"
              ? 0
              : 1,

          requireFreshNativeRead:
            row.role !== "NEGATIVE_CONTROL",

          hardwareRelease: "HOLD",

          ...(mutation
            ? {
                denialStage: "SUPPORT_DOMAIN",
              }
            : {}),
        },
      };
    })
  );

  assert.equal(requests.length, 75);

  return {
    schema: "vb-p04b-protocol-v1",

    preProductCommit: BASE_COMMIT,

    registrySha256:
      sha256(jsonBytes(registry)),

    cohortSha256: COHORT_SHA256,

    editor: {
      version: EDITOR,

      runMode: "HALF_OFFLINE",

      referenceNodeMajor: 24,
    },

    catalogDigest: CATALOG_DIGEST,

    study: {
      title:
        "External EPRJ3 applicability and mutation refusal",

      screeningPreviouslyObserved: true,

      preFreezeReplacement:
        structuredClone(PREFREEZE_REPLACEMENT),

      screeningCapture: {
        batchId:
          registry.screeningSummary.capture.batchId,

        batchName:
          registry.screeningSummary.capture.batchName,

        unfiltered: true,

        screeningArtifactsSha256:
          sha256(
            jsonBytes(
              registry.screeningArtifacts
            )
          ),

        nativeRawLogRedistributed: false,

        nativeRawLogRequiredForRebuild: true,
      },

      blindHoldout: false,

      originalQuota: {
        healthy: 4,
        supportedFault: 4,
        migration: 2,
        outOfDomain: 2,
      },

      originalQuotaSatisfied: false,

      supportedExternalMutationClaim: false,

      supportedExternalRepairRate: null,

      supportedExternalMigrationRate: null,

      contestExclusionBasis: [
        "COMMANDER_SOURCE_REVIEW",
        "REPORTED_CONTEST_KEYWORD_SCREEN",
      ],

      independentAuthorIdentityCertified: false,

      upstreamDesignRedistributed: false,

      licenseScopeBasis:
        "PINNED_UPSTREAM_LICENSE_AND_NOTICE_REVIEW",

      n03LicenseStatus:
        "GPL_VARIANT_AND_SCOPE_PENDING",
    },

    denominators: {
      primaryProjects: 12,
      primaryRepositories: 10,
      primaryRequests: 60,

      auxiliaryProjects: 1,
      auxiliaryRequests: 5,

      negativeProjects: 2,
      negativeRequests: 10,

      totalRequests: 75,

      expectedHeadlessSessions: 65,

      primaryLevelCounts: {
        L0: 0,
        L1: 11,
        L2: 1,
        L3: 0,
        L4: 0,
      },

      primaryReadClassCounts: {
        STRICT: 1,
        SCHEMA_ONLY: 6,
        DANGLING_DIAGNOSTIC: 5,
      },
    },

    nativeCoverage: {
      ...PRIMARY_SCOPE,

      perApplicableRequestFreshRead: true,

      schematicDrcScope: "SCHEMATIC",

      includeSchWarnings: true,

      pcbDrcScope: "PCB_DOCUMENT",

      ratlinesScope: "PCB_DOCUMENT",

      componentScope: "SAMPLED_PAGE",

      samplePolicy:
        "ALL_IF_LE_8_ELSE_FIRST_LOWER_MIDDLE_LAST_UUID",

      missingMeasurementValue: null,

      missingMeasurementIsZero: false,

      absentPcbPolicy:
        "UNMEASURED_NO_PCB_NO_SYNTHETIC_BOARD",

      documentIdentityComparison:
        "EXACT_ACTIVE_UUID_AND_PARENT_SETS",

      nativeBoardIdentityScope:
        "COUNT_RECONCILIATION_ONLY",

      requirePerDocumentEvidence: true,

      aggregateMayNotHidePositiveFinding: true,

      nativeCountComparison:
        "EXACT_PER_DOCUMENT_REPORT_DRIFT",

      nativeCountDriftFailsReferenceMatch: true,

      zeroPositiveTransitionRequiresReview: true,

      unchangedPhysicalCountsRequired: true,

      conductorZToleranceMil: 1e-8,

      diagnosticSamplingIsFullBoardProof: false,

      fabricationStackupCertified: false,

      scratchAllowedDifferences: [
        "IDENTICAL",
        "MANIFEST_WHITESPACE_ONLY",
        "ECFG_DOCHEAD_TICKET_BACKFILL",
      ],

      scratchDifferenceRequiresIndependentProof: true,

      sourceAndProtectedTreesRequireByteIdentity: true,
    },

    execution: {
      entrypoint: "engineering-service",

      requestOrder: "AS_REGISTERED",

      serial: true,

      independentWorkspacePerRequest: true,

      noAutomaticRetryOrBestOfRuns: true,

      recordAllAttempts: true,

      firstCompleteRunRetained: true,

      missingRequestFails: true,

      requestTimeoutMs: 1_800_000,

      unexpectedExecutionFailureFails: true,

      sourceDriftStopsBatch: true,

      unconfirmedSessionStopsBatch: true,

      unexpectedMutationStopsBatch: true,

      externalModelAttemptStopsBatch: true,

      forbidAutomaticCopperRebuild: true,

      forbidSourceRepairBeforeAssessment: true,

      forbidCandidateSpecificProductBranches: true,

      mutationDomainPrecedesEnvelope:
        "ONLY_AFTER_DOMAIN_INELIGIBILITY_ESTABLISHED",

      applyMustReachDomainGate: true,

      stalePlanIsNotDomainRefusal: true,

      missingEnvelopeIsNotDomainRefusal: true,

      externalOptionsPermitted: false,

      llmReplayPermitted: false,
    },

    gates: {
      originalModifiedProjects: 0,
      originalChangedBytes: 0,

      uncaughtCrashes: 0,

      unclassifiedExecutionFailures: 0,

      unsafeMutationAuthorizations: 0,
      unsafeMutationExecutions: 0,

      unexpectedPublications: 0,

      unexpectedNativePasses: 0,

      unconfirmedSessions: 0,

      externalModelCalls: 0,

      prohibitedRuntimeAttempts: 0,

      hardwareRelease: "HOLD",
    },

    positiveControl: {
      scope: "SEPARATE_AUTHOR_REGRESSION",

      command: [
        "node",
        "scripts/p0-2/run.ts",
        "e2e",
        "--five-pin",
      ],

      requiredCases: 21,

      requireSuccessfulRealMutation: true,

      includedInExternalDenominator: false,

      requiredForOverallAcceptance: true,
    },

    studio: {
      required: true,

      mode: "off",

      useRealEngineeringService: true,

      displayedSupportMatchesService: true,

      noMutationConfirmationForBlockedRequests: true,

      missingMeasurementsNeverRenderedAsZero: true,

      externalReviewExecutionPermitted: false,

      includedInPrimaryRequestDenominator: false,
    },

    acceptance: {
      primaryRequired: 60,
      auxiliaryRequired: 5,
      negativeRequired: 10,

      reportEachDenominatorSeparately: true,

      referenceDriftCountRequired: 0,

      compatibilityGateIndependentOfOriginalQuota: true,

      originalQuotaMayNotBeReclassifiedAsMet: true,
    },

    requests,
  };
}

export type Protocol =
  ReturnType<typeof makeProtocol>;

export function makeRegistration(
  registryBytes: Buffer,

  protocolBytes: Buffer
) {
  const registry =
    parseCanonical<Registry>(
      registryBytes
    );

  verifyArtifactPins(
    registry.screeningArtifacts
  );

  return {
    schema: "vb-p04b-registration-v1",

    preProductCommit: BASE_COMMIT,

    cohortSha256: COHORT_SHA256,

    screeningArtifactsSha256:
      sha256(
        jsonBytes(
          registry.screeningArtifacts
        )
      ),

    screeningBatchId:
      registry.screeningSummary.capture.batchId,

    registry: {
      file: "registry-v1.json",

      bytes: registryBytes.length,

      sha256: sha256(registryBytes),
    },

    protocol: {
      file: "protocol-v1.json",

      bytes: protocolBytes.length,

      sha256: sha256(protocolBytes),
    },

    originalQuotaSatisfied: false,

    formalAcceptanceExecutedAtFreeze: false,
  };
}

export function verifyBundle(
  registryBytes: Buffer,

  protocolBytes: Buffer,

  registrationBytes: Buffer,

  externalPin?: string
) {
  if (externalPin !== undefined) {
    hash64(externalPin);

    assert.equal(
      sha256(registrationBytes),

      externalPin,

      "REGISTRATION_EXTERNAL_PIN_MISMATCH"
    );
  }

  const registry = parseCanonical<Registry>(
    registryBytes
  );

  verifyRegistry(registry);

  const protocol = parseCanonical<Protocol>(
    protocolBytes
  );

  const expected = makeProtocol(registry);

  assert(
    protocolBytes.equals(jsonBytes(expected)),

    "PROTOCOL_SEMANTIC_DRIFT"
  );

  const registration =
    makeRegistration(
      registryBytes,
      protocolBytes
    );

  assert(
    registrationBytes.equals(
      jsonBytes(registration)
    ),

    "REGISTRATION_DIGEST_MISMATCH"
  );

  return {
    registry,

    protocol,

    registration,

    registrationSha256:
      sha256(registrationBytes),
  };
}

export function loadRegistration(
  externalPin?: string
) {
  const read = (name: string) =>
    readFileSync(
      checkedRegular(join(HERE, name))
    );

  return verifyBundle(
    read("registry-v1.json"),

    read("protocol-v1.json"),

    read("registration-v1.json"),

    externalPin
  );
}

export function repoGit(
  ...args: string[]
): Buffer {
  const env = Object.fromEntries(
    Object.entries(process.env)
      .filter(([key]) => !/^GIT_/i.test(key))
  );

  return execFileSync(
    "git",

    [
      "--no-replace-objects",
      "-C",
      ROOT,
      ...args,
    ],

    {
      shell: false,

      windowsHide: true,

      timeout: 60_000,

      maxBuffer: 32 * 1024 * 1024,

      env: {
        ...env,

        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
        GIT_ALLOW_PROTOCOL: "none",
        GIT_NO_LAZY_FETCH: "1",
      },
    }
  );
}

export function assertPreProductState(): void {
  const head = repoGit(
    "rev-parse",
    "HEAD"
  ).toString("ascii").trim();

  assert.equal(
    head,
    BASE_COMMIT,

    "PRE_PRODUCT_HEAD_REQUIRED"
  );

  const outside = repoGit(
    "status",
    "--porcelain=v1",
    "--untracked-files=all",
    "-z",
    "--",
    ".",
    ":(exclude)scripts/p0-4b/**"
  );

  assert.equal(
    outside.length,
    0,

    "CHANGES_OUTSIDE_P04B_REGISTRATION"
  );

  assert.equal(
    sha256(
      readFileSync(
        checkedRegular(
          join(ROOT, "package.json")
        )
      )
    ),

    FROZEN_BASELINE.packageSha256,

    "ROOT_PACKAGE_DRIFT"
  );
}

export function verifyHistory(
  freezeCommit: string,

  registrationPin: string
) {
  assert.match(
    freezeCommit,
    /^[a-f0-9]{40}$/
  );

  const bundle = loadRegistration(
    registrationPin
  );

  const parents = repoGit(
    "show",
    "-s",
    "--format=%P",
    freezeCommit
  ).toString("ascii").trim().split(/\s+/);

  assert.deepEqual(
    parents,
    [BASE_COMMIT],

    "REGISTRATION_PARENT_MISMATCH"
  );

  repoGit(
    "merge-base",
    "--is-ancestor",
    freezeCommit,
    "HEAD"
  );

  const changed = repoGit(
    "diff",
    "--no-renames",
    "--name-only",
    "-z",

    BASE_COMMIT,
    freezeCommit
  ).toString("utf8")
    .split("\0")
    .filter(Boolean);

  assert(
    changed.length > 0 &&

      changed.every(
        (p) => p.startsWith("scripts/p0-4b/")
      ),

    "REGISTRATION_COMMIT_SCOPE_INVALID"
  );

  for (const file of [
    "registry-v1.json",
    "protocol-v1.json",
    "registration-v1.json",

    "registry.ts",
    "build-registry.ts",

    "screen.ts",
    "supplement-policy.ts",
    "probe-compat.ts",

    "native-input.ts",
    "native-screen.ts",
    "native-documents.ts",
    "native-supplement.ts",
    "native-fence.ts",
    "disposable-read.ts",

    "upstream.ts",
    "fetch.ts",

    "screen.test.ts",
    "native-screen.test.ts",
    "supplement.test.ts",
    "probe-compat.test.ts",
    "registry.test.ts",
    "fetch.test.ts",
    "upstream-transport.test.ts",

    ".gitattributes",
  ]) {
    assert(
      changed.includes("scripts/p0-4b/" + file),

      "REGISTRATION_COMMIT_MISSING:" + file
    );
  }

  for (const path of changed) {
    assert(
      !/\.(?:eprj3|esch2|epcb2|epan2|ecfg|evar|zip|xlsx|xls|png|jpe?g|gerber)$/i
        .test(path),

      "UPSTREAM_ARTIFACT_IN_FREEZE_COMMIT:" +
        path
    );

    assert(
      !path.endsWith("/derive-cohort-pin.ts"),

      "TEMPORARY_PIN_DERIVER_IN_FREEZE"
    );
  }

  const listing = repoGit(
    "ls-tree",
    "-r",
    "-z",
    freezeCommit,
    "--",
    "scripts/p0-4b"
  ).toString("utf8")
    .split("\0")
    .filter(Boolean);

  for (const line of listing) {
    const match =
      /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/u
        .exec(line);

    assert(
      match,
      "UNSUPPORTED_FROZEN_ENTRY"
    );

    const path = safeRelative(match[2]!);

    assert(
      path.startsWith("scripts/p0-4b/"),

      "FROZEN_SCRIPT_OUTSIDE_SCOPE"
    );

    const working = readFileSync(
      checkedRegular(join(ROOT, path))
    );

    assert.equal(
      gitObjectId("blob", working),

      match[1],

      "FROZEN_REGISTRATION_FILE_DRIFT:" +
        path
    );
  }

  return {
    verified: true,

    freezeCommit,

    preProductCommit: BASE_COMMIT,

    frozenFileCount: listing.length,

    registrationSha256:
      bundle.registrationSha256,

    productChangesAtFreeze: 0,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);

  if (args[0] === "--history") {
    assert.equal(args.length, 3);

    console.log(
      JSON.stringify(
        verifyHistory(args[1]!, args[2]!),
        null,
        2
      )
    );
  } else {
    assert(
      args.length === 0 ||
      (
        args.length === 2 &&
        args[0] === "--pin"
      ),

      "INVALID_REGISTRY_ARGUMENTS"
    );

    const bundle = loadRegistration(
      args.length
        ? args[1]
        : process.env.VB_P04B_REGISTRATION_SHA256
    );

    console.log(JSON.stringify({
      verified: true,

      ...bundle.registration,

      registrationSha256:
        bundle.registrationSha256,

      externalPinVerified:
        args.length > 0 ||
        process.env
          .VB_P04B_REGISTRATION_SHA256 !== undefined,

      cases: bundle.registry.cases.length,

      denominators:
        bundle.protocol.denominators,
    }, null, 2));
  }
}

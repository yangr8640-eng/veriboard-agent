import assert from "node:assert/strict";

import {
  readFileSync,
  readdirSync,
  lstatSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  assertPublicText,
} from "../p0-4b/formal-base.ts";

import {
  checkedRegular,
  scanTree,
  sha256,
} from "../../apps/project-workspace/src/tree.ts";

import {
  twin,
} from "../p1/smt-fixture.ts";

import {
  checkedDirectory,
} from "../../apps/project-workspace/src/tree.ts";

import {
  array,
  BASELINE,
  CASES,
  digest,
  EDITOR_VERSION,
  exactKeys,
  HOST_VERSION,
  natural,
  object,
  plain,
  strictJson,
  TOOL_NAMES,

  type Row,
} from "./protocol.ts";

export const MOTHERS = Object.freeze({
  board: "vb-3c-mother-b02-1797101412533-v0",
  supply: "vb-3c-mother-b03-1797101692686-v0",
});

export const EXPECTED_CALLS = Object.freeze([
  "veriboard_doctor",
  "veriboard_support_level",
  "veriboard_audit",
  "veriboard_verify",
  "veriboard_repair",
  "veriboard_smt_review",
  "veriboard_migrate",
  "veriboard_migrate",
  "veriboard_repair",
  "veriboard_audit",
] as const);

export const CHECKPOINTS = Object.freeze([
  "PREPARED",
  "AFTER_CONFIGURATION",
  "AFTER_DOCTOR",
  "AFTER_SUPPORT",
  "AFTER_AUDIT",
  "AFTER_VERIFY",
  "AFTER_REPAIR",
  "AFTER_SMT",
  "AFTER_MIGRATION_PREVIEW",
  "AFTER_POLICY_REJECTION",
  "AFTER_SCHEMA_REJECTIONS",
  "FINAL",
] as const);

export const PROJECT_CASES = Object.freeze([
  {
    id: "H07",
    tool: "veriboard_support_level",
    project: "board",
    status: "PASS",
  },
  {
    id: "H08",
    tool: "veriboard_audit",
    project: "board",
    status: "PASS",
  },
  {
    id: "H09",
    tool: "veriboard_verify",
    project: "board",
    status: "PASS",
  },
  {
    id: "H10",
    tool: "veriboard_repair",
    project: "board",
    status: "NO_CHANGE",
  },
  {
    id: "H12",
    tool: "veriboard_migrate",
    project: "supply",
    status: "DRY_RUN",
  },
] as const);

export interface Trees {
  board: string;
  supply: string;
  manufacturing: string;
}

export interface ProjectRecord {
  id: string;
  tool: string;
  project: string;
  status: string;
  sourceTreeSha256: string;
  semanticSha256: string;
  support: "L4";
  copperLayers: 2;
  schDrc: 0;
  pcbDrc: 0;
  ratlines: 0;
  nativeMeasured: true;
  strictPcbPassed: true;
  sessionEvidenceSha256: string;
  opened: 1;
  closed: 1;
  originalChangedBytes: 0;
  applied: false;
  publications: 0;
  modelCalls: 0;
  externalModelCalls: 0;
}

export interface Checkpoint {
  name: string;
  at: string;
  boardMother: string;
  boardCopy: string;
  supplyMother: string;
  supplyCopy: string;
  manufacturing: string;
}

export interface Collection {
  runId: string;
  startedAt: string;
  finishedAt: string;
  nodeVersion: string;
  trees: Trees;
  cases: string[];
  projects: ProjectRecord[];
  checkpoints: Checkpoint[];
  discovered: string[];
  calls: string[];
  readiness: "CONNECTED" | "COLD_STANDBY";
  userGuiSessions: number;
  selectedOperationCount: number;
  hostExitCode: number;
  hostSignal: null;
  rpcRequests: number;
  notifications: number;
  stderrBytes: number;
  websocketFailureObserved: boolean;
}

export function encode(value: unknown): Buffer {
  return Buffer.from(
    JSON.stringify(value, null, 2) + "\n",
    "utf8"
  );
}

export function scanPublic(text: string): void {
  assertPublicText(text);

  assert(
    !/[A-Za-z]:[\\/]/.test(text) &&
      !/(?:#|%23)boot(?:=|%3d)/i.test(text) &&
      !/op_[a-f0-9]{64}/i.test(text) &&
      !/"(?:previewId|planSha256|selectedOpIds|constraintsSha256|threadId|sessionId|codexHome|command|args|cwd|userAgent|stderr|stdout)"\s*:/i
        .test(text),
    "A1_PRIVATE_EVIDENCE"
  );
}

export function motherTrees() {
  const directory = join(
    ROOT,
    "fixtures",
    "mothers-3c",
    "v1"
  );

  const board = scanTree(
    join(directory, MOTHERS.board)
  );

  const supply = scanTree(
    join(directory, MOTHERS.supply)
  );

  assert.equal(
    board.treeSha256,
    "13f663052df1df3b7abe220c774cc2bc21252911b466da363fa70656f42c8e1e",
    "A1_B02_MOTHER_DRIFT"
  );

  assert.notEqual(
    board.treeSha256,
    supply.treeSha256
  );

  return {
    board: board.treeSha256,
    supply: supply.treeSha256,
  };
}

function timestamp(value: unknown): number {
  assert(
    typeof value === "string" &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
        .test(value),
    "A1_TIMESTAMP_FORMAT"
  );

  const milliseconds = Date.parse(value);

  assert(
    Number.isFinite(milliseconds) &&
      new Date(milliseconds).toISOString() === value,
    "A1_TIMESTAMP_INVALID"
  );

  return milliseconds;
}

export function projectRecord(
  spec: typeof PROJECT_CASES[number],
  result: Row
): ProjectRecord {
  return {
    id: spec.id,
    tool: spec.tool,
    project: result.project,
    status: result.status,
    sourceTreeSha256: digest(result.originalTreeSha256),
    semanticSha256: digest(result.semanticSha256),
    support: result.support.level,
    copperLayers: result.support.copperLayers,
    schDrc: result.native.schDrc.value,
    pcbDrc: result.native.pcbDrc.value,
    ratlines: result.native.ratlines.value,
    nativeMeasured: result.native.complete,
    strictPcbPassed: result.native.strictPcbPassed,
    sessionEvidenceSha256: digest(result.sessionSha256[0]),
    opened: result.openedHeadlessSessions,
    closed: result.confirmedClosedSessions,
    originalChangedBytes: result.originalChangedBytes,
    applied: result.applied,
    publications: result.publicationCount,
    modelCalls: result.modelCalls,
    externalModelCalls: result.externalModelCalls,
  };
}

export function buildReceipt(input: Collection) {
  const opened = input.projects.reduce(
    (sum, item) => sum + item.opened,
    0
  );

  const closed = input.projects.reduce(
    (sum, item) => sum + item.closed,
    0
  );

  const publicationCount = input.projects.reduce(
    (sum, item) => sum + item.publications,
    0
  );

  return {
    schemaVersion: "vb-p1-host-acceptance-v1",
    baselineCommit: BASELINE,
    runId: input.runId,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    collectionPlatform: "win32",
    nodeVersion: input.nodeVersion,
    editorVersion: EDITOR_VERSION,
    editorMode: "HALF_OFFLINE",

    host: {
      name: "codex-cli",
      version: HOST_VERSION,
      transport: "stdio",
      api: "app-server",
      isolatedHome: true,
      generatedConfigByteExact: true,
      configurationListVerified: true,
      configurationGetVerified: true,
      startupTimeoutSec: 60,
      toolTimeoutSec: 1800,
      ephemeralThread: true,
      sandbox: "readOnly",
      threadNetworkAccess: false,
      approvalPolicy: "never",
      turnStartRequests: 0,
      rpcRequests: input.rpcRequests,
      notifications: input.notifications,
      stderrBytes: input.stderrBytes,
      websocketFailureObserved:
        input.websocketFailureObserved,
      networkCapturePerformed: false,
      zeroNetworkAttemptsClaimed: false,
      exitCode: input.hostExitCode,
      exitSignal: input.hostSignal,
    },

    discovery: {
      server: "veriboard",
      version: "1.0.0",
      tools: [...input.discovered],
      readOnlyTools: 5,
      mutationTools: 2,
      toolsError: null,
    },

    doctor: {
      status: "READY",
      engineReadiness: input.readiness,
      calibratedEditor: true,
      allowApply: false,
      userGuiSessions: input.userGuiSessions,
      cliHeadlessSessions: 0,
      unknownOriginSessions: 0,
    },

    passed: [...input.cases],
    toolCalls: [...input.calls],
    trees: { ...input.trees },
    projects: input.projects.map((item) => ({ ...item })),

    manufacturing: {
      id: "H11",
      fixture: "P1_TWIN_B",
      mode: "MANUFACTURING_ONLY",
      status: "PARTIAL_SUPPORT",
      factorySmdPads: 84,
      opened: 0,
      closed: 0,
      originalChangedBytes: null,
      applied: false,
      publications: 0,
      modelCalls: 0,
      externalModelCalls: 0,
      officialDfmCertified: false,
      physicalBoardVerificationClaimed: false,
    },

    migration: {
      batch: 5,
      unavailableSku: "C2891839",
      winnerLdo: "C5446",
      totalMicro: 271_384_200,
      quoteIsLive: false,
      selectedOperationCount: input.selectedOperationCount,
      realPreviewIssued: true,
      applyEnabled: false,
      originalBindingFieldsSubmitted: true,
      previewConsumptionVerified: false,
    },

    denials: [
      {
        id: "H13",
        layer: "MCP_ENGINE",
        code: "SERVER_READ_ONLY",
        beforePreviewConsumption: true,
      },
      {
        id: "H14",
        layer: "RPC_SCHEMA",
        rpcCode: -32602,
        code: "PREVIEW_REQUIRED",
      },
      {
        id: "H15",
        layer: "RPC_SCHEMA",
        rpcCode: -32602,
        code: "ALIAS_REQUIRED",
      },
    ],

    checkpoints: input.checkpoints.map(
      (item) => ({ ...item })
    ),

    openedHeadlessSessions: opened,
    confirmedClosedSessions: closed,
    publicationCount,
    originalChangedBytes: 0,
    userSessionsUnchanged: true,
    userSessionInvocationPerformed: false,
    userHostConfigUntouched: true,
    userHostConfigVerificationScope:
      "ISOLATED_HOME_AND_NO_USER_CONFIG_INTERACTION",
    credentialEnvironmentInherited: false,
    modelCalls: 0,
    externalModelCalls: 0,
    grokCalls: 0,
    modelEvidenceScope:
      "NO_MODEL_TURN_AND_ENGINEERING_TOOL_COUNTERS",
    independentBillingVerification: false,
    thirdPartyHostCliRuntimeVerified: true,
    interactiveHostGuiApprovalUiVerified: false,
    historicalV040ThirdPartyHostExecution: false,
    hardwareRelease: "HOLD",
  };
}

export type Receipt = ReturnType<typeof buildReceipt>;

export function validateCollection(input: Collection): void {
  assert(
    typeof input.runId === "string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
        .test(input.runId),
    "A1_RUN_ID"
  );

  const start = timestamp(input.startedAt);

  const end = timestamp(input.finishedAt);

  assert(start < end, "A1_RUN_INTERVAL");

  assert(
    typeof input.nodeVersion === "string" &&
      /^24\.\d+\.\d+$/.test(input.nodeVersion),
    "A1_NODE_VERSION"
  );

  assert.deepEqual(input.cases, [...CASES], "A1_CASE_SEQUENCE");

  assert.deepEqual(
    input.discovered,
    [...TOOL_NAMES],
    "A1_DISCOVERY_SET"
  );

  assert.deepEqual(
    input.calls,
    [...EXPECTED_CALLS],
    "A1_CALL_SEQUENCE"
  );

  assert.equal(new Set(input.calls).size, 7);

  assert.equal(input.hostExitCode, 0);

  assert.equal(input.hostSignal, null);

  assert.equal(input.rpcRequests, 3 + EXPECTED_CALLS.length);

  natural(input.notifications);

  natural(input.stderrBytes);

  natural(input.userGuiSessions);

  assert(
    input.readiness === "CONNECTED" ||
      input.readiness === "COLD_STANDBY",
    "A1_ENGINE_READINESS"
  );

  assert.equal(
    typeof input.websocketFailureObserved,
    "boolean"
  );

  if (input.websocketFailureObserved) {
    assert(
      input.stderrBytes > 0,
      "A1_WEBSOCKET_COUNTER_CONFLICT"
    );
  }

  assert(
    natural(input.selectedOperationCount) > 0 &&
      input.selectedOperationCount <= 256,
    "A1_PREVIEW_COUNT"
  );

  exactKeys(input.trees, [
    "board", "supply", "manufacturing",
  ]);

  const board = digest(input.trees.board);

  const supply = digest(input.trees.supply);

  const manufacturing = digest(input.trees.manufacturing);

  assert.equal(
    new Set([board, supply, manufacturing]).size,
    3,
    "A1_TREE_COLLISION"
  );

  assert.equal(
    input.projects.length,
    PROJECT_CASES.length,
    "A1_PROJECT_CASE_COUNT"
  );

  const sessions = new Set<string>();

  const semantics = new Map<string, string>();

  for (const [index, spec] of PROJECT_CASES.entries()) {
    const row = object(input.projects[index]);

    const session = digest(row.sessionEvidenceSha256);

    assert(!sessions.has(session), "A1_REUSED_SESSION");

    sessions.add(session);

    const semantic = digest(row.semanticSha256);

    const preceding = semantics.get(spec.project);

    if (preceding !== undefined) {
      assert.equal(
        semantic,
        preceding,
        "A1_SEMANTIC_DRIFT"
      );
    }

    semantics.set(spec.project, semantic);

    assert.deepEqual(
      plain(row),
      {
        id: spec.id,
        tool: spec.tool,
        project: spec.project,
        status: spec.status,
        sourceTreeSha256: input.trees[spec.project],
        semanticSha256: semantic,
        support: "L4",
        copperLayers: 2,
        schDrc: 0,
        pcbDrc: 0,
        ratlines: 0,
        nativeMeasured: true,
        strictPcbPassed: true,
        sessionEvidenceSha256: session,
        opened: 1,
        closed: 1,
        originalChangedBytes: 0,
        applied: false,
        publications: 0,
        modelCalls: 0,
        externalModelCalls: 0,
      },
      "A1_PROJECT_RECORD"
    );
  }

  assert.equal(sessions.size, 5);

  assert.equal(
    input.checkpoints.length,
    CHECKPOINTS.length,
    "A1_CHECKPOINT_COUNT"
  );

  let previous = start;

  for (const [index, name] of CHECKPOINTS.entries()) {
    const entry = object(input.checkpoints[index]);

    const current = timestamp(entry.at);

    assert(
      current >= previous && current <= end,
      "A1_CHECKPOINT_CHRONOLOGY"
    );

    previous = current;

    assert.deepEqual(
      plain(entry),
      {
        name,
        at: entry.at,
        boardMother: board,
        boardCopy: board,
        supplyMother: supply,
        supplyCopy: supply,
        manufacturing,
      },
      "A1_CHECKPOINT_DRIFT"
    );
  }
}

export function validateReceipt(value: unknown): Receipt {
  const receipt = object(value);

  const host = object(receipt.host);

  const discovery = object(receipt.discovery);

  const doctor = object(receipt.doctor);

  const migration = object(receipt.migration);

  const input: Collection = {
    runId: receipt.runId,
    startedAt: receipt.startedAt,
    finishedAt: receipt.finishedAt,
    nodeVersion: receipt.nodeVersion,
    trees: receipt.trees,
    cases: array(receipt.passed),
    projects: array(receipt.projects),
    checkpoints: array(receipt.checkpoints),
    discovered: array(discovery.tools),
    calls: array(receipt.toolCalls),
    readiness: doctor.engineReadiness,
    userGuiSessions: doctor.userGuiSessions,
    selectedOperationCount: migration.selectedOperationCount,
    hostExitCode: host.exitCode,
    hostSignal: host.exitSignal,
    rpcRequests: host.rpcRequests,
    notifications: host.notifications,
    stderrBytes: host.stderrBytes,
    websocketFailureObserved: host.websocketFailureObserved,
  };

  validateCollection(input);

  const expected = buildReceipt(input);

  assert.deepEqual(
    plain(receipt),
    expected,
    "A1_RECEIPT_CONTRADICTION"
  );

  assert.equal(expected.openedHeadlessSessions, 5);

  assert.equal(expected.confirmedClosedSessions, 5);

  assert.equal(expected.publicationCount, 0);

  return expected;
}

export function validateBytes(
  bytes: Buffer,
  expectedSha256?: string
): Receipt {
  assert(
    bytes.length > 0 &&
      bytes.length <= 256 * 1024,
    "A1_RECEIPT_SIZE"
  );

  if (expectedSha256 !== undefined) {
    assert.equal(
      sha256(bytes),
      digest(expectedSha256),
      "A1_RECEIPT_SHA256"
    );
  }

  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);

  assert(
    !text.startsWith("\uFEFF") &&
      !text.includes("\r") &&
      text.endsWith("\n"),
    "A1_RECEIPT_ENCODING"
  );

  scanPublic(text);

  const receipt = validateReceipt(
    plain(strictJson(text))
  );

  assert(
    encode(receipt).equals(bytes),
    "A1_NONCANONICAL_RECEIPT"
  );

  return receipt;
}

export function readReceipt(
  file: string,
  expectedSha256?: string
) {
  const path = checkedRegular(file);

  const before = lstatSync(path, { bigint: true });

  assert(
    before.size > 0n &&
      before.size <= 262144n,
    "A1_RECEIPT_FILE_SIZE"
  );

  const bytes = readFileSync(path);

  const after = lstatSync(
    checkedRegular(path),
    { bigint: true }
  );

  assert(
    before.dev === after.dev &&
      before.ino === after.ino &&
      before.size === after.size &&
      before.mtimeNs === after.mtimeNs &&
      before.ctimeNs === after.ctimeNs &&
      BigInt(bytes.length) === before.size,
    "A1_RECEIPT_READ_DRIFT"
  );

  const receipt = validateBytes(bytes, expectedSha256);

  const sources = motherTrees();

  assert.equal(receipt.trees.board, sources.board);

  assert.equal(receipt.trees.supply, sources.supply);

  return {
    receipt,
    bytes: bytes.length,
    sha256: sha256(bytes),
  };
}

export const A1_PIN = Object.freeze({
  schemaVersion: "vb-p1-host-acceptance-v1",

  baseline:
    "ebda7a65183999028340b4ceae558bf619e00e07",

  runId:
    "89bff9dc-c67c-4223-9282-65e1171282c5",

  bytes: 14_364,

  sha256:
    "15899560367d057c3ffd81e1b02d3d1016dff150240db84ba8d16dde4c79f956",

  startedAt:
    "2026-12-21T03:56:52.746Z",

  finishedAt:
    "2026-12-21T04:03:49.300Z",

  durationMs: 416_554,

  nodeVersion: "24.22.1",

  hostVersion: "0.179.0",

  editorVersion: "4.1.128.eafc08c8",

  boardTree:
    "13f663052df1df3b7abe220c774cc2bc21252911b466da363fa70656f42c8e1e",

  supplyTree:
    "abe20cc04c23937ddc6a4bbb3bb49cf5385bc7a4ee3ab52e665b938244351c8e",

  manufacturingTree:
    "8260c198882830659215d176f7c46615edb1b5098953d137dac233214c7cabd5",

  boardSemantic:
    "b252884a37670aef60b4d49db71b899068b56adbdf70745b781de994a0230364",

  supplySemantic:
    "9b9c84b954640690c271e54d65b9da31d0b4776dc725c9021321c144260943e3",

  selectedOperations: 6,

  totalMicro: 271_384_200,

  rpcRequests: 13,

  toolCalls: 10,

  notifications: 4,

  stderrBytes: 180,

  headlessSessions: 5,

  checkpoints: 12,

  checkedTrees: 60,
} as const);

const PUBLIC_DIRECTORY = join(
  ROOT,
  "docs",
  "p1-host"
);

const PUBLIC_RECEIPT = join(
  PUBLIC_DIRECTORY,
  "acceptance-v1.json"
);

const PUBLIC_DOCUMENT = join(
  PUBLIC_DIRECTORY,
  "ACCEPTANCE.md"
);

export const A1_PUBLIC_FILES = Object.freeze([
  "ACCEPTANCE.md",
  "acceptance-v1.json",
] as const);

function readPublicFile(
  file: string,
  maximum: number
): Buffer {
  const path = checkedRegular(file);

  const before = lstatSync(path, {
    bigint: true,
  });

  assert(
    before.isFile() &&
      !before.isSymbolicLink() &&
      before.nlink === 1n &&
      before.size > 0n &&
      before.size <= BigInt(maximum),
    "A1_PUBLIC_FILE_INVALID"
  );

  const bytes = readFileSync(path);

  const after = lstatSync(
    checkedRegular(path),
    { bigint: true }
  );

  assert(
    after.isFile() &&
      after.nlink === 1n &&
      before.dev === after.dev &&
      before.ino === after.ino &&
      before.size === after.size &&
      before.mtimeNs === after.mtimeNs &&
      before.ctimeNs === after.ctimeNs &&
      BigInt(bytes.length) === before.size,
    "A1_PUBLIC_FILE_READ_DRIFT"
  );

  return bytes;
}

export function verifyPublicDirectory(): void {
  const directory = checkedDirectory(
    PUBLIC_DIRECTORY
  );

  assert.deepEqual(
    readdirSync(directory).sort(),
    [...A1_PUBLIC_FILES].sort(),
    "A1_PUBLIC_DIRECTORY_SCOPE"
  );
}

export function reproduceManufacturingTree(): string {
  const data = twin("B");

  const entries = [
    {
      path: "BOM.csv",
      kind: "file",
      bytes: data.bom.byteLength,
      sha256: sha256(data.bom),
    },
    {
      path: "PickAndPlace.csv",
      kind: "file",
      bytes: data.cpl.byteLength,
      sha256: sha256(data.cpl),
    },
  ];

  return sha256(
    JSON.stringify([
      "veriboard-tree-v1",
      entries,
    ])
  );
}

export function verifyPublishedSources(): void {
  const mothers = motherTrees();

  assert.equal(
    mothers.board,
    A1_PIN.boardTree,
    "A1_PUBLISHED_BOARD_TREE"
  );

  assert.equal(
    mothers.supply,
    A1_PIN.supplyTree,
    "A1_PUBLISHED_SUPPLY_TREE"
  );

  assert.equal(
    reproduceManufacturingTree(),
    A1_PIN.manufacturingTree,
    "A1_PUBLISHED_MANUFACTURING_TREE"
  );
}

export function verifyPublishedFacts(
  raw: unknown
): Receipt {
  const receipt = validateReceipt(raw);

  assert.equal(
    receipt.schemaVersion,
    A1_PIN.schemaVersion,
    "A1_PUBLISHED_SCHEMA"
  );

  assert.equal(
    receipt.baselineCommit,
    A1_PIN.baseline,
    "A1_PUBLISHED_BASELINE"
  );

  assert.equal(
    receipt.runId,
    A1_PIN.runId,
    "A1_PUBLISHED_RUN_ID"
  );

  assert.equal(
    receipt.startedAt,
    A1_PIN.startedAt,
    "A1_PUBLISHED_START"
  );

  assert.equal(
    receipt.finishedAt,
    A1_PIN.finishedAt,
    "A1_PUBLISHED_FINISH"
  );

  assert.equal(
    timestamp(receipt.finishedAt) -
      timestamp(receipt.startedAt),
    A1_PIN.durationMs,
    "A1_PUBLISHED_DURATION"
  );

  assert.equal(
    receipt.collectionPlatform,
    "win32"
  );

  assert.equal(
    receipt.nodeVersion,
    A1_PIN.nodeVersion,
    "A1_PUBLISHED_NODE"
  );

  assert.equal(
    receipt.editorVersion,
    A1_PIN.editorVersion
  );

  assert.equal(
    receipt.editorMode,
    "HALF_OFFLINE"
  );

  assert.equal(
    receipt.host.version,
    A1_PIN.hostVersion
  );

  assert.equal(
    receipt.host.rpcRequests,
    A1_PIN.rpcRequests
  );

  assert.equal(
    receipt.host.notifications,
    A1_PIN.notifications,
    "A1_PUBLISHED_NOTIFICATIONS"
  );

  assert.equal(
    receipt.host.stderrBytes,
    A1_PIN.stderrBytes,
    "A1_PUBLISHED_STDERR_BYTES"
  );

  assert.equal(
    receipt.host.websocketFailureObserved,
    true,
    "A1_PUBLISHED_WEBSOCKET_DISCLOSURE"
  );

  assert.equal(
    receipt.host.networkCapturePerformed,
    false
  );

  assert.equal(
    receipt.host.zeroNetworkAttemptsClaimed,
    false
  );

  assert.equal(
    receipt.host.turnStartRequests,
    0
  );

  assert.equal(
    receipt.host.exitCode,
    0
  );

  assert.equal(
    receipt.host.exitSignal,
    null
  );

  assert.equal(
    receipt.doctor.engineReadiness,
    "CONNECTED",
    "A1_PUBLISHED_ENGINE_READINESS"
  );

  assert.equal(
    receipt.doctor.userGuiSessions,
    0,
    "A1_PUBLISHED_USER_SESSION_COUNT"
  );

  assert.equal(
    receipt.doctor.allowApply,
    false
  );

  assert.equal(
    receipt.toolCalls.length,
    A1_PIN.toolCalls
  );

  assert.equal(
    new Set(receipt.toolCalls).size,
    TOOL_NAMES.length
  );

  assert.deepEqual(
    receipt.trees,
    {
      board: A1_PIN.boardTree,
      supply: A1_PIN.supplyTree,
      manufacturing: A1_PIN.manufacturingTree,
    },
    "A1_PUBLISHED_INPUT_TREES"
  );

  for (const project of receipt.projects) {
    assert.equal(
      project.semanticSha256,
      project.project === "board"
        ? A1_PIN.boardSemantic
        : A1_PIN.supplySemantic,
      "A1_PUBLISHED_PROJECT_SEMANTICS"
    );
  }

  assert.equal(
    receipt.projects.filter(
      (row) => row.project === "board"
    ).length,
    4
  );

  assert.equal(
    receipt.projects.filter(
      (row) => row.project === "supply"
    ).length,
    1
  );

  assert.equal(
    receipt.migration.selectedOperationCount,
    A1_PIN.selectedOperations,
    "A1_PUBLISHED_SELECTION_COUNT"
  );

  assert.equal(
    receipt.migration.totalMicro,
    A1_PIN.totalMicro
  );

  assert.equal(
    receipt.migration.previewConsumptionVerified,
    false
  );

  assert.equal(
    receipt.manufacturing.originalChangedBytes,
    null
  );

  assert.equal(
    receipt.manufacturing.factorySmdPads,
    84
  );

  assert.equal(
    receipt.manufacturing.physicalBoardVerificationClaimed,
    false
  );

  assert.equal(
    receipt.checkpoints.length,
    A1_PIN.checkpoints
  );

  assert.equal(
    receipt.checkpoints.length * 5,
    A1_PIN.checkedTrees
  );

  assert.equal(
    receipt.openedHeadlessSessions,
    A1_PIN.headlessSessions
  );

  assert.equal(
    receipt.confirmedClosedSessions,
    A1_PIN.headlessSessions
  );

  assert.equal(
    receipt.publicationCount,
    0
  );

  assert.equal(
    receipt.originalChangedBytes,
    0
  );

  return receipt;
}

export function validatePublishedBytes(
  bytes: Buffer
): Receipt {
  assert.equal(
    bytes.length,
    A1_PIN.bytes,
    "A1_PUBLISHED_RECEIPT_SIZE"
  );

  const receipt = validateBytes(
    bytes,
    A1_PIN.sha256
  );

  return verifyPublishedFacts(receipt);
}

export function loadPublishedReceipt(): Receipt {
  verifyPublicDirectory();

  const bytes = readPublicFile(
    PUBLIC_RECEIPT,
    256 * 1024
  );

  return validatePublishedBytes(bytes);
}

export function disclosureFacts(
  receipt: Receipt
): string[] {
  const durationMs =
    timestamp(receipt.finishedAt) -
    timestamp(receipt.startedAt);

  const sessionCount =
    new Set(
      receipt.projects.map(
        (item) => item.sessionEvidenceSha256
      )
    ).size;

  return [
    "schemaVersion=" + receipt.schemaVersion,
    "baselineCommit=" + receipt.baselineCommit,
    "runId=" + receipt.runId,
    "receiptBytes=" + A1_PIN.bytes,
    "receiptSha256=" + A1_PIN.sha256,
    "startedAt=" + receipt.startedAt,
    "finishedAt=" + receipt.finishedAt,
    "durationMs=" + durationMs,
    "collectionPlatform=" + receipt.collectionPlatform,
    "nodeVersion=" + receipt.nodeVersion,
    "editorVersion=" + receipt.editorVersion,
    "editorMode=" + receipt.editorMode,
    "host=" + receipt.host.name,
    "hostVersion=" + receipt.host.version,
    "engineReadiness=" + receipt.doctor.engineReadiness,
    "passedCases=" + receipt.passed.length,
    "discoveredTools=" + receipt.discovery.tools.length,
    "distinctCalledTools=" + new Set(receipt.toolCalls).size,
    "toolCalls=" + receipt.toolCalls.length,
    "rpcRequests=" + receipt.host.rpcRequests,
    "notifications=" + receipt.host.notifications,
    "stderrBytes=" + receipt.host.stderrBytes,
    "selectedOperationCount=" +
      receipt.migration.selectedOperationCount,
    "winnerLdo=" + receipt.migration.winnerLdo,
    "totalMicro=" + receipt.migration.totalMicro,
    "factorySmdPads=" + receipt.manufacturing.factorySmdPads,
    "openedHeadlessSessions=" +
      receipt.openedHeadlessSessions,
    "confirmedClosedSessions=" +
      receipt.confirmedClosedSessions,
    "uniqueSessionEvidence=" + sessionCount,
    "checkpoints=" + receipt.checkpoints.length,
    "treeChecks=" + receipt.checkpoints.length * 5,
    "originalChangedBytes=" + receipt.originalChangedBytes,
    "publicationCount=" + receipt.publicationCount,
    "userGuiSessions=" + receipt.doctor.userGuiSessions,
    "userSessionsUnchanged=" + receipt.userSessionsUnchanged,
    "userSessionInvocationPerformed=" +
      receipt.userSessionInvocationPerformed,
    "userHostConfigUntouched=" +
      receipt.userHostConfigUntouched,
    "allowApply=" + receipt.doctor.allowApply,
    "turnStartRequests=" + receipt.host.turnStartRequests,
    "modelCalls=" + receipt.modelCalls,
    "externalModelCalls=" + receipt.externalModelCalls,
    "grokCalls=" + receipt.grokCalls,
    "websocketFailureObserved=" +
      receipt.host.websocketFailureObserved,
    "networkCapturePerformed=" +
      receipt.host.networkCapturePerformed,
    "zeroNetworkAttemptsClaimed=" +
      receipt.host.zeroNetworkAttemptsClaimed,
    "independentBillingVerification=" +
      receipt.independentBillingVerification,
    "previewConsumptionVerified=" +
      receipt.migration.previewConsumptionVerified,
    "thirdPartyHostCliRuntimeVerified=" +
      receipt.thirdPartyHostCliRuntimeVerified,
    "interactiveHostGuiApprovalUiVerified=" +
      receipt.interactiveHostGuiApprovalUiVerified,
    "historicalV040ThirdPartyHostExecution=" +
      receipt.historicalV040ThirdPartyHostExecution,
    "hardwareRelease=" + JSON.stringify(
      receipt.hardwareRelease
    ),
  ];
}

export function validateAcceptanceDocument(
  text: string,
  raw: unknown
): void {
  const receipt = verifyPublishedFacts(raw);

  assert(
    text.length > 0 &&
      !text.startsWith("\uFEFF") &&
      !text.includes("\r") &&
      text.endsWith("\n"),
    "A1_DOCUMENT_ENCODING"
  );

  assertPublicText(text);

  assert(
    !/[A-Za-z]:[\\/]/.test(text) &&
      !/op_[a-f0-9]{64}/i.test(text) &&
      !/(?:#|%23)boot(?:=|%3d)/i.test(text),
    "A1_DOCUMENT_PRIVACY"
  );

  const begin = "<!-- A1-FACTS-BEGIN -->";

  const end = "<!-- A1-FACTS-END -->";

  assert.equal(
    text.split(begin).length,
    2,
    "A1_DOCUMENT_FACTS_BEGIN"
  );

  assert.equal(
    text.split(end).length,
    2,
    "A1_DOCUMENT_FACTS_END"
  );

  const startIndex = text.indexOf(begin);

  const endIndex = text.indexOf(end);

  assert(
    startIndex >= 0 && endIndex > startIndex,
    "A1_DOCUMENT_FACTS_ORDER"
  );

  const actual = text.slice(
    startIndex + begin.length,
    endIndex
  );

  const expected = [
    "",
    "```text",
    ...disclosureFacts(receipt),
    "```",
    "",
  ].join("\n");

  assert.equal(
    actual,
    expected,
    "A1_DOCUMENT_FACTS_CONFLICT"
  );

  const prose =
    text.slice(0, startIndex) +
    text.slice(endIndex + end.length);

  for (const claim of [
    "仅验证 Codex CLI 运行时",
    "未验证交互式 GUI/TUI 审批弹窗",
    "历史 v0.4.0 发行快照不变",
    "默认只读策略先于预演账本消费",
    "不构成预演凭据已被消费的证明",
    "未进行内核级抓包",
    "未独立核验供应商计费后台",
    "不宣称零网络连接尝试",
    "后台 Responses WebSocket 连接失败",
    "不是实际 PCB 三方对账",
    "不是官方 DFM 认证",
    "未执行修复或迁移写入",
    "未实施实物打样与上电测试",
    "离线复核不重新执行真实宿主或 EDA",
    "SERVER_READ_ONLY",
    "PREVIEW_REQUIRED",
    "ALIAS_REQUIRED",
    "NO_CHANGE",
    "PARTIAL_SUPPORT",
    "DRY_RUN",
    "271384200",
    "C5446",
    "C2891839",
    "416.554",
    "5/5",
    "60/60",
    "18/18",
    "7/7",
    "acceptance-v1.json",
    "node scripts/p1-host/run.ts published",
  ]) {
    assert(
      prose.includes(claim),
      "A1_DOCUMENT_DISCLOSURE_MISSING"
    );
  }

  for (const name of TOOL_NAMES) {
    assert(
      prose.includes(name),
      "A1_DOCUMENT_TOOL_MISSING"
    );
  }

  const mentioned = [
    ...new Set(
      prose.match(/\bveriboard_[a-z_]+\b/g) ?? []
    ),
  ].sort();

  assert.deepEqual(
    mentioned,
    [...TOOL_NAMES],
    "A1_DOCUMENT_TOOL_SET"
  );

  assert(
    !/(?:interactiveHostGuiApprovalUiVerified|historicalV040ThirdPartyHostExecution|previewConsumptionVerified|zeroNetworkAttemptsClaimed|networkCapturePerformed|independentBillingVerification|userSessionInvocationPerformed|allowApply)\s*[:=]\s*true\b/i
      .test(text),
    "A1_DOCUMENT_FALSE_POSITIVE"
  );

  assert(
    !/(?:thirdPartyHostCliRuntimeVerified|userHostConfigUntouched|userSessionsUnchanged|websocketFailureObserved)\s*[:=]\s*false\b/i
      .test(text),
    "A1_DOCUMENT_FALSE_NEGATIVE"
  );

  assert(
    !/hardwareRelease\s*[:=]\s*["']?(?:PASS|GO|RELEASED)\b/i
      .test(text),
    "A1_DOCUMENT_HARDWARE_RELEASE"
  );

  assert(
    !/(?:externalModelCalls|grokCalls|modelCalls|publicationCount|originalChangedBytes|turnStartRequests)\s*[:=]\s*[1-9]\d*/i
      .test(text),
    "A1_DOCUMENT_ZERO_CONTRADICTION"
  );
}

export function loadAcceptanceDocument(): string {
  const bytes = readPublicFile(
    PUBLIC_DOCUMENT,
    128 * 1024
  );

  return new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
}

export function verifyPublishedEvidence() {
  const receipt = loadPublishedReceipt();

  verifyPublishedSources();

  const document = loadAcceptanceDocument();

  validateAcceptanceDocument(
    document,
    receipt
  );

  return Object.freeze({
    verified: true,

    phase: "A1_PUBLISHED_OFFLINE_VERIFICATION",

    verificationMode:
      "PINNED_RECEIPT_SOURCE_AND_DISCLOSURE_REPLAY",

    baselineCommit: receipt.baselineCommit,

    runId: receipt.runId,

    receiptBytes: A1_PIN.bytes,

    receiptSha256: A1_PIN.sha256,

    documentSha256: sha256(document),

    durationMs: A1_PIN.durationMs,

    originalReceiptByteExact: true,

    publishedInputTreesRecomputed: 3,

    publishedCases: receipt.passed.length,

    discoveredTools: receipt.discovery.tools.length,

    distinctCalledTools:
      new Set(receipt.toolCalls).size,

    toolCalls: receipt.toolCalls.length,

    rpcRequests: receipt.host.rpcRequests,

    selectedOperationCount:
      receipt.migration.selectedOperationCount,

    openedHeadlessSessions:
      receipt.openedHeadlessSessions,

    confirmedClosedSessions:
      receipt.confirmedClosedSessions,

    sourceTreeChecks:
      receipt.checkpoints.length * 5,

    originalChangedBytes:
      receipt.originalChangedBytes,

    publicationCount:
      receipt.publicationCount,

    websocketFailureObserved:
      receipt.host.websocketFailureObserved,

    externalModelCalls:
      receipt.externalModelCalls,

    grokCalls:
      receipt.grokCalls,

    thirdPartyHostCliRuntimeVerified:
      receipt.thirdPartyHostCliRuntimeVerified,

    interactiveHostGuiApprovalUiVerified:
      receipt.interactiveHostGuiApprovalUiVerified,

    historicalV040ThirdPartyHostExecution:
      receipt.historicalV040ThirdPartyHostExecution,

    realHostExecutedByVerification: false,

    realEdaExecutedByVerification: false,

    newExternalModelCalls: 0,

    hardwareRelease: "HOLD",
  });
}

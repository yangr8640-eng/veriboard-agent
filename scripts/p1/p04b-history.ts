import assert from "node:assert/strict";

import {
  createHash,
} from "node:crypto";

import {
  lstatSync,
  readFileSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  checkedRegular,
} from "../../apps/project-workspace/src/tree.ts";

import {
  ROOT,
  BASE_COMMIT,

  repoGit,
  gitObjectId,
  jsonBytes,
} from "../p0-4b/registry.ts";

export const FREEZE =
  "75e8dc2ee49f7e59df6c886ceb6101460633520a";

export const PRODUCT =
  "9922c37c724f59e3f6719e63fc000af3eb1acc2d";

export const EVIDENCE_COMMIT =
  "23a63982666291020c8fdef5064373b2a4b44ff6";

export const HISTORICAL_RUNNER_SHA256 =
  "63516b9ada0d700fc6d6c8f6fd8759144e87e4b7a85ac060b5d2d7ca1632f488";

export const PUBLIC_EVIDENCE_SHA256 =
  "7d7a02dfe80655f634bbaac0c5e358c7e4635bc5cf772fdb772f0f184bdb949a";

export const RUNNER_FILES = Object.freeze([
  "formal-base.ts",
  "formal-oracle.ts",
  "formal-wire.ts",
  "formal-controls.ts",
  "acceptance.ts",
  "verify-evidence.ts",
  "acceptance.test.ts",
  "run.ts",
] as const);

export type P04bBoundaryMode =
  | "successor"
  | "formal";

const P04B = "scripts/p0-4b";

const DOCS = "docs/p0-4b";

const CORE_PATHS = Object.freeze([
  "packages",
  "fixtures",
  "benchmarks",

  "scripts/3c",
  "scripts/p0-1",
  "scripts/p0-2",
  "scripts/p0-3",

  "scripts/verify-llm-cache.ts",
  "scripts/judge-3c.ps1",

  "package.json",
] as const);

const PRODUCT_TESTS = Object.freeze([
  "scripts/p0-4b/service-applicability.test.ts",
  "scripts/p0-4b/studio-applicability.test.ts",
] as const);

/**
 * 仅允许本次升级所需的三个运行器文件演进。
 *
 * 其余历史运行器、登记文件、测试及文档
 * 均继续绑定 EVIDENCE_COMMIT。
 *
 * 此豁免只存在于 successor 模式。
 */
const SUCCESSOR_RUNNER_FILES = new Set<string>([
  "scripts/p0-4b/formal-base.ts",

  "scripts/p0-4b/run.ts",

  "scripts/p0-4b/verify-evidence.ts",
]);

const DOCUMENT_PINS = new Map<string, string>([
  [
    "docs/p0-4b/PROTOCOL.md",

    "dfa9480ee63c87b51cd490d40c329a269fb8f3b2a606167f6587fb112cdf7b66",
  ],

  [
    "docs/p0-4b/THIRD_PARTY_NOTICES.md",

    "bbbf273f0cca6756e3aad6cdf49122fddf5154e4c20b282cf8040a409fc3841c",
  ],

  [
    "docs/p0-4b/ACCEPTANCE.md",

    "85b24563016471650e6e3fa5f55baddc362a3121ad3505c763684c9987f075e6",
  ],

  [
    "docs/p0-4b/evidence-v1.json",

    PUBLIC_EVIDENCE_SHA256,
  ],
]);

type Inventory = Map<string, string>;

function digest(bytes: Uint8Array): string {
  return createHash("sha256")
    .update(bytes)
    .digest("hex");
}

function gitText(
  ...args: string[]
): string {
  return repoGit(...args)
    .toString("ascii")
    .trim();
}

function nulRecords(
  bytes: Buffer
): string[] {
  if (bytes.length === 0) {
    return [];
  }

  assert.equal(
    bytes[bytes.length - 1],

    0,

    "P04B_GIT_RECORD_TRUNCATED"
  );

  const text = new TextDecoder(
    "utf-8",

    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(bytes);

  const records = text.split("\0");

  assert.equal(
    records.pop(),

    ""
  );

  assert(
    records.every((record) => record.length > 0),

    "P04B_EMPTY_GIT_RECORD"
  );

  return records;
}

function currentHead(): string {
  const head = gitText(
    "rev-parse",

    "--verify",

    "HEAD^{commit}"
  );

  assert.match(
    head,

    /^[a-f0-9]{40}$/,

    "P04B_HEAD_INVALID"
  );

  return head;
}

function requireParent(
  commit: string,

  parent: string,

  code: string
): void {
  assert.equal(
    gitText(
      "show",

      "-s",

      "--format=%P",

      commit
    ),

    parent,

    code
  );
}

function requireUnchanged(
  from: string,

  to: string,

  paths: readonly string[],

  code: string
): void {
  assert(
    paths.length > 0,

    "P04B_EMPTY_PROTECTED_SCOPE"
  );

  const changed = repoGit(
    "diff",

    "--no-ext-diff",

    "--no-textconv",

    "--no-renames",

    "--ignore-submodules=none",

    "--name-only",

    "-z",

    from,

    to,

    "--",

    ...paths
  );

  assert.equal(
    changed.length,

    0,

    code
  );
}

/**
 * 身份字符串同时包含 Git mode 和 Blob OID。
 *
 * revision === null 表示读取 index。
 * 未合并暂存区、子模块及符号链接均拒绝。
 */
function inventory(
  revision: string | null,

  paths: readonly string[]
): Inventory {
  const indexed = revision === null;

  const bytes = indexed
    ? repoGit(
        "ls-files",

        "--stage",

        "-z",

        "--",

        ...paths
      )

    : repoGit(
        "ls-tree",

        "-r",

        "-z",

        "--full-tree",

        revision,

        "--",

        ...paths
      );

  const result: Inventory = new Map();

  for (const record of nulRecords(bytes)) {
    const match = indexed
      ? /^(100644|100755) ([a-f0-9]{40}) 0\t([\s\S]+)$/u
          .exec(record)

      : /^(100644|100755) blob ([a-f0-9]{40})\t([\s\S]+)$/u
          .exec(record);

    assert(
      match,

      indexed
        ? "P04B_INDEX_ENTRY_INVALID"
        : "P04B_TREE_ENTRY_INVALID"
    );

    const path = match[3]!;

    assert(
      !result.has(path),

      "P04B_DUPLICATE_GIT_PATH"
    );

    result.set(
      path,

      match[1]! + " " + match[2]!
    );
  }

  return result;
}

/**
 * 读取不可变 Git 对象。
 *
 * repoGit() 已禁用 replace objects、交互认证、
 * 外部 Git 协议及按需拉取。
 */
function archiveBlob(
  path: string,

  expected: Inventory
): Buffer {
  const identity = expected.get(path);

  assert(
    identity,

    "P04B_ARCHIVE_ENTRY_MISSING:" + path
  );

  const bytes = repoGit(
    "cat-file",

    "blob",

    EVIDENCE_COMMIT + ":" + path
  );

  assert.equal(
    gitObjectId("blob", bytes),

    identity.slice(7),

    "P04B_ARCHIVE_BLOB_DRIFT:" + path
  );

  return bytes;
}

function verifyArchive(
  expected: Inventory
) {
  const entries = RUNNER_FILES.map(
    (name) => {
      const path = P04B + "/" + name;

      const bytes = archiveBlob(
        path,

        expected
      );

      return [
        name,

        digest(bytes),
      ];
    }
  );

  const historicalRunnerSha256 = digest(
    jsonBytes(entries)
  );

  assert.equal(
    historicalRunnerSha256,

    HISTORICAL_RUNNER_SHA256,

    "P04B_HISTORICAL_RUNNER_DIGEST_DRIFT"
  );

  const archivedDocuments = [
    ...expected.keys(),
  ].filter(
    (path) => path.startsWith(DOCS + "/")
  );

  assert.deepEqual(
    archivedDocuments.sort(),

    [...DOCUMENT_PINS.keys()].sort(),

    "P04B_ARCHIVED_DOCUMENT_SET_DRIFT"
  );

  for (const [path, pin] of DOCUMENT_PINS) {
    const bytes = archiveBlob(
      path,

      expected
    );

    assert.equal(
      digest(bytes),

      pin,

      "P04B_ARCHIVED_DOCUMENT_DIGEST_DRIFT:" +
        path
    );

    if (path === DOCS + "/evidence-v1.json") {
      const evidence = JSON.parse(
        new TextDecoder(
          "utf-8",

          { fatal: true }
        ).decode(bytes)
      ) as Record<string, unknown>;

      assert.equal(
        evidence.runnerSha256,

        historicalRunnerSha256,

        "P04B_ARCHIVE_RUNNER_BINDING_DRIFT"
      );

      assert.equal(
        evidence.protocolCommit,

        FREEZE,

        "P04B_ARCHIVE_PROTOCOL_BINDING_DRIFT"
      );

      assert.equal(
        evidence.productCommit,

        PRODUCT,

        "P04B_ARCHIVE_PRODUCT_BINDING_DRIFT"
      );

      assert.equal(
        evidence.hardwareRelease,

        "HOLD",

        "P04B_ARCHIVE_RELEASE_DRIFT"
      );
    }
  }

  return {
    historicalRunnerSha256,

    historicalRunnerFiles:
      RUNNER_FILES.length,

    historicalDocumentFiles:
      DOCUMENT_PINS.size,

    evidenceSha256:
      PUBLIC_EVIDENCE_SHA256,
  };
}

/**
 * 对工作树重新计算原始 Git Blob 身份。
 *
 * 不依赖 git diff 的 stat 快速路径，避免
 * assume-unchanged、skip-worktree、
 * 文本过滤器或换行规范化隐藏磁盘漂移。
 */
function verifyWorkingBlob(
  path: string,

  expected: string,

  lane: string
): void {
  const code = lane + "_WORKTREE_DRIFT";

  try {
    const file = checkedRegular(
      join(ROOT, path)
    );

    const before = lstatSync(
      file,

      { bigint: true }
    );

    assert(
      before.isFile() &&
        !before.isSymbolicLink() &&
        before.nlink === 1n
    );

    const bytes = readFileSync(file);

    const after = lstatSync(
      checkedRegular(file),

      { bigint: true }
    );

    assert(
      after.isFile() &&
        after.nlink === 1n &&

        before.dev === after.dev &&
        before.ino === after.ino &&

        before.size === after.size &&
        before.mode === after.mode &&

        before.mtimeNs === after.mtimeNs &&
        before.ctimeNs === after.ctimeNs &&

        BigInt(bytes.length) === before.size
    );

    assert.equal(
      gitObjectId("blob", bytes),

      expected.slice(7)
    );

    if (process.platform !== "win32") {
      const executable =
        (before.mode & 0o100n) !== 0n;

      assert.equal(
        executable,

        expected.startsWith("100755 ")
      );
    }

    const pin = DOCUMENT_PINS.get(path);

    if (pin !== undefined) {
      assert.equal(
        digest(bytes),

        pin
      );
    }
  } catch (cause) {
    throw new Error(
      code + ":" + path,

      { cause }
    );
  }
}

/**
 * 这里只豁免项目已经定义的独立分发缓存。
 *
 * 已跟踪文件的 HEAD/index 身份不受此豁免影响。
 * 3C holdout 的存在状态、数量及摘要由
 * verifyFrozenBoundary + assertP03HoldoutLayout
 * 继续负责。
 *
 * 3D 本地历史录制保持原有独立管理范围。
 */
function localCacheArtifact(
  path: string
): boolean {
  return (
    path ===
      "fixtures/stress-3c-planner-cache/holdout-v1.sha256" ||

    path.startsWith(
      "fixtures/stress-3c-planner-cache/holdout-v1/"
    ) ||

    /^fixtures\/ablation-3d-llm-cache\/v(?:[1-9]|10)\//
      .test(path)
  );
}

function laneFor(
  path: string,

  mode: P04bBoundaryMode
): string | null {
  if (
    path === "apps" ||
    path.startsWith("apps/")
  ) {
    return mode === "formal"
      ? "P04B_FORMAL_PRODUCT"
      : null;
  }

  if (SUCCESSOR_RUNNER_FILES.has(path)) {
    return mode === "formal"
      ? "P04B_FORMAL_RUNNER"
      : null;
  }

  return "P04B_FROZEN";
}

function verifyExternalPins(): void {
  for (const [actual, expected] of [
    [
      process.env.VB_P04B_EVIDENCE_COMMIT,

      EVIDENCE_COMMIT,
    ],

    [
      process.env.VB_P04B_HISTORICAL_RUNNER_SHA256,

      HISTORICAL_RUNNER_SHA256,
    ],

    [
      process.env.VB_P04B_EVIDENCE_SHA256,

      PUBLIC_EVIDENCE_SHA256,
    ],
  ] as const) {
    if (actual !== undefined) {
      assert.equal(
        actual,

        expected,

        "P04B_EXTERNAL_HISTORY_ANCHOR_MISMATCH"
      );
    }
  }
}

/**
 * P0-4B 历史产品及证据身份检查。
 *
 * 调用方仍须执行原有 verifyHistory()、
 * verifyFrozenBoundary()、入口及缓存检查。
 */
export function inspectP04bHistory(
  mode: P04bBoundaryMode
) {
  assert(
    mode === "successor" ||
      mode === "formal",

    "P04B_BOUNDARY_MODE_INVALID"
  );

  verifyExternalPins();

  const head = currentHead();

  requireParent(
    FREEZE,

    BASE_COMMIT,

    "P04B_FREEZE_PARENT_CHANGED"
  );

  requireParent(
    PRODUCT,

    FREEZE,

    "P04B_PRODUCT_PARENT_CHANGED"
  );

  requireParent(
    EVIDENCE_COMMIT,

    PRODUCT,

    "P04B_EVIDENCE_PARENT_CHANGED"
  );

  try {
    repoGit(
      "merge-base",

      "--is-ancestor",

      EVIDENCE_COMMIT,

      head
    );
  } catch (cause) {
    throw new Error(
      "P04B_EVIDENCE_NOT_ANCESTOR",

      { cause }
    );
  }

  const registration = inventory(
    FREEZE,

    [P04B]
  );

  assert.equal(
    registration.size,

    24,

    "P04B_FROZEN_REGISTRATION_COUNT"
  );

  const registeredPaths = [
    ...registration.keys(),
  ];

  requireUnchanged(
    FREEZE,

    PRODUCT,

    registeredPaths,

    "P04B_PRODUCT_REGISTRATION_DRIFT"
  );

  requireUnchanged(
    PRODUCT,

    EVIDENCE_COMMIT,

    [
      "apps",

      ...CORE_PATHS,

      ...PRODUCT_TESTS,

      ...registeredPaths,
    ],

    "P04B_EVIDENCE_PRODUCT_DRIFT"
  );

  const paths = [
    ...CORE_PATHS,

    P04B,

    DOCS,

    ...(
      mode === "formal"
        ? ["apps"]
        : []
    ),
  ];

  const expected = inventory(
    EVIDENCE_COMMIT,

    paths
  );

  for (const [path, identity] of registration) {
    assert.equal(
      expected.get(path),

      identity,

      "P04B_REGISTRATION_ARCHIVE_DRIFT:" +
        path
    );
  }

  for (const path of PRODUCT_TESTS) {
    assert(
      expected.has(path),

      "P04B_PRODUCT_TEST_MISSING:" + path
    );
  }

  const archive = verifyArchive(expected);

  const committed = head === EVIDENCE_COMMIT
    ? expected
    : inventory(head, paths);

  const staged = inventory(
    null,

    paths
  );

  const allPaths = new Set([
    ...expected.keys(),

    ...committed.keys(),

    ...staged.keys(),
  ]);

  let protectedFiles = 0;

  for (const path of allPaths) {
    const lane = laneFor(
      path,

      mode
    );

    if (lane === null) continue;

    const identity = expected.get(path);

    assert.equal(
      committed.get(path),

      identity,

      lane + "_HEAD_DRIFT:" + path
    );

    assert.equal(
      staged.get(path),

      identity,

      lane + "_INDEX_DRIFT:" + path
    );

    assert(
      identity !== undefined,

      lane + "_UNREGISTERED_PATH:" + path
    );

    verifyWorkingBlob(
      path,

      identity,

      lane
    );

    protectedFiles++;
  }

  // 不使用 --exclude-standard。
  // 被 .gitignore 或 .git/info/exclude 隐藏的
  // 额外受保护脚本同样必须发现。
  const extras = nulRecords(
    repoGit(
      "-c",

      "core.untrackedCache=false",

      "ls-files",

      "--others",

      "-z",

      "--",

      ...paths
    )
  );

  for (const path of extras) {
    if (localCacheArtifact(path)) {
      continue;
    }

    const lane = laneFor(
      path,

      mode
    );

    if (lane !== null) {
      throw new Error(
        lane + "_UNTRACKED:" + path
      );
    }
  }

  assert.equal(
    currentHead(),

    head,

    "P04B_HEAD_CHANGED_DURING_VERIFICATION"
  );

  return {
    verified: true as const,

    mode,

    headCommit: head,

    evidenceCommit:
      EVIDENCE_COMMIT,

    productCommit:
      PRODUCT,

    registrationFiles:
      registration.size,

    protectedFiles,

    ...archive,
  };
}

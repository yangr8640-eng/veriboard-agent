import assert from "node:assert/strict";

import {
  test,

  type TestContext,
} from "node:test";

import {
  execFileSync,
  spawnSync,
} from "node:child_process";

import {
  appendFileSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";

import {
  tmpdir,
} from "node:os";

import {
  dirname,
  join,
  resolve,
} from "node:path";

import {
  pathToFileURL,
} from "node:url";

import {
  ROOT,
} from "../p0-4b/registry.ts";

import {
  DOCS,

  runnerDigest,

  successorBoundary,

  assertPublicText,

  readJson,

  type Data,
} from "../p0-4b/formal-base.ts";

import {
  verifyPublicDocument,
  verifyPublicFile,
  verifyPublished,
} from "../p0-4b/verify-evidence.ts";

import {
  EVIDENCE_COMMIT,
  PRODUCT,

  HISTORICAL_RUNNER_SHA256,
  PUBLIC_EVIDENCE_SHA256,

  RUNNER_FILES,
} from "./p04b-history.ts";

type HistoryModule =
  typeof import("./p04b-history.ts");

const UPDATED_RUNNER_FILES = [
  "scripts/p0-4b/formal-base.ts",

  "scripts/p0-4b/run.ts",

  "scripts/p0-4b/verify-evidence.ts",
] as const;

const HISTORY_MODULE =
  "scripts/p1/p04b-history.ts";

const PUBLIC_FILE =
  "docs/p0-4b/evidence-v1.json";

function sandboxEnvironment(
  directory: string
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
  };

  for (const key of Object.keys(env)) {
    if (
      /^GIT_/i.test(key) ||

      /^VB_P04B_/i.test(key) ||

      /^LCEDA_/i.test(key) ||

      key === "NODE_TEST_CONTEXT" ||

      key === "NODE_OPTIONS"
    ) {
      delete env[key];
    }
  }

  env.GIT_TERMINAL_PROMPT = "0";

  env.GIT_ALLOW_PROTOCOL = "file";

  env.GIT_NO_LAZY_FETCH = "1";

  env.GIT_NO_REPLACE_OBJECTS = "1";

  env.GIT_CONFIG_NOSYSTEM = "1";

  env.GIT_CONFIG_GLOBAL = join(
    directory,

    ".git",

    "p1-empty-global-config"
  );

  env.LCEDA_PRO_BIN = join(
    directory,

    ".git",

    "p1-editor-must-not-exist"
  );

  return env;
}

/**
 * 每个调用者获得独立本地克隆。
 *
 * --shared 仅复用源仓不可变 Git 对象，
 * index、工作树、HEAD 和测试提交均在临时仓。
 */
async function sandbox(
  t: TestContext
) {
  const parent = realpathSync.native(
    tmpdir()
  );

  const directory = mkdtempSync(
    join(parent, "vb-p1-boundary-")
  );

  const original = lstatSync(
    directory,

    { bigint: true }
  );

  assert(
    original.isDirectory() &&
      !original.isSymbolicLink()
  );

  t.after(() => {
    const actual = lstatSync(
      directory,

      { bigint: true }
    );

    assert(
      actual.isDirectory() &&
        !actual.isSymbolicLink() &&

        actual.dev === original.dev &&
        actual.ino === original.ino,

      "P1_TEST_SANDBOX_IDENTITY_CHANGED"
    );

    const resolved =
      realpathSync.native(directory);

    const normalize = (value: string) =>
      process.platform === "win32"
        ? resolve(value).toLowerCase()
        : resolve(value);

    assert.equal(
      normalize(resolved),

      normalize(directory)
    );

    assert.equal(
      normalize(dirname(resolved)),

      normalize(parent)
    );

    assert(
      /^vb-p1-boundary-[A-Za-z0-9]{6}$/
        .test(
          resolved.slice(
            dirname(resolved).length + 1
          )
        ),

      "P1_TEST_SANDBOX_NAME_CHANGED"
    );

    rmSync(resolved, {
      recursive: true,

      force: false,

      maxRetries: 5,

      retryDelay: 150,
    });
  });

  const env = sandboxEnvironment(
    directory
  );

  function git(
    ...args: string[]
  ): string {
    return execFileSync(
      "git",

      [
        "--no-replace-objects",

        "-C",

        directory,

        "-c",

        "core.autocrlf=false",

        "-c",

        "core.hooksPath=" +
          join(
            directory,

            ".git",

            "p1-no-hooks"
          ).replaceAll("\\", "/"),

        "-c",

        "user.name=VeriBoard Boundary Test",

        "-c",

        "user.email=boundary@example.invalid",

        "-c",

        "commit.gpgSign=false",

        ...args,
      ],

      {
        cwd: directory,

        env,

        shell: false,

        windowsHide: true,

        timeout: 120_000,

        maxBuffer:
          32 * 1024 * 1024,

        encoding: "utf8",

        stdio: [
          "ignore",

          "pipe",

          "pipe",
        ],
      }
    ).trim();
  }

  git(
    "clone",

    "--quiet",

    "--local",

    "--shared",

    "--no-checkout",

    "--no-tags",

    "--template=",

    "--",

    resolve(ROOT),

    "."
  );

  git(
    "checkout",

    "--quiet",

    "--detach",

    EVIDENCE_COMMIT
  );

  assert.equal(
    git("rev-parse", "HEAD"),

    EVIDENCE_COMMIT
  );

  function path(
    relative: string
  ): string {
    assert(
      relative.length > 0 &&
        !relative.includes("\\") &&
        !relative.startsWith("/") &&
        !relative.includes(":") &&

        relative.split("/").every(
          (part) =>
            part.length > 0 &&
            part !== "." &&
            part !== ".."
        ),

      "P1_TEST_PATH_INVALID"
    );

    return join(
      directory,

      relative
    );
  }

  function copy(
    relative: string
  ): void {
    const target = path(relative);

    mkdirSync(
      dirname(target),

      { recursive: true }
    );

    copyFileSync(
      join(ROOT, relative),

      target
    );
  }

  function append(
    relative: string,

    value = "\n// P1 boundary negative control\n"
  ): void {
    const target = path(relative);

    mkdirSync(
      dirname(target),

      { recursive: true }
    );

    appendFileSync(
      target,

      value,

      "utf8"
    );
  }

  function commit(
    ...files: string[]
  ): void {
    assert(files.length > 0);

    git(
      "add",

      "--",

      ...files
    );

    git(
      "commit",

      "--quiet",

      "--no-gpg-sign",

      "-m",

      "P1 isolated boundary control"
    );
  }

  function restore(
    ...files: string[]
  ): void {
    assert(files.length > 0);

    git(
      "restore",

      "--source=" + EVIDENCE_COMMIT,

      "--staged",

      "--worktree",

      "--",

      ...files
    );
  }

  function cli(
    args: string[],

    overrides: NodeJS.ProcessEnv = {}
  ) {
    const result = spawnSync(
      process.execPath,

      [
        "scripts/p0-4b/run.ts",

        ...args,
      ],

      {
        cwd: directory,

        env: {
          ...env,

          ...overrides,
        },

        shell: false,

        windowsHide: true,

        timeout: 120_000,

        maxBuffer:
          32 * 1024 * 1024,

        encoding: "utf8",

        stdio: [
          "ignore",

          "pipe",

          "pipe",
        ],
      }
    );

    if (result.error) {
      throw result.error;
    }

    assert.equal(
      result.signal,

      null,

      "P1_TEST_CLI_TERMINATED"
    );

    return {
      status: result.status,

      stdout: result.stdout ?? "",

      stderr: result.stderr ?? "",
    };
  }

  copy(HISTORY_MODULE);

  const moduleUrl = pathToFileURL(
    path(HISTORY_MODULE)
  ).href;

  const history = await import(
    moduleUrl
  ) as HistoryModule;

  return {
    directory,

    git,

    path,

    copy,

    append,

    commit,

    restore,

    cli,

    history,
  };
}

test(
  "F01 历史提交、八文件运行器与四文档摘要精确锚定",

  async (t) => {
    const current =
      successorBoundary();

    assert.equal(
      current.verified,

      true
    );

    assert.equal(
      current.evidenceCommit,

      EVIDENCE_COMMIT
    );

    assert.equal(
      current.productCommit,

      PRODUCT
    );

    assert.equal(
      current.frozenFileCount,

      24
    );

    assert.equal(
      current.historicalRunnerFiles,

      8
    );

    assert.equal(
      RUNNER_FILES.length,

      8
    );

    assert.equal(
      current.historicalDocumentFiles,

      4
    );

    assert.equal(
      current.historicalRunnerSha256,

      HISTORICAL_RUNNER_SHA256
    );

    assert.equal(
      current.runnerSha256,

      runnerDigest()
    );

    assert.notEqual(
      current.runnerSha256,

      HISTORICAL_RUNNER_SHA256,

      "P1_PATCH_MUST_NOT_IMPERSONATE_HISTORICAL_RUNNER"
    );

    assert.equal(
      current.runnerMatchesHistorical,

      false
    );

    assert.equal(
      current.formalExecutionAuthorized,

      false
    );

    assert.equal(
      current.rawWorkspaceRechecked,

      false
    );

    assert.equal(
      current.evidenceSha256,

      PUBLIC_EVIDENCE_SHA256
    );

    assert.equal(
      current.publicCacheCount,

      42
    );

    assert(
      current.holdoutCacheCount === 0 ||
        current.holdoutCacheCount === 11
    );

    const published = verifyPublished();

    assert.equal(
      published.evidenceSha256,

      PUBLIC_EVIDENCE_SHA256
    );

    assert.equal(
      published.historicalPinVerified,

      true
    );

    const publicFile = join(
      DOCS,

      "evidence-v1.json"
    );

    const publicEvidence = verifyPublicFile(
      publicFile,

      PUBLIC_EVIDENCE_SHA256
    );

    assert.equal(
      publicEvidence.verified,

      true
    );

    assert.equal(
      publicEvidence.summary.totalRequests,

      75
    );

    assert.throws(
      () => verifyPublicFile(
        publicFile,

        "0".repeat(64)
      ),

      /PUBLIC_EVIDENCE_EXTERNAL_PIN_MISMATCH/
    );

    const forged = readJson<Data>(
      publicFile
    );

    forged.runnerSha256 =
      "0".repeat(64);

    assert.throws(
      () => verifyPublicDocument(
        forged
      ),

      /P04B_PUBLIC_RUNNER_IDENTITY_DRIFT/
    );

    const s = await sandbox(t);

    const historical =
      s.history.inspectP04bHistory(
        "formal"
      );

    assert.equal(
      historical.headCommit,

      EVIDENCE_COMMIT
    );

    assert.equal(
      historical.historicalRunnerSha256,

      HISTORICAL_RUNNER_SHA256
    );

    // 原始八文件保持原样时，历史 freeze
    // 必须仍能计算出实际历史摘要。
    const original = s.cli([
      "freeze",
    ]);

    assert.equal(
      original.status,

      0,

      original.stderr
    );

    assert.equal(
      JSON.parse(original.stdout)
        .runnerSha256,

      HISTORICAL_RUNNER_SHA256
    );

    s.git(
      "checkout",

      "--quiet",

      "--detach",

      PRODUCT
    );

    assert.throws(
      () => s.history.inspectP04bHistory(
        "successor"
      ),

      /P04B_EVIDENCE_NOT_ANCESTOR/
    );

    for (const file of [
      HISTORY_MODULE,

      "scripts/p1/boundary.test.ts",
    ]) {
      assertPublicText(
        readFileSync(
          join(ROOT, file),

          "utf8"
        )
      );
    }
  }
);

test(
  "F02 后继 apps 演进允许，正式产品身份逐层拒绝",

  async (t) => {
    const s = await sandbox(t);

    const source =
      "apps/cli/src/product.ts";

    const added =
      "apps/p1-control/src/example.ts";

    s.append(source);

    assert.doesNotThrow(
      () => s.history.inspectP04bHistory(
        "successor"
      )
    );

    assert.throws(
      () => s.history.inspectP04bHistory(
        "formal"
      ),

      /P04B_FORMAL_PRODUCT_WORKTREE_DRIFT/
    );

    s.git(
      "add",

      "--",

      source
    );

    assert.throws(
      () => s.history.inspectP04bHistory(
        "formal"
      ),

      /P04B_FORMAL_PRODUCT_INDEX_DRIFT/
    );

    s.restore(source);

    s.append(
      added,

      "export const control = true;\n"
    );

    assert.doesNotThrow(
      () => s.history.inspectP04bHistory(
        "successor"
      )
    );

    assert.throws(
      () => s.history.inspectP04bHistory(
        "formal"
      ),

      /P04B_FORMAL_PRODUCT_UNTRACKED/
    );

    s.append(source);

    s.commit(
      source,

      added
    );

    const after =
      s.history.inspectP04bHistory(
        "successor"
      );

    assert.notEqual(
      after.headCommit,

      EVIDENCE_COMMIT
    );

    assert.equal(
      after.historicalRunnerSha256,

      HISTORICAL_RUNNER_SHA256
    );

    assert.throws(
      () => s.history.inspectP04bHistory(
        "formal"
      ),

      /P04B_FORMAL_PRODUCT_HEAD_DRIFT/
    );

    // HEAD 已变化，即使暂存区和磁盘恢复，
    // 正式产品身份仍然必须拒绝。
    s.restore(
      source,

      added
    );

    assert.throws(
      () => s.history.inspectP04bHistory(
        "formal"
      ),

      /P04B_FORMAL_PRODUCT_HEAD_DRIFT/
    );

    assert.doesNotThrow(
      () => s.history.inspectP04bHistory(
        "successor"
      )
    );
  }
);

test(
  "F03 冻结资产提交、暂存、磁盘及隐藏额外文件漂移必拒",

  async (t) => {
    const s = await sandbox(t);

    const check = () =>
      s.history.inspectP04bHistory(
        "successor"
      );

    const document =
      "docs/p0-4b/ACCEPTANCE.md";

    const original = readFileSync(
      s.path(document)
    );

    // 普通磁盘漂移。
    s.append(
      document,

      "\nP1 control\n"
    );

    assert.throws(
      check,

      /P04B_FROZEN_WORKTREE_DRIFT/
    );

    s.restore(document);

    // index 漂移，磁盘恢复为原始字节。
    s.append(
      document,

      "\nP1 staged control\n"
    );

    s.git(
      "add",

      "--",

      document
    );

    writeFileSync(
      s.path(document),

      original
    );

    assert.throws(
      check,

      /P04B_FROZEN_INDEX_DRIFT/
    );

    s.restore(document);

    // Git stat 信任标记不得绕过原始字节校验。
    for (const flag of [
      "assume-unchanged",

      "skip-worktree",
    ]) {
      s.git(
        "update-index",

        "--" + flag,

        "--",

        document
      );

      try {
        s.append(
          document,

          "\nP1 hidden drift\n"
        );

        assert.throws(
          check,

          /P04B_FROZEN_WORKTREE_DRIFT/
        );
      } finally {
        writeFileSync(
          s.path(document),

          original
        );

        s.git(
          "update-index",

          "--no-" + flag,

          "--",

          document
        );
      }
    }

    assert.doesNotThrow(check);

    // 不允许依靠 .git/info/exclude 隐藏脚本。
    const hidden =
      "scripts/p0-4b/private-control.ts";

    s.append(
      ".git/info/exclude",

      "\n/" + hidden + "\n"
    );

    s.append(hidden);

    assert.throws(
      check,

      /P04B_FROZEN_UNTRACKED/
    );

    unlinkSync(
      s.path(hidden)
    );

    // 预登记文件和不可演进的运行器文件。
    for (const path of [
      "scripts/p0-4b/registry.ts",

      "scripts/p0-4b/formal-oracle.ts",

      "scripts/p0-4b/acceptance.ts",

      "scripts/p0-4b/service-applicability.test.ts",

      "scripts/p0-4b/studio-applicability.test.ts",

      "scripts/p0-1/wire-entrypoints.ts",

      "scripts/p0-2/run.ts",

      "scripts/p0-3/run.ts",

      "scripts/3c/frozen-code.ts",

      "packages/eco-engine/src/index.ts",

      "package.json",

      PUBLIC_FILE,
    ]) {
      s.append(path);

      assert.throws(
        check,

        /P04B_FROZEN_WORKTREE_DRIFT/
      );

      s.restore(path);
    }

    // 即使文件未被 Git 跟踪，也不能向受保护目录添加源码。
    for (const path of [
      "fixtures/p1-unregistered.ts",

      "benchmarks/p1-unregistered.ts",

      "packages/p1-unregistered.ts",

      "docs/p0-4b/EXTRA.md",

      "scripts/p0-2/p1-unregistered.ts",
    ]) {
      s.append(path);

      assert.throws(
        check,

        /P04B_FROZEN_UNTRACKED/
      );

      unlinkSync(
        s.path(path)
      );
    }

    assert.doesNotThrow(check);

    // HEAD 漂移，随后将 index 和磁盘恢复为历史内容。
    s.append(
      document,

      "\nP1 committed control\n"
    );

    s.commit(document);

    s.restore(document);

    assert.throws(
      check,

      /P04B_FROZEN_HEAD_DRIFT/
    );
  }
);

test(
  "F04 正式入口拒绝后继运行器，公开复核保持可用",

  async (t) => {
    const s = await sandbox(t);

    for (const path of UPDATED_RUNNER_FILES) {
      s.copy(path);
    }

    // 此时 apps 仍逐字节等于历史 PRODUCT。
    // 仅运行器变化也必须阻断正式实验。
    assert.doesNotThrow(
      () => s.history.inspectP04bHistory(
        "successor"
      )
    );

    assert.throws(
      () => s.history.inspectP04bHistory(
        "formal"
      ),

      /P04B_FORMAL_RUNNER_WORKTREE_DRIFT/
    );

    const locations = [
      "batch-ABC123",

      "batch-DEF456",

      "run-ABC123",

      "browser-control",

      "studio-control",
    ];

    const challenge =
      "0".repeat(64);

    for (const args of [
      ["preflight", ...locations],

      ["accept", ...locations],

      ["verify", challenge],

      ["publish", challenge, challenge],
    ]) {
      const rejected = s.cli(args);

      assert.equal(
        rejected.status,

        1,

        "FORMAL_COMMAND_NOT_REJECTED:" +
          args[0]
      );

      assert.match(
        rejected.stderr,

        /P04B_FORMAL_RUNNER_WORKTREE_DRIFT/,

        "FORMAL_IDENTITY_GATE_NOT_FIRST:" +
          args[0]
      );

      assert.equal(
        rejected.stdout.trim(),

        ""
      );

      assert.equal(
        existsSync(
          s.path(
            ".cache/p0-4b/formal-v1"
          )
        ),

        false,

        "FORMAL_DIRECTORY_CREATED_BY_REJECTED_COMMAND"
      );
    }

    const mismatch = s.cli(
      ["freeze"],

      {
        VB_P04B_EVIDENCE_COMMIT:
          "0".repeat(40),
      }
    );

    assert.equal(
      mismatch.status,

      1
    );

    assert.match(
      mismatch.stderr,

      /P04B_EXTERNAL_HISTORY_ANCHOR_MISMATCH/
    );

    for (const name of [
      "VB_P04B_HISTORICAL_RUNNER_SHA256",

      "VB_P04B_EVIDENCE_SHA256",
    ]) {
      const rejected = s.cli(
        ["freeze"],

        {
          [name]: "0".repeat(64),
        }
      );

      assert.equal(
        rejected.status,

        1
      );

      assert.match(
        rejected.stderr,

        /P04B_EXTERNAL_HISTORY_ANCHOR_MISMATCH/
      );
    }

    // 构造真实后继产品提交。
    const app =
      "apps/cli/src/product.ts";

    s.append(app);

    s.commit(
      app,

      HISTORY_MODULE,

      ...UPDATED_RUNNER_FILES
    );

    const frozen = s.cli([
      "freeze",
    ]);

    assert.equal(
      frozen.status,

      0,

      frozen.stderr
    );

    const result = JSON.parse(
      frozen.stdout
    );

    assert.equal(
      result.historicalRunnerSha256,

      HISTORICAL_RUNNER_SHA256
    );

    assert.equal(
      result.runnerMatchesHistorical,

      false
    );

    assert.equal(
      result.formalExecutionAuthorized,

      false
    );

    assert.equal(
      result.holdoutCacheCount,

      0,

      "ISOLATED_CLONE_MUST_NOT_IMPORT_LOCAL_HOLDOUT"
    );

    const published = s.cli([
      "published",
    ]);

    assert.equal(
      published.status,

      0,

      published.stderr
    );

    const publication = JSON.parse(
      published.stdout
    );

    assert.equal(
      publication.evidenceSha256,

      PUBLIC_EVIDENCE_SHA256
    );

    assert.equal(
      publication.historicalPinVerified,

      true
    );

    assert.equal(
      publication.rawWorkspaceRechecked,

      false
    );

    const strict = s.cli([
      "verify",

      challenge,
    ]);

    assert.equal(
      strict.status,

      1
    );

    assert.match(
      strict.stderr,

      /P04B_FORMAL_PRODUCT_HEAD_DRIFT/
    );

    const portable = s.cli([
      "verify-public",

      PUBLIC_FILE,

      PUBLIC_EVIDENCE_SHA256,
    ]);

    assert.equal(
      portable.status,

      0,

      portable.stderr
    );

    assert.equal(
      JSON.parse(portable.stdout)
        .historicalPinVerified,

      true
    );

    assert.equal(
      existsSync(
        s.path(
          ".cache/p0-4b/formal-v1"
        )
      ),

      false
    );
  }
);

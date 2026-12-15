import assert from "node:assert/strict";

import { test } from "node:test";

import {
  linkSync,

  mkdirSync,

  readdirSync,

  realpathSync,

  symlinkSync,

  writeFileSync,
} from "node:fs";

import { tmpdir } from "node:os";

import { join } from "node:path";

import { runInNewContext } from "node:vm";

import {
  checkedLiveDirectory,

  allocateLiveRun,

  FrozenCacheReadOnlyError,
} from "../../apps/runtime/cache-policy.ts";

import {
  createWorkspace,

  retryDirectoryRename,

  checkedRegular,

  samePath,

  scanTree,

  type ScopedLcedaAdapter,
} from "../../apps/project-workspace/src/index.ts";

import {
  diagnoseEngine,

  PRODUCT_INVENTORY_JS,

  type EngineProbe,
} from "../../apps/engineering-service/src/index.ts";

import {
  requireSynthesisRuntime,
} from "../../apps/engineering-service/src/synthesis.ts";

import type {
  DoctorStatus,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  REPO_ROOT,
} from "../../apps/runtime/path-policy.ts";

import {
  assertWritableLocation,
} from "../../apps/project-workspace/src/tree.ts";

import {
  temporaryDirectory,
} from "./helpers.ts";

import {
  assertP03HoldoutLayout,
} from "./run.ts";

function fakeAdapter(
  closeConfirmed = true
): ScopedLcedaAdapter {
  const sid = "offline-owned-sid";

  return {
    receipts: closeConfirmed
      ? [{
          sessionId: sid,
          closed: true,
          headless: true,
          origin: "cli",
          pathVerified: true,
        }]
      : [],

    lifecycle: [{
      sessionId: sid,

      status: closeConfirmed
        ? "CALLBACK_FAILED_CLOSED"
        : "CLOSE_UNCONFIRMED",

      originVerified: true,
      pathVerified: true,

      callbackEntered: true,
      callbackSucceeded: false,

      closeConfirmed,
    }],

    async withHeadlessSession(
      fn: (id: string) => Promise<unknown>
    ) {
      const value = await fn(sid);

      if (!closeConfirmed) {
        throw new Error(
          "SESSION_CLOSE_UNCONFIRMED:offline-owned-sid"
        );
      }

      return value;
    },

    async confirmOwnership() {
      return {};
    },

    noteCallbackFailure() {},
  } as unknown as ScopedLcedaAdapter;
}

function makeWorkspace() {
  const temp = temporaryDirectory();

  const source = join(temp.root, "source");

  mkdirSync(source);

  writeFileSync(
    join(source, "example.eprj3"),

    '{"test":true}\n'
  );

  writeFileSync(
    join(source, "board.epcb2"),

    "baseline"
  );

  const baseline = scanTree(source);

  const workspace = createWorkspace(
    source,

    join(temp.root, "workspaces")
  );

  return {
    temp,
    source,
    baseline,
    workspace,
  };
}

function quarantines(root: string): string[] {
  return readdirSync(root).filter(
    (name) => name.startsWith("quarantine-")
  );
}

test("A02 Windows 8.3 与真实临时目录规范化", (t) => {
  const temp = temporaryDirectory();

  try {
    const root = join(
      tmpdir(),

      temp.root.split(/[\\/]/).at(-1)!,

      "live"
    );

    const actual = checkedLiveDirectory(root);

    assert(
      samePath(
        actual,

        realpathSync.native(root)
      )
    );

    const allocated = allocateLiveRun(root);

    assert(
      samePath(
        allocated,

        realpathSync.native(allocated)
      )
    );

    t.diagnostic(JSON.stringify({
      platform: process.platform,

      tempSpellingChanged:
        !samePath(
          tmpdir(),
          realpathSync.native(tmpdir())
        ),

      canonicalRoundTrip: true,
    }));
  } finally {
    temp.dispose();
  }
});

test("A03 冻结路径、目录链接和硬链接拒绝", () => {
  for (const blocked of [
    join(
      REPO_ROOT,

      "scripts",

      "3c"
    ),

    join(
      REPO_ROOT,

      "scripts",

      "3c",

      "forbidden-output"
    ),

    join(
      REPO_ROOT,

      "scripts",

      "verify-llm-cache.ts"
    ),

    join(
      REPO_ROOT,

      "package.json"
    ),

    join(
      REPO_ROOT,

      "benchmarks",

      "stress-3c",

      "src"
    ),

    join(
      REPO_ROOT,

      "packages"
    ),
  ]) {
    assert.throws(
      () => assertWritableLocation(blocked),

      /FROZEN_OUTPUT_LOCATION/
    );
  }

  assert.throws(
    () => checkedLiveDirectory(
      join(REPO_ROOT, "scripts", "3c")
    ),

    /FROZEN_OUTPUT_LOCATION/
  );

  const temp = temporaryDirectory();

  try {
    // A26 留出缓存分发状态回归。
    // 以下仅测试物理状态与计数的一致性。
    // 真实缓存内容继续由 P0-1 verifyPin 校验。
    {
      const directory = join(
        temp.root,

        "holdout-v1"
      );

      const seal = directory + ".sha256";

      // 1. 干净克隆，目录与封存锁同步缺席。
      assert.doesNotThrow(
        () => assertP03HoldoutLayout(
          0,

          directory
        )
      );

      // 2. 物理缺席时不得虚报任何其他计数。
      for (const count of [
        -1,
        1,
        10,
        11,
        12,
        10.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
      ]) {
        assert.throws(
          () => assertP03HoldoutLayout(
            count,

            directory
          ),

          /A26_HOLDOUT_CACHE_COUNT_CHANGED/
        );
      }

      // 3. 仅存在目录，封存锁缺失。
      mkdirSync(directory);

      for (const count of [0, 11]) {
        assert.throws(
          () => assertP03HoldoutLayout(
            count,

            directory
          ),

          /PARTIAL_HOLDOUT_CACHE/
        );
      }

      // 4. 仅存在封存锁，缓存目录缺失。
      const sealOnly = join(
        temp.root,

        "holdout-seal-only"
      );

      writeFileSync(
        sealOnly + ".sha256",

        "layout-test-only\n",

        {
          flag: "wx",
        }
      );

      for (const count of [0, 11]) {
        assert.throws(
          () => assertP03HoldoutLayout(
            count,

            sealOnly
          ),

          /PARTIAL_HOLDOUT_CACHE/
        );
      }

      // 5. 目录与普通封存锁同时存在。
      // 此处仅构造布局测试替身，不构造真实封存证据。
      writeFileSync(
        seal,

        "layout-test-only\n",

        {
          flag: "wx",
        }
      );

      assert.doesNotThrow(
        () => assertP03HoldoutLayout(
          11,

          directory
        )
      );

      // 6. 物理存在时严禁降级为 0 或其他计数。
      for (const count of [
        -1,
        0,
        1,
        9,
        10,
        12,
        11.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
      ]) {
        assert.throws(
          () => assertP03HoldoutLayout(
            count,

            directory
          ),

          /A26_HOLDOUT_CACHE_COUNT_CHANGED/
        );
      }

      // 7. 缓存目录位置被普通文件占用。
      const wrongDirectory = join(
        temp.root,

        "holdout-wrong-directory"
      );

      writeFileSync(
        wrongDirectory,

        "invalid-directory",

        {
          flag: "wx",
        }
      );

      writeFileSync(
        wrongDirectory + ".sha256",

        "layout-test-only\n",

        {
          flag: "wx",
        }
      );

      assert.throws(
        () => assertP03HoldoutLayout(
          11,

          wrongDirectory
        ),

        /A26_HOLDOUT_CACHE_LAYOUT_INVALID/
      );

      // 8. 封存锁位置被目录占用。
      const wrongSeal = join(
        temp.root,

        "holdout-wrong-seal"
      );

      mkdirSync(wrongSeal);

      mkdirSync(wrongSeal + ".sha256");

      assert.throws(
        () => assertP03HoldoutLayout(
          11,

          wrongSeal
        ),

        /A26_HOLDOUT_CACHE_LAYOUT_INVALID/
      );

      // 9. 不允许使用目录链接或 Windows Junction。
      const linkedDirectory = join(
        temp.root,

        "holdout-linked-directory"
      );

      symlinkSync(
        directory,

        linkedDirectory,

        process.platform === "win32"
          ? "junction"
          : "dir"
      );

      writeFileSync(
        linkedDirectory + ".sha256",

        "layout-test-only\n",

        {
          flag: "wx",
        }
      );

      assert.throws(
        () => assertP03HoldoutLayout(
          11,

          linkedDirectory
        ),

        /A26_HOLDOUT_CACHE_LAYOUT_INVALID/
      );
    }

    const actual = join(temp.root, "actual");

    mkdirSync(actual);

    const alias = join(temp.root, "alias");

    symlinkSync(
      actual,

      alias,

      process.platform === "win32"
        ? "junction"
        : "dir"
    );

    assert.throws(
      () => checkedLiveDirectory(
        join(alias, "child")
      ),

      /LINK|ALIAS/
    );

    assert.throws(
      () => checkedLiveDirectory(
        join(temp.root, "fixtures", "record")
      ),

      FrozenCacheReadOnlyError
    );

    assert.throws(
      () => checkedLiveDirectory(
        join(temp.root, "FiXtUrEs", "record")
      ),

      FrozenCacheReadOnlyError
    );

    const original = join(temp.root, "file-a");

    const hardlink = join(temp.root, "file-b");

    writeFileSync(original, "x");

    linkSync(original, hardlink);

    assert.throws(
      () => checkedRegular(hardlink),

      /PRIVATE_REGULAR_FILE|HARDLINK/
    );

    assert.throws(
      () => checkedLiveDirectory(hardlink),

      /LINK|DIRECTORY/
    );
  } finally {
    temp.dispose();
  }
});

test("A04 只读失败且工作树未改变，省略隔离改名", async () => {
  const {
    workspace: w,
    source,
    baseline,
    temp,
  } = makeWorkspace();

  try {
    await assert.rejects(
      w.read(
        fakeAdapter(),

        async () => {
          throw new Error(
            "EXECUTION_ERROR:SCH_INVENTORY_UNAVAILABLE"
          );
        }
      ),

      /SCH_INVENTORY_UNAVAILABLE/
    );

    assert.equal(w.state, "ROLLED_BACK");

    assert.equal(
      w.recoveryMethod,

      "READ_ONLY_VERIFIED_UNCHANGED"
    );

    assert.deepEqual(quarantines(w.root), []);

    assert.deepEqual(
      scanTree(w.workingDirectory),

      baseline
    );

    assert.deepEqual(
      scanTree(source),
      baseline
    );
  } finally {
    temp.dispose();
  }
});

test("A05 只读回调实际改变副本，强制快照恢复", async () => {
  const {
    workspace: w,
    source,
    baseline,
    temp,
  } = makeWorkspace();

  try {
    await assert.rejects(
      w.read(
        fakeAdapter(),

        async (scope) => {
          writeFileSync(
            join(scope.directory, "board.epcb2"),

            "changed"
          );

          throw new Error("READ_FAILED");
        }
      ),

      /READ_FAILED/
    );

    assert.equal(w.state, "ROLLED_BACK");

    assert.equal(
      w.recoveryMethod,

      "SNAPSHOT_RESTORED"
    );

    assert.equal(
      quarantines(w.root).length,

      1
    );

    assert.deepEqual(
      scanTree(w.workingDirectory),

      baseline
    );

    assert.deepEqual(
      scanTree(source),

      baseline
    );
  } finally {
    temp.dispose();
  }
});

test("A06 会话关闭未确认时禁止恢复改名", async () => {
  const {
    workspace: w,
    source,
    baseline,
    temp,
  } = makeWorkspace();

  try {
    await assert.rejects(
      w.read(
        fakeAdapter(false),

        async () => {
          throw new Error("READ_FAILED");
        }
      ),

      /SESSION_CLOSE_UNCONFIRMED/
    );

    assert.equal(
      w.state,

      "QUARANTINED"
    );

    assert.equal(
      w.recoveryMethod,

      "NONE"
    );

    assert.deepEqual(
      quarantines(w.root),

      []
    );

    assert.deepEqual(
      scanTree(source),

      baseline
    );
  } finally {
    temp.dispose();
  }
});

test("A07 普通与恢复重试预算及不变量失败", async () => {
  for (const profile of [
    "standard",
    "recovery",
  ] as const) {
    let attempts = 0;

    const delays: number[] = [];

    await assert.rejects(
      retryDirectoryRename(
        () => {},

        () => {
          attempts++;

          throw Object.assign(
            new Error("BUSY"),

            {
              code: "EPERM",
              syscall: "rename",
            }
          );
        },

        true,

        async (delay) => {
          delays.push(delay);
        },

        profile
      ),

      /BUSY/
    );

    assert.equal(
      attempts,

      profile === "standard" ? 7 : 11
    );

    assert.equal(
      delays.reduce((a, b) => a + b, 0),

      profile === "standard" ? 1575 : 8075
    );
  }

  let called = false;

  await assert.rejects(
    retryDirectoryRename(
      () => {
        throw new Error("IDENTITY_CHANGED");
      },

      () => {
        called = true;
      },

      true
    ),

    /IDENTITY_CHANGED/
  );

  assert.equal(called, false);
});

function inventory(
  pages: unknown[],

  projectIds = ["project-a"]
) {
  let pageCalls = 0;
  let projectCalls = 0;

  const javascript =
    "(async () => {\n" +
    PRODUCT_INVENTORY_JS +
    "\n})()";

  const promise = runInNewContext(
    javascript,

    {
      __CLI__: {
        args: {
          pageIds: ["sheet-a"],
          pcbIds: ["pcb-a"],
        },
      },

      eda: {
        sys_Timer: {
          setTimeoutTimer(
            _id: string,

            _delay: number,

            done: () => void
          ) {
            done();
          },
        },

        dmt_Project: {
          async waitForReady() {
            return true;
          },

          async getCurrentProjectInfo() {
            const uuid = projectIds[
              Math.min(
                projectCalls++,
                projectIds.length - 1
              )
            ];

            return {
              uuid,

              friendlyName: "demo",

              data: [],
            };
          },
        },

        dmt_Schematic: {
          async getAllSchematicPagesInfo() {
            return pages[
              Math.min(
                pageCalls++,
                pages.length - 1
              )
            ];
          },
        },

        dmt_Pcb: {
          async getAllPcbsInfo() {
            return [{
              uuid: "pcb-a",

              parentProjectUuid: "project-a",
            }];
          },
        },
      },
    },

    {
      timeout: 3_000,
    }
  ) as Promise<{
    projectUuid: string;

    pages: Array<{ uuid: string }>;
  }>;

  return {
    promise,

    calls: () => pageCalls,
  };
}

const sheet = {
  uuid: "sheet-a",

  parentSchematicUuid: "sch-a",
};

test("A08 冷启动非数组和空数组逐步就绪", async () => {
  const probe = inventory([
    null,
    undefined,
    [],
    [sheet],
  ]);

  const read = await probe.promise;

  assert.equal(
    read.projectUuid,

    "project-a"
  );

  assert.equal(
    read.pages[0]!.uuid,

    "sheet-a"
  );

  assert.equal(probe.calls(), 4);

  const stalled = inventory([null]);

  await assert.rejects(
    stalled.promise,

    /PRODUCT_INVENTORY_TIMEOUT/
  );

  assert.equal(stalled.calls(), 96);
});

test("A09 外来 UUID、重复 UUID、活动工程切换阻断", async () => {
  const wrong = inventory([
    [{ uuid: "foreign-page" }],
  ]);

  await assert.rejects(
    wrong.promise,

    /UNEXPECTED_UUID/
  );

  assert.equal(wrong.calls(), 1);

  const duplicate = inventory([
    [sheet, sheet],
  ]);

  await assert.rejects(
    duplicate.promise,

    /INVENTORY_MALFORMED/
  );

  const changed = inventory(
    [[sheet]],

    ["project-a", "project-b"]
  );

  await assert.rejects(
    changed.promise,

    /ACTIVE_PROJECT_CHANGED/
  );
});

test("D01 冷待机、连接、阻塞、不可用四态", async () => {
  const input: EngineProbe = {
    nodeVersion: "24.22.1",

    editorVersion:
      "JLCEDA Pro 4.1.128.eafc08c8",

    runMode: "HALF_OFFLINE",

    health: {
      connected: false,

      bridgeVersion: null,

      versionMatch: null,
    },

    activeSessions: 0,

    sessionInventoryMeasured: true,

    allListedSessionsClosed: true,
  };

  const cold = diagnoseEngine(input);

  assert.equal(
    cold.engineReadiness,

    "COLD_STANDBY"
  );

  assert.equal(cold.engineReady, true);

  assert.equal(
    diagnoseEngine({
      ...input,

      health: {
        connected: true,

        bridgeVersion: "4.1.128.eafc08c8",

        versionMatch: true,
      },
    }).engineReadiness,

    "CONNECTED"
  );

  for (const changed of [
    { runMode: "ONLINE" },

    { nodeVersion: "22.0.0" },

    { activeSessions: 1 },

    { editorVersion: "JLCEDA Pro 4.1.1280" },

    {
      health: {
        connected: false,
        bridgeVersion: null,
        versionMatch: false,
      },
    },
  ]) {
    assert.equal(
      diagnoseEngine({
        ...input,
        ...changed,
      }).engineReadiness,

      "BLOCKED"
    );
  }

  assert.equal(
    diagnoseEngine({
      ...input,

      health: null,
    }).engineReadiness,

    "UNAVAILABLE"
  );

  let version = "JLCEDA Pro 4.1.128.eafc08c8";

  let mode:
    | "HALF_OFFLINE"
    | "ONLINE"
    | "OFFLINE" = "HALF_OFFLINE";

  let health: DoctorStatus = {
    endpoint: "offline-engine",

    connected: false,

    bridgeVersion: null,

    versionMatch: null,

    resultChannel: null,
  };

  const adapter = {
    async getVersionBanner() {
      return version;
    },

    async queryMode() {
      return {
        ok: true as const,

        value: { mode },
      };
    },

    async doctor() {
      return {
        ok: true as const,

        value: structuredClone(health),
      };
    },
  };

  await requireSynthesisRuntime(
    adapter,

    "BEFORE_OPEN"
  );

  await assert.rejects(
    requireSynthesisRuntime(
      adapter,

      "BEFORE_CREATE"
    ),

    /EDITOR_BRIDGE_UNAVAILABLE/
  );

  health = {
    ...health,

    connected: true,

    versionMatch: true,

    bridgeVersion: "4.1.128.eafc08c8",
  };

  await requireSynthesisRuntime(
    adapter,

    "BEFORE_CREATE"
  );

  version = "JLCEDA Pro 4.1.129";

  await assert.rejects(
    requireSynthesisRuntime(
      adapter,

      "BEFORE_OPEN"
    ),

    /UNSUPPORTED_MUTATION_DOMAIN/
  );

  version = "JLCEDA Pro 4.1.128.eafc08c8";

  health.versionMatch = false;

  await assert.rejects(
    requireSynthesisRuntime(
      adapter,

      "BEFORE_CREATE"
    ),

    /EDITOR_BRIDGE_VERSION/
  );

  health.versionMatch = true;

  health.bridgeVersion = "4.1.129";

  await assert.rejects(
    requireSynthesisRuntime(
      adapter,

      "BEFORE_CREATE"
    ),

    /EDITOR_BRIDGE_VERSION/
  );

  health.bridgeVersion = "4.1.128.eafc08c8";

  mode = "ONLINE";

  await assert.rejects(
    requireSynthesisRuntime(
      adapter,

      "BEFORE_CREATE"
    ),

    /UNSUPPORTED_MUTATION_DOMAIN/
  );
});

import assert from "node:assert/strict";

import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";

import {
  basename,
  dirname,
  join,
  win32,
} from "node:path";

import { tmpdir } from "node:os";

import {
  test,
  type TestContext,
} from "node:test";

import type {
  LcedaEnvelope,
  SessionInfo,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  ScopedLcedaAdapter,
  absolutePath,
  assertWritableLocation,
  checkedDirectory,
  checkedRegular,
  createWorkspace,
  diffTrees,
  isVerifiedWindowsShortName,
  readProjectProfile,
  resolveProject,
  retryDirectoryRename,
  samePath,
  scanTree,
  singleBoardProfile,
} from "../../apps/project-workspace/src/index.ts";

function sandbox(t: TestContext) {
  // 保留真实平台 tmpdir 输入，直接覆盖生产路径解析器。
  const parent = checkedDirectory(tmpdir());

  const root = checkedDirectory(
    mkdtempSync(
      join(parent, "vb-p02-test-")
    )
  );

  const initial = lstatSync(root, {
    bigint: true,
  });

  assert(
    initial.isDirectory() &&
      !initial.isSymbolicLink()
  );

  t.after(() => {
    const actual = checkedDirectory(root);

    const current = lstatSync(actual, {
      bigint: true,
    });

    assert(
      current.isDirectory() &&
        !current.isSymbolicLink()
    );

    assert.equal(current.dev, initial.dev);
    assert.equal(current.ino, initial.ino);

    assert(samePath(actual, root));

    assert(
      samePath(dirname(actual), parent)
    );

    assert(
      basename(actual)
        .startsWith("vb-p02-test-")
    );

    rmSync(actual, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  });

  const source = join(root, "source");
  const output = join(root, "outputs");

  mkdirSync(source);
  mkdirSync(join(source, "pcb"));
  mkdirSync(join(source, "empty"));
  mkdirSync(join(source, "sch"));

  const file = join(source, "demo.eprj3");

  writeFileSync(
    file,
    JSON.stringify({
      name: "demo",
      format: "folder",
      profile: {
        boards: {
          b: { uuid: "b" },
        },
        schematics: {
          s: { uuid: "s", board: "b" },
        },
        sheets: {
          p: {
            uuid: "p",
            schematic_uuid: "s",
          },
        },
        pcbs: {
          x: { uuid: "x", board: "b" },
        },
      },
    })
  );

  writeFileSync(
    join(source, "pcb", "PCB1.epcb2"),
    Buffer.from([0, 1, 2, 3, 255])
  );

  writeFileSync(
    join(source, "sch", "P1.esch2"),
    "sample\n"
  );

  return { root, source, output, file };
}

class FakeAdapter extends ScopedLcedaAdapter {
  sessions: SessionInfo[] = [];

  closeCalls: string[] = [];
  opens = 0;

  wrongPath = false;
  reusedId = false;
  unconfirmed = false;

  override async execJson<T>(
    args: string[]
  ): Promise<LcedaEnvelope<T>> {
    if (args[0] === "session" && args[1] === "list") {
      return {
        ok: true,
        value: structuredClone(this.sessions) as T,
      };
    }

    if (args[0] === "open") {
      this.opens++;

      const file = args[args.indexOf("--path") + 1]!;

      const session: SessionInfo = {
        sessionId: this.reusedId
          ? "user-session"
          : `own-${this.opens}`,
        renderId: this.opens,
        status: "alive",
        origin: "cli",
        headless: true,
        path: this.wrongPath
          ? join(dirname(file), "wrong.eprj3")
          : file,
      };

      this.sessions.push(session);

      return {
        ok: true,
        value: structuredClone(session) as T,
      };
    }

    if (args[0] === "session" && args[1] === "close") {
      const id = args[args.indexOf("--session") + 1]!;

      this.closeCalls.push(id);

      const own = this.sessions.find(
        (s) => s.sessionId === id
      );

      assert(own);
      assert.equal(own.origin, "cli");

      if (!this.unconfirmed) own.status = "closed";

      return {
        ok: true,
        value: {} as T,
      };
    }

    throw new Error("UNEXPECTED_MOCK_CLI_CALL");
  }

  override async withHeadlessSession<T>(
    fn: (id: string) => Promise<T>,
    options: {
      path?: string;
      warmUpMs?: number;
    } = {}
  ): Promise<T> {
    return super.withHeadlessSession(
      fn,
      { ...options, warmUpMs: 0 }
    );
  }
}

test("W01 工程文件与根目录定位一致", (t) => {
  const s = sandbox(t);

  assert.deepEqual(
    resolveProject(s.source),
    resolveProject(s.file)
  );

  const profile = readProjectProfile(s.file);

  assert.deepEqual(singleBoardProfile(profile), {
    boardUuid: "b",
    schematicUuid: "s",
    pageUuid: "p",
    pcbUuid: "x",
  });
});

test("W02 完整树摘要含空目录与二进制内容", (t) => {
  const s = sandbox(t);

  const a = scanTree(s.source);

  assert.equal(a.fileCount, 3);
  assert.equal(a.directoryCount, 3);

  assert.deepEqual(scanTree(s.source), a);

  mkdirSync(join(s.source, "another-empty"));

  const delta = diffTrees(a, scanTree(s.source));

  assert.equal(delta.identical, false);
  assert.deepEqual(delta.added, ["another-empty"]);
  assert.equal(delta.changedBytes, null);
});

test("W03 等长度文件篡改必检出", (t) => {
  const s = sandbox(t);

  const a = scanTree(s.source);

  writeFileSync(
    join(s.source, "pcb", "PCB1.epcb2"),
    Buffer.from([0, 1, 2, 3, 254])
  );

  const delta = diffTrees(a, scanTree(s.source));

  assert.deepEqual(delta.modified, ["pcb/PCB1.epcb2"]);
  assert.equal(delta.identical, false);
  assert.notEqual(delta.beforeSha256, delta.afterSha256);
});

test("W04 副本独立，工作目录修改不改变原工程", (t) => {
  const s = sandbox(t);

  const w = createWorkspace(s.file, s.output);

  const before = scanTree(s.source);

  writeFileSync(
    join(w.workingDirectory, "pcb", "PCB1.epcb2"),
    "modified"
  );

  assert.deepEqual(scanTree(s.source), before);

  assert.deepEqual(
    scanTree(join(w.originalDirectory, "project")),
    before
  );

  assert.equal(
    w.checkSource("manual").changedBytes,
    0
  );
});

test("W05 禁止源目录内部输出，拒绝前零写入", (t) => {
  const s = sandbox(t);

  const before = scanTree(s.source);

  assert.throws(
    () => createWorkspace(
      s.file,
      join(s.source, "accidental-output")
    ),
    /OVERLAP/
  );

  assert.deepEqual(scanTree(s.source), before);

  assert.throws(
    () => createWorkspace(s.source, s.root),
    /OVERLAP/
  );
});

test("W06 拒绝 traversal、设备路径、冻结输出", () => {
  assert.throws(
    () => absolutePath("a/../escape"),
    /TRAVERSAL/
  );

  assert.throws(
    () => absolutePath("\\\\?\\C:\\projects"),
    /NETWORK_OR_DEVICE/
  );

  assert.throws(
    () => assertWritableLocation(
      join(tmpdir(), "fixtures", "bad")
    ),
    /FROZEN_CACHE_READ_ONLY/
  );

  assert.throws(
    () => absolutePath("bad:name"),
    /UNSAFE_PATH_SEGMENT|AMBIGUOUS/
  );
});

test("W07 拒绝目录符号链接或 junction", (t) => {
  const s = sandbox(t);

  // 正对照：先证明所有合法父路径均可通过。
  const baseline = scanTree(s.source);

  assert.equal(baseline.fileCount, 3);

  assert.equal(
    resolveProject(s.file).manifestName,
    "demo.eprj3"
  );

  const outside = join(s.root, "outside");

  mkdirSync(outside);

  const sentinel = join(
    outside,
    "sentinel.txt"
  );

  writeFileSync(sentinel, "unchanged");

  const link = join(s.source, "escape");

  symlinkSync(
    outside,
    link,

    process.platform === "win32"
      ? "junction"
      : "dir"
  );

  assert(
    lstatSync(link).isSymbolicLink(),
    "TEST_LINK_NOT_CREATED"
  );

  assert.throws(
    () => createWorkspace(s.file, s.output),

    (error: unknown) =>
      error instanceof Error &&
      error.message === "TREE_LINK_REJECTED"
  );

  assert.equal(
    readFileSync(sentinel, "utf8"),
    "unchanged"
  );

  assert.equal(
    existsSync(s.output),
    false
  );
});

test("W08 拒绝硬链接", (t) => {
  const s = sandbox(t);

  linkSync(
    join(s.source, "pcb", "PCB1.epcb2"),
    join(s.root, "linked-outside")
  );

  assert.throws(
    () => scanTree(s.source),
    /HARDLINK|PRIVATE|UNSAFE/
  );
});

test("W09 多清单工程拒绝歧义定位", (t) => {
  const s = sandbox(t);

  writeFileSync(
    join(s.source, "second.eprj3"),
    "{}"
  );

  assert.throws(
    () => resolveProject(s.file),
    /AMBIGUOUS_PROJECT/
  );
});

test("W10 只读会话无写入且确认关闭", async (t) => {
  const s = sandbox(t);

  const adapter = new FakeAdapter();
  const w = createWorkspace(s.file, s.output);

  const token = await w.read(
    adapter,
    async (scope) => {
      assert(
        samePath(scope.directory, w.workingDirectory)
      );

      assert(
        !samePath(scope.directory, s.source)
      );

      return 123;
    }
  );

  assert.equal(token, 123);
  assert.equal(w.state, "READY");
  assert.equal(adapter.receipts.length, 1);
  assert.equal(adapter.receipts[0]!.closed, true);
});

test("W11 发布要求独立会话和逐字节一致候选", async (t) => {
  const s = sandbox(t);

  const w = createWorkspace(s.file, s.output);
  const adapter = new FakeAdapter();

  const before = scanTree(s.source);

  const tx = await w.transact({
    adapter,

    async write(scope) {
      writeFileSync(
        join(scope.directory, "pcb", "PCB1.epcb2"),
        "new board"
      );

      return { sid: scope.sid };
    },

    async verify(scope, writer) {
      assert.notEqual(scope.sid, writer.sid);

      assert.equal(
        readFileSync(
          join(scope.directory, "pcb", "PCB1.epcb2"),
          "utf8"
        ),
        "new board"
      );

      return { passed: true };
    },
  });

  assert.equal(w.state, "PUBLISHED");

  assert.equal(
    tx.audit.candidateTreeSha256,
    tx.audit.resultTreeSha256
  );

  assert.equal(tx.audit.originalChangedBytes, 0);

  assert.deepEqual(scanTree(s.source), before);

  assert.equal(adapter.receipts.length, 2);
  assert.equal(adapter.closeCalls.length, 2);

  assert(existsSync(tx.projectFile));
});

test("W12 独立复核失败自动恢复 working", async (t) => {
  const s = sandbox(t);

  const w = createWorkspace(s.source, s.output);

  await assert.rejects(
    w.transact({
      adapter: new FakeAdapter(),

      async write(scope) {
        writeFileSync(
          join(scope.directory, "pcb", "PCB1.epcb2"),
          "bad board"
        );

        return true;
      },

      async verify() {
        return { passed: false };
      },
    }),
    /CANDIDATE_VERIFICATION_REJECTED/
  );

  assert.equal(w.state, "ROLLED_BACK");

  assert.deepEqual(
    scanTree(w.workingDirectory),
    w.baseline
  );

  assert.equal(existsSync(w.resultDirectory), false);
});

test("W13 候选重开引起磁盘漂移时不得发布", async (t) => {
  const s = sandbox(t);
  const w = createWorkspace(s.file, s.output);

  await assert.rejects(
    w.transact({
      adapter: new FakeAdapter(),

      async write(scope) {
        writeFileSync(
          join(scope.directory, "pcb", "PCB1.epcb2"),
          "written"
        );

        return true;
      },

      async verify(scope) {
        writeFileSync(
          join(scope.directory, "automatic-editor-write"),
          "unexpected"
        );

        return { passed: true };
      },
    }),
    /CANDIDATE_CHANGED/
  );

  assert.equal(existsSync(w.resultDirectory), false);
});

test("W14 源目录受到外部篡改时严禁覆盖恢复", async (t) => {
  const s = sandbox(t);
  const w = createWorkspace(s.file, s.output);

  await assert.rejects(
    w.transact({
      adapter: new FakeAdapter(),

      async write(scope) {
        writeFileSync(
          join(scope.directory, "pcb", "PCB1.epcb2"),
          "edited"
        );

        // 模拟独立外部进程编辑测试源目录。
        writeFileSync(
          join(s.source, "external-change"),
          "keep me"
        );

        return true;
      },

      async verify() {
        assert.fail("must not verify");
      },
    })
  );

  assert.equal(
    readFileSync(
      join(s.source, "external-change"),
      "utf8"
    ),
    "keep me"
  );

  assert.equal(w.state, "QUARANTINED");
  assert.equal(existsSync(w.resultDirectory), false);

  assert(
    w.checkpoints.some((c) => !c.identical)
  );
});

test("W15 基线清单篡改阻断写会话", async (t) => {
  const s = sandbox(t);
  const w = createWorkspace(s.file, s.output);

  const adapter = new FakeAdapter();

  const manifest = join(
    w.originalDirectory,
    "manifest.json"
  );

  chmodSync(manifest, 0o600);
  writeFileSync(manifest, "{}");

  await assert.rejects(
    w.read(adapter, async () => 1)
  );

  assert.equal(adapter.opens, 0);
  assert.equal(w.state, "QUARANTINED");
});

test("W16 用户 GUI 会话 ID 复用绝不关闭", async (t) => {
  const s = sandbox(t);

  const adapter = new FakeAdapter();

  adapter.sessions.push({
    sessionId: "user-session",
    renderId: 888,
    status: "alive",
    origin: "user",
    headless: false,
    path: s.file,
  });

  adapter.reusedId = true;

  const w = createWorkspace(s.file, s.output);

  await assert.rejects(
    w.read(adapter, async () => {
      assert.fail("must not enter reader");
    })
  );

  assert.deepEqual(adapter.closeCalls, []);
  assert.equal(adapter.sessions[0]!.status, "alive");
  assert.equal(w.state, "QUARANTINED");
});

test("W17 会话路径错配禁写禁发布", async (t) => {
  const s = sandbox(t);

  const adapter = new FakeAdapter();
  adapter.wrongPath = true;

  const w = createWorkspace(s.source, s.output);

  let entered = false;

  await assert.rejects(
    w.read(adapter, async () => {
      entered = true;
    })
  );

  assert.equal(entered, false);
  assert.equal(w.state, "QUARANTINED");
  assert.equal(existsSync(w.resultDirectory), false);
});

test("W18 关闭未确认不得移动仍可能活跃的副本", async (t) => {
  const s = sandbox(t);

  const adapter = new FakeAdapter();
  adapter.unconfirmed = true;

  const w = createWorkspace(s.file, s.output);

  await assert.rejects(
    w.transact({
      adapter,

      async write(scope) {
        writeFileSync(
          join(scope.directory, "pcb", "PCB1.epcb2"),
          "retain on uncertainty"
        );

        return true;
      },

      async verify() {
        assert.fail("must not verify");
      },
    }),
    /SESSION_CLOSE_UNCONFIRMED/
  );

  assert.equal(w.state, "QUARANTINED");

  assert.equal(
    readFileSync(
      join(w.workingDirectory, "pcb", "PCB1.epcb2"),
      "utf8"
    ),
    "retain on uncertainty"
  );

  assert.equal(existsSync(w.resultDirectory), false);
});

function simulatedRenameError(code: string) {
  return Object.assign(
    new Error("simulated rename failure: " + code),
    {
      code,
      syscall: "rename",
    }
  );
}

test("W19 Windows 瞬时改名错误有界重试并重新执行守卫", async () => {
  const delays: number[] = [];
  const checks: number[] = [];

  const transient = [
    "EPERM",
    "EBUSY",
    "EACCES",
  ];

  let attempts = 0;

  await retryDirectoryRename(
    (attempt) => {
      checks.push(attempt);
    },

    () => {
      const code = transient[attempts++];

      if (code) {
        throw simulatedRenameError(code);
      }
    },

    true,

    async (ms) => {
      delays.push(ms);
    }
  );

  assert.equal(attempts, 4);

  assert.deepEqual(
    checks,
    [0, 1, 2, 3]
  );

  assert.deepEqual(
    delays,
    [25, 50, 100]
  );
});

test("W20 永久占用最多七次，保留原始 EPERM", async () => {
  let attempts = 0;
  let checks = 0;

  const delays: number[] = [];

  const failure = simulatedRenameError("EPERM");

  await assert.rejects(
    retryDirectoryRename(
      () => {
        checks++;
      },

      () => {
        attempts++;
        throw failure;
      },

      true,

      async (ms) => {
        delays.push(ms);
      }
    ),

    (error: unknown) => error === failure
  );

  assert.equal(attempts, 7);
  assert.equal(checks, 7);

  assert.deepEqual(
    delays,
    [25, 50, 100, 200, 400, 800]
  );

  assert.equal(
    delays.reduce((sum, n) => sum + n, 0),
    1575
  );
});

test("W21 非瞬时错误、非 Windows 和重试期间门禁失效立即停止", async () => {
  for (const [code, windows] of [
    ["EXDEV", true],
    ["EEXIST", true],
    ["ENOENT", true],
    ["ENOTDIR", true],
    ["EPERM", false],
  ] as const) {
    let attempts = 0;
    let waits = 0;

    const failure = simulatedRenameError(code);

    await assert.rejects(
      retryDirectoryRename(
        () => {},

        () => {
          attempts++;
          throw failure;
        },

        windows,

        async () => {
          waits++;
        }
      ),

      (error: unknown) => error === failure
    );

    assert.equal(attempts, 1);
    assert.equal(waits, 0);
  }

  let attempts = 0;
  let waits = 0;

  await assert.rejects(
    retryDirectoryRename(
      (attempt) => {
        if (attempt === 1) {
          throw new Error(
            "RENAME_SOURCE_IDENTITY_CHANGED"
          );
        }
      },

      () => {
        attempts++;
        throw simulatedRenameError("EBUSY");
      },

      true,

      async () => {
        waits++;
      }
    ),

    /RENAME_SOURCE_IDENTITY_CHANGED/
  );

  assert.equal(attempts, 1);
  assert.equal(waits, 1);

  let guardAttempts = 0;

  await assert.rejects(
    retryDirectoryRename(
      () => {
        guardAttempts++;

        // 即使守卫本身抛出 EPERM，也不得重试。
        throw simulatedRenameError("EPERM");
      },

      () => {
        assert.fail("rename must not execute");
      },

      true,

      async () => {
        assert.fail("guard must not trigger retry");
      }
    ),

    /EPERM/
  );

  assert.equal(guardAttempts, 1);
});

test("W22 回调异常且关闭成功必须同时登记失败与关闭证据", async (t) => {
  const s = sandbox(t);
  const adapter = new FakeAdapter();

  const expected = new Error(
    "PROBE_CALLBACK_FAILED"
  );

  await assert.rejects(
    adapter.withHeadlessSession(
      async () => {
        throw expected;
      },
      { path: s.file }
    ),

    (error: unknown) => error === expected
  );

  assert.equal(adapter.receipts.length, 1);
  assert.equal(adapter.receipts[0]!.closed, true);

  const records = adapter.lifecycle;

  assert.equal(records.length, 1);

  const record = records[0]!;

  assert.equal(
    record.status,
    "CALLBACK_FAILED_CLOSED"
  );

  assert.equal(record.callbackEntered, true);
  assert.equal(record.callbackSucceeded, false);
  assert.equal(record.closeConfirmed, true);
  assert.equal(record.originVerified, true);
  assert.equal(record.pathVerified, true);

  assert.equal(
    record.errorCode,
    "PROBE_CALLBACK_FAILED"
  );

  assert.equal(
    adapter.allSessionsConfirmedClosed,
    true
  );
});

test("W23 工作区包装的失败回调不得误记为成功", async (t) => {
  const s = sandbox(t);

  const adapter = new FakeAdapter();

  const w = createWorkspace(
    s.file,
    s.output
  );

  await assert.rejects(
    w.read(
      adapter,
      async () => {
        throw new Error("PRODUCT_READER_FAILED");
      }
    ),
    /PRODUCT_READER_FAILED/
  );

  assert.equal(w.state, "ROLLED_BACK");

  assert.equal(adapter.lifecycle.length, 1);

  const record = adapter.lifecycle[0]!;

  assert.equal(
    record.status,
    "CALLBACK_FAILED_CLOSED"
  );

  assert.equal(
    record.errorCode,
    "PRODUCT_READER_FAILED"
  );

  assert.equal(record.callbackSucceeded, false);
  assert.equal(record.closeConfirmed, true);
});

test("W24 回调失败叠加关闭未确认必须进入隔离", async (t) => {
  const s = sandbox(t);

  const adapter = new FakeAdapter();

  adapter.unconfirmed = true;

  const w = createWorkspace(
    s.file,
    s.output
  );

  await assert.rejects(
    w.read(
      adapter,
      async () => {
        throw new Error("PRODUCT_READER_FAILED");
      }
    ),
    /SESSION_CLOSE_UNCONFIRMED/
  );

  assert.equal(w.state, "QUARANTINED");

  assert.equal(adapter.receipts.length, 0);

  const record = adapter.lifecycle[0]!;

  assert.equal(
    record.status,
    "CLOSE_UNCONFIRMED"
  );

  assert.equal(record.callbackSucceeded, false);
  assert.equal(record.closeConfirmed, false);

  assert.equal(
    adapter.allSessionsConfirmedClosed,
    false
  );
});

test("W25 生命周期账本返回独立副本", async (t) => {
  const s = sandbox(t);

  const adapter = new FakeAdapter();

  await adapter.withHeadlessSession(
    async () => true,
    { path: s.file }
  );

  const records = adapter.lifecycle;

  records[0]!.status = "OPEN_FAILED";
  records[0]!.closeConfirmed = false;

  assert.equal(
    adapter.lifecycle[0]!.status,
    "CLOSED"
  );

  assert.equal(
    adapter.lifecycle[0]!.closeConfirmed,
    true
  );
});

function simulatedEntry(
  options: {
    ino?: bigint;
    dev?: bigint;
    nlink?: bigint;

    kind?: "directory" | "file";

    symbolic?: boolean;
  } = {}
) {
  const kind = options.kind ?? "directory";

  return {
    dev: options.dev ?? 123n,
    ino: options.ino ?? 456n,
    nlink: options.nlink ?? 1n,

    isDirectory: () => kind === "directory",
    isFile: () => kind === "file",

    isSymbolicLink: () =>
      options.symbolic ?? false,
  };
}

test("W26 Windows 8.3 短名称必须具有真实同一性证据", () => {
  const parent = win32.join(
    "Q:\\",
    "Profiles"
  );

  const short = win32.join(
    parent,
    "ACCOUN~1"
  );

  const actual = win32.join(
    parent,
    "AccountWithLongName"
  );

  const dir = simulatedEntry();

  assert.equal(
    isVerifiedWindowsShortName(
      short,
      actual,
      ["AccountWithLongName"],
      dir,
      dir
    ),
    true
  );

  const shortFile = win32.join(
    parent,
    "PROJEC~1.EPR"
  );

  const actualFile = win32.join(
    parent,
    "ProjectWithLongName.eprj3"
  );

  const file = simulatedEntry({
    kind: "file",
  });

  assert.equal(
    isVerifiedWindowsShortName(
      shortFile,
      actualFile,
      ["ProjectWithLongName.eprj3"],
      file,
      file
    ),
    true
  );
});

test("W27 短名称不得跨父目录、跨设备或跨文件身份", () => {
  const requested =
    "Q:\\Profiles\\ACCOUN~1";

  const canonical =
    "Q:\\Profiles\\AccountWithLongName";

  const names = ["AccountWithLongName"];

  const good = simulatedEntry();

  for (const other of [
    simulatedEntry({ ino: 999n }),
    simulatedEntry({ dev: 999n }),
    simulatedEntry({ ino: 0n }),
    simulatedEntry({ symbolic: true }),
    simulatedEntry({ kind: "file" }),
  ]) {
    assert.equal(
      isVerifiedWindowsShortName(
        requested,
        canonical,
        names,
        good,
        other
      ),
      false
    );
  }

  assert.equal(
    isVerifiedWindowsShortName(
      requested,

      "Q:\\Other\\AccountWithLongName",

      names,
      good,
      good
    ),
    false
  );

  assert.equal(
    isVerifiedWindowsShortName(
      requested,

      "R:\\Profiles\\AccountWithLongName",

      names,
      good,
      good
    ),
    false
  );

  assert.equal(
    isVerifiedWindowsShortName(
      requested,
      canonical,

      [
        "AccountWithLongName",
        "ACCOUN~1",
      ],

      good,
      good
    ),
    false
  );

  assert.equal(
    isVerifiedWindowsShortName(
      requested,
      canonical,

      [],

      good,
      good
    ),
    false
  );
});

test("W28 短名称文件不得放行硬链接", () => {
  const hardlink = simulatedEntry({
    kind: "file",
    nlink: 2n,
  });

  assert.equal(
    isVerifiedWindowsShortName(
      "Q:\\CAD\\PROJEC~1.EPR",
      "Q:\\CAD\\ProjectWithLongName.eprj3",

      ["ProjectWithLongName.eprj3"],

      hardlink,
      hardlink
    ),
    false
  );

  const link = simulatedEntry({
    symbolic: true,
  });

  const dir = simulatedEntry();

  assert.equal(
    isVerifiedWindowsShortName(
      "Q:\\CAD\\OUTPUT~1",
      "Q:\\CAD\\OutputDirectory",

      ["OutputDirectory"],

      link,
      dir
    ),
    false
  );
});

test("W29 原始系统临时目录与原生规范路径往返一致", (t) => {
  const raw = tmpdir();

  const native = realpathSync.native(raw);

  const checked = checkedDirectory(raw);

  assert(
    samePath(checked, native),
    "SYSTEM_TEMP_CANONICALIZATION_FAILED"
  );

  const s = sandbox(t);

  const rawRoot = join(
    raw,
    basename(s.root)
  );

  const rawSource = join(
    rawRoot,
    "source"
  );

  const rawFile = join(
    rawSource,
    "demo.eprj3"
  );

  assert.deepEqual(
    resolveProject(rawSource),
    resolveProject(s.source)
  );

  assert.deepEqual(
    resolveProject(rawFile),
    resolveProject(s.file)
  );

  assert(
    samePath(
      checkedRegular(rawFile),
      realpathSync.native(s.file)
    )
  );

  const rawOutput = join(
    rawRoot,
    "generated-output",
    "new-subdirectory"
  );

  const expected = join(
    s.root,
    "generated-output",
    "new-subdirectory"
  );

  const planned = assertWritableLocation(
    rawOutput
  );

  assert(samePath(planned, expected));

  // 规范化阶段必须保持零写入。
  assert.equal(existsSync(expected), false);

  const workspace = createWorkspace(
    rawFile,
    rawOutput
  );

  assert.equal(workspace.state, "READY");

  assert.deepEqual(
    scanTree(workspace.workingDirectory),
    scanTree(s.source)
  );

  assert.equal(
    workspace.checkSource(
      "SYSTEM_ALIAS_ROUNDTRIP"
    ).changedBytes,
    0
  );

  t.diagnostic(JSON.stringify({
    platform: process.platform,

    tempSpellingChanged:
      !samePath(raw, native),

    windowsAliasObserved:
      process.platform === "win32" &&
      !samePath(raw, native),

    canonicalRoundTrip: true,
  }));
});

test("W30 长短路径混用不得绕过工程目录重叠检查", (t) => {
  const s = sandbox(t);

  const rawSource = join(
    tmpdir(),
    basename(s.root),
    "source"
  );

  const before = scanTree(s.source);

  const nestedOutput = join(
    rawSource,
    "new-output",
    "nested"
  );

  assert.throws(
    () => createWorkspace(
      s.file,
      nestedOutput
    ),

    /WORKSPACE_SOURCE_OVERLAP/
  );

  assert.equal(
    existsSync(join(s.source, "new-output")),
    false
  );

  assert.deepEqual(
    scanTree(s.source),
    before
  );

  const rawFile = join(
    rawSource,
    "demo.eprj3"
  );

  assert.throws(
    () => createWorkspace(
      rawFile,
      join(s.source, "another-output")
    ),

    /WORKSPACE_SOURCE_OVERLAP/
  );

  assert.deepEqual(
    scanTree(s.source),
    before
  );
});

test("W31 形似8.3的真实链接父目录必须拒绝", (t) => {
  const s = sandbox(t);

  const outside = join(
    s.root,
    "another-directory"
  );

  mkdirSync(outside);

  const bad = join(
    s.root,
    "ACCOUN~1"
  );

  symlinkSync(
    outside,
    bad,

    process.platform === "win32"
      ? "junction"
      : "dir"
  );

  assert(
    lstatSync(bad).isSymbolicLink()
  );

  const target = join(
    bad,
    "must-not-be-created"
  );

  assert.throws(
    () => checkedDirectory(bad),

    /PATH_LINK_REJECTED/
  );

  assert.throws(
    () => assertWritableLocation(target),

    /PATH_LINK_REJECTED/
  );

  assert.throws(
    () => createWorkspace(s.file, target),

    /PATH_LINK_REJECTED/
  );

  assert.equal(
    existsSync(
      join(outside, "must-not-be-created")
    ),
    false
  );
});

test("W32 原始临时路径下硬链接与冻结输出继续拒绝", (t) => {
  const s = sandbox(t);

  const rawRoot = join(
    tmpdir(),
    basename(s.root)
  );

  const rawFile = join(
    rawRoot,
    "source",
    "demo.eprj3"
  );

  const link = join(
    s.root,
    "physical-hardlink"
  );

  linkSync(s.file, link);

  assert.throws(
    () => checkedRegular(rawFile),

    /NON_PRIVATE_REGULAR_FILE/
  );

  assert.throws(
    () => resolveProject(rawFile),

    /HARDLINK|NON_PRIVATE/
  );

  const frozenOutput = join(
    rawRoot,
    "fixtures",
    "forbidden"
  );

  assert.throws(
    () => assertWritableLocation(
      frozenOutput
    ),

    /FROZEN_CACHE_READ_ONLY|FROZEN_OUTPUT_LOCATION/
  );

  assert.equal(
    existsSync(join(s.root, "fixtures")),
    false
  );
});

import assert from "node:assert/strict";

import {
  test,
} from "node:test";

import {
  mkdirSync,

  writeFileSync,

  appendFileSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  temporaryDirectory,
} from "../p0-3/helpers.ts";

import {
  twin,
} from "./smt-fixture.ts";

import {
  startMcp,

  type Json,
} from "./mcp-client.ts";

import {
  TOOL_NAMES,

  listTools,

  validateArguments,

  type Data,
} from "../../apps/mcp/src/schema.ts";

import {
  PreviewLedger,

  makeScope,

  PREVIEW_TTL_MS,
} from "../../apps/mcp/src/ledger.ts";

import {
  McpProtocol,

  readFrames,

  MAX_FRAME_BYTES,

  MAX_PENDING,
} from "../../apps/mcp/src/protocol.ts";

import {
  McpEngine,

  parseMcpOptions,
} from "../../apps/mcp/src/engine.ts";

import {
  ProjectRegistry,
} from "../../apps/studio/src/projects.ts";

import {
  engineeringService,
} from "../../apps/engineering-service/src/index.ts";

import {
  spawnSync,
} from "node:child_process";

import {
  ROOT,
} from "../p0-1/common.ts";

const A = "op_" + "a".repeat(64);

const B = "op_" + "b".repeat(64);

const PLAN = "1".repeat(64);

const TREE = "2".repeat(64);

function envelope() {
  return {
    schemaVersion:
      "electrical-envelope-v1" as const,

    provenance:
      "user_confirmed" as const,

    evidenceId:
      "mcp-controlled-test",

    sourceTreeSha256: TREE,

    vinMinMv: 4900,

    vinMaxMv: 5000,

    continuousMa: 75,

    peakMa: 180,

    ambientC: 25,

    outputRangeMv:
      [3135, 3465] as [number, number],

    loadAbsoluteMaximumMv: 3600,

    enableRequirement: {
      mode: "always_on" as const,
    },
  };
}

function fixture(
  execute: () => Promise<Data> =
    async () => ({
      status: "PASS",

      hardwareRelease: "HOLD",
    })
) {
  const frames: Json[] = [];

  let count = 0;

  const protocol = new McpProtocol(
    {
      async call() {
        count++;

        return execute();
      },

      close() {},
    },

    (v) => frames.push(v)
  );

  function raw(text: string) {
    protocol.accept(
      Buffer.from(text)
    );
  }

  function send(
    method: string,

    id?: string | number,

    params?: unknown
  ) {
    raw(
      JSON.stringify({
        jsonrpc: "2.0",

        ...(id !== undefined
          ? { id }
          : {}),

        method,

        ...(params !== undefined
          ? { params }
          : {}),
      })
    );
  }

  function init(
    version = "2025-06-18"
  ) {
    send(
      "initialize",

      0,

      {
        protocolVersion: version,

        capabilities: {},

        clientInfo: {
          name: "test",

          version: "1",
        },
      }
    );

    send("notifications/initialized");
  }

  function doctor(id: number) {
    send(
      "tools/call",

      id,

      { name: "veriboard_doctor" }
    );
  }

  return {
    protocol,

    raw,

    send,

    init,

    doctor,

    frames,

    get count() {
      return count;
    },
  };
}

test("M01 七工具白名单与严格对象 Schema", () => {
  const tools = listTools();

  assert.equal(tools.length, 7);

  assert.deepEqual(
    tools.map((v) => v.name),

    [...TOOL_NAMES]
  );

  for (const tool of tools) {
    assert.equal(
      tool.inputSchema.type,

      "object"
    );

    assert.equal(
      tool.inputSchema.additionalProperties,

      false
    );
  }

  assert.equal(
    tools.filter(
      (t) => t.annotations.readOnlyHint
    ).length,

    5
  );
});

test("M02 生命周期、版本协商及重复初始化", async () => {
  const f = fixture();

  f.send("tools/list", 1);

  assert.equal(f.frames[0].error.code, -32002);

  f.init("2099-01-01");

  assert.equal(
    f.frames.at(-1).result.protocolVersion,

    "2025-11-25"
  );

  f.send("ping", "中文请求");

  assert.deepEqual(
    f.frames.at(-1).result,

    {}
  );

  f.send("initialize", 2, {});

  assert.equal(
    f.frames.at(-1).error.code,

    -32600
  );

  f.send("tools/list", 3);

  assert.equal(
    f.frames.at(-1).result.tools.length,

    7
  );

  await f.protocol.close();
});

test("M03 严格 JSON、重复键、非法帧与非法 ID", async () => {
  const f = fixture();

  f.raw('{"jsonrpc":"2.0","id":1,"id":2,"method":"ping"}');

  assert.equal(
    f.frames.at(-1).error.code,

    -32700
  );

  f.raw('{"jsonrpc":"2.0","id":null,"method":"ping"}');

  assert.equal(
    f.frames.at(-1).error.code,

    -32600
  );

  f.raw('{"jsonrpc":"2.0","id":1,"method":');

  assert.equal(
    f.frames.at(-1).error.code,

    -32700
  );

  f.protocol.accept(
    Buffer.from([0xc3, 0x28])
  );

  assert.equal(
    f.frames.at(-1).error.code,

    -32700
  );

  f.init();

  f.send("shell/execute", 8);

  assert.equal(
    f.frames.at(-1).error.code,

    -32601
  );

  assert.equal(f.count, 0);

  await f.protocol.close();
});

test("M04 通知不产生响应且不能调工具", async () => {
  const f = fixture();

  f.init();

  const before = f.frames.length;

  f.send(
    "tools/call",

    undefined,

    { name: "veriboard_doctor" }
  );

  f.send(
    "notifications/unknown"
  );

  await f.protocol.idle();

  assert.equal(f.count, 0);

  assert.equal(f.frames.length, before);

  await f.protocol.close();
});

test("M05 拒绝模型、脚本、任意路径和伪造回读", () => {
  for (const extra of [
    { llm: "live" },

    { external: {} },

    { raw: {} },

    { bin: "editor" },

    { out: "target" },

    { script: "untrusted" },

    { dryRun: false },

    { cacheDir: "cache" },

    { model: "untrusted" },
  ]) {
    assert.throws(
      () => validateArguments(
        "veriboard_audit",

        {
          project: "board",

          ...extra,
        }
      )
    );
  }

  for (const value of [
    "../board",

    "/tmp/board",

    "X:\\board",

    "a/b",
  ]) {
    assert.throws(
      () => validateArguments(
        "veriboard_verify",

        { project: value }
      )
    );
  }
});

test("M06 dryRun 默认开启与申请参数完整性", () => {
  const request = validateArguments(
    "veriboard_repair",

    { project: "board" }
  );

  assert.equal(request.dryRun, true);

  for (const patch of [
    { dryRun: false },

    { dryRun: "false" },

    { selectedOpIds: [A] },

    { planSha256: PLAN },

    {
      previewId: TREE,

      planSha256: PLAN,

      selectedOpIds: [A, A],
    },

    {
      previewId: TREE,

      planSha256: PLAN,

      selectedOpIds: [],
    },
  ]) {
    assert.throws(
      () => validateArguments(
        "veriboard_repair",

        {
          project: "board",

          ...patch,
        }
      )
    );
  }
});

test("M07 LoadEnvelope 严格字段及边界", () => {
  const valid = {
    project: "board",

    envelope: envelope(),
  };

  assert.equal(
    validateArguments(
      "veriboard_migrate",

      valid
    ).batch,

    100
  );

  for (const patch of [
    { continuousMa: 200 },

    { vinMinMv: 5300 },

    { unexpected: true },

    { enableRequirement: { mode: "gpio" } },

    { outputRangeMv: [3500, 3100] },

    { sourceTreeSha256: "bad" },
  ]) {
    assert.throws(
      () => validateArguments(
        "veriboard_migrate",

        {
          ...valid,

          envelope: {
            ...valid.envelope,

            ...patch,
          },
        }
      )
    );
  }
});

test("M08 一次性凭据绑定动作、项目、源树与约束", () => {
  const ledger = new PreviewLedger();

  const scope = makeScope(
    "migrate",

    "board",

    "id-a",

    TREE,

    {
      batch: 5,

      envelope: envelope(),

      outOfStock: ["C2891839"],
    }
  );

  const token = ledger.issue(
    scope,

    PLAN,

    [A, B],

    false
  );

  const request = {
    ...token,

    dryRun: false,
  };

  for (const wrong of [
    { action: "repair" as const },

    { project: "other" },

    { projectId: "id-b" },

    { sourceTreeSha256: "7".repeat(64) },

    { constraintsSha256: "8".repeat(64) },
  ]) {
    assert.throws(
      () => ledger.consume(
        { ...scope, ...wrong },

        request,

        "apply"
      )
    );
  }

  assert.throws(
    () => ledger.consume(
      scope,

      {
        ...request,

        planSha256: "9".repeat(64),
      },

      "apply"
    )
  );

  ledger.consume(
    scope,

    request,

    "apply"
  );

  assert.throws(
    () => ledger.consume(
      scope,

      request,

      "apply"
    ),

    /CONSUMED/
  );
});

test("M09 子集必须重预演且旧凭据失效", () => {
  const ledger = new PreviewLedger();

  const scope = makeScope(
    "repair",

    "board",

    "id-a",

    TREE,

    {}
  );

  const full = ledger.issue(
    scope,

    PLAN,

    [A, B],

    false
  );

  assert.throws(
    () => ledger.consume(
      scope,

      {
        ...full,

        selectedOpIds: [A],

        dryRun: false,
      },

      "apply"
    ),

    /REPREVIEW/
  );

  ledger.consume(
    scope,

    {
      ...full,

      selectedOpIds: [A],

      dryRun: true,
    },

    "restrict"
  );

  const restricted = ledger.issue(
    scope,

    PLAN,

    [A],

    true
  );

  assert.notEqual(
    restricted.previewId,

    full.previewId
  );

  assert.throws(
    () => ledger.consume(
      scope,

      {
        ...full,

        dryRun: false,
      },

      "apply"
    )
  );

  ledger.consume(
    scope,

    {
      ...restricted,

      dryRun: false,
    },

    "apply"
  );
});

test("M10 凭据有效期、重启及约束摘要", () => {
  let now = 0;

  const ledger = new PreviewLedger(
    () => now
  );

  const scope = makeScope(
    "migrate",

    "board",

    "id",

    TREE,

    {
      batch: 5,

      envelope: envelope(),
    }
  );

  const changed = makeScope(
    "migrate",

    "board",

    "id",

    TREE,

    {
      batch: 6,

      envelope: envelope(),
    }
  );

  assert.notEqual(
    scope.constraintsSha256,

    changed.constraintsSha256
  );

  const token = ledger.issue(
    scope,

    PLAN,

    [A],

    false
  );

  const apply = {
    ...token,

    dryRun: false,
  };

  assert.throws(
    () => new PreviewLedger().consume(
      scope,

      apply,

      "apply"
    )
  );

  now = PREVIEW_TTL_MS;

  assert.throws(
    () => ledger.consume(
      scope,

      apply,

      "apply"
    ),

    /EXPIRED/
  );
});

test("M11 任意跨块拆帧、CRLF 与超长帧后恢复", async () => {
  const first = Buffer.from(
    '{"message":"中文"}\r\n'
  );

  async function* chunks() {
    for (const byte of first) {
      yield Buffer.from([byte]);
    }

    yield Buffer.alloc(
      MAX_FRAME_BYTES + 20,

      0x61
    );

    yield Buffer.from("\n{}\n");
  }

  const frames = [];

  for await (const frame of readFrames(
    chunks()
  )) {
    frames.push(
      frame
        ? Buffer.from(frame).toString("utf8")

        : null
    );
  }

  assert.deepEqual(
    frames,

    [
      '{"message":"中文"}',

      null,

      "{}",
    ]
  );
});

test("M12 单任务串行与 ping 即时响应", async () => {
  const release = Promise.withResolvers<void>();

  const entered = Promise.withResolvers<void>();

  let running = 0;

  let peak = 0;

  const f = fixture(async () => {
    running++;

    peak = Math.max(peak, running);

    entered.resolve();

    await release.promise;

    running--;

    return {
      status: "PASS",

      hardwareRelease: "HOLD",
    };
  });

  f.init();

  f.doctor(1);

  await entered.promise;

  f.doctor(2);

  f.send("ping", 3);

  assert.equal(
    f.frames.at(-1).id,

    3
  );

  assert.equal(f.count, 1);

  release.resolve();

  await f.protocol.idle();

  assert.equal(peak, 1);

  assert.equal(f.count, 2);

  await f.protocol.close();
});

test("M13 队列上限、重复请求与排队取消", async () => {
  const release = Promise.withResolvers<void>();

  const f = fixture(async () => {
    await release.promise;

    return {
      status: "PASS",

      hardwareRelease: "HOLD",
    };
  });

  f.init();

  for (let i = 1; i <= MAX_PENDING; i++) {
    f.doctor(i);
  }

  f.doctor(MAX_PENDING + 1);

  assert.equal(
    f.frames.at(-1).error.code,

    -32001
  );

  f.doctor(1);

  assert.equal(
    f.frames.at(-1).error.code,

    -32600
  );

  f.send(
    "notifications/cancelled",

    undefined,

    { requestId: 2 }
  );

  release.resolve();

  await f.protocol.idle();

  assert.equal(
    f.count,

    MAX_PENDING - 1
  );

  assert(
    f.frames.some(
      (v) =>
        v.id === 2 &&
        v.error?.code === -32800
    )
  );

  await f.protocol.close();
});

test("M14 关闭等待活动任务，未启动任务不得继续执行", async () => {
  const release = Promise.withResolvers<void>();

  const entered = Promise.withResolvers<void>();

  const f = fixture(async () => {
    entered.resolve();

    await release.promise;

    return {
      status: "PASS",

      hardwareRelease: "HOLD",
    };
  });

  f.init();

  f.doctor(1);

  await entered.promise;

  f.doctor(2);

  const closing = f.protocol.close();

  release.resolve();

  await closing;

  assert.equal(f.count, 1);
});

test("M15 启动参数拒绝越权选项", () => {
  for (const args of [
    ["--api-key", "forbidden"],

    ["--llm", "live"],

    ["--script", "untrusted"],

    ["--project", "demo", "../input"],

    ["--project", "result_fake", "invalid"],

    ["--allow-apply", "--allow-apply"],

    ["--json"],
  ]) {
    assert.throws(
      () => parseMcpOptions(args)
    );
  }
});

test("M16 原生与 CLI 真实 stdio 握手及制造包复核", async (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const pack = join(temp.root, "pack");

  mkdirSync(pack);

  const data = twin("B");

  writeFileSync(
    join(pack, "BOM.csv"),

    data.bom
  );

  writeFileSync(
    join(pack, "PickAndPlace.csv"),

    data.cpl
  );

  for (const direct of [false, true]) {
    const client = startMcp(
      [
        "--work-dir",

        join(
          temp.root,

          direct ? "direct" : "cli"
        ),

        "--pack",

        "fab",

        pack,
      ],

      direct
    );

    try {
      await client.initialize();

      const tools = await client.request(
        "tools/list"
      );

      assert.equal(
        tools.result.tools.length,

        7
      );

      const result = await client.call(
        "veriboard_smt_review",

        {
          manufacturing: "fab",

          dnpRefs: ["J1"],
        }
      );

      assert.equal(
        result.status,

        "PARTIAL_SUPPORT"
      );

      assert.equal(
        result.report.summary.factorySmdPads,

        84
      );

      assert.equal(
        result.openedHeadlessSessions,

        0
      );

      assert.equal(
        result.originalChangedBytes,

        null
      );

      assert.equal(
        result.externalModelCalls,

        0
      );

      assert(
        !JSON.stringify(result).includes(
          temp.root
        )
      );
    } finally {
      await client.close();
    }
  }
});

test("M17 真实 stdio 支持域拒绝及源树漂移", async (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const input = join(
    temp.root,

    "invalid"
  );

  mkdirSync(input);

  const file = join(
    input,

    "invalid.eprj3"
  );

  writeFileSync(file, "{}");

  const client = startMcp([
    "--project",

    "board",

    file,

    "--work-dir",

    join(temp.root, "work"),
  ]);

  try {
    await client.initialize();

    const result = await client.call(
      "veriboard_support_level",

      { project: "board" }
    );

    assert.equal(
      result.support.level,

      "L0"
    );

    assert.equal(
      result.status,

      "UNSUPPORTED_DOMAIN"
    );

    assert.equal(
      result.openedHeadlessSessions,

      0
    );

    assert.equal(
      result.originalChangedBytes,

      0
    );

    const denied = await client.call(
      "veriboard_repair",

      {
        project: "board",

        dryRun: false,

        previewId: TREE,

        planSha256: PLAN,

        selectedOpIds: [A],
      }
    );

    assert.equal(
      denied.error,

      "SERVER_READ_ONLY"
    );

    appendFileSync(
      file,

      "\n"
    );

    const drift = await client.call(
      "veriboard_verify",

      { project: "board" }
    );

    assert.equal(
      drift.error,

      "SOURCE_CHANGED_OR_UNAVAILABLE"
    );
  } finally {
    await client.close();
  }
});

test("M18 空参数、未知工具、危险字段不进入工程执行器", async () => {
  const f = fixture();

  f.init();

  for (const [i, value] of [
    { name: "veriboard_create" },

    { name: "veriboard_smt_review" },

    {
      name: "veriboard_audit",

      arguments: {
        project: "source",

        bin: "arbitrary",
      },
    },

    {
      name: "veriboard_repair",

      arguments: {
        project: "source",

        dryRun: false,
      },
    },
  ].entries()) {
    f.send(
      "tools/call",

      i + 10,

      value
    );

    assert.equal(
      f.frames.at(-1).error.code,

      -32602
    );
  }

  await f.protocol.idle();

  assert.equal(f.count, 0);

  await f.protocol.close();
});

test("M19 登记容量达到上限后明确拒绝新工程", (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const registry = new ProjectRegistry(
    join(temp.root, "work")
  );

  const first: string[] = [];

  for (let i = 0; i < 128; i++) {
    const location = join(
      temp.root,

      "source-" + i
    );

    mkdirSync(location);

    writeFileSync(
      join(location, "board.eprj3"),

      "{}"
    );

    assert.equal(
      registry.hasRegistrationSlot(),

      true
    );

    first.push(
      registry.register(location)
        .projectId
    );
  }

  assert.equal(
    registry.hasRegistrationSlot(),

    false
  );

  const extra = join(
    temp.root,

    "extra"
  );

  mkdirSync(extra);

  writeFileSync(
    join(extra, "board.eprj3"),

    "{}"
  );

  assert.throws(
    () => registry.register(extra),

    /STUDIO_PROJECT_LIMIT/
  );

  registry.unregister(first[0]!);

  assert.equal(
    registry.hasRegistrationSlot(),

    true
  );

  registry.register(extra);

  assert.equal(
    registry.hasRegistrationSlot(),

    false
  );
});

test("M20 结果登记满额时零写入器调用", async (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const project = join(
    temp.root,

    "source"
  );

  mkdirSync(project);

  writeFileSync(
    join(project, "board.eprj3"),

    "{}"
  );

  let calls = 0;

  const engine = new McpEngine(
    parseMcpOptions([
      "--allow-apply",

      "--project",

      "board",

      project,

      "--work-dir",

      join(temp.root, "work"),
    ]),

    {
      ...engineeringService,

      repair: async () => {
        calls++;

        throw new Error(
          "UNEXPECTED_WRITER"
        );
      },
    }
  );

  t.after(() => engine.close());

  const capacity = t.mock.method(
    ProjectRegistry.prototype,

    "hasRegistrationSlot",

    () => false
  );

  const args = validateArguments(
    "veriboard_repair",

    {
      project: "board",

      dryRun: false,

      previewId: TREE,

      planSha256: PLAN,

      selectedOpIds: [A],
    }
  );

  await assert.rejects(
    engine.call(
      "veriboard_repair",

      args
    ),

    /RESULT_REGISTRATION_CAPACITY_EXHAUSTED/
  );

  assert.equal(calls, 0);

  capacity.mock.restore();

  await assert.rejects(
    engine.call(
      "veriboard_repair",

      args
    ),

    /PREVIEW_NOT_FOUND_OR_CONSUMED/
  );

  assert.equal(calls, 0);
});

test("M21 最后一帧异步输出失败必须非零退出", (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const env = {
    ...process.env,
  };

  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;

  const probe = `
    import {
      runMcpCli
    } from "./apps/mcp/src/index.ts";

    process.stdout.write = function (...args) {
      const callback = args.at(-1);

      if (typeof callback === "function") {
        setImmediate(
          callback,

          new Error("SIMULATED_OUTPUT_FAILURE")
        );
      }

      return true;
    };

    process.exitCode = await runMcpCli([
      "--work-dir",

      process.argv[1]
    ]);
  `;

  const child = spawnSync(
    process.execPath,

    [
      "--input-type=module",

      "--eval",

      probe,

      join(temp.root, "work"),
    ],

    {
      cwd: ROOT,

      env,

      shell: false,

      windowsHide: true,

      timeout: 30_000,

      encoding: "utf8",

      input:
        '{"jsonrpc":"2.0","id":1,"method":"ping"}\n',
    }
  );

  if (child.error) throw child.error;

  assert.equal(child.status, 20);

  assert.equal(child.stdout, "");

  assert.match(
    child.stderr,

    /STDIO_OUTPUT_FAILED/
  );
});

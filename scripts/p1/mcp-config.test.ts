import assert from "node:assert/strict";

import {
  test,
} from "node:test";

import {
  randomBytes,
} from "node:crypto";

import {
  spawnSync,
} from "node:child_process";

import {
  existsSync,

  mkdirSync,

  readFileSync,

  realpathSync,

  writeFileSync,
} from "node:fs";

import {
  join,

  isAbsolute,
} from "node:path";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  temporaryDirectory,
} from "../p0-3/helpers.ts";

import {
  assertPublicText,
} from "../p0-4b/formal-base.ts";

import {
  scanTree,

  samePath,
} from "../../apps/project-workspace/src/tree.ts";

import {
  CONFIG_HOSTS,

  generateMcpConfiguration,

  resolveMcpConfiguration,

  type ConfigHost,

  type McpLaunchDefinition,
} from "../../apps/mcp/src/config.ts";

import {
  parseMcpOptions,
} from "../../apps/mcp/src/engine.ts";

import {
  TOOL_NAMES,
} from "../../apps/mcp/src/schema.ts";

import {
  twin,
} from "./smt-fixture.ts";

const ENTRY = join(
  ROOT,

  "apps",

  "mcp",

  "src",

  "index.ts"
);

const CLI = join(
  ROOT,

  "apps",

  "cli",

  "src",

  "index.ts"
);

function isolatedEnv() {
  const env = {
    ...process.env,
  };

  delete env.NODE_OPTIONS;

  delete env.NODE_TEST_CONTEXT;

  return env;
}

function makeInputs(
  root: string
) {
  const project = join(
    root,

    "工程 A with spaces"
  );

  const pack = join(
    root,

    "制造包 B with spaces"
  );

  const cwd = join(
    root,

    "independent host"
  );

  const work = join(
    root,

    "工作目录 isolated output"
  );

  for (const directory of [
    project,

    pack,

    cwd,
  ]) {
    mkdirSync(directory);
  }

  const manifest = join(
    project,

    "测试工程.eprj3"
  );

  writeFileSync(
    manifest,

    "{}"
  );

  const data = twin("B");

  writeFileSync(
    join(pack, "BOM.csv"),

    data.bom
  );

  writeFileSync(
    join(pack, "PickAndPlace.csv"),

    data.cpl
  );

  const args = [
    "--project",

    "board",

    project,

    "--pack",

    "fab",

    pack,

    "--work-dir",

    work,
  ];

  return {
    project,

    manifest,

    pack,

    cwd,

    work,

    args,
  };
}

function parseTemplate(
  host: ConfigHost,

  source: string
): McpLaunchDefinition {
  if (host === "codex") {
    const lines =
      source.trimEnd().split("\n");

    assert.equal(
      lines.length,

      5
    );

    assert.equal(
      lines[0],

      "[mcp_servers.veriboard]"
    );

    assert(
      lines[1]!.startsWith("command = ")
    );

    assert(
      lines[2]!.startsWith("args = ")
    );

    assert.equal(
      lines[3],

      "startup_timeout_sec = 60"
    );

    assert.equal(
      lines[4],

      "tool_timeout_sec = 1800"
    );

    /*
     * 仅检查本生成器限定的 TOML 字符串子集。
     * 不宣称提供通用 TOML 解析器。
     */
    const command = JSON.parse(
      lines[1]!.slice("command = ".length)
    );

    const args = JSON.parse(
      lines[2]!.slice("args = ".length)
    );

    assert.equal(
      typeof command,

      "string"
    );

    assert(
      Array.isArray(args) &&

      args.every(
        (v) => typeof v === "string"
      )
    );

    return {
      command,

      args,
    };
  }

  const config = JSON.parse(source);

  assert.deepEqual(
    Object.keys(config),

    ["mcpServers"]
  );

  assert.deepEqual(
    Object.keys(config.mcpServers),

    ["veriboard"]
  );

  const entry = config.mcpServers.veriboard;

  assert.deepEqual(
    Object.keys(entry).sort(),

    host === "claude-code"
      ? ["args", "command", "type"]

      : ["args", "command"]
  );

  if (host === "claude-code") {
    assert.equal(entry.type, "stdio");
  }

  return {
    command: entry.command,

    args: entry.args,
  };
}

test("K01 默认配置动态解析 Node 和仓库入口", () => {
  const value =
    generateMcpConfiguration([]);

  const launch = parseTemplate(
    "generic",

    value
  );

  assert(
    isAbsolute(launch.command)
  );

  assert(
    samePath(
      launch.command,

      realpathSync.native(
        process.execPath
      )
    )
  );

  assert(
    samePath(
      launch.args[0]!,

      ENTRY
    )
  );

  assert.equal(
    launch.args.includes("--allow-apply"),

    false
  );

  assert.equal(
    launch.args.includes("--work-dir"),

    true
  );

  const options = parseMcpOptions(
    launch.args.slice(1)
  );

  assert.equal(
    options.allowApply,

    false
  );

  assert.equal(options.projects.size, 0);

  assert.equal(options.packs.size, 0);
});

test("K02 五种宿主模板参数一致且 Unicode 路径独立", (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const f = makeInputs(temp.root);

  const before = scanTree(temp.root);

  for (const host of CONFIG_HOSTS) {
    const argv = [
      "--host",

      host,

      ...f.args,
    ];

    const source =
      generateMcpConfiguration(argv);

    const launch = parseTemplate(
      host,

      source
    );

    assert.deepEqual(
      launch,

      resolveMcpConfiguration(argv).launch
    );

    const options = parseMcpOptions(
      launch.args.slice(1)
    );

    assert.equal(
      options.allowApply,

      false
    );

    assert(
      samePath(
        options.projects.get("board")!,

        f.manifest
      )
    );

    assert(
      samePath(
        options.packs.get("fab")!,

        f.pack
      )
    );

    assert(
      samePath(
        options.workDir,

        f.work
      )
    );

    assert.equal(
      generateMcpConfiguration(argv),

      source
    );
  }

  assert.deepEqual(
    scanTree(temp.root),

    before
  );

  assert.equal(
    existsSync(f.work),

    false
  );
});

test("K03 显式执行许可与独立参数往返", (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const f = makeInputs(temp.root);

  const executable = join(
    temp.root,

    "local editor executable"
  );

  writeFileSync(executable, "test");

  for (const host of CONFIG_HOSTS) {
    const source =
      generateMcpConfiguration([
        "--host=" + host,

        "--allow-apply",

        "--bin",

        executable,

        ...f.args,
      ]);

    const launch = parseTemplate(
      host,

      source
    );

    assert.equal(
      launch.args.filter(
        (arg) => arg === "--allow-apply"
      ).length,

      1
    );

    const parsed = parseMcpOptions(
      launch.args.slice(1)
    );

    assert.equal(parsed.allowApply, true);

    assert(
      samePath(
        parsed.bin!,

        executable
      )
    );
  }

  assert.equal(
    existsSync(f.work),

    false
  );
});

test("K04 参数白名单、别名与危险配置拒绝", (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const f = makeInputs(temp.root);

  for (const args of [
    ["--host", "unknown"],

    ["--host"],

    ["--host=generic", "--host=cursor"],

    ["--env", "untrusted"],

    ["--command", "untrusted"],

    ["--api-key", "forbidden"],

    ["--allow-apply"],

    ["--project", "result_fake", f.project],

    ["--project", "board", "../source"],

    [
      "--project",

      "Board",

      f.project,

      "--pack",

      "board",

      f.pack,
    ],

    [
      "--project",

      "board",

      f.project,

      "--work-dir",

      join(f.project, "output"),
    ],

    [
      "--project",

      "board",

      f.project,

      "--work-dir",

      join(temp.root, "${unsafe}"),
    ],
  ]) {
    assert.throws(
      () => generateMcpConfiguration(args)
    );
  }

  assert.equal(
    existsSync(f.work),

    false
  );
});

test("K05 缺失制造文件与源目录重叠拒绝", (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const f = makeInputs(temp.root);

  const missing = join(
    temp.root,

    "missing"
  );

  mkdirSync(missing);

  assert.throws(
    () => generateMcpConfiguration([
      "--pack",

      "fab",

      missing,
    ])
  );

  assert.throws(
    () => generateMcpConfiguration([
      "--project",

      "board",

      f.project,

      "--pack",

      "fab",

      f.project,
    ])
  );

  assert.throws(
    () => generateMcpConfiguration([
      "--pack",

      "fab",

      f.pack,

      "--work-dir",

      join(f.pack, "out"),
    ])
  );
});

test("K06 五种配置生成结果均可从仓库外启动真实 MCP", (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const f = makeInputs(temp.root);

  const originalProject =
    scanTree(f.project);

  const originalPack =
    scanTree(f.pack);

  const frames = [
    {
      jsonrpc: "2.0",

      id: 1,

      method: "initialize",

      params: {
        protocolVersion:
          "2025-06-18",

        capabilities: {},

        clientInfo: {
          name: "portable-config-test",

          version: "1.0.0",
        },
      },
    },

    {
      jsonrpc: "2.0",

      method:
        "notifications/initialized",
    },

    {
      jsonrpc: "2.0",

      id: 2,

      method: "tools/list",
    },

    {
      jsonrpc: "2.0",

      id: 3,

      method: "ping",
    },
  ];

  for (const host of CONFIG_HOSTS) {
    const source =
      generateMcpConfiguration([
        "--host",

        host,

        ...f.args,
      ]);

    const launch = parseTemplate(
      host,

      source
    );

    const result = spawnSync(
      launch.command,

      launch.args,

      {
        cwd: f.cwd,

        env: isolatedEnv(),

        shell: false,

        windowsHide: true,

        encoding: "utf8",

        timeout: 60_000,

        maxBuffer: 4 * 1024 * 1024,

        input:
          frames.map(
            (frame) => JSON.stringify(frame)
          ).join("\n") + "\n",
      }
    );

    if (result.error) {
      throw result.error;
    }

    assert.equal(
      result.status,

      0,

      "MCP_PORTABLE_LAUNCH_FAILED:" +
        host
    );

    assert.equal(result.signal, null);

    assert(
      result.stdout.endsWith("\n")
    );

    const messages = result.stdout
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));

    assert.equal(
      messages.length,

      3
    );

    assert.deepEqual(
      messages.map((message) => message.id),

      [1, 2, 3]
    );

    assert(
      messages.every(
        (message) =>
          message.jsonrpc === "2.0" &&

          !message.error
      )
    );

    assert.deepEqual(
      messages[1].result.tools.map(
        (tool: { name: string }) =>
          tool.name
      ),

      [...TOOL_NAMES]
    );

    assert.deepEqual(
      messages[2].result,

      {}
    );

    assert.equal(
      result.stdout.includes(temp.root),

      false
    );
  }

  assert.deepEqual(
    scanTree(f.project),

    originalProject
  );

  assert.deepEqual(
    scanTree(f.pack),

    originalPack
  );
});

test("K07 CLI 配置输出不继承环境密钥且错误不回显", (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const f = makeInputs(temp.root);

  const marker =
    randomBytes(32).toString("hex");

  const env = {
    ...isolatedEnv(),

    VB_CONFIG_SECRET_TEST:
      marker,
  };

  function cli(
    args: string[]
  ) {
    const result = spawnSync(
      process.execPath,

      [
        CLI,

        "mcp-config",

        ...args,
      ],

      {
        cwd: f.cwd,

        env,

        shell: false,

        windowsHide: true,

        encoding: "utf8",

        timeout: 30_000,

        maxBuffer: 1024 * 1024,
      }
    );

    if (result.error) {
      throw result.error;
    }

    assert(
      !result.stdout.includes(marker) &&

      !result.stderr.includes(marker),

      "MCP_CONFIG_SECRET_DISCLOSURE"
    );

    return result;
  }

  const valid = cli([
    "--host",

    "cursor",

    ...f.args,
  ]);

  assert.equal(valid.status, 0);

  const parsed = JSON.parse(
    valid.stdout
  );

  const server =
    parsed.mcpServers.veriboard;

  assert.equal(
    Object.hasOwn(server, "env"),

    false
  );

  const invalid = cli([
    "--api-key",

    marker,
  ]);

  assert.equal(invalid.status, 11);

  assert.equal(invalid.stdout, "");

  assert(
    invalid.stderr.length > 0
  );

  assert.equal(
    invalid.stderr.includes(temp.root),

    false
  );

  assert.equal(
    existsSync(f.work),

    false
  );
});

test("K08 Skill、文档与七工具契约及隐私一致", () => {
  const skill = readFileSync(
    join(
      ROOT,

      "skills",

      "veriboard",

      "SKILL.md"
    ),

    "utf8"
  );

  const docs = readFileSync(
    join(
      ROOT,

      "docs",

      "mcp",

      "README.md"
    ),

    "utf8"
  );

  assert.match(
    skill,

    /^---\r?\nname: veriboard\r?\ndescription: .+\r?\n---/
  );

  for (const text of [skill, docs]) {
    assertPublicText(text);

    const names = [
      ...new Set(
        text.match(
          /\bveriboard_[a-z_]+\b/g
        ) ?? []
      ),
    ].sort();

    assert.deepEqual(
      names,

      [...TOOL_NAMES].sort()
    );

    for (const token of [
      "planSha256",

      "previewId",

      "selectedOpIds",

      "dryRun",

      "originalChangedBytes",

      "hardwareRelease",

      "HOLD",

      "L4",

      "M4",

      "M5",
    ]) {
      assert(
        text.includes(token),

        "MCP_DOCUMENT_CONTRACT_MISSING:" +
          token
      );
    }

    assert(
      !/\b[a-f0-9]{64}\b/i.test(text),

      "MCP_DOCUMENT_EMBEDDED_CREDENTIAL_OR_DIGEST"
    );
  }

  assert.match(
    skill,

    /一次性预演凭据/
  );

  assert.match(
    skill,

    /人工.*审批/
  );

  assert.match(
    docs,

    /--allow-apply/
  );

  assert.match(
    docs,

    /--host codex/
  );
});

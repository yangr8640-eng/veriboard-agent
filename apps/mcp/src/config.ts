#!/usr/bin/env node

import {
  realpathSync,

  statSync,
} from "node:fs";

import {
  isAbsolute,

  join,
} from "node:path";

import {
  fileURLToPath,
} from "node:url";

import {
  REPO_ROOT,
} from "../../runtime/path-policy.ts";

import {
  checkedRegular,

  samePath,
} from "../../project-workspace/src/tree.ts";

import {
  readManufacturingDirectory,
} from "../../engineering-service/src/index.ts";

import {
  parseMcpOptions,
} from "./engine.ts";

import {
  McpFault,

  requireMcp,
} from "./schema.ts";

export const CONFIG_HOSTS = Object.freeze([
  "generic",

  "claude-code",

  "cursor",

  "antigravity",

  "codex",
] as const);

export type ConfigHost =
  typeof CONFIG_HOSTS[number];

export interface McpLaunchDefinition {
  command: string;

  args: string[];
}

export interface ConfigRequest {
  host: ConfigHost;

  launch: McpLaunchDefinition;
}

function hostName(
  value: string | undefined
): ConfigHost {
  requireMcp(
    value &&

      CONFIG_HOSTS.some(
        (host) => host === value
      ),

    "MCP_CONFIG_HOST_INVALID"
  );

  return value as ConfigHost;
}

function portableText(
  value: string
): string {
  requireMcp(
    typeof value === "string" &&

      value.length > 0 &&

      value.length <= 32_768 &&

      !/[\u0000-\u001f\u007f]/u
        .test(value) &&

      !/[\uD800-\uDFFF]/u
        .test(value) &&

      !/[\u202a-\u202e\u2066-\u2069]/u
        .test(value) &&

      !value.includes("${"),

    "MCP_CONFIG_UNSAFE_ARGUMENT"
  );

  return value;
}

function nodeExecutable(): string {
  const executable =
    realpathSync.native(
      process.execPath
    );

  requireMcp(
    isAbsolute(executable) &&

      statSync(executable).isFile(),

    "MCP_CONFIG_NODE_INVALID"
  );

  return portableText(executable);
}

function serverEntrypoint(): string {
  const entry = checkedRegular(
    fileURLToPath(
      new URL(
        "./index.ts",

        import.meta.url
      )
    )
  );

  requireMcp(
    isAbsolute(entry) &&

      samePath(
        entry,

        join(
          REPO_ROOT,

          "apps",

          "mcp",

          "src",

          "index.ts"
        )
      ),

    "MCP_CONFIG_ENTRYPOINT_INVALID"
  );

  return portableText(entry);
}

export function resolveMcpConfiguration(
  argv: readonly string[]
): ConfigRequest {
  requireMcp(
    Number(
      process.versions.node.split(".")[0]
    ) === 24,

    "MCP_CONFIG_NODE_24_REQUIRED"
  );

  const args = [...argv];

  let host: ConfigHost = "generic";

  if (args[0] === "--host") {
    args.shift();

    host = hostName(
      args.shift()
    );
  } else if (
    args[0]?.startsWith("--host=")
  ) {
    host = hostName(
      args.shift()!.slice("--host=".length)
    );
  }

  /*
   * 复用 MCP 启动参数的原生白名单、
   * 别名冲突检查及物理路径约束。
   */
  const options = parseMcpOptions(args);

  requireMcp(
    !options.allowApply ||
      options.projects.size > 0,

    "MCP_CONFIG_APPLY_REQUIRES_PROJECT"
  );

  const launch: McpLaunchDefinition = {
    command: nodeExecutable(),

    args: [
      serverEntrypoint(),

      "--work-dir",

      portableText(options.workDir),
    ],
  };

  if (options.bin !== undefined) {
    launch.args.push(
      "--bin",

      portableText(options.bin)
    );
  }

  for (const [alias, path] of options.projects) {
    launch.args.push(
      "--project",

      portableText(alias),

      portableText(path)
    );
  }

  for (const [alias, directory] of options.packs) {
    /*
     * 仅确认必需文件可安全读取。
     * 文件语义与 CAM 判据在真实工具调用时执行。
     */
    readManufacturingDirectory(
      directory
    );

    launch.args.push(
      "--pack",

      portableText(alias),

      portableText(directory)
    );
  }

  if (options.allowApply) {
    launch.args.push("--allow-apply");
  }

  const roundTrip = parseMcpOptions(
    launch.args.slice(1)
  );

  requireMcp(
    samePath(
      roundTrip.workDir,

      options.workDir
    ) &&

      roundTrip.allowApply ===
        options.allowApply &&

      roundTrip.bin === options.bin &&

      JSON.stringify(
        [...roundTrip.projects]
      ) === JSON.stringify(
        [...options.projects]
      ) &&

      JSON.stringify(
        [...roundTrip.packs]
      ) === JSON.stringify(
        [...options.packs]
      ),

    "MCP_CONFIG_ARGUMENT_ROUNDTRIP_FAILED"
  );

  return {
    host,

    launch,
  };
}

function tomlString(
  value: string
): string {
  /*
   * portableText 拒绝控制字符及孤立代理项。
   * 对当前接受的字符集合，JSON 双引号字符串
   * 与 TOML basic string 的引号及反斜杠转义一致。
   */
  return JSON.stringify(
    portableText(value)
  );
}

export function generateMcpConfiguration(
  argv: readonly string[]
): string {
  const {
    host,

    launch,
  } = resolveMcpConfiguration(argv);

  if (host === "codex") {
    return [
      "[mcp_servers.veriboard]",

      "command = " +
        tomlString(launch.command),

      "args = [" +
        launch.args
          .map(tomlString)
          .join(", ") +
        "]",

      "startup_timeout_sec = 60",

      "tool_timeout_sec = 1800",

      "",
    ].join("\n");
  }

  const entry = {
    ...(host === "claude-code"
      ? {
          type: "stdio",
        }
      : {}),

    command: launch.command,

    args: launch.args,
  };

  return JSON.stringify({
    mcpServers: {
      veriboard: entry,
    },
  }, null, 2) + "\n";
}

export const MCP_CONFIG_HELP = [
  "VeriBoard MCP configuration generator",

  "",

  "mcp-config [--host generic|claude-code|cursor|antigravity|codex]",

  "           [--project alias absolute-path]",

  "           [--pack alias absolute-path]",

  "           [--bin absolute-path]",

  "           [--work-dir absolute-path]",

  "           [--allow-apply]",

  "",

  "--host 必须为首个参数，默认 generic。",

  "默认仅审查与预演。",

  "配置片段包含本机路径，只应保存在本机。",

  "生成器不会修改宿主配置或启动工程会话。",
].join("\n");

export function runMcpConfigCli(
  argv: readonly string[]
): number {
  try {
    if (
      argv.length === 1 &&

      (
        argv[0] === "--help" ||
        argv[0] === "-h"
      )
    ) {
      process.stdout.write(
        MCP_CONFIG_HELP + "\n"
      );

      return 0;
    }

    const config =
      generateMcpConfiguration(argv);

    process.stdout.write(config);

    return 0;
  } catch (error) {
    const code =
      error instanceof McpFault &&

      /^[A-Z][A-Z0-9_]{2,100}$/
        .test(error.code)

        ? error.code

        : "MCP_CONFIG_INPUT_REJECTED";

    /*
     * 不向 stderr 输出路径、用户参数、异常堆栈、
     * 工程名或配置正文。
     */
    process.stderr.write(
      "[VeriBoard MCP Config] " +
        code +
        "\n"
    );

    return 11;
  }
}

if (import.meta.main) {
  process.exitCode =
    runMcpConfigCli(
      process.argv.slice(2)
    );
}

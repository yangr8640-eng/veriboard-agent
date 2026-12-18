#!/usr/bin/env node

import {
  spawn,
} from "node:child_process";

import {
  join,
} from "node:path";

import {
  isEntry,
} from "../p0-1/common.ts";

import {
  startStudioServer,

  StudioError,

  type StudioServer,
} from "../../apps/studio/src/index.ts";

import type {
  CompanionProject,
} from "../../apps/studio/src/server.ts";

export interface StudioLaunchOptions {
  port: number;

  bin?: string;

  workDir?: string;

  idleTimeoutMs: number;

  open: boolean;

  json: boolean;

  help: boolean;
}

const HELP = [
  "VeriBoard Studio — 本地硬件工程工作台",
  "",
  "node scripts/studio/run.ts [options]",
  "node apps/cli/src/index.ts studio [options]",
  "",
  "--port <0..65535>       本地端口，默认 0 自动分配",
  "--bin <path>            固定嘉立创EDA可执行文件",
  "--work-dir <directory>  Studio 隔离工作目录",
  "--idle-timeout-ms <ms>  空闲退出时间，默认 1800000，0 禁用",
  "--no-open               不自动打开浏览器",
  "--no-pause              启动脚本非交互兼容参数",
  "--json                  输出单行启动 JSON",
  "--help                  显示帮助",
  "",
  "仅监听 127.0.0.1。",
  "启动链接包含一次性引导票据，请勿转发或写入日志。",
  "使用 Ctrl+C 安全关闭服务。",
].join("\n");

const VALUE_OPTIONS = new Set([
  "port",
  "bin",
  "work-dir",
  "idle-timeout-ms",
]);

const BOOLEAN_OPTIONS = new Set([
  "no-open",
  "json",
  "no-pause",
  "help",
]);

function requireOption(
  condition: unknown,

  code: string
): asserts condition {
  if (!condition) {
    throw new StudioError(400, code);
  }
}

function unsignedInteger(
  value: string,

  maximum: number,

  code: string
): number {
  requireOption(
    /^(?:0|[1-9]\d{0,9})$/.test(value),

    code
  );

  const n = Number(value);

  requireOption(
    Number.isSafeInteger(n) &&
      n >= 0 &&
      n <= maximum,

    code
  );

  return n;
}

export function parseStudioArgs(
  argv: readonly string[]
): StudioLaunchOptions {
  const flags = new Map<string, string>();

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;

    requireOption(
      token.startsWith("--") &&
        token.length > 2,

      "STUDIO_UNEXPECTED_ARGUMENT"
    );

    const eq = token.indexOf("=");

    const name = eq < 0
      ? token.slice(2)
      : token.slice(2, eq);

    requireOption(
      VALUE_OPTIONS.has(name) ||
        BOOLEAN_OPTIONS.has(name),

      "STUDIO_UNKNOWN_OPTION"
    );

    requireOption(
      !flags.has(name),

      "STUDIO_DUPLICATE_OPTION"
    );

    if (BOOLEAN_OPTIONS.has(name)) {
      requireOption(
        eq < 0,

        "STUDIO_BOOLEAN_OPTION_WITH_VALUE"
      );

      flags.set(name, "true");
      continue;
    }

    const value = eq < 0
      ? argv[++i]
      : token.slice(eq + 1);

    requireOption(
      typeof value === "string" &&
        value.length > 0 &&
        value.length <= 4096 &&
        value === value.trim() &&
        !value.startsWith("--") &&
        !/[\u0000-\u001f]/u.test(value),

      "STUDIO_OPTION_VALUE_REQUIRED"
    );

    flags.set(name, value);
  }

  return {
    port: unsignedInteger(
      flags.get("port") ?? "0",

      65535,

      "STUDIO_PORT_INVALID"
    ),

    bin: flags.get("bin"),

    workDir: flags.get("work-dir"),

    idleTimeoutMs: unsignedInteger(
      flags.get("idle-timeout-ms") ?? "1800000",

      2_147_483_647,

      "STUDIO_IDLE_TIMEOUT_INVALID"
    ),

    open: !flags.has("no-open"),

    json: flags.has("json"),

    help: flags.has("help"),
  };
}

function openSystemBrowser(
  studio: StudioServer
): void {
  const url = studio.launchUrl;

  requireOption(
    studio.host === "127.0.0.1" &&
      studio.port >= 1 &&
      studio.port <= 65535 &&
      studio.origin ===
        `http://127.0.0.1:${studio.port}` &&
      url.startsWith(studio.origin + "/#boot=") &&
      /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/#boot=[A-Za-z0-9_-]{43}$/
        .test(url),

    "STUDIO_LAUNCH_URL_INVALID"
  );

  let executable: string;

  let args: string[];

  let cwd: string;

  if (process.platform === "win32") {
    const windows = process.env.SystemRoot;

    requireOption(
      windows &&
        /^[A-Za-z]:\\[^<>:"|?*\r\n]+$/.test(windows),

      "STUDIO_WINDOWS_ROOT_INVALID"
    );

    cwd = join(windows, "System32");

    executable = join(cwd, "rundll32.exe");

    args = [
      "url.dll,FileProtocolHandler",

      url,
    ];
  } else if (process.platform === "darwin") {
    executable = "/usr/bin/open";

    cwd = "/";

    args = [url];
  } else if (process.platform === "linux") {
    executable = "/usr/bin/xdg-open";

    cwd = "/";

    args = [url];
  } else {
    throw new StudioError(
      500,

      "STUDIO_BROWSER_PLATFORM_UNSUPPORTED"
    );
  }

  let warned = false;

  const warn = () => {
    if (warned) return;

    warned = true;

    console.error(
      "[Studio] 无法自动打开浏览器，请手动打开本次启动链接。"
    );
  };

  const child = spawn(
    executable,

    args,

    {
      cwd,

      shell: false,

      windowsHide: true,

      stdio: "ignore",
    }
  );

  child.once("error", warn);

  child.once("exit", (code) => {
    if (code !== null && code !== 0) {
      warn();
    }
  });

  child.unref();
}

export async function runStudioCli(
  argv: readonly string[],

  companionProject?: CompanionProject
): Promise<number> {
  const jsonRequested = argv.includes("--json");

  let studio: StudioServer | undefined;

  let stopping = false;

  let shutdownFailed = false;

  const shutdown = () => {
    stopping = true;

    if (studio) {
      void studio.close().catch(() => {
        shutdownFailed = true;

        console.error(
          "[Studio] STUDIO_SHUTDOWN_FAILED"
        );
      });
    }
  };

  try {
    const options = parseStudioArgs(argv);

    if (options.help) {
      if (options.json) {
        console.log(
          JSON.stringify({
            command: "studio",

            help: HELP,
          })
        );
      } else {
        console.log(HELP);
      }

      return 0;
    }

    const nodeMajor = Number(
      process.versions.node.split(".")[0]
    );

    requireOption(
      Number.isSafeInteger(nodeMajor) &&
        nodeMajor >= 24,

      "STUDIO_NODE_24_REQUIRED"
    );

    process.on("SIGINT", shutdown);

    process.on("SIGTERM", shutdown);

    studio = await startStudioServer({
      port: options.port,

      bin: options.bin,

      workDir: options.workDir,

      idleTimeoutMs: options.idleTimeoutMs,

      ...(companionProject
        ? { companionProject }
        : {}),
    });

    if (stopping) {
      await studio.close();

      return shutdownFailed ? 1 : 0;
    }

    if (options.json) {
      process.stdout.write(
        JSON.stringify({
          schemaVersion: "studio-launch-v1",

          command: "studio",

          status: "LISTENING",

          host: studio.host,

          port: studio.port,

          origin: studio.origin,

          launchUrl: studio.launchUrl,

          browserRequested: options.open,

          idleTimeoutMs: options.idleTimeoutMs,

          hardwareRelease: "HOLD",
        }) + "\n"
      );
    } else {
      console.log("VeriBoard Studio");

      if (companionProject) {
        console.log(
          "P2 伴侣模式，仅允许指定已保存工程的本地只读检查。"
        );

        console.log(
          "修复、迁移、新建、外部模型及其他工程登记已禁用。"
        );

        console.log(
          "若工程在确认后发生变化，请重新启动伴侣。"
        );
      }

      console.log(
        "本地工作台已启动。仅监听 IPv4 回环地址。"
      );

      console.log(
        "请勿分享以下一次性引导链接。"
      );

      console.log(studio.launchUrl);

      console.log(
        "使用 Ctrl+C 安全关闭，正在执行的工程任务将完成收尾。"
      );
    }

    if (options.open) {
      try {
        openSystemBrowser(studio);
      } catch {
        console.error(
          "[Studio] 浏览器启动失败，请手动打开本次启动链接。"
        );
      }
    }

    await studio.closed;

    return shutdownFailed ? 1 : 0;
  } catch (error) {
    const code =
      error instanceof StudioError
        ? error.code
        : "STUDIO_START_FAILED";

    const exitCode =
      error instanceof StudioError &&
      error.status === 400
        ? 11
        : 20;

    if (jsonRequested) {
      process.stdout.write(
        JSON.stringify({
          schemaVersion: "studio-launch-v1",

          command: "studio",

          status: "FAILED",

          error: code,

          exitCode,
        }) + "\n"
      );
    } else {
      console.error("[Studio]", code);
    }

    return exitCode;
  } finally {
    try {
      if (studio) {
        await studio.close();
      }
    } finally {
      process.off("SIGINT", shutdown);

      process.off("SIGTERM", shutdown);
    }
  }
}

if (isEntry(import.meta.url)) {
  try {
    process.exitCode = await runStudioCli(
      process.argv.slice(2)
    );
  } catch {
    console.error(
      "[Studio] STUDIO_LAUNCHER_FAILURE"
    );

    process.exitCode = 20;
  }
}

#!/usr/bin/env node
/**
 * VeriBoard CLI (apps/cli)
 * Entry point for environment diagnostics, contract synthesis, semantic audit, and ECO repair.
 */

import { LcedaCliAdapter } from "../../../packages/jlc-adapter/src/index.ts";

interface CliFlags {
  command: string;
  bin?: string;
  json: boolean;
}

function parseArgs(argv: string[]): CliFlags {
  const args = argv.slice(2);
  let command = "help";
  let bin: string | undefined;
  let json = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a) continue;
    if (a === "--json") {
      json = true;
    } else if (a === "--bin" && args[i + 1]) {
      bin = args[++i];
    } else if (!a.startsWith("-") && command === "help") {
      command = a;
    }
  }
  return { command, bin, json };
}

async function runDoctor(flags: CliFlags): Promise<number> {
  const adapter = new LcedaCliAdapter(flags.bin);
  const version = await adapter.getVersionBanner();
  const docRes = await adapter.doctor();
  const modeRes = await adapter.queryMode();
  const sessRes = await adapter.listSessions();

  const mode = modeRes.ok ? modeRes.value.mode : "UNKNOWN";
  const eprj3Ready = mode === "HALF_OFFLINE" || mode === "OFFLINE";

  const report = {
    veriboardVersion: "0.1.0",
    binaryPath: adapter.binaryPath,
    editorVersion: version,
    doctor: docRes.ok ? docRes.value : docRes.error,
    runMode: mode,
    eprj3LocalFolderReady: eprj3Ready,
    activeSessions: sessRes.ok ? sessRes.value.length : null,
    recommendation:
      mode === "ONLINE"
        ? "当前嘉立创EDA处于 ONLINE（全在线）模式。请在客户端设置中切换为『半离线模式 (HALF_OFFLINE)』以解锁本地 .eprj3 工程目录与在线立创商城元件库。"
        : mode === "OFFLINE"
          ? "当前处于全离线模式，建议切换至『半离线模式 (HALF_OFFLINE)』以同时支持本地 .eprj3 与在线立创器件库检索。"
          : "环境已就绪：半离线模式 (HALF_OFFLINE) 支持本地 .eprj3 双向同步与完整立创商城元件库。",
  };

  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log("=== VeriBoard (真源造板) Environment Doctor ===");
    console.log(`Binary        : ${report.binaryPath}`);
    console.log(`Editor        : ${report.editorVersion}`);
    console.log(`Endpoint      : ${docRes.ok ? docRes.value.endpoint : "ERROR"}`);
    console.log(`Run Mode      : ${report.runMode}`);
    console.log(`.eprj3 Ready  : ${report.eprj3LocalFolderReady ? "YES" : "NO (Action Required)"}`);
    console.log(`Open Sessions : ${report.activeSessions ?? "unknown"}`);
    console.log(`Note          : ${report.recommendation}`);
  }
  return docRes.ok ? 0 : 1;
}

async function main(): Promise<void> {
  const flags = parseArgs(process.argv);
  if (flags.command === "doctor") {
    process.exitCode = await runDoctor(flags);
    return;
  }

  console.log("VeriBoard (真源造板) CLI v0.1.0 — Design. Verify. Repair.");
  console.log("Usage:");
  console.log("  npm run doctor                      Check JLCEDA Pro CLI & HALF_OFFLINE .eprj3 readiness");
  console.log("  node apps/cli/src/index.ts doctor [--bin <path>] [--json]");
}

main().catch((err: unknown) => {
  console.error("[VeriBoard Fatal]", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});

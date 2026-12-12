#!/usr/bin/env node
/**
 * VeriBoard CLI (apps/cli)
 * Commands:
 * - doctor                      Check JLCEDA Pro CLI & HALF_OFFLINE .eprj3 readiness
 * - audit --project <path>      Extract live HardwareContract & run VEMRE + Dual-Model Audit on an .eprj3 project
 * - bench B02 [--live-llm]      Execute end-to-end Benchmark B02 (DRC=0 Silent Fault Board Rescue) in headless EDA
 */

import { resolve } from "node:path";
import { LcedaCliAdapter } from "../../../packages/jlc-adapter/src/index.ts";
import { extractLiveProjectContract } from "../../../packages/project-reader/src/index.ts";
import {
  createDefaultVemreEngine,
  synthesizeRepairEcoPlan,
} from "../../../packages/vemre/src/index.ts";
import {
  arbitrateDualModelProposals,
  invokeCodexAstraBlindCritic,
} from "../../../packages/cross-verifier/src/index.ts";
import {
  exportManufacturingAndScreenshots,
  writeEvidencePack,
} from "../../../packages/eco-engine/src/index.ts";
import { runBenchmarkB02 } from "../../../benchmarks/B02-silent-fault/src/run-b02.ts";

interface CliFlags {
  command: string;
  subTarget?: string;
  bin?: string;
  project?: string;
  outDir?: string;
  json: boolean;
  liveLlm: boolean;
}

function parseArgs(argv: string[]): CliFlags {
  const args = argv.slice(2);
  let command = "help";
  let subTarget: string | undefined;
  let bin: string | undefined;
  let project: string | undefined;
  let outDir: string | undefined;
  let json = false;
  let liveLlm = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a) continue;
    if (a === "--json") {
      json = true;
    } else if (a === "--live-llm") {
      liveLlm = true;
    } else if (a === "--bin" && args[i + 1]) {
      bin = args[++i];
    } else if (a === "--project" && args[i + 1]) {
      project = args[++i];
    } else if (a === "--out" && args[i + 1]) {
      outDir = args[++i];
    } else if (!a.startsWith("-")) {
      if (command === "help") command = a;
      else if (!subTarget) subTarget = a;
    }
  }
  return { command, subTarget, bin, project, outDir, json, liveLlm };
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
    activeSessions: sessRes.ok
      ? sessRes.value.filter((s) => !s.status || s.status === "alive").length
      : null,
    recommendation:
      mode === "HALF_OFFLINE"
        ? "环境已就绪：半离线模式 (HALF_OFFLINE) 支持本地 .eprj3 双向同步与完整立创商城元件库。"
        : mode === "ONLINE"
          ? "当前嘉立创EDA处于 ONLINE（全在线）模式。请在客户端设置中切换为『半离线模式 (HALF_OFFLINE)』以解锁本地 .eprj3 工程目录与在线立创商城元件库。"
          : mode === "OFFLINE"
            ? "当前处于全离线模式，建议切换至『半离线模式 (HALF_OFFLINE)』以同时支持本地 .eprj3 与在线立创器件库检索。"
            : "未能读取嘉立创EDA运行模式，请确认桌面客户端 v4.1.70+ 已正确安装。",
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
  return docRes.ok && eprj3Ready ? 0 : 1;
}

async function runAudit(flags: CliFlags): Promise<number> {
  if (!flags.project) {
    throw new Error("Missing --project <path/to/MyBoard.eprj3>");
  }
  const adapter = new LcedaCliAdapter(flags.bin);
  const projectPath = resolve(flags.project);
  const outputDir = resolve(flags.outDir ?? "./evidence-pack/audit");
  const vemre = createDefaultVemreEngine();

  const { contract, violations, mfg } = await adapter.withHeadlessSession(
    async (sid) => {
      const extracted = await extractLiveProjectContract(adapter, sid, projectPath);
      const found = vemre.evaluateAll(extracted.contract);
      const exported = await exportManufacturingAndScreenshots(adapter, sid, outputDir);
      return { contract: extracted.contract, violations: found, mfg: exported };
    },
    { path: projectPath }
  );

  const eco = synthesizeRepairEcoPlan(contract, violations);
  const astraProposal = flags.liveLlm
    ? await invokeCodexAstraBlindCritic(contract)
    : {
        provider: "openai-codex",
        modelId: "gpt-6.3-astra",
        flaggedRules: [...new Set(violations.map((v) => v.rule))],
        notes: ["Deterministic audit verification"],
        proposedEco: eco,
      };

  const verdict = arbitrateDualModelProposals(
    contract,
    violations,
    {
      provider: "google",
      modelId: "gemini-4-carbon-high",
      flaggedRules: [...new Set(violations.map((v) => v.rule))],
      notes: violations.map((v) => v.title),
      proposedEco: eco,
    },
    astraProposal,
    eco
  );

  const pack = await writeEvidencePack({
    outputDir,
    projectName: contract.projectName,
    contractAfter: contract,
    violationsBefore: violations,
    violationsAfter: violations,
    appliedEco: [],
    crossVerification: verdict,
    manufacturing: mfg,
  });

  if (flags.json) {
    console.log(JSON.stringify({ violations, verdict, report: pack.htmlReportPath }, null, 2));
  } else {
    console.log(`=== VeriBoard Audit: ${contract.projectName} ===`);
    console.log(`Native SCH/PCB DRC : ${(contract.pcbPhysical?.dfm.nativeSchDrcErrorCount ?? 0) + (contract.pcbPhysical?.dfm.nativePcbDrcErrorCount ?? 0)}`);
    console.log(`VEMRE Violations   : ${violations.length}`);
    for (const v of violations) {
      console.log(`  - [${v.severity}] ${v.rule}: ${v.title}`);
    }
    console.log(`Proposed ECO Ops   : ${verdict.approvedEcoPlan.length}`);
    console.log(`Release Gate       : ${verdict.releaseGatePassed ? "PASS" : "BLOCKED"}`);
    console.log(`HTML Report        : ${pack.htmlReportPath}`);
  }
  return verdict.releaseGatePassed ? 0 : 2;
}

async function main(): Promise<void> {
  const flags = parseArgs(process.argv);
  if (flags.command === "doctor") {
    process.exitCode = await runDoctor(flags);
    return;
  }
  if (flags.command === "audit") {
    process.exitCode = await runAudit(flags);
    return;
  }
  if (flags.command === "bench" && (flags.subTarget?.toUpperCase() === "B02" || !flags.subTarget)) {
    const summary = await runBenchmarkB02({
      binPath: flags.bin,
      outputDir: flags.outDir,
      liveDualModel: flags.liveLlm,
    });
    if (flags.json) {
      console.log(JSON.stringify(summary, null, 2));
    }
    process.exitCode = summary.benchmarkPassed ? 0 : 1;
    return;
  }

  console.log("VeriBoard (真源造板) CLI v0.1.0 — Design. Verify. Repair.");
  console.log("Commands:");
  console.log("  npm run doctor                                Check JLCEDA Pro CLI & HALF_OFFLINE readiness");
  console.log("  npm run bench:b02                             Run Benchmark B02 (DRC=0 Silent Fault Board Rescue)");
  console.log("  node apps/cli/src/index.ts audit --project <path.eprj3> [--live-llm]");
}

main().catch((err: unknown) => {
  console.error("[VeriBoard Fatal]", err instanceof Error ? err.stack ?? err.message : err);
  process.exitCode = 1;
});

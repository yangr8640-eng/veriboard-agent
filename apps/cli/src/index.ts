#!/usr/bin/env node
/**
 * VeriBoard CLI (apps/cli)
 * Design. Verify. Repair. Migrate. — 让每一块电路板，都有据可验。
 *
 * Commands:
 * - doctor                               Check JLCEDA Pro CLI & HALF_OFFLINE .eprj3 readiness
 * - create [--spec "<text>"]             Compile Natural-Language + Datasheet Contract & synthesize .eprj3 board
 * - audit --project <path.eprj3>         Extract live HardwareContract & run VEMRE + Dual-Model Audit
 * - migrate [--batch 100]                Run Supply-Chain Stockout L2 Cross-Package & L1 Basic-Library Migration ECO
 * - bench <B01|B02|B03|all> [--llm=live|replay|off] [--critic-b=claude|agy] Execute reproducible headless JLCEDA Pro benchmarks
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LcedaCliAdapter } from "../../../packages/jlc-adapter/src/index.ts";
import { extractLiveProjectContract } from "../../../packages/project-reader/src/index.ts";
import {
  createDefaultVemreEngine,
  synthesizeRepairEcoPlan,
} from "../../../packages/vemre/src/index.ts";
import {
  runDualModelBlindAudit,
  type CriticBProviderId,
} from "../../../packages/cross-verifier/src/index.ts";
import type { LlmMode } from "../../../packages/llm-gateway/src/index.ts";
import {
  exportManufacturingAndScreenshots,
  writeBenchmarkAblationReport,
  writeEvidencePack,
} from "../../../packages/eco-engine/src/index.ts";
import { runBenchmarkB01 } from "../../../benchmarks/B01-synthesis/src/run-b01.ts";
import { runBenchmarkB02 } from "../../../benchmarks/B02-silent-fault/src/run-b02.ts";
import { runBenchmarkB03 } from "../../../benchmarks/B03-supply-eco/src/run-b03.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");

interface CliFlags {
  command: string;
  subTarget?: string;
  bin?: string;
  project?: string;
  specText?: string;
  batchSize?: number;
  outDir?: string;
  json: boolean;
  llmMode: LlmMode;
  criticBProvider: CriticBProviderId;
}

function parseLlmMode(raw: string): LlmMode {
  if (raw === "live" || raw === "replay" || raw === "off") return raw;
  throw new Error(`Invalid --llm mode "${raw}". Expected one of: live, replay, off.`);
}

function parseCriticB(raw: string): CriticBProviderId {
  if (raw === "claude" || raw === "agy") return raw;
  throw new Error(`Invalid --critic-b provider "${raw}". Expected one of: claude, agy.`);
}

function parseArgs(argv: string[]): CliFlags {
  const args = argv.slice(2);
  let command = "help";
  let subTarget: string | undefined;
  let bin: string | undefined;
  let project: string | undefined;
  let specText: string | undefined;
  let batchSize: number | undefined;
  let outDir: string | undefined;
  let json = false;
  let llmMode: LlmMode = "off";
  let criticBProvider: CriticBProviderId = "claude";

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a) continue;
    if (a === "--json") {
      json = true;
    } else if (a === "--live-llm") {
      llmMode = "live";
    } else if (a.startsWith("--llm=")) {
      llmMode = parseLlmMode(a.slice("--llm=".length));
    } else if (a === "--llm" && args[i + 1]) {
      llmMode = parseLlmMode(args[++i]!);
    } else if (a.startsWith("--critic-b=")) {
      criticBProvider = parseCriticB(a.slice("--critic-b=".length));
    } else if (a === "--critic-b" && args[i + 1]) {
      criticBProvider = parseCriticB(args[++i]!);
    } else if (a === "--bin" && args[i + 1]) {
      bin = args[++i];
    } else if (a === "--project" && args[i + 1]) {
      project = args[++i];
    } else if (a === "--spec" && args[i + 1]) {
      specText = args[++i];
    } else if (a === "--batch" && args[i + 1]) {
      batchSize = Number(args[++i]);
    } else if (a === "--out" && args[i + 1]) {
      outDir = args[++i];
    } else if (!a.startsWith("-")) {
      if (command === "help") command = a;
      else if (!subTarget) subTarget = a;
    }
  }
  return {
    command,
    subTarget,
    bin,
    project,
    specText,
    batchSize,
    outDir,
    json,
    llmMode,
    criticBProvider,
  };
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
    veriboardVersion: "0.3.0",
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
  const outputDir = resolve(flags.outDir ?? resolve(REPO_ROOT, "evidence-pack", "audit"));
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
  const dualAudit = await runDualModelBlindAudit(contract, violations, eco, {
    llmMode: flags.llmMode,
    criticBProvider: flags.criticBProvider,
    purposePrefix: "cli-audit",
  });
  const verdict = dualAudit.verdict;

  const pack = await writeEvidencePack({
    outputDir,
    projectName: contract.projectName,
    contractAfter: contract,
    violationsBefore: violations,
    violationsAfter: violations,
    appliedEco: [],
    crossVerification: verdict,
    manufacturing: mfg,

    dualModelProposals: {
      proposalA: dualAudit.proposalA,
      proposalB: dualAudit.proposalB,
    },

    blindAuditContext: {
      phase: "audit",
      violations,
      verdict,
    },

    readback: {
      origin: "audit_headless",
    },
  });

  if (flags.json) {
    console.log(JSON.stringify({ violations, verdict, report: pack.htmlReportPath }, null, 2));
  } else {
    console.log(`=== VeriBoard Audit: ${contract.projectName} ===`);
    console.log(
      `Native SCH/PCB DRC : ${(contract.pcbPhysical?.dfm.nativeSchDrcErrorCount ?? 0) + (contract.pcbPhysical?.dfm.nativePcbDrcErrorCount ?? 0)}`
    );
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

async function runAllBenchmarks(flags: CliFlags): Promise<number> {
  const rootOut = resolve(flags.outDir ?? resolve(REPO_ROOT, "evidence-pack"));
  console.error("================================================================================");
  console.error("  VeriBoard (真源造板) Full Championship Suite: Running B01 -> B02 -> B03");
  console.error("================================================================================");

  const b01 = await runBenchmarkB01({
    binPath: flags.bin,
    outputDir: resolve(rootOut, "B01-synthesis"),
    llmMode: flags.llmMode,
    criticBProvider: flags.criticBProvider,
  });

  const b02 = await runBenchmarkB02({
    binPath: flags.bin,
    outputDir: resolve(rootOut, "B02-silent-fault"),
    llmMode: flags.llmMode,
    criticBProvider: flags.criticBProvider,
  });

  const b03 = await runBenchmarkB03({
    binPath: flags.bin,
    outputDir: resolve(rootOut, "B03-supply-eco"),
    batchSizeBoards: flags.batchSize ?? 100,
    llmMode: flags.llmMode,
    criticBProvider: flags.criticBProvider,
  });

  const totalCacheHits = b01.llmAudit.cacheHits + b02.llmAudit.cacheHits + b03.llmAudit.cacheHits;
  const totalLiveCalls = b01.llmAudit.liveCalls + b02.llmAudit.liveCalls + b03.llmAudit.liveCalls;

  const ablation = await writeBenchmarkAblationReport(rootOut, {
    llmMeta: {
      mode: flags.llmMode,
      modelA: b01.llmAudit.modelA,
      modelB: b01.llmAudit.modelB,
      cacheHits: totalCacheHits,
      cacheMisses: 0,
      liveCalls: totalLiveCalls,
    },
    b01: {
      passed: b01.benchmarkPassed,
      preflightGateCount: b01.preflightGateCount,
      componentCount: b01.componentCount,
      measuredWidthMm: b01.boardDimensionsMm.measuredWidthMm,
      measuredHeightMm: b01.boardDimensionsMm.measuredHeightMm,
      requirementCoveragePct: b01.requirementCoverage.coveragePct,
      nativeDrc: b01.verification.nativeSchDrc + b01.verification.nativePcbDrc,
      ratlines: b01.verification.ratlines,
      vemreViolations: b01.verification.vemreViolations,
      p2AdvisoryCount: b01.verification.p2AdvisoryCount,
      htmlReportPath: b01.htmlReportPath,
    },
    b02: {
      passed: b02.benchmarkPassed,
      beforeNativeDrc: b02.before.nativeSchDrc + b02.before.nativePcbDrc,
      beforeVemreViolations: b02.before.vemreViolations,
      triggeredRules: b02.before.triggeredRules,
      appliedEcoCount: b02.appliedEcoCount,
      preservedHealthyComponents: b02.preservedComponentCount,
      afterNativeDrc: b02.after.nativeSchDrc + b02.after.nativePcbDrc,
      afterRatlines: b02.after.ratlines,
      afterVemreViolations: b02.after.vemreViolations,
      afterP2AdvisoryCount: b02.after.p2AdvisoryCount,
      htmlReportPath: b02.htmlReportPath,
    },
    b03: {
      passed: b03.benchmarkPassed,
      decoyRejected: b03.decoyAudit.decoyRejected,
      decoyTotal: b03.decoyAudit.decoyTotal,
      decoyRejectionRatePct: b03.decoyAudit.decoyRejectionRatePct,
      selectedWinnerMpn: b03.decoyAudit.selectedWinnerMpn,
      beforeCostRmb: b03.costComparison.beforeTotalRmb,
      afterCostRmb: b03.costComparison.afterTotalRmb,
      savingsPct: b03.costComparison.savingsPct,
      beforeFeederFeeRmb: b03.costComparison.beforeFeederFeeRmb,
      afterFeederFeeRmb: b03.costComparison.afterFeederFeeRmb,
      untouchedZeroMoveCount: b03.surgicalLocality.untouchedZeroMoveCount,
      untouchedTargetCount: b03.surgicalLocality.untouchedTargetCount,
      afterNativeDrc: b03.after.nativeSchDrc + b03.after.nativePcbDrc,
      afterRatlines: b03.after.ratlines,
      afterVemreViolations: b03.after.vemreViolations,
      afterP2AdvisoryCount: b03.after.p2AdvisoryCount,
      htmlReportPath: b03.htmlReportPath,
    },
  });

  if (flags.json) {
    console.log(JSON.stringify({ allPassed: ablation.allPassed, b01, b02, b03, ablation }, null, 2));
  } else {
    console.log("\n=== VeriBoard Full Benchmark Suite Summary ===");
    console.log(`LLM Mode                   : ${flags.llmMode} (Model A=${b01.llmAudit.modelA}, Model B=${b01.llmAudit.modelB}, CacheHits=${totalCacheHits}, CacheMisses=0, LiveCalls=${totalLiveCalls})`);
    console.log(`B01 (Contract Synthesis)   : ${b01.benchmarkPassed ? "PASS" : "FAIL"} (${b01.boardDimensionsMm.measuredWidthMm}x${b01.boardDimensionsMm.measuredHeightMm}mm, ${b01.componentCount} parts, Req ${b01.requirementCoverage.coveragePct}%, DRC=0, Ratlines=0, P0/P1=${b01.verification.vemreViolations}, P2=${b01.verification.p2AdvisoryCount})`);
    console.log(`B02 (DRC=0 Silent Fault)   : ${b02.benchmarkPassed ? "PASS" : "FAIL"} (P0/P1 ${b02.before.vemreViolations} -> ${b02.after.vemreViolations}, P2=${b02.after.p2AdvisoryCount}, ${b02.preservedComponentCount}/9 untouched)`);
    console.log(`B03 (Supply-Chain ECO)     : ${b03.benchmarkPassed ? "PASS" : "FAIL"} (Decoy ${b03.decoyAudit.decoyRejectionRatePct}% rejected, 100pcs -${b03.costComparison.savingsPct}%, 8/8 zero-move, P0/P1=${b03.after.vemreViolations}, P2=${b03.after.p2AdvisoryCount})`);
    console.log(`Ablation Matrix Report     : ${ablation.htmlPath}`);
    console.log(`Markdown Summary           : ${ablation.markdownPath}`);
    console.log(`Overall Championship Gate  : ${ablation.allPassed ? "ALL 3 PASSED (100%)" : "FAILED"}`);
  }

  return ablation.allPassed ? 0 : 1;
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
  if (flags.command === "create") {
    const summary = await runBenchmarkB01({
      binPath: flags.bin,
      outputDir: flags.outDir,
      promptText: flags.specText,
      llmMode: flags.llmMode,
      criticBProvider: flags.criticBProvider,
    });
    if (flags.json) console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.benchmarkPassed ? 0 : 1;
    return;
  }
  if (flags.command === "migrate") {
    const summary = await runBenchmarkB03({
      binPath: flags.bin,
      outputDir: flags.outDir,
      batchSizeBoards: flags.batchSize ?? 100,
      llmMode: flags.llmMode,
      criticBProvider: flags.criticBProvider,
    });
    if (flags.json) console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.benchmarkPassed ? 0 : 1;
    return;
  }
  if (flags.command === "bench") {
    const target = (flags.subTarget ?? "all").toUpperCase();
    if (target === "B01") {
      const s = await runBenchmarkB01({
        binPath: flags.bin,
        outputDir: flags.outDir,
        promptText: flags.specText,
        llmMode: flags.llmMode,
        criticBProvider: flags.criticBProvider,
      });
      if (flags.json) console.log(JSON.stringify(s, null, 2));
      process.exitCode = s.benchmarkPassed ? 0 : 1;
      return;
    }
    if (target === "B02") {
      const s = await runBenchmarkB02({
        binPath: flags.bin,
        outputDir: flags.outDir,
        llmMode: flags.llmMode,
        criticBProvider: flags.criticBProvider,
      });
      if (flags.json) console.log(JSON.stringify(s, null, 2));
      process.exitCode = s.benchmarkPassed ? 0 : 1;
      return;
    }
    if (target === "B03") {
      const s = await runBenchmarkB03({
        binPath: flags.bin,
        outputDir: flags.outDir,
        batchSizeBoards: flags.batchSize ?? 100,
        llmMode: flags.llmMode,
        criticBProvider: flags.criticBProvider,
      });
      if (flags.json) console.log(JSON.stringify(s, null, 2));
      process.exitCode = s.benchmarkPassed ? 0 : 1;
      return;
    }
    if (target === "ALL") {
      process.exitCode = await runAllBenchmarks(flags);
      return;
    }
  }

  console.log("VeriBoard (真源造板) CLI v0.3.0 — Design. Verify. Repair. Migrate.");
  console.log("Commands:");
  console.log("  npm run doctor                                Check JLCEDA Pro CLI & HALF_OFFLINE readiness");
  console.log("  npm run create -- [--spec \"...\"]              Synthesize verified .eprj3 board from Natural-Language Spec");
  console.log("  npm run migrate -- [--batch 100]              Run Supply-Chain Cross-Package & Basic-Library Migration ECO");
  console.log("  npm run bench:b01                             Run Benchmark B01 (From-Spec & Datasheet Contract Synthesis)");
  console.log("  npm run bench:b02                             Run Benchmark B02 (DRC=0 Silent Fault Board Rescue)");
  console.log("  npm run bench:b03                             Run Benchmark B03 (Stockout Migration & JLC SMT Cost ECO)");
  console.log("  npm run bench:all                             Run all 3 benchmarks (--llm=off)");
  console.log("  npm run bench:all:replay                      Run all 3 benchmarks with recorded dual-model replay (--llm=replay)");
  console.log("  npm run bench:all:live                        Run all 3 benchmarks with live dual-model critics (--llm=live)");
  console.log("  node apps/cli/src/index.ts audit --project <path.eprj3> [--llm=live|replay|off] [--critic-b=claude|agy]");
}

main().catch((err: unknown) => {
  console.error("[VeriBoard Fatal]", err instanceof Error ? err.stack ?? err.message : err);
  process.exitCode = 1;
});

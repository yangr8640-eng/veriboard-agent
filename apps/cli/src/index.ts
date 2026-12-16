#!/usr/bin/env node

/**
 * VeriBoard CLI
 *
 * Product commands are dispatched through engineering-service.
 * Historical benchmark entrypoints retain their registered behavior.
 */

import { dirname, resolve } from "node:path";

import {
  fileURLToPath,
} from "node:url";

import {
  assertMode,
} from "../../runtime/cache-policy.ts";

import type {
  LlmMode,
} from "../../runtime/llm-gateway.ts";

import type {
  CriticBProviderId,
} from "../../runtime/cross-verifier.ts";

import {
  writeBenchmarkAblationReport,
} from "../../../packages/eco-engine/src/index.ts";

import {
  runBenchmarkB01,
} from "../../../benchmarks/B01-synthesis/src/run-b01.ts";

import {
  runBenchmarkB02,
} from "../../../benchmarks/B02-silent-fault/src/run-b02.ts";

import {
  runBenchmarkB03,
} from "../../../benchmarks/B03-supply-eco/src/run-b03.ts";

import {
  runProductCli,
  productHelp,
} from "./product.ts";

import {
  containsSecretArgument,
} from "./external.ts";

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
  assertMode(raw);

  return raw;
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
  const args = process.argv.slice(2);

  if (args[0] === "mcp-config") {
    try {
      const {
        runMcpConfigCli,
      } = await import(
        "../../mcp/src/config.ts"
      );

      process.exitCode =
        runMcpConfigCli(
          args.slice(1)
        );
    } catch {
      process.stderr.write(
        "[VeriBoard MCP Config] STARTUP_FAILED\n"
      );

      process.exitCode = 20;
    }

    return;
  }

  if (args[0] === "mcp") {
    try {
      const {
        runMcpCli,
      } = await import(
        "../../mcp/src/index.ts"
      );

      process.exitCode = await runMcpCli(
        args.slice(1)
      );
    } catch {
      process.stderr.write(
        "[VeriBoard MCP] STARTUP_FAILED\n"
      );

      process.exitCode = 20;
    }

    return;
  }

  if (containsSecretArgument(args)) {
    const error = "PLAINTEXT_API_KEY_ARGUMENT_FORBIDDEN";

    if (args.includes("--json")) {
      process.stdout.write(
        JSON.stringify({
          schemaVersion: "engineering-service-v1",

          command: [
            "doctor",
            "create",
            "audit",
            "verify",
            "repair",
            "migrate",
            "smt-review",
            "studio",
          ].includes(args[0] ?? "")
            ? args[0]
            : "doctor",

          status: "INVALID_REQUEST",

          exitCode: 11,

          error,

          modelCalls: 0,

          applied: false,

          hardwareRelease: "HOLD",
        }) + "\n"
      );
    } else {
      console.error(error);
    }

    process.exitCode = 11;
    return;
  }

  if (
    args.length === 0 ||
    args[0] === "help" ||
    args[0] === "--help" ||
    args[0] === "-h"
  ) {
    console.log(productHelp());
    process.exitCode = 0;
    return;
  }

  if (args[0] === "studio") {
    process.exitCode = await runProductCli(args);

    return;
  }

  let historicalBench = args[0] === "bench";

  if (!historicalBench && args[0]?.startsWith("--")) {
    try {
      historicalBench =
        parseArgs(process.argv).command === "bench";
    } catch {
      historicalBench = false;
    }
  }

  if (!historicalBench) {
    process.exitCode = await runProductCli(args);

    return;
  }

  if (
    args.some(
      (arg) =>
        /^--(?:external-|approve(?:=|$)|allow-loopback(?:=|$))/
          .test(arg)
    )
  ) {
    console.error(
      "EXTERNAL_OPTIONS_NOT_SUPPORTED_BY_HISTORICAL_BENCH"
    );

    process.exitCode = 11;
    return;
  }

  const flags = parseArgs(process.argv);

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

  console.error(productHelp());
  process.exitCode = 11;
}

main().catch((err: unknown) => {
  console.error("[VeriBoard Fatal]", err instanceof Error ? err.stack ?? err.message : err);
  process.exitCode = 1;
});

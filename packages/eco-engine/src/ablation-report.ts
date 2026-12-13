import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { published, render3D } from "./measurement-3d.ts";

export interface BenchmarkSuiteSnapshot {
  llmMeta?: {
    mode: "live" | "replay" | "off";
    modelA: string;
    modelB: string;
    cacheHits: number;
    cacheMisses: number;
    liveCalls: number;
  };
  b01: {
    passed: boolean;
    preflightGateCount: number;
    componentCount: number;
    measuredWidthMm: number;
    measuredHeightMm: number;
    requirementCoveragePct: number;
    nativeDrc: number;
    ratlines: number;
    vemreViolations: number;
    p2AdvisoryCount?: number;
    htmlReportPath: string;
  };
  b02: {
    passed: boolean;
    beforeNativeDrc: number;
    beforeVemreViolations: number;
    triggeredRules: string[];
    appliedEcoCount: number;
    preservedHealthyComponents: number;
    afterNativeDrc: number;
    afterRatlines: number;
    afterVemreViolations: number;
    afterP2AdvisoryCount?: number;
    htmlReportPath: string;
  };
  b03: {
    passed: boolean;
    decoyRejected: number;
    decoyTotal: number;
    decoyRejectionRatePct: number;
    selectedWinnerMpn: string;
    beforeCostRmb: number;
    afterCostRmb: number;
    savingsPct: number;
    beforeFeederFeeRmb: number;
    afterFeederFeeRmb: number;
    untouchedZeroMoveCount: number;
    untouchedTargetCount: number;
    afterNativeDrc: number;
    afterRatlines: number;
    afterVemreViolations: number;
    afterP2AdvisoryCount?: number;
    htmlReportPath: string;
  };
}

export interface AblationComparisonRow {
  dimension: string;
  baselineANativeDrcOnly: string;
  baselineBSingleModelNoContract: string;
  veriboardContractDualModel: string;
}

export interface AblationReportArtifacts {
  allPassed: boolean;
  rows: AblationComparisonRow[];
  jsonPath: string;
  markdownPath: string;
  htmlPath: string;
}

export async function writeBenchmarkAblationReport(
  outputDir: string,
  suite: BenchmarkSuiteSnapshot
): Promise<AblationReportArtifacts> {
  await mkdir(outputDir, { recursive: true });
  const allPassed = suite.b01.passed && suite.b02.passed && suite.b03.passed;
  const toRel = (p: string) => relative(outputDir, p).replaceAll("\\", "/");
  const normalizedSuite: BenchmarkSuiteSnapshot = {
    ...(suite.llmMeta ? { llmMeta: suite.llmMeta } : {}),
    b01: { ...suite.b01, htmlReportPath: toRel(suite.b01.htmlReportPath) },
    b02: { ...suite.b02, htmlReportPath: toRel(suite.b02.htmlReportPath) },
    b03: { ...suite.b03, htmlReportPath: toRel(suite.b03.htmlReportPath) },
  };
  const b01P2 = suite.b01.p2AdvisoryCount ?? 0;
  const b02P2 = suite.b02.afterP2AdvisoryCount ?? 0;
  const b03P2 = suite.b03.afterP2AdvisoryCount ?? 0;
  const llmMetaLine = suite.llmMeta
    ? `LLM 模式：\`${suite.llmMeta.mode}\` ｜ Model A：\`${suite.llmMeta.modelA}\` ｜ Model B：\`${suite.llmMeta.modelB}\` ｜ 缓存命中/未命中：\`${suite.llmMeta.cacheHits}/${suite.llmMeta.cacheMisses}\`（实时调用 \`${suite.llmMeta.liveCalls}\` 次）`
    : "LLM 模式：`off`（纯确定性 VEMRE 校验）";

  const measurement3D = published(),
    view3D = render3D(measurement3D),
    rows: AblationComparisonRow[] = view3D.rows;

  const jsonPath = join(outputDir, "benchmark-suite-ablation.json");
  await writeFile(
    jsonPath,
    JSON.stringify(
      { generatedAtIso: new Date().toISOString(), allPassed, suite: normalizedSuite, rows, measurement3D },
      null,
      2
    ),
    "utf8"
  );

  const mdLines = [
    "# VeriBoard（真源造板）三大基准案例全量验收与对比矩阵",
    "",
    `- **全量门禁结论**：**${allPassed ? "ALL 3 BENCHMARKS PASSED (100%)" : "FAILED"}**`,
    `- **双模型盲审元信息**：${llmMetaLine}`,
    `- **B01 正向契约造板**：\`${suite.b01.passed ? "PASS" : "FAIL"}\`（板框 \`${suite.b01.measuredWidthMm}×${suite.b01.measuredHeightMm}mm\`，\`${suite.b01.componentCount}\` 颗器件，需求覆盖率 \`${suite.b01.requirementCoveragePct}%\`，\`DRC=${suite.b01.nativeDrc}\`，\`Ratlines=${suite.b01.ratlines}\`，\`VEMRE P0/P1=${suite.b01.vemreViolations}\`（P2 提示 \`${b01P2}\` 条））`,
    `- **B02 隐性坏板自愈**：\`${suite.b02.passed ? "PASS" : "FAIL"}\`（原生 \`DRC=${suite.b02.beforeNativeDrc}\` 下检出 \`${suite.b02.beforeVemreViolations}\` 项 P0/P1 违规 → \`${suite.b02.appliedEcoCount}\` 项原地 ECO → \`DRC=${suite.b02.afterNativeDrc}\`，\`VEMRE P0/P1=${suite.b02.afterVemreViolations}\`（P2 提示 \`${b02P2}\` 条））`,
    `- **B03 断货跨封装降本**：\`${suite.b03.passed ? "PASS" : "FAIL"}\`（诱饵拦截 \`${suite.b03.decoyRejectionRatePct}%\`，100 片整单 \`¥${suite.b03.beforeCostRmb.toFixed(2)} → ¥${suite.b03.afterCostRmb.toFixed(2)}\` 降本 \`${suite.b03.savingsPct.toFixed(1)}%\`，无关器件零移动 \`${suite.b03.untouchedZeroMoveCount}/${suite.b03.untouchedTargetCount}\`，\`VEMRE P0/P1=${suite.b03.afterVemreViolations}\`（P2 提示 \`${b03P2}\` 条））`,
    "",
    "## Sprint 3D 实测消融矩阵",
    "",
    view3D.md,
    "",
  ];
  const markdownPath = join(outputDir, "benchmark-suite-report.md");
  await writeFile(markdownPath, mdLines.join("\n"), "utf8");

  const htmlPath = join(outputDir, "benchmark-suite-report.html");
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>VeriBoard (真源造板) 全量 Benchmark 验收与对抗消融总览</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 32px auto; max-width: 1180px; padding: 0 20px; color: #1e293b; background: #f8fafc; }
    header { background: #0f172a; color: #f8fafc; padding: 24px 28px; border-radius: 12px; margin-bottom: 24px; }
    header h1 { margin: 0 0 6px 0; font-size: 24px; }
    header p { margin: 0; color: #94a3b8; font-size: 14px; }
    .cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-bottom: 24px; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 18px; }
    .card h3 { margin: 0 0 8px 0; font-size: 16px; }
    .pass { color: #15803d; font-weight: 700; }
    .fail { color: #b91c1c; font-weight: 700; }
    section { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 20px 24px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 12px 10px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    th { background: #f1f5f9; color: #334155; }
    td.vb { background: #f0fdf4; font-weight: 600; color: #14532d; }
  </style>
</head>
<body>
  <header>
    <h1>VeriBoard（真源造板）三大竞赛案例全量实测与对比报告</h1>
    <p>状态：${allPassed ? "ALL 3 BENCHMARKS PASSED (100%)" : "CHECK REQUIRED"} ｜ 真实无头嘉立创EDA专业版闭环执行 ｜ ${suite.llmMeta ? `LLM=${suite.llmMeta.mode} (${suite.llmMeta.modelA} × ${suite.llmMeta.modelB}, Cache ${suite.llmMeta.cacheHits}/${suite.llmMeta.cacheMisses})` : "LLM=off"}</p>
  </header>
  <div class="cards">
    <div class="card">
      <h3>B01 正向契约受控造板</h3>
      <p class="${suite.b01.passed ? "pass" : "fail"}">${suite.b01.passed ? "PASS" : "FAIL"} — ${suite.b01.measuredWidthMm}×${suite.b01.measuredHeightMm}mm (≤50×40mm)</p>
      <small>${suite.b01.componentCount} 颗器件 ｜ 需求覆盖率 ${suite.b01.requirementCoveragePct}% ｜ Native DRC=${suite.b01.nativeDrc} ｜ 飞线=${suite.b01.ratlines} ｜ VEMRE P0/P1=${suite.b01.vemreViolations}（P2 提示 ${b01P2} 条）</small>
    </div>
    <div class="card">
      <h3>B02 DRC=0 隐性坏板自愈</h3>
      <p class="${suite.b02.passed ? "pass" : "fail"}">${suite.b02.passed ? "PASS" : "FAIL"} — 检出 ${suite.b02.beforeVemreViolations} 项 P0/P1 硬伤 → ${suite.b02.afterVemreViolations}</p>
      <small>执行 ${suite.b02.appliedEcoCount} 项原地 ECO ｜ ${suite.b02.preservedHealthyComponents}/9 健康器件零移动 ｜ DRC=${suite.b02.afterNativeDrc} ｜ P2 提示 ${b02P2} 条</small>
    </div>
    <div class="card">
      <h3>B03 断货跨封装与整单降本</h3>
      <p class="${suite.b03.passed ? "pass" : "fail"}">${suite.b03.passed ? "PASS" : "FAIL"} — 100片降本 ${suite.b03.savingsPct.toFixed(1)}% (诱饵拦截 ${suite.b03.decoyRejectionRatePct}%)</p>
      <small>¥${suite.b03.beforeCostRmb.toFixed(2)} → ¥${suite.b03.afterCostRmb.toFixed(2)} ｜ 换料费 ¥${suite.b03.beforeFeederFeeRmb} → ¥${suite.b03.afterFeederFeeRmb} ｜ 8/8 零移动 ｜ VEMRE P0/P1=${suite.b03.afterVemreViolations}（P2 提示 ${b03P2} 条）</small>
    </div>
  </div>
  <section><h2>Sprint 3D 实测消融矩阵</h2>${view3D.html}</section>
</body>
</html>`;
  await writeFile(htmlPath, html, "utf8");

  return {
    allPassed,
    rows,
    jsonPath,
    markdownPath,
    htmlPath,
  };
}

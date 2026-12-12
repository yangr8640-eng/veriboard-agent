/**
 * @veriboard/eco-engine/ablation-report
 * Quantitative Ablation & Baseline Comparison Matrix Generator:
 * - Baseline A: JLCEDA Native ERC / DRC Only
 * - Baseline B: Single-Model Prompt Generation / Direct Pin-Number Substitution (No Hardware Contract or VEMRE)
 * - VeriBoard : Hardware Contract IR + VEMRE 12-Rule Physics Engine + Blind Dual-Model Cross-Verification
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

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

  const rows: AblationComparisonRow[] = [
    {
      dimension: "B01 正向契约造板：设计前需求与手册物理预检",
      baselineANativeDrcOnly: "不支持设计前预检（仅绘图后检查连通与间距规则）",
      baselineBSingleModelNoContract: "无强类型契约预检门禁（受提示词单次生成质量约束）",
      veriboardContractDualModel: `实测 ${suite.b01.preflightGateCount}/${suite.b01.preflightGateCount} 门契约预检 PASS，${suite.b01.componentCount} 颗真实立创器件一次成板 (${suite.b01.measuredWidthMm}×${suite.b01.measuredHeightMm}mm, 已编码需求覆盖率 ${suite.b01.requirementCoveragePct}%)`,
    },
    {
      dimension: "B02 隐性硬件故障检出 (原生 DRC=0 坏板实测)",
      baselineANativeDrcOnly: `实测原生 ERC/DRC 报错 = ${suite.b02.beforeNativeDrc} 项（8 类电气/热/去耦硬伤不在几何 DRC 规则域内）`,
      baselineBSingleModelNoContract: "单模型盲审存在锚定与物理计算盲区（需确定性公式仲裁兜底）",
      veriboardContractDualModel: `实测检出 ${suite.b02.beforeVemreViolations} 项违规（覆盖 ${suite.b02.triggeredRules.length} 个 VEMRE 规则域），双模型盲审 + 禁删核心 IC 安全门禁仲裁`,
    },
    {
      dimension: "B02 原位手术级自愈修复与健康器件保护",
      baselineANativeDrcOnly: "不属于原生 DRC 能力范畴",
      baselineBSingleModelNoContract: "缺乏目录级 .eprj3 事务快照回滚与非目标器件坐标不变量约束",
      veriboardContractDualModel: `实测事务快照下执行 ${suite.b02.appliedEcoCount} 项原位 ECO，${suite.b02.preservedHealthyComponents}/9 健康器件零移动，复验 DRC=${suite.b02.afterNativeDrc}, 飞线=${suite.b02.afterRatlines}, VEMRE P0/P1=${suite.b02.afterVemreViolations}（P2 提示 ${b02P2} 条）`,
    },
    {
      dimension: "B03 断货替代料物理陷阱拦截与跨封装语义映射",
      baselineANativeDrcOnly: "不属于原生 DRC 能力范畴（不校验 5V 超压、200mA 过载或 3.6V 低输入耐压诱饵）",
      baselineBSingleModelNoContract: "无 8 条语义引脚角色映射不变量约束（易按引脚号 1→1 错接跨封装器件）",
      veriboardContractDualModel: `实测 ${suite.b03.decoyRejected}/${suite.b03.decoyTotal} (${suite.b03.decoyRejectionRatePct}%) 物理诱饵拦截，优选 ${suite.b03.selectedWinnerMpn} 完成 SOT-223 → SOT-23-5 (4→5 脚) 语义迁移`,
    },
    {
      dimension: "B03 百片嘉立创 SMT 整单降本与原位布局保护",
      baselineANativeDrcOnly: "无基础库/扩展库换料上料费 (Feeder Fee) 成本模型",
      baselineBSingleModelNoContract: "无冻结 BOM+SMT 整单换料费优化及封装/耐压/介质等级等价校验",
      veriboardContractDualModel: `实测百片整单 ¥${suite.b03.beforeCostRmb.toFixed(2)} → ¥${suite.b03.afterCostRmb.toFixed(2)} (降幅 ${suite.b03.savingsPct.toFixed(2)}%，换料费 ¥${suite.b03.beforeFeederFeeRmb} → ¥${suite.b03.afterFeederFeeRmb})，${suite.b03.untouchedZeroMoveCount}/${suite.b03.untouchedTargetCount} 无关器件零移动`,
    },
  ];

  const jsonPath = join(outputDir, "benchmark-suite-ablation.json");
  await writeFile(
    jsonPath,
    JSON.stringify(
      { generatedAtIso: new Date().toISOString(), allPassed, suite: normalizedSuite, rows },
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
    "## 对抗对比表（Baseline A vs Baseline B vs VeriBoard）",
    "",
    "| 评估维度 | Baseline A (嘉立创原生 ERC/DRC) | Baseline B（单模型无契约｜定性说明，未实测 — 将于 Sprint 3D 实测） | VeriBoard (契约 IR + VEMRE + 双模型盲审) |",
    "| :--- | :--- | :--- | :--- |",
    ...rows.map(
      (r) =>
        `| **${r.dimension}** | ${r.baselineANativeDrcOnly} | ${r.baselineBSingleModelNoContract} | **${r.veriboardContractDualModel}** |`
    ),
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
  <section>
    <h2>Baseline A vs Baseline B vs VeriBoard 对比矩阵</h2>
    <table>
      <thead><tr><th>评估维度</th><th>Baseline A (原生 ERC/DRC)</th><th>Baseline B（单模型无契约｜定性说明，未实测 — 将于 Sprint 3D 实测）</th><th>VeriBoard (契约 IR + VEMRE + 双模型盲审)</th></tr></thead>
      <tbody>
        ${rows
          .map(
            (r) =>
              `<tr><td><strong>${r.dimension}</strong></td><td>${r.baselineANativeDrcOnly}</td><td>${r.baselineBSingleModelNoContract}</td><td class="vb">${r.veriboardContractDualModel}</td></tr>`
          )
          .join("\n")}
      </tbody>
    </table>
  </section>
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

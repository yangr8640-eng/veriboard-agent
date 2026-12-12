/**
 * @veriboard/eco-engine
 * Transactional Engineering Change Order (ECO) coordinator, directory-level snapshot/rollback manager,
 * and Manufacturing Evidence Pack (Gerber / BOM / CPL / PNG / HTML Verification Report) exporter.
 */

import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import type {
  EcoOperation,
  HardwareContractDocument,
  RuleViolation,
} from "../../contract-ir/src/index.ts";
import type { CrossVerificationReport } from "../../cross-verifier/src/index.ts";
import type { LcedaCliAdapter } from "../../jlc-adapter/src/index.ts";

export interface ProjectSnapshotHandle {
  snapshotId: string;
  sourceProjectDir: string;
  backupDir: string;
  createdAtIso: string;
}

export interface ManufacturingArtifactsSummary {
  bomCsvPath?: string;
  pickAndPlaceCsvPath?: string;
  gerberZipPath?: string;
  schematicPngPath?: string;
  pcbPngPath?: string;
}

export interface RequirementTraceabilityEntry {
  reqId: string;
  category: string;
  title: string;
  specification: string;
  targetRefs: string[];
  verified: boolean;
  measuredEvidence: string;
}

export interface LdoCapabilityDelta {
  sourceMpn: string;
  targetMpn: string;
  sourceRatedCurrentMa: number;
  targetRatedCurrentMa: number;
  systemPeakDemandMa: number;
  systemContinuousDemandMa: number;
  peakCurrentMarginRatio: number;
  continuousCurrentMarginRatio: number;
  worstCaseVinMaxV: number;
  targetVinMaxV: number;
  vinHeadroomV: number;
  worstCaseAmbientTempC: number;
  targetThetaJaCPerW?: number;
  worstCaseTjAt40C: number;
  maxAllowedTjC: number;
  loadEnvelopePreserved: boolean;
  disclosureNote: string;
}

export interface BomCostComparisonSummary {
  batchSizeBoards: number;
  beforeTotalRmb: number;
  afterTotalRmb: number;
  netSavingsRmb: number;
  savingsPct: number;
  beforeFeederFeeRmb: number;
  afterFeederFeeRmb: number;
  feederFeeSavingsRmb: number;
  stockoutBeforeCount: number;
  stockoutAfterCount: number;
  capabilityDelta?: LdoCapabilityDelta;
  lineItems: Array<{
    designators: string[];
    beforeMpn: string;
    beforeLcsc: string;
    beforeTier: string;
    afterMpn: string;
    afterLcsc: string;
    afterTier: string;
    migrationLevel: "UNCHANGED" | "L1_BASIC_CONSOLIDATION" | "L2_CROSS_PACKAGE_IC";
    note: string;
  }>;
}

export interface EvidencePackResult {
  outputDir: string;
  htmlReportPath: string;
  manufacturing: ManufacturingArtifactsSummary;
}

/**
 * Creates a full directory-level snapshot of a `.eprj3` project folder before applying any ECO.
 */
export async function createProjectSnapshot(projectDir: string): Promise<ProjectSnapshotHandle> {
  const snapshotId = randomUUID();
  const backupDir = join(tmpdir(), `veriboard_snap_${snapshotId}`);
  await mkdir(backupDir, { recursive: true });
  if (existsSync(projectDir)) {
    await cp(projectDir, backupDir, { recursive: true });
  }
  return {
    snapshotId,
    sourceProjectDir: projectDir,
    backupDir,
    createdAtIso: new Date().toISOString(),
  };
}

/**
 * Atomically restores a `.eprj3` project folder from a snapshot when verification fails or regresses.
 */
export async function restoreProjectSnapshot(handle: ProjectSnapshotHandle): Promise<void> {
  if (!existsSync(handle.backupDir)) {
    throw new Error(`Snapshot backup directory missing: ${handle.backupDir}`);
  }
  await rm(handle.sourceProjectDir, { recursive: true, force: true });
  await mkdir(handle.sourceProjectDir, { recursive: true });
  await cp(handle.backupDir, handle.sourceProjectDir, { recursive: true });
}

export async function discardProjectSnapshot(handle: ProjectSnapshotHandle): Promise<void> {
  await rm(handle.backupDir, { recursive: true, force: true }).catch(() => undefined);
}

/**
 * Exports real manufacturing files (BOM, Pick & Place, Gerber, Schematic PNG, PCB PNG)
 * from an open JLCEDA Pro session into `outputDir/manufacturing` and `outputDir/screenshots`.
 */
export async function exportManufacturingAndScreenshots(
  adapter: LcedaCliAdapter,
  sessionId: string,
  outputDir: string
): Promise<ManufacturingArtifactsSummary> {
  const mfgDir = join(outputDir, "manufacturing");
  const shotDir = join(outputDir, "screenshots");
  await mkdir(mfgDir, { recursive: true });
  await mkdir(shotDir, { recursive: true });

  const exported = await adapter.invokeCode<{
    bomCsv?: string;
    cplCsv?: string;
    gerberB64?: string;
    gerberName?: string;
    schPngB64?: string;
    pcbPngB64?: string;
  }>(
    sessionId,
    `
    function blobToB64(blob) {
      return new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result || '').split(',')[1] || '');
        fr.onerror = (e) => reject(e);
        fr.readAsDataURL(blob);
      });
    }

    const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo().catch(() => []);
    const pcbs = await eda.dmt_Pcb.getAllPcbsInfo().catch(() => []);
    const proj = await eda.dmt_Project.getCurrentProjectInfo().catch(() => null);
    const board = proj?.data?.[0];
    const schPageUuid = pages?.[0]?.uuid || board?.schematic?.page?.[0]?.uuid;
    const pcbUuid = pcbs?.[0]?.uuid || board?.pcb?.uuid;
    const out = {};

    if (schPageUuid) {
      const schTab = await eda.dmt_EditorControl.openDocument(schPageUuid);
      if (schTab) await eda.dmt_EditorControl.waitForDocumentReady(schTab, 30000);
      try {
        const bom = await eda.sch_ManufactureData.getBomFile('BOM', 'csv');
        out.bomCsv = await bom.text();
      } catch (_) {}
      try {
        const png = await eda.sch_ManufactureData.getPngFile('schematic', { width: 1600 });
        out.schPngB64 = await blobToB64(png);
      } catch (_) {
        try {
          await eda.dmt_EditorControl.zoomToAllPrimitives();
          const shot = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(schTab);
          out.schPngB64 = await blobToB64(shot);
        } catch (_) {}
      }
    }

    if (pcbUuid) {
      const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
      if (pcbTab) await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 30000);
      try {
        const cpl = await eda.pcb_ManufactureData.getPickAndPlaceFile('PickAndPlace', 'csv');
        out.cplCsv = await cpl.text();
      } catch (_) {}
      try {
        const gerber = await eda.pcb_ManufactureData.getGerberFile('Gerber');
        out.gerberName = gerber.name || 'Gerber.zip';
        out.gerberB64 = await blobToB64(gerber);
      } catch (_) {}
      try {
        await eda.pcb_Document.zoomToBoardOutline().catch(() => eda.dmt_EditorControl.zoomToAllPrimitives());
        const pcbShot = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(pcbTab);
        out.pcbPngB64 = await blobToB64(pcbShot);
      } catch (_) {}
    }

    return out;
    `,
    { timeoutMs: 90_000 }
  );

  const summary: ManufacturingArtifactsSummary = {};
  if (!exported.ok) {
    return summary;
  }

  const val = exported.value;
  if (val.bomCsv) {
    summary.bomCsvPath = join(mfgDir, "BOM.csv");
    await writeFile(summary.bomCsvPath, val.bomCsv, "utf8");
  }
  if (val.cplCsv) {
    summary.pickAndPlaceCsvPath = join(mfgDir, "PickAndPlace.csv");
    await writeFile(summary.pickAndPlaceCsvPath, val.cplCsv, "utf8");
  }
  if (val.gerberB64) {
    summary.gerberZipPath = join(mfgDir, val.gerberName ?? "Gerber.zip");
    await writeFile(summary.gerberZipPath, Buffer.from(val.gerberB64, "base64"));
  }
  if (val.schPngB64) {
    summary.schematicPngPath = join(shotDir, "schematic.png");
    await writeFile(summary.schematicPngPath, Buffer.from(val.schPngB64, "base64"));
  }
  if (val.pcbPngB64) {
    summary.pcbPngPath = join(shotDir, "pcb.png");
    await writeFile(summary.pcbPngPath, Buffer.from(val.pcbPngB64, "base64"));
  }

  return summary;
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Generates the complete `evidence-pack/` folder including JSON audit artifacts and `verification-report.html`.
 */
export async function writeEvidencePack(params: {
  outputDir: string;
  projectName: string;
  contractBefore?: HardwareContractDocument;
  contractAfter: HardwareContractDocument;
  violationsBefore: RuleViolation[];
  violationsAfter: RuleViolation[];
  appliedEco: EcoOperation[];
  crossVerification: CrossVerificationReport;
  manufacturing: ManufacturingArtifactsSummary;
  requirementTraceability?: RequirementTraceabilityEntry[];
  bomCostComparison?: BomCostComparisonSummary;
}): Promise<EvidencePackResult> {
  await mkdir(params.outputDir, { recursive: true });

  await writeFile(
    join(params.outputDir, "hardware-contract.json"),
    JSON.stringify(params.contractAfter, null, 2),
    "utf8"
  );
  await writeFile(
    join(params.outputDir, "semantic-violations.json"),
    JSON.stringify({ before: params.violationsBefore, after: params.violationsAfter }, null, 2),
    "utf8"
  );
  await writeFile(
    join(params.outputDir, "eco-diff.json"),
    JSON.stringify(params.appliedEco, null, 2),
    "utf8"
  );
  await writeFile(
    join(params.outputDir, "model-disagreements.json"),
    JSON.stringify(params.crossVerification, null, 2),
    "utf8"
  );

  const drcBefore = {
    nativeSchDrc: params.contractBefore?.pcbPhysical?.dfm.nativeSchDrcErrorCount ?? 0,
    nativePcbDrc: params.contractBefore?.pcbPhysical?.dfm.nativePcbDrcErrorCount ?? 0,
    ratlines: params.contractBefore?.pcbPhysical?.dfm.unroutedRatlineCount ?? 0,
    vemreTotal: params.violationsBefore.length,
    vemreP0: params.violationsBefore.filter((v) => v.severity === "P0").length,
    vemreP1: params.violationsBefore.filter((v) => v.severity === "P1").length,
    vemreP2: params.violationsBefore.filter((v) => v.severity === "P2").length,
  };
  const drcAfter = {
    nativeSchDrc: params.contractAfter.pcbPhysical?.dfm.nativeSchDrcErrorCount ?? 0,
    nativePcbDrc: params.contractAfter.pcbPhysical?.dfm.nativePcbDrcErrorCount ?? 0,
    ratlines: params.contractAfter.pcbPhysical?.dfm.unroutedRatlineCount ?? 0,
    vemreTotal: params.violationsAfter.length,
    vemreP0: params.violationsAfter.filter((v) => v.severity === "P0").length,
    vemreP1: params.violationsAfter.filter((v) => v.severity === "P1").length,
    vemreP2: params.violationsAfter.filter((v) => v.severity === "P2").length,
  };

  await writeFile(
    join(params.outputDir, "drc-before-after.json"),
    JSON.stringify({ before: drcBefore, after: drcAfter }, null, 2),
    "utf8"
  );

  if (params.requirementTraceability) {
    await writeFile(
      join(params.outputDir, "requirement-traceability.json"),
      JSON.stringify(params.requirementTraceability, null, 2),
      "utf8"
    );
  }
  if (params.bomCostComparison) {
    await writeFile(
      join(params.outputDir, "bom-cost-comparison.json"),
      JSON.stringify(params.bomCostComparison, null, 2),
      "utf8"
    );
  }

  const htmlReportPath = join(params.outputDir, "verification-report.html");
  const violationRows = params.violationsBefore
    .map((v) => {
      const resolved = !params.violationsAfter.some((a) => a.rule === v.rule && a.title === v.title);
      return `<tr>
        <td><code>${escapeHtml(v.rule)}</code></td>
        <td><span class="badge ${v.severity.toLowerCase()}">${escapeHtml(v.severity)}</span></td>
        <td><strong>${escapeHtml(v.title)}</strong><br/><small>${escapeHtml(v.detail)}</small></td>
        <td>${escapeHtml(v.affectedDesignators.join(", ") || "-")}</td>
        <td><span class="status ${resolved ? "pass" : "fail"}">${resolved ? "FIXED" : "OPEN"}</span></td>
      </tr>`;
    })
    .join("\n");

  const ecoRows = params.appliedEco
    .map(
      (op) => `<tr>
        <td><code>${escapeHtml(op.opId)}</code></td>
        <td><code>${escapeHtml(op.kind)}</code></td>
        <td>${escapeHtml(op.targetRef)}</td>
        <td>${escapeHtml(op.rationale)}</td>
      </tr>`
    )
    .join("\n");

  const reqSectionHtml = params.requirementTraceability
    ? `<section>
    <h2>需求与数据手册契约追溯矩阵 (${params.requirementTraceability.filter((r) => r.verified).length}/${params.requirementTraceability.length} 覆盖率 ${Math.round((params.requirementTraceability.filter((r) => r.verified).length / Math.max(params.requirementTraceability.length, 1)) * 100)}%)</h2>
    <table>
      <thead><tr><th>需求 ID</th><th>域</th><th>规格约束</th><th>绑定图元/网络</th><th>实测回读证据</th><th>验收</th></tr></thead>
      <tbody>${params.requirementTraceability
        .map(
          (r) => `<tr>
        <td><code>${escapeHtml(r.reqId)}</code></td>
        <td>${escapeHtml(r.category)}</td>
        <td><strong>${escapeHtml(r.title)}</strong><br/><small>${escapeHtml(r.specification)}</small></td>
        <td><code>${escapeHtml(r.targetRefs.join(", "))}</code></td>
        <td>${escapeHtml(r.measuredEvidence)}</td>
        <td><span class="${r.verified ? "pass" : "fail"}"><strong>${r.verified ? "VERIFIED" : "MISSING"}</strong></span></td>
      </tr>`
        )
        .join("\n")}</tbody>
    </table>
  </section>`
    : "";

  const capDeltaHtml = params.bomCostComparison?.capabilityDelta
    ? (() => {
        const d = params.bomCostComparison.capabilityDelta;
        return `<h3>器件带载能力与热包络如实披露 (Capability Delta)</h3>
    <p>${escapeHtml(d.disclosureNote)}</p>
    <table>
      <thead><tr><th>指标</th><th>原器件 (${escapeHtml(d.sourceMpn)})</th><th>替代器件 (${escapeHtml(d.targetMpn)})</th><th>系统需求 / 裕量与判定</th></tr></thead>
      <tbody>
        <tr><td>额定输出电流</td><td>${d.sourceRatedCurrentMa} mA</td><td>${d.targetRatedCurrentMa} mA</td><td>峰值 ${d.systemPeakDemandMa} mA (${d.peakCurrentMarginRatio}× 余量) ｜ 持续 ${d.systemContinuousDemandMa} mA (${d.continuousCurrentMarginRatio}× 余量)</td></tr>
        <tr><td>输入耐压裕量</td><td>—</td><td>Vin_max = ${d.targetVinMaxV} V</td><td>最坏 VBUS=${d.worstCaseVinMaxV} V ｜ 余量 +${d.vinHeadroomV} V</td></tr>
        <tr><td>最坏稳态结温 (${d.worstCaseVinMaxV}V / ${d.worstCaseAmbientTempC}°C / ${d.systemContinuousDemandMa}mA)</td><td>—</td><td>Tj = ${d.worstCaseTjAt40C} °C (θJA=${d.targetThetaJaCPerW ?? "-"} °C/W)</td><td>安全上限 ≤ ${d.maxAllowedTjC} °C ｜ 负载包络保留：<strong class="${d.loadEnvelopePreserved ? "pass" : "fail"}">${d.loadEnvelopePreserved ? "TRUE (PASS)" : "FALSE (REJECTED)"}</strong></td></tr>
      </tbody>
    </table>`;
      })()
    : "";

  const bomSectionHtml = params.bomCostComparison
    ? `<section>
    <h2>100 片量产 BOM + 嘉立创 SMT 整单降本核算 (总成本 ¥${params.bomCostComparison.beforeTotalRmb.toFixed(2)} → ¥${params.bomCostComparison.afterTotalRmb.toFixed(2)}，降幅 ${params.bomCostComparison.savingsPct.toFixed(1)}%，缺料 ${params.bomCostComparison.stockoutBeforeCount} → ${params.bomCostComparison.stockoutAfterCount})</h2>
    <p>扩展库换料上料费 (Feeder Fee)：<strong>¥${params.bomCostComparison.beforeFeederFeeRmb.toFixed(2)} → ¥${params.bomCostComparison.afterFeederFeeRmb.toFixed(2)}</strong>（节省 ¥${params.bomCostComparison.feederFeeSavingsRmb.toFixed(2)}）｜ 整单净节省：<strong>¥${params.bomCostComparison.netSavingsRmb.toFixed(2)}</strong></p>
    ${capDeltaHtml}
    <table>
      <thead><tr><th>位号</th><th>变更等级</th><th>原型号 / C编号 (库别)</th><th>新型号 / C编号 (库别)</th><th>工程说明</th></tr></thead>
      <tbody>${params.bomCostComparison.lineItems
        .map(
          (item) => `<tr>
        <td><code>${escapeHtml(item.designators.join(", "))}</code></td>
        <td><code>${escapeHtml(item.migrationLevel)}</code></td>
        <td>${escapeHtml(item.beforeMpn)} (<code>${escapeHtml(item.beforeLcsc)}</code>, ${escapeHtml(item.beforeTier)})</td>
        <td>${escapeHtml(item.afterMpn)} (<code>${escapeHtml(item.afterLcsc)}</code>, ${escapeHtml(item.afterTier)})</td>
        <td>${escapeHtml(item.note)}</td>
      </tr>`
        )
        .join("\n")}</tbody>
    </table>
  </section>`
    : "";

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>VeriBoard (真源造板) Hardware Verification Report — ${escapeHtml(params.projectName)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 32px auto; max-width: 1120px; padding: 0 20px; color: #1e293b; background: #f8fafc; }
    header { background: #0f172a; color: #f8fafc; padding: 24px 28px; border-radius: 12px; margin-bottom: 24px; }
    header h1 { margin: 0 0 6px 0; font-size: 24px; }
    header p { margin: 0; color: #94a3b8; font-size: 14px; }
    .cards { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; margin-bottom: 24px; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 16px; }
    .card .label { font-size: 12px; color: #64748b; text-transform: uppercase; }
    .card .val { font-size: 26px; font-weight: 700; margin-top: 6px; }
    .pass { color: #15803d; }
    .fail { color: #b91c1c; }
    section { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 20px 24px; margin-bottom: 24px; }
    h2 { margin-top: 0; font-size: 18px; border-bottom: 1px solid #f1f5f9; padding-bottom: 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid #f1f5f9; vertical-align: top; }
    th { color: #475569; background: #f8fafc; }
    .badge { padding: 2px 8px; border-radius: 999px; font-weight: 600; font-size: 11px; }
    .badge.p0 { background: #fee2e2; color: #991b1b; }
    .badge.p1 { background: #fef3c7; color: #92400e; }
    .badge.p2 { background: #e0f2fe; color: #075985; }
    .shots { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    .shots img { width: 100%; border: 1px solid #cbd5e1; border-radius: 8px; background: #0f172a; }
  </style>
</head>
<body>
  <header>
    <h1>VeriBoard（真源造板）制造级验证证据报告</h1>
    <p>工程：${escapeHtml(params.projectName)} ｜ LLM 模式：${escapeHtml(params.crossVerification.llmMode ?? "off")} ｜ 双模型验证：${escapeHtml(params.crossVerification.modelA.actualModel ?? params.crossVerification.modelA.modelId)} × ${escapeHtml(params.crossVerification.modelB.actualModel ?? params.crossVerification.modelB.modelId)} ｜ 生成时间：${escapeHtml(params.crossVerification.timestampIso)}</p>
  </header>

  <div class="cards">
    <div class="card">
      <div class="label">嘉立创原生 ERC / DRC</div>
      <div class="val ${drcAfter.nativeSchDrc + drcAfter.nativePcbDrc === 0 ? "pass" : "fail"}">${drcBefore.nativeSchDrc + drcBefore.nativePcbDrc} → ${drcAfter.nativeSchDrc + drcAfter.nativePcbDrc}</div>
    </div>
    <div class="card">
      <div class="label">VEMRE 硬件语义 (P0/P1 ｜ P2 提示)</div>
      <div class="val ${drcAfter.vemreP0 + drcAfter.vemreP1 === 0 ? "pass" : "fail"}">${drcBefore.vemreP0 + drcBefore.vemreP1} → ${drcAfter.vemreP0 + drcAfter.vemreP1} <small style="font-size:13px;color:#64748b;">(P2: ${drcAfter.vemreP2})</small></div>
    </div>
    <div class="card">
      <div class="label">未布通飞线 (Ratlines)</div>
      <div class="val ${drcAfter.ratlines === 0 ? "pass" : "fail"}">${drcBefore.ratlines} → ${drcAfter.ratlines}</div>
    </div>
    <div class="card">
      <div class="label">制造放行门禁</div>
      <div class="val ${params.crossVerification.releaseGatePassed ? "pass" : "fail"}">${params.crossVerification.releaseGatePassed ? "PASS" : "BLOCKED"}</div>
    </div>
  </div>

  <section>
    <h2>一、VEMRE 硬件语义与 JLC-DFM 诊断闭环明细</h2>
    <table>
      <thead><tr><th>规则</th><th>级别</th><th>工程缺陷与物理判据</th><th>涉及位号</th><th>状态</th></tr></thead>
      <tbody>${violationRows || '<tr><td colspan="5">零违规（100% 通过）</td></tr>'}</tbody>
    </table>
  </section>

  <section>
    <h2>二、已执行的事务级最小 ECO 变更集 (${params.appliedEco.length} 项)</h2>
    <table>
      <thead><tr><th>ECO ID</th><th>操作类型</th><th>目标对象</th><th>工程依据</th></tr></thead>
      <tbody>${ecoRows || '<tr><td colspan="4">无需变更（正向契约一次综合达标）</td></tr>'}</tbody>
    </table>
  </section>

  ${reqSectionHtml}
  ${bomSectionHtml}

  <section>
    <h2>三、原理图与 PCB 实渲染快照 & 生产交付清单</h2>
    <p>已导出生产文件：BOM=${params.manufacturing.bomCsvPath ? "✅" : "—"} ｜ 贴片坐标 CPL=${params.manufacturing.pickAndPlaceCsvPath ? "✅" : "—"} ｜ Gerber=${params.manufacturing.gerberZipPath ? "✅" : "—"}</p>
    <div class="shots">
      <div><h4>原理图快照 (Schematic)</h4>${params.manufacturing.schematicPngPath ? '<img src="screenshots/schematic.png" alt="Schematic" />' : "<p>未生成</p>"}</div>
      <div><h4>PCB 版图快照 (PCB Layout)</h4>${params.manufacturing.pcbPngPath ? '<img src="screenshots/pcb.png" alt="PCB" />' : "<p>未生成</p>"}</div>
    </div>
  </section>
</body>
</html>`;

    await writeFile(htmlReportPath, html, "utf8");
  return {
    outputDir: params.outputDir,
    htmlReportPath,
    manufacturing: params.manufacturing,
  };
}

export * from "./ablation-report.ts";

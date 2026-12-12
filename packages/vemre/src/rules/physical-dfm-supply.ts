/**
 * @veriboard/vemre/rules/physical-dfm-supply
 * Deterministic PCB Physical (P09, P10), JLC Manufacturing DFM (M11), and Supply-Chain BOM (S12) rules.
 */

import {
  WIDTH_EPS_MIL,
  type HardwareContractDocument,
  type RuleViolation,
} from "../../../contract-ir/src/index.ts";

/**
 * IPC-2221 Trace Current Capacity (External k=0.048, Internal k=0.024):
 * Area (mils^2) = widthMil * (1.378 * copperWeightOz)
 * I_max (Amps) = k * (dT ^ 0.44) * (Area ^ 0.725)
 */
export function computeIpc2221CurrentMa(
  widthMil: number,
  copperWeightOz: number,
  tempRiseC = 10,
  isInternalLayer = false
): number {
  const k = isInternalLayer ? 0.024 : 0.048;
  const thicknessMil = 1.378 * copperWeightOz;
  const areaMils2 = Math.max(widthMil, 0.1) * thicknessMil;
  const amps = k * Math.pow(tempRiseC, 0.44) * Math.pow(areaMils2, 0.725);
  return amps * 1000;
}

export function computeRequiredWidthMilForCurrentMa(
  targetCurrentMa: number,
  copperWeightOz: number,
  tempRiseC = 10,
  isInternalLayer = false
): number {
  const k = isInternalLayer ? 0.024 : 0.048;
  const targetAmps = targetCurrentMa / 1000;
  const thicknessMil = 1.378 * copperWeightOz;
  const areaNeeded = Math.pow(targetAmps / (k * Math.pow(tempRiseC, 0.44)), 1 / 0.725);
  return Math.ceil(areaNeeded / thicknessMil);
}

function inferIsInternalLayer(layerId: number, explicitFlag?: boolean): boolean {
  if (explicitFlag !== undefined) return explicitFlag;
  // In EasyEDA Pro, layerId 1 = TopLayer, 2 = BottomLayer; inner copper layers are >= 15 (e.g. 15..46)
  return layerId !== 1 && layerId !== 2;
}

/**
 * P09: Power Trace Current-Carrying & IR-Drop Bottleneck Analysis.
 * Respects internal vs external copper derating (k=0.024 vs 0.048) and per-segment vs main-trunk currents.
 */
export function evaluateP09CurrentCapacity(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  const traces = contract.pcbPhysical?.traces ?? [];
  if (traces.length === 0) return out;

  const copperOz = contract.boardConstraints.copperWeightOz;
  for (const rail of contract.powerRails) {
    const railTraces = traces.filter((t) => t.netName === rail.netName);
    if (railTraces.length === 0) continue;

    // Filter out short (<80mil / ~2mm) fine-pitch pad-escape neck stubs (IPC-2152 thermal heat-sinking into pad)
    const nonStubTraces = railTraces.filter(
      (t) => Math.hypot(t.endXMil - t.startXMil, t.endYMil - t.startYMil) >= 80
    );
    const effectiveTraces = nonStubTraces.length > 0 ? nonStubTraces : railTraces;

    // Evaluate trunk segments (or all non-stub segments if none explicitly tagged)
    const candidateSegments = effectiveTraces.some((t) => t.isMainTrunk || t.expectedCurrentMa !== undefined)
      ? effectiveTraces.filter((t) => t.isMainTrunk || t.expectedCurrentMa !== undefined)
      : effectiveTraces;

    for (const seg of candidateSegments) {
      const internal = inferIsInternalLayer(seg.layerId, seg.isInternalLayer);
      const demandMa = seg.expectedCurrentMa ?? rail.maxPeakCurrentMa;
      const maxCapMa = computeIpc2221CurrentMa(seg.widthMil, copperOz, 10, internal);

      // Also check DC resistance voltage drop: R_sheet(1oz) ≈ 0.5 mΩ/sq
      const lengthMil = Math.hypot(seg.endXMil - seg.startXMil, seg.endYMil - seg.startYMil);
      const squares = lengthMil / Math.max(seg.widthMil, 0.5);
      const rMohm = (0.5 / copperOz) * squares;
      const dropMv = (demandMa / 1000) * rMohm;
      const maxDropMv = rail.maxAllowedDropMv ?? 50;

      if (maxCapMa < demandMa || dropMv > maxDropMv) {
        const reqWidth = Math.max(
          computeRequiredWidthMilForCurrentMa(demandMa, copperOz, 10, internal),
          16
        );
        const hasExplicitTrunkData = seg.isMainTrunk === true || seg.expectedCurrentMa !== undefined;
        out.push({
          id: `P09-WIDTH-${rail.netName}-${seg.id}`,
          rule: "P09_CURRENT_CAPACITY",
          severity: hasExplicitTrunkData || maxCapMa < demandMa ? "P0" : "P1",
          title: `电源轨 '${rail.netName}' 线段 ${seg.id} 存在载流/压降瓶颈 (${seg.widthMil}mil${internal ? " 内层" : ""}, 承载 ${Math.round(maxCapMa)}mA, 压降 ${dropMv.toFixed(1)}mV)`,
          detail: `按 IPC-2221 (${copperOz}oz${internal ? " 内层 k=0.024" : " 外层 k=0.048"}, ΔT=10°C) 核算，${seg.widthMil}mil 走线安全载流 ${Math.round(maxCapMa)}mA（目标 ${demandMa}mA），单段直流压降 ${dropMv.toFixed(1)}mV（预算 ≤${maxDropMv}mV）。`,
          affectedDesignators: [],
          affectedNets: [rail.netName],
          evidence: [
            {
              sourceType: "vemre_formula",
              documentId: "IPC-2221-Section-6.2",
              quoteOrFormula: `I_max=${Math.round(maxCapMa)}mA vs ${demandMa}mA; IR_drop=${dropMv.toFixed(1)}mV`,
            },
          ],
          suggestedFix: `将电源网络 '${rail.netName}' 主干走线加宽至 ≥${reqWidth}mil（推荐 20~24mil）。`,
        });
        break;
      }
    }
  }
  return out;
}

/**
 * P10: High-Speed Differential Pair Skew, Impedance & Reference Plane Split Audit.
 */
export function evaluateP10SiReturnPath(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  const pairs = contract.pcbPhysical?.differentialPairs ?? [];

  for (const dp of pairs) {
    if (dp.crossesReferencePlaneSplit) {
      out.push({
        id: `P10-SPLIT-${dp.name}`,
        rule: "P10_SI_RETURN_PATH",
        severity: "P0",
        title: `高速差分对 '${dp.name}' 跨越参考地平面分割槽`,
        detail: `差分信号 '${dp.positiveNet}/${dp.negativeNet}' 下方参考平面不连续，导致回流环路剧增、阻抗突变与严重 EMI 辐射。`,
        affectedDesignators: [],
        affectedNets: [dp.positiveNet, dp.negativeNet],
        evidence: [],
        suggestedFix: `调整走线绕开平面分割或恢复 L2 连续完整 GND 参考平面。`,
      });
    }

    const skewMm = Math.abs(dp.positiveLengthMm - dp.negativeLengthMm);
    if (skewMm > dp.maxAllowedSkewMm) {
      out.push({
        id: `P10-SKEW-${dp.name}`,
        rule: "P10_SI_RETURN_PATH",
        severity: "P1",
        title: `差分对 '${dp.name}' 对内等长偏差超标 (${skewMm.toFixed(2)}mm > ${dp.maxAllowedSkewMm}mm)`,
        detail: `${dp.positiveNet}=${dp.positiveLengthMm.toFixed(2)}mm, ${dp.negativeNet}=${dp.negativeLengthMm.toFixed(2)}mm，对内偏斜将产生共模噪声。`,
        affectedDesignators: [],
        affectedNets: [dp.positiveNet, dp.negativeNet],
        evidence: [],
        suggestedFix: `对较短网络 '${dp.positiveLengthMm < dp.negativeLengthMm ? dp.positiveNet : dp.negativeNet}' 执行蛇形等长绕线补偿。`,
      });
    }

    if (dp.estimatedImpedanceOhm !== undefined) {
      const errRatio =
        Math.abs(dp.estimatedImpedanceOhm - dp.targetImpedanceOhm) / dp.targetImpedanceOhm;
      if (errRatio > 0.15) {
        out.push({
          id: `P10-ZDIFF-${dp.name}`,
          rule: "P10_SI_RETURN_PATH",
          severity: "P1",
          title: `差分对 '${dp.name}' 特征阻抗偏离目标 >15% (${dp.estimatedImpedanceOhm.toFixed(1)}Ω vs ${dp.targetImpedanceOhm}Ω)`,
          detail: `当前叠层与线宽线距下的差分阻抗超出 ±15% 公差带。`,
          affectedDesignators: [],
          affectedNets: [dp.positiveNet, dp.negativeNet],
          evidence: [],
          suggestedFix: `依据嘉立创叠层阻抗参数重新调整差分线宽与线距。`,
        });
      }
    }
  }
  return out;
}

/**
 * M11: Self-Contained JLC Manufacturing & Assembly DFM Engine
 * (replaces private-build-only `PCB_Dfm.checkDfm()` on public desktop clients).
 */
export function evaluateM11JlcDfm(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  const dfm = contract.pcbPhysical?.dfm;
  if (!dfm) return out;

  if ((dfm.unroutedRatlineCount ?? 0) > 0) {
    out.push({
      id: "M11-RATLINES",
      rule: "M11_JLC_DFM",
      severity: "P0",
      title: `PCB 存在 ${dfm.unroutedRatlineCount} 条未布通飞线 (Ratlines)`,
      detail: `所有电气网络必须 100% 完成铜皮/走线连接后方可交付打样。`,
      affectedDesignators: [],
      affectedNets: [],
      evidence: [],
      suggestedFix: `运行自动布线或补全未连接网络的铜线连接。`,
    });
  }

  if (dfm.minTrackWidthMil !== undefined && dfm.minTrackWidthMil + WIDTH_EPS_MIL < 5) {
    out.push({
      id: "M11-MINWIDTH",
      rule: "M11_JLC_DFM",
      severity: "P0",
      title: `最小走线宽度 (${dfm.minTrackWidthMil}mil) 低于嘉立创常规双层/四层板工艺安全线 (5mil)`,
      detail: `过细走线在蚀刻中易出现开路良率风险并触发高精度加价。`,
      affectedDesignators: [],
      affectedNets: [],
      evidence: [],
      suggestedFix: `将信号线最小线宽提升至 ≥6mil。`,
    });
  }

  if (dfm.minClearanceMil !== undefined && dfm.minClearanceMil < 5) {
    out.push({
      id: "M11-CLEARANCE",
      rule: "M11_JLC_DFM",
      severity: "P0",
      title: `最小安全间距 (${dfm.minClearanceMil}mil) 低于嘉立创常规制程极限 (5mil)`,
      detail: `间距 <5mil 极易产生铜丝连锡短路。`,
      affectedDesignators: [],
      affectedNets: [],
      evidence: [],
      suggestedFix: `增大走线/焊盘间距至 ≥6mil。`,
    });
  }

  if (dfm.minViaHoleMil !== undefined && dfm.minViaHoleMil < 8) {
    out.push({
      id: "M11-VIAHOLE",
      rule: "M11_JLC_DFM",
      severity: "P0",
      title: `过孔内径 (${dfm.minViaHoleMil}mil) 小于常规机械钻孔下限 (8mil / 0.2mm)`,
      detail: `常规免费/标准工艺最小过孔内径为 0.2mm (≈8mil) / 外径 0.4mm (≈16mil)。`,
      affectedDesignators: [],
      affectedNets: [],
      evidence: [],
      suggestedFix: `将过孔尺寸统一调整为 12mil/24mil (0.3mm/0.6mm)。`,
    });
  }

  if (dfm.minAnnularRingMil !== undefined && dfm.minAnnularRingMil < 4) {
    out.push({
      id: "M11-ANNULAR",
      rule: "M11_JLC_DFM",
      severity: "P1",
      title: `过孔最小孔环 (${dfm.minAnnularRingMil}mil) 小于 4mil 安全裕量`,
      detail: `孔环过窄在钻孔偏位时易出现破盘断路。`,
      affectedDesignators: [],
      affectedNets: [],
      evidence: [],
      suggestedFix: `增大过孔外径以保证 ≥4mil (≥0.1mm) 孔环。`,
    });
  }

  if (dfm.minCopperToBoardEdgeMil !== undefined && dfm.minCopperToBoardEdgeMil < 10) {
    out.push({
      id: "M11-EDGE",
      rule: "M11_JLC_DFM",
      severity: "P1",
      title: `铜皮/走线距板边 (${dfm.minCopperToBoardEdgeMil}mil) 小于 10mil (0.254mm) 锣边安全距离`,
      detail: `CNC 锣边或 V-Cut 分板时可能切伤边缘铜线导致露铜短路。`,
      affectedDesignators: [],
      affectedNets: [],
      evidence: [],
      suggestedFix: `内缩边缘走线与铺铜安全间距至 ≥12mil (0.3mm)。`,
    });
  }

  if (dfm.silkscreenOnPadDesignators && dfm.silkscreenOnPadDesignators.length > 0) {
    out.push({
      id: "M11-SILKONPAD",
      rule: "M11_JLC_DFM",
      severity: "P0",
      title: `检测到丝印覆盖焊盘 (${dfm.silkscreenOnPadDesignators.join(", ")})`,
      detail: `丝印油墨印在焊盘表面会严重阻碍锡膏润湿导致 SMT 虚焊。`,
      affectedDesignators: dfm.silkscreenOnPadDesignators,
      affectedNets: [],
      evidence: [],
      suggestedFix: `移动位号丝印至器件轮廓外侧空白区域。`,
    });
  }

  if (dfm.acuteAngleNets && dfm.acuteAngleNets.length > 0) {
    out.push({
      id: "M11-ACUTE",
      rule: "M11_JLC_DFM",
      severity: "P2",
      title: `网络 [${dfm.acuteAngleNets.join(", ")}] 存在锐角走线酸角隐患`,
      detail: `锐角夹角易残留蚀刻液，建议改为 45° 钝角拐弯。`,
      affectedDesignators: [],
      affectedNets: dfm.acuteAngleNets,
      evidence: [],
      suggestedFix: `将锐角拐角重布为 45° 标准折线。`,
    });
  }

  return out;
}

/**
 * S12: LCSC Supply-Chain Stockout & JLC SMT Basic-Library Whole-Order Cost Optimization.
 */
export function evaluateS12BomSupply(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  const extendedPassives: string[] = [];

  for (const comp of contract.components) {
    if (comp.role === "header") continue;

    if (comp.stockCount !== undefined && comp.stockCount <= 0) {
      out.push({
        id: `S12-OOS-${comp.designator}`,
        rule: "S12_BOM_SUPPLY",
        severity: "P0",
        title: `${comp.designator} (${comp.mpn.observed ?? "未知型号"}) 立创商城库存为 0`,
        detail: `目标器件当前处于断货状态，无法直接下达嘉立创 SMT 贴片订单。`,
        affectedDesignators: [comp.designator],
        affectedNets: [],
        evidence: [],
        suggestedFix: `执行 L1 同封装平替或 L2 跨封装兼容换料 ECO。`,
      });
    }

    const lcsc = comp.lcscPartNumber.observed?.trim() ?? "";
    if (!lcsc) {
      out.push({
        id: `S12-NOLCSC-${comp.designator}`,
        rule: "S12_BOM_SUPPLY",
        severity: "P1",
        title: `${comp.designator} 缺少立创商城编号 (Supplier Part Cxxxxxx)`,
        detail: `缺少 C 编号会导致嘉立创 SMT BOM 自动匹配失败或需人工核料。`,
        affectedDesignators: [comp.designator],
        affectedNets: [],
        evidence: [],
        suggestedFix: `绑定有效立创商城库存编号 (Cxxxxxx)。`,
      });
    }

    if (
      (comp.role === "resistor" || comp.role === "capacitor") &&
      comp.assemblyTier === "extended"
    ) {
      extendedPassives.push(comp.designator);
    }
  }

  if (extendedPassives.length > 0) {
    out.push({
      id: "S12-EXTPASSIVE",
      rule: "S12_BOM_SUPPLY",
      severity: "P2",
      title: `${extendedPassives.length} 颗常规阻容器件使用了 SMT 扩展库料号 (${extendedPassives.join(", ")})`,
      detail: `扩展库常规阻容会产生额外换料上料费（Feeder Fee），可平替为同规格嘉立创基础库料号显著降低整单贴片成本。`,
      affectedDesignators: extendedPassives,
      affectedNets: [],
      evidence: [],
      suggestedFix: `将常规扩展库阻容一键合并替换为立创 SMT 基础库同规格料号。`,
    });
  }

  return out;
}

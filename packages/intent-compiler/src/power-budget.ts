/**
 * @veriboard/intent-compiler/power-budget
 * Shared deterministic electrical/thermal budget calculations for LDO and Buck regulators,
 * rail current propagation, and footprint bounding-box sizing.
 */

import type {
  ComponentContract,
  HardwareContractDocument,
  PowerRailContract,
  RegulatorElectricalSpec,
} from "../../contract-ir/src/index.ts";

export interface RegulatorThermalEvaluation {
  designator: string;
  topology: RegulatorElectricalSpec["topology"];
  vinWorstV: number;
  voutV: number;
  continuousCurrentMa: number;
  pDissW: number;
  ambientTempC: number;
  junctionTempC: number;
  junctionLimitC: number;
  passed: boolean;
  formula: string;
  summary: string;
}

export interface RegulatorVoltageEvaluation {
  designator: string;
  topology: RegulatorElectricalSpec["topology"];
  vinMinWorstV: number;
  vinMaxWorstV: number;
  passed: boolean;
  reasons: string[];
}

export function findRegulatorOutputRailNet(
  reg: ComponentContract,
  contract: HardwareContractDocument
): string | null {
  const railSet = new Set(contract.powerRails.map((r) => r.netName));
  const outPins = reg.pins.filter((p) => p.electricalType === "power_out");
  for (const p of outPins) {
    const net = (p.connectedNet.observed ?? p.connectedNet.required ?? "").trim();
    if (net && railSet.has(net)) {
      return net;
    }
  }
  // For Buck / DC-DC converters, power_out is the SW node connected through an inductor to the output rail
  if (reg.role === "dcdc" || reg.regulatorSpec?.topology === "BUCK") {
    const swNets = new Set(
      outPins
        .map((p) => (p.connectedNet.observed ?? p.connectedNet.required ?? "").trim())
        .filter(Boolean)
    );
    for (const comp of contract.components) {
      if (comp.role !== "inductor") continue;
      const pinNets = comp.pins
        .map((p) => (p.connectedNet.observed ?? p.connectedNet.required ?? "").trim())
        .filter(Boolean);
      const touchesSw = pinNets.some((n) => swNets.has(n));
      if (!touchesSw) continue;
      const railNet = pinNets.find((n) => !swNets.has(n) && railSet.has(n));
      if (railNet) return railNet;
    }
  }
  return null;
}

export function evaluateRegulatorVoltageWindow(
  reg: ComponentContract,
  inRail: PowerRailContract
): RegulatorVoltageEvaluation {
  const spec = reg.regulatorSpec!;
  const vinMaxWorstV = inRail.nominalVoltageV * (1 + inRail.tolerancePct / 100);
  const vinMinWorstV = inRail.nominalVoltageV * (1 - inRail.tolerancePct / 100);
  const reasons: string[] = [];

  if (vinMaxWorstV > spec.vinMaxV + 1e-6) {
    reasons.push(
      `${reg.designator} 最大输入电压 ${vinMaxWorstV.toFixed(2)}V 超过额定上限 ${spec.vinMaxV}V`
    );
  }
  if (vinMinWorstV < spec.vinMinV - 1e-6) {
    reasons.push(
      `${reg.designator} 最低输入电压 ${vinMinWorstV.toFixed(2)}V 低于额定下限 ${spec.vinMinV}V`
    );
  }
  if (spec.topology === "LDO") {
    const dropout = spec.dropoutV ?? 0;
    if (vinMinWorstV - spec.voutV < dropout - 1e-6) {
      reasons.push(
        `${reg.designator} 最低输入 ${vinMinWorstV.toFixed(2)}V 不满足 LDO 压差要求 (${spec.voutV}V + ${dropout}V)`
      );
    }
  }

  return {
    designator: reg.designator,
    topology: spec.topology,
    vinMinWorstV,
    vinMaxWorstV,
    passed: reasons.length === 0,
    reasons,
  };
}

export function evaluateRegulatorThermal(
  reg: ComponentContract,
  inRail: PowerRailContract,
  outRail: PowerRailContract,
  ambientTempC: number
): RegulatorThermalEvaluation | null {
  const spec = reg.regulatorSpec;
  if (!spec || !spec.thetaJaCPerW) {
    return null;
  }
  const vinWorstV = inRail.nominalVoltageV * (1 + inRail.tolerancePct / 100);
  const continuousCurrentMa = outRail.continuousCurrentMa ?? outRail.maxPeakCurrentMa;
  const iContA = continuousCurrentMa / 1000;
  const iqA = (spec.quiescentCurrentUa ?? 0) / 1e6;
  const tLimit = (spec.maxJunctionTempC ?? 125) - 5;

  let pDissW: number;
  let formula: string;
  if (spec.topology === "BUCK") {
    const etaPct = spec.efficiencyMinPct ?? 85;
    const pOutW = spec.voutV * iContA;
    pDissW = pOutW * (100 / etaPct - 1);
    formula = `P_out=${spec.voutV}V*${iContA.toFixed(3)}A=${pOutW.toFixed(3)}W, P_loss=P_out*(100/${etaPct}-1)=${pDissW.toFixed(3)}W`;
  } else {
    pDissW = Math.max(0, vinWorstV - spec.voutV) * iContA + vinWorstV * iqA;
    formula = `P_diss=(${vinWorstV.toFixed(2)}V-${spec.voutV}V)*${iContA.toFixed(3)}A=${pDissW.toFixed(3)}W`;
  }

  const junctionTempC = ambientTempC + pDissW * spec.thetaJaCPerW;
  const passed = junctionTempC <= tLimit + 1e-6;
  const summary = `${reg.designator}(${spec.topology}) 最坏稳态损耗 ${pDissW.toFixed(2)}W @ Vin_max=${vinWorstV.toFixed(1)}V, Ta=${ambientTempC}°C -> Tj=${junctionTempC.toFixed(1)}°C ${passed ? "≤" : ">"} ${tLimit}°C`;

  return {
    designator: reg.designator,
    topology: spec.topology,
    vinWorstV,
    voutV: spec.voutV,
    continuousCurrentMa,
    pDissW,
    ambientTempC,
    junctionTempC,
    junctionLimitC: tLimit,
    passed,
    formula,
    summary,
  };
}

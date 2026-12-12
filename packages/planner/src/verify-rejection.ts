/**
 * @veriboard/planner/verify-rejection
 * Deterministic physical & geometric verifier for LLM `INFEASIBLE` claims (Decision 7).
 * A claim is accepted as `REJECTED` ONLY when numerically proven against admitted catalog
 * datasheets and RequirementLocks; unconfirmed claims are bounced back to the LLM as feedback.
 */

import { FUNCTIONAL_BLOCK_MAP } from "../../block-library/src/index.ts";
import type {
  AdmittedCatalog,
  AdmittedCatalogEntry,
} from "../../device-resolver/src/index.ts";
import { PLACEMENT_DENSITY_FACTOR } from "../../intent-compiler/src/index.ts";
import type {
  InfeasibleClaim,
  RejectionReport,
  RejectionViolation,
  RequirementLock,
} from "./types.ts";

function normToken(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function packageMatchesLock(candidatePkgs: readonly string[], lockPkg: string): boolean {
  const lp = normToken(lockPkg);
  return candidatePkgs.some((cp) => {
    const ncp = normToken(cp);
    if (lp === "SOT23") {
      return ncp.startsWith("SOT23") && !ncp.startsWith("SOT223");
    }
    return ncp === lp || ncp.includes(lp) || lp.includes(ncp);
  });
}

export interface RejectionVerificationResult {
  confirmed: boolean;
  report?: RejectionReport;
  rebuttalReasons: string[];
}

export function verifyInfeasibleClaim(
  claim: InfeasibleClaim,
  locks: RequirementLock,
  admitted: AdmittedCatalog,
  attempts: number
): RejectionVerificationResult {
  const confirmedViolations: RejectionViolation[] = [];
  const excludedCandidates: Array<{ lcsc: string; reason: string }> = [];
  const rebuttalReasons: string[] = [];

  const buckForbidden = locks.forbiddenFeatures.some(
    (f) => f.feature === "buck" || f.feature === "regulator"
  );
  const regulatorForbidden = locks.forbiddenFeatures.some((f) => f.feature === "regulator");

  for (const item of claim.claims) {
    const code = item.code.toUpperCase();

    if (code === "THERMAL_LIMIT" || code === "CURRENT_LIMIT") {
      const vIn = locks.inputVoltage?.nominalV ?? 5.0;
      const vInMax = locks.inputVoltage?.maxV ?? vIn * 1.1;
      const vOut = 3.3;
      const iContMa = locks.continuousCurrentMa?.value ?? locks.peakCurrentMa?.value ?? 0;
      const tAmb = locks.ambientTempC?.value ?? 25;
      const tLimitLocked = locks.maxJunctionTempC?.value;

      if (iContMa <= 0) {
        rebuttalReasons.push(
          `Claim ${code} cannot be verified: no locked output current constraint was found in RequirementLock.`
        );
        continue;
      }

      // Gather all admitted regulator candidates permitted by locks
      const regPool: AdmittedCatalogEntry[] = [];
      for (const blkId of buckForbidden ? (["ldo"] as const) : (["ldo", "buck"] as const)) {
        const def = FUNCTIONAL_BLOCK_MAP.get(blkId)!;
        for (const c of def.candidates) {
          const entry = admitted.get(c.lcsc);
          if (!entry || !entry.candidate.regulatorSpec) continue;
          if (locks.allowedPackages.length > 0) {
            const okPkg = locks.allowedPackages.some((lp) =>
              packageMatchesLock(entry.candidate.packages, lp.pkg)
            );
            if (!okPkg) {
              excludedCandidates.push({
                lcsc: entry.lcsc,
                reason: `package [${entry.candidate.packages.join(",")}] excluded by lock [${locks.allowedPackages.map((p) => p.pkg).join(",")}]`,
              });
              continue;
            }
          }
          regPool.push(entry);
        }
      }

      if (regPool.length === 0) {
        confirmedViolations.push({
          code: "CAPABILITY_UNAVAILABLE",
          reqIds: item.reqIds.length > 0 ? item.reqIds : locks.allowedPackages.map((p) => p.reqId),
          blockIds: ["regulator"],
          formula: `Zero admitted regulator candidates match allowed topology/package locks`,
          actual: 0,
          limit: 1,
          evidence: [],
          suggestions: ["放宽封装限制或允许使用已准入稳压器/DC-DC Buck 拓扑。"],
        });
        continue;
      }

      const survivingThermal: string[] = [];
      const survivingCurrent: string[] = [];
      let bestThetaReq = 0;
      let samplePDissW = 0;

      for (const entry of regPool) {
        const reg = entry.candidate.regulatorSpec!;
        const iContA = iContMa / 1000;
        const tLimit = Math.min(
          (reg.maxJunctionTempC ?? 125) - 5,
          tLimitLocked ?? Number.POSITIVE_INFINITY
        );
        const currentOk = iContMa <= reg.maxOutputCurrentMa + 1e-6;
        if (currentOk) {
          survivingCurrent.push(`${entry.lcsc}(${entry.candidate.mpn}:${reg.maxOutputCurrentMa}mA)`);
        } else {
          excludedCandidates.push({
            lcsc: entry.lcsc,
            reason: `I_req=${iContMa}mA > I_max=${reg.maxOutputCurrentMa}mA`,
          });
        }

        let pDissW: number;
        if (reg.topology === "BUCK") {
          const eta = (reg.efficiencyMinPct ?? 87) / 100;
          pDissW = vOut * iContA * (1 / eta - 1);
        } else {
          pDissW = Math.max(0, vIn - vOut) * iContA;
        }
        samplePDissW = Math.max(samplePDissW, pDissW);
        const reqThetaJa = pDissW > 0 ? (tLimit - tAmb) / pDissW : Number.POSITIVE_INFINITY;
        bestThetaReq = Math.max(bestThetaReq, reqThetaJa);
        const tJ = tAmb + pDissW * (reg.thetaJaCPerW ?? 90);
        const vinOk = vInMax <= reg.vinMaxV + 1e-6;

        if (tJ <= tLimit + 1e-6 && currentOk && vinOk) {
          survivingThermal.push(
            `${entry.lcsc}(${entry.candidate.mpn}: Tj=${tJ.toFixed(1)}°C <= ${tLimit}°C, Imax=${reg.maxOutputCurrentMa}mA)`
          );
        } else {
          const rParts: string[] = [];
          if (tJ > tLimit + 1e-6) {
            rParts.push(`Tj=${tJ.toFixed(1)}°C > ${tLimit}°C (θJA=${reg.thetaJaCPerW}°C/W, P=${pDissW.toFixed(2)}W)`);
          }
          if (!currentOk) rParts.push(`I=${iContMa}mA > ${reg.maxOutputCurrentMa}mA`);
          if (!vinOk) rParts.push(`Vin_max=${vInMax.toFixed(2)}V > ${reg.vinMaxV}V`);
          excludedCandidates.push({ lcsc: entry.lcsc, reason: rParts.join("; ") });
        }
      }

      if (code === "CURRENT_LIMIT") {
        if (survivingCurrent.length === 0) {
          const maxAvail = Math.max(...regPool.map((e) => e.candidate.regulatorSpec!.maxOutputCurrentMa));
          confirmedViolations.push({
            code: "CURRENT_LIMIT",
            reqIds: item.reqIds.length > 0 ? item.reqIds : [locks.continuousCurrentMa?.reqId ?? "LOCK-ICONT"],
            blockIds: ["ldo"],
            formula: `I_req=${iContMa}mA > max(I_out_rated)=${maxAvail}mA across all allowed candidates`,
            actual: `${iContMa}mA`,
            limit: `${maxAvail}mA`,
            unit: "mA",
            evidence: regPool.flatMap((e) => e.candidate.evidence).slice(0, 2),
            suggestions: ["改用更高额定电流的同步 Buck（如 TPS54302 3A）或降低负载电流。"],
          });
        } else {
          rebuttalReasons.push(
            `CURRENT_LIMIT NOT confirmed: allowed candidate(s) satisfy ${iContMa}mA: ${survivingCurrent.join(", ")}`
          );
        }
      } else {
        // THERMAL_LIMIT
        if (survivingThermal.length === 0) {
          const minThetaAvail = Math.min(...regPool.map((e) => e.candidate.regulatorSpec!.thetaJaCPerW ?? 999));
          confirmedViolations.push({
            code: "THERMAL_LIMIT",
            reqIds: item.reqIds.length > 0 ? item.reqIds : [locks.continuousCurrentMa?.reqId ?? "LOCK-THERMAL"],
            blockIds: ["ldo"],
            formula: `P_diss=(${vIn}V-${vOut}V)*${(iContMa / 1000).toFixed(3)}A=${samplePDissW.toFixed(2)}W, req θJA<=${bestThetaReq.toFixed(2)}°C/W vs min available θJA=${minThetaAvail}°C/W @ Ta=${tAmb}°C`,
            actual: `${minThetaAvail}°C/W`,
            limit: `<=${bestThetaReq.toFixed(2)}°C/W`,
            unit: "°C/W",
            evidence: regPool.flatMap((e) => e.candidate.evidence).slice(0, 2),
            suggestions: ["改用高效率同步 DC-DC Buck（如 TPS54302DDCR）或放宽封装/降低负载电流。"],
          });
        } else {
          rebuttalReasons.push(
            `THERMAL_LIMIT NOT confirmed: feasible candidate(s) exist: ${survivingThermal.join(", ")}`
          );
        }
      }
      continue;
    }

    if (code === "PIN_OVERVOLTAGE") {
      if (locks.directConnections.length === 0 || !regulatorForbidden) {
        rebuttalReasons.push(
          "PIN_OVERVOLTAGE NOT confirmed: requires both a locked direct-voltage connection and forbidden regulator."
        );
        continue;
      }

      let verifiedOvervolt = false;
      for (const dc of locks.directConnections) {
        const targetNorm = normToken(dc.targetMpnOrRole);
        const matchEntry = [...admitted.values()].find((e) => {
          const mn = normToken(e.candidate.mpn);
          return mn === targetNorm || mn.includes(targetNorm) || targetNorm.includes(mn);
        });
        if (!matchEntry) continue;
        const pwrSel = matchEntry.candidate.selectors.find(
          (s) => s.electrical === "power_in" && s.voltageDomainV?.maxTolerance !== undefined
        );
        if (pwrSel && dc.voltageV > pwrSel.voltageDomainV!.maxTolerance + 1e-6) {
          verifiedOvervolt = true;
          confirmedViolations.push({
            code: "PIN_OVERVOLTAGE",
            reqIds: [dc.reqId],
            blockIds: [matchEntry.blockIds[0] ?? "component"],
            formula: `V_direct=${dc.voltageV}V > ${matchEntry.candidate.mpn}.${pwrSel.logical}.maxTolerance=${pwrSel.voltageDomainV!.maxTolerance}V (regulator forbidden)`,
            actual: `${dc.voltageV}V`,
            limit: `${pwrSel.voltageDomainV!.maxTolerance}V`,
            unit: "V",
            evidence: pwrSel.evidence,
            suggestions: ["允许增加 3.3V LDO 稳压器，或更换支持 5V 供电的传感器（如 AHT20 2.2–5.5V）。"],
          });
        }
      }
      if (!verifiedOvervolt) {
        rebuttalReasons.push(
          "PIN_OVERVOLTAGE NOT confirmed: no locked direct connection exceeds the admitted part's maxTolerance."
        );
      }
      continue;
    }

    if (code === "BOARD_ENVELOPE_UNSAT") {
      if (!locks.boardSize) {
        rebuttalReasons.push("BOARD_ENVELOPE_UNSAT NOT confirmed: no boardSize lock present.");
        continue;
      }
      const { widthMm, heightMm } = locks.boardSize;
      let confirmedGeom = false;

      // Case 1: Explicit header span + edge clearance check
      if (locks.headerConstraints) {
        const hc = locks.headerConstraints;
        const edge = locks.edgeClearanceMm?.value ?? 0;
        const minSpanMm = (hc.pinCount - 1) * hc.pitchMm + 2 * edge;
        const fits = hc.noRotate
          ? minSpanMm <= widthMm + 1e-6
          : minSpanMm <= Math.max(widthMm, heightMm) + 1e-6;
        if (!fits) {
          confirmedGeom = true;
          confirmedViolations.push({
            code: "BOARD_ENVELOPE_UNSAT",
            reqIds: [locks.boardSize.reqId, hc.reqId],
            blockIds: ["header"],
            formula: `(${hc.pinCount}-1)*${hc.pitchMm}mm + 2*${edge}mm = ${minSpanMm.toFixed(2)}mm > ${widthMm}mm`,
            actual: `${minSpanMm.toFixed(2)}mm`,
            limit: `${widthMm}mm`,
            unit: "mm",
            evidence: [],
            suggestions: [`增大板宽至 ≥${Math.ceil(minSpanMm + 1)}mm，或改用更小间距（1.27mm）排针/允许旋转。`],
          });
        }
      }

      // Case 2: Any locked MPN footprint fullBBox exceeds board envelope or screening area
      if (!confirmedGeom) {
        const reqEntries: AdmittedCatalogEntry[] = [];
        for (const rm of locks.requiredMpns) {
          const hit = [...admitted.values()].find(
            (e) => normToken(e.candidate.mpn) === normToken(rm.mpn)
          );
          if (hit) reqEntries.push(hit);
        }
        // Also check 4-pin header if mentioned
        if (locks.headerConstraints?.pinCount === 4) {
          const hdr = admitted.get("C2691448");
          if (hdr) reqEntries.push(hdr);
        }
        let areaSum = 0;
        for (const e of reqEntries) {
          const { w, h } = e.footprintSizeMm;
          areaSum += w * h;
          const fits = (w <= widthMm && h <= heightMm) || (h <= widthMm && w <= heightMm);
          if (!fits) {
            confirmedGeom = true;
            confirmedViolations.push({
              code: "BOARD_ENVELOPE_UNSAT",
              reqIds: [locks.boardSize.reqId],
              blockIds: [e.blockIds[0] ?? "component"],
              formula: `Footprint ${e.candidate.mpn} (${w.toFixed(2)}x${h.toFixed(2)}mm) exceeds board ${widthMm}x${heightMm}mm`,
              actual: `${w.toFixed(2)}x${h.toFixed(2)}mm`,
              limit: `${widthMm}x${heightMm}mm`,
              unit: "mm",
              evidence: e.candidate.evidence,
              suggestions: ["增大板框尺寸以容纳必需器件封装。"],
            });
            break;
          }
        }
        if (!confirmedGeom && areaSum * PLACEMENT_DENSITY_FACTOR > widthMm * heightMm + 1e-6) {
          confirmedGeom = true;
          confirmedViolations.push({
            code: "BOARD_ENVELOPE_UNSAT",
            reqIds: [locks.boardSize.reqId],
            blockIds: ["board"],
            formula: `Σarea*${PLACEMENT_DENSITY_FACTOR} = ${(areaSum * PLACEMENT_DENSITY_FACTOR).toFixed(1)}mm² > board ${(widthMm * heightMm).toFixed(1)}mm²`,
            actual: `${(areaSum * PLACEMENT_DENSITY_FACTOR).toFixed(1)}mm²`,
            limit: `${(widthMm * heightMm).toFixed(1)}mm²`,
            unit: "mm²",
            evidence: [],
            suggestions: ["增大板框面积以满足最小布局与布线走廊密度。"],
          });
        }
      }

      if (!confirmedGeom) {
        rebuttalReasons.push(
          `BOARD_ENVELOPE_UNSAT NOT confirmed: board ${widthMm}x${heightMm}mm can fit the locked footprints.`
        );
      }
      continue;
    }

    if (code === "CAPABILITY_UNAVAILABLE") {
      // Only confirm if there is genuinely no admitted part matching a locked MPN or package
      if (locks.allowedPackages.length > 0) {
        const anyMatch = [...admitted.values()].some((e) =>
          locks.allowedPackages.some((lp) => packageMatchesLock(e.candidate.packages, lp.pkg))
        );
        if (!anyMatch) {
          confirmedViolations.push({
            code: "CAPABILITY_UNAVAILABLE",
            reqIds: locks.allowedPackages.map((p) => p.reqId),
            blockIds: ["catalog"],
            formula: `No admitted part in catalog matches locked package [${locks.allowedPackages.map((p) => p.pkg).join(",")}]`,
            actual: 0,
            limit: 1,
            evidence: [],
            suggestions: ["选用已准入目录中的支持封装，或先通过器件探测与手册引证准入新料号。"],
          });
          continue;
        }
      }
      rebuttalReasons.push(
        "CAPABILITY_UNAVAILABLE NOT confirmed: admitted catalog contains matching candidates for the locked constraints."
      );
      continue;
    }

    rebuttalReasons.push(`Unsupported or unverified rejection code "${item.code}".`);
  }

  if (confirmedViolations.length > 0) {
    const category: RejectionReport["category"] = confirmedViolations.some(
      (v) => v.code === "THERMAL_LIMIT" || v.code === "PIN_OVERVOLTAGE" || v.code === "CURRENT_LIMIT"
    )
      ? "physical"
      : confirmedViolations.some((v) => v.code === "BOARD_ENVELOPE_UNSAT")
        ? "constraint"
        : "capability";

    return {
      confirmed: true,
      report: {
        status: "REJECTED",
        category,
        attempts,
        violations: confirmedViolations,
        excludedCandidates,
      },
      rebuttalReasons,
    };
  }

  return { confirmed: false, rebuttalReasons };
}

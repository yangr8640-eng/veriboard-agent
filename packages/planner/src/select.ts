/**
 * @veriboard/planner/select
 * Deterministic candidate selection per block using admitted catalog + physical/thermal/package filters.
 */

import {
  FUNCTIONAL_BLOCK_MAP,
  type LcscPartId,
} from "../../block-library/src/index.ts";
import type {
  AdmittedCatalog,
  AdmittedCatalogEntry,
} from "../../device-resolver/src/index.ts";
import type { BoardPlan, PlanBlock, RequirementLock } from "./types.ts";

export interface ExcludedCandidateRecord {
  blockId: string;
  lcsc: string;
  mpn: string;
  reason: string;
}

export type CandidateSelectionResult =
  | {
      ok: true;
      selectedLcscByBlockId: Record<string, LcscPartId>;
      excludedCandidates: ExcludedCandidateRecord[];
    }
  | {
      ok: false;
      reasons: string[];
      excludedCandidates: ExcludedCandidateRecord[];
    };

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

function estimateBlockInputWindow(
  pb: PlanBlock,
  plan: BoardPlan
): { vinMinV: number; vinNomV: number; vinMaxV: number } {
  const vinNet = pb.ports.vin;
  if (vinNet) {
    // Check if fed by an upstream regulator in this plan
    const upstreamReg = plan.blocks.find(
      (b) => (b.kind === "buck" || b.kind === "ldo") && b.ports.vout === vinNet
    );
    if (upstreamReg) {
      const nom = Number(upstreamReg.params.voutV ?? 5.0);
      return { vinMinV: nom * 0.95, vinNomV: nom, vinMaxV: nom * 1.05 };
    }
  }
  return {
    vinMinV: plan.input.minV,
    vinNomV: plan.input.nominalV,
    vinMaxV: plan.input.maxV,
  };
}

export function selectCandidatesForPlan(
  plan: BoardPlan,
  admitted: AdmittedCatalog,
  locks: RequirementLock,
  excludedLcscIds: readonly LcscPartId[] = []
): CandidateSelectionResult {
  const selectedLcscByBlockId: Record<string, LcscPartId> = {};
  const excludedCandidates: ExcludedCandidateRecord[] = [];
  const reasons: string[] = [];

  const tAmb = locks.ambientTempC?.value ?? plan.board.ambientC;
  const lockedTjMax = locks.maxJunctionTempC?.value;

  for (const pb of plan.blocks) {
    // Pure support blocks do not choose a single primary IC
    if (pb.kind === "i2c_pullup" || pb.kind === "decoupling") continue;

    const def = FUNCTIONAL_BLOCK_MAP.get(pb.kind);
    if (!def) {
      reasons.push(`Unknown block kind "${pb.kind}" on "${pb.id}"`);
      continue;
    }

    const admittedPool = def.candidates
      .map((c) => admitted.get(c.lcsc))
      .filter((e): e is AdmittedCatalogEntry => Boolean(e));

    if (admittedPool.length === 0) {
      reasons.push(`Block "${pb.id}" (${pb.kind}) has 0 admitted candidates in catalog`);
      continue;
    }

    const surviving: Array<{ entry: AdmittedCatalogEntry; thermalMarginC: number; prefScore: number }> = [];

    for (const entry of admittedPool) {
      const cand = entry.candidate;
      if (excludedLcscIds.includes(entry.lcsc)) {
        excludedCandidates.push({
          blockId: pb.id,
          lcsc: entry.lcsc,
          mpn: cand.mpn,
          reason: "Excluded by active engineering qualification policy",
        });
        continue;
      }

      // Capability filtering
      if (pb.kind === "i2c_sensor" && pb.params.requiresHumidity === true) {
        if (!cand.capabilities.includes("humidity")) {
          excludedCandidates.push({
            blockId: pb.id,
            lcsc: entry.lcsc,
            mpn: cand.mpn,
            reason: "missing humidity capability",
          });
          continue;
        }
      }
      if (pb.kind === "buck" && Number(pb.params.voutV ?? 3.3) >= 4.5) {
        if (!cand.capabilities.includes("vout_5v")) {
          excludedCandidates.push({
            blockId: pb.id,
            lcsc: entry.lcsc,
            mpn: cand.mpn,
            reason: "does not support 5V output",
          });
          continue;
        }
      }

      // Package lock filtering for regulators
      if ((pb.kind === "ldo" || pb.kind === "buck") && locks.allowedPackages.length > 0) {
        const pkgOk = locks.allowedPackages.some((lp) => packageMatchesLock(cand.packages, lp.pkg));
        if (!pkgOk) {
          excludedCandidates.push({
            blockId: pb.id,
            lcsc: entry.lcsc,
            mpn: cand.mpn,
            reason: `package [${cand.packages.join(",")}] does not satisfy lock [${locks.allowedPackages.map((p) => p.pkg).join(",")}]`,
          });
          continue;
        }
      }

      let thermalMarginC = 100;

      if (pb.kind === "ldo" && cand.regulatorSpec) {
        const reg = cand.regulatorSpec;
        const { vinMinV, vinMaxV } = estimateBlockInputWindow(pb, plan);
        const iContMa = Math.max(
          locks.continuousCurrentMa?.value ?? 0,
          Number(pb.params.continuousCurrentMa ?? 80)
        );
        const iPeakMa = Math.max(
          locks.peakCurrentMa?.value ?? 0,
          Number(pb.params.peakCurrentMa ?? Math.max(iContMa, 120))
        );

        if (vinMaxV > reg.vinMaxV + 1e-6) {
          excludedCandidates.push({
            blockId: pb.id,
            lcsc: entry.lcsc,
            mpn: cand.mpn,
            reason: `Vin_max=${vinMaxV.toFixed(2)}V > rated ${reg.vinMaxV}V`,
          });
          continue;
        }
        const dropout = reg.dropoutV ?? 0;
        if (vinMinV - reg.voutV < dropout - 1e-6) {
          excludedCandidates.push({
            blockId: pb.id,
            lcsc: entry.lcsc,
            mpn: cand.mpn,
            reason: `Vin_min=${vinMinV.toFixed(2)}V - Vout=${reg.voutV}V < dropout ${dropout}V`,
          });
          continue;
        }
        if (iPeakMa * 1.2 > reg.maxOutputCurrentMa + 1e-6) {
          excludedCandidates.push({
            blockId: pb.id,
            lcsc: entry.lcsc,
            mpn: cand.mpn,
            reason: `1.2*I_peak=${(iPeakMa * 1.2).toFixed(0)}mA > I_max=${reg.maxOutputCurrentMa}mA`,
          });
          continue;
        }
        if (reg.thetaJaCPerW) {
          const pDissW = (vinMaxV - reg.voutV) * (iContMa / 1000);
          const tJ = tAmb + pDissW * reg.thetaJaCPerW;
          const tLimit = Math.min(
            (reg.maxJunctionTempC ?? 125) - 5,
            lockedTjMax ?? Number.POSITIVE_INFINITY
          );
          thermalMarginC = tLimit - tJ;
          if (tJ > tLimit + 1e-6) {
            excludedCandidates.push({
              blockId: pb.id,
              lcsc: entry.lcsc,
              mpn: cand.mpn,
              reason: `Tj=${tJ.toFixed(1)}°C > limit ${tLimit}°C (P=${pDissW.toFixed(2)}W, θJA=${reg.thetaJaCPerW}°C/W, Ta=${tAmb}°C)`,
            });
            continue;
          }
        }
      } else if (pb.kind === "buck" && cand.regulatorSpec) {
        const reg = cand.regulatorSpec;
        const { vinMinV, vinMaxV } = estimateBlockInputWindow(pb, plan);
        const voutV = Number(pb.params.voutV ?? reg.voutV);
        const iContMa = Math.max(
          locks.continuousCurrentMa?.value ?? 0,
          Number(pb.params.continuousCurrentMa ?? 200)
        );
        const iPeakMa = Math.max(
          locks.peakCurrentMa?.value ?? 0,
          Number(pb.params.peakCurrentMa ?? Math.max(iContMa, 350))
        );

        if (vinMinV < reg.vinMinV - 1e-6 || vinMaxV > reg.vinMaxV + 1e-6) {
          excludedCandidates.push({
            blockId: pb.id,
            lcsc: entry.lcsc,
            mpn: cand.mpn,
            reason: `Vin=[${vinMinV.toFixed(2)}, ${vinMaxV.toFixed(2)}]V outside [${reg.vinMinV}, ${reg.vinMaxV}]V`,
          });
          continue;
        }
        if (iPeakMa * 1.2 > reg.maxOutputCurrentMa + 1e-6) {
          excludedCandidates.push({
            blockId: pb.id,
            lcsc: entry.lcsc,
            mpn: cand.mpn,
            reason: `1.2*I_peak=${(iPeakMa * 1.2).toFixed(0)}mA > I_max=${reg.maxOutputCurrentMa}mA`,
          });
          continue;
        }
        if (reg.thetaJaCPerW) {
          const eta = (reg.efficiencyMinPct ?? 87) / 100;
          const pOutW = voutV * (iContMa / 1000);
          const pLossW = pOutW * (1 / eta - 1);
          const tJ = tAmb + pLossW * reg.thetaJaCPerW;
          const tLimit = Math.min(
            (reg.maxJunctionTempC ?? 125) - 5,
            lockedTjMax ?? Number.POSITIVE_INFINITY
          );
          thermalMarginC = tLimit - tJ;
          if (tJ > tLimit + 1e-6) {
            excludedCandidates.push({
              blockId: pb.id,
              lcsc: entry.lcsc,
              mpn: cand.mpn,
              reason: `Buck Tj=${tJ.toFixed(1)}°C > limit ${tLimit}°C (Ploss=${pLossW.toFixed(2)}W)`,
            });
            continue;
          }
        }
      }

      // Preference score: preferredMpns order (highest priority)
      const mNorm = normToken(cand.mpn);
      let prefIdx = -1;
      for (let i = 0; i < pb.preferredMpns.length; i++) {
        const pNorm = normToken(pb.preferredMpns[i]!);
        if (mNorm === pNorm || mNorm.includes(pNorm) || pNorm.includes(mNorm)) {
          prefIdx = i;
          break;
        }
      }
      const prefScore = prefIdx >= 0 ? 1000 - prefIdx * 10 : 0;
      surviving.push({ entry, thermalMarginC, prefScore });
    }

    if (surviving.length === 0) {
      const excText = excludedCandidates
        .filter((x) => x.blockId === pb.id)
        .map((x) => `${x.lcsc}(${x.mpn}): ${x.reason}`)
        .join("; ");
      reasons.push(`No admitted candidate survived physical/lock filters for block "${pb.id}" (${pb.kind}): ${excText}`);
      continue;
    }

    // Deterministic sort: preferred MPN > basic assemblyTier > thermal margin > LCSC lex `<`
    surviving.sort((a, b) => {
      if (a.prefScore !== b.prefScore) return b.prefScore - a.prefScore;
      const aBasic = a.entry.candidate.assemblyTier === "basic" ? 1 : 0;
      const bBasic = b.entry.candidate.assemblyTier === "basic" ? 1 : 0;
      if (aBasic !== bBasic) return bBasic - aBasic;
      if (Math.abs(a.thermalMarginC - b.thermalMarginC) > 0.1) {
        return b.thermalMarginC - a.thermalMarginC;
      }
      return a.entry.lcsc < b.entry.lcsc ? -1 : a.entry.lcsc > b.entry.lcsc ? 1 : 0;
    });

    selectedLcscByBlockId[pb.id] = surviving[0]!.entry.lcsc;
  }

  if (reasons.length > 0) {
    return { ok: false, reasons, excludedCandidates };
  }
  return { ok: true, selectedLcscByBlockId, excludedCandidates };
}

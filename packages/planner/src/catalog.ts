/**
 * @veriboard/planner/catalog
 * Wraps `@veriboard/device-resolver`'s admitted catalog with a deterministic SHA-256
 * `catalogDigest` (strict `<` ordering, never localeCompare) and compact prompt summary.
 */

import { createHash } from "node:crypto";
import {
  FUNCTIONAL_BLOCKS,
  type BlockId,
  type LcscPartId,
} from "../../block-library/src/index.ts";
import {
  loadAdmittedCatalog,
  type AdmittedCatalog,
  type AdmittedCatalogEntry,
  type LoadedCatalogBundle,
} from "../../device-resolver/src/index.ts";
import { canonicalJsonStringify } from "../../llm-gateway/src/index.ts";

export const PLANNER_POLICY_DIGEST = "planner-policy-v1";

function cmpLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface PromptCandidateSummary {
  lcsc: LcscPartId;
  mpn: string;
  packages: string[];
  capabilities: string[];
  assemblyTier?: string;
  regulator?: {
    topology: string;
    vinMinV: number;
    vinMaxV: number;
    voutV: number;
    maxOutputCurrentMa: number;
    dropoutV?: number;
    thetaJaCPerW?: number;
    maxJunctionTempC?: number;
    efficiencyMinPct?: number;
  };
  maxCurrentDrawMa?: number;
}

export interface PromptBlockSummary {
  id: BlockId;
  families: string[];
  ports: Array<{ name: string; role: string; required: boolean }>;
  params: Record<string, { type: string; default?: unknown; choices?: unknown[] }>;
  requires: string[];
  conflicts: string[];
  admittedCandidates: PromptCandidateSummary[];
}

export interface PlannerCatalogContext {
  bundle: LoadedCatalogBundle;
  admitted: AdmittedCatalog;
  catalogDigest: string;
  promptSummary: PromptBlockSummary[];
}

export function buildCatalogPromptSummary(admitted: AdmittedCatalog): PromptBlockSummary[] {
  const blocks = [...FUNCTIONAL_BLOCKS].sort((a, b) => cmpLex(a.id, b.id));
  return blocks.map((b) => {
    const admittedCands: PromptCandidateSummary[] = b.candidates
      .map((c) => admitted.get(c.lcsc))
      .filter((e): e is AdmittedCatalogEntry => Boolean(e))
      .sort((a, c) => cmpLex(a.lcsc, c.lcsc))
      .map((e) => ({
        lcsc: e.lcsc,
        mpn: e.candidate.mpn,
        packages: [...e.candidate.packages].sort(cmpLex),
        capabilities: [...e.candidate.capabilities].sort(cmpLex),
        ...(e.candidate.assemblyTier ? { assemblyTier: e.candidate.assemblyTier } : {}),
        ...(e.candidate.maxCurrentDrawMa !== undefined
          ? { maxCurrentDrawMa: e.candidate.maxCurrentDrawMa }
          : {}),
        ...(e.candidate.regulatorSpec
          ? {
              regulator: {
                topology: e.candidate.regulatorSpec.topology,
                vinMinV: e.candidate.regulatorSpec.vinMinV,
                vinMaxV: e.candidate.regulatorSpec.vinMaxV,
                voutV: e.candidate.regulatorSpec.voutV,
                maxOutputCurrentMa: e.candidate.regulatorSpec.maxOutputCurrentMa,
                ...(e.candidate.regulatorSpec.dropoutV !== undefined
                  ? { dropoutV: e.candidate.regulatorSpec.dropoutV }
                  : {}),
                ...(e.candidate.regulatorSpec.thetaJaCPerW !== undefined
                  ? { thetaJaCPerW: e.candidate.regulatorSpec.thetaJaCPerW }
                  : {}),
                ...(e.candidate.regulatorSpec.maxJunctionTempC !== undefined
                  ? { maxJunctionTempC: e.candidate.regulatorSpec.maxJunctionTempC }
                  : {}),
                ...(e.candidate.regulatorSpec.efficiencyMinPct !== undefined
                  ? { efficiencyMinPct: e.candidate.regulatorSpec.efficiencyMinPct }
                  : {}),
              },
            }
          : {}),
      }));

    const paramsOut: Record<string, { type: string; default?: unknown; choices?: unknown[] }> = {};
    for (const k of Object.keys(b.parameters).sort(cmpLex)) {
      const p = b.parameters[k]!;
      paramsOut[k] = {
        type: p.type,
        ...(p.default !== undefined ? { default: p.default } : {}),
        ...(p.choices ? { choices: p.choices } : {}),
      };
    }

    return {
      id: b.id,
      families: [...b.families].sort(cmpLex),
      ports: b.ports.map((p) => ({ name: p.name, role: p.role, required: p.required })),
      params: paramsOut,
      requires: [...b.requires].sort(cmpLex),
      conflicts: [...b.conflicts].sort(cmpLex),
      admittedCandidates: admittedCands,
    };
  });
}

export function computeCatalogDigest(admitted: AdmittedCatalog): string {
  const entries = [...admitted.values()]
    .sort((a, b) => cmpLex(a.lcsc, b.lcsc))
    .map((e) => ({
      lcsc: e.lcsc,
      mpn: e.candidate.mpn,
      specSource: e.candidate.specSource,
      geometryHash: e.snapshot.geometryHash,
      capabilities: [...e.candidate.capabilities].sort(cmpLex),
      regulatorSpec: e.candidate.regulatorSpec ?? null,
      inductorSpec: e.candidate.inductorSpec ?? null,
      resistorSpec: e.candidate.resistorSpec ?? null,
      capacitorSpec: e.candidate.capacitorSpec ?? null,
    }));
  return createHash("sha256").update(canonicalJsonStringify(entries), "utf8").digest("hex");
}

export async function loadPlannerCatalogContext(
  snapshotDir?: string
): Promise<PlannerCatalogContext> {
  const bundle = await loadAdmittedCatalog(snapshotDir);
  const catalogDigest = computeCatalogDigest(bundle.admitted);
  const promptSummary = buildCatalogPromptSummary(bundle.admitted);
  return {
    bundle,
    admitted: bundle.admitted,
    catalogDigest,
    promptSummary,
  };
}

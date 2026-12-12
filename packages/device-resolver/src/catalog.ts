/**
 * @veriboard/device-resolver/catalog
 * Builds an admitted candidate catalog combining `@veriboard/block-library` specs
 * with snapshot-verified JLCEDA library geometry & pin bindings.
 *
 * Admission policy (Decision 10):
 * Only candidates with `specSource ∈ {"existing_contract", "datasheet_cited"}` AND
 * `resolveCandidateState(...) === "verified"` are admitted to the planner & expander.
 */

import {
  listAllUniqueCandidates,
  type BlockCandidate,
  type BlockId,
  type LcscPartId,
} from "../../block-library/src/index.ts";
import type { FootprintGeometry, SymbolGeometry } from "./geometry.ts";
import {
  getDefaultSnapshotDir,
  loadSnapshot,
  resolveCandidateState,
  type CandidateVerificationResult,
  type DeviceSnapshot,
} from "./snapshot.ts";

export interface AdmittedCatalogEntry {
  lcsc: LcscPartId;
  blockIds: BlockId[];
  candidate: BlockCandidate;
  verification: CandidateVerificationResult;
  snapshot: DeviceSnapshot;
  symbolGeometry: SymbolGeometry;
  footprintGeometry: FootprintGeometry;
  footprintSizeMm: { w: number; h: number };
}

export type AdmittedCatalog = ReadonlyMap<LcscPartId, AdmittedCatalogEntry>;

export interface LoadedCatalogBundle {
  admitted: AdmittedCatalog;
  verifiedNotAdmitted: Array<{ lcsc: LcscPartId; mpn: string; specSource: string }>;
  quarantined: Array<{ lcsc: LcscPartId; mpn: string; reasons: string[] }>;
}

export function extractFootprintSizeMm(fp: FootprintGeometry): { w: number; h: number } {
  const box = fp.courtyardBBox ?? fp.fullBBox ?? fp.bodyBBox;
  if (!box) {
    return { w: 2.0, h: 2.0 };
  }
  const wMil = Math.abs(box.maxX - box.minX);
  const hMil = Math.abs(box.maxY - box.minY);
  return {
    w: Number(Math.max(0.4, wMil * 0.0254).toFixed(3)),
    h: Number(Math.max(0.4, hMil * 0.0254).toFixed(3)),
  };
}

export async function loadAdmittedCatalog(
  snapshotDir: string = getDefaultSnapshotDir()
): Promise<LoadedCatalogBundle> {
  const all = listAllUniqueCandidates();
  const admitted = new Map<LcscPartId, AdmittedCatalogEntry>();
  const verifiedNotAdmitted: Array<{ lcsc: LcscPartId; mpn: string; specSource: string }> = [];
  const quarantined: Array<{ lcsc: LcscPartId; mpn: string; reasons: string[] }> = [];

  for (const { blockIds, candidate } of all) {
    const snap = await loadSnapshot(candidate.lcsc, snapshotDir);
    const verification = resolveCandidateState(candidate, snap);
    if (verification.state !== "verified" || !snap) {
      quarantined.push({
        lcsc: candidate.lcsc,
        mpn: candidate.mpn,
        reasons: verification.reasons,
      });
      continue;
    }

    if (
      candidate.specSource !== "existing_contract" &&
      candidate.specSource !== "datasheet_cited"
    ) {
      verifiedNotAdmitted.push({
        lcsc: candidate.lcsc,
        mpn: candidate.mpn,
        specSource: candidate.specSource,
      });
      continue;
    }

    const primary = snap.matches[0]!;
    admitted.set(candidate.lcsc, {
      lcsc: candidate.lcsc,
      blockIds: [...blockIds],
      candidate: { ...candidate, state: "verified" },
      verification,
      snapshot: snap,
      symbolGeometry: primary.symbolGeometry!,
      footprintGeometry: primary.footprintGeometry!,
      footprintSizeMm: extractFootprintSizeMm(primary.footprintGeometry!),
    });
  }

  return { admitted, verifiedNotAdmitted, quarantined };
}

/**
 * @veriboard/device-resolver/snapshot
 * Snapshot loader and strict candidate promotion gate (`seed -> verified | quarantined`).
 */

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BlockCandidate, BoundPin, CandidateState } from "../../block-library/src/index.ts";
import type {
  FootprintGeometry,
  SchCalibrationData,
  SymbolGeometry,
} from "./geometry.ts";
import { bindPins, type BindingError } from "./pin-binding.ts";

export interface ProbedDeviceMatch {
  uuid: string;
  libraryUuid: string;
  name: string;
  description: string;
  classification: unknown;
  supplierId: string;
  manufacturer: string;
  manufacturerId: string;
  subPartNames: string[];
  symbol: { uuid: string; libraryUuid: string; name: string } | null;
  footprint: { uuid: string; libraryUuid: string; name: string } | null;
  symbolGeometry: SymbolGeometry | null;
  symbolGeometries?: SymbolGeometry[];
  footprintGeometry: FootprintGeometry | null;
}

export interface DeviceSnapshot {
  schemaVersion: 1;
  requestedLcsc: string;
  resolvedLcsc: string;
  group?: "S" | "P";
  expectedMpn?: string | null;
  status: string;
  correctedLcsc: string | null;
  lookupForm: string;
  rawShape: Record<string, unknown> | null;
  matchCount: number;
  matches: ProbedDeviceMatch[];
  reverseSearchCandidates?: Array<Record<string, unknown>>;
  geometryHash: string;
  schCalibration?: SchCalibrationData;
  errors: string[];
}

export interface CandidateVerificationResult {
  lcsc: string;
  mpn: string;
  state: CandidateState;
  reasons: string[];
  deviceUuid?: string;
  libraryUuid?: string;
  symbolUuid?: string;
  footprintUuid?: string;
  footprintName?: string;
  geometryHash?: string;
  boundPins: BoundPin[];
  bindingErrors: BindingError[];
}

export function getDefaultSnapshotDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "../../..", "fixtures", "device-snapshots", "v1");
}

export async function loadSnapshot(
  lcsc: string,
  dir: string = getDefaultSnapshotDir()
): Promise<DeviceSnapshot | null> {
  const normalized = lcsc.trim().toUpperCase();
  const filePath = resolve(dir, `${normalized}.json`);
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as DeviceSnapshot;
  } catch (err) {
    if (err instanceof Error && "code" in err && (err as { code?: string }).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export function loadSnapshotSync(
  lcsc: string,
  dir: string = getDefaultSnapshotDir()
): DeviceSnapshot | null {
  const normalized = lcsc.trim().toUpperCase();
  if (!normalized) return null;
  const filePath = resolve(dir, `${normalized}.json`);
  try {
    const raw = readFileSync(filePath, "utf8");
    return JSON.parse(raw) as DeviceSnapshot;
  } catch (err) {
    if (err instanceof Error && "code" in err && (err as { code?: string }).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

function normMpn(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function stripMpnSuffix(s: string): string {
  return normMpn(s).replace(/(TR|T5E|R2|REEL|ND|CT|LF|G4|NOPB|G)$/i, "");
}

export function mpnMatches(actual: string, expected: string): boolean {
  const a = normMpn(actual);
  const e = normMpn(expected);
  if (!a || !e) return false;
  if (a === e || a.includes(e) || e.includes(a)) return true;
  const as = stripMpnSuffix(actual);
  const es = stripMpnSuffix(expected);
  return as.length >= 4 && es.length >= 4 && (as === es || as.includes(es) || es.includes(as));
}

/**
 * Promotes a `BlockCandidate` from `"seed"` to `"verified"` ONLY when all 5 gates pass:
 * 1. Snapshot exists and `matchCount === 1`
 * 2. `primary.supplierId` equals `candidate.lcsc`
 * 3. `primary.manufacturerId` (or `name`) matches `candidate.mpn`
 * 4. Both `symbolGeometry` and `footprintGeometry` are present
 * 5. `bindPins(...)` succeeds with zero binding errors
 * Otherwise returns `"quarantined"` with explicit reasons.
 */
export function resolveCandidateState(
  candidate: BlockCandidate,
  snapshot: DeviceSnapshot | null
): CandidateVerificationResult {
  const reasons: string[] = [];

  if (!snapshot) {
    return {
      lcsc: candidate.lcsc,
      mpn: candidate.mpn,
      state: "quarantined",
      reasons: [`Snapshot missing for ${candidate.lcsc}`],
      boundPins: [],
      bindingErrors: [],
    };
  }

  if (snapshot.matchCount !== 1 || snapshot.matches.length !== 1) {
    reasons.push(`Expected matchCount === 1, got ${snapshot.matchCount}`);
  }

  const primary = snapshot.matches[0];
  if (!primary) {
    return {
      lcsc: candidate.lcsc,
      mpn: candidate.mpn,
      state: "quarantined",
      reasons,
      boundPins: [],
      bindingErrors: [],
    };
  }

  if (primary.supplierId.trim().toUpperCase() !== candidate.lcsc.trim().toUpperCase()) {
    reasons.push(
      `supplierId mismatch: expected "${candidate.lcsc}", got "${primary.supplierId}"`
    );
  }

  const actualMpn = primary.manufacturerId || primary.name;
  if (!mpnMatches(actualMpn, candidate.mpn)) {
    reasons.push(`MPN mismatch: expected "${candidate.mpn}", got "${actualMpn}"`);
  }

  if (!primary.symbolGeometry) {
    reasons.push("Missing symbolGeometry");
  }
  if (!primary.footprintGeometry) {
    reasons.push("Missing footprintGeometry");
  }

  let boundPins: BoundPin[] = [];
  let bindingErrors: BindingError[] = [];

  if (primary.symbolGeometry && primary.footprintGeometry) {
    const binding = bindPins(
      candidate.selectors,
      primary.symbolGeometry.pins,
      primary.footprintGeometry.pads
    );
    boundPins = binding.pins;
    bindingErrors = binding.errors;
    if (!binding.ok) {
      for (const err of binding.errors) {
        reasons.push(`pin_binding[${err.kind}]: ${err.detail}`);
      }
    }
  }

  const verified = reasons.length === 0;
  return {
    lcsc: candidate.lcsc,
    mpn: candidate.mpn,
    state: verified ? "verified" : "quarantined",
    reasons,
    deviceUuid: primary.uuid,
    libraryUuid: primary.libraryUuid,
    symbolUuid: primary.symbol?.uuid,
    footprintUuid: primary.footprint?.uuid,
    footprintName: primary.footprint?.name,
    geometryHash: snapshot.geometryHash,
    boundPins,
    bindingErrors,
  };
}

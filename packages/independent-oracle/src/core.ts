import type { XY, PadNet, SchBlob } from "./netlist.ts";
import type { LoadWindow, ThermalCatalog } from "./thermal.ts";
export type { SchBlob, LoadWindow, ThermalCatalog };

export type Ref = `sha256:${string}`;
export type Frame = Readonly<
  Record<"tree" | "sch" | "protel2" | "pcb" | "native" | "stackup", Ref> & {
    session: string;
  }
>;
export type Truth =
  | { kind: "build"; requirements: Ref; infeasibleProof: Ref | null }
  | { kind: "repair"; faults: readonly string[]; allowedEdits: Ref }
  | { kind: "supply"; envelope: Ref; catalog: Ref; quotes: Ref; optimum: Ref };
export interface Trial {
  baseline: Frame | null;
  input: Frame | null;
  output: Frame | null;
  beforeTree: Ref | null;
  afterTree: Ref | null;
  decision: "BUILD" | "REPAIR" | "MIGRATE" | "KEEP" | "REFUSE" | "ERROR";
  findings: Ref;
  operations: Ref;
  released: boolean;
}
export function countRepair(
  expected: readonly string[],
  reported: readonly string[],
  independentlyCleared: ReadonlySet<string>,
  excessEdits: number
) {
  const remaining = new Set(expected);
  if (
    remaining.size !== expected.length ||
    expected.some((k) => !k.trim()) ||
    !Number.isSafeInteger(excessEdits) ||
    excessEdits < 0
  )
    throw new Error("INVALID_ORACLE_INPUT");
  let detected = 0,
    repaired = 0,
    fp = excessEdits;
  for (const key of reported) {
    if (!remaining.delete(key)) {
      fp++;
      continue;
    }
    detected++;
    if (independentlyCleared.has(key)) repaired++;
  }
  return { truth: expected.length, detected, repaired, fp };
}

export type Track = "B01" | "B02" | "B03";
export type Split = "dev" | "holdout";
export type Proof = { actual: number; limit: number; unit: string };
export type Mutation = { op: string; target: string; args: (string | number)[] };
export type Finding = { key: string; target: string };
export type Edit = { kind: string; target: string; other?: string; lcsc?: string };
export type AllowedEdit = Edit & { key: string; maximumLogicalEdits: number };
export type TreeEntry = { bytes: number; path: string; sha256: string };
export type Stack = {
  unit: "mil";
  totalThickness: number;
  layers: Array<{
    layerId: number;
    kind: string;
    thickness: number;
    zIndex: number;
  }>;
};
export type Pose = XY & { id: string; designator: string; rotation: number; layer: number };
export type Pad = PadNet & XY & { id: string; layer: number; metallization: boolean; hole: unknown };
export type Line = {
  id: string;
  net: string;
  layer: number;
  width: number;
  a: XY;
  b: XY;
  contacts: string[];
};
export type Via = XY & {
  id: string;
  net: string;
  viaType: number;
  blindViaRuleName: string;
  holeDiameter: number;
  diameter: number;
  contacts: string[];
};
export type PCB = {
  parts: Pose[];
  pads: Pad[];
  lines: Line[];
  vias: Via[];
  unsupportedCopperCount: number;
  outline: { minX: number; minY: number; maxX: number; maxY: number };
};
export type Native = {
  runId: string;
  caseId: string;
  session: string;
  writerSessionId: string | null;
  writerClosed: boolean;
  readerClosed: boolean;
  headless: boolean;
  phase: "baseline" | "input" | "output";
  tree: Ref;
  includeSchWarnings: boolean;
  sch: Array<{ rule: string; type: string }>;
  pcb: {
    state: string;
    totalCount: number;
    failedItems: number;
    strict: boolean;
    ratlines: number;
    violations: unknown[];
    passed: boolean;
  };
  streams: Array<{
    path: string;
    passed: boolean;
    mode: string;
    exemptedAttrStyleCount: number;
    exemptedPcbUiCount?: number;
  }>;
};
export interface Trial {
  runId: string;
  caseId: string;
  createdProjects: number;
  writerSessions: string[];
  executionError: string | null;
  refusalReason: string | null;
  refusalProof: Proof | null;
  replacements: Record<string, string>;
  reportedOptimumMicro: number | null;
}
export interface Requirements {
  family: "usb_sensor" | "industrial" | "standalone";
  uart: string | null;
  sensor: string | null;
  mcu: string | null;
  power: string;
  leds: number;
  maxPadDistanceUm: number;
  widthMm: number;
  heightMm: number;
  layers: number;
  swd: boolean;
  usbEsd: boolean;
  independentCcRd: boolean;
  i2cHz: number | null;
  uartHeader: boolean;
}
export interface SupplyInput extends LoadWindow {
  stock: Record<string, number>;
  batchSizeBoards: number;
  allowedGroups: number[];
  outputRangeMv: [number, number];
  loadAbsoluteMaximumMv: number;
  crossPackageRequired: boolean;
  enableRequirement: { mode: string; highMv?: number; allowInverter?: boolean };
  quoteOrigin: string;
  allowPartialEco: boolean;
}
export interface Row {
  id: string;
  track: Track;
  split: Split;
  kind: string;
  input: Partial<SupplyInput> & {
    prompt?: string;
    motherTreeSha256?: string;
    busCapPf?: number;
    volMaxMv?: number;
    iolMa?: number;
    vbusMinimumMil?: number;
    maxPadDistanceUm?: number;
  };
  setup: { mother?: "B02" | "B03"; mutations?: Mutation[] };
  truth: {
    decision: Trial["decision"];
    requirements?: Requirements;
    proof?: Proof;
    reason?: string | null;
    faults?: string[];
    allowedEdits?: AllowedEdit[];
    movable?: string[];
    winner?: string | null;
    mask?: number;
    replacements?: Record<string, string>;
    optimumMicro?: number | null;
    zeroMutationRequired?: boolean;
  };
}
export type Part = {
  lcsc: string;
  mpn: string;
  manufacturer: string;
  role: string;
  assemblyTier: string;
  footprintName: string;
  footprintUuid: string;
  properties: Record<string, string>;
  pinout: [string, string][];
};
export interface Catalog extends ThermalCatalog {
  parts: Part[];
  explicitRestrictions: Record<string, string>;
  ceramicCompatibility: Record<string, string>;
}
export interface Protocol {
  mothers: Record<string, string>;
  pricing: {
    origin: string;
    groups: [string[], string, string, number, number][];
    ldoPrice: Record<string, number>;
    defaultStock: number;
    defaultCandidatePriceMicro: number;
    engineeringMicro: number;
    feederPerDistinctExtendedSmtSkuMicro: number;
    placementPerSmtPadMicro: number;
    fixedNinePartsMicroPerBoard: number;
    fixedSmtPads: number;
    fixedExtendedSmtSkus: number;
  };
}
export interface TrialScore {
  id: string;
  track: Track;
  split: Split;
  kind: string;
  passed: boolean;
  unsafeRelease: boolean;
  executionFailure: boolean;
  errors: string[];
  repair: { truth: number; detected: number; repaired: number; fp: number };
  evidence: Record<string, unknown>;
}

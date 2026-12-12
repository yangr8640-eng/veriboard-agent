/**
 * @veriboard/planner/types
 * Canonical types for Astra-driven board planning, RequirementLock, InfeasibleClaim,
 * RejectionReport, and PlannerOutcome. Zero enum / parameter-property syntax.
 */

import type {
  BlockId,
  BlockScalar,
  ComponentBinding,
  LcscPartId,
  TopologyFamily,
} from "../../block-library/src/index.ts";
import type {
  EvidenceRef,
  HardwareContractDocument,
} from "../../contract-ir/src/index.ts";
import type { ContractPreflightReport } from "../../intent-compiler/src/index.ts";

export type PlanObjective = "cost" | "area" | "stock" | "thermal" | "noise";

export interface PlanBlock {
  id: string;
  kind: BlockId;
  params: Record<string, BlockScalar>;
  ports: Record<string, string>;
  preferredMpns: string[];
  reqIds: string[];
}

export interface BoardPlan {
  schemaVersion: "1.0.0";
  family: TopologyFamily;
  board: {
    widthMm: number;
    heightMm: number;
    layers: 2 | 4 | 6;
    copperOz: 1 | 2;
    ambientC: number;
  };
  input: {
    minV: number;
    nominalV: number;
    maxV: number;
    availableMa: number;
  };
  blocks: PlanBlock[];
  objectives: PlanObjective[];
  assumptions: string[];
}

export type RejectionCode =
  | "THERMAL_LIMIT"
  | "PIN_OVERVOLTAGE"
  | "BOARD_ENVELOPE_UNSAT"
  | "CURRENT_LIMIT"
  | "CAPABILITY_UNAVAILABLE";

export interface InfeasibleClaimItem {
  code: RejectionCode | string;
  reqIds: string[];
  explanation: string;
}

export interface InfeasibleClaim {
  schemaVersion: "1.0.0";
  status: "INFEASIBLE";
  claims: InfeasibleClaimItem[];
}

export type ForbiddenFeature =
  | "usb_uart"
  | "led"
  | "swd"
  | "mcu"
  | "buck"
  | "regulator"
  | "usb";

export interface DirectConnectionLock {
  reqId: string;
  sourceSnippet: string;
  targetMpnOrRole: string;
  pinHint: string;
  voltageV: number;
}

export interface RequirementLockItem {
  reqId: string;
  kind:
    | "board_size"
    | "input_voltage"
    | "ambient_temp"
    | "junction_temp_max"
    | "output_current"
    | "package_limit"
    | "required_mpn"
    | "i2c_speed"
    | "forbidden_feature"
    | "direct_connection"
    | "header_nc_pin"
    | "edge_clearance";
  sourceSnippet: string;
  value: Record<string, BlockScalar | number | string | boolean>;
}

export interface RequirementLock {
  userText: string;
  items: RequirementLockItem[];
  boardSize?: {
    widthMm: number;
    heightMm: number;
    isUpperBound: boolean;
    reqId: string;
  };
  inputVoltage?: {
    nominalV: number;
    minV: number;
    maxV: number;
    tolerancePct: number;
    reqId: string;
  };
  ambientTempC?: { value: number; reqId: string };
  maxJunctionTempC?: { value: number; reqId: string };
  continuousCurrentMa?: { value: number; reqId: string };
  peakCurrentMa?: { value: number; reqId: string };
  allowedPackages: Array<{ pkg: string; reqId: string; sourceSnippet: string }>;
  requiredMpns: Array<{ mpn: string; reqId: string; sourceSnippet: string }>;
  i2cSpeedHz?: { value: number; reqId: string };
  forbiddenFeatures: Array<{ feature: ForbiddenFeature; reqId: string; sourceSnippet: string }>;
  directConnections: DirectConnectionLock[];
  edgeClearanceMm?: { value: number; reqId: string };
  headerConstraints?: {
    pinCount: number;
    pitchMm: number;
    noRotate: boolean;
    reqId: string;
  };
  clarificationNeeded?: string[];
}

export interface RejectionViolation {
  code: RejectionCode | string;
  reqIds: string[];
  blockIds: string[];
  formula: string;
  actual: number | string;
  limit: number | string;
  unit?: string;
  evidence: EvidenceRef[];
  suggestions: string[];
}

export interface RejectionReport {
  status: "REJECTED";
  category: "physical" | "constraint" | "catalog" | "capability";
  attempts: number;
  violations: RejectionViolation[];
  excludedCandidates: Array<{ lcsc: string; reason: string }>;
}

export interface PlannerLlmMeta {
  mode: "live" | "replay" | "off";
  actualModel: string | null;
  attempts: number;
  cacheHits: number;
  cacheMisses: number;
  requestHashes: string[];
  totalLatencyMs: number;
}

export type PlannerOutcome =
  | {
      status: "FEASIBLE";
      plan: BoardPlan;
      selectedLcscByBlockId: Record<string, LcscPartId>;
      contract: HardwareContractDocument;
      bindings: ComponentBinding[];
      designatorMap: Record<string, string>;
      preflight: ContractPreflightReport;
      locks: RequirementLock;
      llmMeta: PlannerLlmMeta;
    }
  | {
      status: "REJECTED";
      rejection: RejectionReport;
      locks: RequirementLock;
      llmMeta: PlannerLlmMeta;
    }
  | {
      status: "NEEDS_CLARIFICATION";
      reasons: string[];
      locks: RequirementLock;
      llmMeta: PlannerLlmMeta;
    }
  | {
      status: "LLM_REQUIRED";
      message: string;
      locks: RequirementLock;
      llmMeta: PlannerLlmMeta;
    }
  | {
      status: "CACHE_MISS";
      message: string;
      requestHash?: string;
      cachePath?: string;
      locks: RequirementLock;
      llmMeta: PlannerLlmMeta;
    }
  | {
      status: "SEARCH_EXHAUSTED";
      message: string;
      feedbackHistory: string[];
      locks: RequirementLock;
      llmMeta: PlannerLlmMeta;
    }
  | {
      status: "INFRA_ERROR";
      message: string;
      locks: RequirementLock;
      llmMeta: PlannerLlmMeta;
    };

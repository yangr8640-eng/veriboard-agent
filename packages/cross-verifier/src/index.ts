/**
 * @veriboard/cross-verifier
 * Blind Dual-Model Cross-Verification & Evidence Arbitration Engine (Gemini x GPT).
 */

import type { HardwareContractDocument, EcoOperation } from "../../contract-ir/src/index.ts";

export interface ModelProposal {
  provider: string;
  modelId: string;
  contract: HardwareContractDocument;
  proposedEco: EcoOperation[];
}

export interface CrossVerificationVerdict {
  consensusReached: boolean;
  disagreements: Array<{
    fieldPath: string;
    modelAValue: unknown;
    modelBValue: unknown;
    resolution: "arbitrated_by_vemre" | "requires_human_review";
  }>;
}

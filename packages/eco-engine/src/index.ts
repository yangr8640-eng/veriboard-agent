/**
 * @veriboard/eco-engine
 * Minimal Engineering Change Order (ECO) planner, transactional executor, and snapshot rollback coordinator.
 */

import type { EcoOperation } from "../../contract-ir/src/index.ts";

export interface EcoExecutionReceipt {
  appliedOps: EcoOperation[];
  rolledBack: boolean;
  preSnapshotPath: string;
  drcErrorsAfter: number;
  semanticViolationsAfter: number;
}

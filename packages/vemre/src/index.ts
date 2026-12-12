/**
 * @veriboard/vemre
 * VeriBoard Electrical & Manufacturing Rule Engine (E01-E08, P09-P10, M11, S12).
 */

import type { HardwareContractDocument, RuleViolation } from "../../contract-ir/src/index.ts";

export interface VemreRuleEvaluator {
  readonly id: string;
  evaluate(contract: HardwareContractDocument): RuleViolation[];
}

export class VemreEngine {
  private readonly evaluators: VemreRuleEvaluator[] = [];

  public register(evaluator: VemreRuleEvaluator): void {
    this.evaluators.push(evaluator);
  }

  public evaluateAll(contract: HardwareContractDocument): RuleViolation[] {
    return this.evaluators.flatMap((ev) => ev.evaluate(contract));
  }
}

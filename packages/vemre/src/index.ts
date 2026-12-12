/**
 * @veriboard/vemre
 * VeriBoard Electrical & Manufacturing Rule Engine (E01-E09, P09-P10, M11, S12).
 */

import type { HardwareContractDocument, RuleViolation } from "../../contract-ir/src/index.ts";
import {
  evaluateE01UsbCCc,
  evaluateE02UartIo,
  evaluateE03I2cPullup,
  evaluateE04PowerTree,
  evaluateE05LdoStability,
  evaluateE06Decoupling3d,
  evaluateE07McuMinSys,
  evaluateE08PinPadMap,
  evaluateE09UsbEsd,
} from "./rules/electrical.ts";
import {
  evaluateP09CurrentCapacity,
  evaluateP10SiReturnPath,
  evaluateM11JlcDfm,
  evaluateS12BomSupply,
} from "./rules/physical-dfm-supply.ts";

export interface VemreRuleEvaluator {
  readonly id: string;
  evaluate(contract: HardwareContractDocument): RuleViolation[];
}

export class VemreEngine {
  private readonly evaluators: VemreRuleEvaluator[];

  public constructor() {
    this.evaluators = [];
  }

  public register(evaluator: VemreRuleEvaluator): void {
    this.evaluators.push(evaluator);
  }

  public evaluateAll(contract: HardwareContractDocument): RuleViolation[] {
    return this.evaluators.flatMap((ev) => ev.evaluate(contract));
  }
}

export function createDefaultVemreEngine(): VemreEngine {
  const engine = new VemreEngine();
  const rules: Array<[string, (c: HardwareContractDocument) => RuleViolation[]]> = [
    ["E01_USBC_CC", evaluateE01UsbCCc],
    ["E02_UART_IO", evaluateE02UartIo],
    ["E03_I2C_PULLUP", evaluateE03I2cPullup],
    ["E04_POWER_TREE", evaluateE04PowerTree],
    ["E05_LDO_STABILITY", evaluateE05LdoStability],
    ["E06_DECOUPLING_3D", evaluateE06Decoupling3d],
    ["E07_MCU_MINSYS", evaluateE07McuMinSys],
    ["E08_PIN_PAD_MAP", evaluateE08PinPadMap],
    ["E09_USB_ESD", evaluateE09UsbEsd],
    ["P09_CURRENT_CAPACITY", evaluateP09CurrentCapacity],
    ["P10_SI_RETURN_PATH", evaluateP10SiReturnPath],
    ["M11_JLC_DFM", evaluateM11JlcDfm],
    ["S12_BOM_SUPPLY", evaluateS12BomSupply],
  ];
  for (const [id, fn] of rules) {
    engine.register({ id, evaluate: fn });
  }
  return engine;
}

export * from "./rules/electrical.ts";
export * from "./rules/physical-dfm-supply.ts";
export * from "./eco-synthesizer.ts";

/**
 * @veriboard/planner/prompt
 * Deterministic canonical prompt builder for Astra (`gpt-6.3-astra`) board planning.
 * Contains zero local filesystem paths or private identifiers.
 */

import { canonicalJsonStringify } from "../../llm-gateway/src/index.ts";
import { PLANNER_POLICY_DIGEST, type PlannerCatalogContext } from "./catalog.ts";
import type { RequirementLock } from "./types.ts";

export const PLANNER_PROMPT_VERSION = "planner-v2";

const FIXED_INSTRUCTIONS = `Do NOT run any shell commands or call any tools.
你是 VeriBoard 硬件架构规划器。请严格基于下方 canonical JSON 中的用户需求、硬性约束锁（locks）和已准入功能块目录（catalog），只输出一个合法 JSON 对象（不要输出任何解释文字），且只能是以下两种形态之一：

形态 A — 可行设计（BoardPlan，禁止出现未列出的额外字段）：
{
  "schemaVersion": "1.0.0",
  "family": "usb_sensor" | "industrial" | "standalone",
  "board": { "widthMm": number, "heightMm": number, "layers": 2|4|6, "copperOz": 1|2, "ambientC": number },
  "input": { "minV": number, "nominalV": number, "maxV": number, "availableMa": number },
  "blocks": [
    {
      "id": "字母开头的唯一标识符",
      "kind": "目录中 13 个合法块 ID 之一",
      "params": { ...仅标量值... },
      "ports": { "块端口名": "网络名" },
      "preferredMpns": ["仅从目录 admittedCandidates 选取的 MPN"],
      "reqIds": ["对应需求/锁 ID，非空"]
    }
  ],
  "objectives": ["cost" | "area" | "stock" | "thermal" | "noise"],
  "assumptions": ["简短假设说明"]
}

形态 B — 不可行声明（InfeasibleClaim，仅当物理/热/电压/电流/几何/能力约束在目录内确实无解时使用，禁止放宽或无视 locks）：
{
  "schemaVersion": "1.0.0",
  "status": "INFEASIBLE",
  "claims": [
    {
      "code": "THERMAL_LIMIT" | "PIN_OVERVOLTAGE" | "BOARD_ENVELOPE_UNSAT" | "CURRENT_LIMIT" | "CAPABILITY_UNAVAILABLE",
      "reqIds": ["冲突锁 ID"],
      "explanation": "包含具体数值计算的简短物理理由"
    }
  ]
}

关键规则：
1. 严禁编造 catalog 之外的料号或块类型；严禁违反 locks 中的尺寸、禁用功能、封装、输入电压和直连约束。
2. 拓扑族约定：
   - "usb_sensor"：USB-C 5V -> LDO 3.3V -> MCU -> I2C 传感器 + i2c_pullup（若启用 USB 串口则必须同时包含 usb_esd 与 usb_uart；若需要 SWD 则包含 swd；若需要 LED 则包含 led）。
   - "industrial"：12V dc_input -> buck（直出 3.3V，或先 buck 出 5.0V 再经 ldo 出 3.3V）-> MCU -> I2C 传感器 + i2c_pullup（按需加 swd/led）。
   - "standalone"：无 MCU（禁止 mcu_min）；USB-C 5V -> usb_esd -> ldo 3.3V -> usb_uart -> uart_header（pinout 用 "GND,TXD,RXD,VREF" 或 "GND,TXD,RXD,NC"；按需加电源指示 led，drive 接 3V3）。
3. 同一电路连接使用相同网络名（如 VBUS、3V3、GND、USB_DP、USB_DM、I2C_SCL、I2C_SDA、SWD_DIO、SWD_CLK_BOOT0、UART_MCU_TX_BRIDGE_RX、UART_BRIDGE_TX_MCU_RX、LED_DRV）。UART 桥接与 MCU 必须 TX->RX 交叉互联。
4. 若反馈（feedback）非空，请针对每条失败公式修正拓扑、参数或选型；若确认在 locks 下无解，请输出形态 B。
5. 每个 IC 块（mcu_min、usb_uart、i2c_sensor、ldo、buck）的去耦、旁路、上下拉电阻会由块的 SupportRule 自动生成，不要再额外添加 decoupling 块。只有用户明确要求额外储能时才使用 decoupling。

INPUT_JSON:
`;

export function buildPlannerPrompt(args: {
  userText: string;
  locks: RequirementLock;
  catalogCtx: PlannerCatalogContext;
  attempt: number;
  feedback: string[];
}): string {
  const payload = {
    promptVersion: PLANNER_PROMPT_VERSION,
    schemaVersion: "1.0.0",
    catalogDigest: args.catalogCtx.catalogDigest,
    policyDigest: PLANNER_POLICY_DIGEST,
    userText: args.userText,
    locks: {
      boardSize: args.locks.boardSize ?? null,
      inputVoltage: args.locks.inputVoltage ?? null,
      ambientTempC: args.locks.ambientTempC ?? null,
      maxJunctionTempC: args.locks.maxJunctionTempC ?? null,
      continuousCurrentMa: args.locks.continuousCurrentMa ?? null,
      peakCurrentMa: args.locks.peakCurrentMa ?? null,
      allowedPackages: args.locks.allowedPackages,
      requiredMpns: args.locks.requiredMpns,
      i2cSpeedHz: args.locks.i2cSpeedHz ?? null,
      forbiddenFeatures: args.locks.forbiddenFeatures,
      directConnections: args.locks.directConnections,
      edgeClearanceMm: args.locks.edgeClearanceMm ?? null,
      headerConstraints: args.locks.headerConstraints ?? null,
    },
    catalog: args.catalogCtx.promptSummary,
    attempt: args.attempt,
    feedback: args.feedback,
  };
  return `${FIXED_INSTRUCTIONS}${canonicalJsonStringify(payload)}`;
}

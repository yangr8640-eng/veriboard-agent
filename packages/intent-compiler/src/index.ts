/**
 * @veriboard/intent-compiler
 * Compiles Natural-Language Hardware Specifications + Datasheet Evidence into a `mode: "synthesis"`
 * `HardwareContractDocument`, runs the 10-Gate Contract-Level Preflight (`G01`–`G10` + VEMRE `E01`–`E08`
 * projection audit) BEFORE any EDA drawing API call, and verifies post-synthesis live readback for 100%
 * requirement traceability.
 */

import type {
  ComponentContract,
  EvidenceRef,
  HardwareContractDocument,
  InterfaceContract,
  PinContract,
  PowerRailContract,
  RequirementClause,
  RuleViolation,
} from "../../contract-ir/src/index.ts";
import { createDefaultVemreEngine } from "../../vemre/src/index.ts";
import type { RequirementTraceabilityEntry } from "../../eco-engine/src/index.ts";
import {
  evaluateRegulatorThermal,
  evaluateRegulatorVoltageWindow,
  findRegulatorOutputRailNet,
} from "./power-budget.ts";

export const SYSTEM_LIBRARY_UUID = "0819f05c4eef4c71ace90d822a990e87";

export type PreflightVerdict = "PASS" | "WARN" | "FAIL" | "NEEDS_VERIFICATION";

export interface PreflightGateResult {
  gateId: string;
  title: string;
  verdict: PreflightVerdict;
  detail: string;
}

export interface ContractPreflightReport {
  passed: boolean;
  gates: PreflightGateResult[];
  simulatedVemreViolations: RuleViolation[];
}

export interface HardwareIntentSpec {
  projectName: string;
  naturalLanguagePrompt: string;
  targetWidthMm: number;
  targetHeightMm: number;
  maxWidthMm: number;
  maxHeightMm: number;
  layers: 2 | 4 | 6;
  copperWeightOz: 1 | 2;
  ambientTempC: number;
  features: {
    usbCSink5V: boolean;
    ldo3v3: boolean;
    usbUartTelemetry: boolean;
    usbEsdProtection: boolean;
    mcuStm32g0MinSys: boolean;
    swdDebugHeader: boolean;
    statusLed: boolean;
    i2cTempHumiditySensor: boolean;
  };
  parameters: {
    i2cSpeedHz: number;
    ledForwardVoltageV: number;
    ledResistorOhms: number;
  };
}

export const DEFAULT_B01_NATURAL_LANGUAGE_SPEC =
  "设计一块尺寸 ≤50×40mm（目标 48×36mm）的双层 1oz USB-C 5V 受电智能温湿度传感与串口监测节点电路板：" +
  "包含 USB Type-C Sink 接口（双 CC 独立 5.1kΩ 下拉）、AMS1117-3.3 稳压电源树（含偏压降额 ≥4.7µF 有效输出电容）、" +
  "3.3V 逻辑域 CH340N USB 转串口监测桥、STM32G030F6P6TR 最小系统（含 NRST 100nF 滤波与 BOOT0/SWCLK 10kΩ 复用下拉）、" +
  "1x4P 2.54mm SWD 调试排针、PA0 状态指示灯 LED（含限流电阻）、400kHz I2C SHT40 温湿度传感器以及 USB D+/D- 近端 USBLC6-2SC6 ESD 保护。";

/**
 * Parses a natural-language hardware prompt (Chinese or English) plus optional structured overrides
 * into a normalized `HardwareIntentSpec`.
 */
export function parseNaturalLanguageSpec(
  promptText: string,
  overrides: Partial<{
    projectName: string;
    targetWidthMm: number;
    targetHeightMm: number;
    maxWidthMm: number;
    maxHeightMm: number;
    layers: 2 | 4 | 6;
    copperWeightOz: 1 | 2;
    ambientTempC: number;
    i2cSpeedHz: number;
    ledResistorOhms: number;
    features: Partial<HardwareIntentSpec["features"]>;
  }> = {}
): HardwareIntentSpec {
  const text = promptText.trim();
  const upper = text.toUpperCase();

  // Parse board envelope like "≤50×40mm" or "<= 50x40 mm"
  const maxDimMatch = /(?:≤|<=|最大|不超过)\s*(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*mm/i.exec(text);
  const targetDimMatch = /(?:目标|尺寸)\s*(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*mm/i.exec(text);
  const genericDimMatch = /(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*mm/i.exec(text);

  const maxWidthMm = overrides.maxWidthMm ?? (maxDimMatch ? Number(maxDimMatch[1]) : genericDimMatch ? Number(genericDimMatch[1]) : 50);
  const maxHeightMm = overrides.maxHeightMm ?? (maxDimMatch ? Number(maxDimMatch[2]) : genericDimMatch ? Number(genericDimMatch[2]) : 40);
  const targetWidthMm =
    overrides.targetWidthMm ??
    (targetDimMatch ? Number(targetDimMatch[1]) : Math.min(48, maxWidthMm));
  const targetHeightMm =
    overrides.targetHeightMm ??
    (targetDimMatch ? Number(targetDimMatch[2]) : Math.min(36, maxHeightMm));

  const layers: 2 | 4 | 6 =
    overrides.layers ?? (/四层|4-LAYER|4 LAYER/i.test(text) ? 4 : /六层|6-LAYER/i.test(text) ? 6 : 2);
  const copperWeightOz: 1 | 2 = overrides.copperWeightOz ?? (/2\s*OZ/i.test(upper) ? 2 : 1);
  const i2cSpeedHz =
    overrides.i2cSpeedHz ?? (/100\s*KHZ/i.test(upper) ? 100_000 : 400_000);

  const hasKeyword = (re: RegExp, fallback = true) => (text.length > 0 ? re.test(text) : fallback);
  const usbUartTelemetry = overrides.features?.usbUartTelemetry ?? hasKeyword(/串口|UART|CH340/i);

  return {
    projectName: overrides.projectName ?? "vb-b01-env-telemetry-node",
    naturalLanguagePrompt: text,
    targetWidthMm,
    targetHeightMm,
    maxWidthMm,
    maxHeightMm,
    layers,
    copperWeightOz,
    ambientTempC: overrides.ambientTempC ?? 25,
    features: {
      usbCSink5V: overrides.features?.usbCSink5V ?? hasKeyword(/USB-?C|TYPE-?C|5V/i),
      ldo3v3: overrides.features?.ldo3v3 ?? hasKeyword(/3\.3V|3V3|LDO|AMS1117|稳压/i),
      usbUartTelemetry,
      usbEsdProtection: overrides.features?.usbEsdProtection ?? usbUartTelemetry,
      mcuStm32g0MinSys: overrides.features?.mcuStm32g0MinSys ?? hasKeyword(/MCU|STM32|最小系统/i),
      swdDebugHeader: overrides.features?.swdDebugHeader ?? hasKeyword(/SWD|调试|排针/i),
      statusLed: overrides.features?.statusLed ?? hasKeyword(/LED|指示灯/i),
      i2cTempHumiditySensor: overrides.features?.i2cTempHumiditySensor ?? hasKeyword(/温湿度|SHT40|I2C|传感/i),
    },
    parameters: {
      i2cSpeedHz,
      ledForwardVoltageV: 2.0,
      ledResistorOhms: overrides.ledResistorOhms ?? 1000,
    },
  };
}

function reqPin(
  pinNumber: string,
  logicalName: string,
  electricalType: PinContract["electricalType"],
  requiredNet: string,
  evidence: EvidenceRef[],
  extra: Partial<Pick<PinContract, "datasheetFunction" | "voltageDomainV" | "requiresThermalPadGnd">> = {}
): PinContract {
  return {
    pinNumber,
    padNumber: pinNumber,
    logicalName,
    electricalType,
    ...extra,
    connectedNet: {
      required: requiredNet,
      evidence,
    },
  };
}

/**
 * Compiles a structured `HardwareIntentSpec` into a `mode: "synthesis"` `HardwareContractDocument`
 * with full Datasheet Evidence citations and verified JLCEDA Pro System Library UUIDs.
 */
export function compileIntentToContract(spec: HardwareIntentSpec): HardwareContractDocument {
  const components: ComponentContract[] = [];
  const powerRails: PowerRailContract[] = [];
  const interfaces: InterfaceContract[] = [];
  const requirements: RequirementClause[] = [];

  const evBoard: EvidenceRef = {
    sourceType: "user_spec",
    documentId: "User-Hardware-Specification",
    sectionOrTable: "Mechanical & Stackup Constraints",
    quoteOrFormula: `Target ${spec.targetWidthMm}x${spec.targetHeightMm}mm <= Max ${spec.maxWidthMm}x${spec.maxHeightMm}mm, ${spec.layers}-Layer ${spec.copperWeightOz}oz Cu`,
  };
  requirements.push({
    reqId: "REQ-01-BOARD",
    category: "board",
    title: `双层板机械尺寸约束 (≤${spec.maxWidthMm}×${spec.maxHeightMm}mm)`,
    specification: `板框目标尺寸 ${spec.targetWidthMm}×${spec.targetHeightMm}mm，上限 ${spec.maxWidthMm}×${spec.maxHeightMm}mm，${spec.layers} 层 ${spec.copperWeightOz}oz 铜厚`,
    evidence: [evBoard],
  });

  if (spec.features.usbCSink5V) {
    const evUsbC: EvidenceRef = {
      sourceType: "datasheet",
      documentId: "USB-Type-C-Cable-and-Connector-Spec-R2.4",
      page: 171,
      sectionOrTable: "Section 4.5.1.2.1 & Table 4-25 (Sink Rd)",
      quoteOrFormula: "Sink must terminate CC1 (A5) and CC2 (B5) independently via Rd = 5.1kΩ ±10% to GND.",
    };

    powerRails.push({
      netName: "VBUS",
      nominalVoltageV: 5.0,
      tolerancePct: 10,
      maxPeakCurrentMa: 500,
      continuousCurrentMa: 220,
      maxAllowedDropMv: 50,
      sourcePinRef: "USB1.A4B9",
      loadPinRefs: spec.features.ldo3v3 ? ["U1.3"] : [],
    });

    interfaces.push({
      id: "usbc_sink_0",
      protocol: "USB_C_SINK",
      nets: { vbus: "VBUS", cc1: "USB_CC1", cc2: "USB_CC2", gnd: "GND" },
      endpoints: { cc1Pin: "USB1.A5", cc2Pin: "USB1.B5" },
      parameters: { nominalVoltageV: 5.0, rdOhms: 5100 },
      evidence: [evUsbC],
    });

    components.push({
      designator: "USB1",
      role: "usb_c_receptacle",
      mpn: { required: "TYPE-C-31-M-12", evidence: [evUsbC] },
      lcscPartNumber: { required: "C165948", evidence: [evUsbC] },
      deviceUuid: "74d31c19993b4b9581f3175a7da4b280",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      footprintName: { required: "USB-C-SMD_TYPE-C-31-M-12", evidence: [evUsbC] },
      valueText: { required: "TYPE-C-31-M-12", evidence: [evUsbC] },
      assemblyTier: "extended",
      stockCount: 85000,
      unitPriceRmb: 0.52,
      usbSpec: { role: "sink_only", hasExternalPdControllerWithIntegratedRd: false },
      pins: [
        reqPin("A1B12", "GND", "gnd", "GND", [evUsbC]),
        reqPin("B1A12", "GND", "gnd", "GND", [evUsbC]),
        reqPin("1", "EH1", "gnd", "GND", [evUsbC]),
        reqPin("2", "EH2", "gnd", "GND", [evUsbC]),
        reqPin("3", "EH3", "gnd", "GND", [evUsbC]),
        reqPin("4", "EH4", "gnd", "GND", [evUsbC]),
        reqPin("A4B9", "VBUS", "power_out", "VBUS", [evUsbC]),
        reqPin("B4A9", "VBUS", "power_out", "VBUS", [evUsbC]),
        reqPin("A5", "CC1", "analog", "USB_CC1", [evUsbC]),
        reqPin("B5", "CC2", "analog", "USB_CC2", [evUsbC]),
        ...(spec.features.usbUartTelemetry
          ? [
              reqPin("A6", "DP1", "diff_p", "USB_DP", [evUsbC]),
              reqPin("B6", "DP2", "diff_p", "USB_DP", [evUsbC]),
              reqPin("A7", "DN1", "diff_n", "USB_DM", [evUsbC]),
              reqPin("B7", "DN2", "diff_n", "USB_DM", [evUsbC]),
            ]
          : []),
      ],
    });

    for (const [des, ccNet] of [
      ["R1", "USB_CC1"],
      ["R2", "USB_CC2"],
    ] as const) {
      components.push({
        designator: des,
        role: "resistor",
        mpn: { required: "0603WAF5101T5E", evidence: [evUsbC] },
        lcscPartNumber: { required: "C23186", evidence: [evUsbC] },
        deviceUuid: "b5d09b57bc354a60b86d6a6308651647",
        libraryUuid: SYSTEM_LIBRARY_UUID,
        footprintName: { required: "R0603", evidence: [evUsbC] },
        valueText: { required: "5.1kΩ", evidence: [evUsbC] },
        assemblyTier: "basic",
        stockCount: 500000,
        unitPriceRmb: 0.006,
        resistorSpec: { resistanceOhms: 5100, tolerancePct: 1, ratedPowerMw: 100 },
        pins: [
          reqPin("1", "1", "passive", ccNet, [evUsbC]),
          reqPin("2", "2", "passive", "GND", [evUsbC]),
        ],
      });
    }

    requirements.push({
      reqId: "REQ-02-USBC-5V",
      category: "power",
      title: "USB-C 5V 受电与双 CC 独立 5.1kΩ 下拉",
      specification: "USB1 的 A5(CC1) 与 B5(CC2) 分别经独立 5.1kΩ±1% 电阻 R1/R2 下拉至 GND，支持 C-to-C 正反盲插 5V 受电",
      requiredRoles: ["usb_c_receptacle", "resistor"],
      requiredDesignators: ["USB1", "R1", "R2"],
      requiredNets: ["VBUS", "USB_CC1", "USB_CC2", "GND"],
      evidence: [evUsbC],
    });
  }

  if (spec.features.ldo3v3) {
    const evLdo: EvidenceRef = {
      sourceType: "datasheet",
      documentId: "AMS1117-3.3-Datasheet-Rev2013",
      page: 4,
      sectionOrTable: "Stability & Thermal Resistance (SOT-223)",
      quoteOrFormula: "V_out=3.3V, V_dropout<=1.1V@800mA, θ_JA=90°C/W; C_out_eff >= 4.7µF (10µF 25V X5R -> C_eff=5.5µF).",
    };

    powerRails.push({
      netName: "3V3",
      nominalVoltageV: 3.3,
      tolerancePct: 5,
      maxPeakCurrentMa: 250,
      continuousCurrentMa: 150,
      maxAllowedDropMv: 40,
      sourcePinRef: "U1.2",
      loadPinRefs: ["U2.4", "U3.5", "U4.3"],
    });

    components.push({
      designator: "U1",
      role: "ldo",
      mpn: { required: "AMS1117-3.3", evidence: [evLdo] },
      lcscPartNumber: { required: "C2891839", evidence: [evLdo] },
      deviceUuid: "710e85d0901e4548925bb3e21a646fdd",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      footprintName: { required: "SOT-223-3_L6.5-W3.4-P2.30-LS7.0-BR", evidence: [evLdo] },
      valueText: { required: "AMS1117-3.3", evidence: [evLdo] },
      assemblyTier: "basic",
      stockCount: 120000,
      unitPriceRmb: 0.32,
      regulatorSpec: {
        topology: "LDO",
        vinMinV: 4.5,
        vinMaxV: 12.0,
        voutV: 3.3,
        dropoutV: 1.1,
        maxOutputCurrentMa: 800,
        minEffectiveOutputCapUf: 4.7,
        thetaJaCPerW: 90,
        maxJunctionTempC: 125,
      },
      pins: [
        reqPin("1", "ADJ/GND", "gnd", "GND", [evLdo]),
        reqPin("2", "VOUT", "power_out", "3V3", [evLdo]),
        reqPin("3", "VIN", "power_in", "VBUS", [evLdo]),
        reqPin("4", "VOUT", "power_out", "3V3", [evLdo]),
      ],
    });

    for (const [des, railNet] of [
      ["C3", "VBUS"],
      ["C1", "3V3"],
    ] as const) {
      components.push({
        designator: des,
        role: "capacitor",
        mpn: { required: "CL21A106KAYNNNE", evidence: [evLdo] },
        lcscPartNumber: { required: "C2980800", evidence: [evLdo] },
        deviceUuid: "f0c7df795bfa440791f22a6df319d993",
        libraryUuid: SYSTEM_LIBRARY_UUID,
        footprintName: { required: "C0805", evidence: [evLdo] },
        valueText: { required: "10uF 25V X5R", evidence: [evLdo] },
        assemblyTier: "basic",
        stockCount: 300000,
        unitPriceRmb: 0.038,
        capacitorSpec: { nominalUf: 10, ratedVoltageV: 25, dielectric: "X5R" },
        pins: [
          reqPin("1", "1", "passive", railNet, [evLdo]),
          reqPin("2", "2", "passive", "GND", [evLdo]),
        ],
      });
    }

    requirements.push({
      reqId: "REQ-03-LDO-3V3",
      category: "power",
      title: "3.3V 低压差稳压电源与偏压降额稳定电容",
      specification: "AMS1117-3.3 将 5V VBUS 稳压为 3.3V，输入/输出各配 10µF 25V X5R 电容（3.3V 下有效容值 5.5µF ≥ 4.7µF）",
      requiredRoles: ["ldo", "capacitor"],
      requiredDesignators: ["U1", "C3", "C1"],
      requiredNets: ["VBUS", "3V3", "GND"],
      evidence: [evLdo],
    });
  }

  if (spec.features.usbUartTelemetry) {
    const evUart: EvidenceRef = {
      sourceType: "datasheet",
      documentId: "WCH-CH340DS1-Rev2.9",
      page: 5,
      sectionOrTable: "Section 5 (3.3V Power Supply Mode)",
      quoteOrFormula: "When powered from 3.3V, connect both VCC (Pin 5) and V3 (Pin 8) to 3V3 so TXD/RXD operate in 3.3V CMOS domain.",
    };

    interfaces.push({
      id: "usb2_fs_0",
      protocol: "USB2_FS",
      nets: { dp: "USB_DP", dm: "USB_DM" },
      endpoints: { connectorDp: "USB1.A6", bridgeDp: "U3.1", connectorDm: "USB1.A7", bridgeDm: "U3.2" },
      parameters: { speedMbps: 12 },
      evidence: [evUart],
    });

    interfaces.push({
      id: "uart_telemetry_0",
      protocol: "UART",
      nets: { bridgeTxMcuRx: "UART_BRIDGE_TX_MCU_RX", mcuTxBridgeRx: "UART_MCU_TX_BRIDGE_RX" },
      endpoints: { bridgeTx: "U3.6", mcuRx: "U2.10", mcuTx: "U2.9", bridgeRx: "U3.7" },
      parameters: { baudRate: 115200, ioVoltageV: 3.3 },
      evidence: [evUart],
    });

    components.push({
      designator: "U3",
      role: "usb_uart_bridge",
      mpn: { required: "CH340N", evidence: [evUart] },
      lcscPartNumber: { required: "C2977777", evidence: [evUart] },
      deviceUuid: "325695eb60964188af26323ab2a1a9ff",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      footprintName: { required: "SOP-8_L4.9-W3.9-P1.27-LS6.0-BL", evidence: [evUart] },
      valueText: { required: "CH340N", evidence: [evUart] },
      assemblyTier: "extended",
      stockCount: 95000,
      unitPriceRmb: 1.48,
      maxCurrentDrawMa: 18,
      pins: [
        reqPin("1", "UD+", "diff_p", "USB_DP", [evUart]),
        reqPin("2", "UD-", "diff_n", "USB_DM", [evUart]),
        reqPin("3", "GND", "gnd", "GND", [evUart]),
        reqPin("5", "VCC", "power_in", "3V3", [evUart], {
          voltageDomainV: { min: 3.0, nominal: 3.3, maxTolerance: 5.5 },
        }),
        reqPin("6", "TXD", "digital_out", "UART_BRIDGE_TX_MCU_RX", [evUart], {
          voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 5.5 },
        }),
        reqPin("7", "RXD", "digital_in", "UART_MCU_TX_BRIDGE_RX", [evUart], {
          voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 5.5 },
        }),
        reqPin("8", "V3", "power_in", "3V3", [evUart], {
          voltageDomainV: { min: 3.0, nominal: 3.3, maxTolerance: 3.6 },
        }),
      ],
    });

    for (const [capDes] of [["C4"], ["C7"]] as const) {
      components.push({
        designator: capDes,
        role: "capacitor",
        mpn: { required: "CC0603KRX7R9BB104", evidence: [evUart] },
        lcscPartNumber: { required: "C14663", evidence: [evUart] },
        deviceUuid: "96b39256cc3f4d80bd3b503deb4f3328",
        libraryUuid: SYSTEM_LIBRARY_UUID,
        footprintName: { required: "C0603", evidence: [evUart] },
        valueText: { required: "100nF 50V X7R", evidence: [evUart] },
        assemblyTier: "basic",
        stockCount: 800000,
        unitPriceRmb: 0.008,
        capacitorSpec: { nominalUf: 0.1, ratedVoltageV: 50, dielectric: "X7R" },
        pins: [
          reqPin("1", "1", "passive", "3V3", [evUart]),
          reqPin("2", "2", "passive", "GND", [evUart]),
        ],
      });
    }

    requirements.push({
      reqId: "REQ-04-USB-UART",
      category: "interface",
      title: "3.3V 同域 USB 转串口遥测桥 (TX/RX 交叉防反灌)",
      specification: "CH340N 采用 3.3V 供电模式（VCC=V3=3V3，分别配 C4/C7 100nF 贴近去耦），TXD/RXD 与 MCU RX/TX 交叉互联",
      requiredRoles: ["usb_uart_bridge", "capacitor"],
      requiredDesignators: ["U3", "C4", "C7"],
      requiredNets: ["USB_DP", "USB_DM", "UART_BRIDGE_TX_MCU_RX", "UART_MCU_TX_BRIDGE_RX"],
      evidence: [evUart],
    });

    if (spec.features.usbEsdProtection) {
      const evEsd: EvidenceRef = {
        sourceType: "datasheet",
        documentId: "ST-USBLC6-2-DS4426 / IEC-61000-4-2",
        page: 1,
        sectionOrTable: "Pin Configuration (SOT23-6L) & Application Circuit",
        quoteOrFormula:
          "USBLC6-2SC6 (3.5pF, Vrwm=5.25V, IEC 61000-4-2 ±15kV air / ±8kV contact): Pin 1/6 -> USB_DP, Pin 3/4 -> USB_DM, Pin 2 -> GND, Pin 5 -> VBUS.",
      };

      components.push({
        designator: "U5",
        role: "esd_diode",
        mpn: { required: "USBLC6-2SC6", evidence: [evEsd] },
        lcscPartNumber: { required: "C7519", evidence: [evEsd] },
        deviceUuid: "41567551402d47e3a0236ab3d895b322",
        libraryUuid: SYSTEM_LIBRARY_UUID,
        footprintName: { required: "SOT-23-6L", evidence: [evEsd] },
        valueText: { required: "USBLC6-2SC6", evidence: [evEsd] },
        assemblyTier: "extended",
        stockCount: 250000,
        unitPriceRmb: 0.35,
        pins: [
          reqPin("1", "IO1_IN", "diff_p", "USB_DP", [evEsd]),
          reqPin("2", "GND", "gnd", "GND", [evEsd]),
          reqPin("3", "IO2_IN", "diff_n", "USB_DM", [evEsd]),
          reqPin("4", "IO2_OUT", "diff_n", "USB_DM", [evEsd]),
          reqPin("5", "VBUS", "power_in", "VBUS", [evEsd]),
          reqPin("6", "IO1_OUT", "diff_p", "USB_DP", [evEsd]),
        ],
      });

      requirements.push({
        reqId: "REQ-09-USB-ESD",
        category: "interface",
        title: "USB D+/D- 近端低电容 ESD 静电保护 (IEC 61000-4-2)",
        specification:
          "在 USB1 与 CH340N 之间近端布置 USBLC6-2SC6 (C7519, SOT-23-6L, 3.5pF)：Pin1/6 保护 USB_DP、Pin3/4 保护 USB_DM、Pin5 接 VBUS、Pin2 接 GND",
        requiredRoles: ["esd_diode"],
        requiredDesignators: ["U5"],
        requiredNets: ["USB_DP", "USB_DM", "VBUS", "GND"],
        evidence: [evEsd],
      });
    }
  }

  if (spec.features.mcuStm32g0MinSys) {
    const evMcu: EvidenceRef = {
      sourceType: "datasheet",
      documentId: "ST-STM32G030x6-DS12991-Rev4",
      page: 28,
      sectionOrTable: "Table 12 (TSSOP20 Pin Definitions) & AN5096 Sec 2.3",
      quoteOrFormula:
        "Pin 4=VDDA(3V3+100nF<=3mm), Pin 5=VSSA(GND), Pin 6=NRST(100nF filter), Pin 9=PA2(USART2_TX), Pin 10=PA3(USART2_RX), Pin 16=PA11[PA9](I2C1_SCL), Pin 17=PA12[PA10](I2C1_SDA), Pin 18=PA13(SWDIO), Pin 19=PA14-BOOT0(SWCLK + 10kΩ pull-down to GND).",
    };

    const mcuPins: PinContract[] = [
      reqPin("4", "VDDA/DDA", "power_in", "3V3", [evMcu], {
        voltageDomainV: { min: 2.0, nominal: 3.3, maxTolerance: 3.6 },
      }),
      reqPin("5", "VSSA/SSA", "gnd", "GND", [evMcu]),
      reqPin("6", "NRST", "digital_in", "MCU_NRST", [evMcu], {
        datasheetFunction: "NRST",
        voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 },
      }),
    ];

    if (spec.features.statusLed) {
      mcuPins.push(
        reqPin("7", "PA0", "digital_out", "LED_DRV", [evMcu], {
          datasheetFunction: "GPIO_OUT_LED",
          voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 },
        })
      );
    }
    if (spec.features.usbUartTelemetry) {
      mcuPins.push(
        reqPin("9", "PA2", "digital_out", "UART_MCU_TX_BRIDGE_RX", [evMcu], {
          datasheetFunction: "USART2_TX",
          voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 },
        }),
        reqPin("10", "PA3", "digital_in", "UART_BRIDGE_TX_MCU_RX", [evMcu], {
          datasheetFunction: "USART2_RX",
          voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 },
        })
      );
    }
    if (spec.features.i2cTempHumiditySensor) {
      mcuPins.push(
        reqPin("16", "PA11[PA9]", "open_drain", "I2C_SCL", [evMcu], {
          datasheetFunction: "I2C1_SCL",
          voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 },
        }),
        reqPin("17", "PA12[PA10]", "open_drain", "I2C_SDA", [evMcu], {
          datasheetFunction: "I2C1_SDA",
          voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 },
        })
      );
    }
    mcuPins.push(
      reqPin("18", "PA13", "digital_bidir", "SWD_DIO", [evMcu], {
        datasheetFunction: "SWDIO",
        voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 },
      }),
      reqPin("19", "PA15/PA14-BOOT0", "digital_in", "SWD_CLK_BOOT0", [evMcu], {
        datasheetFunction: "SWCLK_BOOT0",
        voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 },
      })
    );

    components.push({
      designator: "U2",
      role: "mcu",
      mpn: { required: "STM32G030F6P6TR", evidence: [evMcu] },
      lcscPartNumber: { required: "C529330", evidence: [evMcu] },
      deviceUuid: "0a5fa9a14c464be3824119bc65fda288",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      footprintName: { required: "TSSOP-20_L6.5-W4.4-P0.65-LS6.4-BL", evidence: [evMcu] },
      valueText: { required: "STM32G030F6P6TR", evidence: [evMcu] },
      assemblyTier: "extended",
      stockCount: 42000,
      unitPriceRmb: 2.35,
      maxCurrentDrawMa: 25,
      mcuSpec: {
        expectedBoot0Pull: "GND",
        requiresNrstFilterCap: true,
        requiresSwdHeader: spec.features.swdDebugHeader,
        requiresDecouplingPerPowerPin: true,
        maxDecouplingDistanceMm: 3.0,
      },
      pins: mcuPins,
    });

    // C2: VDDA 100nF decoupling capacitor (snapped <= 2.5mm)
    components.push({
      designator: "C2",
      role: "capacitor",
      mpn: { required: "CC0603KRX7R9BB104", evidence: [evMcu] },
      lcscPartNumber: { required: "C14663", evidence: [evMcu] },
      deviceUuid: "96b39256cc3f4d80bd3b503deb4f3328",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      footprintName: { required: "C0603", evidence: [evMcu] },
      valueText: { required: "100nF 50V X7R", evidence: [evMcu] },
      assemblyTier: "basic",
      stockCount: 800000,
      unitPriceRmb: 0.008,
      capacitorSpec: { nominalUf: 0.1, ratedVoltageV: 50, dielectric: "X7R" },
      pins: [
        reqPin("1", "1", "passive", "3V3", [evMcu]),
        reqPin("2", "2", "passive", "GND", [evMcu]),
      ],
    });

    // C6: NRST 100nF EMI filter capacitor
    components.push({
      designator: "C6",
      role: "capacitor",
      mpn: { required: "CC0603KRX7R9BB104", evidence: [evMcu] },
      lcscPartNumber: { required: "C14663", evidence: [evMcu] },
      deviceUuid: "96b39256cc3f4d80bd3b503deb4f3328",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      footprintName: { required: "C0603", evidence: [evMcu] },
      valueText: { required: "100nF 50V X7R", evidence: [evMcu] },
      assemblyTier: "basic",
      stockCount: 800000,
      unitPriceRmb: 0.008,
      capacitorSpec: { nominalUf: 0.1, ratedVoltageV: 50, dielectric: "X7R" },
      pins: [
        reqPin("1", "1", "passive", "MCU_NRST", [evMcu]),
        reqPin("2", "2", "passive", "GND", [evMcu]),
      ],
    });

    // R6: 10kΩ pull-down on PA14-BOOT0 / SWCLK (allows Main Flash boot AND SWCLK active debugging)
    components.push({
      designator: "R6",
      role: "resistor",
      mpn: { required: "0603WAF1002T5E", evidence: [evMcu] },
      lcscPartNumber: { required: "C25804", evidence: [evMcu] },
      deviceUuid: "b948db94476e4027ac8953235755ec96",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      footprintName: { required: "R0603", evidence: [evMcu] },
      valueText: { required: "10kΩ", evidence: [evMcu] },
      assemblyTier: "basic",
      stockCount: 600000,
      unitPriceRmb: 0.005,
      resistorSpec: { resistanceOhms: 10000, tolerancePct: 1, ratedPowerMw: 100 },
      pins: [
        reqPin("1", "1", "passive", "SWD_CLK_BOOT0", [evMcu]),
        reqPin("2", "2", "passive", "GND", [evMcu]),
      ],
    });

    requirements.push({
      reqId: "REQ-05-MCU-MINSYS",
      category: "compute",
      title: "STM32G030F6P6TR 最小系统与高频去耦/复位启动网络",
      specification: "VDDA 配 C2 100nF 贴近去耦 (≤2.5mm)，NRST 配 C6 100nF 抗干扰电容，PA14-BOOT0 配 R6 10kΩ 下拉兼顾主 Flash 启动与 SWCLK 复用",
      requiredRoles: ["mcu", "capacitor", "resistor"],
      requiredDesignators: ["U2", "C2", "C6", "R6"],
      requiredNets: ["3V3", "GND", "MCU_NRST", "SWD_CLK_BOOT0"],
      evidence: [evMcu],
    });
  }

  if (spec.features.swdDebugHeader) {
    const evSwd: EvidenceRef = {
      sourceType: "datasheet",
      documentId: "ST-AN5096-Getting-Started-with-STM32G0-Hardware",
      page: 19,
      sectionOrTable: "Section 4.1 (SWD Debug Interface)",
      quoteOrFormula: "4-pin 2.54mm SWD header providing Target 3V3, SWDIO (PA13), SWCLK (PA14), and GND.",
    };

    interfaces.push({
      id: "swd_debug_0",
      protocol: "SWD",
      nets: { vref: "3V3", swdio: "SWD_DIO", swclk: "SWD_CLK_BOOT0", gnd: "GND" },
      endpoints: { headerDio: "J1.2", mcuDio: "U2.18", headerClk: "J1.3", mcuClk: "U2.19" },
      parameters: { pitchMm: 2.54 },
      evidence: [evSwd],
    });

    components.push({
      designator: "J1",
      role: "header",
      mpn: { required: "PZ254V-11-04P", evidence: [evSwd] },
      lcscPartNumber: { required: "C2691448", evidence: [evSwd] },
      deviceUuid: "9b540f58c6ad4e26b03d1a299cfb1108",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      footprintName: { required: "HDR-TH_4P-P2.54-V-M", evidence: [evSwd] },
      valueText: { required: "SWD_1x4P", evidence: [evSwd] },
      assemblyTier: "extended",
      stockCount: 150000,
      unitPriceRmb: 0.14,
      pins: [
        reqPin("1", "1", "power_in", "3V3", [evSwd]),
        reqPin("2", "2", "digital_bidir", "SWD_DIO", [evSwd]),
        reqPin("3", "3", "digital_in", "SWD_CLK_BOOT0", [evSwd]),
        reqPin("4", "4", "gnd", "GND", [evSwd]),
      ],
    });

    requirements.push({
      reqId: "REQ-06-SWD-HEADER",
      category: "debug",
      title: "1x4P 2.54mm SWD 在线烧录调试接口",
      specification: "J1 引出 3V3、SWD_DIO (PA13)、SWD_CLK_BOOT0 (PA14) 与 GND 四线标准调试口",
      requiredRoles: ["header"],
      requiredDesignators: ["J1"],
      requiredNets: ["3V3", "SWD_DIO", "SWD_CLK_BOOT0", "GND"],
      evidence: [evSwd],
    });
  }

  if (spec.features.statusLed) {
    const rLed = spec.parameters.ledResistorOhms;
    const vf = spec.parameters.ledForwardVoltageV;
    const iLedMa = ((3.3 - vf) / Math.max(rLed, 1)) * 1000;
    const evLed: EvidenceRef = {
      sourceType: "vemre_formula",
      documentId: "Everlight-19-217-GHC-Datasheet",
      page: 3,
      sectionOrTable: "Electro-Optical Characteristics (V_F≈2.0V, I_max=20mA)",
      quoteOrFormula: `I_LED = (3.3V - ${vf.toFixed(1)}V) / ${rLed}Ω = ${iLedMa.toFixed(2)}mA <= STM32 GPIO 15mA limit`,
    };

    components.push({
      designator: "R5",
      role: "resistor",
      mpn: { required: "0603WAF1001T5E", evidence: [evLed] },
      lcscPartNumber: { required: "C21190", evidence: [evLed] },
      deviceUuid: "18db11499a04403ba8c98e2f7a687fbc",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      footprintName: { required: "R0603", evidence: [evLed] },
      valueText: { required: `${rLed >= 1000 ? `${rLed / 1000}kΩ` : `${rLed}Ω`}`, evidence: [evLed] },
      assemblyTier: "basic",
      stockCount: 750000,
      unitPriceRmb: 0.005,
      resistorSpec: { resistanceOhms: rLed, tolerancePct: 1, ratedPowerMw: 100 },
      pins: [
        reqPin("1", "1", "passive", "LED_DRV", [evLed]),
        reqPin("2", "2", "passive", "LED_ANODE", [evLed]),
      ],
    });

    components.push({
      designator: "LED1",
      role: "led",
      mpn: { required: "19-217/GHC-YR1S2/3T", evidence: [evLed] },
      lcscPartNumber: { required: "C72043", evidence: [evLed] },
      deviceUuid: "52fdefd7f63c4d58a4856ea3989e5a74",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      footprintName: { required: "LED0603-RD", evidence: [evLed] },
      valueText: { required: "GREEN_LED", evidence: [evLed] },
      assemblyTier: "basic",
      stockCount: 450000,
      unitPriceRmb: 0.045,
      maxCurrentDrawMa: Number(iLedMa.toFixed(2)),
      pins: [
        reqPin("2", "A", "passive", "LED_ANODE", [evLed], { datasheetFunction: "LED_ANODE" }),
        reqPin("1", "C", "passive", "GND", [evLed], { datasheetFunction: "LED_CATHODE" }),
      ],
    });

    requirements.push({
      reqId: "REQ-07-STATUS-LED",
      category: "ui",
      title: "MCU 可控状态指示灯与限流保护",
      specification: `PA0 经 R5 (${rLed}Ω) 驱动绿色 0603 LED1 (Pin 2=A 阳极, Pin 1=C 阴极接 GND，工作电流 ${iLedMa.toFixed(2)}mA)`,
      requiredRoles: ["led", "resistor"],
      requiredDesignators: ["LED1", "R5"],
      requiredNets: ["LED_DRV", "LED_ANODE", "GND"],
      evidence: [evLed],
    });
  }

  if (spec.features.i2cTempHumiditySensor) {
    const evSht: EvidenceRef = {
      sourceType: "datasheet",
      documentId: "Sensirion-SHT4x-Datasheet-V7",
      page: 8,
      sectionOrTable: "Section 3.2 (DFN-4 Center Pad & 400kHz I2C)",
      quoteOrFormula:
        "Pin 1=SDA, Pin 2=SCL, Pin 3=VDD(3.3V+100nF<=2.5mm), Pin 4=VSS(GND), Pin 5=Center Pad(connect to GND); R_pu=1.5kΩ -> t_r=0.8473*1500*120pF=153ns<=300ns.",
    };

    interfaces.push({
      id: "i2c_sensor_0",
      protocol: "I2C",
      nets: { scl: "I2C_SCL", sda: "I2C_SDA", vpu: "3V3" },
      endpoints: { hostScl: "U2.16", devScl: "U4.2", hostSda: "U2.17", devSda: "U4.1" },
      parameters: {
        speedHz: spec.parameters.i2cSpeedHz,
        estimatedBusCapPf: 120,
        vpuV: 3.3,
        volMaxV: 0.4,
        iolMa: 3.0,
      },
      evidence: [evSht],
    });

    components.push({
      designator: "U4",
      role: "sensor",
      mpn: { required: "SHT40-AD1B-R2", evidence: [evSht] },
      lcscPartNumber: { required: "C2909890", evidence: [evSht] },
      deviceUuid: "f1e5269472e34613ac929344a69d8506",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      footprintName: { required: "DFN-4_L1.5-W1.5-P0.80-BL-EP", evidence: [evSht] },
      valueText: { required: "SHT40-AD1B-R2", evidence: [evSht] },
      assemblyTier: "extended",
      stockCount: 36000,
      unitPriceRmb: 4.85,
      maxCurrentDrawMa: 1,
      pins: [
        reqPin("1", "SDA", "open_drain", "I2C_SDA", [evSht], {
          voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 },
        }),
        reqPin("2", "SCL", "open_drain", "I2C_SCL", [evSht], {
          voltageDomainV: { min: -0.3, nominal: 3.3, maxTolerance: 3.6 },
        }),
        reqPin("3", "VDD", "power_in", "3V3", [evSht], {
          voltageDomainV: { min: 1.08, nominal: 3.3, maxTolerance: 3.6 },
        }),
        reqPin("4", "VSS", "gnd", "GND", [evSht]),
        reqPin("5", "EP", "gnd", "GND", [evSht], { requiresThermalPadGnd: true }),
      ],
    });

    for (const [des, i2cNet] of [
      ["R3", "I2C_SCL"],
      ["R4", "I2C_SDA"],
    ] as const) {
      components.push({
        designator: des,
        role: "resistor",
        mpn: { required: "0603WAF1501T5E", evidence: [evSht] },
        lcscPartNumber: { required: "C22843", evidence: [evSht] },
        deviceUuid: "ae1fd0474a7d4c19b0f0085334471738",
        libraryUuid: SYSTEM_LIBRARY_UUID,
        footprintName: { required: "R0603", evidence: [evSht] },
        valueText: { required: "1.5kΩ", evidence: [evSht] },
        assemblyTier: "basic",
        stockCount: 450000,
        unitPriceRmb: 0.005,
        resistorSpec: { resistanceOhms: 1500, tolerancePct: 1, ratedPowerMw: 100 },
        pins: [
          reqPin("1", "1", "passive", i2cNet, [evSht]),
          reqPin("2", "2", "passive", "3V3", [evSht]),
        ],
      });
    }

    components.push({
      designator: "C5",
      role: "capacitor",
      mpn: { required: "CC0603KRX7R9BB104", evidence: [evSht] },
      lcscPartNumber: { required: "C14663", evidence: [evSht] },
      deviceUuid: "96b39256cc3f4d80bd3b503deb4f3328",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      footprintName: { required: "C0603", evidence: [evSht] },
      valueText: { required: "100nF 50V X7R", evidence: [evSht] },
      assemblyTier: "basic",
      stockCount: 800000,
      unitPriceRmb: 0.008,
      capacitorSpec: { nominalUf: 0.1, ratedVoltageV: 50, dielectric: "X7R" },
      pins: [
        reqPin("1", "1", "passive", "3V3", [evSht]),
        reqPin("2", "2", "passive", "GND", [evSht]),
      ],
    });

    requirements.push({
      reqId: "REQ-08-SHT40-I2C",
      category: "sensor",
      title: `SHT40 高精度温湿度传感与 ${spec.parameters.i2cSpeedHz / 1000}kHz I²C 上拉匹配`,
      specification: "SHT40 (U4) 配 C5 100nF 贴近去耦、底部 EP 焊盘接 GND，SCL/SDA 各配 1.5kΩ (R3/R4) 上拉至 3V3 (t_r≈153ns ≤ 300ns)",
      requiredRoles: ["sensor", "resistor", "capacitor"],
      requiredDesignators: ["U4", "R3", "R4", "C5"],
      requiredNets: ["I2C_SCL", "I2C_SDA", "3V3", "GND"],
      evidence: [evSht],
    });
  }

  return {
    schemaVersion: "0.1.0",
    projectName: spec.projectName,
    mode: "synthesis",
    boardConstraints: {
      layers: spec.layers,
      maxWidthMm: spec.maxWidthMm,
      maxHeightMm: spec.maxHeightMm,
      copperWeightOz: spec.copperWeightOz,
      ambientTempC: spec.ambientTempC,
    },
    powerRails,
    interfaces,
    components,
    requirements,
    violations: [],
    proposedEcoPlan: [],
  };
}

/**
 * Projects `required` fields onto `observed` fields in-memory so VEMRE `E01`–`E08` & `S12`
 * can audit a synthesis contract BEFORE any EDA drawing API call is made.
 */
export function projectRequiredToObservedForSimulation(
  contract: HardwareContractDocument
): HardwareContractDocument {
  return {
    ...contract,
    components: contract.components.map((c) => ({
      ...c,
      mpn: { ...c.mpn, observed: c.mpn.required ?? c.mpn.observed },
      lcscPartNumber: {
        ...c.lcscPartNumber,
        observed: c.lcscPartNumber.required ?? c.lcscPartNumber.observed,
      },
      footprintName: {
        ...c.footprintName,
        observed: c.footprintName.required ?? c.footprintName.observed,
      },
      valueText: { ...c.valueText, observed: c.valueText.required ?? c.valueText.observed },
      pins: c.pins.map((p) => ({
        ...p,
        connectedNet: {
          ...p.connectedNet,
          observed: p.connectedNet.required ?? p.connectedNet.observed,
        },
      })),
    })),
  };
}

export const PLACEMENT_DENSITY_FACTOR = 1.8; // Screening area factor (courtyard + routing corridor heuristic)

export interface ContractPreflightOptions {
  footprintSizeMmByDesignator?: Record<string, { w: number; h: number }>;
}

/**
 * Runs the 11-Gate Contract-Level Preflight (`G01`–`G11`) co-designed with GPT 6.3-Astra
 * before invoking headless JLCEDA Pro synthesis.
 */
export function runContractPreflight(
  contract: HardwareContractDocument,
  spec?: Pick<HardwareIntentSpec, "targetWidthMm" | "targetHeightMm" | "parameters">,
  options?: ContractPreflightOptions
): ContractPreflightReport {
  const gates: PreflightGateResult[] = [];

  // G01: Component Identity & JLC System Library UUID resolution
  const missingIdentity = contract.components.filter(
    (c) =>
      !c.mpn.required ||
      !/^C\d+$/.test(c.lcscPartNumber.required ?? "") ||
      !c.deviceUuid ||
      !c.libraryUuid ||
      !c.footprintName.required
  );
  gates.push({
    gateId: "G01_IDENTITY",
    title: "立创商城真实料号与系统库 UUID 完备性校验",
    verdict: missingIdentity.length === 0 ? "PASS" : "FAIL",
    detail:
      missingIdentity.length === 0
        ? `全部 ${contract.components.length} 颗器件均绑定真实 MPN、C 编号与系统库 UUID。`
        : `以下器件缺少真实立创料号或 UUID: ${missingIdentity.map((c) => c.designator).join(", ")}`,
  });

  // Simulate VEMRE on projected contract (schematic electrical + supply rules)
  const projected = projectRequiredToObservedForSimulation(contract);
  const vemre = createDefaultVemreEngine();
  const simulatedVemreViolations = vemre.evaluateAll(projected);

  // G02: Power Tree & Dropout / Input Overvoltage Interval (LDO & Buck aware)
  const e04Violations = simulatedVemreViolations.filter((v) => v.rule === "E04_POWER_TREE");
  const g02Reasons: string[] = e04Violations.map((v) => v.title);
  for (const reg of contract.components) {
    if (!reg.regulatorSpec) continue;
    const inNet = reg.pins.find((p) => p.electricalType === "power_in")?.connectedNet.required;
    const inRail = contract.powerRails.find((r) => r.netName === inNet);
    if (inRail) {
      const check = evaluateRegulatorVoltageWindow(reg, inRail);
      if (!check.passed) {
        g02Reasons.push(...check.reasons);
      }
    }
  }
  const g02FailReason = g02Reasons.join("; ");
  gates.push({
    gateId: "G02_POWER_BUDGET",
    title: "电源树电压区间、压差裕量与峰值电流预算校验",
    verdict: g02FailReason.length === 0 ? "PASS" : "FAIL",
    detail:
      g02FailReason ||
      `电源轨 [${contract.powerRails.map((r) => `${r.netName}:${r.nominalVoltageV}V/${r.maxPeakCurrentMa}mA`).join(", ")}] 裕量充足。`,
  });

  // G03: Worst-Case Thermal Envelope across ALL regulators (LDO linear loss & Buck efficiency loss)
  const g03Fails: string[] = [];
  const g03Summaries: string[] = [];
  const tAmb = contract.boardConstraints.ambientTempC ?? 25;
  for (const reg of contract.components) {
    if (!reg.regulatorSpec?.thetaJaCPerW) continue;
    const inNet = reg.pins.find((p) => p.electricalType === "power_in")?.connectedNet.required;
    const outNet = findRegulatorOutputRailNet(reg, contract);
    const inRail = contract.powerRails.find((r) => r.netName === inNet);
    const outRail = outNet ? contract.powerRails.find((r) => r.netName === outNet) : undefined;
    if (inRail && outRail) {
      const evalRes = evaluateRegulatorThermal(reg, inRail, outRail, tAmb);
      if (evalRes) {
        g03Summaries.push(evalRes.summary);
        if (!evalRes.passed) {
          g03Fails.push(
            `${evalRes.designator}(${evalRes.topology}) 最坏稳态结温 ${evalRes.junctionTempC.toFixed(1)}°C 超过安全门限 ${evalRes.junctionLimitC}°C (${evalRes.formula})`
          );
        }
      }
    }
  }
  gates.push({
    gateId: "G03_THERMAL",
    title: "稳压器最坏输入电压与稳态结温安全裕量校核",
    verdict: g03Fails.length > 0 ? "FAIL" : "PASS",
    detail:
      g03Fails.length > 0
        ? g03Fails.join("; ")
        : g03Summaries.join("; ") || "无稳压器热耗散风险。",
  });

  // G04: Pin Completeness & EPAD Grounding
  const e08Violations = simulatedVemreViolations.filter((v) => v.rule === "E08_PIN_PAD_MAP");
  const unboundRequiredPins = contract.components.flatMap((c) =>
    c.pins.filter((p) => p.electricalType !== "nc" && !p.connectedNet.required?.trim()).map((p) => `${c.designator}.${p.pinNumber}`)
  );
  gates.push({
    gateId: "G04_PIN_COMPLETENESS",
    title: "器件必连引脚归属与裸露散热焊盘 (EPAD) 电位完备性",
    verdict: e08Violations.length === 0 && unboundRequiredPins.length === 0 ? "PASS" : "FAIL",
    detail:
      e08Violations.length === 0 && unboundRequiredPins.length === 0
        ? "全部功能引脚与 DFN 底部 EPAD 均已明确定义目标网络，其余空闲脚将自动标记 NoConnected。"
        : `引脚/焊盘异常: ${[...e08Violations.map((v) => v.title), ...unboundRequiredPins].join(", ")}`,
  });

  // G05: Interface Logic Domain & ALL LED Current Limits (using actual drive rail / GPIO domain voltage)
  const e02Violations = simulatedVemreViolations.filter((v) => v.rule === "E02_UART_IO");
  const ledFails: string[] = [];
  const ledSummaries: string[] = [];
  const railByNet = new Map(contract.powerRails.map((r) => [r.netName, r]));
  const ledComps = contract.components.filter((c) => c.role === "led");
  for (const ledComp of ledComps) {
    const anodePin =
      ledComp.pins.find((p) => p.datasheetFunction === "LED_ANODE" || /^A(NODE)?$/i.test(p.logicalName)) ??
      ledComp.pins.find((p) => p.pinNumber === "2");
    const anodeNet = anodePin?.connectedNet.required?.trim();
    const limRes = anodeNet
      ? contract.components.find(
          (c) =>
            c.role === "resistor" &&
            c.pins.some((p) => p.connectedNet.required?.trim() === anodeNet)
        )
      : undefined;
    const driveNet = limRes?.pins
      .map((p) => p.connectedNet.required?.trim())
      .find((n) => n && n !== anodeNet);

    let driveV = 3.3;
    if (driveNet) {
      const rail = railByNet.get(driveNet);
      if (rail) {
        driveV = rail.nominalVoltageV;
      } else {
        for (const c of contract.components) {
          const drvPin = c.pins.find(
            (p) =>
              p.connectedNet.required?.trim() === driveNet &&
              p.voltageDomainV?.nominal !== undefined
          );
          if (drvPin?.voltageDomainV?.nominal !== undefined) {
            driveV = drvPin.voltageDomainV.nominal;
            break;
          }
        }
      }
    }

    const rOhm = limRes?.resistorSpec?.resistanceOhms ?? 0;
    const vf = spec?.parameters.ledForwardVoltageV ?? 2.0;
    const iMa = rOhm > 0 ? ((driveV - vf) / rOhm) * 1000 : Number.POSITIVE_INFINITY;
    if (iMa < 0.3 || iMa > 10.0) {
      ledFails.push(
        `${ledComp.designator} 驱动电流异常 (${Number.isFinite(iMa) ? `${iMa.toFixed(2)}mA @ ${driveV}V/${rOhm}Ω` : "无串联限流电阻"})，需在 [0.3mA, 10mA] 安全区间`
      );
    } else {
      ledSummaries.push(`${ledComp.designator}=${iMa.toFixed(2)}mA@${driveV}V`);
    }
  }
  gates.push({
    gateId: "G05_INTERFACE_LEVELS",
    title: "UART 方向/跨电压域兼容与 GPIO/电源 LED 限流安全校核",
    verdict: e02Violations.length === 0 && ledFails.length === 0 ? "PASS" : "FAIL",
    detail:
      e02Violations.length === 0 && ledFails.length === 0
        ? `接口逻辑域兼容无冲突${ledSummaries.length > 0 ? `，LED 限流 [${ledSummaries.join(", ")}] 处于安全可视范围` : ""}。`
        : [...e02Violations.map((v) => v.title), ...ledFails].join("; "),
  });

  // G06: Protocol Topology (E01 USB-C Dual CC Rd, E03 I2C Pull-Up Rise Time, E07 MCU BOOT0/NRST/SWD)
  const topoViolations = simulatedVemreViolations.filter(
    (v) => v.rule === "E01_USBC_CC" || v.rule === "E03_I2C_PULLUP" || v.rule === "E07_MCU_MINSYS"
  );
  gates.push({
    gateId: "G06_PROTOCOL_TOPOLOGY",
    title: "USB-C 双 CC 5.1kΩ、I²C 上升时间与 MCU 最小系统/SWD 拓扑校验",
    verdict: topoViolations.length === 0 ? "PASS" : "FAIL",
    detail:
      topoViolations.length === 0
        ? "USB-C CC、I²C 上拉与 MCU 最小系统拓扑全部达标。"
        : topoViolations.map((v) => v.title).join("; "),
  });

  // G07: Analog Stability & Decoupling Assignment
  const analogViolations = simulatedVemreViolations.filter(
    (v) => v.rule === "E05_LDO_STABILITY" || v.rule === "E06_DECOUPLING_3D"
  );
  gates.push({
    gateId: "G07_ANALOG_STABILITY",
    title: "LDO 直流偏压降额有效容值与各 IC 独立高频去耦电容分配",
    verdict: analogViolations.length === 0 ? "PASS" : "FAIL",
    detail:
      analogViolations.length === 0
        ? "全部 LDO 偏压降额有效电容与 IC 高频去耦电容配置达标。"
        : analogViolations.map((v) => v.title).join("; "),
  });

  // G08: Mechanical Board Envelope, Per-Footprint Fit (allowing 90° rotation), & Screening Area Density
  const maxW = contract.boardConstraints.maxWidthMm ?? 100;
  const maxH = contract.boardConstraints.maxHeightMm ?? 100;
  const targetW = spec?.targetWidthMm ?? maxW;
  const targetH = spec?.targetHeightMm ?? maxH;
  const g08Fails: string[] = [];
  if (!(targetW > 0 && targetH > 0 && targetW <= maxW + 1e-6 && targetH <= maxH + 1e-6)) {
    g08Fails.push(`目标板框 ${targetW}×${targetH}mm 超出上限 ${maxW}×${maxH}mm 或尺寸非法`);
  }

  let areaDetail = "";
  if (options?.footprintSizeMmByDesignator && targetW > 0 && targetH > 0) {
    let totalFpArea = 0;
    for (const [des, sz] of Object.entries(options.footprintSizeMmByDesignator)) {
      const fits0 = sz.w <= targetW + 1e-6 && sz.h <= targetH + 1e-6;
      const fits90 = sz.h <= targetW + 1e-6 && sz.w <= targetH + 1e-6;
      if (!fits0 && !fits90) {
        g08Fails.push(
          `器件 ${des} 封装外框 ${sz.w.toFixed(2)}×${sz.h.toFixed(2)}mm 无法放入板框 ${targetW}×${targetH}mm（允许 90° 旋转）`
        );
      }
      totalFpArea += sz.w * sz.h;
    }
    const boardArea = targetW * targetH;
    const screenedArea = totalFpArea * PLACEMENT_DENSITY_FACTOR;
    areaDetail = `；封装总面积 ${totalFpArea.toFixed(1)}mm² × ${PLACEMENT_DENSITY_FACTOR} = ${screenedArea.toFixed(1)}mm² vs 板面积 ${boardArea.toFixed(1)}mm²`;
    if (screenedArea > boardArea + 1e-6) {
      g08Fails.push(
        `封装筛查面积 ${screenedArea.toFixed(1)}mm² (${totalFpArea.toFixed(1)}×${PLACEMENT_DENSITY_FACTOR}) 超过板面积 ${boardArea.toFixed(1)}mm²`
      );
    }
  }
  gates.push({
    gateId: "G08_BOARD_ENVELOPE",
    title: "PCB 机械外框尺寸与叠层工艺包络校验",
    verdict: g08Fails.length === 0 ? "PASS" : "FAIL",
    detail:
      g08Fails.length === 0
        ? `目标板框 ${targetW}×${targetH}mm 满足 ≤${maxW}×${maxH}mm 约束 (${contract.boardConstraints.layers}L ${contract.boardConstraints.copperWeightOz}oz)${areaDetail}。`
        : g08Fails.join("; "),
  });

  // G09: Supply-Chain Stock Readiness
  const s12Blocking = simulatedVemreViolations.filter(
    (v) => v.rule === "S12_BOM_SUPPLY" && (v.severity === "P0" || v.severity === "P1")
  );
  gates.push({
    gateId: "G09_PROCUREMENT",
    title: "立创商城现货库存与可贴片性预检",
    verdict: s12Blocking.length === 0 ? "PASS" : "FAIL",
    detail:
      s12Blocking.length === 0
        ? "全部选型器件具备有效料号且零缺货阻断项。"
        : s12Blocking.map((v) => v.title).join("; "),
  });

  // G10: Datasheet & User-Spec Evidence Traceability
  const reqs = contract.requirements ?? [];
  const missingEvidence = reqs.filter((r) => r.evidence.length === 0);
  gates.push({
    gateId: "G10_EVIDENCE_CHAIN",
    title: "需求条款与芯片数据手册 (Datasheet) 证据链闭合校验",
    verdict: reqs.length > 0 && missingEvidence.length === 0 ? "PASS" : "NEEDS_VERIFICATION",
    detail:
      reqs.length > 0 && missingEvidence.length === 0
        ? `共 ${reqs.length} 项硬性需求条款全部具备可溯源手册章节/公式证据。`
        : "存在缺少手册或规格书证据支撑的需求条款。",
  });

  // G11: USB Data-Line ESD Protection Gate (derived from actual USB2_FS interfaces & usb_c_receptacle diff_p/diff_n pins)
  const usb2InterfaceNets = contract.interfaces
    .filter((i) => i.protocol === "USB2_FS")
    .flatMap((i) => Object.values(i.nets))
    .map((n) => n.trim())
    .filter((n) => n.length > 0);
  const usbConns = contract.components.filter((c) => c.role === "usb_c_receptacle");
  const usbDiffPinNets = usbConns.flatMap((u) =>
    u.pins
      .filter((p) => p.electricalType === "diff_p" || p.electricalType === "diff_n")
      .map((p) => p.connectedNet.required?.trim() ?? "")
      .filter((n) => n.length > 0)
  );
  const activeUsbDataNets = [...new Set([...usb2InterfaceNets, ...usbDiffPinNets])];
  const esdRequired = activeUsbDataNets.length > 0;
  const esdCoversAll =
    !esdRequired ||
    activeUsbDataNets.every((net) =>
      contract.components.some(
        (c) =>
          c.role === "esd_diode" &&
          c.pins.some((p) => p.connectedNet.required?.trim() === net)
      )
    );
  gates.push({
    gateId: "G11_USB_ESD",
    title: "USB D+/D- 静电保护 (ESD/TVS) 覆盖预检",
    verdict: esdCoversAll ? "PASS" : "FAIL",
    detail: !esdRequired
      ? "无活跃 USB 数据网络，跳过。"
      : esdCoversAll
        ? `已部署低电容 ESD 保护器件覆盖全部 USB 数据网络 (${activeUsbDataNets.join(", ")})。`
        : `缺少覆盖 ${activeUsbDataNets.join(", ")} 的 esd_diode 器件。`,
  });

  const passed =
    gates.every((g) => g.verdict === "PASS" || g.verdict === "WARN") &&
    simulatedVemreViolations.filter((v) => v.severity === "P0" || v.severity === "P1").length === 0;

  return {
    passed,
    gates,
    simulatedVemreViolations,
  };
}

export interface RequirementCoverageReport {
  totalClauses: number;
  verifiedClauses: number;
  coveragePct: number;
  measuredBoardWidthMm?: number;
  measuredBoardHeightMm?: number;
  boardWithinEnvelope: boolean;
  entries: RequirementTraceabilityEntry[];
}

/**
 * Verifies post-synthesis live JLCEDA Pro readback (`observedContract`) against every clause
 * in `requiredContract.requirements`, producing auditable measured evidence for `verification-report.html`.
 */
export function verifySynthesizedContractAgainstRequirements(
  requiredContract: HardwareContractDocument,
  observedContract: HardwareContractDocument,
  observedViolations: RuleViolation[]
): RequirementCoverageReport {
  const clauses = requiredContract.requirements ?? [];
  const obsByDes = new Map(observedContract.components.map((c) => [c.designator, c]));
  const discoveredNets = new Set<string>();
  for (const c of observedContract.components) {
    for (const p of c.pins) {
      const n = p.connectedNet.observed?.trim();
      if (n) discoveredNets.add(n);
    }
  }

  const bbox = observedContract.pcbPhysical?.outlineBoundsMil;
  const measuredBoardWidthMm = bbox ? Number(((bbox.maxX - bbox.minX) * 0.0254).toFixed(2)) : undefined;
  const measuredBoardHeightMm = bbox ? Number(((bbox.maxY - bbox.minY) * 0.0254).toFixed(2)) : undefined;
  const maxW = requiredContract.boardConstraints.maxWidthMm ?? 50;
  const maxH = requiredContract.boardConstraints.maxHeightMm ?? 40;
  const boardWithinEnvelope =
    measuredBoardWidthMm !== undefined &&
    measuredBoardHeightMm !== undefined &&
    measuredBoardWidthMm <= maxW + 0.15 &&
    measuredBoardHeightMm <= maxH + 0.15 &&
    measuredBoardWidthMm > 10 &&
    measuredBoardHeightMm > 10;

  const entries: RequirementTraceabilityEntry[] = [];

  for (const clause of clauses) {
    if (clause.category === "board") {
      entries.push({
        reqId: clause.reqId,
        category: clause.category,
        title: clause.title,
        specification: clause.specification,
        targetRefs: ["Layer11:BoardOutline"],
        verified: boardWithinEnvelope,
        measuredEvidence:
          measuredBoardWidthMm !== undefined && measuredBoardHeightMm !== undefined
            ? `实测 Layer 11 闭合板框 = ${measuredBoardWidthMm}×${measuredBoardHeightMm}mm (上限 ${maxW}×${maxH}mm)`
            : "未读取到 Layer 11 板框多边形",
      });
      continue;
    }

    const reqDes = clause.requiredDesignators ?? [];
    const reqNets = clause.requiredNets ?? [];

    const missingDes = reqDes.filter((d) => !obsByDes.has(d));
    const mismatchedLcsc = reqDes.filter((d) => {
      const reqC = requiredContract.components.find((c) => c.designator === d);
      const obsC = obsByDes.get(d);
      if (!reqC || !obsC) return true;
      return (reqC.lcscPartNumber.required ?? "") !== (obsC.lcscPartNumber.observed ?? "");
    });
    const missingNets = reqNets.filter((n) => !discoveredNets.has(n));
    const mismatchedPinNets = reqDes.flatMap((d) => {
      const reqC = requiredContract.components.find((c) => c.designator === d);
      const obsC = obsByDes.get(d);
      if (!reqC || !obsC) return [`${d}:missing`];
      return reqC.pins
        .filter((rp) => rp.electricalType !== "nc" && rp.connectedNet.required)
        .filter((rp) => {
          const op = obsC.pins.find((p) => p.pinNumber === rp.pinNumber);
          return (op?.connectedNet.observed ?? "") !== rp.connectedNet.required;
        })
        .map((rp) => `${d}.${rp.pinNumber}`);
    });
    const relatedViolations = observedViolations.filter(
      (v) =>
        (v.severity === "P0" || v.severity === "P1") &&
        (v.affectedDesignators.some((d) => reqDes.includes(d)) ||
          v.affectedNets.some((n) => reqNets.includes(n)))
    );

    const verified =
      missingDes.length === 0 &&
      mismatchedLcsc.length === 0 &&
      missingNets.length === 0 &&
      mismatchedPinNets.length === 0 &&
      relatedViolations.length === 0;

    const evidenceParts = reqDes.map((d) => {
      const obs = obsByDes.get(d);
      return obs ? `${d}:${obs.mpn.observed || obs.valueText.observed}(${obs.lcscPartNumber.observed})` : `${d}:MISSING`;
    });

    entries.push({
      reqId: clause.reqId,
      category: clause.category,
      title: clause.title,
      specification: clause.specification,
      targetRefs: [...reqDes, ...reqNets],
      verified,
      measuredEvidence: verified
        ? `实测回读一致: [${evidenceParts.join(", ")}]；网表 [${reqNets.join(", ")}] 逐脚比对 100% 吻合且零违规`
        : `缺失/不匹配: des=[${missingDes.join(",")}], lcsc=[${mismatchedLcsc.join(",")}], nets=[${missingNets.join(",")}], pinMismatch=[${mismatchedPinNets.join(",")}], violations=${relatedViolations.length}`,
    });
  }

  const verifiedClauses = entries.filter((e) => e.verified).length;
  const coveragePct =
    entries.length > 0 ? Number(((verifiedClauses / entries.length) * 100).toFixed(1)) : 100;

  return {
    totalClauses: entries.length,
    verifiedClauses,
    coveragePct,
    measuredBoardWidthMm,
    measuredBoardHeightMm,
    boardWithinEnvelope,
    entries,
  };
}

export * from "./power-budget.ts";
export * from "./expand-blocks.ts";

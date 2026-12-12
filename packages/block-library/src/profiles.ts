/**
 * @veriboard/block-library/profiles
 * Candidate component catalog for the 13 functional blocks.
 * - S-group parts retain verified electrical specs copied verbatim from existing contracts (`specSource: "existing_contract"`).
 * - P-group parts carry ONLY verified identity + PinSelectors (`specSource: "pending_datasheet"`),
 *   deferring electrical/thermal datasheet parameterization until Step 3.
 * - All candidates start in `state: "seed"` and are promoted to `"verified"` or `"quarantined"`
 *   by `@veriboard/device-resolver` against real JLCEDA library snapshots.
 */

import type { EvidenceRef } from "../../contract-ir/src/index.ts";
import type { BlockCandidate, PinSelector } from "./types.ts";

function ev(
  documentId: string,
  sectionOrTable: string,
  quoteOrFormula: string,
  sourceType: EvidenceRef["sourceType"] = "datasheet"
): EvidenceRef {
  return { sourceType, documentId, sectionOrTable, quoteOrFormula };
}

function sel(
  logical: string,
  aliases: string[],
  electrical: PinSelector["electrical"],
  evidence: EvidenceRef[],
  opts: Partial<Pick<PinSelector, "pinNumbers" | "cardinality" | "functionId" | "required" | "requiresThermalPadGnd" | "subPart">> = {}
): PinSelector {
  return {
    logical,
    aliases,
    electrical,
    cardinality: opts.cardinality ?? "one",
    required: opts.required ?? true,
    ...(opts.pinNumbers ? { pinNumbers: opts.pinNumbers } : {}),
    ...(opts.functionId ? { functionId: opts.functionId } : {}),
    ...(opts.requiresThermalPadGnd ? { requiresThermalPadGnd: opts.requiresThermalPadGnd } : {}),
    ...(opts.subPart ? { subPart: opts.subPart } : {}),
    evidence,
  };
}

const EV_USBC = [
  ev(
    "USB-Type-C-Cable-and-Connector-Spec-R2.4",
    "Section 4.5.1.2.1 & Table 4-25",
    "USB Type-C 16-pin receptacle providing VBUS, GND, CC1/CC2, and D+/D- differential pairs."
  ),
];
const EV_ESD_USBLC6 = [
  ev(
    "ST-USBLC6-2-DS4426",
    "Pin Configuration (SOT23-6L)",
    "USBLC6-2SC6: Pin 1/6 = IO1 (USB_DP), Pin 3/4 = IO2 (USB_DM), Pin 2 = GND, Pin 5 = VBUS."
  ),
];
const EV_ESD_TPD2E = [
  ev(
    "TI-TPD2E2U06-Datasheet",
    "Pin Configuration (DRL / SOT-553-5, pending full electrical entry)",
    "2-channel low-capacitance ESD diode: IO1, IO2, GND (no VBUS clamp rail).",
    "jlceda_lib"
  ),
];
const EV_AMS1117 = [
  ev(
    "AMS1117-3.3-Datasheet-Rev2013",
    "Stability & Thermal Resistance (SOT-223)",
    "V_out=3.3V, V_dropout<=1.1V@800mA, theta_JA=90C/W, C_out_eff>=4.7uF."
  ),
];
const EV_PENDING_LDO = [
  ev(
    "JLCEDA-System-Library-Probe",
    "Candidate identity & pin geometry (electrical params pending datasheet audit)",
    "Probed candidate LDO identity and pinout; electrical limits deferred to Step 3.",
    "jlceda_lib"
  ),
];
const EV_PENDING_BUCK = [
  ev(
    "JLCEDA-System-Library-Probe",
    "Candidate identity & pin geometry (Buck datasheet params pending Step 3)",
    "Probed candidate step-down regulator identity and pinout; efficiency/inductor specs deferred to Step 3.",
    "jlceda_lib"
  ),
];
const EV_CH340N = [
  ev(
    "WCH-CH340DS1-Rev2.9",
    "Section 5 (3.3V Power Supply Mode)",
    "CH340N SOP-8: 3.3V operation ties VCC and V3 to 3V3; UD+/UD- to USB; TXD/RXD cross-connected."
  ),
];
const EV_CH340C = [
  ev(
    "WCH-CH340DS1-Rev2.9",
    "Pin Configuration (SOP-16, electrical details pending Step 3)",
    "CH340C integrates internal clock; exposes VCC, V3, GND, D+, D-, TXD, RXD.",
    "jlceda_lib"
  ),
];
const EV_STM32G030 = [
  ev(
    "ST-STM32G030x6-DS12991-Rev4",
    "Table 12 (TSSOP20 Pin Definitions) & AN5096 Sec 2.3",
    "VDDA/VSSA power pair, NRST filter, PA0 GPIO, PA2/PA3 USART2, PA11/PA12 I2C1, PA13 SWDIO, PA14-BOOT0 SWCLK."
  ),
];
const EV_PENDING_MCU = [
  ev(
    "JLCEDA-System-Library-Probe",
    "Candidate MCU identity & pinout (AF/power specs pending Step 3)",
    "Probed candidate MCU identity and pinout; full electrical/AF matrix deferred to Step 3.",
    "jlceda_lib"
  ),
];
const EV_SHT40 = [
  ev(
    "Sensirion-SHT4x-Datasheet-V7",
    "Section 3.2 (DFN-4 Center Pad & 400kHz I2C)",
    "Pin 1=SDA, Pin 2=SCL, Pin 3=VDD, Pin 4=VSS, Pin 5=EP (connect to GND)."
  ),
];
const EV_PENDING_SENSOR = [
  ev(
    "JLCEDA-System-Library-Probe",
    "Candidate I2C sensor identity & pinout (electrical specs pending Step 3)",
    "Probed candidate I2C sensor identity and pinout; supply/timing parameters deferred to Step 3.",
    "jlceda_lib"
  ),
];
const EV_HEADER = [
  ev(
    "ST-AN5096-Getting-Started-with-STM32G0-Hardware",
    "Section 4.1 (2.54mm Pin Header)",
    "Standard 2.54mm pitch male header for SWD, UART, or DC input connections."
  ),
];
const EV_LED_GREEN = [
  ev(
    "Everlight-19-217-GHC-Datasheet",
    "Electro-Optical Characteristics",
    "0603 green LED: Pin 2=A (Anode), Pin 1=C (Cathode); Vf ~ 2.0V."
  ),
];
const EV_LED_RED = [
  ev(
    "JLCEDA-System-Library-Probe",
    "0603 Red LED pinout (Vf/current spec pending Step 3)",
    "Probed KT-0603R red LED: Pin 1=A (Anode), Pin 2=K (Cathode).",
    "jlceda_lib"
  ),
];
const EV_PASSIVE = [
  ev(
    "Passive-Component-Catalog",
    "Standard 0603/0805 SMD Passives",
    "Two-terminal passive resistor or MLCC capacitor from verified system library."
  ),
];

export const USB_C_SINK_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C165948",
    mpn: "TYPE-C-31-M-12",
    manufacturer: "Korean Hroparts Elec",
    packages: ["SMD", "USB-C-SMD_TYPE-C-31-M-12"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "usbc_16p_typec31m12",
    assemblyTier: "extended",
    usbSpec: { role: "sink_only", hasExternalPdControllerWithIntegratedRd: false },
    capabilities: ["usb_c_5v", "usb2_fs_data", "dual_cc"],
    selectors: [
      sel("vbus", ["VBUS"], "power_out", EV_USBC, { cardinality: "all" }),
      sel("gnd", ["GND"], "gnd", EV_USBC, { cardinality: "all" }),
      sel("shield", ["EH", "SHIELD", "SHELL"], "gnd", EV_USBC, { cardinality: "all", required: false }),
      sel("cc1", ["CC1"], "analog", EV_USBC),
      sel("cc2", ["CC2"], "analog", EV_USBC),
      sel("dp", ["DP1", "DP2", "DP"], "diff_p", EV_USBC, { cardinality: "all", required: false }),
      sel("dn", ["DN1", "DN2", "DN", "DM1", "DM2"], "diff_n", EV_USBC, { cardinality: "all", required: false }),
    ],
    evidence: EV_USBC,
  },
  {
    lcsc: "C2765186",
    mpn: "TYPE-C 16PIN 2MD(073)",
    manufacturer: "SHOU HAN",
    packages: ["SMD"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "usbc_16p_2md073",
    capabilities: ["usb_c_5v", "usb2_fs_data", "dual_cc"],
    selectors: [
      sel("vbus", ["VBUS"], "power_out", EV_USBC, { cardinality: "all" }),
      sel("gnd", ["GND"], "gnd", EV_USBC, { cardinality: "all" }),
      sel("shield", ["EH", "SHIELD", "SHELL"], "gnd", EV_USBC, { cardinality: "all", required: false }),
      sel("cc1", ["CC1"], "analog", EV_USBC),
      sel("cc2", ["CC2"], "analog", EV_USBC),
      sel("dp", ["DP1", "DP2", "DP"], "diff_p", EV_USBC, { cardinality: "all", required: false }),
      sel("dn", ["DN1", "DN2", "DN"], "diff_n", EV_USBC, { cardinality: "all", required: false }),
    ],
    evidence: EV_USBC,
  },
];

export const USB_ESD_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C7519",
    mpn: "USBLC6-2SC6",
    manufacturer: "STMicroelectronics",
    packages: ["SOT-23-6L"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "esd_usblc6_2sc6",
    assemblyTier: "extended",
    capabilities: ["usb2_esd_2ch", "vbus_clamp"],
    selectors: [
      sel("dp_in", ["IO1_IN", "IO1", "1"], "diff_p", EV_ESD_USBLC6, { pinNumbers: ["1"] }),
      sel("gnd", ["GND", "2"], "gnd", EV_ESD_USBLC6, { pinNumbers: ["2"] }),
      sel("dm_in", ["IO2_IN", "IO2", "3"], "diff_n", EV_ESD_USBLC6, { pinNumbers: ["3"] }),
      sel("dm_out", ["IO2_OUT", "4"], "diff_n", EV_ESD_USBLC6, { pinNumbers: ["4"] }),
      sel("vbus", ["VBUS", "5"], "power_in", EV_ESD_USBLC6, { pinNumbers: ["5"] }),
      sel("dp_out", ["IO1_OUT", "6"], "diff_p", EV_ESD_USBLC6, { pinNumbers: ["6"] }),
    ],
    evidence: EV_ESD_USBLC6,
  },
  {
    lcsc: "C1972959",
    mpn: "TPD2E2U06DRLR",
    manufacturer: "Texas Instruments",
    packages: ["SOT-553-5"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "esd_tpd2e2u06drlr",
    capabilities: ["usb2_esd_2ch", "no_vbus_clamp"],
    selectors: [
      sel("dp_in", ["IO1"], "diff_p", EV_ESD_TPD2E),
      sel("dm_in", ["IO2"], "diff_n", EV_ESD_TPD2E),
      sel("gnd", ["GND"], "gnd", EV_ESD_TPD2E),
    ],
    evidence: EV_ESD_TPD2E,
  },
];

export const LDO_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C2891839",
    mpn: "AMS1117-3.3",
    manufacturer: "UMW",
    packages: ["SOT-223", "SOT-223-3_L6.5-W3.4-P2.30-LS7.0-BR"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "ldo_ams1117_3v3_umw",
    assemblyTier: "basic",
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
    capabilities: ["ldo_3v3", "sot223"],
    selectors: [
      sel("gnd", ["ADJGND", "GND", "ADJ"], "gnd", EV_AMS1117),
      sel("vout", ["VOUT", "OUT"], "power_out", EV_AMS1117, { cardinality: "all" }),
      sel("vin", ["VIN", "IN"], "power_in", EV_AMS1117),
    ],
    evidence: EV_AMS1117,
  },
  {
    lcsc: "C6186",
    mpn: "AMS1117-3.3",
    manufacturer: "AMS",
    packages: ["SOT-223"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "ldo_ams1117_3v3_ams",
    capabilities: ["ldo_3v3", "sot223"],
    selectors: [
      sel("gnd", ["GND", "ADJGND", "ADJ"], "gnd", EV_PENDING_LDO),
      sel("vout", ["VOUT", "OUT"], "power_out", EV_PENDING_LDO, { cardinality: "all" }),
      sel("vin", ["VIN", "IN"], "power_in", EV_PENDING_LDO),
    ],
    evidence: EV_PENDING_LDO,
  },
  {
    lcsc: "C82942",
    mpn: "ME6211C33M5G-N",
    manufacturer: "Microne",
    packages: ["SOT-23-5"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "ldo_me6211_3v3",
    capabilities: ["ldo_3v3", "sot23_5", "has_enable"],
    selectors: [
      sel("vin", ["VIN"], "power_in", EV_PENDING_LDO),
      sel("gnd", ["VSS", "GND"], "gnd", EV_PENDING_LDO),
      sel("en", ["CE", "EN"], "digital_in", EV_PENDING_LDO),
      sel("vout", ["VOUT"], "power_out", EV_PENDING_LDO),
    ],
    evidence: EV_PENDING_LDO,
  },
  {
    lcsc: "C5446",
    mpn: "XC6206P332MR-G",
    manufacturer: "Torex",
    packages: ["SOT-23-3L", "SOT-23"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "ldo_xc6206_3v3",
    capabilities: ["ldo_3v3", "sot23_3"],
    selectors: [
      sel("gnd", ["GND", "VSS"], "gnd", EV_PENDING_LDO),
      sel("vin", ["VIN"], "power_in", EV_PENDING_LDO),
      sel("vout", ["VOUT"], "power_out", EV_PENDING_LDO),
    ],
    evidence: EV_PENDING_LDO,
  },
];

export const BUCK_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C311983",
    mpn: "TPS54302DDCR",
    manufacturer: "Texas Instruments",
    packages: ["TSOT-23-6"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "buck_tps54302",
    capabilities: ["buck_sync", "wide_vin"],
    selectors: [
      sel("gnd", ["GND"], "gnd", EV_PENDING_BUCK),
      sel("sw", ["SW"], "power_out", EV_PENDING_BUCK),
      sel("vin", ["VIN"], "power_in", EV_PENDING_BUCK),
      sel("fb", ["FB"], "analog", EV_PENDING_BUCK),
      sel("en", ["EN"], "digital_in", EV_PENDING_BUCK),
      sel("boot", ["BOOT", "BST"], "analog", EV_PENDING_BUCK),
    ],
    evidence: EV_PENDING_BUCK,
  },
  {
    lcsc: "C454188",
    mpn: "MP1584EN",
    manufacturer: "MPS",
    packages: ["SOIC-8-EP"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "buck_mp1584en",
    capabilities: ["buck_async", "wide_vin", "requires_catch_diode"],
    selectors: [
      sel("sw", ["SW"], "power_out", EV_PENDING_BUCK),
      sel("en", ["EN"], "digital_in", EV_PENDING_BUCK),
      sel("comp", ["COMP"], "analog", EV_PENDING_BUCK),
      sel("fb", ["FB"], "analog", EV_PENDING_BUCK),
      sel("gnd", ["GND"], "gnd", EV_PENDING_BUCK, { cardinality: "all", requiresThermalPadGnd: true }),
      sel("freq", ["FREQ"], "analog", EV_PENDING_BUCK),
      sel("vin", ["VIN"], "power_in", EV_PENDING_BUCK),
      sel("boot", ["BST", "BOOT"], "analog", EV_PENDING_BUCK),
    ],
    evidence: EV_PENDING_BUCK,
  },
];

export const USB_UART_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C2977777",
    mpn: "CH340N",
    manufacturer: "WCH",
    packages: ["SOP-8", "SOP-8_L4.9-W3.9-P1.27-LS6.0-BL"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "uart_ch340n",
    assemblyTier: "extended",
    maxCurrentDrawMa: 18,
    capabilities: ["usb2_uart", "internal_clock", "mode_3v3"],
    selectors: [
      sel("usb_dp", ["UD+", "UDP", "DP", "D+"], "diff_p", EV_CH340N),
      sel("usb_dm", ["UD-", "UDM", "DM", "D-"], "diff_n", EV_CH340N),
      sel("gnd", ["GND"], "gnd", EV_CH340N),
      sel("vcc", ["VCC"], "power_in", EV_CH340N),
      sel("txd", ["TXD"], "digital_out", EV_CH340N),
      sel("rxd", ["RXD"], "digital_in", EV_CH340N),
      sel("v3", ["V3"], "power_in", EV_CH340N),
    ],
    evidence: EV_CH340N,
  },
  {
    lcsc: "C84681",
    mpn: "CH340C",
    manufacturer: "WCH",
    packages: ["SOP-16"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "uart_ch340c",
    capabilities: ["usb2_uart", "internal_clock", "mode_3v3", "modem_ctrl"],
    selectors: [
      sel("usb_dp", ["D+", "DP", "UD+"], "diff_p", EV_CH340C),
      sel("usb_dm", ["D-", "DM", "UD-"], "diff_n", EV_CH340C),
      sel("gnd", ["GND"], "gnd", EV_CH340C),
      sel("vcc", ["VCC"], "power_in", EV_CH340C),
      sel("txd", ["TXD"], "digital_out", EV_CH340C),
      sel("rxd", ["RXD"], "digital_in", EV_CH340C),
      sel("v3", ["V3"], "power_in", EV_CH340C),
    ],
    evidence: EV_CH340C,
  },
];

export const MCU_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C529330",
    mpn: "STM32G030F6P6TR",
    manufacturer: "STMicroelectronics",
    packages: ["TSSOP-20", "TSSOP-20_L6.5-W4.4-P0.65-LS6.4-BL"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "mcu_stm32g030f6p6",
    assemblyTier: "extended",
    maxCurrentDrawMa: 25,
    mcuSpec: {
      expectedBoot0Pull: "GND",
      requiresNrstFilterCap: true,
      requiresSwdHeader: true,
      requiresDecouplingPerPowerPin: true,
      maxDecouplingDistanceMm: 3.0,
    },
    capabilities: ["arm_swd", "i2c", "uart", "gpio_led", "boot0_shared_swclk"],
    selectors: [
      sel("vdd", ["VDDADDA", "VDDA", "VDD"], "power_in", EV_STM32G030, { cardinality: "all" }),
      sel("gnd", ["VSSASSA", "VSSA", "VSS", "GND"], "gnd", EV_STM32G030, { cardinality: "all" }),
      sel("nrst", ["NRST"], "digital_in", EV_STM32G030, { functionId: "NRST" }),
      sel("gpio_led", ["PA0"], "digital_out", EV_STM32G030, { functionId: "GPIO_OUT_LED", required: false }),
      sel("uart_tx", ["PA2"], "digital_out", EV_STM32G030, { functionId: "USART2_TX", required: false }),
      sel("uart_rx", ["PA3"], "digital_in", EV_STM32G030, { functionId: "USART2_RX", required: false }),
      sel("i2c_scl", ["PA11PA9", "PA11"], "open_drain", EV_STM32G030, { functionId: "I2C1_SCL", required: false }),
      sel("i2c_sda", ["PA12PA10", "PA12"], "open_drain", EV_STM32G030, { functionId: "I2C1_SDA", required: false }),
      sel("swdio", ["PA13"], "digital_bidir", EV_STM32G030, { functionId: "SWDIO" }),
      sel("swclk", ["PA15PA14BOOT0", "PA14BOOT0"], "digital_in", EV_STM32G030, { functionId: "SWCLK_BOOT0" }),
      sel("boot0", ["PA15PA14BOOT0", "PA14BOOT0"], "digital_in", EV_STM32G030, { functionId: "SWCLK_BOOT0" }),
    ],
    evidence: EV_STM32G030,
  },
  {
    lcsc: "C8734",
    mpn: "STM32F103C8T6",
    manufacturer: "STMicroelectronics",
    packages: ["LQFP-48(7x7)"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "mcu_stm32f103c8t6",
    capabilities: ["arm_swd", "i2c", "uart", "gpio_led", "dedicated_boot0"],
    selectors: [
      sel("vdd", ["VDD1", "VDD2", "VDD3", "VDDA"], "power_in", EV_PENDING_MCU, { cardinality: "all" }),
      sel("gnd", ["VSS1", "VSS2", "VSS3", "VSSA"], "gnd", EV_PENDING_MCU, { cardinality: "all" }),
      sel("nrst", ["NRST"], "digital_in", EV_PENDING_MCU, { functionId: "NRST" }),
      sel("boot0", ["BOOT0"], "digital_in", EV_PENDING_MCU, { functionId: "BOOT0" }),
      sel("swdio", ["PA13"], "digital_bidir", EV_PENDING_MCU, { functionId: "SWDIO" }),
      sel("swclk", ["PA14"], "digital_in", EV_PENDING_MCU, { functionId: "SWCLK" }),
      sel("uart_tx", ["PA9"], "digital_out", EV_PENDING_MCU, { functionId: "USART1_TX", required: false }),
      sel("uart_rx", ["PA10"], "digital_in", EV_PENDING_MCU, { functionId: "USART1_RX", required: false }),
      sel("i2c_scl", ["PB6"], "open_drain", EV_PENDING_MCU, { functionId: "I2C1_SCL", required: false }),
      sel("i2c_sda", ["PB7"], "open_drain", EV_PENDING_MCU, { functionId: "I2C1_SDA", required: false }),
      sel("gpio_led", ["PA0WKUP", "PA0"], "digital_out", EV_PENDING_MCU, { functionId: "GPIO_OUT_LED", required: false }),
    ],
    evidence: EV_PENDING_MCU,
  },
  {
    lcsc: "C5187096",
    mpn: "CH32V003F4P6",
    manufacturer: "WCH",
    packages: ["TSSOP-20-175mil"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "mcu_ch32v003f4p6",
    capabilities: ["wch_swio_1wire", "i2c", "uart", "gpio_led"],
    selectors: [
      sel("vdd", ["VDD"], "power_in", EV_PENDING_MCU, { cardinality: "all" }),
      sel("gnd", ["VSS"], "gnd", EV_PENDING_MCU, { cardinality: "all" }),
      sel("nrst", ["PD7NRSTT2CH4OPP1UCK"], "digital_in", EV_PENDING_MCU, { pinNumbers: ["4"], functionId: "NRST" }),
      sel("swio", ["PD1SWIOAETR2T1CH3NSCLURX"], "digital_bidir", EV_PENDING_MCU, { pinNumbers: ["18"], functionId: "SWIO" }),
      sel("i2c_sda", ["PC1SDANSST2CH4T2CH1ETRT1BKINURX"], "open_drain", EV_PENDING_MCU, { pinNumbers: ["11"], functionId: "I2C_SDA", required: false }),
      sel("i2c_scl", ["PC2SCLURTST1BKINAETRT2CH2T1ETR"], "open_drain", EV_PENDING_MCU, { pinNumbers: ["12"], functionId: "I2C_SCL", required: false }),
      sel("uart_tx", ["PD5A5UTXT2CH4URX"], "digital_out", EV_PENDING_MCU, { pinNumbers: ["2"], functionId: "USART_TX", required: false }),
      sel("uart_rx", ["PD6A6URXT2CH3UTX"], "digital_in", EV_PENDING_MCU, { pinNumbers: ["3"], functionId: "USART_RX", required: false }),
    ],
    evidence: EV_PENDING_MCU,
  },
];

export const I2C_SENSOR_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C2909890",
    mpn: "SHT40-AD1B-R2",
    manufacturer: "Sensirion",
    packages: ["DFN-4-EP(1.5x1.5)", "DFN-4_L1.5-W1.5-P0.80-BL-EP"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "sensor_sht40",
    assemblyTier: "extended",
    maxCurrentDrawMa: 1,
    capabilities: ["temperature", "humidity", "i2c_400khz", "exposed_pad_gnd"],
    selectors: [
      sel("sda", ["SDA"], "open_drain", EV_SHT40),
      sel("scl", ["SCL"], "open_drain", EV_SHT40),
      sel("vdd", ["VDD"], "power_in", EV_SHT40),
      sel("gnd", ["VSS", "GND"], "gnd", EV_SHT40),
      sel("ep", ["EP", "EPAD"], "gnd", EV_SHT40, { requiresThermalPadGnd: true }),
    ],
    evidence: EV_SHT40,
  },
  {
    lcsc: "C2757850",
    mpn: "AHT20",
    manufacturer: "ASAIR",
    packages: ["SMD"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "sensor_aht20",
    capabilities: ["temperature", "humidity", "i2c_400khz"],
    selectors: [
      sel("vdd", ["VDD"], "power_in", EV_PENDING_SENSOR),
      sel("scl", ["SCL"], "open_drain", EV_PENDING_SENSOR),
      sel("sda", ["SDA"], "open_drain", EV_PENDING_SENSOR),
      sel("gnd", ["GND", "VSS"], "gnd", EV_PENDING_SENSOR),
    ],
    evidence: EV_PENDING_SENSOR,
  },
  {
    lcsc: "C92489",
    mpn: "BME280",
    manufacturer: "Bosch",
    packages: ["LGA-8(2.5x2.5)"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "sensor_bme280",
    capabilities: ["temperature", "humidity", "pressure", "i2c_400khz"],
    selectors: [
      sel("vdd", ["VDD", "VDDIO"], "power_in", EV_PENDING_SENSOR, { cardinality: "all" }),
      sel("gnd", ["GND"], "gnd", EV_PENDING_SENSOR, { cardinality: "all" }),
      sel("scl", ["SCK", "SCL"], "open_drain", EV_PENDING_SENSOR),
      sel("sda", ["SDI", "SDA"], "open_drain", EV_PENDING_SENSOR),
      sel("csb", ["CSB"], "digital_in", EV_PENDING_SENSOR),
      sel("sdo", ["SDO"], "digital_in", EV_PENDING_SENSOR),
    ],
    evidence: EV_PENDING_SENSOR,
  },
  {
    lcsc: "C83291",
    mpn: "BMP280",
    manufacturer: "Bosch",
    packages: ["LGA-8(2x2.5)"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "sensor_bmp280",
    capabilities: ["temperature", "pressure", "i2c_400khz"],
    selectors: [
      sel("vdd", ["VDD", "VDDIO"], "power_in", EV_PENDING_SENSOR, { cardinality: "all" }),
      sel("gnd", ["GND"], "gnd", EV_PENDING_SENSOR, { cardinality: "all" }),
      sel("scl", ["SCK", "SCL"], "open_drain", EV_PENDING_SENSOR),
      sel("sda", ["SDI", "SDA"], "open_drain", EV_PENDING_SENSOR),
      sel("csb", ["CSB"], "digital_in", EV_PENDING_SENSOR),
      sel("sdo", ["SDO"], "digital_in", EV_PENDING_SENSOR),
    ],
    evidence: EV_PENDING_SENSOR,
  },
];

export const HEADER_4P_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C2691448",
    mpn: "PZ254V-11-04P",
    manufacturer: "XFCN",
    packages: ["插件,P=2.54mm", "HDR-TH_4P-P2.54-V-M"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "hdr_1x4p_254",
    assemblyTier: "extended",
    capabilities: ["header_4p", "pitch_254mm"],
    selectors: [
      sel("p1", ["1"], "passive", EV_HEADER, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_HEADER, { pinNumbers: ["2"] }),
      sel("p3", ["3"], "passive", EV_HEADER, { pinNumbers: ["3"] }),
      sel("p4", ["4"], "passive", EV_HEADER, { pinNumbers: ["4"] }),
    ],
    evidence: EV_HEADER,
  },
];

export const HEADER_UART_CANDIDATES: BlockCandidate[] = [
  ...HEADER_4P_CANDIDATES,
  {
    lcsc: "C49257",
    mpn: "2.54-1*3P针",
    manufacturer: "BOOMELE",
    packages: ["插件,P=2.54mm"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "hdr_1x3p_254",
    capabilities: ["header_3p", "pitch_254mm"],
    selectors: [
      sel("p1", ["1"], "passive", EV_HEADER, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_HEADER, { pinNumbers: ["2"] }),
      sel("p3", ["3"], "passive", EV_HEADER, { pinNumbers: ["3"] }),
    ],
    evidence: EV_HEADER,
  },
];

export const LED_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C72043",
    mpn: "19-217/GHC-YR1S2/3T",
    manufacturer: "Everlight",
    packages: ["0603", "LED0603-RD"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "led_0603_green",
    assemblyTier: "basic",
    capabilities: ["led_green", "smd_0603"],
    selectors: [
      sel("anode", ["A", "ANODE"], "passive", EV_LED_GREEN),
      sel("cathode", ["C", "K", "CATHODE"], "passive", EV_LED_GREEN),
    ],
    evidence: EV_LED_GREEN,
  },
  {
    lcsc: "C2286",
    mpn: "KT-0603R",
    manufacturer: "KENTO",
    packages: ["0603"],
    state: "seed",
    specSource: "pending_datasheet",
    profileId: "led_0603_red",
    capabilities: ["led_red", "smd_0603"],
    selectors: [
      sel("anode", ["A", "ANODE"], "passive", EV_LED_RED),
      sel("cathode", ["K", "C", "CATHODE"], "passive", EV_LED_RED),
    ],
    evidence: EV_LED_RED,
  },
];

export const PASSIVE_RESISTOR_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C22843",
    mpn: "0603WAF1501T5E",
    manufacturer: "UNI-ROYAL",
    packages: ["0603", "R0603"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "res_0603_1k5",
    assemblyTier: "basic",
    resistorSpec: { resistanceOhms: 1500, tolerancePct: 1, ratedPowerMw: 100 },
    capabilities: ["resistor_0603", "ohm_1500"],
    selectors: [
      sel("p1", ["1"], "passive", EV_PASSIVE, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_PASSIVE, { pinNumbers: ["2"] }),
    ],
    evidence: EV_PASSIVE,
  },
  {
    lcsc: "C23186",
    mpn: "0603WAF5101T5E",
    manufacturer: "UNI-ROYAL",
    packages: ["0603", "R0603"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "res_0603_5k1",
    assemblyTier: "basic",
    resistorSpec: { resistanceOhms: 5100, tolerancePct: 1, ratedPowerMw: 100 },
    capabilities: ["resistor_0603", "ohm_5100"],
    selectors: [
      sel("p1", ["1"], "passive", EV_PASSIVE, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_PASSIVE, { pinNumbers: ["2"] }),
    ],
    evidence: EV_PASSIVE,
  },
  {
    lcsc: "C25804",
    mpn: "0603WAF1002T5E",
    manufacturer: "UNI-ROYAL",
    packages: ["0603", "R0603"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "res_0603_10k",
    assemblyTier: "basic",
    resistorSpec: { resistanceOhms: 10000, tolerancePct: 1, ratedPowerMw: 100 },
    capabilities: ["resistor_0603", "ohm_10000"],
    selectors: [
      sel("p1", ["1"], "passive", EV_PASSIVE, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_PASSIVE, { pinNumbers: ["2"] }),
    ],
    evidence: EV_PASSIVE,
  },
  {
    lcsc: "C21190",
    mpn: "0603WAF1001T5E",
    manufacturer: "UNI-ROYAL",
    packages: ["0603", "R0603"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "res_0603_1k",
    assemblyTier: "basic",
    resistorSpec: { resistanceOhms: 1000, tolerancePct: 1, ratedPowerMw: 100 },
    capabilities: ["resistor_0603", "ohm_1000"],
    selectors: [
      sel("p1", ["1"], "passive", EV_PASSIVE, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_PASSIVE, { pinNumbers: ["2"] }),
    ],
    evidence: EV_PASSIVE,
  },
];

export const PASSIVE_CAPACITOR_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C14663",
    mpn: "CC0603KRX7R9BB104",
    manufacturer: "YAGEO",
    packages: ["0603", "C0603"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "cap_0603_100nf",
    assemblyTier: "basic",
    capacitorSpec: { nominalUf: 0.1, ratedVoltageV: 50, dielectric: "X7R" },
    capabilities: ["cap_decouple", "smd_0603", "uf_0_1"],
    selectors: [
      sel("p1", ["1"], "passive", EV_PASSIVE, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_PASSIVE, { pinNumbers: ["2"] }),
    ],
    evidence: EV_PASSIVE,
  },
  {
    lcsc: "C2980800",
    mpn: "CL21A106KAYNNNE",
    manufacturer: "Samsung",
    packages: ["0805", "C0805"],
    state: "seed",
    specSource: "existing_contract",
    profileId: "cap_0805_10uf",
    assemblyTier: "basic",
    capacitorSpec: { nominalUf: 10, ratedVoltageV: 25, dielectric: "X5R" },
    capabilities: ["cap_bulk", "smd_0805", "uf_10"],
    selectors: [
      sel("p1", ["1"], "passive", EV_PASSIVE, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_PASSIVE, { pinNumbers: ["2"] }),
    ],
    evidence: EV_PASSIVE,
  },
];

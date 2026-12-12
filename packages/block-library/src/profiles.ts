/**
 * @veriboard/block-library/profiles
 * Candidate component catalog for the 13 functional blocks + support inductors.
 * - `existing_contract`: S-group electrical specs preserved from verified contracts.
 * - `datasheet_cited`: Admitted P-group candidates with manufacturer datasheet citations.
 * - `pending_datasheet`: Verified-identity candidates awaiting datasheet review (NOT admitted to planner).
 */

import type { EvidenceRef, VoltageDomainSpec } from "../../contract-ir/src/index.ts";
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
  opts: Partial<
    Pick<
      PinSelector,
      | "pinNumbers"
      | "voltageDomainV"
      | "cardinality"
      | "functionId"
      | "required"
      | "requiresThermalPadGnd"
      | "subPart"
    >
  > = {}
): PinSelector {
  return {
    logical,
    aliases,
    electrical,
    cardinality: opts.cardinality ?? "one",
    required: opts.required ?? true,
    ...(opts.pinNumbers ? { pinNumbers: opts.pinNumbers } : {}),
    ...(opts.voltageDomainV ? { voltageDomainV: opts.voltageDomainV } : {}),
    ...(opts.functionId ? { functionId: opts.functionId } : {}),
    ...(opts.requiresThermalPadGnd ? { requiresThermalPadGnd: opts.requiresThermalPadGnd } : {}),
    ...(opts.subPart ? { subPart: opts.subPart } : {}),
    evidence,
  };
}

const VD_3V3_IO_3V6: VoltageDomainSpec = { min: -0.3, nominal: 3.3, maxTolerance: 3.6 };
const VD_3V3_IO_5V5: VoltageDomainSpec = { min: -0.3, nominal: 3.3, maxTolerance: 5.5 };
const VD_3V3_PWR_3V6: VoltageDomainSpec = { min: 2.0, nominal: 3.3, maxTolerance: 3.6 };
const VD_3V3_PWR_CH340: VoltageDomainSpec = { min: 3.0, nominal: 3.3, maxTolerance: 5.5 };
const VD_3V3_V3_CH340: VoltageDomainSpec = { min: 3.0, nominal: 3.3, maxTolerance: 3.6 };
const VD_SHT40_PWR: VoltageDomainSpec = { min: 1.08, nominal: 3.3, maxTolerance: 3.6 };
const VD_AHT20_PWR: VoltageDomainSpec = { min: 2.2, nominal: 3.3, maxTolerance: 5.5 };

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
const EV_ME6211 = [
  ev(
    "Microne ME6211 Datasheet https://www.stm32-base.org/assets/pdf/regulators/ME6211.pdf",
    "Absolute Maximum Ratings & Electrical Characteristics (SOT-23-5)",
    "Vin=2.0..6.0V (abs max 6.5V), Vout=3.3V, Iout=500mA, Vdrop=260mV typ@200mA, Iq=40-60uA, theta_JA=500C/W (SOT-23-5), Tj_max=150C, Cout>=1uF ceramic."
  ),
];
const EV_XC6206 = [
  ev(
    "Torex XC6206 Datasheet https://product.torexsemi.com/system/files/series/xc6206.pdf",
    "Electrical Characteristics & Thermal Data (SOT-23)",
    "Vin=1.8..6.0V (max 6.0V), Vout=3.3V, Iout=200mA, Vdrop=250mV typ@100mA, Iq=1uA typ, theta_JA=250C/W, Tj_max=125C, Cout>=1uF low-ESR ceramic."
  ),
];
const EV_TPS54302 = [
  ev(
    "TI SLVSDG6 (TPS54302) https://www.ti.com/lit/ds/symlink/tps54302.pdf",
    "Section 6 Specifications, 7.4 Thermal Information & 8.2 Typical Application (TSOT-23-6)",
    "Vin=4.5..28V, Iout=3A sync buck, Vref=0.596V, fsw=400kHz, theta_JA=118.9C/W (JEDEC), Tj_max=125C, eff>=87% (12V->3.3V/5V), EN internal pull-up allows floating to enable, BOOT-SW=0.1uF, L=10uH typ, Cout=22uF."
  ),
];
const EV_PENDING_LDO = [
  ev(
    "JLCEDA-System-Library-Probe",
    "Candidate identity & pin geometry (electrical params pending datasheet audit)",
    "Probed candidate LDO identity and pinout; electrical limits pending review.",
    "jlceda_lib"
  ),
];
const EV_PENDING_BUCK = [
  ev(
    "JLCEDA-System-Library-Probe",
    "Candidate identity & pin geometry (Buck datasheet params pending review)",
    "Probed candidate step-down regulator identity and pinout; efficiency/inductor specs pending review.",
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
    "WCH CH340DS1 https://www.wch-ic.com/downloads/CH340DS1_PDF.html",
    "Section 5 & Pin Description (CH340C SOP-16)",
    "CH340C integrates internal clock (no crystal required; XI floating). In 3.3V mode tie VCC and V3 directly to 3V3 with local 0.1uF decoupling; TXD/RXD operate in 3.3V CMOS domain."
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
    "Candidate MCU identity & pinout (AF/power specs pending review)",
    "Probed candidate MCU identity and pinout; full electrical/AF matrix pending review.",
    "jlceda_lib"
  ),
];
const EV_SHT40 = [
  ev(
    "Sensirion-SHT4x-Datasheet-V7",
    "Section 3.2 (DFN-4 Center Pad & 400kHz I2C)",
    "Pin 1=SDA, Pin 2=SCL, Pin 3=VDD (1.08-3.6V), Pin 4=VSS, Pin 5=EP (connect to GND)."
  ),
];
const EV_AHT20 = [
  ev(
    "ASAIR AHT20 Datasheet http://www.aosong.com/userfiles/files/media/Data%20Sheet%20AHT20.pdf",
    "Section 2 Sensor Performance & Electrical Specifications",
    "VDD=2.2..5.5V (3.3V typ), I2C SCL 10..400kHz, active measuring current ~980uA (<1mA), sleep <1uA."
  ),
];
const EV_PENDING_SENSOR = [
  ev(
    "JLCEDA-System-Library-Probe",
    "Candidate I2C sensor identity & pinout (electrical specs pending review)",
    "Probed candidate I2C sensor identity and pinout; supply/timing parameters pending review.",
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
    "0603 Red LED pinout (Vf/current spec pending review)",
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
const EV_SAMSUNG_22UF = [
  ev(
    "Samsung Electro-Mechanics CL21A226MAQNNNE https://product.samsungsem.com/",
    "CL21A226MAQNNNE Product Specification (0805)",
    "22uF +/-20%, 25Vdc rated voltage, X5R dielectric (-55C to +85C), EIA 0805 (2012 metric)."
  ),
];
const EV_UNIROYAL_0603 = [
  ev(
    "UNI-ROYAL 0603WAF Series Datasheet https://www.uniroyalglobal.com/",
    "0603 Thick Film Chip Resistor +/-1% (1/10W)",
    "0603 1% tolerance, 100mW rated power thick-film precision chip resistor."
  ),
];
const EV_SUNLORD_4030 = [
  ev(
    "Sunlord SWPA4030S Series Datasheet https://www.sunlordinc.com/",
    "SWPA4030S100MT Electrical Characteristics (4.0x4.0x3.0mm)",
    "L=10uH +/-20% @100kHz, Isat=2.4A (-30% L), Irms=1.5A, DCR=130mohm max."
  ),
];
const EV_SUNLORD_5040 = [
  ev(
    "Sunlord SWPA5040S Series Datasheet https://www.sunlordinc.com/",
    "SWPA5040S100MT Electrical Characteristics (5.0x5.0x4.0mm)",
    "L=10uH +/-20% @100kHz, Isat=2.35A min / 2.9A typ (-30% L), Irms=2.1A, DCR=83mohm max."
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
    portMap: {
      dp_in: "dp",
      dp_out: "dp",
      dm_in: "dm",
      dm_out: "dm",
    },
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
    portMap: {
      dp_in: "dp",
      dm_in: "dm",
    },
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
      maxInputV: 15.0,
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
    packages: ["SOT-23-5", "SOT-23"],
    state: "seed",
    specSource: "datasheet_cited",
    profileId: "ldo_me6211_3v3",
    assemblyTier: "basic",
    regulatorSpec: {
      topology: "LDO",
      vinMinV: 2.0,
      vinMaxV: 6.0,
      maxInputV: 6.5,
      voutV: 3.3,
      dropoutV: 0.26,
      maxOutputCurrentMa: 500,
      minEffectiveOutputCapUf: 1.0,
      thetaJaCPerW: 500,
      maxJunctionTempC: 150,
      quiescentCurrentUa: 50,
    },
    capabilities: ["ldo_3v3", "sot23_5", "sot23", "has_enable", "low_iq"],
    selectors: [
      sel("vin", ["VIN"], "power_in", EV_ME6211),
      sel("gnd", ["VSS", "GND"], "gnd", EV_ME6211),
      sel("en", ["CE", "EN"], "digital_in", EV_ME6211),
      sel("vout", ["VOUT"], "power_out", EV_ME6211),
    ],
    evidence: EV_ME6211,
  },
  {
    lcsc: "C5446",
    mpn: "XC6206P332MR-G",
    manufacturer: "Torex",
    packages: ["SOT-23-3L", "SOT-23"],
    state: "seed",
    specSource: "datasheet_cited",
    profileId: "ldo_xc6206_3v3",
    assemblyTier: "basic",
    regulatorSpec: {
      topology: "LDO",
      vinMinV: 1.8,
      vinMaxV: 6.0,
      maxInputV: 6.0,
      voutV: 3.3,
      dropoutV: 0.25,
      maxOutputCurrentMa: 200,
      minEffectiveOutputCapUf: 1.0,
      thetaJaCPerW: 250,
      maxJunctionTempC: 125,
      quiescentCurrentUa: 1.0,
    },
    capabilities: ["ldo_3v3", "sot23_3", "sot23", "ultra_low_iq"],
    selectors: [
      sel("gnd", ["GND", "VSS"], "gnd", EV_XC6206),
      sel("vin", ["VIN"], "power_in", EV_XC6206),
      sel("vout", ["VOUT"], "power_out", EV_XC6206),
    ],
    evidence: EV_XC6206,
  },
];

export const BUCK_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C311983",
    mpn: "TPS54302DDCR",
    manufacturer: "Texas Instruments",
    packages: ["TSOT-23-6"],
    state: "seed",
    specSource: "datasheet_cited",
    profileId: "buck_tps54302",
    assemblyTier: "extended",
    regulatorSpec: {
      topology: "BUCK",
      vinMinV: 4.5,
      vinMaxV: 28.0,
      maxInputV: 28.0,
      voutV: 3.3,
      maxOutputCurrentMa: 3000,
      minEffectiveOutputCapUf: 10.0,
      thetaJaCPerW: 118.9,
      maxJunctionTempC: 125,
      efficiencyMinPct: 87,
      switchingFreqKhz: 400,
      vrefV: 0.596,
    },
    capabilities: ["buck_sync", "wide_vin", "vout_3v3", "vout_5v", "en_floating_auto_enable"],
    selectors: [
      sel("gnd", ["GND"], "gnd", EV_TPS54302),
      sel("sw", ["SW"], "power_out", EV_TPS54302),
      sel("vin", ["VIN"], "power_in", EV_TPS54302),
      sel("fb", ["FB"], "analog", EV_TPS54302),
      sel("en", ["EN"], "digital_in", EV_TPS54302, { required: false }),
      sel("boot", ["BOOT", "BST"], "analog", EV_TPS54302),
    ],
    evidence: EV_TPS54302,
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
      sel("vcc", ["VCC"], "power_in", EV_CH340N, { voltageDomainV: VD_3V3_PWR_CH340 }),
      sel("txd", ["TXD"], "digital_out", EV_CH340N, { voltageDomainV: VD_3V3_IO_5V5 }),
      sel("rxd", ["RXD"], "digital_in", EV_CH340N, { voltageDomainV: VD_3V3_IO_5V5 }),
      sel("v3", ["V3"], "power_in", EV_CH340N, { voltageDomainV: VD_3V3_V3_CH340 }),
    ],
    evidence: EV_CH340N,
  },
  {
    lcsc: "C84681",
    mpn: "CH340C",
    manufacturer: "WCH",
    packages: ["SOP-16"],
    state: "seed",
    specSource: "datasheet_cited",
    profileId: "uart_ch340c",
    assemblyTier: "basic",
    maxCurrentDrawMa: 20,
    capabilities: ["usb2_uart", "internal_clock", "mode_3v3", "modem_ctrl"],
    selectors: [
      sel("usb_dp", ["D+", "DP", "UD+"], "diff_p", EV_CH340C),
      sel("usb_dm", ["D-", "DM", "UD-"], "diff_n", EV_CH340C),
      sel("gnd", ["GND"], "gnd", EV_CH340C),
      sel("vcc", ["VCC"], "power_in", EV_CH340C, { voltageDomainV: VD_3V3_PWR_CH340 }),
      sel("txd", ["TXD"], "digital_out", EV_CH340C, { voltageDomainV: VD_3V3_IO_5V5 }),
      sel("rxd", ["RXD"], "digital_in", EV_CH340C, { voltageDomainV: VD_3V3_IO_5V5 }),
      sel("v3", ["V3"], "power_in", EV_CH340C, { voltageDomainV: VD_3V3_V3_CH340 }),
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
      sel("vdd", ["VDDADDA", "VDDA", "VDD"], "power_in", EV_STM32G030, {
        cardinality: "all",
        voltageDomainV: VD_3V3_PWR_3V6,
      }),
      sel("gnd", ["VSSASSA", "VSSA", "VSS", "GND"], "gnd", EV_STM32G030, { cardinality: "all" }),
      sel("nrst", ["NRST"], "digital_in", EV_STM32G030, {
        functionId: "NRST",
        voltageDomainV: VD_3V3_IO_3V6,
      }),
      sel("gpio_led", ["PA0"], "digital_out", EV_STM32G030, {
        functionId: "GPIO_OUT_LED",
        required: false,
        voltageDomainV: VD_3V3_IO_3V6,
      }),
      sel("uart_tx", ["PA2"], "digital_out", EV_STM32G030, {
        functionId: "USART2_TX",
        required: false,
        voltageDomainV: VD_3V3_IO_3V6,
      }),
      sel("uart_rx", ["PA3"], "digital_in", EV_STM32G030, {
        functionId: "USART2_RX",
        required: false,
        voltageDomainV: VD_3V3_IO_3V6,
      }),
      sel("i2c_scl", ["PA11PA9", "PA11"], "open_drain", EV_STM32G030, {
        functionId: "I2C1_SCL",
        required: false,
        voltageDomainV: VD_3V3_IO_3V6,
      }),
      sel("i2c_sda", ["PA12PA10", "PA12"], "open_drain", EV_STM32G030, {
        functionId: "I2C1_SDA",
        required: false,
        voltageDomainV: VD_3V3_IO_3V6,
      }),
      sel("swdio", ["PA13"], "digital_bidir", EV_STM32G030, {
        functionId: "SWDIO",
        voltageDomainV: VD_3V3_IO_3V6,
      }),
      sel("swclk", ["PA15PA14BOOT0", "PA14BOOT0"], "digital_in", EV_STM32G030, {
        functionId: "SWCLK_BOOT0",
        voltageDomainV: VD_3V3_IO_3V6,
      }),
      sel("boot0", ["PA15PA14BOOT0", "PA14BOOT0"], "digital_in", EV_STM32G030, {
        functionId: "SWCLK_BOOT0",
        voltageDomainV: VD_3V3_IO_3V6,
      }),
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
      sel("sda", ["SDA"], "open_drain", EV_SHT40, { voltageDomainV: VD_3V3_IO_3V6 }),
      sel("scl", ["SCL"], "open_drain", EV_SHT40, { voltageDomainV: VD_3V3_IO_3V6 }),
      sel("vdd", ["VDD"], "power_in", EV_SHT40, { voltageDomainV: VD_SHT40_PWR }),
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
    specSource: "datasheet_cited",
    profileId: "sensor_aht20",
    assemblyTier: "extended",
    maxCurrentDrawMa: 1,
    capabilities: ["temperature", "humidity", "i2c_400khz"],
    selectors: [
      sel("vdd", ["VDD"], "power_in", EV_AHT20, { voltageDomainV: VD_AHT20_PWR }),
      sel("scl", ["SCL"], "open_drain", EV_AHT20, { voltageDomainV: VD_3V3_IO_5V5 }),
      sel("sda", ["SDA"], "open_drain", EV_AHT20, { voltageDomainV: VD_3V3_IO_5V5 }),
      sel("gnd", ["GND", "VSS"], "gnd", EV_AHT20),
    ],
    evidence: EV_AHT20,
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
    maxCurrentDrawMa: 2,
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
  {
    lcsc: "C23058",
    mpn: "0603WAF4532T5E",
    manufacturer: "UNI-ROYAL",
    packages: ["0603", "R0603"],
    state: "seed",
    specSource: "datasheet_cited",
    profileId: "res_0603_45k3",
    assemblyTier: "basic",
    resistorSpec: { resistanceOhms: 45300, tolerancePct: 1, ratedPowerMw: 100 },
    capabilities: ["resistor_0603", "ohm_45300", "buck_fb"],
    selectors: [
      sel("p1", ["1"], "passive", EV_UNIROYAL_0603, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_UNIROYAL_0603, { pinNumbers: ["2"] }),
    ],
    evidence: EV_UNIROYAL_0603,
  },
  {
    lcsc: "C14890",
    mpn: "0603WAF7322T5E",
    manufacturer: "UNI-ROYAL",
    packages: ["0603", "R0603"],
    state: "seed",
    specSource: "datasheet_cited",
    profileId: "res_0603_73k2",
    assemblyTier: "basic",
    resistorSpec: { resistanceOhms: 73200, tolerancePct: 1, ratedPowerMw: 100 },
    capabilities: ["resistor_0603", "ohm_73200", "buck_fb"],
    selectors: [
      sel("p1", ["1"], "passive", EV_UNIROYAL_0603, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_UNIROYAL_0603, { pinNumbers: ["2"] }),
    ],
    evidence: EV_UNIROYAL_0603,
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
  {
    lcsc: "C45783",
    mpn: "CL21A226MAQNNNE",
    manufacturer: "Samsung",
    packages: ["0805", "C0805"],
    state: "seed",
    specSource: "datasheet_cited",
    profileId: "cap_0805_22uf_25v",
    assemblyTier: "basic",
    capacitorSpec: { nominalUf: 22, ratedVoltageV: 25, dielectric: "X5R" },
    capabilities: ["cap_bulk", "smd_0805", "uf_22", "buck_output_cap"],
    selectors: [
      sel("p1", ["1"], "passive", EV_SAMSUNG_22UF, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_SAMSUNG_22UF, { pinNumbers: ["2"] }),
    ],
    evidence: EV_SAMSUNG_22UF,
  },
];

export const PASSIVE_INDUCTOR_CANDIDATES: BlockCandidate[] = [
  {
    lcsc: "C84608",
    mpn: "SWPA5040S100MT",
    manufacturer: "Sunlord",
    packages: ["SMD,5x5mm"],
    state: "seed",
    specSource: "datasheet_cited",
    profileId: "ind_5040_10uh",
    assemblyTier: "extended",
    inductorSpec: { inductanceUh: 10, saturationCurrentMa: 2350, dcrMohm: 83 },
    capabilities: ["power_inductor", "uh_10", "buck_inductor"],
    selectors: [
      sel("p1", ["1"], "passive", EV_SUNLORD_5040, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_SUNLORD_5040, { pinNumbers: ["2"] }),
    ],
    evidence: EV_SUNLORD_5040,
  },
  {
    lcsc: "C38117",
    mpn: "SWPA4030S100MT",
    manufacturer: "Sunlord",
    packages: ["SMD,4x4mm"],
    state: "seed",
    specSource: "datasheet_cited",
    profileId: "ind_4030_10uh",
    assemblyTier: "extended",
    inductorSpec: { inductanceUh: 10, saturationCurrentMa: 2400, dcrMohm: 130 },
    capabilities: ["power_inductor", "uh_10", "buck_inductor"],
    selectors: [
      sel("p1", ["1"], "passive", EV_SUNLORD_4030, { pinNumbers: ["1"] }),
      sel("p2", ["2"], "passive", EV_SUNLORD_4030, { pinNumbers: ["2"] }),
    ],
    evidence: EV_SUNLORD_4030,
  },
];

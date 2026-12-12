/**
 * @veriboard/block-library/support
 * Reusable support-circuit rules (decoupling, CC Rd pull-downs, I2C pull-ups, LED limiting,
 * MCU NRST filtering, BOOT0 pull-down, and Buck external passives).
 */

import type { EvidenceRef } from "../../contract-ir/src/index.ts";
import type { SupportRule } from "./types.ts";

const EV_USBC_RD: EvidenceRef = {
  sourceType: "datasheet",
  documentId: "USB-Type-C-Cable-and-Connector-Spec-R2.4",
  page: 171,
  sectionOrTable: "Section 4.5.1.2.1 & Table 4-25 (Sink Rd)",
  quoteOrFormula: "Sink terminates CC1 and CC2 independently via Rd = 5.1kohm +/-10% to GND.",
};

const EV_LDO_CAP: EvidenceRef = {
  sourceType: "datasheet",
  documentId: "AMS1117-3.3-Datasheet-Rev2013",
  page: 4,
  sectionOrTable: "Stability & Output Capacitance",
  quoteOrFormula: "Input/output 10uF 25V X5R MLCC provides effective capacitance >= 4.7uF at 3.3V bias.",
};

const EV_DECOUPLE_100NF: EvidenceRef = {
  sourceType: "datasheet",
  documentId: "ST-AN5096-Getting-Started-with-STM32G0-Hardware",
  page: 11,
  sectionOrTable: "Section 2.2 (Power Supply Decoupling)",
  quoteOrFormula: "Each IC power input pin requires a dedicated local 100nF X7R decoupling capacitor to GND <= 3.0mm.",
};

const EV_MCU_NRST: EvidenceRef = {
  sourceType: "datasheet",
  documentId: "ST-STM32G030x6-DS12991-Rev4",
  page: 28,
  sectionOrTable: "Table 12 & AN5096 Sec 2.3 (NRST)",
  quoteOrFormula: "External 100nF ceramic capacitor on NRST to GND filters parasitic reset pulses.",
};

const EV_MCU_BOOT0: EvidenceRef = {
  sourceType: "datasheet",
  documentId: "ST-AN5096-Getting-Started-with-STM32G0-Hardware",
  page: 16,
  sectionOrTable: "Section 3.1 (Boot Configuration)",
  quoteOrFormula: "10kohm pull-down on BOOT0/SWCLK selects Main Flash boot while permitting SWD clock drive.",
};

const EV_I2C_PULLUP: EvidenceRef = {
  sourceType: "datasheet",
  documentId: "NXP-UM10204-I2C-Bus-Specification",
  page: 55,
  sectionOrTable: "Section 7.1 (Pull-up Resistor Sizing)",
  quoteOrFormula: "Rp_min = (Vpu - Vol_max) / Iol; Rp_max = tr_max / (0.8473 * Cbus).",
};

const EV_LED_LIMIT: EvidenceRef = {
  sourceType: "vemre_formula",
  documentId: "LED-Current-Limiting-Rule",
  sectionOrTable: "Series Resistor Sizing",
  quoteOrFormula: "R_led = (V_drive - V_f) / I_target, constrained within safe GPIO/rail current limits.",
};

const EV_BUCK_REF: EvidenceRef = {
  sourceType: "datasheet",
  documentId: "Buck-Converter-Reference-Topology",
  sectionOrTable: "External LC & Feedback Network (pending per-part datasheet entry in Step 3)",
  quoteOrFormula: "Step-down converter requires input/output bulk capacitors, power inductor, feedback divider, and bootstrap capacitor.",
};

export const USBC_SUPPORT_RULES: SupportRule[] = [
  {
    id: "usbc_cc1_rd",
    kind: "pulldown",
    ports: ["cc1", "gnd"],
    value: 5100,
    unit: "ohm",
    perPin: false,
    candidateIds: ["C23186"],
    evidence: [EV_USBC_RD],
  },
  {
    id: "usbc_cc2_rd",
    kind: "pulldown",
    ports: ["cc2", "gnd"],
    value: 5100,
    unit: "ohm",
    perPin: false,
    candidateIds: ["C23186"],
    evidence: [EV_USBC_RD],
  },
];

export const LDO_SUPPORT_RULES: SupportRule[] = [
  {
    id: "ldo_input_bulk",
    kind: "bulk",
    ports: ["vin", "gnd"],
    value: 10,
    unit: "uF",
    perPin: false,
    maxDistanceMm: 6.0,
    candidateIds: ["C2980800"],
    evidence: [EV_LDO_CAP],
  },
  {
    id: "ldo_output_bulk",
    kind: "bulk",
    ports: ["vout", "gnd"],
    value: 10,
    unit: "uF",
    perPin: false,
    maxDistanceMm: 6.0,
    candidateIds: ["C2980800"],
    evidence: [EV_LDO_CAP],
  },
];

export const BUCK_SUPPORT_RULES: SupportRule[] = [
  {
    id: "buck_input_bulk",
    kind: "bulk",
    ports: ["vin", "gnd"],
    value: 10,
    unit: "uF",
    perPin: false,
    maxDistanceMm: 5.0,
    candidateIds: ["C2980800", "C45783"],
    evidence: [EV_BUCK_REF],
  },
  {
    id: "buck_input_hf_decouple",
    kind: "decouple",
    ports: ["vin", "gnd"],
    value: 0.1,
    unit: "uF",
    perPin: true,
    maxDistanceMm: 3.0,
    candidateIds: ["C14663"],
    evidence: [EV_DECOUPLE_100NF],
  },
  {
    id: "buck_output_bulk",
    kind: "bulk",
    ports: ["vout", "gnd"],
    value: 22,
    unit: "uF",
    perPin: false,
    maxDistanceMm: 6.0,
    candidateIds: ["C45783", "C2980800"],
    evidence: [EV_BUCK_REF],
  },
  {
    id: "buck_bootstrap_cap",
    kind: "bootstrap",
    ports: ["boot", "sw"],
    value: 0.1,
    unit: "uF",
    perPin: false,
    maxDistanceMm: 4.0,
    candidateIds: ["C14663"],
    evidence: [EV_BUCK_REF],
  },
  {
    id: "buck_feedback_divider",
    kind: "feedback",
    ports: ["fb", "vout", "gnd"],
    calculator: "buck_fb_divider",
    perPin: false,
    candidateIds: ["C25804", "C23058", "C14890", "C23186", "C22843", "C21190"],
    evidence: [EV_BUCK_REF],
  },
  {
    id: "buck_inductor",
    kind: "inductor",
    ports: ["sw", "vout"],
    calculator: "buck_inductor_sizing",
    perPin: false,
    candidateIds: ["C84608", "C38117"],
    evidence: [EV_BUCK_REF],
  },
];

export const USB_UART_SUPPORT_RULES: SupportRule[] = [
  {
    id: "usb_uart_vcc_decouple",
    kind: "decouple",
    ports: ["vcc", "gnd"],
    value: 0.1,
    unit: "uF",
    perPin: true,
    maxDistanceMm: 2.5,
    candidateIds: ["C14663"],
    evidence: [EV_DECOUPLE_100NF],
  },
  {
    id: "usb_uart_v3_decouple",
    kind: "decouple",
    ports: ["v3", "gnd"],
    value: 0.1,
    unit: "uF",
    perPin: true,
    maxDistanceMm: 2.5,
    candidateIds: ["C14663"],
    evidence: [EV_DECOUPLE_100NF],
  },
];

export const MCU_SUPPORT_RULES: SupportRule[] = [
  {
    id: "mcu_vdd_decouple",
    kind: "decouple",
    ports: ["vdd", "gnd"],
    value: 0.1,
    unit: "uF",
    perPin: true,
    maxDistanceMm: 2.5,
    candidateIds: ["C14663"],
    evidence: [EV_DECOUPLE_100NF],
  },
  {
    id: "mcu_nrst_filter",
    kind: "filter",
    ports: ["nrst", "gnd"],
    value: 0.1,
    unit: "uF",
    perPin: false,
    maxDistanceMm: 5.0,
    candidateIds: ["C14663"],
    evidence: [EV_MCU_NRST],
  },
  {
    id: "mcu_boot0_pulldown",
    kind: "pulldown",
    ports: ["boot0", "gnd"],
    value: 10000,
    unit: "ohm",
    perPin: false,
    candidateIds: ["C25804"],
    condition: { requiresBoot0Pull: true },
    evidence: [EV_MCU_BOOT0],
  },
];

export const LED_SUPPORT_RULES: SupportRule[] = [
  {
    id: "led_current_limit",
    kind: "current_limit",
    ports: ["drive", "anode"],
    value: 1000,
    unit: "ohm",
    calculator: "led_series_resistor",
    perPin: false,
    candidateIds: ["C21190", "C22843"],
    evidence: [EV_LED_LIMIT],
  },
];

export const SENSOR_SUPPORT_RULES: SupportRule[] = [
  {
    id: "sensor_vdd_decouple",
    kind: "decouple",
    ports: ["vdd", "gnd"],
    value: 0.1,
    unit: "uF",
    perPin: true,
    maxDistanceMm: 2.5,
    candidateIds: ["C14663"],
    evidence: [EV_DECOUPLE_100NF],
  },
];

export const I2C_PULLUP_SUPPORT_RULES: SupportRule[] = [
  {
    id: "i2c_scl_pullup",
    kind: "pullup",
    ports: ["scl", "vpu"],
    value: 1500,
    unit: "ohm",
    calculator: "i2c_pullup_rc",
    perPin: false,
    candidateIds: ["C22843", "C23186", "C25804"],
    evidence: [EV_I2C_PULLUP],
  },
  {
    id: "i2c_sda_pullup",
    kind: "pullup",
    ports: ["sda", "vpu"],
    value: 1500,
    unit: "ohm",
    calculator: "i2c_pullup_rc",
    perPin: false,
    candidateIds: ["C22843", "C23186", "C25804"],
    evidence: [EV_I2C_PULLUP],
  },
];

export const DECOUPLING_SUPPORT_RULES: SupportRule[] = [
  {
    id: "generic_decoupling_cap",
    kind: "decouple",
    ports: ["rail", "gnd"],
    value: 0.1,
    unit: "uF",
    perPin: true,
    maxDistanceMm: 2.5,
    candidateIds: ["C14663"],
    evidence: [EV_DECOUPLE_100NF],
  },
];

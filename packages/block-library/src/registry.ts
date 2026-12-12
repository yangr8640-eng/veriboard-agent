/**
 * @veriboard/block-library/registry
 * Registry of 13 reusable, topology-aware functional blocks.
 */

import {
  BUCK_CANDIDATES,
  HEADER_4P_CANDIDATES,
  HEADER_UART_CANDIDATES,
  I2C_SENSOR_CANDIDATES,
  LDO_CANDIDATES,
  LED_CANDIDATES,
  MCU_CANDIDATES,
  PASSIVE_CAPACITOR_CANDIDATES,
  PASSIVE_INDUCTOR_CANDIDATES,
  PASSIVE_RESISTOR_CANDIDATES,
  USB_C_SINK_CANDIDATES,
  USB_ESD_CANDIDATES,
  USB_UART_CANDIDATES,
} from "./profiles.ts";
import {
  BUCK_SUPPORT_RULES,
  DECOUPLING_SUPPORT_RULES,
  I2C_PULLUP_SUPPORT_RULES,
  LDO_SUPPORT_RULES,
  LED_SUPPORT_RULES,
  MCU_SUPPORT_RULES,
  SENSOR_SUPPORT_RULES,
  USBC_SUPPORT_RULES,
  USB_UART_SUPPORT_RULES,
} from "./support.ts";
import type { BlockId, FunctionalBlock } from "./types.ts";

export const DC_INPUT_PINOUT_TOKENS = ["VIN", "GND", "NC"] as const;
export const UART_HEADER_PINOUT_TOKENS = ["GND", "TXD", "RXD", "VREF", "NC"] as const;

export const FUNCTIONAL_BLOCKS: readonly FunctionalBlock[] = [
  {
    id: "usb_c_sink",
    version: "1.0.0",
    title: "USB Type-C 5V Power & USB2.0 Data Sink",
    families: ["usb_sensor", "standalone"],
    role: "usb_c_receptacle",
    ports: [
      { name: "vbus", role: "power_out", electrical: "power_out", required: true, voltageRangeV: [4.5, 5.5], multiplicity: "all" },
      { name: "gnd", role: "gnd", electrical: "gnd", required: true, multiplicity: "all" },
      { name: "cc1", role: "analog", electrical: "analog", required: true },
      { name: "cc2", role: "analog", electrical: "analog", required: true },
      { name: "dp", role: "diff_p", electrical: "diff_p", required: false, busGroup: "usb2", multiplicity: "all" },
      { name: "dn", role: "diff_n", electrical: "diff_n", required: false, busGroup: "usb2", multiplicity: "all" },
    ],
    parameters: {
      dataEnabled: { type: "boolean", default: true, required: true },
      maxCurrentMa: { type: "number", default: 500, min: 100, max: 3000, unit: "mA", required: false },
    },
    candidates: USB_C_SINK_CANDIDATES,
    selection: {
      currentMarginPct: 20,
      vinMarginV: 0,
      junctionMarginC: 5,
      preferBasic: false,
      requireBasic: false,
    },
    support: USBC_SUPPORT_RULES,
    requires: [],
    conflicts: ["dc_input"],
    placement: { zone: "entry", edge: "required" },
  },
  {
    id: "usb_esd",
    version: "1.0.0",
    title: "USB 2.0 D+/D- Low-Capacitance ESD Protection",
    families: ["usb_sensor", "standalone"],
    role: "esd_diode",
    ports: [
      { name: "dp", role: "diff_p", electrical: "diff_p", required: true, busGroup: "usb2" },
      { name: "dm", role: "diff_n", electrical: "diff_n", required: true, busGroup: "usb2" },
      { name: "gnd", role: "gnd", electrical: "gnd", required: true },
      { name: "vbus", role: "power_in", electrical: "power_in", required: false, voltageRangeV: [4.5, 5.5] },
    ],
    parameters: {
      channels: { type: "number", default: 2, min: 2, max: 2, required: false },
    },
    candidates: USB_ESD_CANDIDATES,
    selection: {
      currentMarginPct: 0,
      vinMarginV: 0.25,
      junctionMarginC: 5,
      preferBasic: false,
      requireBasic: false,
    },
    support: [],
    requires: ["usb_c_sink"],
    conflicts: [],
    placement: { zone: "protection", nearPorts: ["dp", "dm"] },
  },
  {
    id: "ldo",
    version: "1.0.0",
    title: "Linear Low-Dropout Voltage Regulator",
    families: ["usb_sensor", "industrial", "standalone"],
    role: "ldo",
    ports: [
      { name: "vin", role: "power_in", electrical: "power_in", required: true, voltageRangeV: [3.8, 12.0] },
      { name: "vout", role: "power_out", electrical: "power_out", required: true, voltageRangeV: [3.2, 3.4], multiplicity: "all" },
      { name: "gnd", role: "gnd", electrical: "gnd", required: true },
      { name: "en", role: "gpio", electrical: "digital_in", required: false },
    ],
    parameters: {
      voutV: { type: "number", default: 3.3, choices: [3.3], unit: "V", required: true },
      peakCurrentMa: { type: "number", default: 250, min: 10, max: 1000, unit: "mA", required: false },
      continuousCurrentMa: { type: "number", default: 150, min: 5, max: 800, unit: "mA", required: false },
    },
    candidates: LDO_CANDIDATES,
    selection: {
      minOutputMa: 250,
      currentMarginPct: 20,
      vinMarginV: 0.5,
      maxDropoutV: 1.2,
      junctionMarginC: 5,
      preferBasic: true,
      requireBasic: false,
    },
    support: LDO_SUPPORT_RULES,
    requires: [],
    conflicts: [],
    placement: { zone: "power" },
  },
  {
    id: "buck",
    version: "1.0.0",
    title: "Wide-Input Synchronous/Asynchronous Step-Down Converter",
    families: ["industrial"],
    role: "dcdc",
    ports: [
      { name: "vin", role: "power_in", electrical: "power_in", required: true, voltageRangeV: [6.0, 28.0] },
      { name: "vout", role: "power_out", electrical: "power_out", required: true, voltageRangeV: [3.2, 5.2] },
      { name: "sw", role: "power_out", electrical: "power_out", required: true },
      { name: "fb", role: "analog", electrical: "analog", required: true },
      { name: "boot", role: "analog", electrical: "analog", required: false },
      { name: "en", role: "gpio", electrical: "digital_in", required: false },
      { name: "gnd", role: "gnd", electrical: "gnd", required: true, multiplicity: "all" },
    ],
    parameters: {
      voutV: { type: "number", default: 3.3, choices: [3.3, 5.0], unit: "V", required: true },
      peakCurrentMa: { type: "number", default: 500, min: 50, max: 3000, unit: "mA", required: false },
      continuousCurrentMa: { type: "number", default: 300, min: 20, max: 2000, unit: "mA", required: false },
    },
    candidates: BUCK_CANDIDATES,
    selection: {
      minOutputMa: 500,
      currentMarginPct: 20,
      vinMarginV: 2.0,
      junctionMarginC: 5,
      preferBasic: false,
      requireBasic: false,
    },
    support: BUCK_SUPPORT_RULES,
    requires: ["dc_input"],
    conflicts: [],
    placement: { zone: "power" },
  },
  {
    id: "usb_uart",
    version: "1.0.0",
    title: "USB 2.0 Full-Speed to UART Bridge",
    families: ["usb_sensor", "standalone"],
    role: "usb_uart_bridge",
    ports: [
      { name: "vcc", role: "power_in", electrical: "power_in", required: true, voltageRangeV: [3.0, 3.6] },
      { name: "v3", role: "power_in", electrical: "power_in", required: true, voltageRangeV: [3.0, 3.6] },
      { name: "gnd", role: "gnd", electrical: "gnd", required: true },
      { name: "usb_dp", role: "diff_p", electrical: "diff_p", required: true, busGroup: "usb2" },
      { name: "usb_dm", role: "diff_n", electrical: "diff_n", required: true, busGroup: "usb2" },
      { name: "txd", role: "bus", electrical: "digital_out", required: true, busGroup: "uart" },
      { name: "rxd", role: "bus", electrical: "digital_in", required: true, busGroup: "uart" },
    ],
    parameters: {
      ioVoltageV: { type: "number", default: 3.3, choices: [3.3], unit: "V", required: true },
      baudRate: { type: "number", default: 115200, min: 9600, max: 2000000, unit: "bps", required: false },
    },
    candidates: USB_UART_CANDIDATES,
    selection: {
      currentMarginPct: 20,
      vinMarginV: 0.2,
      junctionMarginC: 5,
      preferBasic: false,
      requireBasic: false,
    },
    support: USB_UART_SUPPORT_RULES,
    requires: ["usb_c_sink", "usb_esd"],
    conflicts: [],
    placement: { zone: "bridge", nearPorts: ["usb_dp", "usb_dm"] },
  },
  {
    id: "mcu_min",
    version: "1.0.0",
    title: "Microcontroller Minimum System",
    families: ["usb_sensor", "industrial"],
    role: "mcu",
    ports: [
      { name: "vdd", role: "power_in", electrical: "power_in", required: true, voltageRangeV: [2.0, 3.6], multiplicity: "all" },
      { name: "gnd", role: "gnd", electrical: "gnd", required: true, multiplicity: "all" },
      { name: "nrst", role: "gpio", electrical: "digital_in", required: true },
      { name: "boot0", role: "gpio", electrical: "digital_in", required: false },
      { name: "swdio", role: "bus", electrical: "digital_bidir", required: false, busGroup: "swd" },
      { name: "swclk", role: "bus", electrical: "digital_in", required: false, busGroup: "swd" },
      { name: "i2c_scl", role: "bus", electrical: "open_drain", required: false, busGroup: "i2c" },
      { name: "i2c_sda", role: "bus", electrical: "open_drain", required: false, busGroup: "i2c" },
      { name: "uart_tx", role: "bus", electrical: "digital_out", required: false, busGroup: "uart" },
      { name: "uart_rx", role: "bus", electrical: "digital_in", required: false, busGroup: "uart" },
      { name: "gpio_led", role: "gpio", electrical: "digital_out", required: false },
    ],
    parameters: {
      requiresBoot0Pull: { type: "boolean", default: true, required: false },
      requiresSwdHeader: { type: "boolean", default: true, required: false },
    },
    candidates: MCU_CANDIDATES,
    selection: {
      currentMarginPct: 20,
      vinMarginV: 0.2,
      junctionMarginC: 5,
      preferBasic: false,
      requireBasic: false,
    },
    support: MCU_SUPPORT_RULES,
    requires: [],
    conflicts: [],
    placement: { zone: "compute" },
  },
  {
    id: "swd",
    version: "1.0.0",
    title: "4-Pin 2.54mm ARM SWD Debug Header",
    families: ["usb_sensor", "industrial"],
    role: "header",
    ports: [
      { name: "vref", role: "power_in", electrical: "power_in", required: true, voltageRangeV: [1.8, 3.6] },
      { name: "swdio", role: "bus", electrical: "digital_bidir", required: true, busGroup: "swd" },
      { name: "swclk", role: "bus", electrical: "digital_in", required: true, busGroup: "swd" },
      { name: "gnd", role: "gnd", electrical: "gnd", required: true },
    ],
    parameters: {
      pitchMm: { type: "number", default: 2.54, choices: [2.54], unit: "mm", required: false },
    },
    candidates: HEADER_4P_CANDIDATES,
    selection: {
      currentMarginPct: 0,
      vinMarginV: 0,
      junctionMarginC: 5,
      preferBasic: false,
      requireBasic: false,
    },
    support: [],
    requires: ["mcu_min"],
    conflicts: [],
    placement: { zone: "debug", edge: "preferred" },
  },
  {
    id: "led",
    version: "1.0.0",
    title: "Status or Power Indicator LED with Current Limiting",
    families: ["usb_sensor", "industrial", "standalone"],
    role: "led",
    ports: [
      { name: "drive", role: "gpio", electrical: "passive", required: true },
      { name: "anode", role: "passive", electrical: "passive", required: true },
      { name: "gnd", role: "gnd", electrical: "gnd", required: true },
    ],
    parameters: {
      driveMode: { type: "string", default: "gpio", choices: ["gpio", "rail"], required: true },
      color: { type: "string", default: "green", choices: ["green", "red"], required: false },
      resistorOhms: { type: "number", default: 1000, min: 220, max: 10000, unit: "ohm", required: false },
    },
    candidates: LED_CANDIDATES,
    selection: {
      currentMarginPct: 0,
      vinMarginV: 0,
      junctionMarginC: 5,
      preferBasic: true,
      requireBasic: false,
    },
    support: LED_SUPPORT_RULES,
    requires: [],
    conflicts: [],
    placement: { zone: "debug" },
  },
  {
    id: "i2c_sensor",
    version: "1.0.0",
    title: "I2C Environmental Sensor",
    families: ["usb_sensor", "industrial"],
    role: "sensor",
    ports: [
      { name: "vdd", role: "power_in", electrical: "power_in", required: true, voltageRangeV: [1.8, 3.6], multiplicity: "all" },
      { name: "gnd", role: "gnd", electrical: "gnd", required: true, multiplicity: "all" },
      { name: "scl", role: "bus", electrical: "open_drain", required: true, busGroup: "i2c" },
      { name: "sda", role: "bus", electrical: "open_drain", required: true, busGroup: "i2c" },
    ],
    parameters: {
      i2cSpeedHz: { type: "number", default: 400000, choices: [100000, 400000], unit: "Hz", required: false },
      requiresHumidity: { type: "boolean", default: true, required: false },
    },
    candidates: I2C_SENSOR_CANDIDATES,
    selection: {
      currentMarginPct: 20,
      vinMarginV: 0.2,
      junctionMarginC: 5,
      preferBasic: false,
      requireBasic: false,
    },
    support: SENSOR_SUPPORT_RULES,
    requires: ["mcu_min", "i2c_pullup"],
    conflicts: [],
    placement: { zone: "peripheral", avoidHeat: true },
  },
  {
    id: "dc_input",
    version: "1.0.0",
    title: "Wide-Voltage DC Power Input Header",
    families: ["industrial"],
    role: "header",
    ports: [
      { name: "vin", role: "power_out", electrical: "power_out", required: true, voltageRangeV: [6.0, 28.0], multiplicity: "all" },
      { name: "gnd", role: "gnd", electrical: "gnd", required: true, multiplicity: "all" },
    ],
    parameters: {
      nominalVoltageV: { type: "number", default: 12, min: 6, max: 24, unit: "V", required: true },
      pinout: { type: "string", default: "VIN,VIN,GND,GND", required: false },
    },
    candidates: HEADER_4P_CANDIDATES,
    selection: {
      currentMarginPct: 20,
      vinMarginV: 0,
      junctionMarginC: 5,
      preferBasic: false,
      requireBasic: false,
    },
    support: [],
    requires: [],
    conflicts: ["usb_c_sink"],
    placement: { zone: "entry", edge: "required" },
  },
  {
    id: "uart_header",
    version: "1.0.0",
    title: "External TTL UART Interface Header",
    families: ["standalone"],
    role: "header",
    ports: [
      { name: "txd", role: "bus", electrical: "digital_out", required: true, busGroup: "uart" },
      { name: "rxd", role: "bus", electrical: "digital_in", required: true, busGroup: "uart" },
      { name: "gnd", role: "gnd", electrical: "gnd", required: true },
      { name: "vref", role: "power_out", electrical: "power_out", required: false, voltageRangeV: [3.0, 3.6] },
    ],
    parameters: {
      exposeVref: { type: "boolean", default: true, required: true },
      pitchMm: { type: "number", default: 2.54, choices: [2.54], unit: "mm", required: false },
      pinout: { type: "string", default: "GND,TXD,RXD,VREF", required: false },
    },
    candidates: HEADER_UART_CANDIDATES,
    selection: {
      currentMarginPct: 0,
      vinMarginV: 0,
      junctionMarginC: 5,
      preferBasic: false,
      requireBasic: false,
    },
    support: [],
    requires: ["usb_uart"],
    conflicts: ["mcu_min"],
    placement: { zone: "debug", edge: "preferred" },
  },
  {
    id: "i2c_pullup",
    version: "1.0.0",
    title: "I2C Bus Pull-Up Resistor Network",
    families: ["usb_sensor", "industrial"],
    role: "resistor",
    ports: [
      { name: "scl", role: "bus", electrical: "open_drain", required: true, busGroup: "i2c" },
      { name: "sda", role: "bus", electrical: "open_drain", required: true, busGroup: "i2c" },
      { name: "vpu", role: "power_in", electrical: "power_in", required: true, voltageRangeV: [1.8, 3.6] },
    ],
    parameters: {
      speedHz: { type: "number", default: 400000, choices: [100000, 400000], unit: "Hz", required: false },
      estimatedBusCapPf: { type: "number", default: 120, min: 20, max: 400, unit: "pF", required: false },
    },
    candidates: PASSIVE_RESISTOR_CANDIDATES,
    selection: {
      currentMarginPct: 0,
      vinMarginV: 0,
      junctionMarginC: 5,
      preferBasic: true,
      requireBasic: false,
    },
    support: I2C_PULLUP_SUPPORT_RULES,
    requires: [],
    conflicts: [],
    placement: { zone: "peripheral" },
  },
  {
    id: "decoupling",
    version: "1.0.0",
    title: "Local High-Frequency Power Decoupling Capacitor",
    families: ["usb_sensor", "industrial", "standalone"],
    role: "capacitor",
    ports: [
      { name: "rail", role: "power_in", electrical: "power_in", required: true },
      { name: "gnd", role: "gnd", electrical: "gnd", required: true },
    ],
    parameters: {
      nominalUf: { type: "number", default: 0.1, min: 0.01, max: 2.2, unit: "uF", required: false },
      maxDistanceMm: { type: "number", default: 2.5, min: 1.0, max: 3.0, unit: "mm", required: false },
    },
    candidates: PASSIVE_CAPACITOR_CANDIDATES,
    selection: {
      currentMarginPct: 0,
      vinMarginV: 0,
      junctionMarginC: 5,
      preferBasic: true,
      requireBasic: false,
    },
    support: DECOUPLING_SUPPORT_RULES,
    requires: [],
    conflicts: [],
    placement: { zone: "power" },
  },
];

export const FUNCTIONAL_BLOCK_MAP: ReadonlyMap<BlockId, FunctionalBlock> = new Map(
  FUNCTIONAL_BLOCKS.map((b) => [b.id, b])
);

export function getFunctionalBlock(id: BlockId): FunctionalBlock {
  const block = FUNCTIONAL_BLOCK_MAP.get(id);
  if (!block) {
    throw new Error(`Unknown functional block id: ${id}`);
  }
  return block;
}

export function listAllUniqueCandidates() {
  const byLcsc = new Map<string, { blockIds: BlockId[]; candidate: FunctionalBlock["candidates"][number] }>();
  for (const block of FUNCTIONAL_BLOCKS) {
    for (const cand of block.candidates) {
      const existing = byLcsc.get(cand.lcsc);
      if (existing) {
        if (!existing.blockIds.includes(block.id)) {
          existing.blockIds.push(block.id);
        }
      } else {
        byLcsc.set(cand.lcsc, { blockIds: [block.id], candidate: cand });
      }
    }
  }
  for (const ind of PASSIVE_INDUCTOR_CANDIDATES) {
    if (!byLcsc.has(ind.lcsc)) {
      byLcsc.set(ind.lcsc, { blockIds: ["buck"], candidate: ind });
    }
  }
  return [...byLcsc.values()];
}

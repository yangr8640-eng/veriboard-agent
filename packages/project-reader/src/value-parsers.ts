/**
 * @veriboard/project-reader/value-parsers
 * Hardware engineering value & role inference utilities (resistors, capacitors, regulators, USB-C, MCU, I2C/UART).
 */

import type {
  CapacitorElectricalSpec,
  ComponentRole,
  PinElectricalType,
  ResistorElectricalSpec,
} from "../../contract-ir/src/index.ts";

export function parseResistanceOhms(text: string): number | undefined {
  const cleaned = text.trim().replace(/\s+/g, "");
  if (!cleaned) return undefined;

  // Match forms like 5.1k, 5.1kΩ, 5K1, 4R7, 100R, 100Ω, 1M, 4700ohm
  const rMidMatch = /^(\d+)([rRkKmM])(\d+)$/.exec(cleaned);
  if (rMidMatch) {
    const whole = Number(rMidMatch[1]);
    const unit = rMidMatch[2]!.toLowerCase();
    const frac = Number(`0.${rMidMatch[3]}`);
    const mult = unit === "k" ? 1e3 : unit === "m" ? 1e6 : 1;
    return (whole + frac) * mult;
  }

  const stdMatch = /^(\d+(?:\.\d+)?)([kKmMrR]?)(?:[Ωω]|ohm|OHM|ohms)?$/.exec(cleaned);
  if (stdMatch) {
    // Guard against capacitor strings without F if purely digits without R/Ω context; caller checks role
    const val = Number(stdMatch[1]);
    const suffix = (stdMatch[2] ?? "").toLowerCase();
    const mult = suffix === "k" ? 1e3 : suffix === "m" ? 1e6 : 1;
    return val * mult;
  }
  return undefined;
}

export function parseCapacitanceUf(text: string): CapacitorElectricalSpec | undefined {
  const upper = text.toUpperCase();
  const capMatch = /(\d+(?:\.\d+)?)\s*(PF|NF|UF|ΜF|MF)/.exec(upper);
  if (!capMatch) return undefined;

  const num = Number(capMatch[1]);
  const unit = capMatch[2]!;
  let nominalUf = num;
  if (unit === "PF") nominalUf = num * 1e-6;
  else if (unit === "NF") nominalUf = num * 1e-3;
  else if (unit === "MF") nominalUf = num * 1e3;

  const voltMatch = /(\d+(?:\.\d+)?)\s*V\b/.exec(upper);
  const ratedVoltageV = voltMatch ? Number(voltMatch[1]) : 16;

  let dielectric: CapacitorElectricalSpec["dielectric"] = "X7R";
  if (upper.includes("C0G") || upper.includes("NP0")) dielectric = "C0G";
  else if (upper.includes("X7R")) dielectric = "X7R";
  else if (upper.includes("X5R")) dielectric = "X5R";
  else if (upper.includes("Y5V")) dielectric = "Y5V";
  else if (upper.includes("TANT")) dielectric = "Tantalum";
  else if (upper.includes("ELEC") || upper.includes("ALUM")) dielectric = "Aluminum";

  return {
    nominalUf,
    ratedVoltageV,
    dielectric,
  };
}

export function inferComponentRole(designator: string, mpnOrValue: string): ComponentRole {
  const des = designator.toUpperCase();
  const text = mpnOrValue.toUpperCase();

  if (/^R\d+/.test(des)) return "resistor";
  if (/^C\d+/.test(des)) return "capacitor";
  if (/^L\d+/.test(des)) return "inductor";
  if (
    text.includes("USBLC6") ||
    text.includes("SRV05") ||
    text.includes("ESD5V") ||
    text.includes("TPD2E") ||
    text.includes("PESD")
  ) {
    return "esd_diode";
  }
  if (/^(LED|D)\d+/.test(des)) {
    if (text.includes("ESD") || text.includes("TVS")) return "esd_diode";
    return "led";
  }
  if (/^(Y|X)\d+/.test(des)) return "crystal";
  if (text.includes("TYPE-C") || text.includes("USB-C") || text.includes("TYPEC") || /^USB/.test(des)) {
    return "usb_c_receptacle";
  }
  if (/^(J|P|H|CN)\d+/.test(des)) return "header";
  if (
    text.includes("AMS1117") ||
    text.includes("ME6211") ||
    text.includes("AP2112") ||
    text.includes("LP38692") ||
    text.includes("XC6206") ||
    text.includes("HT7333") ||
    text.includes("TLV1117") ||
    text.includes("TLV7") ||
    text.includes("RT9013") ||
    text.includes("LDO")
  ) {
    return "ldo";
  }
  if (text.includes("TPS54") || text.includes("MP1584") || text.includes("MP23") || text.includes("BUCK")) {
    return "dcdc";
  }
  if (text.includes("CH340") || text.includes("CP210") || text.includes("FT232")) {
    return "usb_uart_bridge";
  }
  if (
    text.includes("SHT4") ||
    text.includes("SHT3") ||
    text.includes("BME280") ||
    text.includes("ICM-42688") ||
    text.includes("MPU6050") ||
    text.includes("AHT20")
  ) {
    return "sensor";
  }
  if (
    text.includes("STM32") ||
    text.includes("CH32V") ||
    text.includes("ESP32") ||
    text.includes("GD32") ||
    text.includes("RP2040")
  ) {
    return "mcu";
  }
  return "other";
}

export function inferPinElectricalType(pinName: string, role: ComponentRole): PinElectricalType {
  const p = pinName.toUpperCase().trim();
  if (p === "GND" || p === "VSS" || p === "VSSA" || p === "EPAD" || p === "PGND" || p.startsWith("GND")) {
    return "gnd";
  }
  if (role === "ldo" || role === "dcdc") {
    if (p.includes("OUT") || p === "VO" || p === "VOUT") return "power_out";
    if (p.includes("IN") || p === "VI" || p === "VIN") return "power_in";
  }
  if (role === "usb_c_receptacle" && (p === "VBUS" || p.startsWith("VBUS"))) {
    return "power_out";
  }
  if (
    p === "VCC" ||
    p === "VDD" ||
    p === "VDDA" ||
    p.startsWith("VDD") ||
    p.startsWith("VCC") ||
    p === "3V3" ||
    p === "5V" ||
    p === "VIN" ||
    p === "VBAT"
  ) {
    return "power_in";
  }
  if (p.includes("SDA") || p.includes("SCL")) return "open_drain";
  if (p === "DP" || p === "D+" || p.endsWith("_DP")) return "diff_p";
  if (p === "DM" || p === "D-" || p.endsWith("_DM")) return "diff_n";
  if (p === "TX" || p === "TXD" || p.endsWith("_TX") || p.endsWith("TXD")) return "digital_out";
  if (p === "RX" || p === "RXD" || p.endsWith("_RX") || p.endsWith("RXD")) return "digital_in";
  if (role === "resistor" || role === "capacitor" || role === "inductor" || role === "led") {
    return "passive";
  }
  if (p === "NC") return "nc";
  return "digital_bidir";
}

export function inferResistorSpec(role: ComponentRole, valueText: string): ResistorElectricalSpec | undefined {
  if (role !== "resistor") return undefined;
  const ohms = parseResistanceOhms(valueText);
  if (ohms === undefined || Number.isNaN(ohms)) return undefined;
  return { resistanceOhms: ohms };
}

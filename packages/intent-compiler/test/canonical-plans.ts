import { createHash } from "node:crypto";
import type { HardwareContractDocument } from "../../contract-ir/src/index.ts";
import { canonicalJsonStringify } from "../../llm-gateway/src/index.ts";
import type { BoardPlan, PlanBlock } from "../../planner/src/types.ts";

/**
 * Computes a designator-independent canonical electrical graph digest of a synthesis contract:
 * represents every component by (role, lcsc, sorted pinNumber->netName pairs) so shuffling
 * `plan.blocks` or renaming designators produces the exact same SHA-256 digest.
 */
export function canonicalElectricalGraphDigest(contract: HardwareContractDocument): string {
  const nodes = contract.components
    .map((c) => ({
      role: c.role,
      lcsc: c.lcscPartNumber.required ?? "",
      pins: c.pins
        .filter((p) => p.electricalType !== "nc" && p.connectedNet.required)
        .map((p) => `${p.pinNumber}:${p.connectedNet.required}`)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    }))
    .sort((a, b) => {
      const ka = `${a.role}|${a.lcsc}|${a.pins.join(",")}`;
      const kb = `${b.role}|${b.lcsc}|${b.pins.join(",")}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });

  const rails = contract.powerRails
    .map((r) => `${r.netName}:${r.nominalVoltageV}V`)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const ifaces = contract.interfaces
    .map((i) => ({
      protocol: i.protocol,
      nets: i.nets,
      speedHz: i.parameters.speedHz ?? null,
    }))
    .sort((a, b) => (a.protocol < b.protocol ? -1 : a.protocol > b.protocol ? 1 : 0));

  const canonical = canonicalJsonStringify({ nodes, rails, ifaces });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function buildB01EquivalentPlan(): BoardPlan {
  return {
    schemaVersion: "1.0.0",
    family: "usb_sensor",
    board: { widthMm: 48, heightMm: 36, layers: 2, copperOz: 1, ambientC: 25 },
    input: { minV: 4.5, nominalV: 5.0, maxV: 5.5, availableMa: 500 },
    blocks: [
      {
        id: "usb_in",
        kind: "usb_c_sink",
        params: { dataEnabled: true },
        ports: { vbus: "VBUS", gnd: "GND", cc1: "USB_CC1", cc2: "USB_CC2", dp: "USB_DP", dn: "USB_DM" },
        preferredMpns: ["TYPE-C-31-M-12"],
        reqIds: ["REQ-USBC"],
      },
      {
        id: "esd",
        kind: "usb_esd",
        params: { channels: 2 },
        ports: { dp: "USB_DP", dm: "USB_DM", gnd: "GND", vbus: "VBUS" },
        preferredMpns: ["USBLC6-2SC6"],
        reqIds: ["REQ-ESD"],
      },
      {
        id: "pwr_ldo",
        kind: "ldo",
        params: { voutV: 3.3, peakCurrentMa: 250, continuousCurrentMa: 150 },
        ports: { vin: "VBUS", vout: "3V3", gnd: "GND" },
        preferredMpns: ["AMS1117-3.3"],
        reqIds: ["REQ-LDO"],
      },
      {
        id: "bridge",
        kind: "usb_uart",
        params: { ioVoltageV: 3.3, baudRate: 115200 },
        ports: {
          vcc: "3V3",
          v3: "3V3",
          gnd: "GND",
          usb_dp: "USB_DP",
          usb_dm: "USB_DM",
          txd: "UART_BRIDGE_TX_MCU_RX",
          rxd: "UART_MCU_TX_BRIDGE_RX",
        },
        preferredMpns: ["CH340N"],
        reqIds: ["REQ-UART"],
      },
      {
        id: "mcu",
        kind: "mcu_min",
        params: { requiresBoot0Pull: true, requiresSwdHeader: true },
        ports: {
          vdd: "3V3",
          gnd: "GND",
          nrst: "MCU_NRST",
          gpio_led: "LED_DRV",
          uart_tx: "UART_MCU_TX_BRIDGE_RX",
          uart_rx: "UART_BRIDGE_TX_MCU_RX",
          i2c_scl: "I2C_SCL",
          i2c_sda: "I2C_SDA",
          swdio: "SWD_DIO",
          swclk: "SWD_CLK_BOOT0",
          boot0: "SWD_CLK_BOOT0",
        },
        preferredMpns: ["STM32G030F6P6TR"],
        reqIds: ["REQ-MCU"],
      },
      {
        id: "dbg_swd",
        kind: "swd",
        params: { pitchMm: 2.54 },
        ports: { vref: "3V3", swdio: "SWD_DIO", swclk: "SWD_CLK_BOOT0", gnd: "GND" },
        preferredMpns: ["PZ254V-11-04P"],
        reqIds: ["REQ-SWD"],
      },
      {
        id: "status_led",
        kind: "led",
        params: { driveMode: "gpio", color: "green", resistorOhms: 1000 },
        ports: { drive: "LED_DRV", anode: "LED_ANODE", gnd: "GND" },
        preferredMpns: ["19-217/GHC-YR1S2/3T"],
        reqIds: ["REQ-LED"],
      },
      {
        id: "sensor",
        kind: "i2c_sensor",
        params: { i2cSpeedHz: 400000, requiresHumidity: true },
        ports: { vdd: "3V3", gnd: "GND", scl: "I2C_SCL", sda: "I2C_SDA" },
        preferredMpns: ["SHT40-AD1B-R2"],
        reqIds: ["REQ-SENSOR"],
      },
      {
        id: "i2c_pu",
        kind: "i2c_pullup",
        params: { speedHz: 400000, estimatedBusCapPf: 120 },
        ports: { scl: "I2C_SCL", sda: "I2C_SDA", vpu: "3V3" },
        preferredMpns: [],
        reqIds: ["REQ-SENSOR"],
      },
    ],
    objectives: ["cost", "thermal"],
    assumptions: ["B01-equivalent test fixture plan"],
  };
}

export function enumerate40Plans(): Array<{ id: string; family: "A" | "B" | "C"; plan: BoardPlan }> {
  const plans: Array<{ id: string; family: "A" | "B" | "C"; plan: BoardPlan }> = [];

  // Family A (16 configs): sensor {SHT40, AHT20} x uart+esd {no, yes} x swd {no, yes} x led {no, yes}
  let aIdx = 0;
  for (const sensorMpn of ["SHT40-AD1B-R2", "AHT20"] as const) {
    for (const withUart of [false, true] as const) {
      for (const withSwd of [false, true] as const) {
        for (const withLed of [false, true] as const) {
          aIdx++;
          const blocks: PlanBlock[] = [
            {
              id: "usb_in",
              kind: "usb_c_sink",
              params: { dataEnabled: withUart },
              ports: withUart
                ? { vbus: "VBUS", gnd: "GND", cc1: "USB_CC1", cc2: "USB_CC2", dp: "USB_DP", dn: "USB_DM" }
                : { vbus: "VBUS", gnd: "GND", cc1: "USB_CC1", cc2: "USB_CC2" },
              preferredMpns: ["TYPE-C-31-M-12"],
              reqIds: ["REQ-PWR"],
            },
            ...(withUart
              ? [
                  {
                    id: "esd",
                    kind: "usb_esd" as const,
                    params: { channels: 2 },
                    ports: { dp: "USB_DP", dm: "USB_DM", gnd: "GND", vbus: "VBUS" },
                    preferredMpns: ["USBLC6-2SC6"],
                    reqIds: ["REQ-UART"],
                  },
                ]
              : []),
            {
              id: "pwr_ldo",
              kind: "ldo",
              params: { voutV: 3.3, peakCurrentMa: 250, continuousCurrentMa: 150 },
              ports: { vin: "VBUS", vout: "3V3", gnd: "GND" },
              preferredMpns: ["AMS1117-3.3"],
              reqIds: ["REQ-PWR"],
            },
            ...(withUart
              ? [
                  {
                    id: "bridge",
                    kind: "usb_uart" as const,
                    params: { ioVoltageV: 3.3, baudRate: 115200 },
                    ports: {
                      vcc: "3V3",
                      v3: "3V3",
                      gnd: "GND",
                      usb_dp: "USB_DP",
                      usb_dm: "USB_DM",
                      txd: "UART_BRIDGE_TX_MCU_RX",
                      rxd: "UART_MCU_TX_BRIDGE_RX",
                    },
                    preferredMpns: ["CH340N"],
                    reqIds: ["REQ-UART"],
                  },
                ]
              : []),
            {
              id: "mcu",
              kind: "mcu_min",
              params: { requiresBoot0Pull: true, requiresSwdHeader: withSwd },
              ports: {
                vdd: "3V3",
                gnd: "GND",
                nrst: "MCU_NRST",
                i2c_scl: "I2C_SCL",
                i2c_sda: "I2C_SDA",
                ...(withLed ? { gpio_led: "LED_DRV" } : {}),
                ...(withUart ? { uart_tx: "UART_MCU_TX_BRIDGE_RX", uart_rx: "UART_BRIDGE_TX_MCU_RX" } : {}),
                ...(withSwd ? { swdio: "SWD_DIO", swclk: "SWD_CLK_BOOT0", boot0: "SWD_CLK_BOOT0" } : { boot0: "MCU_BOOT0" }),
              },
              preferredMpns: ["STM32G030F6P6TR"],
              reqIds: ["REQ-MCU"],
            },
            ...(withSwd
              ? [
                  {
                    id: "dbg_swd",
                    kind: "swd" as const,
                    params: { pitchMm: 2.54 },
                    ports: { vref: "3V3", swdio: "SWD_DIO", swclk: "SWD_CLK_BOOT0", gnd: "GND" },
                    preferredMpns: ["PZ254V-11-04P"],
                    reqIds: ["REQ-SWD"],
                  },
                ]
              : []),
            ...(withLed
              ? [
                  {
                    id: "status_led",
                    kind: "led" as const,
                    params: { driveMode: "gpio", color: "green" },
                    ports: { drive: "LED_DRV", anode: "LED_ANODE", gnd: "GND" },
                    preferredMpns: ["19-217/GHC-YR1S2/3T"],
                    reqIds: ["REQ-LED"],
                  },
                ]
              : []),
            {
              id: "sensor",
              kind: "i2c_sensor",
              params: { i2cSpeedHz: 400000, requiresHumidity: true },
              ports: { vdd: "3V3", gnd: "GND", scl: "I2C_SCL", sda: "I2C_SDA" },
              preferredMpns: [sensorMpn],
              reqIds: ["REQ-SENSOR"],
            },
            {
              id: "i2c_pu",
              kind: "i2c_pullup",
              params: { speedHz: 400000, estimatedBusCapPf: 120 },
              ports: { scl: "I2C_SCL", sda: "I2C_SDA", vpu: "3V3" },
              preferredMpns: [],
              reqIds: ["REQ-SENSOR"],
            },
          ];

          plans.push({
            id: `A-${String(aIdx).padStart(2, "0")}`,
            family: "A",
            plan: {
              schemaVersion: "1.0.0",
              family: "usb_sensor",
              board: { widthMm: 50, heightMm: 40, layers: 2, copperOz: 1, ambientC: 25 },
              input: { minV: 4.5, nominalV: 5.0, maxV: 5.5, availableMa: 500 },
              blocks,
              objectives: ["cost"],
              assumptions: [],
            },
          });
        }
      }
    }
  }

  // Family B (16 configs): power {Buck3V3, Buck5V+LDO3V3} x sensor {SHT40, AHT20} x swd {no, yes} x led {no, yes}
  let bIdx = 0;
  for (const twoStage of [false, true] as const) {
    for (const sensorMpn of ["SHT40-AD1B-R2", "AHT20"] as const) {
      for (const withSwd of [false, true] as const) {
        for (const withLed of [false, true] as const) {
          bIdx++;
          const blocks: PlanBlock[] = [
            {
              id: "dc_in",
              kind: "dc_input",
              params: { nominalVoltageV: 12, pinout: "VIN,VIN,GND,GND" },
              ports: { vin: "VIN_12V", gnd: "GND" },
              preferredMpns: ["PZ254V-11-04P"],
              reqIds: ["REQ-PWR"],
            },
            {
              id: "pwr_buck",
              kind: "buck",
              params: {
                voutV: twoStage ? 5.0 : 3.3,
                peakCurrentMa: 500,
                continuousCurrentMa: 250,
              },
              ports: {
                vin: "VIN_12V",
                vout: twoStage ? "5V_INT" : "3V3",
                gnd: "GND",
              },
              preferredMpns: ["TPS54302DDCR"],
              reqIds: ["REQ-PWR"],
            },
            ...(twoStage
              ? [
                  {
                    id: "pwr_ldo",
                    kind: "ldo" as const,
                    params: { voutV: 3.3, peakCurrentMa: 250, continuousCurrentMa: 150 },
                    ports: { vin: "5V_INT", vout: "3V3", gnd: "GND" },
                    preferredMpns: ["AMS1117-3.3"],
                    reqIds: ["REQ-PWR"],
                  },
                ]
              : []),
            {
              id: "mcu",
              kind: "mcu_min",
              params: { requiresBoot0Pull: true, requiresSwdHeader: withSwd },
              ports: {
                vdd: "3V3",
                gnd: "GND",
                nrst: "MCU_NRST",
                i2c_scl: "I2C_SCL",
                i2c_sda: "I2C_SDA",
                ...(withLed ? { gpio_led: "LED_DRV" } : {}),
                ...(withSwd ? { swdio: "SWD_DIO", swclk: "SWD_CLK_BOOT0", boot0: "SWD_CLK_BOOT0" } : { boot0: "MCU_BOOT0" }),
              },
              preferredMpns: ["STM32G030F6P6TR"],
              reqIds: ["REQ-MCU"],
            },
            ...(withSwd
              ? [
                  {
                    id: "dbg_swd",
                    kind: "swd" as const,
                    params: { pitchMm: 2.54 },
                    ports: { vref: "3V3", swdio: "SWD_DIO", swclk: "SWD_CLK_BOOT0", gnd: "GND" },
                    preferredMpns: ["PZ254V-11-04P"],
                    reqIds: ["REQ-SWD"],
                  },
                ]
              : []),
            ...(withLed
              ? [
                  {
                    id: "status_led",
                    kind: "led" as const,
                    params: { driveMode: "gpio", color: "green" },
                    ports: { drive: "LED_DRV", anode: "LED_ANODE", gnd: "GND" },
                    preferredMpns: ["19-217/GHC-YR1S2/3T"],
                    reqIds: ["REQ-LED"],
                  },
                ]
              : []),
            {
              id: "sensor",
              kind: "i2c_sensor",
              params: { i2cSpeedHz: 400000, requiresHumidity: true },
              ports: { vdd: "3V3", gnd: "GND", scl: "I2C_SCL", sda: "I2C_SDA" },
              preferredMpns: [sensorMpn],
              reqIds: ["REQ-SENSOR"],
            },
            {
              id: "i2c_pu",
              kind: "i2c_pullup",
              params: { speedHz: 400000, estimatedBusCapPf: 120 },
              ports: { scl: "I2C_SCL", sda: "I2C_SDA", vpu: "3V3" },
              preferredMpns: [],
              reqIds: ["REQ-SENSOR"],
            },
          ];

          plans.push({
            id: `B-${String(bIdx).padStart(2, "0")}`,
            family: "B",
            plan: {
              schemaVersion: "1.0.0",
              family: "industrial",
              board: { widthMm: 70, heightMm: 50, layers: 2, copperOz: 1, ambientC: 25 },
              input: { minV: 10.8, nominalV: 12.0, maxV: 13.2, availableMa: 1000 },
              blocks,
              objectives: ["thermal"],
              assumptions: [],
            },
          });
        }
      }
    }
  }

  // Family C (8 configs): bridge {CH340N, CH340C} x power LED {no, yes} x header {NC, VREF}
  let cIdx = 0;
  for (const bridgeMpn of ["CH340N", "CH340C"] as const) {
    for (const withLed of [false, true] as const) {
      for (const exposeVref of [false, true] as const) {
        cIdx++;
        const blocks: PlanBlock[] = [
          {
            id: "usb_in",
            kind: "usb_c_sink",
            params: { dataEnabled: true },
            ports: { vbus: "VBUS", gnd: "GND", cc1: "USB_CC1", cc2: "USB_CC2", dp: "USB_DP", dn: "USB_DM" },
            preferredMpns: ["TYPE-C-31-M-12"],
            reqIds: ["REQ-USBC"],
          },
          {
            id: "esd",
            kind: "usb_esd",
            params: { channels: 2 },
            ports: { dp: "USB_DP", dm: "USB_DM", gnd: "GND", vbus: "VBUS" },
            preferredMpns: ["USBLC6-2SC6"],
            reqIds: ["REQ-ESD"],
          },
          {
            id: "pwr_ldo",
            kind: "ldo",
            params: { voutV: 3.3, peakCurrentMa: 250, continuousCurrentMa: 100 },
            ports: { vin: "VBUS", vout: "3V3", gnd: "GND" },
            preferredMpns: ["AMS1117-3.3"],
            reqIds: ["REQ-PWR"],
          },
          {
            id: "bridge",
            kind: "usb_uart",
            params: { ioVoltageV: 3.3, baudRate: 115200 },
            ports: {
              vcc: "3V3",
              v3: "3V3",
              gnd: "GND",
              usb_dp: "USB_DP",
              usb_dm: "USB_DM",
              txd: "TTL_TXD",
              rxd: "TTL_RXD",
            },
            preferredMpns: [bridgeMpn],
            reqIds: ["REQ-UART"],
          },
          {
            id: "ttl_hdr",
            kind: "uart_header",
            params: {
              exposeVref,
              pinout: exposeVref ? "GND,TXD,RXD,VREF" : "GND,TXD,RXD,NC",
            },
            ports: {
              gnd: "GND",
              txd: "TTL_TXD",
              rxd: "TTL_RXD",
              ...(exposeVref ? { vref: "3V3" } : {}),
            },
            preferredMpns: ["PZ254V-11-04P"],
            reqIds: ["REQ-HDR"],
          },
          ...(withLed
            ? [
                {
                  id: "pwr_led",
                  kind: "led" as const,
                  params: { driveMode: "rail", color: "green" },
                  ports: { drive: "3V3", anode: "PWR_LED_ANODE", gnd: "GND" },
                  preferredMpns: ["19-217/GHC-YR1S2/3T"],
                  reqIds: ["REQ-LED"],
                },
              ]
            : []),
        ];

        plans.push({
          id: `C-${String(cIdx).padStart(2, "0")}`,
          family: "C",
          plan: {
            schemaVersion: "1.0.0",
            family: "standalone",
            board: { widthMm: 45, heightMm: 30, layers: 2, copperOz: 1, ambientC: 25 },
            input: { minV: 4.5, nominalV: 5.0, maxV: 5.5, availableMa: 500 },
            blocks,
            objectives: ["area"],
            assumptions: [],
          },
        });
      }
    }
  }

  return plans;
}

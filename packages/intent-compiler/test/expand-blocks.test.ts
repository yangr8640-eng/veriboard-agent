import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { HardwareContractDocument } from "../../contract-ir/src/index.ts";
import { loadAdmittedCatalog } from "../../device-resolver/src/index.ts";
import { canonicalJsonStringify } from "../../llm-gateway/src/index.ts";
import type { BoardPlan, PlanBlock } from "../../planner/src/types.ts";
import {
  DEFAULT_B01_NATURAL_LANGUAGE_SPEC,
  compileIntentToContract,
  expandBoardPlan,
  parseNaturalLanguageSpec,
  runContractPreflight,
} from "../src/index.ts";

/**
 * Computes a designator-independent canonical electrical graph digest of a synthesis contract:
 * represents every component by (role, lcsc, sorted pinNumber->netName pairs) so shuffling
 * `plan.blocks` or renaming designators produces the exact same SHA-256 digest.
 */
function canonicalElectricalGraphDigest(contract: HardwareContractDocument): string {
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

function buildB01EquivalentPlan(): BoardPlan {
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

function enumerate40Plans(): Array<{ id: string; family: "A" | "B" | "C"; plan: BoardPlan }> {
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

test("B01 equivalence: block-expanded plan matches compileIntentToContract LCSC multiset, connectivity isomorphism, and 11/11 preflight", async () => {
  const { admitted } = await loadAdmittedCatalog();
  const b01Spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC);
  const legacyContract = compileIntentToContract(b01Spec);

  const plan = buildB01EquivalentPlan();
  const expanded = expandBoardPlan(plan, admitted);
  assert.equal(expanded.ok, true, expanded.ok ? "" : expanded.detail);
  if (!expanded.ok) return;

  // 1. Exact LCSC multiset match (all 21 components)
  const legacyLcscs = legacyContract.components
    .map((c) => c.lcscPartNumber.required ?? "")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const expandedLcscs = expanded.contract.components
    .map((c) => c.lcscPartNumber.required ?? "")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(expandedLcscs, legacyLcscs);

  // 2. Designator-independent electrical graph isomorphism
  assert.equal(
    canonicalElectricalGraphDigest(expanded.contract),
    canonicalElectricalGraphDigest(legacyContract)
  );

  // 3. All 11 preflight gates PASS + 0 simulated VEMRE P0/P1
  const preflight = runContractPreflight(
    expanded.contract,
    {
      targetWidthMm: plan.board.widthMm,
      targetHeightMm: plan.board.heightMm,
      parameters: { i2cSpeedHz: 400_000, ledForwardVoltageV: 2.0, ledResistorOhms: 1000 },
    },
    { footprintSizeMmByDesignator: expanded.footprintSizeMmByDesignator }
  );
  assert.equal(preflight.gates.length, 11);
  assert.equal(
    preflight.passed,
    true,
    `B01-equivalent preflight failed: ${JSON.stringify(preflight.gates.filter((g) => g.verdict !== "PASS"), null, 2)}`
  );
  const p01 = preflight.simulatedVemreViolations.filter((v) => v.severity === "P0" || v.severity === "P1");
  assert.equal(p01.length, 0);
});

test("40 canonical configurations across 3 topology families (A:16, B:16, C:8) pass 11 gates with pairwise distinct electrical graphs", async () => {
  const { admitted } = await loadAdmittedCatalog();
  const configs = enumerate40Plans();
  assert.equal(configs.length, 40);

  const digests = new Set<string>();
  const familyPass: Record<"A" | "B" | "C", number> = { A: 0, B: 0, C: 0 };
  const failures: string[] = [];

  for (const cfg of configs) {
    const exp = expandBoardPlan(cfg.plan, admitted);
    if (!exp.ok) {
      failures.push(`${cfg.id}: expand failed (${exp.errorCode}: ${exp.detail})`);
      continue;
    }
    const preflight = runContractPreflight(
      exp.contract,
      {
        targetWidthMm: cfg.plan.board.widthMm,
        targetHeightMm: cfg.plan.board.heightMm,
        parameters: { i2cSpeedHz: 400_000, ledForwardVoltageV: 2.0, ledResistorOhms: 1000 },
      },
      { footprintSizeMmByDesignator: exp.footprintSizeMmByDesignator }
    );
    const p01 = preflight.simulatedVemreViolations.filter(
      (v) => v.severity === "P0" || v.severity === "P1"
    );
    if (!preflight.passed || preflight.gates.length !== 11 || p01.length !== 0) {
      const badGates = preflight.gates
        .filter((g) => g.verdict !== "PASS" && g.verdict !== "WARN")
        .map((g) => `${g.gateId}:${g.detail}`);
      failures.push(`${cfg.id}: preflight failed [${badGates.join(" | ")}] p01=${p01.length}`);
      continue;
    }

    const digest = canonicalElectricalGraphDigest(exp.contract);
    assert.equal(
      digests.has(digest),
      false,
      `Duplicate canonical electrical graph detected at ${cfg.id}`
    );
    digests.add(digest);
    familyPass[cfg.family]++;
  }

  const totalPassed = familyPass.A + familyPass.B + familyPass.C;
  console.log(
    `[expand-blocks 40-config enumeration] total=${totalPassed}/40 (A=${familyPass.A}/16, B=${familyPass.B}/16, C=${familyPass.C}/8)`
  );
  if (failures.length > 0) {
    console.log("  failures:", failures.join("\n  "));
  }

  assert.ok(totalPassed >= 30, `Expected >= 30 passing configs, got ${totalPassed}`);
  assert.ok(familyPass.A > 0 && familyPass.B > 0 && familyPass.C > 0);
  assert.equal(totalPassed, 40, `Expected 40/40 configs to pass; failures: ${failures.join("; ")}`);
});

test("negative counterexamples fail the exact expected gate or return SUPPORT_UNSATISFIED", async () => {
  const { admitted } = await loadAdmittedCatalog();

  // 1. Remove ESD -> G11 FAIL
  const noEsd = buildB01EquivalentPlan();
  noEsd.blocks = noEsd.blocks.filter((b) => b.kind !== "usb_esd");
  const expNoEsd = expandBoardPlan(noEsd, admitted);
  assert.equal(expNoEsd.ok, true);
  if (expNoEsd.ok) {
    const pf = runContractPreflight(expNoEsd.contract);
    assert.equal(pf.passed, false);
    assert.equal(pf.gates.find((g) => g.gateId === "G11_USB_ESD")?.verdict, "FAIL");
  }

  // 2. Shorted CC1/CC2 -> G06 FAIL
  const shortCc = buildB01EquivalentPlan();
  const usbBlk = shortCc.blocks.find((b) => b.kind === "usb_c_sink")!;
  usbBlk.ports.cc2 = "USB_CC1";
  const expShortCc = expandBoardPlan(shortCc, admitted);
  assert.equal(expShortCc.ok, true);
  if (expShortCc.ok) {
    const pf = runContractPreflight(expShortCc.contract);
    assert.equal(pf.passed, false);
    assert.equal(pf.gates.find((g) => g.gateId === "G06_PROTOCOL_TOPOLOGY")?.verdict, "FAIL");
  }

  // 3. Buck missing admitted inductor -> SUPPORT_UNSATISFIED
  const catalogNoInductor = new Map(
    [...admitted.entries()].filter(([, e]) => !e.candidate.inductorSpec)
  );
  const buckPlan = enumerate40Plans().find((p) => p.family === "B")!.plan;
  const expNoInd = expandBoardPlan(buckPlan, catalogNoInductor);
  assert.equal(expNoInd.ok, false);
  if (!expNoInd.ok) {
    assert.equal(expNoInd.errorCode, "SUPPORT_UNSATISFIED");
  }

  // 4. 8x8mm board with 1x4 2.54mm header -> G08 FAIL
  const tinyBoard: BoardPlan = {
    schemaVersion: "1.0.0",
    family: "standalone",
    board: { widthMm: 8, heightMm: 8, layers: 2, copperOz: 1, ambientC: 25 },
    input: { minV: 4.5, nominalV: 5.0, maxV: 5.5, availableMa: 500 },
    blocks: [
      {
        id: "hdr",
        kind: "uart_header",
        params: { exposeVref: false, pinout: "GND,TXD,RXD,NC" },
        ports: { gnd: "GND", txd: "TX", rxd: "RX" },
        preferredMpns: ["PZ254V-11-04P"],
        reqIds: ["REQ-HDR"],
      },
    ],
    objectives: ["area"],
    assumptions: [],
  };
  const expTiny = expandBoardPlan(tinyBoard, admitted);
  assert.equal(expTiny.ok, true);
  if (expTiny.ok) {
    const pf = runContractPreflight(
      expTiny.contract,
      {
        targetWidthMm: 8,
        targetHeightMm: 8,
        parameters: { i2cSpeedHz: 400_000, ledForwardVoltageV: 2.0, ledResistorOhms: 1000 },
      },
      { footprintSizeMmByDesignator: expTiny.footprintSizeMmByDesignator }
    );
    assert.equal(pf.passed, false);
    assert.equal(pf.gates.find((g) => g.gateId === "G08_BOARD_ENVELOPE")?.verdict, "FAIL");
  }

  // 5. Two TXD drivers on the same net -> E02 P0
  const dualTx = buildB01EquivalentPlan();
  const mcuBlk = dualTx.blocks.find((b) => b.kind === "mcu_min")!;
  mcuBlk.ports.uart_tx = "UART_BRIDGE_TX_MCU_RX"; // collides with bridge TXD
  const expDualTx = expandBoardPlan(dualTx, admitted);
  assert.equal(expDualTx.ok, true);
  if (expDualTx.ok) {
    const pf = runContractPreflight(expDualTx.contract);
    assert.equal(pf.passed, false);
    assert.ok(
      pf.simulatedVemreViolations.some((v) => v.rule === "E02_UART_IO" && v.severity === "P0")
    );
  }
});

test("metamorphic invariance: shuffling plan.blocks preserves canonical electrical graph digest", async () => {
  const { admitted } = await loadAdmittedCatalog();
  const orig = buildB01EquivalentPlan();
  const shuffled: BoardPlan = {
    ...orig,
    blocks: [...orig.blocks].reverse(),
  };

  const e1 = expandBoardPlan(orig, admitted);
  const e2 = expandBoardPlan(shuffled, admitted);
  assert.equal(e1.ok, true);
  assert.equal(e2.ok, true);
  if (e1.ok && e2.ok) {
    assert.equal(
      canonicalElectricalGraphDigest(e1.contract),
      canonicalElectricalGraphDigest(e2.contract)
    );
  }
});

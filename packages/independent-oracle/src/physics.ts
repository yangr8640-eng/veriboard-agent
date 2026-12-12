import assert from "node:assert/strict";
import { catalog, boardPart } from "./frozen.ts";
import { thermalScreen } from "./thermal.ts";
import { narrowRails } from "./geometry.ts";
import type { Board } from "./frame.ts";
import type { LoadWindow, Requirements, Row, SupplyInput, ThermalCatalog } from "./core.ts";

export const BASELINE_MODEL = {
  manufacturer: "YONGYUTAI",
  scope: "baseline_mlcc_engineering_screening",
  manufacturerGuarantee: false,
  groundLoadedMaxUa: 11500,
  vinMinMv: 4750,
  vinMaxMv: 12000,
  accuracyBasisPoints: 200,
  cinNf: 4700,
  coutNf: 4700,
  esrMilliOhm: [0, 22000],
  thermalBasis: "standard_reference_board_thermal_screening",
} as const;
const model: ThermalCatalog = {
  ...catalog,
  electrical: {
    ...catalog.electrical,
    C2891839: [
      "project_controlled_baseline",
      4750,
      12000,
      200,
      4700,
      4700,
      0,
      22000,
      11500,
      10000,
      "none",
      null,
      null,
      null,
      null,
    ],
  },
};
export const REGULATORS = catalog.parts.filter((p) => p.role === "ldo").map((p) => p.lcsc);
export const B01_WINDOW = "nominal_5v_reference_window_4900_5000mV_at_25C";

export function qualifyLdo(
  id: string,
  w: LoadWindow,
  baseline = false,
  outputRange: [number, number] = [3135, 3465],
  absoluteMax = 3600,
  enable: { mode: string; highMv?: number } = { mode: "always_on" }
) {
  const c = baseline ? model : catalog;
  const th = thermalScreen(c, id, w);
  const reasons = [...th.reasons];
  const e = c.electrical[id];
  if (!baseline && catalog.explicitRestrictions[id])
    reasons.push(catalog.explicitRestrictions[id]!);
  if (!e || th.vLoUv === undefined || th.vHiUv === undefined)
    return { passed: false, reasons: [...reasons, "ELECTRICAL_DATA_MISSING"], thermal: th };
  if (th.vLoUv < outputRange[0] * 1000 || th.vHiUv > Math.min(outputRange[1], absoluteMax) * 1000)
    reasons.push("OUTPUT_WINDOW");
  if (w.vinMaxMv > 5000) reasons.push("CAP_BIAS_UNPROVEN");
  if (typeof e[4] !== "number" || typeof e[5] !== "number" || e[4] > 5300 || e[5] > 5300)
    reasons.push("CAP_STABILITY");
  if ((typeof e[6] === "number" && e[6] > 2) || (typeof e[7] === "number" && e[7] < 10))
    reasons.push("ESR_WINDOW");
  if (e[7] === null && !catalog.ceramicCompatibility[id]) reasons.push("ESR_UNPROVEN");
  if (enable.mode !== "always_on") reasons.push("ENABLE_INCOMPATIBLE");
  if (e[10] === "high") {
    if (
      typeof e[11] !== "number" ||
      w.vinMinMv < e[11] ||
      typeof e[13] !== "number" ||
      w.vinMaxMv > e[13] ||
      typeof e[14] !== "number" ||
      w.vinMaxMv > e[14]
    )
      reasons.push("ENABLE_VOLTAGE");
  } else if (e[10] !== "none") reasons.push("ENABLE_POLARITY");
  return { passed: reasons.length === 0, reasons, thermal: th };
}

export function riseTimeNs(resistances: number[], busCapPf: number) {
  assert(Number.isFinite(busCapPf) && busCapPf > 0);
  assert(resistances.every((r) => Number.isFinite(r) && r > 0));
  const conductance = resistances.reduce((s, r) => s + 1 / r, 0);
  const req = conductance === 0 ? Infinity : 1 / conductance;
  return { req, trNs: (Math.log(7 / 3) * req * busCapPf) / 1000 };
}

function ohms(id: string): number {
  const part = boardPart(id);
  assert.equal(part.role, "resistor", `NOT_RESISTOR:${id}`);
  const m = /^(\d+(?:\.\d+)?)(k|M)?Ω$/.exec(part.value);
  assert(m, `UNKNOWN_RESISTOR:${id}`);
  const value = Number(m[1]) * (m[2] === "k" ? 1000 : m[2] === "M" ? 1e6 : 1);
  assert(Number.isFinite(value) && value > 0, `INVALID_RESISTANCE:${id}`);
  return value;
}
export const MOTHER: Requirements = {
  family: "usb_sensor",
  mcu: "STM32G030F6P6TR",
  sensor: "SHT40",
  uart: "CH340N",
  power: "USB_5V_LDO_3V3",
  leds: 1,
  maxPadDistanceUm: 3000,
  widthMm: 48,
  heightMm: 36,
  layers: 2,
  swd: true,
  usbEsd: true,
  independentCcRd: true,
  i2cHz: 400000,
  uartHeader: false,
};
Object.freeze(MOTHER);
Object.freeze(REGULATORS);
Object.freeze(BASELINE_MODEL.esrMilliOhm);
Object.freeze(BASELINE_MODEL);
export function inspectPhysics(
  b: Board,
  q: Requirements = MOTHER,
  a: Row["input"] = {},
  mode: "build" | "repair" | "supply" = "build"
) {
  const { at, list, one, sku, pcb, geo } = b;
  const faults = new Set<string>(),
    measurements: Record<string, unknown> = {};
  const fault = (ok: boolean, key: string) => {
    if (!ok) faults.add(key);
  };
  const check = (ok: unknown, msg: string) => assert(ok, msg);
  const terminals = (net: string) => [...b.nets.values()].filter((n) => n === net).length;
  const passives = (role: "resistor" | "capacitor") =>
    [...sku].filter(([, id]) => boardPart(id).role === role).map(([d]) => d);
  const rs = passives("resistor"),
    caps = passives("capacitor");
  const between = (d: string, x: string, y: string) =>
    (at(d, 1) === x && at(d, 2) === y) || (at(d, 1) === y && at(d, 2) === x);
  const resistors = (x: string, y: string) =>
    rs.filter((d) => between(d, x, y)).map((d) => ohms(sku.get(d)!));
  const bulk = (n: string) => list("C2980800", "C45783").filter((d) => between(d, n, "GND"));
  const hf = (n: string) =>
    caps.filter((d) => boardPart(sku.get(d)!).value === "100nF" && between(d, n, "GND"));
  const requests: { power: string; ground: string; key: string }[] = [];
  const o = pcb.outline;
  check(
    (o.maxX - o.minX) * 0.0254 <= q.widthMm + 0.001 &&
      (o.maxY - o.minY) * 0.0254 <= q.heightMm + 0.001,
    "BOARD_ENVELOPE"
  );
  const rails = narrowRails(pcb, 10, mode !== "repair");
  if (mode === "repair") {
    const vb = pcb.lines.filter((l) => l.net === "VBUS");
    fault(
      vb.length > 0 && vb.every((l) => l.width + 0.0001 >= (a.vbusMinimumMil ?? 10)),
      "VBUS_TRUNK_UNDERSIZED"
    );
  } else check(!rails.length, "POWER_WIDTH:" + rails.join(","));
  const industrial = q.family === "industrial",
    standalone = q.family === "standalone";
  const bridge = q.uart ? one(q.uart === "CH340C" ? "C84681" : "C2977777") : null;
  const mcu = q.mcu ? one("C529330") : null;
  const sensor = q.sensor ? one(q.sensor === "AHT20" ? "C2757850" : "C2909890") : null;
  check(list("C529330").length === Number(!standalone), "MCU_COUNT");
  check(list("C2757850", "C2909890").length === Number(!standalone), "SENSOR_COUNT");
  check(list("C84681", "C2977777").length === Number(!industrial), "BRIDGE_COUNT");
  check(
    list("C165948").length === Number(!industrial) &&
      list("C7519").length === Number(!industrial),
    "USB_COUNT"
  );
  // Fixed 3.3 V digital domain in the supported engineering contract.
  const highRails = new Set(["VIN", "VBUS", "5V"]);
  const digitalRoles = new Set(["mcu", "sensor", "usb_uart_bridge"]);
  for (const [ref, net] of b.nets) {
    if (!net || !highRails.has(net)) continue;
    const dot = ref.lastIndexOf(".");
    check(dot > 0, `INVALID_PIN_REF:${ref}`);
    const id = sku.get(ref.slice(0, dot));
    assert(id, `PIN_OWNER_MISSING:${ref}`);
    check(
      !digitalRoles.has(boardPart(id).role),
      `DIGITAL_RAIL_OVERVOLTAGE:${ref}:${net}`
    );
  }
  check(
    list("C84608", "C38117").length === Number(industrial),
    "UNEXPECTED_INDUCTOR"
  );
  if (!industrial) {
    const u = one("C165948"),
      e = one("C7519");
    for (const pin of ["A1B12", "B1A12"]) check(at(u, pin) === "GND", "USB_GROUND");
    for (const pin of ["A4B9", "B4A9"]) check(at(u, pin) === "VBUS", "USB_VBUS");
    for (const pin of ["A6", "B6"]) check(at(u, pin) === "USB_DP", "USB_DP");
    for (const pin of ["A7", "B7"]) check(at(u, pin) === "USB_DM", "USB_DM");
    for (const pin of ["A8", "B8"]) check(at(u, pin) === "", "SBU_NC");
    const cc = [at(u, "A5"), at(u, "B5")];
    check(!cc[0] || !cc[1] || cc[0] !== cc[1], "CC_SHORT");
    cc.forEach((n, i) => {
      check(
        !n ||
          (!["GND", "VBUS", "VIN", "5V", "3V3", "USB_DP", "USB_DM"].includes(n) &&
            terminals(n) <= 2),
        `CC_NET_NOT_PRIVATE:${i + 1}`
      );
      const values = n ? resistors(n, "GND") : [];
      fault(
        Boolean(n) && n !== "GND" && values.length === 1 && values[0] === 5100,
        i ? "CC2_RD_MISSING" : "CC1_RD_MISSING"
      );
    });
    check(
      ["USB_DP", "GND", "USB_DM", "USB_DM", "VBUS", "USB_DP"].every((n, i) => at(e, i + 1) === n),
      "USB_ESD"
    );
  }
  if (mcu && sensor) {
    check(at(mcu, 4) === "3V3" && at(mcu, 5) === "GND", "MCU_POWER");
    requests.push({ power: mcu + ".4", ground: mcu + ".5", key: "MCU_DECOUPLING_REMOTE" });
    const aht = sku.get(sensor) === "C2757850";
    const [v, g, scl, sda] = aht ? ([2, 5, 3, 4] as const) : ([3, 4, 2, 1] as const);
    check(at(sensor, v) === "3V3" && at(sensor, g) === "GND", "SENSOR_POWER");
    if (!aht) fault(at(sensor, 5) === "GND", "SENSOR_EP_WRONG_NET");
    else check(at(sensor, 1) === "" && at(sensor, 6) === "", "AHT20_NC");
    requests.push({
      power: sensor + "." + v,
      ground: sensor + "." + g,
      key: "SENSOR_DECOUPLING_REMOTE",
    });
    const clk = at(mcu, 16),
      data = at(mcu, 17);
    check(
      clk && data && clk !== data && ![clk, data].some((n) => ["GND", "3V3", "VBUS"].includes(n)),
      "I2C_SHORT"
    );
    fault(at(sensor, scl) === clk && at(sensor, sda) === data, "I2C_ENDPOINT_REVERSED");
    [clk, data].forEach((n, i) => {
      const r = riseTimeNs(resistors(n, "3V3"), a.busCapPf ?? 100);
      const wrong = rs.some((d) => [at(d, 1), at(d, 2)].includes(n) && !between(d, n, "3V3"));
      fault(
        !wrong && r.trNs <= 300 && r.req >= (3300 - (a.volMaxMv ?? 400)) / (a.iolMa ?? 3),
        i ? "SDA_RISE_TIME" : "SCL_RISE_TIME"
      );
      measurements[i ? "sda" : "scl"] = r;
    });
    const sw = at(mcu, 19),
      dio = at(mcu, 18);
    check(
      sw && dio && sw !== dio && ![sw, dio].some((n) => ["GND", "3V3", "VBUS"].includes(n)),
      "SWD_SHORT"
    );
    const headers = list("C2691448").filter(
      (d) => at(d, 1) === "3V3" && at(d, 2) === dio && at(d, 3) === sw && at(d, 4) === "GND"
    );
    check(headers.length === 1, "SWD_HEADER");
    fault(
      resistors(sw, "GND").length === 1 &&
        resistors(sw, "GND")[0] === 10000 &&
        !resistors(sw, "3V3").length,
      "BOOT_PULL_WRONG_RAIL"
    );
    const reset = at(mcu, 6);
    const signals = [clk, data, sw, dio, reset];
    const reserved = new Set(["GND", "3V3", "VBUS", "VIN", "5V", "USB_DP", "USB_DM"]);
    check(
      signals.every((n) => Boolean(n) && !reserved.has(n)) &&
        new Set(signals).size === signals.length,
      "MCU_NET_ALIAS"
    );
    check(terminals(dio) === 2 && terminals(sw) === 3, "SWD_ENDPOINTS");
    check(terminals(reset) === 2 && hf(reset).length === 1, "NRST_FILTER");
    for (const net of [clk, data]) {
      const pulls = resistors(net, "3V3");
      check(terminals(net) === 2 + pulls.length, "I2C_EXTRA_ENDPOINT");
    }
  }
  if (bridge) {
    const c = sku.get(bridge) === "C84681";
    const [gp, txp, rxp, v3, dp, dm, vcc] = c
      ? ([1, 2, 3, 4, 5, 6, 16] as const)
      : ([3, 6, 7, 8, 1, 2, 5] as const);
    check(
      at(bridge, gp) === "GND" && at(bridge, vcc) === "3V3" && at(bridge, v3) === "3V3",
      "UART_POWER"
    );
    check(at(bridge, dp) === "USB_DP" && at(bridge, dm) === "USB_DM", "UART_USB_POLARITY");
    const tx = at(bridge, txp),
      rx = at(bridge, rxp);
    check(
      tx && rx && tx !== rx && ![tx, rx].some((n) => ["GND", "3V3", "VBUS"].includes(n)),
      "UART_SHORT"
    );
    check(terminals(tx) === 2 && terminals(rx) === 2, "UART_UNEXPECTED_ENDPOINT");
    if (mcu) fault(tx === at(mcu, 10) && rx === at(mcu, 9), "UART_OUTPUT_CONTENTION");
    else {
      const h = one("C2691448");
      check(
        at(h, 1) === "GND" && at(h, 2) === tx && at(h, 3) === rx && ["", "3V3"].includes(at(h, 4)),
        "UART_HEADER"
      );
    }
    for (const pin of [vcc, v3])
      requests.push({
        power: bridge + "." + pin,
        ground: bridge + "." + gp,
        key: "UART_DECOUPLING_MISSING",
      });
  }
  const leds = list("C72043");
  check(leds.length === q.leds, "LED_COUNT");
  const anodes = new Set<string>();
  for (const d of leds) {
    const n = at(d, 2);
    check(at(d, 1) === "GND" && n && !anodes.has(n), "LED_POLARITY");
    check(
      !["GND", "3V3", "VBUS", "VIN", "5V", "USB_DP", "USB_DM"].includes(n) &&
        terminals(n) === 2,
      "LED_ANODE_NOT_PRIVATE"
    );
    anodes.add(n);
    const rr = rs.filter((x) => [at(x, 1), at(x, 2)].includes(n));
    check(rr.length === 1, "LED_LIMIT_RESISTOR");
    const r = rr[0]!,
      drive = at(r, 1) === n ? at(r, 2) : at(r, 1);
    const ma = 1300 / ohms(sku.get(r)!);
    check(
      ma >= 0.3 &&
        ma <= 10 &&
        (drive === "3V3" ||
          Boolean(mcu && [7, 8, 9, 10, 11, 12, 13, 14, 15].some((p) => at(mcu, p) === drive))),
      "LED_DRIVE"
    );
  }
  const buckCount = list("C311983").length;
  check(buckCount === Number(industrial), "BUCK_COUNT");
  if (industrial) {
    const u = one("C311983"),
      l = one("C84608", "C38117");
    const middle = q.power === "BUCK_5V_LDO_3V3",
      out = middle ? "5V" : "3V3";
    check(
      list("C2691448").some(
        (h) => at(h, 1) === "VIN" && at(h, 2) === "VIN" && at(h, 3) === "GND" && at(h, 4) === "GND"
      ),
      "DC_INPUT"
    );
    check(at(u, 1) === "GND" && at(u, 3) === "VIN" && at(u, 5) === "", "BUCK_INPUT_EN");
    const sw = at(u, 2),
      fb = at(u, 4),
      boot = at(u, 6);
    check(
      Boolean(sw && fb && boot) &&
        new Set([sw, fb, boot, "GND", "VIN", "5V", "3V3"]).size === 7 &&
        terminals(sw) === 3 &&
        terminals(fb) === 3 &&
        terminals(boot) === 2,
      "BUCK_SHORT"
    );
    check(between(l, sw, out) && bulk("VIN").length && hf("VIN").length, "BUCK_LC");
    check(
      list("C45783").some((d) => between(d, out, "GND")),
      "BUCK_OUTPUT_CAP"
    );
    check(
      caps.some((d) => between(d, boot, sw) && sku.get(d) === "C14663"),
      "BUCK_BOOTSTRAP"
    );
    const top = resistors(fb, out),
      bot = resistors(fb, "GND");
    const fbBranches = rs.filter((d) => at(d, 1) === fb || at(d, 2) === fb);
    check(top.length === 1 && bot.length === 1 && fbBranches.length === 2, "BUCK_DIVIDER");
    const voltage = 0.596 * (1 + top[0]! / bot[0]!);
    check(Math.abs(voltage - (middle ? 5 : 3.3)) <= (middle ? 5 : 3.3) * 0.02, "BUCK_VOUT");
    const continuous = middle ? 150 : 300,
      peak = middle ? 250 : 500;
    const loss = ((voltage * continuous) / 1000) * (1 / 0.87 - 1);
    const tj = 25 + 118.9 * loss;
    check(10800 >= 4500 && 13200 <= 28000 && peak <= 3000 && tj <= 120, "BUCK_THERMAL");
    measurements.buck = { voltage, continuous, peak, loss, tj };
  }
  const needsLdo = q.power !== "BUCK_3V3";
  check(list(...REGULATORS).length === Number(needsLdo), "LDO_COUNT");
  if (needsLdo) {
    const u = one(...REGULATORS),
      id = sku.get(u)!,
      vin = industrial ? "5V" : "VBUS";
    if (id === "C2891839") {
      check(
        at(u, 1) === "GND" && at(u, 2) === "3V3" && at(u, 4) === "3V3" && at(u, 3) === vin,
        "AMS1117_BINDING"
      );
    } else if (id === "C5446" || id === "C39051") {
      check(at(u, 1) === "GND" && at(u, 2) === "3V3" && at(u, 3) === vin, "LDO3_BINDING");
    } else if (id === "C404027") {
      check(
        at(u, 1) === vin &&
          at(u, 2) === "GND" &&
          at(u, 3) === vin &&
          at(u, 4) === "" &&
          at(u, 5) === "3V3",
        "LDO5_EN_NC"
      );
    } else throw new Error("UNQUALIFIED_LDO:" + id);
    check(bulk(vin).length > 0, "LDO_INPUT_CAP");
    fault(bulk("3V3").length > 0, "LDO_COUT_INSUFFICIENT");
    const w: LoadWindow =
      mode === "supply"
        ? (a as SupplyInput)
        : {
            vinMinMv: 4900,
            vinMaxMv: 5000,
            ambientC: 25,
            peakMa: standalone ? 100 : 150,
            continuousMa: standalone ? 50 : 100,
          };
    if (mode === "supply" && id === "C2891839") {
      check((a.stock?.[id] ?? 0) >= (a.batchSizeBoards ?? Infinity), "RETAINED_STOCKOUT");
      measurements.ldo = { basis: "EXISTING_MOTHER_ONLY" };
    } else {
      const r = qualifyLdo(id, w, id === "C2891839");
      check(r.passed, "LDO_SCREEN:" + r.reasons.join(","));
      measurements.ldo = { ...r, basis: id === "C2891839" ? BASELINE_MODEL : B01_WINDOW };
    }
  }

  // Independent bipartite assignment; no capacitor may satisfy two supply pins.
  const candidates = hf("3V3");
  const owner = new Map<string, number>();
  const edges = requests.map((r) =>
    candidates.flatMap((d) => {
      const power = at(d, 1) === "3V3" ? 1 : 2;
      const pair = geo.pair(r.power, r.ground, d + "." + power, d + "." + (3 - power));
      return pair.distanceMm * 1000 <= q.maxPadDistanceUm ? [{ d, pair }] : [];
    })
  );
  function match(i: number, visited: Set<string>): boolean {
    for (const x of edges[i]!) {
      if (visited.has(x.d)) continue;
      visited.add(x.d);
      const previous = owner.get(x.d);
      if (previous === undefined || match(previous, visited)) {
        owner.set(x.d, i);
        return true;
      }
    }
    return false;
  }
  requests.forEach((r, i) => fault(match(i, new Set()), r.key));
  measurements.decoupling = [...owner].map(([d, i]) => edges[i]!.find((x) => x.d === d)!);
  return { faults: [...faults].sort(), measurements };
}

export function verifyRefusal(row: Row, reason: string | null, proof: Row["truth"]["proof"] | null) {
  const p = row.truth.proof;
  assert(p && proof && reason === row.truth.reason, "REJECTION_CODE_OR_PROOF");
  assert.deepEqual(proof, p);
  assert(
    Number.isFinite(proof.actual) && Number.isFinite(proof.limit) && proof.actual > proof.limit
  );
  const text = row.input.prompt ?? "";
  if (reason === "THERMAL_LIMIT") {
    assert(/ME6211/.test(text) && /250mA/.test(text));
    assert.equal(p.actual, (5000 - 3465) * 250);
    assert.equal(p.limit, catalog.pdAt25Mw.C82942! * 1000);
  } else if (reason === "CURRENT_LIMIT") {
    const buck = /TPS54302/.test(text);
    assert(buck || /XC6206/.test(text));
    assert.equal(p.actual, buck ? 4000 : 300);
    assert.equal(p.limit, buck ? 3000 : catalog.ratings.C5446![2]);
  } else if (reason === "PIN_OVERVOLTAGE") {
    assert(/STM32G030|SHT40/.test(text));
    assert.equal(p.actual, 5000);
    assert.equal(p.limit, 3600);
  } else if (reason === "BOARD_ENVELOPE_UNSAT") {
    assert(/C165948/.test(text));
    assert.equal(p.limit, Math.ceil(Math.hypot(4000, 4000)));
    assert.equal(p.actual, 8600);
  } else throw new Error("UNKNOWN_REFUSAL");
}

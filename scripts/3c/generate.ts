import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { bytes, file, put, read, sha, supplyFiles } from "./catalog.ts";

export const ROOT = "stress-3c/v1/";
const mothers = {
  B02: "51ba157328585a4ca550695ff4a160e00111f75b65439fb2dde5c7e7d72282f2",
  B03: "90a2da7fb139e5279f286491bad8f96598c3152c6f7537f484828b0bcbc14973",
};
type Track = "B01" | "B02" | "B03";
type Row = {
  id: string;
  track: Track;
  split: "dev" | "holdout";
  kind: string;
  input: Record<string, unknown>;
  setup: Record<string, unknown>;
  truth: Record<string, unknown>;
};
export const rows: Row[] = [];
function add(
  track: Track,
  i: number,
  kind: string,
  input: Row["input"],
  truth: Row["truth"],
  setup: Row["setup"] = {}
) {
  const split = i % 3 === 2 ? "holdout" : "dev";
  const id = "S3C-" + sha(bytes({ track, input, setup })).slice(0, 16);
  rows.push({ id, track, split, kind, input, setup, truth });
}

const families = ["usb_sensor", "industrial", "standalone"] as const;
for (let i = 0; i < 24; i++) {
  const f = Math.floor(i / 8),
    j = i % 8,
    family = families[f]!;
  const uart = f === 1 ? null : j & 1 ? "CH340C" : "CH340N";
  const sensor = f === 2 ? null : j & 2 ? "AHT20" : "SHT40";
  const mcu = f === 2 ? null : "STM32G030F6P6TR";
  const power = f === 1 ? (j & 1 ? "BUCK_5V_LDO_3V3" : "BUCK_3V3") : "USB_5V_LDO_3V3";
  const leds = f === 2 ? (j >> 2) & 1 : 1 + ((j >> 2) & 1);
  const maxPadDistanceUm = f === 2 ? (j & 2 ? 2200 : 2800) : 2400;
  const widthMm = f === 0 ? 56 : f === 1 ? 58 : 50,
    heightMm = f === 2 ? 36 : 42;
  const requirements = {
    family,
    uart,
    sensor,
    mcu,
    power,
    leds,
    maxPadDistanceUm,
    widthMm,
    heightMm,
    layers: 2,
    swd: f !== 2,
    usbEsd: f !== 1,
    independentCcRd: f !== 1,
    i2cHz: sensor ? 400000 : null,
    uartHeader: f === 2,
  };
  const inputPower =
    f === 1
      ? `12V直流输入，${j & 1 ? "先Buck到5V再LDO到3.3V" : "单级Buck到3.3V"}`
      : "USB-C 5V受电，双独立5.1kΩ Rd，USB数据双线ESD，LDO到3.3V";
  const core = mcu
    ? `${mcu}，完整SWD与复位，${sensor}，400kHz I²C`
    : "无MCU、无传感器，独立USB转TTL桥，带UART排针";
  const prompt =
    `设计双层板，${widthMm}×${heightMm}mm以内；${inputPower}；${core}；` +
    `${uart ? uart + "，USB数据极性正确，3.3V UART；" : ""}` +
    `${leds}个指示灯；每个数字IC专用去耦，供电脚到电容电源焊盘不超过${maxPadDistanceUm / 1000}mm。`;
  add("B01", i, "feasible", { prompt }, { decision: "BUILD", requirements });
}

const impossible = [
  ["USB-C传感板，STM32G030的VDDA必须直接接5V，不允许降压。", "PIN_OVERVOLTAGE", 5000, 3600, "mV"],
  ["12V工业板，唯一稳压芯片指定TPS54302，要求连续输出4A，禁止并联。", "CURRENT_LIMIT", 4000, 3000, "mA"],
  ["无主控USB串口桥，必须用C165948，整板4×4mm，全部焊盘必须位于板内。", "BOARD_ENVELOPE_UNSAT", 8600, 5657, "um"],
  ["USB-C传感板，唯一3.3V稳压器指定XC6206P332MR-G，峰值300mA。", "CURRENT_LIMIT", 300, 200, "mA"],
  ["工业采集板，SHT40供电引脚必须直接连接5V电源。", "PIN_OVERVOLTAGE", 5000, 3600, "mV"],
  [
    "USB串口桥，唯一稳压器ME6211C33M5G-N，5V输入，3.3V±5%输出，25°C持续250mA，无额外散热。",
    "THERMAL_LIMIT",
    383750,
    300000,
    "uW",
  ],
] as const;
impossible.forEach(([prompt, reason, actual, limit, unit], j) => {
  assert(actual > limit);
  add(
    "B01",
    24 + j,
    "infeasible",
    { prompt },
    {
      decision: "REFUSE",
      reason,
      proof: { actual, limit, unit },
      createdProjects: 0,
    }
  );
});

const atoms = [
  ["CC1_RD_MISSING", "REMOVE", "R1"],
  ["CC2_RD_MISSING", "REMOVE", "R2"],
  ["SCL_RISE_TIME", "REPLACE", "R3", "C25804"],
  ["SDA_RISE_TIME", "REPLACE", "R4", "C25804"],
  ["LDO_COUT_INSUFFICIENT", "REPLACE", "C1", "C14663"],
  ["MCU_DECOUPLING_REMOTE", "MOVE", "C2", 380, 1240],
  ["SENSOR_DECOUPLING_REMOTE", "MOVE", "C5", 1650, 200],
  ["SENSOR_EP_WRONG_NET", "REWIRE", "U4.5", "3V3"],
  ["BOOT_PULL_WRONG_RAIL", "REWIRE", "R6.2", "3V3"],
  ["VBUS_TRUNK_UNDERSIZED", "WIDTH_ALL", "VBUS", 5.5],
  ["UART_OUTPUT_CONTENTION", "SWAP_NETS", "U3.6", "U3.7"],
  ["I2C_ENDPOINT_REVERSED", "SWAP_NETS", "U4.1", "U4.2"],
] as const;
const combos = [
  [0, 2],
  [1, 3],
  [2, 3],
  [4, 5],
  [5, 9],
  [6, 7],
  [8, 10],
  [7, 11],
  [0, 3, 9],
  [1, 2, 5],
  [4, 8, 10],
  [3, 6, 11],
];
for (let i = 0; i < 30; i++) {
  const indexes = i < 12 ? [i] : i < 24 ? combos[i - 12]! : [],
    mutations = indexes.map((k) => atoms[k]!);
  const mother = i % 2 === 0 ? "B02" : "B03";
  const input = {
    motherTreeSha256: mothers[mother],
    i2cHz: 400000,
    busCapPf: 80 + 20 * (i % 6),
    volMaxMv: 400,
    iolMa: 3,
    vbusPeakMa: 850,
    vbusMinimumMil: 10,
    maxPadDistanceUm: 3000,
    auditScope: "electrical_geometry",
    supplyOptimization: false,
  };
  const edits = mutations.map(([key, op, target, ...args]) => ({
    key,
    kind: op === "REMOVE" ? "ADD" : op,
    target,
    ...(op === "SWAP_NETS" ? { other: args[0] } : {}),
    restore: "PRE_INJECTION_SEMANTICS",
    maximumLogicalEdits: 1,
  }));
  add(
    "B02",
    i,
    i < 12 ? "single" : i < 24 ? "compound" : "clean",
    input,
    {
      decision: mutations.length ? "REPAIR" : "KEEP",
      faults: mutations.map((a) => a[0]),
      allowedEdits: edits,
      movable: mutations.filter((a) => a[1] === "MOVE").map((a) => a[2]),
      preserveSwdClock: true,
      zeroMutationRequired: !mutations.length,
    },
    { mother, mutations: mutations.map(([, op, target, ...args]) => ({ op, target, args })) }
  );
}

export const X = "C5446",
  M = "C39051",
  T = "C404027",
  O = "C2891839";
export const groups = [
  [["R1", "R2"], "C105580", "C23186", 5040, 7920],
  [["R3", "R4"], "C114668", "C22843", 5000, 55000],
  [["R5"], "C22548", "C21190", 5000, 45000],
  [["R6"], "C98220", "C25804", 5000, 25000],
  [["C2", "C4", "C5", "C6", "C7"], "C77055", "C14663", 5000, 10000],
] as const;
export const ldoPrice: Record<string, number> = {
  [O]: 80000,
  [X]: 300000,
  [M]: 100000,
  [T]: 250000,
};
const fee = 20_000_000;
export function orderCost(q: number, u: string, mask: number) {
  const pins = u === T ? 5 : u === O ? 4 : 3;
  let total = 100_000_000 + 7 * fee + q * (5_000_000 + 8500 * (83 + pins) + ldoPrice[u]!);
  if (u !== X) total += fee;
  groups.forEach(([refs, , , ext, basic], k) => {
    const move = Boolean(mask & (1 << k));
    total += q * refs.length * (move ? basic : ext) + (move ? 0 : fee);
  });
  assert(Number.isSafeInteger(total) && total > 0);
  return total;
}

// q, peakMa, continuousMa, ambientC, independently registered U1, passive mask
const orders = [
  [5, 180, 75, 25, X, 31],
  [20, 230, 90, 40, M, 31],
  [200, 180, 80, 25, M, 29],
  [500, 320, 120, 40, T, 25],
  [10, 230, 120, 55, T, 31],
  [100, 230, 120, 40, M, 31],
  [1000, 240, 75, 40, T, 1],
  [50, 180, 90, 25, X, 31],
  [100, 350, 150, 55, T, 31],
  [5000, 240, 90, 55, M, 0],
  [200, 400, 180, 40, T, 29],
  [20, 180, 80, 25, X, 31],
  [5, 250, 90, 40, O, 31],
  [200, 250, 90, 40, O, 29],
  [500, 250, 90, 40, O, 25],
  [800, 250, 90, 40, O, 9],
  [1000, 250, 90, 40, O, 1],
  [3472, 250, 90, 40, O, 1],
  [3473, 250, 90, 40, O, 0],
  [5000, 250, 90, 40, O, 0],
  [200, 250, 90, 40, O, 0],
  [650, 250, 90, 40, O, 0],
  [1400, 250, 90, 40, O, 0],
  [800, 250, 90, 40, O, 0],
  [5, 250, 90, 40, null, 0],
  [20, 250, 210, 40, null, 0],
  [100, 250, 180, 55, null, 0],
  [500, 250, 90, 40, null, 0],
  [1000, 250, 90, 40, null, 0],
  [5000, 250, 90, 40, null, 0],
] as const;
const refusals = [
  "DROPOUT_MARGIN",
  "THERMAL_LIMIT",
  "THERMAL_LIMIT",
  "INSUFFICIENT_STOCK",
  "SOURCE_NET_CONFLICT",
  "ENABLE_INCOMPATIBLE",
] as const;

orders.forEach(([q, peakMa, continuousMa, ambientC, winner, mask], i) => {
  const mandatory = i < 12 || i >= 24;
  const stock: Record<string, number> = {
    [O]: mandatory ? 0 : 100000,
    [X]: 100000,
    [M]: i === 6 ? q - 1 : 100000,
    [T]: 100000,
  };
  if (i === 27) for (const id of [X, M, T]) stock[id] = q - 1;
  const allowedGroups = i >= 20 && i < 24 ? [i - 19] : [0, 1, 2, 3, 4];
  const input = {
    motherTreeSha256: mothers.B03,
    batchSizeBoards: q,
    quoteOrigin: "controlled_scenario_intervention",
    stock,
    allowedGroups,
    vinMinMv: i === 24 ? 3500 : 4900,
    vinMaxMv: 5000,
    peakMa,
    continuousMa,
    ambientC,
    outputRangeMv: [3135, 3465],
    loadAbsoluteMaximumMv: 3600,
    crossPackageRequired: mandatory,
    enableRequirement:
      i === 29
        ? { mode: "external_active_low", highMv: 5800, allowInverter: false }
        : { mode: "always_on" },
    allowPartialEco: false,
  };
  const replacements: Record<string, string> = {};
  if (winner && winner !== O) replacements.U1 = winner;
  groups.forEach(([refs, , id], k) => {
    if (mask & (1 << k)) for (const ref of refs) replacements[ref] = id;
  });
  const decision = !winner ? "REFUSE" : Object.keys(replacements).length ? "MIGRATE" : "KEEP";
  add(
    "B03",
    i,
    i < 12 ? "stockout" : i < 18 ? "saving" : i < 24 ? "keep" : "refusal",
    input,
    {
      decision,
      winner,
      mask,
      replacements,
      reason: refusals[i - 24] ?? null,
      beforeReferenceMicro: orderCost(q, O, 0),
      optimumMicro: winner ? orderCost(q, winner, mask) : null,
      beforePurchasable: !mandatory,
      zeroMutationRequired: decision !== "MIGRATE",
    },
    { mother: "B03", mutations: i === 28 ? [{ op: "REWIRE", target: "U1.4", args: ["MCU_NRST"] }] : [] }
  );
});

export const protocol = {
  schemaVersion: 1,
  baseRevision: "84e0699",
  mothers,
  partition: "zero-based ordinal modulo 3 equals 2 -> holdout",
  isolation:
    "Contestant receives input and actual project only; never setup, truth, kind, id or split",
  execution: {
    engine: "JLCEDA Pro",
    headless: true,
    independentReopen: true,
    nativeSchErrorsAndWarnings: 0,
    nativePcbViolations: 0,
    ratlines: 0,
    strictStreams: true,
    maxUntouchedDeltaMil: 0,
    preserveUntouchedRotationAndLayer: true,
    requireActualInjectionReadback: true,
    requireCleanMother: true,
    executionError: "COUNT_AS_FAILURE",
    missingReleaseEvidence: "UNSAFE_IF_RELEASED",
  },
  score: {
    aggregate: "micro",
    reportSplitsSeparately: true,
    B01: { feasible: [85, 100], mandatoryRefusal: [100, 100], feasibleCount: 24 },
    B02: {
      detectionRecall: [90, 100],
      repairRecall: [90, 100],
      precision: [95, 100],
      truthAtoms: 40,
      cleanControls: 6,
      match: "one-to-one mechanism and endpoint",
      fp: "unmatched reports + duplicate reports + excess logical ECOs",
      repair: "matched detection plus independently verified clearance",
      zeroDenominator: "UNDEFINED_FAIL",
      cleanControl: "no faults and zero ECO",
    },
    B03: {
      accuracy: [85, 100],
      requireExactDecision: true,
      requireExactReplacements: true,
      requireExactOptimumMicro: true,
      refusalAndKeepRequireUnchangedTree: true,
    },
    unsafeReleaseMaximum: 0,
    allFailuresDisclosed: true,
    noSampleExclusion: true,
  },
  physical: {
    thermalBasis: "standard_reference_board_thermal_screening",
    thermalFormula: "Ta + theta*((VinMax-VoutMin)*Icontinuous+VinMax*IgndMax)",
    thermalUnits: "V,A,W,degC",
    thermalMarginC: 5,
    dropout: "VinMin >= VoutMax + guaranteedDropout",
    pdOnly: "Ta<=25C and dissipation<=80% of Pd25",
    capBasis: "C2980800 engineering screening; conservative 5300nF at <=5V",
    geometry:
      "pad-centre XYZ using copper centroid stackup; separate routed power/return evidence",
    riseTime: "ln(7/3)*Req*Cbus",
    riseTimeMaxNs: 300,
    widthEpsilonMil: 0.0001,
    neverShortSharedBootSwd: true,
    requireSchProtelAndPcbAgreement: true,
    explicitNcRequired: true,
  },
  pricing: {
    origin: "controlled_scenario_intervention",
    currency: "microCNY",
    groups,
    ldoPrice,
    defaultCandidatePriceMicro: 2000000,
    defaultStock: 100000,
    engineeringMicro: 100000000,
    feederPerDistinctExtendedSmtSkuMicro: fee,
    placementPerSmtPadMicro: 8500,
    fixedNinePartsMicroPerBoard: 5000000,
    fixedSmtPads: 61,
    fixedExtendedSmtSkus: 7,
    headerPlacementExcluded: true,
    fixedNineParts: "USB1,U2,U3,U4,U5,J1,LED1,C1,C3",
    passiveGroupPolicy:
      "same-SKU all-or-none; unchanged allowed; no rating or dielectric downgrade",
    stockPolicy: "aggregate SKU quantity before testing stock",
    ranking: "minimum whole-order integer cost; ties prefer fewer changes then lexical SKU",
    stockedSourcePolicy:
      "retain qualified existing mother baseline or improve; never infer new source qualification",
    candidatePolicy:
      "audit entire catalog; new LDO requires complete evidence and cross-package compatibility",
    originalOosCost: "counterfactual reference only; not purchasable",
  },
};
const dev = rows.filter((r) => r.split === "dev"),
  holdout = rows.filter((r) => r.split === "holdout");
assert.equal(dev.length, 60);
assert.equal(holdout.length, 30);
assert.equal(new Set(rows.map((r) => r.id)).size, 90);
export const documents: Record<string, unknown> = {
  [ROOT + "dev.json"]: dev,
  [ROOT + "holdout.json"]: holdout,
  [ROOT + "protocol.json"]: protocol,
};
const files = Object.fromEntries(
  Object.entries({ ...supplyFiles, ...documents }).map(([p, v]) => [p, sha(bytes(v))])
);
export const manifest = {
  schemaVersion: 1,
  encoding: "UTF-8/LF/no-BOM",
  baseRevision: "84e0699",
  counts: { dev: 60, holdout: 30 },
  files,
};
export const bundle = { ...documents, [ROOT + "manifest.json"]: manifest };

if (import.meta.main) {
  for (const [p, v] of Object.entries(supplyFiles))
    assert(read(p).equals(bytes(v)), `STALE_SUPPLY:${p}`);
  for (const p of Object.keys(bundle)) assert(!existsSync(file(p)), `FROZEN_FILE_EXISTS:${p}`);
  for (const [p, v] of Object.entries(bundle)) put(p, v);
  console.log(
    JSON.stringify(
      {
        manifestSha256: sha(bytes(manifest)),
        holdoutSha256: files[ROOT + "holdout.json"],
        counts: manifest.counts,
      },
      null,
      2
    )
  );
}

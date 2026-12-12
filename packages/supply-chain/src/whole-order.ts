import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { EcoOperation, HardwareContractDocument } from "../../contract-ir/src/index.ts";

export interface SupplyInput {
  batchSizeBoards: number;
  stock: Record<string, number>;
  allowedGroups: number[];
  vinMinMv: number;
  vinMaxMv: number;
  peakMa: number;
  continuousMa: number;
  ambientC: number;
  outputRangeMv: [number, number];
  loadAbsoluteMaximumMv: number;
  crossPackageRequired: boolean;
  enableRequirement: {
    mode: string;
    highMv?: number;
    allowInverter?: boolean;
  };
  quoteOrigin: string;
  allowPartialEco: boolean;
}

export interface ObservedSupplyBoard {
  components: Record<string, string>;
  u1PinNets: Record<string, string>;
}

interface Part {
  lcsc: string;
  role: "ldo" | "resistor" | "capacitor";
  mpn: string;
  deviceUuid: string;
  libraryUuid: string;
  footprintUuid: string;
  footprintName: string;
  assemblyTier: "basic" | "extended";
  properties: Record<string, string>;
  pinout: [string, string][];
}

type Group = [string[], string, string, number, number];

interface Catalog {
  schemaVersion: number;
  parts: Part[];
  ratings: Record<string, (number | null)[]>;
  electrical: Record<string, (string | number | null)[]>;
  pdAt25Mw: Record<string, number>;
  thermalMarginC: number;
  pdOnlyPolicy: {
    maximumAmbientC: number;
    maximumUtilizationPct: number;
  };
  ceramicCompatibility: Record<string, string>;
  explicitRestrictions: Record<string, string>;
  bulkEvidence: Record<
    string,
    {
      effectiveScreenNfAt5000Mv: number;
      typicalEsrMilliOhm: [number, number];
    }
  >;
}

interface Pricing {
  origin: string;
  currency: string;
  groups: Group[];
  ldoPrice: Record<string, number>;
  defaultStock: number;
  defaultCandidatePriceMicro: number;
  engineeringMicro: number;
  feederPerDistinctExtendedSmtSkuMicro: number;
  placementPerSmtPadMicro: number;
  fixedNinePartsMicroPerBoard: number;
  fixedSmtPads: number;
  fixedExtendedSmtSkus: number;
}

export interface WholeOrderLdoAudit {
  lcsc: string;
  mpn: string;
  approved: boolean;
  physicallyEligible: boolean;
  rejectionReasons: string[];
  lossNw: number | null;
  referenceTjC: number | null;
  stock: number;
}

export interface WholeOrderPassiveAudit {
  lcsc: string;
  compatibleGroups: number[];
  eligibleGroups: number[];
}

export interface WholeOrderCost {
  engineeringMicro: number;
  materialsMicro: number;
  placementMicro: number;
  feederMicro: number;
  totalMicro: number;
  smtPadsPerBoard: number;
  extendedSkuCount: number;
  quantities: Record<string, number>;
}

export interface WholeOrderPlan {
  decision: "MIGRATE" | "KEEP" | "REFUSE";
  winnerLdo: string | null;
  mask: number;
  replacements: Record<string, string>;
  optimumMicro: number | null;
  refusalReason: string | null;
  ecoPlan: EcoOperation[];
  ldoAudits: WholeOrderLdoAudit[];
  passiveAudits: WholeOrderPassiveAudit[];
  evaluatedCount: number;
  cost: WholeOrderCost | null;
  quoteOrigin: string;
  thermalBasis: string;
}

const SOURCE = "C2891839";
const FIXED: Readonly<Record<string, string>> = Object.freeze({
  USB1: "C165948",
  U2: "C529330",
  U3: "C2977777",
  U4: "C2909890",
  U5: "C7519",
  J1: "C2691448",
  LED1: "C72043",
  C1: "C2980800",
  C3: "C2980800",
});

function loadPublic<T>(path: string, digest: string): T {
  const data = readFileSync(new URL("../../../fixtures/" + path, import.meta.url));
  assert.equal(
    createHash("sha256").update(data).digest("hex"),
    digest,
    `PUBLIC_DATA_DRIFT:${path}`
  );
  return JSON.parse(data.toString("utf8")) as T;
}

function loadDomain() {
  const catalog = loadPublic<Catalog>(
    "supply-3c/v1/specs/catalog-specs.json",
    "22ce2a153dee7bf815fcfee6c18dc63108e0b1e00e4e2c27037452ef9dc4b965"
  );
  const pricing = loadPublic<{ pricing: Pricing }>(
    "stress-3c/v1/protocol.json",
    "0c90f6b01c87424b523197f6fd0d079504575a36526457477bccf118f7726153"
  ).pricing;
  const byId = new Map(catalog.parts.map((p) => [p.lcsc, p]));
  assert.equal(catalog.schemaVersion, 2);
  assert.equal(catalog.parts.length, 45);
  assert.equal(byId.size, 45);
  assert.equal(catalog.parts.filter((p) => p.role === "ldo").length, 13);
  assert.equal(pricing.currency, "microCNY");
  assert.equal(pricing.groups.length, 5);
  for (const p of catalog.parts) {
    assert(/^C(?!99)[1-9]\d*$/.test(p.lcsc));
    assert(/^[a-f0-9]{32}$/.test(p.deviceUuid));
    assert(/^[a-f0-9]{32}$/.test(p.footprintUuid));
    assert.equal(p.libraryUuid, "0819f05c4eef4c71ace90d822a990e87");
    assert(p.mpn && p.footprintName);
    assert.equal(new Set(p.pinout.map((x) => x[0])).size, p.pinout.length);
  }
  return { catalog, pricing, byId };
}

type Domain = ReturnType<typeof loadDomain>;
let cached: Domain | undefined;

function domain(): Domain {
  return (cached ??= loadDomain());
}

function observation(
  board: ObservedSupplyBoard | HardwareContractDocument
): ObservedSupplyBoard | "SOURCE_NET_CONFLICT" | null {
  if (!board || typeof board !== "object") return null;
  if ("u1PinNets" in board)
    return Array.isArray(board.components) ? null : board;

  if (!Array.isArray(board.components)) return null;
  const components = board.components;
  const u = components.find((c) => c.designator === "U1");
  if (!u || new Set(components.map((c) => c.designator)).size !== components.length)
    return null;
  if (u.pins.length !== 4 || new Set(u.pins.map((p) => p.pinNumber)).size !== 4)
    return "SOURCE_NET_CONFLICT";

  const nets: Record<string, string> = {};
  for (const pin of u.pins) {
    const k = pin.pinNumber;
    const net = pin.connectedNet.observed?.trim();
    if (!["1", "2", "3", "4"].includes(k) || !net || pin.padNumber !== k)
      return "SOURCE_NET_CONFLICT";
    if (u.pcbPlacement) {
      const pads = u.pcbPlacement.pads.filter((p) => p.padNumber === k);
      if (!pads.length || pads.some((p) => p.netName.trim() !== net))
        return "SOURCE_NET_CONFLICT";
    }
    nets[k] = net;
  }
  return {
    components: Object.fromEntries(
      components.map((c) => [c.designator, c.lcscPartNumber.observed?.trim() ?? ""])
    ),
    u1PinNets: nets,
  };
}

function validInput(a: SupplyInput, p: Pricing): boolean {
  if (!a || !a.stock || typeof a.stock !== "object" || Array.isArray(a.stock))
    return false;
  if (!Array.isArray(a.outputRangeMv) || a.outputRangeMv.length !== 2)
    return false;
  const values = [
    a.batchSizeBoards,
    a.vinMinMv,
    a.vinMaxMv,
    a.peakMa,
    a.continuousMa,
    a.ambientC,
    ...a.outputRangeMv,
    a.loadAbsoluteMaximumMv,
  ];
  return (
    values.every(Number.isSafeInteger) &&
    a.batchSizeBoards > 0 &&
    a.batchSizeBoards <= 1_000_000 &&
    a.vinMinMv > 0 &&
    a.vinMinMv <= a.vinMaxMv &&
    a.vinMaxMv <= 100_000 &&
    a.peakMa >= a.continuousMa &&
    a.continuousMa > 0 &&
    a.peakMa <= 100_000 &&
    a.ambientC >= -55 &&
    a.ambientC <= 150 &&
    a.outputRangeMv[0] > 0 &&
    a.outputRangeMv[0] <= a.outputRangeMv[1] &&
    a.loadAbsoluteMaximumMv >= a.outputRangeMv[0] &&
    a.quoteOrigin === p.origin &&
    a.allowPartialEco === false &&
    typeof a.crossPackageRequired === "boolean" &&
    typeof a.enableRequirement?.mode === "string" &&
    (a.enableRequirement.highMv === undefined ||
      (Number.isSafeInteger(a.enableRequirement.highMv) && a.enableRequirement.highMv >= 0)) &&
    Array.isArray(a.allowedGroups) &&
    new Set(a.allowedGroups).size === a.allowedGroups.length &&
    a.allowedGroups.every((k) => Number.isInteger(k) && k >= 0 && k < p.groups.length) &&
    Object.entries(a.stock).every(
      ([id, n]) => /^C(?!99)[1-9]\d*$/.test(id) && Number.isSafeInteger(n) && n >= 0
    )
  );
}

function measuredNumber(v: string | undefined, unit: string): number {
  if (!v || !v.endsWith(unit)) return NaN;
  const n = v.slice(0, -unit.length).replace(/^±/, "");
  return /^\d+(?:\.\d+)?$/.test(n) ? Number(n) : NaN;
}

function resistorVoltage(p: Part): number {
  const props = p.properties;
  const v =
    props["Voltage-Supply(Max)"] ??
    /(?:最大工作电压|工作电压):(\d+(?:\.\d+)?V)/.exec(props.Description ?? "")?.[1];
  return measuredNumber(v, "V");
}

function compatible(original: Part, candidate: Part): boolean {
  if (
    original.role !== candidate.role ||
    original.footprintUuid !== candidate.footprintUuid ||
    original.pinout.length !== 2 ||
    candidate.pinout.length !== 2
  )
    return false;
  const a = original.properties,
    b = candidate.properties;
  if (!a.Value || a.Value !== b.Value) return false;
  if (!(measuredNumber(b.Tolerance, "%") <= measuredNumber(a.Tolerance, "%")))
    return false;
  if (original.role === "resistor") {
    return (
      measuredNumber(b["Power(Watts)"], "mW") >= measuredNumber(a["Power(Watts)"], "mW") &&
      resistorVoltage(candidate) >= resistorVoltage(original) &&
      a["Temperature Coefficient"] === b["Temperature Coefficient"]
    );
  }
  if (original.role !== "capacitor") return false;
  const volts = (x: Record<string, string>) =>
    measuredNumber(x["Voltage Rating"] ?? x["Voltage Rated"], "V");
  return (
    volts(b) >= volts(a) &&
    Boolean(a["Temperature Coefficient"]) &&
    b["Temperature Coefficient"] === a["Temperature Coefficient"]
  );
}

function pinSignature(p: Part): string {
  return [...p.pinout]
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([n, name]) => n + ":" + name.toUpperCase())
    .join("|");
}

function supportedMapping(p: Part): boolean {
  const signature = pinSignature(p);
  if (p.lcsc === "C5446" || p.lcsc === "C39051")
    return signature === "1:GND|2:VOUT|3:VIN";
  if (p.lcsc === "C404027")
    return signature === "1:IN|2:GND|3:EN|4:NC|5:OUT";
  return false;
}

function inspectLdo(
  part: Part,
  input: SupplyInput,
  c: Catalog,
  available: number
): WholeOrderLdoAudit {
  const id = part.lcsc;
  const failures = new Set<string>();
  let lossNw: number | null = null;
  let referenceTjC: number | null = null;

  if (id === SOURCE) {
    // Retention only within the qualified legacy motherboard envelope.
    // This is not a new manufacturer guarantee or substitution approval.
    if (input.crossPackageRequired) failures.add("EXISTING_MOTHER_ONLY");
    if (input.vinMinMv < 4900 || input.vinMaxMv > 5000)
      failures.add("SOURCE_VIN_UNPROVEN");
    if (input.peakMa > 250 || input.continuousMa > 150)
      failures.add("SOURCE_LOAD_UNPROVEN");
    if (input.ambientC < 25 || input.ambientC > 40)
      failures.add("SOURCE_THERMAL_UNPROVEN");
    if (
      input.outputRangeMv[0] > 3135 ||
      input.outputRangeMv[1] < 3465 ||
      input.loadAbsoluteMaximumMv < 3465
    )
      failures.add("SOURCE_OUTPUT_UNPROVEN");
  } else {
    const r = c.ratings[id],
      e = c.electrical[id];
    const restriction = c.explicitRestrictions[id];
    if (restriction) failures.add(restriction);
    if (/^SOT-223/.test(part.footprintName)) failures.add("SAME_PACKAGE");
    if (!supportedMapping(part)) failures.add("PIN_MAPPING_UNQUALIFIED");

    const rawV = measuredNumber(part.properties["Output Voltage"], "V");
    const rawVin = measuredNumber(part.properties["Voltage - Supply"], "V");
    if (Number.isFinite(rawV)) {
      if (rawV * 1000 < input.outputRangeMv[0] || rawV * 1000 > input.outputRangeMv[1])
        failures.add("OUTPUT_WINDOW");
      if (rawV * 1000 > input.loadAbsoluteMaximumMv)
        failures.add("DOWNSTREAM_OVERVOLTAGE");
    }
    if (Number.isFinite(rawVin) && rawVin * 1000 < input.vinMaxMv)
      failures.add("VIN_RANGE");

    const required = [
      r?.[0],
      r?.[1],
      r?.[2],
      r?.[3],
      r?.[4],
      r?.[6],
      e?.[1],
      e?.[2],
      e?.[3],
      e?.[4],
      e?.[5],
      e?.[6],
      e?.[8],
    ];
    if (!r || !e || !required.every((v) => typeof v === "number" && Number.isFinite(v))) {
      failures.add("GUARANTEED_DATA_MISSING");
    } else {
      const [vinMax, vout, rated, dropout, testCurrent, theta, tjMax] = r;
      const accuracy = e[3] as number;
      const groundUa = e[8] as number;
      const lowUv = (vout! * (10000 - accuracy)) / 10;
      const highUv = (vout! * (10000 + accuracy)) / 10;
      assert(Number.isSafeInteger(lowUv) && Number.isSafeInteger(highUv));

      if (input.vinMinMv < (e[1] as number) || input.vinMaxMv > Math.min(vinMax!, e[2] as number))
        failures.add("VIN_RANGE");
      if (lowUv < input.outputRangeMv[0] * 1000 || highUv > input.outputRangeMv[1] * 1000)
        failures.add("OUTPUT_WINDOW");
      if (highUv > input.loadAbsoluteMaximumMv * 1000)
        failures.add("DOWNSTREAM_OVERVOLTAGE");
      if (input.peakMa > rated!) failures.add("CURRENT_LIMIT");
      if (input.peakMa > testCurrent!) failures.add("DROPOUT_LOAD_UNPROVEN");
      if (input.vinMinMv * 1000 < highUv + dropout! * 1000)
        failures.add("DROPOUT_MARGIN");

      // Reference-board screening only; no custom-PCB junction guarantee.
      lossNw =
        Math.max(0, input.vinMaxMv * 1000 - lowUv) * input.continuousMa +
        input.vinMaxMv * groundUa;
      assert(Number.isSafeInteger(lossNw));

      if (typeof theta === "number" && theta > 0) {
        const theta10 = Math.round(theta * 10);
        assert(theta10 / 10 === theta);
        const rise = BigInt(theta10) * BigInt(lossNw);
        const allowed = BigInt(tjMax! - c.thermalMarginC - input.ambientC) * 10_000_000_000n;
        referenceTjC = input.ambientC + Number(rise) / 1e10;
        if (rise > allowed) failures.add("THERMAL_LIMIT");
      } else {
        const pd = c.pdAt25Mw[id];
        if (!pd) failures.add("THERMAL_UNPROVEN");
        else if (
          input.ambientC > c.pdOnlyPolicy.maximumAmbientC ||
          lossNw > pd * c.pdOnlyPolicy.maximumUtilizationPct * 10000
        )
          failures.add("THERMAL_LIMIT");
      }

      const bulk = c.bulkEvidence.C2980800!;
      if (input.vinMaxMv > 5000) failures.add("CAP_BIAS_UNPROVEN");
      if (
        (e[4] as number) > bulk.effectiveScreenNfAt5000Mv ||
        (e[5] as number) > bulk.effectiveScreenNfAt5000Mv
      )
        failures.add("CAP_STABILITY");
      if (
        (e[6] as number) > bulk.typicalEsrMilliOhm[0] ||
        (typeof e[7] === "number" && e[7] < bulk.typicalEsrMilliOhm[1])
      )
        failures.add("ESR_WINDOW");
      if (e[7] === null && !c.ceramicCompatibility[id])
        failures.add("ESR_UNPROVEN");

      if (e[10] === "high") {
        const driveHi = input.enableRequirement.highMv ?? input.vinMaxMv;
        if (
          typeof e[11] !== "number" ||
          typeof e[12] !== "number" ||
          typeof e[13] !== "number" ||
          typeof e[14] !== "number" ||
          input.vinMinMv < e[11] ||
          driveHi > e[13] ||
          driveHi > e[14] ||
          input.vinMaxMv > e[13]
        )
          failures.add("ENABLE_VOLTAGE");
      } else if (e[10] !== "none") failures.add("ENABLE_POLARITY");
    }
  }

  if (input.enableRequirement.mode !== "always_on")
    failures.add("ENABLE_INCOMPATIBLE");
  const physicallyEligible = failures.size === 0;
  if (available < input.batchSizeBoards) failures.add("INSUFFICIENT_STOCK");

  return {
    lcsc: id,
    mpn: part.mpn,
    approved: failures.size === 0,
    physicallyEligible,
    rejectionReasons: [...failures],
    lossNw,
    referenceTjC,
    stock: available,
  };
}

function bindings(p: Part) {
  const sorted = [...p.pinout].sort(([a], [b]) => Number(a) - Number(b));
  if (p.role !== "ldo") {
    return sorted.map(([pinNumber, pinName]) => ({
      pinNumber,
      pinName,
      semanticRole: "PASSIVE",
      disposition: "PRESERVE_PIN",
      sourcePinNumber: pinNumber,
      rationale: "Preserve the observed source-terminal net.",
    }));
  }
  assert(supportedMapping(p), "UNQUALIFIED_PIN_MAP");
  const roles =
    p.lcsc === "C404027"
      ? ["POWER_INPUT", "GROUND", "ENABLE_ACTIVE_HIGH", "NO_CONNECT", "POWER_OUTPUT"]
      : ["GROUND", "POWER_OUTPUT", "POWER_INPUT"];
  const nets = p.lcsc === "C404027" ? ["VBUS", "GND", "VBUS", "", "3V3"] : ["GND", "3V3", "VBUS"];

  return sorted.map(([pinNumber, pinName]) => {
    const i = Number(pinNumber) - 1,
      targetNet = nets[i]!;
    return {
      pinNumber,
      pinName,
      semanticRole: roles[i]!,
      disposition: targetNet ? "CONNECT_NET" : "NO_CONNECT",
      ...(targetNet ? { targetNet } : {}),
      rationale: targetNet ? `Bind ${pinName} to ${targetNet}` : "Explicit isolated NC",
    };
  });
}

function synthesize(
  source: Record<string, string>,
  replacements: Record<string, string>,
  byId: Map<string, Part>
): EcoOperation[] {
  return Object.entries(replacements)
    .sort(([a], [b]) => (a === "U1" ? -1 : b === "U1" ? 1 : a < b ? -1 : a > b ? 1 : 0))
    .map(([d, id], i) => {
      const p = byId.get(id)!;
      const old = byId.get(source[d]!)!;
      const l2 = d === "U1";
      assert(p && old && p.lcsc !== old.lcsc);
      return {
        opId: `ECO-${l2 ? "L2" : "L1"}-${String(i + 1).padStart(2, "0")}`,
        kind: "REPLACE_COMPONENT",
        targetRef: d,
        reversible: true,
        addressesViolationIds: [l2 ? "SUPPLY_REGULATOR" : "SUPPLY_ORDER_COST"],
        rationale: `${l2 ? "跨封装稳压器迁移" : "同封装整组换料"}：${old.mpn} → ${p.mpn}`,
        payload: {
          migrationLevel: l2
            ? "L2_CROSS_PACKAGE_IC"
            : p.assemblyTier === "basic"
              ? "L1_BASIC_CONSOLIDATION"
              : "L1_SAME_FOOTPRINT",
          oldLcsc: old.lcsc,
          oldMpn: old.mpn,
          newLcsc: id,
          newMpn: p.mpn,
          newValue: l2 ? p.mpn : p.properties.Value,
          deviceUuid: p.deviceUuid,
          libraryUuid: p.libraryUuid,
          footprintUuid: p.footprintUuid,
          footprintName: p.footprintName,
          newFootprint: p.footprintName,
          assemblyTier: p.assemblyTier,
          pinBindings: bindings(p),
        },
      };
    });
}

export function planWholeOrder(
  board: ObservedSupplyBoard | HardwareContractDocument,
  a: SupplyInput
): WholeOrderPlan {
  const { catalog: c, pricing: p, byId } = domain();
  const ldoAudits: WholeOrderLdoAudit[] = [];
  const passiveAudits: WholeOrderPassiveAudit[] = [];
  let evaluatedCount = 0;

  const refuse = (reason: string): WholeOrderPlan => ({
    decision: "REFUSE",
    winnerLdo: null,
    mask: 0,
    replacements: {},
    optimumMicro: null,
    refusalReason: reason,
    ecoPlan: [],
    ldoAudits,
    passiveAudits,
    evaluatedCount,
    cost: null,
    quoteOrigin: p.origin,
    thermalBasis: "standard_reference_board_thermal_screening",
  });

  const observed = observation(board);
  if (observed === "SOURCE_NET_CONFLICT") return refuse("SOURCE_NET_CONFLICT");
  if (!observed) return refuse("INVALID_OBSERVATION");
  const n = observed.u1PinNets;
  if (
    !n ||
    Object.keys(n).length !== 4 ||
    !["1", "2", "3", "4"].every((k) => Object.hasOwn(n, k)) ||
    n["1"] !== "GND" ||
    n["3"] !== "VBUS" ||
    n["2"] !== "3V3" ||
    n["4"] !== n["2"]
  )
    return refuse("SOURCE_NET_CONFLICT");

  const expected: Record<string, string> = { ...FIXED, U1: SOURCE };
  for (const [refs, id] of p.groups) for (const d of refs) expected[d] = id;

  if (
    !observed.components ||
    Object.keys(observed.components).length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([d, id]) => !Object.hasOwn(observed.components, d) || observed.components[d] !== id
    )
  )
    return refuse("UNSUPPORTED_SOURCE_BOM");

  if (!validInput(a, p)) return refuse("INVALID_SUPPLY_INPUT");

  const q = a.batchSizeBoards;
  const stock = (id: string) => (Object.hasOwn(a.stock, id) ? a.stock[id]! : p.defaultStock);
  const prices = new Map<string, number>(Object.entries(p.ldoPrice));
  for (const [, src, dst, x, y] of p.groups) {
    prices.set(src, x);
    prices.set(dst, y);
  }

  for (const part of c.parts) {
    if (part.role === "ldo") {
      ldoAudits.push(inspectLdo(part, a, c, stock(part.lcsc)));
      continue;
    }
    const compatibleGroups = p.groups.flatMap(([, src], k) =>
      compatible(byId.get(src)!, part) ? [k] : []
    );
    const eligibleGroups = compatibleGroups.filter(
      (k) => a.allowedGroups.includes(k) || p.groups[k]![1] === part.lcsc
    );
    passiveAudits.push({ lcsc: part.lcsc, compatibleGroups, eligibleGroups });
  }
  assert.equal(ldoAudits.length + passiveAudits.length, 45);

  if (a.enableRequirement.mode !== "always_on") return refuse("ENABLE_INCOMPATIBLE");

  const chipChoices = ldoAudits.filter((x) => x.approved).map((x) => x.lcsc);
  if (!chipChoices.length) {
    if (ldoAudits.some((x) => x.physicallyEligible)) return refuse("INSUFFICIENT_STOCK");
    const qualified = ldoAudits.filter(
      (x) => x.lcsc !== SOURCE && supportedMapping(byId.get(x.lcsc)!)
    );
    const stages = [
      "VIN_RANGE",
      "OUTPUT_WINDOW",
      "DOWNSTREAM_OVERVOLTAGE",
      "CURRENT_LIMIT",
      "DROPOUT_LOAD_UNPROVEN",
      "DROPOUT_MARGIN",
      "CAP_BIAS_UNPROVEN",
      "CAP_STABILITY",
      "ESR_WINDOW",
      "ESR_UNPROVEN",
      "ENABLE_VOLTAGE",
      "THERMAL_LIMIT",
    ];
    let remaining = qualified;
    for (const code of stages) {
      const next = remaining.filter((x) => !x.rejectionReasons.includes(code));
      if (remaining.length && !next.length) return refuse(code);
      remaining = next;
    }
    return refuse("NO_FEASIBLE_ALTERNATIVE");
  }

  const choices = p.groups.map(([, src], k) => {
    const ids = passiveAudits.filter((x) => x.eligibleGroups.includes(k)).map((x) => x.lcsc);
    assert(ids.includes(src), "ORIGINAL_PASSIVE_NOT_REPRESENTABLE");
    return ids;
  });

  type Candidate = {
    winnerLdo: string;
    mask: number;
    replacements: Record<string, string>;
    cost: WholeOrderCost;
    changes: number;
    lexical: string;
  };
  const feasible: Candidate[] = [];
  const integer = (v: bigint) => {
    assert(v >= 0n && v <= BigInt(Number.MAX_SAFE_INTEGER), "COST_OVERFLOW");
    return Number(v);
  };

  function evaluate(selected: string[]) {
    evaluatedCount++;
    const winner = selected[0]!;
    const replacements: Record<string, string> = {};
    if (winner !== SOURCE) replacements.U1 = winner;
    let mask = 0;
    p.groups.forEach(([refs, src], k) => {
      const id = selected[k + 1]!;
      if (src === id) return;
      mask |= 1 << k;
      for (const ref of refs) replacements[ref] = id;
    });

    const bom = { ...observed!.components, ...replacements };
    const quantities = new Map<string, number>();
    const feeders = new Set<string>();
    let material = BigInt(p.fixedNinePartsMicroPerBoard);
    let pads = p.fixedSmtPads;

    for (const [d, id] of Object.entries(bom)) {
      quantities.set(id, (quantities.get(id) ?? 0) + q);
      if (Object.hasOwn(FIXED, d)) continue;
      const part = byId.get(id)!;
      if (part.assemblyTier === "extended") feeders.add(id);
      pads += part.pinout.length;
      material += BigInt(prices.get(id) ?? p.defaultCandidatePriceMicro);
    }

    // Stock is checked only after aggregating the entire final BOM.
    for (const [id, qty] of quantities) if (stock(id) < qty) return;

    const extendedSkuCount = p.fixedExtendedSmtSkus + feeders.size;
    const engineering = BigInt(p.engineeringMicro);
    const materials = material * BigInt(q);
    const placement = BigInt(pads) * BigInt(q) * BigInt(p.placementPerSmtPadMicro);
    const feeder = BigInt(extendedSkuCount) * BigInt(p.feederPerDistinctExtendedSmtSkuMicro);
    const total = engineering + materials + placement + feeder;

    feasible.push({
      winnerLdo: winner,
      mask,
      replacements,
      changes: Object.keys(replacements).length,
      lexical: selected.join("|"),
      cost: {
        engineeringMicro: integer(engineering),
        materialsMicro: integer(materials),
        placementMicro: integer(placement),
        feederMicro: integer(feeder),
        totalMicro: integer(total),
        smtPadsPerBoard: pads,
        extendedSkuCount,
        quantities: Object.fromEntries(quantities),
      },
    });
  }

  const domains = [chipChoices, ...choices];
  function visit(i: number, selected: string[]) {
    if (i === domains.length) {
      evaluate(selected);
      return;
    }
    for (const id of domains[i]!) {
      selected.push(id);
      visit(i + 1, selected);
      selected.pop();
    }
  }
  visit(0, []);

  if (!feasible.length) return refuse("INSUFFICIENT_STOCK");
  feasible.sort(
    (x, y) =>
      x.cost.totalMicro - y.cost.totalMicro ||
      x.changes - y.changes ||
      (x.lexical < y.lexical ? -1 : x.lexical > y.lexical ? 1 : 0)
  );

  const best = feasible[0]!;
  const ecoPlan = synthesize(observed.components, best.replacements, byId);
  return {
    decision: ecoPlan.length ? "MIGRATE" : "KEEP",
    winnerLdo: best.winnerLdo,
    mask: best.mask,
    replacements: best.replacements,
    optimumMicro: best.cost.totalMicro,
    refusalReason: null,
    ecoPlan,
    ldoAudits,
    passiveAudits,
    evaluatedCount,
    cost: best.cost,
    quoteOrigin: p.origin,
    thermalBasis: "standard_reference_board_thermal_screening",
  };
}

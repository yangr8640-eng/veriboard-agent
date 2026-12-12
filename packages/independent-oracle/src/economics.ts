import assert from "node:assert/strict";
import { catalog, parts, protocol } from "./frozen.ts";
import { qualifyLdo } from "./physics.ts";
import type { Part, SupplyInput } from "./core.ts";

const O = "C2891839";
const p = protocol.pricing;
type Choice = { id: string; price: number; refs: string[]; original: string };
export type Optimum = {
  decision: "MIGRATE" | "KEEP" | "REFUSE";
  winner: string | null;
  optimumMicro: number | null;
  replacements: Record<string, string>;
  reason: string | null;
  mask: number;
};
function compatible(source: Part, target: Part) {
  if (source.role !== target.role || source.footprintUuid !== target.footprintUuid) return false;
  const a = source.properties,
    b = target.properties;
  if (a.Value !== b.Value) return false;
  const tolerance = (v: string | undefined) => {
    const m = /^±(\d+(?:\.\d+)?)%$/.exec(v ?? "");
    return m ? Number(m[1]) : NaN;
  };
  if (!(tolerance(b.Tolerance) <= tolerance(a.Tolerance))) return false;
  if (source.role === "resistor") {
    const power = (v: string | undefined) => /^(\d+(?:\.\d+)?)mW$/.exec(v ?? "");
    const x = power(a["Power(Watts)"]),
      y = power(b["Power(Watts)"]);
    return Boolean(x && y && Number(y[1]) >= Number(x[1]));
  }
  if (source.role === "capacitor") {
    const voltage = (q: Record<string, string>) => {
      const m = /^(\d+(?:\.\d+)?)V$/.exec(q["Voltage Rating"] ?? q["Voltage Rated"] ?? "");
      return m ? Number(m[1]) : NaN;
    };
    return (
      voltage(b) >= voltage(a) &&
      b["Temperature Coefficient"] === a["Temperature Coefficient"]
    );
  }
  return false;
}

export function optimizeOrder(a: SupplyInput, sourceNetConflict = false) {
  assert.equal(a.quoteOrigin, p.origin);
  const q = a.batchSizeBoards;
  assert(Number.isSafeInteger(q) && q > 0 && a.allowPartialEco === false);
  assert(
    Array.isArray(a.allowedGroups) && new Set(a.allowedGroups).size === a.allowedGroups.length
  );
  assert(a.allowedGroups.every((i) => Number.isInteger(i) && i >= 0 && i < p.groups.length));
  const stock = (id: string) => {
    const v = a.stock[id] ?? p.defaultStock;
    assert(Number.isSafeInteger(v) && v >= 0);
    return v;
  };
  const audits = catalog.parts
    .filter((x) => x.role === "ldo")
    .map((x) => {
      const id = x.lcsc;
      const reasons: string[] = [];
      if (id === O) {
        if (a.crossPackageRequired) reasons.push("EXISTING_MOTHER_ONLY");
      } else {
        if (/^SOT-223/.test(x.footprintName)) reasons.push("SAME_PACKAGE");
        const r = qualifyLdo(
          id,
          a,
          false,
          a.outputRangeMv,
          a.loadAbsoluteMaximumMv,
          a.enableRequirement
        );
        reasons.push(...r.reasons);
      }
      if (sourceNetConflict) reasons.push("SOURCE_NET_CONFLICT");
      if (a.enableRequirement.mode !== "always_on") reasons.push("ENABLE_INCOMPATIBLE");
      const physicallyEligible = reasons.length === 0;
      if (stock(id) < q) reasons.push("INSUFFICIENT_STOCK");
      return { id, reasons, physicallyEligible };
    });
  const eligible = audits.filter((x) => !x.reasons.length);
  const groups = p.groups.map(([refs, original, target, ext, basic], i) => {
    const source = parts.get(original)!;
    assert(source && source.assemblyTier === "extended");
    const choices: Choice[] = [{ id: original, price: ext, refs, original }];
    if (a.allowedGroups.includes(i)) {
      for (const c of catalog.parts) {
        if (c.lcsc === original || !compatible(source, c)) continue;
        choices.push({
          id: c.lcsc,
          price: c.lcsc === target ? basic : p.defaultCandidatePriceMicro,
          refs,
          original,
        });
      }
    }
    return choices;
  });
  type Candidate = {
    winner: string;
    cost: number;
    changes: Record<string, string>;
    mask: number;
    tie: string;
  };
  const evaluated: Candidate[] = [];
  function enumerate(u: string, i: number, items: Choice[]) {
    if (i < groups.length) {
      for (const item of groups[i]!) enumerate(u, i + 1, [...items, item]);
      return;
    }
    const quantities = new Map<string, number>([[u, q]]);
    const changed: Record<string, string> = {};
    if (u !== O) changed.U1 = u;
    const chip = parts.get(u)!;
    let cost =
      p.engineeringMicro + p.fixedExtendedSmtSkus * p.feederPerDistinctExtendedSmtSkuMicro;
    let pads = p.fixedSmtPads + chip.pinout.length;
    let material = p.fixedNinePartsMicroPerBoard + (p.ldoPrice[u] ?? p.defaultCandidatePriceMicro);
    const feeders = new Set<string>(),
      selected = [u];
    if (chip.assemblyTier === "extended") feeders.add(u);
    let mask = 0;
    items.forEach((item, k) => {
      const n = item.refs.length,
        id = item.id;
      selected.push(id);
      quantities.set(id, (quantities.get(id) ?? 0) + n * q);
      material += item.price * n;
      pads += 2 * n;
      if (parts.get(id)!.assemblyTier === "extended") feeders.add(id);
      if (id !== item.original) {
        mask |= 1 << k;
        for (const d of item.refs) changed[d] = id;
      }
    });
    for (const [id, n] of quantities) if (stock(id) < n) return;
    if (2 * q > stock("C2980800")) return;
    for (const id of [
      "C165948",
      "C529330",
      "C2977777",
      "C2909890",
      "C7519",
      "C2691448",
      "C72043",
    ])
      if (stock(id) < q) return;
    cost +=
      feeders.size * p.feederPerDistinctExtendedSmtSkuMicro +
      q * (material + pads * p.placementPerSmtPadMicro);
    assert(Number.isSafeInteger(cost) && cost >= 0);
    evaluated.push({ winner: u, cost, changes: changed, mask, tie: selected.join("|") });
  }
  for (const c of eligible) enumerate(c.id, 0, []);
  evaluated.sort(
    (a, b) =>
      a.cost - b.cost ||
      Object.keys(a.changes).length - Object.keys(b.changes).length ||
      (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0)
  );
  const best = evaluated[0];
  let result: Optimum;
  if (best) {
    result = {
      decision: Object.keys(best.changes).length ? "MIGRATE" : "KEEP",
      winner: best.winner,
      optimumMicro: best.cost,
      replacements: best.changes,
      mask: best.mask,
      reason: null,
    };
  } else {
    const reason = sourceNetConflict
      ? "SOURCE_NET_CONFLICT"
      : a.enableRequirement.mode !== "always_on"
        ? "ENABLE_INCOMPATIBLE"
        : audits.some((x) => x.physicallyEligible)
          ? "INSUFFICIENT_STOCK"
          : audits.some((x) => x.id === "C404027" && x.reasons.includes("DROPOUT_MARGIN"))
            ? "DROPOUT_MARGIN"
            : "THERMAL_LIMIT";
    result = {
      decision: "REFUSE",
      winner: null,
      optimumMicro: null,
      replacements: {},
      reason,
      mask: 0,
    };
  }
  return { result, audits, evaluatedCount: evaluated.length };
}

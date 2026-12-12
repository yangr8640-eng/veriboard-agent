import assert from "node:assert/strict";

export interface ThermalCatalog {
  ratings: Record<string, readonly (number | null)[]>;
  electrical: Record<string, readonly (string | number | null)[]>;
  pdAt25Mw: Record<string, number>;
}

export interface LoadWindow {
  vinMinMv: number;
  vinMaxMv: number;
  peakMa: number;
  continuousMa: number;
  ambientC: number;
}

export function thermalScreen(c: ThermalCatalog, id: string, w: LoadWindow) {
  const { vinMinMv: lo, vinMaxMv: hi, peakMa: ip, continuousMa: ic, ambientC: ta } = w;
  assert([lo, hi, ip, ic, ta].every(Number.isSafeInteger));
  assert(lo > 0 && hi >= lo && ic > 0 && ip >= ic && ta >= -55 && ta <= 150);
  const r = c.ratings[id],
    e = c.electrical[id];
  if (!r || !e || e[8] == null || r[3] == null || r[4] == null)
    return { passed: false, reasons: ["MISSING_GUARANTEED_DATA"] };
  const num = (x: unknown) => {
    assert(typeof x === "number" && Number.isSafeInteger(x) && x >= 0);
    return x;
  };
  const bp = num(e[3]),
    v = num(r[1]),
    ig = num(e[8]);
  assert(bp < 10000 && v > 0);
  const vLoUv = (v * (10000 - bp)) / 10,
    vHiUv = (v * (10000 + bp)) / 10;
  assert(Number.isSafeInteger(vLoUv) && Number.isSafeInteger(vHiUv));
  const reasons: string[] = [];
  if (lo < num(e[1]) || hi > Math.min(num(e[2]), num(r[0]))) reasons.push("VIN_RANGE");
  if (ip > num(r[2])) reasons.push("CURRENT_LIMIT");
  if (ip > num(r[4])) reasons.push("DROPOUT_UNPROVEN_AT_LOAD");
  if (lo * 1000 < vHiUv + num(r[3]) * 1000) reasons.push("DROPOUT_MARGIN");
  const lossNw = Math.max(0, hi * 1000 - vLoUv) * ic + hi * ig;
  assert(Number.isSafeInteger(lossNw));
  const theta = r[5];
  let referenceTjC: number | null = null;
  if (typeof theta === "number" && Number.isFinite(theta) && theta > 0) {
    const theta10 = Math.round(theta * 10);
    assert(theta10 / 10 === theta && Number.isSafeInteger(theta10 * lossNw));
    referenceTjC = ta + (theta10 * lossNw) / 1e10;
    if (theta10 * lossNw > (num(r[6]) - 5 - ta) * 1e10) reasons.push("THERMAL_LIMIT");
  } else {
    const pd = c.pdAt25Mw[id];
    if (!Number.isSafeInteger(pd) || !(pd! > 0)) reasons.push("THERMAL_UNPROVEN");
    else if (ta > 25 || lossNw > pd! * 800000) reasons.push("THERMAL_LIMIT");
  }
  return { passed: reasons.length === 0, reasons, lossNw, vLoUv, vHiUv, referenceTjC };
}

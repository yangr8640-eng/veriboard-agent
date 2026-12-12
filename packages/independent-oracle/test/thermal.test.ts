import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { thermalScreen } from "../src/thermal.ts";
import { contentRef } from "../src/evidence.ts";

const raw = readFileSync(
  new URL("../../../fixtures/supply-3c/v1/specs/catalog-specs.json", import.meta.url)
);
assert.equal(
  contentRef(raw),
  "sha256:22ce2a153dee7bf815fcfee6c18dc63108e0b1e00e4e2c27037452ef9dc4b965"
);
const catalog = JSON.parse(raw.toString("utf8"));
const base = { vinMinMv: 4900, vinMaxMv: 5000, peakMa: 150, continuousMa: 100, ambientC: 25 };

test("Pd25 boundary and reference-board thermal screening", () => {
  const check = (id: string, w: Partial<typeof base> = {}) =>
    thermalScreen(catalog, id, { ...base, ...w });
  assert.equal(check("C5446").lossNw, 176615000);
  assert.equal(check("C5446").passed, true);
  assert.equal(check("C5446", { vinMaxMv: 5250 }).lossNw, 201615750);
  assert.equal(check("C5446", { vinMaxMv: 5250 }).passed, false);
  assert.equal(check("C5446", { ambientC: 40 }).passed, false);
  assert.equal(check("C2865116").passed, false);
  assert.equal(check("C82942").passed, false);
  assert.equal(check("C39051", { continuousMa: 120, ambientC: 40 }).passed, true);
  assert.equal(check("C39051", { continuousMa: 120, ambientC: 55 }).passed, false);
  assert.equal(check("C404027", { peakMa: 250, continuousMa: 180, ambientC: 40 }).passed, true);
  assert.equal(check("C404027", { peakMa: 250, continuousMa: 180, ambientC: 55 }).passed, false);
  assert.equal(check("C404027", { vinMinMv: 3500 }).passed, false);
  assert.throws(() => check("C5446", { ambientC: NaN }));
});

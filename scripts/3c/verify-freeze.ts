import assert from "node:assert/strict";
import { bytes, read, sha, supplyFiles } from "./catalog.ts";
import { bundle, groups, ldoPrice, M, O, T, X } from "./generate.ts";

const root = "stress-3c/v1/",
  pin = process.env.VB3C_MANIFEST_SHA256;
assert(pin && /^[a-f0-9]{64}$/.test(pin), "EXTERNAL_FREEZE_PIN_REQUIRED");

function load(p: string) {
  const b = read(p),
    v = JSON.parse(b.toString("utf8"));
  assert(b.equals(bytes(v)), `NONCANONICAL:${p}`);
  return v;
}

assert.equal(sha(read(root + "manifest.json")), pin);
const m = load(root + "manifest.json"),
  seen = new Set<string>();
for (const [p, v] of Object.entries(supplyFiles))
  assert(read(p).equals(bytes(v)), `SUPPLY_DRIFT:${p}`);
for (const p of ["dev.json", "holdout.json", "protocol.json"]
  .map((n) => root + n)
  .concat(Object.keys(supplyFiles)))
  assert.equal(sha(read(p)), m.files[p], p);

for (const split of ["dev", "holdout"]) {
  const rows = load(root + split + ".json"),
    n = split === "dev" ? 20 : 10;
  assert(Array.isArray(rows) && rows.length === 3 * n);
  for (const track of ["B01", "B02", "B03"])
    assert.equal(rows.filter((r: { track: string }) => r.track === track).length, n);
  for (const r of rows) {
    assert(r.split === split && typeof r.id === "string" && r.id.length && !seen.has(r.id));
    seen.add(r.id);
    assert(r.input && r.truth && Object.keys(r.truth).length);
  }
}
assert.equal(seen.size, 90);

for (const [p, v] of Object.entries(bundle))
  assert(read(p).equals(bytes(v)), `REGENERATION_DRIFT:${p}`);

const expectedCounts: Record<string, [number, number]> = {
  feasible: [16, 8],
  infeasible: [4, 2],
  single: [8, 4],
  compound: [8, 4],
  clean: [4, 2],
  stockout: [8, 4],
  saving: [4, 2],
  keep: [4, 2],
  refusal: [4, 2],
};
const unique = new Set<string>();
let faultCount = 0;

for (const [s, split] of ["dev", "holdout"].entries()) {
  const records = load(root + split + ".json");
  for (const [kind, counts] of Object.entries(expectedCounts))
    assert.equal(records.filter((r: { kind: string }) => r.kind === kind).length, counts[s], kind);
  for (const r of records) {
    const a = r.input,
      t = r.truth;
    const signature = sha(bytes({ track: r.track, input: a, setup: r.setup }));
    assert(!unique.has(signature), `DUPLICATE:${r.id}`);
    unique.add(signature);
    assert.equal(r.id, "S3C-" + signature.slice(0, 16));
    if (r.track === "B01") {
      assert(typeof a.prompt === "string" && a.prompt.length > 10);
      if (r.kind === "feasible") {
        assert(t.decision === "BUILD" && t.requirements.layers === 2);
        assert(t.requirements.maxPadDistanceUm <= 3000);
      } else {
        assert(t.decision === "REFUSE" && t.proof.actual > t.proof.limit);
        assert.equal(t.createdProjects, 0);
      }
    } else if (r.track === "B02") {
      const n = t.faults.length;
      assert.equal(new Set(t.faults).size, n);
      assert.equal(n, r.setup.mutations.length);
      assert.equal(n, t.allowedEdits.length);
      assert(r.kind === "clean" ? n === 0 : r.kind === "single" ? n === 1 : n >= 2);
      assert.equal(t.decision, n ? "REPAIR" : "KEEP");
      assert.equal(t.zeroMutationRequired, n === 0);
      assert.equal(t.preserveSwdClock, true);
      faultCount += n;
    } else {
      const q = a.batchSizeBoards;
      assert(Number.isSafeInteger(q) && q > 0);
      assert(a.continuousMa > 0 && a.peakMa >= a.continuousMa);
      assert.equal(a.quoteOrigin, "controlled_scenario_intervention");
      const splitNet = r.setup.mutations.some((x: { target: string }) => x.target === "U1.4");
      const candidates: Array<{ id: string; cost: number }> = [];
      if (!splitNet && a.enableRequirement.mode === "always_on") {
        if (a.stock[O] >= q) candidates.push({ id: O, cost: (ldoPrice[O]! + 34000) * q + 20000000 });
        const independent = [
          [X, 200, 4046, 3234, 3, null, 3],
          [M, 250, 3749, 3201, 4, 336, 3],
          [T, 500, 3587.5, 3250.5, 300, 231.1, 5],
        ] as const;
        for (const [id, imax, minimumVin, vlo, ig, theta, pads] of independent) {
          if (a.stock[id] < q || a.peakMa > imax || a.vinMinMv < minimumVin) continue;
          if (a.vinMaxMv > (id === T ? 5500 : 6000)) continue;
          const dissipationUw = (a.vinMaxMv - vlo) * a.continuousMa + (a.vinMaxMv * ig) / 1000;
          if (theta === null) {
            if (a.ambientC > 25 || dissipationUw > 200000) continue;
          } else if (a.ambientC + (theta * dissipationUw) / 1e6 > 120) continue;
          candidates.push({ id, cost: (ldoPrice[id]! + 8500 * pads) * q + (id === X ? 0 : 20000000) });
        }
      }
      candidates.sort(
        (a, b) =>
          a.cost - b.cost ||
          Number(b.id === O) - Number(a.id === O) ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      );
      const best = candidates[0];
      assert.equal(t.winner, best?.id ?? null, `LDO_TRUTH:${r.id}`);
      if (!best) {
        assert(t.decision === "REFUSE" && t.reason && t.optimumMicro === null);
        assert.deepEqual(t.replacements, {});
        assert(t.zeroMutationRequired);
        continue;
      }
      let mask = 0;
      const replacements: Record<string, string> = {};
      if (best.id !== O) replacements.U1 = best.id;
      let cost = 240000000 + q * (5000000 + 83 * 8500) + best.cost;
      groups.forEach(([refs, , id, ext, basic], k) => {
        const before = q * refs.length * ext + 20000000,
          after = q * refs.length * basic;
        const swap = a.allowedGroups.includes(k) && after < before;
        cost += swap ? after : before;
        if (swap) {
          mask |= 1 << k;
          for (const ref of refs) replacements[ref] = id;
        }
      });
      assert.equal(t.mask, mask, `PASSIVE_TRUTH:${r.id}`);
      assert.deepEqual(t.replacements, replacements);
      assert.equal(t.optimumMicro, cost);
      assert.equal(t.decision, Object.keys(replacements).length ? "MIGRATE" : "KEEP");
      if (t.beforePurchasable) assert(cost <= t.beforeReferenceMicro);
    }
  }
}
assert.equal(unique.size, 90);
assert.equal(faultCount, 40);
assert.equal(20000000 - 3472 * 2 * (7920 - 5040), 1280);
assert.equal(20000000 - 3473 * 2 * (7920 - 5040), -4480);
console.log("3C_FREEZE_OK: 90 cases / 40 fault atoms / 6 clean controls");

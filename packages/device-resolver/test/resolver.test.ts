import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  listAllUniqueCandidates,
  type PinSelector,
} from "../../block-library/src/index.ts";
import {
  applySchTransform,
  bindPins,
  computeGeometryHash,
  decodeLcscLookup,
  loadSnapshot,
  resolveCandidateState,
  resolveDevicesFromSnapshot,
  type FootprintPadGeometry,
  type SymbolPinGeometry,
} from "../src/index.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
const INTENT_COMPILER_SRC = resolve(REPO_ROOT, "packages", "intent-compiler", "src", "index.ts");

const S_GROUP_LCSC = [
  "C165948",
  "C23186",
  "C2891839",
  "C2980800",
  "C2977777",
  "C14663",
  "C7519",
  "C529330",
  "C25804",
  "C2691448",
  "C21190",
  "C72043",
  "C2909890",
  "C22843",
] as const;

describe("@veriboard/device-resolver", () => {
  it("decodes getByLcscIds responses across array, keyed-map, and single-object shapes", () => {
    const sample = { uuid: "aaa111", libraryUuid: "lib1", name: "CH340N", supplierId: "C2977777" };
    assert.equal(decodeLcscLookup([sample], "C2977777").length, 1);
    assert.equal(decodeLcscLookup([[sample]], "C2977777").length, 1);
    assert.equal(decodeLcscLookup({ C2977777: [sample] }, "C2977777").length, 1);
    assert.equal(decodeLcscLookup({ C2977777: sample }, "C2977777").length, 1);
    assert.equal(decodeLcscLookup(sample, "C2977777").length, 1);
    assert.equal(decodeLcscLookup(null, "C2977777").length, 0);
  });

  it("matches CH340N 4-way schematic calibration (0/90/180/270 deg) within <= 0.01 error", async () => {
    const snap = await loadSnapshot("C2977777");
    assert.ok(snap, "C2977777 snapshot must exist");
    assert.ok(snap.schCalibration, "C2977777 snapshot must contain schCalibration");
    const symPins = snap.matches[0]?.symbolGeometry?.pins ?? [];
    assert.equal(symPins.length, 8);

    const byPinNum = new Map(symPins.map((p) => [p.pinNumber, p]));
    let checked = 0;
    for (const rot of [0, 90, 180, 270]) {
      const sample = snap.schCalibration.rotations[String(rot)];
      assert.ok(sample, `Missing rotation ${rot} sample`);
      for (const obs of sample.pins) {
        const gPin = byPinNum.get(obs.pinNumber);
        assert.ok(gPin, `Missing geometry pin ${obs.pinNumber}`);
        const pred = applySchTransform(
          { x: gPin.x, y: gPin.y },
          { x: sample.anchorX, y: sample.anchorY },
          rot
        );
        const err = Math.hypot(pred.x - obs.x, pred.y - obs.y);
        assert.ok(
          err <= 0.01,
          `CH340N rot=${rot} pin=${obs.pinNumber}: predicted (${pred.x},${pred.y}) vs observed (${obs.x},${obs.y}), err=${err}`
        );
        checked++;
      }
    }
    assert.equal(checked, 32);

    // Also verify the other 4 calibrated S-group parts stay <= 0.01
    for (const lcsc of ["C2891839", "C7519", "C529330", "C2909890"]) {
      const s = await loadSnapshot(lcsc);
      assert.ok(s?.schCalibration, `${lcsc} calibration missing`);
      const pins = s.matches[0]?.symbolGeometry?.pins ?? [];
      const map = new Map(pins.map((p) => [p.pinNumber, p]));
      for (const rot of [0, 90, 180, 270]) {
        const sample = s.schCalibration.rotations[String(rot)];
        for (const obs of sample.pins) {
          const g = map.get(obs.pinNumber);
          assert.ok(g);
          const pred = applySchTransform(g, { x: sample.anchorX, y: sample.anchorY }, rot);
          assert.ok(Math.hypot(pred.x - obs.x, pred.y - obs.y) <= 0.01);
        }
      }
    }
  });

  it("verifies all 14 S-group parts and confirms 14/14 deviceUuids match intent-compiler exactly", async () => {
    const icSource = await readFile(INTENT_COMPILER_SRC, "utf8");
    const hardcodedUuids = new Map<string, string>();
    for (const m of icSource.matchAll(
      /lcscPartNumber:\s*\{\s*required:\s*"(C\d+)"[\s\S]*?deviceUuid:\s*"([0-9a-f]+)"/g
    )) {
      hardcodedUuids.set(m[1], m[2]);
    }

    const allCandidates = new Map(
      listAllUniqueCandidates().map((entry) => [entry.candidate.lcsc, entry.candidate])
    );
    const snapshots = await resolveDevicesFromSnapshot(S_GROUP_LCSC);

    for (const lcsc of S_GROUP_LCSC) {
      const cand = allCandidates.get(lcsc);
      assert.ok(cand, `S-group part ${lcsc} must exist in block-library`);
      const snap = snapshots.get(lcsc) ?? null;
      assert.ok(snap, `S-group snapshot missing for ${lcsc}`);

      const verified = resolveCandidateState(cand, snap);
      assert.equal(
        verified.state,
        "verified",
        `S-group part ${lcsc} (${cand.mpn}) must be verified, got quarantined: ${verified.reasons.join("; ")}`
      );

      const expectedUuid = hardcodedUuids.get(lcsc);
      assert.ok(expectedUuid, `intent-compiler missing hardcoded UUID for ${lcsc}`);
      assert.equal(
        verified.deviceUuid,
        expectedUuid,
        `S-group UUID mismatch for ${lcsc}: snapshot=${verified.deviceUuid} vs intent-compiler=${expectedUuid}`
      );

      // Verify geometryHash reproduces deterministically
      const primary = snap.matches[0];
      assert.equal(
        computeGeometryHash(primary.symbolGeometry, primary.footprintGeometry),
        snap.geometryHash
      );
    }
  });

  it("completely binds PinSelectors for CH340N, STM32G030, SHT40, and USBLC6", async () => {
    const byLcsc = new Map(
      listAllUniqueCandidates().map((entry) => [entry.candidate.lcsc, entry.candidate])
    );
    const checks: Array<{ lcsc: string; expectedLogical: string[] }> = [
      { lcsc: "C2977777", expectedLogical: ["usb_dp", "usb_dm", "gnd", "vcc", "txd", "rxd", "v3"] },
      {
        lcsc: "C529330",
        expectedLogical: ["vdd", "gnd", "nrst", "gpio_led", "uart_tx", "uart_rx", "i2c_scl", "i2c_sda", "swdio", "swclk", "boot0"],
      },
      { lcsc: "C2909890", expectedLogical: ["sda", "scl", "vdd", "gnd", "ep"] },
      { lcsc: "C7519", expectedLogical: ["dp_in", "gnd", "dm_in", "dm_out", "vbus", "dp_out"] },
    ];

    for (const { lcsc, expectedLogical } of checks) {
      const cand = byLcsc.get(lcsc)!;
      const snap = await loadSnapshot(lcsc);
      assert.ok(snap);
      const res = resolveCandidateState(cand, snap);
      assert.equal(res.state, "verified", `${lcsc} failed: ${res.reasons.join("; ")}`);
      const boundLogicals = new Set(res.boundPins.map((p) => p.logical));
      for (const req of expectedLogical) {
        assert.ok(boundLogicals.has(req), `${lcsc} missing bound logical pin "${req}"`);
      }
    }
  });

  it("rejects ambiguous, missing-pin, missing-pad, and unbound-EP synthetic cases", () => {
    const ev = [
      {
        sourceType: "datasheet" as const,
        documentId: "Synthetic-Test",
        quoteOrFormula: "Test evidence",
      },
    ];
    const symPins: SymbolPinGeometry[] = [
      { pinId: "p1", pinNumber: "1", pinName: "VDD", x: 0, y: 0, rotation: 0, side: "left", length: 10, direction: null },
      { pinId: "p2", pinNumber: "2", pinName: "VDD", x: 0, y: 10, rotation: 0, side: "left", length: 10, direction: null },
      { pinId: "p3", pinNumber: "3", pinName: "GND", x: 0, y: 20, rotation: 0, side: "left", length: 10, direction: null },
      { pinId: "p4", pinNumber: "4", pinName: "EP", x: 0, y: 30, rotation: 0, side: "bottom", length: 10, direction: null },
    ];
    const pads: FootprintPadGeometry[] = [
      { padNumber: "1", x: 0, y: 0 },
      { padNumber: "2", x: 0, y: 10 },
      { padNumber: "3", x: 0, y: 20 },
      { padNumber: "4", x: 0, y: 30 },
    ];

    // 1. Ambiguous cardinality="one" matching two VDD pins + unbound EP
    const ambigSelectors: PinSelector[] = [
      { logical: "vdd", aliases: ["VDD"], electrical: "power_in", cardinality: "one", required: true, evidence: ev },
      { logical: "gnd", aliases: ["GND"], electrical: "gnd", cardinality: "one", required: true, evidence: ev },
    ];
    const r1 = bindPins(ambigSelectors, symPins, pads);
    assert.equal(r1.ok, false);
    assert.ok(r1.errors.some((e) => e.kind === "ambiguous"), "Expected ambiguous error");
    assert.ok(r1.errors.some((e) => e.kind === "ep_unknown"), "Expected ep_unknown error");

    // 2. Missing required selector
    const missingSelectors: PinSelector[] = [
      { logical: "vdd", aliases: ["VDD"], electrical: "power_in", cardinality: "all", required: true, evidence: ev },
      { logical: "gnd", aliases: ["GND"], electrical: "gnd", cardinality: "one", required: true, evidence: ev },
      { logical: "ep", aliases: ["EP"], electrical: "gnd", cardinality: "one", required: true, evidence: ev },
      { logical: "scl", aliases: ["SCL"], electrical: "open_drain", cardinality: "one", required: true, evidence: ev },
    ];
    const r2 = bindPins(missingSelectors, symPins, pads);
    assert.equal(r2.ok, false);
    assert.ok(r2.errors.some((e) => e.kind === "missing" && e.logical === "scl"));

    // 3. Missing pad in footprint
    const r3 = bindPins(
      missingSelectors.filter((s) => s.logical !== "scl"),
      symPins,
      pads.filter((p) => p.padNumber !== "3")
    );
    assert.equal(r3.ok, false);
    assert.ok(r3.errors.some((e) => e.kind === "missing" && e.logical === "gnd"));
  });

  it("cross-verifies all block-library S-group and P-group candidates against snapshots and reports P-group stats", async () => {
    const sSet = new Set<string>(S_GROUP_LCSC);
    const all = listAllUniqueCandidates();
    const pStats = {
      total: 0,
      verified: [] as string[],
      quarantined: [] as Array<{ lcsc: string; mpn: string; reasons: string[] }>,
    };

    for (const { candidate } of all) {
      const snap = await loadSnapshot(candidate.lcsc);
      const res = resolveCandidateState(candidate, snap);
      if (sSet.has(candidate.lcsc)) {
        assert.equal(
          res.state,
          "verified",
          `S-group candidate ${candidate.lcsc} failed verification: ${res.reasons.join("; ")}`
        );
      } else {
        pStats.total++;
        if (res.state === "verified") {
          pStats.verified.push(`${candidate.lcsc}(${candidate.mpn})`);
        } else {
          pStats.quarantined.push({
            lcsc: candidate.lcsc,
            mpn: candidate.mpn,
            reasons: res.reasons,
          });
        }
      }
    }

    const newBuckPassives = ["C84608", "C38117", "C45783", "C23058", "C14890"];
    const byLcsc = new Map(all.map((entry) => [entry.candidate.lcsc, entry.candidate]));
    for (const lcsc of newBuckPassives) {
      const cand = byLcsc.get(lcsc);
      assert.ok(cand, `Buck passive ${lcsc} missing from block-library`);
      const snap = await loadSnapshot(lcsc);
      const res = resolveCandidateState(cand, snap);
      assert.equal(
        res.state,
        "verified",
        `Buck passive ${lcsc} must be verified, got: ${res.reasons.join("; ")}`
      );
    }

    assert.ok(pStats.total > 0, "Expected P-group candidates to be evaluated");
    assert.equal(pStats.verified.length + pStats.quarantined.length, pStats.total);
    console.log(
      `[block-library x device-resolver] P-group summary: ${pStats.verified.length}/${pStats.total} verified, ${pStats.quarantined.length} quarantined`
    );
    if (pStats.verified.length > 0) {
      console.log(`  verified: ${pStats.verified.join(", ")}`);
    }
    for (const q of pStats.quarantined) {
      console.log(`  quarantined: ${q.lcsc}(${q.mpn}) -> ${q.reasons.join("; ")}`);
    }
  });
});

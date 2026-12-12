import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { computeGeometryHash } from "../../packages/device-resolver/src/geometry.ts";
import { isCandidateId } from "./probe-input.ts";

export const file = (p: string) => new URL("../../fixtures/" + p, import.meta.url);
export const bytes = (v: unknown) => Buffer.from(JSON.stringify(v, null, 2) + "\n", "utf8");
export const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
export const read = (p: string) => readFileSync(file(p));
export function put(p: string, v: unknown) {
  mkdirSync(new URL(".", file(p)), { recursive: true });
  writeFileSync(file(p), bytes(v), { flag: "wx" });
}
export const S = "supply-3c/v1/";

const resistors =
  "21190 22548 22843 23186 25804 60490 84375 84376 95781 98220 105580 105872 106235 114555 114668 114759";
const capacitors =
  "14663 45000 62912 77054 77055 95838 106221 108079 134153 314229 376851 466614 2762283 2762593 2803384 3856063";
const regulators =
  "5446 6186 28191 39051 82942 95414 403651 404027 2862614 2865116 2891839 54899525 18212679";

const parts = [resistors, capacitors, regulators].flatMap((s, k) =>
  s.split(" ").map((n) => {
    const id = "C" + n;
    assert(isCandidateId(id));
    const raw = read(S + "devices/" + id + ".json"),
      d = JSON.parse(raw.toString("utf8")),
      m = d.matches[0],
      p = m.otherProperty;
    assert(
      d.status === "ok" &&
        d.requestedLcsc === id &&
        d.resolvedLcsc === id &&
        d.matchCount === 1 &&
        d.matches.length === 1 &&
        m.supplierId === id,
      id
    );
    assert(
      m.libraryUuid === "0819f05c4eef4c71ace90d822a990e87" &&
        m.manufacturer &&
        m.manufacturerId &&
        p.Datasheet,
      id
    );
    assert.equal(computeGeometryHash(m.symbolGeometry, m.footprintGeometry), d.geometryHash, id);
    const pins = m.symbolGeometry.pins.map((x: { pinNumber: string }) => String(x.pinNumber)).sort();
    const pads = m.footprintGeometry.pads
      .map((x: { number?: string; padNumber?: string }) => String(x.number ?? x.padNumber))
      .sort();
    assert.deepEqual(pins, pads, id);
    assert(pins.length >= 2 && new Set(pins).size === pins.length, id);
    const tier = p["JLCPCB Part Class"];
    assert(["Basic Part", "Extended Part"].includes(tier), id);
    if (k < 2)
      assert(
        p.Value &&
          p.Tolerance &&
          pins.length === 2 &&
          (k === 0
            ? p["Power(Watts)"]
            : p["Temperature Coefficient"] && (p["Voltage Rating"] || p["Voltage Rated"])),
        id
      );
    return {
      lcsc: id,
      role: ["resistor", "capacitor", "ldo"][k],
      mpn: m.manufacturerId,
      manufacturer: m.manufacturer,
      deviceUuid: m.uuid,
      libraryUuid: m.libraryUuid,
      footprintUuid: m.footprint.uuid,
      footprintName: m.footprint.name,
      assemblyTier: tier === "Basic Part" ? "basic" : "extended",
      geometryHash: d.geometryHash,
      snapshotSha256: sha(raw),
      properties: p,
      pinout: m.symbolGeometry.pins.map((x: { pinNumber: string; pinName: string }) => [
        x.pinNumber,
        x.pinName,
      ]),
    };
  })
);
assert.equal(new Set(parts.map((p) => p.lcsc)).size, 45);
assert.equal(new Set(parts.map((p) => p.deviceUuid)).size, 45);

const ratings = {
  C6186: [15000, 3300, 1000, 1300, 800, 90, 125],
  C2891839: [12000, 3300, 1000, 1300, 1000, 90, 125],
  C5446: [6000, 3300, 200, 680, 200, null, 125],
  C39051: [6000, 3300, 250, 350, 250, 336, 125],
  C404027: [5500, 3300, 500, 238, 500, 231.1, 125],
  C2865116: [5500, 3300, 300, 270, 300, 235.9, 125],
  C82942: [6000, 3300, 500, null, null, null, null],
};
const catalog = {
  schemaVersion: 1,
  parts,
  ratings,
  columns: [
    "vinScreenMaxMv",
    "voutMv",
    "ratedMa",
    "dropoutMaxMv",
    "dropoutTestMa",
    "thetaReference",
    "tjMaxC",
  ],
  pdAt25Mw: { C82942: 300, C5446: 250 },
  thermalConditions: {
    C6186: "SOT223 baseline",
    C2891839: "SOT223 baseline",
    C39051: "minimum trace",
    C404027: "JEDEC 2s2p",
    C2865116: "JEDEC DBV",
  },
  ratingSource: "Commander datasheet review 2026-12-13; conditional screening only",
  missingEvidencePolicy: "REJECT_FOR_RELEASE",
};
const quotes = {
  schemaVersion: 1,
  quoteOrigin: "market_reference_snapshot_2026_12",
  capturedOn: "2026-12-13",
  source: "Commander supplied LCSC public price observations",
  currency: "CNY",
  usdToCny: "7.20",
  unit: "microCNY",
  stockLowerBound: { C105580: 4414200, C23186: 9144600, C404027: 29000 },
  unqualifiedUnitPrice: { C105580: 5040 },
  tiers: {
    C23186: [
      [100, 10800],
      [1000, 7920],
    ],
    C404027: [
      [5, 885600],
      [50, 697680],
      [3000, 493920],
    ],
    C95414: [
      [5, 1491840],
      [50, 1145520],
    ],
    C39051: [
      [1, 3218400],
      [10, 2491200],
      [100, 1787760],
    ],
  },
  referenceRanges: {
    C6186: [180000, 320000],
    C82942: [140000, 260000],
    C5446: [150000, 300000],
  },
  missingQuotePolicy: "UNKNOWN",
};
const bulkRaw = read(S + "devices/C2980800.json");
const bulk = JSON.parse(bulkRaw.toString("utf8"));
const bm = bulk.matches[0];
assert(bulk.status === "ok" && bulk.matchCount === 1 && bm.supplierId === "C2980800");
assert.equal(bm.manufacturerId || bm.name, "CL21A106KAYNNNE");
assert.equal(bm.otherProperty["JLCPCB Part Class"], "Extended Part");
assert.equal(computeGeometryHash(bm.symbolGeometry, bm.footprintGeometry), bulk.geometryHash);

const extendedCatalog = {
  ...catalog,
  schemaVersion: 2,
  thermalBasis: "standard_reference_board_thermal_screening",
  thermalMarginC: 5,
  pdOnlyPolicy: { maximumAmbientC: 25, maximumUtilizationPct: 80 },
  electricalColumns: [
    "document",
    "vinMinMv",
    "vinMaxMv",
    "accuracyBasisPoints",
    "cinRecommendedNf",
    "coutEffectiveMinNf",
    "esrMinMilliOhm",
    "esrMaxMilliOhm",
    "groundLoadedMaxUa",
    "groundNoLoadMaxUa",
    "enablePolarity",
    "enableHighMinMv",
    "enableLowMaxMv",
    "enableRecommendedMaxMv",
    "enableAbsoluteMaxMv",
  ],
  electrical: {
    C39051: ["DS20001826", 2300, 6000, 300, 1000, 1000, 0, 2000, 4, 4, "none", null, null, null, null],
    C5446: ["XC6206 Series", 1800, 6000, 200, 1000, 1000, 0, null, 3, 3, "none", null, null, null, null],
    C404027: ["SBVS320", 1450, 5500, 150, 1000, 470, 0, null, 300, 40, "high", 1000, 400, 5500, 6000],
    C2865116: ["SBVS235 Rev.C", 1400, 5500, 140, null, 0, 0, null, null, 60, "high", 900, 350, "VIN", "min(VIN+300,6000)"],
    C95414: ["SLVS522", 2500, 16000, 250, null, 2200, 5, 500, 2500, null, "high", 1600, 180, 16000, null],
  },
  ceramicCompatibility: {
    C39051: "low_esr_mlcc",
    C5446: "X5R_X7R_low_esr",
    C404027: "low_esr_mlcc",
    C2865116: "cap_free",
  },
  explicitRestrictions: {
    C2865116: "LOADED_GROUND_CURRENT_UNPROVEN",
    C82942: "DROPOUT_MAX_UNPROVEN",
    C95414: "BYPASS_AND_MINIMUM_ESR_REQUIRE_VERIFICATION",
    C6186: "OUTPUT_STABILITY_NOT_QUALIFIED_FOR_NEW_SUBSTITUTION",
    C2891839: "EXISTING_MOTHER_ONLY; conservative 12V input screen",
  },
  bulkEvidence: {
    C2980800: {
      mpn: "CL21A106KAYNNNE",
      manufacturer: "Samsung",
      assemblyTier: "extended",
      snapshotSha256: sha(bulkRaw),
      geometryHash: bulk.geometryHash,
      package: "0805",
      nominalNf: 10000,
      tolerancePct: 10,
      ratedMv: 25000,
      dielectric: "X5R",
      effectiveScreenNfAt3300Mv: 6500,
      effectiveScreenNfAt5000Mv: 5300,
      typicalEsrMilliOhm: [2, 10],
      esrFrequencyKhz: [100, 1000],
      source: "Commander supplied Samsung product specification and DC-bias review",
      evidenceClass: "engineering_screening_estimate_not_guaranteed_minimum",
    },
  },
};
const specPath = S + "specs/catalog-specs.json";
export const supplyFiles: Record<string, unknown> = {
  [specPath]: extendedCatalog,
  [S + "quotes/baseline-quotes.json"]: quotes,
};
if (import.meta.main)
  for (const [p, v] of Object.entries(supplyFiles)) {
    if (!existsSync(file(p))) {
      put(p, v);
      continue;
    }
    if (read(p).equals(bytes(v))) continue;
    assert(p === specPath && read(p).equals(bytes(catalog)), "UNEXPECTED_EXISTING_CATALOG");
    put(p + ".next", v);
    renameSync(file(p + ".next"), file(p));
  }

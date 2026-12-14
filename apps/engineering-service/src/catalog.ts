import assert from "node:assert/strict";

import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  computeGeometryHash,
  loadAdmittedCatalog,
  loadSnapshotSync,
  type AdmittedCatalogEntry,
  type DeviceSnapshot,
  type FootprintGeometry,
  type SymbolGeometry,
} from "../../../packages/device-resolver/src/index.ts";

import {
  FUNCTIONAL_BLOCK_MAP,
  type BlockCandidate,
} from "../../../packages/block-library/src/index.ts";

import type {
  ComponentRole,
} from "../../../packages/contract-ir/src/index.ts";

import {
  REPO_ROOT,
} from "../../runtime/cache-policy.ts";

import {
  checkedRegular,
  sha256,
} from "../../project-workspace/src/index.ts";

import {
  SYSTEM_LIBRARY_UUID,
} from "./support.ts";

import {
  contentHash,
} from "./plan.ts";

export const SUPPLY_SPEC_SHA256 =
  "22ce2a153dee7bf815fcfee6c18dc63108e0b1e00e4e2c27037452ef9dc4b965";

export const SUPPLY_PROTOCOL_SHA256 =
  "0c90f6b01c87424b523197f6fd0d079504575a36526457477bccf118f7726153";

export interface SupplyPart {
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

export interface SupplyCatalog {
  schemaVersion: number;

  parts: SupplyPart[];

  ratings: Record<string, (number | null)[]>;

  electrical: Record<
    string,
    (number | string | null)[]
  >;

  explicitRestrictions: Record<string, string>;
}

export type PricingGroup = [
  string[],
  string,
  string,
  number,
  number,
];

export interface ControlledPricing {
  origin: string;
  currency: string;

  groups: PricingGroup[];

  defaultStock: number;

  ldoPrice: Record<string, number>;

  defaultCandidatePriceMicro: number;

  engineeringMicro: number;

  feederPerDistinctExtendedSmtSkuMicro: number;
  placementPerSmtPadMicro: number;

  fixedNinePartsMicroPerBoard: number;
  fixedSmtPads: number;
  fixedExtendedSmtSkus: number;
}

export interface QualifiedDevice {
  lcsc: string;
  mpn: string;
  role: ComponentRole;

  systemDeviceUuid: string;
  systemSymbolUuid: string;
  systemFootprintUuid: string;

  symbol: SymbolGeometry;
  footprint: FootprintGeometry;

  geometryHash: string;

  source:
    | "admitted_catalog"
    | "supply_catalog";

  candidate: BlockCandidate | null;

  admitted: AdmittedCatalogEntry | null;

  supply: SupplyPart | null;
}

export interface ProductCatalog {
  devices: ReadonlyMap<string, QualifiedDevice>;

  supply: SupplyCatalog;
  pricing: ControlledPricing;

  digest: string;

  quarantined: Array<{
    lcsc: string;
    reason: string;
  }>;
}

function pinnedJson<T>(
  relativePath: string,
  expectedHash: string
): T {
  const path = checkedRegular(
    join(REPO_ROOT, "fixtures", relativePath)
  );

  const bytes = readFileSync(path);

  assert.equal(
    sha256(bytes),
    expectedHash,
    "PRODUCT_PUBLIC_DATA_DRIFT:" + relativePath
  );

  return JSON.parse(bytes.toString("utf8")) as T;
}

export function readSupplyData(): {
  supply: SupplyCatalog;
  pricing: ControlledPricing;
} {
  const supply = pinnedJson<SupplyCatalog>(
    "supply-3c/v1/specs/catalog-specs.json",
    SUPPLY_SPEC_SHA256
  );

  const pricing = pinnedJson<{
    pricing: ControlledPricing;
  }>(
    "stress-3c/v1/protocol.json",
    SUPPLY_PROTOCOL_SHA256
  ).pricing;

  assert.equal(supply.schemaVersion, 2);
  assert.equal(supply.parts.length, 45);

  assert.equal(
    new Set(supply.parts.map((p) => p.lcsc)).size,
    45
  );

  assert.equal(
    supply.parts.filter(
      (p) => p.role === "ldo"
    ).length,
    13
  );

  assert.equal(pricing.currency, "microCNY");

  assert.equal(
    pricing.origin,
    "controlled_scenario_intervention"
  );

  assert.equal(pricing.groups.length, 5);

  for (const p of supply.parts) {
    assert(
      /^C(?!99)[1-9]\d*$/.test(p.lcsc),
      "INVALID_SUPPLY_SKU"
    );

    assert.equal(
      p.libraryUuid,
      SYSTEM_LIBRARY_UUID
    );

    assert(
      /^[a-f0-9]{32}$/.test(p.deviceUuid) &&
        /^[a-f0-9]{32}$/.test(p.footprintUuid),
      "INVALID_SUPPLY_UUID"
    );
  }

  return { supply, pricing };
}

function admittedRole(
  entry: AdmittedCatalogEntry
): ComponentRole {
  const candidate = entry.candidate;

  if (candidate.resistorSpec) return "resistor";
  if (candidate.capacitorSpec) return "capacitor";
  if (candidate.inductorSpec) return "inductor";

  if (candidate.regulatorSpec?.topology === "LDO") {
    return "ldo";
  }

  if (candidate.regulatorSpec?.topology === "BUCK") {
    return "dcdc";
  }

  if (candidate.regulatorSpec?.topology === "BOOST") {
    return "other";
  }

  const roles = new Set<ComponentRole>();

  for (const id of entry.blockIds) {
    const block = FUNCTIONAL_BLOCK_MAP.get(id);

    if (block) roles.add(block.role);
  }

  if (roles.size !== 1) return "other";

  return [...roles][0]!;
}

export function validateDeviceSnapshot(
  lcsc: string,
  snapshot: DeviceSnapshot,
  supply?: SupplyPart
) {
  assert(
    /^C(?!99)[1-9]\d*$/.test(lcsc),
    "INVALID_DEVICE_SKU"
  );

  assert(
    snapshot.matchCount === 1 &&
      snapshot.matches.length === 1,
    "AMBIGUOUS_DEVICE_SNAPSHOT:" + lcsc
  );

  const match = snapshot.matches[0]!;

  assert.equal(
    match.supplierId.trim().toUpperCase(),
    lcsc,
    "SNAPSHOT_SUPPLIER_MISMATCH:" + lcsc
  );

  assert.equal(
    match.libraryUuid,
    SYSTEM_LIBRARY_UUID,
    "SNAPSHOT_LIBRARY_MISMATCH:" + lcsc
  );

  assert(
    match.symbol &&
      match.footprint &&
      match.symbolGeometry &&
      match.footprintGeometry,
    "SNAPSHOT_GEOMETRY_MISSING:" + lcsc
  );

  assert.equal(
    match.symbol.libraryUuid,
    SYSTEM_LIBRARY_UUID
  );

  assert.equal(
    match.footprint.libraryUuid,
    SYSTEM_LIBRARY_UUID
  );

  assert.equal(
    match.symbolGeometry.uuid,
    match.symbol.uuid
  );

  assert.equal(
    match.footprintGeometry.uuid,
    match.footprint.uuid
  );

  assert(
    /^[a-f0-9]{32}$/i.test(match.uuid) &&
      /^[a-f0-9]{32}$/i.test(match.symbol.uuid) &&
      /^[a-f0-9]{32}$/i.test(match.footprint.uuid),
    "INVALID_SYSTEM_UUID:" + lcsc
  );

  assert(
    match.symbolGeometry.pins.length > 0 &&
      match.footprintGeometry.pads.length > 0,
    "EMPTY_DEVICE_GEOMETRY:" + lcsc
  );

  for (const pin of match.symbolGeometry.pins) {
    assert(
      pin.pinNumber &&
        Number.isFinite(pin.x) &&
        Number.isFinite(pin.y),
      "INVALID_SYMBOL_PIN:" + lcsc
    );
  }

  for (const pad of match.footprintGeometry.pads) {
    assert(
      pad.padNumber &&
        Number.isFinite(pad.x) &&
        Number.isFinite(pad.y) &&
        Array.isArray(pad.layerIds) &&
        pad.layerIds.length > 0,
      "INVALID_FOOTPRINT_PAD:" + lcsc
    );
  }

  const geometryHash = computeGeometryHash(
    match.symbolGeometry,
    match.footprintGeometry
  );

  assert.equal(
    geometryHash,
    snapshot.geometryHash,
    "DEVICE_GEOMETRY_HASH_MISMATCH:" + lcsc
  );

  if (supply) {
    assert.equal(
      match.uuid,
      supply.deviceUuid,
      "SUPPLY_DEVICE_UUID_MISMATCH:" + lcsc
    );

    assert.equal(
      match.footprint.uuid,
      supply.footprintUuid,
      "SUPPLY_FOOTPRINT_UUID_MISMATCH:" + lcsc
    );

    assert.equal(
      match.manufacturerId.trim(),
      supply.mpn.trim(),
      "SUPPLY_MPN_MISMATCH:" + lcsc
    );
  }

  return {
    match,
    symbol: match.symbolGeometry,
    footprint: match.footprintGeometry,
    geometryHash,
  };
}

export async function loadProductCatalog(): Promise<ProductCatalog> {
  const bundle = await loadAdmittedCatalog();

  const { supply, pricing } = readSupplyData();

  const bySupply = new Map(
    supply.parts.map((p) => [p.lcsc, p])
  );

  const admitted = new Map<string, AdmittedCatalogEntry>(
    [...bundle.admitted.entries()]
  );

  const devices = new Map<string, QualifiedDevice>();

  const quarantined: ProductCatalog["quarantined"] = [];

  const ids = [...new Set([
    ...admitted.keys(),
    ...bySupply.keys(),
  ])].sort();

  const directory = join(
    REPO_ROOT,
    "fixtures",
    "supply-3c",
    "v1",
    "devices"
  );

  for (const id of ids) {
    try {
      const entry = admitted.get(id);
      const part = bySupply.get(id);

      const snapshot = entry?.snapshot ??
        loadSnapshotSync(id, directory);

      assert(snapshot, "DEVICE_SNAPSHOT_MISSING:" + id);

      const valid = validateDeviceSnapshot(
        id,
        snapshot,
        part
      );

      const role = entry
        ? admittedRole(entry)
        : part?.role ?? "other";

      const mpn = valid.match.manufacturerId.trim();

      assert(mpn, "DEVICE_MPN_MISSING:" + id);

      if (entry) {
        assert.equal(
          entry.verification.state,
          "verified"
        );

        assert(
          entry.candidate.specSource ===
            "existing_contract" ||
          entry.candidate.specSource ===
            "datasheet_cited",
          "UNADMITTED_DEVICE_DATA:" + id
        );
      }

      devices.set(id, {
        lcsc: id,
        mpn,
        role,

        systemDeviceUuid: valid.match.uuid,

        systemSymbolUuid:
          valid.symbol.uuid,

        systemFootprintUuid:
          valid.footprint.uuid,

        symbol: valid.symbol,
        footprint: valid.footprint,

        geometryHash: valid.geometryHash,

        source: entry
          ? "admitted_catalog"
          : "supply_catalog",

        candidate: entry?.candidate ?? null,
        admitted: entry ?? null,
        supply: part ?? null,
      });
    } catch (error) {
      quarantined.push({
        lcsc: id,

        reason:
          error instanceof Error
            ? error.message
            : String(error),
      });
    }
  }

  const digest = contentHash({
    schema: "product-device-catalog-v1",

    supplySpecSha256: SUPPLY_SPEC_SHA256,
    pricingSha256: SUPPLY_PROTOCOL_SHA256,

    devices: [...devices.values()].map((d) => ({
      lcsc: d.lcsc,
      mpn: d.mpn,
      role: d.role,

      deviceUuid: d.systemDeviceUuid,
      footprintUuid: d.systemFootprintUuid,

      geometryHash: d.geometryHash,

      electrical: d.candidate
        ? JSON.parse(JSON.stringify({
            regulator: d.candidate.regulatorSpec ?? null,
            resistor: d.candidate.resistorSpec ?? null,
            capacitor: d.candidate.capacitorSpec ?? null,
            inductor: d.candidate.inductorSpec ?? null,
            selectors: d.candidate.selectors,
          }))
        : null,
    })),
  });

  return {
    devices,
    supply,
    pricing,
    digest,
    quarantined,
  };
}

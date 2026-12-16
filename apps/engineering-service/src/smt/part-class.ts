import assert from "node:assert/strict";

import {
  readFileSync,
  readdirSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  REPO_ROOT,
} from "../../../runtime/cache-policy.ts";

import {
  checkedDirectory,
  checkedRegular,
  sha256,
} from "../../../project-workspace/src/index.ts";

import {
  loadProductCatalog,

  SUPPLY_SPEC_SHA256,

  type ProductCatalog,
} from "../catalog.ts";

import {
  SYSTEM_LIBRARY_UUID,
} from "../support.ts";

import {
  validSku,

  type PartClass,
  type SmtCatalog,
  type Tier,
} from "./types.ts";

const E2_EXTENDED = new Map<string, string>([
  ["C72043", "19-217/GHC-YR1S2/3T"],

  ["C529330", "STM32G030F6P6TR"],

  ["C2977777", "CH340N"],

  ["C2909890", "SHT40-AD1B-R2"],

  ["C7519", "USBLC6-2SC6"],

  ["C165948", "TYPE-C-31-M-12"],

  ["C2691448", "PZ254V-11-04P"],
]);

export function unknownClass(): PartClass {
  return {
    tier: "UNKNOWN",

    source: "unknown",

    mpn: null,

    snapshotSha256: null,
  };
}

function parseTier(
  value: unknown
): Tier {
  if (value === "Basic Part") {
    return "BASIC";
  }

  if (value === "Extended Part") {
    return "EXTENDED";
  }

  return "UNKNOWN";
}

interface SnapshotMatch {
  supplierId?: unknown;
  manufacturerId?: unknown;
  libraryUuid?: unknown;

  otherProperty?: Record<string, unknown>;
}

interface ClassSnapshot {
  status?: unknown;

  resolvedLcsc?: unknown;

  matchCount?: unknown;

  matches?: SnapshotMatch[];
}

export function resolvePartClass(
  catalog: SmtCatalog,

  lcsc: string,

  mpn: string
): PartClass {
  if (!validSku(lcsc)) {
    return unknownClass();
  }

  const result = catalog.classes.get(lcsc);

  if (
    !result ||
    !mpn.trim() ||
    result.mpn !== mpn.trim()
  ) {
    return unknownClass();
  }

  return { ...result };
}

export function loadPartClasses(
  product: ProductCatalog
): ReadonlyMap<string, PartClass> {
  const classes = new Map<string, PartClass>();

  const spec = new Map(
    product.supply.parts.map(
      (p) => [p.lcsc, p]
    )
  );

  const directory = checkedDirectory(
    join(
      REPO_ROOT,

      "fixtures",
      "supply-3c",
      "v1",
      "devices"
    )
  );

  const files = readdirSync(directory)
    .filter((n) => /^C\d+\.json$/.test(n))
    .sort();

  assert(
    files.length > 0 &&
      files.length <= 512,

    "SMT_CLASS_INVENTORY_INVALID"
  );

  for (const name of files) {
    const lcsc = name.slice(0, -5);

    if (!validSku(lcsc)) continue;

    const bytes = readFileSync(
      checkedRegular(join(directory, name))
    );

    assert(
      bytes.length <= 4 * 1024 * 1024,

      "SMT_CLASS_SNAPSHOT_LIMIT"
    );

    const raw = JSON.parse(
      new TextDecoder(
        "utf-8",

        { fatal: true }
      ).decode(bytes)
    ) as ClassSnapshot;

    const match = raw.matches?.[0];

    if (
      raw.status !== "ok" ||
      raw.matchCount !== 1 ||
      raw.matches?.length !== 1 ||
      !match ||
      raw.resolvedLcsc !== lcsc ||
      match.supplierId !== lcsc ||
      match.libraryUuid !== SYSTEM_LIBRARY_UUID ||
      typeof match.manufacturerId !== "string" ||
      !match.manufacturerId.trim()
    ) {
      classes.set(lcsc, unknownClass());

      continue;
    }

    const tier = parseTier(
      match.otherProperty?.["JLCPCB Part Class"]
    );

    const ref = spec.get(lcsc);

    if (tier === "UNKNOWN") {
      classes.set(lcsc, unknownClass());

      continue;
    }

    if (ref) {
      assert.equal(
        match.manufacturerId.trim(),

        ref.mpn.trim(),

        "SMT_CLASS_MPN_CONFLICT:" + lcsc
      );

      assert.equal(
        tier,

        ref.assemblyTier.toUpperCase(),

        "SMT_CLASS_CATALOG_CONFLICT:" + lcsc
      );

      const recorded = parseTier(
        ref.properties?.["JLCPCB Part Class"]
      );

      if (recorded !== "UNKNOWN") {
        assert.equal(
          tier,

          recorded,

          "SMT_CLASS_PROPERTY_CONFLICT:" + lcsc
        );
      }
    }

    classes.set(lcsc, {
      tier,

      source: "supply_3c_device",

      mpn: match.manufacturerId.trim(),

      snapshotSha256: sha256(bytes),
    });
  }

  for (const part of product.supply.parts) {
    if (classes.has(part.lcsc)) {
      continue;
    }

    const tier = parseTier(
      part.properties?.["JLCPCB Part Class"]
    );

    if (
      tier !== "UNKNOWN" &&
      tier === part.assemblyTier.toUpperCase()
    ) {
      classes.set(part.lcsc, {
        tier,

        source: "supply_3c_catalog",

        mpn: part.mpn.trim(),

        snapshotSha256:
          SUPPLY_SPEC_SHA256,
      });
    }
  }

  for (const [lcsc, mpn] of E2_EXTENDED) {
    const previous = classes.get(lcsc);

    if (previous) {
      if (previous.tier !== "UNKNOWN") {
        assert.equal(
          previous.tier,

          "EXTENDED",

          "SMT_E2_CLASS_CONFLICT:" + lcsc
        );
      }

      continue;
    }

    const device = product.devices.get(lcsc);

    if (!device || device.mpn !== mpn) {
      classes.set(lcsc, unknownClass());

      continue;
    }

    classes.set(lcsc, {
      tier: "EXTENDED",

      source: "e2_verified_snapshot",

      mpn,

      // E2 为本轮回传的核验记录，
      // 不伪造未提供的独立快照文件哈希。
      snapshotSha256: null,
    });
  }

  return classes;
}

export async function loadSmtCatalog():
Promise<SmtCatalog> {
  const product = await loadProductCatalog();

  return {
    product,

    classes: loadPartClasses(product),
  };
}

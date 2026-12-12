#!/usr/bin/env node
/**
 * Sprint 3C Step 1 (`test(3c-probe)`):
 * Single-session headless JLCEDA Pro device & geometry probe driven by `PROBE_3C`.
 *
 * Writes privacy-verified canonical device snapshots, deduplicated index, and failure manifest
 * to `fixtures/supply-3c/v1/devices/`.
 */

import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { INIT_PROBE_SESSION_JS } from "../../packages/device-resolver/src/index.ts";
import { LcedaCliAdapter } from "../../packages/jlc-adapter/src/index.ts";
import {
  assertNoPrivatePaths,
  canonicalJsonStringify,
} from "../../packages/llm-gateway/src/index.ts";
import { isCandidateId, PROBE_3C } from "./probe-input.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");
const OUT_DIR = resolve(REPO_ROOT, "fixtures", "supply-3c", "v1", "devices");

const DISCOVER_AND_PROBE_JS = `
const cfg = __CLI__.args.cfg;
const sysLib = cfg.libraryUuid;
const limit = cfg.limit;

function isValidId(id) {
  return typeof id === 'string' && /^C(?!99)[1-9]\\d*$/.test(id);
}

function decodeRawMatches(raw, lcscId) {
  if (!raw || typeof raw !== 'object') return [];
  const items = [];
  if (Array.isArray(raw)) {
    for (const el of raw) {
      if (Array.isArray(el)) {
        for (const sub of el) if (sub && typeof sub === 'object' && sub.uuid) items.push(sub);
      } else if (el && typeof el === 'object' && el.uuid) {
        items.push(el);
      }
    }
    return items;
  }
  if (raw.uuid) return [raw];
  const direct = raw[lcscId] || raw[lcscId.toUpperCase()] || raw[lcscId.toLowerCase()];
  if (direct) {
    if (Array.isArray(direct)) {
      for (const el of direct) if (el && typeof el === 'object' && el.uuid) items.push(el);
    } else if (typeof direct === 'object' && direct.uuid) {
      items.push(direct);
    }
    if (items.length > 0) return items;
  }
  for (const val of Object.values(raw)) {
    if (Array.isArray(val)) {
      for (const el of val) if (el && typeof el === 'object' && el.uuid) items.push(el);
    } else if (val && typeof val === 'object' && val.uuid) {
      items.push(val);
    }
  }
  return items;
}

function cleanScalars(obj) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return out;
}

async function runQueryGroup(category, queries, maxPickPerQuery) {
  const queryLogs = [];
  const discoveredIds = [];
  for (const q of queries) {
    const hits = [];
    const rejected = [];
    let errText = null;
    try {
      const found = await eda.lib_Device.search(q, sysLib, undefined, undefined, limit, 1);
      const arr = Array.isArray(found) ? found : [];
      let picked = 0;
      for (const d of arr) {
        const dUuid = String(d.uuid || '');
        const dLib = String(d.libraryUuid || sysLib);
        let dInfo = null;
        try {
          dInfo = await eda.lib_Device.get(dUuid, dLib);
        } catch {}
        const prop = (dInfo && dInfo.property) || {};
        const other = prop.otherProperty || d.otherProperty || {};
        const lcsc = String(prop.supplierId || d.supplierId || other['Supplier Part'] || '').trim().toUpperCase();
        const mpn = String(prop.manufacturerId || d.manufacturerId || d.displayTitle || d.name || '').trim();
        const fp = String(
          (d.footprint && (d.footprint.displayTitle || d.footprint.name)) ||
          (dInfo && dInfo.association && dInfo.association.footprint && dInfo.association.footprint.name) ||
          d.footprintName ||
          other['Supplier Footprint'] ||
          ''
        ).trim();
        const partClass = String(other['JLCPCB Part Class'] || '').trim();
        if (!isValidId(lcsc)) {
          rejected.push({ lcsc: lcsc || null, mpn, fp, uuid: dUuid, reason: !lcsc ? 'MISSING_LCSC' : 'COMMUNITY_C99_OR_INVALID' });
          continue;
        }
        hits.push({ lcsc, mpn, footprint: fp, jlcPartClass: partClass, uuid: dUuid });
        if (picked < maxPickPerQuery) {
          discoveredIds.push({ lcsc, category, sourceQuery: q });
          picked++;
        }
      }
    } catch (e) {
      errText = String(e && e.message ? e.message : e);
    }
    queryLogs.push({ category, query: q, validHitCount: hits.length, hits: hits.slice(0, 6), rejectedCount: rejected.length, rejectedSample: rejected.slice(0, 3), error: errText });
  }
  return { queryLogs, discoveredIds };
}

async function probeFullLcsc(lcscId) {
  const errors = [];
  let matches = [];
  let lookupForm = 'none';
  try {
    const raw = await eda.lib_Device.getByLcscIds([lcscId], sysLib, true);
    matches = decodeRawMatches(raw, lcscId);
    if (matches.length > 0) lookupForm = 'array';
  } catch (e) {
    errors.push('getByLcscIds:' + String(e && e.message ? e.message : e));
  }

  const detailed = [];
  for (const m of matches) {
    const devUuid = String(m.uuid || '');
    const devLib = String(m.libraryUuid || sysLib);
    let dev = null;
    try {
      dev = await eda.lib_Device.get(devUuid, devLib);
    } catch (e) {
      errors.push('device.get:' + String(e && e.message ? e.message : e));
    }
    const prop = (dev && dev.property) || {};
    const assoc = (dev && dev.association) || {};
    const symAssoc = assoc.symbol || m.symbol || null;
    const fpAssoc = assoc.footprint || m.footprint || null;
    const symUuid = (symAssoc && symAssoc.uuid) || assoc.symbolUuid || m.symbolUuid || null;
    const symLib = (symAssoc && symAssoc.libraryUuid) || devLib;
    const fpUuid = (fpAssoc && fpAssoc.uuid) || assoc.footprintUuid || m.footprintUuid || null;
    const fpLib = (fpAssoc && fpAssoc.libraryUuid) || devLib;
    const subPartNames = Array.isArray(dev && dev.subPartNames) ? dev.subPartNames : [];

    const symbolGeometries = [];
    if (symUuid) {
      const parts = subPartNames.length > 0 ? subPartNames : [undefined];
      for (const sp of parts) {
        try {
          const g = sp !== undefined
            ? await eda.lib_Symbol.getGeometry(symUuid, symLib, sp)
            : await eda.lib_Symbol.getGeometry(symUuid, symLib);
          if (g) {
            symbolGeometries.push({
              uuid: g.uuid || symUuid,
              subPartName: g.subPartName || sp || null,
              bodyBBox: g.bodyBBox || null,
              fullBBox: g.fullBBox || null,
              pins: Array.isArray(g.pins)
                ? g.pins.map((p) => ({
                    pinId: p.pinId != null ? String(p.pinId) : '',
                    pinNumber: p.pinNumber != null ? String(p.pinNumber) : '',
                    pinName: p.pinName != null ? String(p.pinName) : '',
                    x: Number(p.x),
                    y: Number(p.y),
                    rotation: Number(p.rotation ?? 0),
                    side: p.side ?? null,
                    length: p.length != null ? Number(p.length) : null,
                    direction: p.direction ?? null,
                  }))
                : [],
            });
          }
        } catch (e) {
          errors.push('symbol.getGeometry:' + String(e && e.message ? e.message : e));
        }
      }
    }

    let footprintGeometry = null;
    if (fpUuid) {
      try {
        const fg = await eda.lib_Footprint.getGeometry(fpUuid, fpLib);
        if (fg) {
          footprintGeometry = {
            uuid: fg.uuid || fpUuid,
            bodyBBox: fg.bodyBBox || null,
            fullBBox: fg.fullBBox || null,
            courtyardBBox: fg.courtyardBBox || null,
            pads: Array.isArray(fg.pads) ? fg.pads : [],
          };
        }
      } catch (e) {
        errors.push('footprint.getGeometry:' + String(e && e.message ? e.message : e));
      }
    }

    const otherProp = cleanScalars((prop && prop.otherProperty) || m.otherProperty || {});
    const searchItemScalars = cleanScalars(m);
    const devicePropScalars = cleanScalars(prop);
    const supplierId = String(prop.supplierId || m.supplierId || otherProp['Supplier Part'] || '').trim().toUpperCase();
    const manufacturer = String(prop.manufacturer || m.manufacturer || otherProp['Manufacturer'] || '').trim();
    const manufacturerId = String(prop.manufacturerId || m.manufacturerId || otherProp['Manufacturer Part'] || '').trim();

    let footprintName = String(
      (fpAssoc && fpAssoc.name) ||
      (m.footprint && m.footprint.name) ||
      m.footprintName ||
      otherProp['Supplier Footprint'] ||
      ''
    ).trim();
    if ((!footprintName || /^[0-9a-f]{32}$/i.test(footprintName)) && fpUuid) {
      try {
        const fpObj = await eda.lib_Footprint.get(fpUuid, fpLib);
        if (fpObj && fpObj.name) footprintName = String(fpObj.name);
      } catch {}
    }

    let symbolName = String(
      (symAssoc && symAssoc.name) ||
      (m.symbol && m.symbol.name) ||
      m.symbolName ||
      ''
    ).trim();
    if ((!symbolName || /^[0-9a-f]{32}$/i.test(symbolName)) && symUuid) {
      try {
        const symObj = await eda.lib_Symbol.get(symUuid, symLib);
        if (symObj && symObj.name) symbolName = String(symObj.name);
      } catch {}
    }

    detailed.push({
      uuid: devUuid,
      libraryUuid: devLib,
      name: String((dev && dev.name) || m.name || '').trim(),
      description: String((dev && dev.description) || m.description || otherProp['Description'] || '').trim(),
      classification: (dev && dev.classification) || m.classification || null,
      supplierId,
      manufacturer,
      manufacturerId,
      otherProperty: otherProp,
      searchItemScalars,
      devicePropScalars,
      subPartNames,
      symbol: symUuid ? { uuid: symUuid, libraryUuid: symLib, name: symbolName } : null,
      footprint: fpUuid ? { uuid: fpUuid, libraryUuid: fpLib, name: footprintName } : null,
      symbolGeometry: symbolGeometries.length > 0 ? symbolGeometries[0] : null,
      symbolGeometries: symbolGeometries.length > 1 ? symbolGeometries : undefined,
      footprintGeometry,
    });
  }

  return {
    lcsc: lcscId,
    lookupForm,
    matchCount: detailed.length,
    matches: detailed,
    errors,
  };
}

const seedSources = new Map();
function registerTarget(lcsc, category, source) {
  if (!isValidId(lcsc)) return;
  const cur = seedSources.get(lcsc) || { categories: [], sources: [] };
  if (!cur.categories.includes(category)) cur.categories.push(category);
  if (!cur.sources.includes(source)) cur.sources.push(source);
  seedSources.set(lcsc, cur);
}

for (const id of cfg.ids) registerTarget(id, 'seed_id', 'PROBE_3C.ids:' + id);

const ldoRun = await runQueryGroup('ldo', cfg.ldo, 2);
for (const d of ldoRun.discoveredIds) registerTarget(d.lcsc, 'ldo', 'ldo:' + d.sourceQuery);

const resRun = await runQueryGroup('resistor', cfg.resistor, 2);
for (const d of resRun.discoveredIds) registerTarget(d.lcsc, 'resistor', 'resistor:' + d.sourceQuery);

const capRun = await runQueryGroup('capacitor', cfg.capacitor, 2);
for (const d of capRun.discoveredIds) registerTarget(d.lcsc, 'capacitor', 'capacitor:' + d.sourceQuery);

const targetIds = [...seedSources.keys()].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
const devices = [];
for (const id of targetIds) {
  const probed = await probeFullLcsc(id);
  devices.push({
    ...probed,
    provenance: seedSources.get(id),
  });
}

return {
  queryLogs: [...ldoRun.queryLogs, ...resRun.queryLogs, ...capRun.queryLogs],
  devices,
};
`;

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const adapter = new LcedaCliAdapter();
  const probeSlug = `vb-probe-3c-${Date.now()}`;
  const tempProjectDir = join(homedir(), "Documents", "LCEDA-Pro", "projects", probeSlug);

  const probePayload = await adapter.withHeadlessSession(async (sid) => {
    const init = await adapter.invokeCode<{
      projUuid: string;
      pageUuid: string | null;
      sysLib: string;
    }>(sid, INIT_PROBE_SESSION_JS, {
      args: { slug: probeSlug },
      timeoutMs: 90_000,
    });
    if (!init.ok || !init.value) {
      throw new Error(`INIT_PROBE_SESSION failed: ${JSON.stringify(init)}`);
    }

    const run = await adapter.invokeCode<{
      queryLogs: Array<{
        category: string;
        query: string;
        validHitCount: number;
        hits: Array<Record<string, unknown>>;
        rejectedCount: number;
        rejectedSample: Array<Record<string, unknown>>;
        error: string | null;
      }>;
      devices: Array<{
        lcsc: string;
        lookupForm: string;
        matchCount: number;
        matches: Array<Record<string, unknown>>;
        errors: string[];
        provenance: { categories: string[]; sources: string[] };
      }>;
    }>(
      sid,
      DISCOVER_AND_PROBE_JS,
      { args: { cfg: PROBE_3C }, timeoutMs: 300_000 }
    );
    if (!run.ok || !run.value) {
      throw new Error(`DISCOVER_AND_PROBE failed: ${JSON.stringify(run)}`);
    }
    return run.value;
  });

  if (tempProjectDir) {
    await rm(tempProjectDir, { recursive: true, force: true }).catch(() => {});
  }

  const indexEntries: Array<Record<string, unknown>> = [];
  const failures: Array<Record<string, unknown>> = [];

  for (const ql of probePayload.queryLogs) {
    if (ql.error || ql.validHitCount === 0) {
      failures.push({
        kind: "query_empty_or_error",
        category: ql.category,
        query: ql.query,
        error: ql.error,
        rejectedCount: ql.rejectedCount,
        rejectedSample: ql.rejectedSample,
      });
    }
  }

  for (const d of probePayload.devices) {
    if (!isCandidateId(d.lcsc)) {
      failures.push({ kind: "invalid_candidate_id", lcsc: d.lcsc });
      continue;
    }
    const primary = d.matches[0] as Record<string, unknown> | undefined;
    const symGeom = (primary?.symbolGeometry as Record<string, unknown> | null) ?? null;
    const fpGeom = (primary?.footprintGeometry as Record<string, unknown> | null) ?? null;
    const ok =
      d.matchCount === 1 &&
      Boolean(primary) &&
      String(primary?.supplierId || "").toUpperCase() === d.lcsc &&
      Boolean(symGeom) &&
      Boolean(fpGeom);

    const geomDigest = createHash("sha256")
      .update(
        canonicalJsonStringify({
          symbolGeometry: symGeom,
          footprintGeometry: fpGeom,
        })
      )
      .digest("hex");

    const snapshotDoc = {
      schemaVersion: 1,
      requestedLcsc: d.lcsc,
      resolvedLcsc: d.lcsc,
      status: ok ? "ok" : "incomplete_or_ambiguous",
      correctedLcsc: null,
      lookupForm: d.lookupForm,
      rawShape: null,
      matchCount: d.matchCount,
      provenance: d.provenance,
      matches: d.matches,
      geometryHash: geomDigest,
      errors: d.errors,
    };

    const jsonText = `${JSON.stringify(snapshotDoc, null, 2)}\n`;
    assertNoPrivatePaths(jsonText, `snapshot:${d.lcsc}`);
    await writeFile(join(OUT_DIR, `${d.lcsc}.json`), jsonText, "utf8");

    const other = (primary?.otherProperty as Record<string, unknown> | undefined) ?? {};
    const pins = Array.isArray(symGeom?.pins)
      ? (symGeom!.pins as Array<Record<string, unknown>>).map(
          (p) => `${p.pinNumber}:${p.pinName}`
        )
      : [];
    const pads = Array.isArray(fpGeom?.pads)
      ? (fpGeom!.pads as Array<Record<string, unknown>>).map((p) => String(p.number ?? p.padNumber ?? ""))
      : [];

    if (!ok) {
      failures.push({
        kind: "device_probe_failure",
        lcsc: d.lcsc,
        matchCount: d.matchCount,
        hasSymbolGeometry: Boolean(symGeom),
        hasFootprintGeometry: Boolean(fpGeom),
        errors: d.errors,
      });
    }

    indexEntries.push({
      lcsc: d.lcsc,
      status: ok ? "ok" : "failed",
      categories: d.provenance.categories,
      sources: d.provenance.sources,
      deviceUuid: primary?.uuid ?? null,
      mpn: primary?.manufacturerId || primary?.name || "",
      manufacturer: primary?.manufacturer || "",
      footprintName: (primary?.footprint as Record<string, unknown> | null)?.name ?? "",
      supplierFootprint: other["Supplier Footprint"] ?? "",
      jlcPartClass: other["JLCPCB Part Class"] ?? "",
      value: other["Value"] ?? "",
      voltageRating: other["Voltage Rating"] ?? "",
      tempCoeff: other["Temperature Coefficient"] ?? "",
      tolerance: other["Tolerance"] ?? "",
      datasheetUrl: other["Datasheet"] ?? "",
      description: primary?.description ?? "",
      pinCount: pins.length,
      pins,
      padCount: pads.length,
      pads,
      geometryHash: geomDigest,
    });
  }

  const indexDoc = {
    schemaVersion: 1,
    probedAtIso: new Date().toISOString(),
    libraryUuid: PROBE_3C.libraryUuid,
    totalProbedDevices: indexEntries.length,
    okDeviceCount: indexEntries.filter((e) => e.status === "ok").length,
    failureCount: failures.length,
    entries: indexEntries,
    failures,
    queryLogs: probePayload.queryLogs,
  };
  const indexText = `${JSON.stringify(indexDoc, null, 2)}\n`;
  assertNoPrivatePaths(indexText, "supply-3c-index");
  await writeFile(join(OUT_DIR, "index.json"), indexText, "utf8");

  console.log(
    JSON.stringify(
      {
        totalProbedDevices: indexDoc.totalProbedDevices,
        okDeviceCount: indexDoc.okDeviceCount,
        failureCount: indexDoc.failureCount,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

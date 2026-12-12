/**
 * @veriboard/device-resolver
 * Live & snapshot-backed JLCEDA Pro device resolution, geometry normalization,
 * coordinate calibration, and deterministic pin-to-pad binding.
 */

import type { LcedaCliAdapter } from "../../jlc-adapter/src/index.ts";
import { computeGeometryHash } from "./geometry.ts";
import {
  getDefaultSnapshotDir,
  loadSnapshot,
  type DeviceSnapshot,
  type ProbedDeviceMatch,
} from "./snapshot.ts";

export * from "./decode.ts";
export * from "./geometry.ts";
export * from "./pin-binding.ts";
export * from "./snapshot.ts";
export * from "./catalog.ts";

/**
 * Shared headless JS body to open a scratch project (required for `getGeometry`)
 * and fetch the JLCEDA system library UUID.
 */
export const INIT_PROBE_SESSION_JS = `
const slug = __CLI__.args.slug;
const projUuid = await eda.dmt_Project.createProject(
  slug,
  slug,
  undefined,
  undefined,
  'VeriBoard Device Resolver Scratch Project',
  undefined,
  'eprj3'
);
await eda.dmt_Project.openProject(projUuid);
await eda.dmt_Project.waitForReady();
let pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
if (!pages || pages.length === 0) {
  await eda.dmt_Board.createBoard();
  await eda.dmt_Project.waitForReady();
  pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
}
const pageUuid = pages && pages[0] ? pages[0].uuid : null;
if (pageUuid) {
  const tab = await eda.dmt_EditorControl.openDocument(pageUuid);
  await eda.dmt_EditorControl.waitForDocumentReady(tab, 30000);
}
const sysLib = await eda.lib_LibrariesList.getSystemLibraryUuid();
return { projUuid, pageUuid, sysLib };
`;

/**
 * Shared headless JS body that resolves a batch of LCSC part IDs via `getByLcscIds`,
 * `lib_Device.get`, `lib_Symbol.getGeometry`, and `lib_Footprint.getGeometry`.
 */
export const RESOLVE_LCSC_BATCH_JS = `
const lcscIds = __CLI__.args.lcscIds;
const sysLib = __CLI__.args.sysLib;

function inspectRawShape(raw) {
  if (raw === null) return { typeof: 'null', isArray: false, topKeys: [], firstElemKeys: [] };
  if (raw === undefined) return { typeof: 'undefined', isArray: false, topKeys: [], firstElemKeys: [] };
  const t = typeof raw;
  const isArr = Array.isArray(raw);
  if (t !== 'object') return { typeof: t, isArray: false, topKeys: [], firstElemKeys: [] };
  if (isArr) {
    const first = raw[0];
    const firstKeys = first && typeof first === 'object' ? Object.keys(first).slice(0, 15) : [];
    return { typeof: 'object', isArray: true, length: raw.length, topKeys: [], firstElemKeys: firstKeys };
  }
  const keys = Object.keys(raw).slice(0, 10);
  let firstVal = keys.length > 0 ? raw[keys[0]] : undefined;
  if (Array.isArray(firstVal)) firstVal = firstVal[0];
  const firstKeys = firstVal && typeof firstVal === 'object' ? Object.keys(firstVal).slice(0, 15) : [];
  return { typeof: 'object', isArray: false, topKeys: keys, firstElemKeys: firstKeys };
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

const results = [];
for (const lcscId of lcscIds) {
  let lookupForm = 'none';
  let raw = null;
  let matches = [];
  const errors = [];

  try {
    raw = await eda.lib_Device.getByLcscIds([lcscId], sysLib, true);
    matches = decodeRawMatches(raw, lcscId);
    if (matches.length > 0) lookupForm = 'array';
  } catch (err) {
    errors.push('array:' + String(err && err.message ? err.message : err));
  }

  if (matches.length === 0) {
    try {
      const rawStr = await eda.lib_Device.getByLcscIds(lcscId, sysLib, true);
      const strMatches = decodeRawMatches(rawStr, lcscId);
      if (strMatches.length > 0 || raw === null) {
        raw = rawStr;
        matches = strMatches;
        lookupForm = strMatches.length > 0 ? 'string' : lookupForm;
      }
    } catch (err) {
      errors.push('string:' + String(err && err.message ? err.message : err));
    }
  }

  const detailedMatches = [];
  for (const m of matches) {
    const devUuid = String(m.uuid || '');
    const devLib = String(m.libraryUuid || sysLib);
    let dev = null;
    try {
      dev = await eda.lib_Device.get(devUuid, devLib);
    } catch (err) {
      errors.push('device.get:' + devUuid + ':' + String(err && err.message ? err.message : err));
    }

    const prop = (dev && dev.property) || {};
    const assoc = (dev && dev.association) || {};
    const symAssoc = assoc.symbol || (m.symbol ? m.symbol : null);
    const fpAssoc = assoc.footprint || (m.footprint ? m.footprint : null);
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
        } catch (err) {
          errors.push('symbol.getGeometry:' + String(err && err.message ? err.message : err));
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
      } catch (err) {
        errors.push('footprint.getGeometry:' + String(err && err.message ? err.message : err));
      }
    }

    const otherProp = (prop && prop.otherProperty) || m.otherProperty || {};
    const supplierId = String(prop.supplierId || m.supplierId || otherProp['Supplier Part'] || '');
    const manufacturer = String(prop.manufacturer || m.manufacturer || otherProp['Manufacturer'] || '');
    const manufacturerId = String(prop.manufacturerId || m.manufacturerId || otherProp['Manufacturer Part'] || '');
    let footprintName = String(
      (fpAssoc && fpAssoc.name) ||
      (m.footprint && m.footprint.name) ||
      m.footprintName ||
      otherProp['Supplier Footprint'] ||
      ''
    );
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
    );
    if ((!symbolName || /^[0-9a-f]{32}$/i.test(symbolName)) && symUuid) {
      try {
        const symObj = await eda.lib_Symbol.get(symUuid, symLib);
        if (symObj && symObj.name) symbolName = String(symObj.name);
      } catch {}
    }

    detailedMatches.push({
      uuid: devUuid,
      libraryUuid: devLib,
      name: String((dev && dev.name) || m.name || ''),
      description: String((dev && dev.description) || m.description || ''),
      classification: (dev && dev.classification) || m.classification || null,
      supplierId,
      manufacturer,
      manufacturerId,
      subPartNames,
      symbol: symUuid ? { uuid: symUuid, libraryUuid: symLib, name: symbolName } : null,
      footprint: fpUuid ? { uuid: fpUuid, libraryUuid: fpLib, name: footprintName } : null,
      symbolGeometry: symbolGeometries.length > 0 ? symbolGeometries[0] : null,
      symbolGeometries: symbolGeometries.length > 1 ? symbolGeometries : undefined,
      footprintGeometry,
    });
  }

  results.push({
    lcsc: lcscId,
    lookupForm,
    rawShape: inspectRawShape(raw),
    matchCount: detailedMatches.length,
    matches: detailedMatches,
    errors,
  });
}
return results;
`;

export async function resolveDevicesFromSnapshot(
  lcscIds: readonly string[],
  dir: string = getDefaultSnapshotDir()
): Promise<Map<string, DeviceSnapshot | null>> {
  const out = new Map<string, DeviceSnapshot | null>();
  for (const rawId of lcscIds) {
    const id = rawId.trim().toUpperCase();
    out.set(id, await loadSnapshot(id, dir));
  }
  return out;
}

export async function resolveDevicesLive(
  adapter: LcedaCliAdapter,
  lcscIds: readonly string[]
): Promise<Map<string, DeviceSnapshot>> {
  const normalizedIds = [...new Set(lcscIds.map((s) => s.trim().toUpperCase()).filter(Boolean))];
  const out = new Map<string, DeviceSnapshot>();
  if (normalizedIds.length === 0) {
    return out;
  }

  await adapter.withHeadlessSession(async (sid) => {
    const slug = `vb-resolve-live-${Date.now()}`;
    const init = await adapter.invokeCode<{
      projUuid: string;
      pageUuid: string | null;
      sysLib: string;
    }>(sid, INIT_PROBE_SESSION_JS, { args: { slug }, timeoutMs: 90_000 });
    if (!init.ok) {
      throw new Error(`resolveDevicesLive init failed: ${init.error.message}`);
    }
    const { sysLib } = init.value;
    const batchSize = 6;
    for (let i = 0; i < normalizedIds.length; i += batchSize) {
      const batch = normalizedIds.slice(i, i + batchSize);
      const res = await adapter.invokeCode<
        Array<{
          lcsc: string;
          lookupForm: string;
          rawShape: Record<string, unknown> | null;
          matchCount: number;
          matches: ProbedDeviceMatch[];
          errors: string[];
        }>
      >(sid, RESOLVE_LCSC_BATCH_JS, {
        args: { lcscIds: batch, sysLib },
        timeoutMs: 180_000,
      });
      if (!res.ok) {
        throw new Error(`resolveDevicesLive batch failed: ${res.error.message}`);
      }
      for (const item of res.value) {
        const primary = item.matches[0] ?? null;
        out.set(item.lcsc, {
          schemaVersion: 1,
          requestedLcsc: item.lcsc,
          resolvedLcsc: item.lcsc,
          status: item.matchCount > 0 ? "ok" : "not_found",
          correctedLcsc: null,
          lookupForm: item.lookupForm,
          rawShape: item.rawShape,
          matchCount: item.matchCount,
          matches: item.matches,
          geometryHash: computeGeometryHash(
            primary?.symbolGeometry ?? null,
            primary?.footprintGeometry ?? null
          ),
          errors: item.errors,
        });
      }
    }
  });

  return out;
}

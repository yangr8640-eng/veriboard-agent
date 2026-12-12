#!/usr/bin/env node
/**
 * Headless JLCEDA Pro device & geometry probe + schematic coordinate calibration.
 *
 * Usage:
 *   node scripts/probe-devices.ts
 *   node scripts/probe-devices.ts --only=C2977777,C529330 --no-calibrate
 *
 * Writes canonical, privacy-checked snapshots to `fixtures/device-snapshots/v1/`.
 */

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LcedaCliAdapter } from "../packages/jlc-adapter/src/index.ts";
import { INIT_PROBE_SESSION_JS } from "../packages/device-resolver/src/index.ts";
import {
  assertNoPrivatePaths,
  canonicalJsonStringify,
} from "../packages/llm-gateway/src/index.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");
const SNAPSHOT_DIR = resolve(REPO_ROOT, "fixtures", "device-snapshots", "v1");

export interface ProbeSpecEntry {
  lcsc: string;
  group: "S" | "P";
  expectedMpn: string | null;
  searchHint: string;
  calibrate?: boolean;
}

export const PROBE_CATALOG: ProbeSpecEntry[] = [
  // S group (existing in packages/intent-compiler/src/index.ts)
  { lcsc: "C165948", group: "S", expectedMpn: "TYPE-C-31-M-12", searchHint: "TYPE-C-31-M-12" },
  { lcsc: "C23186", group: "S", expectedMpn: "0603WAF5101T5E", searchHint: "0603WAF5101T5E" },
  { lcsc: "C2891839", group: "S", expectedMpn: "AMS1117-3.3", searchHint: "AMS1117-3.3", calibrate: true },
  { lcsc: "C2980800", group: "S", expectedMpn: "CL21A106KAYNNNE", searchHint: "CL21A106KAYNNNE" },
  { lcsc: "C2977777", group: "S", expectedMpn: "CH340N", searchHint: "CH340N", calibrate: true },
  { lcsc: "C14663", group: "S", expectedMpn: "CC0603KRX7R9BB104", searchHint: "CC0603KRX7R9BB104" },
  { lcsc: "C7519", group: "S", expectedMpn: "USBLC6-2SC6", searchHint: "USBLC6-2SC6", calibrate: true },
  { lcsc: "C529330", group: "S", expectedMpn: "STM32G030F6P6TR", searchHint: "STM32G030F6P6TR", calibrate: true },
  { lcsc: "C25804", group: "S", expectedMpn: "0603WAF1002T5E", searchHint: "0603WAF1002T5E" },
  { lcsc: "C2691448", group: "S", expectedMpn: "PZ254V-11-04P", searchHint: "PZ254V-11-04P" },
  { lcsc: "C21190", group: "S", expectedMpn: "0603WAF1001T5E", searchHint: "0603WAF1001T5E" },
  { lcsc: "C72043", group: "S", expectedMpn: "19-217/GHC-YR1S2/3T", searchHint: "19-217/GHC-YR1S2/3T" },
  { lcsc: "C2909890", group: "S", expectedMpn: "SHT40-AD1B-R2", searchHint: "SHT40-AD1B-R2", calibrate: true },
  { lcsc: "C22843", group: "S", expectedMpn: "0603WAF1501T5E", searchHint: "0603WAF1501T5E" },

  // P group (3B candidate seeds)
  { lcsc: "C2765186", group: "P", expectedMpn: null, searchHint: "TYPE-C 16P" },
  { lcsc: "C6186", group: "P", expectedMpn: "AMS1117-3.3", searchHint: "AMS1117-3.3" },
  { lcsc: "C82942", group: "P", expectedMpn: "ME6211C33M5G-N", searchHint: "ME6211C33M5G-N" },
  { lcsc: "C5446", group: "P", expectedMpn: "XC6206P332MR", searchHint: "XC6206P332MR" },
  { lcsc: "C311983", group: "P", expectedMpn: "TPS54302DDCR", searchHint: "TPS54302DDCR" },
  { lcsc: "C135955", group: "P", expectedMpn: "MP1584EN", searchHint: "MP1584EN" },
  { lcsc: "C84681", group: "P", expectedMpn: "CH340C", searchHint: "CH340C" },
  { lcsc: "C8734", group: "P", expectedMpn: "STM32F103C8T6", searchHint: "STM32F103C8T6" },
  { lcsc: "C5299907", group: "P", expectedMpn: "CH32V003F4P6", searchHint: "CH32V003F4P6" },
  { lcsc: "C426566", group: "P", expectedMpn: "AHT20", searchHint: "AHT20" },
  { lcsc: "C92489", group: "P", expectedMpn: "BME280", searchHint: "BME280" },
  { lcsc: "C83291", group: "P", expectedMpn: "BMP280", searchHint: "BMP280" },
  { lcsc: "C49257", group: "P", expectedMpn: null, searchHint: "2.54 1x4P 排针" },
  { lcsc: "C2286", group: "P", expectedMpn: null, searchHint: "0603 红色 LED" },
  { lcsc: "C513981", group: "P", expectedMpn: "TPD2E2U06DRLR", searchHint: "TPD2E2U06DRLR" },

  // Buck passives (real non-C99 LCSC IDs verified via MPN probe)
  { lcsc: "C38117", group: "P", expectedMpn: "SWPA4030S100MT", searchHint: "SWPA4030S100MT" },
  { lcsc: "C84608", group: "P", expectedMpn: "SWPA5040S100MT", searchHint: "SWPA5040S100MT" },
  { lcsc: "C223066", group: "P", expectedMpn: "NR5040T100M", searchHint: "NR5040T100M" },
  { lcsc: "C83475", group: "P", expectedMpn: "SWPA4030S150MT", searchHint: "SWPA4030S150MT" },
  { lcsc: "C45783", group: "P", expectedMpn: "CL21A226MAQNNNE", searchHint: "CL21A226MAQNNNE" },
  { lcsc: "C23058", group: "P", expectedMpn: "0603WAF4532T5E", searchHint: "0603WAF4532T5E" },
  { lcsc: "C14890", group: "P", expectedMpn: "0603WAF7322T5E", searchHint: "0603WAF7322T5E" },
];

export const BUCK_DISCOVERY_QUERIES = [
  "SY8089AAAC",
  "TPS563201",
  "SS34",
  "4.7uH 4A",
  "22uF 0805 25V",
  "DC005 电源座",
  "KF301-2P 端子",
];

const INIT_PROJECT_JS = INIT_PROBE_SESSION_JS;

const PROBE_BATCH_JS = `
const entries = __CLI__.args.entries;
const sysLib = __CLI__.args.sysLib;

function normMpn(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function stripMpnSuffix(s) {
  return normMpn(s).replace(/(TR|T5E|R2|REEL|ND|CT|LF|G4|NOPB)$/i, '');
}

function mpnMatches(actual, expected) {
  if (!expected) return true;
  const a = normMpn(actual);
  const e = normMpn(expected);
  if (!a || !e) return false;
  if (a === e) return true;
  if (a.includes(e) || e.includes(a)) return true;
  const as = stripMpnSuffix(actual);
  const es = stripMpnSuffix(expected);
  return as.length >= 4 && es.length >= 4 && (as === es || as.includes(es) || es.includes(as));
}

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
  if (raw.uuid) {
    return [raw];
  }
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

async function probeSingleLcsc(lcscId) {
  let lookupForm = 'none';
  let raw = null;
  let matches = [];
  const errors = [];

  try {
    raw = await eda.lib_Device.getByLcscIds([lcscId], sysLib, true);
    matches = decodeRawMatches(raw, lcscId);
    if (matches.length > 0) {
      lookupForm = 'array';
    }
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

  const rawShape = inspectRawShape(raw);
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

    let symbolGeometries = [];
    if (symUuid) {
      const partsToFetch = subPartNames.length > 0 ? subPartNames : [undefined];
      for (const sp of partsToFetch) {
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

  return {
    lcsc: lcscId,
    lookupForm,
    rawShape,
    matchCount: detailedMatches.length,
    matches: detailedMatches,
    errors,
  };
}

const out = [];
for (const entry of entries) {
  const isMpnSearch = entry.lcsc.startsWith('MPN:');
  const probed = isMpnSearch
    ? { lcsc: entry.lcsc, lookupForm: 'mpn_search', rawShape: null, matchCount: 0, matches: [], errors: [] }
    : await probeSingleLcsc(entry.lcsc);
  const primary = probed.matches[0] || null;
  const actualMpn = primary ? (primary.manufacturerId || primary.name) : '';
  const matchedExpected = primary !== null && mpnMatches(actualMpn, entry.expectedMpn);

  let status = 'ok';
  let correctedLcsc = null;
  let correctedProbe = null;
  let reverseSearchCandidates = [];

  if (!primary || !matchedExpected) {
    const queryWd = entry.expectedMpn || entry.searchHint;
    try {
      let devices = [];
      try {
        const groups = await eda.lib_Device.batchSearchDevices({
          uid: 'lcsc',
          queries: [{ wd: queryWd, limit: 10 }],
        });
        devices = (groups && groups[0] && Array.isArray(groups[0].devices)) ? groups[0].devices : [];
      } catch (batchErr) {
        probed.errors.push('batchSearch:' + String(batchErr && batchErr.message ? batchErr.message : batchErr));
        const fallback = await eda.lib_Device.search(queryWd, sysLib, undefined, undefined, 10, 1);
        devices = Array.isArray(fallback) ? fallback : [];
      }
      for (const d of devices) {
        const dUuid = String(d.uuid || '');
        const dLib = String(d.libraryUuid || sysLib);
        let dInfo = null;
        try {
          dInfo = await eda.lib_Device.get(dUuid, dLib);
        } catch {}
        const dProp = (dInfo && dInfo.property) || {};
        const dOther = dProp.otherProperty || d.otherProperty || {};
        const candLcsc = String(dProp.supplierId || d.supplierId || dOther['Supplier Part'] || '');
        const candMpn = String(dProp.manufacturerId || d.manufacturerId || d.displayTitle || d.name || '');
        const candFp = String((d.footprint && (d.footprint.displayTitle || d.footprint.name)) || d.footprintName || dOther['Supplier Footprint'] || '');
        reverseSearchCandidates.push({
          lcsc: candLcsc,
          mpn: candMpn,
          footprint: candFp,
          uuid: dUuid,
        });
      }
      const exactCand = reverseSearchCandidates.find(
        (c) => /^C\\d+$/.test(c.lcsc) && !/^C99/i.test(c.lcsc) && (entry.expectedMpn ? mpnMatches(c.mpn, entry.expectedMpn) : true)
      );
      if (exactCand && exactCand.lcsc !== entry.lcsc) {
        correctedLcsc = exactCand.lcsc;
        correctedProbe = await probeSingleLcsc(correctedLcsc);
        status = correctedProbe.matchCount > 0 ? (isMpnSearch ? 'ok' : 'corrected') : 'not_found';
      } else if (!primary) {
        status = 'not_found';
      } else {
        status = 'mpn_mismatch';
      }
    } catch (err) {
      probed.errors.push('reverseSearch:' + String(err && err.message ? err.message : err));
      status = primary ? 'mpn_mismatch' : 'not_found';
    }
  }

  out.push({
    requestedLcsc: entry.lcsc,
    group: entry.group,
    expectedMpn: entry.expectedMpn,
    status,
    correctedLcsc,
    probed,
    correctedProbe,
    reverseSearchCandidates,
  });
}

return out;
`;

const BUCK_DISCOVERY_JS = `
const queries = __CLI__.args.queries;
const sysLib = __CLI__.args.sysLib;
let batchGroups = null;
let batchError = null;
try {
  batchGroups = await eda.lib_Device.batchSearchDevices({
    uid: 'lcsc',
    queries: queries.map((wd) => ({ wd, limit: 3 })),
  });
} catch (err) {
  batchError = String(err && err.message ? err.message : err);
}

const results = [];
for (const wd of queries) {
  let method = 'batchSearchDevices';
  let devices = [];
  let total = 0;
  let queryError = batchError;

  if (Array.isArray(batchGroups)) {
    const grp = batchGroups.find((g) => g.wd === wd) || null;
    devices = (grp && Array.isArray(grp.devices)) ? grp.devices.slice(0, 3) : [];
    total = grp ? Number(grp.total ?? devices.length) : 0;
  } else {
    try {
      const single = await eda.lib_Device.batchSearchDevices({
        uid: 'lcsc',
        queries: [{ wd, limit: 3 }],
      });
      const grp = Array.isArray(single) ? single[0] : null;
      devices = (grp && Array.isArray(grp.devices)) ? grp.devices.slice(0, 3) : [];
      total = grp ? Number(grp.total ?? devices.length) : 0;
      queryError = null;
    } catch (singleErr) {
      method = 'search_fallback';
      queryError = String(singleErr && singleErr.message ? singleErr.message : singleErr);
      try {
        const found = await eda.lib_Device.search(wd, sysLib, undefined, undefined, 3, 1);
        devices = Array.isArray(found) ? found.slice(0, 3) : [];
        total = devices.length;
      } catch (searchErr) {
        queryError += ' | search:' + String(searchErr && searchErr.message ? searchErr.message : searchErr);
      }
    }
  }

  const top = [];
  for (const d of devices) {
    const dUuid = String(d.uuid || '');
    const dLib = String(d.libraryUuid || sysLib);
    let dInfo = null;
    try {
      dInfo = await eda.lib_Device.get(dUuid, dLib);
    } catch {}
    const dProp = (dInfo && dInfo.property) || {};
    const dOther = dProp.otherProperty || d.otherProperty || {};
    top.push({
      lcsc: String(dProp.supplierId || d.supplierId || dOther['Supplier Part'] || ''),
      mpn: String(dProp.manufacturerId || d.manufacturerId || d.displayTitle || d.name || ''),
      manufacturer: String(dProp.manufacturer || dOther['Manufacturer'] || ''),
      footprint: String(
        (d.footprint && (d.footprint.displayTitle || d.footprint.name)) ||
        d.footprintName ||
        dOther['Supplier Footprint'] ||
        dOther['Footprint'] ||
        ''
      ),
      uuid: dUuid,
    });
  }
  results.push({
    query: wd,
    method,
    total,
    error: queryError,
    top,
  });
}
return results;
`;

const SCH_CALIBRATE_JS = `
const items = __CLI__.args.items;
const results = [];
for (const item of items) {
  const rotations = {};
  for (const rot of [0, 90, 180, 270]) {
    const comp = await eda.sch_PrimitiveComponent.create(
      { libraryType: '3', libraryUuid: item.libraryUuid, uuid: item.deviceUuid },
      400,
      400,
      undefined,
      rot,
      false,
      true,
      true
    );
    const pid = comp.getState_PrimitiveId();
    const c2 = await eda.sch_PrimitiveComponent.get(pid);
    const cx = Number(c2.getState_X());
    const cy = Number(c2.getState_Y());
    const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
    rotations[String(rot)] = {
      anchorX: cx,
      anchorY: cy,
      rotation: Number(c2.getState_Rotation ? c2.getState_Rotation() : rot),
      pins: pins.map((p) => ({
        pinNumber: String(p.getState_PinNumber()),
        pinName: String(p.getState_PinName()),
        x: Number(p.getState_X()),
        y: Number(p.getState_Y()),
      })),
    };
    try {
      await eda.sch_PrimitiveComponent.delete(pid);
    } catch {}
  }
  results.push({
    lcsc: item.lcsc,
    rotations,
  });
}
return results;
`;

type CandidateTransform = {
  id: string;
  apply: (gx: number, gy: number, ax: number, ay: number, rot: number) => [number, number];
};

const SCH_TRANSFORMS: CandidateTransform[] = [
  {
    id: "ccw_plus_y_up",
    apply: (gx, gy, ax, ay, rot) => {
      const r = ((rot % 360) + 360) % 360;
      if (r === 0) return [ax + gx, ay + gy];
      if (r === 90) return [ax - gy, ay + gx];
      if (r === 180) return [ax - gx, ay - gy];
      return [ax + gy, ay - gx];
    },
  },
  {
    id: "cw_plus_y_up",
    apply: (gx, gy, ax, ay, rot) => {
      const r = ((rot % 360) + 360) % 360;
      if (r === 0) return [ax + gx, ay + gy];
      if (r === 90) return [ax + gy, ay - gx];
      if (r === 180) return [ax - gx, ay - gy];
      return [ax - gy, ay + gx];
    },
  },
  {
    id: "ccw_y_flip",
    apply: (gx, gy, ax, ay, rot) => {
      const r = ((rot % 360) + 360) % 360;
      const fy = -gy;
      if (r === 0) return [ax + gx, ay + fy];
      if (r === 90) return [ax - fy, ay + gx];
      if (r === 180) return [ax - gx, ay - fy];
      return [ax + fy, ay - gx];
    },
  },
  {
    id: "cw_y_flip",
    apply: (gx, gy, ax, ay, rot) => {
      const r = ((rot % 360) + 360) % 360;
      const fy = -gy;
      if (r === 0) return [ax + gx, ay + fy];
      if (r === 90) return [ax + fy, ay - gx];
      if (r === 180) return [ax - gx, ay - fy];
      return [ax - fy, ay + gx];
    },
  },
];

function deriveCalibration(
  symPins: Array<{ pinNumber: string; pinName: string; x: number; y: number }>,
  rotations: Record<
    string,
    { anchorX: number; anchorY: number; rotation: number; pins: Array<{ pinNumber: string; pinName: string; x: number; y: number }> }
  >
) {
  const byPin = new Map(symPins.map((p) => [p.pinNumber, p]));
  let bestId = "unknown";
  let bestMaxError = Number.POSITIVE_INFINITY;

  for (const cand of SCH_TRANSFORMS) {
    let maxErr = 0;
    let count = 0;
    for (const [rotStr, sample] of Object.entries(rotations)) {
      const rot = Number(rotStr);
      for (const obsPin of sample.pins) {
        const gPin = byPin.get(obsPin.pinNumber);
        if (!gPin) continue;
        const [px, py] = cand.apply(gPin.x, gPin.y, sample.anchorX, sample.anchorY, rot);
        const err = Math.hypot(px - obsPin.x, py - obsPin.y);
        if (err > maxErr) maxErr = err;
        count++;
      }
    }
    if (count > 0 && maxErr < bestMaxError) {
      bestMaxError = maxErr;
      bestId = cand.id;
    }
  }

  return {
    matchedTransformId: bestId,
    maxError: Number.isFinite(bestMaxError) ? Number(bestMaxError.toFixed(6)) : null,
    rotations,
  };
}

function computeGeometryHash(symbolGeometry: unknown, footprintGeometry: unknown): string {
  const canonical = canonicalJsonStringify({
    symbolGeometry: symbolGeometry ?? null,
    footprintGeometry: footprintGeometry ?? null,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function formatCanonicalJson(obj: unknown): string {
  const canonical = canonicalJsonStringify(obj);
  const parsed = JSON.parse(canonical);
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

async function writeSafeJson(filePath: string, obj: unknown): Promise<void> {
  const text = formatCanonicalJson(obj);
  assertNoPrivatePaths(text, filePath);
  await writeFile(filePath, text, "utf8");
}

async function main() {
  const args = process.argv.slice(2);
  const onlyArg = args.find((a) => a.startsWith("--only="));
  const noCalibrate = args.includes("--no-calibrate");
  const onlySet = onlyArg
    ? new Set(
        onlyArg
          .slice("--only=".length)
          .split(",")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      )
    : null;

  const targetEntries = onlySet
    ? PROBE_CATALOG.filter((e) => onlySet.has(e.lcsc.toUpperCase()))
    : PROBE_CATALOG;

  if (targetEntries.length === 0) {
    throw new Error("No catalog entries matched --only filter.");
  }

  await mkdir(SNAPSHOT_DIR, { recursive: true });
  const adapter = new LcedaCliAdapter();

  const allProbed: Array<Record<string, any>> = [];
  let buckDiscovery: Array<Record<string, any>> = [];
  const calByLcsc = new Map<string, Record<string, any>>();

  await adapter.withHeadlessSession(async (sid) => {
    const slug = `vb-probe-devices-${Date.now()}`;
    const initRes = await adapter.invokeCode<{
      projUuid: string;
      pageUuid: string | null;
      sysLib: string;
    }>(sid, INIT_PROJECT_JS, { args: { slug }, timeoutMs: 90_000 });
    if (!initRes.ok) {
      throw new Error(`Init probe project failed: ${initRes.error.message}`);
    }
    const { sysLib } = initRes.value;
    console.log(`Initialized scratch project (sysLib=${sysLib}). Probing ${targetEntries.length} parts...`);

    const batchSize = 6;
    for (let i = 0; i < targetEntries.length; i += batchSize) {
      const batch = targetEntries.slice(i, i + batchSize);
      console.log(`Batch ${Math.floor(i / batchSize) + 1}: ${batch.map((b) => b.lcsc).join(", ")}`);
      const res = await adapter.invokeCode<Array<Record<string, any>>>(sid, PROBE_BATCH_JS, {
        args: { entries: batch, sysLib },
        timeoutMs: 180_000,
      });
      if (!res.ok) {
        throw new Error(`Probe batch failed (${batch.map((b) => b.lcsc).join(",")}): ${res.error.message}`);
      }
      allProbed.push(...res.value);
    }

    if (!onlySet) {
      console.log(`Running Buck discovery (${BUCK_DISCOVERY_QUERIES.length} queries)...`);
      const buckRes = await adapter.invokeCode<Array<Record<string, any>>>(sid, BUCK_DISCOVERY_JS, {
        args: { queries: BUCK_DISCOVERY_QUERIES, sysLib },
        timeoutMs: 120_000,
      });
      if (!buckRes.ok) {
        throw new Error(`Buck discovery failed: ${buckRes.error.message}`);
      }
      buckDiscovery = buckRes.value;
    }

    if (!noCalibrate) {
      const calTargets = allProbed
        .filter((item) => {
          const spec = PROBE_CATALOG.find((p) => p.lcsc === item.requestedLcsc);
          return spec?.calibrate && item.probed?.matches?.[0]?.uuid;
        })
        .map((item) => ({
          lcsc: item.requestedLcsc as string,
          deviceUuid: item.probed.matches[0].uuid as string,
          libraryUuid: item.probed.matches[0].libraryUuid as string,
        }));

      if (calTargets.length > 0) {
        console.log(`Running schematic calibration on ${calTargets.map((t) => t.lcsc).join(", ")}...`);
        const calRes = await adapter.invokeCode<Array<{ lcsc: string; rotations: Record<string, any> }>>(
          sid,
          SCH_CALIBRATE_JS,
          { args: { items: calTargets }, timeoutMs: 120_000 }
        );
        if (!calRes.ok) {
          throw new Error(`Schematic calibration failed: ${calRes.error.message}`);
        }
        for (const r of calRes.value) {
          calByLcsc.set(r.lcsc, r.rotations);
        }
      }
    }
  });

  const indexEntries: Array<Record<string, any>> = [];
  const writtenLcsc = new Set<string>();

  for (const item of allProbed) {
    const activeProbe = item.correctedProbe && item.correctedProbe.matchCount > 0 ? item.correctedProbe : item.probed;
    const primary = activeProbe?.matches?.[0] ?? null;
    const symGeom = primary?.symbolGeometry ?? null;
    const fpGeom = primary?.footprintGeometry ?? null;
    const geometryHash = computeGeometryHash(symGeom, fpGeom);

    let schCalibration: Record<string, any> | null = null;
    const rawCal = calByLcsc.get(item.requestedLcsc);
    if (rawCal && symGeom?.pins) {
      schCalibration = deriveCalibration(symGeom.pins, rawCal);
    }

    const snapshot = {
      schemaVersion: 1,
      requestedLcsc: item.requestedLcsc,
      resolvedLcsc: item.correctedLcsc ?? item.requestedLcsc,
      group: item.group,
      expectedMpn: item.expectedMpn,
      status: item.status,
      correctedLcsc: item.correctedLcsc,
      lookupForm: activeProbe?.lookupForm ?? "none",
      rawShape: activeProbe?.rawShape ?? null,
      matchCount: activeProbe?.matchCount ?? 0,
      matches: activeProbe?.matches ?? [],
      reverseSearchCandidates: item.reverseSearchCandidates ?? [],
      geometryHash,
      ...(schCalibration ? { schCalibration } : {}),
      errors: [...(item.probed?.errors ?? []), ...(item.correctedProbe?.errors ?? [])],
    };

    const targetFileLcsc = item.requestedLcsc.startsWith("MPN:")
      ? item.correctedLcsc
      : item.requestedLcsc;

    if (targetFileLcsc) {
      const filePath = resolve(SNAPSHOT_DIR, `${targetFileLcsc}.json`);
      await writeSafeJson(filePath, {
        ...snapshot,
        requestedLcsc: targetFileLcsc,
        resolvedLcsc: targetFileLcsc,
      });
      writtenLcsc.add(targetFileLcsc);
    }

    if (item.correctedLcsc && !writtenLcsc.has(item.correctedLcsc)) {
      const corrSnapshot = {
        ...snapshot,
        requestedLcsc: item.correctedLcsc,
        resolvedLcsc: item.correctedLcsc,
        aliasOfRequestedLcsc: item.requestedLcsc,
      };
      await writeSafeJson(resolve(SNAPSHOT_DIR, `${item.correctedLcsc}.json`), corrSnapshot);
      writtenLcsc.add(item.correctedLcsc);
    }

    indexEntries.push({
      lcsc: item.requestedLcsc,
      group: item.group,
      expectedMpn: item.expectedMpn,
      status: item.status,
      correctedLcsc: item.correctedLcsc,
      lookupForm: snapshot.lookupForm,
      matchCount: snapshot.matchCount,
      manufacturerId: primary?.manufacturerId ?? null,
      name: primary?.name ?? null,
      deviceUuid: primary?.uuid ?? null,
      footprintName: primary?.footprint?.name ?? null,
      pinCount: Array.isArray(symGeom?.pins) ? symGeom.pins.length : 0,
      padCount: Array.isArray(fpGeom?.pads) ? fpGeom.pads.length : 0,
      hasSymbolGeometry: symGeom !== null,
      hasFootprintGeometry: fpGeom !== null,
      geometryHash,
      schCalibrationTransform: schCalibration?.matchedTransformId ?? null,
      schCalibrationMaxError: schCalibration?.maxError ?? null,
    });
  }

  if (!onlySet) {
    const indexDoc = {
      schemaVersion: 1,
      totalProbed: indexEntries.length,
      entries: indexEntries,
      buckDiscovery,
    };
    await writeSafeJson(resolve(SNAPSHOT_DIR, "index.json"), indexDoc);
  }

  console.log(`\nProbe complete. Wrote ${writtenLcsc.size} device snapshot(s) to fixtures/device-snapshots/v1/.`);
  for (const e of indexEntries) {
    console.log(
      `  [${e.group}] ${e.lcsc.padEnd(9)} status=${String(e.status).padEnd(12)} mpn=${String(e.manufacturerId || e.name || "-").padEnd(22)} fp=${String(e.footprintName || "-").padEnd(28)} pins=${e.pinCount} pads=${e.padCount} sym=${e.hasSymbolGeometry} fpGeom=${e.hasFootprintGeometry}${e.correctedLcsc ? ` -> ${e.correctedLcsc}` : ""}`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

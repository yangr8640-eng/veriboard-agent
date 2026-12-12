/**
 * @veriboard/device-resolver/decode
 * Runtime decoder for JLCEDA Pro `lib_Device.getByLcscIds` responses.
 * Empirically verified rawShape: Array<ILIB_DeviceSearchItem>, while also tolerating
 * LCSC-keyed object maps and single device objects.
 */

export interface DeviceMatch {
  uuid: string;
  libraryUuid?: string;
  name?: string;
  supplierId?: string;
  manufacturerId?: string;
  symbolUuid?: string;
  symbolName?: string;
  footprintUuid?: string;
  footprintName?: string;
  raw: Record<string, unknown>;
}

function toDeviceMatch(item: unknown): DeviceMatch | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return null;
  }
  const obj = item as Record<string, unknown>;
  const uuid = typeof obj.uuid === "string" ? obj.uuid.trim() : "";
  if (!uuid) {
    return null;
  }
  const symObj =
    obj.symbol && typeof obj.symbol === "object" ? (obj.symbol as Record<string, unknown>) : null;
  const fpObj =
    obj.footprint && typeof obj.footprint === "object"
      ? (obj.footprint as Record<string, unknown>)
      : null;

  return {
    uuid,
    libraryUuid: typeof obj.libraryUuid === "string" ? obj.libraryUuid : undefined,
    name: typeof obj.name === "string" ? obj.name : undefined,
    supplierId: typeof obj.supplierId === "string" ? obj.supplierId : undefined,
    manufacturerId: typeof obj.manufacturerId === "string" ? obj.manufacturerId : undefined,
    symbolUuid:
      typeof obj.symbolUuid === "string"
        ? obj.symbolUuid
        : typeof symObj?.uuid === "string"
          ? symObj.uuid
          : undefined,
    symbolName:
      typeof obj.symbolName === "string"
        ? obj.symbolName
        : typeof symObj?.name === "string"
          ? symObj.name
          : undefined,
    footprintUuid:
      typeof obj.footprintUuid === "string"
        ? obj.footprintUuid
        : typeof fpObj?.uuid === "string"
          ? fpObj.uuid
          : undefined,
    footprintName:
      typeof obj.footprintName === "string"
        ? obj.footprintName
        : typeof fpObj?.name === "string"
          ? fpObj.name
          : undefined,
    raw: obj,
  };
}

function collectMatches(value: unknown, out: DeviceMatch[]): void {
  if (!value || typeof value !== "object") {
    return;
  }
  if (Array.isArray(value)) {
    for (const el of value) {
      if (Array.isArray(el)) {
        collectMatches(el, out);
      } else {
        const m = toDeviceMatch(el);
        if (m) out.push(m);
      }
    }
    return;
  }
  const single = toDeviceMatch(value);
  if (single) {
    out.push(single);
  }
}

/**
 * Decodes raw return values from `eda.lib_Device.getByLcscIds(...)` across all three
 * possible container shapes:
 * 1. Array of device items (actual observed JLCEDA Pro v4.1.128 shape)
 * 2. Object keyed by LCSC part number (values may be single objects or arrays)
 * 3. Single device item object
 */
export function decodeLcscLookup(raw: unknown, lcscId?: string): DeviceMatch[] {
  if (!raw || typeof raw !== "object") {
    return [];
  }
  const out: DeviceMatch[] = [];

  if (Array.isArray(raw)) {
    collectMatches(raw, out);
    return out;
  }

  const single = toDeviceMatch(raw);
  if (single) {
    return [single];
  }

  const record = raw as Record<string, unknown>;
  if (lcscId) {
    const direct =
      record[lcscId] ?? record[lcscId.toUpperCase()] ?? record[lcscId.toLowerCase()];
    if (direct !== undefined) {
      collectMatches(direct, out);
      return out;
    }
  }

  for (const val of Object.values(record)) {
    collectMatches(val, out);
  }
  return out;
}

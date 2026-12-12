import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contentRef } from "./evidence.ts";
import type { Catalog, Protocol, Row, Split } from "./core.ts";

const root = new URL("../../../fixtures/", import.meta.url);
const manifestBytes = readFileSync(new URL("stress-3c/v1/manifest.json", root));
export const MANIFEST_SHA256 = "2551cef103cd147ce46492422d01d1cbb8540601c6e2455924c59891234a485c";
assert.equal(contentRef(manifestBytes), "sha256:" + MANIFEST_SHA256);
const manifest = JSON.parse(manifestBytes.toString("utf8")) as { files: Record<string, string> };

function lock<T>(v: T): T {
  if (v !== null && typeof v === "object") {
    for (const child of Object.values(v)) lock(child);
    Object.freeze(v);
  }
  return v;
}

function frozen<T>(path: string): T {
  const data = readFileSync(new URL(path, root));
  assert.equal(contentRef(data), "sha256:" + manifest.files[path], "FROZEN_DRIFT:" + path);
  return lock(JSON.parse(data.toString("utf8")) as T);
}
export const catalog = frozen<Catalog>("supply-3c/v1/specs/catalog-specs.json");
export const protocol = frozen<Protocol>("stress-3c/v1/protocol.json");
const bySku = new Map(catalog.parts.map((p) => [p.lcsc, p]));
export const parts = Object.freeze({
  size: bySku.size,
  get: (id: string) => bySku.get(id),
  has: (id: string) => bySku.has(id),
});
assert.equal(parts.size, 45);
assert.match(parts.get("C2891839")!.manufacturer, /YONGYUTAI/);
assert(catalog.parts.every((p) => /^C(?!99)[1-9]\d*$/.test(p.lcsc)));

export function frozenRows(split: Split): Row[] {
  assert(split === "dev" || split === "holdout");
  const a = frozen<Row[]>(`stress-3c/v1/${split}.json`);
  assert.equal(a.length, split === "dev" ? 60 : 30);
  assert.equal(new Set(a.map((r) => r.id)).size, a.length);
  assert(a.every((r) => r.split === split));
  return a;
}

// Board-level identities outside the frozen procurement candidate universe.
const supplements = new Map<string, readonly [string, string, string?]>([
  ["C23058", ["0603WAF4532T5E", "resistor", "45.3kΩ"]],
  ["C14890", ["0603WAF7322T5E", "resistor", "73.2kΩ"]],
  ["C2980800", ["CL21A106KAYNNNE", "capacitor", "10uF"]],
  ["C45783", ["CL21A226MAQNNNE", "capacitor", "22uF"]],
  ["C165948", ["TYPE-C-31-M-12", "usb_c_receptacle"]],
  ["C7519", ["USBLC6-2SC6", "esd_diode"]],
  ["C311983", ["TPS54302DDCR", "dcdc"]],
  ["C38117", ["SWPA4030S100MT", "inductor", "10uH"]],
  ["C84608", ["SWPA5040S100MT", "inductor", "10uH"]],
  ["C2977777", ["CH340N", "usb_uart_bridge"]],
  ["C84681", ["CH340C", "usb_uart_bridge"]],
  ["C529330", ["STM32G030F6P6TR", "mcu"]],
  ["C2691448", ["PZ254V-11-04P", "header"]],
  ["C72043", ["19-217/GHC-YR1S2/3T", "led"]],
  ["C2909890", ["SHT40-AD1B-R2", "sensor"]],
  ["C2757850", ["AHT20", "sensor"]],
]);

assert.equal(supplements.size, 16);
for (const id of supplements.keys()) {
  assert(/^C(?!99)[1-9]\d*$/.test(id), `INVALID_BOARD_SKU:${id}`);
  assert(!parts.has(id), `BOARD_CATALOG_COLLISION:${id}`);
}

export function boardPart(id: string) {
  const p = parts.get(id);
  if (p) return { mpn: p.mpn, role: p.role, value: p.properties.Value ?? "" };
  const extra = supplements.get(id);
  assert(extra, `UNKNOWN_BOARD_SKU:${id}`);
  return { mpn: extra[0], role: extra[1], value: extra[2] ?? "" };
}

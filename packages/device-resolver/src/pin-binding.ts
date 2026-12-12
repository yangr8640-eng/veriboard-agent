/**
 * @veriboard/device-resolver/pin-binding
 * Deterministic runtime binding of functional PinSelectors to probed symbol pins
 * and footprint pads. Never assumes `pinNumber === padNumber` without pad verification.
 */

import type { BoundPin, PinSelector } from "../../block-library/src/index.ts";
import type { FootprintPadGeometry, SymbolPinGeometry } from "./geometry.ts";

export type BindingErrorKind = "missing" | "ambiguous" | "ep_unknown";

export interface BindingError {
  kind: BindingErrorKind;
  logical: string;
  detail: string;
  candidatePinNumbers?: string[];
}

export type PinBindingResult =
  | { ok: true; pins: BoundPin[]; errors: [] }
  | { ok: false; pins: BoundPin[]; errors: BindingError[] };

/**
 * Normalizes a pin name or alias for matching:
 * - Preserves differential polarity suffix (`+` -> `P`, `-` -> `M`, e.g. `UD+` -> `UDP`, `D-` -> `DM`)
 * - Uppercases and strips all remaining non-alphanumeric characters
 */
export function normalizePinToken(raw: string): string {
  const trimmed = raw.trim().toUpperCase();
  const polarityPreserved = trimmed.replace(/\+$/, "P").replace(/-$/, "M");
  return polarityPreserved.replace(/[^A-Z0-9]/g, "");
}

function isExposedThermalPin(pin: SymbolPinGeometry): boolean {
  const norm = normalizePinToken(pin.pinName);
  return norm === "EP" || norm === "EPAD" || norm === "THERMAL" || norm === "THERMALPAD";
}

function findMatchingPadNumber(
  pinNumber: string,
  footprintPads: readonly FootprintPadGeometry[]
): string | null {
  const exact = footprintPads.find((p) => String(p.padNumber) === pinNumber);
  if (exact) return String(exact.padNumber);

  const upper = pinNumber.trim().toUpperCase();
  const caseMatch = footprintPads.find((p) => String(p.padNumber).trim().toUpperCase() === upper);
  return caseMatch ? String(caseMatch.padNumber) : null;
}

function matchSelectorPins(
  selector: PinSelector,
  symbolPins: readonly SymbolPinGeometry[]
): SymbolPinGeometry[] {
  const aliasSet = new Set(
    [selector.logical, ...selector.aliases].map((a) => normalizePinToken(a)).filter(Boolean)
  );
  const explicitNumbers =
    selector.pinNumbers && selector.pinNumbers.length > 0
      ? new Set(selector.pinNumbers.map((n) => String(n)))
      : null;

  const matched: SymbolPinGeometry[] = [];
  for (const pin of symbolPins) {
    if (explicitNumbers && explicitNumbers.has(String(pin.pinNumber))) {
      matched.push(pin);
      continue;
    }
    const normName = normalizePinToken(pin.pinName);
    if (normName && aliasSet.has(normName)) {
      matched.push(pin);
      continue;
    }
    // Also check slash-delimited alternate function tokens (e.g. "PA15/PA14-BOOT0")
    if (pin.pinName.includes("/")) {
      const parts = pin.pinName.split("/").map((p) => normalizePinToken(p));
      if (parts.some((p) => p && aliasSet.has(p))) {
        matched.push(pin);
      }
    }
  }
  return matched;
}

export function bindPins(
  selectors: readonly PinSelector[],
  symbolPins: readonly SymbolPinGeometry[],
  footprintPads: readonly FootprintPadGeometry[]
): PinBindingResult {
  const boundPins: BoundPin[] = [];
  const errors: BindingError[] = [];
  const boundPinNumbers = new Set<string>();

  for (const selector of selectors) {
    const matches = matchSelectorPins(selector, symbolPins);

    if (matches.length === 0) {
      if (selector.required) {
        errors.push({
          kind: "missing",
          logical: selector.logical,
          detail: `No symbol pin matched required selector "${selector.logical}" (aliases: ${selector.aliases.join(", ")})`,
        });
      }
      continue;
    }

    if (selector.cardinality === "one" && matches.length > 1) {
      errors.push({
        kind: "ambiguous",
        logical: selector.logical,
        detail: `Selector "${selector.logical}" expects cardinality="one" but matched ${matches.length} pins: ${matches.map((m) => `${m.pinNumber}:${m.pinName}`).join(", ")}`,
        candidatePinNumbers: matches.map((m) => m.pinNumber),
      });
      continue;
    }

    for (const pin of matches) {
      const padNumber = findMatchingPadNumber(pin.pinNumber, footprintPads);
      if (padNumber === null) {
        errors.push({
          kind: "missing",
          logical: selector.logical,
          detail: `Symbol pin ${pin.pinNumber} (${pin.pinName}) has no matching pad in footprintPads`,
          candidatePinNumbers: [pin.pinNumber],
        });
        continue;
      }
      boundPinNumbers.add(pin.pinNumber);
      boundPins.push({
        logical: selector.logical,
        pinId: pin.pinId,
        pinNumber: pin.pinNumber,
        padNumber,
        ...(selector.subPart ? { subPart: selector.subPart } : {}),
      });
    }
  }

  // Flag any exposed thermal pad present on the symbol that was not bound by any selector
  for (const pin of symbolPins) {
    if (isExposedThermalPin(pin) && !boundPinNumbers.has(pin.pinNumber)) {
      errors.push({
        kind: "ep_unknown",
        logical: pin.pinName || `EP_${pin.pinNumber}`,
        detail: `Exposed thermal pad pin ${pin.pinNumber} (${pin.pinName}) is not bound by any selector; EP potential must be explicitly specified.`,
        candidatePinNumbers: [pin.pinNumber],
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, pins: boundPins, errors };
  }
  return { ok: true, pins: boundPins, errors: [] };
}

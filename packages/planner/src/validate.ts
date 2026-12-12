/**
 * @veriboard/planner/validate
 * Strict JSON extraction, Draft 2020-12 BoardPlan / InfeasibleClaim schema validation
 * (rejecting unknown extra keys), block registry semantics, and RequirementLock compliance.
 */

import {
  DC_INPUT_PINOUT_TOKENS,
  FUNCTIONAL_BLOCK_MAP,
  UART_HEADER_PINOUT_TOKENS,
  type BlockId,
  type TopologyFamily,
} from "../../block-library/src/index.ts";
import type {
  BoardPlan,
  InfeasibleClaim,
  PlanObjective,
  RequirementLock,
} from "./types.ts";

const VALID_FAMILIES = new Set<TopologyFamily>(["usb_sensor", "industrial", "standalone"]);
const VALID_OBJECTIVES = new Set<PlanObjective>(["cost", "area", "stock", "thermal", "noise"]);
const ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

const BOARD_PLAN_ROOT_KEYS = new Set([
  "schemaVersion",
  "family",
  "board",
  "input",
  "blocks",
  "objectives",
  "assumptions",
]);
const BOARD_KEYS = new Set(["widthMm", "heightMm", "layers", "copperOz", "ambientC"]);
const INPUT_KEYS = new Set(["minV", "nominalV", "maxV", "availableMa"]);
const BLOCK_KEYS = new Set(["id", "kind", "params", "ports", "preferredMpns", "reqIds"]);
const INFEASIBLE_ROOT_KEYS = new Set(["schemaVersion", "status", "claims"]);
const CLAIM_KEYS = new Set(["code", "reqIds", "explanation"]);

export type ParsedPlannerResponse =
  | { ok: true; kind: "board_plan"; plan: BoardPlan }
  | { ok: true; kind: "infeasible"; claim: InfeasibleClaim }
  | { ok: false; errors: string[] };

export function extractJsonObjectText(rawText: string): string | null {
  const trimmed = rawText.trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenceMatch ? fenceMatch[1]!.trim() : trimmed;
  if (candidate.startsWith("{") && candidate.endsWith("}")) {
    return candidate;
  }
  const first = candidate.indexOf("{");
  const last = candidate.lastIndexOf("}");
  if (first >= 0 && last > first) {
    return candidate.slice(first, last + 1);
  }
  return null;
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: Set<string>,
  path: string,
  errors: string[]
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push(`${path}: unexpected extra property "${key}"`);
    }
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function isPositiveNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

function isScalar(v: unknown): v is string | number | boolean {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

function validateInfeasibleClaim(obj: Record<string, unknown>): ParsedPlannerResponse {
  const errors: string[] = [];
  checkAllowedKeys(obj, INFEASIBLE_ROOT_KEYS, "root", errors);
  if (obj.schemaVersion !== "1.0.0") errors.push(`schemaVersion must be "1.0.0"`);
  if (obj.status !== "INFEASIBLE") errors.push(`status must be "INFEASIBLE"`);
  if (!Array.isArray(obj.claims) || obj.claims.length === 0) {
    errors.push("claims must be a non-empty array");
  } else {
    obj.claims.forEach((c, idx) => {
      if (!isPlainObject(c)) {
        errors.push(`claims[${idx}] must be an object`);
        return;
      }
      checkAllowedKeys(c, CLAIM_KEYS, `claims[${idx}]`, errors);
      if (typeof c.code !== "string" || c.code.trim().length === 0) {
        errors.push(`claims[${idx}].code must be a non-empty string`);
      }
      if (!Array.isArray(c.reqIds) || c.reqIds.some((r) => typeof r !== "string" || !r.trim())) {
        errors.push(`claims[${idx}].reqIds must be an array of non-empty strings`);
      }
      if (typeof c.explanation !== "string" || c.explanation.trim().length === 0) {
        errors.push(`claims[${idx}].explanation must be a non-empty string`);
      }
    });
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, kind: "infeasible", claim: obj as unknown as InfeasibleClaim };
}

export function parseAndValidatePlannerOutput(
  rawText: string,
  locks: RequirementLock
): ParsedPlannerResponse {
  const jsonText = extractJsonObjectText(rawText);
  if (!jsonText) {
    return { ok: false, errors: ["Model output did not contain a JSON object"] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return {
      ok: false,
      errors: [`Malformed JSON: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, errors: ["Root JSON value must be an object"] };
  }

  if (parsed.status === "INFEASIBLE") {
    return validateInfeasibleClaim(parsed);
  }

  const errors: string[] = [];
  checkAllowedKeys(parsed, BOARD_PLAN_ROOT_KEYS, "root", errors);
  if (parsed.schemaVersion !== "1.0.0") {
    errors.push(`root.schemaVersion must be "1.0.0"`);
  }
  if (typeof parsed.family !== "string" || !VALID_FAMILIES.has(parsed.family as TopologyFamily)) {
    errors.push(`root.family must be one of usb_sensor | industrial | standalone`);
  }

  if (!isPlainObject(parsed.board)) {
    errors.push("root.board must be an object");
  } else {
    checkAllowedKeys(parsed.board, BOARD_KEYS, "board", errors);
    if (!isPositiveNumber(parsed.board.widthMm)) errors.push("board.widthMm must be > 0");
    if (!isPositiveNumber(parsed.board.heightMm)) errors.push("board.heightMm must be > 0");
    if (![2, 4, 6].includes(Number(parsed.board.layers))) errors.push("board.layers must be 2|4|6");
    if (![1, 2].includes(Number(parsed.board.copperOz))) errors.push("board.copperOz must be 1|2");
    if (typeof parsed.board.ambientC !== "number" || !Number.isFinite(parsed.board.ambientC)) {
      errors.push("board.ambientC must be a number");
    }
  }

  if (!isPlainObject(parsed.input)) {
    errors.push("root.input must be an object");
  } else {
    checkAllowedKeys(parsed.input, INPUT_KEYS, "input", errors);
    if (!isPositiveNumber(parsed.input.minV)) errors.push("input.minV must be > 0");
    if (!isPositiveNumber(parsed.input.nominalV)) errors.push("input.nominalV must be > 0");
    if (!isPositiveNumber(parsed.input.maxV)) errors.push("input.maxV must be > 0");
    if (!isPositiveNumber(parsed.input.availableMa)) errors.push("input.availableMa must be > 0");
    if (
      typeof parsed.input.minV === "number" &&
      typeof parsed.input.maxV === "number" &&
      parsed.input.minV > parsed.input.maxV
    ) {
      errors.push("input.minV must be <= input.maxV");
    }
  }

  if (!Array.isArray(parsed.objectives)) {
    errors.push("root.objectives must be an array");
  } else {
    for (const o of parsed.objectives) {
      if (typeof o !== "string" || !VALID_OBJECTIVES.has(o as PlanObjective)) {
        errors.push(`invalid objective "${String(o)}"`);
      }
    }
  }

  if (!Array.isArray(parsed.assumptions) || parsed.assumptions.some((a) => typeof a !== "string")) {
    errors.push("root.assumptions must be an array of strings");
  }

  if (!Array.isArray(parsed.blocks) || parsed.blocks.length === 0 || parsed.blocks.length > 64) {
    errors.push("root.blocks must be an array of 1..64 blocks");
  } else {
    const seenIds = new Set<string>();
    parsed.blocks.forEach((b, idx) => {
      if (!isPlainObject(b)) {
        errors.push(`blocks[${idx}] must be an object`);
        return;
      }
      checkAllowedKeys(b, BLOCK_KEYS, `blocks[${idx}]`, errors);
      if (typeof b.id !== "string" || !ID_RE.test(b.id)) {
        errors.push(`blocks[${idx}].id invalid identifier "${String(b.id)}"`);
      } else if (seenIds.has(b.id)) {
        errors.push(`duplicate block id "${b.id}"`);
      } else {
        seenIds.add(b.id);
      }

      const def =
        typeof b.kind === "string" ? FUNCTIONAL_BLOCK_MAP.get(b.kind as BlockId) : undefined;
      if (!def) {
        errors.push(`blocks[${idx}].kind unknown "${String(b.kind)}"`);
      }

      if (!isPlainObject(b.params)) {
        errors.push(`blocks[${idx}].params must be an object`);
      } else {
        for (const [pk, pv] of Object.entries(b.params)) {
          if (!ID_RE.test(pk)) errors.push(`blocks[${idx}].params invalid key "${pk}"`);
          if (!isScalar(pv)) errors.push(`blocks[${idx}].params.${pk} must be scalar`);
        }
      }

      if (!isPlainObject(b.ports) || Object.keys(b.ports).length === 0) {
        errors.push(`blocks[${idx}].ports must be a non-empty object`);
      } else {
        const declaredPorts = def ? new Set(def.ports.map((p) => p.name)) : null;
        for (const [pk, pv] of Object.entries(b.ports)) {
          if (typeof pv !== "string" || pv.trim().length === 0) {
            errors.push(`blocks[${idx}].ports.${pk} must be a non-empty net string`);
          }
          if (declaredPorts && !declaredPorts.has(pk)) {
            errors.push(`blocks[${idx}].ports.${pk} is not declared on block kind "${b.kind}"`);
          }
        }
      }

      if (
        !Array.isArray(b.preferredMpns) ||
        b.preferredMpns.some((m) => typeof m !== "string" || !m.trim())
      ) {
        errors.push(`blocks[${idx}].preferredMpns must be an array of non-empty strings`);
      }
      if (
        !Array.isArray(b.reqIds) ||
        b.reqIds.length === 0 ||
        b.reqIds.some((r) => typeof r !== "string" || !r.trim())
      ) {
        errors.push(`blocks[${idx}].reqIds must be a non-empty array of strings`);
      }
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const plan = parsed as unknown as BoardPlan;
  const semErrors = validatePlanSemanticsAndLocks(plan, locks);
  if (semErrors.length > 0) {
    return { ok: false, errors: semErrors };
  }

  return { ok: true, kind: "board_plan", plan };
}

export function validatePlanSemanticsAndLocks(
  plan: BoardPlan,
  locks: RequirementLock
): string[] {
  const errors: string[] = [];
  const kindsPresent = new Set<BlockId>(plan.blocks.map((b) => b.kind));

  // Registry family, requires, conflicts, and pinout tokens
  for (const b of plan.blocks) {
    const def = FUNCTIONAL_BLOCK_MAP.get(b.kind)!;
    if (!def.families.includes(plan.family)) {
      errors.push(`Block "${b.id}" (${b.kind}) is not allowed in family "${plan.family}"`);
    }
    for (const req of def.requires) {
      if (!kindsPresent.has(req)) {
        errors.push(`Block "${b.id}" (${b.kind}) requires block kind "${req}"`);
      }
    }
    for (const conf of def.conflicts) {
      if (kindsPresent.has(conf)) {
        errors.push(`Block "${b.id}" (${b.kind}) conflicts with block kind "${conf}"`);
      }
    }
    if (b.kind === "uart_header" && b.params.pinout !== undefined) {
      const toks = String(b.params.pinout)
        .split(",")
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean);
      for (const t of toks) {
        if (!(UART_HEADER_PINOUT_TOKENS as readonly string[]).includes(t)) {
          errors.push(`Block "${b.id}" uart_header has illegal pinout token "${t}"`);
        }
      }
    }
    if (b.kind === "dc_input" && b.params.pinout !== undefined) {
      const toks = String(b.params.pinout)
        .split(",")
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean);
      for (const t of toks) {
        if (!(DC_INPUT_PINOUT_TOKENS as readonly string[]).includes(t)) {
          errors.push(`Block "${b.id}" dc_input has illegal pinout token "${t}"`);
        }
      }
    }
  }

  if (plan.family === "standalone" && kindsPresent.has("mcu_min")) {
    errors.push('Topology family "standalone" must not contain "mcu_min"');
  }

  // RequirementLock compliance
  if (locks.boardSize) {
    if (
      plan.board.widthMm > locks.boardSize.widthMm + 1e-6 ||
      plan.board.heightMm > locks.boardSize.heightMm + 1e-6
    ) {
      errors.push(
        `Board ${plan.board.widthMm}x${plan.board.heightMm}mm violates locked size <= ${locks.boardSize.widthMm}x${locks.boardSize.heightMm}mm (${locks.boardSize.reqId})`
      );
    }
  }

  if (locks.ambientTempC && plan.board.ambientC < locks.ambientTempC.value - 1e-6) {
    errors.push(
      `board.ambientC=${plan.board.ambientC}°C violates locked ambient temperature ${locks.ambientTempC.value}°C (${locks.ambientTempC.reqId})`
    );
  }

  for (const forb of locks.forbiddenFeatures) {
    if (forb.feature === "usb_uart" && kindsPresent.has("usb_uart")) {
      errors.push(`Forbidden feature "usb_uart" present in plan (${forb.reqId}: "${forb.sourceSnippet}")`);
    }
    if (forb.feature === "led" && kindsPresent.has("led")) {
      errors.push(`Forbidden feature "led" present in plan (${forb.reqId}: "${forb.sourceSnippet}")`);
    }
    if (forb.feature === "swd" && kindsPresent.has("swd")) {
      errors.push(`Forbidden feature "swd" present in plan (${forb.reqId}: "${forb.sourceSnippet}")`);
    }
    if (forb.feature === "mcu" && kindsPresent.has("mcu_min")) {
      errors.push(`Forbidden feature "mcu" present in plan (${forb.reqId}: "${forb.sourceSnippet}")`);
    }
    if (forb.feature === "buck" && kindsPresent.has("buck")) {
      errors.push(`Forbidden feature "buck" present in plan (${forb.reqId}: "${forb.sourceSnippet}")`);
    }
    if (forb.feature === "regulator" && (kindsPresent.has("ldo") || kindsPresent.has("buck"))) {
      errors.push(`Forbidden feature "regulator" present in plan (${forb.reqId}: "${forb.sourceSnippet}")`);
    }
    if (forb.feature === "usb" && (kindsPresent.has("usb_c_sink") || kindsPresent.has("usb_uart") || kindsPresent.has("usb_esd"))) {
      errors.push(`Forbidden feature "usb" present in plan (${forb.reqId}: "${forb.sourceSnippet}")`);
    }
  }

  // Enforce required MPNs appear in preferredMpns of at least one block
  for (const reqMpn of locks.requiredMpns) {
    const normReq = reqMpn.mpn.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const stem = reqMpn.mpn.split("-")[0]!.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const mentioned = plan.blocks.some((b) =>
      b.preferredMpns.some((p) => {
        const pn = p.toUpperCase().replace(/[^A-Z0-9]/g, "");
        return pn === normReq || pn.includes(stem) || normReq.includes(pn);
      })
    );
    if (!mentioned) {
      errors.push(
        `Locked MPN "${reqMpn.mpn}" (${reqMpn.reqId}) was not included in any block's preferredMpns`
      );
    }
  }

  return errors;
}

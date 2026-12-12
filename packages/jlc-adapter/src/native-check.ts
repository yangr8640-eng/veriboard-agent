/**
 * @veriboard/jlc-adapter/native-check
 * Shared ground-truth JLCEDA Pro native PCB DRC, ratline, and stream-format validation gates.
 *
 * Used identically across `circuit-synthesis/execute.ts`, `project-reader`, and verification scripts
 * so no module ever treats missing fields, unhandled exceptions, or outer CLI wrapper envelopes as 0 errors.
 */

import type { LcedaCliAdapter, LcedaEnvelope } from "./index.ts";

export interface NativePcbCheck {
  state: "passed" | "failed";
  totalCount: number;
  failedItems: number;
  strict: boolean;
  ratlines: number;
  violations: unknown[];
  sample: unknown[];
  passed: boolean;
}

/**
 * Authoritative physical release predicate for JLCEDA Pro native PCB DRC + ratlines.
 */
export function verifyStrictNativePcb(
  n: NativePcbCheck | null | undefined
): boolean {
  return (
    Boolean(n) &&
    n!.state === "passed" &&
    n!.totalCount === 0 &&
    n!.failedItems === 0 &&
    n!.strict === true &&
    n!.ratlines === 0 &&
    Array.isArray(n!.violations) &&
    n!.violations.length === 0 &&
    n!.passed === true
  );
}

interface FormatValidateProblem {
  severity?: unknown;
  code?: unknown;
  docType?: unknown;
  type?: unknown;
  field?: unknown;
  id?: unknown;
}

interface FormatValidatePayload {
  ok?: unknown;
  summary?: {
    error?: unknown;
  };
  problems?: FormatValidateProblem[];
}

/**
 * Empirically verified visual/text-style display attributes omitted on `SCH_PAGE` `ATTR` atoms
 * by JLCEDA Pro v4.1.128 `eda.sch_Document.save()` (11 visual fields; never structural fields
 * such as `parentId`, `key`, `value`, `x`, or `y`).
 */
export const ALLOWED_NATIVE_SCH_ATTR_STYLE_FIELDS: ReadonlySet<string> = new Set([
  "keyVisible",
  "valueVisible",
  "rotation",
  "color",
  "fillColor",
  "fontFamily",
  "fontSize",
  "underline",
  "italic",
  "fontWeight",
  "align",
]);

export type StreamFormatValidationMode =
  | "strict_clean"
  | "native_style_compat"
  | "native_pcb_ui_compat"
  | "failed";

export interface StreamFormatValidationResult {
  passed: boolean;
  mode: StreamFormatValidationMode;
  exemptedAttrStyleCount: number;
  exemptedPcbUiCount?: number;
}

/**
 * Validates the inner business payload of `lceda-pro format validate`.
 * Even when a `.esch2`/`.epcb2` file is corrupted, the CLI exits 0 with outer `envelope.ok === true`
 * and sets inner `envelope.value.ok = false` + `envelope.value.summary.error > 0`.
 */
export function isFormatValidatePassed(res: LcedaEnvelope<unknown>): boolean {
  if (!res.ok || !res.value || typeof res.value !== "object") {
    return false;
  }
  const inner = res.value as FormatValidatePayload;
  return inner.ok === true && inner.summary?.error === 0;
}

const PCB_UI_SIGNATURES = [
  ["PREFERENCE", "preferenceConfig", "PREFERENCE"],
  ["PRIMITIVE", "display", '["PRIMITIVE","DRC",0]'],
  ["PRIMITIVE", "display", '["PRIMITIVE","PROHIBITEDREGION",0]'],
  ["PRIMITIVE", "display", '["PRIMITIVE","PARTITION",0]'],
] as const;

function matchesNativePcbUiErrors(
  errors: readonly FormatValidateProblem[]
): boolean {
  const remaining = new Set<string>(
    PCB_UI_SIGNATURES.map((row) => JSON.stringify(row))
  );
  if (errors.length !== remaining.size) return false;
  for (const p of errors) {
    if (
      p.severity !== "error" ||
      p.code !== "SCHEMA_REQUIRED" ||
      p.docType !== "PCB" ||
      typeof p.type !== "string" ||
      typeof p.field !== "string" ||
      typeof p.id !== "string" ||
      !remaining.delete(JSON.stringify([p.type, p.field, p.id]))
    ) {
      return false;
    }
  }
  return remaining.size === 0;
}

export function classifyStrictFormatPayload(
  filePath: string,
  strictRes: LcedaEnvelope<unknown>,
  lenientRes?: LcedaEnvelope<unknown>
): StreamFormatValidationResult {
  const fail: StreamFormatValidationResult = {
    passed: false,
    mode: "failed",
    exemptedAttrStyleCount: 0,
  };
  const path = filePath.toLowerCase();
  const sch = path.endsWith(".esch2");
  const pcb = path.endsWith(".epcb2");
  if (!sch && !pcb) return fail;

  if (isFormatValidatePassed(strictRes)) {
    return { passed: true, mode: "strict_clean", exemptedAttrStyleCount: 0 };
  }
  if (!strictRes.ok || !strictRes.value || typeof strictRes.value !== "object") {
    return fail;
  }

  const payload = strictRes.value as FormatValidatePayload;
  const count = payload.summary?.error;
  if (
    payload.ok !== false ||
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count <= 0 ||
    !Array.isArray(payload.problems)
  ) {
    return fail;
  }

  const errors = payload.problems.filter((p) => p?.severity === "error");
  if (errors.length !== count || !lenientRes || !isFormatValidatePassed(lenientRes)) {
    return fail;
  }

  if (pcb) {
    if (!matchesNativePcbUiErrors(errors)) return fail;
    return {
      passed: true,
      mode: "native_pcb_ui_compat",
      exemptedAttrStyleCount: 0,
      exemptedPcbUiCount: count,
    };
  }

  if (
    !errors.every(
      (p) =>
        p.code === "SCHEMA_REQUIRED" &&
        p.docType === "SCH_PAGE" &&
        p.type === "ATTR" &&
        typeof p.field === "string" &&
        ALLOWED_NATIVE_SCH_ATTR_STYLE_FIELDS.has(p.field)
    )
  ) {
    return fail;
  }

  return {
    passed: true,
    mode: "native_style_compat",
    exemptedAttrStyleCount: count,
  };
}

export async function validateEprj3StreamStrict(
  adapter: LcedaCliAdapter,
  filePath: string
): Promise<StreamFormatValidationResult> {
  const path = filePath.replaceAll("\\", "/");
  const strict = await adapter.execJson<FormatValidatePayload>(
    ["format", "validate", "--file", path, "--max-problems", "5000"],
    30_000
  );
  if (
    isFormatValidatePassed(strict) ||
    !strict.ok ||
    !/\.(esch2|epcb2)$/i.test(path)
  ) {
    return classifyStrictFormatPayload(path, strict);
  }
  const lenient = await adapter.validateFormat(path, true);
  return classifyStrictFormatPayload(path, strict, lenient);
}

/**
 * Shared strict numeric getter helper (`function readFiniteState(obj, getter, label)`).
 * Rejects `null`, `""`, `false`, `undefined`, and `NaN`/`Infinity` (avoiding `Number(null) === 0`).
 */
export const READ_FINITE_STATE_JS_FN = `
function readFiniteState(obj, getter, label) {
  if (typeof obj?.[getter] !== 'function') {
    throw new Error('GEOMETRY_GETTER_MISSING: ' + label);
  }
  const value = obj[getter]();
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('GEOMETRY_VALUE_INVALID: ' + label + ' value=' + String(value));
  }
  return value;
}
`;

/**
 * Injectable headless JLCEDA JS helper (`async function readNativePcbCheck()`).
 * Requires `function waitMs(ms)` to be in scope on the active PCB document.
 */
export const READ_NATIVE_PCB_CHECK_JS_FN = `
async function callWithCanvasSubRetry(fn) {
  const backoffs = [500, 1000, 2000];
  for (let attempt = 0; attempt <= backoffs.length; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const msg = String(err?.message || err);
      if (attempt < backoffs.length && msg.includes('没有相关订阅')) {
        await waitMs(backoffs[attempt]);
        continue;
      }
      throw err;
    }
  }
  throw new Error('CANVAS_SUB_RETRY_EXHAUSTED');
}

async function readNativePcbCheck() {
  const d = await callWithCanvasSubRetry(() => eda.pcb_Drc.checkDetailed());
  const strict = await callWithCanvasSubRetry(() => eda.pcb_Drc.check(true, false, false));

  if (
    !d ||
    (d.state !== 'passed' && d.state !== 'failed') ||
    !Number.isSafeInteger(d.totalCount) ||
    d.totalCount < 0 ||
    d.failedItems !== 0 ||
    !Array.isArray(d.violations) ||
    typeof strict !== 'boolean'
  ) {
    throw new Error(
      'PCB_DRC_INCOMPLETE: ' +
        JSON.stringify({
          state: d?.state ?? null,
          totalCount: d?.totalCount ?? null,
          failedItems: d?.failedItems ?? null,
          hasViolationsArray: Array.isArray(d?.violations),
          strictType: typeof strict,
        })
    );
  }

  const firstPage = await callWithCanvasSubRetry(() => eda.pcb_Document.getRatlines({ limit: 200 }));
  if (!firstPage || !Array.isArray(firstPage.items) || typeof firstPage.hasMore !== 'boolean') {
    throw new Error('RATLINES_INVALID');
  }
  if (firstPage.hasMore && firstPage.items.length === 0) {
    throw new Error('RATLINES_EMPTY_INTERMEDIATE_PAGE');
  }
  if (
    firstPage.total !== undefined &&
    (!Number.isSafeInteger(firstPage.total) || firstPage.total < 0)
  ) {
    throw new Error('RATLINES_TOTAL_INVALID');
  }

  let rats = null;
  if (firstPage.total !== undefined) {
    rats = firstPage.total;
    if (
      rats < firstPage.items.length ||
      (firstPage.hasMore && rats <= firstPage.items.length) ||
      (!firstPage.hasMore && rats !== firstPage.items.length)
    ) {
      throw new Error('RATLINES_INCOMPLETE');
    }
  } else if (!firstPage.hasMore) {
    rats = firstPage.items.length;
  } else {
    let acc = firstPage.items.length;
    let cursor = firstPage.nextCursor;
    const seenCursors = new Set();
    let hasMore = firstPage.hasMore;
    let pageCount = 1;
    const MAX_RATLINE_PAGES = 100;
    let observedLaterTotal = undefined;

    while (hasMore) {
      if (
        pageCount >= MAX_RATLINE_PAGES ||
        typeof cursor !== 'string' ||
        !cursor ||
        seenCursors.has(cursor)
      ) {
        throw new Error('RATLINES_INCOMPLETE');
      }
      seenCursors.add(cursor);
      pageCount += 1;
      const cur = cursor;
      const page = await callWithCanvasSubRetry(() =>
        eda.pcb_Document.getRatlines({ limit: 200, cursor: cur })
      );
      if (!page || !Array.isArray(page.items) || typeof page.hasMore !== 'boolean') {
        throw new Error('RATLINES_INVALID');
      }
      if (page.total !== undefined) {
        if (!Number.isSafeInteger(page.total) || page.total < 0) {
          throw new Error('RATLINES_TOTAL_INVALID');
        }
        if (observedLaterTotal !== undefined && page.total !== observedLaterTotal) {
          throw new Error('RATLINES_TOTAL_INCONSISTENT');
        }
        observedLaterTotal = page.total;
      }
      if (page.items.length === 0 && page.hasMore) {
        throw new Error('RATLINES_EMPTY_INTERMEDIATE_PAGE');
      }
      acc += page.items.length;
      hasMore = page.hasMore;
      cursor = page.nextCursor;
    }
    if (observedLaterTotal !== undefined && acc !== observedLaterTotal) {
      throw new Error('RATLINES_TOTAL_INCONSISTENT');
    }
    rats = acc;
  }

  return {
    state: d.state,
    totalCount: d.totalCount,
    failedItems: d.failedItems,
    strict,
    ratlines: rats,
    violations: d.violations,
    sample: d.violations.slice(0, 8),
    passed:
      d.state === 'passed' &&
      d.totalCount === 0 &&
      d.failedItems === 0 &&
      d.violations.length === 0 &&
      strict === true &&
      rats === 0,
  };
}
`;

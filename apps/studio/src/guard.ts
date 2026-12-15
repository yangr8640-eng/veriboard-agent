import {
  normalizeOutOfStock,
  validateBatchSize,
  validateLoadEnvelope,

  type LoadEnvelope,
} from "../../engineering-service/src/index.ts";

import {
  ExternalModelError,
} from "../../runtime/external.ts";

export type Data = Record<string, unknown>;

export class StudioError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);

    this.name = "StudioError";
    this.status = status;
    this.code = code;
  }
}

export function check(
  condition: unknown,

  code = "STUDIO_INVALID_REQUEST",

  status = 400
): asserts condition {
  if (!condition) {
    throw new StudioError(status, code);
  }
}

export function object(
  value: unknown
): Data {
  check(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (
        Object.getPrototypeOf(value) ===
          Object.prototype ||
        Object.getPrototypeOf(value) === null
      ),

    "STUDIO_OBJECT_REQUIRED"
  );

  return value as Data;
}

export function exact(
  value: unknown,

  allowed: readonly string[],

  required: readonly string[] = []
): Data {
  const data = object(value);

  check(
    Object.keys(data).every(
      (key) => allowed.includes(key)
    ),

    "STUDIO_UNKNOWN_FIELD"
  );

  check(
    required.every(
      (key) => Object.hasOwn(data, key)
    ),

    "STUDIO_MISSING_FIELD"
  );

  return data;
}

export function text(
  value: unknown,
  max = 512
): string {
  check(
    typeof value === "string" &&
      value.trim().length > 0 &&
      value.length <= max &&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u
        .test(value),

    "STUDIO_INVALID_TEXT"
  );

  return value.trim();
}

export function uuid(
  value: unknown
): string {
  check(
    typeof value === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        .test(value),

    "STUDIO_INVALID_ID"
  );

  return value;
}

export function digest(
  value: unknown
): string {
  check(
    typeof value === "string" &&
      /^[a-f0-9]{64}$/.test(value),

    "STUDIO_INVALID_SHA256"
  );

  return value;
}

export function flag(
  value: unknown,
  fallback: boolean
): boolean {
  if (value === undefined) return fallback;

  check(
    typeof value === "boolean",

    "STUDIO_INVALID_BOOLEAN"
  );

  return value;
}

export function selectedIds(
  value: unknown
): string[] {
  check(
    Array.isArray(value) &&
      value.length > 0 &&
      value.length <= 10_000 &&
      value.every(
        (id) =>
          typeof id === "string" &&
          /^op_[a-f0-9]{64}$/.test(id)
      ) &&
      new Set(value).size === value.length,

    "STUDIO_INVALID_OPERATION_SELECTION"
  );

  return [...value].sort();
}

export function equalIds(
  a: readonly string[],

  b: readonly string[]
): boolean {
  if (a.length !== b.length) return false;

  const left = [...a].sort();
  const right = [...b].sort();

  return left.every(
    (id, index) => id === right[index]
  );
}

export function envelope(
  value: unknown,

  treeSha256: string
): LoadEnvelope {
  const data = exact(
    value,

    [
      "schemaVersion",
      "provenance",
      "evidenceId",
      "sourceTreeSha256",

      "vinMinMv",
      "vinMaxMv",

      "continuousMa",
      "peakMa",
      "ambientC",

      "outputRangeMv",

      "loadAbsoluteMaximumMv",

      "enableRequirement",
    ]
  );

  exact(
    data.enableRequirement,

    ["mode"],

    ["mode"]
  );

  check(
    typeof data.evidenceId === "string" &&
      data.evidenceId.length <= 256,

    "STUDIO_ENVELOPE_EVIDENCE_INVALID"
  );

  try {
    return validateLoadEnvelope(
      data,

      treeSha256
    );
  } catch {
    throw new StudioError(
      400,

      "STUDIO_LOAD_ENVELOPE_INVALID"
    );
  }
}

export function batchSize(value: unknown): number {
  check(
    typeof value === "number",

    "STUDIO_BATCH_INVALID"
  );

  try {
    validateBatchSize(value);

    return value;
  } catch {
    throw new StudioError(
      400,

      "STUDIO_BATCH_INVALID"
    );
  }
}

export function stockouts(
  value: unknown
): string[] {
  if (value === undefined) return [];

  check(
    Array.isArray(value) &&
      value.length <= 128 &&
      value.every(
        (id) =>
          typeof id === "string" &&
          /^C(?!99)[1-9]\d{0,11}$/i.test(id)
      ),

    "STUDIO_STOCKOUT_INVALID"
  );

  try {
    return normalizeOutOfStock(
      [...value]
    );
  } catch {
    throw new StudioError(
      400,

      "STUDIO_STOCKOUT_INVALID"
    );
  }
}

export function safeError(
  error: unknown
): StudioError {
  if (error instanceof StudioError) {
    return error;
  }

  if (error instanceof ExternalModelError) {
    return new StudioError(
      400,
      error.code
    );
  }

  // 不透传 Node Error、工程路径、堆栈或请求正文。
  return new StudioError(
    500,

    "STUDIO_INTERNAL_ERROR"
  );
}

export function selectedFields(
  value: Data,

  keys: readonly string[]
): Data {
  const output: Data = {};

  for (const key of keys) {
    if (
      Object.hasOwn(value, key) &&
      value[key] !== undefined
    ) {
      output[key] = value[key];
    }
  }

  return output;
}

import { isUtf8 } from "node:buffer";

import {
  isDeepStrictEqual,
} from "node:util";

export class ProjectDataError extends Error {
  readonly code: string;

  readonly relativePath: string | null;

  constructor(
    code: string,

    relativePath: string | null = null,

    cause?: unknown
  ) {
    super(code, { cause });

    this.name = "ProjectDataError";
    this.code = code;
    this.relativePath = relativePath;
  }
}

export function requireData(
  value: unknown,

  code = "PROJECT_DATA_INVALID"
): asserts value {
  if (!value) {
    throw new ProjectDataError(code);
  }
}

export function sameData(
  actual: unknown,

  expected: unknown,

  code = "PROJECT_DATA_MISMATCH"
): void {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new ProjectDataError(code);
  }
}

export function parseProjectJson(
  text: string
): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ProjectDataError(
        "SYNTAX_ERROR",

        null,

        error
      );
    }

    throw error;
  }
}

export function decodeProjectText(
  bytes: Uint8Array,

  ignoreBOM = false
): string {
  requireData(
    isUtf8(bytes),

    "INVALID_PROJECT_UTF8"
  );

  return new TextDecoder(
    "utf-8",

    {
      fatal: true,
      ignoreBOM,
    }
  ).decode(bytes);
}

export function atProjectFile<T>(
  relativePath: string,

  read: () => T
): T {
  try {
    return read();
  } catch (error) {
    if (
      error instanceof ProjectDataError &&
      error.relativePath === null
    ) {
      throw new ProjectDataError(
        error.code,

        relativePath,

        error
      );
    }

    throw error;
  }
}

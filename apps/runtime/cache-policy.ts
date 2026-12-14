import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
} from "node:fs";

import {
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";

import { fileURLToPath } from "node:url";

import type {
  LlmMode,
} from "../../packages/llm-gateway/src/index.ts";

export const REPO_ROOT = realpathSync(
  fileURLToPath(new URL("../../", import.meta.url))
);

export const DEFAULT_LIVE_ROOT = join(
  REPO_ROOT,
  ".cache",
  "llm-live"
);

export class FrozenCacheReadOnlyError extends Error {
  readonly code = "FROZEN_CACHE_READ_ONLY";

  constructor() {
    super(
      "FROZEN_CACHE_READ_ONLY: live recordings cannot target fixtures"
    );

    this.name = "FrozenCacheReadOnlyError";
  }
}

function normalized(value: string): string {
  const result = resolve(value);

  return process.platform === "win32"
    ? result.toLowerCase()
    : result;
}

function within(parent: string, child: string): boolean {
  const r = relative(normalized(parent), normalized(child));

  return (
    r === "" ||
    (
      !isAbsolute(r) &&
      r !== ".." &&
      !r.startsWith(`..${sep}`)
    )
  );
}

export function assertMode(
  mode: unknown
): asserts mode is LlmMode {
  if (
    mode !== "off" &&
    mode !== "live" &&
    mode !== "replay"
  ) {
    throw new Error("INVALID_LLM_MODE");
  }
}

export function assertPurpose(value: string): void {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(value) ||
    value.endsWith(".") ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)
  ) {
    throw new Error("INVALID_LLM_PURPOSE");
  }
}

export function assertNonFrozenPath(value: string): void {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.includes("\0")
  ) {
    throw new Error("INVALID_CACHE_PATH");
  }

  const absolute = resolve(value);

  if (
    process.platform === "win32" &&
    !/^[A-Za-z]:\\/.test(absolute)
  ) {
    throw new Error("CACHE_NETWORK_OR_DEVICE_PATH_REJECTED");
  }

  const parts = absolute
    .slice(parse(absolute).root.length)
    .split(/[\\/]+/)
    .filter(Boolean);

  for (const part of parts) {
    if (
      part === "." ||
      part === ".." ||
      /[. ]$/.test(part) ||
      /[:\u0000-\u001f]/.test(part)
    ) {
      throw new Error("INVALID_CACHE_PATH_COMPONENT");
    }

    if (part.toLowerCase() === "fixtures") {
      throw new FrozenCacheReadOnlyError();
    }
  }

  if (within(join(REPO_ROOT, "fixtures"), absolute)) {
    throw new FrozenCacheReadOnlyError();
  }
}

/**
 * Builds a directory component by component.
 * Existing symbolic links and junctions are refused.
 *
 * This is a product-level safeguard for a local workspace.
 * Hostile concurrent filesystem mutation requires OS isolation.
 */
export function checkedLiveDirectory(
  requested: string
): string {
  assertNonFrozenPath(requested);

  const absolute = resolve(requested);
  const root = parse(absolute).root;

  let cursor = root;

  for (const part of absolute
    .slice(root.length)
    .split(sep)
    .filter(Boolean)) {
    cursor = join(cursor, part);

    assertNonFrozenPath(cursor);

    let stat = lstatSync(cursor, {
      throwIfNoEntry: false,
    });

    if (!stat) {
      try {
        mkdirSync(cursor, {
          mode: 0o700,
        });
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "EEXIST"
        ) {
          throw error;
        }
      }

      stat = lstatSync(cursor);
    }

    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error("CACHE_LINK_OR_NON_DIRECTORY_REJECTED");
    }

    const real = realpathSync(cursor);

    assertNonFrozenPath(real);

    if (normalized(real) !== normalized(cursor)) {
      throw new Error("CACHE_DIRECTORY_ALIAS_REJECTED");
    }
  }

  return realpathSync(absolute);
}

export function allocateLiveRun(
  requestedRoot?: string
): string {
  const base = checkedLiveDirectory(
    requestedRoot ?? DEFAULT_LIVE_ROOT
  );

  const run = mkdtempSync(join(base, "run-"));

  const actual = checkedLiveDirectory(run);

  if (!within(base, actual) || actual === base) {
    throw new Error("LIVE_CACHE_ISOLATION_FAILED");
  }

  return actual;
}

export function selectRuntimeCache(
  mode: LlmMode,
  requestedRoot?: string
): string | undefined {
  assertMode(mode);

  if (mode !== "live") {
    return requestedRoot;
  }

  return allocateLiveRun(requestedRoot);
}

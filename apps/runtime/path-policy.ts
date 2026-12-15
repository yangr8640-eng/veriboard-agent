import { realpathSync } from "node:fs";

import {
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";

import { fileURLToPath } from "node:url";

export const REPO_ROOT = realpathSync.native(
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
  const absolute = resolve(value);

  return process.platform === "win32"
    ? absolute.toLowerCase()
    : absolute;
}

function within(parent: string, child: string): boolean {
  const r = relative(
    normalized(parent),
    normalized(child)
  );

  return (
    r === "" ||
    (
      !isAbsolute(r) &&
      r !== ".." &&
      !r.startsWith(".." + sep)
    )
  );
}

export function assertNonFrozenPath(value: string): void {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.includes("\0")
  ) {
    throw new Error("INVALID_CACHE_PATH");
  }

  if (/^[\\/]{2}/.test(value)) {
    throw new Error(
      "CACHE_NETWORK_OR_DEVICE_PATH_REJECTED"
    );
  }

  if (
    value.split(/[\\/]+/).includes("..")
  ) {
    throw new Error("INVALID_CACHE_PATH_COMPONENT");
  }

  const absolute = resolve(value);

  if (
    process.platform === "win32" &&
    !/^[A-Za-z]:\\/.test(absolute)
  ) {
    throw new Error(
      "CACHE_NETWORK_OR_DEVICE_PATH_REJECTED"
    );
  }

  const parts = absolute
    .slice(parse(absolute).root.length)
    .split(/[\\/]+/)
    .filter(Boolean);

  for (const part of parts) {
    if (
      part === "." ||
      part === ".." ||
      /[. ]$/u.test(part) ||
      /[:\u0000-\u001f]/u.test(part)
    ) {
      throw new Error(
        "INVALID_CACHE_PATH_COMPONENT"
      );
    }

    if (part.toLowerCase() === "fixtures") {
      throw new FrozenCacheReadOnlyError();
    }
  }

  if (
    within(
      join(REPO_ROOT, "fixtures"),
      absolute
    )
  ) {
    throw new FrozenCacheReadOnlyError();
  }
}

import { mkdtempSync } from "node:fs";
import { join } from "node:path";

import type {
  LlmMode,
} from "../../packages/llm-gateway/src/index.ts";

import {
  assertNonFrozenPath,
  DEFAULT_LIVE_ROOT,
  FrozenCacheReadOnlyError,
} from "./path-policy.ts";

import {
  checkedDirectory,
  samePath,
  within,
} from "../project-workspace/src/tree.ts";

export * from "./path-policy.ts";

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

/**
 * 统一使用 P0-2 已验证的逐级目录身份检查。
 *
 * 短路径只有通过同父目录、dev/ino、
 * 可见目录项及链接检查后才允许规范化。
 */
export function checkedLiveDirectory(
  requested: string
): string {
  assertNonFrozenPath(requested);

  try {
    const actual = checkedDirectory(
      requested,
      true
    );

    assertNonFrozenPath(actual);

    const confirmed = checkedDirectory(actual);

    if (!samePath(actual, confirmed)) {
      throw new Error(
        "CACHE_DIRECTORY_ALIAS_REJECTED"
      );
    }

    return confirmed;
  } catch (error) {
    if (error instanceof FrozenCacheReadOnlyError) {
      throw error;
    }

    const message = error instanceof Error
      ? error.message
      : "";

    if (
      /PATH_LINK_REJECTED|DIRECTORY_LINK_OR_MISSING|PATH_SPECIAL_OR_HARDLINK|NON_PRIVATE_REGULAR_FILE/
        .test(message)
    ) {
      throw new Error(
        "CACHE_LINK_OR_NON_DIRECTORY_REJECTED"
      );
    }

    if (
      /ALIAS_REJECTED|PATH_ENTRY_IDENTITY_CHANGED|PATH_ENTRY_CHANGED_DURING_RESOLUTION|OUTPUT_DIRECTORY_CHANGED_DURING_CREATE|OUTPUT_DIRECTORY_RESOLUTION_DRIFT/
        .test(message)
    ) {
      throw new Error(
        "CACHE_DIRECTORY_ALIAS_REJECTED"
      );
    }

    throw error;
  }
}

export function allocateLiveRun(
  requestedRoot?: string
): string {
  const base = checkedLiveDirectory(
    requestedRoot ?? DEFAULT_LIVE_ROOT
  );

  const run = mkdtempSync(
    join(base, "run-")
  );

  const actual = checkedLiveDirectory(run);

  if (
    !within(base, actual) ||
    samePath(base, actual)
  ) {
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

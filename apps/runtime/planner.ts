import {
  planBoard as frozenPlanBoard,
} from "../../packages/planner/src/index.ts";

import {
  assertMode,
  selectRuntimeCache,
} from "./cache-policy.ts";

export * from "../../packages/planner/src/index.ts";

export async function planBoard(
  ...args: Parameters<typeof frozenPlanBoard>
): Promise<Awaited<ReturnType<typeof frozenPlanBoard>>> {
  const [text, options] = args;

  assertMode(options.mode);

  if (options.mode !== "live") {
    return frozenPlanBoard(...args);
  }

  const cacheDir = selectRuntimeCache(
    "live",
    options.cacheDir
  );

  return frozenPlanBoard(text, {
    ...options,
    cacheDir,
  });
}

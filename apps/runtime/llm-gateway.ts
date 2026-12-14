import {
  assertMode,
  assertPurpose,
  allocateLiveRun,
} from "./cache-policy.ts";

import {
  callLlm as frozenCallLlm,
  type CallLlmOptions,
  type LlmCallResult,
  type LlmRequest,
} from "../../packages/llm-gateway/src/index.ts";

export * from "../../packages/llm-gateway/src/index.ts";

export {
  FrozenCacheReadOnlyError,
  DEFAULT_LIVE_ROOT,
} from "./cache-policy.ts";

export interface RuntimeLlmCallResult
  extends LlmCallResult {
  liveCacheDir?: string;
}

export async function callLlm(
  req: LlmRequest,
  options: CallLlmOptions
): Promise<RuntimeLlmCallResult | null> {
  assertMode(options.mode);

  if (options.mode !== "live") {
    return frozenCallLlm(req, options);
  }

  assertPurpose(req.purpose);

  const liveCacheDir = allocateLiveRun(options.cacheDir);

  const result = await frozenCallLlm(
    req,
    {
      ...options,
      mode: "live",
      cacheDir: liveCacheDir,
    }
  );

  if (!result || result.fromCache) {
    throw new Error("LIVE_RECORDING_RESULT_INVALID");
  }

  return {
    ...result,
    liveCacheDir,
  };
}

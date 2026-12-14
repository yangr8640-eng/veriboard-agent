import {
  invokeBlindCritic as coreInvokeBlindCritic,
  invokeCodexAstraBlindCritic as coreInvokeCodex,
  runDualModelBlindAudit as coreDualAudit,
  runFrozenMediumDualModelAudit as coreFrozenAudit,
} from "../../packages/cross-verifier/src/index.ts";

import {
  assertMode,
  assertPurpose,
  allocateLiveRun,
} from "./cache-policy.ts";

export * from "../../packages/cross-verifier/src/index.ts";

export async function invokeBlindCritic(
  ...args: Parameters<typeof coreInvokeBlindCritic>
): Promise<Awaited<ReturnType<typeof coreInvokeBlindCritic>>> {
  const [contract, options] = args;

  assertMode(options.mode);

  if (options.mode !== "live") {
    return coreInvokeBlindCritic(...args);
  }

  assertPurpose(options.purpose);

  return coreInvokeBlindCritic(contract, {
    ...options,
    cacheDir: allocateLiveRun(options.cacheDir),
  });
}

export async function invokeCodexAstraBlindCritic(
  ...args: Parameters<typeof coreInvokeCodex>
): Promise<Awaited<ReturnType<typeof coreInvokeCodex>>> {
  const [contract, input] = args;

  const options = input ?? {};
  const mode = options.mode ?? "live";

  assertMode(mode);

  if (mode !== "live") {
    return coreInvokeCodex(...args);
  }

  assertPurpose(options.purpose ?? "codex-blind-critic");

  return coreInvokeCodex(contract, {
    ...options,
    mode: "live",
    cacheDir: allocateLiveRun(options.cacheDir),
  });
}

type DualArgs = Parameters<typeof coreDualAudit>;
type DualResult = Awaited<ReturnType<typeof coreDualAudit>>;

function liveArguments(args: DualArgs): DualArgs {
  const [contract, violations, eco, options] = args;

  assertPurpose(`${options.purposePrefix}-critic-a`);
  assertPurpose(`${options.purposePrefix}-critic-b`);

  return [
    contract,
    violations,
    eco,
    {
      ...options,
      cacheDir: allocateLiveRun(options.cacheDir),
    },
  ];
}

export async function runDualModelBlindAudit(
  ...args: DualArgs
): Promise<DualResult> {
  const options = args[3];

  assertMode(options.llmMode);

  if (options.llmMode !== "live") {
    return coreDualAudit(...args);
  }

  return coreDualAudit(...liveArguments(args));
}

export async function runFrozenMediumDualModelAudit(
  ...args: DualArgs
): Promise<DualResult> {
  const options = args[3];

  assertMode(options.llmMode);

  if (options.llmMode !== "live") {
    return coreFrozenAudit(...args);
  }

  return coreFrozenAudit(...liveArguments(args));
}

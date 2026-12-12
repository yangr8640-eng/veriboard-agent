/**
 * @veriboard/circuit-synthesis/route-retry
 * Deterministic multi-variant (`v0 -> v1 -> v2`) synthesis convergence loop.
 *
 * Each variant executes in an isolated `.eprj3` project folder (`${slug}-${variant}`)
 * so failed routes never pollute subsequent placement attempts.
 * - Immediately halts and rethrows if a background routing job cannot be confirmed terminated
 *   (`AUTO_ROUTE_CANCEL_UNCONFIRMED`, `AUTO_ROUTE_NO_JOB_ID`, or outer CLI timeout).
 * - Never silently returns an unconverged board or discards attempt history: always throws
 *   structured `SynthesisConvergenceError` carrying full `attempts` (preserving `cause`).
 */

import type { HardwareContractDocument } from "../../contract-ir/src/index.ts";
import type { LcedaCliAdapter } from "../../jlc-adapter/src/index.ts";
import {
  PlacementInfeasibleError,
  type PlacementVariant,
} from "../../placement/src/index.ts";
import {
  executeCompiledSynthesisPlan,
  isUnconfirmedLifecycleError,
  type SynthesisSelfCheckResult,
} from "./execute.ts";
import {
  buildSynthesisPlanFromContract,
  type BuildSynthesisPlanOptions,
  type CompiledSynthesisPlan,
  type RoutingProfile,
} from "./index.ts";

export interface VariantAttemptRecord {
  variant: PlacementVariant;
  projectSlug: string;
  routingProfile?: RoutingProfile;
  engineUsed?: RoutingProfile;
  routeDurationMs?: number;
  status: "converged" | "unconverged" | "placement_infeasible" | "execution_error";
  selfCheck?: SynthesisSelfCheckResult;
  errorMessage?: string;
}

export interface SynthesizedProjectResult {
  projectsRoot: string;
  projectDir: string;
  eprj3Path: string;
  routeStatus: unknown;
  plan: CompiledSynthesisPlan;
  variantUsed: PlacementVariant;
  attempts: VariantAttemptRecord[];
  selfCheck: SynthesisSelfCheckResult;
}

export class SynthesisConvergenceError extends Error {
  public readonly projectSlug: string;
  public readonly attempts: VariantAttemptRecord[];

  public constructor(
    projectSlug: string,
    attempts: VariantAttemptRecord[],
    options?: { cause?: unknown }
  ) {
    const detail = attempts
      .map((a) => {
        if (a.selfCheck) {
          return `${a.variant}(${a.engineUsed ?? a.routingProfile ?? "?"}): status=${a.status}, pcbDrc=${a.selfCheck.pcbDrc}, strict=${a.selfCheck.nativePcb.strict}, ratlines=${a.selfCheck.ratlines}, schDrc=${a.selfCheck.schDrc}, e06=${a.selfCheck.e06Passed}, unsnapped=${a.selfCheck.unsnapped.length}, pwrWidth=${a.selfCheck.powerWidthPassed}, netBind=${a.selfCheck.netBindingsPassed}`;
        }
        return `${a.variant}: status=${a.status}${a.errorMessage ? ` (${a.errorMessage})` : ""}`;
      })
      .join(" | ");
    super(
      `Synthesis failed to converge across variants for '${projectSlug}': ${detail}`,
      options
    );
    this.name = "SynthesisConvergenceError";
    this.projectSlug = projectSlug;
    this.attempts = attempts;
  }
}

/**
 * Synthesizes a preflight-approved `HardwareContractDocument` across deterministic
 * placement variants (`v0`, `v1`, `v2`), returning the first strictly converged
 * `.eprj3` project on disk.
 */
export async function synthesizeBoardWithRetry(
  adapter: LcedaCliAdapter,
  contract: HardwareContractDocument,
  options: BuildSynthesisPlanOptions = {}
): Promise<SynthesizedProjectResult> {
  const baseSlug = options.projectSlug ?? contract.projectName;
  const variantsToTry: PlacementVariant[] = options.variant
    ? [options.variant]
    : ["v0", "v1", "v2"];

  const attempts: VariantAttemptRecord[] = [];
  let lastCause: Error | null = null;

  for (const variant of variantsToTry) {
    const attemptSlug = `${baseSlug}-${variant}`;
    let plan: CompiledSynthesisPlan;
    try {
      plan = buildSynthesisPlanFromContract(contract, {
        ...options,
        projectSlug: attemptSlug,
        variant,
      });
    } catch (err) {
      if (err instanceof PlacementInfeasibleError) {
        lastCause = err;
        attempts.push({
          variant,
          projectSlug: attemptSlug,
          status: "placement_infeasible",
          errorMessage: err.message,
        });
        continue;
      }
      throw err;
    }

    try {
      const executed = await executeCompiledSynthesisPlan(adapter, plan);
      const actualPlan = executed.plan;
      attempts.push({
        variant,
        projectSlug: actualPlan.projectSlug,
        routingProfile: actualPlan.routingProfile,
        engineUsed: executed.selfCheck.engineUsed,
        routeDurationMs: executed.selfCheck.routeDurationMs,
        status: executed.selfCheck.converged ? "converged" : "unconverged",
        selfCheck: executed.selfCheck,
      });

      if (executed.selfCheck.converged) {
        return {
          projectsRoot: executed.projectsRoot,
          projectDir: executed.projectDir,
          eprj3Path: executed.eprj3Path,
          routeStatus: executed.routeStatus,
          plan: actualPlan,
          variantUsed: variant,
          attempts,
          selfCheck: executed.selfCheck,
        };
      }
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      if (isUnconfirmedLifecycleError(e.message)) {
        throw e;
      }
      lastCause = e;
      attempts.push({
        variant,
        projectSlug: attemptSlug,
        routingProfile: plan.routingProfile,
        status: "execution_error",
        errorMessage: e.message,
      });
      throw new SynthesisConvergenceError(baseSlug, attempts, { cause: e });
    }
  }

  throw new SynthesisConvergenceError(
    baseSlug,
    attempts,
    lastCause ? { cause: lastCause } : undefined
  );
}

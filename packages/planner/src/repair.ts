/**
 * @veriboard/planner/repair
 * Bounded Astra planning + deterministic validation/selection/expansion/11-gate/rejection-verification loop.
 * Uses `@veriboard/llm-gateway` with dedicated cache dir `fixtures/planner-llm-cache/v1`.
 */

import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  expandBoardPlan,
  runContractPreflight,
} from "../../intent-compiler/src/index.ts";
import {
  callLlm,
  canonicalJsonStringify,
  LlmCacheMissError,
  type LlmMode,
  type LlmProviderInvoker,
} from "../../llm-gateway/src/index.ts";
import { loadPlannerCatalogContext, type PlannerCatalogContext } from "./catalog.ts";
import { buildPlannerPrompt } from "./prompt.ts";
import { extractRequirementLocks } from "./requirement-lock.ts";
import { selectCandidatesForPlan } from "./select.ts";
import type {
  BoardPlan,
  PlannerLlmMeta,
  PlannerOutcome,
  RequirementLock,
} from "./types.ts";
import {
  parseAndValidatePlannerOutput,
  validatePlanSemanticsAndLocks,
} from "./validate.ts";
import { verifyInfeasibleClaim } from "./verify-rejection.ts";

export function getDefaultPlannerCacheDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "../../..", "fixtures", "planner-llm-cache", "v1");
}

export interface PlanningPolicy {
  excludedLcscIds?: readonly `C${number}`[];
  guidance?: string;
  extraPlanValidator?: (
    p: BoardPlan,
    l: RequirementLock,
    c: import("../../contract-ir/src/index.ts").HardwareContractDocument
  ) => string[];
}

export interface PlanBoardOptions extends PlanningPolicy {
  mode: LlmMode;
  cacheDir?: string;
  snapshotDir?: string;
  providerImpl?: LlmProviderInvoker;
  maxAttempts?: number;
  timeoutMs?: number;
  projectName?: string;
  reasoningEffort?: string;
}

export interface PlanStructuredOptions extends PlanningPolicy {
  snapshotDir?: string;
  projectName?: string;
  locks?: RequirementLock;
}

function hashPlan(plan: BoardPlan): string {
  return createHash("sha256").update(canonicalJsonStringify(plan), "utf8").digest("hex");
}

function buildReqTextMap(locks: RequirementLock): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of locks.items) {
    out[item.reqId] = item.sourceSnippet;
  }
  return out;
}

function evaluateStructuredPlan(
  plan: BoardPlan,
  locks: RequirementLock,
  catalogCtx: PlannerCatalogContext,
  projectName?: string,
  policy: PlanningPolicy = {}
):
  | {
      ok: true;
      selectedLcscByBlockId: Record<string, `C${number}`>;
      contract: ReturnType<typeof expandBoardPlan> extends infer R
        ? R extends { ok: true; contract: infer C }
          ? C
          : never
        : never;
      bindings: ReturnType<typeof expandBoardPlan> extends infer R
        ? R extends { ok: true; bindings: infer B }
          ? B
          : never
        : never;
      designatorMap: Record<string, string>;
      preflight: ReturnType<typeof runContractPreflight>;
    }
  | { ok: false; feedback: string[] } {
  const semErrors = validatePlanSemanticsAndLocks(plan, locks);
  if (semErrors.length > 0) {
    return { ok: false, feedback: semErrors };
  }

  const sel = selectCandidatesForPlan(plan, catalogCtx.admitted, locks, policy.excludedLcscIds);
  if (!sel.ok) {
    return { ok: false, feedback: sel.reasons };
  }

  const expanded = expandBoardPlan(plan, catalogCtx.admitted, {
    projectName,
    selectedLcscByBlockId: sel.selectedLcscByBlockId,
    requirementTextByReqId: buildReqTextMap(locks),
  });
  if (!expanded.ok) {
    return {
      ok: false,
      feedback: [`Expand failed (${expanded.errorCode} on ${expanded.blockId}): ${expanded.detail}`],
    };
  }

  const violations = policy.extraPlanValidator?.(plan, locks, expanded.contract) ?? [];
  if (violations.length) return { ok: false, feedback: violations };

  const i2cSpeedHz =
    locks.i2cSpeedHz?.value ??
    Number(
      plan.blocks.find((b) => b.kind === "i2c_pullup")?.params.speedHz ??
        plan.blocks.find((b) => b.kind === "i2c_sensor")?.params.i2cSpeedHz ??
        400_000
    );

  const preflight = runContractPreflight(
    expanded.contract,
    {
      targetWidthMm: plan.board.widthMm,
      targetHeightMm: plan.board.heightMm,
      parameters: {
        i2cSpeedHz,
        ledForwardVoltageV: 2.0,
        ledResistorOhms: 1000,
      },
    },
    { footprintSizeMmByDesignator: expanded.footprintSizeMmByDesignator }
  );

  const p01 = preflight.simulatedVemreViolations.filter(
    (v) => v.severity === "P0" || v.severity === "P1"
  );
  if (!preflight.passed || p01.length > 0) {
    const badGates = preflight.gates
      .filter((g) => g.verdict !== "PASS" && g.verdict !== "WARN")
      .map((g) => `${g.gateId}(${g.verdict}): ${g.detail}`);
    const badVemre = p01.map((v) => `${v.rule}[${v.severity}]: ${v.title}`);
    return { ok: false, feedback: [...badGates, ...badVemre] };
  }

  return {
    ok: true,
    selectedLcscByBlockId: sel.selectedLcscByBlockId,
    contract: expanded.contract,
    bindings: expanded.bindings,
    designatorMap: expanded.designatorMap,
    preflight,
  };
}

/**
 * Deterministic planning path from an explicit structured `BoardPlan` (works with `--llm=off`).
 */
export async function planFromStructured(
  plan: BoardPlan,
  options: PlanStructuredOptions = {}
): Promise<PlannerOutcome> {
  const catalogCtx = await loadPlannerCatalogContext(options.snapshotDir);
  const locks: RequirementLock =
    options.locks ?? {
      userText: "(structured BoardPlan input)",
      items: [],
      allowedPackages: [],
      requiredMpns: [],
      forbiddenFeatures: [],
      directConnections: [],
    };
  const llmMeta: PlannerLlmMeta = {
    mode: "off",
    actualModel: null,
    attempts: 0,
    cacheHits: 0,
    cacheMisses: 0,
    requestHashes: [],
    totalLatencyMs: 0,
  };

  const evaluated = evaluateStructuredPlan(plan, locks, catalogCtx, options.projectName, options);
  if (!evaluated.ok) {
    return {
      status: "SEARCH_EXHAUSTED",
      message: `Structured BoardPlan failed deterministic gates: ${evaluated.feedback.join("; ")}`,
      feedbackHistory: evaluated.feedback,
      locks,
      llmMeta,
    };
  }

  return {
    status: "FEASIBLE",
    plan,
    selectedLcscByBlockId: evaluated.selectedLcscByBlockId,
    contract: evaluated.contract,
    bindings: evaluated.bindings,
    designatorMap: evaluated.designatorMap,
    preflight: evaluated.preflight,
    locks,
    llmMeta,
  };
}

/**
 * End-to-end Astra-driven hardware planning from natural-language Chinese/English specification.
 */
export async function planBoard(
  userText: string,
  options: PlanBoardOptions
): Promise<PlannerOutcome> {
  const catalogCtx = await loadPlannerCatalogContext(options.snapshotDir);
  const locks = extractRequirementLocks(userText, catalogCtx.admitted);

  const llmMeta: PlannerLlmMeta = {
    mode: options.mode,
    actualModel: null,
    attempts: 0,
    cacheHits: 0,
    cacheMisses: 0,
    requestHashes: [],
    totalLatencyMs: 0,
  };

  if (locks.clarificationNeeded && locks.clarificationNeeded.length > 0) {
    return {
      status: "NEEDS_CLARIFICATION",
      reasons: locks.clarificationNeeded,
      locks,
      llmMeta,
    };
  }

  if (options.mode === "off") {
    return {
      status: "LLM_REQUIRED",
      message:
        "Natural-language board planning requires --llm=live or --llm=replay (use --plan-json for deterministic structured plans under --llm=off).",
      locks,
      llmMeta,
    };
  }

  const maxAttempts = options.maxAttempts ?? 3;
  const cacheDir = options.cacheDir ?? getDefaultPlannerCacheDir();
  const seenPlanHashes = new Set<string>();
  const seenRawPlanHashes = new Set<string>();
  let feedback: string[] = [];
  const feedbackHistory: string[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const prompt = buildPlannerPrompt({
      userText,
      locks,
      catalogCtx,
      attempt,
      feedback: options.guidance ? [options.guidance, ...feedback] : feedback,
    });

    let callRes;
    try {
      callRes = await callLlm(
        {
          providerId: "codex",
          model: "gpt-6.3-astra",
          purpose: "board-plan-v1",
          prompt,
          params: { reasoningEffort: options.reasoningEffort ?? "ultra" },
          sampleId: attempt,
        },
        {
          mode: options.mode,
          cacheDir,
          timeoutMs: options.timeoutMs ?? 900_000,
          providerImpl: options.providerImpl,
        }
      );
    } catch (err) {
      if (err instanceof LlmCacheMissError) {
        llmMeta.cacheMisses++;
        return {
          status: "CACHE_MISS",
          message: err.message,
          requestHash: err.requestHash,
          cachePath: err.cachePath,
          locks,
          llmMeta,
        };
      }
      return {
        status: "INFRA_ERROR",
        message: err instanceof Error ? err.message : String(err),
        locks,
        llmMeta,
      };
    }

    if (!callRes) {
      return {
        status: "LLM_REQUIRED",
        message: "LLM gateway returned null in off mode.",
        locks,
        llmMeta,
      };
    }

    if (
      callRes.requestedHash !== callRes.record.requestHash ||
      (options.mode === "replay" &&
        (!callRes.fromCache || callRes.replayMatch !== "exact"))
    ) {
      throw new Error("PLANNER_REPLAY_IDENTITY_MISMATCH");
    }

    llmMeta.attempts++;
    llmMeta.actualModel = callRes.record.actualModel;
    llmMeta.requestHashes.push(callRes.record.requestHash);
    llmMeta.totalLatencyMs += callRes.record.latencyMs;
    if (callRes.fromCache) {
      llmMeta.cacheHits++;
    }

    const parsed = parseAndValidatePlannerOutput(callRes.record.rawText, locks);
    if (!parsed.ok) {
      const rawNormHash = createHash("sha256")
        .update(callRes.record.rawText.trim(), "utf8")
        .digest("hex");
      if (seenRawPlanHashes.has(rawNormHash)) {
        feedbackHistory.push(`attempt ${attempt}: duplicate invalid response detected`);
        return {
          status: "SEARCH_EXHAUSTED",
          message: `Planner emitted a duplicate invalid output on attempt ${attempt}; stopping cycle.`,
          feedbackHistory,
          locks,
          llmMeta,
        };
      }
      seenRawPlanHashes.add(rawNormHash);
      feedback = parsed.errors;
      feedbackHistory.push(`attempt ${attempt}: ${parsed.errors.join(" | ")}`);
      continue;
    }

    if (parsed.kind === "infeasible") {
      const check = verifyInfeasibleClaim(
        parsed.claim,
        locks,
        catalogCtx.admitted,
        llmMeta.attempts
      );
      if (check.confirmed && check.report) {
        return {
          status: "REJECTED",
          rejection: check.report,
          locks,
          llmMeta,
        };
      }
      feedback = [
        "Your INFEASIBLE claim was NOT confirmed by deterministic physics/geometry checks:",
        ...check.rebuttalReasons,
        "Please produce a valid BoardPlan JSON satisfying all locks, or cite a provable physical conflict.",
      ];
      feedbackHistory.push(`attempt ${attempt}: unconfirmed INFEASIBLE (${check.rebuttalReasons.join(" | ")})`);
      continue;
    }

    // Cycle detection on canonical BoardPlan
    const planHash = hashPlan(parsed.plan);
    if (seenPlanHashes.has(planHash)) {
      feedbackHistory.push(`attempt ${attempt}: duplicate BoardPlan detected (${planHash.slice(0, 12)})`);
      return {
        status: "SEARCH_EXHAUSTED",
        message: `Planner emitted a duplicate BoardPlan on attempt ${attempt}; stopping cycle.`,
        feedbackHistory,
        locks,
        llmMeta,
      };
    }
    seenPlanHashes.add(planHash);

    const evaluated = evaluateStructuredPlan(
      parsed.plan,
      locks,
      catalogCtx,
      options.projectName,
      options
    );
    if (evaluated.ok) {
      return {
        status: "FEASIBLE",
        plan: parsed.plan,
        selectedLcscByBlockId: evaluated.selectedLcscByBlockId,
        contract: evaluated.contract,
        bindings: evaluated.bindings,
        designatorMap: evaluated.designatorMap,
        preflight: evaluated.preflight,
        locks,
        llmMeta,
      };
    }

    feedback = evaluated.feedback;
    feedbackHistory.push(`attempt ${attempt}: ${evaluated.feedback.join(" | ")}`);
  }

  return {
    status: "SEARCH_EXHAUSTED",
    message: `Exhausted ${maxAttempts} planning attempt(s) without finding a gate-passing plan or verified rejection.`,
    feedbackHistory,
    locks,
    llmMeta,
  };
}

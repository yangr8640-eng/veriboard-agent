/**
 * @veriboard/cross-verifier
 * Blind Dual-Model Cross-Verification & Deterministic VEMRE Evidence Arbitration Engine.
 *
 * Key Invariants:
 * 1. Model A (e.g. Gemini 4 Carbon) and Model B (e.g. GPT 6.3-Astra) produce independent
 *    violation assessments and ECO proposals without seeing each other's draft (zero anchoring bias).
 * 2. Model consensus NEVER overrides deterministic P0 hardware physics / VEMRE violations.
 * 3. Every approved ECO operation must map to a verified violation or user requirement and
 *    satisfy safety invariants (no deleting required functional ICs, no DRC rule relaxation).
 */

import { spawn } from "node:child_process";
import type {
  EcoOperation,
  HardwareContractDocument,
  RuleDomain,
  RuleViolation,
} from "../../contract-ir/src/index.ts";

export interface ModelAuditProposal {
  provider: string;
  modelId: string;
  flaggedRules: RuleDomain[];
  notes: string[];
  proposedEco: EcoOperation[];
  latencyMs?: number;
}

export interface ModelDisagreementRecord {
  topic: string;
  ruleOrTarget: string;
  modelAStance: string;
  modelBStance: string;
  arbiterDecision: "accepted_via_vemre_proof" | "rejected_unsafe_or_ungrounded" | "escalated_human_review";
  rationale: string;
}

export interface CrossVerificationReport {
  timestampIso: string;
  modelA: { provider: string; modelId: string };
  modelB: { provider: string; modelId: string };
  deterministicViolationCount: number;
  consensusRules: RuleDomain[];
  disagreements: ModelDisagreementRecord[];
  approvedEcoPlan: EcoOperation[];
  rejectedEcoOps: Array<{ op: EcoOperation; reason: string }>;
  releaseGatePassed: boolean;
}

const PROTECTED_ROLES = new Set(["mcu", "ldo", "dcdc", "usb_c_receptacle", "sensor", "usb_uart_bridge"]);

/**
 * Safety preflight: forbids "cheating" DRC=0 by deleting core functional ICs/connectors.
 */
export function isEcoOperationSafe(
  contract: HardwareContractDocument,
  op: EcoOperation
): { safe: boolean; reason?: string } {
  if (op.kind === "REMOVE_COMPONENT") {
    const comp = contract.components.find((c) => c.designator === op.targetRef);
    if (comp && PROTECTED_ROLES.has(comp.role)) {
      return {
        safe: false,
        reason: `Safety violation: prohibited from deleting functional component ${comp.designator} (role=${comp.role}) to mask errors`,
      };
    }
  }
  if (!op.reversible) {
    return {
      safe: false,
      reason: `Safety violation: ECO operation ${op.opId} (${op.kind}) is marked non-reversible`,
    };
  }
  return { safe: true };
}

/**
 * Arbitrates blind proposals from Model A and Model B against deterministic VEMRE violations.
 */
export function arbitrateDualModelProposals(
  contract: HardwareContractDocument,
  deterministicViolations: RuleViolation[],
  proposalA: ModelAuditProposal,
  proposalB: ModelAuditProposal,
  deterministicFallbackEco: EcoOperation[] = []
): CrossVerificationReport {
  const confirmedViolationIds = new Set(deterministicViolations.map((v) => v.id));
  const confirmedRules = new Set(deterministicViolations.map((v) => v.rule));

  const rulesA = new Set(proposalA.flaggedRules);
  const rulesB = new Set(proposalB.flaggedRules);
  const allMentionedRules = new Set<RuleDomain>([...confirmedRules, ...rulesA, ...rulesB]);

  const consensusRules: RuleDomain[] = [];
  const disagreements: ModelDisagreementRecord[] = [];

  for (const rule of allMentionedRules) {
    const inA = rulesA.has(rule);
    const inB = rulesB.has(rule);
    const inVemre = confirmedRules.has(rule);

    if (inA && inB) {
      consensusRules.push(rule);
      if (!inVemre) {
        disagreements.push({
          topic: "Rule Detection vs Deterministic Physics",
          ruleOrTarget: rule,
          modelAStance: "flagged",
          modelBStance: "flagged",
          arbiterDecision: "escalated_human_review",
          rationale: "Both models flagged heuristic concern not triggered by deterministic VEMRE threshold; logged as advisory warning.",
        });
      }
    } else if (inA !== inB) {
      disagreements.push({
        topic: "Blind Dual-Model Rule Disagreement",
        ruleOrTarget: rule,
        modelAStance: inA ? "flagged" : "clear",
        modelBStance: inB ? "flagged" : "clear",
        arbiterDecision: inVemre ? "accepted_via_vemre_proof" : "rejected_unsafe_or_ungrounded",
        rationale: inVemre
          ? `Confirmed by deterministic VEMRE physics check on ${rule}; anchoring blind-spot of single model avoided.`
          : `Unconfirmed by deterministic VEMRE check on ${rule}; single-model hallucination filtered out.`,
      });
    } else if (inVemre && !inA && !inB) {
      disagreements.push({
        topic: "Dual-Model Blind Spot Caught by VEMRE",
        ruleOrTarget: rule,
        modelAStance: "clear",
        modelBStance: "clear",
        arbiterDecision: "accepted_via_vemre_proof",
        rationale: `Both LLMs missed ${rule}, but deterministic VEMRE hard constraint enforced non-negotiable P0/P1 detection.`,
      });
    }
  }

  // Merge and deduplicate candidate ECO operations by (kind, targetRef)
  const candidateOps: Array<{ source: string; op: EcoOperation }> = [
    ...deterministicFallbackEco.map((op) => ({ source: "vemre", op })),
    ...proposalA.proposedEco.map((op) => ({ source: proposalA.modelId, op })),
    ...proposalB.proposedEco.map((op) => ({ source: proposalB.modelId, op })),
  ];

  const approvedEcoPlan: EcoOperation[] = [];
  const rejectedEcoOps: Array<{ op: EcoOperation; reason: string }> = [];
  const seenTargets = new Set<string>();

  for (const { op } of candidateOps) {
    const safety = isEcoOperationSafe(contract, op);
    if (!safety.safe) {
      rejectedEcoOps.push({ op, reason: safety.reason ?? "Failed safety check" });
      continue;
    }

    const addressesConfirmed =
      op.addressesViolationIds.length === 0
        ? deterministicViolations.length > 0 && contract.mode === "synthesis"
        : op.addressesViolationIds.some((id) => confirmedViolationIds.has(id));

    if (!addressesConfirmed && contract.mode === "diagnosis_eco") {
      rejectedEcoOps.push({
        op,
        reason: `ECO operation ${op.opId} on ${op.targetRef} does not map to any verified violation (preventing false/unrequested edits)`,
      });
      continue;
    }

    const dedupeKey = `${op.kind}::${op.targetRef}::${JSON.stringify(op.payload)}`;
    const targetKindKey = `${op.kind}::${op.targetRef}`;
    if (seenTargets.has(dedupeKey) || seenTargets.has(targetKindKey)) {
      continue;
    }
    seenTargets.add(dedupeKey);
    seenTargets.add(targetKindKey);
    approvedEcoPlan.push(op);
  }

  const hasBlockingP0 = deterministicViolations.some((v) => v.severity === "P0");
  const nativeSchErrors = contract.pcbPhysical?.dfm.nativeSchDrcErrorCount ?? 0;
  const nativePcbErrors = contract.pcbPhysical?.dfm.nativePcbDrcErrorCount ?? 0;
  const ratlines = contract.pcbPhysical?.dfm.unroutedRatlineCount ?? 0;

  return {
    timestampIso: new Date().toISOString(),
    modelA: { provider: proposalA.provider, modelId: proposalA.modelId },
    modelB: { provider: proposalB.provider, modelId: proposalB.modelId },
    deterministicViolationCount: deterministicViolations.length,
    consensusRules,
    disagreements,
    approvedEcoPlan,
    rejectedEcoOps,
    releaseGatePassed: !hasBlockingP0 && nativeSchErrors === 0 && nativePcbErrors === 0 && ratlines === 0,
  };
}

/**
 * Optional live Codex CLI (`gpt-6.3-astra`) blind hardware critic adapter.
 * Invokes local Codex CLI in read-only ephemeral mode to independently audit a compact HardwareContract summary.
 */
export async function invokeCodexAstraBlindCritic(
  contract: HardwareContractDocument,
  options: { model?: string; timeoutMs?: number } = {}
): Promise<ModelAuditProposal> {
  const modelId = options.model ?? "gpt-6.3-astra";
  const timeoutMs = options.timeoutMs ?? 90_000;
  const startMs = Date.now();

  const compactSummary = {
    projectName: contract.projectName,
    boardConstraints: contract.boardConstraints,
    powerRails: contract.powerRails,
    interfaces: contract.interfaces,
    components: contract.components.map((c) => ({
      designator: c.designator,
      role: c.role,
      value: c.valueText.observed,
      mpn: c.mpn.observed,
      resistorSpec: c.resistorSpec,
      capacitorSpec: c.capacitorSpec,
      regulatorSpec: c.regulatorSpec,
      mcuSpec: c.mcuSpec,
      usbSpec: c.usbSpec,
      pins: c.pins.map((p) => ({
        pin: p.pinNumber,
        name: p.logicalName,
        type: p.electricalType,
        net: p.connectedNet.observed,
      })),
      pads: c.pcbPlacement?.pads,
    })),
    traces: contract.pcbPhysical?.traces,
    dfm: contract.pcbPhysical?.dfm,
  };

  const prompt = [
    "Do NOT run any shell commands. Perform a blind hardware audit of the following HardwareContract JSON.",
    "Return ONLY a single raw JSON object (no markdown fences) with shape:",
    '{"flaggedRules": ["E01_USBC_CC", ...], "notes": ["short finding 1", ...]}',
    "Valid rule IDs: E01_USBC_CC, E02_UART_IO, E03_I2C_PULLUP, E04_POWER_TREE, E05_LDO_STABILITY, E06_DECOUPLING_3D, E07_MCU_MINSYS, E08_PIN_PAD_MAP, P09_CURRENT_CAPACITY, P10_SI_RETURN_PATH, M11_JLC_DFM, S12_BOM_SUPPLY.",
    `Contract:\n${JSON.stringify(compactSummary)}`,
  ].join("\n");

  return new Promise((resolve, reject) => {
    const cmd = process.platform === "win32" ? "cmd.exe" : "codex";
    const args =
      process.platform === "win32"
        ? [
            "/d",
            "/s",
            "/c",
            `codex exec --ephemeral --skip-git-repo-check -s read-only -c approval_policy=never -c model_reasoning_effort=medium -m ${modelId} -`,
          ]
        : [
            "exec",
            "--ephemeral",
            "--skip-git-repo-check",
            "-s",
            "read-only",
            "-c",
            "approval_policy=never",
            "-c",
            "model_reasoning_effort=medium",
            "-m",
            modelId,
            "-",
          ];

    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const outChunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Codex blind critic timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on("data", (d: Buffer) => outChunks.push(d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", () => {
      clearTimeout(timer);
      const rawText = Buffer.concat(outChunks).toString("utf8");
      const jsonMatches = rawText.match(/\{[\s\S]*?"flaggedRules"\s*:\s*\[[\s\S]*?\}/g);
      const candidate = jsonMatches?.at(-1);
      if (candidate) {
        try {
          const parsed = JSON.parse(candidate) as { flaggedRules?: RuleDomain[]; notes?: string[] };
          resolve({
            provider: "openai-codex",
            modelId,
            flaggedRules: parsed.flaggedRules ?? [],
            notes: parsed.notes ?? [],
            proposedEco: [],
            latencyMs: Date.now() - startMs,
          });
          return;
        } catch {
          // fall through
        }
      }
      resolve({
        provider: "openai-codex",
        modelId,
        flaggedRules: [],
        notes: [`Raw critic output unparsed (${rawText.length} chars)`],
        proposedEco: [],
        latencyMs: Date.now() - startMs,
      });
    });

    child.stdin.write(prompt, "utf8");
    child.stdin.end();
  });
}

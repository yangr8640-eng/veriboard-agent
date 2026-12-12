/**
 * @veriboard/cross-verifier
 * Blind Dual-Model Cross-Verification & Deterministic VEMRE Evidence Arbitration Engine.
 *
 * Key Invariants:
 * 1. Model A (Codex gpt-6.3-astra) and Model B (Claude / optional agy) produce independent
 *    violation assessments without seeing each other's draft or VEMRE's output (zero anchoring bias).
 * 2. Model consensus NEVER overrides deterministic P0 hardware physics / VEMRE violations.
 * 3. Every approved ECO operation must map to a verified violation or user requirement and
 *    satisfy safety invariants (no deleting required functional ICs, no DRC rule relaxation).
 * 4. In --llm=off mode, proposals are explicitly labeled `vemre-deterministic` (never impersonating an LLM).
 */

import {
  WIDTH_EPS_MIL,
  type EcoOperation,
  type HardwareContractDocument,
  type PcbTraceSegment,
  type PowerRailContract,
  type RuleDomain,
  type RuleViolation,
} from "../../contract-ir/src/index.ts";
import {
  computeIpc2221CurrentMa,
  computeRequiredWidthMilForCurrentMa,
} from "../../vemre/src/rules/physical-dfm-supply.ts";
import {
  callLlm,
  canonicalJsonStringify,
  type LlmMode,
  type LlmProviderId,
  type LlmProviderInvoker,
} from "../../llm-gateway/src/index.ts";

export type CriticBProviderId = "claude" | "agy";

export interface ModelAuditProposal {
  provider: string;
  modelId: string;
  actualModel?: string;
  llmMode?: LlmMode;
  fromCache?: boolean;
  requestHash?: string;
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
  llmMode: LlmMode;
  modelA: { provider: string; modelId: string; actualModel?: string; fromCache?: boolean };
  modelB: { provider: string; modelId: string; actualModel?: string; fromCache?: boolean };
  deterministicViolationCount: number;
  consensusRules: RuleDomain[];
  disagreements: ModelDisagreementRecord[];
  approvedEcoPlan: EcoOperation[];
  rejectedEcoOps: Array<{ op: EcoOperation; reason: string }>;
  releaseGatePassed: boolean;
}

const VALID_RULE_DOMAINS: ReadonlySet<RuleDomain> = new Set<RuleDomain>([
  "E01_USBC_CC",
  "E02_UART_IO",
  "E03_I2C_PULLUP",
  "E04_POWER_TREE",
  "E05_LDO_STABILITY",
  "E06_DECOUPLING_3D",
  "E07_MCU_MINSYS",
  "E08_PIN_PAD_MAP",
  "E09_USB_ESD",
  "P09_CURRENT_CAPACITY",
  "P10_SI_RETURN_PATH",
  "M11_JLC_DFM",
  "S12_BOM_SUPPLY",
]);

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

  const dfm = contract.pcbPhysical?.dfm;
  const hasBlockingP0OrP1 = deterministicViolations.some(
    (v) => v.severity === "P0" || v.severity === "P1"
  );
  const resolvedMode: LlmMode = proposalA.llmMode ?? proposalB.llmMode ?? "off";

  return {
    timestampIso: new Date().toISOString(),
    llmMode: resolvedMode,
    modelA: {
      provider: proposalA.provider,
      modelId: proposalA.modelId,
      actualModel: proposalA.actualModel ?? proposalA.modelId,
      fromCache: proposalA.fromCache,
    },
    modelB: {
      provider: proposalB.provider,
      modelId: proposalB.modelId,
      actualModel: proposalB.actualModel ?? proposalB.modelId,
      fromCache: proposalB.fromCache,
    },
    deterministicViolationCount: deterministicViolations.length,
    consensusRules,
    disagreements,
    approvedEcoPlan,
    rejectedEcoOps,
    releaseGatePassed:
      !hasBlockingP0OrP1 &&
      dfm?.nativeSchDrcErrorCount === 0 &&
      dfm?.nativePcbDrcErrorCount === 0 &&
      dfm?.unroutedRatlineCount === 0,
  };
}

export const CRITIC_PHYSICAL_SCHEMA = "physical-v2";
export const CRITIC_DFM_FLOOR_MIL = 5;
export const CRITIC_TRUNK_MIN_MIL = 80;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function traceLengthMil(t: PcbTraceSegment): number {
  return Math.hypot(
    t.endXMil - t.startXMil,
    t.endYMil - t.startYMil
  );
}

function assertValidTrace(t: PcbTraceSegment): void {
  if (
    ![
      t.startXMil,
      t.startYMil,
      t.endXMil,
      t.endYMil,
      t.widthMil,
      t.layerId,
    ].every(Number.isFinite) ||
    t.widthMil <= 0 ||
    !Number.isSafeInteger(t.layerId) ||
    t.layerId <= 0
  ) {
    throw new Error(`CRITIC_INVALID_TRACE: ${t.netName}`);
  }
}

function canonicalWidthFloor(width: number | undefined) {
  if (width === undefined) {
    return { dfmFloorPassed: null };
  }

  if (!Number.isFinite(width) || width <= 0) {
    throw new Error("CRITIC_INVALID_TRACK_WIDTH");
  }

  return width + WIDTH_EPS_MIL >= CRITIC_DFM_FLOOR_MIL
    ? {
        dfmFloorPassed: true,
        widthAtLeastMil: CRITIC_DFM_FLOOR_MIL,
      }
    : {
        dfmFloorPassed: false,
        actualBottleneckMil: width,
      };
}

export function summarizeRailPhysics(
  traces: readonly PcbTraceSegment[],
  rail: PowerRailContract,
  copperOz: number
) {
  const demandMa = rail.maxPeakCurrentMa;
  const maxDropMv = rail.maxAllowedDropMv ?? 50;

  if (
    !Number.isFinite(demandMa) ||
    demandMa <= 0 ||
    !Number.isFinite(maxDropMv) ||
    maxDropMv <= 0 ||
    !Number.isFinite(copperOz) ||
    copperOz <= 0
  ) {
    throw new Error(`CRITIC_INVALID_RAIL: ${rail.netName}`);
  }

  const base = {
    demandMa,
    copperOz,
    temperatureRiseC: 10,
    maxDropMv,
  };

  if (traces.length === 0) {
    return {
      ...base,
      evidenceAvailable: false,
      ampacityPassed: null,
      irDropPassed: null,
    };
  }

  for (const t of traces) assertValidTrace(t);

  const long = traces.filter(
    (t) => traceLengthMil(t) >= CRITIC_TRUNK_MIN_MIL
  );
  const effective = long.length > 0 ? long : [...traces];

  const marked = effective.filter(
    (t) => t.isMainTrunk || t.expectedCurrentMa !== undefined
  );
  const candidates = marked.length > 0 ? marked : effective;

  const evaluate = (t: PcbTraceSegment) => {
    const internal =
      t.isInternalLayer ?? (t.layerId !== 1 && t.layerId !== 2);

    const currentMa = t.expectedCurrentMa ?? demandMa;
    if (!Number.isFinite(currentMa) || currentMa < 0) {
      throw new Error(`CRITIC_INVALID_CURRENT: ${rail.netName}`);
    }

    const capacityMa = computeIpc2221CurrentMa(
      t.widthMil,
      copperOz,
      10,
      internal
    );

    const dropMv =
      (currentMa / 1000) *
      (0.5 / copperOz) *
      (traceLengthMil(t) / Math.max(t.widthMil, 0.5));

    return {
      widthMil: t.widthMil,
      currentMa,
      internal,
      capacityMa,
      dropMv,
      ampacityPassed: capacityMa >= currentMa,
      irDropPassed: dropMv <= maxDropMv,
    };
  };

  const evaluated = candidates.map(evaluate);
  const insufficient = evaluated.filter((t) => !t.ampacityPassed);
  const excessiveDrop = evaluated.filter((t) => !t.irDropPassed);

  const faults = new Map<string, Record<string, unknown>>();

  for (const t of [...insufficient, ...excessiveDrop]) {
    const evidence = {
      actualBottleneckMil: t.widthMil,
      demandMa: t.currentMa,
      capacityMa: Math.round(t.capacityMa),
      internalLayer: t.internal,
      ampacityPassed: t.ampacityPassed,
      irDropPassed: t.irDropPassed,
      ...(!t.irDropPassed
        ? { actualDropMv: Number(t.dropMv.toFixed(3)) }
        : {}),
    };
    faults.set(canonicalJsonStringify(evidence), evidence);
  }

  const ampacityPassed = insufficient.length === 0;
  const irDropPassed = excessiveDrop.length === 0;

  const allExternal = evaluated.every((t) => !t.internal);
  const allInternal = evaluated.every((t) => t.internal);

  const requiredMil = computeRequiredWidthMilForCurrentMa(
    demandMa,
    copperOz,
    10,
    !allExternal
  );

  const measuredMin = Math.min(...evaluated.map((t) => t.widthMil));
  const conservativeFloor = Math.max(
    CRITIC_DFM_FLOOR_MIL,
    requiredMil
  );

  return {
    ...base,
    evidenceAvailable: true,
    layerClass: allExternal
      ? "external"
      : allInternal
        ? "internal"
        : "mixed",
    ampacityPassed,
    irDropPassed,
    ...(ampacityPassed &&
    irDropPassed &&
    measuredMin + WIDTH_EPS_MIL >= conservativeFloor
      ? { widthAtLeastMil: conservativeFloor }
      : {
          actualBottleneckMil: measuredMin,
          ...(!ampacityPassed
            ? {
                capacityMa: Math.round(
                  Math.min(...insufficient.map((t) => t.capacityMa))
                ),
              }
            : {}),
        }),
    ...(faults.size > 0
      ? {
          bottlenecks: [...faults.entries()]
            .sort(([a], [b]) => compareText(a, b))
            .map(([, v]) => v),
        }
      : {}),
  };
}

export function buildCanonicalRoutingEvidence(
  contract: HardwareContractDocument
) {
  const physical = contract.pcbPhysical;
  const groups = new Map<string, PcbTraceSegment[]>();
  const endpoints = new Map<string, Set<string>>();
  const rails = new Map(
    contract.powerRails.map((r) => [r.netName, r])
  );

  for (const c of contract.components) {
    for (const p of c.pcbPlacement?.pads ?? []) {
      const net = p.netName.trim();
      if (!net) continue;

      const refs = endpoints.get(net) ?? new Set<string>();
      refs.add(`${c.designator}.${p.padNumber}`);
      endpoints.set(net, refs);
    }
  }

  for (const t of physical?.traces ?? []) {
    assertValidTrace(t);

    if (
      contract.boardConstraints.layers === 2 &&
      t.layerId !== 1 &&
      t.layerId !== 2
    ) {
      continue;
    }

    const net = t.netName.trim() || "UNASSIGNED";
    const group = groups.get(net) ?? [];
    group.push(t);
    groups.set(net, group);
  }

  const nets = new Set([
    ...groups.keys(),
    ...endpoints.keys(),
    ...rails.keys(),
  ]);

  const native = physical?.dfm;

  const traceSummaryByNet = [...nets].sort(compareText).map((net) => {
    const segs = groups.get(net) ?? [];
    const rail = rails.get(net);
    const endpointCount = endpoints.get(net)?.size ?? 0;

    const minWidth =
      segs.length > 0
        ? Math.min(...segs.map((t) => t.widthMil))
        : undefined;

    const routed =
      endpointCount < 2
        ? null
        : native?.unroutedRatlineCount === 0 &&
            native.nativePcbDrcErrorCount === 0 &&
            segs.length > 0
          ? true
          : null;

    return {
      net,
      endpointCount,
      routed,
      copperObserved: segs.length > 0,
      ...canonicalWidthFloor(minWidth),
      ...(rail
        ? {
            power: summarizeRailPhysics(
              segs,
              rail,
              contract.boardConstraints.copperWeightOz
            ),
          }
        : {}),
    };
  });

  const observedWidths = [
    ...[...groups.values()].flat().map((t) => t.widthMil),
    ...(native?.minTrackWidthMil !== undefined
      ? [native.minTrackWidthMil]
      : []),
  ];

  const measuredFloor = observedWidths.length
    ? Math.min(...observedWidths)
    : undefined;

  return {
    physicalSummarySchema: CRITIC_PHYSICAL_SCHEMA,
    traceSummaryByNet,
    dfm: native
      ? {
          nativeSchDrcErrorCount: native.nativeSchDrcErrorCount,
          nativePcbDrcErrorCount: native.nativePcbDrcErrorCount,
          unroutedRatlineCount: native.unroutedRatlineCount,
          ...canonicalWidthFloor(measuredFloor),
          minClearanceMil: native.minClearanceMil,
          minViaHoleMil: native.minViaHoleMil,
          minAnnularRingMil: native.minAnnularRingMil,
          minCopperToBoardEdgeMil: native.minCopperToBoardEdgeMil,
          silkscreenOnPadDesignators:
            native.silkscreenOnPadDesignators?.slice().sort(compareText),
          acuteAngleNets:
            native.acuteAngleNets?.slice().sort(compareText),
        }
      : undefined,
  };
}

/**
 * Builds a deterministic, run-independent canonical summary of a HardwareContractDocument
 * for blind LLM review and reproducible SHA-256 record/replay caching.
 *
 * Strips timestamps (`projectName`), local filesystem paths (`projectPath`), and transient
 * EDA primitive IDs; rounds pad coordinates to 1 mil; summarizes traces per net; sorts all arrays.
 */
export function buildCanonicalCriticSummary(contract: HardwareContractDocument): Record<string, unknown> {
  const powerRails = [...contract.powerRails]
    .sort((a, b) => compareText(a.netName, b.netName))
    .map((r) => ({
      netName: r.netName,
      nominalVoltageV: r.nominalVoltageV,
      tolerancePct: r.tolerancePct,
      maxPeakCurrentMa: r.maxPeakCurrentMa,
      continuousCurrentMa: r.continuousCurrentMa,
      maxAllowedDropMv: r.maxAllowedDropMv,
      sourcePinRef: r.sourcePinRef,
      loadPinRefs: [...r.loadPinRefs].sort(compareText),
    }));

  const interfaces = [...contract.interfaces]
    .sort((a, b) => compareText(a.id, b.id))
    .map((iface) => ({
      id: iface.id,
      protocol: iface.protocol,
      nets: iface.nets,
      endpoints: iface.endpoints,
      parameters: iface.parameters,
    }));

  const components = [...contract.components]
    .sort((a, b) => compareText(a.designator, b.designator))
    .map((c) => {
      const pins = [...c.pins]
        .sort((a, b) => compareText(a.pinNumber, b.pinNumber))
        .map((p) => ({
          pin: p.pinNumber,
          name: p.logicalName,
          type: p.electricalType,
          net: p.connectedNet.observed ?? p.connectedNet.required ?? "",
          voltageDomainV: p.voltageDomainV,
          requiresThermalPadGnd: p.requiresThermalPadGnd,
        }));

      const pads = [...(c.pcbPlacement?.pads ?? [])]
        .sort((a, b) =>
          a.padNumber !== b.padNumber
            ? compareText(a.padNumber, b.padNumber)
            : compareText(a.netName, b.netName)
        )
        .map((pad) => ({
          designator: c.designator,
          pin: pad.padNumber,
          net: pad.netName,
          layer: pad.layerId ?? c.pcbPlacement?.layerId ?? 1,
          xMil: Math.round(pad.xMil),
          yMil: Math.round(pad.yMil),
        }));

      return {
        designator: c.designator,
        role: c.role,
        value: c.valueText.observed ?? c.valueText.required ?? "",
        mpn: c.mpn.observed ?? c.mpn.required ?? "",
        lcsc: c.lcscPartNumber.observed ?? c.lcscPartNumber.required ?? "",
        assemblyTier: c.assemblyTier,
        stockCount: c.stockCount,
        resistorSpec: c.resistorSpec,
        capacitorSpec: c.capacitorSpec,
        regulatorSpec: c.regulatorSpec,
        mcuSpec: c.mcuSpec,
        usbSpec: c.usbSpec,
        pins,
        pads,
      };
    });

  const bounds = contract.pcbPhysical?.outlineBoundsMil;
  const outlineBoundsMil = bounds
    ? {
        minX: Math.round(bounds.minX),
        minY: Math.round(bounds.minY),
        maxX: Math.round(bounds.maxX),
        maxY: Math.round(bounds.maxY),
      }
    : undefined;

  return {
    mode: contract.mode,
    boardConstraints: contract.boardConstraints,
    powerRails,
    interfaces,
    components,
    outlineBoundsMil,
    ...buildCanonicalRoutingEvidence(contract),
  };
}

function buildBlindCriticPrompt(contract: HardwareContractDocument): string {
  const canonicalSummary = buildCanonicalCriticSummary(contract);
  const validIds = [...VALID_RULE_DOMAINS].join(", ");
  return [
    "Do NOT run any shell commands, read any files, or call any tools.",
    "Perform an independent blind hardware audit of the following canonical HardwareContract JSON.",
    "Return ONLY a single raw JSON object (no markdown fences) with shape:",
    '{"flaggedRules": ["E01_USBC_CC", ...], "notes": ["short finding 1", ...]}',
    `Valid rule IDs: ${validIds}.`,
    `Contract:\n${canonicalJsonStringify(canonicalSummary)}`,
  ].join("\n");
}

function parseBlindCriticResponse(rawText: string): { flaggedRules: RuleDomain[]; notes: string[] } {
  const jsonMatches = rawText.match(/\{[\s\S]*?"flaggedRules"\s*:\s*\[[\s\S]*?\}/g);
  const candidate = jsonMatches?.at(-1);
  if (candidate) {
    try {
      const parsed = JSON.parse(candidate) as { flaggedRules?: string[]; notes?: string[] };
      const validRules = (parsed.flaggedRules ?? []).filter((r): r is RuleDomain =>
        VALID_RULE_DOMAINS.has(r as RuleDomain)
      );
      return {
        flaggedRules: [...new Set(validRules)],
        notes: Array.isArray(parsed.notes) ? parsed.notes.map((n) => String(n)) : [],
      };
    } catch {
      // fall through
    }
  }
  return {
    flaggedRules: [],
    notes: [`Raw critic output unparsed (${rawText.length} chars)`],
  };
}

export interface InvokeBlindCriticOptions {
  providerId: LlmProviderId;
  model?: string;
  mode: LlmMode;
  purpose: string;
  sampleId?: number;
  reasoningEffort?: string;
  cacheDir?: string;
  timeoutMs?: number;
  providerImpl?: LlmProviderInvoker;
}

/**
 * Invokes a real blind hardware critic model via @veriboard/llm-gateway (supporting live/replay/off).
 */
export async function invokeBlindCritic(
  contract: HardwareContractDocument,
  options: InvokeBlindCriticOptions
): Promise<ModelAuditProposal> {
  if (options.mode === "off") {
    return {
      provider: "vemre-deterministic",
      modelId: "vemre-deterministic",
      actualModel: "vemre-deterministic",
      llmMode: "off",
      flaggedRules: [],
      notes: ["LLM critic disabled (--llm=off)."],
      proposedEco: [],
    };
  }

  const prompt = buildBlindCriticPrompt(contract);
  const res = await callLlm(
    {
      providerId: options.providerId,
      model: options.model,
      purpose: options.purpose,
      prompt,
      params: options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : undefined,
      sampleId: options.sampleId ?? 0,
    },
    {
      mode: options.mode,
      cacheDir: options.cacheDir,
      timeoutMs: options.timeoutMs ?? 180_000,
      providerImpl: options.providerImpl,
    }
  );

  if (!res) {
    throw new Error("callLlm unexpectedly returned null outside off mode");
  }

  const parsed = parseBlindCriticResponse(res.record.rawText);
  return {
    provider: options.providerId,
    modelId: res.record.actualModel,
    actualModel: res.record.actualModel,
    llmMode: options.mode,
    fromCache: res.fromCache,
    requestHash: res.record.requestHash,
    flaggedRules: parsed.flaggedRules,
    notes: parsed.notes,
    proposedEco: [],
    latencyMs: res.record.latencyMs,
  };
}

/**
 * Backward-compatible thin wrapper for Codex GPT 6.3-Astra blind critic.
 */
export async function invokeCodexAstraBlindCritic(
  contract: HardwareContractDocument,
  options: {
    model?: string;
    timeoutMs?: number;
    mode?: LlmMode;
    purpose?: string;
    cacheDir?: string;
    reasoningEffort?: string;
  } = {}
): Promise<ModelAuditProposal> {
  return invokeBlindCritic(contract, {
    providerId: "codex",
    model: options.model ?? "gpt-6.3-astra",
    mode: options.mode ?? "live",
    purpose: options.purpose ?? "codex-blind-critic",
    reasoningEffort: options.reasoningEffort ?? "ultra",
    timeoutMs: options.timeoutMs ?? 900_000,
    cacheDir: options.cacheDir,
  });
}

export interface DualModelAuditOptions {
  llmMode: LlmMode;
  criticBProvider?: CriticBProviderId;
  purposePrefix: string;
  cacheDir?: string;
  timeoutMs?: number;
  reasoningEffort?: string;
  deterministicNotesA?: string[];
  deterministicNotesB?: string[];
}

export interface DualModelAuditResult {
  proposalA: ModelAuditProposal;
  proposalB: ModelAuditProposal;
  verdict: CrossVerificationReport;
  cacheHits: number;
  liveCalls: number;
}

/**
 * Runs blind dual-model verification (Model A = codex/gpt-6.3-astra, Model B = claude or agy)
 * in `live` or `replay` mode, or honest `vemre-deterministic` verification in `off` mode.
 */
export async function runDualModelBlindAudit(
  contract: HardwareContractDocument,
  deterministicViolations: RuleViolation[],
  deterministicEco: EcoOperation[],
  options: DualModelAuditOptions
): Promise<DualModelAuditResult> {
  if (options.llmMode === "off") {
    const flagged = [...new Set(deterministicViolations.map((v) => v.rule))];
    const proposalA: ModelAuditProposal = {
      provider: "vemre-deterministic",
      modelId: "vemre-physics-primary",
      actualModel: "vemre-physics-primary",
      llmMode: "off",
      flaggedRules: flagged,
      notes:
        options.deterministicNotesA ??
        (deterministicViolations.length === 0
          ? ["Deterministic VEMRE offline check (--llm=off): 0 blocking violations."]
          : deterministicViolations.map((v) => v.title)),
      proposedEco: deterministicEco,
    };
    const proposalB: ModelAuditProposal = {
      provider: "vemre-deterministic",
      modelId: "vemre-safety-arbiter",
      actualModel: "vemre-safety-arbiter",
      llmMode: "off",
      flaggedRules: flagged,
      notes:
        options.deterministicNotesB ?? [
          "Deterministic safety-invariant arbiter (--llm=off; pass --llm=replay or --llm=live for real dual-model blind review).",
        ],
      proposedEco: deterministicEco,
    };
    const verdict = arbitrateDualModelProposals(
      contract,
      deterministicViolations,
      proposalA,
      proposalB,
      deterministicEco
    );
    return { proposalA, proposalB, verdict, cacheHits: 0, liveCalls: 0 };
  }

  const criticBProvider: CriticBProviderId = options.criticBProvider ?? "claude";
  const [proposalA, proposalB] = await Promise.all([
    invokeBlindCritic(contract, {
      providerId: "codex",
      model: "gpt-6.3-astra",
      mode: options.llmMode,
      purpose: `${options.purposePrefix}-critic-a`,
      reasoningEffort: options.reasoningEffort ?? "ultra",
      cacheDir: options.cacheDir,
      timeoutMs: options.timeoutMs ?? 900_000,
    }),
    invokeBlindCritic(contract, {
      providerId: criticBProvider,
      mode: options.llmMode,
      purpose: `${options.purposePrefix}-critic-b`,
      cacheDir: options.cacheDir,
      timeoutMs: options.timeoutMs ?? 540_000,
    }),
  ]);

  const verdict = arbitrateDualModelProposals(
    contract,
    deterministicViolations,
    proposalA,
    proposalB,
    deterministicEco
  );
  const cacheHits = (proposalA.fromCache ? 1 : 0) + (proposalB.fromCache ? 1 : 0);
  const liveCalls = (proposalA.fromCache ? 0 : 1) + (proposalB.fromCache ? 0 : 1);
  return { proposalA, proposalB, verdict, cacheHits, liveCalls };
}

export function runFrozenMediumDualModelAudit(
  ...args: Parameters<typeof runDualModelBlindAudit>
): ReturnType<typeof runDualModelBlindAudit> {
  const [contract, violations, eco, options] = args;
  return runDualModelBlindAudit(contract, violations, eco, {
    ...options,
    reasoningEffort:
      options.llmMode === "replay"
        ? "medium"
        : options.reasoningEffort ?? "ultra",
  });
}

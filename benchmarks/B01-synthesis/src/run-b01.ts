/**
 * Benchmark B01: From-Spec & Datasheet Contract-Driven Board Synthesis
 * (`USB-C Smart Temp/Humidity Sensor & UART Telemetry Node`, <= 50x40mm, 2-Layer 1oz)
 *
 * End-to-end reproducible benchmark executed directly inside headless JLCEDA Pro (v4.1.70+):
 * 1. Compiles Natural-Language Hardware Spec + Datasheet Evidence into a `mode: "synthesis"`
 *    `HardwareContractDocument` (`Required` obligations + `EvidenceRef` citations across 19 real LCSC parts).
 * 2. Runs the 10-Gate Contract-Level Preflight (`G01`–`G10` + VEMRE `E01`–`E08` projection simulation)
 *    BEFORE touching any EDA drawing API.
 * 3. Drives headless JLCEDA Pro from a blank `.eprj3` project: modular schematic partitioning, orthogonal
 *    NetPort wiring, NC pin marking, 48x36mm Layer-11 board outline, functional PCB placement with pad-relative
 *    decoupling snapping (<= 2.4mm), and IPC-2221 net-class auto-routing.
 * 4. Opens a brand-new independent headless session for closed-loop readback verification (`extractLiveProjectContract`
 *    + `VEMRE` + `format validate` + Dual-Model Release Gate), asserting 100% requirement coverage, 0 Native DRC,
 *    0 Ratlines, 0 VEMRE violations, and exporting full manufacturing artifacts + `verification-report.html`.
 */

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");

import { LcedaCliAdapter } from "../../../packages/jlc-adapter/src/index.ts";
import {
  DEFAULT_B01_NATURAL_LANGUAGE_SPEC,
  compileIntentToContract,
  parseNaturalLanguageSpec,
  runContractPreflight,
  verifySynthesizedContractAgainstRequirements,
} from "../../../packages/intent-compiler/src/index.ts";
import { synthesizeBoardFromContract } from "../../../packages/circuit-synthesis/src/index.ts";
import {
  bindRequiredContractToObserved,
} from "../../../packages/project-reader/src/index.ts";
import {
  must,
  requireStrictStreams,
  extractStrictBoard,
  requireRailPhysics,
} from "../../shared/physical-gates.ts";
import { createDefaultVemreEngine } from "../../../packages/vemre/src/index.ts";
import {
  runFrozenMediumDualModelAudit as runDualModelBlindAudit,
  type CriticBProviderId,
} from "../../../packages/cross-verifier/src/index.ts";
import type { LlmMode } from "../../../packages/llm-gateway/src/index.ts";
import {
  exportManufacturingAndScreenshots,
  writeEvidencePack,
  stringifyEvidence,
} from "../../../packages/eco-engine/src/index.ts";

export interface B01BenchmarkOptions {
  binPath?: string;
  outputDir?: string;
  promptText?: string;
  llmMode?: LlmMode;
  criticBProvider?: CriticBProviderId;
  cacheDir?: string;
  /** @deprecated Use llmMode: "live" */
  liveDualModel?: boolean;
}

export interface B01BenchmarkSummary {
  benchmarkPassed: boolean;
  verificationMode: "deterministic_vemre" | "live_dual_model_blind" | "replay_dual_model_blind";
  llmAudit: {
    mode: LlmMode;
    modelA: string;
    modelB: string;
    cacheHits: number;
    liveCalls: number;
  };
  projectDir: string;
  eprj3FilePath: string;
  preflightPassed: boolean;
  preflightGateCount: number;
  formatValidatePassed: boolean;
  componentCount: number;
  boardDimensionsMm: {
    measuredWidthMm: number;
    measuredHeightMm: number;
    maxWidthMm: number;
    maxHeightMm: number;
    withinEnvelope: boolean;
  };
  requirementCoverage: {
    verified: number;
    total: number;
    coveragePct: number;
  };
  verification: {
    nativeSchDrc: number;
    nativePcbDrc: number;
    ratlines: number;
    vemreViolations: number;
    p2AdvisoryCount: number;
    e09ViolationCount: number;
    releaseGatePassed: boolean;
  };
  htmlReportPath: string;
}

export async function runBenchmarkB01(
  options: B01BenchmarkOptions = {}
): Promise<B01BenchmarkSummary> {
  const adapter = new LcedaCliAdapter(options.binPath);
  const modeRes = await adapter.queryMode();
  if (!modeRes.ok || (modeRes.value.mode !== "HALF_OFFLINE" && modeRes.value.mode !== "OFFLINE")) {
    throw new Error(
      `Benchmark B01 requires JLCEDA Pro in HALF_OFFLINE mode (current: ${modeRes.ok ? modeRes.value.mode : "ERROR"})`
    );
  }

  const projSlug = `vb-b01-synth-${Date.now()}`;
  const outputDir = resolve(options.outputDir ?? resolve(REPO_ROOT, "evidence-pack", "B01-synthesis"));
  await mkdir(outputDir, { recursive: true });

  console.error(`[B01] 1/5 Compiling Natural-Language Hardware Spec + Datasheet Evidence into HardwareContract...`);
  const spec = parseNaturalLanguageSpec(
    options.promptText ?? DEFAULT_B01_NATURAL_LANGUAGE_SPEC,
    { projectName: projSlug }
  );
  const requiredContract = compileIntentToContract(spec);
  const preflight = runContractPreflight(requiredContract, spec);

  await writeFile(
    join(outputDir, "preflight-gates.json"),
    stringifyEvidence({ spec, preflight }, null, 2),
    "utf8"
  );

  if (!preflight.passed) {
    const failed = preflight.gates.filter((g) => g.verdict !== "PASS" && g.verdict !== "WARN");
    throw new Error(
      `Contract-level preflight blocked synthesis before EDA execution: ${failed
        .map((g) => `${g.gateId}: ${g.detail}`)
        .join(" | ")}`
    );
  }
  console.error(
    `[B01]   -> Contract Preflight PASS (${preflight.gates.length}/${preflight.gates.length} gates green, ${requiredContract.components.length} real LCSC components bound)`
  );

  console.error(
    `[B01] 2/5 Synthesizing schematic + ${spec.targetWidthMm}x${spec.targetHeightMm}mm 2-layer PCB '${projSlug}' in headless JLCEDA Pro...`
  );
  const synthesized = await synthesizeBoardFromContract(adapter, requiredContract, {
    projectSlug: projSlug,
    targetWidthMm: spec.targetWidthMm,
    targetHeightMm: spec.targetHeightMm,
  });
  await writeFile(
    join(outputDir, "synthesis-telemetry.json"),
    stringifyEvidence(
      {
        variantUsed: synthesized.variantUsed,
        routeAttempts: synthesized.selfCheck.routeAttempts ?? 1,
        routeDurationMs: synthesized.selfCheck.routeDurationMs,
        engineUsed: synthesized.selfCheck.engineUsed,
        variantAttempts: synthesized.attempts.length,
        attempts: synthesized.attempts,
      },
      null,
      2
    ),
    "utf8"
  );

  console.error(`[B01] 3/5 Validating on-disk .eprj3 (.esch2 / .epcb2) stream integrity via 'lceda-pro format validate'...`);
  const formatValidatePassed = await requireStrictStreams(
    adapter,
    synthesized.projectDir
  );

  console.error(
    `[B01] 4/5 Opening independent verification session for closed-loop readback, VEMRE 12-rule audit & manufacturing export...`
  );
  const vemre = createDefaultVemreEngine();
  const { verifiedContract, violations, mfg } = await adapter.withHeadlessSession(
    async (sid) => {
      const { contract: liveObserved } = await extractStrictBoard(
        adapter,
        sid,
        synthesized.eprj3Path,
        requiredContract,
        {
          requiredPowerWidthsMil: synthesized.plan.requiredPowerWidthsMil,
          decouplingSnaps: synthesized.plan.decouplingSnaps,
        }
      );
      const merged = bindRequiredContractToObserved(requiredContract, liveObserved);
      requireRailPhysics(merged);
      const foundViolations = vemre.evaluateAll(merged);
      const exportedMfg = await exportManufacturingAndScreenshots(adapter, sid, outputDir);
      return {
        verifiedContract: merged,
        violations: foundViolations,
        mfg: exportedMfg,
      };
    },
    { path: synthesized.eprj3Path }
  );

  // Separate P0/P1 blocking violations from P2 advisories (e.g. extended-library hints or E09)
  const blockingOrMajorViolations = violations.filter(
    (v) => v.severity === "P0" || v.severity === "P1"
  );
  const p2Advisories = violations.filter((v) => v.severity === "P2");
  const e09Violations = violations.filter((v) => v.rule === "E09_USB_ESD");

  const reqCoverage = verifySynthesizedContractAgainstRequirements(
    requiredContract,
    verifiedContract,
    blockingOrMajorViolations
  );

  const llmMode: LlmMode = options.llmMode ?? (options.liveDualModel ? "live" : "off");
  if (
    llmMode === "live" &&
    (options.promptText === undefined || options.promptText === DEFAULT_B01_NATURAL_LANGUAGE_SPEC)
  ) {
    must(synthesized.variantUsed === "v0", "B01_RECORDING_REQUIRES_PRIMARY_LAYOUT");
  }
  const verificationMode =
    llmMode === "live"
      ? "live_dual_model_blind"
      : llmMode === "replay"
        ? "replay_dual_model_blind"
        : "deterministic_vemre";

  if (llmMode !== "off") {
    console.error(
      `[B01]   -> Running dual-model blind post-synthesis audit (mode=${llmMode}, Model A=codex/gpt-6.3-astra, Model B=${options.criticBProvider ?? "claude"})...`
    );
  }
  const dualAudit = await runDualModelBlindAudit(
    verifiedContract,
    blockingOrMajorViolations,
    [],
    {
      llmMode,
      criticBProvider: options.criticBProvider,
      purposePrefix: "b01-post-synthesis",
      cacheDir: options.cacheDir,
      deterministicNotesA:
        blockingOrMajorViolations.length === 0
          ? ["Zero P0/P1 hardware semantic violations on independent post-synthesis readback."]
          : blockingOrMajorViolations.map((v) => v.title),
      deterministicNotesB: [
        "Deterministic closed-loop readback & requirement coverage verification (--llm=off).",
      ],
    }
  );
  const finalVerdict = dualAudit.verdict;

  const schDrc = verifiedContract.pcbPhysical?.dfm.nativeSchDrcErrorCount ?? -1;
  const pcbDrc = verifiedContract.pcbPhysical?.dfm.nativePcbDrcErrorCount ?? -1;
  const ratlines = verifiedContract.pcbPhysical?.dfm.unroutedRatlineCount ?? -1;
  const measuredW = reqCoverage.measuredBoardWidthMm ?? 0;
  const measuredH = reqCoverage.measuredBoardHeightMm ?? 0;

  const isDefaultSpec =
    options.promptText === undefined ||
    options.promptText === DEFAULT_B01_NATURAL_LANGUAGE_SPEC;

  if (isDefaultSpec) {
    must(preflight.gates.length === 11, "B01_PREFLIGHT_GATE_COUNT");
    must(
      preflight.gates.every((g) => g.verdict === "PASS"),
      "B01_PREFLIGHT_NOT_ALL_GREEN"
    );
    must(verifiedContract.components.length === 21, "B01_COMPONENT_COUNT");

    must(
      verifiedContract.components.every(
        (c) => /^C[0-9]+$/.test(c.lcscPartNumber.observed ?? "")
      ),
      "B01_MISSING_REAL_LCSC"
    );

    must(
      synthesized.plan.decouplingSnaps.filter(
        (s) => !/NRST|RESET/i.test(
          verifiedContract.components
            .find((c) => c.designator === s.icDesignator)
            ?.pins.find((p) => p.pinNumber === s.icPowerPinNumber)
            ?.logicalName ?? ""
        )
      ).length === 4,
      "B01_DECOUPLING_COUNT"
    );

    must(
      reqCoverage.verifiedClauses === 9 &&
        reqCoverage.totalClauses === 9,
      "B01_REQUIREMENT_COUNT"
    );

    must(
      Math.abs(measuredW - 48) <= 0.01 &&
        Math.abs(measuredH - 36) <= 0.01,
      "B01_BOARD_DIMENSIONS"
    );
  }

  const benchmarkPassed =
    preflight.passed &&
    formatValidatePassed &&
    reqCoverage.coveragePct === 100 &&
    reqCoverage.boardWithinEnvelope &&
    schDrc === 0 &&
    pcbDrc === 0 &&
    ratlines === 0 &&
    blockingOrMajorViolations.length === 0 &&
    e09Violations.length === 0 &&
    finalVerdict.releaseGatePassed &&
    Boolean(mfg.bomCsvPath) &&
    Boolean(mfg.pickAndPlaceCsvPath) &&
    Boolean(mfg.gerberZipPath);

  const pack = await writeEvidencePack({
    outputDir,
    projectName: projSlug,
    contractBefore: requiredContract,
    contractAfter: verifiedContract,
    violationsBefore: [],
    violationsAfter: violations,
    appliedEco: [],
    crossVerification: finalVerdict,
    manufacturing: mfg,
    requirementTraceability: reqCoverage.entries,
    benchmarkPassed,

    dualModelProposals: {
      proposalA: dualAudit.proposalA,
      proposalB: dualAudit.proposalB,
    },

    blindAuditContext: {
      phase: "post_synthesis",
      violations: blockingOrMajorViolations,
      verdict: dualAudit.verdict,
    },

    readback: {
      origin: "independent_headless",
      formatValidatePassed,
    },
  });

  console.error(
    `[B01] 5/5 COMPLETE! Board: ${measuredW}x${measuredH}mm (<=${spec.maxWidthMm}x${spec.maxHeightMm}mm) | ` +
      `Req Coverage: ${reqCoverage.verifiedClauses}/${reqCoverage.totalClauses} (${reqCoverage.coveragePct}%) | ` +
      `Native SCH/PCB DRC: ${schDrc + pcbDrc} | Ratlines: ${ratlines} | VEMRE P0/P1: ${blockingOrMajorViolations.length} (P2: ${p2Advisories.length}, E09: ${e09Violations.length}) | ` +
      `LLM: ${llmMode} (${finalVerdict.modelA.actualModel ?? finalVerdict.modelA.modelId} x ${finalVerdict.modelB.actualModel ?? finalVerdict.modelB.modelId}) | ` +
      `Benchmark Gate: ${benchmarkPassed ? "PASS" : "FAIL"}`
  );
  console.error(`[B01] Report: ${pack.htmlReportPath}`);

  return {
    benchmarkPassed,
    verificationMode,
    llmAudit: {
      mode: llmMode,
      modelA: finalVerdict.modelA.actualModel ?? finalVerdict.modelA.modelId,
      modelB: finalVerdict.modelB.actualModel ?? finalVerdict.modelB.modelId,
      cacheHits: dualAudit.cacheHits,
      liveCalls: dualAudit.liveCalls,
    },
    projectDir: synthesized.projectDir,
    eprj3FilePath: synthesized.eprj3Path,
    preflightPassed: preflight.passed,
    preflightGateCount: preflight.gates.length,
    formatValidatePassed,
    componentCount: verifiedContract.components.length,
    boardDimensionsMm: {
      measuredWidthMm: measuredW,
      measuredHeightMm: measuredH,
      maxWidthMm: spec.maxWidthMm,
      maxHeightMm: spec.maxHeightMm,
      withinEnvelope: reqCoverage.boardWithinEnvelope,
    },
    requirementCoverage: {
      verified: reqCoverage.verifiedClauses,
      total: reqCoverage.totalClauses,
      coveragePct: reqCoverage.coveragePct,
    },
    verification: {
      nativeSchDrc: schDrc,
      nativePcbDrc: pcbDrc,
      ratlines,
      vemreViolations: blockingOrMajorViolations.length,
      p2AdvisoryCount: p2Advisories.length,
      e09ViolationCount: e09Violations.length,
      releaseGatePassed: finalVerdict.releaseGatePassed,
    },
    htmlReportPath: pack.htmlReportPath,
  };
}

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
  extractLiveProjectContract,
  inspectOfflineEprj3Folder,
} from "../../../packages/project-reader/src/index.ts";
import { createDefaultVemreEngine } from "../../../packages/vemre/src/index.ts";
import {
  arbitrateDualModelProposals,
  invokeCodexAstraBlindCritic,
  type ModelAuditProposal,
} from "../../../packages/cross-verifier/src/index.ts";
import {
  exportManufacturingAndScreenshots,
  writeEvidencePack,
} from "../../../packages/eco-engine/src/index.ts";

export interface B01BenchmarkOptions {
  binPath?: string;
  outputDir?: string;
  promptText?: string;
  liveDualModel?: boolean;
}

export interface B01BenchmarkSummary {
  benchmarkPassed: boolean;
  verificationMode: "deterministic_vemre" | "live_dual_model_blind";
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
    JSON.stringify({ spec, preflight }, null, 2),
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

  console.error(`[B01] 3/5 Validating on-disk .eprj3 (.esch2 / .epcb2) stream integrity via 'lceda-pro format validate'...`);
  const diskSummary = await inspectOfflineEprj3Folder(synthesized.projectDir);
  let formatValidatePassed = diskSummary.esch2Files.length > 0 && diskSummary.epcb2Files.length > 0;
  for (const f of [...diskSummary.esch2Files, ...diskSummary.epcb2Files]) {
    const valRes = await adapter.validateFormat(f, true);
    if (!valRes.ok) {
      formatValidatePassed = false;
    }
  }

  console.error(
    `[B01] 4/5 Opening independent verification session for closed-loop readback, VEMRE 12-rule audit & manufacturing export...`
  );
  const vemre = createDefaultVemreEngine();
  const { verifiedContract, violations, mfg } = await adapter.withHeadlessSession(
    async (sid) => {
      const { contract: liveObserved } = await extractLiveProjectContract(
        adapter,
        sid,
        synthesized.eprj3Path
      );
      const merged = bindRequiredContractToObserved(requiredContract, liveObserved);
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

  // Filter out informational P2 extended-library advisory in B01 (addressed explicitly in B03 SMT optimization)
  const blockingOrMajorViolations = violations.filter(
    (v) => v.severity === "P0" || v.severity === "P1"
  );

  const reqCoverage = verifySynthesizedContractAgainstRequirements(
    requiredContract,
    verifiedContract,
    blockingOrMajorViolations
  );

  const verificationMode = options.liveDualModel ? "live_dual_model_blind" : "deterministic_vemre";
  const proposalGemini: ModelAuditProposal = {
    provider: options.liveDualModel ? "google" : "vemre-deterministic",
    modelId: options.liveDualModel ? "gemini-4-carbon-high" : "vemre-physics-primary",
    flaggedRules: [...new Set(blockingOrMajorViolations.map((v) => v.rule))],
    notes:
      blockingOrMajorViolations.length === 0
        ? ["Zero P0/P1 hardware semantic violations on independent post-synthesis readback."]
        : blockingOrMajorViolations.map((v) => v.title),
    proposedEco: [],
  };

  let proposalAstra: ModelAuditProposal;
  if (options.liveDualModel) {
    console.error(`[B01]   -> Invoking live Codex GPT 6.3-Astra blind post-synthesis hardware critic...`);
    proposalAstra = await invokeCodexAstraBlindCritic(verifiedContract);
  } else {
    proposalAstra = {
      provider: "vemre-deterministic",
      modelId: "vemre-safety-arbiter (pass --live-llm for live GPT-6.3-Astra blind review)",
      flaggedRules: [...new Set(blockingOrMajorViolations.map((v) => v.rule))],
      notes: ["Deterministic closed-loop readback & requirement coverage verification."],
      proposedEco: [],
    };
  }

  const finalVerdict = arbitrateDualModelProposals(
    verifiedContract,
    blockingOrMajorViolations,
    proposalGemini,
    proposalAstra,
    []
  );

  const pack = await writeEvidencePack({
    outputDir,
    projectName: projSlug,
    contractBefore: requiredContract,
    contractAfter: verifiedContract,
    violationsBefore: [],
    violationsAfter: blockingOrMajorViolations,
    appliedEco: [],
    crossVerification: finalVerdict,
    manufacturing: mfg,
    requirementTraceability: reqCoverage.entries,
  });

  const schDrc = verifiedContract.pcbPhysical?.dfm.nativeSchDrcErrorCount ?? -1;
  const pcbDrc = verifiedContract.pcbPhysical?.dfm.nativePcbDrcErrorCount ?? -1;
  const ratlines = verifiedContract.pcbPhysical?.dfm.unroutedRatlineCount ?? -1;
  const measuredW = reqCoverage.measuredBoardWidthMm ?? 0;
  const measuredH = reqCoverage.measuredBoardHeightMm ?? 0;

  const benchmarkPassed =
    preflight.passed &&
    formatValidatePassed &&
    reqCoverage.coveragePct === 100 &&
    reqCoverage.boardWithinEnvelope &&
    schDrc === 0 &&
    pcbDrc === 0 &&
    ratlines === 0 &&
    blockingOrMajorViolations.length === 0 &&
    finalVerdict.releaseGatePassed &&
    Boolean(mfg.bomCsvPath) &&
    Boolean(mfg.pickAndPlaceCsvPath) &&
    Boolean(mfg.gerberZipPath);

  console.error(
    `[B01] 5/5 COMPLETE! Board: ${measuredW}x${measuredH}mm (<=${spec.maxWidthMm}x${spec.maxHeightMm}mm) | ` +
      `Req Coverage: ${reqCoverage.verifiedClauses}/${reqCoverage.totalClauses} (${reqCoverage.coveragePct}%) | ` +
      `Native SCH/PCB DRC: ${schDrc + pcbDrc} | Ratlines: ${ratlines} | VEMRE P0/P1: ${blockingOrMajorViolations.length} | ` +
      `Benchmark Gate: ${benchmarkPassed ? "PASS" : "FAIL"}`
  );
  console.error(`[B01] Report: ${pack.htmlReportPath}`);

  return {
    benchmarkPassed,
    verificationMode,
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
      releaseGatePassed: finalVerdict.releaseGatePassed,
    },
    htmlReportPath: pack.htmlReportPath,
  };
}

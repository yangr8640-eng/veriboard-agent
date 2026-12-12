/**
 * scripts/verify-synthesis.ts
 * End-to-end headless synthesis convergence verifier across the 3 topology-family
 * development boards (D1: usb_sensor 50x40mm, D2: industrial 12V Buck 60x45mm,
 * D3: standalone CH340C 40x28mm).
 *
 * Pipeline per board (fully enclosed in per-board try/catch with partial `summary-<ID>.json` persistence):
 * 1. `planBoard(text, { mode: "replay" })`
 * 2. `synthesizeBoardFromContract(...)` (two-phase headless execution + topology-aware dual-engine + `v0/v1/v2` retry)
 * 3. `validateEprj3StreamStrict` (`lenient = false` strict stream format validation)
 * 4. Independent headless readback session (`extractLiveProjectContract` with `requireBothDocs: true`):
 *    - Verifies raw `verifyStrictNativePcb(raw.nativePcb)`,
 *    - Runs `auditRawSynthesisReadback` directly on raw SCH + Protel2 + raw PCB (never letting PCB nets self-prove
 *      missing SCH wiring, checking live pad-to-pad E06 distances, duplicate/extra designators, and IPC-2221 power widths),
 *    - Evaluates VEMRE 13 rules + requirement coverage + board outline tolerance (`<= 0.2mm`).
 * 5. Writes `evidence-pack/verify-synthesis/summary-<ID>.json` & `summary.json`, exiting non-zero if any board fails.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  isUnconfirmedLifecycleError,
  SynthesisConvergenceError,
  synthesizeBoardFromContract,
  type VariantAttemptRecord,
} from "../packages/circuit-synthesis/src/index.ts";
import { exportManufacturingAndScreenshots } from "../packages/eco-engine/src/index.ts";
import { verifySynthesizedContractAgainstRequirements } from "../packages/intent-compiler/src/index.ts";
import {
  LcedaCliAdapter,
  validateEprj3StreamStrict,
  verifyStrictNativePcb,
  type NativePcbCheck,
  type StreamFormatValidationResult,
} from "../packages/jlc-adapter/src/index.ts";
import { planBoard } from "../packages/planner/src/index.ts";
import {
  auditRawSynthesisReadback,
  bindRequiredContractToObserved,
  extractLiveProjectContract,
  inspectOfflineEprj3Folder,
} from "../packages/project-reader/src/index.ts";
import { createDefaultVemreEngine } from "../packages/vemre/src/index.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

interface DevBoardCase {
  id: string;
  familyLabel: string;
  text: string;
}

const DEV_CASES: readonly DevBoardCase[] = [
  {
    id: "D1",
    familyLabel: "usb_sensor",
    text: "做一块 50×40mm 的 USB-C 供电温湿度板，用 AHT20 和 STM32G030，CH340N 串口上传，加一个状态灯，不要调试口。",
  },
  {
    id: "D2",
    familyLabel: "industrial",
    text: "12V 直流排针供电，开关降压到 3.3V，STM32G030 读取 SHT40，带运行灯，不引出调试口，板子 60×45mm。",
  },
  {
    id: "D3",
    familyLabel: "standalone",
    text: "做一个 40×28mm 的 CH340C USB 转 TTL 小板，排针输出 TX、RX、GND 和 3.3V 参考，带电源灯和 USB 防静电。",
  },
];

interface BoardVerificationRecord {
  id: string;
  family: string;
  boardTargetMm: { widthMm: number; heightMm: number };
  boardMeasuredMm: { widthMm: number; heightMm: number };
  componentCount: number;
  variantUsed: string | null;
  engineUsed: string | null;
  attempts: VariantAttemptRecord[];
  formatValidatePassed: boolean;
  formatValidationFiles?: Array<{ file: string } & StreamFormatValidationResult>;
  pcbScreenshotPath?: string | null;
  schematicScreenshotPath?: string | null;
  readback: {
    nativeSchDrc: number;
    nativePcbDrc: number;
    nativePcbStrict: boolean;
    nativePcbPassed: boolean;
    ratlines: number;
    componentSetPassed: boolean;
    netBindingsPassed: boolean;
    e06Passed: boolean;
    measuredMaxE06Mm: number;
    powerWidthPassed: boolean;
    boardDimensionExact: boolean;
    vemreP0P1: number;
    vemreP2: number;
    e09Count: number;
    requirementCoveragePct: number;
    diagnostics: string[];
    violations: Array<{ id: string; rule: string; severity: string; title: string }>;
  } | null;
  errorMessage?: string;
  durationMs: number;
  passed: boolean;
}

async function main(): Promise<void> {
  const onlyArg = process.argv.find((a) => a.startsWith("--only="));
  const onlyIds = onlyArg
    ? new Set(
        onlyArg
          .slice("--only=".length)
          .split(",")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      )
    : null;

  const selectedCases = onlyIds
    ? DEV_CASES.filter((c) => onlyIds.has(c.id))
    : DEV_CASES;

  if (selectedCases.length === 0) {
    throw new Error(`No matching cases for ${onlyArg}`);
  }

  const adapter = new LcedaCliAdapter();
  const modeRes = await adapter.queryMode();
  if (
    !modeRes.ok ||
    (modeRes.value.mode !== "HALF_OFFLINE" && modeRes.value.mode !== "OFFLINE")
  ) {
    throw new Error(
      `verify-synthesis requires JLCEDA Pro in HALF_OFFLINE mode (current: ${modeRes.ok ? modeRes.value.mode : "ERROR"})`
    );
  }

  const outDir = resolve(REPO_ROOT, "evidence-pack", "verify-synthesis");
  await mkdir(outDir, { recursive: true });

  const vemre = createDefaultVemreEngine();
  const records: BoardVerificationRecord[] = [];

  for (const c of selectedCases) {
    const t0 = Date.now();
    console.error(`\n[verify-synthesis] === ${c.id} (${c.familyLabel}) ===`);
    let targetW = 0;
    let targetH = 0;
    let family: string = c.familyLabel;
    let plannedCompCount = 0;

    try {
      const planned = await planBoard(c.text, { mode: "replay", reasoningEffort: "medium" });
      if (planned.status !== "FEASIBLE") {
        throw new Error(`planBoard(replay) returned ${planned.status}`);
      }
      family = planned.plan.family;
      targetW = planned.plan.board.widthMm;
      targetH = planned.plan.board.heightMm;
      plannedCompCount = planned.contract.components.length;

      const slug = `vb-verify-${c.id.toLowerCase()}-${Date.now()}`;
      console.error(
        `[verify-synthesis] ${c.id}: Planned ${plannedCompCount} components on ${targetW}x${targetH}mm -> synthesizing...`
      );

      const synthesized = await synthesizeBoardFromContract(adapter, planned.contract, {
        projectSlug: slug,
        targetWidthMm: targetW,
        targetHeightMm: targetH,
        bindings: planned.bindings,
        designatorByComponentId: planned.designatorMap,
      });

      console.error(
        `[verify-synthesis] ${c.id}: In-session synthesis passed on variant=${synthesized.variantUsed} engine=${synthesized.selfCheck.engineUsed} ` +
          `(${(synthesized.selfCheck.routeDurationMs / 1000).toFixed(1)}s, schDrc=${synthesized.selfCheck.schDrc}, pcbDrc=${synthesized.selfCheck.pcbDrc}, strict=${synthesized.selfCheck.nativePcb.strict}, ratlines=${synthesized.selfCheck.ratlines}, maxPwrPadDist=${synthesized.selfCheck.maxSnappedPowerPadDistMm}mm)`
      );

      const diskSummary = await inspectOfflineEprj3Folder(synthesized.projectDir);
      let formatValidatePassed =
        diskSummary.esch2Files.length > 0 && diskSummary.epcb2Files.length > 0;
      const formatValidationFiles: Array<{ file: string } & StreamFormatValidationResult> = [];
      for (const f of [...diskSummary.esch2Files, ...diskSummary.epcb2Files]) {
        const fv = await validateEprj3StreamStrict(adapter, f);
        formatValidationFiles.push({
          file: f.split(/[\\/]/).pop() ?? f,
          ...fv,
        });
        if (!fv.passed) {
          formatValidatePassed = false;
        }
      }

      const boardOutDir = join(outDir, c.id);
      await mkdir(boardOutDir, { recursive: true });
      const { liveObs, raw, verifiedContract, violations, mfg } =
        await adapter.withHeadlessSession(
          async (sid) => {
            const extracted = await extractLiveProjectContract(
              adapter,
              sid,
              synthesized.eprj3Path,
              { requireBothDocs: true }
            );
            const merged = bindRequiredContractToObserved(
              planned.contract,
              extracted.contract
            );
            const found = vemre.evaluateAll(merged);
            const exported = await exportManufacturingAndScreenshots(
              adapter,
              sid,
              boardOutDir
            );
            return {
              liveObs: extracted.contract,
              raw: extracted.raw,
              verifiedContract: merged,
              violations: found,
              mfg: exported,
            };
          },
          { path: synthesized.eprj3Path }
        );

      const nativePcb: NativePcbCheck | null | undefined = raw.nativePcb;
      const nativePassed = verifyStrictNativePcb(nativePcb);
      const rawAudit = auditRawSynthesisReadback(planned.contract, raw, {
        requiredPowerWidthsMil: synthesized.plan.requiredPowerWidthsMil,
        decouplingSnaps: synthesized.plan.decouplingSnaps,
      });

      const p0p1 = violations.filter(
        (v) => v.severity === "P0" || v.severity === "P1"
      );
      const p2 = violations.filter((v) => v.severity === "P2");
      const e09 = violations.filter((v) => v.rule === "E09_USB_ESD");

      const reqCov = verifySynthesizedContractAgainstRequirements(
        planned.contract,
        verifiedContract,
        p0p1
      );

      const schDrc = raw.schDrcViolations.length;
      const pcbDrc = nativePcb?.totalCount ?? -1;
      const ratlines = nativePcb?.ratlines ?? -1;
      const measuredW = reqCov.measuredBoardWidthMm ?? 0;
      const measuredH = reqCov.measuredBoardHeightMm ?? 0;
      const boardDimensionExact =
        Math.abs(measuredW - targetW) <= 0.2 &&
        Math.abs(measuredH - targetH) <= 0.2;

      const passed =
        formatValidatePassed &&
        synthesized.selfCheck.converged &&
        nativePassed &&
        schDrc === 0 &&
        rawAudit.componentSetPassed &&
        rawAudit.netBindingsPassed &&
        rawAudit.e06Passed &&
        rawAudit.powerWidthPassed &&
        boardDimensionExact &&
        p0p1.length === 0 &&
        e09.length === 0 &&
        reqCov.boardWithinEnvelope &&
        reqCov.coveragePct === 100;

      const durationMs = Date.now() - t0;

      console.error(
        `[verify-synthesis] ${c.id}: ${passed ? "PASS" : "FAIL"} | variant=${synthesized.variantUsed} (${synthesized.selfCheck.engineUsed}) | ` +
          `board=${measuredW}x${measuredH}mm | reqCov=${reqCov.verifiedClauses}/${reqCov.totalClauses} (${reqCov.coveragePct}%) | ` +
          `schDrc=${schDrc} pcbDrc=${pcbDrc} strict=${nativePcb?.strict ?? false} ratlines=${ratlines} ` +
          `compSet=${rawAudit.componentSetPassed} netBind=${rawAudit.netBindingsPassed} e06=${rawAudit.e06Passed}(${rawAudit.measuredMaxE06Mm}mm) pwrWidth=${rawAudit.powerWidthPassed} ` +
          `P0/P1=${p0p1.length} P2=${p2.length} E09=${e09.length} | ${(durationMs / 1000).toFixed(1)}s`
      );
      for (const diag of rawAudit.diagnostics) {
        console.error(`  -> [RAW_AUDIT] ${diag}`);
      }
      for (const v of violations) {
        console.error(`  -> [${v.severity}] ${v.rule} (${v.id}): ${v.title}`);
      }

      const rec: BoardVerificationRecord = {
        id: c.id,
        family,
        boardTargetMm: { widthMm: targetW, heightMm: targetH },
        boardMeasuredMm: { widthMm: measuredW, heightMm: measuredH },
        componentCount: liveObs.components.length,
        variantUsed: synthesized.variantUsed,
        engineUsed: synthesized.selfCheck.engineUsed,
        attempts: synthesized.attempts,
        formatValidatePassed,
        formatValidationFiles,
        pcbScreenshotPath: mfg.pcbPngPath ?? null,
        schematicScreenshotPath: mfg.schematicPngPath ?? null,
        readback: {
          nativeSchDrc: schDrc,
          nativePcbDrc: pcbDrc,
          nativePcbStrict: nativePcb?.strict ?? false,
          nativePcbPassed: nativePassed,
          ratlines,
          componentSetPassed: rawAudit.componentSetPassed,
          netBindingsPassed: rawAudit.netBindingsPassed,
          e06Passed: rawAudit.e06Passed,
          measuredMaxE06Mm: rawAudit.measuredMaxE06Mm,
          powerWidthPassed: rawAudit.powerWidthPassed,
          boardDimensionExact,
          vemreP0P1: p0p1.length,
          vemreP2: p2.length,
          e09Count: e09.length,
          requirementCoveragePct: reqCov.coveragePct,
          diagnostics: rawAudit.diagnostics,
          violations: violations.map((v) => ({
            id: v.id,
            rule: v.rule,
            severity: v.severity,
            title: v.title,
          })),
        },
        durationMs,
        passed,
      };
      records.push(rec);
      await writeFile(
        join(outDir, `summary-${c.id}.json`),
        JSON.stringify(rec, null, 2),
        "utf8"
      );
    } catch (err) {
      const durationMs = Date.now() - t0;
      const attempts =
        err instanceof SynthesisConvergenceError ? err.attempts : [];
      const errorMessage = err instanceof Error ? err.message : String(err);
      console.error(
        `[verify-synthesis] ${c.id}: FAIL (exception after ${(durationMs / 1000).toFixed(1)}s): ${errorMessage}`
      );
      const failRec: BoardVerificationRecord = {
        id: c.id,
        family,
        boardTargetMm: { widthMm: targetW, heightMm: targetH },
        boardMeasuredMm: { widthMm: 0, heightMm: 0 },
        componentCount: plannedCompCount,
        variantUsed: null,
        engineUsed: null,
        attempts,
        formatValidatePassed: false,
        readback: null,
        errorMessage,
        durationMs,
        passed: false,
      };
      records.push(failRec);
      await writeFile(
        join(outDir, `summary-${c.id}.json`),
        JSON.stringify(failRec, null, 2),
        "utf8"
      );
      if (isUnconfirmedLifecycleError(errorMessage)) {
        console.error(
          `[verify-synthesis] Unconfirmed background routing job lifecycle detected on ${c.id}; halting remaining boards.`
        );
        break;
      }
    }
  }

  const allPassed =
    records.length === selectedCases.length && records.every((r) => r.passed);
  const summary = {
    generatedAt: new Date().toISOString(),
    totalBoards: records.length,
    passedBoards: records.filter((r) => r.passed).length,
    allPassed,
    records,
  };

  const summaryPath = join(outDir, "summary.json");
  await writeFile(summaryPath, JSON.stringify(summary, null, 2), "utf8");
  console.log(JSON.stringify(summary, null, 2));

  if (!allPassed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("[verify-synthesis] FATAL:", err);
  process.exitCode = 1;
});

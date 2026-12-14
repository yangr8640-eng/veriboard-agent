#!/usr/bin/env node

import assert from "node:assert/strict";

import { join } from "node:path";

import {
  ROOT,
  isEntry,
} from "../p0-1/common.ts";

import {
  createWorkspace,
  ScopedLcedaAdapter,
  scanTree,
  resolveProject,
  writePrivate,
} from "../../apps/project-workspace/src/index.ts";

import {
  evaluateExistingProject,
  issueRepairPlan,
  classifyEvaluation,
  supplyBoardFromInspection,
  planControlledMigration,
  nativeZero,
  type LoadEnvelope,
} from "../../apps/engineering-service/src/index.ts";

interface Input {
  project: string;
  role: "repair" | "migrate";

  bin?: string;
}

export async function inspectProductBoard(
  input: Input
) {
  const source = resolveProject(input.project);

  const before = scanTree(source.directory);

  const workspace = createWorkspace(
    source.manifestPath,

    join(
      ROOT,
      ".cache",
      "p0-2",
      "product-validation"
    )
  );

  const adapter = new ScopedLcedaAdapter(
    input.bin
  );

  const envelope: LoadEnvelope = {
    schemaVersion: "electrical-envelope-v1",

    provenance: "reviewed_contract",

    evidenceId:
      "public-controlled-supply-test-envelope",

    sourceTreeSha256:
      workspace.originalTreeSha256,

    vinMinMv: 4900,
    vinMaxMv: 5000,

    continuousMa: 75,
    peakMa: 180,
    ambientC: 25,

    outputRangeMv: [3135, 3465],
    loadAbsoluteMaximumMv: 3600,

    enableRequirement: {
      mode: "always_on",
    },
  };

  const { evaluation, catalog } =
    await evaluateExistingProject(
      workspace,
      adapter,

      input.role === "migrate"
        ? envelope
        : undefined
    );

  const {
    raw,
    analysis,
    inspection,
  } = evaluation;

  const plan = issueRepairPlan(evaluation);

  let migration = null;
  let migrationFailure: string | null = null;

  if (input.role === "migrate") {
    try {
      const board = supplyBoardFromInspection(
        inspection
      );

      migration = planControlledMigration(
        board,
        workspace.originalTreeSha256,
        inspection.semanticSnapshot,
        catalog,
        {
          batchSizeBoards: 5,

          outOfStock: ["C2891839"],

          envelope,
        }
      );
    } catch (error) {
      migrationFailure =
        error instanceof Error
          ? error.message
          : String(error);
    }
  }

  const support = classifyEvaluation(
    evaluation,
    input.role,
    catalog,
    {
      executionStrategyAvailable: false,

      ...(input.role === "migrate"
        ? { envelope }
        : {}),

      ...(migration
        ? { migration }
        : {}),
    }
  );

  const bindingSummary = inspection.bindings.map(
    (b) => ({
      ref: b.ref,
      lcsc: b.lcsc,

      identityPassed: b.identityPassed,
      pinMapPassed: b.pinMapPassed,
      footprintPassed: b.footprintPassed,
      connectivityPassed: b.connectivityPassed,

      maxPadAxisErrorMil:
        b.maxPadAxisErrorMil,

      maxSchAxisError:
        b.maxSchAxisError,

      issues: b.issues,
    })
  );

  const padErrors = bindingSummary
    .map((b) => b.maxPadAxisErrorMil)
    .filter(
      (v): v is number =>
        v !== null && Number.isFinite(v)
    );

  const worstPadAxisErrorMil =
    padErrors.length > 0
      ? Math.max(...padErrors)
      : null;

  const checkpoint = workspace.checkSource(
    "PRODUCT_VALIDATION_COMPLETE"
  );

  const after = scanTree(source.directory);

  const sourceUnchanged =
    checkpoint.identical &&
    before.treeSha256 === after.treeSha256;

  const acceptance = {
    primaryFormat: evaluation.format.passed,

    documentReadback:
      raw.allDocumentsMatched &&
      raw.documentErrors.length === 0,

    strictNative: nativeZero(raw.native),

    componentCount21:
      inspection.bindings.length === 21,

    allComponentIdentities:
      inspection.bindings.length === 21 &&
      inspection.bindings.every(
        (b) => b.identityPassed
      ),

    allPinMaps:
      inspection.bindings.length === 21 &&
      inspection.bindings.every(
        (b) => b.pinMapPassed
      ),

    allFootprintGeometry:
      inspection.bindings.length === 21 &&
      inspection.bindings.every(
        (b) => b.footprintPassed
      ),

    allConnectivity:
      inspection.connectivityVerified,

    strictTwoLayer:
      inspection.stackup.valid &&
      inspection.stackup.copperLayers === 2,

    noUnsupportedCopper:
      inspection.unsupportedCopperCount === 0,

    noLockedTrace:
      inspection.lockedTraceIds.length === 0,

    noUnexpectedRepair:
      plan.operations.length === 0,

    observedContract:
      analysis.contract !== null,

    noBlockingVemre:
      analysis.contract !== null &&
      !analysis.findings.some(
        (v) =>
          v.severity === "P0" ||
          v.severity === "P1"
      ),

    migrationComputed:
      input.role !== "migrate" ||
      (
        migration?.status === "MIGRATE" &&
        migration.wholeOrder.ldoAudits.length === 13 &&
        migration.wholeOrder.passiveAudits.length === 32
      ),

    readOnlyService:
      support.autoMutationAllowed === false,

    sessionClosed:
      adapter.receipts.length === 1 &&
      adapter.allSessionsConfirmedClosed,

    originalUnchanged: sourceUnchanged,
  };

  const passed =
    Object.values(acceptance).every(
      (v) => v === true
    );

  const report = {
    schemaVersion: "p02-product-validation-v1",

    role: input.role,

    passed,
    acceptance,

    originalTreeSha256:
      workspace.originalTreeSha256,

    originalChangedBytes:
      sourceUnchanged ? 0 : null,

    semanticSha256:
      inspection.semanticSha256,

    catalogDigest:
      catalog.digest,

    catalogQuarantined:
      catalog.quarantined,

    format: evaluation.format,

    native: raw.native,

    documentErrors: raw.documentErrors,

    support,

    bindingSummary,

    worstPadAxisErrorMil,

    stackup: inspection.stackup,

    findings: analysis.findings,

    executedRules: analysis.executedRules,

    decoupling: analysis.decoupling,

    unsupportedFeatures:
      analysis.unsupportedFeatures,

    limitations: analysis.limitations,

    repairPlan: plan,

    migration: migration
      ? {
          decision: migration.status,

          winner:
            migration.wholeOrder.winnerLdo,

          operationCount:
            migration.plan.operations.length,

          planSha256:
            migration.plan.planSha256,

          cost:
            migration.wholeOrder.cost,

          replacements:
            migration.wholeOrder.replacements,

          refusalReason:
            migration.rejectionReason,

          quoteOrigin:
            migration.quoteOrigin,
        }
      : null,

    migrationFailure,

    lifecycle: adapter.lifecycle,
    checkpoints: workspace.checkpoints,
  };

  const output = join(
    workspace.root,
    "product-validation.json"
  );

  writePrivate(
    output,
    JSON.stringify(report, null, 2) + "\n"
  );

  assert.deepEqual(
    scanTree(source.directory),
    before,
    "PRODUCT_VALIDATION_SOURCE_DRIFT"
  );

  return {
    ...report,
    output,
  };
}

if (isEntry(import.meta.url)) {
  const args = process.argv.slice(2);

  try {
    let project: string | undefined;
    let bin: string | undefined;
    let role: "repair" | "migrate" | undefined;

    for (let i = 0; i < args.length; i++) {
      const key = args[i];

      if (key === "--project") {
        assert(!project && args[i + 1]);

        project = args[++i];
      } else if (key === "--bin") {
        assert(!bin && args[i + 1]);

        bin = args[++i];
      } else if (key === "--role") {
        const value = args[++i];

        assert(
          !role &&
          (
            value === "repair" ||
            value === "migrate"
          )
        );

        role = value;
      } else {
        throw new Error(
          "UNKNOWN_PRODUCT_PROBE_ARGUMENT:" +
          key
        );
      }
    }

    assert(project, "PROJECT_REQUIRED");
    assert(role, "ROLE_REQUIRED");

    const result = await inspectProductBoard({
      project,
      role,
      bin,
    });

    console.log(
      JSON.stringify(result, null, 2)
    );

    process.exitCode = result.passed ? 0 : 1;
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.stack ?? error.message
        : String(error)
    );

    process.exitCode = 1;
  }
}

#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  spawnSync,
} from "node:child_process";

import {
  mkdirSync,
  mkdtempSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  ROOT,
  isEntry,
} from "../p0-1/common.ts";

import {
  createWorkspace,
  ScopedLcedaAdapter,

  scanTree,
  copyTree,

  checkedDirectory,
  resolveProject,

  writePrivate,

  inspectProjectFormat,
} from "../../apps/project-workspace/src/index.ts";

import {
  readProductProject,
  nativeZero,

  type LoadEnvelope,
} from "../../apps/engineering-service/src/index.ts";

import {
  COMPLETION_ECO_HELPERS_JS,
} from "../../packages/circuit-synthesis/src/completion-eco.ts";

import {
  probeCopyIsolation,
} from "./probe-copy-isolation.ts";

const FAULT_JS = `
function waitMs(ms) {
  return new Promise(r =>
    eda.sys_Timer.setTimeoutTimer(
      'vb-p02-injection-' + Math.random(),
      ms,
      r
    )
  );
}

${COMPLETION_ECO_HELPERS_JS}

const a = __CLI__.args;

await eda.dmt_Project.waitForReady();

const p =
  await eda.dmt_Project.getCurrentProjectInfo();

const pcbs =
  await eda.dmt_Pcb.getAllPcbsInfo();

if (
  p?.uuid !== a.projectUuid ||
  pcbs?.length !== 1 ||
  pcbs[0].uuid !== a.pcbUuid
) {
  throw new Error('INJECTION_PROJECT_MISMATCH');
}

const tab =
  await eda.dmt_EditorControl.openDocument(
    a.pcbUuid
  );

await eda.dmt_EditorControl
  .waitForDocumentReady(tab, 30000);

await waitMs(1200);

const before = await readStableNative();

if (!before.passed) {
  throw new Error('INJECTION_BASELINE_NOT_CLEAN');
}

const injected = [];

for (const net of ['VBUS', '3V3']) {
  const lines = await getRailLines(net);

  const old = lines.find(
    l => l.length >= 80 &&
      l.width >= 10
  );

  if (!old) {
    throw new Error(
      'INJECTION_TARGET_NOT_FOUND:' + net
    );
  }

  const item =
    await eda.pcb_PrimitiveLine.get(old.id);

  if (
    item?.getState_PrimitiveLock?.() !== false
  ) {
    throw new Error(
      'INJECTION_TARGET_LOCKED:' + net
    );
  }

  const changed = await writeAndReadWidth(
    old,
    5.5
  );

  injected.push({
    id: old.id,
    net,
    beforeMil: old.width,
    afterMil: changed.width,
  });
}

const clean = await readStableNative();

if (!clean.passed) {
  throw new Error('INJECTION_NATIVE_FAILED');
}

if (await eda.pcb_Document.save() !== true) {
  throw new Error('INJECTION_SAVE_FAILED');
}

await ensureProjectPersistReady(p.uuid);

await waitMs(1200);

return injected;
`;

interface CliResponse {
  command: string;
  status: string;
  exitCode: number;

  applied?: boolean;
  projectFile?: string;

  originalChangedBytes?: number | null;
  originalTreeSha256?: string;

  plan?: {
    planSha256: string;

    operations: Array<{
      opId: string;
      targetRef: string;

      payload: {
        segmentIds?: string[];
      };
    }>;
  };

  verification?: {
    executedOpIds: string[];

    poses: {
      totalCount: number;
      unchangedIdentityCount: number;
      maxUntouchedDeltaMil: number;
      maxUntouchedRotationDeltaDeg: number;
    };

    native: {
      passed: boolean;
    };

    wholeBoardPolicySatisfied?: boolean;

    remainingWidthRecommendations?: Array<{
      net: string;
    }>;

    cost?: {
      totalMicro: number;
      smtPadsPerBoard: number;
    };

    changedRefs?: string[];
  };

  migration?: {
    wholeOrder: {
      winnerLdo: string | null;

      cost: {
        totalMicro: number;
      };
    };
  };

  support?: {
    level: string;
    autoMutationAllowed: boolean;
  };

  native?: {
    passed: boolean;
  };

  lifecycle?: Array<{
    sessionId: string | null;
    closeConfirmed: boolean;
    callbackSucceeded: boolean | null;
  }>;

  modelCalls?: number;
  createdProjects?: number;

  [key: string]: unknown;
}

interface InjectionItem {
  id: string;
  net: string;
  beforeMil: number;
  afterMil: number;
}

function cli(
  args: string[],
  bin: string | undefined,
  root: string,
  label: string
): CliResponse {
  const command = [
    "apps/cli/src/index.ts",
    ...args,
    "--json",

    ...(bin ? ["--bin", bin] : []),
  ];

  const child = spawnSync(
    process.execPath,
    command,

    {
      cwd: ROOT,
      shell: false,
      windowsHide: true,

      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,

      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  if (child.error) throw child.error;

  writePrivate(
    join(root, label + ".stdout.json"),
    child.stdout ?? ""
  );

  writePrivate(
    join(root, label + ".stderr.txt"),
    child.stderr ?? ""
  );

  assert(
    child.status !== null,
    "CLI_TERMINATED:" + label
  );

  let parsed: CliResponse;

  try {
    parsed = JSON.parse(
      child.stdout
    ) as CliResponse;
  } catch {
    throw new Error(
      "CLI_NON_JSON_RESPONSE:" +
      label +
      ":" +
      child.stderr.slice(0, 1000)
    );
  }

  assert.equal(
    parsed.exitCode,
    child.status,

    "CLI_STATUS_CODE_MISMATCH:" + label
  );

  return parsed;
}

async function injectFault(
  project: string,
  root: string,
  bin?: string
) {
  const adapter = new ScopedLcedaAdapter(bin);

  const workspace = createWorkspace(
    project,
    join(root, "injection")
  );

  return workspace.transact({
    adapter,

    async write(scope) {
      const format = await inspectProjectFormat(
        adapter,
        scope.manifestPath
      );

      assert(format.passed);

      const raw = await readProductProject(
        adapter,
        scope,
        format
      );

      assert(nativeZero(raw.native));

      const result =
        await adapter.invokeCode<InjectionItem[]>(
          scope.sid,
          FAULT_JS,

          {
            args: {
              projectUuid: raw.projectUuid,
              pcbUuid: raw.pcbs[0]!.uuid,
            },

            timeoutMs: 180_000,
            maxColdStartRetries: 0,
          }
        );

      if (!result.ok) {
        throw new Error(result.error.message);
      }

      assert.equal(result.value.length, 2);

      return result.value;
    },

    async verify(scope, injected) {
      const format = await inspectProjectFormat(
        adapter,
        scope.manifestPath
      );

      assert(format.passed);

      const raw = await readProductProject(
        adapter,
        scope,
        format
      );

      assert(nativeZero(raw.native));

      for (const item of injected) {
        const actual = raw.pcbs[0]!.traces.find(
          (t) => t.id === item.id
        );

        assert(
          actual &&
            actual.net === item.net &&
            Math.abs(actual.width - 5.5) <= 0.0001,

          "INJECTION_NOT_PERSISTED:" +
            item.net
        );
      }

      return {
        passed: true as const,

        purpose: "CONTROLLED_FAULT_INJECTION",

        native: raw.native,
        injected,

        hardwareRelease: "HOLD",
      };
    },
  });
}

function requireOriginalSafe(
  result: CliResponse
): void {
  assert.equal(
    result.originalChangedBytes,
    0,

    "ORIGINAL_NOT_PROVEN:" + result.command
  );

  assert(
    result.lifecycle &&
      result.lifecycle.length > 0 &&
      result.lifecycle.every(
        (r) => r.closeConfirmed === true
      ),

    "SESSION_LIFECYCLE_UNCONFIRMED:" +
      result.command
  );

  assert.equal(
    new Set(
      result.lifecycle.map(
        (r) => r.sessionId
      )
    ).size,
    result.lifecycle.length,
    "REUSED_SESSION"
  );
}

function requireApplied(
  result: CliResponse
): string {
  assert.equal(
    result.status,
    "PASS",
    JSON.stringify({
      error: result.error,
      causes: result.causes,
      status: result.status,
      support: result.support,
    })
  );

  requireOriginalSafe(result);

  assert.equal(result.applied, true);

  assert(
    result.verification &&
      result.verification.native.passed &&
      result.verification.poses
        .maxUntouchedDeltaMil === 0 &&
      result.verification.poses
        .maxUntouchedRotationDeltaDeg === 0,

    "POST_PHYSICAL_GATE_FAILED"
  );

  assert(
    result.projectFile,
    "RESULT_PROJECT_MISSING"
  );

  assert(
    result.lifecycle &&
    result.lifecycle.length >= 3,
    "INDEPENDENT_SESSION_COUNT_INSUFFICIENT"
  );

  return result.projectFile;
}

export async function runE2E(options: {
  bin?: string;

  fivePin?: boolean;
  unsupportedProject?: string;
}) {
  const base = checkedDirectory(
    join(
      ROOT,
      ".cache",
      "p0-2",
      "e2e"
    ),
    true
  );

  const root = checkedDirectory(
    mkdtempSync(join(base, "run-"))
  );

  const inputs = join(root, "inputs");

  mkdirSync(inputs, { mode: 0o700 });

  const motherRoot = join(
    ROOT,
    "fixtures",
    "mothers-3c",
    "v1"
  );

  const b02 = resolveProject(
    join(
      motherRoot,
      "vb-3c-mother-b02-1797101412533-v0"
    )
  );

  const b03 = resolveProject(
    join(
      motherRoot,
      "vb-3c-mother-b03-1797101692686-v0"
    )
  );

  const b02Before = scanTree(b02.directory);
  const b03Before = scanTree(b03.directory);

  const repairSource = join(inputs, "repair");
  const migrationSource = join(inputs, "migration");

  copyTree(b02.directory, repairSource);
  copyTree(b03.directory, migrationSource);

  const migrationBefore = scanTree(
    migrationSource
  );

  const repairBefore = scanTree(
    repairSource
  );

  const passed: string[] = [];

  function record(id: string): void {
    passed.push(id);
    console.error("[P0-2 PASS]", id);
  }

  function run(
    label: string,
    args: string[]
  ): CliResponse {
    return cli(args, options.bin, root, label);
  }

  try {
    const doctor = run("01-doctor", [
      "doctor",
    ]);

    assert.equal(doctor.status, "READY");

    assert.equal(
      typeof doctor.userGuiSessions,
      "number"
    );

    record("T01_DOCTOR");

    const off = run("02-create-off", [
      "create",

      "--spec",
      "48×36mm USB-C STM32G030 温湿度采集板",

      "--llm=off",
    ]);

    assert.equal(off.status, "LLM_REQUIRED");
    assert.equal(off.createdProjects, 0);
    assert.equal(off.modelCalls, 0);

    record("T02_CREATE_OFF");

    const rejecting = run(
      "03-create-rejection",
      [
        "create",

        "--spec",
        "8×8mm，1×4 2.54mm 排针，禁止旋转，距板边1mm。",

        "--llm=replay",
      ]
    );

    assert.equal(
      rejecting.status,
      "REJECTED_INFEASIBLE"
    );

    assert.equal(rejecting.createdProjects, 0);
    assert.equal(rejecting.modelCalls, 0);

    record("T03_NUMERIC_REJECTION");

    const clean = run(
      "04-verify-clean",
      [
        "verify",

        "--project",
        repairSource,

        "--out",
        join(root, "clean-verification"),
      ]
    );

    assert.equal(clean.status, "PASS");
    assert.equal(clean.native?.passed, true);

    requireOriginalSafe(clean);

    record("T04_CLEAN_VERIFY");

    const injection = await injectFault(
      repairSource,
      root,
      options.bin
    );

    const faulty = injection.projectFile;

    const faultyDir =
      resolveProject(faulty).directory;

    const faultBefore = scanTree(faultyDir);

    record("T05_FAULT_INJECTION");

    const audit = run(
      "06-audit",
      [
        "audit",

        "--project", faulty,

        "--out", join(root, "audit"),

        "--llm=off",
      ]
    );

    assert.equal(audit.status, "BLOCKED");
    assert.equal(audit.native?.passed, true);

    assert.equal(
      audit.plan?.operations.length,
      2
    );

    requireOriginalSafe(audit);

    record("T06_AUDIT_DETECTION");

    const preview = run(
      "07-preview",
      [
        "repair",

        "--project", faulty,

        "--out", join(root, "preview"),

        "--dry-run",
      ]
    );

    assert.equal(preview.status, "DRY_RUN");

    assert.equal(
      preview.support?.level,
      "L4"
    );

    assert.equal(
      preview.support?.autoMutationAllowed,
      true
    );

    assert.equal(preview.applied, false);

    assert.equal(
      preview.plan?.planSha256,
      audit.plan?.planSha256
    );

    requireOriginalSafe(preview);

    record("T07_REPAIR_DRY_RUN");

    const widthOp =
      preview.plan!.operations.find(
        (o) => o.targetRef === "VBUS"
      );

    assert(widthOp);

    const stale = run(
      "08-stale",
      [
        "repair",

        "--project", faulty,

        "--out", join(root, "stale"),

        "--apply",

        "--select", widthOp.opId,

        "--plan-sha256",
        "0".repeat(64),
      ]
    );

    assert.equal(stale.status, "STALE_PLAN");
    assert.equal(stale.applied, false);

    requireOriginalSafe(stale);

    assert.equal(stale.lifecycle?.length, 1);

    record("T08_STALE_PLAN_REJECTED");

    const repaired = run(
      "09-repair-selected",
      [
        "repair",

        "--project", faulty,

        "--out", join(root, "first-repair"),

        "--apply",

        "--plan-sha256",
        preview.plan!.planSha256,

        "--select",
        widthOp.opId,
      ]
    );

    const firstResult = requireApplied(repaired);

    assert.equal(
      repaired.operationStatus,
      "PASS"
    );

    assert.equal(
      repaired.boardStatus,
      "BLOCKED"
    );

    assert.equal(
      repaired.wholeBoardPolicySatisfied,
      false
    );

    assert.equal(
      repaired.remainingOperationCount,
      1
    );

    const remainingRails =
      repaired.railWidthFindings as Array<{
        net: string;
      }>;

    assert.deepEqual(
      remainingRails.map((r) => r.net),
      ["3V3"]
    );

    assert.equal(
      repaired.semanticSha256,

      (
        repaired.verification as unknown as {
          postSemanticSha256: string;
        }
      ).postSemanticSha256
    );

    assert.deepEqual(
      repaired.verification?.executedOpIds,
      [widthOp.opId]
    );

    assert.equal(
      repaired.verification?.poses
        .unchangedIdentityCount,

      21
    );

    assert.equal(
      repaired.verification
        ?.wholeBoardPolicySatisfied,

      false
    );

    assert.deepEqual(
      repaired.verification
        ?.remainingWidthRecommendations
        ?.map((f) => f.net),

      ["3V3"]
    );

    record("T09_SELECTED_WIDTH_APPLY");

    const remaining = run(
      "10-remaining",
      [
        "repair",

        "--project", firstResult,

        "--out", join(root, "remaining"),
      ]
    );

    assert.equal(
      remaining.plan?.operations.length,
      1
    );

    assert.equal(
      remaining.plan!.operations[0]!.targetRef,
      "3V3"
    );

    record("T10_UNSELECTED_OPERATION_PRESERVED");

    const finalRepair = run(
      "11-final-repair",
      [
        "repair",

        "--project", firstResult,

        "--out", join(root, "final-repair"),

        "--apply",

        "--plan-sha256",
        remaining.plan!.planSha256,
      ]
    );

    const finalRepairFile =
      requireApplied(finalRepair);

    assert.equal(
      finalRepair.operationStatus,
      "PASS"
    );

    assert.equal(
      finalRepair.boardStatus,
      "PASS"
    );

    assert.equal(
      finalRepair.wholeBoardPolicySatisfied,
      true
    );

    assert.equal(
      finalRepair.remainingOperationCount,
      0
    );

    assert.deepEqual(
      finalRepair.railWidthFindings,
      []
    );

    assert.equal(
      finalRepair.verification
        ?.wholeBoardPolicySatisfied,
      true
    );

    record("T11_FULL_WIDTH_REPAIR");

    const finalVerification = run(
      "12-final-verify",
      [
        "verify",

        "--project", finalRepairFile,

        "--out", join(root, "final-verify"),
      ]
    );

    assert.equal(
      finalVerification.status,
      "PASS"
    );

    requireOriginalSafe(finalVerification);

    assert.deepEqual(
      scanTree(faultyDir),
      faultBefore
    );

    record("T12_REPAIR_INDEPENDENT_VERIFY");

    const envelope: LoadEnvelope = {
      schemaVersion: "electrical-envelope-v1",

      provenance: "reviewed_contract",

      evidenceId:
        "controlled-public-e2e-envelope",

      sourceTreeSha256:
        migrationBefore.treeSha256,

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

    const envelopePath = join(
      root,
      "envelope.json"
    );

    writePrivate(
      envelopePath,

      JSON.stringify(envelope, null, 2) + "\n"
    );

    const noEnvelope = run(
      "13-no-envelope",
      [
        "migrate",

        "--project", migrationSource,

        "--out", join(root, "missing-envelope"),

        "--batch", "5",

        "--out-of-stock", "C2891839",
      ]
    );

    assert.equal(
      noEnvelope.status,
      "NEEDS_CLARIFICATION"
    );

    assert.equal(noEnvelope.applied, false);

    requireOriginalSafe(noEnvelope);

    record("T13_MIGRATION_ENVELOPE_REQUIRED");

    const migrationArgs = [
      "migrate",

      "--project", migrationSource,

      "--batch", "5",

      "--out-of-stock", "C2891839",

      "--envelope", envelopePath,
    ];

    const migration = run(
      "14-migrate-preview",
      [
        ...migrationArgs,

        "--out", join(root, "migration-preview"),

        "--dry-run",
      ]
    );

    assert.equal(migration.status, "DRY_RUN");

    assert.equal(migration.support?.level, "L4");

    assert.equal(
      migration.migration?.wholeOrder.winnerLdo,
      "C5446"
    );

    assert.equal(
      migration.migration?.wholeOrder.cost.totalMicro,
      271384200
    );

    assert.equal(
      migration.plan?.operations.length,
      6
    );

    requireOriginalSafe(migration);

    record("T14_MIGRATION_DRY_RUN");

    const regulator =
      migration.plan!.operations.find(
        (o) => o.targetRef === "U1"
      );

    assert(regulator);

    const restricted = run(
      "15-restricted-migration",
      [
        ...migrationArgs,

        "--out", join(root, "restricted-migration"),

        "--select", regulator.opId,

        "--dry-run",
      ]
    );

    assert.equal(restricted.status, "DRY_RUN");

    assert.equal(
      restricted.plan?.operations.length,
      1
    );

    assert.notEqual(
      restricted.plan?.planSha256,
      migration.plan?.planSha256
    );

    requireOriginalSafe(restricted);

    record("T15_WHOLE_ORDER_RECOMPUTATION");

    const badMigrationHash = run(
      "16-restricted-stale",
      [
        ...migrationArgs,

        "--out", join(root, "restricted-stale"),

        "--select", regulator.opId,

        "--apply",

        "--plan-sha256",
        migration.plan!.planSha256,
      ]
    );

    assert.equal(
      badMigrationHash.status,
      "STALE_PLAN"
    );

    assert.equal(badMigrationHash.applied, false);

    requireOriginalSafe(badMigrationHash);

    record("T16_MIGRATION_RECONFIRMATION");

    const appliedMigration = run(
      "17-migration-apply",
      [
        ...migrationArgs,

        "--out", join(root, "migration-apply"),

        "--apply",

        "--plan-sha256",
        migration.plan!.planSha256,
      ]
    );

    const migratedFile =
      requireApplied(appliedMigration);

    assert.equal(
      appliedMigration.boardStatus,
      "PASS"
    );

    assert.equal(
      appliedMigration.wholeBoardPolicySatisfied,
      true
    );

    assert.equal(
      appliedMigration.hardwareRelease,
      "HOLD"
    );

    assert.equal(
      appliedMigration.verification
        ?.changedRefs?.length,
      12
    );

    assert.equal(
      appliedMigration.verification
        ?.poses.unchangedIdentityCount,
      9
    );

    assert.equal(
      appliedMigration.verification
        ?.poses.totalCount,
      21
    );

    assert.equal(
      appliedMigration.verification
        ?.cost?.totalMicro,
      271384200
    );

    assert.equal(
      appliedMigration.verification
        ?.cost?.smtPadsPerBoard,
      86
    );

    record("T17_THREE_PIN_FULL_MIGRATION");

    const migratedVerify = run(
      "18-migration-verify",
      [
        "verify",

        "--project", migratedFile,

        "--out", join(root, "migrated-verify"),
      ]
    );

    assert.equal(
      migratedVerify.status,
      "PASS"
    );

    requireOriginalSafe(migratedVerify);

    record("T18_MIGRATION_INDEPENDENT_VERIFY");

    if (options.fivePin) {
      const fiveArgs = [
        "migrate",

        "--project", migrationSource,

        "--batch", "5",

        "--out-of-stock",
        "C2891839,C5446,C39051",

        "--envelope", envelopePath,
      ];

      const fivePreview = run(
        "19-five-pin-preview",
        [
          ...fiveArgs,

          "--out", join(root, "five-preview"),

          "--dry-run",
        ]
      );

      assert.equal(
        fivePreview.status,
        "DRY_RUN"
      );

      assert.equal(
        fivePreview.migration?.wholeOrder
          .winnerLdo,

        "C404027"
      );

      const fiveApply = run(
        "20-five-pin-apply",
        [
          ...fiveArgs,

          "--out", join(root, "five-apply"),

          "--apply",

          "--plan-sha256",
          fivePreview.plan!.planSha256,
        ]
      );

      requireApplied(fiveApply);

      assert.equal(
        fiveApply.boardStatus,
        "PASS"
      );

      assert.equal(
        fiveApply.wholeBoardPolicySatisfied,
        true
      );

      assert.equal(
        fiveApply.verification?.cost?.totalMicro,
        291219200
      );

      assert.equal(
        fiveApply.verification?.poses.totalCount,
        21
      );

      assert.equal(
        fiveApply.verification?.poses
          .maxUntouchedDeltaMil,
        0
      );

      assert.equal(
        fiveApply.verification?.poses
          .maxUntouchedRotationDeltaDeg,
        0
      );

      assert.equal(
        fiveApply.verification
          ?.cost?.smtPadsPerBoard,
        88
      );

      record("T19_FIVE_PIN_NC_ISOLATION");
    }

    let unsupported = options.unsupportedProject;

    if (!unsupported) {
      const probe = await probeCopyIsolation(
        options.bin,
        join(root, "unsupported-probe")
      );

      unsupported = join(
        probe.resultDirectory,
        "project"
      );
    }

    const unsupportedLocation =
      resolveProject(unsupported);

    const unsupportedBefore = scanTree(
      unsupportedLocation.directory
    );

    const rejected = run(
      "21-unsupported",
      [
        "repair",

        "--project", unsupported,

        "--out", join(root, "unsupported-write"),

        "--apply",

        "--plan-sha256", "0".repeat(64),
      ]
    );

    assert(
      [
        "UNSUPPORTED_DOMAIN",
        "UNMEASURED",
        "BLOCKED",
      ].includes(rejected.status),

      "UNSUPPORTED_PROJECT_WRONG_STATUS:" +
        rejected.status
    );

    assert.equal(rejected.applied, false);

    assert(
      rejected.support?.autoMutationAllowed === false
    );

    requireOriginalSafe(rejected);

    assert.equal(
      rejected.lifecycle?.length,
      1
    );

    assert.deepEqual(
      scanTree(unsupportedLocation.directory),
      unsupportedBefore
    );

    record("T20_UNSUPPORTED_WRITE_REJECTED");
  } finally {
    assert.deepEqual(
      scanTree(b02.directory),
      b02Before,

      "FROZEN_B02_SOURCE_DRIFT"
    );

    assert.deepEqual(
      scanTree(b03.directory),
      b03Before,

      "FROZEN_B03_SOURCE_DRIFT"
    );

    assert.deepEqual(
      scanTree(repairSource),
      repairBefore,

      "PRODUCT_REPAIR_INPUT_DRIFT"
    );

    assert.deepEqual(
      scanTree(migrationSource),
      migrationBefore,

      "PRODUCT_MIGRATION_INPUT_DRIFT"
    );

    record("T21_ALL_SOURCE_TREES_UNCHANGED");

    writePrivate(
      join(root, "acceptance-progress.json"),

      JSON.stringify({
        root,
        passed,

        fivePinRequested:
          options.fivePin === true,

        sourceB02:
          b02Before.treeSha256,

        sourceB03:
          b03Before.treeSha256,
      }, null, 2) + "\n"
    );
  }

  return {
    status: "PASS",
    root,

    accepted: passed.length,

    fivePinRequested:
      options.fivePin === true,

    passed,

    originalChangedBytes: 0,
  };
}

if (isEntry(import.meta.url)) {
  const args = process.argv.slice(2);

  try {
    let bin: string | undefined;
    let unsupportedProject: string | undefined;
    let fivePin = false;

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];

      if (arg === "--bin") {
        assert(!bin && args[i + 1]);
        bin = args[++i];
      } else if (arg === "--unsupported-project") {
        assert(
          !unsupportedProject && args[i + 1]
        );

        unsupportedProject = args[++i];
      } else if (arg === "--five-pin") {
        assert(!fivePin);
        fivePin = true;
      } else {
        throw new Error(
          "UNKNOWN_E2E_ARGUMENT:" + arg
        );
      }
    }

    const result = await runE2E({
      bin,
      fivePin,
      unsupportedProject,
    });

    console.log(
      JSON.stringify(result, null, 2)
    );

    process.exitCode = 0;
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.stack ?? error.message
        : String(error)
    );

    process.exitCode = 1;
  }
}

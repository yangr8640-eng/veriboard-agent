import assert from "node:assert/strict";

import {
  basename,
  join,
} from "node:path";

import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import {
  tmpdir,
} from "node:os";

import {
  randomUUID,
} from "node:crypto";

import {
  runE2E,
} from "../p0-2/e2e.ts";

import {
  REPO_ROOT,
} from "../../apps/runtime/path-policy.ts";

import {
  ScopedLcedaAdapter,
  checkedDirectory,
  createWorkspace,
  resolveProject,
  scanTree,
  type WorkspaceTestHooks,
} from "../../apps/project-workspace/src/index.ts";

import {
  buildReceipt,
  writeReceipt,
  type A4DrillCase,
} from "./evidence.ts";

const REAL_PROBE_JS = `
await eda.dmt_Project.waitForReady();

const project =
  await eda.dmt_Project.getCurrentProjectInfo();

if (!project || typeof project.uuid !== "string") {
  throw new Error("A4_REAL_PROJECT_PROBE_FAILED");
}

return {
  projectUuid: project.uuid
};
`;

type ControlledDrillMode =
  | "SESSION_UNCERTAIN"
  | "PERSISTENT_SCH_HANDLE"
  | "EPERM_EXHAUST"
  | "RESULT_RETRACTION";

interface DrillOptions {
  bin?: string;
  outputDirectory: string;
  skipT19: boolean;
}

function parseArgs(
  argv: readonly string[]
): DrillOptions {
  let bin: string | undefined;
  let outputDirectory =
    join(REPO_ROOT, "docs", "a4");
  let skipT19 = false;

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];

    if (arg === "--bin") {
      bin = argv[++index];
      assert(bin);
      continue;
    }

    if (arg === "--out-dir") {
      outputDirectory = argv[++index]!;
      continue;
    }

    if (arg === "--skip-t19") {
      skipT19 = true;
      continue;
    }

    throw new Error(
      "UNKNOWN_A4_DRILL_ARGUMENT:" + arg
    );
  }

  return {
    bin,
    outputDirectory,
    skipT19,
  };
}

function renameFailure(
  code: string
): Error {
  return Object.assign(
    new Error(
      code + ": A4 controlled rename fault"
    ),
    {
      code,
      syscall: "rename",
    }
  );
}

async function invokeRealProbe(
  adapter: ScopedLcedaAdapter,
  sid: string
): Promise<void> {
  const response =
    await adapter.invokeCode(
      sid,
      REAL_PROBE_JS,
      {
        timeoutMs: 30_000,
        maxColdStartRetries: 0,
      }
    );

  if (!response.ok) {
    throw new Error(
      response.error.code +
      ":" +
      response.error.message
    );
  }
}

function probeHostDirectoryRename(
  workingDirectory: string
): {
  observed: boolean;
  relativePath: string | null;
  errorCode: string | null;
} {
  if (process.platform !== "win32") {
    return {
      observed: false,
      relativePath: null,
      errorCode: "WINDOWS_ONLY_PROBE",
    };
  }

  const sch = join(
    workingDirectory,
    "sch"
  );

  const probeTarget =
    sch + "-a4-probe";

  try {
    if (
      !lstatSync(
        sch,
        { throwIfNoEntry: false }
      )
    ) {
      return {
        observed: false,
        relativePath: null,
        errorCode: "SCH_DIRECTORY_MISSING",
      };
    }

    renameSync(sch, probeTarget);

    try {
      renameSync(probeTarget, sch);
    } catch {
      return {
        observed: true,
        relativePath: "sch",
        errorCode:
          "SCH_RENAME_RESTORE_FAILED",
      };
    }

    return {
      observed: false,
      relativePath: "sch",
      errorCode: null,
    };
  } catch (error) {
    return {
      observed: true,
      relativePath: "sch",
      errorCode:
        error instanceof Error
          ? error.message.match(
              /^([A-Z][A-Z0-9_]{2,120})(?:\b|:)/
            )?.[1] ?? "RENAME_FAILED"
          : "RENAME_FAILED",
    };
  }
}

function caseEvidence(
  workspace: ReturnType<
    typeof createWorkspace
  >,
  adapter: ScopedLcedaAdapter,
  sourceDirectory: string,
  sourceBefore: ReturnType<
    typeof scanTree
  >,
  mode: ControlledDrillMode,
  error: unknown
): A4DrillCase {
  const recovery =
    workspace.recoveryDiagnostics;

  const sourceAfter =
    scanTree(sourceDirectory);

  const sourceTreeUnchanged =
    sourceBefore.treeSha256 ===
    sourceAfter.treeSha256;

  const originalChangedBytes =
    sourceTreeUnchanged ? 0 : null;

  const lifecycle =
    adapter.lifecycle;

  const sessionsConfirmed =
    lifecycle.length > 0 &&
    lifecycle.every(
      (item) => item.closeConfirmed
    );

  const hostProbe =
    probeHostDirectoryRename(
      workspace.workingDirectory
    );

  const expected = {
    SESSION_UNCERTAIN: {
      workspaceState: "QUARANTINED",
      recoveryOutcome:
        "ROLLBACK_SKIPPED_SESSION_UNCONFIRMED",
      publicationCount: 0,
      safeNextAction: "NONE",
      requireHostBoundary: false,
    },

    PERSISTENT_SCH_HANDLE: {
      workspaceState: "QUARANTINED",
      recoveryOutcome:
        "ROLLBACK_FAILED",
      publicationCount: 0,
      safeNextAction:
        "PRESERVE_WORKING_NO_DELETE",
      requireHostBoundary: true,
    },

    EPERM_EXHAUST: {
      workspaceState: "QUARANTINED",
      recoveryOutcome:
        "ROLLBACK_FAILED",
      publicationCount: 0,
      safeNextAction:
        "PRESERVE_WORKING_NO_DELETE",
      requireHostBoundary: false,
    },

    RESULT_RETRACTION: {
      workspaceState: "QUARANTINED",
      recoveryOutcome:
        "RESULT_RETRACTION_FAILED",
      publicationCount: 1,
      safeNextAction:
        "PRESERVE_RESULT_NO_DELETE",
      requireHostBoundary: false,
    },
  } satisfies Record<
    ControlledDrillMode,
    {
      workspaceState: string;
      recoveryOutcome: string;
      publicationCount: number;
      safeNextAction: string;
      requireHostBoundary: boolean;
    }
  >;

  const expectedCase =
    expected[mode];

  const expectedOutcomeMatched =
    workspace.state ===
      expectedCase.workspaceState &&
    recovery.outcome ===
      expectedCase.recoveryOutcome &&
    sourceTreeUnchanged &&
    originalChangedBytes === 0 &&
    sessionsConfirmed &&
    recovery.result.publicationCount ===
      expectedCase.publicationCount &&
    recovery.safeNextAction ===
      expectedCase.safeNextAction &&
    (
      !expectedCase.requireHostBoundary ||
      hostProbe.observed
    );

  const errorCode =
    error instanceof Error
      ? error.message.match(
          /^([A-Z][A-Z0-9_]{2,120})(?:\b|:)/
        )?.[1] ?? null
      : null;

  return {
    name: "A4_" + mode,

    status:
      expectedOutcomeMatched
        ? "PASS"
        : "FAILED",

    workspaceState:
      workspace.state,

    recoveryOutcome:
      recovery.outcome,

    openedHeadlessSessions:
      lifecycle.length,

    confirmedClosedSessions:
      lifecycle.filter(
        (item) => item.closeConfirmed
      ).length,

    originalChangedBytes,

    publicationCount:
      recovery.result.publicationCount,

    details: {
      errorCode,

      expectedWorkspaceState:
        expectedCase.workspaceState,

      expectedRecoveryOutcome:
        expectedCase.recoveryOutcome,

      expectedPublicationCount:
        expectedCase.publicationCount,

      expectedOutcomeMatched,

      sourceTreeUnchanged,

      sessionsConfirmed,

      resultPresent:
        recovery.result.present,

      unconfirmedSessions:
        recovery.sessions.unconfirmedSessions,

      safeNextAction:
        recovery.safeNextAction,

      hostDirectoryRenameBlockedObserved:
        hostProbe.observed,

      hostDirectoryRenameBlockedPath:
        hostProbe.relativePath,

      hostDirectoryRenameProbeError:
        hostProbe.errorCode,

      renameAttempts:
        recovery.rename.map(
          (item) => ({
            operation: item.operation,
            profile: item.profile,
            attempts: item.attempts,
            totalWaitMs: item.totalWaitMs,
            finalErrorCode:
              item.finalErrorCode,
            succeeded: item.succeeded,
          })
        ),
    },
  };
}

async function runControlledCase(
  options: {
    sourceManifest: string;
    outputDirectory: string;
    bin?: string;
    mode: ControlledDrillMode;
  }
): Promise<A4DrillCase> {
  const adapter =
    new ScopedLcedaAdapter(options.bin);

  const source =
    resolveProject(options.sourceManifest);

  const sourceBefore =
    scanTree(source.directory);

  const hooks: WorkspaceTestHooks = {
    windowsForRenameRetry: true,

    waitForRenameRetry: async () => {},

    renameDirectory(from, to) {
      const destination =
        basename(to);

      if (
        options.mode ===
          "PERSISTENT_SCH_HANDLE"
      ) {
        renameSync(from, to);
        return;
      }

      if (
        options.mode === "EPERM_EXHAUST" &&
        destination.startsWith("quarantine-")
      ) {
        throw renameFailure("EPERM");
      }

      if (
        options.mode === "RESULT_RETRACTION" &&
        basename(from) === "result" &&
        destination.startsWith(
          "quarantine-result-"
        )
      ) {
        throw renameFailure("EPERM");
      }

      renameSync(from, to);
    },

    afterPublication:
      options.mode === "RESULT_RETRACTION"
        ? () => {
            throw new Error(
              "A4_POST_PUBLICATION_REVIEW_FAILURE"
            );
          }
        : undefined,
  };

  const workspace =
    createWorkspace(
      source.manifestPath,
      join(
        options.outputDirectory,
        "workspace-" + randomUUID()
      ),
      hooks
    );

  try {
    await workspace.transact({
      adapter,

      async write(scope) {
        await invokeRealProbe(
          adapter,
          scope.sid
        );

        writeFileSync(
          join(
            scope.directory,
            "a4-controlled-failure.txt"
          ),
          options.mode
        );

        if (
          options.mode ===
            "SESSION_UNCERTAIN"
        ) {
          throw new Error(
            "AUTO_ROUTE_CANCEL_UNCONFIRMED: controlled A4 interruption marker"
          );
        }

        return {
          mode: options.mode,
        };
      },

      async verify(scope) {
        await invokeRealProbe(
          adapter,
          scope.sid
        );

        return {
          passed:
            options.mode ===
              "RESULT_RETRACTION",
        };
      },
    });
  } catch (error) {
    return caseEvidence(
      workspace,
      adapter,
      source.directory,
      sourceBefore,
      options.mode,
      error
    );
  }

  return caseEvidence(
    workspace,
    adapter,
    source.directory,
    sourceBefore,
    options.mode,
    null
  );
}

async function userGuiCount(
  adapter: ScopedLcedaAdapter
): Promise<number | null> {
  const sessions =
    await adapter.listSessions();

  if (!sessions.ok) {
    return null;
  }

  return sessions.value.filter(
    (item) =>
      item.origin === "user" &&
      item.headless === false &&
      item.status !== "closed"
  ).length;
}

export async function runRealDrill(
  options: DrillOptions
) {
  const root = checkedDirectory(
    mkdtempSync(
      join(tmpdir(), "vb-a4-real-drill-")
    )
  );

  try {
    const mother =
      resolveProject(
        join(
          REPO_ROOT,
          "fixtures",
          "mothers-3c",
          "v1",
          "vb-3c-mother-b03-1797101692686-v0"
        )
      );

    const inventoryAdapter =
      new ScopedLcedaAdapter(options.bin);

    const beforeUserGui =
      await userGuiCount(
        inventoryAdapter
      );

    const editorVersion =
      await inventoryAdapter.getVersionBanner();

    const modeResult =
      await inventoryAdapter.queryMode();

    const runMode =
      modeResult.ok
        ? modeResult.value.mode
        : null;

    const cases = [
      await runControlledCase({
        sourceManifest: mother.manifestPath,
        outputDirectory: root,
        bin: options.bin,
        mode: "SESSION_UNCERTAIN",
      }),

      await runControlledCase({
        sourceManifest: mother.manifestPath,
        outputDirectory: root,
        bin: options.bin,
        mode: "PERSISTENT_SCH_HANDLE",
      }),

      await runControlledCase({
        sourceManifest: mother.manifestPath,
        outputDirectory: root,
        bin: options.bin,
        mode: "EPERM_EXHAUST",
      }),

      await runControlledCase({
        sourceManifest: mother.manifestPath,
        outputDirectory: root,
        bin: options.bin,
        mode: "RESULT_RETRACTION",
      }),
    ];

    const afterUserGui =
      await userGuiCount(
        inventoryAdapter
      );

    let t19 = {
      executed: false,
      status: "SKIPPED" as
        | "PASS"
        | "FAILED"
        | "SKIPPED",
      completionCancellationObserved: false,
      errorCode: null as string | null,
    };

    if (!options.skipT19) {
      t19.executed = true;

      try {
        await runE2E({
          bin: options.bin,
          fivePin: true,
        });

        t19.status = "PASS";
      } catch (error) {
        t19.status = "FAILED";

        const message =
          error instanceof Error
            ? error.message
            : String(error);

        t19.completionCancellationObserved =
          /COMPLETION_NOT_CONVERGED|AUTO_ROUTE_CANCEL_UNCONFIRMED|job=canceled/
            .test(message);

        t19.errorCode =
          message.match(
            /^([A-Z][A-Z0-9_]{2,120})(?:\b|:)/
          )?.[1] ?? null;
      }
    }

    const receipt = buildReceipt({
      editorVersion,

      runMode,

      realEdaExecutedByThisSuite:
        true,

      userGuiSessionsPreserved:
        beforeUserGui !== null &&
        afterUserGui !== null &&
        beforeUserGui === afterUserGui,

      nativeCompletionCancellationObserved:
        t19.completionCancellationObserved,

      nativeCompletionCancellationEvidence:
        t19.errorCode,

      controlledFailureInjectionUsed:
        true,

      cases,

      originalChangedBytes:
        cases.every(
          (item) =>
            item.originalChangedBytes === 0
        )
          ? 0
          : null,

      publicationCount:
        Math.max(
          ...cases.map(
            (item) => item.publicationCount
          )
        ),

      t19,
    });

    const files = writeReceipt(
      options.outputDirectory,
      receipt
    );

    return {
      receipt,
      files,
    };
  } finally {
    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 50,
    });
  }
}

if (import.meta.main) {
  if (process.argv.includes("--probe-entry")) {
    console.log("A4_REAL_DRILL_ENTRY=OK");
  } else {
    const options = parseArgs(
      process.argv.slice(2)
    );

    const result =
      await runRealDrill(options);

    console.log(
      JSON.stringify(
        {
          runId: result.receipt.runId,
          jsonFile: result.files.jsonFile,
          markdownFile:
            result.files.markdownFile,
          realEdaExecutedByThisSuite:
            result.receipt
              .realEdaExecutedByThisSuite,
          nativeCompletionCancellationObserved:
            result.receipt
              .nativeCompletionCancellationObserved,
          hardwareRelease:
            result.receipt.hardwareRelease,
        },
        null,
        2
      )
    );
  }
}

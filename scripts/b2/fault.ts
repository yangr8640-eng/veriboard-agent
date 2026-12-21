import assert from "node:assert/strict";
import {
  readFileSync,
} from "node:fs";

import {
  COMPLETION_ECO_HELPERS_JS,
} from "../../packages/circuit-synthesis/src/completion-eco.ts";

import {
  createWorkspace,
  inspectProjectFormat,
  resolveProject,
  ScopedLcedaAdapter,
} from "../../apps/project-workspace/src/index.ts";

import {
  nativeZero,
  readProductProject,
} from "../../apps/engineering-service/src/index.ts";

import {
  copyTree,
  snapshotTree,
} from "./tree.ts";

interface InjectionItem {
  id: string;
  net: string;
  beforeMil: number;
  afterMil: number;
}

const DEFAULT_FAULT_JS = `
function waitMs(ms) {
  return new Promise((resolve) =>
    eda.sys_Timer.setTimeoutTimer(
      "vb-b2-injection-" + Math.random(),
      ms,
      resolve
    )
  );
}

${COMPLETION_ECO_HELPERS_JS}

const args = __CLI__.args;

await eda.dmt_Project.waitForReady();

const project =
  await eda.dmt_Project.getCurrentProjectInfo();

const pcbs =
  await eda.dmt_Pcb.getAllPcbsInfo();

if (
  project?.uuid !== args.projectUuid ||
  pcbs?.length !== 1 ||
  pcbs[0].uuid !== args.pcbUuid
) {
  throw new Error("B2_INJECTION_PROJECT_MISMATCH");
}

const tab =
  await eda.dmt_EditorControl.openDocument(
    args.pcbUuid
  );

await eda.dmt_EditorControl.waitForDocumentReady(
  tab,
  30000
);

await waitMs(1200);

const baseline =
  await readStableNative();

if (!baseline.passed) {
  throw new Error("B2_INJECTION_BASELINE_NOT_CLEAN");
}

const injected = [];

for (const net of ["VBUS", "3V3"]) {
  const lines = await getRailLines(net);

  const target = lines.find(
    (line) =>
      line.length >= 80 &&
      line.width >= 10
  );

  if (!target) {
    throw new Error(
      "B2_INJECTION_TARGET_NOT_FOUND_" + net
    );
  }

  const primitive =
    await eda.pcb_PrimitiveLine.get(
      target.id
    );

  if (
    primitive?.getState_PrimitiveLock?.() !==
    false
  ) {
    throw new Error(
      "B2_INJECTION_TARGET_LOCKED_" + net
    );
  }

  const changed =
    await writeAndReadWidth(
      target,
      5.5
    );

  injected.push({
    id: target.id,
    net,
    beforeMil: target.width,
    afterMil: changed.width,
  });
}

const after =
  await readStableNative();

if (!after.passed) {
  throw new Error("B2_INJECTION_NATIVE_FAILED");
}

if (
  await eda.pcb_Document.save() !== true
) {
  throw new Error("B2_INJECTION_SAVE_FAILED");
}

await ensureProjectPersistReady(
  project.uuid
);

await waitMs(1200);

return injected;
`;

export interface FaultPreparation {
  method: "FAULT_JS" | "PREINJECTED_PROJECT";
  injectedByThisSuite: boolean;
  projectDirectory: string;
  manifestPath: string;
  workingTreeSha256: string;
  verifyExecuted: boolean;
}

export interface FaultPreparationOptions {
  sourceProject: string;
  faultedProject?: string;
  faultJsFile?: string;
  verifyJsFile?: string;
  targetDirectory: string;
  bin: string;
}

function loadFaultBody(
  file: string | undefined
): string {
  return file
    ? readFileSync(file, "utf8")
    : DEFAULT_FAULT_JS;
}

async function executeFaultTransaction(
  sourceProject: string,
  targetDirectory: string,
  bin: string,
  faultBody: string,
  verifyBody: string | undefined
): Promise<FaultPreparation> {
  const adapter =
    new ScopedLcedaAdapter(bin);

  const workspace =
    createWorkspace(
      sourceProject,
      targetDirectory
    );

  const transaction =
    await workspace.transact({
      adapter,

      async write(scope) {
        const format =
          await inspectProjectFormat(
            adapter,
            scope.manifestPath
          );

        assert(format.passed);

        const raw =
          await readProductProject(
            adapter,
            scope,
            format
          );

        assert(nativeZero(raw.native));

        const injected =
          await adapter.invokeCode<InjectionItem[]>(
            scope.sid,
            faultBody,
            {
              args: {
                projectUuid: raw.projectUuid,
                pcbUuid: raw.pcbs[0]!.uuid,
              },
              timeoutMs: 420_000,
              maxColdStartRetries: 0,
            }
          );

        if (!injected.ok) {
          throw new Error(
            "B2_FAULT_JS_EXECUTION_FAILED"
          );
        }

        assert.equal(
          injected.value.length,
          2
        );

        return injected.value;
      },

      async verify(scope, injected) {
        const format =
          await inspectProjectFormat(
            adapter,
            scope.manifestPath
          );

        assert(format.passed);

        const raw =
          await readProductProject(
            adapter,
            scope,
            format
          );

        assert(nativeZero(raw.native));

        if (verifyBody) {
          const custom =
            await adapter.invokeCode<unknown>(
              scope.sid,
              verifyBody,
              {
                args: {
                  projectUuid: raw.projectUuid,
                  pcbUuid: raw.pcbs[0]!.uuid,
                },
                timeoutMs: 420_000,
                maxColdStartRetries: 0,
              }
            );

          if (!custom.ok) {
            throw new Error(
              "B2_CUSTOM_FAULT_VERIFY_FAILED"
            );
          }
        }

        for (const item of injected) {
          const actual =
            raw.pcbs[0]!.traces.find(
              (trace) => trace.id === item.id
            );

          assert(
            actual &&
              actual.net === item.net &&
              Math.abs(
                actual.width - 5.5
              ) <= 0.0001,
            "B2_FAULT_NOT_PERSISTED"
          );
        }

        return {
          passed: true as const,
          native: raw.native,
          injected,
          hardwareRelease: "HOLD",
        };
      },
    });

  assert(
    transaction &&
    typeof transaction === "object" &&
    "projectFile" in transaction
  );

  const projectFile =
    String(
      (transaction as {
        projectFile: string;
      }).projectFile
    );

  const resolved =
    resolveProject(projectFile);

  return {
    method: "FAULT_JS",
    injectedByThisSuite: true,
    projectDirectory: resolved.directory,
    manifestPath: resolved.manifestPath,
    workingTreeSha256:
      snapshotTree(resolved.directory).treeSha256,
    verifyExecuted: true,
  };
}

export async function prepareFaultedProject(
  options: FaultPreparationOptions
): Promise<FaultPreparation> {
  if (
    options.faultedProject &&
    options.faultJsFile
  ) {
    throw new Error(
      "B2_FAULT_INPUT_AMBIGUOUS"
    );
  }

  if (options.faultedProject) {
    const copied =
      copyTree(
        options.faultedProject,
        options.targetDirectory
      );

    const resolved =
      resolveProject(
        options.targetDirectory
      );

    return {
      method: "PREINJECTED_PROJECT",
      injectedByThisSuite: false,
      projectDirectory: resolved.directory,
      manifestPath: resolved.manifestPath,
      workingTreeSha256:
        copied.treeSha256,
      verifyExecuted: false,
    };
  }

  return executeFaultTransaction(
    options.sourceProject,
    options.targetDirectory,
    options.bin,
    loadFaultBody(options.faultJsFile),
    options.verifyJsFile
      ? readFileSync(
          options.verifyJsFile,
          "utf8"
        )
      : undefined
  );
}

import assert from "node:assert/strict";

import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  tmpdir,
  userInfo,
} from "node:os";

import {
  runInNewContext,
} from "node:vm";

import {
  test,
  type TestContext,
} from "node:test";

import {
  staticAsset,
} from "../../apps/studio/src/assets.ts";

import {
  ProjectRegistry,
} from "../../apps/studio/src/projects.ts";

import {
  StudioJobs,
  type StudioJob,
  type StudioService,
} from "../../apps/studio/src/jobs.ts";

import {
  engineeringResult,
  engineeringService,
  type EngineeringResult,
} from "../../apps/engineering-service/src/index.ts";

import {
  checkedDirectory,
} from "../../apps/project-workspace/src/index.ts";

function projectSandbox(t: TestContext) {
  const root = checkedDirectory(
    mkdtempSync(
      join(tmpdir(), "vb-a4-studio-")
    )
  );

  t.after(() => {
    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 50,
    });
  });

  const source = join(root, "source");

  mkdirSync(source);

  const manifest = join(
    source,
    "demo.eprj3"
  );

  const registry = new ProjectRegistry(
    join(root, "studio")
  );

  writeFileSync(
    manifest,
    JSON.stringify({
      name: "a4-studio-test",
      format: "folder",
      profile: {
        boards: {
          b: {
            uuid: "b",
          },
        },
        schematics: {
          s: {
            uuid: "s",
            board: "b",
          },
        },
        sheets: {
          p: {
            uuid: "p",
            schematic_uuid: "s",
          },
        },
        pcbs: {
          x: {
            uuid: "x",
            board: "b",
          },
        },
      },
    })
  );

  return {
    root,
    registry,
    project: registry.register(manifest),
  };
}

function failureResult(
  treeSha256: string
): EngineeringResult {
  const simulatedPrivatePath = [
    "C:",
    "Users",
    "example",
    "working",
  ].join("\\");

  return engineeringResult(
    "migrate",
    "ROLLBACK_FAILED",
    {
      applied: false,
      transactionStarted: true,
      originalChangedBytes: 0,

      error:
        "EPERM: operation not permitted, rename " +
        simulatedPrivatePath,

      causes: [
        "COMPLETION_NOT_CONVERGED: job=canceled",
        "EPERM: operation not permitted",
      ],

      workspaceState: "QUARANTINED",
      workspaceRecoveryMethod: "NONE",

      workspaceRecovery: {
        schemaVersion:
          "workspace-recovery-v1",

        outcome: "ROLLBACK_FAILED",
        uncertain: false,

        rollbackAttempted: true,
        rollbackCompleted: false,
        rollbackSkippedReason: null,

        rename: [{
          operation: "WORKING_QUARANTINE",
          profile: "recovery",
          fromRelativePath: "working",
          toRelativePath:
            "quarantine-a4-studio",
          attempts: 11,
          retryableErrorCodes: ["EPERM"],
          totalWaitMs: 8075,
          finalErrorCode: "EPERM",
          succeeded: false,
        }],

        working: {
          preserved: false,
          quarantined: false,
          restored: false,
          quarantineRelativePath:
            "quarantine-a4-studio",
        },

        result: {
          publicationCount: 0,
          present: false,
          retractionAttempted: false,
          retracted: false,
          quarantineRelativePath: null,
        },

        sessions: {
          openedHeadlessSessions: 2,
          confirmedClosedSessions: 2,
          unconfirmedSessions: 0,
          autoRouteCancellationUnconfirmed:
            false,
        },

        source: {
          lastCheckpointStage:
            "FAILURE_FINAL",
          confirmedUnchanged: true,
          originalChangedBytes: 0,
        },
      },

      openedHeadlessSessions: 2,
      confirmedClosedSessions: 2,
      publicationCount: 0,
      resultPresent: false,
      failureReportRelativePath:
        "failure-report.json",

      operatorGuidance: {
        code: "RECOVERY_ROLLBACK_FAILED",
        message:
          "隔离现场已保留。",
        safeRetry: false,
        steps: [
          "读取 failure-report.json",
          "核对 recovery.rename",
        ],
      },

      originalTreeSha256: treeSha256,
      hardwareRelease: "HOLD",
    }
  );
}

async function waitForJob(
  jobs: StudioJobs,
  jobId: string
): Promise<StudioJob> {
  for (let index = 0; index < 500; index++) {
    const job = jobs.get(jobId);

    if (job.state !== "RUNNING") {
      return job;
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }

  assert.fail("A4_STUDIO_JOB_TIMEOUT");
}

test(
  "A407 engineeringView 保留安全恢复码并剥离原始异常路径",
  async (t) => {
    const sandbox = projectSandbox(t);

    const service: StudioService = {
      ...engineeringService,

      async migrate() {
        return failureResult(
          sandbox.project.treeSha256
        );
      },
    };

    const jobs = new StudioJobs({
      registry: sandbox.registry,
      service,
    });

    t.after(async () => {
      await jobs.close();
    });

    const initial = jobs.submit({
      command: "migrate",
      projectId: sandbox.project.projectId,
      envelope: {
        schemaVersion:
          "electrical-envelope-v1",
        provenance: "user_confirmed",
        evidenceId: "a4-studio",
        sourceTreeSha256:
          sandbox.project.treeSha256,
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
      },
    });

    const job = await waitForJob(
      jobs,
      initial.jobId
    );

    assert.equal(job.state, "COMPLETED");

    const recovery =
      job.result?.workspaceRecovery as
        | {
            rename?: Array<{
              profile?: string | null;
            }>;
          }
        | undefined;

    assert.equal(
      recovery?.rename?.[0]?.profile,
      "recovery"
    );

    assert.equal(
      job.result?.status,
      "ROLLBACK_FAILED"
    );

    assert.equal(
      job.result?.error,
      "EPERM"
    );

    assert.deepEqual(
      job.result?.causes,
      [
        "COMPLETION_NOT_CONVERGED",
        "EPERM",
      ]
    );

    assert.equal(
      job.result?.failureReportRelativePath,
      "failure-report.json"
    );

    const serialized = JSON.stringify(
      job.result
    );

    const simulatedPrivatePath = [
      "C:",
      "Users",
      "example",
      "working",
    ].join("\\");

    assert(
      !serialized.includes(
        simulatedPrivatePath
      )
    );

    assert.doesNotMatch(
      serialized,
      /operation not permitted/
    );

    const username = userInfo().username;

    if (username.trim().length > 0) {
      const escapedUsername =
        username.replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&"
        );

      assert.doesNotMatch(
        serialized,
        new RegExp(escapedUsername, "i")
      );
    }
  }
);

class OfflineNode {
  tagName: string;
  className = "";
  id = "";
  title = "";
  hidden = false;
  disabled = false;
  tabIndex = -1;
  dataset: Record<string, string> = {};
  children: OfflineNode[] = [];
  attributes: Record<string, string> = {};
  text = "";

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  get textContent(): string {
    return [
      this.text,
      ...this.children.map(
        (child) => child.textContent
      ),
    ].join(" ");
  }

  set textContent(value: string) {
    this.text = String(value);
    this.children = [];
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get classList() {
    return {
      add: (...values: string[]) => {
        const current = new Set(
          this.className
            .split(" ")
            .filter(Boolean)
        );

        for (const value of values) {
          current.add(value);
        }

        this.className =
          [...current].join(" ");
      },

      toggle: (
        value: string,
        enabled: boolean
      ) => {
        const current = new Set(
          this.className
            .split(" ")
            .filter(Boolean)
        );

        if (enabled) {
          current.add(value);
        } else {
          current.delete(value);
        }

        this.className =
          [...current].join(" ");
      },
    };
  }

  append(...nodes: OfflineNode[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(
    ...nodes: OfflineNode[]
  ): void {
    this.text = "";
    this.children = [...nodes];
  }

  setAttribute(
    name: string,
    value: string
  ): void {
    this.attributes[name] = String(value);
  }

  hasAttribute(name: string): boolean {
    return Object.hasOwn(
      this.attributes,
      name
    );
  }

  addEventListener(): void {}
}

function loadJobHeader() {
  const asset = staticAsset("/app.js");

  assert(asset);

  const source = asset.bytes.toString(
    "utf8"
  );

  const marker = "  initialize().catch(";
  const end = source.lastIndexOf(marker);

  assert(end > 0);

  const instrumented =
    source.slice(0, end) +
    `
  globalThis.studioTest = {
    jobHeader
  };
})();
`;

  const context: {
    studioTest?: {
      jobHeader: (
        job: StudioJob,
        title: string
      ) => OfflineNode;
    };
  } = {};

  runInNewContext(
    instrumented,
    {
      Node: OfflineNode,

      URLSearchParams,

      location: {
        hash: "",
      },

      history: {
        replaceState() {},
      },

      document: {
        createElement(tag: string) {
          return new OfflineNode(tag);
        },

        getElementById() {
          return new OfflineNode("div");
        },

        querySelectorAll() {
          return [];
        },
      },

      globalThis: context,
    },
    {
      timeout: 3000,
    }
  );

  assert(context.studioTest);

  return {
    jobHeader:
      context.studioTest.jobHeader,
    source,
  };
}

test(
  "A408 OfflineNode 兼容恢复卡片渲染",
  () => {
    const loaded = loadJobHeader();

    const result = failureResult(
      "a".repeat(64)
    );

    const node = loaded.jobHeader(
      {
        jobId:
          "00000000-0000-4000-8000-000000000001",
        command: "migrate",
        projectId: null,
        state: "COMPLETED",
        startedAtIso:
          "2026-12-21T00:00:00.000Z",
        finishedAtIso:
          "2026-12-21T00:01:00.000Z",
        result: {
          ...result,
          error: "EPERM",
        } as never,
        error: null,
        confirmation: null,
        confirmationExpiresAtIso: null,
      },
      "恢复失败"
    );

    assert(
      node.textContent.includes(
        "ROLLBACK_FAILED"
      )
    );

    assert(
      node.textContent.includes(
        "failure-report.json"
      )
    );

    const prohibitedGuiStop = [
      "lceda-pro",
      "stop",
    ].join(" ");

    assert.equal(
      node.textContent.includes(
        prohibitedGuiStop
      ),
      false
    );

    assert(
      node.className.includes("panel")
    );

    const normalNode =
      loaded.jobHeader(
        {
          jobId:
            "00000000-0000-4000-8000-000000000002",

          command: "audit",

          projectId: null,

          state: "COMPLETED",

          startedAtIso:
            "2026-12-21T00:00:00.000Z",

          finishedAtIso:
            "2026-12-21T00:01:00.000Z",

          result: {
            ...result,

            status: "PASS",

            workspaceState: "READY",

            workspaceRecovery: {
              ...result.workspaceRecovery,
              outcome: "NONE",
            },
          } as never,

          error: null,

          confirmation: null,

          confirmationExpiresAtIso: null,
        },

        "正常任务"
      );

    assert.equal(
      normalNode.textContent.includes(
        "故障恢复与隔离现场"
      ),
      false
    );

    const recoveryStart =
      loaded.source.indexOf(
        "function renderRecoveryCard"
      );

    const jobHeaderStart =
      loaded.source.indexOf(
        "function jobHeader"
      );

    assert(recoveryStart >= 0);
    assert(jobHeaderStart > recoveryStart);

    const recoverySource =
      loaded.source.slice(
        recoveryStart,
        jobHeaderStart
      );

    assert.doesNotMatch(
      recoverySource,
      /\.removeAttribute\s*\(/
    );

    assert.doesNotMatch(
      recoverySource,
      /\.classList\.remove\s*\(/
    );
  }
);

import assert from "node:assert/strict";

import {
  test,
} from "node:test";

import {
  randomUUID,
} from "node:crypto";

import {
  mkdtempSync,
  writeFileSync,
  rmSync,
} from "node:fs";

import {
  join,
  dirname,
} from "node:path";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  checkedDirectory,
  checkedRegular,
  samePath,
  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

import type {
  SessionInfo,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  discover,
  prepareSelection,
  confirmSelection,
  requireCandidate,
} from "./discovery.ts";

import {
  checkStudio,
} from "./studio-check.ts";

import {
  ProjectRegistry,
} from "../../apps/studio/src/projects.ts";

import {
  StudioJobs,

  type StudioService,
} from "../../apps/studio/src/jobs.ts";

import {
  StudioError,
} from "../../apps/studio/src/guard.ts";

import {
  setImmediate as nextTurn,
} from "node:timers/promises";

async function isolated(
  run: (
    root: string,
    session: SessionInfo
  ) => Promise<void>
) {
  const parent = checkedDirectory(
    join(ROOT, ".cache", "p2", "offline"),
    true
  );

  const root = checkedDirectory(
    mkdtempSync(join(parent, "case-"))
  );

  const directory = checkedDirectory(
    join(root, "input"),
    true
  );

  const manifest = join(
    directory,
    "example.eprj3"
  );

  writePrivate(manifest, "{}\n");

  const session: SessionInfo = {
    sessionId: randomUUID(),
    renderId: 5,
    origin: "user",
    status: "alive",
    headless: false,
    path: manifest,
    title: "Test",
  };

  try {
    await run(root, session);
  } finally {
    const actual = checkedDirectory(root);

    assert(
      samePath(dirname(actual), parent) &&
        /^case-[A-Za-z0-9]{6}$/
          .test(actual.slice(parent.length + 1))
    );

    rmSync(actual, {
      recursive: true,
      force: false,
    });
  }
}

test("D01 eligible local desktop project", async () => {
  await isolated(async (_root, session) => {
    const list = discover([session]);

    assert.equal(list.length, 1);

    const selection = prepareSelection(
      list[0]!,
      [session]
    );

    const confirmed = confirmSelection(
      selection,
      [session]
    );

    assert.match(
      confirmed.treeSha256,
      /^[a-f0-9]{64}$/
    );

    assert.equal(
      confirmed.manifestPath,
      checkedRegular(session.path!)
    );
  });
});

test("D02 ineligible sessions are excluded", async () => {
  await isolated(async (_root, session) => {
    for (const override of [
      { origin: "cli" as const },
      { origin: undefined },
      { status: "closed" },
      { status: "unknown" },
      { status: undefined },
      { headless: true },
      { path: null },
      { path: "relative.eprj3" },
      { path: "other.epro2" },
      { path: "//remote/share/a.eprj3" },
      { renderId: -1 },
      { sessionId: "invalid" },
    ]) {
      assert.equal(
        discover([
          { ...session, ...override },
        ]).length,
        0
      );
    }
  });
});

test("D03 duplicate session IDs fail closed", async () => {
  await isolated(async (_root, session) => {
    assert.throws(
      () => discover([session, session]),
      /P2_DUPLICATE_SESSION/
    );
  });
});

test("D04 stale or reassigned session is rejected", async () => {
  await isolated(async (_root, session) => {
    const candidate = discover([session])[0]!;

    for (const row of [
      { ...session, sessionId: randomUUID() },
      { ...session, renderId: 10 },
      { ...session, status: "closed" },
      { ...session, path: null },
      { ...session, headless: true },
    ]) {
      assert.throws(
        () => requireCandidate(candidate, [row]),
        /P2_SESSION_CHANGED/
      );
    }
  });
});

test("D05 source drift invalidates consent", async () => {
  await isolated(async (_root, session) => {
    const selection = prepareSelection(
      discover([session])[0]!,
      [session]
    );

    writeFileSync(
      checkedRegular(session.path!),
      '{"changed":true}\n'
    );

    assert.throws(
      () => confirmSelection(selection, [session]),
      /P2_SELECTED_PROJECT_CHANGED/
    );
  });
});

test("D06 multiple manifests are rejected", async () => {
  await isolated(async (_root, session) => {
    writePrivate(
      join(dirname(session.path!), "other.eprj3"),
      "{}\n"
    );

    assert.throws(
      () => prepareSelection(
        discover([session])[0]!,
        [session]
      )
    );
  });
});

test("D07 authenticated Studio read-only policy", async () => {
  await isolated(async (root, session) => {
    const selection = prepareSelection(
      discover([session])[0]!,
      [session]
    );

    const result = await checkStudio(
      selection.binding,
      join(root, "studio")
    );

    assert.equal(result.authenticated, true);
    assert.equal(result.deniedRequests, 15);
    assert.equal(result.realAuditExecuted, false);
  });
});

test("D08 stale Studio bootstrap rejects the project", async () => {
  await isolated(async (root, session) => {
    const selection = prepareSelection(
      discover([session])[0]!,
      [session]
    );

    const result = await checkStudio(
      selection.binding,
      join(root, "studio"),
      undefined,
      true
    );

    assert.equal(result.authenticated, false);
    assert.equal(result.staleRejected, true);
  });
});

test("D09 submitted companion tasks retain the confirmed tree", async () => {
  await isolated(async (root, session) => {
    const registry = new ProjectRegistry(
      join(root, "studio")
    );

    const source = registry.register(
      session.path!
    );

    let executions = 0;

    const deny = async (): Promise<never> => {
      executions++;

      throw new Error(
        "MUST_NOT_ENTER_ENGINEERING_SERVICE"
      );
    };

    const service = {
      audit: deny,
      verify: deny,
    } as unknown as StudioService;

    const jobs = new StudioJobs({
      registry,
      service,
    });

    try {
      // 模拟先前 HTTP 检查已经成功。
      registry.current(
        source.projectId,
        source.treeSha256
      );

      // 仅修改该单测创建的临时工程。
      writeFileSync(
        checkedRegular(session.path!),

        '{"revision":2}\n'
      );

      for (const command of [
        "audit",
        "verify",
      ]) {
        assert.throws(
          () => jobs.submit(
            {
              command,
              projectId: source.projectId,
            },

            source.treeSha256
          ),

          (error: unknown) =>
            error instanceof StudioError &&

            error.code ===
              "STUDIO_PROJECT_CHANGED"
        );
      }

      assert.equal(executions, 0);
      assert.equal(jobs.busy, false);
      assert.equal(jobs.list().length, 0);
    } finally {
      await jobs.close();
    }
  });
});

test("D10 companion rejects a successful result from another tree", async () => {
  await isolated(async (root, session) => {
    const registry = new ProjectRegistry(
      join(root, "studio")
    );

    const source = registry.register(
      session.path!
    );

    const otherTree = source.treeSha256 ===
      "0".repeat(64)
        ? "1".repeat(64)
        : "0".repeat(64);

    let executions = 0;

    const staleResult = async () => {
      executions++;

      return {
        command: "audit",

        status: "PASS",

        originalTreeSha256: otherTree,

        originalChangedBytes: 0,

        modelParticipation: "NONE",

        hardwareRelease: "HOLD",
      };
    };

    const service = {
      audit: staleResult,

      verify: staleResult,
    } as unknown as StudioService;

    const jobs = new StudioJobs({
      registry,
      service,
    });

    try {
      for (const command of [
        "audit",
        "verify",
      ]) {
        const job = jobs.submit(
          {
            command,
            projectId: source.projectId,
          },

          source.treeSha256
        );

        for (let i = 0; i < 100 && jobs.busy; i++) {
          await nextTurn();
        }

        assert.equal(jobs.busy, false);

        const completed = jobs.get(job.jobId);

        assert.equal(completed.state, "FAILED");

        assert.equal(
          completed.error,

          "STUDIO_COMPANION_RESULT_CHANGED"
        );

        assert.equal(completed.confirmation, null);

        assert.equal(
          completed.result?.hardwareRelease,
          "HOLD"
        );
      }

      assert.equal(executions, 2);

      assert.equal(
        registry.current(
          source.projectId,

          source.treeSha256
        ).treeSha256,

        source.treeSha256
      );
    } finally {
      await jobs.close();
    }
  });
});

import assert from "node:assert/strict";

import {
  request,
} from "node:http";

import {
  mkdtempSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import {
  tmpdir,
} from "node:os";

import {
  join,
} from "node:path";

import {
  test,
} from "node:test";

import {
  startStudioServer,

  type CompanionProject,
} from "../../apps/studio/src/server.ts";

import {
  checkedDirectory,

  checkedRegular,

  scanTree,
} from "../../apps/project-workspace/src/tree.ts";

type Json = Record<string, any>;

interface Reply {
  status: number;

  body: Json;

  cookie?: string;
}

interface Auth {
  cookie: string;

  csrf: string;
}

function temporaryProject() {
  const root = checkedDirectory(
    mkdtempSync(
      join(
        tmpdir(),
        "vb-s3-source-"
      )
    )
  );

  const workDir = checkedDirectory(
    mkdtempSync(
      join(
        tmpdir(),
        "vb-s3-work-"
      )
    )
  );

  const manifestCandidate = join(
    root,
    "sample.eprj3"
  );

  writeFileSync(
    manifestCandidate,
    '{"s3":true}\n'
  );

  writeFileSync(
    join(root, "board.epcb2"),
    "s3-board\n"
  );

  const manifestPath =
    checkedRegular(
      manifestCandidate
    );

  return {
    root,

    workDir,

    manifestPath,

    dispose() {
      rmSync(root, {
        recursive: true,
        force: true,
      });

      rmSync(workDir, {
        recursive: true,
        force: true,
      });
    },
  };
}

async function wire(
  port: number,

  path: string,

  options: {
    method?: string;

    body?: unknown;

    auth?: Auth;
  } = {}
): Promise<Reply> {
  const method = options.method ?? "GET";

  const bytes =
    options.body === undefined
      ? undefined
      : Buffer.from(
          JSON.stringify(options.body)
        );

  return new Promise<Reply>(
    (resolve, reject) => {
      const headers: Record<string, string> = {
        Host:
          "127.0.0.1:" + port,

        Connection: "close",
      };

      if (method !== "GET") {
        headers.Origin =
          "http://127.0.0.1:" + port;

        headers["Content-Type"] =
          "application/json";
      }

      if (bytes) {
        headers["Content-Length"] =
          String(bytes.length);
      }

      if (options.auth) {
        headers.Cookie =
          options.auth.cookie;

        headers["X-VeriBoard-Token"] =
          options.auth.csrf;
      }

      const req = request({
        hostname: "127.0.0.1",

        port,

        path,

        method,

        headers,

        agent: false,
      });

      req.once("error", reject);

      req.once("response", (res) => {
        const chunks: Buffer[] = [];

        res.on(
          "data",
          (chunk: Buffer) => {
            chunks.push(
              Buffer.from(chunk)
            );
          }
        );

        res.once("error", reject);

        res.once("end", () => {
          try {
            const text = Buffer.concat(
              chunks
            ).toString("utf8");

            resolve({
              status:
                res.statusCode ?? 0,

              body: text
                ? JSON.parse(text)
                : {},

              cookie:
                res.headers[
                  "set-cookie"
                ]?.[0],
            });
          } catch (error) {
            reject(error);
          }
        });
      });

      req.end(bytes);
    }
  );
}

function bootValue(
  launchUrl: string
): string {
  const value = new URLSearchParams(
    new URL(launchUrl).hash.slice(1)
  ).get("boot");

  assert(
    value &&
      /^[A-Za-z0-9_-]{43}$/.test(value)
  );

  return value;
}

async function bootstrap(
  port: number,

  launchUrl: string
): Promise<Auth> {
  const reply = await wire(
    port,

    "/api/bootstrap",

    {
      method: "POST",

      body: {
        boot: bootValue(launchUrl),
      },
    }
  );

  assert.equal(reply.status, 200);

  const cookie = reply.cookie;

  assert(
    cookie &&
      cookie.includes("HttpOnly") &&
      cookie.includes("SameSite=Strict")
  );

  assert.match(
    reply.body.csrf,
    /^[A-Za-z0-9_-]{43}$/
  );

  return {
    cookie: cookie.split(";")[0]!,

    csrf: reply.body.csrf,
  };
}

async function startCompanion(
  companionProject: CompanionProject
) {
  const workDir = checkedDirectory(
    mkdtempSync(
      join(
        tmpdir(),
        "vb-s3-server-"
      )
    )
  );

  return startStudioServer({
    port: 0,

    workDir,

    idleTimeoutMs: 0,

    companionProject,
  });
}

test(
  "S301 普通状态不含 companion，伴侣状态包含可信绑定字段",
  async () => {
    const project = temporaryProject();

    const normal = await startStudioServer({
      port: 0,

      workDir: project.workDir,

      idleTimeoutMs: 0,
    });

    try {
      const auth = await bootstrap(
        normal.port,
        normal.launchUrl
      );

      const state = await wire(
        normal.port,
        "/api/state",
        { auth }
      );

      assert.equal(state.status, 200);

      assert.equal(
        Object.hasOwn(
          state.body,
          "companion"
        ),
        false
      );
    } finally {
      await normal.close();
      project.dispose();
    }

    const projectAgain = temporaryProject();

    const binding = {
      manifestPath: projectAgain.manifestPath,

      treeSha256: scanTree(
        projectAgain.root
      ).treeSha256,
    };

    const companion =
      await startStudioServer({
        port: 0,

        workDir: projectAgain.workDir,

        idleTimeoutMs: 0,

        companionProject: binding,
      });

    try {
      const auth = await bootstrap(
        companion.port,
        companion.launchUrl
      );

      const state = await wire(
        companion.port,
        "/api/state",
        { auth }
      );

      assert.equal(state.status, 200);

      assert.equal(
        state.body.companion.mode,
        "SAVED_PROJECT_READ_ONLY"
      );

      assert.equal(
        state.body.companion.snapshotState,
        "CONFIRMED"
      );

      assert.equal(
        state.body.companion.treeSha256,
        binding.treeSha256
      );

      assert.equal(
        state.body.companion.currentTreeSha256,
        binding.treeSha256
      );

      assert.equal(
        state.body.companion.mutationAllowed,
        false
      );

      assert.equal(
        state.body.companion.externalModelCallsAllowed,
        false
      );

      assert.match(
        state.body.companion.checkedAtIso,
        /^\d{4}-\d{2}-\d{2}T/
      );
    } finally {
      await companion.close();
      projectAgain.dispose();
    }
  }
);

test(
  "S302 源树漂移返回实时事实且不覆盖不可变绑定摘要",
  async () => {
    const project = temporaryProject();

    const binding = {
      manifestPath: project.manifestPath,

      treeSha256: scanTree(
        project.root
      ).treeSha256,
    };

    const server =
      await startStudioServer({
        port: 0,

        workDir: project.workDir,

        idleTimeoutMs: 0,

        companionProject: binding,
      });

    try {
      const auth = await bootstrap(
        server.port,
        server.launchUrl
      );

      const initial = await wire(
        server.port,
        "/api/state",
        { auth }
      );

      const projectId =
        initial.body.companion.projectId;

      writeFileSync(
        join(project.root, "board.epcb2"),
        "s3-board-changed\n"
      );

      const changed = await wire(
        server.port,
        "/api/state",
        { auth }
      );

      assert.equal(changed.status, 200);

      assert.equal(
        changed.body.companion.snapshotState,
        "CHANGED"
      );

      assert.notEqual(
        changed.body.companion.currentTreeSha256,
        binding.treeSha256
      );

      assert.equal(
        changed.body.projects[0].treeSha256,
        binding.treeSha256
      );

      const audit = await wire(
        server.port,
        "/api/jobs",
        {
          method: "POST",

          auth,

          body: {
            command: "audit",

            projectId,

            mode: "off",
          },
        }
      );

      assert.equal(audit.status, 409);

      assert.equal(
        audit.body.error,
        "STUDIO_PROJECT_CHANGED"
      );
    } finally {
      await server.close();
      project.dispose();
    }
  }
);

test(
  "S303 清单目录身份变化和不可用状态可区分",
  async () => {
    const project = temporaryProject();

    const binding = {
      manifestPath: project.manifestPath,

      treeSha256: scanTree(
        project.root
      ).treeSha256,
    };

    const server =
      await startStudioServer({
        port: 0,

        workDir: project.workDir,

        idleTimeoutMs: 0,

        companionProject: binding,
      });

    const moved = project.root + "-moved";

    try {
      const auth = await bootstrap(
        server.port,
        server.launchUrl
      );

      renameSync(
        project.root,
        moved
      );

      mkdirSync(project.root);

      writeFileSync(
        project.manifestPath,
        '{"s3":true}\n'
      );

      writeFileSync(
        join(project.root, "board.epcb2"),
        "replacement\n"
      );

      const identity = await wire(
        server.port,
        "/api/state",
        { auth }
      );

      assert.equal(identity.status, 200);

      assert.equal(
        identity.body.companion.snapshotState,
        "IDENTITY_CHANGED"
      );

      assert.equal(
        identity.body.companion.currentTreeSha256,
        null
      );

      rmSync(project.root, {
        recursive: true,
        force: true,
      });

      const unavailable = await wire(
        server.port,
        "/api/state",
        { auth }
      );

      assert.equal(unavailable.status, 200);

      assert.equal(
        unavailable.body.companion.snapshotState,
        "UNAVAILABLE"
      );

      assert.equal(
        unavailable.body.companion.currentTreeSha256,
        null
      );
    } finally {
      await server.close();

      rmSync(moved, {
        recursive: true,
        force: true,
      });

      project.dispose();
    }
  }
);

test(
  "S304 伴侣模式 15 个越权入口继续由服务端独立拒绝",
  async () => {
    const project = temporaryProject();

    const binding = {
      manifestPath: project.manifestPath,

      treeSha256: scanTree(
        project.root
      ).treeSha256,
    };

    const server =
      await startStudioServer({
        port: 0,

        workDir: project.workDir,

        idleTimeoutMs: 0,

        companionProject: binding,
      });

    try {
      const auth = await bootstrap(
        server.port,
        server.launchUrl
      );

      const state = await wire(
        server.port,
        "/api/state",
        { auth }
      );

      const id = state.body.companion.projectId;

      const prohibited: Array<{
        path: string;

        body: Json;

        method?: string;
      }> = [
        {
          path: "/api/projects",

          body: {
            path: binding.manifestPath,
          },

          method: "POST",
        },

        {
          path: "/api/projects/sample",

          body: {
            sample: "B02",
          },

          method: "POST",
        },

        {
          path: "/api/manufacturing",

          body: {
            path: binding.manifestPath,
          },

          method: "POST",
        },

        {
          path: `/api/projects/${id}`,

          body: {},

          method: "DELETE",
        },

        {
          path: "/api/models/A",

          body: {},

          method: "PUT",
        },

        {
          path: "/api/models",

          body: {},

          method: "DELETE",
        },

        {
          path: "/api/jobs",

          body: {
            command: "repair",
            projectId: id,
          },

          method: "POST",
        },

        {
          path: "/api/jobs",

          body: {
            command: "migrate",
            projectId: id,
          },

          method: "POST",
        },

        {
          path: "/api/jobs",

          body: {
            command: "create",
            spec: "s3",
          },

          method: "POST",
        },

        {
          path: "/api/jobs",

          body: {
            command: "connection-test",
            slot: "A",
          },

          method: "POST",
        },

        {
          path: "/api/jobs",

          body: {
            command: "audit",
            projectId: id,
            mode: "single",
          },

          method: "POST",
        },

        {
          path: "/api/jobs",

          body: {
            command: "audit",
            projectId: id,
            mode: "dual",
          },

          method: "POST",
        },

        {
          path: "/api/jobs",

          body: {
            command: "verify",
            projectId: "wrong-project",
          },

          method: "POST",
        },

        {
          path: `/api/jobs/${id}/confirm`,

          body: {},

          method: "POST",
        },

        {
          path: `/api/jobs/${id}/reprice`,

          body: {},

          method: "POST",
        },
      ];

      assert.equal(prohibited.length, 15);

      for (const item of prohibited) {
        const reply = await wire(
          server.port,
          item.path,
          {
            method: item.method,
            body: item.body,
            auth,
          }
        );

        assert.equal(
          reply.status,
          403,
          item.path
        );

        assert.match(
          reply.body.error,
          /^STUDIO_COMPANION_/
        );
      }
    } finally {
      await server.close();
      project.dispose();
    }
  }
);

test(
  "S305 绑定摘要过期时 bootstrap 仍拒绝启动",
  async () => {
    const project = temporaryProject();

    const actual = scanTree(
      project.root
    ).treeSha256;

    const wrong =
      actual === "0".repeat(64)
        ? "1".repeat(64)
        : "0".repeat(64);

    const server =
      await startStudioServer({
        port: 0,

        workDir: project.workDir,

        idleTimeoutMs: 0,

        companionProject: {
          manifestPath: project.manifestPath,

          treeSha256: wrong,
        },
      });

    try {
      const reply = await wire(
        server.port,
        "/api/bootstrap",
        {
          method: "POST",

          body: {
            boot: bootValue(
              server.launchUrl
            ),
          },
        }
      );

      assert.equal(reply.status, 409);

      assert.equal(
        reply.body.error,
        "STUDIO_COMPANION_PROJECT_CHANGED"
      );

      assert.equal(
        reply.cookie,
        undefined
      );
    } finally {
      await server.close();
      project.dispose();
    }
  }
);

import assert from "node:assert/strict";

import {
  request,
} from "node:http";

import {
  setTimeout as delay,
} from "node:timers/promises";

import {
  startStudioServer,

  type CompanionProject,
} from "../../apps/studio/src/server.ts";

import {
  scanTree,
  resolveProject,
} from "../../apps/project-workspace/src/tree.ts";

type Data = Record<string, any>;

interface Reply {
  status: number;
  body: Data;
  cookie?: string;
  cors?: string;
}

export async function checkStudio(
  binding: CompanionProject,

  workDir: string,

  bin?: string,

  stale = false
) {
  const studio = await startStudioServer({
    workDir,

    bin,

    port: 0,

    idleTimeoutMs: 0,

    companionProject: stale
      ? {
          ...binding,

          treeSha256:
            binding.treeSha256 === "0".repeat(64)
              ? "1".repeat(64)
              : "0".repeat(64),
        }
      : binding,
  });

  let cookie = "";
  let csrf = "";

  async function call(
    method: string,

    path: string,

    body?: Data,

    extra: Record<string, string> = {},

    authenticated = true
  ): Promise<Reply> {
    const bytes = body === undefined
      ? undefined
      : Buffer.from(JSON.stringify(body));

    const headers: Record<string, string> = {
      Host: "127.0.0.1:" + studio.port,

      Origin: studio.origin,

      "Sec-Fetch-Site": "same-origin",

      ...(bytes
        ? {
            "Content-Type": "application/json",

            "Content-Length":
              String(bytes.length),
          }
        : {}),

      ...(authenticated && cookie
        ? {
            Cookie: cookie,

            "X-VeriBoard-Token": csrf,
          }
        : {}),

      ...extra,
    };

    return new Promise<Reply>(
      (resolve, reject) => {
        const req = request({
          host: "127.0.0.1",

          port: studio.port,

          path,
          method,
          headers,

          agent: false,
        });

        req.setTimeout(
          30_000,

          () => req.destroy(
            new Error("P2_HTTP_TIMEOUT")
          )
        );

        req.once("error", reject);

        req.once("response", (res) => {
          const chunks: Buffer[] = [];

          let size = 0;

          res.on("data", (chunk: Buffer) => {
            size += chunk.length;

            if (size > 32 * 1024 * 1024) {
              res.destroy(
                new Error("P2_HTTP_BODY_LIMIT")
              );

              return;
            }

            chunks.push(Buffer.from(chunk));
          });

          res.once("error", reject);

          res.once("end", () => {
            try {
              const text = Buffer.concat(chunks)
                .toString("utf8");

              resolve({
                status: res.statusCode ?? 0,

                body: text
                  ? JSON.parse(text)
                  : {},

                cookie:
                  res.headers["set-cookie"]?.[0],

                cors:
                  res.headers[
                    "access-control-allow-origin"
                  ],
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

  try {
    const initial = await call(
      "GET",

      "/api/state",

      undefined,

      {},

      false
    );

    assert.equal(initial.status, 401);
    assert.equal(initial.cors, undefined);

    const url = new URL(studio.launchUrl);

    const ticket = new URLSearchParams(
      url.hash.slice(1)
    ).get("boot");

    assert(
      ticket &&
        /^[A-Za-z0-9_-]{43}$/.test(ticket)
    );

    const foreign = await call(
      "POST",

      "/api/bootstrap",

      { boot: ticket },

      { Origin: "https://invalid.example" },

      false
    );

    assert.equal(foreign.status, 403);
    assert.equal(foreign.cors, undefined);

    const boot = await call(
      "POST",

      "/api/bootstrap",

      { boot: ticket },

      {},

      false
    );

    if (stale) {
      assert.equal(boot.status, 409);

      assert.equal(
        boot.body.error,

        "STUDIO_COMPANION_PROJECT_CHANGED"
      );

      assert.equal(boot.cookie, undefined);

      const replay = await call(
        "POST",

        "/api/bootstrap",

        { boot: ticket },

        {},

        false
      );

      assert.equal(replay.status, 401);

      return {
        staleRejected: true,

        authenticated: false,
      };
    }

    assert.equal(boot.status, 200);
    assert.equal(boot.body.authenticated, true);

    assert(
      boot.cookie &&
        boot.cookie.includes("HttpOnly") &&
        boot.cookie.includes("SameSite=Strict")
    );

    cookie = boot.cookie.split(";")[0]!;
    csrf = boot.body.csrf;

    assert.match(csrf, /^[A-Za-z0-9_-]{43}$/);

    const replay = await call(
      "POST",

      "/api/bootstrap",

      { boot: ticket }
    );

    assert.equal(replay.status, 401);

    for (const headers of [
      { Host: "localhost:" + studio.port },

      { Origin: "https://invalid.example" },

      { "Sec-Fetch-Site": "cross-site" },

      { "X-VeriBoard-Token": "x".repeat(43) },
    ]) {
      const denied = await call(
        "GET",

        "/api/state",

        undefined,

        headers as Record<string, string>
      );

      assert.equal(denied.status, 403);
      assert.equal(denied.cors, undefined);
    }

    const state = await call(
      "GET",

      "/api/state"
    );

    assert.equal(state.status, 200);

    assert.equal(
      state.body.companion.mode,

      "SAVED_PROJECT_READ_ONLY"
    );

    assert.equal(
      state.body.companion.mutationAllowed,

      false
    );

    assert.equal(
      state.body.companion.externalModelCallsAllowed,

      false
    );

    assert.equal(state.body.projects.length, 1);

    const project = state.body.projects[0];

    assert.equal(
      project.manifestPath,

      binding.manifestPath
    );

    assert.equal(
      project.treeSha256,

      binding.treeSha256
    );

    assert.equal(
      state.body.companion.projectId,

      project.projectId
    );

    const id = project.projectId;

    const prohibited: Array<
      [string, string, Data]
    > = [
      [
        "POST",
        "/api/projects",
        { path: binding.manifestPath },
      ],

      [
        "POST",
        "/api/projects/sample",
        { sample: "B02" },
      ],

      [
        "POST",
        "/api/manufacturing",
        { path: binding.manifestPath },
      ],

      [
        "DELETE",
        "/api/projects/" + id,
        {},
      ],

      [
        "PUT",
        "/api/models/A",
        {},
      ],

      [
        "DELETE",
        "/api/models",
        {},
      ],

      [
        "POST",
        "/api/jobs",
        { command: "repair", projectId: id },
      ],

      [
        "POST",
        "/api/jobs",
        { command: "migrate", projectId: id },
      ],

      [
        "POST",
        "/api/jobs",
        { command: "create", spec: "test" },
      ],

      [
        "POST",
        "/api/jobs",
        {
          command: "connection-test",
          slot: "A",
        },
      ],

      [
        "POST",
        "/api/jobs",
        {
          command: "audit",
          projectId: id,
          mode: "single",
        },
      ],

      [
        "POST",
        "/api/jobs",
        {
          command: "audit",
          projectId: id,
          mode: "dual",
        },
      ],

      [
        "POST",
        "/api/jobs",
        {
          command: "verify",
          projectId: "wrong-project",
        },
      ],

      [
        "POST",
        "/api/jobs/" + id + "/confirm",
        {},
      ],

      [
        "POST",
        "/api/jobs/" + id + "/reprice",
        {},
      ],
    ];

    for (const [method, path, body] of prohibited) {
      const denied = await call(method, path, body);

      assert.equal(
        denied.status,
        403,
        "P2_STUDIO_SCOPE_ESCAPE"
      );

      assert.equal(denied.cors, undefined);
    }

    const unchanged = await call(
      "GET",
      "/api/state"
    );

    assert.equal(unchanged.body.jobs.length, 0);
    assert.equal(unchanged.body.projects.length, 1);

    if (!bin) {
      return {
        authenticated: true,
        deniedRequests: prohibited.length,
        realAuditExecuted: false,
      };
    }

    const submitted = await call(
      "POST",
      "/api/jobs",
      {
        command: "audit",
        projectId: id,
        mode: "off",
      }
    );

    assert.equal(submitted.status, 202);

    const jobId = submitted.body.jobId;

    assert.match(
      jobId,
      /^[a-f0-9-]{36}$/
    );

    const deadline = Date.now() + 300_000;

    for (;;) {
      assert(
        Date.now() < deadline,
        "P2_STUDIO_AUDIT_TIMEOUT"
      );

      const reply = await call(
        "GET",
        "/api/jobs/" + jobId
      );

      assert.equal(reply.status, 200);

      const job = reply.body;

      if (job.state === "RUNNING") {
        await delay(500);
        continue;
      }

      assert.equal(
        job.state,
        "COMPLETED",
        "P2_STUDIO_AUDIT_FAILED"
      );

      const result = job.result;

      assert.equal(result.status, "PASS");
      assert.equal(result.support?.level, "L4");

      assert.equal(
        result.originalTreeSha256,
        binding.treeSha256
      );

      assert.equal(result.originalChangedBytes, 0);

      assert.equal(
        result.modelParticipation,
        "NONE"
      );

      assert(
        Object.hasOwn(result, "modelCalls") &&
          typeof result.modelCalls === "number" &&
          Number.isSafeInteger(result.modelCalls) &&
          result.modelCalls === 0,
        "P2_STUDIO_MODEL_CALLS_UNMEASURED"
      );

      assert(
        Object.hasOwn(result, "externalModelCalls") &&
          typeof result.externalModelCalls === "number" &&
          Number.isSafeInteger(result.externalModelCalls) &&
          result.externalModelCalls === 0,
        "P2_STUDIO_EXTERNAL_CALLS_UNMEASURED"
      );

      assert.equal(result.hardwareRelease, "HOLD");

      assert.equal(job.confirmation, null);

      assert.equal(
        scanTree(
          resolveProject(binding.manifestPath).directory
        ).treeSha256,
        binding.treeSha256
      );

      return {
        authenticated: true,
        deniedRequests: prohibited.length,
        realAuditExecuted: true,
        status: result.status,
        support: result.support.level,
        modelParticipation: result.modelParticipation,
        originalChangedBytes: result.originalChangedBytes,
        modelCalls: result.modelCalls,

        externalModelCalls: result.externalModelCalls,

        originalTreeSha256:
          result.originalTreeSha256,

        reportedOpenedSessions:
          result.openedHeadlessSessions ?? null,

        reportedClosedSessions:
          result.confirmedClosedSessions ?? null,
      };
    }
  } finally {
    cookie = "";
    csrf = "";

    await studio.close();
  }
}

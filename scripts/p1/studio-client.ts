import assert from "node:assert/strict";

import {
  setTimeout as sleep,
} from "node:timers/promises";

import type {
  StudioServer,
} from "../../apps/studio/src/index.ts";

type Json = Record<string, any>;

export async function studioClient(
  server: StudioServer
) {
  const origin = server.origin;

  const boot = new URLSearchParams(
    new URL(server.launchUrl).hash.slice(1)
  ).get("boot");

  assert(boot);

  const response = await fetch(
    origin + "/api/bootstrap",

    {
      method: "POST",

      redirect: "error",

      headers: {
        Origin: origin,

        "Content-Type": "application/json",
      },

      body: JSON.stringify({ boot }),

      signal: AbortSignal.timeout(15_000),
    }
  );

  assert.equal(response.status, 200);

  const cookie = response.headers
    .get("set-cookie")
    ?.split(";")[0];

  const auth = await response.json() as Json;

  assert(
    cookie &&
      typeof auth.csrf === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(auth.csrf)
  );

  const sessionCookie = cookie;

  const csrf = auth.csrf as string;

  async function call(
    path: string,

    body?: unknown,

    authenticated = true
  ) {
    assert(
      /^\/api\/[a-z0-9/-]+$/i.test(path)
    );

    const write = body !== undefined;

    const r = await fetch(
      origin + path,

      {
        method: write ? "POST" : "GET",

        redirect: "error",

        headers: {
          ...(authenticated
            ? {
                Cookie: sessionCookie,

                "X-VeriBoard-Token": csrf,
              }
            : {}),

          ...(write
            ? {
                Origin: origin,

                "Content-Type": "application/json",
              }
            : {}),
        },

        ...(write
          ? { body: JSON.stringify(body) }
          : {}),

        signal: AbortSignal.timeout(30_000),
      }
    );

    const text = await r.text();

    const json = r.headers
      .get("content-type")
      ?.startsWith("application/json")

      ? JSON.parse(text) as Json

      : {};

    return {
      status: r.status,

      text,

      json,

      headers: r.headers,
    };
  }

  async function wait(
    id: string,

    budgetMs = 1_800_000
  ): Promise<Json> {
    const end = Date.now() + budgetMs;

    while (Date.now() < end) {
      const result = await call(
        "/api/jobs/" + id
      );

      assert.equal(result.status, 200);

      if (result.json.state !== "RUNNING") {
        return result.json;
      }

      await sleep(100);
    }

    throw new Error(
      "P1_STUDIO_JOB_TIMEOUT"
    );
  }

  async function submit(
    body: Json
  ): Promise<Json> {
    const started = await call(
      "/api/jobs",

      body
    );

    assert.equal(
      started.status,

      202,

      String(started.json.error ?? "")
    );

    const job = await wait(
      started.json.jobId
    );

    assert.equal(
      job.state,

      "COMPLETED",

      String(job.error ?? "P1_JOB_FAILED")
    );

    return job;
  }

  return {
    call,

    wait,

    submit,
  };
}

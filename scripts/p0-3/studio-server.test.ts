import assert from "node:assert/strict";

import {
  test,

  type TestContext,
} from "node:test";

import {
  request,

  type IncomingHttpHeaders,
} from "node:http";

import {
  spawn,
} from "node:child_process";

import {
  randomBytes,
  randomUUID,
} from "node:crypto";

import {
  existsSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  setTimeout as sleep,
} from "node:timers/promises";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  startStudioServer,

  type StudioServer,

  type StudioService,
} from "../../apps/studio/src/index.ts";

import {
  engineeringService,
  engineeringResult,

  type EngineeringResult,
  type RepairOptions,
  type MigrationOptions,
} from "../../apps/engineering-service/src/index.ts";

import {
  scanTree,
  sha256,
  within,
} from "../../apps/project-workspace/src/tree.ts";

import {
  parseStudioArgs,
} from "../studio/run.ts";

import {
  SPEC,
  devPlan,

  mockServer,
  mockCompletion,
  sendJson,

  temporaryDirectory,
} from "./helpers.ts";

const HOST = "127.0.0.1";

const DEMO_DIGEST =
  "07c4e1eb082bd390277d165fd01d4807f98ca0a5cf7e92ab603693e800b3f670";

const OP_A = "op_" + "a".repeat(64);
const OP_B = "op_" + "b".repeat(64);

const ORIGINAL_PLAN = "1".repeat(64);
const RECALCULATED_PLAN = "2".repeat(64);

type Json = Record<string, any>;

interface Auth {
  cookie: string;
  csrf: string;
}

interface HttpResult {
  status: number;

  headers: IncomingHttpHeaders;

  bytes: Buffer;

  text: string;

  json: Json;
}

interface WireOptions {
  method?: string;

  body?: unknown;

  raw?: string | Buffer;

  auth?: Auth;

  headers?: Record<string, string | null>;

  chunked?: boolean;
}

async function wire(
  port: number,

  path: string,

  options: WireOptions = {}
): Promise<HttpResult> {
  const method = options.method ?? "GET";

  const body = options.raw !== undefined
    ? Buffer.from(options.raw)
    : options.body !== undefined
      ? Buffer.from(JSON.stringify(options.body))
      : undefined;

  const headers: Record<string, string> = {
    host: `${HOST}:${port}`,

    connection: "close",
  };

  if (method !== "GET") {
    headers.origin = `http://${HOST}:${port}`;

    headers["content-type"] = "application/json";
  }

  if (body) {
    if (options.chunked) {
      headers["transfer-encoding"] = "chunked";
    } else {
      headers["content-length"] = String(body.length);
    }
  }

  if (options.auth) {
    headers.cookie = options.auth.cookie;

    headers["x-veriboard-token"] =
      options.auth.csrf;
  }

  for (const [key, value] of Object.entries(
    options.headers ?? {}
  )) {
    if (value === null) {
      delete headers[key.toLowerCase()];
    } else {
      headers[key.toLowerCase()] = value;
    }
  }

  return new Promise<HttpResult>((resolve, reject) => {
    const req = request(
      {
        hostname: HOST,

        port,

        path,

        method,

        headers,

        agent: false,
      },

      (res) => {
        const chunks: Buffer[] = [];

        res.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
        });

        res.once("error", reject);

        res.once("end", () => {
          try {
            const bytes = Buffer.concat(chunks);

            const text = bytes.toString("utf8");

            const json =
              res.headers["content-type"]
                ?.startsWith("application/json")
                ? JSON.parse(text)
                : {};

            resolve({
              status: res.statusCode ?? 0,

              headers: res.headers,

              bytes,
              text,
              json,
            });
          } catch {
            reject(
              new Error("STUDIO_TEST_INVALID_RESPONSE")
            );
          }
        });
      }
    );

    req.setTimeout(
      15_000,

      () => req.destroy(
        new Error("STUDIO_TEST_HTTP_TIMEOUT")
      )
    );

    req.once("error", reject);

    if (body && options.chunked) {
      const half = Math.floor(body.length / 2);

      req.write(body.subarray(0, half));

      req.end(body.subarray(half));
    } else {
      req.end(body);
    }
  });
}

function bootValue(launchUrl: string): string {
  const value = new URLSearchParams(
    new URL(launchUrl).hash.slice(1)
  ).get("boot");

  assert(
    value &&
      /^[A-Za-z0-9_-]{43}$/.test(value),

    "BOOT_VALUE_INVALID"
  );

  return value;
}

async function bootstrap(
  port: number,

  launchUrl: string
): Promise<Auth> {
  const r = await wire(
    port,

    "/api/bootstrap",

    {
      method: "POST",

      body: {
        boot: bootValue(launchUrl),
      },
    }
  );

  assert.equal(r.status, 200);

  assert.equal(
    r.json.authenticated,
    true
  );

  const cookie = r.headers["set-cookie"]?.[0];

  assert(
    cookie &&
      /HttpOnly/i.test(cookie) &&
      /SameSite=Strict/i.test(cookie) &&
      /Path=\/api\//i.test(cookie),

    "STUDIO_COOKIE_ATTRIBUTES_INVALID"
  );

  assert(
    typeof r.json.csrf === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(r.json.csrf),

    "STUDIO_CSRF_INVALID"
  );

  return {
    cookie: cookie.split(";")[0]!,

    csrf: r.json.csrf,
  };
}

async function unavailable(): Promise<never> {
  throw new Error("UNEXPECTED_REAL_EDA_CALL");
}

function service(
  overrides: Partial<StudioService> = {}
): StudioService {
  return {
    doctor: unavailable,

    audit: unavailable,

    verify: unavailable,

    create: unavailable,

    repair: unavailable,

    migrate: unavailable,

    ...overrides,
  };
}

async function fixture(
  t: TestContext,

  injected: StudioService = service()
) {
  const temp = temporaryDirectory();

  const replayDir = join(
    temp.root,

    "empty-replay"
  );

  mkdirSync(replayDir);

  let server: StudioServer;

  try {
    server = await startStudioServer({
      port: 0,

      workDir: join(
        temp.root,

        "studio"
      ),

      replayDir,

      idleTimeoutMs: 0,

      service: injected,
    });
  } catch (error) {
    temp.dispose();

    throw error;
  }

  t.after(async () => {
    await server.close();

    temp.dispose();
  });

  const auth = await bootstrap(
    server.port,

    server.launchUrl
  );

  const api = (
    path: string,

    options: WireOptions = {}
  ) => wire(
    server.port,

    path,

    {
      auth,

      ...options,
    }
  );

  const post = (
    path: string,

    body: unknown
  ) => api(
    path,

    {
      method: "POST",

      body,
    }
  );

  async function register(
    name = "source"
  ) {
    const directory = join(
      temp.root,

      name
    );

    mkdirSync(directory);

    const file = join(
      directory,

      name + ".eprj3"
    );

    writeFileSync(
      file,

      '{"offlineTest":true}\n'
    );

    writeFileSync(
      join(directory, "board.epcb2"),

      "offline-test-board"
    );

    const r = await post(
      "/api/projects",

      { path: file }
    );

    assert.equal(r.status, 201);

    return r.json;
  }

  async function wait(
    id: string
  ): Promise<Json> {
    const until = Date.now() + 30_000;

    while (Date.now() < until) {
      const r = await api(
        "/api/jobs/" + id
      );

      assert.equal(r.status, 200);

      if (r.json.state !== "RUNNING") {
        assert.equal(
          r.json.state,

          "COMPLETED",

          String(
            r.json.error ?? "JOB_FAILED"
          )
        );

        return r.json;
      }

      await sleep(20);
    }

    throw new Error("STUDIO_JOB_TIMEOUT");
  }

  async function submit(
    body: Json
  ): Promise<Json> {
    const r = await post(
      "/api/jobs",

      body
    );

    assert.equal(r.status, 202);

    assert.equal(r.json.state, "RUNNING");

    return wait(r.json.jobId);
  }

  async function confirm(
    id: string,

    body: Json,

    action = "confirm"
  ): Promise<Json> {
    const r = await post(
      `/api/jobs/${id}/${action}`,

      body
    );

    assert.equal(
      r.status,

      202,

      String(r.json.error ?? "CONFIRM_FAILED")
    );

    return wait(r.json.jobId);
  }

  async function configure(
    endpoint: string,

    key?: string
  ): Promise<HttpResult> {
    return api(
      "/api/models/A",

      {
        method: "PUT",

        body: {
          config: {
            providerKind: "custom",

            endpoint,

            model: "studio-mock",

            timeoutMs: 5000,

            allowLoopback: true,
          },

          ...(key !== undefined
            ? { apiKey: key }
            : {}),
        },
      }
    );
  }

  return {
    temp,

    server,

    replayDir,

    auth,

    api,
    post,

    register,

    wait,
    submit,
    confirm,

    configure,
  };
}

function fakeMutationService() {
  const calls: Array<{
    action: "repair" | "migrate";

    options: MigrationOptions;
  }> = [];

  async function execute(
    action: "repair" | "migrate",

    options: MigrationOptions
  ): Promise<EngineeringResult> {
    calls.push({
      action,

      options: structuredClone(options),
    });

    const directory = (
      await import("node:path")
    ).dirname(options.project);

    const tree = scanTree(directory);

    const restricted =
      action === "migrate" &&
      options.selectedOpIds?.length === 1;

    const ids = restricted
      ? [OP_A]
      : [OP_A, OP_B];

    const planSha256 = restricted
      ? RECALCULATED_PLAN
      : ORIGINAL_PLAN;

    const common = {
      originalTreeSha256: tree.treeSha256,

      originalChangedBytes: 0,

      support: {
        level: "L4",

        autoMutationAllowed: true,
      },

      planSha256,

      plan: {
        planSha256,

        operations: ids.map(
          (opId, index) => ({
            opId,

            executable: true,

            reversible: true,

            targetRef: action === "repair"
              ? index === 0 ? "VBUS" : "3V3"
              : index === 0 ? "U1" : "R1",
          })
        ),
      },

      hardwareRelease: "HOLD",
    };

    if (options.dryRun !== false) {
      return engineeringResult(
        action,

        "DRY_RUN",

        {
          ...common,

          applied: false,

          dryRun: true,

          ...(action === "migrate"
            ? {
                migration: {
                  status: "MIGRATE",

                  quoteIsLive: false,

                  wholeOrder: {
                    cost: {
                      totalMicro: restricted
                        ? 370_430_400
                        : 271_384_200,
                    },
                  },
                },
              }
            : {}),
        }
      );
    }

    const remaining =
      action === "repair" &&
      options.selectedOpIds?.length === 1;

    return engineeringResult(
      action,

      "PASS",

      {
        ...common,

        applied: true,

        dryRun: false,

        operationStatus: "PASS",

        boardStatus: remaining
          ? "BLOCKED"
          : "PASS",

        wholeBoardPolicySatisfied:
          !remaining,

        remainingOperationCount:
          remaining ? 1 : 0,

        executedOpIds:
          options.selectedOpIds ?? ids,

        railWidthFindings: remaining
          ? [{
              net: "3V3",

              observedMinimumMil: 5.5,

              minimumMil: 10,
            }]
          : [],
      }
    );
  }

  return {
    calls,

    service: service({
      repair: (options: RepairOptions) =>
        execute("repair", options),

      migrate: (options: MigrationOptions) =>
        execute("migrate", options),
    }),
  };
}

function loadEnvelope(treeSha256: string) {
  return {
    schemaVersion: "electrical-envelope-v1",

    provenance: "user_confirmed",

    evidenceId: "studio-http-test",

    sourceTreeSha256: treeSha256,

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
}

test("H01 仅监听真实 IPv4 回环地址", async (t) => {
  const f = await fixture(t);

  assert.equal(f.server.host, HOST);

  assert(
    f.server.port > 0 &&
      f.server.port <= 65535
  );

  assert.equal(
    f.server.origin,

    `http://${HOST}:${f.server.port}`
  );

  const launch = new URL(
    f.server.launchUrl
  );

  assert.equal(launch.hostname, HOST);

  assert.equal(launch.search, "");

  assert.equal(launch.pathname, "/");

  assert.equal(
    Buffer.from(
      bootValue(f.server.launchUrl),

      "base64url"
    ).length,

    32
  );

  const state = await f.api("/api/state");

  assert.equal(state.status, 200);

  assert.equal(
    state.json.schemaVersion,

    "studio-state-v1"
  );

  assert.equal(
    state.json.executionPolicy.maxConcurrentTasks,

    1
  );

  await assert.rejects(
    startStudioServer({
      port: 65536,
    }),

    /STUDIO_PORT_INVALID/
  );
});

test("H02 引导凭据只能交换一次", async (t) => {
  const f = await fixture(t);

  const second = await wire(
    f.server.port,

    "/api/bootstrap",

    {
      method: "POST",

      body: {
        boot: bootValue(f.server.launchUrl),
      },
    }
  );

  assert.equal(second.status, 401);

  assert.equal(
    second.json.error,

    "STUDIO_BOOTSTRAP_INVALID_OR_USED"
  );

  assert.equal(
    second.headers["set-cookie"],

    undefined
  );

  assert(
    !second.text.includes(
      bootValue(f.server.launchUrl)
    )
  );
});

test("H03 缺失 Cookie 或错误 Cookie 返回 401", async (t) => {
  const f = await fixture(t);

  const missing = await wire(
    f.server.port,

    "/api/state"
  );

  assert.equal(missing.status, 401);

  const wrong = await f.api(
    "/api/jobs",

    {
      headers: {
        cookie: "unknown=invalid",
      },
    }
  );

  assert.equal(wrong.status, 401);

  const duplicate = await f.api(
    "/api/state",

    {
      headers: {
        cookie:
          f.auth.cookie + "; " + f.auth.cookie,
      },
    }
  );

  assert.equal(duplicate.status, 401);
});

test("H04 Host Origin Fetch-Site 与跨域预检拒绝", async (t) => {
  const f = await fixture(t);

  const headers: Array<Record<string, string | null>> = [
    { host: "evil.example" },

    {
      host: `localhost:${f.server.port}`,
    },

    { origin: "https://evil.example" },

    { origin: "null" },

    { origin: null },

    { "sec-fetch-site": "cross-site" },

    { "sec-fetch-site": "same-site" },
  ];

  for (const patch of headers) {
    const r = await f.api(
      "/api/jobs",

      {
        method: "POST",

        body: { command: "doctor" },

        headers: patch,
      }
    );

    assert.equal(r.status, 403);

    assert.equal(
      r.headers["access-control-allow-origin"],

      undefined
    );
  }

  const preflight = await f.api(
    "/api/jobs",

    {
      method: "OPTIONS",

      headers: {
        origin: "https://evil.example",
      },
    }
  );

  assert.equal(preflight.status, 403);

  assert.equal(
    preflight.headers["access-control-allow-origin"],

    undefined
  );
});

test("H05 读写接口均校验 CSRF 令牌", async (t) => {
  const f = await fixture(t);

  for (const method of [
    "GET",
    "POST",
  ]) {
    const r = await f.api(
      "/api/jobs",

      {
        method,

        ...(method === "POST"
          ? {
              body: { command: "doctor" },
            }
          : {}),

        headers: {
          "x-veriboard-token": null,
        },
      }
    );

    assert.equal(r.status, 403);

    assert.equal(
      r.json.error,

      "STUDIO_CSRF_REQUIRED"
    );
  }
});

test("H06 严格 JSON、请求体上限与原型键拒绝", async (t) => {
  const f = await fixture(t);

  const nonJson = await f.api(
    "/api/jobs",

    {
      method: "POST",

      raw: "{}",

      headers: {
        "content-type": "text/plain",
      },
    }
  );

  assert.equal(nonJson.status, 415);

  for (const raw of [
    '{"command":"doctor","command":"audit"}',

    '{"command":"doctor","\\u0063ommand":"audit"}',

    '{"__proto__":{"x":1}}',

    '{"constructor":{"prototype":{"x":1}}}',

    '{"a":{"prototype":true}}',

    '{"command":',

    '[]',

    Buffer.from([0xc3, 0x28]),
  ]) {
    const r = await f.api(
      "/api/jobs",

      {
        method: "POST",

        raw,
      }
    );

    assert.equal(r.status, 400);
  }

  const large = Buffer.alloc(
    256 * 1024 + 1,

    0x20
  );

  for (const chunked of [false, true]) {
    const r = await f.api(
      "/api/jobs",

      {
        method: "POST",

        raw: large,

        chunked,
      }
    );

    assert.equal(r.status, 413);
  }

  assert.equal(
    ({} as Record<string, unknown>).x,

    undefined
  );
});

test("H07 主壳严格 CSP、真实 Demo 摘要与空权限报告沙箱", async (t) => {
  const f = await fixture(
    t,

    service({
      doctor: async () =>
        engineeringResult(
          "doctor",

          "READY",

          {
            engineReadiness: "CONNECTED",

            message:
              "<script>INERT_REPORT_TEXT</script>",
          }
        ),
    })
  );

  const home = await wire(
    f.server.port,

    "/"
  );

  assert.equal(home.status, 200);

  const policy = String(
    home.headers["content-security-policy"]
  );

  assert.match(policy, /default-src 'none'/);

  assert.match(policy, /script-src 'self'/);

  assert.match(policy, /connect-src 'self'/);

  assert.match(policy, /frame-ancestors 'none'/);

  assert.doesNotMatch(
    policy,

    /unsafe-inline|unsafe-eval/
  );

  assert.equal(
    home.headers["referrer-policy"],

    "no-referrer"
  );

  for (const path of [
    "/app.js",
    "/app.css",
  ]) {
    const asset = await wire(
      f.server.port,

      path
    );

    assert.equal(asset.status, 200);

    assert.equal(
      asset.headers["x-content-type-options"],

      "nosniff"
    );
  }

  const demo = await wire(
    f.server.port,

    "/demo"
  );

  assert.equal(
    demo.status,

    200,

    "H07_VERIFIED_P01_DEMO_REQUIRED"
  );

  assert.equal(
    sha256(demo.bytes),

    DEMO_DIGEST
  );

  const demoCsp = String(
    demo.headers["content-security-policy"]
  );

  assert.match(
    demoCsp,

    /sandbox allow-scripts/
  );

  assert.doesNotMatch(
    demoCsp,

    /allow-same-origin|allow-popups|allow-forms/
  );

  assert.match(
    demoCsp,

    /connect-src 'none'/
  );

  const job = await f.submit({
    command: "doctor",
  });

  const report = await f.api(
    `/api/jobs/${job.jobId}/report`
  );

  assert.equal(report.status, 200);

  const reportCsp = String(
    report.headers["content-security-policy"]
  );

  assert.match(reportCsp, /^sandbox;/);

  assert.match(reportCsp, /script-src 'none'/);

  assert.doesNotMatch(
    reportCsp,

    /allow-same-origin|allow-scripts/
  );

  assert(
    report.text.includes(
      "&lt;script&gt;INERT_REPORT_TEXT"
    )
  );

  assert(
    !report.text.includes(
      "<script>INERT_REPORT_TEXT"
    )
  );

  const anonymous = await wire(
    f.server.port,

    `/api/jobs/${job.jobId}/report`
  );

  assert.equal(anonymous.status, 401);
});

test("H08 拒绝二进制、脚本、裸路径及未登记工程", async (t) => {
  const f = await fixture(t);

  const p = await f.register();

  for (const body of [
    {
      command: "doctor",

      bin: "untrusted",
    },

    {
      command: "doctor",

      script: "untrusted",
    },

    {
      command: "audit",

      project: p.manifestPath,
    },

    {
      command: "audit",

      projectId: p.projectId,

      out: "unexpected",
    },

    {
      command: "repair",

      projectId: p.projectId,

      dryRun: false,
    },

    {
      command: "create",

      spec: SPEC,

      cacheDir: "unexpected",
    },

    {
      command: "create",

      spec: SPEC,

      bin: "unexpected",
    },
  ]) {
    const r = await f.post(
      "/api/jobs",

      body
    );

    assert.equal(r.status, 400);
  }

  const missing = await f.post(
    "/api/jobs",

    {
      command: "verify",

      projectId: randomUUID(),
    }
  );

  assert.equal(missing.status, 404);

  const traversal = await f.post(
    "/api/projects",

    {
      path: "../example.eprj3",
    }
  );

  assert.equal(traversal.status, 400);

  const arbitrary = await f.api(
    "/demo?path=unexpected"
  );

  assert.equal(arbitrary.status, 400);
});

test("H09 B02 B03 示例物理克隆及冻结母板零变化", async (t) => {
  const f = await fixture(t);

  for (const [sample, name] of [
    [
      "B02",

      "vb-3c-mother-b02-1797101412533-v0",
    ],

    [
      "B03",

      "vb-3c-mother-b03-1797101692686-v0",
    ],
  ] as const) {
    const mother = join(
      ROOT,

      "fixtures",
      "mothers-3c",
      "v1",

      name
    );

    const before = scanTree(mother);

    const r = await f.post(
      "/api/projects/sample",

      { sample }
    );

    assert.equal(r.status, 201);

    assert.equal(r.json.sample, true);

    assert(
      within(
        join(f.server.workDir, "samples"),

        r.json.directory
      )
    );

    assert.deepEqual(
      scanTree(r.json.directory),

      before
    );

    assert.equal(
      r.json.treeSha256,

      before.treeSha256
    );

    writeFileSync(
      join(
        r.json.directory,

        "offline-copy-marker.txt"
      ),

      "sample-only",

      { flag: "wx" }
    );

    assert.deepEqual(
      scanTree(mother),

      before
    );

    assert.notEqual(
      scanTree(r.json.directory).treeSha256,

      before.treeSha256
    );
  }

  const projects = await f.api(
    "/api/projects"
  );

  assert.equal(
    projects.json.projects.length,

    2
  );
});

test("H10 解除登记保留原工程并撤销待确认操作", async (t) => {
  const fake = fakeMutationService();

  const f = await fixture(
    t,

    fake.service
  );

  const p = await f.register();

  const before = scanTree(p.directory);

  const job = await f.submit({
    command: "repair",

    projectId: p.projectId,
  });

  assert.equal(job.confirmation, "REPAIR");

  const removed = await f.api(
    "/api/projects/" + p.projectId,

    {
      method: "DELETE",

      body: {},
    }
  );

  assert.equal(removed.status, 200);

  assert.equal(removed.json.deletedFiles, 0);

  assert.deepEqual(
    scanTree(p.directory),

    before
  );

  const confirmation = await f.post(
    `/api/jobs/${job.jobId}/confirm`,

    {
      projectId: p.projectId,

      planSha256: ORIGINAL_PLAN,

      selectedOpIds: [OP_A],
    }
  );

  assert.equal(confirmation.status, 409);

  assert.equal(
    confirmation.json.error,

    "STUDIO_CONFIRMATION_UNAVAILABLE"
  );

  assert.equal(fake.calls.length, 1);
});

test("H11 长任务互斥及模型连接测试并发拒绝", async (t) => {
  const entered = Promise.withResolvers<void>();

  const release = Promise.withResolvers<void>();

  let count = 0;

  const f = await fixture(
    t,

    service({
      doctor: async () => {
        count++;

        entered.resolve();

        await release.promise;

        return engineeringResult(
          "doctor",
          "READY"
        );
      },
    })
  );

  try {
    const started = await f.post(
      "/api/jobs",

      { command: "doctor" }
    );

    assert.equal(started.status, 202);

    await entered.promise;

    for (const body of [
      { command: "doctor" },

      {
        command: "connection-test",

        slot: "A",
      },
    ]) {
      const busy = await f.post(
        "/api/jobs",

        body
      );

      assert.equal(busy.status, 409);

      assert.equal(
        busy.json.error,

        "STUDIO_TASK_BUSY"
      );
    }

    assert.equal(count, 1);

    const state = await f.api(
      "/api/state"
    );

    assert.equal(state.json.busy, true);

    release.resolve();

    const complete = await f.wait(
      started.json.jobId
    );

    assert.equal(
      complete.result.status,

      "READY"
    );

    const final = await f.api(
      "/api/state"
    );

    assert.equal(final.json.busy, false);
  } finally {
    release.resolve();
  }
});

test("H12 API Key 配置、异常、任务与报告零明文泄露", async (t) => {
  const key = randomBytes(32)
    .toString("hex");

  const mock = await mockServer(
    (_req, res) => sendJson(
      res,

      mockCompletion({
        ok: true,

        echo: key,
      })
    )
  );

  t.after(() => mock.dispose());

  const f = await fixture(t);

  const configured = await f.configure(
    mock.endpoint,

    key
  );

  assert.equal(configured.status, 200);

  assert.equal(configured.json.hasKey, true);

  const preview = await f.submit({
    command: "connection-test",

    slot: "A",
  });

  const completed = await f.confirm(
    preview.jobId,

    {
      approvalSha256:
        preview.result.externalPreview.approvalSha256,
    }
  );

  assert.equal(
    completed.result.status,

    "EXECUTION_FAILED"
  );

  assert.equal(
    completed.result.error,

    "EXTERNAL_SECRET_ECHO_REJECTED"
  );

  const invalid = await f.api(
    "/api/models/A",

    {
      method: "PUT",

      body: {
        config: {
          providerKind: "custom",

          endpoint: mock.endpoint,

          model: key,

          allowLoopback: true,
        },

        apiKey: key,
      },
    }
  );

  assert.equal(invalid.status, 400);

  const responses = [
    configured.text,

    invalid.text,

    JSON.stringify(preview),

    JSON.stringify(completed),

    (await f.api("/api/models")).text,

    (await f.api("/api/state")).text,

    (await f.api("/api/jobs")).text,

    (
      await f.api(
        `/api/jobs/${completed.jobId}/report`
      )
    ).text,
  ];

  for (const response of responses) {
    assert(
      !response.includes(key),

      "STUDIO_SECRET_DISCLOSURE"
    );
  }

  assert.equal(mock.requests.length, 1);

  assert(
    mock.requests[0]!.authorizationPresent
  );

  assert(
    !mock.requests[0]!.body.includes(key)
  );
});

test("H13 模型连接预览、授权一次及清除撤销", async (t) => {
  const mock = await mockServer(
    (_req, res) => sendJson(
      res,

      mockCompletion(
        { ok: true },

        "actual-connection-model"
      )
    )
  );

  t.after(() => mock.dispose());

  const f = await fixture(t);

  const configured = await f.configure(
    mock.endpoint,

    randomBytes(24).toString("hex")
  );

  assert.equal(configured.status, 200);

  const preview = await f.submit({
    command: "connection-test",

    slot: "A",
  });

  assert.equal(mock.requests.length, 0);

  assert.equal(preview.result.modelCalls, 0);

  const approval = {
    approvalSha256:
      preview.result.externalPreview.approvalSha256,
  };

  const wrong = await f.post(
    `/api/jobs/${preview.jobId}/confirm`,

    {
      approvalSha256: "0".repeat(64),
    }
  );

  assert.equal(wrong.status, 409);

  assert.equal(mock.requests.length, 0);

  const done = await f.confirm(
    preview.jobId,

    approval
  );

  assert.equal(done.result.status, "PASS");

  assert.equal(
    done.result.modelIdentity.reportedModel,

    "actual-connection-model"
  );

  assert.equal(mock.requests.length, 1);

  assert.equal(
    sha256(mock.requests[0]!.body),

    preview.result.externalPreview.requests[0].bodySha256
  );

  const reused = await f.post(
    `/api/jobs/${preview.jobId}/confirm`,

    approval
  );

  assert.equal(reused.status, 409);

  const pending = await f.submit({
    command: "connection-test",

    slot: "A",
  });

  const cleared = await f.api(
    "/api/models",

    {
      method: "DELETE",

      body: {},
    }
  );

  assert.equal(cleared.status, 200);

  assert.equal(cleared.json.A, null);

  assert.equal(cleared.json.B, null);

  const revoked = await f.post(
    `/api/jobs/${pending.jobId}/confirm`,

    {
      approvalSha256:
        pending.result.externalPreview.approvalSha256,
    }
  );

  assert.equal(revoked.status, 409);

  assert.equal(mock.requests.length, 1);
});

test("H14 选择性修复绑定原工程、摘要及操作范围", async (t) => {
  const fake = fakeMutationService();

  const f = await fixture(t, fake.service);

  const a = await f.register("project-a");

  const b = await f.register("project-b");

  const preview = await f.submit({
    command: "repair",

    projectId: a.projectId,
  });

  assert.equal(preview.confirmation, "REPAIR");

  assert.equal(
    preview.result.plan.operations.length,

    2
  );

  const body = {
    projectId: a.projectId,

    planSha256: ORIGINAL_PLAN,

    selectedOpIds: [OP_A],
  };

  const path =
    `/api/jobs/${preview.jobId}/confirm`;

  for (const invalid of [
    {
      ...body,

      projectId: b.projectId,
    },

    {
      ...body,

      planSha256: "9".repeat(64),
    },

    {
      ...body,

      selectedOpIds: [
        "op_" + "f".repeat(64),
      ],
    },
  ]) {
    const rejected = await f.post(
      path,

      invalid
    );

    assert.equal(rejected.status, 409);
  }

  const injected = await f.post(
    path,

    {
      ...body,

      project: b.manifestPath,

      bin: "untrusted",
    }
  );

  assert.equal(injected.status, 400);

  assert.equal(fake.calls.length, 1);

  const applied = await f.confirm(
    preview.jobId,

    body
  );

  assert.equal(
    applied.result.operationStatus,

    "PASS"
  );

  assert.equal(
    applied.result.boardStatus,

    "BLOCKED"
  );

  assert.equal(
    applied.result.wholeBoardPolicySatisfied,

    false
  );

  assert.equal(
    applied.result.remainingOperationCount,

    1
  );

  assert.equal(
    applied.result.railWidthFindings[0].net,

    "3V3"
  );

  assert.equal(
    applied.result.originalChangedBytes,

    0
  );

  assert.equal(fake.calls.length, 2);

  const execution = fake.calls[1]!.options;

  assert.equal(
    execution.project,

    a.manifestPath
  );

  assert.equal(execution.dryRun, false);

  assert.equal(
    execution.planSha256,

    ORIGINAL_PLAN
  );

  assert.deepEqual(
    execution.selectedOpIds,

    [OP_A]
  );

  assert(
    within(
      join(f.server.workDir, "workspaces"),

      execution.out!
    )
  );

  assert.notEqual(
    execution.out,

    fake.calls[0]!.options.out
  );

  const fresh = await f.submit({
    command: "repair",

    projectId: a.projectId,
  });

  writeFileSync(
    join(a.directory, "board.epcb2"),

    "controlled-source-change"
  );

  const changed = await f.post(
    `/api/jobs/${fresh.jobId}/confirm`,

    body
  );

  assert.equal(changed.status, 409);

  assert.equal(
    changed.json.error,

    "STUDIO_PROJECT_CHANGED"
  );

  assert.equal(fake.calls.length, 3);
});

test("H15 迁移子集整单重算及新指纹二次确认", async (t) => {
  const fake = fakeMutationService();

  const f = await fixture(t, fake.service);

  const p = await f.register();

  const load = loadEnvelope(p.treeSha256);

  const request = {
    command: "migrate",

    projectId: p.projectId,

    batch: 5,

    outOfStock: ["C2891839"],

    envelope: load,
  };

  const bad = await f.post(
    "/api/jobs",

    {
      ...request,

      envelope: {
        ...load,

        sourceTreeSha256: "0".repeat(64),
      },
    }
  );

  assert.equal(bad.status, 400);

  assert.equal(fake.calls.length, 0);

  const preview = await f.submit(request);

  assert.equal(
    preview.result.migration.wholeOrder.cost.totalMicro,

    271_384_200
  );

  const selection = {
    projectId: p.projectId,

    planSha256: ORIGINAL_PLAN,

    selectedOpIds: [OP_A],
  };

  const direct = await f.post(
    `/api/jobs/${preview.jobId}/confirm`,

    selection
  );

  assert.equal(direct.status, 409);

  assert.equal(
    direct.json.error,

    "STUDIO_WHOLE_ORDER_REPLAN_REQUIRED"
  );

  const repriced = await f.confirm(
    preview.jobId,

    selection,

    "reprice"
  );

  assert.equal(
    repriced.result.planSha256,

    RECALCULATED_PLAN
  );

  assert.equal(
    repriced.result.requiresReconfirmation,

    true
  );

  assert.equal(
    repriced.result.migration.wholeOrder.cost.totalMicro,

    370_430_400
  );

  const stale = await f.post(
    `/api/jobs/${repriced.jobId}/confirm`,

    selection
  );

  assert.equal(stale.status, 409);

  const altered = await f.post(
    `/api/jobs/${repriced.jobId}/confirm`,

    {
      ...selection,

      planSha256: RECALCULATED_PLAN,

      batch: 1000,
    }
  );

  assert.equal(altered.status, 400);

  const applied = await f.confirm(
    repriced.jobId,

    {
      ...selection,

      planSha256: RECALCULATED_PLAN,
    }
  );

  assert.equal(
    applied.result.operationStatus,

    "PASS"
  );

  assert.equal(
    applied.result.hardwareRelease,

    "HOLD"
  );

  assert.equal(fake.calls.length, 3);

  for (const call of fake.calls) {
    assert.equal(call.options.batch, 5);

    assert.deepEqual(
      call.options.outOfStock,

      ["C2891839"]
    );

    assert.deepEqual(
      call.options.envelope,

      load
    );
  }

  assert.equal(
    fake.calls[1]!.options.dryRun,

    true
  );

  const execution = fake.calls[2]!.options;

  assert.equal(execution.dryRun, false);

  assert.equal(
    execution.planSha256,

    RECALCULATED_PLAN
  );

  assert.deepEqual(
    execution.selectedOpIds,

    [OP_A]
  );
});

test("H16 外部建板锁定需求、正文和 dryRun", async (t) => {
  const mock = await mockServer(
    (_req, res) => sendJson(
      res,

      mockCompletion(
        devPlan(),

        "studio-hardware-planner"
      )
    )
  );

  t.after(() => mock.dispose());

  const calls: Array<{
    dryRun: boolean | undefined;

    out: string | undefined;
  }> = [];

  const f = await fixture(
    t,

    service({
      create: async (options) => {
        assert.equal(options.dryRun, true);

        assert.equal(options.llm, "off");

        assert(options.external);

        calls.push({
          dryRun: options.dryRun,

          out: options.out,
        });

        return engineeringService.create(
          options
        );
      },
    })
  );

  const configured = await f.configure(
    mock.endpoint
  );

  assert.equal(configured.status, 200);

  const preview = await f.submit({
    command: "create",

    spec: SPEC,

    mode: "external",

    dryRun: true,
  });

  assert.equal(
    preview.result.status,

    "NEEDS_CLARIFICATION"
  );

  assert.equal(
    preview.result.requirementLocks.boardSize.widthMm,

    48
  );

  assert.equal(mock.requests.length, 0);

  assert.equal(
    existsSync(calls[0]!.out!),

    false
  );

  const confirmation = {
    approvalSha256:
      preview.result.externalPreview.approvalSha256,

    lockSha256:
      preview.result.lockSha256,
  };

  const path =
    `/api/jobs/${preview.jobId}/confirm`;

  for (const invalid of [
    {
      ...confirmation,

      lockSha256: "0".repeat(64),
    },

    {
      ...confirmation,

      approvalSha256: "0".repeat(64),
    },
  ]) {
    const r = await f.post(
      path,

      invalid
    );

    assert.equal(r.status, 409);
  }

  const escalation = await f.post(
    path,

    {
      ...confirmation,

      dryRun: false,
    }
  );

  assert.equal(escalation.status, 400);

  assert.equal(mock.requests.length, 0);

  const complete = await f.confirm(
    preview.jobId,

    confirmation
  );

  assert.equal(
    complete.result.status,

    "DRY_RUN"
  );

  assert.equal(
    complete.result.preflight.gates.length,

    11
  );

  assert.equal(
    complete.result.preflight.passed,

    true
  );

  assert.equal(complete.result.createdProjects, 0);

  assert.equal(complete.result.applied, false);

  assert.equal(complete.result.modelCalls, 1);

  assert.equal(
    complete.result.modelIdentity.reportedModel,

    "studio-hardware-planner"
  );

  assert.equal(mock.requests.length, 1);

  assert.equal(
    sha256(mock.requests[0]!.body),

    preview.result.externalPreview.requests[0].bodySha256
  );

  assert.equal(calls.length, 2);

  assert.equal(
    calls[0]!.out,

    calls[1]!.out
  );

  assert.equal(
    existsSync(calls[1]!.out!),

    false
  );

  const replay = await f.post(
    path,

    confirmation
  );

  assert.equal(replay.status, 409);

  assert.equal(mock.requests.length, 1);
});

test("H17 replay 需求锁确认、缓存缺失与零在线回退", async (t) => {
  const calls: string[] = [];

  const f = await fixture(
    t,

    service({
      create: async (options) => {
        assert.equal(options.llm, "replay");

        assert.equal(options.external, undefined);

        assert.equal(options.dryRun, true);

        assert(options.cacheDir);

        calls.push(options.cacheDir);

        return engineeringService.create(
          options
        );
      },
    })
  );

  const preview = await f.submit({
    command: "create",

    mode: "replay",

    spec: SPEC,

    dryRun: true,
  });

  assert.equal(preview.confirmation, "REPLAY");

  assert.equal(preview.result.modelCalls, 0);

  assert.equal(calls.length, 0);

  const wrong = await f.post(
    `/api/jobs/${preview.jobId}/confirm`,

    {
      lockSha256: "0".repeat(64),
    }
  );

  assert.equal(wrong.status, 409);

  assert.equal(calls.length, 0);

  const result = await f.confirm(
    preview.jobId,

    {
      lockSha256: preview.result.lockSha256,
    }
  );

  assert.equal(
    result.result.status,

    "CACHE_MISS"
  );

  assert.equal(result.result.exitCode, 10);

  assert.equal(result.result.replayOnly, true);

  assert.equal(result.result.createdProjects, 0);

  assert.equal(result.result.applied, false);

  assert.deepEqual(
    calls,

    [f.replayDir]
  );

  assert.equal(
    scanTree(f.replayDir).fileCount,

    0
  );
});

test("H18 close 停止新连接并等待活动工程任务收尾", async (t) => {
  const entered = Promise.withResolvers<void>();

  const release = Promise.withResolvers<void>();

  const events: string[] = [];

  const f = await fixture(
    t,

    service({
      doctor: async () => {
        events.push("entered");

        entered.resolve();

        await release.promise;

        events.push("cleanup-complete");

        return engineeringResult(
          "doctor",

          "READY"
        );
      },
    })
  );

  try {
    const started = await f.post(
      "/api/jobs",

      { command: "doctor" }
    );

    assert.equal(started.status, 202);

    await entered.promise;

    let closed = false;

    const closing = f.server.close()
      .then(() => {
        events.push("closed");

        closed = true;
      });

    await sleep(60);

    assert.equal(closed, false);

    const noNewRequests = await wire(
      f.server.port,

      "/api/state",

      { auth: f.auth }
    ).then(
      (r) => [401, 503].includes(r.status),

      () => true
    );

    assert.equal(noNewRequests, true);

    assert.deepEqual(events, ["entered"]);

    release.resolve();

    await closing;

    await f.server.closed;

    await f.server.close();

    assert.deepEqual(events, [
      "entered",

      "cleanup-complete",

      "closed",
    ]);
  } finally {
    release.resolve();
  }
});

async function launcher(
  t: TestContext,

  entry: "direct" | "cli"
): Promise<void> {
  const temp = temporaryDirectory();

  const env = { ...process.env };

  delete env.NODE_TEST_CONTEXT;

  const args = entry === "direct"
    ? [
        "scripts/studio/run.ts",

        "--port=0",
      ]
    : [
        "apps/cli/src/index.ts",

        "studio",

        "--port",
        "0",
      ];

  args.push(
    "--work-dir",

    join(temp.root, "studio with spaces"),

    "--idle-timeout-ms=2000",

    "--no-open",

    "--json"
  );

  const child = spawn(
    process.execPath,

    args,

    {
      cwd: ROOT,

      env,

      shell: false,

      windowsHide: true,

      stdio: [
        "ignore",

        "pipe",

        "pipe",
      ],
    }
  );

  let output = "";
  let errors = "";

  const ready = Promise.withResolvers<Json>();

  const exited = Promise.withResolvers<{
    code: number | null;

    signal: NodeJS.Signals | null;
  }>();

  let received = false;

  child.stdout.setEncoding("utf8");

  child.stderr.setEncoding("utf8");

  child.stdout.on("data", (chunk: string) => {
    output += chunk;

    if (
      output.length > 64 * 1024
    ) {
      ready.reject(
        new Error("STUDIO_LAUNCH_OUTPUT_LIMIT")
      );

      return;
    }

    const newline = output.indexOf("\n");

    if (!received && newline >= 0) {
      received = true;

      try {
        ready.resolve(
          JSON.parse(
            output.slice(0, newline)
          )
        );
      } catch {
        ready.reject(
          new Error("STUDIO_LAUNCH_BAD_JSON")
        );
      }
    }
  });

  child.stderr.on("data", (chunk: string) => {
    if (errors.length < 65_536) {
      errors += chunk;
    }
  });

  child.once("error", () => {
    ready.reject(
      new Error("STUDIO_LAUNCH_SPAWN_FAILED")
    );
  });

  child.once("close", (code, signal) => {
    if (!received) {
      ready.reject(
        new Error("STUDIO_LAUNCH_EARLY_EXIT")
      );
    }

    exited.resolve({ code, signal });
  });

  const timeout = setTimeout(() => {
    ready.reject(
      new Error("STUDIO_LAUNCH_TIMEOUT")
    );

    if (
      child.exitCode === null &&
      child.signalCode === null
    ) {
      child.kill("SIGKILL");
    }
  }, 30_000);

  t.after(async () => {
    clearTimeout(timeout);

    if (
      child.exitCode === null &&
      child.signalCode === null
    ) {
      child.kill("SIGKILL");
    }

    await exited.promise;

    temp.dispose();
  });

  const info = await ready.promise;

  assert.equal(
    info.schemaVersion,

    "studio-launch-v1"
  );

  assert.equal(info.status, "LISTENING");

  assert.equal(info.host, HOST);

  assert.equal(info.browserRequested, false);

  assert(
    Number.isSafeInteger(info.port) &&
      info.port > 0
  );

  const auth = await bootstrap(
    info.port,

    info.launchUrl
  );

  const state = await wire(
    info.port,

    "/api/state",

    { auth }
  );

  assert.equal(state.status, 200);

  assert.equal(
    state.json.schemaVersion,

    "studio-state-v1"
  );

  // Windows child.kill(SIGTERM) 是强制终止。
  // Windows 通过空闲退出验证完整关闭路径。
  if (process.platform !== "win32") {
    child.kill(
      entry === "direct"
        ? "SIGINT"
        : "SIGTERM"
    );
  }

  const outcome = await exited.promise;

  clearTimeout(timeout);

  assert.equal(outcome.code, 0);

  assert.equal(outcome.signal, null);

  assert.equal(
    output.trim().split(/\r?\n/).length,

    1,

    "STUDIO_LAUNCH_MULTIPLE_OUTPUT_LINES"
  );

  assert.equal(
    output.split("#boot=").length - 1,

    1,

    "STUDIO_LAUNCH_URL_REPEATED"
  );

  assert(
    !errors.includes("#boot=") &&
      !errors.includes(auth.csrf) &&
      !errors.includes(auth.cookie),

    "STUDIO_LAUNCH_CREDENTIAL_LEAK"
  );

  assert(
    !output.includes(auth.csrf) &&
      !output.includes(auth.cookie),

    "STUDIO_LAUNCH_SESSION_LEAK"
  );

  const remaining = scanTree(
    temp.root
  );

  assert.equal(
    remaining.fileCount,

    0,

    "STUDIO_LAUNCH_WROTE_UNEXPECTED_FILES"
  );
}

test("L01 独立启动器真实子进程启动与安全退出", async (t) => {
  await launcher(t, "direct");
});

test("L02 CLI studio 真实子进程启动与安全退出", async (t) => {
  await launcher(t, "cli");
});

test("L03 启动参数严格解析及危险选项拒绝", () => {
  const defaults = parseStudioArgs([]);

  assert.equal(defaults.port, 0);

  assert.equal(defaults.open, true);

  assert.equal(
    defaults.idleTimeoutMs,

    1_800_000
  );

  const valid = parseStudioArgs([
    "--port=65535",

    "--bin",
    "editor executable",

    "--work-dir=private work",

    "--idle-timeout-ms",
    "0",

    "--no-open",

    "--no-pause",

    "--json",
  ]);

  assert.equal(valid.port, 65535);

  assert.equal(valid.bin, "editor executable");

  assert.equal(valid.workDir, "private work");

  assert.equal(valid.open, false);

  assert.equal(valid.json, true);

  assert.equal(valid.idleTimeoutMs, 0);

  for (const invalid of [
    ["--port=-1"],

    ["--port=65536"],

    ["--port=1.2"],

    ["--port=1e3"],

    ["--port=00"],

    ["--port"],

    ["--port=1", "--port=2"],

    ["--idle-timeout-ms=-1"],

    ["--idle-timeout-ms=2147483648"],

    ["--no-open=false"],

    ["--json=true"],

    ["--bin"],

    ["--work-dir="],

    ["--host=0.0.0.0"],

    ["--bind=::"],

    ["--script=untrusted"],

    ["--api-key=forbidden"],

    ["--external-provider=custom"],

    ["unexpected-positional"],
  ]) {
    assert.throws(
      () => parseStudioArgs(invalid),

      /STUDIO_/
    );
  }
});

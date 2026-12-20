import {
  createServer,

  type IncomingMessage,

  type ServerResponse,
} from "node:http";

import {
  randomBytes,

  timingSafeEqual,
} from "node:crypto";

import {
  parseStrictExternalJson,
} from "../../runtime/external.ts";

import {
  checkedDirectory,

  checkedRegular,
} from "../../project-workspace/src/tree.ts";

import {
  check,

  exact,

  object,

  safeError,

  StudioError,

  type Data,
} from "./guard.ts";

import {
  ProjectRegistry,

  type ProjectSnapshotState,
} from "./projects.ts";

import {
  StudioJobs,

  type StudioService,
} from "./jobs.ts";

import {
  MAIN_CSP,
  REPORT_CSP,
  DEMO_CSP,

  staticAsset,

  verifiedDemo,

  renderReport,
} from "./assets.ts";

const HOST = "127.0.0.1";

const MAX_JSON_BYTES = 256 * 1024;

const BOOT_VALIDITY_MS = 300_000;

const DEFAULT_IDLE_MS = 30 * 60_000;

function companionMessage(
  state: ProjectSnapshotState
): string {
  if (state === "CONFIRMED") {
    return "已确认绑定源工程路径、身份与 SHA-256 摘要未发生变化。";
  }

  return "绑定的源工程已发生变化，当前只读快照已失效；请先在嘉立创EDA保存并重新启动伴侣重新确认工程路径与 SHA-256 摘要";
}

export interface CompanionProject {
  readonly manifestPath: string;

  readonly treeSha256: string;
}

export interface StudioServerOptions {
  port?: number;

  bin?: string;

  workDir?: string;

  idleTimeoutMs?: number;

  replayDir?: string;

  /**
   * 受信任的进程内测试注入。
   * 不通过 HTTP 暴露。
   */
  service?: StudioService;

  /**
   * 仅由受信任本地启动器提供。
   * HTTP 请求无法设置该参数。
   */
  companionProject?: CompanionProject;
}

export interface StudioServer {
  readonly host: "127.0.0.1";

  readonly port: number;

  readonly origin: string;

  readonly launchUrl: string;

  readonly workDir: string;

  readonly closed: Promise<void>;

  close(): Promise<void>;
}

function randomSecret(): Buffer {
  return randomBytes(32);
}

function encoded(value: Buffer): string {
  return value.toString("base64url");
}

function matches(
  actual: unknown,

  expected: Buffer
): boolean {
  if (
    typeof actual !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(actual)
  ) {
    return false;
  }

  const bytes = Buffer.from(
    actual,
    "base64url"
  );

  try {
    return (
      bytes.length === expected.length &&
      encoded(bytes) === actual &&
      timingSafeEqual(bytes, expected)
    );
  } finally {
    bytes.fill(0);
  }
}

function header(
  request: IncomingMessage,

  name: string
): string | undefined {
  const values: string[] = [];

  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    if (
      request.rawHeaders[i]!.toLowerCase() ===
        name.toLowerCase()
    ) {
      values.push(
        request.rawHeaders[i + 1]!
      );
    }
  }

  check(
    values.length <= 1,

    "STUDIO_DUPLICATE_HEADER"
  );

  return values[0];
}

function commonHeaders(
  response: ServerResponse
): void {
  response.setHeader(
    "Content-Security-Policy",

    MAIN_CSP
  );

  response.setHeader(
    "Cache-Control",

    "no-store, max-age=0"
  );

  response.setHeader(
    "Pragma",

    "no-cache"
  );

  response.setHeader(
    "X-Content-Type-Options",

    "nosniff"
  );

  response.setHeader(
    "Referrer-Policy",

    "no-referrer"
  );

  response.setHeader(
    "X-Frame-Options",

    "DENY"
  );

  response.setHeader(
    "Cross-Origin-Resource-Policy",

    "same-origin"
  );

  response.setHeader(
    "Cross-Origin-Opener-Policy",

    "same-origin"
  );

  response.setHeader(
    "Permissions-Policy",

    [
      "camera=()",

      "microphone=()",

      "geolocation=()",

      "usb=()",

      "serial=()",

      "hid=()",

      "payment=()",

      "display-capture=()",
    ].join(", ")
  );
}

function send(
  response: ServerResponse,

  status: number,

  type: string,

  input: string | Buffer
): void {
  if (
    response.destroyed ||
    response.writableEnded
  ) return;

  const body = typeof input === "string"
    ? Buffer.from(input, "utf8")
    : input;

  response.statusCode = status;

  response.setHeader("Content-Type", type);

  response.setHeader(
    "Content-Length",

    String(body.length)
  );

  response.end(body);
}

function json(
  response: ServerResponse,

  status: number,

  body: unknown
): void {
  send(
    response,

    status,

    "application/json; charset=utf-8",

    JSON.stringify(body)
  );
}

function sandbox(
  response: ServerResponse,

  csp: string
): void {
  response.removeHeader(
    "X-Frame-Options"
  );

  response.setHeader(
    "Content-Security-Policy",

    csp
  );
}

function readCookie(
  request: IncomingMessage,

  cookieName: string
): string | undefined {
  const value = header(
    request,
    "cookie"
  );

  if (!value) return undefined;

  const matches = value
    .split(";")
    .map((item) => item.trim())
    .filter(
      (item) =>
        item.startsWith(cookieName + "=")
    );

  check(
    matches.length <= 1,

    "STUDIO_SESSION_INVALID",

    401
  );

  return matches[0]?.slice(
    cookieName.length + 1
  );
}

function expectedJson(
  request: IncomingMessage
): void {
  const type = header(
    request,
    "content-type"
  );

  check(
    type &&
      /^application\/json(?:\s*;\s*charset\s*=\s*"?utf-8"?)?\s*$/i
        .test(type),

    "STUDIO_JSON_CONTENT_TYPE_REQUIRED",

    415
  );

  check(
    header(
      request,
      "content-encoding"
    ) === undefined,

    "STUDIO_CONTENT_ENCODING_REJECTED",

    415
  );

  const length = header(
    request,

    "content-length"
  );

  const transfer = header(
    request,

    "transfer-encoding"
  );

  check(
    !(length !== undefined && transfer !== undefined),

    "STUDIO_AMBIGUOUS_BODY_LENGTH"
  );

  if (transfer !== undefined) {
    check(
      transfer.toLowerCase() === "chunked",

      "STUDIO_TRANSFER_ENCODING_REJECTED"
    );
  }

  if (length !== undefined) {
    check(
      /^\d{1,12}$/.test(length),

      "STUDIO_BODY_LENGTH_INVALID"
    );

    check(
      Number(length) <= MAX_JSON_BYTES,

      "STUDIO_BODY_TOO_LARGE",

      413
    );
  }
}

function readBody(
  request: IncomingMessage
): Promise<Data> {
  expectedJson(request);

  return new Promise<Data>((resolve, reject) => {
    const chunks: Buffer[] = [];

    let size = 0;

    let settled = false;

    function cleanup(): void {
      request.off("data", onData);

      request.off("end", onEnd);

      request.off("aborted", onAbort);

      request.off("error", onAbort);
    }

    function finishError(
      error: StudioError
    ): void {
      if (settled) return;

      settled = true;

      cleanup();

      for (const chunk of chunks) {
        chunk.fill(0);
      }

      chunks.length = 0;

      request.on("error", () => {});

      request.resume();

      reject(error);
    }

    function onAbort(): void {
      finishError(
        new StudioError(
          400,

          "STUDIO_BODY_INCOMPLETE"
        )
      );
    }

    function onData(chunk: Buffer): void {
      if (settled) return;

      size += chunk.length;

      if (size > MAX_JSON_BYTES) {
        finishError(
          new StudioError(
            413,

            "STUDIO_BODY_TOO_LARGE"
          )
        );

        return;
      }

      chunks.push(Buffer.from(chunk));
    }

    function onEnd(): void {
      if (settled) return;

      settled = true;

      cleanup();

      const bytes = Buffer.concat(
        chunks,
        size
      );

      try {
        check(
          request.complete && size > 0,

          "STUDIO_BODY_INCOMPLETE"
        );

        const raw = new TextDecoder(
          "utf-8",

          {
            fatal: true,

            ignoreBOM: true,
          }
        ).decode(bytes);

        resolve(
          object(
            parseStrictExternalJson(raw)
          )
        );
      } catch {
        reject(
          new StudioError(
            400,

            "STUDIO_JSON_INVALID"
          )
        );
      } finally {
        bytes.fill(0);

        for (const chunk of chunks) {
          chunk.fill(0);
        }

        chunks.length = 0;
      }
    }

    request.on("data", onData);

    request.once("end", onEnd);

    request.once("aborted", onAbort);

    request.once("error", onAbort);
  });
}

export async function startStudioServer(
  options: StudioServerOptions = {}
): Promise<StudioServer> {
  const requestedPort = options.port ?? 0;

  check(
    Number.isSafeInteger(requestedPort) &&
      requestedPort >= 0 &&
      requestedPort <= 65535,

    "STUDIO_PORT_INVALID"
  );

  const idleTimeout =
    options.idleTimeoutMs ?? DEFAULT_IDLE_MS;

  check(
    Number.isSafeInteger(idleTimeout) &&
      idleTimeout >= 0 &&
      idleTimeout <= 2_147_483_647,

    "STUDIO_IDLE_TIMEOUT_INVALID"
  );

  const bin = options.bin === undefined
    ? undefined
    : checkedRegular(options.bin);

  const replayDir = options.replayDir === undefined
    ? undefined
    : checkedDirectory(options.replayDir);

  const registry = new ProjectRegistry(
    options.workDir
  );

  const jobs = new StudioJobs({
    registry,

    bin,

    service: options.service,

    replayDir,
  });

  const companion = options.companionProject === undefined
    ? undefined
    : Object.freeze({
        manifestPath:
          options.companionProject.manifestPath,

        treeSha256:
          options.companionProject.treeSha256,
      });

  if (companion) {
    check(
      typeof companion.manifestPath === "string" &&
        companion.manifestPath.length > 0 &&
        companion.manifestPath.length <= 4096 &&

        typeof companion.treeSha256 === "string" &&
        /^[a-f0-9]{64}$/.test(companion.treeSha256),

      "STUDIO_COMPANION_BINDING_INVALID"
    );
  }

  let companionProjectId: string | undefined;

  function companionView() {
    const registered =
      companionProjectId === undefined
        ? undefined
        : registry.list().find(
            (project) =>
              project.projectId ===
              companionProjectId
          );

    const probe =
      companionProjectId === undefined
        ? {
            snapshotState:
              "UNAVAILABLE" as const,

            currentTreeSha256: null,
          }
        : registry.probe(
            companionProjectId,

            companion!.treeSha256
          );

    return {
      mode: "SAVED_PROJECT_READ_ONLY",

      projectId:
        companionProjectId ?? null,

      projectName:
        registered?.name ?? "已绑定工程",

      treeSha256:
        companion!.treeSha256,

      currentTreeSha256:
        probe.currentTreeSha256,

      snapshotState:
        probe.snapshotState,

      checkedAtIso:
        new Date().toISOString(),

      message:
        companionMessage(
          probe.snapshotState
        ),

      externalModelCallsAllowed: false,

      mutationAllowed: false,

      userSessionInvocationAllowed: false,
    };
  }

  const boot = randomSecret();

  const session = randomSecret();

  const csrf = randomSecret();

  let bootAvailable = true;

  const bootExpires =
    Date.now() + BOOT_VALIDITY_MS;

  let authenticated = false;

  let closing = false;

  let lastAccess = Date.now();

  let actualHost = "";

  let origin = "";

  let cookieName = "";

  let idleTimer: NodeJS.Timeout | undefined;

  let resolveClosed!: () => void;

  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  function authenticate(
    request: IncomingMessage
  ): void {
    check(
      authenticated &&
        matches(
          readCookie(request, cookieName),

          session
        ),

      "STUDIO_SESSION_REQUIRED",

      401
    );

    // 回环 Cookie 不具备端口隔离。
    // 读取接口也必须拥有当前工作台独立令牌。
    check(
      matches(
        header(
          request,

          "x-veriboard-token"
        ),

        csrf
      ),

      "STUDIO_CSRF_REQUIRED",

      403
    );
  }

  async function route(
    request: IncomingMessage,

    response: ServerResponse
  ): Promise<void> {
    commonHeaders(response);

    check(
      !closing,

      "STUDIO_SHUTTING_DOWN",

      503
    );

    check(
      request.socket.remoteAddress === HOST,

      "STUDIO_REMOTE_ADDRESS_REJECTED",

      403
    );

    check(
      header(
        request,

        "host"
      ) === actualHost,

      "STUDIO_HOST_REJECTED",

      403
    );

    const method = request.method ?? "";

    const path = request.url ?? "";

    check(
      path.length <= 512 &&
        /^\/[A-Za-z0-9._/-]*$/.test(path) &&
        !path.includes("//") &&
        !path.split("/").some(
          (segment) =>
            segment === "." ||
            segment === ".."
        ),

      "STUDIO_PATH_REJECTED"
    );

    const requestOrigin = header(
      request,

      "origin"
    );

    if (requestOrigin !== undefined) {
      check(
        requestOrigin === origin,

        "STUDIO_ORIGIN_REJECTED",

        403
      );
    }

    check(
      ["GET", "POST", "PUT", "DELETE"]
        .includes(method),

      "STUDIO_METHOD_REJECTED",

      405
    );

    const write = method !== "GET";

    if (write) {
      check(
        requestOrigin === origin,

        "STUDIO_ORIGIN_REQUIRED",

        403
      );
    } else {
      check(
        header(request, "transfer-encoding") === undefined &&
          (
            header(request, "content-length") ??
            "0"
          ) === "0",

        "STUDIO_GET_BODY_REJECTED"
      );
    }

    if (method === "GET") {
      const asset = staticAsset(path);

      if (asset) {
        send(
          response,

          200,

          asset.mime,

          asset.bytes
        );

        return;
      }

      if (path === "/favicon.ico") {
        send(
          response,
          204,
          "image/x-icon",
          ""
        );

        return;
      }

      if (path === "/demo") {
        const demo = verifiedDemo();

        sandbox(
          response,

          DEMO_CSP
        );

        send(
          response,

          200,

          "text/html; charset=utf-8",

          demo
        );

        return;
      }
    }

    check(
      path.startsWith("/api/"),

      "STUDIO_ROUTE_NOT_FOUND",

      404
    );

    const fetchSite = header(
      request,

      "sec-fetch-site"
    );

    check(
      fetchSite === undefined ||
        fetchSite === "same-origin",

      "STUDIO_FETCH_SITE_REJECTED",

      403
    );

    if (
      path === "/api/bootstrap" &&
      method === "POST"
    ) {
      const body = exact(
        await readBody(request),

        ["boot"],

        ["boot"]
      );

      check(
        !closing &&
          bootAvailable &&
          Date.now() < bootExpires &&
          matches(body.boot, boot),

        "STUDIO_BOOTSTRAP_INVALID_OR_USED",

        401
      );

      // 交换前不 await，避免并发重复消费。
      bootAvailable = false;

      boot.fill(0);

      if (companion) {
        const registered = registry.register(
          companion.manifestPath
        );

        try {
          check(
            registered.manifestPath ===
              companion.manifestPath &&

              registered.treeSha256 ===
                companion.treeSha256,

            "STUDIO_COMPANION_PROJECT_CHANGED",

            409
          );

          registry.current(
            registered.projectId,

            companion.treeSha256
          );

          companionProjectId =
            registered.projectId;
        } catch (error) {
          registry.unregister(
            registered.projectId
          );

          throw error;
        }
      }

      authenticated = true;

      lastAccess = Date.now();

      response.setHeader(
        "Set-Cookie",

        [
          `${cookieName}=${encoded(session)}`,

          "Path=/api/",

          "HttpOnly",

          "SameSite=Strict",
        ].join("; ")
      );

      json(
        response,

        200,

        {
          authenticated: true,

          csrf: encoded(csrf),
        }
      );

      return;
    }

    authenticate(request);

    lastAccess = Date.now();

    if (method === "GET") {
      if (path === "/api/state") {
        const state = jobs.state();

        json(
          response,
          200,
          companion
            ? {
                ...state,

                companion:
                  companionView(),
              }
            : state
        );

        return;
      }

      if (path === "/api/projects") {
        json(
          response,

          200,

          {
            projects: registry.list(),
          }
        );

        return;
      }

      if (path === "/api/models") {
        json(
          response,

          200,

          jobs.models()
        );

        return;
      }

      if (path === "/api/jobs") {
        json(
          response,

          200,

          {
            jobs: jobs.list(),

            busy: jobs.busy,
          }
        );

        return;
      }

      const jobRoute =
        /^\/api\/jobs\/([a-f0-9-]+)(\/report)?$/
          .exec(path);

      if (jobRoute) {
        const job = jobs.get(
          jobRoute[1]!
        );

        if (jobRoute[2]) {
          const report = renderReport(job);

          sandbox(
            response,

            REPORT_CSP
          );

          send(
            response,

            200,

            "text/html; charset=utf-8",

            report
          );

          return;
        }

        json(
          response,
          200,
          job
        );

        return;
      }

      throw new StudioError(
        404,

        "STUDIO_ROUTE_NOT_FOUND"
      );
    }

    const body = await readBody(request);

    // 读取正文期间可能发生 close() 或另一任务入队。
    check(
      !closing,

      "STUDIO_SHUTTING_DOWN",

      503
    );

    authenticate(request);

    if (companion) {
      check(
        method === "POST" &&
          path === "/api/jobs" &&

          (
            body.command === "doctor" ||

            body.command === "audit" ||

            body.command === "verify"
          ),

        "STUDIO_COMPANION_READ_ONLY",

        403
      );

      if (body.command !== "doctor") {
        check(
          companionProjectId !== undefined &&

            body.projectId ===
              companionProjectId &&

            (
              body.mode === undefined ||

              (
                body.command === "audit" &&
                body.mode === "off"
              )
            ) &&

            body.reportJobId === undefined,

          "STUDIO_COMPANION_SCOPE_REJECTED",

          403
        );
      }
    }

    if (
      method === "POST" &&
      path === "/api/manufacturing"
    ) {
      jobs.requireIdle();

      exact(
        body,

        ["path"],

        ["path"]
      );

      const registered =
        jobs.manufacturing.register(
          body.path
        );

      json(
        response,

        201,

        registered
      );

      return;
    }

    if (
      method === "POST" &&
      path === "/api/projects"
    ) {
      jobs.requireIdle();

      exact(
        body,

        ["path"],

        ["path"]
      );

      const project = registry.register(
        body.path
      );

      json(
        response,

        201,

        project
      );

      return;
    }

    if (
      method === "POST" &&
      path === "/api/projects/sample"
    ) {
      jobs.requireIdle();

      exact(
        body,

        ["sample"],

        ["sample"]
      );

      const project = registry.cloneSample(
        body.sample
      );

      json(
        response,

        201,

        project
      );

      return;
    }

    const projectRoute =
      /^\/api\/projects\/([a-f0-9-]+)$/
        .exec(path);

    if (
      method === "DELETE" &&
      projectRoute
    ) {
      exact(body, []);

      jobs.invalidateProject(
        projectRoute[1]!
      );

      json(
        response,

        200,

        {
          unregistered: true,

          deletedFiles: 0,
        }
      );

      return;
    }

    const modelRoute =
      /^\/api\/models\/(A|B)$/
        .exec(path);

    if (
      method === "PUT" &&
      modelRoute
    ) {
      const description = jobs.configureModel(
        modelRoute[1] as "A" | "B",

        body
      );

      json(
        response,

        200,

        description
      );

      return;
    }

    if (
      method === "DELETE" &&
      (
        path === "/api/models" ||
        modelRoute
      )
    ) {
      exact(body, []);

      const models = jobs.clearModels(
        modelRoute
          ? modelRoute[1] as "A" | "B"
          : undefined
      );

      json(
        response,

        200,

        models
      );

      return;
    }

    if (
      method === "POST" &&
      path === "/api/jobs"
    ) {
      const job = jobs.submit(
        body,

        companion?.treeSha256
      );

      json(
        response,

        202,

        job
      );

      return;
    }

    const confirmation =
      /^\/api\/jobs\/([a-f0-9-]+)\/(confirm|reprice)$/
        .exec(path);

    if (
      method === "POST" &&
      confirmation
    ) {
      const job = jobs.continueJob(
        confirmation[1]!,

        confirmation[2] as "confirm" | "reprice",

        body
      );

      json(
        response,

        202,

        job
      );

      return;
    }

    throw new StudioError(
      404,

      "STUDIO_ROUTE_NOT_FOUND"
    );
  }

  const server = createServer(
    {
      maxHeaderSize: 16 * 1024,

      headersTimeout: 10_000,

      requestTimeout: 20_000,

      keepAliveTimeout: 5_000,

      connectionsCheckingInterval: 1_000,

      requireHostHeader: true,
    },

    (request, response) => {
      void route(request, response)
        .catch((error: unknown) => {
          const safe = safeError(error);

          if (
            response.destroyed ||
            response.writableEnded
          ) return;

          if (response.headersSent) {
            response.destroy();
            return;
          }

          commonHeaders(response);

          response.setHeader(
            "Connection",

            "close"
          );

          request.on("error", () => {});

          request.resume();

          json(
            response,

            safe.status,

            {
              error: safe.code,
            }
          );
        });
    }
  );

  server.maxConnections = 64;

  server.maxRequestsPerSocket = 128;

  server.setTimeout(
    30_000,

    (socket) => socket.destroy()
  );

  server.on(
    "checkContinue",

    (_request, response) => {
      commonHeaders(response);

      response.setHeader(
        "Connection",

        "close"
      );

      json(
        response,

        417,

        {
          error: "STUDIO_EXPECTATION_REJECTED",
        }
      );
    }
  );

  server.on(
    "checkExpectation",

    (_request, response) => {
      commonHeaders(response);

      response.setHeader(
        "Connection",

        "close"
      );

      json(
        response,

        417,

        {
          error: "STUDIO_EXPECTATION_REJECTED",
        }
      );
    }
  );

  server.on(
    "clientError",

    (_error, socket) => {
      if (socket.writable) {
        socket.end(
          "HTTP/1.1 400 Bad Request\r\n" +
          "Connection: close\r\n" +
          "Content-Length: 0\r\n\r\n"
        );
      } else {
        socket.destroy();
      }
    }
  );

  server.on(
    "upgrade",

    (_request, socket) => {
      socket.destroy();
    }
  );

  server.on(
    "connect",

    (_request, socket) => {
      socket.destroy();
    }
  );

  try {
    await new Promise<void>((resolve, reject) => {
      server.once(
        "error",
        reject
      );

      server.listen(
        {
          host: HOST,

          port: requestedPort,

          exclusive: true,
        },

        () => {
          server.off(
            "error",

            reject
          );

          resolve();
        }
      );
    });
  } catch {
    boot.fill(0);
    session.fill(0);
    csrf.fill(0);

    await jobs.close();

    throw new StudioError(
      500,

      "STUDIO_LISTEN_FAILED"
    );
  }

  const address = server.address();

  check(
    address &&
      typeof address !== "string" &&
      address.address === HOST,

    "STUDIO_LOOPBACK_BIND_FAILED",

    500
  );

  const port = address.port;

  actualHost = `${HOST}:${port}`;

  origin = `http://${actualHost}`;

  cookieName =
    "vb_studio_" +
    String(port) +
    "_" +
    randomBytes(8).toString("hex");

  const launchUrl =
    origin + "/#boot=" + encoded(boot);

  let shutdown: Promise<void> | undefined;

  function close(): Promise<void> {
    if (shutdown) return shutdown;

    closing = true;

    authenticated = false;

    bootAvailable = false;

    boot.fill(0);

    session.fill(0);

    csrf.fill(0);

    if (idleTimer) {
      clearInterval(idleTimer);
    }

    shutdown = (async () => {
      const stopped = new Promise<void>((resolve) => {
        server.close(() => resolve());

        server.closeIdleConnections();
      });

      try {
        // 保留已启动任务的清理路径。
        // 不直接销毁任何 EDA 会话。
        await jobs.close();
      } finally {
        server.closeAllConnections();

        await stopped;

        resolveClosed();
      }
    })();

    return shutdown;
  }

  server.on("error", () => {
    void close();
  });

  if (idleTimeout > 0) {
    idleTimer = setInterval(
      () => {
        if (jobs.busy) {
          lastAccess = Date.now();

          return;
        }

        if (
          Date.now() - lastAccess >= idleTimeout
        ) {
          void close();
        }
      },

      Math.min(
        10_000,

        Math.max(
          100,

          Math.floor(idleTimeout / 4)
        )
      )
    );

    idleTimer.unref();
  }

  return Object.freeze({
    host: HOST,

    port,

    origin,

    launchUrl,

    workDir: registry.workDir,

    closed,

    close,
  });
}

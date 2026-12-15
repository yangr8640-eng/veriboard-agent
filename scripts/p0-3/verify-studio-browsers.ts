#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  spawn,

  type ChildProcess,
} from "node:child_process";

import {
  randomBytes,

  randomUUID,
} from "node:crypto";

import {
  existsSync,

  readFileSync,

  readdirSync,

  realpathSync,

  statSync,
} from "node:fs";

import {
  basename,

  dirname,

  isAbsolute,

  join,

  relative,

  resolve,
} from "node:path";

import {
  setTimeout as sleep,
} from "node:timers/promises";

import {
  ROOT,

  isEntry,
} from "../p0-1/common.ts";

import {
  verifyFrozenBoundary,
} from "../p0-2/run.ts";

import {
  startStudioServer,

  type StudioServer,

  type StudioService,
} from "../../apps/studio/src/index.ts";

import {
  engineeringService,

  engineeringResult,

  type EngineeringResult,

  type ProjectOptions,

  type MigrationOptions,
} from "../../apps/engineering-service/src/index.ts";

import {
  auditWithExternal,
} from "../../apps/engineering-service/src/external-engineering.ts";

import {
  assertWritableLocation,

  checkedDirectory,

  resolveProject,

  samePath,

  scanTree,

  sha256,

  within,

  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

import {
  extractRequirementLocks,

  loadPlannerCatalogContext,

  planFromStructured,
} from "../../apps/runtime/planner.ts";

import {
  SPEC,

  devPlan,

  mockCompletion,

  mockServer,

  sendJson,

  temporaryDirectory,
} from "./helpers.ts";

type Json = Record<string, any>;

type BrowserName = "chrome" | "edge";

const OP_A = "op_" + "a".repeat(64);

const OP_B = "op_" + "b".repeat(64);

const PLAN = "1".repeat(64);

const REPRICED = "2".repeat(64);

const DESKTOP = {
  width: 1440,

  height: 900,
};

const MOBILE = {
  width: 390,

  height: 844,
};

const VIEWS = [
  "home",

  "audit",

  "repair",

  "migrate",

  "create",

  "system",
] as const;

const CASES = [
  "B01_BOOTSTRAP",

  "B02_RESPONSIVE",

  "B03_AUDIT",

  "B04_REPAIR",

  "B05_MIGRATE",

  "B06_CREATE",

  "B07_MODELS",

  "B08_SANDBOX",
] as const;

function ensure(
  condition: unknown,

  code: string
): asserts condition {
  if (!condition) {
    throw new Error(code);
  }
}

function codeOf(error: unknown): string {
  const message = error instanceof Error
    ? error.message
    : "";

  return /^[A-Z][A-Z0-9_]{2,119}$/.test(message)
    ? message
    : "BROWSER_ACCEPTANCE_FAILURE";
}

function locateBrowser(
  name: BrowserName
): string {
  const configured = name === "chrome"
    ? process.env.VB_CHROME_BIN ??
      process.env.CHROME_BIN
    : process.env.VB_EDGE_BIN ??
      process.env.EDGE_BIN;

  const candidates = configured
    ? [configured]
    : name === "chrome"
      ? [
          "C:/Program Files/Google/Chrome/Application/chrome.exe",

          "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
        ]
      : [
          "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",

          "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
        ];

  for (const candidate of candidates) {
    if (
      !isAbsolute(candidate) ||
      !existsSync(candidate)
    ) continue;

    const file = realpathSync.native(candidate);

    if (!statSync(file).isFile()) continue;

    const executable = basename(file).toLowerCase();

    ensure(
      name === "chrome"
        ? executable === "chrome.exe"
        : executable === "msedge.exe",

      "BROWSER_EXECUTABLE_IDENTITY_INVALID"
    );

    return file;
  }

  throw new Error(
    name === "chrome"
      ? "CHROME_NOT_FOUND"
      : "EDGE_NOT_FOUND"
  );
}

function outputDirectory(
  requested?: string
): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-");

  const raw = requested ??
    join(
      ROOT,

      ".cache",

      "p0-3",

      "browser-evidence",

      stamp
    );

  ensure(
    !raw.split(/[\\/]+/).includes(".."),

    "BROWSER_OUTPUT_TRAVERSAL_REJECTED"
  );

  const target = assertWritableLocation(
    resolve(ROOT, raw)
  );

  const roots = [
    join(ROOT, ".cache"),

    join(ROOT, "dist"),
  ];

  ensure(
    roots.some(
      (root) =>
        within(root, target) &&
        !samePath(root, target)
    ),

    "BROWSER_OUTPUT_OUTSIDE_ALLOWED_ROOT"
  );

  const actual = checkedDirectory(
    target,

    true
  );

  ensure(
    readdirSync(actual).length === 0,

    "BROWSER_OUTPUT_NOT_EMPTY"
  );

  return actual;
}

class Cdp {
  #socket: WebSocket;

  #sequence = 0;

  #pending = new Map<
    number,

    {
      resolve: (value: Json) => void;

      reject: (error: Error) => void;

      timer: ReturnType<typeof setTimeout>;
    }
  >();

  onEvent: (
    method: string,

    params: Json,

    sessionId: string
  ) => void = () => {};

  constructor(socket: WebSocket) {
    this.#socket = socket;

    socket.addEventListener(
      "message",

      (event) => {
        let data: Json;

        try {
          data = JSON.parse(
            String(event.data)
          );
        } catch {
          this.#rejectAll(
            "CDP_INVALID_MESSAGE"
          );

          return;
        }

        if (typeof data.id === "number") {
          const pending =
            this.#pending.get(data.id);

          if (!pending) return;

          clearTimeout(pending.timer);

          this.#pending.delete(data.id);

          if (data.error) {
            pending.reject(
              new Error("CDP_COMMAND_REJECTED")
            );
          } else {
            pending.resolve(
              data.result ?? {}
            );
          }

          return;
        }

        if (typeof data.method === "string") {
          this.onEvent(
            data.method,

            data.params ?? {},

            data.sessionId ?? ""
          );
        }
      }
    );

    socket.addEventListener(
      "close",

      () => this.#rejectAll(
        "CDP_CONNECTION_CLOSED"
      )
    );

    socket.addEventListener(
      "error",

      () => this.#rejectAll(
        "CDP_CONNECTION_ERROR"
      )
    );
  }

  #rejectAll(code: string): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);

      pending.reject(new Error(code));
    }

    this.#pending.clear();
  }

  static async connect(
    url: string
  ): Promise<Cdp> {
    ensure(
      /^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-fA-F0-9-]+$/
        .test(url),

      "CDP_ENDPOINT_INVALID"
    );

    const socket = new WebSocket(url);

    const cdp = new Cdp(socket);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close();

        reject(
          new Error("CDP_CONNECT_TIMEOUT")
        );
      }, 15_000);

      socket.addEventListener(
        "open",

        () => {
          clearTimeout(timer);

          resolve();
        },

        { once: true }
      );

      socket.addEventListener(
        "error",

        () => {
          clearTimeout(timer);

          reject(
            new Error("CDP_CONNECT_FAILED")
          );
        },

        { once: true }
      );
    });

    return cdp;
  }

  call(
    method: string,

    params: Json = {},

    sessionId?: string,

    timeoutMs = 30_000
  ): Promise<Json> {
    const id = ++this.#sequence;

    return new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);

        reject(
          new Error("CDP_COMMAND_TIMEOUT")
        );
      }, timeoutMs);

      this.#pending.set(id, {
        resolve,

        reject,

        timer,
      });

      try {
        this.#socket.send(
          JSON.stringify({
            id,

            method,

            params,

            ...(sessionId
              ? { sessionId }
              : {}),
          })
        );
      } catch {
        clearTimeout(timer);

        this.#pending.delete(id);

        reject(
          new Error("CDP_SEND_FAILED")
        );
      }
    });
  }

  close(): void {
    this.#socket.close();

    this.#rejectAll(
      "CDP_CLIENT_CLOSED"
    );
  }
}

async function launchBrowser(
  executable: string,

  profile: string
) {
  const child = spawn(
    executable,

    [
      "--headless=new",

      "--remote-debugging-address=127.0.0.1",

      "--remote-debugging-port=0",

      "--user-data-dir=" + profile,

      "--no-first-run",

      "--no-default-browser-check",

      "--disable-extensions",

      "--disable-background-networking",

      "--disable-sync",

      "--disable-component-update",

      "--disable-default-apps",

      "--disable-domain-reliability",

      "--disable-quic",

      "--no-proxy-server",

      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",

      "--window-size=1440,900",

      "about:blank",
    ],

    {
      shell: false,

      windowsHide: true,

      stdio: "ignore",
    }
  );

  let failed = false;

  child.once("error", () => {
    failed = true;
  });

  const closed = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
  });

  const activePortFile = join(
    profile,

    "DevToolsActivePort"
  );

  const deadline = Date.now() + 40_000;

  try {
    while (Date.now() < deadline) {
      ensure(
        !failed &&
          child.exitCode === null &&
          child.signalCode === null,

        "BROWSER_EXITED_DURING_STARTUP"
      );

      if (existsSync(activePortFile)) {
        const lines = readFileSync(
          activePortFile,

          "utf8"
        ).trim().split(/\r?\n/);

        const port = Number(lines[0]);

        const path = lines[1];

        if (
          Number.isInteger(port) &&
          port > 0 &&
          port <= 65535 &&
          path &&
          /^\/devtools\/browser\/[a-fA-F0-9-]+$/
            .test(path)
        ) {
          const cdp = await Cdp.connect(
            `ws://127.0.0.1:${port}${path}`
          );

          return {
            child,

            closed,

            cdp,
          };
        }
      }

      await sleep(100);
    }

    throw new Error("BROWSER_START_TIMEOUT");
  } catch (error) {
    if (
      child.pid &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      child.kill();
    }

    await Promise.race([
      closed,

      sleep(3000),
    ]);

    throw error;
  }
}

async function stopBrowser(
  browser: {
    child: ChildProcess;

    closed: Promise<void>;

    cdp: Cdp;
  }
): Promise<void> {
  try {
    await browser.cdp.call(
      "Browser.close",

      {},

      undefined,

      5000
    ).catch(() => {});
  } finally {
    browser.cdp.close();
  }

  const exited = await Promise.race([
    browser.closed.then(() => true),

    sleep(8000).then(() => false),
  ]);

  if (
    !exited &&
    browser.child.exitCode === null &&
    browser.child.signalCode === null
  ) {
    // 仅终止本脚本创建的独立浏览器进程。
    browser.child.kill();

    const done = await Promise.race([
      browser.closed.then(() => true),

      sleep(5000).then(() => false),
    ]);

    ensure(done, "BROWSER_CLOSE_UNCONFIRMED");
  }
}

function allowedUrl(
  input: string,

  origin: string
): boolean {
  if (
    input === "about:blank" ||
    input.startsWith("data:")
  ) {
    return true;
  }

  try {
    const url = new URL(input);

    return (
      url.protocol === "http:" &&
      url.origin === origin &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

interface Monitor {
  requests: number;

  externalRequests: number;

  consoleErrors: number;

  pageExceptions: number;

  cspViolations: number;

  websocketRequests: number;

  monitorFailures: number;
}

class Page {
  readonly monitor: Monitor = {
    requests: 0,

    externalRequests: 0,

    consoleErrors: 0,

    pageExceptions: 0,

    cspViolations: 0,

    websocketRequests: 0,

    monitorFailures: 0,
  };

  #cdp: Cdp;

  #sid: string;

  #origin: string;

  #contexts = new Map<
    string,

    {
      sessionId: string;

      contextId: number;
    }
  >();

  #closing = false;

  constructor(
    cdp: Cdp,

    sid: string,

    origin: string
  ) {
    this.#cdp = cdp;

    this.#sid = sid;

    this.#origin = origin;

    cdp.onEvent = (
      method,

      params,

      sessionId
    ) => {
      if (this.#closing) return;

      if (method === "Target.attachedToTarget") {
        const childId = params.sessionId;

        void this.enable(
          childId,

          params.targetInfo?.type === "iframe" ||
            params.targetInfo?.type === "page"
        ).catch(() => {
          this.monitor.monitorFailures++;
        }).finally(() => {
          void cdp.call(
            "Runtime.runIfWaitingForDebugger",

            {},

            childId
          ).catch(() => {});
        });

        return;
      }

      if (method === "Network.requestWillBeSent") {
        this.monitor.requests++;

        if (
          !allowedUrl(
            String(params.request?.url ?? ""),

            this.#origin
          )
        ) {
          this.monitor.externalRequests++;
        }
      }

      if (method === "Network.webSocketCreated") {
        this.monitor.websocketRequests++;

        this.monitor.externalRequests++;
      }

      if (method === "Fetch.requestPaused") {
        const allowed = allowedUrl(
          String(params.request?.url ?? ""),

          this.#origin
        );

        if (!allowed) {
          this.monitor.externalRequests++;
        }

        void cdp.call(
          allowed
            ? "Fetch.continueRequest"
            : "Fetch.failRequest",

          {
            requestId: params.requestId,

            ...(!allowed
              ? { errorReason: "BlockedByClient" }
              : {}),
          },

          sessionId
        ).catch(() => {
          if (!this.#closing) {
            this.monitor.monitorFailures++;
          }
        });

        return;
      }

      if (method === "Runtime.exceptionThrown") {
        this.monitor.pageExceptions++;
      }

      if (
        method === "Runtime.consoleAPICalled" &&
        (
          params.type === "error" ||
          params.type === "assert"
        )
      ) {
        this.monitor.consoleErrors++;
      }

      if (
        method === "Log.entryAdded" &&
        params.entry?.level === "error"
      ) {
        this.monitor.consoleErrors++;

        if (
          /Content Security Policy|CSP|Refused to/i
            .test(String(params.entry?.text ?? ""))
        ) {
          this.monitor.cspViolations++;
        }
      }

      if (
        method === "Runtime.bindingCalled" &&
        params.name === "__vbCspViolation"
      ) {
        this.monitor.cspViolations++;
      }

      if (
        method === "Runtime.executionContextCreated" &&
        params.context?.auxData?.isDefault === true
      ) {
        const id = params.context.id;

        this.#contexts.set(
          sessionId + ":" + id,

          {
            sessionId,

            contextId: id,
          }
        );
      }

      if (method === "Runtime.executionContextDestroyed") {
        this.#contexts.delete(
          sessionId + ":" +
          String(params.executionContextId)
        );
      }

      if (method === "Runtime.executionContextsCleared") {
        for (const [key, context] of this.#contexts) {
          if (context.sessionId === sessionId) {
            this.#contexts.delete(key);
          }
        }
      }
    };
  }

  async enable(
    sid = this.#sid,

    document = true
  ): Promise<void> {
    for (const method of [
      "Runtime.enable",

      "Network.enable",

      "Log.enable",
    ]) {
      await this.#cdp.call(
        method,

        {},

        sid
      );
    }

    await this.#cdp.call(
      "Network.setCacheDisabled",

      { cacheDisabled: true },

      sid
    );

    await this.#cdp.call(
      "Fetch.enable",

      {
        patterns: [
          {
            urlPattern: "http://*",

            requestStage: "Request",
          },

          {
            urlPattern: "https://*",

            requestStage: "Request",
          },
        ],
      },

      sid
    );

    if (document) {
      await this.#cdp.call(
        "Page.enable",

        {},

        sid
      );

      await this.#cdp.call(
        "Runtime.addBinding",

        {
          name: "__vbCspViolation",
        },

        sid
      );

      await this.#cdp.call(
        "Page.addScriptToEvaluateOnNewDocument",

        {
          source: `
            document.addEventListener(
              "securitypolicyviolation",
              () => globalThis.__vbCspViolation("violation"),
              true
            );
          `,
        },

        sid
      );
    }

    await this.#cdp.call(
      "Target.setAutoAttach",

      {
        autoAttach: true,

        waitForDebuggerOnStart: true,

        flatten: true,
      },

      sid
    );
  }

  async navigate(url: string): Promise<void> {
    ensure(
      new URL(url).origin === this.#origin,

      "NAVIGATION_ORIGIN_INVALID"
    );

    const navigation = await this.#cdp.call(
      "Page.navigate",

      { url },

      this.#sid
    );

    ensure(
      !navigation.errorText,

      "STUDIO_NAVIGATION_FAILED"
    );
  }

  async evaluate<T = unknown>(
    expression: string
  ): Promise<T> {
    const answer = await this.#cdp.call(
      "Runtime.evaluate",

      {
        expression: `(() => {
          const q = s => document.querySelector(s);
          const qa = s => [...document.querySelectorAll(s)];

          const shown = s => {
            const e = q(s);

            return !!e &&
              e.getClientRects().length > 0 &&
              !e.closest("[hidden]");
          };

          const text = s =>
            q(s)?.textContent || "";

          const idle =
            !!q("#progress") &&
            q("#progress").hidden &&
            !q("#doctor")?.disabled;

          return (${expression});
        })()`,

        returnByValue: true,

        awaitPromise: true,

        userGesture: true,
      },

      this.#sid
    );

    ensure(
      !answer.exceptionDetails,

      "BROWSER_EVALUATION_FAILED"
    );

    return answer.result.value as T;
  }

  async wait(
    expression: string,

    code: string,

    timeout = 35_000
  ): Promise<void> {
    const deadline = Date.now() + timeout;

    while (Date.now() < deadline) {
      let matched = false;

      try {
        matched = await this.evaluate<boolean>(
          expression
        );
      } catch {
        // 页面导航时执行上下文可能短暂失效。
      }

      if (matched) return;

      await sleep(100);
    }

    throw new Error(code);
  }

  async click(selector: string): Promise<void> {
    const s = JSON.stringify(selector);

    await this.wait(
      `shown(${s}) && !q(${s}).matches(":disabled")`,

      "CONTROL_NOT_INTERACTIVE"
    );

    const point = await this.evaluate<{
      x: number;

      y: number;

      clickable: boolean;
    }>(`(() => {
      const e = q(${s});

      e.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: "instant"
      });

      const r = e.getBoundingClientRect();

      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;

      const actual = document.elementFromPoint(x, y);

      return {
        x,
        y,
        clickable: !!actual &&
          (actual === e || e.contains(actual))
      };
    })()`);

    ensure(
      point.clickable &&
        Number.isFinite(point.x) &&
        Number.isFinite(point.y),

      "CONTROL_OBSCURED"
    );

    for (const type of [
      "mousePressed",

      "mouseReleased",
    ]) {
      await this.#cdp.call(
        "Input.dispatchMouseEvent",

        {
          type,

          x: point.x,

          y: point.y,

          button: "left",

          buttons: type === "mousePressed" ? 1 : 0,

          clickCount: 1,
        },

        this.#sid
      );
    }
  }

  async fill(
    selector: string,

    value: string
  ): Promise<void> {
    const s = JSON.stringify(selector);

    await this.wait(
      `shown(${s}) && !q(${s}).disabled`,

      "INPUT_NOT_READY"
    );

    await this.evaluate(
      `(() => {
        const e = q(${s});

        e.value = ${JSON.stringify(value)};

        e.dispatchEvent(
          new Event("input", { bubbles: true })
        );

        e.dispatchEvent(
          new Event("change", { bubbles: true })
        );

        return true;
      })()`
    );
  }

  async secret(
    selector: string,

    key: string
  ): Promise<void> {
    const s = JSON.stringify(selector);

    await this.evaluate(
      `(() => {
        const e = q(${s});

        e.value = "";
        e.focus();

        return true;
      })()`
    );

    await this.#cdp.call(
      "Input.insertText",

      { text: key },

      this.#sid
    );
  }

  async viewport(
    width: number,

    height: number
  ): Promise<void> {
    await this.#cdp.call(
      "Emulation.setDeviceMetricsOverride",

      {
        width,

        height,

        screenWidth: width,

        screenHeight: height,

        deviceScaleFactor: 1,

        mobile: width === MOBILE.width,
      },

      this.#sid
    );

    await sleep(160);

    await this.wait(
      `innerWidth === ${width} &&
       innerHeight === ${height}`,

      "VIEWPORT_SIZE_MISMATCH"
    );
  }

  async screenshot(
    file: string,

    focus?: string
  ): Promise<{
    name: string;

    sha256: string;

    width: number;

    height: number;
  }> {
    if (focus) {
      await this.evaluate(
        `(() => {
          const element = q(${JSON.stringify(focus)});

          if (!element) return false;

          const top =
            element.getBoundingClientRect().top +
            scrollY - 24;

          scrollTo(0, Math.max(0, top));

          return true;
        })()`
      );
    } else {
      await this.evaluate(
        "(scrollTo(0, 0), true)"
      );
    }

    await sleep(180);

    const result = await this.#cdp.call(
      "Page.captureScreenshot",

      {
        format: "png",

        fromSurface: true,

        captureBeyondViewport: false,
      },

      this.#sid
    );

    const bytes = Buffer.from(
      result.data,

      "base64"
    );

    ensure(
      bytes.length > 4096 &&
        bytes.subarray(0, 8)
          .equals(
            Buffer.from(
              "89504e470d0a1a0a",

              "hex"
            )
          ),

      "SCREENSHOT_PNG_INVALID"
    );

    const width = bytes.readUInt32BE(16);

    const height = bytes.readUInt32BE(20);

    ensure(
      (
        width === DESKTOP.width &&
        height === DESKTOP.height
      ) ||
      (
        width === MOBILE.width &&
        height === MOBILE.height
      ),

      "SCREENSHOT_DIMENSIONS_INVALID"
    );

    writePrivate(file, bytes);

    return {
      name: basename(file),

      sha256: sha256(bytes),

      width,

      height,
    };
  }

  async frameReady(
    kind: "report" | "demo"
  ): Promise<void> {
    const deadline = Date.now() + 25_000;

    while (Date.now() < deadline) {
      for (const context of this.#contexts.values()) {
        try {
          const result = await this.#cdp.call(
            "Runtime.evaluate",

            {
              contextId: context.contextId,

              returnByValue: true,

              expression: `(() => {
                if (window === window.top) return false;

                const ready =
                  document.readyState === "complete" &&
                  globalThis.origin === "null";

                if (!ready || !document.body) {
                  return false;
                }

                return ${
                  kind === "report"
                    ? `location.href === "about:srcdoc" &&
                       document.body.innerText.includes(
                         "studio-readonly-report-v1"
                       )`
                    : `location.pathname === "/demo" &&
                       document.body.innerText.trim().length > 100`
                };
              })()`,
            },

            context.sessionId,

            3000
          );

          if (result.result?.value === true) {
            return;
          }
        } catch {
          // 已销毁的 Document 上下文不构成加载成功。
        }
      }

      await sleep(150);
    }

    throw new Error(
      kind === "demo"
        ? "DEMO_SANDBOX_DOCUMENT_NOT_READY"
        : "REPORT_SANDBOX_DOCUMENT_NOT_READY"
    );
  }

  verifyClean(): void {
    ensure(
      this.monitor.requests > 0,

      "NETWORK_MONITOR_INACTIVE"
    );

    for (const key of [
      "externalRequests",

      "consoleErrors",

      "pageExceptions",

      "cspViolations",

      "websocketRequests",

      "monitorFailures",
    ] as const) {
      ensure(
        this.monitor[key] === 0,

        "BROWSER_" +
          key.toUpperCase() +
          "_NONZERO"
      );
    }
  }

  finish(): void {
    this.#closing = true;
  }
}

async function controlledService() {
  const catalog =
    await loadPlannerCatalogContext();

  const locks = extractRequirementLocks(
    SPEC,

    catalog.admitted
  );

  const planned = await planFromStructured(
    devPlan(),

    {
      locks,

      projectName: "studio-browser-validation",

      excludedLcscIds: ["C82942"],
    }
  );

  ensure(
    planned.status === "FEASIBLE",

    "BROWSER_DEV_CONTRACT_INVALID"
  );

  const contract = planned.contract;

  const catalogDigest = catalog.catalogDigest;

  const semanticSha256 = sha256(
    "controlled-studio-browser-audit-v1"
  );

  const evidence = {
    localAudits: 0,

    verifications: 0,

    repairPreviews: 0,

    repairApplies: 0,

    migrationPreviews: 0,

    migrationReprices: 0,

    migrationApplies: 0,

    realPlannerDryRuns: 0,

    physicalRejections: 0,
  };

  const measured = (value: number) => ({
    state: "MEASURED",

    value,

    reason: null,
  });

  const native = {
    schDrc: measured(0),

    pcbDrc: measured(0),

    ratlines: measured(0),

    schWarningsIncluded: true,

    strictPcbPassed: true,

    complete: true,

    passed: true,
  };

  const support = {
    level: "L4",

    copperLayers: 2,

    autoMutationAllowed: true,

    coveredChecks: [
      "NATIVE_SCH_DRC",

      "NATIVE_PCB_DRC",

      "NATIVE_RATLINES",

      "E06_DECOUPLING_3D",

      "P09_CURRENT_CAPACITY",
    ],

    uncoveredAreas: [
      "HARDWARE_POWER_ON_NOT_TESTED",

      "MANUFACTURER_DFM_NOT_CERTIFIED",
    ],

    blockedReasons: [],
  };

  const rails = [
    {
      net: "VBUS",

      observedMinimumMil: 5.5,

      minimumMil: 10,
    },

    {
      net: "3V3",

      observedMinimumMil: 5.5,

      minimumMil: 10,
    },
  ];

  const findings = [{
    id: "controlled-width-finding",

    rule: "P09_CURRENT_CAPACITY",

    title: "受控测试样本：电源轨线宽低于策略下限",

    severity: "P1",

    affectedNets: ["VBUS", "3V3"],
  }];

  function source(options: ProjectOptions) {
    const location = resolveProject(
      options.project
    );

    return scanTree(location.directory);
  }

  async function localAudit(
    options: ProjectOptions
  ): Promise<EngineeringResult> {
    evidence.localAudits++;

    ensure(
      options.out,

      "CONTROLLED_AUDIT_OUTPUT_MISSING"
    );

    const root = checkedDirectory(
      join(
        options.out,

        "controlled-" + randomUUID()
      ),

      true
    );

    const reportFile = join(
      root,

      "engineering-report.json"
    );

    const tree = source(options);

    const result = engineeringResult(
      "audit",

      "BLOCKED",

      {
        message:
          "浏览器验收 · 受控工程回读与故障样本",

        originalTreeSha256: tree.treeSha256,

        originalChangedBytes: 0,

        semanticSha256,

        catalogDigest,

        workspaceRoot: root,

        reportFile,

        applied: false,

        modelRequested: "off",

        modelParticipation: "NONE",

        hardwareRelease: "HOLD",

        support,

        native,

        observed: {
          componentCount: 21,
        },

        binding: {
          connectivityVerified: true,

          geometryVerified: true,
        },

        findings,

        railWidthFindings: rails,

        decoupling: [{
          capDesignator: "C2",

          icDesignator: "U2",

          measured: true,

          distanceMm: 2.034056,

          limitMm: 2.35,

          passed: true,
        }],

        lifecycle: [{
          callbackSucceeded: true,

          closeConfirmed: true,
        }],

        sourceCheckpoints: [{
          identical: true,
        }],
      }
    );

    writePrivate(
      reportFile,

      JSON.stringify(result)
    );

    writePrivate(
      join(root, "observed-contract.json"),

      JSON.stringify(contract)
    );

    return result;
  }

  async function mutation(
    action: "repair" | "migrate",

    options: MigrationOptions
  ): Promise<EngineeringResult> {
    const tree = source(options);

    const migrate = action === "migrate";

    const subset =
      migrate &&
      options.selectedOpIds?.length === 1;

    const dryRun = options.dryRun !== false;

    const planSha256 = subset
      ? REPRICED
      : PLAN;

    if (migrate) {
      ensure(
        options.batch === 5 &&
          options.envelope?.continuousMa === 75 &&
          options.envelope.peakMa === 180 &&
          options.envelope.sourceTreeSha256 ===
            tree.treeSha256 &&
          options.outOfStock?.length === 1 &&
          options.outOfStock[0] === "C2891839",

        "MIGRATION_INPUT_BINDING_INVALID"
      );
    }

    const operations = [
      {
        opId: OP_A,

        kind: migrate
          ? "REPLACE_COMPONENT"
          : "UPDATE_TRACE_WIDTH",

        targetRef: migrate ? "U1" : "VBUS",

        ruleKey: migrate
          ? "S12_BOM_SUPPLY"
          : "P09_CURRENT_CAPACITY",

        rationale: migrate
          ? "受控样本：缺货稳压器跨封装替换"
          : "受控样本：VBUS 5.5 mil 低于 10 mil 下限",

        executable: true,

        reversible: true,

        atomicGroup: migrate
          ? "REGULATOR_REPLACEMENT"
          : null,

        payload: migrate
          ? {
              from: "C2891839",

              to: "C5446",
            }
          : {
              segmentIds: ["controlled-vbus-01"],
            },
      },

      {
        opId: OP_B,

        kind: migrate
          ? "REPLACE_COMPONENT"
          : "UPDATE_TRACE_WIDTH",

        targetRef: migrate ? "R1" : "3V3",

        ruleKey: migrate
          ? "S12_BOM_SUPPLY"
          : "P09_CURRENT_CAPACITY",

        rationale: migrate
          ? "受控样本：阻值及封装一致的整单优化"
          : "受控样本：3V3 5.5 mil 低于 10 mil 下限",

        executable: true,

        reversible: true,

        atomicGroup: null,

        payload: migrate
          ? {}
          : {
              segmentIds: ["controlled-3v3-01"],
            },
      },
    ];

    const base = {
      message: "浏览器验收 · 受控工程执行替身",

      originalTreeSha256: tree.treeSha256,

      originalChangedBytes: 0,

      support,

      native,

      hardwareRelease: "HOLD",

      planSha256,

      plan: {
        planSha256,

        operations: subset
          ? [operations[0]!]
          : operations,
      },

      ...(migrate
        ? {
            migration: {
              status: "MIGRATE",

              quoteIsLive: false,

              wholeOrder: {
                winnerLdo: "C5446",

                replacements: subset
                  ? { U1: "C5446" }
                  : { U1: "C5446", R1: "C23186" },

                cost: {
                  totalMicro: subset
                    ? 370_430_400
                    : 271_384_200,
                },
              },
            },
          }
        : {}),
    };

    if (dryRun) {
      if (migrate) {
        if (subset) {
          ensure(
            options.selectedOpIds?.[0] === OP_A,

            "MIGRATION_SUBSET_INVALID"
          );

          evidence.migrationReprices++;
        } else {
          evidence.migrationPreviews++;
        }
      } else {
        evidence.repairPreviews++;
      }

      return engineeringResult(
        action,

        "DRY_RUN",

        {
          ...base,

          dryRun: true,

          applied: false,
        }
      );
    }

    ensure(
      options.planSha256 === planSha256 &&
        options.selectedOpIds?.length === 1 &&
        options.selectedOpIds[0] === OP_A,

      "CONTROLLED_EXECUTION_SCOPE_INVALID"
    );

    if (migrate) {
      ensure(
        subset &&
          options.planSha256 === REPRICED,

        "MIGRATION_NEW_DIGEST_NOT_CONFIRMED"
      );

      evidence.migrationApplies++;
    } else {
      evidence.repairApplies++;
    }

    return engineeringResult(
      action,

      "PASS",

      {
        ...base,

        dryRun: false,

        applied: true,

        operationStatus: "PASS",

        boardStatus:
          migrate ? "PASS" : "BLOCKED",

        wholeBoardPolicySatisfied: migrate,

        remainingOperationCount:
          migrate ? 0 : 1,

        executedOpIds: [OP_A],

        railWidthFindings: migrate
          ? []
          : [rails[1]!],

        verification: {
          passed: true,

          scope: "CONTROLLED_UI_TEST_DOUBLE",

          native,

          executedOpIds: [OP_A],
        },
      }
    );
  }

  const service: StudioService = {
    doctor: async () =>
      engineeringResult(
        "doctor",

        "READY",

        {
          engineReadiness: "CONNECTED",

          engineReady: true,

          bridgeConnected: true,

          nodeVersion: process.versions.node,

          editorVersion:
            "Controlled browser test double",

          runMode: "HALF_OFFLINE",

          userGuiSessions: 0,

          cliHeadlessSessions: 0,

          unknownOriginSessions: 0,

          message:
            "浏览器验收使用受控引擎替身，未启动真实 EDA。",
        }
      ),

    audit: async (options) =>
      options.external
        ? auditWithExternal(
            options,

            () => localAudit(options)
          )
        : localAudit(options),

    verify: async (options) => {
      evidence.verifications++;

      return engineeringResult(
        "verify",

        "UNMEASURED",

        {
          message:
            "浏览器验收 · 三态原生证据负对照",

          originalTreeSha256:
            source(options).treeSha256,

          originalChangedBytes: 0,

          applied: false,

          support: {
            ...support,

            level: "L2",

            autoMutationAllowed: false,

            blockedReasons: [
              "NATIVE_MEASUREMENT_INCOMPLETE",
            ],
          },

          native: {
            schDrc: {
              state: "UNMEASURED",

              value: null,

              reason: "SCH_NOT_EXECUTED",
            },

            pcbDrc: {
              state: "FAILED",

              value: null,

              reason: "NATIVE_PCB_RESPONSE_INVALID",
            },

            ratlines: measured(0),

            complete: false,

            passed: false,

            strictPcbPassed: false,

            schWarningsIncluded: false,
          },

          hardwareRelease: "HOLD",
        }
      );
    },

    repair: (options) =>
      mutation("repair", options),

    migrate: (options) =>
      mutation("migrate", options),

    create: async (options) => {
      ensure(
        options.dryRun === true &&
          options.llm === "off" &&
          options.external,

        "REAL_EDA_CREATION_FORBIDDEN"
      );

      const result =
        await engineeringService.create(options);

      if (result.status === "DRY_RUN") {
        ensure(
          result.createdProjects === 0 &&
            result.applied === false,

          "UNEXPECTED_PRODUCT_CREATION"
        );

        evidence.realPlannerDryRuns++;
      }

      if (result.status === "REJECTED_INFEASIBLE") {
        ensure(
          result.modelCalls === 0 &&
            result.createdProjects === 0,

          "NUMERIC_REJECTION_SIDE_EFFECT"
        );

        evidence.physicalRejections++;
      }

      return result;
    },
  };

  return {
    service,

    evidence,
  };
}

async function verifyBrowser(
  name: BrowserName,

  executable: string,

  output: string
) {
  const profile = temporaryDirectory();

  const controlled = await controlledService();

  const keyA = randomBytes(32).toString("hex");

  const keyB = randomBytes(32).toString("hex");

  let mockFailures = 0;

  const mock = await mockServer(
    (req, res, body) => {
      try {
        const request = JSON.parse(
          body.toString("utf8")
        );

        const model = request.model;

        ensure(
          model === "critic-alpha" ||
            model === "critic-beta",

          "MODEL_UNEXPECTED"
        );

        const expectedKey =
          model === "critic-alpha"
            ? keyA
            : keyB;

        ensure(
          req.headers.authorization ===
            "Bearer " + expectedKey,

          "MOCK_AUTHORIZATION_INVALID"
        );

        ensure(
          req.url === "/v1/chat/completions" &&
            request.stream === false &&
            !body.includes(keyA) &&
            !body.includes(keyB),

          "MOCK_REQUEST_INVALID"
        );

        const prompt =
          request.messages?.[0]?.content;

        ensure(
          typeof prompt === "string",

          "MOCK_PROMPT_INVALID"
        );

        const reported = model === "critic-alpha"
          ? "mock-engine-alpha"
          : "mock-engine-beta";

        if (prompt.includes("INPUT_JSON:")) {
          sendJson(
            res,

            mockCompletion(
              devPlan(),

              reported
            )
          );

          return;
        }

        if (prompt.includes("CONTRACT_JSON:")) {
          sendJson(
            res,

            mockCompletion(
              {
                flaggedRules:
                  model === "critic-alpha"
                    ? ["P09_CURRENT_CAPACITY"]
                    : [],

                notes: [
                  model === "critic-alpha"
                    ? "受控审查 A：检查电源轨载流能力。"
                    : "受控审查 B：未提出相同规则。",
                ],
              },

              reported
            )
          );

          return;
        }

        ensure(
          prompt.includes('{"ok":true}'),

          "MOCK_PURPOSE_UNKNOWN"
        );

        sendJson(
          res,

          mockCompletion(
            { ok: true },

            reported
          )
        );
      } catch {
        mockFailures++;

        res.writeHead(400);

        res.end();
      }
    }
  );

  let studio: StudioServer | undefined;

  let browser:
    | Awaited<ReturnType<typeof launchBrowser>>
    | undefined;

  let page: Page | undefined;

  const shots: Json[] = [];

  const layouts: Json[] = [];

  const passed: string[] = [];

  const requests: Json[] = [];

  const workDir = join(
    ROOT,

    ".cache",

    "p0-3",

    "browser-work",

    name + "-" + randomUUID()
  );

  let stage = "STARTUP";

  let browserProduct = "";

  try {
    studio = await startStudioServer({
      port: 0,

      workDir,

      idleTimeoutMs: 0,

      service: controlled.service,
    });

    browser = await launchBrowser(
      executable,

      profile.root
    );

    const cdp = browser.cdp;

    const version = await cdp.call(
      "Browser.getVersion"
    );

    browserProduct = String(
      version.product ?? ""
    );

    ensure(
      browserProduct.length > 0,

      "BROWSER_VERSION_UNAVAILABLE"
    );

    const target = await cdp.call(
      "Target.createTarget",

      {
        url: "about:blank",
      }
    );

    const attached = await cdp.call(
      "Target.attachToTarget",

      {
        targetId: target.targetId,

        flatten: true,
      }
    );

    page = new Page(
      cdp,

      attached.sessionId,

      studio.origin
    );

    const p = page;

    await p.enable();

    await p.navigate(studio.launchUrl);

    await p.wait(
      `document.readyState === "complete" &&
       !!q("#studio")`,

      "STUDIO_DOCUMENT_NOT_READY"
    );

    await p.viewport(
      DESKTOP.width,

      DESKTOP.height
    );

    const record = (id: string) => {
      passed.push(id);

      console.error(
        `[${name}] PASS ${id}`
      );
    };

    async function shot(
      label: string,

      focus?: string
    ) {
      const file = join(
        output,

        name + "-" + label + ".png"
      );

      shots.push(
        await p.screenshot(file, focus)
      );
    }

    async function nav(
      view: string
    ) {
      await p.click("#nav-" + view);

      await p.wait(
        `shown("#view-${view}") &&
         q("#nav-${view}").getAttribute("aria-current") === "page"`,

        "NAVIGATION_FAILED"
      );
    }

    async function storageSafe() {
      const result = await p.evaluate<boolean>(
        `(() => {
          const keys = Object.keys(sessionStorage);

          if (
            location.hash !== "" ||
            location.search !== "" ||
            localStorage.length !== 0 ||
            keys.length !== 1 ||
            keys[0] !== "vb-studio-csrf"
          ) return false;

          const csrf = sessionStorage.getItem(
            "vb-studio-csrf"
          );

          if (
            !csrf ||
            !/^[A-Za-z0-9_-]{43}$/.test(csrf)
          ) return false;

          const visible = [
            document.body.textContent,
            document.documentElement.outerHTML,
            document.cookie,
            JSON.stringify(localStorage),
            JSON.stringify(sessionStorage),
            ...qa("input, textarea").map(e => e.value)
          ].join("\\n");

          return (
            !visible.includes(${JSON.stringify(keyA)}) &&
            !visible.includes(${JSON.stringify(keyB)}) &&
            document.cookie === ""
          );
        })()`
      );

      ensure(result, "BROWSER_CREDENTIAL_RESIDUE");
    }

    async function layout(
      view: string,

      size: typeof DESKTOP,

      capture = false
    ) {
      await p.viewport(
        size.width,

        size.height
      );

      await nav(view);

      const measured = await p.evaluate<Json>(
        `({
          width: innerWidth,
          height: innerHeight,
          rootWidth: document.documentElement.scrollWidth,
          bodyWidth: document.body.scrollWidth,
          viewVisible: shown("#view-${view}")
        })`
      );

      layouts.push({
        view,

        ...measured,
      });

      ensure(
        measured.viewVisible &&
          measured.width === size.width &&
          measured.height === size.height &&
          measured.rootWidth <= measured.width &&
          measured.bodyWidth <= measured.width,

        "BROWSER_HORIZONTAL_OVERFLOW"
      );

      if (capture) {
        await shot(
          "mobile-" + view
        );
      }
    }

    async function inspectLoadedMobile(
      view: string,

      label: string,

      focus: string
    ): Promise<void> {
      await p.viewport(
        MOBILE.width,

        MOBILE.height
      );

      const status = await p.evaluate<Json>(
        `({
          width: innerWidth,

          rootWidth:
            document.documentElement.scrollWidth,

          bodyWidth:
            document.body.scrollWidth,

          visible:
            shown("#view-${view}") &&
            shown(${JSON.stringify(focus)})
        })`
      );

      ensure(
        status.visible &&
          status.width === MOBILE.width &&
          status.rootWidth <= status.width &&
          status.bodyWidth <= status.width,

        "LOADED_MOBILE_HORIZONTAL_OVERFLOW"
      );

      await shot(
        "mobile-loaded-" + label,

        focus
      );

      await p.viewport(
        DESKTOP.width,

        DESKTOP.height
      );
    }

    async function previewBodies(
      prefix: string
    ): Promise<Array<{
      body: string;

      digest: string;
    }>> {
      const result = await p.evaluate<
        Array<{
          body: string;

          digest: string;
        }>
      >(
        `qa('pre[id^="${prefix}-body-"]').map(e => ({
          body: e.textContent,

          digest:
            e.parentElement
              .querySelector(".hash-line code")
              .textContent
        }))`
      );

      ensure(
        result.length > 0,

        "PREVIEW_BODY_MISSING"
      );

      for (const item of result) {
        ensure(
          sha256(item.body) === item.digest,

          "PREVIEW_RENDERED_DIGEST_MISMATCH"
        );
      }

      return result;
    }

    function verifySent(
      purpose: string,

      before: number,

      expected: Array<{
        body: string;

        digest: string;
      }>,

      expectedCount: number
    ) {
      const actual = mock.requests.slice(before);

      ensure(
        actual.length === expectedCount,

        "MODEL_REQUEST_COUNT_MISMATCH"
      );

      const remaining = [...expected];

      for (const request of actual) {
        const actualHash = sha256(request.body);

        const index = remaining.findIndex(
          item => item.digest === actualHash
        );

        ensure(
          index >= 0,

          "MODEL_REQUEST_DIGEST_MISMATCH"
        );

        const matched = remaining.splice(
          index,

          1
        )[0]!;

        ensure(
          request.body.equals(
            Buffer.from(matched.body, "utf8")
          ),

          "MODEL_REQUEST_BYTES_MISMATCH"
        );

        requests.push({
          purpose,

          bodySha256: actualHash,

          bodyBytes: request.body.length,

          previewByteExact: true,
        });
      }
    }

    async function configure(
      slot: "A" | "B"
    ) {
      const model = slot === "A"
        ? "critic-alpha"
        : "critic-beta";

      await p.fill(
        "#provider-" + slot,

        "custom"
      );

      await p.fill(
        "#endpoint-" + slot,

        mock.endpoint
      );

      await p.fill(
        "#model-id-" + slot,

        model
      );

      await p.click("#loopback-" + slot);

      await p.secret(
        "#key-" + slot,

        slot === "A" ? keyA : keyB
      );

      await p.click("#save-model-" + slot);

      await p.wait(
        `idle &&
         text("#model-status-${slot}").includes("${model}") &&
         q("#key-${slot}").value === ""`,

        "MODEL_CONFIGURATION_FAILED"
      );

      await storageSafe();
    }

    stage = "B01_BOOTSTRAP";

    await p.wait(
      `shown("#studio") &&
       idle &&
       text("#engine-status").includes("已连接")`,

      "STUDIO_BOOTSTRAP_NOT_READY"
    );

    await storageSafe();

    await shot("01-home");

    record(stage);

    stage = "B03_AUDIT";

    await p.click("#sample-b02");

    await p.wait(
      `idle &&
       !!q("#active-project").value &&
       text("#project-list").includes("b02")`,

      "B02_SAMPLE_NOT_REGISTERED"
    );

    await shot("02-project-center");

    await nav("audit");

    await p.click("#audit-local");

    await p.wait(
      `idle &&
       text("#support-level").includes("L4") &&
       qa("#audit-native [data-state='MEASURED']").length === 3 &&
       !q("#audit-dual").disabled`,

      "AUDIT_MEASURED_NOT_RENDERED"
    );

    ensure(
      await p.evaluate<boolean>(
        `qa("#audit-native .metric strong").length === 3 &&
         qa("#audit-native .metric strong")
           .every(e => e.textContent === "0") &&
         text("#audit-result").includes("0 B 已验证")`
      ),

      "AUDIT_MEASURED_ZERO_INVALID"
    );

    await shot(
      "03-audit",

      "#audit-result"
    );

    await p.click("#verify-local");

    await p.wait(
      `idle &&
       shown("#audit-native [data-state='UNMEASURED']") &&
       shown("#audit-native [data-state='FAILED']")`,

      "AUDIT_TRISTATE_NOT_RENDERED"
    );

    ensure(
      await p.evaluate<boolean>(
        `text("#audit-native [data-measurement='schDrc'] strong")
           === "未测量" &&
         text("#audit-native [data-measurement='pcbDrc'] strong")
           === "采集失败" &&
         text("#audit-native [data-measurement='ratlines'] strong")
           === "0"`
      ),

      "AUDIT_UNMEASURED_FABRICATED_ZERO"
    );

    await shot(
      "04-tristate",

      "#audit-native"
    );

    await inspectLoadedMobile(
      "audit",

      "tristate",

      "#audit-native"
    );

    await p.click("#audit-local");

    await p.wait(
      `idle &&
       qa("#audit-native [data-state='MEASURED']").length === 3 &&
       !q("#audit-dual").disabled`,

      "AUDIT_RELOAD_FAILED"
    );

    await nav("system");

    await configure("A");

    await configure("B");

    await shot(
      "05-models",

      "#model-slots"
    );

    await nav("audit");

    const beforeDual = mock.requests.length;

    ensure(
      beforeDual === 0,

      "NETWORK_BEFORE_FIRST_APPROVAL"
    );

    await p.click("#audit-dual");

    await p.wait(
      `idle &&
       shown("#audit-ack") &&
       !!q("#audit-body-0") &&
       !!q("#audit-body-1")`,

      "DUAL_PREVIEW_FAILED"
    );

    ensure(
      mock.requests.length === beforeDual,

      "DUAL_PREVIEW_SENT_NETWORK_REQUEST"
    );

    const dualBodies = await previewBodies("audit");

    ensure(
      dualBodies.length === 2,

      "DUAL_PREVIEW_COUNT_INVALID"
    );

    const [requestA, requestB] =
      dualBodies.map(
        item => JSON.parse(item.body)
      );

    ensure(
      requestA.model !== requestB.model &&
        JSON.stringify(requestA.messages) ===
          JSON.stringify(requestB.messages),

      "DUAL_BLIND_INPUT_MISMATCH"
    );

    await shot(
      "06-dual-preview",

      "#audit-external"
    );

    await p.click("#audit-ack");

    await p.click("#audit-confirm");

    await p.wait(
      `idle &&
       text("#audit-external").includes("DUAL_BLIND_AUDIT") &&
       text("#audit-external").includes("mock-engine-alpha") &&
       text("#audit-external").includes("mock-engine-beta") &&
       text("#audit-external").includes("accepted_via_vemre_proof")`,

      "DUAL_REVIEW_FAILED"
    );

    verifySent(
      "dual-audit",

      beforeDual,

      dualBodies,

      2
    );

    ensure(
      await p.evaluate<boolean>(
        `text("#audit-external").includes("BLOCKED")`
      ),

      "DUAL_REVIEW_OVERRULED_DETERMINISTIC_BLOCK"
    );

    await shot(
      "07-dual-review",

      "#audit-external"
    );

    await inspectLoadedMobile(
      "audit",

      "dual-review",

      "#audit-external"
    );

    record(stage);

    stage = "B04_REPAIR";

    await nav("repair");

    await p.click("#repair-preview");

    await p.wait(
      `idle &&
       qa("#repair-operations input[type=checkbox]").length === 2`,

      "REPAIR_PREVIEW_FAILED"
    );

    await p.click(
      '#repair-operations input[data-target="VBUS"]'
    );

    ensure(
      await p.evaluate<boolean>(
        `qa("#repair-operations input:checked").length === 1 &&
         q("#repair-operations input:checked")
           .dataset.target === "VBUS"`
      ),

      "REPAIR_SELECTION_INVALID"
    );

    await p.click("#repair-confirm");

    await p.wait(
      `idle &&
       shown("#repair-partial-warning") &&
       text("#repair-operation-status strong") === "PASS" &&
       text("#repair-board-status strong") === "BLOCKED" &&
       text("#repair-result").includes("0 B 已验证") &&
       text("#repair-result").includes("3V3")`,

      "REPAIR_PARTIAL_RESULT_INVALID"
    );

    await shot(
      "08-partial-repair",

      "#repair-result"
    );

    await inspectLoadedMobile(
      "repair",

      "partial-repair",

      "#repair-result"
    );

    record(stage);

    stage = "B05_MIGRATE";

    await nav("home");

    await p.click("#sample-b03");

    await p.wait(
      `idle &&
       q("#active-project").selectedOptions[0]
         .textContent.includes("b03")`,

      "B03_SAMPLE_NOT_REGISTERED"
    );

    await nav("migrate");

    await p.click("#envelope-defaults");

    await p.click("#stockout-ldo");

    await p.click("#load-confirmed");

    await p.click("#migrate-preview");

    await p.wait(
      `idle &&
       shown("#migrate-only-0") &&
       text("#migrate-plan-hash code") === "${PLAN}" &&
       text("#migrate-result").includes("271384200")`,

      "MIGRATION_PREVIEW_FAILED"
    );

    await p.click("#migrate-only-0");

    await p.wait(
      `shown("#migrate-reprice") &&
       !shown("#migrate-confirm")`,

      "MIGRATION_SUBSET_BYPASSED_REPRICE"
    );

    await p.click("#migrate-reprice");

    await p.wait(
      `idle &&
       text("#migrate-plan-hash code") === "${REPRICED}" &&
       text("#migrate-result").includes("370430400") &&
       text("#migrate-result").includes("271.384200") &&
       shown("#migrate-confirm")`,

      "MIGRATION_REPRICE_FAILED"
    );

    await shot(
      "09-repriced-order",

      "#migrate-result"
    );

    await inspectLoadedMobile(
      "migrate",

      "repriced-order",

      "#migrate-result"
    );

    await p.click("#migrate-confirm");

    await p.wait(
      `idle &&
       text("#migrate-operation-status strong") === "PASS" &&
       text("#migrate-board-status strong") === "PASS" &&
       text("#migrate-result").includes("0 B 已验证")`,

      "MIGRATION_CONFIRMATION_FAILED"
    );

    await shot(
      "10-migration-result",

      "#migrate-result"
    );

    record(stage);

    stage = "B06_CREATE";

    await nav("create");

    await p.click("#spec-example");

    await p.fill(
      "#create-mode",

      "external"
    );

    await p.fill(
      "#create-dry-run",

      "true"
    );

    const beforePlan = mock.requests.length;

    await p.click("#create-preview");

    await p.wait(
      `idle &&
       shown("#requirement-lock") &&
       !!q("#create-body-0") &&
       shown("#create-ack") &&
       text("#requirement-lock").includes("48 × 36")`,

      "CREATE_LOCK_PREVIEW_FAILED"
    );

    ensure(
      mock.requests.length === beforePlan,

      "CREATE_PREVIEW_SENT_NETWORK_REQUEST"
    );

    const plannerBodies = await previewBodies(
      "create"
    );

    ensure(
      plannerBodies.length === 3,

      "PLANNER_PREVIEW_ATTEMPTS_INVALID"
    );

    await shot(
      "11-requirement-lock",

      "#requirement-lock"
    );

    await inspectLoadedMobile(
      "create",

      "requirement-lock",

      "#requirement-lock"
    );

    await p.click("#create-ack");

    await p.click("#create-confirm");

    await p.wait(
      `idle &&
       shown("#create-gates") &&
       qa("#create-gates tbody tr").length === 11 &&
       text("#create-result").includes("DRY_RUN")`,

      "CREATE_ELEVEN_GATE_FAILED",

      60_000
    );

    ensure(
      await p.evaluate<boolean>(
        `qa("#create-gates tbody tr").every(
           row =>
             row.cells[2].textContent.trim() === "PASS"
         )`
      ),

      "CREATE_GATE_NOT_PASS"
    );

    verifySent(
      "board-plan",

      beforePlan,

      [plannerBodies[0]!],

      1
    );

    await shot(
      "12-eleven-gates",

      "#create-gates"
    );

    const beforeRejection = mock.requests.length;

    await p.click("#spec-rejection");

    await p.click("#create-preview");

    await p.wait(
      `idle &&
       shown("#numeric-proof") &&
       text("#create-result").includes("REJECTED_INFEASIBLE") &&
       text("#numeric-proof").includes("9.62") &&
       !q("#create-ack")`,

      "CREATE_NUMERIC_REJECTION_FAILED"
    );

    ensure(
      mock.requests.length === beforeRejection,

      "NUMERIC_REJECTION_SENT_NETWORK_REQUEST"
    );

    await shot(
      "13-numeric-rejection",

      "#numeric-proof"
    );

    record(stage);

    stage = "B07_MODELS";

    await nav("system");

    await storageSafe();

    const beforeTest = mock.requests.length;

    await p.click("#test-model-A");

    await p.wait(
      `idle && shown("#test-A-ack")`,

      "CONNECTION_PREVIEW_MISSING"
    );

    ensure(
      mock.requests.length === beforeTest,

      "CONNECTION_PREVIEW_SENT_NETWORK_REQUEST"
    );

    const testBodies = await previewBodies(
      "test-A"
    );

    await p.click("#test-A-ack");

    await p.click("#test-A-confirm");

    await p.wait(
      `idle &&
       text("#connection-result-A").includes("PASS") &&
       text("#connection-result-A").includes("mock-engine-alpha")`,

      "CONNECTION_CONFIRMATION_FAILED"
    );

    verifySent(
      "connection-test",

      beforeTest,

      testBodies,

      1
    );

    await storageSafe();

    await shot(
      "14-connection",

      "#connection-result-A"
    );

    await p.click("#models-clear");

    await p.wait(
      `text("#model-status-A").includes("未配置") &&
       text("#model-status-B").includes("未配置")`,

      "MODEL_CLEAR_FAILED"
    );

    await storageSafe();

    record(stage);

    stage = "B08_SANDBOX";

    await p.click(
      "#job-list button[data-job-id]"
    );

    await p.click("#view-job-report");

    await p.wait(
      `shown("#report-frame") &&
       q("#report-frame").hasAttribute("sandbox") &&
       q("#report-frame").sandbox.length === 0 &&
       q("#report-frame").contentDocument === null`,

      "REPORT_SANDBOX_ATTRIBUTE_INVALID"
    );

    await p.frameReady("report");

    await shot(
      "15-readonly-report",

      "#viewer-panel"
    );

    await p.click("#open-demo");

    await p.wait(
      `shown("#demo-frame") &&
       q("#demo-frame").hasAttribute("sandbox") &&
       q("#demo-frame").sandbox.contains("allow-scripts") &&
       !q("#demo-frame").sandbox.contains("allow-same-origin") &&
       q("#demo-frame").contentDocument === null`,

      "DEMO_SANDBOX_ATTRIBUTE_INVALID"
    );

    await p.frameReady("demo");

    await sleep(400);

    await shot(
      "16-interactive-demo",

      "#viewer-panel"
    );

    await storageSafe();

    record(stage);

    stage = "B02_RESPONSIVE";

    await p.click("#close-viewer");

    for (const size of [
      DESKTOP,

      MOBILE,
    ]) {
      for (const view of VIEWS) {
        await layout(
          view,

          size,

          size.width === MOBILE.width
        );
      }
    }

    ensure(
      layouts.length === 12,

      "RESPONSIVE_COVERAGE_INCOMPLETE"
    );

    await storageSafe();

    record(stage);

    stage = "FINAL_CHECKS";

    ensure(
      mockFailures === 0 &&
        mock.requests.length === 4,

      "MOCK_NETWORK_ACCOUNTING_INVALID"
    );

    ensure(
      controlled.evidence.localAudits === 3 &&
        controlled.evidence.verifications === 1 &&
        controlled.evidence.repairPreviews === 1 &&
        controlled.evidence.repairApplies === 1 &&
        controlled.evidence.migrationPreviews === 1 &&
        controlled.evidence.migrationReprices === 1 &&
        controlled.evidence.migrationApplies === 1 &&
        controlled.evidence.realPlannerDryRuns === 1 &&
        controlled.evidence.physicalRejections === 1,

      "ENGINEERING_FLOW_COUNT_INVALID"
    );

    ensure(
      CASES.every(
        id => passed.includes(id)
      ) &&
        new Set(passed).size === CASES.length,

      "BROWSER_CASES_INCOMPLETE"
    );

    await sleep(400);

    p.verifyClean();

    return {
      browser: name,

      product: browserProduct,

      verified: true,

      passed: [...passed].sort(),

      monitor: { ...p.monitor },

      layouts,

      screenshots: shots,

      mockRequests: requests,

      engineering: controlled.evidence,

      hardwareRelease: "HOLD",
    };
  } catch (error) {
    return {
      browser: name,

      product: browserProduct,

      verified: false,

      failedStage: stage,

      error: codeOf(error),

      passed,

      monitor: page
        ? { ...page.monitor }
        : null,

      layouts,

      screenshots: shots,

      mockRequests: requests,

      engineering: controlled.evidence,

      hardwareRelease: "HOLD",
    };
  } finally {
    page?.finish();

    try {
      if (browser) {
        await stopBrowser(browser);
      }
    } finally {
      try {
        if (studio) {
          await studio.close();
        }
      } finally {
        await mock.dispose();

        profile.dispose();
      }
    }
  }
}

export async function verifyStudioBrowsers(
  requestedOutput?: string
): Promise<void> {
  const before = verifyFrozenBoundary();

  const output = outputDirectory(
    requestedOutput
  );

  const browsers = {
    chrome: locateBrowser("chrome"),

    edge: locateBrowser("edge"),
  };

  ensure(
    !samePath(
      browsers.chrome,

      browsers.edge
    ),

    "BROWSER_BINARIES_MUST_DIFFER"
  );

  const results: Json[] = [];

  try {
    for (const name of [
      "chrome",

      "edge",
    ] as const) {
      try {
        results.push(
          await verifyBrowser(
            name,

            browsers[name],

            output
          )
        );
      } catch (error) {
        results.push({
          browser: name,

          verified: false,

          error: codeOf(error),

          failedStage: "SETUP_OR_CLEANUP",

          hardwareRelease: "HOLD",
        });
      }
    }
  } finally {
    assert.deepEqual(
      verifyFrozenBoundary(),

      before,

      "BROWSER_FROZEN_BOUNDARY_DRIFT"
    );
  }

  const verified =
    results.length === 2 &&
    results.every(
      result => result.verified === true
    );

  const report = {
    schemaVersion: "studio-browser-evidence-v1",

    verified,

    generatedAtIso: new Date().toISOString(),

    scope: {
      browser: "REAL_LOCAL_CHROME_AND_EDGE",

      studioServer: "REAL_LOOPBACK_HTTP",

      externalGateway: "REAL_GATEWAY_LOCAL_HTTP_MOCK",

      planner: "REAL_DETERMINISTIC_ELEVEN_GATE_DRY_RUN",

      auditRepairMigration:
        "CONTROLLED_ENGINEERING_SERVICE_DOUBLE",

      realEdaExecutedByThisSuite: false,

      paidModelCalls: 0,

      hardwareRelease: "HOLD",
    },

    frozenBoundary: before,

    browsers: results,
  };

  const file = join(
    output,

    "studio-browser-report.json"
  );

  writePrivate(
    file,

    JSON.stringify(report, null, 2) + "\n"
  );

  console.log(
    JSON.stringify({
      verified,

      output: relative(
        ROOT,

        output
      ).replaceAll("\\", "/"),

      browsers: results.map(
        result => ({
          name: result.browser,

          verified: result.verified,

          failedStage: result.failedStage ?? null,

          error: result.error ?? null,

          passed: result.passed?.length ?? 0,

          screenshots:
            result.screenshots?.length ?? 0,

          monitor: result.monitor ?? null,
        })
      ),
    }, null, 2)
  );

  ensure(
    verified,

    "STUDIO_BROWSER_ACCEPTANCE_FAILED"
  );
}

if (isEntry(import.meta.url)) {
  try {
    const args = process.argv.slice(2);

    ensure(
      args.length === 0 ||
        (
          args.length === 2 &&
          args[0] === "--out-dir" &&
          Boolean(args[1])
        ),

      "BROWSER_ARGUMENTS_INVALID"
    );

    await verifyStudioBrowsers(args[1]);

    process.exitCode = 0;
  } catch (error) {
    console.error(
      "[Studio Browser]",

      codeOf(error)
    );

    process.exitCode = 1;
  }
}

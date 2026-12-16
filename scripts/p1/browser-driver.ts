import {
  spawn,

  type ChildProcess,
} from "node:child_process";

import {
  existsSync,

  readFileSync,

  realpathSync,

  statSync,
} from "node:fs";

import {
  basename,

  isAbsolute,

  join,
} from "node:path";

import {
  setTimeout as sleep,
} from "node:timers/promises";

import {
  sha256,

  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

type Json = Record<string, any>;

type BrowserName = "chrome" | "edge";

const DESKTOP = {
  width: 1440,

  height: 900,
};

const MOBILE = {
  width: 390,

  height: 844,
};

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

export {
  DESKTOP,

  MOBILE,

  Page,

  locateBrowser,

  launchBrowser,

  stopBrowser,

  codeOf,
};

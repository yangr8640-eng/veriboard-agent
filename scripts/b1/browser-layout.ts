import assert from "node:assert/strict";

import {
  spawn,
  type ChildProcess,
} from "node:child_process";

import {
  createServer,
} from "node:http";

import {
  existsSync,
  mkdtempSync,
  rmSync,
} from "node:fs";

import {
  tmpdir,
} from "node:os";

import {
  join,
} from "node:path";

import {
  createServer as createTcpServer,
} from "node:net";

import {
  b1LayoutExpression,
} from "./layout.ts";

export type B1BrowserName =
  | "chrome"
  | "edge";

interface BrowserTarget {
  id: string;
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}

interface SocketLike {
  addEventListener(
    type: "open" | "message" | "error" | "close",
    listener: (event: any) => void
  ): void;

  send(data: string): void;

  close(): void;
}

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: {
    message?: string;
  };
}

class CdpClient {
  private socket: SocketLike | null = null;

  private nextId = 1;

  private readonly pending =
    new Map<number, PendingCommand>();

  private readonly listeners =
    new Map<
      string,
      Set<(params: Record<string, unknown>) => void>
    >();

  async connect(url: string): Promise<void> {
    const WebSocketConstructor =
      (
        globalThis as unknown as {
          WebSocket?: new (
            value: string
          ) => SocketLike;
        }
      ).WebSocket;

    if (!WebSocketConstructor) {
      throw new Error(
        "B1_NODE_WEBSOCKET_UNAVAILABLE"
      );
    }

    const socket =
      new WebSocketConstructor(url);

    this.socket = socket;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          reject(
            new Error(
              "B1_CDP_CONNECT_TIMEOUT"
            )
          );
        },
        15_000
      );

      socket.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        }
      );

      socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(
            new Error(
              "B1_CDP_SOCKET_ERROR"
            )
          );
        }
      );

      socket.addEventListener(
        "message",
        (event) => {
          this.handleMessage(
            String(event.data)
          );
        }
      );

      socket.addEventListener(
        "close",
        () => {
          for (const pending of this.pending.values()) {
            pending.reject(
              new Error(
                "B1_CDP_SOCKET_CLOSED"
              )
            );
          }

          this.pending.clear();
        }
      );
    });
  }

  private handleMessage(
    text: string
  ): void {
    const message =
      JSON.parse(text) as CdpMessage;

    if (message.id !== undefined) {
      const pending =
        this.pending.get(message.id);

      if (!pending) return;

      this.pending.delete(message.id);

      if (message.error) {
        pending.reject(
          new Error(
            message.error.message ||
            "B1_CDP_COMMAND_FAILED"
          )
        );
        return;
      }

      pending.resolve(message.result);
      return;
    }

    if (!message.method) return;

    const listeners =
      this.listeners.get(message.method);

    if (!listeners) return;

    for (const listener of listeners) {
      listener(message.params || {});
    }
  }

  on(
    method: string,
    listener: (
      params: Record<string, unknown>
    ) => void
  ): void {
    let listeners =
      this.listeners.get(method);

    if (!listeners) {
      listeners = new Set();
      this.listeners.set(
        method,
        listeners
      );
    }

    listeners.add(listener);
  }

  off(
    method: string,
    listener: (
      params: Record<string, unknown>
    ) => void
  ): void {
    this.listeners.get(method)?.delete(
      listener
    );
  }

  waitForEvent(
    method: string,
    timeoutMs: number
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.off(method, listener);
          reject(
            new Error(
              "B1_CDP_EVENT_TIMEOUT:" + method
            )
          );
        },
        timeoutMs
      );

      const listener = (
        params: Record<string, unknown>
      ) => {
        clearTimeout(timer);
        this.off(method, listener);
        resolve(params);
      };

      this.on(method, listener);
    });
  }

  async send<T = unknown>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    if (!this.socket) {
      throw new Error(
        "B1_CDP_NOT_CONNECTED"
      );
    }

    const id = this.nextId++;

    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) =>
          resolve(value as T),
        reject,
      });

      try {
        this.socket!.send(
          JSON.stringify({
            id,
            method,
            params,
          })
        );
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  close(): void {
    this.socket?.close();
    this.socket = null;
  }
}

function sleep(
  milliseconds: number
): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

async function getFreePort(): Promise<number> {
  const server = createTcpServer();

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });

  const address = server.address();

  assert(
    address &&
    typeof address !== "string",
    "B1_FREE_PORT_LOOKUP_FAILED"
  );

  const port = address.port;

  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });

  return port;
}

async function fetchJson<T>(
  url: string,
  init?: RequestInit
): Promise<T> {
  const response =
    await fetch(url, init);

  if (!response.ok) {
    throw new Error(
      "B1_HTTP_STATUS:" +
      response.status +
      ":" +
      url
    );
  }

  return await response.json() as T;
}

async function serveArtifact(
  html: string
): Promise<{
  origin: string;
  url: string;
  close: () => Promise<void>;
}> {
  const server = createServer(
    (request, response) => {
      const path =
        new URL(
          request.url || "/",
          "http://b1.local"
        ).pathname;

      if (
        path !==
        "/VeriBoard-Demo-B1.html"
      ) {
        response.writeHead(404);
        response.end();
        return;
      }

      response.writeHead(200, {
        "Content-Type":
          "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length":
          Buffer.byteLength(html, "utf8"),
      });

      response.end(html);
    }
  );

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(
      0,
      "127.0.0.1",
      () => resolve()
    );
  });

  const address = server.address();

  assert(
    address &&
    typeof address !== "string",
    "B1_ARTIFACT_SERVER_ADDRESS_FAILED"
  );

  const origin =
    `http://127.0.0.1:${address.port}`;

  return {
    origin,
    url:
      origin +
      "/VeriBoard-Demo-B1.html",
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function browserExecutable(
  browser: B1BrowserName
): string {
  const programFiles =
    process.env.PROGRAMFILES;

  const programFilesX86 =
    process.env["PROGRAMFILES(X86)"];

  const localAppData =
    process.env.LOCALAPPDATA;

  const windowsCandidates =
    browser === "chrome"
      ? [
          programFiles &&
            join(
              programFiles,
              "Google",
              "Chrome",
              "Application",
              "chrome.exe"
            ),

          programFilesX86 &&
            join(
              programFilesX86,
              "Google",
              "Chrome",
              "Application",
              "chrome.exe"
            ),

          localAppData &&
            join(
              localAppData,
              "Google",
              "Chrome",
              "Application",
              "chrome.exe"
            ),
        ]
      : [
          programFiles &&
            join(
              programFiles,
              "Microsoft",
              "Edge",
              "Application",
              "msedge.exe"
            ),

          programFilesX86 &&
            join(
              programFilesX86,
              "Microsoft",
              "Edge",
              "Application",
              "msedge.exe"
            ),

          localAppData &&
            join(
              localAppData,
              "Microsoft",
              "Edge",
              "Application",
              "msedge.exe"
            ),
        ];

  const unixCandidates =
    browser === "chrome"
      ? [
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        ]
      : [
          "/usr/bin/microsoft-edge",
          "/usr/bin/microsoft-edge-stable",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ];

  const candidates = [
    ...windowsCandidates,
    ...unixCandidates,
  ].filter(
    (value): value is string =>
      Boolean(value)
  );

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    "B1_BROWSER_EXECUTABLE_NOT_FOUND:" +
    browser
  );
}

async function startBrowser(
  browser: B1BrowserName
): Promise<{
  child: ChildProcess;
  baseUrl: string;
  profile: string;
}> {
  const executable =
    browserExecutable(browser);

  const port =
    await getFreePort();

  const profile =
    mkdtempSync(
      join(
        tmpdir(),
        "veriboard-b1-"
      )
    );

  const args = [
    "--headless=new",
    "--disable-gpu",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-default-apps",
    "--disable-popup-blocking",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-debugging-address=127.0.0.1",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--window-size=1440,900",
    "about:blank",
  ];

  if (process.platform === "linux") {
    args.push("--no-sandbox");
  }

  const child =
    spawn(executable, args, {
      stdio: "ignore",
      windowsHide: true,
    });

  const baseUrl =
    `http://127.0.0.1:${port}`;

  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(
        "B1_BROWSER_EXITED:" +
        browser
      );
    }

    try {
      await fetchJson(
        `${baseUrl}/json/version`
      );

      return {
        child,
        baseUrl,
        profile,
      };
    } catch {
      await sleep(100);
    }
  }

  child.kill();

  throw new Error(
    "B1_BROWSER_DEBUG_ENDPOINT_TIMEOUT:" +
    browser
  );
}

async function createPage(
  baseUrl: string,
  url: string
): Promise<BrowserTarget> {
  const endpoint =
    `${baseUrl}/json/new?` +
    encodeURIComponent(url);

  let response =
    await fetch(endpoint, {
      method: "PUT",
    });

  if (!response.ok) {
    response =
      await fetch(endpoint);
  }

  if (!response.ok) {
    throw new Error(
      "B1_BROWSER_PAGE_CREATE_FAILED"
    );
  }

  for (let attempt = 0; attempt < 30; attempt += 1) {
    const targets =
      await fetchJson<BrowserTarget[]>(
        `${baseUrl}/json/list`
      );

    const target =
      targets.find(
        (item) =>
          item.type === "page" &&
          item.webSocketDebuggerUrl &&
          (
            item.url === url ||
            item.url.includes(
              "VeriBoard-Demo-B1.html"
            )
          )
      );

    if (target) return target;

    await sleep(100);
  }

  throw new Error(
    "B1_BROWSER_PAGE_LOOKUP_FAILED"
  );
}

async function closePage(
  baseUrl: string,
  targetId: string
): Promise<void> {
  try {
    await fetch(
      `${baseUrl}/json/close/${targetId}`
    );
  } catch {
    // Browser teardown is best effort.
  }
}

async function evaluate<T>(
  cdp: CdpClient,
  expression: string
): Promise<T> {
  const result =
    await cdp.send<{
      result?: {
        value?: T;
        description?: string;
      };
      exceptionDetails?: {
        text?: string;
      };
    }>(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      }
    );

  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.text ||
      "B1_RUNTIME_EVALUATION_FAILED"
    );
  }

  return result.result?.value as T;
}

async function waitReady(
  cdp: CdpClient
): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const ready =
        await evaluate<boolean>(
          cdp,
          `document.documentElement.dataset.demoReady === "true"`
        );

      if (ready) return;
    } catch {
      // Page is still loading.
    }

    await sleep(100);
  }

  throw new Error(
    "B1_DEMO_READY_TIMEOUT"
  );
}

async function loadPage(
  cdp: CdpClient,
  url: string
): Promise<void> {
  const loaded =
    cdp.waitForEvent(
      "Page.loadEventFired",
      15_000
    );

  await cdp.send(
    "Page.navigate",
    { url }
  );

  await loaded;
  await waitReady(cdp);
}

async function reloadPage(
  cdp: CdpClient
): Promise<void> {
  const loaded =
    cdp.waitForEvent(
      "Page.loadEventFired",
      15_000
    );

  await cdp.send(
    "Page.reload",
    { ignoreCache: true }
  );

  await loaded;
  await waitReady(cdp);
}

async function setViewport(
  cdp: CdpClient,
  viewport: {
    width: number;
    height: number;
    deviceScaleFactor: number;
    mobile: boolean;
  }
): Promise<void> {
  await cdp.send(
    "Emulation.setDeviceMetricsOverride",
    viewport
  );
}

async function clickGuideButton(
  cdp: CdpClient,
  text: string
): Promise<void> {
  await evaluate(
    cdp,
    `(() => {
      const button = Array.from(
        document.querySelectorAll("button")
      ).find((node) =>
        (node.textContent || "").includes(
          ${JSON.stringify(text)}
        )
      );

      if (!button) {
        throw new Error(
          "B1_GUIDE_BUTTON_MISSING:" +
          ${JSON.stringify(text)}
        );
      }

      button.click();
      return true;
    })()`
  );
}

async function waitScrollIdle(
  cdp: CdpClient
): Promise<void> {
  let previous =
    await evaluate<number>(
      cdp,
      "window.scrollY"
    );

  let stable = 0;

  for (let attempt = 0; attempt < 80; attempt += 1) {
    await sleep(50);

    const current =
      await evaluate<number>(
        cdp,
        "window.scrollY"
      );

    if (Math.abs(current - previous) < 0.25) {
      stable += 1;
    } else {
      stable = 0;
    }

    previous = current;

    if (stable >= 4) return;
  }

  throw new Error(
    "B1_SCROLL_SETTLE_TIMEOUT"
  );
}

function requireLayoutPass(
  value: unknown
): Record<string, any> {
  if (
    !value ||
    typeof value !== "object" ||
    (value as { ok?: boolean }).ok !== true
  ) {
    throw new Error(
      "B1_LAYOUT_ASSERTION_FAILED:" +
      JSON.stringify(value)
    );
  }

  return value as Record<string, any>;
}

export interface B1BrowserAcceptanceResult {
  browser: B1BrowserName;
  passed: boolean;
  viewportCount: number;
  jumpCount: number;
  maxHorizontalOverflowPx: number;
  maxOverlapPx: number;
  externalRequestCount: number;
  websocketRequestCount: number;
  consoleErrorCount: number;
  pageExceptionCount: number;
  cspViolationCount: number;
}

export async function runB1BrowserAcceptance(
  html: string,
  browser: B1BrowserName
): Promise<B1BrowserAcceptanceResult> {
  const server =
    await serveArtifact(html);

  const runtime =
    await startBrowser(browser);

  let target: BrowserTarget | null = null;
  let cdp: CdpClient | null = null;

  const externalRequests: string[] = [];
  const websocketRequests: string[] = [];
  const consoleErrors: string[] = [];
  const pageExceptions: string[] = [];
  let cspViolationCount = 0;

  try {
    target =
      await createPage(
        runtime.baseUrl,
        server.url
      );

    cdp = new CdpClient();

    await cdp.connect(
      target.webSocketDebuggerUrl
    );

    cdp.on(
      "Network.requestWillBeSent",
      (params) => {
        const request =
          params.request as {
            url?: string;
          } | undefined;

        const url =
          request?.url || "";

        if (
          url &&
          !url.startsWith(server.origin) &&
          !url.startsWith("data:") &&
          !url.startsWith("about:")
        ) {
          externalRequests.push(url);
        }
      }
    );

    cdp.on(
      "Network.webSocketCreated",
      (params) => {
        const url =
          String(params.url || "");

        websocketRequests.push(url);
      }
    );

    cdp.on(
      "Network.loadingFailed",
      (params) => {
        const reason =
          String(
            params.blockedReason || ""
          );

        if (
          reason.toLowerCase()
            .includes("csp")
        ) {
          cspViolationCount += 1;
        }
      }
    );

    cdp.on(
      "Runtime.exceptionThrown",
      (params) => {
        pageExceptions.push(
          JSON.stringify(params)
        );
      }
    );

    cdp.on(
      "Runtime.consoleAPICalled",
      (params) => {
        if (
          String(params.type || "")
            .toLowerCase() === "error"
        ) {
          consoleErrors.push(
            JSON.stringify(params)
          );
        }
      }
    );

    cdp.on(
      "Log.entryAdded",
      (params) => {
        const entry =
          params.entry as {
            level?: string;
          } | undefined;

        if (entry?.level === "error") {
          consoleErrors.push(
            JSON.stringify(params)
          );
        }
      }
    );

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");
    await cdp.send("Log.enable");

    const viewports = [
      {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      },

      {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      },

      {
        width: 360,
        height: 800,
        deviceScaleFactor: 2,
        mobile: true,
      },

      {
        width: 420,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      },
    ];

    const jumps = [
      {
        label: "查看 PCB 几何叠图",
        panelIndex: 1,
      },

      {
        label: "查看手册与证据链",
        panelIndex: 2,
      },

      {
        label: "双模型盲审仲裁",
        panelIndex: 3,
      },

      {
        label: "回滚实录",
        panelIndex: 4,
      },
    ];

    const layoutResults: Record<string, any>[] = [];

    for (
      let viewportIndex = 0;
      viewportIndex < viewports.length;
      viewportIndex += 1
    ) {
      const viewport =
        viewports[viewportIndex]!;

      await setViewport(
        cdp,
        viewport
      );

      if (viewportIndex === 0) {
        await loadPage(
          cdp,
          server.url
        );
      } else {
        await reloadPage(cdp);
      }

      const initial =
        requireLayoutPass(
          await evaluate(
            cdp,
            b1LayoutExpression(null)
          )
        );

      layoutResults.push(initial);

      for (const jump of jumps) {
        await clickGuideButton(
          cdp,
          jump.label
        );

        await waitScrollIdle(cdp);

        const result =
          requireLayoutPass(
            await evaluate(
              cdp,
              b1LayoutExpression(
                jump.panelIndex
              )
            )
          );

        layoutResults.push(result);
      }
    }

    assert.equal(
      externalRequests.length,
      0,
      "B1_EXTERNAL_REQUESTS_PRESENT"
    );

    assert.equal(
      websocketRequests.length,
      0,
      "B1_WEBSOCKET_REQUESTS_PRESENT"
    );

    assert.equal(
      consoleErrors.length,
      0,
      "B1_CONSOLE_ERRORS_PRESENT"
    );

    assert.equal(
      pageExceptions.length,
      0,
      "B1_PAGE_EXCEPTIONS_PRESENT"
    );

    assert.equal(
      cspViolationCount,
      0,
      "B1_CSP_VIOLATIONS_PRESENT"
    );

    return {
      browser,
      passed: true,
      viewportCount: viewports.length,
      jumpCount:
        viewports.length * jumps.length,
      maxHorizontalOverflowPx:
        Math.max(
          ...layoutResults.map(
            (value) =>
              Number(
                value.horizontalOverflowPx || 0
              )
          )
        ),
      maxOverlapPx:
        Math.max(
          ...layoutResults.map(
            (value) =>
              Number(
                value.maxOverlapPx || 0
              )
          )
        ),
      externalRequestCount:
        externalRequests.length,
      websocketRequestCount:
        websocketRequests.length,
      consoleErrorCount:
        consoleErrors.length,
      pageExceptionCount:
        pageExceptions.length,
      cspViolationCount,
    };
  } finally {
    cdp?.close();

    if (target) {
      await closePage(
        runtime.baseUrl,
        target.id
      );
    }

    runtime.child.kill();

    try {
      rmSync(runtime.profile, {
        recursive: true,
        force: true,
      });
    } catch {
      // The profile belongs to this acceptance run.
    }

    await server.close();
  }
}

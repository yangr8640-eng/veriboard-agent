#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  spawn,
  type ChildProcess,
} from "node:child_process";

import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";

import {
  randomBytes,
} from "node:crypto";

import {
  basename,
  join,
  relative,
  resolve,
  isAbsolute,
} from "node:path";

import {
  setTimeout as sleep,
} from "node:timers/promises";

import {
  ROOT,
  isEntry,
} from "../p0-1/common.ts";

import {
  startStudioServer,

  type StudioServer,

  type StudioService,
} from "../../apps/studio/src/index.ts";

import {
  engineeringResult,
} from "../../apps/engineering-service/src/index.ts";

import {
  assertWritableLocation,
  checkedDirectory,
  checkedRegular,
  scanTree,
  sha256,
  within,
  samePath,
  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

import {
  temporaryDirectory,
} from "../p0-3/helpers.ts";

type Json = Record<string, any>;

type BrowserName =
  | "chrome"
  | "edge";

const DESKTOP = {
  width: 1440,
  height: 900,
};

const MOBILE = {
  width: 390,
  height: 844,
};

const COMPANION_TEXT =
  "🔒 嘉立创伴侣 · 只读检查（当前工程已绑定源文件快照；允许工程体检与证据查看，禁止修复、迁移及外部模型调用）";

const DRIFT_TEXT =
  "绑定的源工程已发生变化，当前只读快照已失效；请先在嘉立创EDA保存并重新启动伴侣重新确认工程路径与 SHA-256 摘要";

function ensure(
  value: unknown,
  code: string
): asserts value {
  if (!value) {
    throw new Error(code);
  }
}

function errorCode(
  error: unknown
): string {
  const message = error instanceof Error
    ? error.message
    : "";

  return /^[A-Z][A-Z0-9_]{2,160}$/.test(
    message
  )
    ? message
    : "S3_BROWSER_ACCEPTANCE_FAILED";
}

function browserCandidates(
  name: BrowserName
): string[] {
  const configured =
    name === "chrome"
      ? [
          process.env.VB_CHROME_BIN,
          process.env.CHROME_BIN,
          process.env.CHROME_PATH,
        ]
      : [
          process.env.VB_EDGE_BIN,
          process.env.EDGE_BIN,
          process.env.EDGE_PATH,
        ];

  const explicit = configured.filter(
    (value): value is string =>
      typeof value === "string" &&
      value.length > 0
  );

  const localAppData =
    process.env.LOCALAPPDATA;

  const programFiles =
    process.env.ProgramFiles;

  const programFilesX86 =
    process.env["ProgramFiles(x86)"];

  const windows =
    name === "chrome"
      ? [
          "C:/Program Files/Google/Chrome/Application/chrome.exe",
          "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
          localAppData
            ? join(
                localAppData,
                "Google",
                "Chrome",
                "Application",
                "chrome.exe"
              )
            : undefined,
          programFiles
            ? join(
                programFiles,
                "Google",
                "Chrome",
                "Application",
                "chrome.exe"
              )
            : undefined,
          programFilesX86
            ? join(
                programFilesX86,
                "Google",
                "Chrome",
                "Application",
                "chrome.exe"
              )
            : undefined,
        ]
      : [
          "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
          "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
          localAppData
            ? join(
                localAppData,
                "Microsoft",
                "Edge",
                "Application",
                "msedge.exe"
              )
            : undefined,
          programFilesX86
            ? join(
                programFilesX86,
                "Microsoft",
                "Edge",
                "Application",
                "msedge.exe"
              )
            : undefined,
          programFiles
            ? join(
                programFiles,
                "Microsoft",
                "Edge",
                "Application",
                "msedge.exe"
              )
            : undefined,
        ];

  const unix =
    name === "chrome"
      ? [
          "/usr/bin/google-chrome",
          "/usr/bin/google-chrome-stable",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
        ]
      : [
          "/usr/bin/microsoft-edge",
          "/usr/bin/microsoft-edge-stable",
        ];

  return [
    ...explicit,
    ...windows,
    ...unix,
  ].filter(
    (value): value is string =>
      typeof value === "string" &&
      value.length > 0
  );
}

function locateBrowser(
  name: BrowserName
): string {
  for (const candidate of browserCandidates(name)) {
    if (
      !isAbsolute(candidate) ||
      !existsSync(candidate)
    ) {
      continue;
    }

    try {
      const file = realpathSync.native(
        candidate
      );

      if (!statSync(file).isFile()) {
        continue;
      }

      const executable =
        basename(file).toLowerCase();

      const expected =
        name === "chrome"
          ? new Set([
              "chrome.exe",
              "google-chrome",
              "google-chrome-stable",
              "chromium",
              "chromium-browser",
            ])
          : new Set([
              "msedge.exe",
              "microsoft-edge",
              "microsoft-edge-stable",
            ]);

      ensure(
        expected.has(executable),
        "S3_BROWSER_EXECUTABLE_IDENTITY_INVALID"
      );

      return file;
    } catch {
      continue;
    }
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
  const raw = requested ??
    join(
      ROOT,
      ".cache",
      "s3",
      "browser-evidence"
    );

  ensure(
    !raw.split(/[\\/]+/).includes(".."),
    "S3_BROWSER_OUTPUT_TRAVERSAL_REJECTED"
  );

  const target = assertWritableLocation(
    resolve(ROOT, raw)
  );

  const allowed = [
    join(ROOT, ".cache"),
    join(ROOT, "dist"),
  ];

  ensure(
    allowed.some(
      root =>
        within(root, target) &&
        !samePath(root, target)
    ),
    "S3_BROWSER_OUTPUT_OUTSIDE_ALLOWED_ROOT"
  );

  const directory = checkedDirectory(
    target,
    true
  );

  return directory;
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

  constructor(
    socket: WebSocket
  ) {
    this.#socket = socket;

    socket.addEventListener(
      "message",
      event => {
        let data: Json;

        try {
          data = JSON.parse(
            String(event.data)
          );
        } catch {
          this.rejectAll(
            "S3_CDP_INVALID_MESSAGE"
          );

          return;
        }

        if (typeof data.id === "number") {
          const pending =
            this.#pending.get(data.id);

          if (!pending) {
            return;
          }

          clearTimeout(
            pending.timer
          );

          this.#pending.delete(
            data.id
          );

          if (data.error) {
            pending.reject(
              new Error(
                "S3_CDP_COMMAND_REJECTED"
              )
            );
          } else {
            pending.resolve(
              data.result ?? {}
            );
          }

          return;
        }

        if (
          typeof data.method === "string"
        ) {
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
      () => {
        this.rejectAll(
          "S3_CDP_CONNECTION_CLOSED"
        );
      }
    );

    socket.addEventListener(
      "error",
      () => {
        this.rejectAll(
          "S3_CDP_CONNECTION_ERROR"
        );
      }
    );
  }

  rejectAll(code: string): void {
    for (
      const pending of
        this.#pending.values()
    ) {
      clearTimeout(
        pending.timer
      );

      pending.reject(
        new Error(code)
      );
    }

    this.#pending.clear();
  }

  static async connect(
    endpoint: string
  ): Promise<Cdp> {
    ensure(
      /^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-fA-F0-9-]+$/
        .test(endpoint),
      "S3_CDP_ENDPOINT_INVALID"
    );

    const socket = new WebSocket(
      endpoint
    );

    const cdp = new Cdp(socket);

    await new Promise<void>(
      (resolve, reject) => {
        const timer = setTimeout(
          () => {
            socket.close();

            reject(
              new Error(
                "S3_CDP_CONNECT_TIMEOUT"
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
          },
          { once: true }
        );

        socket.addEventListener(
          "error",
          () => {
            clearTimeout(timer);

            reject(
              new Error(
                "S3_CDP_CONNECT_FAILED"
              )
            );
          },
          { once: true }
        );
      }
    );

    return cdp;
  }

  call(
    method: string,
    params: Json = {},
    sessionId?: string,
    timeoutMs = 30_000
  ): Promise<Json> {
    const id = ++this.#sequence;

    return new Promise<Json>(
      (resolve, reject) => {
        const timer = setTimeout(
          () => {
            this.#pending.delete(id);

            reject(
              new Error(
                "S3_CDP_COMMAND_TIMEOUT"
              )
            );
          },
          timeoutMs
        );

        this.#pending.set(
          id,
          {
            resolve,
            reject,
            timer,
          }
        );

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
            new Error(
              "S3_CDP_SEND_FAILED"
            )
          );
        }
      }
    );
  }

  close(): void {
    this.#socket.close();

    this.rejectAll(
      "S3_CDP_CLIENT_CLOSED"
    );
  }
}

interface Monitor {
  requests: number;

  externalRequests: number;

  consoleErrors: number;

  expectedConflictResponses: number;

  pageExceptions: number;

  cspViolations: number;

  websocketRequests: number;

  monitorFailures: number;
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

function isExpectedCompanionConflict(
  entry: Json,
  origin: string
): boolean {
  if (
    entry.source !== "network"
  ) {
    return false;
  }

  const url =
    typeof entry.url === "string"
      ? entry.url
      : "";

  if (
    url !== origin + "/api/bootstrap" &&
    url !== origin + "/api/jobs"
  ) {
    return false;
  }

  const statusCode =
    Number(
      entry.statusCode ??
      entry.responseStatus ??
      NaN
    );

  if (statusCode === 409) {
    return true;
  }

  const text =
    typeof entry.text === "string"
      ? entry.text
      : "";

  return (
    /\b409\s*\(\s*Conflict\s*\)/i
      .test(text) ||
    /\bstatus(?:\s+code)?\s*(?:is\s*)?409\b/i
      .test(text)
  );
}

class Page {
  readonly monitor: Monitor = {
    requests: 0,

    externalRequests: 0,

    consoleErrors: 0,

    expectedConflictResponses: 0,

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
      if (this.#closing) {
        return;
      }

      if (
        method ===
        "Target.attachedToTarget"
      ) {
        const childId =
          params.sessionId;

        void this.enable(
          childId,
          params.targetInfo?.type ===
            "iframe" ||
            params.targetInfo?.type ===
              "page"
        )
          .catch(() => {
            this.monitor.monitorFailures++;
          })
          .finally(() => {
            void cdp.call(
              "Runtime.runIfWaitingForDebugger",
              {},
              childId
            ).catch(() => {});
          });

        return;
      }

      if (
        method ===
        "Network.requestWillBeSent"
      ) {
        this.monitor.requests++;

        if (
          !allowedUrl(
            String(
              params.request?.url ?? ""
            ),
            this.#origin
          )
        ) {
          this.monitor.externalRequests++;
        }

        return;
      }

      if (
        method ===
        "Network.webSocketCreated"
      ) {
        this.monitor.websocketRequests++;
        this.monitor.externalRequests++;

        return;
      }

      if (
        method ===
        "Fetch.requestPaused"
      ) {
        const allowed =
          allowedUrl(
            String(
              params.request?.url ?? ""
            ),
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
            requestId:
              params.requestId,

            ...(!allowed
              ? {
                  errorReason:
                    "BlockedByClient",
                }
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

      if (
        method ===
        "Runtime.exceptionThrown"
      ) {
        this.monitor.pageExceptions++;

        return;
      }

      if (
        method ===
          "Runtime.consoleAPICalled" &&
        (
          params.type === "error" ||
          params.type === "assert"
        )
      ) {
        this.monitor.consoleErrors++;

        return;
      }

      if (
        method ===
          "Log.entryAdded" &&
        params.entry?.level === "error"
      ) {
        const entry =
          params.entry ?? {};

        if (
          isExpectedCompanionConflict(
            entry,
            this.#origin
          )
        ) {
          this.monitor
            .expectedConflictResponses++;

          return;
        }

        this.monitor.consoleErrors++;

        if (
          /Content Security Policy|CSP|Refused to/i
            .test(
              String(
                entry.text ?? ""
              )
            )
        ) {
          this.monitor.cspViolations++;
        }

        return;
      }

      if (
        method ===
        "Runtime.bindingCalled" &&
        params.name === "__vbS3CspViolation"
      ) {
        this.monitor.cspViolations++;

        return;
      }

      if (
        method ===
        "Runtime.executionContextCreated" &&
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

        return;
      }

      if (
        method ===
        "Runtime.executionContextDestroyed"
      ) {
        this.#contexts.delete(
          sessionId + ":" +
          String(
            params.executionContextId
          )
        );

        return;
      }

      if (
        method ===
        "Runtime.executionContextsCleared"
      ) {
        for (
          const [
            key,
            context,
          ] of this.#contexts
        ) {
          if (
            context.sessionId ===
            sessionId
          ) {
            this.#contexts.delete(
              key
            );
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
          name: "__vbS3CspViolation",
        },
        sid
      );

      await this.#cdp.call(
        "Page.addScriptToEvaluateOnNewDocument",
        {
          source: `
            document.addEventListener(
              "securitypolicyviolation",
              () => globalThis.__vbS3CspViolation(
                "violation"
              ),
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

  async navigate(
    url: string
  ): Promise<void> {
    ensure(
      new URL(url).origin ===
        this.#origin,
      "S3_NAVIGATION_ORIGIN_INVALID"
    );

    const result =
      await this.#cdp.call(
        "Page.navigate",
        { url },
        this.#sid
      );

    ensure(
      !result.errorText,
      "S3_NAVIGATION_FAILED"
    );
  }

  async evaluate<T = unknown>(
    expression: string
  ): Promise<T> {
    const result =
      await this.#cdp.call(
        "Runtime.evaluate",
        {
          expression: `(() => {
            const q = s =>
              document.querySelector(s);

            const qa = s =>
              [...document.querySelectorAll(s)];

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
      !result.exceptionDetails,
      "S3_BROWSER_EVALUATION_FAILED"
    );

    return result.result.value as T;
  }

  async wait(
    expression: string,
    code: string,
    timeout = 35_000
  ): Promise<void> {
    const deadline =
      Date.now() + timeout;

    while (Date.now() < deadline) {
      let matched = false;

      try {
        matched =
          await this.evaluate<boolean>(
            expression
          );
      } catch {
        // 页面导航时允许执行上下文短暂失效。
      }

      if (matched) {
        return;
      }

      await sleep(100);
    }

    throw new Error(code);
  }

  async click(
    selector: string
  ): Promise<void> {
    const encoded =
      JSON.stringify(selector);

    await this.wait(
      `shown(${encoded}) &&
       !q(${encoded}).matches(":disabled")`,
      "S3_CONTROL_NOT_INTERACTIVE"
    );

    const point =
      await this.evaluate<{
        x: number;
        y: number;
        clickable: boolean;
      }>(
        `(() => {
          const element = q(${encoded});

          element.scrollIntoView({
            block: "center",
            inline: "nearest",
            behavior: "instant"
          });

          const rect =
            element.getBoundingClientRect();

          const x =
            rect.left + rect.width / 2;

          const y =
            rect.top + rect.height / 2;

          const actual =
            document.elementFromPoint(x, y);

          return {
            x,
            y,
            clickable: !!actual &&
              (
                actual === element ||
                element.contains(actual)
              )
          };
        })()`
      );

    ensure(
      point.clickable &&
        Number.isFinite(point.x) &&
        Number.isFinite(point.y),
      "S3_CONTROL_OBSCURED"
    );

    await this.#cdp.call(
      "Input.dispatchMouseEvent",
      {
        type: "mousePressed",
        x: point.x,
        y: point.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      },
      this.#sid
    );

    await this.#cdp.call(
      "Input.dispatchMouseEvent",
      {
        type: "mouseReleased",
        x: point.x,
        y: point.y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      },
      this.#sid
    );
  }

  async fill(
    selector: string,
    value: string
  ): Promise<void> {
    const encoded =
      JSON.stringify(selector);

    await this.wait(
      `shown(${encoded}) &&
       !q(${encoded}).disabled`,
      "S3_INPUT_NOT_READY"
    );

    await this.evaluate(
      `(() => {
        const element = q(${encoded});

        element.value = ${JSON.stringify(value)};

        element.dispatchEvent(
          new Event(
            "input",
            { bubbles: true }
          )
        );

        element.dispatchEvent(
          new Event(
            "change",
            { bubbles: true }
          )
        );

        return true;
      })()`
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
        mobile:
          width === MOBILE.width,
      },
      this.#sid
    );

    await sleep(160);

    await this.wait(
      `innerWidth === ${width} &&
       innerHeight === ${height}`,
      "S3_VIEWPORT_SIZE_MISMATCH"
    );
  }

  async screenshot(
    file: string,
    focus?: string
  ): Promise<Json> {
    if (focus) {
      await this.evaluate(
        `(() => {
          const element =
            q(${JSON.stringify(focus)});

          if (!element) {
            return false;
          }

          const top =
            element.getBoundingClientRect().top +
            scrollY -
            24;

          scrollTo(
            0,
            Math.max(0, top)
          );

          return true;
        })()`
      );
    } else {
      await this.evaluate(
        "(scrollTo(0, 0), true)"
      );
    }

    await sleep(180);

    const result =
      await this.#cdp.call(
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
        bytes.subarray(0, 8).equals(
          Buffer.from(
            "89504e470d0a1a0a",
            "hex"
          )
        ),
      "S3_SCREENSHOT_PNG_INVALID"
    );

    const width =
      bytes.readUInt32BE(16);

    const height =
      bytes.readUInt32BE(20);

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
    const deadline =
      Date.now() + 25_000;

    while (Date.now() < deadline) {
      for (
        const context of
          this.#contexts.values()
      ) {
        try {
          const result =
            await this.#cdp.call(
              "Runtime.evaluate",
              {
                contextId:
                  context.contextId,

                returnByValue: true,

                expression: `(() => {
                  if (window === window.top) {
                    return false;
                  }

                  const ready =
                    document.readyState ===
                      "complete" &&
                    globalThis.origin ===
                      "null" &&
                    !!document.body;

                  if (!ready) {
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
              3_000
            );

          if (
            result.result?.value === true
          ) {
            return;
          }
        } catch {
          // 失效上下文继续等待其他 frame。
        }
      }

      await sleep(150);
    }

    throw new Error(
      kind === "report"
        ? "S3_REPORT_SANDBOX_NOT_READY"
        : "S3_DEMO_SANDBOX_NOT_READY"
    );
  }

  verifyClean(
    expectedConflictResponses = 0
  ): void {
    ensure(
      this.monitor.requests > 0,
      "S3_NETWORK_MONITOR_INACTIVE"
    );

    ensure(
      this.monitor
        .expectedConflictResponses ===
        expectedConflictResponses,
      "S3_EXPECTED_CONFLICT_COUNT_MISMATCH"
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
        "S3_BROWSER_" +
          key.toUpperCase() +
          "_NONZERO"
      );
    }
  }

  finish(): void {
    this.#closing = true;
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

  const closed =
    new Promise<void>(
      resolvePromise => {
        child.once(
          "close",
          () => resolvePromise()
        );
      }
    );

  const activePortFile = join(
    profile,
    "DevToolsActivePort"
  );

  const deadline =
    Date.now() + 40_000;

  try {
    while (Date.now() < deadline) {
      ensure(
        !failed &&
          child.exitCode === null &&
          child.signalCode === null,
        "S3_BROWSER_EXITED_DURING_STARTUP"
      );

      if (existsSync(activePortFile)) {
        const lines = readFileSync(
          activePortFile,
          "utf8"
        ).trim().split(/\r?\n/);

        const port = Number(
          lines[0]
        );

        const path = lines[1];

        if (
          Number.isInteger(port) &&
            port > 0 &&
            port <= 65535 &&
            path &&
            /^\/devtools\/browser\/[a-fA-F0-9-]+$/
              .test(path)
        ) {
          const cdp =
            await Cdp.connect(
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

    throw new Error(
      "S3_BROWSER_START_TIMEOUT"
    );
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
      sleep(3_000),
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
      5_000
    ).catch(() => {});
  } finally {
    browser.cdp.close();
  }

  const exited =
    await Promise.race([
      browser.closed.then(
        () => true
      ),

      sleep(8_000).then(
        () => false
      ),
    ]);

  if (
    !exited &&
    browser.child.exitCode === null &&
    browser.child.signalCode === null
  ) {
    browser.child.kill();

    const stopped =
      await Promise.race([
        browser.closed.then(
          () => true
        ),

        sleep(5_000).then(
          () => false
        ),
      ]);

    ensure(
      stopped,
      "S3_BROWSER_CLOSE_UNCONFIRMED"
    );
  }
}

function controlledService(
  sourceRoot: string
): StudioService {
  const measured = (value: number) => ({
    state: "MEASURED",
    value,
    reason: null,
  });

  const sourceTree = () =>
    scanTree(sourceRoot).treeSha256;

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

  const native = {
    schDrc: measured(0),
    pcbDrc: measured(0),
    ratlines: measured(0),
    schWarningsIncluded: true,
    strictPcbPassed: true,
    complete: true,
    passed: true,
  };

  return {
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
            "S3 controlled browser service",
          runMode: "HALF_OFFLINE",
          userGuiSessions: 0,
          cliHeadlessSessions: 0,
          unknownOriginSessions: 0,
          message:
            "伴侣浏览器验收使用受控服务替身。",
        }
      ),

    audit: async () =>
      engineeringResult(
        "audit",
        "PASS",
        {
          message:
            "S3 伴侣浏览器验收 · 只读工程体检",

          originalTreeSha256:
            sourceTree(),

          originalChangedBytes: 0,

          modelRequested: "off",

          modelParticipation: "NONE",

          externalModelCalls: 0,

          support,

          native,

          observed: {
            componentCount: 21,
          },

          decoupling: [{
            capDesignator: "C2",
            icDesignator: "U2",
            measured: true,
            distanceMm: 2.034056,
            limitMm: 2.35,
            passed: true,
          }],

          railWidthFindings: [],

          findings: [],

          hardwareRelease: "HOLD",
        }
      ),

    verify: async () =>
      engineeringResult(
        "verify",
        "UNMEASURED",
        {
          message:
            "S3 伴侣浏览器验收 · 独立验签三态结果",

          originalTreeSha256:
            sourceTree(),

          originalChangedBytes: 0,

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
      ),

    create: async () => {
      throw new Error(
        "S3_UNEXPECTED_CREATE"
      );
    },

    repair: async () => {
      throw new Error(
        "S3_UNEXPECTED_REPAIR"
      );
    },

    migrate: async () => {
      throw new Error(
        "S3_UNEXPECTED_MIGRATE"
      );
    },
  };
}

function createProject(
  label: string
) {
  const holder =
    temporaryDirectory();

  const rawRoot = join(
    holder.root,
    label + "-source"
  );

  const rawWorkDir = join(
    holder.root,
    label + "-work"
  );

  mkdirSync(rawRoot);

  mkdirSync(rawWorkDir);

  const root =
    checkedDirectory(rawRoot);

  const workDir =
    checkedDirectory(rawWorkDir);

  const manifestCandidate = join(
    root,
    "sample.eprj3"
  );

  const markerPath = join(
    root,
    "marker.txt"
  );

  writeFileSync(
    manifestCandidate,
    '{"s3Browser":true}\n'
  );

  writeFileSync(
    markerPath,
    "initial\n"
  );

  const manifestPath =
    checkedRegular(
      manifestCandidate
    );

  return {
    root,

    workDir,

    manifestPath,

    markerPath,

    dispose: holder.dispose,
  };
}

async function createPage(
  browser: {
    cdp: Cdp;
  },
  server: StudioServer
): Promise<Page> {
  const target =
    await browser.cdp.call(
      "Target.createTarget",
      {
        url: "about:blank",
      }
    );

  const attached =
    await browser.cdp.call(
      "Target.attachToTarget",
      {
        targetId: target.targetId,
        flatten: true,
      }
    );

  const page = new Page(
    browser.cdp,
    attached.sessionId,
    server.origin
  );

  await page.enable();

  return page;
}

async function openReadyPage(
  browser: {
    cdp: Cdp;
  },
  server: StudioServer
): Promise<Page> {
  const page =
    await createPage(
      browser,
      server
    );

  await page.navigate(
    server.launchUrl
  );

  await page.wait(
    `document.readyState === "complete" &&
     shown("#studio")`,
    "S3_STUDIO_DOCUMENT_NOT_READY"
  );

  await page.viewport(
    DESKTOP.width,
    DESKTOP.height
  );

  return page;
}

async function capture(
  page: Page,
  output: string,
  browser: BrowserName,
  label: string,
  screenshots: Json[],
  focus?: string
): Promise<void> {
  const file = join(
    output,
    `${browser}-${label}.png`
  );

  const result =
    await page.screenshot(
      file,
      focus
    );

  screenshots.push(result);
}

async function verifyBrowser(
  browserName: BrowserName,
  executable: string,
  output: string
): Promise<Json> {
  const companionProject =
    createProject(
      browserName + "-companion"
    );

  const ordinaryProject =
    createProject(
      browserName + "-ordinary"
    );

  const staleProject =
    createProject(
      browserName + "-stale"
    );

  const binding = {
    manifestPath:
      companionProject.manifestPath,

    treeSha256:
      scanTree(
        companionProject.root
      ).treeSha256,
  };

  const companionService =
    controlledService(
      companionProject.root
    );

  const ordinaryService =
    controlledService(
      ordinaryProject.root
    );

  let companion: StudioServer | undefined;

  let ordinary: StudioServer | undefined;

  let stale: StudioServer | undefined;

  let browser:
    | Awaited<
        ReturnType<typeof launchBrowser>
      >
    | undefined;

  let companionPage: Page | undefined;

  let ordinaryPage: Page | undefined;

  let stalePage: Page | undefined;

  const screenshots: Json[] = [];

  try {
    companion =
      await startStudioServer({
        port: 0,

        workDir:
          companionProject.workDir,

        idleTimeoutMs: 0,

        service: companionService,

        companionProject: binding,
      });

    ordinary =
      await startStudioServer({
        port: 0,

        workDir:
          ordinaryProject.workDir,

        idleTimeoutMs: 0,

        service: ordinaryService,
      });

    browser =
      await launchBrowser(
        executable,
        temporaryDirectory().root
      );

    companionPage =
      await openReadyPage(
        browser,
        companion
      );

    await companionPage.wait(
      `text("#companion-message") === ${JSON.stringify(
        COMPANION_TEXT
      )} &&
       q("#companion-bar")
         .dataset.snapshotState === "CONFIRMED"`,
      "S3_COMPANION_CONFIRMED_NOT_VISIBLE"
    );

    const initial =
      await companionPage.evaluate<boolean>(
        `shown("#companion-bar") &&
         text("#companion-project-name")
           .includes("sample") &&
         text("#companion-bound-sha")
           .length > 10 &&
         text("#companion-snapshot-state")
           === "快照已核对"`
      );

    ensure(
      initial,
      "S3_COMPANION_BINDING_NOT_RENDERED"
    );

    await capture(
      companionPage,
      output,
      browserName,
      "companion-confirmed-desktop",
      screenshots
    );

    await companionPage.viewport(
      MOBILE.width,
      MOBILE.height
    );

    const mobile =
      await companionPage.evaluate<Json>(
        `({
          width: innerWidth,
          height: innerHeight,
          rootWidth:
            document.documentElement.scrollWidth,
          bodyWidth:
            document.body.scrollWidth,
          bar: shown("#companion-bar")
        })`
      );

    ensure(
      mobile.width === MOBILE.width &&
        mobile.height === MOBILE.height &&
        mobile.rootWidth <= mobile.width &&
        mobile.bodyWidth <= mobile.width &&
        mobile.bar,
      "S3_MOBILE_LAYOUT_INVALID"
    );

    await capture(
      companionPage,
      output,
      browserName,
      "companion-confirmed-mobile",
      screenshots
    );

    await companionPage.viewport(
      DESKTOP.width,
      DESKTOP.height
    );

    const desktop =
      await companionPage.evaluate<Json>(
        `({
          width: innerWidth,
          height: innerHeight,
          rootWidth:
            document.documentElement.scrollWidth,
          bodyWidth:
            document.body.scrollWidth
        })`
      );

    ensure(
      desktop.width === DESKTOP.width &&
        desktop.height === DESKTOP.height &&
        desktop.rootWidth <= desktop.width &&
        desktop.bodyWidth <= desktop.width,
      "S3_DESKTOP_LAYOUT_INVALID"
    );

    await companionPage.evaluate(
      `(() => {
        const original =
          window.fetch.bind(window);

        globalThis.__s3Requests = [];

        window.fetch = (
          input,
          init = {}
        ) => {
          const method =
            String(
              init.method ||
              (
                typeof input === "string"
                  ? "GET"
                  : input.method || "GET"
              )
            ).toUpperCase();

          const url =
            typeof input === "string"
              ? input
              : input.url;

          globalThis.__s3Requests.push({
            method,
            url
          });

          return original(
            input,
            init
          );
        };

        return true;
      })()`
    );

    const forbiddenIds = [
      "nav-repair",
      "nav-migrate",
      "nav-create",
      "nav-smt",
      "task-repair",
      "task-migrate",
      "task-create",
      "task-smt",
      "register-project",
      "sample-b02",
      "sample-b03",
      "repair-preview",
      "migrate-preview",
      "create-preview",
      "smt-submit",
      "models-clear",
      "save-model-A",
      "clear-model-A",
      "test-model-A",
      "save-model-B",
      "clear-model-B",
      "test-model-B",
    ];

    const closed =
      await companionPage.evaluate<boolean>(
        `[
          ${forbiddenIds.map(
            id => `"#${id}"`
          ).join(",")}
        ].every(selector => {
          const element = q(selector);

          return !!element &&
            element.disabled;
        })`
      );

    ensure(
      closed,
      "S3_FORBIDDEN_CONTROLS_OPEN"
    );

    await companionPage.evaluate(
      `(() => {
        const click =
          new MouseEvent(
            "click",
            {
              bubbles: true,
              cancelable: true
            }
          );

        for (const id of [
          "nav-repair",
          "nav-migrate",
          "nav-create",
          "nav-smt",
          "repair-preview",
          "migrate-preview",
          "create-preview",
          "smt-submit",
          "models-clear",
          "save-model-A",
          "clear-model-A",
          "test-model-A"
        ]) {
          q("#" + id)?.dispatchEvent(
            click
          );
        }

        q("#register-form")?.dispatchEvent(
          new Event(
            "submit",
            {
              bubbles: true,
              cancelable: true
            }
          )
        );

        q("#smt-form")?.dispatchEvent(
          new Event(
            "submit",
            {
              bubbles: true,
              cancelable: true
            }
          )
        );

        return true;
      })()`
    );

    await sleep(500);

    const forbiddenRequests =
      await companionPage.evaluate<number>(
        `globalThis.__s3Requests.filter(
          item => item.method !== "GET"
        ).length`
      );

    assert.equal(
      forbiddenRequests,
      0,
      "S3_FORBIDDEN_HTTP_REQUEST_EMITTED"
    );

    await companionPage.click(
      "#nav-audit"
    );

    await companionPage.click(
      "#audit-local"
    );

    await companionPage.wait(
      `idle &&
       text("#audit-result")
         .includes("PASS") &&
       text("#audit-result")
         .includes("0 B 已验证")`,
      "S3_AUDIT_NOT_ALLOWED"
    );

    await companionPage.click(
      "#verify-local"
    );

    await companionPage.wait(
      `idle &&
       text("#audit-result")
         .includes("UNMEASURED") &&
       text("#audit-native")
         .includes("采集失败")`,
      "S3_VERIFY_NOT_ALLOWED"
    );

    await companionPage.click(
      "#nav-system"
    );

    await companionPage.click(
      "#job-list button[data-job-id]"
    );

    await companionPage.click(
      "#view-job-report"
    );

    await companionPage.wait(
      `shown("#report-frame")`,
      "S3_REPORT_FRAME_NOT_VISIBLE"
    );

    await companionPage.frameReady(
      "report"
    );

    await capture(
      companionPage,
      output,
      browserName,
      "companion-report-confirmed",
      screenshots,
      "#viewer-panel"
    );

    await companionPage.click(
      "#nav-audit"
    );

    await companionPage.click(
      "#audit-local"
    ).catch?.(() => {});

    writeFileSync(
      companionProject.markerPath,
      "changed\n"
    );

    await companionPage.wait(
      `q("#companion-bar")
         .dataset.snapshotState === "CHANGED" &&
       text("#companion-drift-message")
         .includes(${JSON.stringify(DRIFT_TEXT)}) &&
       q("#audit-local").disabled &&
       q("#verify-local").disabled`,
      "S3_CHANGED_STATE_NOT_VISIBLE",
      20_000
    );

    await capture(
      companionPage,
      output,
      browserName,
      "companion-changed",
      screenshots
    );

    await companionPage.click(
      "#nav-system"
    );

    await companionPage.click(
      "#doctor-system"
    );

    await companionPage.wait(
      `idle &&
       text("#engine-status")
         .includes("已连接")`,
      "S3_DOCTOR_BLOCKED_AFTER_DRIFT"
    );

    await companionPage.click(
      "#job-list button[data-job-id]"
    );

    await companionPage.click(
      "#view-job-report"
    );

    await companionPage.wait(
      `shown("#report-frame")`,
      "S3_REPORT_VIEWER_BLOCKED_AFTER_DRIFT"
    );

    await companionPage.frameReady(
      "report"
    );

    await capture(
      companionPage,
      output,
      browserName,
      "companion-changed-report",
      screenshots,
      "#viewer-panel"
    );

    const moved =
      companionProject.root + "-moved";

    renameSync(
      companionProject.root,
      moved
    );

    mkdirSync(
      companionProject.root
    );

    writeFileSync(
      companionProject.manifestPath,
      '{"s3Browser":true}\n'
    );

    writeFileSync(
      companionProject.markerPath,
      "replacement\n"
    );

    await companionPage.wait(
      `q("#companion-bar")
         .dataset.snapshotState === "IDENTITY_CHANGED"`,
      "S3_IDENTITY_CHANGED_NOT_VISIBLE",
      20_000
    );

    await capture(
      companionPage,
      output,
      browserName,
      "companion-identity-changed",
      screenshots
    );

    rmSync(
      companionProject.root,
      {
        recursive: true,
        force: true,
      }
    );

    await companionPage.wait(
      `q("#companion-bar")
         .dataset.snapshotState === "UNAVAILABLE"`,
      "S3_UNAVAILABLE_NOT_VISIBLE",
      20_000
    );

    await capture(
      companionPage,
      output,
      browserName,
      "companion-unavailable",
      screenshots
    );

    const staleBindingTree =
      scanTree(
        staleProject.root
      ).treeSha256;

    const wrongTree =
      staleBindingTree === "0".repeat(64)
        ? "1".repeat(64)
        : "0".repeat(64);

    stale =
      await startStudioServer({
        port: 0,

        workDir:
          staleProject.workDir,

        idleTimeoutMs: 0,

        service:
          controlledService(
            staleProject.root
          ),

        companionProject: {
          manifestPath:
            staleProject.manifestPath,

          treeSha256: wrongTree,
        },
      });

    stalePage =
      await createPage(
        browser,
        stale
      );

    await stalePage.navigate(
      stale.launchUrl
    );

    await stalePage.viewport(
      DESKTOP.width,
      DESKTOP.height
    );

    await stalePage.wait(
      `shown("#session") &&
       q("#studio").hidden &&
       q("#companion-bar").hidden &&
       text("#session-message")
         .includes("绑定的源工程")`,
      "S3_STALE_BOOTSTRAP_MESSAGE_NOT_VISIBLE",
      20_000
    );

    await capture(
      stalePage,
      output,
      browserName,
      "companion-bootstrap-stale",
      screenshots,
      "#session"
    );

    const ordinaryPage =
      await openReadyPage(
        browser,
        ordinary
      );

    await ordinaryPage.fill(
      "#project-path",
      ordinaryProject.manifestPath
    );

    await ordinaryPage.click(
      "#register-project"
    );

    await ordinaryPage.wait(
      `idle &&
       !!q("#active-project").value`,
      "S3_ORDINARY_PROJECT_NOT_REGISTERED"
    );

    const ordinaryState =
      await ordinaryPage.evaluate<boolean>(
        `q("#companion-bar").hidden &&
         q("#nav-repair").disabled === false &&
         q("#nav-migrate").disabled === false &&
         q("#nav-create").disabled === false &&
         q("#nav-smt").disabled === false &&
         q("#models-clear").disabled === false &&
         q("#repair-preview").disabled === false`
      );

    ensure(
      ordinaryState,
      "S3_ORDINARY_REGRESSION"
    );

    await capture(
      ordinaryPage,
      output,
      browserName,
      "ordinary-comparison",
      screenshots
    );

    companionPage.verifyClean(1);

    ordinaryPage.verifyClean(0);

    stalePage.verifyClean(1);

    return {
      browser: browserName,

      verified: true,

      screenshots,

      assertions: {
        confirmed: true,
        mobileNoOverflow: true,
        desktopNoOverflow: true,
        auditAllowed: true,
        verifyAllowed: true,
        reportViewerAllowed: true,
        forbiddenNonGetRequests: 0,
        changedVisible: true,
        doctorAfterChanged: true,
        reportAfterChanged: true,
        identityChangedVisible: true,
        unavailableVisible: true,
        staleBootstrapVisible: true,
        ordinaryModeRestored: true,
      },

      monitor: {
        companion: companionPage.monitor,
        ordinary: ordinaryPage.monitor,
        stale: stalePage.monitor,
      },

      hardwareRelease: "HOLD",
    };
  } finally {
    companionPage?.finish();

    ordinaryPage?.finish();

    stalePage?.finish();

    if (browser) {
      await stopBrowser(browser);
    }

    if (stale) {
      await stale.close();
    }

    if (ordinary) {
      await ordinary.close();
    }

    if (companion) {
      await companion.close();
    }

    companionProject.dispose();

    ordinaryProject.dispose();

    staleProject.dispose();
  }
}

export async function verifyStudioCompanionBrowsers(
  requestedOutput?: string
): Promise<void> {
  const output =
    outputDirectory(requestedOutput);

  const results: Json[] = [];

  for (const browserName of [
    "chrome",
    "edge",
  ] as const) {
    try {
      const executable =
        locateBrowser(browserName);

      results.push(
        await verifyBrowser(
          browserName,
          executable,
          output
        )
      );
    } catch (error) {
      results.push({
        browser: browserName,
        verified: false,
        error: errorCode(error),
        screenshots: [],
      });
    }
  }

  const verified =
    results.length === 2 &&
    results.every(
      result =>
        result.verified === true
    );

  const report = {
    schemaVersion:
      "studio-companion-browser-evidence-v2",

    verified,

    generatedAtIso:
      new Date().toISOString(),

    scope: {
      browser:
        "REAL_LOCAL_CHROME_AND_EDGE",

      studioServer:
        "REAL_LOOPBACK_HTTP",

      stateSource:
        "GET_API_STATE_COMPANION",

      externalModelCalls: 0,

      realEdaExecutedByThisSuite:
        false,

      hardwareRelease: "HOLD",
    },

    browsers: results,
  };

  writePrivate(
    join(
      output,
      "studio-companion-browser-report.json"
    ),
    JSON.stringify(
      report,
      null,
      2
    ) + "\n"
  );

  console.log(
    JSON.stringify(
      {
        verified,

        output:
          relative(
            ROOT,
            output
          ).replaceAll("\\", "/"),

        browsers: results.map(
          result => ({
            browser: result.browser,
            verified: result.verified,
            error: result.error ?? null,
            screenshots:
              result.screenshots?.length ?? 0,
          })
        ),
      },
      null,
      2
    )
  );

  ensure(
    verified,
    "S3_STUDIO_COMPANION_BROWSER_ACCEPTANCE_FAILED"
  );
}

if (isEntry(import.meta.url)) {
  try {
    const args =
      process.argv.slice(2);

    ensure(
      args.length === 0 ||
        (
          args.length === 2 &&
          args[0] === "--out-dir" &&
          Boolean(args[1])
        ),
      "S3_BROWSER_ARGUMENTS_INVALID"
    );

    await verifyStudioCompanionBrowsers(
      args[1]
    );
  } catch (error) {
    console.error(
      "[S3 Companion Browser]",
      errorCode(error)
    );

    process.exitCode = 1;
  }
}

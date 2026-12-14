#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  spawn,
  type ChildProcess,
} from "node:child_process";

import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

import {
  tmpdir,
} from "node:os";

import {
  pathToFileURL,
} from "node:url";

import {
  setTimeout as sleep,
} from "node:timers/promises";

import {
  DEMO_NAME,
  PAGES_DIR,
  RELEASE_DIR,
  ROOT,
  ensureDirectory,
  isEntry,
  readRegular,
  sha256,
} from "./common.ts";

import {
  readSourceFiles,
  verifyDemoHtml,
} from "./demo.ts";

export interface DemoArtifactIdentity {
  bytes: number;
  sha256: string;
  sourceRebuilt: true;
  pagesIdentical: true;
}

export function verifyLocalDemoIdentity():
  DemoArtifactIdentity {
  const release = readRegular(
    join(RELEASE_DIR, DEMO_NAME)
  );

  const pages = readRegular(
    join(PAGES_DIR, "index.html")
  );

  assert(
    release.length > 0,
    "DEMO_RELEASE_EMPTY"
  );

  assert(
    release.equals(pages),
    "DEMO_PAGES_RELEASE_BYTES_MISMATCH"
  );

  const html = release.toString("utf8");

  assert(
    Buffer.from(html, "utf8").equals(release),
    "DEMO_RELEASE_INVALID_UTF8"
  );

  // Enforce the original pinned B02 evidence and rebuild
  // the current expected artifact without writing to disk.
  verifyDemoHtml(
    html,
    readSourceFiles()
  );

  return {
    bytes: release.length,
    sha256: sha256(release),
    sourceRebuilt: true,
    pagesIdentical: true,
  };
}

const BROWSERS = {
  chrome: {
    name: "Google Chrome",
    executable:
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  },

  edge: {
    name: "Microsoft Edge",
    executable:
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  },
} as const;

type BrowserId = keyof typeof BROWSERS;

type Params = Record<string, unknown>;

interface CdpResult {
  [key: string]: unknown;
}

interface CdpMessage {
  id?: number;
  sessionId?: string;
  method?: string;
  result?: CdpResult;
  error?: {
    code: number;
    message: string;
  };
  params?: Record<string, unknown>;
}

interface PendingCall {
  resolve: (value: CdpResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface ImageMeasurement {
  role: string;
  name: string;
  width: number;
  height: number;
}

interface Shot {
  name: string;
  bytes: number;
  width: number;
  height: number;
  sha256: string;
}

interface Observation {
  exceptions: string[];
  consoleErrors: string[];
  logErrors: string[];
  externalRequests: string[];
  webSockets: string[];
  blockedRequests: string[];
  onlineRequestCount: number;
  documentStatus: number | null;
}

interface BrowserReport {
  browser: BrowserId;
  product: string;
  mode: "offline-demo" | "online-readme";
  startedAt: string;
  finishedAt?: string;
  version?: unknown;
  demoSha256?: string;
  passed: boolean;
  cleanupConfirmed: boolean;
  checks: Record<string, unknown>;
  screenshots: Shot[];
  observation: Observation;
  errors: string[];
}

export type BrowserArguments =
  | {
      mode: "offline";
      outDir: string;
    }
  | {
      mode: "online";
      url: string;
      outputPng: string;
    };

function errorText(error: unknown): string {
  const message = error instanceof Error
    ? error.message
    : String(error);

  return message
    .replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g,
      "[PNG_DATA]")
    .replace(/file:\/\/\/[^\s"']+/gi,
      "[LOCAL_FILE]")
    .replace(/[A-Za-z]:[\\/][^\r\n"]+/g,
      "[LOCAL_PATH]")
    .slice(0, 1800);
}

function safeEvent(value: unknown): string {
  try {
    return errorText(
      JSON.stringify(value) ?? String(value)
    );
  } catch {
    return "EVENT_SERIALIZATION_FAILED";
  }
}

function within(parent: string, child: string): boolean {
  const r = relative(resolve(parent), resolve(child));

  return (
    r === "" ||
    (
      !isAbsolute(r) &&
      r !== ".." &&
      !r.startsWith(".." + sep)
    )
  );
}

function validateOutputDirectory(
  requested: string
): string {
  const absolute = resolve(requested);

  if (within(ROOT, absolute)) {
    const allowed = [
      join(ROOT, "dist"),
      join(ROOT, ".cache"),
      join(ROOT, ".tmp"),
    ];

    assert(
      allowed.some((dir) => within(dir, absolute)),
      "BROWSER_OUTPUT_MUST_BE_UNTRACKED"
    );
  }

  const actual = ensureDirectory(absolute);

  if (within(ROOT, actual)) {
    assert(
      [
        join(ROOT, "dist"),
        join(ROOT, ".cache"),
        join(ROOT, ".tmp"),
      ].some((dir) => within(dir, actual)),
      "BROWSER_OUTPUT_ALIAS_REJECTED"
    );
  }

  return actual;
}

export function parseBrowserArguments(
  args: readonly string[]
): BrowserArguments {
  if (args.length === 0) {
    return {
      mode: "offline",
      outDir: join(
        ROOT,
        "dist",
        "browser-evidence",
        new Date().toISOString().replace(/[:.]/g, "-")
      ),
    };
  }

  if (
    args.length === 2 &&
    args[0] === "--out-dir" &&
    args[1]?.trim()
  ) {
    return {
      mode: "offline",
      outDir: resolve(args[1]),
    };
  }

  if (
    args.length === 3 &&
    args[0] === "--capture-url" &&
    args[1] &&
    args[2]
  ) {
    const url = new URL(args[1]);

    assert.equal(url.protocol, "https:", "HTTPS_REQUIRED");

    assert(
      !url.username &&
        !url.password &&
        !url.search &&
        !url.port,
      "PUBLIC_URL_REQUIRED"
    );

    const repoPath = "/yangr8640-eng/veriboard-agent";

    const repositoryPage =
      url.hostname === "github.com" &&
      (
        url.pathname === repoPath ||
        url.pathname === repoPath + "/" ||
        url.pathname === repoPath + "/blob/main/README.md"
      );

    const pagesDemo =
      url.hostname === "yangr8640-eng.github.io" &&
      (
        url.pathname === "/veriboard-agent/" ||
        url.pathname === "/veriboard-agent"
      );

    assert(
      repositoryPage || pagesDemo,
      "EXPECTED_PUBLIC_VERIBOARD_URL"
    );

    assert(
      args[2].toLowerCase().endsWith(".png"),
      "OUTPUT_PNG_REQUIRED"
    );

    return {
      mode: "online",
      url: url.href,
      outputPng: resolve(args[2]),
    };
  }

  throw new Error(
    "USAGE: verify-browsers.ts " +
    "[--out-dir <directory>] | " +
    "[--capture-url <https_url> <output_png>]"
  );
}

function save(
  path: string,
  bytes: Buffer | string
): void {
  writeFileSync(path, bytes, {
    flag: "wx",
    flush: true,
    mode: 0o600,
  });
}

function saveJson(
  path: string,
  value: unknown
): void {
  save(path, JSON.stringify(value, null, 2) + "\n");
}

function newObservation(): Observation {
  return {
    exceptions: [],
    consoleErrors: [],
    logErrors: [],
    externalRequests: [],
    webSockets: [],
    blockedRequests: [],
    onlineRequestCount: 0,
    documentStatus: null,
  };
}

function safeNetworkLabel(raw: string): string {
  try {
    const url = new URL(raw);

    return (
      url.protocol +
      "//" +
      url.host +
      url.pathname
    ).slice(0, 400);
  } catch {
    return "[UNPARSEABLE_URL]";
  }
}

export function verifyPngBytes(
  bytes: Buffer
): {
  width: number;
  height: number;
} {
  assert(
    bytes.length > 40 &&
      bytes.subarray(0, 8).toString("hex") ===
        "89504e470d0a1a0a",
    "SCREENSHOT_PNG_INVALID"
  );

  assert.equal(
    bytes.subarray(12, 16).toString("ascii"),
    "IHDR"
  );

  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);

  assert(
    width > 0 &&
      height > 0 &&
      width <= 20000 &&
      height <= 20000,
    "SCREENSHOT_DIMENSIONS_INVALID"
  );

  assert.equal(
    bytes.subarray(-8, -4).toString("ascii"),
    "IEND"
  );

  return { width, height };
}

export function assertOfflineObservation(
  observation: Observation
): void {
  for (const key of [
    "exceptions",
    "consoleErrors",
    "logErrors",
    "externalRequests",
    "webSockets",
    "blockedRequests",
  ] as const) {
    assert.deepEqual(
      observation[key],
      [],
      "OFFLINE_BROWSER_FAILURE:" + key
    );
  }
}

class Cdp {
  private socket: WebSocket;

  private nextId = 1;

  private pending = new Map<number, PendingCall>();

  private sessionId = "";

  private observation: Observation;

  private online: boolean;

  private closed = false;

  constructor(
    socket: WebSocket,
    observation: Observation,
    online: boolean
  ) {
    this.socket = socket;
    this.observation = observation;
    this.online = online;

    socket.addEventListener("message", (event) => {
      try {
        const message = JSON.parse(
          String(event.data)
        ) as CdpMessage;

        this.receive(message);
      } catch (error) {
        this.observation.exceptions.push(
          "CDP_MESSAGE:" + errorText(error)
        );
      }
    });

    socket.addEventListener("close", () => {
      this.closed = true;

      this.rejectAll(
        new Error("CDP_CONNECTION_CLOSED")
      );
    });

    socket.addEventListener("error", () => {
      this.rejectAll(
        new Error("CDP_CONNECTION_ERROR")
      );
    });
  }

  private rejectAll(error: Error): void {
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }

    this.pending.clear();
  }

  private receive(message: CdpMessage): void {
    if (typeof message.id === "number") {
      const item = this.pending.get(message.id);

      if (!item) return;

      this.pending.delete(message.id);

      clearTimeout(item.timer);

      if (message.error) {
        item.reject(new Error(
          "CDP_ERROR:" +
          message.error.code +
          ":" +
          message.error.message
        ));
      } else {
        item.resolve(message.result ?? {});
      }

      return;
    }

    if (
      !this.sessionId ||
      message.sessionId !== this.sessionId
    ) {
      return;
    }

    const p = message.params ?? {};

    if (message.method === "Runtime.exceptionThrown") {
      this.observation.exceptions.push(
        safeEvent(p.exceptionDetails)
      );

      return;
    }

    if (
      message.method === "Runtime.consoleAPICalled" &&
      p.type === "error"
    ) {
      this.observation.consoleErrors.push(
        safeEvent(p.args)
      );

      return;
    }

    if (message.method === "Log.entryAdded") {
      const entry = p.entry as
        | Record<string, unknown>
        | undefined;

      if (entry?.level === "error") {
        this.observation.logErrors.push(
          safeEvent({
            source: entry.source,
            text: entry.text,
          })
        );
      }

      return;
    }

    if (message.method === "Network.requestWillBeSent") {
      const request = p.request as
        | Record<string, unknown>
        | undefined;

      const url = String(request?.url ?? "");

      if (/^(?:https?|wss?):/i.test(url)) {
        if (this.online) {
          this.observation.onlineRequestCount++;
        } else {
          this.observation.externalRequests.push(
            safeNetworkLabel(url)
          );
        }
      }

      return;
    }

    if (message.method === "Network.webSocketCreated") {
      if (!this.online) {
        this.observation.webSockets.push(
          safeNetworkLabel(String(p.url ?? ""))
        );
      }

      return;
    }

    if (
      message.method === "Network.loadingFailed" &&
      p.blockedReason &&
      !this.online
    ) {
      this.observation.blockedRequests.push(
        String(p.blockedReason)
      );

      return;
    }

    if (
      message.method === "Network.responseReceived" &&
      p.type === "Document"
    ) {
      const response = p.response as
        | Record<string, unknown>
        | undefined;

      if (typeof response?.status === "number") {
        this.observation.documentStatus =
          response.status;
      }
    }
  }

  static async connect(
    address: string,
    observation: Observation,
    online: boolean
  ): Promise<Cdp> {
    const socket = new WebSocket(address);

    await new Promise<void>((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => {
        try {
          socket.close();
        } catch {
          // No connected socket.
        }

        rejectOpen(new Error("CDP_CONNECT_TIMEOUT"));
      }, 12000);

      socket.addEventListener("open", () => {
        clearTimeout(timer);
        resolveOpen();
      }, { once: true });

      socket.addEventListener("error", () => {
        clearTimeout(timer);
        rejectOpen(new Error("CDP_CONNECT_FAILED"));
      }, { once: true });
    });

    return new Cdp(socket, observation, online);
  }

  async browser<T = CdpResult>(
    method: string,
    params: Params = {},
    timeoutMs = 15000
  ): Promise<T> {
    return this.send<T>(
      method,
      params,
      "",
      timeoutMs
    );
  }

  async page<T = CdpResult>(
    method: string,
    params: Params = {},
    timeoutMs = 15000
  ): Promise<T> {
    assert(this.sessionId, "CDP_PAGE_NOT_ATTACHED");

    return this.send<T>(
      method,
      params,
      this.sessionId,
      timeoutMs
    );
  }

  private send<T>(
    method: string,
    params: Params,
    sessionId: string,
    timeoutMs: number
  ): Promise<T> {
    if (
      this.closed ||
      this.socket.readyState !== WebSocket.OPEN
    ) {
      return Promise.reject(
        new Error("CDP_SOCKET_NOT_OPEN")
      );
    }

    const id = this.nextId++;

    return new Promise<T>((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);

        rejectCall(
          new Error("CDP_TIMEOUT:" + method)
        );
      }, timeoutMs);

      this.pending.set(id, {
        timer,

        resolve: (value) => {
          resolveCall(value as T);
        },

        reject: rejectCall,
      });

      try {
        this.socket.send(JSON.stringify({
          id,
          method,
          params,
          ...(sessionId ? { sessionId } : {}),
        }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);

        rejectCall(
          error instanceof Error
            ? error
            : new Error(String(error))
        );
      }
    });
  }

  async attachNewPage(): Promise<void> {
    const target = await this.browser<{
      targetId: string;
    }>("Target.createTarget", {
      url: "about:blank",
    });

    assert(target.targetId, "CDP_TARGET_MISSING");

    const attached = await this.browser<{
      sessionId: string;
    }>("Target.attachToTarget", {
      targetId: target.targetId,
      flatten: true,
    });

    assert(attached.sessionId, "CDP_SESSION_MISSING");

    this.sessionId = attached.sessionId;

    await this.page("Page.enable");
    await this.page("Runtime.enable");
    await this.page("Log.enable");
    await this.page("Network.enable");

    await this.page("Network.setCacheDisabled", {
      cacheDisabled: true,
    });

    await this.page("Page.bringToFront");

    await this.page(
      "Emulation.setFocusEmulationEnabled",
      { enabled: true }
    );

    if (!this.online) {
      await this.page("Network.setBlockedURLs", {
        urls: [
          "http://*",
          "https://*",
          "ws://*",
          "wss://*",
        ],
      });

      await this.page(
        "Network.emulateNetworkConditions",
        {
          offline: true,
          latency: 0,
          downloadThroughput: 0,
          uploadThroughput: 0,
        }
      );
    }

    await this.media("screen");
  }

  async viewport(
    width: number,
    height: number,
    scale = 1,
    mobile = false
  ): Promise<void> {
    await this.page(
      "Emulation.setDeviceMetricsOverride",
      {
        width,
        height,
        deviceScaleFactor: scale,
        mobile,
      }
    );
  }

  async media(
    media: "screen" | "print"
  ): Promise<void> {
    await this.page(
      "Emulation.setEmulatedMedia",
      {
        media,

        features: [
          {
            name: "prefers-reduced-motion",
            value: "reduce",
          },
        ],
      }
    );
  }

  async evaluate<T>(
    expression: string,
    timeoutMs = 20000
  ): Promise<T> {
    const reply = await this.page<{
      result: {
        value?: T;
      };
      exceptionDetails?: unknown;
    }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    }, timeoutMs);

    if (reply.exceptionDetails) {
      throw new Error(
        "PAGE_EVALUATION_FAILED:" +
        safeEvent(reply.exceptionDetails)
      );
    }

    return reply.result.value as T;
  }

  async waitFor(
    expression: string,
    timeoutMs = 20000
  ): Promise<void> {
    const end = Date.now() + timeoutMs;

    let lastError = "";

    while (Date.now() < end) {
      try {
        const ok = await this.evaluate<boolean>(
          expression,
          3000
        );

        if (ok === true) return;
      } catch (error) {
        lastError = errorText(error);
      }

      await sleep(100);
    }

    throw new Error(
      "PAGE_READY_TIMEOUT:" + lastError
    );
  }

  async navigate(
    url: string
  ): Promise<void> {
    const result = await this.page<{
      errorText?: string;
    }>("Page.navigate", { url }, 30000);

    assert(
      !result.errorText,
      "NAVIGATION_ERROR:" + result.errorText
    );

    const expected = JSON.stringify(url);

    if (this.online) {
      const origin = JSON.stringify(new URL(url).origin);

      await this.waitFor(
        `location.origin === ${origin} &&
         document.readyState === "complete"`,
        45000
      );
    } else {
      await this.waitFor(
        `location.href === ${expected} &&
         document.readyState === "complete" &&
         document.documentElement.dataset.demoReady === "true"`,
        25000
      );
    }

    await this.settle();
  }

  async settle(): Promise<void> {
    await this.evaluate(`(async () => {
      await document.fonts.ready;

      await new Promise(resolve =>
        requestAnimationFrame(() =>
          requestAnimationFrame(resolve)
        )
      );

      return true;
    })()`);
  }

  async key(
    key: "ArrowRight" | "Enter" | "Escape" | "Home" | "End"
  ): Promise<void> {
    const number = {
      ArrowRight: 39,
      Enter: 13,
      Escape: 27,
      Home: 36,
      End: 35,
    }[key];

    const common = {
      key,
      code: key,
      windowsVirtualKeyCode: number,
      nativeVirtualKeyCode: number,
    };

    await this.page("Input.dispatchKeyEvent", {
      type: "keyDown",
      ...common,
      ...(key === "Enter" ? { text: "\r" } : {}),
    });

    await this.page("Input.dispatchKeyEvent", {
      type: "keyUp",
      ...common,
    });

    await this.settle();
  }

  async screenshot(path: string): Promise<Shot> {
    await this.settle();

    const response = await this.page<{
      data: string;
    }>("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
    }, 30000);

    const bytes = Buffer.from(response.data, "base64");

    const dimensions = verifyPngBytes(bytes);

    save(path, bytes);

    const result = {
      name: basename(path),
      bytes: bytes.length,
      ...dimensions,
      sha256: sha256(bytes),
    };

    assert.equal(
      sha256(readRegular(path)),
      result.sha256,
      "SCREENSHOT_READBACK_FAILED"
    );

    return result;
  }

  disconnect(): void {
    if (
      this.socket.readyState === WebSocket.OPEN ||
      this.socket.readyState === WebSocket.CONNECTING
    ) {
      try {
        this.socket.close();
      } catch {
        // Browser may have already closed the connection.
      }
    }

    this.rejectAll(
      new Error("CDP_DISCONNECTED")
    );
  }
}

interface OwnedBrowser {
  child: ChildProcess;
  profile: string;
  tempRoot: string;
  exited: () => boolean;
  earlyError: () => string;
  stderrText: () => string;
}

function launchBrowser(
  id: BrowserId,
  online: boolean
): OwnedBrowser {
  const tempRoot = realpathSync(tmpdir());

  const profile = mkdtempSync(
    join(tempRoot, "vb-p01-browser-")
  );

  const executable = BROWSERS[id].executable;

  assert(existsSync(executable), "BROWSER_BINARY_MISSING:" + id);

  const args = [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-extensions",
    "--window-size=1720,1280",
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,

    ...(!online
      ? [
          "--allow-file-access-from-files",
          "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
        ]
      : []),

    "about:blank",
  ];

  const child = spawn(
    executable,
    args,
    {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    }
  );

  let exited = false;
  let earlyError = "";
  let stderr = "";

  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8"))
      .slice(-16000);
  });

  child.on("error", (error) => {
    earlyError = errorText(error);
  });

  child.on("close", () => {
    exited = true;
  });

  return {
    child,
    profile,
    tempRoot,
    exited: () => exited,
    earlyError: () => earlyError,
    stderrText: () => stderr,
  };
}

async function debuggerEndpoint(
  owned: OwnedBrowser
): Promise<string> {
  const deadline = Date.now() + 25000;

  const file = join(
    owned.profile,
    "DevToolsActivePort"
  );

  while (Date.now() < deadline) {
    if (owned.earlyError()) {
      throw new Error(
        "BROWSER_START_ERROR:" + owned.earlyError()
      );
    }

    if (owned.exited()) {
      throw new Error("BROWSER_EXITED_DURING_START");
    }

    if (existsSync(file)) {
      const text = readRegular(
        file,
        4096
      ).toString("utf8").trim();

      const match =
        /^([0-9]{1,5})\r?\n(\/devtools\/browser\/[a-f0-9-]+)$/i
          .exec(text);

      if (match) {
        const port = Number(match[1]);

        assert(
          port > 0 && port <= 65535,
          "CDP_PORT_INVALID"
        );

        return (
          "ws://127.0.0.1:" +
          port +
          match[2]!
        );
      }
    }

    const match = owned.stderrText().match(
      /DevTools listening on (ws:\/\/127\.0\.0\.1:[0-9]{1,5}\/devtools\/browser\/[a-f0-9-]+)/i
    );

    if (match?.[1]) {
      return match[1];
    }

    await sleep(100);
  }

  throw new Error("BROWSER_DEBUGGER_START_TIMEOUT");
}

async function waitForExit(
  owned: OwnedBrowser,
  timeoutMs: number
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (owned.exited()) return true;
    await sleep(100);
  }

  return owned.exited();
}

async function shutdownBrowser(
  owned: OwnedBrowser,
  cdp: Cdp | undefined
): Promise<void> {
  let forced = false;

  if (cdp && !owned.exited()) {
    try {
      await cdp.browser("Browser.close", {}, 2500);
    } catch {
      // Browser.close may disconnect before its response arrives.
    }
  }

  cdp?.disconnect();

  if (!(await waitForExit(owned, 5000))) {
    forced = true;

    if (
      owned.child.exitCode === null &&
      owned.child.signalCode === null
    ) {
      owned.child.kill();
    }
  }

  assert(
    await waitForExit(owned, 5000),
    "BROWSER_CLOSE_UNCONFIRMED_PROFILE_RETAINED"
  );

  const stat = lstatSync(owned.profile);

  assert(
    stat.isDirectory() &&
      !stat.isSymbolicLink(),
    "BROWSER_PROFILE_IDENTITY_INVALID"
  );

  const actual = realpathSync(owned.profile);

  assert.equal(
    dirname(actual),
    owned.tempRoot,
    "BROWSER_PROFILE_OUTSIDE_TEMP"
  );

  assert.equal(
    actual,
    resolve(owned.profile),
    "BROWSER_PROFILE_ALIAS"
  );

  assert(
    basename(actual).startsWith("vb-p01-browser-"),
    "BROWSER_PROFILE_PREFIX_INVALID"
  );

  assert(
    actual !== owned.tempRoot &&
      within(owned.tempRoot, actual),
    "BROWSER_PROFILE_CLEANUP_BOUNDARY"
  );

  rmSync(actual, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 250,
  });

  assert(
    !existsSync(actual),
    "BROWSER_PROFILE_CLEANUP_FAILED"
  );

  assert(
    !forced,
    "BROWSER_GRACEFUL_CLOSE_FAILED"
  );
}

const DOM_HELPERS = String.raw`
const id = name => {
  const element = document.getElementById(name);

  if (!element) throw new Error("DOM_ID_MISSING:" + name);

  return element;
};

const all = selector =>
  Array.from(document.querySelectorAll(selector));

const check = (condition, message) => {
  if (!condition) throw new Error(message);
};

const button = (root, text) => {
  const result = Array.from(root.querySelectorAll("button"))
    .find(item => item.textContent.trim() === text);

  check(result, "BUTTON_MISSING:" + text);
  check(!result.disabled, "BUTTON_DISABLED:" + text);

  return result;
};

const click = (root, text) => {
  button(root, text).click();
};

const settle = async () => {
  await document.fonts.ready;

  await new Promise(resolve =>
    requestAnimationFrame(() =>
      requestAnimationFrame(resolve)
    )
  );
};

const active = index => {
  const tab = id("tab-" + index);
  const panel = id("panel-" + index);

  check(
    tab.getAttribute("aria-selected") === "true",
    "TAB_NOT_SELECTED:" + index
  );

  check(
    !panel.hasAttribute("hidden"),
    "PANEL_HIDDEN:" + index
  );

  check(
    all("#tabs [aria-selected=true]").length === 1,
    "MULTIPLE_SELECTED_TABS"
  );

  return true;
};

const selectedLabels = () =>
  all("#panel-1 svg [data-pick].pcb-selected")
    .map(item => item.getAttribute("aria-label") || "");

const picture = async (element, role, expectedName) => {
  check(element instanceof HTMLImageElement, "IMAGE_MISSING:" + role);

  await element.decode();

  const images = JSON.parse(id("vb-images").textContent);

  check(
    Object.hasOwn(images, expectedName),
    "IMAGE_NOT_EMBEDDED:" + role
  );

  check(
    element.getAttribute("src") === images[expectedName],
    "IMAGE_SOURCE_WRONG:" + role
  );

  check(
    element.complete &&
      element.naturalWidth > 0 &&
      element.naturalHeight > 0,
    "IMAGE_DECODE_FAILED:" + role
  );

  const schematic = expectedName.includes("schematic");

  check(
    element.naturalWidth === (schematic ? 1600 : 814) &&
      element.naturalHeight === (schematic ? 773 : 672),
    "IMAGE_DIMENSIONS_WRONG:" + role
  );

  return {
    role,
    name: expectedName,
    width: element.naturalWidth,
    height: element.naturalHeight
  };
};
`;

async function ui<T>(
  cdp: Cdp,
  body: string,
  arg: unknown = null
): Promise<T> {
  return cdp.evaluate<T>(
    "(async () => {\n" +
    "const arg = " + JSON.stringify(arg) + ";\n" +
    DOM_HELPERS +
    "\n" +
    body +
    "\n})()"
  );
}

async function verifyKeyboard(cdp: Cdp) {
  await ui(cdp, `
    id("tab-0").click();
    id("tab-0").focus();

    check(
      document.activeElement === id("tab-0"),
      "INITIAL_TAB_FOCUS"
    );

    return true;
  `);

  await cdp.key("ArrowRight");

  const right = await ui<string>(cdp, `
    active(1);

    check(
      document.activeElement === id("tab-1"),
      "ARROWRIGHT_TAB_FOCUS"
    );

    return document.activeElement.id;
  `);

  await cdp.key("End");

  await ui(cdp, `
    active(5);

    check(
      document.activeElement === id("tab-5"),
      "END_TAB_FOCUS"
    );

    return true;
  `);

  await cdp.key("Home");

  await ui(cdp, `
    active(0);

    check(
      document.activeElement === id("tab-0"),
      "HOME_TAB_FOCUS"
    );

    return true;
  `);

  await cdp.key("ArrowRight");

  const target = await ui<string>(cdp, `
    active(1);

    click(id("panel-1"), "Diff 叠图");
    click(id("panel-1"), "清除选择");

    await settle();

    const components = all("#panel-1 svg [data-pick]")
      .filter(node =>
        (node.getAttribute("aria-label") || "")
          .startsWith("C2 ·")
      );

    check(components.length >= 1, "C2_FOCUS_TARGET_MISSING");

    const node = components[components.length - 1];

    node.focus();

    check(
      document.activeElement === node,
      "C2_SVG_FOCUS_FAILED"
    );

    check(
      selectedLabels().length === 0,
      "EXPECTED_CLEAR_SELECTION_BEFORE_ENTER"
    );

    return node.getAttribute("aria-label");
  `);

  await cdp.key("Enter");

  const enter = await ui(cdp, `
    const labels = selectedLabels();

    check(
      labels.some(label => label.startsWith("C2 ·")),
      "ENTER_DID_NOT_SELECT_C2"
    );

    check(
      id("live").textContent === arg,
      "ENTER_ANNOUNCEMENT_MISSING"
    );

    check(
      id("panel-1").querySelector("aside")
        .textContent.includes("MOVED"),
      "C2_DRAWER_NOT_OPEN"
    );

    return {
      selectedCount: labels.length,
      announcement: id("live").textContent
    };
  `, target);

  await cdp.key("Escape");

  const escape = await ui(cdp, `
    check(
      selectedLabels().length === 0,
      "ESCAPE_SELECTION_NOT_CLEARED"
    );

    check(
      all("#panel-1 svg .pcb-muted").length === 0,
      "ESCAPE_MUTED_ITEMS_REMAIN"
    );

    check(
      id("panel-1").querySelector("aside")
        .textContent.includes("图元详情"),
      "ESCAPE_DRAWER_NOT_RESET"
    );

    active(1);

    return {
      selectedCount: selectedLabels().length,
      mutedCount: all("#panel-1 svg .pcb-muted").length
    };
  `);

  return {
    protocol: "Input.dispatchKeyEvent",
    right,
    end: "tab-5",
    home: "tab-0",
    enter,
    escape,
  };
}

async function verifyPrint(cdp: Cdp) {
  const before = await ui<{
    tab: string;
    opened: boolean[];
    visible: number;
  }>(cdp, `
    id("tab-2").click();

    active(2);

    const first = id("panel-2").querySelector("details");

    if (first) first.open = true;

    const expand = button(
      id("hero-actions"),
      "长页全览"
    );

    expand.click();

    check(
      all("#panels > section")
        .every(node => !node.hasAttribute("hidden")),
      "LONG_PAGE_NOT_EXPANDED"
    );

    expand.click();

    active(2);

    return {
      tab: document.querySelector(
        "#tabs [aria-selected=true]"
      ).id,

      opened: all("details").map(node => node.open),

      visible: all("#panels > section")
        .filter(node => !node.hasAttribute("hidden"))
        .length
    };
  `);

  assert.equal(before.tab, "tab-2");
  assert.equal(before.visible, 1);

  await cdp.media("print");

  let during: unknown;

  try {
    during = await ui(cdp, `
      window.dispatchEvent(new Event("beforeprint"));

      await settle();

      const panels = all("#panels > section");
      const details = all("details");

      check(
        matchMedia("print").matches,
        "PRINT_MEDIA_NOT_ACTIVE"
      );

      check(
        panels.length === 6 &&
          panels.every(node =>
            !node.hasAttribute("hidden")
          ),
        "PRINT_PANELS_NOT_EXPANDED"
      );

      check(
        details.length > 0 &&
          details.every(node => node.open),
        "PRINT_DETAILS_NOT_EXPANDED"
      );

      check(
        getComputedStyle(id("tabs")).display === "none",
        "PRINT_NAVIGATION_VISIBLE"
      );

      return {
        panels: panels.length,
        details: details.length,
        allOpen: true,
        media: "print"
      };
    `);
  } finally {
    await cdp.media("screen");

    await cdp.evaluate(`
      window.dispatchEvent(new Event("afterprint"));
      true
    `);

    await cdp.settle();
  }

  const after = await ui<{
    tab: string;
    opened: boolean[];
    visible: number;
  }>(cdp, `
    active(2);

    check(
      matchMedia("screen").matches,
      "PRINT_SCREEN_MEDIA_NOT_RESTORED"
    );

    return {
      tab: document.querySelector(
        "#tabs [aria-selected=true]"
      ).id,

      opened: all("details").map(node => node.open),

      visible: all("#panels > section")
        .filter(node => !node.hasAttribute("hidden"))
        .length
    };
  `);

  assert.deepEqual(
    after,
    before,
    "PRINT_STATE_RESTORE_MISMATCH"
  );

  return {
    before,
    during,
    after,
    restored: true,
    mechanism:
      "Emulation.setEmulatedMedia + beforeprint/afterprint",
  };
}

async function verifyOffline(
  id: BrowserId,
  cdp: Cdp,
  report: BrowserReport,
  outDir: string
): Promise<void> {
  const demoPath = join(RELEASE_DIR, DEMO_NAME);

  const identity = verifyLocalDemoIdentity();

  report.demoSha256 = identity.sha256;

  report.checks.artifact = identity;

  const shot = async (name: string) => {
    const item = await cdp.screenshot(
      join(outDir, name)
    );

    report.screenshots.push(item);

    return item;
  };

  const prefix = id === "chrome"
    ? ""
    : "edge-";

  await cdp.viewport(1720, 1280);

  await cdp.navigate(pathToFileURL(demoPath).href);

  report.checks[id === "chrome" ? "D01" : "D02"] =
    await ui(cdp, `
      check(
        location.protocol === "file:",
        "EXPECTED_LOCAL_FILE"
      );

      check(
        document.documentElement.dataset.demoReady === "true",
        "DEMO_NOT_READY"
      );

      check(
        id("guide").textContent.includes("非现场实时执行"),
        "RECORDING_DISCLOSURE_MISSING"
      );

      check(
        navigator.onLine === false,
        "BROWSER_OFFLINE_MODE_NOT_ACTIVE"
      );

      return {
        ready: true,
        protocol: location.protocol,
        navigatorOnline: navigator.onLine,
        reducedMotion: matchMedia(
          "(prefers-reduced-motion: reduce)"
        ).matches
      };
    `);

  report.checks.D03 = await ui(cdp, `
    const metrics = id("guide-metrics").textContent;

    check(metrics.includes("0 错误"), "NATIVE_DRC");
    check(metrics.includes("11 项高优违规"), "BLOCKING_COUNT");
    check(metrics.includes("11 → 0"), "BLOCKING_TRANSITION");
    check(metrics.includes("9/9"), "LOCK_COUNT");
    check(metrics.includes("最大位移 0 mil"), "ZERO_MOVEMENT");

    check(
      id("guide-warning").textContent.includes("1 项 P2"),
      "REMAINING_P2_NOT_DISCLOSED"
    );

    check(
      all("[data-guide-step]").length === 4,
      "GUIDE_STEP_COUNT"
    );

    check(
      all("#tabs [role=tab]").length === 6,
      "TAB_COUNT"
    );

    return {
      metrics: all("#guide-metrics .guide-metric")
        .map(node => node.innerText),
      warning: id("guide-warning").textContent
    };
  `);

  const preview = await ui<ImageMeasurement>(cdp, `
    return picture(
      id("guide-preview"),
      "hero-after",
      "screenshots/pcb.png"
    );
  `);

  await cdp.evaluate("window.scrollTo(0, 0); true");

  await shot(id + "-hero.png");

  report.checks.D04 = await ui(cdp, `
    const text = id("guide-measure").textContent;

    check(text.includes("26.125 mm"), "C2_BEFORE_MM");
    check(text.includes("2.034 mm"), "C2_AFTER_MM");

    const explanation = id("guide-explain").textContent;

    check(
      explanation.includes("C1") &&
        explanation.includes("8.94 mm") &&
        explanation.includes("C2"),
      "DIAGNOSIS_AND_EXECUTION_CONFLATED"
    );

    check(
      id("guide-context").textContent.includes("27.617 mm"),
      "C2_CENTER_MOVEMENT_MISSING"
    );

    id("guide-toggle-preview").click();

    const before = await picture(
      id("guide-preview"),
      "hero-before",
      "screenshots/pcb-before.png"
    );

    id("guide-toggle-preview").click();

    const after = await picture(
      id("guide-preview"),
      "hero-after",
      "screenshots/pcb.png"
    );

    return {
      measure: text,
      explanation,
      before,
      after
    };
  `);

  const names = [
    "locate-01-c2.png",
    "locate-02-vbus.png",
    "locate-03-cc.png",
    "locate-04-uart.png",
  ];

  const results = [];

  for (let i = 0; i < 4; i++) {
    const geometrical = await ui(cdp, `
      const choices = all("[data-guide-step]");

      choices[arg].click();

      check(
        choices[arg].getAttribute("aria-pressed") === "true",
        "GUIDE_BUTTON_NOT_SELECTED:" + arg
      );

      check(
        choices.filter(node =>
          node.getAttribute("aria-pressed") === "true"
        ).length === 1,
        "GUIDE_MULTIPLE_SELECTIONS"
      );

      click(id("guide-actions"), "查看 PCB 几何叠图");

      await settle();

      active(1);

      const labels = selectedLabels();

      const drawer = id("panel-1")
        .querySelector("aside").textContent;

      check(labels.length > 0, "PCB_SELECTION_EMPTY");

      check(
        button(id("panel-1"), "Diff 叠图")
          .getAttribute("aria-pressed") === "true",
        "EXPECTED_OVERLAY_MODE"
      );

      const has = part =>
        labels.some(label => label.includes(part));

      if (arg === 0) {
        check(has("C2.1 · 3V3"), "C2_PAD1_MISSING");
        check(has("U2.4 · 3V3"), "U2_PAD4_MISSING");

        check(
          drawer.includes("2.034056"),
          "C2_EXACT_DISTANCE_MISSING"
        );

        check(
          all("#panel-1 svg text").some(node =>
            node.textContent.includes("C2 Δ 27.617 mm")
          ),
          "C2_MOVEMENT_ARROW_MISSING"
        );

        check(
          all("#panel-1 svg text").some(node =>
            node.textContent.includes("C2 · OLD")
          ),
          "C2_ORIGINAL_POSITION_MISSING"
        );
      }

      if (arg === 1) {
        check(
          has("VBUS L"),
          "VBUS_COPPER_NOT_SELECTED"
        );

        check(
          id("guide-measure").textContent.includes("20.0 mil"),
          "VBUS_DISPLAY_ROUNDING"
        );

        const row = all(
          '#panel-1 [aria-label="网络最小与主干线宽"] tbody tr'
        ).find(row =>
          row.cells[0].textContent.trim() === "VBUS"
        );

        check(row, "VBUS_TABLE_ROW_MISSING");

        check(
          row.cells[2].textContent.includes("5.5") &&
            row.cells[2].textContent.includes("19.9999"),
          "VBUS_ORIGINAL_MINIMUM_WIDTH_MISSING"
        );
      }

      if (arg === 2) {
        check(has("USB1 ·"), "USB1_NOT_SELECTED");
        check(has("USB_CC2"), "USB_CC2_NOT_SELECTED");

        check(
          id("guide-measure").textContent.includes("CC2 缺少 Rd"),
          "CC2_DIAGNOSIS_MISSING"
        );
      }

      if (arg === 3) {
        check(has("U2 ·"), "UART_U2_NOT_SELECTED");
        check(has("U3 ·"), "UART_U3_NOT_SELECTED");

        check(
          has("U2.9 · UART_MCU_TX_BRIDGE_RX"),
          "UART_MCU_TX_NET_MISSING"
        );

        check(
          has("U2.10 · UART_BRIDGE_TX_MCU_RX"),
          "UART_MCU_RX_NET_MISSING"
        );

        check(
          has("UART_TX_CLASH"),
          "UART_ORIGINAL_CONFLICT_MISSING"
        );
      }

      const svg = id("panel-1").querySelector("svg");

      const viewBox = svg.getAttribute("viewBox");

      check(
        viewBox.split(/\\s+/).length === 4 &&
          viewBox.split(/\\s+/).every(n =>
            Number.isFinite(Number(n))
          ),
        "PCB_VIEWBOX_INVALID"
      );

      id("panel-1").scrollIntoView({
        behavior: "instant",
        block: "start"
      });

      return {
        index: arg,
        title: id("guide-detail-title").textContent,
        measure: id("guide-measure").textContent,
        selectedCount: labels.length,
        mutedCount: all("#panel-1 svg .pcb-muted").length,
        viewBox,
        drawerHeading: id("panel-1")
          .querySelector("aside h3")?.textContent ?? null
      };
    `, i);

    await cdp.settle();

    await shot(prefix + names[i]!);

    const trace = await ui(cdp, `
      click(id("guide-actions"), "查看手册与证据链");

      await settle();

      active(2);

      const guide = JSON.parse(
        id("vb-guide-data").textContent
      );

      const expected = guide.steps[arg];

      const rows = all("#panel-2 tr.guide-target");

      check(
        rows.length === 1,
        "TRACE_HIGHLIGHT_COUNT:" + arg
      );

      check(
        rows[0].textContent.includes(expected.clauseTitle),
        "TRACE_HIGHLIGHT_WRONG_CLAUSE:" + arg
      );

      check(
        all("#panel-2 .stage").length === 4,
        "TRACE_STAGE_COUNT"
      );

      const citationRows = all(
        '#panel-2 [aria-label="证据引证"] tbody tr'
      );

      check(
        citationRows.length > 0 &&
          !citationRows[0].textContent.includes(
            "没有符合当前条件的记录"
          ),
        "TRACE_CITATIONS_MISSING"
      );

      if (arg === 0) {
        check(
          rows[0].textContent.includes("C1") &&
            rows[0].textContent.includes("8.94"),
          "TRACE_ORIGINAL_C1_DIAGNOSIS_MISSING"
        );
      }

      return {
        clause: expected.clauseTitle,
        citationRows: citationRows.length,
        stages: 4
      };
    `, i);

    results.push({
      geometric: geometrical,
      trace,
    });
  }

  report.checks.D05 = results[0]?.geometric;
  report.checks.D06 = results[0]?.trace;
  report.checks.D07 = results[1];
  report.checks.D08 = results[2];
  report.checks.D09 = results[3];
  report.checks.A10 = results;

  const pair = await ui<{
    images: ImageMeasurement[];
    svgCount: number;
    initialViewBox: string;
    zoomedViewBox: string;
  }>(cdp, `
    all("[data-guide-step]")[0].click();

    click(id("guide-actions"), "查看 PCB 几何叠图");

    await settle();

    const panel = id("panel-1");

    const layers = all("#panel-1 .layer-control input");

    check(layers.length === 6, "PCB_LAYER_COUNT");

    const countBefore = all(
      "#panel-1 svg [data-pick]"
    ).length;

    layers[0].click();

    const countOff = all(
      "#panel-1 svg [data-pick]"
    ).length;

    layers[0].click();

    const countRestored = all(
      "#panel-1 svg [data-pick]"
    ).length;

    check(
      countOff < countBefore &&
        countBefore === countRestored,
      "PCB_LAYER_TOGGLE_FAILED"
    );

    click(panel, "双栏 PNG + SVG");

    await settle();

    const images = all("#panel-1 .pcb-surface img");
    const svgs = all("#panel-1 .pcb-surface svg");

    check(images.length === 2, "PAIR_IMAGE_COUNT");
    check(svgs.length === 2, "PAIR_SVG_COUNT");

    const measured = [
      await picture(
        images[0],
        "pair-before",
        "screenshots/pcb-before.png"
      ),

      await picture(
        images[1],
        "pair-after",
        "screenshots/pcb.png"
      )
    ];

    const before = svgs[0].getAttribute("viewBox");

    check(
      before === svgs[1].getAttribute("viewBox"),
      "PAIR_INITIAL_VIEWBOX_NOT_SYNCED"
    );

    click(panel, "＋");

    await settle();

    const zoomed = svgs[0].getAttribute("viewBox");

    check(
      zoomed !== before &&
        zoomed === svgs[1].getAttribute("viewBox"),
      "PAIR_ZOOM_NOT_SYNCED"
    );

    click(panel, "适配板框");

    await settle();

    panel.scrollIntoView({
      behavior: "instant",
      block: "start"
    });

    return {
      images: measured,
      svgCount: svgs.length,
      initialViewBox: before,
      zoomedViewBox: zoomed
    };
  `);

  report.checks.D10 = pair;

  await cdp.viewport(1720, 1550);

  await shot(prefix + "pair-png-svg.png");

  await cdp.viewport(1720, 1280);

  const screenshots = await ui<ImageMeasurement[]>(cdp, `
    click(id("guide-more"), "四张原生工程导出图");

    await settle();

    active(5);

    const images = all("#panel-5 figure.shot img");

    check(images.length === 4, "SCREENSHOT_COUNT");

    const expected = [
      "screenshots/schematic.png",
      "screenshots/pcb.png",
      "screenshots/schematic-before.png",
      "screenshots/pcb-before.png"
    ];

    return Promise.all(
      images.map((image, index) =>
        picture(
          image,
          "original-" + index,
          expected[index]
        )
      )
    );
  `);

  report.checks.D11 = screenshots;

  report.checks.A11 = [
    ...pair.images,
    ...screenshots,
    preview,
  ];

  assert.equal(
    (report.checks.A11 as ImageMeasurement[]).length,
    7
  );

  report.checks.D12 = await ui(cdp, `
    click(id("guide-more"), "双模型盲审仲裁");

    await settle();

    active(3);

    const text = id("panel-3").textContent;

    check(
      text.includes("gpt-6.3-astra"),
      "CRITIC_A_IDENTITY"
    );

    check(
      text.includes("claude-opus-5-5"),
      "CRITIC_B_IDENTITY"
    );

    check(
      text.includes("e99b059d8ea3be3d0b55") &&
        text.includes("c56c7b4a1d7387638bd9"),
      "CRITIC_REQUEST_FINGERPRINTS"
    );

    check(
      text.includes("三方对齐矩阵"),
      "ARBITRATION_MATRIX_MISSING"
    );

    const hits = (text.match(/CACHE HIT/g) || []).length;

    check(hits === 2, "CRITIC_CACHE_HIT_COUNT");

    return {
      modelA: "gpt-6.3-astra",
      modelB: "claude-opus-5-5",
      cacheHits: hits,
      matrix: true
    };
  `);

  await shot(prefix + "dual-model.png");

  report.checks.D13 = await ui(cdp, `
    click(id("guide-more"), "查看 6 文件回滚实录");

    await settle();

    active(4);

    const text = id("panel-4").textContent;

    check(
      text.includes("BYTE-EXACT VERIFIED"),
      "ROLLBACK_NOT_VERIFIED"
    );

    check(text.includes("+39 bytes"), "ROLLBACK_BYTES");

    const rows = all(
      '#panel-4 [aria-label="回滚文件级对账"] tbody tr'
    );

    check(rows.length === 6, "ROLLBACK_FILE_COUNT");

    check(
      rows.every(row =>
        row.cells[4].textContent.trim() === "MATCH"
      ),
      "ROLLBACK_FILE_MISMATCH"
    );

    const hashes = all("#panel-4 code.hash");

    check(hashes.length === 21, "ROLLBACK_HASH_COUNT");

    check(
      hashes.every(node =>
        /^[a-f0-9]{64}$/.test(node.textContent.trim())
      ),
      "ROLLBACK_HASH_LENGTH"
    );

    const evidence = JSON.parse(
      id("vb-report-data").textContent
    );

    const a = evidence.rollbackAudit;

    check(
      a.baselineTreeSha256 === a.restoredTreeSha256 &&
        a.baselineTreeSha256 !== a.corruptedTreeSha256 &&
        a.cleanupVerified === true &&
        a.byteExactVerified === true,
      "ROLLBACK_TREE_STATE"
    );

    return {
      files: rows.length,
      hashCells: hashes.length,
      injectedBytes: a.injectedBytes,
      verified: true,
      baselineTreeSha256: a.baselineTreeSha256,
      restoredTreeSha256: a.restoredTreeSha256
    };
  `);

  await shot(prefix + "rollback.png");

  report.checks.D14 = await verifyKeyboard(cdp);

  report.checks.D17 = await verifyPrint(cdp);

  await cdp.viewport(390, 844, 2, true);

  await cdp.settle();

  const mobile = await ui<{
    pages: Array<{
      tab: number;
      clientWidth: number;
      scrollWidth: number;
    }>;

    modelNotes: {
      cards: number;
      notes: number;
      maxOverflowPx: number;
      longestTokenCanWrap: boolean;
    };

    dpr: number;
  }>(cdp, `
    const pages = [];

    let modelNotes = null;

    for (let index = 0; index < 6; index++) {
      id("tab-" + index).click();

      await settle();

      active(index);

      const root = document.documentElement;

      const clientWidth = root.clientWidth;
      const scrollWidth = root.scrollWidth;

      pages.push({
        tab: index,
        clientWidth,
        scrollWidth
      });

      if (index === 3) {
        const cards = all(
          "#panel-3 .pair > article.card"
        );

        const notes = all(
          "#panel-3 .pair > article.card ul > li"
        );

        check(
          cards.length === 2,
          "MOBILE_MODEL_CARD_COUNT"
        );

        check(
          notes.length > 0,
          "MOBILE_MODEL_NOTES_MISSING"
        );

        const measurements = notes.map((node, noteIndex) => {
          const style = getComputedStyle(node);

          return {
            noteIndex,
            clientWidth: node.clientWidth,
            scrollWidth: node.scrollWidth,

            overflowPx: Math.max(
              0,
              node.scrollWidth - node.clientWidth
            ),

            overflowWrap: style.overflowWrap,
            whiteSpace: style.whiteSpace,

            textLength: node.textContent.length
          };
        });

        const badNotes = measurements.filter(item =>
          item.clientWidth <= 0 ||
          item.textLength === 0 ||
          item.overflowPx > 0 ||
          item.overflowWrap !== "anywhere" ||
          item.whiteSpace === "nowrap" ||
          item.whiteSpace === "pre"
        );

        modelNotes = {
          cards: cards.length,
          notes: notes.length,

          maxOverflowPx: Math.max(
            ...measurements.map(item => item.overflowPx)
          ),

          longestTokenCanWrap: measurements.every(
            item => item.overflowWrap === "anywhere"
          )
        };

        if (badNotes.length) {
          throw new Error(
            "MOBILE_MODEL_NOTE_OVERFLOW:" +
            JSON.stringify({
              index,
              clientWidth,
              scrollWidth,
              badNotes: badNotes.slice(0, 8)
            })
          );
        }

        const badCards = cards
          .map((node, cardIndex) => ({
            cardIndex,
            clientWidth: node.clientWidth,
            scrollWidth: node.scrollWidth
          }))
          .filter(item =>
            item.clientWidth <= 0 ||
            item.scrollWidth > item.clientWidth
          );

        check(
          badCards.length === 0,
          "MOBILE_MODEL_CARD_OVERFLOW:" +
          JSON.stringify(badCards)
        );
      }

      if (scrollWidth > clientWidth) {
        const candidates = all("body *")
          .filter(node => {
            if (!(node instanceof HTMLElement)) {
              return false;
            }

            if (
              node.closest(
                ".table-wrapper, .tabbar, .pcb-surface"
              )
            ) {
              return false;
            }

            const rect = node.getBoundingClientRect();

            if (rect.width <= 0 || rect.height <= 0) {
              return false;
            }

            return (
              rect.right > clientWidth + 0.01 ||
              (
                node.clientWidth > 0 &&
                node.scrollWidth > node.clientWidth
              )
            );
          })
          .map(node => {
            const rect = node.getBoundingClientRect();
            const style = getComputedStyle(node);

            return {
              tag: node.tagName,
              id: node.id,
              class: String(node.className || ""),

              left: Number(rect.left.toFixed(2)),
              right: Number(rect.right.toFixed(2)),

              clientWidth: node.clientWidth,
              scrollWidth: node.scrollWidth,

              overflowPx: Math.max(
                0,
                node.scrollWidth - node.clientWidth
              ),

              overflowWrap: style.overflowWrap,
              whiteSpace: style.whiteSpace
            };
          })
          .sort((a, b) => b.overflowPx - a.overflowPx)
          .slice(0, 8);

        throw new Error(
          "MOBILE_OVERFLOW:" +
          JSON.stringify({
            index,
            clientWidth,
            scrollWidth,
            candidates
          })
        );
      }
    }

    id("tab-0").click();

    all("[data-guide-step]")[0].click();

    window.scrollTo(0, 0);

    await settle();

    check(
      modelNotes !== null,
      "MOBILE_MODEL_NOTES_CHECK_NOT_EXECUTED"
    );

    return {
      pages,
      modelNotes,
      dpr: devicePixelRatio
    };
  `);

  assert.equal(mobile.pages.length, 6);

  assert.equal(
    mobile.modelNotes.cards,
    2,
    "MOBILE_MODEL_CARD_COUNT"
  );

  assert(
    mobile.modelNotes.notes > 0,
    "MOBILE_MODEL_NOTES_EMPTY"
  );

  assert.equal(
    mobile.modelNotes.maxOverflowPx,
    0,
    "MOBILE_MODEL_NOTES_OVERFLOW"
  );

  assert.equal(
    mobile.modelNotes.longestTokenCanWrap,
    true,
    "MOBILE_LONG_TOKEN_WRAP_DISABLED"
  );

  assert(
    mobile.pages.every(
      (entry) =>
        entry.clientWidth === 390 &&
        entry.scrollWidth <= entry.clientWidth
    ),
    "MOBILE_LAYOUT_WIDTH"
  );

  assert.equal(mobile.dpr, 2);

  report.checks.D15 = mobile;

  await shot(id + "-mobile.png");

  await cdp.viewport(1720, 1280);

  await cdp.settle();

  const resources = await ui<string[]>(cdp, `
    const network = performance
      .getEntriesByType("resource")
      .map(entry => entry.name)
      .filter(name => /^(?:https?|wss?):/i.test(name));

    return network;
  `);

  assert.deepEqual(
    resources,
    [],
    "EXTERNAL_PERFORMANCE_RESOURCE"
  );

  await sleep(350);

  assertOfflineObservation(report.observation);

  assert.deepEqual(
    verifyLocalDemoIdentity(),
    identity,
    "DEMO_CHANGED_DURING_BROWSER_ACCEPTANCE"
  );

  report.checks.D16 = {
    externalRequests: 0,
    webSockets: 0,
    blockedRequests: 0,
    pageExceptions: 0,
    consoleErrors: 0,
    logErrors: 0,
    offlineMode: true,
    dnsRestriction: true,
    scope: "isolated page target",
  };

  report.checks.A09 = {
    screenshot: id + "-hero.png",
    dashboardValidated: true,
  };

  for (const number of [
    3, 4, 5, 6, 7, 8, 9,
    10, 11, 12, 13, 14, 15, 16, 17,
  ]) {
    const key = "D" + String(number).padStart(2, "0");

    assert(
      Object.hasOwn(report.checks, key),
      "BROWSER_GATE_NOT_EXECUTED:" + key
    );
  }
}

async function captureOnline(
  url: string,
  outputPng: string,
  cdp: Cdp,
  report: BrowserReport
): Promise<void> {
  await cdp.viewport(1720, 1280);

  await cdp.navigate(url);

  const expected = new URL(url);

  if (expected.hostname === "github.com") {
    await cdp.waitFor(`
      Array.from(
        document.querySelectorAll("article")
      ).some(article =>
        article.querySelector("h1") &&
        article.textContent.includes("VeriBoard") &&
        article.textContent.includes("在线交互体验")
      )
    `, 30000);

    const result = await cdp.evaluate<{
      title: string;
      heading: string;
      heroWidth: number;
      heroHeight: number;
      onlineLink: string;
      downloadLink: string;
    }>(`(async () => {
      const article = Array.from(
        document.querySelectorAll("article")
      ).find(item =>
        item.querySelector("h1") &&
        item.textContent.includes("VeriBoard") &&
        item.textContent.includes("在线交互体验")
      );

      if (!article) {
        throw new Error("README_ARTICLE_MISSING");
      }

      const heading = article.querySelector("h1");

      const links = Array.from(
        article.querySelectorAll("a[href]")
      );

      const online = links.find(link =>
        link.href ===
          "https://yangr8640-eng.github.io/veriboard-agent/"
      );

      const download = links.find(link =>
        link.href ===
          "https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.1-evidence/VeriBoard-Demo.html"
      );

      if (!online || !download) {
        throw new Error("README_PUBLIC_ENTRYPOINTS_MISSING");
      }

      const image = article.querySelector("img");

      if (!image) {
        throw new Error("README_HERO_MISSING");
      }

      const y = Math.max(
        0,
        article.getBoundingClientRect().top +
          scrollY -
          95
      );

      window.scrollTo({
        top: y,
        behavior: "instant"
      });

      await image.decode();

      await document.fonts.ready;

      if (!image.naturalWidth || !image.naturalHeight) {
        throw new Error("README_HERO_DECODE_FAILED");
      }

      return {
        title: document.title,
        heading: heading.textContent.trim(),
        heroWidth: image.naturalWidth,
        heroHeight: image.naturalHeight,
        onlineLink: online.href,
        downloadLink: download.href
      };
    })()`, 30000);

    report.checks.A16 = result;
  } else {
    await cdp.waitFor(`
      document.documentElement.dataset.demoReady === "true"
    `, 25000);

    report.checks.onlineDemo = await cdp.evaluate(`
      (async () => {
        const image = document.getElementById("guide-preview");

        if (!image) throw new Error("ONLINE_DEMO_PREVIEW_MISSING");

        await image.decode();

        window.scrollTo(0, 0);

        return {
          title: document.title,
          ready: true,
          previewWidth: image.naturalWidth,
          previewHeight: image.naturalHeight
        };
      })()
    `);
  }

  const finalLocation = await cdp.evaluate<{
    protocol: string;
    hostname: string;
    pathname: string;
  }>(`({
    protocol: location.protocol,
    hostname: location.hostname,
    pathname: location.pathname
  })`);

  assert.equal(finalLocation.protocol, "https:");
  assert.equal(finalLocation.hostname, expected.hostname);

  report.checks.location = finalLocation;

  const status = report.observation.documentStatus;

  assert(
    status !== null &&
      status >= 200 &&
      status < 300,
    "ONLINE_DOCUMENT_HTTP_STATUS"
  );

  report.screenshots.push(
    await cdp.screenshot(outputPng)
  );
}

async function runBrowser(
  id: BrowserId,
  options: BrowserArguments,
  outDir: string
): Promise<BrowserReport> {
  const online = options.mode === "online";

  const report: BrowserReport = {
    browser: id,
    product: BROWSERS[id].name,
    mode: online ? "online-readme" : "offline-demo",
    startedAt: new Date().toISOString(),
    passed: false,
    cleanupConfirmed: false,
    checks: {},
    screenshots: [],
    observation: newObservation(),
    errors: [],
  };

  let owned: OwnedBrowser | undefined;
  let cdp: Cdp | undefined;

  try {
    owned = launchBrowser(id, online);

    const endpoint = await debuggerEndpoint(owned);

    cdp = await Cdp.connect(
      endpoint,
      report.observation,
      online
    );

    report.version = await cdp.browser(
      "Browser.getVersion"
    );

    await cdp.attachNewPage();

    if (options.mode === "offline") {
      await verifyOffline(
        id,
        cdp,
        report,
        outDir
      );
    } else {
      await captureOnline(
        options.url,
        options.outputPng,
        cdp,
        report
      );
    }
  } catch (error) {
    report.errors.push(errorText(error));
  } finally {
    if (owned) {
      try {
        await shutdownBrowser(owned, cdp);
        report.cleanupConfirmed = true;
      } catch (error) {
        report.errors.push(errorText(error));
      }
    } else {
      cdp?.disconnect();
    }

    if (!online) {
      try {
        assertOfflineObservation(report.observation);
      } catch (error) {
        report.errors.push(errorText(error));
      }
    }
  }

  report.finishedAt = new Date().toISOString();

  report.passed =
    report.errors.length === 0 &&
    report.cleanupConfirmed;

  return report;
}

async function main(): Promise<void> {
  const options = parseBrowserArguments(
    process.argv.slice(2)
  );

  if (options.mode === "online") {
    const outDir = validateOutputDirectory(
      dirname(options.outputPng)
    );

    const outputPng = join(
      outDir,
      basename(options.outputPng)
    );

    const outputJson = outputPng.replace(
      /\.png$/i,
      ".json"
    );

    assert(
      !existsSync(outputPng) &&
        !existsSync(outputJson),
      "ONLINE_CAPTURE_TARGET_EXISTS"
    );

    const report = await runBrowser(
      "chrome",
      {
        ...options,
        outputPng,
      },
      outDir
    );

    saveJson(outputJson, report);

    console.log(JSON.stringify(report, null, 2));

    if (!report.passed) {
      process.exitCode = 1;
    }

    return;
  }

  const outDir = validateOutputDirectory(
    options.outDir
  );

  for (const name of [
    "chrome-report.json",
    "edge-report.json",
    "browser-report.json",
    "chrome-hero.png",
    "edge-hero.png",
  ]) {
    assert(
      !existsSync(join(outDir, name)),
      "USE_NEW_BROWSER_OUTPUT_DIRECTORY"
    );
  }

  const reports: BrowserReport[] = [];

  for (const id of ["chrome", "edge"] as const) {
    const report = await runBrowser(
      id,
      options,
      outDir
    );

    reports.push(report);

    saveJson(
      join(outDir, id + "-report.json"),
      report
    );

    console.log(JSON.stringify({
      browser: id,
      passed: report.passed,
      screenshots: report.screenshots.length,
      checks: Object.keys(report.checks),
      errors: report.errors,
      cleanupConfirmed: report.cleanupConfirmed,
    }, null, 2));
  }

  const firstIdentity = reports[0]?.checks.artifact as
    | DemoArtifactIdentity
    | undefined;

  const sameArtifact =
    reports.length === 2 &&
    firstIdentity !== undefined &&
    /^[a-f0-9]{64}$/.test(firstIdentity.sha256) &&
    Number.isSafeInteger(firstIdentity.bytes) &&
    firstIdentity.bytes > 0 &&
    reports.every((report) => {
      const current = report.checks.artifact as
        | DemoArtifactIdentity
        | undefined;

      return (
        current !== undefined &&
        current.sourceRebuilt === true &&
        current.pagesIdentical === true &&
        current.bytes === firstIdentity.bytes &&
        current.sha256 === firstIdentity.sha256 &&
        report.demoSha256 === firstIdentity.sha256
      );
    });

  const passed =
    sameArtifact &&
    reports.every((report) => report.passed);

  const result = {
    schemaVersion: "P0-1-BROWSER-2",
    node: process.versions.node,

    demoSha256: firstIdentity?.sha256 ?? null,
    demoBytes: firstIdentity?.bytes ?? null,

    sameArtifact,
    passed,

    browsers: reports,
  };

  saveJson(
    join(outDir, "browser-report.json"),
    result
  );

  console.log(JSON.stringify({
    passed,
    browsers: reports.length,

    demoSha256: result.demoSha256,
    demoBytes: result.demoBytes,

    sameArtifact,

    reportFile: "browser-report.json",

    shots: reports.reduce(
      (n, report) => n + report.screenshots.length,
      0
    ),
  }, null, 2));

  if (!passed) {
    process.exitCode = 1;
  }
}

if (isEntry(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(
      "[P0-1 Browser]",
      errorText(error)
    );

    process.exitCode = 1;
  }
}

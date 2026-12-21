import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
} from "node:fs";
import {
  tmpdir,
} from "node:os";
import {
  spawn,
} from "node:child_process";
import {
  createServer,
} from "node:net";
import {
  join,
} from "node:path";

import {
  sleep,
} from "./process.ts";

interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(
    type: string,
    listener: (event: {
      data?: unknown;
      error?: unknown;
    }) => void
  ): void;
}

interface CdpResponse {
  id: number;
  result?: unknown;
  error?: {
    code: number;
    message: string;
  };
  method?: string;
  params?: unknown;
}

type CdpEventHandler = (
  params: unknown
) => void;

function websocketConstructor(): new (
  url: string
) => WebSocketLike {
  const constructor = (
    globalThis as unknown as {
      WebSocket?: new (
        url: string
      ) => WebSocketLike;
    }
  ).WebSocket;

  if (!constructor) {
    throw new Error("B2_WEBSOCKET_UNAVAILABLE");
  }

  return constructor;
}

export class CdpClient {
  private readonly socket: WebSocketLike;
  private nextId = 1;

  private readonly pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (reason: unknown) => void;
    }
  >();

  private readonly listeners = new Map<
    string,
    Set<CdpEventHandler>
  >();

  private constructor(
    socket: WebSocketLike
  ) {
    this.socket = socket;

    this.socket.addEventListener(
      "message",
      (event) => {
        const raw = event.data;
        const text =
          typeof raw === "string"
            ? raw
            : String(raw ?? "");

        let message: CdpResponse;

        try {
          message = JSON.parse(text) as CdpResponse;
        } catch {
          return;
        }

        if (typeof message.id === "number") {
          const pending =
            this.pending.get(message.id);

          if (!pending) return;

          this.pending.delete(message.id);

          if (message.error) {
            pending.reject(
              new Error("B2_CDP_CALL_FAILED")
            );
          } else {
            pending.resolve(message.result);
          }

          return;
        }

        if (!message.method) return;

        const handlers =
          this.listeners.get(message.method);

        if (!handlers) return;

        for (const handler of handlers) {
          handler(message.params);
        }
      }
    );
  }

  public static async connect(
    websocketUrl: string
  ): Promise<CdpClient> {
    const socket = new (
      websocketConstructor()
    )(websocketUrl);

    await new Promise<void>((resolve, reject) => {
      if (socket.readyState === 1) {
        resolve();
        return;
      }

      socket.addEventListener(
        "open",
        () => resolve()
      );

      socket.addEventListener(
        "error",
        () => reject(
          new Error("B2_CDP_CONNECT_FAILED")
        )
      );
    });

    return new CdpClient(socket);
  }

  public on(
    method: string,
    handler: CdpEventHandler
  ): () => void {
    let handlers =
      this.listeners.get(method);

    if (!handlers) {
      handlers = new Set<CdpEventHandler>();
      this.listeners.set(method, handlers);
    }

    handlers.add(handler);

    return () => {
      handlers.delete(handler);
    };
  }

  public async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    const id = this.nextId++;

    const result = new Promise<unknown>(
      (resolve, reject) => {
        this.pending.set(id, {
          resolve,
          reject,
        });
      }
    );

    this.socket.send(
      JSON.stringify({
        id,
        method,
        params,
      })
    );

    return result as Promise<T>;
  }

  public async evaluate<T>(
    expression: string
  ): Promise<T> {
    const result = await this.call<{
      result: {
        value?: T;
      };
      exceptionDetails?: unknown;
    }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });

    if (result.exceptionDetails) {
      throw new Error(
        "B2_BROWSER_EVALUATION_FAILED"
      );
    }

    return result.result?.value as T;
  }

  public async navigate(
    url: string
  ): Promise<void> {
    await this.call("Page.navigate", {
      url,
    });
  }

  public async setViewport(
    width: number,
    height: number
  ): Promise<void> {
    await this.call(
      "Emulation.setDeviceMetricsOverride",
      {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      }
    );
  }

  public async screenshot(): Promise<Buffer> {
    const result = await this.call<{
      data: string;
    }>("Page.captureScreenshot", {
      format: "jpeg",
      quality: 78,
      fromSurface: true,
      captureBeyondViewport: false,
    });

    return Buffer.from(result.data, "base64");
  }

  public async close(): Promise<void> {
    if (this.socket.readyState !== 3) {
      this.socket.close();
    }
  }
}

async function freePort(): Promise<number> {
  const server = createServer();

  return new Promise((resolve, reject) => {
    server.once("error", reject);

    server.listen(
      0,
      "127.0.0.1",
      () => {
        const address = server.address();

        if (
          !address ||
          typeof address === "string"
        ) {
          server.close();
          reject(
            new Error("B2_CDP_PORT_FAILED")
          );
          return;
        }

        const port = address.port;

        server.close(() => resolve(port));
      }
    );
  });
}

async function fetchJson(
  url: string
): Promise<unknown> {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error("B2_CDP_HTTP_FAILED");
  }

  return response.json();
}

async function findPageTarget(
  port: number
): Promise<string> {
  const targets = await fetchJson(
    `http://127.0.0.1:${port}/json/list`
  );

  assert(Array.isArray(targets));

  const page = targets.find(
    (target) =>
      target &&
      typeof target === "object" &&
      (target as Record<string, unknown>).type === "page"
  ) as Record<string, unknown> | undefined;

  const websocketUrl =
    page?.webSocketDebuggerUrl;

  assert.equal(
    typeof websocketUrl,
    "string",
    "B2_CDP_PAGE_TARGET_MISSING"
  );

  return websocketUrl;
}

export interface ChromeSession {
  page: CdpClient;
  externalRequests: string[];
  close(): Promise<void>;
}

export async function launchChrome(
  executable: string
): Promise<ChromeSession> {
  const port = await freePort();

  const profile = mkdtempSync(
    join(tmpdir(), "vb-b2-browser-")
  );

  const child = spawn(
    executable,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--window-size=1280,720",
      "--remote-allow-origins=*",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-translate",
      "--disable-features=MediaRouter",
      "--disable-dev-shm-usage",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    {
      shell: false,
      windowsHide: true,
      stdio: "ignore",
    }
  );

  let launchError: unknown;

  child.once("error", (error) => {
    launchError = error;
  });

  const deadline = Date.now() + 30_000;

  while (Date.now() < deadline) {
    if (launchError) {
      throw launchError;
    }

    try {
      await fetchJson(
        `http://127.0.0.1:${port}/json/version`
      );
      break;
    } catch {
      await sleep(150);
    }
  }

  if (Date.now() >= deadline) {
    child.kill();
    throw new Error("B2_CHROME_START_TIMEOUT");
  }

  const websocketUrl =
    await findPageTarget(port);

  const page =
    await CdpClient.connect(websocketUrl);

  await page.call("Page.enable");
  await page.call("Runtime.enable");
  await page.call("Network.enable");

  const externalRequests: string[] = [];

  page.on(
    "Network.requestWillBeSent",
    (params) => {
      if (
        !params ||
        typeof params !== "object"
      ) {
        return;
      }

      const url = (params as {
        request?: {
          url?: string;
        };
      }).request?.url;

      if (
        typeof url !== "string" ||
        !/^https?:\/\//i.test(url)
      ) {
        return;
      }

      try {
        const parsed = new URL(url);

        const local =
          parsed.hostname === "127.0.0.1" ||
          parsed.hostname === "localhost" ||
          parsed.hostname === "::1";

        if (!local) {
          externalRequests.push(url);
        }
      } catch {
        externalRequests.push(url);
      }
    }
  );

  return {
    page,
    externalRequests,

    async close() {
      await page.close();

      child.kill();

      await new Promise<void>((resolve) => {
        let completed = false;

        const finish = () => {
          if (completed) return;

          completed = true;
          resolve();
        };

        const timer = setTimeout(
          finish,
          3_000
        );

        child.once("exit", () => {
          clearTimeout(timer);
          finish();
        });

        if (child.exitCode !== null) {
          clearTimeout(timer);
          finish();
        }
      });

      let removed = false;

      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          rmSync(profile, {
            recursive: true,
            force: true,
          });

          removed = true;
          break;
        } catch {
          await sleep(200);
        }
      }

      if (!removed) {
        throw new Error(
          "B2_CHROME_PROFILE_CLEANUP_FAILED"
        );
      }
    },
  };
}

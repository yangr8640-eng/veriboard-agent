import assert from "node:assert/strict";

import {
  spawn,
  spawnSync,
} from "node:child_process";

import {
  existsSync,
  readdirSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  checkedDirectory,
  checkedRegular,
  samePath,
} from "../../apps/project-workspace/src/tree.ts";

import {
  array,
  classifyFrame,
  HOST_VERSION,
  NdjsonFrames,
  object,
  plain,
  rpcResult,
  RPC_TIMEOUT,
  strictJson,
  TOOL_NAMES,
  verifyDiscovery,

  type Row,
  type ToolName,
} from "./protocol.ts";

export interface HostOptions {
  codexJs: string;
  root: string;
  home: string;
}

export interface Launch {
  command: string;
  args: string[];
}

export function isolatedEnvironment(
  home: string
): NodeJS.ProcessEnv {
  const permitted = new Set([
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "PATH",
    "PATHEXT",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "HOMEDRIVE",
    "HOMEPATH",
    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",
    "PROGRAMDATA",
    "COMMONPROGRAMFILES",
    "COMMONPROGRAMFILES(X86)",
    "COMMONPROGRAMW6432",
    "PROCESSOR_ARCHITECTURE",
    "NUMBER_OF_PROCESSORS",
    "OS",
    "LANG",
    "LC_ALL",
    "TZ",
    "TERM",
  ]);

  const env: NodeJS.ProcessEnv = Object.create(null);

  for (const [key, value] of Object.entries(process.env)) {
    if (
      value !== undefined &&
      permitted.has(key.toUpperCase())
    ) {
      env[key] = value;
    }
  }

  env.CODEX_HOME = checkedDirectory(home);

  for (const key of Object.keys(env)) {
    assert(
      !/(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|NODE_OPTIONS|NODE_TEST_CONTEXT)/i
        .test(key),
      "A1_ENVIRONMENT_POLICY"
    );
  }

  return env;
}

export function runNode(
  cwd: string,
  env: NodeJS.ProcessEnv,
  args: string[]
): Buffer {
  const processResult = spawnSync(
    process.execPath,
    args,
    {
      cwd: checkedDirectory(cwd),
      env,
      shell: false,
      windowsHide: true,
      timeout: 90_000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  assert(!processResult.error, "A1_CHILD_START_FAILED");

  assert.equal(
    processResult.status,
    0,
    "A1_CHILD_EXIT_FAILED"
  );

  assert.equal(processResult.signal, null);

  assert(
    Buffer.isBuffer(processResult.stdout) &&
      processResult.stdout.length > 0,
    "A1_CHILD_STDOUT_MISSING"
  );

  return processResult.stdout;
}

function decode(bytes: Buffer): string {
  return new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
}

export function checkEmptyHome(home: string): void {
  assert.deepEqual(
    readdirSync(checkedDirectory(home)),
    [],
    "A1_HOME_NOT_EMPTY"
  );
}

export function checkNoAuth(home: string): void {
  assert(
    !existsSync(join(checkedDirectory(home), "auth.json")),
    "A1_UNEXPECTED_HOST_AUTH"
  );
}

export function checkHostVersion(options: HostOptions): void {
  const result = runNode(
    options.root,
    isolatedEnvironment(options.home),
    [
      checkedRegular(options.codexJs),
      "--version",
    ]
  );

  assert.equal(
    decode(result).trim(),
    "codex-cli " + HOST_VERSION,
    "A1_HOST_VERSION"
  );
}

export function checkTransport(
  entry: Row,
  expected: Launch
): void {
  assert.equal(entry.name, "veriboard");

  assert.equal(entry.enabled, true);

  assert.equal(entry.disabled_reason, null);

  assert.equal(entry.startup_timeout_sec, 60);

  assert.equal(entry.tool_timeout_sec, 1800);

  const transport = object(entry.transport);

  assert.equal(transport.type, "stdio");

  assert.equal(transport.command, expected.command);

  assert.deepEqual(
    plain(transport.args),
    expected.args,
    "A1_HOST_ARGS"
  );

  assert.equal(transport.env, null);

  assert.deepEqual(plain(transport.env_vars), []);

  assert.equal(transport.cwd, null);

  assert(
    !expected.args.includes("--allow-apply"),
    "A1_APPLY_ENABLED"
  );
}

export function checkHostConfiguration(
  options: HostOptions,
  expected: Launch
): void {
  const env = isolatedEnvironment(options.home);

  const entry = checkedRegular(options.codexJs);

  const listing = array(
    strictJson(
      decode(
        runNode(options.root, env, [
          entry, "mcp", "list", "--json",
        ])
      )
    )
  );

  assert.equal(listing.length, 1, "A1_CONFIGURATION_COUNT");

  const listed = object(listing[0]);

  checkTransport(listed, expected);

  assert.equal(listed.auth_status, "unsupported");

  const configured = object(
    strictJson(
      decode(
        runNode(options.root, env, [
          entry, "mcp", "get", "veriboard", "--json",
        ])
      )
    )
  );

  checkTransport(configured, expected);

  assert.equal(configured.enabled_tools, null);

  assert.equal(configured.disabled_tools, null);

  checkNoAuth(options.home);
}

type AllowedMethod =
  | "initialize"
  | "mcpServerStatus/list"
  | "thread/start"
  | "mcpServer/tool/call";

interface Pending {
  id: number;
  resolve: (value: Row) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function startCodex(options: HostOptions) {
  const child = spawn(
    process.execPath,
    [
      checkedRegular(options.codexJs),
      "app-server",
      "--stdio",
    ],
    {
      cwd: checkedDirectory(options.root),
      env: isolatedEnvironment(options.home),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
    }
  );

  const decoder = new NdjsonFrames();

  const closed = Promise.withResolvers<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>();

  let pending: Pending | undefined;

  let sequence = 0;

  let stopped = false;

  let poison: Error | undefined;

  let threadId: string | undefined;

  let initialized = false;

  let discovered = false;

  let stderrBytes = 0;

  let stderrTail = "";

  let websocketFailureObserved = false;

  let notificationCount = 0;

  const calls: ToolName[] = [];

  function fail(code: string): void {
    poison ??= new Error(code);

    if (pending) {
      const current = pending;

      pending = undefined;

      clearTimeout(current.timer);

      current.reject(poison);
    }
  }

  function send(message: Row): void {
    if (poison) throw poison;

    assert(
      !stopped &&
        !child.stdin.destroyed &&
        child.stdin.writable,
      "A1_HOST_NOT_WRITABLE"
    );

    const frame = JSON.stringify(message) + "\n";

    assert(
      Buffer.byteLength(frame) <= 256 * 1024,
      "A1_REQUEST_TOO_LARGE"
    );

    child.stdin.write(frame, "utf8", (error) => {
      if (error) fail("A1_HOST_WRITE_FAILED");
    });
  }

  child.once("error", () => {
    fail("A1_HOST_START_FAILED");
  });

  child.stdin.on("error", () => {
    fail("A1_HOST_STDIN_FAILED");
  });

  child.stdout.on("error", () => {
    fail("A1_HOST_STDOUT_FAILED");
  });

  child.stderr.on("error", () => {
    fail("A1_HOST_STDERR_FAILED");
  });

  child.stderr.setEncoding("utf8");

  child.stderr.on("data", (chunk: string) => {
    stderrBytes += Buffer.byteLength(chunk);

    if (stderrBytes > 8 * 1024 * 1024) {
      fail("A1_STDERR_RESOURCE_LIMIT");

      return;
    }

    const text = stderrTail + chunk;

    if (
      /failed to connect to Responses WebSocket/i.test(text)
    ) {
      websocketFailureObserved = true;
    }

    stderrTail = text.slice(-512);
  });

  child.stdout.on("data", (chunk: Buffer) => {
    if (poison) return;

    try {
      for (const frame of decoder.push(chunk)) {
        const kind = classifyFrame(frame);

        if (kind === "notification") {
          notificationCount++;

          assert(
            notificationCount <= 100_000,
            "A1_NOTIFICATION_LIMIT"
          );

          assert(
            !/^turn\//.test(frame.method),
            "A1_UNEXPECTED_MODEL_TURN"
          );

          continue;
        }

        const current = pending;

        assert(
          current && current.id === frame.id,
          "A1_UNEXPECTED_RPC_ID"
        );

        pending = undefined;

        clearTimeout(current.timer);

        current.resolve(frame);
      }
    } catch {
      fail("A1_HOST_PROTOCOL_FAILURE");
    }
  });

  child.once("close", (code, signal) => {
    try {
      decoder.finish();
    } catch {
      fail("A1_HOST_TRUNCATED_OUTPUT");
    }

    if (!stopped || pending) {
      fail("A1_HOST_EARLY_EXIT");
    }

    closed.resolve({ code, signal });
  });

  async function request(
    method: AllowedMethod,
    params: Row,
    timeoutMs = RPC_TIMEOUT
  ): Promise<Row> {
    if (poison) throw poison;

    assert(!pending, "A1_CONCURRENT_RPC");

    const id = ++sequence;

    return new Promise<Row>((resolve, reject) => {
      const timer = setTimeout(() => {
        fail("A1_RPC_TIMEOUT");
      }, timeoutMs);

      pending = { id, resolve, reject, timer };

      try {
        send({ id, method, params });
      } catch {
        fail("A1_RPC_SEND_FAILED");
      }
    });
  }

  async function initialize(): Promise<void> {
    assert(!initialized);

    const result = rpcResult(
      await request(
        "initialize",
        {
          clientInfo: {
            name: "veriboard-a1-acceptance",
            version: "1.0.0",
          },
          capabilities: {
            experimentalApi: true,
          },
        },
        90_000
      )
    );

    assert(
      typeof result.userAgent === "string" &&
        result.userAgent.includes("/" + HOST_VERSION + " "),
      "A1_HOST_USER_AGENT"
    );

    assert.equal(result.platformOs, "windows");

    assert.equal(result.platformFamily, "windows");

    assert(
      typeof result.codexHome === "string" &&
        samePath(
          checkedDirectory(result.codexHome),
          options.home
        ),
      "A1_HOME_REDIRECTION"
    );

    send({
      method: "initialized",
      params: {},
    });

    initialized = true;
  }

  async function discover(): Promise<ToolName[]> {
    assert(initialized && !discovered);

    const names = verifyDiscovery(
      await request(
        "mcpServerStatus/list",
        { detail: "full" },
        120_000
      )
    );

    discovered = true;

    return names;
  }

  async function startThread(): Promise<void> {
    assert(discovered && !threadId);

    const result = rpcResult(
      await request(
        "thread/start",
        {
          cwd: options.root,
          ephemeral: true,
          sandbox: "read-only",
          approvalPolicy: "never",
        },
        120_000
      )
    );

    const thread = object(result.thread);

    assert(
      typeof thread.id === "string" &&
        /^[a-f0-9-]{36}$/i.test(thread.id),
      "A1_THREAD_ID"
    );

    assert.equal(thread.ephemeral, true);

    assert.equal(thread.cliVersion, HOST_VERSION);

    assert.equal(thread.status?.type, "idle");

    assert.deepEqual(plain(thread.turns), []);

    assert.equal(result.approvalPolicy, "never");

    assert.equal(result.sandbox?.type, "readOnly");

    assert.equal(result.sandbox?.networkAccess, false);

    assert(
      typeof thread.cwd === "string" &&
        samePath(
          checkedDirectory(thread.cwd),
          options.root
        ),
      "A1_THREAD_CWD"
    );

    checkNoAuth(options.home);

    threadId = thread.id;
  }

  async function call(
    tool: ToolName,
    args: Row = {}
  ): Promise<Row> {
    assert(threadId && discovered, "A1_THREAD_REQUIRED");

    assert(
      TOOL_NAMES.some((name) => name === tool),
      "A1_TOOL_NOT_REGISTERED"
    );

    calls.push(tool);

    return request(
      "mcpServer/tool/call",
      {
        server: "veriboard",
        threadId,
        tool,
        arguments: args,
      }
    );
  }

  async function close() {
    assert(!stopped, "A1_HOST_ALREADY_CLOSED");

    stopped = true;

    if (!child.stdin.destroyed) {
      child.stdin.end();
    }

    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      const outcome = await Promise.race([
        closed.promise,

        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error("A1_HOST_CLOSE_TIMEOUT"));
          }, 120_000);
        }),
      ]);

      assert.equal(outcome.code, 0, "A1_HOST_EXIT_CODE");

      assert.equal(outcome.signal, null, "A1_HOST_EXIT_SIGNAL");

      if (poison) throw poison;

      checkNoAuth(options.home);

      return {
        exitCode: 0 as const,
        signal: null,
        stdinEnded: true as const,
        websocketFailureObserved,
        notificationCount,
        stderrBytes,
        rpcRequests: sequence,
        toolCalls: [...calls],
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    initialize,
    discover,
    startThread,
    call,
    close,
  };
}

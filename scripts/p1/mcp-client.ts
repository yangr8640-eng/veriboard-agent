import assert from "node:assert/strict";

import {
  spawn,
} from "node:child_process";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  parseStrictExternalJson,
} from "../../apps/runtime/external.ts";

export type Json =
  Record<string, any>;

export function startMcp(
  args: string[],

  direct = false
) {
  const env = {
    ...process.env,
  };

  delete env.NODE_TEST_CONTEXT;

  const child = spawn(
    process.execPath,

    direct
      ? [
          "apps/mcp/src/index.ts",

          ...args,
        ]

      : [
          "apps/cli/src/index.ts",

          "mcp",

          ...args,
        ],

    {
      cwd: ROOT,

      env,

      shell: false,

      windowsHide: true,

      stdio: [
        "pipe",

        "pipe",

        "pipe",
      ],
    }
  );

  let sequence = 0;

  let buffer = "";

  let stderr = "";

  let poisoned: Error | null = null;

  const pending = new Map<
    number,

    {
      resolve: (value: Json) => void;

      reject: (value: Error) => void;

      timer: ReturnType<typeof setTimeout>;
    }
  >();

  function rejectAll(error: Error) {
    poisoned = error;

    for (const item of pending.values()) {
      clearTimeout(item.timer);

      item.reject(error);
    }

    pending.clear();
  }

  const closed = Promise.withResolvers<{
    code: number | null;

    signal: NodeJS.Signals | null;
  }>();

  child.stdout.setEncoding("utf8");

  child.stderr.setEncoding("utf8");

  child.stderr.on("data", (chunk: string) => {
    if (stderr.length < 65_536) {
      stderr += chunk;
    }
  });

  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;

    if (buffer.length > 4 * 1024 * 1024) {
      rejectAll(
        new Error("MCP_CLIENT_FRAME_LIMIT")
      );

      return;
    }

    for (;;) {
      const end = buffer.indexOf("\n");

      if (end < 0) break;

      const line = buffer.slice(0, end);

      buffer = buffer.slice(end + 1);

      try {
        const value = parseStrictExternalJson(
          line
        ) as Json;

        assert.equal(value.jsonrpc, "2.0");

        assert(
          Object.hasOwn(value, "result") !==
            Object.hasOwn(value, "error")
        );

        const item = pending.get(value.id);

        assert(
          item,

          "MCP_UNEXPECTED_STDOUT_FRAME"
        );

        pending.delete(value.id);

        clearTimeout(item.timer);

        item.resolve(value);
      } catch {
        rejectAll(
          new Error("MCP_STDOUT_NOT_PROTOCOL")
        );
      }
    }
  });

  child.once("error", () => {
    rejectAll(
      new Error("MCP_PROCESS_START_FAILED")
    );
  });

  child.stdin.on("error", () => {
    rejectAll(
      new Error("MCP_STDIN_ERROR")
    );
  });

  child.once("close", (code, signal) => {
    if (pending.size) {
      rejectAll(
        new Error("MCP_PROCESS_EARLY_EXIT")
      );
    }

    closed.resolve({ code, signal });
  });

  function send(frame: Json) {
    if (poisoned) throw poisoned;

    child.stdin.write(
      JSON.stringify(frame) + "\n"
    );
  }

  async function request(
    method: string,

    params: unknown = {},

    timeoutMs = 1_800_000
  ): Promise<Json> {
    if (poisoned) throw poisoned;

    const id = ++sequence;

    return new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);

        reject(
          new Error("MCP_REQUEST_TIMEOUT")
        );
      }, timeoutMs);

      pending.set(id, {
        resolve,

        reject,

        timer,
      });

      send({
        jsonrpc: "2.0",

        id,

        method,

        params,
      });
    });
  }

  async function initialize() {
    const response = await request(
      "initialize",

      {
        protocolVersion:
          "2025-06-18",

        capabilities: {},

        clientInfo: {
          name: "veriboard-acceptance",

          version: "1.0.0",
        },
      },

      30_000
    );

    assert.equal(
      response.result.protocolVersion,

      "2025-06-18"
    );

    send({
      jsonrpc: "2.0",

      method:
        "notifications/initialized",
    });

    return response.result;
  }

  async function call(
    name: string,

    args: Json = {}
  ): Promise<Json> {
    const response = await request(
      "tools/call",

      {
        name,

        arguments: args,
      }
    );

    assert(
      response.result && !response.error,

      "MCP_PROTOCOL_CALL_REJECTED"
    );

    const result = response.result;

    assert(
      result.content?.length === 1 &&

      result.content[0].type === "text"
    );

    const decoded = JSON.parse(
      result.content[0].text
    );

    assert.deepEqual(
      JSON.parse(
        JSON.stringify(
          result.structuredContent
        )
      ),

      decoded
    );

    assert.equal(
      decoded.hardwareRelease,

      "HOLD"
    );

    return {
      ...decoded,

      isError: result.isError === true,
    };
  }

  async function close() {
    child.stdin.end();

    let timer:
      | ReturnType<typeof setTimeout>
      | undefined;

    try {
      const outcome = await Promise.race([
        closed.promise,

        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(
              new Error(
                "MCP_SHUTDOWN_UNCONFIRMED"
              )
            ),

            120_000
          );
        }),
      ]);

      assert.equal(outcome.code, 0);

      assert.equal(outcome.signal, null);

      assert.equal(buffer, "");

      if (poisoned) throw poisoned;

      return {
        stderr,

        exitCode: outcome.code,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    request,

    initialize,

    call,

    close,

    get stderr() {
      return stderr;
    },
  };
}

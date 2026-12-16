import {
  parseStrictExternalJson,
} from "../../runtime/external.ts";

import {
  listTools,

  toolName,

  validateArguments,

  exact,
  object,

  requireMcp,

  McpFault,

  type Arguments,
  type Data,
  type ToolName,
} from "./schema.ts";

export const MAX_FRAME_BYTES =
  256 * 1024;

export const MAX_OUTPUT_BYTES =
  2 * 1024 * 1024;

export const MAX_PENDING = 8;

export const VERSIONS = Object.freeze([
  "2025-11-25",

  "2025-06-18",

  "2025-03-26",

  "2024-11-05",
]);

type RequestId = string | number;

interface Engine {
  call(
    name: ToolName,

    args: Arguments
  ): Promise<Data>;

  close(): void;
}

interface Pending {
  id: RequestId;

  started: boolean;

  cancelled: boolean;
}

function validId(
  id: unknown
): id is RequestId {
  return (
    (
      typeof id === "number" &&

      Number.isSafeInteger(id)
    ) ||

    (
      typeof id === "string" &&

      id.length <= 128 &&

      !/[\u0000-\u001f\u007f]/u.test(id)
    )
  );
}

function toolFailure(
  code: string
): Data {
  return {
    status: "MCP_TOOL_ERROR",

    error: code,

    hardwareRelease: "HOLD",
  };
}

/**
 * 无隐式网络或 EDA 能力。
 * 工程调用全部委托给注入的受控引擎。
 */
export class McpProtocol {
  readonly #engine: Engine;

  readonly #send: (message: Data) => void;

  readonly #pending =
    new Map<RequestId, Pending>();

  #phase:
    | "NEW"
    | "INITIALIZING"
    | "READY" = "NEW";

  #version = "";

  #tail: Promise<void> =
    Promise.resolve();

  #closing = false;

  #closed = false;

  constructor(
    engine: Engine,

    send: (message: Data) => void
  ) {
    this.#engine = engine;

    this.#send = send;
  }

  #reply(
    id: RequestId,

    result: Data
  ): void {
    this.#send({
      jsonrpc: "2.0",

      id,

      result,
    });
  }

  #error(
    id: RequestId | null,

    code: number,

    message: string
  ): void {
    this.#send({
      jsonrpc: "2.0",

      id,

      error: {
        code,

        message,
      },
    });
  }

  #toolReply(
    id: RequestId,

    value: Data,

    isError = false
  ): void {
    let text = JSON.stringify(value);

    /*
     * 较大结果只返回明确标注的摘要。
     * 不允许截断 JSON 或丢弃实际执行状态。
     */
    if (
      Buffer.byteLength(text, "utf8") >
        384 * 1024
    ) {
      value = {
        status: value.status,

        exitCode: value.exitCode,

        applied: value.applied ?? null,

        publicationCount:
          value.publicationCount ?? null,

        originalChangedBytes:
          value.originalChangedBytes ?? null,

        resultProject:
          value.resultProject ?? null,

        resultTreeSha256:
          value.resultTreeSha256 ?? null,

        preview: null,

        responseTruncated: true,

        error: "MCP_RESULT_LIMIT",

        hardwareRelease: "HOLD",
      };

      text = JSON.stringify(value);

      isError = true;
    }

    const structured =
      this.#version === "2025-11-25" ||
      this.#version === "2025-06-18";

    this.#reply(id, {
      content: [
        {
          type: "text",

          text,
        },
      ],

      ...(structured
        ? { structuredContent: value }
        : {}),

      isError,
    });
  }

  #enqueue(
    id: RequestId,

    name: ToolName,

    args: Arguments
  ): void {
    if (this.#pending.size >= MAX_PENDING) {
      this.#error(
        id,

        -32001,

        "MCP_QUEUE_FULL"
      );

      return;
    }

    const item: Pending = {
      id,

      started: false,

      cancelled: false,
    };

    this.#pending.set(id, item);

    this.#tail = this.#tail
      .then(async () => {
        if (item.cancelled || this.#closing) {
          this.#error(
            id,

            -32800,

            "REQUEST_CANCELLED_BEFORE_EXECUTION"
          );

          return;
        }

        item.started = true;

        try {
          const value =
            await this.#engine.call(
              name,

              args
            );

          const failed = [
            "INVALID_REQUEST",

            "EXECUTION_FAILED",

            "SESSION_UNCONFIRMED",

            "ORIGINAL_CHANGED",

            "ROLLBACK_FAILED",

            "ROLLED_BACK",

            "STALE_PLAN",
          ].includes(String(value.status));

          this.#toolReply(
            id,

            value,

            failed
          );
        } catch (error) {
          const code = error instanceof McpFault
            ? error.code

            : "MCP_TOOL_EXECUTION_FAILED";

          this.#toolReply(
            id,

            toolFailure(code),

            true
          );
        }
      })
      .finally(() => {
        this.#pending.delete(id);
      })
      .catch(() => {
        // 输出链路故障后禁止继续分派新的工程请求。
        this.#closing = true;
      });
  }

  #notification(
    method: string,

    params: unknown
  ): void {
    if (method === "notifications/initialized") {
      if (this.#phase !== "INITIALIZING") {
        return;
      }

      exact(
        params === undefined ? {} : params,

        ["_meta"]
      );

      this.#phase = "READY";

      return;
    }

    if (method === "notifications/cancelled") {
      const data = exact(
        params,

        ["requestId", "reason", "_meta"],

        ["requestId"]
      );

      if (!validId(data.requestId)) return;

      const pending = this.#pending.get(
        data.requestId
      );

      /*
       * 仅取消尚未启动的工程请求。
       * 已执行的 EDA 事务必须自行完成验证或回滚。
       */
      if (pending && !pending.started) {
        pending.cancelled = true;
      }
    }
  }

  accept(
    frame: Uint8Array | null
  ): void {
    if (this.#closing) return;

    if (
      frame === null ||
      frame.byteLength > MAX_FRAME_BYTES
    ) {
      this.#error(
        null,

        -32700,

        "FRAME_TOO_LARGE"
      );

      return;
    }

    let parsed: unknown;

    try {
      const raw = new TextDecoder(
        "utf-8",

        {
          fatal: true,

          ignoreBOM: true,
        }
      ).decode(frame);

      requireMcp(
        !raw.startsWith("\uFEFF")
      );

      parsed = parseStrictExternalJson(raw);
    } catch {
      this.#error(
        null,

        -32700,

        "PARSE_ERROR"
      );

      return;
    }

    let request: Data;

    try {
      request = exact(
        parsed,

        ["jsonrpc", "id", "method", "params"],

        ["jsonrpc", "method"]
      );

      requireMcp(
        request.jsonrpc === "2.0" &&

        typeof request.method === "string" &&

        request.method.length > 0 &&

        request.method.length <= 128
      );
    } catch {
      this.#error(
        null,

        -32600,

        "INVALID_REQUEST"
      );

      return;
    }

    const method = request.method as string;

    if (!Object.hasOwn(request, "id")) {
      try {
        this.#notification(
          method,

          request.params
        );
      } catch {
        // 合法 JSON-RPC 通知不产生响应帧。
      }

      return;
    }

    const id = request.id;

    if (!validId(id)) {
      this.#error(
        null,

        -32600,

        "INVALID_REQUEST_ID"
      );

      return;
    }

    if (this.#pending.has(id)) {
      this.#error(
        null,

        -32600,

        "DUPLICATE_INFLIGHT_ID"
      );

      return;
    }

    try {
      const params =
        request.params === undefined
          ? {}
          : object(request.params);

      if (Object.hasOwn(params, "_meta")) {
        object(params._meta);
      }

      if (method === "ping") {
        exact(params, ["_meta"]);

        this.#reply(id, {});

        return;
      }

      if (method === "initialize") {
        if (this.#phase !== "NEW") {
          this.#error(
            id,

            -32600,

            "ALREADY_INITIALIZED"
          );

          return;
        }

        const p = exact(
          params,

          [
            "protocolVersion",

            "capabilities",

            "clientInfo",

            "_meta",
          ],

          [
            "protocolVersion",

            "capabilities",

            "clientInfo",
          ]
        );

        const client = object(p.clientInfo);

        object(p.capabilities);

        requireMcp(
          typeof client.name === "string" &&
            client.name.length > 0 &&

          typeof client.version === "string" &&
            client.version.length > 0 &&

          typeof p.protocolVersion === "string" &&

          /^\d{4}-\d{2}-\d{2}$/
            .test(p.protocolVersion)
        );

        this.#version = VERSIONS.includes(
          p.protocolVersion
        )
          ? p.protocolVersion

          : VERSIONS[0]!;

        this.#phase = "INITIALIZING";

        this.#reply(id, {
          protocolVersion:
            this.#version,

          capabilities: {
            tools: {
              listChanged: false,
            },
          },

          serverInfo: {
            name: "veriboard",

            version: "1.0.0",
          },

          instructions:
            "先调用 veriboard_doctor 获取已登记别名。" +
            "所有模型关闭。ECO 默认只预演。" +
            "按条修改或迁移子集须重新预演并由用户确认。" +
            "只发布隔离副本，硬件放行保持 HOLD。",
        });

        return;
      }

      if (this.#phase !== "READY") {
        this.#error(
          id,

          -32002,

          "SERVER_NOT_INITIALIZED"
        );

        return;
      }

      if (method === "tools/list") {
        exact(
          params,

          ["cursor", "_meta"]
        );

        requireMcp(
          params.cursor === undefined ||
            params.cursor === ""
        );

        this.#reply(id, {
          tools: listTools(),
        });

        return;
      }

      if (method === "tools/call") {
        const p = exact(
          params,

          ["name", "arguments", "_meta"],

          ["name"]
        );

        const name = toolName(p.name);

        const args = validateArguments(
          name,

          p.arguments === undefined
            ? {}

            : p.arguments
        );

        this.#enqueue(
          id,

          name,

          args
        );

        return;
      }

      this.#error(
        id,

        -32601,

        "METHOD_NOT_FOUND"
      );
    } catch (error) {
      this.#error(
        id,

        -32602,

        error instanceof McpFault
          ? error.code

          : "INVALID_PARAMS"
      );
    }
  }

  async idle(): Promise<void> {
    await this.#tail;
  }

  stopAccepting(): void {
    this.#closing = true;

    for (const pending of this.#pending.values()) {
      if (!pending.started) {
        pending.cancelled = true;
      }
    }
  }

  async close(): Promise<void> {
    this.stopAccepting();

    await this.#tail;

    if (!this.#closed) {
      this.#closed = true;

      this.#engine.close();
    }
  }
}

/**
 * 按字节限制帧长度。UTF-8 字符可以跨任意数据块。
 * 超长行丢弃至下一个 LF，仅报告一次解析错误。
 */
export async function* readFrames(
  stream: AsyncIterable<Uint8Array>
): AsyncGenerator<Uint8Array | null> {
  const buffer = Buffer.allocUnsafe(
    MAX_FRAME_BYTES + 1
  );

  let used = 0;

  let overflow = false;

  for await (const chunk of stream) {
    let start = 0;

    while (start < chunk.byteLength) {
      const split = chunk.indexOf(
        0x0a,

        start
      );

      const end = split < 0
        ? chunk.byteLength
        : split;

      const length = end - start;

      if (!overflow) {
        if (used + length > buffer.length) {
          overflow = true;
        } else {
          buffer.set(
            chunk.subarray(start, end),

            used
          );

          used += length;
        }
      }

      if (split < 0) break;

      if (
        !overflow &&
        used > 0 &&
        buffer[used - 1] === 0x0d
      ) {
        used--;
      }

      if (
        overflow ||
        used > MAX_FRAME_BYTES
      ) {
        yield null;
      } else if (used > 0) {
        yield Buffer.from(
          buffer.subarray(0, used)
        );
      }

      used = 0;

      overflow = false;

      start = split + 1;
    }
  }

  /*
   * MCP stdio 要求 LF 终止。
   * 最后一帧截断时禁止执行其中的工程请求。
   */
  if (overflow || used > 0) {
    yield null;
  }
}

#!/usr/bin/env node

import {
  once,
} from "node:events";

import type {
  McpProtocol,
} from "./protocol.ts";

export async function runMcpCli(
  argv: readonly string[]
): Promise<number> {
  const stdout = process.stdout;

  const output = stdout.write.bind(stdout);

  const originalWrite = stdout.write;

  const redirect =
    process.stderr.write.bind(process.stderr);

  stdout.write =
    redirect as typeof stdout.write;

  let protocol: McpProtocol | undefined;

  let stopped = false;

  let broken = false;

  let exitCode = 0;

  let lastWrite: Promise<void> =
    Promise.resolve();

  const interruption = new AbortController();

  function stop(): void {
    if (stopped) return;

    stopped = true;

    interruption.abort();

    protocol?.stopAccepting();

    if (!process.stdin.destroyed) {
      process.stdin.destroy();
    }
  }

  function outputFailed(): void {
    broken = true;

    exitCode = 20;

    stop();
  }

  async function drain(): Promise<void> {
    if (
      !broken &&
      !stopped &&
      stdout.writableNeedDrain
    ) {
      try {
        await once(
          stdout,

          "drain",

          {
            signal: interruption.signal,
          }
        );
      } catch {
        if (!stopped) {
          outputFailed();
        }
      }
    }
  }

  stdout.on(
    "error",

    outputFailed
  );

  process.on("SIGINT", stop);

  process.on("SIGTERM", stop);

  try {
    if (
      Number(
        process.versions.node.split(".")[0]
      ) !== 24
    ) {
      process.stderr.write(
        "[VeriBoard MCP] NODE_24_REQUIRED\n"
      );

      exitCode = 11;
    } else {
      const {
        McpEngine,

        parseMcpOptions,
      } = await import("./engine.ts");

      const {
        McpProtocol,

        readFrames,

        MAX_OUTPUT_BYTES,
      } = await import("./protocol.ts");

      if (!stopped) {
        const options =
          parseMcpOptions(argv);

        const engine = new McpEngine(
          options
        );

        protocol = new McpProtocol(
          engine,

          (message) => {
            if (broken) return;

            const line =
              JSON.stringify(message) + "\n";

            if (
              Buffer.byteLength(
                line,

                "utf8"
              ) > MAX_OUTPUT_BYTES ||

              stdout.writableLength >
                4 * MAX_OUTPUT_BYTES
            ) {
              outputFailed();

              return;
            }

            lastWrite = new Promise<void>(
              (resolve) => {
                try {
                  output(
                    line,

                    "utf8",

                    (error) => {
                      if (error) {
                        outputFailed();
                      }

                      resolve();
                    }
                  );
                } catch {
                  outputFailed();

                  resolve();
                }
              }
            );
          }
        );

        for await (
          const frame of readFrames(
            process.stdin
          )
        ) {
          if (stopped) break;

          protocol.accept(frame);

          await drain();
        }
      }
    }
  } catch {
    if (!stopped) {
      exitCode = 20;

      process.stderr.write(
        "[VeriBoard MCP] SERVER_FAILURE\n"
      );
    }
  } finally {
    try {
      /*
       * 必须先等待工程服务完成会话关闭、
       * 独立验签或隔离副本回滚。
       */
      await protocol?.close();

      /*
       * Node Writable 保持写入顺序。
       * 等待最后一个已提交协议帧完成。
       */
      let timer:
        | ReturnType<typeof setTimeout>
        | undefined;

      try {
        await Promise.race([
          lastWrite,

          new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              outputFailed();

              resolve();
            }, 10_000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }

      // 让与最后一次 write 回调关联的 error 事件完成。
      await new Promise<void>(
        (resolve) => setImmediate(resolve)
      );
    } catch {
      exitCode = 20;

      process.stderr.write(
        "[VeriBoard MCP] SHUTDOWN_FAILED\n"
      );
    } finally {
      stdout.write = originalWrite;

      process.off("SIGINT", stop);

      process.off("SIGTERM", stop);

      if (!broken) {
        stdout.off(
          "error",

          outputFailed
        );
      }
    }
  }

  if (broken) {
    process.stderr.write(
      "[VeriBoard MCP] STDIO_OUTPUT_FAILED\n"
    );

    return 20;
  }

  return exitCode;
}

if (import.meta.main) {
  process.exitCode = await runMcpCli(
    process.argv.slice(2)
  );
}

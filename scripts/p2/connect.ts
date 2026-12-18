#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  createInterface,
} from "node:readline/promises";

import {
  stdin,
  stdout,
} from "node:process";

import {
  resolve,
} from "node:path";

import {
  LcedaCliAdapter,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  checkedRegular,
} from "../../apps/project-workspace/src/tree.ts";

import {
  runStudioCli,
} from "../studio/run.ts";

import {
  discover,
  prepareSelection,
  confirmSelection,
} from "./discovery.ts";

async function main(
  args: readonly string[]
): Promise<number> {
  assert(
    args.length === 2 &&
      args[0] === "--bin" &&
      Boolean(args[1]),

    "P2_BIN_REQUIRED"
  );

  assert(
    stdin.isTTY && stdout.isTTY,

    "P2_INTERACTIVE_TERMINAL_REQUIRED"
  );

  const bin = checkedRegular(
    resolve(args[1]!)
  );

  const adapter = new LcedaCliAdapter(bin);

  async function sessions() {
    const response = await adapter.listSessions();

    assert(
      response.ok &&
        Array.isArray(response.value),

      "P2_SESSION_DISCOVERY_FAILED"
    );

    return response.value;
  }

  const candidates = discover(
    await sessions()
  );

  if (candidates.length === 0) {
    console.log(
      "没有可接入的本地 .eprj3 桌面工程。"
    );

    console.log(
      "请在嘉立创EDA中打开已保存的本地工程，或使用普通 Studio 手工登记。"
    );

    return 0;
  }

  const terminal = createInterface({
    input: stdin,
    output: stdout,
  });

  let binding;

  try {
    console.log("VeriBoard P2 本地只读伴侣");

    console.log(
      "以下路径仅供当前本地终端核对，请勿公开终端记录。"
    );

    for (const [index, item] of candidates.entries()) {
      console.log(
        "[" + String(index + 1) + "] " + item.path
      );
    }

    const answer = await terminal.question(
      "选择工程编号，直接回车取消 > "
    );

    if (answer === "") return 0;

    assert(
      /^[1-9]\d{0,5}$/.test(answer),

      "P2_SELECTION_INVALID"
    );

    const candidate =
      candidates[Number(answer) - 1];

    assert(candidate, "P2_SELECTION_INVALID");

    const selection = prepareSelection(
      candidate,

      await sessions()
    );

    console.log(selection.binding.manifestPath);

    console.log(
      "磁盘工程 SHA-256  " +
        selection.binding.treeSha256
    );

    console.log(
      "未保存的编辑器内容不会被读取。"
    );

    console.log(
      "该模式仅允许本地体检与验证，不启用修复或外部模型。"
    );

    const confirm = await terminal.question(
      "输入 YES 确认接入，其他输入取消 > "
    );

    if (confirm !== "YES") {
      return 0;
    }

    binding = confirmSelection(
      selection,

      await sessions()
    );
  } finally {
    terminal.close();
  }

  return runStudioCli(
    [
      "--bin",
      bin,
    ],

    binding
  );
}

if (import.meta.main) {
  try {
    process.exitCode = await main(
      process.argv.slice(2)
    );
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : "";

    const code =
      /^P2_[A-Z0-9_]+$/.test(message)
        ? message
        : "P2_CONNECTION_REJECTED";

    console.error("[P2]", code);

    process.exitCode = 20;
  }
}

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
  discoverTitleWindows,
  prepareSelection,
  confirmSelection,
  prepareAssistedSelection,
  confirmAssistedSelection,
} from "./discovery.ts";

async function main(
  args: readonly string[]
): Promise<number> {
  assert(
    (
      args.length === 2 ||
      (
        args.length === 4 &&
        args[2] === "--project" &&
        Boolean(args[3])
      )
    ) &&
      args[0] === "--bin" &&
      Boolean(args[1]),
    "P2_ARGUMENTS"
  );

  assert(
    stdin.isTTY && stdout.isTTY,
    "P2_INTERACTIVE_TERMINAL_REQUIRED"
  );

  const bin = checkedRegular(
    resolve(args[1]!)
  );

  const explicit = args[3];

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

  const initial = await sessions();

  const candidates = discover(initial);

  const titleWindows =
    discoverTitleWindows(initial);

  if (
    candidates.length === 0 &&
    titleWindows.length === 0
  ) {
    console.log(
      "没有可接入的本地桌面工程。"
    );

    console.log(
      "请先打开已保存的本地工程，或使用普通 Studio 手工登记。"
    );

    return 0;
  }

  const terminal = createInterface({
    input: stdin,
    output: stdout,
  });

  let binding;

  try {
    console.log(
      "VeriBoard P2 本地只读伴侣"
    );

    console.log(
      "以下信息仅供本地确认，请勿公开终端记录。"
    );

    let assistedPath = explicit;

    if (
      explicit === undefined &&
      candidates.length > 0
    ) {
      console.log(
        "\n宿主提供了以下工程路径："
      );

      for (const [index, item] of
        candidates.entries()
      ) {
        console.log(
          "[" + String(index + 1) + "] " +
            item.path
        );
      }

      if (titleWindows.length > 0) {
        console.log(
          "[M] 手工指定未提供路径的桌面工程"
        );
      }

      const answer = await terminal.question(
        "选择工程编号，直接回车取消 > "
      );

      if (answer === "") return 0;

      if (
        answer === "M" &&
        titleWindows.length > 0
      ) {
        assistedPath =
          await terminal.question(
            "请输入完整本地 .eprj3 清单路径 > "
          );

        if (assistedPath === "") return 0;
      } else {
        assert(
          /^[1-9]\d{0,5}$/.test(answer),
          "P2_SELECTION_INVALID"
        );

        const candidate =
          candidates[Number(answer) - 1];

        assert(
          candidate,
          "P2_SELECTION_INVALID"
        );

        const selection = prepareSelection(
          candidate,
          await sessions()
        );

        console.log(
          "\n接入方式：宿主报告工程路径"
        );

        console.log(
          selection.binding.manifestPath
        );

        console.log(
          "磁盘工程 SHA-256  " +
            selection.binding.treeSha256
        );

        console.log(
          "只读取已保存的磁盘版本，不启用修复或外部模型。"
        );

        const confirmed =
          await terminal.question(
            "输入 YES 确认接入，其他输入取消 > "
          );

        if (confirmed !== "YES") {
          return 0;
        }

        binding = confirmSelection(
          selection,
          await sessions()
        );
      }
    }

    if (binding === undefined) {
      assert(
        titleWindows.length > 0,
        "P2_NO_ASSISTED_WINDOW"
      );

      console.log(
        "\n检测到未提供工程路径的用户桌面窗口。"
      );

      console.log(
        "宿主只提供窗口标题，无法自动确认物理文件路径。"
      );

      for (const item of titleWindows) {
        console.log(
          "工程标题：" + item.projectName
        );
      }

      if (assistedPath === undefined) {
        assistedPath =
          await terminal.question(
            "请粘贴完整本地 .eprj3 清单路径，回车取消 > "
          );
      }

      if (assistedPath === "") return 0;

      const selection =
        prepareAssistedSelection(
          assistedPath,
          await sessions()
        );

      console.log(
        "\n接入方式：桌面标题见证 + 用户明确指定路径"
      );

      console.log(
        "窗口工程名：" +
          selection.window.projectName
      );

      console.log(
        "当前选择的磁盘工程："
      );

      console.log(
        selection.binding.manifestPath
      );

      console.log(
        "磁盘工程 SHA-256  " +
          selection.binding.treeSha256
      );

      console.log(
        "标题相同不证明磁盘路径相同，请自行核对。"
      );

      console.log(
        "只读取已保存版本，不传输未保存的编辑器内容。"
      );

      console.log(
        "仅允许本地体检与验证，不启用修复或外部模型。"
      );

      const answer = await terminal.question(
        "核对上述路径及摘要后输入 YES，其他输入取消 > "
      );

      if (answer !== "YES") {
        return 0;
      }

      binding = confirmAssistedSelection(
        selection,
        await sessions(),
        answer
      );
    }
  } finally {
    terminal.close();
  }

  assert(
    binding,
    "P2_BINDING_REQUIRED"
  );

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

#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  spawnSync,
} from "node:child_process";

import {
  existsSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  checkedDirectory,

  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

import {
  ROOT,
} from "./registry.ts";

import {
  CASES,
  DOCS,

  PIN,
  PRODUCT,
  FREEZE,

  RUNNER_FILES,

  successorBoundary,
  privacyGate,

  parseLocations,
  readBytes,
  safeCode,
  assertPublicText,
} from "./formal-base.ts";

import {
  accept,

  preflight,
} from "./acceptance.ts";

import {
  verifyLocal,
  verifyPublicFile,
  verifyPublished,
  publish,
} from "./verify-evidence.ts";

const TEST_FILES = [
  "screen.test.ts",

  "native-screen.test.ts",

  "supplement.test.ts",

  "probe-compat.test.ts",

  "registry.test.ts",

  "fetch.test.ts",

  "upstream-transport.test.ts",

  "service-applicability.test.ts",

  "studio-applicability.test.ts",

  "acceptance.test.ts",
];

function noticesMarkdown(): string {
  const lines = [
    "# P0-4B 第三方工程来源与许可说明",

    "",

    "本仓库保存工程来源、固定提交、文件身份摘要、" +
      "许可证据路径以及有限的工程测量数据。",

    "",

    "第三方工程及配套设计文件不随本仓库重新分发。" +
      "复现者可依据固定提交单独取得上游文件。",

    "",

    "下表登记的是本次实验采用的上游许可声明。" +
      "许可证适用范围以相应提交中的实际文本为准。",

    "",

    "| ID | 角色 | 上游仓库 | 固定 Commit | 硬件许可声明 |",

    "|---|---|---|---|---|",

    ...CASES.map((row) => {
      const source = row.screen.source;

      const license =
        row.hardwareSpdx ??

        "GPL-3.0（具体版本及范围待核实）";

      return (
        `| ${row.id} | ${row.role} | ` +

        `[${source.repository}]` +

        `(${source.repositoryUrl}/tree/` +

        `${source.commit}) | ` +

        `\`${source.commit}\` | ` +

        `${license} |`
      );
    }),

    "",

    "## 逐工程许可证据",

    "",
  ];

  for (const row of CASES) {
    const source = row.screen.source;

    const notices =
      row.screen.license.noticeCandidates;

    lines.push(
      `### ${row.id} · ${source.repository}`,

      "",

      `工程入口 \`${source.manifest}\``,

      "",

      `Git 子树 \`${source.treeOid}\``,

      "",

      `工程 Tree SHA-256 \`${row.screen.tree.treeSha256}\``,

      "",

      "| 许可或范围证据文件 | SHA-256 |",

      "|---|---|"
    );

    for (const name of row.licenseEvidencePaths) {
      const evidence = notices.find(
        (n) => n.path === name
      );

      assert(evidence);

      const encoded = name.split("/")
        .map(encodeURIComponent)
        .join("/");

      lines.push(
        `| [${name}]` +

        `(${source.repositoryUrl}/blob/` +

        `${source.commit}/${encoded}) | ` +

        `\`${evidence.sha256}\` |`
      );
    }

    lines.push("");
  }

  lines.push(
    "## 范围限制",

    "",

    "- N03 仅作辅助诊断，默认物化命令排除该工程。" +
      "显式选择 N03 时须自行核实上游许可。",

    "- E02 与 D01 作为结构负对照，" +
      "保留固定提交中的原始状态。",

    "- MIT、Apache、GPL 与 CERN-OHL 等上游许可声明" +
      "分别适用于其约定范围。",

    "- 项目自身的 MIT 源码许可不覆盖第三方工程资产。",

    "- 工程中的字体、商标、器件库及其他附属材料" +
      "可能具有不同权利归属。",

    "- 本实验不授予任何额外制造、分发或商业使用权利。",

    "",

    "完整文件身份与所记录的上游声明见 " +
      "[冻结注册表](../../scripts/p0-4b/registry-v1.json)。",

    ""
  );

  return lines.join("\n");
}

function notices(
  generate: boolean
): void {
  const text = noticesMarkdown();

  assertPublicText(text);

  if (generate) {
    checkedDirectory(
      DOCS,

      true
    );
  }

  const file = join(
    DOCS,

    "THIRD_PARTY_NOTICES.md"
  );

  if (
    generate &&
    !existsSync(file)
  ) {
    writePrivate(file, text);
  }

  assert.equal(
    readBytes(file).toString("utf8"),

    text,

    "THIRD_PARTY_NOTICES_DRIFT"
  );
}

function offline(): void {
  const before = successorBoundary();

  notices(false);

  const env = {
    ...process.env,
  };

  delete env.NODE_TEST_CONTEXT;

  const result = spawnSync(
    process.execPath,

    [
      "--test",

      "--test-reporter=tap",

      "--test-concurrency=1",

      ...TEST_FILES.map(
        (name) =>
          "scripts/p0-4b/" + name
      ),
    ],

    {
      cwd: ROOT,

      shell: false,

      windowsHide: true,

      encoding: "utf8",

      maxBuffer:
        64 * 1024 * 1024,

      stdio: [
        "ignore",

        "pipe",

        "pipe",
      ],

      env,
    }
  );

  if (result.error) throw result.error;

  const stdout = result.stdout ?? "";

  process.stdout.write(stdout);

  if (result.stderr) {
    process.stderr.write(
      result.stderr
    );
  }

  assert.equal(
    result.status,

    0,

    "P04B_TEST_PROCESS_FAILED"
  );

  const clean = stdout
    .replace(/\x1b\[[0-9;]*m/g, "");

  function count(key: string): number {
    const match = new RegExp(
      "^#\\s*" +
      key +
      "\\s+(\\d+)\\s*$",

      "m"
    ).exec(clean);

    assert(
      match,

      "P04B_TAP_SUMMARY_MISSING:" + key
    );

    return Number(match[1]);
  }

  assert.equal(count("tests"), 254);

  assert.equal(count("pass"), 254);

  for (const key of [
    "fail",

    "skipped",

    "cancelled",

    "todo",
  ]) {
    assert.equal(count(key), 0);
  }

  for (let i = 1; i <= 24; i++) {
    const id =
      "AC" + String(i).padStart(2, "0");

    const matches = [
      ...clean.matchAll(
        new RegExp(
          "^ok\\s+\\d+\\s+-\\s+" +
          id +
          "\\b",

          "gm"
        )
      ),
    ];

    assert.equal(
      matches.length,

      1,

      "P04B_ACCEPTANCE_TEST_MISSING:" + id
    );
  }

  const privacy = privacyGate();

  const after = successorBoundary();

  assert.deepEqual(
    after,

    before,

    "P04B_OFFLINE_BOUNDARY_DRIFT"
  );

  console.log(
    JSON.stringify({
      verified: true,

      phase:
        "P0-4B-OFFLINE",

      tests: 254,

      formalAcceptanceExecuted:
        false,

      frozenBoundary: after,

      privacy,

      hardwareRelease: "HOLD",
    }, null, 2)
  );
}

async function main(
  args: string[]
) {
  const task = args.shift();

  switch (task) {
    case "freeze": {
      assert.equal(args.length, 0);

      console.log(
        JSON.stringify(
          successorBoundary(),

          null,

          2
        )
      );

      break;
    }

    case "privacy": {
      assert.equal(args.length, 0);

      successorBoundary();

      console.log(
        JSON.stringify(
          privacyGate(),

          null,

          2
        )
      );

      break;
    }

    case "notices": {
      assert.equal(args.length, 0);

      successorBoundary();

      notices(false);

      console.log(
        JSON.stringify({
          verified: true,

          registeredCases:
            CASES.length,

          generatedFiles: 0,

          upstreamDesignRedistributed:
            false,

          hardwareRelease:
            "HOLD",
        })
      );

      break;
    }

    case "offline": {
      assert.equal(args.length, 0);

      offline();

      break;
    }

    case "preflight": {
      const result = await preflight(
        parseLocations(args)
      );

      console.log(
        JSON.stringify({
          verified: true,

          frozen:
            result.frozen,

          population:
            result.population,

          controls:
            result.controls,

          editor:
            result.editor,

          editorSha256:
            result.editorSha256,

          catalogSize:
            result.catalogIds.length,

          formalAcceptanceExecuted:
            false,

          hardwareRelease:
            "HOLD",
        }, null, 2)
      );

      break;
    }

    case "accept": {
      await accept(
        parseLocations(args)
      );

      break;
    }

    case "verify": {
      assert.equal(args.length, 1);

      console.log(
        JSON.stringify(
          await verifyLocal(
            args[0]!
          ),

          null,

          2
        )
      );

      break;
    }

    case "verify-public": {
      assert.equal(args.length, 2);

      console.log(
        JSON.stringify(
          verifyPublicFile(
            args[0]!,

            args[1]!
          ),

          null,

          2
        )
      );

      break;
    }

    case "publish": {
      assert.equal(args.length, 2);

      await publish(
        args[0]!,

        args[1]!
      );

      break;
    }

    case "published": {
      assert.equal(args.length, 0);

      const history =
        successorBoundary();

      notices(false);

      privacyGate();

      const publication =
        verifyPublished();

      assert.equal(
        publication.evidenceSha256,

        history.evidenceSha256,

        "P04B_PUBLISHED_HISTORY_CONFLICT"
      );

      console.log(
        JSON.stringify({
          ...publication,

          evidenceCommit:
            history.evidenceCommit,

          historicalRunnerSha256:
            history.historicalRunnerSha256,

          workingRunnerSha256:
            history.runnerSha256,

          runnerMatchesHistorical:
            history.runnerMatchesHistorical,

          historicalPinVerified:
            true,

          rawWorkspaceRechecked:
            false,

          formalAcceptanceExecuted:
            false,
        }, null, 2)
      );

      break;
    }

    case undefined:
    case "--help": {
      console.log([
        "VeriBoard P0-4B",

        "",

        "freeze",

        "privacy",

        "notices",

        "offline",

        "preflight <mainBatch> <auxBatch> " +
          "<e2eRun> <browserRun> <studioWork>",

        "accept <mainBatch> <auxBatch> " +
          "<e2eRun> <browserRun> <studioWork>",

        "verify <completedSha256>",

        "verify-public <file> <evidenceSha256>",

        "publish <completedSha256> <evidenceSha256>",

        "published",

        "",

        "Protocol commit " + FREEZE,

        "Product commit " + PRODUCT,

        "Registration " + PIN,

        "Runner files " + RUNNER_FILES.length,
      ].join("\n"));

      break;
    }

    default:
      throw new Error(
        "UNKNOWN_P04B_TASK"
      );
  }
}

if (import.meta.main) {
  try {
    await main(
      process.argv.slice(2)
    );
  } catch (error) {
    console.error(
      "[P0-4B]",

      safeCode(error)
    );

    // 本机诊断可显式开启，不用于公开日志。
    if (
      process.env.VB_P04B_LOCAL_DIAGNOSTICS ===
        "1" &&

      process.env.CI !== "true"
    ) {
      console.error(error);
    }

    process.exitCode = 1;
  }
}

#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  spawnSync,
} from "node:child_process";

import {
  lstatSync,
} from "node:fs";

import {
  resolve,
} from "node:path";

import {
  HOLDOUT_PIN,
} from "../p0-1/verify-pins.ts";

import {
  ROOT,
  isEntry,
} from "../p0-1/common.ts";

import {
  verifyFrozenBoundary,
} from "../p0-2/run.ts";

import {
  wireEntrypoints,
} from "../p0-1/wire-entrypoints.ts";

const EXPECTED_PACKAGE_SHA256 =
  "fbb9deb1263f22d4a3154c0c8631db809634e274377293226babcf385dcb9103";

const suites = [
  "scripts/p0-3/workspace.test.ts",

  "scripts/p0-3/gateway.test.ts",

  "scripts/p0-3/engineering.test.ts",

  "scripts/p0-3/studio-server.test.ts",
];

const STUDIO_CASES = [
  ...Array.from(
    { length: 18 },

    (_, index) =>
      "H" + String(index + 1).padStart(2, "0")
  ),

  "L01",

  "L02",

  "L03",
] as const;

function child(
  args: string[]
): string {
  const env = {
    ...process.env,
  };

  delete env.NODE_TEST_CONTEXT;

  const outcome = spawnSync(
    process.execPath,

    args,

    {
      cwd: ROOT,

      env,

      shell: false,

      windowsHide: true,

      encoding: "utf8",

      maxBuffer: 64 * 1024 * 1024,

      stdio: [
        "ignore",
        "pipe",
        "pipe",
      ],
    }
  );

  if (outcome.error) throw outcome.error;

  const stdout = outcome.stdout ?? "";

  const stderr = outcome.stderr ?? "";

  process.stdout.write(stdout);

  if (stderr) {
    process.stderr.write(stderr);
  }

  assert.equal(
    outcome.status,

    0,

    "P03_CHILD_FAILED"
  );

  return stdout;
}

function checkTestCount(
  output: string,

  expected?: number
): number {
  const text = output.replace(
    /\x1b\[[0-9;]*m/g,
    ""
  );

  const passed =
    /(?:^|\n)(?:#\s*|ℹ\s*)?pass\s+(\d+)\s*(?:\r?\n|$)/i
      .exec(text);

  const failed =
    /(?:^|\n)(?:#\s*|ℹ\s*)?fail\s+(\d+)\s*(?:\r?\n|$)/i
      .exec(text);

  assert(
    passed &&
      failed &&
      Number(failed[1]) === 0,

    "P03_TEST_SUMMARY_INCOMPLETE"
  );

  const count = Number(passed[1]);

  assert(
    Number.isSafeInteger(count) &&
      count > 0,

    "P03_NO_TESTS_EXECUTED"
  );

  if (expected !== undefined) {
    assert.equal(
      count,

      expected,

      "P03_REGRESSION_TEST_COUNT_CHANGED"
    );
  }

  for (const key of [
    "skipped",
    "cancelled",
    "todo",
  ]) {
    const match = new RegExp(
      `(?:^|\\n)(?:#\\s*|ℹ\\s*)?${key}\\s+(\\d+)`,
      "i"
    ).exec(text);

    if (match) {
      assert.equal(
        Number(match[1]),

        0,

        "P03_SKIPPED_OR_CANCELLED_TESTS"
      );
    }
  }

  return count;
}

function verifyStudioCases(
  output: string
): void {
  for (const id of STUDIO_CASES) {
    const expression = new RegExp(
      `^ok\\s+\\d+\\s+-\\s+${id}\\b`,

      "gm"
    );

    const occurrences = [
      ...output.matchAll(expression),
    ];

    assert.equal(
      occurrences.length,

      1,

      "P03_STUDIO_CASE_MISSING_OR_DUPLICATED:" +
        id
    );
  }
}

/**
 * A26 留出缓存分发状态检查。
 *
 * 内容摘要、录制文件数量及封存锁内容由
 * verifyFrozenBoundary() 下游的 P0-1 verifyPins()
 * 统一校验。
 *
 * 本函数额外核对物理存在状态与已验证的计数，
 * 防止将残缺归档、目录链接或错误计数解释为合法缺席。
 *
 * 合法状态仅有两种：
 *
 *   - 目录与封存锁同时缺席，计数为 0。
 *   - 目录与封存锁同时存在，计数为 11。
 *
 * 测试可指定独立临时目录，不接触真实 fixtures。
 */
export function assertP03HoldoutLayout(
  count: number,

  directory: string = resolve(
    ROOT,

    HOLDOUT_PIN.path
  )
): void {
  const cache = lstatSync(
    directory,

    {
      throwIfNoEntry: false,
    }
  );

  const seal = lstatSync(
    directory + ".sha256",

    {
      throwIfNoEntry: false,
    }
  );

  if (
    cache === undefined &&
    seal === undefined
  ) {
    assert.equal(
      count,

      0,

      "A26_HOLDOUT_CACHE_COUNT_CHANGED"
    );

    return;
  }

  assert(
    cache !== undefined &&
      seal !== undefined,

    "PARTIAL_HOLDOUT_CACHE"
  );

  assert(
    cache.isDirectory() &&
      !cache.isSymbolicLink() &&
      seal.isFile() &&
      !seal.isSymbolicLink(),

    "A26_HOLDOUT_CACHE_LAYOUT_INVALID"
  );

  assert.equal(
    count,

    11,

    "A26_HOLDOUT_CACHE_COUNT_CHANGED"
  );
}

function frozen() {
  // 必须先完成原有全部冻结资产校验。
  const boundary = verifyFrozenBoundary();

  assert.equal(
    boundary.verified,

    true
  );

  assert.equal(
    boundary.publicCacheCount,

    42,

    "A26_PUBLIC_CACHE_COUNT_CHANGED"
  );

  assertP03HoldoutLayout(
    boundary.holdoutCacheCount
  );

  assert.equal(
    boundary.packageSha256,

    EXPECTED_PACKAGE_SHA256,

    "A27_ROOT_PACKAGE_CHANGED"
  );

  assert.deepEqual(
    wireEntrypoints(false),

    [],

    "P03_ENTRYPOINTS_CHANGED"
  );

  return boundary;
}

function test(
  files: string[]
): string {
  return child([
    "--test",

    "--test-reporter=tap",

    "--test-concurrency=1",

    ...files,
  ]);
}

export function runP03(
  task: string,

  args: string[] = []
): number {
  const before = frozen();

  if (task !== "browsers") {
    assert.equal(
      args.length,

      0,

      "P03_UNEXPECTED_ARGUMENTS"
    );
  }

  try {
    switch (task) {
      case "freeze": {
        console.log(
          JSON.stringify(before, null, 2)
        );

        return 0;
      }

      case "workspace": {
        checkTestCount(
          test([suites[0]!])
        );

        return 0;
      }

      case "gateway": {
        checkTestCount(
          test([suites[1]!])
        );

        return 0;
      }

      case "engineering": {
        checkTestCount(
          test([suites[2]!])
        );

        return 0;
      }

      case "studio": {
        const output = test([
          suites[3]!,
        ]);

        checkTestCount(
          output,

          STUDIO_CASES.length
        );

        verifyStudioCases(output);

        return 0;
      }

      case "test": {
        const output = test(suites);

        checkTestCount(
          output,

          28 + STUDIO_CASES.length
        );

        verifyStudioCases(output);

        return 0;
      }

      case "browsers": {
        assert(
          args.length === 0 ||
            (
              args.length === 2 &&
              args[0] === "--out-dir" &&
              typeof args[1] === "string" &&
              args[1].trim().length > 0
            ),

          "P03_BROWSER_ARGUMENTS_INVALID"
        );

        child([
          "scripts/p0-3/verify-studio-browsers.ts",

          ...args,
        ]);

        return 0;
      }

      case "offline": {
        const previous = test([
          "scripts/p0-2/workspace.test.ts",

          "scripts/p0-2/engineering.test.ts",

          "scripts/p0-2/service.test.ts",

          "scripts/p0-2/write.test.ts",
        ]);

        const previousCount = checkTestCount(
          previous,

          107
        );

        console.log(
          "[P0-3 PASS] A01 P0-2 107/107"
        );

        const current = test(suites);

        const currentCount = checkTestCount(
          current,

          28 + STUDIO_CASES.length
        );

        verifyStudioCases(current);

        for (let i = 2; i <= 25; i++) {
          const id =
            "A" + String(i).padStart(2, "0");

          assert(
            new RegExp(
              `^ok\\s+\\d+\\s+-\\s+${id}\\b`,
              "m"
            ).test(current),

            "P03_ACCEPTANCE_CASE_MISSING:" + id
          );
        }

        for (const id of [
          "D01",
          "E01",
          "E02",
          "E03",
        ]) {
          assert(
            new RegExp(
              `^ok\\s+\\d+\\s+-\\s+${id}\\b`,
              "m"
            ).test(current),

            "P03_INTEGRATION_CASE_MISSING:" + id
          );
        }

        const after = frozen();

        assert.deepEqual(
          after,

          before,

          "P03_FROZEN_BOUNDARY_DRIFT"
        );

        console.log(
          JSON.stringify({
            verified: true,

            phase: "P0-3-STUDIO-OFFLINE",

            acceptance: {
              batch1: {
                first: "A01",

                last: "A27",

                categories: 27,

                additional: [
                  "D01",

                  "E01",

                  "E02",

                  "E03",
                ],
              },

              studio: {
                first: "H01",

                last: "H18",

                categories: 18,

                launchers: [
                  "L01",

                  "L02",

                  "L03",
                ],

                executedTests:
                  STUDIO_CASES.length,
              },

              previousCount,

              currentCount,

              totalNodeTests:
                previousCount + currentCount,
            },

            frozenBoundary: after,

            entrypointsChanged: [],

            externalPaidModelCalls: 0,

            hardwareRelease: "HOLD",
          }, null, 2)
        );

        return 0;
      }

      default:
        throw new Error(
          "UNKNOWN_P03_TASK"
        );
    }
  } finally {
    const after = frozen();

    assert.deepEqual(
      after,

      before,

      "P03_FINAL_FROZEN_BOUNDARY_DRIFT"
    );
  }
}

if (isEntry(import.meta.url)) {
  const args = process.argv.slice(2);

  if (
    !args.length ||
    args[0] === "--help"
  ) {
    console.log([
      "VeriBoard P0-3",

      "",

      "node scripts/p0-3/run.ts offline",

      "node scripts/p0-3/run.ts browsers [--out-dir .cache/p0-3/browser-evidence/run-id]",

      "node scripts/p0-3/run.ts test",

      "node scripts/p0-3/run.ts studio",

      "node scripts/p0-3/run.ts gateway",

      "node scripts/p0-3/run.ts workspace",

      "node scripts/p0-3/run.ts engineering",

      "node scripts/p0-3/run.ts freeze",
    ].join("\n"));

    process.exitCode = args.length ? 0 : 1;
  } else {
    try {
      process.exitCode = runP03(
        args[0]!,

        args.slice(1)
      );
    } catch (error) {
      console.error(
        "[P0-3]",

        error instanceof Error
          ? error.message
          : "UNEXPECTED_FAILURE"
      );

      process.exitCode = 1;
    }
  }
}

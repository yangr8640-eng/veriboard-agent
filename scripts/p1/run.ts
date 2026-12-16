#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  spawnSync,
} from "node:child_process";

import {
  readFileSync,
  readdirSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  successorBoundary,

  assertPublicText,
} from "../p0-4b/formal-base.ts";

import {
  checkedRegular,
} from "../../apps/project-workspace/src/tree.ts";

function execute(
  args: string[]
): string {
  const env = {
    ...process.env,
  };

  delete env.NODE_TEST_CONTEXT;

  const child = spawnSync(
    process.execPath,

    args,

    {
      cwd: ROOT,

      env,

      shell: false,

      windowsHide: true,

      encoding: "utf8",

      maxBuffer:
        128 * 1024 * 1024,

      stdio: [
        "ignore",

        "pipe",

        "pipe",
      ],
    }
  );

  if (child.error) throw child.error;

  if (child.stdout) {
    process.stdout.write(child.stdout);
  }

  if (child.stderr) {
    process.stderr.write(child.stderr);
  }

  assert.equal(
    child.status,

    0,

    "P1_CHILD_PROCESS_FAILED"
  );

  return child.stdout;
}

function suite(
  files: string[],

  expected: number
) {
  const text = execute([
    "--test",

    "--test-reporter=tap",

    "--test-concurrency=1",

    ...files,
  ]).replace(/\x1b\[[0-9;]*m/g, "");

  for (const name of [
    "tests",

    "pass",

    "fail",

    "cancelled",

    "skipped",

    "todo",
  ]) {
    const matches = [
      ...text.matchAll(
        new RegExp(
          "^#\\s*" +
            name +
            "\\s+(\\d+)\\s*$",

          "gm"
        )
      ),
    ];

    assert.equal(
      matches.length,

      1,

      "P1_TAP_SUMMARY_INVALID:" + name
    );

    assert.equal(
      Number(matches[0]![1]),

      name === "tests" || name === "pass"
        ? expected
        : 0,

      "P1_TAP_COUNT_CONFLICT:" + name
    );
  }

  return text;
}

function privacy() {
  const files = [
    ".github/workflows/p1.yml",

    "apps/cli/src/index.ts",

    "apps/cli/src/product.ts",

    "apps/cli/src/smt.ts",

    "apps/engineering-service/src/index.ts",

    "apps/engineering-service/src/service.ts",

    "apps/studio/src/jobs.ts",

    "apps/studio/src/projects.ts",

    "apps/studio/src/server.ts",

    "apps/studio/src/manufacturing.ts",

    "apps/studio/src/smt-view.ts",

    "apps/studio/public/index.html",

    "apps/studio/public/app.css",

    "apps/studio/public/app.js",

    "skills/veriboard/SKILL.md",

    "docs/mcp/README.md",

    "docs/releases/v0.4.0.md",

    "docs/releases/v0.4.0.json",
  ];

  for (const directory of [
    "apps/engineering-service/src/smt",

    "apps/mcp/src",

    "scripts/p1",
  ]) {
    for (const name of readdirSync(
      join(ROOT, directory)
    )) {
      if (name.endsWith(".ts")) {
        files.push(directory + "/" + name);
      }
    }
  }

  for (const relative of files) {
    const file = checkedRegular(
      join(ROOT, relative)
    );

    const text = readFileSync(
      file,

      "utf8"
    );

    try {
      assertPublicText(text);
    } catch (cause) {
      throw new Error(
        "P1_PRIVACY_FAILURE:" + relative,

        { cause }
      );
    }
  }

  return {
    scannedFiles: files.length,

    privacyHits: 0,
  };
}

async function main(
  args: string[]
) {
  const task = args.shift();

  const before = successorBoundary();

  try {
    switch (task) {
      case "freeze": {
        assert.equal(args.length, 0);

        console.log(
          JSON.stringify(before, null, 2)
        );

        break;
      }

      case "privacy": {
        assert.equal(args.length, 0);

        console.log(
          JSON.stringify(privacy(), null, 2)
        );

        break;
      }

      case "offline": {
        assert.equal(args.length, 0);

        execute([
          "--check",

          "apps/studio/public/app.js",
        ]);

        const coreCount = 29;

        const integrationCount = 12;

        const core = suite(
          ["scripts/p1/smt.test.ts"],

          coreCount
        );

        const integration = suite(
          ["scripts/p1/smt-service.test.ts"],

          integrationCount
        );

        function requireCase(
          output: string,

          id: string
        ): void {
          const matches = [
            ...output.matchAll(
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

            "P1_CASE_MISSING_OR_DUPLICATED:" +
              id
          );
        }

        for (
          let i = 1;
          i <= integrationCount;
          i++
        ) {
          requireCase(
            integration,

            "I" +
              String(i).padStart(2, "0")
          );
        }

        for (const id of [
          "S01",
          "S02",
          "S03",

          "S04a",
          "S04b",
          "S04c",

          "S05",

          "S06a",
          "S06b",
          "S06c",

          "S07",
          "S08",

          "S09a",
          "S09b",
          "S09c",

          "S10a",
          "S10b",
          "S10c",

          "S11a",
          "S11b",
          "S11c",

          "S12a",
          "S12b",

          "S13a",
          "S13b",
          "S13c",
          "S13d",
          "S13e",

          "S14",
        ]) {
          requireCase(core, id);
        }

        console.log(
          JSON.stringify({
            verified: true,

            phase: "P1-SMT-OFFLINE",

            smtCoreTests: coreCount,

            integrationTests: integrationCount,

            totalTests:
              coreCount + integrationCount,

            encodingCoverage: [
              "UTF8",

              "UTF8_BOM",

              "UTF16LE_BOM",

              "MIXED_FILE_ENCODINGS",
            ],

            rawFileDigestPreserved: true,

            privacy: privacy(),

            externalModelCalls: 0,

            realEdaExecuted: false,

            hardwareRelease: "HOLD",
          }, null, 2)
        );

        break;
      }

      case "mcp": {
        assert.equal(args.length, 0);

        const output = suite(
          ["scripts/p1/mcp.test.ts"],

          21
        );

        for (let i = 1; i <= 21; i++) {
          const id =
            "M" + String(i).padStart(2, "0");

          const matches = [
            ...output.matchAll(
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

            "P1_MCP_TEST_MISSING:" + id
          );
        }

        console.log(
          JSON.stringify({
            verified: true,

            phase: "P1-MCP-OFFLINE",

            tools: 7,

            tests: 21,

            realStdioProcesses: true,

            realEdaExecuted: false,

            externalModelCalls: 0,

            privacy: privacy(),

            hardwareRelease: "HOLD",
          }, null, 2)
        );

        break;
      }

      case "mcp-config": {
        assert.equal(args.length, 0);

        const expected = 8;

        const output = suite(
          ["scripts/p1/mcp-config.test.ts"],

          expected
        );

        for (
          let i = 1;
          i <= expected;
          i++
        ) {
          const id =
            "K" + String(i).padStart(2, "0");

          const matches = [
            ...output.matchAll(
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

            "P1_CONFIG_CASE_MISSING:" + id
          );
        }

        console.log(
          JSON.stringify({
            verified: true,

            phase:
              "P1-MCP-CONFIG-AND-SKILL",

            tests: expected,

            generatedFormats: [
              "generic",

              "claude-code",

              "cursor",

              "antigravity",

              "codex",
            ],

            launchedFromIndependentCwd:
              true,

            discoveredTools: 7,

            thirdPartyHostExecution:
              false,

            automaticHostConfigurationWrites:
              0,

            realEdaExecuted:
              false,

            externalModelCalls:
              0,

            privacy: privacy(),

            hardwareRelease:
              "HOLD",
          }, null, 2)
        );

        break;
      }

      case "release": {
        assert(
          args.length <= 1,

          "P1_RELEASE_ARGUMENTS_INVALID"
        );

        const expected = 6;

        const output = suite(
          ["scripts/p1/release.test.ts"],

          expected
        );

        for (
          let i = 1;
          i <= expected;
          i++
        ) {
          const id =
            "R" +
            String(i).padStart(2, "0");

          const matches = [
            ...output.matchAll(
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

            "P1_RELEASE_CASE_MISSING:" +
              id
          );
        }

        execute([
          "scripts/p1/release.ts",

          ...args,
        ]);

        break;
      }

      case "mcp-e2e": {
        const {
          runMcpE2E,
        } = await import("./mcp-e2e.ts");

        await runMcpE2E(args);

        break;
      }

      case "boundary": {
        assert.equal(args.length, 0);

        suite(
          ["scripts/p1/boundary.test.ts"],

          4
        );

        break;
      }

      case "e2-offline": {
        assert.equal(args.length, 2);

        execute([
          "scripts/p1/e2-offline.ts",

          ...args,
        ]);

        break;
      }

      case "browsers": {
        assert.equal(args.length, 0);

        const {
          runSmtBrowsers,
        } = await import("./smt-browsers.ts");

        await runSmtBrowsers();

        break;
      }

      case "e2e": {
        const {
          parseLiveOptions,

          runSmtE2E,
        } = await import("./smt-e2e.ts");

        await runSmtE2E(
          parseLiveOptions(args)
        );

        break;
      }

      default:
        throw new Error("UNKNOWN_P1_TASK");
    }
  } finally {
    assert.deepEqual(
      successorBoundary(),

      before,

      "P1_HISTORICAL_BOUNDARY_DRIFT"
    );
  }
}

if (import.meta.main) {
  try {
    await main(
      process.argv.slice(2)
    );
  } catch (error) {
    const message = error instanceof Error
      ? error.message

      : "P1_EXECUTION_FAILED";

    console.error(
      "[P1]",

      /^([A-Z][A-Z0-9_]{2,100})/
        .exec(message)?.[1] ??

      "P1_EXECUTION_FAILED"
    );

    if (
      process.env.VB_P1_LOCAL_DIAGNOSTICS ===
        "1" &&

      process.env.CI !== "true"
    ) {
      console.error(error);
    }

    process.exitCode = 1;
  }
}

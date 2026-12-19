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
  assertPublicText,
  successorBoundary,
} from "../p0-4b/formal-base.ts";

import {
  repoGit,
} from "../p0-4b/registry.ts";

import {
  verifyRepository,
} from "../p1/release.ts";

import {
  verifyReadme,
} from "../p0-4a-report/readme.ts";

import {
  checkedDirectory,
  checkedRegular,
  sha256,
} from "../../apps/project-workspace/src/tree.ts";

import {
  pack,
} from "./pack.ts";

const P1 =
  "98d95759db11c0d04d4f46b3ebf1ded6ca3e4aa8";

function historicalRelease() {
  const verified = verifyRepository();

  verifyReadme();

  const pinned = [
    "package.json",

    "docs/releases/v0.4.0.md",

    "docs/releases/v0.4.0.json",

    "docs/assets/promo-contact-sheet.jpg",

    "docs/assets/promo-video-card.jpg",

    "docs/assets/studio-smt-review.jpg",
  ];

  for (const file of pinned) {
    const previous = repoGit(
      "cat-file",

      "blob",

      P1 + ":" + file
    );

    const actual = readFileSync(
      checkedRegular(join(ROOT, file))
    );

    assert(
      previous.equals(actual),

      "P2_P1_ASSET_DRIFT"
    );
  }

  assert.equal(
    sha256(
      readFileSync(
        checkedRegular(join(ROOT, "package.json"))
      )
    ),

    "fbb9deb1263f22d4a3154c0c8631db809634e274377293226babcf385dcb9103"
  );

  const readmeSha256 = sha256(
    readFileSync(
      checkedRegular(join(ROOT, "README.md"))
    )
  );

  return {
    tag: verified.tag,

    pinnedFiles: pinned.length,

    readmeDisclosureVerified: true,

    readmeSha256,
  };
}

function privacy() {
  const files = [
    "apps/studio/src/server.ts",
    "apps/studio/src/jobs.ts",
    "scripts/studio/run.ts",
  ];

  for (const dir of [
    "extensions/veriboard-companion",
    "scripts/p2",
    "docs/p2",
  ]) {
    for (const item of readdirSync(
      checkedDirectory(join(ROOT, dir)),

      { withFileTypes: true }
    )) {
      assert(
        item.isFile() &&
          !item.isSymbolicLink() &&
          /\.(?:ts|js|md)$/.test(item.name),

        "P2_UNEXPECTED_PUBLIC_FILE"
      );

      files.push(dir + "/" + item.name);
    }
  }

  for (const file of files) {
    const text = new TextDecoder(
      "utf-8",

      { fatal: true }
    ).decode(
      readFileSync(
        checkedRegular(join(ROOT, file))
      )
    );

    try {
      assertPublicText(text);
    } catch (cause) {
      throw new Error(
        "P2_PRIVACY_FAILURE:" + file,
        { cause }
      );
    }
  }

  return {
    scannedFiles: files.length,
    privacyHits: 0,
  };
}

function suite(
  file: string,

  prefix: string,

  expected: number
) {
  const env = { ...process.env };

  delete env.NODE_TEST_CONTEXT;

  const child = spawnSync(
    process.execPath,

    [
      "--test",
      "--test-reporter=tap",
      "--test-concurrency=1",
      file,
    ],

    {
      cwd: ROOT,

      env,

      shell: false,

      windowsHide: true,

      encoding: "utf8",

      maxBuffer: 32 * 1024 * 1024,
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
    "P2_TEST_PROCESS_FAILED"
  );

  const output = child.stdout.replace(
    /\x1b\[[0-9;]*m/g,
    ""
  );

  for (const field of [
    "tests",
    "pass",
    "fail",
    "cancelled",
    "skipped",
    "todo",
  ]) {
    const matches = [
      ...output.matchAll(
        new RegExp(
          "^#\\s*" + field +
            "\\s+(\\d+)\\s*$",
          "gm"
        )
      ),
    ];

    assert.equal(matches.length, 1);

    assert.equal(
      Number(matches[0]![1]),

      field === "tests" || field === "pass"
        ? expected
        : 0,

      "P2_TEST_COUNT_CONFLICT"
    );
  }

  for (let n = 1; n <= expected; n++) {
    const id =
      prefix + String(n).padStart(2, "0");

    assert.equal(
      [...output.matchAll(
        new RegExp(
          "^ok\\s+\\d+\\s+-\\s+" +
            id + "\\b",
          "gm"
        )
      )].length,

      1,

      "P2_CASE_MISSING:" + id
    );
  }
}

async function main(args: string[]) {
  const action = args.shift();

  assert.equal(
    Number(process.versions.node.split(".")[0]),
    24,
    "P2_NODE_24_REQUIRED"
  );

  const before = successorBoundary();

  const releaseBefore = historicalRelease();

  let output: unknown;

  try {
    switch (action) {
      case "freeze": {
        assert.equal(args.length, 0);

        output = {
          phase: "P2-FREEZE",

          historical: before,

          release: releaseBefore,
        };

        break;
      }

      case "privacy": {
        assert.equal(args.length, 0);

        output = privacy();

        break;
      }

      case "pack": {
        assert.equal(args.length, 0);

        output = {
          phase: "P2-PACK",

          ...pack().public,

          privacy: privacy(),

          externalModelCalls: 0,
        };

        break;
      }

      case "offline": {
        assert.equal(args.length, 0);

        const companionTests = 28;

        const discoveryAndStudioTests = 10;

        suite(
          "scripts/p2/companion.test.ts",

          "A",

          companionTests
        );

        suite(
          "scripts/p2/discovery.test.ts",

          "D",

          discoveryAndStudioTests
        );

        output = {
          phase: "P2-OFFLINE",

          verified: true,

          companionTests,

          discoveryAndStudioTests,

          totalTests:
            companionTests +
            discoveryAndStudioTests,

          studioRealHttpExecuted: true,

          realEdaExecuted: false,

          artifact: pack().public,

          privacy: privacy(),

          externalModelCalls: 0,

          hardwareRelease: "HOLD",
        };

        break;
      }

      case "headless": {
        const {
          runHeadless,
        } = await import("./headless.ts");

        await runHeadless(args);

        break;
      }

      default:
        throw new Error("P2_UNKNOWN_TASK");
    }
  } finally {
    assert.deepEqual(
      successorBoundary(),

      before,

      "P2_HISTORICAL_BOUNDARY_DRIFT"
    );

    assert.deepEqual(
      historicalRelease(),

      releaseBefore,

      "P2_RELEASE_BOUNDARY_DRIFT"
    );
  }

  if (output !== undefined) {
    console.log(JSON.stringify(output, null, 2));
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : "";

    const code =
      /^([A-Z][A-Z0-9_]{2,100})/
        .exec(message)?.[1] ??
      "P2_EXECUTION_FAILED";

    console.error("[P2]", code);

    if (
      process.env.VB_P2_LOCAL_DIAGNOSTICS === "1" &&
      process.env.CI !== "true"
    ) {
      console.error(error);
    }

    process.exitCode = 1;
  }
}

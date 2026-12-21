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
  resolve,
} from "node:path";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  assertPublicText,
  successorBoundary,
} from "../p0-4b/formal-base.ts";

import {
  checkedDirectory,
  checkedRegular,
} from "../../apps/project-workspace/src/tree.ts";

import {
  A1_PIN,
  A1_PUBLIC_FILES,
  readReceipt,
  scanPublic,
  verifyPublicDirectory,
  verifyPublishedEvidence,
} from "./evidence.ts";

const FILES = Object.freeze([
  "protocol.ts",
  "codex-host.ts",
  "live.ts",
  "evidence.ts",
  "offline.test.ts",
  "run.ts",
]);

const TEST_COUNT = 34;

function execute(args: string[]): string {
  const env = {
    ...process.env,
  };

  delete env.NODE_OPTIONS;

  delete env.NODE_TEST_CONTEXT;

  const child = spawnSync(
    process.execPath,
    args,
    {
      cwd: ROOT,
      env,
      shell: false,
      windowsHide: true,
      timeout: 300_000,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  if (child.stdout) {
    process.stdout.write(child.stdout);
  }

  if (child.stderr) {
    process.stderr.write(child.stderr);
  }

  assert(!child.error, "A1_OFFLINE_CHILD_FAILURE");

  assert.equal(
    child.status,
    0,
    "A1_OFFLINE_FAILED"
  );

  assert.equal(child.signal, null);

  return child.stdout;
}

function checkExternalPins(): void {
  const expected = [
    [
      "VB_A1_RECEIPT_SHA256",
      A1_PIN.sha256,
    ],

    [
      "VB_A1_BASELINE_COMMIT",
      A1_PIN.baseline,
    ],

    [
      "VB_A1_RUN_ID",
      A1_PIN.runId,
    ],

    [
      "VB_A1_RECEIPT_BYTES",
      String(A1_PIN.bytes),
    ],
  ] as const;

  for (const [key, value] of expected) {
    const supplied = process.env[key];

    if (supplied !== undefined) {
      assert.equal(
        supplied,
        value,
        "A1_EXTERNAL_PIN_MISMATCH"
      );
    }

    if (process.env.VB_A1_REQUIRE_EXTERNAL_PINS === "1") {
      assert.equal(
        supplied,
        value,
        "A1_EXTERNAL_PIN_REQUIRED"
      );
    }
  }
}

function privacy() {
  const directory = checkedDirectory(
    join(ROOT, "scripts", "p1-host")
  );

  assert.deepEqual(
    readdirSync(directory).sort(),
    [...FILES].sort(),
    "A1_SOURCE_ALLOWLIST"
  );

  verifyPublicDirectory();

  const files = [
    ...FILES.map(
      (name) => "scripts/p1-host/" + name
    ),

    ...A1_PUBLIC_FILES.map(
      (name) => "docs/p1-host/" + name
    ),

    ".github/workflows/a1.yml",
  ];

  assert.equal(files.length, 9);

  assert.equal(new Set(files).size, files.length);

  for (const relative of files) {
    const path = checkedRegular(
      join(ROOT, relative)
    );

    const bytes = readFileSync(path);

    assert(
      bytes.length > 0 &&
        bytes.length <= 2 * 1024 * 1024,
      "A1_PUBLIC_FILE_SIZE"
    );

    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);

    assert(
      !text.startsWith("\uFEFF") &&
        !text.includes("\r") &&
        text.endsWith("\n"),
      "A1_PUBLIC_FILE_ENCODING"
    );

    assertPublicText(text);

    assert(
      !/(?:^|[\s"'`(])[A-Za-z]:[\\/]/m.test(text),
      "A1_ABSOLUTE_PATH_LITERAL"
    );

    assert(
      !/op_[a-f0-9]{64}/i.test(text),
      "A1_PUBLIC_OPERATION_TOKEN"
    );

    if (relative.endsWith(".json")) {
      scanPublic(text);
    }
  }

  return {
    scannedFiles: files.length,
    privacyHits: 0,
    publicReceiptFiles: 1,
    publicDocumentFiles: 1,
    workflowFiles: 1,
    sourceFiles: FILES.length,
  };
}

function offline() {
  for (const name of FILES) {
    execute([
      "--check",
      "scripts/p1-host/" + name,
    ]);
  }

  const output = execute([
    "--test",
    "--test-reporter=tap",
    "--test-concurrency=1",
    "scripts/p1-host/offline.test.ts",
  ]).replace(/\x1b\[[0-9;]*m/g, "");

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
          "^#\\s*" + field + "\\s+(\\d+)\\s*$",
          "gm"
        )
      ),
    ];

    assert.equal(
      matches.length,
      1,
      "A1_TAP_SUMMARY_INVALID"
    );

    assert.equal(
      Number(matches[0]![1]),
      field === "tests" || field === "pass"
        ? TEST_COUNT
        : 0,
      "A1_TAP_COUNT"
    );
  }

  for (let index = 1; index <= TEST_COUNT; index++) {
    const id =
      "A1" + String(index).padStart(2, "0");

    const matches = [
      ...output.matchAll(
        new RegExp(
          "^ok\\s+\\d+\\s+-\\s+" + id + "\\b",
          "gm"
        )
      ),
    ];

    assert.equal(
      matches.length,
      1,
      "A1_OFFLINE_CASE_MISSING"
    );
  }

  const evidence = verifyPublishedEvidence();

  return {
    verified: true,
    phase: "A1_OFFLINE_CONTRACT_AND_PUBLICATION",
    tests: TEST_COUNT,
    originalContractTests: 18,
    publicationTests: 16,
    syntaxChecks: FILES.length,
    privacy: privacy(),
    publishedReceiptVerified: evidence.verified,
    publishedReceiptSha256: evidence.receiptSha256,
    realHostExecuted: false,
    realEdaExecuted: false,
    externalModelCalls: 0,
    grokCalls: 0,
    hardwareRelease: "HOLD",
  };
}

async function main(args: string[]) {
  assert.equal(
    Number(process.versions.node.split(".")[0]),
    24,
    "A1_NODE_24_REQUIRED"
  );

  checkExternalPins();

  const task = args.shift();

  const before = successorBoundary();

  let result: unknown;

  try {
    switch (task) {
      case "offline": {
        assert.equal(args.length, 0);

        result = offline();

        break;
      }

      case "privacy": {
        assert.equal(args.length, 0);

        result = privacy();

        break;
      }

      case "freeze": {
        assert.equal(args.length, 0);

        result = before;

        break;
      }

      case "published": {
        assert.equal(args.length, 0);

        const evidence = verifyPublishedEvidence();

        result = {
          ...evidence,

          privacy: privacy(),

          historicalProtectedFiles:
            before.protectedFiles,

          historicalRegistrationFiles:
            before.frozenFileCount,

          historicalBoundaryVerified:
            before.verified,

          externalPinsRequired:
            process.env.VB_A1_REQUIRE_EXTERNAL_PINS === "1",
        };

        break;
      }

      case "live": {
        assert(
          process.env.CI !== "true",
          "A1_LIVE_FORBIDDEN_IN_CI"
        );

        const { runLive } = await import("./live.ts");

        privacy();

        result = await runLive(args);

        break;
      }

      case "inspect": {
        assert(
          args.length === 1 ||
            args.length === 2,
          "A1_INSPECT_ARGUMENTS"
        );

        const inspected = readReceipt(
          resolve(args[0]!),
          args[1]
        );

        result = {
          verified: true,
          phase: "A1_RECEIPT_INSPECTION",
          runId: inspected.receipt.runId,
          receiptBytes: inspected.bytes,
          receiptSha256: inspected.sha256,
          suppliedDigestChecked: args.length === 2,

          matchesPublishedReceipt:
            inspected.sha256 === A1_PIN.sha256 &&
            inspected.bytes === A1_PIN.bytes &&
            inspected.receipt.runId === A1_PIN.runId,

          cases: inspected.receipt.passed.length,

          discoveredTools:
            inspected.receipt.discovery.tools.length,

          distinctCalledTools:
            new Set(inspected.receipt.toolCalls).size,

          openedHeadlessSessions:
            inspected.receipt.openedHeadlessSessions,

          confirmedClosedSessions:
            inspected.receipt.confirmedClosedSessions,

          originalChangedBytes:
            inspected.receipt.originalChangedBytes,

          hardwareRelease: "HOLD",

          realHostExecutedByInspection: false,

          realEdaExecutedByInspection: false,
        };

        break;
      }

      default:
        throw new Error("A1_UNKNOWN_TASK");
    }
  } finally {
    assert.deepEqual(
      successorBoundary(),
      before,
      "A1_HISTORICAL_BOUNDARY_DRIFT"
    );
  }

  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : "";

    const code =
      /^(A1_[A-Z0-9_]+)(?=[:\r\n]|$)/
        .exec(message)?.[1] ??
      "A1_EXECUTION_FAILED";

    console.error(
      JSON.stringify({
        verified: false,
        code,
        hardwareRelease: "HOLD",
      })
    );

    process.exitCode = 1;
  }
}

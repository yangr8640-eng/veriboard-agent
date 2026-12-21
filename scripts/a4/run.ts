#!/usr/bin/env node

import {
  spawnSync,
} from "node:child_process";

import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";

import {
  join,
  relative,
} from "node:path";

import {
  userInfo,
} from "node:os";

import {
  fileURLToPath,
} from "node:url";

import {
  verifyReceipt,
} from "./evidence.ts";

const ROOT = fileURLToPath(
  new URL("../../", import.meta.url)
);

function runNode(
  args: readonly string[]
): void {
  const result = spawnSync(
    process.execPath,
    [...args],
    {
      cwd: ROOT,
      shell: false,
      windowsHide: true,
      stdio: "inherit",
    }
  );

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(
      "A4_CHILD_PROCESS_FAILED:" +
      args.join(" ")
    );
  }
}

function runOffline(): void {
  runNode([
    "--test",
    "--test-reporter=tap",
    "--test-concurrency=1",
    "scripts/a4/recovery.test.ts",
    "scripts/a4/studio-recovery.test.ts",
    "scripts/p0-4b/studio-applicability.test.ts",
    "scripts/p2/s3-static.test.ts",
  ]);

  runNode([
    "--test",
    "--test-reporter=tap",
    "--test-concurrency=1",
    "scripts/p0-2/workspace.test.ts",
    "scripts/p0-2/service.test.ts",
    "scripts/p0-2/engineering.test.ts",
    "scripts/p0-2/write.test.ts",
    "scripts/p0-3/workspace.test.ts",
    "scripts/p0-3/engineering.test.ts",
  ]);

  runNode([
    "scripts/p0-3/run.ts",
    "freeze",
  ]);

  runNode([
    "scripts/p2/run.ts",
    "freeze",
  ]);

  runNode([
    "scripts/p0-4b/run.ts",
    "published",
  ]);

  runNode([
    "scripts/p1/run.ts",
    "release",
  ]);

  runNode([
    "scripts/p1-host/run.ts",
    "published",
  ]);

  runNode([
    "scripts/p0-4a-report/run.ts",
    "verify",
  ]);

  runNode([
    "scripts/judge-guide/run.ts",
    "verify",
  ]);

  runPrivacyScan();
}

function collectFiles(
  directory: string
): string[] {
  if (!existsSync(directory)) {
    return [];
  }

  const result: string[] = [];

  for (const name of readdirSync(directory)) {
    const file = join(directory, name);
    const stat = statSync(file);

    if (stat.isDirectory()) {
      result.push(...collectFiles(file));
    } else {
      result.push(file);
    }
  }

  return result;
}

function runPrivacyScan(): void {
  const files = [
    ...collectFiles(join(ROOT, "scripts", "a4")),
    ...collectFiles(join(ROOT, "docs", "a4")),
  ].filter(
    (file) =>
      /\.(?:ts|json|md|yml|yaml)$/i.test(file)
  );

  const username = userInfo().username;

  for (const file of files) {
    const text = readFileSync(file, "utf8");

    if (
      /[A-Za-z]:\\Users\\[^\\]+/i.test(text) ||
      /\/home\/[^/]+\//i.test(text)
    ) {
      throw new Error(
        "A4_PRIVACY_ABSOLUTE_PATH:" +
        relative(ROOT, file)
      );
    }

    if (
      username.trim().length > 0 &&
      text.toLowerCase().includes(
        username.toLowerCase()
      )
    ) {
      throw new Error(
        "A4_PRIVACY_USERNAME:" +
        relative(ROOT, file)
      );
    }

    if (
      /\blceda-pro\s+stop\b/i.test(text)
    ) {
      throw new Error(
        "A4_PROHIBITED_GUI_STOP_TEXT:" +
        relative(ROOT, file)
      );
    }
  }

  console.log(
    JSON.stringify({
      privacyHits: 0,
      files: files.length,
    })
  );
}

function runPublished(
  allowMissing: boolean
): void {
  const file = join(
    ROOT,
    "docs",
    "a4",
    "recovery-v1.json"
  );

  if (
    !existsSync(file) &&
    allowMissing
  ) {
    console.log(
      JSON.stringify({
        verified: true,
        publishedReceipt: "PENDING_REAL_DRILL",
      })
    );

    return;
  }

  verifyReceipt(file);

  console.log(
    JSON.stringify({
      verified: true,
      file: "docs/a4/recovery-v1.json",
    })
  );
}

function runDrill(
  args: readonly string[]
): void {
  runNode([
    "scripts/a4/real-drill.ts",
    ...args,
  ]);
}

const command =
  process.argv[2] ?? "offline";

if (command === "offline") {
  runOffline();
} else if (command === "privacy") {
  runPrivacyScan();
} else if (command === "published") {
  runPublished(
    process.argv.includes("--if-present")
  );
} else if (command === "drill") {
  runDrill(
    process.argv.slice(3)
  );
} else {
  throw new Error(
    "UNKNOWN_A4_COMMAND:" + command
  );
}

#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  execFileSync,
  spawnSync,
} from "node:child_process";

import {
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  randomUUID,
} from "node:crypto";

import {
  ROOT,
  isEntry,
  readRegular,
  sha256,
} from "./common.ts";

export const REGISTRY_V10_SHA256 =
  "de9d5cfc7d40b088b96d11c66f5b0be6e4e10c79b20ba0826dd24e14cdaf5793";

export const ORIGINAL_PACKAGE_SHA256 =
  "fbb9deb1263f22d4a3154c0c8631db809634e274377293226babcf385dcb9103";

export const ROUND3_PACKAGE_SHA256 =
  "af4078b2deaa3d25a8ac1e8dd95cdad017def33e3fbd986307d4589c168fd81c";

const PACKAGE_PATH = join(ROOT, "package.json");

const REGISTRY_PATH = join(
  ROOT,
  "fixtures",
  "ablation-3d",
  "v10",
  "registry.json"
);

const PACKAGE_REGISTRY_KEY = "../../package.json";

export function findPackagePins(
  value: unknown
): string[] {
  const found = new Set<string>();

  function visit(node: unknown): void {
    if (Array.isArray(node)) {
      if (
        node.length === 2 &&
        node[0] === PACKAGE_REGISTRY_KEY &&
        typeof node[1] === "string" &&
        /^[a-f0-9]{64}$/.test(node[1])
      ) {
        found.add(node[1]);
      }

      for (const item of node) {
        visit(item);
      }

      return;
    }

    if (
      node === null ||
      typeof node !== "object"
    ) {
      return;
    }

    for (const [key, item] of Object.entries(node)) {
      if (
        key === PACKAGE_REGISTRY_KEY &&
        typeof item === "string" &&
        /^[a-f0-9]{64}$/.test(item)
      ) {
        found.add(item);
      }

      visit(item);
    }
  }

  visit(value);

  return [...found].sort();
}

export function readRegistryPackagePin(): string {
  const bytes = readRegular(REGISTRY_PATH);

  assert.equal(
    sha256(bytes),
    REGISTRY_V10_SHA256,
    "VB3D_V10_REGISTRY_BYTES_DRIFT"
  );

  const registry = JSON.parse(bytes.toString("utf8"));

  const pins = findPackagePins(registry);

  assert.equal(
    pins.length,
    1,
    "VB3D_PACKAGE_PIN_MISSING_OR_AMBIGUOUS:" +
      JSON.stringify(pins)
  );

  const expected = pins[0]!;

  assert.match(
    expected,
    /^[0-9a-f]{64}$/,
    "VB3D_PACKAGE_PIN_INVALID"
  );

  return expected;
}

function readGitPackage(revision: string): Buffer | null {
  try {
    return execFileSync(
      "git",
      [
        "--no-replace-objects",
        "cat-file",
        "blob",
        revision + ":package.json",
      ],
      {
        cwd: ROOT,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
  } catch {
    return null;
  }
}

export function verifyPackage(): {
  registrySha256: string;
  expectedPackageSha256: string;
  actualPackageSha256: string;
  verified: true;
} {
  const expected = readRegistryPackagePin();

  const actual = sha256(
    readRegular(PACKAGE_PATH, 2 * 1024 * 1024)
  );

  assert.equal(
    actual,
    expected,
    "VB3D_PACKAGE_STRATEGY_DRIFT"
  );

  return {
    registrySha256: REGISTRY_V10_SHA256,
    expectedPackageSha256: expected,
    actualPackageSha256: actual,
    verified: true,
  };
}

export function restorePackage() {
  const expected = readRegistryPackagePin();

  const stat = lstatSync(PACKAGE_PATH);

  assert(
    stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.nlink === 1,
    "PACKAGE_NOT_PRIVATE_REGULAR_FILE"
  );

  const current = readRegular(
    PACKAGE_PATH,
    2 * 1024 * 1024
  );

  const currentHash = sha256(current);

  if (currentHash === expected) {
    return {
      ...verifyPackage(),
      restored: false,
      reason: "ALREADY_MATCHES_REGISTRY",
    };
  }

  assert.equal(
    currentHash,
    ROUND3_PACKAGE_SHA256,
    "UNRECOGNIZED_PACKAGE_EDITS_PRESERVED"
  );

  const revisions = [
    "HEAD",
    "de6526c",
    "e27412e",
  ];

  let candidate: Buffer | null = null;
  let selectedRevision = "";

  for (const revision of revisions) {
    const bytes = readGitPackage(revision);

    if (bytes && sha256(bytes) === expected) {
      candidate = bytes;
      selectedRevision = revision;
      break;
    }
  }

  assert(
    candidate,
    "NO_GIT_PACKAGE_BLOB_MATCHES_V10:" + expected
  );

  const staged = spawnSync(
    "git",
    [
      "--no-replace-objects",
      "diff",
      "--cached",
      "--quiet",
      "--",
      "package.json",
    ],
    {
      cwd: ROOT,
      windowsHide: true,
      shell: false,
      stdio: "ignore",
    }
  );

  if (staged.error) throw staged.error;

  assert.equal(
    staged.status,
    0,
    "PACKAGE_HAS_STAGED_CHANGES"
  );

  const temporary = join(
    ROOT,
    ".package-p0-1-" + randomUUID() + ".tmp"
  );

  writeFileSync(temporary, candidate, {
    flag: "wx",
    flush: true,
    mode: stat.mode & 0o777,
  });

  assert.equal(
    sha256(readRegular(temporary)),
    expected,
    "PACKAGE_STAGED_BYTES_MISMATCH"
  );

  assert.equal(
    sha256(readFileSync(PACKAGE_PATH)),
    currentHash,
    "PACKAGE_CHANGED_DURING_RESTORATION"
  );

  renameSync(temporary, PACKAGE_PATH);

  assert(!existsSync(temporary));

  return {
    ...verifyPackage(),
    restored: true,
    sourceRevision: selectedRevision,
    beforeSha256: currentHash,
    afterSha256: expected,
  };
}

interface Task {
  steps: string[][];
  minArgs: number;
  maxArgs: number;
}

const tasks: Record<string, Task> = {
  "wire:p0-1": {
    steps: [
      ["scripts/p0-1/wire-entrypoints.ts", "--apply"],
    ],
    minArgs: 0,
    maxArgs: 0,
  },

  "verify:entrypoints": {
    steps: [
      ["scripts/p0-1/wire-entrypoints.ts", "--check"],
    ],
    minArgs: 0,
    maxArgs: 0,
  },

  "verify:cache": {
    steps: [
      ["scripts/p0-1/verify-pins.ts"],
      ["scripts/verify-llm-cache.ts"],
    ],
    minArgs: 0,
    maxArgs: 0,
  },

  "verify:cache:pins": {
    steps: [
      ["scripts/p0-1/verify-pins.ts"],
    ],
    minArgs: 0,
    maxArgs: 0,
  },

  "verify:cache:all-pins": {
    steps: [
      ["scripts/p0-1/verify-pins.ts", "--require-holdout"],
    ],
    minArgs: 0,
    maxArgs: 0,
  },

  "test:p0-1": {
    steps: [
      ["--test", "scripts/p0-1/*.test.ts"],
    ],
    minArgs: 0,
    maxArgs: 0,
  },

  "capture:demo": {
    steps: [
      ["scripts/build-demo.ts", "--capture"],
    ],
    minArgs: 0,
    maxArgs: 0,
  },

  "build:demo": {
    steps: [
      ["scripts/build-demo.ts"],
    ],
    minArgs: 0,
    maxArgs: 0,
  },

  "verify:demo": {
    steps: [
      ["scripts/verify-demo.ts"],
    ],
    minArgs: 0,
    maxArgs: 1,
  },

  "test:demo": {
    steps: [
      ["--test", "scripts/p0-1/demo.acceptance.ts"],
    ],
    minArgs: 0,
    maxArgs: 0,
  },

  "release:3c": {
    steps: [
      ["scripts/p0-1/release.ts", "pack"],
    ],
    minArgs: 1,
    maxArgs: 1,
  },

  "verify:3c:release": {
    steps: [
      ["scripts/p0-1/release.ts", "verify"],
    ],
    minArgs: 1,
    maxArgs: 1,
  },

  "unpack:3c:release": {
    steps: [
      ["scripts/p0-1/release.ts", "unpack"],
    ],
    minArgs: 2,
    maxArgs: 2,
  },

  "verify:browsers": {
    steps: [
      ["scripts/p0-1/verify-browsers.ts"],
    ],
    minArgs: 0,
    maxArgs: 3,
  },

  "test:3d": {
    steps: [
      [
        "--test",
        "benchmarks/ablation-3d/*.test.ts",
        "packages/eco-engine/test/ablation-report.test.ts",
      ],
    ],
    minArgs: 0,
    maxArgs: 0,
  },
};

export function runTask(
  name: string,
  input: string[]
): number {
  const args = input[0] === "--"
    ? input.slice(1)
    : input;

  if (name === "restore:package") {
    assert.equal(args.length, 0);

    console.log(JSON.stringify(
      restorePackage(),
      null,
      2
    ));

    return 0;
  }

  if (name === "verify:package") {
    assert.equal(args.length, 0);

    console.log(JSON.stringify(
      verifyPackage(),
      null,
      2
    ));

    return 0;
  }

  if (!Object.hasOwn(tasks, name)) {
    throw new Error("UNKNOWN_P01_TASK:" + name);
  }

  const task = tasks[name]!;

  assert(
    args.length >= task.minArgs &&
      args.length <= task.maxArgs,
    "P01_ARGUMENT_COUNT:" + name
  );

  if (name === "test:3d") {
    verifyPackage();
  }

  for (const [index, step] of task.steps.entries()) {
    const final = index === task.steps.length - 1;

    const child = spawnSync(
      process.execPath,
      final ? [...step, ...args] : step,
      {
        cwd: ROOT,
        stdio: "inherit",
        windowsHide: true,
        shell: false,
        env: name === "test:3d"
          ? {
              ...process.env,
              VB3D_REGISTRY_SHA256: REGISTRY_V10_SHA256,
            }
          : process.env,
      }
    );

    if (child.error) throw child.error;

    if (child.status !== 0) {
      return child.status ?? 1;
    }
  }

  return 0;
}

if (isEntry(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);

  if (!command || command === "--help") {
    console.log(
      [
        "VeriBoard P0-1",
        "",
        "  node scripts/p0-1/run.ts <task> [arguments]",
        "",
        "  restore:package",
        "  verify:package",
        ...Object.keys(tasks).map((name) => "  " + name),
      ].join("\n")
    );

    process.exitCode = command ? 0 : 1;
  } else {
    try {
      process.exitCode = runTask(command, args);
    } catch (error) {
      console.error(
        "[P0-1]",
        error instanceof Error
          ? error.message
          : String(error)
      );

      process.exitCode = 1;
    }
  }
}

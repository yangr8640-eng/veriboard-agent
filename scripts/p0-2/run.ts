#!/usr/bin/env node

import assert from "node:assert/strict";

import { spawnSync } from "node:child_process";

import {
  ROOT,
  ANCHOR,
  isEntry,
} from "../p0-1/common.ts";

import {
  verifyPackage,
  ORIGINAL_PACKAGE_SHA256,
} from "../p0-1/run.ts";

import {
  verifyPins,
} from "../p0-1/verify-pins.ts";

import {
  checkFrozenCode,
} from "../3c/frozen-code.ts";

export function verifyFrozenBoundary() {
  const pkg = verifyPackage();

  assert.equal(
    pkg.actualPackageSha256,
    ORIGINAL_PACKAGE_SHA256,
    "ROOT_PACKAGE_BYTES_CHANGED"
  );

  const caches = verifyPins();

  const previous = process.env.VB3C_PROTOCOL_SHA;

  try {
    process.env.VB3C_PROTOCOL_SHA = ANCHOR.protocolSha;

    const protocol = checkFrozenCode(false, "verify");

    assert.equal(
      protocol,
      ANCHOR.protocolSha,
      "FROZEN_PROTOCOL_MISMATCH"
    );

    return {
      verified: true,
      packageSha256: pkg.actualPackageSha256,
      registrySha256: pkg.registrySha256,
      protocol,
      publicCacheCount: caches.publicCount,
      holdoutCacheCount: caches.holdoutCount,
    };
  } finally {
    if (previous === undefined) {
      delete process.env.VB3C_PROTOCOL_SHA;
    } else {
      process.env.VB3C_PROTOCOL_SHA = previous;
    }
  }
}

function child(args: string[]): number {
  const result = spawnSync(
    process.execPath,
    args,
    {
      cwd: ROOT,
      shell: false,
      windowsHide: true,
      stdio: "inherit",
    }
  );

  if (result.error) throw result.error;

  return result.status ?? 1;
}

export function run(
  task: string,
  args: string[]
): number {
  switch (task) {
    case "test": {
      assert.equal(args.length, 0);

      return child([
        "--test",

        "scripts/p0-2/workspace.test.ts",
        "scripts/p0-2/engineering.test.ts",
        "scripts/p0-2/service.test.ts",
        "scripts/p0-2/write.test.ts",
      ]);
    }

    case "freeze": {
      assert.equal(args.length, 0);

      console.log(
        JSON.stringify(verifyFrozenBoundary(), null, 2)
      );

      return 0;
    }

    case "probe": {
      const before = verifyFrozenBoundary();

      try {
        return child([
          "scripts/p0-2/probe-copy-isolation.ts",
          ...args,
        ]);
      } finally {
        const after = verifyFrozenBoundary();

        assert.deepEqual(
          after,
          before,
          "FROZEN_BOUNDARY_DRIFT_AFTER_PROBE"
        );
      }
    }

    case "service": {
      assert.equal(args.length, 0);

      return child([
        "--test",
        "scripts/p0-2/service.test.ts",
      ]);
    }

    case "products": {
      const before = verifyFrozenBoundary();

      try {
        return child([
          "scripts/p0-2/inspect-products.ts",
          ...args,
        ]);
      } finally {
        const after = verifyFrozenBoundary();

        assert.deepEqual(
          after,
          before,
          "PRODUCT_INSPECTION_FROZEN_DRIFT"
        );
      }
    }

    case "entrypoints": {
      assert.equal(args.length, 0);

      return child([
        "scripts/p0-1/run.ts",
        "verify:entrypoints",
      ]);
    }

    case "write": {
      assert.equal(args.length, 0);

      return child([
        "--test",
        "scripts/p0-2/write.test.ts",
      ]);
    }

    case "e2e": {
      const before = verifyFrozenBoundary();

      try {
        return child([
          "scripts/p0-2/e2e.ts",
          ...args,
        ]);
      } finally {
        const after = verifyFrozenBoundary();

        assert.deepEqual(
          after,
          before,

          "E2E_FROZEN_BOUNDARY_DRIFT"
        );
      }
    }

    case "offline": {
      assert.equal(args.length, 0);

      const before = verifyFrozenBoundary();

      const status = run("test", []);

      const after = verifyFrozenBoundary();

      assert.deepEqual(
        after,
        before,
        "FROZEN_BOUNDARY_DRIFT_AFTER_TEST"
      );

      if (status !== 0) return status;

      console.log(
        JSON.stringify({
          verified: true,
          phase: "P0-2-OFFLINE",
          frozenBoundary: after,
        }, null, 2)
      );

      return 0;
    }

    default:
      throw new Error("UNKNOWN_P02_TASK:" + task);
  }
}

if (isEntry(import.meta.url)) {
  const [task, ...args] = process.argv.slice(2);

  if (!task || task === "--help") {
    console.log([
      "VeriBoard P0-2",
      "",
      "  node scripts/p0-2/run.ts test",
      "  node scripts/p0-2/run.ts service",
      "  node scripts/p0-2/run.ts write",
      "  node scripts/p0-2/run.ts freeze",
      "  node scripts/p0-2/run.ts entrypoints",
      "  node scripts/p0-2/run.ts offline",
      "  node scripts/p0-2/run.ts probe [--bin path] [--out directory]",
      "  node scripts/p0-2/run.ts products --role repair --project <path>",
      "  node scripts/p0-2/run.ts products --role migrate --project <path>",
      "  node scripts/p0-2/run.ts e2e [--bin path] [--five-pin]",
    ].join("\n"));

    process.exitCode = task ? 0 : 1;
  } else {
    try {
      process.exitCode = run(task, args);
    } catch (error) {
      console.error(
        "[P0-2]",
        error instanceof Error
          ? error.stack ?? error.message
          : String(error)
      );

      process.exitCode = 1;
    }
  }
}

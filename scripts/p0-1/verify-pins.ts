import assert from "node:assert/strict";

import { createHash } from "node:crypto";

import {
  existsSync,
  lstatSync,
  readdirSync,
} from "node:fs";

import {
  join,
  relative,
  resolve,
} from "node:path";

import {
  ROOT,
  ANCHOR,
  compareText,
  isEntry,
  readRegular,
  sha256,
} from "./common.ts";

interface CachePin {
  name: string;
  path: string;
  count: number;
  digest: string;
  lock: boolean;
}

export const CACHE_PINS: readonly CachePin[] = [
  {
    name: "legacy-critics",
    path: "fixtures/llm-cache",
    count: 6,
    digest:
      "a06540e37ca5487363a6fbc9d06c5d18dfb6851b9ccca0df8089db54c4b0af5b",
    lock: false,
  },
  {
    name: "legacy-planner",
    path: "fixtures/planner-llm-cache/v1",
    count: 20,
    digest:
      "49049093482942caba688f9b64d509345db444d0b6ffc3c38d50299abf0be89b",
    lock: false,
  },
  {
    name: "3c-dev",
    path: "fixtures/stress-3c-planner-cache/v1",
    count: 16,
    digest:
      "dc8e20074861fe07583730baa46686a90dab82d7ec779f0a5f12cc84025a23f9",
    lock: true,
  },
];

export const HOLDOUT_PIN: CachePin = {
  name: "3c-holdout",
  path: "fixtures/stress-3c-planner-cache/holdout-v1",
  count: 11,
  digest: ANCHOR.cacheSeal,
  lock: true,
};

function walk(dir: string): string[] {
  const root = lstatSync(dir);

  assert(
    root.isDirectory() && !root.isSymbolicLink(),
    "CACHE_DIRECTORY_INVALID"
  );

  const result: string[] = [];

  for (const entry of readdirSync(dir, {
    withFileTypes: true,
  })) {
    assert(!entry.isSymbolicLink(), "CACHE_SYMLINK");

    const file = join(dir, entry.name);

    if (entry.isDirectory()) {
      result.push(...walk(file));
    } else {
      assert(entry.isFile(), "CACHE_SPECIAL_FILE");

      if (entry.name.endsWith(".json")) {
        result.push(file);
      }
    }
  }

  return result;
}

export function cacheFingerprint(dir: string): {
  count: number;
  digest: string;
} {
  const files = walk(dir)
    .map((file) => ({
      file,
      name: relative(dir, file).replaceAll("\\", "/"),
    }))
    .sort((a, b) => compareText(a.name, b.name));

  const hash = createHash("sha256");

  for (const { name, file } of files) {
    const bytes = readRegular(file);

    hash.update(
      name + "\0" + sha256(bytes) + "\n",
      "utf8"
    );
  }

  return {
    count: files.length,
    digest: hash.digest("hex"),
  };
}

export function verifyPin(
  pin: CachePin,
  base = ROOT
): void {
  const directory = resolve(base, pin.path);

  const result = cacheFingerprint(directory);

  assert.equal(
    result.count,
    pin.count,
    `CACHE_FILE_COUNT_DRIFT:${pin.name}`
  );

  assert.equal(
    result.digest,
    pin.digest,
    `CACHE_FILE_CONTENT_DRIFT:${pin.name}`
  );

  if (pin.lock) {
    const lock = readRegular(
      directory + ".sha256",
      1024
    ).toString("utf8");

    assert.equal(
      lock,
      pin.digest + "\n",
      `CACHE_LOCK_DRIFT:${pin.name}`
    );
  }
}

export function verifyPins(
  requireHoldout = false
): {
  publicCount: number;
  holdoutCount: number;
} {
  for (const pin of CACHE_PINS) {
    verifyPin(pin);
  }

  const dir = resolve(ROOT, HOLDOUT_PIN.path);

  const present = existsSync(dir);
  const locked = existsSync(dir + ".sha256");

  assert.equal(
    present,
    locked,
    "PARTIAL_HOLDOUT_CACHE"
  );

  if (requireHoldout || present) {
    verifyPin(HOLDOUT_PIN);
  }

  return {
    publicCount: CACHE_PINS.reduce(
      (n, pin) => n + pin.count,
      0
    ),
    holdoutCount: present ? HOLDOUT_PIN.count : 0,
  };
}

if (isEntry(import.meta.url)) {
  const args = process.argv.slice(2);

  assert(
    args.every((arg) => arg === "--require-holdout"),
    "UNKNOWN_PIN_ARGUMENT"
  );

  console.log(JSON.stringify({
    verified: true,
    ...verifyPins(args.includes("--require-holdout")),
  }, null, 2));
}

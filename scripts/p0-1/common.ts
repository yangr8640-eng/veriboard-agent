import assert from "node:assert/strict";

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";

import {
  dirname,
  join,
  parse,
  resolve,
  sep,
} from "node:path";

import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export const ROOT = realpathSync(
  fileURLToPath(new URL("../../", import.meta.url))
);

export const DEMO_NAME = "VeriBoard-Demo.html";

export const ZIP_NAME = "VeriBoard-3C-Evidence-v1.zip";

export const RELEASE_DIR = join(ROOT, "dist", "release");

export const PAGES_DIR = join(ROOT, "dist", "pages");

export const CAPTURE_DIR = join(
  ROOT,
  ".cache",
  "p0-1-b02"
);

export const B02_DIR = join(
  ROOT,
  "evidence-pack",
  "B02-silent-fault"
);

export const ANCHOR = Object.freeze({
  fileCount: 1156,

  rootSha256:
    "285afe80b6c921c27ebe0e9c55058954a4e973540afc72f3adbbf697e422ad65",

  protocolSha:
    "80b4c946b669e3ec2f58d491c861424c913d4cb2",

  devRunId:
    "e5875847-13d3-43cd-b8f4-417fe620bf8a",

  holdoutRunId:
    "91f6f9e1-ff8f-4dbe-9d9d-43a55f9e6da1",

  holdoutKeyPin:
    "sha256:36caefa144859a01fafd84f2d80ca275a4ab1280af97739b8e0ccfb6c13bf0b3",

  holdoutReceipt:
    "sha256:0e9f37597d562bb058be5ea296336ae0851b75a2218ee83b4096d0297a24ec4d",

  cacheSeal:
    "9a7da5b9276e21683a942c1ab9ed610d12416de11f1c36c877817ff99d61ad9e",
});

export function sha256(
  value: string | Uint8Array
): string {
  return createHash("sha256")
    .update(value)
    .digest("hex");
}

export function compareText(
  a: string,
  b: string
): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function readRegular(
  path: string,
  maximum = 256 * 1024 * 1024
): Buffer {
  const stat = lstatSync(path);

  assert(
    stat.isFile() &&
      !stat.isSymbolicLink(),
    "REGULAR_FILE_REQUIRED"
  );

  assert(
    Number.isSafeInteger(stat.size) &&
      stat.size >= 0 &&
      stat.size <= maximum,
    "FILE_SIZE_OUT_OF_RANGE"
  );

  const bytes = readFileSync(path);

  assert.equal(bytes.length, stat.size, "FILE_SIZE_CHANGED");

  return bytes;
}

export function ensureDirectory(path: string): string {
  const absolute = resolve(path);
  const root = parse(absolute).root;

  let current = root;

  for (const part of absolute
    .slice(root.length)
    .split(sep)
    .filter(Boolean)) {
    current = join(current, part);

    let stat = lstatSync(current, {
      throwIfNoEntry: false,
    });

    if (!stat) {
      mkdirSync(current, { mode: 0o700 });
      stat = lstatSync(current);
    }

    assert(
      stat.isDirectory() && !stat.isSymbolicLink(),
      "ARTIFACT_DIRECTORY_LINK_REJECTED"
    );
  }

  return realpathSync(absolute);
}

/**
 * Idempotent creation.
 * An existing different artifact is never overwritten.
 */
export function writeStable(
  path: string,
  bytes: string | Buffer
): void {
  ensureDirectory(dirname(path));

  const content = typeof bytes === "string"
    ? Buffer.from(bytes, "utf8")
    : bytes;

  if (existsSync(path)) {
    assert(
      readRegular(path).equals(content),
      "ARTIFACT_ALREADY_EXISTS_WITH_DIFFERENT_BYTES"
    );

    return;
  }

  writeFileSync(path, content, {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });

  assert(
    readRegular(path).equals(content),
    "ARTIFACT_READBACK_MISMATCH"
  );
}

export function isEntry(url: string): boolean {
  return Boolean(
    process.argv[1] &&
      resolve(process.argv[1]) === fileURLToPath(url)
  );
}

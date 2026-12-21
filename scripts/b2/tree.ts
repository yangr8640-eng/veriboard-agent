import assert from "node:assert/strict";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import {
  dirname,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

import {
  sha256,
} from "./protocol.ts";

export interface TreeFile {
  bytes: number;
  sha256: string;
  mode: number;
}

export interface TreeSnapshot {
  treeSha256: string;
  fileCount: number;
  totalBytes: number;
  files: Record<string, TreeFile>;
}

function normalizedRelative(
  root: string,
  file: string
): string {
  return relative(root, file).replaceAll("\\", "/");
}

function assertNoSymlink(
  file: string
): void {
  assert.equal(
    lstatSync(file).isSymbolicLink(),
    false,
    "B2_SYMLINK_REJECTED"
  );
}

function walk(
  root: string,
  current: string,
  files: Record<string, TreeFile>
): void {
  assertNoSymlink(current);

  for (const entry of readdirSync(current, {
    withFileTypes: true,
  })) {
    const target = join(current, entry.name);
    assertNoSymlink(target);

    if (entry.isDirectory()) {
      walk(root, target, files);
      continue;
    }

    assert.equal(
      entry.isFile(),
      true,
      "B2_SPECIAL_FILE_REJECTED"
    );

    const bytes = readFileSync(target);
    const relativePath = normalizedRelative(root, target);
    const stat = lstatSync(target);

    files[relativePath] = {
      bytes: bytes.length,
      sha256: sha256(bytes),
      mode: stat.mode & 0o777,
    };
  }
}

export function snapshotTree(
  rootInput: string
): TreeSnapshot {
  const root = resolve(rootInput);
  assertNoSymlink(root);

  const files: Record<string, TreeFile> = {};
  walk(root, root, files);

  const paths = Object.keys(files).sort();
  const lines = paths.map((path) => {
    const file = files[path]!;
    return [
      path,
      String(file.bytes),
      String(file.mode),
      file.sha256,
    ].join("\0");
  });

  const totalBytes = paths.reduce(
    (sum, path) => sum + files[path]!.bytes,
    0
  );

  return {
    treeSha256: sha256(lines.join("\n")),
    fileCount: paths.length,
    totalBytes,
    files,
  };
}

function isInside(
  parentInput: string,
  childInput: string
): boolean {
  const parent = resolve(parentInput);
  const child = resolve(childInput);
  const normalizedParent =
    process.platform === "win32"
      ? parent.toLowerCase()
      : parent;
  const normalizedChild =
    process.platform === "win32"
      ? child.toLowerCase()
      : child;
  const prefix = normalizedParent.endsWith(sep)
    ? normalizedParent
    : normalizedParent + sep;

  return (
    normalizedChild === normalizedParent ||
    normalizedChild.startsWith(prefix)
  );
}

export function copyTree(
  sourceInput: string,
  targetInput: string
): TreeSnapshot {
  const source = resolve(sourceInput);
  const target = resolve(targetInput);

  assertNoSymlink(source);
  assert.equal(
    lstatSync(source).isDirectory(),
    true,
    "B2_SOURCE_NOT_DIRECTORY"
  );

  if (target === source) {
    throw new Error("B2_COPY_SOURCE_EQUALS_TARGET");
  }

  assert.equal(
    isInside(dirname(target), target),
    true
  );

  mkdirSync(target, {
    recursive: true,
  });

  for (const entry of readdirSync(source, {
    withFileTypes: true,
  })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);

    assertNoSymlink(from);

    if (entry.isDirectory()) {
      copyTree(from, to);
      continue;
    }

    assert.equal(entry.isFile(), true);
    copyFileSync(from, to);
    chmodSync(to, lstatSync(from).mode & 0o777);
  }

  return snapshotTree(target);
}

function byteDifference(
  left: Uint8Array,
  right: Uint8Array
): number {
  const common = Math.min(left.length, right.length);
  let difference = Math.abs(left.length - right.length);

  for (let index = 0; index < common; index++) {
    if (left[index] !== right[index]) {
      difference++;
    }
  }

  return difference;
}

export interface TreeComparison {
  same: boolean;
  changedBytes: number;
  changedFiles: number;
}

export function compareTrees(
  leftRootInput: string,
  rightRootInput: string,
  leftSnapshot: TreeSnapshot,
  rightSnapshot: TreeSnapshot
): TreeComparison {
  const leftRoot = resolve(leftRootInput);
  const rightRoot = resolve(rightRootInput);
  const paths = new Set([
    ...Object.keys(leftSnapshot.files),
    ...Object.keys(rightSnapshot.files),
  ]);

  let changedBytes = 0;
  let changedFiles = 0;

  for (const path of paths) {
    const left = leftSnapshot.files[path];
    const right = rightSnapshot.files[path];

    if (!left || !right) {
      changedFiles++;
      changedBytes += left?.bytes ?? right?.bytes ?? 0;
      continue;
    }

    if (
      left.sha256 === right.sha256 &&
      left.bytes === right.bytes
    ) {
      continue;
    }

    changedFiles++;

    changedBytes += byteDifference(
      readFileSync(join(leftRoot, path)),
      readFileSync(join(rightRoot, path))
    );
  }

  return {
    same: changedBytes === 0 && changedFiles === 0,
    changedBytes,
    changedFiles,
  };
}

export function removeTreeSafely(
  rootInput: string,
  allowedParentInput: string
): boolean {
  const root = resolve(rootInput);
  const allowedParent = resolve(allowedParentInput);

  if (!isInside(allowedParent, root) || root === allowedParent) {
    return false;
  }

  try {
    const stat = lstatSync(root);

    if (stat.isSymbolicLink()) {
      return false;
    }

    rmSync(root, {
      recursive: true,
      force: false,
    });

    return true;
  } catch {
    return false;
  }
}

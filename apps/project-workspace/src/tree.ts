import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";

import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";

import {
  REPO_ROOT,
  assertNonFrozenPath,
} from "../../runtime/cache-policy.ts";

export type TreeEntry =
  | {
      path: string;
      kind: "directory";
    }
  | {
      path: string;
      kind: "file";
      bytes: number;
      sha256: string;
    };

export interface TreeManifest {
  schema: "veriboard-tree-v1";
  treeSha256: string;
  fileCount: number;
  directoryCount: number;
  totalBytes: number;
  entries: TreeEntry[];
}

export interface TreeDifference {
  identical: boolean;
  beforeSha256: string;
  afterSha256: string;
  added: string[];
  removed: string[];
  modified: string[];
  changedBytes: 0 | null;
}

export interface ProjectLocation {
  directory: string;
  manifestPath: string;
  manifestName: string;
}

export function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalized(path: string): string {
  const absolute = resolve(path);
  return process.platform === "win32"
    ? absolute.toLowerCase()
    : absolute;
}

export function samePath(a: string, b: string): boolean {
  return normalized(a) === normalized(b);
}

export function within(parent: string, child: string): boolean {
  const r = relative(normalized(parent), normalized(child));

  return (
    r === "" ||
    (
      !isAbsolute(r) &&
      r !== ".." &&
      !r.startsWith(".." + sep)
    )
  );
}

export function assertDisjoint(a: string, b: string): void {
  assert(
    !within(a, b) && !within(b, a),
    "WORKSPACE_SOURCE_OVERLAP"
  );
}

export function assertSegment(name: string): void {
  assert(
    typeof name === "string" &&
      name.length > 0 &&
      name !== "." &&
      name !== ".." &&
      !/[\\/:*?"<>|\u0000-\u001f]/u.test(name) &&
      !/[. ]$/u.test(name) &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name),
    "UNSAFE_PATH_SEGMENT"
  );

  assert(
    Buffer.from(name, "utf8").toString("utf8") === name,
    "INVALID_PATH_UNICODE"
  );
}

export function absolutePath(raw: string): string {
  assert(
    typeof raw === "string" &&
      raw.trim().length > 0 &&
      !raw.includes("\0"),
    "INVALID_PATH"
  );

  assert(
    !raw.split(/[\\/]+/).includes(".."),
    "PATH_TRAVERSAL"
  );

  assert(
    !/^[\\/]{2}/.test(raw),
    "NETWORK_OR_DEVICE_PATH"
  );

  if (process.platform === "win32") {
    assert(
      !/^[A-Za-z]:(?![\\/])/.test(raw) &&
        !/^[\\/]/.test(raw),
      "AMBIGUOUS_WINDOWS_PATH"
    );
  } else {
    assert(!raw.includes("\\"), "AMBIGUOUS_UNIX_PATH");
  }

  const path = resolve(raw);
  const root = parse(path).root;

  if (process.platform === "win32") {
    assert(/^[A-Za-z]:\\$/.test(root), "NON_LOCAL_DRIVE");
  }

  for (const part of path.slice(root.length).split(sep)) {
    if (part) assertSegment(part);
  }

  return path;
}

export function assertWritableLocation(raw: string): string {
  const path = absolutePath(raw);

  assertNonFrozenPath(path);

  for (const blocked of [
    join(REPO_ROOT, "packages"),
    join(REPO_ROOT, "benchmarks", "stress-3c", "src"),
    join(REPO_ROOT, ".git"),
  ]) {
    assert(!within(blocked, path), "FROZEN_OUTPUT_LOCATION");
  }

  assert(
    !samePath(path, REPO_ROOT) &&
      !samePath(path, parse(path).root),
    "UNSAFE_OUTPUT_ROOT"
  );

  return path;
}

export function checkedDirectory(
  raw: string,
  create = false
): string {
  const path = absolutePath(raw);

  if (create) assertWritableLocation(path);

  const root = parse(path).root;
  let current = root;

  for (const part of path.slice(root.length).split(sep)) {
    if (!part) continue;

    current = join(current, part);

    let stat = lstatSync(current, {
      throwIfNoEntry: false,
    });

    if (!stat && create) {
      try {
        mkdirSync(current, { mode: 0o700 });
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "EEXIST"
        ) {
          throw error;
        }
      }

      stat = lstatSync(current);
    }

    assert(
      stat &&
        stat.isDirectory() &&
        !stat.isSymbolicLink(),
      "DIRECTORY_LINK_OR_MISSING"
    );

    assert(
      samePath(realpathSync.native(current), current),
      "DIRECTORY_ALIAS_REJECTED"
    );
  }

  return realpathSync.native(path);
}

export function checkedRegular(raw: string): string {
  const path = absolutePath(raw);

  checkedDirectory(dirname(path));

  const stat = lstatSync(path);

  assert(
    stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.nlink === 1,
    "NON_PRIVATE_REGULAR_FILE"
  );

  assert(
    samePath(realpathSync.native(path), path),
    "FILE_ALIAS_REJECTED"
  );

  return path;
}

export function writePrivate(
  path: string,
  value: string | Uint8Array
): void {
  assertWritableLocation(path);
  checkedDirectory(dirname(path));

  writeFileSync(path, value, {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });

  checkedRegular(path);
}

export function resolveProject(input: string): ProjectLocation {
  const path = absolutePath(input);

  checkedDirectory(dirname(path));

  const st = lstatSync(path);

  assert(!st.isSymbolicLink(), "PROJECT_LINK");

  let directory: string;
  let requestedName: string | undefined;

  if (st.isDirectory()) {
    directory = checkedDirectory(path);
  } else {
    assert(
      st.isFile() && /\.eprj3$/i.test(path),
      "PROJECT_FILE_REQUIRED"
    );

    checkedRegular(path);

    directory = checkedDirectory(dirname(path));
    requestedName = basename(path);
  }

  assert(
    !samePath(directory, parse(directory).root),
    "DRIVE_ROOT_IS_NOT_PROJECT"
  );

  const names = readdirSync(directory)
    .filter((name) => /\.eprj3$/i.test(name))
    .sort(compareText);

  assert.equal(names.length, 1, "AMBIGUOUS_PROJECT_MANIFEST");

  const manifestName = names[0]!;
  assertSegment(manifestName);

  if (requestedName !== undefined) {
    assert(
      samePath(
        join(directory, requestedName),
        join(directory, manifestName)
      ),
      "PROJECT_MANIFEST_MISMATCH"
    );
  }

  return {
    directory,
    manifestPath: checkedRegular(
      join(directory, manifestName)
    ),
    manifestName,
  };
}

function readNames(directory: string): string[] {
  const result: string[] = [];
  const aliases = new Set<string>();

  for (const buffer of readdirSync(directory, {
    encoding: "buffer",
  })) {
    const name = buffer.toString("utf8");

    assert(
      Buffer.from(name, "utf8").equals(buffer),
      "NON_UTF8_FILENAME"
    );

    assertSegment(name);

    const key = name.normalize("NFC").toLowerCase();

    assert(!aliases.has(key), "PORTABLE_FILENAME_COLLISION");

    aliases.add(key);
    result.push(name);
  }

  return result.sort(compareText);
}

function transferFile(
  source: string,
  destination?: string,
  readOnly = false
): { bytes: number; sha256: string } {
  const before = lstatSync(source, { bigint: true });

  assert(
    before.isFile() &&
      !before.isSymbolicLink() &&
      before.nlink === 1n &&
      before.size >= 0n &&
      before.size <= BigInt(Number.MAX_SAFE_INTEGER),
    "UNSAFE_SOURCE_FILE"
  );

  const input = openSync(
    source,
    constants.O_RDONLY |
      (
        process.platform === "win32"
          ? 0
          : (constants.O_NOFOLLOW ?? 0)
      )
  );

  let output: number | undefined;

  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(256 * 1024);

  let bytes = 0;

  try {
    const opened = fstatSync(input, { bigint: true });

    assert(
      opened.dev === before.dev &&
        opened.ino === before.ino &&
        opened.isFile() &&
        opened.nlink === 1n,
      "SOURCE_HANDLE_CHANGED"
    );

    if (destination !== undefined) {
      output = openSync(destination, "wx", 0o600);
    }

    for (;;) {
      const n = readSync(
        input,
        buffer,
        0,
        buffer.length,
        null
      );

      if (n === 0) break;

      bytes += n;

      assert(
        BigInt(bytes) <= before.size,
        "SOURCE_GREW_DURING_READ"
      );

      const chunk = buffer.subarray(0, n);

      hash.update(chunk);

      if (output !== undefined) {
        writeFileSync(output, chunk);
      }
    }

    const after = fstatSync(input, { bigint: true });
    const named = lstatSync(source, { bigint: true });

    for (const s of [after, named]) {
      assert(
        s.isFile() &&
          s.nlink === 1n &&
          s.dev === before.dev &&
          s.ino === before.ino &&
          s.size === before.size &&
          s.mtimeNs === before.mtimeNs &&
          s.ctimeNs === before.ctimeNs,
        "SOURCE_CHANGED_DURING_READ"
      );
    }

    assert.equal(
      BigInt(bytes),
      before.size,
      "SOURCE_SIZE_CHANGED"
    );

    if (output !== undefined) {
      fsyncSync(output);

      const copied = fstatSync(output, { bigint: true });

      assert(
        copied.isFile() &&
          copied.nlink === 1n &&
          copied.size === before.size &&
          (
            copied.dev !== before.dev ||
            copied.ino !== before.ino
          ),
        "PHYSICAL_COPY_NOT_INDEPENDENT"
      );
    }
  } finally {
    try {
      if (output !== undefined) closeSync(output);
    } finally {
      closeSync(input);
    }
  }

  if (destination && readOnly) {
    checkedRegular(destination);
    chmodSync(destination, 0o400);
  }

  return {
    bytes,
    sha256: hash.digest("hex"),
  };
}

function capture(
  source: string,
  destination?: string,
  readOnly = false
): TreeManifest {
  const src = checkedDirectory(source);
  const entries: TreeEntry[] = [];

  let fileCount = 0;
  let directoryCount = 0;
  let totalBytes = 0;

  const dst = destination === undefined
    ? undefined
    : assertWritableLocation(destination);

  if (dst !== undefined) {
    assertDisjoint(src, dst);
    checkedDirectory(dirname(dst));

    mkdirSync(dst, { mode: 0o700 });
    checkedDirectory(dst);
  }

  function walk(
    current: string,
    prefix: string,
    target?: string
  ): void {
    const beforeNames = readNames(current);

    for (const name of beforeNames) {
      const file = join(current, name);
      const rel = prefix ? prefix + "/" + name : name;

      assert(within(src, file), "SOURCE_PATH_ESCAPE");

      const stat = lstatSync(file);

      assert(!stat.isSymbolicLink(), "TREE_LINK_REJECTED");

      assert(
        samePath(realpathSync.native(file), file),
        "TREE_ALIAS_REJECTED"
      );

      const next = target === undefined
        ? undefined
        : join(target, name);

      if (next !== undefined) {
        assert(dst && within(dst, next), "COPY_PATH_ESCAPE");
        assertWritableLocation(next);
      }

      if (stat.isDirectory()) {
        directoryCount++;

        entries.push({
          path: rel,
          kind: "directory",
        });

        if (next !== undefined) {
          mkdirSync(next, { mode: 0o700 });
          checkedDirectory(next);
        }

        walk(file, rel, next);
      } else {
        assert(
          stat.isFile() && stat.nlink === 1,
          "TREE_SPECIAL_OR_HARDLINK"
        );

        const digest = transferFile(file, next, readOnly);

        totalBytes += digest.bytes;

        assert(
          Number.isSafeInteger(totalBytes),
          "TREE_SIZE_OVERFLOW"
        );

        fileCount++;

        entries.push({
          path: rel,
          kind: "file",
          ...digest,
        });
      }
    }

    assert.deepEqual(
      readNames(current),
      beforeNames,
      "DIRECTORY_CHANGED_DURING_SCAN"
    );
  }

  walk(src, "", dst);

  entries.sort((a, b) => compareText(a.path, b.path));

  return {
    schema: "veriboard-tree-v1",
    treeSha256: sha256(
      JSON.stringify(["veriboard-tree-v1", entries])
    ),
    fileCount,
    directoryCount,
    totalBytes,
    entries,
  };
}

export function scanTree(directory: string): TreeManifest {
  return capture(directory);
}

export function copyTree(
  source: string,
  destination: string,
  readOnly = false
): TreeManifest {
  const captured = capture(source, destination, readOnly);
  const copied = scanTree(destination);

  assert.deepEqual(
    copied,
    captured,
    "COPY_CONTENT_MISMATCH"
  );

  return copied;
}

export function diffTrees(
  before: TreeManifest,
  after: TreeManifest
): TreeDifference {
  const a = new Map(
    before.entries.map((item) => [item.path, item])
  );

  const b = new Map(
    after.entries.map((item) => [item.path, item])
  );

  const added: string[] = [];
  const removed: string[] = [];
  const modified: string[] = [];

  for (const [path, entry] of a) {
    const other = b.get(path);

    if (!other) {
      removed.push(path);
    } else if (
      JSON.stringify(entry) !== JSON.stringify(other)
    ) {
      modified.push(path);
    }
  }

  for (const path of b.keys()) {
    if (!a.has(path)) added.push(path);
  }

  const identical =
    added.length === 0 &&
    removed.length === 0 &&
    modified.length === 0 &&
    before.treeSha256 === after.treeSha256;

  return {
    identical,
    beforeSha256: before.treeSha256,
    afterSha256: after.treeSha256,
    added: added.sort(compareText),
    removed: removed.sort(compareText),
    modified: modified.sort(compareText),
    changedBytes: identical ? 0 : null,
  };
}

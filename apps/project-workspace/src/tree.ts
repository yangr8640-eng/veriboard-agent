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
  readlinkSync,
  realpathSync,
  writeFileSync,
  type BigIntStats,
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
  win32,
} from "node:path";

import {
  REPO_ROOT,
  assertNonFrozenPath,
} from "../../runtime/path-policy.ts";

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

type EntryIdentity = Pick<
  BigIntStats,
  | "dev"
  | "ino"
  | "nlink"
  | "isDirectory"
  | "isFile"
  | "isSymbolicLink"
>;

interface PathResolution {
  path: string;
  existing: string;
  missing: string[];
}

type ExpectedKind =
  | "directory"
  | "file"
  | "either";

/**
 * 仅用于判断 Windows 已存在目录项的短名称展开。
 *
 * 不执行 I/O，不授予任何写权限。
 * 使用 win32 路径语义，允许在其他平台运行确定性单测。
 */
export function isVerifiedWindowsShortName(
  requested: string,
  canonical: string,

  visibleNames: readonly string[],

  before: EntryIdentity,
  after: EntryIdentity
): boolean {
  if (
    !win32.isAbsolute(requested) ||
    !win32.isAbsolute(canonical)
  ) {
    return false;
  }

  if (
    before.isSymbolicLink() ||
    after.isSymbolicLink()
  ) {
    return false;
  }

  const directories =
    before.isDirectory() &&
    after.isDirectory();

  const files =
    before.isFile() &&
    after.isFile();

  if (!directories && !files) {
    return false;
  }

  if (
    files &&
    (
      before.nlink !== 1n ||
      after.nlink !== 1n
    )
  ) {
    return false;
  }

  // 缺失可核实的文件身份时，禁止短路径例外。
  if (
    before.ino === 0n ||
    after.ino === 0n ||
    before.dev !== after.dev ||
    before.ino !== after.ino
  ) {
    return false;
  }

  const parentA =
    win32.dirname(requested).toLowerCase();

  const parentB =
    win32.dirname(canonical).toLowerCase();

  if (parentA !== parentB) {
    return false;
  }

  const requestedName = win32.basename(requested);
  const canonicalName = win32.basename(canonical);

  if (
    !requestedName ||
    !canonicalName ||
    requestedName.toLowerCase() ===
      canonicalName.toLowerCase()
  ) {
    return false;
  }

  // DOS 8.3 名称结构只作为必要条件。
  // 单凭 "~1" 字符串绝不能获得授权。
  if (
    !/^[^\\/:*?"<>|.\s]{1,8}(?:\.[^\\/:*?"<>|.\s]{1,3})?$/u
      .test(requestedName)
  ) {
    return false;
  }

  const shortKey = requestedName.toLowerCase();
  const longKey = canonicalName.toLowerCase();

  let longCount = 0;

  for (const name of visibleNames) {
    const key = name.toLowerCase();

    // 如果短拼写本身是真实目录项，
    // 则不能解释为另一个目录项的短名称。
    if (key === shortKey) {
      return false;
    }

    if (key === longKey) {
      longCount++;
    }
  }

  return longCount === 1;
}

/**
 * macOS 系统级 /var 映射。
 *
 * 仅接受 root 所有、指向固定目标的系统入口。
 * /private 与 /private/var 必须均为真实目录。
 * 后续用户路径继续逐级执行 lstat 守卫。
 */
function canonicalSystemPrefix(
  absolute: string
): string {
  if (
    process.platform !== "darwin" ||
    (
      absolute !== "/var" &&
      !absolute.startsWith("/var/")
    )
  ) {
    return absolute;
  }

  const alias = lstatSync("/var");

  if (!alias.isSymbolicLink()) {
    return absolute;
  }

  assert.equal(
    alias.uid,
    0,
    "UNTRUSTED_SYSTEM_VAR_OWNER"
  );

  const link = readlinkSync("/var");

  assert(
    link === "private/var" ||
      link === "/private/var",
    "UNTRUSTED_SYSTEM_VAR_TARGET"
  );

  for (const path of [
    "/private",
    "/private/var",
  ]) {
    const stat = lstatSync(path);

    assert(
      stat.isDirectory() &&
        !stat.isSymbolicLink() &&
        stat.uid === 0,
      "UNTRUSTED_MACOS_SYSTEM_DIRECTORY"
    );
  }

  assert.equal(
    realpathSync.native("/var"),
    "/private/var",
    "SYSTEM_VAR_MAPPING_CHANGED"
  );

  return "/private" + absolute;
}

function requireEntryKind(
  stat: BigIntStats,
  kind: ExpectedKind
): void {
  assert(
    !stat.isSymbolicLink(),
    "PATH_LINK_REJECTED"
  );

  if (kind === "directory") {
    assert(
      stat.isDirectory(),
      "DIRECTORY_LINK_OR_MISSING"
    );

    return;
  }

  if (kind === "file") {
    assert(
      stat.isFile() &&
        stat.nlink === 1n,
      "NON_PRIVATE_REGULAR_FILE"
    );

    return;
  }

  assert(
    stat.isDirectory() ||
      (
        stat.isFile() &&
        stat.nlink === 1n
      ),
    "PATH_SPECIAL_OR_HARDLINK"
  );
}

function verifyExistingChild(
  parent: string,
  name: string,

  before: BigIntStats,

  kind: ExpectedKind
): string {
  assertSegment(name);

  // 必须先检查原始目录项，再调用 realpath。
  requireEntryKind(before, kind);

  const named = join(parent, name);

  const canonical = absolutePath(
    realpathSync.native(named)
  );

  assert(
    samePath(dirname(canonical), parent) &&
      !samePath(canonical, parent),
    "PATH_PARENT_ALIAS_REJECTED"
  );

  const physical = lstatSync(
    canonical,
    { bigint: true }
  );

  requireEntryKind(physical, kind);

  assert(
    before.dev === physical.dev &&
      before.ino === physical.ino &&
      before.isDirectory() ===
        physical.isDirectory() &&
      before.isFile() === physical.isFile(),

    "PATH_ENTRY_IDENTITY_CHANGED"
  );

  if (!samePath(named, canonical)) {
    assert(
      process.platform === "win32",

      kind === "file"
        ? "FILE_ALIAS_REJECTED"
        : "DIRECTORY_ALIAS_REJECTED"
    );

    // 只在发生名称展开时枚举父目录。
    // 普通路径不会额外读取兄弟目录名称。
    const visibleNames = readdirSync(parent);

    assert(
      isVerifiedWindowsShortName(
        named,
        canonical,
        visibleNames,
        before,
        physical
      ),

      kind === "file"
        ? "FILE_ALIAS_REJECTED"
        : "DIRECTORY_ALIAS_REJECTED"
    );
  }

  // 在名称展开及身份检查后再次确认原始目录项。
  const after = lstatSync(named, {
    bigint: true,
  });

  requireEntryKind(after, kind);

  assert(
    after.dev === physical.dev &&
      after.ino === physical.ino &&
      after.isDirectory() ===
        physical.isDirectory() &&
      after.isFile() === physical.isFile(),

    "PATH_ENTRY_CHANGED_DURING_RESOLUTION"
  );

  return canonical;
}

/**
 * 解析最长已存在路径前缀。
 * 整个过程不创建任何文件或目录。
 */
function inspectPath(
  raw: string,
  kind: ExpectedKind,
  allowMissing: boolean
): PathResolution {
  const lexical = absolutePath(raw);

  const absolute = canonicalSystemPrefix(
    lexical
  );

  const root = parse(absolute).root;

  const parts = absolute
    .slice(root.length)
    .split(sep)
    .filter(Boolean);

  let current = root;

  if (parts.length === 0) {
    assert(
      kind !== "file",
      "NON_PRIVATE_REGULAR_FILE"
    );

    return {
      path: root,
      existing: root,
      missing: [],
    };
  }

  for (let index = 0; index < parts.length; index++) {
    const name = parts[index]!;

    assertSegment(name);

    const named = join(current, name);

    const stat = lstatSync(named, {
      bigint: true,
      throwIfNoEntry: false,
    });

    if (!stat) {
      assert(
        allowMissing,
        "DIRECTORY_OR_FILE_MISSING"
      );

      const missing = parts.slice(index);

      const path = join(current, ...missing);

      assert(
        within(current, path) &&
          !samePath(current, path),
        "MISSING_SUFFIX_ESCAPE"
      );

      return {
        path,
        existing: current,
        missing,
      };
    }

    const expected =
      index === parts.length - 1
        ? kind
        : "directory";

    current = verifyExistingChild(
      current,
      name,
      stat,
      expected
    );
  }

  return {
    path: current,
    existing: current,
    missing: [],
  };
}

// REPO_ROOT 由模块所在位置确定。
// 额外保存平台原生规范路径以覆盖 Windows 短名称。
const NATIVE_REPO_ROOT =
  realpathSync.native(REPO_ROOT);

function enforceOutputPolicy(
  path: string
): void {
  assertNonFrozenPath(path);

  for (const repository of [
    REPO_ROOT,
    NATIVE_REPO_ROOT,
  ]) {
    for (const blocked of [
      join(repository, "packages"),

      join(
        repository,

        "benchmarks",

        "stress-3c",

        "src"
      ),

      join(repository, "fixtures"),

      join(repository, "scripts", "3c"),

      join(
        repository,

        "scripts",

        "verify-llm-cache.ts"
      ),

      join(repository, "package.json"),

      join(repository, ".git"),
    ]) {
      assert(
        !within(blocked, path),
        "FROZEN_OUTPUT_LOCATION"
      );
    }

    assert(
      !samePath(path, repository),
      "UNSAFE_OUTPUT_ROOT"
    );
  }

  assert(
    !samePath(path, parse(path).root),
    "UNSAFE_OUTPUT_ROOT"
  );
}

function resolveOutput(
  raw: string,
  kind: ExpectedKind
): PathResolution {
  const lexical = absolutePath(raw);

  // 原始拼写与物理规范拼写均必须满足冻结策略。
  enforceOutputPolicy(lexical);

  const resolution = inspectPath(
    lexical,
    kind,
    true
  );

  enforceOutputPolicy(resolution.path);

  return resolution;
}

export function assertWritableLocation(
  raw: string
): string {
  return resolveOutput(raw, "either").path;
}

export function checkedDirectory(
  raw: string,
  create = false
): string {
  if (!create) {
    return inspectPath(
      raw,
      "directory",
      false
    ).path;
  }

  // 先完整解析既有前缀和待创建后缀。
  // 到这里为止尚未产生任何写入。
  const plan = resolveOutput(
    raw,
    "directory"
  );

  let current = plan.existing;

  for (const name of plan.missing) {
    assertSegment(name);

    const next = join(current, name);

    enforceOutputPolicy(next);

    try {
      mkdirSync(next, {
        mode: 0o700,
      });
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "EEXIST"
      ) {
        throw error;
      }
    }

    const stat = lstatSync(next, {
      bigint: true,
    });

    const canonical = verifyExistingChild(
      current,
      name,
      stat,
      "directory"
    );

    // 预检时不存在的名字，不能在创建期间
    // 被另一个新出现的目录项重新解释成短名称。
    assert(
      samePath(next, canonical),
      "OUTPUT_DIRECTORY_CHANGED_DURING_CREATE"
    );

    enforceOutputPolicy(canonical);

    current = canonical;
  }

  assert(
    samePath(current, plan.path),
    "OUTPUT_DIRECTORY_RESOLUTION_DRIFT"
  );

  return current;
}

export function checkedRegular(
  raw: string
): string {
  return inspectPath(
    raw,
    "file",
    false
  ).path;
}

export function writePrivate(
  path: string,
  value: string | Uint8Array
): void {
  const destination = assertWritableLocation(
    path
  );

  checkedDirectory(dirname(destination));

  writeFileSync(destination, value, {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });

  const actual = checkedRegular(destination);

  assert(
    samePath(actual, destination),
    "PRIVATE_FILE_IDENTITY_CHANGED"
  );
}

export function resolveProject(
  input: string
): ProjectLocation {
  // 先规范化所有真实存在的父目录与最终目录项。
  // 因此支持工程目录或工程文件本身使用短名称。
  const path = inspectPath(
    input,
    "either",
    false
  ).path;

  const st = lstatSync(path);

  assert(
    !st.isSymbolicLink(),
    "PROJECT_LINK"
  );

  let directory: string;

  let requestedName: string | undefined;

  if (st.isDirectory()) {
    directory = path;
  } else {
    assert(
      st.isFile() &&
        st.nlink === 1 &&
        /\.eprj3$/i.test(path),

      "PROJECT_FILE_REQUIRED"
    );

    directory = checkedDirectory(
      dirname(path)
    );

    requestedName = basename(path);
  }

  assert(
    !samePath(
      directory,
      parse(directory).root
    ),
    "DRIVE_ROOT_IS_NOT_PROJECT"
  );

  const names = readdirSync(directory)
    .filter((name) => /\.eprj3$/i.test(name))
    .sort(compareText);

  assert.equal(
    names.length,
    1,
    "AMBIGUOUS_PROJECT_MANIFEST"
  );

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

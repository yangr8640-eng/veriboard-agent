import assert from "node:assert/strict";

import { execFileSync } from "node:child_process";

import {
  mkdtempSync,
} from "node:fs";

import {
  isAbsolute,
  join,
  posix,
} from "node:path";

import {
  checkedDirectory,
  checkedRegular,
  samePath,
  sha256,

  type TreeManifest,
} from "../../apps/project-workspace/src/tree.ts";

import {
  verifyGitBlob,
  verifyGitIndex,

  type Candidate,
} from "./screen.ts";

import {
  ROOT,
  safeRelative,
  rebuildGitTree,

  type GitFile,
  type OfflineRecord,
} from "./registry.ts";

export const CACHE = join(
  ROOT,
  ".cache",
  "p0-4b"
);

export type GitRead = (
  ...args: string[]
) => Buffer;

export function gitTransport(
  online: boolean,

  source: Readonly<NodeJS.ProcessEnv> =
    process.env
): {
  env: NodeJS.ProcessEnv;
  transport: string[];
} {
  const entries = Object.entries(source);

  const env: NodeJS.ProcessEnv =
    Object.fromEntries(
      entries.filter(
        ([key]) => !/^GIT_/i.test(key)
      )
    );

  if (!online) {
    return {
      env,
      transport: [],
    };
  }

  const caEntries = entries.filter(
    ([key, value]) =>
      /^GIT_SSL_CAINFO$/i.test(key) &&
      value !== undefined
  );

  assert(
    caEntries.length <= 1,

    "AMBIGUOUS_GIT_SSL_CAINFO"
  );

  if (caEntries.length === 1) {
    const value = caEntries[0]![1];

    assert(
      typeof value === "string" &&
        value.length > 0 &&
        !/[\0\r\n]/.test(value) &&
        isAbsolute(value),

      "INVALID_GIT_SSL_CAINFO_PATH"
    );

    env.GIT_SSL_CAINFO =
      checkedRegular(value);
  }

  const transport = [
    "-c",
    "protocol.version=2",

    "-c",
    "http.sslVerify=true",

    "-c",
    "http.followRedirects=false",

    "-c",
    "http.version=HTTP/1.1",

    ...(process.platform === "win32"
      ? [
          "-c",
          "http.sslBackend=openssl",
        ]
      : []),

    "-c",
    "credential.helper=",
  ];

  return {
    env,
    transport,
  };
}

function runGit(
  directory: string,

  online: boolean,

  args: string[]
): Buffer {
  const {
    env,
    transport,
  } = gitTransport(online);

  return execFileSync(
    "git",

    [
      "--no-replace-objects",
      "--literal-pathspecs",

      "-C",
      checkedDirectory(directory),

      ...transport,

      ...args,
    ],

    {
      shell: false,
      windowsHide: true,

      timeout: online
        ? 600_000
        : 90_000,

      maxBuffer: 192 * 1024 * 1024,

      stdio: [
        "ignore",
        "pipe",
        "pipe",
      ],

      env: {
        ...env,

        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_NO_LAZY_FETCH: "1",

        GIT_ALLOW_PROTOCOL:
          online ? "https" : "none",

        GIT_CONFIG_NOSYSTEM: "1",

        GIT_CONFIG_GLOBAL:
          process.platform === "win32"
            ? "NUL"
            : "/dev/null",
      },
    }
  );
}

function decode(bytes: Buffer): string {
  return new TextDecoder(
    "utf-8",

    { fatal: true }
  ).decode(bytes);
}

function reader(directory: string): GitRead {
  return (...args) => {
    assert(
      [
        "ls-tree",
        "rev-parse",
        "cat-file",
        "config",
      ].includes(args[0] ?? ""),

      "UNREGISTERED_GIT_READ"
    );

    return runGit(
      directory,
      false,
      args
    );
  };
}

export function githubUrl(
  repository: string
): string {
  assert(
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
      .test(repository),

    "INVALID_UPSTREAM_REPOSITORY"
  );

  safeRelative(repository);

  return `https://github.com/${repository}.git`;
}

export function localGit(
  row: Candidate
): GitRead {
  const [, repository, commit] = row;

  const directory = checkedDirectory(
    join(
      CACHE,
      "upstream",
      ...repository.split("/")
    )
  );

  checkedDirectory(
    join(directory, ".git")
  );

  const git = reader(directory);

  const top = checkedDirectory(
    decode(
      git("rev-parse", "--show-toplevel")
    ).trim()
  );

  assert(
    samePath(top, directory),

    "LOCAL_UPSTREAM_ROOT_MISMATCH"
  );

  const origin = decode(
    git(
      "config",
      "--local",
      "--get",
      "remote.origin.url"
    )
  ).trim();

  const url = githubUrl(repository);

  assert(
    origin === url ||
      origin === url.slice(0, -4),

    "LOCAL_UPSTREAM_ORIGIN_MISMATCH"
  );

  assert.equal(
    decode(
      git(
        "rev-parse",
        "--verify",
        "HEAD^{commit}"
      )
    ).trim(),

    commit,

    "LOCAL_UPSTREAM_COMMIT_MISMATCH"
  );

  return git;
}

export function fetchGit(
  row: Candidate
): GitRead {
  const [, repository, commit] = row;

  const url = githubUrl(repository);

  assert.match(
    commit,
    /^[a-f0-9]{40}$/
  );

  const parent = checkedDirectory(
    join(CACHE, "objects"),

    true
  );

  const directory = checkedDirectory(
    mkdtempSync(
      join(parent, "bare-")
    )
  );

  runGit(
    directory,
    false,

    [
      "init",
      "--quiet",
      "--bare",
      "--template=",
      "--object-format=sha1",
    ]
  );

  runGit(
    directory,
    true,

    [
      "fetch",
      "--quiet",

      "--depth=1",
      "--no-tags",
      "--no-recurse-submodules",

      url,
      commit,
    ]
  );

  const git = reader(directory);

  assert.equal(
    decode(
      git(
        "rev-parse",
        "--verify",
        "FETCH_HEAD^{commit}"
      )
    ).trim(),

    commit,

    "FETCHED_COMMIT_MISMATCH"
  );

  return git;
}

export function parseGitFiles(
  tree: TreeManifest,

  listing: Buffer
): GitFile[] {
  const blobs = verifyGitIndex(
    tree.entries,
    listing
  );

  const modes = new Map<
    string,
    GitFile["mode"]
  >();

  const rows = decode(listing)
    .split("\0");

  assert.equal(rows.pop(), "");

  for (const line of rows) {
    if (line.startsWith("040000 tree ")) {
      continue;
    }

    const match =
      /^(100644|100755) blob ([a-f0-9]{40})\t([\s\S]+)$/u
        .exec(line);

    assert(
      match,

      "UNSUPPORTED_GIT_FILE"
    );

    const path = safeRelative(match[3]!);

    assert(!modes.has(path));

    assert.equal(
      blobs.get(path),

      match[2]
    );

    modes.set(
      path,

      match[1] as GitFile["mode"]
    );
  }

  return tree.entries.flatMap(
    (entry): GitFile[] => {
      if (entry.kind !== "file") {
        return [];
      }

      const mode = modes.get(entry.path);

      const gitBlobOid =
        blobs.get(entry.path);

      assert(
        mode && gitBlobOid,

        "GIT_FILE_METADATA_MISSING"
      );

      return [{
        path: entry.path,
        mode,
        gitBlobOid,
      }];
    }
  );
}

export function verifyUpstreamTree(
  git: GitRead,

  screen: OfflineRecord
): GitFile[] {
  const { source, tree } = screen;

  const commit = source.commit;

  assert.match(commit, /^[a-f0-9]{40}$/);

  assert.equal(
    source.projectDir,

    posix.dirname(
      safeRelative(source.manifest)
    )
  );

  assert.equal(
    decode(
      git(
        "rev-parse",

        "--verify",

        `${commit}^{commit}`
      )
    ).trim(),

    commit,

    "GIT_COMMIT_OBJECT_MISMATCH"
  );

  const treeOid = decode(
    git(
      "rev-parse",
      "--verify",

      source.projectDir === "."
        ? `${commit}^{tree}`
        : `${commit}:${source.projectDir}`
    )
  ).trim();

  assert.equal(
    treeOid,
    source.treeOid,

    "GIT_PROJECT_TREE_MISMATCH"
  );

  const listing = git(
    "ls-tree",
    "-r",
    "-t",
    "-z",
    treeOid
  );

  const files = parseGitFiles(
    tree,
    listing
  );

  assert.equal(
    rebuildGitTree(tree, files),

    treeOid,

    "REBUILT_GIT_TREE_MISMATCH"
  );

  return files;
}

export function readPinnedBlob(
  git: GitRead,

  oid: string,

  bytes: number,

  expectedSha256: string
): Buffer {
  assert.match(oid, /^[a-f0-9]{40}$/);

  assert.match(
    expectedSha256,
    /^[a-f0-9]{64}$/
  );

  assert(
    Number.isSafeInteger(bytes) &&
      bytes >= 0 &&
      bytes <= 160 * 1024 * 1024,

    "INVALID_PINNED_BLOB_SIZE"
  );

  const raw = git(
    "cat-file",
    "blob",
    oid
  );

  assert.equal(
    raw.length,
    bytes,

    "PINNED_BLOB_SIZE_MISMATCH"
  );

  verifyGitBlob(raw, oid);

  assert.equal(
    sha256(raw),

    expectedSha256,

    "PINNED_BLOB_SHA256_MISMATCH"
  );

  return raw;
}

export function readPinnedNotice(
  git: GitRead,

  commit: string,

  path: string,

  expectedSha256: string
): Buffer {
  assert.match(
    commit,
    /^[a-f0-9]{40}$/
  );

  safeRelative(path);

  const listing = git(
    "ls-tree",

    "-z",

    commit,

    "--",

    path
  );

  const match =
    /^(100644|100755) blob ([a-f0-9]{40})\t([^\0]+)\0$/u
      .exec(decode(listing));

  assert(
    match &&
      match[3] === path,

    "LICENSE_GIT_ENTRY_INVALID"
  );

  const oid = match[2]!;

  const raw = git(
    "cat-file",
    "blob",
    oid
  );

  assert(
    raw.length > 0 &&
      raw.length <= 8 * 1024 * 1024,

    "LICENSE_FILE_SIZE_INVALID"
  );

  verifyGitBlob(raw, oid);

  assert.equal(
    sha256(raw),

    expectedSha256,

    "LICENSE_BYTES_CHANGED:" + path
  );

  return raw;
}

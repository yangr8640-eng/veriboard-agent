import assert from "node:assert/strict";

import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
} from "node:fs";

import { dirname, join } from "node:path";

import {
  assertDisjoint,
  checkedDirectory,
  checkedRegular,

  scanTree,
  sha256,
  within,
  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

import {
  CANDIDATES,
  verifyGitBlob,
} from "./screen.ts";

import {
  jsonBytes,
  loadRegistration,
  safeRelative,
  verifyTree,

  type CaseId,
  type Registry,
  type RegistryCase,
} from "./registry.ts";

import {
  CACHE,
  fetchGit,
  localGit,

  readPinnedBlob,
  readPinnedNotice,

  verifyUpstreamTree,

  type GitRead,
} from "./upstream.ts";

export function selectCases(
  registry: Registry,

  ids: readonly string[]
): RegistryCase[] {
  assert.equal(
    ids.length,

    new Set(ids).size,

    "DUPLICATE_FETCH_ID"
  );

  if (!ids.length) {
    return registry.cases.filter(
      (c) =>
        c.role !== "AUXILIARY_DIAGNOSTIC"
    );
  }

  for (const id of ids) {
    assert(
      registry.cases.some((r) => r.id === id),

      "UNKNOWN_FETCH_ID"
    );
  }

  return registry.cases.filter(
    (r) => ids.includes(r.id)
  );
}

function outputFile(
  directory: string,

  relativePath: string,

  bytes: Buffer
): void {
  const path = join(
    directory,

    ...safeRelative(relativePath).split("/")
  );

  assert(
    within(directory, path),

    "MATERIALIZATION_PATH_ESCAPE"
  );

  checkedDirectory(
    dirname(path),
    true
  );

  writePrivate(path, bytes);
}

export function verifyMaterializedProject(
  directory: string,

  row: RegistryCase
): void {
  const actual = scanTree(
    checkedDirectory(directory)
  );

  const expected = row.screen.tree;

  verifyTree(
    actual,
    expected.treeSha256
  );

  assert.deepEqual(
    actual,

    expected,

    "MATERIALIZED_TREE_MISMATCH"
  );

  const blobs = new Map(
    row.gitFiles.map((file) => [
      file.path,

      file.gitBlobOid,
    ])
  );

  for (const entry of expected.entries) {
    if (entry.kind !== "file") {
      continue;
    }

    const path = join(
      directory,

      ...safeRelative(entry.path).split("/")
    );

    const raw = readFileSync(
      checkedRegular(path)
    );

    const oid = blobs.get(entry.path);

    assert(oid, "MISSING_GIT_BLOB_ID");

    verifyGitBlob(raw, oid);

    assert.equal(raw.length, entry.bytes);

    assert.equal(
      sha256(raw),
      entry.sha256,

      "MATERIALIZED_FILE_DIGEST_CHANGED"
    );
  }

  assert.deepEqual(
    scanTree(directory),

    expected,

    "MATERIALIZED_TREE_CHANGED_DURING_VERIFY"
  );
}

function verifyNotices(
  directory: string,

  row: RegistryCase
): void {
  const tree = scanTree(
    checkedDirectory(directory)
  );

  const expected =
    row.screen.license.noticeCandidates;

  const actual = tree.entries.flatMap(
    (entry) =>
      entry.kind === "file"
        ? [{
            path: entry.path,
            sha256: entry.sha256,
          }]
        : []
  );

  assert.deepEqual(
    actual,

    expected,

    "MATERIALIZED_LICENSE_MISMATCH"
  );

  const expectedDirs = new Set<string>();

  for (const notice of expected) {
    const parts = notice.path.split("/");

    parts.pop();

    while (parts.length) {
      expectedDirs.add(parts.join("/"));
      parts.pop();
    }
  }

  assert.deepEqual(
    tree.entries
      .filter((v) => v.kind === "directory")
      .map((v) => v.path),

    [...expectedDirs].sort(),

    "UNEXPECTED_LICENSE_DIRECTORY"
  );
}

export function verifyMaterializedCase(
  batch: string,

  row: RegistryCase
) {
  const root = checkedDirectory(
    join(batch, row.id)
  );

  assert.deepEqual(
    readdirSync(root).sort(),

    ["notices", "project"],

    "MATERIALIZED_CASE_LAYOUT_INVALID"
  );

  const project = checkedDirectory(
    join(root, "project")
  );

  const notices = checkedDirectory(
    join(root, "notices")
  );

  assertDisjoint(project, notices);

  verifyMaterializedProject(project, row);

  verifyNotices(notices, row);

  const name =
    row.screen.source.manifest
      .split("/")
      .at(-1)!;

  const manifestPath = checkedRegular(
    join(project, name)
  );

  return {
    id: row.id,

    role: row.role,

    treeSha256:
      row.screen.tree.treeSha256,

    manifestPath,

    fileCount:
      row.screen.tree.fileCount,

    totalBytes:
      row.screen.tree.totalBytes,

    licenseFiles:
      row.screen.license.noticeCandidates.length,

    verified: true,
  };
}

export function materializeCase(
  git: GitRead,

  batch: string,

  row: RegistryCase
) {
  const files = verifyUpstreamTree(
    git,

    row.screen
  );

  assert.deepEqual(
    files,

    row.gitFiles,

    "UPSTREAM_GIT_FILE_SET_DRIFT"
  );

  const root = join(batch, row.id);

  assert(
    !lstatSync(root, {
      throwIfNoEntry: false,
    }),

    "MATERIALIZED_CASE_ALREADY_EXISTS"
  );

  const project = checkedDirectory(
    join(root, "project"),

    true
  );

  const notices = checkedDirectory(
    join(root, "notices"),

    true
  );

  const gitFiles = new Map(
    files.map((f) => [f.path, f])
  );

  for (const entry of row.screen.tree.entries) {
    safeRelative(entry.path);

    if (entry.kind === "directory") {
      checkedDirectory(
        join(
          project,
          ...entry.path.split("/")
        ),

        true
      );

      continue;
    }

    const file = gitFiles.get(entry.path);

    assert(
      file,

      "REGISTERED_BLOB_UNAVAILABLE"
    );

    const bytes = readPinnedBlob(
      git,

      file.gitBlobOid,

      entry.bytes,

      entry.sha256
    );

    outputFile(
      project,
      entry.path,
      bytes
    );
  }

  for (const notice of
    row.screen.license.noticeCandidates
  ) {
    const bytes = readPinnedNotice(
      git,

      row.screen.source.commit,

      notice.path,

      notice.sha256
    );

    outputFile(
      notices,

      notice.path,

      bytes
    );
  }

  return verifyMaterializedCase(
    batch,
    row
  );
}

function receipt(
  rows: readonly RegistryCase[],

  registrationSha256: string
) {
  return {
    schema: "vb-p04b-fetch-v1",

    registrationSha256,

    completed: true,

    cases: rows.map((row) => ({
      id: row.id,

      role: row.role,

      commit:
        row.screen.source.commit,

      gitTreeOid:
        row.screen.source.treeOid,

      treeSha256:
        row.screen.tree.treeSha256,
    })),
  };
}

export function verifyBatch(
  batch: string,

  rows: RegistryCase[],

  registrationSha256: string
) {
  const root = checkedDirectory(batch);

  const index = readFileSync(
    checkedRegular(
      join(root, "index.json")
    )
  );

  assert(
    index.equals(
      jsonBytes(
        receipt(rows, registrationSha256)
      )
    ),

    "MATERIALIZATION_RECEIPT_INVALID"
  );

  assert.deepEqual(
    readdirSync(root).sort(),

    [
      "index.json",
      ...rows.map((r) => r.id),
    ].sort(),

    "MATERIALIZATION_BATCH_LAYOUT_INVALID"
  );

  return rows.map(
    (row) => verifyMaterializedCase(
      root,
      row
    )
  );
}

function main(): void {
  const args = process.argv.slice(2);

  const mode = args.shift();

  assert(
    mode === "--local" ||
      mode === "--online" ||
      mode === "--verify",

    "FETCH_MODE_REQUIRED"
  );

  const bundle = loadRegistration(
    process.env.VB_P04B_REGISTRATION_SHA256
  );

  const batchName = mode === "--verify"
    ? args.shift()
    : undefined;

  const selected = selectCases(
    bundle.registry,
    args
  );

  assert(
    selected.length > 0,
    "NO_FETCH_CASES"
  );

  const parent = checkedDirectory(
    join(CACHE, "originals"),
    mode !== "--verify"
  );

  let batch: string;

  if (mode === "--verify") {
    assert(
      typeof batchName === "string" &&
        /^batch-[A-Za-z0-9]{6}$/
          .test(batchName),

      "INVALID_FETCH_BATCH_NAME"
    );

    batch = checkedDirectory(
      join(parent, batchName)
    );

    assert(
      within(parent, batch),

      "FETCH_BATCH_ESCAPE"
    );
  } else {
    batch = checkedDirectory(
      mkdtempSync(
        join(parent, "batch-")
      )
    );

    console.error(
      "[P0-4B] Materialization " + batch
    );

    const repositories = new Map<
      string,
      GitRead
    >();

    for (const record of selected) {
      const candidate = CANDIDATES.find(
        (r) => r[0] === record.id
      );

      assert(candidate);

      const key =
        candidate[1] + "@" + candidate[2];

      let git = repositories.get(key);

      if (!git) {
        git = mode === "--online"
          ? fetchGit(candidate)
          : localGit(candidate);

        repositories.set(key, git);
      }

      materializeCase(
        git,

        batch,

        record
      );
    }

    // 所有工程及许可证均通过校验后才签发批次回执。
    writePrivate(
      join(batch, "index.json"),

      jsonBytes(
        receipt(
          selected,

          bundle.registrationSha256
        )
      )
    );
  }

  const results = verifyBatch(
    batch,

    selected,

    bundle.registrationSha256
  );

  const ids: CaseId[] = results.map(
    (r) => r.id
  );

  console.log(JSON.stringify({
    verified: true,

    mode,

    batchName:
      batch.split(/[\\/]/).at(-1),

    registrationSha256:
      bundle.registrationSha256,

    projects: ids.length,

    files: results.reduce(
      (sum, r) => sum + r.fileCount,
      0
    ),

    totalBytes: results.reduce(
      (sum, r) => sum + r.totalBytes,
      0
    ),

    ids,

    results,

    upstreamDesignRedistributed: false,

    externalModelCalls: 0,

    editorSessions: 0,

    hardwareRelease: "HOLD",
  }, null, 2));
}

if (import.meta.main) {
  main();
}

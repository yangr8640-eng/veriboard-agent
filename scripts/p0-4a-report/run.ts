#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  execFileSync,
} from "node:child_process";

import {
  lstatSync,
  readFileSync,
  readdirSync,
} from "node:fs";

import {
  join,
  resolve,
} from "node:path";

import {
  verifyRepository,
} from "../p1/release.ts";

import {
  PIN,
  loadPublication,
  validateAcceptance,
} from "../p0-4a-publish/run.ts";

import {
  ROOT,
  D2,
  d2Readme,
  renderD3Readme,
  verifyReadme,
} from "./readme.ts";

import {
  OUTPUT_NAMES,
  compose,
  outputPath,
  parseArgs,
  readClassic,
  renderArtifacts,
  sha256,
  verifyFrozen,
} from "./compose-report.ts";

const P1 =
  "98d95759db11c0d04d4f46b3ebf1ded6ca3e4aa8";

const P2 =
  "c2326f4ffc813a1c4d0d220b5a3a3871a3c9a759";

const MODIFIED = [
  ".github/workflows/p0-4a.yml",
  "README.md",
  "scripts/p2/run.ts",
].sort();

const ADDED = [
  "scripts/p0-4a-report/compose-report.ts",
  "scripts/p0-4a-report/offline.test.ts",
  "scripts/p0-4a-report/readme.ts",
  "scripts/p0-4a-report/run.ts",
].sort();

const SCOPE = [
  ...MODIFIED,
  ...ADDED,
].sort();

const PUBLICATION = {
  "docs/p0-4a-amend/ACCEPTANCE.md":
    "42b1d98aa5d26e092ca879eada49478e1b7ac71303a34aae772d416659185ece",

  "docs/p0-4a-amend/evidence-v1.json":
    "0c11cadf27943042bd268283ae34c35a4489498e85cbef640e44cd27493f624b",

  "docs/p0-4a-amend/evidence-v1.sha256":
    "c8461f96bc40993cf2bf2ba9909d10273ead5a6a64af3e020b7eede8d20e8900",

  "scripts/p0-4a-publish/offline.test.ts":
    "d4ab97555daafd6cbcd80f1e8812e7695f96b8dbb5276011ed7531e5ecf26354",

  "scripts/p0-4a-publish/run.ts":
    "1d1a2bf0e8f52daf3742e0d368db8adbec4eaea0e21a4be550140b571cd3d73b",
} as const;

const ORIGINAL_WORKFLOW_SHA256 =
  "fed3c50395226e6d672a1fe4502cd6504ed538dba3d0a0fe76a4017c862a73e6";

const RELEASE_FILES = [
  "package.json",

  "docs/releases/v0.4.0.md",

  "docs/releases/v0.4.0.json",

  "docs/assets/promo-contact-sheet.jpg",

  "docs/assets/promo-video-card.jpg",

  "docs/assets/studio-smt-review.jpg",
] as const;

function bytes(path: string): Buffer {
  const file = join(ROOT, path);

  const info = lstatSync(file);

  assert(
    info.isFile() &&
      !info.isSymbolicLink() &&
      info.nlink === 1,

    "D3_REGULAR_FILE"
  );

  return readFileSync(file);
}

function text(path: string): string {
  const result = new TextDecoder(
    "utf-8",
    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(bytes(path));

  assert(
    !result.startsWith("\uFEFF") &&
      !result.includes("\r"),

    "D3_ENCODING"
  );

  return result;
}

function gitBytes(...args: string[]): Buffer {
  return execFileSync(
    "git",

    args,

    {
      cwd: ROOT,

      shell: false,

      windowsHide: true,

      maxBuffer: 64 * 1024 * 1024,

      stdio: [
        "ignore",
        "pipe",
        "pipe",
      ],

      env: {
        ...process.env,

        GIT_TERMINAL_PROMPT: "0",

        GIT_OPTIONAL_LOCKS: "0",
      },
    }
  );
}

function git(...args: string[]): string {
  return gitBytes(...args)
    .toString("utf8")
    .trim();
}

function paths(...args: string[]): string[] {
  const buffer = gitBytes(...args);

  if (buffer.length === 0) return [];

  assert.equal(
    buffer.at(-1),

    0,

    "D3_INVALID_GIT_PATHS"
  );

  return new TextDecoder(
    "utf-8",
    { fatal: true }
  ).decode(buffer)
    .split("\0")
    .filter(Boolean)
    .sort();
}

function blob(
  revision: string,
  path: string
): Buffer {
  return gitBytes(
    "cat-file",
    "blob",
    revision + ":" + path
  );
}

function checkBlob(
  revision: string,
  path: string
): void {
  assert(
    blob(revision, path).equals(bytes(path)),

    "D3_BLOB_DRIFT"
  );
}

function historicalBoundary() {
  assert.equal(
    git("show", "-s", "--format=%P", D2),

    PIN.protocol,

    "D3_D2_PARENT"
  );

  gitBytes(
    "merge-base",
    "--is-ancestor",
    D2,
    "HEAD"
  );

  assert.equal(
    sha256(
      blob(D2, ".github/workflows/p0-4a.yml")
    ),

    ORIGINAL_WORKFLOW_SHA256,

    "D3_D2_WORKFLOW_IDENTITY"
  );

  for (const [path, expected] of
    Object.entries(PUBLICATION)
  ) {
    assert.equal(
      sha256(blob(D2, path)),

      expected,

      "D3_PUBLISHED_SOURCE_DRIFT"
    );

    assert.equal(
      sha256(bytes(path)),

      expected,

      "D3_PUBLISHED_WORKTREE_DRIFT"
    );

    checkBlob("HEAD", path);
  }

  for (const path of RELEASE_FILES) {
    checkBlob(P1, path);
  }

  assert.equal(
    sha256(bytes("package.json")),

    "fbb9deb1263f22d4a3154c0c8631db809634e274377293226babcf385dcb9103",

    "D3_PACKAGE_DRIFT"
  );

  const manifest = verifyRepository();

  verifyReadme();

  const e = loadPublication();

  validateAcceptance(
    e,

    text("docs/p0-4a-amend/ACCEPTANCE.md")
  );

  return {
    releaseTag: manifest.tag,

    pinnedReleaseFiles: RELEASE_FILES.length,

    publishedFrozenFiles:
      Object.keys(PUBLICATION).length,

    readmeSha256: sha256(bytes("README.md")),

    evidenceSha256: PIN.evidence,

    finalJournalHead: e.amendment.finalJournalHead,

    historical3C: manifest.evidence.historical3C,

    originalQuotaSatisfied:
      manifest.evidence.originalQuotaSatisfied,

    hardwareRelease:
      manifest.evidence.hardwareRelease,
  };
}

function validateSourceFiles(): void {
  const dir = join(
    ROOT,
    "scripts/p0-4a-report"
  );

  const items = readdirSync(dir, {
    withFileTypes: true,
  });

  for (const item of items) {
    assert(
      item.isFile() &&
        !item.isSymbolicLink(),

      "D3_SOURCE_ENTRY"
    );
  }

  for (const file of ADDED) {
    const source = text(file);

    assert(source.endsWith("\n"));

    const drivePath = new RegExp(
      "(?<![a-zA-Z])[a-zA-Z]:" +
      String.raw`[\\/]` +
      String.raw`[a-zA-Z0-9_.-]+` +
      String.raw`[\\/]`
    );

    assert(
      !drivePath.test(source),

      "D3_SOURCE_LOCAL_PATH"
    );

    assert(
      !/(?:#|%23)boot(?:=|%3d)[a-zA-Z0-9_-]{8,}/i
        .test(source),

      "D3_SOURCE_BOOT_LITERAL"
    );
  }

  for (const file of MODIFIED) {
    text(file);
  }
}

function exactSourceScope(): void {
  const dir = join(
    ROOT,
    "scripts/p0-4a-report"
  );

  assert.deepEqual(
    readdirSync(dir).sort(),

    ADDED.map(path =>
      path.slice(path.lastIndexOf("/") + 1)
    ).sort(),

    "D3_SOURCE_SCOPE"
  );

  const expected = renderD3Readme(
    d2Readme()
  );

  assert.equal(
    text("README.md"),

    expected,

    "D3_EXACT_README_DRIFT"
  );

  for (const path of [
    "docs/p2/README.md",
    "docs/p2/ACCEPTANCE.md",
  ]) {
    checkBlob(P2, path);
  }

  const p2 = text("scripts/p2/run.ts");

  for (const token of [
    'from "../p0-4a-report/readme.ts"',
    "verifyRepository()",
    "verifyReadme()",
    "readmeDisclosureVerified: true",
    "readmeSha256",
    "P2_P1_ASSET_DRIFT",
    "P2_HISTORICAL_BOUNDARY_DRIFT",
    "P2_RELEASE_BOUNDARY_DRIFT",
  ]) {
    assert(
      p2.includes(token),

      "D3_P2_DISCLOSURE_GATE"
    );
  }

  const historicalStart = p2.indexOf(
    "function historicalRelease()"
  );

  const privacyStart = p2.indexOf(
    "function privacy()"
  );

  assert(
    historicalStart >= 0 &&
      privacyStart > historicalStart
  );

  const old = blob(
    D2,
    "scripts/p2/run.ts"
  ).toString("utf8");

  const oldPrivacyStart = old.indexOf(
    "function privacy()"
  );

  assert(oldPrivacyStart > 0);

  assert.equal(
    p2.slice(privacyStart),

    old.slice(oldPrivacyStart),

    "D3_P2_UNRELATED_CODE_DRIFT"
  );

  const oldPrefix = old.slice(
    0,
    old.indexOf("function historicalRelease()")
  );

  const newPrefix = p2.slice(0, historicalStart);

  const addedImport = [
    "import {",
    "  verifyReadme,",
    '} from "../p0-4a-report/readme.ts";',
  ].join("\n");

  const releaseImport = [
    "import {",
    "  verifyRepository,",
    '} from "../p1/release.ts";',
  ].join("\n");

  assert.equal(
    oldPrefix.split(releaseImport).length,

    2,

    "D3_P2_RELEASE_IMPORT"
  );

  const expectedPrefix = oldPrefix.replace(
    releaseImport,

    releaseImport + "\n\n" + addedImport
  );

  assert.equal(
    newPrefix,

    expectedPrefix,

    "D3_P2_IMPORT_DRIFT"
  );

  const workflow = text(
    ".github/workflows/p0-4a.yml"
  );

  for (const token of [
    "ubuntu-latest",
    "windows-latest",
    "fetch-depth: 0",
    "persist-credentials: false",
    'node-version: "24"',
    "package-manager-cache: false",
    "contents: read",
    "node scripts/p0-4a-publish/run.ts verify",
    "scripts/p0-4a-publish/offline.test.ts",
    "scripts/p0-4a-report/offline.test.ts",
    "node scripts/p0-4a-report/run.ts verify",
    "node scripts/p2/run.ts offline",
    "node scripts/p2/run.ts privacy",
    "node scripts/p1/run.ts release",
    "git diff --cached --exit-code",
    PIN.protocol,
    PIN.registration,
    PIN.evidence,
    "75e8dc2ee49f7e59df6c886ceb6101460633520a",
    "152127bb993111dde3fe98ab18cf35b2b2015fdbf158f9a930d20d25d484bcaa",
    "23a63982666291020c8fdef5064373b2a4b44ff6",
    "63516b9ada0d700fc6d6c8f6fd8759144e87e4b7a85ac060b5d2d7ca1632f488",
    "7d7a02dfe80655f634bbaac0c5e358c7e4635bc5cf772fdb772f0f184bdb949a",
  ]) {
    assert(
      workflow.includes(token),

      "D3_WORKFLOW_DRIFT"
    );
  }
}

function stagedBoundary(): void {
  assert.equal(
    git("rev-parse", "HEAD"),

    D2,

    "D3_PARENT"
  );

  for (const [filter, expected] of [
    ["", SCOPE],
    ["A", ADDED],
    ["M", MODIFIED],
  ] as const) {
    const args = [
      "diff",
      "--cached",
      "--no-renames",
      "--name-only",
      "-z",
    ];

    if (filter !== "") {
      args.push("--diff-filter=" + filter);
    }

    args.push("--");

    assert.deepEqual(
      paths(...args),

      expected,

      "D3_STAGED_SCOPE"
    );
  }

  assert.deepEqual(
    paths(
      "diff",
      "--name-only",
      "-z",
      "--"
    ),

    [],

    "D3_UNSTAGED"
  );

  assert.deepEqual(
    paths(
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--"
    ),

    [],

    "D3_UNTRACKED"
  );

  gitBytes(
    "diff",
    "--cached",
    "--check",
    "--"
  );

  for (const file of SCOPE) {
    checkBlob("", file);
  }

  exactSourceScope();
}

function committedBoundary(): string {
  const head = git("rev-parse", "HEAD");

  assert.equal(
    git("show", "-s", "--format=%P", head),

    D2,

    "D3_COMMITTED_PARENT"
  );

  for (const [filter, expected] of [
    ["", SCOPE],
    ["A", ADDED],
    ["M", MODIFIED],
  ] as const) {
    const args = [
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
    ];

    if (filter !== "") {
      args.push("--diff-filter=" + filter);
    }

    args.push(D2, head, "--");

    assert.deepEqual(
      paths(...args),

      expected,

      "D3_COMMITTED_SCOPE"
    );
  }

  for (const file of SCOPE) {
    checkBlob(head, file);

    checkBlob("", file);
  }

  assert.deepEqual(
    paths(
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all"
    ),

    [],

    "D3_DIRTY_COMMIT"
  );

  exactSourceScope();

  return head;
}

function verifyArtifacts(
  requested: string,

  suite: string | undefined,

  noSuite = false
) {
  const directory = outputPath(requested);

  const info = lstatSync(directory);

  assert(
    info.isDirectory() &&
      !info.isSymbolicLink(),

    "D3_ARTIFACT_DIRECTORY"
  );

  assert.deepEqual(
    readdirSync(directory).sort(),

    [...OUTPUT_NAMES].sort(),

    "D3_ARTIFACT_SET"
  );

  const classic = noSuite
    ? null
    : readClassic(suite);

  const model = compose(classic);

  const expected = renderArtifacts(model);

  const manifest = Object.fromEntries(
    OUTPUT_NAMES.map(name => {
      const path = join(directory, name);

      const file = lstatSync(path);

      assert(
        file.isFile() &&
          !file.isSymbolicLink() &&
          file.nlink === 1,

        "D3_ARTIFACT_FILE"
      );

      const actual = readFileSync(path);

      assert(
        actual.equals(Buffer.from(expected[name])),

        "D3_ARTIFACT_BYTE_DRIFT"
      );

      return [
        name,

        {
          bytes: actual.length,

          sha256: sha256(actual),
        },
      ];
    })
  );

  return {
    verified: true,

    classicSnapshotProvided: classic !== null,

    classicProjectionSha256:
      model.classicProjectionSha256,

    files: manifest,
  };
}

function main(args: string[]) {
  assert.equal(
    Number(process.versions.node.split(".")[0]),

    24,

    "D3_NODE_VERSION"
  );

  assert.equal(
    resolve(process.cwd()),

    ROOT,

    "D3_WORKING_DIRECTORY"
  );

  const action = args.shift();

  assert(
    action === "verify" ||
      action === "precommit" ||
      action === "committed" ||
      action === "artifacts",

    "D3_UNKNOWN_ACTION"
  );

  const before = historicalBoundary();

  validateSourceFiles();

  verifyFrozen();

  let commit: string | null = null;

  let artifacts:
    ReturnType<typeof verifyArtifacts> | null =
      null;

  if (action === "artifacts") {
    const options = parseArgs(args);

    artifacts = verifyArtifacts(
      options.out,

      options.suite,

      options.noSuite
    );
  } else {
    assert.equal(args.length, 0);
  }

  if (action === "precommit") {
    stagedBoundary();
  }

  if (action === "committed") {
    commit = committedBoundary();
  }

  assert.deepEqual(
    historicalBoundary(),

    before,

    "D3_HISTORICAL_BOUNDARY_DRIFT"
  );

  const manifest = Object.fromEntries(
    SCOPE.map(path => [
      path,
      sha256(bytes(path)),
    ])
  );

  return {
    verified: true,

    action,

    commit,

    publicationCommit: D2,

    modifiedFiles: MODIFIED.length,

    addedFiles: ADDED.length,

    historical: before,

    artifacts,

    manifest,

    externalModelCalls: 0,

    realEdaExecuted: false,

    hardwareRelease: "HOLD",
  };
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(
      main(process.argv.slice(2)),
      null,
      2
    ));
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : "";

    const code =
      /^(D3_[A-Z0-9_]+)(?=[:\r\n]|$)/
        .exec(message)?.[1] ??
      "D3_VALIDATION_FAILED";

    console.error(JSON.stringify({
      verified: false,
      code,
    }));

    if (
      process.env.VB_D3_LOCAL_DIAGNOSTICS === "1" &&
      process.env.CI !== "true"
    ) {
      console.error(error);
    }

    process.exitCode = 1;
  }
}

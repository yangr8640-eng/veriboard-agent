import assert from "node:assert/strict";
import test from "node:test";

import {
  sha256,

  type TreeManifest,
} from "../../apps/project-workspace/src/tree.ts";

import {
  gitObjectId,
  loadRegistration,
  rebuildGitTree,
  safeRelative,
  verifyTree,
} from "./registry.ts";

import {
  githubUrl,
  parseGitFiles,

  readPinnedBlob,
  readPinnedNotice,

  type GitRead,
} from "./upstream.ts";

import {
  selectCases,
} from "./fetch.ts";

const registry = loadRegistration().registry;

const hello = Buffer.from("hello\n");

const helloOid =
  "ce013625030ba8dba906f756967f9e9ca394464a";

function fixture(): TreeManifest {
  const entries: TreeManifest["entries"] = [
    {
      path: "hello.txt",
      kind: "file",

      bytes: hello.length,

      sha256: sha256(hello),
    },
  ];

  return {
    schema: "veriboard-tree-v1",

    treeSha256: sha256(
      JSON.stringify([
        "veriboard-tree-v1",
        entries,
      ])
    ),

    fileCount: 1,
    directoryCount: 0,

    totalBytes: hello.length,

    entries,
  };
}

test("P04B-F01 default excludes unresolved auxiliary", () => {
  const selected = selectCases(
    registry,
    []
  );

  assert.equal(selected.length, 14);

  assert(
    !selected.some((r) => r.id === "N03")
  );
});

test("P04B-F02 explicit auxiliary allowed separately", () => {
  const selected = selectCases(
    registry,
    ["N03"]
  );

  assert.equal(selected.length, 1);

  assert.equal(
    selected[0]!.role,
    "AUXILIARY_DIAGNOSTIC"
  );
});

test("P04B-F03 unknown and duplicate IDs rejected", () => {
  assert.throws(
    () => selectCases(
      registry,
      ["E01", "E01"]
    ),

    /DUPLICATE_FETCH_ID/
  );

  assert.throws(
    () => selectCases(
      registry,
      ["E04"]
    ),

    /UNKNOWN_FETCH_ID/
  );
});

test("P04B-F04 explicit selection retains cohort order", () => {
  assert.deepEqual(
    selectCases(
      registry,
      ["N05", "E01"]
    ).map((r) => r.id),

    ["E01", "N05"]
  );
});

test("P04B-F05 HTTPS GitHub repository URL", () => {
  assert.equal(
    githubUrl("easyeda/easyeda-viewer"),

    "https://github.com/easyeda/easyeda-viewer.git"
  );

  for (const source of [
    "../project",
    "file:///local",
    "user@host/name",
    "group/project/extra",
    "group/project?query",
    "group/..",
  ]) {
    assert.throws(
      () => githubUrl(source)
    );
  }
});

test("P04B-F06 unsafe paths rejected", () => {
  for (const path of [
    "../escape",
    "a/../escape",
    "a//b",
    ".git/config",
    "A/.GIT/config",
    "C:/external",
    "a\\b",
    "CON.txt",
    "name. ",
  ]) {
    assert.throws(
      () => safeRelative(path)
    );
  }

  assert.equal(
    safeRelative("sch/原理图/Power 1.esch2"),

    "sch/原理图/Power 1.esch2"
  );
});

test("P04B-F07 known Git object encodings", () => {
  assert.equal(
    gitObjectId("blob", hello),

    helloOid
  );

  assert.equal(
    gitObjectId(
      "tree",
      Buffer.alloc(0)
    ),

    "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
  );
});

test("P04B-F08 reconstruct Git tree with file mode", () => {
  const tree = fixture();

  const listing = Buffer.from(
    `100644 blob ${helloOid}\thello.txt\0`
  );

  const files = parseGitFiles(
    tree,
    listing
  );

  assert.deepEqual(
    files,

    [{
      path: "hello.txt",
      mode: "100644",
      gitBlobOid: helloOid,
    }]
  );

  const expected = gitObjectId(
    "tree",

    Buffer.concat([
      Buffer.from("100644 hello.txt\0"),

      Buffer.from(helloOid, "hex"),
    ])
  );

  assert.equal(
    rebuildGitTree(
      tree,
      files
    ),

    expected
  );
});

test("P04B-F09 Git link and submodule rejected", () => {
  for (const mode of [
    "120000 blob",
    "160000 commit",
  ]) {
    assert.throws(
      () => parseGitFiles(
        fixture(),

        Buffer.from(
          `${mode} ${helloOid}\thello.txt\0`
        )
      ),

      /GIT_SPECIAL_ENTRY/
    );
  }
});

test("P04B-F10 valid binary blob exact bytes", () => {
  const bytes = Buffer.from([
    0,
    255,
    128,
    13,
    10,
    42,
  ]);

  const git: GitRead = () => bytes;

  assert.deepEqual(
    readPinnedBlob(
      git,

      gitObjectId("blob", bytes),

      bytes.length,

      sha256(bytes)
    ),

    bytes
  );
});

test("P04B-F11 Blob size and SHA disagreement", () => {
  const git: GitRead = () => hello;

  assert.throws(
    () => readPinnedBlob(
      git,
      helloOid,
      hello.length + 1,
      sha256(hello)
    ),

    /SIZE_MISMATCH/
  );

  assert.throws(
    () => readPinnedBlob(
      git,
      helloOid,
      hello.length,
      "a".repeat(64)
    ),

    /SHA256_MISMATCH/
  );
});

test("P04B-F12 license identity and content", () => {
  const git: GitRead = (...args) => {
    if (args[0] === "ls-tree") {
      return Buffer.from(
        `100644 blob ${helloOid}\tLICENSE\0`
      );
    }

    assert.deepEqual(
      args,

      ["cat-file", "blob", helloOid]
    );

    return hello;
  };

  assert.deepEqual(
    readPinnedNotice(
      git,

      "a".repeat(40),

      "LICENSE",

      sha256(hello)
    ),

    hello
  );

  assert.throws(
    () => readPinnedNotice(
      git,

      "a".repeat(40),

      "LICENSE",

      "0".repeat(64)
    ),

    /LICENSE_BYTES_CHANGED/
  );
});

test("P04B-F13 Unicode filename collision rejected", () => {
  const tree = fixture();

  const first = tree.entries[0]!;

  assert(first.kind === "file");

  tree.entries = [
    {
      ...first,
      path: "A.txt",
    },

    {
      ...first,
      path: "a.txt",
    },
  ];

  assert.throws(
    () => verifyTree(
      tree,

      tree.treeSha256
    ),

    /TREE_PATH_COLLISION/
  );
});

test("P04B-F14 N04 root excludes Git metadata", () => {
  const row = registry.cases.find(
    (r) => r.id === "N04"
  )!;

  assert.equal(
    row.screen.source.projectDir,
    "."
  );

  assert.equal(
    row.screen.tree.fileCount,
    14
  );

  assert(
    row.gitFiles.some(
      (f) => f.path === ".gitignore"
    )
  );

  assert(
    !row.gitFiles.some(
      (f) => f.path.split("/").includes(".git")
    )
  );
});

test("P04B-F15 replacement E01 materialization identity", () => {
  const cases = selectCases(
    registry,

    ["E01"]
  );

  assert.equal(cases.length, 1);

  const row = cases[0]!;

  assert.equal(
    githubUrl(
      row.screen.source.repository
    ),

    "https://github.com/" +
      "FlipFlopszzz/esp32-weather-station.git"
  );

  assert.equal(
    row.screen.source.commit,

    "8b122f9518d173171b0f599e234f325c8a0abcff"
  );

  assert.equal(
    row.screen.tree.fileCount,

    6
  );

  assert.equal(
    row.screen.tree.totalBytes,

    2221199
  );

  assert.equal(
    row.gitFiles.length,

    6
  );

  assert.deepEqual(
    row.gitFiles.map((f) => f.path),

    [
      "eprj3-intro.md",

      "esp32-weather-station.eprj3",

      "panel/Panel1.epan2",

      "pcb/PCB1.epcb2",

      "sch/Schematic1/P1.esch2",

      "sch/Schematic1/Schematic1.ecfg",
    ]
  );

  assert.equal(
    rebuildGitTree(
      row.screen.tree,

      row.gitFiles
    ),

    "fbca9058f4b1495844741049da8ce2616258a5ce"
  );
});

test("P04B-F16 exact post-replacement populations", () => {
  const ordinary = selectCases(
    registry,

    []
  );

  const auxiliary = selectCases(
    registry,

    ["N03"]
  );

  const populations = [
    ...ordinary,

    ...auxiliary,
  ];

  assert.equal(ordinary.length, 14);
  assert.equal(auxiliary.length, 1);

  assert.equal(
    new Set(
      populations.map((r) => r.id)
    ).size,

    15
  );

  assert.equal(
    new Set(
      populations.map(
        (r) => r.screen.source.repository
      )
    ).size,

    13
  );

  assert.equal(
    ordinary.reduce(
      (sum, r) =>
        sum + r.screen.tree.fileCount,

      0
    ),

    182
  );

  assert.equal(
    ordinary.reduce(
      (sum, r) =>
        sum + r.screen.tree.totalBytes,

      0
    ),

    288089196
  );

  assert.equal(
    auxiliary[0]!.screen.tree.fileCount,

    4
  );

  assert.equal(
    auxiliary[0]!.screen.tree.totalBytes,

    1339960
  );

  assert.equal(
    populations.reduce(
      (sum, r) =>
        sum + r.screen.tree.totalBytes,

      0
    ),

    289429156
  );
});

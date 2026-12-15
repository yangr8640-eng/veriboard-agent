import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";

import {
  CANDIDATES,
  profileSketch,
  verifyGitBlob,
  verifyGitIndex,
} from "./screen.ts";

import {
  sha256,
  type TreeEntry,
} from "../../apps/project-workspace/src/tree.ts";

function blobOid(bytes: Buffer): string {
  return createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

const oid = "a".repeat(40);

const entries: TreeEntry[] = [
  {
    kind: "directory",
    path: "sch",
  },
  {
    kind: "file",
    path: "sch/中文 Page 1.esch2",
    bytes: 6,
    sha256: sha256("hello\n"),
  },
];

const listing = Buffer.from(
  `040000 tree ${oid}\tsch\0` +
  `100644 blob ${oid}\tsch/中文 Page 1.esch2\0`
);

test("P04B-S01 candidate identity", () => {
  assert.equal(CANDIDATES.length, 15);

  assert.equal(
    new Set(CANDIDATES.map((r) => r[0])).size,
    15
  );

  assert.equal(
    new Set(CANDIDATES.map((r) => r[1])).size,
    13
  );

  assert.equal(
    CANDIDATES.filter(
      (r) => r[0] !== "D01"
    ).length,
    14
  );

  const excluded = new Set([
    "E04", "E06", "E07",
    "D02", "D03", "D04",
  ]);

  for (const [id, repo, commit, license, path] of CANDIDATES) {
    assert(!excluded.has(id));

    assert.match(repo, /^[\w.-]+\/[\w.-]+$/);
    assert.match(commit, /^[a-f0-9]{40}$/);

    assert.match(path, /\.eprj3$/);
    assert(!path.split("/").includes(".."));

    assert([
      "MIT",
      "Apache-2.0",
      "CERN-OHL-S-2.0",
      "CERN-OHL-P-2.0",
      "GPL-3.0",
      "GPL-3.0-only",
    ].includes(license));
  }

  assert.equal(
    CANDIDATES.find((r) => r[0] === "E02")?.[3],
    "CERN-OHL-S-2.0"
  );

  assert.equal(
    CANDIDATES.find((r) => r[0] === "E05")?.[3],
    "CERN-OHL-S-2.0"
  );

  assert.equal(
    CANDIDATES.find((r) => r[0] === "N04")?.[4],
    "EthBridge.eprj3"
  );

  assert.equal(
    CANDIDATES.find((r) => r[0] === "N02")?.[3],
    "CERN-OHL-P-2.0"
  );

  for (const id of ["N04", "N05"]) {
    assert.equal(
      CANDIDATES.find((r) => r[0] === id)?.[3],
      "GPL-3.0-only"
    );
  }
});

test("P04B-S02 exact Git blob", () => {
  const bytes = Buffer.from("hello\n");

  verifyGitBlob(
    bytes,
    "ce013625030ba8dba906f756967f9e9ca394464a"
  );
});

test("P04B-S03 CRLF conversion rejected", () => {
  assert.throws(
    () => verifyGitBlob(
      Buffer.from("hello\r\n"),
      blobOid(Buffer.from("hello\n"))
    ),
    /GIT_BLOB_BYTE_MISMATCH/
  );
});

test("P04B-S04 unresolved LFS rejected", () => {
  const bytes = Buffer.from(
    "version https://git-lfs.github.com/spec/v1\n" +
    "oid sha256:" + "1".repeat(64) + "\n" +
    "size 100\n"
  );

  assert.throws(
    () => verifyGitBlob(bytes, blobOid(bytes)),
    /GIT_LFS_POINTER_UNRESOLVED/
  );
});

test("P04B-S05 exact directory inventory", () => {
  const result = verifyGitIndex(
    entries,
    listing
  );

  assert.equal(result.size, 1);
  assert.equal(
    result.get("sch/中文 Page 1.esch2"),
    oid
  );
});

test("P04B-S06 untracked file rejected", () => {
  assert.throws(
    () => verifyGitIndex(
      [
        ...entries,
        {
          kind: "file",
          path: "extra.md",
          bytes: 0,
          sha256: sha256(""),
        },
      ],
      listing
    ),
    /UNTRACKED_OR_EXTRA_PROJECT_ENTRIES/
  );
});

test("P04B-S07 missing tracked file rejected", () => {
  assert.throws(
    () => verifyGitIndex(
      entries.slice(0, 1),
      listing
    ),
    /GIT_ENTRY_MISSING_OR_DUPLICATE/
  );
});

test("P04B-S08 Git symlink rejected", () => {
  assert.throws(
    () => verifyGitIndex(
      entries,
      Buffer.from(`120000 blob ${oid}\tsch\0`)
    ),
    /GIT_SPECIAL_ENTRY_REJECTED/
  );
});

test("P04B-S09 Git submodule rejected", () => {
  assert.throws(
    () => verifyGitIndex(
      entries,
      Buffer.from(`160000 commit ${oid}\tsch\0`)
    ),
    /GIT_SPECIAL_ENTRY_REJECTED/
  );
});

test("P04B-S10 display metadata preserved", () => {
  const bytes = Buffer.from(JSON.stringify({
    format: "folder",
    owner_uuid: "",

    profile: {
      boards: {},
      schematics: {},

      sheets: {
        sheet1: {
          uuid: "sheet1",
          name: "5V/3.3V",
          title: "Power ",
        },
      },

      pcbs: {},
    },
  }));

  const result = profileSketch(bytes);

  assert.equal(result.ownerUuidState, "EMPTY");

  const sheet = result.tables.find(
    (t) => t.name === "sheets"
  );

  assert.equal(sheet?.count, 1);

  const labels =
    sheet?.entries?.[0]?.labels ?? [];

  assert.equal(labels.length, 2);

  assert(
    labels.every((l) => l.rejectedAsPath)
  );

  assert(labels.some((l) => l.containsSlash));
  assert(labels.some((l) => l.trailingSpace));
});

test("P04B-S11 missing table differs from empty", () => {
  const result = profileSketch(
    Buffer.from(JSON.stringify({
      format: "folder",
      profile: {
        boards: {},
        sheets: {},
        pcbs: {},
      },
    }))
  );

  assert.equal(
    result.tables.find(
      (t) => t.name === "schematics"
    )?.count,
    null
  );

  assert.equal(
    result.tables.find(
      (t) => t.name === "pcbs"
    )?.count,
    0
  );
});

test("P04B-S12 invalid UTF-8 rejected", () => {
  assert.throws(
    () => profileSketch(
      Buffer.from([0xff, 0xfe, 0x00])
    )
  );
});

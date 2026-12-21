import assert from "node:assert/strict";
import {
  execFileSync,
} from "node:child_process";
import {
  existsSync,
  readFileSync,
  statSync,
} from "node:fs";
import {
  fileURLToPath,
} from "node:url";
import {
  dirname,
  join,
  resolve,
} from "node:path";
import {
  test,
} from "node:test";

import {
  B2_MAX_PUBLIC_BYTES,
  B2_MAX_PUBLIC_GIF_BYTES,
  B2_SCHEMA_VERSION,
  assertB2Receipt,
  assertPublic,
  readJsonFile,
  sha256,
  type B2Receipt,
} from "./protocol.ts";

import {
  readGifMetadata,
} from "./media.ts";

const ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../.."
);

const PUBLIC = join(ROOT, "docs", "b2");

const RECEIPT_FILE =
  join(PUBLIC, "workflow-v1.json");

const SHA_FILE =
  join(PUBLIC, "workflow-v1.sha256");

const GIF_FILE =
  join(PUBLIC, "workflow-v1.gif");

const CONTACT_FILE =
  join(PUBLIC, "workflow-v1-contact.jpg");

const MP4_FILE =
  join(
    ROOT,
    ".cache",
    "b2",
    "workflow-v1.mp4"
  );

function git(
  args: readonly string[]
): string {
  return execFileSync(
    "git",
    [...args],
    {
      cwd: ROOT,
      encoding: "utf8",
    }
  );
}

function protectedBoundaryPaths(): readonly string[] {
  return [
    "packages",
    "benchmarks",
    "fixtures",
    "package.json",
    "README.md",
    "docs/JUDGE-GUIDE.md",
    "docs/p2-gui",
    "docs/p1-host",
    "docs/a4",
    "docs/b1",
    "scripts/b1",
    "v0.3.1-evidence",
    "v0.4.0",
    "gh-pages",
  ];
}

function verifyWorkingTreeBoundary(): void {
  for (const path of protectedBoundaryPaths()) {
    const worktree =
      git([
        "diff",
        "--name-only",
        "HEAD",
        "--",
        path,
      ])
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

    const index =
      git([
        "diff",
        "--cached",
        "--name-only",
        "--",
        path,
      ])
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

    assert.deepEqual(
      worktree,
      [],
      `B2_WORKTREE_FROZEN_BOUNDARY_${path}`
    );

    assert.deepEqual(
      index,
      [],
      `B2_INDEX_FROZEN_BOUNDARY_${path}`
    );
  }
}

function verifyCommitScopeWhenEnabled(): void {
  const committedChanged =
    git([
      "diff",
      "--name-only",
      "HEAD^",
      "HEAD",
    ])
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

  const allowed = (path: string): boolean =>
    path.startsWith("scripts/b2/") ||
    path.startsWith("docs/b2/") ||
    path === ".github/workflows/b2.yml";

  const commitTouchesB2 =
    committedChanged.some(allowed);

  const explicitlyEnabled =
    process.env.VB_B2_CHECK_COMMIT_SCOPE === "1";

  if (!commitTouchesB2 && !explicitlyEnabled) {
    return;
  }

  for (const path of committedChanged) {
    assert.equal(
      allowed(path),
      true,
      `B2_COMMIT_SCOPE_CHANGED_${path}`
    );
  }
}

test("B2 receipt exists and matches sidecar", () => {
  assert.equal(
    existsSync(RECEIPT_FILE),
    true,
    "B2_RECEIPT_MISSING"
  );

  assert.equal(
    existsSync(SHA_FILE),
    true,
    "B2_RECEIPT_SHA_MISSING"
  );

  const receiptBytes =
    readFileSync(RECEIPT_FILE);

  const receiptText =
    receiptBytes.toString("utf8");

  assertPublic(receiptText);

  const receipt =
    JSON.parse(receiptText) as B2Receipt;

  assertB2Receipt(receipt);

  assert.equal(
    receipt.schemaVersion,
    B2_SCHEMA_VERSION
  );

  const sidecar =
    readFileSync(SHA_FILE, "utf8")
      .trim()
      .split(/\s+/);

  assert.deepEqual(
    sidecar,
    [
      sha256(receiptBytes),
      "workflow-v1.json",
    ]
  );
});

test("B2 public GIF has valid magic, dimensions and frame count", () => {
  assert.equal(
    existsSync(GIF_FILE),
    true,
    "B2_GIF_MISSING"
  );

  const metadata =
    readGifMetadata(GIF_FILE);

  const receipt =
    readJsonFile<B2Receipt>(
      RECEIPT_FILE
    );

  assertB2Receipt(receipt);

  assert.equal(metadata.magic, "GIF89a");
  assert.equal(
    metadata.width,
    receipt.media.gif.width
  );
  assert.equal(
    metadata.height,
    receipt.media.gif.height
  );
  assert.equal(
    metadata.frames,
    receipt.media.gif.frames
  );

  assert(
    statSync(GIF_FILE).size <=
      B2_MAX_PUBLIC_GIF_BYTES
  );
});

test("B2 contact sheet stays within public budget", () => {
  assert.equal(
    existsSync(CONTACT_FILE),
    true,
    "B2_CONTACT_MISSING"
  );

  const bytes =
    readFileSync(CONTACT_FILE);

  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
  assert.equal(bytes[2], 0xff);

  const receipt =
    readJsonFile<B2Receipt>(
      RECEIPT_FILE
    );

  assertB2Receipt(receipt);

  assert.equal(
    statSync(CONTACT_FILE).size,
    receipt.media.contact.bytes
  );

  assert(
    receipt.media.publicBytes <=
      B2_MAX_PUBLIC_BYTES
  );
});

test("B2 MP4 metadata is verified", () => {
  const receipt =
    readJsonFile<B2Receipt>(
      RECEIPT_FILE
    );

  assertB2Receipt(receipt);

  assert.equal(
    receipt.media.mp4.cacheOnly,
    true
  );
  assert.equal(
    receipt.media.mp4.magic,
    "ftyp"
  );
  assert.equal(
    receipt.media.mp4.ffprobeVerified,
    true
  );

  if (existsSync(MP4_FILE)) {
    const bytes =
      readFileSync(MP4_FILE);

    assert.equal(
      bytes.subarray(4, 8).toString("ascii"),
      "ftyp"
    );

    assert.equal(
      bytes.length,
      receipt.media.mp4.bytes
    );

    assert.equal(
      sha256(bytes),
      receipt.media.mp4.sha256
    );
  }
});

test("B2 engineering and privacy invariants are exact", () => {
  const receipt =
    readJsonFile<B2Receipt>(
      RECEIPT_FILE
    );

  assertB2Receipt(receipt);

  assert.equal(
    receipt.realEdaExecutedByThisSuite,
    true
  );
  assert.equal(
    receipt.realBrowserCaptured,
    true
  );
  assert.equal(
    receipt.originalChangedBytes,
    0
  );
  assert.equal(
    receipt.sessions.openedHeadlessSessions,
    receipt.sessions.confirmedClosedSessions
  );
  assert.equal(
    receipt.userGuiSessionsPreserved,
    true
  );
  assert.equal(
    receipt.operationStatus,
    "PASS"
  );
  assert.equal(
    receipt.boardStatus,
    "BLOCKED"
  );
  assert.equal(
    receipt.externalModelCalls,
    0
  );
  assert.equal(
    receipt.hardwareRelease,
    "HOLD"
  );
  assert.equal(
    receipt.privacyHits,
    0
  );
  assert.equal(
    receipt.unexpectedPublications,
    0
  );
  assert.equal(
    receipt.isolatedResultPublishedInTempWorkspace,
    true
  );
  assert.deepEqual(
    receipt.selectedTargets,
    ["VBUS"]
  );
  assert.deepEqual(
    receipt.remainingTargets,
    ["3V3"]
  );
});

test("B2 boundary checks are deterministic", () => {
  verifyWorkingTreeBoundary();
  verifyCommitScopeWhenEnabled();
});

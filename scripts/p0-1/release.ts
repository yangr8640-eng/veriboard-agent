import assert from "node:assert/strict";

import { createHash } from "node:crypto";

import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
} from "node:fs";

import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

import {
  verifyEvidenceBundle,
} from "../3c/evidence-bundle.ts";

import {
  ANCHOR,
  DEMO_NAME,
  ZIP_NAME,
  RELEASE_DIR,
  ROOT,
  compareText,
  ensureDirectory,
  isEntry,
  readRegular,
  sha256,
  writeStable,
} from "./common.ts";

import {
  decodeZip,
  encodeZip,
  type ZipEntry,
} from "./zip.ts";

import {
  readSourceFiles,
  verifyDemoHtml,
} from "./demo.ts";

import {
  HOLDOUT_PIN,
  verifyPin,
  verifyPins,
} from "./verify-pins.ts";

type Manifest = ReturnType<typeof verifyEvidenceBundle>;

const MANIFEST_NAME = "bundle-manifest.json";

function assertPinnedManifest(m: Manifest): void {
  assert.equal(m.version, 1);

  assert.equal(
    m.fileCount,
    ANCHOR.fileCount,
    "PUBLIC_FILE_COUNT_DRIFT"
  );

  assert.equal(
    m.rootSha256,
    ANCHOR.rootSha256,
    "PUBLIC_ROOT_SHA256_DRIFT"
  );

  assert.equal(m.protocolSha, ANCHOR.protocolSha);
  assert.equal(m.devRunId, ANCHOR.devRunId);
  assert.equal(m.holdoutRunId, ANCHOR.holdoutRunId);
  assert.equal(m.holdoutKeyPin, ANCHOR.holdoutKeyPin);
  assert.equal(m.holdoutReceipt, ANCHOR.holdoutReceipt);
  assert.equal(m.cacheSeal, ANCHOR.cacheSeal);
}

export function verifyPinnedDirectory(
  directory: string
): Manifest {
  const stat = lstatSync(directory);

  assert(
    stat.isDirectory() && !stat.isSymbolicLink(),
    "PUBLIC_BUNDLE_DIRECTORY_INVALID"
  );

  const manifest = verifyEvidenceBundle(directory);

  assertPinnedManifest(manifest);

  verifyPin(HOLDOUT_PIN, directory);

  return manifest;
}

export function verifyPinnedEntries(
  entries: ZipEntry[]
): Manifest {
  assert.equal(
    entries.length,
    ANCHOR.fileCount + 1,
    "PUBLIC_ZIP_ENTRY_COUNT"
  );

  const map = new Map(
    entries.map((entry) => [entry.name, entry.bytes])
  );

  assert.equal(map.size, entries.length);

  const bytes = map.get(MANIFEST_NAME);

  assert(bytes, "PUBLIC_MANIFEST_MISSING");

  const m = JSON.parse(
    bytes.toString("utf8")
  ) as Manifest;

  assertPinnedManifest(m);

  assert(
    m.files !== null &&
      typeof m.files === "object" &&
      !Array.isArray(m.files),
    "PUBLIC_MANIFEST_FILES_INVALID"
  );

  const keys = Object.keys(m.files).sort(compareText);

  assert.equal(keys.length, ANCHOR.fileCount);

  const actual = [...map.keys()]
    .filter((name) => name !== MANIFEST_NAME)
    .sort(compareText);

  assert.deepEqual(
    actual,
    keys,
    "PUBLIC_ARCHIVE_FILE_SET_MISMATCH"
  );

  const root = createHash("sha256");

  for (const name of keys) {
    const file = map.get(name);

    assert(file, "PUBLIC_ARCHIVE_MISSING_FILE");

    const digest = sha256(file);

    assert.equal(
      digest,
      m.files[name],
      "PUBLIC_ARCHIVE_FILE_DIGEST_MISMATCH"
    );

    root.update(name + "\0" + digest + "\n", "utf8");
  }

  assert.equal(
    root.digest("hex"),
    ANCHOR.rootSha256,
    "PUBLIC_ARCHIVE_PINNED_ROOT_FAILED"
  );

  assert.equal(
    map.get("protocol-sha.txt")?.toString("utf8"),
    ANCHOR.protocolSha + "\n",
    "PUBLIC_PROTOCOL_CONTENT_DRIFT"
  );

  assert.equal(
    map.get(HOLDOUT_PIN.path + ".sha256")
      ?.toString("utf8"),
    ANCHOR.cacheSeal + "\n",
    "PUBLIC_HOLDOUT_LOCK_CONTENT_DRIFT"
  );

  return m;
}

function releaseEntries(
  directory: string,
  manifest: Manifest
): ZipEntry[] {
  const names = [
    ...Object.keys(manifest.files),
    MANIFEST_NAME,
  ].sort(compareText);

  return names.map((name) => ({
    name,
    bytes: readRegular(
      join(directory, ...name.split("/"))
    ),
  }));
}

function checksumLine(
  name: string,
  digest: string
): string {
  return digest + "  " + name + "\n";
}

export function packageRelease(
  directory: string
) {
  verifyPins();

  const manifest = verifyPinnedDirectory(directory);

  const entries = releaseEntries(directory, manifest);

  verifyPinnedEntries(entries);

  const demo = readRegular(
    join(RELEASE_DIR, DEMO_NAME)
  );

  verifyDemoHtml(
    demo.toString("utf8"),
    readSourceFiles()
  );

  const zip = encodeZip(entries);

  const zipHash = sha256(zip);

  const repeatedHash = sha256(encodeZip(entries));

  assert.equal(
    zipHash,
    repeatedHash,
    "ZIP_NONDETERMINISTIC"
  );

  verifyPinnedEntries(decodeZip(zip));

  writeStable(
    join(RELEASE_DIR, ZIP_NAME),
    zip
  );

  const demoHash = sha256(demo);

  const sums =
    checksumLine(DEMO_NAME, demoHash) +
    checksumLine(ZIP_NAME, zipHash);

  writeStable(
    join(RELEASE_DIR, "SHA256SUMS.txt"),
    sums
  );

  assert.equal(
    sha256(readRegular(join(RELEASE_DIR, ZIP_NAME))),
    zipHash,
    "RELEASE_ZIP_READBACK_DRIFT"
  );

  return {
    packed: true,
    deterministic: true,
    dataFiles: ANCHOR.fileCount,
    zipEntries: entries.length,
    rootSha256: manifest.rootSha256,
    protocolSha: manifest.protocolSha,
    zipBytes: zip.length,
    zipSha256: zipHash,
    demoBytes: demo.length,
    demoSha256: demoHash,
  };
}

function verifyTransport(
  zipPath: string,
  zip: Buffer
): void {
  assert.equal(
    basename(zipPath),
    ZIP_NAME,
    "PUBLIC_ZIP_NAME_MISMATCH"
  );

  const text = readRegular(
    join(dirname(zipPath), "SHA256SUMS.txt"),
    64 * 1024
  ).toString("utf8");

  const lines = text.split(/\r?\n/).filter(Boolean);

  const found = new Map<string, string>();

  for (const line of lines) {
    const match = /^([a-f0-9]{64})  ([A-Za-z0-9._-]+)$/.exec(
      line
    );

    assert(match, "RELEASE_SUMS_FORMAT");

    assert(
      !found.has(match[2]!),
      "RELEASE_SUMS_DUPLICATE"
    );

    found.set(match[2]!, match[1]!);
  }

  assert.equal(
    found.get(ZIP_NAME),
    sha256(zip),
    "RELEASE_TRANSPORT_HASH_MISMATCH"
  );

  const demoPath = join(dirname(zipPath), DEMO_NAME);

  if (existsSync(demoPath)) {
    const demo = readRegular(demoPath);

    assert.equal(
      found.get(DEMO_NAME),
      sha256(demo),
      "RELEASE_DEMO_TRANSPORT_HASH_MISMATCH"
    );

    verifyDemoHtml(demo.toString("utf8"));
  }
}

function outsideRepo(path: string): boolean {
  const p = relative(ROOT, path);

  return (
    p === ".." ||
    p.startsWith(".." + sep) ||
    isAbsolute(p)
  );
}

export function unpackRelease(
  zipPath: string,
  outputPath: string
) {
  const zip = readRegular(zipPath);

  verifyTransport(zipPath, zip);

  const entries = decodeZip(zip);

  verifyPinnedEntries(entries);

  const output = resolve(outputPath);

  assert(
    outsideRepo(output),
    "EXTRACT_OUTSIDE_REPOSITORY_REQUIRED"
  );

  assert(
    !existsSync(output),
    "EXTRACT_TARGET_ALREADY_EXISTS"
  );

  const parent = ensureDirectory(dirname(output));

  const target = join(parent, basename(output));

  assert(
    outsideRepo(target),
    "EXTRACT_REAL_PARENT_INSIDE_REPO"
  );

  assert(
    !existsSync(target),
    "EXTRACT_REAL_TARGET_EXISTS"
  );

  mkdirSync(target, {
    mode: 0o700,
  });

  const actual = realpathSync(target);

  assert(outsideRepo(actual));

  for (const entry of entries) {
    const path = join(actual, ...entry.name.split("/"));

    const rel = relative(actual, path);

    assert(
      rel &&
        !isAbsolute(rel) &&
        rel !== ".." &&
        !rel.startsWith(".." + sep),
      "EXTRACT_PATH_OUTSIDE_TARGET"
    );

    writeStable(path, entry.bytes);
  }

  const manifest = verifyPinnedDirectory(actual);

  return {
    verified: true,
    extracted: true,
    dataFiles: manifest.fileCount,
    zipEntries: entries.length,
    rootSha256: manifest.rootSha256,
    protocolSha: manifest.protocolSha,
    cacheSeal: manifest.cacheSeal,
    witnessRelativePath: "witness",
  };
}

if (isEntry(import.meta.url)) {
  const [command, arg1, arg2, ...extra] =
    process.argv.slice(2);

  assert.equal(extra.length, 0);

  if (command === "pack") {
    assert(arg1 && !arg2, "PACK_DIRECTORY_REQUIRED");

    console.log(JSON.stringify(
      packageRelease(resolve(arg1)),
      null,
      2
    ));
  } else if (command === "verify") {
    assert(arg1 && !arg2, "BUNDLE_DIRECTORY_REQUIRED");

    const result = verifyPinnedDirectory(resolve(arg1));

    console.log(JSON.stringify({
      verified: true,
      fileCount: result.fileCount,
      rootSha256: result.rootSha256,
      protocolSha: result.protocolSha,
      cacheSeal: result.cacheSeal,
    }, null, 2));
  } else if (command === "unpack") {
    assert(
      arg1 && arg2,
      "ZIP_AND_NEW_OUTPUT_DIRECTORY_REQUIRED"
    );

    console.log(JSON.stringify(
      unpackRelease(resolve(arg1), resolve(arg2)),
      null,
      2
    ));
  } else {
    throw new Error(
      "USAGE: release.ts pack|verify|unpack <input> [output]"
    );
  }
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  lstatSync,
} from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertSegment,
  checkedDirectory,
  checkedRegular,
  compareText,
  copyTree,
  samePath,
  scanTree,
  sha256,
  writePrivate,
  type TreeEntry,
} from "../../apps/project-workspace/src/tree.ts";

import {
  readProjectProfile,
} from "../../apps/project-workspace/src/format.ts";

import {
  parseEprj3Stream,
} from "../../packages/eprj3-codec/src/index.ts";

export const CANDIDATES = [
  [
    "E01",
    "FlipFlopszzz/esp32-weather-station",
    "8b122f9518d173171b0f599e234f325c8a0abcff",
    "MIT",
    "esp32-weather-station/esp32-weather-station.eprj3",
  ],
  [
    "E02",
    "Enter-tainer/gps_tracker",
    "7cf032a910f79c3cfc8fc3f21e4d7a1311ef643d",
    "CERN-OHL-S-2.0",
    "hardware/pcb/nrf52840 gps tracker/nrf52840 gps tracker.eprj3",
  ],
  [
    "E03",
    "miclle/cybertrack",
    "14d9c64030d17bf0f9ac444ff97b3eb5c7103e9f",
    "Apache-2.0",
    "hardware/pcb/CyberTrack-Mainboard/CyberTrack-Mainboard.eprj3",
  ],
  [
    "E05",
    "makoshan/OpenEMG",
    "ac3a4a088102b794021170175038ea88257a282c",
    "CERN-OHL-S-2.0",
    "hardware/main-v1.0b/OpenEMG-MAIN-V1.0B/OpenEMG-MAIN-V1.0B.eprj3",
  ],
  [
    "E08",
    "kevin03L/TSX-Link",
    "a75fc6daf8035dadfa7640f49d9aa622d96a0215",
    "MIT",
    "hardware/easyeda/TSX-Link/TSX-Link.eprj3",
  ],
  [
    "E09",
    "easyeda/easyeda-viewer",
    "6afb7258e8e46bd636240e8113a48a883f9488f8",
    "Apache-2.0",
    "samples/RA6E2-eprj3/RA6E2.eprj3",
  ],
  [
    "E10",
    "easyeda/easyeda-viewer",
    "6afb7258e8e46bd636240e8113a48a883f9488f8",
    "Apache-2.0",
    "samples/H610-eprj3/电脑主板-H610-PCB-完整版.eprj3",
  ],
  [
    "E11",
    "easyeda/easyeda-viewer",
    "6afb7258e8e46bd636240e8113a48a883f9488f8",
    "Apache-2.0",
    "samples/X86-PC-eprj3/X86-PC-eprj3.eprj3",
  ],
  [
    "E12",
    "SteelAndWater/temperature_survey",
    "ffa5983f6d113d6ccdd5f5cf0619c8bafb313985",
    "MIT",
    "hardware/EasyEDA/wiring.eprj3",
  ],
  [
    "N01",
    "flitfancy/Existime",
    "bf9f32f0f8235617d4ca270f778e2e49adbfe6b1",
    "CERN-OHL-S-2.0",
    "projects/Moonlight/01-完整工程/Moonlight/Moonlight.eprj3",
  ],
  [
    "N02",
    "WXFffff666/envmon",
    "ccb7ccaa8c1e30a428f1ec6712163128324ae328",
    "CERN-OHL-P-2.0",
    "eda/EnvMon-v3/EnvMon-v3.eprj3",
  ],
  [
    "N03",
    "zyf722/ti-link",
    "fcf133a206cedfd934aceab2d856acacb7e1d9a2",
    "GPL-3.0",
    "hardware/easyeda/TILink/TILink.eprj3",
  ],
  [
    "N04",
    "BaLuoBiYa/EthBridge_Hardware",
    "54383f70f798db5c9a063fa0b302e47e18b02ad7",
    "GPL-3.0-only",
    "EthBridge.eprj3",
  ],
  [
    "N05",
    "KongGeJian/yuj",
    "62a51e119dfede68a53ab445bff76331ef501019",
    "GPL-3.0-only",
    "hw/yuj-core/yuj-core.eprj3",
  ],
  [
    "D01",
    "wolfg1969/my-esphome",
    "e0ffd83e7a6a16eb7ca95b78be636de731467c0a",
    "MIT",
    "hardware/室内天气站/室内天气站.eprj3",
  ],
] as const;

export type Candidate =
  typeof CANDIDATES[number];

const UPSTREAM = fileURLToPath(
  new URL("../../.cache/p0-4b/upstream/", import.meta.url)
);

const MAX_FILE_BYTES = 160 * 1024 * 1024;
const MAX_TREE_BYTES = 256 * 1024 * 1024;

function utf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", {
    fatal: true,
  }).decode(bytes);
}

function diagnostic(error: unknown) {
  const message = error instanceof Error
    ? error.message
    : String(error);

  return {
    code:
      /^([A-Z][A-Z0-9_]{2,100})(?=[:\r\n]|$)/
        .exec(message)?.[1] ??
      (error instanceof SyntaxError
        ? "SYNTAX_ERROR"
        : "PROBE_EXCEPTION"),

    messageSha256: sha256(message),
  };
}

function observe<T>(read: () => T) {
  try {
    return {
      state: "OBSERVED" as const,
      value: read(),
    };
  } catch (error) {
    return {
      state: "FAILED" as const,
      error: diagnostic(error),
    };
  }
}

function gitReader(root: string) {
  const env = Object.fromEntries(
    Object.entries(process.env)
      .filter(([key]) => !/^GIT_/i.test(key))
  );

  return (...args: string[]): Buffer =>
    execFileSync(
      "git",
      [
        "--no-replace-objects",
        "-C",
        root,
        ...args,
      ],
      {
        shell: false,
        windowsHide: true,
        timeout: 60_000,
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],

        env: {
          ...env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_NO_LAZY_FETCH: "1",
          GIT_ALLOW_PROTOCOL: "none",
          GIT_OPTIONAL_LOCKS: "0",
        },
      }
    );
}

function nulRows(bytes: Uint8Array): string[] {
  const rows = utf8(bytes).split("\0");

  assert.equal(
    rows.pop(),
    "",
    "GIT_LIST_NOT_NUL_TERMINATED"
  );

  return rows;
}

export function verifyGitIndex(
  entries: readonly TreeEntry[],
  listing: Uint8Array
): Map<string, string> {
  const remaining = new Map(
    entries.map((e) => [e.path, e] as const)
  );

  assert.equal(
    remaining.size,
    entries.length,
    "DUPLICATE_TREE_ENTRY"
  );

  const blobs = new Map<string, string>();

  for (const row of nulRows(listing)) {
    const match =
      /^(040000 tree|100644 blob|100755 blob) ([0-9a-f]{40})\t([\s\S]+)$/
        .exec(row);

    assert(match, "GIT_SPECIAL_ENTRY_REJECTED");

    const mode = match[1]!;
    const oid = match[2]!;
    const path = match[3]!;

    for (const segment of path.split("/")) {
      assertSegment(segment);

      assert(
        segment.toLowerCase() !== ".git",
        "GIT_METADATA_IN_PROJECT"
      );
    }

    const entry = remaining.get(path);

    assert(
      entry,
      "GIT_ENTRY_MISSING_OR_DUPLICATE"
    );

    assert.equal(
      entry.kind === "directory",
      mode === "040000 tree",
      "GIT_ENTRY_KIND_MISMATCH"
    );

    remaining.delete(path);

    if (entry.kind === "file") {
      blobs.set(path, oid);
    }
  }

  assert.equal(
    remaining.size,
    0,
    "UNTRACKED_OR_EXTRA_PROJECT_ENTRIES"
  );

  return blobs;
}

export function verifyGitBlob(
  bytes: Buffer,
  expectedOid: string
): void {
  assert(
    /^[a-f0-9]{40}$/.test(expectedOid),
    "GIT_BLOB_OID_INVALID"
  );

  const actual = createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");

  assert.equal(
    actual,
    expectedOid,
    "GIT_BLOB_BYTE_MISMATCH"
  );

  assert(
    !bytes.subarray(0, 200)
      .toString("ascii")
      .startsWith(
        "version https://git-lfs.github.com/spec/v1"
      ),
    "GIT_LFS_POINTER_UNRESOLVED"
  );
}

function record(
  value: unknown
): Record<string, unknown> | null {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function profileSketch(bytes: Uint8Array) {
  const root = record(JSON.parse(utf8(bytes)));

  assert(root, "MANIFEST_ROOT_INVALID");

  const profile = record(root.profile);

  const tables = [
    "boards",
    "schematics",
    "sheets",
    "pcbs",
  ].map((name) => {
    const table = record(profile?.[name]);

    if (!table) {
      return {
        name,
        count: null,
        entries: null,
      };
    }

    const entries = Object.keys(table)
      .sort(compareText)
      .map((id) => {
        const item = record(table[id]);

        const labels = ["name", "title"]
          .flatMap((key) => {
            const value = item?.[key];

            if (typeof value !== "string") {
              return [];
            }

            const pathCheck = observe(() => {
              assertSegment(value);
              return true;
            });

            return [{
              key,
              length: value.length,
              containsSlash: /[\\/]/.test(value),
              trailingSpace: / $/.test(value),
              nonAscii: /[^\x00-\x7f]/.test(value),
              rejectedAsPath:
                pathCheck.state === "FAILED",
              valueSha256: sha256(value),
            }];
          });

        return {
          id,
          uuid:
            typeof item?.uuid === "string"
              ? item.uuid
              : null,

          board:
            typeof item?.board === "string"
              ? item.board
              : null,

          schematicUuid:
            typeof item?.schematic_uuid === "string"
              ? item.schematic_uuid
              : null,

          externalSource:
            item?.source !== undefined &&
            item.source !== null &&
            item.source !== "",

          labels,
        };
      });

    return {
      name,
      count: entries.length,
      entries,
    };
  });

  return {
    folderFormat: root.format === "folder",

    ownerUuidState:
      root.owner_uuid === undefined
        ? "ABSENT"
        : root.owner_uuid === ""
          ? "EMPTY"
          : root.owner_uuid === null
            ? "NULL"
            : "PRESENT",

    tables,
  };
}

function streamSketch(
  bytes: Uint8Array,
  isSch: boolean
) {
  const blocks = parseEprj3Stream(utf8(bytes));

  const target = isSch ? "SCH_PAGE" : "PCB";

  const headers = blocks.filter(
    (b) => b.header.docType === target
  );

  const ids = headers.map((b) => {
    const id = b.header.uuid;

    assert(
      typeof id === "string" &&
        /^[A-Za-z0-9_-]{1,128}$/.test(id),
      "STREAM_DOCUMENT_UUID_INVALID"
    );

    return id;
  });

  return {
    blockCount: blocks.length,
    target,
    matchingHeadCount: headers.length,

    documentUuids:
      [...new Set(ids)].sort(compareText),

    documentTypes:
      [...new Set(
        blocks.map(
          (b) => String(b.header.docType)
        )
      )].sort(compareText),
  };
}

function rootProjectNames(root: string): string[] {
  const aliases = new Set<string>();
  const names: string[] = [];

  for (const bytes of readdirSync(root, {
    encoding: "buffer",
  })) {
    const name = bytes.toString("utf8");

    assert(
      Buffer.from(name, "utf8").equals(bytes),
      "NON_UTF8_ROOT_FILENAME"
    );

    if (name === ".git") {
      checkedDirectory(join(root, name));
      continue;
    }

    assertSegment(name);

    const key = name.normalize("NFC").toLowerCase();

    assert(
      key !== ".git" && !aliases.has(key),
      "ROOT_FILENAME_COLLISION"
    );

    aliases.add(key);
    names.push(name);
  }

  return names.sort(compareText);
}

export function exportRepositoryRoot(
  root: string
): string {
  const source = checkedDirectory(root);

  const parent = checkedDirectory(
    fileURLToPath(
      new URL(
        "../../.cache/p0-4b/root-exports/",
        import.meta.url
      )
    ),
    true
  );

  const destination = checkedDirectory(
    mkdtempSync(join(parent, "root-"))
  );

  const names = rootProjectNames(source);

  for (const name of names) {
    const file = join(source, name);
    const target = join(destination, name);

    const stat = lstatSync(file, {
      bigint: true,
    });

    assert(
      !stat.isSymbolicLink(),
      "ROOT_PROJECT_LINK_REJECTED"
    );

    if (stat.isDirectory()) {
      copyTree(
        checkedDirectory(file),
        target
      );

      continue;
    }

    assert(
      stat.isFile() &&
        stat.nlink === 1n &&
        stat.size <= BigInt(MAX_FILE_BYTES),
      "UNSAFE_ROOT_PROJECT_FILE"
    );

    const bytes = readFileSync(
      checkedRegular(file)
    );

    const after = lstatSync(file, {
      bigint: true,
    });

    assert(
      stat.dev === after.dev &&
        stat.ino === after.ino &&
        stat.size === after.size &&
        stat.mtimeNs === after.mtimeNs &&
        stat.ctimeNs === after.ctimeNs &&
        after.nlink === 1n &&
        BigInt(bytes.length) === stat.size,

      "ROOT_PROJECT_CHANGED_DURING_EXPORT"
    );

    writePrivate(target, bytes);
  }

  assert.deepEqual(
    rootProjectNames(source),
    names,
    "ROOT_PROJECT_INVENTORY_CHANGED"
  );

  return destination;
}

export function screen(
  row: Candidate,
  onVerifiedDirectory?: (directory: string) => void
) {
  const [
    id,
    repository,
    expectedCommit,
    claimedSpdx,
    manifest,
  ] = row;

  const root = checkedDirectory(
    join(UPSTREAM, ...repository.split("/"))
  );

  const git = gitReader(root);

  const top = checkedDirectory(
    utf8(
      git("rev-parse", "--show-toplevel")
    ).trim()
  );

  assert(
    samePath(root, top),
    "GIT_REPOSITORY_ROOT_MISMATCH"
  );

  const origin = utf8(
    git(
      "config",
      "--local",
      "--get",
      "remote.origin.url"
    )
  ).trim();

  const repositoryUrl =
    `https://github.com/${repository}`;

  assert(
    origin === repositoryUrl ||
      origin === repositoryUrl + ".git",
    "UPSTREAM_ORIGIN_MISMATCH"
  );

  const commit = utf8(
    git("rev-parse", "--verify", "HEAD^{commit}")
  ).trim();

  assert(
    /^[a-f0-9]{40}$/.test(commit) &&
      commit === expectedCommit,
    "UPSTREAM_COMMIT_MISMATCH"
  );

  const projectDir = posix.dirname(manifest);
  const manifestName = posix.basename(manifest);

  const directory = projectDir === "."
    ? exportRepositoryRoot(root)
    : checkedDirectory(
        join(root, ...projectDir.split("/"))
      );

  const treeOid = utf8(
    git(
      "rev-parse",
      "--verify",

      projectDir === "."
        ? `${commit}^{tree}`
        : `${commit}:${projectDir}`
    )
  ).trim();

  assert(
    /^[a-f0-9]{40}$/.test(treeOid),
    "UPSTREAM_TREE_OID_INVALID"
  );

  const tree = scanTree(directory);

  assert(
    tree.totalBytes <= MAX_TREE_BYTES &&
      tree.entries.length <= 4096,
    "SCREENING_TREE_RESOURCE_LIMIT"
  );

  const blobs = verifyGitIndex(
    tree.entries,
    git(
      "ls-tree",
      "-r",
      "-t",
      "-z",
      treeOid
    )
  );

  const streams: Array<{
    path: string;
    bytes: number;
    sha256: string;
    inspection: ReturnType<
      typeof observe<ReturnType<typeof streamSketch>>
    >;
  }> = [];

  const auxiliary: string[] = [];

  let manifestEvidence: unknown = null;

  for (const entry of tree.entries) {
    if (entry.kind !== "file") continue;

    assert(
      entry.bytes <= MAX_FILE_BYTES,
      "SCREENING_FILE_RESOURCE_LIMIT"
    );

    const file = checkedRegular(
      join(directory, ...entry.path.split("/"))
    );

    const bytes = readFileSync(file);

    assert.equal(
      sha256(bytes),
      entry.sha256,
      "SCREENING_FILE_CHANGED"
    );

    verifyGitBlob(
      bytes,
      blobs.get(entry.path)!
    );

    if (entry.path === manifestName) {
      manifestEvidence = {
        sha256: entry.sha256,

        rawProfile:
          observe(() => profileSketch(bytes)),

        currentStrictProfile:
          observe(() => readProjectProfile(file)),
      };

      continue;
    }

    if (/\.(esch2|epcb2)$/i.test(entry.path)) {
      streams.push({
        path: entry.path,
        bytes: entry.bytes,
        sha256: entry.sha256,

        inspection: observe(() =>
          streamSketch(
            bytes,
            /\.esch2$/i.test(entry.path)
          )
        ),
      });

      continue;
    }

    auxiliary.push(entry.path);
  }

  assert(
    manifestEvidence !== null,
    "TARGET_MANIFEST_MISSING"
  );

  assert.equal(
    1 + streams.length + auxiliary.length,
    tree.fileCount,
    "FILE_PARTITION_INCOMPLETE"
  );

  const noticeCandidates = nulRows(
    git(
      "ls-tree",
      "-r",
      "-z",
      "--name-only",
      commit
    )
  ).filter((path) => {
    const parent = posix.dirname(path);

    const relevant =
      projectDir === "." ||
      parent === "." ||
      parent === projectDir ||
      projectDir.startsWith(parent + "/") ||
      path.startsWith(projectDir + "/");

    return relevant &&
      /^(license|licence|licensing|notice|hardware-notice|copying|copyright|readme)(?:[._-].*)?$/i
        .test(posix.basename(path));
  }).sort(compareText).map((path) => ({
    path,

    sha256: sha256(
      git(
        "cat-file",
        "blob",
        `${commit}:${path}`
      )
    ),
  }));

  assert.deepEqual(
    scanTree(directory),
    tree,
    "SCREENING_CHANGED_PROJECT"
  );

  assert.equal(
    utf8(
      git("rev-parse", "--verify", "HEAD^{commit}")
    ).trim(),
    commit,
    "UPSTREAM_COMMIT_CHANGED"
  );

  onVerifiedDirectory?.(directory);

  return {
    schema: "vb-p04b-screen-v2",
    id,

    source: {
      repository,
      repositoryUrl,
      commit,
      projectDir,
      manifest,
      treeOid,
    },

    license: {
      reportedHardwareLicense: claimedSpdx,

      claimedSpdx:
        claimedSpdx === "GPL-3.0"
          ? null
          : claimedSpdx,

      noticeCandidates,

      scopeReview:
        id === "N03"
          ? "GPL_VARIANT_AND_SCOPE_PENDING"
          : "COMMANDER_REVIEW_REPORTED",

      redistribution:
        "NO_UPSTREAM_DESIGN_FILES_IN_REPOSITORY",
    },

    tree,
    manifestEvidence,

    rootManifestCount: tree.entries.filter(
      (e) =>
        e.kind === "file" &&
        !e.path.includes("/") &&
        /\.eprj3$/i.test(e.path)
    ).length,

    streams,
    auxiliary,

    sourceIdenticalAfterScreening: true,

    nativeFormatValidation: "NOT_RUN",
    nativeReadback: "NOT_RUN",
    modelCalls: 0,
  };
}

if (import.meta.main) {
  const requested = process.argv.slice(2);

  assert.equal(
    new Set(requested).size,
    requested.length,
    "DUPLICATE_SCREENING_ID"
  );

  for (const id of requested) {
    assert(
      CANDIDATES.some((row) => row[0] === id),
      "UNKNOWN_SCREENING_ID"
    );
  }

  for (const row of CANDIDATES) {
    if (
      requested.length > 0 &&
      !requested.includes(row[0])
    ) continue;

    try {
      console.log(JSON.stringify(screen(row)));
    } catch (error) {
      process.exitCode = 1;

      console.log(JSON.stringify({
        schema: "vb-p04b-screen-v2",
        id: row[0],
        screeningFailed: true,
        error: diagnostic(error),
      }));
    }
  }
}

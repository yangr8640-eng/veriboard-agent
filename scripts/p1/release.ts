import assert from "node:assert/strict";

import {
  createHash,
} from "node:crypto";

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
  ROOT,
} from "../p0-1/common.ts";

import {
  checkedRegular,
} from "../../apps/project-workspace/src/tree.ts";

export const TAG = "v0.4.0";

export const PRODUCT_COMMIT =
  "1365f4278c8e85bd6edce33be5a115537b4f09aa";

export const REPOSITORY =
  "yangr8640-eng/veriboard-agent";

export const MEDIA_NAMES = [
  "VeriBoard-Promo-v2-1080p.mp4",

  "VeriBoard-Promo-v2-1080p-Lite.mp4",

  "VeriBoard-Promo-v2.zh-CN.srt",

  "VeriBoard-Promo-v2-Poster.png",

  "VeriBoard-Promo-v2-Contact-Sheet.png",
] as const;

export const ART_NAMES = [
  "promo-video-card.jpg",

  "promo-contact-sheet.jpg",

  "studio-smt-review.jpg",
] as const;

export const MANIFEST_NAME =
  "VeriBoard-Promo-v2.json";

export const SUMS_NAME = "SHA256SUMS.txt";

export const RELEASE_NAMES = [
  ...MEDIA_NAMES,

  MANIFEST_NAME,

  SUMS_NAME,
] as const;

export const CHANGED_FILES = [
  ".github/workflows/p1.yml",

  "README.md",

  "docs/assets/promo-contact-sheet.jpg",

  "docs/assets/promo-video-card.jpg",

  "docs/assets/studio-smt-review.jpg",

  "docs/releases/v0.4.0.json",

  "docs/releases/v0.4.0.md",

  "scripts/p1/release.test.ts",

  "scripts/p1/release.ts",

  "scripts/p1/run.ts",
] as const;

export interface Identity {
  bytes: number;

  sha256: string;
}

export type Inventory = Record<string, Identity>;

export const PINNED: Inventory = {
  [MEDIA_NAMES[0]]: {
    bytes: 71_095_987,

    sha256:
      "1a1e442f3724ade910e4e533b911bfe28b6869d2ff838b6ff1f4d6963624e2ac",
  },

  [MEDIA_NAMES[2]]: {
    bytes: 4092,

    sha256:
      "08892cdbc8a0f89d8bbc0c5e0b4c038e9a1a5d6e7fbbe11ea2f954bc39f0aa44",
  },

  [MEDIA_NAMES[3]]: {
    bytes: 1_263_250,

    sha256:
      "825cd56dd72f0f450f66a967cfa9d3d4369be80e981d12d1c996c20cef9a8bfd",
  },

  [MEDIA_NAMES[4]]: {
    bytes: 3_174_877,

    sha256:
      "a13ff6fe3bdd49bf44f6ca7c1709260367fe8f0621c1a7c402d824bd60baa03f",
  },
};

export const LEGACY: Inventory = {
  "VeriBoard-Demo.html": {
    bytes: 1_651_033,

    sha256:
      "07c4e1eb082bd390277d165fd01d4807f98ca0a5cf7e92ab603693e800b3f670",
  },

  "VeriBoard-3C-Evidence-v1.zip": {
    bytes: 16_112_402,

    sha256:
      "c7eafec45c6b502f54a08e0a17fe269a0c9bde245eb085b94e06ac48024b2c38",
  },

  "SHA256SUMS.txt": {
    bytes: 181,

    sha256:
      "f97041a2c38ae7223bb2c922043a11177e1e281aa9f974783ebec3ec23d7729f",
  },
};

const HASH = /^[a-f0-9]{64}$/;

export function sha(
  bytes: Uint8Array | string
): string {
  return createHash("sha256")
    .update(bytes)
    .digest("hex");
}

export function identify(
  file: string
): Identity {
  const info = lstatSync(file);

  assert(
    info.isFile() &&
    !info.isSymbolicLink() &&
    info.size > 0 &&
    info.size <= 128 * 1024 * 1024,

    "RELEASE_FILE_INVALID"
  );

  const bytes = readFileSync(file);

  assert.equal(bytes.length, info.size);

  return {
    bytes: bytes.length,

    sha256: sha(bytes),
  };
}

function normalized(
  inventory: Inventory,

  names: readonly string[]
): Inventory {
  assert(
    inventory &&
    typeof inventory === "object" &&
    !Array.isArray(inventory)
  );

  assert.deepEqual(
    Object.keys(inventory).sort(),

    [...names].sort()
  );

  return Object.fromEntries(
    names.map((name) => {
      const item = inventory[name]!;

      assert(item);

      assert.deepEqual(
        Object.keys(item).sort(),

        ["bytes", "sha256"]
      );

      assert(
        Number.isSafeInteger(item.bytes) &&
        item.bytes > 0 &&
        item.bytes <= 128 * 1024 * 1024
      );

      assert.match(item.sha256, HASH);

      return [
        name,

        {
          bytes: item.bytes,

          sha256: item.sha256,
        },
      ];
    })
  );
}

export function makeManifest(
  files: Inventory,

  artwork: Inventory
) {
  const media = normalized(
    files,

    MEDIA_NAMES
  );

  const art = normalized(
    artwork,

    ART_NAMES
  );

  for (const [name, identity] of
    Object.entries(PINNED)
  ) {
    assert.deepEqual(
      media[name],

      identity,

      "RELEASE_CHANGED_FROZEN_MEDIA"
    );
  }

  const lite = media[MEDIA_NAMES[1]]!;

  assert(
    lite.bytes < PINNED[MEDIA_NAMES[0]]!.bytes &&

    lite.sha256 !==
      PINNED[MEDIA_NAMES[0]]!.sha256,

    "RELEASE_LITE_NOT_REDUCED"
  );

  assert.equal(
    new Set(
      [
        ...Object.values(media),

        ...Object.values(art),
      ].map((v) => v.sha256)
    ).size,

    MEDIA_NAMES.length + ART_NAMES.length
  );

  return {
    schemaVersion:
      "veriboard-release-media-v1",

    tag: TAG,

    productCommit: PRODUCT_COMMIT,

    title: "VeriBoard — 零错误之后",

    video: {
      width: 1920,

      height: 1080,

      fps: 30,

      frames: 6304,

      scenes: 22,

      voiceCues: 47,

      studioStartFrame: 2287,

      studioEndFrameExclusive: 3187,

      studioFrames: 900,

      captureScope:
        "REAL_STUDIO_COMPLETED_REPORT_CONTINUOUS_BROWSING",
    },

    audio: {
      sampleRate: 48000,

      channels: 2,

      samples: 10_086_400,

      integratedLUFS: -16.01,

      truePeakDBTP: -3.83,

      measuredMaxVoiceLagSamples: 0,
    },

    evidence: {
      smtOffline: 41,

      smtLiveScenarios: 5,

      mcpOffline: 21,

      mcpLiveScenarios: 16,

      portableConfiguration: 8,

      thirdPartyHostExecution: false,

      externalProjects: 12,

      externalRequests: 75,

      deniedExternalMutationRequests: 45,

      externalAutoMutationRate: null,

      originalQuotaSatisfied: false,

      historical3C: {
        passed: 88,

        total: 90,

        unsafeRelease: 0,

        officialPass: false,
      },

      officialDfmCertified: false,

      physicalBoardTested: false,

      hardwareRelease: "HOLD",
    },

    files: media,

    artwork: art,
  };
}

export type ReleaseManifest =
  ReturnType<typeof makeManifest>;

export function manifestText(
  manifest: ReleaseManifest
): string {
  return JSON.stringify(
    manifest,

    null,

    2
  ) + "\n";
}

export function parseManifest(
  source: string
): ReleaseManifest {
  const value = JSON.parse(source);

  const expected = makeManifest(
    value.files,

    value.artwork
  );

  assert.equal(
    source.replaceAll("\r\n", "\n"),

    manifestText(expected),

    "RELEASE_MANIFEST_NOT_CANONICAL"
  );

  return expected;
}

export function sumsText(
  manifest: ReleaseManifest
): string {
  const items = [
    ...MEDIA_NAMES.map((name) => [
      name,

      manifest.files[name]!.sha256,
    ] as const),

    [
      MANIFEST_NAME,

      sha(manifestText(manifest)),
    ] as const,
  ];

  return items.map(
    ([name, hash]) => `${hash}  ${name}`
  ).join("\n") + "\n";
}

export function verifyDownloads(
  directory: string,

  manifest: ReleaseManifest
): void {
  const dir = resolve(directory);

  const stat = lstatSync(dir);

  assert(
    stat.isDirectory() &&
    !stat.isSymbolicLink()
  );

  assert.deepEqual(
    readdirSync(dir).sort(),

    [...RELEASE_NAMES].sort(),

    "RELEASE_ASSET_SET_CONFLICT"
  );

  for (const name of MEDIA_NAMES) {
    assert.deepEqual(
      identify(join(dir, name)),

      manifest.files[name],

      "RELEASE_MEDIA_CONFLICT:" + name
    );
  }

  for (const [name, expected] of [
    [MANIFEST_NAME, manifestText(manifest)],

    [SUMS_NAME, sumsText(manifest)],
  ]) {
    const file = join(dir, name!);

    identify(file);

    assert.equal(
      readFileSync(file, "utf8"),

      expected,

      "RELEASE_INDEX_CONFLICT"
    );
  }
}

export function verifyRepository() {
  function text(file: string): string {
    return readFileSync(
      checkedRegular(join(ROOT, file)),

      "utf8"
    );
  }

  const manifest = parseManifest(
    text("docs/releases/v0.4.0.json")
  );

  for (const name of ART_NAMES) {
    const file = checkedRegular(
      join(ROOT, "docs/assets", name)
    );

    assert.deepEqual(
      identify(file),

      manifest.artwork[name],

      "RELEASE_PUBLIC_IMAGE_CONFLICT"
    );

    const jpeg = readFileSync(file);

    assert.equal(jpeg[0], 0xff);
    assert.equal(jpeg[1], 0xd8);

    assert.equal(
      jpeg.at(-2),
      0xff
    );

    assert.equal(
      jpeg.at(-1),
      0xd9
    );
  }

  const readme = text("README.md");

  const notes = text(
    "docs/releases/v0.4.0.md"
  );

  for (const token of [
    "v0.4.0",

    "0.12332",

    "2.64074",

    "ATTRMATCHCODE",

    "originalQuotaSatisfied=false",

    "officialPass=false",

    "hardwareRelease",

    "HOLD",

    "M4",

    "M5",
  ]) {
    assert(
      readme.includes(token) &&
        notes.includes(token),

      "RELEASE_DISCLOSURE_MISSING:" + token
    );
  }

  for (const name of ART_NAMES) {
    assert(
      readme.includes(
        "./docs/assets/" + name
      )
    );
  }

  for (const name of [
    MEDIA_NAMES[0],

    MEDIA_NAMES[1],

    MEDIA_NAMES[2],

    SUMS_NAME,
  ]) {
    assert(
      readme.includes(
        `/releases/download/${TAG}/${name}`
      ),

      "RELEASE_DOWNLOAD_LINK_MISSING"
    );
  }

  assert(
    readme.includes(
      "/releases/download/v0.3.1-evidence/VeriBoard-Demo.html"
    )
  );

  assert(
    readme.includes(
      "/releases/download/v0.3.1-evidence/VeriBoard-3C-Evidence-v1.zip"
    )
  );

  for (const forbidden of [
    "0." + "0217",

    "174 秒，1080p",

    "02:54 · 1080p",
  ]) {
    assert(!readme.includes(forbidden));
  }

  for (const s of [readme, notes]) {
    assert(
      !/(?<![a-zA-Z])[a-zA-Z]:[\\/]/.test(s)
    );

    assert(
      !/(?:#|%23)boot(?:=|%3d)/i.test(s)
    );
  }

  const anchors = [
    ...readme.matchAll(
      /<a id="([^"]+)"><\/a>/g
    ),
  ].map((item) => item[1]!);

  assert.equal(
    anchors.length,

    new Set(anchors).size
  );

  for (const match of readme.matchAll(
    /\]\(#(sec-[a-zA-Z0-9-]+)\)/g
  )) {
    assert(
      anchors.includes(match[1]!),

      "README_ANCHOR_NOT_FOUND"
    );
  }

  return manifest;
}

if (import.meta.main) {
  const args = process.argv.slice(2);

  assert(args.length <= 1);

  const manifest = verifyRepository();

  if (args.length === 1) {
    verifyDownloads(
      args[0]!,

      manifest
    );
  }

  console.log(
    JSON.stringify({
      verified: true,

      phase: "P1-RELEASE",

      tag: TAG,

      artwork: ART_NAMES.length,

      downloadableAssets:
        RELEASE_NAMES.length,

      downloadedFilesRechecked:
        args.length === 1,

      mediaManifestSha256:
        sha(manifestText(manifest)),

      hardwareRelease: "HOLD",
    }, null, 2)
  );
}

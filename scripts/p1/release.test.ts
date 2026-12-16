import assert from "node:assert/strict";

import {
  test,
} from "node:test";

import {
  ART_NAMES,

  MEDIA_NAMES,

  PINNED,

  RELEASE_NAMES,

  makeManifest,

  manifestText,

  parseManifest,

  sha,

  sumsText,

  verifyRepository,

  type Inventory,
} from "./release.ts";

function fixture() {
  const files: Inventory = {
    ...structuredClone(PINNED),

    [MEDIA_NAMES[1]]: {
      bytes: 12_345_678,

      sha256: sha("release-test-lite"),
    },
  };

  const artwork = Object.fromEntries(
    ART_NAMES.map((name, i) => [
      name,

      {
        bytes: 100_000 + i,

        sha256: sha("release-test-" + name),
      },
    ])
  );

  return makeManifest(
    files,

    artwork
  );
}

test("R01 正式发行清单及证据边界", () => {
  const manifest = fixture();

  assert.equal(manifest.video.frames, 6304);

  assert.equal(
    manifest.video.studioEndFrameExclusive -
      manifest.video.studioStartFrame,

    900
  );

  assert.equal(
    manifest.audio.samples,

    manifest.video.frames * 1600
  );

  assert.equal(
    manifest.evidence.hardwareRelease,

    "HOLD"
  );

  assert.equal(
    manifest.evidence.historical3C.officialPass,

    false
  );

  assert.equal(
    manifest.evidence.externalAutoMutationRate,

    null
  );

  assert.deepEqual(
    parseManifest(
      manifestText(manifest)
    ),

    manifest
  );
});

test("R02 母片字幕及图片身份漂移拒绝", () => {
  for (const name of Object.keys(PINNED)) {
    const manifest = fixture();

    manifest.files[name]!.sha256 =
      sha("wrong-" + name);

    assert.throws(
      () => parseManifest(
        manifestText(manifest)
      )
    );
  }
});

test("R03 越权字段和伪造硬件放行拒绝", () => {
  const manifest = fixture();

  for (const change of [
    { published: true },

    {
      evidence: {
        ...manifest.evidence,

        hardwareRelease: "PASS",
      },
    },

    {
      evidence: {
        ...manifest.evidence,

        thirdPartyHostExecution: true,
      },
    },

    {
      evidence: {
        ...manifest.evidence,

        originalQuotaSatisfied: true,
      },
    },
  ]) {
    const raw = JSON.stringify(
      {
        ...manifest,

        ...change,
      },

      null,

      2
    ) + "\n";

    assert.throws(
      () => parseManifest(raw)
    );
  }
});

test("R04 Lite 必须独立且小于母片", () => {
  const manifest = fixture();

  manifest.files[MEDIA_NAMES[1]] =
    structuredClone(
      manifest.files[MEDIA_NAMES[0]]!
    );

  assert.throws(
    () => parseManifest(
      manifestText(manifest)
    )
  );
});

test("R05 发行文件集合与校验清单", () => {
  const manifest = fixture();

  const rows = sumsText(manifest)
    .trimEnd()
    .split("\n");

  assert.equal(RELEASE_NAMES.length, 7);

  assert.equal(rows.length, 6);

  assert(
    rows.every(
      (line) =>
        /^[a-f0-9]{64}  [A-Za-z0-9_.-]+$/
          .test(line)
    )
  );

  assert.equal(
    new Set(rows).size,

    6
  );

  assert(
    !rows.some(
      (line) =>
        line.endsWith("  SHA256SUMS.txt")
    )
  );

  manifest.files["extra.bin"] = {
    bytes: 1,

    sha256: sha("extra"),
  };

  assert.throws(
    () => parseManifest(
      manifestText(manifest)
    )
  );
});

test("R06 真实公开图片和 README 门禁", () => {
  const manifest = verifyRepository();

  assert.equal(
    Object.keys(manifest.artwork).length,

    3
  );

  assert.equal(
    manifest.evidence.mcpLiveScenarios,

    16
  );

  assert.equal(
    manifest.evidence.smtLiveScenarios,

    5
  );
});

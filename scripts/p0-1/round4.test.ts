import test from "node:test";
import assert from "node:assert/strict";

import {
  ORIGINAL_PACKAGE_SHA256,
  ROUND3_PACKAGE_SHA256,
  REGISTRY_V10_SHA256,
  findPackagePins,
  readRegistryPackagePin,
  verifyPackage,
} from "./run.ts";

import {
  assertOfflineObservation,
  parseBrowserArguments,
  verifyPngBytes,
} from "./verify-browsers.ts";

test("R4 v10 registry and package digests are full SHA-256", () => {
  for (const value of [
    ORIGINAL_PACKAGE_SHA256,
    ROUND3_PACKAGE_SHA256,
    REGISTRY_V10_SHA256,
  ]) {
    assert.match(value, /^[a-f0-9]{64}$/);
  }

  assert.notEqual(
    ORIGINAL_PACKAGE_SHA256,
    ROUND3_PACKAGE_SHA256
  );
});

test("R4 registry package pin is extracted structurally", () => {
  const result = findPackagePins({
    metadata: {
      unrelated: "a".repeat(64),
    },
    strategy: {
      code: {
        "../../package.json": ORIGINAL_PACKAGE_SHA256,
      },
    },
  });

  assert.deepEqual(result, [
    ORIGINAL_PACKAGE_SHA256,
  ]);
});

test("R4 missing registry package pin is not guessed", () => {
  assert.deepEqual(
    findPackagePins({
      strategy: {
        "package.json": ORIGINAL_PACKAGE_SHA256,
      },
    }),
    []
  );
});

test("R4 conflicting registry package pins are observable", () => {
  const result = findPackagePins({
    first: {
      "../../package.json": ORIGINAL_PACKAGE_SHA256,
    },

    second: {
      "../../package.json": ROUND3_PACKAGE_SHA256,
    },
  });

  assert.equal(result.length, 2);
});

test("R4 actual package bytes match the committed v10 registry", () => {
  const expected = readRegistryPackagePin();

  const result = verifyPackage();

  assert.equal(result.verified, true);

  assert.equal(
    result.actualPackageSha256,
    expected
  );

  assert.equal(
    result.registrySha256,
    REGISTRY_V10_SHA256
  );
});

test("R4 browser verifier defaults to offline mode", () => {
  const result = parseBrowserArguments([]);

  assert.equal(result.mode, "offline");

  if (result.mode === "offline") {
    assert(result.outDir.includes("browser-evidence"));
  }
});

test("R4 browser verifier accepts explicit output directory", () => {
  const result = parseBrowserArguments([
    "--out-dir",
    "dist/browser-r4",
  ]);

  assert.equal(result.mode, "offline");
});

test("R4 README capture accepts only intended public pages", () => {
  const result = parseBrowserArguments([
    "--capture-url",
    "https://github.com/yangr8640-eng/veriboard-agent",
    "dist/readme.png",
  ]);

  assert.equal(result.mode, "online");

  assert.throws(() =>
    parseBrowserArguments([
      "--capture-url",
      "http://github.com/yangr8640-eng/veriboard-agent",
      "dist/readme.png",
    ])
  );

  assert.throws(() =>
    parseBrowserArguments([
      "--capture-url",
      "https://example.org/",
      "dist/readme.png",
    ])
  );

  assert.throws(() =>
    parseBrowserArguments([
      "--capture-url",
      "https://github.com/yangr8640-eng/veriboard-agent",
      "dist/readme.txt",
    ])
  );
});

test("R4 offline evidence rejects every recorded error class", () => {
  const clean = {
    exceptions: [] as string[],
    consoleErrors: [] as string[],
    logErrors: [] as string[],
    externalRequests: [] as string[],
    webSockets: [] as string[],
    blockedRequests: [] as string[],
    onlineRequestCount: 0,
    documentStatus: null,
  };

  assert.doesNotThrow(() =>
    assertOfflineObservation(clean)
  );

  for (const field of [
    "exceptions",
    "consoleErrors",
    "logErrors",
    "externalRequests",
    "webSockets",
    "blockedRequests",
  ] as const) {
    const bad = structuredClone(clean);

    bad[field].push("synthetic-test");

    assert.throws(
      () => assertOfflineObservation(bad),
      /OFFLINE_BROWSER_FAILURE/
    );
  }
});

test("R4 empty or invalid screenshots fail verification", () => {
  assert.throws(
    () => verifyPngBytes(Buffer.alloc(0)),
    /SCREENSHOT_PNG_INVALID/
  );

  assert.throws(
    () => verifyPngBytes(Buffer.alloc(1024)),
    /SCREENSHOT_PNG_INVALID/
  );
});

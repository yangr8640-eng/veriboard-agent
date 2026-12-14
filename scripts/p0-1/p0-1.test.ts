import test from "node:test";
import assert from "node:assert/strict";

import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  allocateLiveRun,
  assertMode,
  assertNonFrozenPath,
  assertPurpose,
  FrozenCacheReadOnlyError,
  selectRuntimeCache,
} from "../../apps/runtime/cache-policy.ts";

import {
  callLlm,
  LlmCacheMissError,
  type LlmRequest,
} from "../../apps/runtime/llm-gateway.ts";

import {
  ROOT,
  ANCHOR,
  sha256,
} from "./common.ts";

import {
  cacheFingerprint,
  verifyPins,
} from "./verify-pins.ts";

import {
  decodeZip,
  encodeZip,
  validateZipName,
} from "./zip.ts";

import {
  wireEntrypoints,
} from "./wire-entrypoints.ts";

const request: LlmRequest = {
  providerId: "claude",
  purpose: "p0-1-unit-record",
  prompt: "Synthetic hardware review fixture",
};

function temporaryDirectory(): string {
  return mkdtempSync(
    join(realpathSync(tmpdir()), "vb-p01-")
  );
}

function discardTemporaryDirectory(dir: string): void {
  const actual = realpathSync(dir);

  assert.equal(
    actual.startsWith(
      join(realpathSync(tmpdir()), "vb-p01-")
    ),
    true
  );

  rmSync(actual, {
    recursive: true,
    force: true,
  });
}

test("P01 fixed external digests have valid lengths", () => {
  assert.match(ANCHOR.rootSha256, /^[a-f0-9]{64}$/);
  assert.match(ANCHOR.cacheSeal, /^[a-f0-9]{64}$/);
  assert.match(ANCHOR.protocolSha, /^[a-f0-9]{40}$/);

  assert.match(
    ANCHOR.holdoutReceipt,
    /^sha256:[a-f0-9]{64}$/
  );

  assert.match(
    ANCHOR.holdoutKeyPin,
    /^sha256:[a-f0-9]{64}$/
  );
});

test("P01 public cache pins cover 42 files", () => {
  const result = verifyPins();

  assert.equal(result.publicCount, 42);

  assert(
    result.holdoutCount === 0 ||
      result.holdoutCount === 11
  );
});

test("P01 all four frozen recording roots reject live", async () => {
  const roots = [
    "fixtures/llm-cache",
    "fixtures/planner-llm-cache/v1",
    "fixtures/stress-3c-planner-cache/v1",
    "fixtures/stress-3c-planner-cache/holdout-v1",
  ];

  let calls = 0;

  for (const rel of roots) {
    await assert.rejects(
      () => callLlm(request, {
        mode: "live",
        cacheDir: join(ROOT, rel),

        providerImpl: async () => {
          calls++;

          return {
            actualModel: "synthetic",
            rawText: "{}",
            latencyMs: 1,
          };
        },
      }),
      (error: unknown) =>
        error instanceof FrozenCacheReadOnlyError
    );
  }

  assert.equal(calls, 0);

  verifyPins();
});

test("P01 path normalization cannot enter fixtures", () => {
  const candidates = [
    join(ROOT, ".cache", "..", "fixtures", "llm-cache"),
    join(ROOT, "FIXTURES", "planner-llm-cache"),
    join(ROOT, "fixtures", "new-recordings"),
  ];

  for (const path of candidates) {
    assert.throws(
      () => assertNonFrozenPath(path),
      FrozenCacheReadOnlyError
    );
  }
});

test("P01 invalid purpose or mode fails closed", () => {
  for (const purpose of [
    "",
    ".",
    "..",
    "../x",
    "a/b",
    "a\\b",
    "x:",
    "NUL",
    "COM1",
    "a.",
  ]) {
    assert.throws(() => assertPurpose(purpose));
  }

  assert.throws(() => assertMode("automatic"));
});

test("P01 replay preserves explicit historical paths", () => {
  const path = join(ROOT, "fixtures", "llm-cache");

  assert.equal(
    selectRuntimeCache("replay", path),
    path
  );

  assert.equal(
    selectRuntimeCache("off", path),
    path
  );
});

test("P01 off never invokes a provider", async () => {
  let calls = 0;

  const result = await callLlm(request, {
    mode: "off",
    providerImpl: async () => {
      calls++;
      throw new Error("UNEXPECTED_PROVIDER");
    },
  });

  assert.equal(result, null);
  assert.equal(calls, 0);
});

test("P01 live creates separate runs and supports exact replay", async () => {
  const root = temporaryDirectory();

  let calls = 0;

  try {
    const invoke = async () => {
      calls++;

      return {
        actualModel: "synthetic-test-only",
        rawText: JSON.stringify({
          value: calls,
        }),
        latencyMs: 1,
      };
    };

    const first = await callLlm(request, {
      mode: "live",
      cacheDir: root,
      providerImpl: invoke,
    });

    const second = await callLlm(request, {
      mode: "live",
      cacheDir: root,
      providerImpl: invoke,
    });

    assert(first?.liveCacheDir);
    assert(second?.liveCacheDir);

    assert.notEqual(
      first.liveCacheDir,
      second.liveCacheDir
    );

    assert.equal(
      first.requestedHash,
      second.requestedHash
    );

    assert.notEqual(
      first.record.rawText,
      second.record.rawText
    );

    const replay = await callLlm(request, {
      mode: "replay",
      cacheDir: first.liveCacheDir,

      providerImpl: async () => {
        throw new Error("REPLAY_PROVIDER_FORBIDDEN");
      },
    });

    assert(replay?.fromCache);

    assert.equal(
      replay.record.rawText,
      first.record.rawText
    );

    assert.equal(calls, 2);
  } finally {
    discardTemporaryDirectory(root);
  }
});

test("P01 replay cache miss does not go live", async () => {
  const root = temporaryDirectory();

  try {
    await assert.rejects(
      () => callLlm(request, {
        mode: "replay",
        cacheDir: root,
        providerImpl: async () => {
          throw new Error("PROVIDER_FORBIDDEN");
        },
      }),
      LlmCacheMissError
    );
  } finally {
    discardTemporaryDirectory(root);
  }
});

test("P01 cache links are rejected", (t) => {
  const root = temporaryDirectory();

  try {
    const target = join(root, "ordinary");
    const alias = join(root, "alias");

    mkdirSync(target);

    try {
      symlinkSync(
        target,
        alias,
        process.platform === "win32"
          ? "junction"
          : "dir"
      );
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        (
          error.code === "EPERM" ||
          error.code === "EACCES"
        )
      ) {
        t.skip("Link creation permission unavailable");
        return;
      }

      throw error;
    }

    assert.throws(
      () => allocateLiveRun(alias),
      /CACHE_LINK|CACHE_DIRECTORY_ALIAS/
    );
  } finally {
    discardTemporaryDirectory(root);
  }
});

test("P01 response-only changes alter cache content digest", () => {
  const root = temporaryDirectory();

  try {
    const file = join(root, "record.json");

    writeFileSync(file, JSON.stringify({
      requestHash: "fixed",
      rawText: "first",
    }));

    const before = cacheFingerprint(root);

    writeFileSync(file, JSON.stringify({
      requestHash: "fixed",
      rawText: "second",
    }));

    const after = cacheFingerprint(root);

    assert.equal(before.count, 1);
    assert.equal(after.count, 1);
    assert.notEqual(before.digest, after.digest);
  } finally {
    discardTemporaryDirectory(root);
  }
});

test("P01 product entrypoints are wired", () => {
  assert.deepEqual(wireEntrypoints(false), []);
});

test("P01 deterministic ZIP round trip", () => {
  const source = [
    {
      name: "b/snapshot.json",
      bytes: Buffer.from('{"v":1}\n'),
    },
    {
      name: "a/empty.txt",
      bytes: Buffer.alloc(0),
    },
    {
      name: "c/工程.json",
      bytes: Buffer.from('{"中文":true}'),
    },
  ];

  const a = encodeZip(source);

  const b = encodeZip([...source].reverse());

  assert(a.equals(b));

  const decoded = decodeZip(a);

  assert.deepEqual(
    decoded.map((e) => e.name),
    ["a/empty.txt", "b/snapshot.json", "c/工程.json"]
  );

  for (const entry of source) {
    const actual = decoded.find(
      (v) => v.name === entry.name
    );

    assert(actual);
    assert(actual.bytes.equals(entry.bytes));
  }

  assert.equal(sha256(a), sha256(b));
});

test("P01 ZIP dangerous names and collisions are rejected", () => {
  for (const name of [
    "../a",
    "a/../b",
    "/absolute",
    "C:/absolute",
    "a\\b",
    "a//b",
    "a/",
    "a/NUL.txt",
    "a/file.",
    "a/file ",
  ]) {
    assert.throws(() => validateZipName(name));
  }

  assert.throws(() => encodeZip([
    { name: "A.json", bytes: Buffer.from("1") },
    { name: "a.json", bytes: Buffer.from("2") },
  ]));

  assert.throws(() => encodeZip([
    { name: "a", bytes: Buffer.from("1") },
    { name: "a/b", bytes: Buffer.from("2") },
  ]));
});

test("P01 ZIP corruption and truncation are rejected", () => {
  const zip = encodeZip([
    {
      name: "witness/opening.json",
      bytes: Buffer.from('{"test":true}'),
    },
  ]);

  const corrupted = Buffer.from(zip);

  corrupted[14] = corrupted[14]! ^ 1;

  assert.throws(() => decodeZip(corrupted));

  assert.throws(() =>
    decodeZip(zip.subarray(0, zip.length - 1))
  );

  assert.throws(() =>
    decodeZip(Buffer.concat([zip, Buffer.from("x")]))
  );
});

test("P01 live run allocation never uses fixtures", () => {
  const root = temporaryDirectory();

  try {
    const first = allocateLiveRun(root);
    const second = allocateLiveRun(root);

    assert.notEqual(first, second);

    assert(existsSync(first));
    assert(existsSync(second));

    assertNonFrozenPath(first);
    assertNonFrozenPath(second);
  } finally {
    discardTemporaryDirectory(root);
  }
});

import assert from "node:assert/strict";

import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";

import {
  dirname,
  join,
  relative,
  resolve,
} from "node:path";

import {
  ROOT,
  isEntry,
  sha256,
} from "./common.ts";

const sourceDirectories = [
  "apps/cli/src",
  "benchmarks/B01-synthesis/src",
  "benchmarks/B02-silent-fault/src",
  "benchmarks/B03-supply-eco/src",
] as const;

const standaloneFiles = [
  "scripts/eval-unseen-3b.ts",
  "scripts/plan-board.ts",
] as const;

const runtimeModules = [
  "llm-gateway",
  "planner",
  "cross-verifier",
] as const;

function collect(dir: string): string[] {
  const result: string[] = [];

  for (const entry of readdirSync(dir, {
    withFileTypes: true,
  })) {
    assert(!entry.isSymbolicLink(), "ENTRYPOINT_LINK");

    const path = join(dir, entry.name);

    if (entry.isDirectory()) {
      result.push(...collect(path));
    } else if (
      entry.isFile() &&
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".test.ts")
    ) {
      result.push(path);
    }
  }

  return result;
}

function posix(value: string): string {
  return value.replaceAll("\\", "/");
}

function specifier(
  path: string,
  target: string
): string {
  const value = posix(relative(dirname(path), target));

  return value.startsWith(".")
    ? value
    : "./" + value;
}

function replaceLiteral(
  source: string,
  before: string,
  after: string
): string {
  for (const quote of ['"', "'"]) {
    source = source.replaceAll(
      quote + before + quote,
      quote + after + quote
    );
  }

  return source;
}

const oldPlannerCache = `cacheDir: (only || root!==base) && mode==="live"
        ? join(root,"planner-llm-cache","v1")
        : join(REPO_ROOT,"fixtures","planner-llm-cache","v1"),`;

const newPlannerCache = `cacheDir: mode === "live"
        ? ((only || root !== base)
          ? join(root, "planner-llm-cache", "v1")
          : undefined)
        : join(REPO_ROOT, "fixtures", "planner-llm-cache", "v1"),`;

export function rewriteEntry(
  source: string,
  path: string
): string {
  let next = source;

  for (const name of runtimeModules) {
    const oldImport = specifier(
      path,
      join(ROOT, "packages", name, "src", "index.ts")
    );

    const newImport = specifier(
      path,
      join(ROOT, "apps", "runtime", name + ".ts")
    );

    next = replaceLiteral(next, oldImport, newImport);
  }

  if (
    path === resolve(ROOT, "scripts/eval-unseen-3b.ts")
  ) {
    if (next.includes(oldPlannerCache)) {
      next = next.replace(oldPlannerCache, newPlannerCache);
    } else {
      assert(
        next.includes(newPlannerCache),
        "UNSEEN_PLANNER_CACHE_BLOCK_CHANGED"
      );
    }
  }

  return next;
}

export function wireEntrypoints(
  apply: boolean
): string[] {
  const files = [
    ...sourceDirectories.flatMap(
      (p) => collect(resolve(ROOT, p))
    ),

    ...standaloneFiles
      .map((p) => resolve(ROOT, p))
      .filter((p) => existsSync(p)),
  ].sort();

  const changes: Array<{
    path: string;
    before: string;
    after: string;
  }> = [];

  for (const path of files) {
    const stat = lstatSync(path);

    assert(
      stat.isFile() &&
        !stat.isSymbolicLink() &&
        stat.nlink === 1,
      "ENTRYPOINT_NOT_PRIVATE_REGULAR_FILE"
    );

    assert.equal(
      realpathSync(path),
      resolve(path),
      "ENTRYPOINT_ALIAS"
    );

    const before = readFileSync(path, "utf8");

    const after = rewriteEntry(before, path);

    if (before !== after) {
      changes.push({ path, before, after });
    }

    for (const name of runtimeModules) {
      const oldImport = specifier(
        path,
        join(ROOT, "packages", name, "src", "index.ts")
      );

      assert(
        !after.includes(`"${oldImport}"`) &&
          !after.includes(`'${oldImport}'`),
        "FROZEN_GATEWAY_DIRECT_PRODUCT_IMPORT"
      );
    }
  }

  if (apply) {
    for (const change of changes) {
      assert.equal(
        sha256(readFileSync(change.path)),
        sha256(change.before),
        "ENTRYPOINT_CONCURRENT_MODIFICATION"
      );

      writeFileSync(change.path, change.after, {
        encoding: "utf8",
        flush: true,
      });

      assert.equal(
        readFileSync(change.path, "utf8"),
        change.after,
        "ENTRYPOINT_WRITE_MISMATCH"
      );
    }
  } else {
    assert.equal(
      changes.length,
      0,
      "PRODUCT_ENTRYPOINTS_NOT_WIRED"
    );
  }

  const requiredFiles = [
    "apps/cli/src/index.ts",
    "benchmarks/B01-synthesis/src/run-b01.ts",
    "benchmarks/B02-silent-fault/src/run-b02.ts",
    "benchmarks/B03-supply-eco/src/run-b03.ts",
    "scripts/eval-unseen-3b.ts",
  ];

  for (const file of requiredFiles) {
    const path = resolve(ROOT, file);

    const text = readFileSync(path, "utf8");

    assert(
      text.includes("/runtime/"),
      "PRODUCT_RUNTIME_IMPORT_MISSING:" + file
    );
  }

  return changes.map(
    (item) => posix(relative(ROOT, item.path))
  );
}

if (isEntry(import.meta.url)) {
  const args = process.argv.slice(2);

  assert(
    args.length === 1 &&
      (args[0] === "--apply" || args[0] === "--check"),
    "USAGE: wire-entrypoints.ts --apply|--check"
  );

  const changed = wireEntrypoints(args[0] === "--apply");

  console.log(JSON.stringify({
    wired: true,
    changed,
  }, null, 2));
}

#!/usr/bin/env node
/**
 * Verifies all recorded LLM cache fixtures under `fixtures/llm-cache/`:
 * 1. Valid JSON & schemaVersion === 1
 * 2. Stored requestHash matches filename and recomputed canonical SHA-256 hash
 * 3. Zero private local path/user leaks (local drive paths, home directories, OS username)
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeRequestHash,
  findPrivacyViolation,
  type LlmRecord,
} from "../packages/llm-gateway/src/index.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");
const CACHE_ROOT = resolve(REPO_ROOT, "fixtures", "llm-cache");
const PLANNER_CACHE_ROOT = resolve(REPO_ROOT, "fixtures", "planner-llm-cache", "v1");

async function walkJsonFiles(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err instanceof Error && "code" in err && (err as { code?: string }).code === "ENOENT") {
      return [];
    }
    throw err;
  }
  const out: string[] = [];
  for (const e of entries) {
    const full = join(dir, e.name);
    assert(!e.isSymbolicLink(), "CACHE_SYMLINK");
    if (e.isDirectory()) {
      out.push(...(await walkJsonFiles(full)));
    } else if (e.isFile() && e.name.endsWith(".json")) {
      out.push(full);
    }
  }
  return out.sort();
}

async function verifyDirectory(
  rootDir: string,
  label: string,
  requireNonEmpty: boolean
): Promise<{ count: number; failures: number }> {
  const files = await walkJsonFiles(rootDir);
  if (files.length === 0) {
    if (requireNonEmpty) {
      console.error(`[verify-llm-cache] ERROR (${label}): No recorded LLM cache files found in ${rootDir}`);
      return { count: 0, failures: 1 };
    }
    return { count: 0, failures: 0 };
  }

  let failures = 0;
  for (const file of files) {
    const raw = await readFile(file, "utf8");
    const privHit = findPrivacyViolation(raw);
    if (privHit) {
      console.error(`[verify-llm-cache] PRIVACY FAIL: ${file} contains forbidden token "${privHit}"`);
      failures++;
      continue;
    }

    let rec: LlmRecord;
    try {
      rec = JSON.parse(raw) as LlmRecord;
    } catch (err) {
      console.error(`[verify-llm-cache] JSON FAIL: ${file}: ${err instanceof Error ? err.message : String(err)}`);
      failures++;
      continue;
    }

    if (rec.schemaVersion !== 1) {
      console.error(`[verify-llm-cache] SCHEMA FAIL: ${file} schemaVersion=${String(rec.schemaVersion)}`);
      failures++;
      continue;
    }

    if (
      typeof rec.rawText !== "string" ||
      !rec.rawText.trim() ||
      typeof rec.prompt !== "string" ||
      findPrivacyViolation(rec.rawText) ||
      findPrivacyViolation(rec.prompt)
    ) {
      console.error(`[verify-llm-cache] INVALID_CONTENT: ${basename(file)}`);
      failures++;
      continue;
    }
    if (
      label === "planner-3c" &&
      (rec.providerId !== "codex" ||
        rec.purpose !== "board-plan-v1" ||
        rec.params?.reasoningEffort !== "ultra" ||
        rec.requestedModel !== "gpt-6.3-astra" ||
        relative(rootDir, file).replaceAll("\\", "/") !== `board-plan-v1/${rec.requestHash}.json`)
    ) {
      failures++;
      continue;
    }

    const expectedFilename = `${rec.requestHash}.json`;
    if (basename(file) !== expectedFilename) {
      console.error(
        `[verify-llm-cache] FILENAME FAIL: ${file} does not match requestHash ${rec.requestHash}`
      );
      failures++;
      continue;
    }

    const recomputed = computeRequestHash({
      providerId: rec.providerId,
      model: rec.requestedModel,
      purpose: rec.purpose,
      prompt: rec.prompt,
      params: rec.params,
      sampleId: rec.sampleId,
    });
    if (recomputed !== rec.requestHash) {
      console.error(
        `[verify-llm-cache] HASH FAIL: ${file} stored=${rec.requestHash} recomputed=${recomputed}`
      );
      failures++;
      continue;
    }

    console.log(
      `[verify-llm-cache] OK (${label}): ${rec.purpose} | ${rec.providerId}/${rec.actualModel} | ${rec.requestHash.slice(0, 12)}...`
    );
  }
  return { count: files.length, failures };
}

async function main(): Promise<void> {
  const h = process.argv.some((x) => x === "--seal-3c-holdout" || x === "--require-3c-holdout");
  const dir = resolve(REPO_ROOT, "fixtures", "stress-3c-planner-cache", h ? "holdout-v1" : "v1");
  const lock = dir + ".sha256";
  const seal = process.argv.includes(h ? "--seal-3c-holdout" : "--seal-3c");
  const required = process.argv.includes(h ? "--require-3c-holdout" : "--require-3c");
  assert(!(seal && required), "CONFLICTING_SEAL_MODE");
  if (h) assert(existsSync(dir), "HOLDOUT_CACHE_MISSING");
  const critic = await verifyDirectory(CACHE_ROOT, "critic", true);
  const planner = await verifyDirectory(PLANNER_CACHE_ROOT, "planner", false);
  const stress = await verifyDirectory(dir, "planner-3c", false);
  assert.equal(critic.failures + planner.failures + stress.failures, 0, "CACHE_INVALID");
  assert.equal(critic.count, 6, "LEGACY_CRITIC_COUNT");
  assert.equal(planner.count, 20, "LEGACY_PLANNER_COUNT");
  if (seal || required || existsSync(lock)) {
    if (!h) assert(stress.count >= 16, "INCOMPLETE_3C_CACHE");
    const hash = createHash("sha256");
    for (const file of await walkJsonFiles(dir)) {
      const name = relative(dir, file).replaceAll("\\", "/");
      const digest = createHash("sha256").update(await readFile(file)).digest("hex");
      hash.update(name + "\0" + digest + "\n");
    }
    const digest = hash.digest("hex") + "\n";
    if (seal) await writeFile(lock, digest, { flag: "wx" });
    assert.equal(await readFile(lock, "utf8"), digest, "CACHE_RESPONSE_DRIFT");
  }
  console.log(`CACHE_OK legacy=${critic.count + planner.count} planner3c=${stress.count} sealed=${existsSync(lock)}`);
}

main().catch((err: unknown) => {
  console.error("[verify-llm-cache] Fatal:", err);
  process.exitCode = 1;
});

#!/usr/bin/env node
/**
 * Verifies all recorded LLM cache fixtures under `fixtures/llm-cache/`:
 * 1. Valid JSON & schemaVersion === 1
 * 2. Stored requestHash matches filename and recomputed canonical SHA-256 hash
 * 3. Zero private local path/user leaks (local drive paths, home directories, OS username)
 */

import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeRequestHash,
  findPrivacyViolation,
  type LlmRecord,
} from "../packages/llm-gateway/src/index.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");
const CACHE_ROOT = resolve(REPO_ROOT, "fixtures", "llm-cache");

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
    if (e.isDirectory()) {
      out.push(...(await walkJsonFiles(full)));
    } else if (e.isFile() && e.name.endsWith(".json")) {
      out.push(full);
    }
  }
  return out.sort();
}

async function main(): Promise<void> {
  const files = await walkJsonFiles(CACHE_ROOT);
  if (files.length === 0) {
    console.error(`[verify-llm-cache] ERROR: No recorded LLM cache files found in ${CACHE_ROOT}`);
    process.exitCode = 1;
    return;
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
      `[verify-llm-cache] OK: ${rec.purpose} | ${rec.providerId}/${rec.actualModel} | ${rec.requestHash.slice(0, 12)}...`
    );
  }

  if (failures > 0) {
    console.error(`[verify-llm-cache] FAILED (${failures}/${files.length} files invalid)`);
    process.exitCode = 1;
    return;
  }
  console.log(`[verify-llm-cache] ALL ${files.length} LLM CACHE FIXTURES VERIFIED (HASH + PRIVACY OK)`);
}

main().catch((err: unknown) => {
  console.error("[verify-llm-cache] Fatal:", err);
  process.exitCode = 1;
});

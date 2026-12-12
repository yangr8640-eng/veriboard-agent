import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  callLlm,
  computeRequestHash,
  getDefaultLlmCacheDir,
  type LlmRecord,
  type LlmProviderInvoker,
} from "../packages/llm-gateway/src/index.ts";
import { planBoard } from "../packages/planner/src/index.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sha = (b: Buffer) =>
  createHash("sha256").update(b).digest("hex");

const bytes = await readFile(
  join(root, "fixtures/unseen-3b/requirements.json")
);
assert.equal(
  sha(bytes),
  "ea2b30525c9629e7c9af8a6cccffe7b2251d00e1003365d6fa308a42baf61b6c"
);

const cases = JSON.parse(bytes.toString("utf8")).requirements as
  Array<{ id: string; text: string; expected: string }>;

const historical = JSON.parse(await readFile(
  join(root, "evidence-pack/unseen-3b/summary-live.json"), "utf8"
)) as {
  runId: string;
  records: Array<{ id: string; requestHashes: string[] }>;
};

assert.equal(historical.runId, "5b715fb3-6bd7-4007-b230-1b42843dcb5d");
assert.equal(cases.length, 16);
assert.equal(historical.records.length, 16);

let forbiddenCalls = 0;
const deny: LlmProviderInvoker = async () => {
  forbiddenCalls++;
  throw new Error("PROVIDER_CALL_FORBIDDEN");
};

const plannerHashes = new Set<string>();
for (const c of cases) {
  const p = await planBoard(c.text, {
    mode: "replay",
    reasoningEffort: "medium",
    providerImpl: deny,
  });
  assert.equal(p.status, c.expected, c.id);
  assert.equal(p.llmMeta.cacheHits, 1);
  assert.equal(p.llmMeta.cacheMisses, 0);
  assert.equal(p.llmMeta.attempts, 1);

  const old = historical.records.filter((r) => r.id === c.id);
  assert.equal(old.length, 1);
  assert.deepEqual(p.llmMeta.requestHashes, old[0]!.requestHashes);
  plannerHashes.add(p.llmMeta.requestHashes[0]!);
}
assert.equal(plannerHashes.size, 16);

const criticDir = getDefaultLlmCacheDir();
const files = (await readdir(criticDir, {
  recursive: true,
  encoding: "utf8",
})).filter((f) => f.endsWith(".json"));

assert.equal(files.length, 6);
const criticHashes = new Set<string>();
const pairs = new Map<string, Set<string>>();

for (const file of files) {
  const r = JSON.parse(
    await readFile(join(criticDir, file), "utf8")
  ) as LlmRecord;

  assert.ok(r.providerId === "codex" || r.providerId === "claude");

  const codex = r.providerId === "codex";
  const req = {
    providerId: r.providerId,
    model: codex ? "gpt-6.3-astra" : undefined,
    purpose: r.purpose,
    prompt: r.prompt,
    params: codex ? { reasoningEffort: "medium" } : undefined,
    sampleId: 0,
  };

  assert.equal(computeRequestHash(req), r.requestHash);
  const hit = await callLlm(req, {
    mode: "replay",
    cacheDir: criticDir,
    providerImpl: deny,
  });
  assert.ok(hit?.fromCache);
  assert.equal(hit.replayMatch, "exact");
  assert.equal(hit.requestedHash, r.requestHash);
  assert.equal(hit.record.requestHash, r.requestHash);
  assert.equal(hit.record.rawText, r.rawText);
  criticHashes.add(r.requestHash);

  const key = r.purpose.replace(/-critic-[ab]$/, "");
  const providers = pairs.get(key) ?? new Set<string>();
  providers.add(r.providerId);
  pairs.set(key, providers);
}

assert.equal(criticHashes.size, 6);
assert.equal(pairs.size, 3);
for (const providers of pairs.values()) {
  assert.deepEqual([...providers].sort(), ["claude", "codex"]);
}
assert.equal(forbiddenCalls, 0);

console.log(JSON.stringify({
  plannerExactHits: plannerHashes.size,
  criticExactHits: criticHashes.size,
  crossEffortFallbacks: 0,
  forbiddenCalls,
  passed: true,
}, null, 2));

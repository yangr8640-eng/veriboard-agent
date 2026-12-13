import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  callLlm,
  computeRequestHash,
  getCacheFilePath,
  canonicalJsonStringify as json,
} from "../../packages/llm-gateway/src/index.ts";
import {
  cache,
  repo,
  hash,
  regular,
  inventory,
  published,
  render3D,
  type Study,
} from "../../packages/eco-engine/src/measurement-3d.ts";
import { checkFrozenCode } from "../../scripts/3c/frozen-code.ts";
import { play, playRules, type Ask, type Result } from "./arms.ts";
import {
  generate,
  load,
  V1,
  pinInterruption,
  type Case,
} from "./registry.ts";
import { validate, schedule, bootstrap, budget, score } from "./stats.ts";
import {
  clean,
  strictProvider,
  invocation,
  verifyExecution,
  EFFORT,
  TIMEOUT_MS,
  type Audit,
} from "./provider.ts";

const encoded = (v: unknown) => json(v) + "\n";
function put(p: string, v: unknown) {
  const b = encoded(v);
  clean(b);
  writeFileSync(p, b, { flag: "wx" });
}
const git = (...args: string[]) =>
  execFileSync("git", ["--no-replace-objects", ...args], {
    cwd: repo,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 67108864,
  }).trim();

function preflight(
  protocol: string,
  registry: string,
  live: boolean
) {
  assert(
    /^[0-9a-f]{40}$/.test(protocol) &&
    /^[0-9a-f]{64}$/.test(registry),
    "PINS_REQUIRED"
  );

  assert.equal(
    resolve(process.cwd()),
    resolve(repo),
    "REPOSITORY_ROOT_REQUIRED"
  );

  process.env.VB3C_PROTOCOL_SHA =
    "80b4c946b669e3ec2f58d491c861424c913d4cb2";

  checkFrozenCode(false, "verify");

  assert.notEqual(protocol, V1.protocol, "V2_PROTOCOL_REQUIRED");
  assert.notEqual(registry, V1.registry, "V2_REGISTRY_REQUIRED");

  git("merge-base", "--is-ancestor", V1.protocol, protocol);
  git("merge-base", "--is-ancestor", protocol, "HEAD");

  if (live) {
    assert.equal(
      git("rev-parse", "HEAD"),
      protocol,
      "LIVE_PROTOCOL_HEAD"
    );

    assert.equal(
      git("rev-parse", "refs/remotes/origin/main"),
      protocol,
      "PUSH_REQUIRED"
    );

    pinInterruption(false);
  }

  const z = load(registry);

  const paths = [
    ...Object.keys(z.code).map(k =>
      relative(
        repo,
        fileURLToPath(new URL(k, import.meta.url))
      ).replaceAll("\\", "/")
    ),
    "fixtures/ablation-3d/v1/registry.json",
    "fixtures/ablation-3d/v1/registry.sha256",
    "fixtures/ablation-3d/v2/registry.json",
    "fixtures/ablation-3d/v2/registry.sha256",
  ];

  for (const p of paths) {
    assert(!p.startsWith("../"), "PATH_ESCAPE");

    const b = regular(join(repo, p));

    const oid = createHash("sha1")
      .update(`blob ${b.length}\0`)
      .update(b)
      .digest("hex");

    assert.equal(
      oid,
      git("rev-parse", protocol + ":" + p),
      "PROTOCOL_BYTES:" + p
    );

    assert.equal(
      oid,
      git("rev-parse", "HEAD:" + p),
      "HEAD_DRIFT:" + p
    );
  }

  if (live) {
    assert.equal(
      hash(JSON.stringify(generate(z.key, z.receipt)) + "\n"),
      registry,
      "SIGNED_SOURCE_DRIFT"
    );
  }

  return z.cases;
}

export async function pool<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>) {
  assert(Number.isInteger(n) && n >= 1 && n <= 4, "BAD_CONCURRENCY");
  let next = 0, stop = false;
  const result: R[] = new Array(xs.length);
  const workers = Array.from({ length: n }, async () => {
    while (!stop && next < xs.length) {
      const i = next++;
      try {
        result[i] = await f(xs[i]!);
      } catch (e) {
        stop = true;
        throw e;
      }
    }
  });
  const done = await Promise.allSettled(workers);
  for (const w of done) if (w.status === "rejected") throw w.reason;
  return result;
}

export async function batch(
  cs: Case[],
  mode: "live" | "replay",
  n: number,
  dir: string
) {
  const seen = new Set<string>();
  const files: Record<string, string> = {};

  const counts = {
    codex: 0,
    claude: 0,
    live: 0,
    hits: 0,
  };

  const telemetry = {
    thinking: 0,
    rateLimit: 0,
    apiRetry: 0,
  };

  const usage = {
    codex: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    claude: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  };

  let stopped = false;

  const rec = join(dir, "records");
  const meta = join(dir, "audit");

  const ask: Ask = async q => {
    assert(!stopped, "BATCH_ABORTED");

    const cfg = invocation(q);
    const p = cfg.provider;
    const h = computeRequestHash(q);

    assert(
      q.sampleId && [1, 2, 3].includes(q.sampleId),
      "INVALID_SAMPLE"
    );

    assert(!seen.has(h), "DUPLICATE_REQUEST");
    seen.add(h);

    const path = getCacheFilePath(rec, q.purpose, h);
    const ap = join(meta, h + ".json");

    if (mode === "live") {
      assert(
        !existsSync(path) && !existsSync(ap),
        "CACHE_OVERWRITE"
      );
    }

    clean(q.prompt);

    try {
      const call = await callLlm(q, {
        mode,
        cacheDir: rec,
        timeoutMs: TIMEOUT_MS,
        providerImpl: mode === "live"
          ? strictProvider(a => put(ap, a))
          : async () => {
              throw Error("FORBIDDEN_REPLAY_PROVIDER");
            },
      });

      assert(
        call &&
        call.requestedHash === h &&
        call.fromCache === (mode === "replay"),
        "CALL_IDENTITY"
      );

      if (mode === "replay") {
        assert.equal(call.replayMatch, "exact");
      }

      const r = call.record;

      assert.equal(r.schemaVersion, 1);
      assert.equal(r.requestHash, h);
      assert.equal(r.actualModel, cfg.model, "MODEL_DRIFT");

      assert.deepEqual(
        r.params,
        { reasoningEffort: cfg.effort },
        "EFFORT_DRIFT"
      );

      assert.equal(
        json({
          providerId: r.providerId,
          model: r.requestedModel,
          purpose: r.purpose,
          prompt: r.prompt,
          params: r.params,
          sampleId: r.sampleId,
        }),
        json(q),
        "REQUEST_DRIFT"
      );

      assert(
        typeof r.rawText === "string" &&
        Number.isSafeInteger(r.latencyMs) &&
        r.latencyMs >= 0 &&
        Number.isFinite(Date.parse(r.recordedAt)),
        "RECORD_SCHEMA"
      );

      clean(r.rawText);

      const rb = regular(path);
      const ab = regular(ap);

      assert.deepEqual(JSON.parse(rb.toString("utf8")), r);

      clean(rb.toString("utf8"));
      clean(ab.toString("utf8"));

      const audit = JSON.parse(ab.toString("utf8")) as Audit;

      verifyExecution(q, r.rawText, audit);

      for (const k of ["thinking", "rateLimit", "apiRetry"] as const) {
        telemetry[k] += audit.telemetry[k];
        assert(Number.isSafeInteger(telemetry[k]));
      }

      for (const k of [
        "input", "output", "reasoning", "cacheRead", "cacheWrite",
      ] as const) {
        usage[p][k] += audit.usage[k]!;
        assert(Number.isSafeInteger(usage[p][k]));
      }

      for (const [f, b] of [[path, rb], [ap, ab]] as const) {
        files[relative(dir, f).replaceAll("\\", "/")] = hash(b);
      }

      counts[p]++;

      if (call.fromCache) counts.hits++;
      else counts.live++;

      if (mode === "live") {
        console.log(JSON.stringify({
          completedCalls: counts.live,
          plannedCalls: 336,
          provider: p,
          reasoningEffort: cfg.effort,
          latencyMs: r.latencyMs,
        }));
      }

      return r.rawText;
    } catch (e) {
      stopped = true;
      throw e;
    }
  };

  const jobs = schedule(cs)
    .map(j => ({
      ...j,
      order: hash(`vb3d|${j.c.id}|${j.arm}|${j.s}`),
    }))
    .sort((a, b) => a.order < b.order ? -1 : 1);

  const zs = await pool(
    jobs,
    n,
    ({ c, arm, s }) => play(c.id, c.x, arm, s, ask)
  );

  validate(cs, zs);

  assert.deepEqual(counts, {
    codex: 264,
    claude: 72,
    live: mode === "live" ? 336 : 0,
    hits: mode === "replay" ? 336 : 0,
  });

  assert.equal(Object.keys(files).length, 672);

  return { zs, files, counts, telemetry, usage };
}

export async function summarize(cs: Case[], zs: Result[]) {
  validate(cs, zs);
  const reference = await Promise.all(
    cs.map(c =>
      playRules(c.id, c.x, "C", 0, async () => {
        throw Error("RULES_PROVIDER_FORBIDDEN");
      })
    )
  );
  const alternate = zs.map(z => z.arm === "C" ? reference.find(r => r.id === z.id)! : z);
  const scored = (rs: Result[]) =>
    rs.map(z => ({ id: z.id, arm: z.arm, s: z.s, metrics: score(cs.find(c => c.id === z.id)!, z) }));
  return {
    ledger: { trials: zs, C_rules: reference, scores: scored(zs), ruleScores: scored(reference) },
    stats: {
      full: bootstrap(cs, zs),
      rules: bootstrap(cs, alternate),
      hard: bootstrap(cs, zs, true),
      budget: budget(cs, zs),
    },
  };
}

async function main() {
  const { values: v } = parseArgs({
    options: {
      llm: { type: "string", default: "replay" },
      concurrency: { type: "string", default: "4" },
      "confirm-336": { type: "boolean" },
    },
  });
  assert(v.llm === "live" || v.llm === "replay");
  const live = v.llm === "live", n = Number(v.concurrency);
  assert(Number.isInteger(n) && n >= 1 && n <= 4);
  assert(Boolean(v["confirm-336"]) === live, "LIVE_EXPLICIT_CONFIRMATION");
  const old = live ? null : published();
  if (!live) assert(old, "MISSING_SEAL");
  const protocol = old?.protocol ?? process.env.VB3D_PROTOCOL_SHA!,
    registry = old?.registry ?? process.env.VB3D_REGISTRY_SHA256!;
  if (process.env.VB3D_PROTOCOL_SHA) assert.equal(process.env.VB3D_PROTOCOL_SHA, protocol);
  if (process.env.VB3D_REGISTRY_SHA256) assert.equal(process.env.VB3D_REGISTRY_SHA256, registry);
  const cs = preflight(protocol, registry, live);

  const start = join(cache, "start.json"), ledger = join(cache, "trials.json");
  if (live) {
    assert(!existsSync(cache) && !existsSync(cache + ".sha256"), "LIVE_ALREADY_STARTED");
    mkdirSync(dirname(cache), { recursive: true });
    mkdirSync(cache);
    mkdirSync(join(cache, "audit"));
    const runId = randomUUID();
    put(start, {
      version: 1,
      batch: "v2",
      parentAbortedRun: V1.runId,
      parentRegistry: V1.registry,
      reasoningEffort: EFFORT,
      timeoutMs: TIMEOUT_MS,
      runId,
      registry,
      protocol,
      concurrency: n,
      startedAt: new Date().toISOString(),
    });
    console.log(JSON.stringify({ runId, registry, protocol, plannedCalls: 336 }));
  }

  const begin = regular(start), info = JSON.parse(begin.toString("utf8"));
  assert(info.registry === registry && info.protocol === protocol && info.version === 1 && typeof info.runId === "string");
  assert(
    info.batch === "v2" &&
    info.parentAbortedRun === V1.runId &&
    info.parentRegistry === V1.registry &&
    info.runId !== V1.runId &&
    info.timeoutMs === TIMEOUT_MS,
    "BATCH_LINEAGE_MISMATCH"
  );
  assert.deepEqual(
    info.reasoningEffort,
    EFFORT,
    "BATCH_EFFORT_MISMATCH"
  );
  clean(begin.toString("utf8"));

  const first = await batch(cs, v.llm, n, cache);
  if (live) {
    const check = await batch(cs, "replay", n, cache);
    assert.deepEqual(check.zs, first.zs, "LIVE_REPLAY_RESULT_DRIFT");
    assert.deepEqual(check.files, first.files, "LIVE_REPLAY_FILE_DRIFT");
    assert.deepEqual(
      check.telemetry,
      first.telemetry,
      "LIVE_REPLAY_TELEMETRY_DRIFT"
    );
    assert.deepEqual(
      check.usage,
      first.usage,
      "LIVE_REPLAY_USAGE_DRIFT"
    );
  }
  const { ledger: trials, stats } = await summarize(cs, first.zs);
  if (live) put(ledger, trials);
  const lb = regular(ledger);
  assert(lb.equals(Buffer.from(encoded(trials))), "TRIAL_REPLAY_DRIFT");
  clean(lb.toString("utf8"));
  const files = { ...first.files, "start.json": hash(begin), "trials.json": hash(lb) };
  assert.deepEqual(inventory(cache), files, "BUNDLE_CLOSURE");
  preflight(protocol, registry, false);

  const study: Study = {
    version: 1,
    protocol,
    registry,
    files,
    recording: {
      batch: "v2",
      effort: EFFORT,
      timeoutMs: TIMEOUT_MS,
      telemetry: first.telemetry,
      usage: first.usage,
    },
    ...stats,
  };
  const seal = hash(encoded(study));
  if (live) {
    put(join(cache, "index.json"), study);
    writeFileSync(cache + ".sha256", seal + "\n", { flag: "wx" });
  } else {
    assert.deepEqual(study, old, "STATISTICAL_REPLAY_DRIFT");
    assert.equal(regular(cache + ".sha256").toString("utf8"), seal + "\n");
  }
  assert.deepEqual(published(seal), study);
  const out = join(repo, "evidence-pack", "ablation-3d");
  mkdirSync(out, { recursive: true });
  const md = render3D(study).md;
  writeFileSync(join(out, "report.json"), encoded(study));
  writeFileSync(join(out, "report.md"), md + "\n");
  console.log(JSON.stringify({
    verified: true,
    batch: "v2",
    runId: info.runId,
    ...first.counts,
    effort: EFFORT,
    timeoutMs: TIMEOUT_MS,
    telemetry: first.telemetry,
    usage: first.usage,
    seal,
    reportSha256: hash(md + "\n"),
    budgetMet: study.budget.filter(x => x.met).length,
    budgetPairs: 24,
  }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main().catch(e => {
    const code = /^[A-Z][A-Z0-9_]{2,}/.exec(e instanceof Error ? e.message : "")?.[0] ?? "VERIFICATION_FAILED";
    console.error(JSON.stringify({ verified: false, code }));
    process.exitCode = 1;
  });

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
  TELEMETRY_FIELDS,
  codexStreamUpdates,
  emptyTimingPeaks,
  mergeTiming,
  emptyTransport,
  mergeTransport,
  assertTransportTotals,
  emptyClaudeTurns,
  mergeClaudeTurns,
  assertClaudeTurnTotals,
  emptyClaudeOutputTotals,
  mergeClaudeOutput,
  assertClaudeOutputTotals,
  type Study,
} from "../../packages/eco-engine/src/measurement-3d.ts";
import { checkFrozenCode } from "../../scripts/3c/frozen-code.ts";
import { play, playRules, type Ask, type Result } from "./arms.ts";
import {
  generate,
  load,
  PARENTS,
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
  GATEWAY_TIMEOUT_MS,
  type Audit,
} from "./provider.ts";
import {
  dispatch,
  TRANSPORT_POLICY,
  emptyTelemetry,
  publicErrorCode,
  CliTimeoutError,
} from "./transport-v3.ts";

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

  for (const parent of PARENTS) {
    assert.notEqual(
      protocol,
      parent.protocol,
      "V10_PROTOCOL_REQUIRED"
    );

    assert.notEqual(
      registry,
      parent.registry,
      "V10_REGISTRY_REQUIRED"
    );

    git("merge-base", "--is-ancestor", parent.protocol, protocol);
  }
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
    ...Array.from({ length: 10 }, (_, i) => [
      `fixtures/ablation-3d/v${i + 1}/registry.json`,
      `fixtures/ablation-3d/v${i + 1}/registry.sha256`,
    ]).flat(),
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

export class TruncationLedger {
  private readonly entries = new Map<string, {
    outputChars: number;
    estTokens: number;
  }>();

  record(
    hash: string,
    prompt: string,
    rawText: string
  ): void {
    assert(!this.entries.has(hash), "V10_DUPLICATE_TRUNCATION");

    this.entries.set(hash, {
      outputChars: [...rawText].length,
      estTokens:
        Math.ceil(Buffer.byteLength(prompt, "utf8") / 3) +
        Math.ceil(Buffer.byteLength(rawText, "utf8") / 3),
    });
  }

  restoreAccounting(results: Result[]): string[] {
    const seen = new Set<string>();

    for (const result of results) {
      for (const [i, call] of result.calls.entries()) {
        const real = this.entries.get(call.hash);

        if (!real) continue;

        assert(
          result.arm === "E" &&
          i === 1 &&
          result.drafts[i] === null &&
          !seen.has(call.hash),
          "V10_TRUNCATION_BINDING"
        );

        call.outputChars = real.outputChars;
        call.estTokens = real.estTokens;
        seen.add(call.hash);
      }
    }

    assert.equal(
      seen.size,
      this.entries.size,
      "V10_TRUNCATION_UNACCOUNTED"
    );

    return [...seen].sort();
  }
}

export function candidateForPlay(
  q: Parameters<Ask>[0],

  rawText: string,

  audit: Audit,

  ledger: TruncationLedger
): string {
  verifyExecution(
    q,
    rawText,
    audit
  );

  if (audit.finish !== "max_tokens") {
    return rawText;
  }

  assert(
    q.providerId === "claude" &&
    /^vb3d-[FRS]0[1-8]-E-blind$/.test(q.purpose),
    "V10_INVALIDATED_SCOPE"
  );

  assert(
    audit.cli &&
    (
      audit.cli.cliTurns > 1 ||
      audit.cli.terminal === "max_tokens"
    ),
    "V10_INVALIDATED_EVIDENCE"
  );

  if (audit.telemetry.zeroTextTruncations === 1) {
    assert.equal(
      rawText,
      "",
      "V10_ZERO_TEXT_CACHE_DRIFT"
    );
  }

  ledger.record(
    audit.hash,
    q.prompt,
    rawText
  );

  // 包括首轮已经恰好构成合法 JSON 的情况。
  // 预算按真实首轮正文恢复，仲裁始终收到失效草稿。
  return "";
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
    codex: emptyTelemetry(),
    claude: emptyTelemetry(),
  };

  const truncations = new TruncationLedger();

  const timingPeaks = emptyTimingPeaks();

  const transport = emptyTransport();
  const claudeTurns = emptyClaudeTurns();
  const claudeOutput =
    emptyClaudeOutputTotals();

  const usage = {
    codex: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    claude: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  };

  let stopped = false;

  const rec = join(dir, "records");
  const meta = join(dir, "audit");

  const ask = async (
    q: Parameters<Ask>[0],
    signalStop: (reason: unknown) => void
  ): Promise<string> => {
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

    const failFast = (e: unknown): void => {
      if (!stopped) {
        stopped = true;

        console.error(JSON.stringify({
          event: "REQUEST_FAILURE",
          provider: p,
          requestHash: h,
          code: publicErrorCode(e),
          persistedCalls: counts.live,

          ...(e instanceof CliTimeoutError
            ? {
                timing: e.timing,

                wallTimeoutMs: TIMEOUT_MS,

                idleTimeoutMs:
                  TRANSPORT_POLICY.idleTimeoutMs[p],

                timeoutRetryPolicy: "forbidden",
              }
            : {}),
        }));
      }

      signalStop(e);
    };

    try {
      const call = await callLlm(q, {
        mode,

        cacheDir: rec,

        timeoutMs: GATEWAY_TIMEOUT_MS,

        providerImpl: mode === "live"
          ? strictProvider(
              a => put(ap, a),
              () => stopped,
              failFast
            )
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

      const candidate = candidateForPlay(
        q,
        r.rawText,
        audit,
        truncations
      );

      if (p === "claude") {
        assert(
          audit.cli,
          "V10_CLAUDE_CLI_MISSING"
        );

        mergeClaudeTurns(
          claudeTurns,

          audit.cli,

          audit.usage
        );

        mergeClaudeOutput(
          claudeOutput,

          audit.usage.output,

          audit.claudeOutput,

          audit.cli.cliTurns
        );
      }

      mergeTiming(
        timingPeaks,
        p,
        audit.timing
      );

      mergeTransport(
        transport,
        p,
        audit.retries
      );

      for (const k of TELEMETRY_FIELDS) {
        telemetry[p][k] += audit.telemetry[k];

        assert(
          Number.isSafeInteger(telemetry[p][k]) &&
          telemetry[p][k] >= 0,
          "V10_TELEMETRY_OVERFLOW"
        );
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
        const t = audit.telemetry;

        console.log(JSON.stringify({
          completedCalls: counts.live,
          plannedCalls: 336,

          provider: p,
          reasoningEffort: cfg.effort,
          latencyMs: r.latencyMs,
          processElapsedMs:
            audit.timing.elapsedMs,

          maxSilenceMs:
            audit.timing.maxSilenceMs,

          lastSilenceMs:
            audit.timing.lastSilenceMs,

          stdoutBytes:
            audit.timing.stdoutBytes,

          stdoutChunks:
            audit.timing.stdoutChunks,
          finish: audit.finish,
          ...(audit.claudeOutput
            ? {
                usageOutputTokens:
                  audit.claudeOutput
                    .usageOutputTokens,

                modelUsageOutputTokens:
                  audit.claudeOutput
                    .modelUsageOutputTokens,

                outputDeltaTokens:
                  audit.claudeOutput
                    .deltaTokens,
              }
            : {}),
          exitCode: audit.exitCode,

          ...(audit.cli
            ? {
                cliTurns:
                  audit.cli.cliTurns,

                cliTerminal:
                  audit.cli.terminal,

                cliStopReason:
                  audit.cli.stopReason,

                cliIsError:
                  audit.cli.isError,

                firstTurnTextBlocks:
                  audit.cli.turns[0]!.textBlocks,

                firstTurnBytes:
                  audit.cli.turns[0]!.utf8Bytes,

                discardedContinuationBytes:
                  audit.cli.turns
                    .slice(1)
                    .reduce(
                      (n, turn) =>
                        n + turn.utf8Bytes,
                      0
                    ),
              }
            : {}),
          transportRetries: audit.transportRetries,
          recoveryProfiles:
            audit.retries.map(r =>
              r.reason ===
                "SPAWN_RESOURCE_UNAVAILABLE"
                ? "spawn"
                : r.profile
            ),

          discardedModelOutputTokens:
            audit.retries.reduce(
              (sum, r) =>
                sum + (
                  r.reason ===
                    "SPAWN_RESOURCE_UNAVAILABLE"
                    ? 0
                    : r.discardedModelOutputTokens ??
                      0
                ),

              0
            ),

          discardedModelUnreportedAttempts:
            audit.retries.filter(r =>
              r.reason !==
                "SPAWN_RESOURCE_UNAVAILABLE" &&

              r.discardedModelOutputTokens === null
            ).length,

          discardedStartLikeTokens:
            audit.retries.reduce(
              (sum, r) =>
                sum + (
                  r.reason ===
                    "SPAWN_RESOURCE_UNAVAILABLE"
                    ? 0
                    : r.discardedOutputTokens -
                      r.discardedReasoningTokens
                ),

              0
            ),
          streamLostRetries:
            audit.retries.filter(
              r => r.reason ===
                "CLAUDE_TRANSPORT_STREAM_LOST"
            ).length,

          discardedOutputTokens:
            audit.retries.reduce(
              (sum, r) =>
                sum + (
                  r.reason ===
                    "SPAWN_RESOURCE_UNAVAILABLE"
                    ? 0
                    : r.discardedOutputTokens
                ),
              0
            ),

          ...(p === "codex"
            ? {
                noticeErrors: t.noticeErrors,
                noticeWarnings: t.noticeWarnings,
                retryHintEvents: t.apiRetry,
                streamUpdateEvents:
                  codexStreamUpdates(t),
              }
            : {
                internalRetryEvents: t.apiRetry,
                thinkingEvents: t.thinking,
                zeroTextTruncations:
                  t.zeroTextTruncations,
              }),
        }));
      }

      return candidate;
    } catch (e) {
      failFast(e);
      throw e;
    }
  };

  const jobs = schedule(cs)
    .map(j => ({
      ...j,
      order: hash(`vb3d|${j.c.id}|${j.arm}|${j.s}`),
    }))
    .sort((a, b) => a.order < b.order ? -1 : 1);

  const zs = await dispatch(
    jobs,
    n,
    ask,
    ({ c, arm, s }, scheduledAsk) =>
      play(c.id, c.x, arm, s, scheduledAsk),
    () => {
      stopped = true;
    }
  );

  const truncatedHashes = truncations.restoreAccounting(zs);

  assertClaudeTurnTotals(
    claudeTurns,
    72
  );

  assertClaudeOutputTotals(
    claudeOutput,

    72,

    usage.claude.output
  );

  const singles =
    claudeTurns.singleEnd +
    claudeTurns.singleLimit;

  assert(
    claudeOutput.singleGapRequests <=
      singles &&

    claudeOutput.multiGapRequests <=
      72 - singles,

    "V10_OUTPUT_TURN_SCOPE"
  );

  assert.equal(
    claudeTurns.invalidated,
    truncatedHashes.length,
    "V10_INVALIDATED_LEDGER_DRIFT"
  );

  assert(
    claudeTurns.multiTurnOutputTokens <=
      usage.claude.output &&
    claudeTurns.multiTurnReasoningTokens <=
      usage.claude.reasoning,
    "V10_MULTITURN_USAGE"
  );

  assertTransportTotals(transport);

  assert.equal(
    transport.discardedOutputTokens -
      transport.discardedReasoningTokens,

    transport.discardedStartLikeTokens,

    "V10_DISCARDED_PRIMARY_ACCOUNTING"
  );

  assert.equal(
    transport.discardedModelOutputTokens -
      (
        transport.discardedOutputTokens -
        transport.discardedUnpairedOutputTokens
      ),

    transport.discardedModelDeltaTokens,

    "V10_DISCARDED_SECONDARY_ACCOUNTING"
  );

  for (const n of [
    usage.claude.input +
      transport.discardedInputTokens,

    usage.claude.output +
      transport.discardedOutputTokens,

    usage.claude.reasoning +
      transport.discardedReasoningTokens,

    usage.claude.cacheRead +
      transport.discardedCacheReadTokens,

    usage.claude.cacheWrite +
      transport.discardedCacheWriteTokens,

    claudeOutput.modelUsageOutputTokens +
      transport.discardedModelOutputTokens,
  ]) {
    assert(
      Number.isSafeInteger(n) &&
      n >= 0,

      "V10_COMBINED_USAGE_OVERFLOW"
    );
  }

  assert(
    transport.retries <=
      336 * TRANSPORT_POLICY.retryDelaysMs.length,
    "TRANSPORT_RETRY_BOUND"
  );

  validate(cs, zs);

  assert.deepEqual(counts, {
    codex: 264,
    claude: 72,
    live: mode === "live" ? 336 : 0,
    hits: mode === "replay" ? 336 : 0,
  });

  assert.equal(Object.keys(files).length, 672);

  assert(
    telemetry.codex.thinking === 0 &&
    telemetry.codex.rateLimit === 0 &&
    telemetry.codex.zeroTextTruncations === 0,
    "V10_CODEX_TELEMETRY_SCOPE"
  );

  assert(
    telemetry.claude.noticeErrors === 0 &&
    telemetry.claude.noticeWarnings === 0,
    "V10_CLAUDE_TELEMETRY_SCOPE"
  );

  assert(
    telemetry.claude.zeroTextTruncations <=
      truncatedHashes.length &&
    truncatedHashes.length <= 72,
    "V10_TRUNCATION_TOTAL"
  );

  codexStreamUpdates(telemetry.codex);

  for (const p of ["codex", "claude"] as const) {
    const peak = timingPeaks[p];

    assert(peak.elapsedMs < TIMEOUT_MS, "V10_TIMING_PEAK_WALL");

    assert(
      peak.maxSilenceMs <
        TRANSPORT_POLICY.idleTimeoutMs[p],
      "V10_TIMING_PEAK_IDLE"
    );
  }

  return {
    zs,
    files,
    counts,
    telemetry,
    usage,
    transport,
    truncatedHashes,
    timingPeaks,
    claudeTurns,
    claudeOutput,
  };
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
      batch: "v10",

      parentAbortedRuns:
        PARENTS.map(p => p.runId),

      parentRegistries:
        PARENTS.map(p => p.registry),

      reasoningEffort: EFFORT,

      transportPolicy: TRANSPORT_POLICY,

      timeoutMs: TIMEOUT_MS,

      idleTimeoutMs:
        TRANSPORT_POLICY.idleTimeoutMs,

      gatewayTimeoutMs: GATEWAY_TIMEOUT_MS,

      runId,
      registry,
      protocol,

      concurrency: n,

      startedAt: new Date().toISOString(),
    });
    console.log(JSON.stringify({ runId, registry, protocol, plannedCalls: 336 }));
  }

  const begin = regular(start);

  const info = JSON.parse(begin.toString("utf8"));

  assert(
    info.registry === registry &&
    info.protocol === protocol &&
    info.version === 1 &&
    typeof info.runId === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
      .test(info.runId),
    "V10_START_IDENTITY"
  );

  const parentRuns: string[] =
    PARENTS.map(p => p.runId);

  const parentRegistries: string[] =
    PARENTS.map(p => p.registry);

  assert(
    info.batch === "v10" &&
    !parentRuns.includes(info.runId) &&
    !parentRegistries.includes(registry) &&
    info.timeoutMs === TIMEOUT_MS &&
    info.gatewayTimeoutMs === GATEWAY_TIMEOUT_MS &&
    Number.isInteger(info.concurrency) &&
    info.concurrency >= 1 &&
    info.concurrency <= TRANSPORT_POLICY.globalLimit &&
    Number.isFinite(Date.parse(info.startedAt)),
    "BATCH_LINEAGE_MISMATCH"
  );

  assert.deepEqual(
    info.idleTimeoutMs,
    TRANSPORT_POLICY.idleTimeoutMs,
    "V10_IDLE_TIMEOUT_DRIFT"
  );

  assert.deepEqual(
    info.parentAbortedRuns,
    parentRuns,
    "BATCH_PARENT_RUNS"
  );

  assert.deepEqual(
    info.parentRegistries,
    parentRegistries,
    "BATCH_PARENT_REGISTRIES"
  );

  assert.deepEqual(
    info.transportPolicy,
    TRANSPORT_POLICY,
    "TRANSPORT_POLICY_DRIFT"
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
    assert.deepEqual(
      check.transport,
      first.transport,
      "LIVE_REPLAY_TRANSPORT_DRIFT"
    );
    assert.deepEqual(
      check.truncatedHashes,
      first.truncatedHashes,
      "LIVE_REPLAY_TRUNCATION_DRIFT"
    );
    assert.deepEqual(
      check.timingPeaks,
      first.timingPeaks,
      "LIVE_REPLAY_TIMING_DRIFT"
    );
    assert.deepEqual(
      check.claudeTurns,
      first.claudeTurns,
      "LIVE_REPLAY_CLAUDE_TURNS_DRIFT"
    );
    assert.deepEqual(
      check.claudeOutput,

      first.claudeOutput,

      "LIVE_REPLAY_CLAUDE_OUTPUT_DRIFT"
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
      batch: "v10",

      effort: EFFORT,

      timeoutMs: TIMEOUT_MS,

      idleTimeoutMs:
        TRANSPORT_POLICY.idleTimeoutMs,

      gatewayTimeoutMs: GATEWAY_TIMEOUT_MS,

      timingPeaks: first.timingPeaks,

      telemetry: first.telemetry,
      usage: first.usage,
      transport: first.transport,
      claudeTurns: first.claudeTurns,
      claudeOutput: first.claudeOutput,

      truncatedHashes: first.truncatedHashes,

      claudeLimit: TRANSPORT_POLICY.claudeLimit,
      logicalRequests: 336,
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
    batch: "v10",
    runId: info.runId,
    ...first.counts,
    effort: EFFORT,
    timeoutMs: TIMEOUT_MS,
    idleTimeoutMs:
      TRANSPORT_POLICY.idleTimeoutMs,

    gatewayTimeoutMs: GATEWAY_TIMEOUT_MS,

    timingPeaks: first.timingPeaks,
    telemetry: first.telemetry,
    usage: first.usage,
    transport: first.transport,
    claudeTurns: first.claudeTurns,
    claudeOutput: first.claudeOutput,
    logicalRequests: 336,
    outerAttempts: 336 + first.transport.retries,
    streamAffectedRequests:
      first.transport.streamAffectedRequests,

    interruptedStartRetries:
      first.transport.interruptedStartRetries,

    discardedStartLikeTokens:
      first.transport.discardedStartLikeTokens,

    discardedModelOutputTokens:
      first.transport.discardedModelOutputTokens,

    discardedModelDeltaTokens:
      first.transport.discardedModelDeltaTokens,

    discardedModelReportedAttempts:
      first.transport.discardedModelReportedAttempts,

    discardedModelUnreportedAttempts:
      first.transport.discardedModelUnreportedAttempts,

    discardedThinkingEvents:
      first.transport.discardedThinkingEvents,

    discardedOutputTokens:
      first.transport.discardedOutputTokens,

    discardedReasoningTokens:
      first.transport.discardedReasoningTokens,

    discardedAttemptMs:
      first.transport.discardedAttemptMs,

    resumeCount: 0,
    invalidatedClaudeCandidates:
      first.claudeTurns.invalidated,

    additionalClaudeCliTurns:
      first.claudeTurns.extraTurns,

    normalizedTruncationEntries:
      first.truncatedHashes.length,

    confirmedOutputLimitTerminals:
      first.claudeTurns.singleLimit +
      first.claudeTurns.continuedLimit +
      first.claudeTurns.outputExhausted,
    zeroTextClaudeCandidates:
      first.telemetry.claude.zeroTextTruncations,

    codexNoticeErrors:
      first.telemetry.codex.noticeErrors,

    codexNoticeWarnings:
      first.telemetry.codex.noticeWarnings,

    codexRetryHintEvents:
      first.telemetry.codex.apiRetry,

    codexStreamUpdates:
      codexStreamUpdates(first.telemetry.codex),
    seal,
    reportSha256: hash(md + "\n"),
    budgetMet: study.budget.filter(x => x.met).length,
    budgetPairs: 24,
  }));
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main().catch(e => {
    console.error(JSON.stringify({
      verified: false,
      batch: "v10",
      code: publicErrorCode(e),
    }));

    process.exitCode = 1;
  });
}

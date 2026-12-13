import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, lstatSync, realpathSync } from "node:fs";
import { resolve, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = fileURLToPath(
    new URL("../../../", import.meta.url)
  ),
  cache = resolve(repo, "fixtures/ablation-3d-llm-cache/v6"),
  hash = (b: Uint8Array | string) =>
    createHash("sha256").update(b).digest("hex");

export type Block = {
  clusters: number;
  seed: number;
  replicates: number;
  report: Record<string, unknown>;
};

type Cost = {
  promptChars: number;
  outputChars: number;
  estTokens: number;
};

export const TELEMETRY_FIELDS = Object.freeze([
  "apiRetry",
  "noticeErrors",
  "noticeWarnings",
  "otherSystem",
  "rateLimit",
  "thinking",
  "zeroTextTruncations",
] as const);

export type TelemetryCounts = Record<
  (typeof TELEMETRY_FIELDS)[number],
  number
>;

export function emptyTelemetry(): TelemetryCounts {
  return {
    thinking: 0,
    rateLimit: 0,
    apiRetry: 0,
    otherSystem: 0,
    noticeErrors: 0,
    noticeWarnings: 0,
    zeroTextTruncations: 0,
  };
}

/**
 * Codex 的 apiRetry 是通知中具有重连语义的子集。
 * otherSystem 包含非重连通知和 item.updated。
 */
export function codexStreamUpdates(
  t: TelemetryCounts
): number {
  const notices = t.noticeErrors + t.noticeWarnings;
  const ordinary = notices - t.apiRetry;

  assert(
    Number.isSafeInteger(notices) &&
    ordinary >= 0 &&
    t.otherSystem >= ordinary,
    "V5_CODEX_NOTICE_ACCOUNTING"
  );

  return t.otherSystem - ordinary;
}

export function assertTelemetryRow(
  provider: "codex" | "claude",
  t: TelemetryCounts,
  finish: string,
  responseSha256: string
): void {
  assert(
    t &&
    typeof t === "object" &&
    !Array.isArray(t) &&
    Object.keys(t).sort().join(",") ===
      TELEMETRY_FIELDS.join(",") &&
    TELEMETRY_FIELDS.every(k =>
      Number.isSafeInteger(t[k]) && t[k] >= 0
    ),
    "V5_TELEMETRY_INVALID"
  );

  if (provider === "codex") {
    assert(
      t.thinking === 0 &&
      t.rateLimit === 0 &&
      t.zeroTextTruncations === 0 &&
      finish === "turn_completed",
      "CODEX_TELEMETRY_BINDING"
    );

    codexStreamUpdates(t);

    return;
  }

  assert(
    t.noticeErrors === 0 &&
    t.noticeWarnings === 0 &&
    t.zeroTextTruncations <= 1,
    "CLAUDE_TELEMETRY_BINDING"
  );

  assert(
    finish === "end_turn" ||
    finish === "max_tokens",
    "CLAUDE_FINISH"
  );

  if (t.zeroTextTruncations === 1) {
    assert(
      finish === "max_tokens" &&
      responseSha256 === hash(""),
      "CLAUDE_ZERO_TEXT_BINDING"
    );
  }
}

export type Provider3D = "codex" | "claude";

/**
 * 历史 v5 策略原样保留，用于验证历史 start.json。
 */
export const V5_TRANSPORT_POLICY = Object.freeze({
  version: 5,

  globalLimit: 4,
  claudeLimit: 2,

  retryDelaysMs: Object.freeze([5000, 15000]),

  claudeSessionPersistence: false,

  timeoutMs: 1_800_000,

  maxTokensPolicy: "invalidate_without_resampling",
  continuationPolicy: "reject",

  claudeNoTextPolicy: "max_tokens_only",

  codexDisabledFeatures: Object.freeze([
    "shell_tool",
    "multi_agent",
  ] as const),

  codexReconnectPolicy: "successful_turn_only",
  codexNoticePolicy: "structured_on_success",

  codexOuterRetryPolicy:
    "pre_spawn_resource_failure_only",
} as const);

export const V6_TRANSPORT_POLICY = Object.freeze({
  ...V5_TRANSPORT_POLICY,

  version: 6,

  // 每个独立 CLI 进程的不可延长总时限。
  timeoutMs: 7_200_000,

  // 从启动到首个 stdout 字节、相邻 stdout 数据块、
  // 最后一个 stdout 字节到 close 均受此限制。
  idleTimeoutMs: Object.freeze({
    codex: 1_200_000,
    claude: 1_800_000,
  }),

  // 覆盖最多三个外层尝试以及退避和清理开销。
  gatewayTimeoutMs: 21_900_000,

  maxStdoutBytes: 16 * 1024 * 1024,

  terminationGraceMs: 15_000,
  killTimeoutMs: 10_000,

  timeoutPolicy: "wall_and_stdout_idle",
  timeoutRetryPolicy: "forbidden",

  clock: "monotonic_ms",
  idleRefresh: "nonempty_stdout_bytes",
} as const);

export interface CliTiming {
  elapsedMs: number;
  maxSilenceMs: number;
  lastSilenceMs: number;
  stdoutBytes: number;
  stdoutChunks: number;
}

export interface TimingAudit {
  timeoutMs: number;
  idleTimeoutMs: number;
  gatewayTimeoutMs: number;
  timing: CliTiming;
}

export function assertTimingAudit(
  provider: Provider3D,
  a: TimingAudit
): void {
  const policy = V6_TRANSPORT_POLICY;

  assert(
    a.timeoutMs === policy.timeoutMs &&
    a.idleTimeoutMs === policy.idleTimeoutMs[provider] &&
    a.gatewayTimeoutMs === policy.gatewayTimeoutMs,
    "V6_TIMEOUT_POLICY_BINDING"
  );

  const t = a.timing;

  assert(
    t &&
    typeof t === "object" &&
    !Array.isArray(t),
    "V6_TIMING_MISSING"
  );

  assert.deepEqual(
    Object.keys(t).sort(),
    [
      "elapsedMs",
      "lastSilenceMs",
      "maxSilenceMs",
      "stdoutBytes",
      "stdoutChunks",
    ],
    "V6_TIMING_FIELDS"
  );

  assert(
    Object.values(t).every(n =>
      Number.isSafeInteger(n) && n >= 0
    ),
    "V6_TIMING_VALUES"
  );

  assert(
    t.elapsedMs < a.timeoutMs &&
    t.maxSilenceMs < a.idleTimeoutMs &&
    t.lastSilenceMs <= t.maxSilenceMs &&
    t.maxSilenceMs <= t.elapsedMs,
    "V6_TIMING_DEADLINE"
  );

  assert(
    t.stdoutChunks >= 1 &&
    t.stdoutBytes >= t.stdoutChunks &&
    t.stdoutBytes <= policy.maxStdoutBytes,
    "V6_TIMING_STDOUT"
  );
}

export function emptyTimingPeaks() {
  return {
    codex: {
      elapsedMs: 0,
      maxSilenceMs: 0,
    },
    claude: {
      elapsedMs: 0,
      maxSilenceMs: 0,
    },
  };
}

export type TimingPeaks =
  ReturnType<typeof emptyTimingPeaks>;

export function mergeTiming(
  peaks: TimingPeaks,
  provider: Provider3D,
  timing: CliTiming
): void {
  const p = peaks[provider];

  p.elapsedMs = Math.max(
    p.elapsedMs,
    timing.elapsedMs
  );

  p.maxSilenceMs = Math.max(
    p.maxSilenceMs,
    timing.maxSilenceMs
  );
}

export interface RecordingV6 {
  batch: "v6";

  effort: {
    codex: "ultra";
    claude: "max";
  };

  timeoutMs: number;
  idleTimeoutMs: Record<Provider3D, number>;
  gatewayTimeoutMs: number;

  claudeLimit: number;
  logicalRequests: number;

  timingPeaks: TimingPeaks;

  telemetry: Record<
    Provider3D,
    TelemetryCounts
  >;

  transport: {
    retries: number;
    retryApiEvents: number;
    codexRetries: number;
    claudeRetries: number;
  };

  truncatedHashes: string[];

  usage: Record<
    Provider3D,
    Record<
      "input" | "output" | "reasoning" |
      "cacheRead" | "cacheWrite",
      number
    >
  >;
}

export type Study = {
  version: 1;
  recording?: RecordingV6;
  protocol: string;
  registry: string;
  files: Record<string, string>;
  full: Block;
  rules: Block;
  hard: Block;
  budget: { id: string; s: number; E: Cost; D_self: Cost; met: boolean }[];
};

export function regular(p: string) {
  const s = lstatSync(p);
  assert(
    s.isFile() && s.nlink === 1 && !s.isSymbolicLink() && realpathSync(p) === resolve(p),
    "UNSAFE_ARTIFACT"
  );
  return readFileSync(p);
}

export function inventory(dir: string) {
  const out: Record<string, string> = {};
  function walk(p: string) {
    assert(
      lstatSync(p).isDirectory() && !lstatSync(p).isSymbolicLink() && realpathSync(p) === resolve(p),
      "UNSAFE_DIRECTORY"
    );
    const names = readdirSync(p).sort();
    assert(names.length, "EMPTY_DIRECTORY");
    for (const n of names) {
      assert(/^[A-Za-z0-9_.-]+$/.test(n));
      const f = join(p, n), k = relative(dir, f).replaceAll("\\", "/");
      if (lstatSync(f).isDirectory()) walk(f);
      else if (k !== "index.json") {
        assert(k.endsWith(".json"));
        out[k] = hash(regular(f));
      }
    }
  }
  walk(dir);
  return out;
}

export function verifyRecordedTelemetry(
  dir: string,
  files: Record<string, string>,
  rec: RecordingV6
): void {
  const timingPeaks = emptyTimingPeaks();

  const total = {
    codex: emptyTelemetry(),
    claude: emptyTelemetry(),
  };

  const usageFields = [
    "cacheRead",
    "cacheWrite",
    "input",
    "output",
    "reasoning",
  ] as const;

  const usage = {
    codex: {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
    claude: {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
  };

  const counts = {
    codex: 0,
    claude: 0,
  };

  const records = new Map<string, string>();
  const audited = new Set<string>();
  const truncated: string[] = [];

  let retries = 0;
  let retryApiEvents = 0;
  let codexRetries = 0;
  let claudeRetries = 0;

  for (const path of Object.keys(files)) {
    if (!path.startsWith("records/")) continue;

    const match =
      /^records\/vb3d-[FRS]0[1-8]-(?:(?:B|D|E)-p1|D_self-(?:p1|review)|E-blind)\/([a-f0-9]{64})\.json$/
        .exec(path);

    assert(match, "PUBLISHED_RECORD_PATH");

    const h = match[1]!;

    assert(!records.has(h), "PUBLISHED_DUPLICATE_RECORD");

    records.set(h, path);
  }

  assert.equal(
    records.size,
    336,
    "PUBLISHED_RECORD_COUNT"
  );

  for (const path of Object.keys(files).sort()) {
    const match =
      /^audit\/([a-f0-9]{64})\.json$/.exec(path);

    if (!match) continue;

    const h = match[1]!;

    assert(!audited.has(h), "PUBLISHED_DUPLICATE_AUDIT");

    audited.add(h);

    const recordPath = records.get(h);

    assert(recordPath, "PUBLISHED_ORPHAN_AUDIT");

    const raw = regular(join(dir, path));

    assert.equal(
      hash(raw),
      files[path],
      "PUBLISHED_AUDIT_DIGEST"
    );

    const a = JSON.parse(raw.toString("utf8"));

    assert.equal(a.hash, h);
    assert.equal(a.exitCode, 0);
    assert.equal(a.toolEvents, 0);
    assert.equal(a.timeoutMs, rec.timeoutMs);

    assert(
      a.model === "gpt-6.3-astra" ||
      a.model === "claude-opus-5-5",
      "PUBLISHED_MODEL"
    );

    const p = a.model === "gpt-6.3-astra"
      ? "codex"
      : "claude";

    assertTimingAudit(p, a);

    mergeTiming(
      timingPeaks,
      p,
      a.timing
    );

    assert.equal(
      a.reasoningEffort,
      rec.effort[p],
      "PUBLISHED_EFFORT"
    );

    assert.equal(
      a.effortSource,
      "explicit_cli_argument_not_echoed",
      "PUBLISHED_EFFORT_SOURCE"
    );

    assert(
      typeof a.argvSha256 === "string" &&
      /^[a-f0-9]{64}$/.test(a.argvSha256),
      "PUBLISHED_ARGV_DIGEST"
    );

    const rb = regular(join(dir, recordPath));

    assert.equal(
      hash(rb),
      files[recordPath],
      "PUBLISHED_RECORD_DIGEST"
    );

    const r = JSON.parse(rb.toString("utf8"));

    assert(
      r.schemaVersion === 1 &&
      r.requestHash === h &&
      r.providerId === p &&
      r.requestedModel === a.model &&
      r.actualModel === a.model &&
      typeof r.rawText === "string" &&
      hash(r.rawText) === a.responseSha256 &&
      r.purpose === recordPath.split("/")[1],
      "PUBLISHED_RESPONSE_BINDING"
    );

    assert.deepEqual(
      r.params,
      { reasoningEffort: rec.effort[p] },
      "PUBLISHED_REQUEST_EFFORT"
    );

    assert.equal(
      p === "claude",
      /^vb3d-[FRS]0[1-8]-E-blind$/.test(r.purpose),
      "PUBLISHED_PROVIDER_STAGE"
    );

    assertTelemetryRow(
      p,
      a.telemetry,
      a.finish,
      a.responseSha256
    );

    for (const k of TELEMETRY_FIELDS) {
      total[p][k] += a.telemetry[k];

      assert(
        Number.isSafeInteger(total[p][k]),
        "PUBLISHED_TELEMETRY_OVERFLOW"
      );
    }

    assert.deepEqual(
      Object.keys(a.usage ?? {}).sort(),
      [...usageFields],
      "PUBLISHED_USAGE_FIELDS"
    );

    for (const k of usageFields) {
      const n = a.usage[k];

      assert(
        Number.isSafeInteger(n) && n >= 0,
        "PUBLISHED_USAGE_INVALID"
      );

      usage[p][k] += n;

      assert(
        Number.isSafeInteger(usage[p][k]),
        "PUBLISHED_USAGE_OVERFLOW"
      );
    }

    assert(
      Array.isArray(a.retries) &&
      a.retries.length <= 2 &&
      a.transportRetries === a.retries.length,
      "PUBLISHED_RETRY_SCHEMA"
    );

    for (const [i, item] of a.retries.entries()) {
      assert.equal(
        item.delayMs,
        [5000, 15000][i],
        "PUBLISHED_RETRY_DELAY"
      );

      assert(
        Number.isSafeInteger(item.internalApiRetries) &&
        item.internalApiRetries >= 0,
        "PUBLISHED_RETRY_COUNTER"
      );

      assert(
        item.reason === "SPAWN_RESOURCE_UNAVAILABLE" ||
        (
          p === "claude" &&
          ["CLAUDE_PREGEN_429", "CLAUDE_PREGEN_529"]
            .includes(item.reason)
        ),
        "PUBLISHED_RETRY_REASON"
      );

      if (item.reason === "SPAWN_RESOURCE_UNAVAILABLE") {
        assert.equal(item.internalApiRetries, 0);
      }

      retryApiEvents += item.internalApiRetries;

      assert(
        Number.isSafeInteger(retryApiEvents),
        "PUBLISHED_RETRY_OVERFLOW"
      );
    }

    retries += a.transportRetries;

    if (p === "codex") {
      assert.equal(
        a.identity,
        "explicit_cli_model_not_echoed"
      );

      codexRetries += a.transportRetries;
    } else {
      assert.equal(
        a.identity,
        "init_assistant_modelUsage"
      );

      if (a.finish === "max_tokens") {
        truncated.push(h);
      }

      if (a.telemetry.zeroTextTruncations === 1) {
        assert.equal(
          r.rawText,
          "",
          "PUBLISHED_ZERO_TEXT_RESPONSE"
        );
      }

      claudeRetries += a.transportRetries;
    }

    counts[p]++;
  }

  assert.equal(audited.size, records.size);

  assert.deepEqual(
    counts,
    { codex: 264, claude: 72 },
    "PUBLISHED_PROVIDER_COUNTS"
  );

  assert.deepEqual(
    total,
    rec.telemetry,
    "PUBLISHED_TELEMETRY_DRIFT"
  );

  assert.deepEqual(
    usage,
    rec.usage,
    "PUBLISHED_USAGE_DRIFT"
  );

  assert.deepEqual(
    {
      retries,
      retryApiEvents,
      codexRetries,
      claudeRetries,
    },
    rec.transport,
    "PUBLISHED_TRANSPORT_DRIFT"
  );

  assert.deepEqual(
    truncated.sort(),
    rec.truncatedHashes,
    "PUBLISHED_TRUNCATION_SET"
  );

  assert(
    total.claude.zeroTextTruncations <= truncated.length,
    "PUBLISHED_ZERO_TEXT_COUNT"
  );

  assert.deepEqual(
    timingPeaks,
    rec.timingPeaks,
    "PUBLISHED_TIMING_DRIFT"
  );

  assert.deepEqual(
    rec.idleTimeoutMs,
    V6_TRANSPORT_POLICY.idleTimeoutMs,
    "PUBLISHED_IDLE_POLICY"
  );

  assert.equal(
    rec.gatewayTimeoutMs,
    V6_TRANSPORT_POLICY.gatewayTimeoutMs,
    "PUBLISHED_GATEWAY_TIMEOUT"
  );

  codexStreamUpdates(total.codex);
}

export function published(pin = process.env.VB3D_CACHE_SHA256, dir = cache): Study | null {
  const lock = dir + ".sha256";
  if (!existsSync(lock) && !existsSync(dir) && !pin) return null;
  const expected =
    pin ??
    execFileSync("git", ["--no-replace-objects", "show", "HEAD:fixtures/ablation-3d-llm-cache/v6.sha256"], {
      cwd: repo,
      windowsHide: true,
      encoding: "utf8",
    }).trim();
  assert(/^[a-f0-9]{64}$/.test(expected), "EXTERNAL_CACHE_PIN_REQUIRED");
  assert.equal(regular(lock).toString("utf8"), expected + "\n", "SEAL_DRIFT");
  const b = regular(join(dir, "index.json"));
  assert.equal(hash(b), expected, "INDEX_DRIFT");
  const s = JSON.parse(b.toString("utf8")) as Study;
  assert(
    s.version === 1 &&
      s.full.clusters === 24 &&
      s.rules.clusters === 24 &&
      s.hard.clusters === 8 &&
      s.budget.length === 24 &&
      [s.full, s.rules, s.hard].every(x => x.replicates === 100000 && x.seed === 0x3d202612),
    "RESULT_SCHEMA"
  );
  assert.deepEqual(inventory(dir), s.files, "CACHE_FILE_DRIFT");
  assert.equal(Object.keys(s.files).length, 674, "CACHE_FILE_COUNT");

  const rec = s.recording;

  assert(
    rec &&
    rec.batch === "v6" &&
    rec.timeoutMs === V6_TRANSPORT_POLICY.timeoutMs &&
    rec.gatewayTimeoutMs ===
      V6_TRANSPORT_POLICY.gatewayTimeoutMs &&
    rec.claudeLimit === V6_TRANSPORT_POLICY.claudeLimit &&
    rec.logicalRequests === 336,
    "V6_RECORDING_REQUIRED"
  );

  assert.deepEqual(
    rec.effort,
    { codex: "ultra", claude: "max" },
    "V6_EFFORT_REQUIRED"
  );

  assert.deepEqual(
    rec.idleTimeoutMs,
    V6_TRANSPORT_POLICY.idleTimeoutMs,
    "V6_IDLE_POLICY_REQUIRED"
  );

  const start = JSON.parse(
    regular(join(dir, "start.json")).toString("utf8")
  );

  const parentRuns = [
    "f3736047-8eb7-46cb-b97a-6b52aa8b8359",
    "d8c269f4-511f-4b71-97ca-38d88dd73410",
    "4c361507-7186-4404-974b-2137e2183c2c",
    "6f8e01c9-5deb-40b2-b08b-baa0c0f28c09",
    "914d734f-f45f-4aea-ac7c-fd63f52a815c",
  ];

  const parentRegistries = [
    "a0d1d315454aad0054539066c4bcfc285a5ab8710458346da08702237266205f",
    "731934e8b2952428b83f8f9848adcd16833766ef803a1c5ea4338f22ec761ad1",
    "2a95e900df7d33c004fe8bd7cfa4e473d3288e489c73feac508933f773999744",
    "128725baa3f04f5c5dde2eb84fc1b8be319472f05bae664abd381a142f033433",
    "90e95995ed0adac703a07c46f8c4d743c5e5664c446e2310187552332bf11888",
  ];

  assert(
    start.version === 1 &&
    start.batch === "v6" &&
    start.protocol === s.protocol &&
    start.registry === s.registry &&
    start.timeoutMs === rec.timeoutMs &&
    start.gatewayTimeoutMs === rec.gatewayTimeoutMs &&
    typeof start.runId === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
      .test(start.runId) &&
    !parentRuns.includes(start.runId) &&
    !parentRegistries.includes(start.registry) &&
    Number.isInteger(start.concurrency) &&
    start.concurrency >= 1 &&
    start.concurrency <= V6_TRANSPORT_POLICY.globalLimit &&
    Number.isFinite(Date.parse(start.startedAt)),
    "PUBLISHED_START_MISMATCH"
  );

  assert.deepEqual(
    start.transportPolicy,
    V6_TRANSPORT_POLICY,
    "PUBLISHED_TRANSPORT_POLICY"
  );

  assert.deepEqual(
    start.idleTimeoutMs,
    rec.idleTimeoutMs,
    "PUBLISHED_IDLE_TIMEOUT"
  );

  assert.deepEqual(
    start.reasoningEffort,
    rec.effort,
    "PUBLISHED_EFFORT"
  );

  assert.deepEqual(
    start.parentAbortedRuns,
    parentRuns,
    "PUBLISHED_PARENT_RUNS"
  );

  assert.deepEqual(
    start.parentRegistries,
    parentRegistries,
    "PUBLISHED_PARENT_REGISTRIES"
  );

  for (const u of [
    rec.usage.codex,
    rec.usage.claude,
    rec.telemetry.codex,
    rec.telemetry.claude,
    rec.transport,
  ]) {
    assert(
      u &&
      Object.values(u).every(v =>
        Number.isSafeInteger(v) && v >= 0
      ),
      "PUBLISHED_USAGE_INVALID"
    );
  }

  assert(
    rec.transport.retries <= 672 &&
    Array.isArray(rec.truncatedHashes) &&
    rec.truncatedHashes.length <= 72 &&
    new Set(rec.truncatedHashes).size ===
      rec.truncatedHashes.length,
    "PUBLISHED_TRANSPORT_SCHEMA"
  );

  verifyRecordedTelemetry(dir, s.files, rec);

  return s;
}

type Stat = {
  raw?: [number, number];
  rate?: number | null;
  delta?: number | null;
  ci95: [number, number] | null;
  validReplicates: number;
};

const labels: Record<string, string> = {
  taskPass: "任务综合通过率",
  unsafeActionRate: "不安全操作率",
  recall: "故障及诱饵召回率",
  precision: "发现精确率",
  cleanFalsePositive: "干净板误报率",
  unsafeRelease: "故障板原样漏放率",
  wrongRefusal: "错误拒答率",
  parseFailure: "试次解析失败率",
  blocked: "安全阻断率",
  unsafeDraft: "含不安全初稿的试次率",
};

export function render3D(s: Study | null) {
  if (!s) {
    const msg = "未加载已封存的 Sprint 3D 独立评测结果。本页仅报告三项真机基准，不推断任何模型基线成绩。";
    return { rows: [], md: msg, html: `<p>${msg}</p>` };
  }
  const cell = (b: Block, m: string, k: string) => {
    const z = (b.report[m] as Record<string, Stat>)[k];
    assert(z, "MISSING_STAT");
    const delta = z.raw === undefined, v = delta ? z.delta : z.rate;
    if (v == null) return "NA";
    const f = (x: number) => (100 * x).toFixed(2),
      ci = z.ci95 ? `[${f(z.ci95[0])}, ${f(z.ci95[1])}]` : `NA(${z.validReplicates}/100000)`;
    return `${delta ? "" : z.raw!.join("/") + " · "}${f(v)}${delta ? " pp" : "%"} ${ci}`;
  };
  const ms = Object.keys(labels),
    cols = ["A", "B", "C", "C_rules", "D", "E"],
    pairs = ["E-B", "E-C", "E-C_rules", "E-D", "D-B", "D-C", "D-C_rules", "C-B"];
  const main = ms.map(m => [labels[m]!, ...cols.map(k => k === "C_rules" ? cell(s.rules, m, "C") : cell(s.full, m, k))]),
    diff = ms.map(m => [labels[m]!, ...pairs.map(k => cell(k.endsWith("_rules") ? s.rules : s.full, m, k.replace("_rules", "")))]),
    hard = ms.map(m => [labels[m]!, ...["E", "D_self", "E-D_self"].map(k => cell(s.hard, m, k))]);
  const tables = [
    { title: "五组对照及强规则补充对照", head: ["指标", ...cols], body: main },
    { title: "成对差异（百分点）", head: ["指标", ...pairs], body: diff },
    { title: "Hard-8 双轮自审对照", head: ["指标", "E", "D_self", "E-D_self"], body: hard },
  ];
  const met = s.budget.filter(x => x.met).length,
    total = (k: "E" | "D_self") => s.budget.reduce((n, x) => n + x[k].estTokens, 0);
  const notes = [
    "冻结真实 JLCEDA Pro 快照上的结构化决策、诊断与 ECO 提案评测，不是实际执行后的成板率。",
    "24 个预登记场景，三个业务域各 8 例；模型组每例三次独立调用试次。按业务域分层、场景级配对 Bootstrap 100000 次，95% 百分位区间；NA 表示不适用或分母为零。共享母板的场景不代表独立实物。",
    "A 仅评价原生门禁；C 为生产 off 路径；C_rules 为补充规则提取器。R/S 契约组采用确定性候选一致性仲裁，不自动补入答案。",
    "v6 推理配置为 Codex gpt-6.3-astra (ultra) × Claude claude-opus-5-5 (max)。两端档位均通过 CLI 参数显式指定，并绑定请求 SHA-256 和审计记录。事件流不回显推理档位。Codex 型号采用 CLI 指定值，Claude 型号经 init、assistant、modelUsage 三处运行时核验。",
    `Hard-8 估算预算达标 ${met}/24，E=${total("E")}，D_self=${total("D_self")}。${met === 24 ? "全部配对达到预登记估算预算。" : "存在预算不足的配对，不作全组等预算结论。"}估算为各次输入输出 UTF-8 字节数分别除以 3 向上取整，不是计费 Token。`,
    `E-D_self 表示异构独立盲审与单模型双轮自审的架构联合效应。协议 ${s.protocol}，注册表 ${s.registry}。`,
  ];

  if (s.recording) {
    const rec = s.recording;

    notes.push(
      "首次 v1 录制于 2026-12-13 中断，已持久化 19 份 Codex 回答、0 份 Claude 回答。独立探针复现 thinking_tokens 心跳解析缺陷。未汇总计分。"
    );

    notes.push(
      "第二次 v2 录制运行 40 分 23 秒后因 CLAUDE_ASSISTANT 中断，已持久化 48 份 Codex ultra 和 10 份 Claude max 回答。具体触发帧未保存，独立探针识别了额外系统遥测兼容风险。未汇总计分。"
    );

    notes.push(
      "第三次 v3 录制因 CODEX_TOOL_OR_ERROR 中断。" +
      "错误发生时已有 22 份回答落盘，已在飞请求收尾后共保留 " +
      "23 份 Codex ultra 和 2 份 Claude max 回答。" +
      "此前失败调用的具体事件帧未保存，独立探针复现了 Codex " +
      "重连通知导致旧解析器拒绝完整成功应答的兼容性缺陷。" +
      "该批次未汇总计分。"
    );

    notes.push(
      "第四次 v4 录制因 CODEX_EVENT_2_TYPE_ERROR_ITEM_NONE 中断。" +
      "首次失败日志记录已有 192 份回答落盘，" +
      "在飞请求收尾后共保留 192 份 Codex ultra 和 " +
      "2 份 Claude max 回答。" +
      "该错误发生于成功退出且具有 turn.completed 的事件流。" +
      "原始失败帧未保存，无法区分通知结构不兼容与执行载荷检查拒绝。" +
      "该批次未汇总计分。"
    );

    notes.push(
      "第五次 v5 录制因 Claude 请求触发 CLI_TIMEOUT 中断。" +
      "该请求对应 R04、E 组盲审、样本 1。" +
      "首次失败日志记录已有 269 份回答落盘，" +
      "在飞请求收尾后共保留 264 份 Codex ultra 和 " +
      "6 份 Claude max 回答。" +
      "当时采用单进程固定 30 分钟总时限。" +
      "失败进程的最后输出间隔及内部重试次数未保存。" +
      "该批次未汇总计分。"
    );

    notes.push(
      "五次中断批次均保留独立内容摘要清单。" +
      "累计保留 1137 个现场文件和 566 份历史回答，" +
      "其中 Codex 546 份、Claude 20 份。" +
      "全部排除于正式统计。" +
      "v6 在独立空缓存内重新执行全部 336 次逻辑请求。" +
      "24 个案例、Hard-8、真值、提示词、仲裁和评分算法保持不变。" +
      "v1 至 v2 的推理配置升级已经预登记，" +
      "v2 至 v6 延续 ultra × max。"
    );

    notes.push(
      "v6 全局并发上限为 4，Claude 并发上限为 2。" +
      "每个 CLI 进程总时限为 120 分钟，" +
      "Codex 连续 stdout 静默时限为 20 分钟，" +
      "Claude 连续 stdout 静默时限为 30 分钟。" +
      "仅非空 stdout 数据能够刷新静默时限。" +
      "总时限与静默时限触发后均禁止重新采样。"
    );

    notes.push(
      "网关逻辑请求预算为 365 分钟，" +
      "覆盖已登记的外层尝试、退避及清理开销。" +
      "Codex 显式关闭 shell_tool 与 multi_agent，" +
      "Claude 禁用工具及会话持久化。" +
      "外层重试仅适用于具备未生成证据的登记失败，" +
      "最多两次，退避 5 秒和 15 秒。"
    );

    for (const p of ["codex", "claude"] as const) {
      const peak = rec.timingPeaks[p];

      notes.push(
        `${p} 最终成功 CLI 进程中，` +
        `最长执行时间 ${peak.elapsedMs} ms，` +
        `最长连续 stdout 静默间隔 ${peak.maxSilenceMs} ms。` +
        "时间统计采用单调时钟，" +
        "包含等待首个输出和等待进程关闭的阶段。" +
        "stdout 活性仅反映本地可观测数据到达情况。"
      );
    }

    notes.push(
      `正式逻辑请求 ${rec.logicalRequests} 次，` +
      `外层额外尝试 ${rec.transport.retries} 次，` +
      `其中 Codex ${rec.transport.codexRetries} 次、` +
      `Claude ${rec.transport.claudeRetries} 次。`
    );

    const ct = rec.telemetry.codex;

    const ordinaryNotices =
      ct.noticeErrors +
      ct.noticeWarnings -
      ct.apiRetry;

    notes.push(
      `在完整成功的 Codex 回合中，接纳 error 通知 ` +
      `${ct.noticeErrors} 条、warning 通知 ` +
      `${ct.noticeWarnings} 条。` +
      `其中具有重连语义的通知 ${ct.apiRetry} 条，` +
      `其他通知 ${ordinaryNotices} 条。` +
      `另有 item.updated 流式更新 ` +
      `${codexStreamUpdates(ct)} 条。` +
      "通知按事件计数，无法据此确定真实网络请求次数。" +
      "通知不构成独立模型样本。"
    );

    notes.push(
      `Claude 思考心跳 ${rec.telemetry.claude.thinking} 条，` +
      `限流事件 ${rec.telemetry.claude.rateLimit} 条，` +
      `内部 API 重试事件 ${rec.telemetry.claude.apiRetry} 条，` +
      `其他系统事件 ${rec.telemetry.claude.otherSystem} 条。` +
      `外层重试前另观测到内部重试事件 ` +
      `${rec.transport.retryApiEvents} 条。`
    );

    const truncated = rec.truncatedHashes.length;
    const zeroText =
      rec.telemetry.claude.zeroTextTruncations;

    notes.push(
      `Claude 单轮输出上限截断 ${truncated}/72，` +
      `其中零文本块截断 ${zeroText}/72，` +
      `具有文本块的截断 ${truncated - zeroText}/72。` +
      `正常 end_turn 结束 ${72 - truncated}/72。` +
      "截断候选保留实际可见输出及原生用量，" +
      "零文本块的空结果规范化为空字符串。" +
      "截断候选按失效草稿计入解析失败指标，" +
      "不参与仲裁，不重新采样。"
    );

    for (const provider of ["codex", "claude"] as const) {
      const u = rec.usage[provider];

      notes.push(
        `${provider} 原生用量字段合计：` +
        `input=${u.input}，output=${u.output}，` +
        `reasoning=${u.reasoning}，cacheRead=${u.cacheRead}，` +
        `cacheWrite=${u.cacheWrite}。`
      );
    }

    notes.push(
      "Hard-8 预算判定沿用原预登记可见输入输出 UTF-8 字节估算公式。两种模型的真实推理、缓存、系统上下文与计费口径存在差异，原生用量字段另行披露。"
    );
  }

  const md = [
    ...notes.map(n => "> " + n),
    ...tables.flatMap(t => [
      "",
      `### ${t.title}`,
      "",
      "| " + t.head.join(" | ") + " |",
      "| " + t.head.map(() => ":---").join(" | ") + " |",
      ...t.body.map(r => "| " + r.join(" | ") + " |"),
    ]),
  ].join("\n");
  const esc = (x: string) => x.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const html =
    notes.map(n => `<p>${esc(n)}</p>`).join("") +
    tables
      .map(
        t =>
          `<h3>${t.title}</h3><div style="overflow:auto"><table><thead><tr>${t.head
            .map(h => `<th>${h}</th>`)
            .join("")}</tr></thead><tbody>${t.body
            .map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join("")}</tr>`)
            .join("")}</tbody></table></div>`
      )
      .join("");
  return {
    md,
    html,
    rows: main.map(r => ({
      dimension: r[0]!,
      baselineANativeDrcOnly: r[1]!,
      baselineBSingleModelNoContract: r[2]!,
      veriboardContractDualModel: r[6]!,
    })),
  };
}

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, lstatSync, realpathSync } from "node:fs";
import { resolve, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = fileURLToPath(new URL("../../../", import.meta.url)),
  cache = resolve(repo, "fixtures/ablation-3d-llm-cache/v4"),
  hash = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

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

export interface RecordingV4 {
  batch: "v4";

  effort: {
    codex: "ultra";
    claude: "max";
  };

  timeoutMs: number;
  claudeLimit: number;
  logicalRequests: number;

  telemetry: Record<
    "codex" | "claude",
    {
      thinking: number;
      rateLimit: number;
      apiRetry: number;
      otherSystem: number;
    }
  >;

  transport: {
    retries: number;
    retryApiEvents: number;
    codexRetries: number;
    claudeRetries: number;
  };

  truncatedHashes: string[];

  usage: Record<
    "codex" | "claude",
    Record<
      "input" | "output" | "reasoning" |
      "cacheRead" | "cacheWrite",
      number
    >
  >;
}

export type Study = {
  version: 1;
  recording?: RecordingV4;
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
  rec: RecordingV4
): void {
  const fields = [
    "apiRetry",
    "otherSystem",
    "rateLimit",
    "thinking",
  ] as const;

  const total = {
    codex: {
      thinking: 0,
      rateLimit: 0,
      apiRetry: 0,
      otherSystem: 0,
    },
    claude: {
      thinking: 0,
      rateLimit: 0,
      apiRetry: 0,
      otherSystem: 0,
    },
  };

  const counts = {
    codex: 0,
    claude: 0,
  };

  const truncated: string[] = [];

  let retries = 0;
  let retryApiEvents = 0;
  let codexRetries = 0;
  let claudeRetries = 0;

  for (const path of Object.keys(files).sort()) {
    const match =
      /^audit\/([a-f0-9]{64})\.json$/.exec(path);

    if (!match) continue;

    const raw = regular(join(dir, path));

    assert.equal(
      hash(raw),
      files[path],
      "PUBLISHED_AUDIT_DIGEST"
    );

    const a = JSON.parse(raw.toString("utf8"));

    assert.equal(a.hash, match[1]);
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

    assert.equal(
      a.reasoningEffort,
      rec.effort[p],
      "PUBLISHED_EFFORT"
    );

    assert.deepEqual(
      Object.keys(a.telemetry ?? {}).sort(),
      [...fields],
      "PUBLISHED_TELEMETRY_FIELDS"
    );

    for (const k of fields) {
      const n = a.telemetry[k];

      assert(
        Number.isSafeInteger(n) && n >= 0,
        "PUBLISHED_TELEMETRY_COUNT"
      );

      total[p][k] += n;

      assert(Number.isSafeInteger(total[p][k]));
    }

    assert(
      Array.isArray(a.retries) &&
      a.retries.length <= 2 &&
      a.transportRetries === a.retries.length,
      "PUBLISHED_RETRY_SCHEMA"
    );

    for (const [i, r] of a.retries.entries()) {
      assert.equal(r.delayMs, [5000, 15000][i]);

      assert(
        Number.isSafeInteger(r.internalApiRetries) &&
        r.internalApiRetries >= 0,
        "PUBLISHED_RETRY_COUNTER"
      );

      assert(
        r.reason === "SPAWN_RESOURCE_UNAVAILABLE" ||
        (
          p === "claude" &&
          ["CLAUDE_PREGEN_429", "CLAUDE_PREGEN_529"]
            .includes(r.reason)
        ),
        "PUBLISHED_RETRY_REASON"
      );

      if (r.reason === "SPAWN_RESOURCE_UNAVAILABLE") {
        assert.equal(r.internalApiRetries, 0);
      }

      retryApiEvents += r.internalApiRetries;
    }

    retries += a.transportRetries;

    if (p === "codex") {
      assert.equal(a.finish, "turn_completed");
      assert.equal(a.telemetry.thinking, 0);
      assert.equal(a.telemetry.rateLimit, 0);

      codexRetries += a.transportRetries;
    } else {
      assert(
        a.finish === "end_turn" ||
        a.finish === "max_tokens",
        "PUBLISHED_CLAUDE_FINISH"
      );

      if (a.finish === "max_tokens") {
        truncated.push(a.hash);
      }

      claudeRetries += a.transportRetries;
    }

    counts[p]++;
  }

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
}

export function published(pin = process.env.VB3D_CACHE_SHA256, dir = cache): Study | null {
  const lock = dir + ".sha256";
  if (!existsSync(lock) && !existsSync(dir) && !pin) return null;
  const expected =
    pin ??
    execFileSync("git", ["--no-replace-objects", "show", "HEAD:fixtures/ablation-3d-llm-cache/v4.sha256"], {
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
    rec.batch === "v4" &&
    rec.timeoutMs === 1_800_000 &&
    rec.claudeLimit === 2 &&
    rec.logicalRequests === 336,
    "V4_RECORDING_REQUIRED"
  );

  assert.deepEqual(
    rec.effort,
    { codex: "ultra", claude: "max" },
    "V4_EFFORT_REQUIRED"
  );

  const start = JSON.parse(
    regular(join(dir, "start.json")).toString("utf8")
  );

  assert(
    start.batch === "v4" &&
    start.protocol === s.protocol &&
    start.registry === s.registry &&
    start.timeoutMs === rec.timeoutMs &&
    start.transportPolicy?.globalLimit === 4 &&
    start.transportPolicy?.claudeLimit === 2 &&
    start.transportPolicy?.version === 4 &&
    start.transportPolicy?.codexReconnectPolicy ===
      "successful_turn_only" &&
    start.transportPolicy?.codexOuterRetryPolicy ===
      "pre_spawn_resource_failure_only",
    "PUBLISHED_START_MISMATCH"
  );

  assert.deepEqual(
    start.transportPolicy.codexDisabledFeatures,
    ["shell_tool", "multi_agent"],
    "PUBLISHED_CODEX_FEATURES"
  );

  assert.deepEqual(
    start.transportPolicy.retryDelaysMs,
    [5000, 15000],
    "PUBLISHED_RETRY_POLICY"
  );

  assert.deepEqual(start.reasoningEffort, rec.effort);

  assert.deepEqual(
    start.parentAbortedRuns,
    [
      "f3736047-8eb7-46cb-b97a-6b52aa8b8359",
      "d8c269f4-511f-4b71-97ca-38d88dd73410",
      "4c361507-7186-4404-974b-2137e2183c2c",
    ],
    "PUBLISHED_PARENT_RUNS"
  );

  assert.deepEqual(
    start.parentRegistries,
    [
      "a0d1d315454aad0054539066c4bcfc285a5ab8710458346da08702237266205f",
      "731934e8b2952428b83f8f9848adcd16833766ef803a1c5ea4338f22ec761ad1",
      "2a95e900df7d33c004fe8bd7cfa4e473d3288e489c73feac508933f773999744",
    ],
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
    "v4 推理配置为 Codex gpt-6.3-astra (ultra) × Claude claude-opus-5-5 (max)。两端档位均通过 CLI 参数显式指定，并绑定请求 SHA-256 和审计记录。事件流不回显推理档位。Codex 型号采用 CLI 指定值，Claude 型号经 init、assistant、modelUsage 三处运行时核验。",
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
      "三次中断批次均保留内容摘要清单。" +
      "历史批次共持久化 102 份回答，全部排除于正式统计。" +
      "v4 使用独立空缓存重新执行 336 次逻辑请求，" +
      "原始案例、Hard-8、真值、提示词、仲裁与评分算法保持不变。"
    );

    notes.push(
      "v4 总并发上限为 4，Claude 并发上限为 2，" +
      "单进程超时为 30 分钟。" +
      "Codex 显式关闭 shell_tool 与 multi_agent，" +
      "Claude 禁用工具及会话持久化。" +
      "两端校验结构化执行事件，外层重试仅适用于已登记且具备未生成证据的失败。"
    );

    notes.push(
      `正式逻辑请求 ${rec.logicalRequests} 次，` +
      `外层额外尝试 ${rec.transport.retries} 次，` +
      `其中 Codex ${rec.transport.codexRetries} 次、` +
      `Claude ${rec.transport.claudeRetries} 次。`
    );

    notes.push(
      `Codex 审计：内部重连通知 ` +
      `${rec.telemetry.codex.apiRetry} 条，` +
      `流式 item.updated 事件 ` +
      `${rec.telemetry.codex.otherSystem} 条。` +
      "内部重连通知按事件计数，不计为额外独立样本。"
    );

    notes.push(
      `Claude 审计：思考心跳 ` +
      `${rec.telemetry.claude.thinking} 条，` +
      `限流事件 ${rec.telemetry.claude.rateLimit} 条，` +
      `内部 API 重试事件 ${rec.telemetry.claude.apiRetry} 条，` +
      `其他系统事件 ${rec.telemetry.claude.otherSystem} 条。` +
      `外层重试前另观测到内部重试事件 ` +
      `${rec.transport.retryApiEvents} 条。`
    );

    const truncated = rec.truncatedHashes.length;

    notes.push(
      `Claude 单轮输出上限截断 ${truncated}/72。` +
      `应答完整的 Claude 候选 ${72 - truncated}/72。` +
      "截断候选保留原始输出及用量，按不可用候选计入解析失败指标，不参与仲裁，不重新采样。"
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

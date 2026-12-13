import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, lstatSync, realpathSync } from "node:fs";
import { resolve, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = fileURLToPath(new URL("../../../", import.meta.url)),
  cache = resolve(repo, "fixtures/ablation-3d-llm-cache/v3"),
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

export interface RecordingV3 {
  batch: "v3";

  effort: {
    codex: "ultra";
    claude: "max";
  };

  timeoutMs: number;
  claudeLimit: number;
  logicalRequests: number;

  telemetry: {
    thinking: number;
    rateLimit: number;
    apiRetry: number;
    otherSystem: number;
  };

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
  recording?: RecordingV3;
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

export function published(pin = process.env.VB3D_CACHE_SHA256, dir = cache): Study | null {
  const lock = dir + ".sha256";
  if (!existsSync(lock) && !existsSync(dir) && !pin) return null;
  const expected =
    pin ??
    execFileSync("git", ["--no-replace-objects", "show", "HEAD:fixtures/ablation-3d-llm-cache/v3.sha256"], {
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
    rec.batch === "v3" &&
    rec.timeoutMs === 1_800_000 &&
    rec.claudeLimit === 2 &&
    rec.logicalRequests === 336,
    "V3_RECORDING_REQUIRED"
  );

  assert.deepEqual(
    rec.effort,
    { codex: "ultra", claude: "max" },
    "V3_EFFORT_REQUIRED"
  );

  const start = JSON.parse(
    regular(join(dir, "start.json")).toString("utf8")
  );

  assert(
    start.batch === "v3" &&
    start.protocol === s.protocol &&
    start.registry === s.registry &&
    start.timeoutMs === rec.timeoutMs &&
    start.transportPolicy?.claudeLimit === 2 &&
    start.transportPolicy?.version === 3,
    "PUBLISHED_START_MISMATCH"
  );

  assert.deepEqual(start.reasoningEffort, rec.effort);

  assert.deepEqual(
    start.parentAbortedRuns,
    [
      "f3736047-8eb7-46cb-b97a-6b52aa8b8359",
      "d8c269f4-511f-4b71-97ca-38d88dd73410",
    ],
    "PUBLISHED_PARENT_RUNS"
  );

  for (const u of [
    rec.usage.codex,
    rec.usage.claude,
    rec.telemetry,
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

  assert.deepEqual(
    Object.keys(rec.telemetry).sort(),
    ["apiRetry", "otherSystem", "rateLimit", "thinking"]
  );

  assert.deepEqual(
    Object.keys(rec.transport).sort(),
    ["claudeRetries", "codexRetries", "retries", "retryApiEvents"]
  );

  assert.equal(
    rec.transport.retries,
    rec.transport.codexRetries + rec.transport.claudeRetries,
    "PUBLISHED_RETRY_TOTAL"
  );

  assert(
    rec.transport.retries <= 672 &&
    Array.isArray(rec.truncatedHashes) &&
    rec.truncatedHashes.length <= 72 &&
    new Set(rec.truncatedHashes).size === rec.truncatedHashes.length,
    "PUBLISHED_TRANSPORT_SCHEMA"
  );

  for (const h of rec.truncatedHashes) {
    assert(/^[a-f0-9]{64}$/.test(h));

    const audit = JSON.parse(
      regular(join(dir, "audit", h + ".json")).toString("utf8")
    );

    assert(
      audit.hash === h &&
      audit.model === "claude-opus-5-5" &&
      audit.finish === "max_tokens",
      "PUBLISHED_TRUNCATION_BINDING"
    );
  }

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
    "v3 推理配置为 Codex gpt-6.3-astra (ultra) × Claude claude-opus-5-5 (max)。两端档位均通过 CLI 参数显式指定，并绑定请求 SHA-256 和审计记录。事件流不回显推理档位。Codex 型号采用 CLI 指定值，Claude 型号经 init、assistant、modelUsage 三处运行时核验。",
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
      "两次中断批次均保留独立内容摘要清单，所有历史回答排除于正式结果。v3 重新执行全部 336 次逻辑请求，继承相同的 24 个案例、Hard-8、真值、提示词、选手代码、仲裁与评分算法。"
    );

    notes.push(
      "v3 采用总并发上限 4、Claude 并发上限 2、单进程 30 分钟超时。Claude 禁止会话持久化。仅在具备明确未生成证据时允许最多两次外层重试，退避 5 秒及 15 秒。"
    );

    notes.push(
      `正式逻辑请求 ${rec.logicalRequests} 次，` +
      `外层额外尝试 ${rec.transport.retries} 次，` +
      `其中 Codex ${rec.transport.codexRetries} 次、` +
      `Claude ${rec.transport.claudeRetries} 次。`
    );

    notes.push(
      `成功记录对应的 Claude 心跳 ${rec.telemetry.thinking} 条，` +
      `限流事件 ${rec.telemetry.rateLimit} 条，` +
      `内部重试事件 ${rec.telemetry.apiRetry} 条，` +
      `其他系统事件 ${rec.telemetry.otherSystem} 条。` +
      `外层重试前另观测到内部重试事件 ${rec.transport.retryApiEvents} 条。`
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

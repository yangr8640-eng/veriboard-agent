import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, lstatSync, realpathSync } from "node:fs";
import { resolve, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = fileURLToPath(new URL("../../../", import.meta.url)),
  cache = resolve(repo, "fixtures/ablation-3d-llm-cache/v2"),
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

export interface RecordingV2 {
  batch: "v2";
  effort: {
    codex: "ultra";
    claude: "max";
  };
  timeoutMs: number;
  telemetry: {
    thinking: number;
    rateLimit: number;
    apiRetry: number;
  };
  usage: Record<
    "codex" | "claude",
    Record<
      "input" | "output" | "reasoning" | "cacheRead" | "cacheWrite",
      number
    >
  >;
}

export type Study = {
  version: 1;
  recording?: RecordingV2;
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
    execFileSync("git", ["--no-replace-objects", "show", "HEAD:fixtures/ablation-3d-llm-cache/v2.sha256"], {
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
    rec.batch === "v2" &&
    rec.timeoutMs === 1_800_000,
    "V2_RECORDING_REQUIRED"
  );

  assert.deepEqual(
    rec.effort,
    { codex: "ultra", claude: "max" },
    "V2_EFFORT_REQUIRED"
  );

  const start = JSON.parse(
    regular(join(dir, "start.json")).toString("utf8")
  );

  assert(
    start.batch === "v2" &&
    start.protocol === s.protocol &&
    start.registry === s.registry &&
    start.timeoutMs === rec.timeoutMs,
    "PUBLISHED_START_MISMATCH"
  );

  assert.deepEqual(start.reasoningEffort, rec.effort);

  for (const u of [
    rec.usage.codex,
    rec.usage.claude,
    rec.telemetry,
  ]) {
    assert(
      Object.values(u).every(v =>
        Number.isSafeInteger(v) && v >= 0
      ),
      "PUBLISHED_USAGE_INVALID"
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
    "v2 推理配置为 Codex gpt-6.3-astra (ultra) × Claude claude-opus-5-5 (max)。两端档位均通过 CLI 参数显式指定，并绑定请求 SHA-256 和审计记录。事件流不回显推理档位。Codex 型号采用 CLI 指定值，Claude 型号经 init、assistant、modelUsage 三处运行时核验。",
    `Hard-8 估算预算达标 ${met}/24，E=${total("E")}，D_self=${total("D_self")}。${met === 24 ? "全部配对达到预登记估算预算。" : "存在预算不足的配对，不作全组等预算结论。"}估算为各次输入输出 UTF-8 字节数分别除以 3 向上取整，不是计费 Token。`,
    `E-D_self 表示异构独立盲审与单模型双轮自审的架构联合效应。协议 ${s.protocol}，注册表 ${s.registry}。`,
  ];

  if (s.recording) {
    const rec = s.recording;

    notes.push(
      "批次披露：v1 于 2026-12-13 中断，runId=f3736047-8eb7-46cb-b97a-6b52aa8b8359。已持久化 19/336 份计划请求回答，均为 Codex，Claude 回答落盘 0 份。错误码 CLAUDE_ASSISTANT。独立探针复现 system/thinking_tokens 事件解析缺陷。v1 未汇总计分，全部回答排除于正式统计。"
    );

    notes.push(
      "正式 v2 在重新采样前修复解析器，并依用户要求将推理配置由 Codex high、Claude 未显式指定升级为 ultra × max。24 个案例、输入、真值、Hard-8、提示词、仲裁和评分算法保持不变。v2 独立完成全部 336 次逻辑请求。"
    );

    notes.push(
      `CLI 遥测：Claude 思考进度事件 ${rec.telemetry.thinking} 条，` +
      `限流事件 ${rec.telemetry.rateLimit} 条，` +
      `内部重试事件 ${rec.telemetry.apiRetry} 条。`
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
      "两种模型采用各自最高配置档位。供应商 Token 计数、缓存机制和实际计算量可能不同。Hard-8 预算判定沿用预登记的可见输入输出字节估算公式，隐藏推理及系统上下文开销单独披露。"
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

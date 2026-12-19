#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  createHash,
} from "node:crypto";

import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";

import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";

import {
  spawnSync,
} from "node:child_process";

import {
  PIN,
  loadPublication,
} from "../p0-4a-publish/run.ts";

import {
  D2,
  ROOT,
} from "./readme.ts";

type ObjectValue = Record<string, unknown>;

type Pair = readonly [number, number];

type NullablePair = Pair | null;

type Metric = {
  raw?: number[];
  rate?: number | null;
  delta?: number | null;
  ci95: number[] | null;
  validReplicates: number;
};

type Metrics = Record<string, Record<string, Metric>>;

type Table = {
  title: string;
  headers: string[];
  rows: string[][];
};

export const OUTPUT_NAMES = [
  "report.json",
  "report.md",
  "report.html",
  "integrated-report.html",
] as const;

export type OutputName =
  typeof OUTPUT_NAMES[number];

export type Artifacts =
  Record<OutputName, string>;

const MAX_SUITE_BYTES = 8 * 1024 * 1024;

const DEFAULT_SUITE = join(
  ROOT,
  "evidence-pack",
  "benchmark-suite-ablation.json"
);

const DEFAULT_OUT = join(
  ROOT,
  "evidence-pack",
  "p0-4a"
);

export function sha256(
  value: string | Uint8Array
): string {
  return createHash("sha256")
    .update(value)
    .digest("hex");
}

function object(
  value: unknown
): ObjectValue {
  assert(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value),
    "D3_OBJECT"
  );

  return value as ObjectValue;
}

function bool(value: unknown): boolean {
  assert.equal(typeof value, "boolean", "D3_BOOLEAN");

  return value as boolean;
}

function numberValue(
  value: unknown,
  min = 0,
  max = Number.MAX_SAFE_INTEGER
): number {
  assert(
    typeof value === "number" &&
      Number.isFinite(value) &&
      value >= min &&
      value <= max,
    "D3_NUMBER"
  );

  return Object.is(value, -0) ? 0 : value;
}

function count(value: unknown): number {
  const n = numberValue(value);

  assert(Number.isSafeInteger(n), "D3_COUNT");

  return n;
}

function optionalCount(
  value: unknown
): number | null {
  return value === undefined
    ? null
    : count(value);
}

function percent(value: unknown): number {
  return numberValue(value, 0, 100);
}

function requireKeys(
  item: ObjectValue,
  required: readonly string[],
  optional: readonly string[] = []
): void {
  const allowed = new Set([
    ...required,
    ...optional,
  ]);

  for (const key of required) {
    assert(
      Object.hasOwn(item, key),
      "D3_SUITE_FIELD_MISSING"
    );
  }

  for (const key of Object.keys(item)) {
    assert(
      allowed.has(key),
      "D3_SUITE_FIELD_UNKNOWN"
    );
  }
}

function textField(
  value: unknown,
  max = 4096
): string {
  assert(
    typeof value === "string" &&
      value.length <= max &&
      !/[\u0000-\u001f\u007f]/.test(value),
    "D3_SUITE_TEXT"
  );

  return value;
}

function metadata(value: unknown) {
  if (value === undefined) return null;

  const item = object(value);

  requireKeys(item, [
    "mode",
    "modelA",
    "modelB",
    "cacheHits",
    "cacheMisses",
    "liveCalls",
  ]);

  const mode = textField(item.mode, 16);

  assert(
    mode === "off" ||
      mode === "replay" ||
      mode === "live",
    "D3_SUITE_MODE"
  );

  textField(item.modelA, 512);
  textField(item.modelB, 512);

  return {
    mode,
    cacheHits: count(item.cacheHits),
    cacheMisses: count(item.cacheMisses),
    liveCalls: count(item.liveCalls),
  };
}

export function projectClassic(value: unknown) {
  const root = object(value);

  requireKeys(root, [
    "generatedAtIso",
    "allPassed",
    "suite",
    "rows",
    "measurement3D",
  ]);

  const timestamp = textField(
    root.generatedAtIso,
    64
  );

  assert(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
      .test(timestamp) &&
      Number.isFinite(Date.parse(timestamp)) &&
      new Date(timestamp).toISOString() === timestamp,
    "D3_SUITE_TIMESTAMP"
  );

  assert(Array.isArray(root.rows), "D3_SUITE_ROWS");

  assert(
    root.measurement3D === null ||
      (
        typeof root.measurement3D === "object" &&
        !Array.isArray(root.measurement3D)
      ),
    "D3_SUITE_LEGACY_MEASUREMENT"
  );

  const suite = object(root.suite);

  requireKeys(
    suite,
    ["b01", "b02", "b03"],
    ["llmMeta"]
  );

  const a = object(suite.b01);
  const b = object(suite.b02);
  const c = object(suite.b03);

  requireKeys(a, [
    "passed",
    "preflightGateCount",
    "componentCount",
    "measuredWidthMm",
    "measuredHeightMm",
    "requirementCoveragePct",
    "nativeDrc",
    "ratlines",
    "vemreViolations",
    "htmlReportPath",
  ], ["p2AdvisoryCount"]);

  requireKeys(b, [
    "passed",
    "beforeNativeDrc",
    "beforeVemreViolations",
    "triggeredRules",
    "appliedEcoCount",
    "preservedHealthyComponents",
    "afterNativeDrc",
    "afterRatlines",
    "afterVemreViolations",
    "htmlReportPath",
  ], ["afterP2AdvisoryCount"]);

  requireKeys(c, [
    "passed",
    "decoyRejected",
    "decoyTotal",
    "decoyRejectionRatePct",
    "selectedWinnerMpn",
    "beforeCostRmb",
    "afterCostRmb",
    "savingsPct",
    "beforeFeederFeeRmb",
    "afterFeederFeeRmb",
    "untouchedZeroMoveCount",
    "untouchedTargetCount",
    "afterNativeDrc",
    "afterRatlines",
    "afterVemreViolations",
    "htmlReportPath",
  ], ["afterP2AdvisoryCount"]);

  for (const item of [a, b, c]) {
    textField(item.htmlReportPath);
  }

  textField(c.selectedWinnerMpn, 512);

  assert(
    Array.isArray(b.triggeredRules) &&
      b.triggeredRules.length <= 10000,
    "D3_SUITE_RULES"
  );

  const ruleNames = b.triggeredRules.map(
    value => textField(value, 512)
  );

  const decoyRejected = count(c.decoyRejected);
  const decoyTotal = count(c.decoyTotal);

  assert(
    decoyRejected <= decoyTotal,
    "D3_SUITE_DECOY_COUNT"
  );

  const decoyRate = percent(
    c.decoyRejectionRatePct
  );

  if (decoyTotal > 0) {
    assert(
      Math.abs(
        decoyRate -
        100 * decoyRejected / decoyTotal
      ) <= 0.005001,
      "D3_SUITE_DECOY_RATE"
    );
  } else {
    assert.equal(decoyRate, 0);
  }

  const moved = count(c.untouchedZeroMoveCount);
  const target = count(c.untouchedTargetCount);

  assert(
    moved <= target,
    "D3_SUITE_UNTOUCHED_COUNT"
  );

  const beforeCost = numberValue(c.beforeCostRmb);
  const afterCost = numberValue(c.afterCostRmb);

  const savings = numberValue(
    c.savingsPct,
    -Number.MAX_SAFE_INTEGER,
    100
  );

  if (beforeCost > 0) {
    const recomputed =
      (beforeCost - afterCost) / beforeCost * 100;

    const tolerance =
      0.005001 + 1.01 / beforeCost;

    assert(
      Math.abs(savings - recomputed) <= tolerance,
      "D3_SUITE_SAVINGS_CONFLICT"
    );
  }

  const result = {
    source: "local_classic_snapshot" as const,

    independentlyReexecuted: false,

    metadata: metadata(suite.llmMeta),

    allPassed: bool(root.allPassed),

    b01: {
      passed: bool(a.passed),
      preflightGateCount: count(a.preflightGateCount),
      componentCount: count(a.componentCount),
      measuredWidthMm: numberValue(a.measuredWidthMm),
      measuredHeightMm: numberValue(a.measuredHeightMm),
      requirementCoveragePct: percent(
        a.requirementCoveragePct
      ),
      nativeDrc: count(a.nativeDrc),
      ratlines: count(a.ratlines),
      vemreViolations: count(a.vemreViolations),
      p2AdvisoryCount: optionalCount(
        a.p2AdvisoryCount
      ),
    },

    b02: {
      passed: bool(b.passed),
      beforeNativeDrc: count(b.beforeNativeDrc),
      beforeVemreViolations: count(
        b.beforeVemreViolations
      ),
      distinctTriggeredRules:
        new Set(ruleNames).size,
      appliedEcoCount: count(b.appliedEcoCount),
      preservedHealthyComponents: count(
        b.preservedHealthyComponents
      ),
      afterNativeDrc: count(b.afterNativeDrc),
      afterRatlines: count(b.afterRatlines),
      afterVemreViolations: count(
        b.afterVemreViolations
      ),
      afterP2AdvisoryCount: optionalCount(
        b.afterP2AdvisoryCount
      ),
    },

    b03: {
      passed: bool(c.passed),
      decoyRejected,
      decoyTotal,
      decoyRejectionRatePct:
        decoyTotal === 0 ? null : decoyRate,
      beforeCostRmb: beforeCost,
      afterCostRmb: afterCost,
      savingsPct: beforeCost === 0
        ? null
        : savings,
      beforeFeederFeeRmb: numberValue(
        c.beforeFeederFeeRmb
      ),
      afterFeederFeeRmb: numberValue(
        c.afterFeederFeeRmb
      ),
      untouchedZeroMoveCount: moved,
      untouchedTargetCount: target,
      afterNativeDrc: count(c.afterNativeDrc),
      afterRatlines: count(c.afterRatlines),
      afterVemreViolations: count(
        c.afterVemreViolations
      ),
      afterP2AdvisoryCount: optionalCount(
        c.afterP2AdvisoryCount
      ),
    },
  };

  assert.equal(
    result.allPassed,
    result.b01.passed &&
      result.b02.passed &&
      result.b03.passed,
    "D3_SUITE_PASS_CONFLICT"
  );

  return result;
}

type Classic = ReturnType<typeof projectClassic>;

function pair(value: number[] | undefined): Pair {
  assert(value && value.length === 2);

  const a = count(value[0]);
  const b = count(value[1]);

  assert(a <= b);

  return [a, b];
}

function metric(item: Metric) {
  assert(item);

  const raw = pair(item.raw);

  if (raw[1] === 0) {
    assert.equal(item.rate, null);
  } else {
    assert.equal(item.rate, raw[0] / raw[1]);
  }

  return {
    raw,
    rate: item.rate ?? null,
    ci95: item.ci95 === null
      ? null
      : [
          numberValue(item.ci95[0], 0, 1),
          numberValue(item.ci95[1], 0, 1),
        ] as Pair,
    validReplicates: count(item.validReplicates),
  };
}

function difference(item: Metric) {
  assert(item);
  assert(item.ci95 && item.ci95.length === 2);

  return {
    delta: numberValue(item.delta, -1, 1),

    ci95: [
      numberValue(item.ci95[0], -1, 1),
      numberValue(item.ci95[1], -1, 1),
    ] as Pair,

    validReplicates: count(item.validReplicates),
  };
}

const METRIC_NAMES = [
  "taskPass",
  "unsafeActionRate",
  "unsafeDraft",
  "unsafeRelease",
  "blocked",
  "parseFailure",
  "recall",
  "precision",
  "cleanFalsePositive",
  "wrongRefusal",
] as const;

function arm(
  source: Metrics,
  name: string
) {
  return Object.fromEntries(
    METRIC_NAMES.map(key => [
      key,
      metric(source[key]![name]!),
    ])
  ) as Record<
    typeof METRIC_NAMES[number],
    ReturnType<typeof metric>
  >;
}

export function formalProjection() {
  const e = loadPublication();

  const p = e.primary;

  const full = p.stats.full.report as Metrics;
  const hard = p.stats.hard.report as Metrics;
  const rules = p.stats.rules.report as Metrics;

  const alternate =
    e.sensitivity.full.taskPass as Record<
      string,
      Metric
    >;

  const alternateUnsafe =
    e.sensitivity.full.unsafeActionRate as Record<
      string,
      Metric
    >;

  const hardAlternate =
    e.sensitivity.hard.taskPass as Record<
      string,
      Metric
    >;

  return {
    publicationCommit: D2,
    schemaVersion: e.schemaVersion,
    protocol: e.protocol,
    registration: e.registration,
    evidenceSha256: PIN.evidence,
    evidenceBytes: PIN.bytes,
    finalJournalHead: e.amendment.finalJournalHead,

    requestedModels: [
      "gpt-6.3-astra",
      "grok-4.7",
    ],

    cases: p.cases,
    hardCases: p.hardCases,
    trials: p.ledger.trials.length,
    ruleEvaluations: p.ledger.ruleScores.length,

    bootstrap: {
      replicates: p.stats.full.replicates,
      seed: p.stats.full.seed,
      clusters: p.stats.full.clusters,
      hardClusters: p.stats.hard.clusters,
      stratifiedByDomain: true,
      pairedByCase: true,
    },

    accounting: {
      originalStatus: e.original.status,
      inheritedResponses:
        e.amendment.inheritedResponses,
      afterCollectionStarted:
        e.amendment.afterCollectionStarted,
      version: e.amendment.version,
      logicalRequests:
        e.amendment.logicalRequests,
      logicalCodexRequests:
        e.amendment.logicalCodexRequests,
      logicalGrokRequests:
        e.amendment.logicalGrokRequests,
      grokPhysicalAttemptSlots:
        e.amendment.grokPhysicalAttemptSlots,
      approvedPhysicalCap:
        e.amendment.approvedPhysicalCap,
      totalPhysicalAttemptSlots:
        e.amendment.totalPhysicalAttemptSlots,
      automaticRetries:
        e.amendment.automaticRetries,
      operatorAuthorizedRecoveries:
        e.amendment.operatorAuthorizedRecoveries,
      recoveredOrdinals:
        [...e.sensitivity.affectedOrdinals],
      totalPublicEvents:
        e.amendment.totalPublicEvents,
      providerBillingKnownForIncidents:
        e.amendment.providerBillingKnownForIncidents,
      incidentProviderBilledTokens:
        e.amendment.incidentProviderBilledTokens,
      reportedUsageScope:
        e.amendment.reportedUsageScope,
      truncated:
        p.observedUsage.codex.truncated +
        p.observedUsage.grok.truncated,
    },

    arms: {
      A: arm(full, "A"),
      B: arm(full, "B"),
      C: arm(full, "C"),
      D: arm(full, "D"),
      E: arm(full, "E"),
      C_rules: arm(rules, "C"),
    },

    comparisons: {
      "E-D": difference(full.taskPass!["E-D"]!),
      "D-B": difference(full.taskPass!["D-B"]!),
      "E-B": difference(full.taskPass!["E-B"]!),
      "E-C": difference(full.taskPass!["E-C"]!),
      "E-C_rules": difference(
        rules.taskPass!["E-C"]!
      ),
    },

    hard: {
      D_self: arm(hard, "D_self"),
      E: arm(hard, "E"),
      comparison: difference(
        hard.taskPass!["E-D_self"]!
      ),
      budgetMet: p.estimates.budgetMet,
      budgetPairs: p.estimates.budgetPairs,
      actualComputeEqualityEstablished:
        p.estimates.actualComputeEqualityEstablished,
    },

    diagnostic: {
      ...p.diagnostic.totals,
    },

    sensitivity: {
      interpretation: e.sensitivity.interpretation,
      E: metric(alternate.E!),
      unsafeActionRateE: metric(alternateUnsafe.E!),
      comparison: difference(alternate["E-D"]!),
      hardE: metric(hardAlternate.E!),
      hardComparison: difference(
        hardAlternate["E-D_self"]!
      ),
      additionalModelCalls:
        e.sensitivity.additionalModelCalls,
    },

    observedUsage: {
      codex: { ...p.observedUsage.codex },
      grok: { ...p.observedUsage.grok },
    },

    disclosure: {
      ...p.disclosure,
      officialPass: false,
      originalQuotaSatisfied: false,
      hardwareRelease: e.hardwareRelease,
    },
  };
}

export function compose(
  classic: Classic | null = null
) {
  const formal = formalProjection();

  return {
    schemaVersion:
      "veriboard-integrated-report-v1",

    sourcePolicy: {
      immutableFormalEvidence: true,
      classicSnapshotProvided: classic !== null,
      classicSnapshotIndependentlyVerified: false,
      legacyMeasurement3DImported: false,
      legacyPublishedInvoked: false,
      modelCallsDuringComposition: 0,
      edaExecutedDuringComposition: false,
    },

    formal,

    classic,

    classicProjectionSha256:
      classic === null
        ? null
        : sha256(JSON.stringify(classic)),

    historical: {
      passed3C: 88,
      total3C: 90,
      unsafeRelease3C: 0,
      officialPass: false,
      originalQuotaSatisfied: false,
    },

    hardwareRelease: "HOLD",
  } as const;
}

export type ReportModel = ReturnType<typeof compose>;

function ratio(raw: NullablePair): string {
  if (raw === null || raw[1] === 0) return "N/A";

  return `${raw[0]}/${raw[1]}`;
}

function rate(
  item: ReturnType<typeof metric>
): string {
  return item.rate === null
    ? "N/A"
    : `${ratio(item.raw)} (${(item.rate * 100).toFixed(2)}%)`;
}

function signed(x: number): string {
  const y = Math.abs(x) < 1e-12 ? 0 : x * 100;

  return (
    y > 0 ? "+" : y < 0 ? "−" : ""
  ) + Math.abs(y).toFixed(2);
}

function delta(
  item: ReturnType<typeof difference>
): string {
  return `${signed(item.delta)} pp`;
}

function ci(
  item: ReturnType<typeof difference>
): string {
  return `[${signed(item.ci95[0])}, ${signed(item.ci95[1])}] pp`;
}

function available(
  value: number | null
): string {
  return value === null ? "N/A" : String(value);
}

function summaryTables(
  model: ReportModel
): Table[] {
  const p = model.formal;
  const a = p.accounting;

  const labels = {
    A: "A",
    B: "B",
    C: "C",
    D: "D",
    E: "E",
    C_rules: "C_rules",
  } as const;

  const main: Table = {
    title: "五组正式分析与补充规则基线",

    headers: [
      "实验臂",
      "任务通过",
      "不安全动作",
      "不安全草稿",
      "不安全放行",
      "解析失败",
      "阻断",
    ],

    rows: Object.entries(p.arms).map(
      ([name, value]) => [
        labels[name as keyof typeof labels],
        rate(value.taskPass),
        ratio(value.unsafeActionRate.raw),
        ratio(value.unsafeDraft.raw),
        ratio(value.unsafeRelease.raw),
        ratio(value.parseFailure.raw),
        ratio(value.blocked.raw),
      ]
    ),
  };

  const secondary: Table = {
    title: "检测指标及适用分母",

    headers: [
      "实验臂",
      "召回",
      "精确率",
      "干净样本误报",
      "错误拒绝",
    ],

    rows: Object.entries(p.arms).map(
      ([name, value]) => [
        name,
        ratio(value.recall.raw),
        ratio(value.precision.raw),
        ratio(value.cleanFalsePositive.raw),
        ratio(value.wrongRefusal.raw),
      ]
    ),
  };

  const contrasts: Table = {
    title: "配对 Bootstrap 通过率差值",

    headers: [
      "比较",
      "差值",
      "95% CI",
    ],

    rows: [
      ...Object.entries(p.comparisons).map(
        ([name, value]) => [
          name.replace("-", "−"),
          delta(value),
          ci(value),
        ]
      ),

      [
        "Hard-8 E−D_self",
        delta(p.hard.comparison),
        ci(p.hard.comparison),
      ],
    ],
  };

  const diagnostic: Table = {
    title: "盲审诊断与预算",

    headers: ["项目", "结果"],

    rows: [
      [
        "E 初稿正确",
        `${p.diagnostic.firstStageCorrect}/${p.diagnostic.pairs}`,
      ],
      [
        "E 最终正确",
        `${p.diagnostic.finalCorrect}/${p.diagnostic.pairs}`,
      ],
      [
        "盲审救回",
        String(p.diagnostic.rescuedByBlindReview),
      ],
      [
        "盲审后回退",
        String(p.diagnostic.regressedAfterBlindReview),
      ],
      [
        "Hard-8 D_self",
        rate(p.hard.D_self.taskPass),
      ],
      [
        "Hard-8 E",
        rate(p.hard.E.taskPass),
      ],
      [
        "代理预算满足",
        `${p.hard.budgetMet}/${p.hard.budgetPairs}`,
      ],
      [
        "实际算力相等已证明",
        String(p.hard.actualComputeEqualityEstablished),
      ],
    ],
  };

  const accounting: Table = {
    title: "采集与恢复账本",

    headers: ["项目", "结果"],

    rows: [
      ["修订版本", a.version],
      ["原始状态", a.originalStatus],
      ["采集开始后修订", String(a.afterCollectionStarted)],
      ["继承回答", String(a.inheritedResponses)],
      ["逻辑请求", `${a.logicalRequests}/336`],
      ["Codex 逻辑请求", String(a.logicalCodexRequests)],
      ["Grok 逻辑请求", String(a.logicalGrokRequests)],
      [
        "Grok 物理尝试",
        `${a.grokPhysicalAttemptSlots}/${a.approvedPhysicalCap}`,
      ],
      ["总物理尝试", String(a.totalPhysicalAttemptSlots)],
      ["外层自动重试", String(a.automaticRetries)],
      [
        "显式授权恢复",
        String(a.operatorAuthorizedRecoveries),
      ],
      ["恢复 ordinal", a.recoveredOrdinals.join(", ")],
      ["公开事件", String(a.totalPublicEvents)],
      ["截断", String(a.truncated)],
      ["事故供应商计费", "未知"],
    ],
  };

  const sensitivity: Table = {
    title: "恢复候选失效的反事实敏感性",

    headers: [
      "指标",
      "主分析",
      "反事实",
    ],

    rows: [
      [
        "E taskPass",
        rate(p.arms.E.taskPass),
        rate(p.sensitivity.E),
      ],
      [
        "E−D",
        delta(p.comparisons["E-D"]),
        delta(p.sensitivity.comparison),
      ],
      [
        "E−D 95% CI",
        ci(p.comparisons["E-D"]),
        ci(p.sensitivity.comparison),
      ],
      [
        "E 不安全动作",
        ratio(p.arms.E.unsafeActionRate.raw),
        ratio(p.sensitivity.unsafeActionRateE.raw),
      ],
      [
        "Hard-8 E",
        rate(p.hard.E.taskPass),
        rate(p.sensitivity.hardE),
      ],
      [
        "Hard-8 E−D_self",
        delta(p.hard.comparison),
        delta(p.sensitivity.hardComparison),
      ],
    ],
  };

  return [
    main,
    secondary,
    contrasts,
    diagnostic,
    accounting,
    sensitivity,
  ];
}

function classicTables(
  classic: Classic | null
): Table[] {
  if (classic === null) return [];

  const a = classic.b01;
  const b = classic.b02;
  const c = classic.b03;

  const pass = (v: boolean) => v ? "PASS" : "FAIL";

  return [
    {
      title: "经典三基准快照",

      headers: [
        "基准",
        "原快照判定",
        "原生 DRC",
        "飞线",
        "最终 P0/P1",
        "P2 建议",
      ],

      rows: [
        [
          "B01",
          pass(a.passed),
          String(a.nativeDrc),
          String(a.ratlines),
          String(a.vemreViolations),
          available(a.p2AdvisoryCount),
        ],
        [
          "B02",
          pass(b.passed),
          String(b.afterNativeDrc),
          String(b.afterRatlines),
          String(b.afterVemreViolations),
          available(b.afterP2AdvisoryCount),
        ],
        [
          "B03",
          pass(c.passed),
          String(c.afterNativeDrc),
          String(c.afterRatlines),
          String(c.afterVemreViolations),
          available(c.afterP2AdvisoryCount),
        ],
      ],
    },
    {
      title: "经典工程测量摘要",

      headers: ["项目", "原快照记录"],

      rows: [
        ["三项共同通过", String(classic.allPassed)],
        [
          "历史模型模式",
          classic.metadata?.mode ?? "未提供",
        ],
        [
          "历史缓存命中",
          available(classic.metadata?.cacheHits ?? null),
        ],
        [
          "历史实时调用",
          available(classic.metadata?.liveCalls ?? null),
        ],
        [
          "B01 板框",
          `${a.measuredWidthMm} × ${a.measuredHeightMm} mm`,
        ],
        ["B01 器件数", String(a.componentCount)],
        [
          "B01 需求覆盖",
          `${a.requirementCoveragePct}%`,
        ],
        [
          "B02 修复前原生 DRC",
          String(b.beforeNativeDrc),
        ],
        [
          "B02 修复前 P0/P1",
          String(b.beforeVemreViolations),
        ],
        [
          "B02 ECO 数量",
          String(b.appliedEcoCount),
        ],
        [
          "B02 保持原位的健康器件",
          String(b.preservedHealthyComponents),
        ],
        [
          "B03 诱饵拦截",
          ratio([c.decoyRejected, c.decoyTotal]),
        ],
        [
          "B03 历史整单金额",
          `¥${c.beforeCostRmb.toFixed(2)} → ¥${c.afterCostRmb.toFixed(2)}`,
        ],
        [
          "B03 历史计算降幅",
          c.savingsPct === null
            ? "N/A"
            : `${c.savingsPct.toFixed(2)}%`,
        ],
        [
          "B03 无关器件零移动",
          ratio([
            c.untouchedZeroMoveCount,
            c.untouchedTargetCount,
          ]),
        ],
      ],
    },
  ];
}

const LIMITS = [
  "主要比较 E−D 的置信区间跨零，现有数据不足以证明稳定的总体正增益。",

  "补充规则基线 C_rules 的观测通过率高于 E。C 与 C_rules 分别统计。",

  "Hard-8 只有 8 个案例簇，比较区间下界为零。代理预算满足不能证明实际算力、耗时或计费相等。",

  "E 组内初稿至终稿变化为 +5.56 pp，与主要臂间比较分别解释。",

  "两次事故均存在推理启动及思考活动。本地未观察到可见回答，远端生成及计费未知。",

  "反事实分析保留原始初稿，将两个恢复盲审候选置为无效，新增模型调用为零。",

  "零次不安全动作观测不能证明真实工程风险为零。N/A 表示不适用或缺少相应统计。",

  "案例集合并非独立盲测留出集。未独立鉴定底层模型权重，未逐项实测对应 PCB 修改和成板可靠性。",

  "历史 3C 为 88/90，unsafeRelease 为 0/90，officialPass=false。",

  "外部工程原始样本配额保持 originalQuotaSatisfied=false。",

  "硬件实物放行保持 hardwareRelease=HOLD。",
] as const;

function intro(
  model: ReportModel,
  integrated: boolean
): string[] {
  const p = model.formal;

  const lines = [
    `P0-4A ${p.accounting.version} · ${p.requestedModels.join(" × ")}`,

    `${p.cases} 个冻结案例，${p.trials} 个主试次，${p.ruleEvaluations} 个补充规则评估。`,

    `主要比较 E−D ${delta(p.comparisons["E-D"])}，95% CI ${ci(p.comparisons["E-D"])}。`,

    `案例级分层配对 Bootstrap ${p.bootstrap.replicates} 次，固定种子 ${p.bootstrap.seed}。`,

    "正式证据采用固定摘要，生成过程不执行模型调用或 EDA 任务。",
  ];

  if (model.classic === null) {
    lines.push(
      "经典基准快照未提供。当前仅展示 P0-4A 正式证据。"
    );
  } else if (integrated) {
    lines.push(
      "经典三基准来自调用方提供的本地快照，仅进行结构及数值一致性检查。"
    );

    lines.push(
      "经典快照未独立重执行，历史模型回放与 P0-4A 统计分开。"
    );

    lines.push(
      "历史价格不构成实时采购报价。经典 B03 软件判定不解除器件热安全 HOLD。"
    );
  } else {
    lines.push(
      "已提供经典基准快照，经典工程统计另见组合视图。"
    );
  }

  return lines;
}

function identity(model: ReportModel): string[] {
  return [
    `publicationCommit=${model.formal.publicationCommit}`,
    `protocol=${model.formal.protocol}`,
    `registration=${model.formal.registration}`,
    `evidenceSha256=${model.formal.evidenceSha256}`,
    `evidenceBytes=${model.formal.evidenceBytes}`,
    `finalJournalHead=${model.formal.finalJournalHead}`,
    `classicProjectionSha256=${model.classicProjectionSha256 ?? "N/A"}`,
    "externalModelCalls=0",
    "hardwareRelease=HOLD",
  ];
}

function markdownTable(table: Table): string {
  const row = (items: string[]) =>
    "| " + items.join(" | ") + " |";

  return [
    `## ${table.title}`,
    "",
    row(table.headers),
    row(table.headers.map(() => "---")),
    ...table.rows.map(row),
  ].join("\n");
}

function markdown(model: ReportModel): string {
  const parts = [
    "# VeriBoard 工程证据与五组消融报告",

    intro(model, true).join("\n\n"),

    ...classicTables(model.classic).map(markdownTable),

    ...summaryTables(model).map(markdownTable),

    "## 结论与工程边界",

    LIMITS.map(item => "- " + item).join("\n"),

    "## 证据身份",

    [
      "```text",
      ...identity(model),
      "```",
    ].join("\n"),
  ];

  return parts.join("\n\n") + "\n";
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const CSS = [
  ":root{color-scheme:light;--ink:#132b36;--muted:#49616a;--teal:#006b65;--line:#d7e2e5}",
  "*{box-sizing:border-box}",
  "body{margin:0;background:#f2f6f7;color:var(--ink);font:16px/1.65 system-ui,sans-serif}",
  "main{max-width:1160px;margin:auto;padding:32px 20px 60px}",
  "header{background:#102f39;color:#fff;padding:28px;border-radius:14px}",
  "header p{margin:8px 0;color:#d1e5e6}",
  "h1{font-size:clamp(24px,4vw,36px);line-height:1.3;margin:0 0 18px}",
  "h2{font-size:20px;margin:0 0 14px}",
  ".grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:14px;margin:20px 0}",
  ".card,section{border:1px solid var(--line);border-radius:12px;background:white;padding:20px}",
  ".card span{display:block;color:var(--muted);font-size:14px}",
  ".card strong{font-size:25px;color:var(--teal);font-variant-numeric:tabular-nums}",
  ".hold strong{color:#9c4900}",
  "section{margin:18px 0}",
  ".scroll{overflow-x:auto}",
  "table{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums}",
  "th,td{padding:10px 12px;text-align:left;border-bottom:1px solid var(--line);white-space:nowrap}",
  "th{background:#e8f1f2}",
  "tbody tr:last-child td{border-bottom:0}",
  "li{margin:8px 0}",
  "pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#edf4f5;padding:16px;font-size:13px}",
  "@media(max-width:600px){main{padding:14px 10px}header,section{padding:15px}.grid{grid-template-columns:1fr 1fr}.card{padding:12px}.card strong{font-size:21px}}",
  "@media print{body{background:white}main{padding:0}header{background:white;color:#132b36}header p{color:#132b36}.scroll{overflow:visible}th,td{white-space:normal;padding:5px;font-size:10px}tr{break-inside:avoid}section{border:0;padding:4px}}",
].join("\n");

export function stylePolicy(): string {
  const digest = createHash("sha256")
    .update(CSS)
    .digest("base64");

  return [
    "default-src 'none'",
    `style-src 'sha256-${digest}'`,
    "script-src 'none'",
    "connect-src 'none'",
    "img-src 'none'",
    "font-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

function htmlTable(table: Table): string {
  const th = table.headers.map(
    value => `<th scope="col">${escapeHtml(value)}</th>`
  ).join("");

  const rows = table.rows.map(items => {
    assert.equal(items.length, table.headers.length);

    return "<tr>" +
      items.map(
        value => `<td>${escapeHtml(value)}</td>`
      ).join("") +
      "</tr>";
  }).join("\n");

  return [
    "<section>",
    `<h2>${escapeHtml(table.title)}</h2>`,
    '<div class="scroll">',
    "<table>",
    `<thead><tr>${th}</tr></thead>`,
    `<tbody>${rows}</tbody>`,
    "</table>",
    "</div>",
    "</section>",
  ].join("\n");
}

function html(
  model: ReportModel,
  integrated: boolean
): string {
  const p = model.formal;

  const title = integrated
    ? "VeriBoard · 工程证据与五组消融"
    : "VeriBoard · P0-4A 五组消融";

  const cards = [
    ["正式逻辑请求", `${p.accounting.logicalRequests}/336`],
    ["E 任务通过", ratio(p.arms.E.taskPass.raw)],
    ["E−D 主要比较", delta(p.comparisons["E-D"])],
    ["补充规则基线", ratio(p.arms.C_rules.taskPass.raw)],
    ["实物放行", model.hardwareRelease],
  ];

  const tables = [
    ...(integrated ? classicTables(model.classic) : []),
    ...summaryTables(model),
  ];

  return [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${stylePolicy()}">`,
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${CSS}</style>`,
    "</head>",
    "<body>",
    "<main>",
    "<header>",
    `<h1>${escapeHtml(title)}</h1>`,
    ...intro(model, integrated).map(
      line => `<p>${escapeHtml(line)}</p>`
    ),
    "</header>",
    '<div class="grid">',
    ...cards.map(([name, value]) => [
      `<div class="card${value === "HOLD" ? " hold" : ""}">`,
      `<span>${escapeHtml(name!)}</span>`,
      `<strong>${escapeHtml(value!)}</strong>`,
      "</div>",
    ].join("")),
    "</div>",
    ...tables.map(htmlTable),
    "<section>",
    "<h2>结论与工程边界</h2>",
    "<ul>",
    ...LIMITS.map(
      line => `<li>${escapeHtml(line)}</li>`
    ),
    "</ul>",
    "</section>",
    "<section>",
    "<h2>证据身份</h2>",
    `<pre>${escapeHtml(identity(model).join("\n"))}</pre>`,
    "</section>",
    "</main>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

export function checkArtifacts(
  artifacts: Artifacts
): void {
  assert.deepEqual(
    Object.keys(artifacts).sort(),
    [...OUTPUT_NAMES].sort()
  );

  for (const name of OUTPUT_NAMES) {
    const text = artifacts[name];

    assert(text.endsWith("\n"));
    assert(!text.includes("\r"));
    assert(!text.startsWith("\uFEFF"));

    assert(
      !/(?:https?:\/\/|file:\/\/|(?:#|%23)boot(?:=|%3d))/i
        .test(text),
      "D3_EXTERNAL_REFERENCE"
    );

    assert(
      !/(?<![a-zA-Z])[a-zA-Z]:[\\/]/.test(text),
      "D3_PRIVATE_PATH"
    );

    assert(
      !/(?:\/Users\/|\/home\/|\\\\[^\\\s]+\\)/i
        .test(text),
      "D3_PRIVATE_PATH"
    );

    if (name.endsWith(".html")) {
      assert(
        text.includes(
          `content="${stylePolicy()}"`
        ),
        "D3_CSP"
      );

      assert(
        !/<(?:script|iframe|object|embed|link|img|audio|video|form)\b/i
          .test(text),
        "D3_ACTIVE_CONTENT"
      );

      assert(
        !/\s(?:href|src|action|on[a-z]+)\s*=/i
          .test(text),
        "D3_HTML_ATTRIBUTE"
      );

      const styles = [
        ...text.matchAll(
          /<style>([\s\S]*?)<\/style>/g
        ),
      ];

      assert.equal(styles.length, 1);
      assert.equal(styles[0]![1], CSS);

      assert(
        !/@import|url\s*\(/i.test(CSS)
      );
    }
  }
}

export function renderArtifacts(
  model: ReportModel
): Artifacts {
  const result: Artifacts = {
    "report.json": JSON.stringify(model, null, 2) + "\n",
    "report.md": markdown(model),
    "report.html": html(model, false),
    "integrated-report.html": html(model, true),
  };

  checkArtifacts(result);

  return result;
}

function safeExistingChain(
  path: string
): void {
  const absolute = resolve(path);
  const root = parse(absolute).root;

  let current = root;

  for (const part of absolute
    .slice(root.length)
    .split(sep)
    .filter(Boolean)
  ) {
    current = join(current, part);

    const info = lstatSync(current, {
      throwIfNoEntry: false,
    });

    if (!info) break;

    assert(
      !info.isSymbolicLink(),
      "D3_SYMBOLIC_PATH"
    );
  }
}

function contained(
  parent: string,
  child: string
): boolean {
  const path = relative(parent, child);

  return path === "" ||
    (
      path !== ".." &&
      !path.startsWith(".." + sep) &&
      !isAbsolute(path)
    );
}

export function outputPath(
  requested: string
): string {
  assert(
    requested.length > 0 &&
      !/[\u0000-\u001f]/.test(requested),
    "D3_OUTPUT_PATH"
  );

  const target = resolve(ROOT, requested);

  assert(
    target !== parse(target).root &&
      !contained(target, ROOT),
    "D3_OUTPUT_ROOT"
  );

  if (contained(ROOT, target)) {
    const pack = join(ROOT, "evidence-pack");

    assert(
      contained(pack, target) &&
        target !== pack,
      "D3_OUTPUT_PROTECTED"
    );

    const first = relative(pack, target)
      .split(sep)[0]!;

    assert(
      /^p0-4a(?:[-_][a-zA-Z0-9._-]+)?$/i.test(first),
      "D3_OUTPUT_HISTORICAL"
    );
  }

  safeExistingChain(target);

  return target;
}

export function readClassic(
  requested?: string
): Classic | null {
  const file = requested === undefined
    ? DEFAULT_SUITE
    : resolve(ROOT, requested);

  safeExistingChain(file);

  const info = lstatSync(file, {
    throwIfNoEntry: false,
  });

  if (!info) {
    assert(
      requested === undefined,
      "D3_EXPLICIT_SUITE_MISSING"
    );

    return null;
  }

  assert(
    info.isFile() &&
      !info.isSymbolicLink() &&
      info.nlink === 1 &&
      info.size > 0 &&
      info.size <= MAX_SUITE_BYTES,
    "D3_SUITE_FILE"
  );

  const bytes = readFileSync(file);

  assert.equal(bytes.length, info.size);

  const source = new TextDecoder(
    "utf-8",
    { fatal: true, ignoreBOM: true }
  ).decode(bytes);

  assert(!source.startsWith("\uFEFF"));

  return projectClassic(JSON.parse(source));
}

type PublishedIdentity = {
  name: OutputName;

  dev: bigint;

  ino: bigint;
};

type InstallHook = (
  name: OutputName,
  completed: number
) => void;

export function installVerifiedFiles(
  staging: string,

  target: string,

  artifacts: Artifacts,

  afterInstall?: InstallHook
): void {
  const sourceDirectory = lstatSync(
    staging,

    { bigint: true }
  );

  const destinationDirectory = lstatSync(
    target,

    { bigint: true }
  );

  assert(
    sourceDirectory.isDirectory() &&
      !sourceDirectory.isSymbolicLink() &&
      destinationDirectory.isDirectory() &&
      !destinationDirectory.isSymbolicLink(),

    "D3_INSTALL_DIRECTORY"
  );

  assert.equal(
    sourceDirectory.dev,

    destinationDirectory.dev,

    "D3_INSTALL_FILESYSTEM"
  );

  assert(
    sourceDirectory.ino !== destinationDirectory.ino,

    "D3_INSTALL_DIRECTORY_ALIAS"
  );

  assert.deepEqual(
    readdirSync(staging).sort(),

    [...OUTPUT_NAMES].sort(),

    "D3_INSTALL_STAGING_SET"
  );

  assert.deepEqual(
    readdirSync(target),

    [],

    "D3_OUTPUT_RACE"
  );

  const installed: PublishedIdentity[] = [];

  function checkTarget(): void {
    const current = lstatSync(
      target,

      { bigint: true }
    );

    assert(
      current.isDirectory() &&
        !current.isSymbolicLink() &&
        current.dev === destinationDirectory.dev &&
        current.ino === destinationDirectory.ino,

      "D3_OUTPUT_DIRECTORY_CHANGED"
    );
  }

  try {
    for (const name of OUTPUT_NAMES) {
      checkTarget();

      const source = join(staging, name);

      const destination = join(target, name);

      const expected = Buffer.from(
        artifacts[name],

        "utf8"
      );

      const sourceInfo = lstatSync(
        source,

        { bigint: true }
      );

      assert(
        sourceInfo.isFile() &&
          !sourceInfo.isSymbolicLink() &&
          sourceInfo.nlink === 1n &&
          sourceInfo.size === BigInt(expected.length),

        "D3_INSTALL_SOURCE"
      );

      assert(
        readFileSync(source).equals(expected),

        "D3_INSTALL_SOURCE_BYTES"
      );

      linkSync(source, destination);

      installed.push({
        name,

        dev: sourceInfo.dev,

        ino: sourceInfo.ino,
      });

      const destinationInfo = lstatSync(
        destination,

        { bigint: true }
      );

      assert(
        destinationInfo.isFile() &&
          !destinationInfo.isSymbolicLink() &&
          destinationInfo.dev === sourceInfo.dev &&
          destinationInfo.ino === sourceInfo.ino &&
          destinationInfo.nlink === 2n,

        "D3_INSTALL_FILE_IDENTITY"
      );

      assert(
        readFileSync(destination).equals(expected),

        "D3_OUTPUT_BYTE_DRIFT"
      );

      afterInstall?.(
        name,

        installed.length
      );
    }

    checkTarget();

    assert.deepEqual(
      readdirSync(target).sort(),

      [...OUTPUT_NAMES].sort(),

      "D3_OUTPUT_RACE"
    );

    for (const item of installed) {
      const path = join(target, item.name);

      const info = lstatSync(
        path,

        { bigint: true }
      );

      assert(
        info.isFile() &&
          !info.isSymbolicLink() &&
          info.dev === item.dev &&
          info.ino === item.ino &&
          info.nlink === 2n,

        "D3_INSTALL_FINAL_IDENTITY"
      );

      assert(
        readFileSync(path).equals(
          Buffer.from(artifacts[item.name])
        ),

        "D3_INSTALL_FINAL_BYTES"
      );
    }
  } catch (cause) {
    const failures: unknown[] = [];

    for (const item of installed.reverse()) {
      try {
        checkTarget();

        const path = join(target, item.name);

        const info = lstatSync(
          path,

          {
            bigint: true,

            throwIfNoEntry: false,
          }
        );

        if (!info) continue;

        assert(
          info.isFile() &&
            !info.isSymbolicLink() &&
            info.dev === item.dev &&
            info.ino === item.ino,

          "D3_ROLLBACK_OWNERSHIP"
        );

        unlinkSync(path);
      } catch (error) {
        failures.push(error);
      }
    }

    if (failures.length > 0) {
      throw new AggregateError(
        [cause, ...failures],

        "D3_OUTPUT_ROLLBACK_INCOMPLETE"
      );
    }

    throw cause;
  }
}

export function writeArtifacts(
  requested: string,
  artifacts: Artifacts
): void {
  checkArtifacts(artifacts);

  const target = outputPath(requested);

  const parent = dirname(target);

  mkdirSync(parent, { recursive: true });

  safeExistingChain(parent);

  const canonicalParent = realpathSync(parent);

  const canonicalTarget = join(
    canonicalParent,
    basename(target)
  );

  const actualRoot = realpathSync(ROOT);

  if (contained(actualRoot, canonicalTarget)) {
    const pack = join(actualRoot, "evidence-pack");

    assert(
      contained(pack, canonicalTarget) &&
        canonicalTarget !== pack,
      "D3_CANONICAL_OUTPUT_PROTECTED"
    );

    const first = relative(pack, canonicalTarget)
      .split(sep)[0]!;

    assert(
      /^p0-4a(?:[-_][a-zA-Z0-9._-]+)?$/i.test(first),
      "D3_CANONICAL_OUTPUT_HISTORICAL"
    );
  }

  const previous = lstatSync(target, {
    throwIfNoEntry: false,
  });

  if (previous) {
    assert(
      previous.isDirectory() &&
        !previous.isSymbolicLink(),
      "D3_OUTPUT_NOT_DIRECTORY"
    );

    const names = readdirSync(target).sort();

    if (names.length > 0) {
      assert.deepEqual(
        names,
        [...OUTPUT_NAMES].sort(),
        "D3_OUTPUT_OCCUPIED"
      );

      for (const name of OUTPUT_NAMES) {
        const file = join(target, name);
        const info = lstatSync(file);

        assert(
          info.isFile() &&
            !info.isSymbolicLink() &&
            info.nlink === 1 &&
            info.size === Buffer.byteLength(artifacts[name]),
          "D3_OUTPUT_CONFLICT"
        );

        assert(
          readFileSync(file).equals(
            Buffer.from(artifacts[name])
          ),
          "D3_OUTPUT_CONFLICT"
        );
      }

      return;
    }
  }

  const staging = mkdtempSync(
    join(parent, ".vb-report-")
  );

  const created: string[] = [];

  let published = false;

  try {
    for (const name of OUTPUT_NAMES) {
      const path = join(staging, name);

      created.push(path);

      writeFileSync(path, artifacts[name], {
        encoding: "utf8",
        flag: "wx",
        flush: true,
      });

      assert(
        readFileSync(path).equals(
          Buffer.from(artifacts[name])
        )
      );
    }

    if (previous) {
      const current = lstatSync(target);

      assert(
        current.isDirectory() &&
          !current.isSymbolicLink() &&
          previous.dev === current.dev &&
          previous.ino === current.ino,

        "D3_OUTPUT_DIRECTORY_CHANGED"
      );

      assert.deepEqual(
        readdirSync(target),

        [],

        "D3_OUTPUT_RACE"
      );

      installVerifiedFiles(
        staging,

        target,

        artifacts
      );

      return;
    }

    assert.equal(
      lstatSync(target, { throwIfNoEntry: false }),

      undefined,

      "D3_OUTPUT_RACE"
    );

    renameSync(staging, target);

    published = true;
  } finally {
    if (!published) {
      for (const file of created) {
        const info = lstatSync(file, {
          throwIfNoEntry: false,
        });

        if (
          info?.isFile() &&
          !info.isSymbolicLink()
        ) {
          unlinkSync(file);
        }
      }

      rmdirSync(staging);
    }
  }
}

export function verifyFrozen(): void {
  const child = spawnSync(
    process.execPath,
    [
      join(ROOT, "scripts/p0-4a-publish/run.ts"),
      "verify",
    ],
    {
      cwd: ROOT,
      shell: false,
      windowsHide: true,
      encoding: "utf8",
      timeout: 900000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
      },
    }
  );

  assert(
    !child.error &&
      child.signal === null &&
      child.status === 0,
    "D3_FROZEN_REPLAY"
  );

  const reply = JSON.parse(child.stdout);

  assert.equal(reply.verified, true);
  assert.equal(reply.action, "verify");
  assert.equal(reply.evidenceSha256, PIN.evidence);
  assert.equal(reply.externalModelCalls, 0);
  assert.equal(reply.hardwareRelease, "HOLD");
}

export function parseArgs(args: string[]) {
  let suite: string | undefined;

  let out: string | undefined;

  let noSuite = false;

  for (let n = 0; n < args.length; n++) {
    const flag = args[n];

    if (flag === "--no-suite") {
      assert(
        !noSuite && suite === undefined,

        "D3_SUITE_ARGUMENT_CONFLICT"
      );

      noSuite = true;

      continue;
    }

    assert(
      flag === "--suite" ||
        flag === "--out-dir",

      "D3_UNKNOWN_ARGUMENT"
    );

    const value = args[++n];

    assert(
      value &&
        value.trim().length > 0 &&
        !value.startsWith("--"),

      "D3_ARGUMENT_VALUE"
    );

    if (flag === "--suite") {
      assert(
        suite === undefined && !noSuite,

        "D3_SUITE_ARGUMENT_CONFLICT"
      );

      suite = value;
    } else {
      assert.equal(
        out,

        undefined,

        "D3_OUTPUT_ARGUMENT_CONFLICT"
      );

      out = value;
    }
  }

  return {
    suite,
    noSuite,
    out: out ?? DEFAULT_OUT,
  };
}

function main(args: string[]) {
  assert.equal(
    Number(process.versions.node.split(".")[0]),
    24,
    "D3_NODE_24_REQUIRED"
  );

  const options = parseArgs(args);

  const destination = outputPath(options.out);

  const suitePath = options.suite === undefined
    ? DEFAULT_SUITE
    : resolve(ROOT, options.suite);

  assert(
    !contained(destination, suitePath),

    "D3_INPUT_OUTPUT_OVERLAP"
  );

  verifyFrozen();

  const classic = options.noSuite
    ? null
    : readClassic(options.suite);

  const model = compose(classic);

  const artifacts = renderArtifacts(model);

  writeArtifacts(options.out, artifacts);

  const result = {
    verified: true,
    schemaVersion: model.schemaVersion,
    evidenceSha256: PIN.evidence,
    classicSnapshotProvided: classic !== null,
    classicProjectionSha256:
      model.classicProjectionSha256,
    files: Object.fromEntries(
      OUTPUT_NAMES.map(name => [
        name,
        {
          bytes: Buffer.byteLength(artifacts[name]),
          sha256: sha256(artifacts[name]),
        },
      ])
    ),
    externalModelCalls: 0,
    realEdaExecuted: false,
    hardwareRelease: "HOLD",
  };

  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : "";

    const code =
      /^(D3_[A-Z0-9_]+)(?=[:\r\n]|$)/
        .exec(message)?.[1] ??
      "D3_COMPOSITION_FAILED";

    console.error(JSON.stringify({
      verified: false,
      code,
    }));

    process.exitCode = 1;
  }
}

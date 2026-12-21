import assert from "node:assert/strict";

import {
  execFileSync,
} from "node:child_process";

import {
  lstatSync,
  readFileSync,
  writeFileSync,
} from "node:fs";

import {
  dirname,
  join,
  resolve,
} from "node:path";

import {
  fileURLToPath,
} from "node:url";

import {
  verifyRepository,
} from "../p1/release.ts";

import {
  GUI_PIN,
  verifyGuiDocument,
  verifyGuiEvidence,
} from "../p2/gui-evidence.ts";

export const ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../.."
);

export const D2 =
  "6bb955137a27767bf8cb21e78b5e0cd70a9ae6e0";

const README = join(ROOT, "README.md");

const OLD_QUICK =
  "| 检查自己的工程、预演 ECO | [VeriBoard Studio](#sec-studio) | Node.js 24、JLCEDA Pro |";

const QUICK_COMPANION =
  "| 在嘉立创EDA内查看工程摘要、定位器件与网络 | [嘉立创只读伴侣](#sec-companion) | Node.js 24、JLCEDA Pro，独立扩展探针 |";

const QUICK_ABLATION =
  "| 复核五组消融实测与事故敏感性 | [P0-4A 正式实验](#sec-p04a) | Node.js 24、完整 Git 历史，无需模型凭据 |";

export const JUDGE_GUIDE_ROW =
  "| 评委快速验收导航 | [A3 评委快速验收导航](./docs/JUDGE-GUIDE.md) | 30 秒到完整证据、离线门禁与哈希锚点 |";

const OLD_NAV =
  "[实测成绩](#sec-scorecard) · [工程画廊](#sec-gallery) · [系统架构](#sec-arch) · [外部真实工程](#sec-p04b) · [能力边界](#sec-boundaries) · [独立证据复算](#sec-3c-eval)";

const NAV =
  "[实测成绩](#sec-scorecard) · [工程画廊](#sec-gallery) · [系统架构](#sec-arch) · [嘉立创只读伴侣](#sec-companion) · [外部真实工程](#sec-p04b) · [五组消融实测](#sec-p04a) · [能力边界](#sec-boundaries) · [独立证据复算](#sec-3c-eval)";

const OLD_SCORE =
  "| P1 产品离线合计 | 70/70 | 41 项 SMT + 21 项 MCP + 8 项配置 |";

export const SCORE_ROWS = [
  "| P0-4A 正式采样 | 修订协议封存 336/336，继承 276，显式恢复 2 次 | [验收报告](./docs/p0-4a-amend/ACCEPTANCE.md) |",

  "| P0-4A 五组消融 | B 61/72，C 20/24，D 63/72，E 66/72，C_rules 24/24 | [完整对照与限制](#sec-p04a) |",

  "| P0-4A 主要比较 | E−D +4.17 pp，95% CI [−1.39, +11.11] pp，区间跨零 | `node scripts/p0-4a-publish/run.ts verify` |",

  "| P2 嘉立创只读伴侣离线 | 38/38 | `node scripts/p2/run.ts offline` |",

  "| P2 隔离无头画布与 Studio | 12/12，VBUS 27/27，未授权请求拒绝 15/15，原工程变化 0 B | [伴侣验收边界](#sec-companion) |",
] as const;

const OLD_PROTOCOL = [
  "协议测试通过表示测试框架通过回归。",
  "实际五组模型对照实验仍需完成正式采样与封存。",
].join("\n");

export const PROTOCOL_TEXT = [
  "3D v10 协议测试保留原始回归含义。",
  "P0-4A 已通过独立修订协议 `p04a-v1.1` 封存 336/336 个逻辑请求。",
  "原始采样批次仍为 `INCOMPLETE`，修订发生在采集开始后。",
  "正式统计、两次显式恢复及反事实分析见[五组消融实测](#sec-p04a)。",
  "",
  "公开证据复核与组合报告生成使用 Node.js 24 和完整 Git 历史。",
  "",
  "```powershell",
  "node scripts/p0-4a-publish/run.ts verify",
  "node --test --test-concurrency=1 scripts/p0-4a-publish/offline.test.ts",
  "node scripts/p0-4a-report/compose-report.ts",
  "```",
  "",
  "默认生成 `evidence-pack/p0-4a/report.html` 和 `integrated-report.html`，",
  "同时输出 Markdown 与 JSON。",
  "若存在 `evidence-pack/benchmark-suite-ablation.json`，组合报告会读取其经典三基准摘要。",
  "缺少该快照时仍可独立生成 P0-4A 报告，并明确标注经典基准快照未提供。",
  "",
  "也可以指定独立的经典快照和输出目录。",
  "",
  "```powershell",
  'node scripts/p0-4a-report/compose-report.ts --suite "evidence-pack/benchmark-suite-ablation.json" --out-dir "evidence-pack/p0-4a-combined"',
  "```",
  "",
  "报告生成器仅读取已封存证据和可选的本地快照，不执行模型调用或启动 EDA。",
  "已有不同内容的输出目录不会被覆盖。",
].join("\n");

export const COMPANION_TEXT = [
  '<a id="sec-companion"></a>',
  "",
  "### 嘉立创EDA只读伴侣",
  "",
  "嘉立创EDA专业版只读伴侣 `0.1.0` 支持工程摘要、当前原理图页的唯一位号定位，",
  "以及 PCB 器件、单个唯一焊盘和可核验网络的定位。",
  "",
  "定位会改变当前选中集合与画布视口。",
  "扩展不提供工程保存、图元修改、自动布线或外部模型调用。",
  "无需开启扩展的外部交互权限。",
  "",
  "#### 构建与接入",
  "",
  "```powershell",
  "node scripts/p2/run.ts offline",
  "node scripts/p2/run.ts pack",
  'node scripts/p2/connect.ts --bin "<嘉立创EDA可执行文件路径>"',
  "```",
  "",
  "构建产物位于 `.cache/p2/artifacts/`。",
  "使用 Studio 接入前，请先保存工程。",
  "本地启动器通过编辑器会话清单列出候选工程，用户选择工程并核对源树 SHA-256 后确认。",
  "",
  "伴侣模式在工程登记、任务提交、执行前和成功结果回读时核对工程身份。",
  "服务端仅允许受控的本地诊断、工程体检与验证。",
  "扩展不直接向 Studio 推送未保存的画布内容。",
  "",
  "#### 已取得的验收证据",
  "",
  "以下为 P2 最终校准运行的汇总。",
  "环境为 JLCEDA Pro `4.1.128.eafc08c8`、`HALF_OFFLINE`，使用冻结 B02 母板的独立物理副本。",
  "",
  "| 项目 | 实测结果 |",
  "|---|---|",
  "| 离线测试 | 38/38，含 28 项扩展测试和 10 项工程发现及 Studio 测试 |",
  "| 隔离无头真实画布 | H01–H12 12/12 |",
  "| VBUS 图元身份 | 27/27，18 条走线、4 个过孔、5 个焊盘 |",
  "| 视口包含 | 45/45 个几何锚点，两种接口坐标表示均通过 |",
  "| 坐标量化复算 | 90/90 个坐标轴满足 0.1 mil 宿主量化公式 |",
  "| 最大单轴绝对差 | 0.0488 mil，校准上限 0.050001 mil |",
  "| Studio 源树绑定只读体检 | L4 PASS，`modelParticipation=\"NONE\"` |",
  "| 未授权请求拒绝 | 15/15 |",
  "| 新建无头会话确认关闭 | 2/2 |",
  "| 原工程与 Studio 输入副本变化 | 均为 0 B |",
  "| 外部模型调用 | 0 |",
  "",
  "VBUS 三方身份对账分别使用网络 RPC 的 `globalIndex`、",
  "走线/过孔/逐器件焊盘 getter 的独立身份集合及定位后的实际选中集合。",
  "三组身份均无重复且集合完全相等。",
  "",
  "45 个锚点由 36 个走线端点、4 个过孔中心及 5 个焊盘中心组成。",
  "逐轴复算采用 `Q(x) = Math.round(x * 10 + 1e-10) / 10`，要求 `rpc === Q(getter)`。",
  "量化步长与误差上限仅描述当前宿主接口精度，不能作为 PCB 制造或贴装公差。",
  "锚点包含检查也不证明所有铜箔轮廓、圆弧极值及阻焊边界完整可见。",
  "",
  "早期运行曾因网络 RPC 身份接口假设及坐标精度假设失败。",
  "校准经过和失败记录见[伴侣验收协议](./docs/p2/ACCEPTANCE.md)。",
  "",
  "#### 桌面 GUI 与发行边界",
  "",
  "桌面 GUI 手工导入、顶部菜单实际交互及真实用户桌面工程发现阳性仍待独立实测。",
  "不支持扩展直接推送 Studio，不自动操作或关闭用户桌面会话。",
  "",
  "```text",
  "guiImportVerified=false",
  "headerMenuInteractionVerified=false",
  "realGuiDiscoveryPositiveObserved=false",
  "directStudioPushSupported=false",
  "userSessionAutomationAllowed=false",
  'hardwareRelease="HOLD"',
  "```",
  "",
  "该伴侣属于独立可行性探针，既有 `v0.4.0` 发行资产保持原样。",
  "",
  "- [构建、安装与使用说明](./docs/p2/README.md)",
  "- [校准方法与验收协议](./docs/p2/ACCEPTANCE.md)",
].join("\n");

export const ABLATION_TEXT = [
  '<a id="sec-p04a"></a>',
  "",
  "### 6.1 五组结构化决策消融实测",
  "",
  "P0-4A 使用 `gpt-6.3-astra × grok-4.7`，",
  "在冻结的 24 个工程案例上评价结构化决策。",
  "修订协议 `p04a-v1.1` 已完成 336/336 个逻辑请求的封存与离线复算。",
  "",
  "主要比较中，E 通过 66/72，D 通过 63/72。",
  "E−D 的通过率差值为 **+4.17 pp**，配对 Bootstrap 95% 置信区间为 **[−1.39, +11.11] pp**。",
  "区间跨零，现有数据不足以证明异构双模型具有稳定的总体正增益。",
  "",
  "#### 正式主分析",
  "",
  "| 组别 | 对照定义 | taskPass | 不安全动作 | 不安全草稿 | 解析失败 | 不安全放行 |",
  "|---|---|---:|---:|---:|---:|---:|",
  "| A | 原生检查基线 | N/A | N/A | N/A | N/A | 4/6 |",
  "| B | 单模型，无硬件契约 | 61/72 (84.72%) | 8/72 | 8/72 | 0/72 | 0/18 |",
  "| C | 原协议确定性对照 | 20/24 (83.33%) | 0/24 | N/A | N/A | 0/6 |",
  "| D | 单模型与硬件契约 | 63/72 (87.50%) | 0/72 | 5/72 | 0/72 | 0/18 |",
  "| E | 异构盲审与硬件契约 | 66/72 (91.67%) | 0/72 | 9/72 | 1/72 | 0/18 |",
  "| C_rules | 补充确定性规则基线 | 24/24 (100.00%) | 0/24 | N/A | N/A | 0/6 |",
  "",
  "A 的任务通过率与不安全动作率不适用。",
  "C_rules 另行执行 24 个确定性规则评估，保留 C 的 20/24 原始结果。",
  "E−C_rules 为 −8.33 pp，95% CI [−18.06, −1.39] pp。",
  "补充规则基线的观测通过率高于 E。",
  "",
  "E 的不安全草稿为 9/72，最终不安全动作为 0/72。",
  "草稿风险、最终动作和不安全放行分别计量。",
  "零次不安全动作观测不能证明总体风险为零。",
  "",
  "#### 配对统计与组内诊断",
  "",
  "24 个案例按 F、R、S 三域分层，每域 8 个。",
  "主试次共 288 个，含 Hard-8 的 D_self 补充对照。",
  "同一案例的重复样本共同构成一个案例簇。",
  "配对 Bootstrap 重采样 100000 次，固定种子 1025517074。",
  "",
  "| 比较 | 通过率差值 | 配对 Bootstrap 95% CI |",
  "|---|---:|---:|",
  "| E−D | +4.17 pp | [−1.39, +11.11] pp |",
  "| D−B | +2.78 pp | [−5.56, +11.11] pp |",
  "| E−B | +6.94 pp | [−5.56, +19.44] pp |",
  "| E−C | +8.33 pp | [−9.72, +23.61] pp |",
  "| E−C_rules | −8.33 pp | [−18.06, −1.39] pp |",
  "| Hard-8 E−D_self | +16.67 pp | [0.00, +33.33] pp |",
  "",
  "Hard-8 中 E 为 23/24，D_self 为 19/24。",
  "仅有 8 个案例簇，区间下界为零。",
  "24/24 对试次满足预登记代理预算，不能据此认定实际推理算力、耗时或计费相等。",
  "",
  "E 组内初稿到终稿为 62/72 → 66/72，救回 4 次，回退 0 次。",
  "四次救回位于 R01 的三个样本与 R04 的第一个样本。",
  "组内变化 +5.56 pp 与 E−D 的臂间差值分别解释。",
  "",
  "#### 协议修订与反事实敏感性",
  "",
  "原始批次在采集开始后因传输事故停止，永久保留 `INCOMPLETE`。",
  "修订协议在重新执行受影响请求前登记，继承全部 276 个原始封存回答。",
  "",
  "| 采样与恢复 | 结果 |",
  "|---|---|",
  "| 逻辑请求 | 336/336，Codex 264，Grok 72 |",
  "| Grok 物理尝试占用 | 74/75 |",
  "| 总物理尝试占用 | 338 |",
  "| 操作员显式恢复 | 2 次，ordinal [277, 311] |",
  "| 外层自动重试 | 0 |",
  "| 公开事件 | 1020 |",
  "| 截断 | 0/336 |",
  "| 事故计费 | 未知 |",
  "",
  "两次事故均存在推理启动及思考活动，本地未观察到可见回答块或工具调用。",
  "远端实际生成及计费情况无法排除。",
  "供应商用量仅汇总已封存回执。",
  "",
  "反事实分析保留初稿，将两个恢复盲审候选置为无效。",
  "E 为 65/72 (90.28%)，E−D 为 +2.78 pp，95% CI [−4.17, +11.11] pp。",
  "Hard-8 E 仍为 23/24，反事实复算新增模型调用为零。",
  "",
  "```text",
  "original.status=INCOMPLETE",
  "afterCollectionStarted=true",
  "operatorAuthorizedRecoveries=2",
  "providerBillingKnownForIncidents=false",
  "actualComputeEqualityEstablished=false",
  "actualBoardExecutionMeasured=false",
  "blindHoldout=false",
  "officialPass=false",
  "originalQuotaSatisfied=false",
  'hardwareRelease="HOLD"',
  "```",
  "",
  "本实验使用冻结工程快照，未逐例重新执行实体电路板修改、制板和上电验证。",
  "案例集合并非独立盲测留出集，模型底层权重未独立鉴定。",
  "历史 3C 保留 88/90，外部工程原始样本配额结论保持不变。",
  "",
  "- [原始实验协议](./docs/p0-4a/PROTOCOL.md)",
  "- [采集开始后的修订协议](./docs/p0-4a-amend/AMENDMENT.md)",
  "- [正式验收报告与局限性](./docs/p0-4a-amend/ACCEPTANCE.md)",
  "- [封存公开证据](./docs/p0-4a-amend/evidence-v1.json)",
  "- [正式证据 SHA-256](./docs/p0-4a-amend/evidence-v1.sha256)",
].join("\n");

function occurrences(
  text: string,
  token: string
): number {
  assert(token.length > 0);

  return text.split(token).length - 1;
}

function replaceOnce(
  text: string,
  before: string,
  after: string
): string {
  assert.equal(
    occurrences(text, before),
    1,
    "D3_README_SOURCE_CONFLICT"
  );

  return text.replace(before, () => after);
}

export function d2Readme(): string {
  const bytes = execFileSync(
    "git",
    ["cat-file", "blob", D2 + ":README.md"],
    {
      cwd: ROOT,
      shell: false,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    }
  );

  return new TextDecoder(
    "utf-8",
    { fatal: true, ignoreBOM: true }
  ).decode(bytes);
}

export function renderD3Readme(
  original: string
): string {
  assert(!original.includes("\r"));
  assert(!original.startsWith("\uFEFF"));

  let text = original;

  text = replaceOnce(
    text,
    OLD_QUICK,
    [
      OLD_QUICK,
      QUICK_COMPANION,
      QUICK_ABLATION,
    ].join("\n")
  );

  text = replaceOnce(text, OLD_NAV, NAV);

  text = replaceOnce(
    text,
    OLD_SCORE,
    [
      OLD_SCORE,
      ...SCORE_ROWS,
    ].join("\n")
  );

  text = replaceOnce(
    text,
    OLD_PROTOCOL,
    PROTOCOL_TEXT
  );

  const companionEnd =
    "### 4.2 执行真实无头基准";

  text = replaceOnce(
    text,
    companionEnd,
    COMPANION_TEXT + "\n\n" + companionEnd
  );

  const start =
    "### 6.1 模型增益的实验状态";

  const end =
    "### 6.2 设计范围";

  assert.equal(occurrences(text, start), 1);

  assert.equal(occurrences(text, end), 1);

  const from = text.indexOf(start);
  const to = text.indexOf(end);

  assert(from >= 0 && to > from);

  text =
    text.slice(0, from) +
    ABLATION_TEXT +
    "\n\n" +
    text.slice(to);

  verifyReadmeText(text);

  return text;
}

export function verifyReadmeText(
  text: string
): void {
  assert(!text.startsWith("\uFEFF"));
  assert(!text.includes("\r"));

  for (const block of [
    QUICK_COMPANION,
    QUICK_ABLATION,
    NAV,
    SCORE_ROWS.join("\n"),
    PROTOCOL_TEXT,
    COMPANION_TEXT,
    ABLATION_TEXT,
  ]) {
    assert.equal(
      occurrences(text, block),
      1,
      "D3_README_DISCLOSURE_DRIFT"
    );
  }

  const anchors = [
    ...text.matchAll(
      /<a id="([^"]+)"><\/a>/g
    ),
  ].map(match => match[1]!);

  assert.equal(
    anchors.length,
    new Set(anchors).size,
    "D3_DUPLICATE_ANCHOR"
  );

  for (const id of [
    "sec-companion",
    "sec-p04a",
    "sec-scorecard",
    "sec-boundaries",
    "sec-studio",
  ]) {
    assert(anchors.includes(id));
  }

  for (const match of text.matchAll(
    /\]\(#(sec-[a-zA-Z0-9-]+)\)/g
  )) {
    assert(
      anchors.includes(match[1]!),
      "D3_UNKNOWN_ANCHOR"
    );
  }

  for (const forbidden of [
    "尚未完成正式成对采样",
    "待完成统一消融实验",
    "待统一消融实验",
    "实际五组模型对照实验仍需完成正式采样与封存",
    "在完整采样、配对统计与结果封存完成前",
  ]) {
    assert(
      !text.includes(forbidden),
      "D3_STALE_DISCLOSURE"
    );
  }

  assert(
    !/(?:guiImportVerified|headerMenuInteractionVerified|realGuiDiscoveryPositiveObserved|directStudioPushSupported|actualComputeEqualityEstablished|providerBillingKnownForIncidents|officialPass|originalQuotaSatisfied)\s*=\s*true/i
      .test(text),
    "D3_FALSE_CLAIM"
  );

  assert(
    !/hardwareRelease\s*=\s*["']?(?:PASS|GO|RELEASED)\b/i
      .test(text),
    "D3_HARDWARE_RELEASE_DRIFT"
  );

  assert(
    !/(?<![a-zA-Z])[a-zA-Z]:[\\/]/.test(text),
    "D3_LOCAL_PATH"
  );

  assert(
    !/(?:#|%23)boot(?:=|%3d)/i.test(text),
    "D3_BOOT_LINK"
  );
}

export const D3 =
  "8981467bdc06e44a0074069ba654ad4b861d01e9";

export const A3_PARENT =
  "f66cc91952104e9622304f1106c6ce2654cfcfe0";

const D3_GUI_STATUS = [
  "桌面 GUI 手工导入、顶部菜单实际交互及真实用户桌面工程发现阳性仍待独立实测。",
  "不支持扩展直接推送 Studio，不自动操作或关闭用户桌面会话。",
  "",
  "```text",
  "guiImportVerified=false",
  "headerMenuInteractionVerified=false",
  "realGuiDiscoveryPositiveObserved=false",
  "directStudioPushSupported=false",
  "userSessionAutomationAllowed=false",
  'hardwareRelease="HOLD"',
  "```",
].join("\n");

const D3_CONNECTION =
  "本地启动器通过编辑器会话清单列出候选工程，用户选择工程并核对源树 SHA-256 后确认。";

const S1_CONNECTION = [
  "宿主提供有效路径时，可从候选工程中选择。",
  "本次桌面实测中，用户窗口只提供工程标题而未提供路径；",
  "可在交互终端明确指定已保存的 `.eprj3`，核对完整路径和源树 SHA-256 后输入 `YES`。",
  "标题只用于一致性检查，不能独立证明窗口对应的物理工程路径。",
].join("\n");

export function renderS1GuiDisclosure(): string {
  const evidence = verifyGuiEvidence();

  assert.equal(
    evidence.baselineCommit,
    D3,
    "S1_D3_IDENTITY"
  );

  assert.equal(
    evidence.resumeSha256,
    GUI_PIN.resumeSha256,
    "S1_RECEIPT_IDENTITY"
  );

  const flags = [
    "guiImportVerified",
    "headerMenuInteractionVerified",
    "realGuiDiscoveryPositiveObserved",
    "activeUserWindowObserved",
    "hostExposesUserSessionPath",
    "automaticProjectPathDiscovery",
    "titleAssistedSelectionObserved",
    "operatorConfirmedDiskProject",
    "physicalWindowBindingProven",
    "directStudioPushSupported",
    "userSessionAutomationAllowed",
    "userSessionInvocationPerformed",
  ] as const;

  const lines = flags.map(key => {
    const value = evidence[key];

    assert.equal(
      typeof value,
      "boolean",
      "S1_BOOLEAN_REQUIRED"
    );

    return key + "=" + String(value);
  });

  return [
    "**桌面独立实测：手工导入与顶部菜单交互通过，工程路径自动发现未取得阳性。**",
    "",
    "独立实验使用同一封存的 `0.1.0` 扩展归档。",
    "实际桌面截图确认原理图 3 项、PCB 5 项菜单，以及 VBUS 属性面板和定位成功提示均显示选中 27 个图元。",
    "导入身份及权限设置包含操作员核验，未单独取得扩展管理器弹窗截图。",
    "",
    "首次路径发现因用户会话返回 `path=null` 而停止，保留原始失败记录。",
    "后继采用活跃窗口标题见证、用户明确确认工程路径及源树摘要的只读接入方式。",
    "",
    "| 桌面独立续测 | 实测结果 |",
    "|---|---|",
    "| 用户窗口与菜单 | 4 张关键截图审核；16 项操作员补录 |",
    "| Studio 本地体检 | L4 PASS，模型参与 NONE |",
    "| 伴侣范围外请求 | 15/15 返回 403 |",
    "| 无头体检会话确认关闭 | 1/1，用户窗口保持存活 |",
    "| 冻结母板和桌面实验工程 | 5 个检查点均一致，净变化 0 B |",
    "| 工程模型调用 | 0 |",
    "",
    "以上为后继桌面续测，不与历史无头校准会话重复计数。",
    "不支持扩展直接推送 Studio，不自动操作或关闭用户桌面会话。",
    "",
    "```text",
    ...lines,
    'hardwareRelease="HOLD"',
    "```",
    "",
    "- [桌面 GUI 实测、首次失败及证据边界](./docs/p2/GUI-ACCEPTANCE.md)",
    "- [首次失败脱敏回执](./docs/p2-gui/attempt-v1.json)",
    "- [独立续测脱敏回执](./docs/p2-gui/resume-v1.json)",
    "- 离线复核：`node scripts/p2/gui-evidence.ts verify`",
  ].join("\n");
}

export function renderS1Readme(): string {
  const historical = renderD3Readme(
    d2Readme()
  );

  const committed = execFileSync(
    "git",
    ["cat-file", "blob", D3 + ":README.md"],
    {
      cwd: ROOT,
      shell: false,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    }
  );

  assert(
    committed.equals(
      Buffer.from(historical)
    ),
    "S1_D3_HISTORICAL_README_DRIFT"
  );

  const connected = replaceOnce(
    historical,
    D3_CONNECTION,
    S1_CONNECTION
  );

  return replaceOnce(
    connected,
    D3_GUI_STATUS,
    renderS1GuiDisclosure()
  );
}

export function renderA3Readme(): string {
  const predecessor = renderS1Readme();

  return replaceOnce(
    predecessor,
    QUICK_ABLATION,
    [
      QUICK_ABLATION,
      JUDGE_GUIDE_ROW,
    ].join("\n")
  );
}

export function verifyA3ReadmeText(
  text: string
): void {
  assert(
    !text.startsWith("\uFEFF") &&
      !text.includes("\r") &&
      text.endsWith("\n"),
    "A3_README_ENCODING"
  );

  assert.equal(
    occurrences(text, JUDGE_GUIDE_ROW),
    1,
    "A3_README_ENTRY_COUNT"
  );

  const successorBlock = [
    QUICK_ABLATION,
    JUDGE_GUIDE_ROW,
  ].join("\n");

  const restored = replaceOnce(
    text,
    successorBlock,
    QUICK_ABLATION
  );

  verifyS1ReadmeText(restored);

  assert.equal(
    text,
    renderA3Readme(),
    "A3_EXACT_README_DRIFT"
  );
}

export function verifyS1ReadmeText(
  text: string
): void {
  assert(
    !text.startsWith("\uFEFF") &&
      !text.includes("\r") &&
      text.endsWith("\n"),
    "S1_README_ENCODING"
  );

  const disclosure = renderS1GuiDisclosure();

  assert.equal(
    occurrences(text, disclosure),
    1,
    "S1_GUI_DISCLOSURE_DRIFT"
  );

  assert.equal(
    occurrences(text, S1_CONNECTION),
    1,
    "S1_CONNECTION_DISCLOSURE_DRIFT"
  );

  const restoredConnection = replaceOnce(
    text,
    S1_CONNECTION,
    D3_CONNECTION
  );

  const restoredHistorical = replaceOnce(
    restoredConnection,
    disclosure,
    D3_GUI_STATUS
  );

  verifyReadmeText(restoredHistorical);

  assert.equal(
    text,
    renderS1Readme(),
    "S1_EXACT_README_DRIFT"
  );

  for (const key of [
    "guiImportVerified",
    "headerMenuInteractionVerified",
  ]) {
    assert.equal(
      occurrences(text, key + "=true"),
      1,
      "S1_GUI_POSITIVE_COUNT"
    );

    assert.equal(
      occurrences(text, key + "=false"),
      0,
      "S1_STALE_GUI_STATUS"
    );
  }

  assert(
    !/(?:realGuiDiscoveryPositiveObserved|hostExposesUserSessionPath|automaticProjectPathDiscovery|physicalWindowBindingProven|directStudioPushSupported|userSessionAutomationAllowed|userSessionInvocationPerformed)\s*=\s*true/i
      .test(text),
    "S1_UNSUPPORTED_GUI_CLAIM"
  );

  assert(
    !text.includes(
      "真实用户桌面工程发现阳性仍待独立实测"
    ),
    "S1_STALE_GUI_DISCLOSURE"
  );

  verifyGuiDocument();
}

function writeS1Readme(): void {
  const head = execFileSync(
    "git",
    ["rev-parse", "HEAD"],
    {
      cwd: ROOT,
      encoding: "utf8",
      windowsHide: true,
    }
  ).trim();

  assert.equal(
    head,
    D3,
    "S1_README_PARENT"
  );

  const historical = renderD3Readme(
    d2Readme()
  );

  const successor = renderS1Readme();

  verifyS1ReadmeText(successor);

  const info = lstatSync(README);

  assert(
    info.isFile() &&
      !info.isSymbolicLink() &&
      info.nlink === 1,
    "S1_README_FILE"
  );

  const current = readFileSync(README);

  assert(
    current.equals(Buffer.from(historical)) ||
      current.equals(Buffer.from(successor)),
    "S1_README_LOCAL_EDIT"
  );

  if (!current.equals(Buffer.from(successor))) {
    writeFileSync(
      README,
      successor,
      {
        encoding: "utf8",
        flush: true,
      }
    );
  }

  verifyReadme();

  verifyRepository();

  assert(
    readFileSync(README).equals(
      Buffer.from(successor)
    ),
    "S1_README_WRITE_CONFLICT"
  );
}

export function writeA3Readme(): void {
  const head = execFileSync(
    "git",
    ["rev-parse", "HEAD"],
    {
      cwd: ROOT,
      encoding: "utf8",
      windowsHide: true,
    }
  ).trim();

  assert.equal(
    head,
    A3_PARENT,
    "A3_README_PARENT"
  );

  const predecessor = renderS1Readme();
  const successor = renderA3Readme();

  const info = lstatSync(README);

  assert(
    info.isFile() &&
      !info.isSymbolicLink() &&
      info.nlink === 1,
    "A3_README_FILE"
  );

  const current = readFileSync(README);

  assert(
    current.equals(Buffer.from(predecessor)) ||
      current.equals(Buffer.from(successor)),
    "A3_README_LOCAL_EDIT"
  );

  if (!current.equals(Buffer.from(successor))) {
    writeFileSync(
      README,
      successor,
      {
        encoding: "utf8",
        flush: true,
      }
    );
  }

  verifyReadme();
  verifyRepository();

  assert(
    readFileSync(README).equals(
      Buffer.from(successor)
    ),
    "A3_README_WRITE_CONFLICT"
  );
}

export function verifyReadme(): void {
  const info = lstatSync(README);

  assert(
    info.isFile() &&
      !info.isSymbolicLink() &&
      info.nlink === 1,
    "D3_README_FILE"
  );

  const text = new TextDecoder(
    "utf-8",
    { fatal: true, ignoreBOM: true }
  ).decode(readFileSync(README));

  if (text.includes(JUDGE_GUIDE_ROW)) {
    verifyA3ReadmeText(text);
  } else {
    verifyS1ReadmeText(text);
  }
}

function writeReadme(): void {
  const head = execFileSync(
    "git",
    ["rev-parse", "HEAD"],
    {
      cwd: ROOT,
      encoding: "utf8",
      windowsHide: true,
    }
  ).trim();

  assert.equal(head, D2, "D3_README_PARENT");

  const original = d2Readme();

  const expected = renderD3Readme(original);

  const info = lstatSync(README);

  assert(
    info.isFile() &&
    !info.isSymbolicLink() &&
    info.nlink === 1
  );

  const current = readFileSync(README);

  assert(
    current.equals(Buffer.from(original)) ||
    current.equals(Buffer.from(expected)),
    "D3_README_LOCAL_EDIT"
  );

  if (!current.equals(Buffer.from(expected))) {
    writeFileSync(README, expected, {
      encoding: "utf8",
      flush: true,
    });
  }

  verifyReadme();

  verifyRepository();

  assert(
    readFileSync(README).equals(
      Buffer.from(expected)
    ),
    "D3_README_WRITE_CONFLICT"
  );
}

if (import.meta.main) {
  const args = process.argv.slice(2);

  assert.equal(args.length, 1);

  if (args[0] === "write") {
    writeReadme();
  } else if (args[0] === "write-s1") {
    writeS1Readme();
  } else if (args[0] === "write-a3") {
    writeA3Readme();
  } else {
    assert.equal(args[0], "verify");

    verifyRepository();
    verifyReadme();
  }

  console.log(JSON.stringify({
    verified: true,
    action: args[0],
    sourceCommit:
      args[0] === "write"
        ? D2
        : args[0] === "write-s1"
          ? D3
          : A3_PARENT,

    historicalD3Commit: D3,

    desktopGuiDisclosure:
      args[0] !== "write",

    companion: true,
    amendedEvidence: true,
    judgeGuide: true,
    externalModelCalls: 0,
    hardwareRelease: "HOLD",
  }, null, 2));
}

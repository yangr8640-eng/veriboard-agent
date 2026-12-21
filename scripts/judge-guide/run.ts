#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  createHash,
} from "node:crypto";

import {
  existsSync,
  lstatSync,
  readFileSync,
  writeFileSync,
} from "node:fs";

import {
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";

import {
  A3_PARENT,
  JUDGE_GUIDE_ROW,
  ROOT,
  d2Readme,
  renderA3Readme,
  renderD3Readme,
  verifyReadme,
  verifyReadmeText,
  writeA3Readme,
} from "../p0-4a-report/readme.ts";

export { ROOT };

import {
  verifyRepository,
} from "../p1/release.ts";

import {
  assertPublicText,
  successorBoundary,
} from "../p0-4b/formal-base.ts";

export const GUIDE_RELATIVE =
  "docs/JUDGE-GUIDE.md";

export const GUIDE_FILE =
  join(ROOT, GUIDE_RELATIVE);

const HASH_BEGIN =
  "<!-- A3-HASHES-BEGIN -->";

const HASH_END =
  "<!-- A3-HASHES-END -->";

const STATIC_LOCAL_PINS = Object.freeze([
  {
    path: "package.json",
    bytes: 2826,
    sha256:
      "fbb9deb1263f22d4a3154c0c8631db809634e274377293226babcf385dcb9103",
  },
  {
    path: "fixtures/unseen-3b/requirements.json",
    bytes: 5330,
    sha256:
      "ea2b30525c9629e7c9af8a6cccffe7b2251d00e1003365d6fa308a42baf61b6c",
  },
  {
    path: "fixtures/stress-3c/v1/holdout.json",
    bytes: 34489,
    sha256:
      "55bcd4405beeffd566530fb01bf1252c546172b1a61efb4886d0fe772138f65a",
  },
  {
    path: "docs/p0-4a-amend/registration.json",
    bytes: 3860,
    sha256:
      "1c5023cc7c5db5c7a5637f803df7d9562fb3e7088ec6ec0a53fe91a33585ddbf",
  },
  {
    path: "docs/p0-4a-amend/evidence-v1.json",
    bytes: 833675,
    sha256:
      "0c11cadf27943042bd268283ae34c35a4489498e85cbef640e44cd27493f624b",
  },
  {
    path: "docs/p0-4a-amend/ACCEPTANCE.md",
    bytes: 12384,
    sha256:
      "42b1d98aa5d26e092ca879eada49478e1b7ac71303a34aae772d416659185ece",
  },
  {
    path: "docs/p0-4b/evidence-v1.json",
    bytes: 554215,
    sha256:
      "7d7a02dfe80655f634bbaac0c5e358c7e4635bc5cf772fdb772f0f184bdb949a",
  },
  {
    path: "docs/p0-4b/ACCEPTANCE.md",
    bytes: 2480,
    sha256:
      "85b24563016471650e6e3fa5f55baddc362a3121ad3505c763684c9987f075e6",
  },
  {
    path: "docs/releases/v0.4.0.json",
    bytes: 2478,
    sha256:
      "2cd45844b6ea580235cf814346c4252ca0a8ccb05f0c8b666884f7c3951c191f",
  },
  {
    path: "docs/releases/v0.4.0.md",
    bytes: 4332,
    sha256:
      "60d55f17152968a13a5923670c5b7ac63fa193a238679ab63a9c202a7813dba8",
  },
  {
    path: "docs/p2-gui/attempt-v1.json",
    bytes: 3018,
    sha256:
      "461e6bd0230f49c68174a22209860c412cff7d1edde7078aa16f8444237a27ab",
  },
  {
    path: "docs/p2-gui/resume-v1.json",
    bytes: 5221,
    sha256:
      "f067d89170ed2d09348b91cbd05e847ea75e5a92b38551d2e8915c60393d23b3",
  },
  {
    path: "docs/p1-host/acceptance-v1.json",
    bytes: 14364,
    sha256:
      "15899560367d057c3ffd81e1b02d3d1016dff150240db84ba8d16dde4c79f956",
  },
  {
    path: "docs/p1-host/ACCEPTANCE.md",
    bytes: 10518,
    sha256:
      "b11767df68f2f4cf63bb94feeee057807d17c22bae6d868246b0ac023083b5b4",
  },
] as const);

export const LOCAL_EVIDENCE_FILE_COUNT =
  STATIC_LOCAL_PINS.length + 1;

const RELEASE_PINS = Object.freeze([
  {
    path: "v0.3.1-evidence/VeriBoard-Demo.html",
    source: "release:v0.3.1-evidence",
    bytes: 1651033,
    sha256:
      "07c4e1eb082bd390277d165fd01d4807f98ca0a5cf7e92ab603693e800b3f670",
  },
  {
    path: "v0.3.1-evidence/VeriBoard-3C-Evidence-v1.zip",
    source: "release:v0.3.1-evidence",
    bytes: 16112402,
    sha256:
      "c7eafec45c6b502f54a08e0a17fe269a0c9bde245eb085b94e06ac48024b2c38",
  },
  {
    path: "v0.4.0/VeriBoard-Promo-v2-1080p.mp4",
    source: "release:v0.4.0",
    bytes: 71095987,
    sha256:
      "1a1e442f3724ade910e4e533b911bfe28b6869d2ff838b6ff1f4d6963624e2ac",
  },
  {
    path: "v0.4.0/VeriBoard-Promo-v2-1080p-Lite.mp4",
    source: "release:v0.4.0",
    bytes: 33729981,
    sha256:
      "cacfe87d3d854448bf6ce5be47e26fcaa8cb746179a7fd1847d01e222f468911",
  },
  {
    path: "v0.4.0/VeriBoard-Promo-v2.zh-CN.srt",
    source: "release:v0.4.0",
    bytes: 4092,
    sha256:
      "08892cdbc8a0f89d8bbc0c5e0b4c038e9a1a5d6e7fbbe11ea2f954bc39f0aa44",
  },
  {
    path: "v0.4.0/VeriBoard-Promo-v2-Poster.png",
    source: "release:v0.4.0",
    bytes: 1263250,
    sha256:
      "825cd56dd72f0f450f66a967cfa9d3d4369be80e981d12d1c996c20cef9a8bfd",
  },
  {
    path: "v0.4.0/VeriBoard-Promo-v2-Contact-Sheet.png",
    source: "release:v0.4.0",
    bytes: 3174877,
    sha256:
      "a13ff6fe3bdd49bf44f6ca7c1709260367fe8f0621c1a7c402d824bd60baa03f",
  },
  {
    path: "v0.4.0/VeriBoard-Promo-v2.json",
    source: "release:v0.4.0",
    bytes: 2478,
    sha256:
      "2cd45844b6ea580235cf814346c4252ca0a8ccb05f0c8b666884f7c3951c191f",
  },
  {
    path: "v0.4.0/SHA256SUMS.txt",
    source: "release:v0.4.0",
    bytes: 579,
    sha256:
      "a6da53eaced24b5cdd2896b4b66e561657043c0f497e0cd6f4d9e4ec8c03b9f4",
  },
  {
    path: "VeriBoard-Companion-0.1.0.eext",
    source: "archive:.eext-0.1.0",
    bytes: 18056,
    sha256:
      "e4797674c9407e965b4ae712cc311133c68f203d36ce2087f5c173443181b7bb",
  },
] as const);

interface Identity {
  bytes: number;
  sha256: string;
}

interface HashRow {
  path: string;
  source: string;
  bytes: number;
  sha256: string;
}

function digest(
  bytes: Uint8Array
): string {
  return createHash("sha256")
    .update(bytes)
    .digest("hex");
}

function formatBytes(
  bytes: number
): string {
  return String(bytes).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    ","
  );
}

function regularFile(
  path: string
): void {
  const info = lstatSync(path);

  assert(
    info.isFile() &&
      !info.isSymbolicLink() &&
      info.nlink === 1,
    "A3_REGULAR_FILE:" + path
  );
}

function identify(
  relativePath: string
): Identity {
  const path = join(ROOT, relativePath);

  regularFile(path);

  const info = lstatSync(path);
  const bytes = readFileSync(path);

  assert.equal(
    bytes.length,
    info.size,
    "A3_FILE_SIZE_RACE:" + relativePath
  );

  return {
    bytes: bytes.length,
    sha256: digest(bytes),
  };
}

function textFile(
  relativePath: string
): string {
  const bytes = readFileSync(
    join(ROOT, relativePath)
  );

  const text = new TextDecoder(
    "utf-8",
    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(bytes);

  assert(
    !text.startsWith("\uFEFF") &&
      !text.includes("\r"),
    "A3_TEXT_ENCODING:" + relativePath
  );

  return text;
}

function writeGuideFile(
  value: string
): void {
  if (existsSync(GUIDE_FILE)) {
    regularFile(GUIDE_FILE);
  }

  writeFileSync(
    GUIDE_FILE,
    value,
    {
      encoding: "utf8",
      flush: true,
    }
  );

  assert.equal(
    textFile(GUIDE_RELATIVE),
    value,
    "A3_GUIDE_WRITE_CONFLICT"
  );
}

function localRows(
  readme: Identity
): HashRow[] {
  return [
    {
      path: "README.md",
      source: "local",
      ...readme,
    },
    ...STATIC_LOCAL_PINS.map((item) => ({
      path: item.path,
      source: "local",
      bytes: item.bytes,
      sha256: item.sha256,
    })),
  ];
}

function releaseRows(): HashRow[] {
  return RELEASE_PINS.map((item) => ({
    path: item.path,
    source: item.source,
    bytes: item.bytes,
    sha256: item.sha256,
  }));
}

function renderHashRows(
  readme: Identity
): string[] {
  return [
    ...localRows(readme),
    ...releaseRows(),
  ].map((row) =>
    [
      "|",
      "`" + row.path + "`",
      "|",
      row.source,
      "|",
      formatBytes(row.bytes),
      "|",
      "`" + row.sha256 + "`",
      "|",
    ].join(" ")
  );
}

export function renderGuide(
  readme: Identity
): string {
  const rows = renderHashRows(readme);

  return [
    "# VeriBoard 评委快速验收导航",
    "",
    "<a id=\"judge-top\"></a>",
    "",
    "<!-- A3-FACTS-BEGIN -->",
    "```text",
    "schemaVersion=vb-judge-guide-v1",
    "readmeEntry=./docs/JUDGE-GUIDE.md",
    `localEvidenceFiles=${LOCAL_EVIDENCE_FILE_COUNT}`,
    "releaseAssetPins=10",
    "ciWorkflowCount=10",
    "historicalBoundary=verified_by_successorBoundary",
    "p04bFrozenFiles=24",
    "externalModelCalls=0",
    "realEdaExecutedByThisSuite=false",
    "hardwareRelease=\"HOLD\"",
    "```",
    "<!-- A3-FACTS-END -->",
    "",
    "这张页面按评委可用时间组织入口。页面中的实验数字、限制条件和文件摘要均绑定到本地可复核文件。",
    "",
    "## 30 秒免安装体验",
    "",
    "<a id=\"judge-30s\"></a>",
    "",
    "- [在线 Demo](https://yangr8640-eng.github.io/veriboard-agent/)",
    "- [下载单文件离线 Demo](https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.1-evidence/VeriBoard-Demo.html)",
    "- [v0.4.0 宣传片发行页](https://github.com/yangr8640-eng/veriboard-agent/releases/tag/v0.4.0)",
    "- [README 快速入口](../README.md#sec-quickstart)",
    "",
    "在线 Demo 和单文件 Demo 展示已封存 B02 工程证据，不启动评委本机 EDA，不读取访客工程。",
    "",
    "## 3 分钟核心视频与证据",
    "",
    "<a id=\"judge-3m\"></a>",
    "",
    "- [v0.4.0 发行说明](./releases/v0.4.0.md)",
    "- [机器可读发行清单](./releases/v0.4.0.json)",
    "- [P0-4A 正式验收报告](./p0-4a-amend/ACCEPTANCE.md)",
    "- [P0-4B 正式验收报告](./p0-4b/ACCEPTANCE.md)",
    "- [A1 Codex CLI 宿主验收报告](./p1-host/ACCEPTANCE.md)",
    "- [S1 桌面 GUI 验收报告](./p2/GUI-ACCEPTANCE.md)",
    "- [S3 伴侣只读验收说明](../README.md#sec-companion)",
    "",
    "建议先看 1080p 版本第 10 幕的 Studio 连续浏览片段，再查看 P0-4A、P0-4B 和 A1 的机器可读回执。",
    "",
    "## 10 分钟零 EDA 离线复核",
    "",
    "<a id=\"judge-10m\"></a>",
    "",
    "以下命令只读取冻结文件、公开回执、历史脚本和本地确定性报告。它们不需要模型凭据，也不启动 EDA。",
    "",
    "```powershell",
    "node scripts/p0-1/run.ts verify:package",
    "node scripts/p0-1/run.ts verify:cache",
    "node scripts/p0-1/run.ts test:p0-1",
    "node scripts/p0-4a-publish/run.ts verify",
    "node --test --test-concurrency=1 scripts/p0-4a-publish/offline.test.ts",
    "node scripts/p0-4a-report/run.ts verify",
    "node --test --test-reporter=tap --test-concurrency=1 scripts/p0-4a-report/offline.test.ts",
    "node scripts/p0-4b/run.ts published",
    "node scripts/p1/run.ts release",
    "node scripts/p2/run.ts freeze",
    "node scripts/p1-host/run.ts published",
    "node scripts/judge-guide/run.ts verify",
    "node --test --test-reporter=tap --test-concurrency=1 scripts/judge-guide/offline.test.ts",
    "```",
    "",
    "需要复核 3B、3C 和 3D 历史套件时，可继续使用仓库已有 npm 入口。",
    "",
    "```powershell",
    "npm test",
    "npm run test:3b",
    "npm run test:3c",
    "npm run test:3d",
    "npm run judge:3c:final",
    "```",
    "",
    "P0-4A 组合报告可以在独立输出目录生成。",
    "",
    "```powershell",
    "node scripts/p0-4a-report/compose-report.ts --no-suite --out-dir evidence-pack/p0-4a-ci",
    "node scripts/p0-4a-report/run.ts artifacts --no-suite --out-dir evidence-pack/p0-4a-ci",
    "```",
    "",
    "## 30 分钟本机 Studio、EDA、伴侣与 MCP 核验",
    "",
    "<a id=\"judge-30m\"></a>",
    "",
    "本节需要 Node.js 24。需要真实工程回读时还需要本机 JLCEDA Pro `4.1.128.eafc08c8`、`HALF_OFFLINE` 和已保存的 `.eprj3` 工程。",
    "",
    "```powershell",
    "node scripts/studio/run.ts --no-open",
    "node apps/cli/src/index.ts doctor --json",
    "node apps/cli/src/index.ts audit --project \"<工程路径>\" --json",
    "node apps/cli/src/index.ts verify --project \"<工程路径>\" --json",
    "node scripts/p2/run.ts pack",
    "node scripts/p2/connect.ts --bin \"<嘉立创EDA可执行文件路径>\"",
    "node apps/cli/src/index.ts mcp-config --host codex --project board \"<工程绝对路径>\" --pack fab \"<制造目录绝对路径>\"",
    "node scripts/p1-host/run.ts inspect docs/p1-host/acceptance-v1.json",
    "```",
    "",
    "`.eext` 伴侣只读定位、Studio 源树绑定和 MCP 工具配置必须保持只读路径。真实第三方宿主的正式运行证据以 A1 回执为准。",
    "",
    "## 公开证据与 SHA-256 锚点",
    "",
    "<a id=\"judge-hashes\"></a>",
    "",
    "来源为 `local` 的行由 A3 校验器逐字节读取当前工作树。来源为 `release:*` 或 `archive:*` 的行绑定已公开发行资产或封存归档，离线校验器核对其登记值。",
    "",
    HASH_BEGIN,
    "| 文件或归档 | 来源 | 字节数 | SHA-256 |",
    "|---|---|---:|---|",
    ...rows,
    HASH_END,
    "",
    "3C 独立归档根摘要为 `285afe80b6c921c27ebe0e9c55058954a4e973540afc72f3adbbf697e422ad65`。",
    "3C 归档 ZIP 为 16,112,402 字节，下载文件 SHA-256 为 `c7eafec45c6b502f54a08e0a17fe269a0c9bde245eb085b94e06ac48024b2c38`。",
    "",
    "## 诚实能力边界",
    "",
    "<a id=\"judge-boundaries\"></a>",
    "",
    "### 3C 独立场景",
    "",
    "- 全集通过 `88/90`，`unsafeRelease=0/90`，`officialPass=false`。",
    "- B01 物理必拒留出集为 `1/2`，因此预登记总门禁保持失败。",
    "- 两个留出失败样本保留原始安全阻断结果，未通过事后重跑追认成功。",
    "",
    "### P0-4B 外部真实工程",
    "",
    "- 12 个外部真实开源工程，75/75 请求符合预登记预期。",
    "- 45/45 修改请求在支持域安全拒绝。",
    "- `originalQuotaSatisfied=false`。",
    "- `externalAutoMutationRate=null`。",
    "- 原始工程变化为 0 B，外部模型调用为 0。",
    "",
    "### P0-4A 结构化决策消融",
    "",
    "- 336/336 逻辑请求封存。",
    "- 276 个回答继承自原始批次，原始状态保持 `INCOMPLETE`。",
    "- 两次显式恢复，`operatorAuthorizedRecoveries=2`，恢复序号为 `[277,311]`。",
    "- E−D 为 `+4.17 pp`，95% CI 为 `[−1.39, +11.11] pp`，区间跨零。",
    "- E 为 `66/72`，C_rules 为 `24/24`。当前观测中 C_rules 通过率高于 E。",
    "- `actualComputeEqualityEstablished=false`，`actualBoardExecutionMeasured=false`。",
    "",
    "### P2、S1 与 S3",
    "",
    "- P2 隔离无头画布为 `12/12`，VBUS 图元身份为 `27/27`。",
    "- S1 真实桌面 GUI 手工导入与顶部菜单交互通过，原理图 3 项、PCB 5 项。",
    "- S1 的 `realGuiDiscoveryPositiveObserved=false`，工程路径使用 `USER_CONFIRMED_PATH`。",
    "- S3 浏览器套件使用受控工程服务替身，`realEdaExecutedByThisSuite=false`。",
    "- S3 只读状态条、源树漂移告警和四态服务端状态保持独立证据边界。",
    "",
    "### P1 与 A1",
    "",
    "- v0.4.0 历史发行快照保持 `historicalV040ThirdPartyHostExecution=false`。",
    "- A1 真实 `codex-cli 0.179.0` 运行时完成 7/7 工具发现与 7/7 不同工具实际调用。",
    "- A1 完成 5/5 无头会话关闭确认。",
    "- 默认修改拒绝返回 `SERVER_READ_ONLY`。",
    "- `interactiveHostGuiApprovalUiVerified=false`，未验证宿主 GUI/TUI 审批界面。",
    "- A1 观察到后台 WebSocket 连接失败，因此不宣称零网络尝试。",
    "",
    "### 全局硬件放行边界",
    "",
    "```text",
    "M4/M5 未完成",
    "未实施实物打样与上电测试",
    "未实施 EMC、可靠性或制造认证",
    "hardwareRelease=\"HOLD\"",
    "```",
    "",
    "## 十条 CI 工作流索引",
    "",
    "<a id=\"judge-ci\"></a>",
    "",
    "| 工作流 | 主要范围 |",
    "|---|---|",
    "| [ci.yml](../.github/workflows/ci.yml) | 核心单测、缓存和 3B 离线门禁 |",
    "| [p0-1.yml](../.github/workflows/p0-1.yml) | Demo、缓存、证据发行 |",
    "| [p0-2.yml](../.github/workflows/p0-2.yml) | 工程服务与隔离工作区 |",
    "| [p0-3.yml](../.github/workflows/p0-3.yml) | Studio、模型安全和浏览器门禁 |",
    "| [p0-4a.yml](../.github/workflows/p0-4a.yml) | P0-4A 公开证据、README、P2 和组合报告 |",
    "| [p0-4b.yml](../.github/workflows/p0-4b.yml) | 外部工程适用性与支持域拒绝 |",
    "| [p1.yml](../.github/workflows/p1.yml) | SMT、MCP、Skill、发行和隐私 |",
    "| [s3.yml](../.github/workflows/s3.yml) | 伴侣只读状态条和双浏览器 |",
    "| [a1.yml](../.github/workflows/a1.yml) | 真实 Codex CLI MCP 宿主证据 |",
    "| [a3.yml](../.github/workflows/a3.yml) | 评委导航、链接、命令、哈希、边界和双平台回归 |",
    "",
    "A3 不重新执行历史模型调用，不启动 EDA，不改变任何历史实验分母。",
    "",
  ].join("\n") + "\n";
}

function block(
  text: string,
  begin: string,
  end: string
): string {
  const start = text.indexOf(begin);
  const finish = text.indexOf(end);

  assert(
    start >= 0 &&
      finish > start,
    "A3_BLOCK_MISSING"
  );

  return text.slice(
    start + begin.length,
    finish
  );
}

function parseHashRows(
  text: string
): HashRow[] {
  const source = block(
    text,
    HASH_BEGIN,
    HASH_END
  );

  const rows = [
    ...source.matchAll(
      /^\|\s*`([^`]+)`\s*\|\s*([^|]+?)\s*\|\s*([0-9,]+)\s*\|\s*`([a-f0-9]{64})`\s*\|$/gm
    ),
  ].map((match) => ({
    path: match[1]!,
    source: match[2]!.trim(),
    bytes: Number(
      match[3]!.replaceAll(",", "")
    ),
    sha256: match[4]!,
  }));

  assert.equal(
    rows.length,
    localRows(identify("README.md")).length +
      RELEASE_PINS.length,
    "A3_HASH_ROW_COUNT"
  );

  return rows;
}

export function verifyHashTable(
  text: string
): void {
  const rows = parseHashRows(text);

  const actual = new Map(
    rows.map((row) => [
      row.source + "\0" + row.path,
      row,
    ])
  );

  assert.equal(
    actual.size,
    rows.length,
    "A3_HASH_DUPLICATE"
  );

  const readme = identify("README.md");

  const expectedLocal = [
    {
      path: "README.md",
      source: "local",
      ...readme,
    },
    ...STATIC_LOCAL_PINS.map((item) => ({
      path: item.path,
      source: "local",
      bytes: item.bytes,
      sha256: item.sha256,
    })),
  ];

  for (const row of expectedLocal) {
    const actualRow = actual.get(
      row.source + "\0" + row.path
    );

    assert(actualRow, "A3_HASH_MISSING:" + row.path);

    assert.deepEqual(
      actualRow,
      row,
      "A3_LOCAL_HASH_DRIFT:" + row.path
    );

    const disk = identify(row.path);

    assert.deepEqual(
      disk,
      {
        bytes: row.bytes,
        sha256: row.sha256,
      },
      "A3_DISK_HASH_DRIFT:" + row.path
    );
  }

  for (const row of RELEASE_PINS) {
    const actualRow = actual.get(
      row.source + "\0" + row.path
    );

    assert(actualRow, "A3_RELEASE_HASH_MISSING:" + row.path);

    assert.deepEqual(
      actualRow,
      row,
      "A3_RELEASE_HASH_DRIFT:" + row.path
    );
  }
}

function anchorSet(
  text: string
): Set<string> {
  const result = new Set<string>();

  for (const match of text.matchAll(
    /<a id="([^"]+)"><\/a>/g
  )) {
    result.add(match[1]!);
  }

  for (const match of text.matchAll(
    /^#{1,6}\s+(.+?)\s*#*$/gm
  )) {
    const slug = match[1]!
      .toLowerCase()
      .replace(
        /[^\p{L}\p{N}\u4e00-\u9fff]+/gu,
        "-"
      )
      .replace(/^-|-$/g, "");

    if (slug.length > 0) {
      result.add(slug);
    }
  }

  return result;
}

export function verifyLinks(
  text: string
): void {
  for (const match of text.matchAll(
    /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  )) {
    const target = decodeURIComponent(
      match[1]!
    );

    if (
      /^(?:https?|mailto):/i.test(target)
    ) {
      continue;
    }

    const hash = target.indexOf("#");
    const pathPart = hash >= 0
      ? target.slice(0, hash)
      : target;

    const fragment = hash >= 0
      ? target.slice(hash + 1)
      : null;

    const absolute = pathPart.length === 0
      ? GUIDE_FILE
      : resolve(
          ROOT,
          "docs",
          pathPart
        );

    const rootRelative = relative(
      ROOT,
      absolute
    );

    assert(
      rootRelative.length === 0 ||
        (
          !rootRelative.startsWith("..") &&
          !isAbsolute(rootRelative)
        ),
      "A3_LINK_ESCAPES_ROOT:" + target
    );

    regularFile(absolute);

    if (fragment !== null && fragment.length > 0) {
      const targetText = new TextDecoder(
        "utf-8",
        { fatal: true }
      ).decode(readFileSync(absolute));

      assert(
        anchorSet(targetText).has(fragment),
        "A3_LINK_ANCHOR_MISSING:" + target
      );
    }
  }
}

function commandPath(
  token: string
): string {
  const normalized = token
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "");

  const absolute = resolve(
    ROOT,
    normalized
  );

  const rootRelative = relative(
    ROOT,
    absolute
  );

  assert(
    rootRelative.length === 0 ||
      (
        !rootRelative.startsWith("..") &&
        !isAbsolute(rootRelative)
      ),
    "A3_COMMAND_PATH_ESCAPES_ROOT:" + token
  );

  regularFile(absolute);

  return rootRelative.replaceAll("\\", "/");
}

function packageScripts(): Record<string, string> {
  const value = JSON.parse(
    textFile("package.json")
  ) as {
    scripts?: Record<string, unknown>;
  };

  assert(
    value.scripts &&
      typeof value.scripts === "object" &&
      !Array.isArray(value.scripts),
    "A3_PACKAGE_SCRIPTS_MISSING"
  );

  const result: Record<string, string> = {};

  for (const [name, command] of Object.entries(
    value.scripts
  )) {
    assert.equal(
      typeof command,
      "string",
      "A3_PACKAGE_SCRIPT_INVALID:" + name
    );

    result[name] = command;
  }

  return result;
}

export function verifyCommands(
  text: string
): void {
  const scripts = packageScripts();

  const blocks = [
    ...text.matchAll(
      /```(?:powershell|pwsh|bash|sh|cmd)\r?\n([\s\S]*?)```/gi
    ),
  ];

  let commandCount = 0;

  for (const blockMatch of blocks) {
    const lines = blockMatch[1]!.split("\n");

    for (const raw of lines) {
      const line = raw.trim();

      if (
        line.length === 0 ||
        line.startsWith("#") ||
        line.startsWith("$env:")
      ) {
        continue;
      }

      const fileTokens = [
        ...line.matchAll(
          /(?:^|\s|["'`])((?:\.{0,2}[\\/])?[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.(?:ts|ps1|sh|json))(?=\s|["'`]|$)/g
        ),
      ].map((match) => match[1]!);

      if (
        /^(?:node|node\.exe)\s+/i.test(line)
      ) {
        commandCount++;

        for (const token of fileTokens) {
          commandPath(token);
        }

        continue;
      }

      const npmRun =
        /^npm(?:\.cmd)?\s+run\s+([A-Za-z0-9:_-]+)/i
          .exec(line);

      if (npmRun) {
        commandCount++;

        assert.equal(
          typeof scripts[npmRun[1]!],
          "string",
          "A3_NPM_SCRIPT_MISSING:" + npmRun[1]
        );

        continue;
      }

      const npmDirect =
        /^npm(?:\.cmd)?\s+(test|start)\b/i
          .exec(line);

      if (npmDirect) {
        commandCount++;

        assert.equal(
          typeof scripts[npmDirect[1]!],
          "string",
          "A3_NPM_SCRIPT_MISSING:" + npmDirect[1]
        );

        continue;
      }

      if (
        /^(?:\.?[\\/])?judge\.ps1\b/i.test(line) ||
        /^bash\s+\.?[\\/].+\.sh\b/i.test(line)
      ) {
        commandCount++;

        for (const token of fileTokens) {
          commandPath(token);
        }

        continue;
      }
    }
  }

  assert(
    commandCount >= 20,
    "A3_COMMAND_COVERAGE_TOO_LOW"
  );
}

export function verifyRequiredDisclosures(
  text: string
): void {
  for (const required of [
    "88/90",
    "unsafeRelease=0/90",
    "officialPass=false",
    "75/75",
    "45/45",
    "originalQuotaSatisfied=false",
    "externalAutoMutationRate=null",
    "336/336",
    "276",
    "operatorAuthorizedRecoveries=2",
    "+4.17 pp",
    "[−1.39, +11.11] pp",
    "E 为 `66/72`",
    "C_rules 为 `24/24`",
    "P2 隔离无头画布为 `12/12`",
    "原理图 3 项、PCB 5 项",
    "realGuiDiscoveryPositiveObserved=false",
    "USER_CONFIRMED_PATH",
    "realEdaExecutedByThisSuite=false",
    "historicalV040ThirdPartyHostExecution=false",
    "codex-cli 0.179.0",
    "7/7 工具发现",
    "5/5 无头会话关闭确认",
    "SERVER_READ_ONLY",
    "interactiveHostGuiApprovalUiVerified=false",
    "M4/M5 未完成",
    "未实施实物打样与上电测试",
    "hardwareRelease=\"HOLD\"",
  ]) {
    assert(
      text.includes(required),
      "A3_DISCLOSURE_MISSING:" + required
    );
  }

  assert(
    !/officialPass\s*=\s*true/i.test(text),
    "A3_FALSE_OFFICIAL_PASS"
  );

  assert(
    !/originalQuotaSatisfied\s*=\s*true/i.test(text),
    "A3_FALSE_QUOTA"
  );

  assert(
    !/realGuiDiscoveryPositiveObserved\s*=\s*true/i.test(text),
    "A3_FALSE_GUI_DISCOVERY"
  );

  assert(
    !/hardwareRelease\s*=\s*["']?(?:PASS|GO|RELEASED)\b/i
      .test(text),
    "A3_HARDWARE_RELEASE_DRIFT"
  );

  assert(
    !/(?:#|%23)boot(?:=|%3d)/i.test(text),
    "A3_BOOT_LITERAL"
  );

  assert(
    !/(?<![a-zA-Z])[a-zA-Z]:[\\/]/.test(text),
    "A3_LOCAL_PATH_LITERAL"
  );
}

export function verifyHistoricalBoundary() {
  const boundary = successorBoundary();

  assert.equal(
    boundary.verified,
    true,
    "A3_HISTORICAL_BOUNDARY"
  );

  assert.equal(
    boundary.frozenFileCount,
    24,
    "A3_P04B_FROZEN_FILE_COUNT"
  );

  assert.equal(
    boundary.formalExecutionAuthorized,
    false,
    "A3_FORMAL_EXECUTION_AUTHORIZED"
  );

  assert.equal(
    boundary.formalAcceptanceExecuted,
    false,
    "A3_FORMAL_ACCEPTANCE_EXECUTED"
  );

  assert.equal(
    boundary.hardwareRelease,
    "HOLD",
    "A3_HARDWARE_RELEASE_DRIFT"
  );

  return boundary;
}

export function verifyD3Compatibility(): void {
  const historical = renderD3Readme(
    d2Readme()
  );

  verifyReadmeText(historical);
}

export function verifyGuideText(
  text: string
): void {
  assert(
    !text.startsWith("\uFEFF") &&
      !text.includes("\r") &&
      text.endsWith("\n"),
    "A3_GUIDE_ENCODING"
  );

  assertPublicText(text);

  verifyLinks(text);
  verifyCommands(text);
  verifyHashTable(text);
  verifyRequiredDisclosures(text);
}

export function renderCurrentGuide(): string {
  return renderGuide(
    identify("README.md")
  );
}

export function verifyAll() {
  const boundary = verifyHistoricalBoundary();

  verifyRepository();
  verifyReadme();
  verifyD3Compatibility();

  const readme = textFile("README.md");

  assert.equal(
    readme.split(JUDGE_GUIDE_ROW).length - 1,
    1,
    "A3_README_ENTRY_MISSING"
  );

  const guide = textFile(GUIDE_RELATIVE);

  verifyGuideText(guide);

  return {
    verified: true,
    guideBytes: Buffer.byteLength(
      guide,
      "utf8"
    ),
    readmeSha256: identify("README.md").sha256,
    localEvidenceFiles:
      LOCAL_EVIDENCE_FILE_COUNT,
    releaseAssetPins: RELEASE_PINS.length,
    p04bFrozenFiles: boundary.frozenFileCount,
    historicalProtectedFiles:
      boundary.protectedFiles,
    externalModelCalls: 0,
    realEdaExecutedByThisSuite: false,
    hardwareRelease: "HOLD",
  };
}

export function writeA3Artifacts() {
  writeA3Readme();

  const guide = renderCurrentGuide();

  writeGuideFile(guide);

  return verifyAll();
}

if (import.meta.main) {
  const args = process.argv.slice(2);

  assert.equal(args.length, 1);

  let result;

  if (args[0] === "write") {
    result = writeA3Artifacts();
  } else {
    assert.equal(args[0], "verify");

    result = verifyAll();
  }

  console.log(JSON.stringify({
    phase: "A3_JUDGE_GUIDE",
    action: args[0],
    sourceCommit: A3_PARENT,
    ...result,
  }, null, 2));
}

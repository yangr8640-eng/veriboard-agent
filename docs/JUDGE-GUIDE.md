# VeriBoard 评委快速验收导航

<a id="judge-top"></a>

<!-- A3-FACTS-BEGIN -->
```text
schemaVersion=vb-judge-guide-v1
readmeEntry=./docs/JUDGE-GUIDE.md
localEvidenceFiles=15
releaseAssetPins=10
ciWorkflowCount=10
historicalBoundary=verified_by_successorBoundary
p04bFrozenFiles=24
externalModelCalls=0
realEdaExecutedByThisSuite=false
hardwareRelease="HOLD"
```
<!-- A3-FACTS-END -->

这张页面按评委可用时间组织入口。页面中的实验数字、限制条件和文件摘要均绑定到本地可复核文件。

## 30 秒免安装体验

<a id="judge-30s"></a>

- [在线 Demo](https://yangr8640-eng.github.io/veriboard-agent/)
- [下载单文件离线 Demo](https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.1-evidence/VeriBoard-Demo.html)
- [v0.4.0 宣传片发行页](https://github.com/yangr8640-eng/veriboard-agent/releases/tag/v0.4.0)
- [README 快速入口](../README.md#sec-quickstart)

在线 Demo 和单文件 Demo 展示已封存 B02 工程证据，不启动评委本机 EDA，不读取访客工程。

## 3 分钟核心视频与证据

<a id="judge-3m"></a>

- [v0.4.0 发行说明](./releases/v0.4.0.md)
- [机器可读发行清单](./releases/v0.4.0.json)
- [P0-4A 正式验收报告](./p0-4a-amend/ACCEPTANCE.md)
- [P0-4B 正式验收报告](./p0-4b/ACCEPTANCE.md)
- [A1 Codex CLI 宿主验收报告](./p1-host/ACCEPTANCE.md)
- [S1 桌面 GUI 验收报告](./p2/GUI-ACCEPTANCE.md)
- [S3 伴侣只读验收说明](../README.md#sec-companion)

建议先看 1080p 版本第 10 幕的 Studio 连续浏览片段，再查看 P0-4A、P0-4B 和 A1 的机器可读回执。

## 10 分钟零 EDA 离线复核

<a id="judge-10m"></a>

以下命令只读取冻结文件、公开回执、历史脚本和本地确定性报告。它们不需要模型凭据，也不启动 EDA。

```powershell
node scripts/p0-1/run.ts verify:package
node scripts/p0-1/run.ts verify:cache
node scripts/p0-1/run.ts test:p0-1
node scripts/p0-4a-publish/run.ts verify
node --test --test-concurrency=1 scripts/p0-4a-publish/offline.test.ts
node scripts/p0-4a-report/run.ts verify
node --test --test-reporter=tap --test-concurrency=1 scripts/p0-4a-report/offline.test.ts
node scripts/p0-4b/run.ts published
node scripts/p1/run.ts release
node scripts/p2/run.ts freeze
node scripts/p1-host/run.ts published
node scripts/judge-guide/run.ts verify
node --test --test-reporter=tap --test-concurrency=1 scripts/judge-guide/offline.test.ts
```

需要复核 3B、3C 和 3D 历史套件时，可继续使用仓库已有 npm 入口。

```powershell
npm test
npm run test:3b
npm run test:3c
npm run test:3d
npm run judge:3c:final
```

P0-4A 组合报告可以在独立输出目录生成。

```powershell
node scripts/p0-4a-report/compose-report.ts --no-suite --out-dir evidence-pack/p0-4a-ci
node scripts/p0-4a-report/run.ts artifacts --no-suite --out-dir evidence-pack/p0-4a-ci
```

## 30 分钟本机 Studio、EDA、伴侣与 MCP 核验

<a id="judge-30m"></a>

本节需要 Node.js 24。需要真实工程回读时还需要本机 JLCEDA Pro `4.1.128.eafc08c8`、`HALF_OFFLINE` 和已保存的 `.eprj3` 工程。

```powershell
node scripts/studio/run.ts --no-open
node apps/cli/src/index.ts doctor --json
node apps/cli/src/index.ts audit --project "<工程路径>" --json
node apps/cli/src/index.ts verify --project "<工程路径>" --json
node scripts/p2/run.ts pack
node scripts/p2/connect.ts --bin "<嘉立创EDA可执行文件路径>"
node apps/cli/src/index.ts mcp-config --host codex --project board "<工程绝对路径>" --pack fab "<制造目录绝对路径>"
node scripts/p1-host/run.ts inspect docs/p1-host/acceptance-v1.json
```

`.eext` 伴侣只读定位、Studio 源树绑定和 MCP 工具配置必须保持只读路径。真实第三方宿主的正式运行证据以 A1 回执为准。

## 公开证据与 SHA-256 锚点

<a id="judge-hashes"></a>

来源为 `local` 的行由 A3 校验器逐字节读取当前工作树。来源为 `release:*` 或 `archive:*` 的行绑定已公开发行资产或封存归档，离线校验器核对其登记值。

<!-- A3-HASHES-BEGIN -->
| 文件或归档 | 来源 | 字节数 | SHA-256 |
|---|---|---:|---|
| `README.md` | local | 60,573 | `df90ed30b108bce7eca2e2858599a5f516e02874a34ba9f5536f8a634d67cc5b` |
| `package.json` | local | 2,826 | `fbb9deb1263f22d4a3154c0c8631db809634e274377293226babcf385dcb9103` |
| `fixtures/unseen-3b/requirements.json` | local | 5,330 | `ea2b30525c9629e7c9af8a6cccffe7b2251d00e1003365d6fa308a42baf61b6c` |
| `fixtures/stress-3c/v1/holdout.json` | local | 34,489 | `55bcd4405beeffd566530fb01bf1252c546172b1a61efb4886d0fe772138f65a` |
| `docs/p0-4a-amend/registration.json` | local | 3,860 | `1c5023cc7c5db5c7a5637f803df7d9562fb3e7088ec6ec0a53fe91a33585ddbf` |
| `docs/p0-4a-amend/evidence-v1.json` | local | 833,675 | `0c11cadf27943042bd268283ae34c35a4489498e85cbef640e44cd27493f624b` |
| `docs/p0-4a-amend/ACCEPTANCE.md` | local | 12,384 | `42b1d98aa5d26e092ca879eada49478e1b7ac71303a34aae772d416659185ece` |
| `docs/p0-4b/evidence-v1.json` | local | 554,215 | `7d7a02dfe80655f634bbaac0c5e358c7e4635bc5cf772fdb772f0f184bdb949a` |
| `docs/p0-4b/ACCEPTANCE.md` | local | 2,480 | `85b24563016471650e6e3fa5f55baddc362a3121ad3505c763684c9987f075e6` |
| `docs/releases/v0.4.0.json` | local | 2,478 | `2cd45844b6ea580235cf814346c4252ca0a8ccb05f0c8b666884f7c3951c191f` |
| `docs/releases/v0.4.0.md` | local | 4,332 | `60d55f17152968a13a5923670c5b7ac63fa193a238679ab63a9c202a7813dba8` |
| `docs/p2-gui/attempt-v1.json` | local | 3,018 | `461e6bd0230f49c68174a22209860c412cff7d1edde7078aa16f8444237a27ab` |
| `docs/p2-gui/resume-v1.json` | local | 5,221 | `f067d89170ed2d09348b91cbd05e847ea75e5a92b38551d2e8915c60393d23b3` |
| `docs/p1-host/acceptance-v1.json` | local | 14,364 | `15899560367d057c3ffd81e1b02d3d1016dff150240db84ba8d16dde4c79f956` |
| `docs/p1-host/ACCEPTANCE.md` | local | 10,518 | `b11767df68f2f4cf63bb94feeee057807d17c22bae6d868246b0ac023083b5b4` |
| `v0.3.1-evidence/VeriBoard-Demo.html` | release:v0.3.1-evidence | 1,651,033 | `07c4e1eb082bd390277d165fd01d4807f98ca0a5cf7e92ab603693e800b3f670` |
| `v0.3.1-evidence/VeriBoard-3C-Evidence-v1.zip` | release:v0.3.1-evidence | 16,112,402 | `c7eafec45c6b502f54a08e0a17fe269a0c9bde245eb085b94e06ac48024b2c38` |
| `v0.4.0/VeriBoard-Promo-v2-1080p.mp4` | release:v0.4.0 | 71,095,987 | `1a1e442f3724ade910e4e533b911bfe28b6869d2ff838b6ff1f4d6963624e2ac` |
| `v0.4.0/VeriBoard-Promo-v2-1080p-Lite.mp4` | release:v0.4.0 | 33,729,981 | `cacfe87d3d854448bf6ce5be47e26fcaa8cb746179a7fd1847d01e222f468911` |
| `v0.4.0/VeriBoard-Promo-v2.zh-CN.srt` | release:v0.4.0 | 4,092 | `08892cdbc8a0f89d8bbc0c5e0b4c038e9a1a5d6e7fbbe11ea2f954bc39f0aa44` |
| `v0.4.0/VeriBoard-Promo-v2-Poster.png` | release:v0.4.0 | 1,263,250 | `825cd56dd72f0f450f66a967cfa9d3d4369be80e981d12d1c996c20cef9a8bfd` |
| `v0.4.0/VeriBoard-Promo-v2-Contact-Sheet.png` | release:v0.4.0 | 3,174,877 | `a13ff6fe3bdd49bf44f6ca7c1709260367fe8f0621c1a7c402d824bd60baa03f` |
| `v0.4.0/VeriBoard-Promo-v2.json` | release:v0.4.0 | 2,478 | `2cd45844b6ea580235cf814346c4252ca0a8ccb05f0c8b666884f7c3951c191f` |
| `v0.4.0/SHA256SUMS.txt` | release:v0.4.0 | 579 | `a6da53eaced24b5cdd2896b4b66e561657043c0f497e0cd6f4d9e4ec8c03b9f4` |
| `VeriBoard-Companion-0.1.0.eext` | archive:.eext-0.1.0 | 18,056 | `e4797674c9407e965b4ae712cc311133c68f203d36ce2087f5c173443181b7bb` |
<!-- A3-HASHES-END -->

3C 独立归档根摘要为 `285afe80b6c921c27ebe0e9c55058954a4e973540afc72f3adbbf697e422ad65`。
3C 归档 ZIP 为 16,112,402 字节，下载文件 SHA-256 为 `c7eafec45c6b502f54a08e0a17fe269a0c9bde245eb085b94e06ac48024b2c38`。

## 诚实能力边界

<a id="judge-boundaries"></a>

### 3C 独立场景

- 全集通过 `88/90`，`unsafeRelease=0/90`，`officialPass=false`。
- B01 物理必拒留出集为 `1/2`，因此预登记总门禁保持失败。
- 两个留出失败样本保留原始安全阻断结果，未通过事后重跑追认成功。

### P0-4B 外部真实工程

- 12 个外部真实开源工程，75/75 请求符合预登记预期。
- 45/45 修改请求在支持域安全拒绝。
- `originalQuotaSatisfied=false`。
- `externalAutoMutationRate=null`。
- 原始工程变化为 0 B，外部模型调用为 0。

### P0-4A 结构化决策消融

- 336/336 逻辑请求封存。
- 276 个回答继承自原始批次，原始状态保持 `INCOMPLETE`。
- 两次显式恢复，`operatorAuthorizedRecoveries=2`，恢复序号为 `[277,311]`。
- E−D 为 `+4.17 pp`，95% CI 为 `[−1.39, +11.11] pp`，区间跨零。
- E 为 `66/72`，C_rules 为 `24/24`。当前观测中 C_rules 通过率高于 E。
- `actualComputeEqualityEstablished=false`，`actualBoardExecutionMeasured=false`。

### P2、S1 与 S3

- P2 隔离无头画布为 `12/12`，VBUS 图元身份为 `27/27`。
- S1 真实桌面 GUI 手工导入与顶部菜单交互通过，原理图 3 项、PCB 5 项。
- S1 的 `realGuiDiscoveryPositiveObserved=false`，工程路径使用 `USER_CONFIRMED_PATH`。
- S3 浏览器套件使用受控工程服务替身，`realEdaExecutedByThisSuite=false`。
- S3 只读状态条、源树漂移告警和四态服务端状态保持独立证据边界。

### P1 与 A1

- v0.4.0 历史发行快照保持 `historicalV040ThirdPartyHostExecution=false`。
- A1 真实 `codex-cli 0.179.0` 运行时完成 7/7 工具发现与 7/7 不同工具实际调用。
- A1 完成 5/5 无头会话关闭确认。
- 默认修改拒绝返回 `SERVER_READ_ONLY`。
- `interactiveHostGuiApprovalUiVerified=false`，未验证宿主 GUI/TUI 审批界面。
- A1 观察到后台 WebSocket 连接失败，因此不宣称零网络尝试。

### 全局硬件放行边界

```text
M4/M5 未完成
未实施实物打样与上电测试
未实施 EMC、可靠性或制造认证
hardwareRelease="HOLD"
```

## 十条 CI 工作流索引

<a id="judge-ci"></a>

| 工作流 | 主要范围 |
|---|---|
| [ci.yml](../.github/workflows/ci.yml) | 核心单测、缓存和 3B 离线门禁 |
| [p0-1.yml](../.github/workflows/p0-1.yml) | Demo、缓存、证据发行 |
| [p0-2.yml](../.github/workflows/p0-2.yml) | 工程服务与隔离工作区 |
| [p0-3.yml](../.github/workflows/p0-3.yml) | Studio、模型安全和浏览器门禁 |
| [p0-4a.yml](../.github/workflows/p0-4a.yml) | P0-4A 公开证据、README、P2 和组合报告 |
| [p0-4b.yml](../.github/workflows/p0-4b.yml) | 外部工程适用性与支持域拒绝 |
| [p1.yml](../.github/workflows/p1.yml) | SMT、MCP、Skill、发行和隐私 |
| [s3.yml](../.github/workflows/s3.yml) | 伴侣只读状态条和双浏览器 |
| [a1.yml](../.github/workflows/a1.yml) | 真实 Codex CLI MCP 宿主证据 |
| [a3.yml](../.github/workflows/a3.yml) | 评委导航、链接、命令、哈希、边界和双平台回归 |

A3 不重新执行历史模型调用，不启动 EDA，不改变任何历史实验分母。


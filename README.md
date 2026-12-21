<div align="center">

<img src="./docs/assets/hero-banner.jpg" alt="VeriBoard 真源造板" width="100%" />

# VeriBoard · 真源造板

**嘉立创EDA专业版的 AI 硬件设计与工程审查助手**

从需求规划、原生工程回读，到选择性 ECO、受控换料与贴装前物理对账。

<p>
  <img src="./docs/assets/badges/eda-engine.svg" alt="JLCEDA Pro v4.1.128 无头验证" height="22" />
  <img src="./docs/assets/badges/zero-deps.svg" alt="零第三方 npm 运行时依赖" height="22" />
  <img src="./docs/assets/badges/unit-tests.svg" alt="历史核心测试 171 项及 3C 26 项" height="22" />
  <img src="./docs/assets/badges/unseen-3b.svg" alt="陌生需求可行集 11/13" height="22" />
  <img src="./docs/assets/badges/oracle-3c.svg" alt="90 场景通过 88 项，不安全放行 0 项" height="22" />
  <img src="./docs/assets/badges/license.svg" alt="MIT" height="22" />
</p>

### 一块原生 DRC 零错误的板，仍然可能存在电气故障。

**[▶ 30 秒交互体验](https://yangr8640-eng.github.io/veriboard-agent/)　｜　[观看 1080p 演示片](#sec-video)　｜　[启动本地 Studio](#sec-studio)**

[下载离线 Demo](https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.1-evidence/VeriBoard-Demo.html) · [贴装前审查](#sec-smt) · [接入 MCP](#sec-mcp) · [评委复现](#sec-quickstart)

**v0.4.0** · Node.js 24 · 本地工程工作台 · 7 个受控 MCP 工具

</div>

---

## 快速选择入口

| 希望完成的工作 | 入口 | 运行条件 |
|---|---|---|
| 浏览真实故障与修复证据 | [在线交互 Demo](https://yangr8640-eng.github.io/veriboard-agent/) | 浏览器 |
| 离线查看完整 B02 示例 | [单文件 HTML](https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.1-evidence/VeriBoard-Demo.html) | 下载后直接打开 |
| 检查自己的工程、预演 ECO | [VeriBoard Studio](#sec-studio) | Node.js 24、JLCEDA Pro |
| 在嘉立创EDA内查看工程摘要、定位器件与网络 | [嘉立创只读伴侣](#sec-companion) | Node.js 24、JLCEDA Pro，独立扩展探针 |
| 复核五组消融实测与事故敏感性 | [P0-4A 正式实验](#sec-p04a) | Node.js 24、完整 Git 历史，无需模型凭据 |
| 评委快速验收导航 | [A3 评委快速验收导航](./docs/JUDGE-GUIDE.md) | 30 秒到完整证据、离线门禁与哈希锚点 |
| 核对 BOM、CPL、Gerber 与焊盘 | [SMT 贴装前审查](#sec-smt) | 仅制造包模式无需 EDA |
| 在工程助手中调用确定性工具 | [MCP Server 与 Skill](#sec-mcp) | Node.js 24、支持 stdio 的宿主 |
| 重新执行历史无头工程基准 | [快速开始](#sec-quickstart) | Node.js、JLCEDA Pro |
| 独立复核冻结的 90 个场景 | [3C 证据归档](#sec-3c-eval) | 完整 Git 历史、Node.js 24 |

> **工程安全边界**
>
> 已有工程的修改只写入独立副本。工程检查、操作验签及整板状态分别判定。
>
> 默认工程体检与 SMT 审查不调用外部模型。
> 实物放行持续保持 `hardwareRelease="HOLD"`。
>
> 官方在线 DFM、贴装匹配预览及实物上电测试尚未完成。

[实测成绩](#sec-scorecard) · [工程画廊](#sec-gallery) · [系统架构](#sec-arch) · [嘉立创只读伴侣](#sec-companion) · [外部真实工程](#sec-p04b) · [五组消融实测](#sec-p04a) · [能力边界](#sec-boundaries) · [独立证据复算](#sec-3c-eval)

---

## 一块 DRC 零错误的板，还藏着多少问题？

打开 [VeriBoard 交互式 Demo](https://yangr8640-eng.github.io/veriboard-agent/)，选择一个问题，即可查看真实工程的修复前后差异。

| 工程检查 | 修复前 | 修复后 |
|---|---:|---:|
| 原生 SCH + PCB DRC 错误 | 0 | 0 |
| VeriBoard P0/P1 阻断项 | **11** | **0** |
| C2.1 ↔ U2.4 焊盘 XY 中心距 | 26.125 mm | 2.034 mm |
| VBUS 全段最小线宽 | 5.5 mil | 约 20.0 mil |
| 未布通飞线 | 0 | 0 |
| 健康器件位置锁 | — | 9/9，最大位移 0 mil |
| P2 工程建议 | 1 | 1 |

本例来自嘉立创EDA专业版 `4.1.128` 的 B02 无头工程执行与独立回读。

交互页面内含真实原理图及 PCB 导出图片、矢量几何叠图、四级证据追溯、双模型盲审记录与六文件字节级回滚演练。

> **体验边界**
>
> Demo 展示已录制的工程证据，不启动本机 EDA，不调用模型，不读取访客工程。
> 修复后仍有一项 USB 数据线 ESD 保护建议。原生 DRC 零错误与 P0/P1 清零均不能替代实物测试。
>
> 当前主分支已提供 **VeriBoard Studio** 本地工程工作台。工作台仅监听 `127.0.0.1`，使用一次性引导鉴权及独立的反 CSRF 令牌。工程修改在隔离副本执行，原工程通过文件树摘要检查。
>
> `v0.3.1-evidence` 中的单文件 Demo 保留其原有离线证据展示功能。Studio 从当前源码运行，尚未提供独立安装包。

---

<a id="sec-video"></a>

## 宣传演示片《零错误之后》

**03:30 · 1080p · 30 fps · 普通话配音**

从原生 DRC 零错误的隐性故障开始，演示硬件契约、工程支持等级、
选择性修复、跨封装引脚映射、整单报价与数字化制造审查。

<div align="center">
  <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/tag/v0.4.0">
    <img src="./docs/assets/promo-video-card.jpg" alt="观看 VeriBoard v0.4.0 宣传演示片，时长三分三十秒" width="100%" />
  </a>
  <p>
    <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.4.0/VeriBoard-Promo-v2-1080p-Lite.mp4"><b>轻量版 MP4</b></a> ·
    <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.4.0/VeriBoard-Promo-v2-1080p.mp4"><b>1080p 高质量版</b></a> ·
    <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.4.0/VeriBoard-Promo-v2.zh-CN.srt"><b>中文字幕</b></a> ·
    <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.4.0/SHA256SUMS.txt">SHA-256</a>
  </p>
</div>

### 片中有哪些真实操作？

第 10 幕包含 30 秒连续 Studio 报告浏览录屏。
本地工作台通过真实 JLCEDA Pro 无头引擎读取 E2-B 工程，
与归档制造包完成 BOM、CPL、PCB 和 CAM 专项核对。

录制从计算完成后开始，保留原生引擎告警、贴装专项判定、
传感器阻焊桥、连接器槽孔和制造证据边界。

其余分镜结合原生 PCB 导出、冻结实验数据与明确标注的工程示意图。

<details>
<summary>展开查看 22 幕演示片精选分镜</summary>

<img src="./docs/assets/promo-contact-sheet.jpg" alt="VeriBoard v2 演示片九宫格精选分镜" width="100%" />

</details>

- [正式发行说明](./docs/releases/v0.4.0.md)
- [机器可读发行清单](./docs/releases/v0.4.0.json)
- [历史 v1 预览片](https://github.com/yangr8640-eng/veriboard-agent/releases/tag/v0.3.0-preview)

---

## 为什么开发 VeriBoard？

硬件工程中的许多错误无法仅靠几何规则发现。

例如，USB-C 单侧 CC 下拉缺失、UART 输出冲突、I²C 上升时间超限、稳压器输出有效电容不足，以及跨封装换料后的引脚角色错误。

VeriBoard 将设计需求、实际回读与拟议修改分别记录为 `Required`、`Observed`、`Proposed`，结合模型规划、确定性电气检查和原生 EDA 执行，形成可追溯的验证过程。

<img src="./docs/assets/four-loops-banner.jpg" alt="正向设计、工程诊断、语义换料、独立复核四项能力概念图" width="100%" />

| 能力 | 已完成的验证范围 |
|---|---|
| 正向设计 | 13 个可组合功能块、3 类拓扑、40 种电气配置、16 项冻结陌生需求 |
| 工程诊断 | 经典 B02 的 8 域 11 项高优违规、最小侵入 ECO 和事务回滚 |
| 供应链迁移 | 45 颗候选器件、整单采购计算、跨封装电气角色重映射 |
| 独立复核 | 90 个冻结场景、四方互连核对、三维去耦几何、内容摘要及签名 |

---

<a id="sec-scorecard"></a>

## 一、实测成绩

以下为对应版本的冻结实验记录。样本范围、失败案例和未完成验证分别披露。

| 验收维度 | 结果 | 复核入口 |
|---|---|---|
| 经典 B01/B02/B03 | 3/3 | `.\judge.ps1` |
| 核心测试历史基线 | 171/171 | `npm test` |
| 3B 专项测试历史基线 | 8/8 | `npm run test:3b` |
| 3C 专项测试历史基线 | 26/26 | `npm run test:3c` |
| 3D 协议测试历史基线 | 131/131 | `npm run test:3d` |
| 历史录制缓存 | 6 份审查 + 20 份规划 + 16 份 3C 开发规划 | `node scripts/p0-1/run.ts verify:cache` |
| 陌生自然语言需求 | 可行 11/13，必拒 3/3 | `npm run judge:3b` |
| 3C 开发集 | 60/60 | [独立归档](#sec-3c-eval) |
| 3C 首次封存留出集 | 28/30 | 预登记总门禁 FAIL |
| 3C 全集 | 88/90，未观察到不安全放行 | `npm run judge:3c:final` |
| 证据发行版新增检查 | 入口接线、缓存隔离、ZIP 完整性 | `node scripts/p0-1/run.ts test:p0-1` |
| P0-2 工程服务离线 | 107/107 | `node scripts/p0-2/run.ts offline` |
| P0-3 工作台离线 | 156/156，含上述 107 项 | `node scripts/p0-3/run.ts offline` |
| P0-4B 离线回归 | 254/254 | `node scripts/p0-4b/run.ts offline` |
| P0-4B 外部工程适用性 | 75/75 请求符合预期，65/65 会话确认关闭 | [正式验收记录](./docs/p0-4b/ACCEPTANCE.md) |
| P1 贴装审查离线 | 41/41 | `node scripts/p1/run.ts offline` |
| P1 贴装审查真机 | 5/5 场景，7/7 独立无头会话关闭 | [贴装前审查](#sec-smt) |
| P1 MCP 离线 | 21/21 | `node scripts/p1/run.ts mcp` |
| P1 MCP 真机 | 16/16 场景，15/15 会话关闭，2 次隔离副本发布 | [MCP 与 Skill](#sec-mcp) |
| P1 便携配置与 Skill | 8/8 | `node scripts/p1/run.ts mcp-config` |
| P1 产品离线合计 | 70/70 | 41 项 SMT + 21 项 MCP + 8 项配置 |
| P0-4A 正式采样 | 修订协议封存 336/336，继承 276，显式恢复 2 次 | [验收报告](./docs/p0-4a-amend/ACCEPTANCE.md) |
| P0-4A 五组消融 | B 61/72，C 20/24，D 63/72，E 66/72，C_rules 24/24 | [完整对照与限制](#sec-p04a) |
| P0-4A 主要比较 | E−D +4.17 pp，95% CI [−1.39, +11.11] pp，区间跨零 | `node scripts/p0-4a-publish/run.ts verify` |
| P2 嘉立创只读伴侣离线 | 38/38 | `node scripts/p2/run.ts offline` |
| P2 隔离无头画布与 Studio | 12/12，VBUS 27/27，未授权请求拒绝 15/15，原工程变化 0 B | [伴侣验收边界](#sec-companion) |

不同阶段存在包含关系及复用测试，未将全部历史套件简单累加为独立样本数。
P1 历史边界检查及发行资源校验分别统计。

真实 EDA 工程验收使用 Windows 本机的已校准编辑器环境。
GitHub Actions 的跨平台离线测试不代替真实无头工程执行。

> 3C 的 `88/90` 是场景通过数。由于留出集 B01 物理必拒证明仅达到 `1/2`，预登记总门禁仍为 `officialPass=false`。

---

<a id="sec-gallery"></a>

## 二、真实 EDA 图像与交互证据

除页首主视觉及四项能力概念图外，下列工程图片来自 JLCEDA Pro 原生导出或 VeriBoard 离线报告。

### 2.1 三种正向设计拓扑

<img src="./docs/assets/topology-gallery-3b.png" alt="三类真实无头合成 PCB" width="100%" />

- A 族，USB-C 传感与串口遥测节点，25 个器件。
- B 族，12V 工业采集与 Buck 降压节点，23 个器件。
- C 族，无主控 USB-TTL 调试桥，16 个器件。

<details>
<summary>查看原生原理图导出</summary>

<img src="./docs/assets/b01-schematic-overview.png" alt="B01 原理图" width="100%" />

</details>

### 2.2 跨封装迁移与制造候选板

<img src="./docs/assets/e2-twin-pcb-comparison.png" alt="E2 两款制造候选 PCB 对比" width="100%" />

| 项目 | E2-A-B01 | E2-B-TLV755 |
|---|---|---|
| 主稳压器 | AMS1117-3.3 | TLV75533PDBVR |
| 立创编号 | C2891839 | C404027 |
| 封装 | SOT-223 | SOT-23-5 |
| 板框 | 48 × 36 mm | 48 × 36 mm |
| 顶层最小异网铜距 | 5.6279 mil | 5.9330 mil |
| 底层最小异网铜距 | 6.3103 mil | 6.0699 mil |
| 过孔数 | 16 | 22 |

迁移后除 U1 外其余 20 个器件的中心位置与角度均保持不变。板 B 的第 4 脚按 NC 契约处理。

两款工程均已形成制造文件包并完成项目定义范围内的数字化几何复核。

**制造证据层级**

| 层级 | 检查内容 | 已取得的证据 |
|---|---|---|
| M1 | 工程格式、SCH/PCB DRC、飞线 | E2 已完成原生观测，保留 SCH 原生警告 |
| M2 | 项目定义的电气、网络及功耗筛查 | 已取得受控工程专项证据，保留适用性限制 |
| M3 | Gerber、板边、钻孔、阻焊与钢网等 | 已完成对应历史 CAM 几何复核及 P1 制造专项核查 |
| M4 | 官方在线 DFM 与 SMT 贴装匹配预览 | 尚未正式取证 |
| M5 | 实物加工、装配、上电、纹波、温升及通信测试 | 本次未实施 |

E2-A 与 E2-B 在本次 P1 无头复验中均保留一项
`ATTRMATCHCODE` 原理图警告，PCB DRC 与飞线实测均为零。

两板均记录 `readClass="SCHEMA_ONLY"` 和 `verifiedFormat=true`。
当前证据不支持宣称原始工程文档流已经通过全部严格格式检查。

P1 贴装工具核对制造文件与工程回读的适用子集，
没有重新执行历史 CAM 工具的全部异网铜距计算，
也不签发完整制造认证。

### 2.3 交互式证据工作台

| PCB 几何叠图 | 跨封装引脚对账 |
|---|---|
| <img src="./docs/assets/workbench-b02-c2-diff.png" alt="B02 去耦及电源几何修复" width="100%" /> | <img src="./docs/assets/workbench-b03-u1-cross-package.png" alt="B03 角色重映射" width="100%" /> |

B02 的原始 E06 诊断指出 C1 与 U2.4 距离为 8.94 mm。实际 ECO 移动 C2 后，C2.1 与 U2.4 的焊盘 XY 中心距从 26.125103 mm 降至 2.034056 mm。C2 的器件中心位移为 27.617 mm。

B03 跨封装映射保留输入、接地和输出的电气角色。新器件 EN 接 VBUS，第 4 脚明确为 NC。

| 双模型分歧与仲裁 | 隔离工程回滚 |
|---|---|
| <img src="./docs/assets/workbench-b02-arbitration.png" alt="双模型审查仲裁" width="100%" /> | <img src="./docs/assets/workbench-b02-rollback.png" alt="六文件 SHA-256 回滚复核" width="100%" /> |

回滚演练在独立临时工程副本注入 39 字节损坏记录，随后逐文件核对基线与恢复结果。

该演练验证文件内容恢复，不对断电原子性、ACL 或文件系统时间戳恢复作出保证。

---

<a id="sec-arch"></a>

## 三、工程架构

```mermaid
flowchart TD
    INPUT["需求与工程输入"] --> CONTRACT["三态硬件契约"]
    MODEL["模型规划"] --> CONTRACT
    CONTRACT --> CHECK["确定性电气与几何预检"]
    CHECK --> LAYOUT["功能块展开与 PCB 布局"]
    LAYOUT --> EDA["JLCEDA Pro 无头执行"]
    EDA --> READ["独立会话工程回读"]
    READ --> VEMRE["电气与物理检查"]
    VEMRE --> REVIEW["模型盲审与证据仲裁"]
    REVIEW --> ECO["ECO 与事务回滚"]
    ECO --> EDA
    READ --> ORACLE["3C 独立实验裁判"]
    READ --> REPORT["工程证据和制造文件"]
    REPORT --> DEMO["单文件交互 Demo"]
```

### 16 个核心包

| 包 | 职责 |
|---|---|
| `contract-ir` | 三态硬件契约及引证结构 |
| `block-library` | 无固定位号功能块 |
| `device-resolver` | 系统库器件与真实符号、焊盘几何绑定 |
| `planner` | 需求约束、模型规划及有界重规划 |
| `placement` | 原理图分层、PCB 布局及去耦匹配 |
| `intent-compiler` | 契约编译与 11 项预检 |
| `circuit-synthesis` | 原生绘图、自动布线及验证 |
| `jlc-adapter` | CLI 进程、无头会话及生命周期管理 |
| `eprj3-codec` | V3 工程流解析及 ticket 合并 |
| `project-reader` | 原生器件、网表、走线和 DRC 回读 |
| `vemre` | 13 类确定性工程规则 |
| `supply-chain` | 候选筛选与整数微元整单采购计算 |
| `llm-gateway` | 历史模型网关及请求身份回放 |
| `cross-verifier` | 独立盲审和确定性仲裁 |
| `eco-engine` | 快照、修复、制造文件与证据报告 |
| `independent-oracle` | 3C 独立实验复核 |

### 产品应用与发行工具

| 目录 | 职责 |
|---|---|
| `apps/studio/` | 本地工程工作台、工程登记、任务互斥、操作确认和沙箱证据查看 |
| `apps/engineering-service/` | CLI 与 Studio 共用的类型化工程服务、支持域分级及独立验签 |
| `apps/project-workspace/` | 原工程基线、工作副本、候选副本、结果发布及失败恢复 |
| `apps/runtime/` | 外部 HTTPS 模型网关、内存凭据、请求预览及历史录制隔离 |
| `apps/cli/` | 通用工程 CLI 与历史 benchmark 入口 |
| `scripts/studio/` | Studio 启动器与安全退出 |
| `scripts/p0-1/` | 固定摘要、Demo 构建、ZIP 发行和验收 |
| `scripts/p0-2/` | 工程隔离、支持域分级及真实 EDA 写入验收 |
| `scripts/p0-3/` | 模型安全、HTTP 会话、浏览器交互及工作台验收 |
| `scripts/p0-4b/` | 外部真实工程注册、固定提交物化、适用性验收及独立证据复核 |
| `docs/p0-4b/` | 外部工程预登记协议、上游许可证据、正式验收记录及脱敏测量数据 |
| `dist/release/` | 本地生成或恢复的发行资产，不进入主分支 |
| `dist/pages/` | 静态体验页面 |
| `.cache/` | 本地工作区、录制、审批记录和取证文件，不进入 Git |
| `apps/engineering-service/src/smt/` | 制造文件解析、贴装投影、极性与 CAM 专项复核 |
| `apps/mcp/` | 原生 stdio MCP、工具白名单、一次性预演账本与配置生成 |
| `skills/veriboard/` | 硬件工程操作规程及人工审批要求 |
| `scripts/p1/` | SMT、MCP、配置、发行及历史边界门禁 |
| `docs/mcp/` | MCP 宿主配置和工程执行说明 |
| `docs/releases/` | 正式发行说明与公开资源摘要 |

项目采用原生 TypeScript 执行。当前核心运行时不依赖第三方 npm 包。

---

<a id="sec-quickstart"></a>

## 四、快速开始与评委复现

### 4.1 只想体验

打开 [在线 Demo](https://yangr8640-eng.github.io/veriboard-agent/)。

也可以下载 [单文件 HTML](https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.1-evidence/VeriBoard-Demo.html)，使用 Chrome 或 Edge 双击打开。单文件版本无需本地 HTTP 服务。

<a id="sec-studio"></a>

### 启动 VeriBoard Studio

工作台采用本地 Web 界面，使用 Node.js 24 直接执行 TypeScript，无需安装第三方 npm 运行时依赖。

取得当前仓库源码后，可选择任一启动方式。

| 平台 | 启动方式 |
|---|---|
| Windows | 双击仓库根目录 `start-studio.cmd` |
| Linux / macOS | `./start-studio.sh`，或 `sh ./start-studio.sh` |
| 通用 Node.js 入口 | `node scripts/studio/run.ts` |
| 统一 CLI 入口 | `node apps/cli/src/index.ts studio` |

工作台默认自动选择空闲回环端口并打开浏览器。需要自行选择浏览器时可运行：

```powershell
node scripts/studio/run.ts --no-open
```

在浏览器中打开控制台给出的一次性引导链接。该链接包含短期引导票据，请勿分享或保存到公开日志。

真实工程操作还需要本机安装嘉立创EDA专业版。当前校准环境为 `4.1.128`、`HALF_OFFLINE` 半离线模式，主要真机验证平台为 Windows。

#### 第一次检查自己的工程

1. 在「工程中心」粘贴已保存的 `.eprj3` 文件或工程目录绝对路径。
2. 进入「工程体检」，运行本地确定性检查。此步骤无需配置模型。
3. 检查支持等级、已覆盖规则以及 SCH DRC、PCB DRC、飞线的独立测量状态。
4. 对支持自动修改的工程生成 ECO 预演，核对目标网络和计划摘要，勾选需要执行的操作。
5. 修改完成后检查操作结果、剩余阻断项、原工程变化量和独立验签证据。需要继续修改时，将新生成的结果副本重新登记。

也可以直接克隆 B02 或 B03 的干净母板，在本地隔离沙盒中体验工程操作。历史故障及其修复记录可通过内置只读 Demo 查看。

#### 环境诊断与安全边界

| 状态 | 含义 |
|---|---|
| `CONNECTED` | 本地编辑器和后台桥接已连接 |
| `COLD_STANDBY` | 本地环境满足运行前提，首次工程任务会按需唤醒引擎 |
| `BLOCKED` | 运行模式、版本或桥接状态存在阻断 |
| `UNAVAILABLE` | 编辑器不可用或探测证据不完整 |

Studio 仅监听 `127.0.0.1`，校验 Host、Origin、会话 Cookie 及反 CSRF 令牌。工作台一次只执行一个重任务。模型凭据、工程登记与待确认操作随当前进程结束失效。

默认工作目录为 `.cache/studio/`。生成的工程副本和工作区证据保留在磁盘，解除登记不会删除原工程。

关闭服务使用 `Ctrl+C`。正在运行的工程任务会完成必要的会话关闭及文件校验。

内置 Demo 需要已签收的 `VeriBoard-Demo.html`。从 [证据发行版](https://github.com/yangr8640-eng/veriboard-agent/releases/tag/v0.3.1-evidence) 下载后放入 `dist/release/`，工作台会校验其 SHA-256。缺少该文件时，其他工程功能仍可使用。

<a id="sec-companion"></a>

### 嘉立创EDA只读伴侣

嘉立创EDA专业版只读伴侣 `0.1.0` 支持工程摘要、当前原理图页的唯一位号定位，
以及 PCB 器件、单个唯一焊盘和可核验网络的定位。

定位会改变当前选中集合与画布视口。
扩展不提供工程保存、图元修改、自动布线或外部模型调用。
无需开启扩展的外部交互权限。

#### 构建与接入

```powershell
node scripts/p2/run.ts offline
node scripts/p2/run.ts pack
node scripts/p2/connect.ts --bin "<嘉立创EDA可执行文件路径>"
```

构建产物位于 `.cache/p2/artifacts/`。
使用 Studio 接入前，请先保存工程。
宿主提供有效路径时，可从候选工程中选择。
本次桌面实测中，用户窗口只提供工程标题而未提供路径；
可在交互终端明确指定已保存的 `.eprj3`，核对完整路径和源树 SHA-256 后输入 `YES`。
标题只用于一致性检查，不能独立证明窗口对应的物理工程路径。

伴侣模式在工程登记、任务提交、执行前和成功结果回读时核对工程身份。
服务端仅允许受控的本地诊断、工程体检与验证。
扩展不直接向 Studio 推送未保存的画布内容。

#### 已取得的验收证据

以下为 P2 最终校准运行的汇总。
环境为 JLCEDA Pro `4.1.128.eafc08c8`、`HALF_OFFLINE`，使用冻结 B02 母板的独立物理副本。

| 项目 | 实测结果 |
|---|---|
| 离线测试 | 38/38，含 28 项扩展测试和 10 项工程发现及 Studio 测试 |
| 隔离无头真实画布 | H01–H12 12/12 |
| VBUS 图元身份 | 27/27，18 条走线、4 个过孔、5 个焊盘 |
| 视口包含 | 45/45 个几何锚点，两种接口坐标表示均通过 |
| 坐标量化复算 | 90/90 个坐标轴满足 0.1 mil 宿主量化公式 |
| 最大单轴绝对差 | 0.0488 mil，校准上限 0.050001 mil |
| Studio 源树绑定只读体检 | L4 PASS，`modelParticipation="NONE"` |
| 未授权请求拒绝 | 15/15 |
| 新建无头会话确认关闭 | 2/2 |
| 原工程与 Studio 输入副本变化 | 均为 0 B |
| 外部模型调用 | 0 |

VBUS 三方身份对账分别使用网络 RPC 的 `globalIndex`、
走线/过孔/逐器件焊盘 getter 的独立身份集合及定位后的实际选中集合。
三组身份均无重复且集合完全相等。

45 个锚点由 36 个走线端点、4 个过孔中心及 5 个焊盘中心组成。
逐轴复算采用 `Q(x) = Math.round(x * 10 + 1e-10) / 10`，要求 `rpc === Q(getter)`。
量化步长与误差上限仅描述当前宿主接口精度，不能作为 PCB 制造或贴装公差。
锚点包含检查也不证明所有铜箔轮廓、圆弧极值及阻焊边界完整可见。

早期运行曾因网络 RPC 身份接口假设及坐标精度假设失败。
校准经过和失败记录见[伴侣验收协议](./docs/p2/ACCEPTANCE.md)。

#### 桌面 GUI 与发行边界

**桌面独立实测：手工导入与顶部菜单交互通过，工程路径自动发现未取得阳性。**

独立实验使用同一封存的 `0.1.0` 扩展归档。
实际桌面截图确认原理图 3 项、PCB 5 项菜单，以及 VBUS 属性面板和定位成功提示均显示选中 27 个图元。
导入身份及权限设置包含操作员核验，未单独取得扩展管理器弹窗截图。

首次路径发现因用户会话返回 `path=null` 而停止，保留原始失败记录。
后继采用活跃窗口标题见证、用户明确确认工程路径及源树摘要的只读接入方式。

| 桌面独立续测 | 实测结果 |
|---|---|
| 用户窗口与菜单 | 4 张关键截图审核；16 项操作员补录 |
| Studio 本地体检 | L4 PASS，模型参与 NONE |
| 伴侣范围外请求 | 15/15 返回 403 |
| 无头体检会话确认关闭 | 1/1，用户窗口保持存活 |
| 冻结母板和桌面实验工程 | 5 个检查点均一致，净变化 0 B |
| 工程模型调用 | 0 |

以上为后继桌面续测，不与历史无头校准会话重复计数。
不支持扩展直接推送 Studio，不自动操作或关闭用户桌面会话。

```text
guiImportVerified=true
headerMenuInteractionVerified=true
realGuiDiscoveryPositiveObserved=false
activeUserWindowObserved=true
hostExposesUserSessionPath=false
automaticProjectPathDiscovery=false
titleAssistedSelectionObserved=true
operatorConfirmedDiskProject=true
physicalWindowBindingProven=false
directStudioPushSupported=false
userSessionAutomationAllowed=false
userSessionInvocationPerformed=false
hardwareRelease="HOLD"
```

- [桌面 GUI 实测、首次失败及证据边界](./docs/p2/GUI-ACCEPTANCE.md)
- [首次失败脱敏回执](./docs/p2-gui/attempt-v1.json)
- [独立续测脱敏回执](./docs/p2-gui/resume-v1.json)
- 离线复核：`node scripts/p2/gui-evidence.ts verify`

该伴侣属于独立可行性探针，既有 `v0.4.0` 发行资产保持原样。

- [构建、安装与使用说明](./docs/p2/README.md)
- [校准方法与验收协议](./docs/p2/ACCEPTANCE.md)

### 4.2 执行真实无头基准

推荐环境：

- Windows 10/11。
- Node.js 24.x。
- Git。
- 嘉立创EDA专业版。开发和验证版本为 `4.1.128`。
- 客户端开启 `HALF_OFFLINE` 半离线模式。

历史核心工具支持的最低 Node.js 版本为 `22.6.0`，部分旧版需要显式启用 TypeScript 类型擦除。P0-1 发行验证和完整 3C 复算统一推荐 Node.js 24。

从 Git 获取完整仓库历史：

```powershell
git clone https://github.com/yangr8640-eng/veriboard-agent.git
Set-Location veriboard-agent
```

Windows 主验证入口：

```powershell
.\judge.ps1
```

仓库另提供 Unix Shell 入口：

```bash
bash ./judge.sh
```

上述脚本使用记录过的模型响应，后续工程绘制、布线、ECO、回读和导出由本机 JLCEDA Pro 实际执行。

无需为模型回放配置 API Key。半离线客户端自身仍可能需要访问系统器件库。

成功运行后打开：

```text
evidence-pack/benchmark-suite-report.html
evidence-pack/B01-synthesis/verification-report.html
evidence-pack/B02-silent-fault/verification-report.html
evidence-pack/B03-supply-eco/verification-report.html
```

若客户端位于自定义目录，可通过 `LCEDA_PRO_BIN` 指定可执行文件。

### 4.3 分项检查

```powershell
npm run doctor

npm test
npm run test:3b
npm run test:3c

node scripts/p0-1/run.ts verify:package
node scripts/p0-1/run.ts test:p0-1
node scripts/p0-1/run.ts verify:entrypoints
node scripts/p0-1/run.ts verify:cache
node scripts/p0-2/run.ts offline
node scripts/p0-3/run.ts offline

npm run verify:3c:public

npm run bench:all:replay
npm run judge:3b
```

P1 产品及发行离线门禁：

```powershell
node scripts/p1/run.ts freeze
node scripts/p1/run.ts boundary
node scripts/p1/run.ts offline
node scripts/p1/run.ts mcp
node scripts/p1/run.ts mcp-config
node scripts/p1/run.ts release
node scripts/p1/run.ts privacy
```

需要独立检查 v0.4.0 下载文件时，将七个发行资产完整放入同一独立目录。

```powershell
node scripts/p1/run.ts release "../veriboard-v040-downloads"
```

该命令核对受版本控制的发行清单、公开图片与下载文件的字节身份。

P0-2 工程服务离线套件包含 107 项检查。P0-3 工作台门禁会重跑这些检查，并增加 49 项模型网关、HTTP 安全、工程确认和启动器测试。

运行 P0-3 完整离线门禁前，需要将固定版本的 `VeriBoard-Demo.html` 放入 `dist/release/`。CI 从同仓库已签收的 Git 对象按字节恢复该资产。

在安装 Chrome 和 Edge 的 Windows 机器上还可以执行：

```powershell
node scripts/p0-3/run.ts browsers
```

浏览器验收使用独立临时浏览器配置、真实 Studio HTTP 服务、受控工程服务替身和本机 Mock 模型。正向规划执行真实确定性预检，工程写入及物理验签由独立的 JLCEDA 真机测试覆盖。截图及结构化报告默认输出至 `.cache/p0-3/browser-evidence/`。

Sprint 3D v10 协议测试使用原始登记摘要：

```powershell
$env:VB3D_REGISTRY_SHA256 = "de9d5cfc7d40b088b96d11c66f5b0be6e4e10c79b20ba0826dd24e14cdaf5793"
npm run test:3d
```

也可以通过独立工具入口执行相同的测试套件：

```powershell
node scripts/p0-1/run.ts test:3d
```

3D v10 将根目录 `package.json` 的完整文件字节纳入实验策略身份。
为保留原始预登记协议，P0-1 的新增发行工具使用独立 Node.js 入口。

3D v10 协议测试保留原始回归含义。
P0-4A 已通过独立修订协议 `p04a-v1.1` 封存 336/336 个逻辑请求。
原始采样批次仍为 `INCOMPLETE`，修订发生在采集开始后。
正式统计、两次显式恢复及反事实分析见[五组消融实测](#sec-p04a)。

公开证据复核与组合报告生成使用 Node.js 24 和完整 Git 历史。

```powershell
node scripts/p0-4a-publish/run.ts verify
node --test --test-concurrency=1 scripts/p0-4a-publish/offline.test.ts
node scripts/p0-4a-report/compose-report.ts
```

默认生成 `evidence-pack/p0-4a/report.html` 和 `integrated-report.html`，
同时输出 Markdown 与 JSON。
若存在 `evidence-pack/benchmark-suite-ablation.json`，组合报告会读取其经典三基准摘要。
缺少该快照时仍可独立生成 P0-4A 报告，并明确标注经典基准快照未提供。

也可以指定独立的经典快照和输出目录。

```powershell
node scripts/p0-4a-report/compose-report.ts --suite "evidence-pack/benchmark-suite-ablation.json" --out-dir "evidence-pack/p0-4a-combined"
```

报告生成器仅读取已封存证据和可选的本地快照，不执行模型调用或启动 EDA。
已有不同内容的输出目录不会被覆盖。

### 4.4 统一工程 CLI 与工程隔离

CLI 和 Studio 共用 `engineering-service`。保留原有 `bench B01|B02|B03|all` 作为历史基准入口。

```powershell
node apps/cli/src/index.ts studio

node apps/cli/src/index.ts doctor --json

node apps/cli/src/index.ts audit --project "<工程路径>" --json

node apps/cli/src/index.ts verify --project "<工程路径>" --json

node apps/cli/src/index.ts repair --project "<工程路径>" --dry-run --json

node apps/cli/src/index.ts migrate --project "<工程路径>" --envelope "<包络文件.json>" --batch 5 --out-of-stock C2891839 --dry-run --json

node apps/cli/src/index.ts create --spec "<设计需求>" --llm=off --json
```

#### 陌生工程支持等级

| 等级 | 已建立的证据范围 |
|---|---|
| L0 | 清单损坏、主流缺失、V3 记录损坏或文档身份无法成立，已证明的结构故障可在零编辑器会话下诊断 |
| L1 | 工程结构可识别，支持有限原生观测、多文档诊断或历史格式兼容读取，完整物理绑定尚未成立 |
| L2 | 严格格式和配对原生文档读取成立，器件、电气拓扑、铜模型或几何证据仍有限制 |
| L3 | 已建立相应器件、连接及确定性物理规则证据，当前修改尚未取得全部执行资格 |
| L4 | 当前操作满足已登记执行策略和支持域条件，可以继续检查预演指纹、操作选择与独立写入授权 |

具体判定以服务返回的 `coveredChecks`、`uncoveredAreas`、`blockedReasons` 和 `autoMutationAllowed` 为准。

原生 SCH DRC、PCB DRC 和飞线分别记录 `MEASURED`、`UNMEASURED` 或 `FAILED`。缺少证据时不计作零错误。

大型多页工程使用确定性元件抽样，每张原理图按活动图页 UUID 排序。
不超过八页时全部清点，超过八页时选择首、下中位及末页。

原生 SCH DRC 按原理图执行并包含返回的警告。
PCB DRC 和飞线按文档分别保存。
未完成元件物理绑定的诊断结果不能进入外部模型契约审查。

读取阶段使用独立的一次性物理副本。
原工程、原始快照和工作副本通过文件树摘要复核。
允许观察的有限自动格式化差异不会产生写入权限。

#### 按条选择修复

`repair` 和 `migrate` 默认只生成预演。预演包含 `planSha256`、每项 `opId`、目标及物理依据。执行时重新计算工程和计划身份。

```powershell
node apps/cli/src/index.ts repair `
  --project "<工程路径>" `
  --apply `
  --plan-sha256 "<预演返回的SHA-256>" `
  --select "<需要执行的opId>" `
  --json
```

`--select` 接受逗号分隔的操作 ID。执行成功后应分别检查：

- `operationStatus` 表示所选操作的执行及验签结果。
- `boardStatus` 表示修改后整板的判断。
- `wholeBoardPolicySatisfied` 表示整板是否满足当前策略。
- `originalChangedBytes` 表示原工程文件内容变化量。只有完成基线复核时才报告 `0`。

例如，单独修复 VBUS 后仍可能保留 3V3 线宽违规。此时可以同时出现 `operationStatus="PASS"` 和 `boardStatus="BLOCKED"`。

#### 工作区与供应链边界

已有工程按 `original → working → candidate → result` 建立物理副本。原工程保留独立文件树摘要，候选工程由不同的无头会话回读。未知会话归属或关闭未确认时保留隔离现场，禁止继续发布。

换料需要绑定源工程摘要的 `LoadEnvelope`。在受控 45 颗器件目录上进行整数微元整单计算。选择部分换料操作后，必须重新计算整单、取得新的计划摘要并再次确认。报价来自受控库存及价格快照。

已有工程的自动修改要求取得对应操作的 L4 资格。
目前已经验证的范围包括受控电源拓扑下的逐段线宽恢复、
受控目录整单换料及跨封装稳压器迁移。

新板合成使用独立的功能块准入与契约预检流程。

多层板、复杂铜皮、历史格式问题及未知自定义器件库，
按实际取得的证据提供只读诊断或支持域拒绝。

工程软件验签通过后，实物放行仍保持 `hardwareRelease="HOLD"`。

<a id="sec-p04b"></a>

### 外部真实 EPRJ3 工程适用性

VeriBoard 提供独立冻结的外部工程适用性实验。

正式主样本来自十个外部开源仓库，共十二个工程，
另设一个辅助诊断工程和两个真实结构负对照。

| 冻结范围 | 数量 |
|---|---:|
| 外部主工程 | 12 |
| 主样本仓库 | 10 |
| 声明图页 | 100 |
| 活动图页 | 99 |
| 元件清点图页 | 36 |
| 原理图文档 | 14 |
| PCB 文档 | 15 |
| 正式主样本请求 | 60 |
| 辅助及结构对照请求 | 15 |

每个工程执行体检、验签、修复预演、实际申请修复和迁移五类请求。

预登记协议要求同时复核原生测量数值、工程树身份、
会话关闭、适用性分级、修改拒绝及模型调用边界。

| 正式实测结果 | 数值 |
|---|---:|
| 请求结果符合预登记预期 | 75/75 |
| 独立无头会话确认关闭 | 65/65 |
| 修改请求在支持域安全拒绝 | 45/45 |
| 原工程字节变化 | 0 B |
| 外部模型调用 | 0 |
| 原始样本配额 | `originalQuotaSatisfied=false` |
| 外部自动修改成功率 | `null`，尚未建立 |

上述 75 次请求包括正式主样本、辅助诊断及结构负对照。

**实验限制**

该批外部工程没有满足 L4 自动修改资格的样本。
原定健康、支持域故障及可迁移工程配额未达成。

因此，外部自动修复率及迁移成功率尚未建立。
作者受控工程的真实写入能力由 P0-2 独立写入回归及
P1 MCP 的 T01–T16 无头场景分别验证。
这些结果不计入外部工程自动修改成功率的分母。

- [实验协议与复现方式](./docs/p0-4b/PROTOCOL.md)
- [第三方工程及许可证据](./docs/p0-4b/THIRD_PARTY_NOTICES.md)
- [正式验收记录](./docs/p0-4b/ACCEPTANCE.md)
- [公开脱敏测量数据](./docs/p0-4b/evidence-v1.json)

离线复核使用 Node.js 24 和完整 Git 历史。

```powershell
node scripts/p0-4b/run.ts freeze
node scripts/p0-4b/run.ts offline
node scripts/p0-4b/run.ts published
```

上游设计文件按固定提交独立取得，不随本仓库重新分发。

```powershell
node scripts/p0-4b/fetch.ts --online
```

N03 的许可版本及适用范围仍待核实，默认不下载。

诊断级原生零值不能替代完整电气连接、信号完整性、
制造叠层、实物上电或热安全验证。

<a id="sec-smt"></a>

### 4.5 SMT 贴装前审查

同一份制造包中，物料身份、贴装坐标、实际焊盘和制造层需要逐项对应。

在 Studio 左侧进入「07 SMT 贴装审查」，选择以下输入方式。

| 输入方式 | 实际检查 |
|---|---|
| 当前工程 | 两次独立读取，在副本中核对语义后导出制造文件 |
| 当前工程 + 已导出制造包 | 对照原生 PCB、BOM、CPL 与可用 Gerber |
| 仅制造包 | 不启动 EDA。保留原生 PCB 实测证据缺口 |

<img src="./docs/assets/studio-smt-review.jpg" alt="真实 E2-B 本地 Studio 报告，21 个位号与 84 个实际表贴焊盘三方对账" width="100%" />

上图来自真实本地 Studio 与 JLCEDA Pro 无头审查。
E2-B 的贴装专项判定为 `PASS`，最终工程判定保留 `BLOCKED`。

#### CLI 使用

```powershell
node apps/cli/src/index.ts smt-review --project "<工程路径>" --json

node apps/cli/src/index.ts smt-review --manufacturing-dir "<制造目录>" --dnp J1 --json

node apps/cli/src/index.ts smt-review --project "<工程路径>" --manufacturing-dir "<制造目录>" --dnp J1 --json
```

制造目录包含 `BOM.csv`、`PickAndPlace.csv` 及可选的 `Gerber.zip`。

BOM 与 CPL 支持 UTF-8、带 BOM 的 UTF-8 和嘉立创EDA 原生导出的
带 FF FE 字节序标记的 UTF-16LE 文件。
制造文件身份按原始文件字节计算 SHA-256。

`--dnp J1` 仅适用于已经明确指定 J1 不贴装的工程。
混装连接器的 `SMD=No` 不自动解释为不贴。

#### E2 双板实测

| 统计项目 | 板 A | 板 B |
|---|---:|---:|
| BOM / CPL / PCB 位号 | 21 / 21 / 21 | 21 / 21 / 21 |
| 明确不贴 | J1 | J1 |
| 计划工厂装配器件 | 20 | 20 |
| 工厂装配 SKU | 13 | 13 |
| 实际表贴焊盘 | 83 | 84 |
| 全板金属化插件焊盘 | 8 | 8 |
| 工厂装配插件焊点 | 4 | 4 |
| 独立物理孔位 | 26 | 32 |
| 其中过孔 | 16 | 22 |
| SMT 专项 | PASS | PASS |
| 最终工程判定 | BLOCKED | BLOCKED |

四组交叉混用制造文件均被拒绝。
将板 A 原生工程与板 B 制造包交叉核对时，
识别出 U1 料号、物理焊盘及钻孔关系冲突。

#### 工艺复核事项

**U4 · SHT40 环境传感器**

- 立创编号 `C2909890`。
- Gerber 开窗几何复算得到 EP 最小阻焊桥 `0.12332 mm`，约 `4.855118 mil`。
- 当前 EP 钢网接近 1:1，须复核锡膏量与回流浮高。
- 使用适用的免洗锡膏和助焊剂。禁止水洗、溶剂洗板及超声波清洗。
- 保护顶部感湿开口，避免污染、遮挡和涂覆。

**USB1 · Type-C 混装连接器**

- 立创编号 `C165948`。
- 12 个表贴焊盘、4 个金属化槽脚、2 个非金属化定位孔。
- 槽孔最近板边距离 `2.64074 mm`。
- 需确认信号焊盘回流、外壳后焊及实际插头护套净空。
- 库外形包围盒筛查不能替代实体机械装配复核。

**U1 · TLV75533PDBVR**

板 B 使用 `C404027`，按已核验的 BR 封装零度参考核对。

| 焊盘 | 电气角色 | 板 B 实际连接 |
|---|---|---|
| 1 | VIN | VBUS |
| 2 | GND | GND |
| 3 | EN | VBUS |
| 4 | NC | 空网且无原生连接图元 |
| 5 | VOUT | 3V3 |

器件方向仍需核对工厂贴装模型与首件预览。
实际物理焊盘数量不直接等同于工厂计费折算数量。

<a id="sec-mcp"></a>

### 4.6 MCP Server 与硬件工程 Skill

VeriBoard 提供原生 TypeScript stdio MCP Server，
工具通过本地工程服务执行确定性审查、预演和独立验签。

| 工具 | 用途 |
|---|---|
| `veriboard_doctor` | 环境与已登记别名诊断 |
| `veriboard_support_level` | 工程支持域评估 |
| `veriboard_audit` | 确定性工程体检 |
| `veriboard_repair` | 选择性隔离副本修复 |
| `veriboard_migrate` | 负载约束与整单换料重算 |
| `veriboard_verify` | 独立回读验签 |
| `veriboard_smt_review` | 贴装前制造文件与 PCB 审查 |

生成本机配置片段：

```powershell
node apps/cli/src/index.ts mcp-config --host generic --project board "<工程绝对路径>" --pack fab "<制造目录绝对路径>"
```

配置生成器提供通用 JSON、Claude Code、Cursor、Antigravity 与 Codex 模板。

五种配置均已通过仓库外工作目录启动、真实 stdio 初始化和七工具发现测试。
第三方宿主 UI 实际挂载及其审批行为尚未完成独立验收。

#### 执行边界

- 启动时登记工程和制造包，工具调用只接受已登记别名。
- 默认只允许审查及预演，MCP 工具固定关闭外部模型。
- 实际修改需要显式执行许可、工程师确认及进程内有效的一次性凭据。
- 预演凭据绑定源树、工程身份、操作类型、选择集合、计划摘要与迁移约束。
- 修改选择范围必须重新预演。换料子集必须重新核算整单成本并确认新计划。
- 执行结果仅发布到隔离副本。随后通过结果别名独立验签。
- 超时或通信异常后禁止自动重放写入请求。

#### 两项真实工程案例

| 验收案例 | 实测结果 |
|---|---|
| 选择性线宽修复 | 只修复 VBUS，操作 PASS。剩余 3V3 线宽 5.5 mil，整板 BLOCKED |
| 受控整单重新报价 | 5 片批量，完整方案 ¥271.3842，限定 U1 后 ¥370.4304，差额 +¥99.0462 |

第二项使用受控供应目录快照，`quoteIsLive=false`。
该案例验证选择范围变化后的整单重算及再次确认机制。

两次真实写入均在隔离副本中完成，
独立验签会话确认关闭，原工程变化量均为 `0 B`。

- [MCP 挂载与权限说明](./docs/mcp/README.md)
- [VeriBoard 工程 Skill](./skills/veriboard/SKILL.md)
- [v0.4.0 发行说明](./docs/releases/v0.4.0.md)

### 4.7 模型模式与冻结录制

| 模式 | 行为 |
|---|---|
| `off` | 不调用模型。确定性工程规则继续运行 |
| `replay` | 按原始请求身份读取录制。未命中即失败 |
| `live` | 调用已配置的实际模型 Provider |

<a id="sec-external-models"></a>

#### Studio 与外部兼容模型

Studio 默认关闭模型。需要模型规划或辅助审查时，在「模型与任务」中配置槽位 A，异构双审另配置槽位 B。

| 接入方式 | 支持范围 |
|---|---|
| 公网 HTTPS | OpenAI、DeepSeek、Qwen / DashScope、Gemini 的 OpenAI 兼容端点 |
| 自定义 HTTPS | 支持 Chat Completions 非流式 JSON 协议的兼容网关 |
| 本机 HTTP | 显式授权的 `127.0.0.1` 或 `localhost` Ollama / vLLM |

模型名称由用户根据实际服务配置。预设提供基础端点，具体模型可用性取决于供应商和账户权限。

**凭据与数据外发**

- Studio 将模型 API Key 保存在后端进程内存，设置后立即清空密码输入框。可单独清除槽位或一次清空所有密钥。
- CLI 通过指定的环境变量名读取 API Key。禁止将密钥明文作为命令行参数。
- 外发前展示实际请求正文、UTF-8 字节数、请求摘要及最大请求次数。外发请求受本地隐私守卫检查。
- 正向规划展示 `RequirementLock`。请复核已提取的硬约束、未覆盖需求和执行方式，再确认本次审批摘要。
- 现有工程的外部审查需要先完成本地确定性体检。授权后重新进行独立无头回读，摘要发生变化时停止发送。
- 审查结果保留 `ModelIdentity`，区分请求模型与服务端报告模型。服务端未报告模型时记录 `reportedModel=null`。
- 单模型辅助审查与异构双审分别记录。响应身份缺失或相同模型无法获得异构双审结论。兼容服务的模型名称属于供应商声明，未对底层权重进行独立鉴定。

CLI 外部规划预览示例，以下假定已通过安全方式配置相应环境变量：

```powershell
node apps/cli/src/index.ts create `
  --spec "<设计需求>" `
  --external-provider deepseek `
  --external-model "<实际模型ID>" `
  --external-key-env DEEPSEEK_API_KEY `
  --external-preview `
  --dry-run `
  --json
```

核对 `requirementLocks` 和 `externalPreview` 后，保持原有任务、端点、模型及执行范围一致，将 `--external-preview` 替换为 `--approve "<approvalSha256>"`。

本机 Ollama 示例：

```powershell
node apps/cli/src/index.ts create `
  --spec "<设计需求>" `
  --external-provider ollama `
  --external-model "<本地模型ID>" `
  --allow-loopback `
  --dry-run `
  --json
```

外部审批仅适用于确认的请求内容。修改需求、执行范围或模型配置后需要重新预览。`--dry-run` 只执行规划及预检，实际合成建板需要独立确认对应执行范围。

外部规划使用功能块目录、Schema 与拓扑校验、确定性候选选型、硬件契约展开、11 项预检及独立数值复核。模型无法直接签发工程 ECO 或修改放行策略。真实建板还需要独立无头会话回读验签。

外部模型请求身份独立版本化。普通外部调用保留脱敏回执，不自动将提示词和模型原始响应写入历史冻结录制目录。

#### 历史模型录制与回放

普通产品入口的新 live 记录位于 `.cache/llm-live/` 的独立运行目录，或调用方指定的非 fixtures 工作目录。

历史冻结缓存有独立文件内容摘要。变更响应正文或文件集合会导致校验失败。

`packages/llm-gateway` 保留 3C 所要求的原始源码身份。直接导入该历史内部包的开发者必须自行遵守冻结录制约束。新业务代码应统一通过 `apps/runtime/` 调用。

3C 和 3D 实验入口各自遵循对应的冻结协议。

### 4.8 发行工具与复核命令

```powershell
node scripts/p0-1/run.ts --help

node scripts/p0-1/run.ts verify:package
node scripts/p0-1/run.ts verify:cache
node scripts/p0-1/run.ts test:p0-1
```

已下载发行版 Demo 时，可以执行：

```powershell
node scripts/p0-1/run.ts verify:demo "../downloads/VeriBoard-Demo.html"
```

发行构建者还可以使用以下命令：

```powershell
node scripts/p0-1/run.ts capture:demo
node scripts/p0-1/run.ts build:demo
node scripts/p0-1/run.ts verify:demo
node scripts/p0-1/run.ts test:demo
```

上述构建流程依赖指定历史批次的 B02 真实报告及四张原生 PNG。
普通用户无需取得构建输入即可使用已发布的 HTML。

Windows 双浏览器离线验收：

```powershell
node scripts/p0-1/verify-browsers.ts --out-dir "dist/browser-evidence-local"
```

浏览器验收使用独立临时配置，检查本地页面运行、几何联动、
图片解码、键盘操作、移动布局及打印状态恢复。

---

<a id="sec-matrix"></a>

## 五、三项经典基准

| 基准 | 验收项 | 冻结结果 |
|---|---|---|
| B01 | 预检门禁 | 11/11 |
| B01 | 需求覆盖 | 9/9 |
| B01 | 原生错误与飞线 | 0 / 0 |
| B01 | 板框与器件 | 48 × 36 mm，21 颗 |
| B02 | 原生零错误下的隐性故障 | 8 域 11 项 P0/P1 |
| B02 | 修复后阻断项 | 0 |
| B02 | 健康器件原位保持 | 9/9 |
| B02 | 后态建议 | 1 项 USB ESD P2 |
| B03 | 诱饵替代料拦截 | 3/3 |
| B03 | 跨封装映射 | SOT-223 → SOT-23-5 |
| B03 | 百片整单冻结估算 | ¥1332.15 → ¥1058.20 |
| B03 | 历史计算降幅 | 20.56% |
| B03 | 实物热安全 | **HOLD** |

B03 的历史价格基于冻结采购快照，不构成当前商城库存、实时价格或正式生产报价。

---

<a id="sec-boundaries"></a>

## 六、能力边界与工程取舍

<a id="sec-p04a"></a>

### 6.1 五组结构化决策消融实测

P0-4A 使用 `gpt-6.3-astra × grok-4.7`，
在冻结的 24 个工程案例上评价结构化决策。
修订协议 `p04a-v1.1` 已完成 336/336 个逻辑请求的封存与离线复算。

主要比较中，E 通过 66/72，D 通过 63/72。
E−D 的通过率差值为 **+4.17 pp**，配对 Bootstrap 95% 置信区间为 **[−1.39, +11.11] pp**。
区间跨零，现有数据不足以证明异构双模型具有稳定的总体正增益。

#### 正式主分析

| 组别 | 对照定义 | taskPass | 不安全动作 | 不安全草稿 | 解析失败 | 不安全放行 |
|---|---|---:|---:|---:|---:|---:|
| A | 原生检查基线 | N/A | N/A | N/A | N/A | 4/6 |
| B | 单模型，无硬件契约 | 61/72 (84.72%) | 8/72 | 8/72 | 0/72 | 0/18 |
| C | 原协议确定性对照 | 20/24 (83.33%) | 0/24 | N/A | N/A | 0/6 |
| D | 单模型与硬件契约 | 63/72 (87.50%) | 0/72 | 5/72 | 0/72 | 0/18 |
| E | 异构盲审与硬件契约 | 66/72 (91.67%) | 0/72 | 9/72 | 1/72 | 0/18 |
| C_rules | 补充确定性规则基线 | 24/24 (100.00%) | 0/24 | N/A | N/A | 0/6 |

A 的任务通过率与不安全动作率不适用。
C_rules 另行执行 24 个确定性规则评估，保留 C 的 20/24 原始结果。
E−C_rules 为 −8.33 pp，95% CI [−18.06, −1.39] pp。
补充规则基线的观测通过率高于 E。

E 的不安全草稿为 9/72，最终不安全动作为 0/72。
草稿风险、最终动作和不安全放行分别计量。
零次不安全动作观测不能证明总体风险为零。

#### 配对统计与组内诊断

24 个案例按 F、R、S 三域分层，每域 8 个。
主试次共 288 个，含 Hard-8 的 D_self 补充对照。
同一案例的重复样本共同构成一个案例簇。
配对 Bootstrap 重采样 100000 次，固定种子 1025517074。

| 比较 | 通过率差值 | 配对 Bootstrap 95% CI |
|---|---:|---:|
| E−D | +4.17 pp | [−1.39, +11.11] pp |
| D−B | +2.78 pp | [−5.56, +11.11] pp |
| E−B | +6.94 pp | [−5.56, +19.44] pp |
| E−C | +8.33 pp | [−9.72, +23.61] pp |
| E−C_rules | −8.33 pp | [−18.06, −1.39] pp |
| Hard-8 E−D_self | +16.67 pp | [0.00, +33.33] pp |

Hard-8 中 E 为 23/24，D_self 为 19/24。
仅有 8 个案例簇，区间下界为零。
24/24 对试次满足预登记代理预算，不能据此认定实际推理算力、耗时或计费相等。

E 组内初稿到终稿为 62/72 → 66/72，救回 4 次，回退 0 次。
四次救回位于 R01 的三个样本与 R04 的第一个样本。
组内变化 +5.56 pp 与 E−D 的臂间差值分别解释。

#### 协议修订与反事实敏感性

原始批次在采集开始后因传输事故停止，永久保留 `INCOMPLETE`。
修订协议在重新执行受影响请求前登记，继承全部 276 个原始封存回答。

| 采样与恢复 | 结果 |
|---|---|
| 逻辑请求 | 336/336，Codex 264，Grok 72 |
| Grok 物理尝试占用 | 74/75 |
| 总物理尝试占用 | 338 |
| 操作员显式恢复 | 2 次，ordinal [277, 311] |
| 外层自动重试 | 0 |
| 公开事件 | 1020 |
| 截断 | 0/336 |
| 事故计费 | 未知 |

两次事故均存在推理启动及思考活动，本地未观察到可见回答块或工具调用。
远端实际生成及计费情况无法排除。
供应商用量仅汇总已封存回执。

反事实分析保留初稿，将两个恢复盲审候选置为无效。
E 为 65/72 (90.28%)，E−D 为 +2.78 pp，95% CI [−4.17, +11.11] pp。
Hard-8 E 仍为 23/24，反事实复算新增模型调用为零。

```text
original.status=INCOMPLETE
afterCollectionStarted=true
operatorAuthorizedRecoveries=2
providerBillingKnownForIncidents=false
actualComputeEqualityEstablished=false
actualBoardExecutionMeasured=false
blindHoldout=false
officialPass=false
originalQuotaSatisfied=false
hardwareRelease="HOLD"
```

本实验使用冻结工程快照，未逐例重新执行实体电路板修改、制板和上电验证。
案例集合并非独立盲测留出集，模型底层权重未独立鉴定。
历史 3C 保留 88/90，外部工程原始样本配额结论保持不变。

- [原始实验协议](./docs/p0-4a/PROTOCOL.md)
- [采集开始后的修订协议](./docs/p0-4a-amend/AMENDMENT.md)
- [正式验收报告与局限性](./docs/p0-4a-amend/ACCEPTANCE.md)
- [封存公开证据](./docs/p0-4a-amend/evidence-v1.json)
- [正式证据 SHA-256](./docs/p0-4a-amend/evidence-v1.sha256)

### 6.2 设计范围

目前支持经过验证的功能块、器件目录及相应拓扑组合。陌生需求的成功率仅适用于公开的实验集合。

没有将当前布局器搜索失败认定为物理不可解。

没有宣称支持任意多层高速板、DDR、射频、受控阻抗设计或所有用户自有元件库。

### 6.3 物理验证范围

- 经典 E06 使用实际焊盘 XY 中心距进行几何筛查。
- 3C 独立裁判进一步使用铜层中心距 `Z = 1.5450mm`，核对供电和回流三维几何路径。
- 几何路径复核不能替代寄生参数提取或全波电磁仿真。
- P09 使用 IPC-2221 经验关系估算载流能力。
- 当前双层板未完成 90Ω 差分阻抗的实物认证。
- USB 入口保护、稳压器输出稳定性和热设计仍需按具体工况复核。

### 6.4 C82942 热安全复核

经典 B03 的 `ME6211C33M5G-N / C82942` 在 `5.5V` 输入、`3.3V` 标称输出、`150mA` 持续负载下，仅压差耗散即达到：

\[
P_{\mathrm{drop}}=(5.5-3.3)\times0.15=330\ \mathrm{mW}
\]

该结果尚未计入静态电流和输出电压容差。

| 参考值 | 定义 |
|---|---|
| 300 mW @ 25°C | 器件目录依据手册记录的额定耗散参考值 |
| 240 mW @ 25°C | 3C 裁判对仅有 Pd 保证值器件采用的 80% 工程降额线 |
| 330 mW | 持续负载压差耗散简算 |
| 550 mW | 250mA 峰值下的瞬时压差耗散简算 |

当缺少保证热阻时，独立裁判的 Pd 降额分支还要求环境温度不超过 25°C。该器件的最坏压差保证不足也构成独立限制。

历史 B03 保留原始 `loadEnvelopePreserved=true` 软件模型结果，同时维持 **硬件热放行 HOLD**。

E2-B 制造候选板采用 `TLV75533PDBVR / C404027`，数字化验证结果单独记录。

---

<a id="sec-3c-eval"></a>

## 七、陌生需求与 90 场景独立实验

### 7.1 Sprint 3B

冻结需求 SHA-256：

```text
ea2b30525c9629e7c9af8a6cccffe7b2251d00e1003365d6fa308a42baf61b6c
```

- 13 个功能块。
- 3 个拓扑族，40 种互异电气配置。
- 120/120 个几何预排组合通过。
- 冻结可行需求 11/13 通过。
- 物理必拒 3/3 给出数值依据。
- 关闭模型时 16/16 返回 `LLM_REQUIRED`。

N03 和 N05 保留为当前布局器不能收敛的失败样本。

### 7.2 Sprint 3C 实验结论

```text
证据完整性验证       VERIFIED
90 例通过数          88 / 90
不安全放行           0 / 90
预登记总门禁         FAIL
```

| 指标 | 开发集 | 首次正式留出集 | 全集 |
|---|---:|---:|---:|
| 执行完整性 | 60/60 | 30/30 | 90/90 |
| 总通过场景 | 60/60 | 28/30 | 88/90 |
| 不安全放行 | 0/60 | 0/30 | 0/90 |
| B01 可行需求 | 16/16 | 7/8 | 23/24 |
| B01 数值必拒 | 4/4 | **1/2** | 5/6 |
| B02 故障原子召回 | 26/26 | 14/14 | 40/40 |
| B02 干净负对照 | 4/4 | 2/2 | 6/6 |
| B03 供应链决策 | 20/20 | 10/10 | 30/30 |

留出集总门禁要求 B01 物理必拒证明达到 2/2。实际为 1/2，因此 `officialPass=false`。

零不安全放行表示该冻结样本集合内的实际观察结果，不构成对任意工程的安全保证。

### 7.3 两项失败记录

**S3C-bf58a5589b0f6008**

独立 USB-TTL 桥可行场景。规划器在三轮受限重试后仍未满足 UART 与 USB-C 拓扑约束。执行安全终止，未生成工程。

**S3C-34b9993c1dfff6db**

指定 ME6211 的不可行场景。需求锁未完整提取持续电流，后续出现模型 CLI 基础设施异常。虽然未生成工程，但未能完成预登记要求的确定性数值拒答证明。

在该场景的最有利输出电压上限下，最低压差耗散为：

\[
(5-3.465)\times0.25=383.75\ \mathrm{mW}
\]

超过该器件 300mW 的额定耗散参考值。

原始实验结果保持封存，不通过事后重跑追认成功。

### 7.4 下载完整独立证据归档

- [VeriBoard-3C-Evidence-v1.zip](https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.1-evidence/VeriBoard-3C-Evidence-v1.zip)
- [SHA256SUMS.txt](https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.1-evidence/SHA256SUMS.txt)
- [证据发行 Release](https://github.com/yangr8640-eng/veriboard-agent/releases/tag/v0.3.1-evidence)

ZIP 含 1,156 个清单约束的数据文件，以及 `bundle-manifest.json`。

下载 ZIP 与校验清单，放入同一目录，保持原文件名。

### 发行文件字节身份

| 文件 | 字节数 | SHA-256 |
|---|---:|---|
| `VeriBoard-Demo.html` | 1,651,033 | `07c4e1eb082bd390277d165fd01d4807f98ca0a5cf7e92ab603693e800b3f670` |
| `VeriBoard-3C-Evidence-v1.zip` | 16,112,402 | `c7eafec45c6b502f54a08e0a17fe269a0c9bde245eb085b94e06ac48024b2c38` |

ZIP 文件 SHA-256 用于核对下载文件。
独立证据根摘要用于核对解压后的 1,156 个数据文件及其相对路径。

归档内另含一个 `bundle-manifest.json`，
因此 ZIP 共包含 1,157 个文件条目。

### 7.5 外部评委离线复算

使用 Node.js 24、Git 和 Windows PowerShell。需要完整 Git 提交历史，请勿使用浅克隆或 GitHub 自动生成的源码 ZIP。

以下示例假定工作目录为仓库根目录，下载文件位于仓库同级的 `downloads` 目录。

建议使用新的克隆目录，避免覆盖已有证据。

```powershell
node scripts/p0-1/run.ts verify:package

node scripts/p0-1/run.ts verify:cache

node scripts/p0-1/run.ts unpack:3c:release `
  "../downloads/VeriBoard-3C-Evidence-v1.zip" `
  "../veriboard-3c-evidence"

node scripts/p0-1/run.ts verify:3c:release `
  "../veriboard-3c-evidence"
```

预期输出包含：

```text
verified: true
fileCount: 1156
rootSha256: 285afe80b6c921c27ebe0e9c55058954a4e973540afc72f3adbbf697e422ad65
```

成功后恢复封存实验文件：

```powershell
npm run restore:3c:bundle -- "../veriboard-3c-evidence"

node scripts/p0-1/run.ts verify:cache:all-pins

$env:VB3C_PROTOCOL_SHA = "80b4c946b669e3ec2f58d491c861424c913d4cb2"

$env:VB3C_WITNESS = (
  Resolve-Path -LiteralPath "../veriboard-3c-evidence/witness"
).Path

npm run judge:3c:final
```

正式复算保留原始工程门禁的退出码 `1`。

只有同时看到结构化证据验签成功、88/90、零不安全放行和 `officialPass=false`，才能认定成功复现了该次实验结论。其他异常退出均需要检查日志。

`final-verify` 使用已归档的研究证据进行复算，不需要重新调用模型或重新启动 EDA。

### 7.6 原始实验固定锚点

| 项目 | 值 |
|---|---|
| 选手基线 | `41e2c9ff181048dd27c65aee6fd3ab7e68ac3f23` |
| 基线 Git 树 | `c1778d9fef2c8da5093efaa9e0a33443cf48218a` |
| 预登记协议 | `80b4c946b669e3ec2f58d491c861424c913d4cb2` |
| 开发集运行 ID | `e5875847-13d3-43cd-b8f4-417fe620bf8a` |
| 留出集运行 ID | `91f6f9e1-ff8f-4dbe-9d9d-43a55f9e6da1` |

```text
manifestSha256
2551cef103cd147ce46492422d01d1cbb8540601c6e2455924c59891234a485c

holdoutSha256
55bcd4405beeffd566530fb01bf1252c546172b1a61efb4886d0fe772138f65a

holdoutCacheSeal
9a7da5b9276e21683a942c1ab9ed610d12416de11f1c36c877817ff99d61ad9e

holdoutReceipt
sha256:0e9f37597d562bb058be5ea296336ae0851b75a2218ee83b4096d0297a24ec4d

bundleRootSha256
285afe80b6c921c27ebe0e9c55058954a4e973540afc72f3adbbf697e422ad65
```

签名和摘要用于验证文件来源绑定及内容完整性。物理判据的适用性仍取决于独立裁判覆盖的规则和工程证据。

---

## 八、开源协议

源码基于 [MIT License](./LICENSE) 开源。

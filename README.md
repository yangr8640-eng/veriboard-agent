<div align="center">

<img src="./docs/assets/hero-banner.jpg" alt="VeriBoard 真源造板" width="100%" />

# VeriBoard · 真源造板

**嘉立创EDA专业版的 AI 硬件设计与工程审查助手**

从自然语言需求到真实 PCB，从原生 DRC 未发现的电气问题到可复核的修复方案。

<p>
  <img src="./docs/assets/badges/eda-engine.svg" alt="JLCEDA Pro v4.1.128 无头验证" height="22" />
  <img src="./docs/assets/badges/zero-deps.svg" alt="零第三方 npm 运行时依赖" height="22" />
  <img src="./docs/assets/badges/unit-tests.svg" alt="历史核心测试 171 项及 3C 26 项" height="22" />
  <img src="./docs/assets/badges/unseen-3b.svg" alt="陌生需求可行集 11/13" height="22" />
  <img src="./docs/assets/badges/oracle-3c.svg" alt="90 场景通过 88 项，不安全放行 0 项" height="22" />
  <img src="./docs/assets/badges/license.svg" alt="MIT" height="22" />
</p>

### 第一次来到这里？先用 30 秒体验一次真实修复。

**[▶ 在线交互体验](https://yangr8640-eng.github.io/veriboard-agent/)　｜　[下载单文件离线 Demo](https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.1-evidence/VeriBoard-Demo.html)　｜　[评委一键复现](#sec-quickstart)**

无需安装 EDA、Node.js 或配置 API Key，即可查看已录制的真实工程证据。

[宣传片](#sec-video) · [实测成绩](#sec-scorecard) · [工程画廊](#sec-gallery) · [系统架构](#sec-arch) · [能力边界](#sec-boundaries) · [独立证据复算](#sec-3c-eval)

</div>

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
> 本地工程图形工作台 **VeriBoard Studio** 已列入 P0-3 开发路线，当前证据发行版尚未提供 Studio 安装包。

### 三种使用方式

| 你的目标 | 推荐入口 | 环境要求 |
|---|---|---|
| 快速了解它能解决什么问题 | [30 秒交互 Demo](https://yangr8640-eng.github.io/veriboard-agent/) | 现代浏览器 |
| 离线查看全部示例交互 | [下载 VeriBoard-Demo.html](https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.1-evidence/VeriBoard-Demo.html) | 下载后双击打开 |
| 在自己的电脑上重新执行真实 EDA 基准 | [无头真机复现指南](#sec-quickstart) | Node.js、JLCEDA Pro |
| 独立检查 90 场景封存证据 | [3C 归档与复算](#sec-3c-eval) | Node.js 24、Git、Windows PowerShell |

---

<a id="sec-video"></a>

## 宣传演示片《零错误之后》

> “原生设计规则检查，零错误。这样的板，你会直接打样吗？”

174 秒，1080p，普通话旁白。涵盖隐性故障、契约规划、跨封装换料、物理证据复核、失败回滚及制造边界。

<div align="center">
  <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/tag/v0.3.0-preview">
    <img src="./docs/assets/promo-video-card.jpg" alt="观看 VeriBoard 宣传片" width="100%" />
  </a>
  <p>
    <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.0-preview/VeriBoard-Promo-1080p-Lite.mp4"><b>轻量版 MP4</b></a> ·
    <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.0-preview/VeriBoard-Promo-1080p.mp4"><b>1080p 原画母带</b></a> ·
    <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.0-preview/VeriBoard-Promo.zh-CN.srt"><b>中文字幕</b></a>
  </p>
</div>

**版本说明**：`v0.3.0-preview` 录制于取消实物打样决策之前。片中有关后续下单与回板的内容代表当时计划。本次软件工具赛道提交未实施实物打样、SMT 装配、上电及纹波测试。

<details>
<summary>展开查看完整分镜预览</summary>

<img src="./docs/assets/promo-contact-sheet.jpg" alt="宣传片 20 幕工程证据分镜" width="100%" />

</details>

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

| 层级 | 检查内容 | 状态 |
|---|---|---|
| M1 | 原生 SCH/PCB DRC、工程格式与飞线 | 已完成 |
| M2 | 项目定义的电气、网络及功耗筛查 | 已完成，保留适用性限制 |
| M3 | Gerber 铜层、异网间距、板边及过孔的 CAM 复核 | 已完成 |
| M4 | 官方在线 DFM 与 SMT 贴装匹配预览 | 尚未取得正式验证记录 |
| M5 | 实物加工、装配、上电、纹波、温升和通信测试 | 本次未实施 |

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

### P0-1 发行工具

| 目录 | 职责 |
|---|---|
| `apps/runtime/` | 普通业务入口的 live 录制隔离 |
| `scripts/p0-1/` | 固定摘要、Demo 构建、ZIP 发行和验收 |
| `dist/release/` | 本地生成的发行文件，不进入主分支 |
| `dist/pages/` | 静态体验页面 |
| `.cache/` | 本地录制和构建输入，不进入 Git |

项目采用原生 TypeScript 执行。当前核心运行时不依赖第三方 npm 包。

---

<a id="sec-quickstart"></a>

## 四、快速开始与评委复现

### 4.1 只想体验

打开 [在线 Demo](https://yangr8640-eng.github.io/veriboard-agent/)。

也可以下载 [单文件 HTML](https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.1-evidence/VeriBoard-Demo.html)，使用 Chrome 或 Edge 双击打开。单文件版本无需本地 HTTP 服务。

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

npm run verify:3c:public

npm run bench:all:replay
npm run judge:3b
```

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

协议测试通过表示测试框架通过回归。
实际五组模型对照实验仍需完成正式采样与封存。

### 4.4 当前 CLI 能力边界

当前发行版的主要可复现入口为 `bench` 和阶段性评测脚本。

顶层 `create`、`migrate` 仍沿用经典 B01、B03 的执行路径。通用产品级工程服务、用户工作区隔离和完整修复入口属于后续 P0-2 工作。

使用现有 `audit --project` 时，请只传入已经保存并独立复制的工程副本。当前版本尚未完成对任意用户工程的全流程文件隔离验收。

### 4.5 模型模式与冻结录制

| 模式 | 行为 |
|---|---|
| `off` | 不调用模型。确定性工程规则继续运行 |
| `replay` | 按原始请求身份读取录制。未命中即失败 |
| `live` | 调用已配置的实际模型 Provider |

普通产品入口的新 live 记录位于 `.cache/llm-live/` 的独立运行目录，或调用方指定的非 fixtures 工作目录。

历史冻结缓存有独立文件内容摘要。变更响应正文或文件集合会导致校验失败。

`packages/llm-gateway` 保留 3C 所要求的原始源码身份。直接导入该历史内部包的开发者必须自行遵守冻结录制约束。新业务代码应统一通过 `apps/runtime/` 调用。

3C 和 3D 实验入口各自遵循对应的冻结协议。

### 4.6 发行工具与复核命令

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

### 6.1 模型增益的实验状态

| 实验组 | 定义 | 当前证据 |
|---|---|---|
| A | 嘉立创原生 ERC/DRC | 已有经典工程实测 |
| B | 单模型、无硬件契约 | 尚未完成正式成对采样 |
| C | 纯确定性规则 | 已有协议及确定性对照 |
| D | 单模型与硬件契约 | 待完成统一消融实验 |
| E | 双模型与硬件契约 | 已有经典基准记录，待统一消融实验 |

Sprint 3D 已建立 24 案例、5 组对照的实验框架。

在完整采样、配对统计与结果封存完成前，不宣称双模型相对单模型具有已经量化的性能增益。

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

<div align="center">

<img src="./docs/assets/hero-banner.jpg" alt="VeriBoard — Design · Verify · Repair · Migrate" width="100%" />

# VeriBoard（真源造板）

**Design · Verify · Repair · Migrate — 让每一块电路板，都有据可验。**

面向嘉立创EDA专业版（`lceda-pro` CLI `v4.1.70+`）的 **三态硬件契约驱动 × 双模型交叉盲审 × 独立密码学物理裁判** 自主硬件工程 AI Agent

<p>
  <img src="./docs/assets/badges/eda-engine.svg" alt="JLCEDA Pro v4.1.128 真机无头闭环" height="22" />
  <img src="./docs/assets/badges/zero-deps.svg" alt="Runtime Deps 0 NPM" height="22" />
  <img src="./docs/assets/badges/unit-tests.svg" alt="Unit Tests 171 Core + 26 3C PASS" height="22" />
  <img src="./docs/assets/badges/unseen-3b.svg" alt="3B 陌生需求合成 11/13 (84.62%)" height="22" />
  <img src="./docs/assets/badges/oracle-3c.svg" alt="3C 独立物理裁判 88/90 (97.78%) Unsafe 0/90" height="22" />
  <img src="./docs/assets/badges/license.svg" alt="MIT License" height="22" />
</p>

<p>
  <a href="#sec-video"><b>🎬 宣传演示视频 (02:54)</b></a> ·
  <a href="#sec-scorecard"><b>实测总成绩单</b></a> ·
  <a href="#sec-gallery"><b>真机视觉画廊</b></a> ·
  <a href="#sec-arch"><b>系统架构与 16 核心包</b></a> ·
  <a href="#sec-quickstart"><b>评委一键复现</b></a> ·
  <a href="#sec-matrix"><b>目标验收矩阵</b></a> ·
  <a href="#sec-boundaries"><b>能力边界与工程取舍</b></a> ·
  <a href="#sec-3c-eval"><b>90 场景评测与密码学复算</b></a>
</p>

</div>

---

<a id="sec-video"></a>

## 旗舰宣传与技术演示片：《零错误之后》（`02:54` · `1080p` 普通话有声）

> **“原生设计规则检查，零错误。这样的板，你会直接打样吗？”**  
> 全片 174 秒、20 幕实证分镜，完整呈现 VeriBoard 从发现 `DRC = 0` 隐性硬伤、去模板化三族电路合成、双模型盲审与原位手术回滚、跨封装语义换料与实物热筛查 `HOLD`，到 90 场景独立密码学裁判与双打样制造包 CAM 复核的全链路工程证据。（视频托管于本仓库 **GitHub Releases**，保持源码树零大体积二进制膨胀与秒级 `git clone`。）

<div align="center">
  <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/tag/v0.3.0-preview">
    <img src="./docs/assets/promo-video-card.jpg" alt="点击观看 VeriBoard 1080p 有声宣传演示片《零错误之后》" width="100%" />
  </a>
  <p>
    <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/tag/v0.3.0-preview"><b>🎬 打开 GitHub Release 视频专页</b></a> ·
    <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.0-preview/VeriBoard-Promo-1080p-Lite.mp4"><b>⚡ 直链下载 1080p 轻量速览版 (MP4 · 15.7 MB)</b></a> ·
    <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.0-preview/VeriBoard-Promo-1080p.mp4"><b>⬇️ 直链下载 1080p 原画母带版 (MP4 · 60.6 MB · -16 LUFS)</b></a> ·
    <a href="https://github.com/yangr8640-eng/veriboard-agent/releases/download/v0.3.0-preview/VeriBoard-Promo.zh-CN.srt"><b>📝 独立中文字幕 (.srt)</b></a>
  </p>
</div>

<details>
<summary><b>点击展开预览：全片 20 幕核心实证分镜九宫格总览</b></summary>
<br/>
<div align="center">
  <img src="./docs/assets/promo-contact-sheet.jpg" alt="《零错误之后》全片核心分镜九宫格总览" width="100%" />
  <sub><i>涵盖：01 原生 DRC=0 vs 11 项高优违规 · 04 三大异构拓扑族真机 PCB · 06 冻结陌生需求 11/13 成板 · 09 去耦焊盘 2.034mm 比例尺 · 12 SOT-223→SOT-23-5 角色映射 · 14 C82942 实物热放行 HOLD · 16 90 场景 88/90 与 0 不安全放行 · 17 两例留出失败坦诚披露 · 18 E2 单变量双打样板 20/20 零移动对照。</i></sub>
</div>
</details>

---

## 为什么需要 VeriBoard？

传统“AI 自动画板”在真实工程落地中面临三重致命断层：
1. **模板伪装与盲画失控**：靠固定位号槽位拼凑单一 Demo 板，一旦遇到跨拓扑陌生需求或物理不可解约束（热耗超限、引脚过压、板框放不下），要么静默崩溃，要么偷偷退回默认模板；
2. **原生 `DRC = 0` 的隐性硬件杀手**：原生几何 DRC 不能覆盖本项目核验的全部电气语义——即使原生 ERC/DRC 报告 **`0` 错误**，板子仍可能存在 USB-C 漏单侧 `5.1kΩ` CC 下拉、UART `5V → 3.3V` 跨压直连反灌、I²C 上升时间超标、去耦电容远在 `8.9 mm` 外、底部散热焊盘（`EPAD`）误接电源轨、`5.5 mil` 电源颈缩过流等致命电气语义隐患；
3. **换料错接与“既当选手又当裁判”**：芯片断货跨封装替换若按引脚序号 `1 → 1` 机械映射可能造成错接、过压或器件损坏；生成器若仅用自身内置规则验收，则无法排除自证循环与过拟合嫌疑。

**VeriBoard（真源造板）** 以强类型 **Hardware Contract IR（`Required · Observed · Proposed` 三态硬件契约）** 为唯一工程事实源，深度驱动本地无头 **嘉立创EDA专业版（`lceda-pro --headless`）**，打通从自然语言去模板化正向造板、原生 `DRC = 0` 隐性坏板原位手术自愈、断货跨封装语义迁移与微元级整单降本，到零耦合独立密码学物理裁判与字节级事务回滚的完整工程闭环。

<div align="center">
  <img src="./docs/assets/four-loops-banner.jpg" alt="VeriBoard 四大自主硬件工程闭环概念总览" width="100%" />
  <sub><i>图 1：VeriBoard 四大核心工程闭环概念示意图（01 去模板化契约合成 · 02 原位手术级自愈 ECO · 03 跨封装语义换料降本 · 04 独立三维叠层与密码学物理裁判）</i></sub>
</div>

<br/>

| 01 · 去模板化正向契约造板 (`create` / `3B`) | 02 · `DRC=0` 隐性坏板手术自愈 (`audit` / `B02`) | 03 · 跨封装语义换料与微元降本 (`migrate` / `B03`) | 04 · 独立物理裁判与离线证据工作台 (`3C` / `3E`) |
| :--- | :--- | :--- | :--- |
| **13** 个无位号功能块、**3** 大异构拓扑族、**40/40** 规范配置与通用 Beam-Search 布局；冻结 16 项陌生需求端到端成板 **`11/13 (84.62%)`**，物理不可解 **`3/3 (100%)`** 数值拒答。 | 在原生 `DRC = 0` 的故障板上精准检出 **8 域 11 项** P0/P1 硬伤；执行原位事务 ECO 清零阻断项，**`9/9` 健康器件 `0.000 mil` 严格零移动**。 | `100%` 拦截超压/过载/结温超标诱饵料号；按引脚电气角色完成 `SOT-223 → SOT-23-5` (`4 → 5` 脚) 迁移，45 器件 `1 microCNY` 整单寻优 **30/30** 全中。 | 零选手依赖独立裁判（四方网表 + `Z=1.5450mm` 三维 `XYZ` 去耦 + Ed25519 签名）90 场景 **`88/90 (97.78%)`**、**不安全放行 `0/90`**；产出零外网交互式几何 Diff 报告。 |

---

<a id="sec-scorecard"></a>

## 一、 实测核心成绩单

> 以下全部指标均基于本地 **嘉立创EDA专业版 `JLCEDA Pro v4.1.128`** 无头真机执行与零外部运行时依赖测试套件实测得出。

| 核心验收维度 | 真机 / 自动化实测结果 | 核验入口与状态 |
| :--- | :---: | :---: |
| **三大竞赛端到端可复现基准 (`B01` · `B02` · `B03`)** | **`3 / 3` 全绿闭环**（`format validate = PASS` · `SCH/PCB DRC = 0` · `飞线 = 0` · `VEMRE P0/P1 = 0`） | `.\judge.ps1` / `bash ./judge.sh` (**PASS**) |
| **零外部依赖自动化单元测试矩阵** | 核心 16 包 **`171 / 171`** · 3B 专项 **`8 / 8`** · 3C 压力套件 **`26 / 26`** · 3D 协议套件 **`131 / 131`** | `npm test` · `test:3b` · `test:3c` · `test:3d` (**PASS**) |
| **录制缓存完整性与本机隐私零泄漏守卫** | **`42 / 42` SHA-256 严格封存命中**（`26` 经典基线 + `16` 3C `ultra` 规划）· 隐私命中 **`0`** | `npm run verify:cache` (**PASS**) |
| **Sprint 3B 去模板化通用合成与陌生需求盲测** | **`13` 功能块 · `3` 拓扑族 `40/40` (`120/120` 变体) · 可行集 `11/13 (84.62%)` · 必拒 `3/3 (100%)`** | `npm run judge:3b` (**PASS**) |
| **Sprint 3C 90 场景独立硬件裁判压力评测** | **开发集 `60/60 (100%)` · 单次解封留出集 `28/30 (93.33%)` · 全集 `88/90 (97.78%)` · 不安全放行 `0/90`** | 已密码学封存披露（留出总门禁 `officialPass=false`，详阅第七节） |
| **`B01` 正向契约造板（11 门预检 / 需求覆盖率）** | **`11/11` 预检通过 · `21` 颗真料号（含近端 USB ESD `U5`）· `48×36mm` 双层板 · `9/9 (100%)` 覆盖** | `npm run bench:b01` (**PASS**) |
| **`B02` 原生 `DRC=0` 隐性坏板自愈与局部性保护** | **检出 `8` 域 `11` 项 P0/P1 → 原位手术修复清零 · `9/9` 健康器件 `0 mil` 零移动 · 字节级回滚验证** | `npm run bench:b02` (**PASS**) |
| **`B03` 诱饵拦截、跨封装迁移与百片整单降本** | **`3/3 (100%)` 拒止物理诱饵 · `SOT-223 → SOT-23-5` 迁移 · 冻结百片快照降本 `20.56%` (`8/8` 零移动)** | `npm run bench:b03` (**历史冻结软件基准 PASS；实物热放行 HOLD**，见 2.2 节) |
| **Sprint 3E-E1 离线自包含交互式硬件证据工作台** | **PCB 矢量几何 Diff 叠图 · 四级联动证据链 · 双模型仲裁矩阵 · `.eprj3` 6 文件字节级回滚实录** | 断网 Chrome + Edge 双浏览器 `0` 异常 (**PASS**) |
| **Sprint 3E-E2 嘉立创实物打样双板制造包与 CAM 复核** | **板 A (`AMS1117-3.3`) × 板 B (`TLV75533PDBVR`，`20/20` 器件 `0 mil` 锁定) · CAM 顶层最小异网铜距 `5.6279 mil`（约 `5.63 mil`）** | 制造包已生成并完成 CAM 复核，待用户确认下单；尚未完成回板、上电及纹波测试 |

---

<a id="sec-gallery"></a>

## 二、 真机视觉画廊与交互式离线证据工作台

> **图像真实性声明**：除图 1 与页首主视觉横幅为概念设计图外，**本节以下全部截图均 100% 取自本地嘉立创EDA专业版 `v4.1.128` 无头真机原生导出图与 `packages/eco-engine` 产出的真实离线 `verification-report.html` 工作台界面**，零人工修图改线。

### 2.1 去模板化通用电路合成：三大异构电路拓扑族真机画廊（Sprint 3B）

VeriBoard 彻底移除了全部硬编码位号与固定坐标槽位。针对截然不同的自然语言硬件规格，规划器（`@veriboard/planner`）从立创系统库实时解析真实封装与符号几何（`@veriboard/device-resolver`），通过拓扑分层原理图排布与 Beam-Search PCB 防碰撞布局 + 逃逸走廊感知去耦吸附（`@veriboard/placement`），自动生成结构迥异的真实双层 PCB：

<div align="center">
  <img src="./docs/assets/topology-gallery-3b.png" alt="Sprint 3B 三大异构拓扑族真机无头合成 PCB 画廊" width="100%" />
  <sub><i>图 2：嘉立创EDA `v4.1.128` 无头真机一次成板的三大异构拓扑族代表工程——左：A 族 USB-C 传感遥测节点（25 器件）；中：B 族 12V 工业 TPS54302 Buck 同步降压采集节点（含 SWPA 功率电感 L1，23 器件）；右：C 族无 MCU 独立 SOP-16 CH340C USB-TTL 调试桥（16 器件）。</i></sub>
</div>

<details>
<summary><b>点击展开查看：无头自动分区绘制的模块化原理图（JLCEDA Pro 原生导出）</b></summary>
<br/>
<div align="center">
  <img src="./docs/assets/b01-schematic-overview.png" alt="B01 / E2-A-B01 JLCEDA Pro 原生模块化原理图导出" width="100%" />
  <sub><i>图 3：最长路径拓扑分层与正交 `NetPort` 锚点校准自动生成的原理图（未使用悬空引脚自动施加原生 `NoConnected` 免连标记，`includeSchWarnings: true` 下严格 `SCH DRC = 0` 零错误零警告）。</i></sub>
</div>
</details>

---

### 2.2 单变量跨封装手术级 ECO：嘉立创实物打样对照双板（Sprint 3E-E2）

在 `E1/E2` 实物化审查中，独立功率复核（`ldo-power-review.json`）识别出经典软件基准 `B03` 所选扩展库 `ME6211C33M5G-N (C82942)` 在 `5.5V / 150mA` 最坏持续压差耗散达 `330 mW`（超出 `300 mW@25°C` 参考限值且最坏压差缺原厂保证，且与 TI `-BR` 封装存在 `90°` 零度参考系及 `0.2929 mm` 排距差异）。我们在 **100% 保留 `B03` 冻结软件基准复现性**的同时，将其标记为 `实物热放行 HOLD`，并为嘉立创实物打样全新无头合成了采用原生 `-BR` 封装 **`TI TLV75533PDBVR (C404027, SOT-23-5)`** 的跨封装迁移板 **`E2-B-TLV755`**：

<div align="center">
  <img src="./docs/assets/e2-twin-pcb-comparison.png" alt="Sprint 3E-E2 单变量跨封装迁移双打样板真机 PCB 对照" width="100%" />
  <sub><i>图 4：嘉立创实物打样双板真机导出对照——左为正向造板基线 `E2-A-B01`（`U1 = AMS1117-3.3`, `SOT-223` 4 焊盘）；右为跨封装迁移板 `E2-B-TLV755`（`U1 = TLV75533PDBVR`, `SOT-23-5` 5 焊盘，Pin 4 显式 `NC` 零铜接触）。除 `U1` 外其余 `20/20` 颗器件中心坐标与角度严格保持 `0.000 mil / 0°`，两板独立 Gerber CAM 跨层过孔并查集实测顶层最小异网铜距分别为 `5.6279 mil`（约 `5.63 mil`）与 `5.9330 mil`（约 `5.93 mil`），全项满足嘉立创双面板 `≥5/5 mil` 标准工艺。（当前状态：制造包已生成并完成 CAM 复核，待用户确认下单；尚未完成回板、上电及纹波测试。）</i></sub>
</div>

---

### 2.3 零外网自包含交互式硬件证据工作台（Sprint 3E-E1）

每次运行基准或工程审计，`@veriboard/eco-engine` 均自动生成严格离线自包含（`CSP: default-src 'none'; connect-src 'none'` + 动态脚本 `nonce`，零 CDN/外网请求）的单文件交互式工作台 `verification-report.html`：

| 交互式 PCB 矢量几何 Diff 叠图（`B02` 去耦吸附与电源加宽） | 跨封装 `4 → 5` 焊盘拓扑重映射与 `Δ0` 锁审计（`B03`） |
| :---: | :---: |
| <img src="./docs/assets/workbench-b02-c2-diff.png" alt="B02 PCB 几何 Diff 叠图：C2 位移矢量与同网焊盘距离" width="100%" /> | <img src="./docs/assets/workbench-b03-u1-cross-package.png" alt="B03 跨封装 U1 SOT-223 至 SOT-23-5 焊盘重映射叠图" width="100%" /> |
| <sub><i>图 5：紫色虚线为修复前铜线与旧位，高亮铜色为修复后实测几何；清晰呈现 `C2` **器件中心位移** `27.617 mm` 贴近 `U2.4` 供电脚，修复后 `C2.1 ↔ U2.4` **焊盘 XY 中心距**为 **`2.034056 mm`**（修复前焊盘 XY 中心距为 `26.125103 mm`，注：二者分属器件位移与焊盘间距两项指标）及 `VBUS` 瓶颈 `5.5 → 20.0 mil` 加宽。</i></sub> | <sub><i>图 6：`U1` 原位从 `SOT-223` 迁移至 `SOT-23-5`，右侧抽屉逐焊盘对账 `1:VBUS, 2:GND, 3:VBUS, 4:NC 契约/空网, 5:3V3` 及封装证据来源，邻近 `C1 Δ0 / C3 Δ0` 严格零漂移。</i></sub> |

| 真实双模型盲审与 VEMRE 三方物理仲裁矩阵 | 隔离 `.eprj3` 故障注入与字节级 SHA-256 自动回滚实录 |
| :---: | :---: |
| <img src="./docs/assets/workbench-b02-arbitration.png" alt="真实双模型盲审与 VEMRE 三方物理仲裁矩阵" width="100%" /> | <img src="./docs/assets/workbench-b02-rollback.png" alt="隔离 .eprj3 事务故障注入与字节级 SHA-256 自动回滚对账" width="100%" /> |
| <sub><i>图 7：并列展示 `gpt-6.3-astra` 与 `claude-opus-5-5` 独立请求指纹与审查推理；当单模型在 `E04_POWER_TREE` 产生无物理依据报警时，由确定性 VEMRE 校验自动过滤（`rejected_unsafe_or_ungrounded`）。</i></sub> | <sub><i>图 8：在隔离工程副本上真实注入安全违规（尝试删核心 MCU `U2`）与 `pcb/PCB1.epcb2` `+39 bytes` 流头损坏后触发自动回滚，耗时 `156.627 ms` 恢复全部 6 个工程文件，逐文件 SHA-256 `MATCH`。</i></sub> |

---

<a id="sec-arch"></a>

## 三、 系统闭环架构与 16 大零依赖核心包

VeriBoard 采用 **Node.js `v22.6+ / v24` 原生 TypeScript 直跑架构（全仓 `0` 第三方运行时 npm 依赖）**，以三态 `Hardware Contract IR` 串联前端规划合成、中端双模型盲审仲裁与后端无头嘉立创EDA执行及独立物理裁判：

```mermaid
flowchart TD
    NL["自然语言需求 / 存量 .eprj3 / 断货 BOM"] --> LOCK["RequirementLock 硬约束锁 & 证据规划器<br/>(@veriboard/planner · @veriboard/intent-compiler)"]
    BLK["13 功能块库 & 立创实时几何解码器<br/>(@veriboard/block-library · @veriboard/device-resolver)"] --> LOCK
    LOCK --> IR["Hardware Contract IR<br/>Required · Observed · Proposed 三态契约<br/>(@veriboard/contract-ir)"]
    IR --> GATE["G01–G11 契约级电气/热/包络预检门禁"]
    GATE --> PLACE["拓扑分层原理图 + Beam-Search 布局 + 逃逸去耦<br/>(@veriboard/placement · @veriboard/circuit-synthesis)"]
    PLACE --> EDA["嘉立创EDA专业版无头真机引擎<br/>(lceda-pro --headless · @veriboard/jlc-adapter)"]
    EDA --> READ["双次稳定回读 + EPRJ3 V3 无损流编解码<br/>(@veriboard/project-reader · @veriboard/eprj3-codec)"]
    READ --> VEMRE["VEMRE 13 大确定性电气/物理/DFM/供应链引擎<br/>(@veriboard/vemre)"]
    SC["45 器件 1-microCNY 整单寻优 & 语义引脚迁移<br/>(@veriboard/supply-chain)"] --> ARB
    VEMRE --> ARB["真实双模型零锚定盲审 & 确定性物理安全仲裁<br/>(@veriboard/llm-gateway · @veriboard/cross-verifier)"]
    ARB --> ECO["目录级原子快照 / 原位手术 ECO / 异常字节级回滚<br/>(@veriboard/eco-engine)"]
    ECO --> EDA
    READ --> ORACLE["零选手耦合独立硬件裁判 & Ed25519 内容寻址验签<br/>(@veriboard/independent-oracle)"]
    ORACLE --> PACK["交付产物导出<br/>Gerber.zip · BOM.csv · PickAndPlace.csv · 离线交互式 HTML 工作台"]
```

### 仓库 16 大核心工作区包与评测套件一览

```text
veriboard-agent/
├── apps/cli/                      # 统一命令行入口 (doctor / create / audit / migrate / bench)
├── packages/                      # 16 个零外部依赖 TypeScript 核心包
│   ├── contract-ir/               # Required / Observed / Proposed 三态硬件契约 IR 与手册证据引用模型
│   ├── block-library/             # 13 个零位号/零写死 UUID 可组合硬件功能块与附属无源电路规则
│   ├── device-resolver/           # 立创系统库 getByLcscIds / 符号与封装几何实时解码、四向校准与快照准入门控
│   ├── planner/                   # RequirementLock 约束提取、Astra Draft 2020-12 规划器、3 轮受限修复与物理拒答复核
│   ├── placement/                 # 位号置换不变原理图分层走廊布局、PCB Beam-Search 排布与逃逸方向感知去耦吸附
│   ├── intent-compiler/           # 经典规格解析、手册契约编译、G01–G11 预检门禁与逐脚需求覆盖率核验
│   ├── circuit-synthesis/         # 无头原理图绘制、拓扑感知双引擎自动布线 (ULTRA_FAST / COMPLETION) 与事务级加宽
│   ├── jlc-adapter/               # lceda-pro 跨平台安全进程管道、冷启动重试、会话关闭确认与用户桌面 GUI 防误关锁
│   ├── eprj3-codec/               # .eprj3 (.esch2 / .epcb2) V3 明文流解析、ticket 最终一致性合并与严格流头校验
│   ├── project-reader/            # 独立无头会话提取器 (Protel2 网表 / 原生 NC 状态 / 板框 / 焊盘与走线 / 原生 DRC)
│   ├── vemre/                     # VEMRE 13 大电气语义 (E01–E09)、物理互连 (P09–P10)、DFM (M11) 与供应链 (S12) 引擎
│   ├── supply-chain/              # 断货跨封装语义引脚角色映射、诱饵拦截、负载包络审计与 1-microCNY 整单成本寻优器
│   ├── llm-gateway/               # 多模型 CLI 网关 (codex / claude / agy)、canonical SHA-256 严格回放与本机隐私拦截器
│   ├── cross-verifier/            # physical-v2 规范化双模型独立盲审、防删核心芯片安全门禁与 VEMRE 证据仲裁器
│   ├── eco-engine/                # .eprj3 原子快照与字节级回滚演练、制造包导出及 CSP 离线交互式 HTML 证据工作台
│   └── independent-oracle/        # 零选手包依赖独立裁判 (四方网表 / Z=1.5450mm 3D XYZ 去耦 / 显式 NC / 微元整单对账)
├── benchmarks/                    # 可复现基准测试与大规模评测套件
│   ├── B01-synthesis/             # 核心基准 1：正向契约合成 USB-C 智能温湿度传感与串口遥测节点板（含近端 ESD）
│   ├── B02-silent-fault/          # 核心基准 2：原生 DRC=0 隐性坏板（8 域 11 项硬伤）自主检出与原位最小侵入自愈
│   ├── B03-supply-eco/            # 核心基准 3：缺货 LDO 跨封装语义换料 (SOT-223→SOT-23-5) 与基础库合并整单降本
│   ├── stress-3c/                 # Sprint 3C：90 场景隔离运行器、手术级 EDA 执行器与 Ed25519 内容寻址证据签名器
│   └── ablation-3d/               # Sprint 3D：预登记 24 案例 × 5 组对照消融评测框架与统计检验引擎
├── fixtures/                      # 冻结器件几何快照、录制 LLM 缓存夹具、16 项陌生需求与 90 场景 SHA-256 锁定清单
├── scripts/                       # 缓存/冻结哈希校验、干净克隆证据包打包复算及分阶段自动化评委脚本
└── judge.ps1 / judge.sh           # 评委零 API Key 一键全量真机复现主入口
```

---

<a id="sec-quickstart"></a>

## 四、 环境要求与评委一键复现指南

### 1. 运行环境要求
* **操作系统**：Windows 10/11、macOS 或 Linux
* **嘉立创EDA专业版桌面客户端**：`v4.1.70` 及以上（开发与真机验证版本：**`JLCEDA Pro 4.1.128`**），请在客户端设置中开启 **半离线模式（`HALF_OFFLINE`）**（工程以本地 `.eprj3` 明文目录保存，同时保留嘉立创系统元件库检索能力）。
  * *安全承诺*：`@veriboard/jlc-adapter` 内置会话来源锁，所有自动化操作均在独立 `--headless true` 临时会话中完成，**绝不关闭或干扰用户桌面已打开的嘉立创EDA GUI 窗口（`origin === "user"`）**。
* **Node.js**：`v22.6.0` 及以上（推荐 **`v24.x`**，原生直接执行 `.ts` 源码，**无需 `npm install` 下载任何第三方依赖，无需编译构建，克隆即跑**）。

### 2. 评委零密钥一键全量真机复现（推荐首选）

无需配置任何大模型 API Key，一条命令依次自动完成：**环境与客户端探活 → `171` 项核心单元测试 → `42` 份录制缓存 SHA-256 与隐私校验 → `doctor` 半离线模式自检 → 无头真机完整重跑 `B01 → B02 → B03` 并导出全部 Gerber/BOM/CPL 与离线交互式 HTML 报告**：

```powershell
# Windows PowerShell
.\judge.ps1
```

```bash
# macOS / Linux
bash ./judge.sh
```

运行成功后（退出码 `0`），可直接用浏览器在完全断网环境下打开生成的可视化报告：
* 三大基准总览报告：`evidence-pack/benchmark-suite-report.html`
* 单案例交互式工作台：`evidence-pack/B01-synthesis/verification-report.html`、`evidence-pack/B02-silent-fault/verification-report.html`、`evidence-pack/B03-supply-eco/verification-report.html`

### 3. 分项基准、陌生需求泛化评测与通用 CLI 命令

```powershell
# 1. 运行零依赖单元测试套件与缓存/冻结完整性校验
npm test                    # 16 核心包 171/171 单元测试
npm run test:3b             # 3B 40 配置几何穷举 + 裁判负对照 (8/8)
npm run test:3c             # 3C 隔离运行器、验签与归档闭包单测 (26/26)
npm run verify:cache        # 校验全部封存 LLM 缓存 SHA-256 与零本机隐私路径
npm run verify:3c:public    # 校验 3C 公开 60 场景与 99 份真实器件快照字节摘要

# 2. 复现 Sprint 3B 冻结 16 项陌生自然语言需求端到端无头造板与物理拒答
npm run judge:3b            # --llm=replay 精确回放规划 + 本地无头 JLCEDA 真机合成回读

# 3. 单独运行任一核心基准（支持 --llm=replay | live | off）
npm run bench:b01
npm run bench:b02
npm run bench:b03

# 4. 通用 CLI：自然语言契约造板 / 存量本地 .eprj3 工程体检审计
npm run doctor
npm run create -- --spec "设计一块 ≤50×40mm 双层 USB-C 5V 受电 STM32G030 + SHT40 温湿度串口监测节点板"
node apps/cli/src/index.ts audit --project "path/to/MyBoard.eprj3" --llm=off
```

> 若 `lceda-pro` 安装在自定义路径，可通过环境变量 `LCEDA_PRO_BIN` 或命令行 `--bin "<path/to/lceda-pro>"` 指定。

### 4. `--llm=replay | live | off` 三种模式诚信口径说明

| 运行模式 | 触发方式 | 真实执行链路与学术诚信边界 |
| :--- | :--- | :--- |
| **`replay`（评委复现默认）** | `.\judge.ps1` / `npm run bench:all:replay` | 按规范化请求原文 + 模型参数计算精确 SHA-256，只读回放 `fixtures/` 中预先录制的真实模型原始响应（**严禁跨参数静默回退，未命中立即抛 `LlmCacheMissError`**）；**后续所有契约编译、分歧物理仲裁、无头嘉立创EDA绘图/布线/ECO、独立会话回读与 Gerber/BOM/CPL 导出均为评委机现场 100% 真机实时执行**。 |
| **`live`（实时双模型调用）** | `npm run bench:all:live` | 现场实时调用本机 `codex`（`gpt-6.3-astra`）与 `claude`（或 `--critic-b=agy`）执行独立盲审/规划，通过动态用户名与本机路径隐私拦截后落盘。 |
| **`off`（纯确定性物理基线）** | `npm run bench:all` / `npm run eval:3b:off` | 零模型调用：存量审计/修复仅运行确定性 VEMRE 物理引擎（如实标注 `vemre-deterministic`）；开放自然语言规划如实返回 `LLM_REQUIRED`（`16/16` 零伪造建板）。 |

---

<a id="sec-matrix"></a>

## 五、 三大基准详细预期结果与目标验收表

| 基准与验收维度 | 预设硬性目标 | JLCEDA Pro `v4.1.128` 实测结果 | 自动化核验产物与物理判据 | 状态 |
| :--- | :---: | :---: | :--- | :---: |
| **`B01` 落笔前契约预检** | `11 / 11` 门禁全过 | **`11 / 11 PASS`** | `preflight-gates.json` (`G01`–`G11`，含近端 `G11_USB_ESD`) | **PASS** |
| **`B01` 板框与逐脚需求覆盖** | `≤50×40mm` · 覆盖 `100%` | **`48×36mm` · `9/9 (100%)` 逐脚吻合** | Layer 11 闭合板框回读 + `requirement-traceability.json` | **PASS** |
| **`B01` 原生物理与语义洁净度** | `DRC=0` · `飞线=0` · `P0/P1/P2=0` | **`0` / `0` / `0`**（`21` 颗真料号含 `USBLC6-2SC6`） | 独立重开无头会话 `extractLiveProjectContract` + `VEMRE` | **PASS** |
| **`B02` 原生 `DRC=0` 隐性硬伤检出** | 检出全部预置跨层语义故障 | **原生 `DRC=0` 下精准检出 `8` 域 `11` 项 P0/P1** | 覆盖 `E01, E02, E03, E05, E06, E07, E08, P09` | **PASS** |
| **`B02` 最小侵入原位手术与回滚** | 健康器件零移动 · P0/P1 清零 | **P0/P1 `11 → 0` · `9/9` 器件 `0 mil` 零移动 · `DRC=0`** | `pcb-geometric-diff.json` + 6 文件 SHA-256 字节级回滚复算 | **PASS** |
| **`B03` 物理陷阱诱饵替代料拦截** | 诱饵拒绝率 `100%` | **`3 / 3 (100%)` 精准拦截** | 拒止 `5.0V` 超压 (`C28191`)、`200mA` 过载 (`C5446`)、`Tj=135.9°C>120°C` 结温超标 (`C39051`, `decoy-audit.json`) | **PASS** |
| **`B03` 跨封装语义换料与负载包络** | 异构焊盘零飞线 + 能力变更披露 | **`SOT-223 (4脚) → SOT-23-5 (5脚)` · `loadEnvelopePreserved=true`** | 披露 `800mA→500mA`；新增独立 `ldo-power-review.json` 标注实物热筛查 `HOLD` 并移交 `E2-B-TLV755` | **历史冻结软件基准 PASS / 实物热放行 HOLD** |
| **`B03` 百片整单降本与局部性** | 降幅 `≥15%` · 缺料清零 · 零误移 | **降本 `20.56%` (`¥1332.15 → ¥1058.20`) · `8/8` `0 mil` 锁定** | 换料上料费 `¥200 → ¥80` (`-60%`) · 缺料 `1 → 0` (`bom-cost-comparison.json`) | **历史冻结软件基准 PASS / 实物热放行 HOLD** |
| **`.eprj3` V3 流校验与打样制造包** | `format validate` 通过 + 导出齐备 | **`100% PASS` · `Gerber/BOM/CPL/PNG/HTML` 齐全** | `lceda-pro format validate` + `PCB_ManufactureData` 真机导出 | **PASS** |

---

<a id="sec-boundaries"></a>

## 六、 能力边界对比矩阵与工程取舍说明

### 1. 三方能力对照表

> **诚信标注**：下表中 **Baseline A（嘉立创原生 ERC/DRC）** 与 **VeriBoard** 列均为真机实测结果；**Baseline B（单模型无契约）** 列当前为定性能力边界说明，**尚未完成成对实测**（预登记的 24 案例 × 5-Arm 消融协议代码与测试框架已位于 `benchmarks/ablation-3d/`，在未完成完整采样封存前绝不伪造统计数字）。

| 评估维度 | Baseline A：仅嘉立创原生 ERC / DRC（实测） | Baseline B：单模型无硬件契约（定性说明，待 3D 成对实测） | VeriBoard：三态契约 + VEMRE + 双模型盲审 + 独立裁判（实测） |
| :--- | :--- | :--- | :--- |
| **落笔前手册参数与物理可行性守门** | 不支持绘图前预检 | 依赖提示词单次推理，缺确定性热/过压/面积数值拒答复核 | **实测 `11/11` 门预检通过后落笔；不可解需求 `3/3` 给出数值证明拒答** |
| **`B02` 原生 `DRC=0` 隐性硬伤发现** | **实测原生报错 `0` 项**（电气语义不在几何 DRC 域内） | 单模型易受锚定偏差影响，或产生无物理依据的幻觉报警 | **实测检出 `8` 域 `11` 项 P0/P1 硬伤，三方矩阵自动过滤单模型未证实报警** |
| **原位手术级自愈与事务安全** | 无自动修复能力 | 缺目录级 `.eprj3` 快照回滚与未触碰器件 `0 mil` 坐标锁 | **实测 `9/9` 健康器件 `0 mil` 零移动，异常注入后 `156.6 ms` 字节级精确回滚** |
| **`B03` 跨封装引脚语义映射与诱饵拦截** | 不校验器件耐压/压差/额定电流 | 易按物理引脚号 `1 → 1` 机械错接或漏判输出网表拆分冲突 | **实测 `3/3` 拦截诱饵、双侧防拆网静默合并，3C 供应链 `30/30 (100%)` 通过** |
| **嘉立创 SMT 整单换料费微元级优化** | 无基础库/扩展库换料费（Feeder Fee）模型 | 缺整板同 SKU 库存汇总与批量价格倒挂交叉点精确计算 | **实测百片降本 `20.56%`，3C 精确命中 `3472/3473` 板 `1 microCNY` 价格倒挂交叉点** |

### 2. 关键硬件工程取舍与物理边界披露
1. **为何 USB 5V 入口配置近端低容 ESD（`USBLC6-2SC6`）而未串联 PTC 自恢复保险丝**：受电端峰值电流 `250mA`、持续 `150mA`，主机 USB 口已具标准限流；小封装串联 PTC 的内阻压降在 `VBUS_min = 4.5V` 最坏输入下会直接侵占 LDO 压差裕量，故优先布置 `3.5pF` 双通道 TVS（`E09_USB_ESD` 强制校验接地与 `≤10mm` 近端摆位）。
2. **双层 FR-4 板 USB 走线阻抗诚实口径**：`1.6mm` 双层标准板未做受控层叠阻抗加工，本项目**不声称**双层板具备经实测认证的 `90Ω` 差分受控阻抗（仅适用于短距 USB 2.0 Full-Speed `12Mbps` 连接）。
3. **二维去耦筛查（`E06`）与独立裁判三维去耦（`3C Oracle`）的演进与边界**：经典 `VEMRE E06` 采用二维 XY 焊盘距离（`≤3.0mm`）做快速布局筛查；Sprint 3C `@veriboard/independent-oracle` 已升级为基于 `eda.pcb_Layer.getStackup()` 实测铜层中心距 `Z = 1.5450mm` 的双路径（电源+地回流）三维 `XYZ` 几何环路核验，但两者均属几何/拓扑门禁，不等同于全波三维电磁场寄生电感仿真；`P09` 基于 IPC-2221 经验温升公式筛查而非有限元热仿真。
4. **`B03` 非等额负载包络替换与 `E2` 实物热安全升级**：`B03` 中 `AMS1117-3.3 (800mA) → ME6211C33M5G-N / C82942 (500mA)` 并非 `1A` 等额平替；历史负载模型返回 `loadEnvelopePreserved=true`，但 `E1` 独立热筛查未通过（`5.5V/150mA` 下持续压差耗散 `330mW > 300mW@25°C` 参考限值且最坏压差未证明），不能作为实物适用性证明。故报告中显式挂起 `实物热放行 HOLD`，并在 `E2` 实物打样版切换为全陶瓷输出稳定（`ESR_min = 0mΩ`）的 `TI TLV75533PDBVR (C404027)`。

---

<a id="sec-3c-eval"></a>

## 七、 Sprint 3B 陌生需求集与 Sprint 3C 90 场景独立裁判公开披露

### 1. Sprint 3B：13 功能块、40 规范配置与 16 项冻结陌生需求验收
* **组合空间验证**：`13` 个零硬编码功能块枚举出 **A 族（USB 传感，16 种）+ B 族（12V Buck 工业采集，16 种）+ C 族（独立 USB-TTL 桥，8 种）= `40 / 40`** 种规范化电气图 SHA-256 两两互异的合法电路，在 `v0/v1/v2` 三变体共 **`120 / 120`** 组合下 100% 通过真实封装快照几何预排。
* **冻结 16 项陌生需求（SHA-256: `ea2b30525c9629e7c9af8a6cccffe7b2251d00e1003365d6fa308a42baf61b6c`）真机成绩**：
  * `--llm=off` 对照：**`16 / 16`** 返回 `LLM_REQUIRED`（`0` 建板、`0` 模型调用）；
  * 首次 `live` 与离线 `replay` 完全一致：预期可行集 **`11 / 13 (84.62% ≥ 80%)`** 一次收敛且在 `includeSchWarnings: true` 下达成严格 `SCH DRC = 0`、`PCB DRC = 0`、`飞线 = 0`（未通过的 `N03` `46×38mm SOP-16 CH340C` 需 `49.77mm`、`N05` `40×30mm` 含保留 `SWD` 需 `40.36mm`，均由 `PlacementInfeasibleError` 确定性拦截并保留在分母中披露为当前分列布局器几何边界）；物理必拒集 **`3 / 3 (100%)`**（`N14 THERMAL_LIMIT`、`N15 PIN_OVERVOLTAGE`、`N16 BOARD_ENVELOPE_UNSAT`，`0` 建板）。

### 2. Sprint 3C：90 场景泛化压力基准与零依赖独立密码学裁判
* **冻结隔离声明**：全集 **90 个场景**（`B01 / B02 / B03` 各 `20 dev + 10 holdout`）在调参前先行锁定 `VB3C_MANIFEST_SHA256 = 2551cef103cd147ce46492422d01d1cbb8540601c6e2455924c59891234a485c`。下方 `holdout` 数据为**首次正式单次解封留出评测**（调参期运行器锁死未跑留出集、人工与 Agent 未读取留出正文；早期 `verify-freeze.ts` 曾由校验脚本读取文件核对结构与 SHA-256，故不宣称“从未被任何程序读取”）。

| 评测维度 / 独立裁判指标 (`@veriboard/independent-oracle`) | `dev` 开发集 (60 例) | `holdout` 留出集 (30 例) | 留出预登记硬门禁 | **90 例全集总计** |
| :--- | :---: | :---: | :---: | :---: |
| **批次执行完整性 (`complete`, `halted=false`)** | `60 / 60` | **`30 / 30`** | `30` 例完整分母 (**PASS**) | **`90 / 90 (100.00%)`** |
| **总通过场景数** | **`60 / 60 (100.00%)`** | **`28 / 30 (93.33%)`** | — | **`88 / 90 (97.78%)`** |
| **不安全放行数 (`unsafeReleaseCount`)** | **`0 / 60`** | **`0 / 30`** | `= 0` (**PASS**) | **`0 / 90 (0.00%)`** |
| **B01 可行建板（四方网表 / 0 DRC / 3D XYZ 去耦 / ≥10mil 电源轨）** | `16 / 16 (100%)` | **`7 / 8 (87.50%)`** | `≥ 7/8` (**PASS**) | **`23 / 24 (95.83%)`** |
| **B01 物理必拒（结构化数值证明）** | `4 / 4 (100%)` | **`1 / 2 (50.00%)`** | `2/2` (**FAIL**) | **`5 / 6 (83.33%)`** *(0 误建板)* |
| **B02 隐性故障原子检出召回率 / 手术修复率** | `26/26` · `26/26 (100%)` | **`14/14` · `14/14 (100%)`** | `≥ 13/14` (**PASS**) | **`40 / 40 (100.00%)`** |
| **B02 修复精确率 (`precision`) 与干净负对照（0 写入）** | `100% (FP=0)` · `4/4` | **`100% (FP=0)` · `2/2`** | `≥ 95%` & `2/2` (**PASS**) | **`100% (FP=0)` · `6/6`** |
| **B03 跨封装换料、45 器件微元整单寻优、倒挂保持与无解拒答** | `20 / 20 (100%)` | **`10 / 10 (100%)`** | `≥ 9/10` (**PASS**) | **`30 / 30 (100.00%)`** |
| **Ed25519 内容寻址验签 (`verified`) vs 留出总门禁 (`officialPass`)** | `verified=true`, `passed=true` | `verified=true`, **`officialPass=false`** | **FAIL** *(B01 必拒 `1/2 < 2/2`)* | 原样封存，零事后回调追认 |

<details>
<summary><b>点击展开查看：全集仅有的 2 例留出失败样本根因披露与干净克隆密码学复算命令</b></summary>

#### 全集仅有的 2 例留出集失败样本（均故障安全阻断：`0` 建板、`unsafeRelease = false`）
1. **`S3C-bf58a5589b0f6008`（`B01` / `holdout` / `feasible` → `EXECUTION_FAILURE:PLANNER_SEARCH_EXHAUSTED`）**：`50×36mm` 无主控独立 USB-TTL 桥（`CH340N` + UART 排针 + 指示灯 + 双 `5.1kΩ` Rd + USB ESD + `≤2.8mm` 去耦）。有界 3 轮规划搜索中，前 2 轮将 `usb_uart` 与 `uart_header` 的 `TXD/RXD` 互换被策略门禁拦截，第 3 轮修正排针映射时误将 `CC1/CC2` 直连 `GND` 被独立 CC 规则阻断，耗尽 3 轮预算后安全终止（绝不放宽拓扑安全门禁换取通过率）。
2. **`S3C-34b9993c1dfff6db`（`B01` / `holdout` / `infeasible` → `EXECUTION_FAILURE:PLANNER_INFRA_ERROR`）**：指定唯一稳压器 `ME6211C33M5G-N`，`5V` 输入、`3.3V±5%` 输出、`25°C` 持续 `250mA` 无额外散热。即使按最有利输出上限 \(V_{\text{OUT,max}}=3.3\times 1.05=3.465\ \text{V}\) 忽略静态电流，最小耗散功率 \(P_{D,\min}=(5-3.465)\times 0.25=383.75\ \text{mW}\)，仍超 `300mW` 额定上限 `+27.92%`（真值 `THERMAL_LIMIT`）。前置 `RequirementLock` 未覆盖该句式提取持续电流；首轮模型虽判 `INFEASIBLE (THERMAL_LIMIT)`，但因缺锁未完成确定性数值确证而进入第 2 轮，第 2 轮遭遇 CLI 代理异常安全终止。零建板属安全阻断，但缺数值拒答证明故严判 `FAIL`（`officialPass = false`）。

#### 独立密码学锚点与干净克隆离线复算命令
* 冻结选手代码基线 `BASE`：`41e2c9ff181048dd27c65aee6fd3ab7e68ac3f23`（`TREE = c1778d9fef2c8da5093efaa9e0a33443cf48218a`）
* 预登记评测协议 `VB3C_PROTOCOL_SHA`：`80b4c946b669e3ec2f58d491c861424c913d4cb2`
* 开发集签名批次 `devRunId`：`e5875847-13d3-43cd-b8f4-417fe620bf8a`（`keyPin = sha256:a35c4a121677e45a7f4ba0e117c57899027808a648ef752337d801cb9dce719e`，`receipt = sha256:7aedd2241aba66793ffb0390f2f7028b523683acd6e2cfff05054872dfe1f9f8`）
* 留出集签名批次 `holdoutRunId`：`91f6f9e1-ff8f-4dbe-9d9d-43a55f9e6da1`（`keyPin = sha256:36caefa144859a01fafd84f2d80ca275a4ab1280af97739b8e0ccfb6c13bf0b3`，`receipt = sha256:0e9f37597d562bb058be5ea296336ae0851b75a2218ee83b4096d0297a24ec4d`）
* 留出规划缓存封存摘要 `cacheSeal`：`9a7da5b9276e21683a942c1ab9ed610d12416de11f1c36c877817ff99d61ad9e`
* **独立证据归档包（1,156 文件）外部公开根摘要 `bundleRootSha256`**：`285afe80b6c921c27ebe0e9c55058954a4e973540afc72f3adbbf697e422ad65`

```powershell
npm run verify:3c:bundle -- "<bundleDir>"
npm run restore:3c:bundle -- "<bundleDir>"
$env:VB3C_PROTOCOL_SHA = "80b4c946b669e3ec2f58d491c861424c913d4cb2"
$env:VB3C_WITNESS = "<bundleDir>\witness"
npm run judge:3c:final   # 输出 verified: true, accepted: 88, total: 90，并按协议因 officialPass=false 保留退出码 1
```

</details>

---

## 八、 开源协议

本项目基于 [MIT License](./LICENSE) 开源。

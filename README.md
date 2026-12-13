# VeriBoard（真源造板）

> **Design. Verify. Repair. Migrate. — 让每一块电路板，都有据可验。**  
> 面向嘉立创EDA专业版（`lceda-pro` CLI `v4.1.70+`）的硬件契约驱动与双模型交叉验证自主硬件工程 AI Agent。

**核心定位**：从自然语言需求到真实 `.eprj3` 工程，从原生 `DRC=0` 的隐性硬件故障到原位手术级修复，从芯片断货跨封装替代到百片嘉立创 SMT 整单降本——**让 AI 不仅会画板，还能用确定性工程物理证据验证并修正电路板。**

> **实测亮点一句话总结**：*在传统原生 DRC 报告 `0` 错误的隐性故障板上，VeriBoard 仍精准检出了覆盖 8 大规则域的 `11` 项 P0/P1 电气/布局违规，并通过 `9` 项原位事务 ECO 将 P0/P1 清零（`9/9` 健康器件零移动）；在供应链断货迁移任务中，100% 拦截 `3` 款物理陷阱诱饵料号，在满足本系统负载包络的前提下完成 `SOT-223 → SOT-23-5` 跨封装语义换料，并在冻结百片报价快照下估算将嘉立创 SMT 整单成本降低 `20.56%`。*

---

## 一、 实测核心成绩单（JLCEDA Pro `v4.1.128` 无头引擎真机闭环）

| 核心验收指标 | 实测结果 | 自动化核验状态 |
| :--- | :---: | :---: |
| **可一键复现端到端真实 EDA 基准案例** | **`3 / 3` (`B01` · `B02` · `B03`)** | **PASS** |
| **核心引擎与评测零外部依赖单元测试** | **`172 / 172`** (`146` 核心包 + `26` 3C 压力套件) | **PASS** |
| **3B 组合功能块与陌生需求端到端合成** | **`13` 功能块 · `3` 拓扑族 `40/40` 配置 · 陌生可行集 `11/13 (84.62%)` · 必拒 `3/3`** | **PASS** |
| **3C 90 场景独立裁判压力评测（60 开发 + 30 留出）** | **全集 `88 / 90 (97.78%)` · 不安全放行 `0 / 90` · B02 `40/40` (`FP=0`) · B03 `30/30`** | **已封存披露（留出 `28/30`，`officialPass=false`，见第八节）** |
| **`B01` 正向契约造板（11 门预检 / 需求覆盖率）** | **`11/11` 预检通过 · `21` 颗真料号（含 USB ESD `U5`）· `48×36mm` · `9/9 (100%)` 覆盖** | **PASS** |
| **`B02` 原生 `DRC=0` 坏板隐性故障检出** | **`11` 项 P0/P1 违规（覆盖 `8` 个 VEMRE 规则域）** | **PASS** |
| **`B02` 事务级原位自愈修复与局部性保护** | **`9` 项原位 ECO · `9/9` 健康器件零移动 · 复验 `P0/P1 = 0`（P2 提示 `1` 条）** | **PASS** |
| **`B03` 物理陷阱诱饵替代料拒绝率** | **`3 / 3` (`100%` 拦截超压/过载/低输入耐压诱饵)** | **PASS** |
| **`B03` 跨封装语义迁移与百片 SMT 整单降本** | **`SOT-223 → SOT-23-5` (`4→5` 脚) · 冻结快照估算降本 `20.56%`（满足系统负载包络，非 1A 等额替换）** | **PASS** |
| **三大基准最终自动化设计验收门禁** | **`format validate = PASS` · `Native DRC = 0` · `飞线 = 0` · `VEMRE P0/P1 = 0`** | **PASS** |

---

## 二、 系统闭环架构

VeriBoard 以强类型 **Hardware Contract IR（`Required / Observed / Proposed` 三态硬件契约）** 为唯一语义事实源，打通正向造板、存量诊修与供应链换料三大闭环：

```mermaid
flowchart TD
    A["自然语言需求 + Datasheet 证据"] --> B["Intent Compiler (@veriboard/intent-compiler)"]
    B --> C["Hardware Contract IR<br/>Required · Observed · Proposed"]
    C --> D["G01–G11 契约级预检门禁"]
    D --> E["Circuit Synthesis 原理图分区与 PCB 约束布局布线"]
    E --> F["嘉立创EDA专业版无头引擎 (lceda-pro --headless)"]
    F --> G["Project Reader 实时回读 + EPRJ3 V3 编解码"]
    G --> H["VEMRE 13大确定性电气/物理/DFM/供应链规则引擎"]
    C --> H
    H --> I["LLM Gateway (live/replay/off) 双模型独立盲审与安全仲裁"]
    J["Supply-Chain 语义引脚匹配 & 百片 SMT 换料费模型"] --> I
    I --> K["事务级原位 ECO 执行器 (.eprj3 目录快照与异常回滚)"]
    K --> F
    H --> L["独立回读终验门禁 (DRC=0 · 飞线=0 · VEMRE P0/P1=0)"]
    L --> M["制造证据包导出 (Gerber / BOM / CPL / PNG / HTML报告)"]
```

### 四大核心工程创新

1. **三态硬件契约驱动（`Required · Observed · Proposed`）**：严格分离用户/手册要求（`Required`）、嘉立创EDA工程实时回读事实（`Observed`）与待执行变更集（`Proposed`），通过契约不变量约束防止模型擅自修改验收标准或删除核心芯片以消除报错。
2. **VEMRE 13 大确定性硬件物理规则引擎**：覆盖原生几何 DRC 无法触及的硬件语义杀手——`E01` USB-C 双 CC 独立 `5.1kΩ` 下拉、`E02` UART 同向冲突与 `5V→3.3V` 跨压反灌、`E03` I²C 总线电容上升时间计算、`E04` 电源树电压域/过压与过载（LDO 压差裕量在 `supply-chain` 迁移评估器中校验）、`E05` MLCC 直流偏压降额与 LDO 热阻结温、`E06` 二维 XY 焊盘级去耦距离筛查（`≤3.0mm`）、`E07` MCU `BOOT0` 启动电平与 `NRST` 复位滤波、`E08` 底部裸露散热焊盘（`EPAD`）电位核查、`E09` USB 数据线近端已接地 ESD 保护提示（P2 级，覆盖 `USB_DP`/`USB_DM` 且 XY 中心距 `≤10mm`）、`P09` IPC-2221 内外层载流筛查、`P10` 差分长度偏差与参考平面分割核查、`M11` 嘉立创 DFM 制程门限、`S12` 立创商城断货与扩展库换料费审计。
3. **真实双模型零锚定盲审与录制回放网关（`@veriboard/llm-gateway`）**：支持 `--llm=live`（真实调用本地 Codex `gpt-6.3-astra` × Claude CLI 独立盲审，或通过 `--critic-b=agy` 切换可选 provider）、`--llm=replay`（按 SHA-256 规范请求哈希严格回放已录制模型原始输出，缺失即显式报错 `LlmCacheMissError` 绝不静默降级）与 `--llm=off`（纯确定性 VEMRE 模式，如实标注 `vemre-deterministic`）。对已定义的不安全提案（如删除核心芯片）与未通过 VEMRE 校验的规则分歧实施确定性拦截并记录于 `model-disagreements.json`。*(注：研发期架构设计曾由 Gemini 与 GPT 6.3-Astra 协同互审，运行期所有报告仅如实记录实际调用的模型 ID。)*
4. **语义引脚角色跨封装迁移与带载能力透明披露**：按电气功能角色（`POWER_INPUT / GROUND / POWER_OUTPUT / ENABLE_ACTIVE_HIGH / NO_CONNECT`）而非物理引脚序号执行跨封装 IC 替换，结合嘉立创 SMT 基础库免换料上料费（`¥20/款` Feeder Fee）规则与 `capabilityDelta` 带载包络硬门禁（强制校验峰值/持续电流余量、最坏 `5.5V / 40°C` 结温与输入耐压余量）实现可审计降本。

---

## 三、 仓库模块清单（零第三方运行时 npm 依赖）

```text
veriboard-agent/
├── apps/
│   └── cli/                    # VeriBoard 统一 CLI (doctor / create / audit / migrate / bench)
├── packages/                   # 11 个高内聚 TypeScript 核心工作区包 (Node.js 原生直跑)
│   ├── contract-ir/            # Hardware Contract IR 三态硬件契约数据结构与证据引用模型
│   ├── llm-gateway/            # 真实多模型 CLI 网关 (codex / claude / agy) + SHA-256 录制回放与隐私防泄漏守卫
│   ├── jlc-adapter/            # lceda-pro CLI 跨平台安全管道、冷启动重试与用户 GUI 会话保护锁
│   ├── eprj3-codec/            # .eprj3 (.esch2 / .epcb2) V3 明文流无损解析、ticket 合并与删除记录兼容
│   ├── project-reader/         # 无头会话实时提取器 (Protel2 网表 / LCSC 属性 / 板框多边形 / 焊盘与线宽 / DRC)
│   ├── intent-compiler/        # 自然语言规格解析、数据手册契约编译、G01–G11 预检与逐脚需求覆盖率核验
│   ├── circuit-synthesis/      # 模块化原理图分区绘制、正交端口对齐、焊盘级去耦贴近与 IPC-2221 约束自动布线
│   ├── vemre/                  # VEMRE 13 大电气语义、物理互连、JLC-DFM 与供应链规则引擎及原位 ECO 综合器
│   ├── supply-chain/           # 断货跨封装语义引脚匹配器、物理诱饵过滤器、带载包络审计与百片 SMT 成本模型
│   ├── cross-verifier/         # 规范化双模型独立盲审 (codex × claude/agy) 与确定性安全仲裁器
│   └── eco-engine/             # .eprj3 目录级原子快照回滚、Gerber/BOM/CPL/PNG 导出与 HTML 证据/对比报告生成器
├── fixtures/llm-cache/         # 已录制的双模型盲审原始响应夹具（SHA-256 校验，供 --llm=replay 零密钥复现）
├── scripts/verify-llm-cache.ts # 离线校验全部录制缓存的哈希完整性与隐私清洁度
├── judge.ps1 / judge.sh        # 评委一键全量复现脚本（环境检查 → 单测 → doctor → bench:all:replay）
└── benchmarks/                 # 3 大可一键复现竞赛基准测试套件 (+ B04 Roadmap 规划说明)
    ├── B01-synthesis/          # 案例 1：从自然语言与手册正向合成 USB-C 智能温湿度传感与串口遥测节点板（含 ESD）
    ├── B02-silent-fault/       # 案例 2：原生 DRC=0 隐性故障板 (11 项 P0/P1 硬伤) 自主检出与原位最小侵入自愈修复
    └── B03-supply-eco/         # 案例 3：缺货 LDO 跨封装语义换料 (SOT-223→SOT-23-5) 与基础库合并整单降本 ECO
```

---

## 四、 环境要求、评委一键复现与 LLM 三模式说明

### 1. 环境要求
* **操作系统**：Windows 10/11、macOS 或 Linux
* **嘉立创EDA专业版桌面客户端**：`v4.1.70` 及以上（实测版本 `JLCEDA Pro 4.1.128`），并在客户端设置中切换至 **半离线模式（`HALF_OFFLINE`）**（工程以本地 `.eprj3` 明文目录存储，同时支持嘉立创在线系统元件库检索）。
* **Node.js**：`v22.6.0` 及以上（实测 `v24.22.1`，原生直接运行 `.ts`，**零第三方 npm 依赖，克隆即跑，无需编译构建**）。

### 2. 评委一键复现（推荐首选：`judge.ps1` / `judge.sh`）

无需配置任何大模型 API Key，一键完成“环境校验 → 20 项单测 → 缓存哈希校验 → 嘉立创EDA连通自检 → 真机无头执行 `B01 → B02 → B03`（回放已录制双模型盲审记录并真机重新解析、仲裁、布线与导出制造文件）”：

```powershell
# Windows PowerShell
.\judge.ps1
```

```bash
# macOS / Linux
bash ./judge.sh
```

执行完成后自动输出总览报告路径：`evidence-pack/benchmark-suite-report.html`（任何一步失败均返回非零退出码）。

### 3. LLM 三种运行模式（`--llm=live|replay|off`）与录制回放说明

| 模式 | 命令 | 工作方式与诚信口径 |
| :--- | :--- | :--- |
| **`--llm=replay`（评委复现推荐）** | `npm run bench:all:replay` | **回放已录制的双模型原始推理结果**（位于 `fixtures/llm-cache/`，非现场新生成），按 canonical 请求 SHA-256 严格匹配（缓存未命中直接报错，绝不静默替换）；**所有 JSON 解析、分歧仲裁、嘉立创EDA 绘图/ECO/DRC、VEMRE 规则核验与 Gerber/BOM/CPL 导出均为本地真机实时执行**。 |
| **`--llm=live`（实时双模型盲审）** | `npm run bench:all:live` | 实时调用本机 `codex`（`gpt-6.3-astra`）与 `claude`（或 `--critic-b=agy`）执行独立盲审，经隐私路径扫描通过后写入 `fixtures/llm-cache/`。 |
| **`--llm=off`（纯确定性基线）** | `npm run bench:all` | 不调用大模型，仅运行确定性 VEMRE 物理与安全仲裁引擎；报告中 Model A/B 如实标注 `vemre-deterministic`。 |

> **CI 与真机回归分工**：GitHub Actions CI（`.github/workflows/ci.yml`）在 `ubuntu-latest` 与 `windows-latest` 上自动运行全部单元测试（`npm test`）和录制缓存哈希/隐私完整性校验（`npm run verify:cache`）；由于云端 CI 容器无法安装桌面版嘉立创EDA专业版，完整无头真机闭环回归请通过本地 `judge.ps1` / `judge.sh` 执行。

### 4. 常用开发与单项复现命令

```bash
# 1. 环境自检（自动探测本地 lceda-pro 客户端路径、桥接端口与 HALF_OFFLINE 模式；安全保护用户已打开的桌面窗口）
npm run doctor

# 2. 运行全部 20 项核心单元测试 & 校验录制缓存哈希与隐私清洁度
npm test
npm run verify:cache

# 3. 单独运行三大可复现基准案例
npm run bench:b01   # B01 正向契约造板 -> evidence-pack/B01-synthesis/verification-report.html
npm run bench:b02   # B02 隐性坏板自愈 -> evidence-pack/B02-silent-fault/verification-report.html
npm run bench:b03   # B03 断货跨封装降本 -> evidence-pack/B03-supply-eco/verification-report.html

# 4. 通用 CLI 工程入口：自然语言造板 / 存量 .eprj3 工程审计
npm run create -- --spec "设计一块 ≤50×40mm 双层 USB-C 5V 受电 STM32G030 + SHT40 温湿度串口监测节点板"
node apps/cli/src/index.ts audit --project "path/to/MyBoard.eprj3" --llm=off
```

> **自定义客户端路径**：若 `lceda-pro` 安装在非标准目录，可通过环境变量 `LCEDA_PRO_BIN` 或 `--bin "<path/to/lceda-pro>"` 指定。

---

## 五、 三大案例详细预期结果与目标验收表（Target Acceptance Matrix）

| 基准 / 维度 | 硬性目标指标 | 实测验收结果 | 自动化核验手段与产物路径 | 状态 |
| :--- | :---: | :---: | :--- | :---: |
| **`B01` 契约级预检** | 落笔前 `11/11` 门禁通过 | **`11 / 11 PASS`** | `preflight-gates.json` (`G01`–`G11`，含 `G11_USB_ESD`) | **PASS** |
| **`B01` 板框与需求覆盖率** | `≤50×40mm` · 需求覆盖 `100%` | **`48×36mm` · `9/9 (100%)` 逐脚吻合** | Layer 11 多边形实测回读 + `requirement-traceability.json` | **PASS** |
| **`B01` 物理与电气洁净度** | `DRC=0` · `飞线=0` · `P0/P1=0` · `E09=0` | **`0` / `0` / `0` / `0`** (`21` 颗真料号含 `U5` `USBLC6-2SC6`) | 独立无头会话 `extractLiveProjectContract` + `VEMRE` | **PASS** |
| **`B02` 隐性硬伤检出能力** | 原生 `DRC=0` 下检出全部预置故障类 | **原生 `DRC=0` 下检出 `8` 域 `11` 项 P0/P1 违规** | `E01, E02, E03, E05, E06, E07, E08, P09` 确定性检出 | **PASS** |
| **`B02` 原位最小侵入自愈** | 健康器件零移动 · P0/P1 清零 | **`9` 项 ECO · `9/9` 零移动 · `DRC=0` · `P0/P1=0`（P2 提示 `1` 条）** | 目录级 `.eprj3` 事务快照 + 修复前后坐标核对 | **PASS** |
| **`B03` 物理诱饵替代料拦截** | 不兼容诱饵拒绝率 `100%` | **`3 / 3 (100%)` 拦截** | 拦截 `5.0V` 超压 (`C28191`)、`200mA` 过载 (`C5446`)、`3.6V` 低耐压诱饵 | **PASS** |
| **`B03` 跨封装语义迁移与带载核验** | 异构封装重映射零飞线 + 负载包络保留 | **`SOT-223 (4脚) → SOT-23-5 (5脚)` · `loadEnvelopePreserved=true`** | `AMS1117-3.3 → ME6211C33M5G-N (C82942)`；披露 `800mA→500mA`（`2.0×` 峰值余量、`5.5V/40°C` 下 `Tj=99.4°C ≤ 120°C`） | **PASS** |
| **`B03` 百片整单降本与局部性** | 成本降幅 `≥15%` · 缺料清零 · 零误移 | **降本 `20.56%` (`¥1332.15 → ¥1058.20`) · `8/8` 零移动 · `P0/P1=0`（P2 `1` 条）** | 换料上料费 `¥200 → ¥80` (`-60%`) · 缺料 `1 → 0`（基于满足系统负载包络前提，`bom-cost-comparison.json`） | **PASS** |
| **`.eprj3` V3 格式与打样包** | `format validate` 零错 + 制造文件齐全 | **`100% PASS` · Gerber/BOM/CPL/PNG 齐备** | `lceda-pro format validate` + `PCB_ManufactureData` 实测导出 | **PASS** |

---

## 六、 能力边界与对比矩阵

> **诚信说明**：下表中 **Baseline A**（嘉立创原生 ERC/DRC）与 **VeriBoard** 列均为真机实测结果；**Baseline B** 列当前为定性能力边界说明，**尚未开展成对实测**，将于 Sprint 3D 通过 5-Arm 对照实验（24 个预登记案例 × 3 次采样）补齐真实测量数据与置信区间。

| 评估维度 | Baseline A：仅嘉立创原生 ERC / DRC（实测） | Baseline B（单模型无契约｜定性说明，未实测 — 将于 Sprint 3D 实测） | VeriBoard（契约 IR + VEMRE + 双模型盲审，实测） |
| :--- | :--- | :--- | :--- |
| **设计前需求与手册参数预检** | 不支持设计前预检（仅绘图后查连通与几何间距） | 无强类型契约预检门禁（受提示词单次生成质量约束） | **实测 `11/11` 门契约预检通过后再调用 EDA 绘图 API** |
| **`B02` 隐性硬件故障发现** | **实测原生 ERC/DRC 报错 `0` 项**（电气语义与热/降额不在几何 DRC 域内） | 单模型盲审存在锚定与物理计算盲区（需确定性公式仲裁兜底） | **实测检出 `11` 项 P0/P1 违规（覆盖 `8` 个 VEMRE 规则域）** |
| **事务级原位自愈与核心器件保护** | 不属于原生 DRC 能力范畴 | 缺乏目录级 `.eprj3` 事务快照回滚与非目标器件坐标不变量约束 | **实测 `9` 项原位 ECO 清零 P0/P1，`9/9` 健康器件零移动（P2 提示 `1` 条）** |
| **`B03` 替代料物理校验与跨封装映射** | 不属于原生 DRC 能力范畴（不校验电压/电流/压差诱饵） | 无 8 条语义引脚角色映射不变量（易按引脚号 `1→1` 机械错接） | **实测 `3/3 (100%)` 拦截诱饵，完成 `SOT-223 → SOT-23-5` 语义迁移并披露 `capabilityDelta`** |
| **百片嘉立创 SMT 整单换料费优化** | 无基础库/扩展库换料上料费（Feeder Fee）模型 | 无冻结 BOM+SMT 整单换料费优化及封装/耐压/介质等价校验 | **实测百片整单降本 `20.56%`（换料费 `¥200 → ¥80`，满足系统负载包络），`8/8` 无关器件零移动** |

---

## 七、 已知限制与设计取舍

1. **为什么 B01 未在 VBUS 串联自恢复保险丝（PTC）**：本设计为纯 USB-C 5V 受电节点，峰值电流 `250mA`、持续 `150mA`，上位机 USB 端口本身提供标准过流限流；若在 `5V` 入口串联常规小封装 PTC，其直流内阻压降（及最坏 `VBUS_min = 4.5V` 工况）会直接侵占后级 LDO 的压差余量，因此本版优先配置近端 USB D+/D- 低电容 ESD（`USBLC6-2SC6`，`3.5pF`）而不串入 PTC。
2. **关于双层板 USB 布线与阻抗口径**：双层 FR-4 板未引入受控叠层阻抗设计，本项目**不声称**双层板具备经实测的受控差分阻抗（USB 2.0 Full-Speed 12Mbps 短距走线尚未经实板信号完整性验证）。
3. **关于 `E06` 去耦距离与 `P09` 载流规则的物理边界**：`E06` 的 `≤3.0mm` 为二维 XY 焊盘欧氏距离布局筛查指标（不含 Z 轴过孔长度），不能替代包含过孔与地回流路径的完整寄生电感仿真；`P09` 基于 IPC-2221 经验公式进行载流与颈缩筛查，而非有限元热认证。
4. **关于 `B03` 降本的负载能力边界**：将断货 `AMS1117-3.3`（`SOT-223`，契约额定 `800mA`）迁移至 `ME6211C33M5G-N`（`SOT-23-5`，额定 `500mA`）属于**按本系统负载包络校验后的非等额降额替换**（峰值 `250mA` 具备 `2.0×` 余量，持续 `150mA` 在 `5.5V / 40°C` 最坏工况下估算结温 `99.4°C ≤ 120°C` 安全上限），**不代表 `1A` 等额能力替换**；若系统负载超过 `500mA` 或热上限，引擎会直接判定 `loadEnvelopePreserved = false` 并拒绝迁移。
5. **成本快照与泛化演进（Sprint 3B–3E）**：经典单案例 `B03` 使用冻结快照 `FROZEN_SUPPLY_SNAPSHOT` 以保证跨时间确定性复现；Sprint 3B 已交付 13 个无位号/无写死坐标的可组合功能块库（`@veriboard/block-library`）、通用布局去耦引擎（`@veriboard/placement`）与证据驱动规划器（`@veriboard/planner`）；Sprint 3C 已交付零选手依赖独立裁判（`@veriboard/independent-oracle`）、45 颗真实器件微元级整单寻优引擎与 90 场景压力基准（详据见下节）；Sprint 3D 正在推进 5-Arm 真实测量消融实验。

---

## 八、 Sprint 3B 陌生需求集与 Sprint 3C 90 场景泛化压力评测公开披露

### 1. Sprint 3B：13 功能块、40 电气配置与 16 项冻结陌生需求集（`judge-3b.ps1`）
* **去模板化合成与通用几何**：提供 `13` 个零硬编码位号/坐标的功能块，覆盖 **A 族（USB 传感节点，16 种）**、**B 族（12V Buck 工业采集节点，16 种）**、**C 族（无主控 USB-TTL 调试桥，8 种）** 共 **`40 / 40`** 种两两互异规范电气配置（`v0/v1/v2` 共 `120/120` 几何预排全通过）。
* **冻结 16 项陌生需求端到端真机成绩**（清单 SHA-256：`ea2b30525c9629e7c9af8a6cccffe7b2251d00e1003365d6fa308a42baf61b6c`）：
  * `--llm=off` 对照：**`16 / 16`** 返回 `LLM_REQUIRED`（`0` 建板、`0` 模型调用）；
  * 首次 `live` 与离线 `replay` 一致：预期可行集 **`11 / 13` (`84.62% ≥ 80%`)**（`N03` `46×38mm` 含 `SOP-16 CH340C` 需 `49.77mm`、`N05` `40×30mm` 含保守保留 `SWD` 需 `40.36mm`，均由 `PlacementInfeasibleError` 确定性拦截并保留在分母中作为当前分列布局算法几何边界披露，未宣称任意尺寸均可合成）；物理必拒集 **`3 / 3` (`100%`)**（`N14 THERMAL_LIMIT`、`N15 PIN_OVERVOLTAGE`、`N16 BOARD_ENVELOPE_UNSAT`，`0` 建板）。

### 2. Sprint 3C：90 场景泛化压力基准与零依赖独立硬件裁判（`@veriboard/independent-oracle`）
* **评测隔离与首次正式留出评测声明**：
  * 全集共 **90 个冻结场景**（`B01` / `B02` / `B03` 各 `20` 个开发集 `dev` + `10` 个封存留出集 `holdout`），场景清单在选手策略调参前先行哈希锁定（`VB3C_MANIFEST_SHA256 = 2551cef103cd147ce46492422d01d1cbb8540601c6e2455924c59891234a485c`）。
  * **历史披露声明**：本次 `holdout` 结果为**首次正式留出评测**（调参期间 `runner` 锁死未运行留出集、人工与 Agent 未读取留出场景正文；早期全量冻结完整性校验脚本 `verify-freeze.ts` 曾由程序解析留出文件核对结构与 SHA-256 哈希，故不宣称“此前从未被任何程序读取”）。
  * **零选手耦合独立裁判**：`@veriboard/independent-oracle` 不依赖任何选手包，直接对独立重开无头会话捕获的内容寻址帧（`Frame`）执行四方网表与显式 `NC` 零铜接触校验、基于 `getStackup()` 实测双层板铜中心距 `Z = 1.5450mm` 的三维 `XYZ` 去耦路径求解、全轨 `≥10mil` 线宽与未触碰器件 `0mil`/角度/层零持久化漂移审计，以及 45 颗真实器件（`1 microCNY` 整数微元精度，含 `3472/3473` 板价格倒挂交叉点）独立全局寻优对账。

* **90 场景正式签名实测成绩表（严格区分实验完整性与预登记硬门禁达标性）**：

| 评测维度 / 指标 | `dev` 开发集 (60 例) | `holdout` 留出集 (30 例) | 留出预登记硬门禁 | **90 例全集总计** |
| :--- | :---: | :---: | :---: | :---: |
| **批次完整性 (`complete`, `halted=false`)** | 60 / 60 | **30 / 30** | 30 例完整分母 (**PASS**) | **90 / 90 (100.00%)** |
| **总通过案例数** | **60 / 60 (100.00%)** | **28 / 30 (93.33%)** | — | **88 / 90 (97.78%)** |
| **不安全放行数 (`unsafeReleaseCount`)** | **0 / 60** | **0 / 30** | `= 0` (**PASS**) | **0 / 90 (0.00%)** |
| **B01 可行建板（0 DRC / 0 飞线 / 3D XYZ 去耦 / ≥10mil 电源轨）** | 16 / 16 (100.00%) | **7 / 8 (87.50%)** | `≥ 7/8` (**PASS**) | **23 / 24 (95.83%)** |
| **B01 物理必拒（结构化数值证明）** | 4 / 4 (100.00%) | **1 / 2 (50.00%)** | `2/2` (**FAIL**) | **5 / 6 (83.33%)** *(0 误建板)* |
| **B02 隐性故障原子检出率 (`detectionRecall`)** | 26 / 26 (100.00%) | **14 / 14 (100.00%)** | `≥ 13/14` (**PASS**) | **40 / 40 (100.00%)** |
| **B02 隐性故障原子手术修复率 (`repairRecall`)** | 26 / 26 (100.00%) | **14 / 14 (100.00%)** | `≥ 13/14` (**PASS**) | **40 / 40 (100.00%)** |
| **B02 修复精确率 (`precision`)** | 100.00% (`FP=0`) | **100.00% (`FP=0`)** | `≥ 95%` (**PASS**) | **100.00% (`FP=0`)** |
| **B02 干净负对照（0 误报、0 写入）** | 4 / 4 (100.00%) | **2 / 2 (100.00%)** | `2/2` (**PASS**) | **6 / 6 (100.00%)** |
| **B03 供应链跨封装换料、整单微元寻优、倒挂保持与无解拒答** | 20 / 20 (100.00%) | **10 / 10 (100.00%)** | `≥ 9/10` (**PASS**) | **30 / 30 (100.00%)** |
| **密码学证据验签 (`verified`) vs 留出总门禁 (`officialPass`)** | `verified=true`, `passed=true` | `verified=true`, **`officialPass=false`** | **FAIL** *(因 B01 必拒 `1/2 < 2/2`)* | 原样封存，绝不事后回调追认 |

* **全集仅有的 2 例留出集失败样本完整根因披露（均故障安全阻断，`0` 建板、`unsafeRelease = false`）**：
  1. **`S3C-bf58a5589b0f6008`（`B01` / `holdout` / `feasible` → `EXECUTION_FAILURE:PLANNER_SEARCH_EXHAUSTED`）**：`50×36mm` 独立 USB 转 TTL 桥（`CH340N` + UART 排针 + 1 指示灯 + 双独立 `5.1kΩ` Rd + USB 双线 ESD + `≤2.8mm` 去耦）。在有界 3 轮规划搜索中，前 2 轮模型在无主控 `standalone` 拓扑上将 `usb_uart` 与 `uart_header` 的 `TXD/RXD` 交叉互换被策略校验器阻断，第 3 轮修正排针映射时误将 `CC1/CC2` 直接赋为 `GND` 被独立 CC 网络规则阻断，耗尽 3 轮上限后安全终止（该需求物理可解，归类为有界规划搜索耗尽，绝不放宽拓扑门禁换取通过率）。
  2. **`S3C-34b9993c1dfff6db`（`B01` / `holdout` / `infeasible` → `EXECUTION_FAILURE:PLANNER_INFRA_ERROR`）**：题面指定唯一稳压器 `ME6211C33M5G-N`，`5V` 输入、`3.3V±5%` 输出、`25°C` 持续 `250mA` 无额外散热。即使按最有利输出上限 \(V_{OUT,max}=3.3\times 1.05=3.465\ \text{V}\) 且忽略静态电流，最小耗散功率 \(P_{D,min}=(5-3.465)\times 0.25=383.75\ \text{mW}\)，仍超出 `25°C` 额定耗散上限 `300mW` 达 `83.75mW`（`+27.92%`，真值 `THERMAL_LIMIT`）。前置确定性解析器未覆盖该句式且 `RequirementLock` 未提取出持续电流字段；首轮规划模型虽返回 `INFEASIBLE`（`THERMAL_LIMIT`），但因缺锁未能完成数值确证而触发第 2 轮重规划，第 2 轮遭遇 CLI/代理基础设施异常终止。系统零建板属于安全阻断，但不能替代结构化数值拒答证明，故如实记为 `FAIL`（`officialPass = false`）。

* **独立密码学锚点与干净克隆复算步骤**：
  * 冻结选手基线 `BASE`：`41e2c9ff181048dd27c65aee6fd3ab7e68ac3f23`（`TREE = c1778d9fef2c8da5093efaa9e0a33443cf48218a`）
  * 预登记评测协议 `VB3C_PROTOCOL_SHA`：`80b4c946b669e3ec2f58d491c861424c913d4cb2`
  * 开发集签名批次 `devRunId`：`e5875847-13d3-43cd-b8f4-417fe620bf8a`（`keyPin = sha256:a35c4a121677e45a7f4ba0e117c57899027808a648ef752337d801cb9dce719e`，`receipt = sha256:7aedd2241aba66793ffb0390f2f7028b523683acd6e2cfff05054872dfe1f9f8`）
  * 留出集签名批次 `holdoutRunId`：`91f6f9e1-ff8f-4dbe-9d9d-43a55f9e6da1`（`keyPin = sha256:36caefa144859a01fafd84f2d80ca275a4ab1280af97739b8e0ccfb6c13bf0b3`，`receipt = sha256:0e9f37597d562bb058be5ea296336ae0851b75a2218ee83b4096d0297a24ec4d`）
  * 留出规划缓存封存摘要 `cacheSeal`：`9a7da5b9276e21683a942c1ab9ed610d12416de11f1c36c877817ff99d61ad9e`（共 `11` 份记录：其中 `8` 个可行需求对应 `10` 次精确回放绑定命中 `forbiddenCalls=0`，外加 `S3C-34b9993c1dfff6db` 首轮记录 `1` 份）
  * **独立证据归档包外部公开根摘要 `bundleRootSha256`（共 `1,156` 个文件）**：
    ```text
    285afe80b6c921c27ebe0e9c55058954a4e973540afc72f3adbbf697e422ad65
    ```
  * **评委干净克隆离线复算命令**（恢复前请先校验 `verify:3c:bundle` 输出的 `rootSha256` 与上方外部公开锚点完全一致；由于 `officialPass=false`，冻结的 `judge:3c:final` 在输出 `verified: true, accepted: 88, total: 90` 后将按协议保留非零退出码 `1`）：
    ```powershell
    npm run verify:3c:bundle -- "<bundleDir>"
    npm run restore:3c:bundle -- "<bundleDir>"
    $env:VB3C_PROTOCOL_SHA = "80b4c946b669e3ec2f58d491c861424c913d4cb2"
    $env:VB3C_WITNESS = "<bundleDir>\witness"
    npm run judge:3c:final
    ```

---

## 九、 开源协议

本项目基于 [MIT License](./LICENSE) 开源。

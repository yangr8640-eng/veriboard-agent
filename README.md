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
| **核心引擎零外部依赖单元测试** | **`20 / 20`** (`node --test`) | **PASS** |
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
5. **成本快照与后续演进（Sprint 3B–3E）**：当前 `B03` 使用冻结快照 `FROZEN_SUPPLY_SNAPSHOT` 以保证跨时间确定性复现；当前 `B01` 仍以结构化契约编译与预设分区槽位为主，后续 Sprint 3B–3D 将陆续交付可组合功能块 + 证据驱动 LLM 规划器、90 场景泛化留出测试集与 5-Arm 实测消融实验。

---

## 八、 开源协议

本项目基于 [MIT License](./LICENSE) 开源。

# VeriBoard（真源造板）

> **Design. Verify. Repair. Migrate. — 让每一块电路板，都有据可验。**  
> 面向嘉立创EDA专业版（`lceda-pro` CLI `v4.1.70+`）的硬件契约驱动与双模型交叉验证自主硬件工程 AI Agent。

**核心定位**：从自然语言需求到真实 `.eprj3` 工程，从原生 `DRC=0` 的隐性硬件故障到原位手术级修复，从芯片断货跨封装替代到百片嘉立创 SMT 整单降本——**让 AI 不仅会画板，还能用确定性工程物理证据验证并修正电路板。**

> **实测亮点一句话总结**：*在传统原生 DRC 报告 `0` 错误的隐性故障板上，VeriBoard 仍精准检出了覆盖 8 大规则域的 `11` 项致命电气/布局违规，并通过 `9` 项原位事务 ECO 将其清零（`9/9` 健康器件零移动）；在供应链断货迁移任务中，100% 拦截 `3` 款物理陷阱诱饵料号，完成 `SOT-223 → SOT-23-5` 跨封装语义换料并将百片嘉立创 SMT 整单成本降低 `20.56%`。*

---

## 一、 实测核心成绩单（JLCEDA Pro `v4.1.128` 无头引擎真机闭环）

| 核心验收指标 | 实测结果 | 自动化核验状态 |
| :--- | :---: | :---: |
| **可一键复现端到端真实 EDA 基准案例** | **`3 / 3` (`B01` · `B02` · `B03`)** | **PASS** |
| **核心引擎零外部依赖单元测试** | **`12 / 12`** (`node --test`) | **PASS** |
| **`B01` 正向契约造板（10 门预检 / 需求覆盖率）** | **`10/10` 预检通过 · `20` 颗真料号 · `48×36mm` · `100%` 覆盖** | **PASS** |
| **`B02` 原生 `DRC=0` 坏板隐性故障检出** | **`11` 项致命违规（覆盖 `8` 个 VEMRE 规则域）** | **PASS** |
| **`B02` 事务级原位自愈修复与局部性保护** | **`9` 项原位 ECO · `9/9` 健康器件零移动 · 复验 `0` 违规** | **PASS** |
| **`B03` 物理陷阱诱饵替代料拒绝率** | **`3 / 3` (`100%` 拦截超压/过载/低输入耐压诱饵)** | **PASS** |
| **`B03` 跨封装语义迁移与百片 SMT 整单降本** | **`SOT-223 → SOT-23-5` (`4→5` 脚) · 降本 `20.56%` (省 `¥273.95`)** | **PASS** |
| **三大基准最终制造放行门禁** | **`format validate = PASS` · `Native DRC = 0` · `飞线 = 0` · `VEMRE = 0`** | **PASS** |

---

## 二、 系统闭环架构

VeriBoard 摒弃“单次提示词盲画”模式，以强类型 **Hardware Contract IR（`Required / Observed / Proposed` 三态硬件契约）** 为唯一语义事实源，打通正向造板、存量诊修与供应链换料三大闭环：

```mermaid
flowchart TD
    A["自然语言需求 + Datasheet 证据"] --> B["Intent Compiler (@veriboard/intent-compiler)"]
    B --> C["Hardware Contract IR<br/>Required · Observed · Proposed"]
    C --> D["G01–G10 契约级预检门禁"]
    D --> E["Circuit Synthesis 原理图分区与 PCB 约束布局布线"]
    E --> F["嘉立创EDA专业版无头引擎 (lceda-pro --headless)"]
    F --> G["Project Reader 实时回读 + EPRJ3 V3 编解码"]
    G --> H["VEMRE 12大确定性电气/物理/DFM/供应链规则引擎"]
    C --> H
    H --> I["双模型独立盲审与禁删核心 IC 安全仲裁"]
    J["Supply-Chain 语义引脚匹配 & 百片 SMT 换料费模型"] --> I
    I --> K["事务级原位 ECO 执行器 (.eprj3 目录快照与异常回滚)"]
    K --> F
    H --> L["独立回读终验门禁 (DRC=0 · 飞线=0 · VEMRE=0)"]
    L --> M["制造证据包导出 (Gerber / BOM / CPL / PNG / HTML报告)"]
```

### 四大核心工程创新

1. **三态硬件契约驱动（`Required · Observed · Proposed`）**：严格分离用户/手册要求（`Required`）、嘉立创EDA工程实时回读事实（`Observed`）与待执行变更集（`Proposed`），杜绝大模型篡改验收标准或“删芯片消报错”。
2. **VEMRE 12 大确定性硬件物理规则引擎**：覆盖原生几何 DRC 无法触及的硬件语义杀手——`E01` USB-C 双 CC 独立 `5.1kΩ` 下拉、`E02` UART 同向冲突与 `5V→3.3V` 跨压反灌、`E03` I²C 总线电容上升时间计算、`E04` 电源树压差与过载、`E05` MLCC 直流偏压降额与 LDO 热阻结温、`E06` 3D 焊盘级去耦距离（`≤3.0mm`）、`E07` MCU `BOOT0/SWCLK` 复用启动与复位滤波、`E08` 底部裸露散热焊盘（`EPAD`）电位核查、`P09` IPC-2221 内外层载流与压降、`P10` 差分阻抗与参考平面分割、`M11` 嘉立创 DFM 制程门限、`S12` 立创商城断货与扩展库换料费审计。
3. **双模型零锚定盲审与安全仲裁**：支持默认确定性物理仲裁与 `--live-llm`（`Gemini 4 Carbon` × 本地 Codex `GPT 6.3-Astra`）独立盲审，任何单模型幻觉或试图删除核心功能芯片的危险提案均被确定性安全门禁拦截并记录于 `model-disagreements.json`。
4. **语义引脚角色跨封装迁移与嘉立创 SMT 整单经济学**：按电气功能角色（`POWER_INPUT / GROUND / POWER_OUTPUT / ENABLE_ACTIVE_HIGH / NO_CONNECT`）而非物理引脚序号执行跨封装 IC 替换，结合嘉立创 SMT 基础库免换料上料费（`¥20/款` Feeder Fee）规则实现百片整单可量化降本。

---

## 三、 仓库模块清单（零第三方运行时 npm 依赖）

```text
veriboard-agent/
├── apps/
│   └── cli/                    # VeriBoard 统一 CLI (doctor / create / audit / migrate / bench)
├── packages/                   # 10 个高内聚 TypeScript 核心工作区包 (Node.js 原生直跑)
│   ├── contract-ir/            # Hardware Contract IR 三态硬件契约数据结构与证据引用模型
│   ├── jlc-adapter/            # lceda-pro CLI 跨平台安全管道、冷启动重试与用户 GUI 会话保护锁
│   ├── eprj3-codec/            # .eprj3 (.esch2 / .epcb2) V3 明文流无损解析、ticket 合并与删除记录兼容
│   ├── project-reader/         # 无头会话实时提取器 (Protel2 网表 / LCSC 属性 / 板框多边形 / 焊盘与线宽 / DRC)
│   ├── intent-compiler/        # 自然语言规格解析、数据手册契约编译、G01–G10 预检与逐脚需求覆盖率核验
│   ├── circuit-synthesis/      # 模块化原理图分区绘制、正交端口对齐、焊盘级去耦贴近与 IPC-2221 约束自动布线
│   ├── vemre/                  # VEMRE 12 大电气语义、物理互连、JLC-DFM 与供应链规则引擎及原位 ECO 综合器
│   ├── supply-chain/           # 断货跨封装语义引脚匹配器、物理诱饵过滤器与百片嘉立创 SMT 整单成本模型
│   ├── cross-verifier/         # 双模型独立盲审 (支持 --live-llm 调用 Codex gpt-6.3-astra) 与确定性安全仲裁器
│   └── eco-engine/             # .eprj3 目录级原子快照回滚、Gerber/BOM/CPL/PNG 导出与 HTML 证据/消融报告生成器
└── benchmarks/                 # 3 大可一键复现竞赛基准测试套件 (+ B04 Roadmap 规划说明)
    ├── B01-synthesis/          # 案例 1：从自然语言与手册正向合成 USB-C 智能温湿度传感与串口遥测节点板
    ├── B02-silent-fault/       # 案例 2：原生 DRC=0 隐性故障板 (11 项硬伤) 自主检出与原位最小侵入自愈修复
    └── B03-supply-eco/         # 案例 3：缺货 LDO 跨封装语义换料 (SOT-223→SOT-23-5) 与基础库合并整单降本 ECO
```

---

## 四、 环境要求与一键复现指南

### 1. 环境要求
* **操作系统**：Windows 10/11、macOS 或 Linux
* **嘉立创EDA专业版桌面客户端**：`v4.1.70` 及以上（实测版本 `JLCEDA Pro 4.1.128`），并在客户端设置中切换至 **半离线模式（`HALF_OFFLINE`）**（工程以本地 `.eprj3` 明文目录存储，同时支持嘉立创在线系统元件库检索）。
* **Node.js**：`v22.6.0` 及以上（实测 `v24.22.1`，原生直接运行 `.ts`，**零第三方 npm 依赖，克隆即跑，无需编译构建**）。

### 2. 三种评审验证模式

| 验证模式 | 运行命令 | 外部依赖说明 |
| :--- | :--- | :--- |
| **1. 环境与单元测试快速核验** | `npm run doctor` & `npm test` | 仅需本地 Node.js 与 `lceda-pro` 客户端；1 秒内完成 12 项契约/编解码/物理规则单测 |
| **2. 默认确定性全量基准复现（推荐评委首选）** | `npm run bench:all` | **无需任何外部大模型 API Key**；真实驱动无头嘉立创EDA依次跑通 `B01 → B02 → B03` 并导出全部 `.eprj3` 与制造证据包 |
| **3. 实时双模型盲审模式（可选扩展）** | `node apps/cli/src/index.ts bench all --live-llm` | 需本机已配置 Codex CLI (`gpt-6.3-astra`)，实时执行零锚定双模型盲审并输出分歧仲裁记录 |

### 3. 完整常用命令与预期结果

```bash
# 1. 环境自检（自动探测本地 lceda-pro 客户端路径、桥接端口与 HALF_OFFLINE 模式；安全保护用户已打开的桌面窗口）
npm run doctor

# 2. 运行全部 12 项核心单元测试（预期：12 pass / 0 fail）
npm test

# 3. 单独运行三大可复现基准案例（每次运行均在真实无头嘉立创EDA中生成 .eprj3 并导出 Gerber/BOM/CPL/PNG/HTML 报告）
npm run bench:b01   # B01 正向契约造板 -> evidence-pack/B01-synthesis/verification-report.html
npm run bench:b02   # B02 隐性坏板自愈 -> evidence-pack/B02-silent-fault/verification-report.html
npm run bench:b03   # B03 断货跨封装降本 -> evidence-pack/B03-supply-eco/verification-report.html

# 4. 一键连续运行 B01 + B02 + B03 全量回归并生成三方案对比总览报告
npm run bench:all   # 总览报告 -> evidence-pack/benchmark-suite-report.html

# 5. CLI 通用工程入口：自定义自然语言规格正向造板 / 对任意存量 .eprj3 工程执行审计
npm run create -- --spec "设计一块 ≤50×40mm 双层 USB-C 5V 受电 STM32G030 + SHT40 温湿度串口监测节点板"
node apps/cli/src/index.ts audit --project "path/to/MyBoard.eprj3"
```

> **自定义客户端路径**：若 `lceda-pro` 安装在非标准目录，可通过环境变量 `LCEDA_PRO_BIN` 或 `--bin "<path/to/lceda-pro>"` 指定。  
> **成本核算说明**：`B03` 使用仓库内冻结的百片嘉立创 SMT 与立创商城快照（`FROZEN_SUPPLY_SNAPSHOT`）以确保跨时间、跨机器 100% 确定性复现。当前交付可执行范围为 `B01`–`B03`（`B04` 四层混合信号板为后续 Roadmap）。

---

## 五、 三大案例详细预期结果与目标验收表（Target Acceptance Matrix）

| 基准 / 维度 | 硬性目标指标 | 实测验收结果 | 自动化核验手段与产物路径 | 状态 |
| :--- | :---: | :---: | :--- | :---: |
| **`B01` 契约级预检** | 落笔前 `10/10` 门禁通过 | **`10 / 10 PASS`** | `preflight-gates.json` (`G01`–`G10`) | **PASS** |
| **`B01` 板框与需求覆盖率** | `≤50×40mm` · 需求覆盖 `100%` | **`48×36mm` · `8/8 (100%)` 逐脚吻合** | Layer 11 多边形实测回读 + `requirement-traceability.json` | **PASS** |
| **`B01` 物理与电气洁净度** | `DRC=0` · `飞线=0` · `VEMRE=0` | **`0` / `0` / `0`** (`20` 颗真实立创料号) | 独立无头会话 `extractLiveProjectContract` + `VEMRE` | **PASS** |
| **`B02` 隐性硬伤检出能力** | 原生 `DRC=0` 下检出全部预置故障类 | **原生 `DRC=0` 下检出 `8` 域 `11` 项违规** | `E01, E02, E03, E05, E06, E07, E08, P09` 确定性检出 | **PASS** |
| **`B02` 原位最小侵入自愈** | 健康器件零移动 · 修复后全清零 | **`9` 项 ECO · `9/9` 零移动 · `DRC=0, VEMRE=0`** | 目录级 `.eprj3` 事务快照 + 修复前后坐标核对 | **PASS** |
| **`B03` 物理诱饵替代料拦截** | 不兼容诱饵拒绝率 `100%` | **`3 / 3 (100%)` 拦截** | 拦截 `5.0V` 超压 (`C28191`)、`200mA` 过载 (`C5446`)、`3.6V` 低耐压诱饵 | **PASS** |
| **`B03` 跨封装语义引脚重映射** | 异构封装自动重映射且零飞线 | **`SOT-223 (4脚) → SOT-23-5 (5脚)` 一次布通** | `AMS1117-3.3 → ME6211C33M5G-N (C82942)` 含 `CE` 使能合成与 `NC` 隔离 | **PASS** |
| **`B03` 百片整单降本与局部性** | 成本降幅 `≥15%` · 缺料清零 · 零误移 | **降本 `20.56%` (`¥1332.15 → ¥1058.20`) · `8/8` 零移动** | 换料上料费 `¥200 → ¥80` (`-60%`) · 缺料 `1 → 0` (`bom-cost-comparison.json`) | **PASS** |
| **`.eprj3` V3 格式与打样包** | `format validate` 零错 + 制造文件齐全 | **`100% PASS` · Gerber/BOM/CPL/PNG 齐备** | `lceda-pro format validate` + `PCB_ManufactureData` 实测导出 | **PASS** |

---

## 六、 三方案能力边界与实测对照矩阵

| 评估维度 | Baseline A：仅嘉立创原生 ERC / DRC | Baseline B：单模型无契约直生 | VeriBoard（契约 IR + VEMRE + 双模型盲审仲裁） |
| :--- | :--- | :--- | :--- |
| **设计前需求与手册参数预检** | 不支持设计前预检（仅绘图后查连通与几何间距） | 无强类型契约预检门禁（依赖单次提示词稳定性） | **实测 `10/10` 门契约预检通过后再调用 EDA 绘图 API** |
| **`B02` 隐性硬件故障发现** | **实测原生 ERC/DRC 报错 `0` 项**（电气语义与热/降额不在几何 DRC 域内） | 存在单模型锚定与数值核算盲区（需确定性物理引擎兜底） | **实测检出 `11` 项违规（覆盖 `8` 个 VEMRE 规则域）** |
| **事务级原位自愈与核心器件保护** | 不属于原生 DRC 能力范畴 | 无 `.eprj3` 目录级快照回滚与禁删核心 IC 安全门禁 | **实测 `9` 项原位 ECO 清零违规，`9/9` 健康器件零移动** |
| **`B03` 替代料物理校验与跨封装映射** | 不属于原生 DRC 能力范畴（不校验电压/电流/压差诱饵） | 无 8 条语义引脚角色映射不变量（易按引脚号 `1→1` 机械错接） | **实测 `3/3 (100%)` 拦截诱饵，完成 `SOT-223 → SOT-23-5` 语义迁移** |
| **百片嘉立创 SMT 整单换料费优化** | 无基础库/扩展库换料上料费（Feeder Fee）模型 | 无冻结整单报价核算与阻容耐压/介质等价合并引擎 | **实测百片整单降本 `20.56%`（换料费 `¥200 → ¥80`），`8/8` 无关器件零移动** |

---

## 七、 开源协议

本项目基于 [MIT License](./LICENSE) 开源。

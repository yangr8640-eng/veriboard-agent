# VeriBoard（真源造板）

> **Design. Verify. Repair. — 让每一块电路板，都有据可验。**  
> 基于硬件契约（Hardware Contract IR）与双模型交叉验证（Blind Dual-Model Cross-Verification）的嘉立创EDA专业版自主硬件工程智能体。

---

## 项目定位

**VeriBoard（真源造板）** 面向嘉立创《AI驱动硬件开发工具生态热身赛》（**AI Agent 赛道**）构建，深度集成 **嘉立创EDA专业版命令行客户端（`lceda-pro` CLI v4.1.70+）**、扩展 API 与 **`.eprj3` 明文工程规范**。

不同于依赖单次提示词“盲画”原理图与 PCB 的传统生成式脚本，VeriBoard 以强类型 **Hardware Contract IR（`Required / Observed / Proposed` 三态硬件契约）** 为唯一语义事实源，融合 **双模型独立盲审** 与 **VEMRE（12 大硬件电气语义及嘉立创 DFM/供应链规则引擎）**，在同一微内核下统一支持两大核心工程工作流：

1. **正向受控造板（From-Spec / Datasheet Synthesis）**：自然语言需求 + 芯片数据手册（Datasheet）→ 带页码证据链的硬件契约 → 立创商城真实器件绑定 → 原理图综合与 ERC 清零 → 约束驱动 PCB 摆位/扇出/自动布线与 DRC 清零 → 生产制造证据包导出。
2. **存量工程诊修与改版（Autonomous Diagnosis, ECO & Self-Healing）**：读取既有 `.eprj3` 工程 → 检出原生 `DRC=0` 无法发现的隐性致命电气缺陷（如 USB-C 漏接双路独立 5.1kΩ CC 下拉、UART 同向冲突、I²C 上升时间超标、LDO 偏压降额失稳、去耦回路过长等）及缺货换料需求 → 事务级最小侵入修复（支持工程快照与 CommandGroup 自动回滚）→ 交付修复前后差异报告与打样文件。

---

## 仓库结构

```text
veriboard-agent/
├── apps/
│   ├── cli/                # VeriBoard CLI 主入口 (doctor / create / audit / repair / eco / bench)
│   └── workbench/          # 可视化契约审查、ECO 差异对比与制造证据报告面板 (规划中)
├── packages/
│   ├── contract-ir/        # Hardware Contract IR (Required / Observed / Proposed 核心契约模型)
│   ├── jlc-adapter/        # lceda-pro CLI 跨平台进程桥接、会话生命周期与同步栅栏适配器
│   ├── eprj3-codec/        # .eprj3 (.esch2 / .epcb2) 日志流无损解析、补丁生成与 format validate 门禁
│   ├── vemre/              # VEMRE 12 大硬件电气语义、物理互连、JLC-DFM 与 BOM 供应链规则引擎
│   ├── cross-verifier/     # 双模型独立盲审与证据仲裁引擎
│   └── eco-engine/         # 最小工程变更集 (ECO) 编译器、电路综合与事务回滚调度器
└── benchmarks/             # 4 大可一键复现竞赛测试案例与自动验收套件
    ├── B01-synthesis/      # 从零合成 USB-C 智能环境监测板 (STM32G0 + SHT40 + LDO)
    ├── B02-silent-fault/   # 原生 DRC=0 隐性故障板 (8 处电气/物理硬伤) 自主检出与自愈修复
    ├── B03-supply-eco/     # 供应链断货跨封装迁移与嘉立创 SMT 整单降本 ECO
    └── B04-mixed-signal/   # 四层混合信号 MCU 数据采集系统 (90Ω USB 差分 + 16-bit SPI ADC)
```

---

## 环境要求与快速开始

### 1. 环境依赖
* **操作系统**：Windows 10/11、macOS 或 Linux
* **嘉立创EDA专业版桌面客户端**：`v4.1.70` 及以上（实测推荐 `v4.1.126+`），并切换至 **半离线模式（`HALF_OFFLINE`）** 以启用本地 `.eprj3` 工程目录及立创商城在线器件库
* **Node.js**：`v22.6.0` 及以上（推荐 `v24+`，支持原生 TypeScript 直接运行）

### 2. 环境自检与一键运行 Benchmark B02

```bash
# 1. 自动探测本地 lceda-pro 客户端、桥接状态与半离线模式 (HALF_OFFLINE)
npm run doctor

# 2. 运行全部核心单元测试 (Contract IR / .eprj3 V3 编解码 / VEMRE 12大物理规则 / 仲裁与回滚)
npm test

# 3. 在无头嘉立创EDA专业版中一键运行 Benchmark B02 (DRC=0 隐性坏板自主诊断与原地最小侵入修复)
npm run bench:b02

# 4. 对任意既有 .eprj3 工程执行硬件语义与 JLC-DFM 审计（可选 --live-llm 启用实时双模型盲审）
node apps/cli/src/index.ts audit --project "path/to/MyBoard.eprj3"
```

若客户端安装在自定义路径，可通过环境变量 `LCEDA_PRO_BIN` 或 `--bin` 参数指定：

```bash
node apps/cli/src/index.ts doctor --bin "C:/Program Files/LCEDA-Pro/lceda-pro.exe"
```

---

## 目标验收表（Target Acceptance Matrix）

| 验收维度 | 硬性目标指标 | 自动化核验手段 |
| :--- | :---: | :--- |
| **可复现 Benchmark 数量** | `4` 个（超额满足赛事 `≥3` 要求） | `benchmarks/B01..B04` 自动化回归脚本 |
| **`.eprj3` 工程格式校验** | `100%` 通过（`0 ERROR`） | `lceda-pro format validate --file <path>` |
| **原理图 ERC / DRC 错误** | `0` Fatal / `0` Error | `eda.sch_Drc.check(true, false, true)` |
| **PCB DRC 错误与未布通飞线** | `0` Error / `0` Ratlines | `eda.pcb_Drc.checkDetailed()` + `getRatlines()` |
| **原理图 - PCB 网表一致率** | `100%` | Protel2 网表与 PCB `PAD_NET` 双向比对 |
| **VEMRE P0 电气语义违规** | `0` | VEMRE `E01-E08` / `P09-P10` / `M11` 确定性断言 |
| **生产制造交付包完整性** | Gerber + BOM + CPL + 3D + 证据报告齐全 | `PCB_ManufactureData` 导出产物非空与坐标核验 |

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。

# VeriBoard Championship Benchmark Suite

本目录包含 **3 个已在真实无头嘉立创EDA专业版中端到端实测跑通、可一键复现的核心基准测试案例**（满足赛事“至少 3 个可运行测试案例”的硬性要求），以及 1 个后续路线图规划方向：

## 已交付可执行基准案例（`npm run bench:all` 一键全量复现）

1. **[`B01-synthesis`](./B01-synthesis/README.md)**（`npm run bench:b01`）：从自然语言需求与数据手册证据正向生成 **USB-C 智能温湿度传感与串口遥测节点板**（20 颗真实立创商城器件、`STM32G030 + CH340N + SHT40 + AMS1117-3.3 + SWD + 状态 LED`，双层 `48×36mm ≤ 50×40mm`，10/10 契约预检、100% 需求覆盖率、`DRC=0`、`Ratlines=0`、`VEMRE=0`）。
2. **[`B02-silent-fault`](./B02-silent-fault/README.md)**（`npm run bench:b02`）：原生 `DRC=0` 的隐性故障板（覆盖 8 大规则域 11 项致命电气/热/布局缺陷）自主诊断、事务快照保护与 9 项原位最小侵入 ECO 自愈修复（`9/9` 健康器件零移动，修复后 `DRC=0`、`Ratlines=0`、`VEMRE=0`）。
3. **[`B03-supply-eco`](./B03-supply-eco/README.md)**（`npm run bench:b03`）：100 片量产冻结报价快照下的缺货 LDO（`AMS1117-3.3` `SOT-223`）跨封装语义迁移（`ME6211C33M5G-N` `SOT-23-5`，`3/3` 物理诱饵 100% 拒绝）与 5 类扩展库阻容合并至嘉立创基础库整单降本 ECO（整单成本下降 `20.56%`，`8/8` 无关核心器件零移动）。

## 后续扩展规划（Roadmap）

* **`B04-mixed-signal`（规划中，未绑定 CLI 命令）**：四层混合信号 MCU 数据采集板（90Ω USB 差分对阻抗控制、16-bit SPI ADC 与内层连续地参考平面回流校核）。

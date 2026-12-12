# Benchmark B01: 正向契约受控造板（From-Spec & Datasheet Contract Synthesis）

## 场景定义
输入自然语言硬件规格书与芯片数据手册（Datasheet）约束，从空白工程正向生成一块 **`≤50×40mm`（实测 `48×36mm`）双层 1oz USB-C 智能温湿度传感与串口遥测节点电路板**：

* **电源与接口域**：`TYPE-C-31-M-12` (`C165948`) + 双 CC 独立 `5.1kΩ` (`C23186`) + `AMS1117-3.3` (`C2891839`) + 输入/输出 `10µF 25V X5R` (`C2980800`，偏压降额有效容值 `5.5µF ≥ 4.7µF`)
* **USB-UART 遥测桥**：`CH340N` (`C2977777`) 3.3V 同域供电模式（`VCC = V3 = 3V3`，杜绝 `5V → 3.3V` 反灌）+ `100nF` 贴近去耦
* **MCU 最小系统与调试交互**：`STM32G030F6P6TR` (`C529330`) + `VDDA` `100nF` 贴近去耦 (`≤2.5mm`) + `NRST` `100nF` 抗干扰滤波 + `PA14-BOOT0 / SWCLK` `10kΩ` 复用下拉 + `1x4P 2.54mm` SWD 烧录排针 (`C2691448`) + `PA0` 状态指示灯 `LED1` (`C72043`) 与 `1kΩ` 限流电阻 (`C21190`)
* **高精度环境传感**：`SHT40-AD1B-R2` (`C2909890`，底部 `EP` 接地) + `400kHz` I²C 双路 `1.5kΩ` (`C22843`) 上拉电阻 (`t_r ≈ 153ns ≤ 300ns`)

## 一键复现命令

```bash
npm run bench:b01
```

## 硬性验收门禁
1. **10 门契约预检 (`G01`–`G10`)**：在调用任何嘉立创EDA画图 API 前 `100% PASS`；
2. **`.eprj3` 格式校验**：`lceda-pro format validate` 全部 `.esch2` / `.epcb2` 通过；
3. **独立会话闭环回读**：`需求覆盖率 = 100% (8/8)`、实测板框 `48.0×36.0mm ≤ 50×40mm`、`Native SCH DRC = 0`、`Native PCB DRC = 0`、`Ratlines = 0`、`VEMRE P0/P1 = 0`；
4. **制造证据包**：导出真实 `BOM.csv`、`PickAndPlace.csv`、`Gerber.zip`、原理图/PCB 快照与带需求追溯矩阵的 `verification-report.html`。

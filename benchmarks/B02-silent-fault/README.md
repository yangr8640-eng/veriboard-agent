# Benchmark B02：`DRC=0` 隐性故障板自主救援（Silent Electrical Fault Rescue）

> **核心命题**：在真实硬件研发中，**嘉立创EDA原生 `ERC/DRC = 0 Errors` 并不等于电路板可以正常工作**。本测试案例在无头（Headless）嘉立创EDA专业版（`HALF_OFFLINE` 模式）中从零构建一块使用真实立创商城编号（LCSC `Cxxxxxx`）的完整 `.eprj3` 工程，预置 **8 处致命电气语义与物理布局硬伤**（原生 DRC 无法检出或放行），验证 VeriBoard 从 **实时提取 → VEMRE 物理规则诊断 → 双模型盲审仲裁 → 工程快照与最小侵入 ECO 修复 → 制造交付证据包导出** 的全自主闭环能力。

---

## 一键复现命令

```bash
# 标准确定性 + 双模型仲裁闭环复现
npm run bench:b02

# 可选：实时调用本地 Codex GPT 6.3-Astra 执行在线盲审仲裁
node apps/cli/src/index.ts bench B02 --live-llm --json
```

---

## 板卡硬件拓扑与真实立创商城 BOM

| 位号 | 器件型号 (MPN) | 立创商城编号 | 功能角色 |
| :--- | :--- | :---: | :--- |
| `USB1` | `TYPE-C-31-M-12` | `C165948` | 16Pin USB Type-C 受电与通信母座 |
| `U1` | `AMS1117-3.3` | `C2891839` | 5V 转 3.3V LDO 线性稳压器 |
| `U2` | `STM32G030F6P6TR` | `C529330` | Arm Cortex-M0+ 主控 MCU (TSSOP-20) |
| `U3` | `CH340N` | `C2977777` | USB 转 UART 串口桥接芯片 (SOP-8) |
| `U4` | `SHT40-AD1B-R2` | `C2909890` | 高精度 I²C 温湿度传感器 (DFN-4+EP) |
| `R1` / `R2` | `0603WAF5101T5E` | `C23186` | 5.1kΩ 1% USB-C CC1/CC2 独立 Rd 下拉电阻 |
| `R3` / `R4` | `0603WAF1002T5E` → `0603WAF1501T5E` | `C25804` → `C22843` | I²C 400kHz 总线上拉电阻（10kΩ 修复为 1.5kΩ） |
| `C1` / `C3` | `CC0603KRX7R9BB104` → `CL21A106KAYNNNE` | `C14663` → `C2980800` | LDO 输入/输出稳压电容（输出 100nF 升级为 10µF 25V X5R） |
| `C2` / `C4` / `C5` | `CC0603KRX7R9BB104` | `C14663` | 100nF 50V X7R 芯片高频去耦电容 |

---

## 预置的 8 处“原生 DRC=0 隐性杀手”与自主修复对照表

| # | VEMRE 规则 | 注入的隐性硬件故障（原生 DRC 均报 0 错误） | 真实上电后果 | VeriBoard 自主 ECO 修复动作 |
| :---: | :--- | :--- | :--- | :--- |
| 1 | `E01_USBC_CC` | `USB1.B5 (CC2)` 漏接独立 `5.1kΩ` Rd 下拉电阻 | C-to-C 线缆反插一面 100% 不供电（0V） | 新增 `R2` (`5.1kΩ`, `C23186`) 独立下拉 `USB_CC2` 至 `GND` |
| 2 | `E02_UART_IO` (冲突) | `CH340N.TXD` 与 `STM32.USART2_TX` 同向直连 | 双推挽输出顶牛短路，串口无法通信 | 重映射交叉互联 `TXD → RX`、`RXD → TX` |
| 3 | `E02_UART_IO` (超压) | `CH340N` 接 `5V VBUS` 供电直接驱动 `3.3V` 耐压引脚 | `5V` 高电平经 IO 保护二极管向 `3.3V` 轨反灌超压 | 将 `CH340N` (`VCC` & `V3`) 切换至 `3.3V` 原生逻辑供电域 |
| 4 | `E03_I2C_PULLUP` | `400kHz` I²C (`120pF`) 使用 `10kΩ` 上拉 ($t_r \approx 1017\text{ns}$) | 上升沿严重超时 (>300ns)，高速通信丢包锁死 | 将 `R3`/`R4` 替换为 `1.5kΩ` (`C22843`, $t_r \approx 152\text{ns}$) |
| 5 | `E05_LDO_STABILITY` | `AMS1117-3.3` 输出端仅放一颗 `100nF` ($C_{\mathrm{eff}} = 0.07\mu\text{F}$) | 低于环路稳定下限 $4.7\mu\text{F}$，输出电源自激振荡 | 将输出电容 `C1` 升级为 `10µF 25V X5R` (`C2980800`, $C_{\mathrm{eff}} = 5.5\mu\text{F}$) |
| 6 | `E06_DECOUPLING_3D` | MCU `VDDA` 去耦电容 `C2` 被摆在板角（距焊盘 `>18mm`） | 引线寄生电感过大，高频去耦完全失效 | 将 `C2` 移动贴近至 `U2.VDDA` 焊盘 `≤2.2mm` 并局部重布线 |
| 7 | `E07_MCU_MINSYS` | `STM32G030` `BOOT0` (Pin 19) 误接 `3V3` 高电平 | 上电死锁在系统 ROM Bootloader，不运行用户程序 | 将 `U2.BOOT0` 网络重绑定至 `GND` |
| 8 | `E08` & `P09` | `SHT40` 散热底盘 `EP` 误接 `3V3`；`VBUS` 主干仅 `5.5mil` 线宽 | 传感器热焊盘电位异常；`850mA` 峰值下 `VBUS` 载流压降超限 | 将 `U4.EP` 改接 `GND`；在事务组内将电源主干加宽至 `18~22mil` |

---

## 交付证据包输出（`evidence-pack/B02-silent-fault/`）

每次运行自动生成完整可核验制造证据包：
* `verification-report.html` — 可视化修复前后 DRC/VEMRE 对比、ECO 清单与原理图/PCB 实渲染图
* `drc-before-after.json` — 修复前后原生 DRC、飞线与 VEMRE 违规量化指标
* `semantic-violations.json` & `eco-diff.json` — 完整故障证据链与可逆 ECO 操作记录
* `manufacturing/BOM.csv`、`PickAndPlace.csv`、`Gerber.zip` — 可直接下单嘉立创打样/SMT 的生产文件
* `screenshots/schematic-before.png`、`pcb-before.png`、`schematic.png`、`pcb.png` — 修复前后无头渲染对比图

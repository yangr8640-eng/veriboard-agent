# VeriBoard Championship Benchmark Suite

本目录包含 4 个递进式可一键复现竞赛基准测试（超额覆盖赛事“至少 3 个可运行测试案例”的硬性要求）：

1. **`B01-synthesis`**：从自然语言与数据手册正向生成 **USB-C 智能环境监测板**（STM32G0 + SHT40 + 3.3V LDO，双层 `≤50×40mm`）。
2. **`B02-silent-fault`**：原生 `DRC=0` 的隐性故障板（预置 8 处致命电气/布局缺陷）自主诊断、根因定位与最小侵入修复。
3. **`B03-supply-eco`**：100 片量产场景下的缺货 LDO 跨封装迁移、引脚重映射与立创 SMT 基础库整单降本 ECO。
4. **`B04-mixed-signal`**：四层混合信号 MCU 数据采集板（90Ω USB 差分对、16-bit SPI ADC、连续地参考平面回流校核）。

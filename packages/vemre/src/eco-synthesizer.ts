/**
 * @veriboard/vemre/eco-synthesizer
 * Converts confirmed VEMRE hardware violations into minimal, reversible EcoOperations.
 */

import type {
  EcoOperation,
  HardwareContractDocument,
  RuleViolation,
} from "../../contract-ir/src/index.ts";
import { computeRequiredWidthMilForCurrentMa } from "./rules/physical-dfm-supply.ts";

export function synthesizeRepairEcoPlan(
  contract: HardwareContractDocument,
  violations: RuleViolation[]
): EcoOperation[] {
  const ops: EcoOperation[] = [];
  let seq = 1;

  for (const v of violations) {
    const nextId = () => `ECO-${String(seq++).padStart(3, "0")}`;

    switch (v.rule) {
      case "E01_USBC_CC": {
        const usbDes = v.affectedDesignators[0] ?? "USB1";
        const isCc2 = v.id.includes("CC2") || v.title.includes("CC2");
        const ccPin = isCc2 ? "B5" : "A5";
        const ccNet = isCc2 ? "USB_CC2" : "USB_CC1";
        ops.push({
          opId: nextId(),
          kind: "ADD_COMPONENT",
          rationale: `为 ${usbDes}.${ccPin} 补充独立 5.1kΩ (C23186) Rd 下拉电阻至 GND，满足 USB-C Sink 双面盲插受电规范`,
          addressesViolationIds: [v.id],
          targetRef: `R_${isCc2 ? "CC2" : "CC1"}`,
          payload: {
            role: "resistor",
            mpn: "0603WAF5101T5E",
            lcsc: "C23186",
            value: "5.1kΩ",
            usbDesignator: usbDes,
            usbPinNumber: ccPin,
            netA: ccNet,
            netB: "GND",
          },
          reversible: true,
        });
        break;
      }

      case "E02_UART_IO": {
        if (v.id.includes("CONTENTION")) {
          ops.push({
            opId: nextId(),
            kind: "REWIRE_NET",
            rationale: `消除 UART 同向推挽驱动冲突 (${v.affectedNets.join(", ")})，恢复 TXD → RXD 交叉互联`,
            addressesViolationIds: [v.id],
            targetRef: v.affectedDesignators.join("<->"),
            payload: {
              action: "SWAP_UART_TX_RX",
              nets: v.affectedNets,
              designators: v.affectedDesignators,
            },
            reversible: true,
          });
        } else if (v.id.includes("OVERVOLT")) {
          ops.push({
            opId: nextId(),
            kind: "REWIRE_NET",
            rationale: `消除 5V → 3.3V 跨电压域超压灌流，将接口芯片供电切换至 3.3V 逻辑域`,
            addressesViolationIds: [v.id],
            targetRef: v.affectedDesignators[0] ?? "U_UART",
            payload: {
              action: "ALIGN_UART_VOLTAGE_DOMAIN_3V3",
              designators: v.affectedDesignators,
            },
            reversible: true,
          });
        }
        break;
      }

      case "E03_I2C_PULLUP": {
        const net = v.affectedNets[0] ?? "I2C_LINE";
        if (v.affectedDesignators.length > 0) {
          for (const rDes of v.affectedDesignators) {
            ops.push({
              opId: nextId(),
              kind: "REPLACE_COMPONENT",
              rationale: `将 I²C 总线 '${net}' 过大的上拉电阻 ${rDes} 替换为 1.5kΩ (C22843)，确保 400kHz 上升时间 t_r ≤ 300ns`,
              addressesViolationIds: [v.id],
              targetRef: rDes,
              payload: {
                newMpn: "0603WAF1501T5E",
                newLcsc: "C22843",
                newValue: "1.5kΩ",
                resistanceOhms: 1500,
              },
              reversible: true,
            });
          }
        } else {
          ops.push({
            opId: nextId(),
            kind: "ADD_COMPONENT",
            rationale: `为缺失上拉的 I²C 网络 '${net}' 添加 1.5kΩ (C22843) 上拉电阻至 3V3`,
            addressesViolationIds: [v.id],
            targetRef: `R_PU_${net}`,
            payload: {
              role: "resistor",
              mpn: "0603WAF1501T5E",
              lcsc: "C22843",
              value: "1.5kΩ",
              netA: net,
              netB: "3V3",
            },
            reversible: true,
          });
        }
        break;
      }

      case "E05_LDO_STABILITY": {
        const ldoDes = v.affectedDesignators[0] ?? "U_LDO";
        const outNet = v.affectedNets[0] ?? "3V3";
        const existingCap = v.affectedDesignators.find((d) => d.startsWith("C"));
        if (existingCap) {
          ops.push({
            opId: nextId(),
            kind: "REPLACE_COMPONENT",
            rationale: `将 ${ldoDes} 输出端容值不足的 ${existingCap} 升级为 10µF 25V X5R (C2980800)，保证偏压降额后有效容值 ≥ 5.5µF`,
            addressesViolationIds: [v.id],
            targetRef: existingCap,
            payload: {
              newMpn: "CL21A106KAYNNNE",
              newLcsc: "C2980800",
              newValue: "10uF 25V X5R",
              nominalUf: 10,
              netA: outNet,
              netB: "GND",
            },
            reversible: true,
          });
        } else {
          ops.push({
            opId: nextId(),
            kind: "ADD_COMPONENT",
            rationale: `为 ${ldoDes} 输出轨 '${outNet}' 增加 10µF 25V X5R 稳压电容 (C2980800)`,
            addressesViolationIds: [v.id],
            targetRef: "C_LDO_OUT",
            payload: {
              role: "capacitor",
              mpn: "CL21A106KAYNNNE",
              lcsc: "C2980800",
              value: "10uF 25V X5R",
              netA: outNet,
              netB: "GND",
            },
            reversible: true,
          });
        }
        break;
      }

      case "E06_DECOUPLING_3D": {
        const icDes = v.affectedDesignators[0];
        const railNet = v.affectedNets[0];
        const e05TargetCaps = new Set(
          violations
            .filter((ov) => ov.rule === "E05_LDO_STABILITY")
            .map((ov) => ov.affectedDesignators.find((d) => d.startsWith("C")))
            .filter((d): d is string => Boolean(d))
        );

        let chosenCapDes = v.affectedDesignators[1];
        if (icDes && railNet) {
          const otherIcs = contract.components.filter(
            (c) =>
              c.designator !== icDes &&
              (c.role === "mcu" || c.role === "sensor" || c.role === "usb_uart_bridge")
          );
          const candidateCaps = contract.components.filter((c) => {
            if (c.role !== "capacitor" || e05TargetCaps.has(c.designator)) return false;
            if ((c.capacitorSpec?.nominalUf ?? 0.1) > 2.2) return false;
            const n0 = c.pins[0]?.connectedNet.observed?.trim() ?? "";
            const n1 = c.pins[1]?.connectedNet.observed?.trim() ?? "";
            const onRail =
              (n0 === railNet && /^GND|VSS/i.test(n1)) ||
              (n1 === railNet && /^GND|VSS/i.test(n0));
            if (!onRail) return false;

            // Do not steal a decoupling cap already anchored <=3.0mm to another IC!
            const capPad =
              c.pcbPlacement?.pads.find((p) => p.netName === railNet) ?? c.pcbPlacement?.pads[0];
            if (!capPad) return true;
            const anchoredElsewhere = otherIcs.some((oic) =>
              (oic.pcbPlacement?.pads ?? []).some((opad) => {
                if (opad.netName !== railNet) return false;
                return Math.hypot(capPad.xMil - opad.xMil, capPad.yMil - opad.yMil) * 0.0254 <= 3.0;
              })
            );
            return !anchoredElsewhere;
          });
          if (candidateCaps[0]) {
            chosenCapDes = candidateCaps[0].designator;
          }
        }

        if (icDes && chosenCapDes) {
          const ic = contract.components.find((c) => c.designator === icDes);
          const targetPad = ic?.pcbPlacement?.pads.find((p) =>
            v.affectedNets.includes(p.netName)
          );
          ops.push({
            opId: nextId(),
            kind: "MOVE_PCB_COMPONENT",
            rationale: `将远离电源脚的孤立去耦电容 ${chosenCapDes} 贴近移动至 ${icDes} 供电焊盘 ≤2.2mm 范围内（不挪用其他芯片已就位去耦电容），最小化高频去耦回路电感`,
            addressesViolationIds: [v.id],
            targetRef: chosenCapDes,
            payload: {
              anchorComponent: icDes,
              targetXMil: (targetPad?.xMil ?? ic?.pcbPlacement?.xMil ?? 500) - 55,
              targetYMil: targetPad?.yMil ?? ic?.pcbPlacement?.yMil ?? 500,
            },
            reversible: true,
          });
        }
        break;
      }

      case "E07_MCU_MINSYS": {
        const mcuDes = v.affectedDesignators[0] ?? "U_MCU";
        ops.push({
          opId: nextId(),
          kind: "REWIRE_NET",
          rationale: `将 ${mcuDes} BOOT0 启动配置网络修正为下拉接 GND，确保上电从主 Flash 正常执行`,
          addressesViolationIds: [v.id],
          targetRef: `${mcuDes}.BOOT0`,
          payload: {
            action: "TIE_BOOT0_TO_GND",
            designator: mcuDes,
            targetNet: "GND",
          },
          reversible: true,
        });
        break;
      }

      case "E08_PIN_PAD_MAP": {
        const des = v.affectedDesignators[0] ?? "U_IC";
        ops.push({
          opId: nextId(),
          kind: "REWIRE_NET",
          rationale: `将 ${des} 底部裸露散热焊盘 (EP/EPAD) 绑定至 GND 参考地`,
          addressesViolationIds: [v.id],
          targetRef: `${des}.EP`,
          payload: {
            action: "TIE_EPAD_TO_GND",
            designator: des,
            targetNet: "GND",
          },
          reversible: true,
        });
        break;
      }

      case "P09_CURRENT_CAPACITY":
      case "M11_JLC_DFM": {
        const net = v.affectedNets[0];
        if (net) {
          const rail = contract.powerRails.find((r) => r.netName === net);
          const reqMil = rail
            ? Math.max(
                computeRequiredWidthMilForCurrentMa(
                  rail.maxPeakCurrentMa,
                  contract.boardConstraints.copperWeightOz,
                  10
                ),
                20
              )
            : 12;
          ops.push({
            opId: nextId(),
            kind: "UPDATE_TRACE_WIDTH",
            rationale: `将电源网络 '${net}' 瓶颈走线加宽至 ${reqMil}mil，满足安全载流、压降与嘉立创制程裕量`,
            addressesViolationIds: [v.id],
            targetRef: net,
            payload: {
              netName: net,
              newWidthMil: reqMil,
            },
            reversible: true,
          });
        }
        break;
      }

      default:
        break;
    }
  }

  return ops;
}

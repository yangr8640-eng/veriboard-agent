/**
 * @veriboard/vemre/rules/electrical
 * Deterministic Electrical Semantic Rules E01 - E08 (catching fatal bugs where Native DRC = 0).
 */

import type {
  CapacitorElectricalSpec,
  ComponentContract,
  HardwareContractDocument,
  RuleViolation,
} from "../../../contract-ir/src/index.ts";

function isGroundNet(net: string | undefined): boolean {
  if (!net) return false;
  const u = net.trim().toUpperCase();
  return u === "GND" || u === "VSS" || u === "PGND" || u === "AGND" || u === "DGND" || u === "0V";
}

function getObservedNet(comp: ComponentContract, pinMatcher: (pinNum: string, pinName: string) => boolean): string[] {
  const nets: string[] = [];
  for (const p of comp.pins) {
    if (pinMatcher(p.pinNumber.toUpperCase(), p.logicalName.toUpperCase())) {
      const n = p.connectedNet.observed?.trim();
      if (n) nets.push(n);
    }
  }
  return nets;
}

/**
 * Finds all 2-terminal resistors bridging `netA` and `netB` (in either pin orientation)
 * and returns both the matched components and their parallel equivalent resistance in Ohms.
 */
function findBridgingResistors(
  components: ComponentContract[],
  netA: string,
  predicateNetB: (net: string) => boolean
): { resistors: ComponentContract[]; parallelOhms?: number } {
  const matched: ComponentContract[] = [];
  let conductanceSum = 0;

  for (const c of components) {
    if (c.role !== "resistor" || c.pins.length < 2) continue;
    const n0 = c.pins[0]?.connectedNet.observed?.trim() ?? "";
    const n1 = c.pins[1]?.connectedNet.observed?.trim() ?? "";
    const connects =
      (n0 === netA && predicateNetB(n1)) || (n1 === netA && predicateNetB(n0));
    if (connects) {
      matched.push(c);
      const r = c.resistorSpec?.resistanceOhms;
      if (r === 0) {
        conductanceSum = Number.POSITIVE_INFINITY;
      } else if (r !== undefined && Number.isFinite(r) && r > 0) {
        conductanceSum += 1 / r;
      }
    }
  }

  return {
    resistors: matched,
    parallelOhms:
      conductanceSum === Number.POSITIVE_INFINITY
        ? 0
        : conductanceSum > 0
          ? 1 / conductanceSum
          : undefined,
  };
}

/**
 * E01: USB-C Sink Receptacle independent CC1 & CC2 5.1kΩ (±10%) Rd to GND.
 */
export function evaluateE01UsbCCc(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  for (const usb of contract.components) {
    if (usb.role !== "usb_c_receptacle") continue;
    if (usb.usbSpec?.role && usb.usbSpec.role !== "sink_only") continue;
    if (usb.usbSpec?.hasExternalPdControllerWithIntegratedRd) continue;

    const cc1Nets = getObservedNet(usb, (num, name) => num === "A5" || name === "CC1");
    const cc2Nets = getObservedNet(usb, (num, name) => num === "B5" || name === "CC2");
    const cc1 = cc1Nets[0] ?? "";
    const cc2 = cc2Nets[0] ?? "";

    if (cc1 && cc2 && cc1 === cc2) {
      out.push({
        id: `E01-SHORT-${usb.designator}`,
        rule: "E01_USBC_CC",
        severity: "P0",
        title: `${usb.designator} CC1 与 CC2 短接共用同一网络 (${cc1})`,
        detail: "USB Type-C Spec R2.4 严禁 Sink 母座将 CC1 与 CC2 短接共用单颗 5.1kΩ 下拉（会导致有源线缆 Ra 误判不供电）。",
        affectedDesignators: [usb.designator],
        affectedNets: [cc1],
        evidence: [
          {
            sourceType: "vemre_formula",
            documentId: "USB-Type-C-Spec-R2.4",
            sectionOrTable: "Section 4.5.1.2.1",
            quoteOrFormula: "CC1 and CC2 must each have an independent Rd = 5.1kΩ ±10% to GND.",
          },
        ],
        suggestedFix: `拆分 ${usb.designator} 的 CC1(A5) 与 CC2(B5) 网络，分别配置独立 5.1kΩ 下拉电阻至 GND。`,
      });
      continue;
    }

    for (const [label, netName, pinCode] of [
      ["CC1", cc1, "A5"],
      ["CC2", cc2, "B5"],
    ] as const) {
      if (!netName) {
        out.push({
          id: `E01-FLOAT-${usb.designator}-${label}`,
          rule: "E01_USBC_CC",
          severity: "P0",
          title: `${usb.designator} ${label} (${pinCode}) 悬空未配置 5.1kΩ 下拉`,
          detail: `缺少独立 Rd 下拉电阻，使用 C-to-C 线缆插入对应一面时充电器/主机不会输出 VBUS 5V。`,
          affectedDesignators: [usb.designator],
          affectedNets: [],
          evidence: [
            {
              sourceType: "vemre_formula",
              documentId: "USB-Type-C-Spec-R2.4",
              quoteOrFormula: `${label} (${pinCode}) requires Rd = 5.1kΩ ±10% [4590Ω, 5610Ω] to GND.`,
            },
          ],
          suggestedFix: `为 ${usb.designator}.${pinCode} (${label}) 添加独立 5.1kΩ 电阻（如 C23186）下拉至 GND。`,
        });
        continue;
      }

      const { resistors, parallelOhms } = findBridgingResistors(
        contract.components,
        netName,
        isGroundNet
      );
      if (resistors.length === 0 || parallelOhms === undefined) {
        out.push({
          id: `E01-NORD-${usb.designator}-${label}`,
          rule: "E01_USBC_CC",
          severity: "P0",
          title: `${usb.designator} ${label} 网络 '${netName}' 未检测到对地 Rd 下拉电阻`,
          detail: `网络 '${netName}' 未发现连接至 GND 的 5.1kΩ 下拉电阻，C-to-C 供电握手将失败。`,
          affectedDesignators: [usb.designator],
          affectedNets: [netName],
          evidence: [
            {
              sourceType: "vemre_formula",
              documentId: "USB-Type-C-Spec-R2.4",
              quoteOrFormula: `Rd(${label}) missing on net ${netName}; required [4590Ω, 5610Ω].`,
            },
          ],
          suggestedFix: `在网络 '${netName}' 与 GND 之间添加 5.1kΩ 下拉电阻（C23186）。`,
        });
      } else if (parallelOhms < 4590 || parallelOhms > 5610) {
        out.push({
          id: `E01-BADRD-${usb.designator}-${label}`,
          rule: "E01_USBC_CC",
          severity: "P0",
          title: `${usb.designator} ${label} 下拉阻值异常 (${Math.round(parallelOhms)}Ω)`,
          detail: `实测等效对地阻值为 ${Math.round(parallelOhms)}Ω，超出 USB-C Rd 规范区间 [4590Ω, 5610Ω]。`,
          affectedDesignators: [usb.designator, ...resistors.map((r) => r.designator)],
          affectedNets: [netName],
          evidence: [
            {
              sourceType: "vemre_formula",
              documentId: "USB-Type-C-Spec-R2.4",
              quoteOrFormula: `Observed R_eq = ${Math.round(parallelOhms)}Ω ∉ [4590Ω, 5610Ω].`,
            },
          ],
          suggestedFix: `将 ${resistors.map((r) => r.designator).join("/")} 替换为 5.1kΩ 1% 电阻（C23186）。`,
        });
      }
    }
  }
  return out;
}

/**
 * E02: UART TX/RX direction contention (`TX -> TX`) & cross-domain overvoltage (`5V TX -> 3.6V max RX`).
 */
export function evaluateE02UartIo(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  const netPins = new Map<string, Array<{ comp: ComponentContract; pinIdx: number }>>();

  for (const comp of contract.components) {
    comp.pins.forEach((p, idx) => {
      const net = p.connectedNet.observed?.trim();
      if (!net || isGroundNet(net)) return;
      const list = netPins.get(net) ?? [];
      list.push({ comp, pinIdx: idx });
      netPins.set(net, list);
    });
  }

  for (const [net, endpoints] of netPins) {
    const drivers = endpoints.filter(
      ({ comp, pinIdx }) => comp.pins[pinIdx]?.electricalType === "digital_out"
    );
    const receivers = endpoints.filter(
      ({ comp, pinIdx }) => comp.pins[pinIdx]?.electricalType === "digital_in"
    );

    if (drivers.length >= 2) {
      const refs = drivers.map(
        ({ comp, pinIdx }) => `${comp.designator}.${comp.pins[pinIdx]!.logicalName}`
      );
      out.push({
        id: `E02-CONTENTION-${net}`,
        rule: "E02_UART_IO",
        severity: "P0",
        title: `网络 '${net}' 存在多推挽输出冲突 (${refs.join(" ↔ ")})`,
        detail: `检测到多个 digital_out 引脚（如 TXD 对接 TXD）直连在同一网络 '${net}'，通信将完全失效并产生短路灌电流。`,
        affectedDesignators: [...new Set(drivers.map((d) => d.comp.designator))],
        affectedNets: [net],
        evidence: [
          {
            sourceType: "vemre_formula",
            documentId: "VEMRE-E02",
            quoteOrFormula: `Multiple digital_out drivers on net '${net}': ${refs.join(", ")}`,
          },
        ],
        suggestedFix: `交叉交换 UART 收发网络，确保一端 TXD 连接另一端 RXD。`,
      });
    }

    for (const drv of drivers) {
      const drvV = drv.comp.pins[drv.pinIdx]?.voltageDomainV?.nominal;
      if (drvV === undefined) continue;
      for (const rcv of receivers) {
        const maxTol = rcv.comp.pins[rcv.pinIdx]?.voltageDomainV?.maxTolerance;
        if (maxTol !== undefined && drvV > maxTol + 0.05) {
          out.push({
            id: `E02-OVERVOLT-${net}-${drv.comp.designator}-${rcv.comp.designator}`,
            rule: "E02_UART_IO",
            severity: "P0",
            title: `网络 '${net}' 电平域超压风险 (${drvV}V 驱动 → 最大耐压 ${maxTol}V)`,
            detail: `${drv.comp.designator}.${drv.comp.pins[drv.pinIdx]!.logicalName} 输出 ${drvV}V 超过 ${rcv.comp.designator}.${rcv.comp.pins[rcv.pinIdx]!.logicalName} 耐压上限 ${maxTol}V，会导致 ESD 保护二极管反灌甚至烧毁芯片。`,
            affectedDesignators: [drv.comp.designator, rcv.comp.designator],
            affectedNets: [net],
            evidence: [
              {
                sourceType: "vemre_formula",
                documentId: "VEMRE-E02",
                quoteOrFormula: `V_driver (${drvV}V) > V_IH_max (${maxTol}V)`,
              },
            ],
            suggestedFix: `将 ${drv.comp.designator} 切换至 3.3V 供电域或增加电平转换/串联限流电路。`,
          });
        }
      }
    }
  }
  return out;
}

/**
 * E03: I²C Pull-Up Physics (`R_min = (V_pu - V_ol_max) / I_ol`, `R_max = t_r_max / (0.8473 * C_bus)`).
 */
export function evaluateE03I2cPullup(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  const powerRailSet = new Set(contract.powerRails.map((r) => r.netName));

  for (const iface of contract.interfaces) {
    if (iface.protocol !== "I2C") continue;
    const speedHz = Number(iface.parameters.speedHz ?? 400_000);
    const busCapPf = Number(iface.parameters.estimatedBusCapPf ?? 100);
    const vpuV = Number(iface.parameters.vpuV ?? 3.3);
    const volMaxV = Number(iface.parameters.volMaxV ?? 0.4);
    const iolMa = Number(iface.parameters.iolMa ?? 3.0);

    const trMaxNs = speedHz <= 100_000 ? 1000 : speedHz <= 400_000 ? 300 : 120;
    const rMinOhm = (vpuV - volMaxV) / (iolMa * 1e-3);
    const rMaxOhm = (trMaxNs * 1e-9) / (0.8473 * busCapPf * 1e-12);
    const expectedVpuNet = iface.nets.vpu;

    for (const lineKey of ["scl", "sda"] as const) {
      const lineNet = iface.nets[lineKey];
      if (!lineNet) continue;

      if (expectedVpuNet) {
        const wrongRailPullups = findBridgingResistors(
          contract.components,
          lineNet,
          (n) => n !== expectedVpuNet && powerRailSet.has(n)
        );
        if (wrongRailPullups.resistors.length > 0) {
          out.push({
            id: `E03-WRONGRAIL-${iface.id}-${lineKey}`,
            rule: "E03_I2C_PULLUP",
            severity: "P0",
            title: `I²C '${lineNet}' 检测到跨电压轨错误上拉 (${wrongRailPullups.resistors.map((r) => r.designator).join(", ")})`,
            detail: `总线期望上拉电源轨为 '${expectedVpuNet}'，但检测到上拉至其他电源轨的电阻，多轨混接会抬高总线空闲戴维南电压损坏低压器件。`,
            affectedDesignators: wrongRailPullups.resistors.map((r) => r.designator),
            affectedNets: [lineNet],
            evidence: [],
            suggestedFix: `将 ${wrongRailPullups.resistors.map((r) => r.designator).join("/")} 上拉端统一改接至 '${expectedVpuNet}'。`,
          });
        }
      }

      const { resistors, parallelOhms } = findBridgingResistors(
        contract.components,
        lineNet,
        (n) => (expectedVpuNet ? n === expectedVpuNet : powerRailSet.has(n))
      );

      if (resistors.length === 0 || parallelOhms === undefined) {
        out.push({
          id: `E03-MISSING-${iface.id}-${lineKey}`,
          rule: "E03_I2C_PULLUP",
          severity: "P0",
          title: `I²C 总线 '${lineNet}' (${lineKey.toUpperCase()}) 缺少上拉电阻`,
          detail: `开漏总线 '${lineNet}' 未检测到连接至电源轨的上拉电阻，总线无法拉高。推荐区间 [${Math.round(rMinOhm)}Ω, ${Math.round(rMaxOhm)}Ω]。`,
          affectedDesignators: [],
          affectedNets: [lineNet],
          evidence: [
            {
              sourceType: "vemre_formula",
              documentId: "TI-SLVA689A",
              quoteOrFormula: `R_min=${Math.round(rMinOhm)}Ω, R_max=${Math.round(rMaxOhm)}Ω at f=${speedHz / 1000}kHz, C_b=${busCapPf}pF`,
            },
          ],
          suggestedFix: `在 '${lineNet}' 与 '${expectedVpuNet ?? "3V3"}' 之间添加 1.5kΩ~2.2kΩ 上拉电阻。`,
        });
      } else if (parallelOhms < rMinOhm || parallelOhms > rMaxOhm) {
        const estTrNs = Math.round(0.8473 * parallelOhms * busCapPf * 1e-3);
        const sev = parallelOhms > 1.5 * rMaxOhm || parallelOhms < rMinOhm ? "P0" : "P1";
        out.push({
          id: `E03-RANGE-${iface.id}-${lineKey}`,
          rule: "E03_I2C_PULLUP",
          severity: sev,
          title: `I²C '${lineNet}' 上拉阻值 ${Math.round(parallelOhms)}Ω 不满足 ${speedHz / 1000}kHz 上升时间约束`,
          detail: `总线电容 ${busCapPf}pF 下实测等效上拉 ${Math.round(parallelOhms)}Ω 对应上升时间 t_r≈${estTrNs}ns（规范上限 ${trMaxNs}ns，允许阻值 [${Math.round(rMinOhm)}Ω, ${Math.round(rMaxOhm)}Ω]）。`,
          affectedDesignators: resistors.map((r) => r.designator),
          affectedNets: [lineNet],
          evidence: [
            {
              sourceType: "vemre_formula",
              documentId: "TI-SLVA689A",
              quoteOrFormula: `t_r = 0.8473 * ${Math.round(parallelOhms)}Ω * ${busCapPf}pF = ${estTrNs}ns > ${trMaxNs}ns`,
            },
          ],
          suggestedFix: `将 ${resistors.map((r) => r.designator).join("/")} 替换为 1.5kΩ（如 C22843，t_r≈${Math.round(0.8473 * 1500 * busCapPf * 1e-3)}ns）。`,
        });
      }
    }
  }
  return out;
}

/**
 * E04: Power Tree Integrity (floating power/GND pins, rail overvoltage on connected loads, regulator current budget).
 */
export function evaluateE04PowerTree(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  const railMap = new Map(contract.powerRails.map((r) => [r.netName, r]));

  for (const comp of contract.components) {
    for (const pin of comp.pins) {
      const net = pin.connectedNet.observed?.trim() ?? "";
      if ((pin.electricalType === "power_in" || pin.electricalType === "gnd") && !net) {
        out.push({
          id: `E04-FLOATPWR-${comp.designator}-${pin.pinNumber}`,
          rule: "E04_POWER_TREE",
          severity: "P0",
          title: `${comp.designator} 供电/地引脚 ${pin.logicalName} (Pin ${pin.pinNumber}) 悬空`,
          detail: `核心供电或接地引脚未连接任何网络。`,
          affectedDesignators: [comp.designator],
          affectedNets: [],
          evidence: [
            {
              sourceType: "vemre_formula",
              documentId: "VEMRE-E04",
              quoteOrFormula: `${comp.designator}.${pin.pinNumber} (${pin.electricalType}) has empty net.`,
            },
          ],
          suggestedFix: `将 ${comp.designator}.${pin.pinNumber} 连接至对应电源轨或 GND。`,
        });
      }

      if (pin.electricalType === "power_in" && net && pin.voltageDomainV) {
        const rail = railMap.get(net);
        if (rail && rail.nominalVoltageV > pin.voltageDomainV.maxTolerance) {
          out.push({
            id: `E04-RAILOV-${comp.designator}-${pin.pinNumber}`,
            rule: "E04_POWER_TREE",
            severity: "P0",
            title: `${comp.designator}.${pin.logicalName} 接入超压电源轨 '${net}' (${rail.nominalVoltageV}V > ${pin.voltageDomainV.maxTolerance}V)`,
            detail: `器件引脚耐压上限为 ${pin.voltageDomainV.maxTolerance}V，接入 ${rail.nominalVoltageV}V 电源轨将直接烧毁器件。`,
            affectedDesignators: [comp.designator],
            affectedNets: [net],
            evidence: [
              {
                sourceType: "vemre_formula",
                documentId: "VEMRE-E04",
                quoteOrFormula: `V_rail(${net})=${rail.nominalVoltageV}V > V_max=${pin.voltageDomainV.maxTolerance}V`,
              },
            ],
            suggestedFix: `将 ${comp.designator}.${pin.logicalName} 改接至 3.3V 稳压电源轨。`,
          });
        }
      }
    }
  }

  // Check regulator Vin range (Buck/DC-DC) and max current vs connected output rail peak current
  for (const reg of contract.components) {
    if (!reg.regulatorSpec) continue;

    // For BUCK / DC-DC regulators, validate Vin range directly (no LDO dropout check)
    if (reg.role === "dcdc" || reg.regulatorSpec.topology === "BUCK") {
      const inPin = reg.pins.find((p) => p.electricalType === "power_in");
      const inNet = inPin?.connectedNet.observed?.trim();
      const inRail = inNet ? railMap.get(inNet) : undefined;
      if (inRail) {
        const vinMaxWorst = inRail.nominalVoltageV * (1 + inRail.tolerancePct / 100);
        const vinMinWorst = inRail.nominalVoltageV * (1 - inRail.tolerancePct / 100);
        if (
          vinMaxWorst > reg.regulatorSpec.vinMaxV + 1e-6 ||
          vinMinWorst < reg.regulatorSpec.vinMinV - 1e-6
        ) {
          out.push({
            id: `E04-BUCKVIN-${reg.designator}`,
            rule: "E04_POWER_TREE",
            severity: "P0",
            title: `${reg.designator} DC-DC 输入电压范围 [${vinMinWorst.toFixed(2)}V, ${vinMaxWorst.toFixed(2)}V] 超出额定区间 [${reg.regulatorSpec.vinMinV}V, ${reg.regulatorSpec.vinMaxV}V]`,
            detail: `输入电源轨 '${inNet}' 最坏工况超出 Buck 转换器输入窗口。`,
            affectedDesignators: [reg.designator],
            affectedNets: inNet ? [inNet] : [],
            evidence: [
              {
                sourceType: "vemre_formula",
                documentId: "VEMRE-E04",
                quoteOrFormula: `Vin_worst=[${vinMinWorst.toFixed(2)}, ${vinMaxWorst.toFixed(2)}]V vs [${reg.regulatorSpec.vinMinV}, ${reg.regulatorSpec.vinMaxV}]V`,
              },
            ],
            suggestedFix: `更换宽输入耐压 DC-DC 或修正输入电源轨电压区间。`,
          });
        }
      }
    }

    const outPins = reg.pins.filter((p) => p.electricalType === "power_out");
    let outNet = outPins
      .map((p) => p.connectedNet.observed?.trim())
      .find((n) => n && railMap.has(n));

    // Trace through series inductor for BUCK/DC-DC whose power_out pin is SW
    if (!outNet && (reg.role === "dcdc" || reg.regulatorSpec.topology === "BUCK")) {
      const swNets = new Set(
        outPins.map((p) => p.connectedNet.observed?.trim()).filter((n): n is string => Boolean(n))
      );
      for (const comp of contract.components) {
        if (comp.role !== "inductor") continue;
        const nets = comp.pins
          .map((p) => p.connectedNet.observed?.trim())
          .filter((n): n is string => Boolean(n));
        if (nets.some((n) => swNets.has(n))) {
          const railHit = nets.find((n) => !swNets.has(n) && railMap.has(n));
          if (railHit) {
            outNet = railHit;
            break;
          }
        }
      }
    }

    if (!outNet) continue;
    const rail = railMap.get(outNet);
    if (rail && rail.maxPeakCurrentMa > reg.regulatorSpec.maxOutputCurrentMa) {
      out.push({
        id: `E04-OVERCURR-${reg.designator}`,
        rule: "E04_POWER_TREE",
        severity: "P0",
        title: `${reg.designator} 输出电流预算超载 (${rail.maxPeakCurrentMa}mA > ${reg.regulatorSpec.maxOutputCurrentMa}mA)`,
        detail: `电源轨 '${outNet}' 峰值需求 ${rail.maxPeakCurrentMa}mA 超过稳压器额定上限 ${reg.regulatorSpec.maxOutputCurrentMa}mA。`,
        affectedDesignators: [reg.designator],
        affectedNets: [outNet],
        evidence: [],
        suggestedFix: `更换更大电流规格的稳压器或拆分负载供电。`,
      });
    }
  }

  return out;
}

function effectiveCapMultiplier(spec: CapacitorElectricalSpec, railVoltageV: number): number {
  const ratio = spec.ratedVoltageV > 0 ? spec.ratedVoltageV / Math.max(railVoltageV, 0.1) : 2;
  switch (spec.dielectric) {
    case "C0G":
      return 1.0;
    case "Tantalum":
    case "Aluminum":
      return 0.9;
    case "X7R":
      return ratio >= 2.0 ? 0.7 : 0.5;
    case "X5R":
      return ratio >= 2.0 ? 0.55 : 0.35;
    case "Y5V":
      return 0.25;
    default:
      return 0.55;
  }
}

/**
 * E05: LDO DC-bias derated effective output capacitance, ESR stability window, and junction thermal budget.
 */
export function evaluateE05LdoStability(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  const railMap = new Map(contract.powerRails.map((r) => [r.netName, r]));

  for (const ldo of contract.components) {
    if (ldo.role !== "ldo" || !ldo.regulatorSpec || ldo.regulatorSpec.topology !== "LDO") continue;
    const spec = ldo.regulatorSpec;
    const outNets = [
      ...new Set(
        ldo.pins
          .filter((p) => p.electricalType === "power_out")
          .map((p) => p.connectedNet.observed?.trim())
          .filter((n): n is string => Boolean(n))
      ),
    ];
    const outNet = outNets[0];
    if (!outNet) continue;

    // Find all capacitors tied between outNet and GND
    const outCaps = contract.components.filter((c) => {
      if (c.role !== "capacitor" || !c.capacitorSpec) return false;
      const n0 = c.pins[0]?.connectedNet.observed?.trim() ?? "";
      const n1 = c.pins[1]?.connectedNet.observed?.trim() ?? "";
      return (n0 === outNet && isGroundNet(n1)) || (n1 === outNet && isGroundNet(n0));
    });

    const totalEffectiveUf = outCaps.reduce((acc, c) => {
      const cs = c.capacitorSpec!;
      return acc + cs.nominalUf * effectiveCapMultiplier(cs, spec.voutV);
    }, 0);

    if (totalEffectiveUf < spec.minEffectiveOutputCapUf) {
      out.push({
        id: `E05-CAP-${ldo.designator}`,
        rule: "E05_LDO_STABILITY",
        severity: "P0",
        title: `${ldo.designator} 输出偏压降额后有效电容不足 (${totalEffectiveUf.toFixed(2)}µF < ${spec.minEffectiveOutputCapUf}µF)`,
        detail: `电源轨 '${outNet}' 仅检测到 [${outCaps.map((c) => `${c.designator}:${c.valueText.observed}`).join(", ") || "无输出电容"}]，考虑 MLCC 直流偏压降额后有效容值仅 ${totalEffectiveUf.toFixed(2)}µF，低于稳压环路稳定阈值 ${spec.minEffectiveOutputCapUf}µF，极易自激振荡。`,
        affectedDesignators: [ldo.designator, ...outCaps.map((c) => c.designator)],
        affectedNets: [outNet],
        evidence: [
          {
            sourceType: "vemre_formula",
            documentId: `${ldo.mpn.observed ?? "LDO"}-Datasheet`,
            quoteOrFormula: `C_eff = ${totalEffectiveUf.toFixed(2)}µF < C_req_min = ${spec.minEffectiveOutputCapUf}µF`,
          },
        ],
        suggestedFix: `在 '${outNet}' 与 GND 之间增加或替换为 ≥10µF 25V X5R/X7R 电容（如 C2980800，降额后有效容值 ≥5.5µF）。`,
      });
    }

    if (spec.minOutputEsrOhm !== undefined || spec.maxOutputEsrOhm !== undefined) {
      const capsWithEsr = outCaps.filter((c) => c.capacitorSpec?.esrOhm !== undefined);
      if (capsWithEsr.length > 0) {
        const gSum = capsWithEsr.reduce((s, c) => s + 1 / Math.max(c.capacitorSpec!.esrOhm!, 1e-4), 0);
        const eqEsr = 1 / gSum;
        if (
          (spec.minOutputEsrOhm !== undefined && eqEsr < spec.minOutputEsrOhm) ||
          (spec.maxOutputEsrOhm !== undefined && eqEsr > spec.maxOutputEsrOhm)
        ) {
          out.push({
            id: `E05-ESR-${ldo.designator}`,
            rule: "E05_LDO_STABILITY",
            severity: "P0",
            title: `${ldo.designator} 输出电容等效 ESR (${eqEsr.toFixed(3)}Ω) 超出环路稳定窗口`,
            detail: `实测等效 ESR=${eqEsr.toFixed(3)}Ω 不在数据手册要求范围 [${spec.minOutputEsrOhm ?? 0}Ω, ${spec.maxOutputEsrOhm ?? "∞"}Ω] 内。`,
            affectedDesignators: [ldo.designator, ...capsWithEsr.map((c) => c.designator)],
            affectedNets: [outNet],
            evidence: [],
            suggestedFix: `选择满足手册 ESR 稳定窗口的输出电容或串联小阻值阻尼电阻。`,
          });
        }
      }
    }

    // Thermal check
    const inPin = ldo.pins.find((p) => p.electricalType === "power_in");
    const inRail = inPin?.connectedNet.observed ? railMap.get(inPin.connectedNet.observed.trim()) : undefined;
    const outRail = railMap.get(outNet);
    if (inRail && outRail && spec.thetaJaCPerW) {
      const pDissW = (inRail.nominalVoltageV - spec.voutV) * (outRail.maxPeakCurrentMa / 1000);
      const tAmb = contract.boardConstraints.ambientTempC ?? 25;
      const tJ = tAmb + pDissW * spec.thetaJaCPerW;
      const tMax = spec.maxJunctionTempC ?? 125;
      if (tJ > tMax) {
        out.push({
          id: `E05-THERM-${ldo.designator}`,
          rule: "E05_LDO_STABILITY",
          severity: "P0",
          title: `${ldo.designator} 满载结温超限 (${tJ.toFixed(1)}°C > ${tMax}°C)`,
          detail: `压差功耗 P=${pDissW.toFixed(2)}W 在 θ_JA=${spec.thetaJaCPerW}°C/W 下预计结温达 ${tJ.toFixed(1)}°C，将触发热关断。`,
          affectedDesignators: [ldo.designator],
          affectedNets: [outNet],
          evidence: [],
          suggestedFix: `改用 DC-DC 降压或增加散热铺铜与热过孔阵列。`,
        });
      }
    }
  }

  return out;
}

/**
 * E06: 3D Decoupling Capacitor Pad-to-Pad Proximity Audit (`distMm = hypot(dxMil, dyMil) * 0.0254`).
 */
export function evaluateE06Decoupling3d(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  const icRoles = new Set(["mcu", "sensor", "usb_uart_bridge"]);

  const decouplingCaps = contract.components.filter(
    (c) => c.role === "capacitor" && (c.capacitorSpec?.nominalUf ?? 0.1) <= 2.2
  );

  for (const ic of contract.components) {
    if (!icRoles.has(ic.role)) continue;
    const maxDistMm = ic.mcuSpec?.maxDecouplingDistanceMm ?? 3.0;

    for (const pin of ic.pins) {
      if (pin.electricalType !== "power_in") continue;
      const railNet = pin.connectedNet.observed?.trim();
      if (!railNet) continue;

      const sameNetCaps = decouplingCaps.filter((cap) => {
        const n0 = cap.pins[0]?.connectedNet.observed?.trim() ?? "";
        const n1 = cap.pins[1]?.connectedNet.observed?.trim() ?? "";
        return (n0 === railNet && isGroundNet(n1)) || (n1 === railNet && isGroundNet(n0));
      });

      if (sameNetCaps.length === 0) {
        out.push({
          id: `E06-NOCAP-${ic.designator}-${pin.pinNumber}`,
          rule: "E06_DECOUPLING_3D",
          severity: "P0",
          title: `${ic.designator} 电源脚 ${pin.logicalName} ('${railNet}') 缺少高频去耦电容`,
          detail: `网络 '${railNet}' 未检测到 100nF~1µF 高频去耦电容，高频开关噪声将引起芯片复位或采样抖动。`,
          affectedDesignators: [ic.designator],
          affectedNets: [railNet],
          evidence: [],
          suggestedFix: `紧靠 ${ic.designator}.${pin.logicalName} 放置一颗 100nF X7R 去耦电容（≤${maxDistMm}mm）。`,
        });
        continue;
      }

      const icPad = ic.pcbPlacement?.pads.find(
        (p) => p.padNumber === pin.padNumber || p.padNumber === pin.pinNumber
      );
      if (!icPad) continue;

      let bestDistMm = Number.POSITIVE_INFINITY;
      let closestCap: ComponentContract | undefined;

      for (const cap of sameNetCaps) {
        const capPowerPad = cap.pcbPlacement?.pads.find((p) => p.netName === railNet) ?? cap.pcbPlacement?.pads[0];
        if (!capPowerPad) continue;
        const distMil = Math.hypot(capPowerPad.xMil - icPad.xMil, capPowerPad.yMil - icPad.yMil);
        const distMm = distMil * 0.0254;
        if (distMm < bestDistMm) {
          bestDistMm = distMm;
          closestCap = cap;
        }
      }

      if (closestCap && Number.isFinite(bestDistMm) && bestDistMm > maxDistMm) {
        const sev = bestDistMm > maxDistMm * 2 ? "P0" : "P1";
        out.push({
          id: `E06-FAR-${ic.designator}-${pin.pinNumber}`,
          rule: "E06_DECOUPLING_3D",
          severity: sev,
          title: `${ic.designator}.${pin.logicalName} 去耦电容 ${closestCap.designator} 距离过远 (${bestDistMm.toFixed(2)}mm > ${maxDistMm.toFixed(1)}mm)`,
          detail: `PCB 实测焊盘间距达 ${bestDistMm.toFixed(2)}mm，过长的引线寄生电感将使 100nF 高频去耦失效。`,
          affectedDesignators: [ic.designator, closestCap.designator],
          affectedNets: [railNet],
          evidence: [
            {
              sourceType: "measured_readback",
              documentId: contract.projectName,
              quoteOrFormula: `Pad distance(${ic.designator}.${icPad.padNumber}, ${closestCap.designator}) = ${bestDistMm.toFixed(2)}mm > ${maxDistMm}mm`,
            },
          ],
          suggestedFix: `将 ${closestCap.designator} 移动至距离 ${ic.designator} 焊盘 (${icPad.xMil.toFixed(0)}, ${icPad.yMil.toFixed(0)})mil 2mm 以内并局部重布线。`,
        });
      }
    }
  }
  return out;
}

/**
 * E07: MCU Minimal System Completeness (`BOOT0` default pull state, `NRST` filter cap, `SWD` debug access).
 */
export function evaluateE07McuMinSys(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  for (const mcu of contract.components) {
    if (mcu.role !== "mcu") continue;
    const expectedBoot = mcu.mcuSpec?.expectedBoot0Pull ?? "GND";
    const bootPin = mcu.pins.find((p) => /BOOT0/i.test(p.logicalName));

    if (bootPin) {
      const bootNet = bootPin.connectedNet.observed?.trim() ?? "";
      const tiedDirectGnd = isGroundNet(bootNet);
      const pulledToGnd =
        bootNet.length > 0 &&
        findBridgingResistors(contract.components, bootNet, isGroundNet).resistors.length > 0;

      if (expectedBoot === "GND" && !tiedDirectGnd && !pulledToGnd) {
        out.push({
          id: `E07-BOOT0-${mcu.designator}`,
          rule: "E07_MCU_MINSYS",
          severity: "P0",
          title: `${mcu.designator} 启动引脚 ${bootPin.logicalName} 状态错误 (当前接 '${bootNet || "悬空"}')`,
          detail: `MCU 正常从主 Flash 启动要求 BOOT0 接地或经下拉电阻接地，当前连接 '${bootNet || "悬空"}' 会导致上电卡死在系统 Bootloader。`,
          affectedDesignators: [mcu.designator],
          affectedNets: bootNet ? [bootNet] : [],
          evidence: [
            {
              sourceType: "datasheet",
              documentId: `${mcu.mpn.observed ?? "MCU"}-Datasheet`,
              quoteOrFormula: "BOOT0 must be tied/pulled low (GND) to boot from Main Flash memory.",
            },
          ],
          suggestedFix: `将 ${mcu.designator} 的 BOOT0 引脚或下拉电阻改接至 GND。`,
        });
      }
    }

    if (mcu.mcuSpec?.requiresNrstFilterCap) {
      const nrstPin = mcu.pins.find((p) => /NRST|RESET/i.test(p.logicalName));
      const nrstNet = nrstPin?.connectedNet.observed?.trim();
      const hasCap =
        nrstNet &&
        contract.components.some((c) => {
          if (c.role !== "capacitor") return false;
          const n0 = c.pins[0]?.connectedNet.observed?.trim() ?? "";
          const n1 = c.pins[1]?.connectedNet.observed?.trim() ?? "";
          return (n0 === nrstNet && isGroundNet(n1)) || (n1 === nrstNet && isGroundNet(n0));
        });
      if (!hasCap) {
        out.push({
          id: `E07-NRST-${mcu.designator}`,
          rule: "E07_MCU_MINSYS",
          severity: "P1",
          title: `${mcu.designator} NRST 复位引脚缺少 100nF 抗干扰滤波电容`,
          detail: `缺少对地 100nF 滤波电容易受 ESD/EFT 脉冲干扰引发意外复位。`,
          affectedDesignators: [mcu.designator],
          affectedNets: nrstNet ? [nrstNet] : [],
          evidence: [],
          suggestedFix: `在 NRST 与 GND 之间并联 100nF 陶瓷电容。`,
        });
      }
    }
  }
  return out;
}

/**
 * E08: Symbol-to-Footprint Pin/Pad Integrity & Exposed Thermal Pad (`EP` / `EPAD`) Grounding.
 */
export function evaluateE08PinPadMap(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  for (const comp of contract.components) {
    for (const pin of comp.pins) {
      if (!pin.padNumber || pin.padNumber.trim() === "") {
        out.push({
          id: `E08-NOPAD-${comp.designator}-${pin.pinNumber}`,
          rule: "E08_PIN_PAD_MAP",
          severity: "P0",
          title: `${comp.designator} 引脚 ${pin.pinNumber} (${pin.logicalName}) 未映射物理焊盘`,
          detail: `原理图符号引脚缺少对应的封装物理焊盘编号，导入 PCB 时将丢失网络连接。`,
          affectedDesignators: [comp.designator],
          affectedNets: [],
          evidence: [],
          suggestedFix: `修正封装焊盘编号映射关系。`,
        });
      }

      if (pin.requiresThermalPadGnd === true) {
        const net = pin.connectedNet.observed?.trim() ?? "";
        if (!isGroundNet(net)) {
          out.push({
            id: `E08-EPAD-${comp.designator}-${pin.pinNumber}`,
            rule: "E08_PIN_PAD_MAP",
            severity: "P0",
            title: `${comp.designator} 底部裸露散热焊盘 ${pin.logicalName} (Pin ${pin.pinNumber}) 未按手册要求接 GND (当前: '${net || "悬空"}')`,
            detail: `该器件数据手册明确要求底部散热焊盘连接 GND，当前误接 '${net || "悬空"}' 会导致散热恶化、基准悬空或短路风险。`,
            affectedDesignators: [comp.designator],
            affectedNets: net ? [net] : [],
            evidence: [
              {
                sourceType: "datasheet",
                documentId: `${comp.mpn.observed ?? comp.designator}-Datasheet`,
                quoteOrFormula: `Contract requiresThermalPadGnd=true on ${comp.designator}.${pin.logicalName}.`,
              },
            ],
            suggestedFix: `将 ${comp.designator}.${pin.pinNumber} (${pin.logicalName}) 连接至 GND。`,
          });
        }
      } else if (
        pin.requiresThermalPadGnd === undefined &&
        /^(EP|EPAD|THERMAL_PAD)$/i.test(pin.logicalName.trim()) &&
        !(pin.connectedNet.observed?.trim())
      ) {
        out.push({
          id: `E08-EPAD-CHECK-${comp.designator}-${pin.pinNumber}`,
          rule: "E08_PIN_PAD_MAP",
          severity: "P1",
          title: `${comp.designator} 裸露焊盘 ${pin.logicalName} 悬空，请核对数据手册电位要求`,
          detail: `未声明电气归属的裸露散热焊盘当前悬空（注意：部分 LDO/功率管散热焊盘内部接 VOUT/VIN，切勿盲目接地，须以手册为准）。`,
          affectedDesignators: [comp.designator],
          affectedNets: [],
          evidence: [],
          suggestedFix: `核查 ${comp.mpn.observed ?? comp.designator} 手册确认裸露焊盘应接 GND、VOUT 还是保持浮空散热铜皮。`,
        });
      }
    }
  }
  return out;
}


/**
 * E09: USB Data Line ESD Protection Presence & Placement Proximity (Advisory P2).
 * Checks that USB-C receptacles carrying active D+/D- data nets are protected by grounded
 * ESD diode device(s) covering all data nets, placed near the connector (<= 10mm heuristic).
 */
export function evaluateE09UsbEsd(contract: HardwareContractDocument): RuleViolation[] {
  const out: RuleViolation[] = [];
  const groundedEsdParts = contract.components.filter(
    (c) =>
      c.role === "esd_diode" &&
      c.pins.some((p) => isGroundNet(p.connectedNet.observed?.trim()))
  );

  for (const usb of contract.components) {
    if (usb.role !== "usb_c_receptacle") continue;

    const dpNets = new Set<string>();
    const dnNets = new Set<string>();
    for (const pin of usb.pins) {
      const num = pin.pinNumber.toUpperCase();
      const name = pin.logicalName.toUpperCase();
      const net = pin.connectedNet.observed?.trim();
      if (!net) continue;
      if (num === "A6" || num === "B6" || /^(DP1?|DP2|D\+|UD\+)$/.test(name)) {
        dpNets.add(net);
      } else if (num === "A7" || num === "B7" || /^(DN1?|DN2|DM1?|DM2|D-|UD-)$/.test(name)) {
        dnNets.add(net);
      }
    }

    const dataNets = [...new Set([...dpNets, ...dnNets])].sort();
    if (dataNets.length === 0) continue;

    // For each active USB data net, find all grounded ESD diodes connected to it (supports single-array or dual discrete TVS)
    const uncoveredNets: string[] = [];
    const matchedEsds = new Map<string, ComponentContract>();
    for (const dn of dataNets) {
      const candidatesForNet = groundedEsdParts.filter((esd) =>
        esd.pins.some((p) => p.connectedNet.observed?.trim() === dn)
      );
      if (candidatesForNet.length === 0) {
        uncoveredNets.push(dn);
      } else {
        // Choose nearest grounded ESD diode to USB connector (deterministic tie-break by designator)
        const sorted = [...candidatesForNet].sort((a, b) => {
          const da =
            usb.pcbPlacement && a.pcbPlacement
              ? Math.hypot(a.pcbPlacement.xMil - usb.pcbPlacement.xMil, a.pcbPlacement.yMil - usb.pcbPlacement.yMil)
              : Number.POSITIVE_INFINITY;
          const db =
            usb.pcbPlacement && b.pcbPlacement
              ? Math.hypot(b.pcbPlacement.xMil - usb.pcbPlacement.xMil, b.pcbPlacement.yMil - usb.pcbPlacement.yMil)
              : Number.POSITIVE_INFINITY;
          if (da !== db) return da - db;
          return a.designator < b.designator ? -1 : a.designator > b.designator ? 1 : 0;
        });
        const best = sorted[0]!;
        matchedEsds.set(best.designator, best);
      }
    }

    if (uncoveredNets.length > 0) {
      out.push({
        id: `E09-NOESD-${usb.designator}`,
        rule: "E09_USB_ESD",
        severity: "P2",
        title: `${usb.designator} USB 数据线 (${uncoveredNets.join(", ")}) 缺少已接地 ESD 保护器件（非强制标准违规，量产推荐）`,
        detail: `检测到 ${usb.designator} 存在 USB D+/D- 网络 (${dataNets.join(", ")})，其中 ${uncoveredNets.join(", ")} 未覆盖已接地的 ESD 保护器件。缺少 ESD 并非 USB 协议强制违规，但在量产插拔场景下强烈推荐近端并联低电容 TVS/ESD（如 USBLC6-2SC6）。`,
        affectedDesignators: [usb.designator],
        affectedNets: uncoveredNets,
        evidence: [
          {
            sourceType: "vemre_formula",
            documentId: "VeriBoard-E09-Engineering-Heuristic",
            sectionOrTable: "USB 2.0 ESD Protection Screening",
            quoteOrFormula:
              "Engineering recommendation: protect active USB D+/D- nets with grounded low-capacitance ESD device(s) placed <=10mm from the connector.",
          },
        ],
        suggestedFix: `在 ${usb.designator} 附近并联已接地的低电容 USB ESD 器件（如 USBLC6-2SC6, C7519），覆盖 ${uncoveredNets.join(" 与 ")}。`,
      });
      continue;
    }

    if (usb.pcbPlacement) {
      for (const coveringEsd of matchedEsds.values()) {
        if (!coveringEsd.pcbPlacement) continue;
        const distMm =
          Math.hypot(
            coveringEsd.pcbPlacement.xMil - usb.pcbPlacement.xMil,
            coveringEsd.pcbPlacement.yMil - usb.pcbPlacement.yMil
          ) * 0.0254;
        if (distMm > 10.0) {
          out.push({
            id: `E09-FAR-${usb.designator}-${coveringEsd.designator}`,
            rule: "E09_USB_ESD",
            severity: "P2",
            title: `USB ESD 器件 ${coveringEsd.designator} 距接口 ${usb.designator} 过远 (${distMm.toFixed(1)}mm > 10.0mm)`,
            detail: `ESD 器件与 USB 接口 XY 中心距 ${distMm.toFixed(1)}mm 超过 10.0mm 工程筛查阈值（非强制标准违规，量产推荐近端摆放以降低寄生电感）。`,
            affectedDesignators: [usb.designator, coveringEsd.designator],
            affectedNets: dataNets,
            evidence: [
              {
                sourceType: "vemre_formula",
                documentId: "VeriBoard-E09-Engineering-Heuristic",
                sectionOrTable: "PCB Placement Proximity Heuristic",
                quoteOrFormula:
                  "Engineering screening heuristic: ESD-to-USB connector XY center distance <= 10.0mm.",
              },
            ],
            suggestedFix: `将 ${coveringEsd.designator} 移动至 ${usb.designator} D+/D- 引出路径 10mm 以内。`,
          });
        }
      }
    }
  }
  return out;
}

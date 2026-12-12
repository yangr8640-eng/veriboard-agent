/**
 * @veriboard/intent-compiler/expand-blocks
 * Expands a structured `BoardPlan` + admitted verified catalog into a complete `mode: "synthesis"`
 * `HardwareContractDocument` plus stable `ComponentBinding` sidecar metadata (zero hardcoded UUIDs
 * and zero hardcoded designators).
 */

import {
  DC_INPUT_PINOUT_TOKENS,
  FUNCTIONAL_BLOCK_MAP,
  UART_HEADER_PINOUT_TOKENS,
  type BlockCandidate,
  type ComponentBinding,
  type FunctionalBlock,
  type LcscPartId,
  type SupportRule,
} from "../../block-library/src/index.ts";
import type {
  ComponentContract,
  ComponentRole,
  EvidenceRef,
  HardwareContractDocument,
  InterfaceContract,
  PinContract,
  PowerRailContract,
  RequirementClause,
} from "../../contract-ir/src/index.ts";
import type { AdmittedCatalog, AdmittedCatalogEntry } from "../../device-resolver/src/index.ts";
import type { BoardPlan, PlanBlock } from "../../planner/src/types.ts";

export interface ExpandBoardPlanOptions {
  projectName?: string;
  selectedLcscByBlockId?: Record<string, LcscPartId>;
  requirementTextByReqId?: Record<string, string>;
}

export type ExpandBoardPlanResult =
  | {
      ok: true;
      contract: HardwareContractDocument;
      bindings: ComponentBinding[];
      designatorMap: Record<string, string>;
      footprintSizeMmByDesignator: Record<string, { w: number; h: number }>;
    }
  | {
      ok: false;
      errorCode: "SUPPORT_UNSATISFIED" | "CANDIDATE_NOT_ADMITTED" | "INVALID_BLOCK";
      blockId: string;
      ruleId?: string;
      detail: string;
    };

function prefixForRole(role: ComponentRole): string {
  switch (role) {
    case "usb_c_receptacle":
      return "USB";
    case "header":
      return "J";
    case "resistor":
      return "R";
    case "capacitor":
      return "C";
    case "inductor":
      return "L";
    case "led":
      return "LED";
    default:
      return "U";
  }
}

function makePin(
  pinNumber: string,
  padNumber: string,
  logicalName: string,
  electricalType: PinContract["electricalType"],
  requiredNet: string | undefined,
  evidence: EvidenceRef[],
  extra: Partial<Pick<PinContract, "datasheetFunction" | "voltageDomainV" | "requiresThermalPadGnd">> = {}
): PinContract {
  return {
    pinNumber,
    padNumber,
    logicalName,
    electricalType,
    ...extra,
    connectedNet: {
      ...(requiredNet ? { required: requiredNet } : {}),
      evidence,
    },
  };
}

function formatOhms(ohms: number): string {
  if (ohms >= 1000) {
    const k = ohms / 1000;
    return `${Number.isInteger(k) ? k : Number(k.toFixed(2))}kΩ`;
  }
  return `${ohms}Ω`;
}

function formatCapValue(entry: AdmittedCatalogEntry): string {
  const c = entry.candidate.capacitorSpec;
  if (!c) return entry.candidate.mpn;
  const capStr = c.nominalUf < 1 ? `${Math.round(c.nominalUf * 1000)}nF` : `${c.nominalUf}uF`;
  return `${capStr} ${c.ratedVoltageV}V ${c.dielectric}`;
}

function selectDefaultAdmittedForBlock(
  block: FunctionalBlock,
  planBlock: PlanBlock,
  catalog: AdmittedCatalog,
  explicit?: LcscPartId
): AdmittedCatalogEntry | null {
  if (explicit) {
    return catalog.get(explicit) ?? null;
  }
  const admittedForBlock = block.candidates
    .map((c) => catalog.get(c.lcsc))
    .filter((e): e is AdmittedCatalogEntry => Boolean(e));

  if (admittedForBlock.length === 0) return null;

  for (const pref of planBlock.preferredMpns) {
    const pNorm = pref.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const hit = admittedForBlock.find((e) => {
      const mNorm = e.candidate.mpn.toUpperCase().replace(/[^A-Z0-9]/g, "");
      return mNorm === pNorm || mNorm.includes(pNorm) || pNorm.includes(mNorm);
    });
    if (hit) return hit;
  }
  return admittedForBlock[0]!;
}

function pickAdmittedFromIds(
  ids: readonly LcscPartId[],
  catalog: AdmittedCatalog,
  predicate?: (e: AdmittedCatalogEntry) => boolean
): AdmittedCatalogEntry[] {
  const pool =
    ids.length > 0
      ? ids.map((id) => catalog.get(id)).filter((e): e is AdmittedCatalogEntry => Boolean(e))
      : [...catalog.values()];
  return predicate ? pool.filter(predicate) : pool;
}

function resolveNetVoltageEstimate(
  netName: string | undefined,
  plan: BoardPlan,
  railVoltageHints: Map<string, number>
): number {
  if (!netName) return 3.3;
  const direct = railVoltageHints.get(netName);
  if (direct !== undefined) return direct;
  const upper = netName.toUpperCase();
  if (upper.includes("VBUS") || upper === "5V" || upper.includes("5V0")) return 5.0;
  if (upper.includes("12V")) return 12.0;
  if (upper.includes("24V")) return 24.0;
  if (upper.includes("3V3") || upper.includes("3.3V")) return 3.3;
  return plan.input.nominalV <= 5.5 ? 3.3 : 3.3;
}

export function expandBoardPlan(
  plan: BoardPlan,
  catalog: AdmittedCatalog,
  options: ExpandBoardPlanOptions = {}
): ExpandBoardPlanResult {
  const components: ComponentContract[] = [];
  const bindings: ComponentBinding[] = [];
  const designatorMap: Record<string, string> = {};
  const footprintSizeMmByDesignator: Record<string, { w: number; h: number }> = {};
  const counters = new Map<string, number>();

  function nextDesignator(role: ComponentRole): string {
    const pfx = prefixForRole(role);
    const n = (counters.get(pfx) ?? 0) + 1;
    counters.set(pfx, n);
    return `${pfx}${n}`;
  }

  // First pass: estimate rail voltages from power_out blocks so calculators (LED, I2C, Buck) know rail voltages
  const railVoltageHints = new Map<string, number>();
  const railToleranceHints = new Map<string, number>();
  for (const pb of plan.blocks) {
    if (pb.kind === "usb_c_sink") {
      const vbus = pb.ports.vbus || "VBUS";
      railVoltageHints.set(vbus, 5.0);
      railToleranceHints.set(vbus, 10);
    } else if (pb.kind === "dc_input") {
      const vin = pb.ports.vin || "VIN";
      const nom = Number(pb.params.nominalVoltageV ?? plan.input.nominalV);
      const tolPct =
        plan.input.nominalV > 0
          ? Math.round(
              (Math.max(
                Math.abs(plan.input.maxV - plan.input.nominalV),
                Math.abs(plan.input.nominalV - plan.input.minV)
              ) /
                plan.input.nominalV) *
                100
            ) || 10
          : 10;
      railVoltageHints.set(vin, nom);
      railToleranceHints.set(vin, tolPct);
    } else if (pb.kind === "ldo" || pb.kind === "buck") {
      const voutNet = pb.ports.vout || "3V3";
      const voutV = Number(pb.params.voutV ?? 3.3);
      railVoltageHints.set(voutNet, voutV);
      railToleranceHints.set(voutNet, 5);
    }
  }

  // Track block metadata for interface, power-rail, and requirement assembly
  const blockPrimaryDesignator = new Map<string, string>();
  const blockAllDesignators = new Map<string, string[]>();
  const blockAllNets = new Map<string, Set<string>>();
  const blockSelectedEntry = new Map<string, AdmittedCatalogEntry>();
  const blockEffectivePorts = new Map<string, Record<string, string>>();
  const blockLedCurrentMa = new Map<string, number>();

  function recordBlockRef(blockId: string, des: string, nets: string[]) {
    const dList = blockAllDesignators.get(blockId) ?? [];
    if (!dList.includes(des)) dList.push(des);
    blockAllDesignators.set(blockId, dList);
    const nSet = blockAllNets.get(blockId) ?? new Set<string>();
    for (const n of nets) {
      if (n) nSet.add(n);
    }
    blockAllNets.set(blockId, nSet);
  }

  function addTwoPinPassive(args: {
    ownerBlockId: string;
    componentId: string;
    role: "resistor" | "capacitor" | "inductor";
    entry: AdmittedCatalogEntry;
    net1: string;
    net2: string;
    valueText: string;
    evidence: EvidenceRef[];
    decouplesComponentId?: string;
    decouplesLogicalPin?: string;
  }): string {
    const des = nextDesignator(args.role);
    designatorMap[args.componentId] = des;
    const primary = args.entry.snapshot.matches[0]!;
    const bound = args.entry.verification.boundPins;
    const p1 = bound[0] ?? { logical: "p1", pinId: "1", pinNumber: "1", padNumber: "1" };
    const p2 = bound[1] ?? { logical: "p2", pinId: "2", pinNumber: "2", padNumber: "2" };

    components.push({
      designator: des,
      role: args.role,
      mpn: { required: args.entry.candidate.mpn, evidence: args.evidence },
      lcscPartNumber: { required: args.entry.lcsc, evidence: args.evidence },
      deviceUuid: primary.uuid,
      libraryUuid: primary.libraryUuid,
      footprintName: { required: primary.footprint?.name ?? args.entry.candidate.packages[0] ?? "", evidence: args.evidence },
      valueText: { required: args.valueText, evidence: args.evidence },
      ...(args.entry.candidate.assemblyTier ? { assemblyTier: args.entry.candidate.assemblyTier } : {}),
      ...(args.entry.candidate.resistorSpec ? { resistorSpec: { ...args.entry.candidate.resistorSpec } } : {}),
      ...(args.entry.candidate.capacitorSpec ? { capacitorSpec: { ...args.entry.candidate.capacitorSpec } } : {}),
      ...(args.entry.candidate.inductorSpec ? { inductorSpec: { ...args.entry.candidate.inductorSpec } } : {}),
      pins: [
        makePin(p1.pinNumber, p1.padNumber, p1.pinNumber, "passive", args.net1, args.evidence),
        makePin(p2.pinNumber, p2.padNumber, p2.pinNumber, "passive", args.net2, args.evidence),
      ],
    });

    footprintSizeMmByDesignator[des] = args.entry.footprintSizeMm;
    bindings.push({
      instanceId: `${args.ownerBlockId}:${args.componentId}`,
      componentId: args.componentId,
      ownerBlockId: args.ownerBlockId,
      ...(args.decouplesComponentId ? { decouplesComponentId: args.decouplesComponentId } : {}),
      ...(args.decouplesLogicalPin ? { decouplesLogicalPin: args.decouplesLogicalPin } : {}),
      lcsc: args.entry.lcsc,
      deviceUuid: primary.uuid,
      libraryUuid: primary.libraryUuid,
      symbolUuid: primary.symbol?.uuid ?? "",
      symbolLibraryUuid: primary.symbol?.libraryUuid ?? primary.libraryUuid,
      footprintUuid: primary.footprint?.uuid ?? "",
      footprintLibraryUuid: primary.footprint?.libraryUuid ?? primary.libraryUuid,
      pins: bound,
      geometryHash: args.entry.snapshot.geometryHash,
    });
    recordBlockRef(args.ownerBlockId, des, [args.net1, args.net2]);
    return des;
  }

  // Main pass over plan.blocks in plan order
  for (const pb of plan.blocks) {
    const def = FUNCTIONAL_BLOCK_MAP.get(pb.kind);
    if (!def) {
      return {
        ok: false,
        errorCode: "INVALID_BLOCK",
        blockId: pb.id,
        detail: `Unknown block kind "${pb.kind}"`,
      };
    }

    // Build effective port map with safe defaults for internal nodes
    const ports: Record<string, string> = { ...pb.ports };
    if (!ports.gnd) ports.gnd = "GND";
    if (pb.kind === "usb_c_sink") {
      if (!ports.vbus) ports.vbus = "VBUS";
      if (!ports.cc1) ports.cc1 = "USB_CC1";
      if (!ports.cc2) ports.cc2 = "USB_CC2";
    } else if (pb.kind === "mcu_min") {
      if (!ports.nrst) ports.nrst = "MCU_NRST";
      if (!ports.boot0 && ports.swclk) ports.boot0 = ports.swclk;
      if (!ports.boot0) ports.boot0 = "MCU_BOOT0";
    } else if (pb.kind === "led") {
      if (!ports.anode) ports.anode = `${pb.id.toUpperCase()}_ANODE`;
    } else if (pb.kind === "buck") {
      if (!ports.sw) ports.sw = `${pb.id.toUpperCase()}_SW`;
      if (!ports.fb) ports.fb = `${pb.id.toUpperCase()}_FB`;
      if (!ports.boot) ports.boot = `${pb.id.toUpperCase()}_BOOT`;
    }
    blockEffectivePorts.set(pb.id, ports);

    // Pure-support network blocks (`i2c_pullup`, `decoupling`) expand directly into passives
    if (pb.kind === "i2c_pullup") {
      const speedHz = Number(pb.params.speedHz ?? 400_000);
      const busCapPf = Number(pb.params.estimatedBusCapPf ?? 120);
      const vpuNet = ports.vpu || "3V3";
      const vpuV = resolveNetVoltageEstimate(vpuNet, plan, railVoltageHints);
      const trMaxNs = speedHz <= 100_000 ? 1000 : speedHz <= 400_000 ? 300 : 120;
      const rMin = (vpuV - 0.4) / 0.003;
      const rMax = (trMaxNs * 1e-9) / (0.8473 * busCapPf * 1e-12);

      const rule = def.support[0]!;
      const validRes = pickAdmittedFromIds(rule.candidateIds, catalog, (e) => {
        const r = e.candidate.resistorSpec?.resistanceOhms;
        return r !== undefined && r >= rMin && r <= rMax;
      }).sort(
        (a, b) =>
          Math.abs(a.candidate.resistorSpec!.resistanceOhms - 1500) -
          Math.abs(b.candidate.resistorSpec!.resistanceOhms - 1500)
      );
      if (validRes.length === 0) {
        return {
          ok: false,
          errorCode: "SUPPORT_UNSATISFIED",
          blockId: pb.id,
          ruleId: rule.id,
          detail: `No admitted I2C pull-up resistor satisfies [${Math.round(rMin)}Ω, ${Math.round(rMax)}Ω] at ${speedHz / 1000}kHz`,
        };
      }
      const chosen = validRes[0]!;
      const valText = formatOhms(chosen.candidate.resistorSpec!.resistanceOhms);
      addTwoPinPassive({
        ownerBlockId: pb.id,
        componentId: `${pb.id}.r_scl`,
        role: "resistor",
        entry: chosen,
        net1: ports.scl || "I2C_SCL",
        net2: vpuNet,
        valueText: valText,
        evidence: rule.evidence,
      });
      addTwoPinPassive({
        ownerBlockId: pb.id,
        componentId: `${pb.id}.r_sda`,
        role: "resistor",
        entry: chosen,
        net1: ports.sda || "I2C_SDA",
        net2: vpuNet,
        valueText: valText,
        evidence: rule.evidence,
      });
      continue;
    }

    if (pb.kind === "decoupling") {
      const rule = def.support[0]!;
      const validCap = pickAdmittedFromIds(rule.candidateIds, catalog, (e) =>
        Boolean(e.candidate.capacitorSpec)
      );
      if (validCap.length === 0) {
        return {
          ok: false,
          errorCode: "SUPPORT_UNSATISFIED",
          blockId: pb.id,
          ruleId: rule.id,
          detail: "No admitted decoupling capacitor found in catalog",
        };
      }
      const chosen = validCap[0]!;
      addTwoPinPassive({
        ownerBlockId: pb.id,
        componentId: `${pb.id}.cap`,
        role: "capacitor",
        entry: chosen,
        net1: ports.rail || "3V3",
        net2: ports.gnd || "GND",
        valueText: formatCapValue(chosen),
        evidence: rule.evidence,
      });
      continue;
    }

    // Primary-device block
    const selected = selectDefaultAdmittedForBlock(
      def,
      pb,
      catalog,
      options.selectedLcscByBlockId?.[pb.id]
    );
    if (!selected) {
      return {
        ok: false,
        errorCode: "CANDIDATE_NOT_ADMITTED",
        blockId: pb.id,
        detail: `No verified+admitted candidate available for block "${pb.id}" (${pb.kind})`,
      };
    }

    blockSelectedEntry.set(pb.id, selected);
    const primaryMatch = selected.snapshot.matches[0]!;
    const primaryCompId = `${pb.id}.primary`;
    const primaryDes = nextDesignator(def.role);
    designatorMap[primaryCompId] = primaryDes;
    blockPrimaryDesignator.set(pb.id, primaryDes);

    const cand = selected.candidate;
    const symPinByNumber = new Map(selected.symbolGeometry.pins.map((p) => [p.pinNumber, p]));
    const pinContractsByNumber = new Map<string, PinContract>();
    const boundPins = selected.verification.boundPins;
    const primaryNets: string[] = [];

    if (pb.kind === "swd" || pb.kind === "uart_header" || pb.kind === "dc_input") {
      let tokens: string[];
      if (pb.kind === "swd") {
        tokens = ["VREF", "SWDIO", "SWCLK", "GND"];
      } else if (pb.kind === "uart_header") {
        const defaultPinout =
          pb.params.exposeVref === false ? "GND,TXD,RXD,NC" : "GND,TXD,RXD,VREF";
        tokens = String(pb.params.pinout ?? defaultPinout)
          .split(",")
          .map((t) => t.trim().toUpperCase())
          .filter(Boolean);
        for (const t of tokens) {
          if (!(UART_HEADER_PINOUT_TOKENS as readonly string[]).includes(t)) {
            return {
              ok: false,
              errorCode: "INVALID_BLOCK",
              blockId: pb.id,
              detail: `Illegal uart_header pinout token "${t}"`,
            };
          }
        }
      } else {
        tokens = String(pb.params.pinout ?? "VIN,VIN,GND,GND")
          .split(",")
          .map((t) => t.trim().toUpperCase())
          .filter(Boolean);
        for (const t of tokens) {
          if (!(DC_INPUT_PINOUT_TOKENS as readonly string[]).includes(t)) {
            return {
              ok: false,
              errorCode: "INVALID_BLOCK",
              blockId: pb.id,
              detail: `Illegal dc_input pinout token "${t}"`,
            };
          }
        }
      }

      for (let i = 0; i < boundPins.length; i++) {
        const bp = boundPins[i]!;
        const tok = tokens[i] ?? "NC";
        let net: string | undefined;
        let eType: PinContract["electricalType"] = "nc";

        if (tok === "GND") {
          net = ports.gnd || "GND";
          eType = "gnd";
        } else if (tok === "VREF") {
          if (pb.kind === "uart_header" && pb.params.exposeVref === false) {
            eType = "nc";
          } else {
            net = ports.vref || "3V3";
            eType = pb.kind === "swd" ? "power_in" : "passive";
          }
        } else if (tok === "SWDIO") {
          net = ports.swdio;
          eType = "digital_bidir";
        } else if (tok === "SWCLK") {
          net = ports.swclk;
          eType = "digital_in";
        } else if (tok === "TXD") {
          net = ports.txd;
          eType = "passive";
        } else if (tok === "RXD") {
          net = ports.rxd;
          eType = "passive";
        } else if (tok === "VIN") {
          net = ports.vin || "VIN";
          eType = "power_out";
        } else {
          eType = "nc";
        }

        if (net) primaryNets.push(net);
        pinContractsByNumber.set(
          bp.pinNumber,
          makePin(bp.pinNumber, bp.padNumber, bp.pinNumber, eType, net, cand.evidence)
        );
      }
    } else {
      const selectorByLogical = new Map(cand.selectors.map((s) => [s.logical, s]));
      for (const bp of boundPins) {
        const sel = selectorByLogical.get(bp.logical);
        if (!sel) continue;
        const portName = cand.portMap?.[bp.logical] ?? bp.logical;

        // Skip USB D+/D- on usb_c_sink if dataEnabled is explicitly false
        if (
          pb.kind === "usb_c_sink" &&
          pb.params.dataEnabled === false &&
          (portName === "dp" || portName === "dn")
        ) {
          continue;
        }

        let net: string | undefined;
        if (bp.logical === "gnd" || bp.logical === "shield" || bp.logical === "ep" || portName === "gnd") {
          net = ports.gnd || "GND";
        } else if (pb.kind === "led" && bp.logical === "cathode") {
          net = ports.gnd || "GND";
        } else if (pb.kind === "led" && bp.logical === "anode") {
          net = ports.anode;
        } else if (pb.kind === "ldo" && bp.logical === "en" && !ports.en) {
          // Tie active-high LDO CE/EN pin to VIN when not externally controlled
          net = ports.vin;
        } else if (pb.kind === "buck" && bp.logical === "en" && !ports.en) {
          // TPS54302 EN pin has internal pull-up current source; leave floating (NC) when unused
          if (cand.capabilities.includes("en_floating_auto_enable")) {
            pinContractsByNumber.set(
              bp.pinNumber,
              makePin(bp.pinNumber, bp.padNumber, symPinByNumber.get(bp.pinNumber)?.pinName ?? bp.logical, "nc", undefined, sel.evidence)
            );
          }
          continue;
        } else {
          net = ports[portName];
        }

        if (!net) {
          continue;
        }

        // Deduplicate physical pins (e.g., STM32G030 PA14-BOOT0 shared by swclk & boot0)
        if (pinContractsByNumber.has(bp.pinNumber)) {
          continue;
        }

        primaryNets.push(net);
        const symPin = symPinByNumber.get(bp.pinNumber);
        const logicalName =
          symPin && symPin.pinName && !/^\d+$/.test(symPin.pinName)
            ? symPin.pinName
            : bp.logical.toUpperCase();

        pinContractsByNumber.set(
          bp.pinNumber,
          makePin(bp.pinNumber, bp.padNumber, logicalName, sel.electrical, net, sel.evidence, {
            ...(sel.functionId ? { datasheetFunction: sel.functionId } : {}),
            ...(sel.voltageDomainV ? { voltageDomainV: sel.voltageDomainV } : {}),
            ...(sel.requiresThermalPadGnd ? { requiresThermalPadGnd: true } : {}),
          })
        );
      }
    }

    // Clone regulatorSpec with plan's configured voutV for adjustable Bucks
    const regulatorSpec = cand.regulatorSpec
      ? {
          ...cand.regulatorSpec,
          ...(pb.kind === "buck" && pb.params.voutV !== undefined
            ? { voutV: Number(pb.params.voutV) }
            : {}),
        }
      : undefined;

    const mcuSpec = cand.mcuSpec
      ? {
          ...cand.mcuSpec,
          requiresSwdHeader: plan.blocks.some((b) => b.kind === "swd"),
        }
      : undefined;

    const valueText =
      pb.kind === "swd"
        ? "SWD_1x4P"
        : pb.kind === "led"
          ? `${String(pb.params.color ?? "green").toUpperCase()}_LED`
          : cand.mpn;

    components.push({
      designator: primaryDes,
      role: def.role,
      mpn: { required: cand.mpn, evidence: cand.evidence },
      lcscPartNumber: { required: selected.lcsc, evidence: cand.evidence },
      deviceUuid: primaryMatch.uuid,
      libraryUuid: primaryMatch.libraryUuid,
      footprintName: {
        required: primaryMatch.footprint?.name ?? cand.packages[0] ?? "",
        evidence: cand.evidence,
      },
      valueText: { required: valueText, evidence: cand.evidence },
      ...(cand.assemblyTier ? { assemblyTier: cand.assemblyTier } : {}),
      ...(cand.maxCurrentDrawMa !== undefined ? { maxCurrentDrawMa: cand.maxCurrentDrawMa } : {}),
      ...(regulatorSpec ? { regulatorSpec } : {}),
      ...(mcuSpec ? { mcuSpec } : {}),
      ...(cand.usbSpec ? { usbSpec: { ...cand.usbSpec } } : {}),
      pins: [...pinContractsByNumber.values()],
    });

    footprintSizeMmByDesignator[primaryDes] = selected.footprintSizeMm;
    bindings.push({
      instanceId: `${pb.id}:primary`,
      componentId: primaryCompId,
      ownerBlockId: pb.id,
      lcsc: selected.lcsc,
      deviceUuid: primaryMatch.uuid,
      libraryUuid: primaryMatch.libraryUuid,
      symbolUuid: primaryMatch.symbol?.uuid ?? "",
      symbolLibraryUuid: primaryMatch.symbol?.libraryUuid ?? primaryMatch.libraryUuid,
      footprintUuid: primaryMatch.footprint?.uuid ?? "",
      footprintLibraryUuid: primaryMatch.footprint?.libraryUuid ?? primaryMatch.libraryUuid,
      pins: boundPins,
      geometryHash: selected.snapshot.geometryHash,
    });
    recordBlockRef(pb.id, primaryDes, primaryNets);

    // Expand support rules attached to this primary block
    const supportErr = expandBlockSupportRules({
      def,
      pb,
      ports,
      selected,
      primaryCompId,
      primaryDes,
      plan,
      catalog,
      railVoltageHints,
      addTwoPinPassive,
      blockLedCurrentMa,
    });
    if (supportErr) {
      return supportErr;
    }
  }

  // Build power rails with upstream current accumulation
  const powerRails = buildPowerRails(
    plan,
    components,
    blockPrimaryDesignator,
    blockSelectedEntry,
    blockEffectivePorts,
    railVoltageHints,
    railToleranceHints,
    blockLedCurrentMa
  );

  // Build protocol interfaces matching VEMRE E01/E02/E03/E09 expectations
  const interfaces = buildInterfaces(
    plan,
    components,
    blockPrimaryDesignator,
    blockEffectivePorts,
    railVoltageHints
  );

  // Build requirement traceability clauses from plan.blocks[].reqIds
  const requirements = buildRequirements(
    plan,
    blockAllDesignators,
    blockAllNets,
    options.requirementTextByReqId
  );

  const contract: HardwareContractDocument = {
    schemaVersion: "0.1.0",
    projectName: options.projectName ?? `vb-plan-${plan.family}`,
    mode: "synthesis",
    boardConstraints: {
      layers: plan.board.layers,
      maxWidthMm: plan.board.widthMm,
      maxHeightMm: plan.board.heightMm,
      copperWeightOz: plan.board.copperOz,
      ambientTempC: plan.board.ambientC,
    },
    powerRails,
    interfaces,
    components,
    requirements,
    violations: [],
    proposedEcoPlan: [],
  };

  return {
    ok: true,
    contract,
    bindings,
    designatorMap,
    footprintSizeMmByDesignator,
  };
}

function expandBlockSupportRules(ctx: {
  def: FunctionalBlock;
  pb: PlanBlock;
  ports: Record<string, string>;
  selected: AdmittedCatalogEntry;
  primaryCompId: string;
  primaryDes: string;
  plan: BoardPlan;
  catalog: AdmittedCatalog;
  railVoltageHints: Map<string, number>;
  addTwoPinPassive: (args: {
    ownerBlockId: string;
    componentId: string;
    role: "resistor" | "capacitor" | "inductor";
    entry: AdmittedCatalogEntry;
    net1: string;
    net2: string;
    valueText: string;
    evidence: EvidenceRef[];
    decouplesComponentId?: string;
    decouplesLogicalPin?: string;
  }) => string;
  blockLedCurrentMa: Map<string, number>;
}): Extract<ExpandBoardPlanResult, { ok: false }> | null {
  const { def, pb, ports, selected, primaryCompId, plan, catalog, railVoltageHints, addTwoPinPassive } = ctx;

  for (const rule of def.support) {
    // Check optional rule condition against block params/defaults
    if (rule.condition) {
      let condOk = true;
      for (const [k, expected] of Object.entries(rule.condition)) {
        const actual = pb.params[k] ?? def.parameters[k]?.default;
        if (actual !== expected) {
          condOk = false;
          break;
        }
      }
      if (!condOk) continue;
    }

    if (rule.calculator === "led_series_resistor") {
      const driveNet = ports[rule.ports[0]!] ?? ports.drive;
      const anodeNet = ports[rule.ports[1]!] ?? ports.anode;
      if (!driveNet || !anodeNet) continue;

      const vDrive = resolveNetVoltageEstimate(driveNet, plan, railVoltageHints);
      const vf = 2.0;
      const targetMa = 1.3;
      const candidates = pickAdmittedFromIds(rule.candidateIds, catalog, (e) => {
        const r = e.candidate.resistorSpec?.resistanceOhms;
        if (!r || r <= 0) return false;
        const iMa = ((vDrive - vf) / r) * 1000;
        return iMa >= 0.3 && iMa <= 10.0;
      }).sort((a, b) => {
        const ia = ((vDrive - vf) / a.candidate.resistorSpec!.resistanceOhms) * 1000;
        const ib = ((vDrive - vf) / b.candidate.resistorSpec!.resistanceOhms) * 1000;
        return Math.abs(ia - targetMa) - Math.abs(ib - targetMa);
      });

      if (candidates.length === 0) {
        return {
          ok: false,
          errorCode: "SUPPORT_UNSATISFIED",
          blockId: pb.id,
          ruleId: rule.id,
          detail: `No admitted LED current-limiting resistor keeps I_LED in [0.3, 10]mA at V_drive=${vDrive}V`,
        };
      }
      const chosen = candidates[0]!;
      const rOhms = chosen.candidate.resistorSpec!.resistanceOhms;
      ctx.blockLedCurrentMa.set(pb.id, ((vDrive - vf) / rOhms) * 1000);
      addTwoPinPassive({
        ownerBlockId: pb.id,
        componentId: `${pb.id}.${rule.id}`,
        role: "resistor",
        entry: chosen,
        net1: driveNet,
        net2: anodeNet,
        valueText: formatOhms(rOhms),
        evidence: rule.evidence,
      });
      continue;
    }

    if (rule.calculator === "buck_fb_divider") {
      const regSpec = selected.candidate.regulatorSpec;
      const vref = regSpec?.vrefV;
      const voutTarget = Number(pb.params.voutV ?? regSpec?.voutV ?? 3.3);
      if (!vref) {
        return {
          ok: false,
          errorCode: "SUPPORT_UNSATISFIED",
          blockId: pb.id,
          ruleId: rule.id,
          detail: `Buck candidate ${selected.lcsc} missing datasheet vrefV for feedback divider`,
        };
      }

      const pool = pickAdmittedFromIds(rule.candidateIds, catalog, (e) =>
        Boolean(e.candidate.resistorSpec?.resistanceOhms)
      );
      let bestPair: { top: AdmittedCatalogEntry; bot: AdmittedCatalogEntry; relErr: number } | null = null;
      for (const rBot of pool) {
        for (const rTop of pool) {
          const vCalc =
            vref *
            (1 +
              rTop.candidate.resistorSpec!.resistanceOhms /
                rBot.candidate.resistorSpec!.resistanceOhms);
          const relErr = Math.abs(vCalc - voutTarget) / voutTarget;
          if (relErr <= 0.02) {
            if (!bestPair || relErr < bestPair.relErr) {
              bestPair = { top: rTop, bot: rBot, relErr };
            }
          }
        }
      }
      if (!bestPair) {
        return {
          ok: false,
          errorCode: "SUPPORT_UNSATISFIED",
          blockId: pb.id,
          ruleId: rule.id,
          detail: `No admitted resistor pair achieves Vout=${voutTarget}V (<=2% error) from Vref=${vref}V`,
        };
      }

      const fbNet = ports.fb!;
      const voutNet = ports.vout!;
      const gndNet = ports.gnd || "GND";
      addTwoPinPassive({
        ownerBlockId: pb.id,
        componentId: `${pb.id}.${rule.id}_top`,
        role: "resistor",
        entry: bestPair.top,
        net1: voutNet,
        net2: fbNet,
        valueText: formatOhms(bestPair.top.candidate.resistorSpec!.resistanceOhms),
        evidence: rule.evidence,
      });
      addTwoPinPassive({
        ownerBlockId: pb.id,
        componentId: `${pb.id}.${rule.id}_bot`,
        role: "resistor",
        entry: bestPair.bot,
        net1: fbNet,
        net2: gndNet,
        valueText: formatOhms(bestPair.bot.candidate.resistorSpec!.resistanceOhms),
        evidence: rule.evidence,
      });
      continue;
    }

    if (rule.calculator === "buck_inductor_sizing") {
      const regSpec = selected.candidate.regulatorSpec;
      const voutV = Number(pb.params.voutV ?? regSpec?.voutV ?? 3.3);
      const fswKhz = regSpec?.switchingFreqKhz;
      if (!regSpec || !fswKhz) {
        return {
          ok: false,
          errorCode: "SUPPORT_UNSATISFIED",
          blockId: pb.id,
          ruleId: rule.id,
          detail: `Buck candidate ${selected.lcsc} missing switchingFreqKhz for inductor sizing`,
        };
      }
      const vinMax = Math.max(plan.input.maxV, voutV + 1.0);
      const peakMa = Number(pb.params.peakCurrentMa ?? 500);
      // Size ripple against converter CCM design current (max of load peak and 50% converter rating per TI SLVSDG6)
      const iOutDesignA = Math.max(peakMa / 1000, (0.5 * regSpec.maxOutputCurrentMa) / 1000);
      const lCalcUh =
        ((voutV * (vinMax - voutV)) / (vinMax * (fswKhz * 1e3) * 0.4 * iOutDesignA)) * 1e6;
      const lMin = 0.7 * lCalcUh;
      const lMax = 2.0 * lCalcUh;
      const minIsatMa = 1.3 * peakMa;

      const validInds = pickAdmittedFromIds(rule.candidateIds, catalog, (e) => {
        const ind = e.candidate.inductorSpec;
        return (
          ind !== undefined &&
          ind.inductanceUh >= lMin &&
          ind.inductanceUh <= lMax &&
          ind.saturationCurrentMa >= minIsatMa
        );
      }).sort(
        (a, b) =>
          Math.abs(a.candidate.inductorSpec!.inductanceUh - lCalcUh) -
          Math.abs(b.candidate.inductorSpec!.inductanceUh - lCalcUh)
      );

      if (validInds.length === 0) {
        return {
          ok: false,
          errorCode: "SUPPORT_UNSATISFIED",
          blockId: pb.id,
          ruleId: rule.id,
          detail: `No admitted inductor satisfies L in [${lMin.toFixed(1)}, ${lMax.toFixed(1)}]uH and Isat >= ${minIsatMa.toFixed(0)}mA`,
        };
      }

      const chosen = validInds[0]!;
      addTwoPinPassive({
        ownerBlockId: pb.id,
        componentId: `${pb.id}.${rule.id}`,
        role: "inductor",
        entry: chosen,
        net1: ports.sw!,
        net2: ports.vout!,
        valueText: `${chosen.candidate.inductorSpec!.inductanceUh}uH`,
        evidence: rule.evidence,
      });
      continue;
    }

    // Standard 2-terminal passive support rule (decouple, bulk, pulldown, filter, bootstrap)
    const net1 = ports[rule.ports[0]!];
    const net2 = ports[rule.ports[1]!];
    if (!net1 || !net2) continue;

    const isResistor = rule.kind === "pulldown" || rule.kind === "pullup" || rule.kind === "current_limit";
    const role: "resistor" | "capacitor" = isResistor ? "resistor" : "capacitor";
    const pool = pickAdmittedFromIds(rule.candidateIds, catalog, (e) =>
      role === "resistor" ? Boolean(e.candidate.resistorSpec) : Boolean(e.candidate.capacitorSpec)
    );
    if (pool.length === 0) {
      return {
        ok: false,
        errorCode: "SUPPORT_UNSATISFIED",
        blockId: pb.id,
        ruleId: rule.id,
        detail: `No admitted ${role} candidate available for support rule "${rule.id}" on block "${pb.id}"`,
      };
    }

    const chosen = pool[0]!;
    const valueText =
      role === "resistor"
        ? formatOhms(chosen.candidate.resistorSpec!.resistanceOhms)
        : formatCapValue(chosen);

    addTwoPinPassive({
      ownerBlockId: pb.id,
      componentId: `${pb.id}.${rule.id}`,
      role,
      entry: chosen,
      net1,
      net2,
      valueText,
      evidence: rule.evidence,
      ...(rule.kind === "decouple"
        ? { decouplesComponentId: primaryCompId, decouplesLogicalPin: rule.ports[0]! }
        : {}),
    });
  }

  return null;
}

function buildPowerRails(
  plan: BoardPlan,
  components: ComponentContract[],
  blockPrimaryDesignator: Map<string, string>,
  blockSelectedEntry: Map<string, AdmittedCatalogEntry>,
  blockEffectivePorts: Map<string, Record<string, string>>,
  railVoltageHints: Map<string, number>,
  railToleranceHints: Map<string, number>,
  blockLedCurrentMa: Map<string, number>
): PowerRailContract[] {
  const compByDes = new Map(components.map((c) => [c.designator, c]));

  interface RailSeed {
    netName: string;
    nominalVoltageV: number;
    tolerancePct: number;
    sourcePinRef?: string;
    sourceBlockKind: PlanBlock["kind"];
    sourceBlock: PlanBlock;
    upstreamRailNet?: string;
    regSpec?: BlockCandidate["regulatorSpec"];
  }

  const railSeeds = new Map<string, RailSeed>();
  for (const pb of plan.blocks) {
    const des = blockPrimaryDesignator.get(pb.id);
    if (!des) continue;
    const comp = compByDes.get(des);
    const ports = blockEffectivePorts.get(pb.id) ?? {};
    const entry = blockSelectedEntry.get(pb.id);

    if (pb.kind === "usb_c_sink" || pb.kind === "dc_input") {
      const outNet = pb.kind === "usb_c_sink" ? ports.vbus || "VBUS" : ports.vin || "VIN";
      const outPin = comp?.pins.find((p) => p.electricalType === "power_out");
      railSeeds.set(outNet, {
        netName: outNet,
        nominalVoltageV: railVoltageHints.get(outNet) ?? plan.input.nominalV,
        tolerancePct: railToleranceHints.get(outNet) ?? 10,
        sourcePinRef: outPin ? `${des}.${outPin.pinNumber}` : undefined,
        sourceBlockKind: pb.kind,
        sourceBlock: pb,
      });
    } else if (pb.kind === "ldo" || pb.kind === "buck") {
      const outNet = ports.vout || "3V3";
      const inNet = ports.vin;
      const outPin = comp?.pins.find((p) => p.electricalType === "power_out");
      railSeeds.set(outNet, {
        netName: outNet,
        nominalVoltageV: railVoltageHints.get(outNet) ?? Number(pb.params.voutV ?? 3.3),
        tolerancePct: railToleranceHints.get(outNet) ?? 5,
        sourcePinRef: outPin ? `${des}.${outPin.pinNumber}` : undefined,
        sourceBlockKind: pb.kind,
        sourceBlock: pb,
        upstreamRailNet: inNet,
        regSpec: entry?.candidate.regulatorSpec
          ? {
              ...entry.candidate.regulatorSpec,
              voutV: Number(pb.params.voutV ?? entry.candidate.regulatorSpec.voutV),
            }
          : undefined,
      });
    }
  }

  // Compute direct load currents per rail (excluding regulators, which are propagated bottom-up)
  const railContMa = new Map<string, number>();
  const railPeakMa = new Map<string, number>();
  const railLoadRefs = new Map<string, string[]>();

  for (const net of railSeeds.keys()) {
    railContMa.set(net, 0);
    railPeakMa.set(net, 0);
    railLoadRefs.set(net, []);
  }

  for (const comp of components) {
    if (comp.role === "ldo" || comp.role === "dcdc") {
      const inPin = comp.pins.find((p) => p.electricalType === "power_in");
      const inNet = inPin?.connectedNet.required;
      if (inNet && railLoadRefs.has(inNet)) {
        railLoadRefs.get(inNet)!.push(`${comp.designator}.${inPin!.pinNumber}`);
      }
      continue;
    }
    const pwrPins = comp.pins.filter((p) => p.electricalType === "power_in" && p.connectedNet.required);
    const seenNets = new Set<string>();
    for (const p of pwrPins) {
      const net = p.connectedNet.required!;
      if (!railSeeds.has(net)) continue;
      railLoadRefs.get(net)!.push(`${comp.designator}.${p.pinNumber}`);
      if (!seenNets.has(net)) {
        seenNets.add(net);
        const draw = comp.maxCurrentDrawMa ?? 0;
        railContMa.set(net, (railContMa.get(net) ?? 0) + draw);
        railPeakMa.set(net, (railPeakMa.get(net) ?? 0) + Math.ceil(draw * 1.5));
      }
    }
  }

  // Add rail-driven LED current
  for (const pb of plan.blocks) {
    if (pb.kind !== "led") continue;
    const driveNet = blockEffectivePorts.get(pb.id)?.drive;
    if (driveNet && railSeeds.has(driveNet)) {
      const iLed = blockLedCurrentMa.get(pb.id) ?? 2;
      railContMa.set(driveNet, (railContMa.get(driveNet) ?? 0) + iLed);
      railPeakMa.set(driveNet, (railPeakMa.get(driveNet) ?? 0) + iLed);
    }
  }

  // Apply explicit block continuous/peak current parameters if higher than direct sum
  for (const seed of railSeeds.values()) {
    const paramCont = Number(seed.sourceBlock.params.continuousCurrentMa ?? 0);
    const paramPeak = Number(seed.sourceBlock.params.peakCurrentMa ?? 0);
    if (paramCont > (railContMa.get(seed.netName) ?? 0)) {
      railContMa.set(seed.netName, paramCont);
    }
    if (paramPeak > (railPeakMa.get(seed.netName) ?? 0)) {
      railPeakMa.set(seed.netName, paramPeak);
    }
  }

  // Propagate regulator output currents upstream (2 passes cover 2-stage Buck -> LDO)
  for (let pass = 0; pass < 2; pass++) {
    // Recompute propagated totals cleanly from base + downstream
    const addedCont = new Map<string, number>();
    const addedPeak = new Map<string, number>();
    for (const seed of railSeeds.values()) {
      if (!seed.upstreamRailNet || !railSeeds.has(seed.upstreamRailNet)) continue;
      const outCont = Math.max(railContMa.get(seed.netName) ?? 0, 20);
      const outPeak = Math.max(railPeakMa.get(seed.netName) ?? 0, outCont);
      const upSeed = railSeeds.get(seed.upstreamRailNet)!;
      const vinMin = upSeed.nominalVoltageV * (1 - upSeed.tolerancePct / 100);

      let inCont = outCont;
      let inPeak = outPeak;
      if (seed.sourceBlockKind === "buck") {
        const eta = (seed.regSpec?.efficiencyMinPct ?? 87) / 100;
        const vout = seed.nominalVoltageV;
        inCont = (vout * outCont) / Math.max(eta * vinMin, 0.1);
        inPeak = (vout * outPeak) / Math.max(eta * vinMin, 0.1);
      }
      addedCont.set(seed.upstreamRailNet, (addedCont.get(seed.upstreamRailNet) ?? 0) + inCont);
      addedPeak.set(seed.upstreamRailNet, (addedPeak.get(seed.upstreamRailNet) ?? 0) + inPeak);
    }
    for (const [upNet, cVal] of addedCont) {
      railContMa.set(upNet, Math.max(railContMa.get(upNet) ?? 0, Math.ceil(cVal)));
    }
    for (const [upNet, pVal] of addedPeak) {
      railPeakMa.set(upNet, Math.max(railPeakMa.get(upNet) ?? 0, Math.ceil(pVal)));
    }
  }

  const out: PowerRailContract[] = [];
  for (const seed of railSeeds.values()) {
    const cont = Math.max(Math.round(railContMa.get(seed.netName) ?? 20), 20);
    const peak = Math.max(Math.round(railPeakMa.get(seed.netName) ?? cont), cont);
    out.push({
      netName: seed.netName,
      nominalVoltageV: seed.nominalVoltageV,
      tolerancePct: seed.tolerancePct,
      maxPeakCurrentMa: peak,
      continuousCurrentMa: cont,
      maxAllowedDropMv: seed.nominalVoltageV >= 4.5 ? 50 : 40,
      ...(seed.sourcePinRef ? { sourcePinRef: seed.sourcePinRef } : {}),
      loadPinRefs: railLoadRefs.get(seed.netName) ?? [],
    });
  }
  return out;
}

function buildInterfaces(
  plan: BoardPlan,
  components: ComponentContract[],
  blockPrimaryDesignator: Map<string, string>,
  blockEffectivePorts: Map<string, Record<string, string>>,
  railVoltageHints: Map<string, number>
): InterfaceContract[] {
  const out: InterfaceContract[] = [];
  const compByDes = new Map(components.map((c) => [c.designator, c]));

  const usbBlock = plan.blocks.find((b) => b.kind === "usb_c_sink");
  const uartBlock = plan.blocks.find((b) => b.kind === "usb_uart");
  const mcuBlock = plan.blocks.find((b) => b.kind === "mcu_min");
  const swdBlock = plan.blocks.find((b) => b.kind === "swd");
  const i2cPullupBlock = plan.blocks.find((b) => b.kind === "i2c_pullup");
  const sensorBlock = plan.blocks.find((b) => b.kind === "i2c_sensor");

  if (usbBlock) {
    const usbDes = blockPrimaryDesignator.get(usbBlock.id)!;
    const usbComp = compByDes.get(usbDes)!;
    const ports = blockEffectivePorts.get(usbBlock.id)!;
    const cc1Pin = usbComp.pins.find((p) => p.connectedNet.required === ports.cc1)?.pinNumber ?? "A5";
    const cc2Pin = usbComp.pins.find((p) => p.connectedNet.required === ports.cc2)?.pinNumber ?? "B5";
    out.push({
      id: "usbc_sink_0",
      protocol: "USB_C_SINK",
      nets: { vbus: ports.vbus!, cc1: ports.cc1!, cc2: ports.cc2!, gnd: ports.gnd! },
      endpoints: { cc1Pin: `${usbDes}.${cc1Pin}`, cc2Pin: `${usbDes}.${cc2Pin}` },
      parameters: { nominalVoltageV: 5.0, rdOhms: 5100 },
      evidence: usbComp.mpn.evidence,
    });

    if (usbBlock.params.dataEnabled !== false && ports.dp && ports.dn) {
      const bridgeDes = uartBlock ? blockPrimaryDesignator.get(uartBlock.id) : undefined;
      out.push({
        id: "usb2_fs_0",
        protocol: "USB2_FS",
        nets: { dp: ports.dp, dm: ports.dn },
        ...(bridgeDes ? { endpoints: { connector: usbDes, bridge: bridgeDes } } : {}),
        parameters: { speedMbps: 12 },
        evidence: usbComp.mpn.evidence,
      });
    }
  }

  if (uartBlock) {
    const uartDes = blockPrimaryDesignator.get(uartBlock.id)!;
    const uartComp = compByDes.get(uartDes)!;
    const ports = blockEffectivePorts.get(uartBlock.id)!;
    out.push({
      id: "uart_telemetry_0",
      protocol: "UART",
      nets: {
        bridgeTxMcuRx: ports.txd ?? "UART_TX",
        mcuTxBridgeRx: ports.rxd ?? "UART_RX",
      },
      parameters: {
        baudRate: Number(uartBlock.params.baudRate ?? 115200),
        ioVoltageV: Number(uartBlock.params.ioVoltageV ?? 3.3),
      },
      evidence: uartComp.mpn.evidence,
    });
  }

  if (swdBlock && mcuBlock) {
    const swdDes = blockPrimaryDesignator.get(swdBlock.id)!;
    const swdComp = compByDes.get(swdDes)!;
    const ports = blockEffectivePorts.get(swdBlock.id)!;
    out.push({
      id: "swd_debug_0",
      protocol: "SWD",
      nets: {
        vref: ports.vref || "3V3",
        swdio: ports.swdio || "SWD_DIO",
        swclk: ports.swclk || "SWD_CLK_BOOT0",
        gnd: ports.gnd || "GND",
      },
      parameters: { pitchMm: 2.54 },
      evidence: swdComp.mpn.evidence,
    });
  }

  if (i2cPullupBlock || sensorBlock) {
    const srcBlock = i2cPullupBlock ?? sensorBlock!;
    const ports = blockEffectivePorts.get(srcBlock.id)!;
    const speedHz = Number(
      i2cPullupBlock?.params.speedHz ?? sensorBlock?.params.i2cSpeedHz ?? 400_000
    );
    const busCapPf = Number(i2cPullupBlock?.params.estimatedBusCapPf ?? 120);
    const vpuNet = ports.vpu ?? ports.vdd ?? "3V3";
    const vpuV = resolveNetVoltageEstimate(vpuNet, plan, railVoltageHints);
    const evSource = sensorBlock
      ? compByDes.get(blockPrimaryDesignator.get(sensorBlock.id)!)?.mpn.evidence ?? []
      : [];
    out.push({
      id: "i2c_sensor_0",
      protocol: "I2C",
      nets: {
        scl: ports.scl || "I2C_SCL",
        sda: ports.sda || "I2C_SDA",
        vpu: vpuNet,
      },
      parameters: {
        speedHz,
        estimatedBusCapPf: busCapPf,
        vpuV,
        volMaxV: 0.4,
        iolMa: 3.0,
      },
      evidence:
        evSource.length > 0
          ? evSource
          : [
              {
                sourceType: "datasheet",
                documentId: "NXP-UM10204-I2C-Bus-Specification",
                quoteOrFormula: `I2C bus at ${speedHz / 1000}kHz`,
              },
            ],
    });
  }

  return out;
}

function buildRequirements(
  plan: BoardPlan,
  blockAllDesignators: Map<string, string[]>,
  blockAllNets: Map<string, Set<string>>,
  requirementTextByReqId?: Record<string, string>
): RequirementClause[] {
  const out: RequirementClause[] = [
    {
      reqId: "REQ-BOARD",
      category: "board",
      title: `PCB 尺寸与叠层约束 (${plan.board.widthMm}×${plan.board.heightMm}mm)`,
      specification: `板框 ${plan.board.widthMm}×${plan.board.heightMm}mm, ${plan.board.layers}L ${plan.board.copperOz}oz, Ta=${plan.board.ambientC}°C`,
      evidence: [
        {
          sourceType: "user_spec",
          documentId: "User-Hardware-Specification",
          quoteOrFormula: `Board ${plan.board.widthMm}x${plan.board.heightMm}mm ${plan.board.layers}L ${plan.board.copperOz}oz`,
        },
      ],
    },
  ];

  const grouped = new Map<
    string,
    { blockKinds: Set<string>; designators: Set<string>; nets: Set<string> }
  >();
  for (const pb of plan.blocks) {
    const desList = blockAllDesignators.get(pb.id) ?? [];
    const netSet = blockAllNets.get(pb.id) ?? new Set<string>();
    for (const reqId of pb.reqIds) {
      const g = grouped.get(reqId) ?? {
        blockKinds: new Set<string>(),
        designators: new Set<string>(),
        nets: new Set<string>(),
      };
      g.blockKinds.add(pb.kind);
      for (const d of desList) g.designators.add(d);
      for (const n of netSet) g.nets.add(n);
      grouped.set(reqId, g);
    }
  }

  for (const [reqId, g] of grouped) {
    const quote =
      requirementTextByReqId?.[reqId] ??
      `Satisfied by functional blocks [${[...g.blockKinds].join(", ")}]`;
    const category: RequirementClause["category"] =
      g.blockKinds.has("i2c_sensor")
        ? "sensor"
        : g.blockKinds.has("mcu_min")
          ? "compute"
          : g.blockKinds.has("swd")
            ? "debug"
            : g.blockKinds.has("led")
              ? "ui"
              : g.blockKinds.has("ldo") || g.blockKinds.has("buck") || g.blockKinds.has("dc_input")
                ? "power"
                : "interface";

    out.push({
      reqId,
      category,
      title: `功能需求 ${reqId} (${[...g.blockKinds].join(" + ")})`,
      specification: quote,
      requiredDesignators: [...g.designators],
      requiredNets: [...g.nets],
      evidence: [
        {
          sourceType: "user_spec",
          documentId: "User-Hardware-Specification",
          quoteOrFormula: quote,
        },
      ],
    });
  }

  return out;
}

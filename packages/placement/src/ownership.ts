/**
 * @veriboard/placement/ownership
 * Designator-invariant passive ownership derivation and IC power-pin decoupling pairing.
 *
 * Invariant: NEVER reads, compares, sorts by, or branches on component designator literals.
 * All tie-breaking uses structural electrical signatures, stable sidecar `componentId`s,
 * and input component positions.
 */

import type { ComponentBinding } from "../../block-library/src/types.ts";
import type {
  ComponentContract,
  ComponentRole,
  HardwareContractDocument,
  PinContract,
} from "../../contract-ir/src/index.ts";

export interface DeriveOwnershipOptions {
  bindings?: readonly ComponentBinding[];
  designatorByComponentId?: Readonly<Record<string, string>>;
}

export interface DecouplingPair {
  cap: string;
  ic: string;
  powerPin: string;
  powerPad?: string;
  gndPin?: string;
  railNet: string;
}

export interface UnpairedPowerPin {
  ic: string;
  powerPin: string;
  railNet: string;
}

export interface OwnershipResult {
  ownerByDesignator: Map<string, string | null>;
  decouplingPairs: DecouplingPair[];
  unpairedPowerPins: UnpairedPowerPin[];
}

export const IC_ROLES: ReadonlySet<ComponentRole> = new Set<ComponentRole>([
  "mcu",
  "sensor",
  "usb_uart_bridge",
  "ldo",
  "dcdc",
  "esd_diode",
]);

export const PRIMARY_ROLES: ReadonlySet<ComponentRole> = new Set<ComponentRole>([
  ...IC_ROLES,
  "usb_c_receptacle",
  "header",
  "led",
]);

const DECOUPLING_TARGET_ROLES: ReadonlyMap<ComponentRole, number> = new Map<
  ComponentRole,
  number
>([
  ["mcu", 0],
  ["usb_uart_bridge", 1],
  ["sensor", 2],
  ["dcdc", 3],
]);

const OWNER_ROLE_AFFINITY: ReadonlyMap<ComponentRole, number> = new Map<
  ComponentRole,
  number
>([
  ["esd_diode", 0],
  ["usb_c_receptacle", 1],
  ["dcdc", 2],
  ["ldo", 3],
  ["led", 4],
  ["sensor", 5],
  ["usb_uart_bridge", 6],
  ["mcu", 7],
  ["header", 8],
]);

export function isGroundNetName(net: string | undefined): boolean {
  if (!net) return false;
  const u = net.trim().toUpperCase();
  return (
    u === "GND" ||
    u === "VSS" ||
    u === "PGND" ||
    u === "AGND" ||
    u === "DGND" ||
    u === "0V"
  );
}

/**
 * Computes a canonical structural key independent of designator names.
 */
export function computeStructuralKey(
  comp: ComponentContract,
  binding?: ComponentBinding
): string {
  const pinSig = comp.pins
    .map(
      (p) =>
        `${p.pinNumber}:${p.electricalType}:${(p.connectedNet.required ?? "").trim()}`
    )
    .sort()
    .join(",");
  return [
    comp.role,
    comp.lcscPartNumber.required ?? "",
    comp.mpn.required ?? "",
    comp.valueText.required ?? "",
    pinSig,
    binding?.componentId ?? "",
  ].join("|");
}

function compareNaturalPinToken(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isInteger(na) && Number.isInteger(nb) && String(na) === a && String(nb) === b) {
    return na - nb;
  }
  return a.localeCompare(b, "en", { numeric: true });
}

function getComponentNonGndNets(comp: ComponentContract): Set<string> {
  const out = new Set<string>();
  for (const p of comp.pins) {
    const net = p.connectedNet.required?.trim();
    if (net && p.electricalType !== "nc" && !isGroundNetName(net)) {
      out.add(net);
    }
  }
  return out;
}

function collectPowerRailNets(contract: HardwareContractDocument): Set<string> {
  const rails = new Set<string>(contract.powerRails.map((r) => r.netName.trim()).filter(Boolean));
  for (const comp of contract.components) {
    for (const p of comp.pins) {
      const net = p.connectedNet.required?.trim();
      if (
        net &&
        !isGroundNetName(net) &&
        (p.electricalType === "power_in" || p.electricalType === "power_out")
      ) {
        rails.add(net);
      }
    }
  }
  return rails;
}

function extractRailToGndCapRail(
  comp: ComponentContract,
  powerRailNets: ReadonlySet<string>
): string | null {
  if (comp.role !== "capacitor" || comp.pins.length !== 2) return null;
  const n0 = comp.pins[0]?.connectedNet.required?.trim() ?? "";
  const n1 = comp.pins[1]?.connectedNet.required?.trim() ?? "";
  if (!n0 || !n1) return null;
  if (isGroundNetName(n0) && !isGroundNetName(n1) && powerRailNets.has(n1)) {
    return n1;
  }
  if (isGroundNetName(n1) && !isGroundNetName(n0) && powerRailNets.has(n0)) {
    return n0;
  }
  return null;
}

function regulatorOutputsRail(
  comp: ComponentContract,
  railNet: string,
  allComponents: readonly ComponentContract[]
): boolean {
  if (comp.role !== "ldo" && comp.role !== "dcdc") return false;
  const outNets = new Set<string>();
  for (const p of comp.pins) {
    const n = p.connectedNet.required?.trim();
    if (n && p.electricalType === "power_out") {
      outNets.add(n);
    }
  }
  if (outNets.has(railNet)) return true;
  if (comp.role === "dcdc") {
    for (const ind of allComponents) {
      if (ind.role !== "inductor") continue;
      const indNets = ind.pins
        .map((p) => p.connectedNet.required?.trim() ?? "")
        .filter(Boolean);
      if (indNets.some((n) => outNets.has(n)) && indNets.includes(railNet)) {
        return true;
      }
    }
  }
  return false;
}

export function deriveOwnership(
  contract: HardwareContractDocument,
  opts: DeriveOwnershipOptions = {}
): OwnershipResult {
  const bindingByDes = new Map<string, ComponentBinding>();
  const primaryDesByBlockId = new Map<string, string>();
  const compByDes = new Map<string, { comp: ComponentContract; idx: number }>();

  contract.components.forEach((comp, idx) => {
    compByDes.set(comp.designator, { comp, idx });
  });

  if (opts.bindings && opts.designatorByComponentId) {
    for (const b of opts.bindings) {
      const des = opts.designatorByComponentId[b.componentId];
      if (!des) continue;
      bindingByDes.set(des, b);
      const entry = compByDes.get(des);
      if (entry && PRIMARY_ROLES.has(entry.comp.role)) {
        if (!primaryDesByBlockId.has(b.ownerBlockId) || b.componentId.endsWith(".primary")) {
          primaryDesByBlockId.set(b.ownerBlockId, des);
        }
      }
    }
  }

  const structKeyByDes = new Map<string, string>();
  for (const comp of contract.components) {
    structKeyByDes.set(
      comp.designator,
      computeStructuralKey(comp, bindingByDes.get(comp.designator))
    );
  }

  const compareCompsDeterministic = (
    a: { comp: ComponentContract; idx: number },
    b: { comp: ComponentContract; idx: number }
  ): number => {
    const ka = structKeyByDes.get(a.comp.designator) ?? "";
    const kb = structKeyByDes.get(b.comp.designator) ?? "";
    if (ka !== kb) return ka < kb ? -1 : 1;
    return a.idx - b.idx;
  };

  const primaries = contract.components
    .map((comp, idx) => ({ comp, idx }))
    .filter(({ comp }) => PRIMARY_ROLES.has(comp.role));

  const powerRailNets = collectPowerRailNets(contract);
  const nonGndNetsByDes = new Map<string, Set<string>>();
  for (const comp of contract.components) {
    nonGndNetsByDes.set(comp.designator, getComponentNonGndNets(comp));
  }

  const reqSets: Array<ReadonlySet<string>> = contract.requirements.map(
    (r) => new Set(r.requiredDesignators ?? [])
  );

  const ownerByDesignator = new Map<string, string | null>();

  for (let idx = 0; idx < contract.components.length; idx++) {
    const comp = contract.components[idx]!;
    if (PRIMARY_ROLES.has(comp.role)) {
      ownerByDesignator.set(comp.designator, null);
      continue;
    }

    // Priority 1: Explicit sidecar binding (`decouplesComponentId` or `ownerBlockId` primary)
    const b = bindingByDes.get(comp.designator);
    if (b && opts.designatorByComponentId) {
      if (b.decouplesComponentId) {
        const targetDes = opts.designatorByComponentId[b.decouplesComponentId];
        if (targetDes && targetDes !== comp.designator) {
          ownerByDesignator.set(comp.designator, targetDes);
          continue;
        }
      }
      const blockPrimDes = primaryDesByBlockId.get(b.ownerBlockId);
      if (blockPrimDes && blockPrimDes !== comp.designator) {
        ownerByDesignator.set(comp.designator, blockPrimDes);
        continue;
      }
    }

    const compNets = nonGndNetsByDes.get(comp.designator) ?? new Set<string>();

    // Priority 2: Co-membership in RequirementClause.requiredDesignators + >=1 shared non-GND net
    const reqCandidates: Array<{
      prim: ComponentContract;
      idx: number;
      sharedSignalCount: number;
      sharedTotalCount: number;
      coReqCount: number;
    }> = [];

    for (const pEntry of primaries) {
      let coReqCount = 0;
      for (const rs of reqSets) {
        if (rs.has(comp.designator) && rs.has(pEntry.comp.designator)) {
          coReqCount += 1;
        }
      }
      if (coReqCount === 0) continue;

      const primNets = nonGndNetsByDes.get(pEntry.comp.designator) ?? new Set<string>();
      let sharedTotalCount = 0;
      let sharedSignalCount = 0;
      for (const n of compNets) {
        if (primNets.has(n)) {
          sharedTotalCount += 1;
          if (!powerRailNets.has(n)) {
            sharedSignalCount += 1;
          }
        }
      }
      if (sharedTotalCount > 0) {
        reqCandidates.push({
          prim: pEntry.comp,
          idx: pEntry.idx,
          sharedSignalCount,
          sharedTotalCount,
          coReqCount,
        });
      }
    }

    if (reqCandidates.length > 0) {
      reqCandidates.sort((a, bCand) => {
        if (bCand.sharedSignalCount !== a.sharedSignalCount) {
          return bCand.sharedSignalCount - a.sharedSignalCount;
        }
        if (bCand.sharedTotalCount !== a.sharedTotalCount) {
          return bCand.sharedTotalCount - a.sharedTotalCount;
        }
        if (bCand.coReqCount !== a.coReqCount) {
          return bCand.coReqCount - a.coReqCount;
        }
        const ra = OWNER_ROLE_AFFINITY.get(a.prim.role) ?? 99;
        const rb = OWNER_ROLE_AFFINITY.get(bCand.prim.role) ?? 99;
        if (ra !== rb) return ra - rb;
        return compareCompsDeterministic(
          { comp: a.prim, idx: a.idx },
          { comp: bCand.prim, idx: bCand.idx }
        );
      });
      ownerByDesignator.set(comp.designator, reqCandidates[0]!.prim.designator);
      continue;
    }

    // Priority 3: Shared non-GND, non-power-rail signal net with a primary device
    const sigCandidates: Array<{
      prim: ComponentContract;
      idx: number;
      sharedSignalCount: number;
    }> = [];
    for (const pEntry of primaries) {
      const primNets = nonGndNetsByDes.get(pEntry.comp.designator) ?? new Set<string>();
      let sharedSignalCount = 0;
      for (const n of compNets) {
        if (!powerRailNets.has(n) && primNets.has(n)) {
          sharedSignalCount += 1;
        }
      }
      if (sharedSignalCount > 0) {
        sigCandidates.push({
          prim: pEntry.comp,
          idx: pEntry.idx,
          sharedSignalCount,
        });
      }
    }

    if (sigCandidates.length > 0) {
      sigCandidates.sort((a, bCand) => {
        if (bCand.sharedSignalCount !== a.sharedSignalCount) {
          return bCand.sharedSignalCount - a.sharedSignalCount;
        }
        const ra = OWNER_ROLE_AFFINITY.get(a.prim.role) ?? 99;
        const rb = OWNER_ROLE_AFFINITY.get(bCand.prim.role) ?? 99;
        if (ra !== rb) return ra - rb;
        return compareCompsDeterministic(
          { comp: a.prim, idx: a.idx },
          { comp: bCand.prim, idx: bCand.idx }
        );
      });
      ownerByDesignator.set(comp.designator, sigCandidates[0]!.prim.designator);
      continue;
    }

    // Priority 4: Pure rail-to-GND capacitor
    const capRail = extractRailToGndCapRail(comp, powerRailNets);
    if (capRail) {
      const nominalUf = comp.capacitorSpec?.nominalUf ?? 0.1;
      // Co-occurring IC with power_in on capRail
      const coReqIcs = primaries.filter(({ comp: p }) => {
        if (!IC_ROLES.has(p.role)) return false;
        const hasPwrIn = p.pins.some(
          (pin) =>
            pin.electricalType === "power_in" &&
            pin.connectedNet.required?.trim() === capRail
        );
        if (!hasPwrIn) return false;
        return reqSets.some((rs) => rs.has(comp.designator) && rs.has(p.designator));
      });
      if (coReqIcs.length > 0) {
        coReqIcs.sort(compareCompsDeterministic);
        ownerByDesignator.set(comp.designator, coReqIcs[0]!.comp.designator);
        continue;
      }

      // Regulator outputting to capRail (or taking capRail as input for bulk input caps)
      const outRegs = primaries
        .filter(({ comp: p }) => regulatorOutputsRail(p, capRail, contract.components))
        .sort(compareCompsDeterministic);

      if (nominalUf > 2.2) {
        if (outRegs.length > 0) {
          ownerByDesignator.set(comp.designator, outRegs[0]!.comp.designator);
          continue;
        }
        const inRegs = primaries
          .filter(
            ({ comp: p }) =>
              (p.role === "ldo" || p.role === "dcdc") &&
              p.pins.some(
                (pin) =>
                  pin.electricalType === "power_in" &&
                  pin.connectedNet.required?.trim() === capRail
              )
          )
          .sort(compareCompsDeterministic);
        if (inRegs.length > 0) {
          ownerByDesignator.set(comp.designator, inRegs[0]!.comp.designator);
          continue;
        }
      } else {
        const railIcs = primaries
          .filter(
            ({ comp: p }) =>
              DECOUPLING_TARGET_ROLES.has(p.role) &&
              p.pins.some(
                (pin) =>
                  pin.electricalType === "power_in" &&
                  pin.connectedNet.required?.trim() === capRail
              )
          )
          .sort((a, bCand) => {
            const pa = DECOUPLING_TARGET_ROLES.get(a.comp.role) ?? 99;
            const pb = DECOUPLING_TARGET_ROLES.get(bCand.comp.role) ?? 99;
            if (pa !== pb) return pa - pb;
            return compareCompsDeterministic(a, bCand);
          });
        if (outRegs.length > 0 && railIcs.length === 0) {
          ownerByDesignator.set(comp.designator, outRegs[0]!.comp.designator);
          continue;
        }
        if (railIcs.length > 0) {
          ownerByDesignator.set(comp.designator, railIcs[0]!.comp.designator);
          continue;
        }
        if (outRegs.length > 0) {
          ownerByDesignator.set(comp.designator, outRegs[0]!.comp.designator);
          continue;
        }
      }
    }

    ownerByDesignator.set(comp.designator, null);
  }

  // Build eligible high-frequency rail-to-GND decoupling capacitor pool (NRST caps never qualify!)
  const poolCaps: Array<{
    comp: ComponentContract;
    idx: number;
    railNet: string;
    binding?: ComponentBinding;
  }> = [];

  contract.components.forEach((comp, idx) => {
    if (comp.role !== "capacitor") return;
    const nominalUf = comp.capacitorSpec?.nominalUf ?? 0.1;
    if (nominalUf > 2.2) return;
    const railNet = extractRailToGndCapRail(comp, powerRailNets);
    if (!railNet) return;
    poolCaps.push({
      comp,
      idx,
      railNet,
      binding: bindingByDes.get(comp.designator),
    });
  });

  poolCaps.sort((a, b) =>
    compareCompsDeterministic({ comp: a.comp, idx: a.idx }, { comp: b.comp, idx: b.idx })
  );

  // Order target ICs by role priority, then structural signature, then input index (zero designator reads)
  const targetIcs = contract.components
    .map((comp, idx) => ({ comp, idx }))
    .filter(({ comp }) => DECOUPLING_TARGET_ROLES.has(comp.role))
    .sort((a, b) => {
      const ra = DECOUPLING_TARGET_ROLES.get(a.comp.role) ?? 99;
      const rb = DECOUPLING_TARGET_ROLES.get(b.comp.role) ?? 99;
      if (ra !== rb) return ra - rb;
      return compareCompsDeterministic(a, b);
    });

  const usedCapDesignators = new Set<string>();
  const decouplingPairs: DecouplingPair[] = [];
  const unpairedPowerPins: UnpairedPowerPin[] = [];

  interface PendingPowerPinTarget {
    ic: ComponentContract;
    icBinding?: ComponentBinding;
    pwrPin: PinContract;
    gndPin?: PinContract;
    railNet: string;
    boundLogical?: string;
    matchedCap?: (typeof poolCaps)[number];
  }

  const targets: PendingPowerPinTarget[] = [];
  for (const { comp: ic } of targetIcs) {
    const icBinding = bindingByDes.get(ic.designator);
    const gndPin = [...ic.pins]
      .filter((p) => p.electricalType === "gnd")
      .sort((a, b) => compareNaturalPinToken(a.pinNumber, b.pinNumber))[0];

    const pwrPins: PinContract[] = ic.pins
      .filter((p) => p.electricalType === "power_in" && Boolean(p.connectedNet.required?.trim()))
      .sort((a, b) => compareNaturalPinToken(a.pinNumber, b.pinNumber));

    for (const pwrPin of pwrPins) {
      const railNet = pwrPin.connectedNet.required!.trim();
      const boundLogical = icBinding?.pins.find(
        (bp) => bp.pinNumber === pwrPin.pinNumber
      )?.logical;
      targets.push({
        ic,
        icBinding,
        pwrPin,
        gndPin,
        railNet,
        boundLogical,
      });
    }
  }

  // Global Pass 1: Exact sidecar binding (`decouplesComponentId` + `decouplesLogicalPin`)
  for (const t of targets) {
    if (t.matchedCap || !t.icBinding) continue;
    const hit = poolCaps.find((c) => {
      if (usedCapDesignators.has(c.comp.designator) || c.railNet !== t.railNet) {
        return false;
      }
      if (c.binding?.decouplesComponentId !== t.icBinding!.componentId) {
        return false;
      }
      if (!c.binding.decouplesLogicalPin) return false;
      const targetLogical = c.binding.decouplesLogicalPin.toLowerCase();
      return (
        (t.boundLogical && t.boundLogical.toLowerCase() === targetLogical) ||
        t.pwrPin.logicalName.toLowerCase() === targetLogical
      );
    });
    if (hit) {
      t.matchedCap = hit;
      usedCapDesignators.add(hit.comp.designator);
    }
  }

  // Global Pass 2: Explicit `decouplesComponentId` on same rail (never steals another pin's exact logicalPin cap)
  for (const t of targets) {
    if (t.matchedCap || !t.icBinding) continue;
    const hit = poolCaps.find(
      (c) =>
        !usedCapDesignators.has(c.comp.designator) &&
        c.railNet === t.railNet &&
        c.binding?.decouplesComponentId === t.icBinding!.componentId
    );
    if (hit) {
      t.matchedCap = hit;
      usedCapDesignators.add(hit.comp.designator);
    }
  }

  // Global Pass 3: Derived `owner === ic` on same rail (excluding caps explicitly bound to a different componentId)
  for (const t of targets) {
    if (t.matchedCap) continue;
    const hit = poolCaps.find(
      (c) =>
        !usedCapDesignators.has(c.comp.designator) &&
        c.railNet === t.railNet &&
        (!c.binding?.decouplesComponentId ||
          c.binding.decouplesComponentId === t.icBinding?.componentId) &&
        ownerByDesignator.get(c.comp.designator) === t.ic.designator
    );
    if (hit) {
      t.matchedCap = hit;
      usedCapDesignators.add(hit.comp.designator);
    }
  }

  // Global Pass 4: Remaining unbound eligible capacitors on the same power rail
  for (const t of targets) {
    if (t.matchedCap) continue;
    const hit = poolCaps.find(
      (c) =>
        !usedCapDesignators.has(c.comp.designator) &&
        c.railNet === t.railNet &&
        !c.binding?.decouplesComponentId
    );
    if (hit) {
      t.matchedCap = hit;
      usedCapDesignators.add(hit.comp.designator);
    }
  }

  for (const t of targets) {
    if (!t.matchedCap) {
      unpairedPowerPins.push({
        ic: t.ic.designator,
        powerPin: t.pwrPin.pinNumber,
        railNet: t.railNet,
      });
      continue;
    }

    ownerByDesignator.set(t.matchedCap.comp.designator, t.ic.designator);
    decouplingPairs.push({
      cap: t.matchedCap.comp.designator,
      ic: t.ic.designator,
      powerPin: t.pwrPin.pinNumber,
      powerPad: t.pwrPin.padNumber || t.pwrPin.pinNumber,
      ...(t.gndPin ? { gndPin: t.gndPin.pinNumber } : {}),
      railNet: t.railNet,
    });
  }

  return {
    ownerByDesignator,
    decouplingPairs,
    unpairedPowerPins,
  };
}

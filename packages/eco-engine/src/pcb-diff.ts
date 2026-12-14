import type {
  ComponentContract,
  ContractTriState,
  EcoOperation,
  HardwareContractDocument,
  PcbComponentPlacement,
  PcbTraceSegment,
  PcbViaPrimitive,
} from "../../contract-ir/src/index.ts";

import {
  CRITIC_TRUNK_MIN_MIL,
} from "../../cross-verifier/src/index.ts";

export const REPORT_MM_PER_MIL = 0.0254;
export const REPORT_POSITION_TOLERANCE_MIL = 0.01;
export const REPORT_ROTATION_TOLERANCE_DEG = 0.001;

export type PcbChangeKind =
  | "UNCHANGED_ZERO_MOVE"
  | "MOVED"
  | "CROSS_PACKAGE_REPLACED"
  | "VALUE_OR_PART_SWAPPED"
  | "ADDED"
  | "REMOVED"
  | "AFTER_ONLY"
  | "UNMEASURED";

export interface PcbPartSummary {
  designator: string;
  role: string;
  mpn: string | null;
  lcsc: string | null;
  footprint: string | null;
  footprintSource?: "observed" | "required" | null;
  value: string | null;
  tier: string | null;
  placement: PcbComponentPlacement | null;
  ncPins: string[];
}

export interface PcbPlacementDelta {
  dxMil: number;
  dyMil: number;
  distanceMil: number;
  distanceMm: number;
  rotationDeltaDeg: number;
  layerChanged: boolean;
  withinTolerance: boolean;
  exactZero: boolean;
}

export interface PcbComponentDiff {
  designator: string;
  kind: PcbChangeKind;
  before: PcbPartSummary | null;
  after: PcbPartSummary | null;
  delta: PcbPlacementDelta | null;
  partChanged: boolean;
  footprintChanged: boolean;
  padTopologyChanged: boolean;
  connectivityChanged: boolean;
  moved: boolean;
  lockEligible: boolean;
  exactZeroMoveLock: boolean;
  appliedOpIds: string[];
}

export interface PcbNetMetrics {
  segmentCount: number;
  minWidthMil: number | null;
  maxWidthMil: number | null;
  trunkMinWidthMil: number | null;
  trunkMaxWidthMil: number | null;
  trunkSegmentCount: number;
  trunkMethod:
    | "marked_long"
    | "long"
    | "marked_fallback"
    | "all_segments_fallback"
    | "no_copper";
  totalLengthMm: number;
}

export interface PcbNetDiff {
  netName: string;
  before: PcbNetMetrics | null;
  after: PcbNetMetrics | null;
  powerRail: boolean;
  changed: boolean;
}

export interface PcbBoardGeometry {
  outline: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  } | null;
  traces: PcbTraceSegment[];
  vias: PcbViaPrimitive[];
  changedTraceIndexes: number[];
  changedViaIndexes: number[];
}

export interface MeasuredPadDistance {
  phase: "before" | "after";
  capacitor: string;
  capacitorPad: string;
  owner: string;
  ownerPad: string;
  netName: string;
  xyDistanceMm: number;
  capacitorLayer: number;
  ownerLayer: number;
  sameLayer: boolean;
  zDistanceMm: null;
}

export interface PcbGeometricDiff {
  schemaVersion: "1.0";
  coordinateSystem: "EDA_X_RIGHT_Y_UP_MIL";
  hasPhysicalBefore: boolean;
  hasPhysicalAfter: boolean;
  before: PcbBoardGeometry | null;
  after: PcbBoardGeometry | null;
  components: PcbComponentDiff[];
  nets: PcbNetDiff[];
  padDistances: MeasuredPadDistance[];
  summary: {
    added: number;
    removed: number;
    moved: number;
    swapped: number;
    crossPackage: number;
    lockEligible: number;
    exactZeroMove: number;
    withinTolerance: number;
    maxUntouchedDeltaMil: number | null;
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function checkFinite(values: number[]): void {
  if (!values.every(Number.isFinite)) {
    throw new Error("PCB_DIFF_NON_FINITE_GEOMETRY");
  }
}

function observedOrRequired(
  value: ContractTriState<string>
): string | null {
  return value.observed ?? value.required ?? null;
}

function resolveFootprint(
  value: ContractTriState<string>
): {
  footprint: string | null;
  footprintSource: "observed" | "required" | null;
} {
  const observed = value.observed?.trim();
  const required = value.required?.trim();

  if (observed) {
    return {
      footprint: observed,
      footprintSource: "observed",
    };
  }

  if (required) {
    return {
      footprint: required,
      footprintSource: "required",
    };
  }

  return {
    footprint: null,
    footprintSource: null,
  };
}

function partSummary(
  component: ComponentContract | undefined
): PcbPartSummary | null {
  if (!component) return null;

  const placement = component.pcbPlacement;

  if (placement) {
    checkFinite([
      placement.xMil,
      placement.yMil,
      placement.rotationDeg,
      placement.layerId,
    ]);

    for (const pad of placement.pads) {
      checkFinite([pad.xMil, pad.yMil]);

      if (pad.layerId !== undefined) {
        checkFinite([pad.layerId]);
      }
    }
  }

  return {
    designator: component.designator,
    role: component.role,
    mpn: observedOrRequired(component.mpn),
    lcsc: observedOrRequired(component.lcscPartNumber),
    ...resolveFootprint(component.footprintName),
    value: observedOrRequired(component.valueText),
    tier: component.assemblyTier ?? null,
    placement: placement ? structuredClone(placement) : null,
    ncPins: component.pins
      .filter((pin) => pin.electricalType === "nc")
      .map((pin) => pin.pinNumber)
      .sort(compareText),
  };
}

function componentMap(
  contract: HardwareContractDocument | undefined
): Map<string, ComponentContract> {
  const result = new Map<string, ComponentContract>();

  for (const component of contract?.components ?? []) {
    if (
      !component.designator.trim() ||
      result.has(component.designator)
    ) {
      throw new Error("PCB_DIFF_DUPLICATE_OR_EMPTY_DESIGNATOR");
    }

    result.set(component.designator, component);
  }

  return result;
}

export function computePlacementDelta(
  before: PcbComponentPlacement,
  after: PcbComponentPlacement
): PcbPlacementDelta {
  checkFinite([
    before.xMil,
    before.yMil,
    before.rotationDeg,
    before.layerId,
    after.xMil,
    after.yMil,
    after.rotationDeg,
    after.layerId,
  ]);

  const dxMil = after.xMil - before.xMil;
  const dyMil = after.yMil - before.yMil;
  const distanceMil = Math.hypot(dxMil, dyMil);

  const raw = (after.rotationDeg - before.rotationDeg) % 360;

  const rotationDeltaDeg =
    raw > 180 ? raw - 360 :
    raw < -180 ? raw + 360 :
    raw === 0 ? 0 : raw;

  const layerChanged = before.layerId !== after.layerId;

  return {
    dxMil,
    dyMil,
    distanceMil,
    distanceMm: distanceMil * REPORT_MM_PER_MIL,
    rotationDeltaDeg,
    layerChanged,
    withinTolerance:
      distanceMil < REPORT_POSITION_TOLERANCE_MIL &&
      Math.abs(rotationDeltaDeg) < REPORT_ROTATION_TOLERANCE_DEG &&
      !layerChanged,
    exactZero:
      dxMil === 0 &&
      dyMil === 0 &&
      rotationDeltaDeg === 0 &&
      !layerChanged,
  };
}

function changedText(
  before: string | null,
  after: string | null
): boolean {
  return Boolean(
    before?.trim() &&
    after?.trim() &&
    before.trim() !== after.trim()
  );
}

function padTopology(placement: PcbComponentPlacement): string {
  return JSON.stringify(
    placement.pads.map((p) => p.padNumber).sort(compareText)
  );
}

function padConnectivity(placement: PcbComponentPlacement): string {
  return JSON.stringify(
    placement.pads
      .map((p) => JSON.stringify([p.padNumber, p.netName]))
      .sort(compareText)
  );
}

function traceLengthMil(trace: PcbTraceSegment): number {
  return Math.hypot(
    trace.endXMil - trace.startXMil,
    trace.endYMil - trace.startYMil
  );
}

export function computeNetMetrics(
  traces: readonly PcbTraceSegment[]
): PcbNetMetrics {
  if (traces.length === 0) {
    return {
      segmentCount: 0,
      minWidthMil: null,
      maxWidthMil: null,
      trunkMinWidthMil: null,
      trunkMaxWidthMil: null,
      trunkSegmentCount: 0,
      trunkMethod: "no_copper",
      totalLengthMm: 0,
    };
  }

  let totalLengthMil = 0;
  let minWidthMil = Infinity;
  let maxWidthMil = -Infinity;

  for (const trace of traces) {
    checkFinite([
      trace.widthMil,
      trace.startXMil,
      trace.startYMil,
      trace.endXMil,
      trace.endYMil,
      trace.layerId,
    ]);

    if (trace.widthMil <= 0 || trace.layerId <= 0) {
      throw new Error("PCB_DIFF_INVALID_TRACE");
    }

    minWidthMil = Math.min(minWidthMil, trace.widthMil);
    maxWidthMil = Math.max(maxWidthMil, trace.widthMil);
    totalLengthMil += traceLengthMil(trace);
  }

  const long = traces.filter(
    (trace) => traceLengthMil(trace) >= CRITIC_TRUNK_MIN_MIL
  );

  const effective = long.length ? long : traces;

  const marked = effective.filter(
    (trace) =>
      trace.isMainTrunk === true ||
      trace.expectedCurrentMa !== undefined
  );

  const trunk = marked.length ? marked : effective;

  let trunkMinWidthMil = Infinity;
  let trunkMaxWidthMil = -Infinity;

  for (const trace of trunk) {
    trunkMinWidthMil = Math.min(trunkMinWidthMil, trace.widthMil);
    trunkMaxWidthMil = Math.max(trunkMaxWidthMil, trace.widthMil);
  }

  return {
    segmentCount: traces.length,
    minWidthMil,
    maxWidthMil,
    trunkMinWidthMil,
    trunkMaxWidthMil,
    trunkSegmentCount: trunk.length,
    trunkMethod: long.length
      ? marked.length
        ? "marked_long"
        : "long"
      : marked.length
        ? "marked_fallback"
        : "all_segments_fallback",
    totalLengthMm: totalLengthMil * REPORT_MM_PER_MIL,
  };
}

function boardGeometry(
  contract: HardwareContractDocument | undefined
): PcbBoardGeometry | null {
  const physical = contract?.pcbPhysical;
  if (!physical || !contract) return null;

  const outline = physical.outlineBoundsMil;

  if (outline) {
    checkFinite([
      outline.minX,
      outline.minY,
      outline.maxX,
      outline.maxY,
    ]);

    if (
      outline.maxX <= outline.minX ||
      outline.maxY <= outline.minY
    ) {
      throw new Error("PCB_DIFF_INVALID_OUTLINE");
    }
  }

  const traces = physical.traces.filter(
    (trace) =>
      contract.boardConstraints.layers !== 2 ||
      trace.layerId === 1 ||
      trace.layerId === 2
  );

  for (const via of physical.vias) {
    checkFinite([
      via.xMil,
      via.yMil,
      via.holeDiameterMil,
      via.diameterMil,
    ]);

    if (
      via.diameterMil <= 0 ||
      via.holeDiameterMil < 0 ||
      via.holeDiameterMil > via.diameterMil
    ) {
      throw new Error("PCB_DIFF_INVALID_VIA");
    }
  }

  return {
    outline: outline ? { ...outline } : null,
    traces: structuredClone(traces),
    vias: structuredClone(physical.vias),
    changedTraceIndexes: [],
    changedViaIndexes: [],
  };
}

function traceKey(trace: PcbTraceSegment): string {
  const start = [trace.startXMil, trace.startYMil];
  const end = [trace.endXMil, trace.endYMil];

  const forward =
    trace.startXMil < trace.endXMil ||
    (
      trace.startXMil === trace.endXMil &&
      trace.startYMil <= trace.endYMil
    );

  return JSON.stringify([
    trace.netName,
    trace.layerId,
    trace.widthMil,
    forward ? start : end,
    forward ? end : start,
  ]);
}

function viaKey(via: PcbViaPrimitive): string {
  return JSON.stringify([
    via.netName,
    via.xMil,
    via.yMil,
    via.holeDiameterMil,
    via.diameterMil,
  ]);
}

/**
 * Multiset subtraction.
 * Primitive IDs and reversed line direction do not create fake changes.
 */
function unmatchedIndexes<T>(
  source: readonly T[],
  reference: readonly T[],
  keyOf: (item: T) => string
): number[] {
  const counts = new Map<string, number>();

  for (const item of reference) {
    const key = keyOf(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const result: number[] = [];

  source.forEach((item, index) => {
    const key = keyOf(item);
    const available = counts.get(key) ?? 0;

    if (available > 0) {
      counts.set(key, available - 1);
    } else {
      result.push(index);
    }
  });

  return result;
}

function traceGroups(
  geometry: PcbBoardGeometry | null
): Map<string, PcbTraceSegment[]> {
  const groups = new Map<string, PcbTraceSegment[]>();

  for (const trace of geometry?.traces ?? []) {
    const group = groups.get(trace.netName) ?? [];
    group.push(trace);
    groups.set(trace.netName, group);
  }

  return groups;
}

function measureCapacitorDistances(
  contract: HardwareContractDocument | undefined,
  phase: "before" | "after"
): MeasuredPadDistance[] {
  if (!contract?.pcbPhysical) return [];

  const activeRoles = new Set([
    "mcu",
    "sensor",
    "usb_uart_bridge",
    "ldo",
    "dcdc",
    "level_shifter",
  ]);

  const owners = contract.components.filter(
    (component) =>
      activeRoles.has(component.role) &&
      component.pcbPlacement
  );

  const capacitors = contract.components.filter(
    (component) =>
      component.role === "capacitor" &&
      component.pcbPlacement
  );

  const result: MeasuredPadDistance[] = [];

  for (const capacitor of capacitors) {
    const capPlacement = capacitor.pcbPlacement!;

    for (const capPad of capPlacement.pads) {
      if (
        !capPad.netName ||
        /^(?:GND|AGND|DGND|VSS|PGND)$/i.test(capPad.netName)
      ) {
        continue;
      }

      for (const owner of owners) {
        const ownerPlacement = owner.pcbPlacement!;

        for (const ownerPad of ownerPlacement.pads) {
          if (ownerPad.netName !== capPad.netName) continue;

          const capacitorLayer =
            capPad.layerId ?? capPlacement.layerId;

          const ownerLayer =
            ownerPad.layerId ?? ownerPlacement.layerId;

          result.push({
            phase,
            capacitor: capacitor.designator,
            capacitorPad: capPad.padNumber,
            owner: owner.designator,
            ownerPad: ownerPad.padNumber,
            netName: capPad.netName,
            xyDistanceMm:
              Math.hypot(
                capPad.xMil - ownerPad.xMil,
                capPad.yMil - ownerPad.yMil
              ) * REPORT_MM_PER_MIL,
            capacitorLayer,
            ownerLayer,
            sameLayer: capacitorLayer === ownerLayer,
            zDistanceMm: null,
          });
        }
      }
    }
  }

  return result.sort(
    (a, b) =>
      compareText(a.capacitor, b.capacitor) ||
      a.xyDistanceMm - b.xyDistanceMm ||
      compareText(a.owner, b.owner) ||
      compareText(a.ownerPad, b.ownerPad)
  );
}

export function computePcbGeometricDiff(
  contractBefore: HardwareContractDocument | undefined,
  contractAfter: HardwareContractDocument,
  appliedEco: readonly EcoOperation[]
): PcbGeometricDiff {
  const before = boardGeometry(contractBefore);
  const after = boardGeometry(contractAfter);

  const hasPhysicalBefore = before !== null;
  const hasPhysicalAfter = after !== null;

  const oldComponents = componentMap(contractBefore);
  const newComponents = componentMap(contractAfter);

  const designators = [
    ...new Set([
      ...oldComponents.keys(),
      ...newComponents.keys(),
    ]),
  ].sort(compareText);

  const components: PcbComponentDiff[] = [];

  for (const designator of designators) {
    const oldPart = partSummary(oldComponents.get(designator));
    const newPart = partSummary(newComponents.get(designator));

    const operations = appliedEco.filter(
      (op) =>
        op.targetRef === designator ||
        op.targetRef.startsWith(`${designator}.`)
    );

    const placementTargeted = operations.some(
      (op) =>
        op.kind === "MOVE_PCB_COMPONENT" ||
        op.kind === "REPLACE_COMPONENT" ||
        op.kind === "REMOVE_COMPONENT" ||
        op.kind === "ADD_COMPONENT"
    );

    const oldPlacement = oldPart?.placement;
    const newPlacement = newPart?.placement;

    const comparable =
      hasPhysicalBefore &&
      hasPhysicalAfter &&
      Boolean(oldPlacement && newPlacement);

    const delta = comparable
      ? computePlacementDelta(oldPlacement!, newPlacement!)
      : null;

    const footprintChanged = Boolean(
      oldPart &&
      newPart &&
      oldPart.footprintSource === "observed" &&
      newPart.footprintSource === "observed" &&
      changedText(oldPart.footprint, newPart.footprint)
    );

    const padTopologyChanged = Boolean(
      comparable &&
      oldPlacement!.pads.length &&
      newPlacement!.pads.length &&
      padTopology(oldPlacement!) !== padTopology(newPlacement!)
    );

    const connectivityChanged = Boolean(
      comparable &&
      padConnectivity(oldPlacement!) !==
        padConnectivity(newPlacement!)
    );

    const partChanged = Boolean(
      oldPart &&
      newPart &&
      (
        changedText(oldPart.mpn, newPart.mpn) ||
        changedText(oldPart.lcsc, newPart.lcsc) ||
        changedText(oldPart.value, newPart.value) ||
        footprintChanged ||
        padTopologyChanged
      )
    );

    const passive = Boolean(
      newPart &&
      ["resistor", "capacitor", "inductor"].includes(newPart.role)
    );

    const explicitCrossPackage = operations.some(
      (op) =>
        op.kind === "REPLACE_COMPONENT" &&
        op.payload.migrationLevel === "L2_CROSS_PACKAGE_IC"
    );

    const crossPackage =
      padTopologyChanged ||
      (footprintChanged && !passive) ||
      (explicitCrossPackage && partChanged);

    const moved = delta !== null && !delta.withinTolerance;

    let kind: PcbChangeKind;

    if (!hasPhysicalBefore) {
      kind = newPart?.placement ? "AFTER_ONLY" : "UNMEASURED";
    } else if (!hasPhysicalAfter) {
      kind = "UNMEASURED";
    } else if (!oldPart && newPart) {
      kind = "ADDED";
    } else if (oldPart && !newPart) {
      kind = "REMOVED";
    } else if (!delta) {
      kind = "UNMEASURED";
    } else if (crossPackage) {
      kind = "CROSS_PACKAGE_REPLACED";
    } else if (partChanged) {
      kind = "VALUE_OR_PART_SWAPPED";
    } else if (moved) {
      kind = "MOVED";
    } else {
      kind = "UNCHANGED_ZERO_MOVE";
    }

    const lockEligible = Boolean(
      hasPhysicalBefore &&
      hasPhysicalAfter &&
      oldPart &&
      newPart &&
      !placementTargeted &&
      !partChanged
    );

    components.push({
      designator,
      kind,
      before: oldPart,
      after: newPart,
      delta,
      partChanged,
      footprintChanged,
      padTopologyChanged,
      connectivityChanged,
      moved,
      lockEligible,
      exactZeroMoveLock: lockEligible && delta?.exactZero === true,
      appliedOpIds: operations.map((op) => op.opId),
    });
  }

  const changedNets = new Set<string>();

  if (before && after) {
    before.changedTraceIndexes = unmatchedIndexes(
      before.traces,
      after.traces,
      traceKey
    );

    after.changedTraceIndexes = unmatchedIndexes(
      after.traces,
      before.traces,
      traceKey
    );

    before.changedViaIndexes = unmatchedIndexes(
      before.vias,
      after.vias,
      viaKey
    );

    after.changedViaIndexes = unmatchedIndexes(
      after.vias,
      before.vias,
      viaKey
    );

    for (const board of [before, after]) {
      for (const index of board.changedTraceIndexes) {
        changedNets.add(board.traces[index]!.netName);
      }

      for (const index of board.changedViaIndexes) {
        changedNets.add(board.vias[index]!.netName);
      }
    }
  }

  const oldGroups = traceGroups(before);
  const newGroups = traceGroups(after);

  const powerNets = new Set([
    ...(contractBefore?.powerRails ?? []).map((r) => r.netName),
    ...contractAfter.powerRails.map((r) => r.netName),
  ]);

  const netNames = new Set([
    ...oldGroups.keys(),
    ...newGroups.keys(),
    ...powerNets,
  ]);

  for (const contract of [contractBefore, contractAfter]) {
    if (!contract) continue;

    for (const component of contract.components) {
      for (const pad of component.pcbPlacement?.pads ?? []) {
        if (pad.netName) netNames.add(pad.netName);
      }
    }

    for (const iface of contract.interfaces) {
      for (const net of Object.values(iface.nets)) {
        if (net) netNames.add(net);
      }
    }

    for (const via of contract.pcbPhysical?.vias ?? []) {
      if (via.netName) netNames.add(via.netName);
    }
  }

  const nets: PcbNetDiff[] = [...netNames]
    .sort((a, b) =>
      Number(powerNets.has(b)) - Number(powerNets.has(a)) ||
      compareText(a, b)
    )
    .map((netName) => ({
      netName,
      before: before
        ? computeNetMetrics(oldGroups.get(netName) ?? [])
        : null,
      after: after
        ? computeNetMetrics(newGroups.get(netName) ?? [])
        : null,
      powerRail: powerNets.has(netName),
      changed: changedNets.has(netName),
    }));

  const eligible = components.filter((c) => c.lockEligible);
  const measured = eligible.filter((c) => c.delta !== null);

  return {
    schemaVersion: "1.0",
    coordinateSystem: "EDA_X_RIGHT_Y_UP_MIL",
    hasPhysicalBefore,
    hasPhysicalAfter,
    before,
    after,
    components,
    nets,
    padDistances: [
      ...measureCapacitorDistances(contractBefore, "before"),
      ...measureCapacitorDistances(contractAfter, "after"),
    ],
    summary: {
      added: components.filter((c) => c.kind === "ADDED").length,
      removed: components.filter((c) => c.kind === "REMOVED").length,
      moved: components.filter((c) => c.moved).length,
      swapped: components.filter(
        (c) => c.kind === "VALUE_OR_PART_SWAPPED"
      ).length,
      crossPackage: components.filter(
        (c) => c.kind === "CROSS_PACKAGE_REPLACED"
      ).length,
      lockEligible: eligible.length,
      exactZeroMove: eligible.filter(
        (c) => c.exactZeroMoveLock
      ).length,
      withinTolerance: eligible.filter(
        (c) => c.delta?.withinTolerance
      ).length,
      maxUntouchedDeltaMil: measured.length
        ? measured.reduce(
            (max, c) => Math.max(max, c.delta!.distanceMil),
            0
          )
        : null,
    },
  };
}

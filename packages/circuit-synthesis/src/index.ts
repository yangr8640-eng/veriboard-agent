/**
 * @veriboard/circuit-synthesis
 * Contract-Driven Schematic & PCB Synthesis Engine for Headless JLCEDA Pro (`v4.1.70+`).
 *
 * Compiles a preflight-approved `HardwareContractDocument` (`mode: "synthesis"`) into:
 * 1. Topological zone-column schematic placement, orthogonal NetPort wiring, and automatic NC pin marking;
 * 2. Exact metric-to-mil PCB board outline on Layer 11;
 * 3. Designator-invariant functional-domain PCB floorplanning with 2.6mm IC decoupling ring reservation
 *    and escape-aware pad-relative decoupling capacitor snapping (`<= 2.4mm`);
 * 4. Topology-aware dual-engine auto-routing (`COMPLETION` for fine-pitch USB-C `C165948`,
 *    `ULTRA_FAST -> COMPLETION` fallback for non-USB topologies) with multi-variant (`v0/v1/v2`) convergence.
 */

import type { ComponentBinding } from "../../block-library/src/types.ts";
import type { HardwareContractDocument } from "../../contract-ir/src/index.ts";
import {
  loadSnapshotSync,
  type FootprintGeometry,
  type SymbolGeometry,
} from "../../device-resolver/src/index.ts";
import type { LcedaCliAdapter } from "../../jlc-adapter/src/index.ts";
import {
  deriveOwnership,
  extractFootprintEnvelopeMm,
  IC_ROLES,
  inferFallbackFootprintMm,
  mmToMil,
  placePcb,
  placeSchematic,
  type PcbPlacementSlot,
  type PlacementVariant,
  type SchematicPlacementSlot,
} from "../../placement/src/index.ts";
import { computeRequiredWidthMilForCurrentMa } from "../../vemre/src/index.ts";
import {
  synthesizeBoardWithRetry,
  type SynthesizedProjectResult,
} from "./route-retry.ts";

export type { PcbPlacementSlot, PlacementVariant, SchematicPlacementSlot };
export type RoutingProfile = "completion" | "ultra_fast";
export * from "./execute.ts";
export * from "./route-retry.ts";
export * from "./completion-eco.ts";

export interface DecouplingSnapDirective {
  capDesignator: string;
  icDesignator: string;
  icPowerPinNumber: string;
  icPowerPadNumber: string;
  capPowerPadNumber: string;
  icGndPinNumber?: string;
  maxE06Mm: number;
}

export interface AutoRouteNetClass {
  name: string;
  nets: string[];
  width: number;
  neck: number;
  priority: number;
}

export interface FootprintEnvelopeMil {
  wMil: number;
  hMil: number;
  offsetXMil: number;
  offsetYMil: number;
}

export interface DeviceGeometryEntry {
  symbolGeometry?: SymbolGeometry | null;
  footprintGeometry?: FootprintGeometry | null;
}

export interface BuildSynthesisPlanOptions {
  projectSlug?: string;
  targetWidthMm?: number;
  targetHeightMm?: number;
  bindings?: readonly ComponentBinding[];
  designatorByComponentId?: Readonly<Record<string, string>>;
  geometryByLcsc?: ReadonlyMap<string, DeviceGeometryEntry>;
  snapshotDir?: string;
  variant?: PlacementVariant;
  preferNativeCapValue?: boolean;
}

export interface CompiledSynthesisPlan {
  projectSlug: string;
  variant: PlacementVariant;
  routingProfile: RoutingProfile;
  boardWidthMm: number;
  boardHeightMm: number;
  boardWidthMil: number;
  boardHeightMil: number;
  schematicSlots: SchematicPlacementSlot[];
  netBindings: Array<{ designator: string; pinNumber: string; netName: string }>;
  expectedPadNets: Array<{ designator: string; padNumber: string; netName: string }>;
  pcbSlots: PcbPlacementSlot[];
  decouplingSnaps: DecouplingSnapDirective[];
  icWithDecouplingSet: string[];
  routeClasses: AutoRouteNetClass[];
  requiredPowerWidthsMil: Record<string, number>;
  footprintEnvelopeByDesignator: Record<string, FootprintEnvelopeMil>;
  nativeCapValueByDesignator?: Record<string, string>;
  strictRailEdit?: boolean;
  warnings: string[];
}

function loadContractGeometriesSync(
  contract: HardwareContractDocument,
  options: BuildSynthesisPlanOptions
): {
  symbolGeomByLcsc: Map<string, SymbolGeometry | null>;
  fpGeomByLcsc: Map<string, FootprintGeometry | null>;
} {
  const symbolGeomByLcsc = new Map<string, SymbolGeometry | null>();
  const fpGeomByLcsc = new Map<string, FootprintGeometry | null>();

  for (const comp of contract.components) {
    const lcsc = comp.lcscPartNumber.required?.trim().toUpperCase();
    if (!lcsc || symbolGeomByLcsc.has(lcsc)) continue;

    if (options.geometryByLcsc?.has(lcsc)) {
      const provided = options.geometryByLcsc.get(lcsc)!;
      symbolGeomByLcsc.set(lcsc, provided.symbolGeometry ?? null);
      fpGeomByLcsc.set(lcsc, provided.footprintGeometry ?? null);
      continue;
    }

    const snap = loadSnapshotSync(lcsc, options.snapshotDir);
    const primary = snap?.matches[0] ?? null;
    symbolGeomByLcsc.set(lcsc, primary?.symbolGeometry ?? null);
    fpGeomByLcsc.set(lcsc, primary?.footprintGeometry ?? null);
  }

  return { symbolGeomByLcsc, fpGeomByLcsc };
}

/**
 * Compiles a `HardwareContractDocument` into a deterministic, designator-invariant,
 * geometrically collision-free schematic + PCB synthesis execution plan.
 */
export function buildSynthesisPlanFromContract(
  contract: HardwareContractDocument,
  options: BuildSynthesisPlanOptions = {}
): CompiledSynthesisPlan {
  const projectSlug = options.projectSlug ?? contract.projectName;
  const variant: PlacementVariant = options.variant ?? "v0";
  const maxW = contract.boardConstraints.maxWidthMm ?? 50;
  const maxH = contract.boardConstraints.maxHeightMm ?? 40;
  const boardWidthMm = options.targetWidthMm ?? Math.min(48, maxW);
  const boardHeightMm = options.targetHeightMm ?? Math.min(36, maxH);

  // Retain full floating-point mil precision (1 mm = 1 / 0.0254 mil = 39.37007874 mil)
  const boardWidthMil = Number(mmToMil(boardWidthMm).toFixed(3));
  const boardHeightMil = Number(mmToMil(boardHeightMm).toFixed(3));

  for (const comp of contract.components) {
    if (!comp.deviceUuid || !comp.libraryUuid) {
      throw new Error(
        `Synthesis error: component ${comp.mpn.required ?? comp.role} missing deviceUuid or libraryUuid`
      );
    }
  }

  const routingProfile: RoutingProfile = contract.components.some(
    (c) =>
      c.role === "usb_c_receptacle" ||
      c.lcscPartNumber.required?.trim().toUpperCase() === "C165948"
  )
    ? "completion"
    : "ultra_fast";

  const { symbolGeomByLcsc, fpGeomByLcsc } = loadContractGeometriesSync(contract, options);

  const ownership = deriveOwnership(contract, {
    bindings: options.bindings,
    designatorByComponentId: options.designatorByComponentId,
  });

  const schResult = placeSchematic(contract, symbolGeomByLcsc, ownership);
  const pcbResult = placePcb(contract, fpGeomByLcsc, ownership, {
    boardWmm: boardWidthMm,
    boardHmm: boardHeightMm,
    variant,
  });

  const warnings: string[] = [...schResult.warnings, ...pcbResult.warnings];
  for (const unp of ownership.unpairedPowerPins) {
    warnings.push(
      `Unpaired IC power_in pin: ${unp.ic}.${unp.powerPin} on rail '${unp.railNet}' has no dedicated <=2.2uF decoupling capacitor.`
    );
  }

  const netBindings: Array<{ designator: string; pinNumber: string; netName: string }> = [];
  const expectedPadNets: Array<{ designator: string; padNumber: string; netName: string }> = [];
  const footprintEnvelopeByDesignator: Record<string, FootprintEnvelopeMil> = {};
  const compByDes = new Map(contract.components.map((c) => [c.designator, c]));

  for (const comp of contract.components) {
    for (const pin of comp.pins) {
      const reqNet = pin.connectedNet.required?.trim();
      if (reqNet && pin.electricalType !== "nc") {
        netBindings.push({
          designator: comp.designator,
          pinNumber: pin.pinNumber,
          netName: reqNet,
        });
        expectedPadNets.push({
          designator: comp.designator,
          padNumber: pin.padNumber || pin.pinNumber,
          netName: reqNet,
        });
      }
    }

    const lcsc = comp.lcscPartNumber.required?.trim().toUpperCase() ?? "";
    const fp = lcsc ? fpGeomByLcsc.get(lcsc) : undefined;
    const envMm = extractFootprintEnvelopeMm(fp, inferFallbackFootprintMm(comp));
    footprintEnvelopeByDesignator[comp.designator] = {
      wMil: Number(mmToMil(envMm.wMm).toFixed(3)),
      hMil: Number(mmToMil(envMm.hMm).toFixed(3)),
      offsetXMil: Number(mmToMil(envMm.bboxCenterOffsetMm.x).toFixed(3)),
      offsetYMil: Number(mmToMil(envMm.bboxCenterOffsetMm.y).toFixed(3)),
    };
  }

  const icWithDecouplingSet = [
    ...new Set(
      ownership.decouplingPairs
        .map((p) => p.ic)
        .filter((icDes) => {
          const c = compByDes.get(icDes);
          return c ? IC_ROLES.has(c.role) : true;
        })
    ),
  ];

  const decouplingSnaps: DecouplingSnapDirective[] = ownership.decouplingPairs.map((p) => {
    const icComp = compByDes.get(p.ic);
    const capComp = compByDes.get(p.cap);
    const capPwrPin = capComp?.pins.find(
      (cp) => cp.connectedNet.required?.trim() === p.railNet
    );
    if (!capPwrPin || !icComp || !capComp) {
      throw new Error(`INVALID_DECOUPLING_BINDING: ${p.ic}.${p.powerPin} -> ${p.cap}`);
    }
    const capPowerPadNumber = capPwrPin.padNumber || capPwrPin.pinNumber;
    const maxE06Mm = Math.min(
      2.4,
      (icComp.mcuSpec?.maxDecouplingDistanceMm ?? 3.0) - 0.1
    );
    return {
      capDesignator: p.cap,
      icDesignator: p.ic,
      icPowerPinNumber: p.powerPin,
      icPowerPadNumber: p.powerPad || p.powerPin,
      capPowerPadNumber,
      ...(p.gndPin ? { icGndPinNumber: p.gndPin } : {}),
      maxE06Mm,
    };
  });

  // Compute IPC-2221 power trace safety lower bounds & auto-router target trunk classes
  const requiredPowerWidthsMil: Record<string, number> = {};
  const routeClasses: AutoRouteNetClass[] = contract.powerRails.map((rail, idx) => {
    const minIpcMil = computeRequiredWidthMilForCurrentMa(
      rail.maxPeakCurrentMa,
      contract.boardConstraints.copperWeightOz,
      10,
      false
    );
    requiredPowerWidthsMil[rail.netName] = minIpcMil;
    const trunkWidth =
      rail.nominalVoltageV >= 4.5 ? Math.max(minIpcMil, 18) : Math.max(minIpcMil, 15);
    return {
      name: `PWR_${rail.netName.replace(/[^A-Za-z0-9_]/g, "_")}`,
      nets: [rail.netName],
      width: trunkWidth,
      neck: 8,
      priority: 25 - idx * 5,
    };
  });

  const nativeCapValueByDesignator: Record<string, string> = {};

  if (options.preferNativeCapValue === true) {
    for (const comp of contract.components) {
      const spec = comp.capacitorSpec;
      if (comp.role !== "capacitor" || !spec) continue;

      const uf = spec.nominalUf;
      if (!Number.isFinite(uf) || uf <= 0) {
        throw new Error(`INVALID_CAPACITANCE: ${comp.designator}`);
      }

      const nominal = uf < 1 ? `${uf * 1000}nF` : `${uf}uF`;
      const descriptive = `${nominal} ${spec.ratedVoltageV}V ${spec.dielectric}`;

      if (comp.valueText.required === descriptive) {
        nativeCapValueByDesignator[comp.designator] = nominal;
      }
    }
  }

  return {
    projectSlug,
    variant,
    routingProfile,
    boardWidthMm,
    boardHeightMm,
    boardWidthMil,
    boardHeightMil,
    schematicSlots: schResult.slots,
    netBindings,
    expectedPadNets,
    pcbSlots: pcbResult.slots,
    decouplingSnaps,
    icWithDecouplingSet,
    routeClasses,
    requiredPowerWidthsMil,
    footprintEnvelopeByDesignator,
    ...(options.preferNativeCapValue === true
      ? { nativeCapValueByDesignator }
      : {}),
    warnings,
  };
}

/**
 * Executes a `HardwareContractDocument` across deterministic placement variants (`v0 -> v1 -> v2`)
 * inside isolated headless JLCEDA Pro sessions, producing a verified `.eprj3` project on disk.
 */
export async function synthesizeBoardFromContract(
  adapter: LcedaCliAdapter,
  contract: HardwareContractDocument,
  options: BuildSynthesisPlanOptions = {}
): Promise<SynthesizedProjectResult> {
  return synthesizeBoardWithRetry(adapter, contract, options);
}

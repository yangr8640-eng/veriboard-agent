/**
 * @veriboard/block-library
 * Pure data types for reusable hardware functional blocks.
 * No designators, no absolute coordinates, no hardcoded UUIDs, no enum/parameter-properties.
 */

import type {
  CapacitorElectricalSpec,
  ComponentRole,
  EvidenceRef,
  InductorElectricalSpec,
  McuSystemSpec,
  PinElectricalType,
  RegulatorElectricalSpec,
  ResistorElectricalSpec,
  UsbConnectorSpec,
  VoltageDomainSpec,
} from "../../contract-ir/src/index.ts";

export type TopologyFamily = "usb_sensor" | "industrial" | "standalone";

export type LcscPartId = `C${number}`;

export type BlockScalar = string | number | boolean;

export type BlockId =
  | "usb_c_sink"
  | "usb_esd"
  | "ldo"
  | "buck"
  | "usb_uart"
  | "mcu_min"
  | "swd"
  | "led"
  | "i2c_sensor"
  | "dc_input"
  | "uart_header"
  | "i2c_pullup"
  | "decoupling";

export type BlockPortRole =
  | "power_in"
  | "power_out"
  | "gnd"
  | "bus"
  | "gpio"
  | "diff_p"
  | "diff_n"
  | "analog"
  | "passive";

export type PlacementZone =
  | "entry"
  | "protection"
  | "power"
  | "bridge"
  | "compute"
  | "debug"
  | "peripheral";

export type CandidateState = "seed" | "verified" | "quarantined";

export type SpecSource = "existing_contract" | "datasheet_cited" | "pending_datasheet";

export interface BlockPort {
  name: string;
  role: BlockPortRole;
  electrical: PinElectricalType;
  required: boolean;
  voltageRangeV?: [number, number];
  busGroup?: string;
  multiplicity?: "one" | "all";
}

export interface BlockParameter {
  type: "number" | "string" | "boolean";
  default?: BlockScalar;
  min?: number;
  max?: number;
  choices?: BlockScalar[];
  unit?: string;
  required: boolean;
}

export interface PinSelector {
  logical: string;
  aliases: string[];
  /** Optional explicit pin number allowlist when library symbol uses numeric-only pin names. */
  pinNumbers?: string[];
  electrical: PinElectricalType;
  voltageDomainV?: VoltageDomainSpec;
  subPart?: string;
  cardinality: "one" | "all";
  functionId?: string;
  required: boolean;
  requiresThermalPadGnd?: boolean;
  evidence: EvidenceRef[];
}

export interface BlockCandidate {
  lcsc: LcscPartId;
  mpn: string;
  manufacturer?: string;
  packages: string[];
  state: CandidateState;
  specSource: SpecSource;
  selectors: PinSelector[];
  /** Optional mapping from selector logical name to owning block port name (defaults to identity). */
  portMap?: Record<string, string>;
  profileId: string;
  assemblyTier?: "basic" | "promotional_extended" | "extended" | "unknown";
  maxCurrentDrawMa?: number;
  regulatorSpec?: RegulatorElectricalSpec;
  capacitorSpec?: CapacitorElectricalSpec;
  resistorSpec?: ResistorElectricalSpec;
  inductorSpec?: InductorElectricalSpec;
  mcuSpec?: McuSystemSpec;
  usbSpec?: UsbConnectorSpec;
  capabilities: string[];
  evidence: EvidenceRef[];
}

export interface SelectionPolicy {
  minOutputMa?: number;
  currentMarginPct: number;
  vinMarginV: number;
  maxDropoutV?: number;
  maxThetaJa?: number;
  junctionMarginC: number;
  allowedPackages?: string[];
  minStock?: number;
  preferBasic: boolean;
  requireBasic: boolean;
  maxPriceRmb?: number;
}

export type SupportRuleKind =
  | "decouple"
  | "bulk"
  | "pullup"
  | "pulldown"
  | "filter"
  | "current_limit"
  | "inductor"
  | "feedback"
  | "bootstrap"
  | "catch_diode";

export interface SupportRule {
  id: string;
  kind: SupportRuleKind;
  ports: string[];
  value?: number;
  unit?: "ohm" | "uF" | "uH" | "V";
  calculator?: string;
  perPin: boolean;
  maxDistanceMm?: number;
  candidateIds: LcscPartId[];
  condition?: Record<string, BlockScalar>;
  evidence: EvidenceRef[];
}

export interface BlockPlacementHints {
  zone: PlacementZone;
  edge?: "required" | "preferred";
  avoidHeat?: boolean;
  nearPorts?: string[];
}

export interface FunctionalBlock {
  id: BlockId;
  version: string;
  title: string;
  families: TopologyFamily[];
  role: ComponentRole;
  ports: BlockPort[];
  parameters: Record<string, BlockParameter>;
  candidates: BlockCandidate[];
  selection: SelectionPolicy;
  support: SupportRule[];
  requires: BlockId[];
  conflicts: BlockId[];
  placement: BlockPlacementHints;
}

export interface BoundPin {
  logical: string;
  pinId: string;
  pinNumber: string;
  padNumber: string;
  subPart?: string;
}

/**
 * Runtime sidecar metadata binding an instantiated block component to real resolved library UUIDs
 * and verified pin/pad mappings, keyed by stable componentId & ownerBlockId instead of designators.
 */
export interface ComponentBinding {
  instanceId: string;
  componentId: string;
  ownerBlockId: string;
  decouplesComponentId?: string;
  decouplesLogicalPin?: string;
  lcsc: LcscPartId;
  deviceUuid: string;
  libraryUuid: string;
  symbolUuid: string;
  symbolLibraryUuid: string;
  footprintUuid: string;
  footprintLibraryUuid: string;
  pins: BoundPin[];
  geometryHash: string;
}

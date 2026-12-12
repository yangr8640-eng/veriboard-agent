/**
 * @veriboard/contract-ir
 * Unified Hardware Contract Intermediate Representation (Required / Observed / Proposed).
 * Single semantic source of truth unifying From-Scratch Synthesis and Existing .eprj3 Repair/ECO.
 */

export type Severity = "P0" | "P1" | "P2";

export type RuleDomain =
  | "E01_USBC_CC"
  | "E02_UART_IO"
  | "E03_I2C_PULLUP"
  | "E04_POWER_TREE"
  | "E05_LDO_STABILITY"
  | "E06_DECOUPLING_3D"
  | "E07_MCU_MINSYS"
  | "E08_PIN_PAD_MAP"
  | "P09_CURRENT_CAPACITY"
  | "P10_SI_RETURN_PATH"
  | "M11_JLC_DFM"
  | "S12_BOM_SUPPLY";

export interface EvidenceRef {
  sourceType: "datasheet" | "user_spec" | "jlceda_lib" | "vemre_formula" | "measured_readback";
  documentId: string;
  revision?: string;
  page?: number;
  sectionOrTable?: string;
  quoteOrFormula: string;
}

/**
 * Every critical hardware property tracks Required (spec/datasheet truth),
 * Observed (actual .eprj3 / live EDA readback), and Proposed (pending ECO delta).
 */
export interface ContractTriState<T> {
  required?: T;
  observed?: T;
  proposed?: T;
  evidence: EvidenceRef[];
}

export type PinElectricalType =
  | "power_in"
  | "power_out"
  | "gnd"
  | "digital_in"
  | "digital_out"
  | "digital_bidir"
  | "open_drain"
  | "analog"
  | "diff_p"
  | "diff_n"
  | "passive"
  | "nc";

export interface PinContract {
  pinNumber: string;
  padNumber: string;
  logicalName: string;
  electricalType: PinElectricalType;
  voltageDomainV?: { min: number; nominal: number; maxTolerance: number };
  connectedNet: ContractTriState<string>;
}

export interface ComponentContract {
  designator: string;
  role: string;
  mpn: ContractTriState<string>;
  lcscPartNumber: ContractTriState<string>;
  deviceUuid?: string;
  libraryUuid?: string;
  footprintName: ContractTriState<string>;
  valueText: ContractTriState<string>;
  assemblyTier?: "basic" | "promotional_extended" | "extended" | "unknown";
  pins: PinContract[];
}

export interface PowerRailContract {
  netName: string;
  nominalVoltageV: number;
  tolerancePct: number;
  maxPeakCurrentMa: number;
  sourcePinRef?: string;
  loadPinRefs: string[];
}

export interface InterfaceContract {
  id: string;
  protocol: "USB_C_SINK" | "USB2_FS" | "UART" | "I2C" | "SPI" | "SWD" | "GPIO";
  nets: Record<string, string>;
  parameters: Record<string, number | string | boolean>;
  evidence: EvidenceRef[];
}

export interface RuleViolation {
  id: string;
  rule: RuleDomain;
  severity: Severity;
  title: string;
  detail: string;
  affectedDesignators: string[];
  affectedNets: string[];
  evidence: EvidenceRef[];
  suggestedFix?: string;
}

export type EcoActionKind =
  | "ADD_COMPONENT"
  | "REPLACE_COMPONENT"
  | "REMOVE_COMPONENT"
  | "REWIRE_NET"
  | "MOVE_PCB_COMPONENT"
  | "REROUTE_NET"
  | "UPDATE_TRACE_WIDTH"
  | "UPDATE_ATTR";

export interface EcoOperation {
  opId: string;
  kind: EcoActionKind;
  rationale: string;
  addressesViolationIds: string[];
  targetRef: string;
  payload: Record<string, unknown>;
  reversible: boolean;
}

export interface HardwareContractDocument {
  schemaVersion: "0.1.0";
  projectName: string;
  mode: "synthesis" | "diagnosis_eco";
  boardConstraints: {
    layers: 2 | 4 | 6;
    maxWidthMm?: number;
    maxHeightMm?: number;
    copperWeightOz: 1 | 2;
  };
  powerRails: PowerRailContract[];
  interfaces: InterfaceContract[];
  components: ComponentContract[];
  violations: RuleViolation[];
  proposedEcoPlan: EcoOperation[];
}

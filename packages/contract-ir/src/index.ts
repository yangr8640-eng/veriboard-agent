/**
 * @veriboard/contract-ir
 * Unified Hardware Contract Intermediate Representation (Required / Observed / Proposed).
 * Single semantic source of truth unifying From-Scratch Synthesis and Existing .eprj3 Repair/ECO.
 */

export type Severity = "P0" | "P1" | "P2";

export const WIDTH_EPS_MIL = 0.0001;

export type RuleDomain =
  | "E01_USBC_CC"
  | "E02_UART_IO"
  | "E03_I2C_PULLUP"
  | "E04_POWER_TREE"
  | "E05_LDO_STABILITY"
  | "E06_DECOUPLING_3D"
  | "E07_MCU_MINSYS"
  | "E08_PIN_PAD_MAP"
  | "E09_USB_ESD"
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

export interface VoltageDomainSpec {
  min: number;
  nominal: number;
  /** Maximum tolerable voltage on this pin before damage / latch-up (e.g. 3.6V vs 5.5V 5V-tolerant). */
  maxTolerance: number;
}

export interface PinContract {
  pinNumber: string;
  padNumber: string;
  logicalName: string;
  datasheetFunction?: string;
  electricalType: PinElectricalType;
  voltageDomainV?: VoltageDomainSpec;
  requiresThermalPadGnd?: boolean;
  connectedNet: ContractTriState<string>;
}

export interface PcbPadGeometry {
  padNumber: string;
  netName: string;
  xMil: number;
  yMil: number;
  layerId?: number;
}

export interface PcbComponentPlacement {
  primitiveId?: string;
  xMil: number;
  yMil: number;
  layerId: number;
  rotationDeg: number;
  pads: PcbPadGeometry[];
}

export interface ResistorElectricalSpec {
  resistanceOhms: number;
  tolerancePct?: number;
  ratedPowerMw?: number;
}

export interface CapacitorElectricalSpec {
  nominalUf: number;
  ratedVoltageV: number;
  dielectric: "C0G" | "X7R" | "X5R" | "Y5V" | "Tantalum" | "Aluminum" | "Unknown";
  esrOhm?: number;
}

export interface RegulatorElectricalSpec {
  topology: "LDO" | "BUCK" | "BOOST";
  vinMinV: number;
  vinMaxV: number;
  voutV: number;
  dropoutV?: number;
  maxOutputCurrentMa: number;
  minEffectiveOutputCapUf: number;
  minOutputEsrOhm?: number;
  maxOutputEsrOhm?: number;
  thetaJaCPerW?: number;
  maxJunctionTempC?: number;
  efficiencyMinPct?: number;
  switchingFreqKhz?: number;
  vrefV?: number;
  quiescentCurrentUa?: number;
  maxInputV?: number;
}

export interface InductorElectricalSpec {
  inductanceUh: number;
  saturationCurrentMa: number;
  dcrMohm: number;
}

export interface McuSystemSpec {
  expectedBoot0Pull?: "GND" | "VCC";
  requiresNrstFilterCap?: boolean;
  requiresSwdHeader?: boolean;
  requiresDecouplingPerPowerPin?: boolean;
  maxDecouplingDistanceMm?: number;
}

export interface UsbConnectorSpec {
  role: "sink_only" | "source" | "drp";
  hasExternalPdControllerWithIntegratedRd?: boolean;
}

export type ComponentRole =
  | "mcu"
  | "ldo"
  | "dcdc"
  | "usb_c_receptacle"
  | "usb_uart_bridge"
  | "sensor"
  | "resistor"
  | "capacitor"
  | "inductor"
  | "led"
  | "crystal"
  | "header"
  | "esd_diode"
  | "level_shifter"
  | "other";

export interface ComponentContract {
  designator: string;
  schematicPrimitiveId?: string;
  role: ComponentRole;
  mpn: ContractTriState<string>;
  lcscPartNumber: ContractTriState<string>;
  deviceUuid?: string;
  libraryUuid?: string;
  footprintName: ContractTriState<string>;
  valueText: ContractTriState<string>;
  assemblyTier?: "basic" | "promotional_extended" | "extended" | "unknown";
  stockCount?: number;
  unitPriceRmb?: number;
  maxCurrentDrawMa?: number;
  resistorSpec?: ResistorElectricalSpec;
  capacitorSpec?: CapacitorElectricalSpec;
  inductorSpec?: InductorElectricalSpec;
  regulatorSpec?: RegulatorElectricalSpec;
  mcuSpec?: McuSystemSpec;
  usbSpec?: UsbConnectorSpec;
  pcbPlacement?: PcbComponentPlacement;
  pins: PinContract[];
}

export interface PowerRailContract {
  netName: string;
  nominalVoltageV: number;
  tolerancePct: number;
  maxPeakCurrentMa: number;
  continuousCurrentMa?: number;
  maxAllowedDropMv?: number;
  sourcePinRef?: string;
  loadPinRefs: string[];
}

export interface RequirementClause {
  reqId: string;
  category: "board" | "power" | "interface" | "compute" | "debug" | "ui" | "sensor";
  title: string;
  specification: string;
  requiredRoles?: ComponentRole[];
  requiredDesignators?: string[];
  requiredNets?: string[];
  evidence: EvidenceRef[];
}

export interface InterfaceContract {
  id: string;
  protocol: "USB_C_SINK" | "USB2_FS" | "UART" | "I2C" | "SPI" | "SWD" | "GPIO";
  /** Protocol signal to actual schematic/PCB net mapping, e.g. { cc1: "CC1", cc2: "CC2" } or { scl: "I2C_SCL", sda: "I2C_SDA" } */
  nets: Record<string, string>;
  /** Endpoint pin refs (`Designator.PinNumber`), e.g. { hostTx: "U1.2", devRx: "U2.3" } */
  endpoints?: Record<string, string>;
  parameters: Record<string, number | string | boolean>;
  evidence: EvidenceRef[];
}

export interface PcbTraceSegment {
  id: string;
  netName: string;
  layerId: number;
  isInternalLayer?: boolean;
  isMainTrunk?: boolean;
  expectedCurrentMa?: number;
  widthMil: number;
  startXMil: number;
  startYMil: number;
  endXMil: number;
  endYMil: number;
}

export interface PcbViaPrimitive {
  id: string;
  netName: string;
  xMil: number;
  yMil: number;
  holeDiameterMil: number;
  diameterMil: number;
}

export interface DifferentialPairObservation {
  name: string;
  positiveNet: string;
  negativeNet: string;
  targetImpedanceOhm: number;
  estimatedImpedanceOhm?: number;
  positiveLengthMm: number;
  negativeLengthMm: number;
  maxAllowedSkewMm: number;
  crossesReferencePlaneSplit?: boolean;
}

export interface DfmPhysicalObservation {
  minTrackWidthMil?: number;
  minClearanceMil?: number;
  minViaHoleMil?: number;
  minAnnularRingMil?: number;
  minCopperToBoardEdgeMil?: number;
  silkscreenOnPadDesignators?: string[];
  acuteAngleNets?: string[];
  unroutedRatlineCount?: number;
  nativeSchDrcErrorCount?: number;
  nativePcbDrcErrorCount?: number;
}

export interface PcbPhysicalSnapshot {
  outlineBoundsMil?: { minX: number; minY: number; maxX: number; maxY: number };
  traces: PcbTraceSegment[];
  vias: PcbViaPrimitive[];
  differentialPairs: DifferentialPairObservation[];
  dfm: DfmPhysicalObservation;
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
  projectPath?: string;
  mode: "synthesis" | "diagnosis_eco";
  boardConstraints: {
    layers: 2 | 4 | 6;
    maxWidthMm?: number;
    maxHeightMm?: number;
    copperWeightOz: 1 | 2;
    ambientTempC?: number;
  };
  powerRails: PowerRailContract[];
  interfaces: InterfaceContract[];
  components: ComponentContract[];
  pcbPhysical?: PcbPhysicalSnapshot;
  requirements?: RequirementClause[];
  violations: RuleViolation[];
  proposedEcoPlan: EcoOperation[];
}

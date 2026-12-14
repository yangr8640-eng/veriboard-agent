import assert from "node:assert/strict";

import type {
  ComponentRole,
  RuleDomain,
} from "../../../packages/contract-ir/src/index.ts";

import {
  nativeZero,
  type NativeEvidence,
} from "./evidence.ts";

export type MutationAction = "repair" | "migrate";

export type SupportLevel =
  | "L0"
  | "L1"
  | "L2"
  | "L3"
  | "L4";

export type CircuitDomain =
  | "USB_C"
  | "LDO"
  | "BUCK"
  | "MCU"
  | "I2C"
  | "UART"
  | "USB_ESD"
  | "SENSOR"
  | "PASSIVE"
  | "OTHER";

export const SYSTEM_LIBRARY_UUID =
  "0819f05c4eef4c71ace90d822a990e87";

const ALL_RULES: readonly RuleDomain[] = [
  "E01_USBC_CC",
  "E02_UART_IO",
  "E03_I2C_PULLUP",
  "E04_POWER_TREE",
  "E05_LDO_STABILITY",
  "E06_DECOUPLING_3D",
  "E07_MCU_MINSYS",
  "E08_PIN_PAD_MAP",
  "E09_USB_ESD",
  "P09_CURRENT_CAPACITY",
  "P10_SI_RETURN_PATH",
  "M11_JLC_DFM",
  "S12_BOM_SUPPLY",
];

function unique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function hash(value: unknown): value is string {
  return typeof value === "string" &&
    /^[a-f0-9]{64}$/.test(value);
}

function integer(
  value: unknown,
  min: number,
  max: number
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max
  );
}

export interface LoadEnvelope {
  schemaVersion: "electrical-envelope-v1";

  provenance: "user_confirmed" | "reviewed_contract";
  evidenceId: string;

  sourceTreeSha256: string;

  vinMinMv: number;
  vinMaxMv: number;

  continuousMa: number;
  peakMa: number;
  ambientC: number;

  outputRangeMv: [number, number];
  loadAbsoluteMaximumMv: number;

  enableRequirement: {
    mode: "always_on";
  };
}

export function validateLoadEnvelope(
  value: unknown,
  expectedTreeSha256: string
): LoadEnvelope {
  assert(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value),
    "LOAD_ENVELOPE_REQUIRED"
  );

  const v = value as Partial<LoadEnvelope>;

  assert(
    v.schemaVersion === "electrical-envelope-v1" &&
      (
        v.provenance === "user_confirmed" ||
        v.provenance === "reviewed_contract"
      ) &&
      typeof v.evidenceId === "string" &&
      v.evidenceId.trim().length > 0 &&
      hash(expectedTreeSha256) &&
      v.sourceTreeSha256 === expectedTreeSha256,
    "LOAD_ENVELOPE_PROVENANCE_INVALID"
  );

  assert(
    integer(v.vinMinMv, 1, 100_000) &&
      integer(v.vinMaxMv, 1, 100_000) &&
      v.vinMinMv <= v.vinMaxMv,
    "LOAD_ENVELOPE_VIN_INVALID"
  );

  assert(
    integer(v.continuousMa, 1, 100_000) &&
      integer(v.peakMa, 1, 100_000) &&
      v.continuousMa <= v.peakMa &&
      integer(v.ambientC, -55, 150),
    "LOAD_ENVELOPE_CURRENT_OR_AMBIENT_INVALID"
  );

  assert(
    Array.isArray(v.outputRangeMv) &&
      v.outputRangeMv.length === 2 &&
      integer(v.outputRangeMv[0], 1, 100_000) &&
      integer(v.outputRangeMv[1], 1, 100_000) &&
      v.outputRangeMv[0] <= v.outputRangeMv[1] &&
      integer(v.loadAbsoluteMaximumMv, 1, 100_000) &&
      v.outputRangeMv[1] <= v.loadAbsoluteMaximumMv,
    "LOAD_ENVELOPE_OUTPUT_INVALID"
  );

  assert(
    v.enableRequirement?.mode === "always_on" &&
      Object.keys(v.enableRequirement).length === 1,
    "LOAD_ENVELOPE_ENABLE_UNSUPPORTED"
  );

  return {
    schemaVersion: "electrical-envelope-v1",
    provenance: v.provenance,
    evidenceId: v.evidenceId.trim(),
    sourceTreeSha256: expectedTreeSha256,
    vinMinMv: v.vinMinMv,
    vinMaxMv: v.vinMaxMv,
    continuousMa: v.continuousMa,
    peakMa: v.peakMa,
    ambientC: v.ambientC,
    outputRangeMv: [
      v.outputRangeMv[0],
      v.outputRangeMv[1],
    ],
    loadAbsoluteMaximumMv: v.loadAbsoluteMaximumMv,
    enableRequirement: { mode: "always_on" },
  };
}

export interface StackupResult {
  valid: boolean;
  copperLayers: number | null;
  conductorZMil: Record<string, number>;
  reason: string | null;
}

export function inspectStackup(
  input: unknown
): StackupResult {
  try {
    assert(
      input !== null && typeof input === "object",
      "STACKUP_MISSING"
    );

    const s = input as {
      unit?: unknown;
      totalThickness?: unknown;
      layers?: unknown;
    };

    assert.equal(s.unit, "mil", "STACKUP_UNIT_UNKNOWN");

    assert(
      Array.isArray(s.layers) &&
        s.layers.length >= 3 &&
        typeof s.totalThickness === "number" &&
        Number.isFinite(s.totalThickness) &&
        s.totalThickness > 0,
      "STACKUP_INCOMPLETE"
    );

    const layers = s.layers as Array<{
      layerId: number;
      zIndex: number;
      kind: string;
      layerType: string;
      thickness: number;
    }>;

    const ids = new Set<number>();
    const indexes = new Set<number>();

    for (const l of layers) {
      assert(
        l &&
          Number.isSafeInteger(l.layerId) &&
          Number.isSafeInteger(l.zIndex) &&
          !ids.has(l.layerId) &&
          !indexes.has(l.zIndex) &&
          Number.isFinite(l.thickness) &&
          l.thickness >= 0 &&
          ["copper", "dielectric", "other"].includes(l.kind),
        "STACKUP_LAYER_INVALID"
      );

      if (l.kind !== "other") {
        assert(l.thickness > 0, "ZERO_PHYSICAL_LAYER");
      }

      ids.add(l.layerId);
      indexes.add(l.zIndex);
    }

    const ordered = [...layers].sort(
      (a, b) => a.zIndex - b.zIndex
    );

    const copper = ordered.filter(
      (l) => l.kind === "copper"
    );

    assert(
      copper.length >= 2 &&
        copper[0]!.layerId === 1 &&
        copper[0]!.layerType === "TOP" &&
        copper.at(-1)!.layerId === 2 &&
        copper.at(-1)!.layerType === "BOTTOM",
      "OUTER_COPPER_UNPROVEN"
    );

    for (let i = 1; i < copper.length; i++) {
      const a = copper[i - 1]!;
      const b = copper[i]!;

      assert(
        ordered.some(
          (l) =>
            l.kind === "dielectric" &&
            l.zIndex > a.zIndex &&
            l.zIndex < b.zIndex
        ),
        "DIELECTRIC_BETWEEN_COPPER_MISSING"
      );
    }

    const conductorZMil: Record<string, number> = {};

    let height = 0;

    for (const l of ordered) {
      if (l.kind === "copper") {
        conductorZMil[String(l.layerId)] =
          height + l.thickness / 2;
      }

      height += l.thickness;
    }

    assert(
      Math.abs(height - s.totalThickness) <= 0.01,
      "STACKUP_THICKNESS_MISMATCH"
    );

    return {
      valid: true,
      copperLayers: copper.length,
      conductorZMil,
      reason: null,
    };
  } catch (error) {
    return {
      valid: false,
      copperLayers: null,
      conductorZMil: {},
      reason:
        error instanceof Error
          ? error.message
          : "STACKUP_INVALID",
    };
  }
}

export interface ComponentObservation {
  ref: string;

  schLcsc: string;
  pcbLcsc: string;

  schMpn: string;
  pcbMpn: string;

  schLibraryUuid: string;
  pcbLibraryUuid: string;

  pcbLocked: boolean | null;

  // 必须由实际目录匹配和引脚/封装验证产生。
  catalogMatch: {
    lcsc: string;
    mpn: string;
    role: ComponentRole;
    pinMapVerified: boolean;
    footprintVerified: boolean;
  } | null;
}

export interface DomainQualification {
  action: MutationAction;

  strategyId: string;

  sourceTreeSha256: string;
  semanticSha256: string;

  requiredRules: RuleDomain[];

  topologyMatched: boolean;
  geometryVerified: boolean;
  executionStrategyVerified: boolean;

  // 仅 migrate 使用。
  sourceBomMatched?: boolean;
  wholeOrderFeasible?: boolean;
}

export interface SupportInput {
  action: MutationAction;

  sourceTreeSha256: string;
  semanticSha256: string;

  projectUuid: string | null;

  manifestReadable: boolean;

  streamState: "PASSED" | "FAILED" | "UNMEASURED";

  boardCount: number;
  schematicCount: number;
  sheetCount: number;
  pcbCount: number;

  documentsMatched: boolean;
  liveReadbackComplete: boolean;

  stackup: unknown;

  components: readonly ComponentObservation[];

  componentSetsMatched: boolean;
  connectivityVerified: boolean;

  unsupportedCopperCount: number | null;

  observedInterfaces: readonly (
    "USB_C_SINK" |
    "USB2_FS" |
    "I2C" |
    "UART" |
    "SWD"
  )[];

  executedRules: readonly RuleDomain[];

  unsupportedFeatures: readonly string[] | null;

  native: NativeEvidence;

  qualification?: DomainQualification;
  loadEnvelope?: LoadEnvelope;
}

export interface SupportReport {
  action: MutationAction;
  level: SupportLevel;

  sourceTreeSha256: string;
  semanticSha256: string;

  copperLayers: number | null;

  recognizedDomains: CircuitDomain[];
  unknownComponents: string[];
  customLibraryComponents: string[];

  coveredChecks: string[];
  uncoveredAreas: string[];

  autoMutationAllowed: boolean;
  blockedReasons: string[];

  strategyId: string | null;
}

const roleDomains: Partial<
  Record<ComponentRole, CircuitDomain>
> = {
  usb_c_receptacle: "USB_C",
  ldo: "LDO",
  dcdc: "BUCK",
  mcu: "MCU",
  sensor: "SENSOR",
  resistor: "PASSIVE",
  capacitor: "PASSIVE",
  inductor: "PASSIVE",
};

const issuedReports = new WeakSet<SupportReport>();

export function isIssuedSupport(
  report: SupportReport
): boolean {
  return issuedReports.has(report);
}

export function classifySupport(
  input: SupportInput
): SupportReport {
  assert(
    input.action === "repair" ||
      input.action === "migrate",
    "INVALID_MUTATION_ACTION"
  );

  const reasons = new Set<string>();
  const covered = new Set<string>();
  const uncovered = new Set<string>();

  const unknown = new Set<string>();
  const custom = new Set<string>();
  const domains = new Set<CircuitDomain>();

  const stack = inspectStackup(input.stackup);

  const executed = new Set(
    input.executedRules.filter(
      (id) => ALL_RULES.includes(id)
    )
  );

  for (const id of executed) {
    covered.add(id);
  }

  for (const id of ALL_RULES) {
    if (!executed.has(id)) {
      uncovered.add("RULE_NOT_ESTABLISHED:" + id);
    }
  }

  uncovered.add("HARDWARE_POWER_ON_NOT_TESTED");
  uncovered.add("MANUFACTURER_DFM_NOT_CERTIFIED");
  uncovered.add("EMC_AND_SIGNAL_INTEGRITY_NOT_CERTIFIED");

  if (input.manifestReadable) {
    covered.add("FOLDER_MANIFEST");
  }

  if (input.streamState === "PASSED") {
    covered.add("SCH_PCB_STREAM_FORMAT");
  }

  if (input.native.schDrc.state === "MEASURED") {
    covered.add("NATIVE_SCH_DRC");
  }

  if (input.native.pcbDrc.state === "MEASURED") {
    covered.add("NATIVE_PCB_DRC");
  }

  if (input.native.ratlines.state === "MEASURED") {
    covered.add("NATIVE_RATLINES");
  }

  if (stack.valid) {
    covered.add("NATIVE_COPPER_STACKUP");
  } else {
    uncovered.add("PCB_STACKUP_UNPROVEN");
  }

  if (input.connectivityVerified) {
    covered.add("SCH_PCB_CONNECTIVITY");
  }

  const seen = new Set<string>();

  for (const c of input.components) {
    const ref = c.ref || "<missing>";

    if (!c.ref || seen.has(c.ref)) {
      reasons.add("COMPONENT_REFERENCE_AMBIGUOUS");
      unknown.add(ref);
    }

    seen.add(c.ref);

    const catalog = c.catalogMatch;

    const identityMatched =
      catalog !== null &&
      /^C(?!99)[1-9]\d*$/.test(c.schLcsc) &&
      c.schLcsc === c.pcbLcsc &&
      c.schLcsc === catalog.lcsc &&
      Boolean(c.schMpn.trim()) &&
      c.schMpn === c.pcbMpn &&
      c.schMpn === catalog.mpn &&
      catalog.role !== "other" &&
      catalog.pinMapVerified === true &&
      catalog.footprintVerified === true;

    if (!identityMatched || !catalog) {
      unknown.add(ref);
    } else {
      const domain = roleDomains[catalog.role];

      if (domain) domains.add(domain);

      if (
        catalog.role === "esd_diode" &&
        input.observedInterfaces.includes("USB2_FS")
      ) {
        // 只表示识别到 USB 域与防护器件。
        // 电气接法仍由 E09 确认。
        domains.add("USB_ESD");
      }
    }

    const pcbLibraryKnown =
      c.pcbLibraryUuid === SYSTEM_LIBRARY_UUID ||
      (
        Boolean(input.projectUuid) &&
        c.pcbLibraryUuid === input.projectUuid
      );

    if (
      c.schLibraryUuid !== SYSTEM_LIBRARY_UUID ||
      !pcbLibraryKnown
    ) {
      custom.add(ref);
    }

    if (c.pcbLocked !== false) {
      reasons.add("LOCK_STATE_UNSUPPORTED:" + ref);
    }
  }

  if (input.observedInterfaces.includes("I2C")) {
    domains.add("I2C");
  }

  if (input.observedInterfaces.includes("UART")) {
    domains.add("UART");
  }

  if (input.observedInterfaces.includes("USB_C_SINK")) {
    domains.add("USB_C");
  }

  if (unknown.size) {
    reasons.add("UNKNOWN_OR_UNVERIFIED_COMPONENT");
    uncovered.add("UNKNOWN_COMPONENT_ELECTRICAL_MODEL");
  }

  if (custom.size) {
    reasons.add("CUSTOM_LIBRARY_UNVERIFIED");
    uncovered.add("CUSTOM_LIBRARY_GEOMETRY");
  }

  if (input.unsupportedFeatures === null) {
    reasons.add("FEATURE_INVENTORY_UNMEASURED");
  } else {
    for (const feature of input.unsupportedFeatures) {
      reasons.add("UNSUPPORTED_FEATURE:" + feature);
      uncovered.add(feature);
    }
  }

  let level: SupportLevel = "L0";

  const paired =
    input.boardCount === 1 &&
    input.schematicCount === 1 &&
    input.sheetCount === 1 &&
    input.pcbCount === 1 &&
    input.documentsMatched === true;

  if (!input.manifestReadable) {
    reasons.add("MANIFEST_UNREADABLE");
  } else if (input.streamState === "FAILED") {
    reasons.add("STREAM_FORMAT_FAILED");
  } else {
    level = "L1";

    if (input.streamState !== "PASSED") {
      reasons.add("STREAM_FORMAT_UNMEASURED");
    }

    if (!paired) {
      reasons.add("SINGLE_PAIRED_DOCUMENT_REQUIRED");

      uncovered.add("MULTI_BOARD_OR_MULTI_SHEET_COVERAGE");
    }

    if (!input.liveReadbackComplete) {
      reasons.add("LIVE_READBACK_INCOMPLETE");
    }

    if (
      input.streamState === "PASSED" &&
      paired &&
      input.liveReadbackComplete
    ) {
      level = "L2";

      if (!stack.valid || stack.copperLayers !== 2) {
        reasons.add("TWO_LAYER_STACKUP_REQUIRED");
      }

      if (!input.components.length) {
        reasons.add("EMPTY_COMPONENT_INVENTORY");
      }

      if (!input.componentSetsMatched) {
        reasons.add("SCH_PCB_COMPONENT_SET_MISMATCH");
      }

      if (!input.connectivityVerified) {
        reasons.add("CONNECTIVITY_UNPROVEN");
      }

      if (input.unsupportedCopperCount !== 0) {
        reasons.add("COPPER_MODEL_INCOMPLETE");
        uncovered.add("UNSUPPORTED_COPPER_PRIMITIVES");
      }

      if (
        stack.valid &&
        stack.copperLayers === 2 &&
        input.components.length > 0 &&
        input.componentSetsMatched &&
        input.connectivityVerified &&
        input.unsupportedCopperCount === 0 &&
        unknown.size === 0 &&
        custom.size === 0 &&
        seen.size === input.components.length &&
        input.unsupportedFeatures !== null &&
        input.unsupportedFeatures.length === 0 &&
        executed.size > 0
      ) {
        level = "L3";
      }
    }
  }

  if (!hash(input.sourceTreeSha256) ||
      !hash(input.semanticSha256)) {
    reasons.add("PROJECT_FINGERPRINT_INVALID");
  }

  if (!input.projectUuid) {
    reasons.add("PROJECT_ID_UNPROVEN");
  }

  if (!input.native.complete) {
    reasons.add("NATIVE_MEASUREMENT_INCOMPLETE");
  } else if (!nativeZero(input.native)) {
    reasons.add("NATIVE_BASELINE_NOT_CLEAN");
  }

  if (!executed.size) {
    reasons.add("NO_DETERMINISTIC_RULE_COVERAGE");
  }

  const q = input.qualification;

  if (
    !q ||
    q.action !== input.action ||
    q.sourceTreeSha256 !== input.sourceTreeSha256 ||
    q.semanticSha256 !== input.semanticSha256 ||
    typeof q.strategyId !== "string" ||
    !q.strategyId.trim() ||
    q.topologyMatched !== true ||
    q.geometryVerified !== true ||
    q.executionStrategyVerified !== true ||
    !Array.isArray(q.requiredRules) ||
    q.requiredRules.length === 0 ||
    !q.requiredRules.every(
      (r) => ALL_RULES.includes(r) && executed.has(r)
    )
  ) {
    reasons.add("EXECUTION_STRATEGY_NOT_QUALIFIED");
  }

  if (input.action === "migrate") {
    if (
      q?.sourceBomMatched !== true ||
      q.wholeOrderFeasible !== true
    ) {
      reasons.add("WHOLE_ORDER_NOT_QUALIFIED");
    }

    try {
      validateLoadEnvelope(
        input.loadEnvelope,
        input.sourceTreeSha256
      );
    } catch {
      reasons.add("LOAD_ENVELOPE_UNPROVEN");
    }
  }

  if (
    level === "L3" &&
    reasons.size === 0
  ) {
    level = "L4";
  }

  if (level !== "L4" && reasons.size === 0) {
    reasons.add("INSUFFICIENT_DOMAIN_COVERAGE");
  }

  const report: SupportReport = {
    action: input.action,
    level,
    sourceTreeSha256: input.sourceTreeSha256,
    semanticSha256: input.semanticSha256,
    copperLayers: stack.copperLayers,
    recognizedDomains: [...domains].sort(),
    unknownComponents: unique([...unknown]),
    customLibraryComponents: unique([...custom]),
    coveredChecks: unique([...covered]),
    uncoveredAreas: unique([...uncovered]),
    autoMutationAllowed:
      level === "L4" && reasons.size === 0,
    blockedReasons: unique([...reasons]),
    strategyId: q?.strategyId ?? null,
  };

  for (const v of Object.values(report)) {
    if (Array.isArray(v)) Object.freeze(v);
  }

  Object.freeze(report);

  issuedReports.add(report);

  return report;
}

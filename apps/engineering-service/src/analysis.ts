import type {
  ComponentContract,
  HardwareContractDocument,
  PinContract,
  PinElectricalType,
  RuleDomain,
  RuleViolation,
} from "../../../packages/contract-ir/src/index.ts";

import {
  WIDTH_EPS_MIL,
} from "../../../packages/contract-ir/src/index.ts";

import {
  evaluateE01UsbCCc,
  evaluateE02UartIo,
  evaluateE04PowerTree,
  evaluateE05LdoStability,
  evaluateE06Decoupling3d,
  evaluateE07McuMinSys,
  evaluateE08PinPadMap,
  evaluateE09UsbEsd,
  evaluateM11JlcDfm,
  evaluateP09CurrentCapacity,
  evaluateS12BomSupply,
} from "../../../packages/vemre/src/index.ts";

import {
  padDistance3dMm,
  type ProductInspection,
} from "./inspection.ts";

import type {
  ProductReadback,
} from "./reader.ts";

import type {
  ProductCatalog,
  QualifiedDevice,
} from "./catalog.ts";

import type {
  LoadEnvelope,
  SupportInput,
} from "./support.ts";

export interface WidthFinding {
  net: string;
  minimumMil: number;
  observedMinimumMil: number;

  segments: Array<{
    id: string;
    layer: number;
    width: number;

    startX: number;
    startY: number;
    endX: number;
    endY: number;
  }>;

  locked: boolean;
}

export interface DecouplingObservation {
  pinRef: string;
  rail: string;
  capRef: string | null;

  distanceMm: number | null;
  limitMm: number;

  measured: boolean;
  passed: boolean | null;
}

export interface DeterministicAnalysis {
  contract: HardwareContractDocument | null;

  findings: RuleViolation[];

  executedRules: RuleDomain[];

  railWidthFindings: WidthFinding[];

  decoupling: DecouplingObservation[];

  observedInterfaces:
    SupportInput["observedInterfaces"];

  unsupportedFeatures: string[];

  limitations: string[];

  regulatedRail: string | null;
  inputRail: string | null;
  groundRail: string | null;
}

function minimum(values: number[]): number | undefined {
  if (!values.length) return undefined;

  return values.reduce(
    (a, b) => Math.min(a, b)
  );
}

function physicalCopperOz(
  input: unknown
): 1 | 2 | null {
  const s = input as {
    unit?: unknown;
    layers?: Array<{
      kind: string;
      thickness: number;
    }>;
  } | null;

  if (
    s?.unit !== "mil" ||
    !Array.isArray(s.layers)
  ) return null;

  const copper = s.layers.filter(
    (l) => l.kind === "copper"
  );

  if (copper.length < 2) return null;

  for (const oz of [1, 2] as const) {
    if (
      copper.every(
        (l) =>
          Number.isFinite(l.thickness) &&
          Math.abs(
            l.thickness - 1.378 * oz
          ) <= 0.01
      )
    ) return oz;
  }

  return null;
}

function supplyPassiveSpec(
  device: QualifiedDevice
): Partial<ComponentContract> {
  const part = device.supply;

  if (!part) return {};

  const value = part.properties.Value ?? "";

  if (part.role === "resistor") {
    const match =
      /^(\d+(?:\.\d+)?)(k|M)?Ω$/u.exec(value);

    if (!match) return {};

    const multiplier =
      match[2] === "k"
        ? 1000
        : match[2] === "M"
          ? 1_000_000
          : 1;

    return {
      resistorSpec: {
        resistanceOhms:
          Number(match[1]) * multiplier,
      },
    };
  }

  if (part.role === "capacitor") {
    const match =
      /^(\d+(?:\.\d+)?)(pF|nF|uF|µF|μF)$/u.exec(
        value
      );

    if (!match) return {};

    const multiplier =
      match[2] === "pF"
        ? 0.000001
        : match[2] === "nF"
          ? 0.001
          : 1;

    const voltageText =
      part.properties["Voltage Rating"] ??
      part.properties["Voltage Rated"] ??
      "";

    const voltage =
      /^(\d+(?:\.\d+)?)V$/.exec(voltageText);

    const dielectric =
      part.properties["Temperature Coefficient"];

    if (
      !voltage ||
      !["C0G", "X7R", "X5R", "Y5V"].includes(
        dielectric ?? ""
      )
    ) {
      return {};
    }

    return {
      capacitorSpec: {
        nominalUf: Number(match[1]) * multiplier,
        ratedVoltageV: Number(voltage[1]),

        dielectric: dielectric as
          | "C0G"
          | "X7R"
          | "X5R"
          | "Y5V",
      },
    };
  }

  return {};
}

function electricalType(
  model: QualifiedDevice,
  number: string
): {
  electrical: PinElectricalType;
  selector?: NonNullable<
    QualifiedDevice["candidate"]
  >["selectors"][number];
} {
  const entry = model.admitted;

  if (entry) {
    const bindings =
      entry.verification.boundPins.filter(
        (p) => p.pinNumber === number
      );

    const selectors = bindings
      .map((b) =>
        entry.candidate.selectors.find(
          (s) => s.logical === b.logical
        )
      )
      .filter(
        (s): s is NonNullable<typeof s> => Boolean(s)
      );

    const types = new Set(
      selectors.map((s) => s.electrical)
    );

    if (types.size === 1 && selectors[0]) {
      return {
        electrical: selectors[0].electrical,
        selector: selectors[0],
      };
    }
  }

  if (
    model.role === "resistor" ||
    model.role === "capacitor" ||
    model.role === "inductor"
  ) {
    return { electrical: "passive" };
  }

  const physical = model.supply?.pinout
    .find(([n]) => n === number)?.[1]
    .trim()
    .toUpperCase();

  const roles: Record<string, PinElectricalType> = {
    GND: "gnd",
    VIN: "power_in",
    IN: "power_in",
    VOUT: "power_out",
    OUT: "power_out",
    EN: "digital_in",
    NC: "nc",
  };

  return {
    electrical:
      physical && Object.hasOwn(roles, physical)
        ? roles[physical]!
        : "passive",
  };
}

function net(
  part: ComponentContract,
  pinNumber: string
): string {
  return part.pins.find(
    (p) => p.pinNumber === pinNumber
  )?.connectedNet.observed ?? "";
}

function terminalRoles(
  part: ComponentContract
): void {
  const sku = part.lcscPartNumber.observed;

  function set(
    number: string,
    type: PinElectricalType
  ): PinContract | undefined {
    const pin = part.pins.find(
      (p) => p.pinNumber === number
    );

    if (pin) pin.electricalType = type;

    return pin;
  }

  if (sku === "C2891839") {
    set("1", "gnd");
    set("2", "power_out");
    set("3", "power_in");
    set("4", "power_out");
  }

  if (sku === "C2909890") {
    set("1", "open_drain");
    set("2", "open_drain");
    set("3", "power_in");
    set("4", "gnd");

    const ep = set("5", "gnd");

    if (ep) ep.requiresThermalPadGnd = true;
  }

  if (sku === "C2977777") {
    set("3", "gnd");
    set("5", "power_in");
    set("6", "digital_out");
    set("7", "digital_in");
  }

  if (sku === "C529330") {
    set("4", "power_in");
    set("5", "gnd");

    // PA2 / PA3 的 UART 功能须由外围连接证明。
    // 后续在接口拓扑匹配阶段完成绑定。
  }

  if (
    sku === "C5446" ||
    sku === "C39051"
  ) {
    set("1", "gnd");
    set("2", "power_out");
    set("3", "power_in");
  }

  if (sku === "C404027") {
    set("1", "power_in");
    set("2", "gnd");
    set("3", "digital_in");
    set("4", "nc");
    set("5", "power_out");
  }
}

function supplyRegulatorSpec(
  catalog: ProductCatalog,
  device: QualifiedDevice
): ComponentContract["regulatorSpec"] {
  if (
    device.role !== "ldo" ||
    ![
      "C5446",
      "C39051",
      "C404027",
    ].includes(device.lcsc)
  ) {
    return undefined;
  }

  const r =
    catalog.supply.ratings[device.lcsc];

  const e =
    catalog.supply.electrical[device.lcsc];

  if (!r || !e) return undefined;

  const required = [
    r[0],
    r[1],
    r[2],
    r[3],
    r[6],
    e[1],
    e[2],
    e[4],
    e[5],
  ];

  if (
    !required.every(
      (v) =>
        typeof v === "number" &&
        Number.isFinite(v)
    )
  ) {
    return undefined;
  }

  const theta = r[5];

  return {
    topology: "LDO",

    vinMinV: Number(e[1]) / 1000,

    vinMaxV:
      Math.min(
        Number(r[0]),
        Number(e[2])
      ) / 1000,

    voutV: Number(r[1]) / 1000,

    maxOutputCurrentMa: Number(r[2]),

    dropoutV: Number(r[3]) / 1000,

    // 输入与输出最小有效容量取较大值，
    // 作为产品复核的保守筛查门限。
    minEffectiveOutputCapUf:
      Math.max(
        Number(e[4]),
        Number(e[5])
      ) / 1000,

    maxJunctionTempC: Number(r[6]),

    ...(
      typeof theta === "number" &&
      Number.isFinite(theta) &&
      theta > 0
        ? { thetaJaCPerW: theta }
        : {}
    ),
  };
}

function componentNetProof(
  component: ComponentContract,
  pinNumber: string,
  electrical: PinElectricalType
): void {
  const p = component.pins.find(
    (pin) => pin.pinNumber === pinNumber
  );

  if (p) p.electricalType = electrical;
}

function matchingPair(
  c: ComponentContract,
  x: string,
  y: string
): boolean {
  const a = net(c, "1");
  const b = net(c, "2");

  return (
    (a === x && b === y) ||
    (a === y && b === x)
  );
}

function railTopology(
  components: ComponentContract[]
) {
  const usb = components.filter(
    (c) =>
      c.lcscPartNumber.observed === "C165948"
  );

  const regulators = components.filter(
    (c) =>
      c.role === "ldo" &&
      [
        "C2891839",
        "C5446",
        "C39051",
        "C404027",
      ].includes(
        c.lcscPartNumber.observed ?? ""
      )
  );

  if (
    usb.length !== 1 ||
    regulators.length !== 1
  ) return null;

  const connector = usb[0]!;
  const regulator = regulators[0]!;

  const input = net(connector, "A4B9");
  const gnd = net(connector, "A1B12");

  if (
    !input ||
    !gnd ||
    input === gnd ||
    net(connector, "B4A9") !== input ||
    net(connector, "B1A12") !== gnd
  ) return null;

  const sku =
    regulator.lcscPartNumber.observed;

  let output = "";

  if (sku === "C2891839") {
    output = net(regulator, "2");

    if (
      net(regulator, "1") !== gnd ||
      net(regulator, "3") !== input ||
      net(regulator, "4") !== output
    ) return null;
  } else if (
    sku === "C5446" ||
    sku === "C39051"
  ) {
    output = net(regulator, "2");

    if (
      net(regulator, "1") !== gnd ||
      net(regulator, "3") !== input ||
      regulator.pins.length !== 3
    ) return null;
  } else if (sku === "C404027") {
    output = net(regulator, "5");

    const nc = regulator.pins.find(
      (p) => p.pinNumber === "4"
    );

    if (
      net(regulator, "1") !== input ||
      net(regulator, "2") !== gnd ||
      net(regulator, "3") !== input ||
      !nc ||
      nc.electricalType !== "nc" ||
      nc.connectedNet.observed !== "" ||
      regulator.pins.length !== 5
    ) return null;
  } else {
    return null;
  }

  if (
    !output ||
    new Set([input, gnd, output]).size !== 3
  ) return null;

  return {
    input,
    gnd,
    output,
  };
}

export function detectRailWidthFindings(
  raw: ProductReadback,
  rails: readonly string[],
  minimumMil = 10
): WidthFinding[] {
  const pcb = raw.pcbs[0];

  if (!pcb || raw.pcbs.length !== 1) return [];

  const results: WidthFinding[] = [];

  for (const netName of [...new Set(rails)].sort()) {
    const all = pcb.traces.filter(
      (t) =>
        t.net === netName &&
        (t.layer === 1 || t.layer === 2)
    );

    const below = all.filter(
      (t) => t.width + WIDTH_EPS_MIL < minimumMil
    );

    if (!below.length) continue;

    results.push({
      net: netName,
      minimumMil,

      observedMinimumMil: minimum(
        all.map((t) => t.width)
      )!,

      locked: below.some(
        (t) => t.locked !== false
      ),

      segments: below.map((t) => ({
        id: t.id,
        layer: t.layer,
        width: t.width,

        startX: t.startX,
        startY: t.startY,
        endX: t.endX,
        endY: t.endY,
      })),
    });
  }

  return results;
}

export function analyzeProduct(
  raw: ProductReadback,
  inspection: ProductInspection,
  catalog: ProductCatalog,
  envelope?: LoadEnvelope
): DeterministicAnalysis {
  const problems: string[] = [];

  const limitations = [
    "NO_PHYSICAL_POWER_ON",
    "NO_MANUFACTURER_DFM_CERTIFICATE",
    "NO_IMPEDANCE_SOLVER",
    "NO_REFERENCE_PLANE_CONTINUITY_PROOF",
    "PAD_OUTLINE_DIMENSIONS_NOT_LIVE_DECODED",
  ];

  const empty = (): DeterministicAnalysis => ({
    contract: null,
    findings: [],
    executedRules: [],
    railWidthFindings: [],
    decoupling: [],
    observedInterfaces: [],

    unsupportedFeatures: [...new Set(problems)],
    limitations,

    inputRail: null,
    regulatedRail: null,
    groundRail: null,
  });

  if (!inspection.paired) {
    problems.push("MULTI_DOCUMENT_OR_PARTIAL_PROJECT");
    return empty();
  }

  const layers = inspection.stackup.copperLayers;

  if (
    !inspection.stackup.valid ||
    (layers !== 2 && layers !== 4 && layers !== 6)
  ) {
    problems.push("IR_STACKUP_NOT_REPRESENTABLE");
    return empty();
  }

  const page = raw.pages[0]!;
  const pcb = raw.pcbs[0]!;

  const copperOz = physicalCopperOz(pcb.stackup);

  if (!copperOz) {
    problems.push("COPPER_WEIGHT_UNPROVEN");
    return empty();
  }

  if (!inspection.componentSetsMatched) {
    problems.push("COMPONENT_SET_MISMATCH");
    return empty();
  }

  const byPcb = new Map(
    pcb.components.map((p) => [p.ref, p])
  );

  const records = new Map(
    inspection.bindings.map((b) => [b.ref, b])
  );

  const components: ComponentContract[] = [];

  for (const sch of page.components) {
    const binding = records.get(sch.ref);
    const actual = byPcb.get(sch.ref);

    const device = catalog.devices.get(sch.lcsc);

    if (
      !binding ||
      !actual ||
      !device ||
      !binding.identityPassed ||
      !binding.pinMapPassed ||
      !binding.footprintPassed
    ) {
      problems.push(
        "UNQUALIFIED_COMPONENT:" + sch.ref
      );

      continue;
    }

    const candidate = device.candidate;

    const pins: PinContract[] = sch.pins.map((pin) => {
      const role = electricalType(
        device,
        pin.number
      );

      return {
        pinNumber: pin.number,
        padNumber: pin.number,
        logicalName: pin.name,

        electricalType:
          pin.noConnected === true
            ? "nc"
            : role.electrical,

        ...(role.selector?.voltageDomainV
          ? {
              voltageDomainV:
                role.selector.voltageDomainV,
            }
          : {}),

        ...(role.selector?.requiresThermalPadGnd
          ? {
              requiresThermalPadGnd: true,
            }
          : {}),

        connectedNet: {
          observed: binding.nets[pin.number],

          evidence: [{
            sourceType: "measured_readback",

            documentId: page.uuid,

            quoteOrFormula:
              "JLCEDA netlist " +
              sch.ref + "." + pin.number,
          }],
        },
      };
    });

    const passive = supplyPassiveSpec(device);

    const component: ComponentContract = {
      designator: sch.ref,
      role: device.role,

      schematicPrimitiveId: sch.primitiveId,

      mpn: {
        observed: sch.mpn,
        evidence: [],
      },

      lcscPartNumber: {
        observed: sch.lcsc,
        evidence: [],
      },

      footprintName: {
        observed: sch.footprint.name,
        evidence: [],
      },

      valueText: {
        observed: sch.value,
        evidence: [],
      },

      deviceUuid: device.systemDeviceUuid,
      libraryUuid: SYSTEM,

      assemblyTier:
        device.supply?.assemblyTier ??
        candidate?.assemblyTier,

      resistorSpec:
        candidate?.resistorSpec ??
        passive.resistorSpec,

      capacitorSpec:
        candidate?.capacitorSpec ??
        passive.capacitorSpec,

      inductorSpec: candidate?.inductorSpec,
      regulatorSpec:
        supplyRegulatorSpec(catalog, device) ??
        candidate?.regulatorSpec,

      mcuSpec: candidate?.mcuSpec,
      usbSpec: candidate?.usbSpec,

      pins,

      pcbPlacement: {
        primitiveId: actual.primitiveId,

        xMil: actual.x,
        yMil: actual.y,

        rotationDeg: actual.rotation,
        layerId: actual.layer,

        pads: actual.pads.map((p) => ({
          padNumber: p.padNumber,
          netName: p.net,
          xMil: p.x,
          yMil: p.y,
          layerId: p.layer,
        })),
      },
    };

    terminalRoles(component);

    if (
      component.role === "resistor" &&
      !component.resistorSpec
    ) {
      problems.push(
        "RESISTOR_SPEC_UNPROVEN:" + sch.ref
      );
    }

    if (
      component.role === "capacitor" &&
      !component.capacitorSpec
    ) {
      problems.push(
        "CAPACITOR_SPEC_UNPROVEN:" + sch.ref
      );
    }

    components.push(component);
  }

  if (components.length !== page.components.length) {
    problems.push("INCOMPLETE_TYPED_COMPONENT_SET");

    return empty();
  }

  const interfaces = new Set<
    "USB_C_SINK" |
    "USB2_FS" |
    "I2C" |
    "UART" |
    "SWD"
  >();

  const usb = components.find(
    (c) => c.lcscPartNumber.observed === "C165948"
  );

  const bridge = components.find(
    (c) => c.lcscPartNumber.observed === "C2977777"
  );

  const mcu = components.find(
    (c) => c.lcscPartNumber.observed === "C529330"
  );

  const sensor = components.find(
    (c) => c.lcscPartNumber.observed === "C2909890"
  );

  if (usb && usb.usbSpec?.role === "sink_only") {
    interfaces.add("USB_C_SINK");
  }

  if (
    usb &&
    net(usb, "A6") &&
    net(usb, "A7") &&
    net(usb, "A6") === net(usb, "B6") &&
    net(usb, "A7") === net(usb, "B7")
  ) {
    interfaces.add("USB2_FS");
  }

  if (bridge && mcu) {
    const tx = net(bridge, "6");
    const rx = net(bridge, "7");

    const mcuTx = net(mcu, "9");
    const mcuRx = net(mcu, "10");

    if (
      tx &&
      rx &&
      mcuTx &&
      mcuRx &&
      [mcuTx, mcuRx].includes(tx) &&
      [mcuTx, mcuRx].includes(rx)
    ) {
      interfaces.add("UART");

      componentNetProof(
        mcu,
        "9",
        "digital_out"
      );

      componentNetProof(
        mcu,
        "10",
        "digital_in"
      );
    }
  }

  if (
    sensor &&
    mcu &&
    net(sensor, "1") &&
    net(sensor, "2") &&
    net(sensor, "1") === net(mcu, "17") &&
    net(sensor, "2") === net(mcu, "16")
  ) {
    interfaces.add("I2C");
  }

  const topology = railTopology(components);

  if (!topology) {
    problems.push("RAIL_TOPOLOGY_NOT_QUALIFIED");
  }

  const contract: HardwareContractDocument = {
    schemaVersion: "0.1.0",

    projectName: raw.projectName,

    mode: "diagnosis_eco",

    boardConstraints: {
      layers,
      copperWeightOz: copperOz,

      ...(envelope
        ? { ambientTempC: envelope.ambientC }
        : {}),
    },

    components,

    powerRails: [],
    interfaces: [],

    pcbPhysical: {
      ...(pcb.outlineBounds
        ? {
            outlineBoundsMil: pcb.outlineBounds,
          }
        : {}),

      traces: pcb.traces.map((t) => ({
        id: t.id,

        netName: t.net,
        layerId: t.layer,

        widthMil: t.width,

        startXMil: t.startX,
        startYMil: t.startY,
        endXMil: t.endX,
        endYMil: t.endY,

        isInternalLayer:
          t.layer !== 1 && t.layer !== 2,
      })),

      vias: pcb.vias.map((v) => ({
        id: v.id,
        netName: v.net,

        xMil: v.x,
        yMil: v.y,

        holeDiameterMil: v.holeDiameter,
        diameterMil: v.diameter,
      })),

      differentialPairs: [],

      dfm: {
        minTrackWidthMil: minimum(
          pcb.traces.map((t) => t.width)
        ),

        minViaHoleMil: minimum(
          pcb.vias.map((v) => v.holeDiameter)
        ),

        minAnnularRingMil: minimum(
          pcb.vias.map(
            (v) =>
              (v.diameter - v.holeDiameter) / 2
          )
        ),

        ...(raw.native.schDrc.value !== null
          ? {
              nativeSchDrcErrorCount:
                raw.native.schDrc.value,
            }
          : {}),

        ...(raw.native.pcbDrc.value !== null
          ? {
              nativePcbDrcErrorCount:
                raw.native.pcbDrc.value,
            }
          : {}),

        ...(raw.native.ratlines.value !== null
          ? {
              unroutedRatlineCount:
                raw.native.ratlines.value,
            }
          : {}),
      },
    },

    violations: [],
    proposedEcoPlan: [],
  };

  if (topology && envelope) {
    contract.powerRails.push({
      netName: topology.input,

      nominalVoltageV:
        (envelope.vinMinMv + envelope.vinMaxMv) /
          2000,

      tolerancePct:
        100 *
        (envelope.vinMaxMv - envelope.vinMinMv) /
        (envelope.vinMaxMv + envelope.vinMinMv),

      maxPeakCurrentMa: envelope.peakMa,

      continuousCurrentMa:
        envelope.continuousMa,

      loadPinRefs: [],
    });

    contract.powerRails.push({
      netName: topology.output,

      nominalVoltageV:
        (
          envelope.outputRangeMv[0] +
          envelope.outputRangeMv[1]
        ) / 2000,

      tolerancePct:
        100 *
        (
          envelope.outputRangeMv[1] -
          envelope.outputRangeMv[0]
        ) /
        (
          envelope.outputRangeMv[1] +
          envelope.outputRangeMv[0]
        ),

      maxPeakCurrentMa: envelope.peakMa,

      continuousCurrentMa:
        envelope.continuousMa,

      loadPinRefs: [],
    });

    limitations.push(
      "INPUT_CURRENT_SCREEN_USES_OUTPUT_LOAD_ONLY"
    );
  } else {
    limitations.push(
      "LOAD_ENVELOPE_NOT_SUPPLIED",
      "P09_CURRENT_AND_DROP_NOT_MEASURED"
    );
  }

  limitations.push(
    "I2C_SPEED_AND_BUS_CAPACITANCE_NOT_CONFIRMED",
    "P10_DIFFERENTIAL_PAIR_CONTRACT_NOT_SUPPLIED"
  );

  const findings: RuleViolation[] = [];
  const executedRules: RuleDomain[] = [];

  function evaluate(
    id: RuleDomain,
    evaluator: (
      document: HardwareContractDocument
    ) => RuleViolation[]
  ): void {
    const detected = evaluator(contract);

    findings.push(...detected);
    executedRules.push(id);
  }

  if (
    interfaces.has("USB_C_SINK")
  ) {
    evaluate("E01_USBC_CC", evaluateE01UsbCCc);
  }

  if (interfaces.has("UART")) {
    evaluate("E02_UART_IO", evaluateE02UartIo);
  }

  if (
    components.some(
      (c) => c.pins.some(
        (p) =>
          p.electricalType === "power_in" ||
          p.electricalType === "gnd"
      )
    )
  ) {
    evaluate("E04_POWER_TREE", evaluateE04PowerTree);
  }

  if (
    components.some(
      (c) =>
        c.role === "ldo" &&
        c.regulatorSpec !== undefined
    )
  ) {
    evaluate("E05_LDO_STABILITY", evaluateE05LdoStability);

    limitations.push(
      "E05_CAPACITANCE_BIAS_IS_ENGINEERING_SCREEN",
      "E05_THERMAL_MODEL_NOT_CUSTOM_BOARD_QUALIFICATION"
    );
  }

  const decoupling: DecouplingObservation[] = [];

  if (
    components.some(
      (c) =>
        c.role === "mcu" ||
        c.role === "sensor" ||
        c.role === "usb_uart_bridge"
    )
  ) {
    evaluate(
      "E06_DECOUPLING_3D",
      evaluateE06Decoupling3d
    );

    for (const ic of components) {
      if (
        !["mcu", "sensor", "usb_uart_bridge"]
          .includes(ic.role)
      ) continue;

      const actualIc = byPcb.get(ic.designator)!;

      for (const pin of ic.pins) {
        if (pin.electricalType !== "power_in") {
          continue;
        }

        const rail = pin.connectedNet.observed;

        if (!rail) continue;

        const icPads = actualIc.pads.filter(
          (p) =>
            p.padNumber === pin.padNumber &&
            p.net === rail
        );

        let best: number | null = null;
        let capRef: string | null = null;

        const limit =
          ic.mcuSpec?.maxDecouplingDistanceMm ??
          3;

        for (const cap of components) {
          if (
            cap.role !== "capacitor" ||
            !cap.capacitorSpec ||
            cap.capacitorSpec.nominalUf > 2.2
          ) continue;

          const ground =
            topology?.gnd ?? "GND";

          if (
            !matchingPair(cap, rail, ground)
          ) continue;

          const actualCap = byPcb.get(
            cap.designator
          )!;

          const capPads = actualCap.pads.filter(
            (p) => p.net === rail
          );

          for (const a of icPads) {
            for (const b of capPads) {
              const d = padDistance3dMm(
                a,
                b,
                inspection.stackup
              );

              if (
                d !== null &&
                (best === null || d < best)
              ) {
                best = d;

                capRef =
                  cap.designator +
                  "." +
                  b.padNumber;
              }
            }
          }
        }

        decoupling.push({
          pinRef:
            ic.designator + "." + pin.pinNumber,

          rail,
          capRef,

          distanceMm: best,
          limitMm: limit,

          measured: best !== null,

          passed:
            best === null
              ? null
              : best <= limit,
        });

        if (best === null) {
          limitations.push(
            "E06_XYZ_UNMEASURED:" +
            ic.designator + "." + pin.pinNumber
          );
        } else if (
          best > limit &&
          !findings.some(
            (v) =>
              v.rule === "E06_DECOUPLING_3D" &&
              v.affectedDesignators.includes(
                ic.designator
              )
          )
        ) {
          findings.push({
            id:
              "E06-XYZ-" +
              ic.designator +
              "-" +
              pin.pinNumber,

            rule: "E06_DECOUPLING_3D",
            severity: "P1",

            title:
              "去耦焊盘三维距离超限",

            detail:
              `${ic.designator}.${pin.pinNumber}` +
              ` → ${capRef}: ` +
              `${best.toFixed(6)} mm > ${limit} mm`,

            affectedDesignators: [
              ic.designator,
              capRef!.split(".")[0]!,
            ],

            affectedNets: [rail],

            evidence: [{
              sourceType: "measured_readback",
              documentId: pcb.uuid,

              quoteOrFormula:
                "hypot(dxMil,dyMil,dzMil)*0.0254",
            }],
          });
        }
      }
    }
  }

  if (components.some((c) => c.role === "mcu")) {
    evaluate("E07_MCU_MINSYS", evaluateE07McuMinSys);
  }

  evaluate("E08_PIN_PAD_MAP", evaluateE08PinPadMap);

  if (interfaces.has("USB2_FS")) {
    evaluate("E09_USB_ESD", evaluateE09UsbEsd);
  }

  if (
    envelope &&
    topology &&
    contract.powerRails.every(
      (r) => pcb.traces.some(
        (t) => t.net === r.netName
      )
    )
  ) {
    evaluate(
      "P09_CURRENT_CAPACITY",
      evaluateP09CurrentCapacity
    );
  }

  if (
    raw.native.ratlines.state === "MEASURED" &&
    pcb.traces.length > 0
  ) {
    evaluate("M11_JLC_DFM", evaluateM11JlcDfm);

    limitations.push(
      "M11_CLEARANCE_EDGE_SILK_NOT_FULLY_MEASURED"
    );
  }

  evaluate("S12_BOM_SUPPLY", evaluateS12BomSupply);

  limitations.push(
    "S12_NO_REALTIME_STOCK_QUERY"
  );

  contract.violations = findings;

  if (!pcb.outlineVerifiedRectangle) {
    problems.push("OUTLINE_NOT_QUALIFIED");
  }

  if (!pcb.traces.length) {
    problems.push("NO_COPPER_TRACES");
  }

  if (inspection.lockedTraceIds.length) {
    problems.push("LOCKED_OR_UNMEASURED_TRACE");
  }

  if (
    topology &&
    envelope &&
    !contract.powerRails.every(
      (rail) =>
        pcb.traces.some(
          (t) =>
            t.net === rail.netName &&
            (t.layer === 1 || t.layer === 2)
        )
    )
  ) {
    problems.push(
      "DECLARED_RAIL_HAS_NO_MEASURED_COPPER"
    );
  }

  if (
    topology &&
    envelope &&
    components.some(
      (c) =>
        c.role === "ldo" &&
        !c.regulatorSpec
    )
  ) {
    problems.push(
      "REGULATOR_ELECTRICAL_SPEC_UNPROVEN"
    );
  }

  const railWidthFindings = topology
    ? detectRailWidthFindings(
        raw,
        [
          topology.input,
          topology.output,
          topology.gnd,
        ],
        10
      )
    : [];

  return {
    contract,

    findings,
    executedRules,

    railWidthFindings,

    decoupling,

    observedInterfaces: [...interfaces],

    unsupportedFeatures: [
      ...new Set(problems),
    ].sort(),

    limitations: [
      ...new Set(limitations),
    ].sort(),

    inputRail: topology?.input ?? null,
    regulatedRail: topology?.output ?? null,
    groundRail: topology?.gnd ?? null,
  };
}

import {
  SYSTEM_LIBRARY_UUID as SYSTEM,
} from "./support.ts";

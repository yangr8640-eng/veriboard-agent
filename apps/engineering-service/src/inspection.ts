import assert from "node:assert/strict";

import {
  applySchTransform,
} from "../../../packages/device-resolver/src/index.ts";

import {
  SYSTEM_LIBRARY_UUID,
  inspectStackup,
  type ComponentObservation,
} from "./support.ts";

import {
  contentHash,
  type Json,
} from "./plan.ts";

import type {
  ProductCatalog,
  QualifiedDevice,
} from "./catalog.ts";

import type {
  ObservedSchPart,
  ObservedPcbPart,
  ObservedPad,
  ExportedPart,
  ProductReadback,
} from "./reader.ts";

export const PAD_AXIS_EPS_MIL = 0.055;

export const SCH_AXIS_EPS = 0.001;

export interface BindingRecord {
  ref: string;
  lcsc: string;

  identityPassed: boolean;
  pinMapPassed: boolean;
  footprintPassed: boolean;
  connectivityPassed: boolean;

  maxSchAxisError: number | null;
  maxPadAxisErrorMil: number | null;

  issues: string[];

  observation: ComponentObservation;

  nets: Record<string, string>;
}

export interface ProductInspection {
  paired: boolean;

  componentSetsMatched: boolean;

  connectivityVerified: boolean;
  geometryVerified: boolean;

  unknownOrCustom: string[];

  unsupportedCopperCount: number | null;
  lockedTraceIds: string[];

  bindings: BindingRecord[];

  problems: string[];

  semanticSnapshot: Json;
  semanticSha256: string;

  stackup: ReturnType<typeof inspectStackup>;
}

export function rotatePcbPoint(
  x: number,
  y: number,
  anchorX: number,
  anchorY: number,
  rotationDeg: number
) {
  assert(
    [x, y, anchorX, anchorY, rotationDeg]
      .every(Number.isFinite),
    "NONFINITE_PCB_TRANSFORM"
  );

  const radians = rotationDeg * Math.PI / 180;

  const c = Math.cos(radians);
  const s = Math.sin(radians);

  return {
    x: anchorX + x * c - y * s,
    y: anchorY + x * s + y * c,
  };
}

export function parseStrictProtel(
  input: string
): Map<string, string> {
  const text = input.replace(/^\uFEFF/, "");

  assert(
    text.startsWith("PROTEL NETLIST 2.0"),
    "PROTEL_HEADER_INVALID"
  );

  const pins = new Map<string, string>();

  let inside = false;
  let net: string | null = null;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();

    if (!line) continue;

    if (line === "(") {
      assert(!inside, "NESTED_PROTEL_NET");

      inside = true;
      net = null;

      continue;
    }

    if (line === ")") {
      assert(
        inside && net !== null,
        "INVALID_PROTEL_NET_END"
      );

      inside = false;
      net = null;

      continue;
    }

    if (!inside) continue;

    if (net === null) {
      net = line;
      continue;
    }

    const token = line.split(/\s+/)[0]!;

    const index = token.lastIndexOf("-");

    assert(
      index > 0 && index < token.length - 1,
      "INVALID_PROTEL_TERMINAL"
    );

    const ref =
      token.slice(0, index) +
      "." +
      token.slice(index + 1);

    assert(
      !pins.has(ref),
      "DUPLICATE_PROTEL_TERMINAL:" + ref
    );

    pins.set(ref, net);
  }

  assert(!inside, "UNCLOSED_PROTEL_NET");

  return pins;
}

function exact(a: string, b: string): boolean {
  return (
    Boolean(a) &&
    Boolean(b) &&
    a.trim() === b.trim()
  );
}

function sameSet(
  a: readonly string[],
  b: readonly string[]
): boolean {
  return (
    a.length === b.length &&
    new Set(a).size === a.length &&
    new Set(b).size === b.length &&
    JSON.stringify([...a].sort()) ===
      JSON.stringify([...b].sort())
  );
}

function legalRef(ref: string): boolean {
  return (
    /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(ref) &&
    !["constructor", "prototype", "__proto__"]
      .includes(ref)
  );
}

function maxError(
  old: number | null,
  value: number
): number {
  return old === null
    ? value
    : Math.max(old, value);
}

export function inspectBinding(
  sch: ObservedSchPart,
  pcb: ObservedPcbPart | undefined,
  exported: ExportedPart | undefined,
  protel: ReadonlyMap<string, string>,
  model: QualifiedDevice | undefined,
  projectUuid: string
): BindingRecord {
  const issues: string[] = [];

  const nets: Record<string, string> =
    Object.create(null) as Record<string, string>;

  const check = (
    ok: unknown,
    reason: string
  ): boolean => {
    if (!ok) issues.push(reason);

    return Boolean(ok);
  };

  const identityChecks: boolean[] = [
    check(legalRef(sch.ref), "INVALID_REFERENCE"),

    check(
      sch.componentType === "part",
      "NOT_SINGLE_PART"
    ),

    check(Boolean(model), "CATALOG_ENTRY_MISSING"),

    check(Boolean(pcb), "PCB_PART_MISSING"),

    check(Boolean(exported), "JLC_PART_MISSING"),

    check(
      sch.component.libraryUuid ===
        SYSTEM_LIBRARY_UUID &&
      sch.footprint.libraryUuid ===
        SYSTEM_LIBRARY_UUID &&
      sch.symbol.libraryUuid ===
        SYSTEM_LIBRARY_UUID,
      "SCH_CUSTOM_LIBRARY"
    ),

    check(
      sch.mirror !== true,
      "MIRRORED_SYMBOL_UNSUPPORTED"
    ),

    check(
      sch.addIntoPcb !== false,
      "SCH_NOT_PCB_COMPONENT"
    ),

    check(
      Boolean(sch.primitiveId) &&
        Boolean(sch.uniqueId),
      "SCH_IDENTITY_MISSING"
    ),
  ];

  if (pcb && exported && model) {
    identityChecks.push(
      check(
        sch.ref === pcb.ref &&
          sch.ref === exported.ref,
        "DESIGNATOR_MISMATCH"
      ),

      check(
        exact(sch.uniqueId, pcb.uniqueId),
        "UNIQUE_ID_MISMATCH"
      ),

      check(
        exact(
          sch.component.uuid,
          pcb.component.uuid
        ),
        "LOCAL_DEVICE_UUID_MISMATCH"
      ),

      check(
        exact(
          sch.footprint.uuid,
          pcb.footprint.uuid
        ) &&
        exact(
          sch.footprint.uuid,
          exported.footprint
        ),
        "LOCAL_FOOTPRINT_UUID_MISMATCH"
      ),

      check(
        exact(
          sch.footprint.name,
          pcb.footprint.name
        ),
        "LOCAL_FOOTPRINT_NAME_MISMATCH"
      ),

      check(
        pcb.component.libraryUuid ===
          projectUuid &&
        pcb.footprint.libraryUuid ===
          projectUuid,
        "PCB_LIBRARY_SCOPE_MISMATCH"
      ),

      check(
        exact(sch.lcsc, pcb.lcsc) &&
        exact(sch.lcsc, exported.lcsc) &&
        exact(sch.lcsc, model.lcsc),
        "LCSC_MISMATCH"
      ),

      check(
        exact(sch.mpn, pcb.mpn) &&
        exact(sch.mpn, exported.mpn) &&
        exact(sch.mpn, model.mpn),
        "MPN_MISMATCH"
      ),

      check(
        pcb.layer === 1,
        "BOTTOM_SIDE_BINDING_UNQUALIFIED"
      )
    );
  }

  const identityPassed =
    identityChecks.every(Boolean);

  let pinMapPassed = Boolean(
    pcb && exported && model
  );

  let footprintPassed = Boolean(
    pcb && model
  );

  let connectivityPassed = Boolean(
    pcb && exported && model
  );

  let maxSchAxisError: number | null = null;
  let maxPadAxisErrorMil: number | null = null;

  if (pcb && exported && model) {
    const symbolPins = model.symbol.pins;
    const footprintPads = model.footprint.pads;

    const schNumbers = sch.pins.map(
      (p) => p.number
    );

    const exportedNumbers = exported.pins.map(
      (p) => p.number
    );

    const expectedNumbers = symbolPins.map(
      (p) => p.pinNumber
    );

    if (
      !sameSet(schNumbers, expectedNumbers) ||
      !sameSet(schNumbers, exportedNumbers)
    ) {
      issues.push("SYMBOL_PIN_SET_MISMATCH");

      pinMapPassed = false;
      connectivityPassed = false;
    }

    const observedPadNumbers = pcb.pads
      .map((p) => p.padNumber)
      .sort();

    const expectedPadNumbers = footprintPads
      .map((p) => p.padNumber)
      .sort();

    if (
      JSON.stringify(observedPadNumbers) !==
      JSON.stringify(expectedPadNumbers)
    ) {
      issues.push("FOOTPRINT_PAD_MULTISET_MISMATCH");

      footprintPassed = false;
      pinMapPassed = false;
    }

    const unused = new Set(
      pcb.pads.map((_, index) => index)
    );

    for (const pad of footprintPads) {
      const expected = rotatePcbPoint(
        pad.x,
        pad.y,
        pcb.x,
        pcb.y,
        pcb.rotation
      );

      const candidates = [...unused]
        .map((index) => {
          const actual = pcb.pads[index]!;

          return {
            index,
            actual,

            error: Math.max(
              Math.abs(actual.x - expected.x),
              Math.abs(actual.y - expected.y)
            ),
          };
        })
        .filter(
          (item) =>
            item.actual.padNumber === pad.padNumber
        )
        .sort((a, b) => a.error - b.error);

      const hit = candidates[0];

      if (!hit) {
        footprintPassed = false;

        issues.push(
          "PAD_MISSING:" + pad.padNumber
        );

        continue;
      }

      unused.delete(hit.index);

      maxPadAxisErrorMil = maxError(
        maxPadAxisErrorMil,
        hit.error
      );

      if (
        !Number.isFinite(hit.error) ||
        hit.error > PAD_AXIS_EPS_MIL
      ) {
        footprintPassed = false;

        issues.push(
          "PAD_GEOMETRY:" +
          pad.padNumber +
          ":" +
          hit.error.toFixed(6)
        );
      }

      const layers = pad.layerIds ?? [];

      const through =
        layers.includes(1) &&
        layers.includes(2);

      if (through) {
        if (
          hit.actual.layer !== 12 ||
          (
            pad.plated === true &&
            hit.actual.metallization !== true
          )
        ) {
          footprintPassed = false;

          issues.push(
            "THROUGH_PAD_LAYER:" + pad.padNumber
          );
        }

        if (pad.holeType === "SLOT") {
          const slot = pad.slotSize as
            | {
                width: number;
                length: number;
              }
            | undefined;

          const hole = hit.actual.hole;

          if (
            !slot ||
            !Array.isArray(hole) ||
            hole[0] !== "SLOT" ||
            typeof hole[1] !== "number" ||
            typeof hole[2] !== "number" ||
            Math.abs(hole[1] - slot.width) >
              PAD_AXIS_EPS_MIL ||
            Math.abs(hole[2] - slot.length) >
              PAD_AXIS_EPS_MIL
          ) {
            footprintPassed = false;

            issues.push(
              "SLOT_GEOMETRY:" + pad.padNumber
            );
          }
        }
      } else if (
        !layers.includes(hit.actual.layer)
      ) {
        footprintPassed = false;

        issues.push(
          "PAD_LAYER_MISMATCH:" + pad.padNumber
        );
      }
    }

    if (unused.size !== 0) {
      footprintPassed = false;
      issues.push("UNMATCHED_PHYSICAL_PADS");
    }

    for (const pin of sch.pins) {
      const ref = sch.ref + "." + pin.number;

      const expected = symbolPins.find(
        (p) => p.pinNumber === pin.number
      );

      const jsonPin = exported.pins.find(
        (p) => p.number === pin.number
      );

      if (!expected || !jsonPin) {
        pinMapPassed = false;
        connectivityPassed = false;

        issues.push("PIN_UNBOUND:" + pin.number);

        continue;
      }

      const world = applySchTransform(
        expected,
        sch,
        sch.rotation
      );

      const error = Math.max(
        Math.abs(world.x - pin.x),
        Math.abs(world.y - pin.y)
      );

      maxSchAxisError = maxError(
        maxSchAxisError,
        error
      );

      if (
        !Number.isFinite(error) ||
        error > SCH_AXIS_EPS
      ) {
        pinMapPassed = false;

        issues.push(
          "SCH_PIN_GEOMETRY:" + pin.number
        );
      }

      if (
        expected.pinName.trim() !==
          pin.name.trim() ||
        jsonPin.name.trim() !== pin.name.trim()
      ) {
        pinMapPassed = false;

        issues.push(
          "SCH_PIN_NAME_MISMATCH:" + pin.number
        );
      }

      const pads = pcb.pads.filter(
        (p) => p.padNumber === pin.number
      );

      if (pads.length === 0) {
        pinMapPassed = false;
        connectivityPassed = false;

        issues.push("PIN_PAD_MISSING:" + pin.number);

        continue;
      }

      const jlcNet = jsonPin.net;
      const protelNet = protel.get(ref);

      nets[pin.number] = jlcNet;

      if (
        pin.directNet !== null &&
        pin.directNet !== "" &&
        pin.directNet !== jlcNet
      ) {
        connectivityPassed = false;

        issues.push(
          "DIRECT_SCH_NET_CONFLICT:" + pin.number
        );
      }

      if (jlcNet === "") {
        if (
          pin.noConnected !== true ||
          protelNet !== undefined ||
          pads.some(
            (p) =>
              p.net !== "" ||
              p.connectedCount !== 0
          )
        ) {
          connectivityPassed = false;

          issues.push(
            "NC_ISOLATION_FAILED:" + pin.number
          );
        }
      } else {
        if (
          pin.noConnected !== false ||
          protelNet !== jlcNet ||
          pads.some((p) => p.net !== jlcNet)
        ) {
          connectivityPassed = false;

          issues.push(
            "SCH_PCB_NET_MISMATCH:" + pin.number
          );
        }
      }
    }
  }

  if (
    !identityPassed ||
    !pinMapPassed ||
    !footprintPassed ||
    !model ||
    model.role === "other"
  ) {
    connectivityPassed = false;
  }

  const qualified =
    identityPassed &&
    pinMapPassed &&
    footprintPassed &&
    model !== undefined &&
    model.role !== "other";

  return {
    ref: sch.ref,
    lcsc: sch.lcsc,

    identityPassed,
    pinMapPassed,
    footprintPassed,
    connectivityPassed,

    maxSchAxisError,
    maxPadAxisErrorMil,

    issues,
    nets,

    observation: {
      ref: sch.ref,

      schLcsc: sch.lcsc,
      pcbLcsc: pcb?.lcsc ?? "",

      schMpn: sch.mpn,
      pcbMpn: pcb?.mpn ?? "",

      schLibraryUuid:
        sch.component.libraryUuid,

      pcbLibraryUuid:
        pcb?.component.libraryUuid ?? "",

      pcbLocked: pcb?.locked ?? null,

      catalogMatch: qualified
        ? {
            lcsc: model.lcsc,
            mpn: model.mpn,
            role: model.role,

            pinMapVerified: pinMapPassed,
            footprintVerified: footprintPassed,
          }
        : null,
    },
  };
}

function semanticPcbPart(
  p: ObservedPcbPart,
  projectUuid: string
) {
  function library(value: string): string {
    return value === projectUuid
      ? "@PROJECT_LOCAL"
      : value;
  }

  return {
    ...p,

    component: {
      ...p.component,
      libraryUuid: library(
        p.component.libraryUuid
      ),
    },

    footprint: {
      ...p.footprint,
      libraryUuid: library(
        p.footprint.libraryUuid
      ),
    },
  };
}

export function semanticSnapshot(
  readback: ProductReadback,
  catalogDigest: string
): Json {
  // 只对当前工程作用域的库 UUID 进行规范化。
  // 不删除真实器件位置、网络、锁定状态及图元身份。
  return JSON.parse(JSON.stringify({
    schema: "product-observation-v1",

    catalogDigest,

    pages: [...readback.pages]
      .sort((a, b) => a.uuid < b.uuid ? -1 :
        a.uuid > b.uuid ? 1 : 0)
      .map((page) => ({
        uuid: page.uuid,
        schematicUuid: page.schematicUuid,

        components: page.components,
        exported: page.exported,

        protelPins: [
          ...parseStrictProtel(page.protel).entries(),
        ].sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0
        ),

        drc: page.drc,
        drcError: page.drcError,
      })),

    pcbs: [...readback.pcbs]
      .sort((a, b) => a.uuid < b.uuid ? -1 :
        a.uuid > b.uuid ? 1 : 0)
      .map((pcb) => ({
        uuid: pcb.uuid,

        components: pcb.components.map(
          (p) => semanticPcbPart(
            p,
            readback.projectUuid
          )
        ),

        traces: pcb.traces,
        vias: pcb.vias,

        outlinePoints: pcb.outlinePoints,
        outlineVerifiedRectangle:
          pcb.outlineVerifiedRectangle,

        stackup: pcb.stackup,

        unsupportedCopper:
          pcb.unsupportedCopper,

        native: pcb.native
          ? {
              state: pcb.native.state,
              totalCount: pcb.native.totalCount,
              failedItems: pcb.native.failedItems,
              strict: pcb.native.strict,
              ratlines: pcb.native.ratlines,
              passed: pcb.native.passed,
            }
          : null,
      })),
  })) as Json;
}

export function inspectProduct(
  raw: ProductReadback,
  catalog: ProductCatalog
): ProductInspection {
  const problems: string[] = [];

  const paired =
    raw.allDocumentsMatched &&
    raw.pages.length === 1 &&
    raw.pcbs.length === 1;

  const page = paired ? raw.pages[0] : undefined;
  const pcb = paired ? raw.pcbs[0] : undefined;

  const stackup = inspectStackup(
    pcb?.stackup
  );

  const bindings: BindingRecord[] = [];

  let componentSetsMatched = false;
  let connectivityVerified = false;
  let geometryVerified = false;

  let unsupportedCopperCount: number | null = null;

  const lockedTraceIds: string[] = [];

  if (page && pcb) {
    const schRefs = page.components.map(
      (c) => c.ref
    );

    const pcbRefs = pcb.components.map(
      (c) => c.ref
    );

    const exportedRefs = page.exported.map(
      (c) => c.ref
    );

    componentSetsMatched =
      schRefs.length > 0 &&
      sameSet(schRefs, pcbRefs) &&
      sameSet(schRefs, exportedRefs) &&
      schRefs.every(legalRef);

    if (!componentSetsMatched) {
      problems.push("COMPONENT_SET_MISMATCH");
    }

    const schUniqueIds = page.components.map(
      (c) => c.uniqueId
    );

    const pcbUniqueIds = pcb.components.map(
      (c) => c.uniqueId
    );

    if (
      !sameSet(schUniqueIds, pcbUniqueIds) ||
      schUniqueIds.some((id) => !id)
    ) {
      componentSetsMatched = false;
      problems.push("UNIQUE_ID_SET_MISMATCH");
    }

    const byPcb = new Map(
      pcb.components.map((c) => [c.ref, c])
    );

    const byExport = new Map(
      page.exported.map((c) => [c.ref, c])
    );

    const protel = parseStrictProtel(
      page.protel
    );

    for (const sch of page.components) {
      const record = inspectBinding(
        sch,
        byPcb.get(sch.ref),
        byExport.get(sch.ref),
        protel,
        catalog.devices.get(sch.lcsc),
        raw.projectUuid
      );

      bindings.push(record);

      for (const issue of record.issues) {
        problems.push(sch.ref + ":" + issue);
      }
    }

    const expectedConnectedPinCount = page.exported
      .reduce(
        (sum, component) =>
          sum +
          component.pins.filter(
            (pin) => pin.net !== ""
          ).length,
        0
      );

    if (expectedConnectedPinCount !== protel.size) {
      problems.push("PROTEL_TERMINAL_COUNT_MISMATCH");
    }

    connectivityVerified =
      componentSetsMatched &&
      expectedConnectedPinCount === protel.size &&
      bindings.every(
        (b) => b.connectivityPassed
      );

    geometryVerified =
      componentSetsMatched &&
      bindings.every(
        (b) =>
          b.identityPassed &&
          b.pinMapPassed &&
          b.footprintPassed &&
          b.observation.catalogMatch !== null
      );

    const values = Object.values(
      pcb.unsupportedCopper
    );

    if (
      values.length === 5 &&
      values.every(
        (n) =>
          typeof n === "number" &&
          Number.isSafeInteger(n) &&
          n >= 0
      )
    ) {
      unsupportedCopperCount = values.reduce<number>(
        (sum, n) => sum + n!,
        0
      );
    }

    for (const t of pcb.traces) {
      if (t.locked !== false) {
        lockedTraceIds.push(t.id);
      }
    }

    if (!pcb.outlineVerifiedRectangle) {
      problems.push("OUTLINE_NOT_VERIFIED_RECTANGLE");
    }

    if (!stackup.valid) {
      problems.push("STACKUP_UNPROVEN");
    }

    if (new Set(
      pcb.traces.map((t) => t.id)
    ).size !== pcb.traces.length) {
      problems.push("DUPLICATE_TRACE_ID");
      geometryVerified = false;
    }

    if (new Set(
      pcb.vias.map((v) => v.id)
    ).size !== pcb.vias.length) {
      problems.push("DUPLICATE_VIA_ID");
      geometryVerified = false;
    }
  } else {
    problems.push("SINGLE_PAIRED_DOCUMENT_REQUIRED");
  }

  const snapshot = semanticSnapshot(
    raw,
    catalog.digest
  );

  const semanticSha256 = contentHash([
    "observed-semantic-v1",
    snapshot,
  ]);

  return {
    paired,

    componentSetsMatched,
    connectivityVerified,
    geometryVerified,

    unknownOrCustom: bindings
      .filter(
        (b) => b.observation.catalogMatch === null
      )
      .map((b) => b.ref)
      .sort(),

    unsupportedCopperCount,
    lockedTraceIds: lockedTraceIds.sort(),

    bindings,
    problems,

    semanticSnapshot: snapshot,
    semanticSha256,

    stackup,
  };
}

/**
 * 计算实测铜层中心间的 XYZ 欧氏距离。
 * 当前只接受能够通过层叠直接定位的焊盘。
 */
export function padDistance3dMm(
  a: Pick<ObservedPad, "x" | "y" | "layer">,
  b: Pick<ObservedPad, "x" | "y" | "layer">,
  stackup: ReturnType<typeof inspectStackup>
): number | null {
  if (!stackup.valid) return null;

  const za = stackup.conductorZMil[String(a.layer)];
  const zb = stackup.conductorZMil[String(b.layer)];

  if (
    ![a.x, a.y, b.x, b.y, za, zb].every(
      (v) =>
        typeof v === "number" &&
        Number.isFinite(v)
    )
  ) {
    return null;
  }

  return Math.hypot(
    a.x - b.x,
    a.y - b.y,
    za! - zb!
  ) * 0.0254;
}

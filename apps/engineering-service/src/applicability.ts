import assert from "node:assert/strict";

import {
  inspectObservedFormats,
  inspectProjectFormat,
  eligibleForStrictInspection,
  isSingleActivePair,

  type FormatEvidence,
  type ObservedFormats,
  type PreparedDocuments,
  type StructuralFailure,
  type ProjectWorkspace,
  type ScopedLcedaAdapter,
  type ReadCopyEvidence,
} from "../../project-workspace/src/index.ts";

import type {
  DocumentInput,
} from "../../project-workspace/src/document-input.ts";

import {
  collect,
  newEvidence,
  classifyScreening,

  type ProbeEvidence,
} from "./diagnostic-native.ts";

import {
  failed,
  measured,
  unmeasured,

  type EngineeringStatus,
  type Measurement,
  type NativeEvidence,
} from "./evidence.ts";

import {
  readProductProject,

  type ProductReadback,
} from "./reader.ts";

import {
  inspectStackup,

  type MutationAction,
  type SupportLevel,
} from "./support.ts";

import type {
  ProductCatalog,
} from "./catalog.ts";

import {
  contentHash,
} from "./plan.ts";

type Data = Record<string, unknown>;

type ObservationMeasurement =
  ReturnType<typeof classifyScreening>;

type ReadClass =
  | StructuralFailure["readClass"]
  | ObservedFormats["readClass"];

export interface DiagnosticObservation {
  kind: "DIAGNOSTIC";

  readClass: ReadClass;

  input: DocumentInput | null;

  partition: PreparedDocuments["partition"];

  formats: ObservedFormats | null;

  strictFormat: FormatEvidence | null;

  evidence: ProbeEvidence;

  measurement: ObservationMeasurement | null;

  scratch: ReadCopyEvidence | null;

  structuralFailure: StructuralFailure | null;
}

export interface FullObservation {
  kind: "FULL";

  format: FormatEvidence;

  formats: ObservedFormats;

  input: DocumentInput;

  raw: ProductReadback;

  evidence: ProbeEvidence;

  measurement: ObservationMeasurement;

  scratch: ReadCopyEvidence;
}

export type ProjectObservation =
  | DiagnosticObservation
  | FullObservation;

function count(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function data(
  value: unknown
): Data | null {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  )
    ? value as Data
    : null;
}

function sumMeasured(
  rows: readonly Measurement[],

  absentReason: string,

  failedReason: string
): Measurement {
  if (rows.length === 0) {
    return unmeasured(absentReason);
  }

  if (rows.some((m) => m.state === "FAILED")) {
    return failed(failedReason);
  }

  let total = 0;

  for (const row of rows) {
    if (row.state !== "MEASURED") {
      return unmeasured(row.reason);
    }

    if (
      !count(row.value) ||
      !Number.isSafeInteger(total + row.value)
    ) {
      return failed(failedReason);
    }

    total += row.value;
  }

  return measured(total);
}

function rowMeasurement(
  state: unknown,

  value: unknown,

  fallback: string
): Measurement {
  if (state === "MEASURED") {
    return measured(value);
  }

  return state === "FAILED"
    ? failed(fallback)

    : unmeasured(fallback);
}

function missingNative(
  reason: string
): NativeEvidence {
  return {
    schDrc: unmeasured(reason),

    pcbDrc: unmeasured(reason),

    ratlines: unmeasured(reason),

    schWarningsIncluded: false,

    strictPcbPassed: false,

    complete: false,

    passed: false,
  };
}

export function nativeObservation(
  input: DocumentInput | null,

  evidence: ProbeEvidence
) {
  const live = input?.live;

  if (!live) {
    return {
      native: missingNative(
        "ACTIVE_DOCUMENTS_UNAVAILABLE"
      ),

      perDocument: {
        sch: [],
        pcb: [],
      },

      positiveFinding: false,
    };
  }

  const sch = live.profile.schematics.map(
    (document) => {
      const records =
        evidence.schematicChecks.filter(
          (r) =>
            r.schematicUuid === document.uuid
        );

      const row =
        records.length === 1
          ? records[0]
          : undefined;

      return {
        uuid: document.uuid,

        schematicUuid: document.uuid,

        scope: "SCHEMATIC" as const,

        drc: row
          ? rowMeasurement(
              row.state,

              row.drcCount,

              "SCH_DRC_NOT_ESTABLISHED"
            )

          : unmeasured(
              "SCH_DRC_NOT_COLLECTED"
            ),

        sampled:
          Array.isArray(row?.sampled)
            ? [...row.sampled]
            : [],

        omitted:
          Array.isArray(row?.omitted)
            ? [...row.omitted]
            : [],

        tombstonePageUuids:
          Array.isArray(row?.tombstonePageUuids)
            ? [...row.tombstonePageUuids]
            : [],
      };
    }
  );

  const pcb = live.profile.pcbs.map(
    (document) => {
      const records = evidence.pcbs.filter(
        (r) => r.uuid === document.uuid
      );

      const row =
        records.length === 1
          ? records[0]
          : undefined;

      return {
        uuid: document.uuid,

        boardUuid: document.board,

        drc: row
          ? rowMeasurement(
              row.drcState,

              row.drcCount,

              "PCB_DRC_NOT_ESTABLISHED"
            )

          : unmeasured(
              "PCB_DRC_NOT_COLLECTED"
            ),

        ratlines: row
          ? rowMeasurement(
              row.ratlineState,

              row.ratlineCount,

              "RATLINES_NOT_ESTABLISHED"
            )

          : unmeasured(
              "RATLINES_NOT_COLLECTED"
            ),
      };
    }
  );

  const schDrc = sumMeasured(
    sch.map((r) => r.drc),

    "SCH_DOCUMENT_MISSING",

    "SCH_DRC_INCOMPLETE"
  );

  const pcbDrc = sumMeasured(
    pcb.map((r) => r.drc),

    "PCB_DOCUMENT_MISSING",

    "PCB_DRC_INCOMPLETE"
  );

  const ratlines = sumMeasured(
    pcb.map((r) => r.ratlines),

    "PCB_DOCUMENT_MISSING",

    "RATLINE_INVENTORY_INCOMPLETE"
  );

  const positiveFinding = [
    ...sch.map((r) => r.drc),

    ...pcb.flatMap(
      (r) => [r.drc, r.ratlines]
    ),
  ].some(
    (m) =>
      m.state === "MEASURED" &&
      m.value > 0
  );

  const complete =
    schDrc.state === "MEASURED" &&
    pcbDrc.state === "MEASURED" &&
    ratlines.state === "MEASURED";

  const native: NativeEvidence = {
    schDrc,
    pcbDrc,
    ratlines,

    schWarningsIncluded:
      schDrc.state === "MEASURED",

    // 单次诊断观测不签发严格写入资格。
    strictPcbPassed: false,

    complete,

    passed: false,
  };

  return {
    native,

    perDocument: {
      sch,
      pcb,
    },

    positiveFinding,
  };
}

function sumPhysical(
  rows: readonly Data[],

  field: string
): number | null {
  if (rows.length === 0) return null;

  let total = 0;

  for (const row of rows) {
    const value = row[field];

    if (
      !count(value) ||

      !Number.isSafeInteger(total + value)
    ) return null;

    total += value;
  }

  return total;
}

function copperCount(
  rows: readonly Data[]
): number | null {
  if (rows.length === 0) return null;

  let total = 0;

  for (const row of rows) {
    const copper = data(
      row.unsupportedCopper
    );

    if (!copper) return null;

    for (const kind of [
      "Pour",
      "Arc",
      "Fill",
      "Region",
      "Polyline",
    ]) {
      const value = copper[kind];

      if (
        !count(value) ||

        !Number.isSafeInteger(total + value)
      ) return null;

      total += value;
    }
  }

  return total;
}

function completeSkuInventory(
  evidence: ProbeEvidence
): boolean {
  const stats = [
    ...evidence.schematicPages,

    ...evidence.pcbs.map(
      (p) => data(p.components)
    ),
  ];

  return (
    stats.length > 0 &&

    stats.every(
      (r) =>
        r !== null &&

        count(r.componentCount) &&
        r.componentCount > 0 &&

        r.catalogSkuMatchCount ===
          r.componentCount &&

        r.admissibleLcscCount ===
          r.componentCount &&

        r.missingDesignatorCount === 0 &&

        r.supplierGetterMissingCount === 0
    )
  );
}

/**
 * 仅判断是否值得在同一无头会话内继续完整读取。
 * 真实的写权限仍由原产品域判定与计划签发器决定。
 */
export function mayReadFullPhysicalModel(
  input: DocumentInput,

  format: FormatEvidence | null,

  evidence: ProbeEvidence,

  measurement: ObservationMeasurement
): boolean {
  if (
    !format?.passed ||

    !isSingleActivePair(input) ||

    !measurement.measurementsCompleteForProbeScope ||

    measurement.sampledProject ||

    measurement.omittedActivePageCount !== 0 ||

    evidence.schematicPages.length !== 1 ||

    evidence.pcbs.length !== 1 ||

    !completeSkuInventory(evidence) ||

    copperCount(evidence.pcbs) !== 0
  ) return false;

  const pcb = evidence.pcbs[0]!;

  const strict = inspectStackup(
    pcb.rawStackup
  );

  return (
    strict.valid &&

    strict.copperLayers === 2 &&

    pcb.componentCount ===
      evidence.schematicPages[0]!.componentCount
  );
}

export function structuralObservation(
  failure: StructuralFailure
): DiagnosticObservation {
  return {
    kind: "DIAGNOSTIC",

    readClass: failure.readClass,

    input: failure.input,

    partition: failure.partition,

    formats: null,
    strictFormat: null,

    evidence: newEvidence(),

    measurement: null,
    scratch: null,

    structuralFailure: failure,
  };
}

async function verifyActiveRuntime(
  adapter: ScopedLcedaAdapter,

  initialMode: string
): Promise<void> {
  const mode = await adapter.queryMode();

  assert(
    mode.ok &&
      mode.value.mode === initialMode &&

      (
        initialMode === "HALF_OFFLINE" ||
        initialMode === "OFFLINE"
      ),

    "OBSERVATION_RUNTIME_MODE_CHANGED"
  );

  const health = await adapter.doctor();

  assert(
    health.ok &&

      health.value.connected === true &&

      health.value.versionMatch === true &&

      typeof health.value.bridgeVersion ===
        "string" &&

      /^4\.1\.128(?:\.[A-Za-z0-9_-]+)?$/
        .test(health.value.bridgeVersion),

    "OBSERVATION_EDITOR_BRIDGE_UNCONFIRMED"
  );
}

export async function observeProject(
  workspace: ProjectWorkspace,

  adapter: ScopedLcedaAdapter,

  prepared: PreparedDocuments,

  catalog: ProductCatalog,

  initialMode: string
): Promise<ProjectObservation> {
  const deadline =
    performance.now() + 20 * 60 * 1000;

  const input = prepared.input;

  assert(
    input.live,

    "LIVE_PROFILE_NOT_ESTABLISHED"
  );

  const formats =
    await inspectObservedFormats(
      workspace,

      adapter,

      prepared,

      deadline
    );

  workspace.checkProtected(
    "PRODUCT_FORMAT_OBSERVED"
  );

  const evidence = newEvidence();

  let strictFormat:
    | FormatEvidence
    | null = null;

  if (
    eligibleForStrictInspection(
      prepared,

      formats
    )
  ) {
    strictFormat =
      await inspectProjectFormat(
        adapter,

        workspace.workingDirectory
      );

    workspace.checkProtected(
      "PRODUCT_STRICT_FORMAT_COMPLETE"
    );
  }

  if (!formats.eligibleForIsolatedObservation) {
    return {
      kind: "DIAGNOSTIC",

      readClass: formats.readClass,

      input,

      partition: prepared.partition,

      formats,
      strictFormat,

      evidence,

      measurement: null,
      scratch: null,

      structuralFailure: null,
    };
  }

  const catalogIds = [
    ...catalog.devices.keys(),
  ].sort();

  const observed =
    await workspace.readDisposable(
      adapter,

      async (scope) => {
        await verifyActiveRuntime(
          adapter,

          initialMode
        );

        await collect(
          adapter,

          scope,

          input,

          catalogIds,

          evidence,

          deadline
        );

        const measurement =
          classifyScreening(
            evidence,

            input.live!.profile,

            input.profile
          );

        let raw: ProductReadback | null = null;

        if (
          strictFormat &&

          mayReadFullPhysicalModel(
            input,

            strictFormat,

            evidence,

            measurement
          )
        ) {
          raw = await readProductProject(
            adapter,

            scope,

            strictFormat
          );

          assert.equal(
            raw.projectUuid,

            evidence.inventory?.projectUuid,

            "FULL_READ_PROJECT_ID_CHANGED"
          );

          if (
            raw.allDocumentsMatched &&

            raw.documentErrors.length === 0 &&

            raw.pages.length === 1 &&
            raw.pcbs.length === 1
          ) {
            const pcb = raw.pcbs[0]!;

            const observedPcb =
              evidence.pcbs[0]!;

            assert.equal(
              pcb.uuid,

              observedPcb.uuid,

              "FULL_READ_PCB_ID_CHANGED"
            );

            assert.equal(
              raw.pages[0]!.uuid,

              evidence.schematicPages[0]!.uuid,

              "FULL_READ_SCH_ID_CHANGED"
            );

            assert.equal(
              pcb.components.length,

              observedPcb.componentCount,

              "FULL_READ_COMPONENT_COUNT_CHANGED"
            );

            assert.equal(
              pcb.traces.length,

              observedPcb.traceCount,

              "FULL_READ_TRACE_COUNT_CHANGED"
            );

            assert.equal(
              pcb.vias.length,

              observedPcb.viaCount,

              "FULL_READ_VIA_COUNT_CHANGED"
            );

            assert.deepEqual(
              pcb.unsupportedCopper,

              observedPcb.unsupportedCopper,

              "FULL_READ_COPPER_INVENTORY_CHANGED"
            );

            const summary = nativeObservation(
              input,

              evidence
            );

            for (const key of [
              "schDrc",
              "pcbDrc",
              "ratlines",
            ] as const) {
              const first =
                summary.native[key];

              const detailed =
                raw.native[key];

              if (
                first.state === "MEASURED" &&
                detailed.state === "MEASURED"
              ) {
                assert.equal(
                  detailed.value,

                  first.value,

                  "FULL_READ_NATIVE_COUNT_CHANGED:" +
                    key
                );
              }
            }
          }
        }

        await scope.assertLive();

        return {
          measurement,

          raw,
        };
      }
    );

  const {
    measurement,

    raw,
  } = observed.data;

  if (
    strictFormat?.passed &&

    raw &&

    raw.allDocumentsMatched &&

    raw.documentErrors.length === 0 &&

    observed.scratch.disposition === "IDENTICAL"
  ) {
    return {
      kind: "FULL",

      format: strictFormat,

      formats,
      input,
      raw,

      evidence,
      measurement,

      scratch: observed.scratch,
    };
  }

  if (raw) {
    evidence.limitations.push(
      "FULL_PHYSICAL_READ_NOT_WRITE_QUALIFIED"
    );

    if (raw.documentErrors.length > 0) {
      evidence.limitations.push(
        "FULL_PHYSICAL_READ_INCOMPLETE"
      );
    }
  }

  return {
    kind: "DIAGNOSTIC",

    readClass: formats.readClass,

    input,

    partition: prepared.partition,

    formats,
    strictFormat,

    evidence,

    measurement,

    scratch: observed.scratch,

    structuralFailure: null,
  };
}

export function diagnosticStatus(
  observation: DiagnosticObservation,

  mutation: boolean
): EngineeringStatus {
  if (
    observation.readClass ===
      "FORMAT_UNMEASURED"
  ) {
    return "UNMEASURED";
  }

  if (
    observation.structuralFailure ||

    observation.readClass ===
      "FORMAT_REJECTED"
  ) {
    return "UNSUPPORTED_DOMAIN";
  }

  const measured = nativeObservation(
    observation.input,

    observation.evidence
  );

  if (mutation) {
    // 已证明存在结构、格式或物理域不适用时，
    // 修改请求直接停在支持域。
    if (
      observation.readClass === "SCHEMA_ONLY" ||

      observation.readClass ===
        "DANGLING_DIAGNOSTIC" ||

      (
        observation.input !== null &&

        !isSingleActivePair(observation.input)
      ) ||

      observation.measurement
        ?.measurementsCompleteForProbeScope === true
    ) {
      return "UNSUPPORTED_DOMAIN";
    }

    return "UNMEASURED";
  }

  if (measured.positiveFinding) {
    return "BLOCKED";
  }

  if (
    !observation.measurement
      ?.measurementsCompleteForProbeScope ||

    !measured.native.complete ||

    observation.evidence.limitations.includes(
      "FULL_PHYSICAL_READ_INCOMPLETE"
    )
  ) {
    return "UNMEASURED";
  }

  return "PARTIAL_SUPPORT";
}

export function diagnosticFields(
  observation: DiagnosticObservation,

  action: MutationAction,

  sourceTreeSha256: string
) {
  const {
    input,
    evidence,
    measurement,
    readClass,
    formats,

    structuralFailure,
  } = observation;

  const measured = nativeObservation(
    input,

    evidence
  );

  const paired =
    input !== null && isSingleActivePair(input);

  const rejected =
    structuralFailure !== null ||
    readClass === "FORMAT_REJECTED";

  const unmeasuredFormat =
    readClass === "FORMAT_UNMEASURED";

  const complete =
    measurement
      ?.measurementsCompleteForProbeScope === true;

  const level: SupportLevel =
    rejected
      ? "L0"

      : readClass === "STRICT" &&
        paired &&
        complete &&
        measured.native.complete
        ? "L2"

        : "L1";

  const reasons = new Set<string>();

  if (rejected) {
    if (structuralFailure?.manifestReadable === false) {
      reasons.add("MANIFEST_UNREADABLE");
    } else {
      reasons.add("STREAM_FORMAT_FAILED");
    }
  } else if (unmeasuredFormat) {
    reasons.add("STREAM_FORMAT_UNMEASURED");
  } else {
    if (!paired) {
      reasons.add(
        "SINGLE_PAIRED_DOCUMENT_REQUIRED"
      );
    }

    if (readClass === "SCHEMA_ONLY") {
      reasons.add(
        "SCHEMA_COMPATIBILITY_READ_ONLY"
      );
    }

    if (readClass === "DANGLING_DIAGNOSTIC") {
      reasons.add(
        "DANGLING_REFERENCES_READ_ONLY"
      );
    }

    if (!complete) {
      reasons.add(
        "LIVE_READBACK_INCOMPLETE"
      );
    }

    if (evidence.pcbs.length > 0) {
      const copper = copperCount(
        evidence.pcbs
      );

      if (copper !== 0) {
        reasons.add(
          "COPPER_MODEL_INCOMPLETE"
        );
      }
    }

    if (
      !completeSkuInventory(evidence)
    ) {
      reasons.add(
        "UNKNOWN_OR_UNVERIFIED_COMPONENT"
      );
    }

    if (measured.positiveFinding) {
      reasons.add(
        "NATIVE_BASELINE_NOT_CLEAN"
      );
    }

    if (!measured.native.complete) {
      reasons.add(
        "NATIVE_MEASUREMENT_INCOMPLETE"
      );
    }

    if (
      observation.scratch &&
      observation.scratch.disposition !==
        "IDENTICAL"
    ) {
      reasons.add(
        "READ_COPY_NORMALIZED_BY_EDITOR"
      );
    }

    reasons.add(
      "PHYSICAL_BINDING_NOT_ESTABLISHED"
    );
  }

  reasons.add(
    "EXECUTION_STRATEGY_NOT_QUALIFIED"
  );

  const onlyPcb =
    evidence.pcbs.length === 1
      ? evidence.pcbs[0]
      : undefined;

  const covered: string[] = [];

  if (input) covered.push("FOLDER_MANIFEST");

  if (formats?.eligibleForIsolatedObservation) {
    covered.push(
      "READ_ONLY_FORMAT_CLASSIFICATION"
    );
  }

  if (evidence.inventory?.projectIdentityVerified) {
    covered.push(
      "ACTIVE_DOCUMENT_IDENTITY"
    );
  }

  if (measured.native.schDrc.state === "MEASURED") {
    covered.push("NATIVE_SCH_DRC");
  }

  if (measured.native.pcbDrc.state === "MEASURED") {
    covered.push("NATIVE_PCB_DRC");
  }

  if (measured.native.ratlines.state === "MEASURED") {
    covered.push("NATIVE_RATLINES");
  }

  const blockedReasons = [
    ...reasons,
  ].sort();

  const support = {
    action,

    level,

    sourceTreeSha256,

    semanticSha256: null,

    copperLayers:
      onlyPcb &&
      count(onlyPcb.copperLayers)
        ? onlyPcb.copperLayers
        : null,

    recognizedDomains: [],

    unknownComponents: [],

    customLibraryComponents: [],

    componentIdentityScope:
      "SKU_STRING_MATCH_ONLY",

    physicalBindingVerified: false,

    coveredChecks: covered.sort(),

    uncoveredAreas: [
      "NO_FULL_PIN_PAD_BINDING",
      "NO_FULL_CONNECTIVITY_PROOF",
      "NO_EXECUTION_STRATEGY",
      "NO_MANUFACTURER_DFM_CERTIFICATION",
      "NO_HARDWARE_POWER_ON",
    ],

    blockedReasons,

    strategyId: null,

    autoMutationAllowed: false as const,
  };

  const diagnosticSha256 = contentHash({
    schema: "product-diagnostic-v1",

    sourceTreeSha256,

    readClass,

    structuralFailure:
      structuralFailure?.diagnostic ?? null,

    schematicChecks:
      evidence.schematicChecks,

    pcbs:
      evidence.pcbs,
  });

  return {
    readClass,

    evidenceScope:
      "ISOLATED_DIAGNOSTIC_READ",

    support,

    semanticSha256: null,

    diagnosticSha256,

    structuralDiagnostic:
      structuralFailure?.diagnostic ?? null,

    format: {
      manifestPassed:
        structuralFailure
          ? structuralFailure.manifestReadable
          : true,

      profile:
        input?.profile ?? null,

      activeProfile:
        input?.live?.profile ?? null,

      partition:
        observation.partition,

      auxiliaryFilesNotNativelyValidated:
        observation.partition
          .auxiliaryFilesNotNativelyValidated,

      streams:
        formats?.streams ?? [],

      strictProductFormat:
        observation.strictFormat,

      passed:
        observation.strictFormat?.passed === true,

      observationAllowed:
        formats
          ?.eligibleForIsolatedObservation === true,

      readClass,
    },

    documentInventory:
      input?.inventory ?? null,

    liveProfile:
      input?.live ?? null,

    native: measured.native,

    perDocument: measured.perDocument,

    nativeObservation: evidence,

    measurement,

    observed: {
      boardCount:
        evidence.inventory?.boardCount ?? null,

      declaredBoardCount:
        input?.profile.boards.length ?? null,

      declaredPages:
        input?.profile.sheets.length ?? null,

      sheetCount:
        input?.live?.activePageCount ?? null,

      sampledPages:
        measurement?.sampledPageCount ?? null,

      omittedActivePages:
        measurement
          ?.omittedActivePageCount ?? null,

      schematicCount:
        evidence.inventory?.schematicCount ??
          null,

      pcbCount:
        evidence.inventory?.pcbCount ?? null,

      componentCount:
        onlyPcb && count(onlyPcb.componentCount)
          ? onlyPcb.componentCount
          : null,

      sampledSchComponentCount:
        sumPhysical(
          evidence.schematicPages,

          "componentCount"
        ),

      traceCount:
        sumPhysical(evidence.pcbs, "traceCount"),

      viaCount:
        sumPhysical(evidence.pcbs, "viaCount"),

      layers: support.copperLayers,

      stackup:
        onlyPcb?.stackup ?? null,

      unsupportedCopper:
        onlyPcb?.unsupportedCopper ?? null,

      pcbDocuments: evidence.pcbs,

      schematicChecks:
        evidence.schematicChecks,
    },

    binding: {
      componentSetsMatched: false,

      connectivityVerified: false,

      geometryVerified: false,

      physicalBindingVerified: false,

      unsupportedCopperCount:
        copperCount(evidence.pcbs),

      records: [],

      unknownOrCustom: [],

      lockedTraceIds: [],

      problems: blockedReasons,
    },

    scratch: observation.scratch,

    findings: [],

    executedRules: [],

    railWidthFindings: [],

    decoupling: [],

    limitations: [
      ...new Set([
        ...evidence.limitations,

        ...(
          measurement?.missingEvidence ?? []
        ),

        ...blockedReasons,
      ]),
    ].sort(),

    plan: null,
    planSha256: null,

    selection: null,
    migration: null,

    autoMutationAllowed: false,

    authorizedToWrite: false,
    writeAuthorized: false,

    transactionStarted: false,

    applied: false,

    publicationCount: 0,

    wholeBoardPolicySatisfied: false,

    wholeBoardPassEstablished: false,

    fabricationStackupCertified: false,

    modelCalls: 0,
    externalModelCalls: 0,

    modelParticipation: "NONE",

    hardwareRelease: "HOLD",
  };
}

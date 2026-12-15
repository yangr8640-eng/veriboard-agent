import {
  lstatSync,
  readFileSync,
} from "node:fs";

import {
  basename,
  dirname,
  join,
} from "node:path";

import {
  isDeepStrictEqual,
} from "node:util";

import {
  assertSegment,
  checkedDirectory,
  checkedRegular,
  samePath,
  sha256,
  within,
} from "../../project-workspace/src/tree.ts";

import type {
  EngineeringResult,
} from "../../engineering-service/src/index.ts";

import type {
  RegisteredProject,
} from "./projects.ts";

import {
  check,
  selectedFields,

  type Data,
} from "./guard.ts";

export const DIAGNOSTIC_SCOPE =
  "ISOLATED_DIAGNOSTIC_READ";

const MAX_REPORT_BYTES =
  32 * 1024 * 1024;

const HASH =
  /^[a-f0-9]{64}$/;

const DOCUMENT_ID =
  /^[A-Za-z0-9_-]{1,128}$/;

const CODE =
  /^[A-Z][A-Z0-9_]{1,127}$/;

const REASON =
  /^[A-Z][A-Z0-9_]{1,127}(?::[A-Za-z0-9_.-]{1,128})?$/;

function record(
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

function count(
  value: unknown
): number | null {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  )
    ? value
    : null;
}

function flag(
  value: unknown
): boolean | null {
  return typeof value === "boolean"
    ? value
    : null;
}

function digestOrNull(
  value: unknown
): string | null {
  return (
    typeof value === "string" &&
    HASH.test(value)
  )
    ? value
    : null;
}

function code(
  value: unknown
): string | null {
  return (
    typeof value === "string" &&
    CODE.test(value)
  )
    ? value
    : null;
}

function documentId(
  value: unknown
): string | null {
  return (
    typeof value === "string" &&
    DOCUMENT_ID.test(value)
  )
    ? value
    : null;
}

function records(
  value: unknown,

  maximum: number
): Data[] {
  if (!Array.isArray(value)) return [];

  check(
    value.length <= maximum,

    "STUDIO_DIAGNOSTIC_RESOURCE_LIMIT",

    500
  );

  return value.map((item) => {
    const row = record(item);

    check(
      row,

      "STUDIO_DIAGNOSTIC_ROW_INVALID",

      500
    );

    return row;
  });
}

function ids(
  value: unknown
): string[] {
  if (!Array.isArray(value)) return [];

  check(
    value.length <= 4096,

    "STUDIO_DOCUMENT_LIST_LIMIT",

    500
  );

  const output = value.map((id) => {
    const checked = documentId(id);

    check(
      checked !== null,

      "STUDIO_DOCUMENT_ID_INVALID",

      500
    );

    return checked;
  });

  check(
    new Set(output).size === output.length,

    "STUDIO_DOCUMENT_ID_DUPLICATE",

    500
  );

  return output;
}

function reasons(
  value: unknown
): string[] {
  if (!Array.isArray(value)) return [];

  check(
    value.length <= 1024,

    "STUDIO_DIAGNOSTIC_REASON_LIMIT",

    500
  );

  return [
    ...new Set(
      value.filter(
        (item): item is string =>
          typeof item === "string" &&
          REASON.test(item)
      )
    ),
  ];
}

function relativeFile(
  value: unknown
): string | null {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 4096 ||
    value.includes("\\")
  ) return null;

  try {
    const parts = value.split("/");

    for (const part of parts) {
      assertSegment(part);

      if (part.toLowerCase() === ".git") {
        return null;
      }
    }

    return value;
  } catch {
    return null;
  }
}

export function studioMeasurement(
  value: unknown
) {
  const m = record(value);

  const n = count(m?.value);

  if (
    m?.state === "MEASURED" &&
    n !== null &&
    m.reason === null
  ) {
    return {
      state: "MEASURED" as const,

      value: n,

      reason: null,
    };
  }

  if (m?.state === "FAILED") {
    return {
      state: "FAILED" as const,

      value: null,

      reason:
        code(m.reason) ??
        "NATIVE_MEASUREMENT_FAILED",
    };
  }

  if (m?.state === "UNMEASURED") {
    return {
      state: "UNMEASURED" as const,

      value: null,

      reason:
        code(m.reason) ??
        "NATIVE_MEASUREMENT_UNAVAILABLE",
    };
  }

  return {
    state: m
      ? "FAILED" as const
      : "UNMEASURED" as const,

    value: null,

    reason: m
      ? "INVALID_MEASUREMENT"
      : "MEASUREMENT_MISSING",
  };
}

function nativeView(
  value: unknown
) {
  const n = record(value);

  const schDrc = studioMeasurement(
    n?.schDrc
  );

  const pcbDrc = studioMeasurement(
    n?.pcbDrc
  );

  const ratlines = studioMeasurement(
    n?.ratlines
  );

  const complete =
    n?.complete === true &&

    [
      schDrc,
      pcbDrc,
      ratlines,
    ].every(
      (m) => m.state === "MEASURED"
    );

  return {
    schDrc,
    pcbDrc,
    ratlines,

    schWarningsIncluded:
      n?.schWarningsIncluded === true &&
      schDrc.state === "MEASURED",

    strictPcbPassed: false,

    complete,

    passed: false,
  };
}

function structuralView(
  value: unknown
) {
  const row = record(value);

  if (!row) return null;

  return {
    code:
      code(row.code) ??
      "PROJECT_STRUCTURE_INVALID",

    relativePath:
      relativeFile(row.relativePath),

    line:
      count(row.line),

    bytes:
      count(row.bytes),

    lineSha256:
      digestOrNull(row.lineSha256),

    missingCount:
      count(row.missingCount),
  };
}

function measurementView(
  value: unknown
) {
  const row = record(value);

  if (!row) return null;

  return {
    declaredPageCount:
      count(row.declaredPageCount),

    activePageCount:
      count(row.activePageCount),

    sampledPageCount:
      count(row.sampledPageCount),

    omittedActivePageCount:
      count(row.omittedActivePageCount),

    sampledProject:
      flag(row.sampledProject),

    measurementsCompleteForProbeScope:
      flag(
        row.measurementsCompleteForProbeScope
      ),

    missingEvidence:
      reasons(row.missingEvidence),

    wholeBoardPassEstablished: false,

    autoMutationAllowed: false,
  };
}

function scratchView(
  value: unknown
) {
  const s = record(value);

  if (!s) return null;

  const backfill = record(
    s.ecfgBackfill
  );

  return {
    disposition:
      code(s.disposition),

    beforeSha256:
      digestOrNull(s.beforeSha256),

    afterSha256:
      digestOrNull(s.afterSha256),

    retainedForInspection:
      flag(s.retainedForInspection),

    renamed:
      flag(s.renamed),

    publicationAttempted:
      flag(s.publicationAttempted),

    ecfgBackfill: backfill
      ? {
          path:
            relativeFile(backfill.path),

          schematicUuid:
            documentId(
              backfill.schematicUuid
            ),

          ticket:
            count(backfill.ticket),

          beforeBytes:
            count(backfill.beforeBytes),

          afterBytes:
            count(backfill.afterBytes),

          insertedBytes:
            count(backfill.insertedBytes),

          beforeSha256:
            digestOrNull(
              backfill.beforeSha256
            ),

          afterSha256:
            digestOrNull(
              backfill.afterSha256
            ),

          remainingBytesIdentical:
            flag(
              backfill.remainingBytesIdentical
            ),
        }

      : null,
  };
}

function stackupView(
  value: unknown
) {
  const stack = record(value);

  if (!stack) return null;

  const rawZ =
    record(stack.conductorZMil);

  const z: Record<string, number> =
    Object.create(null) as Record<string, number>;

  if (rawZ) {
    const entries = Object.entries(rawZ);

    check(
      entries.length <= 256,

      "STUDIO_STACKUP_LAYER_LIMIT",

      500
    );

    for (const [id, depth] of entries) {
      if (
        /^\d{1,9}$/.test(id) &&

        typeof depth === "number" &&

        Number.isFinite(depth) &&

        depth >= 0
      ) {
        z[id] = depth;
      }
    }
  }

  const ties = Array.isArray(
    stack.tiedZIndices
  )
    ? stack.tiedZIndices.filter(
        (v): v is number =>
          typeof v === "number" &&
          Number.isSafeInteger(v)
      )
    : [];

  check(
    ties.length <= 256,

    "STUDIO_STACKUP_TIE_LIMIT",

    500
  );

  return {
    valid:
      stack.valid === true,

    copperLayers:
      count(stack.copperLayers),

    conductorZMil: z,

    orderBasis:
      code(stack.orderBasis),

    tiedZIndices: ties,

    reason:
      code(stack.reason),

    nativeStrictReason:
      code(stack.nativeStrictReason),

    fabricationStackupCertified: false,
  };
}

function copperView(
  value: unknown
) {
  const row = record(value);

  if (!row) return null;

  return {
    Pour: count(row.Pour),

    Arc: count(row.Arc),

    Fill: count(row.Fill),

    Region: count(row.Region),

    Polyline: count(row.Polyline),
  };
}

function perDocumentView(
  value: unknown
) {
  const docs = record(value);

  const sch = records(
    docs?.sch,

    8
  ).map((row) => ({
    uuid:
      documentId(row.uuid),

    schematicUuid:
      documentId(row.schematicUuid),

    scope:
      code(row.scope),

    drc:
      studioMeasurement(row.drc),

    sampled:
      ids(row.sampled),

    omitted:
      ids(row.omitted),

    tombstonePageUuids:
      ids(row.tombstonePageUuids),
  }));

  const pcb = records(
    docs?.pcb,

    8
  ).map((row) => ({
    uuid:
      documentId(row.uuid),

    boardUuid:
      documentId(row.boardUuid),

    drc:
      studioMeasurement(row.drc),

    ratlines:
      studioMeasurement(row.ratlines),
  }));

  return {
    sch,

    pcb,
  };
}

function observedView(
  value: unknown
) {
  const r = record(value);

  const pcbs = records(
    r?.pcbDocuments,

    8
  ).map((p) => {
    const stats = record(
      p.components
    );

    return {
      uuid:
        documentId(p.uuid),

      boardUuid:
        documentId(p.boardUuid),

      detached:
        flag(p.detached),

      copperLayers:
        count(p.copperLayers),

      componentCount:
        count(p.componentCount),

      catalogSkuMatchCount:
        count(stats?.catalogSkuMatchCount),

      traceCount:
        count(p.traceCount),

      viaCount:
        count(p.viaCount),

      unsupportedCopper:
        copperView(
          p.unsupportedCopper
        ),

      stackup:
        stackupView(p.stackup),

      strict:
        flag(p.strict),

      singleObservationOnly:
        flag(p.singleObservationOnly),

      physicalBindingVerified: false,
    };
  });

  const schematics = records(
    r?.schematicChecks,

    8
  ).map((s) => ({
    schematicUuid:
      documentId(s.schematicUuid),

    activePageUuid:
      documentId(s.activePageUuid),

    declaredPages:
      count(s.declaredPages),

    activePages:
      count(s.activePages),

    mode:
      code(s.mode),

    fatalError:
      count(s.fatalError),

    errorCount:
      count(s.errorCount),

    warn:
      count(s.warn),

    unknown:
      count(s.unknown),

    drcCount:
      count(s.drcCount),

    fullPageInventoryMeasured:
      flag(s.fullPageInventoryMeasured),
  }));

  return {
    boardCount:
      count(r?.boardCount),

    declaredBoardCount:
      count(r?.declaredBoardCount),

    declaredPages:
      count(r?.declaredPages),

    sheetCount:
      count(r?.sheetCount),

    sampledPages:
      count(r?.sampledPages),

    omittedActivePages:
      count(r?.omittedActivePages),

    schematicCount:
      count(r?.schematicCount),

    pcbCount:
      count(r?.pcbCount),

    componentCount:
      count(r?.componentCount),

    sampledSchComponentCount:
      count(r?.sampledSchComponentCount),

    traceCount:
      count(r?.traceCount),

    viaCount:
      count(r?.viaCount),

    layers:
      count(r?.layers),

    stackup:
      stackupView(r?.stackup),

    unsupportedCopper:
      copperView(r?.unsupportedCopper),

    pcbDocuments: pcbs,

    schematicChecks: schematics,
  };
}

export function isDiagnosticResult(
  value: Data
): boolean {
  return (
    value.evidenceScope ===
      DIAGNOSTIC_SCOPE
  );
}

export function diagnosticStudioView(
  value: EngineeringResult
): Data {
  check(
    isDiagnosticResult(value),

    "STUDIO_DIAGNOSTIC_SCOPE_REQUIRED",

    500
  );

  const support = record(value.support);

  const native = record(value.native);

  check(
    support &&

      (
        support.level === "L0" ||
        support.level === "L1" ||
        support.level === "L2"
      ) &&

      support.autoMutationAllowed === false &&

      value.autoMutationAllowed === false &&

      value.applied === false &&

      value.authorizedToWrite === false &&

      value.writeAuthorized === false &&

      value.transactionStarted === false &&

      value.publicationCount === 0 &&

      value.hardwareRelease === "HOLD" &&

      value.plan == null &&

      value.selection == null &&

      value.migration == null &&

      value.externalPreview == null &&

      native?.passed !== true &&

      native?.strictPcbPassed !== true &&

      value.wholeBoardPassEstablished !== true &&

      value.fabricationStackupCertified !== true &&

      [
        "BLOCKED",
        "PARTIAL_SUPPORT",
        "UNSUPPORTED_DOMAIN",
        "UNMEASURED",
      ].includes(value.status),

    "STUDIO_DIAGNOSTIC_CONTRADICTION",

    500
  );

  const live = record(value.liveProfile);

  const boards = record(
    live?.boards
  );

  const readClass = code(
    value.readClass
  );

  check(
    readClass !== null,

    "STUDIO_READ_CLASS_INVALID",

    500
  );

  const opened = count(
    value.openedHeadlessSessions
  );

  const closed = count(
    value.confirmedClosedSessions
  );

  check(
    opened !== null &&
      closed !== null &&
      opened === closed &&
      opened <= 1,

    "STUDIO_DIAGNOSTIC_SESSION_MISMATCH",

    500
  );

  check(
    value.originalChangedBytes === 0 &&

      value.externalModelCalls === 0 &&

      value.modelCalls === 0 &&

      value.modelParticipation === "NONE",

    "STUDIO_DIAGNOSTIC_INTEGRITY_FAILURE",

    500
  );

  const result: Data = {
    schemaVersion: value.schemaVersion,

    command: value.command,

    status: value.status,

    exitCode: value.exitCode,

    evidenceScope: DIAGNOSTIC_SCOPE,

    readClass,

    originalTreeSha256:
      digestOrNull(value.originalTreeSha256),

    originalChangedBytes: 0,

    diagnosticSha256:
      digestOrNull(value.diagnosticSha256),

    semanticSha256: null,

    catalogDigest:
      digestOrNull(value.catalogDigest),

    structuralDiagnostic:
      structuralView(
        value.structuralDiagnostic
      ),

    denialStage:
      code(value.denialStage),

    support: {
      level: support.level,

      action:
        support.action === "migrate"
          ? "migrate"
          : support.action === "repair"
            ? "repair"
            : null,

      copperLayers:
        count(support.copperLayers),

      coveredChecks:
        reasons(support.coveredChecks),

      uncoveredAreas:
        reasons(support.uncoveredAreas),

      blockedReasons:
        reasons(support.blockedReasons),

      componentIdentityScope:
        code(support.componentIdentityScope),

      physicalBindingVerified: false,

      autoMutationAllowed: false,

      strategyId: null,
    },

    native:
      nativeView(value.native),

    perDocument:
      perDocumentView(value.perDocument),

    observed:
      observedView(value.observed),

    measurement:
      measurementView(value.measurement),

    documentCoverage: {
      tombstoneCount:
        count(live?.tombstoneCount),

      orphanBoardUuids:
        ids(boards?.orphanBoardUuids),

      nativeBoardUuidsVerified: false,
    },

    scratch:
      scratchView(value.scratch),

    limitations:
      reasons(value.limitations),

    executedRules: [],

    findings: [],

    railWidthFindings: [],

    decoupling: [],

    plan: null,

    planSha256: null,

    selection: null,

    migration: null,

    openedHeadlessSessions: opened,

    confirmedClosedSessions: closed,

    autoMutationAllowed: false,

    authorizedToWrite: false,

    writeAuthorized: false,

    transactionStarted: false,

    publicationCount: 0,

    applied: false,

    wholeBoardPolicySatisfied: false,

    wholeBoardPassEstablished: false,

    fabricationStackupCertified: false,

    modelRequested:
      value.modelRequested === "off"
        ? "off"
        : null,

    modelParticipation: "NONE",

    modelCalls: 0,

    externalModelCalls: 0,

    externalReviewEligible: false,

    hardwareRelease: "HOLD",
  };

  for (const [key, item] of Object.entries(
    selectedFields(value, [
      "dryRun",
      "applyRequested",
    ])
  )) {
    if (typeof item === "boolean") {
      result[key] = item;
    }
  }

  return result;
}

export interface LocalAuditPin {
  file: string;

  contractFile: string;

  reportSha256: string;

  contractSha256: string;

  sourceTreeSha256: string;
}

function readEvidenceFile(
  raw: string
): {
  bytes: Buffer;
  data: Data;
} {
  const file = checkedRegular(raw);

  const before = lstatSync(
    file,

    { bigint: true }
  );

  check(
    before.isFile() &&
      before.nlink === 1n &&

      before.size > 0n &&

      before.size <= BigInt(
        MAX_REPORT_BYTES
      ),

    "STUDIO_AUDIT_ARTIFACT_INVALID",

    409
  );

  const bytes = readFileSync(file);

  const after = lstatSync(
    checkedRegular(file),

    { bigint: true }
  );

  check(
    before.dev === after.dev &&
      before.ino === after.ino &&

      before.size === after.size &&

      before.mtimeNs === after.mtimeNs &&

      before.ctimeNs === after.ctimeNs &&

      after.nlink === 1n &&

      BigInt(bytes.length) === before.size,

    "STUDIO_AUDIT_ARTIFACT_CHANGED",

    409
  );

  const text = new TextDecoder(
    "utf-8",

    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(bytes);

  const parsed = record(
    JSON.parse(text)
  );

  check(
    parsed,

    "STUDIO_AUDIT_ARTIFACT_INVALID",

    409
  );

  return {
    bytes,

    data: parsed,
  };
}

function bindingEstablished(
  value: Data
): boolean {
  const binding = record(value.binding);

  const lifecycle = value.lifecycle;

  const checkpoints =
    value.sourceCheckpoints;

  return (
    value.schemaVersion ===
      "engineering-service-v1" &&

    value.command === "audit" &&

    !isDiagnosticResult(value) &&

    (
      value.status === "PASS" ||
      value.status === "BLOCKED" ||
      value.status === "PARTIAL_SUPPORT"
    ) &&

    value.modelRequested === "off" &&

    value.modelParticipation === "NONE" &&

    value.applied === false &&

    value.originalChangedBytes === 0 &&

    value.hardwareRelease === "HOLD" &&

    value.transactionStarted !== true &&

    value.advisoryOnly !== true &&

    value.externalPreview == null &&

    value.externalStatus == null &&

    digestOrNull(
      value.originalTreeSha256
    ) !== null &&

    digestOrNull(
      value.semanticSha256
    ) !== null &&

    digestOrNull(
      value.catalogDigest
    ) !== null &&

    Array.isArray(value.findings) &&

    binding?.connectivityVerified === true &&

    binding.geometryVerified === true &&

    Array.isArray(lifecycle) &&

    lifecycle.length > 0 &&

    lifecycle.every((entry) => {
      const r = record(entry);

      return (
        r?.closeConfirmed === true &&

        r.callbackSucceeded === true
      );
    }) &&

    Array.isArray(checkpoints) &&

    checkpoints.length > 0 &&

    checkpoints.every(
      (entry) =>
        record(entry)?.identical === true
    )
  );
}

/**
 * 只为具备完整本地证据的确定性 audit
 * 建立后端内存来源引用。
 *
 * 不授予任何外发或修改权限。
 */
export function pinLocalAudit(
  value: EngineeringResult,

  source: RegisteredProject,

  out: string
): LocalAuditPin | undefined {
  if (
    !bindingEstablished(value) ||

    value.originalTreeSha256 !==
      source.treeSha256 ||

    typeof value.reportFile !== "string" ||

    typeof value.workspaceRoot !== "string"
  ) {
    return undefined;
  }

  const file = checkedRegular(
    value.reportFile
  );

  const root = checkedDirectory(
    value.workspaceRoot
  );

  check(
    within(out, file) &&

      samePath(dirname(file), root) &&

      basename(file) ===
        "engineering-report.json",

    "STUDIO_REPORT_OUTSIDE_WORKSPACE",

    500
  );

  const contractFile = join(
    root,

    "observed-contract.json"
  );

  if (!lstatSync(contractFile, {
    throwIfNoEntry: false,
  })) {
    return undefined;
  }

  try {
    const report = readEvidenceFile(file);

    const contract =
      readEvidenceFile(contractFile);

    const c = contract.data;

    if (
      !bindingEstablished(report.data) ||

      !isDeepStrictEqual(
        report.data,

        JSON.parse(JSON.stringify(value))
      ) ||

      !Array.isArray(c.components) ||

      !Array.isArray(c.powerRails) ||

      !Array.isArray(c.interfaces) ||

      !record(c.boardConstraints)
    ) {
      return undefined;
    }

    return Object.freeze({
      file,

      contractFile,

      reportSha256:
        sha256(report.bytes),

      contractSha256:
        sha256(contract.bytes),

      sourceTreeSha256:
        source.treeSha256,
    });
  } catch {
    // 现有工程判定保持不变。
    // 可选外审材料未通过验证时不登记审查来源。
    return undefined;
  }
}

export function auditPinMatches(
  pin: LocalAuditPin,

  expectedTreeSha256: string
): boolean {
  if (
    pin.sourceTreeSha256 !==
      expectedTreeSha256
  ) {
    return false;
  }

  try {
    const report =
      readEvidenceFile(pin.file);

    const contract =
      readEvidenceFile(pin.contractFile);

    return (
      bindingEstablished(report.data) &&

      report.data.originalTreeSha256 ===
        expectedTreeSha256 &&

      sha256(report.bytes) ===
        pin.reportSha256 &&

      sha256(contract.bytes) ===
        pin.contractSha256
    );
  } catch {
    return false;
  }
}

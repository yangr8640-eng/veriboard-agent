import assert from "node:assert/strict";

import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  REPO_ROOT,
} from "../../../runtime/path-policy.ts";

import {
  assertDisjoint,

  assertWritableLocation,

  checkedDirectory,
  checkedRegular,

  createWorkspace,

  prepareDocuments,

  resolveProject,

  ScopedLcedaAdapter,

  sha256,

  type ProjectWorkspace,
  type SessionScope,
} from "../../../project-workspace/src/index.ts";

import {
  observeProject,

  diagnosticStatus,

  nativeObservation,
} from "../applicability.ts";

import {
  inspectProduct,
} from "../inspection.ts";

import {
  readProductProject,
} from "../reader.ts";

import {
  exitCode,

  type EngineeringStatus,

  type NativeEvidence,
} from "../evidence.ts";

import {
  loadSmtCatalog,
} from "./part-class.ts";

import {
  reviewSmt,

  type SmtReport,
} from "./review.ts";

import type {
  AssemblyPolicy,

  ManufacturingBytes,
} from "./types.ts";

const CSV_LIMIT =
  8 * 1024 * 1024;

const ZIP_LIMIT =
  32 * 1024 * 1024;

function readArtifact(
  path: string,

  limit: number
): Buffer {
  const file = checkedRegular(path);

  const before = lstatSync(
    file,

    { bigint: true }
  );

  assert(
    before.isFile() &&
      before.nlink === 1n &&
      before.size > 0n &&
      before.size <= BigInt(limit),

    "SMT_ARTIFACT_SIZE"
  );

  const fd = openSync(
    file,

    constants.O_RDONLY |

    (
      process.platform === "win32"
        ? 0
        : constants.O_NOFOLLOW ?? 0
    )
  );

  try {
    const opened = fstatSync(
      fd,

      { bigint: true }
    );

    assert(
      opened.isFile() &&
        opened.dev === before.dev &&
        opened.ino === before.ino &&
        opened.nlink === 1n &&
        opened.size === before.size,

      "SMT_ARTIFACT_HANDLE_CONFLICT"
    );

    const size = Number(before.size);

    const bytes = Buffer.allocUnsafe(size);

    let offset = 0;

    while (offset < size) {
      const count = readSync(
        fd,

        bytes,

        offset,

        size - offset,

        null
      );

      assert(
        count > 0,

        "SMT_ARTIFACT_TRUNCATED"
      );

      offset += count;
    }

    const extra = Buffer.alloc(1);

    assert.equal(
      readSync(fd, extra, 0, 1, null),

      0,

      "SMT_ARTIFACT_GREW"
    );

    const after = fstatSync(
      fd,

      { bigint: true }
    );

    const named = lstatSync(
      checkedRegular(file),

      { bigint: true }
    );

    for (const s of [after, named]) {
      assert(
        s.isFile() &&
          s.nlink === 1n &&

          s.dev === before.dev &&
          s.ino === before.ino &&

          s.size === before.size &&

          s.mtimeNs === before.mtimeNs &&
          s.ctimeNs === before.ctimeNs,

        "SMT_ARTIFACT_CHANGED_DURING_READ"
      );
    }

    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function readManufacturingDirectory(
  directory: string
): ManufacturingBytes {
  const root = checkedDirectory(directory);

  const gerber = join(root, "Gerber.zip");

  const bom = readArtifact(
    join(root, "BOM.csv"),

    CSV_LIMIT
  );

  const cpl = readArtifact(
    join(root, "PickAndPlace.csv"),

    CSV_LIMIT
  );

  const zip = lstatSync(
    gerber,

    { throwIfNoEntry: false }
  );

  return {
    bom,

    cpl,

    ...(zip
      ? {
          gerber: readArtifact(
            gerber,

            ZIP_LIMIT
          ),
        }
      : {}),
  };
}

function artifactIdentity(
  bytes: ManufacturingBytes
) {
  return {
    bom: sha256(bytes.bom),

    cpl: sha256(bytes.cpl),

    gerber: bytes.gerber
      ? sha256(bytes.gerber)
      : null,
  };
}

const EXPORT_MANUFACTURING_JS = `
const a = __CLI__.args;

function must(value, code) {
  if (!value) throw new Error(code);
}

async function requireProject() {
  const project =
    await eda.dmt_Project.getCurrentProjectInfo();

  must(
    project &&
      project.uuid === a.projectUuid,

    'SMT_ACTIVE_PROJECT_CHANGED'
  );
}

async function activate(uuid) {
  await requireProject();

  const tab =
    await eda.dmt_EditorControl.openDocument(uuid);

  must(
    tab,

    'SMT_DOCUMENT_OPEN_FAILED'
  );

  const ready =
    await eda.dmt_EditorControl.waitForDocumentReady(
      tab,
      30000
    );

  must(
    ready !== false,

    'SMT_DOCUMENT_NOT_READY'
  );

  await requireProject();
}

function asBase64(blob, limit) {
  must(
    blob &&
      Number.isSafeInteger(blob.size) &&
      blob.size > 0 &&
      blob.size <= limit,

    'SMT_EXPORT_BLOB_INVALID'
  );

  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onerror = () =>
      reject(new Error('SMT_FILE_READER_FAILED'));

    reader.onload = () => {
      const result =
        String(reader.result || '');

      const marker = result.indexOf(',');

      if (marker < 0) {
        reject(
          new Error('SMT_EXPORT_ENCODING')
        );

        return;
      }

      resolve({
        size: blob.size,

        base64: result.slice(marker + 1),
      });
    };

    reader.readAsDataURL(blob);
  });
}

await requireProject();

const pages =
  await eda.dmt_Schematic.getAllSchematicPagesInfo();

const pcbs =
  await eda.dmt_Pcb.getAllPcbsInfo();

must(
  Array.isArray(pages) &&
    pages.length === 1 &&
    pages[0].uuid === a.pageUuid &&

    Array.isArray(pcbs) &&
    pcbs.length === 1 &&
    pcbs[0].uuid === a.pcbUuid,

  'SMT_DOCUMENT_IDENTITY_CONFLICT'
);

await activate(a.pageUuid);

const consistent =
  await eda.sch_Document.waitForAllDocsConsistent({
    timeoutMs: 30000
  });

must(
  consistent && consistent.ok === true,

  'SMT_SCH_CONSISTENCY_FAILED'
);

const bom = await asBase64(
  await eda.sch_ManufactureData.getBomFile(
    'BOM',
    'csv'
  ),

  8 * 1024 * 1024
);

await activate(a.pcbUuid);

const cpl = await asBase64(
  await eda.pcb_ManufactureData.getPickAndPlaceFile(
    'PickAndPlace',
    'csv'
  ),

  8 * 1024 * 1024
);

await requireProject();

const gerber = await asBase64(
  await eda.pcb_ManufactureData.getGerberFile(
    'Gerber'
  ),

  32 * 1024 * 1024
);

await requireProject();

return {
  projectUuid: a.projectUuid,

  pageUuid: a.pageUuid,

  pcbUuid: a.pcbUuid,

  bom,
  cpl,
  gerber,
};
`;

interface ExportBlob {
  size: number;

  base64: string;
}

interface ExportResponse {
  projectUuid: string;

  pageUuid: string;

  pcbUuid: string;

  bom: ExportBlob;

  cpl: ExportBlob;

  gerber: ExportBlob;
}

function decodeBlob(
  blob: ExportBlob,

  limit: number
): Buffer {
  assert(
    blob &&
      Number.isSafeInteger(blob.size) &&
      blob.size > 0 &&
      blob.size <= limit &&

      typeof blob.base64 === "string" &&

      blob.base64.length ===
        4 * Math.ceil(blob.size / 3),

    "SMT_EXPORT_BLOB_LIMIT"
  );

  const value = Buffer.from(
    blob.base64,

    "base64"
  );

  assert(
    value.length === blob.size &&

      value.toString("base64") === blob.base64,

    "SMT_EXPORT_BASE64_INVALID"
  );

  return value;
}

async function exportArtifacts(
  adapter: ScopedLcedaAdapter,

  scope: SessionScope,

  identity: {
    projectUuid: string;

    pageUuid: string;

    pcbUuid: string;
  }
): Promise<ManufacturingBytes> {
  await scope.assertLive();

  const response =
    await adapter.invokeCode<ExportResponse>(
      scope.sid,

      EXPORT_MANUFACTURING_JS,

      {
        args: { ...identity },

        timeoutMs: 240_000,

        maxColdStartRetries: 0,
      }
    );

  if (!response.ok) {
    const code =
      /^[A-Z][A-Z0-9_]{1,95}$/
        .test(response.error.code)
        ? response.error.code
        : "SMT_EXPORT_FAILED";

    throw new Error(code);
  }

  const value = response.value;

  assert(
    value &&
      value.projectUuid === identity.projectUuid &&
      value.pageUuid === identity.pageUuid &&
      value.pcbUuid === identity.pcbUuid,

    "SMT_EXPORTED_DOCUMENT_CONFLICT"
  );

  await scope.assertLive();

  return {
    bom: decodeBlob(value.bom, CSV_LIMIT),

    cpl: decodeBlob(value.cpl, CSV_LIMIT),

    gerber: decodeBlob(value.gerber, ZIP_LIMIT),
  };
}

export interface SmtObservationOptions {
  project?: string;

  manufacturingDir?: string;

  bin?: string;

  out?: string;

  policy?: AssemblyPolicy;
}

function safeCode(error: unknown): string {
  const message = error instanceof Error
    ? error.message
    : "";

  return (
    /^([A-Z][A-Z0-9_]{2,95})(?:\b|:)/
      .exec(message)?.[1] ??

    "SMT_OBSERVATION_FAILED"
  );
}

export function validateSmtObservationOptions(
  options: SmtObservationOptions
): void {
  assert(
    options !== null &&
      typeof options === "object" &&
      !Array.isArray(options) &&

      (
        Object.getPrototypeOf(options) ===
          Object.prototype ||
        Object.getPrototypeOf(options) === null
      ),

    "SMT_INVALID_OPTIONS"
  );

  const allowed = new Set([
    "project",
    "manufacturingDir",
    "bin",
    "out",
    "policy",
  ]);

  assert(
    Object.keys(options).every(
      (key) => allowed.has(key)
    ),

    "SMT_UNKNOWN_OPTION"
  );

  for (const key of [
    "project",
    "manufacturingDir",
    "bin",
    "out",
  ] as const) {
    const value = options[key];

    if (value === undefined) continue;

    assert(
      typeof value === "string" &&
        value.length > 0 &&
        value.length <= 4096 &&
        value === value.trim() &&

        !/[\u0000-\u001f\u007f]/u.test(value),

      "SMT_INVALID_PATH_ARGUMENT"
    );
  }

  assert(
    options.project !== undefined ||
      options.manufacturingDir !== undefined,

    "SMT_INPUT_REQUIRED"
  );

  if (options.project === undefined) {
    assert(
      options.bin === undefined &&
        options.out === undefined,

      "SMT_OFFLINE_EDITOR_OPTIONS_FORBIDDEN"
    );
  }

  if (options.policy !== undefined) {
    const policy = options.policy;

    assert(
      policy !== null &&
        typeof policy === "object" &&
        !Array.isArray(policy) &&

        (
          Object.getPrototypeOf(policy) ===
            Object.prototype ||
          Object.getPrototypeOf(policy) === null
        ) &&

        Object.keys(policy).every(
          (k) => k === "dnpRefs"
        ),

      "SMT_DNP_POLICY_INVALID"
    );

    const refs = policy.dnpRefs;

    if (refs !== undefined) {
      assert(
        Array.isArray(refs) &&
          refs.length <= 4096 &&

          refs.every(
            (r) =>
              typeof r === "string" &&
              /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
                .test(r) &&

              ![
                "constructor",
                "prototype",
                "__proto__",
              ].includes(r.toLowerCase())
          ) &&

          new Set(
            refs.map((r) => r.toUpperCase())
          ).size === refs.length,

        "SMT_DNP_POLICY_INVALID"
      );
    }
  }
}

export function validateSmtLocations(
  project: string,

  manufacturingDir?: string,

  out?: string
) {
  const location = resolveProject(project);

  const output = assertWritableLocation(
    out ??

    join(
      REPO_ROOT,

      ".cache",

      "p0-2",

      "workspaces"
    )
  );

  assertDisjoint(
    location.directory,

    output
  );

  const manufacturing =
    manufacturingDir === undefined
      ? undefined

      : checkedDirectory(manufacturingDir);

  if (manufacturing !== undefined) {
    assertDisjoint(
      location.directory,

      manufacturing
    );

    assertDisjoint(
      manufacturing,

      output
    );
  }

  return {
    location,

    output,

    manufacturing,
  };
}

export async function collectSmtReview(
  options: SmtObservationOptions
) {
  let workspace: ProjectWorkspace | undefined;

  let adapter: ScopedLcedaAdapter | undefined;

  let sourceConfirmed = false;

  let report: SmtReport | null = null;

  let status: EngineeringStatus =
    "EXECUTION_FAILED";

  let failure: string | null = null;

  let reference:
    | ManufacturingBytes
    | undefined;

  let verifiedFormat = false;

  let native: NativeEvidence | null = null;

  let readClass: string | null = null;

  let schematicIssues: Array<{
    rule: string;

    type: string;
  }> | null = null;

  let editorVersion: string | null = null;

  const scratchDispositions: string[] = [];

  const source = options?.project;

  const directory = options?.manufacturingDir;

  try {
    validateSmtObservationOptions(options);

    const locations = source
      ? validateSmtLocations(
          source,

          directory,

          options.out
        )

      : undefined;

    if (directory) {
      reference = readManufacturingDirectory(
        locations?.manufacturing ?? directory
      );
    }

    const catalog = await loadSmtCatalog();

    if (!source) {
      assert(reference);

      report = reviewSmt({
        artifacts: reference,

        catalog,

        policy: options.policy,
      });

      status = report.status;
    } else {
      assert(
        locations,

        "SMT_PROJECT_LOCATIONS_REQUIRED"
      );

      workspace = createWorkspace(
        locations.location.manifestPath,

        locations.output
      );

      if (locations.manufacturing) {
        assertDisjoint(
          locations.manufacturing,

          workspace.root
        );
      }

      workspace.checkProtected(
        "SMT_INPUT_READY"
      );

      const prepared = prepareDocuments(
        workspace
      );

      if (
        prepared.kind === "STRUCTURAL_FAILURE"
      ) {
        readClass = prepared.readClass;

        status = "UNSUPPORTED_DOMAIN";

        failure = prepared.diagnostic.code;
      } else {
        adapter = new ScopedLcedaAdapter(
          options.bin
        );

        const mode = await adapter.queryMode();

        assert(
          mode.ok &&

          (
            mode.value.mode === "HALF_OFFLINE" ||
            mode.value.mode === "OFFLINE"
          ),

          "SMT_LOCAL_MODE_REQUIRED"
        );

        const version =
          await adapter.getVersionBanner();

        editorVersion = version;

        assert(
          /\b4\.1\.128(?:\.[A-Za-z0-9_-]+)?(?:\s|$)/
            .test(version),

          "SMT_EDITOR_VERSION_UNSUPPORTED"
        );

        const observation =
          await observeProject(
            workspace,

            adapter,

            prepared,

            catalog.product,

            mode.value.mode
          );

        if (observation.scratch) {
          scratchDispositions.push(
            observation.scratch.disposition
          );
        }

        if (observation.kind === "DIAGNOSTIC") {
          readClass = observation.readClass;

          native = nativeObservation(
            observation.input,

            observation.evidence
          ).native;

          status = diagnosticStatus(
            observation,

            false
          );

          failure =
            "SMT_FULL_PHYSICAL_MODEL_UNAVAILABLE";
        } else {
          verifiedFormat =
            observation.format.passed;

          const raw = observation.raw;

          readClass = observation.formats.readClass;

          native = raw.native;

          schematicIssues =
            raw.pages[0]?.drc?.map(
              (item) => ({
                rule: String(item.rule).slice(0, 160),

                type: String(item.type).slice(0, 80),
              })
            ) ?? null;

          const initial = inspectProduct(
            raw,

            catalog.product
          );

          assert(
            observation.scratch.disposition ===
              "IDENTICAL" &&

            raw.allDocumentsMatched &&
            raw.pages.length === 1 &&
            raw.pcbs.length === 1,

            "SMT_STRICT_READ_REQUIRED"
          );

          let artifacts = reference;

          if (!artifacts) {
            const localAdapter = adapter;

            const exportRead =
              await workspace.readDisposable(
                localAdapter,

                async (scope) => {
                  const liveMode =
                    await localAdapter.queryMode();

                  const health =
                    await localAdapter.doctor();

                  assert(
                    liveMode.ok &&

                      liveMode.value.mode ===
                        mode.value.mode &&

                      health.ok &&
                      health.value.connected === true &&
                      health.value.versionMatch === true &&

                      typeof health.value.bridgeVersion ===
                        "string" &&

                      /^4\.1\.128(?:\.[A-Za-z0-9_-]+)?$/
                        .test(
                          health.value.bridgeVersion
                        ),

                    "SMT_EXPORT_RUNTIME_CHANGED"
                  );

                  const fresh =
                    await readProductProject(
                      localAdapter,

                      scope,

                      observation.format
                    );

                  assert(
                    fresh.allDocumentsMatched &&
                      fresh.pages.length === 1 &&
                      fresh.pcbs.length === 1 &&
                      fresh.documentErrors.length === 0,

                    "SMT_EXPORT_READ_INCOMPLETE"
                  );

                  assert.equal(
                    fresh.pages[0]!.uuid,

                    raw.pages[0]!.uuid,

                    "SMT_EXPORT_PAGE_CHANGED"
                  );

                  assert.equal(
                    fresh.pcbs[0]!.uuid,

                    raw.pcbs[0]!.uuid,

                    "SMT_EXPORT_PCB_CHANGED"
                  );

                  const inspected =
                    inspectProduct(
                      fresh,

                      catalog.product
                    );

                  assert.equal(
                    inspected.semanticSha256,

                    initial.semanticSha256,

                    "SMT_INDEPENDENT_READBACK_DRIFT"
                  );

                  return exportArtifacts(
                    localAdapter,

                    scope,

                    {
                      projectUuid:
                        fresh.projectUuid,

                      pageUuid:
                        fresh.pages[0]!.uuid,

                      pcbUuid:
                        fresh.pcbs[0]!.uuid,
                    }
                  );
                }
              );

            scratchDispositions.push(
              exportRead.scratch.disposition
            );

            assert.equal(
              exportRead.scratch.disposition,

              "IDENTICAL",

              "SMT_EXPORT_COPY_CHANGED"
            );

            artifacts = exportRead.data;
          }

          report = reviewSmt({
            artifacts,

            raw,

            catalog,

            policy: options.policy,
          });

          status = report.status;

          if (
            [
              native.schDrc,
              native.pcbDrc,
              native.ratlines,
            ].some(
              (m) =>
                m.state === "MEASURED" &&
                m.value > 0
            )
          ) {
            status = "BLOCKED";

            failure =
              "SMT_NATIVE_FINDING_REQUIRES_REVIEW";
          } else if (
            !native.complete ||
            !native.passed ||
            !native.strictPcbPassed ||
            !native.schWarningsIncluded
          ) {
            if (status !== "BLOCKED") {
              status = "UNMEASURED";
            }

            failure =
              "SMT_NATIVE_EVIDENCE_INCOMPLETE";
          }
        }
      }
    }

    if (directory && reference) {
      const current =
        readManufacturingDirectory(directory);

      assert.deepEqual(
        artifactIdentity(current),

        artifactIdentity(reference),

        "SMT_MANUFACTURING_INPUT_DRIFT"
      );
    }
  } catch (error) {
    status = "EXECUTION_FAILED";

    failure = safeCode(error);

    // 未完成输入完整性复核的报告不得作为可信报告返回。
    report = null;

    if (
      /^(?:SMT_(?:INPUT_REQUIRED|UNKNOWN_OPTION|INVALID_|OFFLINE_EDITOR_|TSV_|CPL_|DNP_|ARTIFACT_|REFERENCE_|POSITIVE_|FIELD_)|WORKSPACE_SOURCE_OVERLAP|FROZEN_OUTPUT_LOCATION|UNSAFE_OUTPUT_ROOT|INVALID_PATH|PATH_TRAVERSAL|PATH_LINK_REJECTED|DIRECTORY_OR_FILE_MISSING|NON_PRIVATE_REGULAR_FILE)/
        .test(failure)
    ) {
      status = "INVALID_REQUEST";
    }

    if (
      /SESSION_|CLI timed out|AUTO_ROUTE_/
        .test(
          error instanceof Error
            ? error.message
            : ""
        )
    ) {
      status = "SESSION_UNCONFIRMED";
    }
  } finally {
    if (workspace) {
      try {
        workspace.checkProtected(
          "SMT_FINAL_PROTECTED_CHECK"
        );

        sourceConfirmed =
          workspace.checkpoints.length > 0 &&

          workspace.checkpoints.every(
            (c) => c.identical
          );
      } catch (error) {
        status = "EXECUTION_FAILED";

        failure = safeCode(error);

        sourceConfirmed = false;
      }
    }
  }

  const lifecycle =
    adapter?.lifecycle ?? [];

  const sessions =
    adapter?.receipts ?? [];

  const opened = lifecycle.filter(
    (l) => l.sessionId !== null
  );

  const closed = lifecycle.filter(
    (l) => l.closeConfirmed
  );

  const seen = new Set<string>();

  const ledgerValid =
    opened.length === sessions.length &&

    lifecycle.every((life) => {
      if (
        life.sessionId === null ||
        !life.originVerified ||
        !life.pathVerified ||
        !life.closeConfirmed ||
        seen.has(life.sessionId)
      ) {
        return false;
      }

      seen.add(life.sessionId);

      const matches = sessions.filter(
        (s) => s.sessionId === life.sessionId
      );

      return (
        matches.length === 1 &&

        matches[0]!.origin === "cli" &&
        matches[0]!.headless === true &&
        matches[0]!.pathVerified === true &&
        matches[0]!.closed === true
      );
    });

  if (
    lifecycle.length > 0 &&
    !ledgerValid
  ) {
    status = "SESSION_UNCONFIRMED";

    failure =
      "SMT_SESSION_LEDGER_UNCONFIRMED";
  }

  if (
    workspace?.checkpoints.some(
      (p) => !p.identical
    )
  ) {
    status = "ORIGINAL_CHANGED";

    failure = "ORIGINAL_PROJECT_CHANGED";

    sourceConfirmed = false;
  }

  if (
    workspace &&
    report &&
    (
      lifecycle.length !== (directory ? 1 : 2) ||
      !lifecycle.every(
        (l) =>
          l.status === "CLOSED" &&
          l.callbackSucceeded === true
      )
    ) &&
    status !== "ORIGINAL_CHANGED"
  ) {
    status = "SESSION_UNCONFIRMED";

    failure =
      "SMT_EXPECTED_SESSION_COUNT_CONFLICT";
  }

  if (
    status === "ORIGINAL_CHANGED" ||

    status === "SESSION_UNCONFIRMED" ||

    (
      workspace !== undefined &&
      !sourceConfirmed
    )
  ) {
    report = null;
  }

  return {
    schemaVersion:
      "smt-observation-v1" as const,

    status,

    exitCode: exitCode(status),

    error: failure,

    inputMode: source
      ? directory
        ? "PROJECT_AND_MANUFACTURING"
        : "PROJECT_NATIVE_EXPORT"

      : "MANUFACTURING_ONLY",

    report,

    native,

    readClass,

    schematicIssues,

    editorVersion,

    modelParticipation:
      "NONE" as const,

    evidenceScope:
      report === null

        ? "SMT_REVIEW_NOT_ESTABLISHED" as const

        : report.summary.threeWayReconciled

          ? "SMT_PHYSICAL_RECONCILIATION" as const

          : "SMT_EXPORT_REVIEW_ONLY" as const,

    wholeBoardPassEstablished: false,

    fabricationStackupCertified: false,

    externalReviewEligible: false,

    verifiedFormat,

    workspaceRoot:
      workspace?.root ?? null,

    workspaceState:
      workspace?.state ?? null,

    originalTreeSha256:
      workspace?.originalTreeSha256 ?? null,

    originalChangedBytes:
      workspace && sourceConfirmed
        ? 0
        : null,

    sourceCheckpoints:
      workspace?.checkpoints ?? [],

    protectedCheckpoints:
      workspace?.protectedCheckpoints ?? [],

    scratchDispositions,

    sessions,

    lifecycle,

    openedHeadlessSessions:
      opened.length,

    confirmedClosedSessions:
      closed.length,

    authorizedToWrite: false,

    writeAuthorized: false,

    autoMutationAllowed: false,

    transactionStarted: false,

    publicationCount: 0,

    applied: false,

    modelRequested:
      "off" as const,

    modelCalls: 0,

    externalModelCalls: 0,

    hardwareRelease:
      "HOLD" as const,
  };
}

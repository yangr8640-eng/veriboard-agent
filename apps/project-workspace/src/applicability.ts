import assert from "node:assert/strict";

import { join } from "node:path";

import {
  classifyStrictFormatPayload,

  type LcedaCliAdapter,
  type LcedaEnvelope,
} from "../../../packages/jlc-adapter/src/index.ts";

import {
  checkedRegular,
  scanTree,
  within,

  type TreeManifest,
} from "./tree.ts";

import {
  ProjectDataError,
} from "./document-error.ts";

import {
  inspectProbeInput,

  type DocumentInput,
} from "./document-input.ts";

import {
  readOnlyFormatDecision,
} from "./read-policy.ts";

import type {
  ProjectWorkspace,
} from "./index.ts";

export type StructuralReadClass =
  | "INVALID_MANIFEST"
  | "MALFORMED_STREAM"
  | "MISSING_STREAMS"
  | "DOCUMENT_IDENTITY_CONFLICT";

export type ObservedReadClass =
  | "STRICT"
  | "SCHEMA_ONLY"
  | "DANGLING_DIAGNOSTIC";

export interface FilePartition {
  manifest: string;

  primaryStreams: string[];

  auxiliaryFilesNotNativelyValidated: string[];
}

export interface StructuralFailure {
  kind: "STRUCTURAL_FAILURE";

  readClass: StructuralReadClass;

  manifestReadable: boolean;

  partition: FilePartition;

  input: DocumentInput | null;

  diagnostic: {
    code: string;

    relativePath: string | null;

    line: number | null;

    bytes: number | null;

    lineSha256: string | null;

    missingCount: number | null;
  };
}

export interface PreparedDocuments {
  kind: "DOCUMENTS_READY";

  partition: FilePartition;

  input: DocumentInput;
}

export type DocumentPreparation =
  | StructuralFailure
  | PreparedDocuments;

export function partitionProjectFiles(
  tree: TreeManifest,

  manifestName: string
): FilePartition {
  const primaryStreams: string[] = [];

  const auxiliaryFilesNotNativelyValidated:
    string[] = [];

  let manifests = 0;

  for (const entry of tree.entries) {
    if (entry.kind !== "file") continue;

    if (entry.path === manifestName) {
      manifests++;
      continue;
    }

    if (/\.(esch2|epcb2)$/i.test(entry.path)) {
      primaryStreams.push(entry.path);
    } else {
      auxiliaryFilesNotNativelyValidated.push(
        entry.path
      );
    }
  }

  assert.equal(
    manifests,
    1,

    "WORKSPACE_MANIFEST_PARTITION_INVALID"
  );

  assert.equal(
    manifests +
      primaryStreams.length +
      auxiliaryFilesNotNativelyValidated.length,

    tree.fileCount,

    "PROJECT_FILE_PARTITION_INCOMPLETE"
  );

  return {
    manifest: manifestName,

    primaryStreams,

    auxiliaryFilesNotNativelyValidated,
  };
}

export function prepareDocuments(
  workspace: ProjectWorkspace
): DocumentPreparation {
  const tree = workspace.baseline;

  const manifestName =
    workspace.manifestName;

  const partition = partitionProjectFiles(
    tree,

    manifestName
  );

  assert(
    tree.entries.length <= 4096 &&
      tree.totalBytes <= 256 * 1024 * 1024 &&

      partition.primaryStreams.length <= 96,

    "PROJECT_OBSERVATION_RESOURCE_LIMIT"
  );

  let input: DocumentInput;

  try {
    input = inspectProbeInput(
      workspace.workingDirectory,

      manifestName,

      tree
    );
  } catch (error) {
    if (!(error instanceof ProjectDataError)) {
      throw error;
    }

    const manifest =
      error.relativePath === manifestName;

    return {
      kind: "STRUCTURAL_FAILURE",

      readClass: manifest
        ? "INVALID_MANIFEST"
        : "MALFORMED_STREAM",

      manifestReadable: !manifest,

      partition,

      input: null,

      diagnostic: {
        code: error.code,

        relativePath: error.relativePath,

        line: null,
        bytes: null,
        lineSha256: null,
        missingCount: null,
      },
    };
  }

  assert.deepEqual(
    input.streams.map((s) => s.path),

    partition.primaryStreams,

    "PROJECT_STREAM_PARTITION_DRIFT"
  );

  assert.deepEqual(
    input.auxiliary,

    partition.auxiliaryFilesNotNativelyValidated,

    "PROJECT_AUXILIARY_PARTITION_DRIFT"
  );

  const invalid = input.streams.find(
    (s) => !s.readable
  );

  const inventory = input.inventory;

  if (
    invalid ||
    !inventory.structurallyEligible ||
    input.live === null
  ) {
    const failure = invalid?.firstFailure;

    const missing =
      !invalid &&
      (
        inventory.missingCount > 0 ||
        inventory.primaryCount === 0 ||
        input.streams.length === 0
      );

    return {
      kind: "STRUCTURAL_FAILURE",

      readClass: invalid
        ? "MALFORMED_STREAM"

        : missing
          ? "MISSING_STREAMS"

          : "DOCUMENT_IDENTITY_CONFLICT",

      manifestReadable: true,

      partition,
      input,

      diagnostic: {
        code: failure?.code ?? (
          invalid
            ? "PRIMARY_DOCUMENT_HEAD_MISSING"

            : missing
              ? "PRIMARY_STREAMS_MISSING"

              : "PRIMARY_STREAM_IDENTITY_CONFLICT"
        ),

        relativePath:
          invalid?.path ?? null,

        line:
          failure?.line ?? null,

        bytes:
          failure?.bytes ?? null,

        lineSha256:
          failure?.lineSha256 ?? null,

        missingCount:
          inventory.missingCount,
      },
    };
  }

  assert(
    input.profile.pcbs.length <= 8 &&
      input.profile.schematics.length <= 8,

    "PROJECT_DOCUMENT_RESOURCE_LIMIT"
  );

  assert(
    input.live.profile.sheets.length > 0 ||
      input.live.profile.pcbs.length > 0,

    "ACTIVE_DOCUMENT_INVENTORY_EMPTY"
  );

  return {
    kind: "DOCUMENTS_READY",

    partition,
    input,
  };
}

export function isSingleActivePair(
  input: DocumentInput
): boolean {
  const live = input.live;

  if (!live) return false;

  const p = live.profile;

  if (
    p.boards.length !== 1 ||
    p.schematics.length !== 1 ||
    p.sheets.length !== 1 ||
    p.pcbs.length !== 1
  ) return false;

  const board = p.boards[0]!;

  return (
    p.schematics[0]!.board === board &&

    p.pcbs[0]!.board === board &&

    p.sheets[0]!.schematicUuid ===
      p.schematics[0]!.uuid &&

    live.boards.orphanBoardUuids.length === 0
  );
}

function explicitlyTruncated(
  envelope: LcedaEnvelope<unknown>
): boolean {
  if (!envelope.ok) return true;

  const payload = envelope.value;

  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) return true;

  const p = payload as Record<string, unknown>;

  const summary =
    p.summary &&
    typeof p.summary === "object" &&
    !Array.isArray(p.summary)

      ? p.summary as Record<string, unknown>

      : null;

  return (
    p.truncated === true ||
    p.hasMore === true ||
    p.problemsTruncated === true ||

    summary?.truncated === true ||
    summary?.hasMore === true ||
    summary?.problemsTruncated === true
  );
}

export function classifyObservedFormat(
  file: string,

  strict: LcedaEnvelope<unknown>,

  lenient: LcedaEnvelope<unknown>
) {
  assert(
    strict.ok && lenient.ok,

    "FORMAT_EDITOR_RESPONSE_FAILED"
  );

  const observation =
    readOnlyFormatDecision(
      strict,

      lenient
    );

  const strictProduct =
    classifyStrictFormatPayload(
      file,

      strict,

      lenient
    );

  const complete =
    observation.strict.complete &&
    observation.lenient.complete &&

    !explicitlyTruncated(strict) &&
    !explicitlyTruncated(lenient);

  const state =
    !complete
      ? "UNMEASURED" as const

      : !observation.eligibleForIsolatedObservation
        ? "REJECTED" as const

        : "OBSERVED" as const;

  return {
    state,

    observation,

    strictProduct,

    autoMutationAllowed: false as const,
  };
}

export async function inspectObservedFormats(
  workspace: ProjectWorkspace,

  adapter: LcedaCliAdapter,

  prepared: PreparedDocuments,

  deadline: number
) {
  const result: Array<
    ReturnType<typeof classifyObservedFormat> & {
      path: string;
      relativePath: string;
      documentUuids: string[];
    }
  > = [];

  function timeout(): number {
    const left = Math.floor(
      deadline - performance.now()
    );

    assert(
      left >= 5000,

      "PROJECT_OBSERVATION_TIMEOUT"
    );

    return Math.min(
      left,

      45_000
    );
  }

  for (const stream of
    prepared.input.streams
  ) {
    const path = stream.path;

    const file = checkedRegular(
      join(
        workspace.workingDirectory,

        ...path.split("/")
      )
    );

    assert(
      within(
        workspace.workingDirectory,

        file
      ),

      "FORMAT_FILE_ESCAPE"
    );

    const args = [
      "format",
      "validate",

      "--file",
      file.replaceAll("\\", "/"),

      "--max-problems",
      "10000",
    ];

    const strict =
      await adapter.execJson<unknown>(
        args,

        timeout()
      );

    const lenient =
      await adapter.execJson<unknown>(
        [
          ...args,

          "--lenient",
          "true",
        ],

        timeout()
      );

    const resultForStream =
      classifyObservedFormat(
        file,

        strict,

        lenient
      );

    const target = /\.esch2$/i.test(path)
      ? "SCH_PAGE"
      : "PCB";

    result.push({
      path,

      relativePath: path,

      documentUuids: [
        ...new Set(
          stream.documentHeads
            .filter(
              (h) => h.docType === target
            )
            .map((h) => h.uuid)
        ),
      ].sort(),

      ...resultForStream,
    });
  }

  assert.deepEqual(
    result.map((v) => v.path),

    prepared.partition.primaryStreams,

    "FORMAT_VALIDATION_SET_MISMATCH"
  );

  assert.deepEqual(
    scanTree(workspace.workingDirectory),

    workspace.baseline,

    "FORMAT_VALIDATION_CHANGED_PROJECT"
  );

  const incomplete = result.some(
    (s) => s.state === "UNMEASURED"
  );

  const rejected = result.some(
    (s) => s.state === "REJECTED"
  );

  const readClass:
    | ObservedReadClass
    | "FORMAT_UNMEASURED"
    | "FORMAT_REJECTED" =

    incomplete
      ? "FORMAT_UNMEASURED"

      : rejected
        ? "FORMAT_REJECTED"

        : result.some(
            (s) =>
              s.observation.readClass ===
                "DANGLING_DIAGNOSTIC"
          )
          ? "DANGLING_DIAGNOSTIC"

          : result.some(
              (s) =>
                s.observation.readClass ===
                  "SCHEMA_ONLY"
            )
            ? "SCHEMA_ONLY"

            : "STRICT";

  return {
    readClass,

    streams: result,

    eligibleForIsolatedObservation:
      !incomplete &&
      !rejected &&
      result.length > 0,

    strictProductCandidate:
      !incomplete &&
      !rejected &&

      result.length > 0 &&

      result.every(
        (s) =>
          s.strictProduct.passed === true &&
          s.strictProduct.mode !== "failed"
      ),
  };
}

export type ObservedFormats =
  Awaited<
    ReturnType<typeof inspectObservedFormats>
  >;

export function eligibleForStrictInspection(
  prepared: PreparedDocuments,

  formats: ObservedFormats
): boolean {
  const input = prepared.input;

  if (
    !formats.strictProductCandidate ||

    !isSingleActivePair(input) ||

    !input.live ||

    input.live.tombstones.length !== 0 ||

    input.profile.provenancePairCount !== 0 ||

    input.profile.displayLabelSpecialCount !== 0 ||

    input.streams.length !== 2
  ) {
    return false;
  }

  return input.streams.every((s) => {
    const type = /\.esch2$/i.test(s.path)
      ? "SCH_PAGE"
      : "PCB";

    return (
      s.readable &&

      s.legacyCodecCompatible &&

      s.deleteDocCount === 0 &&

      s.documentHeads.some(
        (head) => head.docType === type
      )
    );
  });
}

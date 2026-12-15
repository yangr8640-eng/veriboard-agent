import assert from "node:assert/strict";

import {
  lstatSync,
  readFileSync,
} from "node:fs";

import { randomUUID } from "node:crypto";

import { join } from "node:path";

import {
  setTimeout as sleep,
} from "node:timers/promises";

import {
  assertDisjoint,
  assertWritableLocation,
  checkedDirectory,
  checkedRegular,
  copyTree,
  diffTrees,
  samePath,
  scanTree,
  sha256,
  within,

  type TreeManifest,
} from "./tree.ts";

import type {
  SessionScope,
} from "./index.ts";

import type {
  ScopedLcedaAdapter,
  SessionReceipt,
  SessionLifecycleRecord,
} from "./session.ts";

import {
  classifyReadDifference,
} from "./read-policy.ts";

import {
  probeProfile,
} from "./document-input.ts";

import {
  proveEcfgTreeDifference,
} from "./document-proof.ts";

export interface ReadCopyHost {
  root: string;
  originalDirectory: string;
  workingDirectory: string;
  manifestName: string;

  checkSource: SessionScope["checkSource"];
}

export function verifySessionLedger(
  expectedSid: string | null,
  lifecycle: readonly SessionLifecycleRecord[],
  receipts: readonly SessionReceipt[],
  seen: Set<string> = new Set<string>()
): void {
  if (expectedSid === null) {
    assert.equal(
      lifecycle.length,
      0,
      "UNEXPECTED_SESSION_LIFECYCLE"
    );

    assert.equal(
      receipts.length,
      0,
      "UNEXPECTED_SESSION_RECEIPT"
    );

    return;
  }

  assert.equal(
    lifecycle.length,
    1,
    "SESSION_LIFECYCLE_COUNT_MISMATCH"
  );

  assert.equal(
    receipts.length,
    1,
    "SESSION_RECEIPT_COUNT_MISMATCH"
  );

  const life = lifecycle[0]!;
  const receipt = receipts[0]!;

  assert(
    expectedSid.length > 0 &&
      life.sessionId === expectedSid &&
      receipt.sessionId === expectedSid,

    "SESSION_LEDGER_ID_MISMATCH"
  );

  assert(
    !seen.has(expectedSid),
    "SESSION_ID_REUSED"
  );

  assert(
    life.requestedProject === true &&
      life.originVerified === true &&
      life.pathVerified === true &&
      life.callbackEntered === true &&
      life.closeConfirmed === true &&

      (
        (
          life.status === "CLOSED" &&
          life.callbackSucceeded === true
        ) ||
        (
          life.status === "CALLBACK_FAILED_CLOSED" &&
          life.callbackSucceeded === false
        )
      ) &&

      receipt.headless === true &&
      receipt.origin === "cli" &&
      receipt.closed === true &&
      receipt.pathVerified === true,

    "SESSION_CLOSE_OR_OWNERSHIP_UNCONFIRMED"
  );

  seen.add(expectedSid);
}


function identity(directory: string) {
  const stat = lstatSync(
    checkedDirectory(directory),
    { bigint: true }
  );

  assert(
    stat.isDirectory() &&
      !stat.isSymbolicLink() &&
      stat.ino !== 0n,

    "PROBE_DIRECTORY_IDENTITY_UNPROVEN"
  );

  return {
    dev: stat.dev,
    ino: stat.ino,
  };
}

function pinnedManifest(
  directory: string,

  tree: TreeManifest,

  name: string
): Buffer {
  const entry = tree.entries.find(
    (v) => v.path === name
  );

  assert(
    entry?.kind === "file" &&
      entry.bytes > 0 &&
      entry.bytes <= 32 * 1024 * 1024,

    "PROBE_MANIFEST_INVALID"
  );

  const bytes = readFileSync(
    checkedRegular(join(directory, name))
  );

  assert.equal(
    bytes.length,
    entry.bytes,
    "PROBE_MANIFEST_SIZE_DRIFT"
  );

  assert.equal(
    sha256(bytes),
    entry.sha256,
    "PROBE_MANIFEST_HASH_DRIFT"
  );

  return bytes;
}


export function createDisposableRead(
  workspace: ReadCopyHost,
  sourceDirectory: string,

  baseline: TreeManifest
) {
  const directory = assertWritableLocation(
    join(
      workspace.root,
      "read-" + randomUUID()
    )
  );

  assertDisjoint(
    sourceDirectory,
    directory
  );

  assertDisjoint(
    workspace.workingDirectory,
    directory
  );

  assertDisjoint(
    workspace.originalDirectory,
    directory
  );

  assert(
    within(workspace.root, directory) &&
      !samePath(workspace.root, directory),

    "SCRATCH_OUTSIDE_WORKSPACE"
  );

  assert.deepEqual(
    copyTree(
      workspace.workingDirectory,
      directory
    ),
    baseline,
    "SCRATCH_COPY_INVALID"
  );

  const initial = identity(directory);

  const file = checkedRegular(
    join(directory, workspace.manifestName)
  );

  function verifyIdentity(): void {
    assert.deepEqual(
      identity(directory),
      initial,
      "SCRATCH_DIRECTORY_REPLACED"
    );

    assert(
      samePath(
        checkedRegular(file),
        file
      ),

      "SCRATCH_MANIFEST_REPLACED"
    );
  }

  async function inspectAfterClose() {
    verifyIdentity();

    const first = scanTree(directory);

    await sleep(750);

    verifyIdentity();

    const second = scanTree(directory);

    assert.deepEqual(
      second,
      first,

      "SCRATCH_UNSTABLE_AFTER_CLOSE"
    );

    const difference = diffTrees(
      baseline,
      second
    );

    const primaryDisposition =
      classifyReadDifference(
        difference,

        workspace.manifestName,

        () => [
          pinnedManifest(
            workspace.workingDirectory,

            baseline,

            workspace.manifestName
          ),

          pinnedManifest(
            directory,

            second,

            workspace.manifestName
          ),
        ] as const
      );

    const ecfgBackfill =
      primaryDisposition === "FORBIDDEN_CHANGE"

        ? proveEcfgTreeDifference(
            difference,

            probeProfile(
              pinnedManifest(
                workspace.workingDirectory,

                baseline,

                workspace.manifestName
              )
            ),

            (relativePath) => [
              pinnedManifest(
                workspace.workingDirectory,

                baseline,

                relativePath
              ),

              pinnedManifest(
                directory,

                second,

                relativePath
              ),
            ] as const
          )

        : null;

    const disposition = ecfgBackfill
      ? "ECFG_DOCHEAD_TICKET_BACKFILL" as const
      : primaryDisposition;

    const oldEntry = baseline.entries.find(
      (v) => v.path === workspace.manifestName
    );

    const newEntry = second.entries.find(
      (v) => v.path === workspace.manifestName
    );

    assert.deepEqual(
      scanTree(directory),
      second,
      "SCRATCH_CHANGED_DURING_DIAGNOSIS"
    );

    return {
      directoryName:
        directory.split(/[\\/]/).at(-1),

      disposition,

      ecfgBackfill,

      beforeSha256:
        baseline.treeSha256,

      afterSha256:
        second.treeSha256,

      manifestBefore:
        oldEntry?.kind === "file"
          ? {
              bytes: oldEntry.bytes,
              sha256: oldEntry.sha256,
            }
          : null,

      manifestAfter:
        newEntry?.kind === "file"
          ? {
              bytes: newEntry.bytes,
              sha256: newEntry.sha256,
            }
          : null,

      difference,

      retainedForInspection: true,
      renamed: false,
      publicationAttempted: false,
    };
  }

  return {
    directory,
    file,
    verifyIdentity,
    inspectAfterClose,

    scope(
      adapter: ScopedLcedaAdapter,
      sid: string
    ): SessionScope {
      return {
        sid,
        directory,

        manifestPath: file,

        treeSha256: baseline.treeSha256,

        checkSource: workspace.checkSource,

        async assertLive() {
          verifyIdentity();

          await adapter.confirmOwnership(sid);
        },
      };
    },
  };
}


export type ReadCopyEvidence =
  Awaited<
    ReturnType<
      ReturnType<typeof createDisposableRead>[
        "inspectAfterClose"
      ]
    >
  >;

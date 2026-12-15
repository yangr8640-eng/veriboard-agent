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

  type ProjectWorkspace,
  type SessionScope,
  type ScopedLcedaAdapter,
  type TreeManifest,
} from "../../apps/project-workspace/src/index.ts";

import {
  READ_ONLY_BODIES,
} from "./native-documents.ts";

import {
  classifyReadDifference,
} from "./supplement-policy.ts";

import {
  probeProfile,
} from "./native-input.ts";

import {
  proveEcfgTreeDifference,
} from "./probe-compat.ts";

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

export function protectedTrees(
  workspace: ProjectWorkspace,

  baseline: TreeManifest
) {
  const original = checkedDirectory(
    workspace.originalDirectory
  );

  const snapshot = checkedDirectory(
    join(original, "project")
  );

  const manifestPath = checkedRegular(
    join(original, "manifest.json")
  );

  const expectedManifest = Buffer.from(
    JSON.stringify(baseline, null, 2) + "\n",
    "utf8"
  );

  const snapshotIdentity = identity(snapshot);

  const workspaceIdentity = identity(
    workspace.root
  );

  const workingIdentity = identity(
    workspace.workingDirectory
  );

  const originalTree = scanTree(original);

  const checkpoints: Array<{
    stage: string;
    source: string;
    snapshot: string;
    working: string;
    originalDirectory: string;
  }> = [];

  function verify(stage: string): void {
    const source = workspace.checkSource(stage);

    assert.equal(
      workspace.state,
      "READY",
      "UNEXPECTED_WORKSPACE_STATE"
    );

    assert.deepEqual(
      identity(workspace.root),
      workspaceIdentity,
      "PROBE_WORKSPACE_REPLACED"
    );

    assert.deepEqual(
      identity(snapshot),
      snapshotIdentity,
      "PROBE_SNAPSHOT_REPLACED"
    );

    assert.deepEqual(
      identity(workspace.workingDirectory),
      workingIdentity,
      "PROBE_WORKING_REPLACED"
    );

    assert(
      readFileSync(
        checkedRegular(manifestPath)
      ).equals(expectedManifest),

      "BASELINE_MANIFEST_TAMPERED"
    );

    const currentOriginal =
      scanTree(original);

    const currentSnapshot =
      scanTree(snapshot);

    const currentWorking =
      scanTree(workspace.workingDirectory);

    assert.deepEqual(
      currentOriginal,
      originalTree,
      "ORIGINAL_DIRECTORY_CHANGED"
    );

    assert.deepEqual(
      currentSnapshot,
      baseline,
      "ORIGINAL_SNAPSHOT_CHANGED"
    );

    assert.deepEqual(
      currentWorking,
      baseline,
      "PROTECTED_WORKING_CHANGED"
    );

    assert(
      source.identical &&
        source.afterSha256 ===
          baseline.treeSha256,

      "PROBE_SOURCE_CHANGED"
    );

    for (const path of [
      workspace.candidateDirectory,
      workspace.resultDirectory,
    ]) {
      assert(
        !lstatSync(path, {
          throwIfNoEntry: false,
        }),

        "READ_ONLY_PROBE_PUBLISHED_OUTPUT"
      );
    }

    checkpoints.push({
      stage,

      source: source.afterSha256,

      snapshot:
        currentSnapshot.treeSha256,

      working:
        currentWorking.treeSha256,

      originalDirectory:
        currentOriginal.treeSha256,
    });
  }

  return {
    verify,
    snapshot,

    get checkpoints() {
      return structuredClone(checkpoints);
    },
  };
}

export class ProbeCommandGate {
  #formatFile: string | null = null;

  #openFile: string | null = null;

  #sid: string | null = null;

  #authorizedOpenCount = 0;

  get authorizedOpenCount(): number {
    return this.#authorizedOpenCount;
  }

  allowFormat(file: string): void {
    assert(
      this.#sid === null &&
        this.#openFile === null &&
        this.#formatFile === null,

      "PROBE_GATE_BUSY"
    );

    this.#formatFile = checkedRegular(file);
  }

  finishFormat(): void {
    this.#formatFile = null;
  }

  allowOpen(
    workspace: ProjectWorkspace,
    scratch: string
  ): void {
    assert(
      this.#sid === null &&
        this.#openFile === null &&
        this.#formatFile === null,

      "PROBE_GATE_BUSY"
    );

    const directory = checkedDirectory(scratch);

    assert(
      within(workspace.root, directory) &&
        !samePath(workspace.root, directory),

      "PROBE_SCRATCH_OUTSIDE_WORKSPACE"
    );

    for (const protectedPath of [
      workspace.originalDirectory,
      workspace.workingDirectory,
      workspace.candidateDirectory,
      workspace.resultDirectory,
    ]) {
      assertDisjoint(protectedPath, directory);
    }

    this.#openFile = checkedRegular(
      join(directory, workspace.manifestName)
    );
  }

  bindSession(sid: string): void {
    assert(
      this.#sid === null &&
        this.#openFile === null &&
        typeof sid === "string" &&
        sid.length > 0,

      "PROBE_SESSION_BINDING_INVALID"
    );

    this.#sid = sid;
  }

  reset(): void {
    this.#formatFile = null;
    this.#openFile = null;
    this.#sid = null;
  }

  authorize = (
    argv: readonly string[]
  ): boolean => {
    try {
      if (argv[0] === "format") {
        return (
          this.#formatFile !== null &&
          samePath(
            checkedRegular(argv[3]!),
            this.#formatFile
          )
        );
      }

      if (argv[0] === "open") {
        if (
          this.#openFile === null ||
          !samePath(
            checkedRegular(argv[2]!),
            this.#openFile
          )
        ) {
          return false;
        }

        // 每次授权只允许一次实际 open。
        this.#openFile = null;
        this.#authorizedOpenCount++;

        return true;
      }

      if (argv[0] === "invoke") {
        if (
          !this.#sid ||
          argv[2] !== this.#sid
        ) {
          return false;
        }

        const body = readFileSync(
          checkedRegular(argv[4]!),
          "utf8"
        );

        return Object.values(
          READ_ONLY_BODIES
        ).some(
          (approved) => approved === body
        );
      }

      // session close 的归属和活动状态继续由
      // ScopedLcedaAdapter.closeSession 强制检查。
      return true;
    } catch {
      return false;
    }
  };
}

export function createDisposableRead(
  workspace: ProjectWorkspace,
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

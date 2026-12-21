import assert from "node:assert/strict";

import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
} from "node:fs";

import {
  dirname,
  join,
  relative,
} from "node:path";

import {
  setTimeout as sleep,
} from "node:timers/promises";

import { randomUUID } from "node:crypto";

import { REPO_ROOT } from "../../runtime/path-policy.ts";

import {
  absolutePath,
  assertDisjoint,
  assertWritableLocation,
  checkedDirectory,
  checkedRegular,
  copyTree,
  diffTrees,
  resolveProject,
  samePath,
  scanTree,
  sha256,
  within,
  writePrivate,
  type TreeDifference,
  type TreeManifest,
} from "./tree.ts";

import type {
  ScopedLcedaAdapter,
} from "./session.ts";

import {
  createDisposableRead,
  verifySessionLedger,

  type ReadCopyEvidence,
} from "./read-copy.ts";

export * from "./tree.ts";
export * from "./session.ts";
export * from "./format.ts";
export * from "./document-error.ts";
export * from "./applicability.ts";

export type {
  ReadCopyEvidence,
} from "./read-copy.ts";

export type WorkspaceState =
  | "READY"
  | "READING"
  | "WRITING"
  | "CANDIDATE"
  | "VERIFYING"
  | "PUBLISHING"
  | "PUBLISHED"
  | "ROLLED_BACK"
  | "QUARANTINED";

export type WorkspaceRecoveryMethod =
  | "NONE"
  | "READ_ONLY_VERIFIED_UNCHANGED"
  | "SNAPSHOT_RESTORED";

export interface SourceCheckpoint extends TreeDifference {
  stage: string;
}

export interface SessionScope {
  sid: string;
  directory: string;
  manifestPath: string;
  treeSha256: string;
  assertLive: () => Promise<void>;
  checkSource: (stage: string) => SourceCheckpoint;
}

export interface VerificationDecision {
  passed: boolean;
}

export interface WorkspaceTransactionOptions<
  WriteResult,
  VerificationResult extends VerificationDecision,
> {
  adapter: ScopedLcedaAdapter;

  write: (
    scope: SessionScope
  ) => Promise<WriteResult>;

  verify: (
    scope: SessionScope,
    writerResult: WriteResult
  ) => Promise<VerificationResult>;
}

export interface GeneratedProjectOptions<
  WriteResult,
  VerificationResult extends VerificationDecision,
> {
  adapter: ScopedLcedaAdapter;

  generated: {
    sessionId: string;
    manifestPath: string;
    data: WriteResult;
  };

  verify: (
    scope: SessionScope,
    writerResult: WriteResult
  ) => Promise<VerificationResult>;
}

export class SourceChangedError extends Error {
  readonly checkpoint: SourceCheckpoint;

  constructor(checkpoint: SourceCheckpoint) {
    super("ORIGINAL_PROJECT_CHANGED:" + checkpoint.stage);

    this.name = "SourceChangedError";
    this.checkpoint = checkpoint;
  }
}

function errorTree(
  error: unknown,
  seen = new Set<object>()
): unknown[] {
  if (
    error !== null &&
    typeof error === "object"
  ) {
    const object = error as object;

    if (seen.has(object)) {
      return [];
    }

    seen.add(object);
  }

  const values: unknown[] = [error];

  if (error instanceof AggregateError) {
    for (const child of error.errors) {
      values.push(
        ...errorTree(child, seen)
      );
    }
  }

  if (
    error instanceof Error &&
    "cause" in error
  ) {
    values.push(
      ...errorTree(error.cause, seen)
    );
  }

  return values;
}

function safeRecoveryErrorCode(
  error: unknown
): string | null {
  for (const item of errorTree(error)) {
    if (
      item instanceof Error &&
      item.name === "SessionCloseUnconfirmedError"
    ) {
      return "SESSION_CLOSE_UNCONFIRMED";
    }

    if (!(item instanceof Error)) {
      continue;
    }

    if (
      "code" in item &&
      typeof item.code === "string" &&
      /^[A-Z][A-Z0-9_]{1,80}$/.test(item.code)
    ) {
      return item.code;
    }

    const prefix =
      /^([A-Z][A-Z0-9_]{2,95})(?:\b|:)/
        .exec(item.message)
        ?.[1];

    if (prefix) {
      return prefix;
    }
  }

  return null;
}

function lifecycleUncertain(
  error: unknown
): boolean {
  return errorTree(error).some((item) => {
    if (!(item instanceof Error)) {
      return false;
    }

    return (
      item.name ===
        "SessionCloseUnconfirmedError" ||
      /SESSION_CLOSE_UNCONFIRMED|SESSION_ID_REUSED|AUTO_ROUTE_CANCEL_UNCONFIRMED|AUTO_ROUTE_START_UNCONFIRMED|AUTO_ROUTE_NO_JOB_ID|CLI timed out/
        .test(item.message)
    );
  });
}

function frozenCopy<T>(value: T): T {
  const copy = structuredClone(value);

  function freeze(x: unknown): void {
    if (x !== null && typeof x === "object") {
      for (const child of Object.values(x)) {
        freeze(child);
      }

      Object.freeze(x);
    }
  }

  freeze(copy);
  return copy;
}

const WINDOWS_RENAME_BACKOFF_MS = Object.freeze([
  25,
  50,
  100,
  200,
  400,
  800,
]);

const WINDOWS_RECOVERY_BACKOFF_MS = Object.freeze([
  ...WINDOWS_RENAME_BACKOFF_MS,

  1_000,
  1_500,
  2_000,
  2_000,
]);

export type RenameRetryProfile =
  | "standard"
  | "recovery";

export type WorkspaceRecoveryOutcome =
  | "NONE"
  | "READ_ONLY_VERIFIED_UNCHANGED"
  | "SNAPSHOT_RESTORED"
  | "ROLLBACK_SKIPPED_SESSION_UNCONFIRMED"
  | "ROLLBACK_SKIPPED_ORIGINAL_CHANGED"
  | "ROLLBACK_FAILED"
  | "RESULT_RETRACTION_FAILED"
  | "QUARANTINED";

export type WorkspaceRecoveryAction =
  | "NONE"
  | "PRESERVE_WORKING_NO_DELETE"
  | "PRESERVE_RESULT_NO_DELETE";

export interface RenameRecoveryEvidence {
  operation:
    | "WORKING_QUARANTINE"
    | "PUBLICATION_COMMIT"
    | "RESULT_RETRACTION";

  profile: RenameRetryProfile;

  fromRelativePath: string;
  toRelativePath: string;

  attempts: number;
  retryableErrorCodes: string[];
  totalWaitMs: number;
  finalErrorCode: string | null;
  succeeded: boolean;
}

export interface WorkspaceRecoveryDiagnostics {
  schemaVersion: "workspace-recovery-v1";

  outcome: WorkspaceRecoveryOutcome;
  uncertain: boolean;

  rollbackAttempted: boolean;
  rollbackCompleted: boolean;

  rollbackSkippedReason:
    | "SESSION_UNCONFIRMED"
    | "ORIGINAL_CHANGED"
    | "QUARANTINED"
    | null;

  safeNextAction: WorkspaceRecoveryAction;

  rename: RenameRecoveryEvidence[];

  working: {
    preserved: boolean;
    quarantined: boolean;
    restored: boolean;
    quarantineRelativePath: string | null;
  };

  result: {
    publicationCount: number;
    present: boolean;
    retractionAttempted: boolean;
    retracted: boolean;
    quarantineRelativePath: string | null;
  };

  sessions: {
    openedHeadlessSessions: number;
    confirmedClosedSessions: number;
    unconfirmedSessions: number;
    autoRouteCancellationUnconfirmed: boolean;
  };

  source: {
    lastCheckpointStage: string | null;
    confirmedUnchanged: boolean | null;
    originalChangedBytes: number | null;
  };
}

export interface WorkspaceTestHooks {
  renameDirectory?: (
    from: string,
    to: string
  ) => void;

  waitForRenameRetry?: (
    ms: number
  ) => Promise<void>;

  windowsForRenameRetry?: boolean;

  afterPublication?: () => void;
}

const RETRYABLE_RENAME_CODES = new Set([
  "EPERM",
  "EBUSY",
  "EACCES",
]);

interface DirectoryIdentity {
  dev: bigint;
  ino: bigint;
}

function directoryIdentity(
  path: string
): DirectoryIdentity {
  const directory = checkedDirectory(path);

  const stat = lstatSync(directory, {
    bigint: true,
  });

  assert(
    stat.isDirectory() &&
      !stat.isSymbolicLink(),
    "RENAME_DIRECTORY_IDENTITY_INVALID"
  );

  return {
    dev: stat.dev,
    ino: stat.ino,
  };
}

function isRetryableRenameError(
  error: unknown
): boolean {
  if (
    !(error instanceof Error) ||
    !("code" in error) ||
    typeof error.code !== "string" ||
    !RETRYABLE_RENAME_CODES.has(error.code)
  ) {
    return false;
  }

  if (
    "syscall" in error &&
    error.syscall !== "rename"
  ) {
    return false;
  }

  return true;
}

/**
 * One initial attempt plus at most six Windows retries.
 *
 * preflight runs outside the retryable exception block.
 * Any invariant failure terminates immediately.
 *
 * Optional platform/wait arguments support deterministic tests.
 */
export async function retryDirectoryRename(
  preflight: (attempt: number) => void,

  renameOnce: () => void,

  windows = process.platform === "win32",

  wait: (ms: number) => Promise<void> =
    (ms) => sleep(ms),

  profile: RenameRetryProfile = "standard"
): Promise<void> {
  assert(
    profile === "standard" ||
      profile === "recovery",

    "INVALID_RENAME_RETRY_PROFILE"
  );

  const schedule = profile === "recovery"
    ? WINDOWS_RECOVERY_BACKOFF_MS
    : WINDOWS_RENAME_BACKOFF_MS;

  for (let attempt = 0; ; attempt++) {
    // 不变量失败不可重试。
    preflight(attempt);

    try {
      renameOnce();
      return;
    } catch (error) {
      const delay = schedule[attempt];

      if (
        !windows ||
        delay === undefined ||
        !isRetryableRenameError(error)
      ) {
        throw error;
      }

      await wait(delay);
    }
  }
}

export function createWorkspace(
  input: string,
  requestedOutput = join(
    REPO_ROOT,
    ".cache",
    "p0-2",
    "workspaces"
  ),
  testHooks: WorkspaceTestHooks = {}
) {
  const source = resolveProject(input);
  const output = assertWritableLocation(requestedOutput);

  // 必须在任何 mkdir 之前完成源目录重叠判定。
  assertDisjoint(source.directory, output);

  const baseline = scanTree(source.directory);

  const manifests = baseline.entries.filter(
    (e) => e.kind === "file" && /\.eprj3$/i.test(e.path)
  );

  assert(
    manifests.length === 1 &&
      manifests[0]!.path === source.manifestName,
    "NESTED_OR_AMBIGUOUS_PROJECT"
  );

  const base = checkedDirectory(output, true);

  assertDisjoint(source.directory, base);

  const root = checkedDirectory(
    mkdtempSync(join(base, "run-"))
  );

  assert(
    within(base, root) &&
      !samePath(base, root),
    "WORKSPACE_ALLOCATION_FAILED"
  );

  const original = join(root, "original");
  const snapshot = join(original, "project");
  const baselineFile = join(original, "manifest.json");

  const working = join(root, "working");
  const candidate = join(root, "candidate");
  const result = join(root, "result");

  mkdirSync(original, { mode: 0o700 });

  assert.deepEqual(
    copyTree(source.directory, snapshot, true),
    baseline,
    "ORIGINAL_SNAPSHOT_MISMATCH"
  );

  const manifestBytes = JSON.stringify(baseline, null, 2) + "\n";

  writePrivate(baselineFile, manifestBytes);
  chmodSync(baselineFile, 0o400);

  const manifestDigest = sha256(manifestBytes);

  assert.deepEqual(
    copyTree(snapshot, working),
    baseline,
    "INITIAL_WORKING_COPY_MISMATCH"
  );

  let state: WorkspaceState = "READY";
  let uncertain = false;

  let recoveryMethod: WorkspaceRecoveryMethod = "NONE";

  let confirmedFailedReadSid: string | null = null;

  let publicationCount = 0;

  const recoveryDiagnostics:
    WorkspaceRecoveryDiagnostics = {
      schemaVersion: "workspace-recovery-v1",

      outcome: "NONE",
      uncertain: false,

      rollbackAttempted: false,
      rollbackCompleted: false,

      rollbackSkippedReason: null,

      safeNextAction: "NONE",

      rename: [],

      working: {
        preserved: false,
        quarantined: false,
        restored: false,
        quarantineRelativePath: null,
      },

      result: {
        publicationCount: 0,
        present: false,
        retractionAttempted: false,
        retracted: false,
        quarantineRelativePath: null,
      },

      sessions: {
        openedHeadlessSessions: 0,
        confirmedClosedSessions: 0,
        unconfirmedSessions: 0,
        autoRouteCancellationUnconfirmed: false,
      },

      source: {
        lastCheckpointStage: null,
        confirmedUnchanged: null,
        originalChangedBytes: null,
      },
    };

  function workspaceRelativePath(
    path: string
  ): string {
    const value = relative(root, path)
      .replaceAll("\\", "/");

    assert(
      value.length > 0 &&
        value !== ".." &&
        !value.startsWith("../") &&
        !value.startsWith("..\/"),

      "RECOVERY_PATH_OUTSIDE_WORKSPACE"
    );

    return value;
  }

  function refreshResultPresence(): void {
    recoveryDiagnostics.result.present =
      Boolean(
        lstatSync(
          result,
          { throwIfNoEntry: false }
        )
      );

    recoveryDiagnostics.result
      .publicationCount = publicationCount;
  }

  function syncSessionEvidence(
    adapter: ScopedLcedaAdapter
  ): void {
    const lifecycle = adapter.lifecycle;

    recoveryDiagnostics.sessions = {
      openedHeadlessSessions:
        lifecycle.length,

      confirmedClosedSessions:
        lifecycle.filter(
          (record) => record.closeConfirmed
        ).length,

      unconfirmedSessions:
        lifecycle.filter(
          (record) => !record.closeConfirmed
        ).length,

      autoRouteCancellationUnconfirmed:
        lifecycle.some(
          (record) =>
            record.errorCode ===
              "AUTO_ROUTE_CANCEL_UNCONFIRMED" ||
            record.errorCode ===
              "AUTO_ROUTE_START_UNCONFIRMED" ||
            record.errorCode ===
              "AUTO_ROUTE_NO_JOB_ID"
        ),
    };

    recoveryDiagnostics.uncertain =
      uncertain;
  }

  function resetRecoveryDiagnostics(): void {
    publicationCount = 0;

    recoveryDiagnostics.outcome = "NONE";
    recoveryDiagnostics.uncertain = false;

    recoveryDiagnostics.rollbackAttempted = false;
    recoveryDiagnostics.rollbackCompleted = false;
    recoveryDiagnostics.rollbackSkippedReason = null;
    recoveryDiagnostics.safeNextAction =
      "NONE";

    recoveryDiagnostics.rename.splice(
      0,
      recoveryDiagnostics.rename.length
    );

    recoveryDiagnostics.working = {
      preserved: false,
      quarantined: false,
      restored: false,
      quarantineRelativePath: null,
    };

    recoveryDiagnostics.result = {
      publicationCount: 0,
      present: false,
      retractionAttempted: false,
      retracted: false,
      quarantineRelativePath: null,
    };

    recoveryDiagnostics.sessions = {
      openedHeadlessSessions: 0,
      confirmedClosedSessions: 0,
      unconfirmedSessions: 0,
      autoRouteCancellationUnconfirmed: false,
    };

    recoveryDiagnostics.source = {
      lastCheckpointStage: null,
      confirmedUnchanged: null,
      originalChangedBytes: null,
    };
  }

  refreshResultPresence();

  const initialWorkingIdentity =
    directoryIdentity(working);

  const checkpoints: SourceCheckpoint[] = [];

  function assertBaseline(): void {
    checkedDirectory(root);

    assert.equal(
      sha256(readFileSync(checkedRegular(baselineFile))),
      manifestDigest,
      "BASELINE_MANIFEST_TAMPERED"
    );

    assert.deepEqual(
      scanTree(snapshot),
      baseline,
      "BASELINE_COPY_TAMPERED"
    );
  }

  function checkSource(stage: string): SourceCheckpoint {
    const current = scanTree(source.directory);

    const checkpoint: SourceCheckpoint = {
      stage,
      ...diffTrees(baseline, current),
    };

    checkpoints.push(checkpoint);

    recoveryDiagnostics.source = {
      lastCheckpointStage: stage,
      confirmedUnchanged:
        checkpoint.identical,
      originalChangedBytes:
        checkpoint.identical
          ? 0
          : checkpoint.changedBytes,
    };

    if (!checkpoint.identical) {
      throw new SourceChangedError(checkpoint);
    }

    return structuredClone(checkpoint);
  }

  function guard(stage: string): void {
    checkSource(stage);
    assertBaseline();
  }

  guard("WORKSPACE_READY");

  function ownedDirectory(path: string): string {
    const verified = checkedDirectory(path);

    assert(
      within(root, verified) &&
        !samePath(root, verified),
      "DIRECTORY_NOT_WORKSPACE_OWNED"
    );

    assertDisjoint(source.directory, verified);

    return verified;
  }

  function requireAbsent(path: string): void {
    assert(
      !lstatSync(path, { throwIfNoEntry: false }),
      "OUTPUT_ALREADY_EXISTS"
    );
  }

  const workspaceIdentity = directoryIdentity(root);

  const snapshotIdentity =
    directoryIdentity(snapshot);

  const originalIdentity =
    directoryIdentity(original);

  const originalBaseline =
    scanTree(original);

  let lastReadCopy:
    | ReadCopyEvidence
    | null = null;

  const protectedCheckpoints: Array<{
    stage: string;
    source: string;
    snapshot: string;
    working: string;
    originalDirectory: string;
  }> = [];

  function checkProtected(
    stage: string
  ): void {
    const sourceEvidence = checkSource(stage);

    assert.deepEqual(
      directoryIdentity(root),

      workspaceIdentity,

      "WORKSPACE_ROOT_IDENTITY_CHANGED"
    );

    assert.deepEqual(
      directoryIdentity(original),

      originalIdentity,

      "ORIGINAL_DIRECTORY_IDENTITY_CHANGED"
    );

    assert.deepEqual(
      directoryIdentity(snapshot),

      snapshotIdentity,

      "SNAPSHOT_DIRECTORY_IDENTITY_CHANGED"
    );

    assert.deepEqual(
      directoryIdentity(working),

      initialWorkingIdentity,

      "PROTECTED_WORKING_IDENTITY_CHANGED"
    );

    assert.equal(
      sha256(
        readFileSync(
          checkedRegular(baselineFile)
        )
      ),

      manifestDigest,

      "BASELINE_MANIFEST_TAMPERED"
    );

    const originalNow = scanTree(original);
    const snapshotNow = scanTree(snapshot);
    const workingNow = scanTree(working);

    assert.deepEqual(
      originalNow,

      originalBaseline,

      "ORIGINAL_DIRECTORY_CHANGED"
    );

    assert.deepEqual(
      snapshotNow,

      baseline,

      "ORIGINAL_SNAPSHOT_CHANGED"
    );

    assert.deepEqual(
      workingNow,

      baseline,

      "PROTECTED_WORKING_CHANGED"
    );

    requireAbsent(candidate);
    requireAbsent(result);

    protectedCheckpoints.push({
      stage,

      source:
        sourceEvidence.afterSha256,

      snapshot:
        snapshotNow.treeSha256,

      working:
        workingNow.treeSha256,

      originalDirectory:
        originalNow.treeSha256,
    });
  }

  async function readDisposable<T>(
    adapter: ScopedLcedaAdapter,

    reader: (
      scope: SessionScope
    ) => Promise<T>
  ): Promise<{
    data: T;

    scratch: ReadCopyEvidence;
  }> {
    assert.equal(
      state,
      "READY",

      "WORKSPACE_NOT_READY"
    );

    assert(
      !uncertain,

      "WORKSPACE_SESSION_UNCONFIRMED"
    );

    resetRecoveryDiagnostics();

    lastReadCopy = null;
    recoveryMethod = "NONE";
    confirmedFailedReadSid = null;

    state = "READING";

    const lifeStart =
      adapter.lifecycle.length;

    const receiptStart =
      adapter.receipts.length;

    let callbackStarted = false;

    let ledgerConfirmed = false;

    let scratchChecked = false;

    try {
      checkProtected(
        "DISPOSABLE_READ_BEGIN"
      );

      const draft = createDisposableRead(
        {
          root,

          originalDirectory: original,

          workingDirectory: working,

          manifestName:
            source.manifestName,

          checkSource,
        },

        source.directory,

        baseline
      );

      const directory = ownedDirectory(
        draft.directory
      );

      for (const protectedPath of [
        original,
        working,
        candidate,
        result,
      ]) {
        assertDisjoint(
          directory,

          protectedPath
        );
      }

      assert(
        samePath(
          dirname(directory),

          root
        ),

        "DISPOSABLE_DIRECTORY_NOT_DIRECT_CHILD"
      );

      draft.verifyIdentity();

      assert.deepEqual(
        scanTree(directory),

        baseline,

        "DISPOSABLE_PREOPEN_CHANGED"
      );

      checkProtected(
        "DISPOSABLE_BEFORE_OPEN"
      );

      uncertain = true;

      const outcome =
        await adapter.withHeadlessSession(
          async (sid) => {
            callbackStarted = true;

            try {
              const scope = draft.scope(
                adapter,

                sid
              );

              await scope.assertLive();

              checkProtected(
                "DISPOSABLE_SESSION_OWNED"
              );

              const data = await reader(scope);

              await scope.assertLive();

              checkProtected(
                "DISPOSABLE_READER_COMPLETE"
              );

              return {
                ok: true as const,

                sid,
                data,
              };
            } catch (error) {
              adapter.noteCallbackFailure(
                sid,

                error
              );

              return {
                ok: false as const,

                sid,
                error,
              };
            }
          },

          {
            path: draft.file,
          }
        );

      const lifecycle =
        adapter.lifecycle.slice(lifeStart);

      const receipts =
        adapter.receipts.slice(receiptStart);

      verifySessionLedger(
        outcome.sid,

        lifecycle,

        receipts
      );

      assert.equal(
        lifecycle[0]!.callbackSucceeded,

        outcome.ok,

        "DISPOSABLE_CALLBACK_LEDGER_MISMATCH"
      );

      ledgerConfirmed = true;
      uncertain = false;

      const scratch =
        await draft.inspectAfterClose();

      lastReadCopy = frozenCopy(scratch);

      assert(
        scratch.disposition === "IDENTICAL" ||

        scratch.disposition ===
          "MANIFEST_WHITESPACE_ONLY" ||

        (
          scratch.disposition ===
            "ECFG_DOCHEAD_TICKET_BACKFILL" &&

          scratch.ecfgBackfill
            ?.remainingBytesIdentical === true
        ),

        "DISPOSABLE_FORBIDDEN_CHANGE"
      );

      scratchChecked = true;

      checkProtected(
        "DISPOSABLE_AFTER_CLOSE"
      );

      if (!outcome.ok) {
        throw outcome.error;
      }

      state = "READY";

      return {
        data: outcome.data,

        scratch: frozenCopy(scratch),
      };
    } catch (error) {
      const failures: unknown[] = [error];

      if (lifecycleUncertain(error)) {
        uncertain = true;
      }

      syncSessionEvidence(adapter);

      let protectedVerified = false;

      try {
        checkProtected(
          "DISPOSABLE_FAILURE_FINAL"
        );

        protectedVerified = true;
      } catch (secondary) {
        failures.push(secondary);
      }

      if (
        callbackStarted &&
        ledgerConfirmed &&
        scratchChecked &&
        protectedVerified &&
        !uncertain
      ) {
        recoveryMethod =
          "READ_ONLY_VERIFIED_UNCHANGED";

        recoveryDiagnostics.outcome =
          "READ_ONLY_VERIFIED_UNCHANGED";

        recoveryDiagnostics.rollbackCompleted =
          true;

        recoveryDiagnostics.working.preserved =
          true;

        recoveryDiagnostics.working.restored =
          true;

        state = "ROLLED_BACK";
      } else {
        state = "QUARANTINED";

        recoveryDiagnostics.outcome =
          uncertain
            ? "ROLLBACK_SKIPPED_SESSION_UNCONFIRMED"
            : "QUARANTINED";

        recoveryDiagnostics.rollbackSkippedReason =
          uncertain
            ? "SESSION_UNCONFIRMED"
            : "QUARANTINED";

        recoveryDiagnostics.working.preserved =
          true;
      }

      syncSessionEvidence(adapter);
      refreshResultPresence();

      // 一次性读取目录始终原地保留。
      // 禁止在关闭不确定时移动任何目录。
      // 不触发写事务使用的 working 快照恢复。
      if (failures.length > 1) {
        throw new AggregateError(
          failures,

          "DISPOSABLE_READ_INVARIANT_FAILURE"
        );
      }

      throw error;
    }
  }

  async function renameOwnedDirectory(
    from: string,
    to: string,

    beforeAttempt: (attempt: number) => void,

    expectedIdentity?: DirectoryIdentity,

    profile: RenameRetryProfile = "standard",

    operation:
      RenameRecoveryEvidence["operation"] =
        "WORKING_QUARANTINE"
  ): Promise<DirectoryIdentity> {
    const src = assertWritableLocation(from);
    const dst = assertWritableLocation(to);

    assert(
      samePath(dirname(src), root) &&
        samePath(dirname(dst), root) &&
        !samePath(src, dst),
      "RENAME_REQUIRES_DISTINCT_WORKSPACE_SIBLINGS"
    );

    assertDisjoint(source.directory, src);
    assertDisjoint(source.directory, dst);

    assert(
      !samePath(src, original) &&
        !samePath(dst, original) &&
        !samePath(src, candidate) &&
        !samePath(dst, candidate),
      "PROTECTED_WORKSPACE_DIRECTORY"
    );

    const pinned =
      expectedIdentity ??
      directoryIdentity(ownedDirectory(src));

    const evidence: RenameRecoveryEvidence = {
      operation,
      profile,

      fromRelativePath:
        workspaceRelativePath(src),

      toRelativePath:
        workspaceRelativePath(dst),

      attempts: 0,
      retryableErrorCodes: [],
      totalWaitMs: 0,
      finalErrorCode: null,
      succeeded: false,
    };

    recoveryDiagnostics.rename.push(
      evidence
    );

    function validateMove(): void {
      assert.deepEqual(
        directoryIdentity(root),
        workspaceIdentity,
        "WORKSPACE_ROOT_IDENTITY_CHANGED"
      );

      const current = ownedDirectory(src);

      assert(
        samePath(current, src),
        "RENAME_SOURCE_ALIAS"
      );

      assert.deepEqual(
        directoryIdentity(current),
        pinned,
        "RENAME_SOURCE_IDENTITY_CHANGED"
      );

      requireAbsent(dst);
    }

    try {
      await retryDirectoryRename(
        (attempt) => {
          validateMove();

          beforeAttempt(attempt);

          validateMove();
        },

        () => {
          evidence.attempts++;

          try {
            if (testHooks.renameDirectory) {
              testHooks.renameDirectory(
                src,
                dst
              );
            } else {
              renameSync(src, dst);
            }

            evidence.finalErrorCode = null;
          } catch (error) {
            const code =
              safeRecoveryErrorCode(error);

            if (
              code &&
              isRetryableRenameError(error)
            ) {
              evidence.retryableErrorCodes.push(
                code
              );
            }

            evidence.finalErrorCode = code;
            throw error;
          }
        },

        testHooks.windowsForRenameRetry ??
          process.platform === "win32",

        async (ms) => {
          evidence.totalWaitMs += ms;

          if (testHooks.waitForRenameRetry) {
            await testHooks.waitForRenameRetry(ms);
            return;
          }

          await sleep(ms);
        },

        profile
      );

      evidence.succeeded = true;
      evidence.finalErrorCode = null;

      return pinned;
    } catch (error) {
      evidence.finalErrorCode =
        safeRecoveryErrorCode(error);

      if (
        operation === "WORKING_QUARANTINE" &&
        lstatSync(
          working,
          { throwIfNoEntry: false }
        )
      ) {
        recoveryDiagnostics.working.preserved =
          true;

        recoveryDiagnostics.safeNextAction =
          "PRESERVE_WORKING_NO_DELETE";
      }

      if (
        operation === "RESULT_RETRACTION" &&
        lstatSync(
          result,
          { throwIfNoEntry: false }
        )
      ) {
        recoveryDiagnostics.safeNextAction =
          "PRESERVE_RESULT_NO_DELETE";
      }

      throw error;
    }
  }

  async function useSession<T>(
    adapter: ScopedLcedaAdapter,
    directory: string,
    expected: TreeManifest,
    fn: (scope: SessionScope) => Promise<T>
  ): Promise<{ sid: string; data: T }> {
    const dir = ownedDirectory(directory);

    assert(
      samePath(dir, working) ||
        samePath(dir, candidate),
      "UNAUTHORIZED_SESSION_DIRECTORY"
    );

    assert.deepEqual(
      scanTree(dir),
      expected,
      "PREOPEN_COPY_CHANGED"
    );

    const file = checkedRegular(
      join(dir, source.manifestName)
    );

    uncertain = true;

    const outcome = await adapter.withHeadlessSession(
      async (sid) => {
        try {
          await adapter.confirmOwnership(sid);

          const data = await fn({
            sid,
            directory: dir,
            manifestPath: file,
            treeSha256: expected.treeSha256,

            async assertLive() {
              await adapter.confirmOwnership(sid);
            },

            checkSource,
          });

          await adapter.confirmOwnership(sid);

          return {
            ok: true as const,
            sid,
            data,
          };
        } catch (error) {
          adapter.noteCallbackFailure(sid, error);

          return {
            ok: false as const,
            sid,
            error,
          };
        }
      },
      { path: file }
    );

    // withHeadlessSession 已完成非空 closed 状态确认。
    uncertain = false;

    if (!outcome.ok) {
      if (lifecycleUncertain(outcome.error)) {
        uncertain = true;
      }

      if (
        !uncertain &&
        state === "READING" &&
        samePath(dir, working)
      ) {
        const receipt = adapter.receipts?.filter(
          (r) => r.sessionId === outcome.sid
        );

        const lifecycle = adapter.lifecycle?.filter(
          (r) => r.sessionId === outcome.sid
        );

        if (
          receipt?.length === 1 &&
          receipt[0]!.closed === true &&
          receipt[0]!.headless === true &&
          receipt[0]!.origin === "cli" &&
          receipt[0]!.pathVerified === true &&

          lifecycle?.length === 1 &&
          lifecycle[0]!.status === "CALLBACK_FAILED_CLOSED" &&
          lifecycle[0]!.closeConfirmed === true &&
          lifecycle[0]!.originVerified === true &&
          lifecycle[0]!.pathVerified === true &&
          lifecycle[0]!.callbackEntered === true &&
          lifecycle[0]!.callbackSucceeded === false
        ) {
          confirmedFailedReadSid = outcome.sid;
        }
      }

      throw outcome.error;
    }

    return {
      sid: outcome.sid,
      data: outcome.data,
    };
  }

  async function rollback(): Promise<void> {
    recoveryDiagnostics.rollbackAttempted = true;
    recoveryDiagnostics.rollbackCompleted = false;
    recoveryDiagnostics.rollbackSkippedReason = null;

    assert(
      !uncertain,
      "ROLLBACK_SESSION_UNCONFIRMED"
    );

    assertBaseline();

    assert.deepEqual(
      directoryIdentity(root),
      workspaceIdentity,
      "WORKSPACE_ROOT_IDENTITY_CHANGED"
    );

    const dir = ownedDirectory(working);

    assert(
      samePath(dir, working),
      "ROLLBACK_DIRECTORY_MISMATCH"
    );

    const pinnedWorking = directoryIdentity(dir);

    assert.deepEqual(
      pinnedWorking,
      initialWorkingIdentity,
      "ROLLBACK_WORKING_IDENTITY_CHANGED"
    );

    /**
     * 只读回调失败且已确认会话关闭。
     * 仅当工作树、原始快照、源工程全部一致时
     * 允许省略隔离改名及文件重建。
     */
    if (
      state === "READING" &&
      confirmedFailedReadSid !== null
    ) {
      guard("READ_FAILURE_RECOVERY_BEGIN");

      const current = scanTree(dir);

      if (diffTrees(baseline, current).identical) {
        assert.deepEqual(
          current,
          baseline,
          "READ_FAILURE_TREE_MISMATCH"
        );

        assert.deepEqual(
          directoryIdentity(ownedDirectory(working)),
          initialWorkingIdentity,
          "READ_FAILURE_WORKING_IDENTITY_CHANGED"
        );

        assert.deepEqual(
          directoryIdentity(root),
          workspaceIdentity,
          "WORKSPACE_ROOT_IDENTITY_CHANGED"
        );

        guard("READ_FAILURE_RECOVERY_VERIFIED");

        assert.deepEqual(
          scanTree(working),
          baseline,
          "READ_FAILURE_FINAL_TREE_CHANGED"
        );

        assert(
          !uncertain,
          "ROLLBACK_SESSION_UNCONFIRMED"
        );

        recoveryMethod =
          "READ_ONLY_VERIFIED_UNCHANGED";

        recoveryDiagnostics.outcome =
          "READ_ONLY_VERIFIED_UNCHANGED";

        recoveryDiagnostics.rollbackCompleted =
          true;

        recoveryDiagnostics.working.preserved =
          true;

        recoveryDiagnostics.working.restored =
          true;

        state = "ROLLED_BACK";
        return;
      }
    }

    const target = join(
      root,
      "quarantine-" + randomUUID()
    );

    assertWritableLocation(target);

    assert(
      within(root, target) &&
        !within(source.directory, target),

      "QUARANTINE_PATH_INVALID"
    );

    requireAbsent(target);

    recoveryDiagnostics.working
      .quarantineRelativePath =
        workspaceRelativePath(target);

    const moved = await renameOwnedDirectory(
      dir,
      target,

      () => {
        assert(
          !uncertain,
          "ROLLBACK_SESSION_UNCONFIRMED"
        );

        assertBaseline();
      },

      pinnedWorking,

      "recovery",

      "WORKING_QUARANTINE"
    );

    assert.deepEqual(
      directoryIdentity(ownedDirectory(target)),
      moved,
      "QUARANTINE_DIRECTORY_IDENTITY_CHANGED"
    );

    recoveryDiagnostics.working.quarantined =
      true;

    recoveryDiagnostics.working.preserved =
      true;

    assertBaseline();

    requireAbsent(working);

    assert.deepEqual(
      copyTree(snapshot, working),
      baseline,

      "ROLLBACK_CONTENT_MISMATCH"
    );

    assert.deepEqual(
      scanTree(working),
      baseline,

      "ROLLBACK_READBACK_MISMATCH"
    );

    recoveryMethod = "SNAPSHOT_RESTORED";

    recoveryDiagnostics.outcome =
      "SNAPSHOT_RESTORED";

    recoveryDiagnostics.rollbackCompleted =
      true;

    recoveryDiagnostics.working.restored =
      true;

    state = "ROLLED_BACK";
  }

  async function fail(
    error: unknown,
    adapter?: ScopedLcedaAdapter
  ): Promise<never> {
    const errors: unknown[] = [error];

    if (lifecycleUncertain(error)) {
      uncertain = true;
    }

    if (adapter) {
      syncSessionEvidence(adapter);
    }

    recoveryDiagnostics.uncertain =
      uncertain;

    const sourceChanged =
      recoveryDiagnostics.source
        .confirmedUnchanged === false ||
      checkpoints.some(
        (checkpoint) => !checkpoint.identical
      );

    try {
      if (
        uncertain ||
        state === "QUARANTINED"
      ) {
        state = "QUARANTINED";

        if (
          recoveryDiagnostics.outcome ===
            "NONE"
        ) {
          if (sourceChanged) {
            recoveryDiagnostics.outcome =
              "ROLLBACK_SKIPPED_ORIGINAL_CHANGED";

            recoveryDiagnostics.rollbackSkippedReason =
              "ORIGINAL_CHANGED";
          } else if (uncertain) {
            recoveryDiagnostics.outcome =
              "ROLLBACK_SKIPPED_SESSION_UNCONFIRMED";

            recoveryDiagnostics.rollbackSkippedReason =
              "SESSION_UNCONFIRMED";
          } else {
            recoveryDiagnostics.outcome =
              "QUARANTINED";

            recoveryDiagnostics.rollbackSkippedReason =
              "QUARANTINED";
          }
        }
      } else {
        await rollback();
      }
    } catch (cleanupError) {
      state = "QUARANTINED";

      if (
        recoveryDiagnostics.source
          .confirmedUnchanged === false ||
        checkpoints.some(
          (checkpoint) => !checkpoint.identical
        )
      ) {
        recoveryDiagnostics.outcome =
          "ROLLBACK_SKIPPED_ORIGINAL_CHANGED";

        recoveryDiagnostics.rollbackSkippedReason =
          "ORIGINAL_CHANGED";
      } else if (uncertain) {
        recoveryDiagnostics.outcome =
          "ROLLBACK_SKIPPED_SESSION_UNCONFIRMED";

        recoveryDiagnostics.rollbackSkippedReason =
          "SESSION_UNCONFIRMED";
      } else if (
        recoveryDiagnostics.result
          .retractionAttempted &&
        !recoveryDiagnostics.result.retracted
      ) {
        recoveryDiagnostics.outcome =
          "RESULT_RETRACTION_FAILED";
      } else {
        recoveryDiagnostics.outcome =
          "ROLLBACK_FAILED";

        if (
          lstatSync(
            working,
            { throwIfNoEntry: false }
          )
        ) {
          recoveryDiagnostics.working.preserved =
            true;

          recoveryDiagnostics.safeNextAction =
            "PRESERVE_WORKING_NO_DELETE";
        }
      }

      errors.push(cleanupError);
    }

    try {
      guard("FAILURE_FINAL");
    } catch (sourceError) {
      state = "QUARANTINED";

      recoveryDiagnostics.outcome =
        "ROLLBACK_SKIPPED_ORIGINAL_CHANGED";

      recoveryDiagnostics.rollbackSkippedReason =
        "ORIGINAL_CHANGED";

      errors.push(sourceError);
    }

    if (adapter) {
      syncSessionEvidence(adapter);
    }

    recoveryDiagnostics.uncertain =
      uncertain;

    refreshResultPresence();

    if (errors.length === 1) {
      throw error;
    }

    throw new AggregateError(
      errors,
      "WORKSPACE_FAILURE_WITH_INVARIANT_VIOLATIONS"
    );
  }

  async function read<T>(
    adapter: ScopedLcedaAdapter,
    reader: (scope: SessionScope) => Promise<T>
  ): Promise<T> {
    assert.equal(state, "READY", "WORKSPACE_NOT_READY");

    resetRecoveryDiagnostics();

    confirmedFailedReadSid = null;
    recoveryMethod = "NONE";

    state = "READING";

    try {
      guard("BEFORE_READ");

      const result = await useSession(
        adapter,
        working,
        baseline,
        reader
      );

      assert.deepEqual(
        scanTree(working),
        baseline,
        "READ_SESSION_MUTATED_COPY"
      );

      guard("AFTER_READ");

      state = "READY";

      return result.data;
    } catch (error) {
      return fail(error, adapter);
    }
  }

  async function transact<
    W,
    V extends VerificationDecision,
  >(
    options:
      | WorkspaceTransactionOptions<W, V>
      | GeneratedProjectOptions<W, V>
  ) {
    assert.equal(
      state,
      "READY",
      "WORKSPACE_NOT_READY"
    );

    const { adapter, verify } = options;

    resetRecoveryDiagnostics();

    const generated = "generated" in options;

    if (!generated && lastReadCopy !== null) {
      assert.equal(
        lastReadCopy.disposition,

        "IDENTICAL",

        "DISPOSABLE_READ_NOT_WRITE_QUALIFIED"
      );
    }

    state = "WRITING";

    try {
      guard("BEFORE_WRITER");

      let writer: {
        sid: string;
        data: W;
      };

      if ("generated" in options) {
        const g = options.generated;

        assert(
          samePath(
            checkedRegular(g.manifestPath),
            source.manifestPath
          ),
          "GENERATED_SOURCE_PATH_MISMATCH"
        );

        assert(
          /^vb-p02-build-[a-f0-9]{32}-v[012]\.eprj3$/i
            .test(source.manifestName),
          "GENERATED_SOURCE_NAME_INVALID"
        );

        const receipt = adapter.receipts.filter(
          (s) => s.sessionId === g.sessionId
        );

        const lifecycle = adapter.lifecycle.filter(
          (s) => s.sessionId === g.sessionId
        );

        assert(
          receipt.length === 1 &&
            receipt[0]!.closed === true &&
            receipt[0]!.origin === "cli" &&
            receipt[0]!.headless === true &&
            receipt[0]!.pathVerified === false &&
            lifecycle.length === 1 &&
            lifecycle[0]!.status === "CLOSED" &&
            lifecycle[0]!.callbackSucceeded === true &&
            lifecycle[0]!.closeConfirmed === true,
          "GENERATED_WRITER_NOT_CONFIRMED"
        );

        assert.deepEqual(
          scanTree(working),
          baseline,
          "GENERATED_INITIAL_COPY_CHANGED"
        );

        writer = {
          sid: g.sessionId,
          data: g.data,
        };
      } else {
        writer = await useSession(
          adapter,
          working,
          baseline,
          options.write
        );
      }

      guard("WRITER_CLOSED");

      const modified = scanTree(working);

      const modification = diffTrees(
        baseline,
        modified
      );

      if (generated) {
        assert(
          modification.identical,
          "GENERATED_PROJECT_COPY_DRIFT"
        );
      } else {
        assert(
          !modification.identical,
          "WRITER_NO_PERSISTED_CHANGE"
        );
      }

      const changedProject = resolveProject(working);

      assert.equal(
        changedProject.manifestName,
        source.manifestName,
        "WORKING_MANIFEST_RENAMED"
      );

      state = "CANDIDATE";

      assert.deepEqual(
        copyTree(working, candidate),
        modified,
        "CANDIDATE_COPY_MISMATCH"
      );

      guard("CANDIDATE_CREATED");

      state = "VERIFYING";

      const reader = await useSession(
        adapter,
        candidate,
        modified,
        (scope) => verify(scope, writer.data)
      );

      assert.notEqual(
        reader.sid,
        writer.sid,
        "WRITER_READER_SESSION_REUSED"
      );

      guard("VERIFIER_CLOSED");

      assert.deepEqual(
        scanTree(candidate),
        modified,
        "CANDIDATE_CHANGED_DURING_VERIFICATION"
      );

      assert.deepEqual(
        scanTree(working),
        modified,
        "CANDIDATE_CROSS_WROTE_WORKING"
      );

      assert(
        reader.data &&
          typeof reader.data === "object" &&
          reader.data.passed === true,
        "CANDIDATE_VERIFICATION_REJECTED"
      );

      state = "PUBLISHING";

      const staging = join(
        root,
        ".publish-" + randomUUID()
      );

      requireAbsent(result);
      requireAbsent(staging);

      mkdirSync(staging, { mode: 0o700 });
      ownedDirectory(staging);

      const exported = copyTree(
        candidate,
        join(staging, "project")
      );

      assert.deepEqual(
        exported,
        modified,
        "EXPORTED_PROJECT_MISMATCH"
      );

      writePrivate(
        join(staging, "verification.json"),
        JSON.stringify(reader.data, null, 2) + "\n"
      );

      guard("BEFORE_PUBLICATION");

      const audit = {
        schemaVersion: "p0-2-workspace-v1",
        operation:
          generated
            ? "ADOPT_GENERATED_PROJECT"
            : "MUTATE_ISOLATED_COPY",
        originalTreeSha256: baseline.treeSha256,
        workingTreeSha256: modified.treeSha256,
        candidateTreeSha256: modified.treeSha256,
        resultTreeSha256: exported.treeSha256,
        originalFileCount: baseline.fileCount,
        writerSessionId: writer.sid,
        verifierSessionId: reader.sid,
        independentSessions: true,
        writerClosed: true,
        verifierClosed: true,
        originalChangedBytes: 0,
        modification,
        checkpoints: structuredClone(checkpoints),
        resultManifest: exported,
      };

      writePrivate(
        join(staging, "audit-manifest.json"),
        JSON.stringify(audit, null, 2) + "\n"
      );

      const stagedManifest = scanTree(staging);

      const publishedIdentity = await renameOwnedDirectory(
        staging,
        result,
        (attempt) => {
          guard(
            attempt === 0
              ? "PUBLICATION_COMMIT"
              : "PUBLICATION_RETRY_" + attempt
          );

          assert.deepEqual(
            scanTree(join(staging, "project")),
            modified,
            "PUBLICATION_STAGING_PROJECT_CHANGED"
          );

          assert.deepEqual(
            scanTree(staging),
            stagedManifest,
            "PUBLICATION_STAGING_ARTIFACTS_CHANGED"
          );
        },

        undefined,
        "standard",
        "PUBLICATION_COMMIT"
      );

      publicationCount++;
      recoveryDiagnostics.result
        .publicationCount = publicationCount;

      refreshResultPresence();

      try {
        assert.deepEqual(
          directoryIdentity(ownedDirectory(result)),
          publishedIdentity,
          "PUBLISHED_DIRECTORY_IDENTITY_CHANGED"
        );

        testHooks.afterPublication?.();

        guard("AFTER_PUBLICATION");

        assert.deepEqual(
          scanTree(join(result, "project")),
          modified,
          "PUBLISHED_PROJECT_MISMATCH"
        );

        assert.deepEqual(
          scanTree(result),
          stagedManifest,
          "PUBLISHED_ARTIFACTS_MISMATCH"
        );
      } catch (publicationError) {
        const held = join(
          root,
          "quarantine-result-" + randomUUID()
        );

        recoveryDiagnostics.result
          .retractionAttempted = true;

        recoveryDiagnostics.result
          .quarantineRelativePath =
            workspaceRelativePath(held);

        try {
          await renameOwnedDirectory(
            result,
            held,
            () => {
              assert(
                !uncertain,
                "RESULT_RETRACTION_SESSION_UNCONFIRMED"
              );
            },
            publishedIdentity,
            "recovery",
            "RESULT_RETRACTION"
          );

          recoveryDiagnostics.result
            .retracted = true;

          refreshResultPresence();
        } catch (retractionError) {
          // 发布后复核失败，且无法确认已撤回。
          // 保留完整现场，绝不报告 ROLLED_BACK。
          state = "QUARANTINED";

          recoveryDiagnostics.outcome =
            "RESULT_RETRACTION_FAILED";

          if (
            lstatSync(
              result,
              { throwIfNoEntry: false }
            )
          ) {
            recoveryDiagnostics.safeNextAction =
              "PRESERVE_RESULT_NO_DELETE";
          }

          refreshResultPresence();

          throw new AggregateError(
            [
              publicationError,
              retractionError,
            ],
            "PUBLISHED_RESULT_RETRACTION_FAILED"
          );
        }

        throw publicationError;
      }

      state = "PUBLISHED";

      return {
        state,
        root,
        resultDirectory: result,
        projectFile: join(
          result,
          "project",
          source.manifestName
        ),
        writer: writer.data,
        verification: reader.data,
        audit: {
          ...audit,
          checkpoints: structuredClone(checkpoints),
        },
      };
    } catch (error) {
      return fail(error, adapter);
    }
  }

  return Object.freeze({
    root,
    originalDirectory: original,
    workingDirectory: working,
    candidateDirectory: candidate,
    resultDirectory: result,
    manifestName: source.manifestName,
    originalTreeSha256: baseline.treeSha256,

    get state(): WorkspaceState {
      return state;
    },

    get recoveryMethod(): WorkspaceRecoveryMethod {
      return recoveryMethod;
    },

    get recoveryDiagnostics():
      WorkspaceRecoveryDiagnostics {
      return structuredClone(
        recoveryDiagnostics
      );
    },

    get baseline(): TreeManifest {
      return frozenCopy(baseline);
    },

    get checkpoints(): SourceCheckpoint[] {
      return structuredClone(checkpoints);
    },

    get protectedCheckpoints() {
      return structuredClone(
        protectedCheckpoints
      );
    },

    get lastReadCopy():
      ReadCopyEvidence | null {
      return lastReadCopy === null
        ? null
        : frozenCopy(lastReadCopy);
    },

    checkSource,
    checkProtected,

    read,
    readDisposable,

    transact,
  });
}

export type ProjectWorkspace =
  ReturnType<typeof createWorkspace>;

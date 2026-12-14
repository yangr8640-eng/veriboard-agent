import {
  appendFileSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";

import {
  isAbsolute,
  join,
  relative,
  sep,
} from "node:path";

import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

import type {
  EcoOperation,
  HardwareContractDocument,
} from "../../contract-ir/src/index.ts";

import {
  isEcoOperationSafe,
} from "../../cross-verifier/src/index.ts";

import type {
  ProjectSnapshotHandle,
} from "./index.ts";

import {
  assertPublicRelativePath,
  redactEvidenceText,
} from "./public-evidence.ts";

export interface RollbackFileDigest {
  relativePath: string;
  sizeBytes: number;
  sha256: string;
}

export interface RollbackDrillOptions {
  contract?: HardwareContractDocument;
}

export interface TransactionalRollbackAudit {
  schemaVersion: "1.0";
  isolation: "temporary_project_copy";
  hashAlgorithm: "SHA-256";
  treeEncoding: "JSON_SORTED_PATH_SIZE_SHA256_V1";
  createdAtIso: string;
  durationMs: number;
  baselineFiles: RollbackFileDigest[];
  corruptedFiles: RollbackFileDigest[];
  restoredFiles: RollbackFileDigest[];
  baselineTreeSha256: string;
  corruptedTreeSha256: string;
  restoredTreeSha256: string;
  corruptedRelativePath: string;
  injectedBytes: number;
  gateTriggered: string;
  safetyGate: {
    operation: EcoOperation;
    reason: string;
  } | null;
  byteExactVerified: boolean;
  cleanupVerified: boolean;
}

interface SnapshotOperations {
  createProjectSnapshot(
    projectDir: string
  ): Promise<ProjectSnapshotHandle>;

  restoreProjectSnapshot(
    snapshot: ProjectSnapshotHandle
  ): Promise<void>;

  discardProjectSnapshot(
    snapshot: ProjectSnapshotHandle
  ): Promise<void>;
}

function ensure(
  condition: unknown,
  message: string
): asserts condition {
  if (!condition) throw new Error(message);
}

function comparePath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function within(parent: string, target: string): boolean {
  const path = relative(parent, target);

  return (
    path === "" ||
    (
      !isAbsolute(path) &&
      path !== ".." &&
      !path.startsWith(`..${sep}`)
    )
  );
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function cloneRegularTree(
  source: string,
  destination: string
): void {
  const entries = readdirSync(source, { withFileTypes: true });

  for (const entry of entries) {
    const src = join(source, entry.name);
    const dst = join(destination, entry.name);
    const stat = lstatSync(src);

    ensure(
      !stat.isSymbolicLink(),
      "ROLLBACK_SOURCE_LINK_REJECTED"
    );

    if (stat.isDirectory()) {
      mkdirSync(dst);
      cloneRegularTree(src, dst);
    } else if (stat.isFile()) {
      copyFileSync(src, dst, constants.COPYFILE_EXCL);
    } else {
      throw new Error("ROLLBACK_SOURCE_SPECIAL_FILE_REJECTED");
    }
  }
}

export function scanRollbackTree(
  root: string
): RollbackFileDigest[] {
  const files: RollbackFileDigest[] = [];

  function visit(directory: string): void {
    const entries = readdirSync(directory, {
      withFileTypes: true,
    });

    for (const entry of entries) {
      const fullPath = join(directory, entry.name);
      const stat = lstatSync(fullPath);

      ensure(
        !stat.isSymbolicLink(),
        "ROLLBACK_TREE_LINK_REJECTED"
      );

      if (stat.isDirectory()) {
        visit(fullPath);
        continue;
      }

      ensure(
        stat.isFile(),
        "ROLLBACK_TREE_SPECIAL_FILE_REJECTED"
      );

      const relativePath = relative(root, fullPath)
        .split(sep)
        .join("/");

      assertPublicRelativePath(relativePath);

      const bytes = readFileSync(fullPath);

      files.push({
        relativePath,
        sizeBytes: bytes.byteLength,
        sha256: sha256(bytes),
      });
    }
  }

  visit(root);

  return files.sort(
    (a, b) => comparePath(a.relativePath, b.relativePath)
  );
}

export function computeRollbackTreeSha256(
  files: readonly RollbackFileDigest[]
): string {
  const sorted = [...files].sort(
    (a, b) => comparePath(a.relativePath, b.relativePath)
  );

  const seen = new Set<string>();

  const canonical = sorted.map((file) => {
    assertPublicRelativePath(file.relativePath);

    ensure(
      !seen.has(file.relativePath),
      "ROLLBACK_DUPLICATE_FILE"
    );

    seen.add(file.relativePath);

    ensure(
      Number.isSafeInteger(file.sizeBytes) &&
      file.sizeBytes >= 0,
      "ROLLBACK_INVALID_SIZE"
    );

    ensure(
      /^[a-f0-9]{64}$/.test(file.sha256),
      "ROLLBACK_INVALID_DIGEST"
    );

    return [
      file.relativePath,
      file.sizeBytes,
      file.sha256,
    ];
  });

  return sha256(JSON.stringify(canonical));
}

function sameFiles(
  a: readonly RollbackFileDigest[],
  b: readonly RollbackFileDigest[]
): boolean {
  return (
    a.length === b.length &&
    a.every((file, index) => {
      const other = b[index];

      return (
        other !== undefined &&
        file.relativePath === other.relativePath &&
        file.sizeBytes === other.sizeBytes &&
        file.sha256 === other.sha256
      );
    })
  );
}

function probeSafetyGate(
  contract: HardwareContractDocument | undefined
): TransactionalRollbackAudit["safetyGate"] {
  if (!contract) return null;

  const candidates = [...contract.components].sort(
    (a, b) =>
      Number(b.role === "mcu") - Number(a.role === "mcu") ||
      comparePath(a.designator, b.designator)
  );

  for (const component of candidates) {
    const operation: EcoOperation = {
      opId: "DRILL-REJECT-CORE-REMOVAL",
      kind: "REMOVE_COMPONENT",
      rationale: "Isolated rollback drill: protected component removal",
      addressesViolationIds: [],
      targetRef: component.designator,
      payload: {},
      reversible: true,
    };

    const verdict = isEcoOperationSafe(contract, operation);

    if (!verdict.safe) {
      return {
        operation,
        reason: redactEvidenceText(
          verdict.reason ?? "Safety invariant rejected the operation"
        ),
      };
    }
  }

  return null;
}

export function verifyTransactionalRollbackAudit(
  audit: TransactionalRollbackAudit
): boolean {
  try {
    const baseline = computeRollbackTreeSha256(
      audit.baselineFiles
    );

    const corrupted = computeRollbackTreeSha256(
      audit.corruptedFiles
    );

    const restored = computeRollbackTreeSha256(
      audit.restoredFiles
    );

    if (
      baseline !== audit.baselineTreeSha256 ||
      corrupted !== audit.corruptedTreeSha256 ||
      restored !== audit.restoredTreeSha256 ||
      baseline === corrupted ||
      baseline !== restored ||
      !sameFiles(audit.baselineFiles, audit.restoredFiles) ||
      !audit.baselineFiles.length ||
      audit.baselineFiles.length !== audit.corruptedFiles.length ||
      !audit.byteExactVerified ||
      !audit.cleanupVerified ||
      !audit.gateTriggered ||
      !Number.isFinite(audit.durationMs) ||
      audit.durationMs < 0 ||
      !Number.isSafeInteger(audit.injectedBytes) ||
      audit.injectedBytes <= 0
    ) {
      return false;
    }

    let changed = 0;

    for (let index = 0; index < audit.baselineFiles.length; index++) {
      const before = audit.baselineFiles[index]!;
      const damaged = audit.corruptedFiles[index]!;

      if (before.relativePath !== damaged.relativePath) {
        return false;
      }

      if (
        before.sha256 !== damaged.sha256 ||
        before.sizeBytes !== damaged.sizeBytes
      ) {
        changed++;

        if (
          before.relativePath !== audit.corruptedRelativePath ||
          damaged.sha256 === before.sha256 ||
          damaged.sizeBytes !== before.sizeBytes + audit.injectedBytes
        ) {
          return false;
        }
      }
    }

    return changed === 1;
  } catch {
    return false;
  }
}

/**
 * Must be called after the source project's headless session has closed.
 * No write, deletion or restore operation targets sourceProjectDir.
 */
export async function executeRollbackDrill(
  sourceProjectDir: string,
  options: RollbackDrillOptions,
  operations: SnapshotOperations
): Promise<TransactionalRollbackAudit> {
  const started = performance.now();

  ensure(
    sourceProjectDir.trim(),
    "ROLLBACK_SOURCE_REQUIRED"
  );

  const rootStat = lstatSync(sourceProjectDir);

  ensure(
    rootStat.isDirectory() && !rootStat.isSymbolicLink(),
    "ROLLBACK_SOURCE_INVALID"
  );

  const source = realpathSync(sourceProjectDir);
  const tempRoot = realpathSync(tmpdir());

  ensure(
    !within(source, tempRoot),
    "ROLLBACK_TEMP_INSIDE_SOURCE"
  );

  const drillDir = mkdtempSync(
    join(tempRoot, "vb-e1-drill-")
  );

  let audit: TransactionalRollbackAudit | undefined;

  try {
    const isolated = realpathSync(drillDir);

    ensure(
      within(tempRoot, isolated) &&
      isolated !== tempRoot &&
      !within(source, isolated) &&
      !within(isolated, source),
      "ROLLBACK_ISOLATION_FAILED"
    );

    cloneRegularTree(source, isolated);

    const baselineFiles = scanRollbackTree(isolated);

    ensure(
      baselineFiles.some(
        (file) => /\.eprj3$/i.test(file.relativePath)
      ),
      "ROLLBACK_PROJECT_FILE_MISSING"
    );

    const target =
      baselineFiles.find(
        (file) => /\.epcb2$/i.test(file.relativePath)
      ) ??
      baselineFiles.find(
        (file) => /\.esch2$/i.test(file.relativePath)
      );

    ensure(target, "ROLLBACK_STREAM_FILE_MISSING");

    const baselineTreeSha256 =
      computeRollbackTreeSha256(baselineFiles);

    const targetPath = join(
      isolated,
      ...target.relativePath.split("/")
    );

    ensure(
      within(isolated, targetPath),
      "ROLLBACK_INVALID_TARGET"
    );

    const targetStat = lstatSync(targetPath);

    ensure(
      targetStat.isFile() &&
      !targetStat.isSymbolicLink() &&
      targetStat.nlink === 1,
      "ROLLBACK_TARGET_NOT_PRIVATE"
    );

    const snap = await operations.createProjectSnapshot(isolated);

    let corruptedFiles: RollbackFileDigest[] = [];
    let corruptedTreeSha256 = "";
    let gateTriggered = "";

    const injection = Buffer.from(
      '|\n{"type":"VB_ROLLBACK_DRILL","ticket":',
      "utf8"
    );

    const safetyGate = probeSafetyGate(options.contract);

    try {
      ensure(
        realpathSync(snap.sourceProjectDir) === isolated,
        "ROLLBACK_SNAPSHOT_TARGET_MISMATCH"
      );

      const backup = realpathSync(snap.backupDir);

      ensure(
        within(tempRoot, backup) &&
        backup !== tempRoot &&
        !within(source, backup) &&
        !within(backup, source) &&
        !within(isolated, backup) &&
        !within(backup, isolated),
        "ROLLBACK_BACKUP_ISOLATION_FAILED"
      );

      const backupFiles = scanRollbackTree(backup);

      ensure(
        sameFiles(baselineFiles, backupFiles),
        "ROLLBACK_SNAPSHOT_INCOMPLETE"
      );

      try {
        appendFileSync(targetPath, injection);

        corruptedFiles = scanRollbackTree(isolated);

        corruptedTreeSha256 =
          computeRollbackTreeSha256(corruptedFiles);

        ensure(
          corruptedTreeSha256 !== baselineTreeSha256,
          "ROLLBACK_MUTATION_NOT_OBSERVED"
        );

        const damaged = readFileSync(targetPath);

        ensure(
          damaged.byteLength ===
            target.sizeBytes + injection.byteLength &&
          damaged.subarray(target.sizeBytes).equals(injection),
          "ROLLBACK_INJECTED_BYTES_NOT_OBSERVED"
        );

        const tail = damaged
          .subarray(target.sizeBytes + 2)
          .toString("utf8");

        try {
          JSON.parse(tail);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;

          gateTriggered =
            "EPRJ3_INCOMPLETE_RECORD_HEADER: " +
            "isolated appended record failed JSON header parsing";
        }

        ensure(
          gateTriggered,
          "ROLLBACK_GATE_DID_NOT_TRIGGER"
        );
      } finally {
        await operations.restoreProjectSnapshot(snap);
      }
    } finally {
      await operations.discardProjectSnapshot(snap);

      ensure(
        !existsSync(snap.backupDir),
        "ROLLBACK_SNAPSHOT_CLEANUP_FAILED"
      );
    }

    const restoredFiles = scanRollbackTree(isolated);

    const restoredTreeSha256 =
      computeRollbackTreeSha256(restoredFiles);

    const byteExactVerified =
      baselineTreeSha256 === restoredTreeSha256 &&
      sameFiles(baselineFiles, restoredFiles);

    ensure(
      byteExactVerified,
      "ROLLBACK_BYTE_EXACT_VERIFICATION_FAILED"
    );

    audit = {
      schemaVersion: "1.0",
      isolation: "temporary_project_copy",
      hashAlgorithm: "SHA-256",
      treeEncoding: "JSON_SORTED_PATH_SIZE_SHA256_V1",
      createdAtIso: new Date().toISOString(),
      durationMs: 0,
      baselineFiles,
      corruptedFiles,
      restoredFiles,
      baselineTreeSha256,
      corruptedTreeSha256,
      restoredTreeSha256,
      corruptedRelativePath: target.relativePath,
      injectedBytes: injection.byteLength,
      gateTriggered,
      safetyGate,
      byteExactVerified,
      cleanupVerified: false,
    };
  } finally {
    ensure(
      within(tempRoot, drillDir) &&
      drillDir !== tempRoot &&
      !within(source, drillDir) &&
      !within(drillDir, source),
      "ROLLBACK_CLEANUP_BOUNDARY_FAILED"
    );

    rmSync(drillDir, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 10,
    });
  }

  ensure(audit, "ROLLBACK_AUDIT_NOT_PRODUCED");

  audit.cleanupVerified = !existsSync(drillDir);
  audit.durationMs = Number(
    (performance.now() - started).toFixed(3)
  );

  ensure(
    verifyTransactionalRollbackAudit(audit),
    "ROLLBACK_AUDIT_SELF_CHECK_FAILED"
  );

  return audit;
}

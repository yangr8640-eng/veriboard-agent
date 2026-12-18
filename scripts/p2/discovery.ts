import assert from "node:assert/strict";

import {
  lstatSync,
} from "node:fs";

import {
  isAbsolute,
} from "node:path";

import {
  absolutePath,
  resolveProject,
  samePath,
  scanTree,
} from "../../apps/project-workspace/src/tree.ts";

import type {
  SessionInfo,
} from "../../packages/jlc-adapter/src/index.ts";

import type {
  CompanionProject,
} from "../../apps/studio/src/server.ts";

export interface Candidate {
  readonly sessionId: string;

  readonly renderId: number;

  readonly path: string;
}

export interface Selection {
  readonly candidate: Candidate;

  readonly binding: CompanionProject;

  readonly directoryDev: bigint;
  readonly directoryIno: bigint;

  readonly manifestDev: bigint;
  readonly manifestIno: bigint;
}

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export function discover(
  sessions: readonly SessionInfo[]
): Candidate[] {
  assert(
    Array.isArray(sessions),
    "P2_SESSION_LIST_INVALID"
  );

  const candidates: Candidate[] = [];

  const seen = new Set<string>();

  for (const row of sessions) {
    assert(
      row &&
        typeof row.sessionId === "string" &&
        row.sessionId.length > 0,

      "P2_SESSION_ID_INVALID"
    );

    assert(
      !seen.has(row.sessionId),

      "P2_DUPLICATE_SESSION"
    );

    seen.add(row.sessionId);

    if (
      row.origin !== "user" ||
      row.headless !== false ||
      row.status !== "alive" ||

      !UUID.test(row.sessionId) ||

      !Number.isSafeInteger(row.renderId) ||
      row.renderId < 1 ||

      typeof row.path !== "string" ||
      row.path.length > 4096 ||

      !isAbsolute(row.path) ||
      !/\.eprj3$/i.test(row.path) ||

      /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u
        .test(row.path)
    ) {
      continue;
    }

    let path: string;

    try {
      path = absolutePath(row.path);
    } catch {
      continue;
    }

    candidates.push(
      Object.freeze({
        sessionId: row.sessionId,
        renderId: row.renderId,
        path,
      })
    );
  }

  return candidates.sort(
    (a, b) =>
      a.path < b.path
        ? -1
        : a.path > b.path
          ? 1
          : a.sessionId.localeCompare(b.sessionId)
  );
}

export function requireCandidate(
  chosen: Candidate,

  sessions: readonly SessionInfo[]
): Candidate {
  const matches = discover(sessions).filter(
    (row) =>
      row.sessionId === chosen.sessionId &&

      row.renderId === chosen.renderId &&

      samePath(row.path, chosen.path)
  );

  assert.equal(
    matches.length,

    1,

    "P2_SESSION_CHANGED"
  );

  return matches[0]!;
}

export function prepareSelection(
  candidate: Candidate,

  sessions: readonly SessionInfo[]
): Selection {
  const matched = requireCandidate(
    candidate,

    sessions
  );

  const project = resolveProject(
    matched.path
  );

  const directory = lstatSync(
    project.directory,

    { bigint: true }
  );

  const manifest = lstatSync(
    project.manifestPath,

    { bigint: true }
  );

  assert(
    directory.isDirectory() &&
      !directory.isSymbolicLink() &&

      manifest.isFile() &&
      !manifest.isSymbolicLink() &&
      manifest.nlink === 1n &&
      manifest.size > 0n,

    "P2_PROJECT_IDENTITY_INVALID"
  );

  const snapshot = scanTree(
    project.directory
  );

  const manifests = snapshot.entries.filter(
    (item) =>
      item.kind === "file" &&
      /\.eprj3$/i.test(item.path)
  );

  assert(
    manifests.length === 1 &&
      manifests[0]!.path === project.manifestName,

    "P2_PROJECT_LAYOUT_AMBIGUOUS"
  );

  return Object.freeze({
    candidate: matched,

    binding: Object.freeze({
      manifestPath: project.manifestPath,

      treeSha256: snapshot.treeSha256,
    }),

    directoryDev: directory.dev,
    directoryIno: directory.ino,

    manifestDev: manifest.dev,
    manifestIno: manifest.ino,
  });
}

export function confirmSelection(
  expected: Selection,

  sessions: readonly SessionInfo[]
): CompanionProject {
  const actual = prepareSelection(
    expected.candidate,

    sessions
  );

  assert(
    expected.directoryDev === actual.directoryDev &&
      expected.directoryIno === actual.directoryIno &&

      expected.manifestDev === actual.manifestDev &&
      expected.manifestIno === actual.manifestIno &&

      expected.binding.manifestPath ===
        actual.binding.manifestPath &&

      expected.binding.treeSha256 ===
        actual.binding.treeSha256,

    "P2_SELECTED_PROJECT_CHANGED"
  );

  return actual.binding;
}

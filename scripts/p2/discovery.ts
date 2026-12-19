import assert from "node:assert/strict";

import {
  lstatSync,
} from "node:fs";

import {
  basename,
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

export interface TitleWindow {
  readonly sessionId: string;

  readonly renderId: number;

  readonly title: string;

  readonly projectName: string;

  readonly path: null;
}

export interface AssistedSelection {
  readonly mode: "USER_CONFIRMED_PATH";

  readonly window: TitleWindow;

  readonly binding: CompanionProject;

  readonly directoryDev: bigint;
  readonly directoryIno: bigint;

  readonly manifestDev: bigint;
  readonly manifestIno: bigint;

  readonly hostReportedPath: false;

  readonly physicalWindowBindingProven: false;
}

const TITLE_SUFFIX =
  " | 嘉立创EDA(专业版) - V4.1.128";

function safeProjectTitle(
  title: unknown
): string | undefined {
  if (
    typeof title !== "string" ||
    title.length === 0 ||
    title.length > 512 ||
    !title.endsWith(TITLE_SUFFIX)
  ) {
    return undefined;
  }

  const name = title.slice(
    0,
    -TITLE_SUFFIX.length
  );

  if (
    name.length === 0 ||
    name.length > 240 ||
    name !== name.trim() ||
    name !== name.normalize("NFC") ||
    /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u
      .test(name) ||
    /[. ]$/u.test(name) ||
    name === "." ||
    name === ".."
  ) {
    return undefined;
  }

  return name;
}

function activeDesktop(
  row: SessionInfo
): boolean {
  return (
    row.origin === "user" &&
    row.headless === false &&
    row.status === "alive" &&
    UUID.test(row.sessionId) &&
    Number.isSafeInteger(row.renderId) &&
    row.renderId > 0
  );
}

export function discoverTitleWindows(
  sessions: readonly SessionInfo[]
): TitleWindow[] {
  discover(sessions);

  const result: TitleWindow[] = [];

  for (const row of sessions) {
    if (
      !activeDesktop(row) ||
      row.path !== null
    ) {
      continue;
    }

    const projectName = safeProjectTitle(
      row.title
    );

    if (
      projectName === undefined ||
      typeof row.title !== "string"
    ) {
      continue;
    }

    result.push(
      Object.freeze({
        sessionId: row.sessionId,
        renderId: row.renderId,
        title: row.title,
        projectName,
        path: null,
      })
    );
  }

  return result.sort(
    (left, right) =>
      left.sessionId.localeCompare(
        right.sessionId
      )
  );
}

export function requireTitleWindow(
  expected: TitleWindow,

  sessions: readonly SessionInfo[]
): TitleWindow {
  const windows = discoverTitleWindows(
    sessions
  );

  const matched = windows.filter(
    item =>
      item.sessionId === expected.sessionId &&
      item.renderId === expected.renderId &&
      item.title === expected.title &&
      item.projectName === expected.projectName
  );

  assert.equal(
    matched.length,
    1,
    "P2_TITLE_WINDOW_CHANGED"
  );

  const matchingNames = sessions.filter(
    row =>
      row.origin === "user" &&
      row.headless === false &&
      row.status === "alive" &&
      safeProjectTitle(row.title)
        ?.toLowerCase() ===
          expected.projectName.toLowerCase()
  );

  assert.equal(
    matchingNames.length,
    1,
    "P2_TITLE_WINDOW_AMBIGUOUS"
  );

  return matched[0]!;
}

export function prepareAssistedSelection(
  explicitManifest: string,

  sessions: readonly SessionInfo[]
): AssistedSelection {
  assert(
    typeof explicitManifest === "string" &&
      isAbsolute(explicitManifest) &&
      explicitManifest.length <= 4096 &&
      explicitManifest === explicitManifest.trim() &&
      /\.eprj3$/i.test(explicitManifest) &&
      !/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u
        .test(explicitManifest),
    "P2_EXPLICIT_MANIFEST_REQUIRED"
  );

  const requested = absolutePath(
    explicitManifest
  );

  const project = resolveProject(requested);

  assert(
    samePath(
      requested,
      project.manifestPath
    ),
    "P2_EXPLICIT_MANIFEST_CHANGED"
  );

  const projectName = basename(
    project.manifestPath
  ).replace(/\.eprj3$/i, "");

  const windows = discoverTitleWindows(
    sessions
  );

  const matches = windows.filter(
    item => item.projectName === projectName
  );

  assert.equal(
    matches.length,
    1,
    "P2_EXPLICIT_TITLE_NOT_UNIQUE"
  );

  const window = requireTitleWindow(
    matches[0]!,
    sessions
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
      directory.ino !== 0n &&
      manifest.isFile() &&
      !manifest.isSymbolicLink() &&
      manifest.ino !== 0n &&
      manifest.nlink === 1n &&
      manifest.size > 0n,
    "P2_ASSISTED_PHYSICAL_IDENTITY"
  );

  const tree = scanTree(
    project.directory
  );

  const manifests = tree.entries.filter(
    entry =>
      entry.kind === "file" &&
      /\.eprj3$/i.test(entry.path)
  );

  assert(
    manifests.length === 1 &&
      manifests[0]!.path === project.manifestName,
    "P2_ASSISTED_LAYOUT_AMBIGUOUS"
  );

  return Object.freeze({
    mode: "USER_CONFIRMED_PATH" as const,

    window,

    binding: Object.freeze({
      manifestPath: project.manifestPath,
      treeSha256: tree.treeSha256,
    }),

    directoryDev: directory.dev,
    directoryIno: directory.ino,

    manifestDev: manifest.dev,
    manifestIno: manifest.ino,

    hostReportedPath: false as const,

    physicalWindowBindingProven:
      false as const,
  });
}

export function confirmAssistedSelection(
  expected: AssistedSelection,

  sessions: readonly SessionInfo[],

  answer: string
): CompanionProject {
  assert.equal(
    answer,
    "YES",
    "P2_EXPLICIT_CONSENT_REQUIRED"
  );

  requireTitleWindow(
    expected.window,
    sessions
  );

  const current = prepareAssistedSelection(
    expected.binding.manifestPath,
    sessions
  );

  assert(
    expected.mode === "USER_CONFIRMED_PATH" &&

      expected.window.sessionId ===
        current.window.sessionId &&

      expected.window.renderId ===
        current.window.renderId &&

      expected.window.title ===
        current.window.title &&

      expected.directoryDev ===
        current.directoryDev &&

      expected.directoryIno ===
        current.directoryIno &&

      expected.manifestDev ===
        current.manifestDev &&

      expected.manifestIno ===
        current.manifestIno &&

      expected.binding.manifestPath ===
        current.binding.manifestPath &&

      expected.binding.treeSha256 ===
        current.binding.treeSha256 &&

      expected.hostReportedPath === false &&

      expected.physicalWindowBindingProven === false,

    "P2_ASSISTED_SELECTION_CHANGED"
  );

  return current.binding;
}

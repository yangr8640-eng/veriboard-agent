#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  randomInt,
  randomUUID,
} from "node:crypto";

import {
  lstatSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  BARRIER_HELPERS_JS,
} from "../../packages/circuit-synthesis/src/execute.ts";

import {
  ScopedLcedaAdapter,
  checkedDirectory,
  checkedRegular,
  assertWritableLocation,
  createWorkspace,
  inspectProjectFormat,
  readProjectProfile,
  singleBoardProfile,
  scanTree,
  diffTrees,
  type SessionScope,
  type FormatEvidence,
} from "../../apps/project-workspace/src/index.ts";

import {
  ROOT,
  isEntry,
} from "../p0-1/common.ts";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Shape {
  id: string;
  layer: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface ProbeReadback {
  projectUuid: string;
  projectName: string;
  pageUuid: string;
  pcbUuid: string;
  schematicUuid: string;
  boardName: string;
  shapes: Shape[];
}

const COMMON = `
function waitMs(ms) {
  return new Promise(r =>
    eda.sys_Timer.setTimeoutTimer(
      'vb-p02-' + Math.random(),
      ms,
      r
    )
  );
}

function must(value, message) {
  if (!value) throw new Error(message);
}

${BARRIER_HELPERS_JS}

async function activate(uuid) {
  const tab = await eda.dmt_EditorControl.openDocument(uuid);
  must(tab, 'DOCUMENT_OPEN_FAILED');
  await eda.dmt_EditorControl.waitForDocumentReady(tab, 30000);
}

async function documents(expectedName) {
  await eda.dmt_Project.waitForReady();

  let pages = [];
  let pcbs = [];

  for (let i = 0; i < 20; i++) {
    pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
    pcbs = await eda.dmt_Pcb.getAllPcbsInfo();

    if (pages?.length && pcbs?.length) break;
    await waitMs(600);
  }

  must(
    Array.isArray(pages) && pages.length === 1 &&
    Array.isArray(pcbs) && pcbs.length === 1,
    'PROBE_DOCUMENT_CARDINALITY'
  );

  const p = await eda.dmt_Project.getCurrentProjectInfo();

  must(
    p &&
    typeof p.uuid === 'string' &&
    p.uuid.length > 0 &&
    p.friendlyName === expectedName,
    'PROBE_PROJECT_IDENTITY'
  );

  const boards = (p.data || []).filter(
    x => x.itemType === 'Board'
  );

  must(boards.length === 1, 'PROBE_BOARD_CARDINALITY');

  const board = boards[0];

  must(
    board.schematic?.uuid === pages[0].parentSchematicUuid &&
    board.schematic?.page?.length === 1 &&
    board.schematic.page[0].uuid === pages[0].uuid &&
    board.pcb?.uuid === pcbs[0].uuid &&
    board.parentProjectUuid === p.uuid &&
    pcbs[0].parentProjectUuid === p.uuid,
    'PROBE_DOCUMENT_PARENT_MISMATCH'
  );

  return {
    projectUuid: p.uuid,
    projectName: p.friendlyName,
    pageUuid: pages[0].uuid,
    schematicUuid: pages[0].parentSchematicUuid,
    pcbUuid: pcbs[0].uuid,
    boardName: board.name,
  };
}

async function readShapes() {
  const items = await eda.pcb_PrimitivePolyline.getAll();

  must(Array.isArray(items), 'POLYLINE_ENUMERATION_FAILED');

  const shapes = [];

  for (const p of items) {
    const layer = p.getState_Layer();

    if (layer !== 3 && layer !== 11) continue;

    const id = p.getState_PrimitiveId();

    must(
      typeof id === 'string' && id.length > 0,
      'POLYLINE_ID_MISSING'
    );

    const polygon = p.getState_Polygon();

    must(polygon, 'POLYGON_MISSING');

    const source =
      typeof polygon.getSource === 'function'
        ? await polygon.getSource()
        : polygon.polygonSource || polygon;

    must(Array.isArray(source), 'POLYGON_SOURCE_INVALID');

    const coordinates = [];

    for (let i = 0; i < source.length;) {
      const token = source[i];

      if (typeof token === 'string') {
        must(
          ['M', 'L', 'Z'].includes(token),
          'PROBE_NONRECTILINEAR_POLYGON'
        );
        i++;
        continue;
      }

      if (Array.isArray(token)) {
        must(
          token.length === 2 &&
          Number.isFinite(token[0]) &&
          Number.isFinite(token[1]),
          'POLYGON_POINT_INVALID'
        );

        coordinates.push([token[0], token[1]]);
        i++;
        continue;
      }

      const x = source[i++];
      const y = source[i++];

      must(
        Number.isFinite(x) && Number.isFinite(y),
        'POLYGON_COORDINATE_INVALID'
      );

      coordinates.push([x, y]);
    }

    must(coordinates.length >= 4, 'POLYGON_TOO_SHORT');

    const xs = coordinates.map(q => q[0]);
    const ys = coordinates.map(q => q[1]);

    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);

    must(
      minX < maxX && minY < maxY,
      'POLYGON_DEGENERATE'
    );

    const eps = 0.001;

    const corners = [
      [minX, minY],
      [minX, maxY],
      [maxX, minY],
      [maxX, maxY],
    ];

    must(
      corners.every(c =>
        coordinates.some(q =>
          Math.abs(q[0] - c[0]) <= eps &&
          Math.abs(q[1] - c[1]) <= eps
        )
      ),
      'PROBE_RECTANGLE_CORNERS_MISSING'
    );

    must(
      coordinates.every(q =>
        corners.some(c =>
          Math.abs(q[0] - c[0]) <= eps &&
          Math.abs(q[1] - c[1]) <= eps
        )
      ),
      'PROBE_RECTANGLE_EXTRA_POINT'
    );

    shapes.push({
      id,
      layer,
      minX,
      minY,
      maxX,
      maxY,
    });
  }

  return shapes;
}

async function addRectangle(layer, box) {
  const x = box.x;
  const y = box.y;
  const right = x + box.width;
  const top = y + box.height;

  const polygon = eda.pcb_MathPolygon.createPolygon([
    x, y,
    'L',
    right, y,
    right, top,
    x, top,
    x, y,
  ]);

  await eda.pcb_PrimitivePolyline.create(
    '',
    layer,
    polygon,
    10,
    false
  );

  await waitMs(500);
}

async function persistPcb(projectUuid) {
  const result = await eda.pcb_Document.save();

  must(result === true, 'PCB_SAVE_NOT_ACKNOWLEDGED');

  await ensureProjectPersistReady(projectUuid);
  await waitMs(1200);
}

async function snapshot(name) {
  const docs = await documents(name);

  await activate(docs.pcbUuid);
  await waitMs(1200);

  return {
    ...docs,
    shapes: await readShapes(),
  };
}
`;

const CREATE = COMMON + `
const a = __CLI__.args;

const projectId = await eda.dmt_Project.createProject(
  a.name,
  a.name,
  undefined,
  undefined,
  'VeriBoard P0-2 disposable copy isolation probe',
  undefined,
  'eprj3'
);

must(
  typeof projectId === 'string' &&
  projectId.length > 0,
  'PROBE_CREATE_PROJECT_FAILED'
);

await eda.dmt_Project.openProject(projectId);
await eda.dmt_Project.waitForReady();
await waitMs(1500);

const initial =
  await eda.dmt_Project.getCurrentProjectInfo();

must(
  initial?.friendlyName === a.name,
  'PROBE_CREATED_WRONG_PROJECT'
);

let pages =
  await eda.dmt_Schematic.getAllSchematicPagesInfo();

must(
  Array.isArray(pages),
  'INITIAL_PAGE_LIST_INVALID'
);

if (pages.length === 0) {
  await eda.dmt_Board.createBoard();

  await eda.dmt_Project.waitForReady();
  await waitMs(1500);
}

const docs = await documents(a.name);

await activate(docs.pageUuid);

// 空白测试工程不需要修改图框。
// 避免依赖 titleBlockData 的异步初始化。
await ensureSchAllDocsConsistent(30000);

const schSaved = await eda.sch_Document.save();

must(
  schSaved === true,
  'SCH_SAVE_NOT_ACKNOWLEDGED'
);

await ensureSchAllDocsConsistent(30000);

// 激活 PCB 后进行一次纯读取，确认新建工程没有既有测试图元。
await activate(docs.pcbUuid);
await waitMs(1500);

const initialShapes = await readShapes();

must(
  initialShapes.length === 0,
  'PROBE_NEW_BOARD_NOT_EMPTY'
);

// S 的唯一测试几何为顶层丝印矩形。
await addRectangle(3, a.seed);

const seedReadback = await readShapes();

must(
  seedReadback.length === 1 &&
  seedReadback[0].layer === 3,
  'PROBE_SEED_CREATION_FAILED'
);

// persistPcb 内部执行 save + ensureProjectPersistReady。
await persistPcb(docs.projectUuid);

const finalReadback = await snapshot(a.name);

must(
  finalReadback.projectUuid === docs.projectUuid &&
  finalReadback.pageUuid === docs.pageUuid &&
  finalReadback.pcbUuid === docs.pcbUuid &&
  finalReadback.schematicUuid === docs.schematicUuid,
  'PROBE_SOURCE_DOCUMENT_CHANGED'
);

must(
  finalReadback.shapes.length === 1 &&
  finalReadback.shapes[0].layer === 3 &&
  finalReadback.shapes[0].id === seedReadback[0].id,
  'PROBE_SOURCE_SEED_NOT_RETAINED'
);

return finalReadback;
`;

const READ = COMMON + `
const a = __CLI__.args;
return await snapshot(a.name);
`;

const MODIFY = COMMON + `
const a = __CLI__.args;

const docs = await documents(a.name);

must(
  docs.pageUuid === a.pageUuid &&
  docs.pcbUuid === a.pcbUuid &&
  docs.schematicUuid === a.schematicUuid &&
  docs.projectUuid === a.projectUuid,
  'PROBE_STALE_WRITER_IDENTITY'
);

await activate(docs.pcbUuid);
await waitMs(1200);

const shapes = await readShapes();

must(
  shapes.length === 1 &&
  shapes[0].layer === 3 &&
  shapes[0].id === a.seedId,
  'PROBE_WRITER_PRECONDITION'
);

await addRectangle(11, a.marker);

await persistPcb(docs.projectUuid);

return await snapshot(a.name);
`;

async function invoke<T>(
  adapter: ScopedLcedaAdapter,
  sid: string,
  body: string,
  args: Record<string, unknown>
): Promise<T> {
  const response = await adapter.invokeCode<T>(
    sid,
    body,
    {
      args,
      timeoutMs: 180_000,
      maxColdStartRetries: 0,
    }
  );

  if (!response.ok) {
    throw new Error(
      response.error.code + ":" + response.error.message
    );
  }

  assert(
    response.value !== null &&
      response.value !== undefined,
    "PROBE_INVOKE_EMPTY"
  );

  return response.value;
}

function requireBox(
  readback: ProbeReadback,
  layer: number,
  expected: Box
): Shape {
  const matches = readback.shapes.filter(
    (s) => s.layer === layer
  );

  assert.equal(
    matches.length,
    1,
    "PROBE_SHAPE_COUNT:" + layer
  );

  const s = matches[0]!;

  const expectedCoordinates = [
    expected.x,
    expected.y,
    expected.x + expected.width,
    expected.y + expected.height,
  ];

  const actualCoordinates = [
    s.minX,
    s.minY,
    s.maxX,
    s.maxY,
  ];

  for (let i = 0; i < actualCoordinates.length; i++) {
    const v = actualCoordinates[i]!;

    assert(
      Number.isFinite(v) &&
        Math.abs(v - expectedCoordinates[i]!) <= 0.001,
      "PROBE_MARKER_GEOMETRY_MISMATCH:" + layer
    );
  }

  return s;
}

interface VerifiedStreamIdentity {
  relativePath: string;
  documentUuids: string[];
}

function requireProbeStreams(
  stage: "S" | "W" | "C",
  evidence: FormatEvidence
): VerifiedStreamIdentity[] {
  assert(
    evidence.manifestPassed === true,
    stage + "_MANIFEST_INVALID"
  );

  assert(
    evidence.passed === true,
    stage + "_FORMAT_FAILED:" +
      JSON.stringify(
        evidence.streams.map((s) => ({
          path: s.relativePath,
          mode: s.mode,
          passed: s.passed,
        }))
      )
  );

  const docs = singleBoardProfile(
    evidence.profile
  );

  const sch = evidence.streams.filter(
    (s) => /\.esch2$/i.test(s.relativePath)
  );

  const pcb = evidence.streams.filter(
    (s) => /\.epcb2$/i.test(s.relativePath)
  );

  assert.equal(
    sch.length,
    1,
    stage + "_SCH_STREAM_CARDINALITY"
  );

  assert.equal(
    pcb.length,
    1,
    stage + "_PCB_STREAM_CARDINALITY"
  );

  assert.equal(
    evidence.streams.length,
    2,
    stage + "_UNEXPECTED_PRIMARY_STREAM_COUNT"
  );

  assert.deepEqual(
    sch[0]!.documentUuids,
    [docs.pageUuid],
    stage + "_SCH_DOCUMENT_UUID_MISMATCH"
  );

  assert.deepEqual(
    pcb[0]!.documentUuids,
    [docs.pcbUuid],
    stage + "_PCB_DOCUMENT_UUID_MISMATCH"
  );

  for (const stream of evidence.streams) {
    assert(
      stream.passed === true &&
        stream.mode !== "failed",
      stage + "_STRICT_STREAM_REJECTED:" +
        stream.relativePath
    );

    if (stream.mode === "native_style_compat") {
      assert(
        /\.esch2$/i.test(stream.relativePath) &&
          stream.exemptedAttrStyleCount > 0,
        stage + "_INVALID_SCH_COMPATIBILITY_MODE"
      );
    }

    if (stream.mode === "native_pcb_ui_compat") {
      assert(
        /\.epcb2$/i.test(stream.relativePath) &&
          stream.exemptedPcbUiCount === 4,
        stage + "_INVALID_PCB_COMPATIBILITY_MODE"
      );
    }
  }

  return evidence.streams
    .map((s) => ({
      relativePath: s.relativePath,
      documentUuids: [...s.documentUuids].sort(),
    }))
    .sort((a, b) =>
      a.relativePath < b.relativePath
        ? -1
        : a.relativePath > b.relativePath
          ? 1
          : 0
    );
}

function compareDocumentIdentity(
  expected: ProbeReadback,
  actual: ProbeReadback
): void {
  assert.equal(actual.projectName, expected.projectName);
  assert.equal(actual.pageUuid, expected.pageUuid);
  assert.equal(actual.schematicUuid, expected.schematicUuid);
  assert.equal(actual.pcbUuid, expected.pcbUuid);
  assert.equal(actual.boardName, expected.boardName);

  assert(
    typeof actual.projectUuid === "string" &&
      actual.projectUuid.length > 0,
    "PROJECT_UUID_UNAVAILABLE"
  );
}

export async function probeCopyIsolation(
  binary?: string,
  output = join(ROOT, ".cache", "p0-2", "probe")
) {
  const adapter = new ScopedLcedaAdapter(binary);

  assertWritableLocation(output);

  const mode = await adapter.queryMode();

  assert(
    mode.ok && mode.value.mode === "HALF_OFFLINE",
    "PROBE_REQUIRES_HALF_OFFLINE"
  );

  const version = await adapter.getVersionBanner();

  const slug =
    "vb-p02-copy-" +
    randomUUID().replaceAll("-", "");

  const seed: Box = {
    x: 100,
    y: 100,
    width: 100,
    height: 60,
  };

  const marker: Box = {
    x: 0,
    y: 0,
    width: randomInt(1100, 1800),
    height: randomInt(700, 1000),
  };

  let sourceDirectory = "";
  let workspaceRoot = "";

  try {
    const created = await adapter.withHeadlessSession(
      async (sid) => {
        const roots = await invoke<string[]>(
          adapter,
          sid,
          "return await eda.sys_FileSystem.getProjectsPaths();",
          {}
        );

        assert(
          Array.isArray(roots) &&
            typeof roots[0] === "string" &&
            roots[0].length > 0,
          "PROJECT_ROOT_UNAVAILABLE"
        );

        const projectsRoot = checkedDirectory(roots[0]!);

        sourceDirectory = assertWritableLocation(
          join(projectsRoot, slug)
        );

        assert(
          !lstatSync(sourceDirectory, {
            throwIfNoEntry: false,
          }),
          "PROBE_PROJECT_ALREADY_EXISTS"
        );

        return invoke<ProbeReadback>(
          adapter,
          sid,
          CREATE,
          { name: slug, seed }
        );
      }
    );

    assert(sourceDirectory, "SOURCE_NOT_ALLOCATED");

    checkedDirectory(sourceDirectory);

    const sourceFile = checkedRegular(
      join(sourceDirectory, slug + ".eprj3")
    );

    assert.equal(created.projectName, slug);
    assert.equal(created.shapes.length, 1);

    const seedShape = requireBox(created, 3, seed);

    const profile = readProjectProfile(sourceFile);
    const docs = singleBoardProfile(profile);

    assert.equal(profile.name, slug);
    assert.equal(docs.pageUuid, created.pageUuid);
    assert.equal(docs.pcbUuid, created.pcbUuid);
    assert.equal(
      docs.schematicUuid,
      created.schematicUuid
    );

    const h0 = scanTree(sourceDirectory);

    // 创建会话已由 withHeadlessSession 确认关闭。
    // 此处仅运行磁盘记录流校验，不对源工程重新开编辑器。
    const sourceFormat = await inspectProjectFormat(
      adapter,
      sourceFile
    );

    const sourceStreams = requireProbeStreams(
      "S",
      sourceFormat
    );

    assert.deepEqual(
      sourceFormat.profile,
      profile,
      "SOURCE_PROFILE_CHANGED_AFTER_CLOSE"
    );

    assert.deepEqual(
      scanTree(sourceDirectory),
      h0,
      "SOURCE_CHANGED_DURING_INITIAL_FORMAT_VALIDATION"
    );

    const workspace = createWorkspace(
      sourceFile,
      output
    );

    workspaceRoot = workspace.root;

    assert.equal(
      workspace.originalTreeSha256,
      h0.treeSha256
    );

    const tx = await workspace.transact({
      adapter,

      async write(scope: SessionScope) {
        await scope.assertLive();

        const profileW = readProjectProfile(
          scope.manifestPath
        );

        assert.deepEqual(profileW, profile);

        const format = await inspectProjectFormat(
          adapter,
          scope.manifestPath
        );

        const workingStreams = requireProbeStreams(
          "W",
          format
        );

        assert.deepEqual(
          workingStreams,
          sourceStreams,
          "WORKING_DOCUMENT_SET_CHANGED"
        );

        assert.deepEqual(
          format,
          sourceFormat,
          "WORKING_INITIAL_FORMAT_EVIDENCE_MISMATCH"
        );

        assert.deepEqual(
          scanTree(scope.directory),
          h0,
          "WORKING_COPY_CHANGED_ON_OPEN"
        );

        const before = await invoke<ProbeReadback>(
          adapter,
          scope.sid,
          READ,
          { name: slug }
        );

        compareDocumentIdentity(created, before);

        assert.equal(before.shapes.length, 1);

        const seedBefore = requireBox(before, 3, seed);

        assert.equal(
          seedBefore.id,
          seedShape.id,
          "SEED_ID_CHANGED_ON_COPY"
        );

        assert.deepEqual(
          scanTree(scope.directory),
          h0,
          "WORKING_COPY_CHANGED_DURING_PREFLIGHT"
        );

        scope.checkSource("A_BEFORE_SAVE");

        await scope.assertLive();

        const after = await invoke<ProbeReadback>(
          adapter,
          scope.sid,
          MODIFY,
          {
            name: slug,
            marker,
            seedId: seedBefore.id,
            projectUuid: before.projectUuid,
            pageUuid: before.pageUuid,
            schematicUuid: before.schematicUuid,
            pcbUuid: before.pcbUuid,
          }
        );

        compareDocumentIdentity(before, after);

        assert.equal(after.projectUuid, before.projectUuid);
        assert.equal(after.shapes.length, 2);

        requireBox(after, 3, seed);

        const added = requireBox(after, 11, marker);

        assert.notEqual(added.id, seedBefore.id);

        scope.checkSource("A_AFTER_SAVE");

        return {
          before,
          after,
          markerId: added.id,
          format,
        };
      },

      async verify(scope, writer) {
        await scope.assertLive();

        const profileC = readProjectProfile(
          scope.manifestPath
        );

        assert.deepEqual(
          profileC,
          profile,
          "COPIED_PROFILE_IDENTITY_CHANGED"
        );

        const candidateDisk = scanTree(scope.directory);

        const delta = diffTrees(h0, candidateDisk);

        assert(
          delta.modified.some(
            (name) => /\.epcb2$/i.test(name)
          ),
          "PCB_STREAM_NOT_PERSISTED"
        );

        const format = await inspectProjectFormat(
          adapter,
          scope.manifestPath
        );

        const candidateStreams = requireProbeStreams(
          "C",
          format
        );

        assert.deepEqual(
          candidateStreams,
          sourceStreams,
          "CANDIDATE_DOCUMENT_SET_CHANGED"
        );

        assert.deepEqual(
          format.profile,
          sourceFormat.profile,
          "CANDIDATE_PROFILE_IDENTITY_CHANGED"
        );

        const changedFiles = [
          ...delta.added,
          ...delta.removed,
          ...delta.modified,
        ];

        assert(
          !changedFiles.some(
            (name) => /\.esch2$/i.test(name)
          ),
          "PCB_ONLY_PROBE_UNEXPECTED_SCH_WRITE"
        );

        assert.equal(
          delta.modified.filter(
            (name) => /\.epcb2$/i.test(name)
          ).length,
          1,
          "PROBE_REQUIRES_ONE_MODIFIED_PCB_STREAM"
        );

        const sourcePcb = h0.entries.find(
          (e) =>
            e.kind === "file" &&
            /\.epcb2$/i.test(e.path)
        );

        assert(
          sourcePcb && sourcePcb.kind === "file",
          "SOURCE_PCB_DIGEST_MISSING"
        );

        const candidatePcb = candidateDisk.entries.find(
          (e) =>
            e.kind === "file" &&
            e.path === sourcePcb.path
        );

        assert(
          candidatePcb &&
            candidatePcb.kind === "file",
          "CANDIDATE_PCB_DIGEST_MISSING"
        );

        assert.notEqual(
          candidatePcb.sha256,
          sourcePcb.sha256,
          "PCB_DISK_DIGEST_UNCHANGED"
        );

        const reopened = await invoke<ProbeReadback>(
          adapter,
          scope.sid,
          READ,
          { name: slug }
        );

        compareDocumentIdentity(created, reopened);

        assert.equal(reopened.shapes.length, 2);

        const retained = requireBox(reopened, 3, seed);
        const observed = requireBox(reopened, 11, marker);

        assert.equal(
          retained.id,
          seedShape.id,
          "SEED_NOT_PERSISTED"
        );

        assert.equal(
          observed.id,
          writer.markerId,
          "MARKER_ID_NOT_PERSISTED"
        );

        scope.checkSource("B_AFTER_READBACK");

        return {
          passed: true as const,

          purpose: "COPY_ISOLATION_PROBE",

          hardwareReleaseEvaluated: false,

          sourceProjectUuid: created.projectUuid,
          workingProjectUuid: writer.after.projectUuid,
          candidateProjectUuid: reopened.projectUuid,

          projectUuidDistinctCount: new Set([
            created.projectUuid,
            writer.after.projectUuid,
            reopened.projectUuid,
          ]).size,

          documentIdentityPreserved: true,
          internalUuidRewriteAttempted: false,

          markerId: observed.id,
          marker,
          observed,
          retainedSeed: retained,

          pcbStreamChanged: true,

          pcbStreamEvidence: {
            relativePath: sourcePcb.path,

            beforeBytes: sourcePcb.bytes,
            afterBytes: candidatePcb.bytes,

            beforeSha256: sourcePcb.sha256,
            afterSha256: candidatePcb.sha256,

            schematicBytesUnchanged: true,
          },

          format,
        };
      },
    });

    const finalSource = scanTree(sourceDirectory);

    assert.deepEqual(
      finalSource,
      h0,
      "PROBE_FINAL_SOURCE_CHANGED"
    );

    assert(
      tx.audit.checkpoints.every(
        (c) => c.identical && c.changedBytes === 0
      ),
      "SOURCE_CHECKPOINT_FAILED"
    );

    const receipts = adapter.receipts;

    assert.equal(receipts.length, 3);

    assert.equal(
      new Set(receipts.map((r) => r.sessionId)).size,
      3,
      "PROBE_SESSION_REUSE"
    );

    assert(
      receipts.every(
        (r) =>
          r.closed &&
          r.headless &&
          r.origin === "cli"
      ),
      "SESSION_CLOSE_NOT_CONFIRMED"
    );

    assert(
      receipts[1]!.pathVerified &&
        receipts[2]!.pathVerified,
      "PROBE_SESSION_PATH_NOT_VERIFIED"
    );

    return {
      schemaVersion: "p0-2-copy-probe-v1",
      status: "PASS" as const,

      editorVersion: version,
      mode: mode.value.mode,

      sourceDirectory,
      workspaceRoot,
      resultDirectory: tx.resultDirectory,

      sourceTreeSha256Before: h0.treeSha256,
      sourceTreeSha256After: finalSource.treeSha256,

      sourceFileCount: h0.fileCount,
      originalChangedBytes: 0,

      workingTreeSha256: tx.audit.workingTreeSha256,
      candidateTreeSha256: tx.audit.candidateTreeSha256,
      resultTreeSha256: tx.audit.resultTreeSha256,

      sessions: receipts,

      modification: tx.audit.modification,

      checkpoints: tx.audit.checkpoints,

      identity: {
        source: created.projectUuid,
        working: tx.verification.workingProjectUuid,
        candidate: tx.verification.candidateProjectUuid,

        distinctCount:
          tx.verification.projectUuidDistinctCount,

        documentIdentityPreserved: true,
        internalUuidRewriteAttempted: false,
      },

      formatEvidence: {
        source: sourceFormat,
        workingBeforeWrite: tx.writer.format,
        candidateAfterReopen: tx.verification.format,

        primaryDocumentSetPreserved: true,
        internalDocumentUuidsPreserved: true,
      },

      pcbStreamEvidence:
        tx.verification.pcbStreamEvidence,

      verification: tx.verification,

      scope:
        "Fresh disposable project, copied folder format, single SCH/PCB, one PCB outline insertion",
    };
  } catch (error) {
    console.error(
      JSON.stringify({
        status: "PROBE_FAILED",
        sourceDirectory,
        workspaceRoot,
        sessions: adapter.receipts,
      }, null, 2)
    );

    throw error;
  }
}

if (isEntry(import.meta.url)) {
  const args = process.argv.slice(2);

  let bin: string | undefined;
  let out: string | undefined;

  try {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;

      if (arg === "--bin") {
        assert(!bin && args[i + 1], "INVALID_BIN_ARGUMENT");
        bin = args[++i];
      } else if (arg === "--out") {
        assert(!out && args[i + 1], "INVALID_OUT_ARGUMENT");
        out = args[++i];
      } else {
        throw new Error("UNKNOWN_PROBE_ARGUMENT:" + arg);
      }
    }

    const report = await probeCopyIsolation(bin, out);

    console.log(JSON.stringify(report, null, 2));

    process.exitCode = 0;
  } catch (error) {
    console.error(
      JSON.stringify({
        status: "EXECUTION_FAILED",
        message:
          error instanceof Error
            ? error.message
            : String(error),

        causes:
          error instanceof AggregateError
            ? error.errors.map((e) => String(e))
            : [],
      }, null, 2)
    );

    process.exitCode = 1;
  }
}

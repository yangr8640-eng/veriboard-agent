import assert from "node:assert/strict";

import {
  mkdtempSync,
} from "node:fs";

import {
  join,
  relative,
  resolve,
} from "node:path";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  LcedaCliAdapter,

  type SessionInfo,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  checkedDirectory,
  checkedRegular,
  copyTree,
  diffTrees,
  resolveProject,
  samePath,
  scanTree,
  sha256,
  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

import {
  pack,
} from "./pack.ts";

import {
  discover,
} from "./discovery.ts";

import {
  checkStudio,
} from "./studio-check.ts";

type Data = Record<string, any>;

function inventory(
  rows: readonly SessionInfo[]
) {
  const ids = new Set<string>();

  for (const row of rows) {
    assert(
      row &&
        typeof row.sessionId === "string" &&
        row.sessionId.length > 0 &&

        !ids.has(row.sessionId) &&

        (
          row.status === "alive" ||
          row.status === "closed"
        ),

      "P2_SESSION_INVENTORY_INVALID"
    );

    ids.add(row.sessionId);
  }

  const active = rows.filter(
    (row) => row.status === "alive"
  );

  return {
    users: active
      .filter(
        (row) =>
          row.origin === "user" &&
          row.headless === false
      )
      .map(
        (row) =>
          sha256(JSON.stringify([
            row.sessionId,
            row.renderId,
            row.path,
          ]))
      )
      .sort(),

    cli: active.filter(
      (row) =>
        row.origin === "cli" &&
        row.headless === true
    ),

    activeCount: active.length,
  };
}

function idleInventory(
  rows: readonly SessionInfo[]
) {
  const result = inventory(rows);

  assert.equal(
    result.cli.length,
    0,
    "P2_UNEXPECTED_ACTIVE_CLI_SESSION"
  );

  assert.equal(
    result.activeCount,
    result.users.length,
    "P2_UNCLASSIFIED_ACTIVE_SESSION"
  );

  return result.users;
}

function designFiles(
  tree: ReturnType<typeof scanTree>
) {
  const records = tree.entries.filter(
    (entry) =>
      entry.kind === "file" &&
      /\.(?:esch2|epcb2)$/i.test(entry.path)
  );

  assert(
    records.some(
      (entry) => /\.esch2$/i.test(entry.path)
    ) &&

    records.some(
      (entry) => /\.epcb2$/i.test(entry.path)
    ),

    "P2_DESIGN_FILES_REQUIRED"
  );

  return records;
}

function probeSource(
  source: string
): string {
  return source + "\n" + String.raw`
function p2Delay(ms) {
  return new Promise((resolve) =>
    eda.sys_Timer.setTimeoutTimer(
      "vb-p2-" + Math.random(),
      ms,
      resolve
    )
  );
}

await eda.dmt_Project.waitForReady();

let p2Pages = [];
let p2Boards = [];

for (let n = 0; n < 20; n++) {
  p2Pages = await eda.dmt_Schematic
    .getAllSchematicPagesInfo();

  p2Boards = await eda.dmt_Pcb
    .getAllPcbsInfo();

  if (
    Array.isArray(p2Pages) &&
    Array.isArray(p2Boards) &&
    p2Pages.length > 0 &&
    p2Boards.length > 0
  ) {
    break;
  }

  await p2Delay(500);
}

if (
  p2Pages.length !== 1 ||
  p2Boards.length !== 1
) {
  throw new Error("P2_B02_DOCUMENT_LAYOUT");
}

const p2Results = [];

function p2Ui(answer) {
  return {
    input(before, example, callback) {
      callback(answer);
      callback(undefined);
    },

    info() {},

    toast() {}
  };
}

function p2SameUniqueIds(a, b) {
  if (
    !Array.isArray(a) ||
    !Array.isArray(b) ||
    a.length === 0 ||
    a.length !== b.length
  ) {
    return false;
  }

  const left = new Set(a);
  const right = new Set(b);

  if (
    left.size !== a.length ||
    right.size !== b.length
  ) {
    return false;
  }

  for (const id of left) {
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      !right.has(id)
    ) {
      return false;
    }
  }

  return true;
}

function p2QuantizedAxisMatches(rpc, native) {
  if (
    !Number.isFinite(rpc) ||
    !Number.isFinite(native)
  ) {
    return false;
  }

  const expected =
    Math.round(native * 10 + 1e-10) / 10;

  return Number.isFinite(expected) &&
    rpc === expected;
}

function p2QuantizerControls() {
  const cases = [
    [496.4, 496.3587, true],
    [759.1, 759.0781, true],
    [799, 798.998, true],
    [438.4, 438.3589, true],
    [797.4, 797.378, true],

    [1.3, 1.25, true],
    [-1.2, -1.25, true],

    [1.2, 1.25, false],
    [-1.3, -1.25, false],

    [496.39, 496.3587, false],
    [496.3, 496.3587, false],

    [Number.NaN, 1, false],
    [1, Number.POSITIVE_INFINITY, false]
  ];

  return cases.every(
    (row) =>
      p2QuantizedAxisMatches(
        row[0],
        row[1]
      ) === row[2]
  );
}

async function p2NetworkWitness(name, viewport) {
  let stage = "RPC";

  try {
    const raw =
      await eda.pcb_Net.getAllPrimitivesByNet(name);

    if (!Array.isArray(raw)) {
      return {
        measured: false,
        stage
      };
    }

    const rawValid = raw.every(
      (p) =>
        p !== null &&
        typeof p === "object" &&

        typeof p.globalIndex === "string" &&
        p.globalIndex.length > 0 &&

        p.net === name &&

        typeof p.getState_PrimitiveId === "undefined"
    );

    if (!rawValid) {
      return {
        measured: false,
        stage: "RPC_SHAPE"
      };
    }

    const rpcIds = raw.map(
      (p) => p.globalIndex
    );

    function rawIdsOf(kind) {
      return raw
        .filter(
          (p) => p.pcbItemPrimitiveType === kind
        )
        .map(
          (p) => p.globalIndex
        );
    }

    const rpcTracks = rawIdsOf("Track");
    const rpcVias = rawIdsOf("Via");
    const rpcPads = rawIdsOf("Pad");

    const rawById = new Map(
      raw.map((p) => [p.globalIndex, p])
    );

    let verifiedAnchorCount = 0;

    let maximumAxisErrorMil = 0;

    let comparedAxisCount = 0;

    let quantizedAxisMatches = 0;

    let nativeAnchorsInViewport = 0;

    let rpcAnchorsInViewport = 0;

    const quantizerControlsPassed =
      p2QuantizerControls();

    function insideViewport(x, y) {
      return Boolean(
        viewport &&

        Number.isFinite(viewport.left) &&
        Number.isFinite(viewport.right) &&
        Number.isFinite(viewport.bottom) &&
        Number.isFinite(viewport.top) &&

        viewport.right > viewport.left &&
        viewport.top > viewport.bottom &&

        x >= viewport.left &&
        x <= viewport.right &&

        y >= viewport.bottom &&
        y <= viewport.top
      );
    }

    function comparePoint(point, x, y) {
      if (
        !point ||
        !Number.isFinite(point.x) ||
        !Number.isFinite(point.y) ||
        !Number.isFinite(x) ||
        !Number.isFinite(y)
      ) {
        throw new Error(
          "P2_NET_COORDINATE_INVALID"
        );
      }

      const dx = Math.abs(point.x - x);
      const dy = Math.abs(point.y - y);

      if (
        !Number.isFinite(dx) ||
        !Number.isFinite(dy)
      ) {
        throw new Error(
          "P2_NET_COORDINATE_OVERFLOW"
        );
      }

      maximumAxisErrorMil = Math.max(
        maximumAxisErrorMil,
        dx,
        dy
      );

      comparedAxisCount += 2;

      if (p2QuantizedAxisMatches(point.x, x)) {
        quantizedAxisMatches++;
      }

      if (p2QuantizedAxisMatches(point.y, y)) {
        quantizedAxisMatches++;
      }

      if (insideViewport(x, y)) {
        nativeAnchorsInViewport++;
      }

      if (insideViewport(point.x, point.y)) {
        rpcAnchorsInViewport++;
      }

      verifiedAnchorCount++;
    }

    stage = "TRACK";

    const tracks =
      await eda.pcb_PrimitiveLine.getAll();

    const trackIds = tracks
      .filter(
        (p) => p.getState_Net() === name
      )
      .map(
        (p) => p.getState_PrimitiveId()
      );

    stage = "TRACK_GEOMETRY";

    for (const track of tracks) {
      if (track.getState_Net() !== name) {
        continue;
      }

      const rpc = rawById.get(
        track.getState_PrimitiveId()
      );

      comparePoint(
        rpc?.start,
        track.getState_StartX(),
        track.getState_StartY()
      );

      comparePoint(
        rpc?.end,
        track.getState_EndX(),
        track.getState_EndY()
      );
    }

    stage = "VIA";

    const vias =
      await eda.pcb_PrimitiveVia.getAll();

    const viaIds = vias
      .filter(
        (p) => p.getState_Net() === name
      )
      .map(
        (p) => p.getState_PrimitiveId()
      );

    stage = "VIA_GEOMETRY";

    for (const via of vias) {
      if (via.getState_Net() !== name) {
        continue;
      }

      const rpc = rawById.get(
        via.getState_PrimitiveId()
      );

      comparePoint(
        rpc?.center,
        via.getState_X(),
        via.getState_Y()
      );
    }

    stage = "PAD";

    const components =
      await eda.pcb_PrimitiveComponent.getAll();

    const padIds = [];

    for (const component of components) {
      const pads =
        await eda.pcb_PrimitiveComponent
          .getAllPinsByPrimitiveId(
            component.getState_PrimitiveId()
          );

      for (const pad of pads) {
        if (pad.getState_Net() === name) {
          const id = pad.getState_PrimitiveId();

          padIds.push(id);

          const rpc = rawById.get(id);

          comparePoint(
            rpc?.center,
            pad.getState_X(),
            pad.getState_Y()
          );
        }
      }
    }

    const classifiedIds = [
      ...trackIds,
      ...viaIds,
      ...padIds
    ];

    stage = "SELECTED";

    const selected =
      await eda.pcb_SelectControl
        .getAllSelectedPrimitives_PrimitiveId();

    return {
      measured: true,

      verifiedAnchorCount,

      maximumAxisErrorMil,

      comparedAxisCount,

      quantizedAxisMatches,

      quantizerControlsPassed,

      nativeAnchorsInViewport,

      rpcAnchorsInViewport,

      rpcCount: rpcIds.length,

      rpcUniqueCount:
        new Set(rpcIds).size,

      rpcTracks: rpcTracks.length,
      rpcVias: rpcVias.length,
      rpcPads: rpcPads.length,

      classifiedTracks: trackIds.length,
      classifiedVias: viaIds.length,
      classifiedPads: padIds.length,

      selectedCount: selected.length,

      trackIdsExact:
        p2SameUniqueIds(rpcTracks, trackIds),

      viaIdsExact:
        p2SameUniqueIds(rpcVias, viaIds),

      padIdsExact:
        p2SameUniqueIds(rpcPads, padIds),

      classifiedIdsExact:
        p2SameUniqueIds(rpcIds, classifiedIds),

      selectedIdsExact:
        p2SameUniqueIds(rpcIds, selected),

      classifiedSelectionExact:
        p2SameUniqueIds(classifiedIds, selected)
    };
  } catch {
    return {
      measured: false,
      stage
    };
  }
}

async function p2Run(
  id,
  type,
  kind,
  value
) {
  const before = (
    await vbSelected(type)
  ).sort();

  const response = await vbCommand(
    type,
    kind,
    p2Ui(value)
  );

  const after = (
    await vbSelected(type)
  ).sort();

  const networkWitness = id === "H10"
    ? await p2NetworkWitness(
        value,
        response.result?.viewport
      )
    : null;

  p2Results.push({
    id,
    ok: response.ok,

    networkWitness,

    code: response.code || null,

    selectedCount: after.length,

    sameSelection:
      JSON.stringify(before) ===
        JSON.stringify(after),

    viewport:
      response.result?.viewport || null,

    candidateCount:
      response.result?.candidateCount ?? null,

    verifiedAnchorCount:
      response.result?.verifiedAnchorCount ?? null,

    summary:
      response.summary
        ? {
            pages: response.summary.pages,
            boards: response.summary.boards,
            components: response.summary.components
          }
        : null
  });
}

const p2SchTab =
  await eda.dmt_EditorControl.openDocument(
    p2Pages[0].uuid
  );

await eda.dmt_EditorControl.waitForDocumentReady(
  p2SchTab,
  30000
);

await p2Run("H01", 1, "summary");
await p2Run("H02", 1, "component", "U1");
await p2Run("H03", 1, "component", "U999999");
await p2Run("H04", 1, "component", undefined);

const p2PcbTab =
  await eda.dmt_EditorControl.openDocument(
    p2Boards[0].uuid
  );

await eda.dmt_EditorControl.waitForDocumentReady(
  p2PcbTab,
  30000
);

await p2Delay(1500);

await p2Run("H05", 3, "summary");

await p2Run("H06", 3, "component", "U1");
await p2Run("H07", 3, "component", "U999999");

await p2Run("H08", 3, "pad", "U1_1");
await p2Run("H09", 3, "pad", "U1_999999");

await p2Run("H10", 3, "net", "VBUS");

await p2Run(
  "H11",
  3,
  "net",
  "VBUS_P2_MISSING_999999"
);

await p2Run("H12", 3, "component", "U1");

return {
  cases: p2Results,

  exportedCallbacks:
    Object.keys(edaEsbuildExportName).sort()
};
`;
}

/**
 * JLCEDA Pro 4.1.128 网络裸 RPC 坐标量化。
 *
 * 输出步长 0.1 mil。
 * 理论半步长 0.05 mil。
 *
 * 额外 0.000001 mil 仅作为数值保护量。
 * 每个轴仍须符合宿主实际舍入公式。
 */
const RPC_COORDINATE_QUANTUM_MIL = 0.1;

const RPC_NUMERIC_GUARD_MIL = 0.000001;

const RPC_MAX_AXIS_ERROR_MIL =
  RPC_COORDINATE_QUANTUM_MIL / 2 +
  RPC_NUMERIC_GUARD_MIL;

function verifyCanvas(
  response: Data
) {
  const rows = response.cases as Data[];

  assert(Array.isArray(rows));

  assert.deepEqual(
    rows.map((row) => row.id),

    Array.from(
      { length: 12 },

      (_, i) =>
        "H" + String(i + 1).padStart(2, "0")
    )
  );

  assert.deepEqual(
    response.exportedCallbacks,

    [
      "vbPcbComponent",
      "vbPcbNet",
      "vbPcbPad",
      "vbPcbSummary",
      "vbSchComponent",
      "vbSchSummary",
      "vbStudioGuide",
    ]
  );

  for (const row of rows) {
    if (
      ["H03", "H07", "H09", "H11"]
        .includes(row.id)
    ) {
      assert.equal(row.ok, false, row.id);
      assert.equal(row.code, "NOT_FOUND", row.id);
      assert.equal(row.sameSelection, true, row.id);
      assert.equal(row.viewport, null, row.id);

      if (row.id === "H11") {
        assert.equal(
          row.selectedCount,

          27,

          "P2_NETWORK_MISS_LOST_SELECTION"
        );
      }

      continue;
    }

    if (row.id === "H04") {
      assert.equal(row.ok, false);
      assert.equal(row.code, "CANCELLED");
      assert.equal(row.sameSelection, true);

      continue;
    }

    assert.equal(
      row.ok,
      true,
      row.id + ":" + String(row.code)
    );

    if (row.id === "H01" || row.id === "H05") {
      assert.equal(row.summary.pages, 1);
      assert.equal(row.summary.boards, 1);
      assert(row.summary.components > 0);

      continue;
    }

    assert(
      Number.isSafeInteger(row.selectedCount) &&
        row.selectedCount > 0,

      row.id + "_EMPTY_SELECTION"
    );

    assert.equal(
      row.candidateCount,

      row.selectedCount,

      row.id + "_INCOMPLETE_SELECTION"
    );

    if (row.id !== "H10") {
      assert.equal(row.selectedCount, 1);
    }

    const v = row.viewport;

    assert(
      v &&
        [
          v.left,
          v.right,
          v.bottom,
          v.top,
          v.width,
          v.height,
        ].every(Number.isFinite) &&
        v.width > 0 &&
        v.height > 0,

      row.id + "_VIEWPORT_INVALID"
    );

    if (row.id === "H02") {
      assert(
        v.left <= 930 &&
          v.right >= 930 &&
          v.bottom <= 900 &&
          v.top >= 900 &&

          v.width < 500 &&
          v.height < 500,

        "P2_SCH_VIEWPORT_NOT_TIGHT"
      );
    }

    if (row.id === "H06" || row.id === "H12") {
      assert(
        v.left <= 788.608 &&
          v.right >= 788.608 &&
          v.bottom <= 1129.605 &&
          v.top >= 1129.605 &&

          v.width < 900 &&
          v.height < 900,

        "P2_COMPONENT_VIEWPORT_NOT_TIGHT"
      );
    }

    if (row.id === "H08") {
      assert(
        v.left <= 905.5 &&
          v.right >= 905.5 &&
          v.bottom <= 1039.1 &&
          v.top >= 1039.1 &&

          v.width < 300 &&
          v.height < 300,

        "P2_PAD_VIEWPORT_NOT_TIGHT"
      );
    }

    if (row.id === "H10") {
      assert.equal(
        row.selectedCount,

        27,

        "P2_VBUS_SELECTED_COUNT"
      );

      assert.equal(
        row.candidateCount,

        27,

        "P2_VBUS_CANDIDATE_COUNT"
      );

      assert.equal(
        row.verifiedAnchorCount,
        45,
        "P2_VBUS_VIEWPORT_ANCHORS"
      );

      assert(
        row.networkWitness?.measured === true,

        "P2_VBUS_GEOMETRY_UNMEASURED"
      );

      const {
        maximumAxisErrorMil,

        ...networkIdentity
      } = row.networkWitness;

      assert(
        Number.isFinite(maximumAxisErrorMil) &&

          maximumAxisErrorMil >= 0 &&

          maximumAxisErrorMil <=
            RPC_MAX_AXIS_ERROR_MIL,

        "P2_VBUS_RPC_COORDINATE_CONFLICT"
      );

      assert.equal(
        networkIdentity.quantizerControlsPassed,

        true,

        "P2_VBUS_QUANTIZER_CONTROL_FAILED"
      );

      assert.equal(
        networkIdentity.comparedAxisCount,

        90,

        "P2_VBUS_AXIS_COUNT"
      );

      assert.equal(
        networkIdentity.quantizedAxisMatches,

        networkIdentity.comparedAxisCount,

        "P2_VBUS_RPC_ROUNDING_CONFLICT"
      );

      assert.equal(
        networkIdentity.nativeAnchorsInViewport,

        45,

        "P2_VBUS_NATIVE_ANCHOR_CLIPPED"
      );

      assert.equal(
        networkIdentity.rpcAnchorsInViewport,

        45,

        "P2_VBUS_RPC_ANCHOR_CLIPPED"
      );

      assert.deepEqual(
        networkIdentity,

        {
          measured: true,

          verifiedAnchorCount: 45,

          comparedAxisCount: 90,

          quantizedAxisMatches: 90,

          quantizerControlsPassed: true,

          nativeAnchorsInViewport: 45,

          rpcAnchorsInViewport: 45,

          rpcCount: 27,

          rpcUniqueCount: 27,

          rpcTracks: 18,
          rpcVias: 4,
          rpcPads: 5,

          classifiedTracks: 18,
          classifiedVias: 4,
          classifiedPads: 5,

          selectedCount: 27,

          trackIdsExact: true,
          viaIdsExact: true,
          padIdsExact: true,

          classifiedIdsExact: true,

          selectedIdsExact: true,

          classifiedSelectionExact: true,
        },

        "P2_VBUS_THREE_WAY_IDENTITY"
      );

      assert(
        v.left <= 150 &&
          v.right >= 1050 &&
          v.bottom <= 550 &&
          v.top >= 1250 &&

          v.width < 1750 &&
          v.height < 1500,

        "P2_NET_VIEWPORT_CONFLICT"
      );
    }
  }

  return rows;
}

export async function runHeadless(
  args: readonly string[]
) {
  assert(
    args.length === 2 &&
      args[0] === "--bin" &&
      Boolean(args[1]),

    "P2_HEADLESS_ARGUMENTS"
  );

  const bin = checkedRegular(
    resolve(args[1]!)
  );

  const adapter = new LcedaCliAdapter(bin);

  const artifact = pack();

  const mother = resolveProject(
    join(
      ROOT,
      "fixtures",
      "mothers-3c",
      "v1",
      "vb-3c-mother-b02-1797101412533-v0"
    )
  );

  const original = scanTree(mother.directory);

  const parent = checkedDirectory(
    join(ROOT, ".cache", "p2", "headless"),
    true
  );

  const root = checkedDirectory(
    mkdtempSync(join(parent, "run-"))
  );

  const relativeRoot = relative(ROOT, root)
    .replaceAll("\\", "/");

  console.error(
    "[P2] evidence",
    relativeRoot
  );

  async function sessions() {
    const list = await adapter.listSessions();

    assert(
      list.ok && Array.isArray(list.value),

      "P2_SESSION_LIST_FAILED"
    );

    return list.value;
  }

  const initialRows = await sessions();

  const users = idleInventory(initialRows);

  const initialIds = new Set(
    initialRows.map((row) => row.sessionId)
  );

  const actualDiscoveryCount =
    discover(initialRows).length;

  const canvasDir = join(root, "canvas");

  const studioDir = join(root, "studio-input");

  const canvasBaseline = copyTree(
    mother.directory,
    canvasDir
  );

  const studioBaseline = copyTree(
    mother.directory,
    studioDir
  );

  assert.deepEqual(canvasBaseline, original);
  assert.deepEqual(studioBaseline, original);

  const canvas = resolveProject(canvasDir);
  const studioInput = resolveProject(studioDir);

  let ownedId: string | undefined;

  let canvasCases: Data[] = [];

  let observedCanvasCases = 0;

  let canvasVerified = false;

  let networkGeometry: Data | null = null;

  let studioResult: Data | undefined;

  let canvasChangedFiles: number | null = null;

  let verified = false;

  let closedSessions = 0;

  try {
    const mode = await adapter.queryMode();

    assert(
      mode.ok &&
        mode.value.mode === "HALF_OFFLINE",

      "P2_EDITOR_MODE_UNEXPECTED"
    );

    const response = await adapter.withHeadlessSession(
      async (sid) => {
        assert(
          !initialIds.has(sid),

          "P2_SESSION_ID_REUSED"
        );

        const rows = await sessions();

        const matching = rows.filter(
          (row) => row.sessionId === sid
        );

        assert.equal(matching.length, 1);

        const current = matching[0]!;

        assert(
          current.origin === "cli" &&
            current.headless === true &&
            current.status === "alive" &&

            typeof current.path === "string" &&

            samePath(
              current.path,
              canvas.manifestPath
            ),

          "P2_HEADLESS_SESSION_IDENTITY"
        );

        assert.deepEqual(
          inventory(rows).users,

          users,

          "P2_GUI_SESSION_DRIFT"
        );

        ownedId = sid;

        const result = await adapter.invokeCode<Data>(
          sid,

          probeSource(artifact.source),

          {
            timeoutMs: 120_000,

            maxColdStartRetries: 0,
          }
        );

        assert(
          result.ok,

          "P2_EDA_INVOKE_FAILED"
        );

        return result.value;
      },

      { path: canvas.manifestPath }
    );

    observedCanvasCases = Array.isArray(response.cases)
      ? response.cases.length
      : 0;

    writePrivate(
      join(root, "canvas-observations.json"),

      JSON.stringify(response, null, 2) + "\n"
    );

    assert(ownedId);

    const afterCanvas = await sessions();

    assert.deepEqual(
      idleInventory(afterCanvas),
      users
    );

    assert(
      afterCanvas.some(
        (row) =>
          row.sessionId === ownedId &&
          row.origin === "cli" &&
          row.headless === true &&
          row.status === "closed"
      ),

      "P2_CANVAS_SESSION_NOT_CLOSED"
    );

    closedSessions = 1;

    const canvasAfter = scanTree(canvasDir);

    assert.deepEqual(
      designFiles(canvasAfter),

      designFiles(canvasBaseline),

      "P2_CANVAS_DESIGN_BYTES_CHANGED"
    );

    const diff = diffTrees(
      canvasBaseline,
      canvasAfter
    );

    canvasChangedFiles =
      diff.added.length +
      diff.removed.length +
      diff.modified.length;

    writePrivate(
      join(root, "canvas-tree-diff.json"),

      JSON.stringify(diff, null, 2) + "\n"
    );

    const networkRow = Array.isArray(response.cases)
      ? response.cases.find(
          (row: Data) => row?.id === "H10"
        )
      : undefined;

    const witness = networkRow?.networkWitness;

    networkGeometry = {
      measured:
        witness?.measured === true,

      rpcQuantumMil:
        RPC_COORDINATE_QUANTUM_MIL,

      numericGuardMil:
        RPC_NUMERIC_GUARD_MIL,

      maximumAllowedAxisErrorMil:
        RPC_MAX_AXIS_ERROR_MIL,

      maximumObservedAxisErrorMil:
        witness?.maximumAxisErrorMil ?? null,

      verifiedAnchorCount:
        witness?.verifiedAnchorCount ?? null,

      comparedAxisCount:
        witness?.comparedAxisCount ?? null,

      quantizedAxisMatches:
        witness?.quantizedAxisMatches ?? null,

      quantizerControlsPassed:
        witness?.quantizerControlsPassed ?? null,

      nativeAnchorsInViewport:
        witness?.nativeAnchorsInViewport ?? null,

      rpcAnchorsInViewport:
        witness?.rpcAnchorsInViewport ?? null,
    };

    canvasCases = verifyCanvas(response);

    canvasVerified = true;

    assert.deepEqual(
      scanTree(mother.directory),

      original,

      "P2_ORIGINAL_CHANGED_AFTER_CANVAS"
    );

    const beforeStudioIds = new Set(
      afterCanvas.map((row) => row.sessionId)
    );

    studioResult = await checkStudio(
      {
        manifestPath: studioInput.manifestPath,

        treeSha256: studioBaseline.treeSha256,
      },

      join(root, "studio-work"),

      bin
    );

    assert.equal(
      studioResult.realAuditExecuted,
      true
    );

    assert.equal(
      studioResult.originalChangedBytes,
      0
    );

    assert.deepEqual(
      scanTree(studioDir),

      studioBaseline,

      "P2_STUDIO_SOURCE_DRIFT"
    );

    const afterStudio = await sessions();

    assert.deepEqual(
      idleInventory(afterStudio),

      users
    );

    const created = afterStudio.filter(
      (row) =>
        !beforeStudioIds.has(row.sessionId)
    );

    assert(
      created.length > 0 &&

      created.every(
        (row) =>
          row.origin === "cli" &&
          row.headless === true &&
          row.status === "closed"
      ),

      "P2_STUDIO_SESSION_ACCOUNTING"
    );

    if (studioResult.reportedOpenedSessions !== null) {
      assert.equal(
        studioResult.reportedOpenedSessions,

        created.length
      );
    }

    if (studioResult.reportedClosedSessions !== null) {
      assert.equal(
        studioResult.reportedClosedSessions,

        created.length
      );
    }

    closedSessions += created.length;

    verified = true;
  } finally {
    const finalRows = await sessions();

    const sourceUnchanged =
      scanTree(mother.directory).treeSha256 ===
        original.treeSha256;

    const studioUnchanged =
      scanTree(studioDir).treeSha256 ===
        studioBaseline.treeSha256;

    const finalUsers = idleInventory(finalRows);

    const userSessionsUnchanged =
      finalUsers.length === users.length &&

      finalUsers.every(
        (id, index) => id === users[index]
      );

    const evidence = {
      schemaVersion: "vb-p2-headless-v1",

      verified:
        verified &&
        canvasVerified &&
        sourceUnchanged &&
        studioUnchanged &&
        userSessionsUnchanged,

      archiveSha256: artifact.public.sha256,
      entrySha256: artifact.public.entrySha256,

      canvasCases: canvasCases.length,

      observedCanvasCases,

      canvasVerified,

      networkGeometry,

      userSessionsUnchanged,

      confirmedClosedSessions:
        closedSessions,

      userGuiSessions: users.length,

      discoveredGuiProjects:
        actualDiscoveryCount,

      realGuiDiscoveryPositiveObserved:
        actualDiscoveryCount > 0,

      userSessionInvocationPerformed: false,

      originalTreeSha256:
        original.treeSha256,

      originalChangedBytes:
        sourceUnchanged ? 0 : null,

      studioInputChangedBytes:
        studioUnchanged ? 0 : null,

      canvasCopyChangedFiles:
        canvasChangedFiles,

      studio:
        studioResult ?? null,

      directStudioPushSupported: false,

      guiImportVerified: false,

      headerMenuInteractionVerified: false,

      externalModelCalls: 0,

      hardwareRelease: "HOLD",
    };

    writePrivate(
      join(root, "progress.json"),

      JSON.stringify(evidence, null, 2) + "\n"
    );

    assert(
      sourceUnchanged,
      "P2_FROZEN_SOURCE_DRIFT"
    );

    assert(
      studioUnchanged,
      "P2_STUDIO_INPUT_DRIFT"
    );

    assert.deepEqual(
      finalUsers,

      users,

      "P2_GUI_SESSION_SET_CHANGED"
    );
  }

  console.log(
    JSON.stringify({
      phase: "P2-HEADLESS",

      verified,

      evidenceDirectory: relativeRoot,

      archiveSha256: artifact.public.sha256,

      canvasCases: canvasCases.length,

      studio: studioResult,

      confirmedClosedSessions: closedSessions,

      originalChangedBytes: 0,

      guiImportVerified: false,

      headerMenuInteractionVerified: false,

      directStudioPushSupported: false,

      externalModelCalls: 0,

      hardwareRelease: "HOLD",
    }, null, 2)
  );
}

import assert from "node:assert/strict";

import {
  READ_FINITE_STATE_JS_FN,
  READ_NATIVE_PCB_CHECK_JS_FN,
  type NativePcbCheck,
} from "../../../packages/jlc-adapter/src/index.ts";

import {
  BARRIER_HELPERS_JS,
} from "../../../packages/circuit-synthesis/src/execute.ts";

import type {
  FormatEvidence,
  ScopedLcedaAdapter,
  SessionScope,
} from "../../project-workspace/src/index.ts";

import {
  collectNativeEvidence,
  failed,
  measured,
  unmeasured,
  type Measurement,
  type NativeEvidence,
} from "./evidence.ts";

export interface DeviceIdentity {
  uuid: string;
  libraryUuid: string;
  name: string;
}

export interface ObservedSchPin {
  number: string;
  name: string;
  directNet: string | null;
  noConnected: boolean | null;
  x: number;
  y: number;
}

export interface ObservedSchPart {
  ref: string;
  primitiveId: string;
  uniqueId: string;

  component: DeviceIdentity;
  symbol: DeviceIdentity;
  footprint: DeviceIdentity;

  lcsc: string;
  mpn: string;
  value: string;

  componentType: string;

  x: number;
  y: number;
  rotation: number;

  mirror: boolean | null;

  addIntoPcb: boolean | null;
  addIntoBom: boolean | null;

  pins: ObservedSchPin[];
}

export interface ExportedPart {
  ref: string;
  lcsc: string;
  mpn: string;
  footprint: string;

  pins: Array<{
    number: string;
    name: string;
    net: string;
  }>;
}

export interface ObservedPad {
  primitiveId: string;
  padNumber: string;
  net: string;

  x: number;
  y: number;
  rotation: number;
  layer: number;

  hole: unknown;
  metallization: boolean | null;

  connectedCount: number | null;
}

export interface ObservedPcbPart {
  ref: string;
  primitiveId: string;
  uniqueId: string;

  component: DeviceIdentity;
  footprint: DeviceIdentity;

  lcsc: string;
  mpn: string;

  locked: boolean | null;

  x: number;
  y: number;
  rotation: number;
  layer: number;

  pads: ObservedPad[];
}

export interface ObservedTrace {
  id: string;
  net: string;
  layer: number;

  width: number;

  startX: number;
  startY: number;
  endX: number;
  endY: number;

  locked: boolean | null;
}

export interface ObservedVia {
  id: string;
  net: string;

  x: number;
  y: number;

  holeDiameter: number;
  diameter: number;

  locked: boolean | null;
}

export interface ObservedSchPage {
  uuid: string;
  schematicUuid: string;

  components: ObservedSchPart[];

  exported: ExportedPart[];
  protel: string;

  drc: Array<{
    rule: string;
    type: string;
  }> | null;

  drcError: string | null;
}

export interface ObservedPcb {
  uuid: string;

  components: ObservedPcbPart[];
  traces: ObservedTrace[];
  vias: ObservedVia[];

  stackup: unknown;

  native: NativePcbCheck | null;
  nativeError: string | null;

  unsupportedCopper: Record<string, number | null>;

  outlineBounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  } | null;

  outlineVerifiedRectangle: boolean;

  outlinePoints: Array<[number, number]>;
}

export interface ProductReadback {
  projectUuid: string;
  projectName: string;

  pages: ObservedSchPage[];
  pcbs: ObservedPcb[];

  allDocumentsMatched: boolean;

  documentErrors: Array<{
    kind: "SCH" | "PCB";
    uuid: string;
    message: string;
  }>;

  native: NativeEvidence;

  perDocument: {
    sch: Array<{
      uuid: string;
      drc: Measurement;
    }>;

    pcb: Array<{
      uuid: string;
      drc: Measurement;
      ratlines: Measurement;
    }>;
  };
}

const COMMON = `
function waitMs(ms) {
  return new Promise(r =>
    eda.sys_Timer.setTimeoutTimer(
      'vb-product-' + Math.random(),
      ms,
      r
    )
  );
}

${READ_FINITE_STATE_JS_FN}

${READ_NATIVE_PCB_CHECK_JS_FN}

${BARRIER_HELPERS_JS}

function must(value, message) {
  if (!value) throw new Error(message);
}

function list(value, message) {
  must(Array.isArray(value), message);
  return value;
}

function state(o, name) {
  const fn = o?.['getState_' + name];

  if (typeof fn !== 'function') return null;

  const result = fn.call(o);

  return result === undefined ? null : result;
}

function text(o, name) {
  const value = state(o, name);

  return value === null
    ? ''
    : String(value).trim();
}

function bool(o, name) {
  const value = state(o, name);

  return typeof value === 'boolean'
    ? value
    : null;
}

function finite(o, name) {
  return readFiniteState(
    o,
    'getState_' + name,
    name
  );
}

function identity(value) {
  const v = value || {};

  const nested =
    v.uuid && typeof v.uuid === 'object'
      ? v.uuid
      : null;

  return {
    uuid: String(
      nested ? nested.uuid || '' : v.uuid || ''
    ),

    libraryUuid: String(v.libraryUuid || ''),

    name: String(
      nested ? nested.name || '' : v.name || ''
    ),
  };
}

function primitiveId(o) {
  const id = text(o, 'PrimitiveId');

  must(id, 'PRIMITIVE_ID_MISSING');

  return id;
}

async function activate(uuid) {
  const tab =
    await eda.dmt_EditorControl.openDocument(uuid);

  must(tab, 'DOCUMENT_OPEN_FAILED:' + uuid);

  await eda.dmt_EditorControl.waitForDocumentReady(
    tab,
    30000
  );
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function requireProject(expectedUuid) {
  const p =
    await eda.dmt_Project.getCurrentProjectInfo();

  must(
    p &&
    typeof p.uuid === 'string' &&
    p.uuid === expectedUuid,
    'ACTIVE_PROJECT_CHANGED'
  );

  return p;
}
`;

export const PRODUCT_INVENTORY_JS = COMMON + `
const input = __CLI__.args;

const startedAt = Date.now();
const budgetMs = 75000;
const maxAttempts = 96;

let attempt = 0;
let projectReady = false;

let pages = [];
let pcbs = [];
let project = null;

let pinnedProjectUuid = null;

let lastStage = 'PROJECT_READY';
let lastSchType = 'NOT_OBSERVED';
let lastPcbType = 'NOT_OBSERVED';

let lastSchCount = -1;
let lastPcbCount = -1;

function elapsed() {
  return Math.max(
    0,
    Date.now() - startedAt
  );
}

function valueType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function transientInitialization(error) {
  const message = String(
    error?.message || error || ''
  );

  return (
    message.includes('尚未初始化') ||
    message.includes('NOT_READY') ||
    message.includes('DOCUMENT_NOT_READY')
  );
}

function validIds(ids) {
  return (
    Array.isArray(ids) &&
    ids.every(
      id =>
        typeof id === 'string' &&
        id.length > 0
    ) &&
    new Set(ids).size === ids.length
  );
}

must(
  validIds(input.pageIds) &&
  validIds(input.pcbIds),

  'INVALID_EXPECTED_INVENTORY'
);

function observeList(value, expectedIds, kind) {
  if (!Array.isArray(value)) {
    return false;
  }

  const ids = value.map(
    item => item?.uuid
  );

  must(
    validIds(ids),

    kind + '_INVENTORY_MALFORMED'
  );

  const expected = new Set(expectedIds);

  must(
    ids.every(id => expected.has(id)),

    kind + '_INVENTORY_UNEXPECTED_UUID'
  );

  return ids.length === expectedIds.length;
}

function pinProject(value) {
  if (
    !value ||
    typeof value.uuid !== 'string' ||
    !value.uuid.length
  ) {
    return false;
  }

  if (pinnedProjectUuid === null) {
    pinnedProjectUuid = value.uuid;
  }

  must(
    value.uuid === pinnedProjectUuid,

    'ACTIVE_PROJECT_CHANGED'
  );

  return true;
}

function timeoutError() {
  return new Error(
    'PRODUCT_INVENTORY_TIMEOUT:' +
    JSON.stringify({
      stage: lastStage,
      attempts: attempt,
      elapsedMs: elapsed(),

      schType: lastSchType,
      pcbType: lastPcbType,

      observedSch: lastSchCount,
      observedPcb: lastPcbCount,

      expectedSch: input.pageIds.length,
      expectedPcb: input.pcbIds.length,
    })
  );
}

let complete = false;

while (
  attempt < maxAttempts &&
  elapsed() < budgetMs
) {
  attempt++;

  try {
    if (!projectReady) {
      lastStage = 'PROJECT_READY';

      const ready =
        await eda.dmt_Project.waitForReady();

      if (ready === false) {
        throw new Error('PROJECT_NOT_READY');
      }

      projectReady = true;
    }

    if (elapsed() >= budgetMs) break;

    lastStage = 'PROJECT_INFORMATION';

    const before =
      await eda.dmt_Project.getCurrentProjectInfo();

    if (pinProject(before)) {
      lastStage = 'SCH_INVENTORY';

      const sch =
        await eda.dmt_Schematic
          .getAllSchematicPagesInfo();

      lastSchType = valueType(sch);

      lastSchCount = Array.isArray(sch)
        ? sch.length
        : -1;

      const schReady = observeList(
        sch,
        input.pageIds,
        'SCH'
      );

      if (elapsed() >= budgetMs) break;

      lastStage = 'PCB_INVENTORY';

      const pcb =
        await eda.dmt_Pcb.getAllPcbsInfo();

      lastPcbType = valueType(pcb);

      lastPcbCount = Array.isArray(pcb)
        ? pcb.length
        : -1;

      const pcbReady = observeList(
        pcb,
        input.pcbIds,
        'PCB'
      );

      if (schReady && pcbReady) {
        lastStage = 'PROJECT_RECHECK';

        const after =
          await eda.dmt_Project
            .getCurrentProjectInfo();

        if (
          pinProject(after) &&
          Array.isArray(after.data) &&
          elapsed() < budgetMs
        ) {
          pages = sch;
          pcbs = pcb;
          project = after;

          complete = true;
          break;
        }
      } else {
        lastStage = !schReady
          ? 'SCH_INVENTORY'
          : 'PCB_INVENTORY';
      }
    }
  } catch (error) {
    if (!transientInitialization(error)) {
      throw error;
    }

    projectReady = false;

    lastStage = 'INITIALIZATION_RETRY';
  }

  const remaining = budgetMs - elapsed();

  if (
    remaining <= 0 ||
    attempt >= maxAttempts
  ) break;

  const delay = attempt <= 5
    ? 400
    : attempt <= 15
      ? 650
      : 1000;

  await waitMs(
    Math.min(remaining, delay)
  );
}

if (!complete || !project) {
  throw timeoutError();
}

must(
  project.uuid === pinnedProjectUuid,
  'ACTIVE_PROJECT_CHANGED'
);

return {
  projectUuid: project.uuid,

  projectName: String(
    project.friendlyName || ''
  ),

  pages: pages.map(p => ({
    uuid: p.uuid,
    schematicUuid: p.parentSchematicUuid,
  })),

  pcbs: pcbs.map(p => ({
    uuid: p.uuid,
    parentProjectUuid: p.parentProjectUuid,
  })),

  boards: project.data
    .filter(b => b.itemType === 'Board')
    .map(b => ({
      schematicUuid: b.schematic?.uuid || null,

      pageIds: (b.schematic?.page || [])
        .map(p => p.uuid)
        .sort(),

      pcbUuid: b.pcb?.uuid || null,

      parentProjectUuid:
        b.parentProjectUuid || null,
    })),
};
`;

const INVENTORY = PRODUCT_INVENTORY_JS;

const READ_SCH = COMMON + `
const a = __CLI__.args;

await requireProject(a.projectUuid);

await activate(a.uuid);

await ensureSchAllDocsConsistent(30000);

const components = [];

for (const c of list(
  await eda.sch_PrimitiveComponent.getAll(),
  'SCH_COMPONENTS_UNAVAILABLE'
)) {
  const ref = text(c, 'Designator');

  const componentType =
    text(c, 'ComponentType').toLowerCase();

  if (
    componentType === 'sheet' ||
    componentType === 'netport' ||
    componentType === 'netflag'
  ) continue;

  if (!ref && componentType !== 'part') continue;

  const id = primitiveId(c);

  const other = state(c, 'OtherProperty') || {};

  const pins = list(
    await eda.sch_PrimitiveComponent
      .getAllPinsByPrimitiveId(id),
    'SCH_PINS_UNAVAILABLE:' + ref
  ).map(p => ({
    number: text(p, 'PinNumber'),
    name: text(p, 'PinName'),

    directNet:
      state(p, 'Net') === null
        ? null
        : text(p, 'Net'),

    noConnected: bool(p, 'NoConnected'),

    x: finite(p, 'X'),
    y: finite(p, 'Y'),
  }));

  pins.sort(
    (x, y) => compareText(x.number, y.number)
  );

  components.push({
    ref,
    primitiveId: id,

    uniqueId: text(c, 'UniqueId'),

    component: identity(state(c, 'Component')),
    symbol: identity(state(c, 'Symbol')),
    footprint: identity(state(c, 'Footprint')),

    lcsc: text(c, 'SupplierId').toUpperCase(),
    mpn: text(c, 'ManufacturerId'),

    value: String(
      other.Value ?? text(c, 'Name')
    ),

    componentType,

    x: finite(c, 'X'),
    y: finite(c, 'Y'),

    rotation: finite(c, 'Rotation'),

    mirror: bool(c, 'Mirror'),

    addIntoPcb: bool(c, 'AddIntoPcb'),
    addIntoBom: bool(c, 'AddIntoBom'),

    pins,
  });
}

components.sort(
  (x, y) => compareText(x.ref, y.ref)
);

const jf =
  await eda.sch_ManufactureData.getNetlistFile(
    'VB_PRODUCT_JLC',
    'JLCEDA'
  );

const pf =
  await eda.sch_ManufactureData.getNetlistFile(
    'VB_PRODUCT_PROTEL',
    'Protel2'
  );

must(
  jf && typeof jf.text === 'function' &&
  pf && typeof pf.text === 'function',
  'SCH_NETLIST_EXPORT_UNAVAILABLE'
);

const jlc = JSON.parse(await jf.text());

const protel = await pf.text();

must(
  jlc.components &&
  typeof jlc.components === 'object' &&
  typeof protel === 'string',
  'SCH_NETLIST_EXPORT_INVALID'
);

const exported = Object.values(jlc.components)
  .map(c => {
    const props = c.props || {};

    must(
      c.pinInfoMap &&
      typeof c.pinInfoMap === 'object',
      'JLC_PIN_MAP_MISSING'
    );

    const pins = Object.entries(c.pinInfoMap)
      .map(([key, p]) => {
        must(
          String(p.number) === key &&
          typeof p.net === 'string',
          'JLC_PIN_MAP_INVALID'
        );

        return {
          number: key,
          name: String(p.name || ''),
          net: p.net.trim(),
        };
      })
      .sort(
        (x, y) => compareText(x.number, y.number)
      );

    return {
      ref: String(props.Designator || '').trim(),

      lcsc: String(
        props['Supplier Part'] || ''
      ).trim().toUpperCase(),

      mpn: String(
        props['Manufacturer Part'] || ''
      ).trim(),

      footprint: String(
        props.Footprint || ''
      ).trim(),

      pins,
    };
  })
  .sort(
    (x, y) => compareText(x.ref, y.ref)
  );

let drc = null;
let drcError = null;

try {
  const checks = list(
    await eda.sch_Drc.check(true, false, true),
    'SCH_DRC_INVALID'
  );

  drc = checks.map(v => ({
    rule: String(
      v.rule || v.errorObjType || 'UNKNOWN'
    ),

    type: String(
      v.errorType || v.type || 'UNKNOWN'
    ),
  }));
} catch (e) {
  drcError = String(
    e?.message || e
  ).slice(0, 500);
}

await requireProject(a.projectUuid);

return {
  uuid: a.uuid,
  schematicUuid: a.schematicUuid,

  components,
  exported,
  protel,

  drc,
  drcError,
};
`;

const READ_PCB = COMMON + `
const a = __CLI__.args;

await requireProject(a.projectUuid);

await activate(a.uuid);
await waitMs(1500);

const stackup =
  await eda.pcb_Layer.getStackup();

const copper = new Set(
  Array.isArray(stackup?.layers)
    ? stackup.layers
        .filter(l => l.kind === 'copper')
        .map(l => l.layerId)
    : []
);

const components = [];

for (const c of list(
  await eda.pcb_PrimitiveComponent.getAll(),
  'PCB_COMPONENTS_UNAVAILABLE'
)) {
  const ref = text(c, 'Designator');
  const id = primitiveId(c);

  const pads = [];

  for (const p of list(
    await eda.pcb_PrimitiveComponent
      .getAllPinsByPrimitiveId(id),
    'PCB_PADS_UNAVAILABLE:' + ref
  )) {
    let connectedCount = null;

    if (
      typeof p.getConnectedPrimitives === 'function'
    ) {
      const connected =
        await p.getConnectedPrimitives();

      if (Array.isArray(connected)) {
        connectedCount = connected.length;
      }
    }

    const net = state(p, 'Net');

    must(
      typeof net === 'string',
      'PCB_PAD_NET_UNAVAILABLE:' + ref
    );

    pads.push({
      primitiveId: primitiveId(p),

      padNumber: text(p, 'PadNumber'),
      net: net.trim(),

      x: finite(p, 'X'),
      y: finite(p, 'Y'),
      rotation: finite(p, 'Rotation'),
      layer: finite(p, 'Layer'),

      hole: state(p, 'Hole'),

      metallization:
        bool(p, 'Metallization'),

      connectedCount,
    });
  }

  pads.sort((x, y) =>
    compareText(x.padNumber, y.padNumber) ||
    x.x - y.x ||
    x.y - y.y ||
    compareText(x.primitiveId, y.primitiveId)
  );

  components.push({
    ref,

    primitiveId: id,

    uniqueId: text(c, 'UniqueId'),

    component: identity(state(c, 'Component')),
    footprint: identity(state(c, 'Footprint')),

    lcsc: text(c, 'SupplierId').toUpperCase(),
    mpn: text(c, 'ManufacturerId'),

    locked: bool(c, 'PrimitiveLock'),

    x: finite(c, 'X'),
    y: finite(c, 'Y'),
    rotation: finite(c, 'Rotation'),
    layer: finite(c, 'Layer'),

    pads,
  });
}

components.sort(
  (x, y) => compareText(x.ref, y.ref)
);

const traces = [];

for (const line of list(
  await eda.pcb_PrimitiveLine.getAll(),
  'PCB_LINES_UNAVAILABLE'
)) {
  const layer = finite(line, 'Layer');

  if (copper.size && !copper.has(layer)) {
    continue;
  }

  const width = finite(line, 'LineWidth');

  must(width > 0, 'PCB_WIDTH_NONPOSITIVE');

  traces.push({
    id: primitiveId(line),
    net: text(line, 'Net'),

    layer,
    width,

    startX: finite(line, 'StartX'),
    startY: finite(line, 'StartY'),
    endX: finite(line, 'EndX'),
    endY: finite(line, 'EndY'),

    locked: bool(line, 'PrimitiveLock'),
  });
}

traces.sort(
  (x, y) => compareText(x.id, y.id)
);

const vias = [];

for (const via of list(
  await eda.pcb_PrimitiveVia.getAll(),
  'PCB_VIAS_UNAVAILABLE'
)) {
  const holeDiameter =
    finite(via, 'HoleDiameter');

  const diameter = finite(via, 'Diameter');

  must(
    holeDiameter > 0 &&
    diameter > holeDiameter,
    'PCB_VIA_DIMENSIONS_INVALID'
  );

  vias.push({
    id: primitiveId(via),
    net: text(via, 'Net'),

    x: finite(via, 'X'),
    y: finite(via, 'Y'),

    holeDiameter,
    diameter,

    locked: bool(via, 'PrimitiveLock'),
  });
}

vias.sort(
  (x, y) => compareText(x.id, y.id)
);

const unsupportedCopper = {};

for (const kind of [
  'Pour', 'Arc', 'Fill', 'Region', 'Polyline'
]) {
  const api = eda['pcb_Primitive' + kind];

  if (
    !copper.size ||
    typeof api?.getAll !== 'function'
  ) {
    unsupportedCopper[kind] = null;
    continue;
  }

  const values = list(
    await api.getAll(),
    'COPPER_INVENTORY_INVALID:' + kind
  );

  let count = 0;
  let complete = true;

  for (const item of values) {
    const layer = state(item, 'Layer');

    if (!Number.isSafeInteger(layer)) {
      complete = false;
    } else if (copper.has(layer)) {
      count++;
    }
  }

  unsupportedCopper[kind] =
    complete ? count : null;
}

const outlinePoints = [];

let outlineCount = 0;
let outlineReadable = true;

for (const p of list(
  await eda.pcb_PrimitivePolyline.getAll(),
  'PCB_OUTLINE_ENUMERATION_FAILED'
)) {
  if (finite(p, 'Layer') !== 11) continue;

  outlineCount++;

  try {
    const polygon = p.getState_Polygon();

    const src =
      typeof polygon?.getSource === 'function'
        ? await polygon.getSource()
        : polygon?.polygonSource || polygon;

    must(
      Array.isArray(src),
      'OUTLINE_SOURCE_INVALID'
    );

    for (let i = 0; i < src.length;) {
      if (typeof src[i] === 'string') {
        must(
          ['L', 'M', 'Z'].includes(src[i]),
          'UNSUPPORTED_OUTLINE_COMMAND'
        );

        i++;
        continue;
      }

      const x = src[i++];
      const y = src[i++];

      must(
        Number.isFinite(x) &&
        Number.isFinite(y),
        'OUTLINE_POINT_INVALID'
      );

      outlinePoints.push([x, y]);
    }
  } catch {
    outlineReadable = false;
  }
}

let outlineBounds = null;
let outlineVerifiedRectangle = false;

if (
  outlineReadable &&
  outlineCount === 1 &&
  outlinePoints.length >= 4
) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const [x, y] of outlinePoints) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }

  if (minX < maxX && minY < maxY) {
    outlineBounds = {
      minX,
      minY,
      maxX,
      maxY,
    };

    const q = [...outlinePoints];

    if (
      q.length === 5 &&
      q[0][0] === q[4][0] &&
      q[0][1] === q[4][1]
    ) q.pop();

    const corners = new Set(
      q.map(([x, y]) => x + ',' + y)
    );

    outlineVerifiedRectangle =
      q.length === 4 &&
      corners.size === 4 &&
      q.every(([x, y], i) => {
        const next = q[(i + 1) % q.length];

        return (
          (x === minX || x === maxX) &&
          (y === minY || y === maxY) &&
          ((x === next[0]) !== (y === next[1]))
        );
      });
  }
}

let native = null;
let nativeError = null;

try {
  const first = await readNativePcbCheck();

  if (first.passed) {
    await waitMs(500);

    const second = await readNativePcbCheck();

    native = second;

    if (!second.passed) {
      nativeError = 'NATIVE_ZERO_NOT_STABLE';
    }
  } else {
    native = first;
  }
} catch (error) {
  nativeError = String(
    error?.message || error
  ).slice(0, 500);
}

await requireProject(a.projectUuid);

return {
  uuid: a.uuid,

  stackup,

  components,
  traces,
  vias,

  native,
  nativeError,

  unsupportedCopper,

  outlineBounds,
  outlinePoints,
  outlineVerifiedRectangle,
};
`;

interface ProjectInventory {
  projectUuid: string;
  projectName: string;

  pages: Array<{
    uuid: string;
    schematicUuid: string;
  }>;

  pcbs: Array<{
    uuid: string;
    parentProjectUuid: string;
  }>;

  boards: Array<{
    schematicUuid: string | null;
    pageIds: string[];
    pcbUuid: string | null;
    parentProjectUuid: string | null;
  }>;
}

async function executeRead<T>(
  adapter: ScopedLcedaAdapter,
  scope: SessionScope,
  body: string,
  args: Record<string, unknown>
): Promise<T> {
  await scope.assertLive();

  const result = await adapter.invokeCode<T>(
    scope.sid,
    body,
    {
      args,
      timeoutMs:
        body === INVENTORY
          ? 100_000
          : 240_000,
      maxColdStartRetries: 0,
    }
  );

  if (!result.ok) {
    throw new Error(
      result.error.code +
        ":" +
        result.error.message
    );
  }

  assert(
    result.value !== null &&
      result.value !== undefined,
    "PRODUCT_READ_EMPTY"
  );

  return result.value;
}

function documentError(error: unknown): string {
  return (
    error instanceof Error
      ? error.message
      : String(error)
  ).slice(0, 600);
}

function rethrowLifecycle(error: unknown): void {
  if (
    error instanceof Error &&
    /SESSION_|ACTIVE_PROJECT_CHANGED|CLI timed out|UNSAFE_SESSION/.test(
      error.message
    )
  ) {
    throw error;
  }
}

function pcbEvidence(pcb: ObservedPcb) {
  return collectNativeEvidence(
    {
      pcbUuid: pcb.uuid,
      nativePcb: pcb.native,

      ...(pcb.native
        ? {
            pcbDrcViolationCount:
              pcb.native.totalCount,

            ratlineCount:
              pcb.native.ratlines,
          }
        : {}),
    },
    {
      includeSchWarnings: true,

      ...(pcb.nativeError
        ? { pcbError: pcb.nativeError }
        : {}),
    }
  );
}

export function aggregateNativeReadback(
  pages: readonly ObservedSchPage[],
  pcbs: readonly ObservedPcb[],
  complete: boolean
): NativeEvidence {
  if (
    !complete ||
    pages.length !== 1 ||
    pcbs.length !== 1
  ) {
    const reason = !complete
      ? "DOCUMENT_READBACK_INCOMPLETE"
      : "MULTI_DOCUMENT_AGGREGATION_UNPROVEN";

    return {
      schDrc: unmeasured(reason),
      pcbDrc: unmeasured(reason),
      ratlines: unmeasured(reason),
      schWarningsIncluded: false,
      strictPcbPassed: false,
      complete: false,
      passed: false,
    };
  }

  const page = pages[0]!;
  const pcb = pcbs[0]!;

  return collectNativeEvidence(
    {
      schPageUuid: page.uuid,
      pcbUuid: pcb.uuid,

      ...(page.drc
        ? {
            schDrcViolations: page.drc.map((v) => ({
              ...v,
              detail: "",
            })),
          }
        : {}),

      nativePcb: pcb.native,

      ...(pcb.native
        ? {
            pcbDrcViolationCount:
              pcb.native.totalCount,
            ratlineCount: pcb.native.ratlines,
          }
        : {}),
    },
    {
      includeSchWarnings: true,

      ...(page.drcError
        ? { schError: page.drcError }
        : {}),

      ...(pcb.nativeError
        ? { pcbError: pcb.nativeError }
        : {}),
    }
  );
}

export async function readProductProject(
  adapter: ScopedLcedaAdapter,
  scope: SessionScope,
  format: FormatEvidence
): Promise<ProductReadback> {
  assert(
    format.manifestPassed &&
      format.passed,
    "PRODUCT_FORMAT_REQUIRED"
  );

  const profile = format.profile;

  const inventory = await executeRead<ProjectInventory>(
    adapter,
    scope,
    INVENTORY,
    {
      pageIds: profile.sheets.map((s) => s.uuid),
      pcbIds: profile.pcbs.map((p) => p.uuid),
    }
  );

  assert.equal(
    inventory.projectName,
    profile.name,
    "PRODUCT_PROJECT_NAME_MISMATCH"
  );

  assert.deepEqual(
    inventory.pages.map((p) => p.uuid).sort(),
    profile.sheets.map((p) => p.uuid).sort(),
    "PRODUCT_PAGE_INVENTORY_MISMATCH"
  );

  assert.deepEqual(
    inventory.pcbs.map((p) => p.uuid).sort(),
    profile.pcbs.map((p) => p.uuid).sort(),
    "PRODUCT_PCB_INVENTORY_MISMATCH"
  );

  for (const page of inventory.pages) {
    assert(
      profile.sheets.some(
        (p) =>
          p.uuid === page.uuid &&
          p.schematicUuid === page.schematicUuid
      ),
      "PRODUCT_PAGE_PARENT_MISMATCH"
    );
  }

  for (const pcb of inventory.pcbs) {
    assert.equal(
      pcb.parentProjectUuid,
      inventory.projectUuid,
      "PRODUCT_PCB_PARENT_MISMATCH"
    );
  }

  const relationChecks = profile.boards.every(
    (board) => {
      const sch = profile.schematics.filter(
        (s) => s.board === board
      );

      const pcb = profile.pcbs.filter(
        (p) => p.board === board
      );

      if (sch.length !== 1 || pcb.length !== 1) {
        return false;
      }

      const expectedPages = profile.sheets
        .filter(
          (p) => p.schematicUuid === sch[0]!.uuid
        )
        .map((p) => p.uuid)
        .sort();

      return inventory.boards.some(
        (b) =>
          b.schematicUuid === sch[0]!.uuid &&
          b.pcbUuid === pcb[0]!.uuid &&
          b.parentProjectUuid ===
            inventory.projectUuid &&
          JSON.stringify(b.pageIds) ===
            JSON.stringify(expectedPages)
      );
    }
  );

  const matched =
    inventory.boards.length === profile.boards.length &&
    relationChecks;

  const pages: ObservedSchPage[] = [];
  const pcbs: ObservedPcb[] = [];

  const documentErrors: ProductReadback["documentErrors"] = [];

  for (const page of inventory.pages) {
    try {
      const result = await executeRead<ObservedSchPage>(
        adapter,
        scope,
        READ_SCH,
        {
          projectUuid: inventory.projectUuid,
          uuid: page.uuid,
          schematicUuid: page.schematicUuid,
        }
      );

      assert.equal(result.uuid, page.uuid);

      pages.push(result);
    } catch (error) {
      rethrowLifecycle(error);

      documentErrors.push({
        kind: "SCH",
        uuid: page.uuid,
        message: documentError(error),
      });
    }
  }

  for (const pcb of inventory.pcbs) {
    try {
      const result = await executeRead<ObservedPcb>(
        adapter,
        scope,
        READ_PCB,
        {
          projectUuid: inventory.projectUuid,
          uuid: pcb.uuid,
        }
      );

      assert.equal(result.uuid, pcb.uuid);

      pcbs.push(result);
    } catch (error) {
      rethrowLifecycle(error);

      documentErrors.push({
        kind: "PCB",
        uuid: pcb.uuid,
        message: documentError(error),
      });
    }
  }

  const complete =
    matched &&
    documentErrors.length === 0 &&
    pages.length === profile.sheets.length &&
    pcbs.length === profile.pcbs.length;

  return {
    projectUuid: inventory.projectUuid,
    projectName: inventory.projectName,

    pages,
    pcbs,

    allDocumentsMatched: complete,

    documentErrors,

    native: aggregateNativeReadback(
      pages,
      pcbs,
      complete
    ),

    perDocument: {
      sch: inventory.pages.map((p) => {
        const row = pages.find(
          (s) => s.uuid === p.uuid
        );

        return {
          uuid: p.uuid,

          drc: row?.drc
            ? measured(row.drc.length)
            : failed(
                row?.drcError ??
                  "SCH_DOCUMENT_READ_FAILED"
              ),
        };
      }),

      pcb: inventory.pcbs.map((p) => {
        const row = pcbs.find(
          (s) => s.uuid === p.uuid
        );

        const evidence = row
          ? pcbEvidence(row)
          : null;

        return {
          uuid: p.uuid,

          drc:
            evidence?.pcbDrc ??
            failed("PCB_DOCUMENT_READ_FAILED"),

          ratlines:
            evidence?.ratlines ??
            failed("PCB_DOCUMENT_READ_FAILED"),
        };
      }),
    },
  };
}

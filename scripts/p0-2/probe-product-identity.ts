#!/usr/bin/env node

import assert from "node:assert/strict";

import { join } from "node:path";

import {
  createWorkspace,
  ScopedLcedaAdapter,
  inspectProjectFormat,
  writePrivate,
} from "../../apps/project-workspace/src/index.ts";

import {
  BARRIER_HELPERS_JS,
} from "../../packages/circuit-synthesis/src/execute.ts";

import {
  READ_FINITE_STATE_JS_FN,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  ROOT,
  isEntry,
} from "../p0-1/common.ts";

const IDENTITY_JS = `
function waitMs(ms) {
  return new Promise(r =>
    eda.sys_Timer.setTimeoutTimer(
      'vb-p02-id-' + Math.random(),
      ms,
      r
    )
  );
}

${BARRIER_HELPERS_JS}

${READ_FINITE_STATE_JS_FN}

function required(value, code) {
  if (!value) throw new Error(code);
}

function array(value, code) {
  required(Array.isArray(value), code);
  return value;
}

function get(obj, key) {
  const method = obj?.['getState_' + key];

  if (typeof method !== 'function') {
    return null;
  }

  const value = method.call(obj);

  return value === undefined ? null : value;
}

function text(obj, key) {
  const value = get(obj, key);

  return value === null
    ? ''
    : String(value).trim();
}

function stateMethods(obj) {
  const result = new Set();

  let proto = obj;

  for (let i = 0; proto && i < 8; i++) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (key.startsWith('getState_')) {
        result.add(key);
      }
    }

    proto = Object.getPrototypeOf(proto);
  }

  return [...result].sort();
}

async function activate(uuid) {
  const tab =
    await eda.dmt_EditorControl.openDocument(uuid);

  required(tab, 'DOCUMENT_OPEN_FAILED');

  await eda.dmt_EditorControl.waitForDocumentReady(
    tab,
    30000
  );
}

await eda.dmt_Project.waitForReady();

const expectation = __CLI__.args;

let pages = [];
let pcbs = [];

for (let attempt = 0; attempt < 20; attempt++) {
  pages = array(
    await eda.dmt_Schematic.getAllSchematicPagesInfo(),
    'PAGE_LIST_UNAVAILABLE'
  );

  pcbs = array(
    await eda.dmt_Pcb.getAllPcbsInfo(),
    'PCB_LIST_UNAVAILABLE'
  );

  if (
    pages.length === expectation.pageUuids.length &&
    pcbs.length === expectation.pcbUuids.length
  ) {
    break;
  }

  await waitMs(600);
}

const pageIds = pages.map(p => p.uuid).sort();
const pcbIds = pcbs.map(p => p.uuid).sort();

required(
  JSON.stringify(pageIds) ===
    JSON.stringify([...expectation.pageUuids].sort()),
  'PAGE_INVENTORY_MISMATCH'
);

required(
  JSON.stringify(pcbIds) ===
    JSON.stringify([...expectation.pcbUuids].sort()),
  'PCB_INVENTORY_MISMATCH'
);

const project =
  await eda.dmt_Project.getCurrentProjectInfo();

required(
  typeof project?.uuid === 'string' &&
  project.uuid.length > 0 &&
  project.friendlyName === expectation.name,
  'PROJECT_IDENTITY_MISMATCH'
);

const result = {
  projectUuid: project.uuid,

  boardRelations: (project.data || [])
    .filter(b => b.itemType === 'Board')
    .map(b => ({
      name: b.name,
      schematicUuid: b.schematic?.uuid || null,

      pageUuids: (b.schematic?.page || [])
        .map(p => p.uuid)
        .sort(),

      pcbUuid: b.pcb?.uuid || null,
    })),

  pages: [],
  pcbs: [],
};

for (const page of pages) {
  await activate(page.uuid);

  await ensureSchAllDocsConsistent(30000);

  const components = [];

  const all = array(
    await eda.sch_PrimitiveComponent.getAll(),
    'SCH_COMPONENTS_UNAVAILABLE'
  );

  for (const c of all) {
    const ref = text(c, 'Designator');

    if (!ref) continue;

    const type = text(c, 'ComponentType');

    if (
      type === 'sheet' ||
      type === 'netflag' ||
      type === 'netport'
    ) continue;

    const id = text(c, 'PrimitiveId');

    required(id, 'SCH_COMPONENT_ID_MISSING');

    const pins = array(
      await eda.sch_PrimitiveComponent
        .getAllPinsByPrimitiveId(id),
      'SCH_PIN_LIST_UNAVAILABLE'
    );

    const other = get(c, 'OtherProperty') || {};

    components.push({
      ref,
      type,
      primitiveId: id,

      uniqueId: get(c, 'UniqueId'),

      component: get(c, 'Component'),
      symbol: get(c, 'Symbol'),
      footprint: get(c, 'Footprint'),

      lcsc: text(c, 'SupplierId'),
      mpn: text(c, 'ManufacturerId'),
      name: text(c, 'Name'),

      value: other.Value ?? null,

      addIntoBom: get(c, 'AddIntoBom'),
      addIntoPcb: get(c, 'AddIntoPcb'),

      x: readFiniteState(
        c, 'getState_X', ref + '.x'
      ),

      y: readFiniteState(
        c, 'getState_Y', ref + '.y'
      ),

      rotation: readFiniteState(
        c, 'getState_Rotation', ref + '.rotation'
      ),

      pins: pins.map(p => ({
        number: text(p, 'PinNumber'),
        name: text(p, 'PinName'),
        net: get(p, 'Net'),

        noConnected: get(p, 'NoConnected'),

        x: readFiniteState(
          p, 'getState_X', ref + '.pin.x'
        ),

        y: readFiniteState(
          p, 'getState_Y', ref + '.pin.y'
        ),
      })),
    });
  }

  const jlcFile =
    await eda.sch_ManufactureData.getNetlistFile(
      'VB_P02_IDENTITY_JLC',
      'JLCEDA'
    );

  required(
    jlcFile &&
    typeof jlcFile.text === 'function',
    'JLC_NETLIST_UNAVAILABLE'
  );

  const jlc = JSON.parse(await jlcFile.text());

  required(
    jlc.components &&
    typeof jlc.components === 'object',
    'JLC_COMPONENT_MAP_UNAVAILABLE'
  );

  const exported = Object.values(jlc.components)
    .map(c => ({
      ref: c.props?.Designator ?? null,

      lcsc: c.props?.['Supplier Part'] ?? null,
      mpn: c.props?.['Manufacturer Part'] ?? null,

      footprint: c.props?.Footprint ?? null,

      pinInfoMap: c.pinInfoMap ?? null,
    }));

  const schDrc = array(
    await eda.sch_Drc.check(true, false, true),
    'SCH_DRC_UNAVAILABLE'
  );

  result.pages.push({
    uuid: page.uuid,
    parentSchematicUuid:
      page.parentSchematicUuid || null,

    components,
    exported,

    schDrcCount: schDrc.length,

    schDrcSample: schDrc.slice(0, 5).map(v => ({
      rule: v.rule ?? v.errorObjType ?? null,
      type: v.errorType ?? v.type ?? null,
    })),
  });
}

for (const pcb of pcbs) {
  await activate(pcb.uuid);
  await waitMs(1500);

  const stackup =
    await eda.pcb_Layer.getStackup();

  const components = [];

  let firstPadMethods = [];

  const all = array(
    await eda.pcb_PrimitiveComponent.getAll(),
    'PCB_COMPONENTS_UNAVAILABLE'
  );

  for (const c of all) {
    const ref = text(c, 'Designator');

    const id = text(c, 'PrimitiveId');

    required(id, 'PCB_COMPONENT_ID_MISSING');

    const pads = array(
      await eda.pcb_PrimitiveComponent
        .getAllPinsByPrimitiveId(id),
      'PCB_PAD_LIST_UNAVAILABLE'
    );

    if (pads.length && !firstPadMethods.length) {
      firstPadMethods = stateMethods(pads[0]);
    }

    const observedPads = [];

    for (const p of pads) {
      const connected = typeof p.getConnectedPrimitives ===
        'function'
          ? await p.getConnectedPrimitives()
          : null;

      observedPads.push({
        padNumber: text(p, 'PadNumber'),
        net: get(p, 'Net'),

        primitiveId: text(p, 'PrimitiveId'),

        layer: get(p, 'Layer'),

        x: readFiniteState(
          p, 'getState_X', ref + '.pad.x'
        ),

        y: readFiniteState(
          p, 'getState_Y', ref + '.pad.y'
        ),

        width: get(p, 'Width'),
        height: get(p, 'Height'),
        rotation: get(p, 'Rotation'),

        hole: get(p, 'Hole'),
        metallization: get(p, 'Metallization'),

        connectedCount: Array.isArray(connected)
          ? connected.length
          : null,
      });
    }

    components.push({
      ref,

      primitiveId: id,
      uniqueId: get(c, 'UniqueId'),

      component: get(c, 'Component'),
      footprint: get(c, 'Footprint'),

      lcsc: text(c, 'SupplierId'),
      mpn: text(c, 'ManufacturerId'),

      primitiveLock: get(c, 'PrimitiveLock'),

      x: readFiniteState(
        c, 'getState_X', ref + '.x'
      ),

      y: readFiniteState(
        c, 'getState_Y', ref + '.y'
      ),

      rotation: readFiniteState(
        c, 'getState_Rotation', ref + '.rotation'
      ),

      layer: readFiniteState(
        c, 'getState_Layer', ref + '.layer'
      ),

      pads: observedPads,
    });
  }

  const lines = array(
    await eda.pcb_PrimitiveLine.getAll(),
    'PCB_LINES_UNAVAILABLE'
  );

  const traceSummary = new Map();

  for (const line of lines) {
    const layer = get(line, 'Layer');

    if (layer !== 1 && layer !== 2) continue;

    const net = text(line, 'Net');

    const width = readFiniteState(
      line, 'getState_LineWidth', 'trace.width'
    );

    const current = traceSummary.get(net) || {
      net,
      count: 0,
      minimumMil: null,
      maximumMil: null,
      lockedCount: 0,
      unknownLockCount: 0,
    };

    current.count++;

    current.minimumMil =
      current.minimumMil === null
        ? width
        : Math.min(current.minimumMil, width);

    current.maximumMil =
      current.maximumMil === null
        ? width
        : Math.max(current.maximumMil, width);

    const locked = get(line, 'PrimitiveLock');

    if (locked === true) current.lockedCount++;
    if (locked === null) current.unknownLockCount++;

    traceSummary.set(net, current);
  }

  const unsupportedCopper = {};

  for (const type of [
    'Pour',
    'Arc',
    'Fill',
    'Region',
    'Polyline',
  ]) {
    const api = eda['pcb_Primitive' + type];

    if (typeof api?.getAll !== 'function') {
      unsupportedCopper[type] = null;
      continue;
    }

    const items = array(
      await api.getAll(),
      'COPPER_ENUMERATION_FAILED:' + type
    );

    unsupportedCopper[type] = items.filter(
      item => {
        const layer = get(item, 'Layer');

        return layer === 1 || layer === 2;
      }
    ).length;
  }

  result.pcbs.push({
    uuid: pcb.uuid,

    parentProjectUuid:
      pcb.parentProjectUuid || null,

    stackup,

    components,

    traceSummary: [...traceSummary.values()],

    firstPadMethods,

    firstLineMethods:
      lines.length ? stateMethods(lines[0]) : [],

    unsupportedCopper,
  });
}

return result;
`;

export async function probeProductIdentity(
  project: string,
  binary?: string
) {
  const adapter = new ScopedLcedaAdapter(binary);

  const workspace = createWorkspace(
    project,
    join(
      ROOT,
      ".cache",
      "p0-2",
      "product-identity"
    )
  );

  try {
    const evidence = await workspace.read(
      adapter,
      async (scope) => {
        const format = await inspectProjectFormat(
          adapter,
          scope.manifestPath
        );

        assert(
          format.passed,
          "PRODUCT_IDENTITY_FORMAT_FAILED"
        );

        const response = await adapter.invokeCode<unknown>(
          scope.sid,
          IDENTITY_JS,
          {
            args: {
              name: format.profile.name,

              pageUuids:
                format.profile.sheets.map((s) => s.uuid),

              pcbUuids:
                format.profile.pcbs.map((p) => p.uuid),
            },

            timeoutMs: 240_000,
            maxColdStartRetries: 0,
          }
        );

        if (!response.ok) {
          throw new Error(
            response.error.code +
              ":" +
              response.error.message
          );
        }

        assert(
          response.value &&
            typeof response.value === "object",
          "PRODUCT_IDENTITY_RESPONSE_INVALID"
        );

        return {
          format,
          readback: response.value,
        };
      }
    );

    workspace.checkSource("IDENTITY_PROBE_FINAL");

    const report = {
      schemaVersion: "p0-2-product-identity-v1",

      originalTreeSha256:
        workspace.originalTreeSha256,

      originalChangedBytes: 0,

      sessions: adapter.receipts,
      lifecycle: adapter.lifecycle,

      checkpoints: workspace.checkpoints,

      ...evidence,
    };

    const output = join(
      workspace.root,
      "product-identity.json"
    );

    writePrivate(
      output,
      JSON.stringify(report, null, 2) + "\n"
    );

    return {
      verified: true,
      output,
      originalTreeSha256:
        workspace.originalTreeSha256,

      originalChangedBytes: 0,

      sessionCount: adapter.receipts.length,
      closed: adapter.allSessionsConfirmedClosed,
    };
  } catch (error) {
    console.error(
      JSON.stringify({
        status: "IDENTITY_PROBE_FAILED",
        workspace: workspace.root,
        lifecycle: adapter.lifecycle,
        checkpoints: workspace.checkpoints,
      }, null, 2)
    );

    throw error;
  }
}

if (isEntry(import.meta.url)) {
  try {
    const args = process.argv.slice(2);

    let project: string | undefined;
    let binary: string | undefined;

    for (let i = 0; i < args.length; i++) {
      const key = args[i];

      if (key === "--project") {
        assert(
          !project && args[i + 1],
          "INVALID_PROJECT_ARGUMENT"
        );

        project = args[++i];
      } else if (key === "--bin") {
        assert(
          !binary && args[i + 1],
          "INVALID_BINARY_ARGUMENT"
        );

        binary = args[++i];
      } else {
        throw new Error(
          "UNKNOWN_IDENTITY_ARGUMENT:" + key
        );
      }
    }

    assert(project, "PROJECT_REQUIRED");

    const result = await probeProductIdentity(
      project,
      binary
    );

    console.log(JSON.stringify(result, null, 2));

    process.exitCode = 0;
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.stack ?? error.message
        : String(error)
    );

    process.exitCode = 1;
  }
}

import {
  READ_NATIVE_PCB_CHECK_JS_FN,
} from "../../../packages/jlc-adapter/src/index.ts";

const COMMON = `
const a = __CLI__.args;

function must(value, code) {
  if (!value) throw new Error(code);
}

function list(value, code) {
  must(Array.isArray(value), code);
  return value;
}

function waitMs(ms) {
  return new Promise(resolve =>
    eda.sys_Timer.setTimeoutTimer(
      'vb-p04b-' + Math.random(),
      ms,
      resolve
    )
  );
}

async function requireProject() {
  const p = await eda.dmt_Project
    .getCurrentProjectInfo();

  must(
    p &&
    typeof p.uuid === 'string' &&
    p.uuid === a.projectUuid,
    'ACTIVE_PROJECT_CHANGED'
  );

  return p;
}

async function activate() {
  await requireProject();

  const tab = await eda.dmt_EditorControl
    .openDocument(a.uuid);

  must(tab, 'DOCUMENT_OPEN_FAILED');

  const ready = await eda.dmt_EditorControl
    .waitForDocumentReady(tab, 30000);

  must(
    ready !== false,
    'DOCUMENT_READY_REJECTED'
  );

  await requireProject();
}

function state(o, name) {
  const fn = o?.['getState_' + name];

  if (typeof fn !== 'function') return null;

  const result = fn.call(o);

  return result === undefined ? null : result;
}

function stringState(o, name) {
  const x = state(o, name);

  return x === null
    ? ''
    : String(x).trim();
}

function optionalError(error) {
  const message = String(
    error?.message || error || ''
  );

  if (
    /ACTIVE_PROJECT_CHANGED|SESSION_|CLI timed out/.test(
      message
    )
  ) throw error;

  return /^[A-Z][A-Z0-9_]{2,90}/
    .exec(message)?.[0] || 'EDA_API_READ_FAILED';
}

function componentStats(values, sch) {
  const catalog = new Set(a.catalogIds);

  let componentCount = 0;
  let lcscPresentCount = 0;
  let admissibleLcscCount = 0;
  let catalogSkuMatchCount = 0;

  let missingDesignatorCount = 0;
  let supplierGetterMissingCount = 0;

  const ids = new Set();

  for (const item of values) {
    const ref = stringState(item, 'Designator');

    if (sch) {
      const type = stringState(
        item,
        'ComponentType'
      ).toLowerCase();

      if (
        type === 'sheet' ||
        type === 'netport' ||
        type === 'netflag'
      ) continue;

      if (!ref && type !== 'part') continue;
    }

    componentCount++;

    if (!ref) missingDesignatorCount++;

    if (
      typeof item.getState_SupplierId !== 'function'
    ) {
      supplierGetterMissingCount++;
    }

    const lcsc = stringState(
      item,
      'SupplierId'
    ).toUpperCase();

    if (!lcsc) continue;

    lcscPresentCount++;

    if (!/^C(?!99)[1-9]\\d*$/.test(lcsc)) {
      continue;
    }

    admissibleLcscCount++;

    ids.add(lcsc);

    if (catalog.has(lcsc)) {
      catalogSkuMatchCount++;
    }
  }

  return {
    componentCount,
    lcscPresentCount,
    admissibleLcscCount,
    catalogSkuMatchCount,

    missingDesignatorCount,
    supplierGetterMissingCount,

    distinctLcscCount: ids.size,

    catalogCheckScope:
      'SKU_STRING_MATCH_ONLY',
  };
}
`;

export const INVENTORY_JS = `
const a = __CLI__.args;

function waitMs(ms) {
  return new Promise(resolve =>
    eda.sys_Timer.setTimeoutTimer(
      'vb-p04b-inventory-' + Math.random(),
      ms,
      resolve
    )
  );
}

function requireValidIds(rows, kind) {
  if (!Array.isArray(rows)) return false;

  const ids = rows.map(x => x?.uuid);

  if (
    !ids.every(
      id => typeof id === 'string' && id.length > 0
    ) ||
    new Set(ids).size !== ids.length
  ) {
    throw new Error(
      kind + '_INVENTORY_MALFORMED'
    );
  }

  return true;
}

function exact(rows, expected) {
  return (
    rows.length === expected.length &&
    rows.every(x => expected.includes(x.uuid))
  );
}

let pinned = null;
let last = null;
let previous = null;
let stable = 0;

const started = Date.now();

for (
  let attempt = 1;
  attempt <= 80 &&
    Date.now() - started < 75000;
  attempt++
) {
  try {
    const ready =
      await eda.dmt_Project.waitForReady();

    if (ready === false) {
      throw new Error('PROJECT_NOT_READY');
    }

    const before = await eda.dmt_Project
      .getCurrentProjectInfo();

    if (
      !before ||
      typeof before.uuid !== 'string' ||
      !before.uuid
    ) {
      await waitMs(500);
      continue;
    }

    if (pinned === null) pinned = before.uuid;

    if (before.uuid !== pinned) {
      throw new Error('ACTIVE_PROJECT_CHANGED');
    }

    const pages = await eda.dmt_Schematic
      .getAllSchematicPagesInfo();

    const pcbs = await eda.dmt_Pcb
      .getAllPcbsInfo();

    const schematics = await eda.dmt_Schematic
      .getAllSchematicsInfo();

    const boards = await eda.dmt_Board
      .getAllBoardsInfo();

    if (
      !requireValidIds(pages, 'SCH') ||
      !requireValidIds(pcbs, 'PCB') ||
      !Array.isArray(schematics) ||
      !Array.isArray(boards)
    ) {
      await waitMs(500);
      continue;
    }

    const after = await eda.dmt_Project
      .getCurrentProjectInfo();

    if (!after || after.uuid !== pinned) {
      throw new Error('ACTIVE_PROJECT_CHANGED');
    }

    const inventory = {
      projectUuid: pinned,

      nameMatched:
        typeof after.friendlyName === 'string' &&
        after.friendlyName === a.projectName,

      boardCount: boards.length,
      schematicCount: schematics.length,
      sheetCount: pages.length,
      pcbCount: pcbs.length,

      pages: pages.map(p => ({
        uuid: p.uuid,
        schematicUuid:
          p.parentSchematicUuid ?? null,
      })).sort(
        (x, y) => x.uuid < y.uuid ? -1 :
          x.uuid > y.uuid ? 1 : 0
      ),

      pcbs: pcbs.map(p => ({
        uuid: p.uuid,

        parentProjectMatched:
          p.parentProjectUuid === pinned,
      })).sort(
        (x, y) => x.uuid < y.uuid ? -1 :
          x.uuid > y.uuid ? 1 : 0
      ),
    };

    last = inventory;

    const fingerprint = JSON.stringify(inventory);

    stable = fingerprint === previous
      ? stable + 1
      : 1;

    previous = fingerprint;

    if (
      exact(pages, a.pageIds) &&
      exact(pcbs, a.pcbIds) &&
      stable >= 2
    ) {
      return {
        ...inventory,
        attempts: attempt,
        stable: true,
        exactDocumentSet: true,
      };
    }

    if (
      stable >= 8 &&
      Date.now() - started >= 15000 &&
      (
        pages.some(p => !a.pageIds.includes(p.uuid)) ||
        pcbs.some(p => !a.pcbIds.includes(p.uuid))
      )
    ) {
      return {
        ...inventory,
        attempts: attempt,
        stable: true,
        exactDocumentSet: false,
      };
    }
  } catch (error) {
    const message = String(
      error?.message || error || ''
    );

    if (
      !message.includes('尚未初始化') &&
      !message.includes('NOT_READY')
    ) throw error;

    stable = 0;
    previous = null;
  }

  await waitMs(attempt <= 6 ? 400 : 900);
}

if (last) {
  return {
    ...last,
    attempts: null,
    stable: false,
    exactDocumentSet: false,
  };
}

throw new Error('NATIVE_INVENTORY_UNAVAILABLE');
`;

export const SCH_PAGE_JS = COMMON + `
await activate();

const rows = list(
  await eda.sch_PrimitiveComponent.getAll(),
  'SCH_COMPONENTS_UNAVAILABLE'
);

const stats = componentStats(rows, true);

await requireProject();

return {
  uuid: a.uuid,
  schematicUuid: a.schematicUuid,
  ...stats,
};
`;

export const SCH_DRC_JS = COMMON + `
await activate();

let result = null;
let error = null;

try {
  const checks = list(
    await eda.sch_Drc.check(
      true,
      false,
      true
    ),
    'SCH_DRC_RESPONSE_INVALID'
  );

  let fatalError = 0;
  let errorCount = 0;
  let warn = 0;
  let unknown = 0;

  const rules = new Map();

  for (const item of checks) {
    must(
      item && typeof item === 'object',
      'SCH_DRC_ITEM_INVALID'
    );

    if (item.type === 'fatalError') {
      fatalError++;
    } else if (item.type === 'error') {
      errorCount++;
    } else if (item.type === 'warn') {
      warn++;
    } else {
      unknown++;
    }

    const rule =
      typeof item.rule === 'string' &&
      /^[A-Za-z0-9_.-]{1,100}$/.test(item.rule)
        ? item.rule
        : 'OTHER';

    rules.set(rule, (rules.get(rule) || 0) + 1);
  }

  result = {
    drcCount: checks.length,

    fatalError,
    errorCount,
    warn,
    unknown,

    topRules: [...rules.entries()]
      .sort((x, y) =>
        y[1] - x[1] ||
        (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)
      )
      .slice(0, 20),
  };
} catch (cause) {
  error = optionalError(cause);
}

await requireProject();

return {
  schematicUuid: a.schematicUuid,
  activePageUuid: a.uuid,

  scope: 'SCHEMATIC',

  strictRequested: true,
  verboseRequested: true,

  result,
  error,
};
`;

export const PCB_INVENTORY_JS = COMMON + `
await activate();

await waitMs(1500);

const errors = [];

async function optional(name, operation) {
  try {
    return await operation();
  } catch (error) {
    errors.push({
      name,
      code: optionalError(error),
    });

    return null;
  }
}

const stackup = await optional(
  'STACKUP',
  async () => {
    const s = await eda.pcb_Layer.getStackup();

    must(
      s &&
      Array.isArray(s.layers) &&
      s.layers.length <= 256,
      'STACKUP_INVALID'
    );

    return {
      unit: s.unit ?? null,
      totalThickness: s.totalThickness ?? null,

      layers: s.layers.map(l => ({
        layerId: l.layerId ?? null,
        zIndex: l.zIndex ?? null,
        kind: l.kind ?? null,
        layerType: l.layerType ?? null,
        thickness: l.thickness ?? null,
      })),
    };
  }
);

const copper = new Set(
  stackup?.layers
    .filter(l => l.kind === 'copper')
    .map(l => l.layerId) || []
);

const components = await optional(
  'COMPONENTS',

  async () => componentStats(
    list(
      await eda.pcb_PrimitiveComponent.getAll(),
      'PCB_COMPONENTS_UNAVAILABLE'
    ),
    false
  )
);

async function countCopper(apiName) {
  must(
    copper.size > 0,
    'COPPER_LAYER_SET_MISSING'
  );

  const api = eda[apiName];

  must(
    typeof api?.getAll === 'function',
    'PRIMITIVE_API_UNAVAILABLE'
  );

  const items = list(
    await api.getAll(),
    'PRIMITIVE_INVENTORY_INVALID'
  );

  let count = 0;

  for (const item of items) {
    const layer = state(item, 'Layer');

    must(
      Number.isSafeInteger(layer),
      'PRIMITIVE_LAYER_UNAVAILABLE'
    );

    if (copper.has(layer)) count++;
  }

  return count;
}

const traceCount = await optional(
  'TRACE',

  () => countCopper('pcb_PrimitiveLine')
);

const viaCount = await optional(
  'VIA',

  async () =>
    list(
      await eda.pcb_PrimitiveVia.getAll(),
      'PCB_VIAS_UNAVAILABLE'
    ).length
);

const unsupportedCopper = {};

for (const kind of [
  'Pour',
  'Arc',
  'Fill',
  'Region',
  'Polyline',
]) {
  unsupportedCopper[kind] = await optional(
    kind,

    () => countCopper(
      'pcb_Primitive' + kind
    )
  );
}

await requireProject();

return {
  uuid: a.uuid,
  stackup,
  components,
  traceCount,
  viaCount,
  unsupportedCopper,
  errors,
};
`;

export const PCB_DRC_JS = COMMON + `
${READ_NATIVE_PCB_CHECK_JS_FN}

await activate();
await waitMs(1500);

let result = null;
let error = null;

try {
  const n = await readNativePcbCheck();

  result = {
    state: n.state,
    totalCount: n.totalCount,
    failedItems: n.failedItems,
    strict: n.strict,
    ratlines: n.ratlines,
    passed: n.passed,

    violationArrayLength:
      n.violations.length,
  };
} catch (cause) {
  error = optionalError(cause);
}

await requireProject();

return {
  uuid: a.uuid,
  result,
  error,
};
`;

export const READ_ONLY_BODIES = Object.freeze({
  inventory: INVENTORY_JS,
  page: SCH_PAGE_JS,
  schematicDrc: SCH_DRC_JS,
  pcbInventory: PCB_INVENTORY_JS,
  pcbDrc: PCB_DRC_JS,
});

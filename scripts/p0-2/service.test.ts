import assert from "node:assert/strict";

import { test } from "node:test";

import {
  SYSTEM_LIBRARY_UUID,

  rotatePcbPoint,
  parseStrictProtel,

  inspectBinding,
  inspectStackup,

  padDistance3dMm,

  aggregateNativeReadback,

  loadProductCatalog,
  readSupplyData,

  planControlledMigration,

  validateBatchSize,
  normalizeOutOfStock,

  create,

  type ObservedSchPart,
  type ObservedPcbPart,
  type ExportedPart,

  type ProductReadback,

  type LoadEnvelope,
} from "../../apps/engineering-service/src/index.ts";

import {
  applySchTransform,
} from "../../packages/device-resolver/src/index.ts";

import type {
  ObservedSupplyBoard,
} from "../../packages/supply-chain/src/whole-order.ts";

const TREE = "a".repeat(64);

function envelope(): LoadEnvelope {
  return {
    schemaVersion: "electrical-envelope-v1",

    provenance: "user_confirmed",

    evidenceId: "offline-supply-envelope",

    sourceTreeSha256: TREE,

    vinMinMv: 4900,
    vinMaxMv: 5000,

    peakMa: 180,
    continuousMa: 75,

    ambientC: 25,

    outputRangeMv: [3135, 3465],

    loadAbsoluteMaximumMv: 3600,

    enableRequirement: {
      mode: "always_on",
    },
  };
}

function controlledBoard(): ObservedSupplyBoard {
  const { pricing } = readSupplyData();

  const components: Record<string, string> = {
    USB1: "C165948",
    U1: "C2891839",
    U2: "C529330",
    U3: "C2977777",
    U4: "C2909890",
    U5: "C7519",

    J1: "C2691448",
    LED1: "C72043",

    C1: "C2980800",
    C3: "C2980800",
  };

  for (const [refs, sku] of pricing.groups) {
    for (const ref of refs) {
      components[ref] = sku;
    }
  }

  return {
    components,

    u1PinNets: {
      "1": "GND",
      "2": "3V3",
      "3": "VBUS",
      "4": "3V3",
    },
  };
}

test("S01 PCB USB-C -90° A5 实测坐标复算", () => {
  const p = rotatePcbPoint(
    -49.21,
    97.405,
    225,
    710,
    -90.00000000000001
  );

  assert(
    Math.abs(p.x - 322.4) <= 0.055
  );

  assert(
    Math.abs(p.y - 759.2) <= 0.055
  );
});

test("S02 PCB MCU 供电焊盘坐标复算", () => {
  const p = rotatePcbPoint(
    -38.39,
    -113.03,
    1309.468,
    884.114,
    0
  );

  assert(
    Math.abs(p.x - 1271.1) <= 0.055
  );

  assert(
    Math.abs(p.y - 771.1) <= 0.055
  );
});

test("S03 SCH 与 PCB 旋转方向分别处理", () => {
  const sch = applySchTransform(
    { x: 10, y: 20 },
    { x: 100, y: 200 },
    90
  );

  const pcb = rotatePcbPoint(
    10,
    20,
    100,
    200,
    90
  );

  assert.deepEqual(sch, {
    x: 120,
    y: 190,
  });

  assert(Math.abs(pcb.x - 80) < 1e-9);
  assert(Math.abs(pcb.y - 210) < 1e-9);
});

test("S04 Protel2 严格解析及重复引脚拒绝", () => {
  const valid = [
    "PROTEL NETLIST 2.0",
    "(",
    "3V3",
    "U1-2",
    "U1-4",
    "C1-1",
    ")",
    "(",
    "GND",
    "U1-1",
    "C1-2",
    ")",
  ].join("\n");

  const parsed = parseStrictProtel(valid);

  assert.equal(parsed.get("U1.4"), "3V3");
  assert.equal(parsed.get("C1.2"), "GND");

  assert.throws(
    () => parseStrictProtel(
      valid + "\n(\nVBUS\nU1-2\n)"
    ),
    /DUPLICATE_PROTEL_TERMINAL/
  );

  assert.throws(
    () => parseStrictProtel(
      "PROTEL NETLIST 2.0\n(\nGND\nU1-1"
    ),
    /UNCLOSED_PROTEL_NET/
  );
});

test("S05 多文档不得伪造工程原生零值", () => {
  const n = aggregateNativeReadback(
    [],
    [],
    false
  );

  assert.equal(n.schDrc.value, null);
  assert.equal(n.pcbDrc.value, null);
  assert.equal(n.ratlines.value, null);
  assert.equal(n.passed, false);
});

test("S06 铜层中心 XYZ 跨层距离", () => {
  const stack = inspectStackup({
    unit: "mil",

    totalThickness: 62.206,

    layers: [
      {
        layerId: 1,
        zIndex: 1000,
        layerType: "TOP",
        kind: "copper",
        thickness: 1.379,
      },

      {
        layerId: 361,
        zIndex: 1001,
        layerType: "SUBSTRATE",
        kind: "dielectric",
        thickness: 59.449,
      },

      {
        layerId: 2,
        zIndex: 9000,
        layerType: "BOTTOM",
        kind: "copper",
        thickness: 1.378,
      },
    ],
  });

  const d = padDistance3dMm(
    { x: 100, y: 200, layer: 1 },
    { x: 100, y: 200, layer: 2 },
    stack
  );

  assert(d !== null);
  assert(Math.abs(d - 1.545) < 0.001);

  assert.equal(
    padDistance3dMm(
      { x: 100, y: 200, layer: 12 },
      { x: 100, y: 200, layer: 1 },
      stack
    ),
    null
  );
});

test("S07 供应目录 45 件与微元协议摘要", () => {
  const { supply, pricing } = readSupplyData();

  assert.equal(supply.parts.length, 45);

  assert.equal(
    supply.parts.filter(
      (p) => p.role === "resistor"
    ).length,
    16
  );

  assert.equal(
    supply.parts.filter(
      (p) => p.role === "capacitor"
    ).length,
    16
  );

  assert.equal(
    supply.parts.filter(
      (p) => p.role === "ldo"
    ).length,
    13
  );

  assert.equal(pricing.currency, "microCNY");

  assert.equal(
    pricing.feederPerDistinctExtendedSmtSkuMicro,
    20_000_000
  );
});

test("S08 母板使用的系统器件全部具备可信快照", async () => {
  const catalog = await loadProductCatalog();

  const required = new Set([
    ...Object.values(controlledBoard().components),

    "C23186",
    "C22843",
    "C21190",
    "C25804",
    "C14663",

    "C404027",
    "C5446",
  ]);

  const missing = [...required].filter(
    (id) => !catalog.devices.has(id)
  );

  assert.deepEqual(
    missing,
    [],

    "PRODUCT_CATALOG_BINDING_FAILED:" +
      JSON.stringify(
        catalog.quarantined.filter(
          (q) => required.has(q.lcsc)
        )
      )
  );

  for (const id of required) {
    const device = catalog.devices.get(id)!;

    assert(
      /^[a-f0-9]{64}$/.test(device.geometryHash)
    );

    assert(device.symbol.pins.length > 0);
    assert(device.footprint.pads.length > 0);
  }
});

test("S09 真实系统库快照的绑定、错料和几何篡改", async () => {
  const catalog = await loadProductCatalog();

  const device = catalog.devices.get("C23186");

  assert(device);

  const projectUuid = "b".repeat(64);

  const sch: ObservedSchPart = {
    ref: "R8",

    primitiveId: "sch-id",
    uniqueId: "gge-8",

    component: {
      uuid: "local-device",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      name: device.mpn,
    },

    symbol: {
      uuid: "local-symbol",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      name: device.mpn,
    },

    footprint: {
      uuid: "local-footprint",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      name: "R0603",
    },

    lcsc: device.lcsc,
    mpn: device.mpn,
    value: "5.1kΩ",

    componentType: "part",

    x: 100,
    y: 200,

    rotation: 0,
    mirror: false,

    addIntoBom: true,
    addIntoPcb: true,

    pins: device.symbol.pins.map((p) => ({
      number: p.pinNumber,
      name: p.pinName,

      directNet: null,
      noConnected: false,

      x: 100 + p.x,
      y: 200 + p.y,
    })),
  };

  const pcb: ObservedPcbPart = {
    ref: "R8",
    primitiveId: "pcb-id",
    uniqueId: "gge-8",

    component: {
      uuid: "local-device",
      libraryUuid: projectUuid,
      name: device.mpn,
    },

    footprint: {
      uuid: "local-footprint",
      libraryUuid: projectUuid,
      name: "R0603",
    },

    lcsc: device.lcsc,
    mpn: device.mpn,

    locked: false,

    x: 500,
    y: 600,
    rotation: 0,
    layer: 1,

    pads: device.footprint.pads.map((p) => ({
      primitiveId: "pad-" + p.padNumber,
      padNumber: p.padNumber,

      net: p.padNumber === "1"
        ? "USB_CC1"
        : "GND",

      x: 500 + p.x,
      y: 600 + p.y,

      rotation: 0,
      layer: 1,

      hole: null,
      metallization: true,

      connectedCount: 1,
    })),
  };

  const exported: ExportedPart = {
    ref: "R8",
    lcsc: device.lcsc,
    mpn: device.mpn,

    footprint: "local-footprint",

    pins: sch.pins.map((p) => ({
      number: p.number,
      name: p.name,

      net: p.number === "1"
        ? "USB_CC1"
        : "GND",
    })),
  };

  const protel = new Map([
    ["R8.1", "USB_CC1"],
    ["R8.2", "GND"],
  ]);

  const good = inspectBinding(
    sch,
    pcb,
    exported,
    protel,
    device,
    projectUuid
  );

  assert.equal(good.identityPassed, true);
  assert.equal(good.pinMapPassed, true);
  assert.equal(good.footprintPassed, true);
  assert.equal(good.connectivityPassed, true);

  const badGeometry = structuredClone(pcb);

  badGeometry.pads[0]!.x += 0.2;

  assert.equal(
    inspectBinding(
      sch,
      badGeometry,
      exported,
      protel,
      device,
      projectUuid
    ).footprintPassed,
    false
  );

  const badSku = structuredClone(pcb);
  badSku.lcsc = "C25804";

  assert.equal(
    inspectBinding(
      sch,
      badSku,
      exported,
      protel,
      device,
      projectUuid
    ).identityPassed,
    false
  );

  const badNet = structuredClone(pcb);
  badNet.pads[0]!.net = "BAD_NET";

  assert.equal(
    inspectBinding(
      sch,
      badNet,
      exported,
      protel,
      device,
      projectUuid
    ).connectivityPassed,
    false
  );

  const missingProtel = new Map(protel);
  missingProtel.delete("R8.1");

  assert.equal(
    inspectBinding(
      sch,
      pcb,
      exported,
      missingProtel,
      device,
      projectUuid
    ).connectivityPassed,
    false
  );
});

test("S10 供应链整单迁移稳定指纹与受约束选择", async () => {
  const catalog = await loadProductCatalog();

  const source = controlledBoard();

  const req = {
    batchSizeBoards: 5,

    outOfStock: ["C2891839"],

    envelope: envelope(),
  };

  const a = planControlledMigration(
    source,
    TREE,
    { board: "synthetic-controlled-source" },
    catalog,
    req
  );

  const b = planControlledMigration(
    source,
    TREE,
    { board: "synthetic-controlled-source" },
    catalog,
    req
  );

  assert.equal(a.status, "MIGRATE");

  assert.equal(
    a.plan.planSha256,
    b.plan.planSha256
  );

  assert.deepEqual(
    a.plan.operations.map((op) => op.opId),
    b.plan.operations.map((op) => op.opId)
  );

  assert.equal(a.quoteIsLive, false);

  assert(
    a.wholeOrder.cost &&
      Number.isSafeInteger(
        a.wholeOrder.cost.totalMicro
      )
  );

  const regulator = a.plan.operations.find(
    (op) => op.targetRef === "U1"
  );

  assert(regulator);

  if (a.plan.operations.length > 1) {
    const selected = planControlledMigration(
      source,
      TREE,
      { board: "synthetic-controlled-source" },
      catalog,
      {
        ...req,
        selectedOpIds: [regulator.opId],
      }
    );

    assert.equal(selected.status, "MIGRATE");

    assert.deepEqual(
      Object.keys(
        selected.wholeOrder.replacements
      ),
      ["U1"]
    );

    assert.equal(
      selected.requiresReconfirmation,
      true
    );

    assert.notEqual(
      selected.plan.planSha256,
      a.plan.planSha256
    );

    assert.deepEqual(
      selected.plan.operations.map(
        (op) => op.opId
      ),
      [regulator.opId]
    );
  }
});

test("S11 缺货稳压器不得因只选择阻容而被静默保留", async () => {
  const catalog = await loadProductCatalog();

  const source = controlledBoard();

  const base = {
    batchSizeBoards: 5,
    outOfStock: ["C2891839"],
    envelope: envelope(),
  };

  const p = planControlledMigration(
    source,
    TREE,
    {},
    catalog,
    base
  );

  const passive = p.plan.operations.find(
    (op) => op.targetRef !== "U1"
  );

  assert(passive);

  const selected = planControlledMigration(
    source,
    TREE,
    {},
    catalog,
    {
      ...base,
      selectedOpIds: [passive.opId],
    }
  );

  assert.equal(
    selected.status,
    "SELECTION_INFEASIBLE"
  );

  assert.equal(
    selected.plan.operations.length,
    0
  );
});

test("S12 无法识别的供应操作不得进入求解器", async () => {
  const catalog = await loadProductCatalog();

  assert.throws(
    () => planControlledMigration(
      controlledBoard(),
      TREE,
      {},
      catalog,
      {
        batchSizeBoards: 5,
        outOfStock: ["C2891839"],
        envelope: envelope(),
        selectedOpIds: ["op_unknown"],
      }
    ),
    /UNKNOWN_OR_UNAVAILABLE/
  );
});

test("S13 非整数批量与非法商城编号拒绝", () => {
  for (const n of [
    0,
    -1,
    1.5,
    NaN,
    1_000_001,
  ]) {
    assert.throws(
      () => validateBatchSize(n),
      /INVALID_BATCH/
    );
  }

  assert.throws(
    () => normalizeOutOfStock(["C990333"]),
    /INVALID_STOCKOUT/
  );

  assert.throws(
    () => normalizeOutOfStock(
      ["C2891839", "c2891839"]
    ),
    /DUPLICATE_STOCKOUT/
  );
});

test("S14 create --llm=off 不建板且不调用模型", async () => {
  const result = await create({
    spec:
      "48×36mm USB-C 供电的 STM32G030 温湿度采集板",

    llm: "off",
  });

  assert.equal(result.status, "LLM_REQUIRED");
  assert.equal(result.exitCode, 6);

  assert.equal(result.createdProjects, 0);
  assert.equal(result.modelCalls, 0);
  assert.equal(result.applied, false);
});

test("S15 缺少尺寸的自然语言 off 模式保持 LLM_REQUIRED", async () => {
  const result = await create({
    spec: "制作温湿度传感器",
    llm: "off",
  });

  assert.equal(result.status, "LLM_REQUIRED");

  assert.equal(result.createdProjects, 0);
  assert.equal(result.modelCalls, 0);
});

test("S16 3D 去耦不得将缺失层叠当作零距离", () => {
  const s = inspectStackup(null);

  assert.equal(
    padDistance3dMm(
      { x: 0, y: 0, layer: 1 },
      { x: 0, y: 0, layer: 1 },
      s
    ),
    null
  );
});

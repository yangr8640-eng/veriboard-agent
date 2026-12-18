import assert from "node:assert/strict";

import {
  test,
} from "node:test";

import {
  crc32,
} from "node:zlib";

import {
  buildArchive,
  inspectArchive,
  lintEntry,
  manifestText,
  sourceText,
} from "./pack.ts";

import {
  CALLBACKS,
  makeManifest,
} from "../../extensions/veriboard-companion/manifest.ts";

type Data = Record<string, any>;

function fixture(type = 3) {
  const doc = {
    documentType: type,
    uuid: "doc-a",
    tabId: "tab-a",
    parentProjectUuid: "project-a",
  };

  let selected = ["previous"];

  let answer: unknown = "U1";

  let confirmTwice = false;

  let selectionOverride: string[] | undefined;

  let afterZoomSelection: string[] | undefined;

  let beforeAnswer: (() => void) | undefined;

  let viewport = {
    left: 0,
    right: 200,
    bottom: 0,
    top: 200,
  };

  const calls = {
    clear: 0,
    select: 0,
    zoom: 0,
    input: 0,
    info: [] as string[],
    toast: [] as string[],
  };

  function item(
    id: string,
    ref: string,
    kind = "part"
  ) {
    return {
      getState_PrimitiveId: () => id,
      getState_Designator: () => ref,
      getState_ComponentType: () => kind,
      getState_X: () => 100,
      getState_Y: () => 100,
    };
  }

  const components = [
    item("component-1", "U1"),
  ];

  const pads = [
    {
      ...item("pad-1", "U1"),
      getState_PadNumber: () => "1",
    },
  ];

  const nets = ["VBUS", "3V3"];

  const netItems: unknown[] = [
    {
      globalIndex: "net-line-1",

      net: "VBUS",

      pcbItemPrimitiveType: "Track",

      start: { x: 20, y: 30 },

      end: { x: 120, y: 150 },
    },

    {
      globalIndex: "net-pad-1",

      net: "VBUS",

      pcbItemPrimitiveType: "Pad",

      center: { x: 180, y: 170 },
    },
  ];

  const control = {
    clearSelected() {
      calls.clear++;
      selected = [];
      return true;
    },

    async getAllSelectedPrimitives_PrimitiveId() {
      return [...selected];
    },

    async doSelectPrimitives(ids: string[]) {
      calls.select++;
      selected = selectionOverride ?? [...ids];
      return true;
    },

    async doCrossProbeSelect(
      refs?: string[],
      pins?: string[],
      names?: string[]
    ) {
      calls.select++;

      selected = selectionOverride ?? (
        refs
          ? ["component-1"]
          : pins
            ? ["pad-1"]
            : names
              ? ["net-line-1", "net-pad-1"]
              : []
      );

      return true;
    },
  };

  const eda = {
    dmt_SelectControl: {
      async getCurrentDocumentInfo() {
        return { ...doc };
      },
    },

    dmt_Project: {
      async getCurrentProjectInfo() {
        return {
          uuid: "project-a",
          friendlyName: "Example",
        };
      },
    },

    dmt_Schematic: {
      async getAllSchematicPagesInfo() {
        return [{}];
      },
    },

    dmt_Pcb: {
      async getAllPcbsInfo() {
        return [{}];
      },
    },

    sch_PrimitiveComponent: {
      async getAll(...args: unknown[]) {
        assert.equal(args.length, 0);
        return components;
      },
    },

    pcb_PrimitiveComponent: {
      async getAll() {
        return components;
      },

      async getAllPinsByPrimitiveId(id: string) {
        assert.equal(id, "component-1");
        return pads;
      },
    },

    pcb_Net: {
      async getAllNetsName() {
        return nets;
      },

      async getAllPrimitivesByNet(
        name: string
      ) {
        assert.equal(name, "VBUS");

        return netItems;
      },
    },

    sch_SelectControl: control,
    pcb_SelectControl: control,

    dmt_EditorControl: {
      async zoomToSelectedPrimitives(tab: string) {
        assert.equal(tab, doc.tabId);

        calls.zoom++;

        if (afterZoomSelection !== undefined) {
          selected = [...afterZoomSelection];
        }

        return viewport;
      },
    },

    sys_Dialog: {
      showInputDialog(...args: any[]) {
        calls.input++;

        const cb = args[6];

        beforeAnswer?.();

        cb(answer);

        if (confirmTwice) {
          cb(undefined);
          cb("U1");
        }
      },

      showInformationMessage(text: string) {
        calls.info.push(text);
      },
    },

    sys_Message: {
      showToastMessage(text: string) {
        calls.toast.push(text);
      },
    },
  };

  const AsyncFunction =
    Object.getPrototypeOf(async function () {})
      .constructor;

  const compiled = new AsyncFunction(
    "sandbox",

    "with (sandbox) {\n" +
      sourceText() +
      "\nreturn {" +
        "api: edaEsbuildExportName," +
        "direct: {" + CALLBACKS.join(",") + "}" +
      "};\n}"
  );

  async function invoke(
    callback: string
  ): Promise<Data> {
    const loaded = await compiled({
      eda,

      window: undefined,
      document: undefined,
      navigator: undefined,
      fetch: undefined,
      URL: undefined,
      WebSocket: undefined,
      structuredClone: undefined,
      XMLHttpRequest: undefined,
    });

    assert.equal(
      typeof loaded.direct[callback],
      "function"
    );

    assert.equal(
      loaded.direct[callback],
      loaded.api[callback]
    );

    return loaded.direct[callback]();
  }

  return {
    doc,
    calls,
    components,
    pads,
    nets,
    netItems,
    item,
    invoke,

    selected: () => [...selected],

    answer(value: unknown) {
      answer = value;
    },

    double() {
      confirmTwice = true;
    },

    override(ids: string[]) {
      selectionOverride = ids;
    },

    afterZoom(ids: string[]) {
      afterZoomSelection = [...ids];
    },

    beforeAnswer(fn: () => void) {
      beforeAnswer = fn;
    },

    viewport(value: typeof viewport) {
      viewport = value;
    },
  };
}

test("A01 deterministic ZIP and CRC32", () => {
  assert.equal(
    crc32(Buffer.from("123456789")),
    0xcbf43926
  );

  const first = buildArchive();
  const second = buildArchive();

  assert(first.equals(second));

  const result = inspectArchive(first);

  assert.deepEqual(
    result.files,
    ["extension.json", "main.js"]
  );

  assert.equal(result.source, sourceText());
});

test("A02 manifest and exact menu layout", () => {
  const manifest = JSON.parse(manifestText());

  assert.deepEqual(manifest, makeManifest());

  assert.equal(
    manifest.headerMenus.schematic[0].menuItems.length,
    3
  );

  assert.equal(
    manifest.headerMenus.pcb[0].menuItems.length,
    5
  );

  assert.equal(manifest.headerMenus.sch, undefined);
  assert.equal(manifest.headerMenus.pcbView, undefined);
});

test("A03 archive damage is rejected", () => {
  const original = buildArchive();

  const central = original.readUInt32LE(
    original.length - 6
  );

  for (const offset of [
    0,
    6,
    8,
    14,
    18,
    26,
    30,
    55,
    central,
    central + 16,
    central + 42,
    original.length - 1,
  ]) {
    const changed = Buffer.from(original);

    changed[offset] = changed[offset]! ^ 1;

    assert.throws(
      () => inspectArchive(changed)
    );
  }

  assert.throws(
    () => inspectArchive(original.subarray(0, -1))
  );

  assert.throws(
    () => inspectArchive(
      Buffer.concat([original, Buffer.from([0])])
    )
  );
});

test("A04 forbidden APIs and module syntax", () => {
  for (const suffix of [
    "export function unsafe() {}",
    "import x from 'x';",
    "eda.pcb_Document.save();",
    "eda.sch_PrimitiveComponent.modify('x', {});",
    "eda.sys_FileSystem.getProjectsPaths();",
    "eda.sys_WebSocket.open();",
    "eda['pcb_Document'].save();",
    "fetch('x');",
    "new Function('x');",
    "const alias = eda;",
    "eda.dmt_EditorControl.openDocument('x');",
  ]) {
    assert.throws(
      () => lintEntry(sourceText() + "\n" + suffix)
    );
  }
});

test("A05 SCH unique component selection", async () => {
  const f = fixture(1);

  f.components.push(
    f.item("port", "U1", "netport")
  );

  const result = await f.invoke("vbSchComponent");

  assert.equal(result.ok, true);
  assert.deepEqual(f.selected(), ["component-1"]);
  assert.equal(f.calls.zoom, 1);
});

test("A06 PCB three positive targets", async () => {
  for (const [callback, input] of [
    ["vbPcbComponent", "U1"],
    ["vbPcbPad", "U1_1"],
    ["vbPcbNet", "VBUS"],
  ] as const) {
    const f = fixture();

    f.answer(input);

    const result = await f.invoke(callback);

    assert.equal(result.ok, true);
    assert.equal(f.calls.clear, 1);
    assert.equal(f.calls.select, 1);
    assert.equal(f.calls.zoom, 1);
  }
});

test("A07 missing targets preserve prior selection", async () => {
  for (const [type, callback, input] of [
    [1, "vbSchComponent", "U999999"],
    [3, "vbPcbComponent", "U999999"],
    [3, "vbPcbPad", "U1_999999"],
    [3, "vbPcbNet", "VBUS_P2_MISSING_999999"],
  ] as const) {
    const f = fixture(type);

    f.answer(input);

    const result = await f.invoke(callback);

    assert.equal(result.ok, false);
    assert.equal(result.code, "NOT_FOUND");
    assert.equal(f.calls.clear, 0);
    assert.equal(f.calls.select, 0);
    assert.equal(f.calls.zoom, 0);
    assert.deepEqual(f.selected(), ["previous"]);
  }
});

test("A08 duplicate component and pad rejection", async () => {
  for (const type of [1, 3]) {
    const f = fixture(type);

    f.components.push(f.item("duplicate", "U1"));

    const r = await f.invoke(
      type === 1
        ? "vbSchComponent"
        : "vbPcbComponent"
    );

    assert.equal(r.code, "AMBIGUOUS");
    assert.equal(f.calls.clear, 0);
  }

  const f = fixture();

  f.pads.push({
    ...f.pads[0]!,
    getState_PrimitiveId: () => "duplicate-pad",
  });

  f.answer("U1_1");

  const r = await f.invoke("vbPcbPad");

  assert.equal(r.code, "AMBIGUOUS");
  assert.equal(f.calls.clear, 0);
});

test("A09 accepted boolean with empty selection", async () => {
  for (const type of [1, 3]) {
    const f = fixture(type);

    f.override([]);

    const r = await f.invoke(
      type === 1
        ? "vbSchComponent"
        : "vbPcbComponent"
    );

    assert.equal(r.code, "SELECTION_FAILED");
    assert.equal(f.calls.zoom, 0);
  }
});

test("A10 unrelated selected identities", async () => {
  for (const [callback, input] of [
    ["vbPcbComponent", "U1"],
    ["vbPcbPad", "U1_1"],
    ["vbPcbNet", "VBUS"],
  ] as const) {
    const f = fixture();

    f.answer(input);
    f.override(["unrelated"]);

    const result = await f.invoke(callback);

    assert.equal(result.code, "SELECTION_FAILED");
    assert.equal(f.calls.zoom, 0);
  }
});

test("A11 empty net primitive list", async () => {
  const f = fixture();

  f.netItems.length = 0;
  f.answer("VBUS");

  const r = await f.invoke("vbPcbNet");

  assert.equal(r.code, "NOT_FOUND");
  assert.equal(f.calls.clear, 0);
});

test("A12 dialog callback is consumed once", async () => {
  const f = fixture();

  f.double();

  const r = await f.invoke("vbPcbComponent");

  assert.equal(r.ok, true);
  assert.equal(f.calls.select, 1);
  assert.equal(f.calls.zoom, 1);
  assert.equal(f.calls.toast.length, 1);
});

test("A13 cancellation has no side effects", async () => {
  const f = fixture();

  f.answer(undefined);
  f.double();

  const r = await f.invoke("vbPcbComponent");

  assert.equal(r.code, "CANCELLED");
  assert.equal(f.calls.clear, 0);
  assert.equal(f.calls.zoom, 0);
  assert.equal(f.calls.toast.length, 0);
});

test("A14 active document switch is rejected", async () => {
  const f = fixture();

  f.beforeAnswer(() => {
    f.doc.tabId = "tab-b";
  });

  const r = await f.invoke("vbPcbComponent");

  assert.equal(r.code, "DOCUMENT_CHANGED");
  assert.equal(f.calls.clear, 0);
});

test("A15 project identity switch is rejected", async () => {
  const f = fixture();

  f.beforeAnswer(() => {
    f.doc.parentProjectUuid = "project-b";
  });

  const r = await f.invoke("vbPcbComponent");

  assert.equal(r.code, "DOCUMENT_CHANGED");
  assert.equal(f.calls.select, 0);
});

test("A16 malformed inputs are rejected", async () => {
  for (const value of [
    "",
    " U1",
    "U1 ",
    "U1\n",
    "U1\u202e",
    "U1;test",
    "A".repeat(129),
  ]) {
    const f = fixture();

    f.answer(value);

    const result = await f.invoke("vbPcbComponent");

    assert.equal(result.code, "INVALID_INPUT");
    assert.equal(f.calls.clear, 0);
  }

  const f = fixture();

  f.answer("U1_1_2");

  const result = await f.invoke("vbPcbPad");

  assert.equal(result.code, "INVALID_INPUT");
});

test("A17 viewport must contain the target", async () => {
  const f = fixture();

  f.viewport({
    left: -50,
    right: 50,
    bottom: -50,
    top: 50,
  });

  const r = await f.invoke("vbPcbComponent");

  assert.equal(r.code, "VIEWPORT_FAILED");
});

test("A18 non-finite and degenerate viewports", async () => {
  for (const right of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    0,
  ]) {
    const f = fixture();

    f.viewport({
      left: 0,
      right,
      bottom: 0,
      top: 200,
    });

    const r = await f.invoke("vbPcbComponent");

    assert.equal(r.code, "VIEWPORT_FAILED");
  }
});

test("A19 summaries and guide are read only", async () => {
  for (const [type, callback] of [
    [1, "vbSchSummary"],
    [3, "vbPcbSummary"],
    [3, "vbStudioGuide"],
  ] as const) {
    const f = fixture(type);

    const r = await f.invoke(callback);

    assert.equal(r.ok, true);
    assert.equal(f.calls.info.length, 1);
    assert.equal(f.calls.input, 0);
    assert.equal(f.calls.clear, 0);
    assert.equal(f.calls.select, 0);
    assert.equal(f.calls.zoom, 0);
  }
});

test("A20 wrong editor context is rejected", async () => {
  const f = fixture(1);

  const r = await f.invoke("vbPcbPad");

  assert.equal(r.code, "DOCUMENT_REQUIRED");
  assert.equal(f.calls.input, 0);
});

test("A21 raw RPC network identities with 27 selected primitives", async () => {
  const f = fixture();

  f.netItems.length = 0;

  const ids: string[] = [];

  for (const [kind, count] of [
    ["Track", 18],
    ["Via", 4],
    ["Pad", 5],
  ] as const) {
    for (let i = 0; i < count; i++) {
      const globalIndex =
        kind.toLowerCase() + "-" + String(i);

      ids.push(globalIndex);

      f.netItems.push({
        globalIndex,

        net: "VBUS",

        pcbItemPrimitiveType: kind,

        ...(kind === "Track"
          ? {
              start: {
                x: 20 + i,
                y: 30,
              },

              end: {
                x: 100 + i,
                y: 150,
              },
            }
          : {
              center: {
                x: 150 + i,
                y: 100,
              },
            }),
      });
    }
  }

  // 宿主没有承诺跨接口数组顺序一致。
  f.override([...ids].reverse());

  f.answer("VBUS");

  const r = await f.invoke("vbPcbNet");

  assert.equal(r.ok, true);

  assert.equal(
    r.result.candidateCount,
    27
  );

  assert.equal(
    r.result.selectedCount,
    27
  );

  assert.equal(
    r.result.verifiedAnchorCount,

    45
  );

  assert.deepEqual(
    [...f.selected()].sort(),
    [...ids].sort()
  );

  assert.equal(f.calls.clear, 1);
  assert.equal(f.calls.select, 1);
  assert.equal(f.calls.zoom, 1);
});

test("A22 omitted net is allowed and explicit net conflicts fail", async () => {
  {
    const f = fixture();

    f.netItems[1] = {
      globalIndex: "net-pad-1",

      pcbItemPrimitiveType: "Pad",

      center: { x: 180, y: 170 },
    };

    f.answer("VBUS");

    const r = await f.invoke("vbPcbNet");

    assert.equal(r.ok, true);
    assert.equal(r.result.selectedCount, 2);
  }

  for (const net of [
    "GND",
    "vbus",
    "VBUS ",
    "",
    null,
    undefined,
    123,
  ]) {
    const f = fixture();

    f.netItems[1] = {
      globalIndex: "net-pad-1",
      net,
    };

    f.answer("VBUS");

    const r = await f.invoke("vbPcbNet");

    assert.equal(r.ok, false);
    assert.equal(r.code, "DATA_UNAVAILABLE");

    assert.equal(f.calls.clear, 0);
    assert.equal(f.calls.select, 0);
    assert.equal(f.calls.zoom, 0);

    assert.deepEqual(
      f.selected(),
      ["previous"]
    );
  }
});

test("A23 malformed or synthetic network identities fail before selection", async () => {
  const inherited = Object.create({
    globalIndex: "net-pad-1",
  });

  const accessor = Object.defineProperty(
    {},
    "globalIndex",
    {
      get() {
        throw new Error(
          "IDENTITY_ACCESSOR_MUST_NOT_RUN"
        );
      },

      enumerable: true,
    }
  );

  const inheritedNet = Object.assign(
    Object.create({ net: "VBUS" }),
    { globalIndex: "net-pad-1" }
  );

  const accessorNet = Object.defineProperty(
    { globalIndex: "net-pad-1" },

    "net",

    {
      get() {
        throw new Error(
          "NET_ACCESSOR_MUST_NOT_RUN"
        );
      },

      enumerable: true,
    }
  );

  const invalid: unknown[] = [
    null,
    undefined,
    7,
    [],
    {},
    { globalIndex: "" },
    { globalIndex: " " },
    { globalIndex: " id" },
    { globalIndex: "id\n" },
    { globalIndex: 42 },
    { globalIndex: "a".repeat(513) },

    {
      primitiveId: "net-pad-1",
    },

    {
      getState_PrimitiveId: () => "net-pad-1",
    },

    {
      globalIndex: "net-pad-1",

      getState_PrimitiveId: () => "other",
    },

    inherited,
    accessor,
    inheritedNet,
    accessorNet,
  ];

  for (const primitive of invalid) {
    const f = fixture();

    f.netItems[1] = primitive;

    f.answer("VBUS");

    const r = await f.invoke("vbPcbNet");

    assert.equal(r.ok, false);

    assert.equal(
      r.code,
      "DATA_UNAVAILABLE"
    );

    assert.equal(f.calls.clear, 0);
    assert.equal(f.calls.select, 0);
    assert.equal(f.calls.zoom, 0);

    assert.deepEqual(
      f.selected(),
      ["previous"]
    );
  }
});

test("A24 duplicate RPC identities cannot be silently collapsed", async () => {
  const f = fixture();

  f.netItems[1] = {
    globalIndex: "net-line-1",

    net: "VBUS",

    pcbItemPrimitiveType: "Pad",
  };

  f.override(["net-line-1"]);

  f.answer("VBUS");

  const r = await f.invoke("vbPcbNet");

  assert.equal(r.ok, false);

  assert.equal(
    r.code,
    "DATA_UNAVAILABLE"
  );

  assert.equal(f.calls.clear, 0);
  assert.equal(f.calls.select, 0);
  assert.equal(f.calls.zoom, 0);

  assert.deepEqual(
    f.selected(),
    ["previous"]
  );
});

test("A25 partial, duplicate and foreign network selections fail", async () => {
  for (const ids of [
    [],
    ["net-line-1"],
    ["net-pad-1"],
    ["net-line-1", "net-line-1"],
    ["net-line-1", "foreign"],
    ["net-line-1", "net-pad-1", "foreign"],
  ]) {
    const f = fixture();

    f.override(ids);

    f.answer("VBUS");

    const r = await f.invoke("vbPcbNet");

    assert.equal(r.ok, false);

    assert.equal(
      r.code,
      "SELECTION_FAILED"
    );

    assert.equal(f.calls.clear, 1);
    assert.equal(f.calls.select, 1);
    assert.equal(f.calls.zoom, 0);
  }
});

test("A26 network selection must remain complete after zoom", async () => {
  for (const ids of [
    [],
    ["net-line-1"],
    ["net-line-1", "foreign"],
    ["net-line-1", "net-line-1"],
  ]) {
    const f = fixture();

    f.answer("VBUS");

    f.afterZoom(ids);

    const r = await f.invoke("vbPcbNet");

    assert.equal(r.ok, false);

    assert.equal(
      r.code,
      "SELECTION_FAILED"
    );

    assert.equal(f.calls.clear, 1);
    assert.equal(f.calls.select, 1);
    assert.equal(f.calls.zoom, 1);

    assert.equal(
      f.calls.toast.length,
      1
    );

    assert(
      !f.calls.toast[0]!.includes("已定位")
    );
  }
});

test("A27 complete net selection with stale or clipped viewport is rejected", async () => {
  for (const viewport of [
    {
      left: 500,
      right: 800,
      bottom: 500,
      top: 800,
    },

    {
      left: 0,
      right: 160,
      bottom: 0,
      top: 200,
    },

    {
      left: 30,
      right: 200,
      bottom: 0,
      top: 200,
    },

    {
      left: 0,
      right: 200,
      bottom: 0,
      top: 140,
    },
  ]) {
    const f = fixture();

    f.answer("VBUS");

    f.viewport(viewport);

    const result = await f.invoke("vbPcbNet");

    assert.equal(result.ok, false);

    assert.equal(
      result.code,
      "VIEWPORT_FAILED"
    );

    assert.equal(f.calls.select, 1);
    assert.equal(f.calls.zoom, 1);

    assert.deepEqual(
      f.selected().sort(),
      ["net-line-1", "net-pad-1"]
    );

    assert(
      f.calls.toast.every(
        (message) => !message.includes("已定位")
      )
    );
  }
});

test("A28 invalid or unavailable network geometry fails before selection", async () => {
  for (const geometry of [
    {
      pcbItemPrimitiveType: "Track",

      start: { x: 10, y: 20 },

      end: undefined,
    },

    {
      pcbItemPrimitiveType: "Via",

      center: {
        x: Number.NaN,
        y: 20,
      },
    },

    {
      pcbItemPrimitiveType: "Pad",

      center: null,
    },

    {
      pcbItemPrimitiveType: "Unknown",
    },
  ]) {
    const f = fixture();

    f.netItems.length = 0;

    f.netItems.push({
      globalIndex: "only-id",
      net: "VBUS",
      ...geometry,
    });

    f.override(["only-id"]);

    f.answer("VBUS");

    const result = await f.invoke("vbPcbNet");

    assert.equal(result.ok, false);

    assert.equal(
      result.code,
      "DATA_UNAVAILABLE"
    );

    assert.equal(f.calls.clear, 0);
    assert.equal(f.calls.select, 0);
    assert.equal(f.calls.zoom, 0);

    assert.deepEqual(f.selected(), ["previous"]);
  }
});

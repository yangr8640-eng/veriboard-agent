import assert from "node:assert/strict";

import {
  createHash,
} from "node:crypto";

import {
  test,
} from "node:test";

import {
  BOM_HEADER,

  loadSmtCatalog,

  parseBom,
  parseCpl,
  parseTsv,

  parseDrill,
  parseImageLayer,
  parseOutline,

  drillLength,
  drillCenter,
  maskBridge,
  slotEdgeDistance,

  reconcileDrills,

  reconcilePhysicalVias,

  readGerberZip,

  reviewSmt,

  rotate,
  direction,
  normalizeAngle,

  resolvePartClass,

  type ManufacturingBytes,
} from "../../apps/engineering-service/src/smt/index.ts";

import {
  twin,
  changeCpl,

  makeZip,
  drillFile,

  SENSOR_MASK,
  SENSOR_PASTE,
  OUTLINE,
} from "./smt-fixture.ts";

const catalog = await loadSmtCatalog();

function review(
  artifacts: ManufacturingBytes
) {
  return reviewSmt({
    artifacts,

    catalog,

    policy: {
      dnpRefs: ["J1"],
    },
  });
}

function replace(
  data: ManufacturingBytes,

  key: "bom" | "cpl",

  from: string,

  to: string
): ManufacturingBytes {
  const text = Buffer.from(data[key])
    .toString("utf8");

  assert(text.includes(from));

  return {
    ...data,

    [key]: Buffer.from(
      text.replace(from, to)
    ),
  };
}

function codes(
  data: ManufacturingBytes
): string[] {
  return review(data).findings.map(
    (f) => f.code
  );
}

test("S01 E2 双板制造文件投影逐位号对账", () => {
  for (const variant of ["A", "B"] as const) {
    const data = twin(variant);

    const b = parseBom(data.bom);

    const c = parseCpl(data.cpl);

    assert.equal(b.length, 14);

    assert.equal(c.length, 21);

    const result = review(data);

    assert.equal(
      result.summary.bomPlacements,

      21
    );

    assert.equal(
      result.summary.factoryPlacements,

      20
    );

    assert.equal(
      result.summary.blocking,

      0,

      JSON.stringify(
        result.findings.filter(
          (f) => f.level === "BLOCK"
        )
      )
    );

    assert.equal(
      result.status,

      "PARTIAL_SUPPORT"
    );

    assert.equal(
      result.rows.length,

      21
    );
  }
});

test("S02 基础库、扩展库及 E2 来源", () => {
  for (const variant of ["A", "B"] as const) {
    const result = review(twin(variant));

    assert.deepEqual(
      result.summary.bomSkus,

      {
        total: 14,

        basic: 5,

        extended: 9,

        unknown: 0,
      }
    );

    assert.deepEqual(
      result.summary.factorySkus,

      {
        total: 13,

        basic: 5,

        extended: 8,

        unknown: 0,
      }
    );
  }

  const led = resolvePartClass(
    catalog,

    "C72043",

    "19-217/GHC-YR1S2/3T"
  );

  assert.equal(led.tier, "EXTENDED");

  assert.equal(
    led.source,

    "e2_verified_snapshot"
  );

  const bulk = resolvePartClass(
    catalog,

    "C2980800",

    "CL21A106KAYNNNE"
  );

  assert.equal(
    bulk.tier,

    "EXTENDED"
  );

  assert.equal(
    bulk.source,

    "supply_3c_device"
  );

  assert.equal(
    resolvePartClass(
      catalog,

      "C72043",

      "WRONG_MPN"
    ).tier,

    "UNKNOWN"
  );
});

test("S03 混装焊盘和插件焊盘分类", () => {
  for (const variant of ["A", "B"] as const) {
    const r = review(twin(variant));

    const expected =
      variant === "A" ? 83 : 84;

    assert.equal(
      r.summary.cplPins,

      expected + 8
    );

    assert.equal(
      r.summary.expectedSmdPads,

      expected
    );

    assert.equal(
      r.summary.expectedThroughPads,

      8
    );

    assert.equal(
      r.summary.factorySmdPads,

      expected
    );

    assert.equal(
      r.summary.factoryThroughPads,

      4
    );

    assert.equal(
      r.summary.observedSmdPads,

      null
    );

    const usb = r.rows.find(
      (v) => v.ref === "USB1"
    )!;

    assert.equal(usb.smdPads, 12);

    assert.equal(usb.throughPads, 4);

    assert.equal(usb.dnp, false);

    assert.equal(
      usb.polarity?.reference,

      "SHELL_PAD_1"
    );

    assert.equal(
      usb.connector?.facing,

      "L"
    );
  }
});

test("S04a BOM 数量与位号重复必检", () => {
  const count = replace(
    twin("A"),

    "bom",

    "1\t2\t",

    "1\t3\t"
  );

  assert(
    codes(count).includes(
      "BOM_QUANTITY_MISMATCH"
    )
  );

  const duplicate = replace(
    twin("A"),

    "bom",

    "C1,C3",

    "C1,C1"
  );

  assert(
    codes(duplicate).includes(
      "BOM_DUPLICATE_REFERENCE"
    )
  );

  assert(
    codes(duplicate).includes(
      "BOM_REFERENCE_MISSING"
    )
  );
});

test("S04b CPL 重复位号与缺失位号", () => {
  const changed = changeCpl(
    twin("A"),

    "C3",

    0,

    "C1"
  );

  const list = codes(changed);

  assert(list.includes("CPL_DUPLICATE_REFERENCE"));

  assert(list.includes("CPL_REFERENCE_MISSING"));
});

test("S04c 错配 SKU 后缀和伪料号", () => {
  const bad = changeCpl(
    twin("A"),

    "U5",

    1,

    "USBLC6-2SC6_C72043"
  );

  assert(
    codes(bad).includes(
      "BOM_CPL_DEVICE_CONFLICT"
    )
  );

  const fake = replace(
    twin("A"),

    "bom",

    "C2891839",

    "C990333"
  );

  assert(
    codes(fake).includes(
      "BOM_LCSC_IDENTITY_INVALID"
    )
  );
});

test("S05 板 A/B 制造文件混用必拒", () => {
  const a = twin("A");

  const b = twin("B");

  for (const mixed of [
    { bom: a.bom, cpl: b.cpl },

    { bom: b.bom, cpl: a.cpl },
  ]) {
    const result = review(mixed);

    assert.equal(
      result.status,

      "BLOCKED"
    );

    assert(
      result.findings.some(
        (f) =>
          f.ref === "U1" &&

          f.code === "BOM_CPL_FOOTPRINT_CONFLICT"
      )
    );
  }
});

test("S06a C404027 零度 BR 与历史 BL 冲突", () => {
  const original = twin("B");

  const result = review(original);

  const u1 = result.rows.find(
    (r) => r.ref === "U1"
  )!;

  assert.equal(
    u1.polarity?.zeroDirection,

    "BR"
  );

  assert.equal(
    u1.polarity?.state,

    "MATCH"
  );

  const wrong = changeCpl(
    original,

    "U1",

    7,

    "18.731mm"
  );

  assert(
    codes(wrong).includes(
      "CPL_PIN1_VECTOR_MISMATCH"
    )
  );

  const bl = changeCpl(
    original,

    "U1",

    2,

    "SOT-23-5_L3.0-W1.7-P0.95-LS2.8-BL"
  );

  const list = codes(bl);

  assert(
    list.includes(
      "TLV755_BR_REFERENCE_REQUIRED"
    )
  );

  assert(
    list.includes(
      "FOOTPRINT_ZERO_REFERENCE_CONFLICT"
    )
  );
});

test("S06b 270 度与负角度零度归一化", () => {
  assert.equal(
    normalizeAngle(-90),

    270
  );

  assert.equal(
    direction(
      rotate(
        { x: -0.7, y: 0 },

        90
      )
    ),

    "B"
  );

  assert.equal(
    direction(
      rotate(
        { x: -0.7, y: 0 },

        -90
      )
    ),

    "T"
  );

  const r = review(twin("A"));

  const c4 = r.rows.find(
    (p) => p.ref === "C4"
  )!;

  const c5 = r.rows.find(
    (p) => p.ref === "C5"
  )!;

  assert.equal(
    c4.polarity?.observedDirection,

    "T"
  );

  assert.equal(
    c5.polarity?.observedDirection,

    "B"
  );
});

test("S06c 底层非对称参考禁止猜测镜像", () => {
  const r = review(
    changeCpl(
      twin("B"),

      "U1",

      10,

      "B"
    )
  );

  const u1 = r.rows.find(
    (v) => v.ref === "U1"
  )!;

  assert.equal(
    u1.polarity?.state,

    "UNMEASURED"
  );

  assert.equal(
    u1.physicalBindingVerified,

    false
  );

  assert(
    r.findings.some(
      (f) =>
        f.code ===
          "BOTTOM_ROTATION_UNCALIBRATED"
    )
  );
});

test("S07 LED 阴极绑定与反向变异", () => {
  const original = review(twin("A"));

  const led = original.rows.find(
    (v) => v.ref === "LED1"
  )!;

  assert.equal(
    led.polarity?.cathodeDirection,

    "L"
  );

  const reverse = changeCpl(
    twin("A"),

    "LED1",

    7,

    "33.831mm"
  );

  assert(
    codes(reverse).includes(
      "CPL_PIN1_VECTOR_MISMATCH"
    )
  );
});

test("S08 USB1 混装与人工工程确认", () => {
  const r = review(twin("A"));

  const list = r.findings.map(
    (f) => f.code
  );

  for (const code of [
    "MIXED_CONNECTOR_SMD_NO",

    "USB_SHELL_POST_SOLDER_REQUIRED",

    "USB_EDGE_MECHANICAL_CONFIRMATION",
  ]) {
    assert(list.includes(code));
  }

  const standard = reviewSmt({
    catalog,

    artifacts: twin("A"),
  });

  assert.equal(
    standard.rows.find(
      (v) => v.ref === "J1"
    )!.dnp,

    false
  );

  assert.equal(
    standard.summary.factoryPlacements,

    21
  );
});

test("S09a SHT40 实际阻焊桥重新复算", () => {
  const mask = parseImageLayer(
    Buffer.from(SENSOR_MASK)
  );

  assert.equal(
    mask.flashes.length,

    5
  );

  const ep = mask.flashes[4]!;

  assert.equal(
    ep.width,

    0.5016
  );

  assert.equal(
    ep.height,

    1.2016
  );

  assert.equal(
    ep.radius,

    0.0508
  );

  for (const f of mask.flashes.slice(0, 4)) {
    assert.equal(
      maskBridge(ep, f),

      0.12332
    );
  }

  const paste = parseImageLayer(
    Buffer.from(SENSOR_PASTE)
  );

  assert.equal(
    paste.flashes[4]!.width,

    0.4
  );

  assert.equal(
    paste.flashes[4]!.height,

    1.1
  );
});

test("S09b SHT40 未取得 CAM 时禁止伪造阻焊桥", () => {
  const result = review(twin("A"));

  const u4 = result.rows.find(
    (r) => r.ref === "U4"
  )!;

  assert.equal(
    u4.sensor?.maskBridgeMm,

    null
  );

  assert.equal(
    u4.sensor?.pasteAreaRatio,

    null
  );

  assert.match(
    result.productionNotes,

    /免洗锡膏/
  );

  assert.match(
    result.productionNotes,

    /严禁水洗/
  );

  assert.match(
    result.productionNotes,

    /溶剂洗板/
  );

  assert.match(
    result.productionNotes,

    /超声波清洗/
  );

  assert.match(
    result.productionNotes,

    /感湿开口/
  );
});

test("S09c 未知宏和负曝光拒绝", () => {
  assert.throws(
    () => parseImageLayer(
      Buffer.from(
        SENSOR_MASK.replace(
          "AMRoundRect",

          "AMUnknown"
        )
      )
    ),

    /UNKNOWN_MACRO/
  );

  assert.throws(
    () => parseImageLayer(
      Buffer.from(
        SENSOR_MASK.replace(
          "G75*",

          "%LPC*%\nG75*"
        )
      )
    ),

    /UNSUPPORTED/
  );
});

test("S10a Excellon Via 子集和 G85 槽孔", () => {
  const pth = parseDrill(
    drillFile([
      "T01",

      "X42.61855Y19.43679",

      "T02",

      "X3.44073Y13.70904G85X3.04074Y13.70904",

      "T03",

      "X29.22199Y34.10301",
    ]),

    true
  );

  const vias = parseDrill(
    drillFile([
      "T01",

      "X42.61855Y19.43679",
    ]),

    true
  );

  const npth = parseDrill(
    drillFile([
      "T04",

      "X6.92061Y20.93392",

      "X6.92061Y15.13408",
    ], false),

    false
  );

  const summary = reconcileDrills(
    pth,

    npth,

    vias
  );

  assert.equal(summary.physicalHoles, 5);

  assert.equal(summary.pthSlots, 1);

  assert.equal(
    summary.viaSubsetVerified,

    true
  );

  const slot = pth[1]!;

  assert.equal(
    drillLength(slot),

    1.19999
  );

  assert(
    Math.abs(
      drillCenter(slot).x - 3.240735
    ) < 1e-9
  );

  const outline = parseOutline(
    Buffer.from(OUTLINE)
  );

  assert.equal(
    slotEdgeDistance(slot, outline),

    2.64074
  );

  assert.equal(
    outline.maxX,

    48.00001
  );
});

test("S10b Via 坐标或孔径不一致必拒", () => {
  const full = parseDrill(
    drillFile([
      "T01",

      "X42.61855Y19.43679",
    ]),

    true
  );

  for (const rows of [
    ["T01", "X42.61856Y19.43679"],

    ["T02", "X42.61855Y19.43679"],
  ]) {
    const subset = parseDrill(
      drillFile(rows),

      true
    );

    assert.throws(
      () => reconcileDrills(
        full,

        [],

        subset
      ),

      /VIA_NOT_PTH_SUBSET/
    );
  }
});

test("S10c 重复孔位与反向 G85 重复槽拒绝", () => {
  assert.throws(
    () => parseDrill(
      drillFile([
        "T02",

        "X3.44073Y13.70904G85X3.04074Y13.70904",

        "X3.04074Y13.70904G85X3.44073Y13.70904",
      ]),

      true
    ),

    /DUPLICATE_LOCATION/
  );
});

test("S11a DEFLATE、UTF-8、CRC 和截断检查", () => {
  const valid = makeZip([
    ["Gerber_BoardOutlineLayer.GKO", OUTLINE],

    ["PCB下单必读.txt", "工艺确认"],
  ]);

  assert.equal(
    readGerberZip(valid).size,

    2
  );

  const broken = Buffer.from(valid);

  const central = broken.readUInt32LE(
    broken.length - 22 + 16
  );

  broken.writeUInt32LE(
    0,

    14
  );

  broken.writeUInt32LE(
    0,

    central + 16
  );

  assert.throws(
    () => readGerberZip(broken),

    /CRC_MISMATCH/
  );

  assert.throws(
    () => readGerberZip(
      valid.subarray(0, valid.length - 1)
    ),

    /ZIP/
  );
});

test("S11b ZIP 路径、重复名称及资源限制", () => {
  for (const name of [
    "../outside.GTL",

    "folder/file.GTL",

    "folder\\file.GTL",

    "CON",

    "A:B",
  ]) {
    assert.throws(
      () => readGerberZip(
        makeZip([[name, "x"]])
      )
    );
  }

  assert.throws(
    () => readGerberZip(
      makeZip([
        ["top.GTL", "one"],

        ["TOP.gtl", "two"],
      ])
    ),

    /DUPLICATE_NAME/
  );

  assert.throws(
    () => readGerberZip(
      makeZip([
        [
          "expanded.GTL",

          Buffer.alloc(1024 * 1024),
        ],
      ])
    ),

    /LIMIT/
  );
});

test("S11c TSV 严格格式与异常输入", () => {
  const valid = twin("A");

  const bomText = Buffer.from(valid.bom)
    .toString("utf8");

  const quoted = bomText.replace(
    "1\t2\tCL21A106KAYNNNE",

    '1\t2\t"abc\t""quoted"""'
  );

  const parsed = parseTsv(
    Buffer.from("\uFEFF" + quoted),

    BOM_HEADER
  );

  assert.equal(
    parsed[0]!.cells[2],

    'abc\t"quoted"'
  );

  assert.throws(
    () => parseBom(
      Buffer.from(bomText + '"unterminated')
    ),

    /UNCLOSED_QUOTE/
  );

  assert.throws(
    () => parseCpl(
      changeCpl(
        valid,

        "U1",

        3,

        "NaNmm"
      ).cpl
    ),

    /MM_REQUIRED/
  );

  assert.throws(
    () => parseCpl(
      changeCpl(
        valid,

        "U1",

        3,

        "788mil"
      ).cpl
    ),

    /MM_REQUIRED/
  );

  assert.throws(
    () => parseCpl(
      changeCpl(
        valid,

        "U1",

        11,

        "Infinity"
      ).cpl
    ),

    /ROTATION/
  );
});

test("S12a 证据分级、零模型及 HOLD", () => {
  const result = review(twin("B"));

  assert.equal(
    result.summary.threeWayReconciled,

    false
  );

  assert.equal(
    result.manufacturingEvidence.M4.established,

    false
  );

  assert.equal(
    result.manufacturingEvidence.M5.established,

    false
  );

  assert.equal(
    result.hardwareRelease,

    "HOLD"
  );

  assert.equal(
    result.officialDfmCertified,

    false
  );

  assert.equal(
    result.placementModelZeroVerified,

    false
  );

  assert.equal(result.modelCalls, 0);

  assert.equal(result.externalModelCalls, 0);
});

test("S12b 审查结果确定性与输入不可变", () => {
  const a = twin("A");

  const before = {
    bom: Buffer.from(a.bom),

    cpl: Buffer.from(a.cpl),
  };

  const first = review(a);

  const second = review(a);

  assert.deepEqual(first, second);

  assert.deepEqual(
    Buffer.from(a.bom),

    before.bom
  );

  assert.deepEqual(
    Buffer.from(a.cpl),

    before.cpl
  );
});


function asUtf16Le(
  input: Uint8Array
): Buffer {
  const text = new TextDecoder(
    "utf-8",

    { fatal: true }
  ).decode(input);

  return Buffer.concat([
    Buffer.from([0xff, 0xfe]),

    Buffer.from(text, "utf16le"),
  ]);
}

function asUtf8Bom(
  input: Uint8Array
): Buffer {
  return Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),

    Buffer.from(input),
  ]);
}

function rawSha256(
  input: Uint8Array
): string {
  return createHash("sha256")
    .update(input)
    .digest("hex");
}

test("S13a 原生 FF FE BOM/CPL 文件头及双板语义等价", () => {
  for (const variant of ["A", "B"] as const) {
    const original = twin(variant);

    const bom = asUtf16Le(original.bom);

    const cpl = asUtf16Le(original.cpl);

    assert.equal(
      bom.subarray(0, 16).toString("hex"),

      "fffe4e006f002e000900510075006100"
    );

    assert.equal(
      cpl.subarray(0, 16).toString("hex"),

      "fffe440065007300690067006e006100"
    );

    assert.equal(
      bom.length % 2,

      0
    );

    assert.equal(
      cpl.length % 2,

      0
    );

    assert.deepEqual(
      parseBom(bom),

      parseBom(original.bom)
    );

    assert.deepEqual(
      parseCpl(cpl),

      parseCpl(original.cpl)
    );

    assert.deepEqual(
      parseBom(asUtf8Bom(original.bom)),

      parseBom(original.bom)
    );

    assert.deepEqual(
      parseCpl(asUtf8Bom(original.cpl)),

      parseCpl(original.cpl)
    );

    const result = review({
      bom,

      cpl,
    });

    assert.equal(
      result.summary.blocking,

      0
    );

    assert.equal(
      result.summary.expectedSmdPads,

      variant === "A" ? 83 : 84
    );

    assert.equal(
      result.summary.factoryThroughPads,

      4
    );

    assert.equal(
      result.status,

      "PARTIAL_SUPPORT"
    );
  }
});

test("S13b UTF-16LE 中文、Ω、合法代理对及引号内换行", () => {
  const original = Buffer.from(
    'A\tB\r\n' +

    '1\t"国巨 5.1kΩ 🟢\t""确认""\r\n第二行"\r\n',

    "utf8"
  );

  const expected = [
    {
      line: 2,

      cells: [
        "1",

        '国巨 5.1kΩ 🟢\t"确认"\n第二行',
      ],
    },
  ];

  for (const bytes of [
    original,

    asUtf8Bom(original),

    asUtf16Le(original),
  ]) {
    assert.deepEqual(
      parseTsv(
        bytes,

        ["A", "B"]
      ),

      expected
    );
  }

  // 非零 byteOffset 视图不能误读整个底层 ArrayBuffer。
  const encoded = asUtf16Le(original);

  const padded = Buffer.concat([
    Buffer.from([0xab, 0xcd, 0xef]),

    encoded,

    Buffer.from([0x12, 0x34]),
  ]);

  const view = new Uint8Array(
    padded.buffer,

    padded.byteOffset + 3,

    encoded.length
  );

  assert.deepEqual(
    parseTsv(view, ["A", "B"]),

    expected
  );
});

test("S13c 奇数字节、孤立高低代理项及非法 UTF-8 必拒", () => {
  const pack = twin("A");

  const encoded = asUtf16Le(pack.bom);

  assert.throws(
    () => parseBom(
      encoded.subarray(
        0,

        encoded.length - 1
      )
    ),

    /SMT_TSV_UTF16LE_LENGTH/
  );

  for (const suffix of [
    // U+D800，孤立高代理项。
    [0x00, 0xd8],

    // U+DC00，孤立低代理项。
    [0x00, 0xdc],

    // 高代理项后直接跟普通 BMP 字符。
    [0x00, 0xd8, 0x41, 0x00],

    // 两个连续高代理项。
    [0x00, 0xd8, 0x01, 0xd8],

    // 逆序代理对。
    [0x00, 0xdc, 0x00, 0xd8],
  ]) {
    const broken = Buffer.concat([
      encoded,

      Buffer.from(suffix),
    ]);

    assert.throws(
      () => parseBom(broken),

      /SMT_TSV_UTF16LE/
    );
  }

  for (const invalid of [
    [0xc3, 0x28],

    [0xc0, 0x80],

    [0xed, 0xa0, 0x80],

    [0xf0, 0x9f, 0x92],
  ]) {
    const broken = Buffer.concat([
      Buffer.from(pack.cpl),

      Buffer.from(invalid),
    ]);

    assert.throws(
      () => parseCpl(broken),

      /SMT_TSV_UTF8/
    );
  }
});

test("S13d BE、UTF-32、无 BOM 双字节、嵌入 BOM、NUL 与资源上限", () => {
  const text = "A\tB\n1\t2\n";

  const utf8 = Buffer.from(
    text,

    "utf8"
  );

  const bareLe = Buffer.from(
    text,

    "utf16le"
  );

  const bareBe = Buffer.from(
    bareLe
  ).swap16();

  const read = (bytes: Uint8Array) =>
    parseTsv(
      bytes,

      ["A", "B"]
    );

  for (const bytes of [
    bareLe,

    bareBe,
  ]) {
    assert.throws(
      () => read(bytes),

      /SMT_TSV_NUL/
    );
  }

  for (const mark of [
    [0xfe, 0xff],

    [0xff, 0xfe, 0x00, 0x00],

    [0x00, 0x00, 0xfe, 0xff],
  ]) {
    assert.throws(
      () => read(
        Buffer.concat([
          Buffer.from(mark),

          bareBe,
        ])
      ),

      /SMT_TSV_UNSUPPORTED_BOM/
    );
  }

  for (const mark of [
    [0xff, 0xfe],

    [0xef, 0xbb, 0xbf],
  ]) {
    assert.throws(
      () => read(
        Buffer.from(mark)
      ),

      /SMT_TSV_EMPTY/
    );
  }

  const repeatedUtf8 =
    asUtf8Bom(asUtf8Bom(utf8));

  const repeatedUtf16 = Buffer.concat([
    Buffer.from([0xff, 0xfe]),

    asUtf16Le(utf8),
  ]);

  for (const bytes of [
    repeatedUtf8,

    repeatedUtf16,

    Buffer.from(
      "A\tB\n1\tX\uFEFFY\n",

      "utf8"
    ),

    Buffer.from(
      "\uFEFFA\tB\n1\tX\uFEFFY\n",

      "utf16le"
    ),

    Buffer.from(
      "\uFEFFA\tB\n1\tX\uFFFEY\n",

      "utf16le"
    ),
  ]) {
    assert.throws(
      () => read(bytes),

      /SMT_TSV_EMBEDDED_BOM/
    );
  }

  for (const bytes of [
    Buffer.from(
      "A\tB\n1\tX\u0000Y\n",

      "utf8"
    ),

    Buffer.from(
      "\uFEFFA\tB\n1\tX\u0000Y\n",

      "utf16le"
    ),
  ]) {
    assert.throws(
      () => read(bytes),

      /SMT_TSV_NUL/
    );
  }

  const oversized = Buffer.alloc(
    8 * 1024 * 1024 + 2
  );

  oversized[0] = 0xff;
  oversized[1] = 0xfe;

  assert.throws(
    () => read(oversized),

    /SMT_TSV_SIZE/
  );
});

test("S13e 混合编码语义一致且原始文件摘要逐字节独立", () => {
  const source = twin("B");

  const baseline = review(source);

  const variants: ManufacturingBytes[] = [
    {
      bom: asUtf16Le(source.bom),

      cpl: source.cpl,
    },

    {
      bom: source.bom,

      cpl: asUtf16Le(source.cpl),
    },

    {
      bom: asUtf16Le(source.bom),

      cpl: asUtf16Le(source.cpl),
    },

    {
      bom: asUtf8Bom(source.bom),

      cpl: asUtf16Le(source.cpl),
    },

    {
      bom: asUtf16Le(source.bom),

      cpl: asUtf8Bom(source.cpl),
    },
  ];

  for (const data of variants) {
    const beforeBom = Buffer.from(data.bom);

    const beforeCpl = Buffer.from(data.cpl);

    const bomSha256 = rawSha256(beforeBom);

    const cplSha256 = rawSha256(beforeCpl);

    const actual = review(data);

    assert.equal(
      actual.hashes.bomSha256,

      bomSha256
    );

    assert.equal(
      actual.hashes.cplSha256,

      cplSha256
    );

    assert.deepEqual(
      actual,

      {
        ...baseline,

        hashes: {
          ...baseline.hashes,

          bomSha256,

          cplSha256,
        },
      },

      "SMT_ENCODING_CHANGED_REVIEW_SEMANTICS"
    );

    assert.deepEqual(
      Buffer.from(data.bom),

      beforeBom
    );

    assert.deepEqual(
      Buffer.from(data.cpl),

      beforeCpl
    );

      assert(
      actual.hashes.bomSha256 !==
        baseline.hashes.bomSha256 ||

      actual.hashes.cplSha256 !==
        baseline.hashes.cplSha256,

      "SMT_RAW_ENCODING_DIGEST_COLLAPSED"
    );
  }
});

test("S14 过孔首项失配后仍须全量匹配并拒绝复用", () => {
  const drills = parseDrill(
    drillFile([
      "T01",

      "X10.00000Y10.00000",

      "X20.00000Y20.00000",

      "X30.00000Y30.00000",
    ]),

    true
  );

  function observed(n: number) {
    return {
      x: n / 0.0254,

      y: n / 0.0254,

      holeDiameter: 0.30505 / 0.0254,
    };
  }

  const mismatch = reconcilePhysicalVias(
    [
      observed(15),

      observed(20),

      observed(30),
    ],

    drills
  );

  assert.equal(mismatch.verified, false);

  assert.equal(mismatch.matched, 2);

  assert.equal(mismatch.missingFromCam, 1);

  assert.equal(mismatch.extraInCam, 1);

  assert.equal(mismatch.ambiguousObserved, 0);

  const duplicate = reconcilePhysicalVias(
    [
      observed(10),

      observed(10),

      observed(20),

      observed(30),
    ],

    drills
  );

  assert.equal(duplicate.verified, false);

  assert.equal(duplicate.matched, 2);

  assert.equal(duplicate.ambiguousObserved, 2);

  assert.equal(duplicate.ambiguousCam, 1);

  assert.equal(duplicate.extraInCam, 0);
});

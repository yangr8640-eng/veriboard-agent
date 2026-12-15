import assert from "node:assert/strict";
import test from "node:test";

import {
  sha256,
  type TreeDifference,
} from "../../apps/project-workspace/src/tree.ts";

import {
  inspectStackup,
} from "../../apps/engineering-service/src/support.ts";

import {
  scanProbeStream,
  samplePages,
  type ProbeProfile,
} from "./native-input.ts";

import {
  verifyNativeInventory,
  classifyScreening,
  type ProbeEvidence,
} from "./native-screen.ts";

import {
  cohortManifest,
} from "./supplement-policy.ts";

import {
  COHORT_SHA256,
  inspectProbeStackup,
  matchBoardCount,
  projectLiveProfile,
  provePageTombstone,
  proveEcfgBackfill,
  proveEcfgTreeDifference,
} from "./probe-compat.ts";

function profile(): ProbeProfile {
  return {
    name: "external",

    boards: ["board", "empty"],

    schematics: [
      {
        uuid: "sch",
        board: "board",
      },
    ],

    sheets: [
      {
        uuid: "active-page",
        schematicUuid: "sch",
      },
      {
        uuid: "deleted-page",
        schematicUuid: "sch",
      },
    ],

    pcbs: [],

    provenancePairCount: 0,
    displayLabelSpecialCount: 0,
  };
}

function tombstone() {
  return [
    '{"type":"DOCHEAD","ticket":4062055}||' +
      '{"docType":"SCH_PAGE","uuid":"deleted-page"}|',

    '{"type":"DELETE_DOC","ticket":4062055,' +
      '"id":"DELETE_DOC"}||{"isDelete":true}|',

    '{"type":"META","ticket":4057068,"id":"META"}||' +
      '{"title":"P1","schematic":"sch","source":"","zIndex":37}',
  ].join("\n");
}

function ecfg() {
  const before = [
    '{"type":"DOCHEAD"}||' +
      '{"docType":"SCH","uuid":"sch","editVersion":"4.1.35"}|',

    '{"type":"META","ticket":11166,"id":"META"}||' +
      '{"title":"Schematic2","source":"","board":"board","zIndex":null}',
  ].join("\n");

  const after = before.replace(
    '{"type":"DOCHEAD"}||',

    '{"type":"DOCHEAD","ticket":11166}||'
  );

  return {
    before,
    after,
  };
}

const ECFG =
  "sch/Schematic2/Schematic2.ecfg";

function diff(): TreeDifference {
  return {
    identical: false,

    beforeSha256: "a".repeat(64),
    afterSha256: "b".repeat(64),

    added: [],
    removed: [],
    modified: [ECFG],

    changedBytes: null,
  };
}

function layer(
  layerId: number,
  zIndex: number,
  kind: string,
  layerType: string,
  thickness: number
) {
  return {
    layerId,
    zIndex,
    kind,
    layerType,
    thickness,
  };
}

type TestLayer = ReturnType<typeof layer>;

interface TestStackup {
  unit: string;
  totalThickness: number;
  layers: TestLayer[];
}

function stackup(): TestStackup {
  return {
    unit: "mil",

    totalThickness:
      66.68046545454546,

    layers: [
      layer(
        5, 3, "other",
        "TOP_SOLDER_MASK", 0.394
      ),

      layer(
        1, 1000, "copper",
        "TOP", 1.379
      ),

      layer(
        361, 1001, "dielectric",
        "SUBSTRATE", 59.449
      ),

      layer(
        15, 1001, "copper",
        "SIGNAL", 1.37795
      ),

      layer(
        362, 1002, "dielectric",
        "SUBSTRATE", 0.46528272727272724
      ),

      layer(
        16, 1003, "copper",
        "SIGNAL", 1.37795
      ),

      layer(
        363, 1004, "dielectric",
        "SUBSTRATE", 0.46528272727272724
      ),

      layer(
        2, 9000, "copper",
        "BOTTOM", 1.378
      ),

      layer(
        6, 10000, "other",
        "BOT_SOLDER_MASK", 0.394
      ),
    ],
  };
}

/**
 * 原生 E11 实测叠层。
 * 保留原始浮点值、物理数组顺序与并列 zIndex。
 */
function e11Stackup(): TestStackup {
  const copper = 1.3779999999999997;

  return {
    unit: "mil",

    totalThickness: 70.994,

    layers: [
      layer(
        3, 1, "other",
        "TOP_SILK", 0
      ),

      layer(
        7, 2, "other",
        "TOP_PASTE_MASK", 0
      ),

      layer(
        5, 3, "other",
        "TOP_SOLDER_MASK", 0.394
      ),

      layer(
        1, 1000, "copper",
        "TOP", copper
      ),

      layer(
        361, 1001, "dielectric",
        "SUBSTRATE", 18.898
      ),

      layer(
        15, 1002, "copper",
        "SIGNAL", copper
      ),

      layer(
        362, 1003, "dielectric",
        "SUBSTRATE", 18.898
      ),

      layer(
        364, 1004, "dielectric",
        "SUBSTRATE", 8
      ),

      layer(
        16, 1004, "copper",
        "SIGNAL", copper
      ),

      layer(
        363, 1005, "dielectric",
        "SUBSTRATE", 18.898
      ),

      layer(
        2, 9000, "copper",
        "BOTTOM", copper
      ),

      layer(
        6, 10000, "other",
        "BOT_SOLDER_MASK", 0.394
      ),

      layer(
        8, 10001, "other",
        "BOT_PASTE_MASK", 0
      ),

      layer(
        4, 10002, "other",
        "BOT_SILK", 0
      ),
    ],
  };
}

function getLayer(
  raw: TestStackup,
  layerId: number
): TestLayer {
  const result = raw.layers.find(
    (l) => l.layerId === layerId
  );

  assert(result, "TEST_LAYER_MISSING");

  return result;
}

function closeThickness(
  raw: TestStackup
): void {
  raw.totalThickness = raw.layers.reduce(
    (sum, l) => sum + l.thickness,
    0
  );
}

function near(
  actual: number | undefined,
  expected: number,
  eps = 1e-8
): void {
  assert(
    typeof actual === "number" &&
      Number.isFinite(actual) &&
      Math.abs(actual - expected) <= eps,

    `Expected ${expected}, observed ${String(actual)}`
  );
}

/**
 * 完全合成的多处并列索引测试夹具。
 * 不进入真实外部工程分母。
 */
function syntheticStackup(
  copperCount: number
): TestStackup {
  assert(
    Number.isSafeInteger(copperCount) &&
      copperCount >= 4 &&
      copperCount <= 16
  );

  const raw: TestStackup = {
    unit: "mil",
    totalThickness: 0,

    layers: [
      layer(
        1, 1000, "copper",
        "TOP", 1
      ),
    ],
  };

  let zIndex = 1000;
  let dielectricId = 361;

  for (let i = 1; i < copperCount; i++) {
    const sublayers = 1 + i % 3;

    for (let j = 0; j < sublayers; j++) {
      raw.layers.push(
        layer(
          dielectricId++,

          ++zIndex,

          "dielectric",
          "SUBSTRATE",

          2
        )
      );
    }

    const bottom =
      i === copperCount - 1;

    raw.layers.push(
      layer(
        bottom ? 2 : 14 + i,

        bottom ? 9000 : zIndex,

        "copper",

        bottom ? "BOTTOM" : "SIGNAL",

        1
      )
    );
  }

  closeThickness(raw);

  return raw;
}

test("P04B-C01 original cohort bytes unchanged", () => {
  const value =
    JSON.stringify(cohortManifest(), null, 2) +
    "\n";

  assert.equal(
    sha256(value),
    COHORT_SHA256
  );
});

test("P04B-C02 tombstone marker counted", () => {
  const result = scanProbeStream(
    Buffer.from(tombstone())
  );

  assert(result.readable);
  assert.equal(result.records, 3);
  assert.equal(result.deleteDocCount, 1);
});

test("P04B-C03 valid deleted sheet proof", () => {
  const proof = provePageTombstone(
    profile(),

    "sch/S/P1.esch2",

    Buffer.from(tombstone())
  );

  assert.equal(proof.uuid, "deleted-page");
  assert.equal(proof.schematicUuid, "sch");
  assert.equal(proof.ticket, 4062055);
  assert.equal(proof.metaTicket, 4057068);
});

test("P04B-C04 original profile preserved", () => {
  const raw = profile();

  const bytes = Buffer.from(tombstone());

  const result = projectLiveProfile(
    raw,

    [{
      path: "sch/S/P1.esch2",
      ...scanProbeStream(bytes),
    }],

    () => bytes
  );

  assert.equal(raw.sheets.length, 2);

  assert.equal(result.declaredPageCount, 2);
  assert.equal(result.activePageCount, 1);
  assert.equal(result.tombstoneCount, 1);

  assert.deepEqual(
    result.profile.sheets.map((s) => s.uuid),

    ["active-page"]
  );

  assert.equal(result.autoMutationAllowed, false);
});

test("P04B-C05 false deletion flag rejected", () => {
  assert.throws(
    () => provePageTombstone(
      profile(),

      "sch/S/P1.esch2",

      Buffer.from(
        tombstone().replace(
          '"isDelete":true',
          '"isDelete":false'
        )
      )
    ),

    /DELETE_DOC_FLAG_INVALID/
  );
});

test("P04B-C06 changed deletion ticket rejected", () => {
  assert.throws(
    () => provePageTombstone(
      profile(),

      "sch/S/P1.esch2",

      Buffer.from(
        tombstone().replace(
          '"ticket":4062055',
          '"ticket":4062056'
        )
      )
    ),

    /DELETE_DOC_TICKET_UNPROVEN/
  );
});

test("P04B-C07 newer META rejected", () => {
  assert.throws(
    () => provePageTombstone(
      profile(),

      "sch/S/P1.esch2",

      Buffer.from(
        tombstone().replace(
          "4057068",
          "4062056"
        )
      )
    ),

    /DELETE_DOC_TICKET_UNPROVEN/
  );
});

test("P04B-C08 wrong deletion parent rejected", () => {
  assert.throws(
    () => provePageTombstone(
      profile(),

      "sch/S/P1.esch2",

      Buffer.from(
        tombstone().replace(
          '"schematic":"sch"',
          '"schematic":"other"'
        )
      )
    ),

    /DELETE_DOC_PARENT_MISMATCH/
  );
});

test("P04B-C09 extra record prevents omission", () => {
  const bytes = Buffer.from(
    tombstone() +
    '|\n{"type":"LINE","ticket":4062056}||{}'
  );

  assert.throws(
    () => projectLiveProfile(
      profile(),

      [{
        path: "sch/S/P1.esch2",
        ...scanProbeStream(bytes),
      }],

      () => bytes
    ),

    /DELETE_DOC_STRUCTURE_UNPROVEN/
  );
});

test("P04B-C10 36 declared pages become 35 active", () => {
  const p = profile();

  p.sheets = [
    ...Array.from(
      { length: 35 },

      (_, i) => ({
        uuid: "p-" + String(i).padStart(2, "0"),
        schematicUuid: "sch",
      })
    ),

    {
      uuid: "deleted-page",
      schematicUuid: "sch",
    },
  ];

  const bytes = Buffer.from(tombstone());

  const result = projectLiveProfile(
    p,

    [{
      path: "sch/S/P1.esch2",
      ...scanProbeStream(bytes),
    }],

    () => bytes
  );

  const group = samplePages(
    result.profile
  )[0]!;

  assert.equal(result.declaredPageCount, 36);
  assert.equal(result.activePageCount, 35);

  assert.equal(group.sampled.length, 3);
  assert.equal(group.omitted.length, 32);

  assert(
    !group.sampled.includes("deleted-page")
  );
});

test("P04B-C11 orphan board count reconciliation", () => {
  const r = matchBoardCount(
    profile(),
    1
  );

  assert(r.matched);

  assert.equal(r.declaredCount, 2);
  assert.equal(r.referencedCount, 1);

  assert.deepEqual(
    r.orphanBoardUuids,
    ["empty"]
  );

  assert.equal(
    r.basis,
    "REFERENCED_COUNT"
  );

  assert.equal(
    r.nativeBoardUuidsVerified,
    false
  );
});

test("P04B-C12 referenced board cannot disappear", () => {
  const p = profile();

  p.pcbs.push({
    uuid: "pcb",
    board: "empty",
  });

  assert.equal(
    matchBoardCount(p, 1).matched,
    false
  );

  assert.equal(
    matchBoardCount(p, 2).matched,
    true
  );
});

test("P04B-C13 orphan count cannot mask missing page", () => {
  const p = profile();

  const result = verifyNativeInventory(
    p,

    {
      projectUuid: "project",

      nameMatched: true,
      stable: true,
      exactDocumentSet: true,

      boardCount: 1,
      schematicCount: 1,

      sheetCount: 1,
      pcbCount: 0,

      pages: [{
        uuid: "active-page",
        schematicUuid: "sch",
      }],

      pcbs: [],
    }
  );

  assert.equal(
    result.boardReconciliation.matched,
    true
  );

  assert.equal(
    result.projectIdentityVerified,
    false
  );

  assert.equal(result.countsMatched, false);
});

test("P04B-C14 exact ECFG ticket insertion", () => {
  const { before, after } = ecfg();

  const proof = proveEcfgBackfill(
    ECFG,
    Buffer.from(before),
    Buffer.from(after),
    profile()
  );

  assert(proof);

  assert.equal(proof.ticket, 11166);

  assert.equal(
    proof.insertedBytes,
    15
  );

  assert.equal(
    proof.remainingBytesIdentical,
    true
  );
});

test("P04B-C15 ECFG wrong ticket rejected", () => {
  const { before, after } = ecfg();

  assert.equal(
    proveEcfgBackfill(
      ECFG,

      Buffer.from(before),

      Buffer.from(
        after.replace("11166", "11167")
      ),

      profile()
    ),

    null
  );
});

test("P04B-C16 ECFG META modification rejected", () => {
  const { before, after } = ecfg();

  assert.equal(
    proveEcfgBackfill(
      ECFG,

      Buffer.from(before),

      Buffer.from(
        after.replace(
          "Schematic2",
          "Schematic3"
        )
      ),

      profile()
    ),

    null
  );
});

test("P04B-C17 existing DOCHEAD ticket rejected", () => {
  const { after } = ecfg();

  assert.equal(
    proveEcfgBackfill(
      ECFG,

      Buffer.from(after),

      Buffer.from(
        after.replace("11166", "11167")
      ),

      profile()
    ),

    null
  );
});

test("P04B-C18 ECFG wrong schematic rejected", () => {
  const { before, after } = ecfg();

  const p = profile();

  p.schematics[0]!.uuid = "other";

  assert.equal(
    proveEcfgBackfill(
      ECFG,

      Buffer.from(before),
      Buffer.from(after),

      p
    ),

    null
  );
});

test("P04B-C19 ECFG plus PCB modification rejected", () => {
  const { before, after } = ecfg();

  const d = diff();

  d.modified.push("pcb/PCB1.epcb2");

  let invoked = false;

  const result = proveEcfgTreeDifference(
    d,
    profile(),

    () => {
      invoked = true;

      return [
        Buffer.from(before),
        Buffer.from(after),
      ] as const;
    }
  );

  assert.equal(result, null);
  assert.equal(invoked, false);
});

test("P04B-C20 tied four-layer physical order", () => {
  const raw = stackup();

  const snapshot = structuredClone(raw);

  assert.equal(
    inspectStackup(raw).valid,
    false
  );

  const result = inspectProbeStackup(raw);

  assert(result.valid);

  assert.equal(result.copperLayers, 4);

  assert.deepEqual(
    result.tiedZIndices,
    [1001]
  );

  assert.equal(
    result.nativeStrictReason,
    "STACKUP_LAYER_INVALID"
  );

  const expected: Record<string, number> = {
    "1": 1.0835,
    "15": 61.910975,
    "16": 63.75420772727273,
    "2": 65.59746545454546,
  };

  for (const [id, z] of Object.entries(expected)) {
    near(result.conductorZMil[id], z);
  }

  assert.deepEqual(raw, snapshot);

  assert.equal(
    result.fabricationStackupCertified,
    false
  );
});

test("P04B-C21 duplicate layerId rejected", () => {
  const raw = stackup();

  raw.layers[5]!.layerId = 15;

  assert.equal(
    inspectProbeStackup(raw).valid,
    false
  );
});

test("P04B-C22 reversed tied layers rejected", () => {
  const raw = stackup();

  const saved = raw.layers[2]!;

  raw.layers[2] = raw.layers[3]!;
  raw.layers[3] = saved;

  assert.equal(
    inspectProbeStackup(raw).valid,
    false
  );
});

test("P04B-C23 copper Z collision rejected", () => {
  const raw = stackup();

  raw.layers[5]!.zIndex = 1001;

  assert.equal(
    inspectProbeStackup(raw).valid,
    false
  );
});

test("P04B-C24 physical thickness mismatch rejected", () => {
  const raw = stackup();

  raw.totalThickness += 0.1;

  assert.equal(
    inspectProbeStackup(raw).valid,
    false
  );
});

test("P04B-C25 zero thickness dielectric rejected", () => {
  const raw = stackup();

  raw.totalThickness -=
    raw.layers[4]!.thickness;

  raw.layers[4]!.thickness = 0;

  assert.equal(
    inspectProbeStackup(raw).valid,
    false
  );
});

test("P04B-C26 ordinary two layer branch unchanged", () => {
  const raw = {
    unit: "mil",
    totalThickness: 62.206,

    layers: [
      layer(
        1, 1000, "copper",
        "TOP", 1.379
      ),

      layer(
        361, 1001, "dielectric",
        "SUBSTRATE", 59.449
      ),

      layer(
        2, 9000, "copper",
        "BOTTOM", 1.378
      ),
    ],
  };

  const strict = inspectStackup(raw);

  const screened =
    inspectProbeStackup(raw);

  assert(strict.valid && screened.valid);

  assert.equal(screened.copperLayers, 2);

  assert.deepEqual(
    screened.conductorZMil,
    strict.conductorZMil
  );

  assert.equal(
    screened.orderBasis,
    "UNIQUE_NATIVE_Z_INDEX"
  );
});

function cleanSchOnly() {
  const p = profile();

  p.sheets = p.sheets.slice(0, 1);

  const inventory = verifyNativeInventory(
    p,

    {
      projectUuid: "project",

      nameMatched: true,

      stable: true,
      exactDocumentSet: true,

      boardCount: 1,
      schematicCount: 1,
      sheetCount: 1,
      pcbCount: 0,

      pages: [{
        uuid: "active-page",
        schematicUuid: "sch",
      }],

      pcbs: [],
    }
  );

  const evidence: ProbeEvidence = {
    inventory,

    schematicPages: [{
      uuid: "active-page",
      schematicUuid: "sch",

      scope: "PAGE",

      componentCount: 1,
      lcscPresentCount: 1,
      admissibleLcscCount: 1,
      catalogSkuMatchCount: 0,

      physicalBindingVerified: false,

      catalogCheckScope:
        "SKU_STRING_MATCH_ONLY",
    }],

    schematicChecks: [{
      schematicUuid: "sch",

      activePageUuid: "active-page",

      scope: "SCHEMATIC",
      state: "MEASURED",

      declaredPages: 1,
      activePages: 1,

      mode: "ALL_PAGES",

      sampled: ["active-page"],
      omitted: [],
      tombstonePageUuids: [],

      fullPageInventoryMeasured: true,

      drcCount: 2,
      fatalError: 0,
      errorCount: 0,
      warn: 2,
      unknown: 0,
    }],

    pcbs: [],

    invocations: [
      { kind: "inventory", status: "RETURNED" },
      { kind: "page", status: "RETURNED" },
      { kind: "schematicDrc", status: "RETURNED" },
    ],

    limitations: [],
  };

  return { p, evidence };
}

test("P04B-C27 SCH-only positive findings measurable", () => {
  const { p, evidence } = cleanSchOnly();

  const result = classifyScreening(
    evidence,
    p
  );

  assert(result.measurementsCompleteForProbeScope);

  assert.equal(
    result.wholeBoardPassEstablished,
    false
  );

  assert.equal(
    result.autoMutationAllowed,
    false
  );
});

test("P04B-C28 missing schematic invocation rejected", () => {
  const { p, evidence } = cleanSchOnly();

  evidence.invocations.pop();

  const result = classifyScreening(
    evidence,
    p
  );

  assert(!result.measurementsCompleteForProbeScope);

  assert(
    result.missingEvidence.includes(
      "NATIVE_CALL_SEQUENCE_INCOMPLETE"
    )
  );
});

test("P04B-C29 altered sample identity rejected", () => {
  const { p, evidence } = cleanSchOnly();

  evidence.schematicChecks[0]!.sampled =
    ["unregistered-page"];

  const result = classifyScreening(
    evidence,
    p
  );

  assert(!result.measurementsCompleteForProbeScope);

  assert(
    result.missingEvidence.includes(
      "SCH_DRC_SCOPE_UNPROVEN"
    )
  );
});

test("P04B-C30 inconsistent DRC total rejected", () => {
  const { p, evidence } = cleanSchOnly();

  evidence.schematicChecks[0]!.drcCount = 0;

  const result = classifyScreening(
    evidence,
    p
  );

  assert(!result.measurementsCompleteForProbeScope);

  assert(
    result.missingEvidence.includes(
      "SCH_DRC_COUNT_INVALID"
    )
  );
});

test("P04B-C31 E11 consecutive dielectric sublayers", () => {
  const raw = e11Stackup();

  const before = structuredClone(raw);

  assert.equal(raw.layers.length, 14);

  assert.equal(
    inspectStackup(raw).reason,
    "STACKUP_LAYER_INVALID"
  );

  const result = inspectProbeStackup(raw);

  assert(result.valid);

  assert.equal(result.copperLayers, 4);

  assert.equal(
    result.orderBasis,
    "NATIVE_ARRAY_DIELECTRIC_COPPER_TIE"
  );

  assert.equal(
    result.nativeStrictReason,
    "STACKUP_LAYER_INVALID"
  );

  assert.deepEqual(
    result.tiedZIndices,
    [1004]
  );

  near(result.conductorZMil["1"], 1.083);
  near(result.conductorZMil["15"], 21.359);
  near(result.conductorZMil["16"], 49.635);
  near(result.conductorZMil["2"], 69.911);

  near(
    result.conductorZMil["16"]! -
      result.conductorZMil["15"]!,

    28.276
  );

  near(
    raw.layers.reduce(
      (sum, l) => sum + l.thickness,
      0
    ),

    70.994
  );

  near(
    raw.totalThickness * 0.0254,
    1.8032476
  );

  assert.equal(
    result.fabricationStackupCertified,
    false
  );

  assert.deepEqual(raw, before);
});

test("P04B-C32 two independent ties on four copper layers", () => {
  const raw = e11Stackup();

  getLayer(raw, 15).zIndex = 1001;

  const result = inspectProbeStackup(raw);

  assert(result.valid);

  assert.equal(result.copperLayers, 4);

  assert.deepEqual(
    result.tiedZIndices,
    [1001, 1004]
  );

  near(result.conductorZMil["1"], 1.083);
  near(result.conductorZMil["15"], 21.359);
  near(result.conductorZMil["16"], 49.635);
  near(result.conductorZMil["2"], 69.911);
});

test("P04B-C33 synthetic six and eight layer independent ties", () => {
  for (const copperCount of [6, 8]) {
    const raw = syntheticStackup(copperCount);

    const snapshot = structuredClone(raw);

    const result = inspectProbeStackup(raw);

    assert(result.valid);

    assert.equal(
      result.copperLayers,
      copperCount
    );

    assert.equal(
      result.tiedZIndices.length,
      copperCount - 2
    );

    assert.equal(
      new Set(result.tiedZIndices).size,
      copperCount - 2
    );

    assert.equal(
      Object.keys(
        result.conductorZMil
      ).length,

      copperCount
    );

    near(
      result.conductorZMil["1"],
      0.5
    );

    near(
      result.conductorZMil["2"],
      raw.totalThickness - 0.5
    );

    let expected = 0.5;

    for (let i = 1; i < copperCount; i++) {
      expected += 1 + 2 * (1 + i % 3);

      const id = i === copperCount - 1
        ? 2
        : 14 + i;

      near(
        result.conductorZMil[String(id)],
        expected
      );
    }

    assert.deepEqual(raw, snapshot);

    assert.equal(
      result.fabricationStackupCertified,
      false
    );
  }
});

test("P04B-C34 unique index projection preserves all physical sublayers", () => {
  const raw = e11Stackup();

  const unique = structuredClone(raw);

  unique.layers.forEach(
    (l, i) => {
      l.zIndex = i + 1;
    }
  );

  const strict = inspectStackup(unique);

  const tied = inspectProbeStackup(raw);

  assert(strict.valid && tied.valid);

  assert.deepEqual(
    tied.conductorZMil,
    strict.conductorZMil
  );

  assert.equal(
    tied.copperLayers,
    strict.copperLayers
  );

  assert.equal(
    inspectProbeStackup(unique).orderBasis,
    "UNIQUE_NATIVE_Z_INDEX"
  );
});

test("P04B-C35 missing dielectric gap rejected even with exact thickness closure", () => {
  for (const removed of [
    [361],
    [362, 364],
    [363],
  ]) {
    const raw = e11Stackup();

    // 保留至少一处合法并列，确保覆盖兼容分支。
    if (removed.includes(364)) {
      getLayer(raw, 15).zIndex = 1001;
    }

    raw.layers = raw.layers.filter(
      (l) => !removed.includes(l.layerId)
    );

    closeThickness(raw);

    const result = inspectProbeStackup(raw);

    assert.equal(
      result.valid,
      false
    );

    assert.equal(
      result.copperLayers,
      null
    );

    assert.deepEqual(
      result.conductorZMil,
      {}
    );
  }
});

test("P04B-C36 three-way equal zIndex rejected", () => {
  const raw = e11Stackup();

  getLayer(raw, 362).zIndex = 1004;

  const result = inspectProbeStackup(raw);

  assert.equal(result.valid, false);
  assert.equal(result.orderBasis, "UNPROVEN");

  assert.deepEqual(
    result.tiedZIndices,
    []
  );
});

test("P04B-C37 dielectric-dielectric tie rejected", () => {
  const raw = e11Stackup();

  getLayer(raw, 15).zIndex = 1001;
  getLayer(raw, 364).zIndex = 1003;

  assert.equal(
    inspectProbeStackup(raw).valid,
    false
  );
});

test("P04B-C38 outer copper tie rejected", () => {
  {
    const raw = e11Stackup();

    getLayer(raw, 2).zIndex = 1005;

    assert.equal(
      inspectProbeStackup(raw).valid,
      false
    );
  }

  {
    const raw = e11Stackup();

    getLayer(raw, 361).zIndex = 1000;

    assert.equal(
      inspectProbeStackup(raw).valid,
      false
    );
  }
});

test("P04B-C39 inverted physical array rejected", () => {
  const raw = e11Stackup();

  getLayer(raw, 15).zIndex = 1001;

  getLayer(raw, 362).zIndex = 1006;

  const result = inspectProbeStackup(raw);

  assert.equal(result.valid, false);

  assert.equal(
    result.nativeStrictReason,
    "STACKUP_LAYER_INVALID"
  );
});

test("P04B-C40 unsupported physical roles rejected", () => {
  {
    const raw = e11Stackup();

    getLayer(raw, 16).layerType = "UNKNOWN";

    assert.equal(
      inspectProbeStackup(raw).valid,
      false
    );
  }

  {
    const raw = e11Stackup();

    getLayer(raw, 362).layerType = "OTHER";

    assert.equal(
      inspectProbeStackup(raw).valid,
      false
    );
  }

  {
    const raw = e11Stackup();

    const internal = getLayer(raw, 362);

    internal.kind = "other";
    internal.layerType = "UNKNOWN";

    assert.equal(
      inspectProbeStackup(raw).valid,
      false
    );
  }

  {
    const raw = e11Stackup();

    raw.layers.push(
      layer(
        365,
        10003,
        "dielectric",
        "SUBSTRATE",
        1
      )
    );

    closeThickness(raw);

    assert.equal(
      inspectProbeStackup(raw).valid,
      false
    );
  }
});

test("P04B-C41 sublayer thickness and closure tolerance enforced", () => {
  for (const value of [
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ]) {
    const raw = e11Stackup();

    getLayer(raw, 364).thickness = value;

    if (Number.isFinite(value)) {
      closeThickness(raw);
    }

    assert.equal(
      inspectProbeStackup(raw).valid,
      false
    );
  }

  {
    const raw = e11Stackup();

    raw.totalThickness += 0.009;

    assert.equal(
      inspectProbeStackup(raw).valid,
      true
    );
  }

  {
    const raw = e11Stackup();

    raw.totalThickness += 0.011;

    assert.equal(
      inspectProbeStackup(raw).valid,
      false
    );
  }

  {
    const raw = e11Stackup();

    raw.unit = "mm";

    assert.equal(
      inspectProbeStackup(raw).valid,
      false
    );
  }
});

test("P04B-C42 complete diagnostic observation still requires copper inventory", () => {
  const { p, evidence } = cleanSchOnly();

  p.boards = ["board"];

  p.pcbs = [{
    uuid: "pcb",
    board: "board",
  }];

  evidence.inventory = verifyNativeInventory(
    p,

    {
      projectUuid: "project",

      nameMatched: true,
      stable: true,
      exactDocumentSet: true,

      boardCount: 1,
      schematicCount: 1,
      sheetCount: 1,
      pcbCount: 1,

      pages: [{
        uuid: "active-page",
        schematicUuid: "sch",
      }],

      pcbs: [{
        uuid: "pcb",
        parentProjectMatched: true,
      }],
    }
  );

  const rawStackup = e11Stackup();

  const stack =
    inspectProbeStackup(rawStackup);

  assert(stack.valid);

  evidence.pcbs.push({
    uuid: "pcb",

    boardUuid: "board",
    detached: false,

    copperLayers: stack.copperLayers,

    stackup: stack,
    rawStackup,

    componentCount: 1,

    components: {
      componentCount: 1,
      lcscPresentCount: 1,
      admissibleLcscCount: 1,
      catalogSkuMatchCount: 0,

      physicalBindingVerified: false,

      catalogCheckScope:
        "SKU_STRING_MATCH_ONLY",
    },

    traceCount: 3,
    viaCount: 2,

    unsupportedCopper: {
      Pour: 1,
      Arc: 0,
      Fill: 0,
      Region: 0,
      Polyline: 0,
    },

    errors: [],

    drcState: "MEASURED",
    drcCount: 1,

    ratlineState: "MEASURED",
    ratlineCount: 0,

    strict: false,
    nativeConsistent: true,
    singleObservationOnly: true,
  });

  evidence.invocations.push(
    {
      kind: "pcbInventory",
      status: "RETURNED",
    },

    {
      kind: "pcbDrc",
      status: "RETURNED",
    }
  );

  const complete = classifyScreening(
    evidence,
    p
  );

  assert.equal(
    complete.measurementsCompleteForProbeScope,
    true
  );

  assert.deepEqual(
    complete.missingEvidence,
    []
  );

  assert.equal(
    complete.wholeBoardPassEstablished,
    false
  );

  assert.equal(
    complete.autoMutationAllowed,
    false
  );

  const incompleteTrace =
    structuredClone(evidence);

  incompleteTrace.pcbs[0]!.traceCount = null;

  const missingTrace = classifyScreening(
    incompleteTrace,
    p
  );

  assert.equal(
    missingTrace.measurementsCompleteForProbeScope,
    false
  );

  assert(
    missingTrace.missingEvidence.includes(
      "PCB_INVENTORY_PARTIAL"
    )
  );

  const incompleteCopper =
    structuredClone(evidence);

  incompleteCopper.pcbs[0]!.unsupportedCopper = {
    Pour: null,
    Arc: 0,
    Fill: 0,
    Region: 0,
    Polyline: 0,
  };

  const missingCopper = classifyScreening(
    incompleteCopper,
    p
  );

  assert.equal(
    missingCopper.measurementsCompleteForProbeScope,
    false
  );

  assert(
    missingCopper.missingEvidence.includes(
      "COPPER_INVENTORY_PARTIAL"
    )
  );

  const staleStackup =
    structuredClone(evidence);

  const changed = e11Stackup();

  getLayer(changed, 364).thickness += 1;
  getLayer(changed, 363).thickness -= 1;

  staleStackup.pcbs[0]!.rawStackup = changed;

  const inconsistent = classifyScreening(
    staleStackup,
    p
  );

  assert.equal(
    inconsistent.measurementsCompleteForProbeScope,
    false
  );

  assert(
    inconsistent.missingEvidence.includes(
      "STACKUP_UNMEASURED"
    )
  );
});

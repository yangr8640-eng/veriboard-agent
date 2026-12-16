import assert from "node:assert/strict";

import {
  loadSmtCatalog,

  readManufacturingDirectory,

  readGerberZip,

  reviewSmt,

  type ManufacturingBytes,
} from "../../apps/engineering-service/src/smt/index.ts";

const args = process.argv.slice(2);

assert.equal(
  args.length,

  2,

  "EXPECTED_BOARD_A_AND_BOARD_B_DIRECTORIES"
);

const catalog = await loadSmtCatalog();

const a = readManufacturingDirectory(
  args[0]!
);

const b = readManufacturingDirectory(
  args[1]!
);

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

function check(
  variant: "A" | "B",

  data: ManufacturingBytes
) {
  assert(
    data.gerber,

    "E2_GERBER_REQUIRED"
  );

  const zip = readGerberZip(
    data.gerber
  );

  assert.equal(
    zip.size,

    15,

    "E2_ZIP_ENTRY_COUNT"
  );

  const result = review(data);

  const blocking = result.findings.filter(
    (f) => f.level === "BLOCK"
  );

  if (blocking.length) {
    console.error(
      JSON.stringify({
        variant,

        blocking,

        findings:
          result.findings,
      }, null, 2)
    );
  }

  assert.deepEqual(
    blocking,

    [],

    "E2_UNEXPECTED_BLOCKING_FINDINGS"
  );

  const summary = result.summary;

  assert.equal(summary.bomRows, 14);

  assert.equal(summary.bomPlacements, 21);

  assert.equal(summary.cplPlacements, 21);

  assert.equal(summary.factoryPlacements, 20);

  assert.equal(
    summary.cplPins,

    variant === "A" ? 91 : 92
  );

  assert.equal(
    summary.expectedSmdPads,

    variant === "A" ? 83 : 84
  );

  assert.equal(
    summary.factorySmdPads,

    variant === "A" ? 83 : 84
  );

  assert.equal(
    summary.factoryThroughPads,

    4
  );

  assert.equal(
    summary.expectedThroughPads,

    8
  );

  assert.equal(
    summary.observedSmdPads,

    null
  );

  assert.equal(
    summary.threeWayReconciled,

    false
  );

  assert.equal(
    result.status,

    "PARTIAL_SUPPORT"
  );

  assert.deepEqual(
    summary.bomSkus,

    {
      total: 14,

      basic: 5,

      extended: 9,

      unknown: 0,
    }
  );

  assert.deepEqual(
    summary.factorySkus,

    {
      total: 13,

      basic: 5,

      extended: 8,

      unknown: 0,
    }
  );

  const cam = result.cam;

  assert(cam);

  assert.equal(
    cam.physicalHolesInProvidedDrills,

    variant === "A" ? 26 : 32
  );

  assert.equal(
    cam.vias,

    variant === "A" ? 16 : 22
  );

  assert.equal(
    cam.pth,

    variant === "A" ? 24 : 30
  );

  assert.equal(cam.npth, 2);

  assert.equal(cam.platedSlots, 4);

  assert.equal(cam.viaSubsetVerified, true);

  assert.equal(cam.topPasteProvided, true);

  assert.equal(cam.bottomPasteProvided, false);

  assert.equal(cam.widthMm, 48.00001);

  assert.equal(cam.heightMm, 36);

  function row(ref: string) {
    const found = result.rows.find(
      (item) => item.ref === ref
    );

    assert(
      found,

      "E2_REFERENCE_MISSING:" + ref
    );

    return found;
  }

  const usb = row("USB1");

  assert.equal(usb.smdFlag, false);

  assert.equal(usb.dnp, false);

  assert.equal(usb.connector?.smdPads, 12);

  assert.equal(usb.connector?.shellPads, 4);

  assert.equal(
    usb.connector?.matchedShellSlots,

    4
  );

  assert.equal(
    usb.connector?.matchedLocatorHoles,

    2
  );

  assert.equal(
    usb.connector?.nearestSlotEdgeMm,

    2.64074
  );

  assert.equal(
    usb.connector?.mechanicalClearanceCertified,

    false
  );

  assert.equal(
    usb.polarity?.reference,

    "SHELL_PAD_1"
  );

  assert.equal(
    usb.connector?.facing,

    "L"
  );

  for (const [ref, quadrant] of [
    ["U1", "BR"],

    ["U2", "BL"],

    ["U3", "BL"],

    ["U4", "TL"],

    ["U5", "BL"],
  ]) {
    assert.equal(
      row(ref!).polarity?.zeroDirection,

      quadrant,

      "E2_PIN1_QUADRANT:" + ref
    );

    assert.equal(
      row(ref!).polarity?.state,

      "MATCH"
    );
  }

  assert.equal(
    row("LED1").polarity?.cathodeDirection,

    "L"
  );

  assert.equal(row("J1").dnp, true);

  const sensor = row("U4").sensor;

  assert(sensor);

  assert.equal(
    sensor.maskBridgeMm,

    0.12332,

    "E2_MASK_BRIDGE"
  );

  assert(
    sensor.maskBridgeMil !== null &&

    Math.abs(
      sensor.maskBridgeMil - 4.855118
    ) < 0.00001,

    "E2_MASK_BRIDGE_MIL"
  );

  assert.equal(
    sensor.pasteOneToOne,

    true,

    "E2_EP_PASTE_RATIO"
  );

  assert(
    sensor.pasteAreaRatio !== null &&

    Math.abs(
      sensor.pasteAreaRatio - 1
    ) < 0.0001
  );

  assert.match(
    result.productionNotes,

    /严禁水洗/
  );

  assert.match(
    result.productionNotes,

    /超声波清洗/
  );

  assert.equal(
    result.hardwareRelease,

    "HOLD"
  );

  assert.equal(
    result.externalModelCalls,

    0
  );

  assert.deepEqual(
    review(data),

    result,

    "E2_NONDETERMINISTIC_REPORT"
  );

  return {
    variant,

    status: result.status,

    hashes: result.hashes,

    summary,

    cam,

    u1: row("U1"),

    led: row("LED1"),

    sensor,

    connector: usb.connector,

    findings: result.findings,

    productionNotes:
      result.productionNotes,

    hardwareRelease:
      result.hardwareRelease,
  };
}

const boardA = check("A", a);

const boardB = check("B", b);

for (const combination of [
  {
    bom: a.bom,
    cpl: b.cpl,
    gerber: b.gerber,
  },

  {
    bom: b.bom,
    cpl: a.cpl,
    gerber: a.gerber,
  },

  {
    bom: a.bom,
    cpl: a.cpl,
    gerber: b.gerber,
  },

  {
    bom: b.bom,
    cpl: b.cpl,
    gerber: a.gerber,
  },
]) {
  const crossed = review(combination);

  assert.equal(
    crossed.status,

    "BLOCKED",

    "E2_CROSSED_PACKAGE_ACCEPTED"
  );

  assert(
    crossed.findings.some(
      (f) =>
        f.level === "BLOCK" &&
        f.ref === "U1"
    ),

    "E2_CROSSED_PACKAGE_CAUSE_NOT_LOCALIZED"
  );
}

console.log(
  JSON.stringify({
    verified: true,

    scope: "E2_REAL_EXPORT_OFFLINE_REVIEW",

    fullPcbReadbackExecuted: false,

    boards: [
      boardA,

      boardB,
    ],

    rejectedCrossedPackages: 4,

    externalModelCalls: 0,

    hardwareRelease: "HOLD",
  }, null, 2)
);

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  DEFAULT_B01_NATURAL_LANGUAGE_SPEC,
  compileIntentToContract,
  parseNaturalLanguageSpec,
  projectRequiredToObservedForSimulation,
} from "../../intent-compiler/src/index.ts";
import {
  DEFAULT_LDO_CANDIDATE_CATALOG,
  planWholeOrder,
  type SupplyInput,
  type ObservedSupplyBoard,
} from "../src/index.ts";

interface DevCase {
  id: string;
  track: string;
  kind: string;
  input: SupplyInput;
  setup: { mutations?: Array<{ op: string; target: string; args: string[] }> };
  truth: {
    decision: string;
    winner: string | null;
    mask: number;
    replacements: Record<string, string>;
    optimumMicro: number | null;
    reason: string | null;
  };
}

const dev = (
  JSON.parse(
    readFileSync(new URL("../../../fixtures/stress-3c/v1/dev.json", import.meta.url), "utf8")
  ) as DevCase[]
).filter((x) => x.track === "B03");

function mother(): ObservedSupplyBoard {
  return {
    components: {
      USB1: "C165948",
      U1: "C2891839",
      U2: "C529330",
      U3: "C2977777",
      U4: "C2909890",
      U5: "C7519",
      J1: "C2691448",
      LED1: "C72043",
      R1: "C105580",
      R2: "C105580",
      R3: "C114668",
      R4: "C114668",
      R5: "C22548",
      R6: "C98220",
      C1: "C2980800",
      C3: "C2980800",
      C2: "C77055",
      C4: "C77055",
      C5: "C77055",
      C6: "C77055",
      C7: "C77055",
    },
    u1PinNets: { "1": "GND", "2": "3V3", "3": "VBUS", "4": "3V3" },
  };
}

function example(kind: string): SupplyInput {
  return structuredClone(dev.find((r) => r.kind === kind)!.input);
}

test("legacy catalog contains four distinct real candidates", () => {
  const a = DEFAULT_LDO_CANDIDATE_CATALOG;
  assert.equal(a.length, 4);
  assert.equal(a.filter((x) => x.isDecoy).length, 3);
  assert(a.every((x) => /^C(?!99)[1-9]\d*$/.test(x.lcsc)));
  assert.equal(new Set(a.map((x) => x.deviceUuid)).size, 4);
  assert.equal(a[2]!.lcsc, "C39051");
  assert.equal(a[2]!.regulatorSpec.thetaJaCPerW, 336);
});

test("all public development supply cases reconcile exactly", () => {
  assert.equal(dev.length, 20);
  for (const row of dev) {
    const board = mother();
    // Simulate the physical observation, never pass setup or truth to planner.
    for (const mutation of row.setup.mutations ?? []) {
      assert.equal(mutation.op, "REWIRE");
      assert.equal(mutation.target, "U1.4");
      board.u1PinNets["4"] = mutation.args[0]!;
    }
    const original = structuredClone(board);
    const input = structuredClone(row.input);
    const result = planWholeOrder(board, input);

    assert.deepEqual(board, original, row.id);
    assert.deepEqual(input, row.input, row.id);
    assert.equal(result.decision, row.truth.decision, row.id);
    assert.equal(result.winnerLdo, row.truth.winner, row.id);
    assert.equal(result.mask, row.truth.mask, row.id);
    assert.deepEqual(result.replacements, row.truth.replacements, row.id);
    assert.equal(result.optimumMicro, row.truth.optimumMicro, row.id);
    assert.equal(result.refusalReason, row.truth.reason, row.id);

    if (result.refusalReason !== "SOURCE_NET_CONFLICT") {
      assert.equal(result.ldoAudits.length, 13);
      assert.equal(result.passiveAudits.length, 32);
    }
    assert.equal(result.ecoPlan.length, Object.keys(result.replacements).length);
    assert.equal(new Set(result.ecoPlan.map((x) => x.targetRef)).size, result.ecoPlan.length);
    for (const op of result.ecoPlan) {
      assert.equal(op.kind, "REPLACE_COMPONENT");
      assert.equal(op.payload.newLcsc, result.replacements[op.targetRef]);
      assert.match(String(op.payload.deviceUuid), /^[a-f0-9]{32}$/);
      assert.match(String(op.payload.libraryUuid), /^[a-f0-9]{32}$/);
      assert(Array.isArray(op.payload.pinBindings));
      assert(op.reversible);
    }
    if (result.decision !== "MIGRATE") {
      assert.deepEqual(result.ecoPlan, []);
      assert.deepEqual(result.replacements, {});
    }
    if (result.decision === "REFUSE") assert.equal(result.optimumMicro, null);
  }
});

test("source split is rejected before any partial passive ECO", () => {
  const b = mother();
  b.u1PinNets["4"] = "3V3_SENSE";
  const original = structuredClone(b);
  const x = planWholeOrder(b, example("stockout"));
  assert.equal(x.decision, "REFUSE");
  assert.equal(x.refusalReason, "SOURCE_NET_CONFLICT");
  assert.deepEqual(x.ecoPlan, []);
  assert.deepEqual(x.replacements, {});
  assert.equal(x.optimumMicro, null);
  assert.deepEqual(b, original);
});

test("missing source pin is not silently filled from defaults", () => {
  const b = mother();
  delete b.u1PinNets["2"];
  assert.equal(planWholeOrder(b, example("saving")).refusalReason, "SOURCE_NET_CONFLICT");
});

test("price inversion at 3472 and 3473 is exact to one microCNY", () => {
  const a = example("saving");
  a.allowedGroups = [0];
  for (const q of [3472, 3473]) {
    a.batchSizeBoards = q;
    const source = planWholeOrder(mother(), { ...a, allowedGroups: [] });
    const result = planWholeOrder(mother(), a);
    assert.notEqual(source.optimumMicro, null);
    if (q === 3472) {
      assert.equal(result.decision, "MIGRATE");
      assert.equal(result.mask, 1);
      assert.equal(source.optimumMicro! - result.optimumMicro!, 1280);
      assert.deepEqual(result.replacements, { R1: "C23186", R2: "C23186" });
    } else {
      assert.equal(result.decision, "KEEP");
      assert.equal(result.mask, 0);
      assert.equal(source.optimumMicro, result.optimumMicro);
      assert.equal(2 * q * (7920 - 5040) - 20000000, 4480);
    }
  }
});

test("exact cost tie preserves the original group", () => {
  const a = example("saving");
  a.batchSizeBoards = 200;
  a.allowedGroups = [1];
  const x = planWholeOrder(mother(), a);
  assert.equal(x.decision, "KEEP");
  assert.equal(x.mask, 0);
  assert.deepEqual(x.ecoPlan, []);
});

test("stock aggregation prevents partial same-SKU substitutions", () => {
  const a = example("saving");
  a.batchSizeBoards = 20;
  a.allowedGroups = [0];
  a.stock.C23186 = 39;
  const insufficient = planWholeOrder(mother(), a);
  assert.equal(insufficient.decision, "KEEP");
  assert.equal(insufficient.mask, 0);
  a.stock.C23186 = 40;
  const sufficient = planWholeOrder(mother(), a);
  assert.equal(sufficient.mask, 1);
  assert.equal(sufficient.cost!.quantities.C23186, 40);
});

test("fixed bulk capacitor stock also aggregates across both placements", () => {
  const a = example("saving");
  a.batchSizeBoards = 100;
  a.stock.C2980800 = 199;
  const x = planWholeOrder(mother(), a);
  assert.equal(x.refusalReason, "INSUFFICIENT_STOCK");
  assert.deepEqual(x.ecoPlan, []);
});

test("passive electrical and package decoys are excluded", () => {
  const x = planWholeOrder(mother(), example("saving"));
  const groups = (id: string) => x.passiveAudits.find((p) => p.lcsc === id)!.compatibleGroups;
  assert(groups("C14663").includes(4));
  assert(groups("C23186").includes(0));
  assert(!groups("C105872").includes(0)); // 0402
  assert(!groups("C84375").includes(0)); // 0805
  assert(!groups("C45000").includes(4)); // 16V
  assert(!groups("C2762593").includes(4)); // X5R
  assert(!groups("C106221").includes(4)); // Y5V
});

test("three-pin and five-pin migrations preserve semantic roles", () => {
  const a = example("stockout");
  for (const id of ["C5446", "C39051", "C404027"]) {
    const b = structuredClone(a);
    b.batchSizeBoards = 20;
    b.ambientC = 25;
    b.peakMa = 150;
    b.continuousMa = 75;
    for (const other of ["C5446", "C39051", "C404027"])
      b.stock[other] = other === id ? 20 : 0;
    const x = planWholeOrder(mother(), b);
    assert.equal(x.winnerLdo, id);
    const op = x.ecoPlan.find((o) => o.targetRef === "U1")!;
    const pins = op.payload.pinBindings as Array<{
      pinNumber: string;
      targetNet?: string;
      disposition: string;
    }>;
    assert.equal(pins.length, id === "C404027" ? 5 : 3);
    assert.equal(x.cost!.smtPadsPerBoard, id === "C404027" ? 88 : 86);
    const nets = pins.map((p) => p.targetNet ?? null);
    assert.deepEqual(
      nets,
      id === "C404027" ? ["VBUS", "GND", "VBUS", null, "3V3"] : ["GND", "3V3", "VBUS"]
    );
    if (id === "C404027") assert.equal(pins[3]!.disposition, "NO_CONNECT");
  }
});

test("thermal screen selects second-cheapest legal candidate at 55C", () => {
  const a = example("stockout");
  a.ambientC = 55;
  a.peakMa = 230;
  a.continuousMa = 120;
  const x = planWholeOrder(mother(), a);
  assert.equal(x.winnerLdo, "C404027");
  assert(
    x.ldoAudits.find((v) => v.lcsc === "C39051")!.rejectionReasons.includes("THERMAL_LIMIT")
  );
});

test("supplier refusal diagnostics are deterministic", () => {
  const a = example("stockout");
  a.peakMa = 250;
  a.continuousMa = 90;
  a.ambientC = 40;
  const run = (patch: Partial<SupplyInput>) => planWholeOrder(mother(), { ...a, ...patch });
  assert.equal(run({ vinMinMv: 3500 }).refusalReason, "DROPOUT_MARGIN");
  assert.equal(run({ continuousMa: 210 }).refusalReason, "THERMAL_LIMIT");
  assert.equal(run({ ambientC: 55, continuousMa: 180 }).refusalReason, "THERMAL_LIMIT");
  assert.equal(run({ peakMa: 600 }).refusalReason, "CURRENT_LIMIT");
  assert.equal(
    run({
      enableRequirement: {
        mode: "external_active_low",
        highMv: 5800,
        allowInverter: false,
      },
    }).refusalReason,
    "ENABLE_INCOMPATIBLE"
  );
  const empty = run({ stock: { C2891839: 0, C5446: 0, C39051: 0, C404027: 0 } });
  assert.equal(empty.refusalReason, "INSUFFICIENT_STOCK");
  assert.equal(empty.evaluatedCount, 0);
  assert.deepEqual(empty.ecoPlan, []);
});

test("unknown or invalid input fails closed", () => {
  const b = mother(),
    a = example("saving");
  b.components.R1 = "C105872";
  assert.equal(planWholeOrder(b, a).refusalReason, "UNSUPPORTED_SOURCE_BOM");
  assert.equal(
    planWholeOrder(mother(), { ...a, batchSizeBoards: 0 }).refusalReason,
    "INVALID_SUPPLY_INPUT"
  );
  assert.equal(
    planWholeOrder(mother(), { ...a, continuousMa: NaN }).refusalReason,
    "INVALID_SUPPLY_INPUT"
  );
});

test("runtime supply modules do not import other decision engines", () => {
  const dir = new URL("../src/", import.meta.url);
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
    const text = readFileSync(new URL(name, dir), "utf8");
    for (const m of text.matchAll(/(?:from\s*|import\s*\(?\s*)["']([^"']+)["']/g)) {
      const id = m[1]!;
      assert(!id.includes("independent-" + "oracle"), name);
    }
    assert(!text.includes("dev.json"), name);
  }
});

test("stocked original cannot bypass the electrical envelope", () => {
  const a = example("saving");
  for (const patch of [
    { vinMinMv: 3000 },
    { peakMa: 1500 },
    { continuousMa: 210, ambientC: 55 },
    { outputRangeMv: [3150, 3200] as [number, number] },
  ]) {
    const x = planWholeOrder(mother(), { ...a, ...patch });
    assert.equal(x.decision, "REFUSE");
    assert.equal(x.winnerLdo, null);
    assert.equal(x.optimumMicro, null);
    assert.deepEqual(x.ecoPlan, []);
    assert.equal(x.ldoAudits.find((v) => v.lcsc === "C2891839")!.approved, false);
  }
});

test("source pin map requires four own properties", () => {
  const b = mother();
  b.u1PinNets = Object.assign(Object.create({ "4": "3V3" }), {
    "1": "GND",
    "2": "3V3",
    "3": "VBUS",
    "5": "NC",
  });
  assert.equal(planWholeOrder(b, example("stockout")).refusalReason, "SOURCE_NET_CONFLICT");
});

test("PCB split VOUT cannot be concealed by matching schematic nets", () => {
  const doc = projectRequiredToObservedForSimulation(
    compileIntentToContract(parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC))
  );
  const b = mother();
  for (const c of doc.components) c.lcscPartNumber.observed = b.components[c.designator]!;
  const u = doc.components.find((c) => c.designator === "U1")!;
  u.pcbPlacement = {
    xMil: 100,
    yMil: 100,
    layerId: 1,
    rotationDeg: 0,
    pads: u.pins.map((p) => ({
      padNumber: p.pinNumber,
      xMil: 100,
      yMil: 100,
      netName: b.u1PinNets[p.pinNumber]!,
    })),
  };
  assert.equal(planWholeOrder(doc, example("stockout")).decision, "MIGRATE");
  u.pcbPlacement.pads.find((p) => p.padNumber === "4")!.netName = "3V3_SENSE";
  const before = structuredClone(doc);
  const result = planWholeOrder(doc, example("stockout"));
  assert.equal(result.refusalReason, "SOURCE_NET_CONFLICT");
  assert.deepEqual(result.ecoPlan, []);
  assert.deepEqual(doc, before);
});

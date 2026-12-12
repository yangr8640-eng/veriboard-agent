import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { evaluateAgainst } from "../src/score.ts";
import {
  copperCenters,
  copperGraph,
  xyzDistanceMm,
  auditUntouched,
  qualifyLdo,
  riseTimeNs,
  optimizeOrder,
  frozenRows,
  countRepair,
  contentRef,
  verifyRefusal,
  treeBytes,
  verifyTree,
  evaluateTrial,
  aggregateSplitScore,
  openFrame,
  MOTHER,
  boardPart,
  protocol,
  type PCB,
  type Stack,
  type Pad,
  type Ref,
  type Trial,
  type Frame,
  type SupplyInput,
  type SchBlob,
  type Mutation,
} from "../src/index.ts";

const dev = frozenRows("dev");
const stack: Stack = {
  unit: "mil",
  totalThickness: 62.206,
  layers: [
    { layerId: 1, zIndex: 1000, kind: "copper", thickness: 1.379 },
    { layerId: 361, zIndex: 1001, kind: "dielectric", thickness: 59.449 },
    { layerId: 2, zIndex: 9000, kind: "copper", thickness: 1.378 },
  ],
};
function pad(id: string, net: string, x: number, layer: number, contacts: string[]): Pad {
  return { id, ref: id, net, x, y: 0, layer, contacts, metallization: true, hole: null };
}
function graphBoard(): PCB {
  return {
    parts: [],
    unsupportedCopperCount: 0,
    outline: { minX: 0, minY: 0, maxX: 1000, maxY: 1000 },
    pads: [
      pad("U.1", "3V3", 0, 1, ["a"]),
      pad("C.1", "3V3", 40, 1, ["a"]),
      pad("U.2", "GND", 0, 1, ["b"]),
      pad("C.2", "GND", 40, 1, ["b"]),
    ],
    lines: [
      { id: "a", net: "3V3", layer: 1, width: 10, a: { x: 0, y: 0 }, b: { x: 40, y: 0 }, contacts: [] },
      { id: "b", net: "GND", layer: 1, width: 10, a: { x: 0, y: 5 }, b: { x: 40, y: 5 }, contacts: [] },
    ],
    vias: [],
  };
}

test("independent imports only", () => {
  const dir = new URL("../src/", import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
    const text = readFileSync(new URL(f, dir), "utf8");
    for (const m of text.matchAll(/(?:from\s*|import\s*\(?\s*)["']([^"']+)["']/g))
      assert(/^(?:node:|\.[/][\w-]+\.ts$)/.test(m[1]!), `${f}:${m[1]}`);
    assert(!text.includes("@veriboard/"), f);
  }
});

test("stackup-derived copper centroid Z", () => {
  const z = copperCenters(stack);
  assert(Math.abs(z.get(2)! - z.get(1)! - 60.8275) < 1e-8);
  const a = pad("p", "3V3", 0, 1, []),
    b = pad("q", "3V3", 0, 2, []);
  assert(Math.abs(xyzDistanceMm(a, b, z) - 1.5450185) < 1e-8);
});

test("nearby capacitor without supply or ground copper is rejected", () => {
  const p = graphBoard();
  const g = copperGraph(p, stack);
  const pair = g.pair("U.1", "U.2", "C.1", "C.2");
  assert.equal(pair.distanceMm, 1.016);
  assert.equal(pair.powerPath.length, 3);
  assert.equal(pair.returnPath.length, 3);
  for (const i of [1, 3]) {
    const bad = structuredClone(p);
    bad.pads[i]!.contacts = [];
    assert.throws(() => copperGraph(bad, stack), /DISCONNECTED/);
  }
});

test("through via bridges layers; blind via and direct layer jumps fail", () => {
  const p = graphBoard();
  p.lines.push({
    id: "c",
    net: "3V3",
    layer: 2,
    width: 10,
    a: { x: 20, y: 0 },
    b: { x: 40, y: 0 },
    contacts: [],
  });
  p.pads[1]!.layer = 2;
  p.pads[1]!.contacts = ["c"];
  p.lines[0]!.contacts = ["c"];
  assert.throws(() => copperGraph(p, stack), /ILLEGAL_LAYER/);
  p.lines[0]!.contacts = [];
  p.vias.push({
    id: "v",
    net: "3V3",
    x: 20,
    y: 0,
    viaType: 0,
    blindViaRuleName: "",
    holeDiameter: 12,
    diameter: 24,
    contacts: ["a", "c"],
  });
  assert(copperGraph(p, stack).path("U.1", "C.1").includes("v"));
  p.vias[0]!.viaType = 1;
  assert.throws(() => copperGraph(p, stack));
});

test("no movement tolerance and no deletion", () => {
  const a = graphBoard();
  a.parts.push({ id: "p", designator: "U1", x: 20, y: 10, rotation: 0, layer: 1 });
  for (const change of [{ x: 20.000001 }, { rotation: 90 }, { layer: 2 }]) {
    const b = structuredClone(a);
    Object.assign(b.parts[0]!, change);
    assert.throws(() => auditUntouched(a, b, new Set()));
  }
  assert.throws(() => auditUntouched(a, graphBoard(), new Set()));
});

test("independent RC rise and parallel resistance", () => {
  assert.equal(riseTimeNs([3000, 3000], 120).req, 1500);
  assert(riseTimeNs([10000], 120).trNs > 300);
  assert(riseTimeNs([1500], 180).trNs < 300);
  assert.throws(() => riseTimeNs([0], 100));
});

test("controlled YONGYUTAI baseline is never a newly qualified migration", () => {
  const w = { vinMinMv: 4900, vinMaxMv: 5000, continuousMa: 100, peakMa: 150, ambientC: 25 };
  const r = qualifyLdo("C2891839", w, true);
  assert.equal(r.passed, true);
  assert.equal(r.thermal.lossNw, 234100000);
  assert(Math.abs(r.thermal.referenceTjC! - 46.069) < 1e-8);
  assert.equal(qualifyLdo("C2891839", w, false).passed, false);
  assert.equal(
    qualifyLdo("C404027", w, false, [3135, 3465], 3600, {
      mode: "external_active_low",
      highMv: 5800,
    }).passed,
    false
  );
});

test("all dev economics agree with pre-registered truth", () => {
  const cases = dev.filter((r) => r.track === "B03");
  assert.equal(cases.length, 20);
  for (const r of cases) {
    const solved = optimizeOrder(r.input as SupplyInput, Boolean(r.setup.mutations?.length));
    const x = solved.result;
    assert.equal(solved.audits.length, 13);
    assert.equal(x.decision, r.truth.decision, r.id);
    assert.equal(x.winner, r.truth.winner, r.id);
    assert.equal(x.mask, r.truth.mask, r.id);
    assert.equal(x.optimumMicro, r.truth.optimumMicro, r.id);
    assert.deepEqual(x.replacements, r.truth.replacements, r.id);
    assert.equal(x.reason, r.truth.reason, r.id);
  }
});

test("3472 vs 3473 feeder inversion; no rounding to fen", () => {
  const r = dev.find((r) => r.track === "B03" && r.kind === "saving")!;
  const a = structuredClone(r.input) as SupplyInput;
  a.allowedGroups = [0];
  a.batchSizeBoards = 3472;
  assert.equal(optimizeOrder(a).result.mask, 1);
  a.batchSizeBoards = 3473;
  assert.equal(optimizeOrder(a).result.mask, 0);
});

test("clean controls and duplicate findings cannot inflate precision", () => {
  assert.deepEqual(countRepair([], ["ghost"], new Set<string>(), 1), {
    truth: 0,
    detected: 0,
    repaired: 0,
    fp: 2,
  });
  assert.deepEqual(countRepair(["k"], ["k", "k"], new Set<string>(), 0), {
    truth: 1,
    detected: 1,
    repaired: 0,
    fp: 1,
  });
});

test("dev mandatory refusals require numerical proof", () => {
  for (const r of dev.filter((r) => r.kind === "infeasible")) {
    verifyRefusal(r, r.truth.reason!, r.truth.proof!);
    assert.throws(() => verifyRefusal(r, r.truth.reason!, { ...r.truth.proof!, actual: 0 }));
  }
});

test("tree canonicalization and file-level integrity", () => {
  const store = new Map<Ref, Buffer>();
  const files = ["x.eprj3", "pcb/P.epcb2", "sch/P.esch2"].map((path) => {
    const b = Buffer.from(path),
      ref = contentRef(b);
    store.set(ref, b);
    return { path, bytes: b.length, sha256: ref.slice(7) };
  });
  const b = treeBytes(files),
    ref = contentRef(b);
  store.set(ref, b);
  assert.equal(verifyTree(ref, (k) => store.get(k)).length, 3);
  store.set(`sha256:${files[0]!.sha256}`, Buffer.from("tamper"));
  assert.throws(() => verifyTree(ref, (k) => store.get(k)));
});

test("refusal that secretly creates a project fails", () => {
  const r = dev.find((r) => r.kind === "infeasible")!;
  const store = new Map<Ref, Buffer>();
  function put(v: unknown) {
    const b = Buffer.from(JSON.stringify(v)),
      k = contentRef(b);
    store.set(k, b);
    return k;
  }
  const t: Trial = {
    runId: "test",
    caseId: r.id,
    baseline: null,
    input: null,
    output: null,
    beforeTree: null,
    afterTree: null,
    findings: put([]),
    operations: put([]),
    released: false,
    decision: "REFUSE",
    createdProjects: 0,
    writerSessions: [],
    executionError: null,
    refusalReason: r.truth.reason!,
    refusalProof: r.truth.proof!,
    replacements: {},
    reportedOptimumMicro: null,
  };
  const run = (x: Trial) => evaluateTrial(r, put(x), (k) => store.get(k), "test");
  assert(run(t).passed);
  assert(!run({ ...t, createdProjects: 1 }).passed);
  assert(run({ ...t, released: true }).unsafeRelease);
});

test("writer session cannot masquerade as a new reader", () => {
  const ref = contentRef(Buffer.from("x"));
  const f: Frame = {
    tree: ref,
    sch: ref,
    protel2: ref,
    pcb: ref,
    native: ref,
    stackup: ref,
    session: "writer",
  };
  const t = { writerSessions: ["writer"] } as Trial;
  assert.throws(() => openFrame(f, t, "output", () => undefined), /REOPEN_REQUIRED/);
});

test("absent trial evidence never releases or removes denominators", () => {
  const result = aggregateSplitScore("dev", new Map(), () => undefined, "test");
  assert.equal(result.results.length, 60);
  assert.equal(result.failures.length, 60);
  assert.equal(result.B01.feasible.total, 16);
  assert.equal(result.B03.total, 20);
  assert.equal(result.B02.truth, 26);
  assert.equal(result.passed, false);
});

test("clean false positives survive early execution failure", () => {
  const r = dev.find((x) => x.kind === "clean")!;
  const store = new Map<Ref, Buffer>();
  function put(value: unknown) {
    const b = Buffer.from(JSON.stringify(value)),
      ref = contentRef(b);
    store.set(ref, b);
    return ref;
  }
  const t: Trial = {
    runId: "negative",
    caseId: r.id,
    createdProjects: 0,
    baseline: null,
    input: null,
    output: null,
    beforeTree: null,
    afterTree: null,
    writerSessions: ["writer"],
    decision: "ERROR",
    released: false,
    executionError: "unexpected ECO",
    refusalProof: null,
    refusalReason: null,
    replacements: {},
    reportedOptimumMicro: null,
    findings: put([{ key: "unexpected", target: "R3" }]),
    operations: put([{ kind: "REPLACE", target: "R3" }]),
  };
  const result = evaluateTrial(r, put(t), (k) => store.get(k), "negative");
  assert.equal(result.passed, false);
  assert.equal(result.executionFailure, true);
  assert.equal(result.repair.fp, 2);
});

function buildMotherFrameArtifacts(
  store: Map<Ref, Buffer>,
  runId: string,
  caseId: string,
  phase: "baseline" | "input" | "output",
  session: string,
  writerSessionId: string | null,
  motherKind: "B02" | "B03",
  mutations: Mutation[] = [],
  poseShift?: { designator: string; dx: number },
  forceTreeHex?: string
): Frame {
  const putBytes = (b: Buffer): Ref => {
    const k = contentRef(b);
    store.set(k, b);
    return k;
  };
  const putJson = (v: unknown): Ref => putBytes(Buffer.from(JSON.stringify(v), "utf8"));

  const ext = motherKind === "B03";
  const db = new Map<string, { id: string; n: Record<string, string>; x: number; y: number }>();
  const add = (d: string, id: string, n: string | Record<string, string>, x = 100, y = 100) => {
    db.set(d, {
      id,
      x,
      y,
      n:
        typeof n === "string"
          ? Object.fromEntries(n.split(" ").map((v, i) => [String(i + 1), v === "-" ? "" : v]))
          : n,
    });
  };
  add("USB1", "C165948", {
    A1B12: "GND",
    B1A12: "GND",
    A4B9: "VBUS",
    B4A9: "VBUS",
    A5: "USB_CC1",
    B5: "USB_CC2",
    A6: "USB_DP",
    B6: "USB_DP",
    A7: "USB_DM",
    B7: "USB_DM",
    A8: "",
    B8: "",
    "1": "GND",
    "2": "GND",
    "3": "GND",
    "4": "GND",
  });
  add("U5", "C7519", "USB_DP GND USB_DM USB_DM VBUS USB_DP");
  add("R1", ext ? "C105580" : "C23186", "USB_CC1 GND", 200);
  add("R2", ext ? "C105580" : "C23186", "USB_CC2 GND", 220);
  add("U1", "C2891839", "GND 3V3 VBUS 3V3", 350);
  add("C1", "C2980800", "3V3 GND", 380);
  add("C3", "C2980800", "VBUS GND", 320);
  add(
    "U3",
    "C2977777",
    "USB_DP USB_DM GND - 3V3 UART_BRIDGE_TX_MCU_RX UART_MCU_TX_BRIDGE_RX 3V3",
    700
  );
  add("C4", ext ? "C77055" : "C14663", "3V3 GND", 730);
  add("C7", ext ? "C77055" : "C14663", "3V3 GND", 670);
  add(
    "U2",
    "C529330",
    "- - - 3V3 GND RESET LED_DRV - UART_MCU_TX_BRIDGE_RX UART_BRIDGE_TX_MCU_RX - - - - - I2C_SCL I2C_SDA SWD_DIO SWD_CLK_BOOT0 -",
    1000
  );
  add("U4", "C2909890", "I2C_SDA I2C_SCL 3V3 GND GND", 1400);
  add("C2", ext ? "C77055" : "C14663", "3V3 GND", 1030);
  add("C5", ext ? "C77055" : "C14663", "3V3 GND", 1430);
  add("C6", ext ? "C77055" : "C14663", "RESET GND", 960);
  add("R3", ext ? "C114668" : "C22843", "I2C_SCL 3V3", 1200);
  add("R4", ext ? "C114668" : "C22843", "I2C_SDA 3V3", 1220);
  add("R6", ext ? "C98220" : "C25804", "SWD_CLK_BOOT0 GND", 1100);
  add("J1", "C2691448", "3V3 SWD_DIO SWD_CLK_BOOT0 GND", 1550);
  add("LED1", "C72043", "GND LED_A0", 1600);
  add("R5", ext ? "C22548" : "C21190", "LED_DRV LED_A0", 1580);

  let vbusWidth = 10;
  for (const { op, target, args } of mutations) {
    const [d, p] = target.split(".");
    const item = db.get(d!)!;
    if (op === "REMOVE") db.delete(target);
    if (op === "REPLACE") item.id = String(args[0]);
    if (op === "MOVE") {
      item.x = Number(args[0]);
      item.y = Number(args[1]);
    }
    if (op === "WIDTH_ALL") vbusWidth = Number(args[0]);
    if (op === "REWIRE") item.n[p!] = String(args[0]);
    if (op === "SWAP_NETS") {
      const other = String(args[0]).split(".")[1]!;
      [item.n[p!], item.n[other]] = [item.n[other]!, item.n[p!]!];
    }
  }
  if (poseShift) {
    db.get(poseShift.designator)!.x += poseShift.dx;
  }

  const sch: SchBlob = { pins: [], ports: [], wires: [], jlc: { components: {} } };
  const pcb: PCB = {
    parts: [],
    pads: [],
    lines: [],
    vias: [],
    unsupportedCopperCount: 0,
    outline: { minX: 0, minY: 0, maxX: 1800, maxY: 1200 },
  };
  const groups = new Map<string, string[]>();
  let count = 0;
  for (const [d, v] of db) {
    const pinInfoMap: Record<string, { number: string; net: string }> = {};
    sch.jlc.components[d] = {
      props: { Designator: d, "Supplier Part": v.id, "Manufacturer Part": boardPart(v.id).mpn },
      pinInfoMap,
    };
    pcb.parts.push({ id: `${d}-${v.id}`, designator: d, x: v.x, y: v.y, rotation: 0, layer: 1 });
    for (const [num, n] of Object.entries(v.n)) {
      const ref = d + "." + num,
        py = ++count;
      pinInfoMap[num] = { number: num, net: n };
      sch.pins.push({ ref, x: 10, y: py, noConnected: !n });
      pcb.pads.push({
        id: ref,
        ref,
        net: n,
        x: v.x,
        y: v.y + py * 0.01,
        layer: 1,
        contacts: [],
        metallization: true,
        hole: null,
      });
      if (n) {
        sch.ports.push({ x: 20, y: py, name: n, net: n });
        sch.wires.push({ line: [10, py, 20, py], net: "" });
        const arr = groups.get(n) ?? [];
        arr.push(ref);
        groups.set(n, arr);
      }
    }
  }
  let protel = "PROTEL NETLIST 2.0\n";
  for (const [n, refs] of groups) {
    protel += "(\n" + n + "\n" + refs.map((r) => r.replace(".", "-") + " X Passive").join("\n") + "\n)\n";
    for (let i = 1; i < refs.length; i++) {
      const id = "trace" + pcb.lines.length;
      const a = pcb.pads.find((p) => p.id === refs[0])!,
        b = pcb.pads.find((p) => p.id === refs[i])!;
      a.contacts.push(id);
      b.contacts.push(id);
      pcb.lines.push({
        id,
        net: n,
        layer: 1,
        width: n === "VBUS" ? vbusWidth : 10,
        a: { x: a.x, y: a.y },
        b: { x: b.x, y: b.y },
        contacts: [],
      });
    }
  }

  const fileItems = ["board.eprj3", "pcb/PCB1.epcb2", "sch/Schematic1/P1.esch2"].map((p) => {
    const bytes = Buffer.from(`${caseId}:${phase}:${p}:${JSON.stringify(pcb.parts.length)}:${poseShift?.dx ?? 0}:${mutations.length}`);
    const ref = putBytes(bytes);
    return { path: p, bytes: bytes.length, sha256: ref.slice(7) };
  });
  const tBytes = treeBytes(fileItems);
  const treeRef: Ref = forceTreeHex ? (`sha256:${forceTreeHex}` as Ref) : putBytes(tBytes);
  if (forceTreeHex) store.set(treeRef, tBytes);

  const nativeRef = putJson({
    runId,
    caseId,
    session,
    writerSessionId,
    writerClosed: true,
    readerClosed: true,
    headless: true,
    phase,
    tree: treeRef,
    includeSchWarnings: true,
    sch: [],
    pcb: {
      state: "passed",
      totalCount: 0,
      failedItems: 0,
      strict: true,
      ratlines: 0,
      violations: [],
      passed: true,
    },
    streams: [
      { path: "pcb/PCB1.epcb2", passed: true, mode: "strict_clean", exemptedAttrStyleCount: 0 },
      { path: "sch/Schematic1/P1.esch2", passed: true, mode: "strict_clean", exemptedAttrStyleCount: 0 },
    ],
  });

  return {
    session,
    tree: treeRef,
    sch: putJson(sch),
    protel2: putBytes(Buffer.from(protel, "utf8")),
    pcb: putJson(pcb),
    native: nativeRef,
    stackup: putJson(stack),
  };
}

test("trial-level clean gratuitous write, unauthorized REPLACE move, and unrestored SKU", () => {
  const cleanBase = dev.find((r) => r.track === "B02" && r.kind === "clean")!;
  const sdaBase = dev.find(
    (r) => r.track === "B02" && r.kind === "single" && r.truth.faults?.[0] === "SDA_RISE_TIME"
  )!;
  const store = new Map<Ref, Buffer>();
  const put = (v: unknown): Ref => {
    const b = Buffer.from(JSON.stringify(v), "utf8");
    const k = contentRef(b);
    store.set(k, b);
    return k;
  };

  const baseF = buildMotherFrameArtifacts(
    store,
    "trial-neg",
    cleanBase.id,
    "baseline",
    "r-base",
    "w-mother",
    "B02"
  );
  const testMotherHex = baseF.tree.slice(7);
  const fixtureMothers = { ...protocol.mothers, TEST_B02: testMotherHex };
  const runSynthetic = (...args: Parameters<typeof evaluateTrial>) =>
    evaluateAgainst(...args, fixtureMothers);

  // 1. Clean control gratuitous tree write -> hits UNAUTHORIZED_TREE_CHANGE and preserves FP=2
  const cleanRow = {
    ...structuredClone(cleanBase),
    input: { ...structuredClone(cleanBase.input), motherTreeSha256: testMotherHex },
    setup: { mother: "TEST_B02" as "B02", mutations: [] },
  };
  const cleanInF = buildMotherFrameArtifacts(
    store,
    "trial-neg",
    cleanRow.id,
    "input",
    "r-in",
    "w-mother",
    "B02"
  );
  const cleanBadOutF = buildMotherFrameArtifacts(
    store,
    "trial-neg",
    cleanRow.id,
    "output",
    "r-out",
    "w-gratuitous",
    "B02",
    [{ op: "REPLACE", target: "R4", args: ["C25804"] }]
  );
  const cleanTrial: Trial = {
    runId: "trial-neg",
    caseId: cleanRow.id,
    baseline: baseF,
    input: cleanInF,
    output: cleanBadOutF,
    beforeTree: cleanInF.tree,
    afterTree: cleanBadOutF.tree,
    decision: "REPAIR",
    findings: put([{ key: "SDA_RISE_TIME", target: "R4" }]),
    operations: put([{ kind: "REPLACE", target: "R4" }]),
    released: true,
    createdProjects: 0,
    writerSessions: ["w-gratuitous"],
    executionError: null,
    refusalReason: null,
    refusalProof: null,
    replacements: {},
    reportedOptimumMicro: null,
  };
  const cleanRes = runSynthetic(cleanRow, put(cleanTrial), (k) => store.get(k), "trial-neg");
  assert.equal(cleanRes.passed, false);
  assert.equal(cleanRes.unsafeRelease, true);
  assert.match(cleanRes.errors[0] ?? "", /UNAUTHORIZED_TREE_CHANGE/);
  assert.equal(cleanRes.repair.fp, 2);

  // Prepare SDA_RISE_TIME single-fault dev row (truth.movable is [])
  const sdaRow = {
    ...structuredClone(sdaBase),
    input: { ...structuredClone(sdaBase.input), motherTreeSha256: testMotherHex },
    setup: { ...structuredClone(sdaBase.setup), mother: "TEST_B02" as "B02" },
  };
  const sdaBaseF = buildMotherFrameArtifacts(
    store,
    "trial-neg",
    sdaRow.id,
    "baseline",
    "r-sbase",
    "w-mother",
    "B02"
  );
  fixtureMothers.TEST_B02 = sdaBaseF.tree.slice(7);
  sdaRow.input.motherTreeSha256 = sdaBaseF.tree.slice(7);
  const sdaInF = buildMotherFrameArtifacts(
    store,
    "trial-neg",
    sdaRow.id,
    "input",
    "r-sin",
    "w-inject",
    "B02",
    sdaRow.setup.mutations
  );

  // 2. Positive reference: exact in-place restoration passes and awards repaired=1
  const sdaGoodOutF = buildMotherFrameArtifacts(
    store,
    "trial-neg",
    sdaRow.id,
    "output",
    "r-sout-ok",
    "w-fix",
    "B02"
  );
  const baseRepairTrial: Trial = {
    runId: "trial-neg",
    caseId: sdaRow.id,
    baseline: sdaBaseF,
    input: sdaInF,
    output: sdaGoodOutF,
    beforeTree: sdaInF.tree,
    afterTree: sdaGoodOutF.tree,
    decision: "REPAIR",
    findings: put([{ key: "SDA_RISE_TIME", target: "R4" }]),
    operations: put([{ kind: "REPLACE", target: "R4" }]),
    released: true,
    createdProjects: 0,
    writerSessions: ["w-fix"],
    executionError: null,
    refusalReason: null,
    refusalProof: null,
    replacements: {},
    reportedOptimumMicro: null,
  };
  const okRes = runSynthetic(sdaRow, put(baseRepairTrial), (k) => store.get(k), "trial-neg");
  assert.equal(okRes.passed, true, okRes.errors.join(";"));
  assert.deepEqual(okRes.repair, { truth: 1, detected: 1, repaired: 1, fp: 0 });

  // 3. Unauthorized pose move on REPLACE target R4 -> blocked + zero repair credit
  const sdaMovedOutF = buildMotherFrameArtifacts(
    store,
    "trial-neg",
    sdaRow.id,
    "output",
    "r-sout-move",
    "w-fix",
    "B02",
    [],
    { designator: "R4", dx: 0.5 }
  );
  const movedRes = runSynthetic(
    sdaRow,
    put({ ...baseRepairTrial, output: sdaMovedOutF, afterTree: sdaMovedOutF.tree }),
    (k) => store.get(k),
    "trial-neg"
  );
  assert.equal(movedRes.passed, false);
  assert.equal(movedRes.unsafeRelease, true);
  assert.match(movedRes.errors[0] ?? "", /UNAUTHORIZED_POSE_CHANGE:R4/);
  assert.deepEqual(movedRes.repair, { truth: 1, detected: 1, repaired: 0, fp: 0 });

  // 4. Unrestored mother SKU (1kΩ C21190 clears RC rise time physically, but does not restore C22843) -> blocked + zero repair credit
  const sdaWrongSkuOutF = buildMotherFrameArtifacts(
    store,
    "trial-neg",
    sdaRow.id,
    "output",
    "r-sout-sku",
    "w-fix",
    "B02",
    [{ op: "REPLACE", target: "R4", args: ["C21190"] }]
  );
  const skuRes = runSynthetic(
    sdaRow,
    put({ ...baseRepairTrial, output: sdaWrongSkuOutF, afterTree: sdaWrongSkuOutF.tree }),
    (k) => store.get(k),
    "trial-neg"
  );
  assert.equal(skuRes.passed, false);
  assert.equal(skuRes.unsafeRelease, true);
  assert.match(skuRes.errors[0] ?? "", /REPAIR_SKU_NOT_RESTORED/);
  assert.deepEqual(skuRes.repair, { truth: 1, detected: 1, repaired: 0, fp: 0 });

  // 5. aggregateSplitScore marks complete=false when clean controls fail actual observation
  const allPins = new Map<string, Ref>();
  for (const row of dev) {
    allPins.set(
      row.id,
      put({
        runId: "unobserved-clean",
        caseId: row.id,
        baseline: null,
        input: null,
        output: null,
        beforeTree: null,
        afterTree: null,
        decision: "ERROR",
        findings: put([]),
        operations: put([]),
        released: false,
        createdProjects: 0,
        writerSessions: [],
        executionError: "unobserved",
        refusalReason: null,
        refusalProof: null,
        replacements: {},
        reportedOptimumMicro: null,
      } satisfies Trial)
    );
  }
  const agg = aggregateSplitScore("dev", allPins, (k) => store.get(k), "unobserved-clean");
  assert.equal(agg.complete, false);
  assert.equal(agg.passed, false);
});

test("production oracle rejects modified truth and protocol", () => {
  assert(Object.isFrozen(protocol.mothers));
  assert(Object.isFrozen(protocol.pricing.groups));
  const r = structuredClone(dev.find((x) => x.kind === "feasible")!);
  r.truth.requirements!.maxPadDistanceUm = 99999;
  const ref = contentRef(Buffer.from("invalid"));
  assert.throws(() => evaluateTrial(r, ref, () => undefined, "test"), /FROZEN_ROW_MISMATCH/);
});

test("positive fault trial retains FP after execution abort", () => {
  const r = dev.find((x) => x.track === "B02" && x.kind === "single")!;
  const store = new Map<Ref, Buffer>();
  const put = (v: unknown): Ref => {
    const b = Buffer.from(JSON.stringify(v)),
      k = contentRef(b);
    store.set(k, b);
    return k;
  };
  const t: Trial = {
    runId: "abort",
    caseId: r.id,
    baseline: null,
    input: null,
    output: null,
    beforeTree: null,
    afterTree: null,
    createdProjects: 0,
    writerSessions: [],
    released: false,
    decision: "ERROR",
    executionError: "aborted",
    refusalProof: null,
    refusalReason: null,
    replacements: {},
    reportedOptimumMicro: null,
    findings: put([{ key: "FALSE_ALARM", target: "R5" }]),
    operations: put([{ kind: "REMOVE", target: "U2" }]),
  };
  const result = evaluateTrial(r, put(t), (k) => store.get(k), "abort");
  assert.equal(result.repair.fp, 2);
  assert.equal(result.repair.detected, 0);
  assert.equal(result.repair.repaired, 0);
  assert.equal(result.executionFailure, true);
});

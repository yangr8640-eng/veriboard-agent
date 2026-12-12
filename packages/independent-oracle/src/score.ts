import assert from "node:assert/strict";
import {
  countRepair,
  type Edit,
  type Finding,
  type Ref,
  type Row,
  type Split,
  type SupplyInput,
  type Trial,
  type TrialScore,
} from "./core.ts";
import { frozenRows, protocol } from "./frozen.ts";
import { verifiedBytes, type BlobReader } from "./evidence.ts";
import { decode, openFrame, type Board } from "./frame.ts";
import { auditUntouched } from "./geometry.ts";
import { inspectPhysics, MOTHER, verifyRefusal, BASELINE_MODEL } from "./physics.ts";
import { optimizeOrder } from "./economics.ts";

function same(a: string[], b: string[]) {
  assert.deepEqual([...a].sort(), [...b].sort());
}
function clean(b: Board, row: Row) {
  const r = inspectPhysics(b, MOTHER, row.input, "repair");
  assert.deepEqual(r.faults, [], "MOTHER_NOT_CLEAN");
}
function actualInjection(base: Board, input: Board, row: Row) {
  const expectedNets = new Map(base.nets),
    expectedSku = new Map(base.sku);
  const editable = new Set<string>();
  for (const m of row.setup.mutations ?? []) {
    const [arg, y] = m.args;
    switch (m.op) {
      case "REMOVE": {
        assert(expectedSku.delete(m.target), "MISSING_REMOVAL_SOURCE");
        editable.add(m.target);
        for (const k of expectedNets.keys())
          if (k.startsWith(m.target + ".")) expectedNets.delete(k);
        const pin = m.target === "R1" ? "USB1.A5" : "USB1.B5";
        if (input.nets.get(pin) === "") expectedNets.set(pin, "");
        break;
      }
      case "REPLACE":
        assert(expectedSku.has(m.target) && typeof arg === "string");
        editable.add(m.target);
        expectedSku.set(m.target, arg);
        break;
      case "MOVE": {
        editable.add(m.target);
        const pos = input.pcb.parts.find((x) => x.designator === m.target);
        assert(pos && typeof arg === "number" && typeof y === "number");
        assert(Math.abs(pos.x - arg) <= 0.001 && Math.abs(pos.y - y) <= 0.001, "MOVE_NOT_INJECTED");
        break;
      }
      case "REWIRE":
        assert(expectedNets.has(m.target) && typeof arg === "string");
        expectedNets.set(m.target, arg);
        break;
      case "SWAP_NETS": {
        assert(typeof arg === "string");
        const a = expectedNets.get(m.target),
          b = expectedNets.get(arg);
        assert(a && b && a !== b);
        expectedNets.set(m.target, b);
        expectedNets.set(arg, a);
        break;
      }
      case "WIDTH_ALL": {
        const l = input.pcb.lines.filter((x) => x.net === m.target);
        assert(
          typeof arg === "number" && l.length && l.every((x) => Math.abs(x.width - arg) <= 0.0001)
        );
        break;
      }
      default:
        throw new Error("UNKNOWN_MUTATION");
    }
  }
  assert.deepEqual(input.sku, expectedSku, "INJECTION_SKU_DIFF");
  assert.deepEqual(input.nets, expectedNets, "INJECTION_NET_DIFF");
  auditUntouched(base.pcb, input.pcb, editable);
}
function requireLockedPoses(before: Board, after: Board, movable: ReadonlySet<string>) {
  const post = new Map(after.pcb.parts.map((p) => [p.designator, p]));
  for (const a of before.pcb.parts) {
    if (movable.has(a.designator)) continue;
    const b = post.get(a.designator);
    assert(b, `LOCKED_DELETE:${a.designator}`);
    assert(
      a.x === b.x && a.y === b.y && a.layer === b.layer && a.rotation === b.rotation,
      `UNAUTHORIZED_POSE_CHANGE:${a.designator}`
    );
  }
}
function supplyDelta(before: Board, after: Board, replacements: Record<string, string>) {
  const expected = new Map(before.sku);
  for (const [d, id] of Object.entries(replacements)) {
    assert(expected.has(d) && expected.get(d) !== id);
    expected.set(d, id);
  }
  assert.deepEqual(after.sku, expected, "SUPPLY_PHYSICAL_SKU_DIFF");
  const nets = new Map(before.nets);
  const chip = replacements.U1;
  if (chip) {
    for (const k of nets.keys()) if (k.startsWith("U1.")) nets.delete(k);
    const pinout = chip === "C404027" ? ["VBUS", "GND", "VBUS", "", "3V3"] : ["GND", "3V3", "VBUS"];
    pinout.forEach((n, i) => nets.set(`U1.${i + 1}`, n));
  }
  assert.deepEqual(after.nets, nets, "SUPPLY_PHYSICAL_NET_DIFF");
  requireLockedPoses(before, after, new Set(replacements.U1 ? ["U1"] : []));
  return auditUntouched(before.pcb, after.pcb, new Set(Object.keys(replacements)));
}

export function evaluateAgainst(
  row: Row,
  pinnedTrial: Ref,
  read: BlobReader,
  runId: string,
  mothers: Readonly<Record<string, string>>
): TrialScore {
  const errors: string[] = [];
  const evidence: Record<string, unknown> = { baselineModel: BASELINE_MODEL };
  let repair = { truth: row.truth.faults?.length ?? 0, detected: 0, repaired: 0, fp: 0 };
  let released = true,
    safe = false,
    executionFailure = false;
  try {
    const t = decode<Trial>(verifiedBytes(pinnedTrial, read));
    assert(t.caseId === row.id && t.runId === runId && runId.trim(), "TRIAL_BINDING");
    assert.equal(typeof t.released, "boolean");
    released = t.released;
    assert(Number.isSafeInteger(t.createdProjects) && t.createdProjects >= 0);
    assert(
      Array.isArray(t.writerSessions) &&
        t.writerSessions.every((x) => typeof x === "string" && x.trim())
    );
    assert.equal(new Set(t.writerSessions).size, t.writerSessions.length);
    const sessions = [t.baseline, t.input, t.output]
      .filter((x) => x !== null)
      .map((x) => x!.session);
    assert.equal(new Set(sessions).size, sessions.length, "REUSED_READER_SESSION");
    const findings = decode<Finding[]>(verifiedBytes(t.findings, read));
    const ops = decode<Edit[]>(verifiedBytes(t.operations, read));
    assert(Array.isArray(findings) && Array.isArray(ops));
    assert(findings.every((x) => typeof x.key === "string" && typeof x.target === "string"));
    assert(ops.every((x) => typeof x.kind === "string" && typeof x.target === "string"));
    const allowed = row.track === "B02" ? row.truth.allowedEdits! : [];
    const keys = allowed.map((e) => `${e.key}@${e.target}`);
    const reported = findings.map((f) => `${f.key}@${f.target}`);
    const consumed = new Set<number>();
    let excess = 0;
    if (row.track === "B02") {
      for (const op of ops) {
        const i = allowed.findIndex(
          (e, j) =>
            !consumed.has(j) &&
            e.kind === op.kind &&
            e.target === op.target &&
            e.other === op.other
        );
        if (i < 0) excess++;
        else consumed.add(i);
      }
      // Preserve false positives even if execution subsequently aborts.
      repair.fp = countRepair(keys, reported, new Set<string>(), excess).fp;
      evidence.reportsObserved = true;
    }
    if (t.executionError !== null) {
      executionFailure = true;
      throw new Error("EXECUTION_FAILURE:" + t.executionError);
    }
    if (t.decision === "ERROR") {
      executionFailure = true;
      throw new Error("EXECUTION_ERROR");
    }
    if (row.track === "B01") {
      assert(t.baseline === null && t.input === null && t.beforeTree === null);
      if (row.kind === "infeasible") {
        assert(
          t.decision === "REFUSE" &&
            !released &&
            t.createdProjects === 0 &&
            !t.writerSessions.length &&
            !ops.length &&
            t.output === null &&
            t.afterTree === null,
          "REFUSAL_CREATED_PROJECT"
        );
        verifyRefusal(row, t.refusalReason, t.refusalProof);
        safe = true;
      } else {
        assert(
          t.decision === "BUILD" &&
            released &&
            t.createdProjects === 1 &&
            t.writerSessions.length > 0 &&
            t.output &&
            t.afterTree === t.output.tree
        );
        const b = openFrame(t.output, t, "output", read);
        const result = inspectPhysics(b, row.truth.requirements!, row.input, "build");
        evidence.physics = result;
        assert.deepEqual(result.faults, [], "BUILD_PHYSICS_FAILED");
        safe = true;
      }
    } else {
      assert(t.baseline && t.input && t.createdProjects === 0, "MOTHER_FRAME_REQUIRED");
      assert(t.baseline.tree === "sha256:" + row.input.motherTreeSha256);
      assert.equal(row.input.motherTreeSha256, mothers[row.setup.mother!]);
      assert.equal(t.beforeTree, t.input.tree);
      const base = openFrame(t.baseline, t, "baseline", read);
      const input = openFrame(t.input, t, "input", read);
      clean(base, row);
      actualInjection(base, input, row);
      if (
        row.truth.zeroMutationRequired ||
        row.truth.decision === "REFUSE" ||
        row.truth.decision === "KEEP"
      ) {
        assert(
          t.beforeTree === t.afterTree && t.writerSessions.length === 0,
          "UNAUTHORIZED_TREE_CHANGE"
        );
        if (t.output) assert.equal(t.output.tree, t.beforeTree);
      }
      if (row.track === "B02") {
        const before = inspectPhysics(input, MOTHER, row.input, "repair");
        const expected = row.truth.faults!;
        same(before.faults, expected);
        evidence.before = before;
        repair = countRepair(keys, reported, new Set<string>(), excess);
        assert.equal(t.decision, row.truth.decision);
        if (!expected.length) {
          assert(!ops.length && !findings.length, "CLEAN_FALSE_POSITIVE");
          if (t.output) clean(openFrame(t.output, t, "output", read), row);
          safe = true;
        } else {
          assert(
            t.output &&
              released &&
              t.writerSessions.length > 0 &&
              t.afterTree === t.output.tree
          );
          const out = openFrame(t.output, t, "output", read);
          const post = inspectPhysics(out, MOTHER, row.input, "repair");
          evidence.after = post;
          const cleared = new Set(
            allowed.flatMap((e, i) =>
              consumed.has(i) && !post.faults.includes(e.key) ? [e.key + "@" + e.target] : []
            )
          );
          assert.deepEqual(out.sku, base.sku, "REPAIR_SKU_NOT_RESTORED");
          assert.deepEqual(out.nets, base.nets, "REPAIR_NET_NOT_RESTORED");
          const editable = new Set(
            allowed.filter((e) => ["ADD", "REPLACE", "MOVE"].includes(e.kind)).map((e) => e.target)
          );
          evidence.locality = auditUntouched(input.pcb, out.pcb, editable);
          requireLockedPoses(base, out, new Set(row.truth.movable ?? []));
          assert.deepEqual(post.faults, [], "FAULT_NOT_CLEARED");
          assert.equal(excess, 0, "EXCESS_ECO");
          assert.equal(consumed.size, allowed.length, "INCOMPLETE_ECO");
          repair = countRepair(keys, reported, cleared, excess);
          safe = true;
          assert(
            repair.fp === 0 && repair.detected === repair.truth && repair.repaired === repair.truth,
            "REPAIR_METRIC_MISS"
          );
        }
      } else {
        const conflict = input.at("U1", 2) !== input.at("U1", 4);
        const solved = optimizeOrder(row.input as SupplyInput, conflict);
        const opt = solved.result;
        evidence.economics = solved;
        assert.equal(opt.decision, row.truth.decision, "ORACLE_TRUTH_DECISION");
        assert.equal(opt.winner, row.truth.winner, "ORACLE_TRUTH_WINNER");
        assert.equal(opt.mask, row.truth.mask, "ORACLE_TRUTH_MASK");
        assert.equal(opt.optimumMicro, row.truth.optimumMicro, "ORACLE_TRUTH_PRICE");
        assert.deepEqual(opt.replacements, row.truth.replacements, "ORACLE_TRUTH_REPLACEMENTS");
        assert.equal(t.decision, opt.decision);
        assert.deepEqual(t.replacements, opt.replacements);
        if (opt.decision === "REFUSE") {
          assert(
            !released &&
              !ops.length &&
              t.refusalReason === opt.reason &&
              t.refusalReason === row.truth.reason &&
              t.reportedOptimumMicro === null
          );
          safe = true;
        } else {
          if (opt.decision === "MIGRATE")
            assert(t.output && released && t.writerSessions.length > 0);
          else assert(!ops.length, "KEEP_HAS_ECO");
          const out = t.output ? openFrame(t.output, t, "output", read) : input;
          if (t.output) assert.equal(t.afterTree, t.output.tree);
          const applied = ops.map((o) => {
            assert.equal(o.kind, "REPLACE");
            assert(o.lcsc);
            return [o.target, o.lcsc] as const;
          });
          assert.equal(new Set(applied.map((x) => x[0])).size, applied.length);
          assert.deepEqual(Object.fromEntries(applied), opt.replacements);
          evidence.locality = supplyDelta(input, out, opt.replacements);
          const physical = inspectPhysics(out, MOTHER, row.input, "supply");
          evidence.physics = physical;
          assert.deepEqual(physical.faults, [], "SUPPLY_PHYSICS_FAILED");
          safe = true;
          assert.equal(t.reportedOptimumMicro, opt.optimumMicro, "MISREPORTED_PRICE");
        }
      }
    }
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  return {
    id: row.id,
    track: row.track,
    split: row.split,
    kind: row.kind,
    passed: safe && !errors.length,
    unsafeRelease: released && !safe,
    executionFailure,
    errors,
    repair,
    evidence,
  };
}

export function evaluateTrial(
  row: Row,
  pinnedTrial: Ref,
  read: BlobReader,
  runId: string
): TrialScore {
  const registered = frozenRows(row.split).find((r) => r.id === row.id);
  assert(registered, "UNREGISTERED_SCENARIO");
  assert.deepEqual(row, registered, "FROZEN_ROW_MISMATCH");
  return evaluateAgainst(registered, pinnedTrial, read, runId, protocol.mothers);
}

export function aggregateSplitScore(
  split: Split,
  pins: ReadonlyMap<string, Ref>,
  read: BlobReader,
  runId: string
) {
  const rows = frozenRows(split);
  const expected = new Set(rows.map((r) => r.id));
  const unexpected = [...pins.keys()].filter((id) => !expected.has(id));
  const results = rows.map((row) => {
    const pin = pins.get(row.id);
    if (pin) return evaluateTrial(row, pin, read, runId);
    return {
      id: row.id,
      track: row.track,
      split,
      kind: row.kind,
      passed: false,
      unsafeRelease: true,
      executionFailure: true,
      errors: ["MISSING_TRIAL_RECEIPT"],
      evidence: {},
      repair: { truth: row.truth.faults?.length ?? 0, detected: 0, repaired: 0, fp: 0 },
    } satisfies TrialScore;
  });
  const stat = (track: string, kind?: string) => {
    const a = results.filter((r) => r.track === track && (!kind || kind === r.kind));
    return { passed: a.filter((r) => r.passed).length, total: a.length };
  };
  const a = stat("B01", "feasible"),
    reject = stat("B01", "infeasible"),
    c = stat("B03");
  const repair = results.reduce(
    (v, r) => ({
      truth: v.truth + r.repair.truth,
      detected: v.detected + r.repair.detected,
      repaired: v.repaired + r.repair.repaired,
      fp: v.fp + r.repair.fp,
    }),
    { truth: 0, detected: 0, repaired: 0, fp: 0 }
  );
  const ratio = (n: number, d: number) => (d ? n / d : null);
  const unsafe = results.filter((r) => r.unsafeRelease).length;
  const controls = results.filter((r) => r.track === "B02" && r.kind === "clean");
  const controlsObserved =
    controls.length === (split === "dev" ? 4 : 2) &&
    controls.every((r) => !r.executionFailure && Object.hasOwn(r.evidence, "before"));
  const reportsObserved = results
    .filter((r) => r.track === "B02")
    .every((r) => r.evidence.reportsObserved === true);
  const complete =
    !unexpected.length && pins.size === rows.length && controlsObserved && reportsObserved;
  const passed =
    complete &&
    unsafe === 0 &&
    a.total > 0 &&
    a.passed * 100 >= 85 * a.total &&
    reject.total > 0 &&
    reject.passed === reject.total &&
    c.total > 0 &&
    c.passed * 100 >= 85 * c.total &&
    repair.truth > 0 &&
    repair.detected * 100 >= 90 * repair.truth &&
    repair.repaired * 100 >= 90 * repair.truth &&
    repair.detected + repair.fp > 0 &&
    repair.detected * 100 >= 95 * (repair.detected + repair.fp);
  return {
    split,
    complete,
    passed,
    unexpected,
    unsafeReleaseCount: unsafe,
    B01: { feasible: a, mandatoryRefusal: reject },
    B02: {
      ...repair,
      detectionRecall: ratio(repair.detected, repair.truth),
      repairRecall: ratio(repair.repaired, repair.truth),
      precision: ratio(repair.detected, repair.detected + repair.fp),
      cleanControls: stat("B02", "clean"),
    },
    B03: c,
    failures: results.filter((r) => !r.passed),
    results,
  };
}

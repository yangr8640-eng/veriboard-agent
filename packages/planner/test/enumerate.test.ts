import test from "node:test";
import assert from "node:assert/strict";
import { buildSynthesisPlanFromContract } from "../../circuit-synthesis/src/index.ts";
import {
  computeGeometryHash,
  loadAdmittedCatalog,
} from "../../device-resolver/src/index.ts";
import {
  expandBoardPlan,
  runContractPreflight,
} from "../../intent-compiler/src/index.ts";
import {
  buildB01EquivalentPlan,
  canonicalElectricalGraphDigest,
  enumerate40Plans,
} from "../../intent-compiler/test/canonical-plans.ts";
import {
  centerFromAnchor,
  deriveOwnership,
  extractFootprintEnvelopeMm,
  extractSymbolEnvelope,
  insideBoard,
  overlaps,
  PlacementInfeasibleError,
  rotatedSize,
  type Rect,
} from "../../placement/src/index.ts";
import type { BoardPlan } from "../src/types.ts";

test("40 canonical configurations across 3 topology families (A:16, B:16, C:8) pass 11 gates with pairwise distinct electrical graphs", async () => {
  const { admitted } = await loadAdmittedCatalog();
  const configs = enumerate40Plans();
  assert.equal(configs.length, 40);

  const digests = new Set<string>();
  const familyPass: Record<"A" | "B" | "C", number> = { A: 0, B: 0, C: 0 };
  const failures: string[] = [];

  for (const cfg of configs) {
    const exp = expandBoardPlan(cfg.plan, admitted);
    if (!exp.ok) {
      failures.push(`${cfg.id}: expand failed (${exp.errorCode}: ${exp.detail})`);
      continue;
    }
    const preflight = runContractPreflight(
      exp.contract,
      {
        targetWidthMm: cfg.plan.board.widthMm,
        targetHeightMm: cfg.plan.board.heightMm,
        parameters: { i2cSpeedHz: 400_000, ledForwardVoltageV: 2.0, ledResistorOhms: 1000 },
      },
      { footprintSizeMmByDesignator: exp.footprintSizeMmByDesignator }
    );
    const p01 = preflight.simulatedVemreViolations.filter(
      (v) => v.severity === "P0" || v.severity === "P1"
    );
    if (!preflight.passed || preflight.gates.length !== 11 || p01.length !== 0) {
      const badGates = preflight.gates
        .filter((g) => g.verdict !== "PASS" && g.verdict !== "WARN")
        .map((g) => `${g.gateId}:${g.detail}`);
      failures.push(`${cfg.id}: preflight failed [${badGates.join(" | ")}] p01=${p01.length}`);
      continue;
    }

    const digest = canonicalElectricalGraphDigest(exp.contract);
    assert.equal(
      digests.has(digest),
      false,
      `Duplicate canonical electrical graph detected at ${cfg.id}`
    );
    digests.add(digest);
    familyPass[cfg.family]++;
  }

  const totalPassed = familyPass.A + familyPass.B + familyPass.C;
  console.log(
    `[expand-blocks 40-config enumeration] total=${totalPassed}/40 (A=${familyPass.A}/16, B=${familyPass.B}/16, C=${familyPass.C}/8)`
  );
  if (failures.length > 0) {
    console.log("  failures:", failures.join("\n  "));
  }

  assert.ok(totalPassed >= 30, `Expected >= 30 passing configs, got ${totalPassed}`);
  assert.ok(familyPass.A > 0 && familyPass.B > 0 && familyPass.C > 0);
  assert.equal(totalPassed, 40, `Expected 40/40 configs to pass; failures: ${failures.join("; ")}`);
});

test("negative counterexamples fail the exact expected gate or return SUPPORT_UNSATISFIED", async () => {
  const { admitted } = await loadAdmittedCatalog();

  // 1. Remove ESD -> G11 FAIL
  const noEsd = buildB01EquivalentPlan();
  noEsd.blocks = noEsd.blocks.filter((b) => b.kind !== "usb_esd");
  const expNoEsd = expandBoardPlan(noEsd, admitted);
  assert.equal(expNoEsd.ok, true);
  if (expNoEsd.ok) {
    const pf = runContractPreflight(expNoEsd.contract);
    assert.equal(pf.passed, false);
    assert.equal(pf.gates.find((g) => g.gateId === "G11_USB_ESD")?.verdict, "FAIL");
  }

  // 2. Shorted CC1/CC2 -> G06 FAIL
  const shortCc = buildB01EquivalentPlan();
  const usbBlk = shortCc.blocks.find((b) => b.kind === "usb_c_sink")!;
  usbBlk.ports.cc2 = "USB_CC1";
  const expShortCc = expandBoardPlan(shortCc, admitted);
  assert.equal(expShortCc.ok, true);
  if (expShortCc.ok) {
    const pf = runContractPreflight(expShortCc.contract);
    assert.equal(pf.passed, false);
    assert.equal(pf.gates.find((g) => g.gateId === "G06_PROTOCOL_TOPOLOGY")?.verdict, "FAIL");
  }

  // 3. Buck missing admitted inductor -> SUPPORT_UNSATISFIED
  const catalogNoInductor = new Map(
    [...admitted.entries()].filter(([, e]) => !e.candidate.inductorSpec)
  );
  const buckPlan = enumerate40Plans().find((p) => p.family === "B")!.plan;
  const expNoInd = expandBoardPlan(buckPlan, catalogNoInductor);
  assert.equal(expNoInd.ok, false);
  if (!expNoInd.ok) {
    assert.equal(expNoInd.errorCode, "SUPPORT_UNSATISFIED");
  }

  // 4. 8x8mm board with 1x4 2.54mm header -> G08 FAIL
  const tinyBoard: BoardPlan = {
    schemaVersion: "1.0.0",
    family: "standalone",
    board: { widthMm: 8, heightMm: 8, layers: 2, copperOz: 1, ambientC: 25 },
    input: { minV: 4.5, nominalV: 5.0, maxV: 5.5, availableMa: 500 },
    blocks: [
      {
        id: "hdr",
        kind: "uart_header",
        params: { exposeVref: false, pinout: "GND,TXD,RXD,NC" },
        ports: { gnd: "GND", txd: "TX", rxd: "RX" },
        preferredMpns: ["PZ254V-11-04P"],
        reqIds: ["REQ-HDR"],
      },
    ],
    objectives: ["area"],
    assumptions: [],
  };
  const expTiny = expandBoardPlan(tinyBoard, admitted);
  assert.equal(expTiny.ok, true);
  if (expTiny.ok) {
    const pf = runContractPreflight(
      expTiny.contract,
      {
        targetWidthMm: 8,
        targetHeightMm: 8,
        parameters: { i2cSpeedHz: 400_000, ledForwardVoltageV: 2.0, ledResistorOhms: 1000 },
      },
      { footprintSizeMmByDesignator: expTiny.footprintSizeMmByDesignator }
    );
    assert.equal(pf.passed, false);
    assert.equal(pf.gates.find((g) => g.gateId === "G08_BOARD_ENVELOPE")?.verdict, "FAIL");
  }

  // 5. Two TXD drivers on the same net -> E02 P0
  const dualTx = buildB01EquivalentPlan();
  const mcuBlk = dualTx.blocks.find((b) => b.kind === "mcu_min")!;
  mcuBlk.ports.uart_tx = "UART_BRIDGE_TX_MCU_RX"; // collides with bridge TXD
  const expDualTx = expandBoardPlan(dualTx, admitted);
  assert.equal(expDualTx.ok, true);
  if (expDualTx.ok) {
    const pf = runContractPreflight(expDualTx.contract);
    assert.equal(pf.passed, false);
    assert.ok(
      pf.simulatedVemreViolations.some((v) => v.rule === "E02_UART_IO" && v.severity === "P0")
    );
  }
});

test("snapshot-backed exhaustive geometric preplacement", async () => {
  const { admitted } = await loadAdmittedCatalog();
  const configs = enumerate40Plans();
  const counts = { A: 0, B: 0, C: 0 };
  const results: Array<{ id: string; variants: string[] }> = [];
  for (const cfg of configs) {
    const e = expandBoardPlan(cfg.plan, admitted);
    if (!e.ok) assert.fail(`${cfg.id}: ${e.detail}`);
    const d = e.contract,
      opts = { bindings: e.bindings, designatorByComponentId: e.designatorMap },
      own = deriveOwnership(d, opts);
    const byDes = new Map(e.bindings.map((b) => [e.designatorMap[b.componentId]!, b]));
    assert.equal(byDes.size, d.components.length);
    for (const c of d.components) {
      const b = byDes.get(c.designator)!;
      const a = admitted.get(b.lcsc)!;
      assert.equal(a.verification.state, "verified");
      assert.equal(b.deviceUuid, c.deviceUuid);
      assert.equal(b.libraryUuid, c.libraryUuid);
      assert.equal(computeGeometryHash(a.symbolGeometry, a.footprintGeometry), b.geometryHash);
      assert.ok(a.symbolGeometry.fullBBox);
      assert.ok(a.footprintGeometry.courtyardBBox || a.footprintGeometry.fullBBox);
      for (const p of c.pins) {
        assert.ok(p.electricalType === "nc" ? !p.connectedNet.required : p.connectedNet.required?.trim());
        assert.ok(b.pins.some((q) => q.pinNumber === p.pinNumber && q.padNumber === p.padNumber));
      }
    }
    assert.deepEqual(own.unpairedPowerPins, []);
    const variants: string[] = [];
    for (const variant of ["v0", "v1", "v2"] as const) {
      try {
        const p = buildSynthesisPlanFromContract(d, {
          ...opts,
          variant,
          geometryByLcsc: admitted,
          targetWidthMm: cfg.plan.board.widthMm,
          targetHeightMm: cfg.plan.board.heightMm,
        });
        const expected = d.components.map((c) => c.designator).sort();
        for (const slots of [p.schematicSlots, p.pcbSlots]) {
          assert.deepEqual(slots.map((s) => s.designator).sort(), expected);
        }
        const sch: Rect[] = [],
          pcb: Rect[] = [];
        const entry = (des: string) => admitted.get(byDes.get(des)!.lcsc)!;
        for (const s of p.schematicSlots) {
          const g = extractSymbolEnvelope(entry(s.designator).symbolGeometry),
            c = centerFromAnchor(s, g.bboxCenterOffset, s.rotation, "sch");
          const r = { cx: c.x, cy: c.y, ...rotatedSize(g.w, g.h, s.rotation) };
          assert.ok(
            !g.isFallback &&
              Object.values(r).every(Number.isFinite) &&
              r.cx >= r.w / 2 &&
              r.cy >= r.h / 2 &&
              !sch.some((x) => overlaps(x, r))
          );
          sch.push(r);
        }
        for (const s of p.pcbSlots) {
          const g = extractFootprintEnvelopeMm(entry(s.designator).footprintGeometry),
            c = centerFromAnchor({ x: s.xMil * 0.0254, y: s.yMil * 0.0254 }, g.bboxCenterOffsetMm, s.rotationDeg);
          const r = { cx: c.x, cy: c.y, ...rotatedSize(g.wMm, g.hMm, s.rotationDeg) };
          assert.ok(
            !g.isFallback &&
              g.padsMm.length > 0 &&
              Object.values(r).every(Number.isFinite) &&
              insideBoard(r, p.boardWidthMm, p.boardHeightMm, 0.29998) &&
              !pcb.some((x) => overlaps(x, r, 0.15996))
          );
          pcb.push(r);
        }
        assert.equal(p.decouplingSnaps.length, own.decouplingPairs.length);
        assert.equal(new Set(p.decouplingSnaps.map((s) => s.capDesignator)).size, p.decouplingSnaps.length);
        for (const q of own.decouplingPairs) {
          assert.ok(
            p.decouplingSnaps.some(
              (s) =>
                s.icDesignator === q.ic &&
                s.capDesignator === q.cap &&
                s.icPowerPinNumber === q.powerPin &&
                s.maxE06Mm > 0 &&
                s.maxE06Mm <= 2.4
            )
          );
        }
        variants.push(variant);
      } catch (err) {
        if (!(err instanceof PlacementInfeasibleError)) throw err;
        console.log(cfg.id, variant, err.message);
      }
    }
    if (variants.length) counts[cfg.family]++;
    results.push({ id: cfg.id, variants });
  }
  console.log(JSON.stringify({ counts, results }));
  assert.equal(results.length, 40);
  assert.ok(counts.A + counts.B + counts.C >= 30 && Object.values(counts).every((n) => n > 0));
});

test("dedicated decoupling cannot be reused or silently dropped", async () => {
  const { admitted } = await loadAdmittedCatalog();
  const e = expandBoardPlan(buildB01EquivalentPlan(), admitted);
  if (!e.ok) assert.fail(e.detail);
  const opts = { bindings: e.bindings, designatorByComponentId: e.designatorMap };
  const o = deriveOwnership(e.contract, opts);
  assert.equal(o.decouplingPairs.length, 4);
  assert.equal(new Set(o.decouplingPairs.map((p) => p.cap)).size, 4);
  const bad = structuredClone(e.contract);
  bad.components = bad.components.filter((c) => c.designator !== o.decouplingPairs[0]!.cap);
  assert.ok(deriveOwnership(bad, opts).unpairedPowerPins.length > 0);
});

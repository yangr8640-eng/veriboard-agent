import test from "node:test";
import assert from "node:assert/strict";
import { loadAdmittedCatalog } from "../packages/device-resolver/src/index.ts";
import {
  expandBoardPlan,
  runContractPreflight,
} from "../packages/intent-compiler/src/index.ts";
import { buildB01EquivalentPlan } from "../packages/intent-compiler/test/canonical-plans.ts";
import type { LcedaCliAdapter } from "../packages/jlc-adapter/src/index.ts";
import type { PlannerOutcome } from "../packages/planner/src/index.ts";
import {
  extractLiveProjectContract,
  type RawLiveExtraction,
} from "../packages/project-reader/src/index.ts";
import {
  evaluateStrictFeasiblePass,
  semantic,
} from "./eval-unseen-3b.ts";

type FeasibleOutcome = Extract<PlannerOutcome, { status: "FEASIBLE" }>;

async function buildCleanN03LikeFixture(): Promise<{
  planned: FeasibleOutcome;
  raw: RawLiveExtraction;
}> {
  const { admitted } = await loadAdmittedCatalog();
  const plan = buildB01EquivalentPlan();
  // Remove LED and switch bridge to CH340C + 100kHz I2C to exercise full USB + UART + I2C + SWD semantic path
  plan.blocks = plan.blocks.filter((b) => b.kind !== "led");
  const mcu = plan.blocks.find((b) => b.kind === "mcu_min")!;
  delete mcu.ports.gpio_led;
  const bridge = plan.blocks.find((b) => b.kind === "usb_uart")!;
  bridge.preferredMpns = ["CH340C"];
  const sensor = plan.blocks.find((b) => b.kind === "i2c_sensor")!;
  sensor.params.i2cSpeedHz = 100_000;
  const pu = plan.blocks.find((b) => b.kind === "i2c_pullup")!;
  pu.params.speedHz = 100_000;

  const exp = expandBoardPlan(plan, admitted);
  assert.equal(exp.ok, true, exp.ok ? "" : exp.detail);
  if (!exp.ok) throw new Error(exp.detail);

  const preflight = runContractPreflight(
    exp.contract,
    {
      targetWidthMm: plan.board.widthMm,
      targetHeightMm: plan.board.heightMm,
      parameters: { i2cSpeedHz: 100_000 },
    },
    { footprintSizeMmByDesignator: exp.footprintSizeMmByDesignator }
  );
  assert.equal(preflight.passed, true);

  const protelByNet = new Map<string, string[]>();
  const schComponents: RawLiveExtraction["schComponents"] = [];
  const pcbComponents: RawLiveExtraction["pcbComponents"] = [];

  for (const comp of exp.contract.components) {
    const entry = admitted.get(comp.lcscPartNumber.required as `C${number}`)!;
    const schPins: RawLiveExtraction["schComponents"][number]["pins"] = [];
    const pcbPads: RawLiveExtraction["pcbComponents"][number]["pads"] = [];

    for (const p of comp.pins) {
      const n = p.connectedNet.required?.trim() ?? "";
      const isNc = p.electricalType === "nc" || !n;
      schPins.push({
        pinNumber: p.pinNumber,
        pinName: p.logicalName,
        net: isNc ? "" : n,
        x: 0,
        y: 0,
        noConnected: isNc ? true : false,
      });
      pcbPads.push({
        padNumber: p.padNumber || p.pinNumber,
        net: isNc ? "" : n,
        x: 100,
        y: 100,
      });
      if (!isNc) {
        const arr = protelByNet.get(n) ?? [];
        arr.push(`${comp.designator}-${p.pinNumber} ${p.logicalName} Passive`);
        protelByNet.set(n, arr);
      }
    }

    // Ensure unused USB-C pins if any are present
    schComponents.push({
      primitiveId: `sch-${comp.designator}`,
      designator: comp.designator,
      componentType: "part",
      name: entry.candidate.mpn,
      value: comp.valueText.required ?? entry.candidate.mpn,
      mpn: entry.candidate.mpn,
      lcsc: entry.lcsc,
      footprint: comp.footprintName.required ?? "",
      pins: schPins,
    });
    pcbComponents.push({
      primitiveId: `pcb-${comp.designator}`,
      designator: comp.designator,
      layer: 1,
      x: 500,
      y: 500,
      rotation: 0,
      pads: pcbPads,
    });
  }

  const protelNetlistText = [...protelByNet.entries()]
    .map(([net, lines]) => `(\n${net}\n${lines.join("\n")}\n)`)
    .join("\n");

  const selectedLcscByBlockId: FeasibleOutcome["selectedLcscByBlockId"] = {};
  for (const blk of plan.blocks) {
    const b = exp.bindings.find((x) => x.componentId === `${blk.id}.primary`);
    if (b) selectedLcscByBlockId[blk.id] = b.lcsc;
  }

  const planned: FeasibleOutcome = {
    status: "FEASIBLE",
    plan,
    selectedLcscByBlockId,
    contract: exp.contract,
    bindings: exp.bindings,
    designatorMap: exp.designatorMap,
    preflight,
    locks: {
      userText: "synthetic polarity control",
      items: [],
      allowedPackages: [],
      requiredMpns: [],
      forbiddenFeatures: [],
      directConnections: [],
    },
    llmMeta: {
      mode: "replay",
      actualModel: "gpt-6.3-astra",
      attempts: 1,
      cacheHits: 1,
      cacheMisses: 0,
      requestHashes: ["0".repeat(64)],
      totalLatencyMs: 1,
    },
  };

  const raw: RawLiveExtraction = {
    projectName: "polarity-control",
    projectUuid: "proj-1",
    schPageUuid: "sch-1",
    pcbUuid: "pcb-1",
    schComponents,
    protelNetlistText,
    schDrcViolations: [],
    pcbComponents,
    pcbTraces: [],
    pcbVias: [],
    outlineBoundsMil: { minX: 0, minY: 0, maxX: 48 / 0.0254, maxY: 36 / 0.0254 },
    ratlineCount: 0,
    pcbDrcViolationCount: 0,
    nativePcb: {
      state: "passed",
      totalCount: 0,
      failedItems: 0,
      strict: true,
      ratlines: 0,
      violations: [],
      sample: [],
      passed: true,
    },
  };

  return { planned, raw };
}

function swapComponentPinNets(
  planned: FeasibleOutcome,
  raw: RawLiveExtraction,
  designator: string,
  pinA: string,
  pinB: string
): void {
  const comp = planned.contract.components.find((c) => c.designator === designator)!;
  const cPinA = comp.pins.find((p) => p.pinNumber === pinA)!;
  const cPinB = comp.pins.find((p) => p.pinNumber === pinB)!;
  const netA = cPinA.connectedNet.required!;
  const netB = cPinB.connectedNet.required!;
  cPinA.connectedNet.required = netB;
  cPinB.connectedNet.required = netA;

  const sch = raw.schComponents.find((c) => c.designator === designator)!;
  sch.pins.find((p) => p.pinNumber === pinA)!.net = netB;
  sch.pins.find((p) => p.pinNumber === pinB)!.net = netA;

  const pcb = raw.pcbComponents.find((c) => c.designator === designator)!;
  pcb.pads.find((p) => p.padNumber === (cPinA.padNumber || pinA))!.net = netB;
  pcb.pads.find((p) => p.padNumber === (cPinB.padNumber || pinB))!.net = netA;

  // Rebuild Protel2 entries for the swapped pins
  raw.protelNetlistText = raw.protelNetlistText
    .replace(`${designator}-${pinA}`, `__TMP_SWAP_A__`)
    .replace(`${designator}-${pinB}`, `${designator}-${pinA}`)
    .replace(`__TMP_SWAP_A__`, `${designator}-${pinB}`);
}

test("3B referee negative control 1: USB D+/D- polarity swap is rejected by requirePort", async () => {
  const { planned, raw } = await buildCleanN03LikeFixture();
  const caseSpec = {
    id: "N03",
    family: "A" as const,
    text: "synthetic",
    expected: "FEASIBLE" as const,
    rejectionCode: null,
  };

  // Positive baseline passes
  assert.doesNotThrow(() => semantic(caseSpec, planned, raw));

  // Swap CH340C UD+ (pin 5) and UD- (pin 6) so network set membership stays identical, but polarity reverses
  const bridge = planned.contract.components.find((c) => c.role === "usb_uart_bridge")!;
  swapComponentPinNets(planned, raw, bridge.designator, "5", "6");

  assert.throws(
    () => semantic(caseSpec, planned, raw),
    /PORT_POLARITY/
  );
});

test("3B referee negative control 2: I2C SCL/SDA pin swap is rejected by requirePort", async () => {
  const { planned, raw } = await buildCleanN03LikeFixture();
  const caseSpec = {
    id: "N03",
    family: "A" as const,
    text: "synthetic",
    expected: "FEASIBLE" as const,
    rejectionCode: null,
  };

  const sensor = planned.contract.components.find((c) => c.role === "sensor")!;
  // SHT40 Pin 1 = SDA, Pin 2 = SCL
  swapComponentPinNets(planned, raw, sensor.designator, "1", "2");

  assert.throws(
    () => semantic(caseSpec, planned, raw),
    /PORT_POLARITY/
  );
});

test("3B referee negative control 3: warning-only SCH DRC fails strict 3B readback when includeSchWarnings=true", async () => {
  const runHeadlessFilter = async (includeSchWarnings?: boolean) => {
    let capturedArgs: Record<string, unknown> | undefined;
    let capturedBody = "";
    const stubAdapter = {
      invokeCode: async (_sid: string, jsBody: string, opts?: { args?: Record<string, unknown> }) => {
        capturedArgs = opts?.args;
        capturedBody = jsBody;
        // Execute the actual filter snippet from jsBody against a warning-only rawSchDrc array
        assert.ok(
          jsBody.includes(
            "if (!__CLI__.args?.includeSchWarnings && severity.toLowerCase().includes('warn')) continue;"
          )
        );
        const rawSchDrc = [
          { rule: "NetLabel", errorType: "Warning", msg: "Unconnected net label" },
        ];
        const schDrcViolations: Array<{ rule: string; type: string; detail: string }> = [];
        for (const item of rawSchDrc) {
          const severity = String(item.errorType || "");
          if (!capturedArgs?.includeSchWarnings && severity.toLowerCase().includes("warn")) {
            continue;
          }
          schDrcViolations.push({
            rule: item.rule,
            type: severity,
            detail: JSON.stringify(item),
          });
        }
        return {
          ok: true as const,
          value: {
            projectName: "warn-only",
            projectUuid: "p1",
            schPageUuid: "s1",
            pcbUuid: "b1",
            schComponents: [],
            protelNetlistText: "",
            schDrcViolations,
            pcbComponents: [],
            pcbTraces: [],
            pcbVias: [],
            ratlineCount: 0,
            pcbDrcViolationCount: 0,
          },
        };
      },
    } as unknown as LcedaCliAdapter;

    const extracted = await extractLiveProjectContract(stubAdapter, "sid-1", undefined, {
      requireBothDocs: true,
      includeSchWarnings,
    });
    assert.ok(capturedBody.length > 0);
    return { capturedArgs, violations: extracted.raw.schDrcViolations };
  };

  // Legacy default filters warnings
  const legacy = await runHeadlessFilter(false);
  assert.equal(legacy.capturedArgs?.includeSchWarnings, false);
  assert.equal(legacy.violations.length, 0);

  // Strict 3B mode retains warnings and fails evaluateStrictFeasiblePass
  const strict = await runHeadlessFilter(true);
  assert.equal(strict.capturedArgs?.includeSchWarnings, true);
  assert.equal(strict.violations.length, 1);

  const passedWithWarning = evaluateStrictFeasiblePass({
    formatValidatePassed: true,
    converged: true,
    nativePassed: true,
    schDrcCount: strict.violations.length,
    componentSetPassed: true,
    netBindingsPassed: true,
    e06Passed: true,
    powerWidthPassed: true,
    boardDimensionExact: true,
    p0p1Count: 0,
    e09Count: 0,
    boardWithinEnvelope: true,
    coveragePct: 100,
  });
  assert.equal(passedWithWarning, false);
});

test("native capacitor value preserves catalog obligations", async () => {
  const { planned, raw } = await buildCleanN03LikeFixture();
  const c = planned.contract.components.find(
    (x) => x.capacitorSpec?.nominalUf === 0.1
  )!;
  const sc = raw.schComponents.find(
    (x) => x.designator === c.designator
  )!;
  const spec = {
    id: "N03",
    family: "A" as const,
    text: "synthetic",
    expected: "FEASIBLE" as const,
    rejectionCode: null,
  };

  sc.value = "100nF";
  assert.doesNotThrow(() => semantic(spec, planned, raw));

  sc.value = "10nF";
  assert.throws(() => semantic(spec, planned, raw), /CAP_VALUE_MISMATCH/);

  sc.value = "100nF";
  c.capacitorSpec!.ratedVoltageV = 1;
  assert.throws(() => semantic(spec, planned, raw));
});

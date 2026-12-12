import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { HardwareContractDocument } from "../../contract-ir/src/index.ts";
import {
  loadSnapshotSync,
  type FootprintGeometry,
  type SymbolGeometry,
} from "../../device-resolver/src/index.ts";
import {
  DEFAULT_B01_NATURAL_LANGUAGE_SPEC,
  compileIntentToContract,
  parseNaturalLanguageSpec,
} from "../../intent-compiler/src/index.ts";
import { planBoard } from "../../planner/src/index.ts";
import {
   BOARD_EDGE_MARGIN_MM,
  DEFAULT_MAX_DECOUPLING_DIST_MIL,
  HEAT_KEEPOUT_MM,
  PlacementInfeasibleError,
  deriveOwnership,
  insideBoard,
  overlaps,
  placePcb,
  placeSchematic,
  solveDecouplingSnap,
  type PlacementVariant,
  type Rect,
} from "../src/index.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");

const DEV_D1_TEXT =
  "做一块 50×40mm 的 USB-C 供电温湿度板，用 AHT20 和 STM32G030，CH340N 串口上传，加一个状态灯，不要调试口。";
const DEV_D2_TEXT =
  "12V 直流排针供电，开关降压到 3.3V，STM32G030 读取 SHT40，带运行灯，不引出调试口，板子 60×45mm。";
const DEV_D3_TEXT =
  "做一个 40×28mm 的 CH340C USB 转 TTL 小板，排针输出 TX、RX、GND 和 3.3V 参考，带电源灯和 USB 防静电。";

function loadGeometriesForContract(contract: HardwareContractDocument): {
  symByLcsc: Map<string, SymbolGeometry | null>;
  fpByLcsc: Map<string, FootprintGeometry | null>;
} {
  const symByLcsc = new Map<string, SymbolGeometry | null>();
  const fpByLcsc = new Map<string, FootprintGeometry | null>();
  for (const c of contract.components) {
    const lcsc = c.lcscPartNumber.required?.trim().toUpperCase();
    if (!lcsc || symByLcsc.has(lcsc)) continue;
    const snap = loadSnapshotSync(lcsc);
    const primary = snap?.matches[0] ?? null;
    symByLcsc.set(lcsc, primary?.symbolGeometry ?? null);
    fpByLcsc.set(lcsc, primary?.footprintGeometry ?? null);
  }
  return { symByLcsc, fpByLcsc };
}

function assertNonOverlappingInsideBoard(
  rectsByDes: ReadonlyMap<string, Rect>,
  boardWmm: number,
  boardHmm: number
): void {
  const entries = [...rectsByDes.entries()];
  for (const [des, r] of entries) {
    assert.ok(
      insideBoard(r, boardWmm, boardHmm, BOARD_EDGE_MARGIN_MM),
      `Expected ${des} (${JSON.stringify(r)}) inside ${boardWmm}x${boardHmm}mm`
    );
  }
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [dA, rA] = entries[i]!;
      const [dB, rB] = entries[j]!;
      assert.ok(
        !overlaps(rA, rB, 0.1),
        `Expected ${dA} and ${dB} not to overlap (${JSON.stringify(rA)} vs ${JSON.stringify(rB)})`
      );
    }
  }
}

test("1. B01 48x36mm v0 generic placement satisfies envelope, non-overlap, USB-ESD-bridge order, thermal keepout, and 4 non-NRST decoupling pairs", () => {
  const spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC);
  const contract = compileIntentToContract(spec);
  const { symByLcsc, fpByLcsc } = loadGeometriesForContract(contract);

  const ownership = deriveOwnership(contract);
  assert.equal(ownership.unpairedPowerPins.length, 0);
  assert.equal(ownership.decouplingPairs.length, 4);

  // Ensure zero decoupling capacitors are tied to NRST
  const compByDes = new Map(contract.components.map((c) => [c.designator, c]));
  for (const pair of ownership.decouplingPairs) {
    const cap = compByDes.get(pair.cap)!;
    const nets = cap.pins.map((p) => p.connectedNet.required ?? "");
    assert.ok(
      !nets.some((n) => /NRST|RESET/i.test(n)),
      `Decoupling pair chose NRST filter capacitor ${pair.cap} (${nets.join(",")})`
    );
  }

  const sch = placeSchematic(contract, symByLcsc, ownership);
  assert.equal(sch.slots.length, 21);

  const pcb = placePcb(contract, fpByLcsc, ownership, {
    boardWmm: 48,
    boardHmm: 36,
    variant: "v0",
  });
  assert.equal(pcb.slots.length, 21);
  assertNonOverlappingInsideBoard(pcb.rectsMmByDesignator, 48, 36);

  const usb = contract.components.find((c) => c.role === "usb_c_receptacle")!;
  const esd = contract.components.find((c) => c.role === "esd_diode")!;
  const bridge = contract.components.find((c) => c.role === "usb_uart_bridge")!;
  const sensor = contract.components.find((c) => c.role === "sensor")!;
  const ldo = contract.components.find((c) => c.role === "ldo")!;

  const usbCenter = pcb.centersMmByDesignator.get(usb.designator)!;
  const esdCenter = pcb.centersMmByDesignator.get(esd.designator)!;
  const bridgeCenter = pcb.centersMmByDesignator.get(bridge.designator)!;
  const sensorCenter = pcb.centersMmByDesignator.get(sensor.designator)!;
  const ldoCenter = pcb.centersMmByDesignator.get(ldo.designator)!;

  assert.ok(usbCenter.x < 6.0, `Expected USB-C center x < 6mm, got ${usbCenter.x.toFixed(2)}mm`);
  assert.ok(
    usbCenter.x < esdCenter.x && esdCenter.x < bridgeCenter.x,
    `Expected USB-C.x (${usbCenter.x.toFixed(2)}) < ESD.x (${esdCenter.x.toFixed(2)}) < Bridge.x (${bridgeCenter.x.toFixed(2)})`
  );

  const sensorToLdoDist = Math.hypot(
    sensorCenter.x - ldoCenter.x,
    sensorCenter.y - ldoCenter.y
  );
  assert.ok(
    sensorToLdoDist >= HEAT_KEEPOUT_MM,
    `Expected sensor-to-LDO distance >= ${HEAT_KEEPOUT_MM}mm, got ${sensorToLdoDist.toFixed(2)}mm`
  );
});

test("2. Designator random permutation invariance yields identical schematic & PCB coordinates when mapped back", () => {
  const spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC);
  const baseContract = compileIntentToContract(spec);
  const { symByLcsc, fpByLcsc } = loadGeometriesForContract(baseContract);

  const baseOwnership = deriveOwnership(baseContract);
  const baseSch = placeSchematic(baseContract, symByLcsc, baseOwnership);
  const basePcb = placePcb(baseContract, fpByLcsc, baseOwnership, {
    boardWmm: 48,
    boardHmm: 36,
    variant: "v0",
  });

  // Deterministic PRNG (Mulberry32) to build a random designator bijection across arbitrary prefixes
  let seed = 0x5f3759df;
  const rand = (): number => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const syntheticNames = baseContract.components.map((_, i) => {
    const prefixes = ["Q", "X", "K", "Z", "P", "M", "T"];
    return `${prefixes[i % prefixes.length]}${100 + i * 3}`;
  });
  for (let i = syntheticNames.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = syntheticNames[i]!;
    syntheticNames[i] = syntheticNames[j]!;
    syntheticNames[j] = tmp;
  }

  const forwardMap = new Map<string, string>();
  const inverseMap = new Map<string, string>();
  baseContract.components.forEach((c, idx) => {
    const renamed = syntheticNames[idx]!;
    forwardMap.set(c.designator, renamed);
    inverseMap.set(renamed, c.designator);
  });

  const renameRef = (ref: string): string => {
    const dot = ref.indexOf(".");
    if (dot < 0) return forwardMap.get(ref) ?? ref;
    const head = ref.slice(0, dot);
    const tail = ref.slice(dot);
    return `${forwardMap.get(head) ?? head}${tail}`;
  };

  const permutedContract: HardwareContractDocument = {
    ...structuredClone(baseContract),
    components: baseContract.components.map((c) => ({
      ...structuredClone(c),
      designator: forwardMap.get(c.designator)!,
    })),
    powerRails: baseContract.powerRails.map((r) => ({
      ...structuredClone(r),
      ...(r.sourcePinRef ? { sourcePinRef: renameRef(r.sourcePinRef) } : {}),
      loadPinRefs: r.loadPinRefs.map((ref) => renameRef(ref)),
    })),
    interfaces: baseContract.interfaces.map((iface) => ({
      ...structuredClone(iface),
      ...(iface.endpoints
        ? {
            endpoints: Object.fromEntries(
              Object.entries(iface.endpoints).map(([k, v]) => [k, renameRef(v)])
            ),
          }
        : {}),
    })),
    requirements: baseContract.requirements.map((req) => ({
      ...structuredClone(req),
      ...(req.requiredDesignators
        ? {
            requiredDesignators: req.requiredDesignators.map(
              (d) => forwardMap.get(d) ?? d
            ),
          }
        : {}),
    })),
  };

  const permOwnership = deriveOwnership(permutedContract);
  const permSch = placeSchematic(permutedContract, symByLcsc, permOwnership);
  const permPcb = placePcb(permutedContract, fpByLcsc, permOwnership, {
    boardWmm: 48,
    boardHmm: 36,
    variant: "v0",
  });

  const baseSchByDes = new Map(baseSch.slots.map((s) => [s.designator, s]));
  for (const s of permSch.slots) {
    const origDes = inverseMap.get(s.designator)!;
    const origSlot = baseSchByDes.get(origDes)!;
    assert.equal(s.x, origSlot.x, `SCH x mismatch for ${origDes}`);
    assert.equal(s.y, origSlot.y, `SCH y mismatch for ${origDes}`);
    assert.equal(s.rotation, origSlot.rotation, `SCH rotation mismatch for ${origDes}`);
  }

  const basePcbByDes = new Map(basePcb.slots.map((s) => [s.designator, s]));
  for (const s of permPcb.slots) {
    const origDes = inverseMap.get(s.designator)!;
    const origSlot = basePcbByDes.get(origDes)!;
    assert.equal(s.xMil, origSlot.xMil, `PCB xMil mismatch for ${origDes}`);
    assert.equal(s.yMil, origSlot.yMil, `PCB yMil mismatch for ${origDes}`);
    assert.equal(s.rotationDeg, origSlot.rotationDeg, `PCB rot mismatch for ${origDes}`);
  }
});

test("3. CH340N dual 3V3 power_in pins pair to two distinct capacitors and report unpaired when one is removed", () => {
  const spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC);
  const contract = compileIntentToContract(spec);
  const bridge = contract.components.find((c) => c.role === "usb_uart_bridge")!;

  const fullOwnership = deriveOwnership(contract);
  const bridgePairs = fullOwnership.decouplingPairs.filter((p) => p.ic === bridge.designator);
  assert.equal(bridgePairs.length, 2);
  assert.notEqual(bridgePairs[0]!.cap, bridgePairs[1]!.cap);
  assert.deepEqual(
    bridgePairs.map((p) => p.powerPin).sort(),
    ["5", "8"]
  );
  assert.equal(fullOwnership.unpairedPowerPins.length, 0);

  // Remove one of the paired 3V3 decoupling capacitors (NRST cap remains untouched and must NOT be substituted!)
  const dropCapDes = bridgePairs[1]!.cap;
  const reducedContract: HardwareContractDocument = {
    ...structuredClone(contract),
    components: contract.components.filter((c) => c.designator !== dropCapDes),
  };

  const reducedOwnership = deriveOwnership(reducedContract);
  assert.equal(reducedOwnership.decouplingPairs.length, 3);
  assert.equal(reducedOwnership.unpairedPowerPins.length, 1);
  assert.equal(reducedOwnership.unpairedPowerPins[0]!.railNet, "3V3");
});

test("4. solveDecouplingSnap solves all four cardinal directions, falls back around obstacles, and returns null when surrounded", () => {
  const icRectMil: Rect = { cx: 500, cy: 500, w: 200, h: 200 };
  const icCenterMil = { x: 500, y: 500 };
  const capSizeMil = { w: 119.4, h: 65.9 };

  const cardinalPads = [
    { label: "east", pad: { x: 585, y: 500, width: 30, height: 20 } },
    { label: "west", pad: { x: 415, y: 500, width: 30, height: 20 } },
    { label: "north", pad: { x: 500, y: 585, width: 20, height: 30 } },
    { label: "south", pad: { x: 500, y: 415, width: 20, height: 30 } },
  ];

  for (const item of cardinalPads) {
    const sol = solveDecouplingSnap({
      padMil: item.pad,
      icCenterMil,
      icRectMil,
      capSizeMil,
      occupiedRectsMil: [],
    });
    assert.ok(sol !== null, `Expected valid snap solution for ${item.label}`);
    assert.ok(
      sol.centerDistMil <= DEFAULT_MAX_DECOUPLING_DIST_MIL + 1e-6,
      `Expected centerDist <= ${DEFAULT_MAX_DECOUPLING_DIST_MIL.toFixed(2)}mil for ${item.label}, got ${sol.centerDistMil.toFixed(2)}mil`
    );
    assert.ok(!overlaps(sol.rectMil, icRectMil, 5.5));
  }

  // Block all 4 sides around the IC within 2.4mm -> must return null
  const surroundingBlocks: Rect[] = [
    { cx: 700, cy: 500, w: 190, h: 500 },
    { cx: 300, cy: 500, w: 190, h: 500 },
    { cx: 500, cy: 700, w: 500, h: 190 },
    { cx: 500, cy: 300, w: 500, h: 190 },
  ];
  const blockedSol = solveDecouplingSnap({
    padMil: { x: 585, y: 500, width: 30, height: 20 },
    icCenterMil,
    icRectMil,
    capSizeMil,
    occupiedRectsMil: surroundingBlocks,
  });
  assert.equal(blockedSol, null);
});

test("5. B01 on an impossible 20x20mm board throws PlacementInfeasibleError without fallback", () => {
  const spec = parseNaturalLanguageSpec(DEFAULT_B01_NATURAL_LANGUAGE_SPEC);
  const contract = compileIntentToContract(spec);
  const { fpByLcsc } = loadGeometriesForContract(contract);
  const ownership = deriveOwnership(contract);

  assert.throws(
    () =>
      placePcb(contract, fpByLcsc, ownership, {
        boardWmm: 20,
        boardHmm: 20,
        variant: "v0",
      }),
    (err: unknown) => {
      assert.ok(err instanceof PlacementInfeasibleError);
      assert.ok(err.conflictingDesignators.length > 0);
      assert.ok(err.deficitMm.widthMm > 0 || err.deficitMm.heightMm > 0);
      return true;
    }
  );
});

test("6. Representative boards D1, D2, D3 from planBoard(replay) each achieve feasible PCB placement across variants", async () => {
  for (const [id, text] of [
    ["D1", DEV_D1_TEXT],
    ["D2", DEV_D2_TEXT],
    ["D3", DEV_D3_TEXT],
  ] as const) {
    const outcome = await planBoard(text, { mode: "replay", reasoningEffort: "medium" });
    assert.equal(outcome.status, "FEASIBLE", `Expected ${id} replay plan FEASIBLE`);
    if (outcome.status !== "FEASIBLE") continue;

    const { symByLcsc, fpByLcsc } = loadGeometriesForContract(outcome.contract);
    const ownership = deriveOwnership(outcome.contract, {
      bindings: outcome.bindings,
      designatorByComponentId: outcome.designatorMap,
    });
    assert.equal(
      ownership.unpairedPowerPins.length,
      0,
      `Expected 0 unpaired power_in pins on ${id}, got ${JSON.stringify(ownership.unpairedPowerPins)}`
    );

    const sch = placeSchematic(outcome.contract, symByLcsc, ownership);
    assert.equal(sch.slots.length, outcome.contract.components.length);

    const variants: PlacementVariant[] = ["v0", "v1", "v2"];
    let feasibleCount = 0;
    const errors: string[] = [];

    for (const v of variants) {
      try {
        const pcb = placePcb(outcome.contract, fpByLcsc, ownership, {
          boardWmm: outcome.plan.board.widthMm,
          boardHmm: outcome.plan.board.heightMm,
          variant: v,
        });
        assertNonOverlappingInsideBoard(
          pcb.rectsMmByDesignator,
          outcome.plan.board.widthMm,
          outcome.plan.board.heightMm
        );
        feasibleCount += 1;
      } catch (err) {
        errors.push(`${v}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    assert.ok(
      feasibleCount >= 1,
      `Expected >=1 feasible variant for ${id} (${outcome.plan.board.widthMm}x${outcome.plan.board.heightMm}mm), errors: ${errors.join(" | ")}`
    );
  }
});

test("7. Source hygiene scan: zero hardcoded slot tables, preferredDes, or designator string literals in placement & circuit-synthesis", () => {
  const dirsToScan = [
    join(REPO_ROOT, "packages", "placement", "src"),
    join(REPO_ROOT, "packages", "circuit-synthesis", "src"),
  ];
  const bannedTokens = ["DEFAULT_SCH_SLOTS", "DEFAULT_PCB_SLOTS", "preferredDes"];
  const bannedDesignatorLiteral = /["'](U|C|R|J|L|D|USB|LED)\d{1,2}["']/;

  for (const dir of dirsToScan) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      const fullPath = join(dir, entry.name);
      const src = readFileSync(fullPath, "utf8");
      for (const tok of bannedTokens) {
        assert.ok(
          !src.includes(tok),
          `Banned legacy identifier "${tok}" found in ${entry.name}`
        );
      }
      const match = bannedDesignatorLiteral.exec(src);
      assert.equal(
        match,
        null,
        `Banned hardcoded designator literal ${match?.[0] ?? ""} found in ${entry.name}`
      );
    }
  }
});

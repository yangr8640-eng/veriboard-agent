import assert from "node:assert/strict";

import {
  WIDTH_EPS_MIL,
} from "../../../packages/contract-ir/src/index.ts";

import {
  summarizeRailPhysics,
} from "../../runtime/cross-verifier.ts";

import {
  nativeZero,
} from "./evidence.ts";

import {
  semanticSnapshot,
} from "./inspection.ts";

import type {
  ProductEvaluation,
} from "./planning.ts";

import type {
  SelectionDecision,
} from "./plan.ts";

import {
  verifyExecutedOperations,
} from "./plan.ts";

import type {
  ProductWriteReceipt,
} from "./native-writers.ts";

import type {
  SupplyPlanningResult,
} from "./supply.ts";

import type {
  ProductCatalog,
} from "./catalog.ts";

import type {
  ObservedTrace,
  ProductReadback,
} from "./reader.ts";

export interface PoseAudit {
  totalCount: number;
  unchangedIdentityCount: number;

  maxUntouchedDeltaMil: number;
  maxUntouchedRotationDeltaDeg: number;

  records: Array<{
    ref: string;

    changedPart: boolean;

    deltaMil: number;
    rotationDeltaDeg: number;

    layer: number;
  }>;
}

export function assertHealthyPoses(
  before: ProductReadback,
  after: ProductReadback,
  replaced: ReadonlySet<string>
): PoseAudit {
  assert(
    before.pages.length === 1 &&
      before.pcbs.length === 1 &&
      after.pages.length === 1 &&
      after.pcbs.length === 1,
    "POSE_DOCUMENT_COUNT"
  );

  const a = before.pcbs[0]!.components;
  const b = after.pcbs[0]!.components;

  assert(a.length > 0);

  const pcbAfter = new Map(
    b.map((c) => [c.ref, c])
  );

  const schBefore = new Map(
    before.pages[0]!.components.map(
      (c) => [c.ref, c]
    )
  );

  const schAfter = new Map(
    after.pages[0]!.components.map(
      (c) => [c.ref, c]
    )
  );

  assert.equal(a.length, b.length);
  assert.equal(pcbAfter.size, b.length);

  assert.equal(schBefore.size, a.length);
  assert.equal(schAfter.size, b.length);

  const records: PoseAudit["records"] = [];

  let unchangedIdentityCount = 0;

  for (const old of a) {
    const current = pcbAfter.get(old.ref);

    const oldSch = schBefore.get(old.ref);
    const newSch = schAfter.get(old.ref);

    assert(
      current && oldSch && newSch,
      "POSE_COMPONENT_MISSING:" + old.ref
    );

    const values = [
      old.x, old.y, old.rotation, old.layer,
      current.x, current.y,
      current.rotation, current.layer,

      oldSch.x, oldSch.y, oldSch.rotation,
      newSch.x, newSch.y, newSch.rotation,
    ];

    assert(
      values.every(Number.isFinite),
      "POSE_NONFINITE:" + old.ref
    );

    assert.deepEqual(
      [
        current.x,
        current.y,
        current.rotation,
        current.layer,
      ],

      [
        old.x,
        old.y,
        old.rotation,
        old.layer,
      ],

      "PCB_POSE_DRIFT:" + old.ref
    );

    assert.deepEqual(
      [
        newSch.x,
        newSch.y,
        newSch.rotation,
        newSch.mirror,
      ],

      [
        oldSch.x,
        oldSch.y,
        oldSch.rotation,
        oldSch.mirror,
      ],

      "SCH_POSE_DRIFT:" + old.ref
    );

    assert.equal(
      current.locked,
      old.locked,
      "PCB_LOCK_DRIFT:" + old.ref
    );

    const changedPart = replaced.has(old.ref);

    if (!changedPart) {
      assert.deepEqual(
        [
          current.primitiveId,
          current.uniqueId,
          current.lcsc,
          current.mpn,
          current.component.uuid,
          current.footprint.uuid,
          current.footprint.name,
        ],

        [
          old.primitiveId,
          old.uniqueId,
          old.lcsc,
          old.mpn,
          old.component.uuid,
          old.footprint.uuid,
          old.footprint.name,
        ],

        "HEALTHY_PCB_IDENTITY_DRIFT:" + old.ref
      );

      assert.deepEqual(
        newSch,
        oldSch,
        "HEALTHY_SCH_IDENTITY_DRIFT:" + old.ref
      );

      unchangedIdentityCount++;
    } else {
      assert.notEqual(
        current.lcsc,
        old.lcsc,
        "APPROVED_PART_NOT_REPLACED:" + old.ref
      );
    }

    records.push({
      ref: old.ref,
      changedPart,

      deltaMil: Math.hypot(
        current.x - old.x,
        current.y - old.y
      ),

      rotationDeltaDeg: Math.abs(
        current.rotation - old.rotation
      ),

      layer: current.layer,
    });
  }

  assert.equal(
    unchangedIdentityCount,
    a.length - replaced.size,
    "UNTOUCHED_COMPONENT_COUNT"
  );

  return {
    totalCount: records.length,
    unchangedIdentityCount,

    maxUntouchedDeltaMil: Math.max(
      ...records
        .filter((r) => !r.changedPart)
        .map((r) => r.deltaMil),
      0
    ),

    maxUntouchedRotationDeltaDeg: Math.max(
      ...records
        .filter((r) => !r.changedPart)
        .map((r) => r.rotationDeltaDeg),
      0
    ),

    records,
  };
}

export function verifyWidthDelta(
  before: readonly ObservedTrace[],
  after: readonly ObservedTrace[],

  authorized: ReadonlyMap<
    string,
    {
      net: string;
      targetMil: number;
    }
  >
) {
  assert(
    authorized.size > 0,
    "EMPTY_WIDTH_AUTHORIZATION"
  );

  const a = new Map(
    before.map((t) => [t.id, t])
  );

  const b = new Map(
    after.map((t) => [t.id, t])
  );

  assert.equal(a.size, before.length);
  assert.equal(b.size, after.length);

  assert.deepEqual(
    [...a.keys()].sort(),
    [...b.keys()].sort(),
    "TRACE_SET_CHANGED"
  );

  const changed: string[] = [];

  for (const [id, old] of a) {
    const current = b.get(id)!;

    const target = authorized.get(id);

    if (!target) {
      assert.deepEqual(
        current,
        old,
        "UNAUTHORIZED_TRACE_CHANGE:" + id
      );

      continue;
    }

    assert(
      old.net === target.net &&
        current.net === target.net &&
        old.locked === false &&
        current.locked === false,
      "WIDTH_TARGET_IDENTITY:" + id
    );

    assert.deepEqual(
      {
        ...current,
        width: old.width,
      },
      old,
      "WIDTH_EDIT_CHANGED_GEOMETRY:" + id
    );

    assert(
      Number.isFinite(current.width) &&
        current.width > old.width &&
        Math.abs(
          current.width - target.targetMil
        ) <= WIDTH_EPS_MIL,
      "WIDTH_TARGET_NOT_PERSISTED:" + id
    );

    changed.push(id);
  }

  assert.deepEqual(
    changed.sort(),
    [...authorized.keys()].sort(),
    "WIDTH_EXECUTION_SET_MISMATCH"
  );

  return changed;
}

export function verifyPhysicalReadback(
  evaluation: ProductEvaluation
): void {
  const { raw, inspection, analysis } = evaluation;

  assert(
    evaluation.format.passed &&
      raw.allDocumentsMatched &&
      raw.documentErrors.length === 0,

    "POST_DOCUMENT_VERIFICATION_FAILED"
  );

  assert(
    nativeZero(raw.native),
    "POST_NATIVE_NOT_STRICT_ZERO"
  );

  assert(
    inspection.paired &&
      inspection.componentSetsMatched &&
      inspection.connectivityVerified &&
      inspection.geometryVerified &&
      inspection.unknownOrCustom.length === 0 &&
      inspection.stackup.valid &&
      inspection.stackup.copperLayers === 2 &&
      inspection.unsupportedCopperCount === 0,

    "POST_PHYSICAL_BINDING_FAILED"
  );

  assert(
    raw.pcbs[0]!.outlineVerifiedRectangle &&
      raw.pcbs[0]!.traces.length > 0,
    "POST_OUTLINE_OR_COPPER_UNPROVEN"
  );

  assert(
    analysis.contract &&
      analysis.executedRules.includes(
        "E08_PIN_PAD_MAP"
      ) &&
      analysis.executedRules.includes(
        "M11_JLC_DFM"
      ),
    "POST_REQUIRED_RULE_COVERAGE_MISSING"
  );

  const blockers = analysis.findings.filter(
    (v) =>
      v.severity === "P0" ||
      v.severity === "P1"
  );

  assert.equal(
    blockers.length,
    0,

    "POST_VEMRE_BLOCKED:" +
      blockers.map((v) => v.id).join(",")
  );

  assert.equal(
    analysis.unsupportedFeatures.length,
    0,

    "POST_UNSUPPORTED_FEATURES:" +
      analysis.unsupportedFeatures.join(",")
  );

  if (
    analysis.executedRules.includes(
      "E06_DECOUPLING_3D"
    )
  ) {
    assert(
      analysis.decoupling.length > 0 &&
        analysis.decoupling.every(
          (d) =>
            d.measured === true &&
            d.passed === true &&
            typeof d.distanceMm === "number" &&
            Number.isFinite(d.distanceMm) &&
            d.distanceMm >= 0 &&
            Number.isFinite(d.limitMm) &&
            d.limitMm > 0 &&
            d.distanceMm <= d.limitMm
        ),

      "POST_DECOUPLING_NOT_VERIFIED"
    );
  }
}

export function recomputeControlledCost(
  bom: Record<string, string>,
  q: number,
  catalog: ProductCatalog
) {
  assert(
    Number.isSafeInteger(q) &&
      q > 0 &&
      q <= 1_000_000,
    "COST_BATCH_INVALID"
  );

  const pricing = catalog.pricing;

  const fixed = new Set([
    "USB1",
    "U2",
    "U3",
    "U4",
    "U5",
    "J1",
    "LED1",
    "C1",
    "C3",
  ]);

  const prices = new Map(
    Object.entries(pricing.ldoPrice)
  );

  for (const [, old, target, a, b] of pricing.groups) {
    prices.set(old, a);
    prices.set(target, b);
  }

  const catalogById = new Map(
    catalog.supply.parts.map((p) => [p.lcsc, p])
  );

  let materialPerBoard = BigInt(
    pricing.fixedNinePartsMicroPerBoard
  );

  let pads = pricing.fixedSmtPads;

  const feeders = new Set<string>();

  const quantities: Record<string, number> = {};

  for (const [ref, sku] of Object.entries(bom)) {
    assert(/^C(?!99)[1-9]\d*$/.test(sku));

    quantities[sku] = (quantities[sku] ?? 0) + q;

    if (fixed.has(ref)) continue;

    const part = catalogById.get(sku);

    assert(part, "COST_SKU_NOT_ADMITTED:" + sku);

    pads += part.pinout.length;

    if (part.assemblyTier === "extended") {
      feeders.add(sku);
    }

    materialPerBoard += BigInt(
      prices.get(sku) ??
      pricing.defaultCandidatePriceMicro
    );
  }

  function exact(n: bigint): number {
    assert(
      n >= 0n &&
        n <= BigInt(Number.MAX_SAFE_INTEGER),
      "PRODUCT_COST_OVERFLOW"
    );

    return Number(n);
  }

  const engineering = BigInt(
    pricing.engineeringMicro
  );

  const materials =
    materialPerBoard * BigInt(q);

  const placement =
    BigInt(pads) *
    BigInt(q) *
    BigInt(pricing.placementPerSmtPadMicro);

  const count =
    pricing.fixedExtendedSmtSkus +
    feeders.size;

  const feeder =
    BigInt(count) *
    BigInt(
      pricing.feederPerDistinctExtendedSmtSkuMicro
    );

  return {
    engineeringMicro: exact(engineering),
    materialsMicro: exact(materials),
    placementMicro: exact(placement),
    feederMicro: exact(feeder),

    totalMicro: exact(
      engineering +
      materials +
      placement +
      feeder
    ),

    smtPadsPerBoard: pads,
    extendedSkuCount: count,

    quantities,
  };
}

export function verifyCandidateDelta(
  before: ProductEvaluation,
  after: ProductEvaluation,
  decision: SelectionDecision,
  receipt: ProductWriteReceipt,
  catalog: ProductCatalog,

  migration?: SupplyPlanningResult,

  batchSize?: number
) {
  verifyPhysicalReadback(after);

  assert.deepEqual(
    after.format.profile,
    before.format.profile,
    "POST_PROJECT_DOCUMENT_IDENTITY_CHANGED"
  );

  assert.deepEqual(
    after.raw.pcbs[0]!.outlinePoints,
    before.raw.pcbs[0]!.outlinePoints,
    "POST_BOARD_OUTLINE_CHANGED"
  );

  assert.deepEqual(
    after.raw.pcbs[0]!.stackup,
    before.raw.pcbs[0]!.stackup,
    "POST_STACKUP_CHANGED"
  );

  const changedRefs = new Set<string>(
    receipt.kind === "migrate"
      ? receipt.changedRefs
      : []
  );

  const poses = assertHealthyPoses(
    before.raw,
    after.raw,
    changedRefs
  );

  assert.equal(poses.maxUntouchedDeltaMil, 0);

  assert.equal(
    poses.maxUntouchedRotationDeltaDeg,
    0
  );

  if (receipt.kind === "repair") {
    const targets = new Map<
      string,
      {
        net: string;
        targetMil: number;
      }
    >();

    for (const operation of decision.selectedOperations) {
      const payload = operation.payload as {
        netName: string;
        newWidthMil: number;
        segmentIds: string[];
      };

      for (const id of payload.segmentIds) {
        assert(!targets.has(id));

        targets.set(id, {
          net: payload.netName,
          targetMil: payload.newWidthMil,
        });
      }
    }

    const changed = verifyWidthDelta(
      before.raw.pcbs[0]!.traces,
      after.raw.pcbs[0]!.traces,
      targets
    );

    const normalized = structuredClone(after.raw);

    const oldLines = new Map(
      before.raw.pcbs[0]!.traces.map(
        (t) => [t.id, t]
      )
    );

    for (const trace of normalized.pcbs[0]!.traces) {
      if (targets.has(trace.id)) {
        trace.width = oldLines.get(trace.id)!.width;
      }
    }

    assert.deepEqual(
      semanticSnapshot(
        normalized,
        catalog.digest
      ),

      before.inspection.semanticSnapshot,

      "WIDTH_ONLY_SEMANTIC_DRIFT"
    );

    const executedOpIds =
      receipt.executed.map((o) => o.opId);

    verifyExecutedOperations(
      decision,
      executedOpIds
    );

    return {
      passed: true as const,
      scope: "SELECTED_TRACE_WIDTHS",

      poses,

      changedTraceIds: changed,
      executedOpIds,

      remainingWidthRecommendations:
        after.analysis.railWidthFindings,

      wholeBoardPolicySatisfied:
        after.analysis.railWidthFindings.length === 0,
    };
  }

  assert(
    migration &&
      migration.status === "MIGRATE" &&
      migration.wholeOrder.cost &&
      batchSize !== undefined,
    "MIGRATION_VERIFICATION_INPUT_MISSING"
  );

  const actualSku = Object.fromEntries(
    after.inspection.bindings.map(
      (b) => [b.ref, b.lcsc]
    )
  );

  const actualNets = Object.fromEntries(
    after.inspection.bindings.flatMap(
      (b) =>
        Object.entries(b.nets).map(
          ([n, net]) => [
            b.ref + "." + n,
            net,
          ]
        )
    )
  );

  assert.deepEqual(
    actualSku,
    receipt.expectedSku,
    "POST_MIGRATION_SKU_MISMATCH"
  );

  assert.deepEqual(
    actualNets,
    receipt.expectedNets,
    "POST_MIGRATION_NET_MISMATCH"
  );

  for (const ref of receipt.changedRefs) {
    assert.equal(
      actualSku[ref],
      migration.wholeOrder.replacements[ref],
      "POST_MIGRATION_WRONG_PART:" + ref
    );
  }

  if (actualSku.U1 === "C404027") {
    const nc = after.raw.pcbs[0]!.components
      .find((c) => c.ref === "U1")
      ?.pads.filter(
        (p) => p.padNumber === "4"
      );

    assert(
      nc &&
      nc.length === 1 &&
      nc[0]!.net === "" &&
      nc[0]!.connectedCount === 0,

      "TLV755_NC_COPPER_CONTACT"
    );

    const sch = after.raw.pages[0]!.components
      .find((c) => c.ref === "U1")
      ?.pins.find((p) => p.number === "4");

    assert(
      sch?.noConnected === true,
      "TLV755_SCH_NC_UNPROVEN"
    );
  }

  const rails = ["VBUS", "3V3", "GND"];

  for (const net of rails) {
    const traces = after.raw.pcbs[0]!.traces
      .filter((t) => t.net === net);

    assert(
      traces.length > 0 &&
        traces.every(
          (t) =>
            t.width + WIDTH_EPS_MIL >= 10
        ),
      "POST_MIGRATION_RAIL_WIDTH:" + net
    );
  }

  const contract = after.analysis.contract!;

  assert(
    after.analysis.executedRules.includes(
      "P09_CURRENT_CAPACITY"
    ),
    "POST_MIGRATION_P09_UNMEASURED"
  );

  assert.equal(
    contract.powerRails.length,
    2,
    "POST_MIGRATION_RAIL_COUNT"
  );

  const railPhysics = contract.powerRails.map(
    (rail) => {
      const traces = contract.pcbPhysical!.traces
        .filter((t) => t.netName === rail.netName);

      const evidence = summarizeRailPhysics(
        traces,
        rail,
        contract.boardConstraints.copperWeightOz
      );

      assert(
        evidence.evidenceAvailable &&
          evidence.ampacityPassed === true &&
          evidence.irDropPassed === true,
        "POST_RAIL_PHYSICS:" + rail.netName
      );

      return {
        net: rail.netName,
        ...evidence,
      };
    }
  );

  const cost = recomputeControlledCost(
    actualSku,
    batchSize,
    catalog
  );

  assert.deepEqual(
    cost,
    migration.wholeOrder.cost,
    "POST_ORDER_COST_MISMATCH"
  );

  for (const [sku, quantity] of Object.entries(
    cost.quantities
  )) {
    const available =
      migration.actualStockOverrides[sku] ??
      catalog.pricing.defaultStock;

    assert(
      quantity <= available,
      "POST_ORDER_STOCK_UNAVAILABLE:" + sku
    );
  }

  verifyExecutedOperations(
    decision,
    receipt.executedOpIds
  );

  return {
    passed: true as const,

    scope: "AUTHORIZED_WHOLE_ORDER",

    poses,

    executedOpIds: receipt.executedOpIds,

    changedRefs: receipt.changedRefs,

    cost,

    railPhysics,

    quoteOrigin: migration.quoteOrigin,
    quoteIsLive: false,

    wholeBoardPolicySatisfied: true,
  };
}

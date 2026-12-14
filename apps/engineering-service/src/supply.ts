import assert from "node:assert/strict";

import {
  planWholeOrder,

  type SupplyInput,
  type WholeOrderPlan,
  type ObservedSupplyBoard,
} from "../../../packages/supply-chain/src/whole-order.ts";

import {
  validateLoadEnvelope,
  type LoadEnvelope,
} from "./support.ts";

import {
  createBinding,
  issuePlan,
  type EngineeringPlan,
  type OperationDraft,
  type Json,
} from "./plan.ts";

import type {
  ProductCatalog,
} from "./catalog.ts";

import type {
  ProductInspection,
} from "./inspection.ts";

export interface SupplyRequest {
  batchSizeBoards: number;
  outOfStock: readonly string[];
  envelope: LoadEnvelope;

  selectedOpIds?: readonly string[];
}

export interface SupplyPlanningResult {
  basePlan: EngineeringPlan;
  plan: EngineeringPlan;

  wholeOrder: WholeOrderPlan;

  status:
    | "MIGRATE"
    | "KEEP"
    | "REFUSE"
    | "SELECTION_INFEASIBLE";

  requiresReconfirmation: boolean;

  requestedOpIds: string[];

  actualStockOverrides: Record<string, number>;

  solverExcludedSku: string[];

  quoteOrigin: string;

  quoteIsLive: false;

  rejectionReason: string | null;
}

interface GroupDefinition {
  key: string;
  refs: string[];

  index: number | null;

  source: string;
  target: string;
}

export function validateBatchSize(
  n: unknown
): asserts n is number {
  assert(
    typeof n === "number" &&
      Number.isSafeInteger(n) &&
      n >= 1 &&
      n <= 1_000_000,
    "INVALID_BATCH_SIZE"
  );
}

export function normalizeOutOfStock(
  values: readonly string[]
): string[] {
  assert(
    Array.isArray(values),
    "INVALID_STOCKOUT_LIST"
  );

  const result = values.map((v) => {
    assert(
      typeof v === "string",
      "INVALID_STOCKOUT_SKU"
    );

    const sku = v.trim().toUpperCase();

    assert(
      /^C(?!99)[1-9]\d*$/.test(sku),
      "INVALID_STOCKOUT_SKU:" + sku
    );

    return sku;
  });

  assert.equal(
    new Set(result).size,
    result.length,
    "DUPLICATE_STOCKOUT_SKU"
  );

  return result.sort();
}

export function supplyBoardFromInspection(
  inspection: ProductInspection
): ObservedSupplyBoard {
  assert(
    inspection.paired &&
      inspection.componentSetsMatched &&
      inspection.connectivityVerified &&
      inspection.geometryVerified,
    "SUPPLY_SOURCE_BINDING_REQUIRED"
  );

  const components = Object.fromEntries(
    inspection.bindings.map(
      (b) => [b.ref, b.lcsc]
    )
  );

  const u1 = inspection.bindings.find(
    (b) => b.ref === "U1"
  );

  assert(u1, "SUPPLY_SOURCE_REGULATOR_MISSING");

  const pinNets = Object.fromEntries(
    Object.entries(u1.nets)
  );

  assert.deepEqual(
    pinNets,
    {
      "1": "GND",
      "2": "3V3",
      "3": "VBUS",
      "4": "3V3",
    },
    "SOURCE_NET_CONFLICT"
  );

  for (const [ref, rail] of [
    ["C1", "3V3"],
    ["C3", "VBUS"],
  ] as const) {
    const bulk = inspection.bindings.find(
      (b) => b.ref === ref
    );

    assert(
      bulk &&
        bulk.lcsc === "C2980800" &&
        (
          (
            bulk.nets["1"] === rail &&
            bulk.nets["2"] === "GND"
          ) ||
          (
            bulk.nets["2"] === rail &&
            bulk.nets["1"] === "GND"
          )
        ),
      "SUPPLY_BULK_TOPOLOGY:" + ref
    );
  }

  return {
    components,
    u1PinNets: pinNets,
  };
}

function groupsFor(
  source: ObservedSupplyBoard,
  whole: WholeOrderPlan,
  catalog: ProductCatalog
): GroupDefinition[] {
  const groups: GroupDefinition[] = [];

  const accounted = new Set<string>();

  if (whole.replacements.U1) {
    groups.push({
      key: "REGULATOR",
      refs: ["U1"],

      index: null,

      source: source.components.U1!,
      target: whole.replacements.U1,
    });

    accounted.add("U1");
  }

  catalog.pricing.groups.forEach(
    ([refs, sourceId], index) => {
      const changed = refs.filter(
        (ref) =>
          Object.hasOwn(whole.replacements, ref)
      );

      if (!changed.length) return;

      assert.equal(
        changed.length,
        refs.length,
        "PARTIAL_PASSIVE_GROUP:" + index
      );

      const target =
        whole.replacements[refs[0]!]!;

      assert(
        refs.every(
          (ref) =>
            source.components[ref] === sourceId &&
            whole.replacements[ref] === target
        ),
        "INCONSISTENT_PASSIVE_GROUP:" + index
      );

      groups.push({
        key: "PASSIVE_" + index,

        refs: [...refs].sort(),

        index,
        source: sourceId,
        target,
      });

      for (const ref of refs) {
        accounted.add(ref);
      }
    }
  );

  assert.deepEqual(
    [...accounted].sort(),
    Object.keys(whole.replacements).sort(),
    "UNACCOUNTED_SUPPLY_REPLACEMENT"
  );

  return groups;
}

function draftsFor(
  source: ObservedSupplyBoard,
  whole: WholeOrderPlan,
  catalog: ProductCatalog
): OperationDraft[] {
  return groupsFor(
    source,
    whole,
    catalog
  ).map((group) => {
    const target = catalog.devices.get(group.target);

    const ops = group.refs.map((ref) => {
      const matches = whole.ecoPlan.filter(
        (op) => op.targetRef === ref
      );

      assert.equal(
        matches.length,
        1,
        "SUPPLY_ECO_CARDINALITY:" + ref
      );

      const op = matches[0]!;

      assert(
        op.kind === "REPLACE_COMPONENT" &&
          op.payload.oldLcsc === group.source &&
          op.payload.newLcsc === group.target &&
          Array.isArray(op.payload.pinBindings),
        "SUPPLY_ECO_IDENTITY:" + ref
      );

      if (target) {
        assert(
          op.payload.deviceUuid ===
            target.systemDeviceUuid &&
          op.payload.footprintUuid ===
            target.systemFootprintUuid &&
          op.payload.newMpn === target.mpn,
          "SUPPLY_TARGET_BINDING:" + ref
        );
      }

      return {
        ref,
        oldLcsc: group.source,
        newLcsc: group.target,

        deviceUuid: op.payload.deviceUuid,
        libraryUuid: op.payload.libraryUuid,

        footprintUuid: op.payload.footprintUuid,

        newMpn: op.payload.newMpn,
        newValue: op.payload.newValue,

        pinBindings: op.payload.pinBindings,
      };
    });

    return {
      key: group.key,

      kind: "REPLACE_COMPONENT",

      targetRef: group.refs.join(","),

      ruleKey:
        group.index === null
          ? "SUPPLY_REGULATOR"
          : "SUPPLY_PASSIVE_GROUP",

      precondition: {
        sourceLcsc: group.source,
        refs: group.refs,
      },

      payload: JSON.parse(JSON.stringify({
        group: group.key,

        sourceLcsc: group.source,
        targetLcsc: group.target,

        replacements: ops,

        pcbScope:
          "IMPORT_CHANGES_AND_REROUTE_ALL_COPPER",

        preserveAllComponentPoses: true,
      })) as Json,

      rationale:
        `${group.refs.join(",")} ` +
        `${group.source} → ${group.target}`,

      addressesViolationIds: [
        group.index === null
          ? "SUPPLY_REGULATOR"
          : "SUPPLY_ORDER_COST",
      ],

      reversible: true,
      executable: Boolean(target),

      writes: group.refs.flatMap(
        (ref) => [
          "sch.component:" + ref,
          "pcb.component:" + ref,
        ]
      ),
    };
  });
}

function issueSupplyPlan(
  source: ObservedSupplyBoard,
  treeSha256: string,
  snapshot: Json,
  input: SupplyInput,
  catalog: ProductCatalog,
  whole: WholeOrderPlan,
  actualStock: Record<string, number>,
  selection: readonly string[] | null,
  envelope: LoadEnvelope
): EngineeringPlan {
  const constraints = JSON.parse(JSON.stringify({
    schema: "supply-constraints-v1",

    catalogDigest: catalog.digest,

    quoteOrigin: catalog.pricing.origin,

    batch: input.batchSizeBoards,

    actualStock,

    allowedGroups: input.allowedGroups,
    solverStock: input.stock,

    selection,

    envelope,

    cost: whole.cost,
    decision: whole.decision,

    replacements: whole.replacements,
  })) as Json;

  const binding = createBinding(
    "migrate",
    treeSha256,
    snapshot,
    constraints,
    "whole-order-product-v1"
  );

  return issuePlan(
    binding,
    whole.decision === "MIGRATE"
      ? draftsFor(source, whole, catalog)
      : []
  );
}

export function planControlledMigration(
  source: ObservedSupplyBoard,
  treeSha256: string,
  semanticSnapshot: Json,
  catalog: ProductCatalog,
  request: SupplyRequest
): SupplyPlanningResult {
  validateBatchSize(request.batchSizeBoards);

  const envelope = validateLoadEnvelope(
    request.envelope,
    treeSha256
  );

  const stockouts = normalizeOutOfStock(
    request.outOfStock
  );

  const knownSku = new Set([
    ...Object.values(source.components),
    ...catalog.supply.parts.map((p) => p.lcsc),
  ]);

  for (const sku of stockouts) {
    assert(
      knownSku.has(sku),
      "UNKNOWN_STOCKOUT_SKU:" + sku
    );
  }

  const actualStock = Object.fromEntries(
    stockouts.map((id) => [id, 0])
  );

  const input: SupplyInput = {
    batchSizeBoards: request.batchSizeBoards,

    stock: { ...actualStock },

    allowedGroups:
      catalog.pricing.groups.map((_, i) => i),

    vinMinMv: envelope.vinMinMv,
    vinMaxMv: envelope.vinMaxMv,

    continuousMa: envelope.continuousMa,
    peakMa: envelope.peakMa,

    ambientC: envelope.ambientC,

    outputRangeMv: [...envelope.outputRangeMv],

    loadAbsoluteMaximumMv:
      envelope.loadAbsoluteMaximumMv,

    crossPackageRequired:
      stockouts.includes(source.components.U1!),

    enableRequirement: {
      mode: "always_on",
    },

    allowPartialEco: false,

    quoteOrigin: catalog.pricing.origin,
  };

  const original = planWholeOrder(source, input);

  const basePlan = issueSupplyPlan(
    source,
    treeSha256,
    semanticSnapshot,
    input,
    catalog,
    original,
    actualStock,
    null,
    envelope
  );

  const defaultResult: SupplyPlanningResult = {
    basePlan,
    plan: basePlan,
    wholeOrder: original,
    status: original.decision,

    requiresReconfirmation: false,

    requestedOpIds: basePlan.operations.map(
      (o) => o.opId
    ),

    actualStockOverrides: actualStock,

    solverExcludedSku: [],

    quoteOrigin: input.quoteOrigin,
    quoteIsLive: false,

    rejectionReason: original.refusalReason,
  };

  if (request.selectedOpIds === undefined) {
    return defaultResult;
  }

  const selectedIds = [...request.selectedOpIds].sort();

  assert(
    selectedIds.length > 0 &&
      new Set(selectedIds).size === selectedIds.length,
    "INVALID_MIGRATION_SELECTION"
  );

  const selected = selectedIds.map((id) => {
    const op = basePlan.operations.find(
      (item) => item.opId === id
    );

    assert(
      op && op.executable,
      "UNKNOWN_OR_UNAVAILABLE_MIGRATION_OPERATION:" +
        id
    );

    return op;
  });

  if (selected.length === basePlan.operations.length) {
    return defaultResult;
  }

  const groups = groupsFor(
    source,
    original,
    catalog
  );

  const allowedGroups: number[] = [];

  let selectedLdo: string | null = null;

  const expectedReplacements: Record<string, string> =
    Object.create(null) as Record<string, string>;

  const excluded = new Set<string>();

  for (const op of selected) {
    const group = groups.find(
      (g) => g.refs.join(",") === op.targetRef
    );

    assert(group, "MIGRATION_GROUP_MISSING");

    if (group.index === null) {
      selectedLdo = group.target;
    } else {
      allowedGroups.push(group.index);
    }

    for (const ref of group.refs) {
      expectedReplacements[ref] = group.target;
    }
  }

  // 求解器排除域与用户实际库存分离。
  // 未选择稳压器换料时只允许保留现有稳压器。
  const requiredLdo =
    selectedLdo ?? source.components.U1!;

  for (const p of catalog.supply.parts) {
    if (
      p.role === "ldo" &&
      p.lcsc !== requiredLdo
    ) {
      excluded.add(p.lcsc);
    }
  }

  const solverStock = {
    ...actualStock,

    ...Object.fromEntries(
      [...excluded].map((id) => [id, 0])
    ),
  };

  const restricted: SupplyInput = {
    ...input,

    stock: solverStock,

    allowedGroups: allowedGroups.sort(
      (a, b) => a - b
    ),

    crossPackageRequired:
      selectedLdo !== null ||
      input.crossPackageRequired,
  };

  const recomputed = planWholeOrder(
    source,
    restricted
  );

  const actualEntries = Object.entries(
    recomputed.replacements
  ).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  );

  const wantedEntries = Object.entries(
    expectedReplacements
  ).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  );

  const exact =
    recomputed.decision === "MIGRATE" &&
    JSON.stringify(actualEntries) ===
      JSON.stringify(wantedEntries);

  if (!exact) {
    const rejected = issuePlan(
      createBinding(
        "migrate",
        treeSha256,
        semanticSnapshot,

        JSON.parse(JSON.stringify({
          base: basePlan.planSha256,
          selection: selectedIds,
          refusal: recomputed.refusalReason,
          result: recomputed.replacements,
        })) as Json,

        "whole-order-product-v1"
      ),
      []
    );

    return {
      ...defaultResult,

      status: "SELECTION_INFEASIBLE",

      plan: rejected,
      wholeOrder: recomputed,

      requiresReconfirmation: true,
      requestedOpIds: selectedIds,

      solverExcludedSku: [...excluded].sort(),

      rejectionReason:
        recomputed.refusalReason ??
        "SELECTED_SET_NOT_EXACTLY_REALIZABLE",
    };
  }

  assert(recomputed.cost, "RECOMPUTED_COST_MISSING");

  const q = request.batchSizeBoards;

  const finalBom = {
    ...source.components,
    ...recomputed.replacements,
  };

  const expectedQuantities =
    new Map<string, number>();

  for (const id of Object.values(finalBom)) {
    expectedQuantities.set(
      id,
      (expectedQuantities.get(id) ?? 0) + q
    );
  }

  assert.deepEqual(
    recomputed.cost.quantities,
    Object.fromEntries(expectedQuantities),
    "RECOMPUTED_BOM_QUANTITY_MISMATCH"
  );

  for (const [id, quantity] of expectedQuantities) {
    const available =
      Object.hasOwn(actualStock, id)
        ? actualStock[id]!
        : catalog.pricing.defaultStock;

    assert(
      quantity <= available,
      "RECOMPUTED_ACTUAL_STOCK_INSUFFICIENT:" +
        id
    );
  }

  const plan = issueSupplyPlan(
    source,
    treeSha256,
    semanticSnapshot,
    restricted,
    catalog,
    recomputed,
    actualStock,
    selectedIds,
    envelope
  );

  assert.deepEqual(
    plan.operations.map((op) => op.opId).sort(),
    selectedIds,
    "RECOMPUTED_OPERATION_IDENTITY_CHANGED"
  );

  assert.notEqual(
    plan.planSha256,
    basePlan.planSha256,
    "MIGRATION_RECONFIRMATION_HASH_NOT_CHANGED"
  );

  return {
    ...defaultResult,

    plan,
    wholeOrder: recomputed,

    status: "MIGRATE",

    requiresReconfirmation: true,
    requestedOpIds: selectedIds,

    solverExcludedSku: [...excluded].sort(),

    rejectionReason: null,
  };
}

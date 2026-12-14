import assert from "node:assert/strict";

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  checkedRegular,
  type ScopedLcedaAdapter,
  type SessionScope,
} from "../../project-workspace/src/index.ts";

import {
  COMPLETION_ECO_HELPERS_JS,
  ECO_INVOKE_TIMEOUT_MS,
} from "../../../packages/circuit-synthesis/src/completion-eco.ts";

import {
  verifyStrictNativePcb,
  type NativePcbCheck,
} from "../../../packages/jlc-adapter/src/index.ts";

import {
  buildEco,
} from "../../../benchmarks/stress-3c/src/eco.ts";

import {
  observe,
  type Board,
} from "../../../benchmarks/stress-3c/src/observe.ts";

import type {
  Live,
} from "../../../benchmarks/stress-3c/src/live.ts";

import type {
  Change,
} from "../../../benchmarks/stress-3c/src/diagnose.ts";

import type {
  ProductEvaluation,
} from "./planning.ts";

import type {
  SelectionDecision,
} from "./plan.ts";

import type {
  ProductCatalog,
} from "./catalog.ts";

import type {
  SupplyPlanningResult,
} from "./supply.ts";

const EDITOR = readFileSync(
  checkedRegular(
    fileURLToPath(
      new URL(
        "../../../benchmarks/stress-3c/src/editor.js",
        import.meta.url
      )
    )
  ),
  "utf8"
);

const COMMON = `
function waitMs(ms) {
  return new Promise(r =>
    eda.sys_Timer.setTimeoutTimer(
      'vb-p02-write-' + Math.random(),
      ms,
      r
    )
  );
}

${COMPLETION_ECO_HELPERS_JS}

function demand(value, code) {
  if (!value) throw new Error(code);
}

async function activatePcb(uuid) {
  const tab =
    await eda.dmt_EditorControl.openDocument(uuid);

  demand(tab, 'PCB_ACTIVATION_FAILED');

  await eda.dmt_EditorControl.waitForDocumentReady(
    tab,
    30000
  );

  await waitMs(1200);
}

async function assertDocuments(a) {
  await eda.dmt_Project.waitForReady();

  const p =
    await eda.dmt_Project.getCurrentProjectInfo();

  const pages =
    await eda.dmt_Schematic.getAllSchematicPagesInfo();

  const pcbs =
    await eda.dmt_Pcb.getAllPcbsInfo();

  demand(
    p?.uuid === a.projectUuid &&
    pages?.length === 1 &&
    pcbs?.length === 1 &&
    pages[0].uuid === a.pageUuid &&
    pcbs[0].uuid === a.pcbUuid,
    'WRITER_DOCUMENT_IDENTITY_CHANGED'
  );
}
`;

const WIDTH_EDIT = COMMON + `
const input = __CLI__.args;

await assertDocuments(input);

await activatePcb(input.pcbUuid);

const before = await readStableNative();

demand(
  before.passed,
  'WIDTH_BASELINE_NATIVE_NOT_CLEAN'
);

const seen = new Set();

for (const operation of input.operations) {
  demand(
    operation.kind === 'UPDATE_TRACE_WIDTH' &&
    operation.targetMil === 10 &&
    Array.isArray(operation.segments) &&
    operation.segments.length > 0,
    'WIDTH_COMMAND_INVALID'
  );

  for (const old of operation.segments) {
    demand(
      !seen.has(old.id),
      'DUPLICATE_WIDTH_TARGET'
    );

    seen.add(old.id);

    const item = await eda.pcb_PrimitiveLine.get(
      old.id
    );

    demand(item, 'WIDTH_TARGET_MISSING:' + old.id);

    demand(
      typeof item.getState_PrimitiveLock ===
        'function' &&
      item.getState_PrimitiveLock() === false,
      'WIDTH_TARGET_LOCKED:' + old.id
    );

    const actual = readEcoLine(item);

    demand(
      actual.id === old.id &&
      actual.net === operation.net &&
      actual.layer === old.layer &&
      actual.width === old.width &&
      actual.x1 === old.startX &&
      actual.y1 === old.startY &&
      actual.x2 === old.endX &&
      actual.y2 === old.endY &&
      actual.width + WIDTH_EPS_MIL <
        operation.targetMil,
      'STALE_WIDTH_TARGET:' + old.id
    );
  }
}

const executed = [];

for (const operation of input.operations) {
  const edits = [];

  for (const old of operation.segments) {
    const current =
      await eda.pcb_PrimitiveLine.get(old.id);

    demand(
      current &&
      current.getState_PrimitiveLock() === false,
      'WIDTH_TARGET_LOCK_CHANGED:' + old.id
    );

    const line = readEcoLine(current);

    demand(
      line.net === operation.net &&
      line.width === old.width &&
      line.layer === old.layer &&
      line.x1 === old.startX &&
      line.y1 === old.startY &&
      line.x2 === old.endX &&
      line.y2 === old.endY,
      'WIDTH_TARGET_CHANGED:' + old.id
    );

    const widened = await tryWidenOne(
      line,
      operation.targetMil
    );

    demand(
      widened === true,
      'WIDTH_DRC_REJECTED:' + old.id
    );

    const actual = await verifyWidth(
      line,
      operation.targetMil
    );

    edits.push({
      id: line.id,
      net: line.net,

      beforeMil: line.width,
      afterMil: actual.width,
    });
  }

  executed.push({
    opId: operation.opId,
    edits,
  });
}

const native = await readStableNative();

demand(native.passed, 'WIDTH_FINAL_NATIVE_FAILED');

const saved = await eda.pcb_Document.save();

demand(saved === true, 'WIDTH_SAVE_REJECTED');

await ensureProjectPersistReady(input.projectUuid);

await waitMs(1200);

const persisted = await readStableNative();

demand(
  persisted.passed,
  'WIDTH_PERSISTED_NATIVE_FAILED'
);

await assertDocuments(input);

return {
  native: persisted,
  executed,
};
`;

export interface WidthWriteReceipt {
  kind: "repair";

  native: NativePcbCheck;

  executed: Array<{
    opId: string;

    edits: Array<{
      id: string;
      net: string;

      beforeMil: number;
      afterMil: number;
    }>;
  }>;
}

export interface MigrationWriteReceipt {
  kind: "migrate";

  native: NativePcbCheck;

  expectedSku: Record<string, string>;
  expectedNets: Record<string, string>;

  expectedPoses: Board["poses"];

  changedRefs: string[];

  executedOpIds: string[];

  routingScope:
    "IMPORT_CHANGES_AND_REROUTE_ALL_COPPER";
}

export type ProductWriteReceipt =
  | WidthWriteReceipt
  | MigrationWriteReceipt;

async function invoke<T>(
  adapter: ScopedLcedaAdapter,
  scope: SessionScope,

  script: string,
  args: Record<string, unknown>,

  timeoutMs: number
): Promise<T> {
  await scope.assertLive();

  const response = await adapter.invokeCode<T>(
    scope.sid,
    script,

    {
      args,
      timeoutMs,

      // 写入调用严禁自动整段重放。
      maxColdStartRetries: 0,
    }
  );

  if (!response.ok) {
    throw new Error(
      response.error.code +
      ":" +
      response.error.message
    );
  }

  assert(
    response.value !== undefined &&
    response.value !== null,
    "NATIVE_WRITER_EMPTY_RESPONSE"
  );

  return response.value;
}

export async function writeSelectedWidths(
  adapter: ScopedLcedaAdapter,

  scope: SessionScope,

  before: ProductEvaluation,

  decision: SelectionDecision
): Promise<WidthWriteReceipt> {
  assert(
    decision.authorizedToWrite &&
      !decision.dryRun,
    "WIDTH_WRITE_NOT_AUTHORIZED"
  );

  const operations =
    decision.selectedOperations.map((op) => {
      const finding =
        before.analysis.railWidthFindings.find(
          (f) => f.net === op.targetRef
        );

      assert(
        finding &&
          !finding.locked &&
          finding.minimumMil === 10 &&
          finding.segments.length > 0,
        "WIDTH_FINDING_NOT_VERIFIED"
      );

      const payload = op.payload as {
        netName: string;
        segmentIds: string[];
        newWidthMil: number;
      };

      assert(
        op.kind === "UPDATE_TRACE_WIDTH" &&
          op.ruleKey ===
            "PRODUCT_RAIL_MINIMUM_10MIL" &&
          payload.netName === finding.net &&
          payload.newWidthMil === 10,
        "WIDTH_OPERATION_NOT_QUALIFIED"
      );

      assert.deepEqual(
        payload.segmentIds,
        finding.segments
          .map((s) => s.id)
          .sort(),
        "WIDTH_TARGET_SET_CHANGED"
      );

      return {
        opId: op.opId,
        kind: op.kind,

        net: finding.net,
        targetMil: 10,

        segments: finding.segments,
      };
    });

  assert(operations.length > 0);

  const response = await invoke<
    Omit<WidthWriteReceipt, "kind">
  >(
    adapter,
    scope,
    WIDTH_EDIT,

    {
      projectUuid: before.raw.projectUuid,

      pageUuid: before.raw.pages[0]!.uuid,
      pcbUuid: before.raw.pcbs[0]!.uuid,

      operations,
    },

    ECO_INVOKE_TIMEOUT_MS
  );

  assert(
    verifyStrictNativePcb(response.native),
    "WIDTH_NATIVE_RECEIPT_REJECTED"
  );

  assert.deepEqual(
    response.executed.map((x) => x.opId).sort(),
    [...decision.selectedOpIds].sort(),
    "WIDTH_OPERATION_RECEIPT_MISMATCH"
  );

  for (const executed of response.executed) {
    const request = operations.find(
      (o) => o.opId === executed.opId
    );

    assert(request);

    assert.deepEqual(
      executed.edits.map((e) => e.id).sort(),

      request.segments.map((s) => s.id).sort(),

      "WIDTH_SEGMENT_RECEIPT_MISMATCH"
    );

    for (const edit of executed.edits) {
      assert(
        edit.net === request.net &&
          Number.isFinite(edit.afterMil) &&
          Math.abs(
            edit.afterMil - request.targetMil
          ) <= 0.0001,
        "WIDTH_RECEIPT_GEOMETRY_INVALID"
      );
    }
  }

  return {
    kind: "repair",
    ...response,
  };
}

export async function readSurgicalBoard(
  adapter: ScopedLcedaAdapter,
  scope: SessionScope
): Promise<Board> {
  const live = await invoke<Live>(
    adapter,
    scope,

    COMPLETION_ECO_HELPERS_JS +
      "\n" +
      EDITOR +
      "\nreturn await scan();",

    {},
    240_000
  );

  assert.equal(
    live.schDrc.length,
    0,
    "SURGICAL_STRICT_SCH_FAILED"
  );

  return observe(live);
}

export function compileMigrationChanges(
  before: Board,
  migration: SupplyPlanningResult,
  decision: SelectionDecision,
  catalog: ProductCatalog
): Change[] {
  assert(
    decision.authorizedToWrite &&
      !decision.dryRun &&
      migration.status === "MIGRATE" &&
      migration.plan.planSha256 ===
        decision.planSha256,
    "MIGRATION_NOT_AUTHORIZED"
  );

  const whole = migration.wholeOrder;

  const approvedRefs = new Set<string>();

  for (const operation of decision.selectedOperations) {
    assert.equal(
      operation.kind,
      "REPLACE_COMPONENT"
    );

    const payload = operation.payload as {
      replacements: Array<{
        ref: string;
        oldLcsc: string;
        newLcsc: string;
      }>;
    };

    assert(
      Array.isArray(payload.replacements) &&
        payload.replacements.length > 0,
      "MIGRATION_PAYLOAD_EMPTY"
    );

    const refs = payload.replacements.map(
      (r) => r.ref
    ).sort();

    assert.equal(
      refs.join(","),
      operation.targetRef,
      "MIGRATION_TARGET_REF_MISMATCH"
    );

    for (const item of payload.replacements) {
      assert(
        !approvedRefs.has(item.ref) &&
          before.sku[item.ref] ===
            item.oldLcsc &&
          whole.replacements[item.ref] ===
            item.newLcsc,
        "MIGRATION_APPROVAL_MISMATCH:" + item.ref
      );

      approvedRefs.add(item.ref);
    }
  }

  assert.deepEqual(
    [...approvedRefs].sort(),
    Object.keys(whole.replacements).sort(),
    "MIGRATION_NOT_WHOLE_AUTHORIZED_ORDER"
  );

  const changes: Change[] = [];

  for (const operation of whole.ecoPlan) {
    const ref = operation.targetRef;
    const sku = whole.replacements[ref];

    assert(
      sku &&
      approvedRefs.has(ref) &&
      operation.kind === "REPLACE_COMPONENT",
      "UNEXPECTED_MIGRATION_OPERATION"
    );

    const device = catalog.devices.get(sku);

    assert(
      device &&
        operation.payload.oldLcsc ===
          before.sku[ref] &&
        operation.payload.newLcsc === sku &&
        operation.payload.deviceUuid ===
          device.systemDeviceUuid &&
        operation.payload.footprintUuid ===
          device.systemFootprintUuid &&
        operation.payload.newMpn ===
          device.mpn,
      "MIGRATION_DEVICE_BINDING_CHANGED:" + ref
    );

    const bindings: Record<string, string> = {};

    const pins = operation.payload.pinBindings as Array<{
      pinNumber: string;
      disposition: string;
      targetNet?: string;
      sourcePinNumber?: string;
    }>;

    assert(
      Array.isArray(pins) &&
        pins.length > 0,
      "MIGRATION_PIN_BINDINGS_MISSING"
    );

    for (const pin of pins) {
      const k = pin.pinNumber;

      assert(
        typeof k === "string" &&
          /^[1-9]\d*$/.test(k) &&
          !Object.hasOwn(bindings, k),
        "MIGRATION_PIN_IDENTIFIER_INVALID"
      );

      if (pin.disposition === "PRESERVE_PIN") {
        assert(
          ref !== "U1" &&
            pin.sourcePinNumber === k,
          "PASSIVE_REMAP_PROHIBITED"
        );

        const sourceNet = before.nets[
          ref + "." + k
        ];

        assert(
          sourceNet,
          "PASSIVE_SOURCE_PIN_UNCONNECTED"
        );

        bindings[k] = sourceNet;
      } else if (pin.disposition === "CONNECT_NET") {
        assert(
          ref === "U1" &&
            typeof pin.targetNet === "string" &&
            pin.targetNet.length > 0,
          "UNAUTHORIZED_NET_REMAP"
        );

        bindings[k] = pin.targetNet;
      } else {
        assert(
          pin.disposition === "NO_CONNECT" &&
            ref === "U1" &&
            sku === "C404027" &&
            k === "4",
          "UNAUTHORIZED_NC"
        );

        bindings[k] = "";
      }
    }

    if (ref === "U1") {
      assert(
        [
          "C5446",
          "C39051",
          "C404027",
        ].includes(sku),
        "UNSUPPORTED_REGULATOR_PACKAGE"
      );

      assert.deepEqual(
        bindings,

        sku === "C404027"
          ? {
              "1": "VBUS",
              "2": "GND",
              "3": "VBUS",
              "4": "",
              "5": "3V3",
            }
          : {
              "1": "GND",
              "2": "3V3",
              "3": "VBUS",
            },

        "LDO_MAPPING_REJECTED"
      );
    }

    changes.push({
      kind: "REPLACE",
      target: ref,
      lcsc: sku,
      bindings,
    });
  }

  assert.equal(
    changes.length,
    approvedRefs.size
  );

  assert.equal(
    new Set(
      changes.map((c) => c.target)
    ).size,
    changes.length
  );

  return changes;
}

export async function writeSelectedMigration(
  adapter: ScopedLcedaAdapter,
  scope: SessionScope,

  evaluation: ProductEvaluation,
  migration: SupplyPlanningResult,

  decision: SelectionDecision,
  catalog: ProductCatalog
): Promise<MigrationWriteReceipt> {
  const before = await readSurgicalBoard(
    adapter,
    scope
  );

  const expectedInitialSku = Object.fromEntries(
    evaluation.inspection.bindings.map(
      (b) => [b.ref, b.lcsc]
    )
  );

  const expectedInitialNets = Object.fromEntries(
    evaluation.inspection.bindings.flatMap(
      (b) =>
        Object.entries(b.nets).map(
          ([n, value]) => [
            b.ref + "." + n,
            value,
          ]
        )
    )
  );

  assert.deepEqual(
    before.sku,
    expectedInitialSku,
    "SURGICAL_SOURCE_SKU_MISMATCH"
  );

  assert.deepEqual(
    before.nets,
    expectedInitialNets,
    "SURGICAL_SOURCE_NET_MISMATCH"
  );

  const changes = compileMigrationChanges(
    before,
    migration,
    decision,
    catalog
  );

  const expected = buildEco(
    before,
    changes,
    false,
    3000,
    10
  );

  assert.equal(
    expected.request.renames.length,
    0,
    "MIGRATION_UNEXPECTED_NET_RENAME"
  );

  assert.equal(
    expected.request.parts.length,
    changes.length,
    "MIGRATION_PART_REQUEST_COUNT"
  );

  scope.checkSource("BEFORE_NATIVE_MIGRATION");

  const native = await invoke<NativePcbCheck>(
    adapter,
    scope,

    COMPLETION_ECO_HELPERS_JS +
      "\n" +
      EDITOR +
      "\nreturn await apply(__CLI__.args);",

    expected.request,

    ECO_INVOKE_TIMEOUT_MS
  );

  assert(
    verifyStrictNativePcb(native),
    "MIGRATION_NATIVE_DRC_FAILED"
  );

  const after = await readSurgicalBoard(
    adapter,
    scope
  );

  assert.deepEqual(
    after.sku,
    expected.sku,
    "MIGRATION_WRITER_SKU_MISMATCH"
  );

  assert.deepEqual(
    after.nets,
    expected.nets,
    "MIGRATION_WRITER_NET_MISMATCH"
  );

  const changedRefs = Object.keys(
    before.sku
  ).filter(
    (ref) => before.sku[ref] !== after.sku[ref]
  ).sort();

  assert.deepEqual(
    changedRefs,
    changes.map((c) => c.target).sort(),
    "MIGRATION_WRITER_CHANGED_UNAUTHORIZED_PART"
  );

  const executedOpIds: string[] = [];

  for (const op of decision.selectedOperations) {
    const refs = op.targetRef.split(",");

    assert(
      refs.every(
        (ref) =>
          changedRefs.includes(ref) &&
          after.sku[ref] ===
            migration.wholeOrder.replacements[ref]
      ),
      "MIGRATION_GROUP_INCOMPLETE:" + op.opId
    );

    executedOpIds.push(op.opId);
  }

  return {
    kind: "migrate",
    native,

    expectedSku: expected.sku,
    expectedNets: expected.nets,

    expectedPoses: expected.poses,

    changedRefs,
    executedOpIds,

    routingScope:
      "IMPORT_CHANGES_AND_REROUTE_ALL_COPPER",
  };
}

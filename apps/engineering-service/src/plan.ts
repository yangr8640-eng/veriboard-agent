import assert from "node:assert/strict";

import { createHash } from "node:crypto";

import type {
  EcoActionKind,
} from "../../../packages/contract-ir/src/index.ts";

import {
  isIssuedSupport,
  type MutationAction,
  type SupportReport,
} from "./support.ts";

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

function textOrder(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function canonicalJson(value: unknown): string {
  const seen = new Set<object>();

  function encode(input: unknown, depth: number): string {
    assert(depth <= 128, "CANONICAL_JSON_DEPTH");

    if (input === null) return "null";

    if (typeof input === "string") {
      return JSON.stringify(input);
    }

    if (typeof input === "boolean") {
      return input ? "true" : "false";
    }

    if (typeof input === "number") {
      assert(
        Number.isFinite(input) &&
          (!Number.isInteger(input) ||
            Number.isSafeInteger(input)),
        "NON_CANONICAL_NUMBER"
      );

      return JSON.stringify(input);
    }

    assert(
      typeof input === "object",
      "NON_JSON_VALUE"
    );

    assert(!seen.has(input), "CYCLIC_JSON");

    seen.add(input);

    try {
      assert.equal(
        Object.getOwnPropertySymbols(input).length,
        0,
        "SYMBOL_PROPERTIES_REJECTED"
      );

      if (Array.isArray(input)) {
        assert(
          Object.keys(input).length === input.length,
          "SPARSE_OR_EXTENDED_ARRAY"
        );

        const values: string[] = [];

        for (let i = 0; i < input.length; i++) {
          const descriptor =
            Object.getOwnPropertyDescriptor(input, i);

          assert(
            descriptor &&
              descriptor.enumerable &&
              "value" in descriptor,
            "ARRAY_ACCESSOR_REJECTED"
          );

          values.push(
            encode(descriptor.value, depth + 1)
          );
        }

        return "[" + values.join(",") + "]";
      }

      const proto = Object.getPrototypeOf(input);

      assert(
        proto === Object.prototype || proto === null,
        "NON_PLAIN_JSON_OBJECT"
      );

      const keys = Object.getOwnPropertyNames(input)
        .sort(textOrder);

      const items: string[] = [];

      for (const key of keys) {
        const descriptor =
          Object.getOwnPropertyDescriptor(input, key);

        assert(
          descriptor &&
            descriptor.enumerable &&
            "value" in descriptor,
          "JSON_ACCESSOR_REJECTED"
        );

        items.push(
          JSON.stringify(key) +
            ":" +
            encode(descriptor.value, depth + 1)
        );
      }

      return "{" + items.join(",") + "}";
    } finally {
      seen.delete(input);
    }
  }

  return encode(value, 0);
}

export function contentHash(value: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}

function freezeDeep<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) {
      freezeDeep(item);
    }

    Object.freeze(value);
  }

  return value;
}

function checkedText(value: string, code: string): string {
  assert(
    typeof value === "string" &&
      value.trim().length > 0 &&
      value === value.trim() &&
      !/[\u0000-\u001f]/.test(value) &&
      value.length <= 512,
    code
  );

  return value;
}

function uniqueStrings(
  values: readonly string[],
  code: string
): string[] {
  assert(Array.isArray(values), code);

  const result = values.map((v) => checkedText(v, code));

  assert.equal(
    new Set(result).size,
    result.length,
    code
  );

  return result.sort(textOrder);
}

export interface PlanBinding {
  action: MutationAction;

  sourceTreeSha256: string;
  semanticSha256: string;
  constraintsSha256: string;

  policyVersion: string;
}

export function createBinding(
  action: MutationAction,
  sourceTreeSha256: string,
  observedSemanticSnapshot: Json,
  constraints: Json,
  policyVersion: string
): PlanBinding {
  assert(
    action === "repair" || action === "migrate",
    "INVALID_PLAN_ACTION"
  );

  assert(
    /^[a-f0-9]{64}$/.test(sourceTreeSha256),
    "INVALID_SOURCE_TREE_SHA256"
  );

  checkedText(policyVersion, "INVALID_POLICY_VERSION");

  return Object.freeze({
    action,
    sourceTreeSha256,
    semanticSha256: contentHash(
      ["observed-semantic-v1", observedSemanticSnapshot]
    ),
    constraintsSha256: contentHash(
      ["engineering-constraints-v1", constraints]
    ),
    policyVersion,
  });
}

export interface OperationDraft {
  // 供本次计划内部建立依赖，不作为内容身份。
  key: string;

  kind: EcoActionKind;
  targetRef: string;

  ruleKey: string;

  precondition: Json;
  payload: Json;

  rationale: string;
  addressesViolationIds: string[];

  reversible: boolean;

  // 只有受认可的确定性执行器可以设为 true。
  executable: boolean;

  // 受控写集合，例如 pcb.pose:C2、sch.pin:U4.5。
  writes: string[];

  requires?: string[];
  conflicts?: string[];

  // 同一原子组不允许拆开执行。
  atomicGroup?: string;
}

export interface PlannedOperation {
  opId: string;
  kind: EcoActionKind;
  targetRef: string;
  ruleKey: string;

  precondition: Json;
  payload: Json;

  rationale: string;
  addressesViolationIds: string[];

  reversible: boolean;
  executable: boolean;

  writes: string[];
  requires: string[];
  conflicts: string[];
  atomicGroup: string | null;
}

export interface EngineeringPlan {
  schemaVersion: "engineering-plan-v1";
  binding: PlanBinding;
  operations: PlannedOperation[];
  planSha256: string;
}

const issuedPlans = new WeakSet<EngineeringPlan>();

const KINDS: readonly EcoActionKind[] = [
  "ADD_COMPONENT",
  "REPLACE_COMPONENT",
  "REMOVE_COMPONENT",
  "REWIRE_NET",
  "MOVE_PCB_COMPONENT",
  "REROUTE_NET",
  "UPDATE_TRACE_WIDTH",
  "UPDATE_ATTR",
];

function operationId(
  binding: PlanBinding,
  draft: OperationDraft
): string {
  return "op_" + contentHash({
    domain: "veriboard-eco-op-v1",
    action: binding.action,
    policyVersion: binding.policyVersion,
    ruleKey: draft.ruleKey,
    kind: draft.kind,
    targetRef: draft.targetRef,
    precondition: draft.precondition,
    payload: draft.payload,
  });
}

function assertBinding(binding: PlanBinding): void {
  assert(
    binding.action === "repair" ||
      binding.action === "migrate",
    "INVALID_PLAN_ACTION"
  );

  for (const h of [
    binding.sourceTreeSha256,
    binding.semanticSha256,
    binding.constraintsSha256,
  ]) {
    assert(
      typeof h === "string" &&
        /^[a-f0-9]{64}$/.test(h),
      "INVALID_PLAN_BINDING_HASH"
    );
  }

  checkedText(binding.policyVersion, "INVALID_POLICY_VERSION");
}

function calculatePlanHash(
  binding: PlanBinding,
  operations: readonly PlannedOperation[]
): string {
  return contentHash({
    domain: "veriboard-plan-v1",
    binding,

    operations: operations.map((op) => ({
      opId: op.opId,
      reversible: op.reversible,
      executable: op.executable,
      writes: op.writes,
      requires: op.requires,
      conflicts: op.conflicts,
      atomicGroup: op.atomicGroup,
    })),
  });
}

export function issuePlan(
  inputBinding: PlanBinding,
  drafts: readonly OperationDraft[]
): EngineeringPlan {
  assertBinding(inputBinding);

  assert(
    Array.isArray(drafts) && drafts.length <= 10_000,
    "INVALID_PLAN_SIZE"
  );

  const binding = structuredClone(inputBinding);

  const byKey = new Map<string, string>();
  const ids = new Set<string>();

  for (const d of drafts) {
    checkedText(d.key, "INVALID_OPERATION_KEY");
    checkedText(d.targetRef, "INVALID_OPERATION_TARGET");
    checkedText(d.ruleKey, "INVALID_RULE_KEY");

    assert(KINDS.includes(d.kind), "INVALID_ECO_KIND");

    assert(
      typeof d.reversible === "boolean" &&
        typeof d.executable === "boolean",
      "INVALID_OPERATION_AUTHORIZATION"
    );

    assert(
      typeof d.rationale === "string" &&
        d.rationale.trim().length > 0,
      "MISSING_OPERATION_RATIONALE"
    );

    const id = operationId(binding, d);

    assert(!byKey.has(d.key), "DUPLICATE_OPERATION_KEY");
    assert(!ids.has(id), "DUPLICATE_OPERATION_SEMANTICS");

    byKey.set(d.key, id);
    ids.add(id);
  }

  function dependencies(
    owner: string,
    keys: readonly string[]
  ): string[] {
    return uniqueStrings(keys, "DUPLICATE_DEPENDENCY")
      .map((key) => {
        const id = byKey.get(key);

        assert(id, "UNKNOWN_OPERATION_DEPENDENCY:" + key);

        assert.notEqual(
          id,
          owner,
          "SELF_OPERATION_DEPENDENCY"
        );

        return id;
      })
      .sort(textOrder);
  }

  const operations: PlannedOperation[] = drafts.map((d) => {
    const id = byKey.get(d.key)!;

    const writes = uniqueStrings(
      d.writes,
      "INVALID_WRITE_SET"
    );

    assert(writes.length > 0, "EMPTY_WRITE_SET");

    const requires = dependencies(id, d.requires ?? []);
    const conflicts = dependencies(id, d.conflicts ?? []);

    assert(
      !requires.some((r) => conflicts.includes(r)),
      "CONTRADICTORY_OPERATION_DEPENDENCY"
    );

    return {
      opId: id,
      kind: d.kind,
      targetRef: d.targetRef,
      ruleKey: d.ruleKey,
      precondition: structuredClone(d.precondition),
      payload: structuredClone(d.payload),
      rationale: d.rationale,

      addressesViolationIds: uniqueStrings(
        d.addressesViolationIds,
        "INVALID_VIOLATION_REFERENCES"
      ),

      reversible: d.reversible,
      executable: d.executable,
      writes,
      requires,
      conflicts,

      atomicGroup: d.atomicGroup === undefined
        ? null
        : checkedText(d.atomicGroup, "INVALID_ATOMIC_GROUP"),
    };
  }).sort((a, b) => textOrder(a.opId, b.opId));

  const byId = new Map(
    operations.map((op) => [op.opId, op])
  );

  // Kahn 拓扑检查，拒绝循环依赖。
  const indegree = new Map<string, number>();

  const downstream = new Map<string, string[]>();

  for (const op of operations) {
    indegree.set(op.opId, op.requires.length);

    for (const dependency of op.requires) {
      assert(byId.has(dependency));

      const list = downstream.get(dependency) ?? [];
      list.push(op.opId);
      downstream.set(dependency, list);
    }
  }

  const ready = operations
    .filter((op) => op.requires.length === 0)
    .map((op) => op.opId);

  let visited = 0;

  while (ready.length) {
    const id = ready.pop()!;

    visited++;

    for (const next of downstream.get(id) ?? []) {
      const count = indegree.get(next)! - 1;

      indegree.set(next, count);

      if (count === 0) ready.push(next);
    }
  }

  assert.equal(
    visited,
    operations.length,
    "CYCLIC_OPERATION_DEPENDENCY"
  );

  const plan: EngineeringPlan = {
    schemaVersion: "engineering-plan-v1",
    binding,
    operations,
    planSha256: calculatePlanHash(binding, operations),
  };

  freezeDeep(plan);
  issuedPlans.add(plan);

  return plan;
}

export interface SelectionRequest {
  dryRun?: boolean;
  selectedOpIds?: readonly string[];

  // 应用时必须提供先前由服务生成的计划指纹。
  expectedPlanSha256?: string;
}

export interface SelectionDecision {
  dryRun: boolean;
  planSha256: string;
  selectedOpIds: string[];
  selectedOperations: PlannedOperation[];
  authorizedToWrite: boolean;
  blockedReasons: string[];
}

export function selectOperations(
  plan: EngineeringPlan,
  currentBinding: PlanBinding,
  support: SupportReport,
  request: SelectionRequest = {}
): SelectionDecision {
  assert(
    issuedPlans.has(plan),
    "PLAN_MUST_BE_REGENERATED_BY_SERVICE"
  );

  assert(
    isIssuedSupport(support),
    "SUPPORT_MUST_BE_REGENERATED_BY_SERVICE"
  );

  assertBinding(currentBinding);

  assert.equal(
    canonicalJson(plan.binding),
    canonicalJson(currentBinding),
    "STALE_PLAN_BINDING"
  );

  assert.equal(
    calculatePlanHash(plan.binding, plan.operations),
    plan.planSha256,
    "PLAN_DIGEST_MISMATCH"
  );

  assert(
    support.action === currentBinding.action &&
      support.sourceTreeSha256 ===
        currentBinding.sourceTreeSha256 &&
      support.semanticSha256 ===
        currentBinding.semanticSha256,
    "STALE_SUPPORT_ASSESSMENT"
  );

  assert(
    request.dryRun === undefined ||
      typeof request.dryRun === "boolean",
    "INVALID_DRY_RUN_FLAG"
  );

  const dryRun = request.dryRun !== false;

  if (!dryRun || request.expectedPlanSha256 !== undefined) {
    assert.equal(
      request.expectedPlanSha256,
      plan.planSha256,
      "STALE_OR_MISSING_PLAN_SHA256"
    );
  }

  const byId = new Map(
    plan.operations.map((op) => [op.opId, op])
  );

  const ids = request.selectedOpIds === undefined
    ? plan.operations
        .filter((op) => op.executable && op.reversible)
        .map((op) => op.opId)
    : uniqueStrings(
        request.selectedOpIds,
        "DUPLICATE_OR_INVALID_SELECTION"
      );

  const selected = new Set(ids);

  const operations = ids.map((id) => {
    const op = byId.get(id);

    assert(op, "UNKNOWN_SELECTED_OPERATION:" + id);

    return op;
  });

  const writes = new Map<string, string>();

  for (const op of operations) {
    assert(
      op.executable && op.reversible,
      "OPERATION_NOT_EXECUTABLE:" + op.opId
    );

    for (const dependency of op.requires) {
      assert(
        selected.has(dependency),
        "MISSING_SELECTED_DEPENDENCY:" + dependency
      );
    }

    for (const conflict of op.conflicts) {
      assert(
        !selected.has(conflict),
        "SELECTED_OPERATION_CONFLICT:" + conflict
      );
    }

    for (const resource of op.writes) {
      assert(
        !writes.has(resource),
        "OVERLAPPING_ECO_WRITE:" + resource
      );

      writes.set(resource, op.opId);
    }

    if (op.atomicGroup !== null) {
      for (const peer of plan.operations) {
        if (peer.atomicGroup === op.atomicGroup) {
          assert(
            selected.has(peer.opId),
            "INCOMPLETE_ATOMIC_GROUP:" + op.atomicGroup
          );
        }
      }
    }
  }

  const blocked = [...support.blockedReasons];

  if (!support.autoMutationAllowed ||
      support.level !== "L4") {
    blocked.push("MUTATION_SUPPORT_GATE");
  }

  if (operations.length === 0) {
    blocked.push("EMPTY_SELECTION");
  }

  // 冻结供应引擎不支持在已完成整单核算后截取子集。
  if (
    currentBinding.action === "migrate" &&
    operations.length !== plan.operations.length
  ) {
    blocked.push("WHOLE_ORDER_REPLAN_REQUIRED");
  }

  if (!dryRun) {
    assert(
      blocked.length === 0,
      "SELECTION_WRITE_BLOCKED:" +
        [...new Set(blocked)].sort().join(",")
    );
  }

  // 输出稳定的依赖满足顺序。
  const ordered: PlannedOperation[] = [];
  const completed = new Set<string>();

  const remaining = new Map(
    operations.map((op) => [op.opId, op])
  );

  while (remaining.size) {
    const ready = [...remaining.values()]
      .filter(
        (op) => op.requires.every((id) => completed.has(id))
      )
      .sort((a, b) => textOrder(a.opId, b.opId));

    assert(ready.length > 0, "SELECTION_DEPENDENCY_CYCLE");

    for (const op of ready) {
      ordered.push(op);
      completed.add(op.opId);
      remaining.delete(op.opId);
    }
  }

  return freezeDeep({
    dryRun,
    planSha256: plan.planSha256,
    selectedOpIds: ordered.map((op) => op.opId),
    selectedOperations: ordered,
    authorizedToWrite: !dryRun && blocked.length === 0,
    blockedReasons: [...new Set(blocked)].sort(),
  });
}

export function verifyExecutedOperations(
  decision: SelectionDecision,
  executedOpIds: readonly string[]
): void {
  assert(
    decision.authorizedToWrite === true &&
      decision.dryRun === false,
    "WRITE_WITHOUT_AUTHORIZATION"
  );

  const actual = uniqueStrings(
    executedOpIds,
    "DUPLICATE_EXECUTED_OPERATION"
  );

  assert.deepEqual(
    actual,
    [...decision.selectedOpIds].sort(textOrder),
    "EXECUTED_OPERATION_SET_MISMATCH"
  );
}

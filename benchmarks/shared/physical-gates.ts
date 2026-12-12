import {
  WIDTH_EPS_MIL,
  type HardwareContractDocument,
  type EcoOperation,
  type RuleViolation,
} from "../../packages/contract-ir/src/index.ts";

import {
  validateEprj3StreamStrict,
  verifyStrictNativePcb,
  type LcedaCliAdapter,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  inspectOfflineEprj3Folder,
  extractLiveProjectContract,
  auditRawSynthesisReadback,
  type RawSynthesisAuditOptions,
  type RawLiveExtraction,
} from "../../packages/project-reader/src/index.ts";

import {
  summarizeRailPhysics,
} from "../../packages/cross-verifier/src/index.ts";

export function must(
  condition: unknown,
  message: string
): asserts condition {
  if (!condition) throw new Error(message);
}

export async function requireStrictStreams(
  adapter: LcedaCliAdapter,
  projectDir: string
): Promise<true> {
  const disk = await inspectOfflineEprj3Folder(projectDir);

  must(disk.esch2Files.length > 0, "MISSING_ESCH2");
  must(disk.epcb2Files.length > 0, "MISSING_EPCB2");

  for (const file of [
    ...disk.esch2Files,
    ...disk.epcb2Files,
  ].sort()) {
    const result = await validateEprj3StreamStrict(adapter, file);
    must(
      result.passed === true && result.mode !== "failed",
      `STRICT_STREAM_VALIDATION_FAILED: ${file}`
    );
  }

  return true;
}

export function requireNativeZero(raw: RawLiveExtraction): void {
  must(raw.schPageUuid && raw.pcbUuid, "BOTH_DOCUMENTS_REQUIRED");
  must(
    Array.isArray(raw.schDrcViolations) &&
      raw.schDrcViolations.length === 0,
    "NATIVE_SCH_DRC_FAILED"
  );
  must(
    verifyStrictNativePcb(raw.nativePcb),
    "STRICT_NATIVE_PCB_FAILED"
  );
  must(
    raw.pcbDrcViolationCount === 0 && raw.ratlineCount === 0,
    "NATIVE_PCB_COUNT_INCONSISTENT"
  );

  const copper = raw.pcbTraces.filter(
    (t) => t.layer === 1 || t.layer === 2
  );
  must(copper.length > 0, "NO_COPPER_EVIDENCE");
  must(
    copper.every((t) =>
      Number.isFinite(t.width) && t.width + WIDTH_EPS_MIL >= 5
    ),
    "DFM_TRACK_WIDTH_BELOW_5MIL"
  );
}

export async function extractStrictBoard(
  adapter: LcedaCliAdapter,
  sid: string,
  path: string,
  required?: HardwareContractDocument,
  auditOptions: RawSynthesisAuditOptions = {}
) {
  const result = await extractLiveProjectContract(
    adapter,
    sid,
    path,
    { requireBothDocs: true }
  );

  requireNativeZero(result.raw);

  if (required) {
    const audit = auditRawSynthesisReadback(
      required,
      result.raw,
      auditOptions
    );
    must(
      audit.componentSetPassed &&
        audit.netBindingsPassed &&
        audit.powerWidthPassed &&
        audit.e06Passed,
      `RAW_READBACK_FAILED: ${audit.diagnostics.join(" | ")}`
    );
  }

  return result;
}

export function requireRailPhysics(
  contract: HardwareContractDocument
): void {
  must(contract.pcbPhysical, "PCB_PHYSICAL_MISSING");
  must(contract.powerRails.length > 0, "POWER_RAILS_MISSING");

  for (const rail of contract.powerRails) {
    const traces = contract.pcbPhysical.traces.filter(
      (t) =>
        t.netName === rail.netName &&
        (t.layerId === 1 || t.layerId === 2)
    );

    const summary = summarizeRailPhysics(
      traces,
      rail,
      contract.boardConstraints.copperWeightOz
    );

    must(
      summary.evidenceAvailable &&
        summary.ampacityPassed === true &&
        summary.irDropPassed === true,
      `POWER_PHYSICS_FAILED: ${rail.netName}`
    );
  }
}

export function requireNoBlocking(
  violations: readonly RuleViolation[]
): void {
  const blocking = violations.filter(
    (v) => v.severity === "P0" || v.severity === "P1"
  );

  must(
    blocking.length === 0,
    `BLOCKING_VIOLATIONS: ${blocking.map((v) => v.id).join(",")}`
  );
}

export function requireExactOperations(
  approved: readonly EcoOperation[],
  executed: readonly string[],
  expectedCount: number
): void {
  const ids = approved.map((op) => op.opId);
  const actual = new Set(executed);

  must(
    approved.length === expectedCount &&
      executed.length === expectedCount &&
      new Set(ids).size === expectedCount &&
      actual.size === expectedCount &&
      ids.every((id) => actual.has(id)),
    `ECO_OPERATION_MISMATCH: approved=${ids.join(",")} executed=${executed.join(",")}`
  );
}

function uniqueComponents(contract: HardwareContractDocument) {
  const map = new Map<string, (typeof contract.components)[number]>();

  for (const c of contract.components) {
    must(!map.has(c.designator), `DUPLICATE_COMPONENT: ${c.designator}`);
    map.set(c.designator, c);
  }

  return map;
}

export function auditFixedPlacements(
  before: HardwareContractDocument,
  after: HardwareContractDocument,
  expected: readonly string[]
) {
  const a = uniqueComponents(before);
  const b = uniqueComponents(after);

  must(
    expected.length > 0 && new Set(expected).size === expected.length,
    "INVALID_FIXED_COMPONENT_SET"
  );

  let maxUntouchedDeltaMil = 0;
  const records = [];

  for (const des of expected) {
    const ca = a.get(des);
    const cb = b.get(des);
    const p = ca?.pcbPlacement;
    const q = cb?.pcbPlacement;

    must(ca && cb && p && q, `FIXED_COMPONENT_MISSING: ${des}`);

    must(
      ca.lcscPartNumber.observed &&
      ca.lcscPartNumber.observed === cb.lcscPartNumber.observed,
      `FIXED_COMPONENT_REPLACED: ${des}`
    );

    must(
      [
        p.xMil, p.yMil, p.rotationDeg, p.layerId,
        q.xMil, q.yMil, q.rotationDeg, q.layerId,
      ].every(Number.isFinite),
      `FIXED_COMPONENT_INVALID_GEOMETRY: ${des}`
    );

    const delta = Math.hypot(q.xMil - p.xMil, q.yMil - p.yMil);
    const angle = Math.abs(
      (((q.rotationDeg - p.rotationDeg + 180) % 360 + 360) % 360) - 180
    );

    must(
      delta < 0.01 &&
        angle < 0.001 &&
        p.layerId === q.layerId,
      `UNEXPECTED_MOVEMENT: ${des} delta=${delta} angle=${angle}`
    );

    maxUntouchedDeltaMil = Math.max(maxUntouchedDeltaMil, delta);
    records.push({
      designator: des,
      deltaMil: delta,
      rotationDeltaDeg: angle,
      layer: q.layerId,
    });
  }

  return {
    untouchedTargetCount: expected.length,
    untouchedZeroMoveCount: records.length,
    maxUntouchedDeltaMil,
    records,
  };
}

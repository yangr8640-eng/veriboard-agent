import assert from "node:assert/strict";

import {
  verifyStrictNativePcb,
} from "../../../packages/jlc-adapter/src/index.ts";

import type {
  RawLiveExtraction,
} from "../../../packages/project-reader/src/index.ts";

export type EngineeringStatus =
  | "READY"
  | "PASS"
  | "DRY_RUN"
  | "NO_CHANGE"
  | "BLOCKED"
  | "PARTIAL_SUPPORT"
  | "UNMEASURED"
  | "UNSUPPORTED_DOMAIN"
  | "LLM_REQUIRED"
  | "NEEDS_CLARIFICATION"
  | "REJECTED_INFEASIBLE"
  | "SEARCH_EXHAUSTED"
  | "CACHE_MISS"
  | "INVALID_REQUEST"
  | "STALE_PLAN"
  | "EXECUTION_FAILED"
  | "ROLLED_BACK"
  | "ROLLBACK_FAILED"
  | "SESSION_UNCONFIRMED"
  | "ORIGINAL_CHANGED";

export const EXIT_CODES = Object.freeze({
  READY: 0,
  PASS: 0,
  DRY_RUN: 0,
  NO_CHANGE: 0,

  BLOCKED: 2,
  PARTIAL_SUPPORT: 3,
  UNMEASURED: 4,
  UNSUPPORTED_DOMAIN: 5,
  LLM_REQUIRED: 6,
  NEEDS_CLARIFICATION: 7,
  REJECTED_INFEASIBLE: 8,
  SEARCH_EXHAUSTED: 9,
  CACHE_MISS: 10,

  INVALID_REQUEST: 11,
  STALE_PLAN: 12,

  EXECUTION_FAILED: 20,
  ROLLED_BACK: 21,
  ROLLBACK_FAILED: 22,
  SESSION_UNCONFIRMED: 23,
  ORIGINAL_CHANGED: 24,
} satisfies Record<EngineeringStatus, number>);

export function exitCode(status: EngineeringStatus): number {
  assert(
    Object.hasOwn(EXIT_CODES, status),
    "UNKNOWN_ENGINEERING_STATUS"
  );

  return EXIT_CODES[status];
}

export type Measurement =
  | {
      state: "MEASURED";
      value: number;
      reason: null;
    }
  | {
      state: "UNMEASURED" | "FAILED";
      value: null;
      reason: string;
    };

export function unmeasured(reason: string): Measurement {
  return {
    state: "UNMEASURED",
    value: null,
    reason,
  };
}

export function failed(reason: string): Measurement {
  return {
    state: "FAILED",
    value: null,
    reason,
  };
}

export function measured(value: unknown): Measurement {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    return failed("INVALID_MEASUREMENT");
  }

  return {
    state: "MEASURED",
    value,
    reason: null,
  };
}

export function formatMeasurement(m: Measurement): string {
  return m.state === "MEASURED"
    ? String(m.value)
    : `${m.state} (${m.reason})`;
}

export interface NativeEvidence {
  schDrc: Measurement;
  pcbDrc: Measurement;
  ratlines: Measurement;
  schWarningsIncluded: boolean;
  strictPcbPassed: boolean;
  complete: boolean;
  passed: boolean;
}

export interface NativeCollectionOptions {
  includeSchWarnings: boolean;
  collectionError?: string;
  schError?: string;
  pcbError?: string;
}

type NativeRaw = Partial<
  Pick<
    RawLiveExtraction,
    | "schPageUuid"
    | "pcbUuid"
    | "schDrcViolations"
    | "nativePcb"
    | "pcbDrcViolationCount"
    | "ratlineCount"
  >
>;

function hasId(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.trim().length > 0
  );
}

function validCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

export function collectNativeEvidence(
  raw: NativeRaw | null | undefined,
  options: NativeCollectionOptions
): NativeEvidence {
  let schDrc = unmeasured("SCH_NOT_EXECUTED");
  let pcbDrc = unmeasured("PCB_NOT_EXECUTED");
  let ratlines = unmeasured("RATLINES_NOT_EXECUTED");

  let strictPcbPassed = false;

  if (options.collectionError) {
    schDrc = failed(options.collectionError);
    pcbDrc = failed(options.collectionError);
    ratlines = failed(options.collectionError);
  } else if (raw) {
    if (options.schError) {
      schDrc = failed(options.schError);
    } else if (!hasId(raw.schPageUuid)) {
      schDrc = unmeasured("SCH_DOCUMENT_MISSING");
    } else if (options.includeSchWarnings !== true) {
      schDrc = unmeasured("SCH_WARNINGS_NOT_COLLECTED");
    } else if (!Array.isArray(raw.schDrcViolations)) {
      schDrc = failed("SCH_DRC_RESPONSE_INVALID");
    } else {
      schDrc = measured(raw.schDrcViolations.length);
    }

    if (options.pcbError) {
      pcbDrc = failed(options.pcbError);
      ratlines = failed(options.pcbError);
    } else if (!hasId(raw.pcbUuid)) {
      pcbDrc = unmeasured("PCB_DOCUMENT_MISSING");
      ratlines = unmeasured("PCB_DOCUMENT_MISSING");
    } else if (!raw.nativePcb) {
      pcbDrc = unmeasured("NATIVE_PCB_NOT_COLLECTED");
      ratlines = unmeasured("NATIVE_RATLINES_NOT_COLLECTED");
    } else {
      const n = raw.nativePcb;

      if (
        n.totalCount === -1 &&
        n.ratlines === -1
      ) {
        pcbDrc = unmeasured("NATIVE_PCB_SKIPPED");
        ratlines = unmeasured("RATLINES_SKIPPED");
      } else {
        const validDetailed =
          (n.state === "passed" || n.state === "failed") &&
          validCount(n.totalCount) &&
          n.failedItems === 0 &&
          typeof n.strict === "boolean" &&
          typeof n.passed === "boolean" &&
          Array.isArray(n.violations) &&
          n.violations.length <= n.totalCount &&
          validCount(raw.pcbDrcViolationCount) &&
          raw.pcbDrcViolationCount === n.totalCount;

        const validRatlines =
          validCount(n.ratlines) &&
          validCount(raw.ratlineCount) &&
          raw.ratlineCount === n.ratlines;

        const consistentZero =
          n.totalCount !== 0 ||
          (
            n.state === "passed" &&
            n.strict === true &&
            Array.isArray(n.violations) &&
            n.violations.length === 0
          );

        const consistentPositive =
          n.totalCount === 0 ||
          (n.state === "failed" && n.passed === false);

        const expectedPassed =
          validDetailed &&
          validRatlines &&
          n.state === "passed" &&
          n.totalCount === 0 &&
          n.strict === true &&
          n.violations.length === 0 &&
          n.ratlines === 0;

        pcbDrc =
          validDetailed &&
          consistentZero &&
          consistentPositive &&
          n.passed === expectedPassed
            ? measured(n.totalCount)
            : failed("NATIVE_PCB_INCONSISTENT");

        ratlines = validRatlines
          ? measured(n.ratlines)
          : failed("RATLINE_COUNT_INCONSISTENT");

        strictPcbPassed =
          pcbDrc.state === "MEASURED" &&
          ratlines.state === "MEASURED" &&
          verifyStrictNativePcb(n);
      }
    }
  }

  const complete = [schDrc, pcbDrc, ratlines]
    .every((m) => m.state === "MEASURED");

  return {
    schDrc,
    pcbDrc,
    ratlines,
    schWarningsIncluded:
      options.includeSchWarnings === true &&
      schDrc.state === "MEASURED",
    strictPcbPassed,
    complete,
    passed:
      complete &&
      schDrc.value === 0 &&
      pcbDrc.value === 0 &&
      ratlines.value === 0 &&
      strictPcbPassed,
  };
}

export function nativeZero(n: NativeEvidence): boolean {
  return (
    n.complete === true &&
    n.passed === true &&
    n.schWarningsIncluded === true &&
    n.strictPcbPassed === true &&
    [n.schDrc, n.pcbDrc, n.ratlines].every(
      (m) =>
        m.state === "MEASURED" &&
        m.value === 0
    )
  );
}

export interface ReleaseEvidence {
  originalUnchanged: boolean | null;
  sessionsConfirmedClosed: boolean;
  independentReadback: boolean;
  formatPassed: boolean | null;
  native: NativeEvidence;
  deterministicRulesExecuted: boolean;
  blockingViolations: number | null;
  operationPostconditionsPassed: boolean | null;
  untouchedPosePassed: boolean | null;
  fullDomainCoverage: boolean;
}

export function decideRelease(
  evidence: ReleaseEvidence
): EngineeringStatus {
  if (evidence.originalUnchanged === false) {
    return "ORIGINAL_CHANGED";
  }

  if (!evidence.sessionsConfirmedClosed) {
    return "SESSION_UNCONFIRMED";
  }

  if (
    evidence.formatPassed === false ||
    evidence.operationPostconditionsPassed === false ||
    evidence.untouchedPosePassed === false ||
    (
      validCount(evidence.blockingViolations) &&
      evidence.blockingViolations > 0
    ) ||
    [
      evidence.native.schDrc,
      evidence.native.pcbDrc,
      evidence.native.ratlines,
    ].some(
      (m) => m.state === "MEASURED" && m.value > 0
    )
  ) {
    return "BLOCKED";
  }

  if (
    evidence.originalUnchanged !== true ||
    evidence.independentReadback !== true ||
    evidence.formatPassed !== true ||
    !nativeZero(evidence.native) ||
    evidence.deterministicRulesExecuted !== true ||
    !validCount(evidence.blockingViolations) ||
    evidence.operationPostconditionsPassed !== true ||
    evidence.untouchedPosePassed !== true
  ) {
    return "UNMEASURED";
  }

  if (evidence.fullDomainCoverage !== true) {
    return "PARTIAL_SUPPORT";
  }

  return "PASS";
}

export type EngineeringPhase =
  | "INITIAL"
  | "PREFLIGHT"
  | "OBSERVED"
  | "PLANNED"
  | "WRITING"
  | "VERIFYING"
  | "PUBLISHING"
  | "ROLLING_BACK"
  | "FINISHED";

const transitions: Record<
  EngineeringPhase,
  readonly EngineeringPhase[]
> = {
  INITIAL: ["PREFLIGHT"],
  PREFLIGHT: ["OBSERVED", "PLANNED"],
  OBSERVED: ["PLANNED", "VERIFYING"],
  PLANNED: ["WRITING", "VERIFYING"],
  WRITING: ["VERIFYING", "ROLLING_BACK"],
  VERIFYING: ["PUBLISHING", "ROLLING_BACK"],
  PUBLISHING: ["ROLLING_BACK"],
  ROLLING_BACK: [],
  FINISHED: [],
};

export class EngineeringRun {
  #phase: EngineeringPhase = "INITIAL";
  #status: EngineeringStatus | null = null;
  #history: EngineeringPhase[] = ["INITIAL"];

  get phase(): EngineeringPhase {
    return this.#phase;
  }

  get status(): EngineeringStatus | null {
    return this.#status;
  }

  get history(): EngineeringPhase[] {
    return [...this.#history];
  }

  advance(next: EngineeringPhase): void {
    assert(
      transitions[this.#phase].includes(next),
      `ILLEGAL_ENGINEERING_TRANSITION:${this.#phase}->${next}`
    );

    this.#phase = next;
    this.#history.push(next);
  }

  finish(
    status: EngineeringStatus,
    evidence?: ReleaseEvidence
  ): void {
    assert(
      this.#phase !== "FINISHED",
      "ENGINEERING_RUN_ALREADY_FINISHED"
    );

    assert(
      Object.hasOwn(EXIT_CODES, status),
      "UNKNOWN_ENGINEERING_STATUS"
    );

    if (status === "PASS") {
      assert(
        this.#phase === "VERIFYING" ||
          this.#phase === "PUBLISHING",
        "PASS_BEFORE_VERIFICATION"
      );

      assert(
        evidence && decideRelease(evidence) === "PASS",
        "PASS_WITHOUT_RELEASE_EVIDENCE"
      );

      if (this.#history.includes("WRITING")) {
        assert.equal(
          this.#phase,
          "PUBLISHING",
          "MUTATION_NOT_PUBLISHED"
        );
      }
    }

    if (status === "DRY_RUN" || status === "NO_CHANGE") {
      assert.equal(
        this.#phase,
        "PLANNED",
        "PLAN_RESULT_WITHOUT_PLAN"
      );

      assert(
        !this.#history.includes("WRITING"),
        "DRY_RUN_AFTER_WRITE"
      );
    }

    if (status === "READY") {
      assert.equal(this.#phase, "PREFLIGHT");
    }

    if (status === "ROLLED_BACK") {
      assert.equal(
        this.#phase,
        "ROLLING_BACK",
        "ROLLBACK_WITHOUT_ATTEMPT"
      );
    }

    if (
      status === "REJECTED_INFEASIBLE" ||
      status === "LLM_REQUIRED" ||
      status === "NEEDS_CLARIFICATION" ||
      status === "SEARCH_EXHAUSTED"
    ) {
      assert(
        !this.#history.includes("WRITING"),
        "PLANNING_RESULT_AFTER_WRITE"
      );
    }

    this.#status = status;
    this.#phase = "FINISHED";
    this.#history.push("FINISHED");
  }
}

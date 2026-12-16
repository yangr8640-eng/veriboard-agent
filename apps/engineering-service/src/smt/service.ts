import assert from "node:assert/strict";

import {
  collectSmtReview,

  type SmtObservationOptions,
} from "./observation.ts";

import {
  exitCode,

  nativeZero,
} from "../evidence.ts";

export type SmtObservation =
  Awaited<ReturnType<typeof collectSmtReview>>;

export type SmtEngineeringResult =
  Omit<SmtObservation, "schemaVersion"> & {
    schemaVersion: "engineering-service-v1";

    command: "smt-review";

    observationSchemaVersion:
      "smt-observation-v1";

    smtStatus:
      | "PASS"
      | "PARTIAL_SUPPORT"
      | "BLOCKED"
      | null;
  };

export function validateSmtResult(
  result: SmtObservation
): void {
  assert.equal(
    result.exitCode,

    exitCode(result.status),

    "SMT_STATUS_EXIT_CONFLICT"
  );

  assert(
    result.hardwareRelease === "HOLD" &&

    result.modelRequested === "off" &&
    result.modelParticipation === "NONE" &&

    result.modelCalls === 0 &&
    result.externalModelCalls === 0 &&

    result.applied === false &&
    result.autoMutationAllowed === false &&
    result.transactionStarted === false &&

    result.authorizedToWrite === false &&
    result.writeAuthorized === false &&
    result.publicationCount === 0 &&

    result.externalReviewEligible === false &&

    result.wholeBoardPassEstablished === false,

    "SMT_READ_ONLY_INVARIANT"
  );

  const report = result.report;

  if (report) {
    assert(
      report.schemaVersion === "smt-review-v1" &&

      report.hardwareRelease === "HOLD" &&
      report.externalModelCalls === 0 &&
      report.modelCalls === 0 &&

      report.officialDfmCertified === false &&
      report.placementModelZeroVerified === false &&

      report.manufacturingEvidence.M4.established === false &&
      report.manufacturingEvidence.M5.established === false,

      "SMT_REPORT_EVIDENCE_CONFLICT"
    );

    if (
      report.status === "BLOCKED"
    ) {
      assert.equal(
        result.status,

        "BLOCKED",

        "SMT_BLOCKER_OVERRIDDEN"
      );
    }
  }

  if (result.inputMode === "MANUFACTURING_ONLY") {
    assert(
      result.openedHeadlessSessions === 0 &&
      result.confirmedClosedSessions === 0 &&

      result.lifecycle.length === 0 &&
      result.sessions.length === 0 &&

      result.originalChangedBytes === null &&
      result.originalTreeSha256 === null &&

      result.workspaceRoot === null &&

      report?.summary.threeWayReconciled !== true &&

      result.status !== "PASS",

      "SMT_OFFLINE_SCOPE_ESCALATION"
    );
  }

  if (result.status !== "PASS") {
    return;
  }

  assert(
    report &&

    report.status === "PASS" &&

    report.summary.threeWayReconciled === true &&

    report.summary.blocking === 0 &&
    report.summary.gaps === 0 &&

    report.summary.observedSmdPads !== null &&
    report.summary.observedThroughPads !== null &&

    report.rows.length > 0 &&
    report.rows.every(
      (r) => r.physicalBindingVerified
    ) &&

    report.cam !== null &&

    result.verifiedFormat === true &&

    result.native &&
    nativeZero(result.native) &&

    result.originalChangedBytes === 0 &&

    result.workspaceState === "READY" &&

    result.sourceCheckpoints.length > 0 &&

    result.sourceCheckpoints.every(
      (c) => c.identical
    ) &&

    result.protectedCheckpoints.length > 0 &&

    result.lifecycle.length > 0 &&

    result.lifecycle.length ===
      result.sessions.length &&

    result.lifecycle.every(
      (life) =>
        life.status === "CLOSED" &&
        life.originVerified &&
        life.pathVerified &&
        life.callbackSucceeded === true &&
        life.closeConfirmed
    ) &&

    result.scratchDispositions.length ===
      result.lifecycle.length &&

    result.scratchDispositions.every(
      (v) => v === "IDENTICAL"
    ),

    "SMT_SERVICE_PASS_EVIDENCE_INCOMPLETE"
  );
}

export async function smtReview(
  options: SmtObservationOptions
): Promise<SmtEngineeringResult> {
  const observation =
    await collectSmtReview(options);

  validateSmtResult(observation);

  const {
    schemaVersion,

    ...fields
  } = observation;

  return {
    ...fields,

    schemaVersion: "engineering-service-v1",

    observationSchemaVersion: schemaVersion,

    command: "smt-review",

    smtStatus:
      observation.report?.status ?? null,
  };
}

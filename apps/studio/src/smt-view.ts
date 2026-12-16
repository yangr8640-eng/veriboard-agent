import {
  exitCode,

  type SmtEngineeringResult,
} from "../../engineering-service/src/index.ts";

import {
  check,

  type Data,
} from "./guard.ts";

import {
  studioMeasurement,
} from "./applicability.ts";

function safeText(
  value: unknown,

  max = 512
): string | null {
  if (
    typeof value !== "string" ||

    value.length > max ||

    /[\u0000-\u001f\u007f]/u.test(value) ||

    (
      /[A-Za-z]:[\\/]/.test(value) ||

      value.toLowerCase().includes(
        "file:" + "//"
      ) ||

      value.includes("\\\\") ||

      ["Users", "home"].some(
        (part) =>
          value.includes("/" + part + "/")
      )
    ) ||

    /(?:Bearer\s+|#boot=|sk-[A-Za-z0-9_-]{20,})/i
      .test(value)
  ) {
    return null;
  }

  return value;
}

function safeCode(
  value: unknown
): string | null {
  return (
    typeof value === "string" &&

    /^[A-Z][A-Z0-9_]{1,127}$/
      .test(value)
  )
    ? value
    : null;
}

export function smtStudioView(
  value: SmtEngineeringResult
): Data {
  check(
    value.command === "smt-review" &&

      value.exitCode === exitCode(value.status) &&

      value.modelCalls === 0 &&
      value.externalModelCalls === 0 &&

      value.modelRequested === "off" &&
      value.modelParticipation === "NONE" &&

      value.applied === false &&
      value.transactionStarted === false &&

      value.authorizedToWrite === false &&
      value.writeAuthorized === false &&
      value.autoMutationAllowed === false &&

      value.publicationCount === 0 &&

      value.externalReviewEligible === false &&

      value.hardwareRelease === "HOLD",

    "STUDIO_SMT_SAFETY_CONTRADICTION",

    500
  );

  const report = value.report;

  if (report) {
    check(
      report.schemaVersion === "smt-review-v1" &&

      report.hardwareRelease === "HOLD" &&

      report.rows.length <= 4096 &&

      report.findings.length <= 16_384 &&

      report.officialDfmCertified === false &&

      report.placementModelZeroVerified === false &&

      report.modelCalls === 0 &&
      report.externalModelCalls === 0 &&

      report.status === value.smtStatus &&

      report.manufacturingEvidence.M4.established === false &&
      report.manufacturingEvidence.M5.established === false,

      "STUDIO_SMT_REPORT_INVALID",

      500
    );
  }

  const native = value.native;

  const projected = report
    ? {
        schemaVersion: report.schemaVersion,

        status: report.status,

        hashes: report.hashes,

        summary: report.summary,

        nativeBinding:
          report.nativeBinding,

        cam: report.cam
          ? {
              ...report.cam,

              files: report.cam.files.map(
                (name) => safeText(name, 512)
              ),
            }

          : null,

        rows: report.rows.map(
          (row) => ({
            ref: safeText(row.ref, 64),

            lcsc: safeText(row.lcsc, 32),

            mpn: safeText(row.mpn),

            footprint:
              safeText(row.footprint),

            dnp: row.dnp,

            layer: row.layer,

            rotation: row.rotation,

            smdFlag: row.smdFlag,

            smdPads: row.smdPads,

            throughPads: row.throughPads,

            tier: row.partClass?.tier ?? "UNKNOWN",

            tierSource:
              row.partClass?.source ?? "unknown",

            physicalBindingVerified:
              row.physicalBindingVerified,

            polarity: row.polarity,

            sensor: row.sensor,

            connector: row.connector,
          })
        ),

        findings: report.findings.map(
          (f) => ({
            level: f.level,

            code: safeCode(f.code),

            ref: safeText(f.ref, 64),

            detail:
              safeText(f.detail, 1024) ??
              "详细信息已脱敏。",
          })
        ),

        productionNotes:
          report.productionNotes
            .split("\n")
            .map(
              (line) =>
                safeText(line, 2048) ??
                "请另行核对受保护的生产备注。"
            )
            .join("\n"),

        manualConfirmationRequired: true,

        officialDfmCertified: false,

        placementModelZeroVerified: false,

        hardwareRelease: "HOLD",
      }

    : null;

  const result: Data = {
    schemaVersion: value.schemaVersion,

    command: value.command,

    status: value.status,

    exitCode: value.exitCode,

    inputMode: value.inputMode,

    evidenceScope: value.evidenceScope,

    smtStatus: value.smtStatus,

    report: projected,

    readClass: safeCode(value.readClass),

    error: safeCode(value.error),

    originalTreeSha256:
      value.originalTreeSha256,

    originalChangedBytes:
      value.originalChangedBytes,

    verifiedFormat:
      value.verifiedFormat,

    native: native
      ? {
          schDrc:
            studioMeasurement(native.schDrc),

          pcbDrc:
            studioMeasurement(native.pcbDrc),

          ratlines:
            studioMeasurement(native.ratlines),

          complete:
            native.complete,

          strictPcbPassed:
            native.strictPcbPassed,

          schWarningsIncluded:
            native.schWarningsIncluded,

          passed:
            native.passed,
        }

      : null,

    schematicIssues:
      value.schematicIssues?.map(
        (item) => ({
          rule: safeText(item.rule, 160),

          type: safeText(item.type, 80),
        })
      ) ?? null,

    openedHeadlessSessions:
      value.openedHeadlessSessions,

    confirmedClosedSessions:
      value.confirmedClosedSessions,

    scratchDispositions:
      value.scratchDispositions,

    modelCalls: 0,

    externalModelCalls: 0,

    modelRequested: "off",

    modelParticipation: "NONE",

    transactionStarted: false,

    authorizedToWrite: false,

    writeAuthorized: false,

    autoMutationAllowed: false,

    externalReviewEligible: false,

    applied: false,

    publicationCount: 0,

    hardwareRelease: "HOLD",
  };

  check(
    Buffer.byteLength(
      JSON.stringify(result),

      "utf8"
    ) <= 8 * 1024 * 1024,

    "STUDIO_SMT_RESPONSE_LIMIT",

    500
  );

  return result;
}

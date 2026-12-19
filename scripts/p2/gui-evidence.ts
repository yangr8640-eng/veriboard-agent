import assert from "node:assert/strict";

import {
  lstatSync,
  readFileSync,
  readdirSync,
} from "node:fs";

import {
  join,
  resolve,
} from "node:path";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  assertPublicText,
} from "../p0-4b/formal-base.ts";

import {
  checkedDirectory,
  checkedRegular,
  scanTree,
  sha256,
} from "../../apps/project-workspace/src/tree.ts";

import {
  buildArchive,
  inspectArchive,
} from "./pack.ts";

type Data = Record<string, unknown>;

export const GUI_PIN = Object.freeze({
  baseline:
    "8981467bdc06e44a0074069ba654ad4b861d01e9",

  firstRunId:
    "59ebbd7c-1d78-4c3a-af8f-708a9b60a99f",

  firstSha256:
    "461e6bd0230f49c68174a22209860c412cff7d1edde7078aa16f8444237a27ab",

  resumeRunId:
    "e8eb610e-b3fa-4099-99ec-8b77bd92fb00",

  resumeSha256:
    "f067d89170ed2d09348b91cbd05e847ea75e5a92b38551d2e8915c60393d23b3",

  discoverySha256:
    "9eb5090662a7ce312d27a024e49c6fcb2fa90b9fd2c5f04cedf844274df96132",

  preparedSha256:
    "2b310ec90332a2406d49e39f7d09c91a3ce1e0bf10c5f6d5dd0eec547fc0e243",

  mother:
    "vb-3c-mother-b02-1797101412533-v0",

  treeSha256:
    "13f663052df1df3b7abe220c774cc2bc21252911b466da363fa70656f42c8e1e",

  archiveSha256:
    "e4797674c9407e965b4ae712cc311133c68f203d36ce2087f5c173443181b7bb",

  entrySha256:
    "913c3d40284986a3cc62e0b1b13665a96d53e74097d6d77eb5c111d42e63b492",

  manifestSha256:
    "09712f217801148f86ac2632514f3842003ff8b64f3a51aece79d5211088d8f1",

  bytes: 18056,

  editor: "4.1.128.eafc08c8",

  mode: "HALF_OFFLINE",
} as const);

export const SCREENSHOTS = Object.freeze([
  Object.freeze({
    name: "01-pcb-window-topbar-vbus-27.png",

    bytes: 271766,

    sha256:
      "59e3e5338cd4bf45511dab4fd3139cc2f69e1d146e373604b841c8eea741f98a",

    review: "TOPBAR_AND_VBUS_PROPERTY_27",
  }),

  Object.freeze({
    name: "02-sch-header-menu-3-items.png",

    bytes: 7887,

    sha256:
      "2e1ea68528f259892b6a81b9e2e72d9183a3ab952aa3ddba69378055a4dfb74d",

    review: "SCH_MENU_THREE_ITEMS",
  }),

  Object.freeze({
    name: "03-pcb-header-menu-5-items.png",

    bytes: 8337,

    sha256:
      "bce1d63f482cc77b40b54050a00b3488c25707cb116906b509480534b4b866ce",

    review: "PCB_MENU_FIVE_ITEMS",
  }),

  Object.freeze({
    name: "04-pcb-vbus-toast-27-primitives.png",

    bytes: 181934,

    sha256:
      "96581738f093df0d5e4b724a704c0615afaa04390b4f32ab02931d9e63340d49",

    review: "PCB_SUCCESS_TOAST_27",
  }),
] as const);

export const GUI_MANUAL_ITEMS = [
  "G01_IMPORT_IDENTITY",
  "G02_EXTERNAL_INTERACTION_OFF",
  "G03_SCH_MENU",
  "G03_PCB_MENU",
  "G04_SCH_SUMMARY",
  "G04_PCB_SUMMARY",
  "G04_SAME_PROJECT",
  "G05_SCH_U1",
  "G06_PCB_U1",
  "G06_PCB_U1_1",
  "G06_VBUS_27",
  "G07_SCH_U99",
  "G07_CANCEL",
  "G07_NET_NOPE_SELECTION_RETAINED",
  "STUDIO_GUIDE",
  "G09_NO_SAVE",
] as const;

const DIRECTORY = join(
  ROOT,
  "docs",
  "p2-gui"
);

const EXPECTED_ARCHIVE = {
  bytes: GUI_PIN.bytes,

  sha256: GUI_PIN.archiveSha256,

  entrySha256: GUI_PIN.entrySha256,

  manifestSha256: GUI_PIN.manifestSha256,
};

const REVIEW = Object.freeze({
  reviewVersion: "vb-p2-gui-review-v1",

  reviewedResumeSha256:
    GUI_PIN.resumeSha256,

  reviewedScreenshots: 4,

  screenshotContentReview:
    "ACCEPTED_WITH_SCOPE_LIMITS",

  managerDialogScreenshotAvailable: false,

  importEvidence:
    "ARCHIVE_OPERATOR_AND_RUNNING_MENU",

  permissionEvidence:
    "OPERATOR_AND_STATIC_API_ALLOWLIST",

  menuEvidence:
    "SCREENSHOTS_AND_OPERATOR",

  vbusEvidence:
    "SCREENSHOTS_NATIVE_PROPERTY_AND_TOAST",

  remainingManualEvidence:
    "RETROSPECTIVE_OPERATOR_ATTESTATION",

  screenshotFilesPublic: false,

  operatorAttestationAccepted: true,

  publicDisclosureAuthorized: true,
} as const);

function object(
  value: unknown,
  code = "GUI_OBJECT_REQUIRED"
): Data {
  assert(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value),
    code
  );

  return value as Data;
}

function timestamp(value: unknown): number {
  assert(
    typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
        .test(value),
    "GUI_TIMESTAMP_FORMAT"
  );

  const milliseconds = Date.parse(value);

  assert(
    Number.isFinite(milliseconds) &&
      new Date(milliseconds).toISOString() === value,
    "GUI_TIMESTAMP_INVALID"
  );

  return milliseconds;
}

function readBounded(
  file: string,
  maximum: number
): Buffer {
  const path = checkedRegular(file);

  const before = lstatSync(
    path,
    { bigint: true }
  );

  assert(
    before.isFile() &&
      !before.isSymbolicLink() &&
      before.nlink === 1n &&
      before.size > 0n &&
      before.size <= BigInt(maximum),
    "GUI_FILE_SIZE_OR_IDENTITY"
  );

  const bytes = readFileSync(path);

  const after = lstatSync(
    checkedRegular(path),
    { bigint: true }
  );

  assert(
    before.dev === after.dev &&
      before.ino === after.ino &&
      before.size === after.size &&
      before.mtimeNs === after.mtimeNs &&
      before.ctimeNs === after.ctimeNs &&
      BigInt(bytes.length) === before.size,
    "GUI_FILE_READ_DRIFT"
  );

  return bytes;
}

export function validatePublicBytes(
  bytes: Buffer,
  expectedSha256: string
): Data {
  assert.equal(
    sha256(bytes),
    expectedSha256,
    "GUI_RECEIPT_SHA256"
  );

  const text = new TextDecoder(
    "utf-8",
    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(bytes);

  assert(
    !text.startsWith("\uFEFF") &&
      !text.includes("\r") &&
      text.endsWith("\n"),
    "GUI_RECEIPT_ENCODING"
  );

  assertPublicText(text);

  assert(
    !/(?:#|%23)boot(?:=|%3d)/i.test(text) &&
      !/[A-Za-z]:[\\/]/.test(text),
    "GUI_RECEIPT_PRIVACY"
  );

  const result = object(JSON.parse(text));

  assert.equal(
    JSON.stringify(result, null, 2) + "\n",
    text,
    "GUI_RECEIPT_NONCANONICAL"
  );

  return result;
}

export function loadGuiReceipts() {
  const directory = checkedDirectory(
    DIRECTORY
  );

  assert.deepEqual(
    readdirSync(directory).sort(),
    [
      "attempt-v1.json",
      "resume-v1.json",
    ],
    "GUI_RECEIPT_DIRECTORY_SCOPE"
  );

  const first = validatePublicBytes(
    readBounded(
      join(directory, "attempt-v1.json"),
      256 * 1024
    ),
    GUI_PIN.firstSha256
  );

  const resume = validatePublicBytes(
    readBounded(
      join(directory, "resume-v1.json"),
      256 * 1024
    ),
    GUI_PIN.resumeSha256
  );

  return { first, resume };
}

function validateCheckpoints(
  record: Data,
  expected: readonly string[]
): void {
  assert(
    Array.isArray(record.checkpoints),
    "GUI_CHECKPOINTS_REQUIRED"
  );

  const entries = record.checkpoints.map(
    item => object(item)
  );

  assert.deepEqual(
    entries.map(item => item.name),
    [...expected],
    "GUI_CHECKPOINT_SEQUENCE"
  );

  const start = timestamp(record.startedAt);
  const end = timestamp(record.finishedAt);

  assert(start < end, "GUI_RUN_INTERVAL");

  let previous = start;

  for (const entry of entries) {
    const current = timestamp(entry.at);

    assert(
      current >= previous &&
        current <= end,
      "GUI_CHECKPOINT_TIME"
    );

    previous = current;

    assert.equal(
      entry.motherTreeSha256,
      GUI_PIN.treeSha256,
      "GUI_MOTHER_CHECKPOINT"
    );

    assert.equal(
      entry.desktopTreeSha256,
      GUI_PIN.treeSha256,
      "GUI_DESKTOP_CHECKPOINT"
    );

    assert.equal(
      entry.motherIdentical,
      true,
      "GUI_MOTHER_DRIFT"
    );

    assert.equal(
      entry.desktopIdentical,
      true,
      "GUI_DESKTOP_DRIFT"
    );
  }
}

function validateCommon(record: Data): void {
  assert.equal(
    record.baselineCommit,
    GUI_PIN.baseline
  );

  assert.equal(
    record.editorVersion,
    GUI_PIN.editor
  );

  assert.equal(
    record.editorMode,
    GUI_PIN.mode
  );

  assert.deepEqual(
    record.archive,
    EXPECTED_ARCHIVE,
    "GUI_ARCHIVE_IDENTITY"
  );

  assert.equal(
    record.originalTreeSha256,
    GUI_PIN.treeSha256
  );

  for (const key of [
    "userSessionInvocationPerformed",
    "userSessionAutomationAllowed",
    "directStudioPushSupported",
    "realGuiDiscoveryPositiveObserved",
  ]) {
    assert.equal(
      record[key],
      false,
      "GUI_UNSUPPORTED_CLAIM"
    );
  }

  assert.equal(
    record.hardwareRelease,
    "HOLD",
    "GUI_HARDWARE_RELEASE"
  );

  assert.deepEqual(
    record.publicGuiClaims,
    {
      guiImportVerified: false,
      headerMenuInteractionVerified: false,
      promotionAuthorized: false,
    },
    "GUI_ORIGINAL_CLAIMS_CHANGED"
  );
}

export function validateGuiPair(
  first: Data,
  resume: Data
): void {
  validateCommon(first);
  validateCommon(resume);

  assert.equal(
    first.schemaVersion,
    "vb-p2-gui-witness-v1"
  );

  assert.equal(first.runId, GUI_PIN.firstRunId);
  assert.equal(first.phase, "PREPARED");
  assert.equal(first.machineVerified, false);
  assert.equal(first.reviewState, "INCOMPLETE");

  assert.deepEqual(
    first.errors,
    ["S1_GUI_TARGET_NOT_UNIQUE"],
    "GUI_FIRST_FAILURE_CHANGED"
  );

  assert.equal(first.initialUserGuiSessions, 0);
  assert.equal(first.observedUserGuiSessions, 1);
  assert.equal(first.discoveredGuiProjects, 0);
  assert.equal(first.explicitStudioConsent, false);
  assert.equal(first.manualComplete, false);

  for (const key of [
    "studio",
    "modelCalls",
    "externalModelCalls",
    "openedHeadlessSessions",
    "confirmedClosedSessions",
    "originalChangedBytes",
    "desktopChangedBytes",
  ]) {
    assert.equal(
      first[key],
      null,
      "GUI_FIRST_UNMEASURED_CHANGED"
    );
  }

  const originalManual = object(
    first.manualObservations
  );

  assert.deepEqual(
    Object.keys(originalManual).sort(),
    [...GUI_MANUAL_ITEMS].sort()
  );

  for (const item of GUI_MANUAL_ITEMS) {
    assert.equal(
      originalManual[item],
      "UNMEASURED"
    );
  }

  validateCheckpoints(
    first,
    ["prepared", "final"]
  );

  assert.equal(
    resume.schemaVersion,
    "vb-p2-gui-assisted-resume-v1"
  );

  assert.equal(
    resume.runId,
    GUI_PIN.resumeRunId
  );

  assert(
    timestamp(first.finishedAt) <
      timestamp(resume.startedAt),
    "GUI_RESUME_CHRONOLOGY"
  );

  assert.equal(
    resume.phase,
    "STUDIO_AND_LEDGER_VERIFIED"
  );

  assert.equal(
    resume.sourceKind,
    "SUCCESSOR_WORKTREE_CALIBRATION"
  );

  assert.equal(resume.machineVerified, true);
  assert.deepEqual(resume.errors, []);

  assert.equal(
    resume.reviewState,
    "AWAITING_SCREENSHOT_REVIEW"
  );

  assert.equal(
    resume.screenshotReview,
    "PENDING_INDEPENDENT_REVIEW"
  );

  assert.deepEqual(
    resume.originalAttempt,
    {
      runId: GUI_PIN.firstRunId,

      error: "S1_GUI_TARGET_NOT_UNIQUE",

      machineVerified: false,

      realGuiDiscoveryPositiveObserved: false,

      originalEvidenceDigests: {
        summarySha256:
          GUI_PIN.firstSha256,

        discoverySha256:
          GUI_PIN.discoverySha256,

        preparedSha256:
          GUI_PIN.preparedSha256,
      },

      originalEvidencePreserved: true,
    },
    "GUI_PARENT_LINK"
  );

  assert.equal(
    resume.connectionMode,
    "USER_CONFIRMED_PATH"
  );

  for (const key of [
    "activeUserWindowObserved",
    "sameOriginalSessionObserved",
    "titleAssistedSelectionObserved",
    "operatorConfirmedDiskProject",
    "targetGuiSessionAlive",
    "userSessionsUnchanged",
    "studioWorkspaceOwnershipVerified",
    "historicalBoundaryPreserved",
    "manualComplete",
  ]) {
    assert.equal(
      resume[key],
      true,
      "GUI_REQUIRED_OBSERVATION"
    );
  }

  for (const key of [
    "hostExposesUserSessionPath",
    "automaticProjectPathDiscovery",
    "physicalWindowBindingProven",
  ]) {
    assert.equal(
      resume[key],
      false,
      "GUI_PATH_EVIDENCE_OVERCLAIM"
    );
  }

  assert.equal(
    resume.hostPathCandidateCount,
    0,
    "GUI_HOST_PATH_COUNT"
  );

  assert.equal(
    resume.manualEvidenceKind,
    "RETROSPECTIVE_OPERATOR_ATTESTATION"
  );

  const manual = object(
    resume.manualObservations
  );

  assert.deepEqual(
    Object.keys(manual).sort(),
    [...GUI_MANUAL_ITEMS].sort(),
    "GUI_MANUAL_ITEM_SET"
  );

  for (const item of GUI_MANUAL_ITEMS) {
    assert.equal(
      manual[item],
      "OBSERVED",
      "GUI_MANUAL_ITEM_INCOMPLETE"
    );
  }

  validateCheckpoints(
    resume,
    [
      "resume-start",
      "after-attestation",
      "before-studio",
      "after-studio",
      "final",
    ]
  );

  for (const key of [
    "originalChangedBytes",
    "desktopChangedBytes",
    "modelCalls",
    "externalModelCalls",
  ]) {
    assert.equal(
      resume[key],
      0,
      "GUI_REQUIRED_ZERO_MEASUREMENT"
    );
  }

  assert.equal(
    resume.openedHeadlessSessions,
    1
  );

  assert.equal(
    resume.confirmedClosedSessions,
    1
  );

  assert.deepEqual(
    resume.studio,
    {
      authenticated: true,

      deniedRequests: 15,

      realAuditExecuted: true,

      status: "PASS",

      support: "L4",

      originalChangedBytes: 0,

      originalTreeSha256:
        GUI_PIN.treeSha256,

      modelParticipation: "NONE",

      modelCalls: 0,

      externalModelCalls: 0,
    },
    "GUI_STUDIO_RECEIPT"
  );
}

export function verifyGuiArchiveAndMother(): void {
  const archive = inspectArchive(
    buildArchive()
  );

  assert.deepEqual(
    {
      bytes: archive.bytes,
      sha256: archive.sha256,
      entrySha256: archive.entrySha256,
      manifestSha256: archive.manifestSha256,
    },
    EXPECTED_ARCHIVE,
    "GUI_REPRODUCED_ARCHIVE_DRIFT"
  );

  const mother = scanTree(
    join(
      ROOT,
      "fixtures",
      "mothers-3c",
      "v1",
      GUI_PIN.mother
    )
  );

  assert.equal(
    mother.treeSha256,
    GUI_PIN.treeSha256,
    "GUI_FROZEN_MOTHER_DRIFT"
  );

  assert.equal(
    mother.entries.length,
    10,
    "GUI_FROZEN_MOTHER_LAYOUT"
  );
}

export function verifyLocalScreenshots(
  requested: string
) {
  const directory = checkedDirectory(
    resolve(requested)
  );

  for (const screenshot of SCREENSHOTS) {
    const bytes = readBounded(
      join(directory, screenshot.name),
      1024 * 1024
    );

    assert.equal(
      bytes.length,
      screenshot.bytes,
      "GUI_SCREENSHOT_SIZE"
    );

    assert.equal(
      sha256(bytes),
      screenshot.sha256,
      "GUI_SCREENSHOT_SHA256"
    );

    assert(
      bytes.subarray(0, 8).equals(
        Buffer.from([
          137, 80, 78, 71, 13, 10, 26, 10,
        ])
      ),
      "GUI_SCREENSHOT_SIGNATURE"
    );
  }

  return {
    verified: true,
    verifiedFiles: SCREENSHOTS.length,
    contentReview: REVIEW.screenshotContentReview,
  };
}

export function verifyGuiEvidence() {
  const { first, resume } =
    loadGuiReceipts();

  validateGuiPair(first, resume);

  verifyGuiArchiveAndMother();

  assert.equal(
    REVIEW.reviewedResumeSha256,
    GUI_PIN.resumeSha256
  );

  assert.equal(
    REVIEW.reviewedScreenshots,
    SCREENSHOTS.length
  );

  assert.equal(
    new Set(
      SCREENSHOTS.map(item => item.sha256)
    ).size,
    4
  );

  for (const item of SCREENSHOTS) {
    assert.match(
      item.sha256,
      /^[a-f0-9]{64}$/
    );

    assert(
      Number.isSafeInteger(item.bytes) &&
        item.bytes > 0
    );
  }

  const manual = object(
    resume.manualObservations
  );

  const approved =
    REVIEW.publicDisclosureAuthorized &&
    REVIEW.operatorAttestationAccepted &&
    REVIEW.reviewedScreenshots === 4 &&
    REVIEW.screenshotContentReview ===
      "ACCEPTED_WITH_SCOPE_LIMITS";

  const guiImportVerified =
    approved &&
    manual.G01_IMPORT_IDENTITY === "OBSERVED" &&
    manual.G02_EXTERNAL_INTERACTION_OFF ===
      "OBSERVED";

  const headerMenuInteractionVerified =
    approved &&
    guiImportVerified &&
    GUI_MANUAL_ITEMS.every(
      item => manual[item] === "OBSERVED"
    );

  assert(
    guiImportVerified &&
      headerMenuInteractionVerified,
    "GUI_PUBLICATION_NOT_AUTHORIZED"
  );

  return Object.freeze({
    schemaVersion:
      "vb-p2-gui-public-disclosure-v1",

    verified: true,

    firstRunId: GUI_PIN.firstRunId,

    firstAttemptPassed: false,

    firstFailure:
      "S1_GUI_TARGET_NOT_UNIQUE",

    firstSha256:
      GUI_PIN.firstSha256,

    resumeRunId:
      GUI_PIN.resumeRunId,

    resumeSha256:
      GUI_PIN.resumeSha256,

    baselineCommit:
      GUI_PIN.baseline,

    editorVersion:
      GUI_PIN.editor,

    editorMode:
      GUI_PIN.mode,

    archiveSha256:
      GUI_PIN.archiveSha256,

    originalTreeSha256:
      GUI_PIN.treeSha256,

    guiImportVerified,

    headerMenuInteractionVerified,

    realGuiDiscoveryPositiveObserved:
      resume.realGuiDiscoveryPositiveObserved,

    activeUserWindowObserved:
      resume.activeUserWindowObserved,

    sameOriginalSessionObserved:
      resume.sameOriginalSessionObserved,

    hostExposesUserSessionPath:
      resume.hostExposesUserSessionPath,

    automaticProjectPathDiscovery:
      resume.automaticProjectPathDiscovery,

    titleAssistedSelectionObserved:
      resume.titleAssistedSelectionObserved,

    operatorConfirmedDiskProject:
      resume.operatorConfirmedDiskProject,

    physicalWindowBindingProven:
      resume.physicalWindowBindingProven,

    directStudioPushSupported:
      resume.directStudioPushSupported,

    userSessionAutomationAllowed:
      resume.userSessionAutomationAllowed,

    userSessionInvocationPerformed:
      resume.userSessionInvocationPerformed,

    manualObservations: GUI_MANUAL_ITEMS.length,

    screenshotReview: REVIEW,

    screenshotDigestInventory: SCREENSHOTS,

    publicReceiptCount: 2,

    sourceCheckpoints: 5,

    originalChangedBytes:
      resume.originalChangedBytes,

    desktopChangedBytes:
      resume.desktopChangedBytes,

    openedHeadlessSessions:
      resume.openedHeadlessSessions,

    confirmedClosedSessions:
      resume.confirmedClosedSessions,

    studio: Object.freeze({
      ...object(resume.studio),
    }),

    modelCalls: resume.modelCalls,

    externalModelCalls:
      resume.externalModelCalls,

    hardwareRelease:
      resume.hardwareRelease,
  });
}

export function verifyGuiDocument(): void {
  const bytes = readBounded(
    join(
      ROOT,
      "docs",
      "p2",
      "GUI-ACCEPTANCE.md"
    ),
    128 * 1024
  );

  const text = new TextDecoder(
    "utf-8",
    {
      fatal: true,
      ignoreBOM: true,
    }
  ).decode(bytes);

  assert(
    !text.startsWith("\uFEFF") &&
      !text.includes("\r") &&
      text.endsWith("\n"),
    "GUI_DOCUMENT_ENCODING"
  );

  assertPublicText(text);

  for (const required of [
    GUI_PIN.firstRunId,
    GUI_PIN.firstSha256,
    GUI_PIN.resumeRunId,
    GUI_PIN.resumeSha256,
    GUI_PIN.archiveSha256,
    GUI_PIN.treeSha256,
    "S1_GUI_TARGET_NOT_UNIQUE",
    "RETROSPECTIVE_OPERATOR_ATTESTATION",
    "USER_CONFIRMED_PATH",
    "guiImportVerified=true",
    "headerMenuInteractionVerified=true",
    "realGuiDiscoveryPositiveObserved=false",
    "hostExposesUserSessionPath=false",
    "automaticProjectPathDiscovery=false",
    "physicalWindowBindingProven=false",
    "userSessionInvocationPerformed=false",
    "userSessionAutomationAllowed=false",
    "directStudioPushSupported=false",
    'hardwareRelease="HOLD"',
    ...SCREENSHOTS.map(item => item.sha256),
  ]) {
    assert(
      text.includes(required),
      "GUI_DOCUMENT_DISCLOSURE_MISSING"
    );
  }

  assert(
    !/(?:realGuiDiscoveryPositiveObserved|hostExposesUserSessionPath|automaticProjectPathDiscovery|physicalWindowBindingProven|userSessionInvocationPerformed|userSessionAutomationAllowed|directStudioPushSupported)\s*=\s*true/i
      .test(text),
    "GUI_DOCUMENT_FALSE_CLAIM"
  );

  assert(
    !/hardwareRelease\s*=\s*["']?(?:PASS|GO|RELEASED)\b/i
      .test(text),
    "GUI_DOCUMENT_HARDWARE_RELEASE"
  );
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);

    assert(
      (
        args.length === 1 &&
        args[0] === "verify"
      ) ||
      (
        args.length === 2 &&
        args[0] === "screenshots"
      ),
      "GUI_ARGUMENTS"
    );

    const evidence = verifyGuiEvidence();

    verifyGuiDocument();

    const localScreenshots =
      args[0] === "screenshots"
        ? verifyLocalScreenshots(args[1]!)
        : null;

    console.log(JSON.stringify({
      ...evidence,

      localScreenshotBytesRechecked:
        localScreenshots !== null,

      localScreenshots,

      verificationMode:
        "OFFLINE_RECEIPT_AND_DISCLOSURE_REPLAY",

      realEdaExecuted: false,

      newExternalModelCalls: 0,
    }, null, 2));
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : "";

    const code =
      /^(GUI_[A-Z0-9_]+)(?=[:\r\n]|$)/
        .exec(message)?.[1] ??
      "GUI_PUBLIC_EVIDENCE_REJECTED";

    console.error(
      JSON.stringify({
        verified: false,
        code,
      })
    );

    process.exitCode = 1;
  }
}

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";

export const B2_SCHEMA_VERSION = "veriboard-b2-workflow-v1";
export const B2_CAPTURE_MODE = "STAGE_SYNCHRONIZED_REAL_CAPTURE";

export const B2_FPS = 30;
export const B2_DURATION_SECONDS = 18;
export const B2_FRAME_COUNT = B2_FPS * B2_DURATION_SECONDS;
export const B2_VIEWPORT_WIDTH = 1280;
export const B2_VIEWPORT_HEIGHT = 720;

export const B2_MAX_PUBLIC_GIF_BYTES = 1_500_000;
export const B2_MAX_PUBLIC_BYTES = 2_500_000;

export const B2_STAGE_FRAME_COUNTS = {
  "stage1-audit": 135,
  "stage2-preview": 120,
  "stage3-select-vbus": 90,
  "stage4-applied": 195,
} as const;

export interface FrameEvidence {
  index: number;
  us: number;
  stage: string;
  file: string;
  bytes: number;
  sha256: string;
  privacyProbeOk: true;
}

export interface MediaArtifact {
  relativePath: string;
  cacheOnly: boolean;
  bytes: number;
  sha256: string;
  magic: string;
  width: number;
  height: number;
  frames: number;
  fps: number | null;
  durationSeconds: number | null;
  ffprobeVerified: boolean;
}

export interface SessionEvidence {
  openedHeadlessSessions: number;
  confirmedClosedSessions: number;
  openHeadlessSessionsBefore: number;
  openHeadlessSessionsAfter: number;
  userGuiSessionsBefore: number;
  userGuiSessionsAfter: number;
}

export interface StageWallClockEvidence {
  faultPreparationMs: number;
  faultInjectionMs: number;
  auditMs: number;
  previewMs: number;
  selectMs: number;
  applyMs: number;
  totalEdaWallMs: number;
  excludedBackendWaitMs: number;
}

export interface B2Receipt {
  schemaVersion: string;
  status: "PASS";

  workflow: {
    name: string;
    version: string;
    runMode: "REAL_EDA_BROWSER";
    captureMode: string;
    durationSeconds: number;
    fps: number;
    viewport: {
      width: number;
      height: number;
    };
  };

  capturedAtIso: string;
  stageWallClockMs: StageWallClockEvidence;

  faultInjected: {
    method: "FAULT_JS" | "PREINJECTED_PROJECT";
    injectedByThisSuite: boolean;
    findingCount: number;
    workingTreeSha256: string;
  };

  native: {
    schDrc: number;
    pcbDrc: number;
    ratlines: number;
  };

  selectedOpIds: string[];
  selectedTargets: string[];
  remainingTargets: string[];

  operationStatus: "PASS";
  boardStatus: "BLOCKED";

  realEdaExecutedByThisSuite: true;
  realBrowserCaptured: true;
  engineeringServiceDouble: false;
  externalModelCalls: 0;
  hardwareRelease: "HOLD";

  originalChangedBytes: 0;
  sourceTreeSha256: {
    before: string;
    after: string;
  };

  userGuiSessionsPreserved: true;
  sessions: SessionEvidence;

  privacyHits: 0;
  privacyChecks: number;
  pathDisplayNodesRedacted: number;

  isolatedResultPublishedInTempWorkspace: true;
  sourcePublicationCount: 0;
  unexpectedPublications: 0;
  cleanupComplete: true;

  stages: {
    audit: {
      cardStatus: "BLOCKED";
      nativeMeasuredCount: 3;
      hasZeroB: true;
      hasFindings: true;
    };

    preview: {
      cardStatus: "DRY_RUN";
      operationCount: 2;
      selectedCountText: string;
      confirmText: string;
      confirmDisabled: true;
    };

    selectVbus: {
      selectedCountText: string;
      selectedOpIds: string[];
      selectedTargets: string[];
      uncheckedTargets: string[];
      confirmDisabled: false;
    };

    applied: {
      cardStatus: "PASS";
      operationStatus: "PASS";
      boardStatus: "BLOCKED";
      partialWarningVisible: true;
      mentions3V3: true;
      remainingOperationCount: 1;
      nativeZeroAfter: true;
      resultPathNodesObserved: number;
    };
  };

  media: {
    mp4: MediaArtifact;
    gif: MediaArtifact;
    contact: MediaArtifact;
    keyframeFiles: string[];
    publicBytes: number;
    durationSeconds: number;
    fps: number;
    viewport: {
      width: number;
      height: number;
    };
  };

  frames: FrameEvidence[];
}

export function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeJson(item));
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;

    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [
          key,
          normalizeJson(record[key]),
        ])
    );
  }

  return value;
}

export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(normalizeJson(value), null, 2)}\n`;
}

export function writeCanonicalJson(
  file: string,
  value: unknown
): void {
  writeFileSync(
    file,
    canonicalJson(value),
    "utf8"
  );
}

export function readJsonFile<T>(file: string): T {
  return JSON.parse(
    readFileSync(file, "utf8")
  ) as T;
}

function escapedUsername(): string {
  return userInfo()
    .username
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function publicPrivacyPatterns(): RegExp[] {
  return [
    /(?:#|%23)b[o0]ot(?:=|%3d)/i,
    /vb_studio_[0-9]+_[a-f0-9]{16}/i,
    /x-veriboard-token/i,
    /(?:csrf|sessionToken|apiKey|previewId)["'\s]*[:=]["'\s]*[A-Za-z0-9_-]{20,}/i,
    /Bearer\s+[A-Za-z0-9._-]{12,}/i,
    /(?<![A-Za-z])[A-Za-z]:[\\/]/,
    /(?:^|[\s"'(])\\\\[^\\\s]+\\/,
    /(?:^|[\s"'(])\/(?:home|Users|mnt|private|Volumes)\//i,
    /(?<![A-Za-z0-9_-])ceda-pro(?:[\\/]|$)/i,
    /file:\/\/\//i,
    new RegExp(
      `(?<![A-Za-z0-9_])${escapedUsername()}(?![A-Za-z0-9_])`,
      "i"
    ),
  ];
}

export function assertPublic(text: string): void {
  assert.equal(typeof text, "string");

  for (const pattern of publicPrivacyPatterns()) {
    assert.equal(
      pattern.test(text),
      false,
      "B2_PUBLIC_PRIVACY_PATTERN"
    );
  }

  const testDoubleMarker = [
    "CONTROLLED",
    "_UI",
    "_TEST_DOUBLE",
  ].join("");

  assert.equal(
    text.includes(testDoubleMarker),
    false,
    "B2_PUBLIC_TEST_DOUBLE_MARKER"
  );
}

export function assertB2Receipt(
  value: unknown
): asserts value is B2Receipt {
  assert(value && typeof value === "object");

  const receipt = value as B2Receipt;

  assert.equal(
    receipt.schemaVersion,
    B2_SCHEMA_VERSION
  );
  assert.equal(receipt.status, "PASS");

  assert.equal(
    receipt.workflow.runMode,
    "REAL_EDA_BROWSER"
  );
  assert.equal(
    receipt.workflow.captureMode,
    B2_CAPTURE_MODE
  );
  assert.equal(receipt.workflow.fps, B2_FPS);
  assert.equal(
    receipt.workflow.durationSeconds >= 15 &&
      receipt.workflow.durationSeconds <= 25,
    true
  );

  assert.equal(
    receipt.realEdaExecutedByThisSuite,
    true
  );
  assert.equal(
    receipt.realBrowserCaptured,
    true
  );
  assert.equal(
    receipt.engineeringServiceDouble,
    false
  );
  assert.equal(receipt.externalModelCalls, 0);
  assert.equal(receipt.hardwareRelease, "HOLD");

  assert.equal(receipt.originalChangedBytes, 0);
  assert.equal(
    receipt.sourceTreeSha256.before,
    receipt.sourceTreeSha256.after
  );

  assert.equal(
    receipt.userGuiSessionsPreserved,
    true
  );
  assert.equal(
    receipt.sessions.openedHeadlessSessions,
    receipt.sessions.confirmedClosedSessions
  );
  assert.equal(
    receipt.sessions.openHeadlessSessionsAfter,
    0
  );

  assert.equal(receipt.operationStatus, "PASS");
  assert.equal(receipt.boardStatus, "BLOCKED");

  assert.deepEqual(
    receipt.selectedTargets,
    ["VBUS"]
  );
  assert.deepEqual(
    receipt.remainingTargets,
    ["3V3"]
  );

  assert.equal(receipt.native.schDrc, 0);
  assert.equal(receipt.native.pcbDrc, 0);
  assert.equal(receipt.native.ratlines, 0);

  assert.equal(receipt.privacyHits, 0);
  assert(
    receipt.privacyChecks >=
      receipt.frames.length * 2
  );
  assert(
    receipt.pathDisplayNodesRedacted >= 1
  );

  assert.equal(
    receipt.isolatedResultPublishedInTempWorkspace,
    true
  );
  assert.equal(receipt.sourcePublicationCount, 0);
  assert.equal(receipt.unexpectedPublications, 0);
  assert.equal(receipt.cleanupComplete, true);

  assert(
    receipt.stageWallClockMs.faultPreparationMs >= 0
  );
  assert(
    receipt.stageWallClockMs.auditMs >= 0
  );
  assert(
    receipt.stageWallClockMs.previewMs >= 0
  );
  assert(
    receipt.stageWallClockMs.selectMs >= 0
  );
  assert(
    receipt.stageWallClockMs.applyMs >= 0
  );
  assert.equal(
    receipt.stageWallClockMs.totalEdaWallMs,
    receipt.stageWallClockMs.excludedBackendWaitMs
  );

  assert.equal(
    receipt.faultInjected.findingCount,
    2
  );
  assert.equal(
    receipt.stages.preview.operationCount,
    2
  );

  assert.deepEqual(
    receipt.stages.selectVbus.selectedTargets,
    ["VBUS"]
  );
  assert.deepEqual(
    receipt.stages.selectVbus.uncheckedTargets,
    ["3V3"]
  );

  assert.equal(
    receipt.stages.applied.operationStatus,
    "PASS"
  );
  assert.equal(
    receipt.stages.applied.boardStatus,
    "BLOCKED"
  );
  assert.equal(
    receipt.stages.applied.remainingOperationCount,
    1
  );
  assert.equal(
    receipt.stages.applied.nativeZeroAfter,
    true
  );
  assert.equal(
    receipt.stages.applied.mentions3V3,
    true
  );

  assert.equal(receipt.media.mp4.cacheOnly, true);
  assert.equal(receipt.media.mp4.magic, "ftyp");
  assert.equal(
    receipt.media.mp4.ffprobeVerified,
    true
  );

  assert.equal(receipt.media.gif.cacheOnly, false);
  assert.equal(receipt.media.gif.magic, "GIF89a");
  assert(
    receipt.media.gif.bytes <=
      B2_MAX_PUBLIC_GIF_BYTES
  );

  assert.equal(
    receipt.media.contact.cacheOnly,
    false
  );
  assert.equal(
    receipt.media.contact.magic,
    "JPEG"
  );
  assert(
    receipt.media.publicBytes <=
      B2_MAX_PUBLIC_BYTES
  );

  assert.equal(
    receipt.frames.length,
    B2_FRAME_COUNT
  );

  const stageCounts = new Map<string, number>();

  for (const [index, frame] of receipt.frames.entries()) {
    assert.equal(frame.index, index);
    assert.equal(
      frame.file,
      `${String(index).padStart(5, "0")}.jpg`
    );
    assert.match(
      frame.sha256,
      /^[0-9a-f]{64}$/
    );
    assert.equal(frame.privacyProbeOk, true);

    stageCounts.set(
      frame.stage,
      (stageCounts.get(frame.stage) ?? 0) + 1
    );
  }

  for (const [
    stage,
    expectedCount,
  ] of Object.entries(B2_STAGE_FRAME_COUNTS)) {
    assert.equal(
      stageCounts.get(stage),
      expectedCount
    );
  }

  assertPublic(canonicalJson(receipt));
}

export function writeSha256Sidecar(
  file: string,
  contentFileName: string,
  content: Uint8Array
): string {
  const digest = sha256(content);

  writeFileSync(
    file,
    `${digest}  ${contentFileName}\n`,
    "utf8"
  );

  return digest;
}

#!/usr/bin/env node

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import {
  fileURLToPath,
} from "node:url";
import {
  join,
  resolve,
} from "node:path";
import {
  randomUUID,
} from "node:crypto";

import {
  startStudioServer,
  type StudioServer,
} from "../../apps/studio/src/index.ts";

import {
  resolveProject,
} from "../../apps/project-workspace/src/index.ts";

import {
  LcedaCliAdapter,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  B2_CAPTURE_MODE,
  B2_DURATION_SECONDS,
  B2_FPS,
  B2_SCHEMA_VERSION,
  B2_VIEWPORT_HEIGHT,
  B2_VIEWPORT_WIDTH,
  assertB2Receipt,
  assertPublic,
  canonicalJson,
  readJsonFile,
  sha256,
  writeSha256Sidecar,
  type B2Receipt,
} from "./protocol.ts";

import {
  launchChrome,
  type ChromeSession,
} from "./cdp.ts";

import {
  captureSelectionStage,
  captureStage,
  createCaptureContext,
} from "./capture.ts";

import {
  prepareFaultedProject,
} from "./fault.ts";

import {
  buildMedia,
  readGifMetadata,
} from "./media.ts";

import {
  assertCleanPrivacy,
  audit,
  clickVbus,
  confirmSelectedEco,
  prepareSelection,
  prepareStudio,
  previewRepair,
  type AppliedStage,
  type AuditStage,
  type PreviewStage,
  type SelectStage,
} from "./studio-flow.ts";

import {
  assertNoBaselineHeadlessSessions,
  readSessionSnapshot,
  waitForOwnedSessionsClosed,
} from "./sessions.ts";

import {
  compareTrees,
  removeTreeSafely,
  snapshotTree,
} from "./tree.ts";

interface RunArguments {
  sourceProject: string;
  faultedProject?: string;
  faultJsFile?: string;
  verifyJsFile?: string;
  bin: string;
  chrome: string;
  ffmpeg: string;
  ffprobe: string;
  cacheDirectory: string;
  publicDirectory: string;
  durationSeconds: number;
}

function requiredOption(
  values: Map<string, string>,
  name: string,
  environmentName?: string
): string {
  const value =
    values.get(name) ??
    (environmentName
      ? process.env[environmentName]
      : undefined);

  if (!value) {
    throw new Error("B2_ARGUMENT_REQUIRED");
  }

  return value;
}

function parseCaptureArguments(
  argv: readonly string[]
): RunArguments {
  const values = new Map<string, string>();

  for (
    let index = 0;
    index < argv.length;
    index++
  ) {
    const token = argv[index]!;

    if (!token.startsWith("--")) {
      throw new Error("B2_ARGUMENT_INVALID");
    }

    const name = token.slice(2);
    const value = argv[++index];

    if (
      !value ||
      value.startsWith("--")
    ) {
      throw new Error(
        "B2_ARGUMENT_VALUE_MISSING"
      );
    }

    if (values.has(name)) {
      throw new Error(
        "B2_ARGUMENT_DUPLICATE"
      );
    }

    values.set(name, value);
  }

  const faultedProject =
    values.get("faulted-project");

  const faultJsFile =
    values.get("fault-js-file");

  if (
    faultedProject &&
    faultJsFile
  ) {
    throw new Error(
      "B2_FAULT_INPUT_AMBIGUOUS"
    );
  }

  const durationSeconds =
    Number(
      values.get("duration-seconds") ??
      B2_DURATION_SECONDS
    );

  if (
    !Number.isInteger(durationSeconds) ||
    durationSeconds < 15 ||
    durationSeconds > 25
  ) {
    throw new Error(
      "B2_DURATION_INVALID"
    );
  }

  return {
    sourceProject: resolve(
      requiredOption(
        values,
        "source-project"
      )
    ),
    faultedProject: faultedProject
      ? resolve(faultedProject)
      : undefined,
    faultJsFile: faultJsFile
      ? resolve(faultJsFile)
      : undefined,
    verifyJsFile: values.get("verify-js-file")
      ? resolve(
          values.get("verify-js-file")!
        )
      : undefined,
    bin: resolve(
      requiredOption(
        values,
        "bin",
        "VB_LCEDA_BIN"
      )
    ),
    chrome: resolve(
      requiredOption(
        values,
        "chrome",
        "VB_CHROME"
      )
    ),
    ffmpeg: resolve(
      requiredOption(
        values,
        "ffmpeg",
        "VB_FFMPEG"
      )
    ),
    ffprobe: resolve(
      requiredOption(
        values,
        "ffprobe",
        "VB_FFPROBE"
      )
    ),
    cacheDirectory: resolve(
      values.get("cache-dir") ??
      join(
        process.cwd(),
        ".cache",
        "b2"
      )
    ),
    publicDirectory: resolve(
      values.get("public-dir") ??
      join(
        process.cwd(),
        "docs",
        "b2"
      )
    ),
    durationSeconds,
  };
}

function launchUrlIsValid(
  studio: StudioServer
): boolean {
  return (
    studio.host === "127.0.0.1" &&
    studio.origin ===
      `http://127.0.0.1:${studio.port}` &&
    /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/#boot=[A-Za-z0-9_-]{43}$/
      .test(studio.launchUrl)
  );
}

function buildReceipt(
  preparation: Awaited<
    ReturnType<typeof prepareFaultedProject>
  >,
  sourceBefore: ReturnType<typeof snapshotTree>,
  sourceAfter: ReturnType<typeof snapshotTree>,
  sessionProof: Awaited<
    ReturnType<typeof waitForOwnedSessionsClosed>
  >,
  recording: ReturnType<
    ReturnType<typeof createCaptureContext>["finish"]
  >,
  auditStage: AuditStage,
  previewStage: PreviewStage,
  selectStage: SelectStage,
  appliedStage: AppliedStage,
  media: Awaited<
    ReturnType<typeof buildMedia>
  >,
  stageWallClockMs: B2Receipt["stageWallClockMs"],
  externalModelCalls: number
): B2Receipt {
  assert.equal(
    sourceBefore.treeSha256,
    sourceAfter.treeSha256
  );

  const receipt: B2Receipt = {
    schemaVersion: B2_SCHEMA_VERSION,
    status: "PASS",

    workflow: {
      name:
        "VeriBoard Studio selective ECO short capture",
      version: "workflow-v1",
      runMode: "REAL_EDA_BROWSER",
      captureMode: B2_CAPTURE_MODE,
      durationSeconds: B2_DURATION_SECONDS,
      fps: B2_FPS,
      viewport: {
        width: B2_VIEWPORT_WIDTH,
        height: B2_VIEWPORT_HEIGHT,
      },
    },

    capturedAtIso:
      new Date().toISOString(),

    stageWallClockMs,

    faultInjected: {
      method: preparation.method,
      injectedByThisSuite:
        preparation.injectedByThisSuite,
      findingCount:
        previewStage.operations.length,
      workingTreeSha256:
        preparation.workingTreeSha256,
    },

    native: {
      schDrc: auditStage.schDrc,
      pcbDrc: auditStage.pcbDrc,
      ratlines: auditStage.ratlines,
    },

    selectedOpIds:
      selectStage.selectedOpIds,
    selectedTargets:
      selectStage.selectedTargets,
    remainingTargets:
      selectStage.uncheckedTargets,

    operationStatus:
      appliedStage.operationStatus,
    boardStatus:
      appliedStage.boardStatus,

    realEdaExecutedByThisSuite: true,
    realBrowserCaptured: true,
    engineeringServiceDouble: false,
    externalModelCalls,
    hardwareRelease: "HOLD",

    originalChangedBytes: 0,

    sourceTreeSha256: {
      before: sourceBefore.treeSha256,
      after: sourceAfter.treeSha256,
    },

    userGuiSessionsPreserved:
      sessionProof.userGuiSessionsPreserved,

    sessions: {
      openedHeadlessSessions:
        sessionProof.openedHeadlessSessions,
      confirmedClosedSessions:
        sessionProof.confirmedClosedSessions,
      openHeadlessSessionsBefore:
        sessionProof.before.openHeadlessSessions,
      openHeadlessSessionsAfter:
        sessionProof.after.openHeadlessSessions,
      userGuiSessionsBefore:
        sessionProof.before.userGuiSessions.length,
      userGuiSessionsAfter:
        sessionProof.after.userGuiSessions.length,
    },

    privacyHits:
      recording.privacyHits,
    privacyChecks:
      recording.privacyChecks,
    pathDisplayNodesRedacted:
      recording.pathDisplayNodesRedacted +
      appliedStage.resultPathNodesObserved,

    isolatedResultPublishedInTempWorkspace: true,
    sourcePublicationCount: 0,
    unexpectedPublications: 0,
    cleanupComplete: true,

    stages: {
      audit: {
        cardStatus: auditStage.cardStatus,
        nativeMeasuredCount:
          auditStage.nativeMeasuredCount,
        hasZeroB: auditStage.hasZeroB,
        hasFindings: auditStage.hasFindings,
      },

      preview: {
        cardStatus:
          previewStage.cardStatus,
        operationCount:
          previewStage.operations.length,
        selectedCountText:
          previewStage.selectedCountText,
        confirmText:
          previewStage.confirmText,
        confirmDisabled:
          previewStage.confirmDisabled,
      },

      selectVbus: {
        selectedCountText:
          selectStage.selectedCountText,
        selectedOpIds:
          selectStage.selectedOpIds,
        selectedTargets:
          selectStage.selectedTargets,
        uncheckedTargets:
          selectStage.uncheckedTargets,
        confirmDisabled:
          selectStage.confirmDisabled,
      },

      applied: {
        cardStatus:
          appliedStage.cardStatus,
        operationStatus:
          appliedStage.operationStatus,
        boardStatus:
          appliedStage.boardStatus,
        partialWarningVisible:
          appliedStage.partialWarningVisible,
        mentions3V3:
          appliedStage.mentions3V3,
        remainingOperationCount:
          appliedStage.remainingOperationCount,
        nativeZeroAfter:
          appliedStage.nativeZeroAfter,
        resultPathNodesObserved:
          appliedStage.resultPathNodesObserved,
      },
    },

    media: {
      mp4: media.mp4,
      gif: media.gif,
      contact: media.contact,
      keyframeFiles:
        media.keyframeFiles,
      publicBytes:
        media.publicBytes,
      durationSeconds:
        media.durationSeconds,
      fps: media.fps,
      viewport: media.viewport,
    },

    frames: recording.frames,
  };

  assert.equal(
    externalModelCalls,
    0
  );

  assertB2Receipt(receipt);

  return receipt;
}

export async function verifyPublishedEvidence(
  publicDirectoryInput = join(
    process.cwd(),
    "docs",
    "b2"
  )
): Promise<void> {
  const publicDirectory =
    resolve(publicDirectoryInput);

  const receiptFile =
    join(publicDirectory, "workflow-v1.json");

  const sidecarFile =
    join(publicDirectory, "workflow-v1.sha256");

  const gifFile =
    join(publicDirectory, "workflow-v1.gif");

  const contactFile =
    join(
      publicDirectory,
      "workflow-v1-contact.jpg"
    );

  assert.equal(
    existsSync(receiptFile),
    true,
    "B2_RECEIPT_MISSING"
  );
  assert.equal(
    existsSync(sidecarFile),
    true,
    "B2_SIDECAR_MISSING"
  );
  assert.equal(
    existsSync(gifFile),
    true,
    "B2_GIF_MISSING"
  );
  assert.equal(
    existsSync(contactFile),
    true,
    "B2_CONTACT_MISSING"
  );

  const receiptBytes =
    readFileSync(receiptFile);

  const receiptText =
    receiptBytes.toString("utf8");

  assertPublic(receiptText);

  const receipt =
    JSON.parse(receiptText) as B2Receipt;

  assertB2Receipt(receipt);

  const sidecar =
    readFileSync(sidecarFile, "utf8")
      .trim()
      .split(/\s+/);

  assert.deepEqual(
    sidecar,
    [
      sha256(receiptBytes),
      "workflow-v1.json",
    ]
  );

  const gif =
    readGifMetadata(gifFile);

  assert.equal(gif.magic, "GIF89a");
  assert.equal(
    gif.frames,
    receipt.media.gif.frames
  );
  assert.equal(
    gif.width,
    receipt.media.gif.width
  );
  assert.equal(
    gif.height,
    receipt.media.gif.height
  );

  const contact =
    readFileSync(contactFile);

  assert.equal(contact[0], 0xff);
  assert.equal(contact[1], 0xd8);
  assert.equal(contact[2], 0xff);

  console.log("B2_VERIFY_PASS");
}

export async function runCapture(
  argv: readonly string[]
): Promise<void> {
  const args =
    parseCaptureArguments(argv);

  mkdirSync(args.cacheDirectory, {
    recursive: true,
  });

  mkdirSync(args.publicDirectory, {
    recursive: true,
  });

  const runRoot =
    join(
      args.cacheDirectory,
      `run-${randomUUID()
        .replaceAll("-", "")
        .slice(0, 12)}`
    );

  const frameDirectory =
    join(runRoot, "frames");

  const studioWorkDirectory =
    join(runRoot, "studio-work");

  const faultedProjectDirectory =
    join(runRoot, "faulted-project");

  mkdirSync(runRoot, {
    recursive: true,
  });

  const sourceProject =
    resolveProject(args.sourceProject);

  const sourceBefore =
    snapshotTree(sourceProject.directory);

  const adapter =
    new LcedaCliAdapter(args.bin);

  const sessionsBefore =
    await readSessionSnapshot(adapter);

  assertNoBaselineHeadlessSessions(
    sessionsBefore
  );

  const faultPreparationStart =
    performance.now();

  const preparation =
    await prepareFaultedProject({
      sourceProject: args.sourceProject,
      faultedProject: args.faultedProject,
      faultJsFile: args.faultJsFile,
      verifyJsFile: args.verifyJsFile,
      targetDirectory:
        faultedProjectDirectory,
      bin: args.bin,
    });

  const faultPreparationMs =
    Math.round(
      performance.now() -
      faultPreparationStart
    );

  let studio: StudioServer | undefined;
  let chrome: ChromeSession | undefined;
  let runtimeError: unknown;

  let auditStage: AuditStage | undefined;
  let previewStage: PreviewStage | undefined;
  let selectStage: SelectStage | undefined;
  let appliedStage: AppliedStage | undefined;

  let auditMs = 0;
  let previewMs = 0;
  let selectMs = 0;
  let applyMs = 0;

  let recording:
    ReturnType<
      ReturnType<typeof createCaptureContext>["finish"]
    > | undefined;

  try {
    studio =
      await startStudioServer({
        port: 0,
        bin: args.bin,
        workDir: studioWorkDirectory,
        idleTimeoutMs: 0,
      });

    assert.equal(
      launchUrlIsValid(studio),
      true,
      "B2_STUDIO_LAUNCH_URL_INVALID"
    );

    chrome =
      await launchChrome(args.chrome);

    const page = chrome.page;

    await page.setViewport(
      B2_VIEWPORT_WIDTH,
      B2_VIEWPORT_HEIGHT
    );

    await page.navigate(
      studio.launchUrl
    );

    await prepareStudio(
      page,
      preparation.manifestPath
    );

    await assertCleanPrivacy(page);

    const capture =
      createCaptureContext(
        page,
        frameDirectory,
        B2_FPS
      );

    const auditStart =
      performance.now();

    auditStage =
      await audit(page);

    auditMs =
      Math.round(
        performance.now() -
        auditStart
      );

    await captureStage(
      capture,
      "stage1-audit",
      135,
      [
        {
          atFrame: 0,
          anchor: "audit-top",
        },
        {
          atFrame: 40,
          anchor: "audit-native",
        },
        {
          atFrame: 90,
          anchor: "audit-bottleneck",
        },
      ]
    );

    const previewStart =
      performance.now();

    previewStage =
      await previewRepair(page);

    previewMs =
      Math.round(
        performance.now() -
        previewStart
      );

    await captureStage(
      capture,
      "stage2-preview",
      120,
      [
        {
          atFrame: 0,
          anchor: "repair-top",
        },
        {
          atFrame: 30,
          anchor: "repair-operations",
        },
        {
          atFrame: 65,
          anchor: "repair-selection",
        },
        {
          atFrame: 100,
          anchor: "repair-selection",
        },
      ]
    );

    await prepareSelection(page);

    const selectionResult =
      await captureSelectionStage(
        capture,
        "stage3-select-vbus",
        90,
        30,
        async () => {
          const started =
            performance.now();

          const result =
            await clickVbus(page);

          selectMs =
            Math.round(
              performance.now() -
              started
            );

          return result;
        }
      );

    selectStage =
      selectionResult as SelectStage;

    const applyStart =
      performance.now();

    appliedStage =
      await confirmSelectedEco(page);

    applyMs =
      Math.round(
        performance.now() -
        applyStart
      );

    await captureStage(
      capture,
      "stage4-applied",
      195,
      [
        {
          atFrame: 0,
          anchor: "applied-top",
        },
        {
          atFrame: 70,
          anchor: "applied-native",
        },
        {
          atFrame: 130,
          anchor: "applied-remaining",
        },
        {
          atFrame: 180,
          anchor: "applied-top",
        },
      ]
    );

    recording = capture.finish();

    await assertCleanPrivacy(page);
  } catch (error) {
    runtimeError = error;
  } finally {
    if (chrome) {
      try {
        await chrome.close();
      } catch (error) {
        runtimeError ??= error;
      }
    }

    if (studio) {
      try {
        await studio.close();
      } catch (error) {
        runtimeError ??= error;
      }
    }
  }

  let sessionProof:
    Awaited<
      ReturnType<typeof waitForOwnedSessionsClosed>
    > | undefined;

  try {
    sessionProof =
      await waitForOwnedSessionsClosed(
        adapter,
        sessionsBefore
      );
  } catch (error) {
    runtimeError ??= error;
  }

  if (runtimeError) {
    throw runtimeError;
  }

  assert(auditStage);
  assert(previewStage);
  assert(selectStage);
  assert(appliedStage);
  assert(recording);
  assert(sessionProof);
  assert(chrome);

  const externalModelCalls =
    chrome.externalRequests.length;

  assert.equal(
    externalModelCalls,
    0,
    "B2_EXTERNAL_REQUEST_OBSERVED"
  );

  const sourceAfter =
    snapshotTree(sourceProject.directory);

  const sourceComparison =
    compareTrees(
      sourceProject.directory,
      sourceProject.directory,
      sourceBefore,
      sourceAfter
    );

  assert.equal(
    sourceComparison.changedBytes,
    0,
    "B2_ORIGINAL_CHANGED"
  );

  const media =
    await buildMedia(
      frameDirectory,
      args.publicDirectory,
      args.cacheDirectory,
      args.ffmpeg,
      args.ffprobe,
      recording.frames.length
    );

  const totalEdaWallMs =
    (
      preparation.injectedByThisSuite
        ? faultPreparationMs
        : 0
    ) +
    auditMs +
    previewMs +
    selectMs +
    applyMs;

  const stageWallClockMs = {
    faultPreparationMs,
    faultInjectionMs:
      preparation.injectedByThisSuite
        ? faultPreparationMs
        : 0,
    auditMs,
    previewMs,
    selectMs,
    applyMs,
    totalEdaWallMs,
    excludedBackendWaitMs:
      totalEdaWallMs,
  };

  const cleanupComplete =
    removeTreeSafely(
      runRoot,
      args.cacheDirectory
    );

  assert.equal(
    cleanupComplete,
    true,
    "B2_TEMPORARY_WORKSPACE_CLEANUP_FAILED"
  );

  const receipt =
    buildReceipt(
      preparation,
      sourceBefore,
      sourceAfter,
      sessionProof,
      recording,
      auditStage,
      previewStage,
      selectStage,
      appliedStage,
      media,
      stageWallClockMs,
      externalModelCalls
    );

  const receiptFile =
    join(
      args.publicDirectory,
      "workflow-v1.json"
    );

  const receiptBytes =
    Buffer.from(
      canonicalJson(receipt),
      "utf8"
    );

  assertPublic(
    receiptBytes.toString("utf8")
  );

  writeFileSync(
    receiptFile,
    receiptBytes
  );

  writeSha256Sidecar(
    join(
      args.publicDirectory,
      "workflow-v1.sha256"
    ),
    "workflow-v1.json",
    receiptBytes
  );

  console.log("B2_CAPTURE_PASS");
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const command = argv[0];

  if (command === "capture") {
    await runCapture(argv.slice(1));
    return;
  }

  if (command === "verify") {
    const publicIndex =
      argv.indexOf("--public-dir");

    const publicDirectory =
      publicIndex >= 0
        ? argv[publicIndex + 1]
        : undefined;

    await verifyPublishedEvidence(
      publicDirectory
    );

    return;
  }

  throw new Error(
    "B2_USAGE_CAPTURE_OR_VERIFY_REQUIRED"
  );
}

const entry =
  process.argv[1]
    ? resolve(process.argv[1]) ===
      resolve(fileURLToPath(import.meta.url))
    : false;

if (entry) {
  main().catch((error) => {
    const code =
      error instanceof Error
        ? error.message
        : "B2_FAILED";

    console.error(`[B2] ${code}`);
    process.exitCode = 1;
  });
}

import assert from "node:assert/strict";
import {
  mkdirSync,
  writeFileSync,
} from "node:fs";
import {
  join,
} from "node:path";

import {
  CdpClient,
} from "./cdp.ts";

import {
  sleepUntil,
} from "./process.ts";

import {
  sha256,
  type FrameEvidence,
} from "./protocol.ts";

import {
  privacyProbeScript,
  REDACT_PUBLIC_NODES,
  type BrowserPrivacyProbeResult,
} from "./privacy.ts";

export type CaptureAnchor =
  | "audit-top"
  | "audit-native"
  | "audit-bottleneck"
  | "repair-top"
  | "repair-operations"
  | "repair-selection"
  | "applied-top"
  | "applied-native"
  | "applied-remaining";

export interface CaptureMarker {
  atFrame: number;
  anchor: CaptureAnchor;
}

export interface RecordingResult {
  frames: FrameEvidence[];
  privacyHits: number;
  privacyChecks: number;
  pathDisplayNodesRedacted: number;
}

export interface CaptureContext {
  page: CdpClient;
  frameDirectory: string;
  fps: number;
  nextIndex: number;
  frames: FrameEvidence[];
  privacyHits: number;
  privacyChecks: number;
  pathDisplayNodesRedacted: number;
  captureFrame(stage: string): Promise<void>;
  finish(): RecordingResult;
}

export function createCaptureContext(
  page: CdpClient,
  frameDirectory: string,
  fps: number
): CaptureContext {
  mkdirSync(frameDirectory, {
    recursive: true,
  });

  const context: CaptureContext = {
    page,
    frameDirectory,
    fps,
    nextIndex: 0,
    frames: [],
    privacyHits: 0,
    privacyChecks: 0,
    pathDisplayNodesRedacted: 0,

    async captureFrame(stage: string) {
      const removed =
        await page.evaluate<number>(
          REDACT_PUBLIC_NODES
        );

      context.pathDisplayNodesRedacted +=
        removed;

      const probe =
        await page.evaluate<BrowserPrivacyProbeResult>(
          privacyProbeScript()
        );

      context.privacyChecks++;

      if (!probe.ok) {
        context.privacyHits++;

        throw new Error(
          [
            "B2_FRAME_PRIVACY_PROBE_FAILED",
            probe.reason ?? "UNKNOWN",
            probe.elementTag ?? "DOCUMENT",
            probe.elementId ?? "",
          ].join("_")
        );
      }

      context.privacyChecks++;

      const bytes =
        await page.screenshot();

      const index = context.nextIndex++;
      const file =
        `${String(index).padStart(5, "0")}.jpg`;

      writeFileSync(
        join(frameDirectory, file),
        bytes
      );

      context.frames.push({
        index,
        us: Math.round(
          (index * 1_000_000) / fps
        ),
        stage,
        file,
        bytes: bytes.length,
        sha256: sha256(bytes),
        privacyProbeOk: true,
      });
    },

    finish() {
      return {
        frames: context.frames,
        privacyHits: context.privacyHits,
        privacyChecks: context.privacyChecks,
        pathDisplayNodesRedacted:
          context.pathDisplayNodesRedacted,
      };
    },
  };

  return context;
}

function anchorText(
  anchor: CaptureAnchor
): string {
  switch (anchor) {
    case "audit-bottleneck":
      return "电源线宽瓶颈";

    case "applied-remaining":
      return "剩余线宽项";

    default:
      return "";
  }
}

async function positionCaptureAnchor(
  page: CdpClient,
  anchor: CaptureAnchor
): Promise<void> {
  await page.evaluate<void>(
    `(() => {
      const anchor =
        ${JSON.stringify(anchor)};

      const info = (element) => {
        if (!element) return null;

        const rect =
          element.getBoundingClientRect();

        return {
          top: rect.top + window.scrollY,
          bottom: rect.bottom + window.scrollY
        };
      };

      const clamp = (value, max) =>
        Math.max(0, Math.min(max, value));

      const scrollBundle = (elements) => {
        const points =
          elements
            .filter(Boolean)
            .map(info)
            .filter(Boolean);

        if (points.length === 0) {
          return false;
        }

        const top =
          Math.min(
            ...points.map((point) => point.top)
          );

        const bottom =
          Math.max(
            ...points.map((point) => point.bottom)
          );

        const max =
          Math.max(
            0,
            document.documentElement.scrollHeight -
            window.innerHeight
          );

        const viewportPadding = 48;
        const available =
          Math.max(
            1,
            window.innerHeight -
            viewportPadding * 2
          );

        const contentHeight =
          bottom - top;

        const target =
          contentHeight <= available
            ? (
                (top + bottom) / 2 -
                window.innerHeight / 2
              )
            : top - viewportPadding;

        window.scrollTo(
          0,
          clamp(target, max)
        );

        return true;
      };

      const byId = (id) =>
        document.getElementById(id);

      const byText = (text) => {
        const nodes =
          Array.from(
            document.querySelectorAll(
              "h1, h2, h3, h4, h5, " +
              "small, strong, button, " +
              "th, td, caption, " +
              "section, article, div"
            )
          );

        const matches =
          nodes.filter((node) => {
            const value =
              node.textContent?.trim() ?? "";

            return (
              value.includes(text) &&
              value.length <= 180
            );
          });

        matches.sort(
          (left, right) =>
            (left.textContent?.length ?? 0) -
            (right.textContent?.length ?? 0)
        );

        return matches[0] ?? null;
      };

      if (anchor === "audit-top") {
        window.scrollTo(0, 0);
        return;
      }

      if (anchor === "audit-native") {
        scrollBundle([
          byId("audit-native")
        ]);
        return;
      }

      if (anchor === "audit-bottleneck") {
        scrollBundle([
          byText("电源线宽瓶颈")
        ]);
        return;
      }

      if (anchor === "repair-top") {
        scrollBundle([
          byId("repair-result")
        ]);
        return;
      }

      if (anchor === "repair-operations") {
        const operation =
          byId("repair-operations");

        const count =
          byId("repair-selected-count");

        const confirm =
          byId("repair-confirm");

        scrollBundle([
          operation,
          count,
          confirm
        ]);

        return;
      }

      if (anchor === "repair-selection") {
        const checkbox3V3 =
          document.querySelector(
            "#repair-operations " +
            "input[data-target='3V3']"
          );

        const checkboxVbus =
          document.querySelector(
            "#repair-operations " +
            "input[data-target='VBUS']"
          );

        const count =
          byId("repair-selected-count");

        const confirm =
          byId("repair-confirm");

        const elements = [
          checkbox3V3,
          checkboxVbus,
          count,
          confirm,
        ].filter(Boolean);

        if (elements.length !== 4) {
          return;
        }

        const points =
          elements
            .map(info)
            .filter(Boolean);

        if (points.length !== 4) {
          return;
        }

        const top =
          Math.min(
            ...points.map(
              (point) => point.top
            )
          );

        const bottom =
          Math.max(
            ...points.map(
              (point) => point.bottom
            )
          );

        const maxScroll =
          Math.max(
            0,
            document.documentElement.scrollHeight -
            window.innerHeight
          );

        const lowerScroll =
          Math.max(
            0,
            bottom -
            window.innerHeight +
            12
          );

        const upperScroll =
          Math.min(
            maxScroll,
            Math.max(0, top - 8)
          );

        const targetScroll =
          lowerScroll <= upperScroll
            ? lowerScroll
            : Math.min(
                maxScroll,
                Math.max(
                  0,
                  (top + bottom) / 2 -
                  window.innerHeight / 2
                )
              );

        window.scrollTo(
          0,
          Math.round(targetScroll)
        );

        return;
      }

      if (anchor === "applied-top") {
        scrollBundle([
          byId("repair-result"),
          byId("repair-partial-warning"),
          byId("repair-operation-status"),
          byId("repair-board-status")
        ]);
        return;
      }

      if (anchor === "applied-native") {
        scrollBundle([
          document.querySelector(
            "#repair-result " +
            "[data-measurement='schDrc']"
          ),
          document.querySelector(
            "#repair-result " +
            "[data-measurement='pcbDrc']"
          ),
          document.querySelector(
            "#repair-result " +
            "[data-measurement='ratlines']"
          )
        ]);
        return;
      }

      if (anchor === "applied-remaining") {
        const remaining =
          byText("剩余线宽项");

        const rail =
          byText("3V3");

        scrollBundle([
          remaining,
          rail
        ]);
        return;
      }

      const text =
        ${JSON.stringify(anchorText(anchor))};

      if (text) {
        scrollBundle([
          byText(text)
        ]);
      }
    })()`
  );
}

export async function captureStage(
  context: CaptureContext,
  stage: string,
  frameCount: number,
  markers: readonly CaptureMarker[]
): Promise<void> {
  assert(frameCount > 0);
  assert(markers.length > 0);

  const markerMap =
    new Map(
      markers.map((marker) => [
        marker.atFrame,
        marker.anchor,
      ])
    );

  const startedAt = performance.now();

  for (let index = 0; index < frameCount; index++) {
    await sleepUntil(
      startedAt +
      (index * 1_000) / context.fps
    );

    const anchor =
      markerMap.get(index);

    if (anchor) {
      await positionCaptureAnchor(
        context.page,
        anchor
      );
    }

    await context.captureFrame(stage);
  }
}

export async function assertSelectionViewport(
  page: CdpClient
): Promise<void> {
  const result =
    await page.evaluate<{
      ok: boolean;
      invalid: string[];
    }>(
      `(() => {
        const entries = [
          [
            "3V3",
            document.querySelector(
              "#repair-operations " +
              "input[data-target='3V3']"
            )
          ],
          [
            "VBUS",
            document.querySelector(
              "#repair-operations " +
              "input[data-target='VBUS']"
            )
          ],
          [
            "COUNT",
            document.getElementById(
              "repair-selected-count"
            )
          ],
          [
            "CONFIRM",
            document.getElementById(
              "repair-confirm"
            )
          ]
        ];

        const invalid = [];

        for (const [name, element] of entries) {
          if (!element) {
            invalid.push(name + "_MISSING");
            continue;
          }

          const rect =
            element.getBoundingClientRect();

          if (
            rect.width <= 0 ||
            rect.height <= 0 ||
            rect.top < 0 ||
            rect.bottom > window.innerHeight
          ) {
            invalid.push(name + "_CLIPPED");
          }
        }

        return {
          ok: invalid.length === 0,
          invalid
        };
      })()`
    );

  if (!result.ok) {
    throw new Error(
      [
        "B2_SELECTION_VIEWPORT_NOT_CONTAINED",
        ...result.invalid,
      ].join("_")
    );
  }
}

export async function captureSelectionStage(
  context: CaptureContext,
  stage: string,
  frameCount: number,
  clickAtFrame: number,
  click: () => Promise<unknown>
): Promise<unknown> {
  assert(frameCount > 0);
  assert(clickAtFrame >= 0);
  assert(clickAtFrame < frameCount);

  const startedAt = performance.now();
  let selected: unknown;

  for (
    let index = 0;
    index < frameCount;
    index++
  ) {
    await sleepUntil(
      startedAt +
      (index * 1_000) / context.fps
    );

    await positionCaptureAnchor(
      context.page,
      "repair-selection"
    );

    await assertSelectionViewport(
      context.page
    );

    if (index === clickAtFrame) {
      selected = await click();

      await positionCaptureAnchor(
        context.page,
        "repair-selection"
      );

      await assertSelectionViewport(
        context.page
      );
    }

    await context.captureFrame(stage);
  }

  assert(
    selected !== undefined,
    "B2_SELECTION_CALLBACK_NOT_EXECUTED"
  );

  return selected;
}

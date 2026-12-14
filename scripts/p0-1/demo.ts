import assert from "node:assert/strict";

import { createHash } from "node:crypto";

import { join } from "node:path";

import {
  REPORT_STYLE,
} from "../../packages/eco-engine/src/report-style.ts";

import {
  REPORT_CLIENT,
} from "../../packages/eco-engine/src/report-client.ts";

import {
  REPORT_PCB_CLIENT,
} from "../../packages/eco-engine/src/report-pcb-client.ts";

import {
  computeNetMetrics,
  computePlacementDelta,
  type PcbGeometricDiff,
} from "../../packages/eco-engine/src/pcb-diff.ts";

import {
  verifyTransactionalRollbackAudit,
  type TransactionalRollbackAudit,
} from "../../packages/eco-engine/src/rollback-drill.ts";

import {
  GUIDE_STYLE,
  GUIDE_HTML,
  GUIDE_CLIENT,
} from "./demo-guide.ts";

import {
  B02_DIR,
  CAPTURE_DIR,
  DEMO_NAME,
  PAGES_DIR,
  RELEASE_DIR,
  readRegular,
  sha256,
  writeStable,
} from "./common.ts";

export const SOURCE_PINS = Object.freeze({
  "verification-report.html":
    "3f49b02ce5e2bd3b58103857efefbb19d421aa30f88e15823c82e70fd2e6c9d9",

  "screenshots/pcb.png":
    "6c126bc4ca838d1c9a267827b194eaf46652e6f4069b33e6a470cff2a06bea4a",

  "screenshots/pcb-before.png":
    "2d2008959b838b5c446119cf20997c82a3b935fbfdfe69303bcceea35d7223f0",

  "screenshots/schematic.png":
    "f7ae0589bb88654ad571ec376becff25c30bc00ee349b7f2f803c36d33feb630",

  "screenshots/schematic-before.png":
    "e3287d241ef6faf9e202e7a253b75f75efd3d037ee393c16cdd88583db7e27e4",
});

type SourceName = keyof typeof SOURCE_PINS;

export type InputFiles = Record<SourceName, Buffer>;

interface DrcMetrics {
  nativeSchDrc: number;
  nativePcbDrc: number;
  ratlines: number;
  vemreTotal: number;
  vemreP0: number;
  vemreP1: number;
  vemreP2: number;
}

interface Violation {
  id: string;
  rule: string;
  severity: "P0" | "P1" | "P2";
  title: string;
  detail: string;
  affectedDesignators: string[];
  affectedNets: string[];
}

interface Clause {
  id: string;
  title: string;
  refs: string[];
  nets: string[];
  citationIds: string[];
}

interface Proposal {
  provider: string;
  actualModel: string;
  requestHash: string;
  llmMode: string;
  fromCache: boolean;
}

export interface DemoEvidence {
  schemaVersion: string;
  generatedAtIso: string;
  projectName: string;
  mode: string;
  benchmarkPassed: boolean;

  assets: Record<string, boolean>;

  drc: {
    before: DrcMetrics;
    after: DrcMetrics;
  };

  readback: {
    origin: string;
    beforeFormatValidatePassed: boolean;
    formatValidatePassed: boolean;
  };

  diff: PcbGeometricDiff;

  violationsBefore: Violation[];
  violationsAfter: Violation[];

  appliedEco: unknown[];

  graph: {
    clauses: Clause[];
    citations: Array<{ id: string }>;
    measurements: unknown[];
    components: unknown[];
    edges: unknown[];
  };

  dualModelProposals: {
    proposalA: Proposal;
    proposalB: Proposal;
  };

  rollbackAudit: TransactionalRollbackAudit;
}

export function readSourceFiles(
  directory = CAPTURE_DIR
): InputFiles {
  const files = {} as InputFiles;

  for (const name of Object.keys(SOURCE_PINS) as SourceName[]) {
    const bytes = readRegular(
      join(directory, ...name.split("/")),
      8 * 1024 * 1024
    );

    assert.equal(
      sha256(bytes),
      SOURCE_PINS[name],
      "B02_SOURCE_PIN_MISMATCH:" + name
    );

    files[name] = bytes;
  }

  return files;
}

export function captureSource(): void {
  const files = readSourceFiles(B02_DIR);

  for (const name of Object.keys(files) as SourceName[]) {
    writeStable(
      join(CAPTURE_DIR, ...name.split("/")),
      files[name]
    );
  }

  readSourceFiles(CAPTURE_DIR);
}

function validatePng(
  bytes: Buffer,
  name: string
): void {
  assert(
    bytes.length > 40 &&
      bytes.subarray(0, 8).toString("hex") ===
        "89504e470d0a1a0a",
    "INVALID_PNG_SIGNATURE:" + name
  );

  assert.equal(
    bytes.subarray(12, 16).toString("ascii"),
    "IHDR",
    "PNG_IHDR_MISSING"
  );

  const schematic = name.includes("schematic");

  assert.equal(
    bytes.readUInt32BE(16),
    schematic ? 1600 : 814,
    "PNG_WIDTH_DRIFT"
  );

  assert.equal(
    bytes.readUInt32BE(20),
    schematic ? 773 : 672,
    "PNG_HEIGHT_DRIFT"
  );

  assert.equal(
    bytes.subarray(-8, -4).toString("ascii"),
    "IEND",
    "PNG_IEND_MISSING"
  );
}

export function parseEvidence(
  source: string
): DemoEvidence {
  const matches = [...source.matchAll(
    /<script\b[^>]*\bid="vb-report-data"[^>]*>([\s\S]*?)<\/script>/gi
  )];

  assert.equal(
    matches.length,
    1,
    "DEMO_EVIDENCE_PAYLOAD_COUNT"
  );

  const value = JSON.parse(matches[0]![1]!);

  assert(
    value !== null && typeof value === "object",
    "DEMO_INVALID_EVIDENCE"
  );

  return value as DemoEvidence;
}

function unique<T>(
  items: readonly T[],
  label: string
): T {
  assert.equal(items.length, 1, label);
  return items[0]!;
}

function near(
  actual: number,
  expected: number,
  label: string,
  tolerance = 1e-8
): void {
  assert(
    Number.isFinite(actual) &&
      Math.abs(actual - expected) <= tolerance,
    label
  );
}

function validateDrc(
  record: DrcMetrics,
  violations: Violation[],
  expected: readonly [number, number, number]
): void {
  for (const count of Object.values(record)) {
    assert(
      Number.isSafeInteger(count) && count >= 0,
      "DEMO_INVALID_DRC_COUNT"
    );
  }

  assert.equal(record.nativeSchDrc, 0);
  assert.equal(record.nativePcbDrc, 0);
  assert.equal(record.ratlines, 0);

  assert.equal(
    record.vemreTotal,
    violations.length
  );

  const actual = (["P0", "P1", "P2"] as const)
    .map((severity) =>
      violations.filter(
        (v) => v.severity === severity
      ).length
    );

  assert.deepEqual(actual, [...expected]);

  assert.deepEqual(
    [
      record.vemreP0,
      record.vemreP1,
      record.vemreP2,
    ],
    actual,
    "DEMO_VEMRE_COUNT_MISMATCH"
  );
}

function findClause(
  evidence: DemoEvidence,
  violation: Violation
): Clause {
  const title = violation.rule + " · " + violation.title;

  return unique(
    evidence.graph.clauses.filter(
      (clause) => clause.title === title
    ),
    "DEMO_CLAUSE_NOT_UNIQUE:" + violation.id
  );
}

function getViolation(
  evidence: DemoEvidence,
  id: string
): Violation {
  const result = unique(
    evidence.violationsBefore.filter(
      (v) => v.id === id
    ),
    "DEMO_VIOLATION_NOT_UNIQUE:" + id
  );

  assert.equal(result.severity, "P0");

  return result;
}

function validateDistance(
  diff: PcbGeometricDiff,
  phase: "before" | "after",
  expected: number
): number {
  const distance = unique(
    diff.padDistances.filter((d) =>
      d.phase === phase &&
      d.capacitor === "C2" &&
      d.capacitorPad === "1" &&
      d.owner === "U2" &&
      d.ownerPad === "4" &&
      d.netName === "3V3"
    ),
    "DEMO_CAP_ENDPOINT_MISMATCH"
  );

  const capacitor = unique(
    diff.components.filter(
      (c) => c.designator === "C2"
    ),
    "DEMO_C2_MISSING"
  );

  const owner = unique(
    diff.components.filter(
      (c) => c.designator === "U2"
    ),
    "DEMO_U2_MISSING"
  );

  const capPlacement = capacitor[phase]?.placement;
  const icPlacement = owner[phase]?.placement;

  assert(capPlacement && icPlacement);

  const capPad = unique(
    capPlacement.pads.filter(
      (p) => p.padNumber === "1"
    ),
    "DEMO_C2_PAD_MISSING"
  );

  const icPad = unique(
    icPlacement.pads.filter(
      (p) => p.padNumber === "4"
    ),
    "DEMO_U2_PAD_MISSING"
  );

  assert.equal(capPad.netName, "3V3");
  assert.equal(icPad.netName, "3V3");

  assert.equal(
    capPad.layerId ?? capPlacement.layerId,
    1
  );

  assert.equal(
    icPad.layerId ?? icPlacement.layerId,
    1
  );

  const calculated = Math.hypot(
    capPad.xMil - icPad.xMil,
    capPad.yMil - icPad.yMil
  ) * 0.0254;

  near(
    calculated,
    distance.xyDistanceMm,
    "DEMO_PAD_DISTANCE_RECOMPUTE_FAILED"
  );

  near(
    calculated,
    expected,
    "DEMO_PAD_DISTANCE_DRIFT"
  );

  assert.equal(distance.sameLayer, true);
  assert.equal(distance.zDistanceMm, null);

  return calculated;
}

function validateWidth(
  diff: PcbGeometricDiff,
  phase: "before" | "after",
  width: number,
  count: number
): number {
  const board = diff[phase];

  assert(board);

  const traces = board.traces.filter(
    (t) => t.netName === "VBUS"
  );

  const recomputed = computeNetMetrics(traces);

  const net = unique(
    diff.nets.filter((n) => n.netName === "VBUS"),
    "DEMO_VBUS_MISSING"
  );

  const stored = net[phase];

  assert(stored);

  assert.equal(traces.length, count);

  assert.equal(
    recomputed.segmentCount,
    stored.segmentCount
  );

  assert.equal(
    recomputed.minWidthMil,
    stored.minWidthMil
  );

  assert.equal(
    recomputed.maxWidthMil,
    stored.maxWidthMil
  );

  assert.equal(recomputed.minWidthMil, width);
  assert.equal(recomputed.maxWidthMil, width);

  return width;
}

function validateLocks(diff: PcbGeometricDiff): void {
  const eligible = diff.components.filter(
    (c) => c.lockEligible
  );

  assert.equal(eligible.length, 9);

  assert.equal(
    new Set(eligible.map((c) => c.designator)).size,
    9
  );

  for (const part of eligible) {
    const a = part.before?.placement;
    const b = part.after?.placement;

    assert(a && b);

    const delta = computePlacementDelta(a, b);

    assert.equal(delta.exactZero, true);
    assert.equal(delta.distanceMil, 0);
    assert.equal(delta.rotationDeltaDeg, 0);
    assert.equal(delta.layerChanged, false);

    assert.equal(part.exactZeroMoveLock, true);
    assert.equal(part.delta?.exactZero, true);
  }

  assert.equal(diff.summary.lockEligible, 9);
  assert.equal(diff.summary.exactZeroMove, 9);
  assert.equal(diff.summary.maxUntouchedDeltaMil, 0);
}

export function validateDemoEvidence(
  data: DemoEvidence
) {
  assert.equal(data.schemaVersion, "3E-E1");

  assert.equal(
    data.projectName,
    "vb-b02-rescue-1797224559800"
  );

  assert.equal(
    data.generatedAtIso,
    "2026-12-14T05:06:24.448Z"
  );

  assert.equal(data.mode, "diagnosis_eco");
  assert.equal(data.benchmarkPassed, true);

  assert.equal(
    data.readback.origin,
    "independent_headless"
  );

  assert.equal(
    data.readback.beforeFormatValidatePassed,
    true
  );

  assert.equal(
    data.readback.formatValidatePassed,
    true
  );

  for (const asset of [
    "schematic",
    "pcb",
    "schematicBefore",
    "pcbBefore",
  ]) {
    assert.equal(
      data.assets[asset],
      true,
      "DEMO_IMAGE_ASSET_MISSING:" + asset
    );
  }

  validateDrc(
    data.drc.before,
    data.violationsBefore,
    [11, 0, 1]
  );

  validateDrc(
    data.drc.after,
    data.violationsAfter,
    [0, 0, 1]
  );

  assert.equal(
    data.violationsAfter[0]?.id,
    "E09-NOESD-USB1"
  );

  assert.equal(data.diff.hasPhysicalBefore, true);
  assert.equal(data.diff.hasPhysicalAfter, true);

  assert.equal(
    data.diff.coordinateSystem,
    "EDA_X_RIGHT_Y_UP_MIL"
  );

  assert(Array.isArray(data.appliedEco));
  assert(data.appliedEco.length > 0);

  const beforeMm = validateDistance(
    data.diff,
    "before",
    26.12510255180638
  );

  const afterMm = validateDistance(
    data.diff,
    "after",
    2.034056359494495
  );

  const c2 = unique(
    data.diff.components.filter(
      (c) => c.designator === "C2"
    ),
    "DEMO_C2_NOT_UNIQUE"
  );

  assert(c2.before?.placement && c2.after?.placement);

  const movement = computePlacementDelta(
    c2.before.placement,
    c2.after.placement
  );

  near(
    movement.distanceMm,
    27.61735909428132,
    "DEMO_C2_MOVEMENT_DRIFT"
  );

  assert(c2.delta);

  near(
    movement.distanceMm,
    c2.delta.distanceMm,
    "DEMO_C2_MOVEMENT_MISMATCH"
  );

  const vbusBefore = validateWidth(
    data.diff,
    "before",
    5.5,
    16
  );

  const vbusAfter = validateWidth(
    data.diff,
    "after",
    19.9999,
    12
  );

  validateLocks(data.diff);

  const diagnostic = getViolation(
    data,
    "E06-FAR-U2-4"
  );

  assert(
    diagnostic.affectedDesignators.includes("C1") &&
      diagnostic.affectedDesignators.includes("U2") &&
      diagnostic.title.includes("8.94mm"),
    "DEMO_C1_DIAGNOSIS_MISMATCH"
  );

  const cc = getViolation(
    data,
    "E01-NORD-USB1-CC2"
  );

  assert(cc.affectedNets.includes("USB_CC2"));

  const uart = getViolation(
    data,
    "E02-OVERVOLT-UART_TX_CLASH-U3-U2"
  );

  const contention = getViolation(
    data,
    "E02-CONTENTION-UART_TX_CLASH"
  );

  assert(uart.affectedNets.includes("UART_TX_CLASH"));

  assert(
    contention.affectedNets.includes("UART_TX_CLASH")
  );

  const width = unique(
    data.violationsBefore.filter(
      (v) =>
        v.rule === "P09_CURRENT_CAPACITY" &&
        v.affectedNets.includes("VBUS")
    ),
    "DEMO_VBUS_VIOLATION_MISSING"
  );

  assert.equal(width.severity, "P0");

  const u2 = unique(
    data.diff.components.filter(
      (c) => c.designator === "U2"
    ),
    "DEMO_U2_NOT_UNIQUE"
  );

  const padNet = (
    phase: "before" | "after",
    pin: string
  ): string | undefined =>
    u2[phase]?.placement?.pads.find(
      (p) => p.padNumber === pin
    )?.netName;

  assert.equal(padNet("before", "9"), "UART_TX_CLASH");
  assert.equal(padNet("before", "10"), "UART_TX_CLASH");

  assert.equal(
    padNet("after", "9"),
    "UART_MCU_TX_BRIDGE_RX"
  );

  assert.equal(
    padNet("after", "10"),
    "UART_BRIDGE_TX_MCU_RX"
  );

  assert(data.graph.citations.length > 0);
  assert(data.graph.measurements.length > 0);

  const citationIds = new Set(
    data.graph.citations.map((c) => c.id)
  );

  for (const v of [diagnostic, width, cc, uart]) {
    const clause = findClause(data, v);

    assert(
      clause.citationIds.length > 0 &&
        clause.citationIds.every((id) =>
          citationIds.has(id)
        ),
      "DEMO_TRACEABILITY_INCOMPLETE"
    );
  }

  const { proposalA, proposalB } =
    data.dualModelProposals;

  assert.equal(proposalA.provider, "codex");
  assert.equal(proposalB.provider, "claude");

  assert.equal(
    proposalA.requestHash,
    "e99b059d8ea3be3d0b55d266861496f764b15879c5ec2e7f15b96f50752d83c7"
  );

  assert.equal(
    proposalB.requestHash,
    "c56c7b4a1d7387638bd919ede447c6036a6c507169534b55de98e8d6e078d220"
  );

  for (const proposal of [proposalA, proposalB]) {
    assert.equal(proposal.llmMode, "replay");
    assert.equal(proposal.fromCache, true);
  }

  const rollback = data.rollbackAudit;

  assert(
    verifyTransactionalRollbackAudit(rollback),
    "DEMO_ROLLBACK_INVALID"
  );

  assert.equal(rollback.baselineFiles.length, 6);
  assert.equal(rollback.injectedBytes, 39);

  assert.equal(
    rollback.baselineTreeSha256,
    "bdabd20a4f275a6ee99ec34d396427a4c40792fa4e3aedfe7d81414a3f5b8fff"
  );

  assert.equal(
    rollback.corruptedTreeSha256,
    "69d950a13abe82bd379d8d36cf2fec8a44480be779725dcf95a05aa6c1722e44"
  );

  function trace(v: Violation) {
    const c = findClause(data, v);

    return {
      id: c.id,
      refs: c.refs,
      nets: c.nets,
    };
  }

  return {
    steps: [
      {
        shortTitle: "去耦电容距离",
        shortNote:
          beforeMm.toFixed(3) + " → " +
          afterMm.toFixed(3) + " mm",

        title: "把去耦电容放到供电脚旁",

        before: beforeMm.toFixed(3) + " mm",
        after: afterMm.toFixed(3) + " mm",

        explain:
          "原始 E06 诊断记录 C1 与 U2.4 相距 8.94 mm。" +
          "修复方案实际移动 C2。" +
          "上方对比使用同一对焊盘 C2.1 与 U2.4 的 XY 中心距。",

        context:
          "C2 器件中心实际移动 " +
          movement.distanceMm.toFixed(3) +
          " mm。器件位移、焊盘间距与回流路径是不同指标。",

        pcb: {
          refs: ["C2", "U2"],
          nets: [],
          id: "",
        },

        trace: trace(diagnostic),
        clauseTitle: findClause(data, diagnostic).title,
      },

      {
        shortTitle: "VBUS 走线瓶颈",

        shortNote:
          vbusBefore.toFixed(1) + " → " +
          vbusAfter.toFixed(1) + " mil",

        title: "检查整条 VBUS 的最窄铜段",

        before: vbusBefore.toFixed(1) + " mil",
        after: vbusAfter.toFixed(1) + " mil",

        explain:
          "修复前 16 段 VBUS 铜线的最小宽度为 5.5 mil。" +
          "修复后 12 段铜线的最小宽度为 19.9999 mil。",

        context:
          "上方按一位小数展示。" +
          "P09 采用 IPC-2221 经验关系进行载流筛查。",

        pcb: {
          refs: [],
          nets: ["VBUS"],
          id: "",
        },

        trace: trace(width),
        clauseTitle: findClause(data, width).title,
      },

      {
        shortTitle: "USB-C 缺失 CC 下拉",
        shortNote: "USB_CC2 缺少 Rd",

        title: "检查 USB-C 两侧 CC 下拉",

        before: "CC2 缺少 Rd",
        after: "后态未再检出",

        explain:
          "USB1 的 USB_CC2 网络未检测到符合契约的对地 Rd。" +
          "该问题可能造成部分插接方向无法正常受电。",

        context:
          "本例采用 5.1 kΩ 下拉规则。" +
          "修复后仍保留 USB 数据线 ESD 保护建议。",

        pcb: {
          refs: ["USB1"],
          nets: ["USB_CC2"],
          id: "",
        },

        trace: trace(cc),
        clauseTitle: findClause(data, cc).title,
      },

      {
        shortTitle: "UART 跨压与输出冲突",
        shortNote: "5 V 驱动与 3.6 V 契约上限",

        title: "核对 UART 收发方向和电压域",

        before: "2 项阻断",
        after: "后态未再检出",

        explain:
          "原始 UART_TX_CLASH 同时触发推挽输出冲突和跨压风险。" +
          "修复后 U2.9、U2.10 分别回读为独立的收发网络。",

        context:
          "5 V 与 3.6 V 来自本例电气契约。" +
          "实际器件适用性还取决于具体引脚及工作条件。",

        pcb: {
          refs: ["U2", "U3"],
          nets: [
            "UART_TX_CLASH",
            "UART_MCU_TX_BRIDGE_RX",
            "UART_BRIDGE_TX_MCU_RX",
          ],
          id: "",
        },

        trace: trace(uart),
        clauseTitle: findClause(data, uart).title,
      },
    ],
  };
}

function inlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("&", "\\u0026")
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function once(
  source: string,
  search: string,
  replacement: string
): string {
  assert.equal(
    source.split(search).length,
    2,
    "DEMO_CLIENT_PATCH_POINT_CHANGED:" + search
  );

  return source.replace(search, () => replacement);
}

function cspHash(value: string): string {
  return createHash("sha256")
    .update(value, "utf8")
    .digest("base64");
}

function lf(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

export function buildDemoHtml(
  files: InputFiles
): string {
  for (const name of Object.keys(SOURCE_PINS) as SourceName[]) {
    assert.equal(
      sha256(files[name]),
      SOURCE_PINS[name],
      "DEMO_INPUT_DRIFT:" + name
    );
  }

  const evidence = parseEvidence(
    files["verification-report.html"].toString("utf8")
  );

  const guide = validateDemoEvidence(evidence);

  const images: Record<string, string> = {};

  for (const name of Object.keys(SOURCE_PINS) as SourceName[]) {
    if (!name.endsWith(".png")) continue;

    validatePng(files[name], name);

    images[name] =
      "data:image/png;base64," +
      files[name].toString("base64");
  }

  assert.equal(Object.keys(images).length, 4);

  let pcbClient = once(
    REPORT_PCB_CLIENT,
    "img.src = image;",
    "img.src = vbPng(image);"
  );

  pcbClient = once(
    pcbClient,
    "fit: () => applyView({ ...fit })",
    `focusGuide: () => {
      mode = "overlay";

      for (const key of Object.keys(flags)) {
        flags[key] = true;
      }

      for (const input of layers.querySelectorAll("input")) {
        input.checked = true;
      }

      pinned = null;
      syncModes();
      redraw();
      focusSelection();
    },
    fit: () => applyView({ ...fit })`
  );

  let client = once(
    REPORT_CLIENT,
    "img.src = path;",
    "img.src = vbPng(path);"
  );

  client = client.replaceAll("实拍", "导出图");

  pcbClient = pcbClient.replaceAll("实拍", "导出图");

  const style = lf(
    REPORT_STYLE + "\n" + GUIDE_STYLE
  );

  const script = lf([
    '"use strict";',
    "(function () {",

    "const VB_IMAGES = JSON.parse(" +
      'document.getElementById("vb-images").textContent);',

    "const VB_GUIDE = JSON.parse(" +
      'document.getElementById("vb-guide-data").textContent);',

    `function vbPng(name) {
      if (!Object.hasOwn(VB_IMAGES, name)) {
        throw new Error("UNKNOWN_EMBEDDED_IMAGE");
      }
      return VB_IMAGES[name];
    }`,

    pcbClient,
    client,
    GUIDE_CLIENT,

    "})();",
  ].join("\n"));

  assert(!/<\/script/i.test(script));
  assert(!/<\/style/i.test(style));

  assert(
    !/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\s*\(/.test(
      script
    ),
    "DEMO_NETWORK_API_PRESENT"
  );

  assert(!script.includes("innerHTML"));

  const csp = [
    "default-src 'none'",
    `script-src 'sha256-${cspHash(script)}'`,
    `style-src 'sha256-${cspHash(style)}'`,
    "img-src data:",
    "connect-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "media-src 'none'",
    "font-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

  return lf(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer">
<link rel="icon" href="data:,">
<title>VeriBoard · 30 秒真实修复体验</title>
<style>${style}</style>
</head>
<body>
<div class="shell">
${GUIDE_HTML}

<header class="hero">
  <div class="eyebrow">B02 / RECORDED HARDWARE EVIDENCE</div>
  <h2>完整硬件验证证据工作台</h2>
  <div id="project-meta" class="muted"></div>
  <div id="hero-actions" class="toolbar no-print"></div>
</header>

<main>
  <div id="kpis" class="kpis"></div>
  <nav id="tabs" class="tabbar no-print"
    role="tablist" aria-label="工程证据工作台"></nav>
  <div id="panels"></div>
</main>

<footer>
  VeriBoard · B02 真实工程回读记录。
  展示的制造文件状态来自该次工程导出。
  本 HTML 内嵌四张 PNG 和交互证据，未附带 Gerber、BOM 或 CPL 文件。
  自动化结果不能替代实物功能测试。
</footer>

<div id="live" role="status" aria-live="polite"></div>

<noscript>
  请启用浏览器 JavaScript 查看离线交互证据。
</noscript>
</div>

<script type="application/json" id="vb-report-data">${inlineJson(evidence)}</script>
<script type="application/json" id="vb-images">${inlineJson(images)}</script>
<script type="application/json" id="vb-guide-data">${inlineJson(guide)}</script>
<script>${script}</script>
</body>
</html>
`);
}

export function verifyDemoHtml(
  html: string,
  source?: InputFiles
): void {
  assert(html.startsWith("<!DOCTYPE html>"));

  assert(
    html.includes("非现场实时执行"),
    "DEMO_DISCLOSURE_MISSING"
  );

  assert(html.includes("connect-src 'none'"));
  assert(html.includes("img-src data:"));

  assert(!html.includes("unsafe-inline"));
  assert(!html.includes("unsafe-eval"));

  assert(
    !/<(?:iframe|object|embed)\b/i.test(html),
    "DEMO_EMBEDDED_EXTERNAL_RESOURCE"
  );

  assert(
    !/<script\b[^>]*\bsrc\s*=/i.test(html),
    "DEMO_EXTERNAL_SCRIPT"
  );

  const script = unique(
    [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)],
    "DEMO_EXECUTABLE_SCRIPT_COUNT"
  )[1]!;

  const style = unique(
    [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)],
    "DEMO_STYLE_COUNT"
  )[1]!;

  assert(
    html.includes(`script-src 'sha256-${cspHash(script)}'`),
    "DEMO_SCRIPT_CSP_MISMATCH"
  );

  assert(
    html.includes(`style-src 'sha256-${cspHash(style)}'`),
    "DEMO_STYLE_CSP_MISMATCH"
  );

  const imagePayload = unique(
    [...html.matchAll(
      /<script type="application\/json" id="vb-images">([\s\S]*?)<\/script>/g
    )],
    "DEMO_IMAGE_PAYLOAD_COUNT"
  )[1]!;

  const images = JSON.parse(imagePayload) as
    Record<string, string>;

  const imageNames = Object.keys(SOURCE_PINS)
    .filter((name) => name.endsWith(".png"))
    .sort();

  assert.deepEqual(
    Object.keys(images).sort(),
    imageNames,
    "DEMO_IMAGE_SET_MISMATCH"
  );

  for (const name of imageNames) {
    const encoded = images[name]!;

    assert(
      /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(
        encoded
      ),
      "DEMO_INVALID_IMAGE_URI"
    );

    const bytes = Buffer.from(
      encoded.slice("data:image/png;base64,".length),
      "base64"
    );

    validatePng(bytes, name);

    assert.equal(
      sha256(bytes),
      SOURCE_PINS[name as SourceName],
      "DEMO_IMAGE_BYTES_DRIFT"
    );
  }

  const evidence = parseEvidence(html);

  const expectedGuide = validateDemoEvidence(evidence);

  const guidePayload = unique(
    [...html.matchAll(
      /<script type="application\/json" id="vb-guide-data">([\s\S]*?)<\/script>/g
    )],
    "DEMO_GUIDE_PAYLOAD_COUNT"
  )[1]!;

  assert.deepEqual(
    JSON.parse(guidePayload),
    expectedGuide,
    "DEMO_GUIDE_DATA_DRIFT"
  );

  if (source) {
    const expected = buildDemoHtml(source);

    assert.equal(
      sha256(html),
      sha256(expected),
      "DEMO_FULL_ARTIFACT_DRIFT"
    );
  }
}

export function publishLocalDemo(): {
  bytes: number;
  sha256: string;
} {
  const source = readSourceFiles();

  const html = buildDemoHtml(source);

  verifyDemoHtml(html, source);

  const bytes = Buffer.from(html, "utf8");

  writeStable(
    join(RELEASE_DIR, DEMO_NAME),
    bytes
  );

  writeStable(
    join(PAGES_DIR, "index.html"),
    bytes
  );

  writeStable(
    join(PAGES_DIR, ".nojekyll"),
    Buffer.alloc(0)
  );

  const release = readRegular(
    join(RELEASE_DIR, DEMO_NAME)
  );

  const pages = readRegular(
    join(PAGES_DIR, "index.html")
  );

  assert(release.equals(pages), "DEMO_PAGES_DRIFT");

  return {
    bytes: bytes.length,
    sha256: sha256(bytes),
  };
}

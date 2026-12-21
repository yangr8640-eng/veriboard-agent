import assert from "node:assert/strict";

import {
  createHash,
  randomUUID,
} from "node:crypto";

import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";

import {
  dirname,
  join,
} from "node:path";

import {
  userInfo,
} from "node:os";

export interface A4DrillCase {
  name: string;
  status:
    | "PASS"
    | "FAILED"
    | "UNMEASURED";
  workspaceState:
    | string
    | null;
  recoveryOutcome:
    | string
    | null;
  openedHeadlessSessions: number;
  confirmedClosedSessions: number;
  originalChangedBytes:
    | number
    | null;
  publicationCount: number;
  details: Record<string, unknown>;
}

export interface A4Receipt {
  schemaVersion: "a4-recovery-v1";
  runId: string;
  generatedAtIso: string;

  editorVersion: string | null;
  runMode: string | null;

  realEdaExecutedByThisSuite: boolean;
  userGuiSessionsPreserved: boolean;

  nativeCompletionCancellationObserved: boolean;
  nativeCompletionCancellationEvidence:
    | string
    | null;

  controlledFailureInjectionUsed: boolean;

  hostDirectoryRenameBoundaryObserved: boolean;
  coreRecoveryGatePassed: boolean;

  cases: A4DrillCase[];

  originalChangedBytes: number | null;
  publicationCount: number;

  externalModelCalls: 0;
  hardwareRelease: "HOLD";

  t19: {
    executed: boolean;
    status: "PASS" | "FAILED" | "SKIPPED";
    completionCancellationObserved: boolean;
    errorCode: string | null;
  };

  receiptSha256?: string;
}

function safeCode(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const match =
    /^([A-Z][A-Z0-9_]{2,120})(?:\b|:)/
      .exec(value);

  return match?.[1] ?? null;
}

function safeRelativePath(
  value: unknown
): string | null {
  if (typeof value !== "string") {
    return null;
  }

  if (
    value.length === 0 ||
    value.length > 240 ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    value.startsWith("/") ||
    value.startsWith("\\") ||
    value === ".." ||
    value.startsWith("../") ||
    value.startsWith("..\\") ||
    value.includes("\0")
  ) {
    return null;
  }

  return value.replaceAll("\\", "/");
}

function safeInteger(
  value: unknown
): number | null {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  )
    ? value
    : null;
}

function assertNoPrivatePath(
  serialized: string
): void {
  assert.doesNotMatch(
    serialized,
    /[A-Za-z]:\\Users\\[^\\]+/i
  );

  assert.doesNotMatch(
    serialized,
    /\/home\/[^/]+\//i
  );

  const username = userInfo().username;

  if (username.trim().length > 0) {
    const escaped =
      username.replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&"
      );

    assert.doesNotMatch(
      serialized,
      new RegExp(escaped, "i")
    );
  }
}

function normalizeCase(
  value: A4DrillCase
): A4DrillCase {
  return {
    name: safeCode(value.name) ??
      "A4_CASE",

    status:
      value.status === "PASS" ||
      value.status === "FAILED" ||
      value.status === "UNMEASURED"
        ? value.status
        : "UNMEASURED",

    workspaceState:
      safeCode(value.workspaceState),

    recoveryOutcome:
      safeCode(value.recoveryOutcome),

    openedHeadlessSessions:
      safeInteger(
        value.openedHeadlessSessions
      ) ?? 0,

    confirmedClosedSessions:
      safeInteger(
        value.confirmedClosedSessions
      ) ?? 0,

    originalChangedBytes:
      value.originalChangedBytes === null
        ? null
        : safeInteger(
            value.originalChangedBytes
          ),

    publicationCount:
      safeInteger(value.publicationCount)
        ?? 0,

    details: {
      ...value.details,
    },
  };
}

export function buildReceipt(
  input: Omit<
    A4Receipt,
    | "schemaVersion"
    | "runId"
    | "generatedAtIso"
    | "hostDirectoryRenameBoundaryObserved"
    | "coreRecoveryGatePassed"
    | "receiptSha256"
  >
): A4Receipt {
  const cases =
    input.cases.map(normalizeCase);

  const coreRecoveryGatePassed =
    cases.length > 0 &&
    cases.every(
      (item) =>
        item.status === "PASS" &&
        item.details.expectedOutcomeMatched ===
          true
    );

  const hostDirectoryRenameBoundaryObserved =
    cases.some(
      (item) =>
        item.details
          .hostDirectoryRenameBlockedObserved ===
          true
    );

  const receipt: A4Receipt = {
    schemaVersion: "a4-recovery-v1",
    runId: randomUUID(),
    generatedAtIso:
      new Date().toISOString(),

    ...input,

    cases,

    hostDirectoryRenameBoundaryObserved,

    coreRecoveryGatePassed,

    externalModelCalls: 0,
    hardwareRelease: "HOLD",
  };

  const canonical = JSON.stringify(
    receipt,
    null,
    2
  ) + "\n";

  receipt.receiptSha256 =
    createHash("sha256")
      .update(canonical, "utf8")
      .digest("hex");

  assertNoPrivatePath(
    JSON.stringify(receipt)
  );

  return receipt;
}

export function writeReceipt(
  outputDirectory: string,
  receipt: A4Receipt
): {
  jsonFile: string;
  markdownFile: string;
} {
  mkdirSync(outputDirectory, {
    recursive: true,
  });

  const jsonFile = join(
    outputDirectory,
    "recovery-v1.json"
  );

  const markdownFile = join(
    outputDirectory,
    "ACCEPTANCE.md"
  );

  const json = JSON.stringify(
    receipt,
    null,
    2
  ) + "\n";

  writeFileSync(
    jsonFile,
    json,
    "utf8"
  );

  const passed =
    receipt.cases.filter(
      (item) => item.status === "PASS"
    ).length;

  const failed =
    receipt.cases.filter(
      (item) => item.status === "FAILED"
    ).length;

  const markdown = [
    "# A4 失败回滚与中断恢复验收",

    "",

    `- runId: \`${receipt.runId}\``,
    `- editorVersion: \`${receipt.editorVersion ?? "未测量"}\``,
    `- runMode: \`${receipt.runMode ?? "未测量"}\``,
    `- realEdaExecutedByThisSuite: \`${receipt.realEdaExecutedByThisSuite}\``,
    `- userGuiSessionsPreserved: \`${receipt.userGuiSessionsPreserved}\``,
    `- nativeCompletionCancellationObserved: \`${receipt.nativeCompletionCancellationObserved}\``,
    `- hostDirectoryRenameBoundaryObserved: \`${receipt.hostDirectoryRenameBoundaryObserved}\``,
    `- coreRecoveryGatePassed: \`${receipt.coreRecoveryGatePassed}\``,
    `- externalModelCalls: \`${receipt.externalModelCalls}\``,
    `- hardwareRelease: \`${receipt.hardwareRelease}\``,
    `- cases: \`${passed} PASS / ${failed} FAILED / ${receipt.cases.length} TOTAL\``,

    "",

    "## 场景",

    "",

    "| 场景 | 状态 | 工作区状态 | 恢复结果 | 原工程变化 / B | 发布计数 |",
    "|---|---|---|---|---:|---:|",

    ...receipt.cases.map(
      (item) =>
        `| ${item.name} | ${item.status} | ` +
        `${item.workspaceState ?? "未测量"} | ` +
        `${item.recoveryOutcome ?? "未测量"} | ` +
        `${item.originalChangedBytes ?? "未测量"} | ` +
        `${item.publicationCount} |`
    ),

    "",

    "## 诚信边界",

    "",

    "真实 JLCEDA 会话生命周期与隔离工作区恢复证据分别记录。",
    "只有在回执明确标记 nativeCompletionCancellationObserved=true 时，才可宣称真实 COMPLETION 取消现场已被本套件直接观察。",
    "实物制造、上电、EMC 和官方制造认证继续保持 HOLD。",
  ].join("\n") + "\n";

  writeFileSync(
    markdownFile,
    markdown,
    "utf8"
  );

  return {
    jsonFile,
    markdownFile,
  };
}

export function verifyReceipt(
  file: string
): A4Receipt {
  assert(
    existsSync(file),
    "A4_PUBLIC_RECEIPT_MISSING"
  );

  const value = JSON.parse(
    readFileSync(file, "utf8")
  ) as A4Receipt;

  assert.equal(
    value.schemaVersion,
    "a4-recovery-v1"
  );

  assert(
    typeof value.runId === "string" &&
      value.runId.length > 0
  );

  assert.equal(
    value.externalModelCalls,
    0
  );

  assert.equal(
    value.hardwareRelease,
    "HOLD"
  );

  assert.equal(
    value.coreRecoveryGatePassed,
    true
  );

  assert(
    Array.isArray(value.cases) &&
      value.cases.length > 0
  );

  assert.equal(
    typeof value.realEdaExecutedByThisSuite,
    "boolean"
  );

  assert.equal(
    typeof value.userGuiSessionsPreserved,
    "boolean"
  );

  assert.equal(
    value.userGuiSessionsPreserved,
    true
  );

  assert.equal(
    value.originalChangedBytes,
    0
  );

  assert.equal(
    value.t19.status,
    "PASS"
  );

  const serialized =
    JSON.stringify(value);

  assertNoPrivatePath(serialized);

  for (const item of value.cases) {
    assert(
      item.name.length > 0 &&
        item.name.length <= 120
    );

    assert.equal(
      item.status,
      "PASS",
      "A4_PUBLIC_RECEIPT_CASE_FAILED:" +
        item.name
    );

    assert.equal(
      item.details.expectedOutcomeMatched,
      true,
      "A4_PUBLIC_RECEIPT_EXPECTATION_FAILED:" +
        item.name
    );

    assert(
      Number.isSafeInteger(
        item.publicationCount
      ) &&
      item.publicationCount >= 0
    );
  }

  const claimedHash =
    value.receiptSha256;

  assert(
    typeof claimedHash === "string" &&
      /^[a-f0-9]{64}$/.test(claimedHash),
    "A4_RECEIPT_HASH_MISSING"
  );

  const withoutHash = {
    ...value,
  };

  delete withoutHash.receiptSha256;

  const canonical =
    JSON.stringify(
      withoutHash,
      null,
      2
    ) + "\n";

  const calculatedHash =
    createHash("sha256")
      .update(canonical, "utf8")
      .digest("hex");

  assert.equal(
    claimedHash,
    calculatedHash,
    "A4_RECEIPT_HASH_MISMATCH"
  );

  const acceptanceFile = join(
    dirname(file),
    "ACCEPTANCE.md"
  );

  assert(
    existsSync(acceptanceFile),
    "A4_ACCEPTANCE_MARKDOWN_MISSING"
  );

  const acceptance =
    readFileSync(
      acceptanceFile,
      "utf8"
    );

  assert(
    acceptance.includes(value.runId),
    "A4_ACCEPTANCE_RUN_ID_MISSING"
  );

  assert(
    acceptance.includes(
      "hardwareRelease: `HOLD`"
    ),
    "A4_ACCEPTANCE_HARDWARE_HOLD_MISSING"
  );

  assert(
    acceptance.includes(
      "coreRecoveryGatePassed: `true`"
    ),
    "A4_ACCEPTANCE_CORE_GATE_MISSING"
  );

  return value;
}

if (import.meta.main) {
  if (process.argv.includes("--probe-entry")) {
    console.log("A4_EVIDENCE_ENTRY=OK");
  } else {
    const command =
      process.argv[2] ?? "published";

    if (command === "published") {
      const file =
        process.argv[3] ??
        "docs/a4/recovery-v1.json";

      verifyReceipt(file);

      console.log(
        JSON.stringify({
          verified: true,
          file,
        })
      );
    } else {
      throw new Error(
        "UNKNOWN_A4_EVIDENCE_COMMAND:" + command
      );
    }
  }
}

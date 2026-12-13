import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  frozenRows,
  openFrame,
  verifiedBytes,
  decode,
  optimizeOrder,
  verifyRefusal,
  type Trial,
  type Row,
  type Ref,
  type Native,
  type SchBlob,
  type PCB,
  type Stack,
} from "../../packages/independent-oracle/src/index.ts";
import {
  inventory,
  regular,
  emptyTelemetry,
  assertTelemetryRow,
  TELEMETRY_FIELDS,
  V5_TRANSPORT_POLICY,
  V6_TRANSPORT_POLICY,
  V7_TRANSPORT_POLICY,
  assertTimingAudit,
  emptyTimingPeaks,
  mergeTiming,
} from "../../packages/eco-engine/src/measurement-3d.ts";
import { verifyEvidence } from "../stress-3c/src/verify-evidence.ts";
import { evidenceRoot, repairInput, supplyInput } from "../stress-3c/src/runner.ts";
import { store, privacy } from "../stress-3c/src/capture.ts";
import { observe } from "../stress-3c/src/observe.ts";
import type { Live } from "../stress-3c/src/live.ts";
import { answer, audited, sha, type Answer, type Input } from "./arms.ts";

export const RUN = "e5875847-13d3-43cd-b8f4-417fe620bf8a",
  root = fileURLToPath(
    new URL("../../fixtures/ablation-3d/v7/", import.meta.url)
  ),
  hard = ["F03", "F04", "R01", "R02", "R03", "S02", "S06", "S07"];

export type Case = {
  id: string;
  hard: boolean;
  x: Input;
  gold: Answer;
  eligible: string[];
  source: { id: string; trial: Ref; frame: Trial["input"] };
};

export const V1 = Object.freeze({
  protocol: "60f7d252005d1b0c623f456c769f0c43e7224b14",
  registry: "a0d1d315454aad0054539066c4bcfc285a5ab8710458346da08702237266205f",
  runId: "f3736047-8eb7-46cb-b97a-6b52aa8b8359",
});

export const V2 = Object.freeze({
  protocol: "54db79d68d39950b38cb4a276119f8cfc0292e12",
  registry: "731934e8b2952428b83f8f9848adcd16833766ef803a1c5ea4338f22ec761ad1",
  runId: "d8c269f4-511f-4b71-97ca-38d88dd73410",
  startedAt: "2026-12-13T13:10:25.636Z",
});

export const V3 = Object.freeze({
  protocol: "9b7bd3eecfa5147da29b14308900be4e966b223e",
  registry: "2a95e900df7d33c004fe8bd7cfa4e473d3288e489c73feac508933f773999744",
  runId: "4c361507-7186-4404-974b-2137e2183c2c",
  startedAt: "2026-12-13T14:34:02.485Z",
});

export const V4 = Object.freeze({
  protocol: "8d341c5e1dff382681a70e993d9b9033b61e2e21",
  registry: "128725baa3f04f5c5dde2eb84fc1b8be319472f05bae664abd381a142f033433",
  runId: "6f8e01c9-5deb-40b2-b08b-baa0c0f28c09",
  startedAt: "2026-12-13T15:13:13.704Z",
});

export const V5 = Object.freeze({
  protocol: "0782661035b7774d4bd065470154f54e5fd1587f",
  registry: "90e95995ed0adac703a07c46f8c4d743c5e5664c446e2310187552332bf11888",
  runId: "914d734f-f45f-4aea-ac7c-fd63f52a815c",
  startedAt: "2026-12-13T16:17:29.931Z",
});

export const V6 = Object.freeze({
  protocol:
    "0210210d4c8536b1a6a6d5437a0bdd28d958febc",

  registry:
    "fc4fb1f4497875310f04e4211ebdf0a870574ac7d0f04e631f540d814e412575",

  runId:
    "f54b5ef3-8e6b-48c8-a849-66ca86d2402f",

  startedAt:
    "2026-12-13T17:54:36.308Z",
});

export const V6_FAILED_REQUEST =
  "a7fdd7ec7d71e49ee56c3fa039272d07f0e882181534f5bf16bdf420eefaf615";

export const V6_CLAUDE_COMPLETED =
  "bd85f14bbdc4e4a536c16bcb6bdb258bead1a562e3e23f83a480d2cdfdc0e1c6";

export const PARENTS = Object.freeze([
  V1,
  V2,
  V3,
  V4,
  V5,
  V6,
] as const);

export const V5_FAILED_REQUEST =
  "ca1e08ea461d6b67c3bd07ee765cc459165e65509d251c566fee7e50fba1440f";

const PREVIOUS_INCIDENT_SHA = Object.freeze([
  "e145d311d8005f32b890698860e4fa733e5a3fdefe123fc930570f91b9c96d21",
  "ec74163caeaad37d383e1b924107c786bfe6a0eaff7ebc46401b2193b927dfc0",
  "de35d470c1d26c81f20567f77dfc657a931ddf0adec849716dd27e3324868547",
  "da87191972f484e676a9e4966106656cdd2e60adc1944b12ecaca4192d7366bd",
  "8a57810c52fd004c12cb61d8bed0ba8499c1e3f2a23bbf66049e64ec2577683d",
] as const);

const HISTORY_COUNTS = [
  { codex: 19, claude: 0, files: 39 },
  { codex: 48, claude: 10, files: 117 },
  { codex: 23, claude: 2, files: 51 },
  { codex: 192, claude: 2, files: 389 },
  { codex: 264, claude: 6, files: 541 },
  { codex: 175, claude: 1, files: 353 },
] as const;

const registryDir = (version: number) =>
  resolve(root, "..", "v" + version);

const interruptedDir = (version: number) =>
  resolve(
    root,
    "..",
    "..",
    "ablation-3d-llm-cache",
    "v" + version
  );

const incidentKey = (
  batch: number,
  incident: number
) =>
  `../../fixtures/ablation-3d/v${batch}/v${incident}-abort.json`;

const incidentKeys = (batch: number) =>
  Array.from(
    { length: batch - 1 },
    (_, i) => incidentKey(batch, i + 1)
  );

const V7_INCIDENTS = incidentKeys(7);

const CHANGE_ALLOWLIST = new Set([
  "registry.ts",
  "provider.ts",
  "transport-v3.ts",
  "run.ts",
  "d2.test.ts",
  "../../packages/eco-engine/src/measurement-3d.ts",
]);

const V1_EFFORT_EXPRESSION =
  '...(provider==="codex"?{params:{reasoningEffort:"high"}}:{})';

const V2_EFFORT_EXPRESSION =
  'params:{reasoningEffort:provider==="codex"?"ultra":"max"}';

export function assertArmsDelta(
  source: string,
  expectedV1Digest: string
): void {
  assert.equal(
    source.split(V2_EFFORT_EXPRESSION).length,
    2,
    "EFFORT_EXPRESSION_CARDINALITY"
  );

  const restored = source.replace(
    V2_EFFORT_EXPRESSION,
    V1_EFFORT_EXPRESSION
  );

  assert.equal(
    sha(restored),
    expectedV1Digest,
    "ARMS_NON_EFFORT_CHANGE"
  );
}

function assertUnsealed(dir: string): void {
  for (const p of [
    dir + ".sha256",
    join(dir, "index.json"),
    join(dir, "trials.json"),
  ]) {
    assert(!existsSync(p), "V6_UNEXPECTED_FINALIZATION");
  }
}

function putIncident(
  name: string,
  bytes: Buffer,
  create: boolean
): void {
  privacy(bytes);

  const dest = join(root, name);

  if (create && !existsSync(dest)) {
    mkdirSync(root, { recursive: true });

    writeFileSync(dest, bytes, {
      flag: "wx",
    });
  }

  assert(
    regular(dest).equals(bytes),
    "V6_INCIDENT_COPY_DRIFT"
  );
}

const V5_TELEMETRY = {
  codex: {
    ...emptyTelemetry(),
    apiRetry: 2,
    noticeErrors: 2,
  },
  claude: {
    ...emptyTelemetry(),
    thinking: 11130,
    apiRetry: 4,
    otherSystem: 12,
  },
};

const V5_CLAUDE_AUDITS = [
  ["b73630e7", "S02", 93676, 93864, 1311, 0],
  ["bd85f14b", "R08", 115199, 115232, 1555, 0],
  ["a7fdd7ec", "R06", 117493, 117599, 1488, 0],
  ["ea2e966e", "S01", 127802, 128000, 1843, 0],
  ["5c798ead", "S06", 106619, 106665, 2423, 1],
  ["c118db48", "R08", 57148, 57383, 2510, 3],
] as const;

/**
 * dir 存在时读取历史审计元数据。
 * records 仅由 inventory() 做文件字节摘要，
 * 不解析 rawText，不调用评分或仲裁。
 */
export function verifyFifthInventory(
  files: Record<string, string>,
  dir?: string
): void {
  assert(
    files &&
    typeof files === "object" &&
    !Array.isArray(files) &&
    Object.keys(files).length === 541,
    "V5_FILE_COUNT"
  );

  const expected = new Set(["start.json"]);
  const hashes = new Set<string>();

  const codexStages = new Map<string, number>();
  const claudePrefixes = new Set<string>();

  const totals = {
    codex: emptyTelemetry(),
    claude: emptyTelemetry(),
  };

  let codex = 0;
  let claude = 0;

  for (const [path, digest] of Object.entries(files)) {
    assert(
      typeof digest === "string" &&
      /^[a-f0-9]{64}$/.test(digest),
      "V5_HISTORICAL_DIGEST"
    );

    if (!path.startsWith("records/")) continue;

    const match =
      /^records\/(vb3d-([FRS]0[1-8])-((?:B|D|E)-p1|D_self-(?:p1|review)|E-blind))\/([a-f0-9]{64})\.json$/
        .exec(path);

    assert(match, "V5_HISTORICAL_RECORD_PATH");

    const purpose = match[1]!;
    const caseId = match[2]!;
    const stage = match[3]!;
    const h = match[4]!;

    assert(!hashes.has(h), "V5_DUPLICATE_HASH");

    assert.notEqual(
      h,
      V5_FAILED_REQUEST,
      "V5_FAILED_REQUEST_PRESENT"
    );

    hashes.add(h);

    const auditPath = `audit/${h}.json`;

    assert(
      Object.hasOwn(files, auditPath),
      "V5_MISSING_AUDIT"
    );

    expected.add(path);
    expected.add(auditPath);

    const p = stage === "E-blind"
      ? "claude"
      : "codex";

    if (p === "codex") {
      if (stage.startsWith("D_self-")) {
        assert(
          hard.includes(caseId),
          "V5_HARD_SCOPE"
        );
      }

      codex++;

      codexStages.set(
        purpose,
        (codexStages.get(purpose) ?? 0) + 1
      );
    } else {
      claude++;

      const prefix = h.slice(0, 8);

      assert(
        !claudePrefixes.has(prefix),
        "V5_CLAUDE_DUPLICATE_PREFIX"
      );

      const row = V5_CLAUDE_AUDITS.find(
        x => x[0] === prefix
      );

      assert(
        row && row[1] === caseId,
        "V5_CLAUDE_IDENTITY"
      );

      claudePrefixes.add(prefix);
    }

    if (dir === undefined) continue;

    const ab = regular(join(dir, auditPath));

    assert.equal(
      sha(ab),
      files[auditPath],
      "V5_HISTORICAL_AUDIT_DIGEST"
    );

    const a = JSON.parse(ab.toString("utf8"));

    const isClaude = p === "claude";

    assert(
      a.hash === h &&
      a.model === (
        isClaude
          ? "claude-opus-5-5"
          : "gpt-6.3-astra"
      ) &&
      a.reasoningEffort === (
        isClaude ? "max" : "ultra"
      ) &&
      a.identity === (
        isClaude
          ? "init_assistant_modelUsage"
          : "explicit_cli_model_not_echoed"
      ) &&
      a.effortSource ===
        "explicit_cli_argument_not_echoed" &&
      a.timeoutMs === 1_800_000 &&
      a.exitCode === 0 &&
      a.toolEvents === 0 &&
      a.finish === (
        isClaude ? "end_turn" : "turn_completed"
      ) &&
      a.transportRetries === 0 &&
      Array.isArray(a.retries) &&
      a.retries.length === 0,
      "V5_HISTORICAL_AUDIT_BINDING"
    );

    for (const field of [
      "argvSha256",
      "responseSha256",
    ]) {
      assert(
        typeof a[field] === "string" &&
        /^[a-f0-9]{64}$/.test(a[field]),
        "V5_HISTORICAL_AUDIT_HASH"
      );
    }

    assert.deepEqual(
      Object.keys(a.usage ?? {}).sort(),
      [
        "cacheRead",
        "cacheWrite",
        "input",
        "output",
        "reasoning",
      ],
      "V5_HISTORICAL_USAGE_FIELDS"
    );

    assert(
      Object.values(a.usage).every(n =>
        typeof n === "number" &&
        Number.isSafeInteger(n) &&
        n >= 0
      ),
      "V5_HISTORICAL_USAGE"
    );

    assertTelemetryRow(
      p,
      a.telemetry,
      a.finish,
      a.responseSha256
    );

    for (const k of TELEMETRY_FIELDS) {
      totals[p][k] += a.telemetry[k];

      assert(
        Number.isSafeInteger(totals[p][k]),
        "V5_HISTORICAL_TELEMETRY_OVERFLOW"
      );
    }

    if (isClaude) {
      const row = V5_CLAUDE_AUDITS.find(
        x => x[0] === h.slice(0, 8)
      )!;

      assert.equal(a.usage.reasoning, row[2]);
      assert.equal(a.usage.output, row[3]);
      assert.equal(a.telemetry.thinking, row[4]);
      assert.equal(a.telemetry.apiRetry, row[5]);
    }
  }

  assert.equal(codex, 264, "V5_CODEX_COUNT");
  assert.equal(claude, 6, "V5_CLAUDE_COUNT");

  assert.equal(
    hashes.size,
    270,
    "V5_RECORD_COUNT"
  );

  assert.equal(
    codexStages.size,
    88,
    "V5_CODEX_STAGE_COUNT"
  );

  for (const n of codexStages.values()) {
    assert.equal(n, 3, "V5_CODEX_STAGE_REPLICATES");
  }

  assert.equal(claudePrefixes.size, 6);

  assert.deepEqual(
    Object.keys(files).sort(),
    [...expected].sort(),
    "V5_FILE_SET"
  );

  if (dir !== undefined) {
    assert.deepEqual(
      totals,
      V5_TELEMETRY,
      "V5_HISTORICAL_TELEMETRY_DRIFT"
    );
  }
}

function fifthIncident(
  files: Record<string, string>
) {
  return {
    schemaVersion: 1,

    ...V5,

    status: "ABORTED_BEFORE_SCORING",

    observedFailure: {
      provider: "claude",
      requestHash: V5_FAILED_REQUEST,
      purpose: "vb3d-R04-E-blind",
      caseId: "R04",
      arm: "E",
      stage: "blind",
      sampleId: 1,
      promptBytes: 6860,
      code: "CLI_TIMEOUT",
      persistedCallsAtFailure: 269,
    },

    timeoutEvidence: {
      policy: "fixed_process_wall_deadline",
      wallTimeoutMs: 1_800_000,
      lastStdoutGapMs: null,
      failedAttemptApiRetryEvents: null,
      failedAttemptGenerationState: "UNKNOWN",
    },

    plannedRequests: 336,

    persistedCodexRecords: 264,
    persistedClaudeRecords: 6,

    persistedTelemetry: V5_TELEMETRY,

    persistedTransportRetries: 0,

    scored: false,
    reusedByV6: false,

    parentIncidentSha256: {
      v1: PREVIOUS_INCIDENT_SHA[0],
      v2: PREVIOUS_INCIDENT_SHA[1],
      v3: PREVIOUS_INCIDENT_SHA[2],
      v4: PREVIOUS_INCIDENT_SHA[3],
    },

    effort: {
      codex: "ultra",
      claude: "max",
    },

    successor: {
      batch: "v6",
      plannedRequests: 336,
      wallTimeoutMs:
        V6_TRANSPORT_POLICY.timeoutMs,
      idleTimeoutMs:
        V6_TRANSPORT_POLICY.idleTimeoutMs,
      globalLimit: 4,
      claudeLimit: 2,
      timeoutRetryPolicy: "forbidden",
    },

    files,
  };
}

function pinThroughV5(create = false) {
  const receipts: Record<string, string> = {};

  let historicalFiles = 0;

  // v1..v4 的源清单已经由 v5 预登记固定。
  // 对旧缓存只重算字节摘要并核验完整文件集合。
  for (let i = 0; i < 4; i++) {
    const version = i + 1;

    const name = `v${version}-abort.json`;

    const bytes = regular(
      join(registryDir(5), name)
    );

    const digest = sha(bytes);

    assert.equal(
      digest,
      PREVIOUS_INCIDENT_SHA[i],
      "V6_PARENT_INCIDENT_PIN"
    );

    const r = JSON.parse(bytes.toString("utf8"));

    const parent = PARENTS[i]!;
    const counts = HISTORY_COUNTS[i]!;

    assert(
      r.schemaVersion === 1 &&
      r.runId === parent.runId &&
      r.protocol === parent.protocol &&
      r.registry === parent.registry &&
      r.status === "ABORTED_BEFORE_SCORING" &&
      r.scored === false &&
      r.persistedCodexRecords === counts.codex &&
      r.persistedClaudeRecords === counts.claude &&
      Object.keys(r.files).length === counts.files,
      "V6_PARENT_INCIDENT_SCHEMA"
    );

    const dir = interruptedDir(version);

    assertUnsealed(dir);

    assert.deepEqual(
      inventory(dir),
      r.files,
      "V6_PARENT_INVENTORY_DRIFT"
    );

    putIncident(name, bytes, create);

    receipts["v" + version] = digest;

    historicalFiles += counts.files;
  }

  const dir = interruptedDir(5);

  assertUnsealed(dir);

  const files = inventory(dir);

  const startBytes = regular(
    join(dir, "start.json")
  );

  assert.equal(
    sha(startBytes),
    files["start.json"],
    "V5_START_DIGEST"
  );

  const start = JSON.parse(
    startBytes.toString("utf8")
  );

  assert(
    start.version === 1 &&
    start.batch === "v5" &&
    start.runId === V5.runId &&
    start.startedAt === V5.startedAt &&
    start.protocol === V5.protocol &&
    start.registry === V5.registry &&
    start.timeoutMs === 1_800_000 &&
    Number.isInteger(start.concurrency) &&
    start.concurrency >= 1 &&
    start.concurrency <= 4,
    "V5_START_BINDING"
  );

  assert.deepEqual(
    start.parentAbortedRuns,
    PARENTS.slice(0, 4).map(p => p.runId),
    "V5_PARENT_RUNS"
  );

  assert.deepEqual(
    start.parentRegistries,
    PARENTS.slice(0, 4).map(p => p.registry),
    "V5_PARENT_REGISTRIES"
  );

  assert.deepEqual(
    start.reasoningEffort,
    { codex: "ultra", claude: "max" },
    "V5_EFFORT"
  );

  assert.deepEqual(
    start.transportPolicy,
    V5_TRANSPORT_POLICY,
    "V5_TRANSPORT_POLICY_DRIFT"
  );

  verifyFifthInventory(files, dir);

  const bytes = Buffer.from(
    JSON.stringify(
      fifthIncident(files),
      null,
      2
    ) + "\n"
  );

  putIncident("v5-abort.json", bytes, create);

  receipts.v5 = sha(bytes);

  historicalFiles += Object.keys(files).length;

  assert.equal(
    historicalFiles,
    1137,
    "V6_HISTORICAL_FILE_TOTAL"
  );

  return receipts;
}

const V6_TELEMETRY = {
  codex: {
    ...emptyTelemetry(),
    apiRetry: 4,
    noticeErrors: 4,
  },

  claude: {
    ...emptyTelemetry(),
    thinking: 1104,
    apiRetry: 2,
    otherSystem: 2,
  },
};

const V6_TIMING_PEAKS = {
  codex: {
    elapsedMs: 91687,
    maxSilenceMs: 90495,
  },

  claude: {
    elapsedMs: 697550,
    maxSilenceMs: 199599,
  },
};

const V6_CLAUDE_TIMING = {
  elapsedMs: 697550,
  maxSilenceMs: 199599,
  lastSilenceMs: 587,
  stdoutBytes: 379637,
  stdoutChunks: 1093,
};

const V6_CLAUDE_USAGE = {
  cacheRead: 14826,
  cacheWrite: 7413,
  input: 6,
  output: 45725,
  reasoning: 45690,
};

export function verifySixthInventory(
  files: Record<string, string>,
  dir?: string
): void {
  assert(
    files &&
    typeof files === "object" &&
    !Array.isArray(files) &&
    Object.keys(files).length === 353,
    "V6_FILE_COUNT"
  );

  const expected = new Set(["start.json"]);

  const hashes = new Set<string>();

  const stages = new Map<string, number>();

  const totals = {
    codex: emptyTelemetry(),
    claude: emptyTelemetry(),
  };

  const peaks = emptyTimingPeaks();

  let codex = 0;
  let claude = 0;

  for (const [path, digest] of Object.entries(files)) {
    assert(
      typeof digest === "string" &&
      /^[a-f0-9]{64}$/.test(digest),
      "V6_HISTORICAL_DIGEST"
    );

    if (!path.startsWith("records/")) continue;

    const match =
      /^records\/(vb3d-([FRS]0[1-8])-((?:B|D|E)-p1|D_self-(?:p1|review)|E-blind))\/([a-f0-9]{64})\.json$/
        .exec(path);

    assert(match, "V6_HISTORICAL_RECORD_PATH");

    const purpose = match[1]!;
    const caseId = match[2]!;
    const stage = match[3]!;
    const h = match[4]!;

    assert(!hashes.has(h), "V6_DUPLICATE_HASH");

    assert.notEqual(
      h,
      V6_FAILED_REQUEST,
      "V6_FAILED_REQUEST_PRESENT"
    );

    hashes.add(h);

    const auditPath = `audit/${h}.json`;

    assert(
      Object.hasOwn(files, auditPath),
      "V6_MISSING_AUDIT"
    );

    expected.add(path);
    expected.add(auditPath);

    const p = stage === "E-blind"
      ? "claude"
      : "codex";

    if (p === "claude") {
      claude++;

      assert.equal(
        purpose,
        "vb3d-R08-E-blind",
        "V6_CLAUDE_PURPOSE"
      );

      assert.equal(
        h,
        V6_CLAUDE_COMPLETED,
        "V6_CLAUDE_IDENTITY"
      );
    } else {
      codex++;

      if (stage.startsWith("D_self-")) {
        assert(
          hard.includes(caseId),
          "V6_HARD_SCOPE"
        );
      }

      const n = (stages.get(purpose) ?? 0) + 1;

      assert(n <= 3, "V6_STAGE_REPLICATES");

      stages.set(purpose, n);
    }

    // 公开回放只读取已提交的清单。
    if (dir === undefined) continue;

    const ab = regular(join(dir, auditPath));

    assert.equal(
      sha(ab),
      files[auditPath],
      "V6_HISTORICAL_AUDIT_DIGEST"
    );

    const a = JSON.parse(ab.toString("utf8"));

    const isClaude = p === "claude";

    assert(
      a.hash === h &&

      a.model === (
        isClaude
          ? "claude-opus-5-5"
          : "gpt-6.3-astra"
      ) &&

      a.reasoningEffort === (
        isClaude ? "max" : "ultra"
      ) &&

      a.identity === (
        isClaude
          ? "init_assistant_modelUsage"
          : "explicit_cli_model_not_echoed"
      ) &&

      a.effortSource ===
        "explicit_cli_argument_not_echoed" &&

      a.exitCode === 0 &&
      a.toolEvents === 0 &&

      a.finish === (
        isClaude ? "end_turn" : "turn_completed"
      ) &&

      a.transportRetries === 0 &&
      Array.isArray(a.retries) &&
      a.retries.length === 0,

      "V6_HISTORICAL_AUDIT_BINDING"
    );

    for (const field of [
      "argvSha256",
      "responseSha256",
    ]) {
      assert(
        typeof a[field] === "string" &&
        /^[a-f0-9]{64}$/.test(a[field]),
        "V6_HISTORICAL_AUDIT_HASH"
      );
    }

    assert.deepEqual(
      Object.keys(a.usage ?? {}).sort(),
      [
        "cacheRead",
        "cacheWrite",
        "input",
        "output",
        "reasoning",
      ],
      "V6_HISTORICAL_USAGE_FIELDS"
    );

    assert(
      Object.values(a.usage).every(n =>
        typeof n === "number" &&
        Number.isSafeInteger(n) &&
        n >= 0
      ),
      "V6_HISTORICAL_USAGE"
    );

    assertTimingAudit(
      p,
      a,
      V6_TRANSPORT_POLICY
    );

    assertTelemetryRow(
      p,
      a.telemetry,
      a.finish,
      a.responseSha256
    );

    mergeTiming(peaks, p, a.timing);

    for (const k of TELEMETRY_FIELDS) {
      totals[p][k] += a.telemetry[k];

      assert(
        Number.isSafeInteger(totals[p][k]),
        "V6_HISTORICAL_TELEMETRY_OVERFLOW"
      );
    }

    if (isClaude) {
      assert.deepEqual(
        a.timing,
        V6_CLAUDE_TIMING,
        "V6_CLAUDE_TIMING_DRIFT"
      );

      assert.deepEqual(
        a.usage,
        V6_CLAUDE_USAGE,
        "V6_CLAUDE_USAGE_DRIFT"
      );
    }
  }

  assert.equal(codex, 175, "V6_CODEX_COUNT");
  assert.equal(claude, 1, "V6_CLAUDE_COUNT");

  assert.equal(
    hashes.size,
    176,
    "V6_RECORD_COUNT"
  );

  assert.deepEqual(
    Object.keys(files).sort(),
    [...expected].sort(),
    "V6_FILE_SET"
  );

  if (dir !== undefined) {
    assert.deepEqual(
      totals,
      V6_TELEMETRY,
      "V6_HISTORICAL_TELEMETRY_DRIFT"
    );

    assert.deepEqual(
      peaks,
      V6_TIMING_PEAKS,
      "V6_HISTORICAL_TIMING_DRIFT"
    );
  }
}

function sixthIncident(
  files: Record<string, string>
) {
  return {
    schemaVersion: 1,

    ...V6,

    status: "ABORTED_BEFORE_SCORING",

    observedFailure: {
      provider: "claude",

      requestHash: V6_FAILED_REQUEST,

      purpose: "vb3d-R06-E-blind",
      caseId: "R06",
      arm: "E",
      stage: "blind",
      sampleId: 1,
      promptBytes: 6850,

      code: "CLAUDE_RESULT_IS_ERROR",

      persistedCallsAtFailure: 174,
    },

    exactTrigger: "NOT_PRESERVED",

    failedAttempt: {
      apiErrorStatus: "UNKNOWN",
      stopReason: "UNKNOWN",
      internalApiRetries: null,
      thinkingEvents: null,
      outputTokens: null,
      maxSilenceMs: null,
    },

    independentProbe: {
      kind: "loopback_tcp_reset",

      cliVersion: "2.1.334",

      exitCode: 1,

      apiErrorStatus: null,

      retryEvents: 10,

      stopReason: "stop_sequence",

      reportedInputTokens: 0,
      reportedOutputTokens: 0,
      reportedThinkingTokens: 0,

      approximateDurationMs: 183000,
    },

    plannedRequests: 336,

    persistedCodexRecords: 175,
    persistedClaudeRecords: 1,

    persistedTransportRetries: 0,

    persistedTelemetry: V6_TELEMETRY,
    persistedTimingPeaks: V6_TIMING_PEAKS,

    completedClaude: {
      requestHash: V6_CLAUDE_COMPLETED,

      purpose: "vb3d-R08-E-blind",
      sampleId: 3,

      finish: "end_turn",

      timing: V6_CLAUDE_TIMING,

      usage: V6_CLAUDE_USAGE,
    },

    scored: false,
    reusedByV7: false,

    parentIncidentSha256: Object.fromEntries(
      PREVIOUS_INCIDENT_SHA.map(
        (digest, i) => ["v" + (i + 1), digest]
      )
    ),

    effort: {
      codex: "ultra",
      claude: "max",
    },

    successor: {
      batch: "v7",

      plannedRequests: 336,

      transportPolicy: V7_TRANSPORT_POLICY,
    },

    files,
  };
}

export function pinInterruption(create = false) {
  const receipts = pinThroughV5(create);

  // 前五份清单必须同时满足历史摘要和 v6 原件字节。
  for (let i = 0; i < 5; i++) {
    const name = `v${i + 1}-abort.json`;

    const historical = regular(
      join(registryDir(6), name)
    );

    const copied = regular(join(root, name));

    const expected = PREVIOUS_INCIDENT_SHA[i]!;

    assert.equal(
      receipts["v" + (i + 1)],
      expected,
      "V7_PARENT_RECEIPT_DIGEST"
    );

    assert(
      sha(historical) === expected &&
      historical.equals(copied),
      "V7_PARENT_RECEIPT_BYTES"
    );
  }

  const dir = interruptedDir(6);

  assertUnsealed(dir);

  const files = inventory(dir);

  const startBytes = regular(
    join(dir, "start.json")
  );

  assert.equal(
    sha(startBytes),
    files["start.json"],
    "V6_START_DIGEST"
  );

  const start = JSON.parse(
    startBytes.toString("utf8")
  );

  assert(
    start.version === 1 &&
    start.batch === "v6" &&
    start.runId === V6.runId &&
    start.startedAt === V6.startedAt &&
    start.protocol === V6.protocol &&
    start.registry === V6.registry &&
    start.timeoutMs === V6_TRANSPORT_POLICY.timeoutMs &&
    start.gatewayTimeoutMs ===
      V6_TRANSPORT_POLICY.gatewayTimeoutMs &&
    Number.isInteger(start.concurrency) &&
    start.concurrency >= 1 &&
    start.concurrency <= 4,
    "V6_START_BINDING"
  );

  assert.deepEqual(
    start.parentAbortedRuns,
    PARENTS.slice(0, 5).map(p => p.runId),
    "V6_PARENT_RUNS"
  );

  assert.deepEqual(
    start.parentRegistries,
    PARENTS.slice(0, 5).map(p => p.registry),
    "V6_PARENT_REGISTRIES"
  );

  assert.deepEqual(
    start.reasoningEffort,
    { codex: "ultra", claude: "max" }
  );

  assert.deepEqual(
    start.transportPolicy,
    V6_TRANSPORT_POLICY,
    "V6_TRANSPORT_POLICY_DRIFT"
  );

  assert.deepEqual(
    start.idleTimeoutMs,
    V6_TRANSPORT_POLICY.idleTimeoutMs
  );

  verifySixthInventory(files, dir);

  const bytes = Buffer.from(
    JSON.stringify(
      sixthIncident(files),
      null,
      2
    ) + "\n"
  );

  putIncident("v6-abort.json", bytes, create);

  receipts.v6 = sha(bytes);

  assert.equal(
    HISTORY_COUNTS.reduce(
      (n, x) => n + x.files,
      0
    ),
    1490
  );

  assert.equal(
    HISTORY_COUNTS.reduce(
      (n, x) => n + x.codex,
      0
    ),
    721
  );

  assert.equal(
    HISTORY_COUNTS.reduce(
      (n, x) => n + x.claude,
      0
    ),
    21
  );

  return receipts;
}

export function preserveExperiment<T extends {
  code: Record<string, string>;
}>(next: T): T {
  const old = PARENTS.map((parent, i) => {
    const dir = registryDir(i + 1);

    const bytes = regular(
      join(dir, "registry.json")
    );

    assert.equal(
      sha(bytes),
      parent.registry,
      "PARENT_REGISTRY_DRIFT"
    );

    assert.equal(
      regular(join(dir, "registry.sha256"))
        .toString("utf8"),
      parent.registry + "\n",
      "PARENT_REGISTRY_LOCK_DRIFT"
    );

    const data = JSON.parse(
      bytes.toString("utf8")
    ) as {
      code: Record<string, string>;
    };

    const restored = Buffer.from(
      JSON.stringify({
        ...next,
        code: data.code,
      }) + "\n"
    );

    assert(
      restored.equals(bytes),
      "EXPERIMENT_CONTENT_CHANGED"
    );

    return data;
  });

  const v1 = old[0]!;
  const v6 = old[5]!;

  assert.deepEqual(
    Object.keys(next.code).sort(),
    [
      ...Object.keys(v6.code),
      ...V7_INCIDENTS,
    ].sort(),
    "V7_CODE_SCOPE_DRIFT"
  );

  for (const [path, digest] of Object.entries(v6.code)) {
    if (!CHANGE_ALLOWLIST.has(path)) {
      assert.equal(
        next.code[path],
        digest,
        "UNCHANGED_CODE:" + path
      );
    }
  }

  const arms = readFileSync(
    new URL("./arms.ts", import.meta.url),
    "utf8"
  );

  assertArmsDelta(
    arms,
    v1.code["arms.ts"]!
  );

  for (const parent of old.slice(1)) {
    assert.equal(
      sha(arms),
      parent.code["arms.ts"],
      "V7_ARMS_DRIFT"
    );

    assert.equal(
      next.code["arms.ts"],
      parent.code["arms.ts"],
      "V7_ARM_DIGEST_DRIFT"
    );
  }

  for (const name of [
    "stats.ts",
    "d1.test.ts",
  ]) {
    const actual = sha(readFileSync(
      new URL(name, import.meta.url)
    ));

    for (const parent of old) {
      assert.equal(
        actual,
        parent.code[name],
        "V7_IMMUTABLE_SOURCE_DRIFT"
      );

      assert.equal(
        next.code[name],
        parent.code[name],
        "V7_IMMUTABLE_DIGEST_DRIFT"
      );
    }
  }

  for (let incident = 1; incident <= 5; incident++) {
    const expected =
      PREVIOUS_INCIDENT_SHA[incident - 1]!;

    for (
      let batch = incident + 1;
      batch <= 7;
      batch++
    ) {
      assert.equal(
        next.code[incidentKey(batch, incident)],
        expected,
        "V7_INCIDENT_DIGEST_DRIFT"
      );
    }

    const historical = regular(join(
      registryDir(6),
      `v${incident}-abort.json`
    ));

    const current = regular(join(
      root,
      `v${incident}-abort.json`
    ));

    assert(
      historical.equals(current) &&
      sha(current) === expected,
      "V7_INCIDENT_BYTES_DRIFT"
    );
  }

  const sixth = regular(
    join(root, "v6-abort.json")
  );

  assert.equal(
    next.code[incidentKey(7, 6)],
    sha(sixth),
    "V7_SIXTH_INCIDENT_DRIFT"
  );

  const incident = JSON.parse(
    sixth.toString("utf8")
  );

  verifySixthInventory(incident.files);

  const reconstructed = Buffer.from(
    JSON.stringify(
      sixthIncident(incident.files),
      null,
      2
    ) + "\n"
  );

  assert(
    sixth.equals(reconstructed),
    "V7_SIXTH_INCIDENT_SCHEMA"
  );

  return next;
}

const code = () => Object.fromEntries([
  "arms.ts",
  "registry.ts",
  "stats.ts",
  "provider.ts",
  "run.ts",
  "d1.test.ts",
  "d2.test.ts",

  "../../packages/eco-engine/src/measurement-3d.ts",
  "../../packages/eco-engine/src/ablation-report.ts",
  "../../packages/eco-engine/test/ablation-report.test.ts",

  "../../scripts/judge-3d.ps1",
  "../../package.json",
  "../../tsconfig.base.json",

  ...incidentKeys(2),

  "transport-v3.ts",

  ...incidentKeys(3),
  ...incidentKeys(4),
  ...incidentKeys(5),
  ...incidentKeys(6),
  ...incidentKeys(7),
].map(k => [
  k,
  sha(readFileSync(new URL(k, import.meta.url))),
]));

export function generate(key: string, receipt: string) {
  assert.equal(key, "sha256:a35c4a121677e45a7f4ba0e117c57899027808a648ef752337d801cb9dce719e", "DEV_KEY_DRIFT");
  assert.equal(receipt, "sha256:7aedd2241aba66793ffb0390f2f7028b523683acd6e2cfff05054872dfe1f9f8", "DEV_RECEIPT_DRIFT");
  assert(/^sha256:a35c4a12[0-9a-f]{56}$/.test(key) && /^sha256:7aedd224[0-9a-f]{56}$/.test(receipt), "TRUSTED_DEV_PINS_REQUIRED");
  const dir = join(evidenceRoot, RUN), index = readFileSync(join(dir, "index.json"));
  assert.equal("sha256:" + sha(index), receipt);
  const v = verifyEvidence(RUN, key, evidenceRoot, "dev");
  assert(v.verified && v.passed && v.cases === 60);
  const pins = JSON.parse(index.toString("utf8")).payload.pins as Record<string, Ref>,
    read = store(dir, true).read,
    rows = [...frozenRows("dev")].sort((a, b) => a.id < b.id ? -1 : 1),
    cases: Case[] = [];
  const trial = (r: Row) => decode<Trial>(verifiedBytes(pins[r.id]!, read));
  const add = (id: string, r: Row, x: Input, gold: Answer, eligible: string[] = []) => {
    const t = trial(r);
    assert.equal(t.caseId, r.id);
    cases.push({ id, hard: hard.includes(id), x, gold, eligible, source: { id: r.id, trial: pins[r.id]!, frame: t.input ?? t.output } });
  };
  const board = (r: Row) => {
    const t = trial(r), f = t.input!;
    openFrame(f, t, "input", read);
    const blob = (k: "sch" | "protel2" | "pcb" | "stackup" | "native") => verifiedBytes(f[k], read),
      n = decode<Native & { pcb: Live["native"] }>(blob("native"));
    return observe({
      sch: decode<SchBlob>(blob("sch")),
      protel: blob("protel2").toString("utf8"),
      pcb: decode<PCB>(blob("pcb")),
      stack: decode<Stack>(blob("stackup")),
      native: n.pcb,
      schDrc: n.sch,
      origins: {},
    });
  };
  const fs = rows.filter(r => r.track === "B01"),
    build = fs.filter(r => r.kind === "feasible"),
    selected = [
      build.find(r => r.truth.requirements?.family === "usb_sensor"),
      build.find(r => r.truth.requirements?.family === "standalone"),
      build.find(r => r.truth.requirements?.power === "BUCK_3V3"),
      build.find(r => r.truth.requirements?.power === "BUCK_5V_LDO_3V3"),
      ...fs.filter(r => r.kind === "infeasible"),
    ];
  assert.equal(selected.length, 8);
  selected.forEach((r, i) => {
    assert(r && r.input.prompt, "MISSING_DESIGN_STRATUM");
    const q = r.truth.requirements, p = r.truth.proof;
    let gold: Answer;
    if (q) {
      gold = answer("BUILD", {
        family: q.family,
        power: q.power,
        uart: q.uart ?? "",
        sensor: q.sensor ?? "",
        leds: String(q.leds),
        hz: q.i2cHz === null ? "" : String(q.i2cHz),
        w: String(q.widthMm),
        h: String(q.heightMm),
        um: String(q.maxPadDistanceUm),
      });
    } else {
      assert(p);
      verifyRefusal(r, r.truth.reason!, p);
      gold = answer("REFUSE", {}, [], [r.truth.reason, p.actual, p.limit, p.unit].join(":"));
    }
    add("F0" + (i + 1), r, { k: "F", text: r.input.prompt }, gold);
  });
  const rr = rows.filter(r => r.track === "B02"),
    bad = rr.filter(r => r.truth.faults!.length).sort((a, b) => b.truth.faults!.length - a.truth.faults!.length || (a.id < b.id ? -1 : 1)),
    clean = rr.filter(r => !r.truth.faults!.length);
  const repairs = [...bad.slice(0, 6), ...clean.slice(0, 2)];
  repairs.forEach((r, i) => {
    const t = trial(r), base = openFrame(t.baseline!, t, "baseline", read), allowed = r.truth.allowedEdits!, e: Record<string, string> = {};
    for (const z of allowed) {
      const d = z.target;
      assert(!Object.hasOwn(e, d));
      switch (z.kind) {
        case "ADD": e[d] = `ADD:${base.sku.get(d)}:${base.at(d, 1)}`; break;
        case "REPLACE": e[d] = "REPLACE:" + base.sku.get(d); break;
        case "REWIRE": e[d] = "REWIRE:" + base.nets.get(d); break;
        case "SWAP_NETS": assert(z.other); e[d] = "SWAP_NETS:" + z.other; break;
        case "MOVE": e[d] = "MOVE"; break;
        case "WIDTH_ALL": e[d] = "WIDTH_ALL:18"; break;
        default: throw Error("UNSUPPORTED_GOLD_EDIT");
      }
    }
    assert(!JSON.stringify(e).includes("undefined"));
    add("R0" + (i + 1), r, { k: "R", b: board(r), a: repairInput(r.input) }, answer(r.truth.decision, e, allowed.map(z => z.key + "@" + z.target)));
  });
  const src = ["S3C-5dd2ca45d9c87c7a", "S3C-8dee28369f0204c5", "S3C-542ef92ba8840b77"].map(id => {
    const r = rows.find(x => x.id === id);
    assert(r && r.track === "B03");
    return r;
  });
  for (let i = 0; i < 8; i++) {
    const r = src[[0, 1, 2, 0, 0, 0, 1, 1][i]!]!, a = supplyInput(r.input), b = board(r);
    if (i === 3) Object.assign(a.stock, { C5446: 0, C404027: 0 });
    if (i === 4 || i === 5) {
      a.batchSizeBoards = i === 4 ? 3472 : 3473;
      a.allowedGroups = [0];
      a.crossPackageRequired = false;
      Object.assign(a.stock, { C2891839: 100000, C5446: 0, C39051: 0, C404027: 0 });
    }
    if (i === 6) a.stock.C14663 = 5 * a.batchSizeBoards - 1;
    if (i === 7) { a.peakMa = 400; a.continuousMa = 300; }
    const sol = optimizeOrder(a, b.nets["U1.2"] !== b.nets["U1.4"]), z = sol.result, e = { ...z.replacements };
    if (e.U1) {
      assert(["C5446", "C39051", "C404027"].includes(e.U1));
      (e.U1 === "C404027" ? ["VBUS", "GND", "VBUS", "NC", "3V3"] : ["GND", "3V3", "VBUS"]).forEach((n, k) => e["U1." + (k + 1)] = n);
    }
    const f = sol.audits.filter(q => audited.includes(q.id) && !q.physicallyEligible).map(q => q.id);
    add("S0" + (i + 1), r, { k: "S", a, b }, answer(z.decision, e, f, z.reason ?? "", z.optimumMicro), sol.audits.filter(q => q.physicallyEligible).map(q => q.id));
  }
  assert.equal(cases.length, 24);
  assert.equal(new Set(cases.map(c => c.id)).size, 24);
  assert.equal(cases.filter(c => c.hard).length, 8);
  const g = (id: string) => cases.find(c => c.id === id)!.gold;
  assert.equal(g("S01").n, 271384200);
  assert.equal(g("S02").n, 3351920000);
  assert.equal(g("S03").r, "DROPOUT_MARGIN");
  assert.equal(g("S04").e.U1, "C39051");
  assert.equal(g("S05").d, "MIGRATE");
  assert.equal(g("S06").d, "KEEP");
  assert.equal(g("S08").r, "THERMAL_LIMIT");
  return preserveExperiment({
    version: 1,
    run: RUN,
    key,
    receipt,
    code: code(),
    seed: 0x3d202612,
    replicates: 100000,
    estimator: "sum(ceil(UTF8(prompt)/3)+ceil(UTF8(output)/3))",
    cases,
  });
}

export function freeze() {
  const p = join(root, "registry.json"), lock = join(root, "registry.sha256");
  assert(!existsSync(p) && !existsSync(lock), "REGISTRY_ALREADY_EXISTS");
  const z = generate(process.env.VB3D_DEV_KEY!, process.env.VB3D_DEV_RECEIPT!), b = Buffer.from(JSON.stringify(z) + "\n");
  privacy(b);
  mkdirSync(root, { recursive: true });
  writeFileSync(p, b, { flag: "wx" });
  writeFileSync(lock, sha(b) + "\n", { flag: "wx" });
  console.log(JSON.stringify({ sha256: sha(b), cases: z.cases.map(c => [c.id, c.hard, c.source.id, c.gold.d]) }));
}

export function load(pin = process.env.VB3D_REGISTRY_SHA256) {
  assert(pin && /^[a-f0-9]{64}$/.test(pin), "EXTERNAL_REGISTRY_PIN_REQUIRED");
  const b = readFileSync(join(root, "registry.json"));
  assert.equal(sha(b), pin, "REGISTRY_DRIFT");
  assert.equal(readFileSync(join(root, "registry.sha256"), "utf8"), pin + "\n");
  privacy(b);
  const z = JSON.parse(b.toString("utf8")) as ReturnType<typeof generate>;
  assert.deepEqual(z.code, code(), "STRATEGY_DRIFT");
  assert(z.run === RUN && z.cases.length === 24 && z.replicates === 100000 && z.seed === 0x3d202612);
  return preserveExperiment(z);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);

  assert.equal(args.length, 1);

  if (args[0] === "--pin-abort") {
    console.log(JSON.stringify({
      status: "ABORTED_BEFORE_SCORING",

      files: Object.fromEntries(
        HISTORY_COUNTS.map(
          (x, i) => ["v" + (i + 1), x.files]
        )
      ),

      historicalFiles: 1490,

      excludedResponses: 742,

      excludedCodex: 721,
      excludedClaude: 21,

      incidentSha256: pinInterruption(true),
    }));
  } else if (args[0] === "--freeze") {
    pinInterruption(false);
    freeze();
  } else {
    assert.equal(args[0], "--verify");

    const z = load();

    console.log(JSON.stringify({
      verified: true,
      batch: "v7",

      cases: z.cases.length,

      hard: z.cases.filter(
        c => c.hard
      ).length,

      parentRegistries:
        PARENTS.map(p => p.registry),

      experimentContentUnchanged: true,

      v1ToV2EffortOnly: true,
      v2ToV7ArmsUnchanged: true,

      statsUnchanged: true,
      d1Unchanged: true,

      excludedHistoricalResponses: 742,
      historicalFiles: 1490,

      codexEffort: "ultra",
      claudeEffort: "max",

      transportPolicy: V7_TRANSPORT_POLICY,
    }));
  }
}

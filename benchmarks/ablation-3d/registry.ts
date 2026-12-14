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
  V6_TRANSPORT_POLICY,
  V7_TRANSPORT_POLICY,
  V8_TRANSPORT_POLICY,
  V9_TRANSPORT_POLICY,
  V10_TRANSPORT_POLICY,
  assertTimingAudit,
  emptyTimingPeaks,
  mergeTiming,
  emptyClaudeTurns,
  mergeClaudeTurns,
  assertClaudeTurnTotals,
  emptyV9Transport,
  emptyTransport,
  mergeTransport,
  emptyClaudeOutputTotals,
  mergeClaudeOutput,
  assertClaudeOutput,
  assertClaudeOutputTotals,
  assertCliOutcome,
} from "../../packages/eco-engine/src/measurement-3d.ts";
import { verifyEvidence } from "../stress-3c/src/verify-evidence.ts";
import { evidenceRoot, repairInput, supplyInput } from "../stress-3c/src/runner.ts";
import { store, privacy } from "../stress-3c/src/capture.ts";
import { observe } from "../stress-3c/src/observe.ts";
import type { Live } from "../stress-3c/src/live.ts";
import { answer, audited, sha, type Answer, type Input } from "./arms.ts";

export const RUN = "e5875847-13d3-43cd-b8f4-417fe620bf8a",
  root = fileURLToPath(
    new URL(
      "../../fixtures/ablation-3d/v10/",
      import.meta.url
    )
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

export const V7 = Object.freeze({
  protocol:
    "85f9c69f1448f7631264f032b387948682870e86",

  registry:
    "a77465b4227ad0655956c57172e6f5fa3eb8c124c139830e77464e642477e38a",

  runId:
    "d9e6fefe-99e6-4a45-a250-40171d5626f4",

  startedAt:
    "2026-12-13T18:55:09.778Z",
});

export const V7_FAILED_REQUEST =
  "ea2e966e866441932aa00d1a501ba98e9f9b2e94a6098184165686ab1243d918";

export const V7_S02_COMPLETED =
  "b73630e75868a9f05f6e09f9777485ed0dc32901b26379de816c4509151332a1";

export const V8 = Object.freeze({
  protocol:
    "091062a6f2829a7907762225e8ecd3e3ccb022b8",

  registry:
    "d0e98837770788aeac7397c78155ff4bfd265031875625f617dbce7b53b965bb",

  runId:
    "c70f54c1-364f-4658-88f4-b677d3fd80c4",

  startedAt:
    "2026-12-13T21:13:56.100Z",
});

export const V8_FAILED_REQUEST =
  "5c798eadd81aa1b2e5fac22e41a5a30aeda006495b96690cee16b51a95bca9bc";

export const V9 = Object.freeze({
  protocol:
    "2a7b8925452555038e2587a4b8cd4f75ccab7dab",

  registry:
    "850ff071909b9921e96a8223710789e7ebdaba6533be1c7c9cfc48655440fec2",

  runId:
    "e8985aff-f31d-4437-8d16-bf2af4b22c61",

  startedAt:
    "2026-12-13T23:21:56.983Z",
});

export const V9_FAILED_REQUEST =
  "690cfd44843e81ec1ca13ae4cfdaeb27d591f11078d0a8ba1ff42384a15c3765";

export const V9_CONCURRENT_FAILED_REQUEST =
  "13dd7e967232bf1239a6b54ff17874431de04c9d6dbcd1c92274bf23290a9144";

export const PARENTS = Object.freeze([
  V1,
  V2,
  V3,
  V4,
  V5,
  V6,
  V7,
  V8,
  V9,
] as const);

export const V5_FAILED_REQUEST =
  "ca1e08ea461d6b67c3bd07ee765cc459165e65509d251c566fee7e50fba1440f";

const PREVIOUS_INCIDENT_SHA = Object.freeze([
  "e145d311d8005f32b890698860e4fa733e5a3fdefe123fc930570f91b9c96d21",
  "ec74163caeaad37d383e1b924107c786bfe6a0eaff7ebc46401b2193b927dfc0",
  "de35d470c1d26c81f20567f77dfc657a931ddf0adec849716dd27e3324868547",
  "da87191972f484e676a9e4966106656cdd2e60adc1944b12ecaca4192d7366bd",
  "8a57810c52fd004c12cb61d8bed0ba8499c1e3f2a23bbf66049e64ec2577683d",
  "4759df9eb60f3839316b9cfe5ffaeb685b8c7831b06f20cb14da3b2201be2c31",
  "582ea43bcd89345d8f0a2524beec4d4eb94ae827111f5470530215d8b0ea8b3a",
  "a883a74282960afee65e60ec4ac44b827eb0f4afae48808b6c5212f2a2f104b1",
] as const);

const HISTORY_COUNTS = [
  { codex: 19, claude: 0, files: 39 },
  { codex: 48, claude: 10, files: 117 },
  { codex: 23, claude: 2, files: 51 },
  { codex: 192, claude: 2, files: 389 },
  { codex: 264, claude: 6, files: 541 },
  { codex: 175, claude: 1, files: 353 },
  { codex: 264, claude: 4, files: 537 },
  { codex: 264, claude: 9, files: 547 },
  { codex: 264, claude: 12, files: 553 },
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

const V10_INCIDENTS = incidentKeys(10);

const CHANGE_ALLOWLIST = new Set([
  "registry.ts",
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

const V7_TELEMETRY = {
  codex: {
    ...emptyTelemetry(),
    apiRetry: 1,
    noticeErrors: 1,
  },

  claude: {
    ...emptyTelemetry(),
    thinking: 5434,
    otherSystem: 8,
  },
};

const V7_TIMING_PEAKS = {
  codex: {
    elapsedMs: 925513,
    maxSilenceMs: 906568,
  },

  claude: {
    elapsedMs: 1389756,
    maxSilenceMs: 602005,
  },
};

export const V7_CLAUDE_AUDITS = [
  {
    hash: V5_FAILED_REQUEST,

    purpose: "vb3d-R04-E-blind",
    sampleId: 1,

    timing: {
      elapsedMs: 1389756,
      maxSilenceMs: 602005,
      lastSilenceMs: 597,
      stdoutBytes: 696881,
      stdoutChunks: 2557,
    },

    usage: {
      cacheRead: 0,
      cacheWrite: 15648,
      input: 4,
      output: 53145,
      reasoning: 53026,
    },

    telemetry: {
      ...emptyTelemetry(),
      thinking: 2550,
      otherSystem: 2,
    },
  },

  {
    hash: V6_FAILED_REQUEST,

    purpose: "vb3d-R06-E-blind",
    sampleId: 1,

    timing: {
      elapsedMs: 323445,
      maxSilenceMs: 187446,
      lastSilenceMs: 582,
      stdoutBytes: 304258,
      stdoutChunks: 614,
    },

    usage: {
      cacheRead: 0,
      cacheWrite: 7801,
      input: 2,
      output: 47370,
      reasoning: 46936,
    },

    telemetry: {
      ...emptyTelemetry(),
      thinking: 606,
      otherSystem: 2,
    },
  },

  {
    hash: V6_CLAUDE_COMPLETED,

    purpose: "vb3d-R08-E-blind",
    sampleId: 3,

    timing: {
      elapsedMs: 645963,
      maxSilenceMs: 337088,
      lastSilenceMs: 591,
      stdoutBytes: 469238,
      stdoutChunks: 1321,
    },

    usage: {
      cacheRead: 0,
      cacheWrite: 7801,
      input: 2,
      output: 100891,
      reasoning: 100858,
    },

    telemetry: {
      ...emptyTelemetry(),
      thinking: 1313,
      otherSystem: 2,
    },
  },

  {
    hash: V7_S02_COMPLETED,

    purpose: "vb3d-S02-E-blind",
    sampleId: 2,

    timing: {
      elapsedMs: 506274,
      maxSilenceMs: 290084,
      lastSilenceMs: 615,
      stdoutBytes: 392760,
      stdoutChunks: 973,
    },

    usage: {
      cacheRead: 0,
      cacheWrite: 20066,
      input: 2,
      output: 71258,
      reasoning: 71070,
    },

    telemetry: {
      ...emptyTelemetry(),
      thinking: 965,
      otherSystem: 2,
    },
  },
] as const;

export function verifySeventhInventory(
  files: Record<string, string>,
  dir?: string
): void {
  assert(
    files &&
    typeof files === "object" &&
    !Array.isArray(files) &&
    Object.keys(files).length === 537,
    "V7_FILE_COUNT"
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
      "V7_HISTORICAL_DIGEST"
    );

    if (!path.startsWith("records/")) continue;

    const match =
      /^records\/(vb3d-([FRS]0[1-8])-((?:B|D|E)-p1|D_self-(?:p1|review)|E-blind))\/([a-f0-9]{64})\.json$/
        .exec(path);

    assert(match, "V7_HISTORICAL_RECORD_PATH");

    const purpose = match[1]!;
    const caseId = match[2]!;
    const stage = match[3]!;
    const h = match[4]!;

    assert(
      !hashes.has(h),
      "V7_DUPLICATE_HASH"
    );

    assert.notEqual(
      h,
      V7_FAILED_REQUEST,
      "V7_FAILED_REQUEST_PRESENT"
    );

    hashes.add(h);

    const auditPath = `audit/${h}.json`;

    assert(
      Object.hasOwn(files, auditPath),
      "V7_MISSING_AUDIT"
    );

    expected.add(path);
    expected.add(auditPath);

    const p = stage === "E-blind"
      ? "claude"
      : "codex";

    const exact = V7_CLAUDE_AUDITS.find(
      row => row.hash === h
    );

    if (p === "claude") {
      claude++;

      assert(
        exact && exact.purpose === purpose,
        "V7_CLAUDE_IDENTITY"
      );
    } else {
      codex++;

      assert(
        !exact,
        "V7_CODEX_IDENTITY"
      );

      if (stage.startsWith("D_self-")) {
        assert(
          hard.includes(caseId),
          "V7_HARD_SCOPE"
        );
      }

      stages.set(
        purpose,
        (stages.get(purpose) ?? 0) + 1
      );
    }

    if (dir === undefined) continue;

    const ab = regular(join(dir, auditPath));

    assert.equal(
      sha(ab),
      files[auditPath],
      "V7_HISTORICAL_AUDIT_DIGEST"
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

      "V7_HISTORICAL_AUDIT_BINDING"
    );

    for (const field of [
      "argvSha256",
      "responseSha256",
    ]) {
      assert(
        typeof a[field] === "string" &&
        /^[a-f0-9]{64}$/.test(a[field]),
        "V7_HISTORICAL_AUDIT_HASH"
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
      ]
    );

    assert(
      Object.values(a.usage).every(x =>
        typeof x === "number" &&
        Number.isSafeInteger(x) &&
        x >= 0
      ),
      "V7_HISTORICAL_USAGE"
    );

    assertTimingAudit(
      p,
      a,
      V7_TRANSPORT_POLICY
    );

    assertTelemetryRow(
      p,
      a.telemetry,
      a.finish,
      a.responseSha256
    );

    mergeTiming(peaks, p, a.timing);

    for (const key of TELEMETRY_FIELDS) {
      totals[p][key] += a.telemetry[key];

      assert(
        Number.isSafeInteger(totals[p][key]),
        "V7_HISTORICAL_TELEMETRY_OVERFLOW"
      );
    }

    if (exact) {
      assert.deepEqual(
        a.timing,
        exact.timing,
        "V7_CLAUDE_TIMING_DRIFT"
      );

      assert.deepEqual(
        a.usage,
        exact.usage,
        "V7_CLAUDE_USAGE_DRIFT"
      );

      assert.deepEqual(
        a.telemetry,
        exact.telemetry,
        "V7_CLAUDE_TELEMETRY_DRIFT"
      );
    }
  }

  assert.equal(codex, 264, "V7_CODEX_COUNT");

  assert.equal(claude, 4, "V7_CLAUDE_COUNT");

  assert.equal(
    hashes.size,
    268,
    "V7_RECORD_COUNT"
  );

  assert.equal(
    stages.size,
    88,
    "V7_CODEX_STAGE_COUNT"
  );

  for (const n of stages.values()) {
    assert.equal(
      n,
      3,
      "V7_CODEX_REPLICATES"
    );
  }

  for (const row of V7_CLAUDE_AUDITS) {
    assert(
      hashes.has(row.hash),
      "V7_MISSING_CLAUDE_RECORD"
    );
  }

  assert.deepEqual(
    Object.keys(files).sort(),
    [...expected].sort(),
    "V7_FILE_SET"
  );

  if (dir !== undefined) {
    assert.deepEqual(
      totals,
      V7_TELEMETRY,
      "V7_HISTORICAL_TELEMETRY_DRIFT"
    );

    assert.deepEqual(
      peaks,
      V7_TIMING_PEAKS,
      "V7_HISTORICAL_TIMING_DRIFT"
    );
  }
}

export const V8_CLAUDE_AUDITS = [
  {
    caseId: "R03",

    sampleId: 1,

    hash:
      "6b40f9cba7fddc58e89990e4159a6439728dbb347d0b3c50f28b51c0c4a77af8",

    cliTurns: 1,
  },

  {
    caseId: "R04",

    sampleId: 1,

    hash: V5_FAILED_REQUEST,

    cliTurns: 1,
  },

  {
    caseId: "R04",

    sampleId: 2,

    hash:
      "77afc61ba9a07256ea4f65a75f4fffa69b2bcc25f1e9150da3fa05b012fd2b83",

    cliTurns: 1,
  },

  {
    caseId: "R06",

    sampleId: 1,

    hash: V6_FAILED_REQUEST,

    cliTurns: 1,
  },

  {
    caseId: "R06",

    sampleId: 2,

    hash:
      "384a08a02d359e2914b3c1f3352ff5ab14496e428981e10520c6bec84ff9ebe8",

    cliTurns: 1,
  },

  {
    caseId: "R08",

    sampleId: 1,

    hash:
      "c118db48575e19663e6a06c5cc2e2d0880d166d20f9889199e256a8ace3a1b32",

    cliTurns: 2,

    output: 182698,

    discardedVisibleBytes: 42,
  },

  {
    caseId: "R08",

    sampleId: 3,

    hash: V6_CLAUDE_COMPLETED,

    cliTurns: 1,
  },

  {
    caseId: "S01",

    sampleId: 1,

    hash: V7_FAILED_REQUEST,

    cliTurns: 2,

    output: 243088,

    discardedVisibleBytes: 578,
  },

  {
    caseId: "S02",

    sampleId: 2,

    hash:
      "b73630e75868a9f05f6e09f9777485ed0dc32901b26379de816c4509151332a1",

    cliTurns: 1,
  },
] as const;

const V8_USAGE = {
  codex: {
    input: 7218926,
    output: 92647,
    reasoning: 74407,
    cacheRead: 4735360,
    cacheWrite: 0,
  },

  claude: {
    input: 22,
    output: 1108923,
    reasoning: 1107802,
    cacheRead: 0,
    cacheWrite: 122748,
  },
};

const V8_TELEMETRY = {
  codex: emptyTelemetry(),

  claude: {
    ...emptyTelemetry(),

    thinking: 15175,

    otherSystem: 18,

    zeroTextTruncations: 2,
  },
};

const V8_TIMING_PEAKS = {
  codex: {
    elapsedMs: 34968,
    maxSilenceMs: 33397,
  },

  claude: {
    elapsedMs: 1833650,
    maxSilenceMs: 515460,
  },
};

const V8_CLAUDE_TURNS = {
  ...emptyClaudeTurns(),

  singleEnd: 7,

  continuedEnd: 2,

  reportedTurns: 11,

  extraTurns: 2,

  syntheticUserBoundaries: 2,

  discardedTextBlocks: 2,

  discardedVisibleBytes: 620,

  multiTurnOutputTokens: 425786,

  multiTurnReasoningTokens: 425429,

  invalidated: 2,
};

export function verifyEighthInventory(
  files: Record<string, string>,

  dir?: string
): void {
  assert(
    files &&
    typeof files === "object" &&
    !Array.isArray(files) &&
    Object.keys(files).length === 547,

    "V8_FILE_COUNT"
  );

  const expected = new Set(["start.json"]);

  const hashes = new Set<string>();

  const stages = new Map<string, number>();

  const telemetry = {
    codex: emptyTelemetry(),

    claude: emptyTelemetry(),
  };

  const usage = {
    codex: {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },

    claude: {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
  };

  const usageKeys = [
    "cacheRead",
    "cacheWrite",
    "input",
    "output",
    "reasoning",
  ] as const;

  const turns = emptyClaudeTurns();

  const peaks = emptyTimingPeaks();

  const transport = emptyTransport();

  let codex = 0;
  let claude = 0;

  for (const [path, digest] of Object.entries(files)) {
    assert(
      typeof digest === "string" &&
      /^[a-f0-9]{64}$/.test(digest),

      "V8_HISTORICAL_DIGEST"
    );

    if (!path.startsWith("records/")) {
      continue;
    }

    const match =
      /^records\/(vb3d-([FRS]0[1-8])-((?:B|D|E)-p1|D_self-(?:p1|review)|E-blind))\/([a-f0-9]{64})\.json$/
        .exec(path);

    assert(
      match,
      "V8_HISTORICAL_RECORD_PATH"
    );

    const purpose = match[1]!;
    const caseId = match[2]!;
    const stage = match[3]!;
    const h = match[4]!;

    assert(
      !hashes.has(h),
      "V8_DUPLICATE_HASH"
    );

    assert.notEqual(
      h,
      V8_FAILED_REQUEST,
      "V8_FAILED_REQUEST_PRESENT"
    );

    hashes.add(h);

    const auditPath = `audit/${h}.json`;

    assert(
      Object.hasOwn(files, auditPath),
      "V8_MISSING_AUDIT"
    );

    expected.add(path);
    expected.add(auditPath);

    const p = stage === "E-blind"
      ? "claude"
      : "codex";

    const known = V8_CLAUDE_AUDITS.find(
      row => row.hash === h
    );

    if (p === "claude") {
      claude++;

      assert(
        known &&
        known.caseId === caseId &&
        purpose ===
          `vb3d-${known.caseId}-E-blind`,

        "V8_CLAUDE_IDENTITY"
      );
    } else {
      codex++;

      assert(
        !known,
        "V8_CODEX_IDENTITY"
      );

      if (stage.startsWith("D_self-")) {
        assert(
          hard.includes(caseId),
          "V8_HARD_SCOPE"
        );
      }

      const count =
        (stages.get(purpose) ?? 0) + 1;

      assert(
        count <= 3,
        "V8_STAGE_REPLICATES"
      );

      stages.set(purpose, count);
    }

    // 公开回放仅依赖已提交的摘要清单。
    if (dir === undefined) {
      continue;
    }

    const ab = regular(
      join(dir, auditPath)
    );

    assert.equal(
      sha(ab),
      files[auditPath],
      "V8_HISTORICAL_AUDIT_DIGEST"
    );

    const a = JSON.parse(
      ab.toString("utf8")
    );

    assert(
      a.hash === h &&

      a.model === (
        p === "claude"
          ? "claude-opus-5-5"
          : "gpt-6.3-astra"
      ) &&

      a.reasoningEffort === (
        p === "claude"
          ? "max"
          : "ultra"
      ) &&

      a.identity === (
        p === "claude"
          ? "init_assistant_modelUsage"
          : "explicit_cli_model_not_echoed"
      ) &&

      a.effortSource ===
        "explicit_cli_argument_not_echoed" &&

      a.exitCode === 0 &&

      a.toolEvents === 0 &&

      a.transportRetries === 0 &&

      Array.isArray(a.retries) &&

      a.retries.length === 0,

      "V8_HISTORICAL_AUDIT_BINDING"
    );

    for (const field of [
      "argvSha256",
      "responseSha256",
    ]) {
      assert(
        typeof a[field] === "string" &&
        /^[a-f0-9]{64}$/.test(a[field]),

        "V8_HISTORICAL_AUDIT_HASH"
      );
    }

    assertTimingAudit(
      p,
      a,
      V8_TRANSPORT_POLICY
    );

    assertTelemetryRow(
      p,

      a.telemetry,

      a.finish,

      a.responseSha256
    );

    mergeTiming(
      peaks,
      p,
      a.timing
    );

    mergeTransport(
      transport,
      p,
      a.retries
    );

    assert.deepEqual(
      Object.keys(a.usage ?? {}).sort(),

      [...usageKeys],

      "V8_HISTORICAL_USAGE_FIELDS"
    );

    for (const k of usageKeys) {
      const value = a.usage[k];

      assert(
        Number.isSafeInteger(value) &&
        value >= 0,

        "V8_HISTORICAL_USAGE_VALUE"
      );

      usage[p][k] += value;

      assert(
        Number.isSafeInteger(usage[p][k]),

        "V8_HISTORICAL_USAGE_OVERFLOW"
      );
    }

    for (const k of TELEMETRY_FIELDS) {
      telemetry[p][k] += a.telemetry[k];

      assert(
        Number.isSafeInteger(telemetry[p][k]),

        "V8_HISTORICAL_TELEMETRY_OVERFLOW"
      );
    }

    if (p === "codex") {
      assert(
        a.cli === null &&
        a.finish === "turn_completed",

        "V8_HISTORICAL_CODEX_FINISH"
      );

      continue;
    }

    assert(
      known &&
      a.cli &&
      a.cli.cliTurns === known.cliTurns &&
      a.cli.terminal === "end_turn" &&
      a.cli.stopReason === "end_turn" &&
      a.cli.isError === false &&

      Array.isArray(a.cli.turns) &&
      a.cli.turns.length === known.cliTurns &&

      a.cli.turns[0]?.boundary === "first",

      "V8_HISTORICAL_CLAUDE_TURNS"
    );

    if (known.cliTurns === 2) {
      assert(
        a.finish === "max_tokens" &&

        a.telemetry.zeroTextTruncations === 1 &&

        a.responseSha256 === sha("") &&

        a.usage.output === known.output &&

        a.cli.turns[0].textBlocks === 0 &&

        a.cli.turns[0].utf8Bytes === 0 &&

        a.cli.turns[1].boundary ===
          "synthetic_user" &&

        a.cli.turns[1].utf8Bytes ===
          known.discardedVisibleBytes,

        "V8_HISTORICAL_CONTINUATION"
      );

      // 首轮空串由审计摘要及零文本证据共同确认。
      // 不解析历史回答文件。
      assertCliOutcome(
        "claude",
        "",
        a
      );
    } else {
      assert(
        a.finish === "end_turn" &&

        a.telemetry.zeroTextTruncations === 0 &&

        Number.isSafeInteger(
          a.cli.turns[0].textBlocks
        ) &&

        a.cli.turns[0].textBlocks > 0 &&

        Number.isSafeInteger(
          a.cli.turns[0].utf8Bytes
        ) &&

        a.cli.turns[0].utf8Bytes >= 0,

        "V8_HISTORICAL_SINGLE_TURN"
      );
    }

    mergeClaudeTurns(
      turns,

      a.cli,

      a.usage
    );
  }

  assert.equal(
    codex,
    264,
    "V8_CODEX_COUNT"
  );

  assert.equal(
    claude,
    9,
    "V8_CLAUDE_COUNT"
  );

  assert.equal(
    hashes.size,
    273,
    "V8_RECORD_COUNT"
  );

  assert.equal(
    stages.size,
    88,
    "V8_CODEX_STAGE_COUNT"
  );

  for (const count of stages.values()) {
    assert.equal(
      count,
      3,
      "V8_CODEX_REPLICATES"
    );
  }

  for (const row of V8_CLAUDE_AUDITS) {
    assert(
      hashes.has(row.hash),

      "V8_MISSING_CLAUDE_RECORD"
    );
  }

  assert.deepEqual(
    Object.keys(files).sort(),

    [...expected].sort(),

    "V8_FILE_SET"
  );

  if (dir !== undefined) {
    assertClaudeTurnTotals(
      turns,
      9
    );

    assert.deepEqual(
      turns,
      V8_CLAUDE_TURNS,

      "V8_HISTORICAL_TURNS_DRIFT"
    );

    assert.deepEqual(
      usage,
      V8_USAGE,

      "V8_HISTORICAL_USAGE_DRIFT"
    );

    assert.deepEqual(
      telemetry,
      V8_TELEMETRY,

      "V8_HISTORICAL_TELEMETRY_DRIFT"
    );

    assert.deepEqual(
      peaks,
      V8_TIMING_PEAKS,

      "V8_HISTORICAL_TIMING_DRIFT"
    );

    assert.deepEqual(
      transport,
      emptyTransport(),

      "V8_HISTORICAL_TRANSPORT_DRIFT"
    );
  }
}

export const V9_CLAUDE_AUDITS = [
  {
    caseId: "R03",
    sampleId: 1,

    hash:
      "6b40f9cba7fddc58e89990e4159a6439728dbb347d0b3c50f28b51c0c4a77af8",

    cliTurns: 1,

    output: 57374,
    modelOutput: 181842,
    delta: 124468,

    apiRetry: 2,
  },

  {
    caseId: "R04",
    sampleId: 1,

    hash: V5_FAILED_REQUEST,

    cliTurns: 1,

    output: 97034,
    modelOutput: 97034,
    delta: 0,

    apiRetry: 0,
  },

  {
    caseId: "R04",
    sampleId: 2,

    hash:
      "77afc61ba9a07256ea4f65a75f4fffa69b2bcc25f1e9150da3fa05b012fd2b83",

    cliTurns: 1,

    output: 54210,
    modelOutput: 54210,
    delta: 0,

    apiRetry: 0,
  },

  {
    caseId: "R04",
    sampleId: 3,

    hash:
      "3f37c424ed015265c3031e113ed4937f611c313e760fd6b40e6f8cfa23e0c14a",

    cliTurns: 1,

    output: 58747,
    modelOutput: 102486,
    delta: 43739,

    apiRetry: 1,
  },

  {
    caseId: "R06",
    sampleId: 1,

    hash: V6_FAILED_REQUEST,

    cliTurns: 1,

    output: 80143,
    modelOutput: 111947,
    delta: 31804,

    apiRetry: 3,
  },

  {
    caseId: "R06",
    sampleId: 2,

    hash:
      "384a08a02d359e2914b3c1f3352ff5ab14496e428981e10520c6bec84ff9ebe8",

    cliTurns: 1,

    output: 113468,
    modelOutput: 113468,
    delta: 0,

    apiRetry: 0,
  },

  {
    caseId: "R07",
    sampleId: 2,

    hash:
      "312c883d1f7f5883ccf9cb3d5131a68413865e1f210726185fe6e8fcaf351e33",

    cliTurns: 1,

    output: 117461,
    modelOutput: 162388,
    delta: 44927,

    apiRetry: 1,
  },

  {
    caseId: "R08",
    sampleId: 1,

    hash:
      "c118db48575e19663e6a06c5cc2e2d0880d166d20f9889199e256a8ace3a1b32",

    cliTurns: 1,

    output: 30713,
    modelOutput: 30713,
    delta: 0,

    apiRetry: 0,
  },

  {
    caseId: "R08",
    sampleId: 3,

    hash: V6_CLAUDE_COMPLETED,

    cliTurns: 1,

    output: 58699,
    modelOutput: 270966,
    delta: 212267,

    apiRetry: 8,
  },

  {
    caseId: "S01",
    sampleId: 1,

    hash: V7_FAILED_REQUEST,

    cliTurns: 1,

    output: 128000,
    modelOutput: 128000,
    delta: 0,

    apiRetry: 0,
  },

  {
    caseId: "S02",
    sampleId: 2,

    hash: V7_S02_COMPLETED,

    cliTurns: 2,

    output: 225868,
    modelOutput: 396557,
    delta: 170689,

    apiRetry: 5,

    discardedVisibleBytes: 337,
  },

  {
    caseId: "S06",
    sampleId: 3,

    hash: V8_FAILED_REQUEST,

    cliTurns: 1,

    output: 115334,
    modelOutput: 115334,
    delta: 0,

    apiRetry: 0,
  },
] as const;

const V9_USAGE = {
  codex: {
    input: 7219337,
    output: 97224,
    reasoning: 78907,
    cacheRead: 4759808,
    cacheWrite: 0,
  },

  claude: {
    input: 62,
    output: 1137051,
    reasoning: 1134609,
    cacheRead: 86938,
    cacheWrite: 265187,
  },
};

const V9_TELEMETRY = {
  codex: {
    ...emptyTelemetry(),

    apiRetry: 2,

    noticeErrors: 2,
  },

  claude: {
    ...emptyTelemetry(),

    thinking: 27094,
    apiRetry: 20,
    otherSystem: 24,
    zeroTextTruncations: 1,
  },
};

const V9_TIMING_PEAKS = {
  codex: {
    elapsedMs: 50407,
    maxSilenceMs: 48150,
  },

  claude: {
    elapsedMs: 3088764,
    maxSilenceMs: 580355,
  },
};

const V9_TRANSPORT =
  emptyV9Transport();

const V9_CLAUDE_TURNS = {
  ...emptyClaudeTurns(),

  singleEnd: 11,

  continuedEnd: 1,

  reportedTurns: 13,
  extraTurns: 1,

  syntheticUserBoundaries: 1,

  discardedTextBlocks: 1,
  discardedVisibleBytes: 337,

  multiTurnOutputTokens: 225868,
  multiTurnReasoningTokens: 225620,

  invalidated: 1,
};

const V9_CLAUDE_OUTPUT = {
  reportedRequests: 12,
  unreportedRequests: 0,

  singleGapRequests: 5,
  multiGapRequests: 1,

  pairedUsageOutputTokens: 1137051,
  unpairedUsageOutputTokens: 0,

  modelUsageOutputTokens: 1764945,

  deltaTokens: 627894,
  maxDeltaTokens: 212267,
};

const V9_FAILURE_CODE =
  "CLAUDE_RESULT_IS_ERROR_S503_STOP_STOP_SEQUENCE_R10_H1_T0_O1_TEXT0_X1";

const V9_FAILURE_STATUSES = [
  "NULL",
  "NULL",
  "502",
  "503",
  "503",
  "503",
  "503",
  "503",
  "503",
  "503",
] as const;

export const V9_FAILURES = [
  {
    role: "primary",

    requestHash: V9_FAILED_REQUEST,

    caseId: "S07",
    hard: true,

    arm: "E",
    stage: "blind",
    sampleId: 1,

    purpose: "vb3d-S07-E-blind",

    promptBytes: 29680,

    persistedCallsAtFailure: 276,

    diagnostic: {
      code: V9_FAILURE_CODE,

      status: "503",
      stop: "STOP_SEQUENCE",
      exit: "1",

      internalApiRetries: 10,

      retryStatuses: V9_FAILURE_STATUSES,

      thinkingEvents: 2086,
      thinkingBlocks: 0,

      realTextBlocks: 0,

      syntheticMessages: 1,

      outputAccounting: {
        usageOutputTokens: 2,
        modelUsageOutputTokens: 112644,
        deltaTokens: 112642,

        relation: "MODEL_GREATER",
      },

      usage: {
        input: 4,
        output: 2,
        reasoning: 0,
        cacheRead: 0,
        cacheWrite: 40170,
      },
    },

    timing: {
      elapsedMs: 887742,
      maxSilenceMs: 137201,
      lastSilenceMs: 917,
      stdoutBytes: 420686,
      stdoutChunks: 2087,
    },
  },

  {
    role: "concurrent_in_flight",

    requestHash:
      V9_CONCURRENT_FAILED_REQUEST,

    caseId: "S08",
    hard: false,

    arm: "E",
    stage: "blind",
    sampleId: 2,

    purpose: "vb3d-S08-E-blind",

    promptBytes: 29652,

    diagnostic: {
      code: V9_FAILURE_CODE,

      status: "503",
      stop: "STOP_SEQUENCE",
      exit: "1",

      internalApiRetries: 10,

      retryStatuses: V9_FAILURE_STATUSES,

      thinkingEvents: 2582,
      thinkingBlocks: 0,

      realTextBlocks: 0,

      syntheticMessages: 1,

      outputAccounting: {
        usageOutputTokens: 2,

        modelUsageOutputTokens: 139428,

        deltaTokens: 139426,

        relation: "MODEL_GREATER",
      },

      usage: {
        input: 4,
        output: 2,
        reasoning: 0,
        cacheRead: 0,
        cacheWrite: 40136,
      },
    },

    timing: {
      elapsedMs: 1318764,
      maxSilenceMs: 375644,
      lastSilenceMs: 909,
      stdoutBytes: 518369,
      stdoutChunks: 2587,
    },
  },
] as const;

export function verifyNinthInventory(
  files: Record<string, string>,

  dir?: string
): void {
  assert(
    files &&
    typeof files === "object" &&
    !Array.isArray(files) &&
    Object.keys(files).length === 553,

    "V9_FILE_COUNT"
  );

  const expected = new Set(["start.json"]);

  const hashes = new Set<string>();

  const stages = new Map<string, number>();

  const peaks = emptyTimingPeaks();

  const turns = emptyClaudeTurns();

  const output = emptyClaudeOutputTotals();

  const telemetry = {
    codex: emptyTelemetry(),

    claude: emptyTelemetry(),
  };

  const usage = {
    codex: {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },

    claude: {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
  };

  const usageKeys = [
    "cacheRead",
    "cacheWrite",
    "input",
    "output",
    "reasoning",
  ] as const;

  let codex = 0;

  let claude = 0;

  for (const [path, digest] of Object.entries(files)) {
    assert(
      typeof digest === "string" &&
      /^[a-f0-9]{64}$/.test(digest),

      "V9_HISTORICAL_DIGEST"
    );

    if (!path.startsWith("records/")) {
      continue;
    }

    const match =
      /^records\/(vb3d-([FRS]0[1-8])-((?:B|D|E)-p1|D_self-(?:p1|review)|E-blind))\/([a-f0-9]{64})\.json$/
        .exec(path);

    assert(
      match,
      "V9_HISTORICAL_RECORD_PATH"
    );

    const purpose = match[1]!;
    const caseId = match[2]!;
    const stage = match[3]!;
    const h = match[4]!;

    assert(
      !hashes.has(h),

      "V9_DUPLICATE_HASH"
    );

    assert(
      h !== V9_FAILED_REQUEST &&

      h !== V9_CONCURRENT_FAILED_REQUEST,

      "V9_FAILED_REQUEST_PRESENT"
    );

    hashes.add(h);

    const auditPath =
      `audit/${h}.json`;

    assert(
      Object.hasOwn(files, auditPath),

      "V9_MISSING_AUDIT"
    );

    expected.add(path);

    expected.add(auditPath);

    const p = stage === "E-blind"
      ? "claude"
      : "codex";

    const known = V9_CLAUDE_AUDITS.find(
      row => row.hash === h
    );

    if (p === "claude") {
      claude++;

      assert(
        known &&

        known.caseId === caseId &&

        purpose ===
          `vb3d-${known.caseId}-E-blind`,

        "V9_CLAUDE_IDENTITY"
      );
    } else {
      codex++;

      assert(
        !known,

        "V9_CODEX_IDENTITY"
      );

      if (stage.startsWith("D_self-")) {
        assert(
          hard.includes(caseId),

          "V9_HARD_SCOPE"
        );
      }

      const count =
        (stages.get(purpose) ?? 0) + 1;

      assert(
        count <= 3,

        "V9_STAGE_REPLICATES"
      );

      stages.set(purpose, count);
    }

    // 历史原件只在冻结和 live 预检时核验。
    if (dir === undefined) {
      continue;
    }

    const ab = regular(
      join(dir, auditPath)
    );

    assert.equal(
      sha(ab),

      files[auditPath],

      "V9_HISTORICAL_AUDIT_DIGEST"
    );

    const a = JSON.parse(
      ab.toString("utf8")
    );

    assert(
      a.hash === h &&

      a.model === (
        p === "claude"
          ? "claude-opus-5-5"
          : "gpt-6.3-astra"
      ) &&

      a.reasoningEffort === (
        p === "claude"
          ? "max"
          : "ultra"
      ) &&

      a.identity === (
        p === "claude"
          ? "init_assistant_modelUsage"
          : "explicit_cli_model_not_echoed"
      ) &&

      a.effortSource ===
        "explicit_cli_argument_not_echoed" &&

      a.exitCode === 0 &&

      a.toolEvents === 0 &&

      a.transportRetries === 0 &&

      Array.isArray(a.retries) &&

      a.retries.length === 0,

      "V9_HISTORICAL_AUDIT_BINDING"
    );

    for (const field of [
      "argvSha256",
      "responseSha256",
    ]) {
      assert(
        typeof a[field] === "string" &&
        /^[a-f0-9]{64}$/.test(a[field]),

        "V9_HISTORICAL_AUDIT_HASH"
      );
    }

    assertTimingAudit(
      p,

      a,

      V9_TRANSPORT_POLICY
    );

    mergeTiming(
      peaks,

      p,

      a.timing
    );

    assertTelemetryRow(
      p,

      a.telemetry,

      a.finish,

      a.responseSha256
    );

    assert.deepEqual(
      Object.keys(a.usage ?? {}).sort(),

      [...usageKeys],

      "V9_HISTORICAL_USAGE_FIELDS"
    );

    for (const k of usageKeys) {
      const value = a.usage[k];

      assert(
        Number.isSafeInteger(value) &&
        value >= 0,

        "V9_HISTORICAL_USAGE_VALUE"
      );

      usage[p][k] += value;

      assert(
        Number.isSafeInteger(usage[p][k]),

        "V9_HISTORICAL_USAGE_OVERFLOW"
      );
    }

    for (const k of TELEMETRY_FIELDS) {
      telemetry[p][k] += a.telemetry[k];

      assert(
        Number.isSafeInteger(
          telemetry[p][k]
        ),

        "V9_HISTORICAL_TELEMETRY_OVERFLOW"
      );
    }

    assertClaudeOutput(
      p,

      a.usage.output,

      a.claudeOutput
    );

    if (p === "codex") {
      assert(
        a.cli === null &&

        a.finish === "turn_completed",

        "V9_HISTORICAL_CODEX_FINISH"
      );

      continue;
    }

    assert(
      known &&

      a.cli &&

      a.cli.cliTurns === known.cliTurns &&

      a.cli.terminal === "end_turn" &&

      a.cli.stopReason === "end_turn" &&

      a.cli.isError === false &&

      a.cli.syntheticErrors === 0 &&

      a.cli.apiErrorStatus === null &&

      Array.isArray(a.cli.retryTail) &&

      a.cli.retryTail.length === 0 &&

      Array.isArray(a.cli.turns) &&

      a.cli.turns.length === known.cliTurns &&

      a.cli.turns[0]?.boundary === "first" &&

      a.telemetry.apiRetry === known.apiRetry &&

      a.usage.output === known.output,

      "V9_HISTORICAL_CLAUDE_BINDING"
    );

    assert.deepEqual(
      a.claudeOutput,

      {
        usageOutputTokens:
          known.output,

        modelUsageOutputTokens:
          known.modelOutput,

        deltaTokens:
          known.delta,
      },

      "V9_HISTORICAL_DUAL_OUTPUT"
    );

    if (known.cliTurns === 2) {
      assert(
        a.finish === "max_tokens" &&

        a.telemetry.zeroTextTruncations === 1 &&

        a.responseSha256 === sha("") &&

        a.cli.turns[0].textBlocks === 0 &&

        a.cli.turns[0].utf8Bytes === 0 &&

        a.cli.turns[1].boundary ===
          "synthetic_user" &&

        a.cli.turns[1].utf8Bytes ===
          known.discardedVisibleBytes &&

        a.usage.reasoning === 225620,

        "V9_HISTORICAL_CONTINUATION"
      );

      assertCliOutcome(
        "claude",

        "",

        a
      );
    } else {
      assert(
        a.finish === "end_turn" &&

        a.telemetry.zeroTextTruncations === 0 &&

        a.cli.resultBinding === "last_turn" &&

        a.cli.turns[0].messageIdSha256 === null &&

        Number.isSafeInteger(
          a.cli.turns[0].textBlocks
        ) &&

        a.cli.turns[0].textBlocks > 0 &&

        Number.isSafeInteger(
          a.cli.turns[0].utf8Bytes
        ) &&

        a.cli.turns[0].utf8Bytes >= 0,

        "V9_HISTORICAL_SINGLE_TURN"
      );
    }

    mergeClaudeTurns(
      turns,

      a.cli,

      a.usage
    );

    mergeClaudeOutput(
      output,

      a.usage.output,

      a.claudeOutput,

      a.cli.cliTurns
    );
  }

  assert.equal(codex, 264, "V9_CODEX_COUNT");

  assert.equal(claude, 12, "V9_CLAUDE_COUNT");

  assert.equal(
    hashes.size,

    276,

    "V9_RECORD_COUNT"
  );

  assert.equal(
    stages.size,

    88,

    "V9_CODEX_STAGE_COUNT"
  );

  for (const count of stages.values()) {
    assert.equal(
      count,

      3,

      "V9_CODEX_REPLICATES"
    );
  }

  for (const row of V9_CLAUDE_AUDITS) {
    assert(
      hashes.has(row.hash),

      "V9_MISSING_CLAUDE_RECORD"
    );
  }

  assert.deepEqual(
    Object.keys(files).sort(),

    [...expected].sort(),

    "V9_FILE_SET"
  );

  if (dir !== undefined) {
    assertClaudeTurnTotals(
      turns,

      12
    );

    assertClaudeOutputTotals(
      output,

      12,

      usage.claude.output
    );

    assert.deepEqual(
      usage,

      V9_USAGE,

      "V9_HISTORICAL_USAGE_DRIFT"
    );

    assert.deepEqual(
      telemetry,

      V9_TELEMETRY,

      "V9_HISTORICAL_TELEMETRY_DRIFT"
    );

    assert.deepEqual(
      peaks,

      V9_TIMING_PEAKS,

      "V9_HISTORICAL_TIMING_DRIFT"
    );

    assert.deepEqual(
      turns,

      V9_CLAUDE_TURNS,

      "V9_HISTORICAL_TURNS_DRIFT"
    );

    assert.deepEqual(
      output,

      V9_CLAUDE_OUTPUT,

      "V9_HISTORICAL_OUTPUT_DRIFT"
    );
  }
}

function ninthIncident(
  files: Record<string, string>
) {
  return {
    schemaVersion: 1,

    ...V9,

    status: "ABORTED_BEFORE_SCORING",

    observedFailure:
      V9_FAILURES[0],

    concurrentFailure:
      V9_FAILURES[1],

    observedParserBoundary: {
      function: "classifyClaudeFailure",

      rejectedUsageInvariant:
        "output_equals_reasoning",

      rejectedModelOutputInvariant:
        "model_output_equals_primary",

      retryAttemptSequence:
        "NOT_RECORDED_IN_V9_DIAGNOSTIC",

      retriesAfterProgress:
        "NOT_RECORDED_IN_V9_DIAGNOSTIC",
    },

    independentProbe: {
      cliVersion: "2.1.334",

      d1: {
        observedRetrySegments: [
          {
            maxRetries: 10,

            attempts: [1, 2],
          },

          {
            maxRetries: 8,

            attempts: [
              1, 2, 3, 4,
              5, 6, 7, 8,
            ],
          },
        ],

        internalApiRetries: 10,

        retriesAfterProgress: 9,

        usageOutputTokens: 2,

        modelUsageOutputTokens: 2666,

        deltaTokens: 2664,
      },

      p1: {
        internalApiRetries: 9,

        terminalBudget: 8,

        retriesAfterProgress: 8,
      },

      d2: {
        internalApiRetries: 9,

        terminalBudget: 9,

        retriesAfterProgress: 9,
      },

      e2a: {
        internalApiRetries: 10,

        apiError: "connection_failed",

        apiStatus: null,

        inputTokens: 22,

        usageOutputTokens: 11,

        modelUsageOutputTokens: 14663,

        reasoningTokens: 0,
      },

      visibleTextControls: [
        "P3",
        "P4",
        "D3",
        "D4",
      ],

      observedVisibleTextControlTurns: 2,
    },

    plannedRequests: 336,

    persistedCodexRecords: 264,

    persistedClaudeRecords: 12,

    persistedUsage: V9_USAGE,

    persistedTelemetry: V9_TELEMETRY,

    persistedTransport: V9_TRANSPORT,

    persistedClaudeTurns: V9_CLAUDE_TURNS,

    persistedClaudeOutput: V9_CLAUDE_OUTPUT,

    persistedTimingPeaks: V9_TIMING_PEAKS,

    completedClaude: V9_CLAUDE_AUDITS,

    scored: false,

    reusedByV10: false,

    parentIncidentSha256:
      Object.fromEntries(
        PREVIOUS_INCIDENT_SHA.map(
          (digest, i) => [
            "v" + (i + 1),

            digest,
          ]
        )
      ),

    effort: {
      codex: "ultra",

      claude: "max",
    },

    successor: {
      batch: "v10",

      plannedRequests: 336,

      transportPolicy:
        V10_TRANSPORT_POLICY,
    },

    files,
  };
}

export function pinInterruption(
  create = false
) {
  const receipts:
    Record<string, string> = {};

  assert.equal(
    PREVIOUS_INCIDENT_SHA.length,

    8,

    "V10_PREVIOUS_RECEIPT_COUNT"
  );

  assert.equal(
    PARENTS.length,

    9,

    "V10_PARENT_COUNT"
  );

  // 不重新生成或重新序列化前八份中断清单。
  for (let i = 0; i < 8; i++) {
    const version = i + 1;

    const name =
      `v${version}-abort.json`;

    const bytes = regular(
      join(registryDir(9), name)
    );

    const expected =
      PREVIOUS_INCIDENT_SHA[i]!;

    assert.equal(
      sha(bytes),

      expected,

      "V10_PARENT_INCIDENT_PIN"
    );

    const r = JSON.parse(
      bytes.toString("utf8")
    );

    const counts = HISTORY_COUNTS[i]!;

    const parent = PARENTS[i]!;

    assert(
      r.schemaVersion === 1 &&

      r.runId === parent.runId &&

      r.registry === parent.registry &&

      r.protocol === parent.protocol &&

      r.status === "ABORTED_BEFORE_SCORING" &&

      r.scored === false &&

      r.persistedCodexRecords === counts.codex &&

      r.persistedClaudeRecords === counts.claude &&

      Object.keys(r.files).length === counts.files,

      "V10_PARENT_INCIDENT_SCHEMA"
    );

    const dir = interruptedDir(version);

    assertUnsealed(dir);

    assert.deepEqual(
      inventory(dir),

      r.files,

      "V10_PARENT_INVENTORY_DRIFT"
    );

    putIncident(
      name,

      bytes,

      create
    );

    receipts["v" + version] =
      expected;
  }

  const dir = interruptedDir(9);

  assertUnsealed(dir);

  const files = inventory(dir);

  const startBytes = regular(
    join(dir, "start.json")
  );

  assert.equal(
    sha(startBytes),

    files["start.json"],

    "V9_START_DIGEST"
  );

  const start = JSON.parse(
    startBytes.toString("utf8")
  );

  assert(
    start.version === 1 &&

    start.batch === "v9" &&

    start.runId === V9.runId &&

    start.startedAt === V9.startedAt &&

    start.protocol === V9.protocol &&

    start.registry === V9.registry &&

    start.timeoutMs ===
      V9_TRANSPORT_POLICY.timeoutMs &&

    start.gatewayTimeoutMs ===
      V9_TRANSPORT_POLICY.gatewayTimeoutMs &&

    Number.isInteger(start.concurrency) &&

    start.concurrency >= 1 &&

    start.concurrency <=
      V9_TRANSPORT_POLICY.globalLimit,

    "V9_START_BINDING"
  );

  assert.deepEqual(
    start.parentAbortedRuns,

    PARENTS.slice(0, 8).map(
      p => p.runId
    ),

    "V9_PARENT_RUNS"
  );

  assert.deepEqual(
    start.parentRegistries,

    PARENTS.slice(0, 8).map(
      p => p.registry
    ),

    "V9_PARENT_REGISTRIES"
  );

  assert.deepEqual(
    start.reasoningEffort,

    {
      codex: "ultra",
      claude: "max",
    },

    "V9_EFFORT_BINDING"
  );

  assert.deepEqual(
    start.transportPolicy,

    V9_TRANSPORT_POLICY,

    "V9_TRANSPORT_POLICY_DRIFT"
  );

  assert.deepEqual(
    start.idleTimeoutMs,

    V9_TRANSPORT_POLICY.idleTimeoutMs,

    "V9_IDLE_TIMEOUT_DRIFT"
  );

  verifyNinthInventory(
    files,
    dir
  );

  const bytes = Buffer.from(
    JSON.stringify(
      ninthIncident(files),

      null,

      2
    ) + "\n"
  );

  putIncident(
    "v9-abort.json",

    bytes,

    create
  );

  receipts.v9 = sha(bytes);

  const counts = HISTORY_COUNTS.reduce(
    (sum, x) => ({
      files: sum.files + x.files,

      codex: sum.codex + x.codex,

      claude: sum.claude + x.claude,
    }),

    {
      files: 0,
      codex: 0,
      claude: 0,
    }
  );

  assert.deepEqual(
    counts,

    {
      files: 3127,
      codex: 1513,
      claude: 46,
    },

    "V10_HISTORICAL_COUNTS"
  );

  assert.equal(
    counts.codex + counts.claude,

    1559,

    "V10_HISTORICAL_RESPONSES"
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

  const v9 = old[8]!;

  assert.deepEqual(
    Object.keys(next.code).sort(),

    [
      ...Object.keys(v9.code),

      ...V10_INCIDENTS,
    ].sort(),

    "V10_CODE_SCOPE_DRIFT"
  );

  for (const [path, digest] of Object.entries(v9.code)) {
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

      "V10_ARMS_DRIFT"
    );

    assert.equal(
      next.code["arms.ts"],

      parent.code["arms.ts"],

      "V10_ARM_DIGEST_DRIFT"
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

        "V10_IMMUTABLE_SOURCE_DRIFT"
      );

      assert.equal(
        next.code[name],

        parent.code[name],

        "V10_IMMUTABLE_DIGEST_DRIFT"
      );
    }
  }

  assert.equal(
    sha(readFileSync(
      new URL("./provider.ts", import.meta.url)
    )),

    v9.code["provider.ts"],

    "V10_PROVIDER_SOURCE_DRIFT"
  );

  for (
    let incident = 1;
    incident <= 8;
    incident++
  ) {
    const expected =
      PREVIOUS_INCIDENT_SHA[incident - 1]!;

    for (
      let batch = incident + 1;
      batch <= 10;
      batch++
    ) {
      assert.equal(
        next.code[
          incidentKey(batch, incident)
        ],

        expected,

        "V10_INCIDENT_DIGEST_DRIFT"
      );
    }

    const name =
      `v${incident}-abort.json`;

    const historical = regular(
      join(registryDir(9), name)
    );

    const current = regular(
      join(root, name)
    );

    assert(
      historical.equals(current) &&
      sha(current) === expected,

      "V10_INCIDENT_BYTES_DRIFT"
    );
  }

  const ninth = regular(
    join(root, "v9-abort.json")
  );

  assert.equal(
    next.code[incidentKey(10, 9)],

    sha(ninth),

    "V10_NINTH_INCIDENT_DRIFT"
  );

  const incident = JSON.parse(
    ninth.toString("utf8")
  );

  verifyNinthInventory(
    incident.files
  );

  const reconstructed = Buffer.from(
    JSON.stringify(
      ninthIncident(incident.files),

      null,

      2
    ) + "\n"
  );

  assert(
    ninth.equals(reconstructed),

    "V10_NINTH_INCIDENT_SCHEMA"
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
  ...incidentKeys(8),
  ...incidentKeys(9),
  ...incidentKeys(10),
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
          (x, i) => [
            "v" + (i + 1),

            x.files,
          ]
        )
      ),

      historicalFiles: 3127,

      excludedResponses: 1559,

      excludedCodex: 1513,
      excludedClaude: 46,

      incidentSha256:
        pinInterruption(true),
    }));
  } else if (args[0] === "--freeze") {
    pinInterruption(false);

    freeze();
  } else {
    assert.equal(
      args[0],
      "--verify"
    );

    const z = load();

    console.log(JSON.stringify({
      verified: true,

      batch: "v10",

      cases: z.cases.length,

      hard: z.cases.filter(
        c => c.hard
      ).length,

      parentRegistries:
        PARENTS.map(p => p.registry),

      experimentContentUnchanged: true,

      v1ToV2EffortOnly: true,

      v2ToV10ArmsUnchanged: true,

      statsUnchanged: true,
      d1Unchanged: true,

      providerUnchangedFromV9: true,

      excludedHistoricalResponses: 1559,

      historicalFiles: 3127,

      codexEffort: "ultra",

      claudeEffort: "max",

      transportPolicy:
        V10_TRANSPORT_POLICY,
    }));
  }
}

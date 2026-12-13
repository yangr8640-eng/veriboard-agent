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
} from "../../packages/eco-engine/src/measurement-3d.ts";
import {
  computeRequestHash,
  type LlmRequest,
} from "../../packages/llm-gateway/src/index.ts";
import { verifyEvidence } from "../stress-3c/src/verify-evidence.ts";
import { evidenceRoot, repairInput, supplyInput } from "../stress-3c/src/runner.ts";
import { store, privacy } from "../stress-3c/src/capture.ts";
import { observe } from "../stress-3c/src/observe.ts";
import type { Live } from "../stress-3c/src/live.ts";
import { answer, audited, sha, type Answer, type Input } from "./arms.ts";

export const RUN = "e5875847-13d3-43cd-b8f4-417fe620bf8a",
  root = fileURLToPath(
    new URL("../../fixtures/ablation-3d/v5/", import.meta.url)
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

const previousRoot = fileURLToPath(
  new URL("../../fixtures/ablation-3d/v1/", import.meta.url)
);

const interruptedRoot = resolve(fileURLToPath(
  new URL("../../fixtures/ablation-3d-llm-cache/v1/", import.meta.url)
));

const INCIDENT_KEY =
  "../../fixtures/ablation-3d/v2/v1-abort.json";

const incidentPath = join(root, "v1-abort.json");

export const V2 = Object.freeze({
  protocol: "54db79d68d39950b38cb4a276119f8cfc0292e12",
  registry: "731934e8b2952428b83f8f9848adcd16833766ef803a1c5ea4338f22ec761ad1",
  runId: "d8c269f4-511f-4b71-97ca-38d88dd73410",
  startedAt: "2026-12-13T13:10:25.636Z",
});

const FIRST_INCIDENT_SHA =
  "e145d311d8005f32b890698860e4fa733e5a3fdefe123fc930570f91b9c96d21";

const secondRoot = fileURLToPath(
  new URL("../../fixtures/ablation-3d/v2/", import.meta.url)
);

const secondInterrupted = resolve(fileURLToPath(
  new URL(
    "../../fixtures/ablation-3d-llm-cache/v2/",
    import.meta.url
  )
));

const V3_FIRST =
  "../../fixtures/ablation-3d/v3/v1-abort.json";

const V3_SECOND =
  "../../fixtures/ablation-3d/v3/v2-abort.json";

export const V3 = Object.freeze({
  protocol: "9b7bd3eecfa5147da29b14308900be4e966b223e",
  registry: "2a95e900df7d33c004fe8bd7cfa4e473d3288e489c73feac508933f773999744",
  runId: "4c361507-7186-4404-974b-2137e2183c2c",
  startedAt: "2026-12-13T14:34:02.485Z",
});

const SECOND_INCIDENT_SHA =
  "ec74163caeaad37d383e1b924107c786bfe6a0eaff7ebc46401b2193b927dfc0";

const V3_FAILED_REQUEST =
  "3f70c0a36885d8cff71069e65cbac959278811393283dc70f184065f2aa1cc4f";

const thirdRoot = fileURLToPath(
  new URL("../../fixtures/ablation-3d/v3/", import.meta.url)
);

const thirdInterrupted = resolve(fileURLToPath(
  new URL(
    "../../fixtures/ablation-3d-llm-cache/v3/",
    import.meta.url
  )
));

const V4_FIRST =
  "../../fixtures/ablation-3d/v4/v1-abort.json";

const V4_SECOND =
  "../../fixtures/ablation-3d/v4/v2-abort.json";

const V4_THIRD =
  "../../fixtures/ablation-3d/v4/v3-abort.json";

export const V4 = Object.freeze({
  protocol: "8d341c5e1dff382681a70e993d9b9033b61e2e21",
  registry: "128725baa3f04f5c5dde2eb84fc1b8be319472f05bae664abd381a142f033433",
  runId: "6f8e01c9-5deb-40b2-b08b-baa0c0f28c09",
  startedAt: "2026-12-13T15:13:13.704Z",
});

const THIRD_INCIDENT_SHA =
  "de35d470c1d26c81f20567f77dfc657a931ddf0adec849716dd27e3324868547";

const V4_FAILED_REQUEST =
  "4a3779c350de975e601a27b2636d74163bfac048350baa1718abd380f33e0387";

const fourthRoot = fileURLToPath(
  new URL("../../fixtures/ablation-3d/v4/", import.meta.url)
);

const fourthInterrupted = resolve(fileURLToPath(
  new URL(
    "../../fixtures/ablation-3d-llm-cache/v4/",
    import.meta.url
  )
));

const V5_INCIDENTS = [
  "../../fixtures/ablation-3d/v5/v1-abort.json",
  "../../fixtures/ablation-3d/v5/v2-abort.json",
  "../../fixtures/ablation-3d/v5/v3-abort.json",
  "../../fixtures/ablation-3d/v5/v4-abort.json",
] as const;

const PRIOR_INCIDENTS = Object.freeze({
  v1: FIRST_INCIDENT_SHA,
  v2: SECOND_INCIDENT_SHA,
  v3: THIRD_INCIDENT_SHA,
});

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

function pinFirstInterruption(create = false): string {
  const dir = interruptedRoot;

  for (const p of [
    dir + ".sha256",
    join(dir, "index.json"),
    join(dir, "trials.json"),
  ]) {
    assert(!existsSync(p), "V1_UNEXPECTED_FINALIZATION");
  }

  const files = inventory(dir);

  const start = JSON.parse(
    regular(join(dir, "start.json")).toString("utf8")
  );

  assert.equal(start.runId, V1.runId);
  assert.equal(start.protocol, V1.protocol);
  assert.equal(start.registry, V1.registry);

  const expected = new Set(["start.json"]);
  const seen = new Set<string>();

  for (const path of Object.keys(files)) {
    if (!path.startsWith("records/")) continue;

    const match =
      /^records\/vb3d-[FRS]0[1-8]-(?:(?:B|D|E)-p1|D_self-(?:p1|review))\/([a-f0-9]{64})\.json$/
        .exec(path);

    assert(match, "V1_UNEXPECTED_PROVIDER_RECORD");

    const h = match[1]!;

    assert(!seen.has(h), "V1_DUPLICATE_HASH");
    seen.add(h);

    const auditPath = `audit/${h}.json`;

    const audit = JSON.parse(
      regular(join(dir, auditPath)).toString("utf8")
    );

    assert(
      audit.hash === h &&
      audit.model === "gpt-6.3-astra" &&
      audit.exitCode === 0 &&
      audit.toolEvents === 0,
      "V1_AUDIT_MISMATCH"
    );

    expected.add(path);
    expected.add(auditPath);
  }

  assert.equal(seen.size, 19, "V1_RECORD_COUNT");
  assert.equal(Object.keys(files).length, 39, "V1_FILE_COUNT");

  assert.deepEqual(
    Object.keys(files).sort(),
    [...expected].sort(),
    "V1_FILE_SET"
  );

  const receipt = {
    schemaVersion: 1,
    ...V1,
    status: "ABORTED_BEFORE_SCORING",
    observedError: "CLAUDE_ASSISTANT",
    reproducedParserDefect: "system/thinking_tokens",
    plannedRequests: 336,
    persistedCodexRecords: 19,
    persistedClaudeRecords: 0,
    scored: false,
    reusedByV2: false,

    previousEffort: {
      codex: "high",
      claude: "not_explicitly_configured",
    },

    successor: {
      batch: "v2",
      codex: "ultra",
      claude: "max",
      timeoutMs: 1_800_000,
      plannedRequests: 336,
      reason: "parser_fix_and_user_requested_effort_upgrade",
    },

    files,
  };

  const bytes = Buffer.from(
    JSON.stringify(receipt, null, 2) + "\n"
  );

  privacy(bytes);

  if (create && !existsSync(incidentPath)) {
    mkdirSync(root, { recursive: true });
    writeFileSync(incidentPath, bytes, { flag: "wx" });
  }

  assert(
    regular(incidentPath).equals(bytes),
    "V1_INTERRUPTION_RECEIPT_DRIFT"
  );

  return sha(bytes);
}

function pinPreviousInterruptions(create = false) {
  const first = pinFirstInterruption(create);

  assert.equal(
    first,
    FIRST_INCIDENT_SHA,
    "V1_INCIDENT_DRIFT"
  );

  assert.equal(
    sha(regular(join(secondRoot, "v1-abort.json"))),
    FIRST_INCIDENT_SHA,
    "V2_PARENT_INCIDENT_DRIFT"
  );

  const dir = secondInterrupted;

  for (const path of [
    dir + ".sha256",
    join(dir, "index.json"),
    join(dir, "trials.json"),
  ]) {
    assert(!existsSync(path), "V2_UNEXPECTED_FINALIZATION");
  }

  const files = inventory(dir);

  const start = JSON.parse(
    regular(join(dir, "start.json")).toString("utf8")
  );

  assert.equal(start.batch, "v2");
  assert.equal(start.runId, V2.runId);
  assert.equal(start.startedAt, V2.startedAt);
  assert.equal(start.registry, V2.registry);
  assert.equal(start.protocol, V2.protocol);
  assert.equal(start.parentAbortedRun, V1.runId);
  assert.equal(start.parentRegistry, V1.registry);

  assert.deepEqual(start.reasoningEffort, {
    codex: "ultra",
    claude: "max",
  });

  const expected = new Set(["start.json"]);
  const seen = new Set<string>();

  let codex = 0;
  let claude = 0;

  for (const path of Object.keys(files)) {
    if (!path.startsWith("records/")) continue;

    const match =
      /^records\/vb3d-[FRS]0[1-8]-((?:B|D|E)-p1|D_self-(?:p1|review)|E-blind)\/([a-f0-9]{64})\.json$/
        .exec(path);

    assert(match, "V2_UNEXPECTED_PROVIDER_RECORD");

    const stage = match[1]!;
    const h = match[2]!;

    assert(!seen.has(h), "V2_DUPLICATE_HASH");
    seen.add(h);

    const auditPath = `audit/${h}.json`;

    const a = JSON.parse(
      regular(join(dir, auditPath)).toString("utf8")
    );

    const isClaude = stage === "E-blind";

    assert.equal(a.hash, h);
    assert.equal(
      a.model,
      isClaude ? "claude-opus-5-5" : "gpt-6.3-astra"
    );
    assert.equal(
      a.reasoningEffort,
      isClaude ? "max" : "ultra"
    );

    assert.equal(a.exitCode, 0);
    assert.equal(a.toolEvents, 0);
    assert.equal(a.timeoutMs, 1_800_000);

    assert(
      /^[a-f0-9]{64}$/.test(a.responseSha256),
      "V2_RESPONSE_DIGEST"
    );

    if (isClaude) claude++;
    else codex++;

    expected.add(path);
    expected.add(auditPath);
  }

  assert.equal(codex, 48);
  assert.equal(claude, 10);
  assert.equal(seen.size, 58);
  assert.equal(Object.keys(files).length, 117);

  assert.deepEqual(
    Object.keys(files).sort(),
    [...expected].sort(),
    "V2_FILE_SET"
  );

  const incident = {
    schemaVersion: 1,
    ...V2,
    status: "ABORTED_BEFORE_SCORING",
    observedError: "CLAUDE_ASSISTANT",
    exactTrigger: "NOT_PRESERVED",
    independentlyObservedCompatibilityRisks: [
      "system/ui_invalidate",
      "system/api_retry.error.message",
      "streaming_assistant_fragment",
    ],
    plannedRequests: 336,
    persistedCodexRecords: codex,
    persistedClaudeRecords: claude,
    scored: false,
    reusedByV3: false,
    parentIncidentSha256: first,
    effort: {
      codex: "ultra",
      claude: "max",
    },
    files,
  };

  const bytes = Buffer.from(
    JSON.stringify(incident, null, 2) + "\n"
  );

  privacy(bytes);

  const dest = join(root, "v2-abort.json");

  if (create && !existsSync(dest)) {
    mkdirSync(root, { recursive: true });
    writeFileSync(dest, bytes, { flag: "wx" });
  }

  assert(
    regular(dest).equals(bytes),
    "V2_INTERRUPTION_RECEIPT_DRIFT"
  );

  return {
    v1: first,
    v2: sha(bytes),
  };
}

function pinThroughV3(create = false) {
  const previous = pinPreviousInterruptions(create);

  assert.equal(
    previous.v1,
    FIRST_INCIDENT_SHA,
    "V1_INCIDENT_DRIFT"
  );

  assert.equal(
    previous.v2,
    SECOND_INCIDENT_SHA,
    "V2_INCIDENT_DRIFT"
  );

  for (const [name, expected] of [
    ["v1-abort.json", FIRST_INCIDENT_SHA],
    ["v2-abort.json", SECOND_INCIDENT_SHA],
  ] as const) {
    const old = regular(join(thirdRoot, name));
    const copied = regular(join(root, name));

    assert.equal(sha(old), expected, "V3_PARENT_INCIDENT_DRIFT");

    assert(
      copied.equals(old),
      "V4_PARENT_INCIDENT_COPY_DRIFT"
    );
  }

  const dir = thirdInterrupted;

  for (const path of [
    dir + ".sha256",
    join(dir, "index.json"),
    join(dir, "trials.json"),
  ]) {
    assert(!existsSync(path), "V3_UNEXPECTED_FINALIZATION");
  }

  const files = inventory(dir);

  const start = JSON.parse(
    regular(join(dir, "start.json")).toString("utf8")
  );

  assert.equal(start.batch, "v3");
  assert.equal(start.runId, V3.runId);
  assert.equal(start.startedAt, V3.startedAt);
  assert.equal(start.protocol, V3.protocol);
  assert.equal(start.registry, V3.registry);
  assert.equal(start.transportPolicy?.version, 3);
  assert.equal(start.transportPolicy?.claudeLimit, 2);
  assert.equal(start.timeoutMs, 1_800_000);

  assert.deepEqual(
    start.parentAbortedRuns,
    [V1.runId, V2.runId]
  );

  assert.deepEqual(
    start.parentRegistries,
    [V1.registry, V2.registry]
  );

  assert.deepEqual(
    start.reasoningEffort,
    { codex: "ultra", claude: "max" }
  );

  const expected = new Set(["start.json"]);
  const seen = new Set<string>();

  let codex = 0;
  let claude = 0;
  let claudeApiRetries = 0;

  for (const path of Object.keys(files)) {
    if (!path.startsWith("records/")) continue;

    const match =
      /^records\/vb3d-[FRS]0[1-8]-((?:B|D|E)-p1|D_self-(?:p1|review)|E-blind)\/([a-f0-9]{64})\.json$/
        .exec(path);

    assert(match, "V3_UNEXPECTED_PROVIDER_RECORD");

    const stage = match[1]!;
    const h = match[2]!;

    assert(!seen.has(h), "V3_DUPLICATE_HASH");
    assert.notEqual(h, V3_FAILED_REQUEST, "V3_FAILED_REQUEST_PRESENT");

    seen.add(h);

    const auditPath = `audit/${h}.json`;

    const a = JSON.parse(
      regular(join(dir, auditPath)).toString("utf8")
    );

    const isClaude = stage === "E-blind";

    assert.equal(a.hash, h);

    assert.equal(
      a.model,
      isClaude ? "claude-opus-5-5" : "gpt-6.3-astra"
    );

    assert.equal(
      a.reasoningEffort,
      isClaude ? "max" : "ultra"
    );

    assert.equal(a.exitCode, 0);
    assert.equal(a.toolEvents, 0);
    assert.equal(a.timeoutMs, 1_800_000);

    assert.equal(
      a.finish,
      isClaude ? "end_turn" : "turn_completed",
      "V3_FINISH_DRIFT"
    );

    assert(
      /^[a-f0-9]{64}$/.test(a.responseSha256),
      "V3_RESPONSE_DIGEST"
    );

    assert(
      /^[a-f0-9]{64}$/.test(a.argvSha256),
      "V3_ARGV_DIGEST"
    );

    assert(
      Number.isSafeInteger(a.telemetry?.apiRetry) &&
      a.telemetry.apiRetry >= 0,
      "V3_TELEMETRY_DRIFT"
    );

    if (isClaude) {
      claude++;
      claudeApiRetries += a.telemetry.apiRetry;
    } else {
      codex++;
    }

    expected.add(path);
    expected.add(auditPath);
  }

  assert.equal(codex, 23);
  assert.equal(claude, 2);
  assert.equal(claudeApiRetries, 2);
  assert.equal(seen.size, 25);
  assert.equal(Object.keys(files).length, 51);

  assert.deepEqual(
    Object.keys(files).sort(),
    [...expected].sort(),
    "V3_FILE_SET"
  );

  const receipt = {
    schemaVersion: 1,
    ...V3,

    status: "ABORTED_BEFORE_SCORING",

    observedFailure: {
      provider: "codex",
      requestHash: V3_FAILED_REQUEST,
      caseId: "S01",
      arm: "E",
      stage: "p1",
      sampleId: 1,
      code: "CODEX_TOOL_OR_ERROR",
      persistedCallsAtFailure: 22,
    },

    exactTrigger: "NOT_PRESERVED",

    independentlyReproducedParserDefect:
      "codex_error_reconnecting_notification",

    plannedRequests: 336,
    persistedCodexRecords: codex,
    persistedClaudeRecords: claude,
    persistedClaudeApiRetryEvents: claudeApiRetries,

    scored: false,
    reusedByV4: false,

    parentIncidentSha256: {
      v1: previous.v1,
      v2: previous.v2,
    },

    effort: {
      codex: "ultra",
      claude: "max",
    },

    files,
  };

  const bytes = Buffer.from(
    JSON.stringify(receipt, null, 2) + "\n"
  );

  privacy(bytes);

  const dest = join(root, "v3-abort.json");

  if (create && !existsSync(dest)) {
    mkdirSync(root, { recursive: true });
    writeFileSync(dest, bytes, { flag: "wx" });
  }

  assert(
    regular(dest).equals(bytes),
    "V3_INTERRUPTION_RECEIPT_DRIFT"
  );

  return {
    ...previous,
    v3: sha(bytes),
  };
}

function verifyFourthInventory(
  files: Record<string, string>,
  dir?: string
): void {
  const expected = new Set(["start.json"]);
  const seen = new Set<string>();

  let codex = 0;
  let claude = 0;

  let codexApiRetries = 0;
  let claudeApiRetries = 0;

  assert(
    files &&
    typeof files === "object" &&
    !Array.isArray(files) &&
    Object.keys(files).length === 389,
    "V4_FILE_COUNT"
  );

  for (const [path, digest] of Object.entries(files)) {
    assert(
      typeof digest === "string" &&
      /^[a-f0-9]{64}$/.test(digest),
      "V4_ARTIFACT_DIGEST"
    );

    if (!path.startsWith("records/")) continue;

    const match =
      /^records\/(vb3d-[FRS]0[1-8]-((?:B|D|E)-p1|D_self-(?:p1|review)|E-blind))\/([a-f0-9]{64})\.json$/
        .exec(path);

    assert(match, "V4_UNEXPECTED_PROVIDER_RECORD");

    const purpose = match[1]!;
    const stage = match[2]!;
    const h = match[3]!;

    assert(!seen.has(h), "V4_DUPLICATE_HASH");

    assert.notEqual(
      h,
      V4_FAILED_REQUEST,
      "V4_FAILED_REQUEST_PRESENT"
    );

    seen.add(h);

    const auditPath = `audit/${h}.json`;

    assert(
      Object.hasOwn(files, auditPath),
      "V4_MISSING_AUDIT"
    );

    expected.add(path);
    expected.add(auditPath);

    const isClaude = stage === "E-blind";

    if (isClaude) claude++;
    else codex++;

    // 公开回放只依赖已提交的中断清单。
    // 冻结及 live 预检额外核验本地历史原件。
    if (dir === undefined) continue;

    const rb = regular(join(dir, path));
    const ab = regular(join(dir, auditPath));

    assert.equal(sha(rb), digest, "V4_RECORD_DRIFT");

    assert.equal(
      sha(ab),
      files[auditPath],
      "V4_AUDIT_DRIFT"
    );

    const r = JSON.parse(rb.toString("utf8"));
    const a = JSON.parse(ab.toString("utf8"));

    const provider = isClaude ? "claude" : "codex";

    const model = isClaude
      ? "claude-opus-5-5"
      : "gpt-6.3-astra";

    const effort = isClaude ? "max" : "ultra";

    assert(
      r.schemaVersion === 1 &&
      r.requestHash === h &&
      r.providerId === provider &&
      r.requestedModel === model &&
      r.actualModel === model &&
      r.purpose === purpose &&
      typeof r.prompt === "string" &&
      typeof r.rawText === "string" &&
      [1, 2, 3].includes(r.sampleId),
      "V4_RECORD_BINDING"
    );

    assert.deepEqual(
      r.params,
      { reasoningEffort: effort },
      "V4_RECORD_EFFORT"
    );

    const q: LlmRequest = {
      providerId: provider,
      model,
      purpose,
      prompt: r.prompt,
      sampleId: r.sampleId,
      params: { reasoningEffort: effort },
    };

    assert.equal(
      computeRequestHash(q),
      h,
      "V4_REQUEST_HASH"
    );

    assert(
      a.hash === h &&
      a.model === model &&
      a.reasoningEffort === effort &&
      a.effortSource ===
        "explicit_cli_argument_not_echoed" &&
      a.exitCode === 0 &&
      a.toolEvents === 0 &&
      a.timeoutMs === 1_800_000 &&
      a.responseSha256 === sha(r.rawText) &&
      typeof a.argvSha256 === "string" &&
      /^[a-f0-9]{64}$/.test(a.argvSha256),
      "V4_AUDIT_BINDING"
    );

    assert.equal(
      a.identity,
      isClaude
        ? "init_assistant_modelUsage"
        : "explicit_cli_model_not_echoed",
      "V4_IDENTITY"
    );

    assert.deepEqual(
      Object.keys(a.telemetry ?? {}).sort(),
      [
        "apiRetry",
        "otherSystem",
        "rateLimit",
        "thinking",
      ],
      "V4_TELEMETRY_SCHEMA"
    );

    assert(
      Object.values(a.telemetry).every(n =>
        typeof n === "number" &&
        Number.isSafeInteger(n) &&
        n >= 0
      ),
      "V4_TELEMETRY_VALUE"
    );

    assert.deepEqual(
      Object.keys(a.usage ?? {}).sort(),
      [
        "cacheRead",
        "cacheWrite",
        "input",
        "output",
        "reasoning",
      ],
      "V4_USAGE_SCHEMA"
    );

    assert(
      Object.values(a.usage).every(n =>
        typeof n === "number" &&
        Number.isSafeInteger(n) &&
        n >= 0
      ),
      "V4_USAGE_VALUE"
    );

    assert(
      Array.isArray(a.retries) &&
      a.retries.length <= 2 &&
      a.transportRetries === a.retries.length,
      "V4_RETRY_SCHEMA"
    );

    if (isClaude) {
      assert(
        a.finish === "end_turn" ||
        a.finish === "max_tokens",
        "V4_CLAUDE_FINISH"
      );

      claudeApiRetries += a.telemetry.apiRetry;
    } else {
      assert(
        a.finish === "turn_completed" &&
        a.telemetry.thinking === 0 &&
        a.telemetry.rateLimit === 0,
        "V4_CODEX_FINISH"
      );

      codexApiRetries += a.telemetry.apiRetry;
    }
  }

  assert.equal(codex, 192, "V4_CODEX_COUNT");
  assert.equal(claude, 2, "V4_CLAUDE_COUNT");
  assert.equal(seen.size, 194, "V4_RECORD_COUNT");

  assert.deepEqual(
    Object.keys(files).sort(),
    [...expected].sort(),
    "V4_FILE_SET"
  );

  if (dir !== undefined) {
    assert.equal(
      codexApiRetries,
      0,
      "V4_CODEX_RETRY_COUNT"
    );

    assert.equal(
      claudeApiRetries,
      1,
      "V4_CLAUDE_RETRY_COUNT"
    );
  }
}

function fourthIncident(
  files: Record<string, string>
) {
  return {
    schemaVersion: 1,
    ...V4,

    status: "ABORTED_BEFORE_SCORING",

    observedFailure: {
      provider: "codex",
      requestHash: V4_FAILED_REQUEST,
      caseId: "F08",
      arm: "E",
      stage: "p1",
      sampleId: 3,
      code: "CODEX_EVENT_2_TYPE_ERROR_ITEM_NONE",
      persistedCallsAtFailure: 192,
    },

    exactTrigger: "NOT_PRESERVED",

    observedParserBoundary: {
      exitCode: 0,
      terminalEvent: "turn.completed",
      rejectedEventIndex: 2,
      rejectedEventType: "error",
      rejectionBranch: "NOT_DISTINGUISHABLE",
    },

    compatibilityRisks: [
      "codex_nonfatal_notice_schema",
      "claude_max_tokens_without_text_block",
    ],

    plannedRequests: 336,

    persistedCodexRecords: 192,
    persistedClaudeRecords: 2,

    persistedCodexApiRetryEvents: 0,
    persistedClaudeApiRetryEvents: 1,

    scored: false,
    reusedByV5: false,

    parentIncidentSha256: PRIOR_INCIDENTS,

    effort: {
      codex: "ultra",
      claude: "max",
    },

    files,
  };
}

export function pinInterruption(create = false) {
  const previous = pinThroughV3(create);

  assert.deepEqual(
    previous,
    PRIOR_INCIDENTS,
    "V5_PRIOR_INCIDENT_DRIFT"
  );

  for (const [name, digest] of [
    ["v1-abort.json", FIRST_INCIDENT_SHA],
    ["v2-abort.json", SECOND_INCIDENT_SHA],
    ["v3-abort.json", THIRD_INCIDENT_SHA],
  ] as const) {
    const parent = regular(join(fourthRoot, name));
    const copied = regular(join(root, name));

    assert.equal(
      sha(parent),
      digest,
      "V4_PARENT_INCIDENT_DRIFT"
    );

    assert(
      copied.equals(parent),
      "V5_PARENT_INCIDENT_COPY_DRIFT"
    );
  }

  const dir = fourthInterrupted;

  for (const path of [
    dir + ".sha256",
    join(dir, "index.json"),
    join(dir, "trials.json"),
  ]) {
    assert(!existsSync(path), "V4_UNEXPECTED_FINALIZATION");
  }

  const files = inventory(dir);

  const start = JSON.parse(
    regular(join(dir, "start.json")).toString("utf8")
  );

  assert(
    start.version === 1 &&
    start.batch === "v4" &&
    start.runId === V4.runId &&
    start.startedAt === V4.startedAt &&
    start.protocol === V4.protocol &&
    start.registry === V4.registry &&
    start.timeoutMs === 1_800_000 &&
    Number.isInteger(start.concurrency) &&
    start.concurrency >= 1 &&
    start.concurrency <= 4,
    "V4_START_BINDING"
  );

  assert.deepEqual(
    start.parentAbortedRuns,
    [V1.runId, V2.runId, V3.runId],
    "V4_PARENT_RUNS"
  );

  assert.deepEqual(
    start.parentRegistries,
    [V1.registry, V2.registry, V3.registry],
    "V4_PARENT_REGISTRIES"
  );

  assert.deepEqual(
    start.reasoningEffort,
    { codex: "ultra", claude: "max" },
    "V4_EFFORT"
  );

  assert.deepEqual(
    start.transportPolicy,
    {
      version: 4,
      globalLimit: 4,
      claudeLimit: 2,
      retryDelaysMs: [5000, 15000],
      claudeSessionPersistence: false,
      timeoutMs: 1_800_000,
      maxTokensPolicy: "invalidate_without_resampling",
      continuationPolicy: "reject",
      codexDisabledFeatures: [
        "shell_tool",
        "multi_agent",
      ],
      codexReconnectPolicy: "successful_turn_only",
      codexOuterRetryPolicy:
        "pre_spawn_resource_failure_only",
    },
    "V4_TRANSPORT_POLICY"
  );

  verifyFourthInventory(files, dir);

  const bytes = Buffer.from(
    JSON.stringify(fourthIncident(files), null, 2) +
    "\n"
  );

  privacy(bytes);

  const dest = join(root, "v4-abort.json");

  if (create && !existsSync(dest)) {
    mkdirSync(root, { recursive: true });

    writeFileSync(dest, bytes, { flag: "wx" });
  }

  assert(
    regular(dest).equals(bytes),
    "V4_INTERRUPTION_RECEIPT_DRIFT"
  );

  return {
    ...previous,
    v4: sha(bytes),
  };
}

export function preserveExperiment<T extends {
  code: Record<string, string>;
}>(next: T): T {
  const parents = [
    { dir: previousRoot, pin: V1.registry },
    { dir: secondRoot, pin: V2.registry },
    { dir: thirdRoot, pin: V3.registry },
    { dir: fourthRoot, pin: V4.registry },
  ];

  const old = parents.map(({ dir, pin }) => {
    const bytes = regular(join(dir, "registry.json"));

    assert.equal(
      sha(bytes),
      pin,
      "PARENT_REGISTRY_DRIFT"
    );

    assert.equal(
      regular(join(dir, "registry.sha256"))
        .toString("utf8"),
      pin + "\n",
      "PARENT_REGISTRY_LOCK_DRIFT"
    );

    const data = JSON.parse(bytes.toString("utf8")) as {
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
  const v2 = old[1]!;
  const v3 = old[2]!;
  const v4 = old[3]!;

  assert.deepEqual(
    Object.keys(next.code).sort(),
    [
      ...Object.keys(v4.code),
      ...V5_INCIDENTS,
    ].sort(),
    "V5_CODE_SCOPE_DRIFT"
  );

  for (const [path, digest] of Object.entries(v4.code)) {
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

  assertArmsDelta(arms, v1.code["arms.ts"]!);

  for (const parent of [v2, v3, v4]) {
    assert.equal(
      sha(arms),
      parent.code["arms.ts"],
      "V5_ARMS_DRIFT"
    );

    assert.equal(
      next.code["arms.ts"],
      parent.code["arms.ts"],
      "V5_ARM_DIGEST_DRIFT"
    );
  }

  const statsDigest = sha(readFileSync(
    new URL("./stats.ts", import.meta.url)
  ));

  for (const parent of [v1, v2, v3, v4]) {
    assert.equal(
      next.code["stats.ts"],
      parent.code["stats.ts"],
      "V5_STATS_DRIFT"
    );

    assert.equal(
      statsDigest,
      parent.code["stats.ts"],
      "V5_STATS_SOURCE_DRIFT"
    );
  }

  for (const path of [
    INCIDENT_KEY,
    V3_FIRST,
    V4_FIRST,
    V5_INCIDENTS[0],
  ]) {
    assert.equal(
      next.code[path],
      FIRST_INCIDENT_SHA,
      "V5_FIRST_INCIDENT_DRIFT"
    );
  }

  for (const path of [
    V3_SECOND,
    V4_SECOND,
    V5_INCIDENTS[1],
  ]) {
    assert.equal(
      next.code[path],
      SECOND_INCIDENT_SHA,
      "V5_SECOND_INCIDENT_DRIFT"
    );
  }

  for (const path of [
    V4_THIRD,
    V5_INCIDENTS[2],
  ]) {
    assert.equal(
      next.code[path],
      THIRD_INCIDENT_SHA,
      "V5_THIRD_INCIDENT_DRIFT"
    );
  }

  const fourth = regular(join(root, "v4-abort.json"));

  assert.equal(
    next.code[V5_INCIDENTS[3]],
    sha(fourth),
    "V5_FOURTH_INCIDENT_DRIFT"
  );

  const incident = JSON.parse(fourth.toString("utf8"));

  verifyFourthInventory(incident.files);

  const reconstructed = Buffer.from(
    JSON.stringify(
      fourthIncident(incident.files),
      null,
      2
    ) + "\n"
  );

  assert(
    fourth.equals(reconstructed),
    "V5_FOURTH_INCIDENT_SCHEMA"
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
  INCIDENT_KEY,
  "transport-v3.ts",
  V3_FIRST,
  V3_SECOND,
  V4_FIRST,
  V4_SECOND,
  V4_THIRD,
  ...V5_INCIDENTS,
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
      files: {
        v1: 39,
        v2: 117,
        v3: 51,
        v4: 389,
      },
      historicalFiles: 596,
      excludedResponses: 296,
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
      batch: "v5",
      cases: z.cases.length,
      hard: z.cases.filter(c => c.hard).length,

      parentRegistries: [
        V1.registry,
        V2.registry,
        V3.registry,
        V4.registry,
      ],

      experimentContentUnchanged: true,
      v1ToV2EffortOnly: true,
      v2ToV5ArmsUnchanged: true,
      statsUnchanged: true,

      excludedHistoricalResponses: 296,

      codexEffort: "ultra",
      claudeEffort: "max",

      codexDisabledFeatures: [
        "shell_tool",
        "multi_agent",
      ],

      codexNoticePolicy: "structured_on_success",
      claudeNoTextPolicy: "max_tokens_only",
    }));
  }
}

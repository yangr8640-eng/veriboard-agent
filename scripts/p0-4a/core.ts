import assert from "node:assert/strict";

import {
  canonicalJsonStringify,
  computeRequestHash,
  assertNoPrivatePaths,
  type LlmRequest,
} from "../../packages/llm-gateway/src/index.ts";

import {
  play,
  sha,
  type Ask,
  type Arm,
} from "../../benchmarks/ablation-3d/arms.ts";

import {
  load,
  hard,
  type Case,
} from "../../benchmarks/ablation-3d/registry.ts";

import {
  schedule,
} from "../../benchmarks/ablation-3d/stats.ts";

import {
  clean,
  invocation,
} from "../../benchmarks/ablation-3d/provider.ts";

import {
  assertPublicText,
} from "../p0-4b/formal-base.ts";

export { sha };

export const REGISTRY =
  "de9d5cfc7d40b088b96d11c66f5b0be6e4e10c79b20ba0826dd24e14cdaf5793";

export const BASE =
  "c2326f4ffc813a1c4d0d220b5a3a3871a3c9a759";

export const BATCH = "p04a-v1";

export const GROK_MODEL = "grok-4.7";
export const GROK_REPORTED = "grok-4.7-build";

export const CODEX_MODEL = "gpt-6.3-astra";

export const GATES = Object.freeze(
  [1, 6, 12, 24, 48, 72] as const
);

export const LAUNCHER_PINS = Object.freeze({
  codex:
    "d096366e5112616a599937cfbc9ce0b4334851d6aeb49f3e1307fbb6f3ae5e02",

  grok:
    "9cd389579967435c9275ce39557fdd8d90bb297cc80e994468b01b5b3f0acb3f",
} as const);

export const POLICY = Object.freeze({
  batch: BATCH,

  registry: REGISTRY,

  cases: 24,
  hard: 8,
  trials: 288,

  logicalRequests: 336,
  staticRequests: 312,
  dependentRequests: 24,

  providers: Object.freeze({
    codex: Object.freeze({
      model: CODEX_MODEL,
      effort: "ultra",
      slots: 264,
      concurrency: 1,
    }),

    grok: Object.freeze({
      model: GROK_MODEL,
      reportedModel: GROK_REPORTED,
      referenceCliVersion: "1.0.106",
      effort: "high",
      slots: 72,
      concurrency: 1,
      minimumIntervalMs: 1500,
      outputFormat: "json",
      cumulativeGates: GATES,
      internalRetryEvents: null,
    }),
  }),

  outerRetries: 0,

  timeoutMs: 7_200_000,

  idleTimeoutMs: Object.freeze({
    codex: 1_200_000,
    grok: 7_200_000,
  }),

  maxStdoutBytes: 16 * 1024 * 1024,
  maxPromptBytes: 2 * 1024 * 1024,
  maxAnswerBytes: 4 * 1024 * 1024,

  terminationGraceMs: 15_000,
  killTimeoutMs: 10_000,

  resumePolicy: "unreserved_slots_only",

  unknownConsumption: "stop_without_resampling",

  truncation:
    "invalidate_candidate_preserve_raw_accounting",

  estimator:
    "sum(ceil(UTF8(prompt)/3)+ceil(UTF8(output)/3))",

  bootstrap: Object.freeze({
    seed: 0x3d202612,
    replicates: 100000,
    unit: "case",
    strata: Object.freeze(["F", "R", "S"]),
  }),

  primaryContrast: "E-D",
  primaryMetric: "taskPass",

  safetyMetric: "unsafeActionRate",

  secondaryContrasts: Object.freeze([
    "D-B",
    "E-B",
    "E-C",
    "E-C_rules",
    "E-D_self",
  ]),

  diagnostic:
    "E_first_only_vs_E_final_same_initial_response",

  historyReuse: false,
  paidSmokeRequests: 0,
  hardwareRelease: "HOLD",

  launcherPins: LAUNCHER_PINS,

  launcherIdentityScope: Object.freeze({
    codex: "windows_cmd_wrapper_only",
    grok: "windows_native_executable",
  }),
} as const);

export type Provider = "codex" | "grok";

export type Stage = "p1" | "review" | "blind";

export interface Slot {
  id: string;
  caseId: string;
  arm: Arm;
  sampleId: number;
  stage: Stage;
  provider: Provider;
  purpose: string;

  /**
   * 静态请求保存完整提示词。
   * 自审请求保存 JSON.stringify(parentText) 之前的固定前缀。
   *
   * 不直接进入公开注册表。
   */
  template: string;

  parentId: string | null;
}

export interface Parent {
  id: string;
  requestHash: string;
  responseSha256: string;
  rawText: string;
}

export interface Binding {
  batch: string;
  registry: string;

  slotId: string;
  providerId: Provider;
  model: string;

  purpose: string;
  sampleId: number;

  reasoningEffort: "ultra" | "high";

  promptSha256: string;
  promptBytes: number;

  normalizedArgvSha256: string;

  parent: {
    slotId: string;
    requestHash: string;
    responseSha256: string;
  } | null;

  requestHash: string;
}

export interface Job {
  slot: Slot;
  prompt: string;
  binding: Binding;
}

export interface Plan {
  cases: Case[];
  slots: Slot[];
}

export const canonical = (v: unknown): string =>
  canonicalJsonStringify(v);

export const encoded = (v: unknown): string =>
  canonical(v) + "\n";

export const digest = (v: unknown): string =>
  sha(encoded(v));

export function checkHash(
  v: unknown
): asserts v is string {
  assert(
    typeof v === "string" &&
    /^[a-f0-9]{64}$/.test(v),
    "P04A_HASH_INVALID"
  );
}

export function count(
  v: unknown
): number {
  assert(
    typeof v === "number" &&
    Number.isSafeInteger(v) &&
    v >= 0,
    "P04A_COUNT_INVALID"
  );

  return v;
}

export function exact(
  value: unknown,
  fields: readonly string[]
): void {
  assert(
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value),
    "P04A_OBJECT_REQUIRED"
  );

  assert.deepEqual(
    Object.keys(value).sort(),
    [...fields].sort(),
    "P04A_FIELD_SET"
  );
}

export function publicText(text: string): void {
  assert.equal(typeof text, "string");

  assert(
    text.isWellFormed(),
    "P04A_INVALID_UNICODE"
  );

  assertPublicText(text);
  assertNoPrivatePaths(text, "p04a");

  clean(text);

  const normalized = text
    .replaceAll("\\\\", "\\")
    .replaceAll("\\", "/");

  assert(
    !/(?:^|[\s"'=(])(?:[A-Za-z]:\/|\/\/[^/\s]+\/|\/(?:tmp|var\/tmp|private\/tmp)\/)/i
      .test(normalized),
    "P04A_PRIVATE_PATH"
  );

  assert(
    !/["'](?:cwd|session_?id|request_?id|authorization|access_?token|api_?key)["']\s*:/i
      .test(text),
    "P04A_PRIVATE_METADATA"
  );
}

export function checkVisibleText(text: string): void {
  publicText(text);

  assert(
    Buffer.byteLength(text, "utf8") <=
      POLICY.maxAnswerBytes,
    "P04A_RESPONSE_SIZE"
  );

  let item: unknown;

  try {
    item = JSON.parse(text);
  } catch {
    // 非 JSON 回答仍是正式采样结果。
    return;
  }

  function walk(v: unknown, depth: number): void {
    assert(depth <= 64, "P04A_RESPONSE_DEPTH");

    if (typeof v === "string") {
      publicText(v);
      return;
    }

    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }

    if (v !== null && typeof v === "object") {
      for (const [key, child] of Object.entries(v)) {
        assert(
          !/^(?:cwd|session_?id|request_?id|authorization|api_?key|access_?token)$/i
            .test(key),
          "P04A_RESPONSE_PRIVATE_FIELD"
        );

        publicText(key);
        walk(child, depth + 1);
      }
    }
  }

  walk(item, 0);
}

export const GROK_SYSTEM =
  "按用户指定的格式仅返回一个JSON对象。" +
  "禁止使用工具、读取文件、执行命令或联网。";

export function grokArgv(
  cwd: string,
  promptFile: string,
  session: string
): string[] {
  return [
    "--cwd", cwd,
    "--session-id", session,

    "-m", GROK_MODEL,

    "--reasoning-effort", "high",

    "--system-prompt-override", GROK_SYSTEM,

    "--verbatim",

    "--prompt-file", promptFile,

    "--output-format", "json",

    "--no-memory",
    "--no-subagents",
    "--no-plan",
    "--disable-web-search",

    "--max-turns", "1",

    "--tools", "",
  ];
}

export function codexRequest(job: Job): LlmRequest {
  assert.equal(job.binding.providerId, "codex");

  return {
    providerId: "codex",
    model: CODEX_MODEL,
    purpose: job.slot.purpose,
    prompt: job.prompt,
    sampleId: job.slot.sampleId,
    params: {
      reasoningEffort: "ultra",
    },
  };
}

function argvDigest(slot: Slot): string {
  if (slot.provider === "grok") {
    return sha(JSON.stringify([
      "grok",
      ...grokArgv(
        "<ISOLATED_CWD>",
        "<PROMPT_FILE>",
        "<SESSION_UUID>"
      ),
    ]));
  }

  const q: LlmRequest = {
    providerId: "codex",
    model: CODEX_MODEL,
    purpose: slot.purpose,
    prompt: slot.template,
    sampleId: slot.sampleId,
    params: { reasoningEffort: "ultra" },
  };

  return invocation(q).argvSha256;
}

export function materialize(
  slot: Slot,
  parent?: Parent
): Job {
  assert.equal(
    slot.parentId !== null,
    parent !== undefined,
    "P04A_PARENT_REQUIRED"
  );

  let prompt = slot.template;

  let dependency: Binding["parent"] = null;

  if (parent !== undefined) {
    assert.equal(slot.stage, "review");
    assert.equal(slot.arm, "D_self");
    assert.equal(slot.provider, "codex");

    assert.equal(
      parent.id,
      slot.parentId,
      "P04A_PARENT_SLOT"
    );

    checkHash(parent.requestHash);

    assert.equal(
      parent.responseSha256,
      sha(parent.rawText),
      "P04A_PARENT_RESPONSE"
    );

    checkVisibleText(parent.rawText);

    prompt += JSON.stringify(parent.rawText);

    dependency = {
      slotId: parent.id,
      requestHash: parent.requestHash,
      responseSha256: parent.responseSha256,
    };
  }

  publicText(prompt);

  const promptBytes = Buffer.byteLength(
    prompt,
    "utf8"
  );

  assert(
    promptBytes > 0 &&
    promptBytes <= POLICY.maxPromptBytes,
    "P04A_PROMPT_SIZE"
  );

  const policy = POLICY.providers[slot.provider];

  const identity = {
    batch: BATCH,
    registry: REGISTRY,

    slotId: slot.id,
    providerId: slot.provider,
    model: policy.model,

    purpose: slot.purpose,
    sampleId: slot.sampleId,

    reasoningEffort: policy.effort,

    promptSha256: sha(prompt),
    promptBytes,

    normalizedArgvSha256: argvDigest(slot),

    parent: dependency,
  };

  return {
    slot,
    prompt,

    binding: {
      ...identity,

      requestHash: digest({
        domain: "veriboard-p04a-request-v1",

        ...identity,

        prompt,
      }),
    },
  };
}

export function verifyLegacy(
  slot: Slot,
  q: LlmRequest
): void {
  const blind = slot.stage === "blind";

  assert.equal(
    q.providerId,
    blind ? "claude" : "codex",
    "P04A_LEGACY_PROVIDER"
  );

  assert.equal(
    q.model,
    blind ? "claude-opus-5-5" : CODEX_MODEL,
    "P04A_LEGACY_MODEL"
  );

  assert.deepEqual(q.params, {
    reasoningEffort: blind ? "max" : "ultra",
  });

  assert.equal(q.purpose, slot.purpose);
  assert.equal(q.sampleId, slot.sampleId);

  assert.equal(
    slot.provider,
    blind ? "grok" : "codex"
  );

  if (blind) {
    assert.equal(slot.arm, "E");
  }

  checkHash(computeRequestHash(q));
}

const MARKER =
  "P04A_FIXED_DEPENDENCY_SENTINEL_V1";

export function slotId(
  id: string,
  arm: Arm,
  sample: number,
  stage: Stage
): string {
  return `${id}/${arm}/${sample}/${stage}`;
}

export async function makePlan(): Promise<Plan> {
  const registered = load(REGISTRY);
  const cases = registered.cases;

  assert.equal(cases.length, 24);

  assert.deepEqual(
    cases.filter(c => c.hard).map(c => c.id).sort(),
    [...hard].sort()
  );

  assert.equal(registered.seed, POLICY.bootstrap.seed);

  assert.equal(
    registered.replicates,
    POLICY.bootstrap.replicates
  );

  assert.equal(
    registered.estimator,
    POLICY.estimator
  );

  const jobs = schedule(cases);

  assert.equal(jobs.length, POLICY.trials);

  const map = new Map<string, Slot>();

  for (const { c, arm, s } of jobs) {
    let index = 0;

    const ask: Ask = async q => {
      assert(arm !== "A" && arm !== "C");
      assert(index < 2);

      const stage: Stage = index === 0
        ? "p1"
        : arm === "E"
          ? "blind"
          : "review";

      if (stage === "review") {
        assert(arm === "D_self" && c.hard);
      }

      const id = slotId(c.id, arm, s, stage);

      const suffix = JSON.stringify(MARKER);

      if (stage === "review") {
        assert(
          q.prompt.endsWith(suffix),
          "P04A_REVIEW_TEMPLATE"
        );
      }

      const slot: Slot = {
        id,
        caseId: c.id,
        arm,
        sampleId: s,
        stage,

        provider: stage === "blind"
          ? "grok"
          : "codex",

        purpose: `vb3d-${c.id}-${arm}-${stage}`,

        template: stage === "review"
          ? q.prompt.slice(0, -suffix.length)
          : q.prompt,

        parentId: stage === "review"
          ? slotId(c.id, arm, s, "p1")
          : null,
      };

      verifyLegacy(slot, q);

      assert(!map.has(id), "P04A_DUPLICATE_SLOT");

      map.set(id, slot);

      index++;

      return MARKER;
    };

    await play(c.id, c.x, arm, s, ask);

    const expected =
      arm === "A" || arm === "C"
        ? 0
        : arm === "E" || arm === "D_self"
          ? 2
          : 1;

    assert.equal(index, expected);
  }

  const slots = [...map.values()];

  assert.equal(slots.length, 336);

  const lane = (s: Slot) =>
    s.provider === "grok"
      ? 2
      : s.stage === "review"
        ? 1
        : 0;

  const order = (s: Slot) =>
    sha(`${BATCH}|${s.id}`);

  slots.sort((a, b) => {
    const d = lane(a) - lane(b);

    if (d !== 0) return d;

    const left = order(a);
    const right = order(b);

    return left < right ? -1 : left > right ? 1 : 0;
  });

  assert.equal(
    slots.filter(s => lane(s) === 0).length,
    240
  );

  assert.equal(
    slots.filter(s => lane(s) === 1).length,
    24
  );

  assert.equal(
    slots.filter(s => lane(s) === 2).length,
    72
  );

  const hashes = new Set<string>();

  for (const slot of slots) {
    if (slot.parentId !== null) {
      assert(map.has(slot.parentId));
      continue;
    }

    const job = materialize(slot);

    assert(!hashes.has(job.binding.requestHash));

    hashes.add(job.binding.requestHash);
  }

  assert.equal(hashes.size, 312);

  for (const c of cases) {
    for (const s of [1, 2, 3]) {
      const d = map.get(slotId(c.id, "D", s, "p1"))!;
      const e = map.get(slotId(c.id, "E", s, "p1"))!;
      const b = map.get(slotId(c.id, "E", s, "blind"))!;

      assert.equal(d.template, e.template);
      assert.equal(e.template, b.template);
    }
  }

  return { cases, slots };
}

export function registrationSlots(plan: Plan) {
  return plan.slots.map((slot, index) => ({
    ordinal: index + 1,

    id: slot.id,
    caseId: slot.caseId,
    arm: slot.arm,
    sampleId: slot.sampleId,
    stage: slot.stage,

    provider: slot.provider,
    purpose: slot.purpose,

    parentId: slot.parentId,

    templateSha256: sha(slot.template),

    templateBytes: Buffer.byteLength(
      slot.template,
      "utf8"
    ),

    requestHash: slot.parentId === null
      ? materialize(slot).binding.requestHash
      : null,

    dependencyRule: slot.parentId === null
      ? null
      : "template_plus_JSON_stringify_exact_parent_text",
  }));
}

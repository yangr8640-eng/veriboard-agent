/**
 * @veriboard/llm-gateway
 * Real multi-model CLI gateway (codex / claude / agy) with canonical-hash record/replay cache
 * and strict privacy guardrails.
 *
 * Modes:
 * - "live"   : Invokes real local CLI provider, validates no local private paths leak, writes JSON record.
 * - "replay" : Loads recorded raw model response by SHA-256 canonical request hash; throws LlmCacheMissError
 *              on miss (never silently falls back).
 * - "off"    : Returns null (deterministic engine only).
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type LlmMode = "live" | "replay" | "off";
export type LlmProviderId = "codex" | "claude" | "agy";

export interface LlmRequest {
  providerId: LlmProviderId;
  model?: string;
  purpose: string;
  prompt: string;
  params?: { reasoningEffort?: string };
  sampleId?: number;
}

export interface LlmRecord {
  schemaVersion: 1;
  requestHash: string;
  providerId: LlmProviderId;
  requestedModel?: string;
  actualModel: string;
  purpose: string;
  sampleId: number;
  params?: { reasoningEffort?: string };
  prompt: string;
  rawText: string;
  latencyMs: number;
  recordedAt: string;
  cliVersion?: string;
}

export interface LlmCallResult {
  record: LlmRecord;
  fromCache: boolean;
  requestedHash: string;
  replayMatch?: "exact";
}

export interface LlmProviderOutput {
  actualModel: string;
  rawText: string;
  latencyMs: number;
  cliVersion?: string;
}

export type LlmProviderInvoker = (
  req: LlmRequest,
  timeoutMs: number
) => Promise<LlmProviderOutput>;

export interface CallLlmOptions {
  mode: LlmMode;
  cacheDir?: string;
  timeoutMs?: number;
  providerImpl?: LlmProviderInvoker;
}

export class LlmCacheMissError extends Error {
  public readonly requestHash: string;
  public readonly cachePath: string;
  public readonly purpose: string;
  public readonly providerId: LlmProviderId;

  public constructor(
    requestHash: string,
    cachePath: string,
    purpose: string,
    providerId: LlmProviderId
  ) {
    super(
      `LLM replay cache miss for provider=${providerId} purpose=${purpose} hash=${requestHash} (expected ${cachePath})`
    );
    this.name = "LlmCacheMissError";
    this.requestHash = requestHash;
    this.cachePath = cachePath;
    this.purpose = purpose;
    this.providerId = providerId;
  }
}

export class LlmPrivacyViolationError extends Error {
  public readonly matchedToken: string;
  public readonly fieldLabel: string;

  public constructor(matchedToken: string, fieldLabel: string) {
    super(
      `Privacy guardrail blocked LLM cache write: forbidden local path/identity "${matchedToken}" found in ${fieldLabel}`
    );
    this.name = "LlmPrivacyViolationError";
    this.matchedToken = matchedToken;
    this.fieldLabel = fieldLabel;
  }
}

const FORBIDDEN_PRIVACY_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "windows_user_dir", regex: /\b[a-z]:[\\/]users[\\/]/i },
  { label: "posix_home_dir", regex: /(?:^|[\s"'=(])\/(?:Users|home)\/[a-z0-9._-]+/i },
  { label: "windows_drive_path", regex: /\b[c-z]:[\\/][a-z0-9._-]+[\\/]/i },
];

export function findPrivacyViolation(text: string): string | null {
  for (const entry of FORBIDDEN_PRIVACY_PATTERNS) {
    if (entry.regex.test(text)) {
      return entry.label;
    }
  }
  const envUser = (process.env.USERNAME || process.env.USER || "").trim();
  if (envUser.length >= 4 && !/^(root|user|admin|runner|node)$/i.test(envUser)) {
    const escaped = envUser.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${escaped}\\b`, "i").test(text)) {
      return "local_os_username";
    }
  }
  return null;
}

export function assertNoPrivatePaths(text: string, fieldLabel: string): void {
  const hit = findPrivacyViolation(text);
  if (hit) {
    throw new LlmPrivacyViolationError(hit, fieldLabel);
  }
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj).sort();
  const out: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    const val = obj[key];
    if (val !== undefined) {
      out[key] = canonicalizeValue(val);
    }
  }
  return out;
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function computeRequestHash(req: LlmRequest): string {
  const payload = {
    providerId: req.providerId,
    model: req.model ?? null,
    purpose: req.purpose,
    prompt: req.prompt,
    params: req.params ?? null,
    sampleId: req.sampleId ?? 0,
  };
  const canonical = canonicalJsonStringify(payload);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function getDefaultLlmCacheDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "../../..", "fixtures", "llm-cache");
}

export function getCacheFilePath(
  cacheDir: string,
  purpose: string,
  requestHash: string
): string {
  const safePurpose = purpose.replace(/[^a-zA-Z0-9._-]/g, "_");
  return join(cacheDir, safePurpose, `${requestHash}.json`);
}

function spawnAndCollect(
  command: string,
  args: string[],
  stdinText: string,
  timeoutMs: number,
  cwd: string
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        rejectPromise(new Error(`LLM CLI "${command}" timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    child.stdout.on("data", (d: Buffer) => outChunks.push(d));
    child.stderr.on("data", (d: Buffer) => errChunks.push(d));
    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectPromise(err);
      }
    });
    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolvePromise({
          stdout: Buffer.concat(outChunks).toString("utf8"),
          stderr: Buffer.concat(errChunks).toString("utf8"),
          exitCode: code,
        });
      }
    });

    child.stdin.write(stdinText, "utf8");
    child.stdin.end();
  });
}

async function invokeCodexProvider(
  req: LlmRequest,
  timeoutMs: number
): Promise<LlmProviderOutput> {
  const modelId = req.model ?? "gpt-6.3-astra";
  const effort = req.params?.reasoningEffort ?? "ultra";
  const effectiveTimeoutMs =
    effort === "ultra" || effort === "max" || effort === "xhigh"
      ? Math.max(timeoutMs, 900_000)
      : timeoutMs;
  const startMs = Date.now();
  const cmd = process.platform === "win32" ? "cmd.exe" : "codex";
  const args =
    process.platform === "win32"
      ? [
          "/d",
          "/s",
          "/c",
          `codex exec --ephemeral --skip-git-repo-check -s read-only -c approval_policy=never -c model_reasoning_effort=${effort} -m ${modelId} -`,
        ]
      : [
          "exec",
          "--ephemeral",
          "--skip-git-repo-check",
          "-s",
          "read-only",
          "-c",
          "approval_policy=never",
          "-c",
          `model_reasoning_effort=${effort}`,
          "-m",
          modelId,
          "-",
        ];

  const { stdout, stderr, exitCode } = await spawnAndCollect(
    cmd,
    args,
    req.prompt,
    effectiveTimeoutMs,
    tmpdir()
  );
  if (exitCode !== 0 && stdout.trim().length === 0) {
    throw new Error(
      `Codex CLI exited with code ${exitCode}: ${stderr.trim().slice(-600)}`
    );
  }
  return {
    actualModel: modelId,
    rawText: stdout.trim(),
    latencyMs: Date.now() - startMs,
  };
}

export function parseClaudeStreamJsonOutput(
  stdout: string,
  fallbackModel?: string
): { actualModel: string; rawText: string; totalCostUsd?: number } {
  const trimmed = stdout.trim();
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
  let resultObj:
    | {
        type?: string;
        result?: unknown;
        is_error?: boolean;
        modelUsage?: Record<string, unknown>;
        total_cost_usd?: number;
      }
    | undefined;

  for (const line of lines) {
    try {
      const obj = JSON.parse(line) as typeof resultObj;
      if (obj && (obj.type === "result" || "result" in obj)) {
        resultObj = obj;
      }
    } catch {
      // skip non-JSON diagnostic lines
    }
  }

  if (!resultObj) {
    throw new Error(
      `Claude CLI stream-json output contained no result record (${trimmed.length} chars)`
    );
  }
  if (resultObj.is_error === true) {
    throw new Error(
      `Claude CLI reported is_error=true: ${String(resultObj.result ?? "").slice(0, 400)}`
    );
  }

  const usageModels = Object.keys(resultObj.modelUsage ?? {});
  const actualModel = usageModels[0] ?? fallbackModel ?? "claude-unknown";
  const rawText =
    typeof resultObj.result === "string"
      ? resultObj.result.trim()
      : JSON.stringify(resultObj.result ?? "");

  return {
    actualModel,
    rawText,
    totalCostUsd:
      typeof resultObj.total_cost_usd === "number" ? resultObj.total_cost_usd : undefined,
  };
}

async function invokeClaudeProvider(
  req: LlmRequest,
  timeoutMs: number
): Promise<LlmProviderOutput> {
  const startMs = Date.now();
  const effectiveTimeoutMs = Math.max(timeoutMs, 540_000);
  const args = [
    "-p",
    "--tools",
    "",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
  ];
  if (req.model) {
    args.push("--model", req.model);
  }
  const ndjsonInput = `${JSON.stringify({
    type: "user",
    message: { role: "user", content: [{ type: "text", text: req.prompt }] },
  })}\n`;

  let res: { stdout: string; stderr: string; exitCode: number | null };
  try {
    res = await spawnAndCollect("claude", args, ndjsonInput, effectiveTimeoutMs, tmpdir());
  } catch (err) {
    if (
      process.platform === "win32" &&
      err instanceof Error &&
      "code" in err &&
      (err as { code?: string }).code === "ENOENT"
    ) {
      const modelFlag = req.model ? ` --model ${req.model}` : "";
      res = await spawnAndCollect(
        "cmd.exe",
        [
          "/d",
          "/s",
          "/c",
          `claude -p --tools "" --input-format stream-json --output-format stream-json --verbose${modelFlag}`,
        ],
        ndjsonInput,
        effectiveTimeoutMs,
        tmpdir()
      );
    } else {
      throw err;
    }
  }

  if (res.exitCode !== 0 && res.stdout.trim().length === 0) {
    throw new Error(
      `Claude CLI exited with code ${res.exitCode}: ${res.stderr.trim().slice(-600)}`
    );
  }

  const parsed = parseClaudeStreamJsonOutput(res.stdout, req.model);
  return {
    actualModel: parsed.actualModel,
    rawText: parsed.rawText,
    latencyMs: Date.now() - startMs,
  };
}

async function invokeAgyProvider(
  req: LlmRequest,
  timeoutMs: number
): Promise<LlmProviderOutput> {
  const startMs = Date.now();
  const args = ["-p", "--output-format", "text"];
  if (req.model) {
    args.push("--model", req.model);
  }

  const res = await spawnAndCollect("agy", args, req.prompt, timeoutMs, tmpdir());
  const combined = `${res.stdout}\n${res.stderr}`;
  if (/please sign in|not signed in|login required/i.test(combined)) {
    throw new Error(
      "agy not signed in (run 'agy' interactively to sign in, or use --critic-b=claude)"
    );
  }
  if (res.exitCode !== 0) {
    throw new Error(
      `agy CLI exited with code ${res.exitCode}: ${combined.trim().slice(0, 400)}`
    );
  }
  return {
    actualModel: req.model ?? "agy-default",
    rawText: res.stdout.trim(),
    latencyMs: Date.now() - startMs,
  };
}

export async function invokeDefaultProvider(
  req: LlmRequest,
  timeoutMs: number
): Promise<LlmProviderOutput> {
  if (req.providerId === "codex") return invokeCodexProvider(req, timeoutMs);
  if (req.providerId === "claude") return invokeClaudeProvider(req, timeoutMs);
  if (req.providerId === "agy") return invokeAgyProvider(req, timeoutMs);
  throw new Error(`Unsupported LLM provider: ${String(req.providerId)}`);
}

export async function callLlm(
  req: LlmRequest,
  options: CallLlmOptions
): Promise<LlmCallResult | null> {
  if (options.mode === "off") {
    return null;
  }

  if (
    req.providerId === "codex" &&
    (req.model ?? "gpt-6.3-astra") === "gpt-6.3-astra"
  ) {
    req = {
      ...req,
      model: req.model ?? "gpt-6.3-astra",
      params: {
        ...req.params,
        reasoningEffort: req.params?.reasoningEffort ?? "ultra",
      },
    };
  }

  const cacheDir = options.cacheDir ?? getDefaultLlmCacheDir();
  const requestHash = computeRequestHash(req);
  const cachePath = getCacheFilePath(cacheDir, req.purpose, requestHash);
  const sampleId = req.sampleId ?? 0;

  if (options.mode === "replay") {
    let rawJson: string;

    try {
      rawJson = await readFile(cachePath, "utf8");
    } catch (err) {
      if (err instanceof Error && "code" in err && err.code === "ENOENT") {
        throw new LlmCacheMissError(
          requestHash,
          cachePath,
          req.purpose,
          req.providerId
        );
      }
      throw err;
    }

    const record = JSON.parse(rawJson) as LlmRecord;
    const recomputed = computeRequestHash({
      providerId: record.providerId,
      model: record.requestedModel,
      purpose: record.purpose,
      prompt: record.prompt,
      params: record.params,
      sampleId: record.sampleId,
    });

    if (
      record.schemaVersion !== 1 ||
      record.requestHash !== requestHash ||
      recomputed !== requestHash
    ) {
      throw new Error(
        `LLM_REPLAY_REQUEST_IDENTITY_MISMATCH: ${requestHash}`
      );
    }

    return {
      record,
      fromCache: true,
      requestedHash: requestHash,
      replayMatch: "exact",
    };
  }

  // Live mode: enforce privacy check on prompt before invoking, and on response before writing
  assertNoPrivatePaths(req.prompt, "prompt");
  const invoker = options.providerImpl ?? invokeDefaultProvider;
  const output = await invoker(req, options.timeoutMs ?? 180_000);
  assertNoPrivatePaths(output.rawText, "rawText");

  const record: LlmRecord = {
    schemaVersion: 1,
    requestHash,
    providerId: req.providerId,
    ...(req.model !== undefined ? { requestedModel: req.model } : {}),
    actualModel: output.actualModel,
    purpose: req.purpose,
    sampleId,
    ...(req.params !== undefined ? { params: req.params } : {}),
    prompt: req.prompt,
    rawText: output.rawText,
    latencyMs: output.latencyMs,
    recordedAt: new Date().toISOString(),
    ...(output.cliVersion !== undefined ? { cliVersion: output.cliVersion } : {}),
  };

  await mkdir(dirname(cachePath), { recursive: true });
  await writeFile(cachePath, `${JSON.stringify(record, null, 2)}\n`, "utf8");

  return { record, fromCache: false, requestedHash: requestHash };
}

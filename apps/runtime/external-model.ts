import {
  createHash,
} from "node:crypto";

import {
  assertNoPrivatePaths,
  canonicalJsonStringify,
} from "./llm-gateway.ts";

import {
  EXTERNAL_REQUEST_LIMIT,

  ExternalModelError,
  externalCheck,
  externalErrorCode,

  validateExternalEndpoint,
  fetchExternalJsonBytes,
} from "./external-transport.ts";

export type ExternalProviderKind =
  | "openai"
  | "deepseek"
  | "dashscope"
  | "gemini"
  | "ollama"
  | "vllm"
  | "custom";

export type ExternalSlot = "A" | "B";

export type ExternalMode =
  | "off"
  | "single"
  | "dual";

export type ExternalPurpose =
  | "connection-test"
  | "board-plan"
  | "audit-single"
  | "audit-critic-a"
  | "audit-critic-b";

export interface ModelIdentity {
  providerKind:
    | ExternalProviderKind
    | "codex"
    | "claude"
    | "agy";

  endpointOrigin: string | null;

  requestedModel: string | null;

  reportedModel: string | null;

  identitySource:
    | "provider_response"
    | "cli_metadata"
    | "requested_only";
}

export const EXTERNAL_PRESETS = Object.freeze({
  openai: "https://api.openai.com/v1",

  deepseek: "https://api.deepseek.com/v1",

  dashscope:
    "https://dashscope.aliyuncs.com/compatible-mode/v1",

  gemini:
    "https://generativelanguage.googleapis.com/v1beta/openai",

  ollama: "http://127.0.0.1:11434/v1",

  vllm: "http://127.0.0.1:8000/v1",
} as const);

export interface ExternalModelConfig {
  providerKind: ExternalProviderKind;

  endpoint?: string;

  model: string;

  allowLoopback?: boolean;

  timeoutMs?: number;

  temperature?: number;

  maxTokens?: number;
}

interface ResolvedModelConfig {
  providerKind: ExternalProviderKind;

  endpoint: string;
  endpointOrigin: string;

  model: string;

  allowLoopback: boolean;
  loopback: boolean;

  timeoutMs: number;

  temperature?: number;
  maxTokens?: number;
}

interface StoredModel {
  config: Readonly<ResolvedModelConfig>;

  secret: Buffer | null;

  controller: AbortController;

  revision: number;
}

export interface ExternalRequestDraft {
  slot: ExternalSlot;
  purpose: ExternalPurpose;

  attempt: number;

  prompt: string;
}

export interface ExternalRequestPreview {
  slot: ExternalSlot;

  purpose: ExternalPurpose;

  attempt: number;

  identity: Readonly<ModelIdentity>;

  endpointSha256: string;

  requestSha256: string;
  bodySha256: string;

  bodyBytes: number;

  bodyUtf8: string;
}

export interface ExternalBatchPreview {
  schemaVersion: "external-preview-v1";

  bindingSha256: string;

  approvalSha256: string;

  maxRequests: number;
  maxBodyBytes: number;

  requests: readonly ExternalRequestPreview[];
}

export interface ExternalCallReceipt {
  schemaVersion: "external-call-v1";

  requestSha256: string;

  purpose: ExternalPurpose;

  slot: ExternalSlot;

  attempt: number;

  identity: Readonly<ModelIdentity>;

  bodyBytes: number;

  responseBytes: number | null;

  responseSha256: string | null;

  startedAtIso: string;
  latencyMs: number;

  dispatchAttempted: boolean;

  status: "RECEIVED" | "FAILED";

  errorCode: string | null;
}

export interface ExternalReply {
  identity: Readonly<ModelIdentity>;

  requestSha256: string;

  content: string;

  latencyMs: number;
}

export interface ExternalExecution {
  call(index: number): Promise<ExternalReply>;

  readonly receipts: ExternalCallReceipt[];
}

export interface PreparedExternalBatch {
  readonly preview: ExternalBatchPreview;

  authorize(
    approvalSha256: string
  ): ExternalExecution;
}

const SLOT_SET = new Set(["A", "B"]);

const PURPOSE_SET = new Set([
  "connection-test",
  "board-plan",
  "audit-single",
  "audit-critic-a",
  "audit-critic-b",
]);

export function externalSha256(
  value: string | Uint8Array
): string {
  return createHash("sha256")
    .update(value)
    .digest("hex");
}

export function externalDigest(
  value: unknown
): string {
  return externalSha256(
    canonicalJsonStringify(value)
  );
}

export function isExternalObject(
  value: unknown
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

/**
 * JSON.parse 负责语法验证。
 * 第二遍检查重复键、原型键、深度及非法数字。
 */
export function parseStrictExternalJson(
  text: string
): unknown {
  externalCheck(
    typeof text === "string" &&
      Buffer.byteLength(text, "utf8") <= 1_048_576 &&
      !text.startsWith("\uFEFF"),

    "EXTERNAL_JSON_INVALID"
  );

  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch {
    throw new ExternalModelError(
      "EXTERNAL_JSON_INVALID"
    );
  }

  const stack: Array<Set<string> | null> = [];

  const tokens = /"(?:[^"\\]|\\.)*"|[{}\[\]]/g;

  let count = 0;

  for (const token of text.matchAll(tokens)) {
    externalCheck(
      ++count <= 100_000,

      "EXTERNAL_JSON_TOO_COMPLEX"
    );

    const raw = token[0];

    if (raw === "{" || raw === "[") {
      stack.push(
        raw === "{" ? new Set<string>() : null
      );

      externalCheck(
        stack.length <= 40,

        "EXTERNAL_JSON_TOO_DEEP"
      );

      continue;
    }

    if (raw === "}" || raw === "]") {
      stack.pop();
      continue;
    }

    const decoded = JSON.parse(raw) as string;

    externalCheck(
      !/[\uD800-\uDFFF]/u.test(decoded),

      "EXTERNAL_JSON_UNICODE_INVALID"
    );

    let end = token.index! + raw.length;

    while (
      end < text.length &&
      /[\t\n\r ]/.test(text[end]!)
    ) {
      end++;
    }

    if (text[end] !== ":") continue;

    const keys = stack.at(-1);

    externalCheck(
      keys &&
        decoded !== "__proto__" &&
        decoded !== "prototype" &&
        decoded !== "constructor" &&
        !keys.has(decoded),

      "EXTERNAL_JSON_KEY_REJECTED"
    );

    keys.add(decoded);
  }

  function inspect(input: unknown): void {
    if (typeof input === "number") {
      externalCheck(
        Number.isFinite(input) &&
          (
            !Number.isInteger(input) ||
            Number.isSafeInteger(input)
          ),

        "EXTERNAL_JSON_NUMBER_INVALID"
      );

      return;
    }

    if (input && typeof input === "object") {
      for (const child of Object.values(input)) {
        inspect(child);
      }
    }
  }

  inspect(value);

  return value;
}

export function publicModelText(
  text: string
): void {
  externalCheck(
    typeof text === "string" &&
      !/[\uD800-\uDFFF]/u.test(text),

    "EXTERNAL_TEXT_INVALID"
  );

  try {
    assertNoPrivatePaths(text, "external-model");
  } catch {
    throw new ExternalModelError(
      "EXTERNAL_PRIVACY_REJECTED"
    );
  }

  const normalized = text
    .normalize("NFKC")
    .replace(/\\+/g, "/");

  externalCheck(
    !/(?:^|[^A-Za-z0-9])[A-Za-z]:\//u
      .test(normalized) &&

      !/(?:^|[\s"'=(:])\/(?:Users|home|root|private|var|tmp|opt|mnt|Volumes|etc|srv|workspace)(?:\/|$)/i
        .test(normalized) &&

      !/(?:^|[\s"'=(])\/\/[A-Za-z0-9._-]+\//u
        .test(normalized) &&

      !/\bfile:\/+/i.test(normalized) &&

      !/\bBearer\s+[A-Za-z0-9._~+/-]{6,}/i
        .test(text) &&

      !/\bsk-[A-Za-z0-9_-]{12,}/i.test(text) &&

      !/(?:api[_ -]?key|access[_ -]?token|authorization)\s*["']?\s*[:=]\s*["']?[^\s"',}]{4,}/i
        .test(text),

    "EXTERNAL_PRIVACY_REJECTED"
  );
}

function validModelName(
  value: unknown
): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,191}$/
      .test(value) &&
    !value.includes("..") &&
    !value.includes("//")
  );
}

function resolveConfig(
  config: ExternalModelConfig
): Readonly<ResolvedModelConfig> {
  externalCheck(
    isExternalObject(config) &&
      Object.keys(config).every(
        (key) => [
          "providerKind",
          "endpoint",
          "model",
          "allowLoopback",
          "timeoutMs",
          "temperature",
          "maxTokens",
        ].includes(key)
      ),

    "EXTERNAL_CONFIG_INVALID"
  );

  const kind = config.providerKind;

  externalCheck(
    kind === "custom" ||
      Object.hasOwn(EXTERNAL_PRESETS, kind),

    "EXTERNAL_PROVIDER_INVALID"
  );

  externalCheck(
    validModelName(config.model),

    "EXTERNAL_MODEL_NAME_INVALID"
  );

  publicModelText(config.model);

  externalCheck(
    config.allowLoopback === undefined ||
      typeof config.allowLoopback === "boolean",

    "EXTERNAL_LOOPBACK_FLAG_INVALID"
  );

  const local = config.allowLoopback === true;

  const preset = kind === "custom"
    ? undefined
    : EXTERNAL_PRESETS[kind];

  const raw = config.endpoint ?? preset;

  externalCheck(
    typeof raw === "string",

    "EXTERNAL_ENDPOINT_REQUIRED"
  );

  const target = validateExternalEndpoint(
    raw,
    local
  );

  if (
    kind !== "custom" &&
    kind !== "ollama" &&
    kind !== "vllm"
  ) {
    const canonical = validateExternalEndpoint(
      preset!,
      false
    );

    externalCheck(
      target.url === canonical.url,

      "EXTERNAL_PRESET_ENDPOINT_MISMATCH"
    );
  }

  if (kind === "ollama" || kind === "vllm") {
    externalCheck(
      target.loopback && local,

      "EXTERNAL_LOCAL_PROVIDER_REQUIRED"
    );
  }

  const timeoutMs = config.timeoutMs ?? 120_000;

  externalCheck(
    Number.isSafeInteger(timeoutMs) &&
      timeoutMs >= 100 &&
      timeoutMs <= 300_000,

    "EXTERNAL_TIMEOUT_INVALID"
  );

  if (config.temperature !== undefined) {
    externalCheck(
      typeof config.temperature === "number" &&
        Number.isFinite(config.temperature) &&
        config.temperature >= 0 &&
        config.temperature <= 2,

      "EXTERNAL_TEMPERATURE_INVALID"
    );
  }

  if (config.maxTokens !== undefined) {
    externalCheck(
      Number.isSafeInteger(config.maxTokens) &&
        config.maxTokens >= 1 &&
        config.maxTokens <= 65_536,

      "EXTERNAL_TOKEN_LIMIT_INVALID"
    );
  }

  return Object.freeze({
    providerKind: kind,

    endpoint: target.url,
    endpointOrigin: target.origin,

    model: config.model,

    allowLoopback: local,

    loopback: target.loopback,

    timeoutMs,

    temperature: config.temperature,
    maxTokens: config.maxTokens,
  });
}

function modelIdentity(
  config: Readonly<ResolvedModelConfig>,

  reportedModel: string | null = null
): Readonly<ModelIdentity> {
  return Object.freeze({
    providerKind: config.providerKind,

    endpointOrigin: config.endpointOrigin,

    requestedModel: config.model,

    reportedModel,

    identitySource: reportedModel === null
      ? "requested_only"
      : "provider_response",
  });
}

function decodeCompletion(
  bytes: Buffer
): {
  content: string;
  reportedModel: string | null;
} {
  let text: string;

  try {
    text = new TextDecoder(
      "utf-8",

      {
        fatal: true,
        ignoreBOM: true,
      }
    ).decode(bytes);
  } catch {
    throw new ExternalModelError(
      "EXTERNAL_UTF8_INVALID"
    );
  }

  const result = parseStrictExternalJson(text);

  externalCheck(
    isExternalObject(result) &&
      !Object.hasOwn(result, "error") &&
      result.object !== "chat.completion.chunk" &&
      Array.isArray(result.choices) &&
      result.choices.length === 1,

    "EXTERNAL_COMPLETION_INVALID"
  );

  const choice = result.choices[0];

  externalCheck(
    isExternalObject(choice) &&
      !Object.hasOwn(choice, "delta") &&
      (
        choice.index === undefined ||
        choice.index === 0
      ) &&
      (
        choice.finish_reason === undefined ||
        choice.finish_reason === "stop"
      ) &&
      isExternalObject(choice.message),

    "EXTERNAL_COMPLETION_INCOMPLETE"
  );

  const message = choice.message;

  externalCheck(
    (
      message.role === undefined ||
      message.role === "assistant"
    ) &&
      typeof message.content === "string" &&
      message.content.trim().length > 0 &&
      message.tool_calls == null &&
      message.function_call == null &&
      message.refusal == null,

    "EXTERNAL_MESSAGE_INVALID"
  );

  const reportedModel = result.model ?? null;

  externalCheck(
    reportedModel === null ||
      validModelName(reportedModel),

    "EXTERNAL_REPORTED_MODEL_INVALID"
  );

  return {
    content: message.content,

    reportedModel,
  };
}

export function modelComparisonKey(
  model: string
): string {
  return model
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .split("/")
    .at(-1)!
    .replace(/:latest$/, "");
}

export class ExternalModelGateway {
  #slots = new Map<ExternalSlot, StoredModel>();

  #revision = 0;

  get configurationRevision(): number {
    return this.#revision;
  }

  #assertPublic(text: string): void {
    publicModelText(text);

    for (const stored of this.#slots.values()) {
      if (!stored.secret) continue;

      externalCheck(
        !text.includes(
          stored.secret.toString("utf8")
        ),

        "EXTERNAL_SECRET_ECHO_REJECTED"
      );
    }
  }

  /**
   * 对已经解码的嵌套 JSON 字符串也检查。
   * 防止模型通过 JSON 转义回显已配置凭据。
   */
  assertPublicValue(value: unknown): void {
    let count = 0;

    const inspect = (item: unknown, depth: number): void => {
      externalCheck(
        depth <= 40 &&
          ++count <= 100_000,

        "EXTERNAL_VALUE_TOO_COMPLEX"
      );

      if (typeof item === "string") {
        this.#assertPublic(item);
        return;
      }

      if (item && typeof item === "object") {
        for (const [key, child] of Object.entries(item)) {
          this.#assertPublic(key);
          inspect(child, depth + 1);
        }
      }
    };

    inspect(value, 0);
  }

  configure(
    slot: ExternalSlot,

    input: ExternalModelConfig,

    apiKey?: string
  ): Readonly<ModelIdentity> {
    externalCheck(
      SLOT_SET.has(slot),

      "EXTERNAL_SLOT_INVALID"
    );

    const config = resolveConfig(input);

    if (apiKey !== undefined) {
      externalCheck(
        typeof apiKey === "string" &&
          /^[\x21-\x7e]{1,4096}$/.test(apiKey),

        "EXTERNAL_KEY_INVALID"
      );

      externalCheck(
        !config.endpoint.includes(apiKey) &&
          !config.model.includes(apiKey),

        "EXTERNAL_KEY_IN_PUBLIC_CONFIG"
      );
    }

    if (!config.loopback && config.providerKind !== "custom") {
      externalCheck(
        Boolean(apiKey),

        "EXTERNAL_KEY_REQUIRED"
      );
    }

    this.#assertPublic(config.model);
    this.#assertPublic(config.endpointOrigin);

    const secret = apiKey
      ? Buffer.from(apiKey, "utf8")
      : null;

    this.clear(slot);

    this.#slots.set(slot, {
      config,
      secret,
      controller: new AbortController(),
      revision: ++this.#revision,
    });

    return modelIdentity(config);
  }

  clear(slot?: ExternalSlot): void {
    const slots: ExternalSlot[] = slot === undefined
      ? ["A", "B"]
      : [slot];

    for (const current of slots) {
      externalCheck(
        SLOT_SET.has(current),

        "EXTERNAL_SLOT_INVALID"
      );

      const old = this.#slots.get(current);

      if (!old) continue;

      old.controller.abort();

      old.secret?.fill(0);

      this.#slots.delete(current);

      this.#revision++;
    }
  }

  describe(slot: ExternalSlot) {
    const item = this.#slots.get(slot);

    if (!item) return null;

    return Object.freeze({
      slot,

      identity: modelIdentity(item.config),

      configured: true,

      hasKey: item.secret !== null,

      loopback: item.config.loopback,

      timeoutMs: item.config.timeoutMs,

      temperature: item.config.temperature,

      maxTokens: item.config.maxTokens,
    });
  }

  #get(slot: ExternalSlot): StoredModel {
    const value = this.#slots.get(slot);

    externalCheck(
      value,

      "EXTERNAL_MODEL_NOT_CONFIGURED"
    );

    return value;
  }

  prepare(
    bindingSha256: string,

    drafts: readonly ExternalRequestDraft[]
  ): PreparedExternalBatch {
    externalCheck(
      /^[a-f0-9]{64}$/.test(bindingSha256) &&
        Array.isArray(drafts) &&
        drafts.length >= 1 &&
        drafts.length <= 3,

      "EXTERNAL_BATCH_INVALID"
    );

    const revision = this.#revision;

    const requests = drafts.map((draft) => {
      externalCheck(
        SLOT_SET.has(draft.slot) &&
          PURPOSE_SET.has(draft.purpose) &&
          Number.isSafeInteger(draft.attempt) &&
          draft.attempt >= 1 &&
          draft.attempt <= 3 &&
          typeof draft.prompt === "string" &&
          draft.prompt.trim().length > 0,

        "EXTERNAL_DRAFT_INVALID"
      );

      const config = this.#get(
        draft.slot
      ).config;

      this.#assertPublic(draft.prompt);

      const bodyUtf8 = JSON.stringify({
        model: config.model,

        messages: [{
          role: "user",
          content: draft.prompt,
        }],

        stream: false,

        ...(config.temperature !== undefined
          ? { temperature: config.temperature }
          : {}),

        ...(config.maxTokens !== undefined
          ? { max_tokens: config.maxTokens }
          : {}),
      });

      this.#assertPublic(bodyUtf8);

      const bodyBytes = Buffer.byteLength(
        bodyUtf8,
        "utf8"
      );

      externalCheck(
        bodyBytes <= EXTERNAL_REQUEST_LIMIT,

        "EXTERNAL_REQUEST_TOO_LARGE"
      );

      const identity = modelIdentity(config);

      const endpointSha256 = externalSha256(
        config.endpoint
      );

      const bodySha256 = externalSha256(bodyUtf8);

      const requestSha256 = externalDigest({
        schema: "external-request-v1",

        bindingSha256,

        providerKind: config.providerKind,

        endpointSha256,

        requestedModel: config.model,

        purpose: draft.purpose,

        slot: draft.slot,

        attempt: draft.attempt,

        timeoutMs: config.timeoutMs,

        bodySha256,
      });

      return Object.freeze({
        slot: draft.slot,

        purpose: draft.purpose,

        attempt: draft.attempt,

        identity,

        endpointSha256,

        requestSha256,
        bodySha256,

        bodyBytes,
        bodyUtf8,
      });
    });

    const approvalSha256 = externalDigest({
      schema: "external-approval-v1",

      bindingSha256,

      requests: requests.map(
        (r) => r.requestSha256
      ),
    });

    const preview: ExternalBatchPreview =
      Object.freeze({
        schemaVersion: "external-preview-v1",

        bindingSha256,
        approvalSha256,

        maxRequests: requests.length,

        maxBodyBytes: requests.reduce(
          (sum, r) => sum + r.bodyBytes,
          0
        ),

        requests: Object.freeze(requests),
      });

    const expiresAt = performance.now() + 600_000;

    let authorized = false;

    const gateway = this;

    return Object.freeze({
      preview,

      authorize(
        approval: string
      ): ExternalExecution {
        externalCheck(
          !authorized,

          "EXTERNAL_APPROVAL_ALREADY_USED"
        );

        externalCheck(
          performance.now() <= expiresAt,

          "EXTERNAL_APPROVAL_EXPIRED"
        );

        externalCheck(
          revision === gateway.#revision,

          "EXTERNAL_CONFIGURATION_CHANGED"
        );

        externalCheck(
          typeof approval === "string" &&
            approval === approvalSha256,

          "EXTERNAL_APPROVAL_MISMATCH"
        );

        authorized = true;

        const used = new Set<number>();

        const receipts =
          new Map<number, ExternalCallReceipt>();

        return Object.freeze({
          get receipts(): ExternalCallReceipt[] {
            return structuredClone(
              [...receipts.entries()]
                .sort(([a], [b]) => a - b)
                .map(([, receipt]) => receipt)
            );
          },

          async call(index: number): Promise<ExternalReply> {
            externalCheck(
              Number.isSafeInteger(index) &&
                index >= 0 &&
                index < requests.length &&
                !used.has(index),

              "EXTERNAL_CALL_NOT_AUTHORIZED"
            );

            externalCheck(
              revision === gateway.#revision,

              "EXTERNAL_CONFIGURATION_CHANGED"
            );

            used.add(index);

            const request = requests[index]!;

            const item = gateway.#get(request.slot);

            const config = item.config;

            externalCheck(
              request.bodySha256 ===
                externalSha256(request.bodyUtf8) &&
                request.endpointSha256 ===
                externalSha256(config.endpoint),

              "EXTERNAL_REQUEST_BINDING_CHANGED"
            );

            gateway.#assertPublic(request.bodyUtf8);

            const start = performance.now();

            const startedAtIso =
              new Date().toISOString();

            let identity = request.identity;

            let responseBytes: number | null = null;

            let responseSha256: string | null = null;

            let dispatchAttempted = false;

            const record = (
              errorCode: string | null
            ): void => {
              receipts.set(index, {
                schemaVersion: "external-call-v1",

                slot: request.slot,

                requestSha256: request.requestSha256,

                purpose: request.purpose,

                attempt: request.attempt,

                identity,

                bodyBytes: request.bodyBytes,

                responseBytes,
                responseSha256,

                startedAtIso,

                latencyMs: Math.max(
                  0,
                  Math.round(performance.now() - start)
                ),

                dispatchAttempted,

                status: errorCode
                  ? "FAILED"
                  : "RECEIVED",

                errorCode,
              });
            };

            try {
              const bytes = await fetchExternalJsonBytes(
                config.endpoint,

                {
                  allowLoopback: config.allowLoopback,

                  body: request.bodyUtf8,

                  apiKey: item.secret?.toString("utf8"),

                  timeoutMs: config.timeoutMs,

                  signal: item.controller.signal,

                  onSend() {
                    dispatchAttempted = true;
                  },
                }
              );

              externalCheck(
                revision === gateway.#revision &&
                  !item.controller.signal.aborted,

                "EXTERNAL_CONFIGURATION_CHANGED"
              );

              responseBytes = bytes.length;

              const reply = decodeCompletion(bytes);

              gateway.#assertPublic(reply.content);

              if (reply.reportedModel !== null) {
                gateway.#assertPublic(
                  reply.reportedModel
                );
              }

              // 对可解析的模型 JSON 做二次解码后检查。
              let inner: unknown;

              try {
                inner = parseStrictExternalJson(
                  reply.content
                );
              } catch {
                // 非法业务 JSON 交由规划器或审查器拒绝。
                inner = undefined;
              }

              if (inner !== undefined) {
                gateway.assertPublicValue(inner);
              }

              identity = modelIdentity(
                config,

                reply.reportedModel
              );

              responseSha256 = externalSha256(
                reply.content
              );

              record(null);

              return {
                identity,

                requestSha256:
                  request.requestSha256,

                content: reply.content,

                latencyMs:
                  receipts.get(index)!.latencyMs,
              };
            } catch (error) {
              const code = externalErrorCode(error);

              record(code);

              // 禁止透传原始 provider 错误、响应正文、请求头。
              throw new ExternalModelError(code);
            }
          },
        });
      },
    });
  }

  prepareConnectionTest(
    slot: ExternalSlot
  ): PreparedExternalBatch {
    const prompt =
      'Return exactly one JSON object: {"ok":true}';

    return this.prepare(
      externalDigest({
        scope: "connection-test-v1",
        slot,
      }),

      [{
        slot,

        purpose: "connection-test",

        attempt: 1,

        prompt,
      }]
    );
  }
}

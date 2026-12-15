import assert from "node:assert/strict";

import {
  ExternalModelGateway,

  validateExternalEndpoint,

  type ExternalModelConfig,

  type ExternalProviderKind,
} from "../../runtime/external.ts";

import type {
  ExternalEngineeringOptions,
} from "../../engineering-service/src/index.ts";

const VALUE_FLAGS = new Set([
  "external-provider",
  "external-endpoint",
  "external-model",
  "external-key-env",

  "external-provider-b",
  "external-endpoint-b",
  "external-model-b",
  "external-key-b-env",

  "external-report",

  "approve",
]);

const BOOL_FLAGS = new Set([
  "allow-loopback",
  "external-preview",
]);

const PROVIDERS = new Set([
  "openai",
  "deepseek",
  "dashscope",
  "gemini",
  "ollama",
  "vllm",
  "custom",
]);

export interface ExternalCliFlags {
  a: ExternalModelConfig;

  b?: ExternalModelConfig;

  keyEnvA?: string;
  keyEnvB?: string;

  previewOnly: boolean;

  approvalSha256?: string;

  auditReportFile?: string;
}

export function containsSecretArgument(
  argv: readonly string[]
): boolean {
  return argv.some(
    (arg) =>
      /^--(?:api[-_]?key|token|authorization|bearer|external[-_](?:api[-_]?)?key(?:[-_]b)?)(?:=|$)/i
        .test(arg)
  );
}

function validateEnvironmentName(
  name: string | undefined
): void {
  if (name === undefined) return;

  assert(
    /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
      .test(name),

    "INVALID_EXTERNAL_KEY_ENV_NAME"
  );

  assert(
    !/^(?:PATH|NODE_OPTIONS|NODE_DEBUG|COMSPEC|SYSTEMROOT|HOME|USERPROFILE|LCEDA_PRO_BIN)$/i
      .test(name),

    "RESERVED_EXTERNAL_KEY_ENV_NAME"
  );
}

function providerConfig(
  flags: Map<string, string>,

  suffix: "" | "-b"
): ExternalModelConfig {
  const provider = flags.get(
    "external-provider" + suffix
  );

  const model = flags.get(
    "external-model" + suffix
  );

  const endpoint = flags.get(
    "external-endpoint" + suffix
  );

  const allowLoopback =
    flags.has("allow-loopback");

  assert(
    provider &&
      PROVIDERS.has(provider),

    "INVALID_EXTERNAL_PROVIDER"
  );

  assert(
    model &&
      model.length <= 192,

    "EXTERNAL_MODEL_REQUIRED"
  );

  if (provider === "custom") {
    assert(
      endpoint,

      "CUSTOM_EXTERNAL_ENDPOINT_REQUIRED"
    );
  }

  if (endpoint !== undefined) {
    validateExternalEndpoint(
      endpoint,
      allowLoopback
    );
  }

  return {
    providerKind:
      provider as ExternalProviderKind,

    model,

    endpoint,

    allowLoopback,
  };
}

export function splitExternalArguments(
  argv: readonly string[]
): {
  argv: string[];

  external?: ExternalCliFlags;
} {
  assert(
    !containsSecretArgument(argv),

    "PLAINTEXT_API_KEY_ARGUMENT_FORBIDDEN"
  );

  const flags = new Map<string, string>();

  const remaining: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;

    if (!arg.startsWith("--")) {
      remaining.push(arg);
      continue;
    }

    const eq = arg.indexOf("=");

    const name = eq < 0
      ? arg.slice(2)
      : arg.slice(2, eq);

    if (
      !VALUE_FLAGS.has(name) &&
      !BOOL_FLAGS.has(name)
    ) {
      assert(
        !name.startsWith("external-"),

        "UNSUPPORTED_EXTERNAL_OPTION"
      );

      remaining.push(arg);
      continue;
    }

    assert(
      !flags.has(name),

      "DUPLICATE_EXTERNAL_OPTION"
    );

    if (BOOL_FLAGS.has(name)) {
      assert(
        eq < 0,

        "EXTERNAL_BOOLEAN_FLAG_WITH_VALUE"
      );

      flags.set(name, "true");
      continue;
    }

    const value = eq >= 0
      ? arg.slice(eq + 1)
      : argv[++i];

    assert(
      typeof value === "string" &&
        value.length > 0 &&
        value === value.trim() &&
        !value.startsWith("--") &&
        !value.includes("\0"),

      "EXTERNAL_OPTION_VALUE_REQUIRED"
    );

    flags.set(name, value);
  }

  if (!flags.size) {
    return { argv: remaining };
  }

  const command = remaining[0];

  assert(
    command === "create" ||
      command === "audit",

    "EXTERNAL_COMMAND_UNSUPPORTED"
  );

  assert(
    !remaining.some(
      (arg) =>
        /^--(?:llm|live-llm|critic-b|cache-dir)(?:=|$)/
          .test(arg)
    ),

    "EXTERNAL_LEGACY_MODE_CONFLICT"
  );

  const hasB = [
    "external-provider-b",
    "external-model-b",
    "external-endpoint-b",
    "external-key-b-env",
  ].some((name) => flags.has(name));

  assert(
    !hasB || command === "audit",

    "EXTERNAL_DUAL_ONLY_FOR_AUDIT"
  );

  assert(
    command === "audit" ||
      !flags.has("external-report"),

    "EXTERNAL_REPORT_ONLY_FOR_AUDIT"
  );

  const approvalSha256 = flags.get("approve");

  if (approvalSha256 !== undefined) {
    assert(
      /^[a-f0-9]{64}$/.test(approvalSha256),

      "INVALID_EXTERNAL_APPROVAL"
    );
  }

  assert(
    !(
      flags.has("external-preview") &&
      approvalSha256 !== undefined
    ),

    "EXTERNAL_APPROVAL_PREVIEW_CONFLICT"
  );

  const keyEnvA = flags.get("external-key-env");

  const keyEnvB = flags.get("external-key-b-env");

  validateEnvironmentName(keyEnvA);
  validateEnvironmentName(keyEnvB);

  return {
    argv: remaining,

    external: {
      a: providerConfig(flags, ""),

      b: hasB
        ? providerConfig(flags, "-b")
        : undefined,

      keyEnvA,
      keyEnvB,

      previewOnly:
        flags.has("external-preview") ||
        approvalSha256 === undefined,

      approvalSha256,

      auditReportFile:
        flags.get("external-report"),
    },
  };
}

/**
 * 仅在执行阶段读取环境变量。
 * 读取后立即移出当前 CLI 进程的继承环境，
 * 防止随后启动的 EDA 子进程继承指定 API Key。
 */
export function configureExternalCli(
  flags: ExternalCliFlags
): ExternalEngineeringOptions {
  const gateway = new ExternalModelGateway();

  const secrets = new Map<string, string>();

  try {
    const names = [
      ...new Set(
        [
          flags.keyEnvA,
          flags.keyEnvB,
        ].filter(
          (name): name is string =>
            name !== undefined
        )
      ),
    ];

    for (const name of names) {
      validateEnvironmentName(name);

      const value = process.env[name];

      assert(
        value &&
          /^[\x21-\x7e]{1,4096}$/.test(value),

        "EXTERNAL_KEY_ENV_EMPTY_OR_INVALID"
      );

      secrets.set(name, value);
    }

    for (const name of names) {
      delete process.env[name];
    }

    function configure(
      slot: "A" | "B",

      config: ExternalModelConfig,

      keyEnv?: string
    ): void {
      const key = keyEnv
        ? secrets.get(keyEnv)
        : undefined;

      gateway.configure(
        slot,
        config,
        key
      );

      const info = gateway.describe(slot);

      assert(
        info &&
          (
            info.loopback ||
            info.hasKey
          ),

        "EXTERNAL_KEY_ENV_REQUIRED"
      );
    }

    configure("A", flags.a, flags.keyEnvA);

    if (flags.b) {
      configure("B", flags.b, flags.keyEnvB);
    }

    return {
      gateway,

      mode: flags.b ? "dual" : "single",

      previewOnly: flags.previewOnly,

      approvalSha256: flags.approvalSha256,

      auditReportFile: flags.auditReportFile,
    };
  } catch (error) {
    gateway.clear();
    throw error;
  } finally {
    secrets.clear();
  }
}

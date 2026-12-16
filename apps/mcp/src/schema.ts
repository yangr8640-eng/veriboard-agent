import {
  validateLoadEnvelope,

  type LoadEnvelope,
} from "../../engineering-service/src/index.ts";

export type Data = Record<string, unknown>;

export class McpFault extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);

    this.name = "McpFault";

    this.code = code;
  }
}

export function requireMcp(
  condition: unknown,

  code = "INVALID_ARGUMENTS"
): asserts condition {
  if (!condition) {
    throw new McpFault(code);
  }
}

export function object(
  value: unknown
): Data {
  requireMcp(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (
        Object.getPrototypeOf(value) ===
          Object.prototype ||

        Object.getPrototypeOf(value) === null
      )
  );

  return value as Data;
}

export function exact(
  value: unknown,

  allowed: readonly string[],

  required: readonly string[] = []
): Data {
  const data = object(value);

  requireMcp(
    Object.keys(data).every(
      (key) => allowed.includes(key)
    )
  );

  requireMcp(
    required.every(
      (key) => Object.hasOwn(data, key)
    )
  );

  return data;
}

export const TOOL_NAMES = Object.freeze([
  "veriboard_doctor",

  "veriboard_support_level",

  "veriboard_audit",

  "veriboard_repair",

  "veriboard_migrate",

  "veriboard_verify",

  "veriboard_smt_review",
] as const);

export type ToolName =
  typeof TOOL_NAMES[number];

export type Action =
  | "repair"
  | "migrate";

export interface Arguments {
  project?: string;

  manufacturing?: string;

  dnpRefs?: string[];

  dryRun?: boolean;

  selectedOpIds?: string[];

  previewId?: string;

  planSha256?: string;

  batch?: number;

  outOfStock?: string[];

  envelope?: LoadEnvelope;
}

export const ALIAS =
  /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;

export const HASH =
  /^[a-f0-9]{64}$/;

export const OP =
  /^op_[a-f0-9]{64}$/;

const SKU =
  /^C(?!99)[1-9]\d{0,11}$/;

const REF =
  /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

const aliasSchema = {
  type: "string",

  pattern: ALIAS.source,

  description: "启动时登记的本地别名，禁止传入路径。",
};

const hashSchema = {
  type: "string",

  pattern: HASH.source,
};

function integer(
  minimum: number,

  maximum: number
) {
  return {
    type: "integer",

    minimum,

    maximum,
  };
}

function record(
  properties: Data,

  required: string[] = []
) {
  return {
    type: "object",

    properties,

    required,

    additionalProperties: false,
  };
}

function strings(
  pattern: RegExp,

  minimum: number,

  maximum: number
) {
  return {
    type: "array",

    items: {
      type: "string",

      pattern: pattern.source,
    },

    minItems: minimum,

    maxItems: maximum,

    uniqueItems: true,
  };
}

const envelopeProperties = {
  schemaVersion: {
    type: "string",

    const: "electrical-envelope-v1",
  },

  provenance: {
    type: "string",

    enum: [
      "user_confirmed",

      "reviewed_contract",
    ],
  },

  evidenceId: {
    type: "string",

    minLength: 1,

    maxLength: 256,
  },

  sourceTreeSha256: hashSchema,

  vinMinMv: integer(1, 100_000),

  vinMaxMv: integer(1, 100_000),

  continuousMa: integer(1, 100_000),

  peakMa: integer(1, 100_000),

  ambientC: integer(-55, 150),

  outputRangeMv: {
    type: "array",

    items: integer(1, 100_000),

    minItems: 2,

    maxItems: 2,
  },

  loadAbsoluteMaximumMv:
    integer(1, 100_000),

  enableRequirement: record(
    {
      mode: {
        type: "string",

        const: "always_on",
      },
    },

    ["mode"]
  ),
};

const envelopeSchema = record(
  envelopeProperties,

  Object.keys(envelopeProperties)
);

const mutationFields = {
  project: aliasSchema,

  envelope: envelopeSchema,

  dryRun: {
    type: "boolean",

    default: true,
  },

  previewId: hashSchema,

  planSha256: hashSchema,

  selectedOpIds:
    strings(OP, 1, 256),
};

const approvalKeys = [
  "previewId",

  "planSha256",

  "selectedOpIds",
];

function mutationSchema(
  action: Action
) {
  return {
    ...record(
      {
        ...mutationFields,

        ...(action === "migrate"
          ? {
              batch: {
                ...integer(1, 1_000_000),

                default: 100,
              },

              outOfStock:
                strings(SKU, 0, 128),
            }

          : {}),
      },

      ["project"]
    ),

    allOf: [
      {
        if: {
          anyOf: [
            {
              required: ["dryRun"],

              properties: {
                dryRun: { const: false },
              },
            },

            ...approvalKeys.map(
              (key) => ({
                required: [key],
              })
            ),
          ],
        },

        then: {
          required: [
            ...approvalKeys,

            ...(action === "migrate"
              ? ["envelope"]
              : []),
          ],
        },
      },
    ],
  };
}

const projectSchema = record(
  {
    project: aliasSchema,

    envelope: envelopeSchema,
  },

  ["project"]
);

const schemas: Record<ToolName, Data> = {
  veriboard_doctor:
    record({}),

  veriboard_support_level:
    record(
      { project: aliasSchema },

      ["project"]
    ),

  veriboard_audit: projectSchema,

  veriboard_verify: projectSchema,

  veriboard_repair:
    mutationSchema("repair"),

  veriboard_migrate:
    mutationSchema("migrate"),

  veriboard_smt_review: {
    ...record({
      project: aliasSchema,

      manufacturing: aliasSchema,

      dnpRefs:
        strings(REF, 0, 4096),
    }),

    anyOf: [
      { required: ["project"] },

      { required: ["manufacturing"] },
    ],
  },
};

const descriptions: Record<ToolName, string> = {
  veriboard_doctor:
    "检查本地 EDA 引擎与已登记别名，不开启工程会话。",

  veriboard_support_level:
    "独立只读回读，返回工程 L0–L4 支持域及修复资格和限制。",

  veriboard_audit:
    "固定关闭模型，执行确定性原生、电气和物理审查。",

  veriboard_verify:
    "独立重新读取登记工程或已发布结果副本并验签。",

  veriboard_repair:
    "默认只预演。子集须使用上次凭据重新预演。" +
    "人工确认后携带匹配凭据及 dryRun=false 执行隔离副本修复。",

  veriboard_migrate:
    "以受控供应快照和明确 LoadEnvelope 进行整单重算。" +
    "子集生成新计划，必须重新确认。仅允许写入隔离副本。",

  veriboard_smt_review:
    "核对 BOM、CPL、Gerber 和可用 PCB 回读，" +
    "不提供官方 DFM 或实物放行。",
};

export function listTools() {
  return TOOL_NAMES.map(
    (name) => {
      const mutation =
        name === "veriboard_repair" ||
        name === "veriboard_migrate";

      return {
        name,

        description: descriptions[name],

        inputSchema:
          structuredClone(schemas[name]),

        annotations: {
          readOnlyHint: !mutation,

          destructiveHint: mutation,

          idempotentHint: false,

          openWorldHint: false,
        },
      };
    }
  );
}

export function toolName(
  value: unknown
): ToolName {
  requireMcp(
    typeof value === "string" &&

    TOOL_NAMES.some((name) => name === value),

    "UNKNOWN_TOOL"
  );

  return value as ToolName;
}

function stringList(
  value: unknown,

  pattern: RegExp,

  minimum: number,

  maximum: number
): string[] {
  requireMcp(
    Array.isArray(value) &&

    value.length >= minimum &&
    value.length <= maximum &&

    value.every(
      (v) =>
        typeof v === "string" &&
        pattern.test(v)
    ) &&

    new Set(value).size === value.length
  );

  return [...value].sort();
}

export function validateArguments(
  name: ToolName,

  raw: unknown
): Arguments {
  const schema = schemas[name];

  const data = exact(
    raw,

    Object.keys(
      object(schema.properties)
    ),

    schema.required as string[]
  );

  const out: Arguments = {};

  for (const key of [
    "project",

    "manufacturing",
  ] as const) {
    if (!Object.hasOwn(data, key)) continue;

    const value = data[key];

    requireMcp(
      typeof value === "string" &&
        ALIAS.test(value),

      "ALIAS_REQUIRED"
    );

    out[key] = value;
  }

  if (name === "veriboard_smt_review") {
    requireMcp(
      out.project || out.manufacturing,

      "SMT_INPUT_REQUIRED"
    );
  }

  if (Object.hasOwn(data, "dnpRefs")) {
    const refs = stringList(
      data.dnpRefs,

      REF,

      0,

      4096
    );

    requireMcp(
      refs.every(
        (v) =>
          ![
            "constructor",
            "prototype",
            "__proto__",
          ].includes(v.toLowerCase())
      ) &&

      new Set(
        refs.map((v) => v.toUpperCase())
      ).size === refs.length,

      "INVALID_DNP_SET"
    );

    out.dnpRefs = refs;
  }

  if (Object.hasOwn(data, "envelope")) {
    const envelope = exact(
      data.envelope,

      Object.keys(envelopeProperties),

      Object.keys(envelopeProperties)
    );

    exact(
      envelope.enableRequirement,

      ["mode"],

      ["mode"]
    );

    requireMcp(
      typeof envelope.evidenceId === "string" &&
        envelope.evidenceId.length <= 256 &&
        envelope.evidenceId ===
          envelope.evidenceId.trim() &&

        !/[\u0000-\u001f\u007f]/u
          .test(envelope.evidenceId) &&

        typeof envelope.sourceTreeSha256 ===
          "string" &&

        HASH.test(envelope.sourceTreeSha256),

      "INVALID_LOAD_ENVELOPE"
    );

    try {
      out.envelope = validateLoadEnvelope(
        envelope,

        envelope.sourceTreeSha256
      );
    } catch {
      throw new McpFault(
        "INVALID_LOAD_ENVELOPE"
      );
    }
  }

  if (
    name === "veriboard_repair" ||
    name === "veriboard_migrate"
  ) {
    requireMcp(
      !Object.hasOwn(data, "dryRun") ||
        typeof data.dryRun === "boolean",

      "INVALID_DRY_RUN"
    );

    out.dryRun = data.dryRun !== false;

    const present = approvalKeys.filter(
      (key) => Object.hasOwn(data, key)
    );

    requireMcp(
      present.length === 0 ||
        present.length === 3,

      "INCOMPLETE_PREVIEW_BINDING"
    );

    requireMcp(
      out.dryRun ||
        present.length === 3,

      "PREVIEW_REQUIRED"
    );

    if (present.length) {
      requireMcp(
        typeof data.previewId === "string" &&
          HASH.test(data.previewId) &&

          typeof data.planSha256 === "string" &&
          HASH.test(data.planSha256),

        "INVALID_PREVIEW_BINDING"
      );

      out.previewId = data.previewId;

      out.planSha256 = data.planSha256;

      out.selectedOpIds = stringList(
        data.selectedOpIds,

        OP,

        1,

        256
      );

      if (name === "veriboard_migrate") {
        requireMcp(
          out.envelope,

          "MIGRATION_ENVELOPE_REQUIRED"
        );
      }
    }
  }

  if (name === "veriboard_migrate") {
    const batch = Object.hasOwn(data, "batch")
      ? data.batch

      : 100;

    requireMcp(
      typeof batch === "number" &&

        Number.isSafeInteger(batch) &&

        batch >= 1 &&
        batch <= 1_000_000,

      "INVALID_BATCH"
    );

    out.batch = batch;

    out.outOfStock =
      Object.hasOwn(data, "outOfStock")
        ? stringList(
            data.outOfStock,

            SKU,

            0,

            128
          )

        : [];
  }

  return out;
}

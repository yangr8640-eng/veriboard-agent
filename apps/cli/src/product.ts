import assert from "node:assert/strict";

import { readFileSync } from "node:fs";

import {
  checkedRegular,
  assertWritableLocation,
} from "../../project-workspace/src/index.ts";

import {
  assertMode,
} from "../../runtime/cache-policy.ts";

import type {
  LlmMode,
} from "../../runtime/llm-gateway.ts";

import type {
  CriticBProviderId,
} from "../../runtime/cross-verifier.ts";

import {
  engineeringService,
  engineeringResult,

  normalizeOutOfStock,
  validateBatchSize,

  type EngineeringCommand,
  type EngineeringResult,

  type LoadEnvelope,
} from "../../engineering-service/src/index.ts";

import {
  configureExternalCli,

  splitExternalArguments,

  type ExternalCliFlags,
} from "./external.ts";

import {
  ExternalModelError,
} from "../../runtime/external.ts";

import {
  runSmtCli,
} from "./smt.ts";

const commands = new Set([
  "doctor",
  "audit",
  "verify",
  "create",
  "repair",
  "migrate",
]);

type StandardProductCommand =
  Exclude<EngineeringCommand, "smt-review">;

const allowed: Record<
  StandardProductCommand,

  readonly string[]
> = {
  doctor: [
    "json", "bin",
  ],

  audit: [
    "json", "bin",
    "project", "out",
    "llm", "critic-b",
    "envelope", "cache-dir",
  ],

  verify: [
    "json", "bin",
    "project", "out",
    "envelope",
  ],

  create: [
    "json", "bin", "out",
    "spec", "llm", "dry-run",
    "cache-dir",
  ],

  repair: [
    "json", "bin",
    "project", "out",

    "llm", "critic-b",
    "dry-run", "apply",
    "plan-sha256", "select",
    "envelope", "cache-dir",
  ],

  migrate: [
    "json", "bin",
    "project", "out",

    "llm", "critic-b",
    "dry-run", "apply",
    "plan-sha256", "select",

    "batch", "out-of-stock",
    "envelope", "cache-dir",
  ],
};

const booleanFlags = new Set([
  "json",
  "apply",
  "dry-run",
]);

export interface ProductFlags {
  command: StandardProductCommand;

  json: boolean;

  bin?: string;
  project?: string;
  spec?: string;
  out?: string;
  cacheDir?: string;

  llm: LlmMode;

  criticB: CriticBProviderId;

  dryRun: boolean;
  apply: boolean;

  selectedOpIds?: string[];
  planSha256?: string;

  batch?: number;
  outOfStock?: string[];

  envelope?: LoadEnvelope;

  external?: ExternalCliFlags;
}

function readEnvelope(raw: string): LoadEnvelope {
  let text: string;

  if (raw.trimStart().startsWith("{")) {
    text = raw;
  } else {
    const file = checkedRegular(raw);

    const bytes = readFileSync(file);

    assert(
      bytes.length <= 64 * 1024,
      "ENVELOPE_FILE_TOO_LARGE"
    );

    text = new TextDecoder(
      "utf-8",
      { fatal: true }
    ).decode(bytes);
  }

  assert(
    Buffer.byteLength(text, "utf8") <= 64 * 1024,
    "ENVELOPE_TOO_LARGE"
  );

  const parsed: unknown = JSON.parse(text);

  assert(
    parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed),
    "ENVELOPE_OBJECT_REQUIRED"
  );

  return parsed as LoadEnvelope;
}

function list(
  value: string,
  key: string
): string[] {
  const items = value.split(",").map(
    (v) => v.trim()
  );

  assert(
    items.length > 0 &&
      items.length <= 10_000 &&
      items.every(Boolean) &&
      new Set(items).size === items.length,
    "INVALID_LIST:" + key
  );

  return items;
}

export function parseProductArgs(
  argv: readonly string[]
): ProductFlags {
  const split = splitExternalArguments(argv);

  argv = split.argv;

  const first = argv[0];

  assert(
    first && commands.has(first),
    "UNKNOWN_PRODUCT_COMMAND"
  );

  const command = first as StandardProductCommand;

  const flags = new Map<string, string>();

  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]!;

    assert(
      token.startsWith("--") &&
        token.length > 2,
      "UNEXPECTED_POSITIONAL_ARGUMENT"
    );

    const eq = token.indexOf("=");

    let name = eq < 0
      ? token.slice(2)
      : token.slice(2, eq);

    let inline = eq < 0
      ? undefined
      : token.slice(eq + 1);

    if (name === "live-llm") {
      assert(
        inline === undefined,
        "INVALID_LIVE_LLM_ALIAS"
      );

      name = "llm";
      inline = "live";
    }

    assert(
      allowed[command].includes(name),
      "UNSUPPORTED_OPTION:" + name
    );

    assert(
      !flags.has(name),
      "DUPLICATE_OPTION:" + name
    );

    if (booleanFlags.has(name)) {
      assert(
        inline === undefined,
        "BOOLEAN_FLAG_WITH_VALUE:" + name
      );

      flags.set(name, "true");
      continue;
    }

    const value = inline ?? argv[++i];

    assert(
      typeof value === "string" &&
        value.trim().length > 0 &&
        !value.startsWith("--") &&
        !value.includes("\0"),
      "OPTION_VALUE_REQUIRED:" + name
    );

    flags.set(name, value);
  }

  const llm = flags.get("llm") ?? "off";

  assertMode(llm);

  const critic = flags.get("critic-b") ?? "claude";

  assert(
    critic === "claude" ||
      critic === "agy",
    "INVALID_CRITIC_B"
  );

  const apply = flags.has("apply");

  assert(
    !(apply && flags.has("dry-run")),
    "APPLY_DRY_RUN_CONFLICT"
  );

  const planSha256 = flags.get("plan-sha256");

  if (planSha256 !== undefined) {
    assert(
      /^[a-f0-9]{64}$/.test(planSha256),
      "INVALID_PLAN_SHA256"
    );
  }

  if (apply) {
    assert(
      planSha256,
      "APPLY_REQUIRES_PLAN_SHA256"
    );
  }

  if (
    ["audit", "verify", "repair", "migrate"]
      .includes(command)
  ) {
    assert(
      flags.has("project"),
      "PROJECT_REQUIRED"
    );
  }

  if (command === "create") {
    assert(
      flags.has("spec"),
      "SPEC_REQUIRED"
    );
  }

  let selectedOpIds: string[] | undefined;

  if (flags.has("select")) {
    selectedOpIds = list(
      flags.get("select")!,
      "select"
    );

    assert(
      selectedOpIds.every(
        (id) => /^op_[a-f0-9]{64}$/.test(id)
      ),
      "INVALID_OPERATION_ID"
    );
  }

  let batch: number | undefined;

  if (flags.has("batch")) {
    const raw = flags.get("batch")!;

    assert(
      /^[1-9]\d*$/.test(raw),
      "INVALID_BATCH_SIZE"
    );

    batch = Number(raw);

    validateBatchSize(batch);
  }

  const cacheDir = flags.get("cache-dir");

  if (cacheDir && llm === "live") {
    assertWritableLocation(cacheDir);
  }

  if (flags.has("out")) {
    assertWritableLocation(flags.get("out")!);
  }

  return {
    command,
    json: flags.has("json"),

    ...(split.external
      ? { external: split.external }
      : {}),

    bin: flags.get("bin"),
    project: flags.get("project"),
    spec: flags.get("spec"),

    out: flags.get("out"),
    cacheDir,

    llm,
    criticB: critic,

    dryRun:
      command === "create"
        ? flags.has("dry-run")
        : !apply,

    apply,

    selectedOpIds,
    planSha256,

    batch,

    outOfStock: flags.has("out-of-stock")
      ? normalizeOutOfStock(
          list(
            flags.get("out-of-stock")!,
            "out-of-stock"
          )
        )
      : undefined,

    envelope: flags.has("envelope")
      ? readEnvelope(flags.get("envelope")!)
      : undefined,
  };
}

export async function dispatchProduct(
  flags: ProductFlags
): Promise<EngineeringResult> {
  const common = {
    bin: flags.bin,
    out: flags.out,

    llm: flags.llm,

    criticB: flags.criticB,

    cacheDir: flags.cacheDir,
  };

  if (flags.external) {
    assert(
      flags.command === "create" ||
        flags.command === "audit",

      "EXTERNAL_COMMAND_UNSUPPORTED"
    );

    const external = configureExternalCli(
      flags.external
    );

    try {
      const local = {
        bin: flags.bin,

        out: flags.out,

        llm: "off" as const,

        external,
      };

      if (flags.command === "create") {
        return await engineeringService.create({
          ...local,

          spec: flags.spec!,

          dryRun: flags.dryRun,
        });
      }

      return await engineeringService.audit({
        ...local,

        project: flags.project!,

        envelope: flags.envelope,
      });
    } finally {
      external.gateway.clear();
    }
  }

  const project = {
    ...common,

    project: flags.project!,

    envelope: flags.envelope,
  };

  switch (flags.command) {
    case "doctor":
      return engineeringService.doctor(common);

    case "audit":
      return engineeringService.audit(project);

    case "verify":
      return engineeringService.verify(project);

    case "create":
      return engineeringService.create({
        ...common,

        spec: flags.spec!,

        dryRun: flags.dryRun,
      });

    case "repair":
      return engineeringService.repair({
        ...project,

        dryRun: flags.dryRun,

        planSha256: flags.planSha256,

        selectedOpIds: flags.selectedOpIds,
      });

    case "migrate":
      return engineeringService.migrate({
        ...project,

        dryRun: flags.dryRun,

        planSha256: flags.planSha256,

        selectedOpIds: flags.selectedOpIds,

        batch: flags.batch ?? 100,

        outOfStock: flags.outOfStock ?? [],
      });
  }
}

export function printProductResult(
  result: EngineeringResult,
  json: boolean
): void {
  if (json) {
    process.stdout.write(
      JSON.stringify(result, null, 2) + "\n"
    );

    return;
  }

  console.log(
    `VeriBoard ${result.command} — ${result.status}`
  );

  if (result.applied === true) {
    console.log(
      `Operation status  ${
        result.operationStatus ?? result.status
      }`
    );

    if (result.boardStatus !== undefined) {
      console.log(
        `Board status      ${result.boardStatus}`
      );
    }

    if (
      result.wholeBoardPolicySatisfied === false
    ) {
      console.log(
        "WARNING           所选 ECO 已完成，" +
        "整板仍有待处理问题。"
      );
    }

    const remaining =
      result.railWidthFindings as
        | Array<{
            net: string;
            observedMinimumMil: number;
            minimumMil: number;
          }>
        | undefined;

    for (const item of remaining ?? []) {
      console.log(
        `  - ${item.net}: ` +
        `${item.observedMinimumMil} mil < ` +
        `${item.minimumMil} mil`
      );
    }

    const executed =
      result.executedOpIds as
        | string[]
        | undefined;

    if (executed) {
      console.log(
        `Executed ECOs     ${executed.length}`
      );

      for (const id of executed) {
        console.log(`  ${id}`);
      }
    }
  }

  if (result.command === "doctor") {
    console.log(
      `Node              ${result.nodeVersion ?? "UNKNOWN"}`
    );

    console.log(
      `Editor            ${result.editorVersion ?? "UNKNOWN"}`
    );

    console.log(
      `Mode              ${result.runMode ?? "UNKNOWN"}`
    );

    console.log(
      `User GUI sessions ${result.userGuiSessions ?? "UNMEASURED"}`
    );

    console.log(
      `Engine            ${
        result.engineReadiness ?? "UNAVAILABLE"
      }`
    );
  }

  const support = result.support as {
    level: string;
    blockedReasons: string[];
    autoMutationAllowed: boolean;
  } | undefined;

  if (support) {
    console.log(
      `Support           ${support.level}`
    );

    console.log(
      `Auto mutation     ${
        support.autoMutationAllowed
          ? "ALLOWED ON COPY"
          : "DISABLED"
      }`
    );

    for (const reason of support.blockedReasons) {
      console.log(`  - ${reason}`);
    }
  }

  if (typeof result.readClass === "string") {
    console.log(
      `Read class        ${result.readClass}`
    );
  }

  if (typeof result.denialStage === "string") {
    console.log(
      `Denial stage      ${result.denialStage}`
    );
  }

  const structural = result.structuralDiagnostic as
    | {
        code: string;

        relativePath: string | null;

        line: number | null;

        missingCount: number | null;
      }

    | null
    | undefined;

  if (structural) {
    console.log(
      `Input diagnosis   ${structural.code}`
    );

    if (structural.relativePath !== null) {
      console.log(
        `  File            ${structural.relativePath}`
      );
    }

    if (structural.line !== null) {
      console.log(
        `  Line            ${structural.line}`
      );
    }

    if (structural.missingCount !== null) {
      console.log(
        `  Missing docs    ${structural.missingCount}`
      );
    }
  }

  const coverage = result.measurement as
    | {
        declaredPageCount: number;

        activePageCount: number;

        sampledPageCount: number;

        omittedActivePageCount: number;

        sampledProject: boolean;
      }

    | null
    | undefined;

  if (coverage) {
    console.log(
      `SCH pages         ` +

      `${coverage.activePageCount} active / ` +

      `${coverage.declaredPageCount} declared`
    );

    console.log(
      `SCH components    ` +

      `${coverage.sampledPageCount} sampled pages / ` +

      `${coverage.omittedActivePageCount} omitted`
    );

    if (coverage.sampledProject) {
      console.log(
        "WARNING           元件清点仅覆盖抽样页。"
      );
    }
  }

  const scratch = result.scratch as
    | {
        disposition: string;
      }

    | null
    | undefined;

  if (scratch) {
    console.log(
      `Read copy         ${scratch.disposition}`
    );
  }

  const workspaceRecovery =
    result.workspaceRecovery as
      | {
          outcome: string;

          uncertain: boolean;

          rollbackAttempted: boolean;
          rollbackCompleted: boolean;

          rollbackSkippedReason:
            | string
            | null;

          rename: Array<{
            operation: string;
            profile: string;
            fromRelativePath: string;
            toRelativePath: string;
            attempts: number;
            retryableErrorCodes: string[];
            totalWaitMs: number;
            finalErrorCode: string | null;
            succeeded: boolean;
          }>;

          working: {
            preserved: boolean;
            quarantined: boolean;
            restored: boolean;
            quarantineRelativePath:
              | string
              | null;
          };

          result: {
            publicationCount: number;
            present: boolean;
            retractionAttempted: boolean;
            retracted: boolean;
            quarantineRelativePath:
              | string
              | null;
          };

          sessions: {
            openedHeadlessSessions: number;
            confirmedClosedSessions: number;
            unconfirmedSessions: number;
            autoRouteCancellationUnconfirmed:
              boolean;
          };
        }
      | null
      | undefined;

  if (
    typeof result.workspaceState === "string" ||
    workspaceRecovery
  ) {
    console.log(
      `Workspace state   ${
        result.workspaceState ?? "UNKNOWN"
      }`
    );

    console.log(
      `Recovery method   ${
        result.workspaceRecoveryMethod ?? "NONE"
      }`
    );

    if (workspaceRecovery) {
      console.log(
        `Recovery outcome  ${workspaceRecovery.outcome}`
      );

      console.log(
        `Sessions          ${
          workspaceRecovery.sessions
            .openedHeadlessSessions
        } opened / ${
          workspaceRecovery.sessions
            .confirmedClosedSessions
        } closed / ${
          workspaceRecovery.sessions
            .unconfirmedSessions
        } unconfirmed`
      );

      console.log(
        `Publications      ${
          workspaceRecovery.result
            .publicationCount
        }`
      );

      console.log(
        `Result present    ${
          workspaceRecovery.result.present
            ? "YES"
            : "NO"
        }`
      );

      for (const rename of workspaceRecovery.rename) {
        console.log(
          `Recovery rename   ${
            rename.operation
          } ${rename.profile} attempts=${
            rename.attempts
          } wait=${
            rename.totalWaitMs
          }ms result=${
            rename.succeeded
              ? "PASS"
              : rename.finalErrorCode ?? "FAILED"
          }`
        );
      }
    }

    if (
      typeof result.failureReportRelativePath ===
        "string"
    ) {
      console.log(
        `Failure report    ${
          result.failureReportRelativePath
        }`
      );
    }

    const guidance =
      result.operatorGuidance as
        | {
            code: string;
            message: string;
            safeRetry: boolean;
            steps: string[];
          }
        | undefined;

    if (guidance) {
      console.log(
        `Guidance           ${guidance.code}`
      );

      console.log(guidance.message);

      for (const step of guidance.steps) {
        console.log(`  - ${step}`);
      }
    }
  }

  const native = result.native as {
    schDrc: {
      state: string;
      value: number | null;
    };

    pcbDrc: {
      state: string;
      value: number | null;
    };

    ratlines: {
      state: string;
      value: number | null;
    };
  } | undefined;

  if (native) {
    for (const [name, value] of [
      ["SCH DRC", native.schDrc],
      ["PCB DRC", native.pcbDrc],
      ["Ratlines", native.ratlines],
    ] as const) {
      console.log(
        `${name.padEnd(18)}` +
        (
          value.state === "MEASURED" &&
          value.value !== null
            ? String(value.value)
            : value.state
        )
      );
    }
  }

  if (
    result.evidenceScope ===
      "ISOLATED_DIAGNOSTIC_READ"
  ) {
    type Metric = {
      state: string;
      value: number | null;
    };

    const docs = result.perDocument as
      | {
          sch: Array<{
            uuid: string;

            drc: Metric;
          }>;

          pcb: Array<{
            uuid: string;

            drc: Metric;

            ratlines: Metric;
          }>;
        }

      | undefined;

    const show = (
      value: Metric
    ): string =>
      value.state === "MEASURED" &&
      value.value !== null

        ? String(value.value)

        : value.state;

    for (const row of docs?.sch ?? []) {
      console.log(
        `  SCH ${row.uuid}  DRC=${show(row.drc)}`
      );
    }

    for (const row of docs?.pcb ?? []) {
      console.log(
        `  PCB ${row.uuid}  ` +

        `DRC=${show(row.drc)}  ` +

        `Ratlines=${show(row.ratlines)}`
      );
    }

    console.log(
      "Scope             只读诊断，未证明完整物理绑定。"
    );

    console.log(
      "Hardware release  HOLD"
    );
  }

  const plan = result.plan as {
    planSha256: string;

    operations: Array<{
      opId: string;
      targetRef: string;
      rationale: string;
    }>;
  } | null | undefined;

  if (plan && result.applied !== true) {
    console.log(
      `Plan SHA-256      ${plan.planSha256}`
    );

    for (const item of plan.operations) {
      console.log(
        `  ${item.opId}  ${item.targetRef}`
      );

      console.log(
        `    ${item.rationale}`
      );
    }
  }

  if (result.originalChangedBytes !== undefined) {
    console.log(
      `Original changed  ${
        result.originalChangedBytes === null
          ? "UNMEASURED / N/A"
          : String(result.originalChangedBytes) + " B"
      }`
    );
  }

  if (result.projectFile) {
    console.log(`Project           ${result.projectFile}`);
  }

  if (result.reportFile) {
    console.log(`Evidence          ${result.reportFile}`);
  }

  if (result.message) {
    console.log(String(result.message));
  }

  if (result.requirementLocks) {
    console.log(
      "\nRequirement Lock\n" +
      JSON.stringify(
        result.requirementLocks,
        null,
        2
      )
    );
  }

  if (result.externalPreview) {
    const preview = result.externalPreview as {
      approvalSha256: string;
      approvalExpiresAtIso: string;

      maxRequests: number;
      maxBodyBytes: number;

      requests: Array<{
        slot: string;

        purpose: string;

        bodyUtf8: string;

        bodyBytes: number;

        bodySha256: string;
      }>;
    };

    console.log("\nExternal request preview");

    console.log(
      `Maximum requests  ${preview.maxRequests}`
    );

    console.log(
      `Maximum bytes     ${preview.maxBodyBytes}`
    );

    for (const request of preview.requests) {
      console.log(
        `\n${request.slot} / ${request.purpose}`
      );

      console.log(
        `Body bytes        ${request.bodyBytes}`
      );

      console.log(
        `Body SHA-256      ${request.bodySha256}`
      );

      console.log(request.bodyUtf8);
    }

    console.log(
      `\nApproval expires  ${preview.approvalExpiresAtIso}`
    );

    console.log(
      `Approval          --approve=${preview.approvalSha256}`
    );
  }

  if (result.externalStatus) {
    console.log(
      `External status   ${result.externalStatus}`
    );

    console.log(
      `Participation     ${
        result.modelParticipation ?? "NONE"
      }`
    );
  }

  if (result.modelIdentities) {
    console.log(
      JSON.stringify(
        result.modelIdentities,
        null,
        2
      )
    );
  }

  if (result.externalError) {
    console.error(
      String(result.externalError)
    );
  }

  if (result.error) {
    console.error(String(result.error));
  }
}

export async function runStudioProductCli(
  argv: readonly string[]
): Promise<number> {
  const {
    runStudioCli,
  } = await import(
    "../../../scripts/studio/run.ts"
  );

  return runStudioCli(argv);
}

export function productHelp(): string {
  return [
    "VeriBoard — Engineering CLI",
    "",
    "studio [--port 0] [--bin path] [--work-dir directory]",
    "       [--idle-timeout-ms 1800000] [--no-open] [--json]",
    "studio --help",
    "",
    "Studio 仅监听 127.0.0.1，默认自动打开一次性安全引导链接。",
    "",
    "mcp [--project alias absolute-path] [--pack alias absolute-path]",
    "    [--bin absolute-path] [--work-dir absolute-path]",
    "    [--allow-apply]",
    "",
    "MCP 使用 stdio，默认仅允许检查与预演。",
    "工程及制造包别名须在启动时登记。",
    "实际 ECO 需要宿主允许、一次性预演凭据及匹配计划。",
    "",
    "mcp-config [--host generic|claude-code|cursor|antigravity|codex]",
    "           [--project alias absolute-path]",
    "           [--pack alias absolute-path]",
    "           [--bin absolute-path] [--work-dir absolute-path]",
    "           [--allow-apply]",
    "",
    "导出本机 MCP 配置片段，默认只读。",
    "自动解析当前 Node 和仓库入口，不修改宿主配置文件。",
    "生成结果包含本机实际路径，请勿提交至公开仓库。",
    "",
    "doctor [--bin path] [--json]",
    "",
    "audit --project path [--out dir] [--llm off|replay|live]",
    "verify --project path [--out dir]",
    "",
    "create --spec text [--dry-run] [--llm off|replay|live]",
    "",
    "repair --project path [--dry-run] [--select opId,...]",
    "repair --project path --apply --plan-sha256 hash",
    "",
    "migrate --project path [--envelope file.json]",
    "        [--batch N] [--out-of-stock Cxxxx,...]",
    "        [--select opId,...] [--dry-run]",
    "        [--apply --plan-sha256 hash]",
    "",
    "smt-review --project path [--bin path] [--out dir]",
    "smt-review --manufacturing-dir dir [--dnp J1,...]",
    "smt-review --project path --manufacturing-dir dir",
    "           [--dnp J1,...] [--json]",
    "",
    "贴装审查不调用模型，不发起工程修改。",
    "仅制造包模式保留 PCB 三方物理证据缺口。",
    "DNP 必须由工程师明确提供，SMD=No 不自动解释为不贴。",
    "SMT 专项通过仍须复核生产稿、贴装预览与首件方向。",
    "",
    "bench B01|B02|B03|all [--llm off|replay|live]",
    "",
    "repair/migrate 默认只预演，apply 仅写隔离副本。",
    "修改请求先核验工程支持域，超域工程拒绝自动写入。",
    "迁移进入实际规划前必须提供与源工程绑定的电气负载约束。",
    "多页工程可能采用确定性元件抽样，原生 DRC 按原理图报告。",
    "缺失 PCB 或未完成的检查保持 UNMEASURED，禁止解释为零。",
    "迁移报价采用受控目录快照，不代表实时采购报价。",
    "",
    "外部模型仅支持 create、audit，默认仅预览。",
    "--external-provider openai|deepseek|dashscope|gemini|ollama|vllm|custom",
    "--external-model <model-id>",
    "--external-endpoint <https-base-url>",
    "--external-key-env <environment-variable-name>",
    "--allow-loopback             显式允许本机回环服务",
    "--external-provider-b <provider>",
    "--external-model-b <model-id>",
    "--external-endpoint-b <base-url>",
    "--external-key-b-env <environment-variable-name>",
    "--external-report <engineering-report.json>",
    "--external-preview",
    "--approve <approval-sha256>",
    "",
    "禁止直接传递 API Key。审批绑定任务、模型、请求正文及执行方式。",
    "外部 audit 需要先完成一次 --llm=off 本地体检。",
  ].join("\n");
}

export async function runProductCli(
  argv: string[]
): Promise<number> {
  const json = argv.includes("--json");

  if (argv[0] === "smt-review") {
    return runSmtCli(argv);
  }

  if (argv[0] === "studio") {
    return runStudioProductCli(
      argv.slice(1)
    );
  }

  try {
    const flags = parseProductArgs(argv);

    const result = await dispatchProduct(flags);

    printProductResult(result, flags.json);

    return result.exitCode;
  } catch (error) {
    const first = argv[0];

    const known = commands.has(first ?? "");

    const externalRequest = argv.some(
      (arg) =>
        /^--(?:external-|api[-_]?key|authorization|bearer|token|approve|allow-loopback)/
          .test(arg)
    );

    let message: string;

    if (error instanceof ExternalModelError) {
      message = error.code;
    } else if (externalRequest) {
      const raw = error instanceof Error
        ? error.message
        : "";

      message = /^[A-Z][A-Z0-9_]{2,95}$/.test(raw)
        ? raw
        : "INVALID_EXTERNAL_REQUEST";
    } else {
      message = error instanceof Error
        ? error.message
        : String(error);
    }

    const result = engineeringResult(
      known
        ? first as EngineeringCommand
        : "doctor",

      "INVALID_REQUEST",

      {
        requestedCommand: known
          ? first
          : null,

        error: message,

        ...(externalRequest
          ? {
              applied: false,

              modelCalls: 0,

              hardwareRelease: "HOLD",
            }
          : {}),
      }
    );

    printProductResult(result, json);

    return result.exitCode;
  }
}

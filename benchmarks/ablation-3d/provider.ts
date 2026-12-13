import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { mkdtempSync, realpathSync, lstatSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { createHash } from "node:crypto";
import {
  assertNoPrivatePaths,
  computeRequestHash,
  type LlmProviderInvoker,
  type LlmRequest,
} from "../../packages/llm-gateway/src/index.ts";
import {
  assertTelemetryRow,
  assertTimingAudit,
  assertCliOutcome,
  singleClaudeCli,
  readClaudeOutput,
  assertClaudeOutput,
  type TimingAudit,
  type CliTiming,
  type ClaudeCliEvidence,
  type ClaudeOutputEvidence,
} from "../../packages/eco-engine/src/measurement-3d.ts";
import {
  TRANSPORT_POLICY,
  emptyTelemetry,
  acceptTelemetry,
  assertNoExecution,
  classifyClaudeFailure,
  claudeFailureDiagnostic,
  publicErrorCode,
  ClaudeResultError,
  BeforeGenerationError,
  boundedTransport,
  validateRetries,
  eventError,
  safeTag,
  decodeCodexTurn,
  decodeClaudeContinuation,
  isObject,
  watchCli,
  monotonicMs,
  type TelemetryCounts,
  type RetryEvidence,
} from "./transport-v3.ts";

export type { TelemetryCounts } from "./transport-v3.ts";

export const A = "gpt-6.3-astra", B = "claude-opus-5-5";
export const digest = (b: string | Uint8Array) => createHash("sha256").update(b).digest("hex");
export function clean(s: string) {
  assertNoPrivatePaths(s, "3D");
  assertNoPrivatePaths(s.replaceAll("\\\\", "\\"), "3D");
  assert(
    !/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[A-Za-z0-9_-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._~-]{16,})/i.test(s),
    "SECRET_DETECTED"
  );
}

export const TIMEOUT_MS =
  TRANSPORT_POLICY.timeoutMs;

export const GATEWAY_TIMEOUT_MS =
  TRANSPORT_POLICY.gatewayTimeoutMs;

export const EFFORT = Object.freeze({
  codex: "ultra",
  claude: "max",
} as const);

export type Audit = TimingAudit & {
  hash: string;
  responseSha256: string;

  model: string;
  identity: string;

  reasoningEffort: "ultra" | "max";

  effortSource:
    "explicit_cli_argument_not_echoed";

  argvSha256: string;

  exitCode: 0 | 1;
  toolEvents: number;

  cli: ClaudeCliEvidence | null;
  claudeOutput: ClaudeOutputEvidence | null;

  usage: Record<string, number>;

  telemetry: TelemetryCounts;

  finish:
    | "turn_completed"
    | "end_turn"
    | "max_tokens";

  transportRetries: number;
  retries: RetryEvidence[];
};

export function invocation(q: LlmRequest) {
  const p = q.providerId;

  assert(p === "codex" || p === "claude", "MODEL_POLICY");

  const model = p === "codex" ? A : B;
  const effort = EFFORT[p];

  assert.equal(q.model, model, "MODEL_POLICY");

  assert.deepEqual(
    q.params,
    { reasoningEffort: effort },
    "MODEL_POLICY"
  );

  // CLI 参数只从固定策略产生，禁止拼接模型输出或用户输入。
  const argv = p === "codex"
    ? [
        "codex",
        "exec",
        "--json",
        "--ephemeral",
        "--skip-git-repo-check",
        ...TRANSPORT_POLICY.codexDisabledFeatures.flatMap(
          name => ["--disable", name]
        ),
        "-s",
        "read-only",
        "-c",
        "approval_policy=never",
        "-c",
        "model_reasoning_effort=ultra",
        "-m",
        A,
        "-",
      ]
    : [
        "claude",
        "-p",
        "--no-session-persistence",
        "--tools",
        "",
        "--effort",
        "max",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--model",
        B,
      ];

  return {
    provider: p,
    model,
    effort,
    argv,
    argvSha256: digest(JSON.stringify(argv)),
  };
}

export function decodeEvents(
  p: "codex" | "claude",
  exit: number | null,
  stdout: string
) {
  const telemetry = emptyTelemetry();

  if (!stdout.trim() && exit !== 0) {
    throw Error("CLI_NONZERO_EXIT");
  }

  const ev = stdout.split(/\r?\n/)
    .filter(s => s.trim())
    .map(s => {
      try {
        return JSON.parse(s);
      } catch {
        throw Error("INVALID_JSONL");
      }
    });

  assert(
    ev.length > 0 &&
    ev.every(x =>
      x &&
      typeof x === "object" &&
      !Array.isArray(x) &&
      typeof x.type === "string"
    ),
    "INVALID_EVENT"
  );

  const last = ev.at(-1);

  let text: string;
  let usage: Record<string, number>;
  let finish: Audit["finish"];
  let cli: ClaudeCliEvidence | null = null;

  let exitCode: 0 | 1 = 0;

  if (p === "codex") {
    const decoded = decodeCodexTurn(ev, exit, telemetry);

    text = decoded.text;
    usage = decoded.usage;
    finish = "turn_completed";
  } else if (
    last.type === "result" &&
    Number.isSafeInteger(last.num_turns) &&
    last.num_turns > 1
  ) {
    const decoded = decodeClaudeContinuation(
      ev,
      exit,
      B
    );

    text = decoded.rawText;
    usage = decoded.usage;

    Object.assign(
      telemetry,
      decoded.telemetry
    );

    finish = decoded.finish;

    cli = decoded.cli;
    exitCode = decoded.exitCode;
  } else {
    // 单轮成功及 v7 已登记的单轮传输恢复。
    assert.equal(last.type, "result", "CLAUDE_RESULT_MISSING");

    assert.equal(
      ev.filter(x => x.type === "result").length,
      1,
      "CLAUDE_RESULT_COUNT"
    );

    if (last.is_error === true) {
      const retry = classifyClaudeFailure(
        ev,
        exit,
        B
      );

      if (retry) throw retry;

      throw new ClaudeResultError(
        ev,
        exit
      );
    }

    assert.equal(last.is_error, false, "CLAUDE_RESULT_ERROR_FLAG");
    assert.equal(exit, 0, "CLI_NONZERO_EXIT");

    assert.equal(
      last.subtype,
      "success",
      "CLAUDE_RESULT_SUBTYPE"
    );

    if (last.num_turns !== 1) {
      const n =
        Number.isSafeInteger(last.num_turns) &&
        last.num_turns >= 0 &&
        last.num_turns <= 9999
          ? String(last.num_turns)
          : "INVALID";

      throw Error("CLAUDE_RESULT_TURNS_" + n);
    }

    if (
      last.stop_reason !== "end_turn" &&
      last.stop_reason !== "max_tokens"
    ) {
      throw Error(
        "CLAUDE_RESULT_STOP_" + safeTag(last.stop_reason)
      );
    }

    finish = last.stop_reason;

    assert(
      Array.isArray(last.permission_denials) &&
      last.permission_denials.length === 0,
      "CLAUDE_PERMISSION_DENIAL"
    );

    assert.equal(
      last.subagent_stats?.spawned ?? 0,
      0,
      "CLAUDE_SUBAGENT"
    );

    assert.equal(
      last.safety_stops ?? 0,
      0,
      "CLAUDE_SAFETY_STOP"
    );

    assert.deepEqual(
      Object.keys(last.modelUsage ?? {}),
      [B],
      "CLAUDE_MODEL"
    );

    const m = last.modelUsage[B];
    const u = last.usage;

    assert(m && m.canonicalModel === B, "CLAUDE_MODEL");
    assert(u, "CLAUDE_USAGE");

    assert(
      Object.values(u.server_tool_use ?? {}).every(n => n === 0) &&
      (m.webSearchRequests ?? 0) === 0,
      "CLAUDE_SERVER_TOOL"
    );

    const initializers = ev.filter(x =>
      x.type === "system" &&
      x.subtype === "init"
    );

    assert.equal(
      initializers.length,
      1,
      "CLAUDE_INIT_COUNT"
    );

    const h = initializers[0];

    assert.equal(h.model, B, "CLAUDE_MODEL_INIT");

    assert(
      Array.isArray(h.tools) &&
      h.tools.length === 0 &&
      Array.isArray(h.mcp_servers) &&
      h.mcp_servers.length === 0,
      "CLAUDE_CONFIGURATION"
    );

    assert(
      typeof h.session_id === "string" &&
      h.session_id.length > 0 &&
      ev.every(x => x.session_id === h.session_id),
      "CLAUDE_SESSION"
    );

    const chunks: string[] = [];
    let initialized = false;
    let assistantCount = 0;
    let singleMessageId: string | undefined;

    for (let i = 0; i < ev.length; i++) {
      const a = ev[i]!;

      // 全流结构化工具检查，覆盖 init、assistant、result 和遥测。
      assertNoExecution(a);

      if (a === h) {
        initialized = true;
        continue;
      }

      if (a === last) continue;

      if (acceptTelemetry(a, telemetry)) continue;

      if (a.type !== "assistant") {
        throw eventError(a, i);
      }

      assert(initialized, "CLAUDE_ASSISTANT_BEFORE_INIT");

      assert(
        a.is_api_error_message !== true,
        "CLAUDE_SYNTHETIC_ERROR"
      );

      assert.equal(
        a.message?.model,
        B,
        "CLAUDE_MODEL_ASSISTANT"
      );

      if (
        isObject(a.message) &&
        Object.hasOwn(a.message, "id")
      ) {
        const id = a.message.id;

        assert(
          typeof id === "string" &&
          id.trim().length > 0,
          "CLAUDE_SINGLE_MESSAGE_ID"
        );

        if (singleMessageId === undefined) {
          singleMessageId = id;
        } else {
          assert.equal(
            id,
            singleMessageId,
            "CLAUDE_SINGLE_MULTIPLE_IDS"
          );
        }
      }

      assert(
        a.parent_tool_use_id == null,
        "CLAUDE_TOOL_REFERENCE"
      );

      assert(
        Array.isArray(a.message.content),
        "CLAUDE_CONTENT_SCHEMA"
      );

      // 空分片允许存在。最终文本要求由 stop_reason 决定。
      assistantCount++;

      for (const c of a.message.content) {
        assert(
          c && typeof c === "object",
          "CLAUDE_CONTENT_BLOCK"
        );

        if (
          c.type === "thinking" ||
          c.type === "redacted_thinking"
        ) {
          continue;
        }

        if (c.type !== "text") {
          throw Error(
            "CLAUDE_TOOL_OR_BLOCK_" + safeTag(c.type)
          );
        }

        assert.equal(
          typeof c.text,
          "string",
          "CLAUDE_TEXT_TYPE"
        );

        chunks.push(c.text);
      }
    }

    assert(
      assistantCount > 0,
      "CLAUDE_ASSISTANT_MISSING"
    );

    if (chunks.length === 0) {
      // 仅允许单轮输出上限截断。
      // 正常结束的回答仍须具有真实文本块。
      assert.equal(
        finish,
        "max_tokens",
        "CLAUDE_FINAL_TEXT_MISSING"
      );

      // 不允许 result 凭空携带 assistant 流未出现的文本。
      assert(
        last.result === "" ||
        last.result === null ||
        last.result === undefined,
        "CLAUDE_UNBOUND_TRUNCATION_TEXT"
      );

      text = "";

      telemetry.zeroTextTruncations = 1;
    } else {
      assert(
        typeof last.result === "string",
        "CLAUDE_TEXT_TYPE"
      );

      text = last.result;

      assert(
        chunks.join("").trim() === text.trim(),
        "CLAUDE_TEXT_MISMATCH"
      );
    }

    if (u.output_tokens_details?.thinking_tokens !== undefined) {
      assert.equal(
        u.output_tokens_details.thinking_tokens,
        m.thinkingTokens,
        "CLAUDE_THINKING_USAGE_MISMATCH"
      );
    }

    usage = {
      input: u.input_tokens,
      output: u.output_tokens,
      cacheRead: u.cache_read_input_tokens,
      cacheWrite: u.cache_creation_input_tokens,
      reasoning: m.thinkingTokens,
    };

    cli = singleClaudeCli(
      finish === "max_tokens"
        ? "max_tokens"
        : "end_turn",

      text,

      chunks.length
    );
  }

  assert(
    typeof text === "string" &&
    Object.values(usage).every(n =>
      Number.isSafeInteger(n) && n >= 0
    ),
    "INVALID_USAGE"
  );

  clean(text);

  // 此时模型身份、终态、会话、权限、
  // 工具活动和五项主用量字段都已通过验证。
  //
  // 单轮与多轮路径使用同一套双轨校验。
  const claudeOutput =
    p === "claude"
      ? readClaudeOutput(
          usage.output,

          last.modelUsage[B].outputTokens
        )
      : null;

  assertClaudeOutput(
    p,
    usage.output,
    claudeOutput
  );

  const decoded = {
    rawText: text,

    usage,
    telemetry,

    finish,
    cli,
    exitCode,

    claudeOutput,

    actualModel: p === "codex" ? A : B,

    identity: p === "codex"
      ? "explicit_cli_model_not_echoed"
      : "init_assistant_modelUsage",
  };

  assertCliOutcome(
    p,
    text,
    decoded
  );

  return decoded;
}

export function verifyExecution(
  q: LlmRequest,
  rawText: string,
  audit: Audit
): void {
  const cfg = invocation(q);

  assert(
    audit.hash === computeRequestHash(q) &&
    audit.responseSha256 === digest(rawText) &&
    audit.model === cfg.model &&
    audit.reasoningEffort === cfg.effort &&
    audit.effortSource === "explicit_cli_argument_not_echoed" &&
    audit.argvSha256 === cfg.argvSha256 &&
    audit.timeoutMs === TIMEOUT_MS &&
    audit.toolEvents === 0 &&
    audit.identity === (
      cfg.provider === "codex"
        ? "explicit_cli_model_not_echoed"
        : "init_assistant_modelUsage"
    ),
    "AUDIT_BINDING"
  );

  assertCliOutcome(
    cfg.provider,
    rawText,
    audit
  );

  assertClaudeOutput(
    cfg.provider,

    audit.usage?.output,

    audit.claudeOutput
  );

  assertTimingAudit(
    cfg.provider,
    audit
  );

  assert.deepEqual(
    Object.keys(audit.usage).sort(),
    ["cacheRead", "cacheWrite", "input", "output", "reasoning"],
    "USAGE_FIELDS"
  );

  assert(
    Object.values(audit.usage).every(n =>
      Number.isSafeInteger(n) && n >= 0
    ),
    "USAGE_VALUES"
  );

  const t = audit.telemetry;

  assertTelemetryRow(
    cfg.provider,
    t,
    audit.finish,
    audit.responseSha256
  );

  if (t.zeroTextTruncations === 1) {
    assert.equal(
      rawText,
      "",
      "CLAUDE_ZERO_TEXT_RESPONSE"
    );

    assert(
      cfg.provider === "claude" &&
      audit.finish === "max_tokens",
      "CLAUDE_ZERO_TEXT_FINISH"
    );
  }

  validateRetries(audit.retries, cfg.provider);

  assert.equal(
    audit.transportRetries,
    audit.retries.length,
    "TRANSPORT_RETRY_BINDING"
  );

  if (cfg.provider === "codex") {
    assert(
      t.thinking === 0 &&
      t.rateLimit === 0,
      "CODEX_UNEXPECTED_CLAUDE_TELEMETRY"
    );

    assert(
      Number.isSafeInteger(t.apiRetry) &&
      t.apiRetry >= 0 &&
      Number.isSafeInteger(t.otherSystem) &&
      t.otherSystem >= 0,
      "CODEX_TELEMETRY_INVALID"
    );

    assert.equal(
      audit.finish,
      "turn_completed",
      "CODEX_FINISH"
    );
  } else {
    assert(
      audit.finish === "end_turn" ||
      audit.finish === "max_tokens",
      "CLAUDE_FINISH"
    );

    if (audit.finish === "max_tokens") {
      assert(
        /^vb3d-[FRS]0[1-8]-E-blind$/.test(q.purpose),
        "CLAUDE_TRUNCATION_SCOPE"
      );
    }
  }
}

export function makeExecutionAudit(
  q: LlmRequest,

  decoded: ReturnType<typeof decodeEvents>,

  timing: CliTiming,

  retries: RetryEvidence[]
): Audit {
  const cfg = invocation(q);

  const audit: Audit = {
    hash: computeRequestHash(q),

    responseSha256: digest(decoded.rawText),

    model: decoded.actualModel,
    identity: decoded.identity,

    reasoningEffort: cfg.effort,

    effortSource:
      "explicit_cli_argument_not_echoed",

    argvSha256: cfg.argvSha256,

    timeoutMs: TIMEOUT_MS,

    idleTimeoutMs:
      TRANSPORT_POLICY.idleTimeoutMs[cfg.provider],

    gatewayTimeoutMs:
      GATEWAY_TIMEOUT_MS,

    timing,

    // 保留实际进程退出状态。
    exitCode: decoded.exitCode,

    toolEvents: 0,

    cli: decoded.cli,

    claudeOutput:
      decoded.claudeOutput,

    usage: decoded.usage,

    telemetry: decoded.telemetry,

    finish: decoded.finish,

    transportRetries: retries.length,

    retries,
  };

  verifyExecution(
    q,
    decoded.rawText,
    audit
  );

  return audit;
}

interface Collected {
  exit: number | null;
  stdout: string;
  timing: CliTiming;
}

/**
 * 进程树关闭状态无法确认时，不递归删除工作目录。
 */
class CliCloseUnconfirmedError extends Error {
  constructor(cause: Error) {
    super("CLI_CLOSE_UNCONFIRMED", { cause });
    this.name = "CliCloseUnconfirmedError";
  }
}

function collect(
  argv: string[],
  input: string,
  cwd: string,
  idleMs: number,
  onFatal: (error: Error) => void
): Promise<Collected> {
  return new Promise((ok, fail) => {
    const win = process.platform === "win32";

    const command = win
      ? "cmd.exe"
      : argv[0]!;

    // argv 只能来源于 invocation() 的冻结常量。
    // 提示词始终通过 stdin 发送。
    const args = win
      ? [
          "/d",
          "/s",
          "/c",
          argv.map(x =>
            x === "" ? '""' : x
          ).join(" "),
        ]
      : argv.slice(1);

    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([k]) =>
          !/^VB3|^(PWD|INIT_CWD|OLDPWD)$/i.test(k)
      )
    );

    const c = spawn(command, args, {
      cwd,
      env,
      windowsHide: true,
      windowsVerbatimArguments: win,
      stdio: ["pipe", "pipe", "ignore"],
    });

    let spawned = false;
    let closed = false;
    let abandoned = false;

    let failure: Error | undefined;

    let drainTimer:
      | ReturnType<typeof setTimeout>
      | undefined;

    let size = 0;

    const chunks: Buffer[] = [];

    const watchdog = watchCli(
      TIMEOUT_MS,
      idleMs,
      error => abort(error)
    );

    function forceKill(): void {
      if (
        closed ||
        abandoned ||
        !c.pid ||
        c.exitCode !== null ||
        c.signalCode !== null
      ) {
        return;
      }

      try {
        c.kill("SIGKILL");
      } catch {
        // 最终由 close 或清理期限确定状态。
      }
    }

    function abort(reason: Error): void {
      if (failure || abandoned) return;

      failure = reason;

      watchdog.stop();

      // 明确未启动的瞬态错误沿用原有外层重试资格。
      if (reason instanceof BeforeGenerationError) {
        return;
      }

      // 必须在等待 taskkill / close 之前停止新请求。
      onFatal(reason);

      if (closed) return;

      drainTimer = setTimeout(() => {
        if (closed || abandoned) return;

        abandoned = true;

        c.stdin.destroy();
        c.stdout.destroy();

        c.unref();

        console.error(JSON.stringify({
          event: "CLI_CLEANUP_FAILURE",
          code: "CLI_CLOSE_UNCONFIRMED",
        }));

        fail(new CliCloseUnconfirmedError(reason));
      }, TRANSPORT_POLICY.terminationGraceMs);

      if (
        win &&
        c.pid &&
        c.exitCode === null &&
        c.signalCode === null
      ) {
        // 异步终止进程树，避免阻塞其他 CLI 的 stdout 消费。
        try {
          execFile(
            "taskkill.exe",
            [
              "/PID",
              String(c.pid),
              "/T",
              "/F",
            ],
            {
              windowsHide: true,
              timeout: TRANSPORT_POLICY.killTimeoutMs,
            },
            error => {
              if (error) forceKill();
            }
          );
        } catch {
          forceKill();
        }
      } else {
        forceKill();
      }
    }

    c.once("spawn", () => {
      spawned = true;

      if (failure || abandoned) {
        forceKill();
        return;
      }

      // 只检查截止时间，不刷新静默时钟。
      if (!watchdog.stdout(0)) return;

      try {
        c.stdin.end(input, "utf8");
      } catch {
        abort(Error("CLI_STDIN"));
      }
    });

    c.on("error", (e: NodeJS.ErrnoException) => {
      if (failure || abandoned) return;

      if (
        !spawned &&
        !c.pid &&
        size === 0 &&
        ["EAGAIN", "EMFILE", "ENFILE"]
          .includes(e.code ?? "")
      ) {
        abort(new BeforeGenerationError(
          "SPAWN_RESOURCE_UNAVAILABLE"
        ));

        // 没有创建子进程，不存在待终止的模型调用。
        fail(failure);

        return;
      }

      abort(Error("CLI_SPAWN"));
    });

    c.stdin.on("error", () => {
      abort(Error("CLI_STDIN"));
    });

    c.stdout.on("error", () => {
      abort(Error("CLI_STDOUT"));
    });

    c.stdout.on("data", (b: Buffer) => {
      if (failure || closed || abandoned) return;

      try {
        if (!watchdog.stdout(b.length)) return;

        if (b.length === 0) return;

        size += b.length;

        if (size > TRANSPORT_POLICY.maxStdoutBytes) {
          abort(Error("CLI_OUTPUT_LIMIT"));
          return;
        }

        chunks.push(b);
      } catch {
        abort(Error("CLI_TIMING_FAILURE"));
      }
    });

    c.once("close", code => {
      if (abandoned) return;

      closed = true;

      if (drainTimer !== undefined) {
        clearTimeout(drainTimer);
      }

      let timing: CliTiming | undefined;

      try {
        timing = watchdog.finish();
      } catch {
        watchdog.stop();

        fail(Error("CLI_TIMING_FAILURE"));
        return;
      }

      // 超时原因先于被终止进程的退出码。
      if (failure) {
        fail(failure);
        return;
      }

      if (!timing) {
        fail(Error("CLI_TIMING_MISSING"));
        return;
      }

      try {
        const stdout = new TextDecoder(
          "utf-8",
          { fatal: true }
        ).decode(Buffer.concat(chunks));

        ok({
          exit: code,
          stdout,
          timing,
        });
      } catch {
        fail(Error("CLI_INVALID_UTF8"));
      }
    });
  });
}

export function strictProvider(
  receipt: (a: Audit) => void,

  cancelled: () => boolean = () => false,

  onFatal: (error: Error) => void = () => {}
): LlmProviderInvoker {
  return async (q, ms) => {
    const cfg = invocation(q);

    assert.equal(
      ms,
      GATEWAY_TIMEOUT_MS,
      "TIMEOUT_POLICY"
    );

    const idleMs =
      TRANSPORT_POLICY.idleTimeoutMs[cfg.provider];

    clean(q.prompt);

    const input = cfg.provider === "codex"
      ? q.prompt
      : JSON.stringify({
          type: "user",
          message: {
            role: "user",
            content: [
              {
                type: "text",
                text: q.prompt,
              },
            ],
          },
        }) + "\n";

    const root = realpathSync(tmpdir());
    const started = monotonicMs();
    const requestHash = computeRequestHash(q);

    const attempt = async () => {
      const cwd = mkdtempSync(
        join(root, "vb3d-")
      );

      let cleanupAllowed = true;

      try {
        const r = await collect(
          cfg.argv,
          input,
          cwd,
          idleMs,
          onFatal
        );

        try {
          const decoded = decodeEvents(
            cfg.provider,
            r.exit,
            r.stdout
          );

          return {
            ...decoded,
            timing: r.timing,
          };
        } catch (e) {
          if (e instanceof ClaudeResultError) {
            console.error(JSON.stringify({
              event: "CLAUDE_TERMINAL_FAILURE",

              provider: cfg.provider,

              requestHash,

              diagnostic: e.diagnostic,

              timing: r.timing,
            }));
          } else if (cfg.provider === "claude") {
            const code = publicErrorCode(e);

            if (
              code.startsWith("CLAUDE_OUTPUT_USAGE_") ||
              code === "CLAUDE_THINKING_USAGE_MISMATCH"
            ) {
              // 已经成功解析过 JSONL，只在错误路径重建
              // 纯数值诊断。禁止输出原始失败事件。
              try {
                const events = r.stdout
                  .split(/\r?\n/)
                  .filter(line => line.trim())
                  .map(line =>
                    JSON.parse(line) as Record<
                      string,
                      unknown
                    >
                  );

                const diagnostic =
                  claudeFailureDiagnostic(
                    events,
                    r.exit
                  );

                console.error(JSON.stringify({
                  event:
                    "CLAUDE_USAGE_ACCOUNTING_FAILURE",

                  provider: cfg.provider,

                  requestHash,
                  code,

                  outputAccounting:
                    diagnostic.outputAccounting,

                  usage:
                    diagnostic.usage,

                  internalApiRetries:
                    diagnostic.internalApiRetries,

                  timing:
                    r.timing,
                }));
              } catch {
                // 诊断生成异常不能覆盖原始失败原因。
              }
            }
          }

          throw e;
        }
      } catch (e) {
        if (e instanceof CliCloseUnconfirmedError) {
          cleanupAllowed = false;
        }

        throw e;
      } finally {
        if (cleanupAllowed) {
          assert(
            dirname(cwd) === root &&
            basename(cwd).startsWith("vb3d-") &&
            !lstatSync(cwd).isSymbolicLink() &&
            realpathSync(cwd) === cwd,
            "TEMP_OWNERSHIP"
          );

          rmSync(cwd, {
            recursive: true,
            force: false,
            maxRetries: 3,
          });
        }
      }
    };

    const {
      value: x,
      retries,
    } = await boundedTransport(
      attempt,

      cancelled,

      undefined,

      cfg.provider,

      notice => {
        // 每次符合恢复资格的失败均在下一次调用之前输出证据。
        console.error(JSON.stringify({
          event: "TRANSPORT_ATTEMPT_FAILURE",

          provider: cfg.provider,

          requestHash,

          ...notice,
        }));
      }
    );

    const audit = makeExecutionAudit(
      q,
      x,
      x.timing,
      retries
    );

    assert.equal(
      audit.hash,
      requestHash,
      "AUDIT_REQUEST_HASH"
    );

    // 已通过核验的多轮失效候选允许实际退出码为 1。
    // 不以 exitCode=0 覆盖真实进程状态。
    receipt(audit);

    return {
      rawText: x.rawText,
      actualModel: x.actualModel,
      latencyMs: monotonicMs() - started,
    };
  };
}

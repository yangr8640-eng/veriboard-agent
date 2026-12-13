import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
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

export const TIMEOUT_MS = 1_800_000;

export const EFFORT = Object.freeze({
  codex: "ultra",
  claude: "max",
} as const);

export interface TelemetryCounts {
  thinking: number;
  rateLimit: number;
  apiRetry: number;
}

export type Audit = {
  hash: string;
  responseSha256: string;
  model: string;
  identity: string;
  reasoningEffort: "ultra" | "max";
  effortSource: "explicit_cli_argument_not_echoed";
  argvSha256: string;
  timeoutMs: number;
  exitCode: number;
  toolEvents: number;
  usage: Record<string, number>;
  telemetry: TelemetryCounts;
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

function assertTelemetryOnly(value: unknown): void {
  if (value === null || typeof value !== "object") return;

  for (const [key, child] of Object.entries(value)) {
    const k = key.replace(/[_-]/g, "").toLowerCase();

    if (k === "parenttooluseid" && child == null) continue;

    assert(
      !/^(?:message|messages|content|result|item|tools|mcpservers|tooluse|toolresult|servertooluse|parenttooluseid|subagent)$/.test(k),
      "CLAUDE_TELEMETRY_PAYLOAD"
    );

    if (k === "type" || k === "subtype") {
      assert(
        !/tool[_-]?(?:use|result|call)|command_execution|file_change|web_search/i.test(
          String(child)
        ),
        "CLAUDE_TELEMETRY_TOOL"
      );
    }

    assertTelemetryOnly(child);
  }
}

function acceptTelemetry(
  event: Record<string, unknown>,
  counts: TelemetryCounts
): boolean {
  if (
    event.type === "system" &&
    event.subtype === "thinking_tokens"
  ) {
    assertTelemetryOnly(event);

    for (const k of ["estimated_tokens", "estimated_tokens_delta"]) {
      const v = event[k];

      assert(
        typeof v === "number" &&
        Number.isFinite(v) &&
        v >= 0,
        "CLAUDE_THINKING_COUNTER"
      );
    }

    counts.thinking++;
    return true;
  }

  if (event.type === "rate_limit_event" && event.subtype == null) {
    assertTelemetryOnly(event);
    counts.rateLimit++;
    return true;
  }

  if (event.type === "system" && event.subtype === "api_retry") {
    assertTelemetryOnly(event);
    counts.apiRetry++;
    return true;
  }

  return false;
}

export function decodeEvents(
  p: "codex" | "claude",
  exit: number | null,
  stdout: string
) {
  assert.equal(exit, 0, "CLI_EXIT");

  const telemetry: TelemetryCounts = {
    thinking: 0,
    rateLimit: 0,
    apiRetry: 0,
  };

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
    ev.length &&
    ev.every(x =>
      x &&
      typeof x === "object" &&
      typeof x.type === "string"
    ),
    "INVALID_EVENT"
  );

  const last = ev.at(-1);

  let text: string;
  let usage: Record<string, number>;

  if (p === "codex") {
    assert(
      ev.length >= 4 &&
      ev[0].type === "thread.started" &&
      ev[1].type === "turn.started" &&
      last.type === "turn.completed",
      "CODEX_LIFECYCLE"
    );

    const middle = ev.slice(2, -1);

    assert(
      middle.every(x =>
        ["item.started", "item.completed"].includes(x.type) &&
        ["reasoning", "agent_message"].includes(x.item?.type)
      ),
      "CODEX_TOOL_OR_ERROR"
    );

    const messages = middle.filter(x =>
      x.type === "item.completed" &&
      x.item.type === "agent_message"
    );

    assert.equal(messages.length, 1, "CODEX_FINAL_COUNT");

    text = messages[0].item.text;

    const u = last.usage;
    assert(u, "CODEX_USAGE");

    usage = {
      input: u.input_tokens,
      output: u.output_tokens,
      cacheRead: u.cached_input_tokens,
      cacheWrite: u.cache_write_input_tokens,
      reasoning: u.reasoning_output_tokens,
    };
  } else {
    const init = ev.findIndex(x =>
      x.type === "system" && x.subtype === "init"
    );

    assert(init >= 0 && init < ev.length - 2, "CLAUDE_INIT");

    const hooks = ev.slice(0, init);
    assert(hooks.length % 2 === 0, "CLAUDE_HOOK_COUNT");

    for (let i = 0; i < hooks.length; i += 2) {
      const a = hooks[i], b = hooks[i + 1];

      assert(
        a.type === "system" &&
        a.subtype === "hook_started" &&
        a.hook_event === "SessionStart" &&
        b.type === "system" &&
        b.subtype === "hook_response" &&
        b.hook_id === a.hook_id &&
        b.exit_code === 0 &&
        b.outcome === "success" &&
        ["", "{}"].includes(String(b.stdout ?? "").trim()) &&
        ["", "{}"].includes(String(b.output ?? "").trim()) &&
        !String(b.stderr ?? "").trim(),
        "CLAUDE_HOOK"
      );
    }

    const h = ev[init];

    assert(
      h.model === B &&
      Array.isArray(h.tools) &&
      !h.tools.length &&
      Array.isArray(h.mcp_servers) &&
      !h.mcp_servers.length,
      "CLAUDE_CONFIGURATION"
    );

    assert(
      typeof h.session_id === "string" &&
      h.session_id &&
      ev.every(x => x.session_id === h.session_id),
      "CLAUDE_SESSION"
    );

    const chunks: string[] = [];
    let assistantCount = 0;

    for (const a of ev.slice(init + 1, -1)) {
      if (acceptTelemetry(a, telemetry)) continue;

      assert(
        a.type === "assistant" &&
        a.message?.model === B &&
        Array.isArray(a.message.content) &&
        a.message.content.length > 0 &&
        a.parent_tool_use_id == null,
        "CLAUDE_ASSISTANT"
      );

      assistantCount++;

      for (const c of a.message.content) {
        assert(
          c !== null &&
          typeof c === "object" &&
          (c.type === "thinking" || c.type === "text"),
          "CLAUDE_TOOL"
        );

        if (c.type === "text") {
          assert.equal(typeof c.text, "string", "CLAUDE_TEXT_TYPE");
          chunks.push(c.text);
        }
      }
    }

    assert(
      assistantCount > 0 && chunks.length > 0,
      "CLAUDE_FINAL_TEXT_MISSING"
    );

    assert(
      last.type === "result" &&
      last.subtype === "success" &&
      last.is_error === false &&
      last.num_turns === 1 &&
      last.stop_reason === "end_turn" &&
      Array.isArray(last.permission_denials) &&
      !last.permission_denials.length &&
      (last.subagent_stats?.spawned ?? 0) === 0 &&
      (last.safety_stops ?? 0) === 0,
      "CLAUDE_RESULT"
    );

    assert.deepEqual(
      Object.keys(last.modelUsage ?? {}),
      [B],
      "CLAUDE_MODEL"
    );

    const m = last.modelUsage[B], u = last.usage;

    assert(
      u &&
      m.canonicalModel === B &&
      Object.values(u.server_tool_use ?? {}).every(n => n === 0) &&
      (m.webSearchRequests ?? 0) === 0,
      "CLAUDE_SERVER_TOOL"
    );

    text = last.result;

    assert(
      typeof text === "string" &&
      chunks.join("").trim() === text.trim(),
      "CLAUDE_TEXT_MISMATCH"
    );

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
  }

  assert(
    typeof text === "string" &&
    Object.values(usage).every(n =>
      Number.isSafeInteger(n) && n >= 0
    ),
    "INVALID_USAGE"
  );

  clean(text);

  return {
    rawText: text,
    usage,
    telemetry,
    actualModel: p === "codex" ? A : B,
    identity: p === "codex"
      ? "explicit_cli_model_not_echoed"
      : "init_assistant_modelUsage",
  };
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
    audit.exitCode === 0 &&
    audit.toolEvents === 0 &&
    audit.identity === (
      cfg.provider === "codex"
        ? "explicit_cli_model_not_echoed"
        : "init_assistant_modelUsage"
    ),
    "AUDIT_BINDING"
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

  assert(
    t &&
    Object.keys(t).sort().join(",") ===
      "apiRetry,rateLimit,thinking" &&
    Object.values(t).every(n =>
      Number.isSafeInteger(n) && n >= 0
    ),
    "V2_TELEMETRY_INVALID"
  );

  if (cfg.provider === "codex") {
    assert(
      Object.values(t).every(n => n === 0),
      "CODEX_UNEXPECTED_CLAUDE_TELEMETRY"
    );
  }
}

function collect(argv: string[], input: string, cwd: string, ms: number) {
  return new Promise<string>((ok, fail) => {
    const win = process.platform === "win32",
      cmd = win ? "cmd.exe" : argv[0]!,
      args = win ? ["/d", "/s", "/c", argv.map(x => x === "" ? '""' : x).join(" ")] : argv.slice(1);
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !/^VB3|^(PWD|INIT_CWD|OLDPWD)$/i.test(k))
    );
    const c = spawn(cmd, args, {
      cwd,
      env,
      windowsHide: true,
      windowsVerbatimArguments: win,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let error = "", size = 0;
    const chunks: Buffer[] = [];
    function abort(reason: string) {
      if (error) return;
      error = reason;
      if (win && c.pid && c.exitCode === null) {
        try {
          execFileSync("taskkill.exe", ["/PID", String(c.pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore",
            timeout: 10000,
          });
        } catch {
          c.kill();
        }
      } else c.kill();
    }
    const timer = setTimeout(() => abort("CLI_TIMEOUT"), ms);
    c.on("error", () => { error = "CLI_SPAWN"; });
    c.stdin.on("error", () => abort("CLI_STDIN"));
    c.stdout.on("error", () => abort("CLI_STDOUT"));
    c.stdout.on("data", (b: Buffer) => {
      size += b.length;
      if (size > 16 * 1024 * 1024) abort("CLI_OUTPUT_LIMIT");
      else chunks.push(b);
    });
    c.on("close", code => {
      clearTimeout(timer);
      if (error || code !== 0) return fail(Error(error || "CLI_NONZERO_EXIT"));
      try {
        ok(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
      } catch {
        fail(Error("CLI_INVALID_UTF8"));
      }
    });
    c.stdin.end(input, "utf8");
  });
}

export function strictProvider(
  receipt: (a: Audit) => void
): LlmProviderInvoker {
  return async (q, ms) => {
    const cfg = invocation(q);

    assert.equal(ms, TIMEOUT_MS, "TIMEOUT_POLICY");
    clean(q.prompt);

    const input = cfg.provider === "codex"
      ? q.prompt
      : JSON.stringify({
          type: "user",
          message: {
            role: "user",
            content: [{ type: "text", text: q.prompt }],
          },
        }) + "\n";

    const root = realpathSync(tmpdir());
    const cwd = mkdtempSync(join(root, "vb3d-"));
    const started = Date.now();

    try {
      const stdout = await collect(cfg.argv, input, cwd, ms);
      const x = decodeEvents(cfg.provider, 0, stdout);

      const audit: Audit = {
        hash: computeRequestHash(q),
        responseSha256: digest(x.rawText),
        model: x.actualModel,
        identity: x.identity,
        reasoningEffort: cfg.effort,
        effortSource: "explicit_cli_argument_not_echoed",
        argvSha256: cfg.argvSha256,
        timeoutMs: ms,
        exitCode: 0,
        toolEvents: 0,
        usage: x.usage,
        telemetry: x.telemetry,
      };

      verifyExecution(q, x.rawText, audit);
      receipt(audit);

      return {
        rawText: x.rawText,
        actualModel: x.actualModel,
        latencyMs: Date.now() - started,
      };
    } finally {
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
  };
}

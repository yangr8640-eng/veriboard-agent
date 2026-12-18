import assert from "node:assert/strict";

import {
  spawn,
  execFile,
} from "node:child_process";

import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  lstatSync,
  realpathSync,
  rmSync,
} from "node:fs";

import {
  dirname,
  basename,
  join,
  delimiter,
  isAbsolute,
} from "node:path";

import {
  tmpdir,
} from "node:os";

import {
  invocation,
} from "../../benchmarks/ablation-3d/provider.ts";

import {
  watchCli,
} from "../../benchmarks/ablation-3d/transport-v3.ts";

import {
  POLICY,
  sha,
  publicText,
  grokArgv,
  codexRequest,
  type Job,
  type Provider,
} from "./core.ts";

import {
  decodeCodex,
  decodeGrok,
  type Receipt,
  type Wire,
} from "./provider.ts";

export class InDoubt extends Error {
  constructor() {
    super("P04A_IN_DOUBT");
    this.name = "InDoubt";
  }
}

export class Quarantined extends Error {
  readonly diagnostic: string;

  constructor(diagnostic: string) {
    super("P04A_QUARANTINED");

    this.name = "Quarantined";

    this.diagnostic =
      /^[A-Z][A-Z0-9_]{2,100}$/.test(diagnostic)
        ? diagnostic
        : "P04A_INVALID_TERMINAL";
  }
}

export interface Launcher {
  path: string;
  sha256: string;
}

export interface Prepared {
  invoke(session: string | null): Promise<Receipt>;

  /**
   * 已启动请求仅在 SEALED 成功提交后允许清理。
   * 未启动的本地准备目录允许正常释放。
   */
  close(sealed: boolean): void;
}

export function cleanupAllowed(
  removable: boolean,
  invoked: boolean,
  sealed: boolean
): boolean {
  return removable &&
    (!invoked || sealed === true);
}

export function launcher(
  provider: Provider
): Launcher {
  assert.equal(
    process.platform,
    "win32",
    "P04A_LIVE_WINDOWS_REQUIRED"
  );

  const names = provider === "grok"
    ? ["grok.exe"]
    : ["codex.exe", "codex.cmd"];

  for (const item of (process.env.PATH ?? "")
    .split(delimiter)
  ) {
    const dir = item.trim().replace(/^"|"$/g, "");

    if (!isAbsolute(dir)) continue;

    for (const name of names) {
      const file = join(dir, name);

      const stat = lstatSync(file, {
        throwIfNoEntry: false,
      });

      if (!stat?.isFile()) continue;

      const path = realpathSync(file);

      assert(
        !/["\r\n%!\^&|<>]/.test(path),
        "P04A_LAUNCHER_PATH"
      );

      return {
        path,
        sha256: sha(readFileSync(path)),
      };
    }
  }

  throw Error("P04A_LAUNCHER_MISSING");
}

export function environment(
  provider: Provider,

  source: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const common = new Set([
    "PATH",
    "PATHEXT",

    "SYSTEMROOT",
    "WINDIR",
    "SYSTEMDRIVE",
    "COMSPEC",

    "TEMP",
    "TMP",

    "USERPROFILE",
    "USERNAME",
    "USERDOMAIN",

    "HOMEDRIVE",
    "HOMEPATH",
    "HOME",

    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",

    "PROGRAMFILES",
    "PROGRAMFILES(X86)",
    "PROGRAMW6432",

    "COMMONPROGRAMFILES",
    "COMMONPROGRAMFILES(X86)",

    "PROCESSOR_ARCHITECTURE",
    "NUMBER_OF_PROCESSORS",

    "LANG",
    "LC_ALL",
    "TZ",

    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",

    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
  ]);

  const result: NodeJS.ProcessEnv = {};

  const seen = new Set<string>();

  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;

    const k = name.toUpperCase();

    if (
      !common.has(k) &&
      !(provider === "codex" && k === "CODEX_HOME")
    ) {
      continue;
    }

    assert(
      !seen.has(k),

      "P04A_ENVIRONMENT_CASE_COLLISION"
    );

    seen.add(k);

    result[name] = value;
  }

  return result;
}

export type CloseDisposition =
  | "SUCCESS"
  | "NONZERO"
  | "UNCERTAIN";

export function observeCliClose(
  exit: number | null,

  signal: NodeJS.Signals | null,

  retain: () => void
): CloseDisposition {
  if (signal !== null || exit === null) {
    retain();

    return "UNCERTAIN";
  }

  if (exit !== 0) {
    retain();

    return "NONZERO";
  }

  return "SUCCESS";
}

function collect(
  job: Job,
  binary: Launcher,
  args: string[],
  input: string,
  cwd: string,
  unconfirmed: () => void
): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const cmdShim =
      binary.path.toLowerCase().endsWith(".cmd");

    if (cmdShim) {
      assert.equal(job.slot.provider, "codex");

      assert(
        args.every(a => /^[A-Za-z0-9_.=-]+$/.test(a)),
        "P04A_UNSAFE_CODEX_ARGV"
      );
    }

    const executable = cmdShim
      ? join(
          process.env.SystemRoot!,
          "System32",
          "cmd.exe"
        )
      : binary.path;

    const argv = cmdShim
      ? [
          "/d",
          "/s",
          "/c",
          `""${binary.path}" ${args.join(" ")}"`,
        ]
      : args;

    const child = spawn(executable, argv, {
      cwd,
      env: environment(job.slot.provider),

      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: cmdShim,

      stdio: ["pipe", "pipe", "ignore"],
    });

    let closed = false;
    let failed = false;
    let settled = false;

    let total = 0;

    const chunks: Buffer[] = [];

    let drain:
      | ReturnType<typeof setTimeout>
      | undefined;

    const watchdog = watchCli(
      POLICY.timeoutMs,

      POLICY.idleTimeoutMs[job.slot.provider],

      () => abort()
    );

    function finishFailure(): void {
      if (settled) return;

      settled = true;
      watchdog.stop();

      reject(new InDoubt());
    }

    function killDirect(): void {
      if (
        !closed &&
        child.pid &&
        child.exitCode === null &&
        child.signalCode === null
      ) {
        try {
          child.kill("SIGKILL");
        } catch {
          // 由 close 或清理截止时间裁定。
        }
      }
    }

    function abort(): void {
      if (failed || settled) return;

      failed = true;

      watchdog.stop();

      // 异常终止后即进入工作目录保留状态。
      // 父进程 close 不能独立证明 Windows 子进程树已结束。
      if (child.pid !== undefined) {
        unconfirmed();
      }

      if (closed) {
        finishFailure();
        return;
      }

      drain = setTimeout(() => {
        if (closed || settled) return;

        unconfirmed();

        child.stdin.destroy();
        child.stdout.destroy();
        child.unref();

        finishFailure();
      }, POLICY.terminationGraceMs);

      if (
        child.pid &&
        child.exitCode === null &&
        child.signalCode === null
      ) {
        try {
          execFile(
            join(
              process.env.SystemRoot!,
              "System32",
              "taskkill.exe"
            ),

            [
              "/PID",
              String(child.pid),
              "/T",
              "/F",
            ],

            {
              timeout: POLICY.killTimeoutMs,
              windowsHide: true,
            },

            error => {
              if (error) killDirect();
            }
          );
        } catch {
          killDirect();
        }
      }
    }

    child.once("spawn", () => {
      if (failed || settled) {
        killDirect();
        return;
      }

      if (!watchdog.stdout(0)) return;

      try {
        child.stdin.end(input, "utf8");
      } catch {
        abort();
      }
    });

    child.on("error", abort);

    child.stdin.on("error", abort);
    child.stdout.on("error", abort);

    child.stdout.on("data", (chunk: Buffer) => {
      if (failed || settled || closed) return;

      try {
        if (!watchdog.stdout(chunk.length)) return;

        if (chunk.length === 0) return;

        total += chunk.length;

        if (total > POLICY.maxStdoutBytes) {
          abort();
          return;
        }

        chunks.push(chunk);
      } catch {
        abort();
      }
    });

    child.once("close", (exit, signal) => {
      closed = true;

      const disposition = observeCliClose(
        exit,
        signal,
        unconfirmed
      );

      if (disposition === "UNCERTAIN") {
        failed = true;
      }

      if (drain !== undefined) {
        clearTimeout(drain);
      }

      if (settled) return;

      if (failed) {
        finishFailure();
        return;
      }

      try {
        const timing = watchdog.finish();

        if (!timing || total === 0) {
          unconfirmed();

          finishFailure();

          return;
        }

        const stdout = new TextDecoder(
          "utf-8",
          { fatal: true }
        ).decode(Buffer.concat(chunks));

        settled = true;

        // 非零退出仍传递真实退出码，
        // 由 Provider 严格检查终态并隔离。
        resolve({
          stdout,
          exit,
          timing,
        });
      } catch {
        unconfirmed();

        finishFailure();
      }
    });
  });
}

export function prepareLive(
  job: Job,
  expectedLauncherSha256: string
): Prepared {
  publicText(job.prompt);

  const binary = launcher(job.slot.provider);

  assert.equal(
    binary.sha256,
    expectedLauncherSha256,
    "P04A_LAUNCHER_DRIFT"
  );

  const temp = realpathSync(tmpdir());

  const root = mkdtempSync(
    join(temp, "vb04a-")
  );

  const cwd = join(root, "empty");
  const promptFile = join(root, "prompt.txt");

  let removable = true;
  let invoked = false;

  function close(sealed = false): void {
    if (
      !cleanupAllowed(
        removable,
        invoked,
        sealed
      )
    ) {
      return;
    }

    assert(
      dirname(root) === temp &&
      basename(root).startsWith("vb04a-") &&
      !lstatSync(root).isSymbolicLink() &&
      realpathSync(root) === root,

      "P04A_TEMP_OWNERSHIP"
    );

    rmSync(root, {
      recursive: true,
      force: false,
      maxRetries: 3,
    });

    removable = false;
  }

  try {
    mkdirSync(cwd, { mode: 0o700 });

    if (job.slot.provider === "grok") {
      writeFileSync(
        promptFile,
        job.prompt,
        {
          encoding: "utf8",
          flag: "wx",
          mode: 0o600,
          flush: true,
        }
      );

      assert.equal(
        sha(readFileSync(promptFile)),
        job.binding.promptSha256
      );
    }
  } catch (e) {
    close(false);
    throw e;
  }

  return {
    close,

    async invoke(
      session: string | null
    ): Promise<Receipt> {
      assert(!invoked, "P04A_DOUBLE_INVOKE");

      invoked = true;

      const grok = job.slot.provider === "grok";

      assert.equal(grok, session !== null);

      const args = grok
        ? grokArgv(cwd, promptFile, session!)
        : invocation(codexRequest(job)).argv.slice(1);

      if (grok) {
        assert.equal(args.at(-2), "--tools");
        assert.equal(args.at(-1), "");
      }

      let wire: Wire;

      try {
        wire = await collect(
          job,
          binary,
          args,
          grok ? "" : job.prompt,
          cwd,
          () => {
            removable = false;
          }
        );
      } catch {
        throw new InDoubt();
      }

      try {
        return grok
          ? decodeGrok(job, session!, wire)
          : decodeCodex(job, wire);
      } catch (e) {
        const diagnostic =
          e instanceof Error
            ? e.message.split(/\r?\n/, 1)[0]!
            : "";

        throw new Quarantined(diagnostic);
      }
    },
  };
}

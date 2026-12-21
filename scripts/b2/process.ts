import {
  spawn,
} from "node:child_process";

export interface CompletedProcess {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
}

export function sleep(
  milliseconds: number
): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

export async function runProcess(
  command: string,
  args: readonly string[],
  options: {
    timeoutMs?: number;
    cwd?: string;
  } = {}
): Promise<CompletedProcess> {
  const timeoutMs = options.timeoutMs ?? 120_000;

  return new Promise((resolve, reject) => {
    const child = spawn(
      command,
      [...args],
      {
        cwd: options.cwd,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;

      settled = true;
      child.kill();

      reject(new Error("B2_PROCESS_TIMEOUT"));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout.push(chunk);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderr.push(chunk);
    });

    child.once("error", (error) => {
      if (settled) return;

      settled = true;
      clearTimeout(timer);
      reject(error);
    });

    child.once("close", (exitCode, signal) => {
      if (settled) return;

      settled = true;
      clearTimeout(timer);

      resolve({
        exitCode,
        signal,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });
  });
}

export function requireProcessSuccess(
  result: CompletedProcess
): void {
  if (result.exitCode !== 0) {
    throw new Error("B2_PROCESS_FAILED");
  }
}

export async function sleepUntil(
  targetMilliseconds: number
): Promise<void> {
  const remaining = targetMilliseconds - performance.now();

  if (remaining > 0) {
    await sleep(remaining);
  }
}

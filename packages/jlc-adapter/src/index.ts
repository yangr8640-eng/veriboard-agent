/**
 * @veriboard/jlc-adapter
 * Safe cross-platform process bridge for JLCEDA Pro / EasyEDA Pro CLI (lceda-pro / easyeda-pro).
 * Automatically captures stdout over pipes (avoiding PowerShell direct-console capture loss)
 * and enforces strict JSON envelope validation and session cleanup.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export interface LcedaSuccessEnvelope<T> {
  ok: true;
  value: T;
  logs?: unknown[];
  durationMs?: number;
}

export interface LcedaErrorEnvelope {
  ok: false;
  error: {
    code: string;
    message: string;
    cause?: unknown;
  };
}

export type LcedaEnvelope<T> = LcedaSuccessEnvelope<T> | LcedaErrorEnvelope;

export interface DoctorStatus {
  endpoint: string;
  connected: boolean;
  bridgeVersion: string | null;
  versionMatch: boolean | null;
  resultChannel: string | null;
}

export interface RunModeStatus {
  mode: "ONLINE" | "HALF_OFFLINE" | "OFFLINE";
}

export interface SessionInfo {
  sessionId: string;
  renderId: number;
  status?: string;
  headless: boolean;
  origin?: "cli" | "user";
  path: string | null;
  title?: string | null;
}

const DEFAULT_CANDIDATE_BINS = [
  process.env.LCEDA_PRO_BIN,
  "D:/ceda-pro/lceda-pro/lceda-pro.exe",
  "C:/Program Files/LCEDA-Pro/lceda-pro.exe",
  "C:/Program Files/EasyEDA-Pro/easyeda-pro.exe",
].filter((p): p is string => Boolean(p));

export function resolveLcedaBinary(explicitBin?: string): string {
  if (explicitBin) {
    if (!existsSync(explicitBin)) {
      throw new Error(`Specified lceda-pro binary does not exist: ${explicitBin}`);
    }
    return explicitBin;
  }
  for (const candidate of DEFAULT_CANDIDATE_BINS) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return process.platform === "win32" ? "lceda-pro.exe" : "lceda-pro";
}

export class LcedaCliAdapter {
  public readonly binaryPath: string;

  public constructor(binaryPath?: string) {
    this.binaryPath = resolveLcedaBinary(binaryPath);
  }

  public async execRaw(args: string[], timeoutMs = 60_000): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.binaryPath, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];

      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`lceda-pro CLI timed out after ${timeoutMs}ms: ${args.join(" ")}`));
      }, timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (exitCode) => {
        clearTimeout(timer);
        resolve({
          stdout: Buffer.concat(outChunks).toString("utf8").trim(),
          stderr: Buffer.concat(errChunks).toString("utf8").trim(),
          exitCode,
        });
      });
    });
  }

  public async execJson<T>(args: string[], timeoutMs = 60_000): Promise<LcedaEnvelope<T>> {
    const { stdout, stderr } = await this.execRaw(args, timeoutMs);
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("{") && l.endsWith("}"));
    const jsonLine = lines.at(-1) ?? stdout;
    try {
      return JSON.parse(jsonLine) as LcedaEnvelope<T>;
    } catch {
      throw new Error(
        `Failed to parse JSON envelope from lceda-pro (${args.join(" ")}).\nSTDOUT: ${stdout}\nSTDERR: ${stderr}`
      );
    }
  }

  public async getVersionBanner(): Promise<string> {
    const { stdout } = await this.execRaw(["--help"], 15_000);
    const firstLine = stdout.split(/\r?\n/).find((l) => l.trim().length > 0);
    return firstLine?.trim() ?? "Unknown version";
  }

  public async doctor(): Promise<LcedaEnvelope<DoctorStatus>> {
    return this.execJson<DoctorStatus>(["doctor"], 15_000);
  }

  public async queryMode(): Promise<LcedaEnvelope<RunModeStatus>> {
    return this.execJson<RunModeStatus>(["mode", "query"], 15_000);
  }

  public async listSessions(): Promise<LcedaEnvelope<SessionInfo[]>> {
    return this.execJson<SessionInfo[]>(["session", "list"], 15_000);
  }

  public async openSession(options: { path?: string; headless?: boolean } = {}): Promise<LcedaEnvelope<SessionInfo>> {
    const args = ["open"];
    if (options.path) {
      args.push("--path", options.path.replaceAll("\\", "/"));
    }
    if (options.headless !== undefined) {
      args.push("--headless", String(options.headless));
    }
    return this.execJson<SessionInfo>(args, 45_000);
  }

  public async closeSession(sessionId: string, destroy = true): Promise<LcedaEnvelope<unknown>> {
    return this.execJson(["session", "close", "--session", sessionId, "--destroy", String(destroy)], 20_000);
  }

  public async validateFormat(filePath: string, lenient = false): Promise<LcedaEnvelope<unknown>> {
    const args = ["format", "validate", "--file", filePath.replaceAll("\\", "/")];
    if (lenient) {
      args.push("--lenient", "true");
    }
    return this.execJson(args, 30_000);
  }

  /**
   * Executes an async JS body inside an editor session via a temporary UTF-8 --code-file
   * so Windows ~32KB command-line limits are never hit.
   */
  public async invokeCode<T>(
    sessionId: string,
    jsAsyncBody: string,
    options: { args?: Record<string, unknown>; timeoutMs?: number } = {}
  ): Promise<LcedaEnvelope<T>> {
    const tempFile = join(tmpdir(), `veriboard_invoke_${randomUUID()}.js`);
    await writeFile(tempFile, jsAsyncBody, "utf8");
    try {
      const cliArgs = ["invoke", "--session", sessionId, "--code-file", tempFile];
      if (options.args) {
        cliArgs.push("--args", JSON.stringify(options.args));
      }
      if (options.timeoutMs) {
        cliArgs.push("--timeout", String(options.timeoutMs));
      }
      return await this.execJson<T>(cliArgs, (options.timeoutMs ?? 60_000) + 10_000);
    } finally {
      await unlink(tempFile).catch(() => undefined);
    }
  }
}

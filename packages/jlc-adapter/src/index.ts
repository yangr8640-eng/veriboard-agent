/**
 * @veriboard/jlc-adapter
 * Safe cross-platform process bridge for JLCEDA Pro / EasyEDA Pro CLI (lceda-pro / easyeda-pro).
 * - Pipes stdout/stderr cleanly (immune to Windows PowerShell GUI-subsystem stdout drop)
 * - Retries cold-start library/document initialization barriers (`DOCUMENT_NOT_READY` / `尚未初始化`)
 * - Protects user-opened GUI sessions (`origin === "user"`) from ever being closed by automation
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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

export interface LcscDeviceMatch {
  name: string;
  uuid: string;
  lcsc: string;
  libraryUuid: string;
  footprintName?: string;
}

const ADAPTER_DIR = dirname(fileURLToPath(import.meta.url));
const SIBLING_LCEDA_WIN = resolve(ADAPTER_DIR, "../../../../lceda-pro/lceda-pro.exe");
const SIBLING_LCEDA_UNIX = resolve(ADAPTER_DIR, "../../../../lceda-pro/lceda-pro");

const DEFAULT_CANDIDATE_BINS = [
  process.env.LCEDA_PRO_BIN,
  SIBLING_LCEDA_WIN,
  SIBLING_LCEDA_UNIX,
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs", "lceda-pro", "lceda-pro.exe") : undefined,
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "LCEDA-Pro", "lceda-pro.exe") : undefined,
  "C:/Program Files/LCEDA-Pro/lceda-pro.exe",
  "C:/Program Files/EasyEDA-Pro/easyeda-pro.exe",
  "/Applications/LCEDA-Pro.app/Contents/MacOS/lceda-pro",
  "/Applications/EasyEDA-Pro.app/Contents/MacOS/easyeda-pro",
  "/opt/lceda-pro/lceda-pro",
  "/opt/easyeda-pro/easyeda-pro",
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class SessionCloseUnconfirmedError extends Error {
  constructor(sessionId: string, cause: unknown) {
    super(`SESSION_CLOSE_UNCONFIRMED: ${sessionId}`, { cause });
    this.name = "SessionCloseUnconfirmedError";
  }
}

export class LcedaCliAdapter {
  public readonly binaryPath: string;
  private readonly cliOwnedSessions: Set<string>;

  public constructor(binaryPath?: string) {
    this.binaryPath = resolveLcedaBinary(binaryPath);
    this.cliOwnedSessions = new Set<string>();
  }

  public async execRaw(
    args: string[],
    timeoutMs = 60_000
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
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

  public async openSession(
    options: { path?: string; headless?: boolean; warmUpMs?: number } = {}
  ): Promise<LcedaEnvelope<SessionInfo>> {
    const args = ["open"];
    if (options.path) {
      args.push("--path", options.path.replaceAll("\\", "/"));
    }
    const headless = options.headless ?? true;
    args.push("--headless", String(headless));
    const res = await this.execJson<SessionInfo>(args, 45_000);
    if (res.ok) {
      if (res.value.origin === "user" || (headless && res.value.headless !== true)) {
        throw new Error("UNSAFE_SESSION_ORIGIN");
      }
      this.cliOwnedSessions.add(res.value.sessionId);
      const warmUpMs = options.warmUpMs ?? 2500;
      if (warmUpMs > 0) {
        await sleep(warmUpMs);
      }
    }
    return res;
  }

  /**
   * Closes a CLI-created session safely. Refuses to close user-opened GUI sessions unless forceAllowUser=true.
   */
  public async closeSession(
    sessionId: string,
    destroy = true,
    forceAllowUser = false
  ): Promise<LcedaEnvelope<unknown>> {
    if (!forceAllowUser && !this.cliOwnedSessions.has(sessionId)) {
      const listRes = await this.listSessions();
      if (listRes.ok) {
        const match = listRes.value.find((s) => s.sessionId === sessionId);
        if (match?.origin === "user") {
          throw new Error(
            `Safety guard: refusing to close user-opened GUI session ${sessionId} (${match.title ?? "untitled"})`
          );
        }
      }
    }
    const res = await this.execJson(
      ["session", "close", "--session", sessionId, "--destroy", String(destroy)],
      20_000
    );
    if (res.ok) this.cliOwnedSessions.delete(sessionId);
    return res;
  }

  /**
   * Scoped headless session helper: guarantees `session close --destroy` even on exceptions.
   */
  public async withHeadlessSession<T>(
    fn: (sessionId: string) => Promise<T>,
    options: { path?: string; warmUpMs?: number } = {}
  ): Promise<T> {
    const opened = await this.openSession({
      path: options.path,
      headless: true,
      warmUpMs: options.warmUpMs ?? 2500,
    });
    if (!opened.ok) {
      throw new Error(`Failed to open headless JLCEDA session: ${opened.error.message}`);
    }
    const sid = opened.value.sessionId;
    try {
      return await fn(sid);
    } finally {
      try {
        const closed = await this.closeSession(sid, true);
        if (!closed.ok) throw new Error(closed.error.message);

        let confirmed = false;
        let lastStates: string[] = [];

        for (const delay of [0, 150, 350, 750]) {
          if (delay > 0) await sleep(delay);

          const sessions = await this.listSessions();
          if (!sessions.ok) throw new Error(sessions.error.message);
          if (
            !Array.isArray(sessions.value) ||
            sessions.value.some((s) => !s || typeof s.sessionId !== "string" || !s.sessionId.trim())
          ) {
            throw new Error("SESSION_LIST_INVALID");
          }

          const matches = sessions.value.filter((s) => s.sessionId === sid);
          lastStates = matches.map((s) => s.status ?? "<missing>");

          if (
            matches.length > 0 &&
            matches.every(
              (s) => s.status === "closed" && s.origin !== "user" && s.headless === true
            )
          ) {
            confirmed = true;
            break;
          }
        }

        if (!confirmed) {
          throw new Error(`SESSION_STILL_ACTIVE_OR_UNKNOWN: ${JSON.stringify(lastStates)}`);
        }
      } catch (err) {
        throw new SessionCloseUnconfirmedError(sid, err);
      }
    }
  }

  public async validateFormat(filePath: string, lenient = false): Promise<LcedaEnvelope<unknown>> {
    const args = ["format", "validate", "--file", filePath.replaceAll("\\", "/")];
    if (lenient) {
      args.push("--lenient", "true");
    }
    return this.execJson(args, 30_000);
  }

  /**
   * Executes an async JS body inside an editor session via a temporary UTF-8 --code-file,
   * automatically retrying transient cold-start library/document readiness errors.
   */
  public async invokeCode<T>(
    sessionId: string,
    jsAsyncBody: string,
    options: { args?: Record<string, unknown>; timeoutMs?: number; maxColdStartRetries?: number } = {}
  ): Promise<LcedaEnvelope<T>> {
    const tempFile = join(tmpdir(), `veriboard_invoke_${randomUUID()}.js`);
    await writeFile(tempFile, jsAsyncBody, "utf8");
    const maxRetries = options.maxColdStartRetries ?? 5;
    try {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const cliArgs = ["invoke", "--session", sessionId, "--code-file", tempFile];
        if (options.args) {
          cliArgs.push("--args", JSON.stringify(options.args));
        }
        if (options.timeoutMs) {
          cliArgs.push("--timeout", String(options.timeoutMs));
        }
        const res = await this.execJson<T>(cliArgs, (options.timeoutMs ?? 60_000) + 10_000);
        if (
          !res.ok &&
          attempt < maxRetries &&
          (res.error.message.includes("尚未初始化") || res.error.message.includes("NOT_READY"))
        ) {
          await sleep(1000);
          continue;
        }
        return res;
      }
      throw new Error("Unreachable retry exhaustion in invokeCode");
    } finally {
      await unlink(tempFile).catch(() => undefined);
    }
  }

  public async searchSystemDevice(sessionId: string, query: string): Promise<LcscDeviceMatch | null> {
    const res = await this.invokeCode<LcscDeviceMatch | null>(
      sessionId,
      `
      const q = __CLI__.args.query;
      await eda.lib_LibrariesList.getSystemLibraryUuid();
      const items = await eda.lib_Device.search(q);
      if (!items || items.length === 0) return null;
      const top = items[0];
      return {
        name: top.name,
        uuid: top.uuid,
        lcsc: top.supplierId || "",
        libraryUuid: top.libraryUuid,
        footprintName: top.footprintName || top.footprint?.name || undefined
      };
      `,
      { args: { query } }
    );
    if (!res.ok) {
      throw new Error(`Device search failed for '${query}': ${res.error.message}`);
    }
    return res.value;
  }
}

export * from "./native-check.ts";

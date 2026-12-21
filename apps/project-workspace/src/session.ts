import assert from "node:assert/strict";

import {
  LcedaCliAdapter,
  SessionCloseUnconfirmedError,
  type LcedaEnvelope,
  type SessionInfo,
} from "../../../packages/jlc-adapter/src/index.ts";

import {
  checkedRegular,
  samePath,
} from "./tree.ts";

export interface SessionReceipt {
  sessionId: string;
  headless: true;
  origin: "cli";
  pathVerified: boolean;
  closed: true;
}

export type SessionLifecycleStatus =
  | "CLOSED"
  | "CALLBACK_FAILED_CLOSED"
  | "OPEN_FAILED"
  | "OWNERSHIP_REJECTED"
  | "CLOSE_UNCONFIRMED";

export interface SessionLifecycleRecord {
  sequence: number;

  sessionId: string | null;

  requestedProject: boolean;

  originVerified: boolean;
  pathVerified: boolean;

  callbackEntered: boolean;
  callbackSucceeded: boolean | null;

  closeConfirmed: boolean;

  status: SessionLifecycleStatus;

  errorCode: string | null;

  startedAtIso: string;
  finishedAtIso: string;

  durationMs: number;
}

function nestedErrors(
  error: unknown,
  seen = new Set<object>()
): unknown[] {
  if (
    error !== null &&
    typeof error === "object"
  ) {
    const object = error as object;

    if (seen.has(object)) {
      return [];
    }

    seen.add(object);
  }

  const values: unknown[] = [error];

  if (error instanceof AggregateError) {
    for (const child of error.errors) {
      values.push(
        ...nestedErrors(child, seen)
      );
    }
  }

  if (
    error instanceof Error &&
    "cause" in error
  ) {
    values.push(
      ...nestedErrors(error.cause, seen)
    );
  }

  return values;
}

function safeErrorCode(error: unknown): string {
  for (const item of nestedErrors(error)) {
    if (
      item instanceof SessionCloseUnconfirmedError
    ) {
      return "SESSION_CLOSE_UNCONFIRMED";
    }

    if (!(item instanceof Error)) {
      continue;
    }

    if (
      "code" in item &&
      typeof item.code === "string" &&
      /^[A-Z][A-Z0-9_]{1,80}$/.test(item.code)
    ) {
      return item.code;
    }

    const prefix =
      /^([A-Z][A-Z0-9_]{2,95})(?:\b|:)/
        .exec(item.message)
        ?.[1];

    if (prefix) {
      return prefix;
    }

    if (
      /^[A-Za-z][A-Za-z0-9_]{0,79}$/
        .test(item.name)
    ) {
      return item.name;
    }
  }

  return "UNCLASSIFIED_SESSION_ERROR";
}

export class ScopedLcedaAdapter extends LcedaCliAdapter {
  #used = new Set<string>();

  #owned = new Map<string, string | null>();

  #callbackFailures = new Map<string, string>();

  #busy = false;

  #sequence = 0;

  #receipts: SessionReceipt[] = [];

  #lifecycle: SessionLifecycleRecord[] = [];

  get receipts(): SessionReceipt[] {
    return structuredClone(this.#receipts);
  }

  get lifecycle(): SessionLifecycleRecord[] {
    return structuredClone(this.#lifecycle);
  }

  get allSessionsConfirmedClosed(): boolean {
    return (
      this.#lifecycle.length > 0 &&
      this.#lifecycle.every(
        (record) => record.closeConfirmed
      )
    );
  }

  /**
   * The workspace may capture callback errors into an
   * outcome object to separate failed business operations
   * from failed session destruction.
   */
  noteCallbackFailure(
    sessionId: string,
    error: unknown
  ): void {
    assert(
      this.#owned.has(sessionId),
      "SESSION_NOT_OWNED"
    );

    this.#callbackFailures.set(
      sessionId,
      safeErrorCode(error)
    );
  }

  async #sessions(): Promise<SessionInfo[]> {
    const result = await this.listSessions();

    assert(
      result.ok && Array.isArray(result.value),
      "SESSION_LIST_UNAVAILABLE"
    );

    for (const session of result.value) {
      assert(
        session &&
          typeof session.sessionId === "string" &&
          session.sessionId.trim().length > 0,
        "SESSION_LIST_MALFORMED"
      );
    }

    return result.value;
  }

  async confirmOwnership(
    sessionId: string
  ): Promise<SessionInfo> {
    assert(
      this.#owned.has(sessionId),
      "SESSION_NOT_OWNED"
    );

    const matches = (await this.#sessions())
      .filter((s) => s.sessionId === sessionId);

    assert.equal(
      matches.length,
      1,
      "SESSION_ID_AMBIGUOUS"
    );

    const session = matches[0]!;

    assert(
      session.origin === "cli" &&
        session.headless === true &&
        session.status === "alive",
      "SESSION_NOT_ACTIVE_OWNED_HEADLESS"
    );

    const expected = this.#owned.get(sessionId);

    if (expected !== null && expected !== undefined) {
      assert(
        typeof session.path === "string" &&
          session.path.length > 0,
        "SESSION_PROJECT_PATH_MISSING"
      );

      const actual = checkedRegular(session.path);

      assert(
        samePath(actual, expected),
        "SESSION_PROJECT_PATH_MISMATCH"
      );
    }

    return session;
  }

  override async invokeCode<T>(
    sessionId: string,
    jsAsyncBody: string,
    options: {
      args?: Record<string, unknown>;
      timeoutMs?: number;
      maxColdStartRetries?: number;
    } = {}
  ): Promise<LcedaEnvelope<T>> {
    await this.confirmOwnership(sessionId);

    return super.invokeCode<T>(
      sessionId,
      jsAsyncBody,
      options
    );
  }

  override async closeSession(
    sessionId: string,
    destroy = true,
    forceAllowUser = false
  ): Promise<LcedaEnvelope<unknown>> {
    assert(
      destroy === true && forceAllowUser === false,
      "UNSAFE_CLOSE_ARGUMENTS"
    );

    await this.confirmOwnership(sessionId);

    return super.closeSession(
      sessionId,
      true,
      false
    );
  }

  override async withHeadlessSession<T>(
    fn: (sessionId: string) => Promise<T>,
    options: {
      path?: string;
      warmUpMs?: number;
    } = {}
  ): Promise<T> {
    assert(!this.#busy, "SCOPED_ADAPTER_BUSY");

    this.#busy = true;

    const sequence = ++this.#sequence;
    const started = Date.now();

    let activeId: string | undefined;

    let originVerified = false;
    let pathVerified = false;

    let callbackEntered = false;
    let callbackSucceeded: boolean | null = null;

    let closeConfirmed = false;

    let status: SessionLifecycleStatus =
      "OPEN_FAILED";

    let errorCode: string | null = null;

    let callbackError: unknown;

    try {
      const expected = options.path
        ? checkedRegular(options.path)
        : null;

      const existing = new Set(
        (await this.#sessions())
          .map((s) => s.sessionId)
      );

      const outcome = await super.withHeadlessSession(
        async (sessionId) => {
          activeId = sessionId;

          status = "OWNERSHIP_REJECTED";

          assert(
            typeof sessionId === "string" &&
              sessionId.trim().length > 0 &&
              !existing.has(sessionId) &&
              !this.#used.has(sessionId),
            "SESSION_ID_REUSED"
          );

          this.#used.add(sessionId);
          this.#owned.set(sessionId, expected);

          await this.confirmOwnership(sessionId);

          originVerified = true;
          pathVerified = expected !== null;

          callbackEntered = true;

          try {
            const value = await fn(sessionId);

            const recordedFailure =
              this.#callbackFailures.get(sessionId);

            callbackSucceeded = !recordedFailure;

            if (recordedFailure) {
              errorCode = recordedFailure;
            }

            return {
              ok: true as const,
              value,
            };
          } catch (error) {
            callbackSucceeded = false;
            callbackError = error;
            errorCode = safeErrorCode(error);

            // 在回调内捕获业务错误，等待冻结 Adapter
            // 完成 finally 中的关闭及 closed 状态确认。
            return {
              ok: false as const,
              error,
            };
          }
        },
        options
      );

      assert(activeId, "MISSING_SCOPED_SESSION");

      closeConfirmed = true;

      status = callbackSucceeded === true
        ? "CLOSED"
        : "CALLBACK_FAILED_CLOSED";

      this.#receipts.push({
        sessionId: activeId,
        headless: true,
        origin: "cli",
        pathVerified,
        closed: true,
      });

      if (!outcome.ok) {
        throw outcome.error;
      }

      return outcome.value;
    } catch (error) {
      if (!closeConfirmed) {
        errorCode = safeErrorCode(error);

        if (
          error instanceof SessionCloseUnconfirmedError
        ) {
          status = "CLOSE_UNCONFIRMED";

          if (callbackError !== undefined) {
            throw new SessionCloseUnconfirmedError(
              activeId ?? "unknown",
              new AggregateError(
                [callbackError, error],
                "CALLBACK_AND_SESSION_CLOSE_FAILED"
              )
            );
          }
        } else if (activeId && !originVerified) {
          status = "OWNERSHIP_REJECTED";
        } else if (activeId) {
          status = "CLOSE_UNCONFIRMED";
        } else {
          status = "OPEN_FAILED";
        }
      }

      throw error;
    } finally {
      const finished = Date.now();

      this.#lifecycle.push({
        sequence,
        sessionId: activeId ?? null,

        requestedProject:
          typeof options.path === "string" &&
          options.path.length > 0,

        originVerified,
        pathVerified,

        callbackEntered,
        callbackSucceeded,

        closeConfirmed,
        status,
        errorCode,

        startedAtIso: new Date(started).toISOString(),
        finishedAtIso: new Date(finished).toISOString(),

        durationMs: Math.max(0, finished - started),
      });

      if (activeId) {
        this.#owned.delete(activeId);
        this.#callbackFailures.delete(activeId);
      }

      this.#busy = false;
    }
  }
}

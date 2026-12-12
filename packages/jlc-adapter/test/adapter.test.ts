import test from "node:test";
import assert from "node:assert/strict";
import {
  LcedaCliAdapter,
  SessionCloseUnconfirmedError,
  type LcedaEnvelope,
  type SessionInfo,
} from "../src/index.ts";

class StubLcedaAdapter extends LcedaCliAdapter {
  private readonly closeResult: LcedaEnvelope<unknown>;
  private readonly remainingSessions: SessionInfo[];

  public constructor(opts: {
    closeResult: LcedaEnvelope<unknown>;
    remainingSessions: SessionInfo[];
  }) {
    super();
    this.closeResult = opts.closeResult;
    this.remainingSessions = opts.remainingSessions;
  }

  public override async execJson<T>(args: string[]): Promise<LcedaEnvelope<T>> {
    if (args[0] === "open") {
      return {
        ok: true,
        value: {
          sessionId: "cli-sid-1",
          renderId: 311,
          origin: "cli",
          headless: true,
          path: null,
        } as unknown as T,
      };
    }
    if (args[0] === "session" && args[1] === "close") {
      return this.closeResult as LcedaEnvelope<T>;
    }
    if (args[0] === "session" && args[1] === "list") {
      return {
        ok: true,
        value: this.remainingSessions as unknown as T,
      };
    }
    throw new Error(`Unexpected CLI args in test: ${args.join(" ")}`);
  }
}

test("withHeadlessSession throws SessionCloseUnconfirmedError when closeSession returns ok=false", async () => {
  const adapter = new StubLcedaAdapter({
    closeResult: {
      ok: false,
      error: { code: "CLOSE_TIMEOUT", message: "failed to destroy headless window" },
    },
    remainingSessions: [
      { sessionId: "cli-sid-1", renderId: 311, origin: "cli", headless: true, path: null },
    ],
  });

  await assert.rejects(
    () => adapter.withHeadlessSession(async () => "done", { warmUpMs: 0 }),
    (err: unknown) =>
      err instanceof SessionCloseUnconfirmedError &&
      err.message.includes("SESSION_CLOSE_UNCONFIRMED: cli-sid-1")
  );
});

test("missing session status must not confirm destruction", async () => {
  const adapter = new StubLcedaAdapter({
    closeResult: { ok: true, value: { closed: true } },
    remainingSessions: [
      { sessionId: "user-gui-1", renderId: 2, origin: "user", headless: false, path: null, status: "alive" },
      { sessionId: "cli-sid-1", renderId: 311, origin: "cli", headless: true, path: null },
    ],
  });

  await assert.rejects(
    () => adapter.withHeadlessSession(async () => "done", { warmUpMs: 0 }),
    (err: unknown) =>
      err instanceof SessionCloseUnconfirmedError &&
      err.message.includes("SESSION_CLOSE_UNCONFIRMED: cli-sid-1")
  );
});

test("withHeadlessSession succeeds when closeSession returns ok=true and listSessions only shows user GUI session", async () => {
  const adapter = new StubLcedaAdapter({
    closeResult: { ok: true, value: { closed: true } },
    remainingSessions: [
      { sessionId: "user-gui-1", renderId: 2, origin: "user", headless: false, path: null, status: "alive" },
    ],
  });

  const val = await adapter.withHeadlessSession(async (sid) => `ran:${sid}`, { warmUpMs: 0 });
  assert.equal(val, "ran:cli-sid-1");
});

const cliSession = (status?: string): SessionInfo => ({
  sessionId: "cli-sid-1",
  renderId: 311,
  headless: true,
  origin: "cli",
  path: null,
  status,
});

const guiSession: SessionInfo = {
  sessionId: "user-gui-1",
  renderId: 2,
  headless: false,
  origin: "user",
  path: null,
  status: "alive",
};

function sessionProbe(rows: SessionInfo[][]) {
  const a = new StubLcedaAdapter({
    closeResult: { ok: true, value: { closed: true } },
    remainingSessions: [],
  });
  let reads = 0;
  a.listSessions = async () => ({
    ok: true,
    value: rows[Math.min(reads++, rows.length - 1)]!,
  });
  return {
    run: () => a.withHeadlessSession(async () => 42, { warmUpMs: 0 }),
    reads: () => reads,
  };
}

test("closed historical entry is accepted alongside live user GUI", async () => {
  const p = sessionProbe([[guiSession, cliSession("closed")]]);
  assert.equal(await p.run(), 42);
  assert.equal(p.reads(), 1);
});

test("alive then closed confirms destruction without another close", async () => {
  const p = sessionProbe([[cliSession("alive")], [cliSession("closed")]]);
  assert.equal(await p.run(), 42);
  assert.equal(p.reads(), 2);
});

for (const status of ["alive", "unknown", ""]) {
  test(`unconfirmed status '${status}' blocks release`, async () => {
    const p = sessionProbe([[cliSession("closed"), cliSession(status)]]);
    await assert.rejects(p.run, SessionCloseUnconfirmedError);
    assert.equal(p.reads(), 4);
  });
}

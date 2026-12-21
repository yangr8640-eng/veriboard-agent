import assert from "node:assert/strict";

import {
  basename,
  join,
} from "node:path";

import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import {
  tmpdir,
  userInfo,
} from "node:os";

import {
  test,
  type TestContext,
} from "node:test";

import type {
  LcedaEnvelope,
  SessionInfo,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  ScopedLcedaAdapter,
  checkedDirectory,
  createWorkspace,
  scanTree,
  type WorkspaceTestHooks,
} from "../../apps/project-workspace/src/index.ts";

import {
  errorStatus,
} from "../../apps/engineering-service/src/service.ts";

import {
  printProductResult,
} from "../../apps/cli/src/product.ts";

function renameError(
  code: string
): Error {
  return Object.assign(
    new Error(code + ": simulated rename failure"),
    {
      code,
      syscall: "rename",
    }
  );
}

function fixture(t: TestContext) {
  const root = checkedDirectory(
    mkdtempSync(
      join(tmpdir(), "vb-a4-")
    )
  );

  t.after(() => {
    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 50,
    });
  });

  const source = join(root, "source");
  const output = join(root, "outputs");

  mkdirSync(source);

  writeFileSync(
    join(source, "demo.eprj3"),
    '{"test":true}\n'
  );

  writeFileSync(
    join(source, "board.epcb2"),
    "baseline"
  );

  return {
    root,
    source,
    output,
    baseline: scanTree(source),
  };
}

class FakeAdapter extends ScopedLcedaAdapter {
  sessions: SessionInfo[] = [];
  opens = 0;
  closeUnconfirmed = false;

  override async execJson<T>(
    args: string[]
  ): Promise<LcedaEnvelope<T>> {
    if (
      args[0] === "session" &&
      args[1] === "list"
    ) {
      return {
        ok: true,
        value: structuredClone(
          this.sessions
        ) as T,
      };
    }

    if (args[0] === "open") {
      this.opens++;

      const path =
        args[args.indexOf("--path") + 1]!;

      const session: SessionInfo = {
        sessionId: "a4-session-" + this.opens,
        renderId: this.opens,
        status: "alive",
        origin: "cli",
        headless: true,
        path,
      };

      this.sessions.push(session);

      return {
        ok: true,
        value: structuredClone(session) as T,
      };
    }

    if (
      args[0] === "session" &&
      args[1] === "close"
    ) {
      const sessionId =
        args[args.indexOf("--session") + 1]!;

      const session =
        this.sessions.find(
          (item) =>
            item.sessionId === sessionId
        );

      assert(session);

      if (!this.closeUnconfirmed) {
        session.status = "closed";
      }

      return {
        ok: true,
        value: {} as T,
      };
    }

    throw new Error(
      "A4_UNEXPECTED_FAKE_CLI_CALL"
    );
  }

  override async withHeadlessSession<T>(
    fn: (sessionId: string) => Promise<T>,
    options: {
      path?: string;
      warmUpMs?: number;
    } = {}
  ): Promise<T> {
    return super.withHeadlessSession(
      fn,
      {
        ...options,
        warmUpMs: 0,
      }
    );
  }
}

function transaction(
  adapter: ScopedLcedaAdapter,
  project: string,
  output: string,
  hooks: WorkspaceTestHooks = {}
) {
  const workspace = createWorkspace(
    project,
    output,
    hooks
  );

  return {
    workspace,

    promise: workspace.transact({
      adapter,

      async write(scope) {
        writeFileSync(
          join(scope.directory, "board.epcb2"),
          "changed"
        );

        return {
          writer: scope.sid,
        };
      },

      async verify() {
        return {
          passed: false,
        };
      },
    }),
  };
}

test(
  "A401 确认关闭后瞬时 EPERM 使用 recovery profile 完成快照恢复",
  async (t) => {
    const f = fixture(t);
    const adapter = new FakeAdapter();

    let transientFailures = 0;

    const workspace = createWorkspace(
      join(f.source, "demo.eprj3"),
      f.output,
      {
        windowsForRenameRetry: true,

        waitForRenameRetry: async () => {},

        renameDirectory(from, to) {
          if (
            basename(to).startsWith(
              "quarantine-"
            ) &&
            transientFailures < 2
          ) {
            transientFailures++;
            throw renameError("EPERM");
          }

          renameSync(from, to);
        },
      }
    );

    await assert.rejects(
      workspace.transact({
        adapter,

        async write(scope) {
          writeFileSync(
            join(scope.directory, "board.epcb2"),
            "changed"
          );

          return true;
        },

        async verify() {
          return {
            passed: false,
          };
        },
      }),
      /CANDIDATE_VERIFICATION_REJECTED/
    );

    const recovery =
      workspace.recoveryDiagnostics;

    assert.equal(
      workspace.state,
      "ROLLED_BACK"
    );

    assert.equal(
      recovery.outcome,
      "SNAPSHOT_RESTORED"
    );

    assert.equal(
      recovery.rollbackAttempted,
      true
    );

    assert.equal(
      recovery.rollbackCompleted,
      true
    );

    assert.equal(
      recovery.rename.length,
      1
    );

    assert.equal(
      recovery.rename[0]!.profile,
      "recovery"
    );

    assert.equal(
      recovery.rename[0]!.attempts,
      3
    );

    assert.deepEqual(
      recovery.rename[0]!.retryableErrorCodes,
      ["EPERM", "EPERM"]
    );

    assert.equal(
      recovery.rename[0]!.succeeded,
      true
    );

    assert.equal(
      recovery.rename[0]!.finalErrorCode,
      null
    );

    assert.equal(
      recovery.rename[0]!.totalWaitMs,
      75
    );

    assert.equal(
      recovery.result.publicationCount,
      0
    );

    assert.equal(
      recovery.result.present,
      false
    );

    assert.deepEqual(
      scanTree(workspace.workingDirectory),
      f.baseline
    );

    assert.equal(
      scanTree(f.source).treeSha256,
      f.baseline.treeSha256
    );
  }
);

test(
  "A402 recovery 改名重试耗尽返回 ROLLBACK_FAILED 并保留 working",
  async (t) => {
    const f = fixture(t);
    const adapter = new FakeAdapter();

    const workspace = createWorkspace(
      join(f.source, "demo.eprj3"),
      f.output,
      {
        windowsForRenameRetry: true,

        waitForRenameRetry: async () => {},

        renameDirectory(from, to) {
          if (
            basename(to).startsWith(
              "quarantine-"
            )
          ) {
            throw renameError("EPERM");
          }

          renameSync(from, to);
        },
      }
    );

    await assert.rejects(
      workspace.transact({
        adapter,

        async write(scope) {
          writeFileSync(
            join(scope.directory, "board.epcb2"),
            "changed-and-retained"
          );

          return true;
        },

        async verify() {
          return {
            passed: false,
          };
        },
      }),
      (error: unknown) =>
        error instanceof AggregateError &&
        error.message ===
          "WORKSPACE_FAILURE_WITH_INVARIANT_VIOLATIONS"
    );

    const recovery =
      workspace.recoveryDiagnostics;

    assert.equal(
      workspace.state,
      "QUARANTINED"
    );

    assert.equal(
      recovery.outcome,
      "ROLLBACK_FAILED"
    );

    assert.equal(
      recovery.rename.length,
      1
    );

    assert.equal(
      recovery.rename[0]!.profile,
      "recovery"
    );

    assert.equal(
      recovery.rename[0]!.attempts,
      11
    );

    assert.equal(
      recovery.rename[0]!.totalWaitMs,
      8075
    );

    assert.equal(
      recovery.rename[0]!.finalErrorCode,
      "EPERM"
    );

    assert.equal(
      recovery.rename[0]!.succeeded,
      false
    );

    assert.equal(
      recovery.working.quarantined,
      false
    );

    assert.equal(
      recovery.working.preserved,
      true
    );

    assert.equal(
      recovery.safeNextAction,
      "PRESERVE_WORKING_NO_DELETE"
    );

    assert.equal(
      recovery.result.publicationCount,
      0
    );

    assert.equal(
      recovery.result.present,
      false
    );

    assert.equal(
      readFileSync(
        join(
          workspace.workingDirectory,
          "board.epcb2"
        ),
        "utf8"
      ),
      "changed-and-retained"
    );

    assert.equal(
      errorStatus(
        new Error("EPERM"),
        workspace,
        true
      ),
      "ROLLBACK_FAILED"
    );

    assert.equal(
      scanTree(f.source).treeSha256,
      f.baseline.treeSha256
    );
  }
);

test(
  "A403 会话关闭未确认禁止任何恢复改名",
  async (t) => {
    const f = fixture(t);
    const adapter = new FakeAdapter();

    adapter.closeUnconfirmed = true;

    const workspace = createWorkspace(
      join(f.source, "demo.eprj3"),
      f.output,
      {
        windowsForRenameRetry: true,
        waitForRenameRetry: async () => {
          assert.fail(
            "rename retry must not execute"
          );
        },
      }
    );

    await assert.rejects(
      workspace.transact({
        adapter,

        async write(scope) {
          writeFileSync(
            join(scope.directory, "board.epcb2"),
            "session-uncertain"
          );

          return true;
        },

        async verify() {
          assert.fail(
            "verification must not execute"
          );
        },
      }),
      /SESSION_CLOSE_UNCONFIRMED/
    );

    const recovery =
      workspace.recoveryDiagnostics;

    assert.equal(
      workspace.state,
      "QUARANTINED"
    );

    assert.equal(
      recovery.outcome,
      "ROLLBACK_SKIPPED_SESSION_UNCONFIRMED"
    );

    assert.equal(
      recovery.rollbackAttempted,
      false
    );

    assert.equal(
      recovery.rename.length,
      0
    );

    assert.equal(
      recovery.sessions.unconfirmedSessions,
      1
    );

    assert.equal(
      recovery.result.present,
      false
    );

    assert.equal(
      errorStatus(
        new Error(
          "AUTO_ROUTE_CANCEL_UNCONFIRMED"
        ),
        workspace,
        true
      ),
      "SESSION_UNCONFIRMED"
    );
  }
);

test(
  "A404 发布后撤回失败保留 result 现场并使用 recovery profile",
  async (t) => {
    const f = fixture(t);
    const adapter = new FakeAdapter();

    const workspace = createWorkspace(
      join(f.source, "demo.eprj3"),
      f.output,
      {
        windowsForRenameRetry: true,

        waitForRenameRetry: async () => {},

        afterPublication() {
          throw new Error(
            "POST_PUBLICATION_CHECK_FAILED"
          );
        },

        renameDirectory(from, to) {
          if (
            basename(from) === "result" &&
            basename(to).startsWith(
              "quarantine-result-"
            )
          ) {
            throw renameError("EPERM");
          }

          renameSync(from, to);
        },
      }
    );

    await assert.rejects(
      workspace.transact({
        adapter,

        async write(scope) {
          writeFileSync(
            join(scope.directory, "board.epcb2"),
            "published-content"
          );

          return true;
        },

        async verify() {
          return {
            passed: true,
          };
        },
      }),
      (error: unknown) =>
        error instanceof AggregateError &&
        error.message ===
          "PUBLISHED_RESULT_RETRACTION_FAILED"
    );

    const recovery =
      workspace.recoveryDiagnostics;

    assert.equal(
      workspace.state,
      "QUARANTINED"
    );

    assert.equal(
      recovery.outcome,
      "RESULT_RETRACTION_FAILED"
    );

    assert.equal(
      recovery.result.publicationCount,
      1
    );

    assert.equal(
      recovery.result.present,
      true
    );

    assert.equal(
      recovery.result.retractionAttempted,
      true
    );

    assert.equal(
      recovery.result.retracted,
      false
    );

    const retraction =
      recovery.rename.find(
        (item) =>
          item.operation ===
          "RESULT_RETRACTION"
      );

    assert(retraction);

    assert.equal(
      retraction.profile,
      "recovery"
    );

    assert.equal(
      retraction.finalErrorCode,
      "EPERM"
    );

    assert.equal(
      retraction.succeeded,
      false
    );

    assert.equal(
      readFileSync(
        join(
          workspace.resultDirectory,
          "project",
          "demo.eprj3"
        ),
        "utf8"
      ),
      '{"test":true}\n'
    );
  }
);

test(
  "A405 AggregateError 递归分类保留主安全状态",
  () => {
    const sessionFailure =
      new AggregateError(
        [
          new Error(
            "AUTO_ROUTE_CANCEL_UNCONFIRMED: job=canceled"
          ),
          renameError("EPERM"),
        ],
        "WORKSPACE_FAILURE_WITH_INVARIANT_VIOLATIONS"
      );

    assert.equal(
      errorStatus(
        sessionFailure,
        undefined,
        true
      ),
      "SESSION_UNCONFIRMED"
    );

    const sourceFailure =
      new AggregateError(
        [
          new Error(
            "ORIGINAL_PROJECT_CHANGED:AFTER_WRITE"
          ),
          renameError("EPERM"),
        ],
        "WORKSPACE_FAILURE_WITH_INVARIANT_VIOLATIONS"
      );

    assert.equal(
      errorStatus(
        sourceFailure,
        undefined,
        true
      ),
      "ORIGINAL_CHANGED"
    );

    const rollbackFailure =
      new AggregateError(
        [
          new Error(
            "CANDIDATE_VERIFICATION_REJECTED"
          ),
          renameError("EPERM"),
        ],
        "WORKSPACE_FAILURE_WITH_INVARIANT_VIOLATIONS"
      );

    assert.equal(
      errorStatus(
        rollbackFailure,
        undefined,
        true
      ),
      "ROLLBACK_FAILED"
    );
  }
);

test(
  "A406 CLI 文本与 JSON 输出包含恢复账本且不泄露本机路径",
  () => {
    const result = {
      schemaVersion:
        "engineering-service-v1" as const,

      command: "migrate" as const,
      status: "ROLLBACK_FAILED" as const,
      exitCode: 22,

      applied: false,
      transactionStarted: true,
      originalChangedBytes: 0,

      workspaceState: "QUARANTINED",
      workspaceRecoveryMethod: "NONE",

      workspaceRecovery: {
        schemaVersion:
          "workspace-recovery-v1",

        outcome: "ROLLBACK_FAILED",
        uncertain: false,

        rollbackAttempted: true,
        rollbackCompleted: false,
        rollbackSkippedReason: null,

        rename: [{
          operation: "WORKING_QUARANTINE",
          profile: "recovery",
          fromRelativePath: "working",
          toRelativePath:
            "quarantine-a4-test",
          attempts: 11,
          retryableErrorCodes: [
            "EPERM",
          ],
          totalWaitMs: 8075,
          finalErrorCode: "EPERM",
          succeeded: false,
        }],

        working: {
          preserved: false,
          quarantined: false,
          restored: false,
          quarantineRelativePath:
            "quarantine-a4-test",
        },

        result: {
          publicationCount: 0,
          present: false,
          retractionAttempted: false,
          retracted: false,
          quarantineRelativePath: null,
        },

        sessions: {
          openedHeadlessSessions: 2,
          confirmedClosedSessions: 2,
          unconfirmedSessions: 0,
          autoRouteCancellationUnconfirmed:
            false,
        },

        source: {
          lastCheckpointStage:
            "FAILURE_FINAL",
          confirmedUnchanged: true,
          originalChangedBytes: 0,
        },
      },

      openedHeadlessSessions: 2,
      confirmedClosedSessions: 2,
      publicationCount: 0,
      resultPresent: false,
      failureReportRelativePath:
        "failure-report.json",

      operatorGuidance: {
        code: "RECOVERY_ROLLBACK_FAILED",
        message:
          "隔离现场已保留。",
        safeRetry: false,
        steps: [
          "读取 failure-report.json",
          "核对 recovery.rename",
        ],
      },

      hardwareRelease: "HOLD",
    } as never;

    const oldLog = console.log;
    const oldWrite = process.stdout.write;

    let text = "";
    let json = "";

    console.log = (...args: unknown[]) => {
      text += args.join(" ") + "\n";
    };

    process.stdout.write = (
      chunk: string | Uint8Array
    ) => {
      json += String(chunk);
      return true;
    };

    try {
      printProductResult(result, false);
      printProductResult(result, true);
    } finally {
      console.log = oldLog;
      process.stdout.write = oldWrite;
    }

    assert.match(
      text,
      /Workspace state\s+QUARANTINED/
    );

    assert.match(
      text,
      /Recovery outcome\s+ROLLBACK_FAILED/
    );

    assert.match(
      text,
      /Recovery rename\s+WORKING_QUARANTINE recovery/
    );

    assert.match(
      text,
      /Failure report\s+failure-report\.json/
    );

    assert.match(
      json,
      /"workspaceRecovery"/
    );

    assert.match(
      json,
      /"failureReportRelativePath"/
    );

    assert.doesNotMatch(
      text + json,
      /[A-Za-z]:\\Users\\/i
    );

    assert.doesNotMatch(
      text + json,
      /\/home\/[^/]+\//i
    );

    const username = userInfo().username;

    if (username.trim().length > 0) {
      const escapedUsername =
        username.replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&"
        );

      assert.doesNotMatch(
        text + json,
        new RegExp(escapedUsername, "i")
      );
    }
  }
);

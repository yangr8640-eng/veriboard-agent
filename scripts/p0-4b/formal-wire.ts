import assert from "node:assert/strict";

import {
  basename,
  dirname,
  join,
} from "node:path";

import {
  checkedRegular,
  samePath,
  scanTree,
  sha256,
} from "../../apps/project-workspace/src/tree.ts";

import {
  LcedaCliAdapter,

  classifyStrictFormatPayload,

  type LcedaEnvelope,
} from "../../packages/jlc-adapter/src/index.ts";

import type {
  ScopedLcedaAdapter,
  SessionScope,
} from "../../apps/project-workspace/src/index.ts";

import {
  installProbeFence,

  allowedEditorCommand,
} from "./native-fence.ts";

import {
  READ_ONLY_BODIES,
} from "./native-documents.ts";

import {
  collect,
  newEvidence,
  classifyScreening,
} from "./native-screen.ts";

import {
  readOnlyFormatDecision,
} from "./supplement-policy.ts";

import {
  obj,
  array,
  natural,
  readBytes,
  uniqueChild,

  PROTOCOL,

  type Data,
} from "./formal-base.ts";

import type {
  RegistryCase,
} from "./registry.ts";

import type {
  Input,
} from "./formal-oracle.ts";

type BodyKind =
  keyof typeof READ_ONLY_BODIES;

export interface WireRecord {
  kind: string;

  path?: string;

  pass?: string;

  sidSha256?: string;

  state?: string;

  bodySha256?: string;

  args?: Data;

  value?: unknown;

  timeoutMs?: number;
}

export interface WireEvidence {
  calls: WireRecord[];

  accounting: {
    blockedCalls: number;
    editorCliCalls: number;
    gitReads: number;
  };

  policyRejections: number;

  deadlineExceeded: boolean;
}

function parseCli(
  stdout: string
): LcedaEnvelope<unknown> {
  const last = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.startsWith("{") &&
        line.endsWith("}")
    )
    .at(-1);

  const result = obj(
    JSON.parse(last ?? stdout)
  );

  assert.equal(
    result.ok,

    true,

    "EDITOR_ENVELOPE_FAILED"
  );

  return result as LcedaEnvelope<unknown>;
}

function bodyKind(
  body: string
): BodyKind {
  const matches = (
    Object.entries(
      READ_ONLY_BODIES
    ) as Array<[BodyKind, string]>
  ).filter(
    ([, expected]) => expected === body
  );

  assert.equal(
    matches.length,

    1,

    "EDITOR_BODY_NOT_APPROVED"
  );

  return matches[0]![0];
}

export function formatPass(
  args: readonly string[]
): string {
  assert(
    allowedEditorCommand(args) &&

    args[0] === "format",

    "FORMAT_COMMAND_INVALID"
  );

  if (args[4] === "--lenient") {
    return "PRODUCT_LENIENT";
  }

  if (args[5] === "5000") {
    return "PRODUCT_STRICT";
  }

  return args.length === 8
    ? "LENIENT"
    : "STRICT";
}

export function expectedInvocations(
  row: RegistryCase
): Array<{
  kind: BodyKind;

  uuid?: string;

  schematicUuid?: string;
}> {
  if (row.role === "NEGATIVE_CONTROL") {
    return [];
  }

  const output: Array<{
    kind: BodyKind;

    uuid?: string;

    schematicUuid?: string;
  }> = [
    { kind: "inventory" },
  ];

  for (const sch of
    row.reference.schematics
  ) {
    for (const uuid of sch.sampledPages) {
      output.push({
        kind: "page",

        uuid,

        schematicUuid: sch.uuid,
      });
    }

    output.push({
      kind: "schematicDrc",

      uuid: sch.sampledPages.at(-1)!,

      schematicUuid: sch.uuid,
    });
  }

  for (const pcb of row.reference.pcbs) {
    output.push({
      kind: "pcbInventory",

      uuid: pcb.uuid,
    });

    output.push({
      kind: "pcbDrc",

      uuid: pcb.uuid,
    });
  }

  return output;
}

function invokeArgs(
  item: ReturnType<
    typeof expectedInvocations
  >[number],

  input: Input,

  projectUuid: string | null,

  catalogIds: string[]
): Data {
  assert(input.live);

  if (item.kind === "inventory") {
    return {
      projectName:
        input.live.profile.name,

      pageIds:
        input.live.profile.sheets.map(
          (p) => p.uuid
        ),

      pcbIds:
        input.live.profile.pcbs.map(
          (p) => p.uuid
        ),
    };
  }

  assert(
    typeof projectUuid === "string" &&
      projectUuid.length > 0,

    "EDITOR_PROJECT_ID_NOT_ESTABLISHED"
  );

  return {
    projectUuid,

    uuid: item.uuid,

    ...(
      item.schematicUuid !== undefined
        ? {
            schematicUuid:
              item.schematicUuid,
          }

        : {}
    ),

    ...(
      item.kind === "page" ||

      item.kind === "pcbInventory"

        ? { catalogIds }

        : {}
    ),
  };
}

export async function captureWire<T>(
  binary: string,

  work: string,

  row: RegistryCase,

  input: Input,

  catalogIds: string[],

  record: WireEvidence,

  execute: () => Promise<T>
): Promise<T> {
  const prototype =
    LcedaCliAdapter.prototype;

  const original =
    prototype.execRaw;

  const expected =
    expectedInvocations(row);

  const streams = row.screen.streams;

  const priorIds = new Set<string>();

  let beforeOpenList = false;

  let openAttempted = false;

  let ownedSid: string | null = null;

  let activePath: string | null = null;

  let projectUuid: string | null = null;

  let ownedVerified = false;

  let closeRequested = false;

  let confirmed = false;

  let invokeIndex = 0;

  let authorized:
    | readonly string[]
    | null = null;

  const deadline =
    performance.now() +

    PROTOCOL.execution.requestTimeoutMs;

  const fence = installProbeFence(
    binary,

    (args) => {
      if (
        !authorized ||

        args.length !== authorized.length ||

        !args.every(
          (arg, index) =>
            arg === authorized![index]
        )
      ) {
        return false;
      }

      authorized = null;

      return true;
    }
  );

  function check(
    condition: unknown,

    code: string
  ): asserts condition {
    if (!condition) {
      record.policyRejections++;

      throw new Error(code);
    }
  }

  try {
    prototype.execRaw = async function (
      args: string[],

      timeoutMs = 60_000
    ) {
      check(
        samePath(this.binaryPath, binary),

        "EDITOR_BINARY_CHANGED"
      );

      check(
        row.role !== "NEGATIVE_CONTROL",

        "NEGATIVE_CONTROL_EDITOR_ATTEMPT"
      );

      check(
        allowedEditorCommand(args),

        "UNREGISTERED_EDITOR_COMMAND"
      );

      check(
        authorized === null,

        "CONCURRENT_EDITOR_COMMAND"
      );

      const sessionList =
        args[0] === "session" &&
        args[1] === "list";

      const closing =
        args[0] === "session" &&
        args[1] === "close";

      const left = Math.floor(
        deadline - performance.now()
      );

      if (left <= 0) {
        record.deadlineExceeded = true;

        check(
          sessionList || closing,

          "REQUEST_DEADLINE_EXCEEDED"
        );
      }

      let event: WireRecord;

      if (args[0] === "format") {
        check(
          !openAttempted,

          "FORMAT_AFTER_OPEN"
        );

        const root = uniqueChild(
          work,

          /^run-[A-Za-z0-9]{6}$/
        );

        const file = checkedRegular(
          args[3]!
        );

        const path = streams.find(
          (stream) =>
            samePath(
              file,

              join(
                root,

                "working",

                ...stream.path.split("/")
              )
            )
        )?.path;

        check(
          path,

          "FORMAT_TARGET_NOT_REGISTERED"
        );

        event = {
          kind: "format",

          path,

          pass: formatPass(args),
        };
      } else if (args[0] === "open") {
        check(
          !openAttempted &&

          beforeOpenList &&

          !ownedSid,

          "DUPLICATE_OR_UNGUARDED_OPEN"
        );

        const root = uniqueChild(
          work,

          /^run-[A-Za-z0-9]{6}$/
        );

        const copy = uniqueChild(
          root,

          /^read-[a-f0-9-]{36}$/
        );

        const target = checkedRegular(
          args[2]!
        );

        check(
          samePath(dirname(target), copy) &&

          basename(target) ===
            basename(
              row.screen.source.manifest
            ),

          "OPEN_OUTSIDE_DISPOSABLE_COPY"
        );

        assert.deepEqual(
          scanTree(copy),

          row.screen.tree,

          "OPEN_COPY_IDENTITY_DRIFT"
        );

        openAttempted = true;

        activePath = target;

        event = {
          kind: "open",
        };
      } else if (args[0] === "invoke") {
        check(
          ownedSid !== null &&

          args[2] === ownedSid &&

          ownedVerified &&

          !closeRequested,

          "INVOKE_SESSION_NOT_OWNED"
        );

        const body = readBytes(
          args[4]!,

          512 * 1024
        ).toString("utf8");

        let kind: BodyKind;

        try {
          kind = bodyKind(body);
        } catch {
          record.policyRejections++;

          throw new Error(
            "EDITOR_BODY_NOT_APPROVED"
          );
        }

        const item =
          expected[invokeIndex];

        check(
          item &&
            item.kind === kind,

          "NATIVE_INVOCATION_ORDER_DRIFT"
        );

        const actual = obj(
          JSON.parse(args[6]!)
        );

        assert.deepEqual(
          actual,

          invokeArgs(
            item,

            input,

            projectUuid,

            catalogIds
          ),

          "NATIVE_INVOCATION_ARGUMENT_DRIFT"
        );

        const invokeTimeout = Number(args[8]);

        check(
          Number.isSafeInteger(invokeTimeout) &&

          invokeTimeout > 0 &&

          invokeTimeout <= 240_000,

          "NATIVE_INVOCATION_TIMEOUT_INVALID"
        );

        invokeIndex++;

        event = {
          kind,

          sidSha256: sha256(ownedSid),

          args: actual,

          bodySha256: sha256(body),

          timeoutMs: invokeTimeout,
        };
      } else if (closing) {
        check(
          ownedVerified &&

          ownedSid !== null &&

          args[3] === ownedSid &&

          !closeRequested,

          "CLOSE_SESSION_NOT_OWNED"
        );

        closeRequested = true;

        event = {
          kind: "close",

          sidSha256:
            sha256(ownedSid),
        };
      } else if (sessionList) {
        event = {
          kind: "list",
        };
      } else if (args[0] === "--help") {
        event = {
          kind: "version",
        };
      } else if (args[0] === "mode") {
        event = {
          kind: "mode",
        };
      } else {
        check(
          args[0] === "doctor",

          "UNREGISTERED_EDITOR_COMMAND"
        );

        event = {
          kind: "doctor",
        };
      }

      record.calls.push(event);

      check(
        record.calls.length <= 4096,

        "EDITOR_CALL_LIMIT"
      );

      authorized = [...args];

      let raw: Awaited<
        ReturnType<typeof original>
      >;

      try {
        raw = await original.call(
          this,

          args,

          sessionList || closing
            ? timeoutMs

            : Math.max(
                1,

                Math.min(timeoutMs, left)
              )
        );
      } finally {
        authorized = null;
      }

      check(
        raw.exitCode === 0,

        "EDITOR_PROCESS_EXIT_FAILED"
      );

      if (event.kind === "version") {
        const banner = raw.stdout
          .split(/\r?\n/)
          .find((line) => line.trim())
          ?.trim();

        check(
          banner === PROTOCOL.editor.version,

          "EDITOR_VERSION_DRIFT"
        );

        event.value = banner;

        return raw;
      }

      const envelope = parseCli(
        raw.stdout
      );

      assert(envelope.ok);

      const value = envelope.value;

      if (sessionList) {
        const sessions = array(value);

        if (!openAttempted) {
          for (const session of sessions) {
            check(
              typeof session.sessionId ===
                "string" &&

              session.sessionId.length > 0,

              "SESSION_LIST_INVALID"
            );

            priorIds.add(session.sessionId);
          }

          beforeOpenList = true;

          event.state = "BEFORE_OPEN";
        } else {
          check(
            ownedSid !== null,

            "SESSION_OPEN_RESPONSE_MISSING"
          );

          const own = sessions.filter(
            (s) =>
              s.sessionId === ownedSid
          );

          event.sidSha256 =
            sha256(ownedSid);

          if (!closeRequested) {
            check(
              own.length === 1 &&

              own[0].origin === "cli" &&

              own[0].headless === true &&

              own[0].status === "alive" &&

              typeof own[0].path ===
                "string" &&

              activePath !== null &&

              samePath(
                checkedRegular(own[0].path),

                activePath
              ),

              "SESSION_OWNERSHIP_UNPROVEN"
            );

            ownedVerified = true;

            event.state = "OWNED_ALIVE";
          } else {
            const closed =
              own.length > 0 &&

              own.every(
                (s) =>
                  s.status === "closed" &&

                  s.origin !== "user" &&

                  s.headless === true
              );

            event.state =
              closed
                ? "CONFIRMED_CLOSED"
                : "CLOSE_PENDING";

            if (closed) confirmed = true;
          }
        }
      } else if (event.kind === "open") {
        const opened = obj(value);

        check(
          typeof opened.sessionId ===
            "string" &&

          opened.sessionId.length > 0 &&

          !priorIds.has(opened.sessionId) &&

          opened.headless === true &&

          opened.origin !== "user",

          "OPEN_SESSION_ID_REJECTED"
        );

        ownedSid = String(
          opened.sessionId
        );

        event.sidSha256 =
          sha256(ownedSid);
      } else if (event.kind === "close") {
        event.state = "CLOSE_ACCEPTED";
      } else if (event.kind === "doctor") {
        const health = obj(value);

        check(
          health.connected === true &&

          health.versionMatch === true &&

          typeof health.bridgeVersion ===
            "string" &&

          /^4\.1\.128(?:\.eafc08c8)?$/
            .test(health.bridgeVersion),

          "BRIDGE_IDENTITY_DRIFT"
        );

        event.value = {
          connected: true,

          versionMatch: true,

          bridgeVersion:
            health.bridgeVersion,
        };
      } else if (event.kind === "mode") {
        const mode = obj(value);

        check(
          mode.mode ===
            PROTOCOL.editor.runMode,

          "EDITOR_MODE_DRIFT"
        );

        event.value = mode.mode;
      } else {
        event.value = value;

        if (event.kind === "inventory") {
          const inventory = obj(value);

          check(
            typeof inventory.projectUuid ===
              "string" &&

            inventory.projectUuid.length > 0,

            "EDITOR_PROJECT_ID_MISSING"
          );

          projectUuid =
            inventory.projectUuid;
        }
      }

      return raw;
    };

    const result = await execute();

    if (performance.now() > deadline) {
      record.deadlineExceeded = true;
    }

    if (row.role !== "NEGATIVE_CONTROL") {
      assert(
        openAttempted &&

        ownedVerified &&

        closeRequested &&

        confirmed,

        "FORMAL_SESSION_NOT_CLOSED"
      );

      assert.equal(
        invokeIndex,

        expected.length,

        "FORMAL_READ_SEQUENCE_INCOMPLETE"
      );
    }

    return result;
  } finally {
    prototype.execRaw = original;

    record.accounting =
      fence.snapshot();

    fence.restore();
  }
}

export async function verifyWire(
  wire: WireEvidence,

  row: RegistryCase,

  input: Input,

  report: Data,

  catalogIds: string[]
): Promise<void> {
  const calls = array(wire.calls) as
    WireRecord[];

  assert.deepEqual(
    wire.accounting,

    {
      blockedCalls: 0,

      editorCliCalls: calls.length,

      gitReads: 0,
    },

    "WIRE_ACCOUNTING_MISMATCH"
  );

  assert.equal(
    wire.policyRejections,

    0,

    "WIRE_POLICY_REJECTION"
  );

  assert.equal(
    wire.deadlineExceeded,

    false,

    "WIRE_REQUEST_TIMEOUT"
  );

  if (row.role === "NEGATIVE_CONTROL") {
    assert.deepEqual(
      calls,

      [],

      "NEGATIVE_CONTROL_EDITOR_CALL"
    );

    return;
  }

  const lifecycle = array(
    report.lifecycle
  );

  assert.equal(lifecycle.length, 1);

  const sid = lifecycle[0].sessionId;

  assert(
    typeof sid === "string" &&
      sid.length > 0
  );

  const sidHash = sha256(sid);

  const expected =
    expectedInvocations(row);

  let opened = false;

  let verifiedLive = false;

  let closing = false;

  let closed = false;

  let listedBefore = false;

  let checkedHealth = false;

  let versions = 0;

  let modes = 0;

  const formatCalls: WireRecord[] = [];

  const invocations: WireRecord[] = [];

  const bodyNames = new Set<string>(
    Object.keys(READ_ONLY_BODIES)
  );

  for (const event of calls) {
    assert(
      !closed,

      "CLI_CALL_AFTER_CONFIRMED_CLOSE"
    );

    if (event.kind === "list") {
      if (!opened) {
        assert.equal(
          event.state,

          "BEFORE_OPEN"
        );

        listedBefore = true;
      } else {
        assert.equal(
          event.sidSha256,

          sidHash
        );

        if (!closing) {
          assert.equal(
            event.state,

            "OWNED_ALIVE"
          );

          verifiedLive = true;
        } else {
          assert(
            event.state === "CLOSE_PENDING" ||

            event.state === "CONFIRMED_CLOSED"
          );

          if (
            event.state === "CONFIRMED_CLOSED"
          ) {
            closed = true;
          }
        }
      }

      continue;
    }

    if (event.kind === "open") {
      assert(!opened && listedBefore);

      assert.equal(
        event.sidSha256,

        sidHash
      );

      opened = true;

      continue;
    }

    if (event.kind === "close") {
      assert(
        opened &&
          verifiedLive &&
          !closing
      );

      assert.equal(
        event.sidSha256,

        sidHash
      );

      assert.equal(
        event.state,

        "CLOSE_ACCEPTED"
      );

      closing = true;

      continue;
    }

    assert(!closing);

    if (event.kind === "version") {
      assert(!opened);

      assert.equal(
        event.value,

        PROTOCOL.editor.version
      );

      versions++;

      continue;
    }

    if (event.kind === "mode") {
      assert.equal(
        event.value,

        PROTOCOL.editor.runMode
      );

      if (modes === 0) {
        assert(!opened);
      } else {
        assert(opened && verifiedLive);
      }

      modes++;

      continue;
    }

    if (event.kind === "doctor") {
      assert(
        opened &&
          verifiedLive &&
          !checkedHealth
      );

      const health = obj(event.value);

      assert.equal(health.connected, true);

      assert.equal(health.versionMatch, true);

      assert.match(
        health.bridgeVersion,

        /^4\.1\.128(?:\.eafc08c8)?$/
      );

      checkedHealth = true;

      continue;
    }

    if (event.kind === "format") {
      assert(!opened);

      formatCalls.push(event);

      continue;
    }

    assert(
      bodyNames.has(event.kind) &&

      opened &&

      verifiedLive &&

      checkedHealth,

      "UNEXPECTED_WIRE_COMMAND"
    );

    assert.equal(
      event.sidSha256,

      sidHash
    );

    invocations.push(event);
  }

  assert.equal(versions, 1);

  assert.equal(modes, 2);

  assert(
    checkedHealth &&

    listedBefore &&

    opened &&

    closing &&

    closed,

    "WIRE_SESSION_NOT_CONFIRMED"
  );

  let cursor = 0;

  for (const stream of
    report.format.streams as Data[]
  ) {
    const strict = formatCalls[cursor++];

    const lenient = formatCalls[cursor++];

    assert(strict && lenient);

    assert.equal(
      strict.path,

      stream.path
    );

    assert.equal(
      lenient.path,

      stream.path
    );

    assert.equal(strict.pass, "STRICT");

    assert.equal(lenient.pass, "LENIENT");

    const s = {
      ok: true as const,

      value: strict.value,
    };

    const l = {
      ok: true as const,

      value: lenient.value,
    };

    assert.deepEqual(
      readOnlyFormatDecision(s, l),

      stream.observation,

      "RAW_FORMAT_EVIDENCE_MISMATCH"
    );

    assert.deepEqual(
      classifyStrictFormatPayload(
        stream.path,

        s,

        l
      ),

      stream.strictProduct,

      "STRICT_PRODUCT_FORMAT_MISMATCH"
    );

    for (const raw of [
      strict.value,
      lenient.value,
    ]) {
      const p = obj(raw);

      const summary = obj(p.summary);

      for (const field of [
        "truncated",

        "hasMore",

        "problemsTruncated",
      ]) {
        assert.notEqual(p[field], true);

        assert.notEqual(
          summary[field],

          true
        );
      }
    }
  }

  const strictProduct =
    report.format.strictProductFormat;

  if (strictProduct !== null) {
    assert.equal(strictProduct.passed, true);

    assert.equal(
      strictProduct.streams.length,

      row.screen.streams.length
    );

    for (const stream of
      strictProduct.streams as Data[]
    ) {
      const strict = formatCalls[cursor++];

      assert(strict);

      assert.equal(
        strict.pass,

        "PRODUCT_STRICT"
      );

      assert.equal(
        strict.path,

        stream.relativePath
      );

      const s = {
        ok: true as const,

        value: strict.value,
      };

      let l:
        | LcedaEnvelope<unknown>
        | undefined;

      if (obj(strict.value).ok !== true) {
        const lenient =
          formatCalls[cursor++];

        assert(lenient);

        assert.equal(
          lenient.pass,

          "PRODUCT_LENIENT"
        );

        assert.equal(
          lenient.path,

          stream.relativePath
        );

        l = {
          ok: true,

          value: lenient.value,
        };
      }

      const classified =
        classifyStrictFormatPayload(
          stream.relativePath,

          s,

          l
        );

      assert.equal(
        classified.passed,

        true
      );

      assert.equal(
        classified.mode,

        stream.mode
      );
    }
  }

  assert.equal(
    cursor,

    formatCalls.length,

    "EXTRA_FORMAT_CALL"
  );

  assert.equal(
    invocations.length,

    expected.length,

    "WIRE_INVOCATION_COUNT_DRIFT"
  );

  let next = 0;

  const replay = {
    async invokeCode(
      actualSid: string,

      body: string,

      options: {
        args?: Data;
      }
    ) {
      assert.equal(actualSid, sid);

      const event =
        invocations[next];

      const registered =
        expected[next];

      assert(event && registered);

      next++;

      assert.equal(
        event.kind,

        registered.kind
      );

      assert.equal(
        bodyKind(body),

        registered.kind
      );

      assert.equal(
        event.bodySha256,

        sha256(body)
      );

      assert.deepEqual(
        event.args,

        options.args,

        "WIRE_REPLAY_ARGUMENT_MISMATCH"
      );

      assert(
        natural(event.timeoutMs) > 0 &&

        natural(event.timeoutMs) <= 240_000
      );

      return {
        ok: true as const,

        value:
          structuredClone(event.value),
      };
    },
  };

  const scope = {
    sid,

    async assertLive() {
      assert(verifiedLive && closed);
    },
  };

  const reconstructed = newEvidence();

  // 只将原生响应记录交给冻结的独立读取器。
  // 不启动 EDA，不调用产品工程服务。
  await collect(
    replay as unknown as ScopedLcedaAdapter,

    scope as unknown as SessionScope,

    input,

    [...catalogIds],

    reconstructed,

    performance.now() + 120_000
  );

  assert.equal(
    next,

    invocations.length
  );

  assert.deepEqual(
    reconstructed,

    report.nativeObservation,

    "RAW_NATIVE_RECONSTRUCTION_MISMATCH"
  );

  assert(input.live);

  assert.deepEqual(
    classifyScreening(
      reconstructed,

      input.live.profile,

      input.profile
    ),

    report.measurement,

    "RAW_MEASUREMENT_RECONSTRUCTION_MISMATCH"
  );
}

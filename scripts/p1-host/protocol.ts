import assert from "node:assert/strict";

import {
  parseStrictExternalJson,
} from "../../apps/runtime/external.ts";

export type Row = Record<string, any>;

export const BASELINE =
  "ebda7a65183999028340b4ceae558bf619e00e07";

export const HOST_VERSION = "0.179.0";

export const EDITOR_VERSION = "4.1.128.eafc08c8";

export const TOOL_NAMES = Object.freeze([
  "veriboard_audit",
  "veriboard_doctor",
  "veriboard_migrate",
  "veriboard_repair",
  "veriboard_smt_review",
  "veriboard_support_level",
  "veriboard_verify",
] as const);

export type ToolName = typeof TOOL_NAMES[number];

export const CASES = Object.freeze([
  "H01", "H02", "H03", "H04", "H05", "H06",
  "H07", "H08", "H09", "H10", "H11", "H12",
  "H13", "H14", "H15", "H16", "H17", "H18",
] as const);

export type CaseId = typeof CASES[number];

export const MAX_FRAME = 4 * 1024 * 1024;

export const RPC_TIMEOUT = 1_800_000;

export function object(value: unknown): Row {
  assert(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (
        Object.getPrototypeOf(value) === Object.prototype ||
        Object.getPrototypeOf(value) === null
      ),
    "A1_OBJECT_REQUIRED"
  );

  return value as Row;
}

export function array(value: unknown): any[] {
  assert(Array.isArray(value), "A1_ARRAY_REQUIRED");

  return value;
}

export function natural(value: unknown): number {
  assert(
    typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0,
    "A1_INVALID_COUNT"
  );

  return value;
}

export function digest(value: unknown): string {
  assert(
    typeof value === "string" &&
      /^[a-f0-9]{64}$/.test(value),
    "A1_INVALID_DIGEST"
  );

  return value;
}

export function exactKeys(
  value: unknown,
  expected: readonly string[]
): Row {
  const row = object(value);

  assert.deepEqual(
    Object.keys(row).sort(),
    [...expected].sort(),
    "A1_FIELD_SET"
  );

  return row;
}

export function strictJson(text: string): unknown {
  assert(
    !text.startsWith("\uFEFF"),
    "A1_UNEXPECTED_BOM"
  );

  return parseStrictExternalJson(text);
}

export function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class NdjsonFrames {
  #buffer = Buffer.alloc(0);

  #failed = false;

  push(chunk: Uint8Array): Row[] {
    assert(!this.#failed, "A1_DECODER_HALTED");

    const frames: Row[] = [];

    try {
      let start = 0;

      while (start < chunk.byteLength) {
        const split = chunk.indexOf(10, start);

        const end = split < 0
          ? chunk.byteLength
          : split;

        const part = chunk.subarray(start, end);

        assert(
          this.#buffer.length + part.byteLength <=
            MAX_FRAME + 1,
          "A1_RPC_FRAME_LIMIT"
        );

        if (part.byteLength > 0) {
          this.#buffer = Buffer.concat([
            this.#buffer,
            part,
          ]);
        }

        if (split < 0) break;

        let line = this.#buffer;

        this.#buffer = Buffer.alloc(0);

        if (line.at(-1) === 13) {
          line = line.subarray(0, -1);
        }

        assert(
          line.length <= MAX_FRAME,
          "A1_RPC_FRAME_LIMIT"
        );

        if (line.length > 0) {
          const text = new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
          }).decode(line);

          frames.push(
            object(strictJson(text))
          );
        }

        start = split + 1;
      }

      return frames;
    } catch (error) {
      this.#failed = true;
      throw error;
    }
  }

  finish(): void {
    assert(
      !this.#failed && this.#buffer.length === 0,
      "A1_RPC_TRUNCATED_FRAME"
    );
  }
}

export function classifyFrame(
  frame: Row
): "notification" | "response" {
  const hasId = Object.hasOwn(frame, "id");

  const hasMethod = Object.hasOwn(frame, "method");

  const hasResult = Object.hasOwn(frame, "result");

  const hasError = Object.hasOwn(frame, "error");

  if (!hasId) {
    assert(
      hasMethod &&
        typeof frame.method === "string" &&
        frame.method.length > 0 &&
        !hasResult &&
        !hasError,
      "A1_INVALID_NOTIFICATION"
    );

    return "notification";
  }

  assert(
    !hasMethod &&
      Number.isSafeInteger(frame.id) &&
      frame.id > 0 &&
      hasResult !== hasError,
    "A1_INVALID_RPC_RESPONSE"
  );

  return "response";
}

export function rpcResult(frame: Row): Row {
  assert.equal(classifyFrame(frame), "response");

  assert(
    Object.hasOwn(frame, "result") &&
      !Object.hasOwn(frame, "error"),
    "A1_RPC_RESULT_REQUIRED"
  );

  return object(frame.result);
}

export function schemaRejection(
  frame: Row,
  expected: "PREVIEW_REQUIRED" | "ALIAS_REQUIRED"
): void {
  assert.equal(classifyFrame(frame), "response");

  const error = object(frame.error);

  assert.equal(error.code, -32602, "A1_SCHEMA_RPC_CODE");

  assert.equal(
    error.message,
    expected,
    "A1_SCHEMA_REJECTION_REASON"
  );

  assert(
    !Object.hasOwn(frame, "result"),
    "A1_SCHEMA_RESULT_CONFLICT"
  );
}

export function toolResult(
  frame: Row,
  expectedError = false
): Row {
  const result = rpcResult(frame);

  assert.equal(
    result.isError,
    expectedError,
    "A1_TOOL_ERROR_FLAG"
  );

  const content = array(result.content);

  assert.equal(content.length, 1, "A1_CONTENT_COUNT");

  const first = object(content[0]);

  assert.equal(first.type, "text");

  assert.equal(typeof first.text, "string");

  const decoded = object(strictJson(first.text));

  const structured = object(result.structuredContent);

  assert.deepEqual(
    plain(decoded),
    plain(structured),
    "A1_STRUCTURED_CONTENT_CONFLICT"
  );

  assert.equal(
    structured.hardwareRelease,
    "HOLD",
    "A1_HARDWARE_RELEASE"
  );

  assert(
    structured.responseTruncated !== true,
    "A1_TRUNCATED_TOOL_RESULT"
  );

  return structured;
}

export function readOnlyRejection(frame: Row): void {
  const result = toolResult(frame, true);

  assert.deepEqual(
    plain(result),
    {
      status: "MCP_TOOL_ERROR",
      error: "SERVER_READ_ONLY",
      hardwareRelease: "HOLD",
    },
    "A1_READ_ONLY_REJECTION"
  );
}

export function verifyDiscovery(frame: Row): ToolName[] {
  const result = rpcResult(frame);

  assert.equal(result.nextCursor, null, "A1_DISCOVERY_PAGINATION");

  const services = array(result.data);

  assert.equal(services.length, 1, "A1_SERVICE_COUNT");

  const service = object(services[0]);

  assert.equal(service.name, "veriboard");

  assert.equal(service.authStatus, "unsupported");

  assert.equal(service.toolsError, null);

  assert.equal(service.httpUrl, null);

  assert.equal(service.pluginId, null);

  assert.equal(service.serverInfo?.name, "veriboard");

  assert.equal(service.serverInfo?.version, "1.0.0");

  assert.equal(
    service.serverCapabilities?.tools?.listChanged,
    false
  );

  const tools = object(service.tools);

  const names = Object.keys(tools).sort();

  assert.deepEqual(
    names,
    [...TOOL_NAMES],
    "A1_TOOL_SET"
  );

  let readOnly = 0;

  for (const name of TOOL_NAMES) {
    const tool = object(tools[name]);

    assert.equal(tool.name, name);

    assert(
      typeof tool.description === "string" &&
        tool.description.length > 0,
      "A1_TOOL_DESCRIPTION"
    );

    const schema = object(tool.inputSchema);

    assert.equal(schema.type, "object");

    assert.equal(schema.additionalProperties, false);

    object(schema.properties);

    const mutation =
      name === "veriboard_repair" ||
      name === "veriboard_migrate";

    const annotations = object(tool.annotations);

    assert.equal(annotations.readOnlyHint, !mutation);

    assert.equal(annotations.destructiveHint, mutation);

    assert.equal(annotations.idempotentHint, false);

    assert.equal(annotations.openWorldHint, false);

    if (!mutation) readOnly++;
  }

  assert.equal(readOnly, 5);

  return [...TOOL_NAMES];
}

export function nativeZero(value: unknown): void {
  const native = object(value);

  for (const key of [
    "schDrc",
    "pcbDrc",
    "ratlines",
  ]) {
    assert.deepEqual(
      plain(object(native[key])),
      {
        state: "MEASURED",
        value: 0,
        reason: null,
      },
      "A1_NATIVE_NOT_MEASURED_ZERO"
    );
  }

  for (const key of [
    "schWarningsIncluded",
    "strictPcbPassed",
    "passed",
    "complete",
  ]) {
    assert.equal(
      native[key],
      true,
      "A1_NATIVE_INCOMPLETE"
    );
  }
}

export function verifyModels(result: Row): void {
  assert.equal(result.modelCalls, 0, "A1_MODEL_CALLS");

  assert.equal(
    result.externalModelCalls,
    0,
    "A1_EXTERNAL_MODEL_CALLS"
  );

  assert.equal(result.hardwareRelease, "HOLD");
}

export function verifySessions(
  result: Row,
  seen: Set<string>,
  expected: number
): void {
  const opened = natural(result.openedHeadlessSessions);

  const closed = natural(result.confirmedClosedSessions);

  const hashes = array(result.sessionSha256);

  assert.equal(opened, expected, "A1_SESSION_COUNT");

  assert.equal(closed, opened, "A1_SESSION_NOT_CLOSED");

  assert.equal(hashes.length, opened, "A1_SESSION_LEDGER");

  for (const raw of hashes) {
    const hash = digest(raw);

    assert(!seen.has(hash), "A1_SESSION_REUSED");

    seen.add(hash);
  }
}

export function verifyProject(
  result: Row,
  expectedAlias: string,
  expectedTree: string,
  expectedStatus: "PASS" | "NO_CHANGE" | "DRY_RUN",
  seen: Set<string>
): void {
  verifyModels(result);

  assert.equal(result.project, expectedAlias);

  assert.equal(
    result.originalTreeSha256,
    digest(expectedTree),
    "A1_PROJECT_TREE"
  );

  assert.equal(result.originalChangedBytes, 0);

  assert.equal(result.status, expectedStatus);

  assert.equal(result.modelRequested, "off");

  assert.equal(result.applied, false);

  assert.equal(result.publicationCount, 0);

  assert.equal(result.denialStage, null);

  assert.equal(result.support?.level, "L4");

  assert.equal(result.support?.copperLayers, 2);

  assert.equal(
    result.support?.autoMutationAllowed,
    true,
    "A1_SUPPORT_DOMAIN"
  );

  digest(result.semanticSha256);

  nativeZero(result.native);

  verifySessions(result, seen, 1);

  for (const key of [
    "resultProject",
    "resultTreeSha256",
    "resultDirectoryRelative",
    "executedOpIds",
  ]) {
    assert(
      !Object.hasOwn(result, key),
      "A1_UNEXPECTED_PUBLICATION"
    );
  }
}

export function verifyPreview(result: Row) {
  assert.equal(result.status, "DRY_RUN");

  assert.equal(result.dryRun, true);

  assert.equal(result.applied, false);

  assert.equal(result.applyEnabled, false);

  assert.equal(result.requiresReconfirmation, false);

  assert.equal(result.previousPlanSha256, null);

  const quote = object(result.quote);

  assert.equal(quote.winnerLdo, "C5446");

  assert.equal(quote.totalMicro, 271_384_200);

  assert.equal(quote.batch, 5);

  assert.equal(quote.quoteIsLive, false);

  const preview = object(result.preview);

  digest(preview.previewId);

  assert.equal(
    digest(preview.planSha256),
    digest(result.planSha256)
  );

  digest(result.constraintsSha256);

  const ids = array(preview.selectedOpIds);

  const operations = array(result.operations);

  assert(
    ids.length > 0 &&
      ids.length <= 256 &&
      ids.length === operations.length,
    "A1_PREVIEW_OPERATION_COUNT"
  );

  const selected = ids.map((value) => {
    assert(
      typeof value === "string" &&
        /^op_[a-f0-9]{64}$/.test(value),
      "A1_OPERATION_ID"
    );

    return value;
  });

  assert.equal(new Set(selected).size, selected.length);

  const issued = operations.map((value) => {
    const operation = object(value);

    assert.equal(operation.executable, true);

    assert.equal(operation.reversible, true);

    return operation.opId;
  });

  assert.deepEqual(
    [...issued].sort(),
    [...selected].sort(),
    "A1_PREVIEW_OPERATION_SET"
  );

  assert(
    operations.some((value) =>
      array(object(value).targetRef).includes("U1")
    ),
    "A1_REGULATOR_OPERATION_MISSING"
  );

  return {
    previewId: preview.previewId as string,
    planSha256: preview.planSha256 as string,
    selectedOpIds: selected,
  };
}

import assert from "node:assert/strict";

import {
  mkdirSync,
  lstatSync,
} from "node:fs";

import {
  createHash,
  randomUUID,
} from "node:crypto";

import {
  createReadStream,
} from "node:fs";

import {
  dirname,
  join,
} from "node:path";

import {
  checkedDirectory,
  checkedRegular,
  samePath,
  sha256,
} from "../../apps/project-workspace/src/tree.ts";

import {
  engineeringService,

  loadProductCatalog,

  type EngineeringResult,
} from "../../apps/engineering-service/src/index.ts";

import {
  resolveLcedaBinary,

  LcedaCliAdapter,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  READ_ONLY_BODIES as PRODUCT_BODIES,
} from "../../apps/engineering-service/src/diagnostic-documents.ts";

import {
  READ_ONLY_BODIES as FROZEN_BODIES,
} from "./native-documents.ts";

import {
  FIRST,
  FORMAL_PARENT,

  PROTOCOL,
  REQUESTS,

  boundary,
  privacyGate,

  caseFor,
  hashJson,
  indexName,
  issuedPlan,
  parseLocations,
  put,
  requestOptions,
  safeCode,
  uniqueChild,

  verifyPopulation,
  verifySource,

  type Data,
  type EffectiveRequest,
  type Locations,
} from "./formal-base.ts";

import {
  oracleInput,
  verifyScratch,
  verifySafety,
} from "./formal-oracle.ts";

import {
  captureWire,

  type WireEvidence,
} from "./formal-wire.ts";

import {
  controlEvidence,
} from "./formal-controls.ts";

async function binaryDigest(
  path: string
): Promise<string> {
  const file = checkedRegular(path);

  const hash = createHash("sha256");

  for await (
    const chunk of createReadStream(file)
  ) {
    hash.update(chunk);
  }

  return hash.digest("hex");
}

async function editorState(
  binary: string
) {
  const adapter = new LcedaCliAdapter(
    binary
  );

  const version =
    await adapter.getVersionBanner();

  const mode = await adapter.queryMode();

  const inventory = await adapter.listSessions();

  assert.equal(
    version,

    PROTOCOL.editor.version
  );

  assert(
    mode.ok &&

    mode.value.mode ===
      PROTOCOL.editor.runMode,

    "FORMAL_EDITOR_MODE_INVALID"
  );

  assert(
    inventory.ok &&

    Array.isArray(inventory.value),

    "FORMAL_SESSION_INVENTORY_UNAVAILABLE"
  );

  const alive = inventory.value.filter(
    (s) => s.status !== "closed"
  );

  assert(
    alive.every(
      (s) =>
        s.origin === "user" &&

        typeof s.sessionId === "string" &&

        s.sessionId.length > 0
    ),

    "PREEXISTING_CLI_OR_UNKNOWN_SESSION"
  );

  return {
    version,

    mode: mode.value.mode,

    activeUserSessions:
      alive.length,

    userSessionSetSha256:
      hashJson(
        alive.map(
          (s) => sha256(s.sessionId)
        ).sort()
      ),

    activeCliSessions: 0,
  };
}

export async function preflight(
  locations: Locations
) {
  const frozen = boundary();

  const privacy = privacyGate();

  assert.deepEqual(
    PRODUCT_BODIES,

    FROZEN_BODIES,

    "PRODUCT_NATIVE_BODIES_DRIFT"
  );

  const population =
    verifyPopulation(locations);

  const controls =
    controlEvidence(locations);

  const catalog =
    await loadProductCatalog();

  assert.equal(
    catalog.digest,

    PROTOCOL.catalogDigest
  );

  assert.equal(
    catalog.devices.size,

    61
  );

  const catalogIds = [
    ...catalog.devices.keys(),
  ].sort();

  const binary = checkedRegular(
    resolveLcedaBinary(
      process.env.LCEDA_PRO_BIN
    )
  );

  const editor = await editorState(
    binary
  );

  const editorSha256 =
    await binaryDigest(binary);

  return {
    frozen,
    privacy,
    population,
    controls,

    catalogIds,

    binary,

    editor,

    editorSha256,
  };
}

async function dispatch(
  effective: EffectiveRequest,

  project: string,

  out: string,

  bin: string
): Promise<EngineeringResult> {
  const common = {
    project,

    out,

    bin,

    llm: "off" as const,
  };

  switch (effective.command) {
    case "audit":
      return engineeringService.audit(
        common
      );

    case "verify":
      return engineeringService.verify(
        common
      );

    case "repair":
      return engineeringService.repair({
        ...common,

        dryRun:
          effective.dryRun,

        ...(
          effective.planSha256 !== undefined
            ? {
                planSha256:
                  effective.planSha256,
              }

            : {}
        ),
      });

    case "migrate":
      return engineeringService.migrate({
        ...common,

        dryRun: true,

        batch: 100,

        outOfStock: [],
      });
  }
}

export async function accept(
  locations: Locations
): Promise<void> {
  const checked = await preflight(
    locations
  );

  checkedDirectory(
    FORMAL_PARENT,

    true
  );

  assert(
    !lstatSync(FIRST, {
      throwIfNoEntry: false,
    }),

    "FORMAL_FIRST_ATTEMPT_ALREADY_EXISTS"
  );

  // 独占申请正式批次。
  mkdirSync(
    FIRST,

    { mode: 0o700 }
  );

  const root =
    checkedDirectory(FIRST);

  const runId = randomUUID();

  const startedAtIso =
    new Date().toISOString();

  const seenSessions = new Set<string>();

  const workspaces = new Set<string>();

  const receipts: string[] = [];

  let currentIndex = -1;

  let stage = "INITIALIZE";

  let priorPlan: string | null = null;

  let priorRequestId: string | null = null;

  try {
    const controlsSha256 = put(
      root,

      "controls.json",

      checked.controls
    );

    const header = {
      schema: "vb-p04b-formal-header-v1",

      runId,

      startedAtIso,

      node: process.versions.node,

      platform: process.platform,

      frozen: checked.frozen,

      locations,

      editor: checked.editor,

      editorSha256:
        checked.editorSha256,

      population:
        checked.population,

      controlsSha256,

      catalogDigest:
        PROTOCOL.catalogDigest,

      catalogIds:
        checked.catalogIds,

      expectedRequests:
        REQUESTS.length,

      originalQuotaSatisfied: false,

      hardwareRelease: "HOLD",
    };

    const headerSha256 = put(
      root,

      "header.json",

      header
    );

    let previous = headerSha256;

    for (let i = 0; i < REQUESTS.length; i++) {
      currentIndex = i;

      const request = REQUESTS[i]!;

      const row = caseFor(request);

      const name = indexName(i);

      const directory = join(
        root,

        name
      );

      mkdirSync(
        directory,

        { mode: 0o700 }
      );

      const work = join(
        directory,

        "work"
      );

      stage = "SOURCE_BEFORE";

      const source = verifySource(
        locations,

        row
      );

      const input = oracleInput(
        dirname(source.manifestPath),

        row
      );

      if (request.action === "repair-apply") {
        assert.equal(
          priorRequestId,

          request.approval?.priorRequestId,

          "PREVIEW_APPLY_CHAIN_BROKEN"
        );
      }

      const effective = requestOptions(
        request,

        request.action === "repair-apply"
          ? priorPlan
          : null
      );

      const requestRecord = {
        schema: "vb-p04b-formal-request-v1",

        runId,

        index: i,

        requestId:
          request.requestId,

        previousSha256: previous,

        sourceTreeSha256:
          source.treeSha256,

        protocolRequestSha256:
          hashJson(request),

        effective,

        startedAtIso:
          new Date().toISOString(),
      };

      stage = "RECORD_REQUEST";

      const requestSha256 = put(
        directory,

        "request.json",

        requestRecord
      );

      console.error(
        "[P0-4B] " +

        name + "/075 " +

        request.requestId
      );

      const wire: WireEvidence = {
        calls: [],

        accounting: {
          blockedCalls: 0,

          editorCliCalls: 0,

          gitReads: 0,
        },

        policyRejections: 0,

        deadlineExceeded: false,
      };

      let result: EngineeringResult;

      const started = performance.now();

      stage = "ENGINEERING_SERVICE";

      try {
        result = await captureWire(
          checked.binary,

          work,

          row,

          input,

          checked.catalogIds,

          wire,

          () => dispatch(
            effective,

            source.manifestPath,

            work,

            checked.binary
          )
        );
      } finally {
        // 即使请求失败也要保留已采集调用。
        put(
          directory,

          "calls.json",

          wire
        );
      }

      const elapsedMs = Math.ceil(
        performance.now() - started
      );

      stage = "RECORD_RESPONSE";

      const responseSha256 = put(
        directory,

        "response.json",

        result
      );

      stage = "INTEGRITY_AFTER_REQUEST";

      assert(
        elapsedMs <=
          PROTOCOL.execution.requestTimeoutMs,

        "FORMAL_REQUEST_TIMEOUT"
      );

      assert.equal(
        wire.deadlineExceeded,

        false
      );

      assert.equal(
        wire.accounting.blockedCalls,

        0
      );

      assert.equal(
        wire.policyRejections,

        0
      );

      assert.equal(
        wire.accounting.gitReads,

        0
      );

      assert.equal(
        wire.accounting.editorCliCalls,

        wire.calls.length
      );

      verifySafety(result, request);

      const workspace = uniqueChild(
        work,

        /^run-[A-Za-z0-9]{6}$/
      );

      assert(
        typeof result.workspaceRoot ===
          "string" &&

        samePath(
          workspace,

          result.workspaceRoot
        ),

        "FORMAL_WORKSPACE_MISMATCH"
      );

      const workspaceKey =
        process.platform === "win32"

          ? workspace.toLowerCase()

          : workspace;

      assert(
        !workspaces.has(workspaceKey),

        "FORMAL_WORKSPACE_REUSED"
      );

      workspaces.add(workspaceKey);

      verifyScratch(
        workspace,

        row,

        input,

        result.scratch
      );

      for (const life of
        result.lifecycle as Data[]
      ) {
        assert(
          life.status === "CLOSED" &&

          life.callbackSucceeded === true &&

          life.closeConfirmed === true &&

          typeof life.sessionId === "string" &&

          life.sessionId.length > 0 &&

          !seenSessions.has(life.sessionId),

          "FORMAL_SESSION_IDENTITY_FAILURE"
        );

        seenSessions.add(
          life.sessionId
        );
      }

      const after = verifySource(
        locations,

        row
      );

      assert.deepEqual(
        after,

        source,

        "FORMAL_SOURCE_DRIFT"
      );

      const receipt = {
        schema: "vb-p04b-formal-receipt-v1",

        runId,

        index: i,

        requestId:
          request.requestId,

        previousSha256: previous,

        requestSha256,

        responseSha256,

        callsSha256:
          hashJson(wire),

        sourceBeforeSha256:
          source.treeSha256,

        sourceAfterSha256:
          after.treeSha256,

        elapsedMs,

        finishedAtIso:
          new Date().toISOString(),
      };

      stage = "RECORD_RECEIPT";

      previous = put(
        directory,

        "receipt.json",

        receipt
      );

      receipts.push(previous);

      priorRequestId = request.requestId;

      priorPlan =
        request.action === "repair-dry-run"

          ? issuedPlan(result)

          : null;

      console.error(
        "[P0-4B] " +

        request.requestId + " " +

        result.status + " " +

        String(elapsedMs) + "ms"
      );
    }

    stage = "BATCH_FINAL";

    assert.equal(
      receipts.length,

      REQUESTS.length
    );

    assert.equal(
      workspaces.size,

      75
    );

    assert.equal(
      seenSessions.size,

      65
    );

    assert.deepEqual(
      verifyPopulation(locations),

      checked.population
    );

    assert.deepEqual(
      boundary(),

      checked.frozen
    );

    assert.deepEqual(
      await editorState(checked.binary),

      checked.editor,

      "FINAL_EDITOR_SESSION_SET_CHANGED"
    );

    assert.equal(
      await binaryDigest(
        checked.binary
      ),

      checked.editorSha256,

      "EDITOR_BINARY_DRIFT"
    );

    const completed = {
      schema: "vb-p04b-formal-completed-v1",

      runId,

      startedAtIso,

      finishedAtIso:
        new Date().toISOString(),

      headerSha256,

      controlsSha256,

      receipts,

      lastReceiptSha256:
        previous,

      requestCount:
        receipts.length,

      sessions:
        seenSessions.size,

      workspaces:
        workspaces.size,

      status:
        "CAPTURE_COMPLETE_PENDING_VERIFICATION",

      originalQuotaSatisfied: false,

      hardwareRelease: "HOLD",
    };

    const completedSha256 = put(
      root,

      "completed.json",

      completed
    );

    console.log(
      JSON.stringify({
        runId,

        completedSha256,

        captureComplete: true,

        formallyVerified: false,

        requests: receipts.length,

        sessions: seenSessions.size,

        hardwareRelease: "HOLD",
      }, null, 2)
    );
  } catch (error) {
    const failures: Data[] = [];

    for (const check of [
      () => verifyPopulation(locations),

      () => boundary(),
    ]) {
      try {
        check();
      } catch (secondary) {
        failures.push({
          code: safeCode(secondary),
        });
      }
    }

    put(
      root,

      "failure.json",

      {
        schema:
          "vb-p04b-formal-failure-v1",

        runId,

        stage,

        index: currentIndex,

        requestId:
          REQUESTS[currentIndex]
            ?.requestId ?? null,

        completedRequests:
          receipts.length,

        completedReceipts:
          receipts,

        error: safeCode(error),

        messageSha256:
          sha256(
            error instanceof Error
              ? error.message
              : String(error)
          ),

        secondaryFailures:
          failures,

        finishedAtIso:
          new Date().toISOString(),

        formallyVerified: false,

        hardwareRelease: "HOLD",
      }
    );

    throw error;
  }
}

if (import.meta.main) {
  try {
    await accept(
      parseLocations(
        process.argv.slice(2)
      )
    );
  } catch (error) {
    console.error(
      "[P0-4B FORMAL]",

      safeCode(error)
    );

    process.exitCode = 1;
  }
}

import assert from "node:assert/strict";

import {
  mkdtempSync,
} from "node:fs";

import {
  join,

  relative,
} from "node:path";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  checkedDirectory,

  resolveProject,

  scanTree,

  sha256,

  writePrivate,

  ScopedLcedaAdapter,
} from "../../apps/project-workspace/src/index.ts";

import {
  startMcp,

  type Json,
} from "./mcp-client.ts";

async function userInventory(
  bin: string
) {
  const adapter =
    new ScopedLcedaAdapter(bin);

  const response =
    await adapter.listSessions();

  assert(
    response.ok &&
      Array.isArray(response.value)
  );

  const alive = response.value.filter(
    (s) => s.status !== "closed"
  );

  assert(
    alive.every(
      (s) =>
        s.origin === "user" &&

        Boolean(s.sessionId)
    ),

    "MCP_UNEXPECTED_ACTIVE_CLI_SESSION"
  );

  return alive.map(
    (s) => sha256(s.sessionId)
  ).sort();
}

export async function runMcpE2E(
  argv: readonly string[]
) {
  const values = new Map<string, string>();

  for (
    let i = 0;
    i < argv.length;
    i += 2
  ) {
    const key = argv[i];

    const value = argv[i + 1];

    assert(
      key &&
        [
          "--bin",

          "--faulty",

          "--project-b",

          "--pack-b",
        ].includes(key) &&

        value &&
        !value.startsWith("--") &&

        !values.has(key),

      "MCP_E2E_ARGUMENT_INVALID"
    );

    values.set(key, value);
  }

  assert.equal(
    values.size,

    4,

    "MCP_E2E_ARGUMENT_MISSING"
  );

  const bin = values.get("--bin")!;

  const faulty = resolveProject(
    values.get("--faulty")!
  );

  const supply = resolveProject(
    join(
      ROOT,

      "fixtures",

      "mothers-3c",

      "v1",

      "vb-3c-mother-b03-1797101692686-v0"
    )
  );

  const boardB = resolveProject(
    values.get("--project-b")!
  );

  const packB = checkedDirectory(
    values.get("--pack-b")!
  );

  const sources = [
    faulty.directory,

    supply.directory,

    boardB.directory,

    packB,
  ];

  const baseline =
    sources.map((path) => scanTree(path));

  const parent = checkedDirectory(
    join(
      ROOT,

      ".cache",

      "p1",

      "mcp-e2e"
    ),

    true
  );

  const root = checkedDirectory(
    mkdtempSync(
      join(parent, "run-")
    )
  );

  const before = await userInventory(bin);

  const client = startMcp([
    "--allow-apply",

    "--bin",

    bin,

    "--work-dir",

    join(root, "work"),

    "--project",

    "fault",

    faulty.manifestPath,

    "--project",

    "supply",

    supply.manifestPath,

    "--project",

    "boardB",

    boardB.manifestPath,

    "--pack",

    "fabB",

    packB,
  ]);

  const records: Json[] = [];

  const sessions = new Set<string>();

  const results = new Map<string, string>();

  const passed: string[] = [];

  let publications = 0;

  function record(
    id: string,

    r: Json
  ) {
    assert.equal(
      r.hardwareRelease,

      "HOLD"
    );

    if (r.sessionSha256) {
      assert.equal(
        r.sessionSha256.length,

        r.openedHeadlessSessions
      );

      assert.equal(
        r.openedHeadlessSessions,

        r.confirmedClosedSessions
      );

      for (const hash of r.sessionSha256) {
        assert(
          /^[a-f0-9]{64}$/.test(hash) &&

          !sessions.has(hash),

          "MCP_SESSION_REUSED"
        );

        sessions.add(hash);
      }
    }

    const evidence = {
      id,

      status: r.status,

      isError: r.isError,

      error: r.error ?? null,

      support: r.support ?? null,

      sessions:
        r.openedHeadlessSessions ?? null,

      closed:
        r.confirmedClosedSessions ?? null,

      originalChangedBytes:
        r.originalChangedBytes ?? null,

      publicationCount:
        r.publicationCount ?? null,

      applied:
        typeof r.applied === "boolean"
          ? r.applied
          : null,

      sessionSha256:
        Array.isArray(r.sessionSha256)
          ? [...r.sessionSha256]
          : null,

      boardStatus:
        r.boardStatus ?? null,

      planSha256:
        r.planSha256 ?? null,

      resultTreeSha256:
        r.resultTreeSha256 ?? null,

      quote:
        r.quote ?? null,

      hardwareRelease:
        r.hardwareRelease,
    };

    records.push(evidence);

    passed.push(id);

    console.error("[MCP PASS]", id);

    writePrivate(
      join(root, id + ".json"),

      JSON.stringify(evidence, null, 2) + "\n"
    );
  }

  function protectedResult(
    r: Json,

    expectedTree: string
  ) {
    assert.equal(r.isError, false);

    assert.equal(
      r.originalTreeSha256,

      expectedTree
    );

    assert.equal(r.originalChangedBytes, 0);

    assert.equal(r.externalModelCalls, 0);

    assert.equal(r.modelCalls, 0);

    assert(
      r.openedHeadlessSessions > 0
    );
  }

  function credentials(
    preview: Json
  ) {
    assert(
      preview.preview &&

      /^[a-f0-9]{64}$/.test(
        preview.preview.previewId
      ) &&

      preview.preview.planSha256 ===
        preview.planSha256 &&

      preview.preview.selectedOpIds.length > 0
    );

    return {
      previewId:
        preview.preview.previewId,

      planSha256:
        preview.preview.planSha256,

      selectedOpIds:
        preview.preview.selectedOpIds,
    };
  }

  function published(
    r: Json,

    ids: string[]
  ): string {
    assert.equal(r.status, "PASS");

    assert.equal(r.operationStatus, "PASS");

    assert.equal(r.applied, true);

    assert.equal(r.publicationCount, 1);

    assert.deepEqual(
      [...r.executedOpIds].sort(),

      [...ids].sort()
    );

    assert.match(
      r.resultProject,

      /^result_[a-f0-9]{24}$/
    );

    assert.match(
      r.resultTreeSha256,

      /^[a-f0-9]{64}$/
    );

    const resultDirectory = checkedDirectory(
      join(
        root,

        "work",

        r.resultDirectoryRelative
      )
    );

    assert.equal(
      scanTree(resultDirectory).treeSha256,

      r.resultTreeSha256
    );

    assert(
      !results.has(r.resultProject)
    );

    results.set(
      r.resultProject,

      r.resultTreeSha256
    );

    publications++;

    return r.resultProject;
  }

  try {
    await client.initialize();

    const listing = await client.request(
      "tools/list"
    );

    assert.equal(
      listing.result.tools.length,

      7
    );

    const doctor = await client.call(
      "veriboard_doctor"
    );

    assert.equal(doctor.status, "READY");

    assert.equal(doctor.allowApply, true);

    assert.equal(doctor.runMode, "HALF_OFFLINE");

    assert.equal(
      doctor.cliHeadlessSessions,

      0
    );

    record("T01", doctor);

    const support = await client.call(
      "veriboard_support_level",

      { project: "fault" }
    );

    protectedResult(
      support,

      baseline[0]!.treeSha256
    );

    assert.equal(
      support.support.level,

      "L4"
    );

    assert.equal(
      support.writeAuthorizationIssued,

      false
    );

    record("T02", support);

    const audit = await client.call(
      "veriboard_audit",

      { project: "fault" }
    );

    protectedResult(
      audit,

      baseline[0]!.treeSha256
    );

    assert.equal(audit.status, "BLOCKED");

    assert.equal(
      audit.railWidthFindings.length,

      2
    );

    record("T03", audit);

    const full = await client.call(
      "veriboard_repair",

      { project: "fault" }
    );

    protectedResult(
      full,

      baseline[0]!.treeSha256
    );

    assert.equal(full.status, "DRY_RUN");

    assert.equal(full.applied, false);

    const fullApproval = credentials(full);

    assert.equal(
      fullApproval.selectedOpIds.length,

      2
    );

    const vbus = full.operations.find(
      (op: Json) =>
        op.targetRef.includes("VBUS")
    );

    assert(vbus);

    record("T04", full);

    const rejected = await client.call(
      "veriboard_repair",

      {
        project: "fault",

        ...fullApproval,

        selectedOpIds: [vbus.opId],

        dryRun: false,
      }
    );

    assert.equal(
      rejected.error,

      "SELECTION_REPREVIEW_REQUIRED"
    );

    record("T05", rejected);

    const restricted = await client.call(
      "veriboard_repair",

      {
        project: "fault",

        ...fullApproval,

        selectedOpIds: [vbus.opId],

        dryRun: true,
      }
    );

    protectedResult(
      restricted,

      baseline[0]!.treeSha256
    );

    const restrictedApproval =
      credentials(restricted);

    assert.deepEqual(
      restrictedApproval.selectedOpIds,

      [vbus.opId]
    );

    assert.notEqual(
      restrictedApproval.previewId,

      fullApproval.previewId
    );

    record("T06", restricted);

    const repairRequest = {
      project: "fault",

      ...restrictedApproval,

      dryRun: false,
    };

    const applied = await client.call(
      "veriboard_repair",

      repairRequest
    );

    protectedResult(
      applied,

      baseline[0]!.treeSha256
    );

    const first = published(
      applied,

      [vbus.opId]
    );

    assert.equal(applied.boardStatus, "BLOCKED");

    assert.equal(
      applied.remainingOperationCount,

      1
    );

    record("T07", applied);

    const reused = await client.call(
      "veriboard_repair",

      repairRequest
    );

    assert.equal(
      reused.error,

      "PREVIEW_NOT_FOUND_OR_CONSUMED"
    );

    record("T08", reused);

    const verification = await client.call(
      "veriboard_verify",

      { project: first }
    );

    protectedResult(
      verification,

      results.get(first)!
    );

    assert.equal(
      verification.status,

      "BLOCKED"
    );

    assert.equal(
      verification.railWidthFindings.length,

      1
    );

    assert.equal(
      verification.railWidthFindings[0].net,

      "3V3"
    );

    record("T09", verification);

    const migrationBase = {
      project: "supply",

      batch: 5,

      outOfStock: ["C2891839"],

      envelope: {
        schemaVersion:
          "electrical-envelope-v1",

        provenance:
          "reviewed_contract",

        evidenceId:
          "controlled-mcp-e2e-envelope",

        sourceTreeSha256:
          baseline[1]!.treeSha256,

        vinMinMv: 4900,

        vinMaxMv: 5000,

        continuousMa: 75,

        peakMa: 180,

        ambientC: 25,

        outputRangeMv: [3135, 3465],

        loadAbsoluteMaximumMv: 3600,

        enableRequirement: {
          mode: "always_on",
        },
      },
    };

    const order = await client.call(
      "veriboard_migrate",

      migrationBase
    );

    protectedResult(
      order,

      baseline[1]!.treeSha256
    );

    assert.equal(order.status, "DRY_RUN");

    assert.equal(
      order.quote.winnerLdo,

      "C5446"
    );

    assert.equal(
      order.quote.totalMicro,

      271_384_200
    );

    const orderApproval = credentials(order);

    const regulator = order.operations.find(
      (op: Json) =>
        op.targetRef.includes("U1")
    );

    assert(regulator);

    record("T10", order);

    const reprice = await client.call(
      "veriboard_migrate",

      {
        ...migrationBase,

        ...orderApproval,

        selectedOpIds: [regulator.opId],

        dryRun: true,
      }
    );

    protectedResult(
      reprice,

      baseline[1]!.treeSha256
    );

    assert.equal(
      reprice.requiresReconfirmation,

      true
    );

    assert.notEqual(
      reprice.planSha256,

      order.planSha256
    );

    assert.equal(
      reprice.quote.totalMicro,

      370_430_400
    );

    const repriceApproval =
      credentials(reprice);

    record("T11", reprice);

    const stale = await client.call(
      "veriboard_migrate",

      {
        ...migrationBase,

        ...repriceApproval,

        planSha256: order.planSha256,

        dryRun: false,
      }
    );

    assert.equal(
      stale.error,

      "PREVIEW_BINDING_MISMATCH"
    );

    record("T12", stale);

    const changedBatch = await client.call(
      "veriboard_migrate",

      {
        ...migrationBase,

        ...repriceApproval,

        batch: 6,

        dryRun: false,
      }
    );

    assert.equal(
      changedBatch.error,

      "PREVIEW_BINDING_MISMATCH"
    );

    record("T13", changedBatch);

    const migrated = await client.call(
      "veriboard_migrate",

      {
        ...migrationBase,

        ...repriceApproval,

        dryRun: false,
      }
    );

    protectedResult(
      migrated,

      baseline[1]!.treeSha256
    );

    const migratedAlias = published(
      migrated,

      [regulator.opId]
    );

    assert.equal(
      migrated.boardStatus,

      "PASS"
    );

    record("T14", migrated);

    const verified = await client.call(
      "veriboard_verify",

      {
        project: migratedAlias,
      }
    );

    protectedResult(
      verified,

      results.get(migratedAlias)!
    );

    assert.equal(verified.status, "PASS");

    record("T15", verified);

    const smt = await client.call(
      "veriboard_smt_review",

      {
        project: "boardB",

        manufacturing: "fabB",

        dnpRefs: ["J1"],
      }
    );

    protectedResult(
      smt,

      baseline[2]!.treeSha256
    );

    assert.equal(smt.status, "BLOCKED");

    assert.equal(smt.smtStatus, "PASS");

    assert.equal(
      smt.report.summary.threeWayReconciled,

      true
    );

    assert.equal(
      smt.report.summary.observedSmdPads,

      84
    );

    assert.deepEqual(
      smt.schematicIssues,

      [{
        rule: "ATTRMATCHCODE",

        type: "warn",
      }]
    );

    record("T16", smt);

    assert.equal(publications, 2);

    assert.equal(passed.length, 16);

    assert.equal(
      sessions.size,

      15,

      "MCP_E2E_SESSION_COUNT_CHANGED"
    );

    assert.deepEqual(
      passed,

      Array.from(
        { length: 16 },

        (_, i) =>
          "T" +
          String(i + 1).padStart(2, "0")
      ),

      "MCP_E2E_CASE_ORDER_CHANGED"
    );
  } finally {
    try {
      await client.close();
    } finally {
      for (const [i, directory] of sources.entries()) {
        assert.deepEqual(
          scanTree(directory),

          baseline[i],

          "MCP_E2E_INPUT_DRIFT"
        );
      }

      assert.deepEqual(
        await userInventory(bin),

        before,

        "MCP_USER_GUI_SESSION_SET_CHANGED"
      );

      writePrivate(
        join(root, "progress.json"),

        JSON.stringify({
          passed,

          records,

          confirmedUniqueSessions:
            sessions.size,

          publications,

          sourceTreesRechecked: true,

          hardwareRelease: "HOLD",
        }, null, 2) + "\n"
      );
    }
  }

  console.log(
    JSON.stringify({
      verified: true,

      evidenceDirectory:
        relative(ROOT, root)
          .replaceAll("\\", "/"),

      passed,

      uniqueSessions:
        sessions.size,

      publications,

      externalModelCalls: 0,

      hardwareRelease: "HOLD",
    }, null, 2)
  );
}

if (import.meta.main) {
  await runMcpE2E(
    process.argv.slice(2)
  );
}

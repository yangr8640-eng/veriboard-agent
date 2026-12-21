import assert from "node:assert/strict";

import {
  randomUUID,
} from "node:crypto";

import {
  mkdtempSync,
  readFileSync,
  readdirSync,
} from "node:fs";

import {
  isAbsolute,
  join,
  relative,
} from "node:path";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  successorBoundary,
} from "../p0-4b/formal-base.ts";

import {
  checkedDirectory,
  checkedRegular,
  copyTree,
  resolveProject,
  scanTree,
  sha256,
  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

import {
  ScopedLcedaAdapter,
} from "../../apps/project-workspace/src/index.ts";

import {
  generateMcpConfiguration,
  resolveMcpConfiguration,
} from "../../apps/mcp/src/config.ts";

import {
  twin,
} from "../p1/smt-fixture.ts";

import {
  array,
  BASELINE,
  CASES,
  EDITOR_VERSION,
  object,
  readOnlyRejection,
  schemaRejection,
  toolResult,
  verifyModels,
  verifyPreview,
  verifyProject,
  verifySessions,

  type CaseId,
  type Row,
} from "./protocol.ts";

import {
  checkEmptyHome,
  checkHostConfiguration,
  checkHostVersion,
  checkNoAuth,
  isolatedEnvironment,
  runNode,
  startCodex,
} from "./codex-host.ts";

import {
  buildReceipt,
  CHECKPOINTS,
  encode,
  EXPECTED_CALLS,
  MOTHERS,
  motherTrees,
  PROJECT_CASES,
  projectRecord,
  readReceipt,
  validateBytes,
  validateCollection,

  type Checkpoint,
  type Collection,
  type ProjectRecord,
} from "./evidence.ts";

interface LiveOptions {
  bin: string;
  codexJs: string;
}

function parseOptions(args: readonly string[]): LiveOptions {
  const values = new Map<string, string>();

  assert.equal(args.length, 4, "A1_ARGUMENT_COUNT");

  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]!;

    const value = args[index + 1]!;

    assert(
      (
        flag === "--bin" ||
        flag === "--codex-js"
      ) &&
        !values.has(flag) &&
        typeof value === "string" &&
        isAbsolute(value),
      "A1_ARGUMENT_INVALID"
    );

    values.set(flag, checkedRegular(value));
  }

  assert(
    values.has("--bin") &&
      values.has("--codex-js"),
    "A1_ARGUMENT_MISSING"
  );

  return {
    bin: values.get("--bin")!,
    codexJs: values.get("--codex-js")!,
  };
}

async function userInventory(bin: string): Promise<string[]> {
  const adapter = new ScopedLcedaAdapter(bin);

  const result = await adapter.listSessions();

  assert(
    result.ok && Array.isArray(result.value),
    "A1_SESSION_INVENTORY_FAILED"
  );

  const alive = result.value.filter(
    (session) => session.status !== "closed"
  );

  assert(
    alive.every(
      (session) =>
        session.origin === "user" &&
        typeof session.sessionId === "string" &&
        session.sessionId.trim().length > 0
    ),
    "A1_UNEXPECTED_ACTIVE_SESSION"
  );

  const ids = alive.map(
    (session) => sha256(session.sessionId)
  ).sort();

  assert.equal(
    new Set(ids).size,
    ids.length,
    "A1_DUPLICATE_USER_SESSION"
  );

  return ids;
}

function migrationArguments(sourceTreeSha256: string) {
  return {
    project: "supply",
    batch: 5,
    outOfStock: ["C2891839"],

    envelope: {
      schemaVersion: "electrical-envelope-v1",
      provenance: "reviewed_contract",
      evidenceId: "controlled-mcp-e2e-envelope",
      sourceTreeSha256,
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
}

function checkDoctor(
  result: Row,
  userCount: number
): "CONNECTED" | "COLD_STANDBY" {
  verifyModels(result);

  assert.equal(result.status, "READY");

  assert.equal(result.exitCode, 0);

  assert.equal(result.engineReady, true);

  assert.equal(result.calibratedEditor, true);

  assert.equal(result.runMode, "HALF_OFFLINE");

  assert.equal(result.allowApply, false);

  assert.equal(result.nodeVersion, process.versions.node);

  assert.equal(result.userGuiSessions, userCount);

  assert.equal(result.cliHeadlessSessions, 0);

  assert.equal(result.unknownOriginSessions, 0);

  assert.deepEqual(
    [...array(result.projects)],
    ["board", "supply"]
  );

  assert.deepEqual(
    [...array(result.manufacturing)],
    ["fabB"]
  );

  assert(
    result.engineReadiness === "CONNECTED" ||
      result.engineReadiness === "COLD_STANDBY",
    "A1_ENGINE_NOT_READY"
  );

  return result.engineReadiness;
}

function checkSmt(result: Row, seen: Set<string>): void {
  verifyModels(result);

  assert.equal(result.status, "PARTIAL_SUPPORT");

  assert.equal(result.project, null);

  assert.equal(result.manufacturing, "fabB");

  assert.equal(result.command, "smt-review");

  assert.equal(result.modelRequested, "off");

  assert.equal(result.modelParticipation, "NONE");

  assert.equal(result.originalChangedBytes, null);

  assert.equal(result.native, null);

  assert.equal(result.publicationCount, 0);

  for (const key of [
    "applied",
    "transactionStarted",
    "authorizedToWrite",
    "writeAuthorized",
    "autoMutationAllowed",
    "externalReviewEligible",
  ]) {
    assert.equal(result[key], false, "A1_SMT_POLICY");
  }

  const report = object(result.report);

  assert.equal(report.schemaVersion, "smt-review-v1");

  assert.equal(report.summary?.factorySmdPads, 84);

  assert.equal(report.officialDfmCertified, false);

  assert.equal(report.placementModelZeroVerified, false);

  assert.equal(report.manualConfirmationRequired, true);

  assert.equal(report.hardwareRelease, "HOLD");

  verifySessions(result, seen, 0);
}

function verifyCleanRepair(result: Row): void {
  assert.equal(result.status, "NO_CHANGE");

  assert.equal(result.dryRun, true);

  assert.equal(result.operationStatus, null);

  assert.equal(result.boardStatus, null);

  assert.equal(result.remainingOperationCount, null);

  assert.deepEqual(array(result.railWidthFindings), []);

  for (const key of [
    "preview",
    "operations",
    "planSha256",
    "applyEnabled",
  ]) {
    assert(
      !Object.hasOwn(result, key),
      "A1_UNEXPECTED_CLEAN_REPAIR_PREVIEW"
    );
  }
}

function checkFindings(result: Row): void {
  assert.equal(result.findingsTruncated, false);

  const findings = array(result.findings);

  assert.equal(result.findingCount, findings.length);

  assert(
    findings.every(
      (item) =>
        object(item).severity !== "P0" &&
        object(item).severity !== "P1"
    ),
    "A1_BLOCKING_FINDINGS"
  );

  assert.deepEqual(
    array(result.railWidthFindings),
    [],
    "A1_RAIL_WIDTH_FINDINGS"
  );
}

function publicFailure(error: unknown): string {
  const message = error instanceof Error
    ? error.message
    : "";

  return /^A1_[A-Z0-9_]+$/.test(message)
    ? message
    : "A1_LIVE_CHECK_FAILED";
}

export async function runLive(argv: readonly string[]) {
  assert.equal(process.platform, "win32", "A1_WINDOWS_REQUIRED");

  assert.equal(
    Number(process.versions.node.split(".")[0]),
    24,
    "A1_NODE_24_REQUIRED"
  );

  assert(
    process.env.CI !== "true",
    "A1_LIVE_FORBIDDEN_IN_CI"
  );

  const options = parseOptions(argv);

  const history = successorBoundary();

  assert.equal(
    history.headCommit,
    BASELINE,
    "A1_BASELINE_COMMIT"
  );

  const parent = checkedDirectory(
    join(ROOT, ".cache", "p1-host"),
    true
  );

  const root = checkedDirectory(
    mkdtempSync(join(parent, "run-"))
  );

  const runId = randomUUID();

  const startedAt = new Date().toISOString();

  const evidenceDirectory =
    relative(ROOT, root).replaceAll("\\", "/");

  console.error(
    JSON.stringify({
      phase: "A1_PREPARE",
      runId,
      evidenceDirectory,
    })
  );

  writePrivate(
    join(root, "started.json"),
    encode({
      schemaVersion: "vb-p1-host-start-v1",
      runId,
      startedAt,
      baselineCommit: BASELINE,
      hardwareRelease: "HOLD",
    })
  );

  const passed: string[] = [];

  const checkpoints: Checkpoint[] = [];

  const projects: ProjectRecord[] = [];

  const seen = new Set<string>();

  let currentCase = "PREPARE";

  function pass(id: CaseId): void {
    assert.equal(
      CASES[passed.length],
      id,
      "A1_CASE_ORDER"
    );

    passed.push(id);

    writePrivate(
      join(root, id + ".json"),
      encode({
        id,
        at: new Date().toISOString(),
        passed: true,
      })
    );

    console.error("[A1 PASS]", id);
  }

  function begin(id: CaseId): void {
    currentCase = id;

    assert.equal(
      CASES[passed.length],
      id,
      "A1_CASE_ORDER"
    );
  }

  try {
    const original = motherTrees();

    const fixtureRoot = join(
      ROOT,
      "fixtures",
      "mothers-3c",
      "v1"
    );

    const motherBoard = resolveProject(
      join(fixtureRoot, MOTHERS.board)
    );

    const motherSupply = resolveProject(
      join(fixtureRoot, MOTHERS.supply)
    );

    const input = checkedDirectory(join(root, "input"), true);

    const boardPath = join(input, "board");

    const supplyPath = join(input, "supply");

    const boardTree = copyTree(
      motherBoard.directory,
      boardPath
    );

    const supplyTree = copyTree(
      motherSupply.directory,
      supplyPath
    );

    assert.equal(boardTree.treeSha256, original.board);

    assert.equal(supplyTree.treeSha256, original.supply);

    const board = resolveProject(boardPath);

    const supply = resolveProject(supplyPath);

    const pack = checkedDirectory(
      join(input, "manufacturing"),
      true
    );

    const manufacturing = twin("B");

    writePrivate(
      join(pack, "BOM.csv"),
      manufacturing.bom
    );

    writePrivate(
      join(pack, "PickAndPlace.csv"),
      manufacturing.cpl
    );

    assert.deepEqual(
      readdirSync(pack).sort(),
      ["BOM.csv", "PickAndPlace.csv"]
    );

    const packTree = scanTree(pack);

    const home = checkedDirectory(
      join(root, "codex-home"),
      true
    );

    checkEmptyHome(home);

    const hostOptions = {
      codexJs: options.codexJs,
      root,
      home,
    };

    const configFile = join(home, "config.toml");

    const work = join(root, "work");

    const trees = {
      board: boardTree.treeSha256,
      supply: supplyTree.treeSha256,
      manufacturing: packTree.treeSha256,
    };

    const before = await userInventory(options.bin);

    const adapter = new ScopedLcedaAdapter(options.bin);

    const version = await adapter.getVersionBanner();

    assert(
      /\b4\.1\.128\.eafc08c8(?:\s|$)/i.test(version),
      "A1_EDITOR_VERSION"
    );

    assert.equal(EDITOR_VERSION, "4.1.128.eafc08c8");

    function checkpoint(
      name: typeof CHECKPOINTS[number]
    ): void {
      assert.equal(
        CHECKPOINTS[checkpoints.length],
        name,
        "A1_CHECKPOINT_ORDER"
      );

      const measured = {
        name,
        at: new Date().toISOString(),

        boardMother:
          scanTree(motherBoard.directory).treeSha256,

        boardCopy:
          scanTree(board.directory).treeSha256,

        supplyMother:
          scanTree(motherSupply.directory).treeSha256,

        supplyCopy:
          scanTree(supply.directory).treeSha256,

        manufacturing:
          scanTree(pack).treeSha256,
      };

      assert.equal(measured.boardMother, trees.board);

      assert.equal(measured.boardCopy, trees.board);

      assert.equal(measured.supplyMother, trees.supply);

      assert.equal(measured.supplyCopy, trees.supply);

      assert.equal(measured.manufacturing, trees.manufacturing);

      checkpoints.push(measured);

      writePrivate(
        join(
          root,
          "checkpoint-" +
            String(checkpoints.length).padStart(2, "0") +
            ".json"
        ),
        encode(measured)
      );
    }

    checkpoint("PREPARED");

    begin("H01");

    checkHostVersion(hostOptions);

    pass("H01");

    begin("H02");

    const configArgs = [
      "--host", "codex",
      "--project", "board", board.manifestPath,
      "--project", "supply", supply.manifestPath,
      "--pack", "fabB", pack,
      "--bin", options.bin,
      "--work-dir", work,
    ];

    const expected = resolveMcpConfiguration(configArgs);

    assert.equal(expected.host, "codex");

    assert(!expected.launch.args.includes("--allow-apply"));

    const generated = runNode(
      ROOT,
      isolatedEnvironment(home),
      [
        checkedRegular(
          join(ROOT, "apps", "cli", "src", "index.ts")
        ),
        "mcp-config",
        ...configArgs,
      ]
    );

    assert(
      generated.equals(
        Buffer.from(
          generateMcpConfiguration(configArgs),
          "utf8"
        )
      ),
      "A1_CONFIGURATION_BYTE_MISMATCH"
    );

    writePrivate(configFile, generated);

    function checkConfig(): void {
      assert(
        readFileSync(
          checkedRegular(configFile)
        ).equals(generated),
        "A1_CONFIG_DRIFT"
      );

      checkNoAuth(home);
    }

    checkConfig();

    pass("H02");

    begin("H03");

    checkHostConfiguration(
      hostOptions,
      expected.launch
    );

    checkConfig();

    checkpoint("AFTER_CONFIGURATION");

    pass("H03");

    const host = startCodex(hostOptions);

    let readiness:
      | "CONNECTED"
      | "COLD_STANDBY"
      | undefined;

    let discovered: string[] = [];

    let selectedOperationCount = 0;

    let closed:
      | Awaited<ReturnType<typeof host.close>>
      | undefined;

    let executionFailure: unknown;

    let executionFailed = false;

    async function engineeringCall(
      index: number,
      args: Row
    ) {
      const spec = PROJECT_CASES[index]!;

      const response = await host.call(spec.tool, args);

      const result = toolResult(response);

      verifyProject(
        result,
        spec.project,
        trees[spec.project],
        spec.status,
        seen
      );

      const record = projectRecord(spec, result);

      projects.push(record);

      writePrivate(
        join(root, spec.id + "-engineering.json"),
        encode(record)
      );

      return result;
    }

    try {
      begin("H04");

      await host.initialize();

      pass("H04");

      begin("H05");

      discovered = await host.discover();

      await host.startThread();

      checkConfig();

      pass("H05");

      begin("H06");

      const doctor = toolResult(
        await host.call("veriboard_doctor")
      );

      readiness = checkDoctor(
        doctor,
        before.length
      );

      checkpoint("AFTER_DOCTOR");

      pass("H06");

      begin("H07");

      const support = await engineeringCall(
        0,
        { project: "board" }
      );

      assert.equal(
        support.supportScope,
        "REPAIR_DOMAIN_ASSESSED_BY_VERIFY"
      );

      assert.equal(support.writeAuthorizationIssued, false);

      checkpoint("AFTER_SUPPORT");

      pass("H07");

      begin("H08");

      const audit = await engineeringCall(
        1,
        { project: "board" }
      );

      checkFindings(audit);

      checkpoint("AFTER_AUDIT");

      pass("H08");

      begin("H09");

      const verification = await engineeringCall(
        2,
        { project: "board" }
      );

      checkFindings(verification);

      assert.equal(
        verification.semanticSha256,
        audit.semanticSha256,
        "A1_AUDIT_VERIFY_SEMANTIC_CONFLICT"
      );

      checkpoint("AFTER_VERIFY");

      pass("H09");

      begin("H10");

      const repair = await engineeringCall(
        3,
        {
          project: "board",
          dryRun: true,
        }
      );

      verifyCleanRepair(repair);

      checkpoint("AFTER_REPAIR");

      pass("H10");

      begin("H11");

      const smt = toolResult(
        await host.call(
          "veriboard_smt_review",
          {
            manufacturing: "fabB",
            dnpRefs: ["J1"],
          }
        )
      );

      checkSmt(smt, seen);

      checkpoint("AFTER_SMT");

      pass("H11");

      begin("H12");

      const migrationBase = migrationArguments(
        trees.supply
      );

      const migration = await engineeringCall(
        4,
        {
          ...migrationBase,
          dryRun: true,
        }
      );

      const binding = verifyPreview(migration);

      selectedOperationCount = binding.selectedOpIds.length;

      checkpoint("AFTER_MIGRATION_PREVIEW");

      pass("H12");

      begin("H13");

      checkConfig();

      const workBeforeDenial = scanTree(
        checkedDirectory(work)
      );

      const denial = await host.call(
        "veriboard_migrate",
        {
          ...migrationBase,
          ...binding,
          dryRun: false,
        }
      );

      readOnlyRejection(denial);

      assert.deepEqual(
        scanTree(work),
        workBeforeDenial,
        "A1_DENIAL_WORKSPACE_CHANGED"
      );

      checkpoint("AFTER_POLICY_REJECTION");

      pass("H13");

      begin("H14");

      schemaRejection(
        await host.call(
          "veriboard_repair",
          {
            project: "board",
            dryRun: false,
          }
        ),
        "PREVIEW_REQUIRED"
      );

      pass("H14");

      begin("H15");

      schemaRejection(
        await host.call(
          "veriboard_audit",
          {
            project: "board/sample.eprj3",
          }
        ),
        "ALIAS_REQUIRED"
      );

      assert.deepEqual(
        scanTree(work),
        workBeforeDenial,
        "A1_SCHEMA_WORKSPACE_CHANGED"
      );

      checkpoint("AFTER_SCHEMA_REJECTIONS");

      pass("H15");
    } catch (error) {
      executionFailed = true;
      executionFailure = error;
    } finally {
      const failures: unknown[] = [];

      try {
        closed = await host.close();
      } catch (error) {
        failures.push(error);
      }

      try {
        assert.deepEqual(
          await userInventory(options.bin),
          before,
          "A1_USER_SESSION_DRIFT"
        );
      } catch (error) {
        failures.push(error);
      }

      try {
        assert.deepEqual(
          scanTree(motherBoard.directory),
          boardTree,
          "A1_B02_MOTHER_FINAL_DRIFT"
        );

        assert.deepEqual(
          scanTree(motherSupply.directory),
          supplyTree,
          "A1_B03_MOTHER_FINAL_DRIFT"
        );

        assert.deepEqual(
          scanTree(board.directory),
          boardTree,
          "A1_BOARD_FINAL_DRIFT"
        );

        assert.deepEqual(
          scanTree(supply.directory),
          supplyTree,
          "A1_SUPPLY_FINAL_DRIFT"
        );

        assert.deepEqual(
          scanTree(pack),
          packTree,
          "A1_PACK_FINAL_DRIFT"
        );

        checkConfig();
      } catch (error) {
        failures.push(error);
      }

      writePrivate(
        join(root, "shutdown.json"),
        encode({
          executionFailed,
          hostClosed: closed !== undefined,
          finalCheckFailures: failures.length,
          confirmedUniqueSessions: seen.size,
          completedCases: [...passed],
          hardwareRelease: "HOLD",
        })
      );

      if (failures.length > 0) {
        throw new Error("A1_FINAL_SAFETY_CHECK_FAILED");
      }
    }

    if (executionFailed) throw executionFailure;

    assert(closed, "A1_HOST_EXIT_UNCONFIRMED");

    assert(readiness, "A1_DOCTOR_MISSING");

    begin("H16");

    assert.equal(seen.size, 5, "A1_SESSION_TOTAL");

    assert.equal(projects.length, 5);

    assert.deepEqual(
      closed.toolCalls,
      [...EXPECTED_CALLS],
      "A1_RUNTIME_CALL_SEQUENCE"
    );

    pass("H16");

    begin("H17");

    checkpoint("FINAL");

    assert.deepEqual(
      successorBoundary(),
      history,
      "A1_HISTORICAL_DRIFT"
    );

    pass("H17");

    begin("H18");

    checkConfig();

    assert.equal(closed.exitCode, 0);

    assert.equal(closed.signal, null);

    assert.equal(closed.stdinEnded, true);

    pass("H18");

    currentCase = "RECEIPT";

    const collection: Collection = {
      runId,
      startedAt,
      finishedAt: new Date().toISOString(),
      nodeVersion: process.versions.node,
      trees,
      cases: passed,
      projects,
      checkpoints,
      discovered,
      calls: closed.toolCalls,
      readiness,
      userGuiSessions: before.length,
      selectedOperationCount,
      hostExitCode: closed.exitCode,
      hostSignal: closed.signal,
      rpcRequests: closed.rpcRequests,
      notifications: closed.notificationCount,
      stderrBytes: closed.stderrBytes,
      websocketFailureObserved:
        closed.websocketFailureObserved,
    };

    validateCollection(collection);

    const receipt = buildReceipt(collection);

    const bytes = encode(receipt);

    const hash = sha256(bytes);

    validateBytes(bytes, hash);

    const destination = join(root, "acceptance-v1.json");

    writePrivate(destination, bytes);

    const confirmed = readReceipt(destination, hash);

    return {
      verified: true,
      phase: "A1_REAL_CODEX_HOST_COLLECTION",
      runId,
      evidenceDirectory,
      completedCases: passed.length,
      discoveredTools: discovered.length,
      distinctCalledTools: new Set(closed.toolCalls).size,
      toolCalls: closed.toolCalls.length,
      openedHeadlessSessions:
        confirmed.receipt.openedHeadlessSessions,
      confirmedClosedSessions:
        confirmed.receipt.confirmedClosedSessions,
      originalChangedBytes: 0,
      publications: 0,
      externalModelCalls: 0,
      grokCalls: 0,
      websocketFailureObserved:
        closed.websocketFailureObserved,
      receiptBytes: confirmed.bytes,
      receiptSha256: confirmed.sha256,
      publicReceiptPinned: false,
      hardwareRelease: "HOLD",
    };
  } catch (error) {
    const code = publicFailure(error);

    writePrivate(
      join(root, "failed.json"),
      encode({
        runId,
        currentCase,
        completedCases: passed,
        code,
        finishedAt: new Date().toISOString(),
        hardwareRelease: "HOLD",
      })
    );

    console.error(
      JSON.stringify({
        verified: false,
        runId,
        evidenceDirectory,
        currentCase,
        code,
        completedCases: passed,
      })
    );

    throw error;
  }
}

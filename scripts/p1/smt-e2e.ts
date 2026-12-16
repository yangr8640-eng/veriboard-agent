import assert from "node:assert/strict";

import {
  spawnSync,
} from "node:child_process";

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
  engineeringService,

  type SmtEngineeringResult,
} from "../../apps/engineering-service/src/index.ts";

import {
  startStudioServer,
} from "../../apps/studio/src/index.ts";

import {
  studioClient,
} from "./studio-client.ts";

type Json = Record<string, any>;

interface LiveOptions {
  bin?: string;

  projectA: string;
  projectB: string;

  packA: string;
  packB: string;
}

const EXPECTED_PACKS = {
  A: {
    bomSha256:
      "a50218f367a849ad66cee23fb25a3a765f32c7f3d43138dfaa5aae928113b7ea",

    cplSha256:
      "2027962249356607be5b8f56007e6b0edaba95fe9afeca8812329bbc852d97bd",

    gerberSha256:
      "4886db3589e51170bb4aa0864ca2131f23508854eea3aa56dfdb17b25e5903eb",
  },

  B: {
    bomSha256:
      "b55fd5d94e73d103cb9b159a6c3cc91da0b0402b675a79bce1ebc3641b5d56ee",

    cplSha256:
      "18e46c58944f2f44f30c8b7d2e3781442b5ae0808e06651214190c51cd551aff",

    gerberSha256:
      "131a910db70ee5b0dcc0c46842f94f2b49bf3f8ac92ea39d3284e9e976a4d455",
  },
} as const;

export function parseLiveOptions(
  args: readonly string[]
): LiveOptions {
  const map = new Map<string, string>();

  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];

    const value = args[i + 1];

    assert(
      key &&
        [
          "--bin",

          "--project-a",
          "--project-b",

          "--pack-a",
          "--pack-b",
        ].includes(key) &&

        !map.has(key) &&

        value &&
        value === value.trim() &&
        !value.startsWith("--"),

      "P1_LIVE_ARGUMENTS_INVALID"
    );

    map.set(key, value);
  }

  for (const key of [
    "--project-a",

    "--project-b",

    "--pack-a",

    "--pack-b",
  ]) {
    assert(
      map.has(key),

      "P1_LIVE_ARGUMENT_MISSING:" + key
    );
  }

  return {
    bin: map.get("--bin"),

    projectA: map.get("--project-a")!,

    projectB: map.get("--project-b")!,

    packA: map.get("--pack-a")!,

    packB: map.get("--pack-b")!,
  };
}

async function inventory(
  bin?: string
) {
  const adapter = new ScopedLcedaAdapter(bin);

  const response = await adapter.listSessions();

  assert(
    response.ok &&
      Array.isArray(response.value),

    "P1_SESSION_INVENTORY_UNAVAILABLE"
  );

  const alive = response.value.filter(
    (s) => s.status !== "closed"
  );

  assert(
    alive.every(
      (s) =>
        s.origin === "user" &&
        typeof s.sessionId === "string" &&
        s.sessionId.length > 0
    ),

    "P1_UNEXPECTED_ACTIVE_SESSION"
  );

  return alive.map(
    (s) => sha256(s.sessionId)
  ).sort();
}

function requireIntegrity(
  result: SmtEngineeringResult,

  expectedTree: string,

  expectedSessions: number,

  seen: Set<string>
): void {
  assert.equal(
    result.originalTreeSha256,

    expectedTree
  );

  assert.equal(
    result.originalChangedBytes,

    0
  );

  assert.equal(result.applied, false);

  assert.equal(result.transactionStarted, false);

  assert.equal(result.authorizedToWrite, false);

  assert.equal(result.writeAuthorized, false);

  assert.equal(result.publicationCount, 0);

  assert.equal(result.modelCalls, 0);

  assert.equal(result.externalModelCalls, 0);

  assert.equal(result.hardwareRelease, "HOLD");

  assert.equal(
    result.openedHeadlessSessions,

    expectedSessions
  );

  assert.equal(
    result.confirmedClosedSessions,

    expectedSessions
  );

  assert.equal(
    result.lifecycle.length,

    expectedSessions
  );

  assert.equal(
    result.sessions.length,

    expectedSessions
  );

  assert.equal(
    result.scratchDispositions.length,

    expectedSessions
  );

  assert(
    result.scratchDispositions.every(
      (s) => s === "IDENTICAL"
    )
  );

  assert(
    result.sourceCheckpoints.length > 0 &&

    result.sourceCheckpoints.every(
      (c) =>
        c.identical &&
        c.beforeSha256 === expectedTree &&
        c.afterSha256 === expectedTree
    )
  );

  assert(
    result.protectedCheckpoints.length > 0 &&

    result.protectedCheckpoints.every(
      (c) =>
        c.source === expectedTree &&
        c.snapshot === expectedTree &&
        c.working === expectedTree
    )
  );

  for (const life of result.lifecycle) {
    assert(
      life.sessionId &&

      life.status === "CLOSED" &&
      life.callbackEntered &&
      life.callbackSucceeded === true &&

      life.originVerified &&
      life.pathVerified &&
      life.closeConfirmed &&

      !seen.has(life.sessionId),

      "P1_SESSION_RECEIPT_INVALID"
    );

    seen.add(life.sessionId);

    const receipts = result.sessions.filter(
      (s) =>
        s.sessionId === life.sessionId
    );

    assert.equal(receipts.length, 1);

    const receipt = receipts[0]!;

    assert(
      receipt.closed &&
        receipt.headless &&
        receipt.pathVerified &&
        receipt.origin === "cli"
    );
  }
}

function requirePhysical(
  result: SmtEngineeringResult,

  variant: "A" | "B",

  archived: boolean
): void {
  const report = result.report;

  assert(
    report,

    result.error ?? "P1_REPORT_REQUIRED"
  );

  const hard = report.findings.filter(
    (f) =>
      f.level === "BLOCK" ||
      f.level === "GAP"
  );

  assert.deepEqual(
    hard,

    [],

    "P1_SMT_PHYSICAL_BLOCKERS"
  );

  assert.equal(report.status, "PASS");

  assert.equal(result.smtStatus, "PASS");

  assert.equal(
    report.summary.threeWayReconciled,

    true
  );

  assert.equal(report.rows.length, 21);

  assert(
    report.rows.every(
      (r) =>
        r.physicalBindingVerified === true
    )
  );

  assert.equal(
    report.summary.observedSmdPads,

    variant === "A" ? 83 : 84
  );

  assert.equal(
    report.summary.observedThroughPads,

    8
  );

  assert.equal(
    report.summary.factoryThroughPads,

    4
  );

  const usb = report.rows.find(
    (r) => r.lcsc === "C165948"
  );

  assert(usb?.connector);

  assert.equal(usb.connector.smdPads, 12);

  assert.equal(usb.connector.shellPads, 4);

  assert.equal(
    usb.connector.matchedLocatorHoles,

    2
  );

  assert.equal(
    usb.connector.matchedShellSlots,

    4
  );

  const regulator = report.rows.find(
    (r) => r.ref === "U1"
  );

  assert.equal(
    regulator?.lcsc,

    variant === "A" ? "C2891839" : "C404027"
  );

  assert.equal(
    regulator?.polarity?.zeroDirection,

    "BR"
  );

  assert.equal(
    regulator?.polarity?.state,

    "MATCH"
  );

  if (archived) {
    const hashes = EXPECTED_PACKS[variant];

    for (const key of [
      "bomSha256",

      "cplSha256",

      "gerberSha256",
    ] as const) {
      assert.equal(
        report.hashes[key],

        hashes[key],

        "P1_E2_INPUT_HASH_CONFLICT"
      );
    }

    const sensor = report.rows.find(
      (r) => r.lcsc === "C2909890"
    );

    assert.equal(
      sensor?.sensor?.maskBridgeMm,

      0.12332
    );

    assert.equal(
      sensor?.sensor?.pasteOneToOne,

      true
    );

    assert.equal(
      usb.connector.nearestSlotEdgeMm,

      2.64074
    );

    assert.equal(
      report.cam?.physicalHolesInProvidedDrills,

      variant === "A" ? 26 : 32
    );
  }

  assert.equal(
    result.native?.pcbDrc.value,

    0
  );

  assert.equal(
    result.native?.ratlines.value,

    0
  );

  assert.equal(
    result.native?.schDrc.state,

    "MEASURED"
  );

  assert.equal(
    result.native?.schWarningsIncluded,

    true
  );

  assert.equal(
    result.native?.strictPcbPassed,

    true
  );

  const count = result.native!.schDrc.value;

  assert(count !== null);

  if (count === 0) {
    assert.equal(result.status, "PASS");

    assert.equal(result.exitCode, 0);
  } else {
    assert(
      archived,

      "P1_CLEAN_MOTHER_SCH_NONZERO"
    );

    const issues = result.schematicIssues;

    assert(
      issues &&

      issues.length === count &&

      issues.every(
        (item) =>
          item.rule === "ATTRMATCHCODE" &&

          item.type === "warn"
      ),

      "P1_UNEXPECTED_NATIVE_SCH_FINDING"
    );

    assert.equal(
      result.status,

      "BLOCKED"
    );

    assert.equal(result.exitCode, 2);

    assert.equal(
      result.error,

      "SMT_NATIVE_FINDING_REQUIRES_REVIEW"
    );
  }
}

export async function runSmtE2E(
  options: LiveOptions
) {
  const motherRoot = join(
    ROOT,

    "fixtures",

    "mothers-3c",

    "v1"
  );

  const sources = {
    B02: resolveProject(
      join(
        motherRoot,

        "vb-3c-mother-b02-1797101412533-v0"
      )
    ),

    B03: resolveProject(
      join(
        motherRoot,

        "vb-3c-mother-b03-1797101692686-v0"
      )
    ),

    A: resolveProject(options.projectA),

    B: resolveProject(options.projectB),
  };

  const packs = {
    A: checkedDirectory(options.packA),

    B: checkedDirectory(options.packB),
  };

  const baselines = Object.fromEntries(
    Object.entries(sources).map(
      ([id, source]) => [
        id,

        scanTree(source.directory),
      ]
    )
  );

  const packBaselines = {
    A: scanTree(packs.A),

    B: scanTree(packs.B),
  };

  const root = checkedDirectory(
    mkdtempSync(
      join(
        checkedDirectory(
          join(
            ROOT,

            ".cache",

            "p1",

            "e2e"
          ),

          true
        ),

        "run-"
      )
    )
  );

  const before = await inventory(options.bin);

  const seen = new Set<string>();

  const passed: string[] = [];

  const records: Json[] = [];

  function record(
    id: string,

    result: SmtEngineeringResult
  ): void {
    passed.push(id);

    writePrivate(
      join(root, id + ".json"),

      JSON.stringify(result, null, 2) + "\n"
    );

    records.push({
      id,

      status: result.status,

      smtStatus: result.smtStatus,

      native: result.native,

      readClass: result.readClass,

      verifiedFormat: result.verifiedFormat,

      schematicIssues:
        result.schematicIssues,

      tree: result.originalTreeSha256,

      originalChangedBytes:
        result.originalChangedBytes,

      sessions:
        result.openedHeadlessSessions,

      closed:
        result.confirmedClosedSessions,

      summary:
        result.report?.summary ?? null,

      hashes:
        result.report?.hashes ?? null,

      findings:
        result.report?.findings.filter(
          (f) =>
            f.level === "BLOCK" ||
            f.level === "GAP"
        ) ?? [],

      externalModelCalls:
        result.externalModelCalls,

      hardwareRelease:
        result.hardwareRelease,
    });

    console.error("[P1 PASS]", id);
  }

  function cli(
    id: string,

    project: string,

    manufacturingDir?: string
  ): SmtEngineeringResult {
    const args = [
      "apps/cli/src/index.ts",

      "smt-review",

      "--project",

      project,

      "--dnp",

      "J1",

      "--out",

      join(root, id + "-workspace"),

      "--json",

      ...(manufacturingDir
        ? [
            "--manufacturing-dir",

            manufacturingDir,
          ]
        : []),

      ...(options.bin
        ? ["--bin", options.bin]
        : []),
    ];

    const child = spawnSync(
      process.execPath,

      args,

      {
        cwd: ROOT,

        shell: false,

        windowsHide: true,

        encoding: "utf8",

        maxBuffer: 64 * 1024 * 1024,

        stdio: [
          "ignore",

          "pipe",

          "pipe",
        ],
      }
    );

    if (child.error) throw child.error;

    writePrivate(
      join(root, id + ".stdout.json"),

      child.stdout ?? ""
    );

    writePrivate(
      join(root, id + ".stderr.txt"),

      child.stderr ?? ""
    );

    assert(
      child.status !== null,

      "P1_CLI_TERMINATED"
    );

    const result = JSON.parse(
      child.stdout
    ) as SmtEngineeringResult;

    assert.equal(
      result.exitCode,

      child.status
    );

    return result;
  }

  async function studio(
    id: string,

    project: string,

    manufacturingDir?: string
  ): Promise<SmtEngineeringResult> {
    const captured: SmtEngineeringResult[] = [];

    const server = await startStudioServer({
      workDir: join(root, id + "-studio"),

      idleTimeoutMs: 0,

      bin: options.bin,

      service: {
        ...engineeringService,

        smtReview: async (request) => {
          const result =
            await engineeringService.smtReview(
              request
            );

          captured.push(result);

          writePrivate(
            join(root, id + ".service.json"),

            JSON.stringify(result, null, 2) + "\n"
          );

          return result;
        },
      },
    });

    try {
      const client = await studioClient(server);

      const registered = await client.call(
        "/api/projects",

        { path: project }
      );

      assert.equal(registered.status, 201);

      const body: Json = {
        command: "smt-review",

        projectId: registered.json.projectId,

        dnpRefs: ["J1"],
      };

      if (manufacturingDir) {
        const pack = await client.call(
          "/api/manufacturing",

          { path: manufacturingDir }
        );

        assert.equal(pack.status, 201);

        body.manufacturingId =
          pack.json.manufacturingId;
      }

      const job = await client.submit(body);

      writePrivate(
        join(root, id + ".studio.json"),

        JSON.stringify(job, null, 2) + "\n"
      );

      assert.equal(captured.length, 1);

      const result = captured[0]!;

      assert.equal(
        job.result.status,

        result.status
      );

      assert.equal(
        job.result.smtStatus,

        result.smtStatus
      );

      assert.deepEqual(
        job.result.report?.summary,

        result.report?.summary
      );

      assert.equal(job.confirmation, null);

      assert.equal(
        job.result.externalReviewEligible,

        false
      );

      assert.equal(
        Object.hasOwn(job.result, "workspaceRoot"),

        false
      );

      return result;
    } finally {
      await server.close();
    }
  }

  try {
    const doctor =
      await engineeringService.doctor({
        bin: options.bin,
      });

    assert.equal(doctor.status, "READY");

    assert.equal(
      doctor.runMode,

      "HALF_OFFLINE"
    );

    const b02 = cli(
      "E01",

      sources.B02.manifestPath
    );

    requireIntegrity(
      b02,

      baselines.B02!.treeSha256,

      2,

      seen
    );

    requirePhysical(b02, "A", false);

    record("E01", b02);

    const b03 = await studio(
      "E02",

      sources.B03.manifestPath
    );

    requireIntegrity(
      b03,

      baselines.B03!.treeSha256,

      2,

      seen
    );

    requirePhysical(b03, "A", false);

    record("E02", b03);

    const boardA = cli(
      "E03",

      sources.A.manifestPath,

      packs.A
    );

    requireIntegrity(
      boardA,

      baselines.A!.treeSha256,

      1,

      seen
    );

    requirePhysical(boardA, "A", true);

    record("E03", boardA);

    const boardB = await studio(
      "E04",

      sources.B.manifestPath,

      packs.B
    );

    requireIntegrity(
      boardB,

      baselines.B!.treeSha256,

      1,

      seen
    );

    requirePhysical(boardB, "B", true);

    record("E04", boardB);

    const crossed =
      await engineeringService.smtReview({
        project: sources.A.manifestPath,

        manufacturingDir: packs.B,

        out: join(root, "E05-workspace"),

        policy: {
          dnpRefs: ["J1"],
        },

        bin: options.bin,
      });

    writePrivate(
      join(root, "E05.raw.json"),

      JSON.stringify(crossed, null, 2) + "\n"
    );

    requireIntegrity(
      crossed,

      baselines.A!.treeSha256,

      1,

      seen
    );

    assert.equal(crossed.status, "BLOCKED");

    assert.equal(crossed.smtStatus, "BLOCKED");

    assert(
      crossed.report?.findings.some(
        (f) =>
          f.level === "BLOCK" &&

          f.ref === "U1" &&

          [
            "PCB_BOM_IDENTITY_CONFLICT",

            "PCB_CPL_PAD_COUNT_CONFLICT",

            "PCB_PAD_GEOMETRY_MISMATCH",
          ].includes(f.code)
      ),

      "P1_CROSSED_PACKAGE_NOT_LOCALIZED"
    );

    assert(
      !crossed.report!.findings.some(
        (f) =>
          f.ref === "U1" &&

          f.code === "TLV755_NC_NOT_ISOLATED"
      ),

      "P1_CROSS_PACKAGE_FALSE_NC_ATTRIBUTION"
    );

    assert(
      crossed.report!.findings.some(
        (f) => f.code === "PCB_CAM_VIA_MISMATCH"
      ),

      "P1_CROSS_PACKAGE_VIA_DRIFT_MISSING"
    );

    assert(
      crossed.report!.findings.some(
        (f) =>
          f.code === "CAM_EXTRA_VIAS" &&

          !/^22 个 CAM 过孔/.test(f.detail)
      ),

      "P1_CROSS_PACKAGE_VIA_EARLY_EXIT"
    );

    record("E05", crossed);

    assert.equal(seen.size, 7);
  } finally {
    for (const [id, source] of Object.entries(
      sources
    )) {
      assert.deepEqual(
        scanTree(source.directory),

        baselines[id],

        "P1_SOURCE_DRIFT:" + id
      );
    }

    assert.deepEqual(
      scanTree(packs.A),

      packBaselines.A,

      "P1_PACK_A_DRIFT"
    );

    assert.deepEqual(
      scanTree(packs.B),

      packBaselines.B,

      "P1_PACK_B_DRIFT"
    );

    assert.deepEqual(
      await inventory(options.bin),

      before,

      "P1_GUI_SESSION_SET_CHANGED"
    );

    writePrivate(
      join(root, "progress.json"),

      JSON.stringify({
        passed,

        records,

        uniqueSessions: seen.size,

        sourceTreesRechecked: true,

        userGuiSessions: before.length,

        externalModelCalls: 0,

        hardwareRelease: "HOLD",
      }, null, 2) + "\n"
    );
  }

  assert.deepEqual(
    passed,

    ["E01", "E02", "E03", "E04", "E05"]
  );

  console.log(
    JSON.stringify({
      verified: true,

      evidenceDirectory:
        relative(ROOT, root)
          .replaceAll("\\", "/"),

      passed,

      uniqueSessions: seen.size,

      records,

      hardwareRelease: "HOLD",
    }, null, 2)
  );
}

if (import.meta.main) {
  await runSmtE2E(
    parseLiveOptions(
      process.argv.slice(2)
    )
  );
}

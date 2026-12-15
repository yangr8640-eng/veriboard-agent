import assert from "node:assert/strict";

import {
  readdirSync,
} from "node:fs";

import {
  dirname,
  join,
} from "node:path";

import {
  checkedDirectory,

  resolveProject,

  samePath,
  scanTree,

  sha256,

  within,
} from "../../apps/project-workspace/src/tree.ts";

import {
  ROOT,

  FROZEN_BASELINE,
} from "./registry.ts";

import {
  CASES,
  CACHE,
  REQUESTS,

  digest,
  hashJson,
  natural,
  readBytes,
  readExistingJson,
  uniqueChild,
  verifySource,

  type Data,
  type Locations,
} from "./formal-base.ts";

import {
  oracleInput,

  verifyWorkspace,
} from "./formal-oracle.ts";

export const POSITIVE_CASES = [
  "T01_DOCTOR",

  "T02_CREATE_OFF",

  "T03_NUMERIC_REJECTION",

  "T04_CLEAN_VERIFY",

  "T05_FAULT_INJECTION",

  "T06_AUDIT_DETECTION",

  "T07_REPAIR_DRY_RUN",

  "T08_STALE_PLAN_REJECTED",

  "T09_SELECTED_WIDTH_APPLY",

  "T10_UNSELECTED_OPERATION_PRESERVED",

  "T11_FULL_WIDTH_REPAIR",

  "T12_REPAIR_INDEPENDENT_VERIFY",

  "T13_MIGRATION_ENVELOPE_REQUIRED",

  "T14_MIGRATION_DRY_RUN",

  "T15_WHOLE_ORDER_RECOMPUTATION",

  "T16_MIGRATION_RECONFIRMATION",

  "T17_THREE_PIN_FULL_MIGRATION",

  "T18_MIGRATION_INDEPENDENT_VERIFY",

  "T19_FIVE_PIN_NC_ISOLATION",

  "T20_UNSUPPORTED_WRITE_REJECTED",

  "T21_ALL_SOURCE_TREES_UNCHANGED",
] as const;

const POSITIVE_COMMANDS = [
  ["01-doctor", "READY"],

  ["02-create-off", "LLM_REQUIRED"],

  [
    "03-create-rejection",

    "REJECTED_INFEASIBLE",
  ],

  ["04-verify-clean", "PASS"],

  ["06-audit", "BLOCKED"],

  ["07-preview", "DRY_RUN"],

  ["08-stale", "STALE_PLAN"],

  ["09-repair-selected", "PASS"],

  ["10-remaining", "REMAINING_PLAN"],

  ["11-final-repair", "PASS"],

  ["12-final-verify", "PASS"],

  [
    "13-no-envelope",

    "NEEDS_CLARIFICATION",
  ],

  ["14-migrate-preview", "DRY_RUN"],

  [
    "15-restricted-migration",

    "DRY_RUN",
  ],

  [
    "16-restricted-stale",

    "STALE_PLAN",
  ],

  ["17-migration-apply", "PASS"],

  ["18-migration-verify", "PASS"],

  ["19-five-pin-preview", "DRY_RUN"],

  ["20-five-pin-apply", "PASS"],

  ["21-unsupported", "UNSUPPORTED"],
] as const;

export const BROWSER_CASES = [
  "B01_BOOTSTRAP",
  "B02_RESPONSIVE",
  "B03_AUDIT",
  "B04_REPAIR",
  "B05_MIGRATE",
  "B06_CREATE",
  "B07_MODELS",
  "B08_SANDBOX",
] as const;

export const STUDIO_CASES = [
  "E02/audit",

  "D01/verify",

  "E01/audit",

  "E08/audit",

  "N02/audit",

  "N02/repair-dry-run",

  "E09/audit",

  "E12/audit",

  "E11/audit",
] as const;

export function checkPositiveProgress(
  p: Data
): void {
  assert.equal(
    p.fivePinRequested,

    true,

    "FIVE_PIN_CONTROL_REQUIRED"
  );

  assert.deepEqual(
    p.passed,

    POSITIVE_CASES,

    "POSITIVE_CONTROL_INCOMPLETE"
  );

  assert.equal(
    p.sourceB02,

    "13f663052df1df3b7abe220c774cc2bc21252911b466da363fa70656f42c8e1e"
  );

  assert.equal(
    p.sourceB03,

    "abe20cc04c23937ddc6a4bbb3bb49cf5385bc7a4ee3ab52e665b938244351c8e"
  );
}

function positive(
  locations: Locations
) {
  const root = checkedDirectory(
    join(
      ROOT,

      ".cache",

      "p0-2",

      "e2e",

      locations.positive
    )
  );

  const progress = readExistingJson(
    join(root, "acceptance-progress.json")
  );

  checkPositiveProgress(progress);

  assert(samePath(progress.root, root));

  const mothers = [
    [
      "vb-3c-mother-b02-1797101412533-v0",

      progress.sourceB02,

      "repair",
    ],

    [
      "vb-3c-mother-b03-1797101692686-v0",

      progress.sourceB03,

      "migration",
    ],
  ] as const;

  for (const [name, expected, copy] of mothers) {
    assert.equal(
      scanTree(
        join(
          ROOT,

          "fixtures",

          "mothers-3c",

          "v1",

          name
        )
      ).treeSha256,

      expected,

      "POSITIVE_MOTHER_DRIFT"
    );

    assert.equal(
      scanTree(
        join(root, "inputs", copy)
      ).treeSha256,

      expected,

      "POSITIVE_INPUT_DRIFT"
    );
  }

  const responses =
    new Map<string, Data>();

  const hashes: Array<[string, string]> = [];

  for (const [label, expected] of
    POSITIVE_COMMANDS
  ) {
    const path = join(
      root,

      label + ".stdout.json"
    );

    const result = readExistingJson(path);

    responses.set(label, result);

    hashes.push([
      label,

      sha256(
        readBytes(
          path,

          128 * 1024 * 1024
        )
      ),
    ]);

    if (expected === "REMAINING_PLAN") {
      assert.equal(
        result.plan.operations.length,

        1
      );

      assert.equal(
        result.plan.operations[0].targetRef,

        "3V3"
      );

      assert.equal(
        result.applied,

        false
      );
    } else if (expected === "UNSUPPORTED") {
      assert(
        [
          "UNSUPPORTED_DOMAIN",

          "UNMEASURED",

          "BLOCKED",
        ].includes(result.status)
      );

      assert.equal(result.applied, false);

      assert.equal(
        result.support.autoMutationAllowed,

        false
      );
    } else {
      assert.equal(
        result.status,

        expected,

        "POSITIVE_COMMAND_STATUS_DRIFT:" +
          label
      );
    }

    if (
      ![
        "01-doctor",

        "02-create-off",

        "03-create-rejection",
      ].includes(label)
    ) {
      assert.equal(
        result.originalChangedBytes,

        0
      );

      assert(
        Array.isArray(result.lifecycle) &&

        result.lifecycle.length > 0 &&

        result.lifecycle.every(
          (v: Data) =>
            v.closeConfirmed === true
        )
      );
    }
  }

  for (const label of [
    "09-repair-selected",

    "11-final-repair",

    "17-migration-apply",

    "20-five-pin-apply",
  ]) {
    const r = responses.get(label)!;

    assert.equal(r.applied, true);

    assert.equal(r.hardwareRelease, "HOLD");

    assert.equal(
      r.verification.passed,

      true
    );

    assert.equal(
      r.verification.native.passed,

      true
    );

    assert.equal(
      r.verification.poses
        .maxUntouchedDeltaMil,

      0
    );

    assert.equal(
      r.verification.poses
        .maxUntouchedRotationDeltaDeg,

      0
    );

    assert(
      r.lifecycle.length >= 3
    );

    assert.equal(
      new Set(
        r.lifecycle.map(
          (s: Data) => s.sessionId
        )
      ).size,

      r.lifecycle.length
    );

    const project = resolveProject(
      r.projectFile
    );

    assert(
      within(
        root,

        project.directory
      )
    );

    const resultDir =
      checkedDirectory(
        dirname(project.directory)
      );

    assert(
      samePath(
        resultDir,

        r.resultDirectory
      )
    );

    const verification =
      readExistingJson(
        join(
          resultDir,

          "verification.json"
        )
      );

    assert.deepEqual(
      verification,

      r.verification,

      "POSITIVE_VERIFICATION_FILE_DRIFT"
    );

    const audit = readExistingJson(
      join(
        resultDir,

        "audit-manifest.json"
      )
    );

    assert.equal(audit.writerClosed, true);

    assert.equal(audit.verifierClosed, true);

    assert.equal(
      audit.independentSessions,

      true
    );

    assert.notEqual(
      audit.writerSessionId,

      audit.verifierSessionId
    );

    assert.equal(
      audit.originalChangedBytes,

      0
    );

    const tree = scanTree(
      project.directory
    );

    assert.deepEqual(
      tree,

      audit.resultManifest
    );

    assert.equal(
      tree.treeSha256,

      r.candidateTreeSha256
    );

    assert.equal(
      tree.treeSha256,

      audit.resultTreeSha256
    );

    assert.equal(
      tree.treeSha256,

      audit.candidateTreeSha256
    );
  }

  const three =
    responses.get("17-migration-apply")!;

  const five =
    responses.get("20-five-pin-apply")!;

  assert.equal(
    three.verification.cost.totalMicro,

    271384200
  );

  assert.equal(
    five.verification.cost.totalMicro,

    291219200
  );

  assert.equal(
    five.verification.cost.smtPadsPerBoard,

    88
  );

  assert.equal(
    five.migration.wholeOrder.winnerLdo,

    "C404027"
  );

  assert.equal(
    responses.get("09-repair-selected")!
      .boardStatus,

    "BLOCKED"
  );

  assert.equal(
    responses.get("11-final-repair")!
      .boardStatus,

    "PASS"
  );

  return {
    scope: "SEPARATE_AUTHOR_REGRESSION",

    accepted: POSITIVE_CASES.length,

    fivePinRequested: true,

    verifiedMutationReceipts: 4,

    evidenceSha256: hashJson({
      progress: sha256(
        readBytes(
          join(
            root,

            "acceptance-progress.json"
          )
        )
      ),

      hashes,
    }),

    sourceB02: progress.sourceB02,

    sourceB03: progress.sourceB03,

    hardwareRelease: "HOLD",
  };
}

export function checkBrowserRecord(
  item: Data
): void {
  assert.equal(item.verified, true);

  assert.deepEqual(
    item.passed,

    BROWSER_CASES
  );

  assert.equal(
    item.hardwareRelease,

    "HOLD"
  );

  assert(
    natural(item.monitor.requests) > 0
  );

  for (const key of [
    "externalRequests",

    "consoleErrors",

    "pageExceptions",

    "cspViolations",

    "websocketRequests",

    "monitorFailures",
  ]) {
    assert.equal(
      item.monitor[key],

      0,

      "BROWSER_MONITOR_FAILURE:" + key
    );
  }

  assert.equal(item.layouts.length, 12);

  for (const layout of item.layouts) {
    assert.equal(
      layout.viewVisible,

      true
    );

    assert(
      natural(layout.rootWidth) <=
        natural(layout.width) &&

      natural(layout.bodyWidth) <=
        natural(layout.width)
    );
  }
}

function browsers(
  locations: Locations
) {
  const root = checkedDirectory(
    join(
      ROOT,

      ".cache",

      "p0-3",

      "browser-evidence",

      locations.browser
    )
  );

  const path = join(
    root,

    "studio-browser-report.json"
  );

  const evidence =
    readExistingJson(path);

  assert.equal(
    evidence.schemaVersion,

    "studio-browser-evidence-v1"
  );

  assert.equal(evidence.verified, true);

  assert.deepEqual(
    evidence.frozenBoundary,

    FROZEN_BASELINE
  );

  assert.equal(
    evidence.scope.realEdaExecutedByThisSuite,

    false
  );

  assert.equal(
    evidence.scope.auditRepairMigration,

    "CONTROLLED_ENGINEERING_SERVICE_DOUBLE"
  );

  assert.equal(
    evidence.scope.paidModelCalls,

    0
  );

  assert.deepEqual(
    evidence.browsers.map(
      (r: Data) => r.browser
    ),

    ["chrome", "edge"]
  );

  const images = new Set<string>();

  for (const item of evidence.browsers) {
    checkBrowserRecord(item);

    assert.equal(
      item.screenshots.length,

      27
    );

    for (const shot of item.screenshots) {
      assert.match(
        shot.name,

        /^(?:chrome|edge)-[A-Za-z0-9-]+\.png$/
      );

      assert(
        shot.name.startsWith(
          item.browser + "-"
        )
      );

      assert(!images.has(shot.name));

      images.add(shot.name);

      const bytes = readBytes(
        join(root, shot.name),

        16 * 1024 * 1024
      );

      assert(
        bytes.length > 4096 &&

        bytes.subarray(0, 8).equals(
          Buffer.from(
            "89504e470d0a1a0a",

            "hex"
          )
        )
      );

      assert.equal(
        sha256(bytes),

        digest(shot.sha256)
      );

      assert.equal(
        bytes.readUInt32BE(16),

        shot.width
      );

      assert.equal(
        bytes.readUInt32BE(20),

        shot.height
      );
    }
  }

  assert.equal(images.size, 54);

  return {
    browsers: 2,

    cases: 16,

    screenshots: images.size,

    evidenceSha256:
      sha256(readBytes(path)),

    realEdaExecutedByThisSuite: false,

    hardwareRelease: "HOLD",
  };
}

function studio(
  locations: Locations
) {
  const root = checkedDirectory(
    join(
      CACHE,

      locations.studio,

      "workspaces"
    )
  );

  const jobs = readdirSync(
    root,

    { withFileTypes: true }
  );

  const seen = new Set<string>();

  const reports =
    new Map<string, string>();

  for (const entry of jobs) {
    assert(
      entry.isDirectory() &&

      !entry.isSymbolicLink() &&

      /^job-[a-f0-9-]{36}$/
        .test(entry.name),

      "STUDIO_JOB_DIRECTORY_INVALID"
    );

    const output = checkedDirectory(
      join(root, entry.name)
    );

    const workspace = uniqueChild(
      output,

      /^run-[A-Za-z0-9]{6}$/
    );

    const report = readExistingJson(
      join(workspace, "engineering-report.json")
    );

    const row = CASES.find(
      (r) =>
        r.screen.tree.treeSha256 ===
          report.originalTreeSha256
    );

    assert(
      row,

      "STUDIO_SOURCE_NOT_REGISTERED"
    );

    const action =
      report.command === "repair"
        ? "repair-dry-run"
        : report.command;

    const requestId =
      row.id + "/" + action;

    const request = REQUESTS.find(
      (r) =>
        r.requestId === requestId
    );

    assert(request);

    assert(
      STUDIO_CASES.some(
        (id) => id === requestId
      ),

      "UNEXPECTED_STUDIO_CASE"
    );

    assert(
      !reports.has(requestId),

      "DUPLICATE_STUDIO_CASE"
    );

    const source = verifySource(
      locations,

      row
    );

    const input = oracleInput(
      dirname(source.manifestPath),

      row
    );

    const verified = verifyWorkspace(
      workspace,

      row,

      request,

      input,

      seen
    );

    reports.set(
      requestId,

      verified.reportSha256
    );
  }

  assert.deepEqual(
    [...reports.keys()].sort(),

    [...STUDIO_CASES].sort(),

    "STUDIO_REAL_REPORT_SET_INCOMPLETE"
  );

  assert.equal(seen.size, 7);

  return {
    scope:
      "REAL_STUDIO_ENGINEERING_SERVICE",

    mode: "off",

    tasks: reports.size,

    sessions: seen.size,

    reportsSha256:
      hashJson(
        STUDIO_CASES.map(
          (id) => [id, reports.get(id)]
        )
      ),

    domEvidence:
      "ROUND_13_OPERATOR_OBSERVATION",

    domAutomaticallyReplayedByVerifier:
      false,

    hardwareRelease: "HOLD",
  };
}

export function controlEvidence(
  locations: Locations
) {
  return {
    positive:
      positive(locations),

    browsers:
      browsers(locations),

    studio:
      studio(locations),
  };
}

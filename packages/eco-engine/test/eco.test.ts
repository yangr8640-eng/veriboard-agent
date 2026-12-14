import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createProjectSnapshot,
  restoreProjectSnapshot,
  discardProjectSnapshot,
} from "../src/index.ts";

test("project snapshot and atomic rollback restores corrupted .eprj3 files byte-for-byte", async () => {
  const projDir = await mkdtemp(join(tmpdir(), "vb_proj_"));
  const eschPath = join(projDir, "P1.esch2");
  const originalContent = '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"u1"}|\n';
  await writeFile(eschPath, originalContent, "utf8");

  const snap = await createProjectSnapshot(projDir);
  try {
    // Simulate failed/corrupted ECO write
    await writeFile(eschPath, "CORRUPTED_DATA", "utf8");
    assert.equal(await readFile(eschPath, "utf8"), "CORRUPTED_DATA");

    // Atomic rollback
    await restoreProjectSnapshot(snap);
    assert.equal(await readFile(eschPath, "utf8"), originalContent);
  } finally {
    await discardProjectSnapshot(snap);
    await rm(projDir, { recursive: true, force: true });
  }
});


import {
  mkdir,
  readdir,
  symlink,
} from "node:fs/promises";

import { createHash } from "node:crypto";
import { Script } from "node:vm";

import type {
  ComponentContract,
  EcoOperation,
  HardwareContractDocument,
  PcbComponentPlacement,
  PcbTraceSegment,
  RuleViolation,
} from "../../contract-ir/src/index.ts";

import type {
  CrossVerificationReport,
  ModelAuditProposal,
} from "../../cross-verifier/src/index.ts";

import {
  computePcbGeometricDiff,
  computePlacementDelta,
  computeNetMetrics,
  computeRollbackTreeSha256,
  buildEvidenceTraceabilityGraph,
  runTransactionalRollbackDrill,
  verifyTransactionalRollbackAudit,
  scanRollbackTree,
  writeEvidencePack,
  stringifyEvidence,
  encodeInlineEvidence,
  publicEvidence,
  redactEvidenceText,
  assertPublicRelativePath,
  type TransactionalRollbackAudit,
} from "../src/index.ts";

function e1Placement(
  xMil = 100,
  yMil = 200,
  rotationDeg = 0,
  layerId = 1
): PcbComponentPlacement {
  return {
    xMil,
    yMil,
    rotationDeg,
    layerId,
    pads: [
      {
        padNumber: "1",
        netName: "3V3",
        xMil: xMil - 20,
        yMil,
        layerId,
      },
      {
        padNumber: "2",
        netName: "GND",
        xMil: xMil + 20,
        yMil,
        layerId,
      },
    ],
  };
}

function e1Part(
  designator: string,
  xMil = 100,
  role: ComponentContract["role"] = "resistor"
): ComponentContract {
  return {
    designator,
    role,
    mpn: {
      required: "PART-A",
      observed: "PART-A",
      evidence: [{
        sourceType: "datasheet",
        documentId: "TEST-DATASHEET",
        revision: "1",
        page: 4,
        sectionOrTable: "Table 2",
        quoteOrFormula: "Test electrical constraint",
      }],
    },
    lcscPartNumber: {
      observed: "C10001",
      evidence: [],
    },
    footprintName: {
      observed: "R0603",
      evidence: [],
    },
    valueText: {
      observed: "10k",
      evidence: [],
    },
    assemblyTier: "basic",
    pcbPlacement: e1Placement(xMil),
    pins: [
      {
        pinNumber: "1",
        padNumber: "1",
        logicalName: "VDD",
        electricalType: "power_in",
        connectedNet: {
          required: "3V3",
          observed: "3V3",
          evidence: [],
        },
      },
      {
        pinNumber: "2",
        padNumber: "2",
        logicalName: "GND",
        electricalType: "gnd",
        connectedNet: {
          observed: "GND",
          evidence: [],
        },
      },
    ],
  };
}

function e1Trace(
  id: string,
  widthMil: number,
  length = 100
): PcbTraceSegment {
  return {
    id,
    netName: "VBUS",
    layerId: 1,
    widthMil,
    startXMil: 0,
    startYMil: 0,
    endXMil: length,
    endYMil: 0,
  };
}

function e1Contract(): HardwareContractDocument {
  return {
    schemaVersion: "0.1.0",
    projectName: "vb-e1-test",
    mode: "diagnosis_eco",
    boardConstraints: {
      layers: 2,
      copperWeightOz: 1,
    },
    components: [
      e1Part("U1", 500, "mcu"),
      e1Part("R1", 100),
      e1Part("C1", 200, "capacitor"),
    ],
    powerRails: [{
      netName: "3V3",
      nominalVoltageV: 3.3,
      tolerancePct: 5,
      maxPeakCurrentMa: 100,
      loadPinRefs: ["U1.1"],
    }],
    interfaces: [],
    requirements: [{
      reqId: "REQ-1",
      category: "power",
      title: "3V3 power",
      specification: "3.3V nominal",
      requiredDesignators: ["U1"],
      requiredNets: ["3V3"],
      evidence: [{
        sourceType: "user_spec",
        documentId: "REQ-1",
        quoteOrFormula: "Nominal voltage 3.3V",
      }],
    }],
    pcbPhysical: {
      outlineBoundsMil: {
        minX: 0,
        minY: 0,
        maxX: 2200,
        maxY: 1500,
      },
      traces: [e1Trace("t1", 5.5)],
      vias: [{
        id: "v1",
        netName: "VBUS",
        xMil: 100,
        yMil: 50,
        diameterMil: 24,
        holeDiameterMil: 12,
      }],
      differentialPairs: [],
      dfm: {
        nativeSchDrcErrorCount: 0,
        nativePcbDrcErrorCount: 0,
        unroutedRatlineCount: 0,
      },
    },
    violations: [],
    proposedEcoPlan: [],
  };
}

function e1Operation(
  kind: EcoOperation["kind"],
  targetRef: string
): EcoOperation {
  return {
    opId: "TEST-" + targetRef,
    kind,
    targetRef,
    addressesViolationIds: [],
    rationale: "Unit test",
    payload: {},
    reversible: true,
  };
}

function e1Verdict(): CrossVerificationReport {
  return {
    timestampIso: "2026-12-14T00:00:00.000Z",
    llmMode: "off",
    modelA: {
      provider: "vemre-deterministic",
      modelId: "vemre-physics-primary",
    },
    modelB: {
      provider: "vemre-deterministic",
      modelId: "vemre-safety-arbiter",
    },
    deterministicViolationCount: 0,
    consensusRules: [],
    disagreements: [],
    approvedEcoPlan: [],
    rejectedEcoOps: [],
    releaseGatePassed: true,
  };
}

function e1Proposal(): ModelAuditProposal {
  return {
    provider: "vemre-deterministic",
    modelId: "vemre-physics-primary",
    llmMode: "off",
    flaggedRules: [],
    notes: [],
    proposedEco: [],
  };
}

test("E1 placement delta handles circular angles and exact lock", () => {
  const a = e1Placement(100, 200, 359.9998);
  const b = e1Placement(100, 200, 0.0002);

  const delta = computePlacementDelta(a, b);

  assert.equal(delta.withinTolerance, true);
  assert.equal(delta.exactZero, false);

  assert.ok(
    Math.abs(delta.rotationDeltaDeg - 0.0004) < 1e-8
  );

  const fullTurn = computePlacementDelta(
    e1Placement(100, 200, 0),
    e1Placement(100, 200, 360)
  );

  assert.equal(fullTurn.exactZero, true);

  assert.equal(
    computePlacementDelta(
      e1Placement(0, 0),
      e1Placement(0.01, 0)
    ).withinTolerance,
    false
  );

  assert.equal(
    computePlacementDelta(
      e1Placement(0, 0, 0),
      e1Placement(0, 0, 0.001)
    ).withinTolerance,
    false
  );

  assert.equal(
    computePlacementDelta(
      e1Placement(0, 0, 0, 1),
      e1Placement(0, 0, 0, 2)
    ).withinTolerance,
    false
  );
});

test("E1 geometric diff detects move, replacement, addition and removal", () => {
  const before = e1Contract();
  const after = structuredClone(before);

  const cap = after.components.find(
    (component) => component.designator === "C1"
  )!;

  cap.pcbPlacement = e1Placement(400, 200);

  const resistor = after.components.find(
    (component) => component.designator === "R1"
  )!;

  resistor.mpn.observed = "PART-B";
  resistor.valueText.observed = "1.5k";

  before.components.push(e1Part("R9", 800));
  after.components.push(e1Part("R2", 900));

  const oldBytes = JSON.stringify(before);
  const newBytes = JSON.stringify(after);

  const diff = computePcbGeometricDiff(before, after, [
    e1Operation("MOVE_PCB_COMPONENT", "C1"),
    e1Operation("REPLACE_COMPONENT", "R1"),
    e1Operation("ADD_COMPONENT", "R2"),
    e1Operation("REMOVE_COMPONENT", "R9"),
  ]);

  const row = (des: string) =>
    diff.components.find((c) => c.designator === des)!;

  assert.equal(row("C1").kind, "MOVED");

  assert.ok(
    Math.abs(row("C1").delta!.distanceMm - 5.08) < 1e-9
  );

  assert.equal(row("R1").kind, "VALUE_OR_PART_SWAPPED");
  assert.equal(row("R2").kind, "ADDED");
  assert.equal(row("R9").kind, "REMOVED");
  assert.equal(row("U1").exactZeroMoveLock, true);
  assert.equal(row("R1").exactZeroMoveLock, false);

  assert.equal(JSON.stringify(before), oldBytes);
  assert.equal(JSON.stringify(after), newBytes);
});

test("E1 passive package resize remains visible as a part swap", () => {
  const before = e1Contract();
  const after = structuredClone(before);

  const cap = after.components.find(
    (c) => c.designator === "C1"
  )!;

  cap.footprintName.observed = "C0805";
  cap.mpn.observed = "CAP-10UF";

  const diff = computePcbGeometricDiff(before, after, [
    e1Operation("REPLACE_COMPONENT", "C1"),
  ]);

  const row = diff.components.find(
    (c) => c.designator === "C1"
  )!;

  assert.equal(row.kind, "VALUE_OR_PART_SWAPPED");
  assert.equal(row.footprintChanged, true);
  assert.equal(row.delta!.exactZero, true);
  assert.equal(row.exactZeroMoveLock, false);
});

test("E1 cross-package migration preserves full pad topology and NC", () => {
  const before = e1Contract();
  const after = structuredClone(before);

  const ic = after.components[0]!;

  ic.mpn.observed = "LDO-B";
  ic.footprintName.observed = "SOT-23-5";

  ic.pcbPlacement!.pads.push({
    padNumber: "4",
    netName: "",
    xMil: 530,
    yMil: 220,
    layerId: 1,
  });

  ic.pins.push({
    pinNumber: "4",
    padNumber: "4",
    logicalName: "NC",
    electricalType: "nc",
    connectedNet: {
      required: "",
      observed: "",
      evidence: [],
    },
  });

  const operation = e1Operation("REPLACE_COMPONENT", "U1");

  operation.payload.migrationLevel = "L2_CROSS_PACKAGE_IC";

  const diff = computePcbGeometricDiff(
    before,
    after,
    [operation]
  );

  const row = diff.components.find(
    (component) => component.designator === "U1"
  )!;

  assert.equal(row.kind, "CROSS_PACKAGE_REPLACED");
  assert.equal(row.padTopologyChanged, true);
  assert.equal(row.delta!.exactZero, true);
  assert.deepEqual(row.after!.ncPins, ["4"]);
});

test("E1 single physical state does not invent additions or zero locks", () => {
  const after = e1Contract();
  const before = structuredClone(after);

  delete before.pcbPhysical;

  for (const component of before.components) {
    delete component.pcbPlacement;
  }

  const diff = computePcbGeometricDiff(before, after, []);

  assert.equal(diff.hasPhysicalBefore, false);
  assert.equal(diff.summary.added, 0);
  assert.equal(diff.summary.exactZeroMove, 0);
  assert.equal(diff.summary.maxUntouchedDeltaMil, null);

  assert.ok(
    diff.components.every((c) => c.kind === "AFTER_ONLY")
  );

  assert.ok(diff.nets.every((n) => n.before === null));
});

test("E1 missing component placement is never counted as zero movement", () => {
  const before = e1Contract();
  const after = structuredClone(before);

  delete after.components[0]!.pcbPlacement;

  const diff = computePcbGeometricDiff(before, after, []);

  const row = diff.components.find(
    (c) => c.designator === "U1"
  )!;

  assert.equal(row.kind, "UNMEASURED");
  assert.equal(row.exactZeroMoveLock, false);
  assert.equal(row.delta, null);
});

test("E1 tracks electrical changes independently from placement lock", () => {
  const before = e1Contract();
  const after = structuredClone(before);

  after.components[0]!.pcbPlacement!.pads[0]!.netName = "VBUS";

  const diff = computePcbGeometricDiff(
    before,
    after,
    [e1Operation("REWIRE_NET", "U1.1")]
  );

  const row = diff.components.find(
    (c) => c.designator === "U1"
  )!;

  assert.equal(row.connectivityChanged, true);
  assert.equal(row.exactZeroMoveLock, true);
});

test("E1 trace multiset ignores ID churn and endpoint reversal", () => {
  const before = e1Contract();
  const after = structuredClone(before);

  const trace = after.pcbPhysical!.traces[0]!;

  trace.id = "another-id";

  [trace.startXMil, trace.endXMil] = [
    trace.endXMil,
    trace.startXMil,
  ];

  after.pcbPhysical!.vias[0]!.id = "new-via-id";

  const diff = computePcbGeometricDiff(before, after, []);

  assert.deepEqual(diff.before!.changedTraceIndexes, []);
  assert.deepEqual(diff.after!.changedTraceIndexes, []);
  assert.deepEqual(diff.after!.changedViaIndexes, []);

  after.pcbPhysical!.traces.push(structuredClone(trace));

  const duplicate = computePcbGeometricDiff(before, after, []);

  assert.equal(duplicate.after!.changedTraceIndexes.length, 1);
});

test("E1 compares real neck width and long-trunk width separately", () => {
  const short = e1Trace("neck", 8, 25);
  const longA = e1Trace("main-a", 18, 100);
  const longB = e1Trace("main-b", 20, 200);

  const metrics = computeNetMetrics([short, longA, longB]);

  assert.equal(metrics.minWidthMil, 8);
  assert.equal(metrics.maxWidthMil, 20);
  assert.equal(metrics.trunkMinWidthMil, 18);
  assert.equal(metrics.trunkMaxWidthMil, 20);
  assert.equal(metrics.trunkSegmentCount, 2);
  assert.equal(metrics.trunkMethod, "long");

  assert.ok(
    Math.abs(metrics.totalLengthMm - 325 * 0.0254) < 1e-10
  );

  assert.equal(computeNetMetrics([]).minWidthMil, null);

  assert.throws(
    () => computeNetMetrics([e1Trace("invalid", 0)]),
    /PCB_DIFF_INVALID_TRACE/
  );

  assert.throws(
    () => computeNetMetrics([e1Trace("invalid", Number.NaN)]),
    /NON_FINITE/
  );
});

test("E1 graph deduplicates real citations and preserves four-stage edges", () => {
  const before = e1Contract();
  const after = structuredClone(before);

  const violation: RuleViolation = {
    id: "TEST-E06",
    rule: "E06_DECOUPLING_3D",
    severity: "P1",
    title: "Test distance",
    detail: "Measured distance violation",
    affectedDesignators: ["U1", "C1"],
    affectedNets: ["3V3"],
    evidence: [{
      sourceType: "vemre_formula",
      documentId: "TEST-FORMULA",
      quoteOrFormula: "sqrt(dx² + dy²)",
    }],
  };

  const graph = buildEvidenceTraceabilityGraph({
    contractBefore: before,
    contractAfter: after,
    violationsBefore: [violation],
    violationsAfter: [],
    requirementTraceability: [{
      reqId: "REQ-1",
      category: "power",
      title: "3V3 power",
      specification: "3.3 V",
      targetRefs: ["U1.1", "3V3"],
      verified: true,
      measuredEvidence: "U1.1 observed on 3V3",
    }],
    readback: {
      origin: "independent_headless",
      formatValidatePassed: true,
    },
    diff: computePcbGeometricDiff(before, after, []),
  });

  assert.equal(
    graph.citations.filter(
      (c) => c.documentId === "TEST-DATASHEET"
    ).length,
    1
  );

  assert.ok(graph.clauses.some((c) => c.kind === "requirement"));
  assert.ok(graph.clauses.some((c) => c.kind === "rule"));
  assert.ok(graph.citations.some(
    (c) => c.documentId === "TEST-FORMULA"
  ));

  assert.ok(graph.edges.some((e) => e.relation === "cites"));

  assert.ok(
    graph.edges.some((e) => e.relation === "property_evidence")
  );

  assert.ok(
    graph.edges.some((e) => e.relation === "measured_by")
  );

  assert.ok(
    graph.measurements.some(
      (m) =>
        m.label === "工程流完整性" &&
        m.phase === "after" &&
        m.status === "passed"
    )
  );

  assert.ok(
    graph.measurements.some(
      (m) =>
        m.label === "工程流完整性" &&
        m.phase === "before" &&
        m.status === "unavailable"
    )
  );
});

test("E1 inline evidence safely round-trips hostile script text", () => {
  const hostile =
    "</script><script>alert(42)</script><!--\u2028\u2029";

  const encoded = encodeInlineEvidence({
    notes: [hostile],
  });

  assert.equal(encoded.includes("<"), false);
  assert.equal(encoded.includes("\u2028"), false);
  assert.equal(encoded.includes("\u2029"), false);

  assert.equal(JSON.parse(encoded).notes[0], hostile);
});

test("E1 evidence serialization strips paths without mutating source", () => {
  const fakeUser = "e1-synthetic-account";

  const original = {
    projectPath:
      "Z:\\Users\\" + fakeUser + "\\projects\\Demo.eprj3",
    nested: {
      error: "Failure in Z:\\work\\secret\\report.txt",
      note: "/home/" + fakeUser + "/private/board",
    },
  };

  const old = JSON.stringify(original);
  const encoded = stringifyEvidence(original);

  assert.equal(encoded.includes(fakeUser), false);
  assert.equal(encoded.includes("Z:"), false);
  assert.equal(encoded.includes("/home/"), false);
  assert.equal(JSON.parse(encoded).projectPath, "Demo.eprj3");
  assert.equal(JSON.stringify(original), old);
});

test("E1 real isolated rollback changes only the clone and restores bytes", async () => {
  const project = await mkdtemp(
    join(tmpdir(), "vb_e1_project_")
  );

  try {
    await mkdir(join(project, "PCB"));

    await writeFile(
      join(project, "board.eprj3"),
      '{"project":"test"}',
      "utf8"
    );

    await writeFile(
      join(project, "PCB", "board.epcb2"),
      '{"type":"DOCHEAD"}||{"docType":"PCB"}',
      "utf8"
    );

    await writeFile(
      join(project, "page.esch2"),
      '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE"}',
      "utf8"
    );

    const original = scanRollbackTree(project);

    const audit = await runTransactionalRollbackDrill(
      project,
      { contract: e1Contract() }
    );

    assert.equal(audit.byteExactVerified, true);
    assert.equal(audit.cleanupVerified, true);
    assert.equal(audit.baselineFiles.length, 3);

    assert.notEqual(
      audit.baselineTreeSha256,
      audit.corruptedTreeSha256
    );

    assert.equal(
      audit.baselineTreeSha256,
      audit.restoredTreeSha256
    );

    assert.deepEqual(
      audit.baselineFiles,
      audit.restoredFiles
    );

    assert.deepEqual(scanRollbackTree(project), original);

    assert.equal(
      audit.corruptedRelativePath,
      "PCB/board.epcb2"
    );

    assert.ok(audit.safetyGate);
    assert.equal(audit.safetyGate.operation.targetRef, "U1");
    assert.match(audit.gateTriggered, /INCOMPLETE_RECORD_HEADER/);

    assert.equal(
      verifyTransactionalRollbackAudit(audit),
      true
    );

    assert.equal(
      JSON.stringify(audit).includes(project),
      false
    );

    const tampered = structuredClone(audit);

    tampered.restoredFiles[0]!.sha256 = "0".repeat(64);

    assert.equal(
      verifyTransactionalRollbackAudit(tampered),
      false
    );

    const reversed = [...original].reverse();

    assert.equal(
      computeRollbackTreeSha256(original),
      computeRollbackTreeSha256(reversed)
    );

    const independentlyComputed = createHash("sha256")
      .update(
        JSON.stringify(
          original.map(
            (f) => [f.relativePath, f.sizeBytes, f.sha256]
          )
        )
      )
      .digest("hex");

    assert.equal(
      independentlyComputed,
      audit.baselineTreeSha256
    );
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("E1 rollback refuses projects without a mutable stream", async () => {
  const project = await mkdtemp(
    join(tmpdir(), "vb_e1_missing_")
  );

  try {
    const source = join(project, "board.eprj3");

    await writeFile(source, "ORIGINAL");

    await assert.rejects(
      runTransactionalRollbackDrill(project),
      /ROLLBACK_STREAM_FILE_MISSING/
    );

    assert.equal(await readFile(source, "utf8"), "ORIGINAL");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("E1 rollback refuses directory links in source", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "vb_e1_links_")
  );

  try {
    const project = join(root, "project");
    const external = join(root, "external");

    await mkdir(project);
    await mkdir(external);

    await writeFile(
      join(project, "board.eprj3"),
      "PROJECT"
    );

    await writeFile(
      join(external, "board.epcb2"),
      "EXTERNAL_ORIGINAL"
    );

    try {
      await symlink(
        external,
        join(project, "linked"),
        process.platform === "win32" ? "junction" : "dir"
      );
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;

      if (code === "EPERM" || code === "EACCES") {
        t.skip("This account cannot create filesystem links");
        return;
      }

      throw error;
    }

    await assert.rejects(
      runTransactionalRollbackDrill(project),
      /ROLLBACK_SOURCE_LINK_REJECTED/
    );

    assert.equal(
      await readFile(join(external, "board.epcb2"), "utf8"),
      "EXTERNAL_ORIGINAL"
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("E1 complete evidence pack contains parseable offline scripts and public JSON", async () => {
  const out = await mkdtemp(
    join(tmpdir(), "vb_e1_report_")
  );

  try {
    const contract = e1Contract();

    contract.projectPath =
      "Z:\\Users\\synthetic-e1\\board.eprj3";

    const hostile =
      "</script><script>window.__VB_INJECTION__=true</script><!--";

    const proposal = e1Proposal();

    proposal.notes = [
      hostile,
      "Z:\\work\\private\\model-output",
    ];

    const pack = await writeEvidencePack({
      outputDir: out,
      projectName: "test " + hostile,
      contractAfter: contract,
      violationsBefore: [],
      violationsAfter: [],
      appliedEco: [],
      manufacturing: {},
      crossVerification: e1Verdict(),
      dualModelProposals: {
        proposalA: proposal,
        proposalB: e1Proposal(),
      },
      readback: {
        origin: "audit_headless",
      },
    });

    const html = await readFile(pack.htmlReportPath, "utf8");

    assert.equal(html.includes(hostile), false);
    assert.equal(html.includes("synthetic-e1"), false);
    assert.equal(html.includes("Z:\\"), false);
    assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=/i);
    assert.doesNotMatch(html, /<link\b[^>]*\bhref\s*=/i);
    assert.doesNotMatch(html, /\bfetch\s*\(/);
    assert.doesNotMatch(html, /\bXMLHttpRequest\b/);
    assert.doesNotMatch(html, /\.innerHTML\s*=/);
    assert.match(html, /connect-src 'none'/);

    const payload = html.match(
      /<script type="application\/json" id="vb-report-data"[^>]*>([\s\S]*?)<\/script>/
    );

    assert.ok(payload);

    const raw = JSON.parse(payload[1]!);

    assert.equal(
      raw.dualModelProposals.proposalA.notes[0],
      hostile
    );

    assert.equal(raw.diff.hasPhysicalBefore, false);
    assert.equal(raw.drc.before.nativeSchDrc, null);

    const scripts = [
      ...html.matchAll(
        /<script nonce="[^"]+">([\s\S]*?)<\/script>/g
      ),
    ];

    assert.equal(scripts.length, 1);

    assert.doesNotThrow(
      () => new Script(scripts[0]![1]!)
    );

    const filenames = await readdir(out);

    for (const name of [
      "hardware-contract.json",
      "semantic-violations.json",
      "eco-diff.json",
      "model-disagreements.json",
      "drc-before-after.json",
      "pcb-geometric-diff.json",
      "evidence-traceability-graph.json",
      "dual-model-proposals.json",
      "evidence-metadata.json",
      "verification-report.html",
    ]) {
      assert.ok(filenames.includes(name), name);
    }

    for (const file of filenames.filter(
      (name) => name.endsWith(".json")
    )) {
      const bytes = await readFile(join(out, file), "utf8");

      assert.doesNotThrow(() => JSON.parse(bytes));
      assert.equal(bytes.includes("synthetic-e1"), false);
      assert.equal(bytes.includes("Z:"), false);
    }

    // Rewrite the same directory with a legacy call.
    // Optional evidence from the previous run must not survive.
    await writeEvidencePack({
      outputDir: out,
      projectName: "legacy-call",
      contractAfter: contract,
      violationsBefore: [],
      violationsAfter: [],
      appliedEco: [],
      manufacturing: {},
      crossVerification: e1Verdict(),
    });

    assert.equal(
      (await readdir(out)).includes("dual-model-proposals.json"),
      false
    );

    const legacyHtml = await readFile(
      pack.htmlReportPath,
      "utf8"
    );

    assert.equal(
      legacyHtml.includes("window.__VB_INJECTION__"),
      false
    );
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("E1-R1 canonical rollback paths survive repeated public serialization", () => {
  const input = {
    corruptedRelativePath: "pcb/PCB1.epcb2",
    baselineFiles: [
      {
        relativePath: "pcb/PCB1.epcb2",
        sizeBytes: 423008,
        sha256: "a".repeat(64),
      },
      {
        relativePath: "sch/Schematic1/P1.esch2",
        sizeBytes: 697994,
        sha256: "b".repeat(64),
      },
    ],
    restoredFiles: [
      {
        relativePath: "pcb/PCB1.epcb2",
        sizeBytes: 423008,
        sha256: "a".repeat(64),
      },
    ],
  };

  const original = JSON.stringify(input);

  const first = publicEvidence(input);
  const second = publicEvidence(first);
  const third = publicEvidence(second);

  for (const value of [first, second, third]) {
    assert.equal(
      value.corruptedRelativePath,
      "pcb/PCB1.epcb2"
    );

    assert.equal(
      value.baselineFiles[0]!.relativePath,
      "pcb/PCB1.epcb2"
    );

    assert.equal(
      value.baselineFiles[1]!.relativePath,
      "sch/Schematic1/P1.esch2"
    );

    assert.equal(
      value.corruptedRelativePath,
      value.baselineFiles[0]!.relativePath
    );

    assert.equal(JSON.stringify(value), original);
  }

  assert.equal(
    JSON.parse(stringifyEvidence(input)).corruptedRelativePath,
    "pcb/PCB1.epcb2"
  );

  assert.equal(
    JSON.parse(encodeInlineEvidence(input)).corruptedRelativePath,
    "pcb/PCB1.epcb2"
  );

  assert.equal(JSON.stringify(input), original);
});

test("E1-R1 canonical relative fields reject unsafe paths without weakening privacy", () => {
  const invalidPaths = [
    "",
    ".",
    "..",
    "./pcb/PCB1.epcb2",
    "../PCB1.epcb2",
    "pcb/../PCB1.epcb2",
    "pcb/./PCB1.epcb2",
    "pcb//PCB1.epcb2",
    "pcb/",
    "/PCB1.epcb2",
    "/tmp/project/PCB1.epcb2",
    "Z:/private/PCB1.epcb2",
    "Z:\\private\\PCB1.epcb2",
    "Z:PCB1.epcb2",
    "\\\\server\\share\\PCB1.epcb2",
    "pcb\\PCB1.epcb2",
    "file:///private/PCB1.epcb2",
    "pcb/PCB1.epcb2:stream",
    "pcb/PCB1.epcb2\u0000",
    "pcb/\nPCB1.epcb2",
  ];

  for (const path of invalidPaths) {
    assert.throws(
      () => assertPublicRelativePath(path),
      /UNSAFE_PUBLIC_RELATIVE_PATH/
    );

    for (const key of [
      "relativePath",
      "corruptedRelativePath",
    ]) {
      assert.throws(
        () => redactEvidenceText(path, key),
        /UNSAFE_PUBLIC_RELATIVE_PATH/
      );

      assert.throws(
        () => stringifyEvidence({ [key]: path }),
        /UNSAFE_PUBLIC_RELATIVE_PATH/
      );

      assert.throws(
        () => encodeInlineEvidence({ [key]: path }),
        /UNSAFE_PUBLIC_RELATIVE_PATH/
      );
    }
  }

  assert.equal(
    redactEvidenceText(
      "Z:\\private\\projects\\Demo.eprj3",
      "projectPath"
    ),
    "Demo.eprj3"
  );

  assert.equal(
    redactEvidenceText(
      "private/folder/file.txt",
      "customRelativePath"
    ),
    "file.txt"
  );

  assert.equal(
    redactEvidenceText(
      "pcb/PCB1.epcb2",
      "corruptedRelativePath"
    ),
    "pcb/PCB1.epcb2"
  );
});

test("E1-R1 nested six-file rollback survives writeEvidencePack JSON and embedded HTML verification", async () => {
  const root = await mkdtemp(
    join(tmpdir(), "vb_e1_nested_pack_")
  );

  const project = join(root, "project");
  const outputDir = join(root, "evidence");

  try {
    await mkdir(join(project, "panel"), {
      recursive: true,
    });

    await mkdir(join(project, "pcb"), {
      recursive: true,
    });

    await mkdir(join(project, "sch", "Schematic1"), {
      recursive: true,
    });

    const files: Array<{
      relativePath: string;
      sizeBytes: number;
      fill: number;
    }> = [
      {
        relativePath: "eprj3-intro.md",
        sizeBytes: 5831,
        fill: 0x41,
      },
      {
        relativePath: "panel/Panel1.epan2",
        sizeBytes: 269,
        fill: 0x42,
      },
      {
        relativePath: "pcb/PCB1.epcb2",
        sizeBytes: 423008,
        fill: 0x43,
      },
      {
        relativePath: "sch/Schematic1/P1.esch2",
        sizeBytes: 697994,
        fill: 0x44,
      },
      {
        relativePath: "sch/Schematic1/Schematic1.ecfg",
        sizeBytes: 306,
        fill: 0x45,
      },
      {
        relativePath: "vb-e1-rescue.eprj3",
        sizeBytes: 2639,
        fill: 0x46,
      },
    ];

    await Promise.all(
      files.map((file) =>
        writeFile(
          join(project, ...file.relativePath.split("/")),
          Buffer.alloc(file.sizeBytes, file.fill)
        )
      )
    );

    const originalTree = scanRollbackTree(project);

    assert.equal(originalTree.length, 6);

    assert.equal(
      originalTree.reduce(
        (sum, file) => sum + file.sizeBytes,
        0
      ),
      1_130_047
    );

    const contractBefore = e1Contract();
    const contractAfter = structuredClone(contractBefore);

    contractAfter.projectPath =
      "Z:\\Users\\synthetic-e1\\vb-e1-rescue.eprj3";

    const rawAudit = await runTransactionalRollbackDrill(
      project,
      { contract: contractAfter }
    );

    const rawAuditBytes = JSON.stringify(rawAudit);

    assert.equal(
      verifyTransactionalRollbackAudit(rawAudit),
      true
    );

    assert.equal(
      rawAudit.corruptedRelativePath,
      "pcb/PCB1.epcb2"
    );

    const publicAudit = publicEvidence(rawAudit);

    assert.equal(
      publicAudit.corruptedRelativePath,
      rawAudit.corruptedRelativePath
    );

    assert.equal(
      verifyTransactionalRollbackAudit(publicAudit),
      true
    );

    const pack = await writeEvidencePack({
      outputDir,
      projectName: "vb-e1-rescue",
      contractBefore,
      contractAfter,
      violationsBefore: [],
      violationsAfter: [],
      appliedEco: [],
      crossVerification: e1Verdict(),
      manufacturing: {},
      rollbackAudit: rawAudit,
      dualModelProposals: {
        proposalA: e1Proposal(),
        proposalB: e1Proposal(),
      },
      readback: {
        origin: "independent_headless",
        beforeFormatValidatePassed: true,
        formatValidatePassed: true,
      },
    });

    const auditJson = await readFile(
      join(outputDir, "rollback-audit.json"),
      "utf8"
    );

    const persistedAudit = JSON.parse(
      auditJson
    ) as TransactionalRollbackAudit;

    const html = await readFile(
      pack.htmlReportPath,
      "utf8"
    );

    const payload = html.match(
      /<script type="application\/json" id="vb-report-data"[^>]*>([\s\S]*?)<\/script>/
    );

    assert.ok(
      payload,
      "E1-R1 embedded application/json payload missing"
    );

    const embedded = JSON.parse(payload[1]!) as {
      rollbackAudit: TransactionalRollbackAudit;
    };

    const embeddedAudit = embedded.rollbackAudit;

    assert.ok(embeddedAudit);

    for (const audit of [
      rawAudit,
      publicAudit,
      persistedAudit,
      embeddedAudit,
    ]) {
      assert.equal(
        audit.corruptedRelativePath,
        "pcb/PCB1.epcb2"
      );

      assert.equal(
        audit.baselineFiles.length,
        6
      );

      assert.equal(
        audit.corruptedFiles.length,
        6
      );

      assert.equal(
        audit.restoredFiles.length,
        6
      );

      assert.equal(
        verifyTransactionalRollbackAudit(audit),
        true
      );

      assert.equal(
        computeRollbackTreeSha256(audit.baselineFiles),
        audit.baselineTreeSha256
      );

      assert.equal(
        computeRollbackTreeSha256(audit.corruptedFiles),
        audit.corruptedTreeSha256
      );

      assert.equal(
        computeRollbackTreeSha256(audit.restoredFiles),
        audit.restoredTreeSha256
      );

      assert.equal(
        audit.baselineTreeSha256,
        rawAudit.baselineTreeSha256
      );

      assert.equal(
        audit.corruptedTreeSha256,
        rawAudit.corruptedTreeSha256
      );

      assert.equal(
        audit.restoredTreeSha256,
        rawAudit.restoredTreeSha256
      );

      assert.equal(
        audit.baselineTreeSha256,
        audit.restoredTreeSha256
      );

      assert.notEqual(
        audit.baselineTreeSha256,
        audit.corruptedTreeSha256
      );

      const baselineTarget = audit.baselineFiles.find(
        (f) =>
          f.relativePath === audit.corruptedRelativePath
      );

      const corruptedTarget = audit.corruptedFiles.find(
        (f) =>
          f.relativePath === audit.corruptedRelativePath
      );

      const restoredTarget = audit.restoredFiles.find(
        (f) =>
          f.relativePath === audit.corruptedRelativePath
      );

      assert.ok(baselineTarget);
      assert.ok(corruptedTarget);
      assert.ok(restoredTarget);

      assert.equal(
        baselineTarget.sizeBytes,
        423008
      );

      assert.equal(
        corruptedTarget.sizeBytes,
        423008 + audit.injectedBytes
      );

      assert.notEqual(
        corruptedTarget.sha256,
        baselineTarget.sha256
      );

      assert.equal(
        restoredTarget.sha256,
        baselineTarget.sha256
      );

      assert.equal(
        restoredTarget.sizeBytes,
        baselineTarget.sizeBytes
      );

      assert.equal(audit.byteExactVerified, true);
      assert.equal(audit.cleanupVerified, true);

      assert.ok(Number.isFinite(audit.durationMs));
      assert.ok(audit.durationMs >= 0);

      assert.equal(
        audit.durationMs,
        rawAudit.durationMs
      );
    }

    assert.deepEqual(persistedAudit, embeddedAudit);

    assert.deepEqual(
      persistedAudit.baselineFiles,
      originalTree
    );

    assert.deepEqual(
      persistedAudit.restoredFiles,
      originalTree
    );

    assert.equal(
      JSON.stringify(rawAudit),
      rawAuditBytes,
      "public serialization mutated the original audit"
    );

    assert.deepEqual(
      scanRollbackTree(project),
      originalTree,
      "source project changed during isolated drill"
    );

    assert.equal(
      auditJson.includes("synthetic-e1"),
      false
    );

    assert.equal(
      html.includes("synthetic-e1"),
      false
    );

    assert.equal(
      auditJson.includes("Z:"),
      false
    );

    assert.equal(
      html.includes("Z:"),
      false
    );

    assert.equal(
      auditJson.includes(root),
      false
    );

    assert.equal(
      html.includes(root),
      false
    );

    // Reproduce the original defect as a negative control.
    // The verifier must continue to reject basename-only tampering.
    const truncated = structuredClone(rawAudit);

    truncated.corruptedRelativePath = "PCB1.epcb2";

    assert.equal(
      verifyTransactionalRollbackAudit(truncated),
      false
    );

    await assert.rejects(
      writeEvidencePack({
        outputDir: join(root, "invalid-evidence"),
        projectName: "invalid-truncated-audit",
        contractBefore,
        contractAfter,
        violationsBefore: [],
        violationsAfter: [],
        appliedEco: [],
        crossVerification: e1Verdict(),
        manufacturing: {},
        rollbackAudit: truncated,
      }),
      /EVIDENCE_ROLLBACK_AUDIT_INVALID/
    );
  } finally {
    await rm(root, {
      recursive: true,
      force: true,
    });
  }
});

test("E1-R1 rollback distinguishes identical basenames across nested directories", async () => {
  const project = await mkdtemp(
    join(tmpdir(), "vb_e1_duplicate_names_")
  );

  try {
    await mkdir(join(project, "pcb"));
    await mkdir(join(project, "secondary"));

    await writeFile(
      join(project, "board.eprj3"),
      '{"project":"duplicate-basename-test"}',
      "utf8"
    );

    await writeFile(
      join(project, "pcb", "PCB1.epcb2"),
      '{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"first"}',
      "utf8"
    );

    await writeFile(
      join(project, "secondary", "PCB1.epcb2"),
      '{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"second"}',
      "utf8"
    );

    const original = scanRollbackTree(project);

    const audit = await runTransactionalRollbackDrill(
      project,
      { contract: e1Contract() }
    );

    const serialized = JSON.parse(
      stringifyEvidence(audit)
    ) as TransactionalRollbackAudit;

    assert.equal(
      verifyTransactionalRollbackAudit(serialized),
      true
    );

    assert.equal(
      serialized.corruptedRelativePath,
      "pcb/PCB1.epcb2"
    );

    const matchingNames = serialized.baselineFiles
      .filter(
        (file) => file.relativePath.endsWith("/PCB1.epcb2")
      )
      .map((file) => file.relativePath);

    assert.deepEqual(matchingNames, [
      "pcb/PCB1.epcb2",
      "secondary/PCB1.epcb2",
    ]);

    const secondaryBefore = serialized.baselineFiles.find(
      (file) =>
        file.relativePath === "secondary/PCB1.epcb2"
    );

    const secondaryCorrupted = serialized.corruptedFiles.find(
      (file) =>
        file.relativePath === "secondary/PCB1.epcb2"
    );

    assert.ok(secondaryBefore);
    assert.ok(secondaryCorrupted);

    assert.deepEqual(
      secondaryBefore,
      secondaryCorrupted
    );

    const wrongTarget = structuredClone(serialized);

    wrongTarget.corruptedRelativePath =
      "secondary/PCB1.epcb2";

    assert.equal(
      verifyTransactionalRollbackAudit(wrongTarget),
      false
    );

    assert.deepEqual(
      scanRollbackTree(project),
      original
    );
  } finally {
    await rm(project, {
      recursive: true,
      force: true,
    });
  }
});


import {
  computeLdoPowerReview,
} from "../src/evidence-pack.ts";

test("E1-R2 footprint fallback preserves explicit source provenance", () => {
  const before = e1Contract();
  const after = structuredClone(before);

  const oldPart = before.components[0]!;
  const newPart = after.components[0]!;

  oldPart.footprintName = {
    observed: "",
    required: "SOT-223",
    evidence: [],
  };

  newPart.footprintName = {
    observed: "   ",
    required: "SOT-23-5",
    evidence: [],
  };

  const diff = computePcbGeometricDiff(
    before,
    after,
    []
  );

  const row = diff.components.find(
    (c) => c.designator === "U1"
  )!;

  assert.equal(row.before!.footprint, "SOT-223");
  assert.equal(row.after!.footprint, "SOT-23-5");

  assert.equal(
    row.before!.footprintSource,
    "required"
  );

  assert.equal(
    row.after!.footprintSource,
    "required"
  );

  // Required-only differences cannot establish a measured change.
  assert.equal(row.footprintChanged, false);
  assert.equal(row.padTopologyChanged, false);

  newPart.footprintName.observed = "SOT-23-5-A";

  const actual = computePcbGeometricDiff(
    before,
    after,
    []
  ).components.find((c) => c.designator === "U1")!;

  assert.equal(
    actual.after!.footprint,
    "SOT-23-5-A"
  );

  assert.equal(
    actual.after!.footprintSource,
    "observed"
  );

  delete newPart.footprintName.required;
  newPart.footprintName.observed = "";

  const unavailable = computePcbGeometricDiff(
    before,
    after,
    []
  ).components.find((c) => c.designator === "U1")!;

  assert.equal(unavailable.after!.footprint, null);
  assert.equal(unavailable.after!.footprintSource, null);
});

test("E1-R2 report distinguishes synthesis from observed contract mode", async () => {
  const outputDir = await mkdtemp(
    join(tmpdir(), "vb_e1_mode_")
  );

  try {
    const before = e1Contract();
    const after = e1Contract();

    before.mode = "synthesis";
    after.mode = "diagnosis_eco";

    delete before.pcbPhysical;

    for (const component of before.components) {
      delete component.pcbPlacement;
    }

    const pack = await writeEvidencePack({
      outputDir,
      projectName: "synthesis-mode-test",
      contractBefore: before,
      contractAfter: after,
      violationsBefore: [],
      violationsAfter: [],
      appliedEco: [],
      manufacturing: {},
      crossVerification: e1Verdict(),
      blindAuditContext: {
        phase: "post_synthesis",
        violations: [],
        verdict: e1Verdict(),
      },
      readback: {
        origin: "independent_headless",
        formatValidatePassed: true,
      },
    });

    const metadata = JSON.parse(
      await readFile(
        join(outputDir, "evidence-metadata.json"),
        "utf8"
      )
    );

    assert.equal(metadata.mode, "synthesis");

    assert.equal(
      metadata.contractAfterMode,
      "diagnosis_eco"
    );

    const contract = JSON.parse(
      await readFile(
        join(outputDir, "hardware-contract.json"),
        "utf8"
      )
    );

    assert.equal(contract.mode, "diagnosis_eco");
    assert.equal(after.mode, "diagnosis_eco");

    const html = await readFile(
      pack.htmlReportPath,
      "utf8"
    );

    const payload = html.match(
      /<script type="application\/json" id="vb-report-data"[^>]*>([\s\S]*?)<\/script>/
    );

    assert.ok(payload);

    const data = JSON.parse(payload[1]!);

    assert.equal(data.mode, "synthesis");
    assert.equal(data.diff.hasPhysicalBefore, false);

    await writeEvidencePack({
      outputDir,
      projectName: "audit-mode-test",
      contractAfter: after,
      violationsBefore: [],
      violationsAfter: [],
      appliedEco: [],
      manufacturing: {},
      crossVerification: e1Verdict(),
      blindAuditContext: {
        phase: "audit",
        violations: [],
        verdict: e1Verdict(),
      },
      readback: {
        origin: "audit_headless",
      },
    });

    const auditMetadata = JSON.parse(
      await readFile(
        join(outputDir, "evidence-metadata.json"),
        "utf8"
      )
    );

    assert.equal(
      auditMetadata.mode,
      "diagnosis_eco"
    );
  } finally {
    await rm(outputDir, {
      recursive: true,
      force: true,
    });
  }
});

test("E1-R2 LDO reference conflict is disclosed independently of frozen benchmark verdict", () => {
  const contract = e1Contract();
  const target = contract.components[0]!;

  target.role = "ldo";
  target.mpn.observed = "ME6211C33M5G-N";
  target.lcscPartNumber.observed = "C82942";

  target.regulatorSpec = {
    topology: "LDO",
    vinMinV: 2,
    vinMaxV: 6,
    voutV: 3.3,
    maxOutputCurrentMa: 500,
    minEffectiveOutputCapUf: 1,
  };

  const comparison = {
    batchSizeBoards: 100,
    beforeTotalRmb: 1332.15,
    afterTotalRmb: 1058.20,
    netSavingsRmb: 273.95,
    savingsPct: 20.56,
    beforeFeederFeeRmb: 200,
    afterFeederFeeRmb: 80,
    feederFeeSavingsRmb: 120,
    stockoutBeforeCount: 1,
    stockoutAfterCount: 0,
    lineItems: [],
    capabilityDelta: {
      sourceMpn: "AMS1117-3.3",
      targetMpn: "ME6211C33M5G-N",
      sourceRatedCurrentMa: 800,
      targetRatedCurrentMa: 500,
      systemPeakDemandMa: 250,
      systemContinuousDemandMa: 150,
      peakCurrentMarginRatio: 2,
      continuousCurrentMarginRatio: 500 / 150,
      worstCaseVinMaxV: 5.5,
      targetVinMaxV: 6,
      vinHeadroomV: 0.5,
      worstCaseAmbientTempC: 40,
      worstCaseTjAt40C: 99.4,
      maxAllowedTjC: 125,
      loadEnvelopePreserved: true,
      disclosureNote: "Synthetic regression fixture",
    },
  };

  const reference = {
    lcsc: "C82942",
    mpn: "ME6211C33M5G-N",
    ratedDissipationMw: 300,
    referenceAmbientC: 25,
    source: "Synthetic regression reference",
  };

  const original = JSON.stringify(comparison);

  const review = computeLdoPowerReview(
    contract,
    comparison,
    reference
  );

  assert.ok(review);

  assert.equal(review.continuousDropLossMw, 330);
  assert.equal(review.peakDropLossMw, 550);
  assert.equal(review.exceedsReference, true);
  assert.equal(review.status, "EXCEEDS_REFERENCE_PD");
  assert.equal(review.hardwareThermalRelease, "HOLD");

  assert.equal(
    review.benchmarkLoadEnvelopePreserved,
    true
  );

  assert.equal(JSON.stringify(comparison), original);

  const wrongSku = computeLdoPowerReview(
    contract,
    comparison,
    {
      ...reference,
      lcsc: "C10002",
    }
  );

  assert.ok(wrongSku);
  assert.equal(wrongSku.reference, null);
  assert.equal(wrongSku.exceedsReference, null);

  assert.equal(
    wrongSku.status,
    "THERMAL_QUALIFICATION_UNVERIFIED"
  );

  assert.equal(
    computeLdoPowerReview(contract, undefined),
    null
  );
});

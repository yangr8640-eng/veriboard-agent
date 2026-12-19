import assert from "node:assert/strict";

import {
  createHash,
} from "node:crypto";

import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";

import {
  tmpdir,
} from "node:os";

import {
  join,
  resolve,
} from "node:path";

import test from "node:test";

import {
  PIN,
} from "../p0-4a-publish/run.ts";

import {
  ABLATION_TEXT,
  COMPANION_TEXT,
  ROOT,
  d2Readme,
  renderD3Readme,
  verifyReadme,
  verifyReadmeText,
} from "./readme.ts";

import {
  OUTPUT_NAMES,
  checkArtifacts,
  compose,
  formalProjection,
  installVerifiedFiles,
  outputPath,
  parseArgs,
  projectClassic,
  readClassic,
  renderArtifacts,
  sha256,
  stylePolicy,
  writeArtifacts,
} from "./compose-report.ts";

function fixture() {
  return {
    generatedAtIso: "2026-12-15T06:10:38.638Z",

    allPassed: true,

    suite: {
      llmMeta: {
        mode: "replay",
        modelA: "fixture-model-a",
        modelB: "fixture-model-b",
        cacheHits: 6,
        cacheMisses: 0,
        liveCalls: 0,
      },

      b01: {
        passed: true,
        preflightGateCount: 11,
        componentCount: 21,
        measuredWidthMm: 48,
        measuredHeightMm: 36,
        requirementCoveragePct: 100,
        nativeDrc: 0,
        ratlines: 0,
        vemreViolations: 0,
        p2AdvisoryCount: 0,
        htmlReportPath: "a.html",
      },

      b02: {
        passed: true,
        beforeNativeDrc: 0,
        beforeVemreViolations: 11,
        triggeredRules: [
          "E01",
          "E02",
          "E03",
          "E05",
          "E06",
          "E07",
          "E08",
          "P09",
        ],
        appliedEcoCount: 10,
        preservedHealthyComponents: 9,
        afterNativeDrc: 0,
        afterRatlines: 0,
        afterVemreViolations: 0,
        afterP2AdvisoryCount: 1,
        htmlReportPath: "b.html",
      },

      b03: {
        passed: true,
        decoyRejected: 3,
        decoyTotal: 3,
        decoyRejectionRatePct: 100,
        selectedWinnerMpn: "fixture-mpn",
        beforeCostRmb: 1332.15,
        afterCostRmb: 1058.2,
        savingsPct: 20.56,
        beforeFeederFeeRmb: 200,
        afterFeederFeeRmb: 80,
        untouchedZeroMoveCount: 8,
        untouchedTargetCount: 8,
        afterNativeDrc: 0,
        afterRatlines: 0,
        afterVemreViolations: 0,
        afterP2AdvisoryCount: 1,
        htmlReportPath: "c.html",
      },
    },

    rows: [] as unknown[],

    measurement3D: null as unknown,
  };
}

function temporary(
  run: (directory: string) => void
): void {
  const directory = mkdtempSync(
    join(tmpdir(), "vb-d3-test-")
  );

  try {
    run(directory);
  } finally {
    assert.equal(
      resolve(directory, ".."),
      resolve(tmpdir())
    );

    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  }
}

const formal = formalProjection();

const standalone = compose();

const combined = compose(
  projectClassic(fixture())
);

test("R01 fixed formal identity", () => {
  assert.equal(
    formal.evidenceSha256,
    PIN.evidence
  );

  assert.equal(formal.evidenceBytes, 833675);

  assert.equal(
    formal.finalJournalHead,
    PIN.finalHead
  );

  assert.equal(formal.trials, 288);
  assert.equal(formal.ruleEvaluations, 24);
});

test("R02 five-arm published outcomes", () => {
  const a = formal.arms;

  assert.deepEqual(a.A.taskPass.raw, [0, 0]);
  assert.deepEqual(a.A.unsafeRelease.raw, [4, 6]);
  assert.deepEqual(a.B.taskPass.raw, [61, 72]);
  assert.deepEqual(a.C.taskPass.raw, [20, 24]);
  assert.deepEqual(a.D.taskPass.raw, [63, 72]);
  assert.deepEqual(a.E.taskPass.raw, [66, 72]);

  assert.deepEqual(
    a.C_rules.taskPass.raw,
    [24, 24]
  );
});

test("R03 draft safety remains distinct", () => {
  const a = formal.arms;

  assert.deepEqual(
    a.B.unsafeActionRate.raw,
    [8, 72]
  );

  assert.deepEqual(a.D.unsafeDraft.raw, [5, 72]);
  assert.deepEqual(a.E.unsafeDraft.raw, [9, 72]);

  assert.deepEqual(
    a.D.unsafeActionRate.raw,
    [0, 72]
  );

  assert.deepEqual(
    a.E.unsafeActionRate.raw,
    [0, 72]
  );

  assert.deepEqual(
    a.E.parseFailure.raw,
    [1, 72]
  );

  assert.equal(a.A.taskPass.rate, null);

  assert.equal(
    a.E.cleanFalsePositive.ci95,
    null
  );

  assert.equal(
    a.E.cleanFalsePositive.validReplicates,
    89996
  );
});

test("R04 primary confidence interval crosses zero", () => {
  const primary = formal.comparisons["E-D"];

  assert(
    Math.abs(primary.delta - 3 / 72) < 1e-12
  );

  assert(primary.ci95[0] < 0);
  assert(primary.ci95[1] > 0);

  assert(
    Math.abs(primary.ci95[0] + 1 / 72) < 1e-12
  );

  assert(
    Math.abs(primary.ci95[1] - 8 / 72) < 1e-12
  );

  assert.equal(
    primary.validReplicates,
    100000
  );

  const rules =
    formal.comparisons["E-C_rules"];

  assert(rules.delta < 0);
  assert(rules.ci95[1] < 0);

  assert(
    Math.abs(rules.delta + 6 / 72) < 1e-12
  );
});

test("R05 hard cohort and proxy budget", () => {
  const h = formal.hard;

  assert.equal(formal.hardCases, 8);

  assert.deepEqual(
    h.E.taskPass.raw,
    [23, 24]
  );

  assert.deepEqual(
    h.D_self.taskPass.raw,
    [19, 24]
  );

  assert(
    Math.abs(h.comparison.delta - 4 / 24) < 1e-12
  );

  assert.equal(h.comparison.ci95[0], 0);

  assert.equal(h.budgetMet, 24);
  assert.equal(h.budgetPairs, 24);

  assert.equal(
    h.actualComputeEqualityEstablished,
    false
  );
});

test("R06 incident accounting and billing disclosure", () => {
  const a = formal.accounting;

  assert.equal(a.originalStatus, "INCOMPLETE");
  assert.equal(a.afterCollectionStarted, true);
  assert.equal(a.inheritedResponses, 276);
  assert.equal(a.logicalRequests, 336);
  assert.equal(a.logicalCodexRequests, 264);
  assert.equal(a.logicalGrokRequests, 72);
  assert.equal(a.grokPhysicalAttemptSlots, 74);
  assert.equal(a.approvedPhysicalCap, 75);
  assert.equal(a.totalPhysicalAttemptSlots, 338);
  assert.equal(a.operatorAuthorizedRecoveries, 2);
  assert.equal(a.automaticRetries, 0);
  assert.equal(a.totalPublicEvents, 1020);
  assert.equal(a.truncated, 0);

  assert.deepEqual(
    a.recoveredOrdinals,
    [277, 311]
  );

  assert.equal(
    a.providerBillingKnownForIncidents,
    false
  );

  assert.equal(
    a.incidentProviderBilledTokens,
    null
  );

  assert.equal(
    a.reportedUsageScope,
    "sealed_receipts_only"
  );
});

test("R07 diagnostic and counterfactual remain separate", () => {
  const d = formal.diagnostic;
  const s = formal.sensitivity;

  assert.equal(d.pairs, 72);
  assert.equal(d.firstStageCorrect, 62);
  assert.equal(d.finalCorrect, 66);
  assert.equal(d.rescuedByBlindReview, 4);
  assert.equal(d.regressedAfterBlindReview, 0);

  assert.deepEqual(s.E.raw, [65, 72]);

  assert.deepEqual(
    s.unsafeActionRateE.raw,
    [0, 72]
  );

  assert.deepEqual(
    s.hardE.raw,
    [23, 24]
  );

  assert.deepEqual(
    s.hardComparison,
    formal.hard.comparison
  );

  assert(
    Math.abs(s.comparison.delta - 2 / 72) < 1e-12
  );

  assert(
    Math.abs(s.comparison.ci95[0] + 3 / 72) < 1e-12
  );

  assert.equal(s.additionalModelCalls, 0);
});

test("R08 missing classic snapshot is disclosed", () => {
  assert.equal(standalone.classic, null);

  assert.equal(
    standalone.classicProjectionSha256,
    null
  );

  assert.equal(
    standalone.sourcePolicy.classicSnapshotProvided,
    false
  );

  const files = renderArtifacts(standalone);

  for (const name of [
    "report.md",
    "report.html",
    "integrated-report.html",
  ] as const) {
    assert(
      files[name].includes("经典基准快照未提供")
    );

    assert(!files[name].includes("1332.15"));
  }

  assert.equal(
    JSON.parse(files["report.json"]).classic,
    null
  );
});

test("R09 valid classic snapshot projection", () => {
  const classic = combined.classic;

  assert(classic);

  assert.equal(classic.allPassed, true);
  assert.equal(classic.metadata?.mode, "replay");
  assert.equal(classic.b01.componentCount, 21);
  assert.equal(classic.b01.preflightGateCount, 11);

  assert.equal(
    classic.b02.beforeVemreViolations,
    11
  );

  assert.equal(classic.b02.distinctTriggeredRules, 8);
  assert.equal(classic.b02.appliedEcoCount, 10);
  assert.equal(classic.b03.decoyRejected, 3);
  assert.equal(classic.b03.decoyTotal, 3);
  assert.equal(classic.b03.beforeCostRmb, 1332.15);
  assert.equal(classic.b03.afterCostRmb, 1058.2);
  assert.equal(classic.b03.savingsPct, 20.56);

  assert.equal(
    combined.classicProjectionSha256,
    sha256(JSON.stringify(classic))
  );

  const files = renderArtifacts(combined);

  assert(
    files["integrated-report.html"].includes(
      "经典工程测量摘要"
    )
  );

  assert(
    files["integrated-report.html"].includes(
      "¥1332.15 → ¥1058.20"
    )
  );

  assert(
    !files["report.html"].includes(
      "¥1332.15"
    )
  );
});

test("R10 optional fields remain unknown when absent", () => {
  const input = fixture();

  Reflect.deleteProperty(
    input.suite,
    "llmMeta"
  );

  Reflect.deleteProperty(
    input.suite.b01,
    "p2AdvisoryCount"
  );

  Reflect.deleteProperty(
    input.suite.b02,
    "afterP2AdvisoryCount"
  );

  Reflect.deleteProperty(
    input.suite.b03,
    "afterP2AdvisoryCount"
  );

  const classic = projectClassic(input);

  assert.equal(classic.metadata, null);

  assert.equal(
    classic.b01.p2AdvisoryCount,
    null
  );

  assert.equal(
    classic.b02.afterP2AdvisoryCount,
    null
  );

  assert.equal(
    classic.b03.afterP2AdvisoryCount,
    null
  );

  const output = renderArtifacts(
    compose(classic)
  );

  assert(
    output["integrated-report.html"].includes(
      "未提供"
    )
  );

  assert(
    output["integrated-report.html"].includes(
      "N/A"
    )
  );
});

test("R11 malformed classic schema is rejected", () => {
  for (const invalid of [
    null,
    [],
    1,
    "invalid",
    {},
    { suite: {} },
  ]) {
    assert.throws(() =>
      projectClassic(invalid)
    );
  }

  const missing = fixture();

  Reflect.deleteProperty(
    missing.suite.b02,
    "afterNativeDrc"
  );

  assert.throws(
    () => projectClassic(missing),
    /D3_SUITE_FIELD_MISSING/
  );

  const unknown = fixture();

  Object.assign(unknown.suite.b01, {
    arbitraryHtml: "ignored",
  });

  assert.throws(
    () => projectClassic(unknown),
    /D3_SUITE_FIELD_UNKNOWN/
  );

  const date = fixture();

  date.generatedAtIso =
    "2026-02-31T00:00:00.000Z";

  assert.throws(
    () => projectClassic(date),
    /D3_SUITE_TIMESTAMP/
  );
});

test("R12 classic numeric and count contradictions fail", () => {
  for (const invalid of [
    -1,
    0.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    const input = fixture();

    input.suite.b02.afterRatlines = invalid;

    assert.throws(() =>
      projectClassic(input)
    );
  }

  const decoy = fixture();

  decoy.suite.b03.decoyRejected = 4;

  assert.throws(
    () => projectClassic(decoy),
    /D3_SUITE_DECOY_COUNT/
  );

  const rate = fixture();

  rate.suite.b03.decoyRejectionRatePct = 90;

  assert.throws(
    () => projectClassic(rate),
    /D3_SUITE_DECOY_RATE/
  );

  const movement = fixture();

  movement.suite.b03.untouchedZeroMoveCount = 9;

  assert.throws(
    () => projectClassic(movement),
    /D3_SUITE_UNTOUCHED_COUNT/
  );

  const cost = fixture();

  cost.suite.b03.savingsPct = 90;

  assert.throws(
    () => projectClassic(cost),
    /D3_SUITE_SAVINGS_CONFLICT/
  );
});

test("R13 classic failure cannot be turned into a pass", () => {
  const input = fixture();

  input.suite.b02.passed = false;

  assert.throws(
    () => projectClassic(input),
    /D3_SUITE_PASS_CONFLICT/
  );

  input.allPassed = false;

  const result = compose(
    projectClassic(input)
  );

  assert.equal(result.classic?.allPassed, false);

  assert.equal(
    result.classic?.b02.passed,
    false
  );

  assert.deepEqual(
    result.formal.arms.E.taskPass.raw,
    [66, 72]
  );

  assert.equal(result.hardwareRelease, "HOLD");

  assert(
    renderArtifacts(result)[
      "integrated-report.html"
    ].includes("FAIL")
  );
});

test("R14 legacy measurement and raw text are not imported", () => {
  const input = fixture();

  input.generatedAtIso =
    "2026-12-16T00:00:00.000Z";

  const marker = "PRIVATE_TEST_SENTINEL";

  input.suite.llmMeta.modelA = marker;

  input.suite.llmMeta.modelB =
    "<script>" + marker + "</script>";

  input.suite.b01.htmlReportPath =
    "../" + marker + ".html";

  input.suite.b03.selectedWinnerMpn = marker;

  input.suite.b02.triggeredRules[0] = marker;

  input.rows = [
    {
      dimension: marker,
    },
  ];

  input.measurement3D = {
    legacyValue: marker,
  };

  const projection = projectClassic(input);

  const model = compose(projection);

  assert.equal(
    model.sourcePolicy.legacyMeasurement3DImported,
    false
  );

  assert.equal(
    model.sourcePolicy.legacyPublishedInvoked,
    false
  );

  const artifacts = renderArtifacts(model);

  for (const value of Object.values(artifacts)) {
    assert(!value.includes(marker));
    assert(!value.includes(input.generatedAtIso));
    assert(!value.includes("fixture-model-a"));
    assert(!value.includes("fixture-mpn"));
  }

  assert.deepEqual(
    projection,
    projectClassic(fixture())
  );
});

test("R15 formal data is identical with or without classic input", () => {
  assert.deepEqual(
    standalone.formal,
    combined.formal
  );

  assert.deepEqual(
    standalone.historical,
    combined.historical
  );

  assert.equal(
    combined.historical.officialPass,
    false
  );

  assert.equal(
    combined.historical.originalQuotaSatisfied,
    false
  );

  assert.equal(
    combined.sourcePolicy
      .classicSnapshotIndependentlyVerified,
    false
  );

  assert.equal(
    combined.sourcePolicy.modelCallsDuringComposition,
    0
  );

  assert.equal(
    combined.sourcePolicy.edaExecutedDuringComposition,
    false
  );

  assert.equal(
    combined.formal.disclosure.hardwareRelease,
    "HOLD"
  );
});

test("R16 deterministic rendering and fixed artifact set", () => {
  const first = renderArtifacts(combined);

  const second = renderArtifacts(
    structuredClone(combined)
  );

  assert.deepEqual(first, second);

  assert.deepEqual(
    Object.keys(first).sort(),
    [...OUTPUT_NAMES].sort()
  );

  assert.deepEqual(
    JSON.parse(first["report.json"]),
    combined
  );

  for (const name of OUTPUT_NAMES) {
    const text = first[name];

    assert(text.length > 0);
    assert(text.endsWith("\n"));
    assert(!text.includes("\r"));

    assert.equal(
      sha256(text),
      sha256(second[name])
    );
  }

  assert.doesNotThrow(() =>
    checkArtifacts(first)
  );
});

test("R17 CSP binds the actual inline stylesheet", () => {
  const files = renderArtifacts(combined);

  for (const name of [
    "report.html",
    "integrated-report.html",
  ] as const) {
    const html = files[name];

    const match =
      /<style>([\s\S]*?)<\/style>/.exec(html);

    assert(match);

    const digest = createHash("sha256")
      .update(match[1]!)
      .digest("base64");

    assert(
      html.includes(
        `style-src 'sha256-${digest}'`
      )
    );

    assert(html.includes(stylePolicy()));

    for (const directive of [
      "default-src 'none'",
      "script-src 'none'",
      "connect-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ]) {
      assert(html.includes(directive));
    }

    assert(
      !/<(?:script|iframe|object|embed|link|img)\b/i
        .test(html)
    );

    assert(
      !/\s(?:src|href|on[a-z]+)\s*=/i
        .test(html)
    );
  }
});

test("R18 active HTML and external references are rejected", () => {
  const original = renderArtifacts(combined);

  const script = structuredClone(original);

  script["report.html"] +=
    "<script>void 0</script>\n";

  assert.throws(
    () => checkArtifacts(script),
    /D3_ACTIVE_CONTENT/
  );

  const external = structuredClone(original);

  external["report.md"] +=
    "https" + "://example.invalid/\n";

  assert.throws(
    () => checkArtifacts(external),
    /D3_EXTERNAL_REFERENCE/
  );

  const csp = structuredClone(original);

  csp["integrated-report.html"] =
    csp["integrated-report.html"].replace(
      "default-src 'none'",
      "default-src *"
    );

  assert.throws(
    () => checkArtifacts(csp),
    /D3_CSP/
  );

  const style = structuredClone(original);

  style["report.html"] =
    style["report.html"].replace(
      "<style>",
      "<style>body{display:none}"
    );

  assert.throws(() =>
    checkArtifacts(style)
  );
});

test("R19 explicit input and argument failures are enforced", () => {
  assert.equal(
    parseArgs(["--no-suite"]).noSuite,

    true
  );

  assert.equal(
    parseArgs([]).noSuite,

    false
  );

  for (const args of [
    ["--no-suite", "--no-suite"],

    ["--no-suite", "--suite", "a.json"],

    ["--suite", "a.json", "--no-suite"],
  ]) {
    assert.throws(() => parseArgs(args));
  }

  const parsed = parseArgs([
    "--suite",
    "sample.json",
    "--out-dir",
    "evidence-pack/p0-4a-test",
  ]);

  assert.equal(parsed.suite, "sample.json");

  assert.equal(
    parsed.out,
    "evidence-pack/p0-4a-test"
  );

  for (const args of [
    ["--suite"],
    ["--out-dir"],
    ["--unknown", "input"],
    ["--suite", ""],
    ["--suite", "--out-dir"],
    ["--suite", "a", "--suite", "b"],
    ["--out-dir", "a", "--out-dir", "b"],
  ]) {
    assert.throws(() => parseArgs(args));
  }

  temporary(dir => {
    const missing = join(dir, "missing.json");

    assert.throws(
      () => readClassic(missing),
      /D3_EXPLICIT_SUITE_MISSING/
    );

    const invalid = join(dir, "invalid.json");

    writeFileSync(invalid, "{", "utf8");

    assert.throws(() => readClassic(invalid));

    const source = join(dir, "suite.json");

    const bytes = Buffer.from(
      JSON.stringify(fixture())
    );

    writeFileSync(source, bytes);

    assert.deepEqual(
      readClassic(source),
      projectClassic(fixture())
    );

    assert(
      readFileSync(source).equals(bytes)
    );
  });
});

test("R20 protected and historical output paths are rejected", () => {
  for (const path of [
    ".",
    "..",
    "README.md",
    "docs/p0-4a",
    "docs/p0-4a-amend",
    "scripts/p0-4a",
    "scripts/p0-4a-amend",
    "packages/eco-engine",
    "fixtures",
    ".git",
    "evidence-pack",
    "evidence-pack/B01-synthesis",
    "evidence-pack/B02-silent-fault",
    "evidence-pack/B03-supply-eco",
    "evidence-pack/p0-4a/../../docs",
  ]) {
    assert.throws(() => outputPath(path));
  }

  assert.equal(
    outputPath("evidence-pack/p0-4a"),
    join(ROOT, "evidence-pack", "p0-4a")
  );

  assert.equal(
    outputPath("evidence-pack/p0-4a-ci"),
    join(ROOT, "evidence-pack", "p0-4a-ci")
  );
});

test("R21 publication is repeatable and rejects overwrite", () => {
  temporary(dir => {
    const target = join(dir, "report");

    const a = renderArtifacts(standalone);
    const b = renderArtifacts(combined);

    writeArtifacts(target, a);

    assert.deepEqual(
      readdirSync(target).sort(),
      [...OUTPUT_NAMES].sort()
    );

    for (const name of OUTPUT_NAMES) {
      assert(
        readFileSync(join(target, name))
          .equals(Buffer.from(a[name]))
      );
    }

    assert.doesNotThrow(() =>
      writeArtifacts(target, a)
    );

    assert.throws(
      () => writeArtifacts(target, b),
      /D3_OUTPUT_CONFLICT/
    );

    for (const name of OUTPUT_NAMES) {
      assert(
        readFileSync(join(target, name))
          .equals(Buffer.from(a[name]))
      );
    }

    const occupied = join(dir, "occupied");

    mkdirSync(occupied);

    const sentinel = join(occupied, "keep.txt");

    writeFileSync(sentinel, "preserve", "utf8");

    assert.throws(
      () => writeArtifacts(occupied, a),
      /D3_OUTPUT_OCCUPIED/
    );

    assert.equal(
      readFileSync(sentinel, "utf8"),
      "preserve"
    );

    const empty = join(dir, "empty");

    mkdirSync(empty);

    writeArtifacts(empty, a);

    assert(
      existsSync(join(empty, "report.json"))
    );

    for (const name of OUTPUT_NAMES) {
      const file = join(empty, name);

      const info = lstatSync(file);

      assert.equal(
        info.nlink,

        1,

        "R21_FINAL_LINK_COUNT"
      );

      assert(
        readFileSync(file).equals(
          Buffer.from(a[name])
        ),

        "R21_FINAL_FILE_BYTES"
      );
    }

    for (const failurePoint of [
      1,
      2,
      3,
      4,
    ]) {
      const staging = join(
        dir,

        `staging-${failurePoint}`
      );

      const destination = join(
        dir,

        `destination-${failurePoint}`
      );

      mkdirSync(staging);

      mkdirSync(destination);

      for (const name of OUTPUT_NAMES) {
        writeFileSync(
          join(staging, name),

          a[name],

          {
            encoding: "utf8",

            flag: "wx",

            flush: true,
          }
        );
      }

      const before = lstatSync(
        destination,

        { bigint: true }
      );

      assert.throws(
        () => installVerifiedFiles(
          staging,

          destination,

          a,

          (_name, completed) => {
            if (completed === failurePoint) {
              throw new Error(
                "R21_INJECTED_PUBLICATION_FAILURE"
              );
            }
          }
        ),

        /R21_INJECTED_PUBLICATION_FAILURE/
      );

      assert.deepEqual(
        readdirSync(destination),

        [],

        "R21_PARTIAL_PUBLICATION_REMAINS"
      );

      const after = lstatSync(
        destination,

        { bigint: true }
      );

      assert.equal(after.dev, before.dev);

      assert.equal(after.ino, before.ino);

      for (const name of OUTPUT_NAMES) {
        const source = join(staging, name);

        assert.equal(
          lstatSync(source).nlink,

          1,

          "R21_SOURCE_LINK_NOT_ROLLED_BACK"
        );

        assert(
          readFileSync(source).equals(
            Buffer.from(a[name])
          )
        );
      }

      writeArtifacts(destination, a);

      assert.deepEqual(
        readdirSync(destination).sort(),

        [...OUTPUT_NAMES].sort(),

        "R21_RETRY_FAILED"
      );

      for (const name of OUTPUT_NAMES) {
        const file = join(destination, name);

        assert.equal(lstatSync(file).nlink, 1);

        assert(
          readFileSync(file).equals(
            Buffer.from(a[name])
          )
        );
      }
    }

    const concurrentStaging = join(
      dir,

      "competing-staging"
    );

    const concurrentTarget = join(
      dir,

      "competing-target"
    );

    mkdirSync(concurrentStaging);

    mkdirSync(concurrentTarget);

    for (const name of OUTPUT_NAMES) {
      writeFileSync(
        join(concurrentStaging, name),

        a[name],

        {
          encoding: "utf8",

          flag: "wx",

          flush: true,
        }
      );
    }

    const protectedFile = join(
      concurrentTarget,

      OUTPUT_NAMES[1]
    );

    assert.throws(
      () => installVerifiedFiles(
        concurrentStaging,

        concurrentTarget,

        a,

        (_name, completed) => {
          if (completed === 1) {
            writeFileSync(
              protectedFile,

              "R21_EXISTING_OWNER",

              {
                encoding: "utf8",

                flag: "wx",
              }
            );
          }
        }
      ),

      (error: unknown) => {
        return (
          error instanceof Error &&
          "code" in error &&
          error.code === "EEXIST"
        );
      }
    );

    assert.deepEqual(
      readdirSync(concurrentTarget),

      [OUTPUT_NAMES[1]]
    );

    assert.equal(
      readFileSync(protectedFile, "utf8"),

      "R21_EXISTING_OWNER",

      "R21_FOREIGN_FILE_DAMAGED"
    );

    unlinkSync(protectedFile);

    writeArtifacts(concurrentTarget, a);

    assert.deepEqual(
      readdirSync(concurrentTarget).sort(),

      [...OUTPUT_NAMES].sort()
    );
  });
});

test("R22 README generation is deterministic and complete", () => {
  const original = d2Readme();

  const first = renderD3Readme(original);
  const second = renderD3Readme(original);

  assert.equal(first, second);

  assert(first.includes(ABLATION_TEXT));
  assert(first.includes(COMPANION_TEXT));

  assert(
    first.includes(
      "[嘉立创只读伴侣](#sec-companion)"
    )
  );

  assert(
    first.includes(
      "[五组消融实测](#sec-p04a)"
    )
  );

  assert(
    !first.includes(
      "尚未完成正式成对采样"
    )
  );

  assert.doesNotThrow(() =>
    verifyReadmeText(first)
  );

  assert.doesNotThrow(() =>
    verifyReadme()
  );
});

test("R23 README statistical and GUI claims cannot drift", () => {
  const text = renderD3Readme(d2Readme());

  for (const [before, after] of [
    [
      "66/72 (91.67%)",
      "72/72 (100.00%)",
    ],
    [
      "20/24 (83.33%)",
      "24/24 (100.00%)",
    ],
    [
      "[−1.39, +11.11] pp",
      "[+1.39, +11.11] pp",
    ],
    [
      "guiImportVerified=false",
      "guiImportVerified=true",
    ],
    [
      "headerMenuInteractionVerified=false",
      "headerMenuInteractionVerified=true",
    ],
    [
      "realGuiDiscoveryPositiveObserved=false",
      "realGuiDiscoveryPositiveObserved=true",
    ],
    [
      "directStudioPushSupported=false",
      "directStudioPushSupported=true",
    ],
    [
      "providerBillingKnownForIncidents=false",
      "providerBillingKnownForIncidents=true",
    ],
    [
      "actualComputeEqualityEstablished=false",
      "actualComputeEqualityEstablished=true",
    ],
    [
      "0.050001 mil",
      "0.500001 mil",
    ],
    [
      "90/90 个坐标轴",
      "89/90 个坐标轴",
    ],
    [
      "H01–H12 12/12",
      "H01–H12 11/12",
    ],
  ] as const) {
    assert(text.includes(before));

    const changed = text.replace(before, after);

    assert.throws(() =>
      verifyReadmeText(changed)
    );
  }

  assert.throws(() =>
    verifyReadmeText(
      text + "\n" + '<a id="sec-p04a"></a>\n'
    )
  );

  assert.throws(() =>
    verifyReadmeText(
      text + "\n[broken](#sec-missing-anchor)\n"
    )
  );

  assert.throws(() =>
    verifyReadmeText(
      text + "\n" + "originalQuotaSatisfied=true\n"
    )
  );
});

test("R24 final integrated evidence disclosure", () => {
  const files = renderArtifacts(combined);

  for (const name of [
    "report.md",
    "report.html",
    "integrated-report.html",
  ] as const) {
    const text = files[name];

    for (const required of [
      "66/72",
      "65/72",
      "61/72",
      "63/72",
      "20/24",
      "24/24",
      "23/24",
      "19/24",
      "74/75",
      "277, 311",
      "INCOMPLETE",
      "+4.17 pp",
      "+2.78 pp",
      "−8.33 pp",
      "officialPass=false",
      "originalQuotaSatisfied=false",
      "hardwareRelease=HOLD",
      PIN.evidence,
    ]) {
      assert(
        text.includes(required),
        "D3_REPORT_DISCLOSURE_MISSING:" + required
      );
    }
  }

  assert.equal(
    combined.formal.disclosure
      .actualBoardExecutionMeasured,
    false
  );

  assert.equal(
    combined.formal.disclosure.blindHoldout,
    false
  );

  console.log(JSON.stringify({
    integratedReportVerified: true,
    evidenceSha256: PIN.evidence,
    evidenceBytes: PIN.bytes,
    logicalRequests: 336,
    physicalAttempts: 338,
    grokPhysicalAttemptSlots: 74,
    recoveredOrdinals: [277, 311],
    primaryTaskPassE: [66, 72],
    sensitivityTaskPassE: [65, 72],
    classicProjectionTested: true,
    classicAbsentTested: true,
    artifactCount: OUTPUT_NAMES.length,
    externalModelCalls: 0,
    realEdaExecuted: false,
    hardwareRelease: "HOLD",
  }));
});

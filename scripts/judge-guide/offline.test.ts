import assert from "node:assert/strict";

import {
  readFileSync,
} from "node:fs";

import {
  join,
} from "node:path";

import test from "node:test";

import {
  GUIDE_RELATIVE,
  LOCAL_EVIDENCE_FILE_COUNT,
  ROOT,
  renderCurrentGuide,
  verifyAll,
  verifyCommands,
  verifyD3Compatibility,
  verifyGuideText,
  verifyHashTable,
  verifyHistoricalBoundary,
  verifyLinks,
  verifyRequiredDisclosures,
} from "./run.ts";

import {
  JUDGE_GUIDE_ROW,
} from "../p0-4a-report/readme.ts";

const GUIDE = readFileSync(
  join(ROOT, GUIDE_RELATIVE),
  "utf8"
);

test("JG01 guide encoding and final newline", () => {
  assert(!GUIDE.startsWith("\uFEFF"));
  assert(!GUIDE.includes("\r"));
  assert(GUIDE.endsWith("\n"));
});

test("JG02 guide rendering is deterministic", () => {
  assert.equal(
    renderCurrentGuide(),
    GUIDE
  );
});

test("JG03 all relative links resolve", () => {
  assert.doesNotThrow(() =>
    verifyLinks(GUIDE)
  );
});

test("JG04 all command references resolve", () => {
  assert.doesNotThrow(() =>
    verifyCommands(GUIDE)
  );
});

test("JG05 local and release hash rows are complete", () => {
  assert.doesNotThrow(() =>
    verifyHashTable(GUIDE)
  );
});

test("JG06 required honesty disclosures are present", () => {
  assert.doesNotThrow(() =>
    verifyRequiredDisclosures(GUIDE)
  );
});

test("JG07 public-text privacy gate passes", () => {
  assert.doesNotThrow(() =>
    verifyGuideText(GUIDE)
  );
});

test("JG08 README contains exactly one A3 entry", () => {
  const readme = readFileSync(
    join(ROOT, "README.md"),
    "utf8"
  );

  assert.equal(
    readme.split(JUDGE_GUIDE_ROW).length - 1,
    1
  );
});

test("JG09 D3 historical README renderer remains valid", () => {
  assert.doesNotThrow(() =>
    verifyD3Compatibility()
  );
});

test("JG10 successor boundary remains historical-read-only", () => {
  const boundary = verifyHistoricalBoundary();

  assert.equal(boundary.verified, true);
  assert.equal(boundary.frozenFileCount, 24);
  assert.equal(boundary.formalExecutionAuthorized, false);
  assert.equal(boundary.formalAcceptanceExecuted, false);
  assert.equal(boundary.hardwareRelease, "HOLD");
});

test("JG11 complete A3 verifier passes", () => {
  const result = verifyAll();

  assert.equal(result.verified, true);
  assert.equal(
    result.localEvidenceFiles,
    LOCAL_EVIDENCE_FILE_COUNT
  );
  assert.equal(result.releaseAssetPins, 10);
  assert.equal(result.p04bFrozenFiles, 24);
  assert.equal(result.externalModelCalls, 0);
  assert.equal(result.realEdaExecutedByThisSuite, false);
  assert.equal(result.hardwareRelease, "HOLD");
});

test("JG12 no false release or official-pass claim appears", () => {
  assert(!/officialPass\s*=\s*true/i.test(GUIDE));
  assert(!/originalQuotaSatisfied\s*=\s*true/i.test(GUIDE));
  assert(
    !/hardwareRelease\s*=\s*["']?(?:PASS|GO|RELEASED)\b/i
      .test(GUIDE)
  );
});

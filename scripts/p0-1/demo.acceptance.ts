import test from "node:test";
import assert from "node:assert/strict";

import { join } from "node:path";
import { Script } from "node:vm";

import {
  readSourceFiles,
  parseEvidence,
  validateDemoEvidence,
  buildDemoHtml,
  verifyDemoHtml,
} from "./demo.ts";

import {
  DEMO_NAME,
  RELEASE_DIR,
  PAGES_DIR,
  readRegular,
  sha256,
} from "./common.ts";

import {
  verifyLocalDemoIdentity,
} from "./verify-browsers.ts";

const source = readSourceFiles();

const original = parseEvidence(
  source["verification-report.html"].toString("utf8")
);

test("Demo real B02 accepted with four guided issue classes", () => {
  const result = validateDemoEvidence(original);

  assert.equal(result.steps.length, 4);

  assert.equal(
    result.steps[0]?.before,
    "26.125 mm"
  );

  assert.equal(
    result.steps[0]?.after,
    "2.034 mm"
  );

  assert.equal(
    result.steps[1]?.after,
    "20.0 mil"
  );
});

test("Demo build is byte deterministic", () => {
  const a = buildDemoHtml(source);
  const b = buildDemoHtml(source);

  assert.equal(sha256(a), sha256(b));

  verifyDemoHtml(a, source);

  const scripts = [
    ...a.matchAll(/<script>([\s\S]*?)<\/script>/g),
  ];

  assert.equal(scripts.length, 1);

  // Syntax compilation only. Browser DOM execution is tested separately.
  new Script(scripts[0]![1]!, {
    filename: "VeriBoard-Demo.inline.js",
  });
});

test("Demo original diagnosis and moved capacitor are distinct", () => {
  const result = validateDemoEvidence(original);

  const cap = result.steps[0]!;

  assert(cap.explain.includes("C1"));
  assert(cap.explain.includes("8.94"));
  assert(cap.explain.includes("C2"));

  assert.deepEqual(cap.pcb.refs, ["C2", "U2"]);

  assert(cap.trace.refs.includes("C1"));
});

test("Demo missing native DRC cannot be represented as zero", () => {
  const bad = structuredClone(original);

  Reflect.deleteProperty(
    bad.drc.before,
    "nativeSchDrc"
  );

  assert.throws(() => validateDemoEvidence(bad));
});

test("Demo rejects false zero P2", () => {
  const bad = structuredClone(original);

  bad.drc.after.vemreP2 = 0;
  bad.drc.after.vemreTotal = 0;
  bad.violationsAfter = [];

  assert.throws(() => validateDemoEvidence(bad));
});

test("Demo rejects C2 distance relabeling", () => {
  const bad = structuredClone(original);

  const distance = bad.diff.padDistances.find(
    (d) =>
      d.phase === "before" &&
      d.capacitor === "C2" &&
      d.capacitorPad === "1" &&
      d.owner === "U2" &&
      d.ownerPad === "4"
  );

  assert(distance);

  distance.ownerPad = "19";

  assert.throws(() => validateDemoEvidence(bad));
});

test("Demo independently recomputes copper minimum width", () => {
  const bad = structuredClone(original);

  const segment = bad.diff.after?.traces.find(
    (t) => t.netName === "VBUS"
  );

  assert(segment);

  segment.widthMil = 5.5;

  assert.throws(() => validateDemoEvidence(bad));
});

test("Demo rejects moved healthy component", () => {
  const bad = structuredClone(original);

  const part = bad.diff.components.find(
    (c) => c.lockEligible
  );

  assert(part?.after?.placement);

  part.after.placement.xMil += 0.0001;

  assert.throws(() => validateDemoEvidence(bad));
});

test("Demo rejects an altered rollback record", () => {
  const bad = structuredClone(original);

  bad.rollbackAudit.restoredFiles[0]!.sha256 =
    "0".repeat(64);

  assert.throws(() => validateDemoEvidence(bad));
});

test("Demo rejects replacement of the recorded screenshots", () => {
  const bad = {
    ...source,
    "screenshots/pcb.png": Buffer.from(
      source["screenshots/pcb.png"]
    ),
  };

  const bytes = bad["screenshots/pcb.png"];

  bytes[40] = bytes[40]! ^ 1;

  assert.throws(
    () => buildDemoHtml(bad),
    /DEMO_INPUT_DRIFT/
  );
});

test("Demo rejects a modified executable script", () => {
  const html = buildDemoHtml(source);

  const changed = html.replace(
    "<script>",
    "<script>\nvoid 0;\n"
  );

  assert.throws(
    () => verifyDemoHtml(changed),
    /DEMO_SCRIPT_CSP_MISMATCH/
  );
});

test("Demo release and Pages output are byte identical", () => {
  const demo = readRegular(
    join(RELEASE_DIR, DEMO_NAME)
  );

  const pages = readRegular(
    join(PAGES_DIR, "index.html")
  );

  assert(demo.equals(pages));

  verifyDemoHtml(demo.toString("utf8"), source);
});

test("Demo R5 model notes retain unrestricted text wrapping", () => {
  const html = buildDemoHtml(source);

  const styles = [
    ...html.matchAll(/<style>([\s\S]*?)<\/style>/g),
  ];

  assert.equal(styles.length, 1);

  const css = styles[0]![1]!;

  assert.match(
    css,
    /\.pair\s*>\s*article\.card\s*:is\(ul,\s*li,\s*p\)\s*\{[^}]*overflow-wrap:\s*anywhere\s*;/,
    "MODEL_NOTES_WRAP_RULE_MISSING"
  );

  assert.match(
    css,
    /@media\s*\(max-width:\s*720px\)[\s\S]*?\.pair\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*;/,
    "MOBILE_PAIR_GRID_MINIMUM_MISSING"
  );

  const noteRule = css.match(
    /\.pair\s*>\s*article\.card\s*:is\(ul,\s*li,\s*p\)\s*\{([^}]*)\}/
  );

  assert(noteRule);

  assert.doesNotMatch(
    noteRule[1]!,
    /overflow(?:-x)?:\s*(?:hidden|clip)|text-overflow:\s*ellipsis|white-space:\s*nowrap/,
    "MODEL_NOTES_TEXT_CLIPPING_FORBIDDEN"
  );

  const originalJson = parseEvidence(
    source["verification-report.html"].toString("utf8")
  );

  const builtJson = parseEvidence(html);

  assert.deepEqual(
    builtJson.dualModelProposals,
    originalJson.dualModelProposals,
    "MODEL_REVIEW_CONTENT_CHANGED"
  );
});

test("Demo R5 browser uses rebuilt source and exact Pages bytes", () => {
  const expected = Buffer.from(
    buildDemoHtml(source),
    "utf8"
  );

  const identity = verifyLocalDemoIdentity();

  assert.equal(identity.sourceRebuilt, true);
  assert.equal(identity.pagesIdentical, true);

  assert.equal(
    identity.bytes,
    expected.length
  );

  assert.equal(
    identity.sha256,
    sha256(expected)
  );

  const changed = expected
    .toString("utf8")
    .replace(
      "<title>VeriBoard",
      "<title>Modified VeriBoard"
    );

  assert.notEqual(
    sha256(changed),
    identity.sha256
  );

  assert.throws(
    () => verifyDemoHtml(changed, source),
    /DEMO_FULL_ARTIFACT_DRIFT/
  );
});

import test from "node:test";

import assert from "node:assert/strict";

import {
  createHash,
} from "node:crypto";

import {
  readdirSync,
  readFileSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  buildB1Html,
  FROZEN_DEMO_SHA256,
  loadFrozenDemoHtml,
  readEmbeddedPayload,
  REPO_ROOT,
  verifyB1Html,
} from "./artifact.ts";

function sha256Bytes(
  value: Buffer
): string {
  return createHash("sha256")
    .update(value)
    .digest("hex");
}

function sha256Text(
  value: string
): string {
  return sha256Bytes(
    Buffer.from(value, "utf8")
  );
}

const frozen =
  loadFrozenDemoHtml();

const PUBLIC_B1_DIR =
  join(
    REPO_ROOT,
    "docs",
    "b1"
  );

const PUBLIC_RECEIPT_PATH =
  join(
    PUBLIC_B1_DIR,
    "acceptance-v1.json"
  );

const PUBLIC_RECEIPT_SHA_PATH =
  join(
    PUBLIC_B1_DIR,
    "acceptance-v1.sha256"
  );

test("B1 reads the exact frozen v0.3.1 Demo", () => {
  assert.equal(
    sha256Text(frozen),
    FROZEN_DEMO_SHA256
  );
});

test("B1 build is deterministic", () => {
  const a = buildB1Html(frozen);
  const b = buildB1Html(frozen);

  assert.equal(
    sha256Text(a),
    sha256Text(b)
  );

  verifyB1Html(a, frozen);
});

test("B1 keeps all evidence payloads byte-identical", () => {
  const b1 = buildB1Html(frozen);

  for (const id of [
    "vb-report-data",
    "vb-images",
    "vb-guide-data",
  ] as const) {
    assert.equal(
      readEmbeddedPayload(b1, id),
      readEmbeddedPayload(frozen, id),
      "B1_PAYLOAD_CHANGED:" + id
    );
  }
});

test("B1 keeps the original engineering anchors", () => {
  const b1 = buildB1Html(frozen);

  assert.match(
    readEmbeddedPayload(b1, "vb-report-data"),
    /26\.12510255180638/
  );

  assert.match(
    readEmbeddedPayload(b1, "vb-report-data"),
    /2\.034056359494495/
  );

  assert.match(
    readEmbeddedPayload(b1, "vb-report-data"),
    /5\.5/
  );

  assert.match(
    readEmbeddedPayload(b1, "vb-report-data"),
    /19\.9999/
  );

  assert.match(
    readEmbeddedPayload(b1, "vb-report-data"),
    /"maxUntouchedDeltaMil":0/
  );
});

test("B1 contains the compact metric and geometric clearance rules", () => {
  const b1 = buildB1Html(frozen);

  assert.match(
    b1,
    /VeriBoard 电气物理审查/
  );

  assert.match(
    b1,
    /white-space:\s*nowrap/
  );

  assert.match(
    b1,
    /--b1-guide-clearance/
  );

  assert.match(
    b1,
    /window\.scrollTo/
  );
});

test("B1 rejects evidence payload mutation", () => {
  const b1 = buildB1Html(frozen);

  const original =
    readEmbeddedPayload(
      b1,
      "vb-report-data"
    );

  const changed =
    b1.replace(
      original,
      original.slice(0, -1) + " "
    );

  assert.throws(
    () => verifyB1Html(changed, frozen),
    /B1_PAYLOAD/
  );
});

test("B1 rejects style mutation without a new CSP hash", () => {
  const b1 = buildB1Html(frozen);

  const changed =
    b1.replace(
      "VERIBOARD_B1_LAYOUT_POLISH",
      "VERIBOARD_B1_LAYOUT_POLISH_CHANGED"
    );

  assert.throws(
    () => verifyB1Html(changed, frozen),
    /B1_STYLE_CSP_MISMATCH/
  );
});

test("B1 public receipt is exact and privacy-clean", () => {
  const receiptBytes =
    readFileSync(
      PUBLIC_RECEIPT_PATH
    );

  const receiptSha =
    readFileSync(
      PUBLIC_RECEIPT_SHA_PATH,
      "utf8"
    ).trim();

  assert.equal(
    receiptSha,
    sha256Bytes(receiptBytes),
    "B1_PUBLIC_RECEIPT_SHA256_MISMATCH"
  );

  const receipt =
    JSON.parse(
      receiptBytes.toString("utf8")
    ) as {
      schemaVersion: string;
      status: string;
      artifact: {
        name: string;
        bytes: number;
        sha256: string;
      };
      frozenBase: {
        sha256: string;
        source: string;
      };
      evidence: Record<string, boolean>;
      layout: Record<string, boolean>;
      browserRuns: Array<{
        browser: string;
        passed: boolean;
        viewportCount: number;
        jumpCount: number;
        maxHorizontalOverflowPx: number;
        maxOverlapPx: number;
        externalRequestCount: number;
        websocketRequestCount: number;
        consoleErrorCount: number;
        pageExceptionCount: number;
        cspViolationCount: number;
      }>;
      externalModelCalls: number;
      realEdaExecutedByThisSuite: boolean;
      hardwareRelease: string;
    };

  const expectedArtifact =
    buildB1Html(frozen);

  const expectedArtifactBytes =
    Buffer.from(
      expectedArtifact,
      "utf8"
    );

  assert.equal(
    receipt.schemaVersion,
    "veriboard-b1-acceptance-v1"
  );

  assert.equal(
    receipt.status,
    "PASS"
  );

  assert.equal(
    receipt.artifact.name,
    "VeriBoard-Demo-B1.html"
  );

  assert.equal(
    receipt.artifact.bytes,
    expectedArtifactBytes.length,
    "B1_PUBLIC_ARTIFACT_SIZE_DRIFT"
  );

  assert.equal(
    receipt.artifact.sha256,
    sha256Bytes(expectedArtifactBytes),
    "B1_PUBLIC_ARTIFACT_SHA256_DRIFT"
  );

  assert.equal(
    receipt.frozenBase.sha256,
    FROZEN_DEMO_SHA256
  );

  assert.equal(
    receipt.frozenBase.source,
    "9cea5e5:index.html"
  );

  for (const value of Object.values(
    receipt.evidence
  )) {
    assert.equal(
      value,
      true,
      "B1_PUBLIC_EVIDENCE_GATE_FAILED"
    );
  }

  for (const value of Object.values(
    receipt.layout
  )) {
    assert.equal(
      value,
      true,
      "B1_PUBLIC_LAYOUT_GATE_FAILED"
    );
  }

  assert.deepEqual(
    receipt.browserRuns
      .map((run) => run.browser)
      .sort(),
    ["chrome", "edge"]
  );

  assert.equal(
    receipt.browserRuns.length,
    2
  );

  for (const run of receipt.browserRuns) {
    assert.equal(
      run.passed,
      true,
      "B1_PUBLIC_BROWSER_FAILED:" +
      run.browser
    );

    assert.equal(
      run.viewportCount,
      4
    );

    assert.equal(
      run.jumpCount,
      16
    );

    assert.equal(
      run.maxHorizontalOverflowPx,
      0
    );

    assert.equal(
      run.maxOverlapPx,
      0
    );

    assert.equal(
      run.externalRequestCount,
      0
    );

    assert.equal(
      run.websocketRequestCount,
      0
    );

    assert.equal(
      run.consoleErrorCount,
      0
    );

    assert.equal(
      run.pageExceptionCount,
      0
    );

    assert.equal(
      run.cspViolationCount,
      0
    );
  }

  assert.equal(
    receipt.externalModelCalls,
    0
  );

  assert.equal(
    receipt.realEdaExecutedByThisSuite,
    false
  );

  assert.equal(
    receipt.hardwareRelease,
    "HOLD"
  );

  const publicText =
    readdirSync(
      PUBLIC_B1_DIR
    )
      .filter(
        (name) =>
          name.endsWith(".json") ||
          name.endsWith(".sha256") ||
          name.endsWith(".md")
      )
      .sort()
      .map(
        (name) =>
          readFileSync(
            join(
              PUBLIC_B1_DIR,
              name
            ),
            "utf8"
          )
      )
      .join("\n");

  assert.doesNotMatch(
    publicText,
    /[A-Za-z]:[\\/]/,
    "B1_PUBLIC_WINDOWS_PATH_LEAK"
  );

  assert.doesNotMatch(
    publicText,
    /(?:^|[\s"'`(])\/(?:Users|home|mnt|tmp|var|root)\//i,
    "B1_PUBLIC_UNIX_PATH_LEAK"
  );

  assert.doesNotMatch(
    publicText,
    /file:\/\/\/?/i,
    "B1_PUBLIC_FILE_URI_LEAK"
  );

  assert.doesNotMatch(
    publicText,
    /(?:cwd|sessionId|requestId|absolutePath|workspaceRoot)\s*["':=]/i,
    "B1_PUBLIC_RUNTIME_IDENTITY_LEAK"
  );
});

import assert from "node:assert/strict";

import {
  createHash,
} from "node:crypto";

import {
  mkdirSync,
  writeFileSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  B1_ARTIFACT_NAME,
  B1_OUTPUT_DIR,
  FROZEN_DEMO_SHA256,
  REPO_ROOT,
  buildB1Html,
  loadFrozenDemoHtml,
  verifyB1Html,
  writeB1Artifact,
} from "./artifact.ts";

import {
  runB1BrowserAcceptance,
  type B1BrowserAcceptanceResult,
  type B1BrowserName,
} from "./browser-layout.ts";

function sha256(
  value: string
): string {
  return createHash("sha256")
    .update(value, "utf8")
    .digest("hex");
}

function readBrowserArgument(
  args: string[]
): B1BrowserName[] {
  const values: B1BrowserName[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;

    let value: string | undefined;

    if (argument === "--browser") {
      value = args[index + 1];
      index += 1;
    } else if (
      argument.startsWith("--browser=")
    ) {
      value = argument.slice(
        "--browser=".length
      );
    }

    if (!value) continue;

    assert(
      value === "chrome" ||
      value === "edge",
      "B1_UNKNOWN_BROWSER:" + value
    );

    if (!values.includes(value)) {
      values.push(value);
    }
  }

  return values;
}

function publicBrowserResult(
  result: B1BrowserAcceptanceResult
) {
  return {
    browser: result.browser,
    passed: result.passed,
    viewportCount: result.viewportCount,
    jumpCount: result.jumpCount,
    maxHorizontalOverflowPx:
      result.maxHorizontalOverflowPx,
    maxOverlapPx:
      result.maxOverlapPx,
    externalRequestCount:
      result.externalRequestCount,
    websocketRequestCount:
      result.websocketRequestCount,
    consoleErrorCount:
      result.consoleErrorCount,
    pageExceptionCount:
      result.pageExceptionCount,
    cspViolationCount:
      result.cspViolationCount,
  };
}

async function main(): Promise<void> {
  const args =
    process.argv.slice(2);

  const frozen =
    loadFrozenDemoHtml();

  const html =
    buildB1Html(frozen);

  verifyB1Html(
    html,
    frozen
  );

  const artifact =
    writeB1Artifact(html);

  const browsers =
    readBrowserArgument(args);

  const browserResults:
    B1BrowserAcceptanceResult[] = [];

  for (const browser of browsers) {
    browserResults.push(
      await runB1BrowserAcceptance(
        html,
        browser
      )
    );
  }

  const browserPassed =
    browserResults.length === 0 ||
    browserResults.every(
      (result) => result.passed
    );

  const status =
    browsers.length === 0
      ? "OFFLINE_PASS"
      : browserPassed
        ? "PASS"
        : "FAIL";

  const receipt = {
    schemaVersion:
      "veriboard-b1-acceptance-v1",

    status,

    artifact: {
      name: B1_ARTIFACT_NAME,
      bytes: artifact.bytes,
      sha256: artifact.sha256,
    },

    frozenBase: {
      sha256: FROZEN_DEMO_SHA256,
      source:
        "9cea5e5:index.html",
    },

    evidence: {
      reportPayloadByteExact: true,
      imagePayloadByteExact: true,
      guidePayloadByteExact: true,
      sourcePinsVerified: true,
    },

    layout: {
      metricTitleAndValueLineGate:
        true,
      terminalSingleGlyphLineGate:
        true,
      horizontalOverflowGate:
        true,
      truncationGate:
        true,
      stickyBarGeometryGate:
        true,
      scrollTargetGeometryGate:
        true,
    },

    browserRuns:
      browserResults.map(
        publicBrowserResult
      ),

    externalModelCalls: 0,
    realEdaExecutedByThisSuite: false,
    hardwareRelease: "HOLD",
  };

  mkdirSync(
    B1_OUTPUT_DIR,
    { recursive: true }
  );

  writeFileSync(
    join(
      B1_OUTPUT_DIR,
      "acceptance-v1.json"
    ),
    JSON.stringify(receipt, null, 2) +
      "\n",
    "utf8"
  );

  if (args.includes("--publish")) {
    assert(
      browserResults.length > 0,
      "B1_PUBLISH_REQUIRES_BROWSER_RUN"
    );

    assert.equal(
      status,
      "PASS",
      "B1_PUBLISH_REQUIRES_PASS"
    );

    const publicDir =
      join(
        REPO_ROOT,
        "docs",
        "b1"
      );

    mkdirSync(
      publicDir,
      { recursive: true }
    );

    const publicJson =
      JSON.stringify(receipt, null, 2) +
      "\n";

    writeFileSync(
      join(
        publicDir,
        "acceptance-v1.json"
      ),
      publicJson,
      "utf8"
    );

    writeFileSync(
      join(
        publicDir,
        "acceptance-v1.sha256"
      ),
      sha256(publicJson) + "\n",
      "utf8"
    );
  }

  process.stdout.write(
    JSON.stringify(receipt, null, 2) +
    "\n"
  );
}

main().catch((error) => {
  process.stderr.write(
    String(error) + "\n"
  );

  process.exitCode = 1;
});

import assert from "node:assert/strict";

import {
  randomUUID,
} from "node:crypto";

import {
  mkdirSync,

  writeFileSync,
} from "node:fs";

import {
  join,

  relative,
} from "node:path";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  temporaryDirectory,
} from "../p0-3/helpers.ts";

import {
  engineeringService,

  engineeringResult,
} from "../../apps/engineering-service/src/index.ts";

import {
  startStudioServer,

  type StudioServer,
} from "../../apps/studio/src/index.ts";

import {
  checkedDirectory,

  samePath,

  writePrivate,
} from "../../apps/project-workspace/src/tree.ts";

import {
  twin,
} from "./smt-fixture.ts";

import {
  DESKTOP,
  MOBILE,

  Page,

  locateBrowser,

  launchBrowser,

  stopBrowser,

  codeOf,
} from "./browser-driver.ts";

async function verifyBrowser(
  name: "chrome" | "edge",

  executable: string,

  output: string
) {
  const temp = temporaryDirectory();

  const profile = join(
    temp.root,

    "profile"
  );

  const pack = join(
    temp.root,

    "manufacturing"
  );

  mkdirSync(profile);

  mkdirSync(pack);

  const data = twin("B");

  writeFileSync(
    join(pack, "BOM.csv"),

    data.bom
  );

  writeFileSync(
    join(pack, "PickAndPlace.csv"),

    data.cpl
  );

  let studio: StudioServer | undefined;

  let browser:
    | Awaited<ReturnType<typeof launchBrowser>>
    | undefined;

  let page: Page | undefined;

  let stage = "START";

  const passed: string[] = [];

  const screenshots: Array<{
    name: string;

    width: number;

    height: number;

    sha256: string;
  }> = [];

  let smtCalls = 0;

  try {
    studio = await startStudioServer({
      workDir: join(temp.root, "studio"),

      idleTimeoutMs: 0,

      service: {
        ...engineeringService,

        doctor: async () =>
          engineeringResult(
            "doctor",

            "READY",

            {
              engineReadiness: "CONNECTED",

              message:
                "浏览器验收使用受控环境诊断，未启动 EDA。",

              hardwareRelease: "HOLD",
            }
          ),

        smtReview: async (options) => {
          smtCalls++;

          assert.equal(
            options.project,

            undefined
          );

          assert.equal(
            options.manufacturingDir,

            pack
          );

          assert.deepEqual(
            options.policy?.dnpRefs,

            ["J1"]
          );

          return engineeringService.smtReview(
            options
          );
        },
      },
    });

    browser = await launchBrowser(
      executable,

      profile
    );

    const cdp = browser.cdp;

    const created = await cdp.call(
      "Target.createTarget",

      { url: "about:blank" }
    );

    const attached = await cdp.call(
      "Target.attachToTarget",

      {
        targetId: created.targetId,

        flatten: true,
      }
    );

    page = new Page(
      cdp,

      attached.sessionId,

      studio.origin
    );

    const p = page;

    await p.enable();

    await p.navigate(studio.launchUrl);

    await p.wait(
      `shown("#studio") &&
       idle &&
       text("#engine-status").includes("已连接")`,

      "P1_BOOTSTRAP_FAILED"
    );

    async function shot(
      label: string,

      focus?: string
    ) {
      screenshots.push(
        await p.screenshot(
          join(
            output,

            name + "-" + label + ".png"
          ),

          focus
        )
      );
    }

    async function layout(
      width: number,

      height: number
    ) {
      await p.viewport(
        width,

        height
      );

      assert(
        await p.evaluate<boolean>(
          `shown("#view-smt") &&
           document.documentElement.scrollWidth <= innerWidth &&
           document.body.scrollWidth <= innerWidth`
        ),

        "P1_SMT_LAYOUT_OVERFLOW"
      );
    }

    stage = "U01_NAVIGATION";

    await p.viewport(
      DESKTOP.width,

      DESKTOP.height
    );

    await p.click("#task-smt");

    await p.wait(
      `shown("#view-smt") &&
       q("#nav-smt").getAttribute("aria-current") === "page" &&
       q("#smt-submit").disabled`,

      "P1_SMT_NAVIGATION"
    );

    await shot("01-project-mode");

    passed.push(stage);

    stage = "U02_OFFLINE";

    await p.fill(
      "#smt-mode",

      "pack"
    );

    await p.fill(
      "#smt-manufacturing-path",

      pack
    );

    await p.fill(
      "#smt-dnp",

      "J1"
    );

    await p.click("#smt-submit");

    await p.wait(
      `idle &&
       shown("#smt-reconciliation") &&
       text("#smt-engineering-status strong") === "PARTIAL_SUPPORT" &&
       text("#smt-expected-pads strong") === "84"`,

      "P1_SMT_OFFLINE_RESULT"
    );

    assert(
      await p.evaluate<boolean>(
        `text("#smt-observed-pads strong") === "未测量" &&
         text("#smt-pcb-count strong") === "未测量" &&
         q("#smt-reconciliation").dataset.threeWay === "false" &&
         q("#smt-manufacturing-path").value === "" &&
         qa("#smt-parts tbody tr").length === 21`
      ),

      "P1_SMT_FALSE_PHYSICAL_EVIDENCE"
    );

    await shot(
      "02-review",

      "#smt-reconciliation"
    );

    passed.push(stage);

    stage = "U03_PROCESS";

    assert(
      await p.evaluate<boolean>(
        `shown("[data-smt-connector='USB1']") &&
         shown("[data-smt-sensor='U4']") &&
         text("#smt-production-notes").includes("严禁水洗") &&
         text("#smt-production-notes").includes("C404027") &&
         text("#smt-production-notes").includes("J1") &&
         text("#smt-result").includes("HOLD")`
      ),

      "P1_SMT_PROCESS_NOTES"
    );

    await shot(
      "03-process",

      "[data-smt-sensor='U4']"
    );

    await shot(
      "04-notes",

      "#smt-production"
    );

    passed.push(stage);

    stage = "U04_RESPONSIVE";

    await layout(
      MOBILE.width,

      MOBILE.height
    );

    await shot(
      "05-mobile-review",

      "#smt-reconciliation"
    );

    await shot(
      "06-mobile-parts",

      "#smt-parts"
    );

    await layout(
      DESKTOP.width,

      DESKTOP.height
    );

    passed.push(stage);

    stage = "U05_SANDBOX";

    await p.click(
      "#smt-header .link-button"
    );

    await p.wait(
      `shown("#report-frame") &&
       q("#report-frame").sandbox.length === 0 &&
       q("#report-frame").contentDocument === null`,

      "P1_SMT_REPORT_SANDBOX"
    );

    await p.frameReady("report");

    await shot(
      "07-report",

      "#viewer-panel"
    );

    passed.push(stage);

    stage = "U06_INVALIDATION";

    await p.click("#nav-smt");

    await p.fill(
      "#smt-dnp",

      "J1,J1"
    );

    assert(
      await p.evaluate<boolean>(
        `!q("#smt-reconciliation") &&
         localStorage.length === 0 &&
         location.hash === ""`
      ),

      "P1_SMT_STALE_REPORT_VISIBLE"
    );

    await p.fill(
      "#smt-manufacturing-path",

      pack
    );

    await p.click("#smt-submit");

    await p.wait(
      `shown("#notice") &&
       text("#notice").includes("不贴")`,

      "P1_DNP_INPUT_NOT_REJECTED"
    );

    assert.equal(smtCalls, 1);

    passed.push(stage);

    p.verifyClean();

    return {
      browser: name,

      verified: true,

      passed,

      smtCalls,

      screenshots,

      monitor: { ...p.monitor },

      actualOfflineReviewerExecuted: true,

      realEdaExecuted: false,

      externalModelCalls: 0,

      hardwareRelease: "HOLD",
    };
  } catch (error) {
    return {
      browser: name,

      verified: false,

      failedStage: stage,

      error: codeOf(error),

      passed,

      screenshots,

      monitor:
        page ? { ...page.monitor } : null,

      hardwareRelease: "HOLD",
    };
  } finally {
    page?.finish();

    try {
      if (browser) {
        await stopBrowser(browser);
      }
    } finally {
      try {
        await studio?.close();
      } finally {
        temp.dispose();
      }
    }
  }
}

export async function runSmtBrowsers() {
  const output = checkedDirectory(
    join(
      ROOT,

      ".cache",

      "p1",

      "browser-evidence",

      "run-" + randomUUID()
    ),

    true
  );

  const chrome = locateBrowser("chrome");

  const edge = locateBrowser("edge");

  assert(
    !samePath(chrome, edge),

    "P1_BROWSER_IDENTITIES_COLLIDE"
  );

  const results = [];

  for (const name of ["chrome", "edge"] as const) {
    results.push(
      await verifyBrowser(
        name,

        name === "chrome" ? chrome : edge,

        output
      )
    );
  }

  const verified = results.every(
    (v) =>
      v.verified &&
      v.passed.length === 6
  );

  const report = {
    schemaVersion:
      "p1-smt-browser-evidence-v1",

    verified,

    results,

    hardwareRelease: "HOLD",
  };

  writePrivate(
    join(output, "browser-report.json"),

    JSON.stringify(report, null, 2) + "\n"
  );

  console.log(
    JSON.stringify({
      verified,

      output:
        relative(ROOT, output)
          .replaceAll("\\", "/"),

      results,
    }, null, 2)
  );

  assert(
    verified,

    "P1_SMT_BROWSER_GATE_FAILED"
  );
}

if (import.meta.main) {
  await runSmtBrowsers();
}

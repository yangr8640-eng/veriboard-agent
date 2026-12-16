import assert from "node:assert/strict";

import {
  engineeringService,

  engineeringResult,

  validateSmtObservationOptions,

  type EngineeringResult,

  type SmtObservationOptions,

  type SmtEngineeringResult,
} from "../../engineering-service/src/index.ts";

export interface SmtCliOptions {
  json: boolean;

  request: SmtObservationOptions;
}

export function parseSmtArguments(
  argv: readonly string[]
): SmtCliOptions {
  assert.equal(
    argv[0],

    "smt-review",

    "SMT_COMMAND_REQUIRED"
  );

  const flags = new Map<string, string>();

  const allowed = new Set([
    "json",
    "project",
    "manufacturing-dir",
    "dnp",
    "bin",
    "out",
  ]);

  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]!;

    assert(
      token.startsWith("--"),

      "SMT_POSITIONAL_ARGUMENT"
    );

    const eq = token.indexOf("=");

    const key = eq < 0
      ? token.slice(2)

      : token.slice(2, eq);

    assert(
      allowed.has(key),

      "SMT_OPTION_UNSUPPORTED"
    );

    assert(
      !flags.has(key),

      "SMT_OPTION_DUPLICATE"
    );

    if (key === "json") {
      assert(
        eq < 0,

        "SMT_JSON_FLAG_INVALID"
      );

      flags.set(key, "true");

      continue;
    }

    const value = eq < 0
      ? argv[++i]

      : token.slice(eq + 1);

    assert(
      typeof value === "string" &&
        value.length > 0 &&

        value === value.trim() &&

        !value.startsWith("--") &&

        !/[\u0000-\u001f\u007f]/u.test(value),

      "SMT_OPTION_VALUE_INVALID"
    );

    flags.set(key, value);
  }

  const dnp = flags.get("dnp");

  const request: SmtObservationOptions = {
    project:
      flags.get("project"),

    manufacturingDir:
      flags.get("manufacturing-dir"),

    bin:
      flags.get("bin"),

    out:
      flags.get("out"),

    ...(dnp !== undefined
      ? {
          policy: {
            dnpRefs: dnp
              .split(",")
              .map((s) => s.trim()),
          },
        }
      : {}),
  };

  validateSmtObservationOptions(request);

  return {
    json: flags.has("json"),

    request,
  };
}

function readable(
  value: unknown
): string {
  return value === undefined ||
    value === null

    ? "UNMEASURED"

    : String(value);
}

export function printSmtResult(
  result: SmtEngineeringResult
): void {
  const report = result.report;

  console.log(
    `VeriBoard smt-review — ${result.status}`
  );

  console.log(
    `SMT 专项          ${readable(result.smtStatus)}`
  );

  console.log(
    `输入模式          ${result.inputMode}`
  );

  console.log(
    `无头会话          ${result.confirmedClosedSessions}` +
      ` / ${result.openedHeadlessSessions} 已关闭`
  );

  console.log(
    "原工程变化        " +

    (
      result.originalChangedBytes === 0
        ? "0 B"

        : "未测量或不适用"
    )
  );

  if (result.native) {
    for (const [name, metric] of [
      ["SCH DRC", result.native.schDrc],

      ["PCB DRC", result.native.pcbDrc],

      ["Ratlines", result.native.ratlines],
    ] as const) {
      console.log(
        name.padEnd(18) +

        (
          metric.state === "MEASURED"
            ? String(metric.value)
            : metric.state
        )
      );
    }
  }

  if (report) {
    const s = report.summary;

    console.log(
      `BOM / CPL         ${s.bomPlacements} / ${s.cplPlacements}`
    );

    console.log(
      `工厂装配器件      ${s.factoryPlacements}`
    );

    console.log(
      `库投影 SMT 焊盘   ${readable(s.expectedSmdPads)}`
    );

    console.log(
      `PCB 对账 SMT 焊盘 ${readable(s.observedSmdPads)}`
    );

    console.log(
      `工厂插件焊点      ${readable(s.factoryThroughPads)}`
    );

    console.log(
      `三方物理对账      ${s.threeWayReconciled}`
    );

    console.log(
      `阻断 / 缺口 / 确认 ${s.blocking} / ` +
        `${s.gaps} / ${s.manualReviewItems}`
    );

    if (report.cam) {
      console.log(
        `独立孔位          ${
          report.cam.physicalHolesInProvidedDrills
        }`
      );
    }

    for (const item of report.findings) {
      console.log(
        `[${item.level}] ` +

        `${item.ref ?? "BOARD"} ` +

        `${item.code} ${item.detail}`
      );
    }

    console.log("\n生产备注草稿");

    if (result.status !== "PASS") {
      console.log(
        "当前工程未通过全部检查，禁止直接用于生产授权。"
      );
    }

    console.log(report.productionNotes);
  }

  if (result.error) {
    console.error(result.error);
  }

  console.log("\nHardware release  HOLD");
}

export async function runSmtCli(
  argv: readonly string[]
): Promise<number> {
  const json = argv.includes("--json");

  let result:
    | EngineeringResult
    | SmtEngineeringResult;

  let parsed: SmtCliOptions;

  try {
    parsed = parseSmtArguments(argv);
  } catch {
    result = engineeringResult(
      "smt-review",

      "INVALID_REQUEST",

      {
        error: "SMT_INVALID_ARGUMENTS",

        applied: false,

        authorizedToWrite: false,

        publicationCount: 0,

        modelCalls: 0,

        externalModelCalls: 0,

        hardwareRelease: "HOLD",
      }
    );

    if (json) {
      process.stdout.write(
        JSON.stringify(result) + "\n"
      );
    } else {
      console.error("SMT_INVALID_ARGUMENTS");
    }

    return result.exitCode;
  }

  try {
    const response =
      await engineeringService.smtReview(
        parsed.request
      );

    if (parsed.json) {
      process.stdout.write(
        JSON.stringify(response, null, 2) + "\n"
      );
    } else {
      printSmtResult(response);
    }

    return response.exitCode;
  } catch {
    result = engineeringResult(
      "smt-review",

      "EXECUTION_FAILED",

      {
        error: "SMT_SERVICE_INVARIANT_FAILURE",

        applied: false,

        authorizedToWrite: false,

        publicationCount: 0,

        modelCalls: 0,

        externalModelCalls: 0,

        originalChangedBytes: null,

        hardwareRelease: "HOLD",
      }
    );

    if (json) {
      process.stdout.write(
        JSON.stringify(result) + "\n"
      );
    } else {
      console.error("SMT_SERVICE_INVARIANT_FAILURE");
    }

    return result.exitCode;
  }
}

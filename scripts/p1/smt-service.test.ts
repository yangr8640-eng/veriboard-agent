import assert from "node:assert/strict";

import {
  createHash,
} from "node:crypto";

import {
  test,
} from "node:test";

import {
  mkdirSync,

  writeFileSync,

  existsSync,

  appendFileSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  engineeringService,

  validateSmtLocations,
} from "../../apps/engineering-service/src/index.ts";

import {
  parseImageLayer,

  regionMembership,

  reviewSmt,

  loadSmtCatalog,
} from "../../apps/engineering-service/src/smt/index.ts";

import {
  parseSmtArguments,
} from "../../apps/cli/src/smt.ts";

import {
  startStudioServer,
} from "../../apps/studio/src/index.ts";

import {
  temporaryDirectory,

  runCli,
} from "../p0-3/helpers.ts";

import {
  twin,
} from "./smt-fixture.ts";

import {
  studioClient,
} from "./studio-client.ts";

function putPack(
  root: string,

  variant: "A" | "B" = "A"
): string {
  const path = join(
    root,

    "pack-" + variant
  );

  mkdirSync(path);

  const data = twin(variant);

  writeFileSync(
    join(path, "BOM.csv"),

    data.bom
  );

  writeFileSync(
    join(path, "PickAndPlace.csv"),

    data.cpl
  );

  return path;
}

test("I01 SMT CLI 严格参数与零模型入口", () => {
  const parsed = parseSmtArguments([
    "smt-review",

    "--project",

    "example.eprj3",

    "--manufacturing-dir=manufacturing",

    "--dnp=J1,J2",

    "--json",
  ]);

  assert.equal(parsed.json, true);

  assert.deepEqual(
    parsed.request.policy?.dnpRefs,

    ["J1", "J2"]
  );

  for (const argumentsList of [
    [],

    ["--project", "x", "--apply"],

    ["--project", "x", "--llm=live"],

    ["--project", "x", "--external-provider=x"],

    ["--project", "x", "--dnp=J1,J1"],

    ["--project", "x", "--dnp=J1,j1"],

    ["--project", "x", "--dnp=J1,"],

    ["--project", "x", "--dnp=__proto__"],

    ["--project", "x", "--project", "y"],

    ["--manufacturing-dir", "x", "--bin", "y"],

    ["--manufacturing-dir", "x", "--out", "y"],

    ["--project", "x", "--json=true"],
  ]) {
    assert.throws(
      () => parseSmtArguments([
        "smt-review",

        ...argumentsList,
      ])
    );
  }
});

test("I02 R4-01 工程制造目录双向重叠拒绝", (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const project = join(
    temp.root,

    "project"
  );

  mkdirSync(project);

  const child = join(
    project,

    "manufacturing"
  );

  mkdirSync(child);

  const output = join(
    temp.root,

    "output"
  );

  writeFileSync(
    join(project, "example.eprj3"),

    "{}"
  );

  for (const pack of [
    project,

    child,

    temp.root,
  ]) {
    assert.throws(
      () => validateSmtLocations(
        project,

        pack,

        output
      ),

      /WORKSPACE_SOURCE_OVERLAP/
    );
  }

  assert.equal(
    existsSync(output),

    false
  );
});

test("I03 R4-02 缺失明确 DNP 的 CPL 保留证据缺口", async () => {
  const data = twin("A");

  const cpl = Buffer.from(data.cpl)
    .toString("utf8")
    .split("\r\n")
    .filter(
      (line) => !line.startsWith('"J1"\t')
    )
    .join("\r\n");

  const result = reviewSmt({
    artifacts: {
      ...data,

      cpl: Buffer.from(cpl),
    },

    catalog: await loadSmtCatalog(),

    policy: {
      dnpRefs: ["J1"],
    },
  });

  assert.notEqual(
    result.status,

    "PASS"
  );

  assert.equal(
    result.summary.threeWayReconciled,

    false
  );

  assert(
    result.findings.some(
      (f) =>
        f.code === "DNP_CPL_GEOMETRY_UNMEASURED" &&

        f.level === "GAP"
    )
  );
});

test("I04 R4-03 凹形 Region 包围盒误判负对照", () => {
  const input = [
    "%FSLAX45Y45*%",

    "%MOMM*%",

    "G75*",

    "G36*",

    "G01X0Y0D02*",

    "G01X400000Y0D01*",

    "G01X400000Y100000D01*",

    "G01X100000Y100000D01*",

    "G01X100000Y400000D01*",

    "G01X0Y400000D01*",

    "G01X0Y0D01*",

    "G37*",

    "M02*",
  ].join("\n");

  const layer = parseImageLayer(
    Buffer.from(input)
  );

  const region = layer.regions[0]!;

  assert.equal(
    regionMembership(
      region,

      { x: 0.5, y: 3 }
    ),

    "INSIDE"
  );

  assert.equal(
    regionMembership(
      region,

      { x: 3, y: 3 }
    ),

    "OUTSIDE"
  );

  assert.equal(
    regionMembership(
      region,

      { x: 1, y: 2 }
    ),

    "UNMEASURED"
  );
});

test("I05 真实服务制造包只读模式", async (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const dir = putPack(temp.root);

  const result =
    await engineeringService.smtReview({
      manufacturingDir: dir,

      policy: {
        dnpRefs: ["J1"],
      },
    });

  assert.equal(result.command, "smt-review");

  assert.equal(result.status, "PARTIAL_SUPPORT");

  assert.equal(result.exitCode, 3);

  assert.equal(
    result.report?.summary.factorySmdPads,

    83
  );

  assert.equal(
    result.originalChangedBytes,

    null
  );

  assert.equal(
    result.openedHeadlessSessions,

    0
  );

  assert.equal(result.workspaceRoot, null);

  assert.equal(result.externalModelCalls, 0);

  assert.equal(result.publicationCount, 0);

  assert.equal(result.hardwareRelease, "HOLD");
});

test("I06 真实 CLI JSON 与错误退出码", async (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const dir = putPack(temp.root, "B");

  const valid = await runCli([
    "smt-review",

    "--manufacturing-dir",

    dir,

    "--dnp",

    "J1",
  ]);

  assert.equal(valid.status, 3);

  assert.equal(valid.json.command, "smt-review");

  assert.equal(
    valid.json.report.summary.factorySmdPads,

    84
  );

  assert.equal(
    valid.json.hardwareRelease,

    "HOLD"
  );

  const bad = await runCli([
    "smt-review",

    "--manufacturing-dir",

    dir,

    "--apply",
  ]);

  assert.equal(bad.status, 11);

  assert.equal(
    bad.json.command,

    "smt-review"
  );

  assert.equal(bad.json.modelCalls, 0);

  assert.equal(bad.json.applied, false);
});

test("I07 结构故障在启动编辑器之前拒绝", async (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const dir = join(
    temp.root,

    "broken"
  );

  mkdirSync(dir);

  writeFileSync(
    join(dir, "broken.eprj3"),

    "{}"
  );

  const result =
    await engineeringService.smtReview({
      project: dir,

      bin: join(
        temp.root,

        "editor-must-not-run"
      ),

      out: join(temp.root, "work"),
    });

  assert.equal(
    result.status,

    "UNSUPPORTED_DOMAIN"
  );

  assert.equal(result.report, null);

  assert.equal(
    result.openedHeadlessSessions,

    0
  );

  assert.equal(
    result.originalChangedBytes,

    0
  );

  assert.equal(
    result.publicationCount,

    0
  );
});

test("I08 Studio 制造包登记与报告沙箱", async (t) => {
  const temp = temporaryDirectory();

  const server = await startStudioServer({
    workDir: join(temp.root, "studio"),

    idleTimeoutMs: 0,

    service: engineeringService,
  });

  t.after(async () => {
    await server.close();

    temp.dispose();
  });

  const client = await studioClient(server);

  const dir = putPack(temp.root);

  const anonymous = await client.call(
    "/api/manufacturing",

    { path: dir },

    false
  );

  assert.equal(anonymous.status, 401);

  const pack = await client.call(
    "/api/manufacturing",

    { path: dir }
  );

  assert.equal(pack.status, 201);

  assert.equal(
    pack.text.includes(dir),

    false
  );

  const job = await client.submit({
    command: "smt-review",

    manufacturingId:
      pack.json.manufacturingId,

    dnpRefs: ["J1"],
  });

  assert.equal(
    job.result.report.summary.factorySmdPads,

    83
  );

  assert.equal(job.confirmation, null);

  assert.equal(
    job.result.externalReviewEligible,

    false
  );

  assert.equal(
    job.result.hardwareRelease,

    "HOLD"
  );

  for (const field of [
    "workspaceRoot",

    "sessionId",

    "lifecycle",

    "sourceCheckpoints",

    "protectedCheckpoints",

    "plan",

    "externalPreview",
  ]) {
    assert.equal(
      Object.hasOwn(job.result, field),

      false
    );
  }

  const report = await client.call(
    `/api/jobs/${job.jobId}/report`
  );

  assert.equal(report.status, 200);

  assert.match(
    report.headers.get(
      "content-security-policy"
    ) ?? "",

    /^sandbox;/
  );

  assert.match(
    report.text,

    /smt-review-v1/
  );

  assert(
    !report.text.includes(dir)
  );

  for (const action of ["confirm", "reprice"]) {
    const rejected = await client.call(
      `/api/jobs/${job.jobId}/${action}`,

      {}
    );

    assert.equal(rejected.status, 409);
  }
});

test("I09 Studio 未授权参数与登记失效", async (t) => {
  const temp = temporaryDirectory();

  const server = await startStudioServer({
    workDir: join(temp.root, "studio"),

    idleTimeoutMs: 0,
  });

  t.after(async () => {
    await server.close();

    temp.dispose();
  });

  const client = await studioClient(server);

  const dir = putPack(temp.root);

  const pack = await client.call(
    "/api/manufacturing",

    { path: dir }
  );

  assert.equal(pack.status, 201);

  const base = {
    command: "smt-review",

    manufacturingId:
      pack.json.manufacturingId,
  };

  for (const extra of [
    { project: dir },

    { manufacturingDir: dir },

    { bin: "arbitrary" },

    { out: "arbitrary" },

    { dryRun: false },

    { external: {} },

    { llm: "live" },

    { raw: {} },

    { dnpRefs: ["J1", "J1"] },

    { dnpRefs: ["../J1"] },
  ]) {
    const rejected = await client.call(
      "/api/jobs",

      {
        ...base,

        ...extra,
      }
    );

    assert.equal(
      rejected.status,

      400
    );
  }

  appendFileSync(
    join(dir, "BOM.csv"),

    "\n"
  );

  const stale = await client.call(
    "/api/jobs",

    base
  );

  assert.equal(stale.status, 409);

  assert.equal(
    stale.json.error,

    "STUDIO_MANUFACTURING_CHANGED"
  );

  const revoked = await client.call(
    "/api/jobs",

    base
  );

  assert.equal(revoked.status, 404);
});

test("I10 Studio SMT 与其他工程任务共享互斥", async (t) => {
  const temp = temporaryDirectory();

  const entered = Promise.withResolvers<void>();

  const release = Promise.withResolvers<void>();

  const server = await startStudioServer({
    workDir: join(temp.root, "studio"),

    idleTimeoutMs: 0,

    service: {
      ...engineeringService,

      smtReview: async (options) => {
        entered.resolve();

        await release.promise;

        return engineeringService.smtReview(
          options
        );
      },
    },
  });

  t.after(async () => {
    release.resolve();

    await server.close();

    temp.dispose();
  });

  const client = await studioClient(server);

  const dir = putPack(temp.root);

  const pack = await client.call(
    "/api/manufacturing",

    { path: dir }
  );

  const started = await client.call(
    "/api/jobs",

    {
      command: "smt-review",

      manufacturingId:
        pack.json.manufacturingId,
    }
  );

  assert.equal(started.status, 202);

  await entered.promise;

  try {
    const busy = await client.call(
      "/api/jobs",

      { command: "doctor" }
    );

    assert.equal(busy.status, 409);

    const registration = await client.call(
      "/api/manufacturing",

      { path: dir }
    );

    assert.equal(registration.status, 409);
  } finally {
    release.resolve();
  }

  const job = await client.wait(
    started.json.jobId
  );

  assert.equal(job.state, "COMPLETED");

  assert.equal(job.confirmation, null);
});


test("I11 UTF-16LE 制造目录贯通 Service、CLI、Studio 与登记摘要", async (t) => {
  const temp = temporaryDirectory();

  const server = await startStudioServer({
    workDir: join(
      temp.root,

      "studio"
    ),

    idleTimeoutMs: 0,

    service: engineeringService,
  });

  t.after(async () => {
    await server.close();

    temp.dispose();
  });

  const client = await studioClient(server);

  const directory = putPack(
    temp.root,

    "B"
  );

  const source = twin("B");

  const encode = (bytes: Uint8Array) =>
    Buffer.from(
      "\uFEFF" +

      Buffer.from(bytes).toString("utf8"),

      "utf16le"
    );

  const digest = (bytes: Uint8Array) =>
    createHash("sha256")
      .update(bytes)
      .digest("hex");

  const bom = encode(source.bom);

  const cpl = encode(source.cpl);

  const bomSha256 = digest(bom);

  const cplSha256 = digest(cpl);

  const bomFile = join(
    directory,

    "BOM.csv"
  );

  const cplFile = join(
    directory,

    "PickAndPlace.csv"
  );

  writeFileSync(bomFile, bom);

  writeFileSync(cplFile, cpl);

  const direct =
    await engineeringService.smtReview({
      manufacturingDir: directory,

      policy: {
        dnpRefs: ["J1"],
      },
    });

  assert.equal(
    direct.status,

    "PARTIAL_SUPPORT"
  );

  assert.equal(
    direct.report?.hashes.bomSha256,

    bomSha256
  );

  assert.equal(
    direct.report?.hashes.cplSha256,

    cplSha256
  );

  assert.equal(
    direct.report?.summary.factorySmdPads,

    84
  );

  assert.equal(
    direct.openedHeadlessSessions,

    0
  );

  assert.equal(
    direct.originalChangedBytes,

    null
  );

  assert.equal(
    direct.externalModelCalls,

    0
  );

  const cli = await runCli([
    "smt-review",

    "--manufacturing-dir",

    directory,

    "--dnp",

    "J1",
  ]);

  assert.equal(cli.status, 3);

  assert.equal(cli.stderr, "");

  assert.deepEqual(
    cli.json.report.hashes,

    direct.report!.hashes
  );

  assert.deepEqual(
    cli.json.report.summary,

    direct.report!.summary
  );

  const registration = await client.call(
    "/api/manufacturing",

    { path: directory }
  );

  assert.equal(
    registration.status,

    201
  );

  assert.equal(
    registration.json.bomSha256,

    bomSha256
  );

  assert.equal(
    registration.json.cplSha256,

    cplSha256
  );

  const request = {
    command: "smt-review",

    manufacturingId:
      registration.json.manufacturingId,

    dnpRefs: ["J1"],
  };

  const job = await client.submit(request);

  assert.equal(
    job.result.status,

    "PARTIAL_SUPPORT"
  );

  assert.deepEqual(
    job.result.report.hashes,

    direct.report!.hashes
  );

  assert.deepEqual(
    job.result.report.summary,

    direct.report!.summary
  );

  assert.equal(
    job.result.openedHeadlessSessions,

    0
  );

  assert.equal(
    job.result.hardwareRelease,

    "HOLD"
  );

  assert.equal(
    job.confirmation,

    null
  );

  /*
   * 仅改变编码，BOM 语义不变。
   * 已登记文件的物理身份必须失效。
   */
  writeFileSync(
    bomFile,

    source.bom
  );

  const stale = await client.call(
    "/api/jobs",

    request
  );

  assert.equal(stale.status, 409);

  assert.equal(
    stale.json.error,

    "STUDIO_MANUFACTURING_CHANGED"
  );

  const revoked = await client.call(
    "/api/jobs",

    request
  );

  assert.equal(revoked.status, 404);

  const renewed = await client.call(
    "/api/manufacturing",

    { path: directory }
  );

  assert.equal(
    renewed.status,

    201
  );

  assert.notEqual(
    renewed.json.manufacturingId,

    registration.json.manufacturingId
  );

  assert.notEqual(
    renewed.json.bomSha256,

    bomSha256
  );

  assert.equal(
    renewed.json.cplSha256,

    cplSha256
  );

  const mixed = await client.submit({
    ...request,

    manufacturingId:
      renewed.json.manufacturingId,
  });

  assert.deepEqual(
    mixed.result.report.summary,

    direct.report!.summary
  );

  assert.equal(
    mixed.result.report.hashes.bomSha256,

    digest(source.bom)
  );

  assert.equal(
    mixed.result.report.hashes.cplSha256,

    cplSha256
  );
});

test("I12 损坏 UTF-16LE 制造文件拒绝且零会话零写入", async (t) => {
  const temp = temporaryDirectory();

  t.after(() => temp.dispose());

  const directory = putPack(
    temp.root,

    "A"
  );

  const file = join(
    directory,

    "PickAndPlace.csv"
  );

  for (const [bytes, expected] of [
    [
      Buffer.from([
        0xff, 0xfe, 0x44,
      ]),

      "SMT_TSV_UTF16LE_LENGTH",
    ],

    [
      Buffer.from([
        0xff, 0xfe,

        0x44, 0x00,

        0x00, 0xd8,
      ]),

      "SMT_TSV_UTF16LE",
    ],

    [
      Buffer.from([
        0xfe, 0xff,

        0x00, 0x44,
      ]),

      "SMT_TSV_UNSUPPORTED_BOM",
    ],
  ] as const) {
    writeFileSync(file, bytes);

    const result =
      await engineeringService.smtReview({
        manufacturingDir: directory,
      });

    assert.equal(
      result.status,

      "INVALID_REQUEST"
    );

    assert.equal(
      result.exitCode,

      11
    );

    assert.equal(
      result.error,

      expected
    );

    assert.equal(result.report, null);

    assert.equal(result.smtStatus, null);

    assert.equal(result.workspaceRoot, null);

    assert.equal(result.originalChangedBytes, null);

    assert.equal(result.openedHeadlessSessions, 0);

    assert.equal(result.confirmedClosedSessions, 0);

    assert.equal(result.transactionStarted, false);

    assert.equal(result.authorizedToWrite, false);

    assert.equal(result.applied, false);

    assert.equal(result.publicationCount, 0);

    assert.equal(result.modelCalls, 0);

    assert.equal(result.externalModelCalls, 0);

    assert.equal(result.hardwareRelease, "HOLD");
  }

  const cli = await runCli([
    "smt-review",

    "--manufacturing-dir",

    directory,
  ]);

  assert.equal(cli.status, 11);

  assert.equal(
    cli.json.error,

    "SMT_TSV_UNSUPPORTED_BOM"
  );

  assert.equal(cli.json.report, null);

  assert.equal(cli.json.hardwareRelease, "HOLD");
});

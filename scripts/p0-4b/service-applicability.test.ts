import assert from "node:assert/strict";

import {
  test,

  type TestContext,
} from "node:test";

import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import {
  basename,
  dirname,
  join,
} from "node:path";

import {
  tmpdir,
} from "node:os";

import {
  checkedDirectory,
  checkedRegular,
  createWorkspace,
  samePath,
  scanTree,
  sha256,

  prepareDocuments,
  classifyObservedFormat,
  isSingleActivePair,

  ScopedLcedaAdapter,
} from "../../apps/project-workspace/src/index.ts";

import {
  probeProfile,
  parseProbeRecord,
  scanProbeStream,
  samplePages,

  type DocumentInput,
} from "../../apps/project-workspace/src/document-input.ts";

import {
  provePageTombstone,
  proveEcfgBackfill,
} from "../../apps/project-workspace/src/document-proof.ts";

import {
  manifestWhitespaceOnly,
} from "../../apps/project-workspace/src/read-policy.ts";

import {
  engineeringService,
  inspectObservedStackup,
  inspectStackup,
  inspectBinding,
  loadProductCatalog,
  mutationPreflightStatus,
  nativeObservation,
  nativeZero,
  statusForInspection,

  SYSTEM_LIBRARY_UUID,

  type ObservedSchPart,
  type ObservedPcbPart,
  type ExportedPart,
  type ProductEvaluation,
} from "../../apps/engineering-service/src/index.ts";

import {
  newEvidence,
} from "../../apps/engineering-service/src/diagnostic-native.ts";

import {
  READ_ONLY_BODIES,
} from "../../apps/engineering-service/src/diagnostic-documents.ts";

import {
  parseProductArgs,
  dispatchProduct,
} from "../../apps/cli/src/product.ts";

import type {
  LcedaEnvelope,
  SessionInfo,
} from "../../packages/jlc-adapter/src/index.ts";

type Data = Record<string, unknown>;

const HASH = "a".repeat(64);

function manifest() {
  return {
    name: "offline-board",

    format: "folder",

    profile: {
      boards: {
        b: {
          uuid: "b",

          title: "Board",
        },
      },

      schematics: {
        s: {
          uuid: "s",

          name: "Main",

          board: "b",

          source: "",
        },
      },

      sheets: {
        p: {
          uuid: "p",

          title: "Power",

          schematic_uuid: "s",
        },
      },

      pcbs: {
        x: {
          uuid: "x",

          board: "b",
        },
      },
    },
  };
}

function line(
  type: string,

  payload: unknown,

  outer: Data = {}
): string {
  return (
    JSON.stringify({
      type,
      ...outer,
    }) +

    "||" +

    JSON.stringify(payload) +

    "|"
  );
}

function head(
  type: string,

  id: string
): string {
  return line(
    "DOCHEAD",

    {
      docType: type,
      uuid: id,
    }
  );
}

function sandbox(t: TestContext) {
  const parent =
    checkedDirectory(tmpdir());

  const root = checkedDirectory(
    mkdtempSync(
      join(parent, "vb-applicability-")
    )
  );

  const initial = lstatSync(
    root,

    { bigint: true }
  );

  t.after(() => {
    const actual = checkedDirectory(root);

    const current = lstatSync(
      actual,

      { bigint: true }
    );

    assert(current.isDirectory());
    assert(!current.isSymbolicLink());

    assert.equal(current.dev, initial.dev);
    assert.equal(current.ino, initial.ino);

    assert(samePath(root, actual));

    assert(
      samePath(
        dirname(actual),

        parent
      )
    );

    assert(
      basename(actual).startsWith(
        "vb-applicability-"
      )
    );

    rmSync(actual, {
      recursive: true,
      force: true,

      maxRetries: 3,
      retryDelay: 100,
    });
  });

  const source = join(
    root,

    "project"
  );

  mkdirSync(source);

  const file = join(
    source,

    "sample.eprj3"
  );

  const sch = join(
    source,

    "sheet.esch2"
  );

  const pcb = join(
    source,

    "board.epcb2"
  );

  const output = join(
    root,

    "runs"
  );

  writeFileSync(
    file,

    JSON.stringify(manifest())
  );

  function streams(): void {
    writeFileSync(
      sch,

      head("SCH_PAGE", "p") + "\n"
    );

    writeFileSync(
      pcb,

      head("PCB", "x") + "\n"
    );
  }

  return {
    root,
    source,
    file,
    sch,
    pcb,
    output,

    streams,
  };
}

function payload(
  errors: Data[]
): LcedaEnvelope<unknown> {
  return {
    ok: true,

    value: {
      ok: errors.length === 0,

      summary: {
        error: errors.length,
      },

      problems: errors,
    },
  };
}

function schema(
  field = "legacyField"
) {
  return {
    severity: "error",

    code: "SCHEMA_REQUIRED",

    docType: "SCH_PAGE",

    type: "ATTR",

    field,

    id: "attr-a",
  };
}

function dangling(
  id = "line-a"
) {
  return {
    severity: "error",

    code: "LINE_GROUP_DANGLING",

    docType: "SCH_PAGE",

    type: "LINE",

    field: "groupId",

    id,
  };
}

function stackup() {
  return {
    unit: "mil",

    totalThickness: 62.206,

    layers: [
      {
        layerId: 1,
        zIndex: 1000,

        kind: "copper",
        layerType: "TOP",

        thickness: 1.379,
      },

      {
        layerId: 361,
        zIndex: 1001,

        kind: "dielectric",
        layerType: "SUBSTRATE",

        thickness: 59.449,
      },

      {
        layerId: 2,
        zIndex: 9000,

        kind: "copper",
        layerType: "BOTTOM",

        thickness: 1.378,
      },
    ],
  };
}

function tiedStackup() {
  const layers = [
    {
      layerId: 1,
      zIndex: 1000,

      kind: "copper",
      layerType: "TOP",

      thickness: 1,
    },

    {
      layerId: 361,
      zIndex: 1001,

      kind: "dielectric",
      layerType: "SUBSTRATE",

      thickness: 10,
    },

    {
      layerId: 15,
      zIndex: 1002,

      kind: "copper",
      layerType: "SIGNAL",

      thickness: 1,
    },

    {
      layerId: 362,
      zIndex: 1003,

      kind: "dielectric",
      layerType: "SUBSTRATE",

      thickness: 10,
    },

    {
      layerId: 364,
      zIndex: 1004,

      kind: "dielectric",
      layerType: "SUBSTRATE",

      thickness: 8,
    },

    {
      layerId: 16,
      zIndex: 1004,

      kind: "copper",
      layerType: "SIGNAL",

      thickness: 1,
    },

    {
      layerId: 363,
      zIndex: 1005,

      kind: "dielectric",
      layerType: "SUBSTRATE",

      thickness: 10,
    },

    {
      layerId: 2,
      zIndex: 9000,

      kind: "copper",
      layerType: "BOTTOM",

      thickness: 1,
    },
  ];

  return {
    unit: "mil",

    totalThickness: 42,

    layers,
  };
}

function observedInput(
  t: TestContext
): DocumentInput {
  const s = sandbox(t);

  s.streams();

  const ws = createWorkspace(
    s.file,

    s.output
  );

  const prepared = prepareDocuments(ws);

  assert.equal(
    prepared.kind,

    "DOCUMENTS_READY"
  );

  return prepared.input;
}

interface MockOptions {
  strict?: boolean;

  schCount?: number;
  pcbCount?: number;
  ratlines?: number;

  schOnly?: boolean;

  rewriteManifest?: boolean;

  forbiddenChange?: boolean;

  failRead?: boolean;

  failClose?: boolean;
}

function mockEditor(
  t: TestContext,

  options: MockOptions = {}
) {
  const state = {
    opens: 0,
    closeCalls: 0,
    invokes: 0,

    formatCalls: 0,

    openPaths: [] as string[],

    sessions: [] as SessionInfo[],
  };

  const originalOpen =
    ScopedLcedaAdapter.prototype.openSession;

  t.mock.method(
    ScopedLcedaAdapter.prototype,

    "openSession",

    async function (
      this: ScopedLcedaAdapter,

      options: {
        path?: string;
        headless?: boolean;
        warmUpMs?: number;
      } = {}
    ) {
      return originalOpen.call(
        this,

        {
          ...options,

          warmUpMs: 0,
        }
      );
    }
  );

  t.mock.method(
    ScopedLcedaAdapter.prototype,

    "execRaw",

    async (args: string[]) => {
      function reply(value: unknown) {
        return {
          stdout: JSON.stringify({
            ok: true,

            value,
          }),

          stderr: "",

          exitCode: 0,
        };
      }

      if (args[0] === "--help") {
        return {
          stdout:
            "JLCEDA Pro 4.1.128.eafc08c8",

          stderr: "",

          exitCode: 0,
        };
      }

      if (args[0] === "mode") {
        return reply({
          mode: "HALF_OFFLINE",
        });
      }

      if (args[0] === "doctor") {
        return reply({
          connected: true,

          versionMatch: true,

          bridgeVersion:
            "4.1.128.eafc08c8",
        });
      }

      if (args[0] === "format") {
        state.formatCalls++;

        const lenient =
          args.includes("--lenient");

        const file =
          args[args.indexOf("--file") + 1]!;

        const oldSchema =
          !options.strict &&
          /\.esch2$/i.test(file) &&
          !lenient;

        const problems =
          oldSchema ? [schema()] : [];

        return reply({
          ok: problems.length === 0,

          summary: {
            error: problems.length,
          },

          problems,
        });
      }

      if (
        args[0] === "session" &&
        args[1] === "list"
      ) {
        return reply(state.sessions);
      }

      if (args[0] === "open") {
        state.opens++;

        const path =
          args[args.indexOf("--path") + 1]!;

        state.openPaths.push(path);

        const session: SessionInfo = {
          sessionId:
            "owned-" + state.opens,

          origin: "cli",
          headless: true,

          status: "alive",

          renderId: state.opens,

          path,
        };

        state.sessions.push(session);

        if (options.rewriteManifest) {
          const root = JSON.parse(
            readFileSync(path, "utf8")
          );

          writeFileSync(
            path,

            JSON.stringify(root, null, 2) + "\n"
          );
        }

        if (options.forbiddenChange) {
          writeFileSync(
            join(
              dirname(path),

              "unauthorized.txt"
            ),

            "unexpected"
          );
        }

        return reply(session);
      }

      if (
        args[0] === "session" &&
        args[1] === "close"
      ) {
        state.closeCalls++;

        const sid =
          args[args.indexOf("--session") + 1]!;

        const session = state.sessions.find(
          (s) => s.sessionId === sid
        );

        assert(session);

        assert.equal(
          session.origin,

          "cli"
        );

        if (!options.failClose) {
          session.status = "closed";
        }

        return reply({});
      }

      if (args[0] === "invoke") {
        state.invokes++;

        if (options.failRead) {
          throw new Error(
            "SYNTHETIC_READER_RUNTIME_FAILURE"
          );
        }

        const body = readFileSync(
          checkedRegular(
            args[args.indexOf("--code-file") + 1]!
          ),

          "utf8"
        );

        const input = JSON.parse(
          args[args.indexOf("--args") + 1]!
        );

        const stats = {
          componentCount: 3,

          lcscPresentCount: 3,

          admissibleLcscCount: 2,

          catalogSkuMatchCount: 1,

          missingDesignatorCount: 0,

          supplierGetterMissingCount: 0,

          distinctLcscCount: 2,
        };

        if (body === READ_ONLY_BODIES.inventory) {
          return reply({
            projectUuid: "mock-project",

            nameMatched: true,

            boardCount: 1,

            schematicCount: 1,

            sheetCount: 1,

            pcbCount:
              options.schOnly ? 0 : 1,

            pages: [{
              uuid: "p",

              schematicUuid: "s",
            }],

            pcbs: options.schOnly
              ? []
              : [{
                  uuid: "x",

                  parentProjectMatched: true,
                }],

            attempts: 2,

            stable: true,

            exactDocumentSet: true,
          });
        }

        if (body === READ_ONLY_BODIES.page) {
          return reply({
            uuid: input.uuid,

            schematicUuid:
              input.schematicUuid,

            ...stats,
          });
        }

        if (
          body === READ_ONLY_BODIES.schematicDrc
        ) {
          const n = options.schCount ?? 0;

          return reply({
            schematicUuid: input.schematicUuid,

            activePageUuid: input.uuid,

            scope: "SCHEMATIC",

            strictRequested: true,

            verboseRequested: true,

            result: {
              drcCount: n,

              fatalError: 0,
              errorCount: 0,

              warn: n,
              unknown: 0,

              topRules: [],
            },

            error: null,
          });
        }

        if (
          body === READ_ONLY_BODIES.pcbInventory
        ) {
          return reply({
            uuid: input.uuid,

            stackup: stackup(),

            components: stats,

            traceCount: 12,

            viaCount: 3,

            unsupportedCopper: {
              Pour: 2,
              Arc: 0,
              Fill: 0,
              Region: 0,
              Polyline: 0,
            },

            errors: [],
          });
        }

        if (body === READ_ONLY_BODIES.pcbDrc) {
          const drc = options.pcbCount ?? 0;

          const rats = options.ratlines ?? 0;

          return reply({
            uuid: input.uuid,

            result: {
              state:
                drc === 0
                  ? "passed"
                  : "failed",

              totalCount: drc,

              failedItems: 0,

              strict: drc === 0,

              ratlines: rats,

              passed:
                drc === 0 &&
                rats === 0,

              violationArrayLength: drc,
            },

            error: null,
          });
        }

        assert.fail(
          "UNEXPECTED_EDITOR_BODY"
        );
      }

      assert.fail(
        "UNEXPECTED_EDITOR_COMMAND:" +
          args.join(" ")
      );
    }
  );

  return state;
}

test("BA01 损坏 manifest 分类为 L0 且零编辑器调用", async (t) => {
  const s = sandbox(t);

  writeFileSync(s.file, '{"format":');

  const before = scanTree(s.source);

  const result = await engineeringService.audit({
    project: s.file,

    out: s.output,

    bin: join(
      s.root,

      "editor-must-not-be-resolved.exe"
    ),

    llm: "off",
  });

  assert.equal(
    result.status,

    "UNSUPPORTED_DOMAIN"
  );

  assert.equal(result.exitCode, 5);

  assert.equal(
    result.readClass,

    "INVALID_MANIFEST"
  );

  assert.equal(
    (result.support as Data).level,

    "L0"
  );

  assert.deepEqual(result.lifecycle, []);

  assert.equal(result.modelCalls, 0);

  assert.equal(result.originalChangedBytes, 0);

  assert.deepEqual(scanTree(s.source), before);
});

test("BA02 缺失所有主流时零会话", async (t) => {
  const s = sandbox(t);

  const result = await engineeringService.verify({
    project: s.file,

    out: s.output,

    bin: join(s.root, "missing-editor"),
  });

  assert.equal(
    result.status,

    "UNSUPPORTED_DOMAIN"
  );

  assert.equal(
    result.readClass,

    "MISSING_STREAMS"
  );

  assert.equal(
    (result.structuralDiagnostic as Data)
      .missingCount,

    2
  );

  assert.deepEqual(result.sessions, []);

  assert.equal(result.applied, false);
});

test("BA03 V3 拼接记录报告精确行号和摘要", async (t) => {
  const s = sandbox(t);

  s.streams();

  const bad =
    line("ATTR", { value: 1 }) +
    line("ATTR", { value: 2 });

  writeFileSync(
    s.sch,

    head("SCH_PAGE", "p") +
      "\n" +
      bad +
      "\n"
  );

  const result = await engineeringService.repair({
    project: s.file,

    out: s.output,

    dryRun: false,

    planSha256: HASH,

    bin: join(s.root, "missing"),
  });

  assert.equal(
    result.status,

    "UNSUPPORTED_DOMAIN"
  );

  assert.equal(
    result.denialStage,

    "SUPPORT_DOMAIN"
  );

  const diagnostic =
    result.structuralDiagnostic as Data;

  assert.equal(diagnostic.line, 2);

  assert.equal(
    diagnostic.lineSha256,

    sha256(bad)
  );

  assert.equal(
    diagnostic.relativePath,

    "sheet.esch2"
  );

  assert.equal(result.transactionStarted, false);

  assert.deepEqual(result.lifecycle, []);
});

test("BA04 UTF-8 损坏不会启动编辑器", async (t) => {
  const s = sandbox(t);

  s.streams();

  writeFileSync(
    s.sch,

    Buffer.from([0xff, 0xfe, 0xff])
  );

  const result = await engineeringService.audit({
    project: s.file,

    out: s.output,
  });

  assert.equal(
    result.readClass,

    "MALFORMED_STREAM"
  );

  assert.equal(
    (result.structuralDiagnostic as Data).code,

    "INVALID_PROJECT_UTF8"
  );

  assert.deepEqual(result.lifecycle, []);
});

test("BA05 路径重叠异常不能吞成 L0", async (t) => {
  const s = sandbox(t);

  const result = await engineeringService.audit({
    project: s.file,

    out: join(s.source, "forbidden-output"),
  });

  assert.notEqual(
    result.status,

    "UNSUPPORTED_DOMAIN"
  );

  assert.equal(
    result.support,

    undefined
  );

  assert(
    !existsSync(
      join(s.source, "forbidden-output")
    )
  );
});

test("BA06 显示名与磁盘路径解耦", () => {
  const m = manifest();

  m.profile.sheets.p.title =
    "Power / Motor ";

  const p = probeProfile(
    Buffer.from(JSON.stringify(m))
  );

  assert.equal(
    p.displayLabelSpecialCount,

    1
  );

  assert.equal(p.sheets[0]!.uuid, "p");
});

test("BA07 UUID 克隆溯源仅作为不透明元数据", () => {
  const m = manifest();

  m.profile.schematics.s.source =
    "a".repeat(16) +
    "|" +
    "b".repeat(32);

  const p = probeProfile(
    Buffer.from(JSON.stringify(m))
  );

  assert.equal(p.provenancePairCount, 1);

  for (const invalid of [
    "../other.eprj3",

    "C:\\outside\\source.eprj3",

    "https://example.invalid/project",

    "a".repeat(16) + "|../outside",

    "a|b",
  ]) {
    m.profile.schematics.s.source =
      invalid;

    assert.throws(
      () => probeProfile(
        Buffer.from(JSON.stringify(m))
      ),

      /EXTERNAL_DOCUMENT_SOURCE_UNSUPPORTED/
    );
  }
});

test("BA08 游离 PCB 与孤立 board 准确保留", (t) => {
  const s = sandbox(t);

  s.streams();

  const m = manifest();

  Object.assign(
    m.profile.boards,

    { empty: { uuid: "empty" } }
  );

  m.profile.pcbs.x.board = "";

  writeFileSync(
    s.file,

    JSON.stringify(m)
  );

  const input = prepareDocuments(
    createWorkspace(
      s.file,

      s.output
    )
  );

  assert.equal(input.kind, "DOCUMENTS_READY");

  assert.equal(
    input.input.profile.pcbs[0]!.board,

    null
  );

  assert.deepEqual(
    input.input.live?.boards.orphanBoardUuids,

    ["empty"]
  );

  assert.equal(
    isSingleActivePair(input.input),

    false
  );
});

test("BA09 辅助文件必须全部披露", (t) => {
  const s = sandbox(t);

  s.streams();

  for (const path of [
    "readme.md",
    "assembly.csv",
    "drawing.png",
    "extra.zip",
    "simulation.ecfg",
  ]) {
    writeFileSync(
      join(s.source, path),

      "fixture-only"
    );
  }

  const prepared = prepareDocuments(
    createWorkspace(s.file, s.output)
  );

  assert.equal(
    prepared.kind,

    "DOCUMENTS_READY"
  );

  assert.equal(
    prepared.partition.primaryStreams.length,

    2
  );

  assert.deepEqual(
    prepared.partition
      .auxiliaryFilesNotNativelyValidated,

    [
      "assembly.csv",
      "drawing.png",
      "extra.zip",
      "readme.md",
      "simulation.ecfg",
    ]
  );
});

test("BA10 V3 内嵌 || 以及末条删除兼容", () => {
  const record = parseProbeRecord(
    '{"type":"ATTR","id":"a||b"}||{"s":"x||y"}|'
  );

  assert.equal(record.deleted, false);

  const result = scanProbeStream(
    Buffer.from(
      head("SCH_PAGE", "p") +
        '\n{"type":"ATTR","id":"a"}||'
    )
  );

  assert.equal(result.readable, true);

  assert.equal(
    result.finalDeletionWithoutTerminator,

    true
  );

  assert.equal(
    result.legacyCodecCompatible,

    false
  );
});

test("BA11 三记录墓碑证明和票据顺序", () => {
  const profile = probeProfile(
    Buffer.from(JSON.stringify(manifest()))
  );

  const witness = [
    line(
      "DOCHEAD",

      {
        docType: "SCH_PAGE",
        uuid: "p",
      },

      { ticket: 20 }
    ),

    line(
      "DELETE_DOC",

      { isDelete: true },

      {
        id: "DELETE_DOC",
        ticket: 20,
      }
    ),

    line(
      "META",

      { schematic: "s" },

      {
        id: "META",
        ticket: 19,
      }
    ),
  ].join("\n");

  const proof = provePageTombstone(
    profile,

    "sch/S/P.esch2",

    Buffer.from(witness)
  );

  assert.equal(proof.uuid, "p");
  assert.equal(proof.ticket, 20);
  assert.equal(proof.metaTicket, 19);

  assert.throws(
    () => provePageTombstone(
      profile,

      "sch/S/P.esch2",

      Buffer.from(
        witness.replace(
          '"ticket":19',

          '"ticket":21'
        )
      )
    ),

    /DELETE_DOC_TICKET_UNPROVEN/
  );
});

test("BA12 页采样阈值与下中位点", () => {
  for (const n of [
    1,
    8,
    9,
    34,
    35,
  ]) {
    const p = probeProfile(
      Buffer.from(JSON.stringify(manifest()))
    );

    p.sheets = Array.from(
      { length: n },

      (_, i) => ({
        uuid:
          String(i).padStart(3, "0"),

        schematicUuid: "s",
      })
    );

    const group = samplePages(p)[0]!;

    if (n <= 8) {
      assert.equal(group.sampled.length, n);
      assert.equal(group.omitted.length, 0);
    } else {
      assert.deepEqual(
        group.sampled,

        [
          "000",

          String(
            Math.floor((n - 1) / 2)
          ).padStart(3, "0"),

          String(n - 1).padStart(3, "0"),
        ]
      );

      assert.equal(
        group.omitted.length,

        n - 3
      );
    }
  }
});

test("BA13 严格格式白名单与宽只读兼容分离", () => {
  const strict = classifyObservedFormat(
    "a.esch2",

    payload([]),

    payload([])
  );

  assert.equal(
    strict.strictProduct.mode,

    "strict_clean"
  );

  const style = classifyObservedFormat(
    "a.esch2",

    payload([schema("fontSize")]),

    payload([])
  );

  assert.equal(
    style.strictProduct.mode,

    "native_style_compat"
  );

  const compatibility = classifyObservedFormat(
    "a.esch2",

    payload([schema("legacyRequired")]),

    payload([])
  );

  assert.equal(
    compatibility.observation.readClass,

    "SCHEMA_ONLY"
  );

  assert.equal(
    compatibility.strictProduct.passed,

    false
  );

  assert.equal(
    compatibility.autoMutationAllowed,

    false
  );
});

test("BA14 PCB UI 四项白名单不得放宽", () => {
  const problems = [
    ["PREFERENCE", "preferenceConfig", "PREFERENCE"],

    ["PRIMITIVE", "display", '["PRIMITIVE","DRC",0]'],

    [
      "PRIMITIVE",
      "display",
      '["PRIMITIVE","PROHIBITEDREGION",0]',
    ],

    [
      "PRIMITIVE",
      "display",
      '["PRIMITIVE","PARTITION",0]',
    ],
  ].map(([type, field, id]) => ({
    severity: "error",

    code: "SCHEMA_REQUIRED",

    docType: "PCB",

    type,
    field,
    id,
  }));

  assert.equal(
    classifyObservedFormat(
      "a.epcb2",

      payload(problems),

      payload([])
    ).strictProduct.mode,

    "native_pcb_ui_compat"
  );

  assert.equal(
    classifyObservedFormat(
      "a.epcb2",

      payload(problems.slice(1)),

      payload([])
    ).strictProduct.passed,

    false
  );
});

test("BA15 dangling 集合一致才能进入只读观察", () => {
  const good = classifyObservedFormat(
    "a.esch2",

    payload([
      schema(),

      dangling(),
    ]),

    payload([
      dangling(),
    ])
  );

  assert.equal(
    good.observation.readClass,

    "DANGLING_DIAGNOSTIC"
  );

  assert.equal(good.state, "OBSERVED");

  const bad = classifyObservedFormat(
    "a.esch2",

    payload([dangling("a")]),

    payload([dangling("b")])
  );

  assert.equal(bad.state, "REJECTED");
});

test("BA16 问题清单截断不得取得只读资格", () => {
  const truncated = {
    ok: true as const,

    value: {
      ok: false,

      summary: { error: 2 },

      problems: [schema()],
    },
  };

  const result = classifyObservedFormat(
    "a.esch2",

    truncated,

    payload([])
  );

  assert.equal(result.state, "UNMEASURED");

  const explicit = classifyObservedFormat(
    "a.esch2",

    {
      ok: true,

      value: {
        ok: false,

        summary: { error: 1 },

        problems: [schema()],

        truncated: true,
      },
    },

    payload([])
  );

  assert.equal(explicit.state, "UNMEASURED");
});

test("BA17 只读叠层保留连续介质厚度", () => {
  const raw = tiedStackup();

  const before = structuredClone(raw);

  assert.equal(
    inspectStackup(raw).valid,

    false
  );

  const result = inspectObservedStackup(raw);

  assert.equal(result.valid, true);

  assert.equal(result.copperLayers, 4);

  assert.deepEqual(
    result.tiedZIndices,

    [1004]
  );

  assert.deepEqual(
    result.conductorZMil,

    {
      "1": 0.5,
      "15": 11.5,
      "16": 30.5,
      "2": 41.5,
    }
  );

  assert.equal(
    result.fabricationStackupCertified,

    false
  );

  assert.deepEqual(raw, before);
});

test("BA18 叠层并列歧义拒绝", () => {
  const triple = tiedStackup();

  triple.layers[3]!.zIndex = 1004;

  assert.equal(
    inspectObservedStackup(triple).valid,

    false
  );

  const reverse = tiedStackup();

  const first = reverse.layers[4]!;

  reverse.layers[4] = reverse.layers[5]!;

  reverse.layers[5] = first;

  assert.equal(
    inspectObservedStackup(reverse).valid,

    false
  );

  const wrong = tiedStackup();

  wrong.totalThickness += 0.02;

  assert.equal(
    inspectObservedStackup(wrong).valid,

    false
  );
});

test("BA19 manifest 空白兼容不接受词法变化", () => {
  const bytes = (v: string) =>
    Buffer.from(v);

  assert(
    manifestWhitespaceOnly(
      bytes('{"a":"x y","b":1}'),

      bytes('{\n "a": "x y", "b": 1\n}\n')
    )
  );

  for (const changed of [
    '{"a":"xy","b":1}',

    '{"a":"x y","b":1.0}',

    '{"b":1,"a":"x y"}',

    '{"a":"x y","b":2}',
  ]) {
    assert.equal(
      manifestWhitespaceOnly(
        bytes('{"a":"x y","b":1}'),

        bytes(changed)
      ),

      false
    );
  }
});

test("BA20 ECFG 只能插入 META 同值 ticket", () => {
  const profile = probeProfile(
    Buffer.from(JSON.stringify(manifest()))
  );

  const before =
    '{"type":"DOCHEAD"}||' +
    '{"docType":"SCH","uuid":"s"}|\n' +

    '{"type":"META","id":"META","ticket":27}||' +
    '{"board":"b"}|';

  const after = before.replace(
    '{"type":"DOCHEAD"}',

    '{"type":"DOCHEAD","ticket":27}'
  );

  const check = (value: string) =>
    proveEcfgBackfill(
      "sch/Main/Main.ecfg",

      Buffer.from(before),

      Buffer.from(value),

      profile
    );

  assert(check(after));

  assert.equal(
    check(
      after.replace(
        '"ticket":27',

        '"ticket":28'
      )
    ),

    null
  );

  assert.equal(
    check(
      after.replace(
        '"board":"b"',

        '"board":"x"'
      )
    ),

    null
  );
});

test("BA21 单次读取副本自动缩进不污染工作树", async (t) => {
  const s = sandbox(t);

  s.streams();

  const initial =
    scanTree(s.source);

  const editor = mockEditor(
    t,

    {
      rewriteManifest: true,

      schCount: 2,
    }
  );

  const result = await engineeringService.audit({
    project: s.file,

    out: s.output,

    llm: "off",
  });

  assert.equal(result.status, "BLOCKED");

  assert.equal(editor.opens, 1);
  assert.equal(editor.closeCalls, 1);

  assert.equal(
    (result.scratch as Data).disposition,

    "MANIFEST_WHITESPACE_ONLY"
  );

  const root = result.workspaceRoot as string;

  assert(
    basename(
      dirname(editor.openPaths[0]!)
    ).startsWith("read-")
  );

  assert.deepEqual(
    scanTree(join(root, "working")),

    initial
  );

  assert.deepEqual(
    scanTree(join(root, "original", "project")),

    initial
  );

  assert.deepEqual(
    scanTree(s.source),

    initial
  );

  assert(!existsSync(join(root, "candidate")));

  assert(!existsSync(join(root, "result")));

  assert.equal(result.originalChangedBytes, 0);
});

test("BA22 只读副本额外文件触发完整性失败", async (t) => {
  const s = sandbox(t);

  s.streams();

  const initial = scanTree(s.source);

  const editor = mockEditor(
    t,

    { forbiddenChange: true }
  );

  const result = await engineeringService.audit({
    project: s.file,

    out: s.output,
  });

  assert.equal(
    result.status,

    "EXECUTION_FAILED"
  );

  assert.equal(
    result.workspaceState,

    "QUARANTINED"
  );

  assert.equal(editor.opens, 1);
  assert.equal(editor.closeCalls, 1);

  assert.deepEqual(
    scanTree(s.source),

    initial
  );

  assert.equal(result.applied, false);
});

test("BA23 编辑器运行故障不能被吞成 L0", async (t) => {
  const s = sandbox(t);

  s.streams();

  const editor = mockEditor(
    t,

    { failRead: true }
  );

  const result = await engineeringService.audit({
    project: s.file,

    out: s.output,
  });

  assert.equal(
    result.status,

    "EXECUTION_FAILED"
  );

  assert.equal(result.support, undefined);

  assert.equal(editor.closeCalls, 1);

  const life =
    result.lifecycle as Data[];

  assert.equal(
    life[0]!.status,

    "CALLBACK_FAILED_CLOSED"
  );

  assert.equal(
    life[0]!.closeConfirmed,

    true
  );
});

test("BA24 关闭未确认保持隔离", async (t) => {
  const s = sandbox(t);

  s.streams();

  mockEditor(t, {
    failClose: true,
  });

  const result = await engineeringService.audit({
    project: s.file,

    out: s.output,
  });

  assert.equal(
    result.status,

    "SESSION_UNCONFIRMED"
  );

  assert.equal(
    result.workspaceState,

    "QUARANTINED"
  );

  assert.equal(result.applied, false);

  assert.deepEqual(result.sessions, []);
});

test("BA25 兼容单板零原生错误保持 L1 PARTIAL", async (t) => {
  const s = sandbox(t);

  s.streams();

  const editor = mockEditor(t);

  const result = await engineeringService.audit({
    project: s.file,

    out: s.output,

    llm: "off",
  });

  assert.equal(
    result.status,

    "PARTIAL_SUPPORT"
  );

  assert.equal(
    (result.support as Data).level,

    "L1"
  );

  assert.equal(
    result.readClass,

    "SCHEMA_ONLY"
  );

  assert.equal(editor.opens, 1);

  assert.equal(
    result.autoMutationAllowed,

    false
  );

  assert.equal(result.modelCalls, 0);

  assert.equal(
    nativeZero(
      result.native as Parameters<
        typeof nativeZero
      >[0]
    ),

    false
  );
});

test("BA26 严格格式但模型不完整为 L2", async (t) => {
  const s = sandbox(t);

  s.streams();

  const editor = mockEditor(
    t,

    {
      strict: true,

      schCount: 4,

      pcbCount: 4,

      ratlines: 2,

      rewriteManifest: true,
    }
  );

  const result = await engineeringService.verify({
    project: s.file,

    out: s.output,
  });

  assert.equal(result.status, "BLOCKED");

  assert.equal(
    (result.support as Data).level,

    "L2"
  );

  const reasons =
    (result.support as {
      blockedReasons: string[];
    }).blockedReasons;

  for (const reason of [
    "UNKNOWN_OR_UNVERIFIED_COMPONENT",

    "COPPER_MODEL_INCOMPLETE",

    "NATIVE_BASELINE_NOT_CLEAN",
  ]) {
    assert(reasons.includes(reason));
  }

  assert.equal(editor.opens, 1);

  assert.equal(
    result.transactionStarted,

    false
  );
});

test("BA27 超域 apply 优先拒绝而非 STALE_PLAN", async (t) => {
  const s = sandbox(t);

  s.streams();

  const editor = mockEditor(
    t,

    { pcbCount: 1 }
  );

  const flags = parseProductArgs([
    "repair",

    "--project",
    s.file,

    "--out",
    s.output,

    "--apply",

    "--plan-sha256",
    HASH,
  ]);

  const result =
    await dispatchProduct(flags);

  assert.equal(
    result.status,

    "UNSUPPORTED_DOMAIN"
  );

  assert.equal(
    result.denialStage,

    "SUPPORT_DOMAIN"
  );

  assert.equal(result.exitCode, 5);

  assert.equal(result.applyRequested, true);
  assert.equal(result.applied, false);

  assert.equal(
    result.authorizedToWrite,

    false
  );

  assert.equal(result.transactionStarted, false);

  assert.equal(editor.opens, 1);
  assert.equal(editor.closeCalls, 1);
});

test("BA28 超域 migrate 缺 envelope 先拒绝支持域", async (t) => {
  const s = sandbox(t);

  s.streams();

  const editor = mockEditor(
    t,

    {
      strict: true,

      schCount: 4,
      pcbCount: 4,
      ratlines: 2,
    }
  );

  const result = await engineeringService.migrate({
    project: s.file,

    out: s.output,

    batch: 100,

    outOfStock: [],

    dryRun: true,
  });

  assert.equal(
    result.status,

    "UNSUPPORTED_DOMAIN"
  );

  assert.equal(
    result.denialStage,

    "SUPPORT_DOMAIN"
  );

  assert.equal(editor.opens, 1);

  assert.equal(result.plan, null);
  assert.equal(result.migration, null);
});

test("BA29 SCH-only PCB 始终是 null", async (t) => {
  const s = sandbox(t);

  const m = manifest();

  m.profile.pcbs = {} as typeof m.profile.pcbs;

  writeFileSync(
    s.file,

    JSON.stringify(m)
  );

  writeFileSync(
    s.sch,

    head("SCH_PAGE", "p") + "\n"
  );

  const editor = mockEditor(
    t,

    {
      schOnly: true,

      schCount: 9,
    }
  );

  const result = await engineeringService.audit({
    project: s.file,

    out: s.output,

    llm: "off",
  });

  assert.equal(result.status, "BLOCKED");

  const native = result.native as {
    pcbDrc: {
      state: string;
      value: number | null;
    };

    ratlines: {
      state: string;
      value: number | null;
    };
  };

  assert.equal(
    native.pcbDrc.state,

    "UNMEASURED"
  );

  assert.equal(native.pcbDrc.value, null);

  assert.equal(
    native.ratlines.state,

    "UNMEASURED"
  );

  assert.equal(native.ratlines.value, null);

  assert.equal(editor.invokes, 3);

  assert.equal(
    (result.observed as Data).traceCount,

    null
  );
});

test("BA30 多文档不足以掩盖独立正数", (t) => {
  const input = observedInput(t);

  const evidence = newEvidence();

  assert(input.live);

  input.live.profile.pcbs.push({
    uuid: "y",

    board: null,
  });

  evidence.pcbs.push({
    uuid: "x",

    drcState: "MEASURED",

    drcCount: 7,

    ratlineState: "MEASURED",

    ratlineCount: 0,
  });

  const result = nativeObservation(
    input,

    evidence
  );

  assert.equal(
    result.native.pcbDrc.state,

    "UNMEASURED"
  );

  assert.equal(
    result.native.pcbDrc.value,

    null
  );

  assert.equal(
    result.positiveFinding,

    true
  );

  assert.equal(
    result.perDocument.pcb.length,

    2
  );
});

test("BA31 缺器件模型不得声称连接已证明", async () => {
  const catalog = await loadProductCatalog();

  const sch = {
    ref: "R1",

    componentType: "part",
    primitiveId: "sch-a",
    uniqueId: "u",

    component: {
      uuid: "c",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      name: "unknown",
    },

    symbol: {
      uuid: "s",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      name: "unknown",
    },

    footprint: {
      uuid: "f",
      libraryUuid: SYSTEM_LIBRARY_UUID,
      name: "unknown",
    },

    lcsc: "C123",

    mpn: "R",

    mirror: false,
    addIntoPcb: true,

    pins: [],
  } as unknown as ObservedSchPart;

  const pcb = {
    ref: "R1",

    component: {
      libraryUuid: "project",
    },

    lcsc: "C123",

    mpn: "R",

    locked: false,
  } as unknown as ObservedPcbPart;

  const exported = {
    ref: "R1",

    pins: [],
  } as unknown as ExportedPart;

  const binding = inspectBinding(
    sch,

    pcb,

    exported,

    new Map(),

    undefined,

    "project"
  );

  assert(catalog.devices.size > 0);

  assert.equal(binding.identityPassed, false);

  assert.equal(
    binding.connectivityPassed,

    false
  );
});

test("BA32 修改拒绝优先级覆盖 L0 至 L3", () => {
  for (const level of [
    "L0",
    "L1",
    "L2",
    "L3",
  ] as const) {
    for (const action of [
      "repair",
      "migrate",
    ] as const) {
      const result = mutationPreflightStatus({
        level,
        action,

        autoMutationAllowed: false,

        envelopeSupplied: false,

        eligibleForEnvelope: false,

        migrationProblem: false,

        requestedPlanSha256: HASH,

        issuedPlanSha256: "b".repeat(64),

        operationCount: 1,
        selectionCount: 1,
      });

      assert.equal(
        result.status,

        "UNSUPPORTED_DOMAIN"
      );

      assert.equal(
        result.denialStage,

        "SUPPORT_DOMAIN"
      );
    }
  }
});

test("BA33 支持域内缺 envelope 保留追问", () => {
  const result = mutationPreflightStatus({
    action: "migrate",

    level: "L3",

    autoMutationAllowed: false,

    envelopeSupplied: false,

    eligibleForEnvelope: true,

    migrationProblem: false,

    operationCount: 0,
    selectionCount: 0,
  });

  assert.equal(
    result.status,

    "NEEDS_CLARIFICATION"
  );

  assert.equal(
    result.denialStage,

    "LOAD_ENVELOPE"
  );
});

test("BA34 合法 L4 继续校验计划指纹", () => {
  const base = {
    action: "repair" as const,

    level: "L4" as const,

    autoMutationAllowed: true,

    envelopeSupplied: false,

    eligibleForEnvelope: false,

    migrationProblem: false,

    issuedPlanSha256: HASH,

    operationCount: 1,

    selectionCount: 1,
  };

  assert.equal(
    mutationPreflightStatus({
      ...base,

      requestedPlanSha256:
        "b".repeat(64),
    }).status,

    "STALE_PLAN"
  );

  assert.equal(
    mutationPreflightStatus({
      ...base,

      requestedPlanSha256: HASH,
    }).status,

    "DRY_RUN"
  );
});

test("BA35 完整评估也必须检查逐文档正数", () => {
  const zero = {
    state: "MEASURED" as const,

    value: 0,

    reason: null,
  };

  const evaluation = {
    format: {
      passed: true,
    },

    raw: {
      native: {
        schDrc: zero,
        pcbDrc: zero,
        ratlines: zero,

        complete: true,
        passed: true,

        strictPcbPassed: true,

        schWarningsIncluded: true,
      },

      perDocument: {
        sch: [],

        pcb: [{
          uuid: "x",

          drc: {
            state: "MEASURED",

            value: 1,

            reason: null,
          },

          ratlines: zero,
        }],
      },

      documentErrors: [],
      allDocumentsMatched: true,
    },

    analysis: {
      findings: [],

      decoupling: [],

      railWidthFindings: [],
    },
  } as unknown as ProductEvaluation;

  assert.equal(
    statusForInspection(
      evaluation,

      "L4"
    ),

    "BLOCKED"
  );
});

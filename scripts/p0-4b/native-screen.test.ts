import assert from "node:assert/strict";
import test from "node:test";

import {
  runInNewContext,
} from "node:vm";

import {
  parseProbeRecord,
  probeProfile,
  scanProbeStream,
  compareInventory,
  samplePages,

  type ProbeProfile,
} from "./native-input.ts";

import {
  allowedEditorCommand,
  allowedGitRead,
} from "./native-fence.ts";

import {
  verifySessionLedger,
  verifyNativeInventory,

  formatBusinessEvidence,

  checkedPcbResult,
  checkedSchResult,

  classifyScreening,
} from "./native-screen.ts";

import {
  SCH_PAGE_JS,
  SCH_DRC_JS,
  PCB_DRC_JS,
  READ_ONLY_BODIES,
} from "./native-documents.ts";

import type {
  SessionLifecycleRecord,
  SessionReceipt,
} from "../../apps/project-workspace/src/index.ts";

function profile(n = 1): ProbeProfile {
  return {
    name: "external",

    boards: ["b"],

    schematics: [
      { uuid: "s", board: "b" },
    ],

    sheets: Array.from(
      { length: n },

      (_, i) => ({
        uuid: `page-${String(i).padStart(3, "0")}`,
        schematicUuid: "s",
      })
    ),

    pcbs: [
      { uuid: "pcb", board: "b" },
    ],

    provenancePairCount: 0,
    displayLabelSpecialCount: 0,
  };
}

function manifest() {
  return {
    name: "external",
    format: "folder",

    profile: {
      boards: {
        b: { uuid: "b" },
      },

      schematics: {
        s: {
          uuid: "s",
          board: "b",
          source: "",
        },
      },

      sheets: {
        p: {
          uuid: "p",
          schematic_uuid: "s",
          name: "5V/3.3V",
          title: "Power ",
        },
      },

      pcbs: {
        pcb: {
          uuid: "pcb",
          board: "",
        },
      },
    },
  };
}

function bytes(value: unknown) {
  return Buffer.from(JSON.stringify(value));
}

function head(id: string) {
  return (
    '{"type":"DOCHEAD"}||' +
    JSON.stringify({
      docType: "SCH_PAGE",
      uuid: id,
    })
  );
}

function closed() {
  const life: SessionLifecycleRecord = {
    sequence: 1,
    sessionId: "session-a",

    requestedProject: true,
    originVerified: true,
    pathVerified: true,

    callbackEntered: true,
    callbackSucceeded: true,

    closeConfirmed: true,
    status: "CLOSED",
    errorCode: null,

    startedAtIso: "2026-12-15T00:00:00Z",
    finishedAtIso: "2026-12-15T00:00:01Z",

    durationMs: 1000,
  };

  const receipt: SessionReceipt = {
    sessionId: "session-a",

    headless: true,
    origin: "cli",

    pathVerified: true,
    closed: true,
  };

  return { life, receipt };
}

test("P04B-N01 final deletion without terminal pipe", () => {
  const record = parseProbeRecord(
    '{"type":"LINE","ticket":18406,"id":"a"}||'
  );

  assert.equal(record.deleted, true);
  assert.equal(record.terminated, false);
});

test("P04B-N02 intermediate deletion", () => {
  const record = parseProbeRecord(
    '{"type":"LINE","id":"a"}|||'
  );

  assert.equal(record.deleted, true);
  assert.equal(record.terminated, true);
});

test("P04B-N03 CRLF and embedded pipe", () => {
  const stream = scanProbeStream(
    Buffer.from(
      head("p") +
      '|\r\n{"type":"ATTR","id":"i"}||' +
      '{"value":"abc|def||ghi"}|' +
      '\r\n{"type":"LINE","id":"a"}||'
    )
  );

  assert(stream.readable);

  assert.equal(
    stream.newlineCountsThroughScan.crlf,
    2
  );

  assert.equal(stream.records, 3);

  assert.equal(
    stream.finalDeletionWithoutTerminator,
    true
  );
});

test("P04B-N04 outer quoted double pipe", () => {
  const record = parseProbeRecord(
    '{"type":"ATTR","id":"a||b"}||{"value":"v"}|'
  );

  assert.equal(record.deleted, false);
});

test("P04B-N05 malformed JSON remains invalid", () => {
  const stream = scanProbeStream(
    Buffer.from(
      head("p") +
      '|\n{"type":"ATTR"}||{"value":}'
    )
  );

  assert.equal(stream.readable, false);

  assert.equal(
    stream.firstFailure?.line,
    2
  );

  assert.match(
    stream.firstFailure!.lineSha256,
    /^[a-f0-9]{64}$/
  );
});

test("P04B-N06 DOCHEAD deletion rejected", () => {
  assert.throws(
    () => parseProbeRecord(
      '{"type":"DOCHEAD"}||'
    ),
    /DOCHEAD_DELETION/
  );
});

test("P04B-N07 display labels and detached PCB", () => {
  const p = probeProfile(
    bytes(manifest())
  );

  assert.equal(
    p.displayLabelSpecialCount,
    2
  );

  assert.equal(p.pcbs[0]!.board, null);
});

test("P04B-N08 UUID provenance metadata", () => {
  const m = manifest();

  m.profile.schematics.s.source =
    "06e6a3e451d13d9c|" +
    "82685207dc154f8789ae5bfb722d7b1d";

  assert.equal(
    probeProfile(bytes(m)).provenancePairCount,
    1
  );
});

test("P04B-N09 external source path rejected", () => {
  for (const source of [
    "../other/project.eprj3",
    "https://example.invalid/file",
    "file:///external",
    "abc|def",
  ]) {
    const m = manifest();

    m.profile.schematics.s.source = source;

    assert.throws(
      () => probeProfile(bytes(m)),
      /EXTERNAL_DOCUMENT_SOURCE_UNSUPPORTED/
    );
  }
});

test("P04B-N10 missing streams cannot open", () => {
  const result = compareInventory(
    profile(3),
    []
  );

  assert.equal(result.missingCount, 4);

  assert.equal(
    result.structurallyEligible,
    false
  );
});

test("P04B-N11 duplicate file identity rejected", () => {
  const p = profile();

  const sch = {
    path: "sch/a.esch2",
    readable: true,

    documentHeads: [{
      docType: "SCH_PAGE",
      uuid: "page-000",
    }],
  };

  const inventory = compareInventory(p, [
    sch,

    {
      ...sch,
      path: "sch/b.esch2",
    },

    {
      path: "pcb/a.epcb2",
      readable: true,

      documentHeads: [{
        docType: "PCB",
        uuid: "pcb",
      }],
    },
  ]);

  assert.equal(inventory.duplicateCount, 1);

  assert(!inventory.structurallyEligible);
});

test("P04B-N12 simulation heads separately disclosed", () => {
  const inventory = compareInventory(
    profile(),

    [
      {
        path: "sch/a.esch2",
        readable: true,

        documentHeads: [{
          docType: "SCH_PAGE",
          uuid: "page-000",
        }],
      },

      {
        path: "sch/simulation.esch2",
        readable: true,

        documentHeads: [{
          docType: "SIMULATION",
          uuid: "simulation-1",
        }],
      },

      {
        path: "pcb/a.epcb2",
        readable: true,

        documentHeads: [{
          docType: "PCB",
          uuid: "pcb",
        }],
      },
    ]
  );

  assert.equal(inventory.otherHeads.length, 1);

  assert.equal(
    inventory.structurallyEligible,
    true
  );
});

test("P04B-N13 36 pages sample exactly three", () => {
  const group = samplePages(profile(36))[0]!;

  assert.deepEqual(
    group.sampled,

    [
      "page-000",
      "page-017",
      "page-035",
    ]
  );

  assert.equal(group.omitted.length, 33);
});

test("P04B-N14 eight pages fully enumerated", () => {
  const group = samplePages(profile(8))[0]!;

  assert.equal(group.sampled.length, 8);
  assert.equal(group.omitted.length, 0);
});

test("P04B-N15 exact close receipt required", () => {
  const { life, receipt } = closed();

  verifySessionLedger(
    "session-a",
    [life],
    [receipt]
  );

  assert.throws(
    () => verifySessionLedger(
      "session-a",
      [{ ...life, closeConfirmed: false }],
      [receipt]
    ),
    /UNCONFIRMED/
  );
});

test("P04B-N16 swapped session receipt rejected", () => {
  const { life, receipt } = closed();

  assert.throws(
    () => verifySessionLedger(
      "session-a",
      [life],
      [{ ...receipt, sessionId: "session-b" }]
    ),
    /ID_MISMATCH/
  );
});

test("P04B-N17 session reuse rejected", () => {
  const { life, receipt } = closed();

  const seen = new Set<string>();

  verifySessionLedger(
    "session-a",
    [life],
    [receipt],
    seen
  );

  assert.throws(
    () => verifySessionLedger(
      "session-a",
      [life],
      [receipt],
      seen
    ),
    /SESSION_ID_REUSED/
  );
});

test("P04B-N18 unopened case requires empty ledger", () => {
  const { life } = closed();

  verifySessionLedger(null, [], []);

  assert.throws(
    () => verifySessionLedger(
      null,
      [life],
      []
    ),
    /UNEXPECTED_SESSION/
  );
});

test("P04B-N19 outer success cannot mask format error", () => {
  const result = formatBusinessEvidence(
    "a.esch2",

    {
      ok: true,

      value: {
        ok: false,
        summary: { error: 1 },

        problems: [{
          severity: "error",
          code: "SCHEMA_REQUIRED",
          docType: "SCH_PAGE",
          type: "ATTR",
          field: "parentId",
        }],
      },
    },

    {
      ok: true,

      value: {
        ok: true,
        summary: { error: 0 },
      },
    }
  );

  assert.equal(result.state, "FAILED");
});

test("P04B-N20 exact native style exception retained", () => {
  const result = formatBusinessEvidence(
    "a.esch2",

    {
      ok: true,

      value: {
        ok: false,
        summary: { error: 1 },

        problems: [{
          severity: "error",
          code: "SCHEMA_REQUIRED",
          docType: "SCH_PAGE",
          type: "ATTR",
          field: "fontSize",
        }],
      },
    },

    {
      ok: true,

      value: {
        ok: true,
        summary: { error: 0 },
      },
    }
  );

  assert.equal(result.state, "PASSED");

  assert.equal(
    result.classification.mode,
    "native_style_compat"
  );
});

test("P04B-N21 unavailable validator is unmeasured", () => {
  const result = formatBusinessEvidence(
    "a.epcb2",

    {
      ok: false,

      error: {
        code: "NOT_READY",
        message: "unavailable",
      },
    }
  );

  assert.equal(
    result.state,
    "UNMEASURED"
  );
});

test("P04B-N22 PCB zero needs consistent evidence", () => {
  const result = checkedPcbResult({
    state: "failed",
    totalCount: 0,
    failedItems: 0,
    strict: true,
    ratlines: 0,
    passed: false,
    violationArrayLength: 0,
  });

  assert.equal(result.drcCount, null);
  assert.equal(result.drcState, "FAILED");
});

test("P04B-N23 ratline missing never becomes zero", () => {
  const result = checkedPcbResult({
    state: "passed",
    totalCount: 0,
    failedItems: 0,
    strict: true,
    passed: true,
    violationArrayLength: 0,
  });

  assert.equal(result.ratlineCount, null);
  assert.equal(result.nativeConsistent, false);
});

test("P04B-N24 SCH warning count retained", () => {
  const result = checkedSchResult({
    drcCount: 3,
    fatalError: 0,
    errorCount: 1,
    warn: 2,
    unknown: 0,
  });

  assert.equal(result.drcCount, 3);
  assert.equal(result.warn, 2);

  assert.throws(
    () => checkedSchResult({
      drcCount: 0,
      fatalError: 0,
      errorCount: 0,
      warn: 1,
      unknown: 0,
    }),

    /COUNT_INCONSISTENT/
  );
});

test("P04B-N25 SCH-only inventory supported", () => {
  const p = profile();

  p.pcbs = [];

  const inventory = verifyNativeInventory(
    p,

    {
      projectUuid: "project",

      nameMatched: true,
      stable: true,
      exactDocumentSet: true,

      boardCount: 1,
      schematicCount: 1,
      sheetCount: 1,
      pcbCount: 0,

      pages: [{
        uuid: "page-000",
        schematicUuid: "s",
      }],

      pcbs: [],
    }
  );

  assert(inventory.projectIdentityVerified);
  assert(inventory.countsMatched);
});

test("P04B-N26 wrong page parent rejected", () => {
  const result = verifyNativeInventory(
    profile(),

    {
      projectUuid: "project",

      nameMatched: true,
      stable: true,
      exactDocumentSet: true,

      boardCount: 1,
      schematicCount: 1,
      sheetCount: 1,
      pcbCount: 1,

      pages: [{
        uuid: "page-000",
        schematicUuid: "wrong-parent",
      }],

      pcbs: [{
        uuid: "pcb",
        parentProjectMatched: true,
      }],
    }
  );

  assert.equal(
    result.projectIdentityVerified,
    false
  );
});

test("P04B-N27 forbidden editor commands", () => {
  assert(!allowedEditorCommand(["stop"]));

  assert(!allowedEditorCommand([
    "open",
    "--path",
    "sample.eprj3",
    "--headless",
    "false",
  ]));

  assert(!allowedEditorCommand([
    "session",
    "close",
    "--session",
    "a",
    "--destroy",
    "false",
  ]));

  assert(allowedEditorCommand([
    "mode",
    "query",
  ]));

  assert(allowedEditorCommand([
    "open",
    "--path",
    "sample.eprj3",
    "--headless",
    "true",
  ]));
});

test("P04B-N28 local Git only", () => {
  assert(allowedGitRead([
    "--no-replace-objects",
    "-C",
    "repo",
    "rev-parse",
    "HEAD",
  ]));

  assert(!allowedGitRead([
    "--no-replace-objects",
    "-C",
    "repo",
    "fetch",
  ]));

  assert(!allowedGitRead([
    "--no-replace-objects",
    "-C",
    "repo",
    "config",
    "--local",
    "user.name",
    "changed",
  ]));
});

test("P04B-N29 EDA bodies contain no mutation calls", () => {
  for (const body of Object.values(
    READ_ONLY_BODIES
  )) {
    assert.doesNotMatch(
      body,

      /\.(?:createBoard|createProject|save|modify|delete|startAutoRouting|importChanges|setState_[A-Za-z0-9_]+)\s*\(/
    );

    assert.doesNotMatch(
      body,
      /getAllPinsByPrimitiveId|getConnectedPrimitives|getNetlistFile/
    );
  }
});

test("P04B-N30 schematic DRC executed once per schematic", async () => {
  const p = profile(36);

  let componentCalls = 0;
  let drcCalls = 0;

  const eda = {
    dmt_Project: {
      async getCurrentProjectInfo() {
        return { uuid: "project" };
      },
    },

    dmt_EditorControl: {
      async openDocument(uuid: string) {
        return uuid;
      },

      async waitForDocumentReady() {
        return true;
      },
    },

    sch_PrimitiveComponent: {
      async getAll() {
        componentCalls++;

        return [{
          getState_Designator: () => "R1",
          getState_ComponentType: () => "part",
          getState_SupplierId: () => "C23186",
        }];
      },
    },

    sch_Drc: {
      async check(
        strict: boolean,
        ui: boolean,
        verbose: boolean
      ) {
        assert.equal(strict, true);
        assert.equal(ui, false);
        assert.equal(verbose, true);

        drcCalls++;

        return [
          {
            type: "warn",
            rule: "TEST_WARNING",
          },
        ];
      },
    },
  };

  async function invoke(
    code: string,
    args: Record<string, unknown>
  ) {
    return await runInNewContext(
      `(async () => {${code}})()`,

      {
        eda,
        __CLI__: { args },
      }
    );
  }

  for (const group of samplePages(p)) {
    for (const uuid of group.sampled) {
      const result = await invoke(
        SCH_PAGE_JS,

        {
          projectUuid: "project",
          schematicUuid: group.schematicUuid,
          uuid,

          catalogIds: ["C23186"],
        }
      );

      assert.equal(result.componentCount, 1);
      assert.equal(result.catalogSkuMatchCount, 1);
    }

    const result = await invoke(
      SCH_DRC_JS,

      {
        projectUuid: "project",
        schematicUuid: group.schematicUuid,
        uuid: group.sampled.at(-1),
      }
    );

    assert.equal(result.scope, "SCHEMATIC");
    assert.equal(result.result.drcCount, 1);
    assert.equal(result.result.warn, 1);
  }

  assert.equal(componentCalls, 3);
  assert.equal(drcCalls, 1);
});

test("P04B-N31 real PCB helper returns compact evidence", async () => {
  const eda = {
    dmt_Project: {
      async getCurrentProjectInfo() {
        return { uuid: "project" };
      },
    },

    dmt_EditorControl: {
      async openDocument() {
        return "tab";
      },

      async waitForDocumentReady() {
        return true;
      },
    },

    sys_Timer: {
      setTimeoutTimer(
        _id: string,
        _ms: number,
        resolve: () => void
      ) {
        resolve();
      },
    },

    pcb_Drc: {
      async checkDetailed() {
        return {
          state: "passed",
          totalCount: 0,
          failedItems: 0,
          violations: [],
        };
      },

      async check() {
        return true;
      },
    },

    pcb_Document: {
      async getRatlines() {
        return {
          items: [],
          hasMore: false,
          total: 0,
        };
      },
    },
  };

  const response = await runInNewContext(
    `(async () => {${PCB_DRC_JS}})()`,

    {
      eda,

      __CLI__: {
        args: {
          projectUuid: "project",
          uuid: "pcb",
        },
      },
    }
  );

  assert.equal(response.error, null);

  const evidence = checkedPcbResult(
    response.result
  );

  assert.equal(evidence.drcCount, 0);
  assert.equal(evidence.ratlineCount, 0);

  assert.equal(
    evidence.nativeConsistent,
    true
  );

  assert.equal(
    evidence.singleObservationOnly,
    true
  );

  assert.equal(
    "violations" in response.result,
    false
  );
});

test("P04B-N32 missing native inventory never passes", () => {
  const result = classifyScreening(
    {
      inventory: null,

      schematicPages: [],
      schematicChecks: [],
      pcbs: [],

      invocations: [],
      limitations: [],
    },

    profile()
  );

  assert.equal(
    result.measurementsCompleteForProbeScope,
    false
  );

  assert.equal(
    result.wholeBoardPassEstablished,
    false
  );

  assert.equal(
    result.autoMutationAllowed,
    false
  );
});

import assert from "node:assert/strict";
import test from "node:test";

import {
  cohortManifest,

  inspectValidationPayload,

  readOnlyFormatDecision,

  manifestWhitespaceOnly,

  classifyReadDifference,

  TREE_PINS,
} from "./supplement-policy.ts";

import {
  allowedEditorCommand,
} from "./native-fence.ts";

import {
  scanProbeStream,
} from "./native-input.ts";

import type {
  TreeDifference,
} from "../../apps/project-workspace/src/tree.ts";

function bytes(s: string): Buffer {
  return Buffer.from(s, "utf8");
}

function problem(
  code: string,
  id = "atom"
) {
  return {
    severity: "error",
    code,
    docType: "SCH_PAGE",
    type: "ATTR",
    field: "parentId",
    id,
  };
}

function result(
  problems: ReturnType<typeof problem>[],

  reported = problems.length
) {
  return {
    ok: true as const,

    value: {
      ok: reported === 0,

      summary: {
        error: reported,
      },

      problems,
    },
  };
}

function difference(): TreeDifference {
  return {
    identical: false,

    beforeSha256: "a".repeat(64),
    afterSha256: "b".repeat(64),

    added: [],
    removed: [],
    modified: ["sample.eprj3"],

    changedBytes: null,
  };
}

test("P04B-R01 fixed candidate cohort", () => {
  const cohort = cohortManifest();

  assert.equal(cohort.rows.length, 15);

  assert.equal(
    cohort.rows.filter(
      (r) => r.role === "PRIMARY"
    ).length,
    12
  );

  assert.equal(
    cohort.rows.filter(
      (r) => r.nativeSessionPermittedByRole
    ).length,
    13
  );

  assert.equal(
    new Set(Object.values(TREE_PINS)).size,
    15
  );

  assert.equal(
    cohort.originalQuotaSatisfied,
    false
  );
});

test("P04B-R02 strict clean observed", () => {
  const r = readOnlyFormatDecision(
    result([]),
    result([])
  );

  assert.equal(r.readClass, "STRICT");

  assert.equal(
    r.autoMutationAllowed,
    false
  );
});

test("P04B-R03 schema differences observation only", () => {
  const r = readOnlyFormatDecision(
    result([
      {
        ...problem("SCHEMA_REQUIRED"),
        type: "TEXT",
        field: "strikeout",
      },
    ]),

    result([])
  );

  assert.equal(r.readClass, "SCHEMA_ONLY");

  assert(r.eligibleForIsolatedObservation);

  assert.equal(
    r.autoMutationAllowed,
    false
  );
});

test("P04B-R04 dangling preserved as diagnostic", () => {
  const dangling = problem("REF_DANGLING");

  const r = readOnlyFormatDecision(
    result([
      problem("SCHEMA_REQUIRED"),
      dangling,
    ]),

    result([dangling])
  );

  assert.equal(
    r.readClass,
    "DANGLING_DIAGNOSTIC"
  );

  assert.equal(r.strict.danglingCount, 1);

  assert.equal(
    r.autoMutationAllowed,
    false
  );
});

test("P04B-R05 line group dangling diagnostic", () => {
  const rows = [
    {
      ...problem("LINE_GROUP_DANGLING"),
      type: "LINE",
      field: "lineGroup",
    },
  ];

  const r = readOnlyFormatDecision(
    result(rows),

    result(rows)
  );

  assert.equal(
    r.readClass,
    "DANGLING_DIAGNOSTIC"
  );
});

test("P04B-R06 truncated 6253 errors rejected", () => {
  const rows = Array.from(
    { length: 5000 },

    (_, i) => problem(
      "REF_DANGLING",
      String(i)
    )
  );

  const v = inspectValidationPayload(
    result(rows, 6253)
  );

  assert.equal(v.reportedErrors, 6253);
  assert.equal(v.returnedErrors, 5000);
  assert.equal(v.complete, false);
});

test("P04B-R07 lenient truncation rejected", () => {
  const r = readOnlyFormatDecision(
    result([problem("REF_DANGLING")]),

    result([], 1)
  );

  assert.equal(r.readClass, "REJECTED");
});

test("P04B-R08 malformed stream rejected", () => {
  const p = problem("DATA_NOT_JSON");

  const r = readOnlyFormatDecision(
    result([p]),
    result([p])
  );

  assert.equal(r.readClass, "REJECTED");

  assert(
    r.reasons.includes(
      "UNAPPROVED_FORMAT_ERROR"
    )
  );
});

test("P04B-R09 changed dangling identity rejected", () => {
  const r = readOnlyFormatDecision(
    result([
      problem("REF_DANGLING", "first"),
    ]),

    result([
      problem("REF_DANGLING", "second"),
    ])
  );

  assert.equal(r.readClass, "REJECTED");

  assert(
    r.reasons.includes(
      "DANGLING_REFERENCE_SET_MISMATCH"
    )
  );
});

test("P04B-R10 outer CLI error rejected", () => {
  const r = readOnlyFormatDecision(
    {
      ok: false,

      error: {
        code: "NOT_READY",
        message: "Unavailable",
      },
    },

    result([])
  );

  assert.equal(r.readClass, "REJECTED");
});

test("P04B-R11 manifest indentation allowed", () => {
  const original = {
    name: "Power ",
    profile: {
      board: "abc",
    },
  };

  assert(
    manifestWhitespaceOnly(
      bytes(JSON.stringify(original, null, 1)),

      bytes(JSON.stringify(original, null, 2))
    )
  );
});

test("P04B-R12 whitespace inside strings preserved", () => {
  assert.equal(
    manifestWhitespaceOnly(
      bytes('{"name":"Power "}'),

      bytes('{"name":"Power"}')
    ),
    false
  );
});

test("P04B-R13 escaped quoted values preserved", () => {
  const text = JSON.stringify({
    value: 'a " \\ | b',
  });

  const expanded = JSON.stringify(
    JSON.parse(text),
    null,
    2
  );

  assert(
    manifestWhitespaceOnly(
      bytes(text),

      bytes(expanded)
    )
  );
});

test("P04B-R14 unsafe integer change rejected", () => {
  const a = '{"v":9007199254740992}';
  const b = '{"v":9007199254740993}';

  assert.deepEqual(
    JSON.parse(a),
    JSON.parse(b)
  );

  assert.equal(
    manifestWhitespaceOnly(
      bytes(a),
      bytes(b)
    ),
    false
  );
});

test("P04B-R15 duplicate key removal rejected", () => {
  const a = '{"a":1,"a":2}';
  const b = '{"a":2}';

  assert.equal(
    manifestWhitespaceOnly(
      bytes(a),
      bytes(b)
    ),
    false
  );
});

test("P04B-R16 reordered keys rejected", () => {
  assert.equal(
    manifestWhitespaceOnly(
      bytes('{"a":1,"b":2}'),

      bytes('{"b":2,"a":1}')
    ),
    false
  );
});

test("P04B-R17 invalid manifest rejected", () => {
  assert.throws(
    () => manifestWhitespaceOnly(
      bytes('{"a":1}'),

      bytes('{"a":}')
    )
  );
});

test("P04B-R18 manifest-only tree difference accepted", () => {
  const result = classifyReadDifference(
    difference(),

    "sample.eprj3",

    () => [
      bytes('{"a":1}'),

      bytes('{ "a": 1 }'),
    ]
  );

  assert.equal(
    result,

    "MANIFEST_WHITESPACE_ONLY"
  );
});

test("P04B-R19 any stream mutation rejected", () => {
  for (const path of [
    "sch/P1.esch2",
    "pcb/PCB1.epcb2",
    "panel/Panel1.epan2",
    "readme.md",
  ]) {
    const result = classifyReadDifference(
      {
        ...difference(),

        modified: [path],
      },

      "sample.eprj3",

      () => {
        throw new Error(
          "MANIFEST_COMPARISON_NOT_EXPECTED"
        );
      }
    );

    assert.equal(result, "FORBIDDEN_CHANGE");
  }
});

test("P04B-R20 additional file rejected", () => {
  const result = classifyReadDifference(
    {
      ...difference(),

      added: ["new-file.json"],
    },

    "sample.eprj3",

    () => [
      bytes("{}"),
      bytes("{}"),
    ]
  );

  assert.equal(result, "FORBIDDEN_CHANGE");
});

test("P04B-R21 native validation argument bounds", () => {
  assert(
    allowedEditorCommand([
      "format",
      "validate",
      "--file",
      "pcb/a.epcb2",
      "--max-problems",
      "10000",
      "--lenient",
      "true",
    ])
  );

  assert(
    !allowedEditorCommand([
      "format",
      "validate",
      "--file",
      "pcb/a.epcb2",
      "--max-problems",
      "999999999",
      "--lenient",
      "true",
    ])
  );
});

test("P04B-R22 concatenated V3 records rejected", () => {
  const header =
    '{"type":"DOCHEAD"}||' +
    '{"docType":"SCH_PAGE","uuid":"p"}|';

  const record =
    '{"type":"ATTR","id":"x"}||' +
    '{"value":1}' +
    '{"type":"PART","id":"y"}||' +
    '{"value":2}|';

  const r = scanProbeStream(
    bytes(header + "\n" + record)
  );

  assert.equal(r.readable, false);

  assert.equal(
    r.firstFailure?.line,
    2
  );

  assert.equal(
    r.firstFailure?.code,
    "SYNTAX_ERROR"
  );
});

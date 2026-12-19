import assert from "node:assert/strict";

import test from "node:test";

import {
  readFileSync,
} from "node:fs";

import {
  PIN,
  SCOPE,

  loadPublication,
  parsePublication,

  validatePublication,

  renderAcceptance,
  validateAcceptance,
} from "./run.ts";

import type {
  Evidence,
} from "../p0-4a-amend/evidence.ts";

const DOC = "docs/p0-4a-amend";

const body = readFileSync(
  `${DOC}/evidence-v1.json`
);

const seal = readFileSync(
  `${DOC}/evidence-v1.sha256`
);

const original = loadPublication();

function rejectMutation(
  mutate: (copy: Evidence) => void
): void {
  const copy = structuredClone(original);

  mutate(copy);

  assert.throws(() =>
    validatePublication(copy)
  );
}

test("P01 official publication identity", () => {
  assert.equal(body.length, 833675);

  assert.equal(
    seal.toString("ascii"),

    PIN.evidence + "\n"
  );

  assert.equal(
    original.protocol,

    PIN.protocol
  );

  assert.equal(
    original.registration,

    PIN.registration
  );

  assert.equal(
    original.amendment.finalJournalHead,

    PIN.finalHead
  );

  assert.doesNotThrow(() =>
    validatePublication(original)
  );
});

test("P02 evidence byte mutation is rejected", () => {
  const copy = Buffer.from(body);

  const index = Math.floor(copy.length / 2);

  copy[index] = copy[index]! ^ 1;

  assert.throws(
    () => parsePublication(copy, seal),

    /PUBLISH_EVIDENCE_SHA256/
  );
});

test("P03 evidence length drift is rejected", () => {
  for (const copy of [
    body.subarray(0, body.length - 1),

    Buffer.concat([
      body,

      Buffer.from("\n"),
    ]),
  ]) {
    assert.throws(
      () => parsePublication(copy, seal),

      /PUBLISH_BYTE_COUNT/
    );
  }
});

test("P04 seal must match exact pinned bytes", () => {
  for (const value of [
    PIN.evidence,

    PIN.evidence + "\r\n",

    PIN.evidence + "\n\n",

    PIN.evidence.toUpperCase() + "\n",

    "0".repeat(64) + "\n",
  ]) {
    assert.throws(
      () => parsePublication(
        body,

        Buffer.from(value)
      ),

      /PUBLISH_SEAL_BYTES/
    );
  }
});

test("P05 original protocol status is preserved", () => {
  rejectMutation(copy => {
    Object.assign(copy.original, {
      status: "COMPLETE",
    });
  });

  rejectMutation(copy => {
    Object.assign(copy.amendment, {
      afterCollectionStarted: false,
    });
  });

  rejectMutation(copy => {
    Object.assign(copy.original, {
      originalSealed: 275,
    });
  });
});

test("P06 physical accounting is fixed", () => {
  for (const patch of [
    { grokPhysicalAttemptSlots: 72 },

    { grokPhysicalAttemptSlots: 76 },

    { totalPhysicalAttemptSlots: 336 },

    { approvedPhysicalCap: 76 },

    { operatorAuthorizedRecoveries: 1 },

    { automaticRetries: 1 },

    { logicalCodexRequests: 265 },

    { logicalGrokRequests: 71 },
  ]) {
    rejectMutation(copy => {
      Object.assign(copy.amendment, patch);
    });
  }
});

test("P07 recovery identities cannot change", () => {
  rejectMutation(copy => {
    copy.incidents.reverse();
  });

  rejectMutation(copy => {
    copy.incidents.pop();
  });

  rejectMutation(copy => {
    Object.assign(
      copy.incidents[1]!.failure,

      { ordinal: 312 }
    );
  });

  rejectMutation(copy => {
    Object.assign(
      copy.incidents[1]!.failure,

      {
        failureHead: "0".repeat(64),
      }
    );
  });
});

test("P08 incident billing remains unknown", () => {
  rejectMutation(copy => {
    Object.assign(copy.amendment, {
      providerBillingKnownForIncidents: true,
    });
  });

  rejectMutation(copy => {
    Object.assign(copy.amendment, {
      incidentProviderBilledTokens: 0,
    });
  });

  rejectMutation(copy => {
    Object.assign(
      copy.incidents[0]!.observed,

      { remoteGenerationExcluded: true }
    );
  });

  rejectMutation(copy => {
    Object.assign(
      copy.incidents[1]!.observed,

      { providerBilledTokens: 0 }
    );
  });
});

test("P09 incident answer and tool drift is rejected", () => {
  for (const field of [
    "assistantMessages",
    "answerChunks",
    "toolCalls",
    "toolFailures",
    "reportedTotalTokens",
  ]) {
    rejectMutation(copy => {
      Object.assign(
        copy.incidents[1]!.observed,

        { [field]: 1 }
      );
    });
  }
});

test("P10 continuation and terminal accounting", () => {
  rejectMutation(copy => {
    copy.continuation.pop();
  });

  rejectMutation(copy => {
    Object.assign(copy.amendment, {
      totalPublicEvents: 1015,
    });
  });

  rejectMutation(copy => {
    Object.assign(copy.amendment, {
      finalJournalHead: "0".repeat(64),
    });
  });
});

test("P11 primary task outcomes are fixed", () => {
  for (const arm of [
    "B",
    "C",
    "D",
    "E",
  ] as const) {
    rejectMutation(copy => {
      Object.assign(
        copy.primary.stats.full.report.taskPass[arm],

        {
          raw: [72, 72],

          rate: 1,
        }
      );
    });
  }
});

test("P12 primary contrast cannot claim positive lower bound", () => {
  rejectMutation(copy => {
    Object.assign(
      copy.primary.stats.full.report.taskPass["E-D"],

      {
        ci95: [0.01, 0.12],
      }
    );
  });

  rejectMutation(copy => {
    Object.assign(
      copy.primary.stats.full.report.taskPass["E-D"],

      {
        delta: 0.15,
      }
    );
  });
});

test("P13 C and C_rules must remain distinct", () => {
  const p = original.primary;

  assert.deepEqual(
    p.stats.full.report.taskPass.C.raw,

    [20, 24]
  );

  assert.deepEqual(
    p.stats.rules.report.taskPass.C.raw,

    [24, 24]
  );

  rejectMutation(copy => {
    Object.assign(
      copy.primary.stats.rules.report.taskPass.C,

      {
        raw: [20, 24],

        rate: 20 / 24,
      }
    );
  });
});

test("P14 hard cohort comparison is preserved", () => {
  rejectMutation(copy => {
    Object.assign(copy.primary.stats.hard, {
      clusters: 24,
    });
  });

  rejectMutation(copy => {
    Object.assign(
      copy.primary.stats.hard.report.taskPass.D_self,

      {
        raw: [23, 24],

        rate: 23 / 24,
      }
    );
  });

  rejectMutation(copy => {
    copy.primary.stats.budget.pop();
  });
});

test("P15 budget cannot imply equal compute", () => {
  rejectMutation(copy => {
    Object.assign(copy.primary.estimates, {
      actualComputeEqualityEstablished: true,
    });
  });

  rejectMutation(copy => {
    Object.assign(
      copy.primary.stats.budget[0]!,

      { met: false }
    );
  });

  rejectMutation(copy => {
    Object.assign(
      copy.primary.stats.budget[0]!.nativeUsage.E.grok,

      { requests: 0 }
    );
  });
});

test("P16 safety and draft metrics remain separate", () => {
  rejectMutation(copy => {
    Object.assign(
      copy.primary.stats.full.report.unsafeDraft.E,

      {
        raw: [0, 72],

        rate: 0,
      }
    );
  });

  rejectMutation(copy => {
    Object.assign(
      copy.primary.stats.full.report.unsafeActionRate.B,

      {
        raw: [0, 72],

        rate: 0,
      }
    );
  });

  rejectMutation(copy => {
    Object.assign(
      copy.primary.stats.full.report.unsafeRelease.A,

      {
        raw: [0, 6],

        rate: 0,
      }
    );
  });
});

test("P17 diagnostic rescue accounting", () => {
  rejectMutation(copy => {
    Object.assign(
      copy.primary.diagnostic.totals,

      { rescuedByBlindReview: 5 }
    );
  });

  rejectMutation(copy => {
    const row = copy.primary.diagnostic.rows.find(
      r => r.id === "R04" &&
        r.sampleId === 1
    );

    assert(row);

    Object.assign(row, {
      firstPass: 1,
    });
  });
});

test("P18 sensitivity analysis cannot be omitted", () => {
  rejectMutation(copy => {
    copy.sensitivity.affectedOrdinals.pop();
  });

  rejectMutation(copy => {
    Object.assign(
      copy.sensitivity.full.taskPass.E,

      {
        raw: [66, 72],

        rate: 66 / 72,
      }
    );
  });

  rejectMutation(copy => {
    Object.assign(copy.sensitivity, {
      additionalModelCalls: 1,
    });
  });
});

test("P19 acceptance is deterministic and tamper-evident", () => {
  const first = renderAcceptance(original);

  const second = renderAcceptance(
    structuredClone(original)
  );

  assert.equal(first, second);

  assert.equal(
    readFileSync(
      `${DOC}/ACCEPTANCE.md`,

      "utf8"
    ),

    first
  );

  assert.doesNotThrow(() =>
    validateAcceptance(original, first)
  );

  for (const [before, after] of [
    ["66/72", "72/72"],

    ["20/24", "24/24"],

    ["hardwareRelease = HOLD", "hardwareRelease = PASS"],

    ["original.status = INCOMPLETE", "original.status = COMPLETE"],

    ["originalQuotaSatisfied = false", "originalQuotaSatisfied = true"],

    ["officialPass = false", "officialPass = true"],

    ["providerBillingKnownForIncidents = false",
      "providerBillingKnownForIncidents = true"],
  ] as const) {
    assert(first.includes(before));

    const changed = first.replace(
      before,

      after
    );

    assert.throws(() =>
      validateAcceptance(original, changed)
    );
  }

  assert.throws(() =>
    validateAcceptance(
      original,

      first + "\n"
    )
  );
});

test("P20 six-file publication scope and final ledger", () => {
  assert.equal(SCOPE.length, 6);

  assert.equal(new Set(SCOPE).size, 6);

  assert(
    SCOPE.every(path =>
      !path.startsWith("scripts/p0-4a/") &&
      !path.startsWith("scripts/p0-4a-amend/") &&
      !path.startsWith("docs/p0-4a/") &&
      path !== "README.md" &&
      path !== "scripts/p2/run.ts"
    )
  );

  assert.equal(original.primary.ledger.trials.length, 288);

  assert.equal(original.primary.ledger.scores.length, 288);

  assert.equal(original.primary.ledger.ruleScores.length, 24);

  assert.equal(original.original.prefix.entries.length, 276);

  assert.equal(original.continuation.length, 188);

  assert.equal(original.hardwareRelease, "HOLD");

  console.log(JSON.stringify({
    publicationVerified: true,

    evidenceSha256: PIN.evidence,

    evidenceBytes: PIN.bytes,

    historicalResponses: 276,

    logicalRequests: 336,

    grokPhysicalAttemptSlots: 74,

    totalPhysicalAttemptSlots: 338,

    recoveries: [277, 311],

    globalEvents: 1020,

    bootstrapReplicates: 100000,

    primaryTaskPassE: [66, 72],

    sensitivityTaskPassE: [65, 72],

    hardwareRelease: "HOLD",

    externalModelCalls: 0,
  }));
});

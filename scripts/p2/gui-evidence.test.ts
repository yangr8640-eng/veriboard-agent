import {
  d2Readme,
  renderD3Readme,
  renderS1Readme,
  verifyReadmeText,
  verifyS1ReadmeText,
} from "../p0-4a-report/readme.ts";

import assert from "node:assert/strict";

import {
  test,
} from "node:test";

import {
  GUI_PIN,
  GUI_MANUAL_ITEMS,
  SCREENSHOTS,
  loadGuiReceipts,
  validateGuiPair,
  validatePublicBytes,
  verifyGuiArchiveAndMother,
  verifyGuiDocument,
  verifyGuiEvidence,
} from "./gui-evidence.ts";

type Data = Record<string, any>;

function pair(): {
  first: Data;
  resume: Data;
} {
  return structuredClone(
    loadGuiReceipts()
  );
}

function rejectResume(
  change: (value: Data) => void
): void {
  const { first, resume } = pair();

  change(resume);

  assert.throws(
    () => validateGuiPair(first, resume)
  );
}

function rejectFirst(
  change: (value: Data) => void
): void {
  const { first, resume } = pair();

  change(first);

  assert.throws(
    () => validateGuiPair(first, resume)
  );
}

test("J01 exact original receipts and archive", () => {
  const { first, resume } = pair();

  validateGuiPair(first, resume);

  verifyGuiArchiveAndMother();

  assert.equal(
    first.runId,
    GUI_PIN.firstRunId
  );

  assert.equal(
    resume.runId,
    GUI_PIN.resumeRunId
  );

  for (const [record, digest] of [
    [first, GUI_PIN.firstSha256],
    [resume, GUI_PIN.resumeSha256],
  ] as const) {
    const bytes = Buffer.from(
      JSON.stringify(record, null, 2) + "\n"
    );

    assert.doesNotThrow(() =>
      validatePublicBytes(bytes, digest)
    );

    const modified = Buffer.from(bytes);

    modified[12] = modified[12]! ^ 1;

    assert.throws(
      () => validatePublicBytes(
        modified,
        digest
      ),
      /GUI_RECEIPT_SHA256/
    );
  }
});

test("J02 original failure cannot become success", () => {
  rejectFirst(record => {
    record.machineVerified = true;
  });

  rejectFirst(record => {
    record.errors = [];
  });

  rejectFirst(record => {
    record.discoveredGuiProjects = 1;
  });

  rejectFirst(record => {
    record.externalModelCalls = 0;
  });

  rejectFirst(record => {
    record.manualObservations
      .G01_IMPORT_IDENTITY = "OBSERVED";
  });
});

test("J03 resume parent identity and chronology", () => {
  rejectResume(record => {
    record.originalAttempt.runId =
      record.runId;
  });

  rejectResume(record => {
    record.originalAttempt
      .originalEvidencePreserved = false;
  });

  rejectResume(record => {
    record.originalAttempt
      .originalEvidenceDigests
      .summarySha256 = "0".repeat(64);
  });

  rejectResume(record => {
    record.startedAt =
      "2026-12-19T10:00:00.000Z";
  });

  rejectResume(record => {
    record.finishedAt =
      record.startedAt;
  });
});

test("J04 native path discovery remains negative", () => {
  for (const field of [
    "realGuiDiscoveryPositiveObserved",
    "hostExposesUserSessionPath",
    "automaticProjectPathDiscovery",
    "physicalWindowBindingProven",
  ]) {
    rejectResume(record => {
      record[field] = true;
    });
  }

  rejectResume(record => {
    record.hostPathCandidateCount = 1;
  });

  rejectResume(record => {
    record.connectionMode = "HOST_PATH";
  });
});

test("J05 assisted binding requires actual consent", () => {
  for (const field of [
    "activeUserWindowObserved",
    "sameOriginalSessionObserved",
    "titleAssistedSelectionObserved",
    "operatorConfirmedDiskProject",
    "targetGuiSessionAlive",
    "userSessionsUnchanged",
  ]) {
    rejectResume(record => {
      record[field] = false;
    });
  }
});

test("J06 manual evidence cannot be invented or omitted", () => {
  for (const item of GUI_MANUAL_ITEMS) {
    rejectResume(record => {
      record.manualObservations[item] =
        "UNMEASURED";
    });
  }

  rejectResume(record => {
    delete record.manualObservations
      .G02_EXTERNAL_INTERACTION_OFF;
  });

  rejectResume(record => {
    record.manualObservations.EXTRA =
      "OBSERVED";
  });

  rejectResume(record => {
    record.manualEvidenceKind =
      "AUTOMATED_GUI";
  });

  rejectResume(record => {
    record.manualComplete = false;
  });
});

test("J07 screenshot review is a successor decision", () => {
  const evidence = verifyGuiEvidence();

  assert.equal(
    evidence.screenshotReview
      .managerDialogScreenshotAvailable,
    false
  );

  assert.equal(
    evidence.screenshotReview
      .screenshotFilesPublic,
    false
  );

  assert.equal(SCREENSHOTS.length, 4);

  assert.equal(
    new Set(
      SCREENSHOTS.map(item => item.sha256)
    ).size,
    4
  );

  rejectResume(record => {
    record.screenshotReview =
      "PASSED";
  });

  rejectResume(record => {
    record.publicGuiClaims
      .guiImportVerified = true;
  });

  rejectResume(record => {
    record.publicGuiClaims
      .promotionAuthorized = true;
  });
});

test("J08 checkpoint order and tree identities", () => {
  rejectResume(record => {
    record.checkpoints.pop();
  });

  rejectResume(record => {
    record.checkpoints.reverse();
  });

  rejectResume(record => {
    record.checkpoints[2]
      .desktopIdentical = false;
  });

  rejectResume(record => {
    record.checkpoints[3]
      .motherTreeSha256 =
        "1".repeat(64);
  });

  rejectResume(record => {
    record.desktopChangedBytes = 1;
  });

  rejectResume(record => {
    record.originalChangedBytes = null;
  });
});

test("J09 actual Studio local audit is mandatory", () => {
  for (const [key, value] of [
    ["authenticated", false],
    ["realAuditExecuted", false],
    ["deniedRequests", 14],
    ["status", "BLOCKED"],
    ["support", "L3"],
    ["originalChangedBytes", 1],
    ["modelParticipation", "SINGLE"],
    ["originalTreeSha256", "0".repeat(64)],
  ] as const) {
    rejectResume(record => {
      record.studio[key] = value;
    });
  }

  rejectResume(record => {
    record.studio = null;
  });
});

test("J10 explicit zero model counters required", () => {
  for (const key of [
    "modelCalls",
    "externalModelCalls",
  ]) {
    for (const value of [
      1,
      null,
      "0",
      false,
    ]) {
      rejectResume(record => {
        record[key] = value;
      });

      rejectResume(record => {
        record.studio[key] = value;
      });
    }

    rejectResume(record => {
      delete record[key];
    });

    rejectResume(record => {
      delete record.studio[key];
    });
  }
});

test("J11 owned session closure and permanent limits", () => {
  for (const field of [
    "openedHeadlessSessions",
    "confirmedClosedSessions",
  ]) {
    rejectResume(record => {
      record[field] = 0;
    });

    rejectResume(record => {
      record[field] = 2;
    });
  }

  rejectResume(record => {
    record.studioWorkspaceOwnershipVerified =
      false;
  });

  for (const field of [
    "directStudioPushSupported",
    "userSessionInvocationPerformed",
    "userSessionAutomationAllowed",
  ]) {
    rejectResume(record => {
      record[field] = true;
    });
  }

  rejectResume(record => {
    record.hardwareRelease = "PASS";
  });

  rejectResume(record => {
    record.historicalBoundaryPreserved = false;
  });
});

test("J12 public disclosure and documentation agree", () => {
  const evidence = verifyGuiEvidence();

  verifyGuiDocument();

  assert.equal(
    evidence.guiImportVerified,
    true
  );

  assert.equal(
    evidence.headerMenuInteractionVerified,
    true
  );

  assert.equal(
    evidence.realGuiDiscoveryPositiveObserved,
    false
  );

  assert.equal(
    evidence.titleAssistedSelectionObserved,
    true
  );

  assert.equal(
    evidence.physicalWindowBindingProven,
    false
  );

  assert.equal(
    evidence.firstAttemptPassed,
    false
  );

  assert.equal(
    evidence.externalModelCalls,
    0
  );

  assert.equal(
    evidence.hardwareRelease,
    "HOLD"
  );

  const historical = renderD3Readme(
    d2Readme()
  );

  const current = renderS1Readme();

  assert.doesNotThrow(
    () => verifyReadmeText(historical)
  );

  assert.doesNotThrow(
    () => verifyS1ReadmeText(current)
  );

  assert.throws(
    () => verifyReadmeText(current)
  );

  assert.throws(
    () => verifyS1ReadmeText(historical)
  );

  for (const [before, after] of [
    [
      "guiImportVerified=true",
      "guiImportVerified=false",
    ],
    [
      "headerMenuInteractionVerified=true",
      "headerMenuInteractionVerified=false",
    ],
    [
      "realGuiDiscoveryPositiveObserved=false",
      "realGuiDiscoveryPositiveObserved=true",
    ],
    [
      "physicalWindowBindingProven=false",
      "physicalWindowBindingProven=true",
    ],
    [
      "automaticProjectPathDiscovery=false",
      "automaticProjectPathDiscovery=true",
    ],
    [
      "hostExposesUserSessionPath=false",
      "hostExposesUserSessionPath=true",
    ],
    [
      "userSessionInvocationPerformed=false",
      "userSessionInvocationPerformed=true",
    ],
    [
      "userSessionAutomationAllowed=false",
      "userSessionAutomationAllowed=true",
    ],
    [
      "directStudioPushSupported=false",
      "directStudioPushSupported=true",
    ],
    [
      "66/72 (91.67%)",
      "72/72 (100.00%)",
    ],
    [
      "20/24 (83.33%)",
      "24/24 (100.00%)",
    ],
    [
      "[−1.39, +11.11] pp",
      "[+1.39, +11.11] pp",
    ],
    [
      'hardwareRelease="HOLD"',
      'hardwareRelease="PASS"',
    ],
  ] as const) {
    assert(
      current.includes(before),
      "GUI_README_TEST_SOURCE_REQUIRED"
    );

    assert.throws(
      () => verifyS1ReadmeText(
        current.replace(before, after)
      )
    );
  }

  assert.throws(
    () => verifyS1ReadmeText(
      current +
        "\nrealGuiDiscoveryPositiveObserved=true\n"
    )
  );

  assert.throws(
    () => verifyS1ReadmeText(
      current +
        "\n" +
        '<a id="sec-companion"></a>\n'
    )
  );
});

import assert from "node:assert/strict";

import {
  closeSync,
  fsyncSync,
  mkdtempSync,
  openSync,
  writeFileSync,
} from "node:fs";

import { join } from "node:path";

import { fileURLToPath } from "node:url";

import {
  checkedDirectory,
  checkedRegular,
  assertDisjoint,
  assertWritableLocation,
  createWorkspace,
  scanTree,
  samePath,
  within,
  writePrivate,
  ScopedLcedaAdapter,

  type ProjectWorkspace,
  type SessionScope,
  type SessionLifecycleRecord,
  type SessionReceipt,
} from "../../apps/project-workspace/src/index.ts";

import {
  classifyStrictFormatPayload,
  isFormatValidatePassed,

  type LcedaEnvelope,
} from "../../packages/jlc-adapter/src/index.ts";

import {
  loadProductCatalog,
} from "../../apps/engineering-service/src/catalog.ts";

import {
  inspectProbeStackup,
  matchBoardCount,
} from "./probe-compat.ts";

import {
  verifyFrozenBoundary,
} from "../p0-2/run.ts";

import {
  CANDIDATES,
  screen,
  type Candidate,
} from "./screen.ts";

import {
  inspectProbeInput,
  safeDiagnostic,
  samplePages,
  type ProbeProfile,
} from "./native-input.ts";

import {
  READ_ONLY_BODIES,
} from "./native-documents.ts";

type Data = Record<string, unknown>;

type ProbeInput =
  ReturnType<typeof inspectProbeInput>;

type OfflineRecord =
  ReturnType<typeof screen>;

type ProbeBody =
  keyof typeof READ_ONLY_BODIES;

const CACHE = fileURLToPath(
  new URL(
    "../../.cache/p0-4b/",
    import.meta.url
  )
);

const EDITOR_VERSION =
  /(?:^|[^0-9.])4\.1\.128\.eafc08c8(?:$|[^A-Za-z0-9_.-])/;

const TIMEOUTS: Record<ProbeBody, number> = {
  inventory: 100_000,
  page: 90_000,
  schematicDrc: 180_000,
  pcbInventory: 180_000,
  pcbDrc: 240_000,
};

const MAX_CASE_MS = 20 * 60 * 1000;

function object(value: unknown): Data {
  assert(
    value !== null &&
      typeof value === "object" &&
      !Array.isArray(value),
    "NATIVE_OBJECT_INVALID"
  );

  return value as Data;
}

function count(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function nullableCount(value: unknown): number | null {
  return count(value) ? value : null;
}

function stringsEqual(
  a: readonly string[],
  b: readonly string[]
): boolean {
  return (
    a.length === b.length &&
    new Set(a).size === a.length &&
    new Set(b).size === b.length &&
    JSON.stringify([...a].sort()) ===
      JSON.stringify([...b].sort())
  );
}

export function verifySessionLedger(
  expectedSid: string | null,
  lifecycle: readonly SessionLifecycleRecord[],
  receipts: readonly SessionReceipt[],
  seen: Set<string> = new Set<string>()
): void {
  if (expectedSid === null) {
    assert.equal(
      lifecycle.length,
      0,
      "UNEXPECTED_SESSION_LIFECYCLE"
    );

    assert.equal(
      receipts.length,
      0,
      "UNEXPECTED_SESSION_RECEIPT"
    );

    return;
  }

  assert.equal(
    lifecycle.length,
    1,
    "SESSION_LIFECYCLE_COUNT_MISMATCH"
  );

  assert.equal(
    receipts.length,
    1,
    "SESSION_RECEIPT_COUNT_MISMATCH"
  );

  const life = lifecycle[0]!;
  const receipt = receipts[0]!;

  assert(
    expectedSid.length > 0 &&
      life.sessionId === expectedSid &&
      receipt.sessionId === expectedSid,

    "SESSION_LEDGER_ID_MISMATCH"
  );

  assert(
    !seen.has(expectedSid),
    "SESSION_ID_REUSED"
  );

  assert(
    life.requestedProject === true &&
      life.originVerified === true &&
      life.pathVerified === true &&
      life.callbackEntered === true &&
      life.closeConfirmed === true &&

      (
        (
          life.status === "CLOSED" &&
          life.callbackSucceeded === true
        ) ||
        (
          life.status === "CALLBACK_FAILED_CLOSED" &&
          life.callbackSucceeded === false
        )
      ) &&

      receipt.headless === true &&
      receipt.origin === "cli" &&
      receipt.closed === true &&
      receipt.pathVerified === true,

    "SESSION_CLOSE_OR_OWNERSHIP_UNCONFIRMED"
  );

  seen.add(expectedSid);
}

export function formatBusinessEvidence(
  file: string,
  strict: LcedaEnvelope<unknown>,
  lenient?: LcedaEnvelope<unknown>
) {
  function summarize(
    result: LcedaEnvelope<unknown> | undefined
  ) {
    if (!result) return null;

    if (!result.ok) {
      return {
        state: "UNMEASURED" as const,
        errors: null,
        code: /^[A-Z0-9_]{1,100}$/.test(
          String(result.error?.code)
        )
          ? String(result.error.code)
          : "FORMAT_CLI_FAILURE",
        categories: [],
      };
    }

    const payload = result.value;

    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload)
    ) {
      return {
        state: "UNMEASURED" as const,
        errors: null,
        code: "FORMAT_PAYLOAD_INVALID",
        categories: [],
      };
    }

    const p = payload as {
      ok?: unknown;
      summary?: { error?: unknown };
      problems?: unknown;
    };

    const errors = p.summary?.error;

    const valid =
      count(errors) &&
      (
        (p.ok === true && errors === 0) ||
        (p.ok === false && errors > 0)
      );

    const categories = new Map<string, number>();

    if (Array.isArray(p.problems)) {
      for (const entry of p.problems) {
        if (
          !entry ||
          typeof entry !== "object" ||
          Array.isArray(entry)
        ) continue;

        const problem = entry as Data;

        if (problem.severity !== "error") continue;

        const key = [
          problem.code,
          problem.docType,
          problem.type,
          problem.field,
        ].map(
          (v) =>
            typeof v === "string" &&
            /^[A-Za-z0-9_.-]{1,100}$/.test(v)
              ? v
              : "OTHER"
        ).join(":");

        categories.set(
          key,
          (categories.get(key) ?? 0) + 1
        );
      }
    }

    return {
      state: !valid
        ? "UNMEASURED" as const
        : errors === 0
          ? "PASSED" as const
          : "FAILED" as const,

      errors: valid ? errors : null,

      code: valid
        ? null
        : "FORMAT_SUMMARY_INCONSISTENT",

      categories: [...categories.entries()]
        .sort(
          (a, b) =>
            b[1] - a[1] ||
            (a[0] < b[0] ? -1 :
              a[0] > b[0] ? 1 : 0)
        )
        .slice(0, 20),
    };
  }

  const strictEvidence = summarize(strict);
  const lenientEvidence = summarize(lenient);

  const classification =
    classifyStrictFormatPayload(
      file,
      strict,
      lenient
    );

  let state: "PASSED" | "FAILED" | "UNMEASURED";

  if (strictEvidence?.state === "UNMEASURED") {
    state = "UNMEASURED";
  } else if (classification.passed) {
    state = "PASSED";
  } else if (
    strictEvidence?.state === "FAILED" &&
    lenientEvidence?.state === "UNMEASURED"
  ) {
    state = "UNMEASURED";
  } else {
    state = "FAILED";
  }

  return {
    state,
    classification,
    strict: strictEvidence,
    lenient: lenientEvidence,
  };
}

export function checkedPcbResult(value: unknown) {
  const p = object(value);

  const drc = p.totalCount;
  const rats = p.ratlines;

  const valid =
    count(drc) &&
    count(rats) &&
    count(p.violationArrayLength) &&

    p.violationArrayLength <= drc &&
    p.failedItems === 0 &&

    typeof p.strict === "boolean" &&
    typeof p.passed === "boolean" &&

    (
      (
        drc === 0 &&
        p.state === "passed" &&
        p.strict === true &&
        p.violationArrayLength === 0
      ) ||
      (
        drc > 0 &&
        p.state === "failed" &&
        p.passed === false
      )
    ) &&

    p.passed === (
      drc === 0 &&
      rats === 0 &&
      p.state === "passed" &&
      p.strict === true
    );

  return {
    drcState: valid
      ? "MEASURED" as const
      : "FAILED" as const,

    drcCount: valid ? drc : null,

    ratlineState: count(rats)
      ? "MEASURED" as const
      : "FAILED" as const,

    ratlineCount: count(rats)
      ? rats
      : null,

    nativeConsistent: valid,

    singleObservationOnly: true,

    strict: typeof p.strict === "boolean"
      ? p.strict
      : null,
  };
}

export function checkedSchResult(
  value: unknown
) {
  const p = object(value);

  const total = p.drcCount;

  const values = [
    p.fatalError,
    p.errorCount,
    p.warn,
    p.unknown,
  ];

  assert(
    count(total) &&
      values.every(count) &&
      values.reduce<number>(
        (sum, n) => sum + Number(n),
        0
      ) === total,

    "SCH_DRC_COUNT_INCONSISTENT"
  );

  return {
    state: "MEASURED" as const,

    drcCount: total,

    fatalError: p.fatalError,
    errorCount: p.errorCount,
    warn: p.warn,
    unknown: p.unknown,

    topRules: Array.isArray(p.topRules)
      ? p.topRules.slice(0, 20)
      : [],
  };
}

function componentEvidence(value: unknown) {
  if (!value) return null;

  const p = object(value);

  const total = p.componentCount;
  const present = p.lcscPresentCount;
  const valid = p.admissibleLcscCount;
  const matched = p.catalogSkuMatchCount;

  assert(
    count(total) &&
      count(present) &&
      count(valid) &&
      count(matched) &&

      matched <= valid &&
      valid <= present &&
      present <= total,

    "COMPONENT_COUNT_INCONSISTENT"
  );

  return {
    componentCount: total,
    lcscPresentCount: present,
    admissibleLcscCount: valid,
    catalogSkuMatchCount: matched,

    missingDesignatorCount:
      nullableCount(p.missingDesignatorCount),

    supplierGetterMissingCount:
      nullableCount(p.supplierGetterMissingCount),

    distinctLcscCount:
      nullableCount(p.distinctLcscCount),

    catalogCheckScope:
      "SKU_STRING_MATCH_ONLY",

    physicalBindingVerified: false,
  };
}

export function verifyNativeInventory(
  profile: ProbeProfile,
  value: unknown
) {
  const p = object(value);

  assert(
    typeof p.projectUuid === "string" &&
      p.projectUuid.trim().length > 0,

    "NATIVE_PROJECT_UUID_MISSING"
  );

  assert(
    Array.isArray(p.pages) &&
      Array.isArray(p.pcbs),

    "NATIVE_DOCUMENT_LIST_INVALID"
  );

  const pages = p.pages.map(object);
  const pcbs = p.pcbs.map(object);

  const schIds = pages.map(
    (v) => String(v.uuid)
  );

  const pcbIds = pcbs.map(
    (v) => String(v.uuid)
  );

  const pagesMatched =
    stringsEqual(
      schIds,
      profile.sheets.map((v) => v.uuid)
    ) &&
    pages.every(
      (v) =>
        profile.sheets.some(
          (expected) =>
            v.uuid === expected.uuid &&
            v.schematicUuid ===
              expected.schematicUuid
        )
    );

  const pcbsMatched =
    stringsEqual(
      pcbIds,
      profile.pcbs.map((v) => v.uuid)
    ) &&
    pcbs.every(
      (v) => v.parentProjectMatched === true
    );

  const boardReconciliation = matchBoardCount(
    profile,
    p.boardCount
  );

  const countsMatched =
    boardReconciliation.matched &&
    p.schematicCount === profile.schematics.length &&
    p.sheetCount === profile.sheets.length &&
    p.pcbCount === profile.pcbs.length;

  const projectIdentityVerified =
    p.stable === true &&
    p.exactDocumentSet === true &&
    p.nameMatched === true &&
    pagesMatched &&
    pcbsMatched;

  return {
    projectUuid: p.projectUuid,

    boardCount: nullableCount(p.boardCount),
    schematicCount: nullableCount(p.schematicCount),
    sheetCount: nullableCount(p.sheetCount),
    pcbCount: nullableCount(p.pcbCount),

    nameMatched: p.nameMatched === true,
    stable: p.stable === true,

    exactDocumentSet:
      p.exactDocumentSet === true,

    pagesMatched,
    pcbsMatched,
    countsMatched,
    boardReconciliation,
    projectIdentityVerified,

    observedPages: pages,
    observedPcbs: pcbs,

    attempts: nullableCount(p.attempts),
  };
}

export function allowSession(
  id: string,
  input: ProbeInput,
  formats: readonly {
    path: string;
    state: string;
  }[]
) {
  const reasons: string[] = [];

  if (id === "D01") {
    reasons.push("KNOWN_INCOMPLETE_NEGATIVE_CONTROL");
  }

  if (!input.inventory.structurallyEligible) {
    reasons.push("PRIMARY_STREAM_INVENTORY_UNPROVEN");
  }

  if (
    !stringsEqual(
      input.streams.map((s) => s.path),
      formats.map((f) => f.path)
    ) ||
    formats.length === 0
  ) {
    reasons.push("FORMAT_EVIDENCE_INCOMPLETE");
  }

  if (formats.some((f) => f.state === "FAILED")) {
    reasons.push("NATIVE_FORMAT_FAILED");
  }

  if (formats.some((f) => f.state !== "PASSED")) {
    reasons.push("NATIVE_FORMAT_NOT_ESTABLISHED");
  }

  if (
    input.profile.schematics.length > 8 ||
    input.profile.pcbs.length > 8 ||
    input.streams.length > 96
  ) {
    reasons.push("SCREENING_RESOURCE_LIMIT");
  }

  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

function remaining(
  deadline: number,
  limit: number
): number {
  const ms = Math.floor(
    deadline - performance.now()
  );

  assert(ms >= 5000, "CASE_TIME_BUDGET_EXHAUSTED");

  return Math.min(ms, limit);
}

async function validateStream(
  adapter: ScopedLcedaAdapter,

  workspace: ProjectWorkspace,

  path: string,

  deadline: number
) {
  const file = checkedRegular(
    join(
      workspace.workingDirectory,
      ...path.split("/")
    )
  );

  assert(
    within(workspace.workingDirectory, file),
    "FORMAT_FILE_OUTSIDE_WORKSPACE"
  );

  const normalized = file.replaceAll("\\", "/");

  const strict = await adapter.execJson<unknown>(
    [
      "format",
      "validate",
      "--file",
      normalized,
      "--max-problems",
      "5000",
    ],
    remaining(deadline, 30_000)
  );

  let lenient:
    | LcedaEnvelope<unknown>
    | undefined;

  if (strict.ok && !isFormatValidatePassed(strict)) {
    lenient = await adapter.execJson<unknown>(
      [
        "format",
        "validate",
        "--file",
        normalized,
        "--lenient",
        "true",
      ],
      remaining(deadline, 30_000)
    );
  }

  return {
    path,
    ...formatBusinessEvidence(
      file,
      strict,
      lenient
    ),
  };
}

interface ProbeEvidence {
  inventory:
    | ReturnType<typeof verifyNativeInventory>
    | null;

  schematicPages: Data[];
  schematicChecks: Data[];
  pcbs: Data[];

  invocations: Array<{
    kind: ProbeBody;
    status: "STARTED" | "RETURNED" | "FAILED";
  }>;

  limitations: string[];
}

function newEvidence(): ProbeEvidence {
  return {
    inventory: null,
    schematicPages: [],
    schematicChecks: [],
    pcbs: [],
    invocations: [],

    limitations: [
      "NO_AUTOMATIC_MUTATION",
      "NO_NETLIST_EXPORT",
      "NO_PIN_PAD_BINDING",
      "CATALOG_MATCH_IS_SKU_ONLY",
      "NO_WHOLE_BOARD_PASS_CLAIM",
      "PCB_SINGLE_OBSERVATION",
    ],
  };
}

async function collect(
  adapter: ScopedLcedaAdapter,
  scope: SessionScope,
  input: ProbeInput,
  catalogIds: string[],
  evidence: ProbeEvidence,
  deadline: number
) {
  async function invoke(
    kind: ProbeBody,
    args: Data
  ): Promise<Data> {
    const event: ProbeEvidence["invocations"][number] = {
      kind,
      status: "STARTED",
    };

    evidence.invocations.push(event);

    try {
      await scope.assertLive();

      const body = READ_ONLY_BODIES[kind];

      assert(
        typeof body === "string" &&
          body.length > 0,
        "UNREGISTERED_PROBE_BODY"
      );

      const outcome = await adapter.invokeCode<unknown>(
        scope.sid,
        body,
        {
          args,
          timeoutMs: remaining(
            deadline,
            TIMEOUTS[kind]
          ),

          maxColdStartRetries: 0,
        }
      );

      if (!outcome.ok) {
        const code =
          /^[A-Z0-9_]{1,80}$/
            .test(outcome.error.code)
            ? outcome.error.code
            : "EDA_INVOKE_FAILED";

        throw new Error(
          code + ":" + outcome.error.message
        );
      }

      const value = object(outcome.value);

      event.status = "RETURNED";

      return value;
    } catch (error) {
      event.status = "FAILED";
      throw error;
    }
  }

  assert(
    input.live !== null,
    "LIVE_PROFILE_NOT_ESTABLISHED"
  );

  const live = input.live;

  const profile = live.profile;

  for (const tombstone of live.tombstones) {
    evidence.limitations.push(
      "SOFT_DELETED_SCH_PAGE:" +
      tombstone.uuid
    );
  }

  const inventory = verifyNativeInventory(
    profile,

    await invoke("inventory", {
      projectName: profile.name,
      pageIds: profile.sheets.map((p) => p.uuid),
      pcbIds: profile.pcbs.map((p) => p.uuid),
    })
  );

  evidence.inventory = inventory;

  if (
    inventory.boardReconciliation.basis ===
      "REFERENCED_COUNT"
  ) {
    evidence.limitations.push(
      "EMPTY_BOARD_OMITTED_BY_NATIVE"
    );
  }

  if (live.boards.orphanBoardUuids.length > 0) {
    evidence.limitations.push(
      "BOARD_IDENTITY_COUNT_ONLY"
    );
  }

  if (!inventory.projectIdentityVerified) {
    evidence.limitations.push(
      "LIVE_DOCUMENT_IDENTITY_UNPROVEN"
    );

    return;
  }

  if (!inventory.countsMatched) {
    evidence.limitations.push(
      "LIVE_HIERARCHY_COUNT_MISMATCH"
    );

    return;
  }

  const common = {
    projectUuid: inventory.projectUuid,
  };

  for (const activeGroup of samplePages(profile)) {
    const manifestSheets = input.profile.sheets
      .filter(
        (p) =>
          p.schematicUuid ===
            activeGroup.schematicUuid
      );

    const tombstones = live.tombstones
      .filter(
        (p) =>
          p.schematicUuid ===
            activeGroup.schematicUuid
      )
      .map((p) => p.uuid)
      .sort();

    const group = {
      ...activeGroup,

      declaredPages: manifestSheets.length,

      activePages: activeGroup.declaredPages,

      tombstonePageUuids: tombstones,
    };

    assert.equal(
      group.declaredPages,

      group.activePages +
        group.tombstonePageUuids.length,

      "SCHEMATIC_POPULATION_INCONSISTENT"
    );
    if (group.sampled.length === 0) {
      evidence.schematicChecks.push({
        ...group,
        scope: "SCHEMATIC",
        state: "UNMEASURED",
        drcCount: null,
        reason: "NO_DECLARED_SCHEMATIC_PAGE",
      });

      continue;
    }

    if (group.omitted.length) {
      evidence.limitations.push(
        "SCHEMATIC_COMPONENTS_SAMPLED:" +
        group.schematicUuid
      );
    }

    for (const uuid of group.sampled) {
      const page = await invoke("page", {
        ...common,
        uuid,
        schematicUuid: group.schematicUuid,
        catalogIds,
      });

      assert(
        page.uuid === uuid &&
          page.schematicUuid === group.schematicUuid,

        "SCH_PAGE_RESPONSE_MISMATCH"
      );

      evidence.schematicPages.push({
        uuid,
        schematicUuid: group.schematicUuid,
        scope: "PAGE",

        ...componentEvidence(page),
      });
    }

    const activePageUuid = group.sampled.at(-1)!;

    const drc = await invoke("schematicDrc", {
      ...common,
      uuid: activePageUuid,
      schematicUuid: group.schematicUuid,
    });

    assert(
      drc.scope === "SCHEMATIC" &&
        drc.schematicUuid === group.schematicUuid &&
        drc.activePageUuid === activePageUuid &&
        drc.strictRequested === true &&
        drc.verboseRequested === true,

      "SCH_DRC_IDENTITY_MISMATCH"
    );

    evidence.schematicChecks.push({
      ...group,
      activePageUuid,
      scope: "SCHEMATIC",

      ...(
        drc.result !== null &&
        drc.error === null

          ? checkedSchResult(drc.result)

          : {
              state: "FAILED",
              drcCount: null,

              reason:
                typeof drc.error === "string"
                  ? drc.error
                  : "SCH_DRC_UNAVAILABLE",
            }
      ),

      fullPageInventoryMeasured:
        group.omitted.length === 0,
    });
  }

  for (const pcb of profile.pcbs) {
    const uuid = pcb.uuid;

    const fields = await invoke(
      "pcbInventory",

      {
        ...common,
        uuid,
        catalogIds,
      }
    );

    assert.equal(
      fields.uuid,
      uuid,
      "PCB_INVENTORY_RESPONSE_MISMATCH"
    );

    const stackup = inspectProbeStackup(
      fields.stackup
    );

    if (
      stackup.orderBasis ===
        "NATIVE_ARRAY_DIELECTRIC_COPPER_TIE"
    ) {
      evidence.limitations.push(
        "STACKUP_ZINDEX_TIE_ARRAY_ORDER:" +
        uuid
      );
    }

    const copper = object(
      fields.unsupportedCopper
    );

    const unsupportedCopper =
      Object.fromEntries(
        [
          "Pour",
          "Arc",
          "Fill",
          "Region",
          "Polyline",
        ].map((kind) => [
          kind,

          stackup.valid
            ? nullableCount(copper[kind])
            : null,
        ])
      );

    const component = componentEvidence(
      fields.components
    );

    const row: Data = {
      uuid,

      boardUuid: pcb.board,
      detached: pcb.board === null,

      copperLayers: stackup.copperLayers,

      stackup,

      rawStackup: fields.stackup,

      componentCount:
        component?.componentCount ?? null,

      components: component,

      traceCount: stackup.valid
        ? nullableCount(fields.traceCount)
        : null,

      viaCount: nullableCount(fields.viaCount),

      unsupportedCopper,

      errors: Array.isArray(fields.errors)
        ? fields.errors
        : ["PCB_OPTIONAL_EVIDENCE_INVALID"],

      drcState: "UNMEASURED",
      drcCount: null,

      ratlineState: "UNMEASURED",
      ratlineCount: null,
    };

    // 在耗时 DRC 前保留已取得的物理清单。
    evidence.pcbs.push(row);

    const native = await invoke(
      "pcbDrc",
      {
        ...common,
        uuid,
      }
    );

    assert.equal(
      native.uuid,
      uuid,
      "PCB_DRC_RESPONSE_MISMATCH"
    );

    if (
      native.result === null ||
      native.error !== null
    ) {
      Object.assign(row, {
        drcState: "FAILED",
        ratlineState: "FAILED",

        nativeError:
          typeof native.error === "string"
            ? native.error
            : "PCB_NATIVE_UNAVAILABLE",
      });
    } else {
      Object.assign(
        row,
        checkedPcbResult(native.result)
      );
    }
  }

  await scope.assertLive();
}

function validateCopy(
  workspace: ProjectWorkspace,

  sourceDirectory: string,

  expected: OfflineRecord
): void {
  assertDisjoint(
    sourceDirectory,
    workspace.root
  );

  assertDisjoint(
    sourceDirectory,
    workspace.workingDirectory
  );

  assert(
    within(CACHE, workspace.root) &&
      within(workspace.root, workspace.workingDirectory) &&
      !samePath(
        workspace.workingDirectory,
        sourceDirectory
      ),

    "WORKSPACE_ESCAPE"
  );

  assert.deepEqual(
    workspace.baseline,
    expected.tree,
    "WORKSPACE_SOURCE_DRIFT"
  );

  assert.deepEqual(
    scanTree(workspace.workingDirectory),
    expected.tree,
    "WORKING_COPY_DRIFT"
  );
}

function checkRuntime(
  version: string,
  mode: unknown
) {
  assert(
    EDITOR_VERSION.test(version),
    "UNCALIBRATED_EDITOR_BUILD"
  );

  assert.equal(
    mode,
    "HALF_OFFLINE",
    "HALF_OFFLINE_REQUIRED"
  );
}

export function classifyScreening(
  evidence: ProbeEvidence,

  profile: ProbeProfile,

  declared: ProbeProfile = profile
) {
  const limits = new Set<string>();

  const inventory = evidence.inventory;

  if (
    !inventory?.projectIdentityVerified ||
    !inventory.countsMatched ||
    !inventory.stable ||
    !inventory.exactDocumentSet ||
    !inventory.pagesMatched ||
    !inventory.pcbsMatched ||

    inventory.sheetCount !==
      profile.sheets.length ||

    inventory.pcbCount !==
      profile.pcbs.length
  ) {
    limits.add("INVENTORY_UNPROVEN");
  }

  const groups = samplePages(profile);

  const expectedPages = groups.flatMap(
    (g) => g.sampled
  );

  const expectedCalls: ProbeBody[] = [
    "inventory",
  ];

  if (
    !stringsEqual(
      expectedPages,

      evidence.schematicPages.map(
        (p) => String(p.uuid)
      )
    )
  ) {
    limits.add("PAGE_SAMPLE_INCOMPLETE");
  }

  if (
    !stringsEqual(
      groups.map((g) => g.schematicUuid),

      evidence.schematicChecks.map(
        (g) => String(g.schematicUuid)
      )
    )
  ) {
    limits.add(
      "SCHEMATIC_DRC_COVERAGE_INCOMPLETE"
    );
  }

  function sameArray(
    actual: unknown,

    expected: readonly string[]
  ): boolean {
    return (
      Array.isArray(actual) &&
      actual.every(
        (v) => typeof v === "string"
      ) &&
      JSON.stringify(actual) ===
        JSON.stringify(expected)
    );
  }

  function validComponents(
    row: Data
  ): boolean {
    return (
      count(row.componentCount) &&
      count(row.lcscPresentCount) &&
      count(row.admissibleLcscCount) &&
      count(row.catalogSkuMatchCount) &&

      row.catalogSkuMatchCount <=
        row.admissibleLcscCount &&

      row.admissibleLcscCount <=
        row.lcscPresentCount &&

      row.lcscPresentCount <=
        row.componentCount &&

      row.physicalBindingVerified === false &&

      row.catalogCheckScope ===
        "SKU_STRING_MATCH_ONLY"
    );
  }

  for (const group of groups) {
    const declaredIds = declared.sheets
      .filter(
        (p) =>
          p.schematicUuid ===
            group.schematicUuid
      )
      .map((p) => p.uuid)
      .sort();

    const activeIds = new Set([
      ...group.sampled,
      ...group.omitted,
    ]);

    const tombstones = declaredIds.filter(
      (id) => !activeIds.has(id)
    );

    if (
      activeIds.size !== group.declaredPages ||
      group.sampled.length === 0 ||

      [...activeIds].some(
        (id) => !declaredIds.includes(id)
      )
    ) {
      limits.add("SCHEMATIC_POPULATION_INVALID");
    }

    for (const uuid of group.sampled) {
      expectedCalls.push("page");

      const page = evidence.schematicPages.find(
        (p) => p.uuid === uuid
      );

      if (
        !page ||
        page.schematicUuid !==
          group.schematicUuid ||

        page.scope !== "PAGE" ||
        !validComponents(page)
      ) {
        limits.add("PAGE_COMPONENT_EVIDENCE_INVALID");
      }
    }

    if (group.sampled.length > 0) {
      expectedCalls.push("schematicDrc");
    }

    const row = evidence.schematicChecks.find(
      (r) =>
        r.schematicUuid === group.schematicUuid
    );

    if (
      !row ||
      row.scope !== "SCHEMATIC" ||
      row.state !== "MEASURED" ||

      row.activePageUuid !==
        group.sampled.at(-1) ||

      row.declaredPages !==
        declaredIds.length ||

      row.activePages !==
        group.declaredPages ||

      row.mode !== group.mode ||

      row.fullPageInventoryMeasured !==
        (group.omitted.length === 0) ||

      !sameArray(row.sampled, group.sampled) ||
      !sameArray(row.omitted, group.omitted) ||

      !sameArray(
        row.tombstonePageUuids,
        tombstones
      )
    ) {
      limits.add("SCH_DRC_SCOPE_UNPROVEN");
      continue;
    }

    if (
      !count(row.drcCount) ||
      !count(row.fatalError) ||
      !count(row.errorCount) ||
      !count(row.warn) ||
      !count(row.unknown) ||

      row.fatalError +
        row.errorCount +
        row.warn +
        row.unknown !== row.drcCount
    ) {
      limits.add("SCH_DRC_COUNT_INVALID");
    }
  }

  if (
    !stringsEqual(
      profile.pcbs.map((p) => p.uuid),

      evidence.pcbs.map(
        (p) => String(p.uuid)
      )
    )
  ) {
    limits.add("PCB_COVERAGE_INCOMPLETE");
  }

  for (const pcb of profile.pcbs) {
    expectedCalls.push(
      "pcbInventory",
      "pcbDrc"
    );

    const row = evidence.pcbs.find(
      (v) => v.uuid === pcb.uuid
    );

    if (!row) {
      limits.add("PCB_DOCUMENT_UNMEASURED");
      continue;
    }

    if (
      row.boardUuid !== pcb.board ||
      row.detached !== (pcb.board === null)
    ) {
      limits.add("PCB_PARENT_EVIDENCE_INVALID");
    }

    if (
      row.drcState !== "MEASURED" ||
      row.ratlineState !== "MEASURED" ||
      row.nativeConsistent !== true ||

      !count(row.drcCount) ||
      !count(row.ratlineCount) ||

      typeof row.strict !== "boolean" ||

      (
        row.drcCount === 0 &&
        row.strict !== true
      )
    ) {
      limits.add("PCB_NATIVE_UNMEASURED");
    }

    const stackup =
      inspectProbeStackup(row.rawStackup);

    if (
      !stackup.valid ||
      !count(row.copperLayers) ||

      row.copperLayers !==
        stackup.copperLayers ||

      JSON.stringify(row.stackup) !==
        JSON.stringify(stackup)
    ) {
      limits.add("STACKUP_UNMEASURED");
    }

    if (
      !row.components ||
      typeof row.components !== "object" ||
      Array.isArray(row.components) ||

      !validComponents(
        row.components as Data
      ) ||

      row.componentCount !==
        (row.components as Data).componentCount ||

      !count(row.traceCount) ||
      !count(row.viaCount)
    ) {
      limits.add("PCB_INVENTORY_PARTIAL");
    }

    const copper = row.unsupportedCopper;

    const kinds = [
      "Pour",
      "Arc",
      "Fill",
      "Region",
      "Polyline",
    ];

    if (
      !copper ||
      typeof copper !== "object" ||
      Array.isArray(copper) ||

      !stringsEqual(
        Object.keys(copper),
        kinds
      ) ||

      !kinds.every(
        (kind) =>
          count((copper as Data)[kind])
      )
    ) {
      limits.add("COPPER_INVENTORY_PARTIAL");
    }

    if (
      !Array.isArray(row.errors) ||
      row.errors.length !== 0
    ) {
      limits.add("PCB_OPTIONAL_API_FAILURE");
    }
  }

  const actualCalls = evidence.invocations.map(
    (call) => call.kind
  );

  if (
    !sameArray(
      actualCalls,
      expectedCalls
    ) ||

    evidence.invocations.some(
      (call) => call.status !== "RETURNED"
    )
  ) {
    limits.add("NATIVE_CALL_SEQUENCE_INCOMPLETE");
  }

  return {
    measurementsCompleteForProbeScope:
      limits.size === 0,

    declaredPageCount:
      declared.sheets.length,

    activePageCount:
      profile.sheets.length,

    sampledPageCount:
      expectedPages.length,

    omittedActivePageCount:
      groups.reduce(
        (sum, group) =>
          sum + group.omitted.length,
        0
      ),

    sampledProject:
      groups.some((g) => g.omitted.length > 0),

    missingEvidence:
      [...limits].sort(),

    wholeBoardPassEstablished: false,
    autoMutationAllowed: false,
  };
}

async function runCase(
  row: Candidate,
  runRoot: string,

  adapter: ScopedLcedaAdapter,

  catalogIds: string[],
  catalogDigest: string,

  seen: Set<string>,

  emitOffline: (record: OfflineRecord) => void
) {
  const id = row[0];

  const started = performance.now();
  const deadline = started + MAX_CASE_MS;

  const lifeStart = adapter.lifecycle.length;
  const receiptStart = adapter.receipts.length;

  let source = "";

  const offline = screen(row, (directory) => {
    source = directory;
  });

  emitOffline(offline);

  assert(
    source &&
      within(CACHE, source),

    "SOURCE_OUTSIDE_PROBE_CACHE"
  );

  let workspace: ProjectWorkspace | undefined;

  let input: ProbeInput | null = null;

  let decision:
    | ReturnType<typeof allowSession>
    | null = null;

  const formats: Array<
    Awaited<ReturnType<typeof validateStream>>
  > = [];

  const evidence = newEvidence();

  let sid: string | null = null;
  let openAttempted = false;

  let stage = "SOURCE_VERIFIED";

  let editorVersion: string | null = null;
  let runMode: string | null = null;

  let failure:
    | {
        stage: string;
        code: string;
        messageSha256: string;
      }
    | null = null;

  let originalAfter: string | null = null;
  let sourceIdentical = false;

  let workingIdentical: boolean | null = null;

  const invariantErrors: Array<{
    stage: string;
    code: string;
    messageSha256: string;
  }> = [];

  let sessionsVerified = false;

  try {
    stage = "CREATE_WORKSPACE";

    workspace = createWorkspace(
      join(source, row[4].split("/").at(-1)!),

      join(runRoot, "workspaces", id)
    );

    validateCopy(
      workspace,
      source,
      offline
    );

    stage = "INPUT_STRUCTURE";

    input = inspectProbeInput(
      workspace.workingDirectory,
      workspace.manifestName,
      workspace.baseline
    );

    assert(
      input.streams.length <= 96,
      "SCREENING_STREAM_LIMIT"
    );

    if (id === "D01") {
      assert.equal(
        input.streams.length,
        0,
        "NEGATIVE_CONTROL_STREAM_SET_CHANGED"
      );

      assert.equal(
        input.inventory.missingCount,
        4,
        "NEGATIVE_CONTROL_PROFILE_CHANGED"
      );

      decision = allowSession(
        id,
        input,
        []
      );

      assert(!decision.allowed);
    } else {
      stage = "EDITOR_PREFLIGHT";

      const version =
        await adapter.getVersionBanner();

      const mode =
        await adapter.queryMode();

      assert(
        mode.ok,
        "EDITOR_MODE_UNAVAILABLE"
      );

      editorVersion = version;
      runMode = mode.value.mode;

      checkRuntime(
        editorVersion,
        runMode
      );

      stage = "NATIVE_STREAM_FORMAT";

      for (const stream of input.streams) {
        formats.push(
          await validateStream(
            adapter,
            workspace,
            stream.path,
            deadline
          )
        );
      }

      workspace.checkSource(
        "AFTER_NATIVE_FORMAT"
      );

      validateCopy(
        workspace,
        source,
        offline
      );

      decision = allowSession(
        id,
        input,
        formats
      );

      if (decision.allowed) {
        stage = "HEADLESS_READ";

        remaining(deadline, 100_000);

        openAttempted = true;

        const ws = workspace;
        const inspected = input;

        await ws.read(
          adapter,

          async (scope) => {
            sid = scope.sid;

            assert(
              !seen.has(scope.sid),
              "SESSION_ID_REUSED"
            );

            assert(
              samePath(
                scope.directory,
                ws.workingDirectory
              ) &&
                within(
                  ws.workingDirectory,
                  scope.manifestPath
                ) &&
                scope.treeSha256 ===
                  offline.tree.treeSha256,

              "HEADLESS_COPY_IDENTITY_MISMATCH"
            );

            await scope.assertLive();

            scope.checkSource(
              "NATIVE_PROBE_ENTER"
            );

            const currentMode =
              await adapter.queryMode();

            assert(
              currentMode.ok,
              "EDITOR_MODE_UNAVAILABLE"
            );

            checkRuntime(
              version,
              currentMode.value.mode
            );

            const health = await adapter.doctor();

            assert(
              health.ok &&
                health.value.connected === true &&
                health.value.versionMatch === true &&
                typeof health.value.bridgeVersion ===
                  "string" &&
                /^4\.1\.128(?:\.eafc08c8)?$/
                  .test(health.value.bridgeVersion),

              "EDITOR_BRIDGE_UNCONFIRMED"
            );

            await collect(
              adapter,
              scope,
              inspected,
              catalogIds,
              evidence,
              deadline
            );

            scope.checkSource(
              "NATIVE_PROBE_EXIT"
            );

            await scope.assertLive();
          }
        );
      }
    }

    stage = "PROBE_FINISHED";
  } catch (error) {
    failure = {
      stage,
      ...safeDiagnostic(error),
    };
  } finally {
    if (workspace) {
      try {
        workspace.checkSource(
          "NATIVE_SCREEN_FINAL"
        );
      } catch (error) {
        invariantErrors.push({
          stage: "FINAL_WORKSPACE_SOURCE",
          ...safeDiagnostic(error),
        });
      }

      try {
        const actual = scanTree(
          workspace.workingDirectory
        );

        assert.deepEqual(
          actual,
          offline.tree,
          "WORKING_COPY_MUTATED"
        );

        workingIdentical = true;
      } catch (error) {
        workingIdentical = false;

        invariantErrors.push({
          stage: "FINAL_WORKING_COPY",
          ...safeDiagnostic(error),
        });
      }
    }

    try {
      // 重新读取 Git 检出与完整实际工程字节。
      // 对 N04 再导出一份新根目录快照。
      const after = screen(row);

      originalAfter = after.tree.treeSha256;

      assert.deepEqual(
        after.source,
        offline.source,
        "UPSTREAM_SOURCE_IDENTITY_CHANGED"
      );

      assert.deepEqual(
        after.tree,
        offline.tree,
        "UPSTREAM_ORIGINAL_CHANGED"
      );

      assert(
        !workspace ||
          (
            workspace.checkpoints.length > 0 &&
            workspace.checkpoints.every(
              (c) => c.identical
            )
          ),

        "SOURCE_CHECKPOINT_FAILED"
      );

      sourceIdentical = true;
    } catch (error) {
      invariantErrors.push({
        stage: "FINAL_UPSTREAM_RECHECK",
        ...safeDiagnostic(error),
      });
    }

    try {
      const lives =
        adapter.lifecycle.slice(lifeStart);

      const receipts =
        adapter.receipts.slice(receiptStart);

      if (openAttempted) {
        assert(
          sid !== null,
          "OPEN_ATTEMPT_WITHOUT_OWNED_CALLBACK"
        );
      }

      verifySessionLedger(
        sid,
        lives,
        receipts,
        seen
      );

      sessionsVerified = true;
    } catch (error) {
      invariantErrors.push({
        stage: "SESSION_LEDGER",
        ...safeDiagnostic(error),
      });
    }
  }

  const lifecycle =
    adapter.lifecycle.slice(lifeStart);

  const receipts =
    adapter.receipts.slice(receiptStart);

  const measurement =
    input?.live && decision?.allowed

      ? classifyScreening(
          evidence,

          input.live.profile,

          input.profile
        )

      : null;

  const fatal =
    invariantErrors.length > 0 ||
    !sourceIdentical ||
    !sessionsVerified ||
    workspace?.state === "QUARANTINED" ||
    failure?.code === "CLI_TIMEOUT" ||
    failure?.code === "SESSION_CLOSE_UNCONFIRMED" ||
    failure?.code === "ACTIVE_PROJECT_CHANGED" ||
    failure?.code === "SESSION_ID_REUSED";

  const status = fatal
    ? "INTEGRITY_FAILURE"
    : failure
      ? "PROBE_FAILED"
      : !decision?.allowed
        ? "NOT_OPENED"
        : measurement?.measurementsCompleteForProbeScope
          ? "OBSERVED"
          : "PARTIAL";

  return {
    schema: "vb-p04b-native-screen-v1",

    id,

    status,
    fatal,

    source: offline.source,

    sourceTreeSha256:
      offline.tree.treeSha256,

    sourceTreeSha256After: originalAfter,

    originalChangedBytes:
      sourceIdentical ? 0 : null,

    sourceCheckpoints:
      workspace?.checkpoints ?? [],

    workingIdentical,

    workspaceState:
      workspace?.state ?? null,

    recoveryMethod:
      workspace?.recoveryMethod ?? null,

    editorVersion,
    runMode,

    catalogDigest,
    catalogSize: catalogIds.length,

    input,
    formats,
    decision,

    evidence,
    measurement,

    openAttempted,

    openedHeadlessSessions:
      lifecycle.filter(
        (v) => v.sessionId !== null
      ).length,

    confirmedClosedSessions:
      lifecycle.filter(
        (v) => v.closeConfirmed === true
      ).length,

    sessionsVerified,
    lifecycle,
    receipts,

    failure,
    invariantErrors,

    durationMs: Math.round(
      performance.now() - started
    ),

    autoMutationAllowed: false,
    hardwareRelease: "HOLD",
  };
}

function openLog(
  directory: string,
  name: string
) {
  const path = assertWritableLocation(
    join(directory, name)
  );

  assert(
    within(directory, path),
    "PROBE_LOG_ESCAPE"
  );

  const fd = openSync(path, "wx", 0o600);

  return {
    write(value: unknown) {
      writeFileSync(
        fd,
        JSON.stringify(value) + "\n",
        "utf8"
      );

      fsyncSync(fd);
    },

    close() {
      closeSync(fd);
    },
  };
}

async function main() {
  const ids = process.argv.slice(2);

  assert.equal(
    ids.length,
    new Set(ids).size,
    "DUPLICATE_PROBE_ID"
  );

  for (const id of ids) {
    assert(
      CANDIDATES.some((r) => r[0] === id),
      "UNKNOWN_PROBE_ID"
    );
  }

  const requested = ids.length
    ? ids.map(
        (id) => CANDIDATES.find(
          (r) => r[0] === id
        )!
      )
    : [...CANDIDATES];

  const before = verifyFrozenBoundary();

  const directory = checkedDirectory(
    join(CACHE, "screening"),
    true
  );

  const runRoot = checkedDirectory(
    mkdtempSync(join(directory, "native-"))
  );

  assert(
    within(directory, runRoot) &&
      !samePath(runRoot, directory),

    "SCREENING_ROOT_INVALID"
  );

  const offline = openLog(
    runRoot,
    "screen-v2.ndjson"
  );

  const native = openLog(
    runRoot,
    "native-screen-v1.ndjson"
  );

  const seen = new Set<string>();

  const rows: Array<{
    id: string;
    status: string;
    opened: number;
    closed: number;
  }> = [];

  let halted = false;

  console.error(
    "[P0-4B] Evidence directory: " + runRoot
  );

  try {
    const binary = checkedRegular(
      process.env.LCEDA_PRO_BIN ??
      fileURLToPath(
        new URL(
          "../../../lceda-pro/lceda-pro.exe",
          import.meta.url
        )
      )
    );

    const { installProbeFence } =
      await import("./native-fence.ts");

    const fence = installProbeFence(binary);

    try {
      const adapter = new ScopedLcedaAdapter(
        binary
      );

      const catalog = await loadProductCatalog();

      const catalogIds = [
        ...catalog.devices.keys(),
      ].sort();

      assert(
        catalogIds.length > 0,
        "PRODUCT_CATALOG_EMPTY"
      );

      for (const row of requested) {
        const id = row[0];

        console.error("[P0-4B] Begin " + id);

        try {
          const start = fence.snapshot();

          const value = await runCase(
            row,
            runRoot,
            adapter,
            catalogIds,
            catalog.digest,
            seen,

            (record) => offline.write(record)
          );

          const end = fence.snapshot();

          const modelGuard = {
            scope:
              "NODE_PROCESS_CLI_AND_NETWORK_GUARD",

            blockedCalls:
              end.blockedCalls - start.blockedCalls,

            editorCliCalls:
              end.editorCliCalls - start.editorCliCalls,

            gitReads:
              end.gitReads - start.gitReads,
          };

          const report = {
            ...value,

            modelGuard,

            modelCalls:
              modelGuard.blockedCalls === 0
                ? 0
                : null,
          };

          native.write(report);

          console.log(JSON.stringify(report));

          rows.push({
            id,
            status: value.status,

            opened:
              value.openedHeadlessSessions,

            closed:
              value.confirmedClosedSessions,
          });

          if (
            value.fatal ||
            modelGuard.blockedCalls > 0
          ) {
            halted = true;
            process.exitCode = 1;
            break;
          }

          if (
            value.status === "PROBE_FAILED" ||
            value.status === "PARTIAL" ||
            (
              id !== "D01" &&
              value.status === "NOT_OPENED"
            )
          ) {
            process.exitCode = 1;
          }
        } catch (error) {
          const failure = {
            schema: "vb-p04b-native-screen-v1",
            id,

            status: "RUNNER_FAILED",
            fatal: true,

            originalChangedBytes: null,

            error: safeDiagnostic(error),

            hardwareRelease: "HOLD",
          };

          native.write(failure);

          console.log(JSON.stringify(failure));

          halted = true;
          process.exitCode = 1;
          break;
        }
      }

      const accounting = fence.snapshot();

      const summary = {
        schema: "vb-p04b-native-summary-v1",

        requestedIds:
          requested.map((r) => r[0]),

        rows,

        halted,

        complete:
          !halted &&
          rows.length === requested.length,

        openedHeadlessSessions:
          rows.reduce((s, r) => s + r.opened, 0),

        confirmedClosedSessions:
          rows.reduce((s, r) => s + r.closed, 0),

        accounting,

        modelCalls:
          accounting.blockedCalls === 0
            ? 0
            : null,

        hardwareRelease: "HOLD",

        provisionalOnly: true,
      };

      writePrivate(
        join(runRoot, "summary.json"),
        JSON.stringify(summary, null, 2) + "\n"
      );

      assert.equal(
        accounting.blockedCalls,
        0,
        "FORBIDDEN_RUNTIME_CALL"
      );

      assert.equal(
        summary.openedHeadlessSessions,
        summary.confirmedClosedSessions,
        "BATCH_SESSION_COUNT_MISMATCH"
      );

      if (!halted) {
        assert.equal(
          rows.length,
          requested.length,
          "BATCH_CASE_COUNT_MISMATCH"
        );
      }
    } finally {
      fence.restore();
    }
  } finally {
    try {
      offline.close();
    } finally {
      native.close();
    }

    const after = verifyFrozenBoundary();

    assert.deepEqual(
      after,
      before,
      "P04B_FROZEN_BOUNDARY_DRIFT"
    );

    writePrivate(
      join(runRoot, "frozen-boundary.json"),
      JSON.stringify(after, null, 2) + "\n"
    );
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(JSON.stringify({
      schema: "vb-p04b-failure-v1",
      ...safeDiagnostic(error),
    }));

    process.exitCode = 1;
  }
}

export {
  checkRuntime,
  collect,
  newEvidence,
  openLog,
  remaining,
  validateCopy,
};

export type {
  ProbeEvidence,
  ProbeInput,
  OfflineRecord,
};

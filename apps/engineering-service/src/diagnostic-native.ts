import assert from "node:assert/strict";

import type {
  ScopedLcedaAdapter,
  SessionScope,
} from "../../project-workspace/src/index.ts";

import {
  samplePages,

  type ProbeProfile,
  type DocumentInput,
} from "../../project-workspace/src/document-input.ts";

import {
  matchBoardCount,
} from "../../project-workspace/src/document-proof.ts";

import {
  inspectProbeStackup,
} from "./observed-stackup.ts";

import {
  READ_ONLY_BODIES,
} from "./diagnostic-documents.ts";

type Data = Record<string, unknown>;

type ProbeInput = DocumentInput;

type ProbeBody = keyof typeof READ_ONLY_BODIES;

const TIMEOUTS: Record<ProbeBody, number> = {
  inventory: 100_000,
  page: 90_000,
  schematicDrc: 180_000,
  pcbInventory: 180_000,
  pcbDrc: 240_000,
};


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

    drcCount:
      valid && count(drc)
        ? drc
        : null,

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


export {
  collect,
  newEvidence,
  remaining,

  type ProbeEvidence,
};

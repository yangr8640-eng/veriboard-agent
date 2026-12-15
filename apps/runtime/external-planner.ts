import {
  buildPlannerPrompt,

  extractRequirementLocks,

  loadPlannerCatalogContext,

  parseAndValidatePlannerOutput,

  selectCandidatesForPlan,

  validatePlanSemanticsAndLocks,

  verifyInfeasibleClaim,

  type BoardPlan,
  type PlannerCatalogContext,

  type PlannerLlmMeta,
  type PlannerOutcome,

  type RequirementLock,
} from "./planner.ts";

import {
  expandBoardPlan,
  runContractPreflight,
} from "../../packages/intent-compiler/src/index.ts";

import {
  independentRejection,
} from "../engineering-service/src/rejection.ts";

import {
  externalCheck,
  externalErrorCode,
  ExternalModelError,
} from "./external-transport.ts";

import {
  externalDigest,
  externalSha256,

  parseStrictExternalJson,

  type ExternalModelGateway,

  type ExternalBatchPreview,
  type ExternalCallReceipt,

  type ExternalRequestDraft,
} from "./external-model.ts";

const EXTERNAL_PLANNER_POLICY =
  "external-planner-v1";

const EXCLUDED_LCSC = [
  "C82942",
] as const;

const GATE_IDS = Object.freeze([
  "G01_IDENTITY",
  "G02_POWER_BUDGET",
  "G03_THERMAL",
  "G04_PIN_COMPLETENESS",
  "G05_INTERFACE_LEVELS",
  "G06_PROTOCOL_TOPOLOGY",
  "G07_ANALOG_STABILITY",
  "G08_BOARD_ENVELOPE",
  "G09_PROCUREMENT",
  "G10_EVIDENCE_CHAIN",
  "G11_USB_ESD",
]);

type Feasible = Extract<
  PlannerOutcome,
  { status: "FEASIBLE" }
>;

export interface ExternalPlanningResult {
  outcome: PlannerOutcome;

  receipts: ExternalCallReceipt[];

  lockSha256: string;

  catalogDigest: string;

  modelParticipation:
    | "NONE"
    | "SINGLE_MODEL_PLANNING";

  hardwareRelease: "HOLD";
}

export interface PreparedExternalPlanning {
  readonly locks: RequirementLock;

  readonly lockSha256: string;

  readonly catalogDigest: string;

  readonly preview: ExternalBatchPreview | null;

  readonly immediate: ExternalPlanningResult | null;

  execute(
    approvalSha256: string
  ): Promise<ExternalPlanningResult>;
}

function emptyMeta(): PlannerLlmMeta {
  return {
    mode: "live",

    actualModel: null,

    attempts: 0,

    cacheHits: 0,
    cacheMisses: 0,

    requestHashes: [],

    totalLatencyMs: 0,
  };
}

function makeMeta(
  receipts: readonly ExternalCallReceipt[]
): PlannerLlmMeta {
  const last = receipts.at(-1);

  return {
    mode: "live",

    actualModel:
      last?.identity.reportedModel ?? null,

    attempts: receipts.length,

    cacheHits: 0,
    cacheMisses: 0,

    requestHashes: receipts.map(
      (r) => r.requestSha256
    ),

    totalLatencyMs: receipts.reduce(
      (n, r) => n + r.latencyMs,
      0
    ),
  };
}

function closeEnough(
  a: number,
  b: number
): boolean {
  return (
    Number.isFinite(a) &&
    Number.isFinite(b) &&
    Math.abs(a - b) <= 1e-6
  );
}

function mpnKey(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .toUpperCase();
}

function packageKey(value: string): string {
  return mpnKey(value).replace(
    /[^A-Z0-9]/g,
    ""
  );
}

function packageAllowed(
  actual: readonly string[],
  requested: string
): boolean {
  const expected = packageKey(requested);

  return actual.some((name) => {
    const current = packageKey(name);

    if (expected === "SOT23") {
      return (
        current === "SOT23" ||
        /^SOT23[356](?:L)?$/.test(current)
      );
    }

    return (
      current === expected ||
      current === expected + "L" ||
      current + "L" === expected
    );
  });
}

function clarificationReasons(
  locks: RequirementLock
): string[] {
  const reasons = [
    ...(locks.clarificationNeeded ?? []),
  ];

  if (!locks.boardSize) {
    reasons.push("BOARD_SIZE_REQUIRED");
  }

  if (!locks.inputVoltage) {
    reasons.push("INPUT_VOLTAGE_REQUIRED");
  }

  if (
    locks.inputVoltage &&
    (
      !Number.isFinite(locks.inputVoltage.minV) ||
      !Number.isFinite(locks.inputVoltage.maxV) ||
      locks.inputVoltage.minV <= 0 ||
      locks.inputVoltage.maxV <
        locks.inputVoltage.nominalV
    )
  ) {
    reasons.push("INPUT_VOLTAGE_WINDOW_INVALID");
  }

  if (
    locks.continuousCurrentMa &&
    locks.peakCurrentMa &&
    locks.peakCurrentMa.value <
      locks.continuousCurrentMa.value
  ) {
    reasons.push("PEAK_CURRENT_BELOW_CONTINUOUS");
  }

  if (
    locks.directConnections.length > 0
  ) {
    reasons.push(
      "DIRECT_CONNECTION_REQUIRES_EXPLICIT_PIN_PROOF"
    );
  }

  if (
    locks.headerConstraints ||
    locks.edgeClearanceMm
  ) {
    reasons.push(
      "MECHANICAL_LOCK_REQUIRES_PLACEMENT_PROOF"
    );
  }

  if (
    /(?:四层|六层|八层|(?:4|6|8)\s*层)/i
      .test(locks.userText)
  ) {
    reasons.push(
      "PRODUCT_SYNTHESIS_TWO_LAYER_ONLY"
    );
  }

  return [...new Set(reasons)];
}

function validateExternalPlan(
  plan: BoardPlan,

  locks: RequirementLock,

  context: PlannerCatalogContext
): void {
  externalCheck(
    validatePlanSemanticsAndLocks(
      plan,
      locks
    ).length === 0,

    "PLAN_SEMANTIC_OR_LOCK_FAILURE"
  );

  externalCheck(
    plan.board.layers === 2 &&
      (
        plan.board.copperOz === 1 ||
        plan.board.copperOz === 2
      ) &&
      Number.isFinite(plan.board.ambientC) &&
      plan.board.ambientC >= -55 &&
      plan.board.ambientC <= 150,

    "PLAN_BOARD_PARAMETERS_INVALID"
  );

  const size = locks.boardSize;

  externalCheck(
    size,

    "PLAN_SIZE_LOCK_MISSING"
  );

  if (size.isUpperBound) {
    externalCheck(
      plan.board.widthMm <= size.widthMm + 1e-6 &&
        plan.board.heightMm <= size.heightMm + 1e-6,

      "PLAN_SIZE_LIMIT_VIOLATED"
    );
  } else {
    externalCheck(
      closeEnough(plan.board.widthMm, size.widthMm) &&
        closeEnough(
          plan.board.heightMm,
          size.heightMm
        ),

      "PLAN_EXACT_SIZE_VIOLATED"
    );
  }

  const vin = locks.inputVoltage;

  externalCheck(
    vin &&
      closeEnough(plan.input.nominalV, vin.nominalV) &&
      closeEnough(plan.input.minV, vin.minV) &&
      closeEnough(plan.input.maxV, vin.maxV) &&
      plan.input.minV <= plan.input.nominalV &&
      plan.input.nominalV <= plan.input.maxV,

    "PLAN_INPUT_WINDOW_VIOLATED"
  );

  if (locks.ambientTempC) {
    externalCheck(
      closeEnough(
        plan.board.ambientC,
        locks.ambientTempC.value
      ),

      "PLAN_AMBIENT_LOCK_VIOLATED"
    );
  }

  externalCheck(
    plan.assumptions.length <= 32 &&
      plan.assumptions.every(
        (s) => s.length <= 512
      ) &&
      plan.objectives.length <= 5 &&
      new Set(plan.objectives).size ===
        plan.objectives.length,

    "PLAN_METADATA_INVALID"
  );

  const validReqIds = new Set(
    locks.items.map((i) => i.reqId)
  );

  const knownBlocks = new Map(
    context.promptSummary.map(
      (b) => [b.id, b]
    )
  );

  const kinds = new Set(
    plan.blocks.map((b) => b.kind)
  );

  const mandatory =
    plan.family === "usb_sensor"
      ? [
          "usb_c_sink",
          "ldo",
          "mcu_min",
          "i2c_sensor",
          "i2c_pullup",
        ]
      : plan.family === "industrial"
        ? [
            "dc_input",
            "buck",
            "mcu_min",
            "i2c_sensor",
            "i2c_pullup",
          ]
        : [
            "usb_c_sink",
            "usb_esd",
            "ldo",
            "usb_uart",
            "uart_header",
          ];

  externalCheck(
    mandatory.every(
      (id) => [...kinds].some((k) => k === id)
    ),

    "PLAN_TOPOLOGY_INCOMPLETE"
  );

  const regulators = plan.blocks.filter(
    (b) => b.kind === "ldo" || b.kind === "buck"
  );

  externalCheck(
    regulators.length >= 1 &&
      regulators.length <= 2,

    "PLAN_REGULATOR_TOPOLOGY_INVALID"
  );

  if (kinds.has("usb_uart")) {
    externalCheck(
      kinds.has("usb_esd") &&
        kinds.has("usb_c_sink"),

      "PLAN_USB_PROTECTION_MISSING"
    );
  }

  for (const block of plan.blocks) {
    const definition = knownBlocks.get(
      block.kind
    );

    externalCheck(
      definition &&
        ![
          "constructor",
          "prototype",
          "__proto__",
        ].includes(block.id) &&
        !Object.hasOwn(Object.prototype, block.id),

      "PLAN_BLOCK_ID_INVALID"
    );

    externalCheck(
      block.reqIds.length <= 64 &&
        block.reqIds.every(
          (id) => validReqIds.has(id)
        ) &&
        new Set(block.reqIds).size ===
          block.reqIds.length,

      "PLAN_REQUIREMENT_REFERENCE_INVALID"
    );

    externalCheck(
      block.preferredMpns.length <= 16 &&
        block.preferredMpns.every(
          (mpn) =>
            definition.admittedCandidates.some(
              (candidate) =>
                mpnKey(candidate.mpn) ===
                  mpnKey(mpn) &&
                candidate.lcsc !== "C82942"
            )
        ),

      "PLAN_MPN_NOT_ADMITTED"
    );

    for (const [name, value] of Object.entries(
      block.params
    )) {
      externalCheck(
        Object.hasOwn(definition.params, name),

        "PLAN_PARAMETER_NOT_DECLARED"
      );

      const parameter = definition.params[name]!;

      if (typeof value === "number") {
        externalCheck(
          Number.isFinite(value) &&
            Math.abs(value) <= 100_000_000,

          "PLAN_PARAMETER_NUMBER_INVALID"
        );
      }

      if (typeof value === "string") {
        externalCheck(
          value.length <= 192,

          "PLAN_PARAMETER_TEXT_INVALID"
        );
      }

      const type = parameter.type.toLowerCase();

      if (
        type === "number" ||
        type === "integer"
      ) {
        externalCheck(
          typeof value === "number" &&
            Number.isFinite(value) &&
            (
              type !== "integer" ||
              Number.isSafeInteger(value)
            ),

          "PLAN_PARAMETER_TYPE_INVALID"
        );
      }

      if (type === "boolean") {
        externalCheck(
          typeof value === "boolean",

          "PLAN_PARAMETER_TYPE_INVALID"
        );
      }

      if (
        type === "string" ||
        type === "enum"
      ) {
        externalCheck(
          typeof value === "string",

          "PLAN_PARAMETER_TYPE_INVALID"
        );
      }

      if (
        parameter.choices &&
        parameter.choices.length > 0
      ) {
        externalCheck(
          parameter.choices.includes(value),

          "PLAN_PARAMETER_CHOICE_INVALID"
        );
      }
    }

    for (const net of Object.values(block.ports)) {
      externalCheck(
        typeof net === "string" &&
          /^[A-Za-z0-9_+.-]{1,96}$/.test(net) &&
          !Object.hasOwn(Object.prototype, net),

        "PLAN_NET_NAME_INVALID"
      );
    }

    for (const port of definition.ports) {
      if (port.required) {
        externalCheck(
          Object.hasOwn(block.ports, port.name),

          "PLAN_REQUIRED_PORT_MISSING"
        );
      }
    }

    if (
      block.kind === "ldo" ||
      block.kind === "buck"
    ) {
      const continuous = block.params.continuousCurrentMa;
      const peak = block.params.peakCurrentMa;
      const voltage = block.params.voutV;

      externalCheck(
        typeof continuous === "number" &&
          Number.isFinite(continuous) &&
          continuous > 0 &&

          typeof peak === "number" &&
          Number.isFinite(peak) &&
          peak >= continuous &&

          typeof voltage === "number" &&
          Number.isFinite(voltage) &&
          voltage > 0,

        "PLAN_POWER_PARAMETERS_INVALID"
      );

      if (locks.continuousCurrentMa) {
        externalCheck(
          continuous >= locks.continuousCurrentMa.value,

          "PLAN_CONTINUOUS_CURRENT_LOCK_VIOLATED"
        );
      }

      if (locks.peakCurrentMa) {
        externalCheck(
          peak >= locks.peakCurrentMa.value,

          "PLAN_PEAK_CURRENT_LOCK_VIOLATED"
        );
      }

      externalCheck(
        block.ports.vin &&
          block.ports.vout &&
          block.ports.gnd &&
          block.ports.vin !== block.ports.vout &&
          block.ports.vin !== block.ports.gnd &&
          block.ports.vout !== block.ports.gnd,

        "PLAN_REGULATOR_NET_CONFLICT"
      );
    }

    if (
      locks.i2cSpeedHz &&
      (
        block.kind === "i2c_pullup" ||
        block.kind === "i2c_sensor"
      )
    ) {
      const frequency = block.kind === "i2c_pullup"
        ? block.params.speedHz
        : block.params.i2cSpeedHz;

      externalCheck(
        frequency === locks.i2cSpeedHz.value,

        "PLAN_I2C_LOCK_VIOLATED"
      );
    }
  }
}

function evaluateExternalPlan(
  plan: BoardPlan,

  locks: RequirementLock,

  context: PlannerCatalogContext,

  meta: PlannerLlmMeta
): Feasible {
  validateExternalPlan(
    plan,
    locks,
    context
  );

  const selected = selectCandidatesForPlan(
    plan,

    context.admitted,

    locks,

    EXCLUDED_LCSC
  );

  externalCheck(
    selected.ok,

    "PLAN_CANDIDATE_SELECTION_REJECTED"
  );

  const selectedMpns = new Set<string>();

  for (const block of plan.blocks) {
    if (
      block.kind === "i2c_pullup" ||
      block.kind === "decoupling"
    ) continue;

    const lcsc = selected.selectedLcscByBlockId[
      block.id
    ];

    externalCheck(
      lcsc &&
        /^C(?!99)[1-9]\d*$/.test(lcsc) &&
        lcsc !== "C82942",

      "PLAN_SELECTED_LCSC_INVALID"
    );

    const entry = context.admitted.get(lcsc);

    externalCheck(
      entry &&
        entry.blockIds.some(
          (kind) => kind === block.kind
        ),

      "PLAN_SELECTED_DEVICE_NOT_ADMITTED"
    );

    selectedMpns.add(
      mpnKey(entry.candidate.mpn)
    );

    if (
      block.kind === "ldo" ||
      block.kind === "buck"
    ) {
      const reg = entry.candidate.regulatorSpec;

      externalCheck(
        reg,

        "PLAN_REGULATOR_EVIDENCE_MISSING"
      );

      if (locks.allowedPackages.length > 0) {
        externalCheck(
          locks.allowedPackages.some(
            (lock) => packageAllowed(
              entry.candidate.packages,
              lock.pkg
            )
          ),

          "PLAN_PACKAGE_LOCK_VIOLATED"
        );
      }

      if (block.kind === "ldo") {
        externalCheck(
          closeEnough(
            Number(block.params.voutV),
            reg.voutV
          ),

          "PLAN_FIXED_OUTPUT_VOLTAGE_MISMATCH"
        );
      }

      if (locks.maxJunctionTempC) {
        externalCheck(
          typeof reg.thetaJaCPerW === "number" &&
            reg.thetaJaCPerW > 0 &&
            Number.isFinite(reg.thetaJaCPerW) &&
            typeof reg.maxJunctionTempC === "number" &&
            Number.isFinite(reg.maxJunctionTempC),

          "PLAN_THERMAL_LOCK_UNPROVEN"
        );
      }
    }
  }

  for (const required of locks.requiredMpns) {
    externalCheck(
      selectedMpns.has(mpnKey(required.mpn)),

      "PLAN_REQUIRED_MPN_NOT_SELECTED"
    );
  }

  const requirementTextByReqId =
    Object.fromEntries(
      locks.items.map(
        (item) => [
          item.reqId,
          item.sourceSnippet,
        ]
      )
    );

  const expanded = expandBoardPlan(
    plan,

    context.admitted,

    {
      projectName: "veriboard-product",

      selectedLcscByBlockId:
        selected.selectedLcscByBlockId,

      requirementTextByReqId,
    }
  );

  externalCheck(
    expanded.ok,

    "PLAN_CONTRACT_EXPANSION_REJECTED"
  );

  const contract = expanded.contract;

  externalCheck(
    contract.components.length > 0 &&
      contract.components.length <= 512 &&
      contract.boardConstraints.layers ===
        plan.board.layers &&
      contract.boardConstraints.copperWeightOz ===
        plan.board.copperOz,

    "PLAN_CONTRACT_BOARD_MISMATCH"
  );

  for (const part of contract.components) {
    const lcsc = part.lcscPartNumber.required;

    externalCheck(
      typeof lcsc === "string" &&
        /^C(?!99)[1-9]\d*$/.test(lcsc) &&
        lcsc !== "C82942",

      "PLAN_EXPANDED_LCSC_INVALID"
    );

    const admitted = context.admitted.get(
      lcsc as `C${number}`
    );

    externalCheck(
      admitted &&
        typeof part.mpn.required === "string" &&
        mpnKey(admitted.candidate.mpn) ===
          mpnKey(part.mpn.required),

      "PLAN_EXPANDED_DEVICE_MISMATCH"
    );
  }

  for (const required of locks.requiredMpns) {
    externalCheck(
      contract.components.some(
        (c) =>
          typeof c.mpn.required === "string" &&
          mpnKey(c.mpn.required) ===
            mpnKey(required.mpn)
      ),

      "PLAN_REQUIRED_MPN_NOT_EXPANDED"
    );
  }

  for (const id of Object.values(
    selected.selectedLcscByBlockId
  )) {
    externalCheck(
      contract.components.some(
        (c) =>
          c.lcscPartNumber.required === id
      ),

      "PLAN_SELECTION_EXPANSION_MISMATCH"
    );
  }

  const i2cSpeedHz =
    locks.i2cSpeedHz?.value ??
    Number(
      plan.blocks.find(
        (b) => b.kind === "i2c_pullup"
      )?.params.speedHz ??

      plan.blocks.find(
        (b) => b.kind === "i2c_sensor"
      )?.params.i2cSpeedHz ??

      400_000
    );

  externalCheck(
    Number.isFinite(i2cSpeedHz) &&
      i2cSpeedHz > 0,

    "PLAN_I2C_SPEED_INVALID"
  );

  const preflight = runContractPreflight(
    contract,

    {
      targetWidthMm: plan.board.widthMm,
      targetHeightMm: plan.board.heightMm,

      parameters: {
        i2cSpeedHz,

        ledForwardVoltageV: 2.0,
        ledResistorOhms: 1000,
      },
    },

    {
      footprintSizeMmByDesignator:
        expanded.footprintSizeMmByDesignator,
    }
  );

  externalCheck(
    preflight.passed === true &&
      preflight.gates.length === GATE_IDS.length &&
      preflight.gates.every(
        (gate, index) =>
          gate.gateId === GATE_IDS[index] &&
          (
            gate.verdict === "PASS" ||
            gate.verdict === "WARN"
          )
      ),

    "PLAN_ELEVEN_GATE_REJECTED"
  );

  externalCheck(
    Array.isArray(
      preflight.simulatedVemreViolations
    ) &&
      !preflight.simulatedVemreViolations.some(
        (v) =>
          v.severity === "P0" ||
          v.severity === "P1"
      ),

    "PLAN_SIMULATED_VEMRE_REJECTED"
  );

  externalCheck(
    independentRejection(
      locks,
      context.admitted
    ) === null,

    "PLAN_INDEPENDENT_PROOF_CONFLICT"
  );

  return {
    status: "FEASIBLE",

    plan,

    selectedLcscByBlockId:
      selected.selectedLcscByBlockId,

    contract,

    bindings: expanded.bindings,

    designatorMap: expanded.designatorMap,

    preflight,

    locks,

    llmMeta: meta,
  };
}

function plannerGuidance(
  attempt: number
): string[] {
  const fixed = [
    "Only output a single raw JSON object.",
    "Use only declared parameter keys and ports.",
    "Use only exact admitted MPNs.",
    "Never select C82942.",
    "Only two-layer synthesis is supported.",
    "Use actual LOCK identifiers from the input.",
    "Preserve exact board dimensions unless explicitly upper-bounded.",
    "Preserve the locked Vin min/nominal/max window.",
    "Declare continuousCurrentMa, peakCurrentMa and voutV on every regulator.",
  ];

  if (attempt >= 2) {
    fixed.push(
      "The previous proposal failed deterministic validation. Rebuild the proposal and recheck all constraints."
    );
  }

  if (attempt >= 3) {
    fixed.push(
      "Final attempt. Check actual selected MPNs, support blocks, physical constraints and connectivity."
    );
  }

  return fixed;
}

export async function prepareExternalPlanning(
  gateway: ExternalModelGateway,

  userText: string,

  maxAttempts = 3
): Promise<PreparedExternalPlanning> {
  externalCheck(
    typeof userText === "string" &&
      userText.trim().length > 0 &&
      userText.length <= 32_768 &&
      !userText.includes("\0"),

    "INVALID_EXTERNAL_CREATE_SPEC"
  );

  externalCheck(
    Number.isSafeInteger(maxAttempts) &&
      maxAttempts >= 1 &&
      maxAttempts <= 3,

    "INVALID_EXTERNAL_ATTEMPT_LIMIT"
  );

  const spec = userText.trim();

  gateway.assertPublicValue(spec);

  const context = await loadPlannerCatalogContext();

  const locks = extractRequirementLocks(
    spec,

    context.admitted
  );

  gateway.assertPublicValue(locks);

  const lockSha256 = externalDigest({
    schema: "external-requirement-lock-v1",

    policy: EXTERNAL_PLANNER_POLICY,

    catalogDigest: context.catalogDigest,

    locks,
  });

  function result(
    outcome: PlannerOutcome,

    receipts: ExternalCallReceipt[]
  ): ExternalPlanningResult {
    return {
      outcome,

      receipts,

      lockSha256,

      catalogDigest: context.catalogDigest,

      modelParticipation: receipts.some(
        (r) => r.dispatchAttempted
      )
        ? "SINGLE_MODEL_PLANNING"
        : "NONE",

      hardwareRelease: "HOLD",
    };
  }

  function immediate(
    outcome: PlannerOutcome
  ): PreparedExternalPlanning {
    return Object.freeze({
      locks: structuredClone(locks),

      lockSha256,

      catalogDigest: context.catalogDigest,

      preview: null,

      immediate: result(
        outcome,
        []
      ),

      async execute(): Promise<ExternalPlanningResult> {
        throw new ExternalModelError(
          "EXTERNAL_PLANNING_ALREADY_RESOLVED"
        );
      },
    });
  }

  const proof = independentRejection(
    locks,
    context.admitted
  );

  if (proof) {
    return immediate({
      status: "REJECTED",

      locks,

      rejection: proof.report,

      llmMeta: emptyMeta(),
    });
  }

  const reasons = clarificationReasons(locks);

  const excludedRequired = locks.requiredMpns.some(
    (required) =>
      [...context.admitted.values()].some(
        (entry) =>
          entry.lcsc === "C82942" &&
          mpnKey(entry.candidate.mpn) ===
            mpnKey(required.mpn)
      )
  );

  if (excludedRequired) {
    reasons.push(
      "REQUIRED_MPN_EXCLUDED_BY_PRODUCT_POLICY"
    );
  }

  if (reasons.length > 0) {
    return immediate({
      status: "NEEDS_CLARIFICATION",

      reasons,
      locks,

      llmMeta: emptyMeta(),
    });
  }

  const promptContext: PlannerCatalogContext = {
    ...context,

    promptSummary: context.promptSummary.map(
      (block) => ({
        ...block,

        admittedCandidates:
          block.admittedCandidates.filter(
            (c) => c.lcsc !== "C82942"
          ),
      })
    ),
  };

  const drafts: ExternalRequestDraft[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const prompt = buildPlannerPrompt({
      userText: spec,

      locks,

      catalogCtx: promptContext,

      attempt,

      feedback: plannerGuidance(attempt),
    });

    drafts.push({
      slot: "A",

      purpose: "board-plan",

      attempt,

      prompt,
    });
  }

  const prepared = gateway.prepare(
    lockSha256,
    drafts
  );

  return Object.freeze({
    locks: structuredClone(locks),

    lockSha256,

    catalogDigest: context.catalogDigest,

    preview: prepared.preview,

    immediate: null,

    async execute(
      approvalSha256: string
    ): Promise<ExternalPlanningResult> {
      const execution = prepared.authorize(
        approvalSha256
      );

      const fresh = await loadPlannerCatalogContext();

      externalCheck(
        fresh.catalogDigest === context.catalogDigest,

        "EXTERNAL_CATALOG_CHANGED"
      );

      const freshLocks = extractRequirementLocks(
        spec,
        fresh.admitted
      );

      externalCheck(
        externalDigest({
          schema: "external-requirement-lock-v1",

          policy: EXTERNAL_PLANNER_POLICY,

          catalogDigest: fresh.catalogDigest,

          locks: freshLocks,
        }) === lockSha256,

        "EXTERNAL_LOCK_CHANGED"
      );

      const seen = new Set<string>();

      const feedbackHistory: string[] = [];

      for (let index = 0; index < maxAttempts; index++) {
        let reply;

        try {
          reply = await execution.call(index);
        } catch (error) {
          return result(
            {
              status: "INFRA_ERROR",

              message: externalErrorCode(error),

              locks,

              llmMeta: makeMeta(execution.receipts),
            },

            execution.receipts
          );
        }

        const meta = makeMeta(execution.receipts);

        let decoded: unknown;

        try {
          decoded = parseStrictExternalJson(
            reply.content
          );

          gateway.assertPublicValue(decoded);
        } catch (error) {
          const hash = externalSha256(
            reply.content.trim()
          );

          if (seen.has(hash)) {
            feedbackHistory.push(
              "DUPLICATE_INVALID_RESPONSE"
            );

            break;
          }

          seen.add(hash);

          feedbackHistory.push(
            externalErrorCode(error)
          );

          continue;
        }

        const proposalHash = externalDigest(
          decoded
        );

        if (seen.has(proposalHash)) {
          feedbackHistory.push(
            "DUPLICATE_MODEL_PROPOSAL"
          );

          break;
        }

        seen.add(proposalHash);

        let parsed;

        try {
          parsed = parseAndValidatePlannerOutput(
            JSON.stringify(decoded),

            locks
          );
        } catch {
          feedbackHistory.push(
            "PLAN_SCHEMA_EXCEPTION"
          );

          continue;
        }

        if (!parsed.ok) {
          feedbackHistory.push(
            "PLAN_SCHEMA_OR_SEMANTICS_REJECTED"
          );

          continue;
        }

        if (parsed.kind === "infeasible") {
          if (
            parsed.claim.claims.length > 16 ||
            parsed.claim.claims.some(
              (claim) =>
                claim.explanation.length > 1024 ||
                claim.reqIds.length > 64 ||
                !claim.reqIds.length ||
                !claim.reqIds.every(
                  (id) => locks.items.some(
                    (lock) => lock.reqId === id
                  )
                )
            )
          ) {
            feedbackHistory.push(
              "MODEL_REJECTION_EVIDENCE_INVALID"
            );

            continue;
          }

          const checked = verifyInfeasibleClaim(
            parsed.claim,

            locks,

            context.admitted,

            index + 1
          );

          const independent =
            checked.confirmed && checked.report
              ? independentRejection(
                  locks,

                  context.admitted,

                  checked.report
                )
              : null;

          if (
            independent &&
            checked.report?.violations.some(
              (v) =>
                v.code === independent.proof.code
            )
          ) {
            return result(
              {
                status: "REJECTED",

                rejection: independent.report,

                locks,

                llmMeta: meta,
              },

              execution.receipts
            );
          }

          feedbackHistory.push(
            "MODEL_INFEASIBLE_UNPROVEN"
          );

          continue;
        }

        try {
          const feasible = evaluateExternalPlan(
            parsed.plan,

            locks,

            context,

            meta
          );

          return result(
            feasible,

            execution.receipts
          );
        } catch (error) {
          if (!(error instanceof ExternalModelError)) {
            return result(
              {
                status: "INFRA_ERROR",

                message:
                  "DETERMINISTIC_PLANNER_EXCEPTION",

                locks,

                llmMeta: meta,
              },

              execution.receipts
            );
          }

          feedbackHistory.push(error.code);
        }
      }

      return result(
        {
          status: "SEARCH_EXHAUSTED",

          message:
            "No externally proposed plan passed deterministic validation.",

          feedbackHistory,

          locks,

          llmMeta: makeMeta(execution.receipts),
        },

        execution.receipts
      );
    },
  });
}

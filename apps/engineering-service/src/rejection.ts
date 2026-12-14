import type {
  RequirementLock,
  RejectionReport,
} from "../../runtime/planner.ts";

import type {
  AdmittedCatalog,
} from "../../../packages/device-resolver/src/index.ts";

export interface NumericRejectionProof {
  code:
    | "CURRENT_LIMIT"
    | "PIN_OVERVOLTAGE"
    | "THERMAL_LIMIT"
    | "BOARD_ENVELOPE_UNSAT";

  actual: number;
  limit: number;

  unit: string;
  formula: string;

  reqIds: string[];

  candidates: string[];

  scope:
    | "locked_geometry"
    | "locked_pin_and_verified_catalog"
    | "locked_single_regulator_rating"
    | "admitted_regulator_catalog"
    | "reference_thermal_screen";
}

function normalized(value: string): string {
  return value
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function prove(
  value: NumericRejectionProof
): NumericRejectionProof | null {
  return (
    Number.isFinite(value.actual) &&
    Number.isFinite(value.limit) &&
    value.actual > value.limit &&
    value.reqIds.length > 0
  )
    ? value
    : null;
}

export function proveHeaderEnvelope(
  locks: RequirementLock
): NumericRejectionProof | null {
  const board = locks.boardSize;
  const header = locks.headerConstraints;

  if (!board || !header) return null;

  const edge = locks.edgeClearanceMm?.value ?? 0;

  if (
    !Number.isSafeInteger(header.pinCount) ||
    header.pinCount < 2 ||
    !Number.isFinite(header.pitchMm) ||
    header.pitchMm <= 0 ||
    !Number.isFinite(edge) ||
    edge < 0 ||
    ![board.widthMm, board.heightMm].every(
      (n) => Number.isFinite(n) && n > 0
    )
  ) {
    return null;
  }

  const width = board.widthMm - 2 * edge;
  const height = board.heightMm - 2 * edge;

  const span =
    (header.pinCount - 1) * header.pitchMm;

  if (header.noRotate) {
    return prove({
      code: "BOARD_ENVELOPE_UNSAT",

      actual: span + 2 * edge,
      limit: board.widthMm,

      unit: "mm",

      formula:
        `(${header.pinCount}-1)×` +
        `${header.pitchMm}+2×${edge}`,

      reqIds: [
        board.reqId,
        header.reqId,

        ...(locks.edgeClearanceMm
          ? [locks.edgeClearanceMm.reqId]
          : []),
      ],

      candidates: [],

      scope: "locked_geometry",
    });
  }

  const availableDiagonal =
    width <= 0 || height <= 0
      ? 0
      : Math.hypot(width, height);

  return prove({
    code: "BOARD_ENVELOPE_UNSAT",

    actual: span,
    limit: availableDiagonal,

    unit: "mm",

    formula:
      `(${header.pinCount}-1)×` +
      `${header.pitchMm} > ` +
      `hypot(${width},${height})`,

    reqIds: [
      board.reqId,
      header.reqId,
    ],

    candidates: [],

    scope: "locked_geometry",
  });
}

export function proveDirectOvervoltage(
  locks: RequirementLock,
  admitted: AdmittedCatalog
): NumericRejectionProof | null {
  for (const dc of locks.directConnections) {
    if (
      !Number.isFinite(dc.voltageV) ||
      dc.voltageV <= 0
    ) continue;

    const source = locks.userText.normalize("NFKC");

    const snippet =
      dc.sourceSnippet.normalize("NFKC");

    const index = source.indexOf(snippet);

    if (index < 0) continue;

    const context = source.slice(
      Math.max(0, index - 16),
      index + snippet.length
    );

    if (
      /禁止|不能|不得|不允许|不可|不要|避免|无需|不需要|严禁/.test(
        context
      )
    ) {
      continue;
    }

    const target = normalized(
      dc.targetMpnOrRole
    );

    if (target.length < 5) continue;

    const candidates = [...admitted.values()]
      .filter((entry) => {
        const mpn = normalized(
          entry.candidate.mpn
        );

        return (
          mpn === target ||
          mpn.startsWith(target)
        );
      });

    if (!candidates.length) continue;

    const maxima: number[] = [];

    let complete = true;

    for (const entry of candidates) {
      const pinHint = normalized(dc.pinHint);

      let supplies = entry.candidate.selectors.filter(
        (s) => s.electrical === "power_in"
      );

      if (pinHint === "VDD" || pinHint === "VCC") {
        const named = supplies.filter(
          (s) =>
            [
              s.logical,
              ...s.aliases,
            ].some(
              (alias) =>
                normalized(alias) === pinHint ||
                normalized(alias).startsWith(pinHint)
            )
        );

        if (named.length) supplies = named;
        else {
          complete = false;
          break;
        }
      }

      if (
        !supplies.length ||
        supplies.some(
          (s) =>
            !Number.isFinite(
              s.voltageDomainV?.maxTolerance
            )
        )
      ) {
        complete = false;
        break;
      }

      maxima.push(
        Math.max(
          ...supplies.map(
            (s) =>
              s.voltageDomainV!.maxTolerance
          )
        )
      );
    }

    if (!complete || !maxima.length) continue;

    const limit = Math.max(...maxima);

    const proof = prove({
      code: "PIN_OVERVOLTAGE",

      actual: dc.voltageV,
      limit,

      unit: "V",

      formula:
        `Vdirect=${dc.voltageV}V; ` +
        `max(admitted supply pin tolerance)=${limit}V`,

      reqIds: [dc.reqId],

      candidates: candidates.map(
        (c) => c.lcsc
      ).sort(),

      scope: "locked_pin_and_verified_catalog",
    });

    if (proof) return proof;
  }

  return null;
}

function allowedPackage(
  candidate: readonly string[],
  expected: string
): boolean {
  const key = normalized(expected);

  return candidate.some((pkg) => {
    const actual = normalized(pkg);

    if (key === "SOT23") {
      return actual.startsWith("SOT23");
    }

    return actual === key ||
      actual.startsWith(key);
  });
}

export function proveRegulatorLimits(
  locks: RequirementLock,
  admitted: AdmittedCatalog
): NumericRejectionProof | null {
  const current = locks.continuousCurrentMa;
  const peak = locks.peakCurrentMa;

  if (!current && !peak) return null;

  if (
    /允许并联|可并联|多路分担|均流|分流供电/.test(
      locks.userText.replaceAll("不允许并联", "")
    )
  ) {
    return null;
  }

  const buckForbidden =
    locks.forbiddenFeatures.some(
      (f) =>
        f.feature === "buck" ||
        f.feature === "regulator"
    );

  const explicitSingle =
    /单颗|单个|唯一|只能|仅允许|指定|单级|单路/.test(
      locks.userText
    );

  if (!explicitSingle && !buckForbidden) return null;

  const requestedModels = locks.requiredMpns
    .map((m) => normalized(m.mpn));

  let candidates = [...admitted.values()]
    .filter(
      (e) =>
        e.candidate.regulatorSpec &&
        (
          !buckForbidden ||
          e.candidate.regulatorSpec.topology === "LDO"
        )
    );

  const requestedRegulators = candidates.filter(
    (e) =>
      requestedModels.includes(
        normalized(e.candidate.mpn)
      )
  );

  if (requestedRegulators.length) {
    candidates = requestedRegulators;
  }

  if (locks.allowedPackages.length) {
    candidates = candidates.filter(
      (entry) =>
        locks.allowedPackages.some(
          (p) =>
            allowedPackage(
              entry.candidate.packages,
              p.pkg
            )
        )
    );
  }

  if (!candidates.length) return null;

  const demand = Math.max(
    current?.value ?? 0,
    peak?.value ?? 0
  );

  if (
    !Number.isFinite(demand) ||
    demand <= 0
  ) return null;

  const ratings = candidates.map(
    (c) =>
      c.candidate.regulatorSpec!.maxOutputCurrentMa
  );

  if (
    ratings.every(
      (r) => Number.isFinite(r) && r > 0
    )
  ) {
    const maximum = Math.max(...ratings);

    const proof = prove({
      code: "CURRENT_LIMIT",

      actual: demand,
      limit: maximum,

      unit: "mA",

      formula:
        `Irequired=${demand}mA; ` +
        `max(Irated)=${maximum}mA`,

      reqIds: [
        ...(current ? [current.reqId] : []),
        ...(peak ? [peak.reqId] : []),

        ...locks.allowedPackages.map(
          (p) => p.reqId
        ),
      ],

      candidates: candidates.map(
        (c) => c.lcsc
      ).sort(),

      scope: "admitted_regulator_catalog",
    });

    if (proof) return proof;
  }

  const vin = locks.inputVoltage;
  const ambient = locks.ambientTempC;

  if (
    !vin ||
    !ambient ||
    !current ||
    !buckForbidden ||
    !candidates.every(
      (c) =>
        c.candidate.regulatorSpec!.topology ===
          "LDO"
    )
  ) return null;

  const individualMargins: number[] = [];

  for (const entry of candidates) {
    const reg = entry.candidate.regulatorSpec!;

    const theta = reg.thetaJaCPerW;
    const maximumTj = reg.maxJunctionTempC;

    if (
      theta === undefined ||
      maximumTj === undefined ||
      !Number.isFinite(theta) ||
      !Number.isFinite(maximumTj) ||
      theta <= 0 ||
      !Number.isFinite(reg.voutV) ||
      vin.nominalV <= reg.voutV
    ) {
      return null;
    }

    const limit = Math.min(
      maximumTj,
      locks.maxJunctionTempC?.value ??
        maximumTj
    );

    const lossW =
      (vin.nominalV - reg.voutV) *
      current.value / 1000;

    const tj = ambient.value + lossW * theta;

    individualMargins.push(tj - limit);
  }

  return prove({
    code: "THERMAL_LIMIT",

    actual: Math.min(...individualMargins),
    limit: 0,

    unit: "°C",

    formula:
      "min(Tambient+(Vin_nom-Vout_nom)" +
      "×Icontinuous×thetaJA-TjLimit)",

    reqIds: [
      vin.reqId,
      current.reqId,
      ambient.reqId,

      ...locks.allowedPackages.map(
        (p) => p.reqId
      ),
    ],

    candidates: candidates.map(
      (c) => c.lcsc
    ).sort(),

    scope: "reference_thermal_screen",
  });
}

export function proveLockedSingleRegulatorCurrent(
  locks: RequirementLock,
  admitted: AdmittedCatalog
): NumericRejectionProof | null {
  const continuous = locks.continuousCurrentMa;

  if (
    !continuous ||
    !Number.isFinite(continuous.value) ||
    continuous.value <= 0
  ) return null;

  const required = locks.requiredMpns.filter(
    (req) =>
      [...admitted.values()].some(
        (entry) =>
          entry.candidate.regulatorSpec &&
          normalized(entry.candidate.mpn) ===
            normalized(req.mpn)
      )
  );

  if (required.length !== 1) return null;

  const lock = required[0]!;

  const entries = [...admitted.values()].filter(
    (entry) =>
      entry.candidate.regulatorSpec &&
      normalized(entry.candidate.mpn) ===
        normalized(lock.mpn)
  );

  if (!entries.length) return null;

  const text = locks.userText
    .normalize("NFKC")
    .replace(/\s+/g, "");

  const alternatives = text.replaceAll(
    "不允许并联",
    ""
  );

  if (
    /允许并联|可并联|多颗|多路分担|均流|分别供电|分路供电|分流供电|组合供电|多个稳压器/.test(
      alternatives
    )
  ) {
    return null;
  }

  const clauses = text.split(/[，,。；;！!\n]/u);

  const strictClause = clauses.find((clause) => {
    const match =
      /^(?:必须使用|指定使用|只能使用|仅允许使用|指定)?(?:单颗|一颗|仅一颗)([A-Za-z][A-Za-z0-9_.\/-]*?)(?:稳压器|LDO)?(?:承担|提供|满足|实现)?连续(?:输出|供电|电流)(\d+(?:\.\d+)?)(mA|A)$/i
        .exec(clause);

    if (!match) return false;

    const part = normalized(match[1]!);

    if (part !== normalized(lock.mpn)) {
      return false;
    }

    const ma =
      Number(match[2]) *
      (match[3]!.toLowerCase() === "a"
        ? 1000
        : 1);

    return (
      Number.isFinite(ma) &&
      Math.abs(ma - continuous.value) < 1e-6
    );
  });

  if (!strictClause) return null;

  const ratings = entries.map(
    (e) =>
      e.candidate.regulatorSpec!
        .maxOutputCurrentMa
  );

  if (
    !ratings.every(
      (value) =>
        Number.isFinite(value) &&
        value > 0
    )
  ) return null;

  const maximum = Math.max(...ratings);

  return prove({
    code: "CURRENT_LIMIT",

    actual: continuous.value,
    limit: maximum,

    unit: "mA",

    formula:
      `指定单颗 ${lock.mpn} 连续输出 ` +
      `${continuous.value}mA > ` +
      `额定输出 ${maximum}mA`,

    reqIds: [
      lock.reqId,
      continuous.reqId,
    ],

    candidates: entries
      .map((e) => e.lcsc)
      .sort(),

    scope: "locked_single_regulator_rating",
  });
}

export function independentRejection(
  locks: RequirementLock,
  admitted: AdmittedCatalog,
  plannerReport?: RejectionReport
): {
  report: RejectionReport;
  proof: NumericRejectionProof;
} | null {
  const proof =
    proveHeaderEnvelope(locks) ??
    proveDirectOvervoltage(locks, admitted) ??
    proveLockedSingleRegulatorCurrent(
      locks,
      admitted
    );

  if (!proof) return null;

  const byId = new Map(
    [...admitted.values()].map(
      (e) => [String(e.lcsc), e]
    )
  );

  const evidence = proof.candidates.flatMap(
    (id) =>
      byId.get(id)?.candidate.evidence ?? []
  );

  const report: RejectionReport = {
    status: "REJECTED",

    category:
      proof.code === "BOARD_ENVELOPE_UNSAT"
        ? "constraint"
        : "physical",

    attempts: plannerReport?.attempts ?? 0,

    violations: [{
      code: proof.code,

      reqIds: proof.reqIds,

      blockIds: [],

      formula: proof.formula,
      actual: proof.actual,
      limit: proof.limit,
      unit: proof.unit,

      evidence,

      suggestions: [
        "调整已锁定约束后重新规划。",
      ],
    }],

    excludedCandidates:
      plannerReport?.excludedCandidates ?? [],
  };

  return { report, proof };
}

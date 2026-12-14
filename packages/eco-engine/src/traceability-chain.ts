import type {
  ComponentContract,
  EvidenceRef,
  HardwareContractDocument,
  RuleViolation,
} from "../../contract-ir/src/index.ts";

import type {
  RequirementTraceabilityEntry,
} from "./index.ts";

import type {
  PcbGeometricDiff,
} from "./pcb-diff.ts";

export interface ReportReadback {
  origin: "independent_headless" | "audit_headless";
  formatValidatePassed?: boolean;
  beforeFormatValidatePassed?: boolean;
}

interface LinkedNode {
  id: string;
  refs: string[];
  nets: string[];
}

export interface TraceClause extends LinkedNode {
  kind: "requirement" | "rule" | "rail" | "interface";
  title: string;
  detail: string;
  status: string;
  citationIds: string[];
  rawTargets: string[];
}

export interface TraceCitation extends LinkedNode, EvidenceRef {
  origins: string[];
  clauseIds: string[];
}

export interface TraceComponent extends LinkedNode {
  before: ComponentContract | null;
  after: ComponentContract | null;
  citationIds: string[];
}

export interface TraceMeasurement extends LinkedNode {
  phase: "before" | "after";
  source: string;
  label: string;
  value: string;
  status: "observed" | "passed" | "failed" | "unavailable";
}

export interface TraceEdge {
  from: string;
  to: string;
  relation:
    | "cites"
    | "property_evidence"
    | "targets"
    | "shares_net"
    | "measured_by"
    | "requirement_result";
}

export interface EvidenceTraceabilityGraph {
  schemaVersion: "1.0";
  clauses: TraceClause[];
  citations: TraceCitation[];
  components: TraceComponent[];
  measurements: TraceMeasurement[];
  edges: TraceEdge[];
}

export interface TraceabilityInput {
  contractBefore?: HardwareContractDocument;
  contractAfter: HardwareContractDocument;
  violationsBefore: RuleViolation[];
  violationsAfter: RuleViolation[];
  requirementTraceability?: RequirementTraceabilityEntry[];
  readback?: ReportReadback;
  diff: PcbGeometricDiff;
}

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].filter(Boolean).sort();
}

function componentNets(component: ComponentContract): string[] {
  return sorted([
    ...component.pins.map(
      (pin) =>
        pin.connectedNet.observed ??
        pin.connectedNet.required ??
        ""
    ),
    ...(component.pcbPlacement?.pads ?? []).map(
      (pad) => pad.netName
    ),
  ]);
}

function isEvidenceRef(value: unknown): value is EvidenceRef {
  if (!value || typeof value !== "object") return false;

  const record = value as Record<string, unknown>;

  return (
    typeof record.documentId === "string" &&
    typeof record.quoteOrFormula === "string" &&
    typeof record.sourceType === "string" &&
    [
      "datasheet",
      "user_spec",
      "jlceda_lib",
      "vemre_formula",
      "measured_readback",
    ].includes(record.sourceType)
  );
}

function citationKey(ref: EvidenceRef): string {
  return JSON.stringify([
    ref.sourceType,
    ref.documentId,
    ref.revision ?? null,
    ref.page ?? null,
    ref.sectionOrTable ?? null,
    ref.quoteOrFormula,
  ]);
}

function show(value: number | undefined): string {
  return value === undefined ? "未回读" : String(value);
}

function numberText(
  value: number | null,
  digits = 4
): string {
  return value === null ? "—" : String(Number(value.toFixed(digits)));
}

export function buildEvidenceTraceabilityGraph(
  input: TraceabilityInput
): EvidenceTraceabilityGraph {
  const {
    contractBefore,
    contractAfter,
    violationsBefore,
    violationsAfter,
    requirementTraceability,
    readback,
    diff,
  } = input;

  const clauses: TraceClause[] = [];
  const citations: TraceCitation[] = [];
  const components: TraceComponent[] = [];
  const measurements: TraceMeasurement[] = [];
  const edges: TraceEdge[] = [];

  const citationMap = new Map<string, TraceCitation>();
  const edgeKeys = new Set<string>();

  const beforeMap = new Map(
    (contractBefore?.components ?? []).map(
      (component) => [component.designator, component] as const
    )
  );

  const afterMap = new Map(
    contractAfter.components.map(
      (component) => [component.designator, component] as const
    )
  );

  const allRefs = sorted([
    ...beforeMap.keys(),
    ...afterMap.keys(),
  ]);

  const knownRefs = new Set(allRefs);
  const knownNets = new Set(diff.nets.map((net) => net.netName));

  for (const contract of [contractBefore, contractAfter]) {
    for (const component of contract?.components ?? []) {
      for (const net of componentNets(component)) {
        knownNets.add(net);
      }
    }
  }

  function edge(
    from: string,
    to: string,
    relation: TraceEdge["relation"]
  ): void {
    const key = JSON.stringify([from, to, relation]);

    if (edgeKeys.has(key)) return;

    edgeKeys.add(key);
    edges.push({ from, to, relation });
  }

  function resolveTargets(
    raw: readonly string[],
    explicitRefs: readonly string[] = [],
    explicitNets: readonly string[] = []
  ): Pick<LinkedNode, "refs" | "nets"> {
    const refs = new Set(explicitRefs);
    const nets = new Set(explicitNets);

    for (const target of raw) {
      const tokens = target.split(/[\s,，、;；|]+/u);

      for (const token of tokens) {
        const clean = token.trim();
        if (!clean) continue;

        if (knownRefs.has(clean)) refs.add(clean);
        if (knownNets.has(clean)) nets.add(clean);

        const dot = clean.indexOf(".");

        if (dot > 0) {
          const root = clean.slice(0, dot);

          if (knownRefs.has(root)) {
            refs.add(root);

            const pin = clean.slice(dot + 1);

            for (const component of [
              beforeMap.get(root),
              afterMap.get(root),
            ]) {
              for (const p of component?.pins ?? []) {
                if (p.pinNumber !== pin && p.padNumber !== pin) {
                  continue;
                }

                const net =
                  p.connectedNet.observed ??
                  p.connectedNet.required;

                if (net) nets.add(net);
              }
            }
          }
        }
      }
    }

    return {
      refs: sorted(refs),
      nets: sorted(nets),
    };
  }

  function registerCitation(
    ref: EvidenceRef,
    origin: string,
    owner?: TraceClause | TraceComponent
  ): void {
    const key = citationKey(ref);
    let citation = citationMap.get(key);

    if (!citation) {
      citation = {
        id: `citation-${citations.length + 1}`,
        sourceType: ref.sourceType,
        documentId: ref.documentId,
        ...(ref.revision !== undefined
          ? { revision: ref.revision }
          : {}),
        ...(ref.page !== undefined ? { page: ref.page } : {}),
        ...(ref.sectionOrTable !== undefined
          ? { sectionOrTable: ref.sectionOrTable }
          : {}),
        quoteOrFormula: ref.quoteOrFormula,
        origins: [],
        clauseIds: [],
        refs: [],
        nets: [],
      };

      citationMap.set(key, citation);
      citations.push(citation);
    }

    if (!citation.origins.includes(origin)) {
      citation.origins.push(origin);
    }

    if (!owner) return;

    citation.refs = sorted([...citation.refs, ...owner.refs]);
    citation.nets = sorted([...citation.nets, ...owner.nets]);

    if (!owner.citationIds.includes(citation.id)) {
      owner.citationIds.push(citation.id);
    }

    if ("kind" in owner) {
      if (!citation.clauseIds.includes(owner.id)) {
        citation.clauseIds.push(owner.id);
      }

      edge(owner.id, citation.id, "cites");
    } else {
      edge(citation.id, owner.id, "property_evidence");
    }
  }

  function walk(
    value: unknown,
    path: string,
    owner?: TraceClause | TraceComponent
  ): void {
    if (!value || typeof value !== "object") return;

    if (isEvidenceRef(value)) {
      registerCitation(value, path, owner);
      return;
    }

    if (Array.isArray(value)) {
      value.forEach((entry, index) =>
        walk(entry, `${path}[${index}]`, owner)
      );
      return;
    }

    for (const [key, child] of Object.entries(value)) {
      walk(child, `${path}.${key}`, owner);
    }
  }

  function addClause(
    data: Omit<TraceClause, "id" | "citationIds">
  ): TraceClause {
    const clause: TraceClause = {
      ...data,
      id: `clause-${clauses.length + 1}`,
      citationIds: [],
    };

    clauses.push(clause);
    return clause;
  }

  function addMeasurement(
    data: Omit<TraceMeasurement, "id">
  ): TraceMeasurement {
    const measurement: TraceMeasurement = {
      ...data,
      id: `measurement-${measurements.length + 1}`,
    };

    measurements.push(measurement);
    return measurement;
  }

  for (const designator of allRefs) {
    const before = beforeMap.get(designator);
    const after = afterMap.get(designator);

    const node: TraceComponent = {
      id: `component-${components.length + 1}`,
      refs: [designator],
      nets: sorted([
        ...(before ? componentNets(before) : []),
        ...(after ? componentNets(after) : []),
      ]),
      before: before ? structuredClone(before) : null,
      after: after ? structuredClone(after) : null,
      citationIds: [],
    };

    components.push(node);

    if (before) {
      walk(before, `before.components.${designator}`, node);
    }

    if (after) {
      walk(after, `after.components.${designator}`, node);
    }
  }

  const requirements = new Map(
    [
      ...(contractBefore?.requirements ?? []),
      ...(contractAfter.requirements ?? []),
    ].map((req) => [req.reqId, req] as const)
  );

  const verifiedEntries = new Map(
    (requirementTraceability ?? []).map(
      (entry) => [entry.reqId, entry] as const
    )
  );

  for (const reqId of sorted([
    ...requirements.keys(),
    ...verifiedEntries.keys(),
  ])) {
    const requirement = requirements.get(reqId);
    const result = verifiedEntries.get(reqId);
    const roles = new Set(requirement?.requiredRoles ?? []);

    const roleRefs = allRefs.filter((ref) => {
      const component = afterMap.get(ref) ?? beforeMap.get(ref);
      return component ? roles.has(component.role) : false;
    });

    const targets = result?.targetRefs ?? [];

    const scope = resolveTargets(
      targets,
      [
        ...(requirement?.requiredDesignators ?? []),
        ...roleRefs,
      ],
      requirement?.requiredNets ?? []
    );

    const clause = addClause({
      kind: "requirement",
      title: `${reqId} · ${result?.title ?? requirement?.title ?? ""}`,
      detail:
        result?.specification ??
        requirement?.specification ??
        "",
      status: result
        ? result.verified ? "VERIFIED" : "MISSING"
        : "未提供独立覆盖结果",
      rawTargets: targets,
      ...scope,
    });

    for (const [phase, document] of [
      ["before", contractBefore],
      ["after", contractAfter],
    ] as const) {
      const original = document?.requirements?.find(
        (entry) => entry.reqId === reqId
      );

      if (original) {
        walk(original, `${phase}.requirements.${reqId}`, clause);
      }
    }

    if (result) {
      const measurement = addMeasurement({
        phase: "after",
        source: "requirementTraceability",
        label: `${reqId} · ${result.title}`,
        value: result.measuredEvidence,
        status: result.verified ? "passed" : "failed",
        ...scope,
      });

      edge(clause.id, measurement.id, "requirement_result");
    }
  }

  const comparison = diff.hasPhysicalBefore;

  for (const [phase, violations] of [
    ["before", violationsBefore],
    ["after", violationsAfter],
  ] as const) {
    if (phase === "before" && !comparison) continue;

    violations.forEach((violation, index) => {
      const scope = resolveTargets(
        violation.affectedDesignators,
        violation.affectedDesignators,
        violation.affectedNets
      );

      const clause = addClause({
        kind: "rule",
        title: `${violation.rule} · ${violation.title}`,
        detail: violation.detail,
        status: `${phase === "before" ? "前态" : "当前"} ${violation.severity}`,
        rawTargets: [
          ...violation.affectedDesignators,
          ...violation.affectedNets,
        ],
        ...scope,
      });

      walk(
        violation,
        `${phase}.violations[${index}]`,
        clause
      );
    });
  }

  for (const rail of contractAfter.powerRails) {
    const rawTargets = [
      ...(rail.sourcePinRef ? [rail.sourcePinRef] : []),
      ...rail.loadPinRefs,
    ];

    const clause = addClause({
      kind: "rail",
      title: `电源轨 · ${rail.netName}`,
      detail: [
        `${rail.nominalVoltageV} V`,
        `容差 ±${rail.tolerancePct}%`,
        `峰值 ${rail.maxPeakCurrentMa} mA`,
        `持续 ${rail.continuousCurrentMa ?? "—"} mA`,
        `压降上限 ${rail.maxAllowedDropMv ?? "—"} mV`,
      ].join(" ｜ "),
      status: "契约约束",
      rawTargets,
      ...resolveTargets(rawTargets, [], [rail.netName]),
    });

    walk(rail, `after.powerRails.${rail.netName}`, clause);
  }

  for (const iface of contractAfter.interfaces) {
    const rawTargets = Object.values(iface.endpoints ?? {});

    const clause = addClause({
      kind: "interface",
      title: `${iface.protocol} · ${iface.id}`,
      detail: JSON.stringify({
        nets: iface.nets,
        endpoints: iface.endpoints,
        parameters: iface.parameters,
      }),
      status: "接口契约",
      rawTargets,
      ...resolveTargets(
        rawTargets,
        [],
        Object.values(iface.nets)
      ),
    });

    walk(iface, `after.interfaces.${iface.id}`, clause);
  }

  // Catch EvidenceRef instances in additional contract properties.
  // Keep their original paths without inventing ownership.
  walk(contractBefore, "before");
  walk(contractAfter, "after");
  walk(violationsBefore, "violationsBefore");
  walk(violationsAfter, "violationsAfter");

  for (const [phase, contract] of [
    ["before", contractBefore],
    ["after", contractAfter],
  ] as const) {
    if (!contract?.pcbPhysical) continue;

    const physical = contract.pcbPhysical;
    const dfm = physical.dfm;

    const source =
      readback?.origin === "independent_headless"
        ? "JLCEDA Pro 独立无头回读"
        : readback?.origin === "audit_headless"
          ? "JLCEDA Pro 审计会话回读"
          : "契约物理快照";

    const nativeItems = [
      ["SCH DRC", dfm.nativeSchDrcErrorCount],
      ["PCB DRC", dfm.nativePcbDrcErrorCount],
      ["Ratlines", dfm.unroutedRatlineCount],
    ] as const;

    for (const [label, value] of nativeItems) {
      addMeasurement({
        phase,
        source,
        label,
        value: show(value),
        status: value === undefined
          ? "unavailable"
          : value === 0 ? "passed" : "failed",
        refs: [],
        nets: [],
      });
    }

    const format = phase === "before"
      ? readback?.beforeFormatValidatePassed
      : readback?.formatValidatePassed;

    addMeasurement({
      phase,
      source: "lceda-pro format validate",
      label: "工程流完整性",
      value: format === undefined
        ? "未执行或未提供结果"
        : format ? "PASS" : "FAIL",
      status: format === undefined
        ? "unavailable"
        : format ? "passed" : "failed",
      refs: [],
      nets: [],
    });

    if (physical.outlineBoundsMil) {
      const b = physical.outlineBoundsMil;

      addMeasurement({
        phase,
        source,
        label: "PCB 板框外接矩形",
        value:
          `${numberText((b.maxX - b.minX) * 0.0254)} × ` +
          `${numberText((b.maxY - b.minY) * 0.0254)} mm`,
        status: "observed",
        refs: [],
        nets: [],
      });
    }

    for (const component of contract.components) {
      const placement = component.pcbPlacement;
      if (!placement) continue;

      addMeasurement({
        phase,
        source,
        label: `${component.designator} · 实测中心与焊盘`,
        value: [
          `X=${numberText(placement.xMil)} mil`,
          `Y=${numberText(placement.yMil)} mil`,
          `L${placement.layerId}`,
          `${placement.rotationDeg}°`,
          `${placement.pads.length} pads`,
          placement.pads.map(
            (pad) => `${pad.padNumber}=${pad.netName || "空网"}`
          ).join(" · "),
        ].join(" ｜ "),
        status: "observed",
        refs: [component.designator],
        nets: componentNets(component),
      });
    }

    for (const net of diff.nets) {
      const metrics = net[phase];
      if (!metrics) continue;

      addMeasurement({
        phase,
        source,
        label: `${net.netName || "未分配网络"} · 铜线`,
        value: [
          `${metrics.segmentCount} 段`,
          `最小 ${numberText(metrics.minWidthMil)} mil`,
          `主干 ${numberText(metrics.trunkMinWidthMil)}–${numberText(metrics.trunkMaxWidthMil)} mil`,
          `总铜长 ${numberText(metrics.totalLengthMm)} mm`,
        ].join(" ｜ "),
        status: metrics.segmentCount > 0
          ? "observed"
          : "unavailable",
        refs: [],
        nets: net.netName ? [net.netName] : [],
      });
    }
  }

  for (const distance of diff.padDistances) {
    addMeasurement({
      phase: distance.phase,
      source: "PCB 焊盘中心 XY 投影",
      label:
        `${distance.capacitor}.${distance.capacitorPad} ↔ ` +
        `${distance.owner}.${distance.ownerPad}`,
      value:
        `${numberText(distance.xyDistanceMm, 6)} mm` +
        ` ｜ ${distance.netName}` +
        ` ｜ L${distance.capacitorLayer} → L${distance.ownerLayer}` +
        " ｜ Z 未提供",
      status: "observed",
      refs: [distance.capacitor, distance.owner],
      nets: [distance.netName],
    });
  }

  for (const clause of clauses) {
    for (const component of components) {
      const direct = component.refs.some(
        (ref) => clause.refs.includes(ref)
      );

      const sharesNet = component.nets.some(
        (net) => clause.nets.includes(net)
      );

      if (direct) {
        edge(clause.id, component.id, "targets");
      } else if (sharesNet) {
        edge(clause.id, component.id, "shares_net");
      }
    }
  }

  for (const component of components) {
    for (const measurement of measurements) {
      const direct = component.refs.some(
        (ref) => measurement.refs.includes(ref)
      );

      const netMeasurement =
        measurement.refs.length === 0 &&
        component.nets.some(
          (net) => measurement.nets.includes(net)
        );

      if (direct || netMeasurement) {
        edge(component.id, measurement.id, "measured_by");
      }
    }
  }

  return {
    schemaVersion: "1.0",
    clauses,
    citations,
    components,
    measurements,
    edges,
  };
}

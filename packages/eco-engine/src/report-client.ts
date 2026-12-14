export const REPORT_CLIENT = String.raw`
const D = JSON.parse(
  document.getElementById("vb-report-data").textContent
);

const G = D.graph;

const reduced = window.matchMedia(
  "(prefers-reduced-motion: reduce)"
);

const byId = (id) => document.getElementById(id);

function put(parent, ...children) {
  for (const child of children) {
    if (child === null || child === undefined) continue;

    if (Array.isArray(child)) {
      put(parent, ...child);
    } else if (child instanceof Node) {
      parent.append(child);
    } else {
      parent.append(document.createTextNode(String(child)));
    }
  }

  return parent;
}

function h(tag, className, ...children) {
  const element = document.createElement(tag);

  if (className) element.className = className;

  return put(element, ...children);
}

function show(value) {
  return value === null || value === undefined || value === ""
    ? "—"
    : String(value);
}

function number(value, digits = 3) {
  return typeof value === "number" && Number.isFinite(value)
    ? String(Number(value.toFixed(digits)))
    : "—";
}

function btn(label, action, className = "") {
  const button = h("button", className, label);

  button.type = "button";
  button.addEventListener("click", action);

  return button;
}

function badge(label, tone = "") {
  return h("span", "badge " + tone, label);
}

function table(label, headers, rows) {
  const wrapper = h("div", "table-wrapper");

  wrapper.tabIndex = 0;
  wrapper.setAttribute("role", "region");
  wrapper.setAttribute("aria-label", label);

  const element = h("table");
  const head = h("thead");
  const tr = h("tr");

  for (const header of headers) {
    const th = h("th", "", header);
    th.scope = "col";
    tr.append(th);
  }

  head.append(tr);

  const body = h("tbody");

  for (const row of rows) {
    const line = h("tr");

    for (const value of row) {
      line.append(h("td", "", value));
    }

    body.append(line);
  }

  if (!rows.length) {
    const empty = h("td", "muted", "没有符合当前条件的记录");
    empty.colSpan = headers.length;

    body.append(h("tr", "", empty));
  }

  element.append(head, body);
  wrapper.append(element);

  return wrapper;
}

function details(label, value) {
  return h(
    "details",
    "",
    h("summary", "", label),
    h("pre", "", JSON.stringify(value, null, 2))
  );
}

function announce(text) {
  byId("live").textContent = text;
}

function stage(num, label, count) {
  return h(
    "div",
    "stage",
    h("span", "stage-number", String(num).padStart(2, "0")),
    h("h3", "", label),
    badge(String(count))
  );
}

function kpi(label, value, note, tone = "") {
  return h(
    "div",
    "kpi",
    h("div", "muted", label),
    h("div", "number " + tone, value),
    h("div", "muted", note)
  );
}

const titles = [
  "总览与诊断闭环",
  "PCB 几何 Diff",
  "四级证据追溯",
  "双模型与仲裁",
  "事务回滚实录",
  "BOM 与实拍"
];

const panels = [];
const tabButtons = [];

let activeTab = 0;
let expanded = false;

const supportsFind = "onbeforematch" in document.documentElement;

function activateTab(index, focus = false) {
  if (index < 0 || index >= panels.length) return;

  expanded = false;
  activeTab = index;

  panels.forEach((item, i) => {
    const active = i === index;

    if (active) {
      item.outer.removeAttribute("hidden");
    } else {
      item.outer.setAttribute(
        "hidden",
        supportsFind ? "until-found" : ""
      );
    }

    tabButtons[i].setAttribute("aria-selected", String(active));
    tabButtons[i].tabIndex = active ? 0 : -1;
  });

  if (focus) {
    tabButtons[index].focus();
  }

  if (typeof expandButton !== "undefined") {
    expandButton.setAttribute("aria-pressed", "false");
    expandButton.textContent = "长页全览";
  }
}

titles.forEach((title, index) => {
  const button = btn(title, () => activateTab(index));

  button.id = "tab-" + index;
  button.setAttribute("role", "tab");
  button.setAttribute("aria-controls", "panel-" + index);
  button.setAttribute("aria-selected", String(index === 0));

  button.tabIndex = index === 0 ? 0 : -1;

  button.addEventListener("keydown", (event) => {
    let target = index;

    if (event.key === "ArrowRight") {
      target = (index + 1) % titles.length;
    } else if (event.key === "ArrowLeft") {
      target = (index - 1 + titles.length) % titles.length;
    } else if (event.key === "Home") {
      target = 0;
    } else if (event.key === "End") {
      target = titles.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    activateTab(target, true);
  });

  const outer = h("section");
  const inner = h("div", "panel-inner");

  outer.id = "panel-" + index;
  outer.setAttribute("role", "tabpanel");
  outer.setAttribute("aria-labelledby", button.id);
  outer.tabIndex = 0;

  outer.addEventListener("beforematch", () => {
    activateTab(index);
  });

  inner.append(h("h2", "", title));
  outer.append(inner);

  panels.push({ outer, inner });
  tabButtons.push(button);

  byId("tabs").append(button);
  byId("panels").append(outer);
});

function showAll() {
  expanded = true;

  for (const panel of panels) {
    panel.outer.removeAttribute("hidden");
  }

  expandButton.setAttribute("aria-pressed", "true");
  expandButton.textContent = "返回分栏";
}

const expandButton = btn("长页全览", () => {
  if (expanded) activateTab(activeTab);
  else showAll();
});

let selection = {
  refs: [],
  nets: [],
  id: ""
};

let pcb;
const traceContent = h("div");

function current() {
  return selection;
}

function select(scope, jump = true) {
  selection = {
    refs: [...new Set(scope.refs || [])],
    nets: [...new Set(scope.nets || [])].filter(Boolean),
    id: scope.id || ""
  };

  renderTrace();

  if (jump && pcb) {
    activateTab(1);

    requestAnimationFrame(() => {
      pcb.focusSelection();

      panels[1].outer.scrollIntoView({
        behavior: reduced.matches ? "auto" : "smooth",
        block: "start"
      });
    });
  }
}

function openTrace() {
  renderTrace();
  activateTab(2);

  panels[2].outer.scrollIntoView({
    behavior: reduced.matches ? "auto" : "smooth",
    block: "start"
  });
}

function chips(refs, nets) {
  const group = h("div", "chips");

  for (const ref of [...new Set(refs || [])]) {
    if (!ref) continue;

    group.append(
      btn(ref, () => select({ refs: [ref], nets: [] }), "chip")
    );
  }

  for (const net of [...new Set(nets || [])]) {
    if (!net) continue;

    group.append(
      btn(net, () => select({ refs: [], nets: [net] }), "chip net")
    );
  }

  return group;
}

function scopeButton(node, text) {
  return btn(
    text,
    () => {
      if (node.refs.length || node.nets.length) {
        select(node);
      } else {
        select(node, false);
        openTrace();
      }
    },
    "chip"
  );
}

function verdictLabel(value) {
  return value === true ? "PASS" :
    value === false ? "BLOCKED" : "未提供";
}

function verdictTone(value) {
  return value === true ? "pass" :
    value === false ? "fail" : "warn";
}

function drcTotal(record) {
  return (
    record.nativeSchDrc === null ||
    record.nativePcbDrc === null
  )
    ? null
    : record.nativeSchDrc + record.nativePcbDrc;
}

function transition(a, b) {
  return D.diff.hasPhysicalBefore
    ? show(a) + " → " + show(b)
    : show(b);
}

function zeroTone(value) {
  return value === null ? "warn" :
    value === 0 ? "pass" : "fail";
}

const beforeDrc = D.drc.before;
const afterDrc = D.drc.after;

const blockingBefore =
  beforeDrc.vemreP0 + beforeDrc.vemreP1;

const blockingAfter =
  afterDrc.vemreP0 + afterDrc.vemreP1;

const finalVerdict = D.crossVerification;

const finalModelA =
  finalVerdict.modelA.actualModel || finalVerdict.modelA.modelId;

const finalModelB =
  finalVerdict.modelB.actualModel || finalVerdict.modelB.modelId;

document.title = "VeriBoard · " + D.projectName;

byId("project-meta").textContent =
  D.projectName + " ｜ " +
  finalVerdict.llmMode + " ｜ " +
  finalModelA + " × " + finalModelB +
  " ｜ " + D.generatedAtIso;

put(
  byId("hero-actions"),
  btn("打开 PCB 工作台", () => activateTab(1)),
  btn("查看证据追溯", openTrace),
  expandButton,
  btn("打印 / PDF", () => window.print())
);

put(
  byId("kpis"),
  kpi(
    "Native SCH + PCB DRC",
    transition(drcTotal(beforeDrc), drcTotal(afterDrc)),
    "SCH " + show(afterDrc.nativeSchDrc) +
      " ｜ PCB " + show(afterDrc.nativePcbDrc),
    zeroTone(drcTotal(afterDrc))
  ),
  kpi(
    "VEMRE · P0 / P1",
    transition(blockingBefore, blockingAfter),
    "P2 提示 " + afterDrc.vemreP2,
    zeroTone(blockingAfter)
  ),
  kpi(
    "Ratlines · 未布通飞线",
    transition(beforeDrc.ratlines, afterDrc.ratlines),
    "当前物理快照",
    zeroTone(afterDrc.ratlines)
  ),
  kpi(
    "已执行 ECO",
    D.appliedEco.length,
    D.diff.hasPhysicalBefore
      ? "严格零移动 " + D.diff.summary.exactZeroMove +
        "/" + D.diff.summary.lockEligible
      : "单态版图"
  ),
  kpi(
    D.benchmarkPassed === null ? "仲裁放行门禁" : "Benchmark Gate",
    verdictLabel(
      D.benchmarkPassed === null
        ? finalVerdict.releaseGatePassed
        : D.benchmarkPassed
    ),
    "仲裁结果 " + verdictLabel(finalVerdict.releaseGatePassed),
    verdictTone(
      D.benchmarkPassed === null
        ? finalVerdict.releaseGatePassed
        : D.benchmarkPassed
    )
  )
);

if (
  D.ldoPowerReview &&
  D.ldoPowerReview.hardwareThermalRelease === "HOLD"
) {
  const review = D.ldoPowerReview;

  const warning = review.exceedsReference === true
    ? "持续压差耗散 " +
      number(review.continuousDropLossMw, 3) +
      " mW，超过 " +
      number(review.reference.referenceAmbientC, 2) +
      "°C 下的项目功耗参考值 " +
      number(review.reference.ratedDissipationMw, 3) +
      " mW。"
    : "尚未取得当前装板条件下的完整热降额证明。";

  byId("kpis").after(
    h(
      "div",
      "notice warning",
      h("strong", "", "实物热放行 HOLD ｜ "),
      warning,
      " 基准成绩保留。请在制造前复核器件功耗与温度降额。"
    )
  );
}

function operationTable(label, operations) {
  return table(
    label,
    ["ECO ID", "操作", "目标", "关联违规", "依据", "载荷"],
    operations.map((op) => {
      const ref = op.targetRef.split(".")[0];

      const component = G.components.find(
        (entry) => entry.refs.includes(ref)
      );

      const net = D.diff.nets.find(
        (entry) => entry.netName === op.targetRef
      );

      const target = component
        ? chips([ref], [])
        : net ? chips([], [net.netName]) : op.targetRef;

      return [
        h("code", "", op.opId),
        badge(op.kind),
        target,
        op.addressesViolationIds.join(", ") || "—",
        op.rationale,
        details("查看载荷", op.payload)
      ];
    })
  );
}

function violationKey(v) {
  return JSON.stringify([
    v.rule,
    v.title,
    [...v.affectedDesignators].sort(),
    [...v.affectedNets].sort()
  ]);
}

function renderOverview() {
  const root = panels[0].inner;

  const afterCounts = new Map();

  for (const v of D.violationsAfter) {
    const key = violationKey(v);
    afterCounts.set(key, (afterCounts.get(key) || 0) + 1);
  }

  const rows = [];

  if (D.diff.hasPhysicalBefore) {
    for (const v of D.violationsBefore) {
      const key = violationKey(v);
      const remaining = afterCounts.get(key) || 0;

      if (remaining) afterCounts.set(key, remaining - 1);

      rows.push([
        h("code", "", v.rule),
        badge(v.severity, v.severity === "P2" ? "warn" : "fail"),
        h("div", "", h("strong", "", v.title),
          h("p", "", v.detail)),
        chips(v.affectedDesignators, v.affectedNets),
        remaining
          ? badge("仍检出", "fail")
          : badge("后态未再检出", "pass")
      ]);
    }
  }

  if (D.diff.hasPhysicalBefore) {
    root.append(
      h("h3", "", "修复前诊断与闭环"),
      h("p", "muted",
        "按规则、标题、受影响位号及网络匹配前后状态。"),
      table(
        "前态诊断闭环",
        ["规则", "级别", "工程判据", "涉及对象", "后态复验"],
        rows
      )
    );
  }

  root.append(
    h("h3", "", "当前全部 VEMRE 检出项"),
    D.violationsAfter.length
      ? table(
          "当前 VEMRE 违规",
          ["规则", "级别", "诊断", "对象", "建议"],
          D.violationsAfter.map((v) => [
            h("code", "", v.rule),
            badge(v.severity,
              v.severity === "P2" ? "warn" : "fail"),
            h("div", "",
              h("strong", "", v.title),
              h("p", "", v.detail)),
            chips(v.affectedDesignators, v.affectedNets),
            show(v.suggestedFix)
          ])
        )
      : h("div", "notice", "当前契约的 VEMRE 检出项为 0。")
  );

  root.append(
    h("h3", "", "已执行 ECO · " + D.appliedEco.length + " 项"),
    D.appliedEco.length
      ? operationTable("已执行 ECO", D.appliedEco)
      : h("div", "notice", "当前证据包没有记录已执行 ECO。")
  );

  if (D.requirementTraceability.length) {
    const count = D.requirementTraceability.filter(
      (entry) => entry.verified
    ).length;

    root.append(
      h("h3", "", "需求覆盖 " + count + "/" +
        D.requirementTraceability.length),
      table(
        "需求覆盖明细",
        ["需求", "规格", "测量证据", "结果"],
        D.requirementTraceability.map((entry) => {
          const clause = G.clauses.find(
            (c) =>
              c.kind === "requirement" &&
              c.title.startsWith(entry.reqId + " ·")
          );

          return [
            clause
              ? scopeButton(clause, entry.reqId)
              : entry.reqId,
            entry.specification,
            entry.measuredEvidence,
            badge(
              entry.verified ? "VERIFIED" : "MISSING",
              entry.verified ? "pass" : "fail"
            )
          ];
        })
      )
    );
  }

  root.append(
    h("div", "notice",
      "已归档 " + G.citations.length +
      " 条独立引证、" + G.components.length +
      " 个器件契约、" + G.measurements.length +
      " 项物理与验收观测。"),
    btn("打开四级证据链", openTrace, "primary no-print")
  );
}

function scoped(node) {
  const refs = selection.refs;
  const nets = selection.nets;

  if (!refs.length && !nets.length && !selection.id) {
    return true;
  }

  if (selection.id && node.id === selection.id) {
    return true;
  }

  if (node.refs.some((ref) => refs.includes(ref))) return true;
  if (node.nets.some((net) => nets.includes(net))) return true;

  if (selection.id) {
    if (G.edges.some((edge) =>
      (edge.from === selection.id && edge.to === node.id) ||
      (edge.to === selection.id && edge.from === node.id)
    )) {
      return true;
    }
  }

  if (refs.length && !node.refs.length && node.nets.length) {
    const selectedParts = G.components.filter(
      (c) => c.refs.some((r) => refs.includes(r))
    );

    if (selectedParts.some((c) =>
      c.nets.some((n) => node.nets.includes(n))
    )) {
      return true;
    }
  }

  return false;
}

function triRow(label, tri) {
  return [
    label,
    show(tri && tri.required),
    show(tri && tri.observed),
    show(tri && tri.proposed)
  ];
}

function componentContract(node) {
  const c = node.after || node.before;
  const wrapper = h("details");

  wrapper.append(
    h("summary", "",
      c.designator + " · " +
      show(c.mpn.observed || c.mpn.required) +
      " · " + c.role)
  );

  wrapper.append(
    chips(node.refs, node.nets),
    table(
      "器件三态契约 " + c.designator,
      ["属性", "Required", "Observed", "Proposed"],
      [
        triRow("MPN", c.mpn),
        triRow("LCSC", c.lcscPartNumber),
        triRow("封装", c.footprintName),
        triRow("标称值", c.valueText)
      ]
    )
  );

  const specs = [
    ["库别", c.assemblyTier],
    ["库存", c.stockCount],
    ["单价 RMB", c.unitPriceRmb],
    ["最大电流 mA", c.maxCurrentDrawMa],
    ["电阻规格", c.resistorSpec],
    ["电容规格", c.capacitorSpec],
    ["电感规格", c.inductorSpec],
    ["稳压器规格", c.regulatorSpec],
    ["MCU 约束", c.mcuSpec],
    ["USB 约束", c.usbSpec]
  ].filter((entry) => entry[1] !== undefined);

  if (specs.length) {
    wrapper.append(
      table(
        "器件电气与供应属性 " + c.designator,
        ["属性", "契约参数"],
        specs.map(([name, value]) => [
          name,
          typeof value === "object"
            ? h("pre", "", JSON.stringify(value, null, 2))
            : show(value)
        ])
      )
    );
  }

  wrapper.append(
    table(
      "引脚网络与电压域 " + c.designator,
      [
        "Pin / Pad", "逻辑功能", "电气类型",
        "Required", "Observed", "Proposed", "电压域"
      ],
      c.pins.map((pin) => [
        pin.pinNumber + " / " + pin.padNumber,
        pin.logicalName,
        pin.electricalType,
        pin.connectedNet.required === ""
          ? "空网"
          : show(pin.connectedNet.required),
        pin.connectedNet.observed === ""
          ? "空网"
          : show(pin.connectedNet.observed),
        show(pin.connectedNet.proposed),
        pin.voltageDomainV
          ? JSON.stringify(pin.voltageDomainV)
          : "—"
      ])
    )
  );

  if (node.before && node.after && D.diff.hasPhysicalBefore) {
    wrapper.append(
      details("查看完整前态器件契约", node.before)
    );
  }

  wrapper.append(
    btn(
      "定位 " + c.designator,
      () => select({ refs: node.refs, nets: [] }),
      "primary no-print"
    )
  );

  if (selection.refs.includes(c.designator)) {
    wrapper.open = true;
  }

  return wrapper;
}

function renderTrace() {
  traceContent.replaceChildren();

  const clauses = G.clauses.filter(scoped);
  const components = G.components.filter(scoped);

  const citationIds = new Set([
    ...clauses.flatMap((c) => c.citationIds),
    ...components.flatMap((c) => c.citationIds)
  ]);

  const citations = G.citations.filter(
    (c) => scoped(c) || citationIds.has(c.id)
  );

  const measurements = G.measurements.filter(
    (m) => scoped(m) || (!m.refs.length && !m.nets.length)
  );

  const controls = h("div", "toolbar no-print");

  controls.append(
    btn("显示全部证据", () => {
      selection = { refs: [], nets: [], id: "" };
      renderTrace();
      if (pcb) pcb.refreshSelection(false);
    }),
    btn("在 PCB 中定位", () => select(selection), "primary"),
    chips(selection.refs, selection.nets)
  );

  traceContent.append(
    controls,
    h("div", "notice",
      "点击条款、引证、位号或网络定位 PCB。共网关系仅说明网络关联，未据此判定器件功能或去耦归属。")
  );

  traceContent.append(
    stage(1, "需求与规则条款", clauses.length),
    table(
      "需求与规则条款",
      ["类型", "条款", "约束与依据", "对象", "状态", "引证"],
      clauses.map((c) => [
        c.kind,
        scopeButton(c, c.title),
        c.detail,
        h("div", "",
          chips(c.refs, c.nets),
          c.rawTargets.length
            ? h("small", "", c.rawTargets.join(" · "))
            : null),
        badge(c.status,
          /MISSING|P0|P1/.test(c.status)
            ? "fail"
            : /VERIFIED/.test(c.status) ? "pass" : ""),
        c.citationIds.length
          ? String(c.citationIds.length)
          : "未提供直接引证"
      ])
    )
  );

  traceContent.append(
    stage(2, "原厂手册与物理公式引证", citations.length),
    table(
      "证据引证",
      ["来源", "文档 / 修订", "页码 / 条款", "原文或公式", "关联目标", "来源路径"],
      citations.map((c) => [
        c.sourceType,
        h("div", "",
          scopeButton(c, c.documentId),
          h("div", "muted", show(c.revision))),
        [
          c.page === undefined ? "" : "p." + c.page,
          c.sectionOrTable || ""
        ].filter(Boolean).join(" · ") || "—",
        c.quoteOrFormula,
        chips(c.refs, c.nets),
        details("证据来源 " + c.origins.length, c.origins)
      ])
    )
  );

  traceContent.append(
    stage(3, "器件三态契约绑定", components.length),
    h("p", "muted",
      "三态中的空白项表示该状态没有提供。库别及额定参数按现有契约原值展示。")
  );

  for (const component of components) {
    traceContent.append(componentContract(component));
  }

  traceContent.append(
    stage(4, "原生回读与实测几何", measurements.length),
    table(
      "独立回读与实测证据",
      ["阶段", "来源", "测量对象", "实测结果", "状态", "定位"],
      measurements.map((m) => [
        m.phase === "before" ? "Before" : "After",
        m.source,
        scopeButton(m, m.label),
        m.value,
        badge(
          m.status,
          m.status === "passed" ? "pass" :
          m.status === "failed" ? "fail" :
          m.status === "unavailable" ? "warn" : ""
        ),
        chips(m.refs, m.nets)
      ])
    ),
    h("div", "notice warning",
      "焊盘距离采用实际 XY 中心坐标。当前契约未提供 Z 层距、完整回流路径及焊盘外形，不能将该数值解释为三维回路长度。")
  );
}

function proposalCard(label, proposal, fallback) {
  const model = proposal || fallback;
  const mode = model.llmMode || finalVerdict.llmMode;

  const cached = model.fromCache === true
    ? "CACHE HIT"
    : model.fromCache === false
      ? "非缓存返回"
      : "缓存状态未提供";

  const card = h("article", "card");

  card.append(
    h("h3", "", label),
    h("div", "flex",
      badge(model.provider),
      badge(mode, mode === "off" ? "warn" : ""),
      badge(cached, model.fromCache === true ? "pass" : "")),
    h("h3", "mono", model.actualModel || model.modelId),
    h("p", "muted", "请求指纹 " +
      (model.requestHash
        ? model.requestHash.slice(0, 20)
        : "未提供")),
    h("p", "muted",
      "记录调用耗时 " +
      (model.latencyMs === undefined
        ? "未提供"
        : number(model.latencyMs, 2) + " ms"))
  );

  if (proposal) {
    card.append(
      h("h4", "", "独立标记规则"),
      h("div", "chips",
        proposal.flaggedRules.length
          ? proposal.flaggedRules.map((rule) => badge(rule))
          : h("span", "muted", "未标记规则")),
      h("h4", "", "审查笔记")
    );

    const list = h("ul");

    for (const note of proposal.notes) {
      list.append(h("li", "", note));
    }

    card.append(
      list,
      h("p", "muted",
        "该审查方直接提出 ECO " +
        proposal.proposedEco.length + " 项")
    );
  } else {
    card.append(
      h("div", "notice",
        "当前证据只包含仲裁汇总，未提供独立原始提案。")
    );
  }

  return card;
}

function renderModels() {
  const root = panels[3].inner;

  const context = D.blindAuditContext;

  const verdict = context
    ? context.verdict
    : D.crossVerification;

  const proposals = D.dualModelProposals;

  const a = proposals && proposals.proposalA;
  const b = proposals && proposals.proposalB;

  const phase = context
    ? ({
        pre_eco: "ECO 前独立审查",
        post_synthesis: "综合后独立审查",
        audit: "当前工程审查"
      })[context.phase]
    : "审查阶段未提供";

  root.append(
    h("p", "muted",
      phase + " ｜ 仲裁时间 " + verdict.timestampIso),
    h("div", "notice",
      verdict.llmMode === "off"
        ? "确定性离线模式。两栏展示 VEMRE 检查与安全仲裁，实际 LLM 调用为 0。"
        : "独立盲审与确定性证据仲裁。模型意见保留原始分歧，最终放行另行判断。")
  );

  if (verdict.llmMode === "replay") {
    root.append(
      h("p", "muted",
        "回放模式的模型耗时来自历史录制，未将历史调用耗时计为本次离线回放耗时。")
    );
  }

  root.append(
    h("div", "pair",
      proposalCard("审查 A", a, verdict.modelA),
      proposalCard("审查 B", b, verdict.modelB))
  );

  const deterministic = context
    ? new Set(context.violations.map((v) => v.rule))
    : null;

  const rules = [
    ...new Set([
      ...(a ? a.flaggedRules : []),
      ...(b ? b.flaggedRules : []),
      ...verdict.consensusRules,
      ...verdict.disagreements.map((d) => d.ruleOrTarget),
      ...(deterministic ? [...deterministic] : [])
    ])
  ].sort();

  function modelStance(proposal, rule, key) {
    if (proposal) {
      return proposal.flaggedRules.includes(rule)
        ? badge("FLAGGED", "warn")
        : badge("CLEAR");
    }

    const disagreement = verdict.disagreements.find(
      (entry) => entry.ruleOrTarget === rule
    );

    if (disagreement) return disagreement[key];

    if (verdict.consensusRules.includes(rule)) {
      return badge("FLAGGED", "warn");
    }

    return "未提供";
  }

  root.append(
    h("h3", "", "三方对齐矩阵"),
    table(
      "双模型与确定性物理仲裁",
      ["规则", "审查 A", "审查 B", "VEMRE", "共识", "仲裁决定"],
      rules.map((rule) => {
        const ds = verdict.disagreements.filter(
          (d) => d.ruleOrTarget === rule
        );

        return [
          h("code", "", rule),
          modelStance(a, rule, "modelAStance"),
          modelStance(b, rule, "modelBStance"),
          deterministic
            ? deterministic.has(rule)
              ? badge("触发", "fail")
              : badge("未触发")
            : "未提供逐条结果",
          verdict.consensusRules.includes(rule)
            ? badge("双边标记", "warn")
            : "—",
          ds.length
            ? ds.map((d) => h("div", "",
                badge(d.arbiterDecision),
                h("p", "", d.rationale)))
            : "无分歧记录"
        ];
      })
    )
  );

  root.append(
    h("h3", "", "完整分歧记录 · " +
      verdict.disagreements.length),
    table(
      "模型分歧",
      ["主题 / 对象", "审查 A", "审查 B", "裁决", "物理依据"],
      verdict.disagreements.map((d) => [
        d.topic + " / " + d.ruleOrTarget,
        d.modelAStance,
        d.modelBStance,
        badge(d.arbiterDecision,
          d.arbiterDecision === "escalated_human_review"
            ? "warn" : ""),
        d.rationale
      ])
    )
  );

  root.append(
    h("h3", "", "安全门禁拒绝的操作 · " +
      verdict.rejectedEcoOps.length),
    verdict.rejectedEcoOps.length
      ? table(
          "拒绝的 ECO 操作",
          ["操作", "目标", "拦截理由", "原操作"],
          verdict.rejectedEcoOps.map((entry) => [
            entry.op.kind,
            entry.op.targetRef,
            entry.reason,
            details(entry.op.opId, entry.op)
          ])
        )
      : h("div", "notice",
          "本次正式仲裁没有记录被拒绝的 ECO 操作。")
  );

  root.append(
    h("h3", "", "获批 ECO 计划 · " +
      verdict.approvedEcoPlan.length),
    operationTable("获批 ECO", verdict.approvedEcoPlan),
    h("div", "notice",
      "仲裁时确定性违规 " + verdict.deterministicViolationCount +
      " 项 ｜ 当时放行 " +
      verdictLabel(verdict.releaseGatePassed) +
      " ｜ 最终放行 " +
      verdictLabel(finalVerdict.releaseGatePassed) +
      " ｜ 已执行 " + D.appliedEco.length + " 项")
  );
}

function digestCell(file) {
  if (!file) return "缺失";

  return h(
    "div",
    "",
    h("div", "muted", file.sizeBytes + " bytes"),
    h("code", "hash", file.sha256)
  );
}

function renderRollback() {
  const root = panels[4].inner;
  const audit = D.rollbackAudit;

  if (!audit) {
    root.append(
      h("div", "notice",
        D.mode === "synthesis"
          ? "本次为正向综合，没有执行故障回滚演练。"
          : "本次证据包未附带事务故障演练记录。")
    );
    return;
  }

  const same =
    audit.baselineTreeSha256 === audit.restoredTreeSha256;

  const changed =
    audit.baselineTreeSha256 !== audit.corruptedTreeSha256;

  const passed =
    same &&
    changed &&
    audit.byteExactVerified &&
    audit.cleanupVerified;

  const steps = [
    [
      "01 · 基线取证",
      audit.baselineFiles.length + " 个文件",
      "递归扫描工程副本"
    ],
    [
      "02 · 创建快照",
      "目录级完整复制",
      "快照文件清单与基线复核"
    ],
    [
      "03 · 故障注入",
      "+" + audit.injectedBytes + " bytes",
      audit.corruptedRelativePath
    ],
    [
      "04 · 自动回滚",
      passed ? "BYTE-EXACT" : "FAILED",
      "恢复并逐文件复算 SHA-256"
    ]
  ];

  root.append(
    h("div", "flex spread",
      badge(passed ? "BYTE-EXACT VERIFIED" : "FAILED",
        passed ? "pass" : "fail"),
      h("span", "mono",
        "完整演练耗时 " + number(audit.durationMs, 3) + " ms")),
    h("div", "timeline",
      steps.map(([title, value, note]) =>
        h("div", "card",
          h("h3", "", title),
          h("strong", "", value),
          h("p", "muted", note)))),
    h("div", "notice",
      "故障注入在临时工程副本中执行。原工程没有被演练写入。"),
    h("div", "notice warning",
      "故障门禁 " + audit.gateTriggered +
      "。本地记录头检查与正式工程原生 format validate 分别取证。")
  );

  if (audit.safetyGate) {
    root.append(
      h("h3", "", "安全不变量实测拦截"),
      h("div", "card",
        badge(audit.safetyGate.operation.kind, "fail"),
        chips([audit.safetyGate.operation.targetRef], []),
        h("p", "", audit.safetyGate.reason),
        h("p", "muted",
          "删除请求已被安全判据拒绝。文件损坏由独立的隔离故障注入产生。"),
        details("被拦截的演练操作", audit.safetyGate.operation))
    );
  }

  root.append(
    h("h3", "", "三态目录 SHA-256"),
    table(
      "目录哈希三态对账",
      ["阶段", "Tree SHA-256", "关系"],
      [
        [
          "Baseline",
          h("code", "hash", audit.baselineTreeSha256),
          "基线"
        ],
        [
          "Corrupted",
          h("code", "hash", audit.corruptedTreeSha256),
          badge(changed ? "确实改变" : "未改变",
            changed ? "warn" : "fail")
        ],
        [
          "Restored",
          h("code", "hash", audit.restoredTreeSha256),
          badge(same ? "完全一致" : "不一致",
            same ? "pass" : "fail")
        ]
      ]
    )
  );

  const corrupted = new Map(
    audit.corruptedFiles.map((f) => [f.relativePath, f])
  );

  const restored = new Map(
    audit.restoredFiles.map((f) => [f.relativePath, f])
  );

  root.append(
    h("h3", "", "逐文件字节与 SHA-256 对账"),
    table(
      "回滚文件级对账",
      ["相对路径", "Baseline", "Corrupted", "Restored", "复验"],
      audit.baselineFiles.map((file) => {
        const damaged = corrupted.get(file.relativePath);
        const recovered = restored.get(file.relativePath);

        const verified =
          recovered &&
          recovered.sha256 === file.sha256 &&
          recovered.sizeBytes === file.sizeBytes;

        return [
          h("div", "",
            h("code", "", file.relativePath),
            damaged && damaged.sha256 !== file.sha256
              ? badge("污染文件", "warn")
              : null),
          digestCell(file),
          digestCell(damaged),
          digestCell(recovered),
          badge(verified ? "MATCH" : "FAIL",
            verified ? "pass" : "fail")
        ];
      })
    ),
    h("p", "muted",
      "目录摘要采用相对路径字典序排列的 [path,sizeBytes,sha256] 数组，按 UTF-8 JSON 编码后计算 SHA-256。"),
    h("p", "muted",
      "本证据验证文件内容，不涉及断电原子性、文件系统 ACL 和时间戳恢复。")
  );
}

function money(value) {
  return typeof value === "number"
    ? "¥" + value.toFixed(2)
    : "—";
}

function shot(name, path, available) {
  const figure = h("figure", "shot");

  if (available) {
    const img = h("img");

    img.src = path;
    img.alt = name;

    img.addEventListener("error", () => {
      img.replaceWith(
        h("div", "notice warning",
          "本地快照缺失或无法解码")
      );
    });

    figure.append(img);
  } else {
    figure.append(
      h("div", "notice", "本次未导出相应快照")
    );
  }

  figure.append(h("figcaption", "", name));

  return figure;
}

function renderManufacturing() {
  const root = panels[5].inner;
  const cost = D.bomCostComparison;

  if (D.ldoPowerReview) {
    const r = D.ldoPowerReview;
    const ref = r.reference;

    root.append(
      h("h3", "", "独立 LDO 功耗复核"),
      h("div", "notice warning",
        "实物热放行 HOLD。以下压差耗散暂未计入静态电流，" +
        "峰值耗散还需要结合脉冲持续时间与瞬态热阻判断。"),
      table(
        "LDO 功率耗散与参考限值",
        ["指标", "数值", "证据口径"],
        [
          [
            "目标器件",
            show(r.targetMpn) + " / " + show(r.targetLcsc),
            "独立回读器件身份"
          ],
          [
            "持续负载压差耗散",
            number(r.continuousDropLossMw, 3) + " mW",
            r.formula
          ],
          [
            "峰值压差耗散",
            number(r.peakDropLossMw, 3) + " mW",
            "瞬时压差功率"
          ],
          [
            "项目功耗参考值",
            ref
              ? number(ref.ratedDissipationMw, 3) +
                " mW @ " +
                number(ref.referenceAmbientC, 2) + "°C"
              : "未提供",
            ref ? ref.source : "缺少适用参考资料"
          ],
          [
            "目标环境",
            number(r.ambientC, 2) + "°C",
            "当前工程负载契约"
          ],
          [
            "复核状态",
            badge(
              r.status,
              r.exceedsReference === true ? "fail" : "warn"
            ),
            "尚未完成当前 PCB 的温度降额核验"
          ]
        ]
      )
    );
  }

  if (cost) {
    root.append(
      h("h3", "", cost.batchSizeBoards +
        " 片 · BOM 与 SMT 整单冻结快照核算"),
      h("div", "kpis",
        kpi("原整单", money(cost.beforeTotalRmb),
          "缺料 " + cost.stockoutBeforeCount),
        kpi("新整单", money(cost.afterTotalRmb),
          "缺料 " + cost.stockoutAfterCount),
        kpi("净节省", money(cost.netSavingsRmb),
          number(cost.savingsPct, 2) + "%",
          cost.netSavingsRmb >= 0 ? "pass" : "warn"),
        kpi("上料费变化",
          money(cost.beforeFeederFeeRmb) + " → " +
          money(cost.afterFeederFeeRmb),
          "节省 " + money(cost.feederFeeSavingsRmb))
      )
    );

    if (cost.capabilityDelta) {
      const c = cost.capabilityDelta;

      root.append(
        h("h3", "", "带载能力与热包络披露"),
        h("p", "", c.disclosureNote),
        table(
          "器件能力变化",
          ["指标", "原器件", "替代器件", "系统需求与裕量"],
          [
            [
              "型号",
              c.sourceMpn,
              c.targetMpn,
              badge(
                c.loadEnvelopePreserved
                  ? "原基准负载判定通过"
                  : "原基准负载判定失败",
                c.loadEnvelopePreserved ? "pass" : "fail"
              )
            ],
            [
              "额定输出电流",
              c.sourceRatedCurrentMa + " mA",
              c.targetRatedCurrentMa + " mA",
              "峰值 " + c.systemPeakDemandMa +
              " mA · " + number(c.peakCurrentMarginRatio, 3) +
              "× / 持续 " + c.systemContinuousDemandMa +
              " mA · " + number(c.continuousCurrentMarginRatio, 3) + "×"
            ],
            [
              "输入耐压",
              "—",
              c.targetVinMaxV + " V",
              "最坏输入 " + c.worstCaseVinMaxV +
              " V / 裕量 " + c.vinHeadroomV + " V"
            ],
            [
              "热筛查",
              "—",
              "θJA " + show(c.targetThetaJaCPerW) +
              " °C/W · Tj " + c.worstCaseTjAt40C + " °C",
              "环境 " + c.worstCaseAmbientTempC +
              " °C / 上限 " + c.maxAllowedTjC + " °C"
            ]
          ]
        )
      );
    }

    root.append(
      table(
        "BOM 迁移清单",
        ["位号", "迁移等级", "原料号", "替代料号", "说明"],
        cost.lineItems.map((item) => [
          chips(item.designators, []),
          badge(item.migrationLevel),
          item.beforeMpn + " / " + item.beforeLcsc +
            " / " + item.beforeTier,
          item.afterMpn + " / " + item.afterLcsc +
            " / " + item.afterTier,
          item.note
        ])
      ),
      h("div", "notice warning",
        "当前金额来自工程冻结供应快照，不构成实时采购或生产订单报价。")
    );
  }

  root.append(
    h("h3", "", "制造文件导出状态"),
    h("div", "chips",
      badge("BOM " + (D.assets.bom ? "已导出" : "未导出"),
        D.assets.bom ? "pass" : "warn"),
      badge("CPL " + (D.assets.cpl ? "已导出" : "未导出"),
        D.assets.cpl ? "pass" : "warn"),
      badge("Gerber " + (D.assets.gerber ? "已导出" : "未导出"),
        D.assets.gerber ? "pass" : "warn")),
    h("h3", "", "JLCEDA Pro 原生实拍"),
    h("div", "pair",
      shot(
        "当前原理图",
        "screenshots/schematic.png",
        D.assets.schematic
      ),
      shot(
        "当前 PCB",
        "screenshots/pcb.png",
        D.assets.pcb
      ))
  );

  if (D.diff.hasPhysicalBefore) {
    root.append(
      h("div", "pair",
        shot(
          "修复前原理图",
          "screenshots/schematic-before.png",
          D.assets.schematicBefore
        ),
        shot(
          "修复前 PCB",
          "screenshots/pcb-before.png",
          D.assets.pcbBefore
        ))
    );
  }
}

renderOverview();

pcb = createPcbWorkbench({
  D,
  h,
  put,
  btn,
  table,
  chips,
  badge,
  number,
  show,
  select,
  current,
  openTrace,
  announce,
  reduced
});

panels[1].inner.append(pcb.root);
panels[2].inner.append(traceContent);

renderTrace();
renderModels();
renderRollback();
renderManufacturing();

activateTab(0);

let printState = null;

window.addEventListener("beforeprint", () => {
  if (printState) return;

  printState = {
    tab: activeTab,
    expanded,
    selection,
    open: [...document.querySelectorAll("details")]
      .map((node) => node.open)
  };

  selection = { refs: [], nets: [], id: "" };
  renderTrace();
  showAll();

  pcb.refreshSelection(false);
  pcb.fit();

  for (const item of document.querySelectorAll("details")) {
    item.open = true;
  }
});

window.addEventListener("afterprint", () => {
  if (!printState) return;

  const saved = printState;
  printState = null;

  selection = saved.selection;
  renderTrace();

  const allDetails = [...document.querySelectorAll("details")];

  allDetails.forEach((node, index) => {
    node.open = saved.open[index] || false;
  });

  if (saved.expanded) showAll();
  else activateTab(saved.tab);

  pcb.refreshSelection(false);
});

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    selection = { refs: [], nets: [], id: "" };
    renderTrace();
    pcb.focusSelection();
  }
});
`;

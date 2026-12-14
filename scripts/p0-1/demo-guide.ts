export const GUIDE_STYLE = String.raw`
.guide {
  --g-night: #071c2c;
  --g-line: #d8e4ec;
  --g-teal: #006b67;
  --g-muted: #50667a;
  margin-bottom: 24px;
}

.guide-top {
  padding: clamp(20px, 3vw, 38px);
  border-radius: 20px;
  color: #f2fbff;
  background:
    radial-gradient(ellipse at 95% 8%, #12555e, transparent 55%),
    linear-gradient(122deg, #071828, #10334b);
}

.guide-brand {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 22px;
}

.guide-brand strong {
  font-size: 20px;
  letter-spacing: .4px;
}

.guide-record {
  font: 600 13px/1.65 system-ui, "Microsoft YaHei", sans-serif;
  color: #8cf3df;
}

.guide-top h1 {
  font-size: clamp(28px, 4.3vw, 53px);
  line-height: 1.18;
  margin-bottom: 13px;
}

.guide-lead {
  color: #cce3ef;
  font-size: clamp(14px, 1.3vw, 18px);
  max-width: 930px;
}

.guide-metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-top: 23px;
}

.guide-metric {
  background: #ffffff0d;
  border: 1px solid #ffffff26;
  border-radius: 12px;
  padding: 16px;
  min-width: 0;
}

.guide-metric div {
  color: #c9dfe9;
  font-size: 13px;
}

.guide-metric strong {
  display: block;
  font-size: clamp(22px, 2.5vw, 36px);
  line-height: 1.3;
  margin: 6px 0;
  font-variant-numeric: tabular-nums;
}

.guide-metric.good strong { color: #7df2ce; }
.guide-metric.bad strong { color: #ffb8a8; }

.guide-metric small { color: #c0d6e1; }

.guide-main {
  display: grid;
  grid-template-columns: minmax(240px, .85fr) minmax(0, 2fr);
  gap: 16px;
  margin: 16px 0;
}

.guide-list,
.guide-detail {
  border: 1px solid var(--g-line);
  background: white;
  border-radius: 16px;
  padding: clamp(16px, 2vw, 26px);
  min-width: 0;
}

.guide-list h2,
.guide-detail h2 {
  line-height: 1.4;
}

.guide-choice {
  display: block;
  width: 100%;
  padding: 13px 14px;
  margin: 8px 0;
  text-align: left;
  border-radius: 10px;
  line-height: 1.4;
}

.guide-choice strong,
.guide-choice small {
  display: block;
}

.guide-choice small {
  margin-top: 5px;
  color: #4b6175;
}

.guide-choice[aria-pressed="true"] {
  border-color: #16877b;
  color: #00584d;
  background: #e9faf5;
}

.guide-measure {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 10px;
  margin: 13px 0;
  font-variant-numeric: tabular-nums;
}

.guide-measure strong {
  font: 700 clamp(21px, 2.6vw, 37px)/1.35 var(--mono);
  overflow-wrap: anywhere;
}

.guide-old { color: #a03939; }
.guide-new { color: #08734d; }

.guide-explain {
  max-width: 950px;
  color: #314a60;
  font-size: 15px;
}

.guide-context {
  color: #526579;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.guide-picture {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
  overflow: hidden;
  align-items: center;
  margin-top: 12px;
  padding: 9px;
  border-radius: 11px;
  background: #071b2d;
}

.guide-picture img {
  display: block;
  width: 100%;
  height: clamp(125px, 19vh, 240px);
  object-fit: contain;
}

.guide-picture figcaption {
  max-width: 150px;
  padding: 5px 10px;
  color: #d9f2ff;
  font-size: 13px;
}

.guide-picture figure {
  margin: 0;
}

.guide-bottom {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 9px;
}

.guide-bottom button,
.guide-detail .toolbar button {
  min-height: 44px;
}

.guide-back {
  position: sticky;
  top: 0;
  z-index: 9;
  padding: 7px 10px;
  margin-bottom: 10px;
  background: #eef3f8f5;
  border-bottom: 1px solid #cfdeea;
}

.guide-back button {
  min-height: 38px;
}

.guide-back span {
  margin-left: 12px;
  color: #4e6275;
  font-size: 12px;
}

#panels > section {
  scroll-margin-top: 80px;
}

.guide-target {
  background: #fff2c9 !important;
}

.guide-limit {
  margin-top: 12px;
  font-size: 13px;
  color: #4e6275;
}

.guide .warning {
  margin-bottom: 0;
}

@media (max-width: 980px) {
  .guide-main { grid-template-columns: 1fr; }

  #guide-choices {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  .guide-choice { margin: 0; }
}

@media (max-width: 700px) {
  .guide-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  .guide-metric { padding: 11px; }
  .guide-metric div { font-size: 12px; }

  .guide-picture {
    grid-template-columns: 1fr;
  }

  .guide-picture figcaption {
    max-width: none;
  }

  .guide-back span { display: none; }
}

@media (max-width: 420px) {
  #guide-choices { grid-template-columns: 1fr; }
}

@media print {
  .guide-top {
    background: white;
    color: #12243a;
    border: 1px solid #adc1d3;
  }

  .guide-record,
  .guide-lead,
  .guide-metric div,
  .guide-metric small,
  .guide-metric.good strong,
  .guide-metric.bad strong {
    color: #12243a;
  }

  .guide-list,
  .guide-picture,
  .guide-back {
    display: none;
  }

  .guide-main {
    grid-template-columns: 1fr;
  }

  .guide-metric {
    border: 1px solid #adc1d3;
  }
}
`;

export const GUIDE_HTML = String.raw`
<section class="guide" id="guide" aria-labelledby="guide-title">
  <div class="guide-top">
    <div class="guide-brand">
      <strong>VeriBoard · 真源造板</strong>
      <span class="guide-record">
        已录制真实工程证据（JLCEDA Pro v4.1.128 真机实测产物 ·
        免安装离线交互演示，非现场实时执行）
      </span>
    </div>

    <h1 id="guide-title" tabindex="-1">
      DRC 零错误，这块板就能放心打样吗？
    </h1>

    <p class="guide-lead">
      用 30 秒检查一块 USB-C 传感节点板。
      选择问题，查看修复前后的真实几何变化与工程依据。
    </p>

    <div class="guide-metrics" id="guide-metrics"></div>
  </div>

  <div class="guide-main">
    <aside class="guide-list">
      <h2>01　选择一个问题</h2>

      <div id="guide-choices"
        role="group"
        aria-label="四项示例工程问题"></div>

      <p class="guide-limit">
        这里精选 4 类问题。完整报告保留全部前态诊断和后态提示。
      </p>
    </aside>

    <article class="guide-detail" aria-labelledby="guide-detail-title">
      <h2 id="guide-detail-title"></h2>

      <div id="guide-measure"
        class="guide-measure"
        aria-live="polite"></div>

      <p id="guide-explain" class="guide-explain"></p>
      <p id="guide-context" class="guide-context"></p>

      <div class="toolbar no-print" id="guide-actions"></div>

      <div class="guide-picture">
        <img id="guide-preview" alt="工程原生 PCB 导出图">

        <figcaption>
          <strong id="guide-preview-state"></strong>
          <p>JLCEDA 原生导出</p>

          <button type="button" class="no-print"
            id="guide-toggle-preview">查看修复前</button>
        </figcaption>
      </div>
    </article>
  </div>

  <div class="guide-bottom no-print" id="guide-more"></div>

  <div class="notice warning" id="guide-warning"></div>

  <p class="guide-limit">
    本页不读取你的工程，不启动 EDA，不调用模型。
    二维几何测量和规则筛查不能替代实物功能、温升及信号完整性测试。
  </p>
</section>

<div class="guide-back no-print">
  <button type="button" id="guide-return">
    ↑ 返回 30 秒体验
  </button>

  <span>以下为完整的离线工程证据工作台</span>
</div>
`;

export const GUIDE_CLIENT = String.raw`
(function buildGuide() {
  const steps = VB_GUIDE.steps;
  let chosen = 0;
  let previewBefore = false;

  const stepButtons = [];

  function metric(label, value, note, tone) {
    return h(
      "div",
      "guide-metric " + tone,
      h("div", "", label),
      h("strong", "", value),
      h("small", "", note)
    );
  }

  const summary = D.diff.summary;

  put(
    byId("guide-metrics"),

    metric(
      "原生设计规则检查",
      drcTotal(beforeDrc) + " 错误",
      "修复前 SCH + PCB",
      "good"
    ),

    metric(
      "VeriBoard 电气与物理审查",
      blockingBefore + " 项高优违规",
      "P0 / P1，另有 " + beforeDrc.vemreP2 + " 项 P2",
      "bad"
    ),

    metric(
      "修复后阻断项",
      blockingBefore + " → " + blockingAfter,
      "飞线 " + afterDrc.ratlines +
        "，保留 " + afterDrc.vemreP2 + " 项 P2",
      "good"
    ),

    metric(
      "健康器件严格位置锁",
      summary.exactZeroMove + "/" + summary.lockEligible,
      "最大位移 " + summary.maxUntouchedDeltaMil + " mil",
      "good"
    )
  );

  function preview() {
    const image = byId("guide-preview");

    image.src = vbPng(
      previewBefore
        ? "screenshots/pcb-before.png"
        : "screenshots/pcb.png"
    );

    image.alt = previewBefore
      ? "修复前 PCB 原生导出"
      : "修复后 PCB 原生导出";

    byId("guide-preview-state").textContent =
      previewBefore ? "修复前" : "修复后";

    byId("guide-toggle-preview").textContent =
      previewBefore ? "查看修复后" : "查看修复前";
  }

  function scrollPanel(index) {
    const target = panels[index].outer;

    target.focus({ preventScroll: true });

    target.scrollIntoView({
      block: "start",
      behavior: reduced.matches ? "auto" : "smooth"
    });
  }

  function go(index) {
    const item = steps[chosen];

    if (index === 1) {
      select(item.pcb, false);
      activateTab(1);

      requestAnimationFrame(() => {
        pcb.focusGuide();
        scrollPanel(1);
      });

      return;
    }

    if (index === 2) {
      select(item.trace, false);
      activateTab(2);

      requestAnimationFrame(() => {
        scrollPanel(2);

        const match = Array.from(
          panels[2].inner.querySelectorAll("button")
        ).find(
          (node) => node.textContent === item.clauseTitle
        );

        if (match) {
          const row = match.closest("tr");

          if (row) {
            row.classList.add("guide-target");

            const wrapper = row.closest(".table-wrapper");

            if (wrapper) {
              const rowRect = row.getBoundingClientRect();
              const parentRect = wrapper.getBoundingClientRect();

              wrapper.scrollTop +=
                rowRect.top - parentRect.top - 65;
            }
          }
        }
      });

      return;
    }

    activateTab(index);
    scrollPanel(index);
  }

  function choose(index) {
    chosen = index;

    const item = steps[index];

    stepButtons.forEach((node, i) => {
      node.setAttribute("aria-pressed", String(i === index));
    });

    byId("guide-detail-title").textContent =
      "02　" + item.title;

    byId("guide-measure").replaceChildren(
      h("strong", "guide-old", item.before),
      h("span", "", "→"),
      h("strong", "guide-new", item.after)
    );

    byId("guide-explain").textContent = item.explain;

    byId("guide-context").textContent = item.context;

    announce(item.title + "，" + item.after);
  }

  steps.forEach((item, index) => {
    const button = btn(
      "",
      () => choose(index),
      "guide-choice"
    );

    button.append(
      h("strong", "", item.shortTitle),
      h("small", "", item.shortNote)
    );

    button.dataset.guideStep = String(index);

    stepButtons.push(button);

    byId("guide-choices").append(button);
  });

  put(
    byId("guide-actions"),
    btn("查看 PCB 几何叠图", () => go(1), "primary"),
    btn("查看手册与证据链", () => go(2))
  );

  put(
    byId("guide-more"),
    btn("完整诊断与 ECO", () => go(0)),
    btn("双模型盲审仲裁", () => go(3)),
    btn(
      "查看 " + D.rollbackAudit.baselineFiles.length +
        " 文件回滚实录",
      () => go(4)
    ),
    btn("四张原生工程导出图", () => go(5))
  );

  byId("guide-warning").textContent =
    "修复后仍保留 " + afterDrc.vemreP2 +
    " 项 P2 提示：USB 数据线缺少近端已接地 ESD 保护。" +
    " 本例已清零 P0/P1 阻断项，未取得实物量产放行。";

  byId("guide-return").addEventListener("click", () => {
    byId("guide-title").focus({ preventScroll: true });

    byId("guide").scrollIntoView({
      behavior: reduced.matches ? "auto" : "smooth",
      block: "start"
    });
  });

  byId("guide-toggle-preview").addEventListener(
    "click",
    () => {
      previewBefore = !previewBefore;
      preview();
    }
  );

  choose(0);
  preview();

  document.title = "VeriBoard · 30 秒真实修复体验";

  document.documentElement.dataset.demoReady = "true";
})();
`;

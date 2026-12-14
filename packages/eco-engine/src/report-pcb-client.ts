export const REPORT_PCB_CLIENT = String.raw`
function createPcbWorkbench(api) {
  const {
    D, h, put, btn, table, chips, badge,
    number, show, select, current, openTrace,
    announce, reduced
  } = api;

  const diff = D.diff;
  const root = h("div");
  const controls = h("div", "toolbar no-print");
  const layers = h("div", "toolbar no-print");
  const workspace = h("div", "pcb-workspace");
  const display = h("div");
  const drawer = h("aside", "pcb-side card");
  const summary = h("div");

  drawer.setAttribute("aria-label", "PCB 图元详情");

  let mode = diff.hasPhysicalBefore && diff.hasPhysicalAfter
    ? "overlay"
    : "after";

  const flags = {
    top: true,
    bottom: true,
    vias: true,
    pads: true,
    changed: true,
    lock: true
  };

  const compareAvailable =
    diff.hasPhysicalBefore && diff.hasPhysicalAfter;

  const pairAvailable =
    compareAvailable && D.assets.pcb && D.assets.pcbBefore;

  let surfaces = [];
  let objects = [];
  let animation = 0;
  let pinned = null;
  let drawSerial = 0;

  const ns = "http" + "://www.w3.org/2000/svg";

  const palette = {
    old: "#c8a3ff",
    top: "#ff816f",
    bottom: "#62b6ff",
    internal: "#a1c6d9",
    via: "#e9f1ff",
    delta: "#ffcf5a",
    lock: "#34e4af"
  };

  function svg(name, attrs, text) {
    const node = document.createElementNS(ns, name);

    for (const [key, value] of Object.entries(attrs || {})) {
      if (value !== undefined && value !== null) {
        node.setAttribute(key, String(value));
      }
    }

    if (text !== undefined) node.textContent = String(text);

    return node;
  }

  function extents() {
    let x1 = Infinity, x2 = -Infinity;
    let y1 = Infinity, y2 = -Infinity;

    function add(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      x1 = Math.min(x1, x);
      x2 = Math.max(x2, x);
      y1 = Math.min(y1, -y);
      y2 = Math.max(y2, -y);
    }

    for (const board of [diff.before, diff.after]) {
      if (!board) continue;

      if (board.outline) {
        const b = board.outline;
        add(b.minX, b.minY);
        add(b.maxX, b.maxY);
      }

      for (const t of board.traces) {
        add(t.startXMil, t.startYMil);
        add(t.endXMil, t.endYMil);
      }

      for (const v of board.vias) add(v.xMil, v.yMil);
    }

    for (const c of diff.components) {
      for (const part of [c.before, c.after]) {
        const p = part && part.placement;
        if (!p) continue;

        add(p.xMil, p.yMil);
        for (const pad of p.pads) add(pad.xMil, pad.yMil);
      }
    }

    if (!Number.isFinite(x1)) {
      return { x: 0, y: 0, w: 1000, h: 600 };
    }

    const margin = Math.max(
      90,
      Math.max(x2 - x1, y2 - y1) * .085
    );

    return {
      x: x1 - margin,
      y: y1 - margin,
      w: Math.max(150, x2 - x1 + margin * 2),
      h: Math.max(150, y2 - y1 + margin * 2)
    };
  }

  const fit = extents();
  let view = { ...fit };

  function applyView(next) {
    if (![next.x, next.y, next.w, next.h].every(Number.isFinite)) {
      return;
    }

    view = next;

    for (const surface of surfaces) {
      surface.setAttribute(
        "viewBox",
        [view.x, view.y, view.w, view.h].join(" ")
      );
    }
  }

  function animateView(next) {
    cancelAnimationFrame(animation);

    if (reduced.matches) {
      applyView(next);
      return;
    }

    const start = { ...view };
    const began = performance.now();

    function frame(now) {
      const t = Math.min(1, (now - began) / 290);
      const ease = 1 - Math.pow(1 - t, 3);

      applyView({
        x: start.x + (next.x - start.x) * ease,
        y: start.y + (next.y - start.y) * ease,
        w: start.w + (next.w - start.w) * ease,
        h: start.h + (next.h - start.h) * ease
      });

      if (t < 1) animation = requestAnimationFrame(frame);
    }

    animation = requestAnimationFrame(frame);
  }

  function zoom(factor, x, y) {
    cancelAnimationFrame(animation);

    const width = Math.max(
      fit.w / 50,
      Math.min(fit.w * 3, view.w * factor)
    );

    const ratio = width / view.w;

    const cx = x === undefined ? view.x + view.w / 2 : x;
    const cy = y === undefined ? view.y + view.h / 2 : y;

    applyView({
      x: cx - (cx - view.x) * ratio,
      y: cy - (cy - view.y) * ratio,
      w: width,
      h: view.h * ratio
    });
  }

  function isVisible(layer) {
    if (layer === 1) return flags.top;
    if (layer === 2) return flags.bottom;
    return flags.top || flags.bottom;
  }

  function layerColor(layer) {
    return layer === 1
      ? palette.top
      : layer === 2 ? palette.bottom : palette.internal;
  }

  function attach(node, info) {
    const index = objects.length;

    objects.push({ node, info });

    node.setAttribute("data-pick", String(index));
    node.setAttribute("role", "button");
    node.setAttribute("tabindex", "0");
    node.setAttribute("aria-label", info.label);

    node.classList.add("pcb-hit");
    node.append(svg("title", {}, info.label));

    node.addEventListener("pointerenter", () => {
      if (!pinned) describe(info);
    });

    node.addEventListener("focus", () => describe(info));

    node.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        pick(info);
      }
    });

    return node;
  }

  function pick(info) {
    pinned = info;
    describe(info);
    select({
      refs: info.refs,
      nets: info.nets,
      id: ""
    }, false);

    refreshSelection(true);

    announce(info.label);
  }

  function boardEvents(surface) {
    let dragging = null;

    function world(event) {
      const transform = surface.getScreenCTM();

      if (!transform) return null;

      const p = new DOMPoint(event.clientX, event.clientY)
        .matrixTransform(transform.inverse());

      return { x: p.x, y: p.y };
    }

    surface.addEventListener("wheel", (event) => {
      event.preventDefault();

      const p = world(event);

      if (p) {
        zoom(event.deltaY < 0 ? .82 : 1.22, p.x, p.y);
      }
    }, { passive: false });

    surface.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary) return;

      cancelAnimationFrame(animation);

      const transform = surface.getScreenCTM();
      if (!transform) return;

      const target = event.target.closest("[data-pick]");

      dragging = {
        pointer: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        start: { ...view },
        matrix: transform.inverse(),
        target,
        moved: false
      };

      surface.setPointerCapture(event.pointerId);
    });

    surface.addEventListener("pointermove", (event) => {
      if (!dragging || dragging.pointer !== event.pointerId) {
        return;
      }

      const dx = event.clientX - dragging.clientX;
      const dy = event.clientY - dragging.clientY;

      if (Math.hypot(dx, dy) < 4 && !dragging.moved) return;

      dragging.moved = true;

      const m = dragging.matrix;

      applyView({
        ...dragging.start,
        x: dragging.start.x - dx * m.a - dy * m.c,
        y: dragging.start.y - dx * m.b - dy * m.d
      });
    });

    surface.addEventListener("pointerup", (event) => {
      if (!dragging || dragging.pointer !== event.pointerId) {
        return;
      }

      const done = dragging;
      dragging = null;

      if (surface.hasPointerCapture(event.pointerId)) {
        surface.releasePointerCapture(event.pointerId);
      }

      if (!done.moved && done.target) {
        const item = objects[
          Number(done.target.getAttribute("data-pick"))
        ];

        if (item) pick(item.info);
      }
    });

    surface.addEventListener("pointercancel", () => {
      dragging = null;
    });

    surface.addEventListener("lostpointercapture", () => {
      dragging = null;
    });

    surface.addEventListener("keydown", (event) => {
      if (event.target !== surface) return;

      const pan = view.w * .08;

      switch (event.key) {
        case "+":
        case "=":
          zoom(.8);
          break;
        case "-":
          zoom(1.25);
          break;
        case "Home":
          animateView({ ...fit });
          break;
        case "ArrowLeft":
          applyView({ ...view, x: view.x - pan });
          break;
        case "ArrowRight":
          applyView({ ...view, x: view.x + pan });
          break;
        case "ArrowUp":
          applyView({ ...view, y: view.y - pan });
          break;
        case "ArrowDown":
          applyView({ ...view, y: view.y + pan });
          break;
        default:
          return;
      }

      event.preventDefault();
    });
  }

  function drawRuler(surface, board, ghost) {
    if (!board || !board.outline) return;

    const b = board.outline;
    const w = b.maxX - b.minX;
    const height = b.maxY - b.minY;
    const color = ghost ? palette.old : "#8ab9d2";

    surface.append(svg("rect", {
      x: b.minX,
      y: -b.maxY,
      width: w,
      height,
      rx: 0,
      fill: "none",
      stroke: color,
      "stroke-width": 3,
      "stroke-dasharray": ghost ? "15 8" : undefined,
      "pointer-events": "none"
    }));

    if (ghost) return;

    const size = Math.max(13, fit.w / 105);

    surface.append(svg("text", {
      x: b.minX,
      y: -b.maxY - size * 1.35,
      "font-size": size,
      fill: "#c4e2ff"
    }, number(w * .0254, 3) + " × " +
      number(height * .0254, 3) + " mm  /  " +
      number(w, 2) + " × " + number(height, 2) + " mil"));

    const candidates = [10, 25, 50, 100, 200, 250, 500, 1000, 2000];
    const tick = candidates.find((n) => w / n <= 12) || 5000;

    for (
      let x = Math.ceil(b.minX / tick) * tick;
      x <= b.maxX;
      x += tick
    ) {
      surface.append(svg("line", {
        x1: x,
        y1: -b.minY,
        x2: x,
        y2: -b.minY + size * .6,
        stroke: color,
        "stroke-width": 2
      }));

      surface.append(svg("text", {
        x,
        y: -b.minY + size * 1.8,
        "text-anchor": "middle",
        "font-size": size * .78,
        fill: "#a9c9e4"
      }, String(x)));

      surface.append(svg("text", {
        x,
        y: -b.minY + size * 2.9,
        "text-anchor": "middle",
        "font-size": size * .68,
        fill: "#7dddc9"
      }, number(x * .0254, 2)));
    }

    surface.append(svg("text", {
      x: b.minX,
      y: -b.minY + size * 4.35,
      "font-size": size * .85,
      fill: "#9ec3df"
    }, "X →   Y ↑   上排 mil / 下排 mm"));
  }

  function componentBox(p) {
    const xs = [p.xMil, ...p.pads.map((pad) => pad.xMil)];
    const ys = [p.yMil, ...p.pads.map((pad) => pad.yMil)];

    const left = Math.min(...xs) - 13;
    const right = Math.max(...xs) + 13;
    const top = -Math.max(...ys) - 13;
    const bottom = -Math.min(...ys) + 13;

    return {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top
    };
  }

  function drawBoard(surface, phase, ghost) {
    const board = diff[phase];

    if (!board) return;

    const changedTraces = new Set(board.changedTraceIndexes);
    const changedVias = new Set(board.changedViaIndexes);

    drawRuler(surface, board, ghost);

    const traces = board.traces
      .map((t, index) => ({ t, index }))
      .sort((a, b) => b.t.layerId - a.t.layerId);

    for (const { t, index } of traces) {
      if (!isVisible(t.layerId)) continue;

      const changed = changedTraces.has(index);

      if (ghost && !changed) continue;

      const line = {
        x1: t.startXMil,
        y1: -t.startYMil,
        x2: t.endXMil,
        y2: -t.endYMil,
        "stroke-linecap": "round"
      };

      if (changed && flags.changed && !ghost) {
        surface.append(svg("line", {
          ...line,
          stroke: palette.delta,
          "stroke-width": t.widthMil + 5,
          opacity: .42,
          "pointer-events": "none"
        }));
      }

      const group = svg("g");

      group.append(svg("line", {
        ...line,
        stroke: ghost ? palette.old : layerColor(t.layerId),
        "stroke-width": t.widthMil,
        "stroke-dasharray": ghost ? "10 7" : undefined,
        opacity: ghost ? .65 : .91
      }));

      group.append(svg("line", {
        ...line,
        stroke: "transparent",
        "stroke-width": Math.max(15, t.widthMil),
        "pointer-events": "stroke"
      }));

      surface.append(attach(group, {
        kind: "trace",
        phase,
        value: t,
        label: (t.netName || "空网") +
          " L" + t.layerId + " " +
          number(t.widthMil, 4) + " mil",
        refs: [],
        nets: t.netName ? [t.netName] : [],
        points: [
          [t.startXMil, -t.startYMil],
          [t.endXMil, -t.endYMil]
        ]
      }));
    }

    if (flags.vias) {
      board.vias.forEach((v, index) => {
        const changed = changedVias.has(index);

        if (ghost && !changed) return;

        const group = svg("g");

        group.append(svg("circle", {
          cx: v.xMil,
          cy: -v.yMil,
          r: v.diameterMil / 2,
          fill: ghost ? "none" : "#93b3ca",
          stroke: ghost
            ? palette.old
            : flags.changed && changed
              ? palette.delta
              : palette.via,
          "stroke-width": 2
        }));

        group.append(svg("circle", {
          cx: v.xMil,
          cy: -v.yMil,
          r: v.holeDiameterMil / 2,
          fill: "#061424"
        }));

        surface.append(attach(group, {
          kind: "via",
          phase,
          value: v,
          label: "Via · " + (v.netName || "空网"),
          refs: [],
          nets: v.netName ? [v.netName] : [],
          points: [[v.xMil, -v.yMil]]
        }));
      });
    }

    if (!flags.pads) return;

    for (const c of diff.components) {
      const part = c[phase];
      const p = part && part.placement;

      if (!p) continue;

      const change =
        c.partChanged ||
        c.moved ||
        c.connectivityChanged ||
        c.kind === "ADDED" ||
        c.kind === "REMOVED";

      if (ghost && !change) continue;

      const visiblePads = p.pads.filter(
        (pad) => isVisible(pad.layerId ?? p.layerId)
      );

      if (!isVisible(p.layerId) && !visiblePads.length) {
        continue;
      }

      const box = componentBox(p);

      const frameColor =
        ghost ? palette.old :
        change && flags.changed ? palette.delta :
        c.exactZeroMoveLock && flags.lock ? palette.lock :
        "#8eb0ca";

      const group = svg("g");

      group.append(svg("rect", {
        ...box,
        rx: 6,
        fill: "none",
        stroke: frameColor,
        "stroke-width": change ? 3 : 1.7,
        "stroke-dasharray": ghost ? "8 5" : undefined,
        "pointer-events": "stroke",
        opacity: ghost ? .85 : .94
      }));

      group.append(svg("circle", {
        cx: p.xMil,
        cy: -p.yMil,
        r: 7,
        fill: frameColor,
        opacity: .85
      }));

      group.append(svg("text", {
        x: box.x,
        y: box.y - 7,
        "font-size": Math.max(15, fit.w / 120),
        "font-weight": 700,
        fill: frameColor,
        stroke: "#08192b",
        "stroke-width": 3,
        "paint-order": "stroke"
      }, c.designator +
        (ghost ? " · OLD" : "") +
        (!ghost && flags.lock && c.exactZeroMoveLock ? " Δ0" : "")));

      surface.append(attach(group, {
        kind: "component",
        phase,
        value: part,
        component: c,
        label: c.designator + " · " +
          (part.mpn || part.value || "") + " · " + c.kind,
        refs: [c.designator],
        nets: [],
        points: [
          [box.x, box.y],
          [box.x + box.width, box.y + box.height]
        ]
      }));

      for (const pad of visiblePads) {
        const layer = pad.layerId ?? p.layerId;

        const padNode = svg("circle", {
          cx: pad.xMil,
          cy: -pad.yMil,
          r: ghost ? 10 : 7,
          fill: ghost ? "none" : layerColor(layer),
          stroke: ghost
            ? palette.old
            : (pad.netName ? "#ffe8af" : "#e2efff"),
          "stroke-width": ghost ? 2.8 : 1.7,
          "stroke-dasharray": ghost ? "4 3" : undefined
        });

        surface.append(attach(padNode, {
          kind: "pad",
          phase,
          value: pad,
          component: c,
          layer,
          label: c.designator + "." + pad.padNumber +
            " · " + (pad.netName || "空网"),
          refs: [c.designator],
          nets: pad.netName ? [pad.netName] : [],
          points: [[pad.xMil, -pad.yMil]]
        }));
      }
    }
  }

  function drawArrows(surface, serial) {
    if (!flags.changed || !flags.pads) return;

    const defs = svg("defs");

    const marker = svg("marker", {
      id: "vb-arrow-" + serial,
      markerWidth: 9,
      markerHeight: 9,
      refX: 7,
      refY: 4,
      orient: "auto",
      markerUnits: "strokeWidth"
    });

    marker.append(svg("path", {
      d: "M 0 0 L 8 4 L 0 8 Z",
      fill: "#ffe077"
    }));

    defs.append(marker);
    surface.append(defs);

    for (const c of diff.components) {
      if (!c.moved || !c.delta || c.delta.distanceMil === 0) {
        continue;
      }

      const a = c.before && c.before.placement;
      const b = c.after && c.after.placement;

      if (!a || !b) continue;
      if (!isVisible(a.layerId) && !isVisible(b.layerId)) continue;

      surface.append(svg("line", {
        x1: a.xMil,
        y1: -a.yMil,
        x2: b.xMil,
        y2: -b.yMil,
        stroke: "#ffe077",
        "stroke-width": 4,
        "stroke-dasharray": "16 9",
        "marker-end": "url(#vb-arrow-" + serial + ")",
        "pointer-events": "none"
      }));

      surface.append(svg("text", {
        x: (a.xMil + b.xMil) / 2,
        y: -(a.yMil + b.yMil) / 2 - 12,
        fill: "#fff0a3",
        stroke: "#071729",
        "stroke-width": 4,
        "paint-order": "stroke",
        "font-size": Math.max(16, fit.w / 105),
        "font-weight": 700,
        "pointer-events": "none"
      }, c.designator + " Δ " +
        number(c.delta.distanceMm, 3) + " mm"));
    }
  }

  function createSurface(label, phase, image) {
    const wrapper = h("div", "pcb-surface");
    wrapper.append(h("div", "pcb-label", label));

    const surface = svg("svg", {
      tabindex: 0,
      role: "group",
      "aria-label": label +
        "，使用方向键平移，加减号缩放，Home 复位",
      preserveAspectRatio: "xMidYMid meet"
    });

    surfaces.push(surface);

    const serial = ++drawSerial;

    if (phase === "overlay") {
      drawBoard(surface, "before", true);
      drawBoard(surface, "after", false);
      drawArrows(surface, serial);
    } else {
      drawBoard(surface, phase, false);
    }

    boardEvents(surface);
    wrapper.append(surface);

    if (image) {
      const img = h("img");

      img.src = image;
      img.alt = label + " · JLCEDA Pro 实拍快照";

      wrapper.append(img);
    }

    return wrapper;
  }

  function redraw() {
    surfaces = [];
    objects = [];

    display.replaceChildren();

    if (!diff.hasPhysicalAfter && !diff.hasPhysicalBefore) {
      display.append(
        h("div", "notice warning", "未提供可绘制的 PCB 物理快照。")
      );
      return;
    }

    if (mode === "pair") {
      const pair = h("div", "pair");

      pair.append(
        createSurface(
          "BEFORE · 前态矢量 / 实拍",
          "before",
          "screenshots/pcb-before.png"
        ),
        createSurface(
          "AFTER · 后态矢量 / 实拍",
          "after",
          "screenshots/pcb.png"
        )
      );

      display.append(pair);
    } else {
      display.append(
        createSurface(
          mode === "overlay"
            ? "DIFF · 前态紫色虚线 / 后态真实层色"
            : mode === "before"
              ? "BEFORE · 修复前"
              : "AFTER · 当前版图",
          mode,
          null
        )
      );
    }

    applyView(view);
    refreshSelection(false);
  }

  function dataLine(label, value) {
    return h(
      "div",
      "data-line",
      h("strong", "", label),
      h("span", "mono", show(value))
    );
  }

  function footprintLabel(part) {
    if (!part || !part.footprint) return "—";

    if (part.footprintSource === "required") {
      return part.footprint + "（契约）";
    }

    if (part.footprintSource === "observed") {
      return part.footprint + "（回读）";
    }

    return part.footprint;
  }

  function coordinates(x, y) {
    return (
      "(" + number(x, 5) + ", " + number(y, 5) + ") mil" +
      " / (" + number(x * .0254, 5) + ", " +
      number(y * .0254, 5) + ") mm"
    );
  }

  function describe(info) {
    drawer.replaceChildren();

    if (!info) {
      drawer.append(
        h("h3", "", "图元详情"),
        h("p", "muted",
          "悬停查看，点击锁定。选择器件或网络可联动四级追溯链。"),
        h("div", "notice",
          "焊盘圆点表示实测中心。虚线框为焊盘中心包围框，未提供真实封装外轮廓尺寸。")
      );

      return;
    }

    drawer.append(
      h("h3", "", info.label),
      badge(info.phase === "before" ? "BEFORE" : "AFTER"),
      chips(info.refs, info.nets)
    );

    const v = info.value;
    const c = info.component;

    if (c) {
      const a = c.before;
      const b = c.after;

      drawer.append(
        dataLine("变化分类", c.kind),
        dataLine("MPN", show(a && a.mpn) + " → " + show(b && b.mpn)),
        dataLine("LCSC", show(a && a.lcsc) + " → " + show(b && b.lcsc)),
        dataLine(
          "封装 / 来源",
          footprintLabel(a) + " → " + footprintLabel(b)
        ),
        dataLine(
          "标称值",
          show(a && a.value) + " → " + show(b && b.value)
        )
      );

      if (c.delta) {
        drawer.append(
          dataLine(
            "中心位移矢量",
            "dx=" + number(c.delta.dxMil, 6) +
            " / dy=" + number(c.delta.dyMil, 6) + " mil"
          ),
          dataLine(
            "中心位移距离",
            number(c.delta.distanceMil, 6) + " mil" +
            " / " + number(c.delta.distanceMm, 6) + " mm"
          ),
          dataLine(
            "角度 / 层变化",
            number(c.delta.rotationDeltaDeg, 6) + "° / " +
            (c.delta.layerChanged ? "换层" : "同层")
          ),
          dataLine(
            "严格零移动",
            c.delta.exactZero ? "YES" : "NO"
          )
        );
      }

      if (c.connectivityChanged) {
        drawer.append(
          badge("焊盘网络变化", "warn")
        );
      }

      if (c.footprintChanged) {
        drawer.append(
          badge("封装变化", "warn")
        );
      }

      const part = c[info.phase];

      if (part && part.placement) {
        const p = part.placement;

        drawer.append(
          dataLine("器件中心", coordinates(p.xMil, p.yMil)),
          dataLine("PCB 层与旋转", "L" + p.layerId + " / " +
            number(p.rotationDeg, 4) + "°")
        );

        drawer.append(table(
          "实测焊盘网络",
          ["焊盘", "网络", "层"],
          p.pads.map((pad) => [
            pad.padNumber,
            pad.netName
              ? chips([], [pad.netName])
              : part.ncPins.includes(pad.padNumber)
                ? "NC 契约 / 空网"
                : "空网",
            "L" + (pad.layerId ?? p.layerId)
          ])
        ));
      }

      const nearby = diff.padDistances
        .filter((d) =>
          d.phase === info.phase &&
          (d.capacitor === c.designator ||
           d.owner === c.designator)
        )
        .sort((a, b) => a.xyDistanceMm - b.xyDistanceMm);

      if (nearby.length) {
        drawer.append(
          h("h4", "", "同网焊盘 XY 距离"),
          table(
            "同网电容与芯片焊盘距离",
            ["测量端点", "mm"],
            nearby.map((d) => [
              d.capacitor + "." + d.capacitorPad +
                " ↔ " + d.owner + "." + d.ownerPad,
              number(d.xyDistanceMm, 6)
            ])
          )
        );
      }
    }

    if (info.kind === "pad") {
      drawer.append(
        dataLine("焊盘中心", coordinates(v.xMil, v.yMil)),
        dataLine("焊盘网络", v.netName || "空网"),
        dataLine("焊盘层", "L" + info.layer)
      );
    }

    if (info.kind === "trace") {
      drawer.append(
        dataLine("图元 ID", v.id),
        dataLine("网络", v.netName || "空网"),
        dataLine("层", "L" + v.layerId),
        dataLine(
          "实际线宽",
          number(v.widthMil, 6) + " mil / " +
          number(v.widthMil * .0254, 6) + " mm"
        ),
        dataLine(
          "起点",
          coordinates(v.startXMil, v.startYMil)
        ),
        dataLine(
          "终点",
          coordinates(v.endXMil, v.endYMil)
        ),
        dataLine(
          "铜段长度",
          number(Math.hypot(
            v.endXMil - v.startXMil,
            v.endYMil - v.startYMil
          ) * .0254, 6) + " mm"
        )
      );
    }

    if (info.kind === "via") {
      drawer.append(
        dataLine("过孔中心", coordinates(v.xMil, v.yMil)),
        dataLine("孔径", number(v.holeDiameterMil, 4) + " mil"),
        dataLine("外径", number(v.diameterMil, 4) + " mil"),
        dataLine(
          "单边环宽",
          number((v.diameterMil - v.holeDiameterMil) / 2, 4) +
          " mil"
        )
      );
    }

    drawer.append(
      h("div", "toolbar no-print",
        btn("查看关联证据", openTrace, "primary"),
        btn("解除锁定", () => {
          pinned = null;
          select({ refs: [], nets: [], id: "" }, false);
          describe(null);
          refreshSelection(false);
        })
      )
    );
  }

  function matching(info, selection) {
    return (
      info.refs.some((r) => selection.refs.includes(r)) ||
      info.nets.some((n) => selection.nets.includes(n))
    );
  }

  function refreshSelection(pulse) {
    const selection = current();

    const active =
      selection.refs.length > 0 ||
      selection.nets.length > 0;

    const connected = new Set(selection.nets);

    for (const c of diff.components) {
      if (!selection.refs.includes(c.designator)) continue;

      for (const side of [c.before, c.after]) {
        for (const pad of side?.placement?.pads || []) {
          if (pad.netName) connected.add(pad.netName);
        }
      }
    }

    const netSelection = {
      refs: selection.refs,
      nets: [...connected]
    };

    for (const item of objects) {
      const hit = matching(item.info, netSelection);

      item.node.classList.toggle("pcb-muted", active && !hit);
      item.node.classList.toggle("pcb-selected", active && hit);

      item.node.classList.remove("pulse");

      if (pulse && active && hit && !reduced.matches) {
        item.node.classList.add("pulse");
      }
    }
  }

  function focusSelection() {
    const selection = current();

    if (
      !selection.refs.length &&
      !selection.nets.length
    ) {
      pinned = null;
      describe(null);
      refreshSelection(false);
      animateView({ ...fit });
      return;
    }

    let hits = objects.filter(
      (item) => matching(item.info, selection)
    );

    if (!hits.length && compareAvailable && mode !== "overlay") {
      mode = "overlay";
      syncModes();
      redraw();

      hits = objects.filter(
        (item) => matching(item.info, selection)
      );
    }

    if (!hits.length) {
      refreshSelection(false);

      drawer.replaceChildren(
        h("div", "notice warning",
          "当前图层或物理快照中没有匹配图元。可打开相关图层或查看契约追溯。"),
        btn("查看关联证据", openTrace)
      );

      return;
    }

    const preferred =
      hits.find((item) =>
        item.info.kind === "component" &&
        item.info.phase === "after"
      ) ||
      hits.find((item) => item.info.phase === "after") ||
      hits[0];

    pinned = preferred.info;
    describe(pinned);

    let minX = Infinity, minY = Infinity;
    let maxX = -Infinity, maxY = -Infinity;

    for (const item of hits) {
      for (const point of item.info.points) {
        minX = Math.min(minX, point[0]);
        maxX = Math.max(maxX, point[0]);
        minY = Math.min(minY, point[1]);
        maxY = Math.max(maxY, point[1]);
      }
    }

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;

    const ratio = fit.w / fit.h;

    const w = Math.min(
      fit.w,
      Math.max(
        220,
        fit.w / 7,
        (maxX - minX + 100) * 1.3,
        (maxY - minY + 100) * ratio * 1.3
      )
    );

    const height = w / ratio;

    animateView({
      x: cx - w / 2,
      y: cy - height / 2,
      w,
      h: height
    });

    refreshSelection(true);
  }

  const modes = [
    ["overlay", "Diff 叠图", compareAvailable],
    ["after", "After", diff.hasPhysicalAfter],
    ["before", "Before", diff.hasPhysicalBefore],
    ["pair", "双栏 PNG + SVG", pairAvailable]
  ];

  const modeButtons = new Map();

  function syncModes() {
    for (const [name, button] of modeButtons) {
      button.setAttribute("aria-pressed", String(mode === name));
    }
  }

  for (const [name, label, enabled] of modes) {
    const button = btn(label, () => {
      mode = name;
      pinned = null;
      describe(null);
      syncModes();
      redraw();
    });

    button.disabled = !enabled;

    if (!enabled) {
      button.title = name === "pair"
        ? "需要本次运行的前后 PCB 快照和物理契约"
        : "缺少相应的物理快照";
    }

    controls.append(button);
    modeButtons.set(name, button);
  }

  controls.append(
    btn("＋", () => zoom(.8)),
    btn("−", () => zoom(1.25)),
    btn("适配板框", () => animateView({ ...fit })),
    btn("清除选择", () => {
      pinned = null;
      select({ refs: [], nets: [], id: "" }, false);
      describe(null);
      refreshSelection(false);
      animateView({ ...fit });
    })
  );

  const layerOptions = [
    ["top", "L1 顶层铜", "top"],
    ["bottom", "L2 底层铜", "bottom"],
    ["vias", "过孔", ""],
    ["pads", "焊盘与位号", ""],
    ["changed", "ECO 变化", "delta"],
    ["lock", "严格 Δ0 锁", "lock"]
  ];

  for (const [key, label, swatch] of layerOptions) {
    const input = h("input");

    input.type = "checkbox";
    input.checked = flags[key];

    if ((key === "changed" || key === "lock") && !compareAvailable) {
      input.disabled = true;
    }

    input.addEventListener("change", () => {
      flags[key] = input.checked;
      redraw();
    });

    const control = h("label", "layer-control", input);

    if (swatch) {
      control.append(h("span", "swatch " + swatch));
    }

    control.append(document.createTextNode(label));
    layers.append(control);
  }

  syncModes();
  put(root, controls, layers);

  if (!compareAvailable) {
    root.append(
      h("div", "notice",
        D.mode === "synthesis"
          ? "正向综合 · Required 契约没有前态物理板，仅展示实际生成版图。"
          : "单态工程审计 · 当前没有可比对的前态物理快照。")
    );
  } else if (!pairAvailable) {
    root.append(
      h("div", "notice",
        "前后矢量数据可用。实拍快照不完整，双栏 PNG 对比已禁用。")
    );
  }

  root.append(
    h("p", "muted",
      "坐标系 X 向右、Y 向上。铜线和过孔按实测 mil 绘制。焊盘采用中心标记。滚轮缩放，拖拽平移。")
  );

  workspace.append(display, drawer);

  root.append(workspace, summary);
  describe(null);
  redraw();

  const s = diff.summary;

  if (compareAvailable) {
    summary.append(
      h("div", "notice",
        "新增 " + s.added +
        " ｜ 移除 " + s.removed +
        " ｜ 位姿变化 " + s.moved +
        " ｜ 换料 " + s.swapped +
        " ｜ 跨封装 " + s.crossPackage +
        " ｜ 严格零移动 " + s.exactZeroMove +
        "/" + s.lockEligible +
        " ｜ 容差合格 " + s.withinTolerance +
        "/" + s.lockEligible +
        " ｜ 最大未触碰位移 " +
        (s.maxUntouchedDeltaMil === null
          ? "未测量"
          : String(s.maxUntouchedDeltaMil) + " mil"))
    );
  }

  summary.append(
    h("h3", "", "逐器件几何与物料对账"),
    table(
      "器件几何与物料变化",
      [
        "位号", "分类", "Before MPN / 封装",
        "After MPN / 封装", "Δxy mil / mm",
        "Δrot", "网络与位置"
      ],
      diff.components.map((c) => [
        chips([c.designator], []),
        badge(c.kind,
          c.exactZeroMoveLock ? "pass" :
          c.moved || c.partChanged ? "warn" : ""),
        c.before
          ? show(c.before.mpn) + " / " + footprintLabel(c.before)
          : "—",
        c.after
          ? show(c.after.mpn) + " / " + footprintLabel(c.after)
          : "—",
        c.delta
          ? String(c.delta.distanceMil) + " / " +
            number(c.delta.distanceMm, 6)
          : "—",
        c.delta
          ? String(c.delta.rotationDeltaDeg) + "°" +
            (c.delta.layerChanged ? " · 换层" : "")
          : "—",
        [
          c.connectivityChanged ? "网络变化" : "",
          c.footprintChanged ? "封装变化" : "",
          c.padTopologyChanged ? "焊盘拓扑变化" : "",
          c.exactZeroMoveLock ? "严格 Δ0" : "",
          c.lockEligible && !c.delta ? "位姿缺测" : ""
        ].filter(Boolean).join(" / ") || "—"
      ])
    )
  );

  function trunk(m) {
    return !m || m.trunkMinWidthMil === null
      ? "—"
      : number(m.trunkMinWidthMil, 4) +
        "–" + number(m.trunkMaxWidthMil, 4);
  }

  function metric(m, key, digits) {
    return m ? number(m[key], digits) : "—";
  }

  summary.append(
    h("h3", "", "逐网络铜线实测"),
    h("p", "muted",
      "主干优先选择长度 ≥80 mil 的铜段，并优先采用带主干或电流标记的候选。无长段时回退至全部铜段。全段最小宽度独立列出。"),
    table(
      "网络最小与主干线宽",
      [
        "网络", "段数 前→后", "最小 mil 前→后",
        "主干范围 mil 前→后", "最大 mil 前→后",
        "铜长 mm 前→后", "主干口径"
      ],
      diff.nets.map((net) => {
        const a = net.before;
        const b = net.after;

        return [
          net.netName
            ? chips([], [net.netName])
            : "空网",
          metric(a, "segmentCount", 0) + " → " +
            metric(b, "segmentCount", 0),
          metric(a, "minWidthMil", 4) + " → " +
            metric(b, "minWidthMil", 4),
          trunk(a) + " → " + trunk(b),
          metric(a, "maxWidthMil", 4) + " → " +
            metric(b, "maxWidthMil", 4),
          metric(a, "totalLengthMm", 3) + " → " +
            metric(b, "totalLengthMm", 3),
          show(b && b.trunkMethod)
        ];
      })
    )
  );

  return {
    root,
    focusSelection,
    refreshSelection,
    fit: () => applyView({ ...fit })
  };
}
`;

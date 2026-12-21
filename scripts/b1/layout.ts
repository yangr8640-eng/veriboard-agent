export const B1_LAYOUT_ASSERTION_SOURCE = String.raw`
function b1LayoutAssertion(panelIndex) {
  const epsilon = 0.5;

  function fail(code, details) {
    return {
      ok: false,
      code,
      details: details || {}
    };
  }

  function groupedLines(rects) {
    const lines = [];

    for (const rect of rects) {
      const previous = lines[lines.length - 1];

      if (
        previous &&
        Math.abs(previous.top - rect.top) <= 1.5
      ) {
        previous.count += 1;
        previous.bottom = Math.max(
          previous.bottom,
          rect.bottom
        );
      } else {
        lines.push({
          top: rect.top,
          bottom: rect.bottom,
          count: 1
        });
      }
    }

    return lines;
  }

  function rangeRects(node) {
    const range = document.createRange();

    range.selectNodeContents(node);

    return Array.from(
      range.getClientRects()
    ).filter(
      (rect) =>
        rect.width > 0 &&
        rect.height > 0
    );
  }

  function glyphRects(node) {
    const result = [];
    const walker = document.createTreeWalker(
      node,
      NodeFilter.SHOW_TEXT
    );

    const textNodes = [];

    while (walker.nextNode()) {
      textNodes.push(walker.currentNode);
    }

    for (const textNode of textNodes) {
      const text = textNode.textContent || "";

      for (let offset = 0; offset < text.length;) {
        const codePoint =
          text.codePointAt(offset) || 0;

        const length =
          codePoint > 0xffff ? 2 : 1;

        const value =
          text.slice(offset, offset + length);

        const range = document.createRange();

        range.setStart(textNode, offset);
        range.setEnd(
          textNode,
          offset + length
        );

        const rect = Array.from(
          range.getClientRects()
        ).find(
          (item) =>
            item.width > 0 &&
            item.height > 0
        );

        if (rect && /\S/.test(value)) {
          result.push(rect);
        }

        offset += length;
      }
    }

    return result;
  }

  function textStats(node) {
    const elementRects =
      Array.from(node.getClientRects());

    const fragments =
      rangeRects(node);

    const glyphs =
      glyphRects(node);

    const lines =
      groupedLines(fragments);

    const glyphLines =
      groupedLines(glyphs);

    const overflowPx = Math.max(
      0,
      node.scrollWidth - node.clientWidth
    );

    const computed =
      getComputedStyle(node);

    return {
      elementRectCount: elementRects.length,
      rangeRectCount: fragments.length,
      lineCount: lines.length,
      lastLineGlyphs:
        glyphLines.length === 0
          ? 0
          : glyphLines[glyphLines.length - 1].count,
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
      overflowPx,
      textOverflow: computed.textOverflow,
      whiteSpace: computed.whiteSpace
    };
  }

  function inspectText(
    node,
    label
  ) {
    if (!node) {
      return fail(
        "B1_TEXT_NODE_MISSING",
        { label }
      );
    }

    const stats = textStats(node);

    if (stats.elementRectCount === 0) {
      return fail(
        "B1_TEXT_NODE_NOT_RENDERED",
        { label, stats }
      );
    }

    if (stats.rangeRectCount === 0) {
      return fail(
        "B1_TEXT_RANGE_NOT_RENDERED",
        { label, stats }
      );
    }

    if (stats.overflowPx > epsilon) {
      return fail(
        "B1_TEXT_HORIZONTAL_OVERFLOW",
        { label, stats }
      );
    }

    if (stats.textOverflow === "ellipsis") {
      return fail(
        "B1_TEXT_ELLIPSIS_FORBIDDEN",
        { label, stats }
      );
    }

    if (
      stats.lineCount > 1 &&
      stats.lastLineGlyphs <= 1
    ) {
      return fail(
        "B1_SINGLE_GLYPH_LAST_LINE",
        { label, stats }
      );
    }

    return {
      ok: true,
      label,
      stats
    };
  }

  const metrics =
    Array.from(
      document.querySelectorAll(".guide-metric")
    );

  const metricResults = [];

  for (let index = 0; index < metrics.length; index += 1) {
    const metric = metrics[index];

    const label =
      metric.querySelector(":scope > div");

    const value =
      metric.querySelector(":scope > strong");

    const labelResult = inspectText(
      label,
      "metric-" + index + "-title"
    );

    if (!labelResult.ok) {
      return labelResult;
    }

    const valueResult = inspectText(
      value,
      "metric-" + index + "-value"
    );

    if (!valueResult.ok) {
      return valueResult;
    }

    metricResults.push({
      label: labelResult.stats,
      value: valueResult.stats
    });
  }

  const documentWidth =
    document.documentElement.scrollWidth;

  const bodyWidth =
    document.body.scrollWidth;

  const horizontalOverflowPx =
    Math.max(
      0,
      documentWidth - window.innerWidth,
      bodyWidth - window.innerWidth
    );

  if (horizontalOverflowPx > epsilon) {
    return fail(
      "B1_DOCUMENT_HORIZONTAL_OVERFLOW",
      {
        documentWidth,
        bodyWidth,
        viewportWidth: window.innerWidth,
        horizontalOverflowPx
      }
    );
  }

  let maxOverlapPx = 0;

  if (panelIndex !== null) {
    const back =
      document.querySelector(".guide-back");

    const tabbar =
      document.getElementById("tabs");

    const sections =
      Array.from(
        document.querySelectorAll(
          "#panels > section"
        )
      );

    const target =
      sections[panelIndex];

    if (!back || !tabbar || !target) {
      return fail(
        "B1_SCROLL_TARGET_MISSING",
        {
          panelIndex,
          sectionCount: sections.length
        }
      );
    }

    const backRect =
      back.getBoundingClientRect();

    const tabRect =
      tabbar.getBoundingClientRect();

    const title =
      target.querySelector("h2, h3, h4");

    if (!title) {
      return fail(
        "B1_TARGET_TITLE_MISSING",
        { panelIndex }
      );
    }

    const titleRect =
      title.getBoundingClientRect();

    const targetRect =
      target.getBoundingClientRect();

    const tabOverlap =
      Math.max(
        0,
        backRect.bottom - tabRect.top
      );

    const titleOverlap =
      Math.max(
        0,
        backRect.bottom - titleRect.top
      );

    const targetTabOverlap =
      Math.max(
        0,
        tabRect.bottom - targetRect.top
      );

    maxOverlapPx = Math.max(
      tabOverlap,
      titleOverlap,
      targetTabOverlap
    );

    if (tabOverlap > epsilon) {
      return fail(
        "B1_GUIDE_BACK_TABBAR_OVERLAP",
        {
          panelIndex,
          backBottom: backRect.bottom,
          tabTop: tabRect.top,
          tabOverlap
        }
      );
    }

    if (titleOverlap > epsilon) {
      return fail(
        "B1_GUIDE_BACK_TARGET_TITLE_OVERLAP",
        {
          panelIndex,
          backBottom: backRect.bottom,
          titleTop: titleRect.top,
          titleOverlap
        }
      );
    }

    if (targetTabOverlap > epsilon) {
      return fail(
        "B1_TABBAR_TARGET_OVERLAP",
        {
          panelIndex,
          tabBottom: tabRect.bottom,
          targetTop: targetRect.top,
          targetTabOverlap
        }
      );
    }
  }

  return {
    ok: true,
    panelIndex,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio
    },
    metricResults,
    horizontalOverflowPx,
    maxOverlapPx
  };
}
`;

export function b1LayoutExpression(
  panelIndex: number | null
): string {
  return (
    "(" +
    B1_LAYOUT_ASSERTION_SOURCE +
    ")(" +
    (
      panelIndex === null
        ? "null"
        : String(panelIndex)
    ) +
    ")"
  );
}

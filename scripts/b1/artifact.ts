import assert from "node:assert/strict";

import {
  execFileSync,
} from "node:child_process";

import {
  createHash,
} from "node:crypto";

import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";

import {
  dirname,
  join,
  resolve,
} from "node:path";

import {
  fileURLToPath,
} from "node:url";

import {
  SOURCE_PINS,
  parseEvidence,
  validateDemoEvidence,
} from "../p0-1/demo.ts";

export const FROZEN_DEMO_SHA256 =
  "07c4e1eb082bd390277d165fd01d4807f98ca0a5cf7e92ab603693e800b3f670";

export const FROZEN_GH_PAGES_COMMIT =
  "9cea5e5";

export const B1_ARTIFACT_NAME =
  "VeriBoard-Demo-B1.html";

export const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../.."
);

export const B1_OUTPUT_DIR = join(
  REPO_ROOT,
  ".cache",
  "b1"
);

const PAYLOAD_IDS = [
  "vb-report-data",
  "vb-images",
  "vb-guide-data",
] as const;

type PayloadId = typeof PAYLOAD_IDS[number];

const B1_STYLE = String.raw`
/* VERIBOARD_B1_LAYOUT_POLISH */

:root {
  --b1-guide-back-height: 0px;
  --b1-tabbar-height: 0px;
  --b1-guide-clearance: 80px;
}

.guide-metric > div,
.guide-metric > strong {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: normal;
  word-break: keep-all;
}

@media (max-width: 700px) {
  .guide-metric {
    padding-inline: 10px;
  }

  .guide-metric > div {
    font-size: clamp(9.5px, 2.4vw, 11px);
    line-height: 1.2;
    letter-spacing: -0.4px;
    white-space: nowrap;
  }

  .guide-metric > strong {
    font-size: clamp(17px, 4.9vw, 25px);
    line-height: 1.15;
    letter-spacing: -0.75px;
    white-space: nowrap;
  }

  .guide-metric:nth-child(2) > strong {
    font-size: clamp(17px, 4.7vw, 24px);
  }
}

#panels {
  padding-bottom: calc(
    var(--b1-guide-clearance, 80px) + 24px
  );
}

#panels > section {
  scroll-margin-top:
    var(--b1-guide-clearance, 80px);
}
`;

const OLD_SCROLL_PANEL = `  function scrollPanel(index) {
    const target = panels[index].outer;

    target.focus({ preventScroll: true });

    target.scrollIntoView({
      block: "start",
      behavior: reduced.matches ? "auto" : "smooth"
    });
  }`;

const NEW_SCROLL_PANEL = `  function syncGuideGeometry() {
    const back = document.querySelector(".guide-back");
    const tabbar = document.getElementById("tabs");

    if (!back || !tabbar) {
      throw new Error("B1_GUIDE_GEOMETRY_TARGET_MISSING");
    }

    const backHeight = Math.ceil(
      back.getBoundingClientRect().height
    );

    const tabbarHeight = Math.ceil(
      tabbar.getBoundingClientRect().height
    );

    const clearance =
      backHeight + tabbarHeight + 8;

    document.documentElement.style.setProperty(
      "--b1-guide-back-height",
      backHeight + "px"
    );

    document.documentElement.style.setProperty(
      "--b1-tabbar-height",
      tabbarHeight + "px"
    );

    document.documentElement.style.setProperty(
      "--b1-guide-clearance",
      clearance + "px"
    );

    return {
      backHeight,
      tabbarHeight,
      clearance,
    };
  }

  function scrollPanel(index) {
    const target = panels[index].outer;

    target.focus({ preventScroll: true });

    const geometry = syncGuideGeometry();
    const tabbar = document.getElementById("tabs");

    if (!tabbar) {
      throw new Error("B1_TABBAR_MISSING");
    }

    const desiredTabbarTop =
      geometry.backHeight + 8;

    const currentTabbarTop =
      tabbar.getBoundingClientRect().top;

    const destination =
      window.scrollY +
      currentTabbarTop -
      desiredTabbarTop;

    window.scrollTo({
      top: Math.max(0, destination),
      behavior: reduced.matches ? "auto" : "smooth"
    });
  }`;

const OLD_GUIDE_INIT = `  choose(0);
  preview();

  document.title = "VeriBoard · 30 秒真实修复体验";`;

const NEW_GUIDE_INIT = `  choose(0);
  preview();

  syncGuideGeometry();

  window.addEventListener(
    "resize",
    syncGuideGeometry,
    { passive: true }
  );

  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(
      syncGuideGeometry
    );

    const back =
      document.querySelector(".guide-back");

    const tabbar =
      document.getElementById("tabs");

    if (back) observer.observe(back);
    if (tabbar) observer.observe(tabbar);
  }

  document.title = "VeriBoard · 30 秒真实修复体验";`;

function sha256(value: Buffer | string): string {
  return createHash("sha256")
    .update(value)
    .digest("hex");
}

function normalizeLf(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

function uniqueMatch(
  matches: RegExpMatchArray[],
  label: string
): RegExpMatchArray {
  assert.equal(matches.length, 1, label);
  return matches[0]!;
}

function extractPayload(
  html: string,
  id: PayloadId
): string {
  const match = uniqueMatch(
    [
      ...html.matchAll(
        new RegExp(
          `<script\\b[^>]*\\bid="${id}"[^>]*>` +
          `([\\s\\S]*?)<\\/script>`,
          "gi"
        )
      ),
    ],
    "B1_PAYLOAD_COUNT:" + id
  );

  return match[1]!;
}

export function readExecutableScript(
  html: string
): string {
  return uniqueMatch(
    [
      ...html.matchAll(
        /<script>([\s\S]*?)<\/script>/g
      ),
    ],
    "B1_EXECUTABLE_SCRIPT_COUNT"
  )[1]!;
}

export function readStyle(
  html: string
): string {
  return uniqueMatch(
    [
      ...html.matchAll(
        /<style>([\s\S]*?)<\/style>/g
      ),
    ],
    "B1_STYLE_COUNT"
  )[1]!;
}

function replaceExactly(
  source: string,
  search: string,
  replacement: string,
  label: string
): string {
  assert.equal(
    source.split(search).length,
    2,
    label
  );

  return source.replace(
    search,
    () => replacement
  );
}

function cspHash(value: string): string {
  return createHash("sha256")
    .update(value, "utf8")
    .digest("base64");
}

function replaceCspHash(
  html: string,
  directive: "script-src" | "style-src",
  hash: string
): string {
  const pattern =
    directive === "script-src"
      ? /script-src 'sha256-[^']+'/g
      : /style-src 'sha256-[^']+'/g;

  const matches = [...html.matchAll(pattern)];

  assert.equal(
    matches.length,
    1,
    "B1_CSP_DIRECTIVE_COUNT:" + directive
  );

  return html.replace(
    pattern,
    `${directive} 'sha256-${hash}'`
  );
}

function verifyFrozenBytes(
  bytes: Buffer,
  source: string
): Buffer {
  assert.equal(
    sha256(bytes),
    FROZEN_DEMO_SHA256,
    "B1_FROZEN_DEMO_DIGEST_MISMATCH:" + source
  );

  assert(
    bytes.toString("utf8")
      .startsWith("<!DOCTYPE html>"),
    "B1_FROZEN_DEMO_DOCTYPE_MISSING"
  );

  return bytes;
}

export function loadFrozenDemoHtml(): string {
  const configuredPath =
    process.env.VB_B1_BASE_HTML;

  if (configuredPath) {
    assert(
      existsSync(configuredPath),
      "B1_CONFIGURED_BASE_HTML_MISSING"
    );

    return verifyFrozenBytes(
      readFileSync(configuredPath),
      configuredPath
    ).toString("utf8");
  }

  const candidates = [
    join(
      REPO_ROOT,
      "dist",
      "release",
      "VeriBoard-Demo.html"
    ),

    join(
      REPO_ROOT,
      "release",
      "p0-1",
      "VeriBoard-Demo.html"
    ),

    join(
      REPO_ROOT,
      "dist",
      "pages",
      "index.html"
    ),
  ];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;

    return verifyFrozenBytes(
      readFileSync(candidate),
      candidate
    ).toString("utf8");
  }

  const bytes = execFileSync(
    "git",
    [
      "show",
      `${FROZEN_GH_PAGES_COMMIT}:index.html`,
    ],
    {
      cwd: REPO_ROOT,
      maxBuffer: 8 * 1024 * 1024,
    }
  );

  return verifyFrozenBytes(
    bytes,
    `${FROZEN_GH_PAGES_COMMIT}:index.html`
  ).toString("utf8");
}

function verifyEvidencePayload(
  html: string
): void {
  const evidence = parseEvidence(html);
  const expectedGuide =
    validateDemoEvidence(evidence);

  assert.deepEqual(
    JSON.parse(
      extractPayload(html, "vb-guide-data")
    ),
    expectedGuide,
    "B1_GUIDE_PAYLOAD_INVALID"
  );

  const images = JSON.parse(
    extractPayload(html, "vb-images")
  ) as Record<string, string>;

  const expectedImages = Object.keys(
    SOURCE_PINS
  )
    .filter((name) => name.endsWith(".png"))
    .sort();

  assert.deepEqual(
    Object.keys(images).sort(),
    expectedImages,
    "B1_IMAGE_SET_MISMATCH"
  );

  for (const name of expectedImages) {
    const value = images[name]!;

    assert.match(
      value,
      /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/,
      "B1_IMAGE_DATA_URI_INVALID:" + name
    );

    const bytes = Buffer.from(
      value.slice("data:image/png;base64,".length),
      "base64"
    );

    assert.equal(
      sha256(bytes),
      SOURCE_PINS[name as keyof typeof SOURCE_PINS],
      "B1_IMAGE_BYTES_DRIFT:" + name
    );
  }
}

export function buildB1Html(
  frozenHtml: string
): string {
  const base = normalizeLf(frozenHtml);

  assert.equal(
    sha256(Buffer.from(base, "utf8")),
    FROZEN_DEMO_SHA256,
    "B1_INPUT_IS_NOT_FROZEN_DEMO"
  );

  verifyEvidencePayload(base);

  let script = readExecutableScript(base);

  script = replaceExactly(
    script,
    `      "VeriBoard 电气与物理审查",`,
    `      "VeriBoard 电气物理审查",`,
    "B1_METRIC_LABEL_PATCH_POINT_CHANGED"
  );

  script = replaceExactly(
    script,
    OLD_SCROLL_PANEL,
    NEW_SCROLL_PANEL,
    "B1_SCROLL_PANEL_PATCH_POINT_CHANGED"
  );

  script = replaceExactly(
    script,
    OLD_GUIDE_INIT,
    NEW_GUIDE_INIT,
    "B1_GUIDE_INIT_PATCH_POINT_CHANGED"
  );

  const oldStyle = readStyle(base);
  const style = oldStyle + "\n" + B1_STYLE;

  let result = replaceExactly(
    base,
    `<style>${oldStyle}</style>`,
    `<style>${style}</style>`,
    "B1_STYLE_REPLACEMENT_FAILED"
  );

  result = replaceExactly(
    result,
    `<script>${readExecutableScript(base)}</script>`,
    `<script>${script}</script>`,
    "B1_SCRIPT_REPLACEMENT_FAILED"
  );

  result = replaceCspHash(
    result,
    "style-src",
    cspHash(style)
  );

  result = replaceCspHash(
    result,
    "script-src",
    cspHash(script)
  );

  verifyB1Html(result, base);

  return result;
}

export function verifyB1Html(
  html: string,
  frozenHtml: string
): void {
  const b1 = normalizeLf(html);
  const frozen = normalizeLf(frozenHtml);

  assert.equal(
    sha256(Buffer.from(frozen, "utf8")),
    FROZEN_DEMO_SHA256,
    "B1_FROZEN_REFERENCE_INVALID"
  );

  for (const id of PAYLOAD_IDS) {
    assert.equal(
      extractPayload(b1, id),
      extractPayload(frozen, id),
      "B1_PAYLOAD_BYTE_DRIFT:" + id
    );
  }

  verifyEvidencePayload(b1);

  const script = readExecutableScript(b1);
  const style = readStyle(b1);

  assert(
    style.includes(
      "VERIBOARD_B1_LAYOUT_POLISH"
    ),
    "B1_STYLE_MARKER_MISSING"
  );

  assert.match(
    style,
    /white-space:\s*nowrap/,
    "B1_METRIC_NOWRAP_RULE_MISSING"
  );

  assert.match(
    style,
    /--b1-guide-clearance/,
    "B1_GUIDE_CLEARANCE_VARIABLE_MISSING"
  );

  assert.match(
    script,
    /B1_GUIDE_GEOMETRY_TARGET_MISSING/,
    "B1_GUIDE_RUNTIME_MISSING"
  );

  assert.match(
    script,
    /window\.scrollTo/,
    "B1_SCROLL_CORRECTION_MISSING"
  );

  assert(
    !/<\/script/i.test(script),
    "B1_SCRIPT_BREAKOUT"
  );

  assert(
    !/<\/style/i.test(style),
    "B1_STYLE_BREAKOUT"
  );

  assert(
    !/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\s*\(/.test(
      script
    ),
    "B1_NETWORK_API_PRESENT"
  );

  assert(
    !script.includes("innerHTML"),
    "B1_INNERHTML_PRESENT"
  );

  assert(
    !html.includes("unsafe-inline"),
    "B1_UNSAFE_INLINE_PRESENT"
  );

  assert(
    html.includes(
      `style-src 'sha256-${cspHash(style)}'`
    ),
    "B1_STYLE_CSP_MISMATCH"
  );

  assert(
    html.includes(
      `script-src 'sha256-${cspHash(script)}'`
    ),
    "B1_SCRIPT_CSP_MISMATCH"
  );

  const evidence = parseEvidence(b1);
  const expectedGuide =
    validateDemoEvidence(evidence);

  assert.deepEqual(
    JSON.parse(
      extractPayload(b1, "vb-guide-data")
    ),
    expectedGuide,
    "B1_GUIDE_DATA_DRIFT"
  );
}

export function writeB1Artifact(
  html: string
): {
  bytes: number;
  sha256: string;
} {
  mkdirSync(B1_OUTPUT_DIR, {
    recursive: true,
  });

  const output = join(
    B1_OUTPUT_DIR,
    B1_ARTIFACT_NAME
  );

  const bytes = Buffer.from(html, "utf8");

  writeFileSync(output, bytes);

  assert.equal(
    readFileSync(output).equals(bytes),
    true,
    "B1_ARTIFACT_WRITE_MISMATCH"
  );

  return {
    bytes: bytes.length,
    sha256: sha256(bytes),
  };
}

export function readEmbeddedPayload(
  html: string,
  id: PayloadId
): string {
  return extractPayload(html, id);
}

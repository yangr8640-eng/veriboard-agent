import assert from "node:assert/strict";

import {
  readFileSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  test,
} from "node:test";

import {
  ROOT,
} from "../p0-1/common.ts";

import {
  MAIN_CSP,
} from "../../apps/studio/src/assets.ts";

function read(
  path: string
): string {
  return readFileSync(
    join(ROOT, path),
    "utf8"
  );
}

test(
  "S306 前端安全条、CSP 和 DOM 安全契约",
  () => {
    const html = read(
      "apps/studio/public/index.html"
    );

    const css = read(
      "apps/studio/public/app.css"
    );

    const js = read(
      "apps/studio/public/app.js"
    );

    const core =
      "🔒 嘉立创伴侣 · 只读检查（当前工程已绑定源文件快照；允许工程体检与证据查看，禁止修复、迁移及外部模型调用）";

    assert.ok(html.includes(core));

    assert.match(
      html,
      /id="companion-bar"/
    );

    assert.match(
      html,
      /id="companion-bound-sha"/
    );

    assert.match(
      html,
      /id="companion-current-sha"/
    );

    assert.doesNotMatch(
      html,
      /<script(?![^>]*\bsrc=)/i
    );

    assert.doesNotMatch(
      html,
      /<style\b/i
    );

    assert.doesNotMatch(
      html,
      /\sstyle\s*=/i
    );

    assert.doesNotMatch(
      html,
      /https?:\/\//i
    );

    assert.doesNotMatch(
      css,
      /@import\b|url\s*\(/i
    );

    assert.doesNotMatch(
      js,
      /\binnerHTML\b/
    );

    assert.doesNotMatch(
      js,
      /\beval\s*\(/
    );

    assert.match(
      js,
      /\bstate\?\.\s*companion\b/
    );

    assert.match(
      js,
      /\blatest\.companion\b/
    );

    assert.match(
      js,
      /companionState\s*\(\s*\)/
    );

    assert.match(
      js,
      /snapshotState/
    );

    assert.ok(
      js.includes(
        "assertCompanionRequest"
      )
    );

    assert.ok(
      js.includes(
        "COMPANION_DRIFT_TEXT"
      )
    );

    assert.match(
      MAIN_CSP,
      /default-src 'none'/
    );

    assert.match(
      MAIN_CSP,
      /script-src 'self'/
    );

    assert.match(
      MAIN_CSP,
      /style-src 'self'/
    );

    assert.match(
      MAIN_CSP,
      /connect-src 'self'/
    );

    assert.doesNotMatch(
      MAIN_CSP,
      /unsafe-inline|unsafe-eval/
    );
  }
);

test(
  "S307 源树探针保持绑定摘要不可变",
  () => {
    const projects = read(
      "apps/studio/src/projects.ts"
    );

    const server = read(
      "apps/studio/src/server.ts"
    );

    assert.match(
      projects,
      /probe\s*\(\s*projectId/
    );

    assert.match(
      projects,
      /currentTreeSha256/
    );

    assert.match(
      projects,
      /manifestDev/
    );

    assert.match(
      server,
      /registry\.probe\s*\(/
    );

    assert.match(
      server,
      /snapshotState/
    );

    assert.match(
      server,
      /currentTreeSha256/
    );
  }
);

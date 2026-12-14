import { randomBytes } from "node:crypto";

import {
  encodeInlineEvidence,
} from "./public-evidence.ts";

import { REPORT_STYLE } from "./report-style.ts";
import { REPORT_CLIENT } from "./report-client.ts";
import { REPORT_PCB_CLIENT } from "./report-pcb-client.ts";

export function renderInteractiveReport(data: unknown): string {
  const nonce = randomBytes(18).toString("base64");

  const payload = encodeInlineEvidence(data);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' file:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>VeriBoard · 硬件验证证据工作台</title>
<style nonce="${nonce}">
${REPORT_STYLE}
</style>
</head>
<body>
<div class="shell">
  <header class="hero">
    <div class="eyebrow">VERIBOARD / HARDWARE EVIDENCE / 3E</div>
    <h1>真源造板 · 硬件验证证据工作台</h1>
    <div id="project-meta" class="muted"></div>
    <div id="hero-actions" class="toolbar no-print"></div>
  </header>

  <main>
    <div id="kpis" class="kpis"></div>

    <nav id="tabs" class="tabbar no-print"
      role="tablist" aria-label="证据工作台"></nav>

    <div id="panels"></div>
  </main>

  <footer>
    VeriBoard 3E-E1 · 本地离线证据包。
    电气约束与物理测量按各自证据来源展示。
    自动化回读结果不替代实物上电、温升和信号完整性测试。
  </footer>

  <div id="live" role="status" aria-live="polite"></div>

  <noscript>
    本报告的交互功能需要启用浏览器 JavaScript。
    可直接查看同目录下的 JSON 证据文件。
  </noscript>
</div>

<script type="application/json" id="vb-report-data" nonce="${nonce}">${payload}</script>

<script nonce="${nonce}">
"use strict";
(function () {
${REPORT_PCB_CLIENT}
${REPORT_CLIENT}
})();
</script>
</body>
</html>`;
}

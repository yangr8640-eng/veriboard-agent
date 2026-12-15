import {
  existsSync,

  lstatSync,

  readFileSync,
} from "node:fs";

import {
  join,
} from "node:path";

import {
  REPO_ROOT,
} from "../../runtime/path-policy.ts";

import {
  checkedRegular,

  sha256,
} from "../../project-workspace/src/tree.ts";

import {
  check,
  StudioError,
} from "./guard.ts";

import type {
  StudioJob,
} from "./jobs.ts";

export const MAIN_CSP = [
  "default-src 'none'",

  "script-src 'self'",

  "style-src 'self'",

  "img-src 'self' data:",

  "connect-src 'self'",

  "frame-src 'self'",

  "font-src 'self'",

  "worker-src 'none'",

  "object-src 'none'",

  "base-uri 'none'",

  "form-action 'none'",

  "frame-ancestors 'none'",
].join("; ");

export const REPORT_CSP = [
  "sandbox",

  "default-src 'none'",

  "script-src 'none'",

  "style-src 'none'",

  "connect-src 'none'",

  "object-src 'none'",

  "base-uri 'none'",

  "form-action 'none'",

  "frame-ancestors 'self'",
].join("; ");

export const DEMO_CSP = [
  "sandbox allow-scripts",

  "default-src 'none'",

  "script-src 'unsafe-inline'",

  "style-src 'unsafe-inline'",

  "img-src data:",

  "font-src data:",

  "media-src data:",

  "connect-src 'none'",

  "frame-src 'none'",

  "worker-src 'none'",

  "object-src 'none'",

  "base-uri 'none'",

  "form-action 'none'",

  "frame-ancestors 'self'",
].join("; ");

const DEMO_SHA256 =
  "07c4e1eb082bd390277d165fd01d4807f98ca0a5cf7e92ab603693e800b3f670";

const PUBLIC_ROOT = join(
  REPO_ROOT,

  "apps",
  "studio",
  "public"
);

const SHELL_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>VeriBoard Studio</title>
<link rel="stylesheet" href="/app.css">
<script src="/app.js" defer></script>
</head>
<body>
<main>
<h1>VeriBoard Studio</h1>
<p>本地工程工作台 · 原工程隔离保护</p>
<p id="status" role="status">正在建立本地安全会话…</p>
<button id="doctor" type="button" disabled>检查本地环境</button>
<pre id="result"></pre>
</main>
</body>
</html>`;

const SHELL_CSS = `
:root{
  color-scheme:dark;
  font-family:system-ui,sans-serif;
  background:#0c1421;
  color:#eef4ff
}
main{
  margin:8vh auto;
  max-width:880px;
  padding:24px
}
button{
  color:#072421;
  background:#53ddc3;
  padding:12px 20px;
  border:0;
  border-radius:7px;
  cursor:pointer
}
button:disabled{
  opacity:.5
}
pre{
  white-space:pre-wrap;
  overflow-wrap:anywhere;
  color:#b8cce5
}`;

const SHELL_JS = `
"use strict";

const statusNode = document.getElementById("status");
const resultNode = document.getElementById("result");
const doctorButton = document.getElementById("doctor");

let csrf = "";

async function api(path, body) {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",

    credentials: "same-origin",

    cache: "no-store",

    headers: {
      "X-VeriBoard-Token": csrf,

      ...(body === undefined
        ? {}
        : {"Content-Type": "application/json"})
    },

    ...(body === undefined
      ? {}
      : {body: JSON.stringify(body)})
  });

  const value = await response.json();

  if (!response.ok) {
    throw new Error(value.error || "STUDIO_REQUEST_FAILED");
  }

  return value;
}

async function initialize() {
  const boot = new URLSearchParams(
    location.hash.slice(1)
  ).get("boot");

  history.replaceState(null, "", "/");

  if (boot) {
    const response = await fetch("/api/bootstrap", {
      method: "POST",

      credentials: "same-origin",

      cache: "no-store",

      headers: {
        "Content-Type": "application/json"
      },

      body: JSON.stringify({boot})
    });

    const value = await response.json();

    if (!response.ok) {
      throw new Error(value.error);
    }

    csrf = value.csrf;

    // 仅保存当前标签页的反 CSRF 值。
    // 主会话凭据使用 HttpOnly Cookie。
    // 任何模型凭据不得进入浏览器存储。
    sessionStorage.setItem("vb-studio-csrf", csrf);
  } else {
    csrf = sessionStorage.getItem("vb-studio-csrf") || "";
  }

  if (!csrf) {
    throw new Error("STUDIO_BOOTSTRAP_REQUIRED");
  }

  const state = await api("/api/state");

  statusNode.textContent =
    "安全会话已建立。已登记工程 " +
    state.projects.length + " 个。";

  doctorButton.disabled = false;
}

doctorButton.addEventListener("click", async () => {
  doctorButton.disabled = true;

  try {
    let job = await api("/api/jobs", {
      command: "doctor"
    });

    while (job.state === "RUNNING") {
      await new Promise(resolve =>
        setTimeout(resolve, 400)
      );

      job = await api("/api/jobs/" + job.jobId);
    }

    resultNode.textContent =
      JSON.stringify(job.result || job.error, null, 2);
  } catch (error) {
    resultNode.textContent = String(error.message);
  } finally {
    doctorButton.disabled = false;
  }
});

initialize().catch(() => {
  sessionStorage.removeItem("vb-studio-csrf");

  statusNode.textContent =
    "安全会话不可用，请使用本次启动生成的引导链接。";
});
`;

const STATIC_FILES = {
  "/": {
    file: "index.html",

    mime: "text/html; charset=utf-8",

    fallback: SHELL_HTML,
  },

  "/app.css": {
    file: "app.css",

    mime: "text/css; charset=utf-8",

    fallback: SHELL_CSS,
  },

  "/app.js": {
    file: "app.js",

    mime: "text/javascript; charset=utf-8",

    fallback: SHELL_JS,
  },
} as const;

function readAsset(
  path: string,

  maxBytes: number
): Buffer {
  const file = checkedRegular(path);

  const stat = lstatSync(file);

  check(
    stat.size > 0 &&
      stat.size <= maxBytes,

    "STUDIO_ASSET_SIZE_INVALID",

    500
  );

  const bytes = readFileSync(file);

  check(
    bytes.length === stat.size,

    "STUDIO_ASSET_CHANGED",

    500
  );

  return bytes;
}

export function staticAsset(path: string) {
  if (!Object.hasOwn(STATIC_FILES, path)) {
    return null;
  }

  const entry =
    STATIC_FILES[path as keyof typeof STATIC_FILES];

  const file = join(
    PUBLIC_ROOT,

    entry.file
  );

  return {
    mime: entry.mime,

    bytes: existsSync(file)
      ? readAsset(file, 4 * 1024 * 1024)
      : Buffer.from(entry.fallback, "utf8"),
  };
}

export function verifiedDemo(): Buffer {
  const locations = [
    join(
      REPO_ROOT,

      "release",
      "p0-1",
      "VeriBoard-Demo.html"
    ),

    join(
      REPO_ROOT,

      "dist",
      "release",
      "VeriBoard-Demo.html"
    ),
  ];

  for (const path of locations) {
    if (!existsSync(path)) continue;

    const bytes = readAsset(
      path,

      4 * 1024 * 1024
    );

    check(
      sha256(bytes) === DEMO_SHA256,

      "STUDIO_DEMO_DIGEST_MISMATCH",

      409
    );

    return bytes;
  }

  throw new StudioError(
    404,

    "STUDIO_DEMO_NOT_INSTALLED"
  );
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderReport(
  job: StudioJob
): string {
  check(
    job.state !== "RUNNING" &&
      job.result,

    "STUDIO_REPORT_NOT_READY",

    409
  );

  const {
    externalPreview: _preview,

    ...evidence
  } = job.result;

  const document = {
    schemaVersion: "studio-readonly-report-v1",

    command: job.command,

    state: job.state,

    startedAtIso: job.startedAtIso,

    finishedAtIso: job.finishedAtIso,

    result: evidence,

    hardwareRelease: "HOLD",
  };

  const content = escapeHtml(
    JSON.stringify(document, null, 2)
  );

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<title>VeriBoard 只读工程证据</title>
</head>
<body>
<h1>VeriBoard · 只读工程证据</h1>
<p>实物放行 HOLD</p>
<p>此页面不具备工程修改权限。</p>
<pre>${content}</pre>
</body>
</html>`;
}

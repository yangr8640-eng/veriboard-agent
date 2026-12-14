#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  join,
  resolve,
} from "node:path";

import {
  DEMO_NAME,
  PAGES_DIR,
  RELEASE_DIR,
  readRegular,
  sha256,
} from "./p0-1/common.ts";

import {
  readSourceFiles,
  verifyDemoHtml,
} from "./p0-1/demo.ts";

const args = process.argv.slice(2);

assert(args.length <= 1, "TOO_MANY_ARGUMENTS");

const file = args[0]
  ? resolve(args[0])
  : join(RELEASE_DIR, DEMO_NAME);

const bytes = readRegular(file);

const html = bytes.toString("utf8");

assert(
  Buffer.from(html, "utf8").equals(bytes),
  "DEMO_INVALID_UTF8"
);

verifyDemoHtml(
  html,
  args[0] ? undefined : readSourceFiles()
);

if (!args[0]) {
  const pages = readRegular(
    join(PAGES_DIR, "index.html")
  );

  assert(bytes.equals(pages), "DEMO_PAGES_NOT_IDENTICAL");
}

console.log(JSON.stringify({
  verified: true,
  bytes: bytes.length,
  sha256: sha256(bytes),
  images: 4,
  sourceRebuilt: !args[0],
}, null, 2));

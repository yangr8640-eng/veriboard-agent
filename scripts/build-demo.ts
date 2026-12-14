#!/usr/bin/env node

import assert from "node:assert/strict";

import {
  captureSource,
  publishLocalDemo,
} from "./p0-1/demo.ts";

const args = process.argv.slice(2);

assert(
  args.length === 0 ||
    (
      args.length === 1 &&
      args[0] === "--capture"
    ),
  "USAGE: build-demo.ts [--capture]"
);

if (args[0] === "--capture") {
  captureSource();

  console.log(JSON.stringify({
    captured: true,
    files: 5,
    source: "B02-silent-fault",
  }, null, 2));
} else {
  const result = publishLocalDemo();

  console.log(JSON.stringify({
    built: true,
    file: "VeriBoard-Demo.html",
    pagesIdentical: true,
    ...result,
  }, null, 2));
}

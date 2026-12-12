import test from "node:test";
import assert from "node:assert/strict";
import { contentRef, verifiedBytes, readPinnedFrame } from "../src/evidence.ts";

test("content integrity and independent frame binding", () => {
  const data = Buffer.from('{"sample":1}'),
    ref = contentRef(data);
  const pin = {
    session: "reopen",
    tree: ref,
    sch: ref,
    protel2: ref,
    pcb: ref,
    native: ref,
    stackup: ref,
  };
  assert.deepEqual(readPinnedFrame({ ...pin }, pin, () => data).pcb, data);
  assert.throws(() => verifiedBytes(ref, () => undefined), /MISSING/);
  assert.throws(() => verifiedBytes(ref, () => Buffer.from("x")), /DIGEST/);
  assert.throws(() => readPinnedFrame({ ...pin, session: "writer" }, pin, () => data));
  const other = Buffer.from("forged");
  assert.throws(() => readPinnedFrame({ ...pin, pcb: contentRef(other) }, pin, () => other));
});

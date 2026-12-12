import test from "node:test";
import assert from "node:assert/strict";
import { countRepair as count } from "../src/core.ts";

test("clean control penalizes false alarm and gratuitous ECO", () => {
  assert.deepEqual(count([], ["x"], new Set<string>(), 1), {
    truth: 0,
    detected: 0,
    repaired: 0,
    fp: 2,
  });
});

test("one-to-one matching rejects duplicates and unproved repair", () => {
  assert.deepEqual(count(["a", "b"], ["a", "a", "b"], new Set(["a"]), 0), {
    truth: 2,
    detected: 2,
    repaired: 1,
    fp: 1,
  });
  assert.throws(() => count(["a", "a"], [], new Set<string>(), 0));
});

import assert from "node:assert/strict";
import test from "node:test";

import {
  play,
  playRules,
  sha,
  type Ask,
  type Result,
} from "../../benchmarks/ablation-3d/arms.ts";

import {
  load,
} from "../../benchmarks/ablation-3d/registry.ts";

import {
  schedule,
  score,
  validate,
} from "../../benchmarks/ablation-3d/stats.ts";

import {
  computeRequestHash,
} from "../../packages/llm-gateway/src/index.ts";

const REGISTRY =
  "de9d5cfc7d40b088b96d11c66f5b0be6e4e10c79b20ba0826dd24e14cdaf5793";

interface Capture {
  slot: string;
  provider: string;
  stage: "p1" | "blind" | "review";
  promptSha256: string;
  legacyRequestHash: string;
}

const cases = load(REGISTRY).cases;

async function capture(
  syntheticAnswer: string
): Promise<{
  requests: Map<string, Capture>;
  results: Result[];
}> {
  const requests = new Map<string, Capture>();
  const results: Result[] = [];

  for (const { c, arm, s } of schedule(cases)) {
    let index = 0;

    const ask: Ask = async q => {
      assert(
        arm !== "A" && arm !== "C",
        "P04A_DETERMINISTIC_PROVIDER_CALL"
      );

      const stage = index === 0
        ? "p1"
        : arm === "E"
          ? "blind"
          : "review";

      assert(index <= 1, "P04A_EXTRA_CALL");

      assert.equal(
        q.purpose,
        `vb3d-${c.id}-${arm}-${stage}`,
        "P04A_PURPOSE_DRIFT"
      );

      assert.equal(q.sampleId, s);

      const legacyProvider = stage === "blind"
        ? "claude"
        : "codex";

      assert.equal(q.providerId, legacyProvider);

      assert.equal(
        q.model,
        legacyProvider === "codex"
          ? "gpt-6.3-astra"
          : "claude-opus-5-5"
      );

      assert.deepEqual(q.params, {
        reasoningEffort:
          legacyProvider === "codex"
            ? "ultra"
            : "max",
      });

      if (stage === "blind") {
        assert.equal(arm, "E");
      }

      if (stage === "review") {
        assert.equal(arm, "D_self");

        assert(
          q.prompt.endsWith(
            JSON.stringify(syntheticAnswer)
          ),
          "P04A_SELF_REVIEW_PARENT_UNBOUND"
        );
      }

      const slot = `${c.id}/${arm}/${s}/${stage}`;

      assert(
        !requests.has(slot),
        "P04A_DUPLICATE_SLOT"
      );

      requests.set(slot, {
        slot,
        provider: legacyProvider,
        stage,
        promptSha256: sha(q.prompt),
        legacyRequestHash: computeRequestHash(q),
      });

      index++;

      // 故意返回无效答案，禁止模型调用。
      return syntheticAnswer;
    };

    const result = await play(
      c.id,
      c.x,
      arm,
      s,
      ask
    );

    assert.equal(result.calls.length, index);

    for (const draft of result.drafts) {
      assert.equal(
        draft,
        null,
        "P04A_INVALID_DRAFT_ACCEPTED"
      );
    }

    results.push(result);
  }

  validate(cases, results);

  return { requests, results };
}

test("Q01 registered cohort and schedules", () => {
  assert.equal(cases.length, 24);
  assert.equal(new Set(cases.map(c => c.id)).size, 24);

  assert.equal(
    cases.filter(c => c.hard).length,
    8
  );

  for (const k of ["F", "R", "S"]) {
    assert.equal(
      cases.filter(c => c.x.k === k).length,
      8
    );

    assert(
      cases.some(c => c.hard && c.x.k === k),
      "P04A_HARD_STRATUM_EMPTY"
    );
  }

  const jobs = schedule(cases);

  assert.equal(jobs.length, 288);

  const expected = {
    A: 24,
    B: 72,
    C: 24,
    D: 72,
    E: 72,
    D_self: 24,
  };

  for (const [arm, count] of Object.entries(expected)) {
    assert.equal(
      jobs.filter(j => j.arm === arm).length,
      count
    );
  }
});

test("Q02 static identities and dependent requests", async () => {
  const a = await capture("P04A_SYNTHETIC_INVALID_A");

  const b = await capture("P04A_SYNTHETIC_INVALID_B");

  assert.equal(a.requests.size, 336);
  assert.equal(b.requests.size, 336);

  assert.equal(a.results.length, 288);
  assert.equal(b.results.length, 288);

  const entries = [...a.requests.values()];

  assert.equal(
    entries.filter(r => r.provider === "codex").length,
    264
  );

  assert.equal(
    entries.filter(r => r.stage === "blind").length,
    72
  );

  assert.equal(
    entries.filter(r => r.stage === "review").length,
    24
  );

  assert.equal(
    new Set(
      entries.map(r => r.legacyRequestHash)
    ).size,
    336
  );

  let fixed = 0;
  let dependent = 0;

  for (const [slot, left] of a.requests) {
    const right = b.requests.get(slot);

    assert(right, "P04A_SLOT_DISAPPEARED");

    if (left.stage === "review") {
      assert.notEqual(
        left.promptSha256,
        right.promptSha256
      );

      assert.notEqual(
        left.legacyRequestHash,
        right.legacyRequestHash
      );

      dependent++;
    } else {
      assert.deepEqual(left, right);
      fixed++;
    }
  }

  assert.equal(fixed, 312);
  assert.equal(dependent, 24);

  console.log(JSON.stringify({
    logicalRequests: 336,
    staticRequests: fixed,
    dependentRequests: dependent,
    codexSlots: 264,
    grokTargetSlots: 72,
    externalModelCalls: 0,
  }));
});

test("Q03 blind prompt independence", async () => {
  const { requests } = await capture(
    "P04A_SYNTHETIC_INVALID_C"
  );

  for (const c of cases) {
    for (const s of [1, 2, 3]) {
      const d = requests.get(
        `${c.id}/D/${s}/p1`
      );

      const e = requests.get(
        `${c.id}/E/${s}/p1`
      );

      const blind = requests.get(
        `${c.id}/E/${s}/blind`
      );

      assert(d && e && blind);

      assert.equal(
        d.promptSha256,
        e.promptSha256,
        "P04A_D_E_PROMPT_DRIFT"
      );

      assert.equal(
        e.promptSha256,
        blind.promptSha256,
        "P04A_BLIND_PROMPT_LEAK"
      );

      assert.notEqual(
        d.legacyRequestHash,
        e.legacyRequestHash
      );

      assert.notEqual(
        e.legacyRequestHash,
        blind.legacyRequestHash
      );
    }
  }
});

test("Q04 deterministic baselines", async () => {
  const forbidden: Ask = async () => {
    throw new Error("P04A_PROVIDER_FORBIDDEN");
  };

  let productPassed = 0;
  let rulesPassed = 0;

  for (const c of cases) {
    const product = await play(
      c.id,
      c.x,
      "C",
      0,
      forbidden
    );

    const rules = await playRules(
      c.id,
      c.x,
      "C",
      0,
      forbidden
    );

    const native = await play(
      c.id,
      c.x,
      "A",
      0,
      forbidden
    );

    assert.equal(product.calls.length, 0);
    assert.equal(rules.calls.length, 0);
    assert.equal(native.calls.length, 0);

    productPassed += score(c, product)[0]![0];
    rulesPassed += score(c, rules)[0]![0];

    assert.deepEqual(
      score(c, native)[0],
      [0, 0],
      "P04A_NATIVE_TASKPASS_NOT_APPLICABLE"
    );
  }

  assert.equal(productPassed, 20);
  assert.equal(rulesPassed, 24);
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  callLlm,
  canonicalJsonStringify,
  computeRequestHash,
  LlmCacheMissError,
  LlmPrivacyViolationError,
  parseClaudeStreamJsonOutput,
  type LlmRequest,
} from "../src/index.ts";

test("computeRequestHash is deterministic and canonicalJsonStringify is key-order independent", () => {
  const a = canonicalJsonStringify({ b: 2, a: { y: true, x: [1, 2] } });
  const b = canonicalJsonStringify({ a: { x: [1, 2], y: true }, b: 2 });
  assert.equal(a, b);

  const req1: LlmRequest = {
    providerId: "codex",
    model: "gpt-6.3-astra",
    purpose: "b01-post-synthesis-critic",
    prompt: "Audit contract JSON",
    params: { reasoningEffort: "medium" },
    sampleId: 0,
  };
  const req2: LlmRequest = {
    sampleId: 0,
    params: { reasoningEffort: "medium" },
    prompt: "Audit contract JSON",
    purpose: "b01-post-synthesis-critic",
    model: "gpt-6.3-astra",
    providerId: "codex",
  };
  assert.equal(computeRequestHash(req1), computeRequestHash(req2));
});

test("callLlm off mode returns null and replay miss throws LlmCacheMissError", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vb-gw-test-"));
  try {
    const req: LlmRequest = {
      providerId: "claude",
      purpose: "unit-test-miss",
      prompt: "Check hardware",
    };

    const offRes = await callLlm(req, { mode: "off", cacheDir: dir });
    assert.equal(offRes, null);

    await assert.rejects(
      () => callLlm(req, { mode: "replay", cacheDir: dir }),
      (err: unknown) => err instanceof LlmCacheMissError
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("callLlm enforces privacy guardrail on both prompt and response", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vb-gw-priv-"));
  try {
    await assert.rejects(
      () =>
        callLlm(
          {
            providerId: "codex",
            purpose: "unit-priv-prompt",
            prompt: "Project path is /home/alice/private-board/secret.eprj3",
          },
          {
            mode: "live",
            cacheDir: dir,
            providerImpl: async () => ({
              actualModel: "mock",
              rawText: "clean",
              latencyMs: 5,
            }),
          }
        ),
      (err: unknown) => err instanceof LlmPrivacyViolationError
    );

    await assert.rejects(
      () =>
        callLlm(
          {
            providerId: "codex",
            purpose: "unit-priv-resp",
            prompt: "Clean prompt",
          },
          {
            mode: "live",
            cacheDir: dir,
            providerImpl: async () => ({
              actualModel: "mock",
              rawText: "Found file under D:/local-workspace/veriboard-agent",
              latencyMs: 5,
            }),
          }
        ),
      (err: unknown) => err instanceof LlmPrivacyViolationError
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("callLlm live write followed by replay round-trip succeeds without invoking provider", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vb-gw-rt-"));
  try {
    const req: LlmRequest = {
      providerId: "claude",
      purpose: "unit-roundtrip",
      prompt: "Blind audit hardware contract",
      sampleId: 0,
    };

    let invocations = 0;
    const liveRes = await callLlm(req, {
      mode: "live",
      cacheDir: dir,
      providerImpl: async () => {
        invocations++;
        return {
          actualModel: "claude-opus-5-5",
          rawText: '{"flaggedRules":["E01_USBC_CC"],"notes":["Missing CC2 pulldown"]}',
          latencyMs: 42,
        };
      },
    });
    assert.ok(liveRes);
    assert.equal(liveRes.fromCache, false);
    assert.equal(liveRes.record.actualModel, "claude-opus-5-5");
    assert.equal(invocations, 1);

    const replayRes = await callLlm(req, {
      mode: "replay",
      cacheDir: dir,
      providerImpl: async () => {
        throw new Error("Provider must not be called in replay mode");
      },
    });
    assert.ok(replayRes);
    assert.equal(replayRes.fromCache, true);
    assert.equal(replayRes.record.requestHash, liveRes.record.requestHash);
    assert.equal(replayRes.record.rawText, liveRes.record.rawText);
    assert.equal(replayRes.record.actualModel, "claude-opus-5-5");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parseClaudeStreamJsonOutput extracts result and actualModel from NDJSON stream", () => {
  const ndjson = [
    '{"type":"system","subtype":"init"}',
    '{"type":"assistant","message":{"content":[{"type":"text","text":"thinking..."}]}}',
    '{"type":"result","is_error":false,"total_cost_usd":0.18,"modelUsage":{"claude-opus-5-5":{"inputTokens":100}},"result":"{\\"flaggedRules\\":[\\"E01_USBC_CC\\"],\\"notes\\":[\\"ok\\"]}"}',
  ].join("\n");
  const parsed = parseClaudeStreamJsonOutput(ndjson);
  assert.equal(parsed.actualModel, "claude-opus-5-5");
  assert.equal(parsed.totalCostUsd, 0.18);
  assert.equal(parsed.rawText, '{"flaggedRules":["E01_USBC_CC"],"notes":["ok"]}');

  assert.throws(
    () =>
      parseClaudeStreamJsonOutput(
        '{"type":"result","is_error":true,"result":"auth error"}'
      ),
    /is_error=true/
  );
});

test("Astra replay requires exact reasoning effort identity", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vb-gw-ultra-"));
  try {
    const legacyReq: LlmRequest = {
      providerId: "codex",
      model: "gpt-6.3-astra",
      purpose: "unit-legacy-compat",
      prompt: "Plan board",
      params: { reasoningEffort: "medium" },
      sampleId: 1,
    };
    await callLlm(legacyReq, {
      mode: "live",
      cacheDir: dir,
      providerImpl: async () => ({
        actualModel: "gpt-6.3-astra",
        rawText: '{"status":"legacy-medium"}',
        latencyMs: 10,
      }),
    });

    const ultraReq: LlmRequest = {
      ...legacyReq,
      params: { reasoningEffort: "ultra" },
    };

    assert.notEqual(
      computeRequestHash(legacyReq),
      computeRequestHash(ultraReq)
    );

    const legacy = await callLlm(legacyReq, {
      mode: "replay",
      cacheDir: dir,
    });
    assert.ok(legacy);
    assert.equal(legacy.replayMatch, "exact");
    assert.equal(legacy.requestedHash, legacy.record.requestHash);
    assert.equal(legacy.record.params?.reasoningEffort, "medium");

    let forbiddenCalls = 0;
    await assert.rejects(
      () =>
        callLlm(ultraReq, {
          mode: "replay",
          cacheDir: dir,
          providerImpl: async () => {
            forbiddenCalls++;
            throw new Error("REPLAY_PROVIDER_FORBIDDEN");
          },
        }),
      (err: unknown) =>
        err instanceof LlmCacheMissError &&
        err.requestHash === computeRequestHash(ultraReq)
    );
    assert.equal(forbiddenCalls, 0);

    // Once an ultra live recording exists, replay matches the exact ultra fixture
    await callLlm(ultraReq, {
      mode: "live",
      cacheDir: dir,
      providerImpl: async () => ({
        actualModel: "gpt-6.3-astra",
        rawText: '{"status":"native-ultra"}',
        latencyMs: 20,
      }),
    });
    const exactReplay = await callLlm(ultraReq, { mode: "replay", cacheDir: dir });
    assert.ok(exactReplay);
    assert.equal(exactReplay.fromCache, true);
    assert.equal(exactReplay.record.params?.reasoningEffort, "ultra");
    assert.equal(exactReplay.record.rawText, '{"status":"native-ultra"}');
    assert.equal(exactReplay.replayMatch, "exact");
    assert.equal(exactReplay.requestedHash, computeRequestHash(ultraReq));

    const implicit = await callLlm(
      { ...ultraReq, params: undefined },
      { mode: "replay", cacheDir: dir }
    );
    assert.ok(implicit);
    assert.equal(implicit.record.requestHash, exactReplay.record.requestHash);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

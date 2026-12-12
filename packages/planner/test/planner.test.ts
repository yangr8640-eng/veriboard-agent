/**
 * TEST FIXTURE — Offline unit tests for `@veriboard/planner`.
 * Uses synthetic prompts and mock `providerImpl` callbacks (never references `fixtures/unseen-3b`).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LlmProviderInvoker } from "../../llm-gateway/src/index.ts";
import {
  extractRequirementLocks,
  loadPlannerCatalogContext,
  planBoard,
  planFromStructured,
  type BoardPlan,
} from "../src/index.ts";

// TEST FIXTURE: valid minimal USB-C sensor BoardPlan (no UART, no SWD, no LED)
function makeValidUsbSensorPlan(): BoardPlan {
  return {
    schemaVersion: "1.0.0",
    family: "usb_sensor",
    board: { widthMm: 44, heightMm: 34, layers: 2, copperOz: 1, ambientC: 25 },
    input: { minV: 4.5, nominalV: 5.0, maxV: 5.5, availableMa: 500 },
    blocks: [
      {
        id: "usb_in",
        kind: "usb_c_sink",
        params: { dataEnabled: false },
        ports: { vbus: "VBUS", gnd: "GND", cc1: "USB_CC1", cc2: "USB_CC2" },
        preferredMpns: ["TYPE-C-31-M-12"],
        reqIds: ["REQ-PWR"],
      },
      {
        id: "pwr_ldo",
        kind: "ldo",
        params: { voutV: 3.3, peakCurrentMa: 150, continuousCurrentMa: 60 },
        ports: { vin: "VBUS", vout: "3V3", gnd: "GND" },
        preferredMpns: ["AMS1117-3.3"],
        reqIds: ["REQ-PWR"],
      },
      {
        id: "mcu",
        kind: "mcu_min",
        params: { requiresBoot0Pull: true, requiresSwdHeader: false },
        ports: {
          vdd: "3V3",
          gnd: "GND",
          nrst: "MCU_NRST",
          boot0: "MCU_BOOT0",
          i2c_scl: "I2C_SCL",
          i2c_sda: "I2C_SDA",
        },
        preferredMpns: ["STM32G030F6P6TR"],
        reqIds: ["REQ-MCU"],
      },
      {
        id: "sensor",
        kind: "i2c_sensor",
        params: { i2cSpeedHz: 400000, requiresHumidity: true },
        ports: { vdd: "3V3", gnd: "GND", scl: "I2C_SCL", sda: "I2C_SDA" },
        preferredMpns: ["AHT20"],
        reqIds: ["REQ-SENSOR"],
      },
      {
        id: "i2c_pu",
        kind: "i2c_pullup",
        params: { speedHz: 400000, estimatedBusCapPf: 120 },
        ports: { scl: "I2C_SCL", sda: "I2C_SDA", vpu: "3V3" },
        preferredMpns: [],
        reqIds: ["REQ-SENSOR"],
      },
    ],
    objectives: ["cost"],
    assumptions: ["TEST FIXTURE plan"],
  };
}

function makeMockProvider(responses: string[]): LlmProviderInvoker {
  let idx = 0;
  return async () => {
    const rawText = responses[Math.min(idx, responses.length - 1)]!;
    idx++;
    return {
      actualModel: "test-fixture-mock-astra",
      rawText,
      latencyMs: 5,
    };
  };
}

describe("@veriboard/planner (TEST FIXTURE)", () => {
  it("extracts synthetic RequirementLocks cleanly (dimensions, voltage, temp, current, package, negations, direct connect)", async () => {
    const ctx = await loadPlannerCatalogContext();
    const synthetic =
      "设计一块 ≤45×35mm 的 12V±10% 供电测试板，环境温度 50°C，结温不得超过 120°C，连续输出 900mA，限定 SOT-23-5 封装，用 AHT20 和 STM32G030，400kHz，不要串口、不要调试口、禁止开关电源。";
    const locks = extractRequirementLocks(synthetic, ctx.admitted);

    assert.equal(locks.boardSize?.widthMm, 45);
    assert.equal(locks.boardSize?.heightMm, 35);
    assert.equal(locks.boardSize?.isUpperBound, true);
    assert.equal(locks.inputVoltage?.nominalV, 12);
    assert.equal(locks.inputVoltage?.tolerancePct, 10);
    assert.equal(locks.ambientTempC?.value, 50);
    assert.equal(locks.maxJunctionTempC?.value, 120);
    assert.equal(locks.continuousCurrentMa?.value, 900);
    assert.equal(locks.i2cSpeedHz?.value, 400000);
    assert.ok(locks.allowedPackages.some((p) => p.pkg === "SOT-23-5"));
    assert.ok(locks.requiredMpns.some((m) => m.mpn === "AHT20"));
    assert.ok(locks.requiredMpns.some((m) => m.mpn === "STM32G030F6P6TR"));
    const forb = new Set(locks.forbiddenFeatures.map((f) => f.feature));
    assert.ok(forb.has("usb_uart"));
    assert.ok(forb.has("swd"));
    assert.ok(forb.has("buck"));

    // Synthetic direct-connect check
    const directText = "只有 5V 供电，SHT40 的电源脚必须直接接 5V，禁止一切稳压，尺寸 30×25mm。";
    const directLocks = extractRequirementLocks(directText, ctx.admitted);
    assert.equal(directLocks.directConnections.length, 1);
    assert.equal(directLocks.directConnections[0]?.voltageV, 5);
    assert.ok(directLocks.forbiddenFeatures.some((f) => f.feature === "regulator"));
  });

  it("returns FEASIBLE on a valid BoardPlan and passes 11/11 preflight gates", async () => {
    const tmpCache = await mkdtemp(join(tmpdir(), "vb-planner-test-"));
    try {
      const validPlan = makeValidUsbSensorPlan();
      const outcome = await planBoard(
        "设计一块 44×34mm 的 USB-C 供电温湿度节点，用 AHT20 和 STM32G030，不要串口、不要调试口和指示灯。",
        {
          mode: "live",
          cacheDir: tmpCache,
          providerImpl: makeMockProvider([JSON.stringify(validPlan)]),
        }
      );
      assert.equal(outcome.status, "FEASIBLE");
      if (outcome.status === "FEASIBLE") {
        assert.equal(outcome.preflight.passed, true);
        assert.equal(outcome.preflight.gates.length, 11);
        assert.equal(outcome.llmMeta.attempts, 1);
      }

      // Structured deterministic path works without LLM
      const det = await planFromStructured(validPlan);
      assert.equal(det.status, "FEASIBLE");
    } finally {
      await rm(tmpCache, { recursive: true, force: true });
    }
  });

  it("retries malformed JSON & extra-property schemas and stops with SEARCH_EXHAUSTED", async () => {
    const tmpCache = await mkdtemp(join(tmpdir(), "vb-planner-test-"));
    try {
      const withExtra = { ...makeValidUsbSensorPlan(), unexpectedField: true };
      const outcome = await planBoard(
        "设计一块 44×34mm 的 USB-C 供电温湿度节点，用 AHT20 和 STM32G030，不要串口和调试口。",
        {
          mode: "live",
          cacheDir: tmpCache,
          maxAttempts: 3,
          providerImpl: makeMockProvider([
            "not valid json at all",
            JSON.stringify(withExtra),
            JSON.stringify({ ...withExtra, anotherBadKey: 123 }),
          ]),
        }
      );
      assert.equal(outcome.status, "SEARCH_EXHAUSTED");
      assert.equal(outcome.llmMeta.attempts, 3);
    } finally {
      await rm(tmpCache, { recursive: true, force: true });
    }
  });

  it("retries with feedback when plan violates a forbidden-feature lock, then succeeds on repair", async () => {
    const tmpCache = await mkdtemp(join(tmpdir(), "vb-planner-test-"));
    try {
      const badPlan = makeValidUsbSensorPlan();
      badPlan.blocks.push({
        id: "extra_led",
        kind: "led",
        params: { driveMode: "rail", color: "green" },
        ports: { drive: "3V3", gnd: "GND" },
        preferredMpns: ["19-217/GHC-YR1S2/3T"],
        reqIds: ["REQ-LED"],
      });
      const goodPlan = makeValidUsbSensorPlan();

      const seenPrompts: string[] = [];
      const provider: LlmProviderInvoker = async (req) => {
        seenPrompts.push(req.prompt);
        return {
          actualModel: "test-fixture-mock-astra",
          rawText: JSON.stringify(seenPrompts.length === 1 ? badPlan : goodPlan),
          latencyMs: 3,
        };
      };

      const outcome = await planBoard(
        "设计一块 44×34mm 的 USB-C 供电温湿度节点，用 AHT20 和 STM32G030，不要串口、不要调试口、不要指示灯。",
        { mode: "live", cacheDir: tmpCache, maxAttempts: 3, providerImpl: provider }
      );
      assert.equal(outcome.status, "FEASIBLE");
      assert.equal(outcome.llmMeta.attempts, 2);
      assert.ok(seenPrompts[1]!.includes("Forbidden feature"));
    } finally {
      await rm(tmpCache, { recursive: true, force: true });
    }
  });

  it("accepts INFEASIBLE claim ONLY when deterministically confirmed, and rejects unconfirmed claims back to retry", async () => {
    const tmpCache = await mkdtemp(join(tmpdir(), "vb-planner-test-"));
    try {
      // 1. Confirmed CURRENT_LIMIT / THERMAL_LIMIT rejection
      const claim = {
        schemaVersion: "1.0.0",
        status: "INFEASIBLE",
        claims: [
          {
            code: "CURRENT_LIMIT",
            reqIds: ["LOCK-ICONT"],
            explanation: "SOT-23-5 LDO cannot supply 1500mA continuous.",
          },
        ],
      };
      const rejected = await planBoard(
        "USB 5V 供电，要求单颗 SOT-23-5 封装 LDO 输出 3.3V 连续 1.5A，禁止开关电源，板子 32×24mm。",
        { mode: "live", cacheDir: tmpCache, providerImpl: makeMockProvider([JSON.stringify(claim)]) }
      );
      assert.equal(rejected.status, "REJECTED");
      if (rejected.status === "REJECTED") {
        assert.equal(rejected.rejection.violations[0]?.code, "CURRENT_LIMIT");
      }

      // 2. Unconfirmed INFEASIBLE claim on a completely feasible 50mA board must trigger retry -> FEASIBLE
      const bogusClaim = {
        schemaVersion: "1.0.0",
        status: "INFEASIBLE",
        claims: [{ code: "THERMAL_LIMIT", reqIds: ["LOCK-01"], explanation: "Bogus claim" }],
      };
      const recovered = await planBoard(
        "设计一块 44×34mm 的 USB-C 供电温湿度节点，连续 50mA，用 AHT20 和 STM32G030，不要串口、不要调试口和指示灯。",
        {
          mode: "live",
          cacheDir: tmpCache,
          maxAttempts: 3,
          providerImpl: makeMockProvider([
            JSON.stringify(bogusClaim),
            JSON.stringify(makeValidUsbSensorPlan()),
          ]),
        }
      );
      assert.equal(recovered.status, "FEASIBLE");
      assert.equal(recovered.llmMeta.attempts, 2);
    } finally {
      await rm(tmpCache, { recursive: true, force: true });
    }
  });

  it("returns LLM_REQUIRED in off mode, CACHE_MISS in replay miss, and halts duplicate plans", async () => {
    const tmpCache = await mkdtemp(join(tmpdir(), "vb-planner-test-"));
    try {
      const prompt = "设计一块 44×34mm 的 USB-C 供电温湿度节点，用 AHT20 和 STM32G030，不要串口和调试口。";

      const offRes = await planBoard(prompt, { mode: "off", cacheDir: tmpCache });
      assert.equal(offRes.status, "LLM_REQUIRED");

      const missRes = await planBoard(prompt, { mode: "replay", cacheDir: tmpCache });
      assert.equal(missRes.status, "CACHE_MISS");

      // Duplicate failing plan stops immediately on attempt 2 (does not waste attempt 3)
      const dupBadPlan = makeValidUsbSensorPlan();
      dupBadPlan.blocks = dupBadPlan.blocks.filter((b) => b.kind !== "i2c_pullup");
      // Make sensor still present so I2C pullup gate E03 fails identically twice
      const dupRes = await planBoard(prompt, {
        mode: "live",
        cacheDir: tmpCache,
        maxAttempts: 3,
        providerImpl: makeMockProvider([
          JSON.stringify(dupBadPlan),
          JSON.stringify(dupBadPlan),
          JSON.stringify(makeValidUsbSensorPlan()),
        ]),
      });
      assert.equal(dupRes.status, "SEARCH_EXHAUSTED");
      assert.equal(dupRes.llmMeta.attempts, 2);
    } finally {
      await rm(tmpCache, { recursive: true, force: true });
    }
  });
});

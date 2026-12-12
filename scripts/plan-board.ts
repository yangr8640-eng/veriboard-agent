#!/usr/bin/env node
/**
 * CLI entrypoint for Astra-driven hardware board planning (`@veriboard/planner`).
 *
 * Usage:
 *   node scripts/plan-board.ts --text="做一块 50×40mm 的 USB-C 供电温湿度板..." --llm=live --out=evidence-pack/plans/d1
 *   node scripts/plan-board.ts --text="..." --llm=replay --out=evidence-pack/plans/d1
 *   node scripts/plan-board.ts --plan-json=path/to/plan.json --out=evidence-pack/plans/custom
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { LlmMode } from "../packages/llm-gateway/src/index.ts";
import {
  planBoard,
  planFromStructured,
  type BoardPlan,
} from "../packages/planner/src/index.ts";

function parseArg(prefix: string): string | undefined {
  const hit = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

async function main() {
  const text = parseArg("--text=");
  const llmArg = (parseArg("--llm=") ?? "replay") as LlmMode;
  const planJsonPath = parseArg("--plan-json=");
  const outArg = parseArg("--out=") ?? `evidence-pack/plans/plan-${Date.now()}`;
  const outDir = resolve(process.cwd(), outArg);

  if (!text && !planJsonPath) {
    console.error('Usage: node scripts/plan-board.ts --text="..." --llm=live|replay|off [--out=DIR]');
    console.error("   or: node scripts/plan-board.ts --plan-json=<file> [--out=DIR]");
    process.exit(2);
  }
  if (!["live", "replay", "off"].includes(llmArg)) {
    throw new Error(`Invalid --llm mode "${llmArg}". Expected live | replay | off.`);
  }

  await mkdir(outDir, { recursive: true });

  const outcome = planJsonPath
    ? await planFromStructured(
        JSON.parse(await readFile(resolve(process.cwd(), planJsonPath), "utf8")) as BoardPlan
      )
    : await planBoard(text!, { mode: llmArg });

  await writeFile(
    resolve(outDir, "llm-meta.json"),
    `${JSON.stringify(outcome.llmMeta, null, 2)}\n`,
    "utf8"
  );

  if (outcome.status === "FEASIBLE") {
    await writeFile(resolve(outDir, "plan.json"), `${JSON.stringify(outcome.plan, null, 2)}\n`, "utf8");
    await writeFile(
      resolve(outDir, "contract.json"),
      `${JSON.stringify(outcome.contract, null, 2)}\n`,
      "utf8"
    );
    await writeFile(
      resolve(outDir, "preflight.json"),
      `${JSON.stringify(outcome.preflight, null, 2)}\n`,
      "utf8"
    );
    console.log(
      `[plan-board] FEASIBLE | family=${outcome.plan.family} | blocks=${outcome.plan.blocks.map((b) => b.kind).join(",")} | comps=${outcome.contract.components.length} | gates=${outcome.preflight.gates.length}/${outcome.preflight.gates.length} | model=${outcome.llmMeta.actualModel ?? "deterministic"} | attempts=${outcome.llmMeta.attempts} | cacheHits=${outcome.llmMeta.cacheHits} | latencyMs=${outcome.llmMeta.totalLatencyMs}`
    );
    return;
  }

  if (outcome.status === "REJECTED") {
    await writeFile(
      resolve(outDir, "rejection.json"),
      `${JSON.stringify(outcome.rejection, null, 2)}\n`,
      "utf8"
    );
    const codes = outcome.rejection.violations.map((v) => v.code).join(",");
    console.log(
      `[plan-board] REJECTED | codes=[${codes}] | category=${outcome.rejection.category} | model=${outcome.llmMeta.actualModel ?? "none"} | attempts=${outcome.llmMeta.attempts} | cacheHits=${outcome.llmMeta.cacheHits} | latencyMs=${outcome.llmMeta.totalLatencyMs}`
    );
    return;
  }

  await writeFile(
    resolve(outDir, "outcome.json"),
    `${JSON.stringify(outcome, null, 2)}\n`,
    "utf8"
  );
  console.error(`[plan-board] ${outcome.status}:`, "message" in outcome ? outcome.message : outcome.reasons);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

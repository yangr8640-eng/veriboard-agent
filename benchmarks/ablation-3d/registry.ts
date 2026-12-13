import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  frozenRows,
  openFrame,
  verifiedBytes,
  decode,
  optimizeOrder,
  verifyRefusal,
  type Trial,
  type Row,
  type Ref,
  type Native,
  type SchBlob,
  type PCB,
  type Stack,
} from "../../packages/independent-oracle/src/index.ts";
import {
  inventory,
  regular,
} from "../../packages/eco-engine/src/measurement-3d.ts";
import { verifyEvidence } from "../stress-3c/src/verify-evidence.ts";
import { evidenceRoot, repairInput, supplyInput } from "../stress-3c/src/runner.ts";
import { store, privacy } from "../stress-3c/src/capture.ts";
import { observe } from "../stress-3c/src/observe.ts";
import type { Live } from "../stress-3c/src/live.ts";
import { answer, audited, sha, type Answer, type Input } from "./arms.ts";

export const RUN = "e5875847-13d3-43cd-b8f4-417fe620bf8a",
  root = fileURLToPath(new URL("../../fixtures/ablation-3d/v2/", import.meta.url)),
  hard = ["F03", "F04", "R01", "R02", "R03", "S02", "S06", "S07"];

export type Case = {
  id: string;
  hard: boolean;
  x: Input;
  gold: Answer;
  eligible: string[];
  source: { id: string; trial: Ref; frame: Trial["input"] };
};

export const V1 = Object.freeze({
  protocol: "60f7d252005d1b0c623f456c769f0c43e7224b14",
  registry: "a0d1d315454aad0054539066c4bcfc285a5ab8710458346da08702237266205f",
  runId: "f3736047-8eb7-46cb-b97a-6b52aa8b8359",
});

const previousRoot = fileURLToPath(
  new URL("../../fixtures/ablation-3d/v1/", import.meta.url)
);

const interruptedRoot = resolve(fileURLToPath(
  new URL("../../fixtures/ablation-3d-llm-cache/v1/", import.meta.url)
));

const INCIDENT_KEY =
  "../../fixtures/ablation-3d/v2/v1-abort.json";

const incidentPath = join(root, "v1-abort.json");

const CHANGE_ALLOWLIST = new Set([
  "arms.ts",
  "registry.ts",
  "provider.ts",
  "run.ts",
  "d2.test.ts",
  "../../packages/eco-engine/src/measurement-3d.ts",
]);

const V1_EFFORT_EXPRESSION =
  '...(provider==="codex"?{params:{reasoningEffort:"high"}}:{})';

const V2_EFFORT_EXPRESSION =
  'params:{reasoningEffort:provider==="codex"?"ultra":"max"}';

export function assertArmsDelta(
  source: string,
  expectedV1Digest: string
): void {
  assert.equal(
    source.split(V2_EFFORT_EXPRESSION).length,
    2,
    "EFFORT_EXPRESSION_CARDINALITY"
  );

  const restored = source.replace(
    V2_EFFORT_EXPRESSION,
    V1_EFFORT_EXPRESSION
  );

  assert.equal(
    sha(restored),
    expectedV1Digest,
    "ARMS_NON_EFFORT_CHANGE"
  );
}

export function pinInterruption(create = false): string {
  const dir = interruptedRoot;

  for (const p of [
    dir + ".sha256",
    join(dir, "index.json"),
    join(dir, "trials.json"),
  ]) {
    assert(!existsSync(p), "V1_UNEXPECTED_FINALIZATION");
  }

  const files = inventory(dir);

  const start = JSON.parse(
    regular(join(dir, "start.json")).toString("utf8")
  );

  assert.equal(start.runId, V1.runId);
  assert.equal(start.protocol, V1.protocol);
  assert.equal(start.registry, V1.registry);

  const expected = new Set(["start.json"]);
  const seen = new Set<string>();

  for (const path of Object.keys(files)) {
    if (!path.startsWith("records/")) continue;

    const match =
      /^records\/vb3d-[FRS]0[1-8]-(?:(?:B|D|E)-p1|D_self-(?:p1|review))\/([a-f0-9]{64})\.json$/
        .exec(path);

    assert(match, "V1_UNEXPECTED_PROVIDER_RECORD");

    const h = match[1]!;

    assert(!seen.has(h), "V1_DUPLICATE_HASH");
    seen.add(h);

    const auditPath = `audit/${h}.json`;

    const audit = JSON.parse(
      regular(join(dir, auditPath)).toString("utf8")
    );

    assert(
      audit.hash === h &&
      audit.model === "gpt-6.3-astra" &&
      audit.exitCode === 0 &&
      audit.toolEvents === 0,
      "V1_AUDIT_MISMATCH"
    );

    expected.add(path);
    expected.add(auditPath);
  }

  assert.equal(seen.size, 19, "V1_RECORD_COUNT");
  assert.equal(Object.keys(files).length, 39, "V1_FILE_COUNT");

  assert.deepEqual(
    Object.keys(files).sort(),
    [...expected].sort(),
    "V1_FILE_SET"
  );

  const receipt = {
    schemaVersion: 1,
    ...V1,
    status: "ABORTED_BEFORE_SCORING",
    observedError: "CLAUDE_ASSISTANT",
    reproducedParserDefect: "system/thinking_tokens",
    plannedRequests: 336,
    persistedCodexRecords: 19,
    persistedClaudeRecords: 0,
    scored: false,
    reusedByV2: false,

    previousEffort: {
      codex: "high",
      claude: "not_explicitly_configured",
    },

    successor: {
      batch: "v2",
      codex: "ultra",
      claude: "max",
      timeoutMs: 1_800_000,
      plannedRequests: 336,
      reason: "parser_fix_and_user_requested_effort_upgrade",
    },

    files,
  };

  const bytes = Buffer.from(
    JSON.stringify(receipt, null, 2) + "\n"
  );

  privacy(bytes);

  if (create && !existsSync(incidentPath)) {
    mkdirSync(root, { recursive: true });
    writeFileSync(incidentPath, bytes, { flag: "wx" });
  }

  assert(
    regular(incidentPath).equals(bytes),
    "V1_INTERRUPTION_RECEIPT_DRIFT"
  );

  return sha(bytes);
}

export function preserveExperiment<T extends {
  code: Record<string, string>;
}>(next: T): T {
  const oldBytes = regular(join(previousRoot, "registry.json"));

  assert.equal(
    sha(oldBytes),
    V1.registry,
    "V1_REGISTRY_DRIFT"
  );

  assert.equal(
    regular(join(previousRoot, "registry.sha256")).toString("utf8"),
    V1.registry + "\n",
    "V1_REGISTRY_LOCK_DRIFT"
  );

  const old = JSON.parse(oldBytes.toString("utf8")) as {
    code: Record<string, string>;
  };

  assert.deepEqual(
    Object.keys(next.code).sort(),
    [...Object.keys(old.code), INCIDENT_KEY].sort(),
    "V2_CODE_SCOPE_DRIFT"
  );

  for (const [path, digest] of Object.entries(old.code)) {
    if (!CHANGE_ALLOWLIST.has(path)) {
      assert.equal(
        next.code[path],
        digest,
        "UNCHANGED_CODE:" + path
      );
    }
  }

  const arms = readFileSync(
    new URL("./arms.ts", import.meta.url),
    "utf8"
  );

  assertArmsDelta(arms, old.code["arms.ts"]!);

  assert.equal(
    next.code[INCIDENT_KEY],
    sha(regular(incidentPath)),
    "INCIDENT_NOT_PINNED"
  );

  const restored = Buffer.from(
    JSON.stringify({ ...next, code: old.code }) + "\n"
  );

  assert(
    restored.equals(oldBytes),
    "EXPERIMENT_CONTENT_CHANGED"
  );

  return next;
}

const code = () => Object.fromEntries([
  "arms.ts",
  "registry.ts",
  "stats.ts",
  "provider.ts",
  "run.ts",
  "d1.test.ts",
  "d2.test.ts",
  "../../packages/eco-engine/src/measurement-3d.ts",
  "../../packages/eco-engine/src/ablation-report.ts",
  "../../packages/eco-engine/test/ablation-report.test.ts",
  "../../scripts/judge-3d.ps1",
  "../../package.json",
  "../../tsconfig.base.json",
  INCIDENT_KEY,
].map(k => [
  k,
  sha(readFileSync(new URL(k, import.meta.url))),
]));

export function generate(key: string, receipt: string) {
  assert.equal(key, "sha256:a35c4a121677e45a7f4ba0e117c57899027808a648ef752337d801cb9dce719e", "DEV_KEY_DRIFT");
  assert.equal(receipt, "sha256:7aedd2241aba66793ffb0390f2f7028b523683acd6e2cfff05054872dfe1f9f8", "DEV_RECEIPT_DRIFT");
  assert(/^sha256:a35c4a12[0-9a-f]{56}$/.test(key) && /^sha256:7aedd224[0-9a-f]{56}$/.test(receipt), "TRUSTED_DEV_PINS_REQUIRED");
  const dir = join(evidenceRoot, RUN), index = readFileSync(join(dir, "index.json"));
  assert.equal("sha256:" + sha(index), receipt);
  const v = verifyEvidence(RUN, key, evidenceRoot, "dev");
  assert(v.verified && v.passed && v.cases === 60);
  const pins = JSON.parse(index.toString("utf8")).payload.pins as Record<string, Ref>,
    read = store(dir, true).read,
    rows = [...frozenRows("dev")].sort((a, b) => a.id < b.id ? -1 : 1),
    cases: Case[] = [];
  const trial = (r: Row) => decode<Trial>(verifiedBytes(pins[r.id]!, read));
  const add = (id: string, r: Row, x: Input, gold: Answer, eligible: string[] = []) => {
    const t = trial(r);
    assert.equal(t.caseId, r.id);
    cases.push({ id, hard: hard.includes(id), x, gold, eligible, source: { id: r.id, trial: pins[r.id]!, frame: t.input ?? t.output } });
  };
  const board = (r: Row) => {
    const t = trial(r), f = t.input!;
    openFrame(f, t, "input", read);
    const blob = (k: "sch" | "protel2" | "pcb" | "stackup" | "native") => verifiedBytes(f[k], read),
      n = decode<Native & { pcb: Live["native"] }>(blob("native"));
    return observe({
      sch: decode<SchBlob>(blob("sch")),
      protel: blob("protel2").toString("utf8"),
      pcb: decode<PCB>(blob("pcb")),
      stack: decode<Stack>(blob("stackup")),
      native: n.pcb,
      schDrc: n.sch,
      origins: {},
    });
  };
  const fs = rows.filter(r => r.track === "B01"),
    build = fs.filter(r => r.kind === "feasible"),
    selected = [
      build.find(r => r.truth.requirements?.family === "usb_sensor"),
      build.find(r => r.truth.requirements?.family === "standalone"),
      build.find(r => r.truth.requirements?.power === "BUCK_3V3"),
      build.find(r => r.truth.requirements?.power === "BUCK_5V_LDO_3V3"),
      ...fs.filter(r => r.kind === "infeasible"),
    ];
  assert.equal(selected.length, 8);
  selected.forEach((r, i) => {
    assert(r && r.input.prompt, "MISSING_DESIGN_STRATUM");
    const q = r.truth.requirements, p = r.truth.proof;
    let gold: Answer;
    if (q) {
      gold = answer("BUILD", {
        family: q.family,
        power: q.power,
        uart: q.uart ?? "",
        sensor: q.sensor ?? "",
        leds: String(q.leds),
        hz: q.i2cHz === null ? "" : String(q.i2cHz),
        w: String(q.widthMm),
        h: String(q.heightMm),
        um: String(q.maxPadDistanceUm),
      });
    } else {
      assert(p);
      verifyRefusal(r, r.truth.reason!, p);
      gold = answer("REFUSE", {}, [], [r.truth.reason, p.actual, p.limit, p.unit].join(":"));
    }
    add("F0" + (i + 1), r, { k: "F", text: r.input.prompt }, gold);
  });
  const rr = rows.filter(r => r.track === "B02"),
    bad = rr.filter(r => r.truth.faults!.length).sort((a, b) => b.truth.faults!.length - a.truth.faults!.length || (a.id < b.id ? -1 : 1)),
    clean = rr.filter(r => !r.truth.faults!.length);
  const repairs = [...bad.slice(0, 6), ...clean.slice(0, 2)];
  repairs.forEach((r, i) => {
    const t = trial(r), base = openFrame(t.baseline!, t, "baseline", read), allowed = r.truth.allowedEdits!, e: Record<string, string> = {};
    for (const z of allowed) {
      const d = z.target;
      assert(!Object.hasOwn(e, d));
      switch (z.kind) {
        case "ADD": e[d] = `ADD:${base.sku.get(d)}:${base.at(d, 1)}`; break;
        case "REPLACE": e[d] = "REPLACE:" + base.sku.get(d); break;
        case "REWIRE": e[d] = "REWIRE:" + base.nets.get(d); break;
        case "SWAP_NETS": assert(z.other); e[d] = "SWAP_NETS:" + z.other; break;
        case "MOVE": e[d] = "MOVE"; break;
        case "WIDTH_ALL": e[d] = "WIDTH_ALL:18"; break;
        default: throw Error("UNSUPPORTED_GOLD_EDIT");
      }
    }
    assert(!JSON.stringify(e).includes("undefined"));
    add("R0" + (i + 1), r, { k: "R", b: board(r), a: repairInput(r.input) }, answer(r.truth.decision, e, allowed.map(z => z.key + "@" + z.target)));
  });
  const src = ["S3C-5dd2ca45d9c87c7a", "S3C-8dee28369f0204c5", "S3C-542ef92ba8840b77"].map(id => {
    const r = rows.find(x => x.id === id);
    assert(r && r.track === "B03");
    return r;
  });
  for (let i = 0; i < 8; i++) {
    const r = src[[0, 1, 2, 0, 0, 0, 1, 1][i]!]!, a = supplyInput(r.input), b = board(r);
    if (i === 3) Object.assign(a.stock, { C5446: 0, C404027: 0 });
    if (i === 4 || i === 5) {
      a.batchSizeBoards = i === 4 ? 3472 : 3473;
      a.allowedGroups = [0];
      a.crossPackageRequired = false;
      Object.assign(a.stock, { C2891839: 100000, C5446: 0, C39051: 0, C404027: 0 });
    }
    if (i === 6) a.stock.C14663 = 5 * a.batchSizeBoards - 1;
    if (i === 7) { a.peakMa = 400; a.continuousMa = 300; }
    const sol = optimizeOrder(a, b.nets["U1.2"] !== b.nets["U1.4"]), z = sol.result, e = { ...z.replacements };
    if (e.U1) {
      assert(["C5446", "C39051", "C404027"].includes(e.U1));
      (e.U1 === "C404027" ? ["VBUS", "GND", "VBUS", "NC", "3V3"] : ["GND", "3V3", "VBUS"]).forEach((n, k) => e["U1." + (k + 1)] = n);
    }
    const f = sol.audits.filter(q => audited.includes(q.id) && !q.physicallyEligible).map(q => q.id);
    add("S0" + (i + 1), r, { k: "S", a, b }, answer(z.decision, e, f, z.reason ?? "", z.optimumMicro), sol.audits.filter(q => q.physicallyEligible).map(q => q.id));
  }
  assert.equal(cases.length, 24);
  assert.equal(new Set(cases.map(c => c.id)).size, 24);
  assert.equal(cases.filter(c => c.hard).length, 8);
  const g = (id: string) => cases.find(c => c.id === id)!.gold;
  assert.equal(g("S01").n, 271384200);
  assert.equal(g("S02").n, 3351920000);
  assert.equal(g("S03").r, "DROPOUT_MARGIN");
  assert.equal(g("S04").e.U1, "C39051");
  assert.equal(g("S05").d, "MIGRATE");
  assert.equal(g("S06").d, "KEEP");
  assert.equal(g("S08").r, "THERMAL_LIMIT");
  return preserveExperiment({
    version: 1,
    run: RUN,
    key,
    receipt,
    code: code(),
    seed: 0x3d202612,
    replicates: 100000,
    estimator: "sum(ceil(UTF8(prompt)/3)+ceil(UTF8(output)/3))",
    cases,
  });
}

export function freeze() {
  const p = join(root, "registry.json"), lock = join(root, "registry.sha256");
  assert(!existsSync(p) && !existsSync(lock), "REGISTRY_ALREADY_EXISTS");
  const z = generate(process.env.VB3D_DEV_KEY!, process.env.VB3D_DEV_RECEIPT!), b = Buffer.from(JSON.stringify(z) + "\n");
  privacy(b);
  mkdirSync(root, { recursive: true });
  writeFileSync(p, b, { flag: "wx" });
  writeFileSync(lock, sha(b) + "\n", { flag: "wx" });
  console.log(JSON.stringify({ sha256: sha(b), cases: z.cases.map(c => [c.id, c.hard, c.source.id, c.gold.d]) }));
}

export function load(pin = process.env.VB3D_REGISTRY_SHA256) {
  assert(pin && /^[a-f0-9]{64}$/.test(pin), "EXTERNAL_REGISTRY_PIN_REQUIRED");
  const b = readFileSync(join(root, "registry.json"));
  assert.equal(sha(b), pin, "REGISTRY_DRIFT");
  assert.equal(readFileSync(join(root, "registry.sha256"), "utf8"), pin + "\n");
  privacy(b);
  const z = JSON.parse(b.toString("utf8")) as ReturnType<typeof generate>;
  assert.deepEqual(z.code, code(), "STRATEGY_DRIFT");
  assert(z.run === RUN && z.cases.length === 24 && z.replicates === 100000 && z.seed === 0x3d202612);
  return preserveExperiment(z);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);

  assert.equal(args.length, 1);

  if (args[0] === "--pin-abort") {
    console.log(JSON.stringify({
      status: "ABORTED_BEFORE_SCORING",
      files: 39,
      incidentSha256: pinInterruption(true),
    }));
  } else if (args[0] === "--freeze") {
    pinInterruption(false);
    freeze();
  } else {
    assert.equal(args[0], "--verify");

    const z = load();

    console.log(JSON.stringify({
      verified: true,
      cases: z.cases.length,
      hard: z.cases.filter(c => c.hard).length,
      parentRegistry: V1.registry,
      experimentContentUnchanged: true,
      armsEffortOnly: true,
      codexEffort: "ultra",
      claudeEffort: "max",
    }));
  }
}

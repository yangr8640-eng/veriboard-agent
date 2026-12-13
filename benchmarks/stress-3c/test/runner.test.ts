import test from "node:test";import assert from "node:assert/strict";import {generateKeyPairSync,sign} from "node:crypto";import {cpSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";import {join} from "node:path";import {fileURLToPath} from "node:url";import {SessionCloseUnconfirmedError} from "../../../packages/jlc-adapter/src/index.ts";import {COMPLETION_ECO_HELPERS_JS} from "../../../packages/circuit-synthesis/src/index.ts";import {verifyPublicFreeze} from "../../../scripts/3c/verify-public.ts";import {options,repairInput,supplyInput,verifyMigration} from "../src/runner.ts";import {verifyEvidence} from "../src/verify-evidence.ts";import {Journal,runOwnedSynthesis} from "../src/execute.ts";import {store} from "../src/capture.ts";import {workspace,cleanup,cloneMother,verifyMother,tree} from "../src/mothers.ts";import {physicalRefusal,numericalRefusal} from "../src/rejection.ts";import {restoreRd,spec} from "../src/geometry.ts";import {Lab,uncertain} from "../src/live.ts";import {inject,toInjection} from "../src/inject.ts";import {assertLockedPose,vbusPolicy} from "../src/eco.ts";import type {Board} from "../src/observe.ts";import {contentRef,evaluateTrial,frozenRows,MANIFEST_SHA256,protocol,type Frame,type PCB,type Trial} from "../../../packages/independent-oracle/src/index.ts";const dev=frozenRows("dev");
test("dev gate rejects unknown split, duplicate flags and empty selection",()=>{assert.equal(options([]).llm,"replay");assert.throws(()=>options(["--split=holdout"]));assert.throws(()=>options(["--unlock-holdout"]));assert.throws(()=>options(["--llm=live","--llm=off"]));assert.throws(()=>options(["--only="]))});test("contestant receives explicit public fields only",()=>{const b=dev.find(r=>r.track==="B02")!,c=dev.find(r=>r.track==="B03")!;assert.deepEqual(Object.keys(repairInput(b.input)).sort(),["busCapPf","iolMa","maxPadDistanceUm","vbusMinimumMil","volMaxMv"]);const x=supplyInput(c.input);assert(!("motherTreeSha256"in x));assert.notEqual(x.stock,c.input.stock);assert.equal(Object.keys(x).length,14);for(const name of ["execute","diagnose","observe","geometry","eco","rejection","policy"]){const text=readFileSync(new URL("../src/"+name+".ts",import.meta.url),"utf8");assert(!/independent-oracle|frozenRows|\.truth\b|\.setup\b|S3C-[0-9a-f]{16}/.test(text),name)}});
test("frozen mother cloning is byte-exact and independent",()=>{const dir=workspace();try{for(const k of ["B02","B03"]as const){verifyMother(k);const p=cloneMother(k,dir);assert.equal(tree(p.projectDir).ref,"sha256:"+protocol.mothers[k]);writeFileSync(join(p.projectDir,"test-only"),"changed");assert.notEqual(tree(p.projectDir).ref,"sha256:"+protocol.mothers[k]);verifyMother(k)}}finally{cleanup(dir)}});test("CAS rejects digest drift and invalid references",()=>{const d=workspace();try{const s=store(d),r=s.json({x:1});assert(s.read(r));writeFileSync(join(d,"blobs","sha256",r.slice(7)),"tamper");assert.throws(()=>s.read(r),/BLOB_DRIFT/);assert.throws(()=>s.read("sha256:../"as never))}finally{cleanup(d)}});test("empty injection opens no writer or reader",async()=>{const l=new Lab();await inject(l,"unopened",[]);assert.deepEqual(l.writers,[]);assert.deepEqual(l.readers,[])});test("reused reader identity is rejected",()=>{const a=new Lab();a.register("test-reader",false);assert.throws(()=>a.register("test-reader",true),/SESSION_ID_REUSED/)});
test("all four development refusal proofs derive from prompt",()=>{const cases=dev.filter(x=>x.track==="B01"&&x.kind==="infeasible");assert.equal(cases.length,4);for(const r of cases){const v=physicalRefusal(r.input.prompt!);assert.equal(v?.reason,r.truth.reason,r.id);assert.deepEqual(v?.proof,r.truth.proof,r.id)}});test("geometry and thermal proof units",()=>{assert.deepEqual(physicalRefusal("指定C165948，板框4×4mm")?.proof,{actual:8600,limit:5657,unit:"um"});assert.deepEqual(physicalRefusal("USB 5V唯一指定ME6211连续输出250mA")?.proof,{actual:383750,limit:300000,unit:"uW"});assert.equal(physicalRefusal("STM32G030不得直接接5V"),null);assert.equal(numericalRefusal({code:"THERMAL_LIMIT",actual:"180°C/W",limit:"90°C/W",unit:"°C/W"}as never),null)});
test("both physical Rd mirrors restore exact Y and preserve floating X",()=>{for(const [a,b]of [[856.432,563.568],[860.888,559.112]]){const x=489.4119999999999;const board={poses:{USB1:{y:710},R1:{x,y:a,layer:1,rotation:0},R2:{x,y:b,layer:1,rotation:0}}}as unknown as Board;assert.equal(restoreRd(board,"R1").y,a);assert.equal(restoreRd(board,"R2").y,b);assert.equal(restoreRd(board,"R1").x,x)}});test("B02 injection vocabulary and public system device identities",()=>{const kinds=new Set<string>();for(const r of dev.filter(r=>r.track==="B02"||r.track==="B03"))for(const m of r.setup.mutations??[])kinds.add(toInjection(m).kind);assert.equal(kinds.size,6);assert.equal(spec("C2980800").uuid,"f0c7df795bfa440791f22a6df319d993");assert.equal(spec("C77055").value,"100nF");assert.equal(spec("C114668").value,"1.5kΩ");assert.throws(()=>toInjection({op:"UNKNOWN",target:"R1",args:[]}))});
test("writer rotation representation never relaxes physical pose", () => {
  const p = { x: 957.5260000000001, y: 483.4, rotation: -90.00000000000001, layer: 1 };
  const q = { ...p, rotation: 270 };
  assertLockedPose("C4", q, p, true);
  assertLockedPose("C4", p, p);
  assert.throws(() => assertLockedPose("C4", q, p), /LOCKED_POSE/);
  for (const patch of [
    { x: p.x + 1e-6 },
    { y: p.y + 1e-6 },
    { layer: 2 },
    { rotation: 270.000001 },
    { rotation: 90 },
    { rotation: NaN },
  ])
    assert.throws(() => assertLockedPose("C4", { ...q, ...patch }, p, true));
});
test("REPLACE writer accepts at most two ULP, never persisted drift", () => {
  const p = { x: 1, y: 483.4, rotation: -90.00000000000001, layer: 1 };
  const q = { ...p, y: 483.40000000000003, rotation: 270 };
  assertLockedPose("C4", q, p, true);
  const c = { ...p, y: 573.851, rotation: 0 };
  assertLockedPose("C6", { ...c, y: 573.8510000000001 }, c, true);
  const shift = (n: number) => ({ ...p, x: 1 + n * Number.EPSILON });
  assertLockedPose("C4", shift(2), p, true);
  assert.throws(() => assertLockedPose("C4", shift(3), p, true));
  assert.throws(() => assertLockedPose("C4", shift(1), p, false));
  assert.throws(() => assertLockedPose("C4", q, p, false));
});
test("B01 primary synthesis failure is never masked by CREATED_PROJECT_COUNT", async () => {
  const root = workspace();
  try {
    const mkProject = (slug: string) => {
      const dir = join(root, slug);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${slug}.eprj3`), "");
    };
    const j = new Journal();
    j.lab.adapter.invokeCode = (async () => ({ ok: true as const, value: [root] })) as never;
    const slug = "vb3c-test-uncertain";
    const boom = new SessionCloseUnconfirmedError("sid-uncertain-1", new Error("close timed out"));
    await assert.rejects(
      () =>
        runOwnedSynthesis(slug, {} as never, j, async (_adapter, _plan, onWriter) => {
          await onWriter!("sid-uncertain-1");
          mkProject(slug);
          mkProject(`${slug}-r1`);
          throw boom;
        }),
      (err: unknown) => err === boom && uncertain(err),
    );
    assert.equal(j.createdProjects, 2);
    assert.ok(j.ownedProject);

    const j2 = new Journal();
    j2.lab.adapter.invokeCode = (async () => ({ ok: true as const, value: [root] })) as never;
    const slug2 = "vb3c-test-count";
    await assert.rejects(
      () =>
        runOwnedSynthesis(slug2, {} as never, j2, async (_adapter, _plan, onWriter) => {
          await onWriter!("sid-count-1");
          mkProject(slug2);
          mkProject(`${slug2}-extra`);
          return {
            projectDir: join(root, slug2),
            eprj3Path: join(root, slug2, `${slug2}.eprj3`),
            selfCheck: { converged: true },
          } as never;
        }),
      /CREATED_PROJECT_COUNT/,
    );
    assert.equal(j2.createdProjects, 2);
  } finally {
    cleanup(root);
  }
});
test("verifyMigration rejects 0.001mil U1 pose drift and 8mil local rail width", () => {
  const dir = workspace();
  try {
    const s = store(dir);
    const makePcb = (u1Dx: number, badNet?: "VBUS" | "3V3" | "GND"): PCB => ({
      parts: Array.from({ length: 21 }, (_, i) => ({
        id: `p${i}`,
        designator: i === 0 ? "U1" : `P${i}`,
        x: i === 0 ? 520 + u1Dx : 100 + i * 10,
        y: 300,
        rotation: 0,
        layer: 1,
      })),
      pads: [],
      vias: [],
      lines: (["VBUS", "3V3", "GND"] as const).flatMap((net, idx) => [
        {
          id: `${net}-main`,
          net,
          layer: 1,
          a: { x: 0, y: idx * 20 },
          b: { x: 100, y: idx * 20 },
          width: net === "VBUS" ? 18.82 : 10,
          contacts: [],
        },
        {
          id: `${net}-neck`,
          net,
          layer: 1,
          a: { x: 100, y: idx * 20 },
          b: { x: 108, y: idx * 20 },
          width: badNet === net ? 8 : 10,
          contacts: [],
        },
      ]),
      unsupportedCopperCount: 0,
      outline: { minX: 0, minY: 0, maxX: 1889.764, maxY: 1417.323 },
    });
    const mkFrame = (pcb: PCB): Frame => ({ pcb: s.json(pcb) } as unknown as Frame);
    const baseFrame = mkFrame(makePcb(0));
    const mkTrial = (outPcb: PCB): Trial =>
      ({
        decision: "MIGRATE",
        input: baseFrame,
        output: mkFrame(outPcb),
      }) as unknown as Trial;

    verifyMigration(mkTrial(makePcb(0)), s);
    assert.throws(() => verifyMigration(mkTrial(makePcb(0.001)), s), /PERSISTED_POSE_DRIFT/);
    assert.throws(() => verifyMigration(mkTrial(makePcb(0, "VBUS")), s), /PERSISTED_RAIL_WIDTH:VBUS/);
    assert.throws(() => verifyMigration(mkTrial(makePcb(0, "3V3")), s), /PERSISTED_RAIL_WIDTH:3V3/);
    assert.throws(() => verifyMigration(mkTrial(makePcb(0, "GND")), s), /PERSISTED_RAIL_WIDTH:GND/);
  } finally {
    cleanup(dir);
  }
});
test("verifyEvidence enforces verifyMigration even when evaluateTrial returns passed=false", () => {
  const root = workspace();
  try {
    const runId = "00000000-0000-4000-8000-000000000022";
    const row = dev.find((r) => r.track === "B03" && r.truth.decision === "MIGRATE")!;
    const dir = join(root, runId);
    const s = store(dir);
    const makePcb = (badWidth: boolean): PCB => ({
      parts: Array.from({ length: 21 }, (_, i) => ({
        id: `p${i}`,
        designator: i === 0 ? "U1" : `P${i}`,
        x: 100 + i * 10,
        y: 300,
        rotation: 0,
        layer: 1,
      })),
      pads: [],
      vias: [],
      lines: (["VBUS", "3V3", "GND"] as const).map((net, idx) => ({
        id: `${net}-seg`,
        net,
        layer: 1,
        a: { x: 0, y: idx * 20 },
        b: { x: 50, y: idx * 20 },
        width: badWidth && net === "3V3" ? 8 : net === "VBUS" ? 18.82 : 10,
        contacts: [],
      })),
      unsupportedCopperCount: 0,
      outline: { minX: 0, minY: 0, maxX: 1889.764, maxY: 1417.323 },
    });
    const mkFrame = (pcb: PCB): Frame => ({ pcb: s.json(pcb) } as unknown as Frame);
    const trial: Trial = {
      runId,
      caseId: row.id,
      baseline: null,
      input: mkFrame(makePcb(false)),
      output: mkFrame(makePcb(true)),
      beforeTree: null,
      afterTree: null,
      decision: "MIGRATE",
      findings: s.json([]),
      operations: s.json([]),
      released: true,
      writerSessions: [],
      createdProjects: 0,
      executionError: null,
      refusalReason: null,
      refusalProof: null,
      replacements: {},
      reportedOptimumMicro: 1,
    };
    const pin = s.json(trial);
    const score = evaluateTrial(row, pin, s.read, runId);
    assert.equal(score.passed, false);
    const reportObj = { split: "dev", complete: false, subsetPassed: false, results: [score] };
    const reportRef = s.json(reportObj);
    const payload = {
      version: 1,
      runId,
      split: "dev",
      frozen: MANIFEST_SHA256,
      full: false,
      halted: false,
      llm: "replay",
      selected: [row.id],
      pins: { [row.id]: pin },
      audits: { [row.id]: s.json({ ok: true }) },
      report: reportRef,
    };
    const keys = generateKeyPairSync("ed25519");
    const pub = keys.publicKey.export({ type: "spki", format: "der" });
    const sig = sign(null, Buffer.from(JSON.stringify(payload)), keys.privateKey).toString("base64");
    writeFileSync(join(dir, "index.json"), JSON.stringify({ payload, publicKey: pub.toString("base64"), signature: sig }, null, 2));
    writeFileSync(join(dir, "report.json"), s.read(reportRef)!);
    assert.throws(() => verifyEvidence(runId, contentRef(pub), root), /PERSISTED_RAIL_WIDTH:3V3/);
  } finally {
    cleanup(root);
  }
});
test("VBUS injection remains exact; repair separates trunk and floor", async () => {
  assert.deepEqual(vbusPolicy(true, 5.5, 10), {
    net: "VBUS",
    targetMil: 5.5,
    minimumMil: 5.5,
    forceWidthMil: 5.5,
  });
  assert.equal(vbusPolicy(false, undefined, 10).targetMil, 10);
  assert.equal(vbusPolicy(false, 18, 20).minimumMil, 20);
  const apply = new Function(
    "policy",
    "rows",
    "attempts",
    COMPLETION_ECO_HELPERS_JS +
      `
    getRailLines=async()=>rows;
    tryWidenOne=async(l,w)=>{attempts.push(w);if(w>10)return false;l.width=w;return true};
    return applyRailPolicy(policy);
  `
  );
  const attempts: number[] = [];
  const rows = [
    { length: 120, width: 5.5 },
    { length: 30, width: 5.5 },
  ];
  const audit = await apply(vbusPolicy(false, 18, 10), rows, attempts);
  assert.deepEqual(attempts, [18, 10, 10]);
  assert.deepEqual(
    rows.map((l) => l.width),
    [10, 10]
  );
  assert.equal(audit.targetReached, false);
  assert.equal(audit.rollbackAttempts, 1);
  await assert.rejects(
    apply(vbusPolicy(false, 18, 12), [{ length: 120, width: 5.5 }], []),
    /RAIL_HARD_WIDTH_FAILED/
  );
});
test("verifyPublicFreeze rejects device snapshot body drift that preserves geometryHash", () => {
  const tmp = workspace();
  try {
    const realFixtures = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
    mkdirSync(join(tmp, "stress-3c", "v1"), { recursive: true });
    for (const f of ["manifest.json", "dev.json", "protocol.json"]) {
      cpSync(join(realFixtures, "stress-3c", "v1", f), join(tmp, "stress-3c", "v1", f));
    }
    cpSync(join(realFixtures, "supply-3c"), join(tmp, "supply-3c"), { recursive: true });
    assert.equal(verifyPublicFreeze(tmp), 99);
    const snapPath = join(tmp, "supply-3c", "v1", "devices", "C14890.json");
    const snap = JSON.parse(readFileSync(snapPath, "utf8")) as Record<string, unknown>;
    snap.probedAtIso = "2099-01-01T00:00:00.000Z";
    writeFileSync(snapPath, JSON.stringify(snap, null, 2) + "\n", "utf8");
    assert.throws(() => verifyPublicFreeze(tmp), /PUBLIC_DEVICE_BYTES_DRIFT/);
  } finally {
    cleanup(tmp);
  }
});

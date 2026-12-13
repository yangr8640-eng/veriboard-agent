import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {chmodSync,cpSync,existsSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {dirname,join,resolve} from "node:path";
import {contentRef} from "../../../packages/independent-oracle/src/index.ts";
import {modeOf,claim} from "../../../scripts/3c/accept-holdout.ts";
import {BASE} from "../../../scripts/3c/frozen-code.ts";
import {
  packEvidenceBundle,
  verifyEvidenceBundle,
  restoreEvidenceBundle,
} from "../../../scripts/3c/evidence-bundle.ts";
import {workspace,cleanup} from "../src/mothers.ts";

const PROTOCOL_FILES=[
  "benchmarks/stress-3c/src/runner.ts",
  "benchmarks/stress-3c/src/verify-evidence.ts",
  "scripts/3c/accept-holdout.ts",
  "scripts/3c/frozen-code.ts",
  "scripts/3c/evidence-bundle.ts",
  "scripts/3c/accept-dev.ts",
  "scripts/3c/verify-public.ts",
  "scripts/3c/verify-freeze.ts",
  "scripts/3c/generate.ts",
  "scripts/3c/catalog.ts",
  "scripts/verify-llm-cache.ts",
  "scripts/judge-3c.ps1",
  "package.json",
];

function gitIn(cwd:string,...args:string[]):string{
  return execFileSync("git",["--no-replace-objects",...args],{
    cwd,
    encoding:"utf8",
    stdio:["ignore","pipe","pipe"],
    maxBuffer:64*1024*1024,
    windowsHide:true,
  });
}

function evalFrozenCheck(cwd:string,proto:string,mode:"live"|"verify"|"replay"):string{
  return execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {checkFrozenCode} from "./scripts/3c/frozen-code.ts"; console.log(checkFrozenCode(false, ${JSON.stringify(mode)}));`,
    ],
    {
      cwd,
      encoding:"utf8",
      stdio:["ignore","pipe","pipe"],
      windowsHide:true,
      env:{...process.env,VB3C_PROTOCOL_SHA:proto},
    }
  ).trim();
}

test("formal evaluation rejects partial or ambiguous invocations",()=>{
  const a=["--split=holdout","--llm=live","--unlock-holdout"];
  assert.equal(modeOf(a),"live");
  for(const bad of [a.slice(0,2),[...a,"--only=x"],[...a,"--track=B01"],
    [...a,"--llm=live"],[...a,"--verify"],["--split=holdout","--llm=off"]])
    assert.throws(()=>modeOf(bad),/INVALID_HOLDOUT_INVOCATION/);
});

test("external opening is exclusive and cannot overwrite the first record",()=>{
  const d=workspace();
  try{
    const p=join(d,"opening.json");
    claim(p,{runId:"first"});
    assert.throws(()=>claim(p,{runId:"second"}));
    assert.equal(JSON.parse(readFileSync(p,"utf8")).runId,"first");
  }finally{cleanup(d)}
});

test("checkFrozenCode enforces SHA_PROTO for live and permits only benign successor commits for verify/replay",()=>{
  const root=resolve(".");
  const tmp=workspace();
  const cloneDir=join(tmp,"repo");
  try{
    gitIn(root,"clone","--shared","--no-checkout",root,cloneDir);
    gitIn(cloneDir,"config","user.name","VeriBoard Test");
    gitIn(cloneDir,"config","user.email","test@veriboard.local");
    gitIn(cloneDir,"sparse-checkout","init","--no-cone");
    gitIn(cloneDir,"sparse-checkout","set","/*","!/fixtures/stress-3c/v1/");
    gitIn(cloneDir,"checkout","-q",BASE);

    for(const rel of PROTOCOL_FILES){
      const dst=join(cloneDir,rel);
      mkdirSync(dirname(dst),{recursive:true});
      cpSync(join(root,rel),dst);
    }
    gitIn(cloneDir,"add","--",...PROTOCOL_FILES);
    gitIn(cloneDir,"commit","-q","-m","test(3c-protocol): pre-register");
    const protoSha=gitIn(cloneDir,"rev-parse","HEAD").trim();

    // 1. At SHA_PROTO: live, verify, and replay all pass (opened=false, holdout not materialized)
    assert.equal(evalFrozenCheck(cloneDir,protoSha,"live"),protoSha);
    assert.equal(evalFrozenCheck(cloneDir,protoSha,"verify"),protoSha);
    assert.equal(evalFrozenCheck(cloneDir,protoSha,"replay"),protoSha);

    // 2. Benign successor commit: README + holdout-v1 cache + eco-engine report + new 3D npm script
    writeFileSync(join(cloneDir,"README.md"),"# VeriBoard Updated Disclosure\n","utf8");
    mkdirSync(join(cloneDir,"fixtures/stress-3c-planner-cache/holdout-v1/board-plan-v1"),{recursive:true});
    writeFileSync(join(cloneDir,"fixtures/stress-3c-planner-cache/holdout-v1.sha256"),"0".repeat(64)+"\n","utf8");
    const ecoFile=join(cloneDir,"packages/eco-engine/src/ablation-report.ts");
    writeFileSync(ecoFile,readFileSync(ecoFile,"utf8")+"\n// 3D empirical table hook\n","utf8");
    const pkgPath=join(cloneDir,"package.json");
    const pkg=JSON.parse(readFileSync(pkgPath,"utf8")) as {scripts:Record<string,string>};
    pkg.scripts["bench:3d"]="node scripts/verify-llm-cache.ts";
    writeFileSync(pkgPath,JSON.stringify(pkg,null,2)+"\n","utf8");
    gitIn(cloneDir,"add","-A");
    gitIn(cloneDir,"commit","-q","-m","feat(post-3c): benign successor commit");

    // Live MUST reject successor HEAD, while verify and replay MUST pass and return protoSha
    assert.throws(()=>evalFrozenCheck(cloneDir,protoSha,"live"),/LIVE_REQUIRES_PROTOCOL_HEAD/);
    assert.equal(evalFrozenCheck(cloneDir,protoSha,"verify"),protoSha);
    assert.equal(evalFrozenCheck(cloneDir,protoSha,"replay"),protoSha);

    // 3. Negative control A: modifying any frozen contestant file in successor commit is rejected
    gitIn(cloneDir,"branch","-f","benign-anchor","HEAD");
    const policyFile=join(cloneDir,"benchmarks/stress-3c/src/policy.ts");
    writeFileSync(policyFile,readFileSync(policyFile,"utf8")+"\n// forbidden tweak\n","utf8");
    assert.throws(()=>evalFrozenCheck(cloneDir,protoSha,"verify"),/FROZEN_BYTES/);
    gitIn(cloneDir,"add","--","benchmarks/stress-3c/src/policy.ts");
    gitIn(cloneDir,"commit","-q","-m","bad: touch contestant");
    assert.throws(()=>evalFrozenCheck(cloneDir,protoSha,"verify"),/FROZEN_COMMIT_DRIFT/);

    // 4. Negative control B: modifying any protocol script in successor commit is rejected
    gitIn(cloneDir,"reset","--hard","-q","benign-anchor");
    const protoScript=join(cloneDir,"scripts/3c/accept-holdout.ts");
    writeFileSync(protoScript,readFileSync(protoScript,"utf8")+"\n// drift\n","utf8");
    gitIn(cloneDir,"add","--","scripts/3c/accept-holdout.ts");
    gitIn(cloneDir,"commit","-q","-m","bad: touch protocol");
    assert.throws(()=>evalFrozenCheck(cloneDir,protoSha,"verify"),/PROTOCOL_DRIFT/);

    // 5. Negative control C: injecting prejudge:3c:final hook in package.json is rejected
    gitIn(cloneDir,"reset","--hard","-q","benign-anchor");
    const pkg2=JSON.parse(readFileSync(pkgPath,"utf8")) as {scripts:Record<string,string>};
    pkg2.scripts["prejudge:3c:final"]="echo hijacked";
    writeFileSync(pkgPath,JSON.stringify(pkg2,null,2)+"\n","utf8");
    gitIn(cloneDir,"add","--","package.json");
    gitIn(cloneDir,"commit","-q","-m","bad: hijack judge script");
    assert.throws(()=>evalFrozenCheck(cloneDir,protoSha,"verify"),/JUDGE_SCRIPT_DRIFT/);
  }finally{
    cleanup(tmp);
  }
});

test("clean-clone evidence bundle verifies checksums, rejects tampering, and restores exclusively",()=>{
  const root=resolve(".");
  const devIndex=join(root,"evidence-pack/stress-3c/dev/e5875847-13d3-43cd-b8f4-417fe620bf8a/index.json");
  const devReport=join(root,"evidence-pack/stress-3c/dev/e5875847-13d3-43cd-b8f4-417fe620bf8a/report.json");
  const tmp=workspace();
  try{
    const fakeRepo=join(tmp,"repo");
    const witness=join(tmp,"witness");
    const bundle=join(tmp,"bundle");
    const cleanClone=join(tmp,"clean-clone");
    const proto="a".repeat(40);
    const holdoutId="11111111-2222-4333-8444-555555555555";

    const fakeDevDir=join(fakeRepo,"evidence-pack/stress-3c/dev/e5875847-13d3-43cd-b8f4-417fe620bf8a");
    const fakeHoldDir=join(fakeRepo,"evidence-pack/stress-3c/holdout",holdoutId);
    mkdirSync(fakeDevDir,{recursive:true});
    mkdirSync(fakeHoldDir,{recursive:true});
    mkdirSync(witness,{recursive:true});
    mkdirSync(cleanClone,{recursive:true});

    const holdIndexBytes=Buffer.from(JSON.stringify({payload:{runId:holdoutId}},null,2)+"\n");
    const holdReceipt=contentRef(holdIndexBytes);
    writeFileSync(join(fakeHoldDir,"index.json"),holdIndexBytes);
    writeFileSync(join(fakeHoldDir,"report.json"),"{\"results\":[]}\n");
    writeFileSync(join(fakeHoldDir,"public-summary-90.json"),"{\"total\":90}\n");

    writeFileSync(join(witness,"opening.json"),JSON.stringify({
      runId:holdoutId,
      keyPin:"sha256:"+"b".repeat(64),
      commit:proto,
      base:BASE,
      tree:"c1778d9fef2c8da5093efaa9e0a33443cf48218a",
      mode:"live",
    },null,2)+"\n");
    writeFileSync(join(witness,"final.json"),JSON.stringify({
      runId:holdoutId,
      receipt:holdReceipt,
      cacheSeal:"c".repeat(64),
    },null,2)+"\n");

    // Missing evidence must fail fast on clean clone
    assert.throws(()=>packEvidenceBundle({
      repoRoot:fakeRepo,
      witnessDir:witness,
      bundleDir:bundle,
      protocolSha:proto,
    }),/DEV_EVIDENCE_MISSING/);

    if(!existsSync(devIndex))return;
    cpSync(devIndex,join(fakeDevDir,"index.json"));
    cpSync(devReport,join(fakeDevDir,"report.json"));

    const packed=packEvidenceBundle({
      repoRoot:fakeRepo,
      witnessDir:witness,
      bundleDir:bundle,
      protocolSha:proto,
    });
    assert.equal(packed.holdoutRunId,holdoutId);
    assert.equal(verifyEvidenceBundle(bundle).rootSha256,packed.rootSha256);

    // Read-only witness in bundle remains verifiable and restorable into a clean clone
    chmodSync(join(bundle,"witness","opening.json"),0o444);
    chmodSync(join(bundle,"witness","final.json"),0o444);
    const restored=restoreEvidenceBundle(bundle,cleanClone);
    assert.equal(restored.protocolSha,proto);
    assert.throws(()=>restoreEvidenceBundle(bundle,cleanClone),/RESTORE_TARGET_EXISTS/);

    // Single-byte tampering in bundle is rejected
    writeFileSync(join(bundle,"evidence-pack/stress-3c/holdout",holdoutId,"public-summary-90.json"),"{\"total\":89}\n");
    assert.throws(()=>verifyEvidenceBundle(bundle),/BUNDLE_HASH_MISMATCH/);
    chmodSync(join(bundle,"witness","opening.json"),0o666);
    chmodSync(join(bundle,"witness","final.json"),0o666);
  }finally{
    cleanup(tmp);
  }
});

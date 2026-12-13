import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {chmodSync,cpSync,existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {dirname,join,resolve} from "node:path";
import {contentRef,decode,type Frame,type Ref,type Trial} from "../../../packages/independent-oracle/src/index.ts";
import {modeOf,claim} from "../../../scripts/3c/accept-holdout.ts";
import {BASE} from "../../../scripts/3c/frozen-code.ts";
import {
  HOLDOUT_CACHE_LOCK_REL,
  HOLDOUT_CACHE_REL,
  packEvidenceBundle,
  plannerCacheSeal,
  verifyEvidenceBundle,
  verifyEvidenceClosure,
  restoreEvidenceBundle,
} from "../../../scripts/3c/evidence-bundle.ts";
import {store} from "../src/capture.ts";
import {workspace,cleanup} from "../src/mothers.ts";

const DEV_RUN_ID="e5875847-13d3-43cd-b8f4-417fe620bf8a";
const DEV_RECEIPT="sha256:7aedd2241aba66793ffb0390f2f7028b523683acd6e2cfff05054872dfe1f9f8";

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

function buildClosedHoldoutFixture(
  repoDir:string,
  holdoutDir:string,
  runId:string
):{receipt:Ref;pcbBlobPath:string;cacheSeal:string;cacheJsonRel:string}{
  mkdirSync(holdoutDir,{recursive:true});
  const s=store(holdoutDir);
  const fileBytes=Buffer.from("synthetic-eprj3-stream\n","utf8");
  const fileRef=s.put(fileBytes);
  const treeRef=s.json([{path:"board.epcb2",bytes:fileBytes.length,sha256:fileRef.slice(7)}]);
  const pcbRef=s.json({parts:[],pads:[],lines:[],vias:[],unsupportedCopperCount:0,outline:{minX:0,minY:0,maxX:10,maxY:10}});
  const frame:Frame={
    session:"s-1",
    tree:treeRef,
    sch:s.json({parts:[],wires:[],ports:[]}),
    protel2:s.put(Buffer.from("PROTEL2\n","utf8")),
    pcb:pcbRef,
    stackup:s.json({unit:"mil",totalThickness:62,layers:[]}),
    native:s.json({runId,caseId:"S3C-0000000000000001",session:"s-1"}),
  };
  const trial:Trial={
    runId,
    caseId:"S3C-0000000000000001",
    baseline:null,
    input:null,
    output:frame,
    beforeTree:null,
    afterTree:treeRef,
    decision:"BUILD",
    findings:s.json([]),
    operations:s.json([]),
    released:true,
    writerSessions:["w-1"],
    createdProjects:1,
    executionError:null,
    refusalReason:null,
    refusalProof:null,
    replacements:{},
    reportedOptimumMicro:null,
  };
  const pinRef=s.json(trial);
  const auditRef=s.json({meta:null});
  const reportBytes=Buffer.from(JSON.stringify({split:"holdout",results:[]}));
  const reportRef=s.put(reportBytes);
  writeFileSync(join(holdoutDir,"report.json"),reportBytes);
  writeFileSync(join(holdoutDir,"public-summary-90.json"),"{\"total\":90}\n");
  const indexBytes=Buffer.from(JSON.stringify({
    payload:{
      runId,
      report:reportRef,
      pins:{"S3C-0000000000000001":pinRef},
      audits:{"S3C-0000000000000001":auditRef},
    },
  },null,2)+"\n");
  writeFileSync(join(holdoutDir,"index.json"),indexBytes);

  const cacheDir=join(repoDir,HOLDOUT_CACHE_REL);
  const planSubDir=join(cacheDir,"board-plan-v1");
  mkdirSync(planSubDir,{recursive:true});
  const reqHash="d".repeat(64);
  const cacheJsonRel=`${HOLDOUT_CACHE_REL}/board-plan-v1/${reqHash}.json`;
  writeFileSync(
    join(planSubDir,`${reqHash}.json`),
    JSON.stringify({
      schemaVersion:1,
      requestHash:reqHash,
      providerId:"codex",
      requestedModel:"gpt-6.3-astra",
      actualModel:"gpt-6.3-astra",
      purpose:"board-plan-v1",
      params:{reasoningEffort:"ultra"},
      prompt:"synthetic",
      rawText:"{\"status\":\"FEASIBLE\"}",
    },null,2)+"\n"
  );
  const cacheSeal=plannerCacheSeal(cacheDir);
  writeFileSync(join(repoDir,HOLDOUT_CACHE_LOCK_REL),cacheSeal+"\n");

  return {
    receipt:contentRef(indexBytes),
    pcbBlobPath:join(holdoutDir,"blobs","sha256",pcbRef.slice(7)),
    cacheSeal,
    cacheJsonRel,
  };
}

function findFirstDevPcbHash(devDir:string):string{
  const idx=JSON.parse(readFileSync(join(devDir,"index.json"),"utf8")) as {
    payload:{pins:Record<string,Ref>};
  };
  const {read}=store(devDir,true);
  for(const pin of Object.values(idx.payload.pins)){
    const t=decode<Trial>(read(pin)!);
    const f=t.output??t.input??t.baseline;
    if(f)return f.pcb.slice(7);
  }
  throw new Error("NO_PCB_FRAME_FOUND_IN_DEV");
}

function recomputeManifestRoot(files:Record<string,string>):string{
  const h=createHash("sha256");
  for(const k of Object.keys(files).sort()){
    h.update(k+"\0"+files[k]+"\n");
  }
  return h.digest("hex");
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

    assert.equal(evalFrozenCheck(cloneDir,protoSha,"live"),protoSha);
    assert.equal(evalFrozenCheck(cloneDir,protoSha,"verify"),protoSha);
    assert.equal(evalFrozenCheck(cloneDir,protoSha,"replay"),protoSha);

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

    assert.throws(()=>evalFrozenCheck(cloneDir,protoSha,"live"),/LIVE_REQUIRES_PROTOCOL_HEAD/);
    assert.equal(evalFrozenCheck(cloneDir,protoSha,"verify"),protoSha);
    assert.equal(evalFrozenCheck(cloneDir,protoSha,"replay"),protoSha);

    gitIn(cloneDir,"branch","-f","benign-anchor","HEAD");
    const policyFile=join(cloneDir,"benchmarks/stress-3c/src/policy.ts");
    writeFileSync(policyFile,readFileSync(policyFile,"utf8")+"\n// forbidden tweak\n","utf8");
    assert.throws(()=>evalFrozenCheck(cloneDir,protoSha,"verify"),/FROZEN_BYTES/);
    gitIn(cloneDir,"add","--","benchmarks/stress-3c/src/policy.ts");
    gitIn(cloneDir,"commit","-q","-m","bad: touch contestant");
    assert.throws(()=>evalFrozenCheck(cloneDir,protoSha,"verify"),/FROZEN_COMMIT_DRIFT/);

    gitIn(cloneDir,"reset","--hard","-q","benign-anchor");
    const protoScript=join(cloneDir,"scripts/3c/accept-holdout.ts");
    writeFileSync(protoScript,readFileSync(protoScript,"utf8")+"\n// drift\n","utf8");
    gitIn(cloneDir,"add","--","scripts/3c/accept-holdout.ts");
    gitIn(cloneDir,"commit","-q","-m","bad: touch protocol");
    assert.throws(()=>evalFrozenCheck(cloneDir,protoSha,"verify"),/PROTOCOL_DRIFT/);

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

test("evidence bundle enforces full CAS & holdout planner-cache closure and restores read-only",()=>{
  const root=resolve(".");
  const realDevDir=join(root,"evidence-pack/stress-3c/dev",DEV_RUN_ID);
  const tmp=workspace();
  try{
    const fakeRepo=join(tmp,"repo");
    const witness=join(tmp,"witness");
    const bundle=join(tmp,"bundle");
    const cleanClone=join(tmp,"clean-clone");
    const proto="a".repeat(40);
    const holdoutId="11111111-2222-4333-8444-555555555555";

    const fakeDevDir=join(fakeRepo,"evidence-pack/stress-3c/dev",DEV_RUN_ID);
    const fakeHoldDir=join(fakeRepo,"evidence-pack/stress-3c/holdout",holdoutId);
    mkdirSync(fakeDevDir,{recursive:true});
    mkdirSync(witness,{recursive:true});
    mkdirSync(cleanClone,{recursive:true});

    const holdFixture=buildClosedHoldoutFixture(fakeRepo,fakeHoldDir,holdoutId);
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
      receipt:holdFixture.receipt,
      cacheSeal:holdFixture.cacheSeal,
    },null,2)+"\n");

    // 1. Missing holdout cache in source repo fails fast
    const savedLock=readFileSync(join(fakeRepo,HOLDOUT_CACHE_LOCK_REL));
    rmSync(join(fakeRepo,HOLDOUT_CACHE_LOCK_REL));
    assert.throws(()=>packEvidenceBundle({
      repoRoot:fakeRepo,
      witnessDir:witness,
      bundleDir:bundle,
      protocolSha:proto,
    }),/HOLDOUT_CACHE_EVIDENCE_MISSING/);
    writeFileSync(join(fakeRepo,HOLDOUT_CACHE_LOCK_REL),savedLock);

    // 2. Missing dev evidence directory files fail fast
    assert.throws(()=>packEvidenceBundle({
      repoRoot:fakeRepo,
      witnessDir:witness,
      bundleDir:bundle,
      protocolSha:proto,
    }),/DEV_EVIDENCE_MISSING/);

    if(!existsSync(join(realDevDir,"index.json")))return;

    // 3. Positive control: real 60-case dev signed batch passes full CAS reference closure
    verifyEvidenceClosure(realDevDir,DEV_RECEIPT);

    // 4. Negative control A: copying only index.json + report.json without CAS blobs MUST fail with EVIDENCE_MISSING
    cpSync(join(realDevDir,"index.json"),join(fakeDevDir,"index.json"));
    cpSync(join(realDevDir,"report.json"),join(fakeDevDir,"report.json"));
    assert.throws(()=>packEvidenceBundle({
      repoRoot:fakeRepo,
      witnessDir:witness,
      bundleDir:bundle,
      protocolSha:proto,
    }),/EVIDENCE_MISSING/);

    // 5. Negative control B: full real dev copy with ONE referenced PCB blob deleted MUST fail with EVIDENCE_MISSING
    rmSync(fakeDevDir,{recursive:true,force:true});
    cpSync(realDevDir,fakeDevDir,{recursive:true});
    const pcbHash=findFirstDevPcbHash(fakeDevDir);
    const devPcbPath=join(fakeDevDir,"blobs","sha256",pcbHash);
    const savedPcbBytes=readFileSync(devPcbPath);
    rmSync(devPcbPath);
    assert.throws(()=>verifyEvidenceClosure(fakeDevDir,DEV_RECEIPT),/EVIDENCE_MISSING/);
    assert.throws(()=>packEvidenceBundle({
      repoRoot:fakeRepo,
      witnessDir:witness,
      bundleDir:bundle,
      protocolSha:proto,
    }),/EVIDENCE_MISSING/);

    // 6. Negative control C: deleting referenced holdout PCB blob also fails with EVIDENCE_MISSING
    writeFileSync(devPcbPath,savedPcbBytes);
    const savedHoldPcb=readFileSync(holdFixture.pcbBlobPath);
    rmSync(holdFixture.pcbBlobPath);
    assert.throws(()=>packEvidenceBundle({
      repoRoot:fakeRepo,
      witnessDir:witness,
      bundleDir:bundle,
      protocolSha:proto,
    }),/EVIDENCE_MISSING/);

    // 7. Full CAS + planner-cache closure restored: pack, verify, and restore into clean clone
    writeFileSync(holdFixture.pcbBlobPath,savedHoldPcb);
    const packed=packEvidenceBundle({
      repoRoot:fakeRepo,
      witnessDir:witness,
      bundleDir:bundle,
      protocolSha:proto,
    });
    assert.equal(packed.holdoutRunId,holdoutId);
    assert.equal(verifyEvidenceBundle(bundle).rootSha256,packed.rootSha256);

    chmodSync(join(bundle,"witness","opening.json"),0o444);
    chmodSync(join(bundle,"witness","final.json"),0o444);
    const restored=restoreEvidenceBundle(bundle,cleanClone);
    assert.equal(restored.protocolSha,proto);
    assert(existsSync(join(cleanClone,"fixtures/stress-3c-planner-cache/holdout-v1.sha256")));
    assert(existsSync(join(cleanClone,"fixtures/stress-3c-planner-cache/holdout-v1","board-plan-v1")));
    assert.equal(
      readFileSync(join(cleanClone,"fixtures/stress-3c-planner-cache/holdout-v1.sha256"),"utf8").trim(),
      readFileSync(join(bundle,"fixtures/stress-3c-planner-cache/holdout-v1.sha256"),"utf8").trim()
    );
    assert.equal(
      plannerCacheSeal(join(cleanClone,"fixtures/stress-3c-planner-cache/holdout-v1")),
      holdFixture.cacheSeal
    );
    verifyEvidenceClosure(join(cleanClone,"evidence-pack/stress-3c/dev",DEV_RUN_ID),DEV_RECEIPT);
    verifyEvidenceClosure(join(cleanClone,"evidence-pack/stress-3c/holdout",holdoutId),holdFixture.receipt);
    assert.throws(()=>restoreEvidenceBundle(bundle,cleanClone),/RESTORE_TARGET_EXISTS/);

    // 8. Negative control D: tampering holdout-v1.sha256 in bundle throws BUNDLE_HASH_MISMATCH
    const bundledLockPath=join(bundle,HOLDOUT_CACHE_LOCK_REL);
    const origBundledLock=readFileSync(bundledLockPath);
    writeFileSync(bundledLockPath,"0".repeat(64)+"\n");
    assert.throws(()=>verifyEvidenceBundle(bundle),/BUNDLE_HASH_MISMATCH/);
    writeFileSync(bundledLockPath,origBundledLock);

    // 9. Negative control E: deleting holdout-v1/*.json even after forging bundle-manifest.json throws HOLDOUT_CACHE_CONTENT_DRIFT
    const bundledPlanJson=join(bundle,holdFixture.cacheJsonRel);
    const origPlanJson=readFileSync(bundledPlanJson);
    const mPath=join(bundle,"bundle-manifest.json");
    const origManifest=readFileSync(mPath);
    rmSync(bundledPlanJson);
    const forged=JSON.parse(origManifest.toString("utf8")) as {
      fileCount:number;rootSha256:string;files:Record<string,string>;
    };
    delete forged.files[holdFixture.cacheJsonRel];
    forged.fileCount=Object.keys(forged.files).length;
    forged.rootSha256=recomputeManifestRoot(forged.files);
    writeFileSync(mPath,JSON.stringify(forged,null,2)+"\n");
    assert.throws(()=>verifyEvidenceBundle(bundle),/HOLDOUT_CACHE_CONTENT_DRIFT/);
    writeFileSync(bundledPlanJson,origPlanJson);
    writeFileSync(mPath,origManifest);
    assert.equal(verifyEvidenceBundle(bundle).rootSha256,packed.rootSha256);

    // 10. Negative control F: single-byte tampering in summary throws BUNDLE_HASH_MISMATCH
    writeFileSync(join(bundle,"evidence-pack/stress-3c/holdout",holdoutId,"public-summary-90.json"),"{\"total\":89}\n");
    assert.throws(()=>verifyEvidenceBundle(bundle),/BUNDLE_HASH_MISMATCH/);
    chmodSync(join(bundle,"witness","opening.json"),0o666);
    chmodSync(join(bundle,"witness","final.json"),0o666);
  }finally{
    cleanup(tmp);
  }
});

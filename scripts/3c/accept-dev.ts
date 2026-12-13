import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {run,evidenceRoot} from "../../benchmarks/stress-3c/src/runner.ts";
import {verifyEvidence} from "../../benchmarks/stress-3c/src/verify-evidence.ts";
import {store} from "../../benchmarks/stress-3c/src/capture.ts";
import {policy3C} from "../../benchmarks/stress-3c/src/policy.ts";
import {decode,frozenRows,verifiedBytes,type Ref} from "../../packages/independent-oracle/src/index.ts";
import {planBoard,type PlannerLlmMeta} from "../../packages/planner/src/index.ts";

export async function verifyAcceptedDevBatch(id:string,key:string,root=evidenceRoot){
  assert(id&&/^sha256:[a-f0-9]{64}$/.test(key),"EXTERNAL_PIN_REQUIRED");
  const result=verifyEvidence(id,key,root);
  assert(result.verified&&result.passed&&result.cases===60,"DEV_REPLAY_FAILED");
  const dir=join(root,id);
  const index=JSON.parse(readFileSync(join(dir,"index.json"),"utf8"));
  const p=index.payload as {
    full:boolean;halted:boolean;llm:string;report:Ref;audits:Record<string,Ref>
  };
  assert(p.full===true&&p.halted===false&&p.llm==="replay","FULL_REPLAY_REQUIRED");
  const s=store(dir,true);
  const report=decode<{
    complete:boolean;passed:boolean;unsafeReleaseCount:number;
    results:{id:string;track:string;kind:string}[];
  }>(verifiedBytes(p.report,s.read));
  assert(report.complete&&report.passed&&report.unsafeReleaseCount===0);
  const feasible=report.results.filter(r=>r.track==="B01"&&r.kind==="feasible");
  assert.equal(feasible.length,16);
  const cacheDir=fileURLToPath(
    new URL("../../fixtures/stress-3c-planner-cache/v1/",import.meta.url)
  );
  const rows=new Map(frozenRows("dev").map(r=>[r.id,r] as const));
  const seen=new Set<string>();
  let forbiddenCalls=0;

  for(const r of feasible){
    const row=rows.get(r.id);
    assert(row?.track==="B01"&&row.kind==="feasible"&&row.input.prompt);
    const {meta}=decode<{meta:PlannerLlmMeta}>(
      verifiedBytes(p.audits[r.id]!,s.read)
    );
    const replay=await planBoard(row.input.prompt,{
      ...policy3C,
      mode:"replay",
      cacheDir,
      projectName:"vb3c-design",
      reasoningEffort:"ultra",
      providerImpl:async()=>{
        forbiddenCalls++;
        throw new Error("PROVIDER_CALL_FORBIDDEN");
      },
    });
    assert.equal(replay.status,"FEASIBLE",`REPLAY_STATUS:${r.id}`);
    const m=replay.llmMeta;
    assert(
      m.mode==="replay"&&
      m.attempts>0&&
      m.cacheMisses===0&&
      m.cacheHits===m.attempts&&
      m.requestHashes.length===m.attempts
    );
    for(const k of ["mode","actualModel","attempts","cacheHits","cacheMisses","requestHashes"] as const)
      assert.deepEqual(meta[k],m[k],`REPLAY_BINDING:${r.id}:${k}`);
    for(const hash of m.requestHashes){
      assert(!seen.has(hash),"DUPLICATE_PLANNER_REQUEST");
      seen.add(hash);
    }
  }
  assert.equal(forbiddenCalls,0);
  return {...result,complete:true,unsafeReleaseCount:0,plannerExactHits:seen.size,forbiddenCalls};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const mode=process.argv[2];
  assert(mode==="replay"||mode==="verify","INVALID_ACCEPTANCE_MODE");
  let id=process.argv[3]??"",key=process.argv[4]??"";
  if(mode==="replay"){
    await run(["--split=dev","--llm=replay"],(runId,pin)=>{
      id=runId;
      key=pin;
      console.log(JSON.stringify({externalRunId:id,externalKeyPin:key}));
    });
  }
  const out=await verifyAcceptedDevBatch(id,key);
  console.log(JSON.stringify(out));
}

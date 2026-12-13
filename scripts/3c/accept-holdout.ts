import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {generateKeyPairSync,randomUUID,sign} from "node:crypto";
import {existsSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from "node:fs";
import {join,resolve,relative,isAbsolute} from "node:path";
import {aggregateSplitScore,contentRef,decode,frozenRows,verifiedBytes,type Ref}
 from "../../packages/independent-oracle/src/index.ts";
import {planBoard,type PlannerLlmMeta} from "../../packages/planner/src/index.ts";
import {runOne,evidenceRoot} from "../../benchmarks/stress-3c/src/runner.ts";
import {verifyEvidence} from "../../benchmarks/stress-3c/src/verify-evidence.ts";
import {privacy,store} from "../../benchmarks/stress-3c/src/capture.ts";
import {policy3C} from "../../benchmarks/stress-3c/src/policy.ts";
import {verifyAcceptedDevBatch} from "./accept-dev.ts";
import {BASE,TREE,MANIFEST,checkFrozenCode} from "./frozen-code.ts";

const DEV="e5875847-13d3-43cd-b8f4-417fe620bf8a";
const DK="sha256:a35c4a121677e45a7f4ba0e117c57899027808a648ef752337d801cb9dce719e";
const DR="sha256:7aedd2241aba66793ffb0390f2f7028b523683acd6e2cfff05054872dfe1f9f8";
const CACHE=resolve("fixtures/stress-3c-planner-cache/holdout-v1");
const OFFICIAL=resolve("evidence-pack/stress-3c/holdout");
const REPRO=resolve("evidence-pack/stress-3c/holdout-replay");
const gate=(...args:string[])=>execFileSync(process.execPath,args,{
 stdio:"inherit",windowsHide:true,env:{...process.env,VB3C_MANIFEST_SHA256:MANIFEST}});
const json=<T>(p:string):T=>JSON.parse(readFileSync(p,"utf8").replace(/^\uFEFF/,"")) as T;
function put(p:string,v:unknown){
 const b=Buffer.from(JSON.stringify(v,null,2)+"\n");privacy(b);
 writeFileSync(p,b,{flag:"wx",flush:true});return contentRef(b);
}
export function modeOf(a:string[]){
 const flags=[...a].sort().join(" ");
 if(flags==="--llm=live --split=holdout --unlock-holdout")return "live";
 if(flags==="--llm=replay --split=holdout")return "replay";
 if(flags==="--split=holdout --verify")return "verify";
 throw new Error("INVALID_HOLDOUT_INVOCATION");
}
export function claim(path:string,value:unknown){return put(path,value)}
type Opening={runId:string;keyPin:string;commit:string;base:string;tree:string;mode:string};
type Receipt={runId:string;receipt:Ref;cacheSeal:string};
type Score=ReturnType<typeof aggregateSplitScore>;

async function batch(root:string,mode:"live"|"replay",w:string,commit:string){
 const keys=generateKeyPairSync("ed25519"),runId=randomUUID();
 const pub=keys.publicKey.export({type:"spki",format:"der"});
 const opening:Opening={runId,keyPin:contentRef(pub),commit,base:BASE,tree:TREE,mode};
 const official=mode==="live";
 if(official){
   assert(!existsSync(OFFICIAL)&&!existsSync(CACHE)&&!existsSync(CACHE+".sha256"),
     "PREEXISTING_HOLDOUT_ARTIFACTS");
   assert(!existsSync(join(w,"final.json")),"STALE_FINAL_WITNESS");
   claim(join(w,"opening.json"),opening);
 }else claim(join(w,"replay-"+runId+".json"),opening);
 console.log(JSON.stringify(opening));
 const dir=join(root,runId);
 mkdirSync(dir,{recursive:true});
 if(official)mkdirSync(CACHE,{recursive:false});
 assert.equal(checkFrozenCode(true,mode),commit);
 gate("scripts/3c/verify-freeze.ts");
 const rows=frozenRows("holdout");
 assert.equal(rows.length,30);
 const s=store(dir),pins=new Map<string,Ref>(),audits:Record<string,Ref>={};
 let halted=false;
 for(const row of rows){
   try{
     const z=await runOne(row,s,runId,mode,CACHE);
     pins.set(row.id,z.pin);audits[row.id]=z.audit;
     put(join(dir,row.id+".receipt.json"),{id:row.id,pin:z.pin,audit:z.audit});
     console.log(JSON.stringify({id:row.id,passed:z.score.passed,unsafeRelease:z.score.unsafeRelease,errors:z.score.errors}));
     if(z.halt){halted=true;break}
   }catch{
     halted=true;
     console.error("RUNNER_ABORTED:"+row.id);
     break;
   }
 }
 const report=aggregateSplitScore("holdout",pins,s.read,runId);
 assert.equal(report.results.length,30);
 const reportRef=s.json(report);
 writeFileSync(join(dir,"report.json"),s.read(reportRef)!,{flag:"wx",flush:true});
 if(official)gate("scripts/verify-llm-cache.ts","--seal-3c-holdout");
 gate("scripts/verify-llm-cache.ts","--require-3c-holdout");
 assert.equal(checkFrozenCode(true,mode),commit);
 const cacheSeal=readFileSync(CACHE+".sha256","utf8").trim();
 const payload={version:1,runId,split:"holdout",frozen:MANIFEST,base:BASE,tree:TREE,
   commit,full:!halted,halted,llm:mode,cacheSeal,selected:rows.map(r=>r.id),
   pins:Object.fromEntries(pins),audits,report:reportRef};
 const signature=sign(null,Buffer.from(JSON.stringify(payload)),keys.privateKey).toString("base64");
 const receipt=put(join(dir,"index.json"),{payload,publicKey:pub.toString("base64"),signature});
 put(join(w,official?"final.json":"replay-"+runId+".receipt.json"),{runId,receipt,cacheSeal});
 const result=verifyEvidence(runId,opening.keyPin,root,"holdout");
 console.log(JSON.stringify({mode,receipt,...result,halted}));
 return !halted&&report.complete&&report.passed&&result.passed;
}

export async function main(args:string[]){
 const mode=modeOf(args),external=process.env.VB3C_WITNESS;
 assert(external&&isAbsolute(external),"EXTERNAL_WITNESS_REQUIRED");
 const w=realpathSync(external),rel=relative(realpathSync("."),w);
 assert(rel===".."||rel.startsWith("..\\")||rel.startsWith("../")||isAbsolute(rel),"WITNESS_INSIDE_REPO");
 const commit=checkFrozenCode(false,mode);
 assert(process.env.VB3C_PROTOCOL_SHA===commit,"PROTOCOL_COMMIT_NOT_PINNED");
 gate("scripts/3c/verify-public.ts");
 gate("scripts/verify-llm-cache.ts","--require-3c");
 assert.equal(readFileSync("fixtures/stress-3c-planner-cache/v1.sha256","utf8").trim(),
   "dc8e20074861fe07583730baa46686a90dab82d7ec779f0a5f12cc84025a23f9");
 assert.equal(readFileSync("scripts/3c/devices-v1.sha256","utf8").trim(),
   "ed0ecf28586433e24ee790a031b059fd584c5c2e6165dc27321fdfa11a7e5761");
 assert.equal(contentRef(readFileSync(join(evidenceRoot,DEV,"index.json"))),DR);
 await verifyAcceptedDevBatch(DEV,DK);
 if(mode==="live")await batch(OFFICIAL,"live",w,commit);
 const start=json<Opening>(join(w,"opening.json")),end=json<Receipt>(join(w,"final.json"));
 assert(start.base===BASE&&start.tree===TREE&&start.commit===commit&&start.mode==="live");
 assert(start.runId===end.runId&&/^[a-f0-9-]{36}$/.test(start.runId));
 const dir=join(OFFICIAL,start.runId),file=join(dir,"index.json");
 assert.equal(contentRef(readFileSync(file)),end.receipt,"OFFICIAL_RECEIPT_DRIFT");
 assert.equal(checkFrozenCode(true,mode),commit);
 gate("scripts/3c/verify-freeze.ts");
 gate("scripts/verify-llm-cache.ts","--require-3c-holdout");
 const verified=verifyEvidence(start.runId,start.keyPin,OFFICIAL,"holdout");
 const p=json<{payload:{report:Ref;llm:string;commit:string;base:string;tree:string;
   halted:boolean;cacheSeal:string;audits:Record<string,Ref>}}>(file).payload;
 assert(p.llm==="live"&&p.commit===commit&&p.base===BASE&&p.tree===TREE);
 assert.equal(p.cacheSeal,end.cacheSeal);
 assert.equal(p.cacheSeal,readFileSync(CACHE+".sha256","utf8").trim());
 const s=store(dir,true);
 const h=decode<Score>(verifiedBytes(p.report,s.read));
 const d=json<Score>(join(evidenceRoot,DEV,"report.json"));
 assert(d.results.length===60&&h.results.length===30);
 const coverage:{id:string;status:string;hashes:string[]}[]=[];
 const seen=new Set<string>();
 let forbiddenCalls=0;
 for(const row of frozenRows("holdout").filter(r=>r.track==="B01"&&r.kind==="feasible")){
   const ref=p.audits[row.id];
   const m=ref?decode<{meta:PlannerLlmMeta|null}>(verifiedBytes(ref,s.read)).meta:null;
   const score=h.results.find(r=>r.id===row.id)!;
   if(!m||m.attempts===0){
     assert(!score.passed,"UNRECORDED_SUCCESS");
     coverage.push({id:row.id,status:"NO_RECORD",hashes:[]});
     continue;
   }
   assert(m.mode==="live"&&m.requestHashes.length===m.attempts);
   const q=await planBoard(row.input.prompt!,{...policy3C,mode:"replay",cacheDir:CACHE,
     projectName:"vb3c-design",reasoningEffort:"ultra",
     providerImpl:async()=>{forbiddenCalls++;throw new Error("PROVIDER_CALL_FORBIDDEN")}});
   assert.deepEqual(q.llmMeta.requestHashes,m.requestHashes,"HOLDOUT_REPLAY_BINDING");
   assert.equal(q.llmMeta.cacheHits,m.attempts);
   if(score.passed)assert(q.status==="FEASIBLE"&&q.llmMeta.cacheMisses===0);
   for(const hash of m.requestHashes){
     assert(!seen.has(hash),"DUPLICATE_PLANNER_REQUEST");seen.add(hash);
   }
   coverage.push({id:row.id,status:q.status,hashes:m.requestHashes});
 }
 assert.equal(coverage.length,8);
 assert.equal(forbiddenCalls,0);
 const all=[...d.results,...h.results];
 assert.equal(new Set(all.map(r=>r.id)).size,90);
 const summarize=(a:Score)=>({complete:a.complete,passed:a.passed,
   total:a.results.length,accepted:a.results.filter(r=>r.passed).length,
   unsafeReleaseCount:a.unsafeReleaseCount,B01:a.B01,B02:a.B02,B03:a.B03});
 const officialPass=verified.verified&&verified.passed&&!p.halted&&h.complete&&h.passed&&
   h.unsafeReleaseCount===0&&h.results.every(r=>r.kind!=="clean"||r.passed);
 const summary={version:1,base:BASE,tree:TREE,commit,devRunId:DEV,
   holdoutRunId:start.runId,receipt:end.receipt,cacheSeal:end.cacheSeal,
   coverage,forbiddenCalls,plannerExactHits:seen.size,
   dev:summarize(d),holdout:summarize(h),halted:p.halted,officialPass,
   total:90,accepted:all.filter(r=>r.passed).length,
   cases:all.map(({evidence,...r})=>r),failures:all.filter(r=>!r.passed).map(({evidence,...r})=>r)};
 const out=join(dir,"public-summary-90.json");
 if(mode==="live")put(out,summary);
 else assert.deepEqual(json(out),summary,"SUMMARY_DRIFT");
 console.log(JSON.stringify({verified,officialPass,accepted:summary.accepted,
   total:90,failedIds:summary.failures.map(r=>r.id)}));
 if(mode==="replay"){
   assert(!p.halted,"HALTED_OFFICIAL_RUN_REQUIRES_MANUAL_REVIEW");
   const rw=join(REPRO,"receipts");
   mkdirSync(rw,{recursive:true});
   if(!await batch(REPRO,"replay",rw,commit))process.exitCode=1;
 }
 if(!officialPass)process.exitCode=1;
}

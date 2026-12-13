import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {readFileSync,lstatSync,realpathSync} from "node:fs";
import {resolve} from "node:path";

export const BASE="41e2c9ff181048dd27c65aee6fd3ab7e68ac3f23";
export const TREE="c1778d9fef2c8da5093efaa9e0a33443cf48218a";
export const MANIFEST="2551cef103cd147ce46492422d01d1cbb8540601c6e2455924c59891234a485c";
const roots=["packages","benchmarks/stress-3c/src","fixtures/stress-3c/v1",
 "fixtures/supply-3c/v1","fixtures/mothers-3c/v1","fixtures/device-snapshots/v1",
 "fixtures/stress-3c-planner-cache/v1","fixtures/stress-3c-planner-cache/v1.sha256",
 "fixtures/llm-cache","fixtures/planner-llm-cache/v1"];
const git=(...a:string[])=>execFileSync("git",["--no-replace-objects",...a],
 {encoding:"utf8",maxBuffer:64*1024*1024,windowsHide:true});
const protectedPath=(p:string)=>!/^benchmarks\/stress-3c\/src\/(?:runner|verify-evidence)\.ts$/.test(p);
function listing(rev:string){
 const out=new Map<string,string>();
 for(const line of git("ls-tree","-rz","--full-tree",rev,"--",...roots).split("\0").filter(Boolean)){
   const m=/^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/u.exec(line);
   assert(m,"UNSUPPORTED_GIT_ENTRY");
   if(protectedPath(m[2]!))out.set(m[2]!,m[1]!);
 }
 return out;
}
export function checkFrozenCode(
  opened=false, mode:"live"|"verify"|"replay"="live"
){
  const proto=process.env.VB3C_PROTOCOL_SHA;
  assert(proto&&/^[0-9a-f]{40}$/.test(proto),"PROTOCOL_PIN_REQUIRED");
  const head=git("rev-parse","HEAD").trim();
  assert.equal(git("rev-parse",BASE+"^{tree}").trim(),TREE,"BASE_TREE_MISMATCH");
  assert.equal(git("rev-parse",proto+"^{commit}").trim(),proto);
  git("merge-base","--is-ancestor",BASE,proto);
  git("merge-base","--is-ancestor",proto,head);
  const live=mode==="live";
  if(live)assert.equal(head,proto,"LIVE_REQUIRES_PROTOCOL_HEAD");
  const base=listing(BASE);
  assert.deepEqual(listing(proto),base,"PROTOCOL_BASE_DRIFT");
  const keep=(p:string)=>protectedPath(p)&&
    (live||!p.startsWith("packages/eco-engine/"));
  const filter=(m:Map<string,string>)=>new Map([...m].filter(([p])=>keep(p)));
  const expected=filter(base);
  assert.deepEqual(filter(listing(head)),expected,"FROZEN_COMMIT_DRIFT");
  const paths=git("ls-files","-z","--cached","--others","--",...roots)
    .split("\0").filter(p=>p&&keep(p)).sort();
  assert.deepEqual(paths,[...expected.keys()].sort(),"FROZEN_FILE_SET");
  function check(p:string,oid:string){
    assert(lstatSync(p).isFile()&&realpathSync(p)===resolve(p),"FROZEN_LINK:"+p);
    const b=readFileSync(p);
    assert.equal(createHash("sha1").update(`blob ${b.length}\0`).update(b)
      .digest("hex"),oid,"FROZEN_BYTES:"+p);
  }
  for(const [p,oid] of expected)
    if(opened||!p.startsWith("fixtures/stress-3c/v1/"))check(p,oid);
  for(const p of ["benchmarks/stress-3c/src/runner.ts",
    "benchmarks/stress-3c/src/verify-evidence.ts","scripts/3c/accept-holdout.ts",
    "scripts/3c/frozen-code.ts","scripts/3c/evidence-bundle.ts","scripts/3c/accept-dev.ts","scripts/3c/verify-public.ts",
    "scripts/3c/verify-freeze.ts","scripts/3c/generate.ts","scripts/3c/catalog.ts",
    "scripts/verify-llm-cache.ts","scripts/judge-3c.ps1","package.json"]){
    const current=git("rev-parse",head+":"+p).trim();
    if(live||p!=="package.json")
      assert.equal(current,git("rev-parse",proto+":"+p).trim(),"PROTOCOL_DRIFT:"+p);
    check(p,current);
  }
  const pkg=(rev:string)=>JSON.parse(git("show",rev+":package.json"));
  const a=pkg(proto),b=pkg(head);
  for(const k of ["type","imports","exports"])assert.deepEqual(b[k],a[k]);
  for(const k of ["judge:3c","judge:3c:final","replay:3c:final","verify:3c:bundle","restore:3c:bundle"])
    for(const prefix of ["","pre","post"])
      assert.equal(b.scripts[prefix+k],a.scripts[prefix+k],"JUDGE_SCRIPT_DRIFT");
  return proto;
}

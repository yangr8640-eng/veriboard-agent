import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync,lstatSync,mkdirSync,readdirSync,readFileSync,writeFileSync} from "node:fs";
import {dirname,isAbsolute,join,relative,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {
  contentRef,
  decode,
  verifiedBytes,
  type Ref,
  type Trial,
  type TreeEntry,
} from "../../packages/independent-oracle/src/index.ts";
import {privacy,store} from "../../benchmarks/stress-3c/src/capture.ts";
import {BASE,TREE,MANIFEST} from "./frozen-code.ts";

const DEV_RUN_ID="e5875847-13d3-43cd-b8f4-417fe620bf8a";
const DEV_RECEIPT="sha256:7aedd2241aba66793ffb0390f2f7028b523683acd6e2cfff05054872dfe1f9f8";
export const HOLDOUT_CACHE_REL="fixtures/stress-3c-planner-cache/holdout-v1";
export const HOLDOUT_CACHE_LOCK_REL="fixtures/stress-3c-planner-cache/holdout-v1.sha256";

type BundleManifest={
  version:1;
  protocolSha:string;
  base:string;
  tree:string;
  frozenManifest:string;
  devRunId:string;
  holdoutRunId:string;
  holdoutKeyPin:string;
  holdoutReceipt:string;
  cacheSeal:string;
  fileCount:number;
  rootSha256:string;
  files:Record<string,string>;
};

function walkFiles(dir:string):string[]{
  const out:string[]=[];
  for(const entry of readdirSync(dir,{withFileTypes:true})){
    assert(!entry.isSymbolicLink(),"BUNDLE_SYMLINK:"+entry.name);
    const full=join(dir,entry.name);
    if(entry.isDirectory())out.push(...walkFiles(full));
    else if(entry.isFile())out.push(full);
  }
  return out.sort();
}

function sha256Hex(buf:Buffer):string{
  return createHash("sha256").update(buf).digest("hex");
}

export function plannerCacheSeal(dir:string):string{
  const h=createHash("sha256");
  for(const file of walkFiles(dir).filter(p=>p.endsWith(".json")).sort()){
    const rel=relative(dir,file).replaceAll("\\","/");
    const digest=sha256Hex(readFileSync(file));
    h.update(rel+"\0"+digest+"\n");
  }
  return h.digest("hex");
}

function computeRootDigest(files:Record<string,string>):string{
  const h=createHash("sha256");
  for(const k of Object.keys(files).sort()){
    h.update(k+"\0"+files[k]+"\n");
  }
  return h.digest("hex");
}

function copyExclusive(src:string,dst:string):string{
  assert(lstatSync(src).isFile(),"BUNDLE_NOT_REGULAR_FILE:"+src);
  const bytes=readFileSync(src);
  privacy(bytes);
  mkdirSync(dirname(dst),{recursive:true});
  writeFileSync(dst,bytes,{flag:"wx",flush:true});
  return sha256Hex(bytes);
}

export function verifyEvidenceClosure(dir:string,receipt:string):void{
  const raw=readFileSync(join(dir,"index.json"));
  assert.equal(contentRef(raw),receipt,"BUNDLE_RECEIPT_DRIFT");
  const {payload:p}=JSON.parse(raw.toString("utf8")) as {
    payload:{runId:string;report:Ref;pins:Record<string,Ref>;audits:Record<string,Ref>}
  };
  assert(p?.pins&&p.audits&&p.report,"BUNDLE_INDEX_INVALID");
  const {read}=store(dir,true);
  const get=(r:Ref)=>verifiedBytes(r,read);
  assert(readFileSync(join(dir,"report.json")).equals(get(p.report)),
    "BUNDLE_REPORT_DRIFT");
  assert.deepEqual(Object.keys(p.pins).sort(),Object.keys(p.audits).sort());
  const trees=new Set<Ref>();
  for(const [id,pin] of Object.entries(p.pins)){
    const t=decode<Trial>(get(pin));
    assert(t.runId===p.runId&&t.caseId===id,"BUNDLE_TRIAL_BINDING");
    get(p.audits[id]!);get(t.findings);get(t.operations);
    for(const f of [t.baseline,t.input,t.output]){
      if(!f)continue;
      trees.add(f.tree);
      for(const k of ["sch","protel2","pcb","native","stackup"] as const)get(f[k]);
    }
    for(const r of [t.beforeTree,t.afterTree])if(r)trees.add(r);
  }
  for(const r of trees){
    const entries=decode<TreeEntry[]>(get(r));
    assert(Array.isArray(entries)&&entries.length,"BUNDLE_TREE_EMPTY");
    for(const e of entries)
      assert.equal(get(`sha256:${e.sha256}`).length,e.bytes,"BUNDLE_FILE_BYTES");
  }
}

export function packEvidenceBundle(opts:{
  repoRoot:string;
  witnessDir:string;
  bundleDir:string;
  protocolSha:string;
}):BundleManifest{
  const {repoRoot,witnessDir,bundleDir,protocolSha}=opts;
  assert(/^[0-9a-f]{40}$/.test(protocolSha),"INVALID_PROTOCOL_SHA");
  assert(isAbsolute(bundleDir),"BUNDLE_DIR_MUST_BE_ABSOLUTE");
  assert(!existsSync(bundleDir),"BUNDLE_DIR_ALREADY_EXISTS");
  const relToRepo=relative(resolve(repoRoot),resolve(bundleDir));
  assert(
    relToRepo===".."||relToRepo.startsWith("..\\")||relToRepo.startsWith("../")||isAbsolute(relToRepo),
    "BUNDLE_INSIDE_REPO"
  );

  const openingPath=join(witnessDir,"opening.json");
  const finalPath=join(witnessDir,"final.json");
  assert(existsSync(openingPath)&&existsSync(finalPath),"WITNESS_INCOMPLETE");
  const opening=JSON.parse(readFileSync(openingPath,"utf8")) as {
    runId:string;keyPin:string;commit:string;base:string;tree:string;mode:string;
  };
  const finalRec=JSON.parse(readFileSync(finalPath,"utf8")) as {
    runId:string;receipt:string;cacheSeal:string;
  };
  assert(opening.mode==="live"&&opening.commit===protocolSha,"OPENING_PROTOCOL_MISMATCH");
  assert(opening.base===BASE&&opening.tree===TREE,"OPENING_BASE_MISMATCH");
  assert(opening.runId===finalRec.runId&&/^[a-f0-9-]{36}$/.test(opening.runId),"WITNESS_RUNID_MISMATCH");

  const cacheSrc=join(repoRoot,HOLDOUT_CACHE_REL);
  const cacheLock=join(repoRoot,HOLDOUT_CACHE_LOCK_REL);
  assert(existsSync(cacheSrc)&&existsSync(cacheLock),"HOLDOUT_CACHE_EVIDENCE_MISSING");
  const cacheSeal=readFileSync(cacheLock,"utf8").trim();
  assert(/^[a-f0-9]{64}$/.test(cacheSeal),"HOLDOUT_CACHE_SEAL_INVALID");
  assert.equal(plannerCacheSeal(cacheSrc),cacheSeal,"HOLDOUT_CACHE_CONTENT_DRIFT");
  assert.equal(cacheSeal,finalRec.cacheSeal,"HOLDOUT_CACHE_SEAL_MISMATCH");

  const devSrc=join(repoRoot,"evidence-pack","stress-3c","dev",DEV_RUN_ID);
  const holdoutSrc=join(repoRoot,"evidence-pack","stress-3c","holdout",opening.runId);
  assert(existsSync(join(devSrc,"index.json"))&&existsSync(join(devSrc,"report.json")),"DEV_EVIDENCE_MISSING");
  assert.equal(contentRef(readFileSync(join(devSrc,"index.json"))),DEV_RECEIPT,"DEV_RECEIPT_MISMATCH");
  assert(
    existsSync(join(holdoutSrc,"index.json"))&&
    existsSync(join(holdoutSrc,"report.json"))&&
    existsSync(join(holdoutSrc,"public-summary-90.json")),
    "HOLDOUT_EVIDENCE_MISSING"
  );
  assert.equal(contentRef(readFileSync(join(holdoutSrc,"index.json"))),finalRec.receipt,"HOLDOUT_RECEIPT_MISMATCH");

  verifyEvidenceClosure(devSrc,DEV_RECEIPT);
  verifyEvidenceClosure(holdoutSrc,finalRec.receipt);

  mkdirSync(bundleDir,{recursive:true});
  const files:Record<string,string>={};
  const addTree=(srcRoot:string,relPrefix:string)=>{
    for(const f of walkFiles(srcRoot)){
      const rel=(relPrefix+"/"+relative(srcRoot,f)).replaceAll("\\","/");
      files[rel]=copyExclusive(f,join(bundleDir,rel));
    }
  };
  addTree(devSrc,`evidence-pack/stress-3c/dev/${DEV_RUN_ID}`);
  addTree(holdoutSrc,`evidence-pack/stress-3c/holdout/${opening.runId}`);
  mkdirSync(join(bundleDir,HOLDOUT_CACHE_REL),{recursive:true});
  addTree(cacheSrc,HOLDOUT_CACHE_REL);
  files[HOLDOUT_CACHE_LOCK_REL]=copyExclusive(cacheLock,join(bundleDir,HOLDOUT_CACHE_LOCK_REL));
  files["witness/opening.json"]=copyExclusive(openingPath,join(bundleDir,"witness","opening.json"));
  files["witness/final.json"]=copyExclusive(finalPath,join(bundleDir,"witness","final.json"));

  const protoBytes=Buffer.from(protocolSha+"\n","utf8");
  writeFileSync(join(bundleDir,"protocol-sha.txt"),protoBytes,{flag:"wx",flush:true});
  files["protocol-sha.txt"]=sha256Hex(protoBytes);

  const manifest:BundleManifest={
    version:1,
    protocolSha,
    base:BASE,
    tree:TREE,
    frozenManifest:MANIFEST,
    devRunId:DEV_RUN_ID,
    holdoutRunId:opening.runId,
    holdoutKeyPin:opening.keyPin,
    holdoutReceipt:finalRec.receipt,
    cacheSeal:finalRec.cacheSeal,
    fileCount:Object.keys(files).length,
    rootSha256:computeRootDigest(files),
    files,
  };
  const mBytes=Buffer.from(JSON.stringify(manifest,null,2)+"\n","utf8");
  privacy(mBytes);
  writeFileSync(join(bundleDir,"bundle-manifest.json"),mBytes,{flag:"wx",flush:true});
  return manifest;
}

export function verifyEvidenceBundle(bundleDir:string):BundleManifest{
  const mPath=join(bundleDir,"bundle-manifest.json");
  assert(existsSync(mPath),"BUNDLE_MANIFEST_MISSING");
  const raw=readFileSync(mPath);
  privacy(raw);
  const m=JSON.parse(raw.toString("utf8")) as BundleManifest;
  assert(m.version===1&&m.base===BASE&&m.tree===TREE&&m.frozenManifest===MANIFEST,"BUNDLE_HEADER_INVALID");
  assert(m.devRunId===DEV_RUN_ID&&/^[0-9a-f]{40}$/.test(m.protocolSha),"BUNDLE_IDS_INVALID");

  const diskFiles=walkFiles(bundleDir)
    .map(f=>relative(bundleDir,f).replaceAll("\\","/"))
    .filter(r=>r!=="bundle-manifest.json")
    .sort();
  const expectedKeys=Object.keys(m.files).sort();
  assert.deepEqual(diskFiles,expectedKeys,"BUNDLE_FILE_SET_MISMATCH");
  assert.equal(expectedKeys.length,m.fileCount,"BUNDLE_FILE_COUNT_MISMATCH");

  for(const rel of expectedKeys){
    const b=readFileSync(join(bundleDir,rel));
    privacy(b);
    assert.equal(sha256Hex(b),m.files[rel],"BUNDLE_HASH_MISMATCH:"+rel);
  }
  const cacheDir=join(bundleDir,HOLDOUT_CACHE_REL);
  const cacheLock=join(bundleDir,HOLDOUT_CACHE_LOCK_REL);
  assert(existsSync(cacheDir)&&existsSync(cacheLock),"HOLDOUT_CACHE_MISSING");
  const bundledCacheSeal=readFileSync(cacheLock,"utf8").trim();
  assert.equal(bundledCacheSeal,m.cacheSeal,"HOLDOUT_CACHE_SEAL_DRIFT");
  assert.equal(plannerCacheSeal(cacheDir),m.cacheSeal,"HOLDOUT_CACHE_CONTENT_DRIFT");

  assert.equal(computeRootDigest(m.files),m.rootSha256,"BUNDLE_ROOT_HASH_MISMATCH");
  assert.equal(readFileSync(join(bundleDir,"protocol-sha.txt"),"utf8").trim(),m.protocolSha);

  const opening=JSON.parse(readFileSync(join(bundleDir,"witness","opening.json"),"utf8")) as {
    runId:string;keyPin:string;commit:string;mode:string;
  };
  const finalRec=JSON.parse(readFileSync(join(bundleDir,"witness","final.json"),"utf8")) as {
    runId:string;receipt:string;cacheSeal:string;
  };
  assert(opening.runId===m.holdoutRunId&&opening.keyPin===m.holdoutKeyPin&&opening.commit===m.protocolSha&&opening.mode==="live");
  assert(finalRec.runId===m.holdoutRunId&&finalRec.receipt===m.holdoutReceipt&&finalRec.cacheSeal===m.cacheSeal);
  assert(/^[a-f0-9-]{36}$/.test(m.holdoutRunId));
  verifyEvidenceClosure(join(bundleDir,"evidence-pack/stress-3c/dev",DEV_RUN_ID),DEV_RECEIPT);
  verifyEvidenceClosure(join(bundleDir,"evidence-pack/stress-3c/holdout",m.holdoutRunId),m.holdoutReceipt);
  return m;
}

export function restoreEvidenceBundle(bundleDir:string,repoRoot:string):{
  protocolSha:string;
  witnessDir:string;
  devRunId:string;
  holdoutRunId:string;
  rootSha256:string;
}{
  const m=verifyEvidenceBundle(bundleDir);
  for(const rel of Object.keys(m.files).sort()){
    const isEvidence=rel.startsWith("evidence-pack/stress-3c/");
    const isHoldoutCache=rel===HOLDOUT_CACHE_LOCK_REL||rel.startsWith(HOLDOUT_CACHE_REL+"/");
    if(!isEvidence&&!isHoldoutCache)continue;
    const dst=join(repoRoot,rel);
    assert(!existsSync(dst),"RESTORE_TARGET_EXISTS:"+rel);
    copyExclusive(join(bundleDir,rel),dst);
  }
  mkdirSync(join(repoRoot,HOLDOUT_CACHE_REL),{recursive:true});
  return {
    protocolSha:m.protocolSha,
    witnessDir:join(resolve(bundleDir),"witness"),
    devRunId:m.devRunId,
    holdoutRunId:m.holdoutRunId,
    rootSha256:m.rootSha256,
  };
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [cmd,arg1,arg2]=process.argv.slice(2);
  if(cmd==="pack"){
    assert(arg1&&process.env.VB3C_WITNESS&&process.env.VB3C_PROTOCOL_SHA,"PACK_ARGS_REQUIRED");
    const res=packEvidenceBundle({
      repoRoot:resolve("."),
      witnessDir:resolve(process.env.VB3C_WITNESS),
      bundleDir:resolve(arg1),
      protocolSha:process.env.VB3C_PROTOCOL_SHA,
    });
    console.log(JSON.stringify({packed:true,fileCount:res.fileCount,rootSha256:res.rootSha256,holdoutRunId:res.holdoutRunId}));
  }else if(cmd==="verify"){
    assert(arg1,"BUNDLE_DIR_REQUIRED");
    const res=verifyEvidenceBundle(resolve(arg1));
    console.log(JSON.stringify({verified:true,fileCount:res.fileCount,rootSha256:res.rootSha256,protocolSha:res.protocolSha}));
  }else if(cmd==="restore"){
    assert(arg1,"BUNDLE_DIR_REQUIRED");
    const res=restoreEvidenceBundle(resolve(arg1),resolve(arg2??"."));
    console.log(JSON.stringify({restored:true,...res}));
  }else{
    throw new Error("USAGE: evidence-bundle.ts <pack|verify|restore> <bundleDir> [repoRoot]");
  }
}

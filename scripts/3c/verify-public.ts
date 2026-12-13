import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,lstatSync,readdirSync} from "node:fs";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {bytes,supplyFiles} from "./catalog.ts";

const defaultBase=fileURLToPath(new URL("../../fixtures/",import.meta.url));
const PIN="2551cef103cd147ce46492422d01d1cbb8540601c6e2455924c59891234a485c";
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const prefix="stress-3c/v1/",supply="supply-3c/v1/";

export function verifyPublicFreeze(base=defaultBase):number{
  const read=(p:string)=>{
    assert(p.split("/").every(k=>k&&k!=="."&&k!=="..")&&!/[\\:\0]/.test(p));
    let f=base;
    for(const k of p.split("/")){
      f=join(f,k);
      assert(!lstatSync(f).isSymbolicLink(),"FROZEN_SYMLINK");
    }
    return readFileSync(f);
  };
  const raw=read(prefix+"manifest.json");
  assert.equal(sha(raw),PIN,"MANIFEST_DRIFT");
  if(process.env.VB3C_MANIFEST_SHA256!==undefined)
    assert.equal(process.env.VB3C_MANIFEST_SHA256,PIN);
  const m=JSON.parse(raw.toString("utf8")) as {files:Record<string,string>};
  const allowed=[prefix+"dev.json",prefix+"protocol.json"];
  const publicSupply=Object.keys(m.files).filter(p=>p.startsWith(supply));
  assert.deepEqual([...publicSupply].sort(),Object.keys(supplyFiles).sort(),"MANIFEST_SUPPLY_KEYS");
  for(const [p,v]of Object.entries(supplyFiles))
    assert(read(p).equals(bytes(v)),"SUPPLY_DRIFT:"+p);
  function walk(p:string):string[]{
    assert(p.startsWith(supply));
    assert(!lstatSync(join(base,p)).isSymbolicLink());
    return readdirSync(join(base,p),{withFileTypes:true}).flatMap(e=>{
      assert(!e.isSymbolicLink(),"FROZEN_SYMLINK");
      if(e.isDirectory())return walk(p+e.name+"/");
      assert(e.isFile(),"SPECIAL_FILE");
      return [p+e.name];
    });
  }
  const devIdx=JSON.parse(read(supply+"devices/index.json").toString("utf8")) as {
    totalProbedDevices:number;okDeviceCount:number;failureCount:number;
    entries:Array<{lcsc:string;geometryHash:string}>
  };
  assert(devIdx.totalProbedDevices===96&&devIdx.okDeviceCount===96&&devIdx.failureCount===0&&devIdx.entries.length===96);
  const expectedSupplyFiles=[
    ...publicSupply,
    supply+"devices/index.json",
    ...devIdx.entries.map(e=>`${supply}devices/${e.lcsc}.json`),
  ];
  assert.deepEqual(walk(supply).sort(),expectedSupplyFiles.sort(),"SUPPLY_FILE_SET");
  assert.equal(expectedSupplyFiles.length,99);
  const deviceFiles=expectedSupplyFiles.filter(p=>p.startsWith(supply+"devices/")).sort();
  assert.equal(deviceFiles.length,97);
  assert.equal(new Set(deviceFiles).size,97);
  for(const e of devIdx.entries){
    const snap=JSON.parse(read(`${supply}devices/${e.lcsc}.json`).toString("utf8")) as {resolvedLcsc:string;geometryHash:string};
    assert(snap.resolvedLcsc===e.lcsc&&snap.geometryHash===e.geometryHash,"DEVICE_SNAPSHOT_DRIFT:"+e.lcsc);
  }
  const deviceRoot=sha(Buffer.from(JSON.stringify(deviceFiles.map(p=>[p,sha(read(p))]))));
  const devicePin=readFileSync(new URL("./devices-v1.sha256",import.meta.url),"utf8").trim();
  assert(/^[a-f0-9]{64}$/.test(devicePin));
  assert.equal(deviceRoot,devicePin,"PUBLIC_DEVICE_BYTES_DRIFT");
  for(const p of [...allowed,...publicSupply]){
    assert(/^[a-f0-9]{64}$/.test(m.files[p]!));
    assert.equal(sha(read(p)),m.files[p],"PUBLIC_DRIFT:"+p);
  }
  const rows=JSON.parse(read(allowed[0]!).toString("utf8")) as Array<{
    id:string;split:string;track:string;kind:string;truth:{faults?:string[]}
  }>;
  assert.equal(rows.length,60);
  assert.equal(new Set(rows.map(r=>r.id)).size,60);
  assert(rows.every(r=>r.split==="dev"));
  for(const track of ["B01","B02","B03"])
    assert.equal(rows.filter(r=>r.track===track).length,20);
  assert.equal(rows.filter(r=>r.kind==="clean").length,4);
  assert.equal(rows.reduce((n,r)=>n+(r.truth.faults?.length??0),0),26);
  return expectedSupplyFiles.length;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const count=verifyPublicFreeze();
  console.log(`PUBLIC_FREEZE_OK: 60 cases / 26 atoms / 4 controls / ${count} supply files`);
}

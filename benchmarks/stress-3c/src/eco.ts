import assert from "node:assert/strict";import {verifyStrictNativePcb,type NativePcbCheck} from "../../../packages/jlc-adapter/src/index.ts";import type {RailEditPolicy} from "../../../packages/circuit-synthesis/src/index.ts";import {Lab,type Live} from "./live.ts";import {observe,distance,type Board} from "./observe.ts";import {spec,snap,restoreRd,checkPlacement} from "./geometry.ts";import type {Change} from "./diagnose.ts";export function vbusPolicy(inject:boolean,width:number|undefined,minVbus:number):RailEditPolicy{assert(Number.isFinite(minVbus)&&minVbus>=5,"INVALID_VBUS_MIN");if(width!==undefined)assert(Number.isFinite(width)&&width>=5,"INVALID_VBUS_TARGET");if(inject&&width!==undefined)return{net:"VBUS",targetMil:width,minimumMil:width,forceWidthMil:width};return{net:"VBUS",targetMil:width===undefined?minVbus:Math.max(18,width,minVbus),minimumMil:minVbus}}export function buildEco(b:Board,changes:Change[],inject:boolean,limit=3000,minVbus=10){assert(changes.length,"EMPTY_ECO");const sku={...b.sku},nets={...b.nets},poses=structuredClone(b.poses),parts:Record<string,unknown>[]=[],renames:{ref:string;old:string;net:string}[]=[],changed=new Set<string>();let move=false,width:number|undefined;const rename=(ref:string,net:string)=>{const old=b.nets[ref];assert(old&&net&&old!==net&&!renames.some(x=>x.ref===ref),"INVALID_REWIRE");renames.push({ref,old,net});nets[ref]=net};for(const c of changes){const d=c.target;switch(c.kind){case "REMOVE":assert(inject&&["R1","R2"].includes(d)&&sku[d]);parts.push({d,remove:true});delete sku[d];delete poses[d];for(const k of Object.keys(nets))if(k.startsWith(d+"."))delete nets[k];break;case "ADD":{assert(!inject&&!sku[d]&&["R1","R2"].includes(d)&&c.lcsc&&c.net);const peer=d==="R1"?"R2":"R1",s=b.v.origins[peer]!;const origin={x:s.x,y:s.y+(d==="R1"?120:-120),rotation:0};assert(Object.values(b.v.origins).every(p=>Math.abs(p.x-origin.x)>=130||Math.abs(p.y-origin.y)>=85),"SCH_ADD_COLLISION");assert(b.v.sch.pins.every(p=>Math.abs(p.x-origin.x)>60||Math.abs(p.y-origin.y)>35),"SCH_ADD_PIN_COLLISION");poses[d]=restoreRd(b,d);sku[d]=c.lcsc;nets[d+".1"]=c.net;nets[d+".2"]="GND";parts.push({d,add:true,...spec(c.lcsc),origin,nets:{"1":c.net,"2":"GND"}});changed.add(d);break}
case "REPLACE":{assert(c.lcsc&&sku[d]&&sku[d]!==c.lcsc&&b.v.origins[d]);const old=Object.fromEntries(Object.entries(b.nets).filter(([k])=>k.startsWith(d+".")).map(([k,v])=>[k.slice(d.length+1),v]));const next=c.bindings??old;assert(Object.keys(next).length>0);if(d!=="U1")assert.deepEqual(next,old,"PASSIVE_NET_CHANGE");for(const k of Object.keys(old))delete nets[d+"."+k];for(const[k,v]of Object.entries(next))nets[d+"."+k]=v;sku[d]=c.lcsc;parts.push({d,...spec(c.lcsc),origin:b.v.origins[d],nets:next});changed.add(d);break}case "REWIRE":assert(c.net);rename(d,c.net);break;case "SWAP_NETS":assert(c.other);rename(d,b.nets[c.other]!);rename(c.other,b.nets[d]!);break;case "WIDTH_ALL":assert(d==="VBUS"&&c.width!==undefined&&Number.isFinite(c.width)&&c.width>=5);width=c.width;break;case "MOVE":assert(["C2","C5"].includes(d)&&poses[d]);move=true;changed.add(d);if(inject){assert(Number.isFinite(c.x)&&Number.isFinite(c.y));poses[d]={...poses[d]!,x:c.x!,y:c.y!}}break;default:throw new Error("UNSUPPORTED_EDIT:"+c.kind)}}
if(!inject)for(const c of changes)if(c.kind==="MOVE")poses[c.target]=snap(b,c.target,sku,poses,limit);checkPlacement(b,sku,poses,changed);const policies:RailEditPolicy[]=[vbusPolicy(inject,width,minVbus)];if(parts.length||renames.length||move)for(const net of ["3V3","GND"])policies.push({net,targetMil:10,minimumMil:10});return{sku,nets,poses,changed,request:{parts,renames,poses,move,policies,before:b.nets}}}
type LockedPose = Board["poses"][string];

function withinTwoUlps(a: number, b: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (a === b) return true;
  if (Math.sign(a) !== Math.sign(b)) return false;
  const view = new DataView(new ArrayBuffer(16));
  view.setFloat64(0, a);
  view.setFloat64(8, b);
  const delta = view.getBigUint64(0) - view.getBigUint64(8);
  return delta >= -2n && delta <= 2n;
}

export function assertLockedPose(
  d: string,
  actual: LockedPose | undefined,
  expected: LockedPose,
  writerReplace = false
): void {
  const msg = `LOCKED_POSE:${d}`;
  assert(actual, msg);
  assert(
    [actual.x, actual.y, actual.rotation, expected.x, expected.y, expected.rotation].every(
      Number.isFinite
    ),
    msg
  );
  assert.equal(actual.layer, expected.layer, msg);

  if (!writerReplace) {
    assert.deepEqual(actual, expected, msg);
    return;
  }

  const turn = Math.abs(actual.rotation - expected.rotation);
  assert(turn === 0 || Math.abs(turn - 360) <= 4 * 360 * Number.EPSILON, msg);
  assert(withinTwoUlps(actual.x, expected.x), msg);
  assert(withinTwoUlps(actual.y, expected.y), msg);
}

export async function surgery(lab:Lab,file:string,b:Board,changes:Change[],inject=false,limit=3000,minVbus=10){const expected=buildEco(b,changes,inject,limit,minVbus);await lab.use(file,true,async sid=>{const fresh=observe(await lab.call<Live>(sid,"scan"));assert.deepEqual(fresh.sku,b.sku,"STALE_SKU");assert.deepEqual(fresh.nets,b.nets,"STALE_NET");assert.deepEqual(fresh.poses,b.poses,"STALE_POSE");const native=await lab.call<NativePcbCheck>(sid,"apply",expected.request);assert(verifyStrictNativePcb(native));const post=observe(await lab.call<Live>(sid,"scan"));assert.deepEqual(post.sku,expected.sku,"ECO_SKU");assert.deepEqual(post.nets,expected.nets,"ECO_NET");for(const[d,p]of Object.entries(expected.poses)){const q=post.poses[d]!;if(expected.changed.has(d)&&!b.poses[d]||changes.some(c=>c.kind==="MOVE"&&c.target===d)){assert(q&&Math.abs(q.x-p.x)<=0.001&&Math.abs(q.y-p.y)<=0.001&&q.layer===p.layer&&Math.abs(((q.rotation-p.rotation)%360+540)%360-180)<0.001,"ECO_POSE:"+d)}else{const replaced=changes.some(c=>c.kind==="REPLACE"&&c.target===d);assertLockedPose(d,q,p,replaced)}}for(const p of b.v.pcb.parts)if(!expected.changed.has(p.designator)&&post.poses[p.designator])assert.equal(post.v.pcb.parts.find(x=>x.designator===p.designator)?.id,p.id,"UNTOUCHED_ID");if(!inject)assert.equal(post.v.schDrc.length,0,"OUTPUT_SCH_WARNING");for(const c of changes)if(c.kind==="MOVE"&&!inject)assert(distance(post,c.target==="C2"?"U2.4":"U4.3",c.target+".1")<=Math.min(2.2,limit/1000),"E06_PERSIST");for(const p of expected.request.policies){const ls=post.v.pcb.lines.filter(l=>l.net===p.net);assert(ls.length>0&&ls.every(l=>Number.isFinite(l.width)&&l.width+0.0001>=p.minimumMil&&(p.forceWidthMil===undefined||Math.abs(l.width-p.forceWidthMil)<=0.0001)),"WIDTH_FAILED:"+p.net)}return true});return expected}

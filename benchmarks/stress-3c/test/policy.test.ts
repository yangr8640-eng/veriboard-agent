import test from "node:test";
import assert from "node:assert/strict";
import {limits,policy3C,hardenPlan} from "../src/policy.ts";
import {loadPlannerCatalogContext,selectCandidatesForPlan,
  extractRequirementLocks,type BoardPlan} from "../../../packages/planner/src/index.ts";
import type {CompiledSynthesisPlan} from "../../../packages/circuit-synthesis/src/index.ts";
import {frozenRows} from "../../../packages/independent-oracle/src/index.ts";

test("all public feasible prompts yield exact physical limits",()=>{
  const rows=frozenRows("dev").filter(r=>r.track==="B01"&&r.kind==="feasible");
  assert.equal(rows.length,16);
  for(const r of rows){
    const q=limits(r.input.prompt!);
    assert.equal(q.led,r.truth.requirements!.leds,r.id);
    assert.equal(Math.round(q.distanceMm*1000),r.truth.requirements!.maxPadDistanceUm,r.id);
  }
  assert.equal(limits("专用去耦 <= 2.2mm").distanceMm,2.2);
  assert.equal(limits("电源焊盘≤2200um").distanceMm,2.2);
  assert.equal(limits("无MCU，0个指示灯").led,0);
});

test("excluded candidate cannot win even with preferred MPN",async()=>{
  const {admitted}=await loadPlannerCatalogContext();
  const p={
    family:"standalone",board:{ambientC:25},
    input:{minV:4.9,nominalV:5,maxV:5},
    blocks:[{id:"reg",kind:"ldo",ports:{vin:"VBUS",vout:"3V3",gnd:"GND"},
      params:{continuousCurrentMa:50,peakCurrentMa:100},
      preferredMpns:["ME6211C33M5G-N"],reqIds:["REQ"]}]
  } as unknown as BoardPlan;
  const locks=extractRequirementLocks("50×36mm，USB-C 5V供电",admitted);
  const old=selectCandidatesForPlan(p,admitted,locks);
  assert(old.ok);
  assert.equal(old.selectedLcscByBlockId.reg,"C82942");
  const now=selectCandidatesForPlan(p,admitted,locks,policy3C.excludedLcscIds);
  assert(now.ok);
  assert.notEqual(now.selectedLcscByBlockId.reg,"C82942");
  assert(now.excludedCandidates.some(x=>x.lcsc==="C82942"));
  const none=selectCandidatesForPlan(p,admitted,locks,["C82942","C2891839","C5446","C6186"]);
  assert.equal(none.ok,false);
});

test("rail floors preserve higher IPC bounds and tighten E06",()=>{
  const p={
    requiredPowerWidthsMil:{VIN:14,"3V3":5},
    routeClasses:[{name:"PWR_VIN",nets:["VIN"],width:18,neck:8,priority:25}],
    netBindings:[{netName:"VIN"},{netName:"3V3"},{netName:"GND"}],
    decouplingSnaps:[{maxE06Mm:2.4}]
  } as unknown as CompiledSynthesisPlan;
  const q=hardenPlan(p,"供电脚到电容电源焊盘不超过2.2mm");
  assert.deepEqual(q.requiredPowerWidthsMil,{VIN:14,"3V3":10,GND:14});
  assert.equal(q.decouplingSnaps[0]!.maxE06Mm,2.15);
  assert(q.routeClasses.every(c=>c.neck>=10&&c.width>=c.neck));
  assert(q.routeClasses.some(c=>c.nets.includes("GND")));
  assert.equal(q.strictRailEdit,true);
  q.netBindings=q.netBindings.filter(x=>x.netName!=="GND");
  assert.throws(()=>hardenPlan(q,"去耦≤2.2mm"),/MISSING_GROUND/);
});

test("LED overvoltage, missing return and private-net aliases fail",()=>{
  const validator=policy3C.extraPlanValidator!;
  const p={
    family:"standalone",board:{layers:2},blocks:[
      {kind:"led",id:"a",ports:{drive:"VBUS",anode:"A",gnd:"GND"},params:{}},
      {kind:"led",id:"b",ports:{drive:"3V3",anode:"A",gnd:"GND"},params:{}}
    ]
  } as unknown as BoardPlan;
  const l={userText:"无MCU，无传感器，2个指示灯",requiredMpns:[]} as never;
  const errors=validator(p,l,{components:[]} as never);
  assert(errors.some(x=>x.includes("LED drive")));
  assert(errors.some(x=>x.includes("private anode")));
  assert(errors.some(x=>x.includes("aliased")));
});

test("mandatory ME6211 cannot silently fall back",()=>{
  const errors=policy3C.extraPlanValidator!(
    {family:"standalone",board:{layers:2},blocks:[]} as never,
    {userText:"唯一指定ME6211，独立USB转TTL",requiredMpns:[]} as never,
    {components:[]} as never
  );
  assert(errors.some(x=>x.includes("Mandatory ME6211")));
});

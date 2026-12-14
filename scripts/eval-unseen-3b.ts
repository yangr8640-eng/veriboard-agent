import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  isUnconfirmedLifecycleError,
  SynthesisConvergenceError,
  synthesizeBoardFromContract,
  type VariantAttemptRecord,
} from "../packages/circuit-synthesis/src/index.ts";
import { exportManufacturingAndScreenshots } from "../packages/eco-engine/src/index.ts";
import { verifySynthesizedContractAgainstRequirements } from "../packages/intent-compiler/src/index.ts";
import {
  LcedaCliAdapter,
  validateEprj3StreamStrict,
  verifyStrictNativePcb,
  type NativePcbCheck,
  type StreamFormatValidationResult,
} from "../packages/jlc-adapter/src/index.ts";
import { planBoard } from "../apps/runtime/planner.ts";
import {
  auditRawSynthesisReadback,
  bindRequiredContractToObserved,
  extractLiveProjectContract,
  inspectOfflineEprj3Folder,
} from "../packages/project-reader/src/index.ts";
import { createDefaultVemreEngine } from "../packages/vemre/src/index.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { invokeDefaultProvider, findPrivacyViolation, type LlmMode } from "../apps/runtime/llm-gateway.ts";
import { selectCandidatesForPlan, type PlannerOutcome } from "../apps/runtime/planner.ts";
import { loadAdmittedCatalog } from "../packages/device-resolver/src/index.ts";
import { evaluateRegulatorThermal, evaluateRegulatorVoltageWindow, findRegulatorOutputRailNet } from "../packages/intent-compiler/src/index.ts";
import { deriveOwnership, centerFromAnchor, extractFootprintEnvelopeMm, HEAT_KEEPOUT_MM } from "../packages/placement/src/index.ts";
import { parseProtel2PinNets, type RawLiveExtraction } from "../packages/project-reader/src/index.ts";
import type { ComponentContract } from "../packages/contract-ir/src/index.ts";

void writeFile;
export type _UnusedVariantAttemptRecord = VariantAttemptRecord;

type F = Extract<PlannerOutcome,{status:"FEASIBLE"}>;
type R = Extract<PlannerOutcome,{status:"REJECTED"}>;
type Case = {id:string;family:"A"|"B"|"C";text:string;expected:"FEASIBLE"|"REJECTED";rejectionCode:string|null};
const SHA="ea2b30525c9629e7c9af8a6cccffe7b2251d00e1003365d6fa308a42baf61b6c";
const bytes=readFileSync(join(REPO_ROOT,"fixtures/unseen-3b/requirements.json"));
assert.equal(createHash("sha256").update(bytes).digest("hex"),SHA,"FROZEN_REQUIREMENTS_SHA256_MISMATCH");
const frozen=JSON.parse(bytes.toString("utf8")) as {schemaVersion:number;requirements:Case[]};
const all=frozen.requirements;
assert.equal(frozen.schemaVersion,1); assert.equal(all.length,16);
assert.deepEqual(all.map(c=>c.id),Array.from({length:16},(_,i)=>`N${String(i+1).padStart(2,"0")}`));
assert.equal(all.filter(c=>c.expected==="FEASIBLE").length,13);
const IS_MAIN_CLI = Boolean(process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url));
const args=IS_MAIN_CLI?process.argv.slice(2):["--llm=off"];
assert.ok(args.every(a=>/^--llm=(live|replay|off)$/.test(a)||/^--only=N\d{2}(,N\d{2})*$/.test(a)),"INVALID_ARGUMENT");
assert.equal(args.filter(a=>a.startsWith("--llm=")).length,1);
assert.ok(args.filter(a=>a.startsWith("--only=")).length<=1);
const mode=args.find(a=>a.startsWith("--llm="))!.slice(6) as LlmMode;
const only=args.find(a=>a.startsWith("--only="))?.slice(7).split(",");
if(only) assert.ok(new Set(only).size===only.length&&only.every(id=>all.some(c=>c.id===id)),"INVALID_ONLY_IDS");
const selected=all.filter(c=>!only||only.includes(c.id));
const HISTORICAL_LIVE_RUN_ID="5b715fb3-6bd7-4007-b230-1b42843dcb5d";
const runId=randomUUID(), base=resolve(REPO_ROOT,"evidence-pack","unseen-3b");
const root=only
  ? join(base,"diagnostics",runId)
  : mode==="live"&&existsSync(join(base,"summary-live.json"))
    ? join(base,"runs",runId)
    : base;
const outDir=join(root,mode), summaryPath=join(root,`summary-${mode}.json`);
if(IS_MAIN_CLI){
  mkdirSync(root,{recursive:true});
  const archive=join(root,"history",runId);
  for(const path of [outDir,summaryPath,join(root,"unseen-3b-report.md")]){
    if(existsSync(path)){mkdirSync(archive,{recursive:true});renameSync(path,join(archive,path.split(/[\\/]/).at(-1)!));}
  }
  mkdirSync(outDir,{recursive:true});
}
function clean(s:string){return findPrivacyViolation(s)?"[REDACTED_LOCAL_DIAGNOSTIC]":s;}
function put(path:string,value:unknown){
  const tmp=`${path}.${randomUUID()}.tmp`;
  writeFileSync(tmp,JSON.stringify(value,(_k,v)=>typeof v==="string"?clean(v):v,2)+"\n","utf8");
  renameSync(tmp,path);
}
function dimensions(c:Case){
  const m=/(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*mm/.exec(c.text);
  assert.ok(m,`${c.id}: frozen dimensions unavailable`);
  return {w:Number(m[1]),h:Number(m[2])};
}
function projects(){
  const dir=process.env.LCEDA_PROJECTS_ROOT||join(homedir(),"Documents","LCEDA-Pro","projects");
  assert.ok(existsSync(dir),"PROJECT_ROOT_UNAVAILABLE");
  return new Set(readdirSync(dir,{recursive:true,encoding:"utf8"}).filter(x=>/\.eprj3$/i.test(x)));
}
function lifecycle(err:unknown):boolean{
  const seen=new Set<unknown>();
  while(err instanceof Error&&!seen.has(err)){
    seen.add(err);
    if(isUnconfirmedLifecycleError(err.message)||/SESSION_CLOSE_UNCONFIRMED|UNSAFE_SESSION_ORIGIN|AUTO_ROUTE_NO_JOB_ID|AUTO_ROUTE_CANCEL_UNCONFIRMED|lceda-pro CLI timed out/i.test(err.message))return true;
    err=err.cause;
  }
  return false;
}
const norm=(s:string)=>s.toUpperCase().replace(/[^A-Z0-9]/g,"");
const {admitted}=await loadAdmittedCatalog();
const vemre=createDefaultVemreEngine();
function checkPreflight(p:F){
  const pf=p.preflight;
  assert.equal(pf.passed,true);
  assert.equal(pf.gates.length,11);
  assert.deepEqual(pf.gates.map(g=>g.gateId.slice(0,3)).sort(),Array.from({length:11},(_,i)=>`G${String(i+1).padStart(2,"0")}`));
  assert.ok(pf.gates.every(g=>g.verdict==="PASS"||g.verdict==="WARN"));
  assert.ok(!pf.simulatedVemreViolations.some(v=>v.severity==="P0"||v.severity==="P1"));
  for(const c of p.contract.components)for(const pin of c.pins){
    assert.ok(pin.pinNumber&&pin.padNumber);
    assert.ok(pin.electricalType==="nc"?!pin.connectedNet.required?.trim():Boolean(pin.connectedNet.required?.trim()),`UNBOUND_PIN ${c.designator}.${pin.pinNumber}`);
  }
  const own=deriveOwnership(p.contract,{bindings:p.bindings,designatorByComponentId:p.designatorMap});
  assert.equal(own.unpairedPowerPins.length,0);
  assert.equal(new Set(own.decouplingPairs.map(x=>x.cap)).size,own.decouplingPairs.length);
  return own;
}
function rejectEvidence(c:Case,p:R){
  const v=p.rejection.violations.find(x=>x.code===c.rejectionCode);
  assert.ok(v,"EXPECTED_REJECTION_CODE_MISSING");
  assert.ok(v.formula.trim()&&v.suggestions.some(x=>x.trim().length>0));
  const number=(x:string|number)=>{
    const m=String(x).trim().match(/^(?:<=|>=|≤|≥)?\s*(-?\d+(?:\.\d+)?)\s*(?:°C\/W|V|mm|mA)?$/);
    assert.ok(m,`NON_NUMERICAL_EVIDENCE ${x}`);return Number(m[1]);
  };
  const actual=number(v.actual), limit=number(v.limit);
  assert.ok(Number.isFinite(actual)&&Number.isFinite(limit)&&actual>limit);
  if(c.id==="N14"){
    const loss=(12-3.3)*.8, theta=(120-50)/loss;
    assert.ok(Math.abs(limit-theta)<=.0051&&/6\.96\s*W/i.test(v.formula));
    assert.equal(p.locks.continuousCurrentMa?.value,800);assert.equal(p.locks.ambientTempC?.value,50);
    assert.equal(p.locks.maxJunctionTempC?.value,120);assert.equal(p.locks.inputVoltage?.nominalV,12);
    assert.ok(p.locks.forbiddenFeatures.some(x=>x.feature==="buck"));
    const pool=[...admitted.values()].filter(e=>e.candidate.regulatorSpec?.topology==="LDO"&&e.candidate.packages.some(s=>norm(s).startsWith("SOT23")));
    assert.ok(pool.length>0);
    const specs=pool.map(e=>e.candidate.regulatorSpec!);
    assert.ok(specs.every(s=>typeof s.thetaJaCPerW==="number"&&s.thetaJaCPerW>theta));
    assert.ok(Math.abs(actual-Math.min(...specs.map(s=>s.thetaJaCPerW!)))<1e-6);
    const reasons=p.rejection.excludedCandidates.map(e=>e.reason).join(";");
    assert.ok(/I(?:_req)?=800mA\s*>/.test(reasons)&&/Vin_max=.*?V\s*>/.test(reasons),"CURRENT_OR_VIN_DISCLOSURE_MISSING");
    return {actual,limit,lossW:loss,requiredThetaJa:theta,candidates:pool.map(e=>e.lcsc)};
  }
  if(c.id==="N15"){
    const sensor=[...admitted.values()].find(e=>norm(e.candidate.mpn).startsWith("SHT40"));
    assert.ok(sensor?.candidate.selectors.some(s=>s.electrical==="power_in"&&s.voltageDomainV?.maxTolerance===3.6));
    assert.equal(actual,5);assert.equal(limit,3.6);
    assert.ok(p.locks.directConnections.some(d=>norm(d.targetMpnOrRole).startsWith("SHT40")&&d.voltageV===5));
    assert.ok(p.locks.forbiddenFeatures.some(f=>f.feature==="regulator"));
    return {actual,limit,overvoltageV:actual-limit};
  }
  assert.equal(c.id,"N16");
  const h=p.locks.headerConstraints;
  assert.ok(h&&h.pinCount===4&&h.pitchMm===2.54&&h.noRotate);
  assert.equal(p.locks.edgeClearanceMm?.value,1);
  assert.equal(dimensions(c).w,8);assert.equal(dimensions(c).h,8);
  assert.ok(Math.abs(actual-(3*2.54+2))<1e-6);assert.equal(limit,8);
  return {actual,limit,deficitMm:actual-limit};
}
export function evaluateStrictFeasiblePass(opts: {
  formatValidatePassed: boolean;
  converged: boolean;
  nativePassed: boolean;
  schDrcCount: number;
  componentSetPassed: boolean;
  netBindingsPassed: boolean;
  e06Passed: boolean;
  powerWidthPassed: boolean;
  boardDimensionExact: boolean;
  p0p1Count: number;
  e09Count: number;
  boardWithinEnvelope: boolean;
  coveragePct: number;
}): boolean {
  return (
    opts.formatValidatePassed &&
    opts.converged &&
    opts.nativePassed &&
    opts.schDrcCount === 0 &&
    opts.componentSetPassed &&
    opts.netBindingsPassed &&
    opts.e06Passed &&
    opts.powerWidthPassed &&
    opts.boardDimensionExact &&
    opts.p0p1Count === 0 &&
    opts.e09Count === 0 &&
    opts.boardWithinEnvelope &&
    opts.coveragePct === 100
  );
}
export function semantic(c:Case,p:F,raw:RawLiveExtraction){
  const d=p.contract, id=c.id;
  const roles=(r:ComponentContract["role"])=>d.components.filter(x=>x.role===r);
  const one=(r:ComponentContract["role"])=>{const a=roles(r);assert.equal(a.length,1,`ROLE_COUNT ${r}`);return a[0]!;};
  const sch=(x:ComponentContract)=>{const a=raw.schComponents.filter(s=>s.designator===x.designator);assert.equal(a.length,1);return a[0]!;};
  const pcb=(x:ComponentContract)=>{const a=raw.pcbComponents.filter(s=>s.designator===x.designator);assert.equal(a.length,1);return a[0]!;};
  const mpn=(x:ComponentContract)=>norm(sch(x).mpn);
  const protel=parseProtel2PinNets(raw.protelNetlistText);
  function net(x:ComponentContract,pin:string){
    const q=x.pins.find(y=>y.pinNumber===pin);assert.ok(q,`PIN_MISSING ${x.designator}.${pin}`);
    const pins=sch(x).pins.filter(y=>y.pinNumber===pin), pads=pcb(x).pads.filter(y=>y.padNumber===q.padNumber);
    assert.ok(pins.length&&pads.length);
    const n=q.connectedNet.required?.trim()??"", exported=protel.get(`${x.designator}.${pin}`)?.trim()??"";
    if(q.electricalType==="nc"){
      assert.ok(!n&&!exported&&pins.every(y=>y.noConnected===true&&!y.net.trim())&&pads.every(y=>!y.net.trim()),"NC_NOT_PROVEN");
    }else{
      assert.ok(n&&pads.every(y=>y.net.trim()===n)&&pins.every(y=>!y.net.trim()||y.net.trim()===n)&&(!exported||exported===n)&&(exported===n||pins.some(y=>y.net.trim()===n)),`RAW_NET ${x.designator}.${pin}`);
    }
    return n;
  }
  const nets=(x:ComponentContract)=>x.pins.map(q=>net(x,q.pinNumber));
  const has=(x:ComponentContract,n:string)=>Boolean(n)&&nets(x).includes(n);
  const rail=(n:string)=>{const r=d.powerRails.find(v=>v.netName===n);assert.ok(r,`RAIL_MISSING ${n}`);return r;};
  const iface=(protocol:typeof d.interfaces[number]["protocol"])=>{const a=d.interfaces.filter(i=>i.protocol===protocol);assert.equal(a.length,1,`INTERFACE ${protocol}`);return a[0]!;};
  const block=(kind:F["plan"]["blocks"][number]["kind"])=>p.plan.blocks.filter(b=>b.kind===kind);
  const primary=(kind:F["plan"]["blocks"][number]["kind"])=>{const a=block(kind);assert.equal(a.length,1,kind);const x=d.components.find(z=>z.designator===p.designatorMap[`${a[0]!.id}.primary`]);assert.ok(x);return x;};
  function requirePort(x:ComponentContract,port:string,expected:string){
    const entry=admitted.get(x.lcscPartNumber.required as `C${number}`);
    assert.ok(entry&&expected.trim(),"PORT_IDENTITY_MISSING");
    const pins=entry.verification.boundPins.filter(
      b=>(entry.candidate.portMap?.[b.logical]??b.logical)===port
    );
    assert.ok(pins.length>0,`PORT_UNBOUND ${x.designator}.${port}`);
    for(const b of pins){
      assert.equal(net(x,b.pinNumber),expected,
        `PORT_POLARITY ${x.designator}.${port}.${b.pinNumber}`);
    }
  }
  const data:Record<string,unknown>={};
  assert.equal(p.plan.family,({A:"usb_sensor",B:"industrial",C:"standalone"})[c.family]);
  for(const x of d.components){
    assert.equal(sch(x).lcsc.trim().toUpperCase(),x.lcscPartNumber.required);
    assert.ok(sch(x).mpn.trim(),`MPN_MISSING ${x.designator}`);
    if (x.role === "capacitor") {
      const spec = x.capacitorSpec;
      const entry = admitted.get(
        x.lcscPartNumber.required as `C${number}`
      );
      assert.ok(spec && entry?.candidate.capacitorSpec);
      assert.equal(entry.verification.state, "verified");
      assert.equal(entry.verification.deviceUuid, x.deviceUuid);
      assert.equal(norm(sch(x).mpn), norm(entry.candidate.mpn));

      const catalogSpec = entry.candidate.capacitorSpec;
      assert.equal(spec.nominalUf, catalogSpec.nominalUf);
      assert.equal(spec.ratedVoltageV, catalogSpec.ratedVoltageV);
      assert.equal(spec.dielectric, catalogSpec.dielectric);

      const nominal = spec.nominalUf < 1
        ? `${spec.nominalUf * 1000}nF`
        : `${spec.nominalUf}uF`;

      assert.ok(
        sch(x).value === nominal ||
        sch(x).value === x.valueText.required,
        `CAP_VALUE_MISMATCH ${x.designator}: ${sch(x).value}`
      );
    }
    nets(x);
  }
  const regulators=[...roles("ldo"),...roles("dcdc")];
  assert.ok(regulators.length>0);
  const stages=regulators.map(x=>{
    const spec=x.regulatorSpec;assert.ok(spec&&spec.thetaJaCPerW&&spec.thetaJaCPerW>0);
    if(spec.topology==="BUCK")assert.ok(spec.efficiencyMinPct&&spec.efficiencyMinPct>0&&spec.efficiencyMinPct<=100);
    const input=x.pins.find(q=>q.electricalType==="power_in");assert.ok(input);
    const inRail=rail(net(x,input.pinNumber)), outName=findRegulatorOutputRailNet(x,d);assert.ok(outName);
    const outRail=rail(outName);assert.equal(outRail.nominalVoltageV,spec.voutV);
    const voltage=evaluateRegulatorVoltageWindow(x,inRail);assert.ok(voltage.passed);
    const thermal=evaluateRegulatorThermal(x,inRail,outRail,p.plan.board.ambientC);
    assert.ok(thermal?.passed&&Number.isFinite(thermal.junctionTempC)&&thermal.continuousCurrentMa>0);
    if(x.role==="dcdc"){
      const sw=x.pins.filter(q=>q.electricalType==="power_out").map(q=>net(x,q.pinNumber));
      assert.ok(roles("inductor").some(i=>has(i,outName)&&sw.some(n=>n!==outName&&has(i,n))),"BUCK_LC_PATH_MISSING");
    }
    return {designator:x.designator,topology:spec.topology,input:inRail.netName,output:outName,vin:inRail.nominalVoltageV,vout:outRail.nominalVoltageV,thermal,voltage};
  });
  data.stages=stages;
  const buck=stages.find(s=>s.topology==="BUCK"),ldo=stages.find(s=>s.topology==="LDO");
  if(c.family==="B"){
    assert.equal(roles("dcdc").length,1);assert.ok(buck&&buck.vin===12);
    const dc=primary("dc_input");assert.ok(has(dc,buck.input)&&has(dc,"GND"));
    assert.equal(p.plan.input.nominalV,12);
    if(id==="N06"){assert.equal(p.plan.input.minV,10.8);assert.equal(p.plan.input.maxV,13.2);assert.equal(rail(buck.input).tolerancePct,10);}
    if(id==="N06"||id==="N09"){assert.equal(stages.length,1);assert.equal(buck.vout,3.3);}
    if(id==="N07"){assert.ok(ldo&&stages.length===2&&buck.vout===5&&ldo.input===buck.output&&ldo.vout===3.3);}
    if(id==="N08"){
      assert.equal(p.plan.board.ambientC,55);assert.equal(d.boardConstraints.ambientTempC,55);
      const center=(x:ComponentContract)=>{
        const pc=pcb(x), entry=admitted.get(x.lcscPartNumber.required as `C${number}`);assert.ok(entry);
        const env=extractFootprintEnvelopeMm(entry.footprintGeometry);assert.ok(!env.isFallback);
        assert.ok([pc.x,pc.y,pc.rotation].every(Number.isFinite)&&pc.rotation%90===0&&pc.layer===1);
        return centerFromAnchor({x:pc.x*.0254,y:pc.y*.0254},env.bboxCenterOffsetMm,pc.rotation);
      };
      const s=center(one("sensor"));
      data.thermalDistancesMm=regulators.map(x=>{const h=center(x),mm=Math.hypot(s.x-h.x,s.y-h.y);assert.ok(mm>=HEAT_KEEPOUT_MM,`THERMAL_KEEPOUT ${mm}`);return {designator:x.designator,mm};});
    }
  }else{
    assert.ok(ldo&&ldo.vin===5&&ldo.vout===3.3&&stages.length===1);
    const usb=one("usb_c_receptacle");assert.ok(has(usb,ldo.input));
    assert.equal(p.plan.input.nominalV,5);
  }
  const v33=d.powerRails.filter(r=>r.nominalVoltageV===3.3);assert.equal(v33.length,1);
  const vref=v33[0]!.netName;
  if(c.family!=="C"){
    const mcu=one("mcu"),sensor=one("sensor");
    assert.ok(mpn(mcu).startsWith("STM32G030")&&has(mcu,vref)&&has(sensor,vref));
    const sensorType=["N02","N04","N07","N09"].includes(id)?"AHT20":"SHT40";
    assert.ok(mpn(sensor).startsWith(sensorType),`SENSOR_TYPE ${sensorType}`);
    const bus=iface("I2C"), hz=Number(bus.parameters.speedHz), cap=Number(bus.parameters.estimatedBusCapPf);
    assert.ok([100000,400000].includes(hz)&&Number.isFinite(cap)&&cap>=20&&cap<=400);
    if(id==="N03")assert.equal(hz,100000);
    if(id==="N04")assert.equal(hz,400000);
    assert.notEqual(bus.nets.scl,bus.nets.sda);
    requirePort(mcu,"i2c_scl",bus.nets.scl!);
    requirePort(mcu,"i2c_sda",bus.nets.sda!);
    requirePort(sensor,"scl",bus.nets.scl!);
    requirePort(sensor,"sda",bus.nets.sda!);
    const rMin=(3.3-.4)/.003,rMax=(hz===100000?1000:300)*1e-9/(.8473*cap*1e-12);
    data.i2c={hz,capPf:cap,rMin,rMax,source:"design_parameters_and_verified_netlist",pullups:[bus.nets.scl!,bus.nets.sda!].map(n=>{
      assert.ok(has(mcu,n)&&has(sensor,n));
      const pu=roles("resistor").filter(x=>has(x,n)&&nets(x).some(z=>d.powerRails.some(r=>r.netName===z)));
      assert.equal(pu.length,1);assert.ok(has(pu[0]!,vref));
      const ohms=pu[0]!.resistorSpec?.resistanceOhms;assert.ok(ohms&&ohms>=rMin&&ohms<=rMax);
      return {net:n,ohms};
    })};
    if(id==="N01")data.sampling={requestedHz:1,firmwareTimingMeasured:false};
  }else{
    assert.equal(roles("mcu").length+roles("sensor").length,0);
    assert.equal(block("mcu_min").length+block("i2c_sensor").length+block("swd").length,0);
  }
  if(["N01","N03","N06","N08"].includes(id)){
    const h=primary("swd"),m=one("mcu"),s=iface("SWD");
    assert.equal(net(h,"1"),vref);assert.equal(net(h,"4"),"GND");
    assert.equal(net(h,"2"),net(m,"18"));assert.equal(net(h,"3"),net(m,"19"));
    assert.equal(net(h,"2"),s.nets.swdio);assert.equal(net(h,"3"),s.nets.swclk);assert.notEqual(net(h,"2"),net(h,"3"));
  }
  if(["N02","N09"].includes(id)){
    assert.equal(block("swd").length,0);assert.ok(!d.interfaces.some(i=>i.protocol==="SWD"));
    assert.equal(roles("header").length,id==="N09"?1:0);
  }
  const bridgeType=({N03:"CH340C",N04:"CH340N",N10:"CH340N",N11:"CH340C",N12:"CH340N",N13:"CH340C"} as Record<string,string>)[id];
  if(bridgeType){
    const bridge=one("usb_uart_bridge"),usb=one("usb_c_receptacle"),u=iface("USB2_FS"),uart=iface("UART");
    assert.ok(mpn(bridge).startsWith(bridgeType)&&has(bridge,vref));
    assert.equal(uart.parameters.ioVoltageV,3.3);
    assert.ok(u.nets.dp&&u.nets.dm&&u.nets.dp!==u.nets.dm);
    for(const n of [u.nets.dp,u.nets.dm]){
      assert.ok(has(usb,n)&&has(bridge,n)&&roles("esd_diode").some(x=>has(x,n)&&has(x,"GND")),"USB_ESD_PATH_MISSING");
    }
    const tx=uart.nets.bridgeTxMcuRx!,rx=uart.nets.mcuTxBridgeRx!;
    requirePort(usb,"dp",u.nets.dp!);
    requirePort(usb,"dn",u.nets.dm!);
    requirePort(bridge,"usb_dp",u.nets.dp!);
    requirePort(bridge,"usb_dm",u.nets.dm!);
    requirePort(bridge,"txd",tx);
    requirePort(bridge,"rxd",rx);
    requirePort(bridge,"vcc",vref);
    requirePort(bridge,"v3",vref);
    assert.ok(tx&&rx&&tx!==rx&&has(bridge,tx)&&has(bridge,rx));
    if(c.family==="C"){
      const h=primary("uart_header");assert.equal(roles("header").length,1);
      assert.ok(has(h,tx)&&has(h,rx)&&has(h,"GND"));
      if(id==="N11"||id==="N13")assert.ok(has(h,vref)&&new Set(nets(h)).size===4);
      if(id==="N12"){
        assert.equal(h.pins.find(q=>q.pinNumber==="4")?.electricalType,"nc");
        assert.equal(net(h,"4"),"");assert.ok(!has(h,vref));
        data.headerPin4={designator:h.designator,explicitNc:true,schNoConnected:true,protelNet:null,pcbNet:null};
      }
    }else{
      const m=one("mcu");assert.equal(net(m,"10"),tx);assert.equal(net(m,"9"),rx);
    }
  }else if(["N01","N02","N05","N09"].includes(id)){
    assert.equal(roles("usb_uart_bridge").length+block("usb_uart").length,0);
    assert.ok(!d.interfaces.some(i=>i.protocol==="USB2_FS"||i.protocol==="UART"));
    for(const u of roles("usb_c_receptacle"))for(const pin of ["A6","B6","A7","B7"]){
      const s=sch(u).pins.filter(q=>q.pinNumber===pin),a=pcb(u).pads.filter(q=>q.padNumber===pin);
      assert.ok(s.length&&a.length&&s.every(q=>!q.net.trim()&&q.noConnected===true)&&a.every(q=>!q.net.trim())&&!protel.has(`${u.designator}.${pin}`),"USB_DATA_RESIDUAL");
    }
  }
  if(["N01","N04","N09","N10","N13"].includes(id))assert.equal(roles("led").length+block("led").length,0);
  if(["N02","N07","N08","N11","N12"].includes(id)){
    const led=one("led"),b=block("led");assert.equal(b.length,1);
    if(id==="N02"||id==="N07")assert.ok(mpn(led).startsWith(norm("19-217/GHC-YR1S2/3T")),"GREEN_LED_PART_REQUIRED");
    const anode=nets(led).find(n=>n!=="GND");assert.ok(anode&&has(led,"GND"));
    const resistors=roles("resistor").filter(x=>has(x,anode));assert.equal(resistors.length,1);
    const r=resistors[0]!,drive=nets(r).find(n=>n!==anode),ohms=r.resistorSpec?.resistanceOhms;
    assert.ok(drive&&ohms&&ohms>0);
    if(id==="N11"||id==="N12")assert.ok(b[0]!.params.driveMode==="rail"&&drive===vref);
    if(id==="N02"||id==="N08")assert.ok(b[0]!.params.driveMode==="gpio"&&one("mcu").pins.some(q=>q.electricalType==="digital_out"&&net(one("mcu"),q.pinNumber)===drive));
    const currentMa=(3.3-2)/ohms*1000;assert.ok(currentMa>=.3&&currentMa<=10);
    data.led={drive,ohms,currentMa,assumedVfV:2};
  }
  if(["N02","N09","N13"].includes(id))assert.equal(d.boardConstraints.layers,2);
  if(id==="N09"){
    assert.equal(d.boardConstraints.copperWeightOz,1);
    assert.equal(roles("usb_c_receptacle").length+roles("esd_diode").length,0);
    const allowed=new Set(["dc_input","buck","mcu_min","i2c_sensor","i2c_pullup"]);
    assert.ok(p.plan.blocks.every(b=>allowed.has(b.kind)));
    assert.ok(p.bindings.every(b=>p.plan.blocks.some(x=>x.id===b.ownerBlockId&&allowed.has(x.kind))));
    assert.ok(!p.bindings.some(b=>/usbc_cc|usb_uart_|led_current_limit/.test(b.componentId)));
    assert.equal(roles("resistor").length,5);assert.equal(roles("capacitor").length,7);
  }
  if(id==="N05"){
    const actual=mpn(one("ldo"));const chosen=actual.startsWith("ME6211");
    const sel=selectCandidatesForPlan(p.plan,admitted,p.locks);assert.ok(sel.ok);
    assert.deepEqual(sel.selectedLcscByBlockId,p.selectedLcscByBlockId);
    const excluded=sel.excludedCandidates.filter(e=>norm(e.mpn).startsWith("ME6211")&&e.blockId===block("ldo")[0]!.id&&e.reason.trim());
    const stated=p.plan.assumptions.filter(s=>/ME6211/i.test(s)&&/未采用|不满足|无法|不符合|超出|不足|改用|excluded|instead|because/i.test(s));
    assert.ok(chosen||excluded.length||stated.length,"ME6211_PREFERENCE_UNEXPLAINED");
    data.preference={actual,chosen,excluded,stated};
  }
  return data;
}
function fresh(c:Case){
  return {id:c.id,family:c.family,expected:c.expected,status:"NOT_RUN_SAFETY_ABORT",passed:false,liveCalls:0,blockedProviderCalls:0,cacheHits:0,cacheMisses:0,attempts:0,requestHashes:[] as string[],synthesisCalls:0,coveragePct:null as number|null,preferenceChanges:null as number|null,durationMs:0,error:null as string|null};
}
if (IS_MAIN_CLI) {
const rows=selected.map(fresh);
let aborted=false;
for(const [index,c] of selected.entries()){
  const r=rows[index]!,dir=join(outDir,c.id),start=Date.now();
  mkdirSync(dir,{recursive:true});
  const save=(name:string,x:unknown)=>put(join(dir,`${name}.json`),x);
  let stage="not_started";
  for(const name of ["plan","preflight","placement","readback"])save(name,{state:"NOT_RUN",runId});
  if(aborted){save("score",r);continue;}
  try{
    stage="planning";
    const before=mode!=="off"&&c.expected==="REJECTED"?projects():null;
    const planned=await planBoard(c.text,{
      mode,
      reasoningEffort: mode === "replay" ? "medium" : "ultra",
      cacheDir: mode === "live"
        ? ((only || root !== base)
          ? join(root, "planner-llm-cache", "v1")
          : undefined)
        : join(REPO_ROOT, "fixtures", "planner-llm-cache", "v1"),
      providerImpl:async(req,timeoutMs)=>{
        if(mode!=="live"){r.blockedProviderCalls++;throw new Error("OFFLINE_PROVIDER_CALL_FORBIDDEN");}
        r.liveCalls++;return invokeDefaultProvider(req,timeoutMs);
      }
    });
    r.status=planned.status;
    const meta=planned.llmMeta;
    r.cacheHits=meta.cacheHits;r.cacheMisses=meta.cacheMisses;r.attempts=meta.attempts;r.requestHashes=meta.requestHashes;
    save("plan",planned);
    assert.equal(meta.mode,mode);assert.equal(r.blockedProviderCalls,0);
    if(mode==="off"){
      assert.equal(planned.status,"LLM_REQUIRED");assert.equal(r.liveCalls+r.cacheHits+r.cacheMisses+r.attempts,0);
      assert.equal(r.synthesisCalls,0);r.passed=true;continue;
    }
    if(mode==="replay"){
      assert.equal(r.liveCalls,0);assert.equal(r.cacheMisses,0);assert.equal(r.cacheHits,r.attempts);
    }
    if(planned.status==="FEASIBLE"||planned.status==="REJECTED"){
      assert.ok(r.attempts>0&&r.attempts<=3&&r.requestHashes.length===r.attempts);
      if(mode==="live")assert.equal(r.liveCalls,r.attempts);
    }
    if(c.expected==="REJECTED"){
      stage="rejection";
      assert.ok(before);
      const added=[...projects()].filter(x=>!before.has(x));
      save("readback",{state:"NO_BUILD_AUDIT",createdProjectCount:added.length,synthesisCalls:r.synthesisCalls});
      assert.equal(added.length,0,"UNEXPECTED_PROJECT_CREATED");
      assert.equal(r.synthesisCalls,0);
      if(planned.status!=="REJECTED")assert.fail(`EXPECTED_REJECTED: ${planned.status}`);
      save("rejection",planned.rejection);
      const evidence=rejectEvidence(c,planned);
      save("rejection",{...planned.rejection,independentEvidence:evidence});
      r.passed=true;continue;
    }
    if(planned.status!=="FEASIBLE")assert.fail(`EXPECTED_FEASIBLE: ${planned.status}`);
    stage="preflight";
    save("preflight",{source:"projected",...planned.preflight});
    const own=checkPreflight(planned),target=dimensions(c);
    const targetW=planned.plan.board.widthMm,targetH=planned.plan.board.heightMm;
    assert.equal(targetW,target.w);assert.equal(targetH,target.h);
    r.preferenceChanges=planned.plan.blocks.filter(b=>{
      const part=planned.selectedLcscByBlockId[b.id],first=b.preferredMpns[0];
      return Boolean(part&&first&&!norm(admitted.get(part)!.candidate.mpn).includes(norm(first)));
    }).length;
    const adapter=new LcedaCliAdapter(),q=await adapter.queryMode();
    assert.ok(q.ok&&(q.value.mode==="HALF_OFFLINE"||q.value.mode==="OFFLINE"),"EDA_MODE_UNAVAILABLE");
    const slug=`vb-3b-${randomUUID().slice(0,12)}`;
    stage="synthesis";r.synthesisCalls++;
    const synthesized = await synthesizeBoardFromContract(adapter, planned.contract, {
      projectSlug: slug,
      targetWidthMm: targetW,
      targetHeightMm: targetH,
      bindings: planned.bindings,
      designatorByComponentId: planned.designatorMap,
      preferNativeCapValue: true,
    });
    save("placement",{
      source:"executed_synthesis_plan",
      variant:synthesized.variantUsed,
      attempts:synthesized.attempts,
      selfCheck:synthesized.selfCheck,
      plan:synthesized.plan,
    });
    stage="stream_validation";
    console.error(
      `[verify-synthesis] ${c.id}: In-session synthesis passed on variant=${synthesized.variantUsed} engine=${synthesized.selfCheck.engineUsed} ` +
        `(${(synthesized.selfCheck.routeDurationMs / 1000).toFixed(1)}s, schDrc=${synthesized.selfCheck.schDrc}, pcbDrc=${synthesized.selfCheck.pcbDrc}, strict=${synthesized.selfCheck.nativePcb.strict}, ratlines=${synthesized.selfCheck.ratlines}, maxPwrPadDist=${synthesized.selfCheck.maxSnappedPowerPadDistMm}mm)`
    );

    const diskSummary = await inspectOfflineEprj3Folder(synthesized.projectDir);
    let formatValidatePassed =
      diskSummary.esch2Files.length > 0 && diskSummary.epcb2Files.length > 0;
    const formatValidationFiles: Array<{ file: string } & StreamFormatValidationResult> = [];
    for (const f of [...diskSummary.esch2Files, ...diskSummary.epcb2Files]) {
      const fv = await validateEprj3StreamStrict(adapter, f);
      formatValidationFiles.push({
        file: f.split(/[\\/]/).pop() ?? f,
        ...fv,
      });
      if (!fv.passed) {
        formatValidatePassed = false;
      }
    }

    save("readback",{state:"STREAM_VALIDATED",formatValidatePassed,formatValidationFiles});
    stage="independent_reopen";
    const boardOutDir = join(outDir, c.id);
    await mkdir(boardOutDir, { recursive: true });
    const { liveObs, raw, verifiedContract, violations, mfg } =
      await adapter.withHeadlessSession(
        async (sid) => {
          const extracted = await extractLiveProjectContract(
            adapter,
            sid,
            synthesized.eprj3Path,
            { requireBothDocs: true, includeSchWarnings: true }
          );
          const merged = bindRequiredContractToObserved(
            planned.contract,
            extracted.contract
          );
          const found = vemre.evaluateAll(merged);
          const exported = await exportManufacturingAndScreenshots(
            adapter,
            sid,
            boardOutDir
          );
          return {
            liveObs: extracted.contract,
            raw: extracted.raw,
            verifiedContract: merged,
            violations: found,
            mfg: exported,
          };
        },
        { path: synthesized.eprj3Path }
      );
    void liveObs;

    const nativePcb: NativePcbCheck | null | undefined = raw.nativePcb;
    const nativePassed = verifyStrictNativePcb(nativePcb);
    const rawAudit = auditRawSynthesisReadback(planned.contract, raw, {
      requiredPowerWidthsMil: synthesized.plan.requiredPowerWidthsMil,
      decouplingSnaps: synthesized.plan.decouplingSnaps,
    });

    const p0p1 = violations.filter(
      (v) => v.severity === "P0" || v.severity === "P1"
    );
    const p2 = violations.filter((v) => v.severity === "P2");
    void p2;
    const e09 = violations.filter((v) => v.rule === "E09_USB_ESD");

    const reqCov = verifySynthesizedContractAgainstRequirements(
      planned.contract,
      verifiedContract,
      p0p1
    );

    const schDrc = raw.schDrcViolations.length;
    const pcbDrc = nativePcb?.totalCount ?? -1;
    void pcbDrc;
    const ratlines = nativePcb?.ratlines ?? -1;
    const measuredW = reqCov.measuredBoardWidthMm ?? 0;
    const measuredH = reqCov.measuredBoardHeightMm ?? 0;
    const boardDimensionExact =
      Math.abs(measuredW - targetW) <= 0.2 &&
      Math.abs(measuredH - targetH) <= 0.2;

    const passed = evaluateStrictFeasiblePass({
      formatValidatePassed,
      converged: synthesized.selfCheck.converged,
      nativePassed,
      schDrcCount: schDrc,
      componentSetPassed: rawAudit.componentSetPassed,
      netBindingsPassed: rawAudit.netBindingsPassed,
      e06Passed: rawAudit.e06Passed,
      powerWidthPassed: rawAudit.powerWidthPassed,
      boardDimensionExact,
      p0p1Count: p0p1.length,
      e09Count: e09.length,
      boardWithinEnvelope: reqCov.boardWithinEnvelope,
      coveragePct: reqCov.coveragePct,
    });
    stage="independent_audit";
    const bbox=raw.outlineBoundsMil;assert.ok(bbox);
    const measured={w:(bbox.maxX-bbox.minX)*.0254,h:(bbox.maxY-bbox.minY)*.0254};
    const physical={source:"independent_headless_reopen",target,measured,formatValidationFiles,formatValidatePassed,rawAudit,nativePcb,schDrc:raw.schDrcViolations,ratlines,violations,reqCov,raw};
    save("readback",physical);
    r.coveragePct=reqCov.coveragePct;
    assert.ok(passed,"PHYSICAL_OR_COVERAGE_GATE_FAILED");
    assert.ok(raw.schPageUuid&&raw.pcbUuid&&raw.protelNetlistText.trim());
    assert.equal(raw.pcbDrcViolationCount,0);assert.equal(raw.ratlineCount,0);
    assert.ok(Math.abs(measured.w-target.w)<=.2&&Math.abs(measured.h-target.h)<=.2,"FROZEN_BOARD_SIZE_MISMATCH");
    assert.ok(reqCov.totalClauses>0&&reqCov.verifiedClauses===reqCov.totalClauses);
    const snaps=synthesized.plan.decouplingSnaps;
    assert.equal(snaps.length,own.decouplingPairs.length);
    assert.equal(new Set(snaps.map(s=>s.capDesignator)).size,snaps.length);
    for(const pair of own.decouplingPairs)assert.ok(snaps.some(s=>s.icDesignator===pair.ic&&s.icPowerPinNumber===pair.powerPin&&s.capDesignator===pair.cap&&s.maxE06Mm>0&&s.maxE06Mm<=2.4));
    assert.ok(mfg.pcbPngPath&&resolve(mfg.pcbPngPath)===resolve(dir,"screenshots","pcb.png"),"PCB_SCREENSHOT_MISSING");
    const png=readFileSync(mfg.pcbPngPath);
    assert.ok(png.length>32&&png.subarray(0,8).toString("hex")==="89504e470d0a1a0a"&&png.readUInt32BE(16)>0&&png.readUInt32BE(20)>0,"PCB_PNG_INVALID");
    stage="semantic";
    const semantics=semantic(c,planned,raw);
    save("readback",{...physical,semantics,pcbScreenshot:"screenshots/pcb.png",pcbScreenshotSha256:createHash("sha256").update(png).digest("hex")});
    r.passed=true;
  }catch(err){
    r.passed=false;
    if(r.status==="NOT_RUN_SAFETY_ABORT")r.status="INFRA_ERROR";
    r.error=clean(`${stage}: ${err instanceof Error?err.message:String(err)}`);
    if(err instanceof SynthesisConvergenceError)save("placement",{converged:false,attempts:err.attempts});
    if(lifecycle(err)){aborted=true;r.status="SAFETY_ABORT";}
    console.error(`[${c.id}] ${r.error}`);
  }finally{
    r.durationMs=Date.now()-start;
    save("score",{...r,runId,mode,stage,requirementsSha256:SHA});
    console.log(`[${mode}] ${c.id} ${r.passed?"PASS":"FAIL"} ${r.status} ${r.durationMs}ms`);
  }
}
const count=(expected:Case["expected"])=>rows.filter(r=>r.expected===expected&&r.passed).length;
const sum=(k:"liveCalls"|"cacheMisses"|"cacheHits"|"blockedProviderCalls")=>rows.reduce((a,r)=>a+r[k],0);
const passedFeasible=mode==="off"?0:count("FEASIBLE"),passedRejected=mode==="off"?0:count("REJECTED");
const passedOff=rows.filter(r=>r.passed&&r.status==="LLM_REQUIRED").length;
const cacheMisses=sum("cacheMisses"),liveCalls=sum("liveCalls"),blockedProviderCalls=sum("blockedProviderCalls");
const complete=!only&&rows.length===16&&new Set(rows.map(r=>r.id)).size===16;
const releasePassed=complete&&!aborted&&blockedProviderCalls===0&&(mode==="off"?passedOff===16&&liveCalls===0:passedFeasible>=11&&passedRejected===3&&(mode!=="replay"||cacheMisses===0&&liveCalls===0));
const summary={schemaVersion:1,runId,mode,requirementsSha256:SHA,generatedAt:new Date().toISOString(),diagnostic:Boolean(only),complete,aborted,total:rows.length,passedFeasible,feasibleDenominator:13,passedRejected,rejectedDenominator:3,passedOff,cacheHits:sum("cacheHits"),cacheMisses,liveCalls,blockedProviderCalls,releasePassed,modelCostUsd:mode==="live"?null:0,records:rows};
put(summaryPath,summary);
if(!only){
  const modes=["live","replay","off"] as const;
  const reports=modes.map(m=>{
    const path=join(root,`summary-${m}.json`);
    if(!existsSync(path))return null;
    const x=JSON.parse(readFileSync(path,"utf8")) as typeof summary;
    assert.ok(x.mode===m&&x.requirementsSha256===SHA&&x.complete&&!x.diagnostic&&x.records.length===16);
    assert.deepEqual(x.records.map(r=>r.id),all.map(c=>c.id));
    return x;
  });
  const line=(label:string,fn:(s:typeof summary)=>string)=>`| ${label} | ${reports.map(s=>s?fn(s):"未运行").join(" | ")} |`;
  const lines=["# Sprint 3B 陌生需求评测","",`冻结 SHA-256：\`${SHA}\``,"","replay 是录制响应的确定性复现，不是第二次独立模型采样。","基础设施失败不移出分母；所有硬件结果来自各模式自己的工程。","","| 指标 | live | replay | off |","|---|---|---|---|"];
  lines.push(line("运行时间",s=>s.generatedAt),line("放行",s=>s.releasePassed?"PASS":"FAIL"));
  lines.push(line("可行通过",s=>s.mode==="off"?"不适用":`${s.passedFeasible}/13 (${(100*s.passedFeasible/13).toFixed(2)}%)`));
  lines.push(line("正确拒答",s=>s.mode==="off"?"不适用":`${s.passedRejected}/3`),line("LLM_REQUIRED",s=>`${s.passedOff}/16`));
  lines.push(line("缓存命中/未命中",s=>`${s.cacheHits}/${s.cacheMisses}`),line("真实调用",s=>String(s.liveCalls)),line("拦截调用",s=>String(s.blockedProviderCalls)));
  lines.push(line("模型新增费用 USD",s=>s.modelCostUsd===null?"未采集":String(s.modelCostUsd)));
  lines.push(line("偏好首选料未采用次数",s=>s.mode==="off"?"不适用":String(s.records.reduce((a,r)=>a+(r.preferenceChanges??0),0))));
  lines.push(line("可行题平均覆盖率（未回读计零）",s=>s.mode==="off"?"不适用":`${(s.records.filter(r=>r.expected==="FEASIBLE").reduce((a,r)=>a+(r.coveragePct??0),0)/13).toFixed(2)}%`));
  for(const c of all)lines.push(line(c.id,s=>{const r=s.records.find(x=>x.id===c.id)!;return `[${r.passed?"PASS":"FAIL"} ${r.status}](./${s.mode}/${c.id}/score.json)`;}));
  lines.push("","说明：偏好替换统计仅比较最终计划首选料与确定性选型，不代表完整模型修复历史。","I²C 频率、叠层、铜厚及热预算为设计约束或计算结果；未进行固件时序、温升或实物测量。","首次 live 历史结果保留未重录，其原理图回读采用旧告警采集口径（仅计 error）；replay 已启用 A1 图框、原生电容标称值与 includeSchWarnings=true 严格零告警门禁，旧基准 B01–B03 维持兼容入口（零 SCH 错误口径，B01 旧入口仍可能含标准化 warn）。");
  if (reports[0]?.runId === HISTORICAL_LIVE_RUN_ID) {
    lines.push(
      "",
      "历史首次 live：Astra medium；本次冻结 replay：Astra medium 精确请求哈希复现。",
      "新建 Astra live 默认 ultra；历史 medium 结果不代表 ultra 实验成绩。",
      "禁止跨 reasoningEffort 缓存回退。"
    );
  } else {
    lines.push("", "禁止跨 reasoningEffort 缓存回退。");
  }
  writeFileSync(join(root,"unseen-3b-report.md"),lines.join("\n")+"\n","utf8");
}
console.log(JSON.stringify({...summary,records:undefined},null,2));
process.exitCode=only?(rows.every(r=>r.passed)&&!aborted&&blockedProviderCalls===0?0:1):(releasePassed?0:1);
}

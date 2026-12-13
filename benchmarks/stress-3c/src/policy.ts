import assert from "node:assert/strict";
import type { PlanningPolicy } from "../../../packages/planner/src/index.ts";
import type { CompiledSynthesisPlan } from "../../../packages/circuit-synthesis/src/index.ts";

export function limits(raw: string) {
  const text = raw.normalize("NFKC").replace(/\s+/g, "");
  const ds = [...text.matchAll(/(?:^|(?:去耦|供电脚|电源焊盘)[^。;,]{0,32}?)(?:不超过|<=|≤|最大(?:为)?)(\d+(?:\.\d+)?)(mm|[uμ]m)/gi)]
    .map(m => Number(m[1]) / (m[2]!.toLowerCase() === "mm" ? 1 : 1000));
  const count = /(\d+|无|零|一|两|二|双)(?:个|颗|只|路)?(?:指示灯|状态灯|LED)/i.exec(text)?.[1];
  const led = count === undefined ? undefined : ({无:0,零:0,一:1,两:2,二:2,双:2} as Record<string,number>)[count] ?? Number(count);
  const distanceMm = ds.length ? Math.min(...ds) : 2.4;
  assert(Number.isFinite(distanceMm) && distanceMm > 0.05, "BAD_DECOUPLING_LIMIT");
  return { text, led, distanceMm };
}

export const policy3C: PlanningPolicy = {
  excludedLcscIds: ["C82942"],
  guidance: "Use canonical nets VBUS,VIN,5V,3V3,GND,USB_DP,USB_DM. C82942 is not qualified. Use a separate led block and private anode per LED; drive only from 3V3 or MCU gpio_led. Respect zero counts. MCU BOOT0 shares SWCLK. TPS54302 EN floating. USB-C dn is USB_DM. Do not add redundant decoupling blocks.",
  extraPlanValidator(p, locks, doc) {
    const { text:t, led } = limits(locks.userText);
    const errors:string[] = [];
    const need = (ok:unknown, message:string) => { if (!ok) errors.push(message); };
    const dc = /直流输入|工业|单级Buck|先Buck/i.test(t);
    const solo = /无(?:MCU|主控|单片机)|独立USB转TTL/i.test(t);
    const middle = dc && /Buck[^。;]{0,18}5(?:\.0)?V[^。;]{0,12}LDO/i.test(t);
    const blocks = (kind:string) => p.blocks.filter(b => b.kind === kind);
    const ports = (kind:string):Record<string,string> => blocks(kind)[0]?.ports ?? {};
    const m = ports("mcu_min"), u = ports("usb_uart"), h = ports("uart_header");
    const expected = [...(dc ? ["dc_input","buck",...(middle?["ldo"]:[])] : ["usb_c_sink","usb_esd","ldo","usb_uart"]),
      ...(solo ? ["uart_header"] : ["mcu_min","swd","i2c_sensor","i2c_pullup"])];
    need(p.family === (dc?"industrial":solo?"standalone":"usb_sensor"), "Correct topology family");
    need(p.board.layers === 2, "Use exactly two copper layers");
    need(p.blocks.filter(b=>b.kind!=="led").map(b=>b.kind).sort().join(",") === expected.sort().join(","), "Required non-LED blocks: "+expected.join(","));
    if (led !== undefined) need(blocks("led").length===led, `Use exactly ${led} led blocks`);
    if (/无传感器/.test(t)) need(!blocks("i2c_sensor").length,"Remove sensor");
    for (const req of locks.requiredMpns)
      need(doc.components.some(c=>c.mpn.required?.toUpperCase()===req.mpn.toUpperCase()),"Required MPN not actually selected: "+req.mpn);
    need(!/(?:唯一|指定|必须|只能)[^。;,]{0,24}ME6211/i.test(t),"Mandatory ME6211 lacks guaranteed dropout data; do not substitute silently");
    const canonical:Record<string,Record<string,string>> = {
      usb_c_sink:{vbus:"VBUS",dp:"USB_DP",dn:"USB_DM"},
      usb_esd:{vbus:"VBUS",dp:"USB_DP",dm:"USB_DM"},
      usb_uart:{vcc:"3V3",v3:"3V3",usb_dp:"USB_DP",usb_dm:"USB_DM"},
      dc_input:{vin:"VIN"},buck:{vin:"VIN",vout:middle?"5V":"3V3"},
      ldo:{vin:dc?"5V":"VBUS",vout:"3V3"},mcu_min:{vdd:"3V3"},
      swd:{vref:"3V3"},i2c_sensor:{vdd:"3V3"},i2c_pullup:{vpu:"3V3"},
    };
    for (const b of p.blocks) {
      need((b.ports.gnd??"GND")==="GND",b.id+": ground must be GND");
      for (const [k,v] of Object.entries(canonical[b.kind]??{}))
        need(b.ports[k]===v,`${b.id}.${k} must be ${v}`);
      if(b.kind==="buck") need(!b.ports.en && Number(b.params.voutV??3.3)===(middle?5:3.3),"Buck EN floating and correct Vout required");
      if(b.kind==="ldo") need(Number(b.params.voutV??3.3)===3.3,"LDO must output 3.3V");
      if(b.kind==="usb_c_sink") need(b.params.dataEnabled!==false,"USB data must be enabled");
      if(b.kind==="dc_input") need(String(b.params.pinout??"VIN,VIN,GND,GND").replace(/\s/g,"").toUpperCase()==="VIN,VIN,GND,GND","DC header requires VIN,VIN,GND,GND");
      if(b.kind==="uart_header") need(/^GND,TXD,RXD,(VREF|NC)$/.test(String(b.params.pinout??"GND,TXD,RXD,VREF").replace(/\s/g,"").toUpperCase())&&(!b.ports.vref||b.ports.vref==="3V3"),"UART header requires GND,TXD,RXD,VREF/NC");
    }
    const reserved=new Set(["VBUS","VIN","5V","3V3","GND","USB_DP","USB_DM"]);
    const privateNets:string[]=[];
    if(!dc){
      const c=ports("usb_c_sink");
      privateNets.push(c.cc1??"USB_CC1",c.cc2??"USB_CC2",u.txd!,u.rxd!);
      need(u.txd===(solo?h.txd:m.uart_rx)&&u.rxd===(solo?h.rxd:m.uart_tx),"Cross UART TX/RX correctly");
    }
    if(!solo){
      const s=ports("i2c_sensor"),r=ports("i2c_pullup"),w=ports("swd");
      privateNets.push(m.nrst??"MCU_NRST",m.swclk!,m.swdio!,m.i2c_scl!,m.i2c_sda!);
      need((m.boot0??m.swclk)===m.swclk&&w.swclk===m.swclk&&w.swdio===m.swdio,"SWD and shared BOOT0 mismatch");
      need(blocks("mcu_min")[0]?.params.requiresBoot0Pull!==false,"BOOT0 pulldown required");
      need(s.scl===m.i2c_scl&&s.sda===m.i2c_sda&&s.scl===r.scl&&s.sda===r.sda,"I2C endpoints and pullups must match");
      for(const x of [...blocks("i2c_sensor"),...blocks("i2c_pullup")])
        need(Number(x.params.speedHz??x.params.i2cSpeedHz??400000)===(locks.i2cSpeedHz?.value??400000),"I2C speed mismatch");
    }
    if(m.gpio_led) privateNets.push(m.gpio_led);
    for(const b of blocks("buck")) for(const k of ["sw","fb","boot"])
      privateNets.push(b.ports[k]??`${b.id.toUpperCase()}_${k.toUpperCase()}`);
    for(const b of blocks("led")){
      const n=b.ports.anode??`${b.id.toUpperCase()}_ANODE`,d=b.ports.drive;
      privateNets.push(n);
      const terminals=doc.components.flatMap(c=>c.pins.filter(x=>x.connectedNet.required===n).map(x=>({c,x})));
      const resistor=terminals.find(x=>x.c.role==="resistor")?.c;
      need(terminals.length===2&&terminals.some(x=>x.c.role==="led"&&x.x.pinNumber==="2")&&resistor?.pins.some(x=>x.connectedNet.required===d),b.id+": private anode and dedicated resistor required");
      need(d==="3V3"||Boolean(d&&d===m.gpio_led&&doc.components.some(c=>c.role==="mcu"&&c.pins.some(x=>x.datasheetFunction==="GPIO_OUT_LED"&&x.connectedNet.required===d))),b.id+": LED drive must be 3V3 or bound GPIO");
    }
    need(privateNets.every(n=>n&&n.trim()===n&&!reserved.has(n))&&new Set(privateNets).size===privateNets.length,"Missing or aliased private signal nets");
    return errors;
  },
};

export function hardenPlan(p:CompiledSynthesisPlan,text:string){
  const limit=limits(text).distanceMm;
  for(const s of p.decouplingSnaps)
    s.maxE06Mm=Math.min(s.maxE06Mm,Math.floor(limit*1e6-50000+1e-6)/1e6);
  const w=p.requiredPowerWidthsMil;
  assert(Object.keys(w).length&&Object.values(w).every(v=>Number.isFinite(v)&&v>0),"INVALID_RAIL_REQUIREMENTS");
  for(const n of Object.keys(w)) w[n]=Math.max(10,w[n]!);
  w.GND=Math.max(10,...Object.values(w));
  assert(p.netBindings.some(x=>x.netName==="GND"),"MISSING_GROUND");
  for(const n of ["VBUS","VIN","5V","3V3"])
    if(p.netBindings.some(x=>x.netName===n)) assert(Object.hasOwn(w,n),"MISSING_RAIL:"+n);
  p.routeClasses=Object.entries(w).map(([net,min],i)=>{
    const old=p.routeClasses.find(c=>c.nets.includes(net));
    return {name:old?.name??"PWR_GND",nets:[net],width:Math.max(min,old?.width??15),neck:min,priority:old?.priority??Math.max(1,25-5*i)};
  });
  p.strictRailEdit=true;
  return p;
}

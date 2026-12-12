/**
 * @veriboard/planner/requirement-lock
 * Pure deterministic extractor that locks hard user constraints (dimensions, input voltage,
 * temperature, current, packages, explicitly named admitted MPNs, I2C speed, forbidden features,
 * and direct-connection constraints) BEFORE invoking the LLM.
 */

import type { AdmittedCatalog } from "../../device-resolver/src/index.ts";
import type {
  DirectConnectionLock,
  ForbiddenFeature,
  RequirementLock,
  RequirementLockItem,
} from "./types.ts";

function buildAdmittedMpnTokens(admitted: AdmittedCatalog): Array<{ token: string; canonicalMpn: string }> {
  const seen = new Set<string>();
  const list: Array<{ token: string; canonicalMpn: string }> = [];

  for (const entry of admitted.values()) {
    const mpn = entry.candidate.mpn;
    // Skip generic passive codes like 0603WAF... or CL21A... so we only match recognizable IC/sensor/connector names
    if (
      entry.candidate.resistorSpec ||
      entry.candidate.capacitorSpec ||
      entry.candidate.inductorSpec
    ) {
      continue;
    }
    const candidates = new Set<string>([mpn]);
    // Common short model stems derived purely from MPN prefix (e.g., SHT40-AD1B-R2 -> SHT40, STM32G030F6P6TR -> STM32G030, ME6211C33M5G-N -> ME6211)
    const dashStem = mpn.split("-")[0];
    if (dashStem && dashStem.length >= 5) candidates.add(dashStem);
    const alphaNumStem = /^[A-Z]{2,6}\d{2,5}[A-Z]?/i.exec(mpn)?.[0];
    if (alphaNumStem && alphaNumStem.length >= 5) candidates.add(alphaNumStem);
    const familyStem = /^[A-Z]+\d+[A-Z]\d+/i.exec(mpn)?.[0];
    if (familyStem && familyStem.length >= 5) candidates.add(familyStem);

    for (const tok of candidates) {
      const key = `${tok.toUpperCase()}=>${mpn}`;
      if (!seen.has(key)) {
        seen.add(key);
        list.push({ token: tok, canonicalMpn: mpn });
      }
    }
  }
  // Longer tokens first so CH340N beats CH340, STM32G030F6P6TR beats STM32G030
  return list.sort((a, b) => b.token.length - a.token.length);
}

const PACKAGE_PATTERNS: Array<{ pkg: string; re: RegExp }> = [
  { pkg: "TSOT-23-6", re: /\bTSOT-?23-?6\b/i },
  { pkg: "SOT-23-6L", re: /\bSOT-?23-?6L?\b/i },
  { pkg: "SOT-23-5", re: /\bSOT-?23-?5\b/i },
  { pkg: "SOT-23-3", re: /\bSOT-?23-?3L?\b/i },
  { pkg: "SOT-23", re: /\bSOT-?23\b(?!-?[356])/i },
  { pkg: "SOT-223", re: /\bSOT-?223\b/i },
  { pkg: "TSSOP-20", re: /\bTSSOP-?20\b/i },
  { pkg: "SOP-16", re: /\bSOP-?16\b/i },
  { pkg: "SOP-8", re: /\bSOP-?8\b/i },
  { pkg: "DFN-4", re: /\bDFN-?4\b/i },
];

const NEGATION_CLAUSE_RE =
  /(?:不要|不需要|禁止|不装|不引出|不用|不能有|去掉|省略|免去)([^，。；;！!?\n]+)/g;

const FORBIDDEN_KEYWORD_RULES: Array<{ feature: ForbiddenFeature; re: RegExp }> = [
  { feature: "usb_uart", re: /串口|UART|主机通信|转串口/i },
  { feature: "led", re: /指示灯|状态灯|运行灯|LED|任何灯|灯/i },
  { feature: "swd", re: /调试口|调试排针|调试接口|SWD|烧录口|调试/i },
  { feature: "mcu", re: /主控|MCU|单片机|微控制器/i },
  { feature: "buck", re: /开关电源|DC-?DC|Buck|开关降压/i },
  { feature: "regulator", re: /一切稳压|稳压|降压|LDO|分压/i },
  { feature: "usb", re: /\bUSB\b(?!\s*转?串口)/i },
];

export function extractRequirementLocks(
  userText: string,
  admitted: AdmittedCatalog
): RequirementLock {
  const text = userText.trim();
  const items: RequirementLockItem[] = [];
  const clarificationNeeded: string[] = [];
  let reqCounter = 1;
  const nextReqId = (tag: string) => `LOCK-${String(reqCounter++).padStart(2, "0")}-${tag}`;

  // 1. Board dimensions (supports ≤A×Bmm and A×Bmm)
  let boardSize: RequirementLock["boardSize"];
  const upperDim = /(≤|<=|不超过|最大)\s*(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*mm/i.exec(text);
  const plainDim = /(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*mm/i.exec(text);
  const dimMatch = upperDim ?? plainDim;
  if (dimMatch) {
    const isUpperBound = Boolean(upperDim);
    const widthMm = Number(upperDim ? upperDim[2] : plainDim![1]);
    const heightMm = Number(upperDim ? upperDim[3] : plainDim![2]);
    if (!(widthMm > 0 && heightMm > 0)) {
      clarificationNeeded.push("Board dimensions must be positive numbers in mm.");
    } else {
      const reqId = nextReqId("BOARD");
      boardSize = { widthMm, heightMm, isUpperBound, reqId };
      items.push({
        reqId,
        kind: "board_size",
        sourceSnippet: dimMatch[0],
        value: { widthMm, heightMm, isUpperBound },
      });
    }
  } else {
    // Allow explicit direct-connection / thermal impossibility queries even if board size is omitted,
    // otherwise request board size clarification unless another hard physical constraint is present.
    const hasHardSupplySpec =
      /(\d+(?:\.\d+)?)\s*V/i.test(text) && /(禁止|直接接|连续|mA|\dA)/i.test(text);
    if (!hasHardSupplySpec) {
      clarificationNeeded.push("缺少板框尺寸约束（例如 50×40mm 或 ≤50×40mm）。");
    }
  }

  // 2. Input voltage & tolerance
  let inputVoltage: RequirementLock["inputVoltage"];
  const vTolMatch = /(\d+(?:\.\d+)?)\s*V\s*±\s*(\d+(?:\.\d+)?)\s*%/i.exec(text);
  const vInputExplicit =
    /(\d+(?:\.\d+)?)\s*V(?:\s*(?:直流|DC|排针|输入|供电|电源|设备柜))/i.exec(text) ??
    /(?:USB-?C|Type-?C|USB)\s*(?:(\d+(?:\.\d+)?)\s*V)?/i.exec(text);
  if (vTolMatch) {
    const nominalV = Number(vTolMatch[1]);
    const tolerancePct = Number(vTolMatch[2]);
    const reqId = nextReqId("VIN");
    inputVoltage = {
      nominalV,
      tolerancePct,
      minV: Number((nominalV * (1 - tolerancePct / 100)).toFixed(3)),
      maxV: Number((nominalV * (1 + tolerancePct / 100)).toFixed(3)),
      reqId,
    };
    items.push({
      reqId,
      kind: "input_voltage",
      sourceSnippet: vTolMatch[0],
      value: { nominalV, tolerancePct },
    });
  } else if (vInputExplicit) {
    const nominalV = vInputExplicit[1] ? Number(vInputExplicit[1]) : 5.0;
    const tolerancePct = 10;
    const reqId = nextReqId("VIN");
    inputVoltage = {
      nominalV,
      tolerancePct,
      minV: Number((nominalV * 0.9).toFixed(3)),
      maxV: Number((nominalV * 1.1).toFixed(3)),
      reqId,
    };
    items.push({
      reqId,
      kind: "input_voltage",
      sourceSnippet: vInputExplicit[0],
      value: { nominalV, tolerancePct },
    });
  }

  // 3. Ambient & junction temperature
  let ambientTempC: RequirementLock["ambientTempC"];
  const taMatch = /(?:环境温度|环境|Ta\s*=?\s*)\s*(\d+(?:\.\d+)?)\s*°?\s*C/i.exec(text);
  if (taMatch) {
    const value = Number(taMatch[1]);
    const reqId = nextReqId("TAMB");
    ambientTempC = { value, reqId };
    items.push({ reqId, kind: "ambient_temp", sourceSnippet: taMatch[0], value: { ambientTempC: value } });
  }

  let maxJunctionTempC: RequirementLock["maxJunctionTempC"];
  const tjMatch = /(?:结温|Tj)[^0-9]{0,10}(\d+(?:\.\d+)?)\s*°?\s*C/i.exec(text);
  if (tjMatch) {
    const value = Number(tjMatch[1]);
    const reqId = nextReqId("TJMAX");
    maxJunctionTempC = { value, reqId };
    items.push({ reqId, kind: "junction_temp_max", sourceSnippet: tjMatch[0], value: { maxJunctionTempC: value } });
  }

  // 4. Continuous / peak current (supports mA and A)
  let continuousCurrentMa: RequirementLock["continuousCurrentMa"];
  let peakCurrentMa: RequirementLock["peakCurrentMa"];
  const contMatch = /(?:连续(?:供电|输出|电流)?)\s*(\d+(?:\.\d+)?)\s*(mA|A)\b/i.exec(text);
  if (contMatch) {
    const raw = Number(contMatch[1]);
    const ma = contMatch[2]!.toLowerCase() === "a" ? Math.round(raw * 1000) : Math.round(raw);
    const reqId = nextReqId("ICONT");
    continuousCurrentMa = { value: ma, reqId };
    items.push({ reqId, kind: "output_current", sourceSnippet: contMatch[0], value: { continuousCurrentMa: ma } });
  }
  const peakMatch = /(?:峰值(?:供电|输出|电流)?)\s*(\d+(?:\.\d+)?)\s*(mA|A)\b/i.exec(text);
  if (peakMatch) {
    const raw = Number(peakMatch[1]);
    const ma = peakMatch[2]!.toLowerCase() === "a" ? Math.round(raw * 1000) : Math.round(raw);
    const reqId = nextReqId("IPEAK");
    peakCurrentMa = { value: ma, reqId };
    items.push({ reqId, kind: "output_current", sourceSnippet: peakMatch[0], value: { peakCurrentMa: ma } });
  }

  // 5. Package constraints
  const allowedPackages: RequirementLock["allowedPackages"] = [];
  for (const pp of PACKAGE_PATTERNS) {
    const hit = pp.re.exec(text);
    if (hit) {
      const reqId = nextReqId("PKG");
      allowedPackages.push({ pkg: pp.pkg, reqId, sourceSnippet: hit[0] });
      items.push({ reqId, kind: "package_limit", sourceSnippet: hit[0], value: { pkg: pp.pkg } });
    }
  }

  // 6. Specified admitted MPNs
  const requiredMpns: RequirementLock["requiredMpns"] = [];
  const seenMpns = new Set<string>();
  for (const { token, canonicalMpn } of buildAdmittedMpnTokens(admitted)) {
    if (seenMpns.has(canonicalMpn)) continue;
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i");
    const hit = re.exec(text);
    if (hit) {
      seenMpns.add(canonicalMpn);
      const reqId = nextReqId("MPN");
      requiredMpns.push({ mpn: canonicalMpn, reqId, sourceSnippet: hit[0] });
      items.push({ reqId, kind: "required_mpn", sourceSnippet: hit[0], value: { mpn: canonicalMpn } });
    }
  }

  // 7. I2C speed
  let i2cSpeedHz: RequirementLock["i2cSpeedHz"];
  const i2cMatch = /\b(100|400)\s*kHz\b/i.exec(text);
  if (i2cMatch) {
    const hz = Number(i2cMatch[1]) * 1000;
    const reqId = nextReqId("I2C");
    i2cSpeedHz = { value: hz, reqId };
    items.push({ reqId, kind: "i2c_speed", sourceSnippet: i2cMatch[0], value: { i2cSpeedHz: hz } });
  }

  // 8. Negations / forbidden features
  const forbiddenFeatures: RequirementLock["forbiddenFeatures"] = [];
  const seenForbidden = new Set<ForbiddenFeature>();
  for (const m of text.matchAll(NEGATION_CLAUSE_RE)) {
    const clause = m[1] ?? "";
    for (const rule of FORBIDDEN_KEYWORD_RULES) {
      if (seenForbidden.has(rule.feature)) continue;
      if (rule.re.test(clause)) {
        seenForbidden.add(rule.feature);
        const reqId = nextReqId("FORBID");
        forbiddenFeatures.push({ feature: rule.feature, reqId, sourceSnippet: m[0] });
        items.push({
          reqId,
          kind: "forbidden_feature",
          sourceSnippet: m[0],
          value: { feature: rule.feature },
        });
      }
    }
  }

  // Also detect USB-C power-only phrasing ("USB-C 只给电" / "只供电") as disabling usb_uart
  const pwrOnlyMatch = /(?:USB-?C|Type-?C)\s*(?:只给电|仅供电|只供电)/i.exec(text);
  if (pwrOnlyMatch && !seenForbidden.has("usb_uart")) {
    seenForbidden.add("usb_uart");
    const reqId = nextReqId("FORBID");
    forbiddenFeatures.push({ feature: "usb_uart", reqId, sourceSnippet: pwrOnlyMatch[0] });
    items.push({
      reqId,
      kind: "forbidden_feature",
      sourceSnippet: pwrOnlyMatch[0],
      value: { feature: "usb_uart" },
    });
  }

  // 9. Direct-connection voltage locks (e.g. "<MPN> 的电源脚必须直接接 5V")
  const directConnections: DirectConnectionLock[] = [];
  const directRe =
    /([A-Za-z][A-Za-z0-9_-]{2,20})\s*(?:的)?\s*(电源脚|VDD|VCC|引脚|供电脚)[^，。；\n]{0,12}直接接\s*(\d+(?:\.\d+)?)\s*V/gi;
  for (const dm of text.matchAll(directRe)) {
    const reqId = nextReqId("DIRECT");
    const lock: DirectConnectionLock = {
      reqId,
      sourceSnippet: dm[0],
      targetMpnOrRole: dm[1]!,
      pinHint: dm[2]!,
      voltageV: Number(dm[3]),
    };
    directConnections.push(lock);
    items.push({
      reqId,
      kind: "direct_connection",
      sourceSnippet: dm[0],
      value: { target: lock.targetMpnOrRole, pinHint: lock.pinHint, voltageV: lock.voltageV },
    });
  }

  // 10. Mechanical header & edge clearance constraints
  let edgeClearanceMm: RequirementLock["edgeClearanceMm"];
  const edgeMatch = /(?:距离板边|距板边)[^0-9]{0,6}(\d+(?:\.\d+)?)\s*mm/i.exec(text);
  if (edgeMatch) {
    const value = Number(edgeMatch[1]);
    const reqId = nextReqId("EDGE");
    edgeClearanceMm = { value, reqId };
    items.push({ reqId, kind: "edge_clearance", sourceSnippet: edgeMatch[0], value: { edgeClearanceMm: value } });
  }

  let headerConstraints: RequirementLock["headerConstraints"];
  const hdrMatch = /1\s*[×xX*]\s*(\d+)[^，。\n]{0,12}?(\d+(?:\.\d+)?)\s*mm\s*排针/i.exec(text);
  if (hdrMatch) {
    const pinCount = Number(hdrMatch[1]);
    const pitchMm = Number(hdrMatch[2]);
    const noRotate = /不许旋转|禁止旋转|不得旋转/i.test(text);
    const reqId = nextReqId("HDR");
    headerConstraints = { pinCount, pitchMm, noRotate, reqId };
  }

  return {
    userText: text,
    items,
    ...(boardSize ? { boardSize } : {}),
    ...(inputVoltage ? { inputVoltage } : {}),
    ...(ambientTempC ? { ambientTempC } : {}),
    ...(maxJunctionTempC ? { maxJunctionTempC } : {}),
    ...(continuousCurrentMa ? { continuousCurrentMa } : {}),
    ...(peakCurrentMa ? { peakCurrentMa } : {}),
    allowedPackages,
    requiredMpns,
    ...(i2cSpeedHz ? { i2cSpeedHz } : {}),
    forbiddenFeatures,
    directConnections,
    ...(edgeClearanceMm ? { edgeClearanceMm } : {}),
    ...(headerConstraints ? { headerConstraints } : {}),
    ...(clarificationNeeded.length > 0 ? { clarificationNeeded } : {}),
  };
}

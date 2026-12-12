/**
 * @veriboard/project-reader
 * Extracts observed HardwareContractDocument state from JLCEDA Pro projects via:
 * 1) Live headless session introspection (`extractLiveProjectContract`) — reads exact schematic pins,
 *    Protel2 netlist, PCB component pad coordinates, trace widths, ratlines, and native ERC/DRC results.
 * 2) Offline .eprj3 folder parser (`extractOfflineEprj3Summary`) — inspects .esch2 / .epcb2 V3 records on disk.
 */

import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  WIDTH_EPS_MIL,
  type ComponentContract,
  type HardwareContractDocument,
  type InterfaceContract,
  type PcbTraceSegment,
  type PcbViaPrimitive,
  type PinContract,
  type PowerRailContract,
} from "../../contract-ir/src/index.ts";
import { parseEprj3Stream, materializeLiveRecords } from "../../eprj3-codec/src/index.ts";
import {
  READ_FINITE_STATE_JS_FN,
  READ_NATIVE_PCB_CHECK_JS_FN,
  verifyStrictNativePcb,
  type LcedaCliAdapter,
  type NativePcbCheck,
} from "../../jlc-adapter/src/index.ts";
import {
  inferComponentRole,
  inferPinElectricalType,
  inferResistorSpec,
  parseCapacitanceUf,
} from "./value-parsers.ts";

export { verifyStrictNativePcb, type NativePcbCheck };

export interface RawLiveExtraction {
  projectName: string;
  projectUuid: string;
  schPageUuid: string | null;
  pcbUuid: string | null;
  schComponents: Array<{
    primitiveId: string;
    designator: string;
    componentType: string;
    name: string;
    value: string;
    mpn: string;
    lcsc: string;
    footprint: string;
    pins: Array<{
      pinNumber: string;
      pinName: string;
      net: string;
      x: number;
      y: number;
      noConnected?: boolean;
    }>;
  }>;
  protelNetlistText: string;
  schDrcViolations: Array<{ rule: string; type: string; detail: string }>;
  pcbComponents: Array<{
    primitiveId: string;
    designator: string;
    layer: number;
    x: number;
    y: number;
    rotation: number;
    pads: Array<{
      padNumber: string;
      net: string;
      x: number;
      y: number;
    }>;
  }>;
  pcbTraces: Array<{
    id: string;
    net: string;
    layer: number;
    width: number;
    startX: number;
    startY: number;
    endX: number;
    endY: number;
  }>;
  pcbVias: Array<{
    id: string;
    net: string;
    x: number;
    y: number;
    holeDiameter: number;
    diameter: number;
  }>;
  outlineBoundsMil?: { minX: number; minY: number; maxX: number; maxY: number };
  ratlineCount: number;
  pcbDrcViolationCount: number;
  nativePcb?: NativePcbCheck | null;
}

/**
 * Parses Protel2 netlist blocks:
 * (
 * NET_NAME
 * U1-1 ...
 * R1-2 ...
 * )
 */
export function parseProtel2PinNets(netlistText: string): Map<string, string> {
  const pinToNet = new Map<string, string>();
  const lines = netlistText.split(/\r?\n/);
  let inNetBlock = false;
  let currentNet = "";
  let lineIndexInBlock = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (line === "(") {
      inNetBlock = true;
      currentNet = "";
      lineIndexInBlock = 0;
      continue;
    }
    if (line === ")") {
      inNetBlock = false;
      currentNet = "";
      continue;
    }
    if (!inNetBlock || !line) continue;

    if (lineIndexInBlock === 0) {
      currentNet = line;
      lineIndexInBlock++;
    } else {
      const firstToken = line.split(/\s+/)[0] ?? "";
      const dashIdx = firstToken.lastIndexOf("-");
      if (dashIdx > 0 && currentNet) {
        const des = firstToken.slice(0, dashIdx);
        const pin = firstToken.slice(dashIdx + 1);
        pinToNet.set(`${des}.${pin}`, currentNet);
      }
      lineIndexInBlock++;
    }
  }
  return pinToNet;
}

export function buildContractFromRawExtraction(
  raw: RawLiveExtraction,
  projectPath?: string
): HardwareContractDocument {
  const protelMap = parseProtel2PinNets(raw.protelNetlistText);
  const pcbByDes = new Map(raw.pcbComponents.map((c) => [c.designator, c]));

  const components: ComponentContract[] = [];
  const discoveredNets = new Set<string>();

  for (const sc of raw.schComponents) {
    if (!sc.designator || sc.componentType === "sheet" || sc.componentType === "netflag") {
      continue;
    }
    const labelForRole = `${sc.mpn} ${sc.name} ${sc.value}`;
    const role = inferComponentRole(sc.designator, labelForRole);
    const pcbMatch = pcbByDes.get(sc.designator);
    const padByNum = new Map((pcbMatch?.pads ?? []).map((p) => [p.padNumber, p]));

    let bridgeIoNominalV = 5.0;
    if (role === "usb_uart_bridge") {
      for (const p of sc.pins) {
        const et = inferPinElectricalType(p.pinName || p.pinNumber, role);
        if (et === "power_in" || p.pinName.toUpperCase() === "VCC") {
          const pNet = (
            p.net ||
            protelMap.get(`${sc.designator}.${p.pinNumber}`) ||
            padByNum.get(p.pinNumber)?.net ||
            ""
          )
            .trim()
            .toUpperCase();
          if (pNet === "3V3" || pNet === "+3V3" || pNet === "3.3V" || pNet === "VCC_3V3" || pNet === "VDD") {
            bridgeIoNominalV = 3.3;
          }
          break;
        }
      }
    }

    const pins: PinContract[] = sc.pins.map((p) => {
      const netFromProtel = protelMap.get(`${sc.designator}.${p.pinNumber}`);
      const padMatch = padByNum.get(p.pinNumber);
      const netName = (p.net || netFromProtel || padMatch?.net || "").trim();
      if (netName) discoveredNets.add(netName);

      const elecType = inferPinElectricalType(p.pinName || p.pinNumber, role);
      return {
        pinNumber: p.pinNumber,
        padNumber: padMatch?.padNumber ?? p.pinNumber,
        logicalName: p.pinName || p.pinNumber,
        electricalType: elecType,
        voltageDomainV:
          role === "mcu" || role === "sensor"
            ? { min: -0.3, nominal: 3.3, maxTolerance: 3.6 }
            : role === "usb_uart_bridge"
              ? { min: -0.3, nominal: bridgeIoNominalV, maxTolerance: 5.5 }
              : undefined,
        connectedNet: {
          observed: netName,
          evidence: [
            {
              sourceType: "measured_readback",
              documentId: raw.projectName,
              quoteOrFormula: `Pin ${sc.designator}.${p.pinNumber} (${p.pinName}) -> net '${netName}'`,
            },
          ],
        },
      };
    });

    const valueStr = sc.value || sc.name || sc.mpn;
    const resistorSpec = inferResistorSpec(role, valueStr);
    const capacitorSpec = role === "capacitor" ? parseCapacitanceUf(valueStr) : undefined;

    const comp: ComponentContract = {
      designator: sc.designator,
      schematicPrimitiveId: sc.primitiveId,
      role,
      mpn: {
        observed: sc.mpn || sc.name,
        evidence: [],
      },
      lcscPartNumber: {
        observed: sc.lcsc,
        evidence: [],
      },
      footprintName: {
        observed: sc.footprint,
        evidence: [],
      },
      valueText: {
        observed: valueStr,
        evidence: [],
      },
      resistorSpec,
      capacitorSpec,
      regulatorSpec:
        role === "ldo"
          ? /ME6211/i.test(labelForRole)
            ? {
                topology: "LDO",
                vinMinV: 2.0,
                vinMaxV: 6.0,
                voutV: 3.3,
                dropoutV: 0.25,
                maxOutputCurrentMa: 500,
                minEffectiveOutputCapUf: 1.0,
                thetaJaCPerW: 180,
                maxJunctionTempC: 125,
              }
            : /AP2112/i.test(labelForRole)
              ? {
                  topology: "LDO",
                  vinMinV: 2.5,
                  vinMaxV: 6.5,
                  voutV: 3.3,
                  dropoutV: 0.25,
                  maxOutputCurrentMa: 600,
                  minEffectiveOutputCapUf: 1.0,
                  thetaJaCPerW: 160,
                  maxJunctionTempC: 125,
                }
              : /XC6206/i.test(labelForRole)
                ? {
                    topology: "LDO",
                    vinMinV: 1.8,
                    vinMaxV: 6.0,
                    voutV: 3.3,
                    dropoutV: 0.25,
                    maxOutputCurrentMa: 200,
                    minEffectiveOutputCapUf: 1.0,
                    thetaJaCPerW: 250,
                    maxJunctionTempC: 125,
                  }
                : {
                    topology: "LDO",
                    vinMinV: 4.5,
                    vinMaxV: 12,
                    voutV: 3.3,
                    dropoutV: 1.1,
                    maxOutputCurrentMa: 800,
                    minEffectiveOutputCapUf: 4.7,
                    thetaJaCPerW: 90,
                    maxJunctionTempC: 125,
                  }
          : undefined,
      mcuSpec:
        role === "mcu"
          ? {
              expectedBoot0Pull: "GND",
              requiresDecouplingPerPowerPin: true,
              maxDecouplingDistanceMm: 3.0,
            }
          : undefined,
      usbSpec:
        role === "usb_c_receptacle"
          ? {
              role: "sink_only",
              hasExternalPdControllerWithIntegratedRd: false,
            }
          : undefined,
      pcbPlacement: pcbMatch
        ? {
            primitiveId: pcbMatch.primitiveId,
            xMil: pcbMatch.x,
            yMil: pcbMatch.y,
            layerId: pcbMatch.layer,
            rotationDeg: pcbMatch.rotation,
            pads: pcbMatch.pads.map((pad) => ({
              padNumber: pad.padNumber,
              netName: pad.net,
              xMil: pad.x,
              yMil: pad.y,
            })),
          }
        : undefined,
      pins,
    };

    components.push(comp);
  }

  // Infer PowerRails & Interfaces automatically from observed nets and components
  const powerRails: PowerRailContract[] = [];
  for (const net of discoveredNets) {
    const up = net.toUpperCase();
    if (up === "VBUS" || up === "+5V" || up === "5V" || up === "VCC_5V") {
      powerRails.push({
        netName: net,
        nominalVoltageV: 5.0,
        tolerancePct: 10,
        maxPeakCurrentMa: 500,
        loadPinRefs: [],
      });
    } else if (up === "3V3" || up === "+3V3" || up === "3.3V" || up === "VCC_3V3" || up === "VDD") {
      powerRails.push({
        netName: net,
        nominalVoltageV: 3.3,
        tolerancePct: 5,
        maxPeakCurrentMa: 350,
        loadPinRefs: [],
      });
    }
  }

  const interfaces: InterfaceContract[] = [];
  const sclNet = [...discoveredNets].find((n) => /SCL/i.test(n));
  const sdaNet = [...discoveredNets].find((n) => /SDA/i.test(n));
  if (sclNet && sdaNet) {
    const vpu = powerRails.find((r) => Math.abs(r.nominalVoltageV - 3.3) < 0.3)?.netName ?? "3V3";
    interfaces.push({
      id: "i2c_bus_0",
      protocol: "I2C",
      nets: { scl: sclNet, sda: sdaNet, vpu },
      parameters: { speedHz: 400_000, estimatedBusCapPf: 120, vpuV: 3.3, volMaxV: 0.4, iolMa: 3 },
      evidence: [],
    });
  }

  const traces: PcbTraceSegment[] = raw.pcbTraces.map((t) => ({
    id: t.id,
    netName: t.net,
    layerId: t.layer,
    widthMil: t.width,
    startXMil: t.startX,
    startYMil: t.startY,
    endXMil: t.endX,
    endYMil: t.endY,
  }));

  const vias: PcbViaPrimitive[] = raw.pcbVias.map((v) => ({
    id: v.id,
    netName: v.net,
    xMil: v.x,
    yMil: v.y,
    holeDiameterMil: v.holeDiameter,
    diameterMil: v.diameter,
  }));

  const minTrackWidthMil =
    traces.length > 0 ? Math.min(...traces.map((t) => t.widthMil)) : undefined;

  return {
    schemaVersion: "0.1.0",
    projectName: raw.projectName,
    projectPath,
    mode: "diagnosis_eco",
    boardConstraints: {
      layers: 2,
      copperWeightOz: 1,
      ambientTempC: 25,
    },
    powerRails,
    interfaces,
    components,
    pcbPhysical: {
      outlineBoundsMil: raw.outlineBoundsMil,
      traces,
      vias,
      differentialPairs: [],
      dfm: {
        minTrackWidthMil,
        unroutedRatlineCount: raw.nativePcb ? raw.nativePcb.ratlines : raw.ratlineCount,
        nativeSchDrcErrorCount: raw.schDrcViolations.length,
        nativePcbDrcErrorCount: raw.nativePcb ? raw.nativePcb.totalCount : raw.pcbDrcViolationCount,
      },
    },
    violations: [],
    proposedEcoPlan: [],
  };
}

export interface ExtractLiveProjectOptions {
  requireBothDocs?: boolean;
  includeSchWarnings?: boolean;
}

/**
 * Connects to an active headless JLCEDA session with an opened project and extracts full schematic + PCB state.
 */
export async function extractLiveProjectContract(
  adapter: LcedaCliAdapter,
  sessionId: string,
  projectPath?: string,
  options: ExtractLiveProjectOptions = {}
): Promise<{ contract: HardwareContractDocument; raw: RawLiveExtraction }> {
  const res = await adapter.invokeCode<RawLiveExtraction>(
    sessionId,
    `
    function waitMs(ms) {
      return new Promise((resolve) => eda.sys_Timer.setTimeoutTimer('vb-pr-' + Math.random(), ms, resolve));
    }
    ${READ_FINITE_STATE_JS_FN}
    ${READ_NATIVE_PCB_CHECK_JS_FN}

    const requireBothDocs = Boolean(__CLI__.args?.requireBothDocs);
    if (eda.dmt_Project?.waitForReady) {
      await eda.dmt_Project.waitForReady().catch(() => null);
    }
    let pages = [];
    let pcbs = [];
    for (let attempt = 0; attempt < 15; attempt++) {
      pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo().catch(() => [])) || [];
      pcbs = (await eda.dmt_Pcb.getAllPcbsInfo().catch(() => [])) || [];
      if (pages.length > 0 && pcbs.length > 0) break;
      await waitMs(800);
    }
    const proj = await eda.dmt_Project.getCurrentProjectInfo().catch(() => null);
    const schPageUuid = pages?.[0]?.uuid || proj?.data?.[0]?.schematic?.page?.[0]?.uuid || null;
    const pcbUuid = pcbs?.[0]?.uuid || proj?.data?.[0]?.pcb?.uuid || null;
    if (requireBothDocs && (!schPageUuid || !pcbUuid)) {
      throw new Error('MISSING_REQUIRED_DOCUMENTS: schPageUuid=' + String(schPageUuid) + ' pcbUuid=' + String(pcbUuid));
    }
    if (!schPageUuid && !pcbUuid) {
      throw new Error('No schematic page or PCB document found in current project');
    }

    const schComponents = [];
    let protelNetlistText = '';
    const schDrcViolations = [];

    if (schPageUuid) {
      const schTab = await eda.dmt_EditorControl.openDocument(schPageUuid);
      if (schTab) {
        await eda.dmt_EditorControl.waitForDocumentReady(schTab, 30000);
      }
      if (
        requireBothDocs &&
        typeof eda.sch_Document?.waitForAllDocsConsistent !== 'function'
      ) {
        throw new Error('SCH_CONSISTENCY_BARRIER_API_MISSING');
      }
      if (eda.sch_Document?.waitForAllDocsConsistent) {
        let consistentOk = false;
        let lastCons = null;
        for (let cAttempt = 0; cAttempt < 3; cAttempt++) {
          lastCons = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 30000 });
          if (lastCons && lastCons.ok === true) {
            consistentOk = true;
            break;
          }
          await waitMs(1000);
        }
        if (!consistentOk && requireBothDocs) {
          throw new Error('SCH_CONSISTENCY_BARRIER_FAILED: ' + JSON.stringify(lastCons));
        }
      }

      const allComps = await eda.sch_PrimitiveComponent.getAll();
      if (!Array.isArray(allComps)) {
        throw new Error('SCH_COMPONENTS_UNAVAILABLE');
      }
      for (const c of allComps) {
        const pid = c.getState_PrimitiveId();
        const des = c.getState_Designator ? (c.getState_Designator() || '') : '';
        const ctype = c.getState_ComponentType ? (c.getState_ComponentType() || '') : '';
        const other = (c.getState_OtherProperty ? c.getState_OtherProperty() : {}) || {};
        const dedicatedName = c.getState_Name ? (c.getState_Name() || '') : '';
        const dedicatedMpn = c.getState_ManufacturerId ? (c.getState_ManufacturerId() || '') : '';
        const dedicatedLcsc = c.getState_SupplierId ? (c.getState_SupplierId() || '') : '';
        let pins = [];
        if (des && ctype !== 'sheet' && ctype !== 'netflag') {
          const rawPins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
          if (!Array.isArray(rawPins)) {
            throw new Error('SCH_PINS_UNAVAILABLE: ' + des);
          }
          pins = rawPins.map((p) => {
            const pinNumber = String(p.getState_PinNumber ? p.getState_PinNumber() : (p.pinNumber ?? ''));
            return {
              pinNumber,
              pinName: String(p.getState_PinName ? p.getState_PinName() : (p.pinName ?? '')),
              net: String(p.getState_Net ? (p.getState_Net() || '') : (p.net ?? '')),
              x: readFiniteState(p, 'getState_X', des + '.' + pinNumber + '.x'),
              y: readFiniteState(p, 'getState_Y', des + '.' + pinNumber + '.y'),
              noConnected:
                typeof p.getState_NoConnected === 'function'
                  ? p.getState_NoConnected()
                  : p.noConnected,
            };
          });
        }

        schComponents.push({
          primitiveId: pid,
          designator: String(des),
          componentType: String(ctype),
          name: String(dedicatedName || other['Name'] || other['Device'] || ''),
          value: String(other['Value'] || dedicatedName || ''),
          mpn: String(dedicatedMpn || other['Manufacturer Part'] || dedicatedName || ''),
          lcsc: String(dedicatedLcsc || other['Supplier Part'] || ''),
          footprint: String(other['FootprintName'] || other['Footprint'] || ''),
          pins,
        });
      }

      const netFile = await eda.sch_ManufactureData.getNetlistFile('VERIBOARD_NET', 'Protel2');
      if (!netFile || typeof netFile.text !== 'function') {
        throw new Error('SCH_NETLIST_UNAVAILABLE');
      }
      protelNetlistText = await netFile.text();

      const rawSchDrc = await eda.sch_Drc.check(true, false, true);
      if (!Array.isArray(rawSchDrc)) {
        throw new Error('SCH_DRC_UNAVAILABLE');
      }
      for (const item of rawSchDrc) {
        const severity = String(item.errorType || item.type || '');
        if (!__CLI__.args?.includeSchWarnings && severity.toLowerCase().includes('warn')) continue;
        schDrcViolations.push({
          rule: String(item.rule || item.errorObjType || 'SCH_DRC'),
          type: severity,
          detail: JSON.stringify(item).slice(0, 240),
        });
      }
    }

    const pcbComponents = [];
    const pcbTraces = [];
    const pcbVias = [];
    let outlineBoundsMil = undefined;
    let ratlineCount = -1;
    let pcbDrcViolationCount = -1;
    let nativePcb = null;

    if (pcbUuid) {
      const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
      if (pcbTab) {
        await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 30000);
      }
      await waitMs(2000);

      try {
        const polylines = await eda.pcb_PrimitivePolyline.getAll();
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const pl of polylines || []) {
          const lyr = Number(pl.getState_Layer ? pl.getState_Layer() : 0);
          if (lyr !== 11) continue;
          const poly = pl.getState_Polygon ? pl.getState_Polygon() : null;
          if (!poly) continue;
          let rawSrc = null;
          if (typeof poly.getSource === 'function') {
            rawSrc = await Promise.resolve(poly.getSource()).catch(() => null);
          }
          if (!rawSrc && typeof poly.discretize === 'function') {
            rawSrc = await Promise.resolve(poly.discretize()).catch(() => null);
          }
          if (!rawSrc && eda.pcb_MathPolygon?.discretize) {
            rawSrc = await Promise.resolve(eda.pcb_MathPolygon.discretize(poly)).catch(() => null);
          }
          rawSrc = rawSrc || poly.polygonSource || poly.path || poly.polygon || poly;
          if (Array.isArray(rawSrc)) {
            if (rawSrc.some((el) => typeof el === 'number')) {
              let k = 0;
              while (k < rawSrc.length) {
                if (typeof rawSrc[k] === 'string') {
                  k += 1;
                  continue;
                }
                const vx = Number(rawSrc[k]);
                const vy = Number(rawSrc[k + 1]);
                if (Number.isFinite(vx) && Number.isFinite(vy)) {
                  if (vx < minX) minX = vx;
                  if (vx > maxX) maxX = vx;
                  if (vy < minY) minY = vy;
                  if (vy > maxY) maxY = vy;
                }
                k += 2;
              }
            } else {
              for (const item of rawSrc) {
                const vx = Array.isArray(item) ? Number(item[0]) : Number(item?.x);
                const vy = Array.isArray(item) ? Number(item[1]) : Number(item?.y);
                if (Number.isFinite(vx) && Number.isFinite(vy)) {
                  if (vx < minX) minX = vx;
                  if (vx > maxX) maxX = vx;
                  if (vy < minY) minY = vy;
                  if (vy > maxY) maxY = vy;
                }
              }
            }
          }
        }
        if (Number.isFinite(minX) && Number.isFinite(maxX) && maxX > minX && maxY > minY) {
          outlineBoundsMil = { minX, minY, maxX, maxY };
        }
      } catch (_) {}

      const rawPcbComps = await eda.pcb_PrimitiveComponent.getAll();
      if (!Array.isArray(rawPcbComps)) {
        throw new Error('PCB_COMPONENTS_UNAVAILABLE');
      }
      for (const pc of rawPcbComps) {
        const pid = pc.getState_PrimitiveId();
        const des = String(pc.getState_Designator ? (pc.getState_Designator() || '') : '');
        const compX = readFiniteState(pc, 'getState_X', des + '.x');
        const compY = readFiniteState(pc, 'getState_Y', des + '.y');
        const compRot = readFiniteState(pc, 'getState_Rotation', des + '.rot');
        const compLayer = readFiniteState(pc, 'getState_Layer', des + '.layer');
        const rawPads = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
        if (!Array.isArray(rawPads)) {
          throw new Error('PCB_PADS_UNAVAILABLE: ' + des);
        }
        const pads = rawPads.map((pad) => {
          if (typeof pad.getState_Net !== 'function') {
            throw new Error('PCB_PAD_NET_GETTER_MISSING: ' + des);
          }
          const padNum = String(pad.getState_PadNumber ? pad.getState_PadNumber() : '');
          const px = readFiniteState(pad, 'getState_X', des + '.' + padNum + '.x');
          const py = readFiniteState(pad, 'getState_Y', des + '.' + padNum + '.y');
          return {
            padNumber: padNum,
            net: String(pad.getState_Net ? (pad.getState_Net() || '') : ''),
            x: px,
            y: py,
          };
        });
        pcbComponents.push({
          primitiveId: pid,
          designator: des,
          layer: compLayer,
          x: compX,
          y: compY,
          rotation: compRot,
          pads,
        });
      }

      const rawLines = await eda.pcb_PrimitiveLine.getAll();
      if (!Array.isArray(rawLines)) {
        throw new Error('PCB_LINES_UNAVAILABLE');
      }
      for (const ln of rawLines) {
        const lid = String(ln.getState_PrimitiveId ? ln.getState_PrimitiveId() : 'line');
        const width = readFiniteState(ln, 'getState_LineWidth', lid + '.width');
        const startX = readFiniteState(ln, 'getState_StartX', lid + '.startX');
        const startY = readFiniteState(ln, 'getState_StartY', lid + '.startY');
        const endX = readFiniteState(ln, 'getState_EndX', lid + '.endX');
        const endY = readFiniteState(ln, 'getState_EndY', lid + '.endY');
        const layer = readFiniteState(ln, 'getState_Layer', lid + '.layer');
        if (width <= 0) {
          throw new Error('PCB_LINE_GEOMETRY_INVALID: non-positive track width');
        }
        pcbTraces.push({
          id: lid,
          net: String(ln.getState_Net ? (ln.getState_Net() || '') : ''),
          layer,
          width,
          startX,
          startY,
          endX,
          endY,
        });
      }

      const rawVias = await eda.pcb_PrimitiveVia.getAll();
      if (!Array.isArray(rawVias)) {
        throw new Error('PCB_VIAS_UNAVAILABLE');
      }
      for (const v of rawVias) {
        const vid = String(v.getState_PrimitiveId ? v.getState_PrimitiveId() : 'via');
        const x = readFiniteState(v, 'getState_X', vid + '.x');
        const y = readFiniteState(v, 'getState_Y', vid + '.y');
        const holeDiameter = readFiniteState(v, 'getState_HoleDiameter', vid + '.holeDiameter');
        const diameter = readFiniteState(v, 'getState_Diameter', vid + '.diameter');
        if (holeDiameter <= 0 || diameter <= holeDiameter) {
          throw new Error('PCB_VIA_GEOMETRY_INVALID: invalid via dimensions');
        }
        pcbVias.push({
          id: vid,
          net: String(v.getState_Net ? (v.getState_Net() || '') : ''),
          x,
          y,
          holeDiameter,
          diameter,
        });
      }

      nativePcb = await readNativePcbCheck();
      ratlineCount = nativePcb.ratlines;
      pcbDrcViolationCount = nativePcb.totalCount;
    }

    const refreshedProj = (await eda.dmt_Project.getCurrentProjectInfo().catch(() => null)) || proj;
    return {
      projectName: refreshedProj?.friendlyName || refreshedProj?.name || 'UntitledProject',
      projectUuid: refreshedProj?.uuid || '',
      schPageUuid,
      pcbUuid,
      schComponents,
      protelNetlistText,
      schDrcViolations,
      pcbComponents,
      pcbTraces,
      pcbVias,
      outlineBoundsMil,
      ratlineCount,
      pcbDrcViolationCount,
      nativePcb,
    };
    `,
    {
      args: {
        requireBothDocs: Boolean(options.requireBothDocs),
        includeSchWarnings: options.includeSchWarnings === true,
      },
      timeoutMs: 180_000,
    }
  );

  if (!res.ok) {
    throw new Error(`Live project extraction failed: ${res.error.message}`);
  }
  return {
    raw: res.value,
    contract: buildContractFromRawExtraction(res.value, projectPath),
  };
}

/**
 * Offline disk inspection of an `.eprj3` project folder: enumerates `.esch2` and `.epcb2` files and counts live V3 atoms.
 */
export async function inspectOfflineEprj3Folder(projectDir: string): Promise<{
  projectName: string;
  esch2Files: string[];
  epcb2Files: string[];
  docTypeCounts: Record<string, number>;
  liveAtomCount: number;
}> {
  const esch2Files: string[] = [];
  const epcb2Files: string[] = [];

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full);
      } else if (ent.name.endsWith(".esch2")) {
        esch2Files.push(full);
      } else if (ent.name.endsWith(".epcb2")) {
        epcb2Files.push(full);
      }
    }
  }

  await walk(projectDir);

  const docTypeCounts: Record<string, number> = {};
  let liveAtomCount = 0;

  for (const file of [...esch2Files, ...epcb2Files]) {
    const text = await readFile(file, "utf8");
    const blocks = parseEprj3Stream(text);
    for (const b of blocks) {
      docTypeCounts[b.header.docType] = (docTypeCounts[b.header.docType] ?? 0) + 1;
      liveAtomCount += materializeLiveRecords(b).size;
    }
  }

  return {
    projectName: basename(projectDir),
    esch2Files,
    epcb2Files,
    docTypeCounts,
    liveAtomCount,
  };
}

export * from "./value-parsers.ts";

/**
 * Merges Required engineering obligations (from `intent-compiler` or datasheet binding)
 * onto an Observed live-extracted `HardwareContractDocument` without overwriting observed readback truth.
 */
export function bindRequiredContractToObserved(
  requiredDoc: HardwareContractDocument,
  observedDoc: HardwareContractDocument
): HardwareContractDocument {
  const reqCompByDes = new Map(requiredDoc.components.map((c) => [c.designator, c]));

  const mergedComponents: ComponentContract[] = observedDoc.components.map((obsComp) => {
    const reqComp = reqCompByDes.get(obsComp.designator);
    if (!reqComp) return obsComp;

    const reqPinByNum = new Map(reqComp.pins.map((p) => [p.pinNumber, p]));
    const mergedPins: PinContract[] = obsComp.pins.map((obsPin) => {
      const reqPin = reqPinByNum.get(obsPin.pinNumber);
      if (!reqPin) return obsPin;
      return {
        ...obsPin,
        datasheetFunction: reqPin.datasheetFunction ?? obsPin.datasheetFunction,
        electricalType:
          reqPin.electricalType !== "digital_bidir" ? reqPin.electricalType : obsPin.electricalType,
        voltageDomainV: reqPin.voltageDomainV ?? obsPin.voltageDomainV,
        requiresThermalPadGnd: reqPin.requiresThermalPadGnd ?? obsPin.requiresThermalPadGnd,
        connectedNet: {
          required: reqPin.connectedNet.required,
          observed: obsPin.connectedNet.observed,
          proposed: obsPin.connectedNet.proposed,
          evidence: [...reqPin.connectedNet.evidence, ...obsPin.connectedNet.evidence],
        },
      };
    });

    return {
      ...obsComp,
      role: reqComp.role,
      mpn: {
        required: reqComp.mpn.required,
        observed: obsComp.mpn.observed,
        evidence: [...reqComp.mpn.evidence, ...obsComp.mpn.evidence],
      },
      lcscPartNumber: {
        required: reqComp.lcscPartNumber.required,
        observed: obsComp.lcscPartNumber.observed,
        evidence: [...reqComp.lcscPartNumber.evidence, ...obsComp.lcscPartNumber.evidence],
      },
      footprintName: {
        required: reqComp.footprintName.required,
        observed: obsComp.footprintName.observed,
        evidence: [...reqComp.footprintName.evidence, ...obsComp.footprintName.evidence],
      },
      valueText: {
        required: reqComp.valueText.required,
        observed: obsComp.valueText.observed,
        evidence: [...reqComp.valueText.evidence, ...obsComp.valueText.evidence],
      },
      assemblyTier: reqComp.assemblyTier ?? obsComp.assemblyTier,
      stockCount: reqComp.stockCount ?? obsComp.stockCount,
      unitPriceRmb: reqComp.unitPriceRmb ?? obsComp.unitPriceRmb,
      maxCurrentDrawMa: reqComp.maxCurrentDrawMa ?? obsComp.maxCurrentDrawMa,
      resistorSpec: obsComp.resistorSpec ?? reqComp.resistorSpec,
      capacitorSpec: obsComp.capacitorSpec ?? reqComp.capacitorSpec,
      regulatorSpec: reqComp.regulatorSpec ?? obsComp.regulatorSpec,
      mcuSpec: reqComp.mcuSpec ?? obsComp.mcuSpec,
      usbSpec: reqComp.usbSpec ?? obsComp.usbSpec,
      pins: mergedPins,
    };
  });

  // Merge power rail peak/continuous budgets from required contract
  const reqRailByNet = new Map(requiredDoc.powerRails.map((r) => [r.netName, r]));
  const mergedRails: PowerRailContract[] = observedDoc.powerRails.map((obsRail) => {
    const reqRail = reqRailByNet.get(obsRail.netName);
    return reqRail ? { ...obsRail, ...reqRail } : obsRail;
  });
  for (const reqRail of requiredDoc.powerRails) {
    if (!mergedRails.some((r) => r.netName === reqRail.netName)) {
      mergedRails.push(reqRail);
    }
  }

  return {
    ...observedDoc,
    boardConstraints: {
      ...observedDoc.boardConstraints,
      ...requiredDoc.boardConstraints,
    },
    powerRails: mergedRails,
    interfaces: requiredDoc.interfaces.length > 0 ? requiredDoc.interfaces : observedDoc.interfaces,
    components: mergedComponents,
    requirements: requiredDoc.requirements,
  };
}

export interface DecouplingE06AuditSpec {
  capDesignator: string;
  icDesignator: string;
  icPowerPadNumber: string;
  capPowerPadNumber: string;
  maxE06Mm: number;
}

export interface RawSynthesisAuditOptions {
  requiredPowerWidthsMil?: Readonly<Record<string, number>>;
  decouplingSnaps?: readonly DecouplingE06AuditSpec[];
}

export interface RawSynthesisAuditResult {
  componentSetPassed: boolean;
  netBindingsPassed: boolean;
  powerWidthPassed: boolean;
  e06Passed: boolean;
  measuredMaxE06Mm: number;
  diagnostics: string[];
}

function defaultRequiredExternalWidthMil(
  targetCurrentMa: number,
  copperWeightOz: number,
  tempRiseC = 10
): number {
  const k = 0.048;
  const targetAmps = targetCurrentMa / 1000;
  const thicknessMil = 1.378 * copperWeightOz;
  const areaNeeded = Math.pow(
    targetAmps / (k * Math.pow(tempRiseC, 0.44)),
    1 / 0.725
  );
  return Math.ceil(areaNeeded / thicknessMil);
}

/**
 * Independent pre-merge verification of raw schematic and PCB readback against a required synthesis contract.
 *
 * - Never falls back from SCH pin/Protel2 nets to PCB pad nets (preventing PCB data from masking missing SCH wiring).
 * - Rejects duplicate or unexpected extra designators on either SCH or PCB, and rejects multi-pad net disagreements.
 * - Independently verifies live post-readback pad-to-pad E06 decoupling distances and IPC-2221 copper trace widths.
 */
export function auditRawSynthesisReadback(
  requiredContract: HardwareContractDocument,
  raw: RawLiveExtraction,
  options: RawSynthesisAuditOptions = {}
): RawSynthesisAuditResult {
  const diagnostics: string[] = [];
  const protel = parseProtel2PinNets(raw.protelNetlistText);

  const realSchComps = raw.schComponents.filter(
    (c) =>
      Boolean(c.designator) &&
      c.componentType !== "sheet" &&
      c.componentType !== "netflag"
  );
  const realPcbComps = raw.pcbComponents.filter((c) => Boolean(c.designator));

  const rawSchByDes = new Map<string, (typeof realSchComps)[number]>();
  const rawPcbByDes = new Map<string, (typeof realPcbComps)[number]>();
  let componentSetPassed = true;

  for (const sc of realSchComps) {
    if (rawSchByDes.has(sc.designator)) {
      componentSetPassed = false;
      diagnostics.push(`Duplicate schematic designator: ${sc.designator}`);
    } else {
      rawSchByDes.set(sc.designator, sc);
    }
  }
  for (const pc of realPcbComps) {
    if (rawPcbByDes.has(pc.designator)) {
      componentSetPassed = false;
      diagnostics.push(`Duplicate PCB designator: ${pc.designator}`);
    } else {
      rawPcbByDes.set(pc.designator, pc);
    }
  }

  const requiredDesSet = new Set(requiredContract.components.map((c) => c.designator));
  for (const des of rawSchByDes.keys()) {
    if (!requiredDesSet.has(des)) {
      componentSetPassed = false;
      diagnostics.push(`Unexpected extra schematic component: ${des}`);
    }
  }
  for (const des of rawPcbByDes.keys()) {
    if (!requiredDesSet.has(des)) {
      componentSetPassed = false;
      diagnostics.push(`Unexpected extra PCB component: ${des}`);
    }
  }

  let netBindingsPassed = true;
  for (const reqComp of requiredContract.components) {
    const schComp = rawSchByDes.get(reqComp.designator);
    const pcbComp = rawPcbByDes.get(reqComp.designator);
    if (!schComp || !pcbComp) {
      componentSetPassed = false;
      netBindingsPassed = false;
      diagnostics.push(
        `Missing component in raw SCH or PCB readback: ${reqComp.designator}`
      );
      continue;
    }

    const reqLcsc = reqComp.lcscPartNumber.required?.trim().toUpperCase() ?? "";
    const obsLcsc = schComp.lcsc.trim().toUpperCase();
    if (reqLcsc && obsLcsc !== reqLcsc) {
      componentSetPassed = false;
      diagnostics.push(
        `${reqComp.designator} LCSC mismatch: required=${reqLcsc}, observed=${obsLcsc}`
      );
    }

    for (const reqPin of reqComp.pins) {
      const expectedNet = reqPin.connectedNet.required?.trim() ?? "";
      if (reqPin.electricalType === "nc") {
        const ref = `${reqComp.designator}.${reqPin.pinNumber}`;
        const schPins = schComp.pins.filter(
          (p) => p.pinNumber === reqPin.pinNumber
        );
        const padId = reqPin.padNumber || reqPin.pinNumber;
        const pads = pcbComp.pads.filter((p) => p.padNumber === padId);
        const exported = (protel.get(ref) ?? "").trim();

        if (
          expectedNet !== "" ||
          schPins.length === 0 ||
          pads.length === 0 ||
          exported !== "" ||
          schPins.some((p) => p.noConnected !== true || p.net.trim() !== "") ||
          pads.some((p) => p.net.trim() !== "")
        ) {
          netBindingsPassed = false;
          diagnostics.push(
            `NC binding violation: ${ref} SCH=[${schPins.map((p) => p.net)}] ` +
            `Protel='${exported}' PCB=[${pads.map((p) => p.net)}]`
          );
        }
        continue;
      }
      if (!expectedNet) continue;

      // 1. Strictly independent raw SCH verification (pin.net + Protel2 netlist; NEVER PCB pads)
      const matchingSchPins = schComp.pins.filter(
        (p) => p.pinNumber === reqPin.pinNumber
      );
      const exported = (
        protel.get(`${reqComp.designator}.${reqPin.pinNumber}`) ?? ""
      ).trim();

      if (matchingSchPins.length === 0) {
        netBindingsPassed = false;
        diagnostics.push(
          `SCH pin missing: ${reqComp.designator}.${reqPin.pinNumber}`
        );
      } else {
        const directNets = matchingSchPins
          .map((p) => p.net.trim())
          .filter(Boolean);
        const hasAnySchEvidence = directNets.length > 0 || Boolean(exported);
        const directMismatch = directNets.some((n) => n !== expectedNet);
        const exportedMismatch = Boolean(exported) && exported !== expectedNet;
        if (!hasAnySchEvidence || directMismatch || exportedMismatch) {
          netBindingsPassed = false;
          diagnostics.push(
            `SCH net mismatch on ${reqComp.designator}.${reqPin.pinNumber}: direct=[${directNets.join(",")}], protel='${exported}', expected='${expectedNet}'`
          );
        }
      }

      // 2. Strictly independent raw PCB pad verification across all matching pad instances
      const padId = reqPin.padNumber || reqPin.pinNumber;
      const matchingPads = pcbComp.pads.filter((p) => p.padNumber === padId);
      if (matchingPads.length === 0) {
        netBindingsPassed = false;
        diagnostics.push(`PCB pad missing: ${reqComp.designator}.${padId}`);
      } else if (matchingPads.some((p) => p.net.trim() !== expectedNet)) {
        netBindingsPassed = false;
        diagnostics.push(
          `PCB pad net mismatch on ${reqComp.designator}.${padId}: pads=[${matchingPads.map((p) => p.net.trim()).join(",")}], expected='${expectedNet}'`
        );
      }
    }
  }

  // 3. Independent E06 pad-to-pad decoupling distance verification on persisted PCB pads
  let e06Passed = true;
  let measuredMaxE06Mm = 0;
  for (const snap of options.decouplingSnaps ?? []) {
    const icPcb = rawPcbByDes.get(snap.icDesignator);
    const capPcb = rawPcbByDes.get(snap.capDesignator);
    const icPad = icPcb?.pads.find((p) => p.padNumber === snap.icPowerPadNumber);
    const capPad = capPcb?.pads.find(
      (p) => p.padNumber === snap.capPowerPadNumber
    );
    if (!icPad || !capPad) {
      e06Passed = false;
      diagnostics.push(
        `Missing E06 pad readback for ${snap.icDesignator}.${snap.icPowerPadNumber} <-> ${snap.capDesignator}.${snap.capPowerPadNumber}`
      );
      continue;
    }
    const actualMm = Math.hypot(capPad.x - icPad.x, capPad.y - icPad.y) * 0.0254;
    if (!Number.isFinite(actualMm) || actualMm > snap.maxE06Mm + 0.001) {
      e06Passed = false;
      diagnostics.push(
        `E06 readback distance ${actualMm.toFixed(3)}mm > limit ${snap.maxE06Mm}mm for ${snap.capDesignator} <-> ${snap.icDesignator}.${snap.icPowerPadNumber}`
      );
    }
    if (Number.isFinite(actualMm) && actualMm > measuredMaxE06Mm) {
      measuredMaxE06Mm = actualMm;
    }
  }

  // 4. Independent IPC-2221 copper trace width verification on raw PCB lines
  let powerWidthPassed = true;
  for (const rail of requiredContract.powerRails) {
    const requiredMil =
      options.requiredPowerWidthsMil?.[rail.netName] ??
      defaultRequiredExternalWidthMil(
        rail.maxPeakCurrentMa,
        requiredContract.boardConstraints.copperWeightOz,
        10
      );
    const segments = raw.pcbTraces.filter(
      (t) => t.net === rail.netName && (t.layer === 1 || t.layer === 2)
    );
    if (!Number.isFinite(requiredMil) || requiredMil <= 0 || segments.length === 0) {
      powerWidthPassed = false;
      diagnostics.push(
        `Power rail '${rail.netName}' has ${segments.length} copper segments on layers 1/2 (required >= ${requiredMil}mil)`
      );
      continue;
    }
    const narrowSeg = segments.find(
      (t) => !Number.isFinite(t.width) || t.width + WIDTH_EPS_MIL < requiredMil
    );
    if (narrowSeg) {
      powerWidthPassed = false;
      diagnostics.push(
        `Power rail '${rail.netName}' segment ${narrowSeg.id} width ${narrowSeg.width}mil < IPC-2221 required ${requiredMil}mil`
      );
    }
  }

  return {
    componentSetPassed,
    netBindingsPassed,
    powerWidthPassed,
    e06Passed,
    measuredMaxE06Mm: Number(measuredMaxE06Mm.toFixed(3)),
    diagnostics,
  };
}

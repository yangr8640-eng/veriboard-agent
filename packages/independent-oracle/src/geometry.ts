import assert from "node:assert/strict";
import type { PCB, Pad, Stack, XY } from "./core.ts";

export const WIDTH_EPS_MIL = 0.0001;
const finite = (p: XY) => Number.isFinite(p.x) && Number.isFinite(p.y);
const distance = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);

export function copperCenters(s: Stack) {
  assert.equal(s.unit, "mil");
  const layers = [...s.layers].sort((a, b) => a.zIndex - b.zIndex);
  assert.equal(new Set(layers.map((l) => l.layerId)).size, layers.length);
  assert.equal(new Set(layers.map((l) => l.zIndex)).size, layers.length);
  const z = new Map<number, number>();
  let h = 0;
  for (const l of layers) {
    assert(Number.isFinite(l.thickness) && l.thickness >= 0 && Number.isFinite(l.zIndex));
    if (l.kind === "copper") {
      assert(l.thickness > 0);
      z.set(l.layerId, h + l.thickness / 2);
    }
    h += l.thickness;
  }
  assert(Math.abs(h - s.totalThickness) < 0.01, "STACKUP_THICKNESS_MISMATCH");
  assert(z.size === 2 && z.has(1) && z.has(2), "UNSUPPORTED_COPPER_STACK");
  return z;
}

export function xyzDistanceMm(a: Pad, b: Pad, z: Map<number, number>) {
  function center(p: Pad) {
    if (p.layer === 12) {
      assert(p.metallization && p.hole != null, "NON_PLATED_MULTILAYER_PAD");
      return (z.get(1)! + z.get(2)!) / 2;
    }
    const v = z.get(p.layer);
    assert(v !== undefined, "PAD_LAYER_UNKNOWN");
    return v;
  }
  assert(finite(a) && finite(b));
  return Math.hypot(a.x - b.x, a.y - b.y, center(a) - center(b)) * 0.0254;
}

export function copperGraph(p: PCB, s: Stack) {
  const z = copperCenters(s);
  assert.equal(p.unsupportedCopperCount, 0, "UNSUPPORTED_COPPER");
  assert(p.pads.length && p.lines.length, "EMPTY_COPPER");
  type Node = { id: string; net: string; contacts: string[]; layers: number[] };
  const nodes = new Map<string, Node>(),
    edges = new Map<string, Set<string>>();
  function add(n: Node) {
    assert(n.id && !nodes.has(n.id) && typeof n.net === "string" && Array.isArray(n.contacts));
    assert(n.layers.every((l) => z.has(l)));
    nodes.set(n.id, n);
    edges.set(n.id, new Set());
  }
  for (const a of p.pads) {
    assert(finite(a) && a.ref);
    if (a.layer === 12) assert(a.metallization === true && a.hole != null);
    add({ ...a, layers: a.layer === 12 ? [1, 2] : [a.layer] });
  }
  for (const l of p.lines) {
    assert(l.net && finite(l.a) && finite(l.b) && distance(l.a, l.b) > 0, "BAD_LINE");
    assert(Number.isFinite(l.width) && l.width + WIDTH_EPS_MIL >= 5, "DFM_WIDTH");
    add({ ...l, layers: [l.layer] });
  }
  for (const v of p.vias) {
    assert(v.net && finite(v) && v.viaType === 0 && v.blindViaRuleName === "", "UNSUPPORTED_VIA");
    assert(Number.isFinite(v.diameter) && v.holeDiameter > 0 && v.diameter > v.holeDiameter);
    add({ ...v, layers: [1, 2] });
  }
  for (const a of nodes.values())
    for (const id of a.contacts) {
      const b = nodes.get(id);
      assert(b && a.id !== id, `UNKNOWN_CONTACT:${a.id}:${id}`);
      assert(a.net && a.net === b.net, `COPPER_SHORT:${a.id}:${id}`);
      assert(a.layers.some((l) => b.layers.includes(l)), `ILLEGAL_LAYER_BRIDGE:${a.id}:${id}`);
      edges.get(a.id)!.add(id);
      edges.get(id)!.add(a.id);
    }
  function path(from: string, to: string): string[] {
    assert(nodes.has(from) && nodes.has(to), "UNKNOWN_PATH_ENDPOINT");
    const queue = [from],
      prev = new Map<string, string | null>([[from, null]]);
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]!;
      if (id === to) {
        const out: string[] = [];
        for (let k: string | null = id; k !== null; k = prev.get(k)!) out.push(k);
        return out.reverse();
      }
      for (const next of edges.get(id)!)
        if (!prev.has(next)) {
          prev.set(next, id);
          queue.push(next);
        }
    }
    return [];
  }
  const first = new Map<string, string>();
  for (const a of p.pads) {
    if (!a.net) {
      assert.equal(edges.get(a.id)!.size, 0, "NC_COPPER");
      continue;
    }
    if (!first.has(a.net)) first.set(a.net, a.id);
  }
  for (const n of nodes.values())
    if (n.net) {
      const start = first.get(n.net);
      assert(start && path(start, n.id).length, `DISCONNECTED_COPPER:${n.net}:${n.id}`);
    }
  function pad(ref: string) {
    const a = p.pads.filter((x) => x.ref === ref);
    assert.equal(a.length, 1, `AMBIGUOUS_PAD:${ref}`);
    return a[0]!;
  }
  function pair(power: string, ground: string, cp: string, cg: string) {
    const a = pad(power),
      b = pad(ground),
      c = pad(cp),
      d = pad(cg);
    assert(a.net && a.net === c.net && b.net === "GND" && d.net === "GND" && a.net !== "GND");
    const powerPath = path(a.id, c.id),
      returnPath = path(b.id, d.id);
    assert(powerPath.length >= 2 && returnPath.length >= 2, "DECOUPLING_PATH_MISSING");
    return { power, ground, cp, cg, distanceMm: xyzDistanceMm(a, c, z), powerPath, returnPath };
  }
  return { z, path, pad, pair };
}

export function narrowRails(p: PCB, minimum = 10, allowNeck = true) {
  const bad = new Set<string>();
  for (const l of p.lines) {
    if (!["VBUS", "VIN", "5V", "3V3", "GND"].includes(l.net)) continue;
    if (l.width + WIDTH_EPS_MIL >= minimum) continue;
    const local =
      allowNeck &&
      p.pads.some(
        (a) =>
          a.net === l.net &&
          a.layer === l.layer &&
          Math.max(distance(a, l.a), distance(a, l.b)) * 0.0254 <= 2 &&
          p.pads.some(
            (b) =>
              b.id !== a.id &&
              b.layer === a.layer &&
              b.ref.split(".")[0] === a.ref.split(".")[0] &&
              distance(a, b) * 0.0254 <= 1
          )
      );
    if (!local) bad.add(l.net);
  }
  return [...bad];
}

export function auditUntouched(before: PCB, after: PCB, editable: ReadonlySet<string>) {
  const post = new Map(after.parts.map((x) => [x.designator, x]));
  assert.equal(post.size, after.parts.length);
  let checked = 0;
  for (const a of before.parts) {
    if (editable.has(a.designator)) continue;
    const b = post.get(a.designator);
    assert(b, `UNAUTHORIZED_DELETE:${a.designator}`);
    assert(
      a.id === b.id &&
        a.x === b.x &&
        a.y === b.y &&
        a.layer === b.layer &&
        a.rotation === b.rotation,
      `UNTOUCHED_CHANGED:${a.designator}`
    );
    checked++;
  }
  const pre = new Set(before.parts.map((x) => x.designator));
  for (const b of after.parts)
    assert(pre.has(b.designator) || editable.has(b.designator), `UNAUTHORIZED_ADD:${b.designator}`);
  return { checked, maxUntouchedDeltaMil: 0 };
}

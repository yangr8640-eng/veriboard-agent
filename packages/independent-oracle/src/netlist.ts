import assert from "node:assert/strict";

export type XY = { x: number; y: number };
export type SchPin = XY & { ref: string; noConnected: boolean };
export type Port = XY & { name: string; net: string };
export type Wire = { line: number[]; net: string };
export type PadNet = { ref: string; net: string; contacts: string[] };
export interface SchBlob {
  pins: SchPin[];
  ports: Port[];
  wires: Wire[];
  jlc: {
    components: Record<
      string,
      {
        props: Record<string, string>;
        pinInfoMap: Record<string, { number: string; net: string }>;
      }
    >;
  };
}

export function parseProtel(text: string) {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((s) => s.trim());
  assert.equal(lines.shift(), "PROTEL NETLIST 2.0", "PROTEL_HEADER");
  const result = new Map<string, string>(),
    names = new Set<string>();
  let part = false,
    net: string | null = null,
    count = 0;
  for (const s of lines) {
    if (!s) continue;
    if (part) {
      if (s === "]") part = false;
      continue;
    }
    if (s === "[") {
      assert.equal(net, null);
      part = true;
      continue;
    }
    if (s === "(") {
      assert.equal(net, null);
      net = "";
      count = 0;
      continue;
    }
    if (s === ")") {
      assert(net && count > 0, "EMPTY_PROTEL_BLOCK");
      net = null;
      continue;
    }
    assert(net !== null, "PROTEL_OUTSIDE_BLOCK");
    if (net === "") {
      assert(!names.has(s), "DUPLICATE_NET");
      names.add(s);
      net = s;
      continue;
    }
    const token = s.split(/\s+/)[0]!,
      i = token.lastIndexOf("-");
    assert(i > 0 && i < token.length - 1, "BAD_PROTEL_PIN");
    const ref = token.slice(0, i) + "." + token.slice(i + 1);
    assert(!result.has(ref), `DUPLICATE_PROTEL_PIN:${ref}`);
    result.set(ref, net);
    count++;
  }
  assert(!part && net === null && result.size > 0, "PROTEL_TRUNCATED");
  return result;
}

export function canvasNets(s: SchBlob) {
  const key = (p: XY) => {
    assert(Number.isFinite(p.x) && Number.isFinite(p.y), "BAD_SCH_POINT");
    return `${p.x},${p.y}`;
  };
  const parent = new Map<string, string>();
  function root(k: string): string {
    const p = parent.get(k);
    if (!p) return k;
    const r = root(p);
    parent.set(k, r);
    return r;
  }
  function link(a: XY, b: XY) {
    const x = root(key(a)),
      y = root(key(b));
    if (x !== y) parent.set(x, y);
  }
  const paths = s.wires.map((w) => {
    assert(Array.isArray(w.line) && w.line.length >= 4 && w.line.length % 2 === 0);
    return Array.from({ length: w.line.length / 2 }, (_, i) => ({
      x: w.line[2 * i]!,
      y: w.line[2 * i + 1]!,
    }));
  });
  const points: XY[] = [...s.pins, ...s.ports, ...paths.flat()];
  points.forEach(key);
  for (const path of paths)
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!,
        b = path[i]!;
      assert((a.x === b.x) !== (a.y === b.y), "NON_ORTHOGONAL_OR_ZERO_WIRE");
      for (const p of points) {
        if (
          p.x >= Math.min(a.x, b.x) &&
          p.x <= Math.max(a.x, b.x) &&
          p.y >= Math.min(a.y, b.y) &&
          p.y <= Math.max(a.y, b.y)
        )
          link(a, p);
      }
    }
  const labels = new Map<string, string>(),
    wired = new Set<string>();
  function label(p: XY, n: string) {
    const k = root(key(p)),
      old = labels.get(k);
    assert(n.trim() === n && n.length > 0, "EMPTY_NET_LABEL");
    assert(old === undefined || old === n, `SCH_SHORT:${old}:${n}`);
    labels.set(k, n);
  }
  for (const p of s.ports) {
    assert(!p.net || p.name === p.net, "PORT_NAME_NET_MISMATCH");
    label(p, p.name);
  }
  paths.forEach((path, i) => {
    const n = s.wires[i]!.net;
    assert.equal(typeof n, "string");
    if (n) label(path[0]!, n);
    wired.add(root(key(path[0]!)));
  });
  for (const k of wired) assert(labels.has(k), `UNLABELLED_WIRE:${k}`);
  const out = new Map<string, string>(),
    locations = new Set<string>();
  for (const p of s.pins) {
    const k = key(p),
      r = root(k),
      n = labels.get(r) ?? "";
    assert(p.ref && !out.has(p.ref) && !locations.has(k), `DUPLICATE_SCH_PIN:${p.ref}`);
    assert.equal(p.noConnected, !n, `SCH_NC_MISMATCH:${p.ref}`);
    if (p.noConnected) assert(!wired.has(r), `NC_HAS_WIRE:${p.ref}`);
    out.set(p.ref, n);
    locations.add(k);
  }
  assert(out.size > 0, "EMPTY_SCHEMATIC");
  return out;
}

export function verifyFourWay(s: SchBlob, protelText: string, pads: PadNet[]) {
  const canvas = canvasNets(s),
    protel = parseProtel(protelText);
  const jlc = new Map<string, string>(),
    pcb = new Map<string, string>();
  const designators = new Set<string>();
  for (const c of Object.values(s.jlc.components)) {
    const d = c.props.Designator;
    assert(d && !designators.has(d), "DUPLICATE_JLC_COMPONENT");
    designators.add(d);
    for (const [num, p] of Object.entries(c.pinInfoMap)) {
      const ref = d + "." + num;
      assert(p.number === num && typeof p.net === "string" && !jlc.has(ref), ref);
      jlc.set(ref, p.net);
    }
  }
  for (const p of pads) {
    assert(canvas.has(p.ref) && typeof p.net === "string" && Array.isArray(p.contacts), p.ref);
    assert(!pcb.has(p.ref) || pcb.get(p.ref) === p.net, `MULTIPAD_CONFLICT:${p.ref}`);
    if (!p.net) assert.equal(p.contacts.length, 0, `NC_COPPER_CONTACT:${p.ref}`);
    pcb.set(p.ref, p.net);
  }
  assert.equal(jlc.size, canvas.size, "JLC_PIN_COUNT");
  assert.equal(pcb.size, canvas.size, "PCB_PIN_COUNT");
  for (const [ref, n] of canvas) {
    assert.equal(jlc.get(ref), n, `JLC_MISMATCH:${ref}`);
    assert.equal(protel.get(ref), n || undefined, `PROTEL_MISMATCH:${ref}`);
    assert.equal(pcb.get(ref), n, `PCB_MISMATCH:${ref}`);
  }
  for (const ref of protel.keys()) assert(canvas.has(ref), `EXTRA_PROTEL_PIN:${ref}`);
  return canvas;
}

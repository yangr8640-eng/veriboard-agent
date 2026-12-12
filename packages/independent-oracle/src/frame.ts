import assert from "node:assert/strict";
import { verifiedBytes, type BlobReader } from "./evidence.ts";
import type { Frame, Native, PCB, Ref, SchBlob, Stack, TreeEntry, Trial } from "./core.ts";
import { verifyFourWay } from "./netlist.ts";
import { copperGraph } from "./geometry.ts";
import { boardPart } from "./frozen.ts";

export function decode<T>(data: Uint8Array): T {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)) as T;
}
export function treeBytes(entries: TreeEntry[]) {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return Buffer.from(
    JSON.stringify(sorted.map(({ bytes, path, sha256 }) => ({ bytes, path, sha256 })))
  );
}
export function verifyTree(ref: Ref, read: BlobReader) {
  const bytes = verifiedBytes(ref, read),
    files = decode<TreeEntry[]>(bytes);
  assert(Array.isArray(files) && files.length > 0);
  assert(bytes.equals(treeBytes(files)), "NONCANONICAL_TREE");
  assert.equal(new Set(files.map((f) => f.path.toLowerCase())).size, files.length);
  for (const f of files) {
    assert(
      f.path && !/[\\:\0]/.test(f.path) && f.path.split("/").every((v) => v && v !== "." && v !== ".."),
      "UNSAFE_TREE_PATH"
    );
    assert(/^[0-9a-f]{64}$/.test(f.sha256) && Number.isSafeInteger(f.bytes) && f.bytes > 0);
    assert.equal(verifiedBytes(`sha256:${f.sha256}`, read).length, f.bytes);
  }
  for (const ext of [".esch2", ".epcb2", ".eprj3"])
    assert(
      files.some((f) => f.path.endsWith(ext)),
      `TREE_MISSING:${ext}`
    );
  return files;
}

export function assembleBoard(sch: SchBlob, text: string, pcb: PCB, stack: Stack) {
  const nets = verifyFourWay(sch, text, pcb.pads);
  const sku = new Map<string, string>();
  for (const { props } of Object.values(sch.jlc.components)) {
    const d = props.Designator!,
      id = props["Supplier Part"]!;
    assert(d && /^C(?!99)[1-9]\d*$/.test(id) && props["Manufacturer Part"]?.trim(), d);
    const known = boardPart(id);
    assert.equal(props["Manufacturer Part"], known.mpn, `MPN_MISMATCH:${d}:${id}`);
    sku.set(d, id);
  }
  assert.deepEqual(new Set(pcb.parts.map((p) => p.designator)), new Set(sku.keys()));
  assert.equal(pcb.parts.length, sku.size);
  assert.equal(new Set(pcb.parts.map((p) => p.id)).size, sku.size);
  for (const p of pcb.parts)
    assert(
      p.id &&
        [p.x, p.y, p.rotation].every(Number.isFinite) &&
        [1, 2].includes(p.layer) &&
        [...nets.keys()].some((k) => k.startsWith(p.designator + "."))
    );
  const o = pcb.outline;
  assert(
    [o.minX, o.minY, o.maxX, o.maxY].every(Number.isFinite) && o.maxX > o.minX && o.maxY > o.minY
  );
  const geo = copperGraph(pcb, stack);
  function at(d: string, p: string | number) {
    const ref = `${d}.${p}`;
    assert(nets.has(ref), `MISSING_PIN:${ref}`);
    return nets.get(ref)!;
  }
  function list(...ids: string[]) {
    return [...sku].filter(([, id]) => ids.includes(id)).map(([d]) => d);
  }
  function one(...ids: string[]) {
    const a = list(...ids);
    assert.equal(a.length, 1, `EXPECTED_ONE:${ids.join(",")}`);
    return a[0]!;
  }
  return { pcb, stack, sku, nets, at, list, one, geo };
}
export type Board = ReturnType<typeof assembleBoard>;

export function openFrame(f: Frame, t: Trial, phase: Native["phase"], read: BlobReader) {
  assert(f && typeof f.session === "string" && f.session.trim(), "FRAME_MISSING");
  assert(!t.writerSessions.includes(f.session), "REOPEN_REQUIRED");
  const files = verifyTree(f.tree, read);
  const n = decode<Native>(verifiedBytes(f.native, read));
  assert(
    n.runId === t.runId &&
      n.caseId === t.caseId &&
      n.phase === phase &&
      n.session === f.session &&
      n.tree === f.tree,
    "CAPTURE_BINDING"
  );
  assert(n.headless === true && n.readerClosed === true && n.writerClosed === true);
  assert(
    n.writerSessionId !== f.session && !t.writerSessions.includes(f.session),
    "REOPEN_REQUIRED"
  );
  if (phase === "output" && t.writerSessions.length)
    assert(n.writerSessionId === t.writerSessions.at(-1), "WRITER_MISMATCH");
  assert(n.includeSchWarnings === true && Array.isArray(n.sch));
  const p = n.pcb;
  assert(
    p.state === "passed" &&
      p.totalCount === 0 &&
      p.failedItems === 0 &&
      p.strict === true &&
      p.passed === true &&
      p.ratlines === 0 &&
      Array.isArray(p.violations) &&
      !p.violations.length,
    "NATIVE_PCB_FAILED"
  );
  const streams = files.filter((x) => /\.(esch2|epcb2)$/i.test(x.path));
  assert.equal(n.streams.length, streams.length);
  for (const f of streams) {
    const s = n.streams.find((x) => x.path === f.path);
    assert(s && s.passed === true, "STREAM_FAILED");
    const a = s.exemptedAttrStyleCount,
      b = s.exemptedPcbUiCount ?? 0;
    assert(Number.isSafeInteger(a) && Number.isSafeInteger(b));
    assert(
      (s.mode === "strict_clean" && a === 0 && b === 0) ||
        (s.mode === "native_style_compat" && f.path.endsWith(".esch2") && a > 0 && b === 0) ||
        (s.mode === "native_pcb_ui_compat" && f.path.endsWith(".epcb2") && a === 0 && b === 4),
      "INVALID_STREAM_COMPATIBILITY"
    );
  }
  const board = assembleBoard(
    decode<SchBlob>(verifiedBytes(f.sch, read)),
    new TextDecoder("utf-8", { fatal: true }).decode(verifiedBytes(f.protel2, read)),
    decode<PCB>(verifiedBytes(f.pcb, read)),
    decode<Stack>(verifiedBytes(f.stackup, read))
  );
  if (n.sch.length) {
    assert.equal(phase, "input", "SCH_RELEASE_WARNING");
    const usb = board.one("C165948");
    const singleton = ["A5", "B5"].filter((pin) => {
      const net = board.at(usb, pin);
      return (
        net &&
        [...board.nets.values()].filter((x) => x === net).length === 1 &&
        board.geo.pad(`${usb}.${pin}`).contacts.length === 0
      );
    });
    assert(
      n.sch.length <= singleton.length &&
        n.sch.every((x) => x.type === "warn" && x.rule === "SHOWDANDLING"),
      "UNEXPECTED_SCH_WARNING"
    );
  }
  return board;
}

import { createHash } from "node:crypto";
import { deepStrictEqual } from "node:assert/strict";
import type { Frame, Ref } from "./core.ts";

export type BlobReader = (ref: Ref) => Uint8Array | undefined;
const fields = ["tree", "sch", "protel2", "pcb", "native", "stackup"] as const;
export type FrameBytes = Record<(typeof fields)[number], Buffer>;

export function contentRef(data: Uint8Array): Ref {
  return `sha256:${createHash("sha256").update(data).digest("hex")}`;
}

export function verifiedBytes(ref: Ref, read: BlobReader): Buffer {
  if (typeof ref !== "string" || !/^sha256:[0-9a-f]{64}$/.test(ref))
    throw new Error("INVALID_CONTENT_REF");
  const source = read(ref);
  if (!(source instanceof Uint8Array) || !source.byteLength)
    throw new Error(`EVIDENCE_MISSING:${ref}`);
  const data = Buffer.from(source);
  if (contentRef(data) !== ref) throw new Error(`EVIDENCE_DIGEST_MISMATCH:${ref}`);
  return data;
}

export function readPinnedFrame(frame: Frame, pinned: Frame, read: BlobReader): FrameBytes {
  if (!frame || !pinned || typeof frame.session !== "string" || !frame.session.trim())
    throw new Error("FRAME_MISSING");
  const snapshot = { ...frame };
  deepStrictEqual(snapshot, pinned, "UNTRUSTED_FRAME");
  return Object.fromEntries(fields.map((k) => [k, verifiedBytes(snapshot[k], read)])) as FrameBytes;
}

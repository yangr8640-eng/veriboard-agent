/**
 * @veriboard/eprj3-codec
 * Lossless parser, eventual-consistency resolver, and LF-compliant serializer
 * for JLCEDA Pro V3 (.eprj3 / .esch2 / .epcb2 / .epan2) log-document streams.
 */

export interface Eprj3OuterShell {
  type: string;
  id?: string;
  ticket?: number;
}

export interface Eprj3DocHeadPayload {
  docType: string;
  uuid: string;
  client?: string;
  [key: string]: unknown;
}

export interface Eprj3Record {
  lineNumber: number;
  outer: Eprj3OuterShell;
  /** Empty string "" represents atomic record deletion in V3 format (`||""`). */
  payload: Record<string, unknown> | "";
}

export interface Eprj3DocumentBlock {
  header: Eprj3DocHeadPayload;
  headerOuter: Eprj3OuterShell;
  records: Eprj3Record[];
}

export function parseEprj3Line(rawLine: string, lineNumber = 1): Eprj3Record {
  const trimmed = rawLine.trim();
  const withoutTrailingPipe = trimmed.endsWith("|") ? trimmed.slice(0, -1) : trimmed;
  const sepIdx = withoutTrailingPipe.indexOf("||");
  if (sepIdx === -1) {
    throw new Error(`Line ${lineNumber}: missing '||' shell/payload separator`);
  }
  const outerStr = withoutTrailingPipe.slice(0, sepIdx);
  const innerStr = withoutTrailingPipe.slice(sepIdx + 2);

  const outer = JSON.parse(outerStr) as Eprj3OuterShell;
  const parsedInner =
    innerStr === "" || innerStr === '""'
      ? ""
      : (JSON.parse(innerStr) as Record<string, unknown>);
  return {
    lineNumber,
    outer,
    payload: parsedInner,
  };
}

export function serializeEprj3Record(outer: Eprj3OuterShell, payload: Record<string, unknown> | ""): string {
  if (payload === "") {
    return `${JSON.stringify(outer)}|||`;
  }
  return `${JSON.stringify(outer)}||${JSON.stringify(payload)}|`;
}

export function parseEprj3Stream(content: string): Eprj3DocumentBlock[] {
  const blocks: Eprj3DocumentBlock[] = [];
  const lines = content.split(/\r?\n/);
  let currentBlock: Eprj3DocumentBlock | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim();
    if (!line) continue;

    const rec = parseEprj3Line(line, i + 1);
    if (rec.outer.type === "DOCHEAD") {
      if (rec.payload === "") {
        throw new Error(`Line ${i + 1}: DOCHEAD cannot have empty deletion payload`);
      }
      currentBlock = {
        header: rec.payload as Eprj3DocHeadPayload,
        headerOuter: rec.outer,
        records: [],
      };
      blocks.push(currentBlock);
    } else {
      if (!currentBlock) {
        throw new Error(`Line ${i + 1}: encountered record '${rec.outer.type}' before any DOCHEAD`);
      }
      currentBlock.records.push(rec);
    }
  }
  return blocks;
}

/**
 * Applies V3 eventual-consistency compaction rules within a document block:
 * - Same (type, id) keeps the record with the larger `ticket`.
 * - Deleted records (`payload === ""`) remove the active atom from the live snapshot.
 */
export function materializeLiveRecords(block: Eprj3DocumentBlock): Map<string, Eprj3Record> {
  const winners = new Map<string, Eprj3Record>();
  for (const rec of block.records) {
    const key = `${rec.outer.type}::${rec.outer.id ?? "__SINGLETON__"}`;
    const prev = winners.get(key);
    if (!prev || (rec.outer.ticket ?? 0) >= (prev.outer.ticket ?? 0)) {
      winners.set(key, rec);
    }
  }
  const active = new Map<string, Eprj3Record>();
  for (const [key, rec] of winners) {
    if (rec.payload !== "") {
      active.set(key, rec);
    }
  }
  return active;
}

export function serializeEprj3Stream(blocks: Eprj3DocumentBlock[]): string {
  const outLines: string[] = [];
  for (const block of blocks) {
    outLines.push(serializeEprj3Record(block.headerOuter, block.header));
    for (const rec of block.records) {
      outLines.push(serializeEprj3Record(rec.outer, rec.payload));
    }
  }
  // V3 format strictly requires LF (\n), never CRLF
  return `${outLines.join("\n")}\n`;
}

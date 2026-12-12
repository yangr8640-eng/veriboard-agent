import test from "node:test";
import assert from "node:assert/strict";
import {
  parseEprj3Stream,
  materializeLiveRecords,
  serializeEprj3Stream,
} from "../src/index.ts";

test("parseEprj3Stream resolves V3 eventual consistency and atomic deletions", () => {
  const sample = [
    '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"page-001","client":"1"}|',
    '{"type":"META","ticket":1}||{"name":"P1"}|',
    '{"type":"COMPONENT","id":"c001","ticket":2}||{"partId":"R1.1","x":100,"y":200}|',
    '{"type":"COMPONENT","id":"c001","ticket":5}||{"partId":"R1.1","x":400,"y":610}|',
    '{"type":"COMPONENT","id":"c002","ticket":3}||{"partId":"C1.1","x":300,"y":200}|',
    '{"type":"COMPONENT","id":"c002","ticket":4}||""|',
  ].join("\n");

  const blocks = parseEprj3Stream(sample);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.header.docType, "SCH_PAGE");

  const live = materializeLiveRecords(blocks[0]!);
  assert.equal(live.has("COMPONENT::c002"), false, "deleted record c002 must not appear live");

  const c001 = live.get("COMPONENT::c001");
  assert.ok(c001 && c001.payload !== "");
  assert.equal(c001.payload.x, 400, "higher ticket record must win");

  const roundtrip = serializeEprj3Stream(blocks);
  assert.equal(roundtrip.includes("\r\n"), false, "serialized output must strictly use LF");
  assert.equal(parseEprj3Stream(roundtrip).length, 1);
});

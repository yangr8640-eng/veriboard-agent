import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FUNCTIONAL_BLOCKS,
  FUNCTIONAL_BLOCK_MAP,
  getFunctionalBlock,
  listAllUniqueCandidates,
  type BlockPortRole,
} from "../src/index.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = resolve(HERE, "..", "src");

const VALID_PORT_ROLES = new Set<BlockPortRole>([
  "power_in",
  "power_out",
  "gnd",
  "bus",
  "gpio",
  "diff_p",
  "diff_n",
  "analog",
  "passive",
]);

describe("@veriboard/block-library", () => {
  it("contains >= 8 reusable functional blocks (13 total) with unique IDs", () => {
    assert.ok(FUNCTIONAL_BLOCKS.length >= 8, `Expected >= 8 blocks, got ${FUNCTIONAL_BLOCKS.length}`);
    assert.equal(FUNCTIONAL_BLOCKS.length, 13);
    assert.equal(FUNCTIONAL_BLOCK_MAP.size, FUNCTIONAL_BLOCKS.length);
    for (const block of FUNCTIONAL_BLOCKS) {
      assert.equal(getFunctionalBlock(block.id).id, block.id);
    }
  });

  it("enforces valid port roles, non-empty candidates, multi-candidate primary blocks, and valid LCSC IDs", () => {
    let multiCandidatePrimaryBlocks = 0;

    for (const block of FUNCTIONAL_BLOCKS) {
      assert.ok(block.ports.length > 0, `Block ${block.id} must declare ports`);
      for (const port of block.ports) {
        assert.ok(
          VALID_PORT_ROLES.has(port.role),
          `Block ${block.id} port ${port.name} has invalid role ${port.role}`
        );
      }

      assert.ok(block.candidates.length >= 1, `Block ${block.id} must have >= 1 candidate`);
      if (block.role !== "resistor" && block.role !== "capacitor" && block.candidates.length >= 2) {
        multiCandidatePrimaryBlocks++;
      }

      for (const cand of block.candidates) {
        assert.match(cand.lcsc, /^C\d+$/, `Invalid LCSC part number ${cand.lcsc} in ${block.id}`);
        assert.equal(cand.state, "seed", `Initial candidate state must be "seed" for ${cand.lcsc}`);
        assert.ok(
          cand.specSource === "existing_contract" ||
            cand.specSource === "datasheet_cited" ||
            cand.specSource === "pending_datasheet",
          `Invalid specSource on ${cand.lcsc}`
        );
        assert.ok(cand.evidence.length > 0, `Candidate ${cand.lcsc} must carry non-empty evidence`);
        assert.ok(cand.selectors.length > 0, `Candidate ${cand.lcsc} must carry PinSelectors`);
        for (const sel of cand.selectors) {
          assert.ok(sel.evidence.length > 0, `PinSelector ${cand.lcsc}.${sel.logical} must carry evidence`);
        }
        // Pending datasheet parts must not fabricate regulator or inductor specs
        if (cand.specSource === "pending_datasheet") {
          assert.equal(
            cand.regulatorSpec,
            undefined,
            `Pending-datasheet candidate ${cand.lcsc} must not hardcode regulatorSpec`
          );
          assert.equal(
            cand.inductorSpec,
            undefined,
            `Pending-datasheet candidate ${cand.lcsc} must not hardcode inductorSpec`
          );
        }
        if (cand.specSource === "datasheet_cited") {
          assert.ok(
            cand.evidence.some((e) => e.sourceType === "datasheet" && e.documentId.includes("http")),
            `datasheet_cited candidate ${cand.lcsc} must cite official datasheet URL`
          );
        }
      }
    }

    assert.ok(
      multiCandidatePrimaryBlocks >= 2,
      `Expected >= 2 primary-device blocks with >= 2 candidates, got ${multiCandidatePrimaryBlocks}`
    );
    assert.ok(listAllUniqueCandidates().length >= 20);
  });

  it("validates every support rule references declared ports on its owner block and carries evidence", () => {
    for (const block of FUNCTIONAL_BLOCKS) {
      const portNames = new Set(block.ports.map((p) => p.name));
      for (const rule of block.support) {
        assert.ok(rule.evidence.length > 0, `Support rule ${rule.id} missing evidence`);
        assert.ok(rule.ports.length > 0, `Support rule ${rule.id} missing ports`);
        for (const p of rule.ports) {
          assert.ok(
            portNames.has(p),
            `Support rule ${rule.id} on block ${block.id} references undeclared port "${p}"`
          );
        }
        for (const lcsc of rule.candidateIds) {
          assert.match(lcsc, /^C\d+$/, `Support rule ${rule.id} has invalid LCSC ${lcsc}`);
        }
      }
    }
  });

  it("is a pure data package free of designator literals, 32-hex deviceUuids, fs, or jlc-adapter imports", async () => {
    const files = (await readdir(SRC_DIR)).filter((f) => f.endsWith(".ts"));
    assert.ok(files.length >= 4);

    // Match quoted board designators such as "U1", "U2", "C2", "R1", "J1", "USB1", "LED1"
    // (excludes real LCSC IDs which have >= 4 digits, and excludes MPNs with surrounding letters/hyphens)
    const designatorLiteralRe = /["'](?:U|C|R|L|D|J|Q|Y|USB|LED)\d{1,2}["']/g;
    // Match 32-char lowercase hex UUIDs
    const hexUuidRe = /["'][0-9a-f]{32}["']/gi;
    // Pure data check
    const forbiddenImportRe = /from\s+["'](?:node:fs|fs|.*jlc-adapter)/g;

    for (const file of files) {
      const text = await readFile(join(SRC_DIR, file), "utf8");
      const desHits = text.match(designatorLiteralRe) ?? [];
      assert.deepEqual(
        desHits,
        [],
        `Forbidden designator literal(s) found in block-library/src/${file}: ${desHits.join(", ")}`
      );
      const uuidHits = text.match(hexUuidRe) ?? [];
      assert.deepEqual(
        uuidHits,
        [],
        `Forbidden 32-hex UUID literal(s) found in block-library/src/${file}: ${uuidHits.join(", ")}`
      );
      const importHits = text.match(forbiddenImportRe) ?? [];
      assert.deepEqual(
        importHits,
        [],
        `Forbidden I/O or jlc-adapter import found in block-library/src/${file}: ${importHits.join(", ")}`
      );
    }
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createProjectSnapshot,
  restoreProjectSnapshot,
  discardProjectSnapshot,
} from "../src/index.ts";

test("project snapshot and atomic rollback restores corrupted .eprj3 files byte-for-byte", async () => {
  const projDir = await mkdtemp(join(tmpdir(), "vb_proj_"));
  const eschPath = join(projDir, "P1.esch2");
  const originalContent = '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"u1"}|\n';
  await writeFile(eschPath, originalContent, "utf8");

  const snap = await createProjectSnapshot(projDir);
  try {
    // Simulate failed/corrupted ECO write
    await writeFile(eschPath, "CORRUPTED_DATA", "utf8");
    assert.equal(await readFile(eschPath, "utf8"), "CORRUPTED_DATA");

    // Atomic rollback
    await restoreProjectSnapshot(snap);
    assert.equal(await readFile(eschPath, "utf8"), originalContent);
  } finally {
    await discardProjectSnapshot(snap);
    await rm(projDir, { recursive: true, force: true });
  }
});

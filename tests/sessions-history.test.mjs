import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  computeUnifiedDiff,
  createFileSnapshot,
  getChangeHistory,
  getSnapshotDiff,
  rollbackSnapshot,
} from "../src/core/history.mjs";
import { listSessions, upsertSessionLedger } from "../src/core/sessions.mjs";

describe("sessions discovery, unified diff & reversible rollback", () => {
  let tmpRoot;
  let origK53;
  let origGemini;

  before(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "k53-hist-test-"));
    origK53 = process.env.K53_HOME;
    origGemini = process.env.GEMINI_HOME;
    process.env.K53_HOME = join(tmpRoot, "k53");
    process.env.GEMINI_HOME = join(tmpRoot, "gemini");
  });

  after(() => {
    if (origK53 === undefined) delete process.env.K53_HOME;
    else process.env.K53_HOME = origK53;
    if (origGemini === undefined) delete process.env.GEMINI_HOME;
    else process.env.GEMINI_HOME = origGemini;
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("computes unified diff and restores file cleanly on rollback", () => {
    const file = join(tmpRoot, "sample.txt");
    writeFileSync(file, "alpha\nbeta\ngamma\n", "utf8");
    const snapBefore = createFileSnapshot({ sessionId: "s-hist", filePath: file, toolName: "edit_file", phase: "before" });

    writeFileSync(file, "alpha\nbeta-modified\ngamma\ndelta\n", "utf8");
    createFileSnapshot({ sessionId: "s-hist", filePath: file, toolName: "edit_file", phase: "after" });

    const diff = getSnapshotDiff(snapBefore.snapshotId);
    assert.ok(diff.added >= 2);
    assert.ok(diff.removed >= 1);
    assert.ok(diff.unified.includes("-beta"));
    assert.ok(diff.unified.includes("+beta-modified"));

    const hist = getChangeHistory({ sessionId: "s-hist" });
    assert.equal(hist.changes.length, 1);
    assert.equal(hist.changes[0].canRollback, true);

    const rb = rollbackSnapshot(snapBefore.snapshotId);
    assert.equal(rb.ok, true);
    assert.equal(readFileSync(file, "utf8"), "alpha\nbeta\ngamma\n");
  });

  it("computes standalone unified diff correctly", () => {
    const res = computeUnifiedDiff("a\nb\nc", "a\nx\nc", "test.js");
    assert.equal(res.added, 1);
    assert.equal(res.removed, 1);
    assert.ok(res.unified.includes("--- a/test.js"));
  });

  it("discovers native brain transcripts alongside K53 ledgers", async () => {
    const convId = "native-conv-999";
    const logDir = join(process.env.GEMINI_HOME, "antigravity-cli", "brain", convId, ".system_generated", "logs");
    mkdirSync(logDir, { recursive: true });
    writeFileSync(
      join(logDir, "transcript.jsonl"),
      JSON.stringify({ cwd: tmpRoot, userInput: "Zbuduj moduł raportów" }) + "\n",
      "utf8"
    );

    upsertSessionLedger("ledger-conv-1", {
      title: "Sesja z ledgerem",
      workspace: tmpRoot,
      status: "interrupted",
      editsCount: 1,
      verification: { ran: true, passed: true },
    });

    const sessions = await listSessions();
    assert.ok(sessions.some((s) => s.id === convId && s.isResumable));
    assert.ok(sessions.some((s) => s.id === "ledger-conv-1" && s.isResumable));
  });
});

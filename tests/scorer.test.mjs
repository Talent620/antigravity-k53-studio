import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { scoreSession, scoreToGrade } from "../src/core/scorer.mjs";
import { parseMarkdownCheckboxes } from "../src/core/tasks.mjs";

describe("scorer & tasks", () => {
  it("maps score boundaries to grades S/A/B/C/D/F", () => {
    assert.equal(scoreToGrade(100), "S");
    assert.equal(scoreToGrade(95), "S");
    assert.equal(scoreToGrade(85), "A");
    assert.equal(scoreToGrade(72), "B");
    assert.equal(scoreToGrade(58), "C");
    assert.equal(scoreToGrade(40), "D");
    assert.equal(scoreToGrade(25), "F");
  });

  it("gives S/A score and 100% progress for clean verified completed session", () => {
    const res = scoreSession(
      {
        id: "s1",
        status: "completed",
        startedAt: "2026-12-01T10:00:00Z",
        steps: 12,
        editsCount: 2,
        toolCallsCount: 8,
        failedToolsCount: 0,
        maxConsecutiveErrors: 0,
        safetyBlocks: 0,
        snapshotsCount: 2,
        verification: { ran: true, passed: true, staleAfterEdit: false },
        checkpoint: "Done",
      },
      { contextPct: 22, cacheHitRate: 0.55, totalInputTokens: 20000 }
    );

    assert.equal(res.progressPct, 100);
    assert.equal(res.score, 100);
    assert.equal(res.grade, "S");
    assert.equal(res.tips.length, 0);
  });

  it("penalizes unverified edits, loops, and bloated context", () => {
    const res = scoreSession(
      {
        id: "s2",
        status: "active",
        startedAt: "2026-12-01T10:00:00Z",
        steps: 90,
        editsCount: 3,
        toolCallsCount: 15,
        failedToolsCount: 4,
        maxConsecutiveErrors: 3,
        safetyBlocks: 1,
        snapshotsCount: 0,
        verification: { ran: false, passed: false },
      },
      { contextPct: 88, exceeds200k: true, customAgentWarning: true }
    );

    assert.ok(res.score < 50, `Expected low score, got ${res.score}`);
    assert.ok(["D", "F"].includes(res.grade));
    assert.ok(res.tips.length >= 4);
  });

  it("computes progressPct from checklist items when present", () => {
    const checklist = parseMarkdownCheckboxes(`
# Plan
- [x] Krok 1
- [x] Krok 2
- [ ] Krok 3
* [ ] Krok 4
`);
    assert.equal(checklist.length, 4);
    const res = scoreSession({ id: "s3", status: "active", startedAt: "2026-12-01T10:00:00Z" }, {}, checklist);
    assert.equal(res.progressSource, "checklist");
    assert.equal(res.progressPct, 50);
  });
});

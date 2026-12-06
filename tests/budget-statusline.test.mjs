import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { evaluateBudget, extractMetricsFromStatusPayload, getDailySummary } from "../src/core/budget.mjs";
import { getLiveHeartbeatPath } from "../src/core/sessions.mjs";

const STATUSLINE_SCRIPT = new URL("../src/statusline/k53-statusline.mjs", import.meta.url).pathname;

describe("budget & statusLine", () => {
  let tmpRoot;
  let k53Home;
  let geminiHome;
  let origK53;
  let origGemini;

  before(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "k53-status-test-"));
    k53Home = join(tmpRoot, "k53");
    geminiHome = join(tmpRoot, "gemini");
    origK53 = process.env.K53_HOME;
    origGemini = process.env.GEMINI_HOME;
    process.env.K53_HOME = k53Home;
    process.env.GEMINI_HOME = geminiHome;
  });

  after(() => {
    if (origK53 === undefined) delete process.env.K53_HOME;
    else process.env.K53_HOME = origK53;
    if (origGemini === undefined) delete process.env.GEMINI_HOME;
    else process.env.GEMINI_HOME = origGemini;
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("extracts metrics and flags 4x custom agent + critical compaction", () => {
    const metrics = extractMetricsFromStatusPayload({
      conversation_id: "c1",
      agent: { name: "custom-heavy" },
      context_window: {
        total_input_tokens: 140000,
        total_output_tokens: 20000,
        used_percentage: 78.4,
        current_usage: { input_tokens: 40000, cache_read_input_tokens: 60000 },
      },
      quota: {
        "gemini-weekly": { remaining_fraction: 0.42 },
      },
      cost: { total_usd: 0.55 },
    });

    assert.equal(metrics.customAgentWarning, true);
    assert.equal(metrics.cacheHitRate, 0.6);
    assert.equal(metrics.quotaMinRemainingPct, 42);

    const evalRes = evaluateBudget(
      { steps: 20, consecutiveErrors: 0 },
      metrics,
      { budget: { contextWarnPct: 55, contextCriticalPct: 75, warnCustomAgent4x: true, hardStopOnCap: false } }
    );
    assert.equal(evalRes.status, "critical");
    assert.equal(evalRes.compactLevel, "hard");
    assert.ok(evalRes.recommendations.some((r) => r.includes("4×")));
  });

  it("renders ANSI statusLine via stdin, persists heartbeat & handles malformed stdin", () => {
    const samplePayload = {
      conversation_id: "conv-sl-1",
      conversation_title: "Test statusline",
      agent_state: "working",
      terminal_width: 120,
      model: { id: "Gemini 4 Argon", display_name: "Gemini 4 Argon" },
      context_window: {
        total_input_tokens: 25000,
        total_output_tokens: 5000,
        used_percentage: 18.2,
        current_usage: { input_tokens: 10000, cache_read_input_tokens: 15000 },
      },
      quota: { "gemini-weekly": { remaining_fraction: 0.915 } },
    };

    const output = execFileSync("node", [STATUSLINE_SCRIPT], {
      input: JSON.stringify(samplePayload),
      encoding: "utf8",
      env: { ...process.env, K53_HOME: k53Home, GEMINI_HOME: geminiHome },
    });
    assert.ok(output.includes("K53"));
    assert.ok(output.includes("Ocena:"));
    assert.ok(output.includes("91.5%"));

    assert.equal(existsSync(getLiveHeartbeatPath("conv-sl-1")), true);
    const daily = getDailySummary();
    assert.equal(daily.totalTokens, 30000);

    // Malformed stdin must still exit 0 safely
    const fallbackOut = execFileSync("node", [STATUSLINE_SCRIPT], {
      input: "{not-json",
      encoding: "utf8",
      env: { ...process.env, K53_HOME: k53Home, GEMINI_HOME: geminiHome },
    });
    assert.ok(fallbackOut.includes("K53"));
  });
});

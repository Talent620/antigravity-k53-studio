import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const DISPATCHER = new URL("../src/hooks/dispatcher.mjs", import.meta.url).pathname;

describe("safety rules & official Antigravity hook dispatcher", () => {
  let tmpRoot;
  let k53Home;
  let geminiHome;
  let workspaceDir;

  before(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "k53-hooks-test-"));
    k53Home = join(tmpRoot, "k53");
    geminiHome = join(tmpRoot, "gemini");
    workspaceDir = join(tmpRoot, "workspace");
    mkdirSync(workspaceDir, { recursive: true });
    writeFileSync(
      join(workspaceDir, "package.json"),
      JSON.stringify({ name: "sample", scripts: { test: "echo ok" } }),
      "utf8"
    );
  });

  after(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  function runHook(payload) {
    const out = execFileSync("node", [DISPATCHER, "--stdin"], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      env: { ...process.env, K53_HOME: k53Home, GEMINI_HOME: geminiHome },
    });
    return JSON.parse(out.trim());
  }

  it("handles SessionStart once without repeating briefing", () => {
    const first = runHook({
      hookEventName: "SessionStart",
      conversationId: "conv-hook-1",
      cwd: workspaceDir,
      modelName: "Gemini 4 Argon",
      lastUserInput: "Napraw testy",
    });
    assert.ok(Array.isArray(first.injectSteps));
    assert.equal(first.injectSteps.length, 1);

    const second = runHook({
      hookEventName: "SessionStart",
      conversationId: "conv-hook-1",
      cwd: workspaceDir,
    });
    assert.deepEqual(second, {});
  });

  it("blocks destructive commands, asks for risky git commands, and blocks secret leaks on write", () => {
    const denyRes = runHook({
      hookEventName: "PreToolUse",
      conversationId: "conv-hook-1",
      cwd: workspaceDir,
      toolCall: { id: "t1", name: "run_command", args: { CommandLine: "rm -rf /" } },
    });
    assert.equal(denyRes.decision, "deny");

    const askRes = runHook({
      hookEventName: "PreToolUse",
      conversationId: "conv-hook-1",
      cwd: workspaceDir,
      toolCall: { id: "t2", name: "run_command", args: { CommandLine: "git reset --hard HEAD~1" } },
    });
    assert.equal(askRes.decision, "force_ask");

    const fakeGoogleKey = ["AIza", "SyA1234567890abcdefghijklmnopqrstuvwx"].join("");
    const secretBlock = runHook({
      hookEventName: "PreToolUse",
      conversationId: "conv-hook-1",
      cwd: workspaceDir,
      toolCall: {
        id: "t3",
        name: "write_file",
        args: { Path: join(workspaceDir, "config.js"), Content: `const key = "${fakeGoogleKey}";` },
      },
    });
    assert.equal(secretBlock.decision, "deny");
  });

  it("captures before/after snapshots, enforces Stop gate once, and detects error loops", () => {
    const targetFile = join(workspaceDir, "app.js");
    writeFileSync(targetFile, "export const x = 1;\n", "utf8");

    const allowWrite = runHook({
      hookEventName: "PreToolUse",
      conversationId: "conv-hook-2",
      cwd: workspaceDir,
      toolCall: { id: "w1", name: "edit_file", args: { Path: targetFile, Replacement: "export const x = 2;\n" } },
    });
    assert.equal(allowWrite.decision, "allow");

    writeFileSync(targetFile, "export const x = 2;\n", "utf8");
    const postWrite = runHook({
      hookEventName: "PostToolUse",
      conversationId: "conv-hook-2",
      cwd: workspaceDir,
      stepIdx: 1,
      toolCall: { id: "w1", name: "edit_file", args: { Path: targetFile } },
      error: "",
    });
    assert.deepEqual(postWrite, {});

    // Stop bez testow -> powinien wymusic jedna runde weryfikacji
    const stop1 = runHook({
      hookEventName: "Stop",
      conversationId: "conv-hook-2",
      cwd: workspaceDir,
      executionNum: 0,
      terminationReason: "NO_TOOL_CALL",
      fullyIdle: true,
      continuationActive: false,
    });
    assert.equal(stop1.decision, "continue");

    // Gdy continuationActive=true -> zawsze zezwala na zakonczenie
    const stop2 = runHook({
      hookEventName: "Stop",
      conversationId: "conv-hook-2",
      cwd: workspaceDir,
      executionNum: 1,
      terminationReason: "NO_TOOL_CALL",
      fullyIdle: true,
      continuationActive: true,
    });
    assert.equal(stop2.decision, "allow");

    // Symulacja 3 identycznych bledow -> PreInvocation wstrzykuje ostrzezenie anty-petli
    for (let i = 0; i < 3; i++) {
      runHook({
        hookEventName: "PostToolUse",
        conversationId: "conv-hook-2",
        cwd: workspaceDir,
        stepIdx: 2 + i,
        toolCall: { id: `e${i}`, name: "run_command", args: { CommandLine: "npm test" } },
        error: "exit status 1: missing foo",
      });
    }
    const preInv = runHook({
      hookEventName: "PreInvocation",
      conversationId: "conv-hook-2",
      cwd: workspaceDir,
      invocationNum: 4,
      initialNumSteps: 5,
    });
    assert.ok(Array.isArray(preInv.injectSteps));
    assert.ok(preInv.injectSteps.some((s) => s.systemMessage?.systemMessage?.includes("Anti-Loop")));
  });
});

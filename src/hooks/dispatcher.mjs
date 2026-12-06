#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPaths } from "../lib/paths.mjs";
import { appendJsonl, ensureDir, readJson } from "../lib/storage.mjs";
import { loadConfig } from "../lib/config.mjs";
import { evaluateCommandSafety, evaluateWriteSafety, isVerificationCommand } from "./safety-rules.mjs";
import { createFileSnapshot } from "../core/history.mjs";
import { getLiveHeartbeatPath, loadSessionLedger, upsertSessionLedger } from "../core/sessions.mjs";
import { getTasks, syncTasksFromArtifacts } from "../core/tasks.mjs";
import { scoreSession } from "../core/scorer.mjs";
import { evaluateBudget } from "../core/budget.mjs";

function logHookError(err) {
  try {
    const { hooksLogFile } = getPaths();
    ensureDir(join(hooksLogFile, ".."));
    appendFileSync(hooksLogFile, `[${new Date().toISOString()}] ${err?.stack || err}\n`, "utf8");
  } catch {
    // ignore logging failure
  }
}

function readStdinSync() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function workspaceHasTestRunner(cwd) {
  if (!cwd || !existsSync(cwd)) return false;
  const pkgPath = join(cwd, "package.json");
  if (existsSync(pkgPath)) {
    const pkg = readJson(pkgPath, {});
    const scripts = pkg?.scripts || {};
    if (scripts.test || scripts.lint || scripts.build || scripts.check) {
      return true;
    }
  }
  for (const marker of ["pytest.ini", "pyproject.toml", "Cargo.toml", "go.mod", "Makefile"]) {
    if (existsSync(join(cwd, marker))) return true;
  }
  return false;
}

function normalizeErrorSignature(errMsg) {
  return String(errMsg || "")
    .trim()
    .toLowerCase()
    .replace(/\d+/g, "#")
    .slice(0, 120);
}

export function handleHookPayload(payload) {
  const paths = getPaths();
  const config = loadConfig();
  const event = payload?.hookEventName || "";
  const sessionId = payload?.conversationId || payload?.session_id || "default-session";
  const cwd = payload?.cwd || payload?.workspacePaths?.[0] || "";
  const artifactDir = payload?.artifactDirectoryPath || null;

  if (event === "SessionStart") {
    const tasks = artifactDir ? syncTasksFromArtifacts(sessionId, artifactDir) : getTasks(sessionId);
    const prev = loadSessionLedger(sessionId);
    const ledger = upsertSessionLedger(sessionId, {
      workspace: cwd,
      model: payload?.modelName || prev?.model || null,
      status: "active",
      artifactDirectoryPath: artifactDir || prev?.artifactDirectoryPath || null,
      transcriptPath: payload?.transcriptPath || prev?.transcriptPath || null,
      lastPrompt: payload?.lastUserInput ? String(payload.lastUserInput).slice(0, 200) : prev?.lastPrompt || null,
      injectedNotices: prev?.injectedNotices || [],
    });

    appendJsonl(paths.auditLogFile, {
      timestamp: new Date().toISOString(),
      event: "SessionStart",
      sessionId,
      cwd,
      model: payload?.modelName || null,
    });

    const parts = [
      `[K53 Guardian · profil "${config.profile}"] RAM limit=${config.hardware.goMemLimit}, próg /compact=${config.budget.contextWarnPct}%.`,
    ];
    if (prev?.checkpoint) {
      parts.push(`Ostatni checkpoint: ${prev.checkpoint}.`);
    }
    if (tasks.length > 0) {
      const done = tasks.filter((t) => t.done).length;
      parts.push(`Lista zadań: ${done}/${tasks.length} ukończonych.`);
    }
    if (ledger.injectedNotices.includes("session_start_briefing")) {
      return {};
    }
    upsertSessionLedger(sessionId, {
      injectedNotices: [...ledger.injectedNotices, "session_start_briefing"],
    });
    return {
      injectSteps: [{ systemMessage: { systemMessage: parts.join(" ") } }],
    };
  }

  if (event === "PreToolUse") {
    const toolName = payload?.toolCall?.name || "";
    const args = payload?.toolCall?.args || {};
    const ledger = upsertSessionLedger(sessionId, {
      workspace: cwd,
      status: "active",
      lastPrompt: payload?.lastUserInput ? String(payload.lastUserInput).slice(0, 200) : undefined,
    });

    if (toolName === "run_command") {
      const safety = evaluateCommandSafety(args.CommandLine, config);
      if (safety.decision !== "allow") {
        if (safety.blocked) {
          upsertSessionLedger(sessionId, { safetyBlocks: (ledger.safetyBlocks || 0) + 1 });
        }
        appendJsonl(paths.auditLogFile, {
          timestamp: new Date().toISOString(),
          event: "PreToolUse_Gate",
          sessionId,
          toolName,
          decision: safety.decision,
          command: String(args.CommandLine || "").slice(0, 200),
          reason: safety.reason,
        });
        return { decision: safety.decision, reason: safety.reason };
      }
    }

    if (toolName === "write_file" || toolName === "edit_file") {
      const writeSafety = evaluateWriteSafety(toolName, args, config);
      if (writeSafety.decision !== "allow") {
        upsertSessionLedger(sessionId, { safetyBlocks: (ledger.safetyBlocks || 0) + 1 });
        appendJsonl(paths.auditLogFile, {
          timestamp: new Date().toISOString(),
          event: "PreToolUse_SecretBlocked",
          sessionId,
          toolName,
          filePath: args.Path || "",
          reason: writeSafety.reason,
        });
        return { decision: writeSafety.decision, reason: writeSafety.reason };
      }

      if (config.guardian.snapshotBeforeEdit !== false && args.Path) {
        createFileSnapshot({
          sessionId,
          filePath: args.Path,
          toolName,
          phase: "before",
        });
        upsertSessionLedger(sessionId, {
          snapshotsCount: (ledger.snapshotsCount || 0) + 1,
        });
      }
    }

    return { decision: "allow" };
  }

  if (event === "PostToolUse") {
    const toolName = payload?.toolCall?.name || "";
    const args = payload?.toolCall?.args || {};
    const errMsg = String(payload?.error || "").trim();
    const hasErr = errMsg.length > 0;
    const ledger = upsertSessionLedger(sessionId, { workspace: cwd });

    const nextPatch = {
      toolCallsCount: (ledger.toolCallsCount || 0) + 1,
      steps: Math.max(ledger.steps || 0, Number(payload?.stepIdx || 0) + 1),
      recentTools: [
        ...(ledger.recentTools || []).slice(-19),
        {
          at: new Date().toISOString(),
          tool: toolName,
          target: args.Path || args.CommandLine || "",
          ok: !hasErr,
          error: hasErr ? errMsg.slice(0, 140) : null,
        },
      ],
    };

    if (hasErr) {
      const sig = normalizeErrorSignature(`${toolName}:${errMsg}`);
      const consecutive = sig === ledger.lastErrorSig ? (ledger.consecutiveErrors || 0) + 1 : 1;
      nextPatch.failedToolsCount = (ledger.failedToolsCount || 0) + 1;
      nextPatch.consecutiveErrors = consecutive;
      nextPatch.maxConsecutiveErrors = Math.max(ledger.maxConsecutiveErrors || 0, consecutive);
      nextPatch.lastErrorSig = sig;
      nextPatch.activeError = errMsg.slice(0, 200);
    } else {
      nextPatch.consecutiveErrors = 0;
      nextPatch.lastErrorSig = null;
      nextPatch.activeError = null;
    }

    if ((toolName === "write_file" || toolName === "edit_file") && !hasErr && args.Path) {
      if (config.guardian.snapshotBeforeEdit !== false) {
        createFileSnapshot({
          sessionId,
          filePath: args.Path,
          toolName,
          phase: "after",
        });
      }
      const changedSet = new Set(ledger.changedFiles || []);
      changedSet.add(args.Path);
      nextPatch.changedFiles = Array.from(changedSet).slice(-50);
      nextPatch.editsCount = (ledger.editsCount || 0) + 1;
      nextPatch.verification = {
        ...ledger.verification,
        staleAfterEdit: ledger.verification?.ran ? true : false,
      };
    }

    if (toolName === "run_command") {
      nextPatch.commandsCount = (ledger.commandsCount || 0) + 1;
      if (isVerificationCommand(args.CommandLine)) {
        nextPatch.verification = {
          ran: true,
          passed: !hasErr,
          lastCommand: String(args.CommandLine || "").slice(0, 140),
          lastAt: new Date().toISOString(),
          staleAfterEdit: false,
        };
      }
    }

    upsertSessionLedger(sessionId, nextPatch);
    appendJsonl(paths.auditLogFile, {
      timestamp: new Date().toISOString(),
      event: "PostToolUse",
      sessionId,
      toolName,
      ok: !hasErr,
      target: String(args.Path || args.CommandLine || "").slice(0, 140),
    });

    return {};
  }

  if (event === "PreInvocation") {
    const ledger = upsertSessionLedger(sessionId, {
      workspace: cwd,
      model: payload?.modelName || undefined,
      steps: Math.max(loadSessionLedger(sessionId)?.steps || 0, Number(payload?.initialNumSteps || 0)),
      lastPrompt: payload?.lastUserInput ? String(payload.lastUserInput).slice(0, 200) : undefined,
    });
    const hb = readJson(getLiveHeartbeatPath(sessionId), null);
    const liveMetrics = hb?.metrics || {};
    const budget = evaluateBudget(ledger, liveMetrics, config);

    if (budget.hardStop) {
      return {
        injectSteps: [{ errorMessage: { userMessage: `[K53 Oszczędzanie Limitów] ${budget.blockReason}` } }],
        terminationBehavior: "terminate",
      };
    }

    const injectSteps = [];
    const notices = new Set(ledger.injectedNotices || []);

    if (budget.compactLevel === "hard" && !notices.has("compact_hard")) {
      notices.add("compact_hard");
      injectSteps.push({
        systemMessage: {
          systemMessage: `[K53 Budget Guard] Okno kontekstu osiągnęło ${budget.contextPct}%. Zakończ bieżący krok i podsumuj stan lub poproś użytkownika o /compact, aby oszczędzać limity i RAM.`,
        },
      });
    } else if (budget.compactLevel === "soft" && !notices.has("compact_soft")) {
      notices.add("compact_soft");
      injectSteps.push({
        systemMessage: {
          systemMessage: `[K53 Budget Guard] Okno kontekstu przekroczyło ${budget.contextPct}%. Pisz zwięźle i unikaj zbędnego wczytywania dużych plików w całości.`,
        },
      });
    }

    if (budget.loopDetected && !notices.has(`loop_${ledger.consecutiveErrors}`)) {
      notices.add(`loop_${ledger.consecutiveErrors}`);
      injectSteps.push({
        systemMessage: {
          systemMessage: `[K53 Anti-Loop] Wykryto ${ledger.consecutiveErrors} kolejne identyczne błędy. Przerwij powtarzanie tej samej komendy — zmień strategię, sprawdź diagnozę albo zgłoś problem użytkownikowi.`,
        },
      });
    }

    if (injectSteps.length > 0) {
      upsertSessionLedger(sessionId, { injectedNotices: Array.from(notices) });
    }

    return injectSteps.length > 0 ? { injectSteps } : {};
  }

  if (event === "PostInvocation") {
    const ledger = loadSessionLedger(sessionId);
    if (ledger) {
      const hb = readJson(getLiveHeartbeatPath(sessionId), null);
      const tasks = artifactDir ? syncTasksFromArtifacts(sessionId, artifactDir) : getTasks(sessionId);
      const scored = scoreSession(ledger, hb?.metrics || {}, tasks);
      upsertSessionLedger(sessionId, {
        score: scored.score,
        grade: scored.grade,
        progressPct: scored.progressPct,
      });
    }
    return { injectSteps: [], terminationBehavior: "" };
  }

  if (event === "Stop") {
    const ledger = upsertSessionLedger(sessionId, { workspace: cwd });
    const hb = readJson(getLiveHeartbeatPath(sessionId), null);
    const tasks = artifactDir ? syncTasksFromArtifacts(sessionId, artifactDir) : getTasks(sessionId);
    const scored = scoreSession(ledger, hb?.metrics || {}, tasks);

    const needsVerification =
      config.guardian.verifyOnStop !== false &&
      payload?.continuationActive === false &&
      payload?.fullyIdle === true &&
      payload?.terminationReason === "NO_TOOL_CALL" &&
      (ledger.editsCount || 0) > 0 &&
      (!ledger.verification?.ran || ledger.verification?.staleAfterEdit) &&
      workspaceHasTestRunner(cwd);

    if (needsVerification) {
      upsertSessionLedger(sessionId, {
        status: "active",
        score: scored.score,
        grade: scored.grade,
        progressPct: scored.progressPct,
        checkpoint: `Oczekuje na weryfikację po edycji ${ledger.editsCount} pliku/ów`,
      });
      return {
        decision: "continue",
        reason:
          "[K53 Quality Gate] Zmodyfikowano pliki kodu bez uruchomienia testów/lintu po ostatniej edycji. Uruchom odpowiednią weryfikację (np. npm test / pytest / lint) zanim zakończysz.",
      };
    }

    const cleanFinish =
      payload?.terminationReason === "NO_TOOL_CALL" &&
      !payload?.error &&
      !ledger.activeError;

    const finalStatus = payload?.error || ledger.activeError
      ? "error"
      : cleanFinish && scored.progressPct >= 80
      ? "completed"
      : "resumable";

    const finalScored = scoreSession({ ...ledger, status: finalStatus }, hb?.metrics || {}, tasks);

    upsertSessionLedger(sessionId, {
      status: finalStatus,
      score: finalScored.score,
      grade: finalScored.grade,
      progressPct: finalScored.progressPct,
      checkpoint: `Zatrzymano (${payload?.terminationReason || "STOP"}) · Postęp ${finalScored.progressPct}% · Ocena ${finalScored.score}/100 (${finalScored.grade})`,
    });

    appendJsonl(paths.auditLogFile, {
      timestamp: new Date().toISOString(),
      event: "Stop",
      sessionId,
      status: finalStatus,
      score: finalScored.score,
      grade: finalScored.grade,
      progressPct: finalScored.progressPct,
    });

    return { decision: "allow" };
  }

  return {};
}

// Uruchomienie jako skrypt CLI z stdin (tylko gdy wywołany bezpośrednio)
const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (isMain || process.argv.includes("--stdin")) {
  try {
    const raw = readStdinSync();
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const result = handleHookPayload(payload);
    process.stdout.write(JSON.stringify(result || {}) + "\n");
  } catch (err) {
    logHookError(err);
    process.stdout.write("{}\n");
  }
  process.exit(0);
}

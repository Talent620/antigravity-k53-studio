#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { getPaths } from "../lib/paths.mjs";
import { writeJsonAtomic } from "../lib/storage.mjs";
import { parseMemInfo } from "../lib/sysinfo.mjs";
import { loadConfig } from "../lib/config.mjs";
import { extractMetricsFromStatusPayload, evaluateBudget, recordSessionUsage } from "../core/budget.mjs";
import { getLiveHeartbeatPath, loadSessionLedger } from "../core/sessions.mjs";
import { getTasks } from "../core/tasks.mjs";
import { scoreSession } from "../core/scorer.mjs";

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  cyan: "\x1b[36m",
  magenta: "\x1b[35m",
};

function colorPct(pct, warn, crit) {
  if (pct >= crit) return `${ANSI.red}${pct}%${ANSI.reset}`;
  if (pct >= warn) return `${ANSI.yellow}${pct}%${ANSI.reset}`;
  return `${ANSI.green}${pct}%${ANSI.reset}`;
}

function colorQuota(pct) {
  if (pct === null || pct === undefined) return `${ANSI.dim}--${ANSI.reset}`;
  if (pct <= 15) return `${ANSI.red}${pct}%${ANSI.reset}`;
  if (pct <= 35) return `${ANSI.yellow}${pct}%${ANSI.reset}`;
  return `${ANSI.green}${pct}%${ANSI.reset}`;
}

export function renderStatusLine(payload = {}, opts = {}) {
  const config = opts.config || loadConfig();
  const mem = opts.memory || parseMemInfo(existsSync("/proc/meminfo") ? readFileSync("/proc/meminfo", "utf8") : "");
  const sessionId = payload.conversation_id || payload.session_id || "live-session";

  const metrics = extractMetricsFromStatusPayload(payload);
  const ledger = loadSessionLedger(sessionId) || {
    id: sessionId,
    status: "active",
    startedAt: new Date().toISOString(),
  };
  const tasks = getTasks(sessionId);
  const scored = scoreSession(ledger, metrics, tasks);
  const budget = evaluateBudget(ledger, metrics, config);

  if (!opts.dryRun && sessionId) {
    try {
      writeJsonAtomic(getLiveHeartbeatPath(sessionId), {
        conversationId: sessionId,
        title: payload.conversation_title || ledger.title || null,
        workspace: payload.workspace?.current_dir || payload.cwd || ledger.workspace || "",
        agentState: payload.agent_state || "idle",
        model: payload.model?.display_name || payload.model?.id || null,
        toolConfirmationPending: Boolean(payload.tool_confirmation_pending),
        taskCount: Number(payload.task_count || 0),
        subagentsCount: Array.isArray(payload.subagents) ? payload.subagents.length : 0,
        metrics,
        progressPct: scored.progressPct,
        score: scored.score,
        grade: scored.grade,
        updatedAt: new Date().toISOString(),
      });
      recordSessionUsage(sessionId, metrics);
    } catch {
      // nigdy nie psuj paska stanu bledem zapisu
    }
  }

  const stateMap = {
    working: `${ANSI.cyan}● WORK${ANSI.reset}`,
    tool_use: `${ANSI.magenta}⚙ TOOL${ANSI.reset}`,
    reviewing: `${ANSI.yellow}⏸ REVIEW${ANSI.reset}`,
    error: `${ANSI.red}✖ ERR${ANSI.reset}`,
    idle: `${ANSI.green}● READY${ANSI.reset}`,
  };
  const stateLabel = stateMap[payload.agent_state] || `${ANSI.dim}● ${payload.agent_state || "IDLE"}${ANSI.reset}`;

  const gradeColor =
    scored.score >= 85 ? ANSI.green : scored.score >= 60 ? ANSI.yellow : ANSI.red;
  const freeRamGB = mem.availableMB ? `${(mem.availableMB / 1024).toFixed(1)}G` : "--";
  const ramColor =
    mem.availableMB && mem.availableMB < (config.hardware?.minFreeRamMB || 350) ? ANSI.red : ANSI.green;

  const width = Number(payload.terminal_width || 110);
  const alerts = [];
  if (budget.compactLevel !== "none") alerts.push(`${ANSI.yellow}⚠ /compact!${ANSI.reset}`);
  if (budget.customAgentWarning) alerts.push(`${ANSI.yellow}⚠ 4x-quota${ANSI.reset}`);
  if (mem.availableMB && mem.availableMB < (config.hardware?.minFreeRamMB || 350)) {
    alerts.push(`${ANSI.red}⚠ LOW-RAM${ANSI.reset}`);
  }

  if (width < 85) {
    return [
      `${ANSI.bold}⚡K53${ANSI.reset}`,
      stateLabel,
      `Task:${scored.progressPct}%`,
      `${gradeColor}${scored.score}(${scored.grade})${ANSI.reset}`,
      `Ctx:${colorPct(Math.round(metrics.contextPct), config.budget.contextWarnPct, config.budget.contextCriticalPct)}`,
      `RAM:${ramColor}${freeRamGB}${ANSI.reset}`,
      ...alerts,
    ].join(" | ");
  }

  const parts = [
    `${ANSI.bold}⚡ K53${ANSI.reset}`,
    stateLabel,
    `Zadanie: ${ANSI.bold}${scored.progressPct}%${ANSI.reset}`,
    `Ocena: ${gradeColor}${scored.score}/100 (${scored.grade})${ANSI.reset}`,
    `Ctx: ${colorPct(Math.round(metrics.contextPct), config.budget.contextWarnPct, config.budget.contextCriticalPct)}`,
    `Quota: ${colorQuota(metrics.quotaMinRemainingPct)}`,
    `RAM free: ${ramColor}${freeRamGB}${ANSI.reset}`,
  ];
  if (alerts.length > 0) parts.push(alerts.join(" "));
  return parts.join(" | ");
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));
if (isMain) {
  try {
    let raw = "";
    try {
      raw = readFileSync(0, "utf8");
    } catch {
      raw = "";
    }
    const payload = raw.trim() ? JSON.parse(raw) : {};
    process.stdout.write(renderStatusLine(payload) + "\n");
  } catch {
    process.stdout.write("⚡ K53 | ● READY\n");
  }
  process.exit(0);
}

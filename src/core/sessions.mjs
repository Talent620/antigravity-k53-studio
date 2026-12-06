import { existsSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { getPaths } from "../lib/paths.mjs";
import { ensureDir, readJson, readJsonl, safeId, writeJsonAtomic } from "../lib/storage.mjs";
import { listAgyProcesses } from "../lib/sysinfo.mjs";
import { runExec } from "../lib/exec.mjs";
import { loadConfig } from "../lib/config.mjs";
import { scoreSession } from "./scorer.mjs";
import { addTask, getTasks, syncTasksFromArtifacts } from "./tasks.mjs";
import { createFileSnapshot, getChangeHistory } from "./history.mjs";
import { evaluateBudget, recordSessionUsage } from "./budget.mjs";

export function getSessionLedgerPath(sessionId) {
  const { sessionsDir } = getPaths();
  return join(sessionsDir, `${safeId(sessionId)}.json`);
}

export function getLiveHeartbeatPath(sessionId) {
  const { stateDir } = getPaths();
  return join(stateDir, `live-${safeId(sessionId)}.json`);
}

export function loadSessionLedger(sessionId) {
  return readJson(getSessionLedgerPath(sessionId), null);
}

export function saveSessionLedger(session) {
  const sid = session.id || session.conversationId;
  if (!sid) return session;
  const payload = {
    ...session,
    id: sid,
    conversationId: sid,
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(getSessionLedgerPath(sid), payload);
  return payload;
}

export function upsertSessionLedger(sessionId, patch = {}) {
  const existing = loadSessionLedger(sessionId) || {
    id: sessionId,
    conversationId: sessionId,
    title: patch.title || `Sesja ${String(sessionId).slice(0, 8)}`,
    workspace: patch.workspace || "",
    status: "active",
    startedAt: new Date().toISOString(),
    steps: 0,
    editsCount: 0,
    commandsCount: 0,
    toolCallsCount: 0,
    failedToolsCount: 0,
    consecutiveErrors: 0,
    maxConsecutiveErrors: 0,
    lastErrorSig: null,
    safetyBlocks: 0,
    snapshotsCount: 0,
    compactedCount: 0,
    injectedNotices: [],
    verification: {
      ran: false,
      passed: false,
      lastCommand: null,
      lastAt: null,
      staleAfterEdit: false,
    },
    recentTools: [],
    changedFiles: [],
    activeError: null,
    checkpoint: null,
  };

  const merged = {
    ...existing,
    ...patch,
    verification: {
      ...existing.verification,
      ...(patch.verification || {}),
    },
  };
  return saveSessionLedger(merged);
}

async function readNativeSummariesFromSqlite(dbPath) {
  if (!existsSync(dbPath)) return [];
  try {
    const sqlite = await import("node:sqlite");
    const db = new sqlite.DatabaseSync(dbPath, { open: true, readOnly: true });
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name);
      const out = [];
      for (const table of tables) {
        if (!/conversation|summar|session/i.test(table)) continue;
        const cols = db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
        if (!cols.length) continue;
        const rows = db.prepare(`SELECT * FROM "${table}" LIMIT 200`).all();
        for (const r of rows) {
          const id = r.conversation_id || r.id || r.session_id || r.uuid;
          if (!id) continue;
          out.push({
            id: String(id),
            title: r.title || r.conversation_title || r.summary || `Rozmowa ${String(id).slice(0, 8)}`,
            workspace: r.workspace_path || r.workspace || r.cwd || r.directory || "",
            updatedAt: r.updated_at || r.last_modified || r.created_at || null,
            source: "native_sqlite",
          });
        }
      }
      return out;
    } finally {
      db.close();
    }
  } catch {
    // Fallback na CLI sqlite3 jesli node:sqlite niedostepny (np. Node 18/20)
    const res = runExec(
      "sqlite3",
      ["-readonly", "-json", dbPath, "SELECT name FROM sqlite_master WHERE type='table';"],
      { timeout: 1500 }
    );
    if (!res.ok) return [];
    try {
      const tables = JSON.parse(res.stdout || "[]").map((t) => t.name);
      const out = [];
      for (const table of tables) {
        if (!/conversation|summar|session/i.test(table)) continue;
        const rowsRes = runExec("sqlite3", ["-readonly", "-json", dbPath, `SELECT * FROM "${table}" LIMIT 200;`], {
          timeout: 1500,
        });
        if (!rowsRes.ok) continue;
        const rows = JSON.parse(rowsRes.stdout || "[]");
        for (const r of rows) {
          const id = r.conversation_id || r.id || r.session_id || r.uuid;
          if (!id) continue;
          out.push({
            id: String(id),
            title: r.title || r.conversation_title || r.summary || `Rozmowa ${String(id).slice(0, 8)}`,
            workspace: r.workspace_path || r.workspace || r.cwd || r.directory || "",
            updatedAt: r.updated_at || r.last_modified || r.created_at || null,
            source: "native_sqlite_cli",
          });
        }
      }
      return out;
    } catch {
      return [];
    }
  }
}

export async function discoverAgyNativeConversations() {
  const paths = getPaths();
  const discovered = new Map();

  // 1. SQLite summaries DB
  const sqliteRows = await readNativeSummariesFromSqlite(paths.agySummariesDb);
  for (const row of sqliteRows) {
    discovered.set(row.id, row);
  }

  // 2. Pliki conversations/*.db
  if (existsSync(paths.agyConversationsDir)) {
    try {
      for (const file of readdirSync(paths.agyConversationsDir)) {
        if (!file.endsWith(".db")) continue;
        const id = file.replace(/\.db$/, "");
        const st = statSync(join(paths.agyConversationsDir, file));
        if (!discovered.has(id)) {
          discovered.set(id, {
            id,
            title: `Sesja CLI ${id.slice(0, 8)}`,
            workspace: "",
            updatedAt: st.mtime.toISOString(),
            dbSizeKB: Math.round(st.size / 1024),
            source: "native_db_file",
          });
        } else {
          discovered.get(id).dbSizeKB = Math.round(st.size / 1024);
        }
      }
    } catch {
      // ignore
    }
  }

  // 3. Katalogi brain/<id> z transcript.jsonl
  if (existsSync(paths.agyBrainDir)) {
    try {
      for (const entry of readdirSync(paths.agyBrainDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const id = entry.name;
        const brainPath = join(paths.agyBrainDir, id);
        const transcriptPath = join(brainPath, ".system_generated", "logs", "transcript.jsonl");
        let updatedAt = null;
        let lastPrompt = null;
        let workspace = "";
        let stepsCount = 0;

        if (existsSync(transcriptPath)) {
          const st = statSync(transcriptPath);
          updatedAt = st.mtime.toISOString();
          const entries = readJsonl(transcriptPath, 100);
          stepsCount = entries.length;
          for (let i = entries.length - 1; i >= 0; i--) {
            const e = entries[i];
            if (!lastPrompt && (e.userInput || e.prompt || e.text || e.message)) {
              lastPrompt = String(e.userInput || e.prompt || e.text || e.message).slice(0, 140);
            }
            if (!workspace && (e.cwd || e.workspace)) {
              workspace = e.cwd || e.workspace;
            }
          }
        } else {
          const st = statSync(brainPath);
          updatedAt = st.mtime.toISOString();
        }

        const prev = discovered.get(id) || { id, title: `Sesja ${id.slice(0, 8)}`, source: "native_brain" };
        discovered.set(id, {
          ...prev,
          workspace: prev.workspace || workspace,
          updatedAt: prev.updatedAt || updatedAt,
          lastPrompt: prev.lastPrompt || lastPrompt,
          artifactDirectoryPath: brainPath,
          transcriptPath: existsSync(transcriptPath) ? transcriptPath : null,
          stepsCount,
        });
      }
    } catch {
      // ignore
    }
  }

  return Array.from(discovered.values());
}

function readAllLedgers() {
  const { sessionsDir } = getPaths();
  if (!existsSync(sessionsDir)) return [];
  const list = [];
  for (const name of readdirSync(sessionsDir)) {
    if (!name.endsWith(".json")) continue;
    const obj = readJson(join(sessionsDir, name), null);
    if (obj && (obj.id || obj.conversationId)) list.push(obj);
  }
  return list;
}

function readAllHeartbeats() {
  const { stateDir } = getPaths();
  if (!existsSync(stateDir)) return new Map();
  const map = new Map();
  for (const name of readdirSync(stateDir)) {
    if (!name.startsWith("live-") || !name.endsWith(".json")) continue;
    const obj = readJson(join(stateDir, name), null);
    const sid = obj?.conversationId || obj?.sessionId;
    if (sid) map.set(sid, obj);
  }
  return map;
}

export async function listSessions({ includeDemo = true } = {}) {
  const config = loadConfig();
  const ledgers = readAllLedgers();
  const heartbeats = readAllHeartbeats();
  const nativeList = await discoverAgyNativeConversations();
  const procs = listAgyProcesses();

  const mergedMap = new Map();

  for (const n of nativeList) {
    mergedMap.set(n.id, {
      id: n.id,
      conversationId: n.id,
      title: n.title,
      workspace: n.workspace || "",
      updatedAt: n.updatedAt || new Date(0).toISOString(),
      lastPrompt: n.lastPrompt || null,
      artifactDirectoryPath: n.artifactDirectoryPath || null,
      transcriptPath: n.transcriptPath || null,
      steps: n.stepsCount || 0,
      dbSizeKB: n.dbSizeKB || null,
      source: n.source,
    });
  }

  for (const l of ledgers) {
    const id = l.id || l.conversationId;
    if (!includeDemo && l.demo) continue;
    const prev = mergedMap.get(id) || {};
    mergedMap.set(id, {
      ...prev,
      ...l,
      id,
      conversationId: id,
      title: l.title || prev.title || `Sesja ${id.slice(0, 8)}`,
      workspace: l.workspace || prev.workspace || "",
      updatedAt: l.updatedAt || prev.updatedAt || l.startedAt || new Date().toISOString(),
    });
  }

  // Dodaj procesy, ktorych nie udalo sie przypiac po conversationId
  const nowMs = Date.now();
  const sessions = [];

  for (const base of mergedMap.values()) {
    const hb = heartbeats.get(base.id) || null;
    const matchedProc =
      procs.find((p) => p.conversationId && p.conversationId === base.id) ||
      (procs.length === 1 && hb && nowMs - Date.parse(hb.updatedAt || 0) < 60_000 ? procs[0] : null);

    const hbAgeSec = hb?.updatedAt ? (nowMs - Date.parse(hb.updatedAt)) / 1000 : Infinity;
    const hbFresh = hbAgeSec <= 45;

    let tasks = [];
    if (base.artifactDirectoryPath) {
      tasks = syncTasksFromArtifacts(base.id, base.artifactDirectoryPath);
    } else {
      tasks = getTasks(base.id);
    }

    const liveMetrics = hb?.metrics || {};
    const scoring = scoreSession(base, liveMetrics, tasks);
    const budgetEval = evaluateBudget(base, liveMetrics, config);

    let status = base.status || "resumable";
    if (hbFresh && hb?.toolConfirmationPending) {
      status = "waiting_review";
    } else if (matchedProc || (hbFresh && ["working", "tool_use", "initializing", "authenticating"].includes(hb?.agentState))) {
      status = "active";
    } else if (base.activeError || hb?.agentState === "error") {
      status = "error";
    } else if (status === "active" && !matchedProc && !hbFresh) {
      // Sesja byla aktywna, ale proces zniknal bez czystego zakonczenia -> do wznowienia!
      status = scoring.progressPct >= 100 && base.verification?.passed ? "completed" : "interrupted";
    }

    const isActive = status === "active" || status === "waiting_review";
    const isResumable = !isActive;

    const updatedAt = [base.updatedAt, hb?.updatedAt]
      .filter(Boolean)
      .sort()
      .pop() || new Date().toISOString();

    sessions.push({
      ...base,
      status,
      isActive,
      isResumable,
      pid: matchedProc?.pid ?? null,
      ramMB: matchedProc?.ramMB ?? null,
      cpuPct: matchedProc?.cpuPct ?? null,
      emulated: matchedProc?.emulated ?? false,
      model: hb?.model || base.model || null,
      agentState: hbFresh ? hb?.agentState : isActive ? "working" : "stopped",
      toolConfirmationPending: hbFresh ? Boolean(hb?.toolConfirmationPending) : false,
      tasks,
      tasksDone: tasks.filter((t) => t.done).length,
      tasksTotal: tasks.length,
      progressPct: scoring.progressPct,
      progressSource: scoring.progressSource,
      score: scoring.score,
      grade: scoring.grade,
      breakdown: scoring.breakdown,
      tips: scoring.tips,
      contextPct: liveMetrics.contextPct ?? base.contextPct ?? 0,
      totalTokens: liveMetrics.totalTokens ?? base.totalTokens ?? 0,
      quotaMinRemainingPct: liveMetrics.quotaMinRemainingPct ?? base.quotaMinRemainingPct ?? null,
      quotaPools: liveMetrics.quotaPools ?? [],
      cacheHitRate: liveMetrics.cacheHitRate ?? base.cacheHitRate ?? null,
      totalUsd: liveMetrics.totalUsd ?? base.totalUsd ?? null,
      budgetStatus: budgetEval.status,
      recommendations: budgetEval.recommendations,
      updatedAt,
      resumeCommand: `agy-k53 resume ${base.id}`,
      rawAgyResumeCommand: `agy --conversation ${base.id}`,
    });
  }

  sessions.sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    return String(b.updatedAt).localeCompare(String(a.updatedAt));
  });

  return sessions;
}

export async function getSessionDetail(sessionId) {
  const all = await listSessions();
  const found =
    all.find((s) => s.id === sessionId) ||
    all.find((s) => s.id.startsWith(sessionId));
  if (!found) return null;

  const history = getChangeHistory({ sessionId: found.id, workspace: found.workspace || null, limit: 50 });
  return {
    ...found,
    changes: history.changes,
    audit: history.audit,
    gitCommits: history.gitCommits,
  };
}

export function seedDemoData() {
  const paths = getPaths();
  ensureDir(paths.sessionsDir);
  ensureDir(paths.stateDir);

  const activeId = "demo-k53-active-01";
  const resumeId = "demo-k53-resume-02";
  const now = new Date().toISOString();

  upsertSessionLedger(activeId, {
    demo: true,
    title: "Optymalizacja panelu WWW i hooków K53TK",
    workspace: paths.repoRoot,
    status: "active",
    model: "Gemini 4 Argon (Medium)",
    lastPrompt: "Dodaj podgląd zużycia RAM i ocenę jakości dla każdego zadania",
    startedAt: new Date(Date.now() - 18 * 60_000).toISOString(),
    steps: 14,
    editsCount: 3,
    commandsCount: 4,
    toolCallsCount: 11,
    failedToolsCount: 0,
    consecutiveErrors: 0,
    maxConsecutiveErrors: 0,
    safetyBlocks: 0,
    snapshotsCount: 2,
    verification: {
      ran: true,
      passed: true,
      lastCommand: "npm test",
      lastAt: now,
      staleAfterEdit: false,
    },
    checkpoint: "Hooki zainstalowane, testy przechodzą",
  });

  writeJsonAtomic(getLiveHeartbeatPath(activeId), {
    conversationId: activeId,
    updatedAt: now,
    agentState: "working",
    model: "Gemini 4 Argon (Medium)",
    toolConfirmationPending: false,
    metrics: {
      totalInputTokens: 42800,
      totalOutputTokens: 6400,
      totalTokens: 49200,
      cacheReadTokens: 21500,
      contextPct: 24.5,
      cacheHitRate: 0.502,
      quotaMinRemainingPct: 86.4,
      quotaPools: [
        { id: "gemini-5h", remainingPct: 86.4, resetInSeconds: 11200 },
        { id: "gemini-weekly", remainingPct: 94.2, resetInSeconds: 410000 },
      ],
      totalUsd: 0.14,
    },
  });

  if (getTasks(activeId).length === 0) {
    addTask(activeId, "Skonfigurować warstwę kompatybilności QEMU", { done: true });
    addTask(activeId, "Dodać hooki bezpieczeństwa i anty-pętli", { done: true });
    addTask(activeId, "Zweryfikować integrację Google Drive MCP", { done: true });
    addTask(activeId, "Przetestować Remote Control z telefonu", { done: false });
  }

  upsertSessionLedger(resumeId, {
    demo: true,
    title: "Migracja bazy klientów i eksport raportu PDF",
    workspace: paths.repoRoot,
    status: "interrupted",
    model: "Gemini 4 Carbon (High)",
    lastPrompt: "Dokończ testy jednostkowe parsera CSV i zrób commit",
    startedAt: new Date(Date.now() - 4 * 3600_000).toISOString(),
    steps: 29,
    editsCount: 5,
    commandsCount: 6,
    toolCallsCount: 21,
    failedToolsCount: 2,
    consecutiveErrors: 0,
    maxConsecutiveErrors: 2,
    safetyBlocks: 0,
    snapshotsCount: 3,
    contextPct: 62.0,
    totalTokens: 112000,
    quotaMinRemainingPct: 79.0,
    verification: {
      ran: true,
      passed: false,
      lastCommand: "npm test",
      lastAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
      staleAfterEdit: true,
    },
    checkpoint: "Przerwano przed poprawką testu eksportu PDF — gotowe do wznowienia",
  });

  if (getTasks(resumeId).length === 0) {
    addTask(resumeId, "Napisać parser danych CSV", { done: true });
    addTask(resumeId, "Dodać zapis do Google Drive", { done: true });
    addTask(resumeId, "Naprawić test eksportu PDF", { done: false });
    addTask(resumeId, "Wypchnąć zmiany na GitHub", { done: false });
  }

  // Zapisz przykladowy plik demo w katalogu k53Home/demo-sample.txt do pokazania diffu/rollbacku
  const demoFile = join(paths.k53Home, "demo-sample.txt");
  if (!existsSync(demoFile)) {
    ensureDir(paths.k53Home);
    writeFileSync(demoFile, "Linia 1: Konfiguracja startowa ASUS K53TK\nLinia 2: Limit RAM = 1024MiB\n", "utf8");
    createFileSnapshot({ sessionId: activeId, filePath: demoFile, toolName: "edit_file", phase: "before" });
    writeFileSync(
      demoFile,
      "Linia 1: Konfiguracja startowa ASUS K53TK\nLinia 2: Limit RAM = 768MiB (Eco)\nLinia 3: Włączono zram + strażnika limitów\n",
      "utf8"
    );
    createFileSnapshot({ sessionId: activeId, filePath: demoFile, toolName: "edit_file", phase: "after" });
  }

  recordSessionUsage(activeId, { totalInputTokens: 42800, totalOutputTokens: 6400, cacheReadTokens: 21500, totalUsd: 0.14 });
  recordSessionUsage(resumeId, { totalInputTokens: 96000, totalOutputTokens: 16000, cacheReadTokens: 32000, totalUsd: 0.31 });

  return { ok: true, activeId, resumeId };
}

export function clearDemoData() {
  const paths = getPaths();
  let removed = 0;
  for (const id of ["demo-k53-active-01", "demo-k53-resume-02"]) {
    const lp = getSessionLedgerPath(id);
    const hp = getLiveHeartbeatPath(id);
    const tp = join(paths.tasksDir, `${safeId(id)}.json`);
    for (const f of [lp, hp, tp]) {
      if (existsSync(f)) {
        unlinkSync(f);
        removed++;
      }
    }
  }
  const demoFile = join(paths.k53Home, "demo-sample.txt");
  if (existsSync(demoFile)) {
    unlinkSync(demoFile);
    removed++;
  }
  return { ok: true, removed };
}

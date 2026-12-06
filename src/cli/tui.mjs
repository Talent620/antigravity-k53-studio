import { loadConfig } from "../lib/config.mjs";
import { getPaths } from "../lib/paths.mjs";
import { getSystemSnapshot } from "../lib/sysinfo.mjs";
import { inspectAgyInstall } from "../core/agy-runner.mjs";
import { getDailySummary } from "../core/budget.mjs";
import { getChangeHistory } from "../core/history.mjs";
import { clearDemoData, listSessions, seedDemoData } from "../core/sessions.mjs";

const A = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  cyan: "\x1b[36m",
  blue: "\x1b[34m",
  bgDark: "\x1b[48;5;235m",
};

function bar(pct, width = 14) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const filled = Math.round((clamped / 100) * width);
  const empty = Math.max(0, width - filled);
  const color = clamped >= 80 ? A.green : clamped >= 50 ? A.yellow : A.red;
  return `${color}${"█".repeat(filled)}${A.dim}${"░".repeat(empty)}${A.reset} ${String(clamped).padStart(3)}%`;
}

function gradeBadge(score, grade) {
  const color = score >= 85 ? A.green : score >= 65 ? A.yellow : A.red;
  return `${color}${A.bold}${String(score).padStart(3)}/100 (${grade})${A.reset}`;
}

function pad(str, len) {
  const s = String(str || "");
  if (s.length >= len) return s.slice(0, Math.max(0, len - 1)) + "…";
  return s.padEnd(len);
}

export async function renderTuiSnapshot() {
  const paths = getPaths();
  const config = loadConfig();
  const sys = getSystemSnapshot(paths.repoRoot);
  const agy = inspectAgyInstall();
  const sessions = await listSessions();
  const daily = getDailySummary();
  const hist = getChangeHistory({ limit: 6 });

  const active = sessions.filter((s) => s.isActive);
  const resumable = sessions.filter((s) => s.isResumable);

  const lines = [];
  lines.push(
    `${A.bold}${A.cyan}⚡ ANTIGRAVITY K53 STUDIO — TERMINAL MONITOR (ASUS K53TK)${A.reset}  ${A.dim}${new Date().toLocaleTimeString()}${A.reset}`
  );
  lines.push(
    `CPU: ${sys.cpu.modelName} | Tryb: ${agy.needsQemu ? `${A.yellow}QEMU compat${A.reset}` : `${A.green}Natywny${A.reset}`} | Profil: ${A.bold}${config.profile.toUpperCase()}${A.reset}`
  );
  lines.push(
    `RAM: ${sys.memory.usedMB}/${sys.memory.totalMB} MB (wolne: ${
      sys.memory.availableMB < config.hardware.minFreeRamMB ? A.red : A.green
    }${sys.memory.availableMB} MB${A.reset}) | Swap/zram: ${sys.swaps.totalSwapMB} MB ${
      sys.swaps.hasZram ? `${A.green}(zram OK)${A.reset}` : `${A.yellow}(brak zram)${A.reset}`
    }`
  );
  lines.push(
    `Budżet dziś: ${daily.totalTokens.toLocaleString()} / ${config.budget.dailyTokenCap.toLocaleString()} tok · szac. $${daily.estimatedUsd.toFixed(2)}`
  );
  lines.push(`${A.dim}${"─".repeat(92)}${A.reset}`);

  lines.push(`${A.bold}${A.green}● AKTYWNE SESJE (${active.length})${A.reset}`);
  if (active.length === 0) {
    lines.push(`  ${A.dim}(Brak aktywnie pracujących procesów agy. Uruchom: agy-k53)${A.reset}`);
  } else {
    for (const s of active.slice(0, 6)) {
      lines.push(
        `  ${A.cyan}${pad(s.id, 18)}${A.reset} ${pad(s.title, 26)} ${bar(s.progressPct, 10)}  ${gradeBadge(s.score, s.grade)}  Ctx:${Math.round(s.contextPct)}%  RAM:${s.ramMB ?? "?"}MB`
      );
    }
  }

  lines.push("");
  lines.push(`${A.bold}${A.yellow}↺ SESJE DO WZNOWIENIA (${resumable.length})${A.reset}`);
  if (resumable.length === 0) {
    lines.push(`  ${A.dim}(Brak zapisanych sesji do wznowienia. Wskazówka: naciśnij 'd' aby wczytać dane demo)${A.reset}`);
  } else {
    for (const s of resumable.slice(0, 8)) {
      lines.push(
        `  ${A.yellow}${pad(s.id, 18)}${A.reset} ${pad(s.title, 26)} ${bar(s.progressPct, 10)}  ${gradeBadge(s.score, s.grade)}  ${A.dim}agy-k53 resume ${s.id.slice(0, 12)}${A.reset}`
      );
    }
  }

  lines.push("");
  lines.push(`${A.bold}📝 OSTATNIE ZMIANY PLIKÓW (${hist.changes.length})${A.reset}`);
  if (hist.changes.length === 0) {
    lines.push(`  ${A.dim}(Brak zarejestrowanych zmian plików)${A.reset}`);
  } else {
    for (const c of hist.changes.slice(0, 5)) {
      const shortPath = c.filePath.length > 48 ? "…" + c.filePath.slice(-47) : c.filePath;
      lines.push(
        `  ${A.dim}${c.timestamp.slice(11, 19)}${A.reset} [${c.toolName}] ${pad(shortPath, 49)} ${
          c.canRollback ? `${A.green}rollback OK${A.reset}` : ""
        }`
      );
    }
  }

  lines.push(`${A.dim}${"─".repeat(92)}${A.reset}`);
  lines.push(`${A.dim}Klawisze: [r] Odśwież  [d] Demo ON/OFF  [q] Wyjście   ·   Panel WWW: agy-k53 ui${A.reset}`);

  return lines.join("\n");
}

export async function runTui() {
  let running = true;
  let hasDemo = false;

  const draw = async () => {
    const output = await renderTuiSnapshot();
    process.stdout.write("\x1b[2J\x1b[H" + output + "\n");
  };

  await draw();
  const timer = setInterval(() => {
    if (running) void draw();
  }, 2500);

  return new Promise((resolve) => {
    const cleanup = () => {
      if (!running) return;
      running = false;
      clearInterval(timer);
      if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
        process.stdin.setRawMode(false);
      }
      process.stdin.pause();
      process.stdout.write("\n");
      resolve();
    };

    process.on("SIGINT", cleanup);
    process.on("SIGTERM", cleanup);

    if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", async (key) => {
        if (key === "q" || key === "Q" || key === "\u0003") {
          cleanup();
        } else if (key === "r" || key === "R") {
          await draw();
        } else if (key === "d" || key === "D") {
          if (hasDemo) {
            clearDemoData();
            hasDemo = false;
          } else {
            seedDemoData();
            hasDemo = true;
          }
          await draw();
        }
      });
    } else {
      // Tryb non-TTY (np. pipe testowy): wykonaj pojedynczy zrzut i zakoncz
      cleanup();
    }
  });
}

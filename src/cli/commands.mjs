import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getPaths } from "../lib/paths.mjs";
import { applyProfile, loadConfig, PROFILES, saveConfig } from "../lib/config.mjs";
import { getSystemSnapshot } from "../lib/sysinfo.mjs";
import { ensureDir } from "../lib/storage.mjs";
import { runExec, spawnInteractive } from "../lib/exec.mjs";
import {
  buildPhoneUrls,
  generateQrText,
  getLanIpAddresses,
  getOrCreatePhoneToken,
  getPhoneTokenPath,
} from "../lib/network.mjs";
import { detectInputBackend, resolveX11Env } from "../core/remote-input.mjs";
import {
  buildAgyEnv,
  buildLaunchArgs,
  checkConcurrencyGuard,
  ensureWrapper,
  inspectAgyInstall,
  patchRemoteControlSystemdUnit,
} from "../core/agy-runner.mjs";
import {
  clearDemoData,
  getSessionDetail,
  listSessions,
  seedDemoData,
} from "../core/sessions.mjs";
import { getChangeHistory, getSnapshotDiff, rollbackSnapshot } from "../core/history.mjs";
import { addTask, getTasks, removeTask, toggleTask } from "../core/tasks.mjs";
import { getDailySummary } from "../core/budget.mjs";
import { inspectHooksStatus, installHooksAndStatusline } from "../hooks/install-hooks.mjs";
import { configureGithubMcp, getGithubStatus, safeCommitAndPush } from "../integrations/github.mjs";
import {
  backupToGdrive,
  configureGdriveMcp,
  getGdriveStatus,
  listGdriveFiles,
  setupGdriveInteractive,
} from "../integrations/gdrive.mjs";
import { runTui } from "./tui.mjs";
import { startWebServer } from "../web/server.mjs";

const A = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  cyan: "\x1b[36m",
};

function printHelp() {
  console.log(`
${A.bold}${A.cyan}Antigravity K53 Studio (agy-k53)${A.reset} — pakiet ratunkowy & centrum kontroli dla ASUS K53TK

${A.bold}Uruchamianie Antigravity:${A.reset}
  agy-k53 [run] [flagi agy...]   Uruchamia oficjalne agy z warstwą CPU QEMU i ochroną 4 GB RAM
  agy-k53 resume [id]            Lista sesji do wznowienia lub natychmiastowe wznowienie <id>
  agy-k53 remote <start|status|stop> [--name asus-k53tk]
                                 Remote Control z przeglądarki/telefonu + auto-patch systemd pod QEMU

${A.bold}Monitoring, Ocena Zadań, Historia i Cofanie:${A.reset}
  agy-k53 status                 Przegląd aktywnych sesji, sesji do wznowienia, % i ocen (0-100)
  agy-k53 top                    Terminalowy monitor na żywo (<20 MB RAM)
  agy-k53 ui [--port 4780] [--host 127.0.0.1] [--token SEKRET]
                                 Uruchamia panel WWW Mission Control
  agy-k53 history [--session ID] [--diff SNAP_ID]
                                 Historia zmian plików, commity oraz podgląd diffu
  agy-k53 rollback <SNAP_ID>     Bezpiecznie przywraca plik ze snapshotu (tworzy kopię przed cofnięciem)
  agy-k53 task <list|add|done|undone|rm> <SESSION_ID> [...]
                                 Zarządza checklistą zadań sesji (wpływa na % wykonania i ocenę)

${A.bold}Oszczędzanie Limitów i Strażnik Jakości:${A.reset}
  agy-k53 budget                 Pokazuje limity i zużycie tokenów
  agy-k53 budget profile <eco|balanced|turbo>
                                 Przełącza preset sprzętowo-limitowy (domyślnie: eco dla 4 GB RAM)
  agy-k53 hooks <install|status> Instaluje lub sprawdza hooki Strażnika oraz statusLine

${A.bold}Integracje (GitHub, Google Drive, MCP):${A.reset}
  agy-k53 github <status|push|mcp>
  agy-k53 gdrive <status|setup|backup|ls|mcp>
  agy-k53 mcp setup              Rejestruje leniwie (lazy) serwery MCP GitHub i Google Drive

${A.bold}Myszka i Klawiatura Telefonem (Touchpad LAN):${A.reset}
  agy-k53 phone [start] [--port 4780]
                                 Uruchamia serwer Touchpada w sieci Wi-Fi + kod QR
  agy-k53 phone qr               Wyświetla aktualny link i kod QR (gdy działa w tle)
  agy-k53 phone status           Stan sterownika (xdotool/ydotool), IP LAN i autostartu
  agy-k53 phone rotate-token     Generuje nowy token dostępu dla telefonu
  agy-k53 phone install-service  Instaluje autostart systemd (działa od razu po włączeniu PC)

${A.bold}Diagnostyka i Konserwacja:${A.reset}
  agy-k53 doctor                 Pełny audyt sprzętu (CPU/QEMU/RAM/zram/HDD), agy, hooków i integracji
  agy-k53 repair                 Odbudowuje wrapper QEMU ~/.local/bin/agy i łata systemd
  agy-k53 update                 Bezpiecznie aktualizuje binarkę agy bez psucia warstwy QEMU
  agy-k53 demo [--clear]         Tworzy lub usuwa przykładowe sesje demo do testów panelu
`);
}

function getFlag(args, name, fallback = null) {
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  return fallback;
}

function getMissionControlServicePath() {
  const { home } = getPaths();
  return join(home, ".config", "systemd", "user", "k53-mission-control.service");
}

function getMissionControlServiceStatus() {
  const unitPath = getMissionControlServicePath();
  const unitExists = existsSync(unitPath);
  let active = false;
  if (unitExists) {
    const res = runExec("systemctl", ["--user", "is-active", "k53-mission-control.service"], { timeout: 2000 });
    active = res.ok && res.stdout.trim() === "active";
  }
  return { unitPath, unitExists, active };
}

async function cmdDoctor() {
  const paths = getPaths();
  const config = loadConfig();
  const sys = getSystemSnapshot(paths.repoRoot);
  const agy = inspectAgyInstall();
  const hooks = inspectHooksStatus();
  const gh = getGithubStatus(process.cwd());
  const gd = getGdriveStatus(config);
  const guard = checkConcurrencyGuard(config);
  const inputSt = detectInputBackend();
  const ips = getLanIpAddresses();
  const svc = getMissionControlServiceStatus();

  const ok = (v, msg) => `${v ? `${A.green}✔` : `${A.yellow}⚠`}${A.reset} ${msg}`;
  const fail = (msg) => `${A.red}✖${A.reset} ${msg}`;

  console.log(`${A.bold}${A.cyan}=== DIAGNOSTYKA ANTIGRAVITY K53 STUDIO ===${A.reset}`);
  console.log(`\n${A.bold}1. Sprzęt (ASUS K53TK / Linux):${A.reset}`);
  console.log(`  CPU: ${sys.cpu.modelName} (${sys.cpu.cores} rdzenie)`);
  console.log(
    `  Brakujące flagi CPU dla natywnego agy: ${
      sys.cpu.missingAgyFlags.length ? `${A.yellow}${sys.cpu.missingAgyFlags.join(", ")}${A.reset}` : `${A.green}brak (CPU nowoczesny)${A.reset}`
    }`
  );
  console.log(
    `  RAM: ${sys.memory.usedMB}/${sys.memory.totalMB} MB (wolne: ${sys.memory.availableMB} MB) · ${
      sys.swaps.hasZram
        ? `${A.green}zram aktywny (${sys.swaps.totalSwapMB} MB)${A.reset}`
        : `${A.yellow}brak zram (uruchom: sudo ./scripts/optimize-k53tk.sh --apply)${A.reset}`
    }`
  );
  console.log(`  Dysk (${sys.disk.mount}): wolne ${sys.disk.availMB} MB z ${sys.disk.totalMB} MB (${sys.disk.usedPercent}% zajęte)`);

  console.log(`\n${A.bold}2. Warstwa Antigravity CLI (agy):${A.reset}`);
  if (agy.needsQemu && !agy.qemuAvailable) {
    console.log("  " + fail("Brak qemu-x86_64! Zainstaluj: sudo apt-get install -y qemu-user"));
  } else {
    console.log("  " + ok(true, agy.needsQemu ? `QEMU user-mode dostępny (${agy.qemuBin})` : "Natywne wykonanie CPU możliwe"));
  }
  console.log("  " + ok(agy.installed, agy.installed ? `agy zainstalowane (${agy.agyBinPath})` : "agy nie jest jeszcze zainstalowane (uruchom ./scripts/install.sh)"));
  if (agy.installed) {
    console.log("  " + ok(agy.wrapped || !agy.needsQemu, agy.wrapped ? `Wrapper QEMU aktywny (${agy.agyRealBinPath})` : "Surowa binarka bez wrappera — uruchom: agy-k53 repair"));
    console.log("  " + ok(Boolean(agy.version), agy.version ? `Wersja: ${agy.version}` : "Nie udało się odczytać wersji agy --version"));
  }
  console.log(`  Aktywne procesy agy: ${guard.activeCount}/${config.hardware.maxConcurrentSessions} (limit profilu "${config.profile}")`);

  console.log(`\n${A.bold}3. Strażnik Jakości i Limity:${A.reset}`);
  console.log("  " + ok(hooks.hooksInstalled, hooks.hooksInstalled ? `Hooki Strażnika podpięte (${hooks.hooksFile})` : "Hooki niepodpięte — uruchom: agy-k53 hooks install"));
  console.log("  " + ok(hooks.statusLineInstalled, hooks.statusLineInstalled ? `Live statusLine aktywny (${hooks.settingsFile})` : "statusLine nieaktywny — uruchom: agy-k53 hooks install"));
  console.log(`  Profil: ${config.profile} | GOMEMLIMIT=${config.hardware.goMemLimit} | Próg /compact=${config.budget.contextWarnPct}%`);

  console.log(`\n${A.bold}4. GitHub & Google Drive:${A.reset}`);
  console.log("  " + ok(gh.ghInstalled && gh.authenticated, gh.authenticated ? `GitHub zalogowany (${gh.account || "OK"})` : gh.ghInstalled ? "gh zainstalowany, brak logowania (gh auth login)" : "Brak gh CLI (sudo apt-get install -y gh)"));
  console.log("  " + ok(gd.ready, gd.ready ? `Google Drive gotowy (remote "${gd.remoteName}:")` : gd.rcloneInstalled ? `rclone OK, brak remote "${gd.remoteName}:" (uruchom: agy-k53 gdrive setup)` : "Brak rclone (sudo apt-get install -y rclone)"));
  console.log("  " + ok(gd.mcpConfigured, gd.mcpConfigured ? "Serwer MCP k53-gdrive skonfigurowany (lazy)" : "Brak MCP k53-gdrive (uruchom: agy-k53 mcp setup)"));

  console.log(`\n${A.bold}5. Myszka z telefonu (Touchpad LAN):${A.reset}`);
  console.log("  " + ok(inputSt.ready, inputSt.ready ? `Sterownik myszy/klawiatury: ${inputSt.backend} (sesja: ${inputSt.sessionType}, DISPLAY=${inputSt.display || "-"})` : inputSt.installHint));
  console.log("  " + ok(inputSt.tools.xclip || inputSt.tools.wlCopy, inputSt.tools.xclip ? "Polskie znaki (xclip) gotowe" : "Brak xclip (zalecane dla polskich znaków: sudo apt-get install -y xclip)"));
  console.log("  " + ok(ips.length > 0, ips.length > 0 ? `Adres LAN laptopa: ${ips.map((i) => `${i.address} (${i.iface})`).join(", ")}` : "Brak aktywnego interfejsu LAN/Wi-Fi"));
  console.log("  " + ok(svc.active, svc.active ? "Autostart systemd (k53-mission-control.service) AKTYWNY" : svc.unitExists ? "Usługa systemd istnieje, ale nie jest uruchomiona" : "Autostart jeszcze nie skonfigurowany (uruchom: agy-k53 phone install-service)"));

  return 0;
}

async function cmdStatus() {
  const config = loadConfig();
  const sys = getSystemSnapshot(getPaths().repoRoot);
  const daily = getDailySummary();
  const sessions = await listSessions();
  const active = sessions.filter((s) => s.isActive);
  const resumable = sessions.filter((s) => s.isResumable);

  console.log(`${A.bold}${A.cyan}=== STAN SESJI ANTIGRAVITY K53 ===${A.reset}`);
  console.log(
    `RAM wolny: ${sys.memory.availableMB}/${sys.memory.totalMB} MB | Profil: ${config.profile} | Dziś tokenów: ${daily.totalTokens.toLocaleString()}/${config.budget.dailyTokenCap.toLocaleString()}`
  );

  console.log(`\n${A.bold}Aktywne sesje (${active.length}):${A.reset}`);
  if (active.length === 0) {
    console.log("  (brak aktywnych sesji)");
  } else {
    for (const s of active) {
      console.log(
        `  • ${A.cyan}${s.id}${A.reset} | ${s.title} | Postęp: ${s.progressPct}% | Ocena: ${s.score}/100 (${s.grade}) | Ctx: ${s.contextPct}% | RAM: ${s.ramMB ?? "?"} MB`
      );
    }
  }

  console.log(`\n${A.bold}Sesje do wznowienia (${resumable.length}):${A.reset}`);
  if (resumable.length === 0) {
    console.log("  (brak zapisanych sesji; użyj: agy-k53 demo aby zobaczyć przykład)");
  } else {
    for (const s of resumable.slice(0, 12)) {
      console.log(
        `  • ${A.yellow}${s.id}${A.reset} | ${s.title} | ${s.status} | Postęp: ${s.progressPct}% | Ocena: ${s.score}/100 (${s.grade}) | ${A.dim}${s.resumeCommand}${A.reset}`
      );
    }
  }
  return 0;
}

async function cmdRun(rawArgs) {
  const config = loadConfig();
  const paths = getPaths();
  const agy = inspectAgyInstall();

  if (!agy.installed) {
    console.error("❌ Antigravity CLI (agy) nie jest jeszcze zainstalowane. Uruchom najpierw: ./scripts/install.sh");
    return 1;
  }
  if (agy.unwrappedElfAtBin && agy.needsQemu) {
    console.log("🔧 Wykryto nieowiniętą binarkę ELF — naprawiam automatycznie warstwę QEMU...");
    ensureWrapper();
  }

  const guard = checkConcurrencyGuard(config);
  if (!guard.allowed) {
    for (const w of guard.warnings) {
      console.warn(`${A.yellow}⚠ ${w}${A.reset}`);
    }
    if (!rawArgs.includes("--force-ram")) {
      console.warn("   Jeśli mimo to chcesz uruchomić kolejną sesję, dodaj flagę --force-ram.");
      if (guard.availableMB > 0 && guard.availableMB < 180) {
        console.error("❌ Krytycznie mało RAM (<180 MB) — przerwano start dla ochrony systemu przed zawieszeniem.");
        return 1;
      }
    }
  }

  const passArgs = rawArgs.filter((a) => a !== "--force-ram");
  const env = buildAgyEnv(config);
  const res = await spawnInteractive(paths.agyBinPath, passArgs, { env });
  return res.code;
}

async function cmdResume(args) {
  const targetId = args[0];
  const sessions = await listSessions();
  if (!targetId) {
    const resumable = sessions.filter((s) => s.isResumable);
    if (resumable.length === 0) {
      console.log("Brak sesji do wznowienia.");
      return 0;
    }
    console.log(`${A.bold}Sesje gotowe do wznowienia:${A.reset}`);
    for (const s of resumable) {
      console.log(
        `  ${A.yellow}${s.id}${A.reset}  [${s.progressPct}% · ${s.score}/100 (${s.grade})]  ${s.title}  ${A.dim}(${s.workspace || "brak katalogu"})${A.reset}`
      );
    }
    console.log(`\nWpisz: ${A.cyan}agy-k53 resume <id>${A.reset}`);
    return 0;
  }

  const match = sessions.find((s) => s.id === targetId || s.id.startsWith(targetId));
  const convId = match ? match.id : targetId;
  const workspace = match?.workspace && existsSync(match.workspace) ? match.workspace : process.cwd();
  const config = loadConfig();
  const paths = getPaths();

  if (match) {
    console.log(`Wznawianie sesji "${match.title}" (${convId}) · Postęp: ${match.progressPct}% · Ocena: ${match.score}/100 (${match.grade})`);
    if (match.checkpoint) console.log(`Ostatni checkpoint: ${match.checkpoint}`);
  }

  const launchArgs = buildLaunchArgs({ conversationId: convId, extraArgs: args.slice(1) });
  const res = await spawnInteractive(paths.agyBinPath, launchArgs, {
    cwd: workspace,
    env: buildAgyEnv(config),
  });
  return res.code;
}

async function cmdRemote(args) {
  const sub = args[0] || "status";
  const paths = getPaths();
  const config = loadConfig();

  if (!["start", "status", "stop"].includes(sub)) {
    console.error("Użycie: agy-k53 remote <start|status|stop> [--name asus-k53tk]");
    return 1;
  }

  const pass = ["remote-control", sub, ...args.slice(1)];
  if (sub === "start" && !args.includes("--name")) {
    pass.push("--name", "asus-k53tk");
  }

  const res = await spawnInteractive(paths.agyBinPath, pass, { env: buildAgyEnv(config) });
  if (sub === "start") {
    const patched = patchRemoteControlSystemdUnit(paths.systemdDaemonUnit, paths.agyBinPath, paths.agyRealBinPath);
    if (patched.patched) {
      console.log("🔧 Zaktualizowano jednostkę systemd Remote Control pod warstwę QEMU — przeładuj: systemctl --user daemon-reload && systemctl --user restart antigravity-cli-daemon");
    }
  }
  return res.code;
}

function cmdHistory(args) {
  const diffId = getFlag(args, "--diff");
  if (diffId) {
    const diff = getSnapshotDiff(diffId);
    console.log(`${A.bold}Diff dla ${diff.filePath} (${diff.beforeSnapshotId}):${A.reset}`);
    for (const line of diff.unified.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) console.log(`${A.green}${line}${A.reset}`);
      else if (line.startsWith("-") && !line.startsWith("---")) console.log(`${A.red}${line}${A.reset}`);
      else if (line.startsWith("@@")) console.log(`${A.cyan}${line}${A.reset}`);
      else console.log(line);
    }
    return 0;
  }

  const sessionId = getFlag(args, "--session");
  const hist = getChangeHistory({ sessionId, workspace: process.cwd(), limit: 30 });

  console.log(`${A.bold}${A.cyan}=== HISTORIA ZMIAN PLIKÓW (${hist.changes.length}) ===${A.reset}`);
  if (hist.changes.length === 0) {
    console.log("  (Brak zapisanych zmian plików)");
  } else {
    for (const c of hist.changes) {
      console.log(
        `  ${A.yellow}${c.snapshotId}${A.reset} | ${c.timestamp.slice(0, 19)} | ${c.toolName} | ${c.filePath} ${
          c.canRollback ? `${A.green}[rollback OK]${A.reset}` : ""
        }`
      );
    }
    console.log(`\nPodgląd diffu: ${A.cyan}agy-k53 history --diff <SNAPSHOT_ID>${A.reset}`);
    console.log(`Cofnięcie:     ${A.cyan}agy-k53 rollback <SNAPSHOT_ID>${A.reset}`);
  }

  if (hist.gitCommits.length > 0) {
    console.log(`\n${A.bold}Ostatnie commity Git:${A.reset}`);
    for (const g of hist.gitCommits.slice(0, 8)) {
      console.log(`  ${A.cyan}${g.shortHash}${A.reset} ${g.date.slice(0, 10)} ${g.subject} (${g.author})`);
    }
  }
  return 0;
}

function cmdTask(args) {
  const action = args[0] || "list";
  const sessionId = args[1];
  if (!sessionId) {
    console.error("Użycie: agy-k53 task <list|add|done|undone|rm> <SESSION_ID> [tytuł|taskId]");
    return 1;
  }

  if (action === "list") {
    const items = getTasks(sessionId);
    if (items.length === 0) {
      console.log(`Brak zadań dla sesji ${sessionId}.`);
      return 0;
    }
    for (const t of items) {
      console.log(`  [${t.done ? `${A.green}x${A.reset}` : " "}] ${A.cyan}${t.id}${A.reset}  ${t.title} (${t.source})`);
    }
    return 0;
  }

  if (action === "add") {
    const title = args.slice(2).join(" ");
    const item = addTask(sessionId, title);
    console.log(`✔ Dodano zadanie ${item.id}: ${item.title}`);
    return 0;
  }

  if (action === "done" || action === "undone") {
    const taskId = args[2];
    const item = toggleTask(sessionId, taskId, action === "done");
    console.log(`✔ Zmieniono status [${item.id}] -> ${item.done ? "ukończone" : "otwarte"}`);
    return 0;
  }

  if (action === "rm" || action === "remove") {
    const taskId = args[2];
    removeTask(sessionId, taskId);
    console.log(`✔ Usunięto zadanie ${taskId}`);
    return 0;
  }

  console.error(`Nieznana akcja task: ${action}`);
  return 1;
}

function cmdBudget(args) {
  const sub = args[0] || "show";
  if (sub === "profile" && args[1]) {
    const next = applyProfile(args[1]);
    console.log(`✔ Przełączono profil na "${next.profile}" (RAM limit=${next.hardware.goMemLimit}, próg /compact=${next.budget.contextWarnPct}%, limit dzienny=${next.budget.dailyTokenCap} tok).`);
    return 0;
  }
  if (sub === "set" && args[1] && args[2] !== undefined) {
    const key = args[1];
    const val = args[2] === "true" ? true : args[2] === "false" ? false : Number.isNaN(Number(args[2])) ? args[2] : Number(args[2]);
    if (key in loadConfig().budget) {
      saveConfig({ budget: { [key]: val } });
      console.log(`✔ Ustawiono budget.${key} = ${val}`);
      return 0;
    }
    if (key in loadConfig().guardian) {
      saveConfig({ guardian: { [key]: val } });
      console.log(`✔ Ustawiono guardian.${key} = ${val}`);
      return 0;
    }
    console.error(`Nieznany klucz: ${key}`);
    return 1;
  }

  const cfg = loadConfig();
  const daily = getDailySummary();
  console.log(`${A.bold}Profil budżetu i limitów:${A.reset} ${cfg.profile} (${PROFILES[cfg.profile]?.label || ""})`);
  console.log(`  Dziś zużyto:         ${daily.totalTokens.toLocaleString()} / ${cfg.budget.dailyTokenCap.toLocaleString()} tokenów ($${daily.estimatedUsd.toFixed(3)})`);
  console.log(`  Limit na sesję:      ${cfg.budget.sessionTokenCap.toLocaleString()} tokenów / ${cfg.budget.sessionStepCap} kroków`);
  console.log(`  Progi /compact:      ostrzeżenie ${cfg.budget.contextWarnPct}% · krytyczny ${cfg.budget.contextCriticalPct}%`);
  console.log(`  Twarde zatrzymanie:  ${cfg.budget.hardStopOnCap ? "WŁĄCZONE" : "wyłączone (tylko ostrzeżenia)"}`);
  console.log(`  Limit RAM Go:        ${cfg.hardware.goMemLimit} (GOGC=${cfg.hardware.goGc}, max sesji=${cfg.hardware.maxConcurrentSessions})`);
  return 0;
}

async function cmdGithub(args) {
  const sub = args[0] || "status";
  if (sub === "status") {
    const st = getGithubStatus(process.cwd());
    console.log(JSON.stringify(st, null, 2));
    return 0;
  }
  if (sub === "mcp") {
    const res = configureGithubMcp();
    console.log(`✔ ${res.note}`);
    return 0;
  }
  if (sub === "push") {
    const msg = getFlag(args, "--message") || getFlag(args, "-m") || "chore: aktualizacja przez agy-k53";
    const branch = getFlag(args, "--branch");
    const res = safeCommitAndPush({ cwd: process.cwd(), message: msg, branch, push: true });
    if (!res.ok) {
      console.error(`❌ ${res.reason}`);
      return 1;
    }
    console.log("✔ Zmiany przeszły skan sekretów, zostały zatwierdzone i wypchnięte na GitHub.");
    return 0;
  }
  console.error("Użycie: agy-k53 github <status|push|mcp>");
  return 1;
}

async function cmdGdrive(args) {
  const sub = args[0] || "status";
  if (sub === "status") {
    console.log(JSON.stringify(getGdriveStatus(), null, 2));
    return 0;
  }
  if (sub === "setup") {
    const remoteName = args[1] || loadConfig().integrations.gdrive.rcloneRemote || "gdrive";
    const res = await setupGdriveInteractive(remoteName);
    return res.code;
  }
  if (sub === "backup") {
    const includeWs = args.includes("--workspace");
    const res = backupToGdrive({ includeWorkspace: includeWs, workspacePath: process.cwd() });
    if (!res.ok) {
      console.error(`❌ ${res.error}`);
      return 1;
    }
    console.log(`✔ Wysłano kopię na Google Drive: ${res.targetK53}`);
    return 0;
  }
  if (sub === "ls") {
    const res = listGdriveFiles({ remotePath: args[1] || "" });
    if (!res.ok) {
      console.error(`❌ ${res.error}`);
      return 1;
    }
    console.log(JSON.stringify(res.files, null, 2));
    return 0;
  }
  if (sub === "mcp") {
    const res = configureGdriveMcp();
    console.log(`✔ Zarejestrowano leniwy serwer MCP "${res.serverName}" w ${res.mcpPath}`);
    return 0;
  }
  console.error("Użycie: agy-k53 gdrive <status|setup|backup|ls|mcp>");
  return 1;
}

function cmdRepairOrUpdate(isUpdate) {
  const paths = getPaths();
  if (isUpdate) {
    if (!existsSync(paths.agyRealBinPath)) {
      console.error("❌ Brak agy.real — zainstaluj najpierw przez ./scripts/install.sh");
      return 1;
    }
    console.log("Aktualizacja Antigravity CLI przez warstwę kompatybilności...");
    const res = runExec(paths.agyBinPath, ["update"], {
      timeout: 120000,
      env: { ...process.env, AGY_K53_ALLOW_SELF_UPDATE: "1" },
    });
    console.log(res.stdout || res.stderr);
  }
  const wrap = ensureWrapper();
  if (!wrap.ok) {
    console.error(`❌ ${wrap.message}`);
    return 1;
  }
  console.log(`✔ Wrapper QEMU (${wrap.action}) gotowy pod ${wrap.agyBinPath}`);
  if (wrap.systemdPatched) {
    console.log("✔ Zaktualizowano jednostkę systemd Remote Control.");
  }
  return 0;
}

async function cmdPhone(args) {
  const sub = args[0] && !args[0].startsWith("-") ? args[0] : "start";
  const rest = args[0] && !args[0].startsWith("-") ? args.slice(1) : args;
  const cfg = loadConfig();
  const paths = getPaths();
  const port = Number(getFlag(rest, "--port", cfg.ui.port || 4780));

  if (sub === "status") {
    const tokExists = existsSync(getPhoneTokenPath());
    const token = tokExists ? getOrCreatePhoneToken() : "";
    const urls = buildPhoneUrls({ port, token });
    const input = detectInputBackend();
    const svc = getMissionControlServiceStatus();
    console.log(
      JSON.stringify(
        {
          input,
          urls: {
            primaryIp: urls.primaryIp,
            ips: urls.ips,
            touchpadUrl: token ? urls.touchpadUrl : null,
          },
          tokenConfigured: tokExists,
          service: svc,
        },
        null,
        2
      )
    );
    return 0;
  }

  if (sub === "qr") {
    const token = getOrCreatePhoneToken();
    const urls = buildPhoneUrls({ port, token });
    console.log(`${A.bold}${A.cyan}📱 Touchpad z telefonu:${A.reset} ${urls.touchpadUrl}`);
    console.log(`⚡ Panel Mission Control: ${urls.dashboardUrl}`);
    const qr = generateQrText(urls.touchpadUrl);
    if (qr.ok) {
      console.log(`\n${qr.output}`);
    } else {
      console.log(`\n⚠ ${qr.error}`);
    }
    return 0;
  }

  if (sub === "rotate-token") {
    const newToken = getOrCreatePhoneToken({ rotate: true });
    const urls = buildPhoneUrls({ port, token: newToken });
    console.log(`✔ Wygenerowano nowy token dla telefonu.`);
    console.log(`  Nowy link Touchpada: ${urls.touchpadUrl}`);
    console.log(`  Jeśli usługa działa w tle, zrestartuj ją: systemctl --user restart k53-mission-control.service`);
    return 0;
  }

  if (sub === "install-service") {
    const unitPath = getMissionControlServicePath();
    ensureDir(dirname(unitPath));
    getOrCreatePhoneToken();
    const x11 = resolveX11Env();
    const envLines = [
      `Environment="PATH=${paths.binDir}:/usr/local/bin:/usr/bin:/bin"`,
      `Environment="K53_HOME=${paths.k53Home}"`,
      `Environment="GEMINI_HOME=${paths.geminiHome}"`,
    ];
    if (x11.DISPLAY) envLines.push(`Environment="DISPLAY=${x11.DISPLAY}"`);
    if (x11.XAUTHORITY) envLines.push(`Environment="XAUTHORITY=${x11.XAUTHORITY}"`);

    const unitContent = `[Unit]
Description=Antigravity K53 Mission Control + Touchpad Telefonem
After=network-online.target graphical-session.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${paths.repoRoot}
${envLines.join("\n")}
ExecStart=${process.execPath} ${join(paths.repoRoot, "bin", "agy-k53")} ui --host 0.0.0.0 --port ${port}
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`;
    writeFileSync(unitPath, unitContent, "utf8");
    console.log(`✔ Zapisano usługę autostartu: ${unitPath}`);

    const reload = runExec("systemctl", ["--user", "daemon-reload"], { timeout: 4000 });
    if (reload.ok) {
      const enable = runExec("systemctl", ["--user", "enable", "--now", "k53-mission-control.service"], {
        timeout: 6000,
      });
      if (enable.ok) {
        console.log(`✔ Autostart włączony i usługa k53-mission-control uruchomiona!`);
      } else {
        console.log(`⚠ Usługa zapisana, ale systemctl --user enable zwrócił ostrzeżenie: ${enable.stderr}`);
      }
    } else {
      console.log(`ℹ Brak aktywnego systemd --user w tej sesji. Na laptopie z pulpitem uruchom: systemctl --user enable --now k53-mission-control.service`);
    }
    return 0;
  }

  if (sub === "start") {
    const token = getOrCreatePhoneToken();
    await startWebServer({ port, host: "0.0.0.0", token, keepAlive: true });
    return 0;
  }

  console.error(`Nieznana akcja phone: ${sub}. Użyj: agy-k53 phone <start|qr|status|rotate-token|install-service>`);
  return 1;
}

export async function runCli(argv = process.argv.slice(2)) {
  try {
    if (argv.length === 0) {
      return await cmdRun([]);
    }

    const cmd = argv[0];
    const rest = argv.slice(1);

    if (cmd === "help" || cmd === "--help" || cmd === "-h") {
      printHelp();
      return 0;
    }
    if (cmd.startsWith("-")) {
      return await cmdRun(argv);
    }

    switch (cmd) {
      case "run":
        return await cmdRun(rest);
      case "doctor":
        return await cmdDoctor();
      case "status":
        return await cmdStatus();
      case "top":
        await runTui();
        return 0;
      case "ui": {
        const cfg = loadConfig();
        const port = Number(getFlag(rest, "--port", cfg.ui.port || 4780));
        const host = getFlag(rest, "--host", cfg.ui.host || "127.0.0.1");
        const token = getFlag(rest, "--token", process.env.K53_UI_TOKEN || "");
        await startWebServer({ port, host, token, keepAlive: true });
        return 0;
      }
      case "phone":
        return await cmdPhone(rest);
      case "resume":
        return await cmdResume(rest);
      case "remote":
        return await cmdRemote(rest);
      case "history":
        return cmdHistory(rest);
      case "rollback": {
        const id = rest[0];
        if (!id) {
          console.error("Użycie: agy-k53 rollback <SNAPSHOT_ID>");
          return 1;
        }
        const res = rollbackSnapshot(id);
        console.log(`✔ Przywrócono ${res.filePath} ze snapshotu ${res.restoredFrom} (kopia bezpieczeństwa: ${res.safetyBackupId})`);
        return 0;
      }
      case "task":
        return cmdTask(rest);
      case "budget":
        return cmdBudget(rest);
      case "hooks": {
        const sub = rest[0] || "status";
        if (sub === "install") {
          const res = installHooksAndStatusline();
          console.log(`✔ Zainstalowano hooki Strażnika (${res.hooksFile}) oraz statusLine (${res.settingsFile})`);
          return 0;
        }
        console.log(JSON.stringify(inspectHooksStatus(), null, 2));
        return 0;
      }
      case "mcp": {
        const sub = rest[0] || "setup";
        if (sub === "setup") {
          const gd = configureGdriveMcp();
          const gh = configureGithubMcp();
          console.log(`✔ Skonfigurowano leniwe MCP: ${gd.serverName}, ${gh.serverName} w ${gd.mcpPath}`);
          return 0;
        }
        console.log(JSON.stringify({ gdrive: getGdriveStatus(), github: getGithubStatus() }, null, 2));
        return 0;
      }
      case "github":
        return await cmdGithub(rest);
      case "gdrive":
        return await cmdGdrive(rest);
      case "repair":
        return cmdRepairOrUpdate(false);
      case "update":
        return cmdRepairOrUpdate(true);
      case "demo": {
        if (rest.includes("--clear")) {
          const r = clearDemoData();
          console.log(`✔ Usunięto dane demo (${r.removed} plików).`);
        } else {
          const r = seedDemoData();
          console.log(`✔ Utworzono dane demo: ${r.activeId}, ${r.resumeId}. Sprawdź: agy-k53 status lub agy-k53 ui`);
        }
        return 0;
      }
      case "session": {
        const detail = await getSessionDetail(rest[0]);
        if (!detail) {
          console.error(`Nie znaleziono sesji: ${rest[0]}`);
          return 1;
        }
        console.log(JSON.stringify(detail, null, 2));
        return 0;
      }
      default:
        console.error(`Nieznana komenda: ${cmd}. Użyj: agy-k53 help`);
        return 1;
    }
  } catch (err) {
    console.error(`❌ Błąd: ${err?.message || err}`);
    return 1;
  }
}

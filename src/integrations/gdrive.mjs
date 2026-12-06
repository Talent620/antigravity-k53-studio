import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { getPaths } from "../lib/paths.mjs";
import { loadConfig } from "../lib/config.mjs";
import { readJson, writeJsonAtomic } from "../lib/storage.mjs";
import { runExec, spawnInteractive } from "../lib/exec.mjs";
import { scanTextForSecrets } from "../lib/secret-detector.mjs";

function getRemoteSpec(config, remotePath = "") {
  const remoteName = String(config?.integrations?.gdrive?.rcloneRemote || "gdrive").replace(/:+$/, "");
  const rootFolder = String(config?.integrations?.gdrive?.remoteFolder || "Antigravity-K53").replace(/^\/+|\/+$/g, "");
  const cleanSub = String(remotePath || "").replace(/^\/+/, "");
  if (!cleanSub) return `${remoteName}:${rootFolder}`;
  return `${remoteName}:${rootFolder}/${cleanSub}`;
}

export function getGdriveStatus(customConfig = null) {
  const config = customConfig || loadConfig();
  const paths = getPaths();
  const remoteName = String(config?.integrations?.gdrive?.rcloneRemote || "gdrive").replace(/:+$/, "");
  const remoteFolder = config?.integrations?.gdrive?.remoteFolder || "Antigravity-K53";

  const verRes = runExec("rclone", ["--version"], { timeout: 2500 });
  const rcloneInstalled = verRes.ok;
  const rcloneVersion = rcloneInstalled ? verRes.stdout.split(/\r?\n/)[0].trim() : null;

  let remotes = [];
  let remoteConfigured = false;
  if (rcloneInstalled) {
    const remRes = runExec("rclone", ["listremotes"], { timeout: 3000 });
    if (remRes.ok) {
      remotes = remRes.stdout
        .split(/\r?\n/)
        .map((r) => r.trim())
        .filter(Boolean);
      remoteConfigured = remotes.some((r) => r === `${remoteName}:`);
    }
  }

  const lastBackup = readJson(join(paths.stateDir, "gdrive-last-backup.json"), null);
  const mcpCfg = readJson(paths.mcpConfigFile, {});
  const mcpConfigured = Boolean(mcpCfg?.mcpServers?.["k53-gdrive"]);

  return {
    rcloneInstalled,
    rcloneVersion,
    remoteName,
    remoteFolder,
    remotes,
    remoteConfigured,
    ready: rcloneInstalled && remoteConfigured,
    mcpConfigured,
    lastBackup,
  };
}

export async function setupGdriveInteractive(remoteName = "gdrive") {
  const verRes = runExec("rclone", ["--version"], { timeout: 2000 });
  if (!verRes.ok) {
    throw new Error("Brak programu rclone. Zainstaluj go najpierw: sudo apt-get install -y rclone");
  }
  console.log(`Uruchamianie konfiguracji Google Drive (remote: "${remoteName}")...`);
  console.log("W przeglądarce zaloguj się na swoje konto Google i zaakceptuj dostęp.");
  return spawnInteractive("rclone", ["config", "create", remoteName, "drive"], { stdio: "inherit" });
}

export function listGdriveFiles({ config = null, remotePath = "", recursive = false } = {}) {
  const cfg = config || loadConfig();
  const status = getGdriveStatus(cfg);
  if (!status.ready) {
    return {
      ok: false,
      error: !status.rcloneInstalled
        ? "rclone nie jest zainstalowany (sudo apt-get install -y rclone)."
        : `Remote "${status.remoteName}:" nie jest skonfigurowany (uruchom: agy-k53 gdrive setup).`,
      files: [],
    };
  }

  const spec = getRemoteSpec(cfg, remotePath);
  const args = ["lsjson", spec];
  if (recursive) args.push("--recursive");
  const res = runExec("rclone", args, { timeout: 15000 });
  if (!res.ok) {
    return { ok: false, error: res.stderr || res.stdout || "Błąd rclone lsjson", files: [] };
  }
  try {
    const files = JSON.parse(res.stdout || "[]");
    return { ok: true, target: spec, files };
  } catch (err) {
    return { ok: false, error: err.message, files: [] };
  }
}

export function searchGdriveFiles({ config = null, query = "*" } = {}) {
  const cfg = config || loadConfig();
  const status = getGdriveStatus(cfg);
  if (!status.ready) {
    return { ok: false, error: "Google Drive (rclone) nie jest jeszcze skonfigurowany.", files: [] };
  }
  const spec = getRemoteSpec(cfg, "");
  const pattern = String(query || "*").includes("*") ? query : `*${query}*`;
  const res = runExec("rclone", ["lsjson", spec, "--recursive", "--include", pattern], {
    timeout: 15000,
  });
  if (!res.ok) {
    return { ok: false, error: res.stderr || res.stdout, files: [] };
  }
  try {
    return { ok: true, target: spec, files: JSON.parse(res.stdout || "[]").slice(0, 100) };
  } catch (err) {
    return { ok: false, error: err.message, files: [] };
  }
}

export function readGdriveText({ config = null, remotePath, maxBytes = 100 * 1024 } = {}) {
  const cfg = config || loadConfig();
  if (!remotePath) return { ok: false, error: "Wymagana ścieżka remotePath." };
  const status = getGdriveStatus(cfg);
  if (!status.ready) return { ok: false, error: "Google Drive nie jest skonfigurowany." };

  const spec = getRemoteSpec(cfg, remotePath);
  const res = runExec("rclone", ["cat", spec], { timeout: 15000, maxBuffer: maxBytes * 2 });
  if (!res.ok) {
    return { ok: false, error: res.stderr || "Nie udało się odczytać pliku z Google Drive." };
  }
  const truncated = Buffer.byteLength(res.stdout, "utf8") > maxBytes;
  const content = truncated ? res.stdout.slice(0, maxBytes) : res.stdout;
  return { ok: true, target: spec, truncated, content };
}

export function uploadToGdrive({ config = null, localPath, remotePath = "" } = {}) {
  const cfg = config || loadConfig();
  const absLocal = resolve(localPath || "");
  if (!existsSync(absLocal)) {
    return { ok: false, error: `Plik lokalny nie istnieje: ${absLocal}` };
  }

  // Ochrona przed wyciekiem sekretow na Google Drive
  try {
    const st = statSync(absLocal);
    if (st.isFile() && st.size <= 1024 * 1024) {
      const content = readFileSync(absLocal, "utf8");
      const { clean, findings } = scanTextForSecrets(content);
      if (!clean) {
        return {
          ok: false,
          blocked: true,
          error: `Zablokowano wysyłkę na Google Drive — plik zawiera prawdopodobny sekret (${findings.map((f) => f.label).join(", ")}).`,
        };
      }
    }
  } catch {
    // ignore
  }

  const status = getGdriveStatus(cfg);
  if (!status.ready) {
    return { ok: false, error: "Google Drive (rclone) nie jest skonfigurowany. Uruchom: agy-k53 gdrive setup" };
  }

  const dest = getRemoteSpec(cfg, remotePath || basename(absLocal));
  const res = runExec("rclone", ["copyto", absLocal, dest], { timeout: 30000 });
  if (!res.ok) {
    return { ok: false, error: res.stderr || res.stdout };
  }
  return { ok: true, localPath: absLocal, remoteTarget: dest };
}

export function backupToGdrive({ config = null, includeWorkspace = false, workspacePath = null } = {}) {
  const cfg = config || loadConfig();
  const paths = getPaths();
  const status = getGdriveStatus(cfg);
  if (!status.ready) {
    return {
      ok: false,
      error: !status.rcloneInstalled
        ? "Brak rclone. Zainstaluj: sudo apt-get install -y rclone"
        : `Brak skonfigurowanego remote "${status.remoteName}:". Uruchom: agy-k53 gdrive setup`,
    };
  }

  const targetK53 = getRemoteSpec(cfg, "k53-memory");
  const args = [
    "copy",
    paths.k53Home,
    targetK53,
    "--exclude",
    "*.tmp*",
    "--exclude",
    "*.log",
  ];
  const res = runExec("rclone", args, { timeout: 60000 });
  if (!res.ok) {
    return { ok: false, error: res.stderr || res.stdout };
  }

  let workspaceTarget = null;
  if (includeWorkspace && workspacePath && existsSync(workspacePath)) {
    workspaceTarget = getRemoteSpec(cfg, `workspaces/${basename(workspacePath)}`);
    const wsRes = runExec(
      "rclone",
      [
        "copy",
        workspacePath,
        workspaceTarget,
        "--exclude",
        "node_modules/**",
        "--exclude",
        ".git/**",
        "--exclude",
        ".env*",
        "--exclude",
        "*.pem",
        "--exclude",
        "*.key",
      ],
      { timeout: 60000 }
    );
    if (!wsRes.ok) {
      return { ok: false, error: `Kopia pamięci wysłana, ale błąd przy workspace: ${wsRes.stderr}` };
    }
  }

  const report = {
    ok: true,
    backedUpAt: new Date().toISOString(),
    targetK53,
    workspaceTarget,
  };
  writeJsonAtomic(join(paths.stateDir, "gdrive-last-backup.json"), report);
  return report;
}

export function pullFromGdrive({ config = null, remotePath, localPath } = {}) {
  const cfg = config || loadConfig();
  const status = getGdriveStatus(cfg);
  if (!status.ready) {
    return { ok: false, error: "Google Drive (rclone) nie jest skonfigurowany." };
  }
  const src = getRemoteSpec(cfg, remotePath || "");
  const dest = resolve(localPath || ".");
  const res = runExec("rclone", ["copy", src, dest], { timeout: 60000 });
  if (!res.ok) return { ok: false, error: res.stderr || res.stdout };
  return { ok: true, source: src, destination: dest };
}

export function configureGdriveMcp(customMcpPath = null, customScriptPath = null) {
  const paths = getPaths();
  const mcpPath = customMcpPath || paths.mcpConfigFile;
  const scriptPath = customScriptPath || paths.gdriveMcpScriptPath;
  const current = readJson(mcpPath, {});
  const mcpServers = { ...(current?.mcpServers || {}) };

  // Rejestracja leniwa (brak eager: true -> 0 zbednych tokenow przy starcie rozmowy!)
  mcpServers["k53-gdrive"] = {
    command: "node",
    args: [scriptPath],
    env: {
      K53_HOME: paths.k53Home,
    },
    timeoutSeconds: 60,
  };

  writeJsonAtomic(mcpPath, {
    ...(current && typeof current === "object" ? current : {}),
    mcpServers,
  });

  return {
    ok: true,
    mcpPath,
    serverName: "k53-gdrive",
    scriptPath,
  };
}

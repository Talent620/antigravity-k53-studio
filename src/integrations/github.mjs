import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPaths } from "../lib/paths.mjs";
import { readJson, writeJsonAtomic } from "../lib/storage.mjs";
import { runExec } from "../lib/exec.mjs";
import { scanTextForSecrets } from "../lib/secret-detector.mjs";

export function getGithubStatus(cwd = process.cwd()) {
  const paths = getPaths();
  const ghVerRes = runExec("gh", ["--version"], { timeout: 2500 });
  const ghInstalled = ghVerRes.ok;
  const ghVersion = ghInstalled ? ghVerRes.stdout.split(/\r?\n/)[0].trim() : null;

  let authenticated = false;
  let account = null;
  let authDetails = "";

  if (ghInstalled) {
    const authRes = runExec("gh", ["auth", "status"], { timeout: 4000 });
    const combined = `${authRes.stdout}\n${authRes.stderr}`;
    authenticated = authRes.ok;
    const accMatch = combined.match(/account\s+([^\s(]+)/i);
    if (accMatch) account = accMatch[1];
    authDetails = combined.trim().split(/\r?\n/).slice(0, 4).join(" | ");
  }

  const isGitRepo = existsSync(join(cwd, ".git"));
  let gitInfo = null;
  let recentCommits = [];
  let openPrs = [];

  if (isGitRepo) {
    const branchRes = runExec("git", ["branch", "--show-current"], { cwd, timeout: 2000 });
    const remoteRes = runExec("git", ["remote", "get-url", "origin"], { cwd, timeout: 2000 });
    const statusRes = runExec("git", ["status", "--short"], { cwd, timeout: 2500 });
    const abRes = runExec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], {
      cwd,
      timeout: 2000,
    });
    let ahead = null;
    let behind = null;
    if (abRes.ok && abRes.stdout.trim()) {
      const [a, b] = abRes.stdout.trim().split(/\s+/).map(Number);
      ahead = a;
      behind = b;
    }

    const dirtyFiles = statusRes.ok
      ? statusRes.stdout.split(/\r?\n/).filter(Boolean)
      : [];

    gitInfo = {
      cwd,
      branch: branchRes.ok ? branchRes.stdout.trim() || "HEAD" : "HEAD",
      originUrl: remoteRes.ok ? remoteRes.stdout.trim() : null,
      dirtyCount: dirtyFiles.length,
      dirtyFiles: dirtyFiles.slice(0, 20),
      ahead,
      behind,
    };

    const logRes = runExec(
      "git",
      ["log", "-n", "8", "--pretty=format:%h%x09%an%x09%aI%x09%s"],
      { cwd, timeout: 2500 }
    );
    if (logRes.ok) {
      recentCommits = logRes.stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [shortHash, author, date, subject] = line.split("\t");
          return { shortHash, author, date, subject };
        });
    }

    if (ghInstalled && authenticated && gitInfo.originUrl?.includes("github.com")) {
      const prRes = runExec(
        "gh",
        ["pr", "list", "--state", "open", "--limit", "10", "--json", "number,title,headRefName,url"],
        { cwd, timeout: 5000 }
      );
      if (prRes.ok) {
        try {
          openPrs = JSON.parse(prRes.stdout || "[]");
        } catch {
          openPrs = [];
        }
      }
    }
  }

  const mcpCfg = readJson(paths.mcpConfigFile, {});
  const mcpConfigured = Boolean(mcpCfg?.mcpServers?.github);

  return {
    ghInstalled,
    ghVersion,
    authenticated,
    account,
    authDetails,
    isGitRepo,
    git: gitInfo,
    recentCommits,
    openPrs,
    mcpConfigured,
  };
}

export function safeCommitAndPush({ cwd = process.cwd(), message, branch = null, push = false } = {}) {
  if (!existsSync(join(cwd, ".git"))) {
    throw new Error(`Katalog ${cwd} nie jest repozytorium Git.`);
  }
  if (!message || !String(message).trim()) {
    throw new Error("Podaj opis commita (--message).");
  }

  // 1. Przeskanuj zmodyfikowane pliki przed dodaniem do Gita
  const statusRes = runExec("git", ["status", "--porcelain"], { cwd, timeout: 3000 });
  const changedPaths = statusRes.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.slice(3).trim().replace(/^"|"$/g, ""));

  for (const rel of changedPaths) {
    const full = join(cwd, rel);
    if (!existsSync(full)) continue;
    try {
      const text = readFileSync(full, "utf8");
      const { clean, findings } = scanTextForSecrets(text);
      if (!clean) {
        return {
          ok: false,
          blocked: true,
          reason: `Wykryto potencjalny sekret w pliku ${rel}: ${findings.map((f) => f.label).join(", ")}. Push zablokowany.`,
        };
      }
    } catch {
      // ignore binary/unreadable
    }
  }

  if (branch) {
    const cur = runExec("git", ["branch", "--show-current"], { cwd }).stdout.trim();
    if (cur !== branch) {
      const co = runExec("git", ["checkout", "-B", branch], { cwd, timeout: 3000 });
      if (!co.ok) {
        return { ok: false, reason: `Nie udało się przełączyć gałęzi na ${branch}: ${co.stderr}` };
      }
    }
  }

  const addRes = runExec("git", ["add", "-A"], { cwd, timeout: 5000 });
  if (!addRes.ok) return { ok: false, reason: addRes.stderr };

  const commitRes = runExec("git", ["commit", "-m", message], { cwd, timeout: 5000 });
  if (!commitRes.ok && !commitRes.stdout.includes("nothing to commit")) {
    return { ok: false, reason: commitRes.stderr || commitRes.stdout };
  }

  let pushed = false;
  let pushOutput = "";
  if (push) {
    const curBranch = runExec("git", ["branch", "--show-current"], { cwd }).stdout.trim() || "main";
    const pushRes = runExec("git", ["push", "-u", "origin", curBranch], { cwd, timeout: 15000 });
    if (!pushRes.ok) {
      return {
        ok: false,
        committed: true,
        pushed: false,
        reason: `Commit zapisany lokalnie, ale push nie powiódł się: ${pushRes.stderr || pushRes.stdout}`,
      };
    }
    pushed = true;
    pushOutput = pushRes.stdout || pushRes.stderr;
  }

  return {
    ok: true,
    committed: true,
    pushed,
    pushOutput,
  };
}

export function configureGithubMcp(customMcpPath = null) {
  const paths = getPaths();
  const mcpPath = customMcpPath || paths.mcpConfigFile;
  const current = readJson(mcpPath, {});
  const mcpServers = { ...(current?.mcpServers || {}) };

  mcpServers.github = {
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
    env: {
      GITHUB_PERSONAL_ACCESS_TOKEN: "${GITHUB_PERSONAL_ACCESS_TOKEN}",
    },
    timeoutSeconds: 180,
  };

  writeJsonAtomic(mcpPath, {
    ...(current && typeof current === "object" ? current : {}),
    mcpServers,
  });

  return {
    ok: true,
    mcpPath,
    serverName: "github",
    note: "Zarejestrowano leniwie (lazy) serwer GitHub MCP. Jeśli używasz serwera MCP poza CLI gh, ustaw w powłoce zmienną środowiskową GITHUB_PERSONAL_ACCESS_TOKEN.",
  };
}

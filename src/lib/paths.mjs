import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const LIB_DIR = fileURLToPath(new URL(".", import.meta.url));
export const REPO_ROOT = resolve(LIB_DIR, "../..");

export function getHomeDir() {
  return process.env.HOME || homedir();
}

export function getK53Home() {
  return process.env.K53_HOME ? resolve(process.env.K53_HOME) : join(getHomeDir(), ".k53-antigravity");
}

export function getGeminiHome() {
  return process.env.GEMINI_HOME ? resolve(process.env.GEMINI_HOME) : join(getHomeDir(), ".gemini");
}

export function getBinDir() {
  return process.env.K53_BIN_DIR ? resolve(process.env.K53_BIN_DIR) : join(getHomeDir(), ".local", "bin");
}

export function getPaths() {
  const k53Home = getK53Home();
  const geminiHome = getGeminiHome();
  const binDir = getBinDir();
  const home = getHomeDir();

  const geminiConfigDir = join(geminiHome, "config");
  const agyCliDir = join(geminiHome, "antigravity-cli");

  return {
    repoRoot: REPO_ROOT,
    home,
    k53Home,
    geminiHome,
    binDir,
    configFile: join(k53Home, "config.json"),
    stateDir: join(k53Home, "state"),
    sessionsDir: join(k53Home, "sessions"),
    tasksDir: join(k53Home, "tasks"),
    snapshotsDir: join(k53Home, "snapshots"),
    logsDir: join(k53Home, "logs"),
    auditLogFile: join(k53Home, "logs", "audit.jsonl"),
    changesIndexFile: join(k53Home, "snapshots", "changes.jsonl"),
    hooksLogFile: join(k53Home, "logs", "hooks.log"),
    qemuFlagCacheFile: join(k53Home, "qemu-cpu-flag"),
    geminiConfigDir,
    hooksFile: join(geminiConfigDir, "hooks.json"),
    mcpConfigFile: join(geminiConfigDir, "mcp_config.json"),
    agyCliDir,
    agySettingsFile: join(agyCliDir, "settings.json"),
    agyConversationsDir: join(agyCliDir, "conversations"),
    agySummariesDb: join(agyCliDir, "conversation_summaries.db"),
    agyBrainDir: join(agyCliDir, "brain"),
    agyBinPath: join(binDir, "agy"),
    agyRealBinPath: join(binDir, "agy.real"),
    agyK53BinPath: join(binDir, "agy-k53"),
    systemdDaemonUnit: join(home, ".config", "systemd", "user", "antigravity-cli-daemon.service"),
    wrapperSourcePath: join(REPO_ROOT, "bin", "agy-compat-wrapper.sh"),
    dispatcherScriptPath: join(REPO_ROOT, "src", "hooks", "dispatcher.mjs"),
    statuslineScriptPath: join(REPO_ROOT, "src", "statusline", "k53-statusline.mjs"),
    gdriveMcpScriptPath: join(REPO_ROOT, "src", "mcp", "gdrive-mcp-server.mjs"),
  };
}

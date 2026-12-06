import { execFileSync, spawn } from "node:child_process";

export function runExec(cmd, args = [], opts = {}) {
  const {
    cwd = process.cwd(),
    timeout = 5000,
    maxBuffer = 4 * 1024 * 1024,
    env = process.env,
    input = undefined,
  } = opts;

  try {
    const stdout = execFileSync(cmd, args, {
      cwd,
      timeout,
      maxBuffer,
      env,
      input,
      encoding: "utf8",
      stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });
    return { ok: true, code: 0, stdout: String(stdout || ""), stderr: "" };
  } catch (err) {
    return {
      ok: false,
      code: typeof err?.status === "number" ? err.status : 1,
      signal: err?.signal || null,
      stdout: err?.stdout ? String(err.stdout) : "",
      stderr: err?.stderr ? String(err.stderr) : String(err?.message || ""),
    };
  }
}

export function spawnInteractive(cmd, args = [], opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd || process.cwd(),
      env: opts.env || process.env,
      stdio: opts.stdio || "inherit",
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolve({ code: code ?? 1, signal: signal || null });
    });
  });
}

import {
  existsSync,
  readFileSync,
  copyFileSync,
  renameSync,
  chmodSync,
  writeFileSync,
  openSync,
  readSync,
  closeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { getPaths } from "../lib/paths.mjs";
import { ensureDir } from "../lib/storage.mjs";
import { runExec } from "../lib/exec.mjs";
import { getSystemSnapshot, listAgyProcesses } from "../lib/sysinfo.mjs";

export function isElfBinary(filePath) {
  try {
    if (!existsSync(filePath)) return false;
    const fd = openSync(filePath, "r");
    const buf = Buffer.alloc(4);
    const bytesRead = readSync(fd, buf, 0, 4, 0);
    closeSync(fd);
    if (bytesRead < 4) return false;
    return buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46;
  } catch {
    return false;
  }
}

export function isWrapperScript(filePath) {
  try {
    if (!existsSync(filePath) || isElfBinary(filePath)) return false;
    const content = readFileSync(filePath, "utf8").slice(0, 600);
    return content.includes("agy-k53") || content.includes("AGY_REAL_BIN");
  } catch {
    return false;
  }
}

export function findQemuBinary() {
  for (const name of ["qemu-x86_64", "qemu-x86_64-static"]) {
    const res = runExec("which", [name], { timeout: 1500 });
    if (res.ok && res.stdout.trim()) {
      return res.stdout.trim().split(/\r?\n/)[0];
    }
  }
  return null;
}

export function inspectAgyInstall() {
  const paths = getPaths();
  const sys = getSystemSnapshot(paths.repoRoot);
  const qemuBin = findQemuBinary();

  const agyExists = existsSync(paths.agyBinPath);
  const realExists = existsSync(paths.agyRealBinPath);
  const agyIsElf = agyExists ? isElfBinary(paths.agyBinPath) : false;
  const agyIsWrapper = agyExists ? isWrapperScript(paths.agyBinPath) : false;

  let version = null;
  if (agyExists && (!sys.cpu.needsQemuCompat || (agyIsWrapper && qemuBin))) {
    const res = runExec(paths.agyBinPath, ["--version"], { timeout: 4000 });
    if (res.ok) {
      version = res.stdout.trim().split(/\r?\n/)[0] || null;
    }
  }

  return {
    installed: agyExists || realExists,
    wrapped: agyIsWrapper && realExists,
    unwrappedElfAtBin: agyIsElf,
    needsQemu: sys.cpu.needsQemuCompat,
    qemuAvailable: Boolean(qemuBin),
    qemuBin,
    agyBinPath: paths.agyBinPath,
    agyRealBinPath: paths.agyRealBinPath,
    version,
    ready:
      (agyIsWrapper && realExists && (!sys.cpu.needsQemuCompat || Boolean(qemuBin))) ||
      (agyIsElf && !sys.cpu.needsQemuCompat),
  };
}

export function ensureWrapper(customOpts = {}) {
  const paths = getPaths();
  const agyBinPath = customOpts.agyBinPath || paths.agyBinPath;
  const agyRealBinPath = customOpts.agyRealBinPath || paths.agyRealBinPath;
  const wrapperSourcePath = customOpts.wrapperSourcePath || paths.wrapperSourcePath;

  ensureDir(dirname(agyBinPath));

  if (!existsSync(wrapperSourcePath)) {
    throw new Error(`Brak pliku źródłowego wrappera: ${wrapperSourcePath}`);
  }

  let action = "noop";
  if (existsSync(agyBinPath)) {
    if (isElfBinary(agyBinPath)) {
      renameSync(agyBinPath, agyRealBinPath);
      chmodSync(agyRealBinPath, 0o755);
      copyFileSync(wrapperSourcePath, agyBinPath);
      chmodSync(agyBinPath, 0o755);
      action = "wrapped_elf";
    } else if (isWrapperScript(agyBinPath)) {
      copyFileSync(wrapperSourcePath, agyBinPath);
      chmodSync(agyBinPath, 0o755);
      action = "updated_wrapper";
    } else {
      throw new Error(`Nieoczekiwany plik pod ${agyBinPath} — nie jest ani binarką ELF, ani wrapperem agy-k53.`);
    }
  } else if (existsSync(agyRealBinPath)) {
    copyFileSync(wrapperSourcePath, agyBinPath);
    chmodSync(agyBinPath, 0o755);
    action = "restored_wrapper";
  } else {
    return { ok: false, action: "missing_agy", message: `Nie znaleziono binarki Antigravity pod ${agyBinPath}` };
  }

  const systemdPatch = patchRemoteControlSystemdUnit(
    customOpts.systemdUnitPath || paths.systemdDaemonUnit,
    agyBinPath,
    agyRealBinPath
  );

  return {
    ok: true,
    action,
    agyBinPath,
    agyRealBinPath,
    systemdPatched: systemdPatch.patched,
  };
}

export function patchRemoteControlSystemdUnit(unitPath, wrapperPath, realPath) {
  if (!unitPath || !existsSync(unitPath)) {
    return { exists: false, patched: false };
  }
  const content = readFileSync(unitPath, "utf8");
  const lines = content.split(/\r?\n/);
  let changed = false;

  const updated = lines.map((line) => {
    if (!line.startsWith("ExecStart=")) return line;
    if (line.includes(realPath)) {
      changed = true;
      return line.replaceAll(realPath, wrapperPath);
    }
    if (!line.includes(wrapperPath) && /\bagy\b/.test(line)) {
      const next = line.replace(/(ExecStart=)\S*\/agy(?:\.real)?\b/, `$1${wrapperPath}`);
      if (next !== line) {
        changed = true;
        return next;
      }
    }
    return line;
  });

  if (changed) {
    writeFileSync(unitPath, updated.join("\n"), "utf8");
  }
  return { exists: true, patched: changed };
}

export function checkConcurrencyGuard(config) {
  const sys = getSystemSnapshot(getPaths().repoRoot);
  const procs = listAgyProcesses();
  const maxSessions = config?.hardware?.maxConcurrentSessions ?? 2;
  const minFreeRamMB = config?.hardware?.minFreeRamMB ?? 350;

  const warnings = [];
  if (procs.length >= maxSessions) {
    warnings.push(
      `Działa już ${procs.length} proces(y) agy (limit profilu "${config.profile}": ${maxSessions}). Na 4 GB RAM otwarcie kolejnej sesji może wywołać swapowanie.`
    );
  }
  if (sys.memory.availableMB > 0 && sys.memory.availableMB < minFreeRamMB) {
    warnings.push(
      `Niska ilość wolnego RAM: ${sys.memory.availableMB} MB (minimum profilu: ${minFreeRamMB} MB). Zamknij ciężkie karty przeglądarki lub inne sesje przed startem.`
    );
  }

  return {
    allowed: warnings.length === 0,
    activeCount: procs.length,
    availableMB: sys.memory.availableMB,
    warnings,
    processes: procs,
  };
}

export function buildLaunchArgs({ mode, model, conversationId, workspace, remoteControl, extraArgs = [] } = {}) {
  const args = [];
  if (mode) args.push("--mode", mode);
  if (model) args.push("--model", model);
  if (conversationId) args.push("--conversation", conversationId);
  if (workspace) args.push("--add-dir", workspace);
  if (remoteControl) args.push("--remote-control");
  if (Array.isArray(extraArgs) && extraArgs.length > 0) {
    args.push(...extraArgs);
  }
  return args;
}

export function buildAgyEnv(config) {
  return {
    ...process.env,
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    AGY_K53_MEMLIMIT: config?.hardware?.goMemLimit || "768MiB",
    AGY_K53_GOGC: String(config?.hardware?.goGc ?? 50),
  };
}

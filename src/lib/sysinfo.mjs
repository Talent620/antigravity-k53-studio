import { readFileSync, existsSync } from "node:fs";
import { runExec } from "./exec.mjs";

export function parseCpuInfo(rawCpuInfo) {
  const text = String(rawCpuInfo || "");
  const modelMatch = text.match(/^model name\s*:\s*(.+)$/m);
  const modelName = modelMatch ? modelMatch[1].trim() : "Nieznany CPU";
  const processorMatches = text.match(/^processor\s*:/gm);
  const cores = processorMatches ? processorMatches.length : 1;

  const flagsMatch = text.match(/^flags\s*:\s*(.+)$/m);
  const flagsList = flagsMatch ? flagsMatch[1].trim().split(/\s+/) : [];
  const flagSet = new Set(flagsList);

  const requiredFlags = ["pclmulqdq", "aes", "avx"];
  const missingAgyFlags = requiredFlags.filter((f) => !flagSet.has(f));

  const inspectedFlags = {
    pclmulqdq: flagSet.has("pclmulqdq"),
    aes: flagSet.has("aes"),
    sse4_1: flagSet.has("sse4_1"),
    sse4_2: flagSet.has("sse4_2"),
    sse4a: flagSet.has("sse4a"),
    avx: flagSet.has("avx"),
    avx2: flagSet.has("avx2"),
    svm: flagSet.has("svm"),
  };

  const isLegacyAmdLlano =
    /A6-3420M|A8-35\d0M|A4-33\d0M|Llano/i.test(modelName) ||
    (inspectedFlags.sse4a && !inspectedFlags.sse4_1 && !inspectedFlags.avx);

  return {
    modelName,
    cores,
    flags: inspectedFlags,
    missingAgyFlags,
    needsQemuCompat: missingAgyFlags.length > 0,
    isLegacyAmdLlano,
  };
}

export function parseMemInfo(rawMemInfo) {
  const text = String(rawMemInfo || "");
  const getKb = (key) => {
    const m = text.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, "m"));
    return m ? Number(m[1]) : 0;
  };

  const totalKB = getKb("MemTotal");
  const freeKB = getKb("MemFree");
  const availKB = getKb("MemAvailable") || freeKB;
  const swapTotalKB = getKb("SwapTotal");
  const swapFreeKB = getKb("SwapFree");

  const totalMB = Math.round(totalKB / 1024);
  const availableMB = Math.round(availKB / 1024);
  const freeMB = Math.round(freeKB / 1024);
  const usedMB = Math.max(0, totalMB - availableMB);
  const swapTotalMB = Math.round(swapTotalKB / 1024);
  const swapFreeMB = Math.round(swapFreeKB / 1024);
  const usedPercent = totalMB > 0 ? Math.round((usedMB / totalMB) * 100) : 0;

  return {
    totalMB,
    availableMB,
    freeMB,
    usedMB,
    swapTotalMB,
    swapFreeMB,
    usedPercent,
  };
}

export function parseSwaps(rawSwaps) {
  const lines = String(rawSwaps || "")
    .split(/\r?\n/)
    .slice(1)
    .filter(Boolean);
  const entries = [];
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 4) {
      entries.push({
        filename: parts[0],
        type: parts[1],
        sizeMB: Math.round(Number(parts[2] || 0) / 1024),
        usedMB: Math.round(Number(parts[3] || 0) / 1024),
        isZram: parts[0].includes("zram"),
      });
    }
  }
  return {
    entries,
    hasZram: entries.some((e) => e.isZram),
    totalSwapMB: entries.reduce((acc, e) => acc + e.sizeMB, 0),
  };
}

export function getDiskInfo(targetPath = "/") {
  const res = runExec("df", ["-Pm", targetPath], { timeout: 2500 });
  if (!res.ok) {
    return { ok: false, totalMB: 0, usedMB: 0, availMB: 0, usedPercent: 0, mount: targetPath };
  }
  const lines = res.stdout.trim().split(/\r?\n/);
  if (lines.length < 2) {
    return { ok: false, totalMB: 0, usedMB: 0, availMB: 0, usedPercent: 0, mount: targetPath };
  }
  const cols = lines[lines.length - 1].trim().split(/\s+/);
  const totalMB = Number(cols[1]) || 0;
  const usedMB = Number(cols[2]) || 0;
  const availMB = Number(cols[3]) || 0;
  const usedPercent = parseInt(cols[4] || "0", 10) || 0;
  return {
    ok: true,
    filesystem: cols[0],
    totalMB,
    usedMB,
    availMB,
    usedPercent,
    mount: cols[5] || targetPath,
  };
}

export function listAgyProcesses() {
  const res = runExec("ps", ["-eo", "pid,ppid,pcpu,rss,etimes,args"], { timeout: 2500 });
  if (!res.ok) return [];
  const lines = res.stdout.split(/\r?\n/).slice(1).filter(Boolean);
  const procs = [];

  for (const line of lines) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const cpuPct = Number(m[3]);
    const rssMB = Math.round((Number(m[4]) || 0) / 1024);
    const elapsedSec = Number(m[5]) || 0;
    const cmd = m[6].trim();

    if (pid === process.pid) continue;
    if (cmd.includes("agy-k53")) continue;

    // Match real Antigravity CLI process or QEMU-wrapped agy binary
    const isQemuAgy = /qemu-x86_64(?:-static)?\b.*\bagy(?:\.real)?\b/.test(cmd);
    const isNativeAgy = /(?:^|\/)agy(?:\.real)?(?:\s|$)/.test(cmd);
    if (!isQemuAgy && !isNativeAgy) continue;

    const convMatch = cmd.match(/--conversation(?:=|\s+)([a-zA-Z0-9_-]+)/);
    const isRemoteDaemon = /\bremote-control\b/.test(cmd) || /\b--hub\b/.test(cmd);

    procs.push({
      pid,
      ppid,
      cpuPct,
      ramMB: rssMB,
      elapsedSec,
      cmd,
      emulated: isQemuAgy,
      conversationId: convMatch ? convMatch[1] : null,
      isRemoteDaemon,
    });
  }
  return procs;
}

export function getSystemSnapshot(targetPath = "/") {
  const rawCpu = existsSync("/proc/cpuinfo") ? readFileSync("/proc/cpuinfo", "utf8") : "";
  const rawMem = existsSync("/proc/meminfo") ? readFileSync("/proc/meminfo", "utf8") : "";
  const rawSwaps = existsSync("/proc/swaps") ? readFileSync("/proc/swaps", "utf8") : "";

  const cpu = parseCpuInfo(rawCpu);
  const memory = parseMemInfo(rawMem);
  const swaps = parseSwaps(rawSwaps);
  const disk = getDiskInfo(targetPath);

  return {
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    cpu,
    memory,
    swaps,
    disk,
  };
}

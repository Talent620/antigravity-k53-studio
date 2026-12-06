import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  renameSync,
  existsSync,
  unlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

export function ensureDir(dirPath) {
  if (!dirPath) return;
  mkdirSync(dirPath, { recursive: true });
}

export function safeId(raw, fallback = "default") {
  const cleaned = String(raw || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120);
  return cleaned || fallback;
}

export function readJson(filePath, fallback = null) {
  try {
    if (!existsSync(filePath)) return fallback;
    const raw = readFileSync(filePath, "utf8");
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data, { spaces = 2 } = {}) {
  const dir = dirname(filePath);
  ensureDir(dir);
  const tmpName = `.tmp.${process.pid}.${randomBytes(6).toString("hex")}`;
  const tmpPath = join(dir, tmpName);
  const payload = JSON.stringify(data, null, spaces) + "\n";
  try {
    writeFileSync(tmpPath, payload, "utf8");
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

export function appendJsonl(filePath, obj) {
  ensureDir(dirname(filePath));
  appendFileSync(filePath, JSON.stringify(obj) + "\n", "utf8");
}

export function readJsonl(filePath, limit = 500) {
  try {
    if (!existsSync(filePath)) return [];
    const lines = readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
    const slice = limit > 0 && lines.length > limit ? lines.slice(lines.length - limit) : lines;
    const out = [];
    for (const line of slice) {
      try {
        out.push(JSON.parse(line));
      } catch {
        // skip corrupted line
      }
    }
    return out;
  } catch {
    return [];
  }
}

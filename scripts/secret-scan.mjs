#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { scanTextForSecrets } from "../src/lib/secret-detector.mjs";

const IGNORE_DIRS = new Set([".git", "node_modules", ".k53-antigravity", "coverage"]);
const TEXT_EXTS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".json",
  ".sh",
  ".md",
  ".html",
  ".css",
  ".yml",
  ".yaml",
  ".txt",
  ".env",
]);

function shouldScanFile(fileName) {
  if (fileName.startsWith(".env")) return true;
  if (fileName === "agy-k53") return true;
  const dot = fileName.lastIndexOf(".");
  if (dot < 0) return false;
  return TEXT_EXTS.has(fileName.slice(dot).toLowerCase());
}

function walk(dir, root, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, root, out);
    } else if (entry.isFile() && shouldScanFile(entry.name)) {
      const st = statSync(full);
      if (st.size <= 1024 * 1024) {
        out.push({ full, rel: relative(root, full) });
      }
    }
  }
  return out;
}

const targetRoot = resolve(process.argv[2] || process.cwd());
const files = walk(targetRoot, targetRoot);
const allFindings = [];

for (const file of files) {
  const content = readFileSync(file.full, "utf8");
  const { clean, findings } = scanTextForSecrets(content);
  if (!clean) {
    for (const f of findings) {
      allFindings.push({ file: file.rel, ...f });
    }
  }
}

if (allFindings.length > 0) {
  console.error(`❌ Secret scan wykrył ${allFindings.length} podejrzanych wpisów:`);
  for (const item of allFindings) {
    console.error(`  - ${item.file}:${item.line} [${item.ruleId}] (${item.masked})`);
  }
  process.exit(1);
}

console.log(`✅ Secret scan: czysto (${files.length} plików sprawdzonych).`);

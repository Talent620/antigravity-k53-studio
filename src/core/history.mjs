import { existsSync, readFileSync, writeFileSync, statSync, copyFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { getPaths } from "../lib/paths.mjs";
import { appendJsonl, ensureDir, readJsonl, safeId } from "../lib/storage.mjs";
import { runExec } from "../lib/exec.mjs";

const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024; // 2 MB limit dla szybkosci na HDD i 4 GB RAM

function sha256(bufOrStr) {
  return createHash("sha256").update(bufOrStr).digest("hex");
}

function looksBinary(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return true;
  }
  return false;
}

export function createFileSnapshot({ sessionId, filePath, toolName = "edit_file", phase = "before" }) {
  const paths = getPaths();
  const sid = safeId(sessionId || "manual");
  const absPath = resolve(filePath);
  const snapSessionDir = join(paths.snapshotsDir, sid);
  ensureDir(snapSessionDir);

  const snapshotId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const existed = existsSync(absPath);
  let size = 0;
  let hash = null;
  let binary = false;
  let truncated = false;
  let storedFile = null;

  if (existed) {
    try {
      const st = statSync(absPath);
      if (st.isFile()) {
        size = st.size;
        if (size > MAX_SNAPSHOT_BYTES) {
          truncated = true;
        } else {
          const buf = readFileSync(absPath);
          binary = looksBinary(buf);
          hash = sha256(buf);
          if (!binary) {
            storedFile = join(snapSessionDir, `${snapshotId}.${phase}.snap`);
            writeFileSync(storedFile, buf);
          }
        }
      }
    } catch {
      // ignore unreadable file
    }
  }

  const record = {
    snapshotId,
    sessionId: sid,
    timestamp: new Date().toISOString(),
    phase,
    toolName,
    filePath: absPath,
    existed,
    size,
    sha256: hash,
    binary,
    truncated,
    storedFile,
  };

  appendJsonl(paths.changesIndexFile, record);
  return record;
}

export function computeUnifiedDiff(beforeText, afterText, fileLabel = "file") {
  const a = String(beforeText || "").split(/\r?\n/);
  const b = String(afterText || "").split(/\r?\n/);

  if (a.length === 1 && a[0] === "" && b.length === 1 && b[0] === "") {
    return { unified: "", added: 0, removed: 0, hunks: 0 };
  }

  // Ograniczamy rozmiar macierzy LCS dla bardzo duzych plikow na 4 GB RAM
  const MAX_LINES = 1200;
  if (a.length > MAX_LINES || b.length > MAX_LINES) {
    const minLen = Math.min(a.length, b.length);
    let prefix = 0;
    while (prefix < minLen && a[prefix] === b[prefix]) prefix++;
    const added = Math.max(0, b.length - prefix);
    const removed = Math.max(0, a.length - prefix);
    return {
      unified: `--- a/${fileLabel}\n+++ b/${fileLabel}\n@@ Plik ma >${MAX_LINES} linii (uproszczony podgląd od linii ${prefix + 1}) @@\n- Usunięto ok. ${removed} linii\n+ Dodano ok. ${added} linii`,
      added,
      removed,
      hunks: 1,
    };
  }

  // Przytnij wspólny prefix i suffix dla maksymalnej wydajności
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);

  if (midA.length === 0 && midB.length === 0) {
    return { unified: `--- a/${fileLabel}\n+++ b/${fileLabel}\n(Brak różnic w treści)`, added: 0, removed: 0, hunks: 0 };
  }

  // Klasyczne DP LCS na zmienionym fragmencie
  const m = midA.length;
  const n = midB.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (midA[i] === midB[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const ops = [];
  for (let k = Math.max(0, start - 3); k < start; k++) {
    ops.push({ type: " ", line: a[k], aLine: k + 1, bLine: k + 1 });
  }

  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  while (i < m && j < n) {
    if (midA[i] === midB[j]) {
      ops.push({ type: " ", line: midA[i], aLine: start + i + 1, bLine: start + j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "-", line: midA[i], aLine: start + i + 1 });
      removed++;
      i++;
    } else {
      ops.push({ type: "+", line: midB[j], bLine: start + j + 1 });
      added++;
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: "-", line: midA[i], aLine: start + i + 1 });
    removed++;
    i++;
  }
  while (j < n) {
    ops.push({ type: "+", line: midB[j], bLine: start + j + 1 });
    added++;
    j++;
  }

  for (let k = endA + 1; k < Math.min(a.length, endA + 4); k++) {
    ops.push({ type: " ", line: a[k] });
  }

  const headerStartA = Math.max(1, start - 2);
  const headerStartB = Math.max(1, start - 2);
  const countA = ops.filter((o) => o.type !== "+").length;
  const countB = ops.filter((o) => o.type !== "-").length;

  const linesOut = [
    `--- a/${fileLabel}`,
    `+++ b/${fileLabel}`,
    `@@ -${headerStartA},${countA} +${headerStartB},${countB} @@`,
    ...ops.map((o) => `${o.type}${o.line}`),
  ];

  return {
    unified: linesOut.join("\n"),
    added,
    removed,
    hunks: 1,
  };
}

export function getSnapshotDiff(snapshotId) {
  const paths = getPaths();
  const records = readJsonl(paths.changesIndexFile, 2000);
  const idx = records.findIndex((r) => r.snapshotId === snapshotId);
  if (idx < 0) {
    throw new Error(`Nie znaleziono snapshotu o ID: ${snapshotId}`);
  }
  const target = records[idx];

  let beforeRec = target;
  let afterRec = null;

  if (target.phase === "before") {
    for (let k = idx + 1; k < records.length; k++) {
      if (records[k].filePath === target.filePath && records[k].sessionId === target.sessionId && records[k].phase === "after") {
        afterRec = records[k];
        break;
      }
    }
  } else {
    afterRec = target;
    for (let k = idx - 1; k >= 0; k--) {
      if (records[k].filePath === target.filePath && records[k].sessionId === target.sessionId && records[k].phase === "before") {
        beforeRec = records[k];
        break;
      }
    }
  }

  const readSnap = (rec) => {
    if (!rec) return null;
    if (!rec.existed) return "";
    if (rec.storedFile && existsSync(rec.storedFile)) {
      return readFileSync(rec.storedFile, "utf8");
    }
    return null;
  };

  const beforeText = readSnap(beforeRec) ?? "";
  let afterText = readSnap(afterRec);
  if (afterText === null && existsSync(target.filePath)) {
    try {
      afterText = readFileSync(target.filePath, "utf8");
    } catch {
      afterText = "";
    }
  }
  afterText = afterText ?? "";

  const diff = computeUnifiedDiff(beforeText, afterText, basename(target.filePath));
  return {
    snapshotId: target.snapshotId,
    beforeSnapshotId: beforeRec?.snapshotId || target.snapshotId,
    filePath: target.filePath,
    sessionId: target.sessionId,
    timestamp: target.timestamp,
    ...diff,
  };
}

export function rollbackSnapshot(snapshotId) {
  const paths = getPaths();
  const records = readJsonl(paths.changesIndexFile, 2000);
  const target = records.find((r) => r.snapshotId === snapshotId);
  if (!target) {
    throw new Error(`Nie znaleziono snapshotu o ID: ${snapshotId}`);
  }

  let restoreFrom = target;
  if (target.phase === "after") {
    const rev = [...records].reverse();
    const matchedBefore = rev.find(
      (r) =>
        r.phase === "before" &&
        r.filePath === target.filePath &&
        r.sessionId === target.sessionId &&
        r.timestamp <= target.timestamp
    );
    if (matchedBefore) restoreFrom = matchedBefore;
  }

  // Najpierw zapisz obecny stan jako punkt bezpieczenstwa, zeby samo cofniecie bylo odwracalne
  const safetyBackup = createFileSnapshot({
    sessionId: restoreFrom.sessionId,
    filePath: restoreFrom.filePath,
    toolName: "rollback_backup",
    phase: "before",
  });

  if (!restoreFrom.existed) {
    // Plik nie istnial przed zmiana - przenies go do backupu zamiast kasowac bezpowrotnie
    if (existsSync(restoreFrom.filePath)) {
      const trashDir = join(paths.snapshotsDir, "rollback-removed");
      ensureDir(trashDir);
      const dest = join(trashDir, `${Date.now()}-${basename(restoreFrom.filePath)}`);
      copyFileSync(restoreFrom.filePath, dest);
      // Zamiast unlink zostawiamy bezpieczny backup
      writeFileSync(restoreFrom.filePath, "", "utf8");
    }
    return {
      ok: true,
      filePath: restoreFrom.filePath,
      restoredFrom: restoreFrom.snapshotId,
      safetyBackupId: safetyBackup.snapshotId,
      note: "Plik nie istniał przed zmianą — zachowano kopię zapasową i wyczyszczono zawartość.",
    };
  }

  if (!restoreFrom.storedFile || !existsSync(restoreFrom.storedFile)) {
    throw new Error(`Brak zapisanej treści snapshotu na dysku (${restoreFrom.snapshotId}).`);
  }

  ensureDir(dirname(restoreFrom.filePath));
  copyFileSync(restoreFrom.storedFile, restoreFrom.filePath);

  appendJsonl(paths.auditLogFile, {
    timestamp: new Date().toISOString(),
    event: "rollback",
    sessionId: restoreFrom.sessionId,
    filePath: restoreFrom.filePath,
    restoredFrom: restoreFrom.snapshotId,
    safetyBackupId: safetyBackup.snapshotId,
  });

  return {
    ok: true,
    filePath: restoreFrom.filePath,
    restoredFrom: restoreFrom.snapshotId,
    safetyBackupId: safetyBackup.snapshotId,
  };
}

export function getGitCommits(workspace, limit = 15) {
  if (!workspace || !existsSync(join(workspace, ".git"))) return [];
  const res = runExec(
    "git",
    ["log", `-n`, String(limit), "--pretty=format:%H%x09%h%x09%an%x09%aI%x09%s"],
    { cwd: workspace, timeout: 3000 }
  );
  if (!res.ok) return [];
  return res.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash, shortHash, author, date, subject] = line.split("\t");
      return { hash, shortHash, author, date, subject };
    });
}

export function getChangeHistory({ sessionId = null, workspace = null, limit = 100 } = {}) {
  const paths = getPaths();
  let snapshots = readJsonl(paths.changesIndexFile, 1000);
  if (sessionId) {
    snapshots = snapshots.filter((s) => s.sessionId === safeId(sessionId) || s.sessionId === sessionId);
  }

  let auditEvents = readJsonl(paths.auditLogFile, 500);
  if (sessionId) {
    auditEvents = auditEvents.filter((a) => a.sessionId === safeId(sessionId) || a.sessionId === sessionId);
  }

  // Sparuj before + after dla czytelnej listy zmian
  const pairedChanges = [];
  const beforeMap = new Map();

  for (const rec of snapshots) {
    const key = `${rec.sessionId}::${rec.filePath}`;
    if (rec.phase === "before") {
      beforeMap.set(key, rec);
    } else if (rec.phase === "after") {
      const prev = beforeMap.get(key);
      pairedChanges.push({
        snapshotId: prev ? prev.snapshotId : rec.snapshotId,
        afterSnapshotId: rec.snapshotId,
        sessionId: rec.sessionId,
        filePath: rec.filePath,
        toolName: rec.toolName,
        timestamp: rec.timestamp,
        canRollback: Boolean(prev && (prev.storedFile || !prev.existed)),
        sizeBefore: prev?.size ?? null,
        sizeAfter: rec.size,
      });
      beforeMap.delete(key);
    }
  }

  // Pozostałe samotne before (np. jeśli PostToolUse jeszcze trwa lub nie było after)
  for (const prev of beforeMap.values()) {
    pairedChanges.push({
      snapshotId: prev.snapshotId,
      afterSnapshotId: null,
      sessionId: prev.sessionId,
      filePath: prev.filePath,
      toolName: prev.toolName,
      timestamp: prev.timestamp,
      canRollback: Boolean(prev.storedFile || !prev.existed),
      sizeBefore: prev.size,
      sizeAfter: null,
    });
  }

  pairedChanges.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  const gitCommits = workspace ? getGitCommits(workspace, 15) : [];

  return {
    changes: pairedChanges.slice(0, limit),
    audit: auditEvents.reverse().slice(0, limit),
    gitCommits,
  };
}

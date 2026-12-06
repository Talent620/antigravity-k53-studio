import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { getPaths } from "../lib/paths.mjs";
import { readJson, writeJsonAtomic, safeId } from "../lib/storage.mjs";

export function parseMarkdownCheckboxes(mdText) {
  const lines = String(mdText || "").split(/\r?\n/);
  const items = [];
  for (const line of lines) {
    const m = line.match(/^\s*(?:[-*]|\d+\.)\s+\[([ xX])\]\s+(.+)$/);
    if (!m) continue;
    const done = m[1].toLowerCase() === "x";
    const title = m[2].trim();
    if (title) {
      items.push({ title, done });
    }
  }
  return items;
}

function getTaskFile(sessionId) {
  const { tasksDir } = getPaths();
  return join(tasksDir, `${safeId(sessionId)}.json`);
}

export function getTasks(sessionId) {
  const file = getTaskFile(sessionId);
  const data = readJson(file, null);
  if (!data || !Array.isArray(data.items)) {
    return [];
  }
  return data.items;
}

export function saveTasks(sessionId, items) {
  const file = getTaskFile(sessionId);
  const payload = {
    sessionId,
    updatedAt: new Date().toISOString(),
    items,
  };
  writeJsonAtomic(file, payload);
  return items;
}

export function addTask(sessionId, title, { done = false, source = "manual" } = {}) {
  const cleanTitle = String(title || "").trim();
  if (!cleanTitle) {
    throw new Error("Tytuł zadania nie może być pusty.");
  }
  const items = getTasks(sessionId);
  const now = new Date().toISOString();
  const item = {
    id: randomUUID().slice(0, 8),
    title: cleanTitle,
    done: Boolean(done),
    source,
    createdAt: now,
    updatedAt: now,
  };
  items.push(item);
  saveTasks(sessionId, items);
  return item;
}

export function toggleTask(sessionId, taskId, done) {
  const items = getTasks(sessionId);
  const target = items.find((t) => t.id === taskId);
  if (!target) {
    throw new Error(`Nie znaleziono zadania o ID: ${taskId}`);
  }
  target.done = done === undefined ? !target.done : Boolean(done);
  target.updatedAt = new Date().toISOString();
  saveTasks(sessionId, items);
  return target;
}

export function removeTask(sessionId, taskId) {
  const items = getTasks(sessionId);
  const next = items.filter((t) => t.id !== taskId);
  if (next.length === items.length) {
    throw new Error(`Nie znaleziono zadania o ID: ${taskId}`);
  }
  saveTasks(sessionId, next);
  return next;
}

export function syncTasksFromArtifacts(sessionId, artifactDirPath) {
  if (!artifactDirPath || !existsSync(artifactDirPath)) {
    return getTasks(sessionId);
  }
  const candidateFiles = ["task.md", "tasks.md", "implementation_plan.md", "plan.md", "TODO.md"];
  const parsed = [];
  for (const name of candidateFiles) {
    const p = join(artifactDirPath, name);
    if (!existsSync(p)) continue;
    try {
      const content = readFileSync(p, "utf8");
      parsed.push(...parseMarkdownCheckboxes(content));
    } catch {
      // ignore unreadable artifact
    }
  }
  if (parsed.length === 0) return getTasks(sessionId);

  const current = getTasks(sessionId);
  const manualItems = current.filter((t) => t.source !== "artifact");
  const existingArtifactByTitle = new Map(
    current.filter((t) => t.source === "artifact").map((t) => [t.title.toLowerCase(), t])
  );

  const now = new Date().toISOString();
  const artifactItems = parsed.map((p) => {
    const prev = existingArtifactByTitle.get(p.title.toLowerCase());
    return {
      id: prev ? prev.id : randomUUID().slice(0, 8),
      title: p.title,
      done: p.done,
      source: "artifact",
      createdAt: prev ? prev.createdAt : now,
      updatedAt: now,
    };
  });

  const merged = [...manualItems, ...artifactItems];
  saveTasks(sessionId, merged);
  return merged;
}

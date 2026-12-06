import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createWebServer } from "../src/web/server.mjs";

describe("Mission Control Web HTTP/SSE server", () => {
  let tmpRoot;
  let origK53;
  let origGemini;

  before(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "k53-web-test-"));
    origK53 = process.env.K53_HOME;
    origGemini = process.env.GEMINI_HOME;
    process.env.K53_HOME = join(tmpRoot, "k53");
    process.env.GEMINI_HOME = join(tmpRoot, "gemini");
  });

  after(() => {
    if (origK53 === undefined) delete process.env.K53_HOME;
    else process.env.K53_HOME = origK53;
    if (origGemini === undefined) delete process.env.GEMINI_HOME;
    else process.env.GEMINI_HOME = origGemini;
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("serves SPA, demo seed, tasks API updating progress %, config PATCH, history diff/rollback, and SSE", async () => {
    const srv = await createWebServer({ host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${srv.port}`;

    try {
      const htmlRes = await fetch(`${base}/`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.ok(html.includes("Antigravity K53 Studio"));

      // Seed demo
      const seedRes = await fetch(`${base}/api/demo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "seed" }),
      });
      assert.equal(seedRes.status, 200);

      // Overview
      const ovRes = await fetch(`${base}/api/overview`);
      assert.equal(ovRes.status, 200);
      const ov = await ovRes.json();
      assert.ok(ov.stats.totalSessions >= 2);

      // Dodaj zadanie i zweryfikuj przeliczenie % wykonania
      const addTaskRes = await fetch(`${base}/api/sessions/demo-k53-active-01/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Nowy krok testowy" }),
      });
      assert.equal(addTaskRes.status, 201);
      const added = await addTaskRes.json();
      assert.equal(added.session.tasksTotal, 5);
      assert.equal(added.session.progressPct, 60); // 3 z 5 = 60%

      // Zmiana profilu przez PATCH /api/config
      const cfgRes = await fetch(`${base}/api/config`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile: "balanced" }),
      });
      assert.equal(cfgRes.status, 200);
      const cfgJson = await cfgRes.json();
      assert.equal(cfgJson.config.profile, "balanced");

      // Historia i diff + rollback
      const histRes = await fetch(`${base}/api/history`);
      const hist = await histRes.json();
      assert.ok(hist.changes.length >= 1);
      const snapId = hist.changes[0].snapshotId;
      const diffRes = await fetch(`${base}/api/history/${snapId}/diff`);
      const diff = await diffRes.json();
      assert.ok(diff.unified.includes("1024MiB"));

      const rbRes = await fetch(`${base}/api/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snapshotId: snapId }),
      });
      assert.equal(rbRes.status, 200);
      const rb = await rbRes.json();
      assert.ok(readFileSync(rb.filePath, "utf8").includes("1024MiB"));

      // SSE /api/events
      const ac = new AbortController();
      const sseRes = await fetch(`${base}/api/events`, { signal: ac.signal });
      assert.equal(sseRes.status, 200);
      assert.ok(sseRes.headers.get("content-type").includes("text/event-stream"));
      const reader = sseRes.body.getReader();
      const firstChunk = await reader.read();
      const decoded = new TextDecoder().decode(firstChunk.value);
      assert.ok(decoded.includes("event: overview"));
      ac.abort();
    } finally {
      await srv.close();
    }
  });

  it("enforces Bearer token when non-loopback or token-protected", async () => {
    const srv = await createWebServer({ host: "127.0.0.1", port: 0, token: "k53-secret-token" });
    const base = `http://127.0.0.1:${srv.port}`;

    try {
      const unauth = await fetch(`${base}/api/overview`);
      assert.equal(unauth.status, 401);

      const auth = await fetch(`${base}/api/overview`, {
        headers: { Authorization: "Bearer k53-secret-token" },
      });
      assert.equal(auth.status, 200);
    } finally {
      await srv.close();
    }
  });
});

import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { getPaths } from "../lib/paths.mjs";
import { applyProfile, loadConfig, PROFILES, saveConfig } from "../lib/config.mjs";
import { getSystemSnapshot } from "../lib/sysinfo.mjs";
import { checkConcurrencyGuard, inspectAgyInstall } from "../core/agy-runner.mjs";
import { getDailySummary } from "../core/budget.mjs";
import { clearDemoData, getSessionDetail, listSessions, seedDemoData } from "../core/sessions.mjs";
import { addTask, removeTask, toggleTask } from "../core/tasks.mjs";
import { getChangeHistory, getSnapshotDiff, rollbackSnapshot } from "../core/history.mjs";
import { inspectHooksStatus, installHooksAndStatusline } from "../hooks/install-hooks.mjs";
import { getGithubStatus } from "../integrations/github.mjs";
import { backupToGdrive, getGdriveStatus } from "../integrations/gdrive.mjs";
import {
  buildPhoneUrls,
  generateQrSvg,
  generateQrText,
  getOrCreatePhoneToken,
} from "../lib/network.mjs";
import { createInputController } from "../core/remote-input.mjs";
import { attachWebSocketServer } from "./ws.mjs";

const WEB_DIR = fileURLToPath(new URL(".", import.meta.url));
const PUBLIC_DIR = join(WEB_DIR, "public");

function isLoopbackHost(host) {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function safeTokenEqual(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readBodyJson(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error("Zbyt duży ładunek żądania."));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Nieprawidłowy JSON."));
      }
    });
    req.on("error", reject);
  });
}

export async function buildOverviewSnapshot() {
  const paths = getPaths();
  const config = loadConfig();
  const sys = getSystemSnapshot(paths.repoRoot);
  const agy = inspectAgyInstall();
  const hooks = inspectHooksStatus();
  const guard = checkConcurrencyGuard(config);
  const daily = getDailySummary();
  const sessions = await listSessions();
  const gh = getGithubStatus(process.cwd());
  const gd = getGdriveStatus(config);

  const active = sessions.filter((s) => s.isActive);
  const resumable = sessions.filter((s) => s.isResumable);
  const avgScore =
    sessions.length > 0
      ? Math.round(sessions.reduce((sum, s) => sum + Number(s.score || 0), 0) / sessions.length)
      : 0;
  const avgProgressPct =
    sessions.length > 0
      ? Math.round(sessions.reduce((sum, s) => sum + Number(s.progressPct || 0), 0) / sessions.length)
      : 0;

  return {
    generatedAt: new Date().toISOString(),
    sys,
    agy,
    hooks,
    guard,
    config,
    profiles: PROFILES,
    daily,
    stats: {
      totalSessions: sessions.length,
      activeCount: active.length,
      resumableCount: resumable.length,
      avgScore,
      avgProgressPct,
    },
    sessions,
    github: gh,
    gdrive: gd,
  };
}

export async function createWebServer({
  port = 4780,
  host = "127.0.0.1",
  token = "",
  inputController = null,
} = {}) {
  const requireAuth = !isLoopbackHost(host) || Boolean(token);
  const effectiveToken = requireAuth ? token || getOrCreatePhoneToken() : "";
  const inputCtrl = inputController || createInputController();
  const ownsInputCtrl = !inputController;

  const isAuthorized = (req, url) => {
    if (!requireAuth) return true;
    const authHeader = String(req.headers.authorization || "");
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const queryToken = url.searchParams.get("token") || "";
    return safeTokenEqual(bearer || queryToken, effectiveToken);
  };

  const sseClients = new Set();
  let sseTimer = null;

  const ensureSseTimer = () => {
    if (sseTimer || sseClients.size === 0) return;
    sseTimer = setInterval(async () => {
      if (sseClients.size === 0) {
        clearInterval(sseTimer);
        sseTimer = null;
        return;
      }
      try {
        const snapshot = await buildOverviewSnapshot();
        const payload = `event: overview\ndata: ${JSON.stringify(snapshot)}\n\n`;
        for (const res of sseClients) {
          res.write(payload);
        }
      } catch {
        // ignore transient errors
      }
    }, 3000);
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = url.pathname;
    const method = (req.method || "GET").toUpperCase();

    // Pliki statyczne
    if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      const html = readFileSync(join(PUBLIC_DIR, "index.html"), "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(html);
    }
    if (method === "GET" && pathname === "/styles.css") {
      const css = readFileSync(join(PUBLIC_DIR, "styles.css"), "utf8");
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(css);
    }
    if (method === "GET" && pathname === "/app.js") {
      const js = readFileSync(join(PUBLIC_DIR, "app.js"), "utf8");
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(js);
    }
    if (method === "GET" && (pathname === "/touchpad" || pathname === "/touchpad.html")) {
      const html = readFileSync(join(PUBLIC_DIR, "touchpad.html"), "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(html);
    }
    if (method === "GET" && pathname === "/touchpad.css") {
      const css = readFileSync(join(PUBLIC_DIR, "touchpad.css"), "utf8");
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(css);
    }
    if (method === "GET" && pathname === "/touchpad.js") {
      const js = readFileSync(join(PUBLIC_DIR, "touchpad.js"), "utf8");
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(js);
    }

    // Autoryzacja dla /api/* gdy serwer nasluchuje poza loopback lub podano token
    if (pathname.startsWith("/api/") && !isAuthorized(req, url)) {
      return sendJson(res, 401, {
        ok: false,
        error: "Wymagany poprawny token dostępu (Authorization: Bearer <token> lub ?token=...).",
      });
    }

    try {
      if (method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(": connected\n\n");
        sseClients.add(res);
        ensureSseTimer();

        const initial = await buildOverviewSnapshot();
        res.write(`event: overview\ndata: ${JSON.stringify(initial)}\n\n`);

        req.on("close", () => {
          sseClients.delete(res);
          if (sseClients.size === 0 && sseTimer) {
            clearInterval(sseTimer);
            sseTimer = null;
          }
        });
        return;
      }

      if (method === "GET" && pathname === "/api/overview") {
        const snapshot = await buildOverviewSnapshot();
        return sendJson(res, 200, snapshot);
      }

      if (method === "GET" && pathname === "/api/sessions") {
        const sessions = await listSessions();
        return sendJson(res, 200, { sessions });
      }

      const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
      if (method === "GET" && sessionMatch) {
        const detail = await getSessionDetail(decodeURIComponent(sessionMatch[1]));
        if (!detail) return sendJson(res, 404, { ok: false, error: "Nie znaleziono sesji." });
        return sendJson(res, 200, detail);
      }

      const addTaskMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/tasks$/);
      if (method === "POST" && addTaskMatch) {
        const sid = decodeURIComponent(addTaskMatch[1]);
        const body = await readBodyJson(req);
        const item = addTask(sid, body.title, { done: Boolean(body.done) });
        const detail = await getSessionDetail(sid);
        return sendJson(res, 201, { ok: true, item, session: detail });
      }

      const taskItemMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/tasks\/([^/]+)$/);
      if (taskItemMatch && (method === "PATCH" || method === "DELETE")) {
        const sid = decodeURIComponent(taskItemMatch[1]);
        const tid = decodeURIComponent(taskItemMatch[2]);
        if (method === "PATCH") {
          const body = await readBodyJson(req);
          const item = toggleTask(sid, tid, body.done);
          const detail = await getSessionDetail(sid);
          return sendJson(res, 200, { ok: true, item, session: detail });
        }
        removeTask(sid, tid);
        const detail = await getSessionDetail(sid);
        return sendJson(res, 200, { ok: true, session: detail });
      }

      if (method === "GET" && pathname === "/api/history") {
        const sessionId = url.searchParams.get("sessionId") || null;
        const limit = Number(url.searchParams.get("limit") || 80);
        const hist = getChangeHistory({ sessionId, workspace: process.cwd(), limit });
        return sendJson(res, 200, hist);
      }

      const diffMatch = pathname.match(/^\/api\/history\/([^/]+)\/diff$/);
      if (method === "GET" && diffMatch) {
        const diff = getSnapshotDiff(decodeURIComponent(diffMatch[1]));
        return sendJson(res, 200, diff);
      }

      if (method === "POST" && pathname === "/api/rollback") {
        const body = await readBodyJson(req);
        if (!body.snapshotId) {
          return sendJson(res, 400, { ok: false, error: "Wymagane pole snapshotId." });
        }
        const out = rollbackSnapshot(body.snapshotId);
        return sendJson(res, 200, out);
      }

      if (method === "GET" && pathname === "/api/config") {
        return sendJson(res, 200, { config: loadConfig(), profiles: PROFILES });
      }

      if (method === "PATCH" && pathname === "/api/config") {
        const body = await readBodyJson(req);
        let updated;
        if (body.profile && body.applyPreset !== false && !body.hardware && !body.budget && !body.guardian) {
          updated = applyProfile(body.profile);
        } else {
          updated = saveConfig(body);
        }
        return sendJson(res, 200, { ok: true, config: updated });
      }

      if (method === "GET" && pathname === "/api/github") {
        return sendJson(res, 200, getGithubStatus(process.cwd()));
      }

      if (method === "GET" && pathname === "/api/gdrive") {
        return sendJson(res, 200, getGdriveStatus());
      }

      if (method === "POST" && pathname === "/api/gdrive/backup") {
        const body = await readBodyJson(req);
        const out = backupToGdrive({
          includeWorkspace: Boolean(body.includeWorkspace),
          workspacePath: process.cwd(),
        });
        return sendJson(res, out.ok ? 200 : 400, out);
      }

      if (method === "POST" && pathname === "/api/hooks/install") {
        const out = installHooksAndStatusline();
        return sendJson(res, 200, out);
      }

      if (method === "POST" && pathname === "/api/demo") {
        const body = await readBodyJson(req);
        const out = body.action === "clear" ? clearDemoData() : seedDemoData();
        return sendJson(res, 200, out);
      }

      if (method === "GET" && pathname === "/api/remote-input/status") {
        return sendJson(res, 200, { ok: true, ...inputCtrl.getStatus() });
      }

      if (method === "POST" && pathname === "/api/remote-input") {
        const body = await readBodyJson(req);
        const events = Array.isArray(body?.events) ? body.events.slice(0, 40) : [body];
        const results = [];
        for (const evt of events) {
          results.push(await inputCtrl.dispatch(evt));
        }
        const allOk = results.every((r) => r.ok);
        return sendJson(res, allOk ? 200 : 400, {
          ok: allOk,
          count: results.length,
          results,
          error: allOk ? undefined : results.find((r) => !r.ok)?.error,
        });
      }

      if (method === "GET" && pathname === "/api/phone/info") {
        const addrObj = server.address();
        const boundPort = typeof addrObj === "object" && addrObj ? addrObj.port : port;
        const urls = buildPhoneUrls({ port: boundPort, token: effectiveToken });
        return sendJson(res, 200, {
          ok: true,
          authRequired: requireAuth,
          ...urls,
          inputStatus: inputCtrl.getStatus(),
        });
      }

      if (method === "GET" && pathname === "/api/phone/qr.svg") {
        const addrObj = server.address();
        const boundPort = typeof addrObj === "object" && addrObj ? addrObj.port : port;
        const urls = buildPhoneUrls({ port: boundPort, token: effectiveToken });
        const qr = generateQrSvg(urls.touchpadUrl);
        if (!qr.ok) {
          return sendJson(res, 503, { ok: false, error: qr.error, url: urls.touchpadUrl });
        }
        res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-store" });
        return res.end(qr.output);
      }

      return sendJson(res, 404, { ok: false, error: `Nieznany endpoint: ${method} ${pathname}` });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err?.message || String(err) });
    }
  });

  const wsHub = attachWebSocketServer(server, {
    path: "/ws/input",
    verifyAuth: isAuthorized,
    onMessage: async (text, client) => {
      try {
        const msg = JSON.parse(text);
        const list = Array.isArray(msg?.events) ? msg.events.slice(0, 40) : [msg];
        for (const evt of list) {
          const res = await inputCtrl.dispatch(evt);
          if (res.pong) {
            client.sendJson({ ok: true, pong: true });
          } else if (!res.ok) {
            client.sendJson({ ok: false, error: res.error });
          }
        }
      } catch {
        client.sendJson({ ok: false, error: "Nieprawidłowy JSON w komunikacie WebSocket." });
      }
    },
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;

  const close = () =>
    new Promise((resolve) => {
      if (sseTimer) {
        clearInterval(sseTimer);
        sseTimer = null;
      }
      for (const res of sseClients) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      wsHub.closeAll();
      if (ownsInputCtrl) inputCtrl.close();
      server.close(() => resolve());
    });

  return {
    server,
    host,
    port: actualPort,
    requireAuth,
    token: effectiveToken,
    close,
  };
}

export async function startWebServer({ port = 4780, host = "127.0.0.1", token = "", keepAlive = true } = {}) {
  const srv = await createWebServer({ port, host, token });
  const urls = buildPhoneUrls({ port: srv.port, token: srv.token });
  const isLan = !isLoopbackHost(host);

  console.log(`\n🚀 Antigravity K53 Mission Control + Myszka Telefonem uruchomione!`);
  console.log(`   Pulpit lokalny:       ${urls.localDashboardUrl}`);
  if (isLan) {
    console.log(`   Pulpit w sieci Wi-Fi: ${urls.dashboardUrl}`);
    console.log(`   📱 Touchpad telefon:  ${urls.touchpadUrl}`);
    const qr = generateQrText(urls.touchpadUrl);
    if (qr.ok) {
      console.log(`\nZeskanuj telefonem (w tej samej sieci Wi-Fi):\n${qr.output}`);
    }
  } else if (srv.requireAuth) {
    console.log(`   🔐 Token dostępu:     ${srv.token}`);
  }
  console.log(`   Zatrzymaj: Ctrl + C\n`);

  if (keepAlive) {
    await new Promise((resolve) => {
      const stop = async () => {
        await srv.close();
        resolve();
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
  }
  return srv;
}

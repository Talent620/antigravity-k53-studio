(() => {
  const urlToken = new URLSearchParams(window.location.search).get("token") || "";
  if (urlToken) {
    sessionStorage.setItem("k53_token", urlToken);
  }
  const getToken = () => sessionStorage.getItem("k53_token") || "";

  let state = {
    overview: null,
    selectedSessionId: null,
    history: null,
    selectedSnapshotId: null,
  };

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.hidden = false;
    setTimeout(() => {
      el.hidden = true;
    }, 3200);
  }

  async function api(path, opts = {}) {
    const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    const tok = getToken();
    if (tok) headers.Authorization = `Bearer ${tok}`;

    const res = await fetch(path, { ...opts, headers });
    if (res.status === 401) {
      const entered = window.prompt("Podaj token dostępu (wyświetlony w terminalu przy starcie agy-k53 ui):");
      if (entered) {
        sessionStorage.setItem("k53_token", entered.trim());
        return api(path, opts);
      }
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function gradePillClass(grade) {
    if (grade === "S" || grade === "A") return "pill-green";
    if (grade === "B" || grade === "C") return "pill-yellow";
    return "pill-red";
  }

  function statusLabel(s) {
    const map = {
      active: ["Aktywna", "pill-cyan"],
      waiting_review: ["Czeka na zgodę", "pill-yellow"],
      interrupted: ["Do wznowienia (przerwana)", "pill-yellow"],
      resumable: ["Do wznowienia", "pill-dim"],
      completed: ["Ukończona", "pill-green"],
      error: ["Błąd", "pill-red"],
    };
    return map[s] || [s || "nieznany", "pill-dim"];
  }

  function renderOverview() {
    const ov = state.overview;
    if (!ov) return;
    const { sys, agy, hooks, config, daily, stats, sessions, github, gdrive } = ov;

    document.getElementById("badge-sessions").textContent = String(sessions.length);

    const freeRamPct = sys.memory.totalMB ? Math.round((sys.memory.availableMB / sys.memory.totalMB) * 100) : 0;
    const kpiHtml = `
      <div class="kpi-card">
        <div class="kpi-label">Aktywne sesje / Do wznowienia</div>
        <div class="kpi-value">${stats.activeCount} <span class="muted">/ ${stats.resumableCount}</span></div>
        <div class="kpi-sub">Limit K53TK: maks. ${config.hardware.maxConcurrentSessions} jednoczesne</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Średnia ocena i postęp zadań</div>
        <div class="kpi-value">${stats.avgScore}/100 <span class="muted">(${stats.avgProgressPct}%)</span></div>
        <div class="kpi-sub">Wszystkich sesji: ${stats.totalSessions}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Wolna pamięć RAM (4 GB K53TK)</div>
        <div class="kpi-value">${sys.memory.availableMB} MB <span class="muted">(${freeRamPct}%)</span></div>
        <div class="kpi-sub">Swap/zram: ${sys.swaps.totalSwapMB} MB ${sys.swaps.hasZram ? "· zram OK" : "· brak zram"}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Budżet tokenów dziś</div>
        <div class="kpi-value">${daily.totalTokens.toLocaleString()}</div>
        <div class="kpi-sub">Limit: ${config.budget.dailyTokenCap.toLocaleString()} · szac. $${Number(daily.estimatedUsd || 0).toFixed(2)}</div>
      </div>
    `;
    document.getElementById("overview-kpis").innerHTML = kpiHtml;

    const compatBadge = document.getElementById("compat-badge");
    compatBadge.textContent = agy.needsQemu
      ? agy.qemuAvailable
        ? "QEMU Compat OK"
        : "Brak QEMU!"
      : "Natywny CPU";
    compatBadge.className = `pill ${agy.needsQemu && !agy.qemuAvailable ? "pill-red" : "pill-green"}`;

    document.getElementById("hardware-box").innerHTML = `
      <div class="kv-row"><span>Procesor</span><strong>${esc(sys.cpu.modelName)} (${sys.cpu.cores} rdzenie)</strong></div>
      <div class="kv-row"><span>Brakujące instrukcje agy</span><strong>${sys.cpu.missingAgyFlags.length ? esc(sys.cpu.missingAgyFlags.join(", ")) : "Brak"}</strong></div>
      <div class="kv-row"><span>Binarka Antigravity CLI</span><strong>${agy.installed ? esc(agy.version || "zainstalowana") : "Brak (uruchom install.sh)"}</strong></div>
      <div class="kv-row"><span>Wrapper QEMU + GOMEMLIMIT</span><strong>${agy.wrapped ? `Aktywny (${esc(config.hardware.goMemLimit)})` : "Nieaktywny"}</strong></div>
      <div class="kv-row"><span>Hooki Strażnika &amp; statusLine</span><strong>${hooks.hooksInstalled && hooks.statusLineInstalled ? "Aktywne ✔" : "Wymagają instalacji"}</strong></div>
      <div class="kv-row"><span>Dysk (${esc(sys.disk.mount)})</span><strong>Wolne ${sys.disk.availMB} MB (${100 - sys.disk.usedPercent}%)</strong></div>
    `;

    const avgBadge = document.getElementById("avg-grade-badge");
    avgBadge.textContent = `Profil: ${config.profile.toUpperCase()}`;
    avgBadge.className = "pill pill-cyan";

    const quickBox = document.getElementById("quick-sessions-box");
    if (sessions.length === 0) {
      quickBox.innerHTML = `<p class="muted">Brak zapisanych sesji. Uruchom <code>agy-k53</code> lub kliknij <strong>+ Dane demo</strong> u góry.</p>`;
    } else {
      quickBox.innerHTML = sessions.slice(0, 5).map((s) => {
        const [stLabel, stCls] = statusLabel(s.status);
        return `
          <div class="list-item" data-open-session="${esc(s.id)}">
            <div class="list-item-top">
              <span class="list-item-title">${esc(s.title)}</span>
              <span>
                <span class="pill ${stCls}">${stLabel}</span>
                <span class="pill ${gradePillClass(s.grade)}">${s.score}/100 (${s.grade})</span>
              </span>
            </div>
            <div class="list-item-meta">
              <span>Postęp: <strong>${s.progressPct}%</strong></span>
              <span>Kontekst: ${Math.round(s.contextPct || 0)}%</span>
              <span><code>${esc(s.resumeCommand)}</code></span>
            </div>
            <div class="progress-bar"><div class="progress-fill" style="width:${s.progressPct}%"></div></div>
          </div>
        `;
      }).join("");

      quickBox.querySelectorAll("[data-open-session]").forEach((el) => {
        el.addEventListener("click", () => {
          state.selectedSessionId = el.dataset.openSession;
          switchTab("sessions");
          renderSessions();
          loadSessionDetail(state.selectedSessionId);
        });
      });
    }

    // Integracje
    const ghBadge = document.getElementById("gh-badge");
    ghBadge.textContent = github.authenticated ? `Połączono (${github.account || "OK"})` : "Wymaga logowania";
    ghBadge.className = `pill ${github.authenticated ? "pill-green" : "pill-yellow"}`;
    document.getElementById("github-box").innerHTML = `
      <div class="kv-row"><span>gh CLI</span><strong>${esc(github.ghVersion || "Brak")}</strong></div>
      <div class="kv-row"><span>Gałąź / Repozytorium</span><strong>${github.git ? `${esc(github.git.branch)} (${esc(github.git.originUrl || "lokalne")})` : "Brak repo Git w bieżącym katalogu"}</strong></div>
      <div class="kv-row"><span>Niezatwierdzone pliki</span><strong>${github.git ? github.git.dirtyCount : 0}</strong></div>
      <div class="kv-row"><span>MCP GitHub</span><strong>${github.mcpConfigured ? "Skonfigurowane (lazy)" : "Nie skonfigurowano"}</strong></div>
    `;

    const gdBadge = document.getElementById("gd-badge");
    gdBadge.textContent = gdrive.ready ? `Połączono (${gdrive.remoteName}:)` : "Wymaga konfiguracji";
    gdBadge.className = `pill ${gdrive.ready ? "pill-green" : "pill-yellow"}`;
    document.getElementById("gdrive-box").innerHTML = `
      <div class="kv-row"><span>rclone</span><strong>${esc(gdrive.rcloneVersion || "Brak (sudo apt install rclone)")}</strong></div>
      <div class="kv-row"><span>Remote / Folder</span><strong>${esc(gdrive.remoteName)}:${esc(gdrive.remoteFolder)}</strong></div>
      <div class="kv-row"><span>MCP k53-gdrive</span><strong>${gdrive.mcpConfigured ? "Skonfigurowane (lazy)" : "Nie skonfigurowano"}</strong></div>
      <div class="kv-row"><span>Ostatni backup</span><strong>${gdrive.lastBackup?.backedUpAt ? esc(gdrive.lastBackup.backedUpAt.slice(0, 19)) : "Brak"}</strong></div>
    `;

    syncConfigForm(config);
  }

  function renderSessions() {
    const sessions = state.overview?.sessions || [];
    const listEl = document.getElementById("sessions-list");
    if (sessions.length === 0) {
      listEl.innerHTML = `<p class="muted">Brak sesji.</p>`;
      return;
    }
    if (!state.selectedSessionId || !sessions.some((s) => s.id === state.selectedSessionId)) {
      state.selectedSessionId = sessions[0].id;
    }

    listEl.innerHTML = sessions.map((s) => {
      const [stLabel, stCls] = statusLabel(s.status);
      const selected = s.id === state.selectedSessionId ? "selected" : "";
      return `
        <div class="list-item ${selected}" data-sid="${esc(s.id)}">
          <div class="list-item-top">
            <span class="list-item-title">${esc(s.title)}</span>
            <span class="pill ${gradePillClass(s.grade)}">${s.score} (${s.grade})</span>
          </div>
          <div class="list-item-meta">
            <span class="pill ${stCls}">${stLabel}</span>
            <span>${s.progressPct}%</span>
            <span>Ctx ${Math.round(s.contextPct || 0)}%</span>
          </div>
          <div class="progress-bar"><div class="progress-fill" style="width:${s.progressPct}%"></div></div>
        </div>
      `;
    }).join("");

    listEl.querySelectorAll("[data-sid]").forEach((el) => {
      el.addEventListener("click", () => {
        state.selectedSessionId = el.dataset.sid;
        renderSessions();
        loadSessionDetail(state.selectedSessionId);
      });
    });
  }

  async function loadSessionDetail(id) {
    if (!id) return;
    try {
      const s = await api(`/api/sessions/${encodeURIComponent(id)}`);
      const [stLabel, stCls] = statusLabel(s.status);
      const dims = Object.values(s.breakdown || {});
      const tasks = s.tasks || [];

      const html = `
        <div class="card-head">
          <div>
            <h2>${esc(s.title)}</h2>
            <span class="muted">ID: <code>${esc(s.id)}</code> · Katalog: <code>${esc(s.workspace || "-")}</code></span>
          </div>
          <div>
            <span class="pill ${stCls}">${stLabel}</span>
            <span class="pill ${gradePillClass(s.grade)}">Ocena: ${s.score}/100 (${s.grade})</span>
          </div>
        </div>

        <div class="kv-row"><span>Postęp zadania</span><strong>${s.progressPct}% (${s.tasksTotal ? `${s.tasksDone}/${s.tasksTotal} punktów checklisty` : "na bazie kamieni milowych"})</strong></div>
        <div class="progress-bar" style="margin-bottom:12px;"><div class="progress-fill" style="width:${s.progressPct}%"></div></div>

        <div class="breakdown-grid">
          ${dims.map((d) => `
            <div class="dim-box">
              <div class="muted">${esc(d.label)}</div>
              <strong>${d.points} / ${d.max} pkt</strong>
            </div>
          `).join("")}
        </div>

        <div class="kv-list" style="margin:10px 0;">
          <div class="kv-row"><span>Polecenie wznowienia</span><span><code>${esc(s.resumeCommand)}</code> <button class="btn btn-secondary" data-copy-cmd="${esc(s.resumeCommand)}">Kopiuj</button></span></div>
          <div class="kv-row"><span>Model / Kontekst / Quota</span><strong>${esc(s.model || "-")} · Ctx ${Math.round(s.contextPct || 0)}% · Quota ${s.quotaMinRemainingPct ?? "--"}%</strong></div>
          <div class="kv-row"><span>Ostatni checkpoint</span><strong>${esc(s.checkpoint || "Brak")}</strong></div>
        </div>

        ${(s.tips || []).length ? `
          <div style="margin:12px 0;">
            <strong class="muted">Wskazówki Strażnika (jak podnieść ocenę i oszczędzić limity):</strong>
            <ul class="bullet-list" style="margin-top:6px;">${s.tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
          </div>
        ` : ""}

        <div style="margin-top:14px;">
          <h3>Checklista zadania (aktualizuje % na żywo)</h3>
          <div class="stack-list" id="session-tasks-box">
            ${tasks.length === 0 ? `<p class="muted">Brak punktów checklisty — dodaj poniżej lub utwórz <code>task.md</code> w artefaktach.</p>` : tasks.map((t) => `
              <div class="task-row ${t.done ? "done" : ""}">
                <label>
                  <input type="checkbox" data-toggle-task="${esc(t.id)}" ${t.done ? "checked" : ""} />
                  <span>${esc(t.title)}</span>
                </label>
                <button class="btn btn-ghost" data-del-task="${esc(t.id)}" title="Usuń">✕</button>
              </div>
            `).join("")}
          </div>
          <form id="add-task-form" class="inline-form">
            <input type="text" id="new-task-input" placeholder="Nowy krok zadania..." required />
            <button type="submit" class="btn btn-primary">+ Dodaj krok</button>
          </form>
        </div>
      `;

      const container = document.getElementById("session-detail-card");
      container.innerHTML = html;

      container.querySelectorAll("[data-copy-cmd]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await navigator.clipboard?.writeText(btn.dataset.copyCmd).catch(() => {});
          showToast(`Skopiowano: ${btn.dataset.copyCmd}`);
        });
      });

      container.querySelectorAll("[data-toggle-task]").forEach((cb) => {
        cb.addEventListener("change", async () => {
          await api(`/api/sessions/${encodeURIComponent(s.id)}/tasks/${encodeURIComponent(cb.dataset.toggleTask)}`, {
            method: "PATCH",
            body: JSON.stringify({ done: cb.checked }),
          });
          await refreshOverview();
          await loadSessionDetail(s.id);
        });
      });

      container.querySelectorAll("[data-del-task]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await api(`/api/sessions/${encodeURIComponent(s.id)}/tasks/${encodeURIComponent(btn.dataset.delTask)}`, {
            method: "DELETE",
          });
          await refreshOverview();
          await loadSessionDetail(s.id);
        });
      });

      const addForm = document.getElementById("add-task-form");
      addForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const inp = document.getElementById("new-task-input");
        if (!inp.value.trim()) return;
        await api(`/api/sessions/${encodeURIComponent(s.id)}/tasks`, {
          method: "POST",
          body: JSON.stringify({ title: inp.value.trim() }),
        });
        inp.value = "";
        await refreshOverview();
        await loadSessionDetail(s.id);
      });
    } catch (err) {
      showToast(`Błąd wczytywania sesji: ${err.message}`);
    }
  }

  async function loadHistory() {
    try {
      const hist = await api("/api/history");
      state.history = hist;
      const changes = hist.changes || [];
      document.getElementById("badge-history").textContent = String(changes.length);

      const listEl = document.getElementById("history-list");
      if (changes.length === 0) {
        listEl.innerHTML = `<p class="muted">Brak zarejestrowanych zmian plików.</p>`;
        return;
      }

      listEl.innerHTML = changes.map((c) => {
        const selected = c.snapshotId === state.selectedSnapshotId ? "selected" : "";
        return `
          <div class="list-item ${selected}" data-snap="${esc(c.snapshotId)}">
            <div class="list-item-top">
              <span class="list-item-title">${esc(c.filePath.split("/").slice(-2).join("/"))}</span>
              <span class="pill ${c.canRollback ? "pill-green" : "pill-dim"}">${esc(c.toolName)}</span>
            </div>
            <div class="list-item-meta">
              <span>${esc(c.timestamp.slice(0, 19))}</span>
              <span>Sesja: ${esc(c.sessionId.slice(0, 10))}</span>
            </div>
          </div>
        `;
      }).join("");

      listEl.querySelectorAll("[data-snap]").forEach((el) => {
        el.addEventListener("click", () => loadDiff(el.dataset.snap));
      });
    } catch (err) {
      showToast(`Błąd historii: ${err.message}`);
    }
  }

  async function loadDiff(snapshotId) {
    state.selectedSnapshotId = snapshotId;
    if (state.history) {
      document.querySelectorAll("#history-list [data-snap]").forEach((el) => {
        el.classList.toggle("selected", el.dataset.snap === snapshotId);
      });
    }
    try {
      const diff = await api(`/api/history/${encodeURIComponent(snapshotId)}/diff`);
      document.getElementById("diff-title").textContent = `Diff: ${diff.filePath} (+${diff.added} / -${diff.removed})`;
      const btn = document.getElementById("btn-rollback-selected");
      btn.style.display = "inline-flex";

      const linesHtml = diff.unified.split("\n").map((line) => {
        if (line.startsWith("+") && !line.startsWith("+++")) return `<span class="diff-add">${esc(line)}</span>`;
        if (line.startsWith("-") && !line.startsWith("---")) return `<span class="diff-del">${esc(line)}</span>`;
        if (line.startsWith("@@")) return `<span class="diff-hunk">${esc(line)}</span>`;
        return esc(line) + "\n";
      }).join("");
      document.getElementById("diff-viewer").innerHTML = linesHtml;
    } catch (err) {
      showToast(`Błąd diffu: ${err.message}`);
    }
  }

  function syncConfigForm(cfg) {
    const form = document.getElementById("config-form");
    if (!form || !cfg) return;
    form.guardianMode.value = cfg.guardian?.mode || "balanced";
    form.goMemLimit.value = cfg.hardware?.goMemLimit || "768MiB";
    form.maxConcurrentSessions.value = cfg.hardware?.maxConcurrentSessions ?? 2;
    form.dailyTokenCap.value = cfg.budget?.dailyTokenCap ?? 500000;
    form.sessionTokenCap.value = cfg.budget?.sessionTokenCap ?? 180000;
    form.contextWarnPct.value = cfg.budget?.contextWarnPct ?? 55;
    form.verifyOnStop.checked = cfg.guardian?.verifyOnStop !== false;
    form.scanSecrets.checked = cfg.guardian?.scanSecrets !== false;
    form.snapshotBeforeEdit.checked = cfg.guardian?.snapshotBeforeEdit !== false;
    form.hardStopOnCap.checked = Boolean(cfg.budget?.hardStopOnCap);
  }

  async function loadPhoneInfo() {
    try {
      const info = await api("/api/phone/info");
      const tok = getToken();
      const topLink = document.getElementById("top-touchpad-link");
      const openBtn = document.getElementById("btn-open-touchpad");
      const localHref = tok ? `/touchpad?token=${encodeURIComponent(tok)}` : "/touchpad";
      if (topLink) topLink.href = localHref;
      if (openBtn) openBtn.href = localHref;

      const badge = document.getElementById("phone-backend-badge");
      const st = info.inputStatus || {};
      if (badge) {
        badge.textContent = st.ready ? `${st.backend} (${st.display || st.sessionType})` : "Brak xdotool!";
        badge.className = `pill ${st.ready ? "pill-green" : "pill-red"}`;
      }

      const box = document.getElementById("phone-info-box");
      if (box) {
        box.innerHTML = `
          <div class="kv-row"><span>Link w sieci Wi-Fi (LAN)</span><code>${esc(info.touchpadUrl)}</code></div>
          <div class="kv-row"><span>Główne IP laptopa</span><strong>${esc(info.primaryIp)}</strong></div>
          <div class="kv-row"><span>Sterownik myszy / klawiatury</span><strong>${esc(st.backend)} (xclip: ${st.tools?.xclip ? "TAK" : "NIE"})</strong></div>
          <div class="kv-row"><span>Autoryzacja tokenem</span><strong>${info.authRequired ? "Włączona ✔" : "Tylko localhost"}</strong></div>
        `;
      }

      const copyBtn = document.getElementById("btn-copy-phone-url");
      if (copyBtn) {
        copyBtn.onclick = async () => {
          await navigator.clipboard?.writeText(info.touchpadUrl).catch(() => {});
          showToast("Skopiowano link Touchpada dla telefonu!");
        };
      }

      const qrBox = document.getElementById("phone-qr-box");
      if (qrBox) {
        const headers = {};
        if (tok) headers.Authorization = `Bearer ${tok}`;
        const qrRes = await fetch("/api/phone/qr.svg", { headers });
        if (qrRes.ok) {
          const svg = await qrRes.text();
          qrBox.innerHTML = svg;
          const svgEl = qrBox.querySelector("svg");
          if (svgEl) {
            svgEl.style.width = "190px";
            svgEl.style.height = "190px";
          }
        } else {
          qrBox.innerHTML = `<span style="color:#444;font-size:12px;">Brak narzędzia <code>qrencode</code> — użyj linku obok.</span>`;
        }
      }
    } catch (err) {
      showToast(`Błąd info telefonu: ${err.message}`);
    }
  }

  function switchTab(name) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${name}`));
    if (name === "sessions") {
      renderSessions();
      if (state.selectedSessionId) loadSessionDetail(state.selectedSessionId);
    } else if (name === "history") {
      loadHistory();
    } else if (name === "phone") {
      loadPhoneInfo();
    }
  }

  async function refreshOverview() {
    try {
      state.overview = await api("/api/overview");
      renderOverview();
      renderSessions();
    } catch (err) {
      showToast(`Błąd odświeżania: ${err.message}`);
    }
  }

  // Event listeners
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  document.getElementById("btn-refresh").addEventListener("click", () => {
    refreshOverview();
    loadHistory();
    loadPhoneInfo();
  });

  document.getElementById("btn-seed-demo").addEventListener("click", async () => {
    await api("/api/demo", { method: "POST", body: JSON.stringify({ action: "seed" }) });
    showToast("Dodano przykładowe sesje demo.");
    await refreshOverview();
    await loadHistory();
  });

  document.getElementById("btn-clear-demo").addEventListener("click", async () => {
    await api("/api/demo", { method: "POST", body: JSON.stringify({ action: "clear" }) });
    showToast("Usunięto dane demo.");
    await refreshOverview();
    await loadHistory();
  });

  document.getElementById("btn-rollback-selected").addEventListener("click", async () => {
    if (!state.selectedSnapshotId) return;
    if (!window.confirm("Przywrócić plik do stanu sprzed tej zmiany? (Wcześniej zapiszemy kopię obecnej wersji).")) return;
    const out = await api("/api/rollback", {
      method: "POST",
      body: JSON.stringify({ snapshotId: state.selectedSnapshotId }),
    });
    showToast(`Przywrócono: ${out.filePath}`);
    await loadHistory();
    await loadDiff(state.selectedSnapshotId);
  });

  document.querySelectorAll(".preset-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await api("/api/config", { method: "PATCH", body: JSON.stringify({ profile: btn.dataset.profile }) });
      showToast(`Zastosowano profil: ${btn.dataset.profile}`);
      await refreshOverview();
    });
  });

  document.getElementById("config-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    await api("/api/config", {
      method: "PATCH",
      body: JSON.stringify({
        hardware: {
          goMemLimit: f.goMemLimit.value.trim(),
          maxConcurrentSessions: Number(f.maxConcurrentSessions.value),
        },
        guardian: {
          mode: f.guardianMode.value,
          verifyOnStop: f.verifyOnStop.checked,
          scanSecrets: f.scanSecrets.checked,
          snapshotBeforeEdit: f.snapshotBeforeEdit.checked,
        },
        budget: {
          dailyTokenCap: Number(f.dailyTokenCap.value),
          sessionTokenCap: Number(f.sessionTokenCap.value),
          contextWarnPct: Number(f.contextWarnPct.value),
          hardStopOnCap: f.hardStopOnCap.checked,
        },
      }),
    });
    showToast("Zapisano konfigurację.");
    await refreshOverview();
  });

  document.getElementById("btn-install-hooks").addEventListener("click", async () => {
    const out = await api("/api/hooks/install", { method: "POST", body: "{}" });
    showToast(`Hooki zainstalowane w ${out.hooksFile}`);
    await refreshOverview();
  });

  document.getElementById("btn-gdrive-backup").addEventListener("click", async () => {
    try {
      const out = await api("/api/gdrive/backup", { method: "POST", body: JSON.stringify({ includeWorkspace: false }) });
      showToast(`Kopia wysłana na Dysk Google: ${out.targetK53}`);
      await refreshOverview();
    } catch (err) {
      showToast(`Google Drive: ${err.message}`);
    }
  });

  // SSE Live Stream
  function connectSse() {
    const tok = getToken();
    const esUrl = tok ? `/api/events?token=${encodeURIComponent(tok)}` : "/api/events";
    const es = new EventSource(esUrl);
    const pill = document.getElementById("live-pill");

    es.onopen = () => {
      pill.textContent = "● LIVE SSE";
      pill.className = "pill pill-green";
    };
    es.addEventListener("overview", (ev) => {
      try {
        state.overview = JSON.parse(ev.data);
        renderOverview();
      } catch {
        // ignore parse error
      }
    });
    es.onerror = () => {
      pill.textContent = "Rozłączono — ponawiam…";
      pill.className = "pill pill-yellow";
    };
  }

  refreshOverview();
  loadHistory();
  connectSse();
})();

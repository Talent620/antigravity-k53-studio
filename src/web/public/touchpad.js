(() => {
  const urlToken = new URLSearchParams(window.location.search).get("token") || "";
  if (urlToken) {
    localStorage.setItem("k53_phone_token", urlToken);
    sessionStorage.setItem("k53_token", urlToken);
  }
  const getToken = () =>
    localStorage.getItem("k53_phone_token") || sessionStorage.getItem("k53_token") || "";

  // Zachowaj token w linku powrotu do pulpitu
  const dashLink = document.getElementById("link-dashboard");
  if (getToken()) {
    dashLink.href = `/?token=${encodeURIComponent(getToken())}`;
  }

  const connBadge = document.getElementById("conn-badge");
  const backendLabel = document.getElementById("backend-label");
  const padFeedback = document.getElementById("pad-feedback");
  const padEl = document.getElementById("pad");
  const scrollStrip = document.getElementById("scroll-strip");

  let sensitivity = Number(localStorage.getItem("k53_tp_sens") || 1.5);
  let scrollSpeed = Number(localStorage.getItem("k53_tp_scroll") || 1.0);
  let naturalScroll = localStorage.getItem("k53_tp_nat") !== "0";

  const sensRange = document.getElementById("sens-range");
  const scrollRange = document.getElementById("scroll-range");
  const natCheck = document.getElementById("natural-scroll");
  sensRange.value = String(sensitivity);
  scrollRange.value = String(scrollSpeed);
  natCheck.checked = naturalScroll;
  document.getElementById("sens-val").textContent = `${sensitivity.toFixed(1)}×`;
  document.getElementById("scroll-val").textContent = `${scrollSpeed.toFixed(1)}×`;

  sensRange.addEventListener("input", () => {
    sensitivity = Number(sensRange.value);
    localStorage.setItem("k53_tp_sens", String(sensitivity));
    document.getElementById("sens-val").textContent = `${sensitivity.toFixed(1)}×`;
  });
  scrollRange.addEventListener("input", () => {
    scrollSpeed = Number(scrollRange.value);
    localStorage.setItem("k53_tp_scroll", String(scrollSpeed));
    document.getElementById("scroll-val").textContent = `${scrollSpeed.toFixed(1)}×`;
  });
  natCheck.addEventListener("change", () => {
    naturalScroll = natCheck.checked;
    localStorage.setItem("k53_tp_nat", naturalScroll ? "1" : "0");
  });

  document.getElementById("btn-settings").addEventListener("click", () => {
    const d = document.getElementById("settings-drawer");
    d.hidden = !d.hidden;
  });

  function flashFeedback(msg) {
    padFeedback.textContent = msg;
    clearTimeout(flashFeedback._t);
    flashFeedback._t = setTimeout(() => {
      padFeedback.textContent = "";
    }, 900);
  }

  // WebSocket + HTTP fallback
  let ws = null;
  let wsReady = false;
  let reconnectTimer = null;

  function connectWs() {
    const tok = getToken();
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${window.location.host}/ws/input${tok ? `?token=${encodeURIComponent(tok)}` : ""}`;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      wsReady = false;
      return;
    }

    ws.onopen = () => {
      wsReady = true;
      connBadge.textContent = "● Połączono (WS)";
      connBadge.className = "badge badge-ok";
    };

    ws.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data && data.ok === false && data.error) {
          flashFeedback(`⚠ ${data.error}`);
        }
      } catch {
        // ignore
      }
    };

    ws.onclose = () => {
      wsReady = false;
      connBadge.textContent = "Ponowne łączenie…";
      connBadge.className = "badge badge-warn";
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connectWs, 1800);
    };

    ws.onerror = () => {
      wsReady = false;
    };
  }

  async function sendInput(evt) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(evt));
      return;
    }
    const headers = { "Content-Type": "application/json" };
    const tok = getToken();
    if (tok) headers.Authorization = `Bearer ${tok}`;
    try {
      const res = await fetch("/api/remote-input", {
        method: "POST",
        headers,
        body: JSON.stringify(evt),
      });
      if (res.status === 401) {
        const entered = window.prompt("Podaj token dostępu telefonu (z ekranu laptopa):");
        if (entered) {
          localStorage.setItem("k53_phone_token", entered.trim());
          connectWs();
        }
      }
    } catch {
      connBadge.textContent = "Brak połączenia";
      connBadge.className = "badge badge-err";
    }
  }

  // Sprawdz status backendu xdotool/ydotool
  (async () => {
    try {
      const headers = {};
      const tok = getToken();
      if (tok) headers.Authorization = `Bearer ${tok}`;
      const r = await fetch("/api/remote-input/status", { headers });
      if (r.ok) {
        const st = await r.json();
        backendLabel.textContent = st.ready ? `${st.backend} (${st.display || st.sessionType})` : "Brak xdotool!";
        if (!st.ready) flashFeedback(st.installHint || "Zainstaluj xdotool");
      }
    } catch {
      // ignore
    }
  })();

  connectWs();

  // Kolejkowanie ruchow kursora przez requestAnimationFrame
  let pendingDx = 0;
  let pendingDy = 0;
  let pendingScrollY = 0;
  let remX = 0;
  let remY = 0;
  let remScroll = 0;
  let rafScheduled = false;

  function flushMotion() {
    rafScheduled = false;
    if (pendingDx !== 0 || pendingDy !== 0) {
      const speed = Math.hypot(pendingDx, pendingDy);
      const accel = 1 + Math.min(1.8, speed * 0.04);
      const totalX = pendingDx * sensitivity * accel + remX;
      const totalY = pendingDy * sensitivity * accel + remY;
      const sendX = Math.trunc(totalX);
      const sendY = Math.trunc(totalY);
      remX = totalX - sendX;
      remY = totalY - sendY;
      pendingDx = 0;
      pendingDy = 0;
      if (sendX !== 0 || sendY !== 0) {
        sendInput({ type: "move", dx: sendX, dy: sendY });
      }
    }

    if (pendingScrollY !== 0) {
      const dir = naturalScroll ? -1 : 1;
      const scaled = (pendingScrollY / 18) * scrollSpeed * dir + remScroll;
      const ticks = Math.trunc(scaled);
      remScroll = scaled - ticks;
      pendingScrollY = 0;
      if (ticks !== 0) {
        sendInput({ type: "scroll", dy: ticks });
      }
    }
  }

  function scheduleFlush() {
    if (!rafScheduled) {
      rafScheduled = true;
      requestAnimationFrame(flushMotion);
    }
  }

  // Obsluga gestow na touch-padzie
  const activeTouches = new Map();
  let gestureStartMs = 0;
  let maxFingerCount = 0;
  let movedDistance = 0;
  let lastAvg = null;

  function getAvgPos(touches) {
    let x = 0;
    let y = 0;
    const n = touches.length;
    for (let i = 0; i < n; i++) {
      x += touches[i].clientX;
      y += touches[i].clientY;
    }
    return { x: x / n, y: y / n };
  }

  padEl.addEventListener("touchstart", (e) => {
    e.preventDefault();
    padEl.classList.add("active");
    if (activeTouches.size === 0) {
      gestureStartMs = Date.now();
      maxFingerCount = e.touches.length;
      movedDistance = 0;
    } else {
      maxFingerCount = Math.max(maxFingerCount, e.touches.length);
    }
    for (const t of e.changedTouches) {
      activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
    }
    lastAvg = getAvgPos(e.touches);
  }, { passive: false });

  padEl.addEventListener("touchmove", (e) => {
    e.preventDefault();
    const curAvg = getAvgPos(e.touches);
    if (!lastAvg) {
      lastAvg = curAvg;
      return;
    }
    const dx = curAvg.x - lastAvg.x;
    const dy = curAvg.y - lastAvg.y;
    lastAvg = curAvg;
    movedDistance += Math.hypot(dx, dy);

    if (e.touches.length === 1) {
      pendingDx += dx;
      pendingDy += dy;
      scheduleFlush();
    } else if (e.touches.length >= 2) {
      pendingScrollY += dy;
      scheduleFlush();
    }
  }, { passive: false });

  padEl.addEventListener("touchend", (e) => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      activeTouches.delete(t.identifier);
    }
    if (e.touches.length > 0) {
      lastAvg = getAvgPos(e.touches);
      return;
    }
    padEl.classList.remove("active");
    lastAvg = null;

    const elapsed = Date.now() - gestureStartMs;
    if (elapsed < 270 && movedDistance < 12) {
      if (maxFingerCount === 1) {
        sendInput({ type: "click", button: "left" });
        flashFeedback("Klik (LPM)");
      } else if (maxFingerCount === 2) {
        sendInput({ type: "click", button: "right" });
        flashFeedback("Prawy klik (PPM)");
      } else if (maxFingerCount >= 3) {
        sendInput({ type: "click", button: "middle" });
        flashFeedback("Środkowy klik");
      }
    }
  }, { passive: false });

  padEl.addEventListener("touchcancel", () => {
    activeTouches.clear();
    padEl.classList.remove("active");
    lastAvg = null;
  });

  // Obsluga myszy/desktopowego testowania touchpada
  let mouseDownPad = false;
  let lastMouse = null;
  padEl.addEventListener("mousedown", (e) => {
    mouseDownPad = true;
    lastMouse = { x: e.clientX, y: e.clientY };
    padEl.classList.add("active");
  });
  window.addEventListener("mousemove", (e) => {
    if (!mouseDownPad || !lastMouse) return;
    pendingDx += e.clientX - lastMouse.x;
    pendingDy += e.clientY - lastMouse.y;
    lastMouse = { x: e.clientX, y: e.clientY };
    scheduleFlush();
  });
  window.addEventListener("mouseup", () => {
    mouseDownPad = false;
    lastMouse = null;
    padEl.classList.remove("active");
  });

  // Dedykowany pasek scrolla po prawej stronie
  let lastStripY = null;
  scrollStrip.addEventListener("touchstart", (e) => {
    e.preventDefault();
    lastStripY = e.touches[0].clientY;
  }, { passive: false });
  scrollStrip.addEventListener("touchmove", (e) => {
    e.preventDefault();
    if (lastStripY === null) return;
    const curY = e.touches[0].clientY;
    pendingScrollY += curY - lastStripY;
    lastStripY = curY;
    scheduleFlush();
  }, { passive: false });
  scrollStrip.addEventListener("touchend", () => {
    lastStripY = null;
  });

  // Przyciski LPM / Przeciagnij / PPM
  document.getElementById("btn-left").addEventListener("click", () => {
    sendInput({ type: "click", button: "left" });
    flashFeedback("LPM");
  });
  document.getElementById("btn-right").addEventListener("click", () => {
    sendInput({ type: "click", button: "right" });
    flashFeedback("PPM");
  });

  const dragBtn = document.getElementById("btn-drag");
  let dragLocked = false;
  dragBtn.addEventListener("click", () => {
    dragLocked = !dragLocked;
    dragBtn.classList.toggle("locked", dragLocked);
    if (dragLocked) {
      dragBtn.textContent = "🔓 Puść";
      sendInput({ type: "mousedown", button: "left" });
      flashFeedback("Trzymanie LPM włączone");
    } else {
      dragBtn.textContent = "🔒 Przeciągnij";
      sendInput({ type: "mouseup", button: "left" });
      flashFeedback("Puszczono LPM");
    }
  });

  // Wpisywanie tekstu / dyktowanie glosowe z klawiatury telefonu
  const typeForm = document.getElementById("type-form");
  const typeInput = document.getElementById("type-input");
  typeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const txt = typeInput.value;
    if (!txt) return;
    await sendInput({ type: "type", text: txt });
    typeInput.value = "";
    flashFeedback("Wysłano tekst");
  });

  document.getElementById("btn-send-enter").addEventListener("click", () => {
    sendInput({ type: "key", key: "Enter" });
    flashFeedback("Enter");
  });

  document.querySelectorAll("[data-key]").forEach((btn) => {
    btn.addEventListener("click", () => {
      sendInput({ type: "key", key: btn.dataset.key });
      flashFeedback(btn.textContent.trim());
    });
  });
})();

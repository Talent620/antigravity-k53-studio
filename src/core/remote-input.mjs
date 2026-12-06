import { existsSync, readdirSync } from "node:fs";
import { execFile, execFileSync, spawn } from "node:child_process";
import { getHomeDir } from "../lib/paths.mjs";
import { runExec } from "../lib/exec.mjs";

export const ALLOWED_KEYS = {
  Enter: { xdotool: "Return", ydotool: ["28:1", "28:0"] },
  Return: { xdotool: "Return", ydotool: ["28:1", "28:0"] },
  BackSpace: { xdotool: "BackSpace", ydotool: ["14:1", "14:0"] },
  Escape: { xdotool: "Escape", ydotool: ["1:1", "1:0"] },
  Tab: { xdotool: "Tab", ydotool: ["15:1", "15:0"] },
  Up: { xdotool: "Up", ydotool: ["103:1", "103:0"] },
  Down: { xdotool: "Down", ydotool: ["108:1", "108:0"] },
  Left: { xdotool: "Left", ydotool: ["105:1", "105:0"] },
  Right: { xdotool: "Right", ydotool: ["106:1", "106:0"] },
  Home: { xdotool: "Home", ydotool: ["102:1", "102:0"] },
  End: { xdotool: "End", ydotool: ["107:1", "107:0"] },
  Page_Up: { xdotool: "Prior", ydotool: ["104:1", "104:0"] },
  Page_Down: { xdotool: "Next", ydotool: ["109:1", "109:0"] },
  Delete: { xdotool: "Delete", ydotool: ["111:1", "111:0"] },
  space: { xdotool: "space", ydotool: ["57:1", "57:0"] },
  "ctrl+c": { xdotool: "ctrl+c", ydotool: ["29:1", "46:1", "46:0", "29:0"] },
  "ctrl+v": { xdotool: "ctrl+v", ydotool: ["29:1", "47:1", "47:0", "29:0"] },
  "ctrl+x": { xdotool: "ctrl+x", ydotool: ["29:1", "45:1", "45:0", "29:0"] },
  "ctrl+z": { xdotool: "ctrl+z", ydotool: ["29:1", "44:1", "44:0", "29:0"] },
  "ctrl+a": { xdotool: "ctrl+a", ydotool: ["29:1", "30:1", "30:0", "29:0"] },
  "ctrl+s": { xdotool: "ctrl+s", ydotool: ["29:1", "31:1", "31:0", "29:0"] },
  "ctrl+w": { xdotool: "ctrl+w", ydotool: ["29:1", "17:1", "17:0", "29:0"] },
  "ctrl+t": { xdotool: "ctrl+t", ydotool: ["29:1", "20:1", "20:0", "29:0"] },
  "ctrl+l": { xdotool: "ctrl+l", ydotool: ["29:1", "38:1", "38:0", "29:0"] },
  "alt+Tab": { xdotool: "alt+Tab", ydotool: ["56:1", "15:1", "15:0", "56:0"] },
  "alt+F4": { xdotool: "alt+F4", ydotool: ["56:1", "62:1", "62:0", "56:0"] },
  Super_L: { xdotool: "Super_L", ydotool: ["125:1", "125:0"] },
  F5: { xdotool: "F5", ydotool: ["63:1", "63:0"] },
  F11: { xdotool: "F11", ydotool: ["87:1", "87:0"] },
  XF86AudioRaiseVolume: { xdotool: "XF86AudioRaiseVolume", ydotool: ["115:1", "115:0"] },
  XF86AudioLowerVolume: { xdotool: "XF86AudioLowerVolume", ydotool: ["114:1", "114:0"] },
  XF86AudioMute: { xdotool: "XF86AudioMute", ydotool: ["113:1", "113:0"] },
  XF86AudioPlay: { xdotool: "XF86AudioPlay", ydotool: ["164:1", "164:0"] },
};

const BUTTON_MAP = {
  left: { xdotool: 1, ydotoolClick: "0xC0", ydotoolDown: "0x40", ydotoolUp: "0x80" },
  middle: { xdotool: 2, ydotoolClick: "0xC2", ydotoolDown: "0x42", ydotoolUp: "0x82" },
  right: { xdotool: 3, ydotoolClick: "0xC1", ydotoolDown: "0x41", ydotoolUp: "0x81" },
};

function clampInt(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function validateInputEvent(evt) {
  if (!evt || typeof evt !== "object") {
    return { ok: false, error: "Zdarzenie musi być obiektem JSON." };
  }

  const type = String(evt.type || "").trim();
  switch (type) {
    case "move": {
      const dx = clampInt(evt.dx, -500, 500);
      const dy = clampInt(evt.dy, -500, 500);
      return { ok: true, event: { type, dx, dy } };
    }
    case "click":
    case "dblclick":
    case "mousedown":
    case "mouseup": {
      const button = String(evt.button || "left").toLowerCase();
      if (!BUTTON_MAP[button]) {
        return { ok: false, error: `Nieprawidłowy przycisk myszy: ${button}` };
      }
      return { ok: true, event: { type, button } };
    }
    case "scroll": {
      const dx = clampInt(evt.dx ?? 0, -30, 30);
      const dy = clampInt(evt.dy ?? 0, -30, 30);
      return { ok: true, event: { type, dx, dy } };
    }
    case "key": {
      const key = String(evt.key || "").trim();
      if (!Object.prototype.hasOwnProperty.call(ALLOWED_KEYS, key)) {
        return { ok: false, error: `Niedozwolony klawisz: ${key}` };
      }
      return { ok: true, event: { type, key } };
    }
    case "type": {
      if (typeof evt.text !== "string") {
        return { ok: false, error: "Pole text musi być ciągiem znaków." };
      }
      const normalized = evt.text.replace(/\r\n/g, "\n");
      if (normalized.length === 0) {
        return { ok: false, error: "Tekst nie może być pusty." };
      }
      if (normalized.length > 500) {
        return { ok: false, error: "Tekst przekracza limit 500 znaków." };
      }
      // Odrzucamy niebezpieczne znaki sterujące oprócz \n i \t
      for (let i = 0; i < normalized.length; i++) {
        const code = normalized.charCodeAt(i);
        if (code < 32 && code !== 9 && code !== 10) {
          return { ok: false, error: "Tekst zawiera niedozwolone znaki sterujące." };
        }
      }
      return { ok: true, event: { type, text: normalized } };
    }
    case "ping": {
      return { ok: true, event: { type: "ping" } };
    }
    default:
      return { ok: false, error: `Nieznany typ zdarzenia: ${type}` };
  }
}

export function resolveX11Env(customEnv = process.env) {
  const env = { ...customEnv };
  if (!env.DISPLAY) {
    let detected = ":0";
    try {
      if (existsSync("/tmp/.X11-unix")) {
        const sockets = readdirSync("/tmp/.X11-unix")
          .filter((f) => /^X\d+$/.test(f))
          .sort();
        if (sockets.length > 0) {
          detected = `:${sockets[0].slice(1)}`;
        }
      }
    } catch {
      // ignore
    }
    env.DISPLAY = detected;
  }

  if (!env.XAUTHORITY || !existsSync(env.XAUTHORITY)) {
    const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
    const home = getHomeDir();
    const candidates = [
      `${home}/.Xauthority`,
      `/run/user/${uid}/gdm/Xauthority`,
      `/run/user/${uid}/lightdm/Xauthority`,
    ];
    try {
      const runDir = `/run/user/${uid}`;
      if (existsSync(runDir)) {
        for (const f of readdirSync(runDir)) {
          if (f.startsWith("xauth_") || f.startsWith(".mutter-Xwaylandauth")) {
            candidates.push(`${runDir}/${f}`);
          }
        }
      }
    } catch {
      // ignore
    }
    const found = candidates.find((p) => existsSync(p));
    if (found) env.XAUTHORITY = found;
  }

  return env;
}

function cmdExists(name) {
  const res = runExec("which", [name], { timeout: 1200 });
  return res.ok && Boolean(res.stdout.trim());
}

export function detectInputBackend() {
  const sessionType = (process.env.XDG_SESSION_TYPE || "").toLowerCase();
  const hasWayland = sessionType === "wayland" || Boolean(process.env.WAYLAND_DISPLAY);
  const hasXdotool = cmdExists("xdotool");
  const hasYdotool = cmdExists("ydotool");
  const hasXclip = cmdExists("xclip");
  const hasWlCopy = cmdExists("wl-copy");
  const hasWtype = cmdExists("wtype");
  const x11Env = resolveX11Env();

  let backend = "none";
  if (!hasWayland && hasXdotool) {
    backend = "xdotool";
  } else if (hasWayland && hasYdotool) {
    backend = "ydotool";
  } else if (hasXdotool && (x11Env.DISPLAY || existsSync("/tmp/.X11-unix"))) {
    backend = "xdotool";
  } else if (hasYdotool) {
    backend = "ydotool";
  }

  return {
    backend,
    sessionType: hasWayland ? "wayland" : "x11",
    display: x11Env.DISPLAY || null,
    hasXauthority: Boolean(x11Env.XAUTHORITY && existsSync(x11Env.XAUTHORITY)),
    tools: {
      xdotool: hasXdotool,
      ydotool: hasYdotool,
      xclip: hasXclip,
      wlCopy: hasWlCopy,
      wtype: hasWtype,
    },
    ready: backend !== "none",
    installHint:
      backend === "none"
        ? "Zainstaluj narzędzia sterowania: sudo apt-get install -y xdotool xclip"
        : null,
  };
}

export function formatXdotoolCommand(event) {
  switch (event.type) {
    case "move":
      if (event.dx === 0 && event.dy === 0) return null;
      return `mousemove_relative -- ${event.dx} ${event.dy}\n`;
    case "click":
      return `click ${BUTTON_MAP[event.button].xdotool}\n`;
    case "dblclick":
      return `click --repeat 2 --delay 60 ${BUTTON_MAP[event.button].xdotool}\n`;
    case "mousedown":
      return `mousedown ${BUTTON_MAP[event.button].xdotool}\n`;
    case "mouseup":
      return `mouseup ${BUTTON_MAP[event.button].xdotool}\n`;
    case "scroll": {
      const cmds = [];
      if (event.dy !== 0) {
        const btn = event.dy > 0 ? 5 : 4; // 4 = up, 5 = down
        cmds.push(`click --repeat ${Math.abs(event.dy)} --delay 12 ${btn}`);
      }
      if (event.dx !== 0) {
        const btn = event.dx > 0 ? 7 : 6; // 6 = left, 7 = right
        cmds.push(`click --repeat ${Math.abs(event.dx)} --delay 12 ${btn}`);
      }
      return cmds.length ? cmds.join("\n") + "\n" : null;
    }
    case "key": {
      const mapped = ALLOWED_KEYS[event.key]?.xdotool;
      return mapped ? `key --clearmodifiers ${mapped}\n` : null;
    }
    default:
      return null;
  }
}

export function formatYdotoolArgs(event, { modernFlags = true } = {}) {
  switch (event.type) {
    case "move": {
      if (event.dx === 0 && event.dy === 0) return null;
      return modernFlags
        ? ["mousemove", "-x", String(event.dx), "-y", String(event.dy)]
        : ["mousemove", "--", String(event.dx), String(event.dy)];
    }
    case "click":
      return ["click", BUTTON_MAP[event.button].ydotoolClick];
    case "dblclick":
      return ["click", "--repeat", "2", "--next-delay", "60", BUTTON_MAP[event.button].ydotoolClick];
    case "mousedown":
      return ["click", BUTTON_MAP[event.button].ydotoolDown];
    case "mouseup":
      return ["click", BUTTON_MAP[event.button].ydotoolUp];
    case "scroll": {
      const cmds = [];
      if (event.dy !== 0) {
        cmds.push(
          modernFlags
            ? ["mousemove", "--wheel", "-x", "0", "-y", String(-event.dy)]
            : ["mousemove", "--wheel", "--", "0", String(-event.dy)]
        );
      }
      return cmds[0] || null;
    }
    case "key": {
      const seq = ALLOWED_KEYS[event.key]?.ydotool;
      return seq ? ["key", ...seq] : null;
    }
    case "type":
      return ["type", "--", event.text];
    default:
      return null;
  }
}

export function createInputController(options = {}) {
  const detection = options.backend ? { ...detectInputBackend(), ...options.backend } : detectInputBackend();
  const x11Env = options.env || resolveX11Env();
  const customPipe = options.customPipe || null;
  const customExec = options.customExec || null;

  let xdotoolProc = null;
  let ydotoolModernFlags = null;
  let closed = false;

  const ensureXdotoolPipe = () => {
    if (customPipe) return customPipe;
    if (xdotoolProc && !xdotoolProc.killed && xdotoolProc.exitCode === null) {
      return xdotoolProc.stdin;
    }
    xdotoolProc = spawn("xdotool", ["-"], {
      env: x11Env,
      stdio: ["pipe", "ignore", "ignore"],
    });
    xdotoolProc.on("error", () => {
      xdotoolProc = null;
    });
    xdotoolProc.on("exit", () => {
      xdotoolProc = null;
    });
    return xdotoolProc.stdin;
  };

  const execHelper = (cmd, args, inputText = null) => {
    if (customExec) {
      return customExec(cmd, args, { env: x11Env, input: inputText });
    }
    if (inputText !== null) {
      execFileSync(cmd, args, {
        env: x11Env,
        input: inputText,
        timeout: 2500,
        stdio: ["pipe", "ignore", "ignore"],
      });
      return;
    }
    execFile(cmd, args, { env: x11Env, timeout: 2500 }, () => {});
  };

  const probeYdotoolModern = () => {
    if (ydotoolModernFlags !== null) return ydotoolModernFlags;
    const res = runExec("ydotool", ["mousemove", "--help"], { timeout: 1500 });
    ydotoolModernFlags = res.ok && (res.stdout.includes("-x") || res.stderr.includes("-x"));
    return ydotoolModernFlags;
  };

  const dispatch = async (rawEvt) => {
    if (closed) return { ok: false, error: "Kontroler zamknięty." };
    const validated = validateInputEvent(rawEvt);
    if (!validated.ok) return validated;

    const evt = validated.event;
    if (evt.type === "ping") {
      return { ok: true, pong: true };
    }

    if (detection.backend === "none") {
      return {
        ok: false,
        error: "Brak xdotool/ydotool w systemie. Zainstaluj: sudo apt-get install -y xdotool xclip",
      };
    }

    try {
      if (detection.backend === "xdotool") {
        if (evt.type === "type") {
          const hasNonAscii = /[^\x20-\x7e]/.test(evt.text);
          if (hasNonAscii && detection.tools.xclip) {
            execHelper("xclip", ["-selection", "clipboard", "-i"], evt.text);
            const pipe = ensureXdotoolPipe();
            pipe.write("key --clearmodifiers ctrl+v\n");
          } else {
            execHelper("xdotool", ["type", "--clearmodifiers", "--delay", "6", "--", evt.text]);
          }
          return { ok: true };
        }

        const cmdLine = formatXdotoolCommand(evt);
        if (cmdLine) {
          const pipe = ensureXdotoolPipe();
          pipe.write(cmdLine);
        }
        return { ok: true };
      }

      if (detection.backend === "ydotool") {
        const modernFlags = options.ydotoolModernFlags ?? probeYdotoolModern();
        const args = formatYdotoolArgs(evt, { modernFlags });
        if (args) {
          execHelper("ydotool", args);
        }
        return { ok: true };
      }

      return { ok: false, error: `Nieobsługiwany backend: ${detection.backend}` };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  };

  const close = () => {
    closed = true;
    if (xdotoolProc) {
      try {
        xdotoolProc.stdin.end();
        xdotoolProc.kill();
      } catch {
        // ignore
      }
      xdotoolProc = null;
    }
  };

  return {
    dispatch,
    getStatus: () => detection,
    close,
  };
}

import { networkInterfaces } from "node:os";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { getPaths } from "./paths.mjs";
import { ensureDir } from "./storage.mjs";
import { runExec } from "./exec.mjs";

const VIRTUAL_IFACE_RE = /^(?:lo|docker\d*|veth.*|br-.*|virbr.*|tun\d*|tap\d*)$/i;
const PHYSICAL_IFACE_RE = /^(?:wlp|wlan|wl|enp|eth|eno|ens)/i;

export function getLanIpAddresses(customIfaces = null) {
  const ifaces = customIfaces || networkInterfaces();
  const candidates = [];

  for (const [name, addrs] of Object.entries(ifaces || {})) {
    if (VIRTUAL_IFACE_RE.test(name)) continue;
    for (const addr of addrs || []) {
      const family = typeof addr.family === "number" ? (addr.family === 4 ? "IPv4" : "IPv6") : addr.family;
      if (family !== "IPv4" || addr.internal) continue;
      if (!addr.address || addr.address.startsWith("169.254.")) continue;
      candidates.push({
        iface: name,
        address: addr.address,
        physical: PHYSICAL_IFACE_RE.test(name),
        wifi: /^(?:wlp|wlan|wl)/i.test(name),
      });
    }
  }

  candidates.sort((a, b) => {
    if (a.physical !== b.physical) return a.physical ? -1 : 1;
    if (a.wifi !== b.wifi) return a.wifi ? -1 : 1;
    return a.iface.localeCompare(b.iface);
  });

  return candidates;
}

export function getPhoneTokenPath() {
  return join(getPaths().k53Home, "phone-token");
}

export function getOrCreatePhoneToken({ rotate = false } = {}) {
  const tokenPath = getPhoneTokenPath();
  ensureDir(dirname(tokenPath));

  if (!rotate && existsSync(tokenPath)) {
    try {
      const existing = readFileSync(tokenPath, "utf8").trim();
      if (/^[a-f0-9]{24,}$/i.test(existing) || existing.length >= 16) {
        return existing;
      }
    } catch {
      // regenerate below
    }
  }

  const nextToken = randomBytes(24).toString("hex");
  writeFileSync(tokenPath, nextToken + "\n", { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tokenPath, 0o600);
  } catch {
    // ignore chmod on unsupported fs
  }
  return nextToken;
}

export function buildPhoneUrls({ port = 4780, token = "", ips = null } = {}) {
  const list = ips || getLanIpAddresses();
  const primaryIp = list[0]?.address || "127.0.0.1";
  const qs = token ? `?token=${encodeURIComponent(token)}` : "";

  return {
    primaryIp,
    ips: list,
    touchpadUrl: `http://${primaryIp}:${port}/touchpad${qs}`,
    dashboardUrl: `http://${primaryIp}:${port}/${qs}`,
    localTouchpadUrl: `http://127.0.0.1:${port}/touchpad${qs}`,
    localDashboardUrl: `http://127.0.0.1:${port}/${qs}`,
  };
}

export function generateQrText(url) {
  if (!url) return { ok: false, error: "Brak URL do zakodowania." };
  const res = runExec("qrencode", ["-t", "ANSIUTF8", "-m", "1", url], { timeout: 3000 });
  if (!res.ok) {
    return {
      ok: false,
      error: "Brak qrencode (zainstaluj: sudo apt-get install -y qrencode)",
    };
  }
  return { ok: true, output: res.stdout };
}

export function generateQrSvg(url) {
  if (!url) return { ok: false, error: "Brak URL do zakodowania." };
  const res = runExec("qrencode", ["-t", "SVG", "-m", "2", url], { timeout: 3000 });
  if (!res.ok) {
    return {
      ok: false,
      error: "Brak qrencode (zainstaluj: sudo apt-get install -y qrencode)",
    };
  }
  return { ok: true, output: res.stdout };
}

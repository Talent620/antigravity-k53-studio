import { getPaths } from "./paths.mjs";
import { readJson, writeJsonAtomic } from "./storage.mjs";

export const PROFILES = {
  eco: {
    label: "Eco (ASUS K53TK 4 GB RAM)",
    hardware: {
      maxConcurrentSessions: 2,
      goMemLimit: "768MiB",
      goGc: 50,
      minFreeRamMB: 350,
    },
    guardian: {
      mode: "balanced",
      verifyOnStop: true,
      blockDestructive: true,
      scanSecrets: true,
      snapshotBeforeEdit: true,
      maxLoopErrors: 3,
    },
    budget: {
      dailyTokenCap: 500000,
      sessionTokenCap: 160000,
      sessionStepCap: 60,
      contextWarnPct: 50,
      contextCriticalPct: 70,
      hardStopOnCap: false,
      warnCustomAgent4x: true,
    },
  },
  balanced: {
    label: "Zrównoważony",
    hardware: {
      maxConcurrentSessions: 2,
      goMemLimit: "1024MiB",
      goGc: 75,
      minFreeRamMB: 300,
    },
    guardian: {
      mode: "balanced",
      verifyOnStop: true,
      blockDestructive: true,
      scanSecrets: true,
      snapshotBeforeEdit: true,
      maxLoopErrors: 3,
    },
    budget: {
      dailyTokenCap: 1000000,
      sessionTokenCap: 250000,
      sessionStepCap: 90,
      contextWarnPct: 60,
      contextCriticalPct: 80,
      hardStopOnCap: false,
      warnCustomAgent4x: true,
    },
  },
  turbo: {
    label: "Turbo (maksymalna swoboda)",
    hardware: {
      maxConcurrentSessions: 3,
      goMemLimit: "1280MiB",
      goGc: 100,
      minFreeRamMB: 200,
    },
    guardian: {
      mode: "relaxed",
      verifyOnStop: true,
      blockDestructive: true,
      scanSecrets: true,
      snapshotBeforeEdit: true,
      maxLoopErrors: 5,
    },
    budget: {
      dailyTokenCap: 2000000,
      sessionTokenCap: 400000,
      sessionStepCap: 150,
      contextWarnPct: 70,
      contextCriticalPct: 88,
      hardStopOnCap: false,
      warnCustomAgent4x: true,
    },
  },
};

export function getDefaultConfig() {
  return {
    version: 1,
    profile: "eco",
    hardware: { ...PROFILES.eco.hardware },
    guardian: { ...PROFILES.eco.guardian },
    budget: { ...PROFILES.eco.budget },
    integrations: {
      github: {
        enabled: true,
        defaultRemote: "origin",
      },
      gdrive: {
        enabled: true,
        rcloneRemote: "gdrive",
        remoteFolder: "Antigravity-K53",
        autoBackupOnStop: false,
      },
    },
    ui: {
      host: "127.0.0.1",
      port: 4780,
    },
  };
}

function mergeDeep(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object") {
      out[k] = mergeDeep(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function loadConfig() {
  const { configFile } = getPaths();
  const saved = readJson(configFile, null);
  const def = getDefaultConfig();
  if (!saved || typeof saved !== "object") return def;
  return mergeDeep(def, saved);
}

export function saveConfig(partial) {
  const { configFile } = getPaths();
  const current = loadConfig();
  const next = mergeDeep(current, partial);
  writeJsonAtomic(configFile, next);
  return next;
}

export function applyProfile(profileName) {
  const preset = PROFILES[profileName];
  if (!preset) {
    throw new Error(`Nieznany profil: ${profileName}. Dostępne: ${Object.keys(PROFILES).join(", ")}`);
  }
  return saveConfig({
    profile: profileName,
    hardware: preset.hardware,
    guardian: preset.guardian,
    budget: preset.budget,
  });
}

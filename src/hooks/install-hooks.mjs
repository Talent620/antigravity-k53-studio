import { copyFileSync, existsSync } from "node:fs";
import { getPaths } from "../lib/paths.mjs";
import { readJson, writeJsonAtomic } from "../lib/storage.mjs";

export const K53_HOOK_KEY = "k53-guardian";

export function buildHooksEntry(dispatcherPath) {
  const cmd = `node "${dispatcherPath}" --stdin`;
  const handler = [{ type: "command", command: cmd, timeout: 10 }];
  return {
    enabled: true,
    SessionStart: [{ hooks: handler }],
    PreToolUse: [{ matcher: "*", hooks: handler }],
    PostToolUse: [{ matcher: "*", hooks: handler }],
    PreInvocation: [{ hooks: handler }],
    PostInvocation: [{ hooks: handler }],
    Stop: [{ hooks: handler }],
  };
}

export function installHooksAndStatusline() {
  const paths = getPaths();

  // 1. Konfiguracja ~/.gemini/config/hooks.json (zachowanie innych wpisow uzytkownika)
  if (existsSync(paths.hooksFile) && !existsSync(`${paths.hooksFile}.bak`)) {
    try {
      copyFileSync(paths.hooksFile, `${paths.hooksFile}.bak`);
    } catch {
      // ignore backup error
    }
  }
  const existingHooks = readJson(paths.hooksFile, {});
  const mergedHooks = {
    ...(existingHooks && typeof existingHooks === "object" ? existingHooks : {}),
    [K53_HOOK_KEY]: buildHooksEntry(paths.dispatcherScriptPath),
  };
  writeJsonAtomic(paths.hooksFile, mergedHooks);

  // 2. Konfiguracja ~/.gemini/antigravity-cli/settings.json (statusLine + lekkie UI K53TK)
  if (existsSync(paths.agySettingsFile) && !existsSync(`${paths.agySettingsFile}.bak`)) {
    try {
      copyFileSync(paths.agySettingsFile, `${paths.agySettingsFile}.bak`);
    } catch {
      // ignore backup error
    }
  }
  const existingSettings = readJson(paths.agySettingsFile, {});
  const nextSettings = {
    ...(existingSettings && typeof existingSettings === "object" ? existingSettings : {}),
    statusLine: {
      type: "command",
      command: `node "${paths.statuslineScriptPath}"`,
      enabled: true,
      padding: 0,
      stack_with_default: false,
    },
    runningLightSpeed: "off",
    notifications: existingSettings?.notifications ?? true,
    allowNonWorkspaceAccess: existingSettings?.allowNonWorkspaceAccess ?? true,
  };
  writeJsonAtomic(paths.agySettingsFile, nextSettings);

  return {
    ok: true,
    hooksFile: paths.hooksFile,
    settingsFile: paths.agySettingsFile,
    dispatcher: paths.dispatcherScriptPath,
    statusline: paths.statuslineScriptPath,
  };
}

export function inspectHooksStatus() {
  const paths = getPaths();
  const hooks = readJson(paths.hooksFile, null);
  const settings = readJson(paths.agySettingsFile, null);

  const guardianHook = hooks?.[K53_HOOK_KEY];
  const hooksInstalled = Boolean(guardianHook && guardianHook.enabled !== false && guardianHook.PreToolUse);
  const statusLineInstalled = Boolean(
    settings?.statusLine?.command && String(settings.statusLine.command).includes("k53-statusline")
  );

  return {
    hooksInstalled,
    statusLineInstalled,
    hooksFile: paths.hooksFile,
    settingsFile: paths.agySettingsFile,
    runningLightSpeed: settings?.runningLightSpeed || null,
    allowNonWorkspaceAccess: Boolean(settings?.allowNonWorkspaceAccess),
  };
}

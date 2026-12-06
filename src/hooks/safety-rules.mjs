import { scanTextForSecrets } from "../lib/secret-detector.mjs";

const HARD_DENY_PATTERNS = [
  { re: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(?:\s|$|\*)/, reason: "Blokada destrukcyjnego usunięcia katalogu głównego (rm -rf /)." },
  { re: /\brm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+\/(?:\s|$|\*)/, reason: "Blokada destrukcyjnego usunięcia katalogu głównego (rm -fr /)." },
  { re: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(?:~|\$HOME)(?:\/?\s|$)/, reason: "Blokada skasowania całego katalogu domowego (~ / $HOME)." },
  { re: /\bmkfs(?:\.[a-z0-9]+)?\b/, reason: "Blokada formatowania partycji (mkfs)." },
  { re: /\bdd\b.*\bof=\/dev\/(?:sd[a-z]|nvme\d+n\d+|hd[a-z]|vd[a-z])/, reason: "Blokada bezpośredniego nadpisania dysku fizycznego (dd of=/dev/...)." },
  { re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: "Wykryto fork-bombę." },
  { re: /\bchmod\s+-R\s+777\s+\/(?:\s|$)/, reason: "Blokada zmiany uprawnień 777 na całym systemie plików (/)." },
];

const FORCE_ASK_PATTERNS = [
  { re: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\b/, reason: "Rekurencyjne usuwanie plików (rm -rf) wymaga wyraźnego potwierdzenia." },
  { re: /\bgit\s+push\b.*(?:--force|-f)\b/, reason: "Wymuszony push (git push --force) może nadpisać historię repozytorium." },
  { re: /\bgit\s+reset\s+--hard\b/, reason: "Twardy reset (git reset --hard) bezpowrotnie kasuje niezatwierdzone zmiany." },
  { re: /\bgit\s+clean\s+-[a-zA-Z]*f/, reason: "Czyszczenie (git clean -f) trwale usuwa nieśledzone pliki." },
  { re: /\b(?:shutdown|reboot|poweroff|halt)\b/, reason: "Polecenie restartu lub wyłączenia komputera wymaga zgody." },
  { re: /\bsystemctl\s+(?:stop|disable|mask)\b/, reason: "Zatrzymanie/wyłączenie usługi systemowej wymaga potwierdzenia." },
  { re: /\bkill\s+-9\b/, reason: "Siłowe zabicie procesu (kill -9) wymaga potwierdzenia." },
  { re: /\bsudo\b/, reason: "Polecenie z uprawnieniami administratora (sudo) wymaga potwierdzenia." },
];

const PIPE_EXEC_PATTERN = /\b(?:curl|wget)\b[^|]*\|\s*(?:sudo\s+)?(?:bash|sh|zsh)\b/;

export function evaluateCommandSafety(commandLine, config = {}) {
  const cmd = String(commandLine || "").trim();
  const guardian = config.guardian || {};
  const mode = guardian.mode || "balanced";
  const blockDestructive = guardian.blockDestructive !== false;

  if (!cmd) {
    return { decision: "allow", blocked: false };
  }

  if (blockDestructive) {
    for (const rule of HARD_DENY_PATTERNS) {
      if (rule.re.test(cmd)) {
        return { decision: "deny", blocked: true, reason: `[K53 Guardian] ${rule.reason}` };
      }
    }
  }

  if (PIPE_EXEC_PATTERN.test(cmd)) {
    if (mode === "strict") {
      return {
        decision: "deny",
        blocked: true,
        reason: "[K53 Guardian] W trybie strict zablokowano bezpośrednie uruchomienie skryptu z sieci (curl|bash). Pobierz i obejrzyj skrypt przed wykonaniem.",
      };
    }
    return {
      decision: "force_ask",
      blocked: false,
      reason: "[K53 Guardian] Bezpośrednie uruchomienie skryptu z sieci (curl/wget | sh) wymaga Twojego potwierdzenia.",
    };
  }

  if (mode !== "relaxed") {
    for (const rule of FORCE_ASK_PATTERNS) {
      if (rule.re.test(cmd)) {
        return {
          decision: "force_ask",
          blocked: false,
          reason: `[K53 Guardian] ${rule.reason}`,
        };
      }
    }
  }

  return { decision: "allow", blocked: false };
}

export function evaluateWriteSafety(toolName, args = {}, config = {}) {
  const guardian = config.guardian || {};
  if (guardian.scanSecrets === false) {
    return { decision: "allow", blocked: false };
  }

  const textToScan =
    toolName === "write_file"
      ? String(args.Content || "")
      : toolName === "edit_file"
      ? String(args.Replacement || "")
      : "";

  if (!textToScan) {
    return { decision: "allow", blocked: false };
  }

  const { clean, findings } = scanTextForSecrets(textToScan);
  if (!clean) {
    const summary = findings.map((f) => `${f.label} (${f.masked})`).join(", ");
    return {
      decision: "deny",
      blocked: true,
      reason: `[K53 Guardian] Wykryto prawdopodobny sekret/klucz API przed zapisem pliku: ${summary}. Użyj zmiennych środowiskowych (.env) zamiast wpisywać klucze do kodu.`,
      findings,
    };
  }

  return { decision: "allow", blocked: false };
}

export function isVerificationCommand(commandLine) {
  const cmd = String(commandLine || "").toLowerCase();
  if (!cmd) return false;
  return (
    /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(test|lint|build|typecheck|check|quality)\b/.test(cmd) ||
    /\b(vitest|jest|mocha|pytest|playwright|eslint|tsc|ruff|flake8|mypy|secret-scan)\b/.test(cmd) ||
    /\b(cargo|go|make)\s+(test|check|build|lint)\b/.test(cmd) ||
    /\bnode\s+--test\b/.test(cmd) ||
    /\bbash\s+-n\b/.test(cmd)
  );
}

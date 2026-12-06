const SECRET_RULES = [
  {
    id: "private_key",
    label: "Klucz prywatny (PEM/OpenSSH/PKCS)",
    regex: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
  },
  {
    id: "google_api_key",
    label: "Klucz Google API / Gemini (AIza...)",
    regex: /\bAIza[0-9A-Za-z\-_]{30,}\b/g,
  },
  {
    id: "github_token",
    label: "Token GitHub (ghp_/gho_/github_pat_)",
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  },
  {
    id: "openai_anthropic_key",
    label: "Klucz API (sk-... / sk-ant-...)",
    regex: /\bsk-(?:ant-api\d+-|proj-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    id: "aws_access_key",
    label: "Klucz AWS Access Key (AKIA...)",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    id: "slack_token",
    label: "Token Slack (xox...)",
    regex: /\bxox(?:b|p|a|r|s)-[0-9A-Za-z-]{15,}\b/g,
  },
  {
    id: "bearer_secret",
    label: "Osadzony token Bearer/JWT",
    regex: /\bBearer\s+eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
  {
    id: "generic_env_secret",
    label: "Wpis sekretu w zmiennej środowiskowej",
    regex:
      /\b(?:GEMINI_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GITHUB_PERSONAL_ACCESS_TOKEN|GH_TOKEN|RCLONE_CONFIG_PASS)\s*=\s*["']?([A-Za-z0-9_\-./+=]{16,})["']?/g,
  },
];

const PLACEHOLDER_RE = /(?:YOUR_|EXAMPLE|PLACEHOLDER|REDACTED|TEST_KEY|DUMMY|FAKE|<[^>]+>|\*{4,}|x{6,})/i;

export function maskSecret(value) {
  const s = String(value || "");
  if (s.length <= 8) return "****";
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

export function scanTextForSecrets(text) {
  if (!text || typeof text !== "string") return { clean: true, findings: [] };
  const findings = [];
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes("secret-scan-ignore")) continue;
    for (const rule of SECRET_RULES) {
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(line)) !== null) {
        const rawMatch = match[1] || match[0];
        if (PLACEHOLDER_RE.test(rawMatch) || PLACEHOLDER_RE.test(line)) {
          continue;
        }
        findings.push({
          ruleId: rule.id,
          label: rule.label,
          line: i + 1,
          masked: maskSecret(rawMatch),
        });
      }
    }
  }

  return {
    clean: findings.length === 0,
    findings,
  };
}

export function redactSecrets(text) {
  if (!text || typeof text !== "string") return text;
  let out = text;
  for (const rule of SECRET_RULES) {
    rule.regex.lastIndex = 0;
    out = out.replace(rule.regex, (full, group1) => {
      const target = group1 || full;
      if (PLACEHOLDER_RE.test(target)) return full;
      return `[REDACTED:${rule.id}]`;
    });
  }
  return out;
}

# Architektura systemu Antigravity K53 Studio

## 1. Przepływ uruchamiania i ochrony

```
Użytkownik / Remote Control
        │
        ▼
  bin/agy-k53 (Node CLI, ~25 MB RAM)
   ├─ Guard 4 GB RAM + limit współbieżności
   ├─ env: GOMEMLIMIT=768MiB, GOGC=50, AGY_CLI_DISABLE_AUTO_UPDATE=true
   └─ uruchamia ~/.local/bin/agy (bin/agy-compat-wrapper.sh)
         ├─ CPU ma pclmulqdq+aes+avx ──▶ exec ~/.local/bin/agy.real
         └─ Brak flag (ASUS K53TK)  ──▶ exec qemu-x86_64 -cpu max ~/.local/bin/agy.real
                                               │
                 ┌─────────────────────────────┼─────────────────────────────┐
                 ▼                             ▼                             ▼
      ~/.gemini/config/hooks.json      statusLine (co 300ms)       ~/.gemini/config/mcp_config.json
       (src/hooks/dispatcher.mjs)   (src/statusline/k53-statusline)   (leniwe MCP: k53-gdrive, github)
                 │                             │
                 └──────────────┬──────────────┘
                                ▼
                     ~/.k53-antigravity/
                      ├─ sessions/*.json      (metryki, checkpointy, błędy)
                      ├─ tasks/*.json         (checklista % postępu)
                      ├─ snapshots/           (kopie przed/po zmianie + diff/rollback)
                      ├─ state/live-*.json    (telemetria statusLine na żywo)
                      ├─ state/daily-*.json   (dzienny budżet tokenów)
                      └─ logs/audit.jsonl     (pełny dziennik zdarzeń)
                                │
                 ┌──────────────┴──────────────┐
                 ▼                             ▼
      agy-k53 top (ANSI TUI)        agy-k53 ui (HTTP + SSE Mission Control)
```

## 2. Kontrakt hooków (`src/hooks/dispatcher.mjs`)

1. **`SessionStart`** — ładuje ostatni checkpoint oraz checklistę z `artifactDirectoryPath` i wstrzykuje dokładnie jedno zwięzłe przypomnienie zasad K53.
2. **`PreToolUse`** —
   * `run_command`: blokuje (`deny`) komendy destrukcyjne (`rm -rf /`, `mkfs`, `dd of=/dev/...`), wymaga zgody (`force_ask`) dla `git reset --hard`, `git push --force`, `sudo`, `rm -rf`.
   * `write_file` / `edit_file`: skanuje zawartość pod kątem kluczy API / tokenów / kluczy prywatnych i blokuje wyciek (`deny`), a dla bezpiecznych zapisów robi snapshot `"before"`.
3. **`PostToolUse`** — robi snapshot `"after"`, klasyfikuje testy/lint/build (`isVerificationCommand`), zlicza kolejne błędy pod rząd do detektora pętli.
4. **`PreInvocation`** — kontroluje okno kontekstu (jednorazowe ostrzeżenia `/compact` przy progu `contextWarnPct` i `contextCriticalPct`), wstrzykuje sygnał przerwania pętli przy `>= maxLoopErrors` błędach i egzekwuje `hardStopOnCap` jeśli włączone.
5. **`PostInvocation`** — przelicza na bieżąco wynik `scoreSession()` (0–100 + ocena S–F + %).
6. **`Stop`** — jeśli zmodyfikowano kod w projekcie z wykrytymi testami/lintem i nie uruchomiono weryfikacji po ostatniej edycji (`continuationActive === false && fullyIdle === true`), wymusza jedną rundę weryfikacji (`{"decision": "continue"}`); przy drugim zatrzymaniu zawsze zwalnia pętlę.

## 3. Wzór oceny zadania (`src/core/scorer.mjs`)

* **Procent wykonania (`0–100%`)**:
  * Gdy istnieje checklista (ręczna lub z `task.md` / `implementation_plan.md`): dokładny procent odhaczonych punktów.
  * Gdy brak checklisty: kamienie milowe (start +15%, edycje/polecenia +30%, uruchomienie weryfikacji +25%, pozytywny test +20%, czyste domknięcie +10%).
* **Ocena jakości (`0–100` pkt, skale `S / A / B / C / D / F`)** — 5 wymiarów po `0–20` pkt:
  1. **Weryfikacja i jakość** (`0–20`)
  2. **Skuteczność bez pętli** (`0–20`)
  3. **Oszczędność limitów** (`0–20`)
  4. **Bezpieczeństwo i higiena** (`0–20`)
  5. **Domknięcie celu** (`0–20`)

# Research techniczny: Dlaczego Google Antigravity nie działa na ASUS K53TK i jak to rozwiązaliśmy

## 1. Profil sprzętowy ASUS K53TK

| Podzespół | Specyfikacja | Wpływ na Google Antigravity |
|---|---|---|
| **CPU** | AMD A6-3420M (architektura **Llano / K10**, 32 nm, 4 rdzenie, 1.5–2.4 GHz) | Obsługuje `x86-64`, `SSE`, `SSE2`, `SSE3`, `SSE4a`, `AMD-V`. **BRAK** instrukcji `SSE4.1`, `SSE4.2`, `AVX`, `AES-NI`, `PCLMULQDQ`. |
| **GPU** | AMD Radeon HD 6520G (APU) + Radeon HD 7670M | Starsze sterowniki / brak wsparcia Vulkan w nowoczesnym Electronie (Chromium 142+) często powodują awarię procesu GPU / czarny ekran lub zawieszenie przy starcie. |
| **RAM** | 4 GB DDR3-1333 (część współdzielona przez iGPU 6520G, zostaje ~3.4–3.5 GB) | Aplikacja desktopowa Antigravity (Electron + własne `language_server_linux_x64`) zajmuje nawet ~1.5–2.5 GB RAM na sam start i ~300–500 MB per otwarta rozmowa — na 4 GB RAM prowadzi do natychmiastowego OOM lub zamrożenia systemu. |
| **Dysk** | HDD | Zapis do swapu na HDD przy 4 GB RAM powoduje wielosekundowe zamrożenia całego pulpitu (disk thrashing). |

---

## 2. Zweryfikowane przyczyny błędów (Fakty vs Obejście)

### Przyczyna A — `SIGILL` (`go/sigill-fail-fast`) przez brak `PCLMULQDQ` / `AES-NI` / `AVX`
* **Fakt (zgłoszony i potwierdzony w oficjalnych wątkach `google-antigravity/antigravity-cli#378`, `#34`, `#314` oraz Google AI Developers Forum dla dokładnie tego CPU AMD A6-3420M):**
  * Zarówno serwer językowy aplikacji desktopowej (`language_server_linux_x64`), jak i oficjalny binarny **Antigravity CLI (`agy`)** są kompilowane w Go z BoringCrypto/FIPS oraz wyższym bazowym poziomem instrukcji x86-64 niż `v1`.
  * Podczas startu binarka wykonuje kontrolę `go/sigill-fail-fast` i kończy się natychmiast sygnałem **`SIGILL (Illegal instruction, kod 132)`**, m.in. komunikatem:
    `FATAL ERROR: This binary was compiled with pclmul enabled, but this feature is not available on this processor (go/sigill-fail-fast)` lub podobnym dla `aes` / `avx`.
  * Zmienne takie jak `GODEBUG=cpu.aes=off` nie pomagają, bo sprawdzenie zachodzi przed inicjalizacją zmiennych Go, a sama instrukcja `aesdec`/`pclmulqdq` pojawia się w kodzie maszynowym.

### Przyczyna B — Electron GUI vs 4 GB RAM i HDD
* Pełna aplikacja **Antigravity App (Electron 39 / Chromium 142)** pożera większość z 4 GB RAM i bywa niestabilna na starszym GPU HD 7670M / HD 6520G.
* Natomiast oficjalny **Antigravity CLI (`agy`)** korzysta z dokładnie tego samego silnika agentowego Google, tych samych modeli Gemini, subagentów, hooków, MCP i **Remote Control**, a w terminalu zużywa ułamek pamięci.

---

## 3. Jak `antigravity-k53-studio` omija wszystkie 3 bariery

1. **Warstwa kompatybilności CPU (`bin/agy-compat-wrapper.sh`)**:
   * Zamiast pełnej emulacji całego systemu operacyjnego (która na A6-3420M byłaby skrajnie wolna), używamy **`qemu-x86_64` (QEMU user-mode emulation)** z flagą `-cpu max` (lub automatycznie dobraną `-cpu Haswell` / `Nehalem,+aes,+pclmulqdq,+avx,+sse4.2`).
   * **Dlaczego to działa dobrze:** Emulowany w user-mode jest **wyłącznie** proces `agy.real` (komunikacja sieciowa i orkiestracja agenta). Wszystkie ciężkie polecenia wykonywane przez agenta (np. `git`, `node`, `python`, `npm test`, `grep`, kompilatory) uruchamiane są przez jądro Linuxa **natywnie na procesorze AMD A6-3420M bez żadnej emulacji** (chyba że same wymagają AVX).
   * Blokujemy `AGY_CLI_DISABLE_AUTO_UPDATE=true`, żeby auto-updater nie podmienił naszego wrappera surową binarką ELF; aktualizacje robimy bezpiecznie przez `agy-k53 update`.
   * Łatamy jednostkę systemd `~/.config/systemd/user/antigravity-cli-daemon.service`, dzięki czemu nawet **Remote Control daemon** działa w tle pod warstwą QEMU.

2. **Ochrona 4 GB RAM + HDD**:
   * Wymuszamy `GOMEMLIMIT=768MiB` i `GOGC=50` (tryb `eco`), wyłączamy animacje terminala (`runningLightSpeed: "off"`), ograniczamy liczbę jednoczesnych sesji `agy` (domyślnie maks. 2) i blokujemy start nowej sesji, gdy wolny RAM spadnie krytycznie.
   * Skrypt `scripts/optimize-k53tk.sh` konfiguruje **zram** (50% RAM w skompresowanym zstd swapie w pamięci) oraz łagodzi zapisy na HDD (`vm.swappiness=15`, `vm.dirty_ratio=10`).

3. **Pełny dostęp do komputera + zdalne sterowanie**:
   * Ustawienie `allowNonWorkspaceAccess: true` + `agy` w natywnym systemie Linux daje agentowi dostęp do całego komputera (z ochroną Strażnika przed przypadkowym `rm -rf /` czy wyciekiem haseł).
   * Dzięki `agy-k53 remote start --name asus-k53tk` oraz lekkiemu panelowi `agy-k53 ui` możesz sterować pracą laptopa z telefonu lub innej przeglądarki.

---

## 4. Zakres weryfikacji (Uczciwy podział faktów)

* **Potwierdzone na tym środowisku testowym:** logika parsera CPU dla zrzutów `/proc/cpuinfo` AMD A6-3420M, wrapper `agy-compat-wrapper.sh`, obsługa wszystkich 6 hooków Antigravity, generator `statusLine`, serwer MCP Google Drive, scorer zadań, diff/rollback, serwer WWW + SSE oraz skan sekretów.
* **Wymaga uruchomienia na fizycznym ASUS K53TK z Linuxem:** instalacja `qemu-user`, pobranie oficjalnej binarki `agy` z `antigravity.google/cli/install.sh`, jednorazowe logowanie Google OAuth (`agy-k53`) oraz włączenie `zram` (`sudo ./scripts/optimize-k53tk.sh --apply`).

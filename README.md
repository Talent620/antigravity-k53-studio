# Antigravity K53 Studio ⚡

Kompletne, ultralekkie narzędzie ratunkowe i centrum dowodzenia dla **Google Antigravity CLI (`agy`)** na laptopie **ASUS K53TK** (AMD A6-3420M / Radeon HD 7670M + 6520G / 4 GB DDR3 RAM / HDD / Linux).

> **Dlaczego zwykłe Antigravity nie chce działać na K53TK?**
> Procesor AMD A6-3420M (Llano) nie posiada instrukcji `PCLMULQDQ`, `AES-NI` i `AVX`, przez co natywna binarka Google wywala natychmiast `SIGILL (Illegal instruction)`, a aplikacja desktopowa (Electron) dodatkowo zjada 4 GB RAM i bywa niestabilna na starszym GPU.
> Szczegóły techniczne opisano w [docs/RESEARCH_ASUS_K53TK.md](docs/RESEARCH_ASUS_K53TK.md).

## Co daje ten pakiet?

1. **Uruchomienie oficjalnego Google Antigravity (`agy`) na AMD A6-3420M**
   * Przezroczysty wrapper QEMU user-mode (`qemu-x86_64 -cpu max`) tylko dla procesu `agy` — wszystkie komendy systemu, Node, Python, Git działają **natywnie** bez emulacji.
   * Tryb **Eco dla 4 GB RAM** (`GOMEMLIMIT=768MiB`, `GOGC=50`, maks. 2 sesje naraz, blokada startu przy krytycznie niskim RAM) + skrypt optymalizacji `zram` i dysku HDD.
   * Łatka dla `agy remote-control start`, żeby zdalne sterowanie z przeglądarki/telefonu też działało po restarcie.

2. **Strażnik Jakości i Oszczędzanie Limitów (oficjalne hooki + live `statusLine`)**
   * **Safety Gate (`PreToolUse`)**: twardo blokuje destrukcyjne komendy (`rm -rf /`, `mkfs`, `dd of=/dev/...`) i zapis kluczy API/haseł do plików; przy ryzykownych operacjach (`git reset --hard`, `git push --force`, `sudo`) wymusza potwierdzenie.
   * **Quality Gate (`Stop`)**: jeśli agent zmienił kod, a nie uruchomił testów/lintu, każe mu zweryfikować zmiany przed zakończeniem.
   * **Oszczędzanie limitów (`PreInvocation` + `statusLine`)**: wykrywa pętle powtarzających się błędów, ostrzega przy 50%/70% zapełnienia kontekstu (`/compact`), ostrzega przed 4× poborem w custom-agentach i pilnuje budżetu dziennego/sesyjnego.

3. **Procent wykonania (`0–100%`) i Ocena każdego zadania (`0–100 pkt`, skala `S–F`)**
   * W 5 wymiarach (Weryfikacja, Skuteczność bez pętli, Oszczędność limitów, Bezpieczeństwo, Domknięcie celu) + interaktywna checklista zadań i konkretne wskazówki co poprawić.

4. **Aktywne sesje, Sesje do wznowienia, Historia zmian i Cofanie (Rollback)**
   * Łączy żywe procesy OS, pasek `statusLine` oraz rozmowy z `~/.gemini/antigravity-cli/`.
   * Przed każdą edycją pliku zapisuje lokalny snapshot, liczy dokładny diff i pozwala bezpiecznie cofnąć zmianę jednym kliknięciem lub komendą.

5. **Integracja z GitHub i Google Drive (zero zewnętrznych zależności npm)**
   * **GitHub (`gh` + MCP)**: podgląd repo/PR, bezpieczny commit & push ze skanem sekretów.
   * **Google Drive (`rclone` + wbudowany serwer MCP `k53-gdrive`)**: połączenie z Dyskiem Google bez zużywania zbędnych tokenów na starcie (lazy MCP), backup sesji i historii zmian, odczyt/wyszukiwanie/wysyłka plików z blokadą wycieku sekretów.

6. **Dwa lekkie panele do wyboru**:
   * `agy-k53 top` — terminalowy monitor na żywo (~18 MB RAM).
   * `agy-k53 ui` — panel WWW *Mission Control* z aktualizacjami na żywo (SSE, ~25 MB RAM).

---

## Szybka instalacja na ASUS K53TK (Linux)

```bash
git clone https://github.com/Talent620/antigravity-k53-studio.git
cd antigravity-k53-studio
./scripts/install.sh
```

Opcjonalnie (bardzo zalecane przy 4 GB RAM + HDD — włącza `zram` i optymalizuje cache dysku):

```bash
sudo ./scripts/optimize-k53tk.sh --apply
```

Po instalacji otwórz nowy terminal i sprawdź wszystko jedną komendą:

```bash
agy-k53 doctor
```

---

## Najważniejsze komendy

| Komenda | Do czego służy |
|---|---|
| `agy-k53` | Uruchamia oficjalne Antigravity CLI z ochroną CPU i 4 GB RAM |
| `agy-k53 doctor` | Pełna diagnostyka sprzętu, QEMU, `agy`, hooków, GitHuba i Dysku Google |
| `agy-k53 status` | Szybka lista aktywnych sesji, sesji do wznowienia, % i ocen |
| `agy-k53 top` | Monitor terminalowy na żywo (`q` wyjście, `d` tryb demo) |
| `agy-k53 ui` | Uruchamia panel WWW Mission Control (`http://127.0.0.1:4780`) |
| `agy-k53 ui --host 0.0.0.0` | Panel WWW dostępny w LAN/z telefonu (automatycznie chroniony tokenem) |
| `agy-k53 resume [id]` | Lista sesji do wznowienia lub natychmiastowe wznowienie wybranej |
| `agy-k53 history [--diff ID]` | Historia zmodyfikowanych plików i kolorowy diff |
| `agy-k53 rollback <ID>` | Bezpieczne cofnięcie pliku do stanu sprzed zmiany |
| `agy-k53 task add <ID> "..."` | Dodaje krok do checklisty zadania |
| `agy-k53 budget profile eco` | Ustawia profil limitów i RAM (`eco`, `balanced`, `turbo`) |
| `agy-k53 remote start` | Uruchamia Remote Control z łatką systemd pod QEMU |
| `agy-k53 gdrive setup` | Konfiguruje połączenie z Google Drive (`rclone`) |
| `agy-k53 gdrive backup` | Wysyła kopię sesji i historii zmian na Dysk Google |
| `agy-k53 github status` | Sprawdza stan połączenia z GitHubem i bieżące repo |
| `agy-k53 demo` | Tworzy przykładowe sesje i zmiany do szybkiego przetestowania panelu |
| `agy-k53 repair` / `update` | Naprawia lub aktualizuje `agy` bez psucia wrappera QEMU |

---

## Weryfikacja i testy

Projekt ma **zero zależności produkcyjnych (`node_modules` nie jest potrzebne)** i korzysta z wbudowanego runnera testowego Node.js (`>=18`):

```bash
npm run check
```

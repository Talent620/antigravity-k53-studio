# Antigravity K53 Studio ⚡

Kompletne, ultralekkie narzędzie ratunkowe, **Myszka i Klawiatura z Telefonu** oraz centrum dowodzenia dla **Google Antigravity CLI (`agy`)** na laptopie **ASUS K53TK** (AMD A6-3420M / Radeon HD 7670M + 6520G / 4 GB DDR3 RAM / HDD / Linux).

> **Dlaczego zwykłe Antigravity nie chce działać na K53TK?**
> Procesor AMD A6-3420M (Llano) nie posiada instrukcji `PCLMULQDQ`, `AES-NI` i `AVX`, przez co natywna binarka Google wywala natychmiast `SIGILL (Illegal instruction)`, a aplikacja desktopowa (Electron) dodatkowo zjada 4 GB RAM i bywa niestabilna na starszym GPU.
> Szczegóły techniczne opisano w [docs/RESEARCH_ASUS_K53TK.md](docs/RESEARCH_ASUS_K53TK.md).

---

## Automatyczna instalacja 1 komendą na laptopie (ASUS K53TK Linux)

Wklej poniższą linijkę w terminalu na laptopie (zapyta **raz** o hasło `sudo`, a resztę — pakiety, QEMU, oficjalne `agy`, `zram`, hooki, ikony na Pulpit, autostart serwera i kod QR dla telefonu — zrobi samo):

```bash
git clone https://github.com/Talent620/antigravity-k53-studio.git && cd antigravity-k53-studio && ./scripts/auto-install.sh
```

Po zakończeniu skrypt wyświetli na ekranie **kod QR**. Zeskanuj go telefonem w tej samej sieci Wi-Fi, aby od razu używać telefonu jako bezprzewodowej myszki i klawiatury!

---

## Sterowanie laptopem telefonem zamiast myszki (Touchpad + Klawiatura)

Po uruchomieniu (`agy-k53 phone` lub automatycznie w tle po starcie systemu przez `k53-mission-control.service`), otwórz na telefonie adres `http://<IP-LAPTOPA>:4780/touchpad?token=...` (albo zeskanuj kod QR z ikony na Pulpicie **„Myszka z Telefonu (Kod QR)”**):

* **1 palec (ruch):** płynnie przesuwa kursor na laptopie (z akceleracją i korekcją czułości `⚙`)
* **1 palec (stuknięcie):** lewy przycisk myszy (LPM)
* **2 palce (stuknięcie):** prawy przycisk myszy (PPM)
* **3 palce (stuknięcie):** środkowy przycisk myszy
* **2 palce (przesuwanie) lub prawy pasek `⇅`:** płynne przewijanie stron (scroll)
* **Przycisk `🔒 Przeciągnij`:** przytrzymuje LPM do zaznaczania tekstu i przesuwania okien
* **Pole wpisywania + mikrofon Gboard:** obsługuje pełne polskie znaki (`ą ć ę ł ń ó ś ź ż`) oraz dyktowanie głosem z telefonu
* **Szybkie przyciski:** `Esc`, `Tab`, `⌫`, `Enter`, strzałki, `Ctrl+C/V/Z`, `Alt+Tab`, `Menu (Super)`, `Vol +/-`, `Mute`, `Play`, `F11`
* **1 kliknięciem przełączysz się na zakładkę `⚡ Pulpit`**, aby na telefonie podejrzeć postęp zadań AI, historię zmian i oceny

> **Uwaga:** Aby po uruchomieniu nie wpisywać tokena ponownie, dodaj stronę Touchpada na telefonie do ekranu głównego (*Dodaj do ekranu głównego* w Chrome/Safari) — token zapisze się w `localStorage`.

---

## Wszystkie możliwości systemu

1. **Oficjalne Google Antigravity (`agy`) na AMD A6-3420M**
   * Przezroczysty wrapper QEMU user-mode (`qemu-x86_64 -cpu max`) tylko dla procesu `agy` — wszystkie komendy (`git`, `node`, `python`, testy) działają **natywnie** bez emulacji.
   * Tryb **Eco dla 4 GB RAM** (`GOMEMLIMIT=768MiB`, `GOGC=50`, maks. 2 sesje naraz, blokada startu przy krytycznie niskim RAM) + `zram` i optymalizacja HDD.
2. **Strażnik Jakości i Oszczędzanie Limitów** (`PreToolUse`, `PostToolUse`, `PreInvocation`, `Stop`, `statusLine`)
   * Blokuje destrukcyjne komendy (`rm -rf /`, `mkfs`, `dd`), blokuje wyciek kluczy API/haseł, wykrywa pętle błędów, przypomina o `/compact` i weryfikuje zmiany testami przed zakończeniem.
3. **Procent wykonania (`0–100%`) i Ocena jakości (`0–100 pkt`, skala `S–F`)** każdego zadania + interaktywna checklista.
4. **Aktywne sesje, Sesje do wznowienia, Historia zmian i Bezpieczny Rollback** (`agy-k53 history`, `agy-k53 rollback`).
5. **Integracja GitHub (`gh` + MCP) i Google Drive (`rclone` + wbudowany leniwy serwer MCP `k53-gdrive`)**.

---

## Najważniejsze komendy

| Komenda | Do czego służy |
|---|---|
| `agy-k53` | Uruchamia oficjalne Antigravity CLI z ochroną CPU i 4 GB RAM |
| `agy-k53 phone` | Uruchamia serwer Myszki Telefonem w Wi-Fi i drukuje kod QR |
| `agy-k53 phone qr` | Wyświetla kod QR i link dla telefonu (gdy działa usługa w tle) |
| `agy-k53 phone status` | Sprawdza sterownik (`xdotool`/`ydotool`), IP LAN i autostart |
| `agy-k53 doctor` | Pełna diagnostyka sprzętu, QEMU, `agy`, myszki, GitHuba i Dysku Google |
| `agy-k53 status` | Lista aktywnych sesji, sesji do wznowienia, % i ocen |
| `agy-k53 top` | Monitor terminalowy na żywo (`q` wyjście, `d` tryb demo) |
| `agy-k53 ui` | Panel WWW Mission Control (`http://127.0.0.1:4780`) |
| `agy-k53 resume [id]` | Wznawia wybraną rozmowę w jej oryginalnym katalogu |
| `agy-k53 history [--diff ID]` | Historia zmodyfikowanych plików i kolorowy diff |
| `agy-k53 rollback <ID>` | Bezpieczne cofnięcie pliku do stanu sprzed zmiany |
| `agy-k53 gdrive setup` / `backup` | Połączenie z Google Drive i wysyłka kopii sesji oraz historii |
| `agy-k53 github status` / `push` | Stan repo/PR oraz bezpieczny push po skanie sekretów |

---

## Weryfikacja i testy

```bash
npm run check
```

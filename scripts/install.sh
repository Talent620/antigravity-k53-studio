#!/usr/bin/env bash
# Instalator Antigravity K53 Studio dla ASUS K53TK (AMD A6-3420M / 4 GB RAM / Linux)
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
AUTO_YES=0
SKIP_AGY=0
NO_SYS_DEPS=0

for arg in "$@"; do
  case "$arg" in
    -y|--yes) AUTO_YES=1 ;;
    --skip-agy) SKIP_AGY=1 ;;
    --no-system-deps) NO_SYS_DEPS=1 ;;
    -h|--help)
      echo "Uzycie: ./scripts/install.sh [--yes] [--skip-agy] [--no-system-deps]"
      exit 0
      ;;
  esac
done

echo "=== Antigravity K53 Studio — Instalacja dla ASUS K53TK (Linux) ==="
echo "Katalog projektu: $REPO_ROOT"

detect_pkg_mgr() {
  if command -v apt-get >/dev/null 2>&1; then echo "apt"
  elif command -v dnf >/dev/null 2>&1; then echo "dnf"
  elif command -v pacman >/dev/null 2>&1; then echo "pacman"
  else echo "unknown"
  fi
}

ask_yes_no() {
  local prompt="$1"
  if [ "$AUTO_YES" = "1" ]; then
    return 0
  fi
  read -r -p "$prompt [T/n]: " ans || true
  case "${ans:-T}" in
    ""|[TtYy]*) return 0 ;;
    *) return 1 ;;
  esac
}

PKG_MGR="$(detect_pkg_mgr)"

# 1. Sprawdzenie podstawowych narzedzi i qemu-user
NEED_QEMU=0
if [ -r /proc/cpuinfo ]; then
  FLAGS_LINE="$(grep -m1 '^flags[[:space:]]*:' /proc/cpuinfo || true)"
  for f in pclmulqdq aes avx; do
    if ! printf '%s\n' "$FLAGS_LINE" | grep -qw "$f"; then
      NEED_QEMU=1
    fi
  done
fi

if [ "$NO_SYS_DEPS" = "0" ]; then
  MISSING_PKGS=()
  command -v curl >/dev/null 2>&1 || MISSING_PKGS+=("curl")
  command -v git >/dev/null 2>&1 || MISSING_PKGS+=("git")
  if [ "$NEED_QEMU" = "1" ] && ! command -v qemu-x86_64 >/dev/null 2>&1 && ! command -v qemu-x86_64-static >/dev/null 2>&1; then
    case "$PKG_MGR" in
      apt) MISSING_PKGS+=("qemu-user") ;;
      dnf) MISSING_PKGS+=("qemu-user-static-x86") ;;
      pacman) MISSING_PKGS+=("qemu-user") ;;
    esac
  fi
  if ! command -v node >/dev/null 2>&1; then
    MISSING_PKGS+=("nodejs")
  fi

  if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
    echo "Brakujące pakiety systemowe: ${MISSING_PKGS[*]}"
    if ask_yes_no "Czy zainstalować brakujące pakiety przez sudo ($PKG_MGR)?"; then
      case "$PKG_MGR" in
        apt)
          sudo apt-get update
          sudo apt-get install -y "${MISSING_PKGS[@]}"
          ;;
        dnf)
          sudo dnf install -y "${MISSING_PKGS[@]}"
          ;;
        pacman)
          sudo pacman -S --needed --noconfirm "${MISSING_PKGS[@]}"
          ;;
        *)
          echo "⚠ Nieznany menedzer pakietow. Zainstaluj recznie: ${MISSING_PKGS[*]}"
          ;;
      esac
    fi
  fi

  # Opcjonalnie narzedzia integracji (gh, rclone) oraz myszki z telefonu (xdotool, xclip, qrencode)
  OPT_PKGS=()
  command -v gh >/dev/null 2>&1 || OPT_PKGS+=("gh")
  command -v rclone >/dev/null 2>&1 || OPT_PKGS+=("rclone")
  command -v xdotool >/dev/null 2>&1 || OPT_PKGS+=("xdotool")
  command -v xclip >/dev/null 2>&1 || OPT_PKGS+=("xclip")
  command -v qrencode >/dev/null 2>&1 || OPT_PKGS+=("qrencode")
  if [ "${#OPT_PKGS[@]}" -gt 0 ] && [ "$PKG_MGR" != "unknown" ]; then
    if ask_yes_no "Czy zainstalowac narzedzia integracji i myszki z telefonu (${OPT_PKGS[*]})?"; then
      case "$PKG_MGR" in
        apt) sudo apt-get install -y "${OPT_PKGS[@]}" || true ;;
        dnf) sudo dnf install -y "${OPT_PKGS[@]}" || true ;;
        pacman) sudo pacman -S --needed --noconfirm "${OPT_PKGS[@]}" || true ;;
      esac
    fi
  fi
fi

# Weryfikacja wersji Node >= 18
if ! command -v node >/dev/null 2>&1; then
  echo "❌ Node.js >= 18 jest wymagany (https://nodejs.org)." >&2
  exit 1
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "❌ Wymagany Node.js >= 18 (wykryto $(node -v))." >&2
  exit 1
fi

# 2. Instalacja lub naprawa binarki Antigravity CLI (agy) + wrapper QEMU
mkdir -p "$HOME/.local/bin"
chmod +x "$REPO_ROOT/bin/agy-k53" "$REPO_ROOT/bin/agy-compat-wrapper.sh"

if [ "$SKIP_AGY" = "0" ]; then
  if [ ! -x "$HOME/.local/bin/agy" ] && [ ! -x "$HOME/.local/bin/agy.real" ]; then
    echo "Pobieranie oficjalnego instalatora Google Antigravity CLI..."
    TMP_AGY_INSTALL="$(mktemp /tmp/agy-install.XXXXXX.sh)"
    if curl -fsSL https://antigravity.google/cli/install.sh -o "$TMP_AGY_INSTALL"; then
      # Na AMD A6-3420M koncowe `agy install` w skrypcie Google wywali SIGILL,
      # ale sama binarka zostanie pobrana do ~/.local/bin/agy — to jest oczekiwane.
      bash "$TMP_AGY_INSTALL" || true
      rm -f "$TMP_AGY_INSTALL"
    else
      rm -f "$TMP_AGY_INSTALL"
      echo "⚠ Nie udalo sie pobrac instalatora agy (sprawdz internet). Mozesz dokonczyc pozniej: agy-k53 repair"
    fi
  fi

  node "$REPO_ROOT/bin/agy-k53" repair || true
  if [ -x "$HOME/.local/bin/agy" ]; then
    echo "Uruchamianie konfiguracji srodowiska agy przez warstwe kompatybilnosci..."
    "$HOME/.local/bin/agy" install >/dev/null 2>&1 || true
    AGY_VER="$("$HOME/.local/bin/agy" --version 2>/dev/null || true)"
    if [ -n "$AGY_VER" ]; then
      echo "✅ Antigravity CLI dziala poprawnie: $AGY_VER"
    else
      echo "⚠ agy zostalo owiniete wrapperem, ale sprawdzenie wersji nie zwrocilo wyniku (sprawdz: agy-k53 doctor)."
    fi
  fi
fi

# 3. Symlink agy-k53 w ~/.local/bin i dopisanie do PATH
ln -sf "$REPO_ROOT/bin/agy-k53" "$HOME/.local/bin/agy-k53"
for rc in "$HOME/.bashrc" "$HOME/.profile" "$HOME/.zshrc"; do
  if [ -f "$rc" ] && ! grep -q '\.local/bin' "$rc"; then
    {
      echo ""
      echo '# Dodane przez Antigravity K53 Studio'
      echo 'export PATH="$HOME/.local/bin:$PATH"'
    } >> "$rc"
  fi
done

# 4. Instalacja oficjalnych hookow, statusLine i konfiguracji MCP (lazy)
export PATH="$HOME/.local/bin:$PATH"
node "$REPO_ROOT/bin/agy-k53" hooks install
node "$REPO_ROOT/bin/agy-k53" gdrive mcp || true

echo ""
echo "=== Gotowe! Nastepne kroki na Twoim ASUS K53TK ==="
echo "1. Otworz nowy terminal (lub wykonaj: export PATH=\"\$HOME/.local/bin:\$PATH\")"
echo "2. Sprawdz pelna diagnostyke:      agy-k53 doctor"
echo "3. Zaloguj i uruchom Antigravity:  agy-k53"
echo "4. Uruchom panel WWW (Pulpit):     agy-k53 ui"
echo "5. Terminalowy monitor na zywo:    agy-k53 top"
echo "6. Polacz Google Drive (OAuth):    agy-k53 gdrive setup"
echo "7. Polacz GitHub:                  gh auth login && agy-k53 github mcp"
echo "8. Przyspiesz 4 GB RAM + HDD:      sudo $REPO_ROOT/scripts/optimize-k53tk.sh --apply"

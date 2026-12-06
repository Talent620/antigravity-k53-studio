#!/usr/bin/env bash
# Bezobslugowy auto-instalator Antigravity K53 Studio + Myszka Telefonem dla ASUS K53TK (Linux)
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"

SKIP_AGY=0
SKIP_OPTIMIZE=0
SKIP_SERVICE=0
NO_SUDO=0

for arg in "$@"; do
  case "$arg" in
    --skip-agy) SKIP_AGY=1 ;;
    --skip-optimize) SKIP_OPTIMIZE=1 ;;
    --skip-service) SKIP_SERVICE=1 ;;
    --no-sudo) NO_SUDO=1 ;;
    -h|--help)
      echo "Uzycie: ./scripts/auto-install.sh [--skip-agy] [--skip-optimize] [--skip-service] [--no-sudo]"
      exit 0
      ;;
  esac
done

echo "=================================================================="
echo "  ⚡ Antigravity K53 Studio — Auto-Instalator (ASUS K53TK + Phone)"
echo "=================================================================="

if [ "$NO_SUDO" = "0" ] && [ "$(id -u)" -ne 0 ]; then
  echo "Poprosze raz o haslo sudo, a potem wszystko zainstaluje sie samo..."
  sudo -v
  # Podtrzymaj sesje sudo w tle na czas instalacji
  (while true; do sudo -n true 2>/dev/null || exit 0; sleep 45; done) &
  SUDO_KEEPALIVE_PID=$!
  trap 'kill "$SUDO_KEEPALIVE_PID" 2>/dev/null || true' EXIT
fi

run_root() {
  if [ "$NO_SUDO" = "1" ]; then
    echo "⚠ Pominieto krok root (--no-sudo): $*"
    return 0
  fi
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  else
    sudo "$@"
  fi
}

detect_pkg_mgr() {
  if command -v apt-get >/dev/null 2>&1; then echo "apt"
  elif command -v dnf >/dev/null 2>&1; then echo "dnf"
  elif command -v pacman >/dev/null 2>&1; then echo "pacman"
  else echo "unknown"
  fi
}

PKG_MGR="$(detect_pkg_mgr)"

# 1. Wykrycie czy CPU wymaga QEMU (AMD A6-3420M nie ma pclmulqdq/aes/avx)
NEED_QEMU=0
if [ -r /proc/cpuinfo ]; then
  FLAGS_LINE="$(grep -m1 '^flags[[:space:]]*:' /proc/cpuinfo || true)"
  for f in pclmulqdq aes avx; do
    if ! printf '%s\n' "$FLAGS_LINE" | grep -qw "$f"; then
      NEED_QEMU=1
    fi
  done
fi

SESSION_TYPE="${XDG_SESSION_TYPE:-x11}"
IS_WAYLAND=0
if [ "${SESSION_TYPE,,}" = "wayland" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; then
  IS_WAYLAND=1
fi

# 2. Instalacja wszystkich wymaganych narzedzi (QEMU, xdotool, xclip, qrencode, gh, rclone)
echo "[1/6] Instalacja narzedzi systemowych i sterowania telefonem..."
PKGS=(curl git xdotool xclip qrencode)
if [ "$IS_WAYLAND" = "1" ]; then
  PKGS+=(ydotool wl-clipboard)
fi
if [ "$NEED_QEMU" = "1" ]; then
  case "$PKG_MGR" in
    apt) PKGS+=(qemu-user) ;;
    dnf) PKGS+=(qemu-user-static-x86) ;;
    pacman) PKGS+=(qemu-user) ;;
  esac
fi

if [ "$NO_SUDO" = "0" ]; then
  case "$PKG_MGR" in
    apt)
      run_root env DEBIAN_FRONTEND=noninteractive apt-get update -y
      run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y "${PKGS[@]}"
      # Opcjonalne narzedzia chmurowe (moga nie byc w starszym repo pod nazwa gh, wiec || true)
      run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y rclone gh || true
      ;;
    dnf)
      run_root dnf install -y "${PKGS[@]}"
      run_root dnf install -y rclone gh || true
      ;;
    pacman)
      run_root pacman -S --needed --noconfirm "${PKGS[@]}"
      run_root pacman -S --needed --noconfirm rclone github-cli || true
      ;;
    *)
      echo "⚠ Nieznany menedzer pakietow. Upewnij sie, ze masz: ${PKGS[*]} rclone gh"
      ;;
  esac
fi

# 3. Sprawdzenie i ew. automatyczna aktualizacja Node.js >= 18 (Node 22 LTS)
echo "[2/6] Sprawdzanie wersji Node.js (>= 18)..."
NEED_NODE_INSTALL=0
if ! command -v node >/dev/null 2>&1; then
  NEED_NODE_INSTALL=1
else
  NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
  if [ "$NODE_MAJOR" -lt 18 ]; then
    NEED_NODE_INSTALL=1
  fi
fi

if [ "$NEED_NODE_INSTALL" = "1" ] && [ "$NO_SUDO" = "0" ]; then
  echo "Instalowanie Node.js 22 LTS..."
  case "$PKG_MGR" in
    apt)
      curl -fsSL https://deb.nodesource.com/setup_22.x | run_root -E bash -
      run_root env DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs
      ;;
    dnf)
      curl -fsSL https://rpm.nodesource.com/setup_22.x | run_root -E bash -
      run_root dnf install -y nodejs
      ;;
    pacman)
      run_root pacman -S --needed --noconfirm nodejs npm
      ;;
  esac
fi

if ! command -v node >/dev/null 2>&1; then
  echo "❌ Node.js nie jest zainstalowany. Zainstaluj Node >= 18 i uruchom ponownie." >&2
  exit 1
fi

# 4. Instalacja oficjalnego agy + wrappera QEMU + hookow + statusLine + MCP
echo "[3/6] Konfiguracja Antigravity CLI, wrappera QEMU, hookow i MCP..."
INSTALL_ARGS=(--yes --no-system-deps)
if [ "$SKIP_AGY" = "1" ]; then
  INSTALL_ARGS+=(--skip-agy)
fi
bash "$SCRIPT_DIR/install.sh" "${INSTALL_ARGS[@]}"

# 5. Optymalizacja 4 GB RAM + HDD (zram + sysctl)
if [ "$SKIP_OPTIMIZE" = "0" ] && [ "$NO_SUDO" = "0" ]; then
  echo "[4/6] Optymalizacja 4 GB RAM + HDD (zram + cache dyskowy)..."
  run_root bash "$SCRIPT_DIR/optimize-k53tk.sh" --apply || true
else
  echo "[4/6] Pominieto optymalizacje systemu (--skip-optimize lub --no-sudo)."
fi

# 6. Konfiguracja autostartu uslugi Myszka Telefonem + Mission Control oraz zapory UFW dla LAN
echo "[5/6] Konfiguracja autostartu serwera Myszki z Telefonu..."
export PATH="$HOME/.local/bin:$PATH"
if [ "$SKIP_SERVICE" = "0" ]; then
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user import-environment DISPLAY XAUTHORITY WAYLAND_DISPLAY XDG_SESSION_TYPE 2>/dev/null || true
  fi
  node "$REPO_ROOT/bin/agy-k53" phone install-service || true
fi

if [ "$NO_SUDO" = "0" ] && command -v ufw >/dev/null 2>&1; then
  if run_root ufw status 2>/dev/null | grep -qi "Status: active"; then
    echo "Otwieranie portu 4780/tcp wylacznie dla lokalnych sieci Wi-Fi/LAN..."
    for net in 192.168.0.0/16 10.0.0.0/8 172.16.0.0/12; do
      run_root ufw allow from "$net" to any port 4780 proto tcp >/dev/null 2>&1 || true
    done
  fi
fi

# 7. Skroty na Pulpit (~/Pulpit lub ~/Desktop) i do menu aplikacji
echo "[6/6] Tworzenie ikon na Pulpicie..."
DESKTOP_DIR=""
if command -v xdg-user-dir >/dev/null 2>&1; then
  DESKTOP_DIR="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
fi
if [ -z "$DESKTOP_DIR" ]; then
  if [ -d "$HOME/Pulpit" ]; then DESKTOP_DIR="$HOME/Pulpit"; else DESKTOP_DIR="$HOME/Desktop"; fi
fi
APPS_DIR="$HOME/.local/share/applications"
mkdir -p "$DESKTOP_DIR" "$APPS_DIR"

cat > "$APPS_DIR/Antigravity-K53.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Antigravity K53
Comment=Uruchom Google Antigravity CLI z ochrona CPU i 4 GB RAM
Exec=bash -lc 'export PATH="\$HOME/.local/bin:\$PATH"; agy-k53; exec bash'
Icon=utilities-terminal
Terminal=true
Categories=Development;
EOF

cat > "$APPS_DIR/Antigravity-Myszka-Telefon.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Myszka z Telefonu (Kod QR)
Comment=Pokaz kod QR i link do sterowania laptopem z telefonu
Exec=bash -lc 'export PATH="\$HOME/.local/bin:\$PATH"; agy-k53 phone qr; echo ""; echo "Jesli usluga nie dziala, uruchom: agy-k53 phone"; read -p "Nacisnij Enter aby zamknac..."'
Icon=input-mouse
Terminal=true
Categories=Utility;
EOF

chmod +x "$APPS_DIR/Antigravity-K53.desktop" "$APPS_DIR/Antigravity-Myszka-Telefon.desktop"
cp -f "$APPS_DIR/Antigravity-K53.desktop" "$DESKTOP_DIR/Antigravity-K53.desktop"
cp -f "$APPS_DIR/Antigravity-Myszka-Telefon.desktop" "$DESKTOP_DIR/Antigravity-Myszka-Telefon.desktop"
chmod +x "$DESKTOP_DIR/Antigravity-K53.desktop" "$DESKTOP_DIR/Antigravity-Myszka-Telefon.desktop"
if command -v gio >/dev/null 2>&1; then
  gio set "$DESKTOP_DIR/Antigravity-K53.desktop" metadata::trusted true 2>/dev/null || true
  gio set "$DESKTOP_DIR/Antigravity-Myszka-Telefon.desktop" metadata::trusted true 2>/dev/null || true
fi

echo ""
echo "=================================================================="
echo "  ✅ GOTOWE! Antigravity K53 Studio zainstalowane na laptopie."
echo "=================================================================="
echo ""
node "$REPO_ROOT/bin/agy-k53" phone qr || true
echo ""
echo "Jesli chcesz rowniez:"
echo "  • Zalogowac Antigravity do konta Google:  agy-k53"
echo "  • Polaczyc Google Drive (OAuth):         agy-k53 gdrive setup"
echo "  • Polaczyc GitHub:                       gh auth login && agy-k53 github mcp"
echo "  • Sprawdzic pelna diagnostyke:           agy-k53 doctor"

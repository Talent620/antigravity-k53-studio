#!/usr/bin/env bash
# Optymalizator Linuxa dla ASUS K53TK (4 GB DDR3 RAM + HDD)
# Domyslnie dziala w trybie --check (tylko podglad). Uzyj --apply z sudo, aby zastosowac.
set -euo pipefail

MODE="check"
for arg in "$@"; do
  case "$arg" in
    --apply) MODE="apply" ;;
    --check) MODE="check" ;;
    -h|--help)
      echo "Uzycie: $0 [--check | --apply]"
      echo "  --check  Bezpieczny audyt zram, sysctl i dysku (domyslnie)"
      echo "  --apply  Konfiguruje zram (50% RAM), vm.swappiness=15 i cache HDD (wymaga sudo)"
      exit 0
      ;;
  esac
done

echo "=== Audyt wydajnosci ASUS K53TK (tryb: $MODE) ==="

echo "-- Pamiec RAM i Swap/zram --"
free -h || true
cat /proc/swaps 2>/dev/null || true

echo ""
echo "-- Parametry jadra (vm.*) --"
for key in vm.swappiness vm.vfs_cache_pressure vm.dirty_background_ratio vm.dirty_ratio; do
  val="$(sysctl -n "$key" 2>/dev/null || echo '?')"
  echo "  $key = $val"
done

echo ""
echo "-- Harmonogram I/O dysku HDD --"
for dev in /sys/block/sd*/queue/scheduler /sys/block/nvme*/queue/scheduler; do
  if [ -r "$dev" ]; then
    echo "  $dev: $(cat "$dev")"
  fi
done

if [ "$MODE" = "check" ]; then
  echo ""
  echo "Zalecenia dla 4 GB RAM + HDD:"
  echo "  1. Wlacz zram (2 GB skompresowanego swapu w RAM zamiast wolnego HDD)"
  echo "  2. Ustaw vm.swappiness=15, vm.vfs_cache_pressure=50, vm.dirty_background_ratio=5, vm.dirty_ratio=10"
  echo "  Aby zastosowac automatycznie: sudo $0 --apply"
  exit 0
fi

if [ "$(id -u)" -ne 0 ]; then
  echo "❌ Tryb --apply wymaga uprawnien root (sudo $0 --apply)." >&2
  exit 1
fi

SYSCTL_CONF="/etc/sysctl.d/99-k53tk-antigravity.conf"
cat <<'EOF' > "$SYSCTL_CONF"
# Optymalizacje dla ASUS K53TK (4 GB RAM + HDD) i pracy agentow AI
vm.swappiness=15
vm.vfs_cache_pressure=50
vm.dirty_background_ratio=5
vm.dirty_ratio=10
EOF
sysctl -p "$SYSCTL_CONF"
echo "✅ Zapisano i zastosowano $SYSCTL_CONF"

if command -v apt-get >/dev/null 2>&1; then
  if ! grep -q zram /proc/swaps 2>/dev/null; then
    echo "Instalowanie zram-tools..."
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y zram-tools || true
    if [ -f /etc/default/zramswap ]; then
      sed -i 's/^#*ALGO=.*/ALGO=zstd/' /etc/default/zramswap
      sed -i 's/^#*PERCENT=.*/PERCENT=50/' /etc/default/zramswap
      systemctl enable --now zramswap.service 2>/dev/null || service zramswap restart 2>/dev/null || true
      echo "✅ Skonfigurowano zramswap (50% RAM z kompresja zstd)"
    fi
  else
    echo "✅ zram juz jest aktywny"
  fi
else
  echo "ℹ Zainstaluj odpowiednik zram-generator dla swojej dystrybucji, jesli nie masz jeszcze zram."
fi

echo "✅ Optymalizacja K53TK zakonczona."

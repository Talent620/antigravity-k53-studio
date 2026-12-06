#!/usr/bin/env bash
# Wrapper kompatybilnosci CPU dla Google Antigravity CLI (agy) na ASUS K53TK (AMD A6-3420M)
# Zapewnia emulacje brakujacych instrukcji PCLMULQDQ / AES-NI / AVX przez qemu-x86_64
# oraz ogranicza zuzycie RAM runtime Go dla systemow z 4 GB RAM.

set -u

BIN_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REAL_BIN="${AGY_REAL_BIN:-$BIN_DIR/agy.real}"
K53_HOME_DIR="${K53_HOME:-$HOME/.k53-antigravity}"
FLAG_CACHE_FILE="$K53_HOME_DIR/qemu-cpu-flag"

# Blokuj cicha auto-aktualizacje, ktora moglaby nadpisac wrapper surowa binarka ELF
export AGY_CLI_DISABLE_AUTO_UPDATE="${AGY_CLI_DISABLE_AUTO_UPDATE:-true}"
# Optymalizacje RAM dla laptopa z 4 GB RAM (mozna nadpisac przez zmienne lub config)
export GOMEMLIMIT="${AGY_K53_MEMLIMIT:-${GOMEMLIMIT:-768MiB}}"
export GOGC="${AGY_K53_GOGC:-${GOGC:-50}}"

if [ ! -x "$REAL_BIN" ]; then
  echo "❌ [agy-k53] Brak oryginalnej binarki Antigravity pod: $REAL_BIN" >&2
  echo "   Uruchom: agy-k53 repair   lub zainstaluj ponownie przez: ./scripts/install.sh" >&2
  exit 127
fi

# Jeśli samo agy jest uruchamiane jako update, zablokuj nadpisanie bez agy-k53 update
if [ "${1:-}" = "update" ] && [ "${AGY_K53_ALLOW_SELF_UPDATE:-0}" != "1" ]; then
  echo "ℹ [agy-k53] Bezpieczna aktualizacja wymaga zachowania warstwy CPU QEMU." >&2
  echo "  Uzyj: agy-k53 update" >&2
  exit 2
fi

cpu_has_all_flags() {
  if [ "${AGY_K53_FORCE_QEMU:-0}" = "1" ]; then
    return 1
  fi
  local cpuinfo_file="${AGY_K53_CPUINFO_PATH:-/proc/cpuinfo}"
  if [ ! -r "$cpuinfo_file" ]; then
    return 1
  fi
  local flags_line
  flags_line="$(grep -m1 '^flags[[:space:]]*:' "$cpuinfo_file" 2>/dev/null || true)"
  if [ -z "$flags_line" ]; then
    return 1
  fi
  for flag in pclmulqdq aes avx; do
    if ! printf '%s\n' "$flags_line" | grep -qw "$flag"; then
      return 1
    fi
  done
  return 0
}

find_qemu() {
  if [ -n "${AGY_K53_QEMU_BIN:-}" ] && [ -x "${AGY_K53_QEMU_BIN}" ]; then
    printf '%s\n' "$AGY_K53_QEMU_BIN"
    return 0
  fi
  for candidate in qemu-x86_64 qemu-x86_64-static; do
    if command -v "$candidate" >/dev/null 2>&1; then
      command -v "$candidate"
      return 0
    fi
  done
  return 1
}

if cpu_has_all_flags; then
  exec "$REAL_BIN" "$@"
fi

QEMU_BIN="$(find_qemu || true)"
if [ -z "$QEMU_BIN" ]; then
  echo "❌ [agy-k53] Procesor nie obsluguje wszystkich wymaganych instrukcji (pclmulqdq / aes / avx)," >&2
  echo "   a w systemie nie znaleziono emulatora qemu-x86_64." >&2
  echo "   Zainstaluj go na Ubuntu/Mint/Debian:  sudo apt-get update && sudo apt-get install -y qemu-user" >&2
  echo "   Nastepnie sprawdz:                    agy-k53 doctor" >&2
  exit 1
fi

mkdir -p "$K53_HOME_DIR" 2>/dev/null || true

CPU_FLAG="${AGY_K53_QEMU_CPU:-}"
if [ -z "$CPU_FLAG" ] && [ -r "$FLAG_CACHE_FILE" ]; then
  CPU_FLAG="$(tr -d '[:space:]' < "$FLAG_CACHE_FILE" 2>/dev/null || true)"
fi

if [ -z "$CPU_FLAG" ]; then
  for try_cpu in "max" "Haswell" "Nehalem,+aes,+pclmulqdq,+avx,+sse4.2"; do
    if "$QEMU_BIN" -cpu "$try_cpu" "$REAL_BIN" --version >/dev/null 2>&1; then
      CPU_FLAG="$try_cpu"
      printf '%s\n' "$CPU_FLAG" > "$FLAG_CACHE_FILE" 2>/dev/null || true
      break
    fi
  done
fi

CPU_FLAG="${CPU_FLAG:-max}"
exec "$QEMU_BIN" -cpu "$CPU_FLAG" "$REAL_BIN" "$@"

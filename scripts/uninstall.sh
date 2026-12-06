#!/usr/bin/env bash
# Bezpieczny deinstalator warstwy agy-k53 (zachowuje rozmowy uzytkownika i projekty)
set -euo pipefail

BIN_DIR="${K53_BIN_DIR:-$HOME/.local/bin}"
GEMINI_DIR="${GEMINI_HOME:-$HOME/.gemini}"

echo "=== Odinstalowywanie Antigravity K53 Studio ==="

if [ -x "$BIN_DIR/agy.real" ]; then
  echo "Przywracanie oryginalnej binarki agy -> $BIN_DIR/agy"
  mv -f "$BIN_DIR/agy.real" "$BIN_DIR/agy"
fi

if [ -L "$BIN_DIR/agy-k53" ] || [ -f "$BIN_DIR/agy-k53" ]; then
  rm -f "$BIN_DIR/agy-k53"
  echo "Usunieto $BIN_DIR/agy-k53"
fi

if [ -f "$GEMINI_DIR/config/hooks.json.bak" ]; then
  cp -f "$GEMINI_DIR/config/hooks.json.bak" "$GEMINI_DIR/config/hooks.json"
  echo "Przywrocono kopie zapasowa hooks.json"
fi

if [ -f "$GEMINI_DIR/antigravity-cli/settings.json.bak" ]; then
  cp -f "$GEMINI_DIR/antigravity-cli/settings.json.bak" "$GEMINI_DIR/antigravity-cli/settings.json"
  echo "Przywrocono kopie zapasowa settings.json"
fi

echo "✅ Warstwa agy-k53 zostala odinstalowana. Katalog ~/.k53-antigravity z historia zmian pozostawiono nietkniety."

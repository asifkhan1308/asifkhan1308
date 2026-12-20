#!/bin/sh
# Reel Desk launcher for macOS and Linux. Starts the local app and opens your browser.
# It never downloads or installs anything. Extra arguments are passed to app.py (for example --check).
set -eu
cd "$(dirname "$0")"
PY=""
for candidate in python3 python; do
  if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import sys; raise SystemExit(sys.version_info < (3, 10))' 2>/dev/null; then
    PY="$candidate"; break
  fi
done
if [ -z "$PY" ]; then
  echo "Reel Desk needs Python 3.10 or newer. macOS: https://www.python.org/downloads/ ; Linux: your package manager." >&2
  exit 1
fi
if [ "$#" -eq 0 ] && [ -z "${FFMPEG:-}" ] && ! command -v ffmpeg >/dev/null 2>&1; then
  echo "FFmpeg was not found. Reel Desk will open and show what is missing." >&2
  echo "Install it with 'brew install ffmpeg' (macOS) or 'sudo apt install ffmpeg' (Debian/Ubuntu), then start Reel Desk again." >&2
fi
exec "$PY" app.py "$@"

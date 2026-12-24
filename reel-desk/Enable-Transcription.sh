#!/bin/sh
# Optional: installs the faster-whisper Python package so Reel Desk can transcribe speech on this computer.
# Run it yourself. It asks first. Speech models are downloaded later, inside Reel Desk, only when you press "Download".
set -eu
cd "$(dirname "$0")"
PY=python3
command -v python3 >/dev/null 2>&1 || PY=python
echo "This installs the open-source faster-whisper package (about 100 MB with its dependencies) for your user account:"
echo "  $PY -m pip install --user --upgrade faster-whisper"
printf "Continue? [y/N] "
read -r answer
case "$answer" in
  y|Y|yes|YES) ;;
  *) echo "Nothing was installed."; exit 0 ;;
esac
"$PY" -m pip install --user --upgrade faster-whisper || {
  echo "If pip refuses (externally managed Python), create a virtual environment first:"
  echo "  $PY -m venv .venv && .venv/bin/pip install faster-whisper   then start Reel Desk with .venv/bin/python app.py"
  exit 1
}
echo "Done. Restart Reel Desk; the Transcript tab now offers local transcription."

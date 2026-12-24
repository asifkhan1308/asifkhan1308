"""Load a Reel Desk report from report.json or an export ZIP (standard library only)."""
import json
import sys
import zipfile
from pathlib import Path

MAX_BYTES = 20 * 1024 * 1024

# Windows consoles default to a legacy code page that can't print most transcripts; always write UTF-8.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")


def load(path):
    p = Path(path)
    if not p.is_file():
        sys.exit(f"Not found: {p}")
    if p.stat().st_size > MAX_BYTES:
        sys.exit(f"{p.name} is larger than 20 MB; give the report.json from inside the export instead.")
    if zipfile.is_zipfile(p):
        with zipfile.ZipFile(p) as z:
            name = next((n for n in z.namelist() if n.rsplit("/", 1)[-1] == "report.json"), None)
            if not name:
                sys.exit(f"{p.name} has no report.json. Export again from Reel Desk with Exports → Download ZIP.")
            info = z.getinfo(name)
            if info.file_size > MAX_BYTES:
                sys.exit("report.json inside the ZIP is unexpectedly large.")
            raw = z.read(name)
    else:
        raw = p.read_bytes()
    try:
        rep = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        sys.exit(f"{p.name} is not a readable Reel Desk report ({e}).")
    if not isinstance(rep, dict) or not str(rep.get("app", "")).startswith("Reel Desk") or "clips" not in rep:
        sys.exit(f"{p.name} doesn't look like a Reel Desk report.")
    for i, c in enumerate(rep["clips"], 1):
        c.setdefault("clip", i)
        c.setdefault("transcript", "")
    return rep


def clock(sec):
    sec = float(sec)
    return f"{int(sec // 60)}:{sec % 60:04.1f}"

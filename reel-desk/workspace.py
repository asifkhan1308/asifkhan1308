"""Local workspace: projects, sources, outputs and the brand kit, stored as plain files.

Layout (all under ./workspace):
  sources/<id>.<ext>        imported copies of source videos (originals are never touched)
  analysis/<id>.json        cached signal analysis per source
  projects/<id>.json        clips, settings, transcript and output list
  outputs/<id>.mp4|.srt     rendered files (friendly names are applied on download)
  brand/brand.json, logo.png, font.ttf|otf
"""
import json
import os
import re
import threading
import time
import uuid
from pathlib import Path

import engine

ID = re.compile(r"[0-9a-f]{32}")
LOCK = threading.RLock()
VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"}
PROJECT_LIMIT = 8 * 1024 * 1024


class Workspace:
    def __init__(self, root):
        self.root = Path(root)
        for name in ("sources", "analysis", "projects", "outputs", "brand"):
            (self.root / name).mkdir(parents=True, exist_ok=True)

    # ----- generic helpers -----
    def path(self, folder, token, exts):
        if not isinstance(token, str) or not ID.fullmatch(token):
            raise ValueError("Invalid ID.")
        for ext in exts:
            p = self.root / folder / (token + ext)
            if p.is_file() and not p.is_symlink():
                return p
        raise ValueError("File not found. It may have been deleted from the workspace.")

    def _write_json(self, path, data):
        tmp = path.with_name(f"{path.stem}.{uuid.uuid4().hex[:8]}.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        for attempt in range(20):  # Windows: a reader, antivirus or the indexer can hold the target for a moment
            try:
                os.replace(tmp, path)
                return
            except PermissionError:
                if attempt == 19:
                    tmp.unlink(missing_ok=True)
                    raise
                time.sleep(.05)

    # ----- sources -----
    def source_path(self, sid):
        return self.path("sources", sid, sorted(VIDEO_EXTS))

    # ----- projects -----
    def new_project(self, name, source_id, ext, meta):
        pid = uuid.uuid4().hex
        now = time.time()
        doc = {"id": pid, "version": 1, "name": Path(name).stem[:120] or "Untitled", "created": now, "updated": now,
               "source": {"id": source_id, "ext": ext, "name": name[:240], "meta": meta},
               "analysis": "pending", "transcript": None, "transcript_name": None,
               "clips": [], "settings": default_settings(), "outputs": []}
        with LOCK:
            self._write_json(self.root / "projects" / f"{pid}.json", doc)
        return doc

    def project(self, pid):
        p = self.path("projects", pid, [".json"])
        with LOCK:
            return json.loads(p.read_text(encoding="utf-8"))

    def update_project(self, pid, fn):
        with LOCK:
            doc = self.project(pid)
            fn(doc)
            doc["updated"] = time.time()
            self._write_json(self.root / "projects" / f"{pid}.json", doc)
            return doc

    def projects(self):
        out = []
        for p in (self.root / "projects").glob("*.json"):
            try:
                d = json.loads(p.read_text(encoding="utf-8"))
                src_ok = (self.root / "sources" / (d["source"]["id"] + d["source"]["ext"])).is_file()
                out.append({"id": d["id"], "name": d["name"], "updated": d["updated"], "clips": len(d["clips"]),
                            "outputs": len(d["outputs"]), "duration": d["source"]["meta"]["duration"], "source_ok": src_ok})
            except (OSError, ValueError, KeyError):
                continue
        return sorted(out, key=lambda x: -x["updated"])

    def delete_project(self, pid):
        doc = self.project(pid)
        with LOCK:
            for o in doc["outputs"]:
                for ext in (".mp4", ".srt"):
                    (self.root / "outputs" / (o["id"] + ext)).unlink(missing_ok=True)
            sid = doc["source"]["id"]
            others = [d for d in self.projects() if d["id"] != pid]
            still_used = any(self.project(d["id"])["source"]["id"] == sid for d in others)
            if not still_used:
                (self.root / "sources" / (sid + doc["source"]["ext"])).unlink(missing_ok=True)
                (self.root / "analysis" / f"{sid}.json").unlink(missing_ok=True)
            (self.root / "projects" / f"{pid}.json").unlink(missing_ok=True)

    # ----- analysis cache -----
    def analysis(self, sid):
        p = self.root / "analysis" / f"{sid}.json"
        return json.loads(p.read_text(encoding="utf-8")) if p.is_file() else None

    def save_analysis(self, sid, data):
        self._write_json(self.root / "analysis" / f"{sid}.json", data)

    # ----- brand kit -----
    def brand(self):
        p = self.root / "brand" / "brand.json"
        data = json.loads(p.read_text(encoding="utf-8")) if p.is_file() else {}
        b = {"name": data.get("name", "My brand"), "accent": data.get("accent", "ff631f"),
             "logo_corner": data.get("logo_corner", "top-right"), "logo": None, "font": None, "font_name": None}
        logo = self.root / "brand" / "logo.png"
        if logo.is_file():
            b["logo"] = str(logo)
        for ext in (".ttf", ".otf"):
            f = self.root / "brand" / ("font" + ext)
            if f.is_file():
                b["font"], b["font_name"] = str(f), engine.font_family(f) or "Custom font"
        return b

    def save_brand(self, data):
        cur = self.brand()
        name = data.get("name", cur["name"])
        accent = str(data.get("accent", cur["accent"])).lower().lstrip("#")
        corner = data.get("logo_corner", cur["logo_corner"])
        if not isinstance(name, str) or len(name) > 60:
            raise ValueError("Brand name: up to 60 characters.")
        if not re.fullmatch(r"[0-9a-f]{6}", accent):
            raise ValueError("Accent colour must be a hex colour like #ff631f.")
        if corner not in engine.CORNERS:
            raise ValueError("Invalid logo corner.")
        self._write_json(self.root / "brand" / "brand.json", {"name": name, "accent": accent, "logo_corner": corner})
        return self.brand()

    def public_brand(self):
        b = self.brand()
        return {**b, "logo": bool(b["logo"]), "font": bool(b["font"])}


def default_settings():
    return {"aspects": ["9:16"], "quality": 1080, "fit": "crop", "preset": "clean", "caption_mode": "off",
            "caption_style": "box", "caption_position": "lower", "caption_size": 1.0, "audio": "original",
            "use_brand": False, "safe_zone": True}


SETTING_RULES = {
    "aspects": lambda v: isinstance(v, list) and 1 <= len(v) <= 4 and all(a in engine.ASPECTS for a in v) and len(set(v)) == len(v),
    "quality": lambda v: v in engine.QUALITIES,
    "fit": lambda v: v in ("crop", "blur"),
    "preset": lambda v: v in engine.PRESETS,
    "caption_mode": lambda v: v in engine.CAPTION_MODES,
    "caption_style": lambda v: v in engine.CAPTION_STYLES,
    "caption_position": lambda v: v in engine.POSITIONS,
    "caption_size": lambda v: isinstance(v, (int, float)) and .6 <= v <= 1.6,
    "audio": lambda v: v in ("original", "normalize"),
    "use_brand": lambda v: isinstance(v, bool),
    "safe_zone": lambda v: isinstance(v, bool),
}


def clean_settings(data):
    out = default_settings()
    if not isinstance(data, dict):
        raise ValueError("Settings must be an object.")
    for k, v in data.items():
        if k in SETTING_RULES:
            if not SETTING_RULES[k](v):
                raise ValueError(f"Invalid setting: {k}.")
            out[k] = v
    return out


def clean_clips(clips, duration):
    if not isinstance(clips, list) or len(clips) > 200:
        raise ValueError("Up to 200 clips per project.")
    out = []
    for c in clips:
        if not isinstance(c, dict):
            raise ValueError("Each clip must be an object.")
        cid = c.get("id") if isinstance(c.get("id"), str) and ID.fullmatch(c.get("id", "")) else uuid.uuid4().hex
        try:
            start, end = float(c["start"]), float(c["end"])
        except (KeyError, TypeError, ValueError):
            raise ValueError("Each clip needs numeric in and out times.") from None
        if not (0 <= start <= duration + .01 and 0 <= end <= duration + .01):
            raise ValueError("Clip times must be inside the source.")
        text = {k: str(c.get(k) or "")[:limit] for k, limit in (("label", 80), ("reason", 400), ("title", 100), ("method", 20))}
        if any(ord(ch) < 32 for ch in text["title"]):
            raise ValueError("Titles must be a single line.")
        fx, fy = c.get("focus_x", .5), c.get("focus_y", .5)
        if not all(isinstance(v, (int, float)) and 0 <= v <= 1 for v in (fx, fy)):
            raise ValueError("Framing focus must be between 0 and 1.")
        score = c.get("score")
        out.append({"id": cid, "start": round(start, 3), "end": round(end, 3), **text, "keep": bool(c.get("keep", True)),
                    "focus_x": float(fx), "focus_y": float(fy), "score": score if isinstance(score, (int, float)) else None})
    return out


def clean_cues(cues):
    if cues is None:
        return None
    if not isinstance(cues, list) or len(cues) > 20000:
        raise ValueError("Transcript is too long.")
    out = []
    for c in cues:
        try:
            s, e, t = float(c["start"]), float(c["end"]), str(c["text"])[:500]
        except (KeyError, TypeError, ValueError):
            raise ValueError("Each transcript line needs start, end and text.") from None
        if e > s >= 0 and t.strip():
            out.append({"start": round(s, 3), "end": round(e, 3), "text": " ".join(t.split())})
    return sorted(out, key=lambda c: c["start"])

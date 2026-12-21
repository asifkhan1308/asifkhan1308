"""Reel Desk local service. Python 3.10+, standard library only. Binds to 127.0.0.1 only."""
import argparse
import csv
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import webbrowser
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import analysis
import captions as cap
import engine
import transcribe
from jobs import Jobs
from workspace import ID, VIDEO_EXTS, Workspace, clean_clips, clean_cues, clean_settings

VERSION = "1.1.0"
ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
STATIC = {"/": "index.html", "/app.js": "app.js", "/app.css": "app.css", "/guide": "guide.html", "/icon.svg": "icon.svg"}
STATIC_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
                ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml"}  # fixed: Windows' registry can map .js to text/plain
SOURCE_TYPES = {".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
                ".mkv": "video/x-matroska", ".avi": "video/x-msvideo"}
MAX_VIDEO = 8 * 1024 ** 3
MAX_SMALL = 8 * 1024 ** 2
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; "
       "connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
UPLOAD = threading.BoundedSemaphore(1)
WS: Workspace = None
JOBS: Jobs = None


def slug(text):
    s = re.sub(r"[^\w\-]+", "-", text, flags=re.UNICODE).strip("-_")[:40]
    return s or "reel"


def friendly(doc, out):
    n = next((i for i, c in enumerate(doc["clips"], 1) if c["id"] == out["clip_id"]), 0)
    return f"{slug(doc['name'])}-{n:02d}-{out['aspect'].replace(':', 'x')}-{out['id'][:4]}"


def public_project(doc):
    a = WS.analysis(doc["source"]["id"])
    outs = [{**o, "url": f"/media/output/{o['id']}", "filename": friendly(doc, o) + ".mp4",
             "srt_url": f"/media/output/{o['id']}.srt" if o.get("srt") else None} for o in doc["outputs"]]
    return {**doc, "outputs": outs, "analysis_data": a, "preview_url": f"/media/source/{doc['source']['id']}"}


# ---------------- job bodies ----------------

def start_analysis(doc):
    sid, meta = doc["source"]["id"], doc["source"]["meta"]
    if WS.analysis(sid) is not None:
        WS.update_project(doc["id"], lambda d: d.update(analysis="ready"))
        return None
    if JOBS.busy(doc["id"], "analysis"):
        return None

    def work(progress, cancel):
        try:
            with tempfile.TemporaryDirectory(prefix="reeldesk-an-", dir=WS.root) as tmp:
                data = analysis.analyze(WS.source_path(sid), meta, tmp, progress, cancel)
            WS.save_analysis(sid, data)
            WS.update_project(doc["id"], lambda d: d.update(analysis="ready"))
            return {"bins": len(data["kind"]), "pauses": len(data["pauses"]), "scenes": len(data["scenes"])}
        except engine.Cancelled:
            WS.update_project(doc["id"], lambda d: d.update(analysis="cancelled"))
            raise
        except Exception:
            WS.update_project(doc["id"], lambda d: d.update(analysis="error"))
            raise
    return JOBS.submit("analysis", doc["id"], "analysis", "Measuring audio and scene changes", work)


def render_spec(clip, settings, aspect):
    return {"start": clip["start"], "end": clip["end"], "aspect": aspect, "quality": settings["quality"],
            "fit": settings["fit"], "focus_x": clip["focus_x"], "focus_y": clip["focus_y"], "preset": settings["preset"],
            "title": clip.get("title", ""), "caption_mode": settings["caption_mode"],
            "caption_style": settings["caption_style"], "caption_position": settings["caption_position"],
            "caption_size": settings["caption_size"], "audio": settings["audio"],
            "logo_corner": WS.brand()["logo_corner"]}


def queue_renders(pid, clip_ids):
    doc = WS.project(pid)
    settings = doc["settings"]
    clips = [c for c in doc["clips"] if c["id"] in clip_ids] if clip_ids else [c for c in doc["clips"] if c["keep"]]
    if not clips:
        raise ValueError("No clips to render. Keep at least one clip (tick Keep) or select one.")
    if settings["caption_mode"] != "off" and not doc["transcript"]:
        raise ValueError("Captions are on but this project has no transcript. Import an SRT/VTT or turn captions off.")
    meta = doc["source"]["meta"]
    for c in clips:
        engine.validate_spec(render_spec(c, settings, "9:16"), meta["duration"])  # fail fast, before queueing
    out = []
    for c in clips:
        n = doc["clips"].index(c) + 1
        for aspect in settings["aspects"]:
            out.append(JOBS.submit("render", pid, "render", f"Clip {n} · {aspect} · {settings['quality']}p",
                                   make_render(pid, c["id"], aspect)))
    return out


def make_render(pid, clip_id, aspect):
    def work(progress, cancel):
        doc = WS.project(pid)
        clip = next((c for c in doc["clips"] if c["id"] == clip_id), None)
        if clip is None:
            raise ValueError("This clip was removed before it rendered.")
        settings = doc["settings"]
        brand = WS.brand() if settings["use_brand"] else None
        oid = uuid.uuid4().hex
        dest = WS.root / "outputs" / f"{oid}.mp4"
        try:
            meta = engine.render(WS.source_path(doc["source"]["id"]), dest, render_spec(clip, settings, aspect),
                                 cues=doc["transcript"], brand=brand, on_progress=progress, cancel=cancel,
                                 meta=doc["source"]["meta"])
        except BaseException:
            dest.unlink(missing_ok=True)
            dest.with_suffix(".srt").unlink(missing_ok=True)
            raise
        record = {"id": oid, "clip_id": clip_id, "aspect": aspect, "quality": settings["quality"],
                  "start": clip["start"], "end": clip["end"], "title": clip.get("title", ""),
                  "preset": settings["preset"], "fit": settings["fit"], "captions": meta["captions"],
                  "srt": bool(meta["sidecar"]), "width": meta["width"], "height": meta["height"],
                  "duration": meta["duration"], "has_audio": meta["has_audio"], "audio_codec": meta["audio_codec"],
                  "video_codec": meta["video_codec"], "bytes": dest.stat().st_size, "created": time.time(),
                  "verified": ["dimensions", "codec", "duration", "audio", "full decode"]}
        WS.update_project(pid, lambda d: d["outputs"].append(record))
        return {"output_id": oid}
    return work


def clip_words(doc, clip):
    """The transcript lines spoken inside a clip, for the report (empty when the project has no transcript)."""
    lines = [c["text"] for c in doc.get("transcript") or [] if c["end"] > clip["start"] + .05 and c["start"] < clip["end"] - .05]
    return " ".join(" ".join(lines).split())


def build_report(doc):
    rows = []
    for o in doc["outputs"]:
        n = next((i for i, c in enumerate(doc["clips"], 1) if c["id"] == o["clip_id"]), None)
        rows.append({"file": friendly(doc, o) + ".mp4", "clip": n, "source_in": o["start"], "source_out": o["end"],
                     "duration": o["duration"], "aspect": o["aspect"], "size": f"{o['width']}x{o['height']}",
                     "preset": o["preset"], "framing": o["fit"], "title": o["title"], "captions": o["captions"],
                     "sidecar_srt": o["srt"], "audio": o["audio_codec"] or "none", "bytes": o["bytes"],
                     "verified": ", ".join(o["verified"])})
    report = {"app": f"Reel Desk {VERSION}", "generated": time.strftime("%Y-%m-%dT%H:%M:%S"), "project": doc["name"],
              "source": {k: doc["source"][k] for k in ("name", "meta")},
              "clips": [{"clip": i, **{k: c[k] for k in ("start", "end", "label", "reason", "method", "score", "keep", "title")},
                         "transcript": clip_words(doc, c)} for i, c in enumerate(doc["clips"], 1)],
              "exports": rows}
    buf = io.StringIO()
    if rows:
        w = csv.DictWriter(buf, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    return report, buf.getvalue()


def open_folder(path):
    path = str(path)
    if os.name == "nt":
        os.startfile(path)  # noqa: S606 - opens the local outputs folder the user asked for
    elif sys.platform == "darwin":
        subprocess.Popen(["open", path])
    else:
        subprocess.Popen(["xdg-open", path], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


# ---------------- HTTP ----------------

class Handler(BaseHTTPRequestHandler):
    server_version = f"ReelDesk/{VERSION}"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        if self.server.verbose:
            super().log_message(fmt, *args)

    def valid_host(self):
        return self.headers.get("Host") in (f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}")

    def send_json(self, body, code=200):
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def send_bytes(self, data, mime, filename=None):
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if filename:
            self.send_header("Content-Disposition", disposition(filename))
        self.end_headers()
        self.wfile.write(data)

    def serve_file(self, file, mime, filename=None, static=False):
        size = file.stat().st_size
        start, end, code = 0, size - 1, 200
        if header := self.headers.get("Range"):
            span = re.fullmatch(r"bytes=(\d*)-(\d*)", header)
            ok = False
            if span and (span[1] or span[2]):
                if span[1]:
                    start = int(span[1])
                    if span[2]:
                        end = min(int(span[2]), end)
                else:
                    start = max(0, size - int(span[2]))
                ok = start <= end
            if not ok:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            code = 206
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Cache-Control", "no-cache" if static else "private, max-age=3600")
        if static:
            self.send_header("Content-Security-Policy", CSP)
            self.send_header("X-Frame-Options", "DENY")
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        if filename:
            self.send_header("Content-Disposition", disposition(filename))
        self.end_headers()
        if self.command == "HEAD":
            return
        with file.open("rb") as f:
            f.seek(start)
            left = end - start + 1
            while left > 0 and (chunk := f.read(min(left, 512 * 1024))):
                self.wfile.write(chunk)
                left -= len(chunk)

    # ----- GET -----
    def do_GET(self):
        try:
            if not self.valid_host():
                return self.send_json({"error": "Open Reel Desk with the link printed in its window."}, 403)
            url = urlsplit(self.path)
            q = parse_qs(url.query, keep_blank_values=True)
            p = url.path
            if p in STATIC:
                f = WEB / STATIC[p]
                return self.serve_file(f, STATIC_TYPES[f.suffix], static=True)
            if p == "/api/health":
                return self.send_json({**engine.health(), "app": VERSION})
            if p == "/api/state":
                return self.send_json({"version": VERSION, "projects": WS.projects(), "brand": WS.public_brand(),
                                       "transcribe": transcribe.status(WS.root / "models"),
                                       "workspace": str(WS.root)})
            if p == "/api/jobs":
                return self.send_json({"jobs": JOBS.list(q.get("project", [None])[0])})
            if m := re.fullmatch(r"/api/project/([0-9a-f]{32})", p):
                return self.send_json(public_project(WS.project(m[1])))
            if m := re.fullmatch(r"/api/project/([0-9a-f]{32})/report\.(json|csv)", p):
                doc = WS.project(m[1])
                report, table = build_report(doc)
                if m[2] == "json":
                    return self.send_bytes(json.dumps(report, ensure_ascii=False, indent=2).encode(), "application/json",
                                           f"{slug(doc['name'])}-report.json")
                return self.send_bytes(("\ufeff" + table).encode(), "text/csv; charset=utf-8", f"{slug(doc['name'])}-report.csv")
            if m := re.fullmatch(r"/api/project/([0-9a-f]{32})/export\.zip", p):
                return self.send_zip(m[1])
            if m := re.fullmatch(r"/api/project/([0-9a-f]{32})/transcript\.(srt|vtt)", p):
                doc = WS.project(m[1])
                if not doc["transcript"]:
                    raise ValueError("This project has no transcript yet.")
                body = cap.to_srt(doc["transcript"]) if m[2] == "srt" else cap.to_vtt(doc["transcript"])
                return self.send_bytes(body.encode(), "text/plain; charset=utf-8", f"{slug(doc['name'])}-transcript.{m[2]}")
            if m := re.fullmatch(r"/media/source/([0-9a-f]{32})", p):
                f = WS.source_path(m[1])
                return self.serve_file(f, SOURCE_TYPES.get(f.suffix.lower(), "application/octet-stream"))
            if m := re.fullmatch(r"/media/output/([0-9a-f]{32})(\.srt)?", p):
                f = WS.path("outputs", m[1], [m[2] or ".mp4"])
                name = None
                if "download" in q:
                    name = q.get("name", ["reel"])[0][:120]
                    name = slug(Path(name).stem) + (m[2] or ".mp4")
                return self.serve_file(f, "text/plain; charset=utf-8" if m[2] else "video/mp4", filename=name)
            if p == "/media/brand/logo":
                return self.serve_file(WS.root / "brand" / "logo.png", "image/png")
            return self.send_json({"error": "Not found."}, 404)
        except (BrokenPipeError, ConnectionResetError):
            return
        except (OSError, ValueError) as exc:
            return self.send_json({"error": clean_error(exc)}, 404)

    do_HEAD = do_GET

    def send_zip(self, pid):
        doc = WS.project(pid)
        if not doc["outputs"]:
            raise ValueError("Render at least one clip before exporting a ZIP.")
        report, table = build_report(doc)
        with tempfile.TemporaryFile(dir=WS.root) as tmp:
            with zipfile.ZipFile(tmp, "w") as z:
                for o in doc["outputs"]:
                    name = friendly(doc, o)
                    mp4 = WS.root / "outputs" / f"{o['id']}.mp4"
                    if mp4.is_file():
                        z.write(mp4, f"{name}.mp4", compress_type=zipfile.ZIP_STORED)
                    srt = mp4.with_suffix(".srt")
                    if o.get("srt") and srt.is_file():
                        z.write(srt, f"{name}.srt", compress_type=zipfile.ZIP_DEFLATED)
                z.writestr("report.json", json.dumps(report, ensure_ascii=False, indent=2), compress_type=zipfile.ZIP_DEFLATED)
                z.writestr("report.csv", "\ufeff" + table, compress_type=zipfile.ZIP_DEFLATED)
            size = tmp.tell()
            tmp.seek(0)
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Length", str(size))
            self.send_header("Content-Disposition", disposition(f"{slug(doc['name'])}-reels.zip"))
            self.end_headers()
            shutil.copyfileobj(tmp, self.wfile, 512 * 1024)

    # ----- POST -----
    def read_length(self, maximum):
        try:
            size = int(self.headers.get("Content-Length", "-1"))
        except ValueError:
            size = -1
        if self.headers.get("Transfer-Encoding"):
            raise ValueError("Chunked uploads are not supported.")
        if not 0 <= size <= maximum:
            raise ValueError(f"Body missing or too large (limit {maximum:,} bytes).")
        return size

    def read_json(self, maximum=MAX_SMALL):
        if self.headers.get_content_type() != "application/json":
            raise ValueError("Expected JSON.")
        size = self.read_length(maximum)
        data = json.loads(self.rfile.read(size) or b"{}")
        if not isinstance(data, dict):
            raise ValueError("Expected a JSON object.")
        return data

    def receive(self, dest, maximum):
        size = self.read_length(maximum)
        if size == 0:
            raise ValueError("The file is empty.")
        if shutil.disk_usage(WS.root).free < size + 256 * 1024 ** 2:
            raise ValueError("Not enough free disk space for this import. Free some space and try again.")
        try:
            with dest.open("xb") as out:
                left = size
                while left and (chunk := self.rfile.read(min(left, 1024 ** 2))):
                    out.write(chunk)
                    left -= len(chunk)
                if left:
                    raise ValueError("The import was interrupted. Try again.")
        except BaseException:
            dest.unlink(missing_ok=True)
            raise

    def filename(self):
        return unquote(self.headers.get("X-Filename", ""))[:240]

    def do_POST(self):
        try:
            allowed = {f"http://127.0.0.1:{self.server.server_port}", f"http://localhost:{self.server.server_port}"}
            origin = self.headers.get("Origin")
            if not self.valid_host() or (origin is not None and origin not in allowed) or \
                    self.headers.get("Sec-Fetch-Site") in ("cross-site", "same-site") or not self.headers.get("X-Reel-Desk"):
                return self.send_json({"error": "This local workspace does not accept requests from other sites."}, 403)
            p = urlsplit(self.path).path
            if p == "/api/source":
                return self.import_source()
            if m := re.fullmatch(r"/api/project/([0-9a-f]{32})(?:/([a-z-]+))?", p):
                return self.project_action(m[1], m[2])
            if m := re.fullmatch(r"/api/jobs/([0-9a-f]{32})/cancel", p):
                return self.send_json(JOBS.cancel(m[1]))
            if p == "/api/brand":
                return self.send_json(WS.save_brand(self.read_json(64 * 1024)) and WS.public_brand())
            if p in ("/api/brand/logo", "/api/brand/font"):
                return self.brand_file(p.rsplit("/", 1)[1])
            if p == "/api/brand/clear":
                what = self.read_json(1024).get("what")
                targets = {"logo": ["logo.png"], "font": ["font.ttf", "font.otf"]}.get(what)
                if not targets:
                    raise ValueError("Nothing to clear.")
                for t in targets:
                    (WS.root / "brand" / t).unlink(missing_ok=True)
                return self.send_json(WS.public_brand())
            if p == "/api/open-outputs":
                self.read_json(1024)
                try:
                    open_folder(WS.root / "outputs")
                    return self.send_json({"ok": True})
                except OSError:
                    return self.send_json({"ok": False, "path": str(WS.root / "outputs")})
            if p == "/api/transcribe/download":
                name = self.read_json(1024).get("model")
                return self.send_json(JOBS.submit("analysis", "models", "download", f"Downloading the {name} speech model",
                                                  lambda pr, c: transcribe.download(name, WS.root / "models", pr, c)))
            if p == "/api/quit":
                self.read_json(1024)
                self.send_json({"ok": True})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                return None
            return self.send_json({"error": "Not found."}, 404)
        except (BrokenPipeError, ConnectionResetError):
            return None
        except KeyError as exc:
            return self.send_json({"error": f"Request is missing the {exc.args[0]!r} field."}, 400)
        except (ValueError, RuntimeError, OSError, TypeError, OverflowError) as exc:
            return self.send_json({"error": clean_error(exc)}, 400)

    def import_source(self):
        if not UPLOAD.acquire(blocking=False):
            return self.send_json({"error": "Another import is running. Wait for it to finish."}, 409)
        try:
            name = self.filename() or "video.mp4"
            ext = Path(name).suffix.lower()
            if ext not in VIDEO_EXTS:
                raise ValueError("Choose an MP4, MOV, M4V, WebM, MKV or AVI video.")
            sid = uuid.uuid4().hex
            dest = WS.root / "sources" / (sid + ext)
            self.receive(dest, MAX_VIDEO)
            try:
                meta = engine.probe(dest)
            except Exception:
                dest.unlink(missing_ok=True)
                raise
            doc = WS.new_project(name, sid, ext, meta)
            start_analysis(doc)
            return self.send_json(public_project(WS.project(doc["id"])))
        finally:
            UPLOAD.release()

    def brand_file(self, kind):
        name = self.filename().lower()
        if kind == "logo":
            if not name.endswith(".png"):
                raise ValueError("Use a PNG logo (transparent background works best).")
            target = WS.root / "brand" / "logo.png"
        else:
            ext = Path(name).suffix
            if ext not in (".ttf", ".otf"):
                raise ValueError("Use a .ttf or .otf font file you are licensed to use in videos.")
            target = WS.root / "brand" / ("font" + ext)
        tmp = WS.root / "brand" / (uuid.uuid4().hex + ".upload")
        self.receive(tmp, 20 * 1024 ** 2)
        head = tmp.read_bytes()[:4]
        if kind == "logo" and head != b"\x89PNG" or kind == "font" and head not in (b"\x00\x01\x00\x00", b"OTTO", b"true"):
            tmp.unlink(missing_ok=True)
            raise ValueError("That file does not look like a valid " + ("PNG image." if kind == "logo" else "font."))
        if kind == "font":
            for old in ("font.ttf", "font.otf"):
                (WS.root / "brand" / old).unlink(missing_ok=True)
        os.replace(tmp, target)
        return self.send_json(WS.public_brand())

    def project_action(self, pid, action):
        doc = WS.project(pid)
        duration = doc["source"]["meta"]["duration"]
        if action is None:  # save
            data = self.read_json()
            changes = {}
            if "name" in data:
                if not isinstance(data["name"], str) or not 0 < len(data["name"].strip()) <= 120:
                    raise ValueError("Project name: 1–120 characters.")
                changes["name"] = data["name"].strip()
            if "clips" in data:
                changes["clips"] = clean_clips(data["clips"], duration)
            if "settings" in data:
                changes["settings"] = clean_settings(data["settings"])
            if "transcript" in data:
                changes["transcript"] = clean_cues(data["transcript"])
            doc = WS.update_project(pid, lambda d: d.update(changes))
            return self.send_json({"ok": True, "updated": doc["updated"], "clips": doc["clips"]})
        if action == "transcript":
            raw = self.rfile.read(self.read_length(10 * 1024 ** 2))
            try:
                text = raw.decode("utf-8-sig")
            except UnicodeDecodeError:
                raise ValueError("Captions must be saved as UTF-8. Re-save the file as UTF-8 in your text or subtitle editor.") from None
            cues = [c for c in cap.parse(text) if c["start"] < duration]
            if not cues:
                raise ValueError("None of the transcript's lines fall inside this video's duration.")
            name = self.filename()[:120]
            WS.update_project(pid, lambda d: d.update(transcript=cues, transcript_name=name))
            return self.send_json({"transcript": cues, "transcript_name": name})
        if action == "transcribe":
            data = self.read_json(1024)
            model, lang = data.get("model", "base"), data.get("language", "auto")
            if lang not in transcribe.LANGUAGES:
                raise ValueError("Unsupported language choice.")
            if JOBS.busy(pid, "transcribe"):
                raise ValueError("A transcription is already running for this project.")

            def work(progress, cancel):
                res = transcribe.run(WS.source_path(doc["source"]["id"]), duration, model, lang, WS.root / "models", progress, cancel)
                if not res["cues"]:
                    raise RuntimeError("No speech was recognised in this video.")
                WS.update_project(pid, lambda d: d.update(transcript=res["cues"], transcript_name=f"Local Whisper ({model}, {res['language']})"))
                return {"lines": len(res["cues"]), "language": res["language"]}
            return self.send_json(JOBS.submit("analysis", pid, "transcribe", f"Transcribing locally ({model})", work))
        if action == "suggest":
            data = self.read_json(4096)
            mode = data.get("mode", "signals")
            try:
                target, count = float(data.get("target", 20)), int(data.get("count", 5))
            except (TypeError, ValueError):
                raise ValueError("Target length and count must be numbers.") from None
            if not 1 <= target <= engine.MAX_CLIP or not 1 <= count <= 20:
                raise ValueError(f"Target length 1–{engine.MAX_CLIP} s and 1–20 candidates.")
            query = str(data.get("query", ""))[:80]
            a = WS.analysis(doc["source"]["id"])
            if mode == "transcript":
                if not doc["transcript"]:
                    raise ValueError("Import or create a transcript first, or use Signals mode.")
                clips = analysis.transcript(doc["transcript"], target, count, duration, a, query)
                if not clips:
                    raise ValueError(f"No transcript passage matched “{query}”." if query else "No passage fits that length. Try a different target.")
            elif mode == "signals":
                if a is None:
                    raise ValueError("Analysis is still running. Wait a moment, or use Even spacing.")
                clips = analysis.signals(a, target, count)
            elif mode == "even":
                clips = analysis.even(duration, target, count)
            else:
                raise ValueError("Unknown suggestion mode.")
            for c in clips:
                c.update(id=uuid.uuid4().hex, keep=True, focus_x=.5, focus_y=.5, title="", label="")
            return self.send_json({"clips": clips})
        if action == "analyze":
            self.read_json(1024)
            return self.send_json({"job": start_analysis(doc)})
        if action == "render":
            data = self.read_json(64 * 1024)
            ids = data.get("clip_ids") or []
            if not isinstance(ids, list) or not all(isinstance(i, str) and ID.fullmatch(i) for i in ids):
                raise ValueError("Invalid clip selection.")
            return self.send_json({"jobs": queue_renders(pid, ids)})
        if action == "delete-output":
            oid = self.read_json(1024).get("output_id")
            if not isinstance(oid, str) or not ID.fullmatch(oid):
                raise ValueError("Invalid output.")
            if not any(o["id"] == oid for o in doc["outputs"]):
                raise ValueError("That export is not part of this project.")
            for ext in (".mp4", ".srt"):
                (WS.root / "outputs" / (oid + ext)).unlink(missing_ok=True)
            WS.update_project(pid, lambda d: d.update(outputs=[o for o in d["outputs"] if o["id"] != oid]))
            return self.send_json({"ok": True})
        if action == "delete":
            self.read_json(1024)
            JOBS.cancel_project(pid)
            time.sleep(.3)
            WS.delete_project(pid)
            return self.send_json({"ok": True})
        return self.send_json({"error": "Not found."}, 404)


def disposition(name):
    from urllib.parse import quote
    ascii_name = re.sub(r"[^A-Za-z0-9._-]+", "_", name) or "download"
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name)}"


def clean_error(exc):
    return str(exc).replace(str(ROOT), "<Reel Desk folder>")[:600]


def check_setup():
    """Print a setup report for the launchers and support; exit code 1 when something required is missing."""
    h = engine.health()
    mark = lambda ok: "ok     " if ok else "MISSING"  # noqa: E731
    print(f"Reel Desk {VERSION} setup check")
    print(f"  {mark(sys.version_info >= (3, 10))} Python {sys.version.split()[0]} (3.10 or newer)")
    print(f"  {mark(h['ffmpeg'])} ffmpeg   {h['version'] or ''}")
    print(f"  {mark(h['ffprobe'])} ffprobe")
    for key, what in (("libx264", "H.264 export (libx264)"), ("drawtext", "titles (drawtext)"),
                      ("ass", "burned-in captions (libass)"), ("loudnorm", "even loudness (loudnorm)")):
        print(f"  {mark(h[key])} {what}")
    print(f"  {'ok     ' if transcribe.available() else 'off    '} optional local transcription (faster-whisper)")
    for problem in h["problems"]:
        print("Setup needed: " + problem)
    ok = h["ok"] and sys.version_info >= (3, 10)
    print("Ready." if ok else "Not ready yet: see the lines marked MISSING. README.md explains each fix.")
    sys.stdout.flush()
    raise SystemExit(0 if ok else 1)


def main(argv=None):
    global WS, JOBS
    parser = argparse.ArgumentParser(description="Reel Desk local workspace")
    parser.add_argument("--port", type=int, default=0, help="Port on 127.0.0.1 (default: any free port)")
    parser.add_argument("--workspace", default=str(ROOT / "workspace"), help="Folder for imports, projects and exports")
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--verbose", action="store_true", help="Log every request")
    parser.add_argument("--check", action="store_true", help="Check Python, FFmpeg and optional transcription, then exit")
    args = parser.parse_args(argv)
    if args.check:
        return check_setup()
    WS = Workspace(args.workspace)
    JOBS = Jobs()
    for doc_info in WS.projects():  # resume analysis interrupted by a previous shutdown
        try:
            doc = WS.project(doc_info["id"])
            if doc["analysis"] != "ready" and doc_info["source_ok"]:
                start_analysis(doc)
        except (ValueError, OSError):
            pass
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.daemon_threads = True
        server.verbose = args.verbose
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"Reel Desk {VERSION}: {url}", flush=True)
        print("Keep this window open while you edit. Close it (or press Ctrl+C, or use Quit in the app) to stop.", flush=True)
        health = engine.health()
        for problem in health["problems"]:
            print("Setup needed: " + problem, flush=True)
        if not args.no_browser:
            threading.Timer(.4, lambda: webbrowser.open(url)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        print("Reel Desk stopped. Your projects and exports are kept in " + str(WS.root), flush=True)


if __name__ == "__main__":
    main()

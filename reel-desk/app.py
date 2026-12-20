"""Reel Desk local workspace. Python 3.10+; no pip dependencies."""
import argparse
import json
import mimetypes
import os
import re
import shutil
import threading

import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

import engine

ROOT = Path(__file__).resolve().parent
MEDIA = ROOT / "workspace"
MAX_VIDEO = 2 * 1024**3
MEDIA_PATH = re.compile(r"/media/(source|output)/([0-9a-f]{32})")
ID = re.compile(r"[0-9a-f]{32}")
VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"}
JOBS = threading.BoundedSemaphore(1)
UPLOAD = threading.BoundedSemaphore(1)

def by_id(folder, token):
    if not isinstance(token, str) or not ID.fullmatch(token):
        raise ValueError("Invalid file ID.")
    matches = list((MEDIA / folder).glob(token + ".*"))
    if len(matches) != 1 or not matches[0].is_file() or matches[0].is_symlink():
        raise ValueError("File not found. Import it again.")
    return matches[0]

class Handler(BaseHTTPRequestHandler):
    server_version = "ReelDesk/0.1"

    def valid_host(self):
        return self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}"

    def json_response(self, body, code=200):
        encoded = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def serve(self, file, mime, download=False):
        size = file.stat().st_size
        start, end, code = 0, size-1, 200
        if header := self.headers.get("Range"):
            span = re.fullmatch(r"bytes=(\d*)-(\d*)", header)
            if span and (span[1] or span[2]):
                if span[1]:
                    start = int(span[1])
                    if span[2]:
                        end = min(int(span[2]), end)
                else:
                    start = max(0, size - int(span[2]))
                if start <= end:
                    code = 206
            if code != 206:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end-start+1))
        if file.name == "index.html":
            self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        if download:
            self.send_header("Content-Disposition", f'attachment; filename="reel-{file.stem[:8]}.mp4"')
        self.end_headers()
        if self.command == "HEAD":
            return
        with file.open("rb") as f:
            f.seek(start)
            left = end-start+1
            while left > 0 and (chunk := f.read(min(left, 256*1024))):
                self.wfile.write(chunk)
                left -= len(chunk)

    def do_GET(self):
        try:
            if not self.valid_host():
                return self.json_response({"error":"Use the loopback link printed by Reel Desk."}, 403)
            url = urlsplit(self.path)
            if url.path == "/api/health":
                return self.json_response(engine.health())
            if url.path == "/":
                return self.serve(ROOT / "web" / "index.html", "text/html; charset=utf-8")
            if found := MEDIA_PATH.fullmatch(url.path):
                folder, token = found.groups()
                file = by_id(folder, token)
                return self.serve(file, mimetypes.guess_type(file.name)[0] or "application/octet-stream",
                                  download=folder=="output" and url.query=="download=1")
            return self.json_response({"error":"Not found."}, 404)
        except (BrokenPipeError, ConnectionResetError):
            return
        except (OSError, ValueError):
            return self.json_response({"error":"File not available."}, 404)

    do_HEAD = do_GET

    def read_length(self, maximum):
        try:
            size = int(self.headers.get("Content-Length", "-1"))
        except ValueError:
            size = -1
        if not 1 <= size <= maximum or self.headers.get("Transfer-Encoding"):
            raise ValueError(f"Empty file or body too large (limit {maximum:,} bytes).")
        return size

    def store_input(self, folder):
        size = self.read_length(MAX_VIDEO if folder == "source" else 1024**2)
        suffix = Path(unquote(self.headers.get("X-Filename", ""))).suffix.lower()
        if suffix not in (VIDEO_EXTS if folder=="source" else {".srt"}):
            raise ValueError("Select a supported video file or a .srt file, as appropriate.")
        if shutil.disk_usage(MEDIA).free < size + 64*1024**2:
            raise ValueError("Not enough disk space for this import.")
        token = uuid.uuid4().hex
        file = MEDIA / folder / (token+suffix)
        try:
            with file.open("xb") as out:
                left = size
                while left and (chunk := self.rfile.read(min(left, 1024**2))):
                    out.write(chunk); left -= len(chunk)
                if left:
                    raise ValueError("Import was interrupted.")
            if folder == "srt":
                try:
                    content = file.read_text(encoding="utf-8-sig")
                except UnicodeError as exc:
                    raise ValueError("Captions must be saved as UTF-8. Re-save the SRT as UTF-8 in your text or subtitle editor.") from exc
                if not re.search(r"\d{2}:\d{2}:\d{2}[,.]\d{3}\s+-->\s+\d{2}:\d{2}:\d{2}[,.]\d{3}", content):
                    raise ValueError("The file has no valid SRT timestamps.")
                return {"id":token}
            info = engine.probe(file)
            return {**info,"id":token,"preview_url":"/media/source/"+token}
        except Exception:
            file.unlink(missing_ok=True)
            raise

    def do_POST(self):
        try:
            allowed_origin = f"http://127.0.0.1:{self.server.server_port}"
            if not self.valid_host() or self.headers.get("Origin", allowed_origin) != allowed_origin or self.headers.get("Sec-Fetch-Site") == "cross-site":
                return self.json_response({"error":"This local workspace does not accept external requests."}, 403)
            if self.path in ("/api/source", "/api/srt"):
                if not UPLOAD.acquire(blocking=False):
                    return self.json_response({"error":"Another import is running."}, 409)
                try:
                    return self.json_response(self.store_input(self.path.rsplit("/",1)[1]))
                finally:
                    UPLOAD.release()
            if self.path not in ("/api/suggest", "/api/render"):
                return self.json_response({"error":"Not found."}, 404)
            if self.headers.get_content_type() != "application/json":
                raise ValueError("Expected JSON.")
            data = json.loads(self.rfile.read(self.read_length(24*1024)))
            if not isinstance(data, dict):
                raise ValueError("Expected a JSON object.")
            if self.path == "/api/suggest":
                return self.json_response({"clips":engine.suggest(float(data["duration"]),float(data["target"]),int(data["count"]))})
            if not JOBS.acquire(blocking=False):
                return self.json_response({"error":"A render is already running. Let it finish first."}, 409)
            token = uuid.uuid4().hex
            out = MEDIA / "output" / (token+".mp4")
            try:
                source = by_id("source",data.get("source_id"))
                srt = by_id("srt",data["srt_id"]) if data.get("srt_id") else None
                title = data.get("title","")
                if not isinstance(title,str) or len(title)>100:
                    raise ValueError("Keep the title up to 100 characters.")
                meta = engine.render(source,out,float(data["start"]),float(data["end"]),data.get("fit","crop"),data.get("preset","clean"),title,srt)
                return self.json_response({**meta,"url":"/media/output/"+token,"filename":f"reel-{token[:8]}.mp4"})
            except Exception:
                out.unlink(missing_ok=True)
                raise
            finally:
                JOBS.release()
        except (BrokenPipeError, ConnectionResetError):
            return
        except KeyError as exc:
            return self.json_response({"error":f"Request is missing the {exc.args[0]!r} field."}, 400)
        except (ValueError, RuntimeError, OSError, TypeError, OverflowError) as exc:
            return self.json_response({"error":str(exc).replace(str(ROOT),"<Reel Desk folder>")[:450]}, 400)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port",type=int,default=0,help="Use an available port by default")
    parser.add_argument("--no-browser",action="store_true")
    args = parser.parse_args()
    for folder in ("source","srt","output"):
        (MEDIA/folder).mkdir(parents=True,exist_ok=True)
    with ThreadingHTTPServer(("127.0.0.1",args.port),Handler) as server:
        server.timeout = 1
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"Reel Desk: {url}",flush=True)
        print("Stop with Ctrl+C. Source copies and exports are kept in workspace/.",flush=True)
        if not args.no_browser:
            threading.Timer(.25,lambda:webbrowser.open(url)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass

if __name__ == "__main__":
    main()

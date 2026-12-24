"""End-to-end check of Reel Desk 1.0 against an isolated copy of the app and a throwaway workspace.

Generates its own media with FFmpeg (wide, portrait-silent, rotated-phone, mono, tiny, corrupt), launches the
app the way a user does, and drives the HTTP API: import, analysis, suggestions, transcript, renders in every
format, verification, exports, brand kit, cancel, security checks and quit. Run: python test_smoke.py
"""
import csv
import http.client
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
APP_FILES = ("app.py", "engine.py", "analysis.py", "captions.py", "workspace.py", "jobs.py", "transcribe.py",
             "Start-Reel-Desk.sh")
VOICE = ("0.5*(sin(2*PI*150*t)+0.5*sin(2*PI*300*t)+0.3*sin(2*PI*450*t))"
         "*(0.55+0.45*sin(2*PI*3.1*t))*gt(sin(2*PI*1.7*t)\\,-0.6)")
SRT = """1
00:00:03,200 --> 00:00:05,600
Café owners told us — the first line matters.

2
00:00:05,700 --> 00:00:07,900
最初の三秒で決まる。

3
00:00:09,300 --> 00:00:11,400
Short clips start on a clean sentence.

4
00:00:11,500 --> 00:00:13,800
And they end on a pause, not mid-word.
"""
PASSED = []


def ff(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True, stdin=subprocess.DEVNULL)


def probe(path):
    out = subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height,codec_name:format=duration",
                                   "-of", "json", str(path)])
    return json.loads(out)


def check(name, condition, detail=""):
    if not condition:
        raise AssertionError(f"{name} {detail}")
    PASSED.append(name)
    print("  ok  " + name, flush=True)


def make_media(d):
    """Return a dict of generated test files."""
    m = {}
    m["bench"] = d / "Wide résumé — bench.mp4"
    stereo = "aformat=channel_layouts=stereo"
    ff("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:d=10", "-f", "lavfi", "-i", "smptebars=size=640x360:rate=30:d=10",
       "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=3", "-f", "lavfi", "-i", f"aevalsrc='{VOICE}':s=48000:d=5",
       "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=1.2", "-f", "lavfi", "-i", f"aevalsrc='{VOICE}':s=48000:d=4.8",
       "-f", "lavfi", "-i", "sine=f=440:r=48000:d=3", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=3",
       "-filter_complex", f"[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a]{stereo}[a0];[3:a]{stereo}[a1];[4:a]{stereo}[a2];"
       f"[5:a]{stereo}[a3];[6:a]volume=0.4,{stereo}[a4];[7:a]{stereo}[a5];[a0][a1][a2][a3][a4][a5]concat=n=6:v=0:a=1[a]",
       "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", str(m["bench"]))
    m["portrait"] = d / "portrait silent.mp4"
    ff("-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30:d=3", "-c:v", "libx264", "-preset", "ultrafast", str(m["portrait"]))
    land = d / "land.mp4"
    ff("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:d=3", "-f", "lavfi", "-i", "sine=f=330:r=44100:d=3", "-ac", "1",
       "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", str(land))
    m["rotated"] = d / "phone rotated mono.mp4"
    ff("-display_rotation", "90", "-i", str(land), "-c", "copy", str(m["rotated"]))
    m["tiny"] = d / "tiny.mp4"
    ff("-f", "lavfi", "-i", "testsrc2=size=64x64:rate=30", "-frames:v", "1", "-c:v", "libx264", str(m["tiny"]))
    m["corrupt"] = d / "corrupt.mp4"
    m["corrupt"].write_bytes(b"\x00\x00\x00\x18ftypmp42" + os.urandom(40000))
    m["audio_only"] = d / "audio only.mp4"
    ff("-f", "lavfi", "-i", "sine=f=440:d=2", "-c:a", "aac", str(m["audio_only"]))
    m["logo"] = d / "logo.png"
    ff("-f", "lavfi", "-i", "color=c=white@0.0:s=200x80,format=rgba,drawbox=x=10:y=10:w=180:h=60:color=orange@1:t=fill",
       "-frames:v", "1", str(m["logo"]))
    return m


class Client:
    def __init__(self, base):
        self.base = base
        self.port = int(base.rsplit(":", 1)[1])

    def req(self, route, payload=None, name=None, headers=None, code=200, raw=False, method=None):
        h = {"X-Reel-Desk": "1", **(headers or {})}
        if name is not None:
            h["X-Filename"] = urllib.parse.quote(name)
            h.setdefault("Content-Type", "application/octet-stream")
        elif payload is not None and not isinstance(payload, bytes):
            h["Content-Type"] = "application/json"
            payload = json.dumps(payload).encode()
        if payload is None and method == "POST":
            payload = b""
        r = urllib.request.Request(self.base + route, data=payload, headers=h, method=method)
        try:
            resp = urllib.request.urlopen(r, timeout=180)
        except urllib.error.HTTPError as e:
            body = e.read()
            if e.code != code:
                raise AssertionError(f"{route}: HTTP {e.code} (wanted {code}): {body[:300]!r}") from e
            return json.loads(body) if e.headers.get_content_type() == "application/json" else body
        with resp:
            body = resp.read()
            if resp.status != code:
                raise AssertionError(f"{route}: HTTP {resp.status} (wanted {code})")
            if raw:
                return resp, body
            return json.loads(body) if resp.headers.get_content_type() == "application/json" else body

    def raw(self, method, route, headers, body=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        c.request(method, route, body=body, headers=headers)
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, r, data

    def wait_jobs(self, pid, timeout=300):
        end = time.time() + timeout
        while time.time() < end:
            jobs = self.req(f"/api/jobs?project={pid}")["jobs"]
            if jobs and all(j["status"] in ("done", "error", "cancelled") for j in jobs):
                return jobs
            time.sleep(.25)
        raise AssertionError("jobs did not finish in time")

    def upload(self, path, name=None, code=200):
        return self.req("/api/source", path.read_bytes(), name=name or path.name, code=code)


def run_tests(c, m, ws):
    print("static + health", flush=True)
    resp, body = c.req("/", raw=True)
    check("index served", b"Reel Desk" in body)
    csp = resp.headers.get("Content-Security-Policy", "")
    check("CSP blocks inline and remote scripts", "script-src 'self'" in csp and "frame-ancestors 'none'" in csp, csp)
    resp, _ = c.req("/app.js", raw=True)
    check("app.js has a JavaScript type", resp.headers.get_content_type() == "text/javascript")
    check("guide served", b"Keyboard shortcuts" in c.req("/guide"))
    health = c.req("/api/health")
    check("health ok with drawtext, libass and loudnorm", health["ok"] and health["drawtext"] and health["ass"] and health["loudnorm"], health)
    state = c.req("/api/state")
    check("state starts empty", state["projects"] == [] and state["version"].startswith("1."))

    print("security", flush=True)
    status, _, _ = c.raw("GET", "/api/state", {"Host": "evil.example:80"})
    check("foreign Host rejected (DNS rebinding)", status == 403)
    status, _, _ = c.raw("POST", "/api/brand", {"Host": f"127.0.0.1:{c.port}", "Content-Type": "application/json"}, b"{}")
    check("POST without X-Reel-Desk header rejected", status == 403)
    status, _, _ = c.raw("POST", "/api/brand", {"Host": f"127.0.0.1:{c.port}", "Origin": "https://evil.example",
                                                "X-Reel-Desk": "1", "Content-Type": "application/json"}, b"{}")
    check("cross-origin POST rejected", status == 403)
    status, _, _ = c.raw("POST", "/api/brand", {"Host": f"127.0.0.1:{c.port}", "Sec-Fetch-Site": "cross-site",
                                                "X-Reel-Desk": "1", "Content-Type": "application/json"}, b"{}")
    check("Sec-Fetch-Site cross-site rejected", status == 403)
    check("path traversal is not served", c.req("/media/source/..%2f..%2fapp.py", code=404)["error"])
    check("unknown project id", "error" in c.req("/api/project/" + "0" * 32, code=404))

    print("import validation", flush=True)
    check("too-short video rejected with a friendly message", "at least" in c.upload(m["tiny"], code=400)["error"])
    err = c.upload(m["corrupt"], code=400)["error"]
    check("corrupt video rejected with a friendly message", "damaged" in err.lower() or "could not" in err.lower(), err)
    check("audio-only rejected", "no video" in c.upload(m["audio_only"], code=400)["error"].lower())
    check("wrong extension rejected", "MP4" in c.req("/api/source", b"hello", name="notes.txt", code=400)["error"])
    check("empty upload rejected", "empty" in c.req("/api/source", b"", name="x.mp4", code=400)["error"].lower())
    check("failed imports leave no files", not any((ws / "sources").iterdir()))

    print("import + analysis (wide, Unicode name)", flush=True)
    doc = c.upload(m["bench"])
    pid = doc["id"]
    check("project created from the file name", doc["name"].startswith("Wide résumé") and doc["source"]["meta"]["width"] == 640)
    jobs = c.wait_jobs(pid)
    check("analysis job finished", jobs[-1]["kind"] == "analysis" and jobs[-1]["status"] == "done", jobs)
    doc = c.req(f"/api/project/{pid}")
    a = doc["analysis_data"]
    kinds = "".join(".SV"[k] for k in a["kind"])
    check("silence classified", set(kinds[0:5]) == {"."}, kinds)
    check("voice-like audio classified", set(kinds[7:15]) == {"V"} and set(kinds[19:27]) == {"V"}, kinds)
    check("steady tone classified", kinds[29:33] == "SSSS", kinds)
    check("pause between voice passages found", any(p[0] <= 8.6 and p[1] >= 8.6 for p in a["pauses"]), a["pauses"])
    check("scene cut found at 10 s", any(abs(s - 10) < .3 for s in a["scenes"]), a["scenes"])
    resp, body = c.req(doc["preview_url"], raw=True, headers={"Range": "bytes=0-99"}, code=206)
    check("source preview supports range requests (browser seek)", len(body) == 100 and resp.headers["Content-Range"].startswith("bytes 0-99/"))

    print("suggestions", flush=True)
    sig = c.req(f"/api/project/{pid}/suggest", {"mode": "signals", "target": 4, "count": 2})["clips"]
    check("signals returns 2 non-overlapping clips", len(sig) == 2 and (sig[0]["end"] <= sig[1]["start"] or sig[1]["end"] <= sig[0]["start"]))
    check("signals picks sit in the voice passages", all(3 <= x["start"] and x["end"] <= 14.6 for x in sig), sig)
    check("signals starts right after a measured pause (first word not clipped)",
          all(any(abs(p[1] - .08 - x["start"]) < .02 for p in a["pauses"]) for x in sig), (sig, a["pauses"]))
    check("signals explains itself honestly", all(x["reason"].startswith("Measured:") and "AI" not in x["reason"] for x in sig))
    even = c.req(f"/api/project/{pid}/suggest", {"mode": "even", "target": 3, "count": 4})["clips"]
    check("even spacing returns 4 clips", len(even) == 4)
    check("transcript mode needs a transcript", "transcript" in c.req(f"/api/project/{pid}/suggest", {"mode": "transcript"}, code=400)["error"])
    check("bad target rejected", "Target" in c.req(f"/api/project/{pid}/suggest", {"target": 999}, code=400)["error"])

    print("transcript", flush=True)
    bad = SRT.encode("utf-16")
    check("non-UTF-8 captions rejected", "UTF-8" in c.req(f"/api/project/{pid}/transcript", bad, name="x.srt", code=400)["error"])
    check("garbage captions rejected", "error" in c.req(f"/api/project/{pid}/transcript", b"not captions at all", name="x.srt", code=400))
    tr = c.req(f"/api/project/{pid}/transcript", SRT.encode(), name="talk.srt")
    check("SRT imported with Unicode intact", len(tr["transcript"]) == 4 and "最初" in tr["transcript"][1]["text"])
    vtt = c.req(f"/api/project/{pid}/transcript.vtt").decode()
    check("transcript downloads as VTT", vtt.startswith("WEBVTT") and "Café" in vtt)
    ts = c.req(f"/api/project/{pid}/suggest", {"mode": "transcript", "target": 5, "count": 2})["clips"]
    check("transcript suggestions start just before a sentence", all(any(0 <= q["start"] - x["start"] <= .3 for q in tr["transcript"]) for x in ts), ts)
    kw = c.req(f"/api/project/{pid}/suggest", {"mode": "transcript", "target": 5, "count": 1, "query": "pause"})["clips"]
    check("keyword search finds the passage", kw and kw[0]["end"] >= 13.7, kw)

    print("save + validation", flush=True)
    clips = [{**sig[0], "title": "Première idée: ¿qué sigue?"}, {**ts[0], "title": "最初の三秒"}]
    saved = c.req(f"/api/project/{pid}", {"clips": clips, "name": "Bench résumé"})
    check("clips and name saved", len(saved["clips"]) == 2)
    check("out-of-range clip rejected", "inside" in c.req(f"/api/project/{pid}", {"clips": [{"start": 0, "end": 99}]}, code=400)["error"])
    check("multi-line title rejected", "single line" in c.req(f"/api/project/{pid}", {"clips": [{"start": 1, "end": 2, "title": "a\nb"}]}, code=400)["error"])
    check("bad setting rejected", "aspects" in c.req(f"/api/project/{pid}", {"settings": {"aspects": ["3:2"]}}, code=400)["error"])
    check("bad JSON rejected", c.req(f"/api/project/{pid}", b"{nope", headers={"Content-Type": "application/json"}, code=400, method="POST"))

    print("render: 9:16 + 1:1, captions burned + sidecar, editorial, loudness", flush=True)
    settings = {"aspects": ["9:16", "1:1"], "quality": 1080, "fit": "crop", "preset": "editorial", "caption_mode": "both",
                "caption_style": "box", "caption_position": "lower", "audio": "normalize"}
    c.req(f"/api/project/{pid}", {"settings": settings})
    queued = c.req(f"/api/project/{pid}/render", {})["jobs"]
    check("2 clips × 2 formats queued", len(queued) == 4)
    jobs = [j for j in c.wait_jobs(pid, 600) if j["kind"] == "render"]
    check("all renders done", all(j["status"] == "done" for j in jobs), [j.get("error") for j in jobs])
    doc = c.req(f"/api/project/{pid}")
    outs = doc["outputs"]
    check("4 outputs recorded", len(outs) == 4)
    for o in outs:
        f = ws / "outputs" / f"{o['id']}.mp4"
        p = probe(f)
        v = next(s for s in p["streams"] if s["codec_type"] == "video")
        want = (1080, 1920) if o["aspect"] == "9:16" else (1080, 1080)
        clip = next(x for x in doc["clips"] if x["id"] == o["clip_id"])
        check(f"output {o['aspect']} is {want[0]}x{want[1]} H.264 with AAC",
              (v["width"], v["height"]) == want and v["codec_name"] == "h264" and any(s["codec_type"] == "audio" for s in p["streams"]))
        check(f"output {o['aspect']} duration matches the clip",
              abs(float(p["format"]["duration"]) - (clip["end"] - clip["start"])) < .2)
        check(f"sidecar SRT written for {o['aspect']}", o["srt"] and (ws / "outputs" / f"{o['id']}.srt").read_text("utf-8").startswith("1\n"))
    resp, body = c.req(outs[0]["url"] + "?download&name=" + urllib.parse.quote(outs[0]["filename"]), raw=True)
    cd = resp.headers["Content-Disposition"]
    check("download has a friendly Unicode filename", "Bench" in cd and "filename*=UTF-8''" in cd and "%C3%A9" in cd, cd)
    resp, body = c.req(outs[0]["url"], raw=True, headers={"Range": "bytes=-500"}, code=206)
    check("output supports suffix range requests", len(body) == 500)
    status, _, _ = c.raw("GET", outs[0]["url"], {"Host": f"127.0.0.1:{c.port}", "Range": "bytes=999999999-"})
    check("unsatisfiable range returns 416", status == 416)

    print("exports", flush=True)
    csv_text = c.req(f"/api/project/{pid}/report.csv").decode("utf-8-sig")
    check("CSV report lists every file", csv_text.count(".mp4") == 4 and "Première" in csv_text)
    rep = c.req(f"/api/project/{pid}/report.json")
    check("JSON report lists exports and clips", len(rep["exports"]) == 4 and len(rep["clips"]) == 2)
    check("JSON report carries each clip's number and spoken words",
          [c["clip"] for c in rep["clips"]] == [1, 2] and all(isinstance(c["transcript"], str) for c in rep["clips"])
          and any(c["transcript"] for c in rep["clips"]), rep["clips"])
    z = zipfile.ZipFile(io.BytesIO(c.req(f"/api/project/{pid}/export.zip")))
    names = z.namelist()
    check("ZIP has 4 MP4s, 4 SRTs and both reports", sum(n.endswith(".mp4") for n in names) == 4 and
          sum(n.endswith(".srt") for n in names) == 4 and "report.csv" in names and "report.json" in names, names)
    check("ZIP passes integrity test", z.testzip() is None)

    print("copy skill", flush=True)
    skill = ROOT / "skill" / "reel-desk-copy" / "scripts"
    zpath = ws.parent / "export é.zip"
    zpath.write_bytes(c.req(f"/api/project/{pid}/export.zip"))
    # A legacy console encoding (as on Windows) must not break or garble the Unicode titles and transcripts.
    legacy = {**os.environ, "PYTHONIOENCODING": "cp1252"}
    py = lambda *a: subprocess.run([sys.executable, str(skill / a[0]), *map(str, a[1:])], capture_output=True, env=legacy,
                                   text=True, encoding="utf-8", stdin=subprocess.DEVNULL, timeout=60)
    r = py("brief.py", zpath)
    check("skill brief lists both clips with their words", r.returncode == 0 and "## Clip 1" in r.stdout and
          "## Clip 2" in r.stdout and "Transcript: " in r.stdout and "9:16 1080x1920" in r.stdout and "最初の三秒" in r.stdout, r.stdout + r.stderr)
    good = {"clips": [{"clip": n, "hook": f"Hook number {n}", "title": f"Title {n} — café", "caption": "Line one.\nLine two.",
                       "hashtags": ["#reels", "#café_talk"]} for n in (1, 2)]}
    bad = {"clips": [{"clip": 1, "hook": "x" * 61, "title": "t", "caption": "c", "hashtags": ["no hash"]},
                     {"clip": 9, "hook": "h", "title": "t", "caption": "c", "hashtags": ["#a"]}]}
    (ws.parent / "bad.json").write_text(json.dumps(bad), encoding="utf-8")
    (ws.parent / "good.json").write_text(json.dumps(good, ensure_ascii=False), encoding="utf-8")
    r = py("sheet.py", zpath, ws.parent / "bad.json", ws.parent / "sheet-bad")
    check("skill rejects over-long hooks, bad hashtags, unknown and missing clips",
          r.returncode == 1 and "60" in r.stdout and "hashtags must be" in r.stdout and "clip 9" in r.stdout
          and "clip 2: no copy written" in r.stdout and not (ws.parent / "sheet-bad").exists(), r.stdout + r.stderr)
    (ws.parent / "report.json").write_text(json.dumps(rep, ensure_ascii=False), encoding="utf-8")
    r = py("sheet.py", ws.parent / "report.json", ws.parent / "good.json", ws.parent / "sheet")
    rows = list(csv.DictReader(io.StringIO((ws.parent / "sheet" / "posting-sheet.csv").read_text("utf-8-sig"))))
    check("skill writes one posting row per exported file", r.returncode == 0 and len(rows) == 4 and
          all(x["file"].endswith(".mp4") and x["hashtags"] == "#reels #café_talk" for x in rows), r.stdout + r.stderr)
    check("skill Markdown sheet keeps Unicode", "Title 1 — café" in (ws.parent / "sheet" / "posting-sheet.md").read_text("utf-8"))

    print("brand kit", flush=True)
    check("non-PNG logo rejected", "PNG" in c.req("/api/brand/logo", b"GIF89a....", name="logo.png", code=400)["error"])
    check("bad accent rejected", "hex" in c.req("/api/brand", {"accent": "orange"}, code=400)["error"])
    b = c.req("/api/brand/logo", m["logo"].read_bytes(), name="logo.png")
    check("PNG logo stored", b["logo"])
    font = next((p for p in ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "C:/Windows/Fonts/arialbd.ttf",
                             "/System/Library/Fonts/Supplemental/Arial Bold.ttf") if Path(p).is_file()), None)
    if font:
        check("font stored", c.req("/api/brand/font", Path(font).read_bytes(), name=Path(font).name)["font"])
    check("fake font rejected", "font" in c.req("/api/brand/font", b"<html>", name="x.ttf", code=400)["error"])
    c.req("/api/brand", {"name": "Studio Ñ", "accent": "#22aaee", "logo_corner": "top-left"})

    print("portrait silent source: 4:5 + 16:9, blur fill, 720p, brand, upper captions", flush=True)
    doc2 = c.upload(m["portrait"])
    pid2 = doc2["id"]
    c.wait_jobs(pid2)
    c.req(f"/api/project/{pid2}/transcript", b"1\n00:00:00,300 --> 00:00:02,500\nSilent but captioned \xc3\xa9\n", name="s.srt")
    c.req(f"/api/project/{pid2}", {"clips": [{"start": 0.2, "end": 2.6, "title": "A rather long title that should wrap onto two lines neatly"}],
                                   "settings": {"aspects": ["4:5", "16:9"], "quality": 720, "fit": "blur", "preset": "noir",
                                                "caption_mode": "burn", "caption_position": "upper", "caption_style": "minimal",
                                                "use_brand": True}})
    c.req(f"/api/project/{pid2}/render", {})
    jobs = [j for j in c.wait_jobs(pid2, 300) if j["kind"] == "render"]
    check("portrait renders done", all(j["status"] == "done" for j in jobs), [j.get("error") for j in jobs])
    outs2 = c.req(f"/api/project/{pid2}")["outputs"]
    sizes = sorted((o["width"], o["height"]) for o in outs2)
    check("720p 4:5 and 16:9 sizes", sizes == [(720, 900), (1280, 720)], sizes)
    check("silent source renders without an audio track", all(not o["has_audio"] for o in outs2))

    print("rotated phone video (mono)", flush=True)
    doc3 = c.upload(m["rotated"])
    meta3 = doc3["source"]["meta"]
    check("rotation metadata honoured (portrait size)", (meta3["width"], meta3["height"]) == (360, 640) and meta3["rotated"], meta3)
    check("mono audio detected", meta3["audio_channels"] == 1)
    pid3 = doc3["id"]
    c.wait_jobs(pid3)
    c.req(f"/api/project/{pid3}", {"clips": [{"start": 0, "end": 3}]})
    c.req(f"/api/project/{pid3}/render", {})
    jobs = [j for j in c.wait_jobs(pid3, 300) if j["kind"] == "render"]
    o3 = c.req(f"/api/project/{pid3}")["outputs"]
    check("full-length clip from a rotated mono source renders", jobs[0]["status"] == "done" and o3[0]["has_audio"]
          and abs(o3[0]["duration"] - 3) < .2, [j.get("error") for j in jobs])

    print("range boundaries, cancel, deletion", flush=True)
    c.req(f"/api/project/{pid3}", {"clips": [{"start": 2.99, "end": 3.0}]})
    check("clip shorter than the minimum rejected before queueing", "seconds long" in c.req(f"/api/project/{pid3}/render", {}, code=400)["error"])
    c.req(f"/api/project/{pid3}", {"clips": [{"start": 1, "end": 2}], "settings": {"caption_mode": "burn"}})
    check("captions without a transcript rejected", "transcript" in c.req(f"/api/project/{pid3}/render", {}, code=400)["error"])
    c.req(f"/api/project/{pid}", {"settings": {**settings, "aspects": ["9:16", "1:1", "4:5", "16:9"]}})
    queued = c.req(f"/api/project/{pid}/render", {})["jobs"]
    for j in queued:
        c.req(f"/api/jobs/{j['id']}/cancel", {})
    jobs = {j["id"]: j for j in c.wait_jobs(pid, 120)}
    check("queued and running renders can be cancelled", all(jobs[j["id"]]["status"] == "cancelled" for j in queued),
          [jobs[j["id"]]["status"] for j in queued])
    check("cancelled renders leave no output", len(c.req(f"/api/project/{pid}")["outputs"]) == 4)
    leftovers = [p.name for p in (ws / "outputs").iterdir() if p.suffix == ".mp4"]
    check("no partial files left in outputs", len(leftovers) == 4 + 2 + 1, leftovers)
    check("deleting another project's export refused", "not part" in c.req(f"/api/project/{pid2}/delete-output", {"output_id": outs[0]["id"]}, code=400)["error"])
    c.req(f"/api/project/{pid}/delete-output", {"output_id": outs[0]["id"]})
    check("export deleted with its files", not (ws / "outputs" / f"{outs[0]['id']}.mp4").exists() and
          len(c.req(f"/api/project/{pid}")["outputs"]) == 3)
    c.req(f"/api/project/{pid3}/delete", {})
    check("project deleted", all(p["id"] != pid3 for p in c.req("/api/state")["projects"]))
    check("no temporary folders left", not [p for p in ws.iterdir() if p.name.startswith("reeldesk-")])


def main():
    with tempfile.TemporaryDirectory(prefix="reeldesk QA é ") as tmp:
        d = Path(tmp)
        app = d / "app dir"
        app.mkdir()
        for name in APP_FILES:
            shutil.copy(ROOT / name, app / name)
        shutil.copytree(ROOT / "web", app / "web")
        print("generating media…", flush=True)
        media = make_media(d)
        ws = d / "work space"
        launch = [sys.executable, "app.py"] if os.name == "nt" else ["sh", "Start-Reel-Desk.sh"]
        launch += ["--no-browser", "--workspace", str(ws)]
        with subprocess.Popen(launch, cwd=app, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                              encoding="utf-8") as proc:
            try:
                line = proc.stdout.readline()
                base = line.split()[-1].rstrip("/")
                if not base.startswith("http://127.0.0.1:"):
                    raise AssertionError("unexpected start line: " + line + proc.stderr.read())
                client = Client(base)
                run_tests(client, media, ws)
                client.req("/api/quit", {})
                proc.wait(15)
                check("Quit stops the app", proc.returncode == 0)
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(10)
        print(f"\nAll {len(PASSED)} checks passed.")


if __name__ == "__main__":
    main()

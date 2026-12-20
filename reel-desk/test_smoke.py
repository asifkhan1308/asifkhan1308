"""Reproducible integration check against an isolated workspace."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent

def run(*command):
    return subprocess.check_output(command, stderr=subprocess.STDOUT)

def main():
    with tempfile.TemporaryDirectory(prefix="reeldesk-QA-") as path:
        directory = Path(path)
        for name in ("app.py","engine.py","Start-Reel-Desk.sh"):
            shutil.copy(ROOT/name,directory/name)
        shutil.copytree(ROOT/"web",directory/"web")
        source = directory/"wide résumé source.mp4"
        portrait = directory/"portrait silent.mp4"
        run("ffmpeg","-v","error","-f","lavfi","-i","testsrc2=size=640x360:rate=30","-f","lavfi","-i","sine=frequency=880:sample_rate=48000","-t","4","-threads","2","-c:v","libx264","-c:a","aac",str(source))
        run("ffmpeg","-v","error","-f","lavfi","-i","testsrc2=size=360x640:rate=30","-t","0.5","-threads","2","-c:v","libx264",str(portrait))
        rotated = directory/"phone rotated.mp4"
        run("ffmpeg","-v","error","-f","lavfi","-i","testsrc2=size=640x360:rate=30","-f","lavfi","-i","sine=frequency=330:sample_rate=44100","-ac","1","-t","3","-threads","2","-c:v","libx264","-c:a","aac",str(directory/"land.mp4"))
        run("ffmpeg","-v","error","-display_rotation","90","-i",str(directory/"land.mp4"),"-c","copy",str(rotated))
        tiny = directory/"tiny.mp4"
        run("ffmpeg","-v","error","-f","lavfi","-i","testsrc2=size=64x64:rate=30","-frames:v","1","-c:v","libx264",str(tiny))
        digest = hashlib.sha256(source.read_bytes()).digest()
        # POSIX exercises the shell launcher; Windows runs the same interpreter (the .bat only adds `pause`).
        launch = [sys.executable,"app.py","--no-browser"] if os.name == "nt" else ["sh","Start-Reel-Desk.sh","--no-browser"]
        with subprocess.Popen(launch,cwd=directory,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True) as p:
            try:
                base = p.stdout.readline().split()[-1].rstrip("/")
                def req(route, payload=None, name=None, headers=None, code=200):
                    h = headers or {}
                    if name is not None:
                        h["X-Filename"]=urllib.parse.quote(name)
                    elif payload is not None:
                        h["Content-Type"]="application/json"
                        payload=json.dumps(payload).encode()
                    try:
                        resp=urllib.request.urlopen(urllib.request.Request(base+route,data=payload,headers=h),timeout=90)
                    except urllib.error.HTTPError as e:
                        if e.code == code:
                            return e.read()
                        raise AssertionError(f"{route}: {e.code}, {e.read()}") from e
                    with resp:
                        assert resp.status == code,(route,resp.status,code)
                        data = resp.read()
                        return json.loads(data) if resp.headers.get_content_type()=="application/json" else data
                assert b"Reel Desk" in req("/")
                health=req("/api/health")
                assert health["ok"] and health["drawtext"] and health["subtitles"], health
                assert b"at least" in req("/api/source",tiny.read_bytes(),name="tiny.mp4",code=400)
                assert b"UTF-8" in req("/api/srt","1\n00:00:00,000 --> 00:00:01,000\nCafé\n".encode("cp1252"),name="latin1.srt",code=400)
                assert b"error" in req("/api/render",{"start":0},code=400)
                rv=req("/api/source",rotated.read_bytes(),name=rotated.name)
                assert (rv["width"],rv["height"],rv["rotated"],rv["audio_channels"])==(360,640,True,1), rv
                mono=req("/api/render",{"source_id":rv["id"],"start":1,"end":2.5,"fit":"blur","preset":"clean","title":"Ünïcödé — 日本 long title that must wrap across several lines cleanly"})
                assert (mono["width"],mono["height"],mono["has_audio"])==(720,1280,True)
                req("/api/source",b"not video",name="broken.mp4",code=400)
                req("/api/suggest",{"duration":4,"target":1,"count":3},headers={"Origin":"https://foreign.invalid"},code=403)
                src=req("/api/source",source.read_bytes(),name=source.name)
                assert (src["width"],src["height"],src["has_audio"])==(640,360,True)
                assert len(req(src["preview_url"],headers={"Range":"bytes=0-127"},code=206))==128
                clips=req("/api/suggest",{"duration":src["duration"],"target":1.5,"count":3})["clips"]
                assert len(clips) == 3 and clips[-1]["end"] == src["duration"]
                sub=req("/api/srt",b"1\n00:00:00,120 --> 00:00:01,000\nCaption fixture\n",name="captions.srt")
                outputs=[]
                for shot,fit,preset,srt in [(0,"blur","editorial",sub["id"]),(1,"crop","noir",sub["id"]),(2,"crop","clean",None)]:
                    c=clips[shot]
                    out=req("/api/render",{"source_id":src["id"],"start":c["start"],"end":c["end"],"fit":fit,"preset":preset,"title":"Test: 100% Asif’s","srt_id":srt})
                    assert (out["width"],out["height"],out["has_audio"],out["video_codec"])==(720,1280,True,"h264")
                    assert abs(out["duration"]-1.5) < .1
                    dest=directory/out["filename"]
                    dest.write_bytes(req(out["url"]+"?download=1"))
                    run("ffmpeg","-v","error","-i",str(dest),"-f","null","-")
                    outputs.append(dest)
                # Captions are clip-relative: the cue at 0.12-1.0 s must appear in every export that uses it,
                # including the one whose source in-point is not zero.
                def caption_band(f):
                    raw=run("ffmpeg","-v","error","-ss","0.6","-i",str(f),"-frames:v","1","-vf","crop=720:120:0:1100,format=gray,edgedetect","-f","rawvideo","-")
                    return sum(raw)/len(raw)
                late=caption_band(outputs[2])
                assert caption_band(outputs[1]) > late + 1, ("caption missing on non-zero in-point", caption_band(outputs[1]), late)
                sv=req("/api/source",portrait.read_bytes(),name=portrait.name)
                assert len(req("/api/suggest",{"duration":sv["duration"],"target":30,"count":5})["clips"])==1
                no_audio=req("/api/render",{"source_id":sv["id"],"start":0,"end":sv["duration"],"fit":"crop","preset":"clean","title":""})
                assert no_audio["has_audio"] is False
                req("/api/render",{"source_id":sv["id"],"start":1,"end":2,"fit":"crop","preset":"clean","title":""},code=400)
                assert hashlib.sha256(source.read_bytes()).digest()==digest
                if demo:=os.environ.get("REEL_DESK_DEMO"):
                    shutil.copy(outputs[0],demo)
                print("PASS: launcher, health, imports (Unicode, portrait, rotated/mono, too-short, corrupt), non-UTF-8 SRT, wrapped non-ASCII title, range preview, suggestions, three audio renders, clip-relative SRT/title, silent export, decode, invalid range, Origin denial, original digest.")
            finally:
                p.terminate()
                p.wait(timeout=5)

if __name__=="__main__":
    main()

"""Generate the sample project: a 1280x720 video with scene cuts, a music intro/outro, a silent gap and
spoken sentences separated by pauses, plus an exactly timed SRT transcript.

Speech uses eSpeak NG when it is installed; otherwise a synthetic voice-like signal (noise shaped at
syllable rate) stands in, so tests behave the same on every platform. No third-party media is used.

Usage: python make_sample.py [output.mp4]   (writes output.srt next to it)
"""
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

SENTENCES = [
    "Most editors lose hours hunting for the best moments in a long recording.",
    "Reel Desk measures the audio and the picture, then suggests ranges with a reason for each one.",
    "You stay in control.",
    "Drag the edges on the timeline, frame the shot, and decide what to keep.",
    "Here is the part people remember.",
    "Short clips work when they start on a clean sentence and end on a pause.",
    "Every export is checked before it is marked as done.",
    "And nothing ever leaves your computer.",
]
RATE = 22050


def ff(*args, cwd=None):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True, cwd=cwd)


def wav_seconds(path):
    with wave.open(str(path)) as w:
        return w.getnframes() / w.getframerate()


def stamp(t):
    ms = int(round(t * 1000))
    return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"


def main(out):
    out = Path(out).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    espeak = shutil.which("espeak-ng") or shutil.which("espeak")
    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        parts, cues, now = [], [], 0.0

        def add(name, seconds=None):
            nonlocal now
            parts.append(name)
            now += seconds if seconds is not None else wav_seconds(t / name)

        # 4 s music intro (steady chord), then speech, a 3 s silent gap after sentence 4, and a 3 s outro.
        ff("-f", "lavfi", "-i", f"sine=f=220:r={RATE}", "-f", "lavfi", "-i", f"sine=f=277:r={RATE}", "-f", "lavfi", "-i", f"sine=f=330:r={RATE}",
           "-filter_complex", "amix=3,volume=0.5,afade=t=in:d=0.5,afade=t=out:st=3.4:d=0.6", "-t", "4", "-ac", "1", "-ar", str(RATE), "music_in.wav", cwd=t)
        ff("-f", "lavfi", "-i", f"anullsrc=r={RATE}:cl=mono", "-t", "0.6", "pause.wav", cwd=t)
        ff("-f", "lavfi", "-i", f"anullsrc=r={RATE}:cl=mono", "-t", "3", "gap.wav", cwd=t)
        add("music_in.wav")
        for i, text in enumerate(SENTENCES):
            name = f"s{i}.wav"
            if espeak:
                subprocess.run([espeak, "-s", "150", "-w", str(t / "raw.wav"), text], check=True)
                ff("-i", "raw.wav", "-ac", "1", "-ar", str(RATE), name, cwd=t)
            else:
                secs = max(1.0, len(text) * 0.065)
                ff("-f", "lavfi", "-i", f"anoisesrc=c=pink:r={RATE}:a=0.35", "-af", "bandpass=f=900:w=1400,tremolo=f=4.5:d=0.95,volume=1.6",
                   "-t", f"{secs:.2f}", "-ac", "1", name, cwd=t)
            start = now
            add(name)
            cues.append((start, now, text))
            add("pause.wav")
            if i == 3:
                add("gap.wav")
        ff("-f", "lavfi", "-i", f"sine=f=196:r={RATE}", "-f", "lavfi", "-i", f"sine=f=247:r={RATE}",
           "-filter_complex", "amix=2,volume=0.5,afade=t=out:st=2.2:d=0.8", "-t", "3", "-ac", "1", "-ar", str(RATE), "music_out.wav", cwd=t)
        add("music_out.wav")
        (t / "list.txt").write_text("".join(f"file '{p}'\n" for p in parts))
        ff("-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "audio.wav", cwd=t)
        total = now

        # Picture: a new "slide" roughly every 6.5 seconds (animated gradient + chapter title), like a recorded talk.
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import engine  # for a system font that is known to exist
        font = engine.system_font()
        chapters = [("Reel Desk", "sample recording"), ("01", "Measure"), ("02", "Suggest"), ("03", "Refine"),
                    ("04", "Frame"), ("05", "Caption"), ("06", "Export")]
        colors = [("0x1d2b53", "0xff7a3d"), ("0x0b3d2e", "0x3fb68b"), ("0x2a1b3d", "0xd83f87"), ("0x102a43", "0x4098d7"),
                  ("0x3d2b1f", "0xf0b429"), ("0x1f1f2e", "0x8e7cc3"), ("0x14213d", "0xfca311")]
        seg = total / len(chapters)
        for i, ((big, small), (c0, c1)) in enumerate(zip(chapters, colors)):
            (t / f"big{i}.txt").write_text(big, encoding="utf-8")
            (t / f"small{i}.txt").write_text(small, encoding="utf-8")
            text = ""
            if font:
                f = str(font).replace("\\", "/").replace(":", "\\:")
                text = (f",drawtext=fontfile='{f}':textfile=big{i}.txt:expansion=none:fontsize=150:fontcolor=white:x=(w-tw)/2:y=h/2-th"
                        f",drawtext=fontfile='{f}':textfile=small{i}.txt:expansion=none:fontsize=54:fontcolor=white@0.85:x=(w-tw)/2:y=h/2+40")
            ff("-f", "lavfi", "-i", f"gradients=s=1280x720:r=30:c0={c0}:c1={c1}:speed=0.015:seed={i + 3}", "-t", f"{seg:.3f}",
               "-vf", "format=yuv420p" + text, "-c:v", "libx264", "-preset", "veryfast", f"v{i}.mp4", cwd=t)
        (t / "vlist.txt").write_text("".join(f"file 'v{i}.mp4'\n" for i in range(len(chapters))))
        ff("-f", "concat", "-safe", "0", "-i", "vlist.txt", "-c", "copy", "video.mp4", cwd=t)
        ff("-i", "video.mp4", "-i", "audio.wav", "-t", f"{total:.3f}", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
           "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart", str(out), cwd=t)
    srt = out.with_suffix(".srt")
    srt.write_text("".join(f"{n}\n{stamp(a)} --> {stamp(b)}\n{text}\n\n" for n, (a, b, text) in enumerate(cues, 1)), encoding="utf-8")
    print(out)
    print(srt)
    return out, srt


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parent / "samples" / "Reel-Desk-Sample.mp4")

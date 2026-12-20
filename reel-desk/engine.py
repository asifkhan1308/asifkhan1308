"""Reel Desk engine: FFprobe metadata, dependency checks and deterministic FFmpeg renders.

Every external process is started with an argument list (never a shell), a time limit and,
for long work, a cancel event. User text never becomes part of a filter argument: titles and
captions are written to files that FFmpeg reads.
"""
import json
import math
import os
import re
import shutil
import struct
import subprocess
import tempfile
import threading
import time
from pathlib import Path

import captions as cap

MIN_CLIP = 0.08
MAX_CLIP = 180
FORMATS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi"
ASPECTS = {"9:16": (9, 16), "1:1": (1, 1), "4:5": (4, 5), "16:9": (16, 9)}
QUALITIES = (720, 1080)
PRESETS = ("clean", "editorial", "noir")
CAPTION_MODES = ("off", "burn", "sidecar", "both")
CAPTION_STYLES = ("box", "outline", "minimal")
POSITIONS = ("lower", "middle", "upper")
CORNERS = ("top-right", "top-left", "bottom-right", "bottom-left")


class Cancelled(Exception):
    """The user cancelled the job."""


def _exe(name):
    exe = shutil.which(os.environ.get(name.upper(), name))
    if not exe:
        raise RuntimeError(f"{name} was not found. Install FFmpeg (see README) or set {name.upper()} to its full path.")
    return str(Path(exe).resolve())


def _run(name, args, *, cwd=None, timeout=120):
    try:
        p = subprocess.run([_exe(name), *args], cwd=cwd, capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=timeout)
    except (subprocess.TimeoutExpired, OSError) as exc:
        raise RuntimeError(f"{name} could not finish: {exc}") from exc
    if p.returncode:
        raise RuntimeError(f"{name} failed: {p.stderr.strip()[-850:]}")
    return p.stdout


def run_ffmpeg(args, *, cwd, total, on_progress=None, cancel=None, timeout=3600):
    """Run ffmpeg with machine-readable progress, a watchdog for cancel/timeout, and bounded stderr."""
    proc = subprocess.Popen([_exe("ffmpeg"), "-nostdin", "-hide_banner", "-nostats", "-progress", "pipe:1", *args],
                            cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                            encoding="utf-8", errors="replace")
    errors, state = [], {"why": None}

    def drain():
        for line in proc.stderr:
            errors.append(line)
            del errors[:-60]

    def watchdog():
        deadline = time.monotonic() + timeout
        while proc.poll() is None:
            if cancel is not None and cancel.is_set():
                state["why"] = "cancel"
            elif time.monotonic() > deadline:
                state["why"] = "timeout"
            if state["why"]:
                proc.kill()
                return
            time.sleep(0.1)

    threads = [threading.Thread(target=drain, daemon=True), threading.Thread(target=watchdog, daemon=True)]
    for t in threads:
        t.start()
    for line in proc.stdout:
        key, _, value = line.strip().partition("=")
        if key == "out_time_us" and on_progress and total > 0:
            try:
                on_progress(min(1.0, max(0.0, int(value) / 1e6 / total)))
            except ValueError:
                pass
    proc.wait()
    threads[0].join(timeout=5)
    if state["why"] == "cancel":
        raise Cancelled()
    if state["why"] == "timeout":
        raise RuntimeError(f"FFmpeg did not finish within {timeout // 60} minutes.")
    if proc.returncode:
        raise RuntimeError("ffmpeg failed: " + "".join(errors).strip()[-850:])


def probe(path):
    path = Path(path).resolve()
    if not path.is_file():
        raise ValueError("Video file not found.")
    try:
        raw = _run("ffprobe", ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", FORMATS,
                               "-show_streams", "-show_format", "-of", "json", str(path)], timeout=60)
    except RuntimeError as exc:
        if "was not found" in str(exc):
            raise
        raise ValueError("This file could not be read as video. It may be corrupt, incomplete, or an unsupported format. "
                         "Try re-exporting it as MP4 (H.264/AAC).") from exc
    data = json.loads(raw)
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    if not video:
        raise ValueError("No video stream found. Reel Desk needs a file with picture, not audio only.")
    try:
        duration = float(video.get("duration") or data.get("format", {}).get("duration") or 0)
    except (TypeError, ValueError):
        duration = 0
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("Video has no readable duration. Re-export or remux it, then import again.")
    if duration < MIN_CLIP:
        raise ValueError(f"This video is only {duration:.2f} s long; Reel Desk needs at least {MIN_CLIP} s.")
    width, height = int(video["width"]), int(video["height"])
    rotations = [x.get("rotation", 0) for x in video.get("side_data_list", [])]
    rotations.append(video.get("tags", {}).get("rotate", 0))
    try:
        rotated = any(abs(int(float(r))) % 180 == 90 for r in rotations)
    except (TypeError, ValueError):
        rotated = False
    if rotated:
        width, height = height, width
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    try:
        num, den = (int(x) for x in str(video.get("avg_frame_rate", "0/1")).split("/"))
        fps = round(num / den, 3) if den else None
    except ValueError:
        fps = None
    return {"duration": round(duration, 3), "width": width, "height": height, "fps": fps,
            "has_audio": audio is not None, "video_codec": video.get("codec_name"),
            "audio_codec": audio.get("codec_name") if audio else None,
            "audio_channels": audio.get("channels") if audio else None, "rotated": rotated}


def health():
    """Report which local dependencies are usable, without installing anything."""
    report = {"ffmpeg": False, "ffprobe": False, "libx264": False, "drawtext": False, "ass": False,
              "loudnorm": False, "version": None, "problems": []}
    for name in ("ffmpeg", "ffprobe"):
        try:
            out = _run(name, ["-hide_banner", "-version"], timeout=15)
            report[name] = True
            if name == "ffmpeg":
                report["version"] = out.split("\n", 1)[0][:120]
        except RuntimeError:
            report["problems"].append(f"{name} was not found. Install a full FFmpeg build and put {name} on PATH, or set {name.upper()}.")
    if report["ffmpeg"]:
        try:
            encoders = _run("ffmpeg", ["-hide_banner", "-encoders"], timeout=15)
            filters = _run("ffmpeg", ["-hide_banner", "-filters"], timeout=15)
            report["libx264"] = " libx264 " in encoders
            report["drawtext"] = " drawtext " in filters
            report["ass"] = " ass " in filters
            report["loudnorm"] = " loudnorm " in filters
        except RuntimeError:
            pass
        if not report["libx264"]:
            report["problems"].append("This FFmpeg build has no libx264 encoder, so it cannot export H.264. Use a full (GPL) FFmpeg build.")
        if not report["drawtext"]:
            report["problems"].append("This FFmpeg build has no drawtext filter; titles will fail.")
        if not report["ass"]:
            report["problems"].append("This FFmpeg build has no libass (ass) filter; burned-in captions will fail.")
    report["ok"] = report["ffmpeg"] and report["ffprobe"] and report["libx264"]
    return report


# ---------- fonts ----------

def font_family(path):
    """Family name from a TTF/OTF/TTC 'name' table, or None."""
    try:
        data = Path(path).read_bytes()[:8 * 1024 * 1024]
        off = struct.unpack(">I", data[12:16])[0] if data[:4] == b"ttcf" else 0
        count = struct.unpack(">H", data[off + 4:off + 6])[0]
        for i in range(count):
            rec = off + 12 + 16 * i
            if data[rec:rec + 4] == b"name":
                toff = struct.unpack(">I", data[rec + 8:rec + 12])[0]
                break
        else:
            return None
        _, n, soff = struct.unpack(">HHH", data[toff:toff + 6])
        found = {}
        for i in range(n):
            pid, _, lid, nid, length, o = struct.unpack(">HHHHHH", data[toff + 6 + 12 * i:toff + 18 + 12 * i])
            if nid not in (1, 16):
                continue
            raw = data[toff + soff + o:toff + soff + o + length]
            name = raw.decode("utf-16-be", "ignore") if pid in (0, 3) else raw.decode("latin-1")
            rank = (nid == 16) * 2 + (lid in (0, 0x409))
            if name.strip() and rank >= found.get("rank", -1):
                found = {"rank": rank, "name": name.strip()}
        return found.get("name")
    except (OSError, struct.error, IndexError):
        return None


def _fontconfig_font(chars):
    """Ask fontconfig (Linux, some macOS setups) for an installed font that covers every character."""
    fc = shutil.which("fc-list")
    if not fc or not chars:
        return None
    query = ":charset=" + " ".join(f"{c:x}" for c in sorted(chars)[:40])
    try:
        out = subprocess.run([fc, query, "--format=%{file}\n"], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    files = [Path(f) for f in out.splitlines() if f.lower().endswith((".ttf", ".otf", ".ttc")) and "unifont" not in f.lower()]
    files.sort(key=lambda f: (not re.search(r"bold|bd\.|gothic|sans|\bW[6-9]\b", f.name, re.I), str(f)))
    return next((f for f in files if f.is_file()), None)


def system_font(text=""):
    win = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    candidates = [win / "arialbd.ttf", win / "arial.ttf", Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
                  Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
                  Path("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"),
                  Path("/System/Library/Fonts/Supplemental/Arial Bold.ttf"), Path("/System/Library/Fonts/Supplemental/Arial.ttf")]
    wide = {ord(c) for c in text if ord(c) > 0x2FFF}
    if wide:  # CJK and similar scripts need a wider font
        cjk = [win / "msyhbd.ttc", win / "msyh.ttc", win / "YuGothB.ttc", win / "meiryob.ttc", win / "malgunbd.ttf",
               Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"),
               Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
               Path("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"), Path("/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf"),
               Path("/System/Library/Fonts/Hiragino Sans GB.ttc"), Path("/System/Library/Fonts/AppleSDGothicNeo.ttc")]
        if any(0xAC00 <= c <= 0xD7AF or 0x1100 <= c <= 0x11FF for c in wide):  # Hangul: Korean fonts first
            cjk[:0] = [win / "malgunbd.ttf", win / "malgun.ttf", Path("/System/Library/Fonts/AppleSDGothicNeo.ttc")]
        found = _fontconfig_font(wide)
        candidates[:0] = ([found] if found else []) + cjk
    return next((p for p in candidates if p.is_file()), None)


def title_lines(title, width=24, limit=3):
    words, lines = title.split(), [""]
    for word in words:
        while len(word) > width:
            if lines[-1]:
                lines.append("")
            lines[-1], word = word[:width], word[width:]
            lines.append("")
        candidate = (lines[-1] + " " + word).strip()
        if len(candidate) <= width:
            lines[-1] = candidate
        else:
            lines.append(word)
    lines = [ln for ln in lines if ln]
    if len(lines) > limit:
        lines = lines[:limit]
        lines[-1] = lines[-1][:width - 1].rstrip() + "…"
    return lines


# ---------- render ----------

def output_size(aspect, quality):
    a, b = ASPECTS[aspect]
    if a <= b:
        return quality, int(round(quality * b / a / 2) * 2)
    return int(round(quality * a / b / 2) * 2), quality


def validate_spec(spec, duration):
    """Normalise a render spec; raise ValueError with a readable message."""
    if not isinstance(spec, dict):
        raise ValueError("Render settings must be an object.")
    try:
        start, end = float(spec["start"]), float(spec["end"])
    except (KeyError, TypeError, ValueError):
        raise ValueError("Each clip needs numeric in and out times.") from None
    if not (math.isfinite(start) and math.isfinite(end)) or not (0 <= start < end <= duration + .01):
        raise ValueError("Keep in and out inside the source, with out after in.")
    if not MIN_CLIP <= end - start <= MAX_CLIP:
        raise ValueError(f"Clips must be {MIN_CLIP}–{MAX_CLIP} seconds long.")
    out = {"start": start, "end": min(end, duration)}
    choices = {"aspect": (ASPECTS, "9:16"), "fit": (("crop", "blur"), "crop"), "preset": (PRESETS, "clean"),
               "caption_mode": (CAPTION_MODES, "off"), "caption_style": (CAPTION_STYLES, "box"),
               "caption_position": (POSITIONS, "lower"), "audio": (("original", "normalize"), "original"),
               "logo_corner": (CORNERS, "top-right")}
    for key, (allowed, default) in choices.items():
        value = spec.get(key, default)
        if value not in allowed:
            raise ValueError(f"Invalid {key.replace('_', ' ')}: {value!r}.")
        out[key] = value
    quality = spec.get("quality", 720)
    if quality not in QUALITIES:
        raise ValueError("Quality must be 720 or 1080.")
    out["quality"] = quality
    for key in ("focus_x", "focus_y"):
        v = spec.get(key, 0.5)
        if not isinstance(v, (int, float)) or not 0 <= v <= 1:
            raise ValueError("Framing focus must be between 0 and 1.")
        out[key] = float(v)
    size = spec.get("caption_size", 1.0)
    if not isinstance(size, (int, float)) or not 0.6 <= size <= 1.6:
        raise ValueError("Caption size must be between 60% and 160%.")
    out["caption_size"] = float(size)
    title = spec.get("title", "")
    if not isinstance(title, str) or len(title) > 100 or any(ord(c) < 32 for c in title):
        raise ValueError("Use one title line of up to 100 characters.")
    out["title"] = title.strip()
    return out


def render(source, destination, spec, *, cues=None, brand=None, on_progress=None, cancel=None, meta=None):
    """Render one clip. Returns verified output metadata plus the sidecar caption path, if any."""
    source, destination = Path(source).resolve(), Path(destination).resolve()
    meta = meta or probe(source)
    spec = validate_spec(spec, meta["duration"])
    brand = brand or {}
    if destination == source or destination.exists():
        raise ValueError("Choose a new output file; existing files are never overwritten.")
    if destination.suffix.lower() != ".mp4" or not destination.parent.is_dir():
        raise ValueError("Output needs an existing folder and an .mp4 filename.")
    start, end = spec["start"], spec["end"]
    length = end - start
    W, H = output_size(spec["aspect"], spec["quality"])
    clip_cues = cap.slice_cues(cues or [], start, end)
    burn = spec["caption_mode"] in ("burn", "both") and clip_cues
    sidecar = spec["caption_mode"] in ("sidecar", "both") and clip_cues
    accent = brand.get("accent", "ff631f")

    with tempfile.TemporaryDirectory(prefix="reeldesk-", dir=destination.parent) as tmp:
        temp = Path(tmp)
        (temp / "fonts").mkdir()
        brand_font = Path(brand["font"]) if brand.get("font") and Path(brand["font"]).is_file() else None
        text_sample = spec["title"] + " ".join(c["text"] for c in clip_cues)
        font = brand_font or system_font(text_sample)
        font_name = None
        if font:
            shutil.copyfile(font, temp / "fonts" / ("brand" + font.suffix.lower()))
            font_name = font_family(font)

        fx, fy = spec["focus_x"], spec["focus_y"]
        cover = f"scale={W}:{H}:force_original_aspect_ratio=increase:force_divisible_by=2,crop={W}:{H}:x=(iw-ow)*{fx:.4f}:y=(ih-oh)*{fy:.4f},setsar=1"
        if spec["fit"] == "crop":
            graph = f"[0:V:0]{cover}[base];"
        else:
            graph = (f"[0:V:0]split[bg][fg];[bg]{cover},gblur=sigma={W // 30},eq=brightness=-0.13[b];"
                     f"[fg]scale={W}:{H}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[f];"
                     "[b][f]overlay=(W-w)/2:(H-h)/2[base];")
        chain = []
        if spec["preset"] == "editorial":
            chain += ["eq=contrast=1.08:saturation=1.14",
                      f"drawbox=x={int(W * .047)}:y={int(H * .085)}:w={int(W * .1)}:h={max(4, H // 213)}:color=0x{accent}:t=fill"]
        elif spec["preset"] == "noir":
            chain.append("eq=saturation=0:contrast=1.16")
        graph += "[base]" + (",".join(chain) if chain else "null") + "[styled];"
        last = "styled"
        inputs = []
        logo = Path(brand["logo"]) if brand.get("logo") and Path(brand["logo"]).is_file() else None
        if logo:
            shutil.copyfile(logo, temp / "logo.png")
            inputs = ["-i", "logo.png"]
            lw, m = int(W * .16), int(min(W, H) * .045)
            x = {"top-right": f"W-w-{m}", "top-left": str(m), "bottom-right": f"W-w-{m}", "bottom-left": str(m)}[spec["logo_corner"]]
            y = str(m) if spec["logo_corner"].startswith("top") else f"H-h-{m}"
            graph += f"[1:v]scale={lw}:-2,format=rgba,colorchannelmixer=aa=0.92[lg];[{last}][lg]overlay={x}:{y}[logo];"
            last = "logo"
        chain, title_bottom = [], 0
        if spec["title"]:
            ff = f"fontfile=fonts/brand{font.suffix.lower()}:" if font else ""
            room = W * (.9 if not (logo and spec["logo_corner"].startswith("top")) else .9 - 2 * .2)
            lines = title_lines(spec["title"], width=24 if W <= H else 30)
            size = int(max(W * .03, min(W * .066 if W <= H else H * .07, room / max(len(ln) for ln in lines) / .66)))
            top = int(H * (.11 if W <= H else .08))
            for n, line in enumerate(lines):
                (temp / f"title{n}.txt").write_text(line, encoding="utf-8")
                chain.append(f"drawtext={ff}textfile=title{n}.txt:expansion=none:fontsize={size}:fontcolor=white:"
                             f"borderw={max(2, size // 14)}:bordercolor=black@0.8:x=(w-tw)/2:y={top + n * int(size * 1.22)}")
            title_bottom = top + len(lines) * int(size * 1.22)
        if burn:
            base = int(min(W, H) * .062 * spec["caption_size"])
            (temp / "captions.ass").write_text(cap.to_ass(clip_cues, width=W, height=H, font=font_name or "Arial", size=base,
                                                          style=spec["caption_style"], position=spec["caption_position"],
                                                          accent=accent, top_margin=title_bottom + base // 2 if title_bottom else None),
                                               encoding="utf-8")
            chain.append("ass=captions.ass:fontsdir=fonts")
        chain += ["fps=30", "format=yuv420p"]
        graph += f"[{last}]" + ",".join(chain) + "[out]"
        audio = []
        if meta["has_audio"]:
            fade = min(0.03, length / 4)
            af = [f"afade=t=in:d={fade:.3f}", f"afade=t=out:st={max(0, length - fade):.3f}:d={fade:.3f}"]
            if spec["audio"] == "normalize":
                af.insert(0, "loudnorm=I=-14:TP=-1.5:LRA=11")
            audio = ["-map", "0:a:0", "-af", ",".join(af) + ",aresample=48000", "-c:a", "aac", "-b:a", "160k", "-ar", "48000"]
        args = ["-v", "error", "-threads", "2", "-ss", f"{start:.6f}", "-protocol_whitelist", "file", "-format_whitelist",
                FORMATS + ",image2,png_pipe", "-i", str(source), *inputs, "-t", f"{length:.6f}", "-filter_complex_threads", "2",
                "-filter_complex", graph, "-map", "[out]", *audio, "-map_metadata", "-1", "-map_chapters", "-1",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "20" if spec["quality"] == 1080 else "21",
                "-profile:v", "high", "-movflags", "+faststart", "-n", "render.mp4"]
        run_ffmpeg(args, cwd=tmp, total=length, on_progress=(lambda p: on_progress(p * .92)) if on_progress else None,
                   cancel=cancel, timeout=max(600, int(length * 60)))
        final = probe(temp / "render.mp4")
        if (final["width"], final["height"], final["video_codec"]) != (W, H, "h264"):
            raise RuntimeError("Output format did not pass verification.")
        if abs(final["duration"] - length) > 0.15:
            raise RuntimeError(f"Output duration {final['duration']:.2f} s does not match the {length:.2f} s range.")
        if meta["has_audio"] and final["audio_codec"] != "aac":
            raise RuntimeError("The source has audio but the export does not.")
        if cancel is not None and cancel.is_set():
            raise Cancelled()
        # Full decode pass: a file that probes fine but cannot be decoded is not a success.
        run_ffmpeg(["-v", "error", "-xerror", "-i", "render.mp4", "-f", "null", "-"], cwd=tmp, total=length,
                   on_progress=(lambda p: on_progress(.92 + p * .08)) if on_progress else None, cancel=cancel,
                   timeout=max(300, int(length * 20)))
        with destination.open("xb") as out, (temp / "render.mp4").open("rb") as inp:
            shutil.copyfileobj(inp, out)
        side = None
        if sidecar:
            side = destination.with_suffix(".srt")
            with side.open("x", encoding="utf-8", newline="\n") as f:
                f.write(cap.to_srt(clip_cues))
        final.update(width=W, height=H, aspect=spec["aspect"], captions=len(clip_cues) if (burn or sidecar) else 0)
        return {**final, "sidecar": str(side) if side else None}

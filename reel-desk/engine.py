"""Reel Desk: local FFprobe metadata and deterministic FFmpeg renders."""
import json
import math
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

MIN_CLIP = 0.08


def _run(name, args, *, cwd=None, timeout=120):
    exe = shutil.which(os.environ.get(name.upper(), name))
    if not exe:
        raise RuntimeError(f"{name} was not found. Install FFmpeg or set {name.upper()} to its executable.")
    try:
        p = subprocess.run([str(Path(exe).resolve()), *args], cwd=cwd,
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=timeout)
    except (subprocess.TimeoutExpired, OSError) as exc:
        raise RuntimeError(f"{name} could not finish: {exc}") from exc
    if p.returncode:
        raise RuntimeError(f"{name} failed: {p.stderr.strip()[-850:]}")
    return p.stdout


def probe(path):
    path = Path(path).resolve()
    if not path.is_file():
        raise ValueError("Video file not found.")
    try:
        raw = _run("ffprobe", ["-v","error","-protocol_whitelist","file","-format_whitelist","mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi","-show_streams","-show_format","-of","json",str(path)], timeout=30)
    except RuntimeError as exc:
        if "was not found" in str(exc):
            raise
        raise ValueError("This file could not be read as video. It may be corrupt, incomplete, or an unsupported format. "
                         "Try re-exporting it as MP4 (H.264/AAC).") from exc
    data = json.loads(raw)
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    if not video:
        raise ValueError("No video stream found.")
    try:
        duration = float(video.get("duration", data.get("format", {}).get("duration", 0)))
    except (TypeError, ValueError):
        duration = 0
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("Video has no readable duration.")
    if duration < MIN_CLIP:
        raise ValueError(f"This video is only {duration:.2f} s long; Reel Desk needs at least {MIN_CLIP} s.")
    width, height = int(video["width"]), int(video["height"])
    rotations = [x.get("rotation", 0) for x in video.get("side_data_list", [])]
    rotations.append(video.get("tags", {}).get("rotate", 0))  # older muxers/ffprobe builds
    try:
        rotated = any(abs(int(float(r))) % 180 == 90 for r in rotations)
    except (TypeError, ValueError):
        rotated = False
    if rotated:
        width, height = height, width
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    return {"duration": duration, "width": width, "height": height,
            "has_audio": audio is not None,
            "video_codec": video.get("codec_name"),
            "audio_codec": audio.get("codec_name") if audio else None,
            "audio_channels": audio.get("channels") if audio else None,
            "rotated": rotated}


def health():
    """Report which local dependencies are usable, without installing anything."""
    report = {"ffmpeg": False, "ffprobe": False, "libx264": False, "drawtext": False, "subtitles": False, "problems": []}
    for name in ("ffmpeg", "ffprobe"):
        try:
            _run(name, ["-hide_banner", "-version"], timeout=15)
            report[name] = True
        except RuntimeError:
            report["problems"].append(f"{name} was not found. Install a full FFmpeg build and put {name} on PATH, or set {name.upper()}.")
    if report["ffmpeg"]:
        try:
            encoders = _run("ffmpeg", ["-hide_banner", "-encoders"], timeout=15)
            filters = _run("ffmpeg", ["-hide_banner", "-filters"], timeout=15)
            report["libx264"] = " libx264 " in encoders
            report["drawtext"] = " drawtext " in filters
            report["subtitles"] = " subtitles " in filters
        except RuntimeError:
            pass
        if not report["libx264"]:
            report["problems"].append("This FFmpeg build has no libx264 encoder, so it cannot export H.264. Use a full (GPL) FFmpeg build.")
        if not report["drawtext"]:
            report["problems"].append("This FFmpeg build has no drawtext filter; titles will fail.")
        if not report["subtitles"]:
            report["problems"].append("This FFmpeg build has no subtitles (libass) filter; SRT captions will fail.")
    report["ok"] = report["ffmpeg"] and report["ffprobe"] and report["libx264"]
    return report


def _title_lines(title, width=26, limit=3):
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
    lines = [l for l in lines if l]
    if len(lines) > limit:
        lines = lines[:limit]
        lines[-1] = lines[-1][:width - 1].rstrip() + "…"
    return lines


def suggest(duration, target, count):
    if not all(math.isfinite(x) and x > 0 for x in (duration, target)) or type(count) is not int or not 1 <= count <= 12:
        raise ValueError("Use positive durations and 1–12 candidates.")
    target = min(target, duration, 120)
    span = duration - target
    if span < .01:
        return [{"start": 0, "end": duration, "reason": "Full source; shorter than the target length."}]
    return [{"start": round(s, 3), "end": min(duration, round(s + target, 3)),
             "reason": "Evenly spaced source range; no editorial or speech scoring."}
            for s in (span * i / max(1, count - 1) for i in range(count))]


def render(source, destination, start, end, fit, preset, title, srt=None):
    source, destination = Path(source).resolve(), Path(destination).resolve()
    meta = probe(source)
    if destination == source or destination.exists():
        raise ValueError("Choose a new output file; existing files are never overwritten.")
    if destination.suffix.lower() != ".mp4" or not destination.parent.is_dir():
        raise ValueError("Output needs an existing folder and an .mp4 filename.")
    if not all(math.isfinite(x) for x in (start, end)) or not (0 <= start < end <= meta["duration"] + .01) or not MIN_CLIP <= end - start <= 120:
        raise ValueError("Select a valid source range between 0.08 and 120 seconds.")
    if fit not in {"crop", "blur"} or preset not in {"clean", "editorial", "noir"}:
        raise ValueError("Invalid framing or preset.")
    if not isinstance(title, str) or len(title) > 100 or any(ord(c) < 32 for c in title):
        raise ValueError("Use one title line of up to 100 characters.")
    srt = Path(srt).resolve() if srt else None
    if srt and (not srt.is_file() or srt.stat().st_size > 2 * 1024 * 1024):
        raise ValueError("Choose a readable SRT under 2 MB.")
    with tempfile.TemporaryDirectory(prefix="reeldesk-", dir=destination.parent) as tmp:
        temp = Path(tmp)
        if fit == "crop":
            graph = "[0:V:0]scale=720:1280:force_original_aspect_ratio=increase:force_divisible_by=2,crop=720:1280,setsar=1[v];"
        else:
            graph = ("[0:V:0]split[bg][fg];"
                     "[bg]scale=720:1280:force_original_aspect_ratio=increase:force_divisible_by=2,crop=720:1280,gblur=sigma=24,eq=brightness=-0.13,setsar=1[b];"
                     "[fg]scale=720:1280:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[f];"
                     "[b][f]overlay=(W-w)/2:(H-h)/2[v];")
        filters = []
        if preset == "editorial":
            filters.extend(["eq=contrast=1.08:saturation=1.14", "drawbox=x=34:y=126:w=72:h=6:color=0xff631f:t=fill"])
        if preset == "noir":
            filters.append("eq=saturation=0:contrast=1.16")
        if title:
            # UTF-8 text content never becomes a filter argument.
            win = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
            candidates = [win / "arial.ttf", Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
                          Path("/System/Library/Fonts/Supplemental/Arial.ttf")]
            if any(ord(c) > 0x2FFF for c in title):  # CJK and similar scripts need a wider font
                candidates[:0] = [win / "msyh.ttc", win / "YuGothM.ttc", win / "malgun.ttf",
                                  Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
                                  Path("/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc"),
                                  Path("/System/Library/Fonts/Hiragino Sans GB.ttc")]
            font = next((p for p in candidates if p.is_file()), None)
            if font:
                shutil.copyfile(font, temp / ("font" + font.suffix.lower()))
            ff = f"fontfile=font{font.suffix.lower()}:" if font else ""
            lines = _title_lines(title)
            size = min(48, max(22, int(640 / max(len(l) for l in lines) / .58)))
            for n, line in enumerate(lines):
                # Each line is its own text file so lines centre independently.
                (temp / f"title{n}.txt").write_text(line, encoding="utf-8")
                filters.append(f"drawtext={ff}textfile=title{n}.txt:expansion=none:fontsize={size}:fontcolor=white:borderw=3:bordercolor=black@0.85:x=(w-tw)/2:y={150 + n * int(size * 1.25)}")
        if srt:
            try:
                content = srt.read_text(encoding="utf-8-sig")
            except UnicodeError as exc:
                raise ValueError("Captions must be saved as UTF-8. Re-save the SRT as UTF-8 in your text or subtitle editor.") from exc
            if "-->" not in content:
                raise ValueError("The SRT does not contain timed cues.")
            (temp / "captions.srt").write_text(content, encoding="utf-8")
            filters.append("subtitles=captions.srt")
        filters.extend(["fps=30", "format=yuv420p"])
        graph += "[v]" + ",".join(filters) + "[out]"
        _run("ffmpeg", ["-nostdin","-v","error","-threads","2","-ss",f"{start:.6f}","-protocol_whitelist","file","-format_whitelist","mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi","-i",str(source),
                         "-t",f"{end-start:.6f}","-filter_complex_threads","2","-filter_complex",graph,
                         "-map","[out]","-map","0:a:0?","-map_metadata","-1","-map_chapters","-1",
                         "-c:v","libx264","-threads","2","-preset","veryfast","-crf","21",
                         "-c:a","aac","-b:a","128k","-movflags","+faststart","-n","render.mp4"],
             cwd=tmp, timeout=900)
        final = probe(temp / "render.mp4")
        if (final["width"], final["height"], final["video_codec"]) != (720, 1280, "h264"):
            raise RuntimeError("Output format did not pass verification.")
        if abs(final["duration"] - (end - start)) > 0.15:
            raise RuntimeError(f"Output duration {final['duration']:.2f} s does not match the {end - start:.2f} s range.")
        if meta["has_audio"] and final["audio_codec"] != "aac":
            raise RuntimeError("The source has audio but the export does not.")
        # Full decode pass: a file that probes fine but cannot be decoded is not a success.
        _run("ffmpeg", ["-nostdin", "-v", "error", "-xerror", "-i", "render.mp4", "-f", "null", "-"], cwd=tmp, timeout=600)
        # Exclusive creation avoids clobbering a destination created in the meantime.
        with destination.open("xb") as out, (temp / "render.mp4").open("rb") as inp:
            shutil.copyfileobj(inp, out)
        return final

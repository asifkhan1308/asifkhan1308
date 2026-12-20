"""Offline signal analysis and clip suggestions.

This is measurement, not machine learning. One FFmpeg pass reads:
  * audio level every 50 ms (RMS dB), from which we derive activity, pauses and a
    "voice-like" rhythm score (speech rises and falls several times a second; music and
    noise tend to be steadier), and
  * visual scene changes on a small, low-frame-rate copy of the picture.
Suggestions are ranked from those numbers and every suggestion says which numbers mattered.
"""
import bisect
import math
import re
from pathlib import Path

import captions as cap
import engine

FRAME = 0.05   # seconds per audio level reading
BIN = 0.5      # seconds per timeline bin shown in the UI
SILENCE, STEADY, VOICE = 0, 1, 2


def _read_levels(path):
    times, levels = [], []
    t = None
    for line in Path(path).read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith("frame:"):
            m = re.search(r"pts_time:([0-9.]+)", line)
            t = float(m.group(1)) if m else None
        elif "RMS_level=" in line and t is not None:
            v = line.split("=", 1)[1].strip()
            try:
                x = float(v)
            except ValueError:
                x = -120.0
            times.append(t)
            levels.append(max(-120.0, x) if math.isfinite(x) else -120.0)
    return times, levels


def _read_scenes(path):
    out = []
    for line in Path(path).read_text(encoding="utf-8", errors="replace").splitlines():
        m = re.search(r"pts_time:([0-9.]+)", line)
        if m:
            out.append(round(float(m.group(1)), 2))
    return out


def _pct(values, q):
    if not values:
        return -120.0
    s = sorted(values)
    return s[min(len(s) - 1, int(q * (len(s) - 1)))]


def measure(source, meta, workdir, on_progress=None, cancel=None):
    """Run the FFmpeg measurement pass. Returns raw levels and scene times."""
    work = Path(workdir)
    graph, maps = [], []
    graph.append("[0:V:0]fps=5,scale=192:-2,select='gt(scene\\,0.28)',metadata=mode=print:file=scenes.txt[v]")
    maps += ["-map", "[v]"]
    if meta["has_audio"]:
        graph.append("[0:a:0]aresample=16000,aformat=channel_layouts=mono,asetnsamples=n=800:p=0,"
                     "astats=metadata=1:reset=1,ametadata=mode=print:key=lavfi.astats.Overall.RMS_level:file=levels.txt[a]")
        maps += ["-map", "[a]"]
    engine.run_ffmpeg(["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", engine.FORMATS, "-i", str(Path(source).resolve()),
                       "-filter_complex", ";".join(graph), *maps, "-f", "null", "-"],
                      cwd=work, total=meta["duration"], on_progress=on_progress, cancel=cancel,
                      timeout=max(900, int(meta["duration"] * 2)))
    scenes = _read_scenes(work / "scenes.txt") if (work / "scenes.txt").exists() else []
    times, levels = _read_levels(work / "levels.txt") if meta["has_audio"] and (work / "levels.txt").exists() else ([], [])
    return times, levels, scenes


def summarize(duration, levels, scenes, has_audio):
    """Turn 50 ms levels into timeline bins, pauses and thresholds."""
    nbins = max(1, int(math.ceil(duration / BIN)))
    per = int(round(BIN / FRAME))
    if not has_audio or not levels:
        return {"duration": duration, "bin": BIN, "has_audio": False, "level": [0] * nbins, "kind": [SILENCE] * nbins,
                "pauses": [], "scenes": scenes, "floor": None, "threshold": None}
    floor, peak = _pct(levels, .10), _pct(levels, .95)
    threshold = max(-55.0, min(floor + 12, peak - 8))
    active = [x > threshold for x in levels]
    level, kind = [], []
    for b in range(nbins):
        chunk = levels[b * per:(b + 1) * per]
        act = active[b * per:(b + 1) * per]
        if not chunk:
            level.append(0)
            kind.append(SILENCE)
            continue
        mean = sum(chunk) / len(chunk)
        level.append(round(min(1.0, max(0.0, (mean - threshold + 20) / 40)), 3))
        frac = sum(act) / len(act)
        # Voice-like rhythm: average frame-to-frame change (dB) among audible frames plus short dips.
        diffs = [min(20, abs(chunk[i] - chunk[i - 1])) for i in range(1, len(chunk)) if act[i] or act[i - 1]]
        mod = sum(diffs) / len(diffs) if diffs else 0
        if frac < .2:
            kind.append(SILENCE)
        elif mod >= 2.2:
            kind.append(VOICE)
        else:
            kind.append(STEADY)
    # Pauses: quiet runs of 0.25 s or more between audible audio. "Quiet" is either below the absolute
    # threshold or a clear dip (10 dB) under the local level, so pauses under a music bed still count.
    step, half = 5, 20  # local reference: 90th percentile of the surrounding 2 s, refreshed every 250 ms
    local = []
    for i in range(0, len(levels), step):
        ref = _pct(levels[max(0, i - half):i + half], .9)
        local.extend([ref] * step)
    quiet = [not active[i] or levels[i] < local[i] - 10 for i in range(len(levels))]
    pauses, run = [], None
    for i, a in enumerate([not q for q in quiet] + [True]):
        if not a and run is None:
            run = i
        elif a and run is not None:
            if .25 <= (i - run) * FRAME and run > 0 and i < len(quiet):
                pauses.append([round(run * FRAME, 2), round(i * FRAME, 2)])
            run = None
    return {"duration": duration, "bin": BIN, "has_audio": True, "level": level, "kind": kind, "pauses": pauses,
            "scenes": scenes, "floor": round(floor, 1), "threshold": round(threshold, 1)}


def analyze(source, meta, workdir, on_progress=None, cancel=None):
    times, levels, scenes = measure(source, meta, workdir, on_progress, cancel)
    del times  # readings are evenly spaced; the index is the time
    return summarize(meta["duration"], levels, scenes, meta["has_audio"])


# ---------- suggestions ----------

def even(duration, target, count):
    target = min(target, duration, engine.MAX_CLIP)
    span = duration - target
    if span < .01:
        return [{"start": 0, "end": round(duration, 3), "score": None, "method": "even",
                 "reason": "Full source; shorter than the target length."}]
    return [{"start": round(s, 3), "end": round(min(duration, s + target), 3), "score": None, "method": "even",
             "reason": "Evenly spaced range; not ranked by any signal."}
            for s in (span * i / max(1, count - 1) for i in range(count))]


def _prefix(values):
    out = [0.0]
    for v in values:
        out.append(out[-1] + v)
    return out


def _nearest(points, t, radius):
    i = bisect.bisect_left(points, t)
    best = None
    for p in points[max(0, i - 2):i + 2]:
        if abs(p - t) <= radius and (best is None or abs(p - t) < abs(best - t)):
            best = p
    return best


def _overlaps(a, b, gap=.5):
    return a["start"] < b["end"] + gap and b["start"] < a["end"] + gap


def _pick(cands, count):
    chosen = []
    for c in sorted(cands, key=lambda c: -c["score"]):
        if all(not _overlaps(c, o) for o in chosen):
            chosen.append(c)
        if len(chosen) == count:
            break
    return chosen


def _speaking(a, t):
    """True when voice-like audio runs straight through time t (no pause around it)."""
    i = int(t / a["bin"])
    return 0 < i < len(a["kind"]) and a["kind"][i - 1] == VOICE and a["kind"][i] == VOICE and \
        not any(p[0] - .15 <= t <= p[1] + .15 for p in a["pauses"])


def signals(a, target, count):
    """Rank windows by measured audio and picture activity; snap edges to pauses and scene cuts."""
    duration = a["duration"]
    L = min(target, duration, engine.MAX_CLIP)
    if duration - L < .5:
        return even(duration, target, count)
    nb, B = len(a["kind"]), a["bin"]
    voice = _prefix([k == VOICE for k in a["kind"]])
    audible = _prefix([k != SILENCE for k in a["kind"]])
    loud = _prefix(a["level"])
    scenes = sorted(a["scenes"])
    pause_ends = [p[1] for p in a["pauses"]]
    pause_starts = [p[0] for p in a["pauses"]]
    starts = sorted(set(pause_ends + scenes + [i * B for i in range(int((duration - L) / B) + 1)]))
    w = max(1, int(round(L / B)))
    cands = []
    for s in starts:
        if s + L > duration + .01 or s < 0:
            continue
        i = min(nb - w, int(s / B))
        v = (voice[i + w] - voice[i]) / w
        au = (audible[i + w] - audible[i]) / w
        lv = (loud[i + w] - loud[i]) / w
        cuts = bisect.bisect_left(scenes, s + L) - bisect.bisect_left(scenes, s)
        # A clean start: right after a pause (longer pauses usually mark sentence breaks), a scene cut, or t=0.
        near = [p for p in a["pauses"] if abs(p[1] - s) <= .3]
        cut = _nearest(scenes, s, .3)
        clean_in = 1.0 if s < .05 or (cut is not None and not (a["has_audio"] and _speaking(a, cut))) else (
            max(min(1.0, .4 + (p[1] - p[0]) / .8) for p in near) if near else 0.0)
        e = s + L
        if a["has_audio"]:
            score = .42 * v + .18 * au + .12 * lv + .08 * min(1, cuts / 3) + .2 * clean_in
        else:
            score = .7 * min(1, cuts / 4) + .3 * clean_in
        cands.append({"start": s, "end": e, "score": score, "v": v, "au": au, "cuts": cuts})
    chosen = _pick(cands, count)
    out = []
    for c in chosen:
        s, e = c["start"], c["end"]
        # Start: exactly at the end of a pause (so the first word is not clipped), on a scene cut where nobody is
        # mid-sentence, or at the beginning; otherwise move to a nearby pause end, preferring long pauses.
        pe = _nearest(pause_ends, s, .35)
        cut = _nearest(scenes, s, .3)
        start_note = None
        if pe is not None:
            s, start_note = max(0.0, pe - .08), "starts after a pause"
        elif cut is not None and not (a["has_audio"] and _speaking(a, cut)):
            s, start_note = cut, "starts on a scene cut"
        elif s < .05:
            s, start_note = 0.0, "starts at the beginning"
        elif a["has_audio"]:
            near = [p for p in a["pauses"] if s - max(1.5, L * .35) <= p[1] <= s + min(1.0, L * .15)]
            best = max(near, key=lambda p: min(p[1] - p[0], 1.2) - .8 * abs(p[1] - s) / L, default=None)
            if best:
                s, start_note = max(0.0, best[1] - .08), "starts after a pause"
        e = s + L
        # End on a pause near the target length, preferring long pauses (sentence breaks) over short ones (commas).
        fits = [p for p in a["pauses"] if L * .7 <= p[0] + .12 - s <= L * 1.4 and abs(p[0] - e) <= max(1.5, L * .4)]
        best = max(fits, key=lambda p: min(p[1] - p[0], 1.2) - .8 * abs(p[0] + .12 - e) / L, default=None)
        new_e = best[0] if best else None
        end_note = None
        if new_e is not None:
            e, end_note = min(duration, new_e + .12), "ends on a pause"
        else:
            cut = _nearest(scenes, e, 1.0)
            if cut is not None and L * .75 <= cut - s <= L * 1.3:
                e, end_note = cut, "ends on a scene cut"
        parts = []
        if a["has_audio"]:
            parts.append(f"voice-like audio {round(c['v'] * 100)}%")
            if c["au"] < .5:
                parts.append(f"mostly quiet ({round((1 - c['au']) * 100)}% silent)")
            n = sum(1 for p in a["pauses"] if s < p[0] and p[1] < e)
            parts.append(f"{n} pause{'s' * (n != 1)}")
        parts.append(f"{c['cuts']} visual cut{'s' * (c['cuts'] != 1)}")
        parts += [x for x in (start_note, end_note) if x]
        e = min(duration, e)
        if any(s < o["end"] and o["start"] < e for o in out):  # snapping must not create an overlap
            s, e = c["start"], c["end"]
        out.append({"start": round(s, 3), "end": round(e, 3), "score": round(c["score"] * 100),
                    "method": "signals", "reason": "Measured: " + ", ".join(parts) + "."})
    return sorted(out, key=lambda c: -c["score"]) or even(duration, target, count)


def transcript(cues, target, count, duration, a=None, query=""):
    """Sentence-aligned ranges. Ranked by speaking density, keyword matches and, if available, voice-like audio."""
    units = cap.sentences(cues)
    if not units:
        return []
    L = min(target, engine.MAX_CLIP)
    q = query.strip().lower()
    voice = _prefix([k == VOICE for k in a["kind"]]) if a and a.get("has_audio") else None
    cands = []
    for i, u in enumerate(units):
        text, end_j = u["text"], None
        for j in range(i, len(units)):
            span = units[j]["end"] - u["start"]
            if span > L * 1.3:
                break
            if j > i:
                text += " " + units[j]["text"]
            if span >= L * .6:
                end_j = j
                if span >= L:
                    break
        if end_j is None:
            if u["end"] - u["start"] > L * 1.3 or i + 1 == len(units) and u["end"] - u["start"] >= engine.MIN_CLIP:
                end_j = i  # a single long sentence, or the tail
            else:
                continue
        text = " ".join(x["text"] for x in units[i:end_j + 1])
        s = max(0.0, u["start"] - .1)
        e = units[end_j]["end"] + .25
        if end_j + 1 < len(units):
            e = min(e, units[end_j + 1]["start"])
        e = min(duration, e, s + engine.MAX_CLIP)
        if e - s < engine.MIN_CLIP:
            continue
        words = len(text.split()) or len(text) / 2
        wps = words / (e - s)
        hits = text.lower().count(q) if q else 0
        if q and not hits:
            continue
        vr = 0.0
        if voice:
            b0, b1 = int(s / a["bin"]), max(int(s / a["bin"]) + 1, int(e / a["bin"]))
            b1 = min(b1, len(a["kind"]))
            vr = (voice[b1] - voice[b0]) / max(1, b1 - b0)
        fit = 1 - min(1, abs((e - s) - L) / L)
        score = .35 * min(1, wps / 3) + .25 * fit + (.25 * vr if voice else .25 * fit) + .15 * min(1, hits)
        quote = text if len(text) <= 90 else text[:87].rsplit(" ", 1)[0] + "…"
        bits = [f"{end_j - i + 1} sentence{'s' * (end_j != i)}", f"{wps:.1f} words/s"]
        if voice:
            bits.append(f"voice-like audio {round(vr * 100)}%")
        if q:
            bits.append(f"mentions “{query.strip()}” ×{hits}")
        cands.append({"start": round(s, 3), "end": round(e, 3), "score": score, "method": "transcript",
                      "reason": f"“{quote}” — " + ", ".join(bits) + ", starts and ends on sentence boundaries."})
    out = _pick(cands, count)
    for c in out:
        c["score"] = round(c["score"] * 100)
    return sorted(out, key=lambda c: -c["score"])

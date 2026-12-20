"""Subtitle parsing, slicing and writing. Standard library only.

A transcript is a list of cues: {"start": float, "end": float, "text": str}, times in source seconds.
"""
import re

MAX_CUES = 20000
_TIME = r"(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})"
_LINE = re.compile(_TIME + r"\s*-->\s*" + _TIME)
_TAGS = re.compile(r"<[^>]{0,200}>|\{\\[^}]{0,200}\}")


def _seconds(h, m, s, ms):
    return int(h or 0) * 3600 + int(m) * 60 + int(s) + int(ms.ljust(3, "0")) / 1000


def parse(text):
    """Parse SRT or WebVTT text into sorted cues. Raises ValueError with a readable message."""
    if not isinstance(text, str):
        raise ValueError("Captions must be text.")
    text = text.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
    cues, block = [], []
    for line in text.split("\n") + [""]:
        if line.strip():
            block.append(line)
            continue
        if not block:
            continue
        for i, row in enumerate(block):
            found = _LINE.search(row)
            if found:
                g = found.groups()
                start, end = _seconds(*g[:4]), _seconds(*g[4:])
                body = " ".join(_TAGS.sub("", b).strip() for b in block[i + 1:]).strip()
                body = re.sub(r"\s+", " ", body)
                if body and end > start:
                    cues.append({"start": round(start, 3), "end": round(end, 3), "text": body[:500]})
                break
        block = []
        if len(cues) > MAX_CUES:
            raise ValueError(f"Too many cues (limit {MAX_CUES}).")
    if not cues:
        raise ValueError("No timed cues were found. Use an .srt or .vtt file with lines like 00:00:01,000 --> 00:00:03,000.")
    cues.sort(key=lambda c: (c["start"], c["end"]))
    return cues


def _stamp(t, sep=","):
    ms = max(0, int(round(t * 1000)))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02}{sep}{ms:03}"


def to_srt(cues):
    return "".join(f"{i}\n{_stamp(c['start'])} --> {_stamp(c['end'])}\n{c['text']}\n\n" for i, c in enumerate(cues, 1))


def to_vtt(cues):
    return "WEBVTT\n\n" + "".join(f"{_stamp(c['start'], '.')} --> {_stamp(c['end'], '.')}\n{c['text']}\n\n" for c in cues)


def slice_cues(cues, start, end):
    """Cues overlapping [start, end], re-timed so the clip starts at zero."""
    out = []
    for c in cues:
        if c["end"] <= start or c["start"] >= end:
            continue
        s, e = max(c["start"], start) - start, min(c["end"], end) - start
        if e - s >= 0.05:
            out.append({"start": round(s, 3), "end": round(e, 3), "text": c["text"]})
    return out


def search(cues, query):
    q = query.strip().lower()
    return [i for i, c in enumerate(cues) if q and q in c["text"].lower()]


def sentences(cues):
    """Group cues into sentence-like units: a unit ends at terminal punctuation or a gap of 0.7 s or more."""
    units, cur = [], None
    for i, c in enumerate(cues):
        if cur and c["start"] - cur["end"] >= 0.7:
            units.append(cur)
            cur = None
        if cur is None:
            cur = {"start": c["start"], "end": c["end"], "text": c["text"], "first": i, "last": i}
        else:
            cur["end"], cur["text"], cur["last"] = c["end"], cur["text"] + " " + c["text"], i
        if re.search(r"[.!?…。！？]['\"”’)]?$", c["text"]):
            units.append(cur)
            cur = None
    if cur:
        units.append(cur)
    return units


def ass_escape(text):
    return text.replace("\\", "\u29f5").replace("{", "(").replace("}", ")").replace("\n", "\\N")


def to_ass(cues, *, width, height, font, size, style, position, accent="ff631f", top_margin=None):  # noqa: ARG001 (accent kept for API stability)
    """Build an ASS script for libass burn-in. style: box | outline | minimal. position: lower | middle | upper."""
    align = {"lower": 2, "middle": 5, "upper": 8}[position]
    margin_v = int(height * (0.16 if position == "lower" else 0.12))
    if position == "upper" and top_margin:
        margin_v = max(margin_v, int(top_margin))  # stay clear of the title block
    if style == "box":
        colours, border, outline, shadow = "&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000", 3, max(4, size // 6), 0
    elif style == "outline":
        colours, border, outline, shadow = "&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000", 1, max(2, size // 12), 1
    else:  # minimal: white text, thin outline and a deep soft shadow
        colours, border, outline, shadow = "&H00FFFFFF,&H00FFFFFF,&H50000000,&H50000000", 1, max(1, size // 30), max(2, size // 14)
    head = (
        "[Script Info]\nScriptType: v4.00+\nWrapStyle: 0\nScaledBorderAndShadow: yes\n"
        f"PlayResX: {width}\nPlayResY: {height}\n\n[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
        "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Reel,{font},{size},{colours},-1,0,0,0,100,100,0,0,{border},{outline},{shadow},{align},"
        f"{int(width * .08)},{int(width * .08)},{margin_v},1\n\n[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")

    def t(x):
        cs = max(0, int(round(x * 100)))
        h, cs = divmod(cs, 360000)
        m, cs = divmod(cs, 6000)
        s, cs = divmod(cs, 100)
        return f"{h}:{m:02}:{s:02}.{cs:02}"
    return head + "".join(f"Dialogue: 0,{t(c['start'])},{t(c['end'])},Reel,,0,0,0,,{ass_escape(c['text'])}\n" for c in cues)

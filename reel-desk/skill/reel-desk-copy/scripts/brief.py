"""Print a compact Markdown brief of the clips in a Reel Desk report, for writing posting copy.

Usage: python3 brief.py <report.json | export.zip>
"""
import sys
from collections import defaultdict

from _report import clock, load


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__.strip())
    rep = load(sys.argv[1])
    formats = defaultdict(list)
    for e in rep.get("exports", []):
        formats[e.get("clip")].append(f"{e.get('aspect')} {e.get('size')}")
    exported = set(formats)
    clips = [c for c in rep["clips"] if c["clip"] in exported] or [c for c in rep["clips"] if c.get("keep", True)]
    print(f"# {rep.get('project', 'Project')}: {len(clips)} clip(s)\n")
    print(f"Source: {rep.get('source', {}).get('name', 'unknown')}. "
          + ("Only exported clips are listed." if exported else "Nothing exported yet; listing kept clips."))
    missing = 0
    for c in clips:
        length = float(c["end"]) - float(c["start"])
        print(f"\n## Clip {c['clip']}  ({clock(c['start'])}–{clock(c['end'])}, {length:.0f} s)")
        if formats.get(c["clip"]):
            print("Formats: " + ", ".join(formats[c["clip"]]))
        if c.get("title"):
            print(f"Current on-screen title: {c['title']}")
        if c.get("label"):
            print(f"Label: {c['label']}")
        if c["transcript"]:
            print(f"Transcript: {c['transcript']}")
        else:
            missing += 1
            print("Transcript: (none — ask the user what this clip is about)")
    if missing:
        print(f"\n{missing} clip(s) have no transcript. Import an SRT/VTT in Reel Desk, or ask the user.")


if __name__ == "__main__":
    main()

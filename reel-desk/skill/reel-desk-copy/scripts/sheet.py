"""Check copy.json against a Reel Desk report and write posting-sheet.csv and posting-sheet.md.

Usage: python3 sheet.py <report.json | export.zip> <copy.json> <output folder>
Exit code 1 with a list of errors when the copy needs fixing; nothing is written then.
"""
import csv
import json
import re
import sys
from pathlib import Path

from _report import clock, load

LIMITS = {"hook": 60, "title": 100, "caption": 2200}
TAG = re.compile(r"#\w{1,60}", re.UNICODE)


def check(rep, copy):
    errors, warnings = [], []
    if not isinstance(copy, dict) or not isinstance(copy.get("clips"), list):
        return ['copy.json needs {"clips": [ ... ]}'], warnings
    known = {c["clip"]: c for c in rep["clips"]}
    exported = {e.get("clip") for e in rep.get("exports", [])}
    wanted = exported or {n for n, c in known.items() if c.get("keep", True)}
    seen, hooks = set(), {}
    for i, entry in enumerate(copy["clips"], 1):
        where = f"entry {i}"
        if not isinstance(entry, dict):
            errors.append(f"{where}: must be an object")
            continue
        n = entry.get("clip")
        where = f"clip {n}"
        if n not in known:
            errors.append(f"{where}: no such clip in the report")
            continue
        if n in seen:
            errors.append(f"{where}: written twice")
        seen.add(n)
        for field, limit in LIMITS.items():
            v = entry.get(field)
            if not isinstance(v, str) or not v.strip():
                errors.append(f"{where}: {field} is missing")
            elif len(v) > limit:
                errors.append(f"{where}: {field} is {len(v)} characters; keep it to {limit}")
        tags = entry.get("hashtags")
        if not isinstance(tags, list) or not 1 <= len(tags) <= 8:
            errors.append(f"{where}: give 1 to 8 hashtags")
        else:
            bad = [t for t in tags if not isinstance(t, str) or not TAG.fullmatch(t)]
            if bad:
                errors.append(f"{where}: hashtags must be # plus letters, digits or _ (bad: {', '.join(map(str, bad))})")
            if len({str(t).lower() for t in tags}) != len(tags):
                warnings.append(f"{where}: repeated hashtag")
        hook = str(entry.get("hook", "")).strip().lower()
        if hook and hook in hooks:
            errors.append(f"{where}: same hook as clip {hooks[hook]}; give each clip its own")
        hooks.setdefault(hook, n)
        if hook and hook == str(entry.get("title", "")).strip().lower():
            warnings.append(f"{where}: hook and title are identical")
        if not known[n]["transcript"]:
            warnings.append(f"{where}: no transcript in the report; make sure the copy matches what the user said it is about")
    for n in sorted(wanted - seen):
        errors.append(f"clip {n}: no copy written")
    return errors, warnings


def write(rep, copy, out):
    out.mkdir(parents=True, exist_ok=True)
    by_clip = {e["clip"]: e for e in copy["clips"]}
    clips = {c["clip"]: c for c in rep["clips"]}
    files = rep.get("exports") or [{"clip": n, "file": "", "aspect": "", "size": ""} for n in by_clip]
    rows = []
    for f in files:
        e = by_clip.get(f.get("clip"))
        if not e:
            continue
        c = clips[f["clip"]]
        rows.append({"file": f.get("file", ""), "clip": f["clip"], "aspect": f.get("aspect", ""), "size": f.get("size", ""),
                     "source_in": clock(c["start"]), "source_out": clock(c["end"]),
                     "hook": e["hook"].strip(), "title": e["title"].strip(), "caption": e["caption"].strip(),
                     "hashtags": " ".join(e["hashtags"]),
                     "caption_with_hashtags": e["caption"].strip() + "\n\n" + " ".join(e["hashtags"])})
    with open(out / "posting-sheet.csv", "w", newline="", encoding="utf-8-sig") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    md = [f"# Posting sheet: {rep.get('project', 'Project')}", "",
          "Draft copy written from each clip's transcript. Edit before posting; check each platform's current limits.", ""]
    for n in sorted(by_clip):
        e, c = by_clip[n], clips[n]
        names = [r["file"] for r in rows if r["clip"] == n and r["file"]]
        md += [f"## Clip {n} ({clock(c['start'])}–{clock(c['end'])})", ""]
        if names:
            md += ["Files: " + ", ".join(f"`{x}`" for x in names), ""]
        md += [f"**Hook (on screen):** {e['hook'].strip()}", "", f"**Title:** {e['title'].strip()}", "",
               "**Caption:**", "", e["caption"].strip(), "", " ".join(e["hashtags"]), ""]
    (out / "posting-sheet.md").write_text("\n".join(md), encoding="utf-8")
    return len(rows)


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__.strip())
    rep = load(sys.argv[1])
    try:
        copy = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as e:
        sys.exit(f"Can't read {sys.argv[2]}: {e}")
    errors, warnings = check(rep, copy)
    for w in warnings:
        print("warning: " + w)
    if errors:
        print("Fix these, then run again:")
        for e in errors:
            print("  - " + e)
        sys.exit(1)
    n = write(rep, copy, Path(sys.argv[3]))
    print(f"Posting sheet written: {n} row(s) in {Path(sys.argv[3]) / 'posting-sheet.csv'} and posting-sheet.md")


if __name__ == "__main__":
    main()

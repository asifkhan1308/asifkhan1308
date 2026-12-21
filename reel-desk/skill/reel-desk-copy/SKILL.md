---
name: reel-desk-copy
description: Write posting copy (on-screen hook, title, caption, hashtags) for each clip exported from Reel Desk, using the clip's own transcript, and produce a ready-to-use posting sheet (CSV + Markdown). Use when the user has a Reel Desk report.json or export ZIP and wants titles, captions, hooks or hashtags for their Reels, Shorts or TikToks.
---

# Reel Desk copy

Turns a Reel Desk export into a posting sheet: one row per exported file, with a hook for the first
second on screen, a title, a caption and a few hashtags, all written from what is actually said in that clip.

## Inputs
- `report.json` from Reel Desk (Exports → Report → JSON), or the whole export ZIP (it contains `report.json`).
- Optional from the user: who the audience is, the tone (plain, playful, expert), a call to action, banned words,
  hashtags they always use, and the language to write in (default: the transcript's language).

## Steps
1. Make the brief:
   `python3 scripts/brief.py <report.json or export.zip> > brief.md`
   Read `brief.md`. It lists each clip with its number, length, the formats it was exported in, and its transcript.
2. If a clip has no transcript, ask the user what it is about (one line each) before writing. Never guess content.
3. Write `copy.json` (format below): one entry per clip number in the brief.
4. Check it and build the sheet:
   `python3 scripts/sheet.py <report.json or export.zip> copy.json <output folder>`
   Fix every error it prints and run it again until it says the sheet is written. Mention warnings to the user.
5. Give the user `posting-sheet.md` to read and `posting-sheet.csv` for a scheduler or spreadsheet.
   Tell them they can paste a hook into Reel Desk's clip **Title** field and re-render to burn it in.

## copy.json
```json
{"language": "en",
 "clips": [{"clip": 1,
            "hook": "Short text for the first second on screen",
            "title": "Title for YouTube Shorts and similar",
            "caption": "Caption for Instagram/TikTok. One or two short paragraphs, then a call to action.",
            "hashtags": ["#topic", "#niche"]}]}
```
Limits the checker enforces: hook ≤ 60 characters, title ≤ 100, caption ≤ 2,200, 1–8 hashtags, each `#` plus
letters, digits or underscores. These are conservative; platforms change their limits, so the user should
check a platform's current rules before relying on a longer field.

## Writing rules
- Only say what the clip says. No invented numbers, results, names, quotes or promises. If the transcript
  is unclear, keep the copy general rather than specific and wrong.
- The hook must make sense on its own and not repeat the title word for word. Each clip gets a different hook.
- Lead with the most concrete idea in the clip. Plain words, short sentences, no clickbait the clip doesn't deliver.
- Hashtags: specific over generic, 3–5 is usually enough, no banned or misleading tags.
- Write in the user's chosen language; keep names and technical terms as spoken.
- Don't present the copy as guaranteed to perform; it's a starting draft for the creator to edit.

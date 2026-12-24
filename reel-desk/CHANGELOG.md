# Changelog

## 1.1.0 (2026-12-21)

**New**
- Bonus Claude skill, *Reel Desk copy* (`skill/reel-desk-copy`, also shipped as `reel-desk-copy-skill.zip`): give Claude your export ZIP or `report.json` and it writes an on-screen hook, title, caption and hashtags for every clip from what is said in it, checks lengths and hashtags, and saves a posting sheet (CSV + Markdown). Optional; Reel Desk itself stays offline.
- The JSON report now numbers each clip and includes the transcript text spoken inside it.

## 1.0.0 (2026-12-21)

The first complete release: a rebuilt editor, engine and workflow.

**New**
- Projects that save automatically, with a Projects list to switch between them.
- Background analysis of every import: sound level, voice-like audio, steady sound, silence, pauses and scene cuts, shown on the timeline.
- Three suggestion modes, each with a stated reason and score: Signals (measured audio and picture, edges snapped to pauses and cuts), Transcript (whole sentences, speaking density, keyword search) and Even.
- Timeline editor: zoom, scrub, drag in/out handles with snapping (Alt to turn it off), nudges and typed times.
- Per-clip framing: drag the crop frame over the preview, or use blur-fill.
- Formats 9:16, 1:1, 4:5 and 16:9 at 1080p or 720p, rendered in one batch per clip.
- Transcript tab: SRT/VTT import, search, line correction, passage-to-clip, SRT/VTT download, and optional offline transcription with faster-whisper.
- Captions: burned in (box, outline, minimal; lower, middle, upper; size), sidecar SRT, or both.
- Brand kit: name, accent colour, PNG logo with corner choice, and TTF/OTF font.
- Even loudness (about −14 LUFS) and click-free fades.
- Render queue with progress and cancel; renders keep running while you edit.
- Exports tab: in-browser preview with safe-zone guides, MP4/SRT downloads with readable names, ZIP of everything, CSV and JSON reports, Open folder.
- Keyboard shortcuts, offline user guide, phone-friendly layout, `--check` setup report.
- Windows helpers: Install-FFmpeg.bat/.ps1 (winget, asks first) and Enable-Transcription.bat; macOS Start-Reel-Desk.command.

**Improved**
- Sources up to 8 GB (was 2 GiB), with a free-disk-space check before import.
- Titles and captions in Chinese, Japanese and Korean pick a font that has the characters.
- Every export is verified (dimensions, codec, duration, audio, full decode) before it is listed.

**Security**
- Loopback only; Host, Origin and Sec-Fetch-Site checks; a custom header on every write; strict Content-Security-Policy; no telemetry or remote assets.

## 0.1 (2026)

First build: import, evenly spaced ranges, 720×1280 export with title, preset and SRT captions.

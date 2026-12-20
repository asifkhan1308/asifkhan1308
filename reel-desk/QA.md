# Reel Desk 0.1 verification

Date: 2026-12-20. Environment: Linux, Python 3.13, FFmpeg 6.1.1, Node 22, Chromium (Playwright build with H.264).

## Verified on Linux

`test_smoke.py` (HTTP API against an isolated copy of the app, started through `Start-Reel-Desk.sh`):
- Dependency health endpoint reports ffmpeg, ffprobe, libx264, drawtext, libass.
- Imports: Unicode/space filename, wide 640×360 stereo, portrait 360×640 silent, phone footage with a 90° display matrix (reported as 360×640, rotated, mono), corrupt file (rejected with a plain-language message), 1-frame source (rejected as too short), non-UTF-8 SRT (rejected with a re-save instruction).
- Byte-range preview (206), suggestion spacing and full-source fallback, invalid range rejection, cross-origin POST rejected (403), original source unchanged (SHA-256).
- Renders: blur-fit/editorial and crop/noir with SRT + title, crop/clean title only, blur-fit with a wrapped non-ASCII title from mono audio, silent portrait export. Each is checked for 720×1280 H.264, duration, AAC when the source has audio, and a full decode.
- Captions are clip-relative: a cue at 0.12–1.0 s is burned into an export whose source in-point is not zero.

`test_ui.mjs`: page script in a simulated DOM against the real server — import, suggest, manual range, batch of 3, MP4 links, report JSON.

`test_browser.mjs` (real Chromium, 1440×900 and 390×844):
- Corrupt import shows the error state; valid import shows codec/audio details for a Unicode filename.
- Source preview seeks to 4.25 s through byte ranges without a media error.
- In/out set from the playhead, Tab moves focus to the next control with a visible focus ring.
- Render, playback of the 720×1280 output in the page, MP4 download with the expected filename.
- On a phone-width viewport the steps read 01 → 02 → 03 → 04.
- With FFmpeg unavailable, the page shows the Setup needed panel naming the missing tool.

Manual visual check of a rendered frame: wrapped Latin title with accents and an SRT caption with an em dash render cleanly. CJK characters render as boxes when no CJK font is installed (Windows ships Microsoft YaHei, which is preferred automatically); this is documented in the README.

## Native Windows

Not run in this environment. `.github/workflows/reel-desk.yml` has a `windows-latest` job that installs a full FFmpeg build and runs `test_smoke.py` with the same Python the `.bat` launcher would use. Its result is the native Windows evidence; double-clicking the `.bat` and the browser opening are still manual checks. macOS remains unverified.

## Still required before selling

Native Windows hand check with the exact FFmpeg build you recommend and real footage (phone portrait, long interviews, VFR screen recordings); a decision on code signing and distribution; commercial terms for FFmpeg builds you point users to; rights for any future bundled fonts or assets. This is a local release preview, not a signed installer.

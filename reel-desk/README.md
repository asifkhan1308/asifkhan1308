# ETERNLDRAFT Reel Desk 0.1

An original, local-first cutdown workspace. Once its dependencies are installed, it does not require an account, cloud upload, or paid API. The browser is the interface; the Python server and FFmpeg do the work locally.

## Start on Windows

1. Extract the entire ZIP into a writable folder, not inside the archive.
2. Install [Python 3.10 or newer](https://www.python.org/downloads/windows/) with the Python launcher or Python on your PATH.
3. Install a full [FFmpeg build](https://ffmpeg.org/download.html) with both **ffmpeg** and **ffprobe** on PATH. The build needs H.264 via libx264; titles use drawtext, and captions use libass. In a new terminal, check `ffmpeg -version` and `ffprobe -version`.
4. Double-click **Start-Reel-Desk.bat**. Leave the console open while editing. If your browser does not open automatically, use the loopback URL printed by the console.
5. If FFmpeg is missing or lacks libx264, drawtext or libass, the page shows a **Setup needed** panel listing exactly what to fix. Fix it, then restart Reel Desk.

On macOS/Linux with the same dependencies, use `./Start-Reel-Desk.sh` or `python3 app.py`. For advanced setups, the FFMPEG and FFPROBE environment variables can point to the binaries. The launchers never download or install tools automatically.

## First edit

- Import a short MP4 to start. Other accepted extensions: MOV, M4V, WebM, MKV, AVI. Source uploads cap at 2 GiB. Preview support depends on your browser and source codec.
- The source line shows duration, dimensions (corrected for phone rotation), video codec, and audio codec/channels.
- Suggest editable time ranges, or enter your own. Suggestions are evenly spaced; they are **not** transcript- or AI-ranked. The allowable duration per clip is 0.08–120 seconds.
- To cut by eye: scrub the source preview, then press **In = playhead** / **Out = playhead** on a range. **Play range** previews just that range. **Remove** rejects a candidate.
- Choose center crop or fit over a blurred background. Clean keeps the original color, Editorial adds punch and an orange marker, and Noir uses monochrome contrast.
- Optional: add a title (up to 100 characters; wraps onto up to three centred lines; Chinese/Japanese/Korean text needs a CJK system font such as Microsoft YaHei, otherwise it shows boxes) or import a UTF-8 SRT (up to 1 MiB). Subtitle timecodes start at **zero for the exported clip**, not at its source in-point. The same SRT applies to each clip in a batch; use individual exports if cues differ.
- Render one or all queued clips. The output is **720 × 1280, 30 fps H.264 MP4** with AAC when the source has audio. An export is only reported as finished after its size, codec, duration, audio presence, and a full decode pass are checked. Preview or download from the page, or open `workspace/output/` directly.
- Close the console when finished. The app keeps source copies, subtitle copies, and finished exports in `workspace/`; your original is unchanged. Delete unwanted workspace copies manually with the app closed. The app does not automatically recover the previous queue after refresh; save the batch report.

## Included and not included

Editable source, launchers, tests, a sample-footage generator, and the separate product brief. This is a first build; it does not claim parity with any other product. No automatic transcription, AI highlights, face tracking, beat matching, voice/avatar generation, 1080p export, or Premiere/After Effects project export. No video was downloaded or repurposed from another product. FFmpeg and Python are separate installs and are not redistributed here. Do not expose the local server to the internet.

## Tests

All fixtures are generated locally with FFmpeg; no test uses the network.

- `python3 test_smoke.py` — launcher, HTTP API, imports, renders, validation and security checks (Linux, macOS, native Windows with `python`).
- `node test_ui.mjs` — the page script in a simulated DOM against the real server.
- `node test_browser.mjs` — real Chromium via Playwright (needs `playwright` installed and a browser that plays H.264; set `REEL_DESK_BROWSER_CHANNEL=chrome` to use Google Chrome).
- `python3 make_sample.py` — writes `samples/Test-Footage.mp4` (12 s synthetic bars and tone).

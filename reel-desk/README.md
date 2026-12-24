# ETERNLDRAFT Reel Desk 1.1

**Long video in. Short clips out. On your own computer.**

Reel Desk is a local workstation for cutting podcasts, interviews, talks, tutorials and streams into vertical, square and wide clips. It measures your video's audio and picture, suggests ranges with the reason for each one, lets you trim on a timeline, frame the shot, add titles and captions, and renders verified MP4s in every format you need, in one batch.

There is no account, no upload, no subscription and no paid API. The app runs as a small service on `127.0.0.1` that only your computer can reach; your browser is the interface and FFmpeg does the work.

---

## What you get

| | |
|---|---|
| **Suggested ranges** | *Signals* mode ranks windows by measured voice-like audio, loudness and scene cuts, then snaps the edges to pauses so clips don't start mid-word. *Transcript* mode builds clips from whole sentences and can search by keyword. *Even* mode spaces clips evenly. Every suggestion shows why it was picked. |
| **Timeline** | Sound shown as voice-like, steady (music or noise) or silence; scene cuts; transcript ticks. Drag in/out handles with snapping, zoom, nudge, or type exact times. |
| **Framing** | Drag the crop frame over the preview for each clip, or use blur-fill to keep the whole picture. |
| **Formats** | 9:16, 1:1, 4:5 and 16:9 at 1080p or 720p, H.264 + AAC MP4. One click renders every kept clip in every format. |
| **Captions** | Import SRT/VTT, correct lines in place, select a passage to make a clip, burn captions in (box, outline or minimal; lower, middle or upper), and/or export a sidecar SRT per clip. Optional offline transcription with faster-whisper. |
| **Titles and brand kit** | Per-clip titles that wrap automatically (CJK and Korean included), three looks (Clean, Editorial, Noir), your logo, accent colour and font. |
| **Audio** | Optional even loudness (about −14 LUFS) and click-free fades. |
| **Verified exports** | Each file is checked for size, codec, duration, audio presence and a full decode pass before it is listed. Download single files, a ZIP of everything with captions, or a CSV/JSON report. |
| **Projects** | Every import is a project that saves automatically; switch between projects at any time. |
| **Posting copy (bonus)** | An optional Claude skill turns your export into a posting sheet: a hook, title, caption and hashtags for each clip, written from what is said in it. See [skill/reel-desk-copy](skill/reel-desk-copy/README.md). |
| **Private by design** | No telemetry, no remote fonts or scripts, loopback only, cross-site requests refused. |

## Requirements

- **Windows 10/11, macOS or Linux** with a current browser. Chrome or Edge is recommended (the automated tests use Chromium); Firefox and Safari are expected to work but are not covered by the automated tests.
- **Python 3.10 or newer** ([python.org](https://www.python.org/downloads/)). No extra Python packages are needed.
- **FFmpeg** (a full build that includes libx264, drawtext and libass). Not bundled; see below.
- Disk space for a copy of each source video plus your exports.

## Install and start

### Windows

1. Extract the whole ZIP into a normal folder (for example `Documents\Reel Desk`). Don't run it from inside the ZIP.
2. Install Python 3.10+ from python.org. On the first installer screen, tick **Add python.exe to PATH**.
3. Install FFmpeg: double-click **Install-FFmpeg.bat**. It explains what it will do and asks before installing (it uses `winget install Gyan.FFmpeg`). Or install a full build yourself from [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) and add its `bin` folder to PATH.
4. Double-click **Start-Reel-Desk.bat**. Your browser opens on Reel Desk. Keep the black window open while you work; close it, or press **Quit** in the app, to stop.

### macOS

1. Extract the ZIP. Install Python 3.10+ from python.org and FFmpeg with [Homebrew](https://brew.sh): `brew install ffmpeg`.
2. Double-click **Start-Reel-Desk.command**. The first time, macOS may ask you to confirm: right-click the file, choose **Open**, then **Open** again.

### Linux

```bash
sudo apt install python3 ffmpeg   # or your distribution's equivalent
./Start-Reel-Desk.sh
```

### Check your setup

Run the launcher with `--check` (for example `Start-Reel-Desk.bat --check` in a terminal, or `./Start-Reel-Desk.sh --check`). It lists Python, FFmpeg and every FFmpeg feature Reel Desk uses, and says exactly what is missing. The app also shows a **Setup needed** banner when something is missing.

### Optional: local transcription

Double-click **Enable-Transcription.bat** (Windows) or run `./Enable-Transcription.sh`. It asks first, then installs the open-source `faster-whisper` package. Restart Reel Desk; the Transcript tab offers *tiny*, *base* and *small* models. A model is downloaded once (75–465 MB), only when you press **Download**. After that, transcription runs offline on the CPU.

## Using it

Open **Guide** in the app (or `web/guide.html`) for the full walkthrough. In short:

1. **Import:** drop a video on the start screen.
2. **Suggest:** choose a length and how many, then press *Suggest* in Signals, Transcript or Even mode.
3. **Refine:** trim on the timeline, drag the crop frame, add a title, untick clips you don't want.
4. **Output:** tick the formats and choose quality, look, audio, captions and brand.
5. **Export:** press *Render kept clips*, then download files, the ZIP, or the report.
6. **Write the posts (optional):** give the ZIP to Claude with the bundled *Reel Desk copy* skill to get a hook, title, caption and hashtags for each clip. Install steps are in [skill/reel-desk-copy/README.md](skill/reel-desk-copy/README.md).

Keyboard: <kbd>Space</kbd> play, <kbd>J</kbd>/<kbd>L</kbd> ±1 s, <kbd>←</kbd>/<kbd>→</kbd> frame step, <kbd>I</kbd>/<kbd>O</kbd> set in/out, <kbd>N</kbd> new clip, <kbd>K</kbd> keep, <kbd>R</kbd> render, <kbd>?</kbd> all shortcuts.

## Where your files are

Everything lives in the `workspace` folder next to the app (or the folder you pass with `--workspace`):

```
workspace/
  sources/    copies of imported videos (your originals are never changed)
  projects/   one JSON file per project
  analysis/   measurements
  outputs/    rendered MP4s and SRTs
  brand/      logo, font, brand settings
  models/     optional speech models
```

Back up or move the folder as you like. To remove everything, quit Reel Desk and delete it.

Command-line options: `--port N` (default: any free port), `--workspace PATH`, `--no-browser`, `--verbose`, `--check`.

## Troubleshooting

- **"Setup needed: ffmpeg was not found"**: install FFmpeg (above), then start Reel Desk again from a *new* window so it sees the updated PATH. If FFmpeg is somewhere unusual, set the `FFMPEG` and `FFPROBE` environment variables to the full paths.
- **"no libx264 / drawtext / libass"**: your FFmpeg is a minimal build. Install the full build.
- **A video won't import**: the message says why (no video stream, too short, damaged, or not enough disk space). Remux damaged files with `ffmpeg -i in.mov -c copy out.mp4`.
- **Preview is black but renders work**: the browser can't play that codec (for example HEVC in some browsers, or ProRes). Convert to H.264 for smooth editing.
- **Windows says the publisher can't be verified**: the scripts aren't code-signed. Choose *More info > Run anyway* only if you got the ZIP from the seller.
- **Nothing opens in the browser**: copy the `http://127.0.0.1:…` address printed in the Reel Desk window into your browser.

## Honest limits

Reel Desk measures; it does not watch or understand your video. Signals mode doesn't know *what* is being said, only how the audio and picture behave. Transcript mode is only as good as your transcript. There is no face tracking, auto-reframing, B-roll, music library, virality score or direct posting. Review every clip before you publish, and only process media you have the rights to use. The optional copy skill runs in Claude, not in Reel Desk: using it shares the report (clip times, titles and transcript text) with Claude, never the videos, and its copy is a draft to edit.

## For developers

- Python standard library only (`app.py` HTTP server, `engine.py` FFmpeg rendering, `analysis.py` measurement and ranking, `captions.py`, `workspace.py`, `jobs.py`, optional `transcribe.py`). Vanilla JS/CSS front end in `web/`, with no build step.
- Tests generate their own media with FFmpeg and never use the network:
  - `python test_smoke.py`: launcher, API, analysis benchmark, renders in every format, captions, brand kit, cancel, exports, security (Linux, macOS, Windows).
  - `node test_browser.mjs [screenshot-dir]`: the real editor in Chromium via Playwright (needs `playwright` and a browser that plays H.264; set `REEL_DESK_BROWSER_CHANNEL=chrome` to use Google Chrome).
  - `python make_sample.py`: writes a 45-second sample with speech, music and an exactly timed SRT to `samples/`.
- CI: `.github/workflows/reel-desk.yml` runs the suites on Ubuntu and native Windows.

See `QA.md` for the latest verification record, `CHANGELOG.md` for history, `THIRD-PARTY.md` for components, and `LICENSE.txt` for terms.

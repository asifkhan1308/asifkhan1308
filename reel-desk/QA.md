# Reel Desk 1.0 verification record

Date: 2026-12-21. Build: 1.1.0. Environment: Linux (container), Python 3.13, FFmpeg 6.1.1, Node 22, Chromium (Playwright build, plays H.264).
Everything below was run against generated media. No third-party footage was used, and no test touches the network.

## Automated: `python test_smoke.py` (87 checks, about 15 s)

The test copies the app to a folder whose path contains spaces and non-ASCII characters, starts it through `Start-Reel-Desk.sh` (or `python app.py` on Windows) with a separate workspace, and drives the HTTP API.

| Area | What is checked |
|---|---|
| Static and health | Index, guide, JavaScript MIME type, CSP header; health reports ffmpeg, ffprobe, libx264, drawtext, libass, loudnorm |
| Security | Foreign `Host` rejected (DNS rebinding); POST without the app header, with a foreign `Origin`, or with `Sec-Fetch-Site: cross-site` rejected; path traversal not served |
| Import validation | 1-frame video ("at least 0.08 s"), corrupt file, audio-only file, wrong extension and empty upload rejected with plain-language messages; failed imports leave no files |
| Analysis benchmark | 20 s source: silence, voice-like signal, short gap, voice-like signal, steady tone, silence, plus a scene cut at 10 s. Silence, voice and steady bins are classified correctly; the pause between passages and the cut at 10 s are found |
| Suggestions | Signals: non-overlapping, inside the voice passages, each starting right after a measured pause, with "Measured:" reasons (no AI claims). Even: count. Transcript: refuses without a transcript, starts just before a sentence, keyword search finds the passage. Out-of-range targets rejected |
| Transcript | UTF-16 SRT and non-caption text rejected; SRT with French, em dash and Japanese imported intact; VTT download |
| Validation | Out-of-range clip, multi-line title, unknown aspect and malformed JSON rejected |
| Renders | 2 clips × (9:16, 1:1), burned box captions + sidecar SRT, Editorial look, even loudness: each output is 1080×1920 / 1080×1080 H.264 with AAC, duration within 0.2 s of the clip, SRT written |
| Delivery | Download has a Unicode filename (`filename*=UTF-8''`); byte ranges 206 (including suffix range) and 416 for an unsatisfiable range |
| Exports | CSV (BOM, Unicode titles) and JSON reports; ZIP holds 4 MP4 + 4 SRT + both reports and passes an integrity test |
| Brand kit | Non-PNG logo, bad accent colour and fake font rejected; PNG logo and TTF font stored |
| Portrait silent source | 4:5 and 16:9 at 720p (720×900, 1280×720), blur-fill, Noir, wrapped title, upper minimal captions, brand logo: rendered with no audio track |
| Phone footage | 90° display-matrix source reported as 360×640, rotated, mono; full-length clip renders with audio, 3.0 s |
| Boundaries | Clip below the 0.08 s minimum and captions without a transcript are refused before anything is queued |
| Cancel and cleanup | 4 queued/running renders cancelled; no partial files or temp folders left; deleting another project's export refused; export and project deletion remove files |
| Quit | Quit endpoint stops the process with exit code 0 |

## Automated: `node test_browser.mjs` (real Chromium, 1440×900 and 390×844)

Missing-FFmpeg setup banner; visible keyboard focus; corrupt import explained, no project opened; import of `Interview — résumé 東京.mp4` with background analysis; browser seek to 9.5 s with the transport following; Signals suggestions with reasons; dragging a clip's out-handle on the timeline (Alt, no snap) updates the clip and card; dragging the framing overlay moves the crop; N / Delete / ? shortcuts; SRT import, search, click + Shift-click passage → clip; 2-format render with burned captions and a Unicode title, both outputs load and play in the page; MP4 and ZIP downloads keep the Unicode names; brand kit save; project restored after reload; no horizontal overflow at 390 px; no page errors; Quit stops the app.

## Measured on the bundled sample (`samples/Reel-Desk-Sample.mp4`, espeak-ng speech)

Signals suggestions for targets 5 s (×5), 8 s (×3) and 12 s (×3): every clip starts right after a measured pause and ends on a pause of 0.95 s or longer (a sentence break, not a comma). Lengths stay within 0.7–1.4× the target, so a sentence is finished rather than cut to hit the length exactly.

## Release package

`python tools/build_release.py` builds `ETERNLDRAFT-Reel-Desk-1.1.0.zip` (38 files, about 1.9 MB, including the copy skill, including the sample video and SRT), writes a SHA-256 file, extracts the ZIP into a fresh folder, and runs `test_smoke.py` and `Start-Reel-Desk.sh --check` from that extracted copy. `.bat`/`.ps1` files are CRLF in the ZIP; `.sh`/`.command` carry executable bits.

## Visual checks (by eye, from rendered frames and screenshots)

- Titles and captions in Latin with accents, Japanese and Korean: correct glyphs (font fallback through fontconfig on Linux; YaHei, Yu Gothic, Meiryo and Malgun Gothic on Windows; Hiragino and Apple SD Gothic Neo on macOS).
- Caption placement avoids the title in the upper position; the logo corner reduces title width; safe-zone guides line up with the 9:16 preview.
- Editor at 1440×900 and 390×844; sales page at 1280 px and 390 px (no overflow).

## Optional transcription

With `faster-whisper` 1.2.1 installed in a virtual environment: `--check` reports it, `/api/state` lists the tiny/base/small models as not downloaded, and pressing Download fails cleanly with "The tiny model could not be downloaded. Check your internet connection…", because this environment blocks huggingface.co. **Actual transcription was not run here.** Verify it on a normal internet connection before advertising it as tested.

## Native Windows and macOS

- Windows: not run in this container. CI (`.github/workflows/reel-desk.yml`, `windows-latest`, Python 3.10, Chocolatey `ffmpeg-full`) runs `test_smoke.py`, runs `Start-Reel-Desk.bat --check` and requires "Ready.", parses `Install-FFmpeg.ps1`, and checks CRLF line endings. Double-clicking the `.bat`, the browser opening, and `Install-FFmpeg.bat` (winget) are still manual checks on a real PC.
- macOS: not run. The `.command` launcher and font paths follow macOS conventions but are unverified.
- Browsers: automated tests use Chromium. Firefox and Safari are not covered.

## Before selling

1. On a real Windows 10/11 PC: extract the ZIP, run Install-FFmpeg.bat, Start-Reel-Desk.bat, then import a phone video and an hour-long recording and render all four formats.
2. On a Mac: Start-Reel-Desk.command and one full render.
3. Test transcription with the tiny model on a normal connection.
4. Fill in and get legal review of `LICENSE.txt`; set the price, checkout link and support email on the sales page.
5. Decide on code signing. Unsigned scripts trigger SmartScreen/Gatekeeper prompts; the README explains them.
6. Upload `reel-desk-copy-skill.zip` to a Claude account as a custom skill and run it once on a real export.


## 1.1.0: Claude copy skill
- `test_smoke.py` (now 92 checks) adds: the JSON report numbers clips and carries their spoken words; `brief.py` reads a real export ZIP; `sheet.py` rejects over-long hooks, bad hashtags, unknown clips and missing clips without writing anything; it writes one CSV row per exported file and keeps Unicode in the Markdown sheet.
- End-to-end run on the bundled sample: import → SRT → transcript suggestions → 9:16 render → export ZIP → brief → copy written to the skill's rules → sheet checked and written. Kept as `skill/reel-desk-copy/examples/`.
- `build_release.py` also builds `reel-desk-copy-skill.zip` and checks its `SKILL.md` front matter.
- Not verified here: uploading the skill ZIP to a Claude account and running it there (no account access from this environment). Do this once before advertising the bonus.

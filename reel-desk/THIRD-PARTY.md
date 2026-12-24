# Third-party components

Reel Desk's own code (Python, HTML, CSS, JavaScript, icon) was written for this product and contains no third-party source code.

## Not included, installed separately by the user

| Component | Used for | License | Where it comes from |
|---|---|---|---|
| Python 3.10+ | Runs the app | PSF License | python.org, or the user's OS package manager |
| FFmpeg / FFprobe (full build: libx264, libass, drawtext/freetype) | Reading, measuring and rendering video | GPL or LGPL depending on the build (builds with libx264 are GPL) | Installed by the user, for example via `winget install Gyan.FFmpeg` (Install-FFmpeg.bat), Homebrew or apt |
| faster-whisper and its dependencies (optional) | Offline transcription | MIT (faster-whisper; dependencies have their own permissive licenses) | Installed by the user via Enable-Transcription (pip) |
| Whisper speech models, CTranslate2 conversions (optional) | Offline transcription | MIT (OpenAI Whisper weights) | Downloaded inside the app only when the user presses Download, from the model's public host (Hugging Face, Systran) |

Reel Desk calls FFmpeg as a separate program and does not link to it or redistribute it. If you redistribute Reel Desk *bundled with* an FFmpeg binary, you must meet that build's license terms (for GPL builds: provide the corresponding source and license text).

## Fonts

Reel Desk does not ship fonts. Titles and captions use fonts already installed on the user's computer (for example Arial, DejaVu Sans, Microsoft YaHei, Malgun Gothic, Noto Sans CJK), or a font the user adds to the brand kit. Users are responsible for having the right to use any font or logo they add.

## Test-only tools (not part of the product)

The automated browser test uses Playwright (Apache-2.0) with Chromium. The sample generator can use espeak-ng (GPL-3.0) if the developer has it installed; it is never bundled.

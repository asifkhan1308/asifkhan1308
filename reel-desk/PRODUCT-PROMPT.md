# Build ETERNLDRAFT Reel Desk
## Product thesis
Create an original local-first tool for freelance motion designers and editors. Turn one source video into several editable short-form cutdowns. Win on fast first passes, clearly controllable cuts, and no source upload. Standalone from KaatChat. Do not reproduce the code, branding, marketing copy, or third-party assets of the reference product.
## User flow
1. Open a local workspace. Pick a source, show codec/dimensions/duration/audio, and preview it. Keep the original unchanged.
2. Choose candidate count and target duration. Show ranges with timecodes and an honest reason for each suggestion. Allow manual in/out, rejection, and single or batch rendering.
3. Choose framing, a distinct visual preset, and optional title or clip-relative SRT. Preview the output and download each MP4 and a batch report.
4. Preserve source audio. Validate duration, size, codec, and decodeability before reporting success. Make missing dependencies and corrupt input actionable, without burying the editor in console logs.
## Version 0.1 contract
Windows-first distribution, Python local service and FFmpeg rendering, no cloud account or paid API. Bind only to loopback. Use 9:16 720p H.264 MP4 + AAC when applicable. Center crop and blur-fit. Three presets: clean, editorial, noir. Rules-based evenly spaced time ranges are a fallback, not editorial intelligence. Use bounded imports, safe temporaries, validated clip bounds, process timeouts, and argument arrays. Separate UI, analysis, render and export contract. Never install software without user intent. Avoid telemetry and remote fonts.
## Product expansion
- **0.2: transcript-first.** Optional downloadable offline Whisper model, editable SRT, language selection, sentence-aware cuts, semantic highlights with a rules-only fallback. Show why a cut was selected. Benchmark audible speech, pauses, music and silence separately.
- **0.3: editor controls.** Source and output timeline preview, keep/reject/reorder candidates and save the project; local brand kits, customizable safe zones, shortcut layer, multi-aspect variants, captions sidecar, progress and cancel. Add smart framing with an override.
- **0.4: story formats.** Original script-led scene layouts, chapter/thumbnail tools, beat-based cut recipes, optional voice and avatar adapters. Declare what uses a network/API and what does not. Never use an unlicensed asset or clone a voice without authorization.
- **Release candidate.** Add an installer only after signing/distribution decisions; check native Windows and documented platforms, clarify dependencies and commercial terms, ship sample projects and guidance. If adding NLE interchange, validate round-trips with the exact supported application versions before marketing it.
## Design
Minimal dark editing workspace, orange accent, legible timing controls and obvious import → suggest → review → export flow. Prioritize the video preview and candidate list over decorative metrics. Handle empty, busy, invalid and completed states. Keep all keyboard-visible focus states. Don't call anything AI if it merely distributes timestamps.
## QA and delivery criteria
Test Unicode/space paths, wide and vertical displays, portrait metadata, mono/stereo and silent inputs, corrupted and too-short inputs, range boundaries, captions, non-ASCII titles, output download and browser video seek. Simulate cross-site requests and reject them. Verify a clean extraction, reproduce tests from included fixtures or generators, and document native Windows checks separately. Deliver editable source, app ZIP, launch guide, demo MP4, and QA report. Don't claim parity, publish, or sell until verified.

# Kaatchat — status report (11 December 2026)

One repository holds both the software and the website: the editor in `kaatchat/` (Vite + React + TypeScript), the marketing site in `kaatchat/site/` (static HTML/CSS/JS), the desktop shell in `kaatchat/desktop/` (Electron), and the cloud schema in `kaatchat/supabase/`. A single Vercel build (`scripts/build-site.sh`) publishes the website at `/` and the editor at `/editor` (`/studio` redirects there).

## Phase 1 — cross-check

### Completed and working (verified by tests)
- **HyperFrames workspace — text to animation, After Effects style** (`#/p/<id>/hyperframes`, third tab of the Video | Motion | HyperFrames switch): describe an animation in a sentence and it becomes layers (built-in rules on this device, or your connected AI writing a scene that the same zod schema validates, with one repair round). Panels: Layers, a Viewer in the official `@hyperframes/player` (Apache-2.0), Effect Controls (transform with a stopwatch per property for keyframes, text, shape, timing, in/out animations, eases) and a Timeline (drag bars to move, edges to trim, keyframe diamonds, scrubbable ruler); undo/redo; a Code tab shows the HyperFrames composition (HTML + CSS + GSAP) the layers compile to, editable by hand. **Add to video** renders it on this device (WebM via Mediabunny) into a clip on the project's timeline. GSAP and the HyperFrames runtime are bundled (no CDN); the preview runs in `public/hyperframes/frame.html`, whose own policy allows the composition's inline script but no network. Limits: rendered clips are opaque (no alpha), and images, video, sound and web fonts inside hand-written code are not drawn. Tested in the desktop app too. (`src/engine/hfScene.ts`, `src/ai/hfScene.ts`, `src/ui/HyperFramesWorkspace.tsx`, `src/engine/hfRender.ts`)
- **One editor, two workspaces:** every project has a **Video | Motion** switch in the top bar. Motion is the After Effects-style compositor (layers, keyframes and easing, parenting, track mattes, blend modes, wiggle, time remapping, motion blur, GIF/MP4 export); each project keeps its own motion composition (`#/p/<id>/motion`), sized to the video's frame. `#/studio`, `#/motionlab` and `#/motionlab-v1` open the same Motion workspace; the older separate "Motion Design" tool was removed. (`src/ui/Workspace.tsx`, `src/ui/MotionWorkspace.tsx`)
- **Share for review in the video editor:** **Share** in the top bar makes a link (`#/review/k1.…`) that carries the edit — cuts, titles, captions, transcript through the edit, music placement — but never the footage. The reviewer page plays that structure over a placeholder frame and says why; comments pin to timecodes and optionally a spot on the frame, and go back as a link (`#/p/<id>/feedback/…`) that adds them to the editor's preview notes and lists them. Links carry a version number and the edit's timestamp; an older link is flagged as out of date (on the creator's device, where the edit lives). Deflate-compressed; links over 60 K characters are refused with a clear message, over 8 K get a warning. (`src/engine/review.ts`, `src/ui/ShareReview.tsx`, `src/ui/EditReview.tsx`)
- **Editor in the browser:** import, measurement (loudness, silence, beats, framing), trim/split/reorder, multi-sequence, undo/redo and versions, transcripts (local Whisper or .srt/.vtt), transcript-based cutting, filler-word and silence removal, captions in five styles with word highlight, music with ducking, motion text/shapes/logos, transitions and looks, brand kit, MP4/WebM export at every aspect with real progress, IndexedDB autosave and crash recovery.
- **AI:** built-in offline commands; Gemini, OpenAI, Claude and local AI with your own key; a one-minute key setup ("Give Ask a real AI brain").
- **Studio (motion graphics, `#/studio` in the editor):** keyframes, timeline, review links with timestamped comments, Hindi/Hinglish, cloud projects (Supabase with row-level security).
- **Desktop:** Electron app for Windows and macOS; installers on GitHub Releases (2.0.0-alpha.5) with SHA-256 checksums; the website links them.
- **Connect Claude (desktop app, from the next release):** Settings → Connect Claude gives a one-line setup for Claude Code and a config for the Claude desktop app. Claude then has fifteen tools: list, open, create and read projects; read the transcript in parts; edit; undo and redo its own steps; sequences; import media and subtitles; transcribe; see still frames (separate permission); export; and check background work. Tested with the real app and the real bridge, and `claude mcp list` reports it connected on Linux. Not yet tried on Windows or macOS, in the Claude desktop app, or with a full Claude conversation. (`desktop/connect.cjs`, `desktop/connect-bridge.cjs`, `src/connect/`, `src/ui/ConnectClaude.tsx`)
- **Website:** responsive, self-contained, no external requests; downloads read from `release.json`.

### Partial
- **Cloud sign-in in the desktop app:** email links and Google return to a web address, which cannot reach the app. The Cloud dialog says so there and opens the web editor instead.
- **Clip speed** (slow motion, speed-up) does not exist in the editor, so neither the person nor Claude can change it.
- **The Ask box cannot see the picture.** It works from text; only a connected Claude can be allowed still frames.
- **iOS export:** editing works in Safari; exporting depends on WebCodecs in the iOS version.
- **Overlapping clips of the same video** share one decoder (wrong frame when they play at the same moment).

### Fixed on 28 December 2026 (found by driving the editor the way Claude does)
- **Titles drifted when footage was cut.** Titles and graphics now stay on the footage they were placed on through every cut, trim, move and hook; a watermark always covers the whole edit. A title whose footage is all gone is kept at the cut and the plan says so. (`followClips` in `src/engine/timeline.ts`)
- **An edit made just before a reload was lost**, and a normal reload asked to "recover" work. The last save is now also written synchronously as the page leaves and finished on the next visit; the recovery question is kept for real crashes. Projects too large for the browser's localStorage still rely on the normal save. (`saveOnLeave` in `src/engine/persist.ts`)
- **Steps that did nothing were reported as done.** Ranges outside the edit and unknown clips are refused, amounts are the real ones, and a plan that changes nothing cannot be applied.
- **Claude replies:** a plan is found even when the text around it has braces; cut-off, overloaded and other failures are explained in plain words.

### Added on 29 December 2026 for editing with Claude
- **Missing commands:** Ask and Claude can now add clips from the media bin, change and remove titles, and add, change and remove music (`src/engine/commands/`).
- **Ask remembers the sitting:** earlier requests and what became of them go along with a new one, so "a bit shorter" works. Kept in memory only.
- **Ask is told about** titles, music, captions and everything in the media bin, not only the clips.
- **Long recordings:** a cloud AI now gets about three hours of transcript instead of about 48 minutes. When a transcript still does not fit, the plan says how far the AI read. (`transcriptText` in `src/ai/planner.ts`)

### Broken (found and fixed in this round)
- **"Add a title…" with a capital letter did nothing** in the built-in engine, and "a kinetic/lower third title" was not understood. Fixed, with tests.

### Desktop-only code that could leak into the browser
None. Platform code sits behind `src/platform/desktop.ts` (the adapter: keys, files, updates), which is `null` on the web; Electron APIs reach the page only through `desktop/preload.cjs`. The web bundle contains no `fs`, `child_process` or `ipcRenderer`. Media decode and encode use WebCodecs (Mediabunny) in both builds.

### Missing to ship
- **Live address:** the website and editor are live at **https://kaatchat.vercel.app** (editor at `/editor/`, `/studio` redirects there), deployed automatically from `main`. The old `kaatchat-website.vercel.app` project was removed; that address no longer resolves.
- **Supabase → Authentication → URL Configuration:** Site URL and Redirect URLs for `/editor/` (see `docs/CLOUD.md`).
- **Code signing:** Windows (Authenticode) and Apple notarisation, both paid.
- **Native iOS build:** needs a Mac with Xcode and an Apple Developer account (`docs/IOS.md`).

## Phases 2–4 — what changed in this round

| Area | Change | Files |
| --- | --- | --- |
| Website | Dark, high-contrast design; hero "Use it in your browser, or download the app." with **Launch Studio in Browser**, **Download for Windows**, **Get on iOS**; "Open this editor in your browser" on the product shot; **Browser or app?** comparison; **iPhone & iPad** install steps; **FAQ**; new nav. Existing sections and anchors (`#top`, `#features`, `#privacy`, `#download`) kept. | `site/index.html`, `site/site.css` |
| Routing | `/studio` and `/studio/*` → `/editor/`; `/editor` → `/editor/`; old `/app` paths redirect. Hash routing inside the editor, so a refresh never 404s. | `vercel.json`, `site/vercel.json` |
| Point / comment on the preview | **Comment** toggle on the preview: click a spot to pin a note at that moment; notes are listed with their timecodes; **Ask AI to do this** sends the note to Ask with where and when ("… (at 00:00:04:12, the top left of the frame)"). Kept per project in the browser. | `src/ui/PreviewNotes.tsx`, `src/ui/Editor.tsx`, `src/styles.css` |
| Blocks registry | New **Blocks** tab: 31 searchable ready-made blocks (transitions, looks, titles, captions, audio, clean-up, format). Each goes through Ask, so it is previewed and is one undo; titles ask for their text. A unit test proves every block plans valid commands with the built-in engine. | `src/ui/Blocks.tsx`, `src/ui/Studio.tsx`, `tests/unit/blocks.test.ts` |
| iOS | Installable from Safari: `apple-mobile-web-app-capable`, status-bar style, `apple-touch-icon` (180 px PNG), PNG manifest icons (192, 512, maskable), `viewport-fit=cover`, safe-area padding. Capacitor config (`com.asifkhan.kaatchat`) and Xcode steps. | `index.html`, `public/manifest.webmanifest`, `public/icon-*.png`, `src/styles.css`, `capacitor.config.json`, `docs/IOS.md` |
| Polish | Tabular numerals for timecodes and counters. | `src/styles.css`, `site/site.css` |
| AI key safety | A rejected replacement no longer turns a session-only key into a remembered one; on desktop an existing keychain key is never overwritten by an untested one. | `src/ai/keys.ts`, `src/ui/ConnectAI.tsx` |
| Docs | Supabase redirect URLs for `/editor/`. | `docs/CLOUD.md` |

## Phase 5 — verification (all exit code 0)

| Check | Command | Result |
| --- | --- | --- |
| Types | `npx tsc -b` | no errors |
| Lint | `npm run lint` | 0 errors (2 existing warnings in the older Motion Design module) |
| Unit | `npm test` | 310 passed, 1 skipped |
| End-to-end | `npx playwright test` | 78 passed, 3 skipped (by design), 0 failed |
| Desktop policy | `cd desktop && npm test` | 11 passed |
| Website + editor build | `sh scripts/build-site.sh` | site at `/`, editor at `/editor/`; no page errors; no horizontal overflow at 390 and 1440 px |

Not verified here: real iPhones and Safari, the Windows installer on a real machine, and Lighthouse scores.

## Not done, on purpose

- **Full HyperFrames-style rebuild of the editor layout.** The editor already has the agent panel beside the live preview, a floating top bar (name, undo/redo, Ask, export), aspect switching and a bottom timeline. Rebuilding it would risk the 78 passing workflows. This round added the missing workflows (point/comment, blocks) inside the existing layout.
- **Next.js migration.** The site is static and the editor is a Vite SPA; mounting the editor at `/editor` from the same deployment achieves "no iframe, same site" without a framework change.
- **Footage in review links.** Videos stay on the device; review links carry the edit only. Showing footage would need cloud media storage.

## Export overhaul (HandBrake-style output)

- One encoder (`src/engine/encode.ts`) for MP4, MOV, WebM, GIF, PNG/JPG stills and PNG sequences (ZIP).
- Presets: Fast/HQ 1080p, Super HQ 4K, Apple MOV, Discord 10 MB, WhatsApp 16 MB, Email 25 MB, Smallest (AV1), Web VP9, Looping GIF, Alpha WebM/PNG sequence, Loop 3×, PNG/JPG frame.
- Rate control: quality, target size (two-pass-free bitrate from duration) or fixed bitrate; audio on/off and kb/s; repeat count; GIF loop.
- Live size estimate. Transparency applies to motion graphics only; footage fills the frame, and the dialog says so.
- Tests: `tests/unit/encode.test.ts`, `tests/e2e/export-formats.spec.ts`.

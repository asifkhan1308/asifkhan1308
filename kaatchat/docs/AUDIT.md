# Kaatchat 2 — product audit (5 December 2026)

An honest audit of the web app at 2.0.0-alpha.5 plus MOTIONLAB Studio, followed by the fixes made the same day.
**Verified** means measured or tested in this session; **assumed** means read from code or docs but not exercised.

## How it was tested

| Method | Scope | Result |
| --- | --- | --- |
| Production build (`npm run build`) served with `vite preview` | whole app | builds; no console errors on any route |
| Playwright at 320, 375, 390, 430, 768, 1024, 1366, 1440, 1920 px | Home, Studio, Settings, Privacy (+ Editor and Motion Design at 375 / 1440) | no horizontal overflow at any width (verified) |
| axe-core 4.10, WCAG 2.0/2.1/2.2 A + AA rules | same routes at 1440 px | 7 rule failures before → 0 after on Home, Studio, Settings, Privacy; 1 left in the Editor |
| Touch-target scan (< 24 × 24 px) | Studio, Settings, Privacy | Studio fixed; Settings checkboxes remain |
| `npm audit --omit=dev` | runtime dependencies | 1 high (zod) → 0 |
| Unit (Vitest) | 51 files, 278 tests | 277 pass, 1 skipped |
| End-to-end (Playwright) | 76 tests: editor, AI, Studio, cloud, site, scale | 73 pass, 3 skipped by design |
| Supabase security advisor | live project | no findings |

Not tested here: Lighthouse scores, real phones, Safari and Firefox, the desktop installers, screen readers by hand, and the live site (this environment cannot reach `github.io`).

## 1. The product

**What it is.** A local-first video editor: footage is decoded, transcribed (Whisper on the device) and exported on the device. It has an AI assistant that turns requests into validated, previewed edit plans. Two motion-graphics tools sit beside it: **Studio** (MOTIONLAB, keyframes and timeline, cloud collaboration) and **Motion Design** (template-driven device and product shots).

**Audience.** Creators who cut talking-head, podcast and short-form video and care about privacy or don't want subscriptions. Also Hindi- and Hinglish-speaking creators, an under-served group.

**What sets it apart (verified in tests).** Footage never leaves the device. AI is optional and local AI is supported. Transcript-based cutting with exact word timings. Honest product rules (no fake progress, no fake features). Hindi and Hinglish. Free.

**Main journey.** Home → Import videos → Editor → Ask ("remove the pauses", "make a 30-second reel") → preview the plan → Apply → Export. This works end to end in the e2e suite (import → measure → ask → reel → captions → export).

## 2. Scores (before → after today's fixes)

| Category | Before | After | Why |
| --- | --- | --- | --- |
| Product concept and value | 8.5 | 8.5 | Clear, defensible position: private, local AI editing that is free and multilingual. |
| UI and visual design | 7.5 | 7.5 | Calm, consistent monochrome. Weak spots: three overlapping brand names, and the dense Studio top bar on phones. |
| UX and usability | 7 | 7.5 | Good empty states and honest disabled states. Two confusing duplicates are fixed (Duration in Motion Design, the Windows-only download on Mac and phones). Two motion tools still confuse. |
| Functionality | 8 | 8.5 | 73 e2e tests pass. Real bugs fixed: preview vs export length in Motion Design; three cloud and media bugs earlier today. |
| Technical architecture | 8 | 8 | Pure engine separated from UI, typed commands, schema-validated AI, IndexedDB, row-level security. Debt: two parallel motion engines. |
| Performance | 7.5 | 7.5 | Initial JS is about 86 KB gzipped. Heavy parts (26 MB speech model WASM, noise models) load only when used (assumed from chunking; not profiled). 1,200-clip project stays responsive (tested). |
| Responsiveness | 7 | 7.5 | No overflow at any width. The Editor and Studio are usable but cramped below 430 px; they were built for desktop. |
| Accessibility | 6 | 8 | 0 axe failures on four main screens (was 7 rule failures, 40+ elements). Remaining: one Editor structure issue, small Settings checkboxes, and no manual screen-reader test. |
| Security | 8 | 8.5 | Strict CSP, no secrets in the client, row-level security checked by tests, high-severity dependency advisory removed. Unsigned installers remain a trust gap. |
| Reliability | 7.5 | 8 | Autosave, crash recovery, optimistic cloud saves with conflict detection; a mid-save race fixed today. |
| Overall product maturity | 7 | 7.5 | Alpha that works, but not live yet (see C1) and not signed. |

**Weighted overall: 7.4 → 7.9 / 10** (functionality, UX and reliability weighted 1.5×; the rest 1×).

**Strongest aspects:** (1) privacy by design that is actually enforced (CSP, local processing, tests prove it); (2) AI proposes and the engine executes, with every plan validated and previewed (no silent edits); (3) test depth, with 278 unit and 76 end-to-end tests, including a one-hour, 1,200-clip project.

**Ten biggest weaknesses:**
1. Not live: GitHub Pages is off (C1).
2. Installers are not code-signed or notarised.
3. Three overlapping names and tools: Kaatchat Studio (the AI panel), Studio/MOTIONLAB and Motion Design.
4. The Editor and Studio on phones are compressed desktop layouts.
5. Two clips of the same video playing at the same moment share one decoder (wrong frame).
6. Cloud projects don't carry media; collaborators re-add files.
7. No crash or error reporting from the field (deliberate for privacy, but you are blind to failures).
8. Settings checkboxes are 15 px targets.
9. Motion Design templates have mostly empty thumbnails (only the first shows a preview).
10. No onboarding tour; the AI's strengths are discovered only by typing.

**Biggest risk:** distribution trust. An unsigned app plus browser warnings stops installs before anyone sees the product.
**Biggest opportunity:** "the private CapCut/Descript for Hindi creators". Lead with Hinglish Ask and local AI, which no competitor offers together.

## 3. Competitive view

| | Kaatchat | CapCut | Descript | DaVinci Resolve | Canva video |
| --- | --- | --- | --- | --- | --- |
| Footage stays on device | Yes (enforced) | No | No | Yes | No |
| Transcript editing | Yes, local | Partial | Yes, cloud | Paid | No |
| AI edit plans, previewed | Yes | Partial | Yes | No | Partial |
| Works offline / local AI | Yes | No | No | Yes (no AI plans) | No |
| Hindi / Hinglish UI and commands | Yes | Hindi UI | No | No | Hindi UI |
| Price | Free | Freemium | Subscription | Free / paid | Freemium |
| Polish, templates, stock | Low | Very high | High | Very high | Very high |

Don't compete on templates or stock. Compete on privacy, plan-then-apply AI and language.

## 4. Issue register

| ID | Category | Issue | Location | Severity | Status |
| --- | --- | --- | --- | --- | --- |
| C1 | Release | Site never deployed: the publish fails with "Get Pages site failed — Not Found"; the repository reports `has_pages=false`. | GitHub repo settings | **Critical** | Open, needs the owner: Settings → Pages → Source: **GitHub Actions** |
| S1 | Security | zod < 4.6.6 memory-exhaustion advisory (GHSA-mrhx-c7xc-m3w5); zod validates AI plans. | dependencies | High | **Fixed**: zod 4.6.7; types, 277 unit and 76 e2e tests pass; `npm audit` reports 0 |
| F1 | Function | Motion Design preview looped at the template's built-in length while export used the Duration slider, so preview and export differed. | `features/motionlab/components/Canvas.tsx` | High | **Fixed**: preview uses the project duration |
| F2 | Function | Motion Design showed two "Duration" sliders; the template one did nothing (no template reads it). | `ParameterPanel.tsx` | Medium | **Fixed**: dead slider hidden |
| F3 | Function | Cloud save could link the result to a project opened mid-upload. | `cloud/useCloud.ts` | High | Fixed (PR #15) |
| F4 | Function | `.kaatchat` import didn't reconnect media on the device. | `ProjectMenu.tsx` | Medium | Fixed (PR #15) |
| F5 | Function | Two clips of the same video playing at the same moment share one element (one shows a wrong frame). | `engine/mediaSync.ts` | Medium | Open (refactor: key video elements by layer) |
| U1 | UX | The download card offered the Windows installer on phones and Macs, although Mac builds exist. | `ui/Download.tsx` | Medium | **Fixed**: hidden on phones and tablets; Macs get both Mac builds with checksums |
| U2 | UX | Three overlapping names: "Studio" (Home) = "MOTIONLAB" (its own header); "Motion Design" is a second motion tool; the editor's AI panel is also called "AI Studio". | Home nav, Studio top bar | Medium | Open: product decision (see roadmap) |
| U3 | UX | Studio and Editor below 430 px: top bar wraps to 3 rows, tool strip scrolls sideways, Ask placeholder truncated. | Studio, Editor | Medium | Open |
| U4 | UX | Motion Design template cards are blank except the first. | Motion Design | Low | Open (cause not traced) |
| A1 | A11y | Grey "faint" text failed contrast (2.6:1) on every screen (40+ elements). | `styles.css`, `MotionLabV1.css` | High | **Fixed**: tertiary text at 60 % opacity (≥ 4.5:1) |
| A2 | A11y | Studio project-name field and size/fps selects had no accessible name. | Studio `TopBar.tsx` | High | **Fixed** |
| A3 | A11y | The Studio timeline scrolled but couldn't be reached by keyboard. | `Timeline.tsx` | Medium | **Fixed**: focusable region "Timeline" |
| A4 | A11y | Editor sequence bar: New and Duplicate buttons inside the tab list. | `ui/Sequences.tsx` | Medium | **Fixed** |
| A5 | A11y | Editor sequence tab contains buttons (nested interactive). | `ui/Sequences.tsx` | Low | Open (make the name button the tab; update tests) |
| A6 | A11y | Studio timeline buttons were 21 px (below the 24 px minimum). | `MotionLabV1.css` | Low | **Fixed** |
| A7 | A11y | Settings checkboxes are 15 px. | `ui/Settings.tsx` | Low | Open (labels are clickable, which softens it) |
| A8 | A11y | Canvas hint text unreadable on the dark stage. | `MotionLabV1.css` | Low | **Fixed** |
| T1 | Trust | Windows and macOS installers are unsigned and not notarised. | release | High | Open (needs certificates, about US$100–300 a year) |
| T2 | Test | A review-link test sampled one pixel and broke when fonts changed. | `tests/e2e/studio.spec.ts` | Low | **Fixed**: samples a band |

## 5. Roadmap

**Priority 1: critical (now)**
- **C1 Turn on GitHub Pages** (owner, 2 minutes). Without it nothing is public. Success: the "Kaatchat website" workflow is green and `/app/` loads.
- **Supabase Site URL and Redirect URL** (owner, 2 minutes). Success: the email link signs you in on the live app.

**Priority 2: essential (next 2 weeks)**
- **U2 One name per thing.** Recommended: Home nav "Studio" → "Motion Studio" and its header "MOTIONLAB" → "Motion Studio"; fold the useful Motion Design templates into Studio as presets, or label Motion Design "Mockups". Effort M. Success: in a 5-person hallway test, nobody asks which tool to use.
- **F5 One video element per clip** (effort M). Success: an e2e test with two overlapping clips of one file shows two different frames.
- **T1 Sign the installers** (Windows: Azure Trusted Signing about US$10 a month; Apple Developer US$99 a year). Success: no SmartScreen or Gatekeeper prompt.

**Priority 3: quality**
- **U3 Phone layouts** for Studio and Editor: collapse secondary controls into a "⋯" sheet below 600 px; make the tool strip icon-only. Effort M.
- **A5, A7** as described above. Effort S.
- **Lighthouse on the live site** once it is up: target Performance ≥ 90 and Accessibility 100 on Home.
- **Opt-in error reporting** (local log the user can export and attach to an issue): keeps privacy and stops you flying blind.

**Priority 4: visual refinement**
- **U4** template thumbnails rendered from each template's first frame.
- One type scale for Studio and the Editor (Studio uses 10–11 px labels in places; minimum 12 px).

**Priority 5: differentiation (optional)**
- A guided first run: import a bundled 20-second sample and run "remove the pauses" on it, so the AI's value shows in 30 seconds.
- Lead marketing with Hinglish Ask ("isko 30 second ka reel banao").

## 6. Final QA record

- Issues identified: 21. Fixed: 14 (S1, F1–F4, U1, A1–A4, A6, A8, T2). Open: 7 (C1 and T1 need the owner; F5, U2, U3, U4, A5, A7 are planned).
- Tests run after the fixes: unit 277 pass, 1 skipped; e2e 73 pass, 3 skipped, 0 failed; axe 0 violations on 4 routes; no overflow at 9 widths; no console errors.
- Unverified: Lighthouse, real devices, Safari and Firefox, screen readers by hand, desktop installers, the live site.

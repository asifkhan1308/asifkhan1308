// HyperFrames compositions (HTML + CSS + a GSAP timeline) inside the editor.
// https://github.com/heygen-com/hyperframes — Apache-2.0. A composition is an
// HTML page whose GSAP timeline is registered in window.__timelines under the
// id on its data-composition-id element. The official <hyperframes-player>
// plays it; Kaatchat renders it to a clip on this device.
//
// Local means local: GSAP and the HyperFrames runtime are served by Kaatchat
// itself, so a composition never loads them from a CDN.

export interface HfTemplate {
  id: string;
  name: string;
  html: (o: { width: number; height: number; text: string }) => string;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const shell = (id: string, w: number, h: number, css: string, body: string, script: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=${w}, height=${h}" />
<script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"></script>
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { width: ${w}px; height: ${h}px; overflow: hidden; background: #0d0d0f; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; }
#stage { position: relative; width: ${w}px; height: ${h}px; overflow: hidden; }
.clip { position: absolute; inset: 0; visibility: hidden; }
${css}
</style>
</head>
<body>
<div id="stage" data-composition-id="${id}" data-start="0" data-width="${w}" data-height="${h}">
${body}
</div>
<script>
var tl = gsap.timeline({ paused: true });
${script}
window.__timelines = window.__timelines || {};
window.__timelines["${id}"] = tl;
</script>
</body>
</html>
`;

export const HF_TEMPLATES: HfTemplate[] = [
  {
    id: 'title-card',
    name: 'Title card',
    html: ({ width: w, height: h, text }) =>
      shell(
        'title-card',
        w,
        h,
        `.title { display: flex; align-items: center; justify-content: center; }
.title h1 { color: #fff; font-size: ${Math.round(Math.min(w, h) * 0.11)}px; font-weight: 800; letter-spacing: -0.02em; opacity: 0; transform: translateY(40px); text-align: center; padding: 0 8%; }
.bar { position: absolute; left: 50%; top: 62%; width: 0; height: 6px; background: #fff; transform: translateX(-50%); }`,
        `<div id="title" class="clip title" data-start="0" data-duration="4" data-track-index="0"><h1>${esc(text)}</h1><div class="bar"></div></div>`,
        `tl.to("#title h1", { opacity: 1, y: 0, duration: 0.8, ease: "power3.out" }, 0.2);
tl.to("#title .bar", { width: "${Math.round(w * 0.18)}px", duration: 0.6, ease: "power2.out" }, 0.6);
tl.to("#title h1, #title .bar", { opacity: 0, duration: 0.5 }, 3.4);`,
      ),
  },
  {
    id: 'lower-third',
    name: 'Lower third',
    html: ({ width: w, height: h, text }) =>
      shell(
        'lower-third',
        w,
        h,
        `.lt { inset: auto auto 12% 6%; padding: 18px 28px; background: #fff; color: #111; border-radius: 10px; font-size: ${Math.round(Math.min(w, h) * 0.045)}px; font-weight: 700; transform-origin: left center; transform: scaleX(0); }
.lt span { display: inline-block; opacity: 0; }`,
        `<div id="lt" class="clip lt" data-start="0" data-duration="5" data-track-index="0"><span>${esc(text)}</span></div>`,
        `tl.to("#lt", { scaleX: 1, duration: 0.5, ease: "power3.out" }, 0.2);
tl.to("#lt span", { opacity: 1, duration: 0.4 }, 0.55);
tl.to("#lt", { opacity: 0, duration: 0.4 }, 4.5);`,
      ),
  },
  {
    id: 'kinetic-words',
    name: 'Kinetic words',
    html: ({ width: w, height: h, text }) => {
      const words = text.trim().split(/\s+/).slice(0, 12);
      return shell(
        'kinetic-words',
        w,
        h,
        `.words { display: flex; flex-wrap: wrap; align-content: center; justify-content: center; gap: 0.25em; padding: 0 8%; color: #fff; font-size: ${Math.round(Math.min(w, h) * 0.09)}px; font-weight: 900; text-transform: uppercase; }
.words b { display: inline-block; opacity: 0; transform: scale(1.6); }`,
        `<div id="words" class="clip words" data-start="0" data-duration="${(1 + words.length * 0.35 + 1).toFixed(2)}" data-track-index="0">${words.map((x) => `<b>${esc(x)}</b>`).join(' ')}</div>`,
        `tl.to("#words b", { opacity: 1, scale: 1, duration: 0.35, ease: "back.out(2)", stagger: 0.35 }, 0.3);
tl.to("#words", { opacity: 0, duration: 0.5 }, ${(0.5 + words.length * 0.35 + 0.8).toFixed(2)});`,
      );
    },
  },
];

/** The composition's frame size, from data-width / data-height (falls back to 1920×1080). */
export function compositionSize(html: string): { width: number; height: number } {
  const w = /data-width\s*=\s*["']?(\d{2,5})/.exec(html);
  const h = /data-height\s*=\s*["']?(\d{2,5})/.exec(html);
  const clamp = (n: number) => Math.min(3840, Math.max(16, n));
  return { width: clamp(w ? +w[1] : 1920), height: clamp(h ? +h[1] : 1080) };
}

/**
 * Ready a composition for the player: any GSAP or HyperFrames runtime it loads
 * (usually from a CDN) is replaced by Kaatchat's own copies, first in <head>.
 */
export function prepareComposition(html: string, urls: { gsap: string; runtime?: string }): string {
  // Drop any GSAP or runtime the page loads itself; ours go first in <head>.
  const out = html.replace(/<script\b[^>]*\bsrc\s*=\s*["'][^"']*(?:gsap|hyperframe\.runtime)[^"']*["'][^>]*>\s*<\/script>/gi, '');
  const tags = `<script src="${urls.gsap}"></script>${urls.runtime ? `<script src="${urls.runtime}"></script>` : ''}`;
  // Head first, so GSAP exists before the composition's own scripts run.
  if (/<head[^>]*>/i.test(out)) return out.replace(/<head[^>]*>/i, (m) => m + tags);
  return tags + out;
}

/** External http(s) resources a composition still loads (shown to the user, never fetched silently). */
export function externalResources(html: string, ownOrigin: string): string[] {
  const found = new Set<string>();
  for (const m of html.matchAll(/\b(?:src|href)\s*=\s*["'](https?:\/\/[^"']+)["']/gi)) if (!m[1].startsWith(ownOrigin)) found.add(m[1]);
  for (const m of html.matchAll(/url\(\s*["']?(https?:\/\/[^"')]+)/gi)) if (!m[1].startsWith(ownOrigin)) found.add(m[1]);
  return [...found];
}

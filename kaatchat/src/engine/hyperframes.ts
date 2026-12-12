// HyperFrames compositions (HTML + CSS + a GSAP timeline) inside the editor.
// https://github.com/heygen-com/hyperframes — Apache-2.0. A composition is an
// HTML page whose GSAP timeline is registered in window.__timelines under the
// id on its data-composition-id element. The official <hyperframes-player>
// plays it; Kaatchat renders it to a clip on this device.
//
// Local means local: GSAP and the HyperFrames runtime are served by Kaatchat
// itself, so a composition never loads them from a CDN.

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

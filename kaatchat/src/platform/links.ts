// Addresses that leave the app. The desktop app's own address (kaatchat://)
// opens nowhere else, so its links point at the editor on the web.

import { isDesktop } from './desktop';

export const WEB_EDITOR = 'https://kaatchat.vercel.app/editor/';

/** Absolute link for a hash route: this same app, or the web editor on desktop. */
export function appLink(hash: string): string {
  return `${isDesktop ? WEB_EDITOR : `${location.origin}${location.pathname}${location.search}`}#${hash}`;
}

/** The route inside a review or feedback link someone pasted, or null. */
export function reviewRoute(text: string): string | null {
  const m = /#(\/(?:review|studio\/feedback|p\/[A-Za-z0-9_-]{1,64}\/feedback)\/[A-Za-z0-9._%-]+)$/.exec(text.replace(/\s+/g, ''));
  return m ? m[1] : null;
}

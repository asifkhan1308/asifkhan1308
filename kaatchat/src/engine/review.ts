// "Share for review" for the video editor — no server, and no footage.
//
// Kaatchat keeps videos on this device, so a review link carries the EDIT
// only: the cuts (clip names and timings), titles, captions, the transcript as
// it plays through the edit, and music placement. The reviewer page shows that
// structure over a timeline with a placeholder where the footage would be.
//
//   #/review/<code>                   reviewer page (code starts with "k1.")
//   #/p/<projectId>/feedback/<code>   the reviewer's comments, back to the editor
//
// <code> = "k1." + base64url(deflate-raw(JSON)). The "k" keeps these apart
// from MOTIONLAB Studio links ("1."), which share the #/review route.

import { sequenceDuration, clipStarts, clipLength } from './timeline';
import { captionCues } from './transcript';
import type { AspectId, EditView, ProjectIndex } from './types';

export const PREFIX = 'k1.';
/** Above this many characters some chat apps and email clients cut links. */
export const LONG_LINK = 8000;
/** Hard limit: past this a link is refused (browsers, chat apps and mail all start to break). */
export const MAX_LINK = 60_000;

export class LinkTooLargeError extends Error {
  constructor(public chars: number) {
    super(
      `This edit is too large for a review link (${Math.ceil(chars / 1000)} K characters; the limit is ${MAX_LINK / 1000} K). ` +
        'A long transcript is the usual cause: share a shorter sequence, or export an MP4 and send that instead.',
    );
    this.name = 'LinkTooLargeError';
  }
}

// ---------------------------------------------------------------- codec

async function deflate(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
async function inflate(bytes: Uint8Array): Promise<string> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).text();
}
function toB64url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

async function pack(value: unknown): Promise<string> {
  const code = PREFIX + toB64url(await deflate(JSON.stringify(value)));
  if (code.length > MAX_LINK) throw new LinkTooLargeError(code.length);
  return code;
}
async function unpack(raw: string): Promise<unknown> {
  let c = raw.trim();
  try {
    c = decodeURIComponent(c);
  } catch {
    /* already decoded */
  }
  if (!c.startsWith(PREFIX)) throw new Error('This isn’t a Kaatchat review link, or it was made by a newer version of Kaatchat.');
  if (c.length > MAX_LINK + 1000) throw new LinkTooLargeError(c.length);
  try {
    return JSON.parse(await inflate(fromB64url(c.slice(PREFIX.length))));
  } catch {
    throw new Error('This link is incomplete or damaged — ask for it to be sent again.');
  }
}

// ---------------------------------------------------------------- the edit, without footage

export interface ReviewClip {
  name: string; // the source file's name
  kind: 'video' | 'image' | 'audio';
  start: number; // timeline seconds
  dur: number;
  in: number; // source seconds (so "from 00:12 of interview.mp4")
  transition?: string;
}
export interface ReviewTitle {
  text: string;
  start: number;
  dur: number;
  x: number; // 0..1 centre
  y: number;
}
export interface ReviewLine {
  start: number;
  end: number;
  text: string;
}
export interface ReviewMusic {
  name: string;
  start: number;
  dur: number;
}

export interface ReviewPackage {
  kind: 'kaatchat-review';
  /** Edit revision: the project's last-change time when the link was made. */
  rev: number;
  /** Share count for this project on the creator's device: "version 3". */
  n: number;
  sharedAt: number;
  projectId: string;
  projectName: string;
  sequenceName: string;
  aspect: AspectId;
  fps: number;
  duration: number;
  clips: ReviewClip[];
  titles: ReviewTitle[];
  captions: { enabled: boolean; style: string };
  transcript: ReviewLine[];
  music: ReviewMusic[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The edit as a reviewer sees it: structure and words, never media bytes, URLs or thumbnails. */
export function buildPackage(doc: EditView, index: ProjectIndex, meta: { projectId: string; rev: number; n: number; sharedAt?: number }): ReviewPackage {
  const starts = clipStarts(doc.clips);
  const lines = captionCues({ ...doc, captions: { ...doc.captions, maxWords: 14 } }, index).map((c) => ({
    start: r2(c.start),
    end: r2(c.end),
    text: c.words.map((w) => w.text.trim()).filter(Boolean).join(' '),
  }));
  return {
    kind: 'kaatchat-review',
    rev: meta.rev,
    n: meta.n,
    sharedAt: meta.sharedAt ?? Date.now(),
    projectId: meta.projectId,
    projectName: doc.projectName,
    sequenceName: doc.name,
    aspect: doc.aspect,
    fps: doc.fps,
    duration: r2(sequenceDuration(doc.clips)),
    clips: doc.clips.map((c, i) => {
      const a = doc.assets[c.assetId];
      return {
        name: a?.name ?? 'Missing media',
        kind: a?.kind ?? 'video',
        start: r2(starts[i]),
        dur: r2(clipLength(c)),
        in: r2(c.in),
        ...(c.transition ? { transition: c.transition.kind } : {}),
      };
    }),
    titles: doc.overlays
      .filter((o) => o.kind === 'text' && o.text?.trim())
      .map((o) => ({ text: o.text!.trim().slice(0, 500), start: r2(o.start), dur: r2(o.duration), x: r2(o.x), y: r2(o.y) })),
    captions: { enabled: doc.captions.enabled, style: doc.captions.style },
    transcript: lines.filter((l) => l.text),
    music: doc.audio.map((a) => ({ name: doc.assets[a.assetId]?.name ?? 'Music', start: r2(a.start), dur: r2(a.out - a.in) })),
  };
}

export async function encodeReview(p: ReviewPackage): Promise<string> {
  return pack(p);
}

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown, max: number, d = '') => (typeof v === 'string' ? v.slice(0, max) : d);
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

export async function decodeReview(code: string): Promise<ReviewPackage> {
  const p = (await unpack(code)) as Record<string, unknown>;
  if (!p || p.kind !== 'kaatchat-review' || typeof p.projectId !== 'string') throw new Error('This isn’t a Kaatchat review link.');
  const aspect = (['16:9', '9:16', '1:1', '4:5'] as const).find((a) => a === p.aspect) ?? '16:9';
  const cap = (p.captions ?? {}) as Record<string, unknown>;
  // Everything is shown as plain text, never HTML; clamp sizes anyway.
  return {
    kind: 'kaatchat-review',
    rev: num(p.rev),
    n: Math.max(1, Math.floor(num(p.n, 1))),
    sharedAt: num(p.sharedAt),
    projectId: p.projectId.slice(0, 64),
    projectName: str(p.projectName, 120, 'Untitled'),
    sequenceName: str(p.sequenceName, 120),
    aspect,
    fps: Math.min(120, Math.max(1, num(p.fps, 30))),
    duration: Math.max(0, num(p.duration)),
    clips: arr(p.clips).map((c) => ({
      name: str(c.name, 200, 'Clip'),
      kind: c.kind === 'image' || c.kind === 'audio' ? c.kind : 'video',
      start: Math.max(0, num(c.start)),
      dur: Math.max(0, num(c.dur)),
      in: Math.max(0, num(c.in)),
      ...(typeof c.transition === 'string' ? { transition: c.transition.slice(0, 20) } : {}),
    })),
    titles: arr(p.titles).map((o) => ({ text: str(o.text, 500), start: num(o.start), dur: Math.max(0, num(o.dur)), x: num(o.x, 0.5), y: num(o.y, 0.5) })),
    captions: { enabled: cap.enabled === true, style: str(cap.style, 20, 'minimal') },
    transcript: arr(p.transcript).map((l) => ({ start: num(l.start), end: num(l.end), text: str(l.text, 1000) })),
    music: arr(p.music).map((m) => ({ name: str(m.name, 200, 'Music'), start: num(m.start), dur: Math.max(0, num(m.dur)) })),
  };
}

// ---------------------------------------------------------------- feedback, back to the editor

export interface ReviewComment {
  id: string;
  t: number; // timeline seconds
  /** Optional spot on the frame, 0..1. */
  x?: number;
  y?: number;
  text: string;
  author: string;
  at: number;
}

export interface Feedback {
  kind: 'kaatchat-feedback';
  projectId: string;
  projectName: string;
  /** Which version of the edit the reviewer saw. */
  rev: number;
  n: number;
  comments: ReviewComment[];
}

export async function encodeFeedback(f: Omit<Feedback, 'kind'>): Promise<string> {
  return pack({ ...f, kind: 'kaatchat-feedback' });
}

export async function decodeFeedback(code: string): Promise<Feedback> {
  const f = (await unpack(code)) as Record<string, unknown>;
  if (!f || f.kind !== 'kaatchat-feedback' || typeof f.projectId !== 'string' || !Array.isArray(f.comments))
    throw new Error('This isn’t a Kaatchat feedback link.');
  const unit = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : undefined);
  const comments = arr(f.comments)
    .filter((c) => typeof c.text === 'string' && c.text.trim() && Number.isFinite(c.t) && typeof c.id === 'string')
    .slice(0, 500)
    .map((c) => {
      const x = unit(c.x);
      const y = unit(c.y);
      return {
        id: (c.id as string).slice(0, 40),
        t: Math.max(0, c.t as number),
        ...(x !== undefined && y !== undefined ? { x, y } : {}),
        text: (c.text as string).trim().slice(0, 2000),
        author: typeof c.author === 'string' && c.author.trim() ? c.author.trim().slice(0, 60) : 'Reviewer',
        at: num(c.at, Date.now()),
      };
    });
  return { kind: 'kaatchat-feedback', projectId: f.projectId.slice(0, 64), projectName: str(f.projectName, 120), rev: num(f.rev), n: Math.max(1, Math.floor(num(f.n, 1))), comments };
}

// ---------------------------------------------------------------- versions

export interface ShareRecord {
  n: number;
  rev: number;
  at: number;
}

/**
 * The version number for a new link: the same as the last link when the edit
 * has not changed since, otherwise one more.
 */
export function nextVersion(history: readonly ShareRecord[], rev: number): number {
  const last = history[history.length - 1];
  if (!last) return 1;
  return last.rev === rev ? last.n : last.n + 1;
}

export type Staleness =
  | { stale: false }
  | { stale: true; reason: 'edited'; latestN?: number }
  | { stale: true; reason: 'newer-link'; latestN: number };

/**
 * Is a link (made at edit revision `rev`, version `n`) out of date? Known only
 * where the project lives: `currentRev` is the edit's last-change time there,
 * `history` the links made from it.
 */
export function staleness(link: { rev: number; n: number }, currentRev: number | null, history: readonly ShareRecord[]): Staleness {
  const latest = history.reduce((m, h) => Math.max(m, h.n), 0);
  if (latest > link.n) return { stale: true, reason: 'newer-link', latestN: latest };
  if (currentRev !== null && currentRev > link.rev) return { stale: true, reason: 'edited', ...(latest ? { latestN: latest } : {}) };
  return { stale: false };
}

const sharesKey = (projectId: string) => `kaatchat.shares.${projectId}`;

export function shareHistory(projectId: string): ShareRecord[] {
  try {
    const v = JSON.parse(localStorage.getItem(sharesKey(projectId)) ?? '[]') as ShareRecord[];
    return Array.isArray(v) ? v.filter((r) => Number.isFinite(r?.n) && Number.isFinite(r?.rev)) : [];
  } catch {
    return [];
  }
}

export function recordShare(projectId: string, rec: ShareRecord) {
  const h = shareHistory(projectId).filter((r) => r.n !== rec.n);
  h.push(rec);
  try {
    localStorage.setItem(sharesKey(projectId), JSON.stringify(h.slice(-50)));
  } catch {
    /* storage blocked: the version number restarts next time */
  }
}

/** Absolute link for a hash route on this same app. */
export function appLink(hash: string): string {
  return `${location.origin}${location.pathname}${location.search}#${hash}`;
}

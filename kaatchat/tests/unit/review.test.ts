// Share for review (video editor): the link carries the edit, never the footage.
import { describe, expect, it } from 'vitest';
import { asset, clip, doc } from './helpers';
import type { EditView, ProjectIndex, Transcript } from '../../src/engine/types';
import {
  LinkTooLargeError,
  MAX_LINK,
  LONG_LINK,
  buildPackage,
  decodeFeedback,
  decodeReview,
  encodeFeedback,
  encodeReview,
  nextVersion,
  staleness,
} from '../../src/engine/review';

function transcript(words: [number, number, string][]): Transcript {
  return { model: 't', language: 'en', createdAt: 0, segments: [{ t0: words[0][0], t1: words[words.length - 1][1], text: words.map((w) => w[2]).join(' '), words: words.map(([t0, t1, text]) => ({ t0, t1, text })) }] };
}

function sample(): { view: EditView; index: ProjectIndex } {
  const a = asset('interview', 30);
  const b = asset('broll', 10, { name: 'city.mov' });
  const view: EditView = {
    ...doc([clip('c1', 'interview', 2, 6), { ...clip('c2', 'broll', 0, 3), transition: { kind: 'dissolve', duration: 0.5 } }], [a, b]),
    projectName: 'Launch video',
    overlays: [
      { id: 'o1', kind: 'text', name: 'Title', start: 0.5, duration: 2, x: 0.5, y: 0.2, scale: 1, rotation: 0, opacity: 1, keyframes: [], animIn: 'fade', animOut: 'fade', animDuration: 0.3, text: 'Launch Day' },
      { id: 'o2', kind: 'shape', name: 'Box', start: 0, duration: 1, x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1, keyframes: [], animIn: 'none', animOut: 'none', animDuration: 0 },
    ],
  };
  // "hello" falls before the clip's in-point and is cut out of the edit.
  const index: ProjectIndex = { interview: { transcript: transcript([[0, 1, 'hello'], [2.5, 3, 'We'], [3, 3.4, 'launch'], [3.4, 4, 'today.']]), thumbs: [{ t: 0, url: 'data:image/jpeg;base64,AAAA' }] } };
  return { view, index };
}

describe('review links (video editor)', () => {
  it('round-trips the edit through a compact, URL-safe link', async () => {
    const { view, index } = sample();
    const pkg = buildPackage(view, index, { projectId: 'p1', rev: 1234, n: 2, sharedAt: 99 });
    const code = await encodeReview(pkg);
    expect(code).toMatch(/^k1\.[A-Za-z0-9_-]+$/);
    expect(code.length).toBeLessThan(LONG_LINK);
    const back = await decodeReview(code);
    expect(back).toEqual(pkg);
    expect(back.duration).toBe(7);
    expect(back.clips.map((c) => [c.name, c.start, c.dur, c.in])).toEqual([['interview.mp4', 0, 4, 2], ['city.mov', 4, 3, 0]]);
    expect(back.clips[1].transition).toBe('dissolve');
    expect(back.titles).toEqual([{ text: 'Launch Day', start: 0.5, dur: 2, x: 0.5, y: 0.2 }]);
    // The transcript follows the edit: timeline times, cut words gone.
    expect(back.transcript).toEqual([{ start: 0.5, end: 2, text: 'We launch today.' }]);
  });

  it('never carries media: no bytes, URLs or thumbnails', async () => {
    const { view, index } = sample();
    const json = JSON.stringify(await decodeReview(await encodeReview(buildPackage(view, index, { projectId: 'p1', rev: 1, n: 1 }))));
    expect(json).not.toMatch(/data:|blob:|base64|https?:/);
  });

  it('refuses links that are too large, with a clear message', async () => {
    const { view } = sample();
    // Random words do not compress: a huge transcript blows past the limit.
    const words: [number, number, string][] = [];
    for (let i = 0; i < 40_000; i++) words.push([i * 0.1, i * 0.1 + 0.05, Math.random().toString(36).slice(2, 10)]);
    const big: EditView = { ...view, clips: [clip('c1', 'interview', 0, 4000)], assets: { interview: asset('interview', 4000) } };
    const pkg = buildPackage(big, { interview: { transcript: transcript(words) } }, { projectId: 'p1', rev: 1, n: 1 });
    const err = await encodeReview(pkg).catch((e) => e);
    expect(err).toBeInstanceOf(LinkTooLargeError);
    expect(err.message).toMatch(/too large for a review link .*limit is 60 K/);
    await expect(decodeReview('k1.' + 'A'.repeat(MAX_LINK + 2000))).rejects.toThrow(/too large/);
  });

  it('rejects damaged, foreign and Studio links', async () => {
    const { view, index } = sample();
    const code = await encodeReview(buildPackage(view, index, { projectId: 'p1', rev: 1, n: 1 }));
    await expect(decodeReview(code.slice(0, code.length / 2))).rejects.toThrow(/incomplete or damaged/);
    await expect(decodeReview('1.abc')).rejects.toThrow(/isn’t a Kaatchat review link/);
    await expect(decodeFeedback(code)).rejects.toThrow(/feedback link/);
  });

  it('round-trips feedback with optional spots and sanitises it', async () => {
    const code = await encodeFeedback({
      projectId: 'p1',
      projectName: 'Launch video',
      rev: 1234,
      n: 2,
      comments: [
        { id: 'a', t: 1.5, x: 0.2, y: 0.9, text: 'Logo <b>bigger</b>', author: 'Sam', at: 5 },
        { id: 'b', t: -3, text: 'x'.repeat(5000), author: '', at: 6 },
        { id: 'c', t: 2, x: 7, text: 'half a spot', author: 'Ann', at: 7 },
        { id: 4, t: 'soon', text: 'bad' } as never,
      ],
    });
    expect(code.startsWith('k1.')).toBe(true);
    const f = await decodeFeedback(code);
    expect(f).toMatchObject({ projectId: 'p1', rev: 1234, n: 2 });
    expect(f.comments).toHaveLength(3);
    expect(f.comments[0]).toMatchObject({ t: 1.5, x: 0.2, y: 0.9, text: 'Logo <b>bigger</b>', author: 'Sam' });
    expect(f.comments[1]).toMatchObject({ t: 0, author: 'Reviewer' });
    expect(f.comments[1].text).toHaveLength(2000);
    expect(f.comments[2].x).toBeUndefined(); // a spot needs both x and y
  });
});

describe('review link versions', () => {
  it('numbers links: same edit, same version; changed edit, next version', () => {
    expect(nextVersion([], 10)).toBe(1);
    expect(nextVersion([{ n: 1, rev: 10, at: 0 }], 10)).toBe(1);
    expect(nextVersion([{ n: 1, rev: 10, at: 0 }], 20)).toBe(2);
  });

  it('flags an older link as out of date', () => {
    const history = [{ n: 1, rev: 10, at: 0 }, { n: 2, rev: 20, at: 1 }];
    expect(staleness({ rev: 20, n: 2 }, 20, history)).toEqual({ stale: false });
    expect(staleness({ rev: 10, n: 1 }, 20, history)).toEqual({ stale: true, reason: 'newer-link', latestN: 2 });
    expect(staleness({ rev: 20, n: 2 }, 25, history)).toEqual({ stale: true, reason: 'edited', latestN: 2 });
    // Away from the creator's device nothing is known: no false alarm.
    expect(staleness({ rev: 10, n: 1 }, null, [])).toEqual({ stale: false });
  });
});

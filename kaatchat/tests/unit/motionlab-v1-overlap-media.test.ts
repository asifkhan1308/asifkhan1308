import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useV1 } from '../../src/features/motionlab-v1/store';
import { defaultProject } from '../../src/features/motionlab-v1/engine/defaults';
import { elementFor, neededMediaKeys, overlappingVideoLayers, type MediaEl } from '../../src/features/motionlab-v1/engine/mediaSlots';
import { seekMediaForExport, syncPreviewMedia } from '../../src/features/motionlab-v1/engine/mediaSync';
import type { Asset, MediaLayer } from '../../src/features/motionlab-v1/types';

const st = () => useV1.getState();
const video: Asset = { id: 'v1', kind: 'video', name: 'v.mp4', mime: 'video/mp4', width: 640, height: 360, duration: 10, url: 'blob:v' };
const other: Asset = { ...video, id: 'v2', name: 'w.mp4', url: 'blob:w' };
const audio: Asset = { ...video, id: 'a1', kind: 'audio', name: 'a.mp3', mime: 'audio/mpeg', width: 0, height: 0, url: 'blob:a' };
const layers = () => st().project.layers as MediaLayer[];

function add(asset: Asset, startTime: number, duration: number, sourceIn: number): string {
  const id = st().addMediaLayer(asset);
  st().patchLayer(id, { startTime, duration, sourceIn, sourceOut: sourceIn + duration });
  return id;
}

/** A video element stand-in: records the time it was told to show. mediaSync
 *  tells videos from images with instanceof, so it stands in for the global. */
class FakeVideo extends EventTarget {
  currentTime = 0; paused = true; muted = true; volume = 1; playbackRate = 1; readyState = 4;
  pause() { this.paused = true; }
  play() { this.paused = false; return Promise.resolve(); }
}
const fakeVideo = () => new FakeVideo() as unknown as HTMLVideoElement & FakeVideo;
vi.stubGlobal('HTMLVideoElement', FakeVideo);

beforeEach(() => {
  st().replaceProject({ ...defaultProject(), composition: { ...defaultProject().composition, duration: 30 } });
  st().addAsset(video);
  st().addAsset(other);
  st().addAsset(audio);
});

describe('overlapping layers of one video', () => {
  it('a split clip (no overlap) shares one element: no extra decoders', () => {
    add(video, 0, 4, 0);
    add(video, 4, 4, 4);
    expect(overlappingVideoLayers(st().project.layers, st().project.assets)).toEqual([]);
  });

  it('only the layer that collides gets its own element; audio and other videos never do', () => {
    const a = add(video, 0, 6, 0);
    const b = add(video, 2, 6, 5);   // overlaps a
    const c = add(video, 7, 2, 1);   // starts after a ends, b still running: reuses a's slot
    add(other, 0, 6, 0);
    add(audio, 0, 6, 0);
    const extra = overlappingVideoLayers(st().project.layers, st().project.assets).map((l) => l.id);
    expect(extra).toEqual([b]);
    expect(extra).not.toContain(a);
    expect(extra).not.toContain(c);
    expect(neededMediaKeys(st().project.layers, st().project.assets)).toEqual(['v1', 'v2', 'a1', b]);
  });

  it('three at once need two private elements', () => {
    add(video, 0, 6, 0);
    const b = add(video, 1, 6, 0);
    const c = add(video, 2, 6, 0);
    expect(overlappingVideoLayers(st().project.layers, st().project.assets).map((l) => l.id).sort()).toEqual([b, c].sort());
  });

  it('each overlapping layer is seeked to its own source frame (preview paused, and export)', async () => {
    const a = add(video, 0, 6, 0);       // at t=3 shows source 3
    const b = add(video, 2, 6, 5);       // at t=3 shows source 6
    const shared = fakeVideo();
    const own = fakeVideo();
    const mediaBy = new Map<string, MediaEl>([['v1', shared], [b, own]]);
    expect(elementFor(mediaBy, layers().find((l) => l.id === a)!)).toBe(shared);
    expect(elementFor(mediaBy, layers().find((l) => l.id === b)!)).toBe(own);

    syncPreviewMedia(st().project, 3, mediaBy, false);
    expect(shared.currentTime).toBeCloseTo(3);
    expect(own.currentTime).toBeCloseTo(6);

    shared.currentTime = 0; own.currentTime = 0;
    const done = seekMediaForExport(st().project, 3, mediaBy);
    queueMicrotask(() => { shared.dispatchEvent(new Event('seeked')); own.dispatchEvent(new Event('seeked')); });
    await done;
    expect(shared.currentTime).toBeCloseTo(3);
    expect(own.currentTime).toBeCloseTo(6);
  });

  it('a layer that is not active pauses its element; the playing one keeps playing', () => {
    const a = add(video, 0, 2, 0);
    const b = add(video, 1, 6, 0);
    const shared = fakeVideo();
    const own = fakeVideo();
    const mediaBy = new Map<string, MediaEl>([['v1', shared], [b, own]]);
    syncPreviewMedia(st().project, 1.5, mediaBy, true);
    expect(shared.paused).toBe(false);
    expect(own.paused).toBe(false);
    syncPreviewMedia(st().project, 4, mediaBy, true);   // a has ended
    expect(shared.paused).toBe(true);
    expect(own.paused).toBe(false);
    expect(layers().some((l) => l.id === a)).toBe(true);
  });
});

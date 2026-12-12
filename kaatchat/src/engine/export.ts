// Export: decode, compose and encode on this device. Progress is the number
// of frames actually encoded out of the total.

import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { CONTAINERS, encodeFrames, type EncodeResult, type FrameSource, type OutputSettings } from './encode';
import type { AspectId, Clip, EditView, ProjectIndex } from './types';
import { ASPECTS } from './types';
import { clipLength, clipStarts, locate, sequenceDuration } from './timeline';
import { drawCaption, drawClipFrame, CAPTION_FONT } from './render';
import { drawOverlay, drawTransition, overlaysAt, transitionWindows } from './motion';
import { captionCues, cueAt } from './transcript';
import { TimelineMixer } from './mixer';
import type { JobControl } from './jobs';
import { media } from './media';

export interface ExportPreset {
  id: string;
  group: 'Instagram' | 'YouTube' | 'TikTok' | 'Project' | 'Custom';
  label: string;
  width: number;
  height: number;
  aspect?: AspectId;
}

export const EXPORT_PRESETS: ExportPreset[] = [
  { id: 'ig-reel', group: 'Instagram', label: 'Reel 1080p', width: 1080, height: 1920, aspect: '9:16' },
  { id: 'ig-reel-4k', group: 'Instagram', label: 'Reel 4K', width: 2160, height: 3840, aspect: '9:16' },
  { id: 'ig-feed', group: 'Instagram', label: 'Feed 4:5', width: 1080, height: 1350, aspect: '4:5' },
  { id: 'ig-square', group: 'Instagram', label: 'Square', width: 1080, height: 1080, aspect: '1:1' },
  { id: 'ig-story', group: 'Instagram', label: 'Story', width: 1080, height: 1920, aspect: '9:16' },
  { id: 'yt-shorts', group: 'YouTube', label: 'Shorts 1080p', width: 1080, height: 1920, aspect: '9:16' },
  { id: 'yt-shorts-4k', group: 'YouTube', label: 'Shorts 4K', width: 2160, height: 3840, aspect: '9:16' },
  { id: 'yt-1080', group: 'YouTube', label: '1080p', width: 1920, height: 1080, aspect: '16:9' },
  { id: 'yt-1440', group: 'YouTube', label: '1440p', width: 2560, height: 1440, aspect: '16:9' },
  { id: 'yt-4k', group: 'YouTube', label: '4K', width: 3840, height: 2160, aspect: '16:9' },
  { id: 'tt-1080', group: 'TikTok', label: '1080p', width: 1080, height: 1920, aspect: '9:16' },
  { id: 'tt-4k', group: 'TikTok', label: '4K', width: 2160, height: 3840, aspect: '9:16' },
];

export type { Quality } from './encode';
export { ensureAacEncoder } from './encode';

export interface ExportOptions {
  width: number;
  height: number;
  fps: number;
  /** Container, codec, rate control, audio, transparency, repeats. */
  output: OutputSettings;
  /** 'project' keeps each clip's framing; fit/fill override it. */
  framing: 'project' | 'fit' | 'fill';
  captions: boolean;
  /** Stills: the timeline time to save. */
  stillAt?: number;
}

export function projectExportSize(doc: EditView) {
  const a = ASPECTS[doc.aspect];
  return { width: a.width, height: a.height };
}

export interface ExportResult {
  blob: Blob;
  fileName: string;
  videoCodec: string;
  audioCodec: string | null;
  width: number;
  height: number;
  /** Timeline length that was rendered (one pass). */
  seconds: number;
  /** Duration of the finished file, read back from it (0 for stills). */
  durationSec: number;
  /** Wall-clock time the export took — not a property of the video. */
  elapsedMs: number;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The edit as frames: clips, transitions, overlays and captions, plus the mixed sound. */
async function editSource(doc: EditView, index: ProjectIndex, opts: ExportOptions, width: number, height: number): Promise<FrameSource & { dispose(): void }> {
  const fps = opts.fps;
  const mixer = new TimelineMixer(doc, index);
  const hasAudio = doc.clips.some((c) => doc.assets[c.assetId]?.hasAudio) || doc.audio.length > 0;
  const cues = opts.captions && doc.captions.enabled ? captionCues(doc, index) : [];
  if (cues.length) await document.fonts?.load(`800 64px ${CAPTION_FONT}`).catch(() => undefined);
  const total = sequenceDuration(doc.clips);
  const totalFrames = Math.max(1, Math.round(total * fps));
  const starts = clipStarts(doc.clips);
  const framedClips: Clip[] = doc.clips.map((c) => (opts.framing === 'project' ? c : { ...c, fit: opts.framing }));
  const windows = transitionWindows(doc.clips, starts);
  const isStill = opts.output.container === 'png' || opts.output.container === 'jpg';
  const stillFrame = Math.max(0, Math.min(totalFrames - 1, Math.round((opts.stillAt ?? 0) * fps)));
  const providers = framedClips.map((c, i) => {
    const inW = windows.find((w) => w.fromIndex === i - 1);
    const outW = windows.find((w) => w.fromIndex === i);
    const from = inW ? inW.start : starts[i];
    const to = outW ? outW.end : starts[i] + clipLength(c);
    let k0 = Math.max(0, Math.round(from * fps));
    let k1 = i === doc.clips.length - 1 ? totalFrames : Math.min(totalFrames, Math.round(to * fps) + 1);
    if (isStill) [k0, k1] = [Math.max(k0, stillFrame), Math.max(k0, stillFrame) + 1];
    const asset = doc.assets[c.assetId];
    return new FrameProvider(media.get(c.assetId)!, asset.kind === 'image', asset.name, (k) => c.in + (k / fps - starts[i]), asset.duration, k0, k1);
  });
  const imageCache = await loadOverlayImages(doc);
  const scratchA = new OffscreenCanvas(width, height);
  const scratchB = new OffscreenCanvas(width, height);
  const ctxA = scratchA.getContext('2d', { alpha: false })!;
  const ctxB = scratchB.getContext('2d', { alpha: false })!;
  // Frames come in order (or wrap round for repeats): a wrap reopens the decoders.
  let lastK = -1;
  let current = providers;
  const reopen = () =>
    framedClips.map((c, i) => {
      const p = current[i];
      p.dispose();
      const asset = doc.assets[c.assetId];
      return new FrameProvider(media.get(c.assetId)!, asset.kind === 'image', asset.name, (k) => c.in + (k / fps - starts[i]), asset.duration, p.k0, p.k1);
    });
  return {
    width,
    height,
    fps,
    frames: totalFrames,
    alpha: false,
    stillFrame,
    audio: hasAudio ? (from, to, signal) => mixer.render(from, to, signal) as Promise<Float32Array[]> : null,
    async draw(ctx, k) {
      if (k < lastK) current = reopen();
      lastK = k;
      const t = k / fps;
      const w = windows.find((x) => t >= x.start && t < x.end);
      if (w) {
        const a = await current[w.fromIndex].frame(k);
        const b = await current[w.fromIndex + 1].frame(k);
        drawClipFrame(ctxA, a.src, a.w, a.h, framedClips[w.fromIndex], width, height, k);
        drawClipFrame(ctxB, b.src, b.w, b.h, framedClips[w.fromIndex + 1], width, height, k);
        drawTransition(ctx, w.kind, scratchA, scratchB, (t - w.start) / (w.end - w.start), width, height);
      } else {
        const i = locate(doc.clips, Math.min(t, total - 1e-6))!.index;
        const f = await current[i].frame(k);
        drawClipFrame(ctx, f.src, f.w, f.h, framedClips[i], width, height, k);
      }
      for (const o of overlaysAt(doc.overlays, t)) drawOverlay(ctx, o, t - o.start, width, height, o.assetId ? imageCache.get(o.assetId) : undefined);
      if (cues.length) drawCaption(ctx, cueAt(cues, t), t, doc.captions.style, width, height, CAPTION_FONT, doc.captions.accent);
      current.forEach((p) => p.releaseBefore(k));
    },
    dispose() {
      mixer.dispose();
      current.forEach((p) => p.dispose());
      imageCache.forEach((b) => b.close());
    },
  };
}

export async function exportProject(doc: EditView, index: ProjectIndex, opts: ExportOptions, ctl: JobControl): Promise<ExportResult> {
  const started = performance.now();
  if (doc.clips.length === 0) throw new Error('The timeline is empty — nothing to export.');
  const missing = [...new Set([...doc.clips.map((c) => c.assetId), ...doc.audio.map((a) => a.assetId)])].filter((id) => !media.get(id));
  if (missing.length)
    throw new Error(`${missing.length} media file(s) need relinking before export: ${missing.map((id) => doc.assets[id]?.name).join(', ')}. Your originals are untouched.`);
  const width = even(opts.width);
  const height = even(opts.height);
  const src = await editSource(doc, index, opts, width, height);
  let r: EncodeResult;
  try {
    r = await encodeFrames(src, opts.output, ctl);
  } finally {
    src.dispose();
  }
  // Report what the file actually holds, not what we intended to write.
  let durationSec = 0;
  if (CONTAINERS[opts.output.container].video && ['mp4', 'mov', 'webm'].includes(opts.output.container)) {
    const check = new Input({ source: new BlobSource(r.blob), formats: ALL_FORMATS });
    durationSec = await check.computeDuration().finally(() => check.dispose());
  } else if (opts.output.container === 'gif' || opts.output.container === 'png-seq') durationSec = (src.frames * Math.max(1, opts.output.repeat)) / opts.fps;
  const safe = (doc.name === 'Main edit' ? doc.projectName : `${doc.projectName} ${doc.name}`).replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'kaatchat';
  return {
    blob: r.blob,
    fileName: `${safe} ${r.width}x${r.height}.${r.ext}`,
    videoCodec: r.videoCodec,
    audioCodec: r.audioCodec,
    width: r.width,
    height: r.height,
    seconds: sequenceDuration(doc.clips),
    durationSec,
    elapsedMs: performance.now() - started,
  };
}

/** Sequential frames of one clip (with transition handles), decoded once. */
class FrameProvider {
  private input: Input | null = null;
  private it: AsyncGenerator<{ canvas: HTMLCanvasElement | OffscreenCanvas } | null> | null = null;
  private bmp: ImageBitmap | null = null;
  private next: number;
  private last: { src: CanvasImageSource; w: number; h: number } = { src: blank(), w: 0, h: 0 };
  private closed = false;

  constructor(
    private blob: Blob,
    private isImage: boolean,
    private name: string,
    private sourceAt: (k: number) => number,
    private duration: number,
    readonly k0: number,
    readonly k1: number,
  ) {
    this.next = k0;
  }

  private async open() {
    if (this.isImage) {
      this.bmp = await createImageBitmap(this.blob);
      this.last = { src: this.bmp, w: this.bmp.width, h: this.bmp.height };
      return;
    }
    this.input = new Input({ source: new BlobSource(this.blob), formats: ALL_FORMATS });
    const track = await this.input.getPrimaryVideoTrack();
    if (!track) throw new Error(`“${this.name}” has no video track.`);
    const first = await this.input.getFirstTimestamp([track]).catch(() => 0);
    const sink = new CanvasSink(track, { poolSize: 3 });
    const times: number[] = [];
    for (let k = this.k0; k < this.k1; k++) times.push(first + Math.max(0, Math.min(this.duration - 1e-3, this.sourceAt(k))));
    this.it = sink.canvasesAtTimestamps(times) as AsyncGenerator<{ canvas: HTMLCanvasElement | OffscreenCanvas } | null>;
  }

  async frame(k: number) {
    if (this.closed) return this.last;
    if (!this.input && !this.bmp) await this.open();
    if (this.isImage) return this.last;
    while (this.next <= k && this.next < this.k1 && this.it) {
      const r = await this.it.next();
      this.next++;
      if (r.done) break;
      if (r.value) this.last = { src: r.value.canvas, w: r.value.canvas.width, h: r.value.canvas.height };
    }
    return this.last;
  }

  releaseBefore(k: number) {
    if (k >= this.k1 && !this.closed) this.dispose();
  }

  dispose() {
    this.closed = true;
    void this.it?.return?.(null);
    this.input?.dispose();
    this.bmp?.close();
    this.input = null;
  }
}

function blank(): OffscreenCanvas {
  return new OffscreenCanvas(2, 2);
}

/** Overlay images (logos etc.) decoded once for the whole export. */
async function loadOverlayImages(doc: EditView): Promise<Map<string, ImageBitmap>> {
  const out = new Map<string, ImageBitmap>();
  for (const o of doc.overlays) {
    if (!o.assetId || out.has(o.assetId)) continue;
    const blob = media.get(o.assetId);
    if (!blob) continue;
    try {
      out.set(o.assetId, await createImageBitmap(blob));
    } catch {
      /* not an image; skipped */
    }
  }
  return out;
}

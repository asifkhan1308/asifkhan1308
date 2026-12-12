// Output: one engine for every file Kaatchat writes. A FrameSource draws frame
// k of something (the edit, an animation); encodeFrames turns it into MP4,
// MOV, WebM (with alpha), a looping GIF, a still PNG/JPG or a PNG sequence.
// Rate control works like HandBrake: a quality level, a target file size
// (bitrate worked out from the length), or a fixed bitrate.

import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  QUALITY_MEDIUM,
  QUALITY_VERY_HIGH,
  WebMOutputFormat,
  canEncodeAudio,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  type AudioCodec,
  type VideoCodec,
} from 'mediabunny';
import { throwIfAborted, type JobControl } from './jobs';

export type Container = 'mp4' | 'mov' | 'webm' | 'gif' | 'png' | 'jpg' | 'png-seq';
export type CodecChoice = 'auto' | 'avc' | 'hevc' | 'vp9' | 'av1';
export type Quality = 'standard' | 'high' | 'max';
export type RateControl = { mode: 'quality'; quality: Quality } | { mode: 'size'; mb: number } | { mode: 'bitrate'; kbps: number };

export interface OutputSettings {
  container: Container;
  codec: CodecChoice;
  rate: RateControl;
  audio: boolean;
  audioKbps: number;
  /** Keep the background transparent (WebM VP9, GIF, PNG). Needs a source that has no backdrop. */
  transparent: boolean;
  /** Play the whole thing this many times in the file (1 = once). GIFs also loop forever when `gifLoop`. */
  repeat: number;
  gifLoop: boolean;
  /** GIF only: longest side in pixels (GIFs get huge fast). */
  gifMaxSide: number;
  /** JPG only: 0..1. */
  jpgQuality: number;
}

export const DEFAULT_OUTPUT: OutputSettings = {
  container: 'mp4',
  codec: 'auto',
  rate: { mode: 'quality', quality: 'high' },
  audio: true,
  audioKbps: 192,
  transparent: false,
  repeat: 1,
  gifLoop: true,
  gifMaxSide: 640,
  jpgQuality: 0.92,
};

export interface ContainerInfo {
  label: string;
  ext: string;
  mime: string;
  video: boolean;
  audio: boolean;
  alpha: boolean;
  codecs: CodecChoice[];
}

export const CONTAINERS: Record<Container, ContainerInfo> = {
  mp4: { label: 'MP4', ext: 'mp4', mime: 'video/mp4', video: true, audio: true, alpha: false, codecs: ['auto', 'avc', 'hevc', 'av1', 'vp9'] },
  mov: { label: 'MOV (QuickTime)', ext: 'mov', mime: 'video/quicktime', video: true, audio: true, alpha: false, codecs: ['auto', 'avc', 'hevc'] },
  webm: { label: 'WebM', ext: 'webm', mime: 'video/webm', video: true, audio: true, alpha: true, codecs: ['auto', 'vp9', 'av1'] },
  gif: { label: 'GIF (looping)', ext: 'gif', mime: 'image/gif', video: true, audio: false, alpha: true, codecs: ['auto'] },
  png: { label: 'PNG still', ext: 'png', mime: 'image/png', video: false, audio: false, alpha: true, codecs: ['auto'] },
  jpg: { label: 'JPG still', ext: 'jpg', mime: 'image/jpeg', video: false, audio: false, alpha: false, codecs: ['auto'] },
  'png-seq': { label: 'PNG sequence (.zip)', ext: 'zip', mime: 'application/zip', video: true, audio: false, alpha: true, codecs: ['auto'] },
};

/** HandBrake-style starting points. Each one only sets output options; size and fps stay yours. */
export interface OutputPreset {
  id: string;
  group: 'General' | 'Small files' | 'Web' | 'Motion graphics' | 'Stills';
  label: string;
  hint: string;
  settings: Partial<OutputSettings>;
  /** Longest side to scale to (keeps the shape), if the preset has an opinion. */
  maxSide?: number;
  fps?: number;
}

export const OUTPUT_PRESETS: OutputPreset[] = [
  { id: 'fast-1080', group: 'General', label: 'Fast 1080p', hint: 'H.264 MP4, good quality, plays everywhere', settings: { container: 'mp4', codec: 'avc', rate: { mode: 'quality', quality: 'high' } }, maxSide: 1920 },
  { id: 'hq-1080', group: 'General', label: 'HQ 1080p', hint: 'H.264 MP4 at the highest quality', settings: { container: 'mp4', codec: 'avc', rate: { mode: 'quality', quality: 'max' }, audioKbps: 256 }, maxSide: 1920 },
  { id: 'super-hq-4k', group: 'General', label: 'Super HQ 4K', hint: 'H.265 MP4, 4K, highest quality', settings: { container: 'mp4', codec: 'hevc', rate: { mode: 'quality', quality: 'max' }, audioKbps: 256 }, maxSide: 3840 },
  { id: 'apple-mov', group: 'General', label: 'Apple MOV', hint: 'QuickTime H.264 for Final Cut and iMovie', settings: { container: 'mov', codec: 'avc', rate: { mode: 'quality', quality: 'max' } } },
  { id: 'discord-10', group: 'Small files', label: 'Discord 10 MB', hint: 'Fits the free upload limit', settings: { container: 'mp4', codec: 'avc', rate: { mode: 'size', mb: 9.5 }, audioKbps: 96 }, maxSide: 1280 },
  { id: 'whatsapp-16', group: 'Small files', label: 'WhatsApp 16 MB', hint: 'Under the WhatsApp video limit', settings: { container: 'mp4', codec: 'avc', rate: { mode: 'size', mb: 15 }, audioKbps: 128 }, maxSide: 1280 },
  { id: 'email-25', group: 'Small files', label: 'Email 25 MB', hint: 'Under most attachment limits', settings: { container: 'mp4', codec: 'avc', rate: { mode: 'size', mb: 24 }, audioKbps: 128 }, maxSide: 1920 },
  { id: 'smallest', group: 'Small files', label: 'Smallest (AV1)', hint: 'AV1 keeps quality at a fraction of the size, where the device can encode it', settings: { container: 'mp4', codec: 'av1', rate: { mode: 'quality', quality: 'standard' }, audioKbps: 96 } },
  { id: 'web-vp9', group: 'Web', label: 'Web WebM', hint: 'VP9 + Opus for websites', settings: { container: 'webm', codec: 'vp9', rate: { mode: 'quality', quality: 'high' } } },
  { id: 'loop-gif', group: 'Web', label: 'Looping GIF', hint: 'Silent, loops forever, 480 px', settings: { container: 'gif', gifLoop: true, gifMaxSide: 480, audio: false }, fps: 15 },
  { id: 'alpha-webm', group: 'Motion graphics', label: 'Transparent WebM', hint: 'VP9 with alpha, for titles over other video', settings: { container: 'webm', codec: 'vp9', transparent: true, rate: { mode: 'quality', quality: 'max' } } },
  { id: 'alpha-png-seq', group: 'Motion graphics', label: 'PNG sequence', hint: 'Every frame as a transparent PNG, zipped', settings: { container: 'png-seq', transparent: true, audio: false } },
  { id: 'loop-3x', group: 'Motion graphics', label: 'Loop ×3 MP4', hint: 'The whole thing three times in one file', settings: { container: 'mp4', codec: 'avc', repeat: 3 } },
  { id: 'still-png', group: 'Stills', label: 'PNG frame', hint: 'The frame under the playhead, lossless', settings: { container: 'png', audio: false } },
  { id: 'still-jpg', group: 'Stills', label: 'JPG frame', hint: 'The frame under the playhead, small', settings: { container: 'jpg', audio: false, jpgQuality: 0.9 } },
];

export function applyPreset(p: OutputPreset): OutputSettings {
  return { ...DEFAULT_OUTPUT, ...p.settings };
}

/** Video bitrate (bits/s) that lands a file near `mb` megabytes for `seconds` of media. */
export function bitrateForSize(mb: number, seconds: number, audioKbps: number, withAudio: boolean): { videoBps: number; tooSmall: boolean } {
  const totalBits = mb * 8_000_000 * 0.96; // 4% for the container
  const audioBits = withAudio ? audioKbps * 1000 * seconds : 0;
  const v = (totalBits - audioBits) / Math.max(0.1, seconds);
  return { videoBps: Math.max(100_000, Math.round(v)), tooSmall: v < 300_000 };
}

/** A rough size forecast in bytes, shown before exporting. */
export function estimateBytes(s: OutputSettings, seconds: number, width: number, height: number, fps: number): number | null {
  const secs = seconds * Math.max(1, s.repeat);
  const info = CONTAINERS[s.container];
  if (s.container === 'png') return width * height * 1.2;
  if (s.container === 'jpg') return width * height * 0.25;
  if (s.container === 'png-seq') return width * height * 1.0 * Math.round(secs * fps);
  if (s.container === 'gif') {
    const k = Math.min(1, s.gifMaxSide / Math.max(width, height));
    return width * k * height * k * 0.35 * Math.round(secs * Math.min(fps, 25));
  }
  const audio = info.audio && s.audio ? s.audioKbps * 125 * secs : 0;
  if (s.rate.mode === 'size') return s.rate.mb * 1_000_000;
  if (s.rate.mode === 'bitrate') return s.rate.kbps * 125 * secs + audio;
  // Mediabunny's quality presets scale with pixels and frame rate; these factors track them.
  const bpp = { standard: 0.06, high: 0.1, max: 0.16 }[s.rate.quality] * (s.codec === 'av1' || s.codec === 'hevc' ? 0.6 : 1);
  return (width * height * fps * bpp * secs) / 8 + audio;
}

/** GIF frame delays in 1/100 s whose running total tracks real time. */
export function gifDelays(frames: number, fps: number): number[] {
  const out: number[] = [];
  let shown = 0;
  for (let k = 1; k <= frames; k++) {
    const target = Math.round((k * 100) / fps);
    out.push(Math.max(2, target - shown));
    shown += out[out.length - 1];
  }
  return out;
}

// ---------------------------------------------------------------- zip (store only)

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A plain (uncompressed) ZIP: PNGs are already compressed, so storing them is fast and loses nothing. */
export function zipStore(files: { name: string; data: Uint8Array }[]): Blob {
  const enc = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(8, 0, true); // stored
    h.setUint32(14, crc, true);
    h.setUint32(18, f.data.length, true);
    h.setUint32(22, f.data.length, true);
    h.setUint16(26, name.length, true);
    parts.push(h.buffer, name, f.data as BlobPart);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, f.data.length, true);
    c.setUint32(24, f.data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    const entry = new Uint8Array(46 + name.length);
    entry.set(new Uint8Array(c.buffer), 0);
    entry.set(name, 46);
    central.push(entry);
    offset += 30 + name.length + f.data.length;
  }
  const size = central.reduce((n, e) => n + e.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...(central as BlobPart[]), end.buffer], { type: 'application/zip' });
}

// ---------------------------------------------------------------- encode

export interface FrameSource {
  width: number;
  height: number;
  fps: number;
  /** Frames in one pass. */
  frames: number;
  /** True when frames have no backdrop, so transparency means something. */
  alpha: boolean;
  /** Draw frame k (0 ≤ k < frames) on a cleared canvas of width×height. */
  draw(ctx: OffscreenCanvasRenderingContext2D, k: number): Promise<void>;
  /** Stereo 48 kHz samples [from, to) of one pass, or null when silent. */
  audio: ((from: number, to: number, signal: AbortSignal) => Promise<Float32Array[]>) | null;
  /** For stills: which frame. */
  stillFrame?: number;
  dispose?(): void;
}

export interface EncodeResult {
  blob: Blob;
  ext: string;
  videoCodec: string;
  audioCodec: string | null;
  width: number;
  height: number;
  frames: number;
}

const SR = 48_000;
let aacReady: Promise<void> | null = null;
/** WebCodecs lacks AAC on some platforms; then Mediabunny's WASM AAC encoder is loaded once. */
export function ensureAacEncoder(): Promise<void> {
  aacReady ??= (async () => {
    if (await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: SR })) return;
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
    registerAacEncoder();
  })().catch((e) => {
    aacReady = null;
    console.warn('AAC encoder unavailable:', e);
  });
  return aacReady;
}

const yieldUi = () => new Promise((r) => setTimeout(r, 0));

export async function encodeFrames(src: FrameSource, s: OutputSettings, ctl: JobControl): Promise<EncodeResult> {
  const info = CONTAINERS[s.container];
  const alpha = s.transparent && info.alpha && src.alpha;
  const { width, height, fps } = src;
  const repeat = Math.max(1, Math.min(20, Math.round(s.repeat)));
  const total = src.frames * repeat;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: true, willReadFrequently: s.container === 'gif' })!;
  const drawFrame = async (k: number) => {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!alpha) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.restore();
    await src.draw(ctx, k % src.frames);
  };

  // Stills.
  if (s.container === 'png' || s.container === 'jpg') {
    await drawFrame(Math.max(0, Math.min(src.frames - 1, src.stillFrame ?? 0)));
    const blob = await canvas.convertToBlob({ type: info.mime, quality: s.jpgQuality });
    ctl.progress(1, 'Saved frame');
    return { blob, ext: info.ext, videoCodec: s.container.toUpperCase(), audioCodec: null, width, height, frames: 1 };
  }

  // PNG sequence.
  if (s.container === 'png-seq') {
    const files: { name: string; data: Uint8Array }[] = [];
    const digits = String(total).length;
    for (let k = 0; k < total; k++) {
      throwIfAborted(ctl.signal);
      await drawFrame(k);
      const b = await canvas.convertToBlob({ type: 'image/png' });
      files.push({ name: `frame_${String(k + 1).padStart(Math.max(4, digits), '0')}.png`, data: new Uint8Array(await b.arrayBuffer()) });
      ctl.progress((k + 1) / total, `Frame ${k + 1} of ${total} · PNG`);
    }
    return { blob: zipStore(files), ext: 'zip', videoCodec: 'PNG', audioCodec: null, width, height, frames: total };
  }

  // GIF.
  if (s.container === 'gif') {
    const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
    const k = Math.min(1, s.gifMaxSide / Math.max(width, height));
    const gw = Math.max(16, Math.round(width * k));
    const gh = Math.max(16, Math.round(height * k));
    const gfps = Math.min(25, fps);
    const step = fps / gfps;
    const frames = Math.max(1, Math.round(total / step));
    const delays = gifDelays(frames, gfps);
    const small = new OffscreenCanvas(gw, gh);
    const sctx = small.getContext('2d', { willReadFrequently: true })!;
    const gif = GIFEncoder();
    for (let i = 0; i < frames; i++) {
      throwIfAborted(ctl.signal);
      await drawFrame(Math.min(total - 1, Math.round(i * step)));
      sctx.clearRect(0, 0, gw, gh);
      sctx.drawImage(canvas, 0, 0, gw, gh);
      const { data } = sctx.getImageData(0, 0, gw, gh);
      if (alpha) {
        const palette = quantize(data, 256, { format: 'rgba4444', oneBitAlpha: true });
        const index = applyPalette(data, palette, 'rgba4444');
        const ti = palette.findIndex((p: number[]) => p[3] === 0);
        gif.writeFrame(index, gw, gh, { palette, delay: delays[i] * 10, transparent: ti >= 0, transparentIndex: Math.max(0, ti), ...(i === 0 ? { repeat: s.gifLoop ? 0 : -1 } : {}) });
      } else {
        const palette = quantize(data, 256);
        gif.writeFrame(applyPalette(data, palette), gw, gh, { palette, delay: delays[i] * 10, ...(i === 0 ? { repeat: s.gifLoop ? 0 : -1 } : {}) });
      }
      ctl.progress((i + 1) / frames, `Frame ${i + 1} of ${frames} · GIF`);
      if (i % 8 === 7) await yieldUi();
    }
    gif.finish();
    const bytes = gif.bytes();
    return { blob: new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'image/gif' }), ext: 'gif', videoCodec: 'GIF', audioCodec: null, width: gw, height: gh, frames };
  }

  // Video containers.
  const passSeconds = src.frames / fps;
  const seconds = passSeconds * repeat;
  const order: VideoCodec[] =
    s.codec !== 'auto' ? [s.codec] : s.container === 'webm' ? ['vp9', 'av1', 'vp8'] : s.container === 'mov' ? ['avc', 'hevc'] : ['avc', 'hevc', 'vp9', 'av1'];
  const candidates = alpha ? order.filter((c) => c === 'vp9' || c === 'vp8') : order;
  const videoCodec = await getFirstEncodableVideoCodec(candidates.length ? candidates : ['vp9'], { width, height });
  if (!videoCodec)
    throw new Error(`This device cannot encode ${width}×${height} ${s.codec === 'auto' ? '' : `${s.codec.toUpperCase()} `}${info.label} video. Try “Auto”, another format or a smaller size.`);
  const withAudio = s.audio && info.audio && !!src.audio;
  if (withAudio && s.container !== 'webm') await ensureAacEncoder();
  const aCandidates: AudioCodec[] = s.container === 'webm' ? ['opus', 'vorbis'] : ['aac', 'opus'];
  const audioCodec = withAudio ? await getFirstEncodableAudioCodec(aCandidates, { numberOfChannels: 2, sampleRate: SR }) : null;

  const bitrate: number | typeof QUALITY_HIGH =
    s.rate.mode === 'quality'
      ? s.rate.quality === 'max' ? QUALITY_VERY_HIGH : s.rate.quality === 'high' ? QUALITY_HIGH : QUALITY_MEDIUM
      : s.rate.mode === 'bitrate'
        ? Math.max(100_000, s.rate.kbps * 1000)
        : bitrateForSize(s.rate.mb, seconds, s.audioKbps, !!audioCodec).videoBps;

  const output = new Output({
    format: s.container === 'webm' ? new WebMOutputFormat() : s.container === 'mov' ? new MovOutputFormat({ fastStart: 'in-memory' }) : new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new BufferTarget(),
  });
  const videoSource = new CanvasSource(canvas, { codec: videoCodec, bitrate, keyFrameInterval: 2, ...(alpha ? { alpha: 'keep' as const } : {}) });
  output.addVideoTrack(videoSource, { frameRate: fps });
  const audioSource = audioCodec ? new AudioBufferSource({ codec: audioCodec, bitrate: s.audioKbps * 1000 }) : null;
  if (audioSource) output.addAudioTrack(audioSource);

  const passSamples = Math.round(passSeconds * SR);
  let samplesDone = 0;
  const flushAudio = async (untilSeconds: number) => {
    if (!audioSource || !src.audio) return;
    const until = Math.min(passSamples * repeat, Math.round(untilSeconds * SR));
    while (samplesDone < until) {
      const pass = Math.floor(samplesDone / passSamples);
      const next = Math.min(until, samplesDone + SR, (pass + 1) * passSamples);
      const local = samplesDone - pass * passSamples;
      const planes = await src.audio(local, local + (next - samplesDone), ctl.signal);
      const ab = new AudioBuffer({ length: next - samplesDone, numberOfChannels: 2, sampleRate: SR });
      ab.copyToChannel(planes[0] as Float32Array<ArrayBuffer>, 0);
      ab.copyToChannel(planes[1] as Float32Array<ArrayBuffer>, 1);
      await audioSource.add(ab);
      samplesDone = next;
    }
  };

  await output.start();
  try {
    for (let k = 0; k < total; k++) {
      throwIfAborted(ctl.signal);
      await drawFrame(k);
      await videoSource.add(k / fps, 1 / fps);
      ctl.progress((k + 1) / total, `Frame ${k + 1} of ${total} · ${videoCodec.toUpperCase()}`);
      if (k % fps === fps - 1) await flushAudio((k + 1) / fps);
    }
    await flushAudio(seconds);
    throwIfAborted(ctl.signal);
    ctl.progress(1, 'Finishing file');
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => undefined);
    throw e;
  }
  const buf = (output.target as BufferTarget).buffer;
  if (!buf) throw new Error('The encoder produced no data.');
  return { blob: new Blob([buf], { type: info.mime }), ext: info.ext, videoCodec, audioCodec, width, height, frames: total };
}

// Render a HyperFrames composition to a video file on this device.
//
// The official player seeks the composition's own timeline to each frame; the
// frame's DOM (with GSAP's inline styles at that moment) is drawn to a canvas
// through an SVG <foreignObject> and encoded with Mediabunny (WebCodecs).
// What this draws: HTML, CSS, text and shapes. Images, video and web fonts
// inside a composition are not drawn (an SVG image cannot load them), so the
// UI says so instead of producing a clip that silently lacks them.

import { BufferTarget, CanvasSource, Output, WebMOutputFormat, getFirstEncodableVideoCodec } from 'mediabunny';

export interface HfPlayer extends HTMLElement {
  seek(t: number): void;
  pause(): void;
  readonly duration: number;
  readonly iframeElement: HTMLIFrameElement;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('This frame could not be drawn.'));
    img.src = url;
  });
}

/** One frame of the composition's document as an SVG image. */
export function frameSvg(doc: Document, width: number, height: number): string {
  const root = doc.documentElement.cloneNode(true) as HTMLElement;
  root.querySelectorAll('script, video, audio, iframe, link[rel="stylesheet"]').forEach((n) => n.remove());
  const xml = new XMLSerializer().serializeToString(root);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject x="0" y="0" width="${width}" height="${height}">${xml}</foreignObject></svg>`;
}

/** What a composition uses that the renderer cannot draw. */
export function unsupportedContent(doc: Document): string[] {
  const out: string[] = [];
  if (doc.querySelector('img, video, picture, canvas')) out.push('images and video');
  if (doc.querySelector('audio, video[data-has-audio="true"]')) out.push('sound');
  if (/@font-face/i.test([...doc.querySelectorAll('style')].map((s) => s.textContent).join(''))) out.push('web fonts');
  return out;
}

export async function renderComposition(
  player: HfPlayer,
  o: { width: number; height: number; fps: number; signal?: AbortSignal; onProgress?: (done: number, total: number) => void },
): Promise<Blob> {
  const doc = player.iframeElement?.contentDocument;
  if (!doc) throw new Error('The preview is not ready yet.');
  const duration = player.duration;
  if (!(duration > 0)) throw new Error('This composition has no length: register a GSAP timeline in window.__timelines.');
  // Even sizes, at most 1920 on the long side (encoders and memory).
  const k = Math.min(1, 1920 / Math.max(o.width, o.height));
  const w = Math.max(2, Math.round((o.width * k) / 2) * 2);
  const h = Math.max(2, Math.round((o.height * k) / 2) * 2);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const codec = await getFirstEncodableVideoCodec(['vp9', 'vp8', 'av1'], { width: w, height: h });
  if (!codec) throw new Error('This browser cannot encode video (WebCodecs). Try Chrome, Edge or the desktop app.');
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  const source = new CanvasSource(canvas, { codec, bitrate: 6e6, keyFrameInterval: 2 });
  output.addVideoTrack(source, { frameRate: o.fps });
  await output.start();

  player.pause();
  const total = Math.max(1, Math.round(duration * o.fps));
  try {
    for (let i = 0; i < total; i++) {
      if (o.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      const t = i / o.fps;
      player.seek(t);
      await nextFrame();
      // A data: URL keeps the canvas readable (a blob: SVG with foreignObject taints it).
      const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(frameSvg(doc, o.width, o.height))}`);
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      await source.add(t, 1 / o.fps);
      o.onProgress?.(i + 1, total);
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => undefined);
    throw e;
  }
  return new Blob([(output.target as BufferTarget).buffer!], { type: 'video/webm' });
}

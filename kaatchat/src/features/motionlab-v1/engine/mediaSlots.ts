import type { Asset, Layer, MediaLayer } from '../types';

/* One <video> element per asset can only show one frame at a time. When two
 * layers of the same video overlap in time (a picture-in-picture of the same
 * file, a delayed echo), the second layer needs its own element or both draw
 * the same, wrong frame.
 *
 * Layers that never overlap (a clip split in two) share the asset's element,
 * so a normal edit costs no extra decoders. Only the layers that would
 * collide get a private element, stored in the media map under the layer id.
 */

export type MediaEl = HTMLImageElement | HTMLVideoElement;

/** Layers of video assets that overlap an earlier layer of the same asset. */
export function overlappingVideoLayers(layers: Layer[], assets: Asset[]): MediaLayer[] {
  const video = new Set(assets.filter((a) => a.kind === 'video').map((a) => a.id));
  const byAsset = new Map<string, MediaLayer[]>();
  for (const l of layers) {
    if (l.type !== 'media' || !video.has(l.assetId)) continue;
    const list = byAsset.get(l.assetId);
    if (list) list.push(l);
    else byAsset.set(l.assetId, [l]);
  }
  const extra: MediaLayer[] = [];
  for (const list of byAsset.values()) {
    if (list.length < 2) continue;
    // Interval colouring: slot 0 is the shared element, slot n > 0 is private.
    const sorted = [...list].sort((a, b) => a.startTime - b.startTime);
    const slotEnds: number[] = [];
    for (const l of sorted) {
      const end = l.startTime + l.duration;
      const free = slotEnds.findIndex((e) => e <= l.startTime);
      if (free === -1) {
        slotEnds.push(end);
        if (slotEnds.length > 1) extra.push(l);
      } else {
        slotEnds[free] = end;
        if (free > 0) extra.push(l);
      }
    }
  }
  return extra;
}

/** The element a layer should draw: its private one if it has one, else the asset's. */
export function elementFor(mediaBy: Map<string, MediaEl> | undefined, layer: { id: string; assetId: string }): MediaEl | undefined {
  return mediaBy?.get(layer.id) ?? mediaBy?.get(layer.assetId);
}

/** Every key the media map must hold before a frame can be drawn faithfully. */
export function neededMediaKeys(layers: Layer[], assets: Asset[]): string[] {
  const keys = assets.filter((a) => a.url).map((a) => a.id);
  for (const l of overlappingVideoLayers(layers, assets)) keys.push(l.id);
  return keys;
}

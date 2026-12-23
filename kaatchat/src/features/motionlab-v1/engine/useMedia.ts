import { useEffect, useMemo, useRef, useState } from 'react';
import type { Asset, Layer } from '../types';
import { overlappingVideoLayers, type MediaEl } from './mediaSlots';

/** Decode one asset url into an element the compose pass can draw. */
function load(a: Asset): Promise<MediaEl | null> {
  if (a.kind === 'image') {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = a.url;
    });
  }
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    // Chromium doesn't present a frame for an off-DOM video until it
    // has been seeked once, so drawImage() right after loadeddata
    // paints nothing. One tiny seek makes the first frame drawable.
    v.onloadeddata = () => {
      v.onloadeddata = null;
      const ready = () => { v.removeEventListener('seeked', ready); resolve(v); };
      v.addEventListener('seeked', ready);
      v.currentTime = 0.001;
    };
    v.onerror = () => resolve(null);
    v.src = a.url;
  });
}

/**
 * Resolve each asset's url into a decoded HTMLImageElement or HTMLVideoElement
 * the compose pass can draw. Returns a Map keyed by asset.id, plus one private
 * element keyed by layer.id for each video layer that overlaps another layer of
 * the same asset (see mediaSlots.ts). Elements already decoded are reused when
 * the project changes, so editing never re-decodes the footage.
 */
export function useMediaElements(assets: Asset[], layers: Layer[] = []): Map<string, MediaEl> {
  const [map, setMap] = useState<Map<string, MediaEl>>(() => new Map());
  const cache = useRef<Map<string, MediaEl>>(new Map());

  // Which keys we need, and which asset each one decodes. Recomputed only when
  // the set changes, not on every layer move.
  const plan = useMemo(() => {
    const entries: [string, Asset][] = assets.map((a) => [a.id, a]);
    const byId = new Map(assets.map((a) => [a.id, a] as const));
    for (const l of overlappingVideoLayers(layers, assets)) {
      const a = byId.get(l.assetId);
      if (a) entries.push([l.id, a]);
    }
    return entries;
  }, [assets, layers]);
  const planKey = plan.map(([k, a]) => `${k}:${a.url}`).join('|');
  const planRef = useRef(plan);
  planRef.current = plan;

  // Depends on the key, not the plan: moving or trimming a layer builds a new
  // plan array every time, but must not trigger a reload or a new map.
  useEffect(() => {
    const plan = planRef.current;

    let cancelled = false;
    const next = new Map<string, MediaEl>();
    const pending: Promise<void>[] = [];
    const keep = new Set<string>();

    for (const [key, a] of plan) {
      const cacheKey = `${key}:${a.url}`;
      keep.add(cacheKey);
      const hit = cache.current.get(cacheKey);
      if (hit) {
        next.set(key, hit);
        continue;
      }
      pending.push(
        load(a).then((el) => {
          if (!el) return;
          cache.current.set(cacheKey, el);
          next.set(key, el);
        }),
      );
    }
    for (const k of [...cache.current.keys()]) if (!keep.has(k)) cache.current.delete(k);

    void Promise.all(pending).then(() => {
      if (!cancelled) setMap(new Map(next));
    });
    return () => {
      cancelled = true;
    };
  }, [planKey]);

  return map;
}

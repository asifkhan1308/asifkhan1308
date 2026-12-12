// The output engine's arithmetic: presets, target-size bitrate, estimates, GIF timing, ZIP.
import { describe, expect, it } from 'vitest';
import { CONTAINERS, DEFAULT_OUTPUT, OUTPUT_PRESETS, applyPreset, bitrateForSize, crc32, estimateBytes, gifDelays, zipStore } from '../../src/engine/encode';

describe('output presets', () => {
  it('every preset names a container it can use, and the default is plain MP4 at high quality', () => {
    expect(DEFAULT_OUTPUT).toMatchObject({ container: 'mp4', codec: 'auto', rate: { mode: 'quality', quality: 'high' } });
    for (const p of OUTPUT_PRESETS) {
      const s = applyPreset(p);
      expect(CONTAINERS[s.container].codecs, p.id).toContain(s.codec);
      if (s.transparent) expect(CONTAINERS[s.container].alpha, p.id).toBe(true);
    }
    expect(new Set(OUTPUT_PRESETS.map((p) => p.id)).size).toBe(OUTPUT_PRESETS.length);
  });

  it('covers the formats people ask for', () => {
    expect(Object.keys(CONTAINERS).sort()).toEqual(['gif', 'jpg', 'mov', 'mp4', 'png', 'png-seq', 'webm']);
  });
});

describe('target file size (HandBrake-style)', () => {
  it('spends what is left after sound on the picture', () => {
    // 10 MB for 60 s with 128 kb/s sound: (10e6*8*0.96 - 128e3*60)/60 = 1_152_000 b/s
    expect(bitrateForSize(10, 60, 128, true)).toEqual({ videoBps: 1_152_000, tooSmall: false });
    expect(bitrateForSize(10, 60, 128, false).videoBps).toBe(1_280_000);
  });
  it('warns when the target is too small for watchable video', () => {
    expect(bitrateForSize(1, 120, 128, true).tooSmall).toBe(true);
    expect(bitrateForSize(1, 120, 128, true).videoBps).toBeGreaterThanOrEqual(100_000);
  });
  it('estimates track the settings', () => {
    const base = { ...DEFAULT_OUTPUT };
    expect(estimateBytes({ ...base, rate: { mode: 'size', mb: 9.5 } }, 30, 1920, 1080, 30)).toBe(9_500_000);
    const hi = estimateBytes(base, 10, 1920, 1080, 30)!;
    const max = estimateBytes({ ...base, rate: { mode: 'quality', quality: 'max' } }, 10, 1920, 1080, 30)!;
    expect(max).toBeGreaterThan(hi);
    expect(estimateBytes({ ...base, repeat: 3 }, 10, 1920, 1080, 30)!).toBeCloseTo(hi * 3, -3);
  });
});

describe('GIF and ZIP', () => {
  it('GIF delays keep real time at 15 fps', () => {
    const d = gifDelays(15, 15);
    expect(d.reduce((a, b) => a + b, 0)).toBe(100);
    expect(Math.min(...d)).toBeGreaterThanOrEqual(2);
  });
  it('writes a valid stored ZIP', async () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const z = zipStore([{ name: 'frame_0001.png', data: new Uint8Array([1, 2, 3]) }, { name: 'frame_0002.png', data: new Uint8Array([4]) }]);
    const b = new Uint8Array(await z.arrayBuffer());
    const dv = new DataView(b.buffer);
    expect(dv.getUint32(0, true)).toBe(0x04034b50);
    const end = b.length - 22;
    expect(dv.getUint32(end, true)).toBe(0x06054b50);
    expect(dv.getUint16(end + 10, true)).toBe(2);
    expect(new TextDecoder().decode(b.slice(30, 44))).toBe('frame_0001.png');
  });
});

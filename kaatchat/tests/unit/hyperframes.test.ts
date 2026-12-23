// HyperFrames in the editor: text → scene → composition (HTML + CSS + GSAP),
// with GSAP and the runtime always from Kaatchat, never a CDN.
import { describe, expect, it } from 'vitest';
import { compositionSize, externalResources, prepareComposition } from '../../src/engine/hyperframes';
import { compileScene, makeLayer, sceneDuration, sceneFromHtml, sceneFromPrompt, setValue, toggleStopwatch, valueAt, SceneSchema } from '../../src/engine/hfScene';

const urls = { gsap: 'http://app.local/assets/gsap.min.js', runtime: 'http://app.local/assets/hyperframe.runtime.iife.js' };
const HD = { width: 1920, height: 1080 };

describe('text to animation (built-in rules)', () => {
  it('reads quoted text, style, colours, length and frame shape', () => {
    const { scene, understood } = sceneFromPrompt('vertical "Launch Day" letter by letter in yellow on navy, 4 seconds', HD);
    expect(scene).toMatchObject({ width: 1080, height: 1920, background: '#1b2a4a' });
    expect(scene.layers).toHaveLength(1);
    expect(scene.layers[0]).toMatchObject({ kind: 'text', text: 'Launch Day', in: 'letters', color: '#ffd60a', start: 0, duration: 4 });
    expect(understood.join(' ')).toMatch(/letters animation.*navy background/);
  });

  it('several quotes become a sequence; lower thirds and countdowns have their own layout', () => {
    const seq = sceneFromPrompt('"One" "Two" "Three" typewriter', HD).scene;
    expect(seq.layers.map((l) => [l.text, l.in])).toEqual([['One', 'typewriter'], ['Two', 'typewriter'], ['Three', 'typewriter']]);
    expect(seq.layers[2].start).toBeCloseTo(seq.layers[1].start + seq.layers[1].duration);
    const lt = sceneFromPrompt('lower third "Asif Khan" "Founder"', HD).scene;
    expect(lt.layers.map((l) => l.kind)).toEqual(['text', 'text', 'rect']);
    const cd = sceneFromPrompt('countdown 5 to 1', HD).scene;
    expect(cd.layers.map((l) => l.text)).toEqual(['5', '4', '3', '2', '1']);
    expect(sceneDuration(cd)).toBe(5);
  });

  it('every scene it makes passes the schema the AI is held to', () => {
    for (const p of ['hello', 'a red circle that pops', '"Big sale" bounces in, square', 'spin "Wow" with an underline 2s'])
      expect(SceneSchema.safeParse(sceneFromPrompt(p, HD).scene).success).toBe(true);
  });
});

describe('keyframes, After Effects style', () => {
  it('the stopwatch starts animating a property; edits at the playhead add keyframes; values interpolate', () => {
    let l = makeLayer({ kind: 'text', text: 'Hi', start: 1, duration: 4, x: 0.2 });
    expect(setValue(l, 'x', 0.3, 1).x).toBe(0.3); // not animated: the base value
    l = toggleStopwatch(l, 'x', 0);
    l = setValue(l, 'x', 0.8, 2);
    expect(l.keyframes.map((k) => [k.t, k.value])).toEqual([[0, 0.2], [2, 0.8]]);
    expect(valueAt(l, 'x', 1)).toBeCloseTo(0.5);
    expect(valueAt(l, 'x', 3)).toBeCloseTo(0.8);
    expect(toggleStopwatch(l, 'x', 0).keyframes).toEqual([]);
  });
});

describe('compileScene', () => {
  it('writes a HyperFrames composition: root, timed clips, a registered timeline, keyframe tweens', () => {
    let l = makeLayer({ kind: 'text', text: 'Hello <world>', start: 0.5, duration: 3, in: 'words' });
    l = setValue(toggleStopwatch(l, 'scale', 0), 'scale', 2, 1);
    const scene = SceneSchema.parse({ title: 'T', width: 1080, height: 1920, layers: [l, makeLayer({ kind: 'circle', start: 0, duration: 2 })] });
    const html = compileScene(scene);
    expect(html).toContain('<div id="stage" data-composition-id="kaatchat-scene" data-start="0" data-width="1080" data-height="1920">');
    expect(html).toContain(`id="${l.id}" class="clip" data-start="0.5" data-duration="3"`);
    expect(html).toContain('window.__timelines["kaatchat-scene"] = tl;');
    expect(html).toContain('"stagger"');
    expect(html).toMatch(/tl\.to\("#\w+ \.el", \{"scale":2,"duration":1/);
    expect(html).not.toContain('<world>');
    expect(compositionSize(html)).toEqual({ width: 1080, height: 1920 });
    // The model rides along, so hand-edited code can go back to layers.
    expect(sceneFromHtml(html)).toEqual(scene);
  });
});

describe('prepareComposition', () => {
  it('replaces CDN GSAP and runtime with local copies, first in <head>', () => {
    const src = compileScene(sceneFromPrompt('"Hi"', HD).scene).replace('</head>', '<script src="https://cdn.jsdelivr.net/npm/@hyperframes/core/dist/hyperframe.runtime.iife.js"></script></head>');
    const out = prepareComposition(src, urls);
    expect(out).not.toMatch(/cdn\.jsdelivr|unpkg/);
    expect(out.match(/gsap\.min\.js/g)).toHaveLength(1);
    expect(out.match(/hyperframe\.runtime/g)).toHaveLength(1);
    expect(out.indexOf(urls.gsap)).toBeLessThan(out.indexOf(urls.runtime));
    expect(out.indexOf(urls.runtime)).toBeLessThan(out.indexOf('<style>'));
    expect(externalResources(out, 'http://app.local')).toEqual([]);
  });

  it('works without a <head>', () => {
    const out = prepareComposition('<div data-composition-id="x"></div>', { gsap: urls.gsap });
    expect(out.startsWith(`<script src="${urls.gsap}"></script>`)).toBe(true);
  });
});

describe('compositionSize and externalResources', () => {
  it('reads the size, clamps it, and falls back to 1920×1080', () => {
    expect(compositionSize('<div data-width="640" data-height=\'360\'>')).toEqual({ width: 640, height: 360 });
    expect(compositionSize('<div data-width="99999" data-height="1">')).toEqual({ width: 3840, height: 1080 });
    expect(compositionSize('<p>')).toEqual({ width: 1920, height: 1080 });
  });

  it('lists files a composition would load from the internet', () => {
    const html = '<img src="https://example.com/a.png"><link href="http://fonts.example/x.css"><div style="background:url(\'https://cdn.example/b.jpg\')"></div><img src="http://app.local/ok.png">';
    expect(externalResources(html, 'http://app.local')).toEqual(['https://example.com/a.png', 'http://fonts.example/x.css', 'https://cdn.example/b.jpg']);
  });
});

describe('text to animation with a connected AI', () => {
  it('validates the model’s scene, repairs once, and refuses what still fails', async () => {
    const { generateScene } = await import('../../src/ai/hfScene');
    const good = { title: 'Hi', width: 1920, height: 1080, background: '#000000', layers: [{ id: 'a', name: 'Hi', kind: 'text', text: 'Hi', start: 0, duration: 2 }] };
    const replies = ['{"title":"x","width":1920,"height":1080,"layers":[{"kind":"video"}]}', JSON.stringify(good)];
    const seen: string[] = [];
    const fake = { info: { id: 'openai', name: 'Fake' }, generateText: async (r: { user: string }) => (seen.push(r.user), replies.shift()!), testConnection: async () => 'ok' };
    const out = await generateScene(fake as never, 'say hi', { width: 1920, height: 1080 });
    expect(out.via).toBe('model');
    expect(out.scene.layers[0]).toMatchObject({ text: 'Hi', in: 'fade', keyframes: [] });
    expect(seen[1]).toMatch(/rejected/);
    const bad = { ...fake, generateText: async () => 'no json here' };
    await expect(generateScene(bad as never, 'x', { width: 1920, height: 1080 })).rejects.toThrow(/did not pass validation|JSON/);
    const rules = await generateScene({ ...fake, info: { id: 'builtin', name: 'Built-in' } } as never, '"Yo" pops', { width: 1920, height: 1080 });
    expect(rules).toMatchObject({ via: 'rules' });
    expect(rules.scene.layers[0].in).toBe('pop');
  });
});

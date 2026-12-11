// HyperFrames compositions in the editor: templates follow the HyperFrames
// schema, and GSAP / the runtime always come from Kaatchat, never a CDN.
import { describe, expect, it } from 'vitest';
import { HF_TEMPLATES, compositionSize, externalResources, prepareComposition } from '../../src/engine/hyperframes';

const urls = { gsap: 'http://app.local/assets/gsap.min.js', runtime: 'http://app.local/assets/hyperframe.runtime.iife.js' };

describe('HyperFrames templates', () => {
  it.each(HF_TEMPLATES.map((t) => [t.id, t] as const))('%s: a composition root with its size, timed clips and a registered timeline', (_id, tp) => {
    const html = tp.html({ width: 1080, height: 1920, text: 'Hello <world> & "you"' });
    expect(html).toMatch(new RegExp(`<div id="stage" data-composition-id="${tp.id}" data-start="0" data-width="1080" data-height="1920">`));
    expect(html).toMatch(/class="clip[^"]*" data-start="\d/);
    expect(html).toContain(`window.__timelines["${tp.id}"] = tl;`);
    expect(html).toContain('gsap.timeline({ paused: true })');
    // User text is escaped, never markup.
    expect(html).not.toContain('<world>');
    expect(compositionSize(html)).toEqual({ width: 1080, height: 1920 });
  });
});

describe('prepareComposition', () => {
  it('replaces CDN GSAP and runtime with local copies, first in <head>', () => {
    const src = HF_TEMPLATES[0].html({ width: 1920, height: 1080, text: 'Hi' }).replace('</head>', '<script src="https://cdn.jsdelivr.net/npm/@hyperframes/core/dist/hyperframe.runtime.iife.js"></script></head>');
    const out = prepareComposition(src, urls);
    expect(out).not.toMatch(/cdn\.jsdelivr|unpkg/);
    expect(out.match(/gsap\.min\.js/g)).toHaveLength(1);
    expect(out.match(/hyperframe\.runtime/g)).toHaveLength(1);
    expect(out.indexOf(urls.gsap)).toBeLessThan(out.indexOf(urls.runtime));
    expect(out.indexOf(urls.runtime)).toBeLessThan(out.indexOf('<style>'));
    expect(externalResources(out, 'http://app.local')).toEqual([]);
  });

  it('works without a <head> and can leave the runtime to the player', () => {
    const out = prepareComposition('<div data-composition-id="x"></div>', { gsap: urls.gsap });
    expect(out.startsWith(`<script src="${urls.gsap}"></script>`)).toBe(true);
    expect(out).not.toContain('runtime');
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

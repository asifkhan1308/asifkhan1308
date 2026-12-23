// Text to animation: a small scene model (layers, timing, transform keyframes)
// that compiles to a HyperFrames composition (HTML + CSS + a GSAP timeline).
// The After Effects-style workspace edits the model; the built-in rules or a
// connected AI write it from a sentence. The same zod schema validates both.

import { z } from 'zod';

export const ANIMS = ['none', 'fade', 'slide-up', 'slide-down', 'slide-left', 'slide-right', 'scale', 'pop', 'blur', 'spin', 'typewriter', 'words', 'letters'] as const;
export type Anim = (typeof ANIMS)[number];
export const PROPS = ['x', 'y', 'scale', 'rotation', 'opacity'] as const;
export type Prop = (typeof PROPS)[number];
export const EASES = ['linear', 'power1.inOut', 'power2.out', 'power3.out', 'back.out(1.7)', 'elastic.out(1, 0.5)', 'bounce.out'] as const;

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const KeyframeSchema = z.object({
  t: z.number().min(0).max(600), // seconds from the layer's start
  prop: z.enum(PROPS),
  value: z.number().min(-10).max(10_000),
  ease: z.enum(EASES).default('power2.out'),
});
export const LayerSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,24}$/),
  name: z.string().max(60),
  kind: z.enum(['text', 'rect', 'circle']),
  text: z.string().max(400).default(''),
  start: z.number().min(0).max(600),
  duration: z.number().min(0.1).max(600),
  x: z.number().min(-1).max(2).default(0.5), // centre, fraction of the frame
  y: z.number().min(-1).max(2).default(0.5),
  w: z.number().min(0.01).max(2).default(0.4), // shapes: fraction of the frame
  h: z.number().min(0.01).max(2).default(0.12),
  scale: z.number().min(0).max(20).default(1),
  rotation: z.number().min(-3600).max(3600).default(0),
  opacity: z.number().min(0).max(1).default(1),
  size: z.number().min(0.01).max(0.5).default(0.09), // font size, fraction of the short edge
  weight: z.number().int().min(100).max(900).default(800),
  color: color.default('#ffffff'),
  fill: color.default('#ffffff'),
  radius: z.number().min(0).max(0.5).default(0.1), // fraction of the shape's short edge
  in: z.enum(ANIMS).default('fade'),
  out: z.enum(ANIMS).default('fade'),
  animDur: z.number().min(0.05).max(10).default(0.6),
  keyframes: z.array(KeyframeSchema).max(200).default([]),
});
export const SceneSchema = z.object({
  title: z.string().max(80).default('Animation'),
  width: z.number().int().min(16).max(3840),
  height: z.number().int().min(16).max(3840),
  background: color.default('#0d0d0f'),
  layers: z.array(LayerSchema).max(40),
});
export type Keyframe = z.infer<typeof KeyframeSchema>;
export type Layer = z.infer<typeof LayerSchema>;
export type Scene = z.infer<typeof SceneSchema>;

let n = 0;
export const layerId = () => `l${Date.now().toString(36).slice(-4)}${(n++).toString(36)}`;

export function makeLayer(p: Partial<Layer> & Pick<Layer, 'kind'>): Layer {
  return LayerSchema.parse({ id: layerId(), name: p.kind === 'text' ? 'Text' : p.kind === 'rect' ? 'Rectangle' : 'Ellipse', start: 0, duration: 3, ...p });
}

export const sceneDuration = (s: Scene) => Math.max(0.5, ...s.layers.map((l) => l.start + l.duration));

/** A property's value at a time on the layer (seconds from its start): its keyframes, eased linearly here, else the base value. */
export function valueAt(l: Layer, prop: Prop, t: number): number {
  const ks = l.keyframes.filter((k) => k.prop === prop).sort((a, b) => a.t - b.t);
  if (!ks.length) return l[prop];
  if (t <= ks[0].t) return ks[0].value;
  for (let i = 1; i < ks.length; i++) {
    if (t <= ks[i].t) {
      const a = ks[i - 1];
      const b = ks[i];
      return a.value + ((b.value - a.value) * (t - a.t)) / Math.max(1e-6, b.t - a.t);
    }
  }
  return ks[ks.length - 1].value;
}

/** Set a value the After Effects way: with keyframes on that property, at the playhead; otherwise the base value. */
export function setValue(l: Layer, prop: Prop, value: number, t: number): Layer {
  const animated = l.keyframes.some((k) => k.prop === prop);
  if (!animated) return { ...l, [prop]: value };
  const tt = Math.round(Math.max(0, Math.min(l.duration, t)) * 100) / 100;
  const rest = l.keyframes.filter((k) => !(k.prop === prop && Math.abs(k.t - tt) < 0.005));
  return { ...l, keyframes: [...rest, { t: tt, prop, value, ease: 'power2.out' as const }] };
}

/** The stopwatch: start animating a property (a keyframe at the playhead), or stop (drop its keyframes). */
export function toggleStopwatch(l: Layer, prop: Prop, t: number): Layer {
  if (l.keyframes.some((k) => k.prop === prop)) return { ...l, keyframes: l.keyframes.filter((k) => k.prop !== prop) };
  const tt = Math.round(Math.max(0, Math.min(l.duration, t)) * 100) / 100;
  return { ...l, keyframes: [...l.keyframes, { t: tt, prop, value: l[prop], ease: 'power2.out' }] };
}

// ---------------------------------------------------------------- compile

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const num = (v: number) => +v.toFixed(3);

function textHtml(l: Layer): string {
  if (l.in === 'typewriter' || l.in === 'letters' || l.out === 'letters')
    return [...l.text].map((ch) => (ch === ' ' ? ' ' : `<span class="ch">${esc(ch)}</span>`)).join('');
  if (l.in === 'words' || l.out === 'words')
    return l.text
      .split(/(\s+)/)
      .map((w) => (/^\s+$/.test(w) ? w : `<span class="wd">${esc(w)}</span>`))
      .join('');
  return esc(l.text).replace(/\n/g, '<br>');
}

/** GSAP "from" values for an entrance (exits use the same values, reversed). */
function animFrom(a: Anim, W: number, H: number): { target: 'el' | 'ch' | 'wd'; vars: Record<string, number | string>; ease: string; stagger?: number } | null {
  switch (a) {
    case 'none':
      return null;
    case 'fade':
      return { target: 'el', vars: { opacity: 0 }, ease: 'power1.out' };
    case 'slide-up':
      return { target: 'el', vars: { y: num(H * 0.08), opacity: 0 }, ease: 'power3.out' };
    case 'slide-down':
      return { target: 'el', vars: { y: num(-H * 0.08), opacity: 0 }, ease: 'power3.out' };
    case 'slide-left':
      return { target: 'el', vars: { x: num(W * 0.12), opacity: 0 }, ease: 'power3.out' };
    case 'slide-right':
      return { target: 'el', vars: { x: num(-W * 0.12), opacity: 0 }, ease: 'power3.out' };
    case 'scale':
      return { target: 'el', vars: { scale: 0.6, opacity: 0 }, ease: 'power2.out' };
    case 'pop':
      return { target: 'el', vars: { scale: 0, opacity: 0 }, ease: 'back.out(2)' };
    case 'blur':
      return { target: 'el', vars: { filter: 'blur(24px)', opacity: 0 }, ease: 'power2.out' };
    case 'spin':
      return { target: 'el', vars: { rotation: -180, scale: 0, opacity: 0 }, ease: 'back.out(1.4)' };
    case 'typewriter':
      return { target: 'ch', vars: { opacity: 0 }, ease: 'none', stagger: 1 };
    case 'words':
      return { target: 'wd', vars: { y: num(H * 0.04), opacity: 0 }, ease: 'back.out(2)', stagger: 1 };
    case 'letters':
      return { target: 'ch', vars: { y: num(-H * 0.05), opacity: 0, rotation: -12 }, ease: 'back.out(2)', stagger: 1 };
  }
}

const js = (o: Record<string, unknown>) => JSON.stringify(o);

/** The scene as a HyperFrames composition. The model rides along as JSON so the code can be reopened as layers. */
export function compileScene(scene: Scene): string {
  const { width: W, height: H } = scene;
  const short = Math.min(W, H);
  const id = 'kaatchat-scene';
  const css: string[] = [];
  const body: string[] = [];
  const script: string[] = [];
  scene.layers.forEach((l, i) => {
    const sel = `#${l.id}`;
    const z = scene.layers.length - i; // first in the list is in front, as in After Effects
    const base = `left:${num(l.x * W)}px;top:${num(l.y * H)}px;`;
    if (l.kind === 'text') {
      css.push(`${sel} .el { position:absolute; ${base} font-size:${num(l.size * short)}px; font-weight:${l.weight}; color:${l.color}; white-space:pre; text-align:center; line-height:1.1; }`);
      body.push(`<div id="${l.id}" class="clip" data-start="${num(l.start)}" data-duration="${num(l.duration)}" data-track-index="${z}" data-name="${esc(l.name)}"><div class="el">${textHtml(l)}</div></div>`);
    } else {
      const w = num(l.w * W);
      const h = num(l.h * H);
      const r = l.kind === 'circle' ? '50%' : `${num(l.radius * Math.min(w, h))}px`;
      css.push(`${sel} .el { position:absolute; ${base} width:${w}px; height:${h}px; background:${l.fill}; border-radius:${r}; }`);
      body.push(`<div id="${l.id}" class="clip" data-start="${num(l.start)}" data-duration="${num(l.duration)}" data-track-index="${z}" data-name="${esc(l.name)}"><div class="el"></div></div>`);
    }
    css.push(`${sel} { z-index:${z}; }`);
    const el = `${sel} .el`;
    script.push(`gsap.set(${JSON.stringify(el)}, ${js({ xPercent: -50, yPercent: -50, scale: l.scale, rotation: l.rotation, opacity: l.opacity })});`);
    const d = Math.min(l.animDur, l.duration / 2);
    const target = (t: 'el' | 'ch' | 'wd') => (t === 'el' ? el : `${el} .${t}`);
    const count = (t: 'el' | 'ch' | 'wd') => (t === 'ch' ? Math.max(1, [...l.text].filter((c) => c.trim()).length) : t === 'wd' ? Math.max(1, l.text.trim().split(/\s+/).length) : 1);
    const ain = l.kind === 'text' || !['typewriter', 'words', 'letters'].includes(l.in) ? animFrom(l.in, W, H) : animFrom('fade', W, H);
    if (ain) {
      const stagger = ain.stagger ? num(d / count(ain.target)) : undefined;
      script.push(`tl.from(${JSON.stringify(target(ain.target))}, ${js({ ...ain.vars, duration: stagger ? num(Math.max(0.05, stagger * 2)) : num(d), ease: ain.ease, ...(stagger ? { stagger } : {}) })}, ${num(l.start)});`);
    }
    const aout = l.kind === 'text' || !['typewriter', 'words', 'letters'].includes(l.out) ? animFrom(l.out, W, H) : animFrom('fade', W, H);
    if (aout) {
      const stagger = aout.stagger ? num(d / count(aout.target)) : undefined;
      const outEase = aout.ease.includes('out') ? aout.ease.replace('.out', '.in') : aout.ease;
      script.push(`tl.to(${JSON.stringify(target(aout.target))}, ${js({ ...aout.vars, duration: stagger ? num(Math.max(0.05, stagger * 2)) : num(d), ease: outEase, ...(stagger ? { stagger } : {}), immediateRender: false })}, ${num(l.start + l.duration - d)});`);
    }
    // Keyframes, property by property.
    for (const prop of PROPS) {
      const ks = l.keyframes.filter((k) => k.prop === prop).sort((a, b) => a.t - b.t);
      if (!ks.length) continue;
      const key = prop === 'x' ? 'left' : prop === 'y' ? 'top' : prop;
      const v = (k: Keyframe) => (prop === 'x' ? `${num(k.value * W)}px` : prop === 'y' ? `${num(k.value * H)}px` : num(k.value));
      script.push(`tl.set(${JSON.stringify(el)}, ${js({ [key]: v(ks[0]) })}, ${num(l.start + ks[0].t)});`);
      for (let k = 1; k < ks.length; k++)
        script.push(`tl.to(${JSON.stringify(el)}, ${js({ [key]: v(ks[k]), duration: num(ks[k].t - ks[k - 1].t), ease: ks[k].ease, immediateRender: false })}, ${num(l.start + ks[k - 1].t)});`);
    }
  });
  const total = num(sceneDuration(scene));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=${W}, height=${H}" />
<title>${esc(scene.title)}</title>
<script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"></script>
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { width: ${W}px; height: ${H}px; overflow: hidden; background: ${scene.background}; font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; }
#stage { position: relative; width: ${W}px; height: ${H}px; overflow: hidden; }
.clip { position: absolute; inset: 0; visibility: hidden; }
.el .ch, .el .wd { display: inline-block; white-space: pre; }
${css.join('\n')}
</style>
<script type="application/json" id="kaatchat-scene">${JSON.stringify(scene).replace(/</g, '\\u003c')}</script>
</head>
<body>
<div id="stage" data-composition-id="${id}" data-start="0" data-width="${W}" data-height="${H}">
${body.join('\n')}
</div>
<script>
var tl = gsap.timeline({ paused: true });
${script.join('\n')}
tl.set({}, {}, ${total});
window.__timelines = window.__timelines || {};
window.__timelines["${id}"] = tl;
</script>
</body>
</html>
`;
}

/** The scene a compiled composition carries, if it is one of ours and still valid. */
export function sceneFromHtml(html: string): Scene | null {
  const m = /<script type="application\/json" id="kaatchat-scene">([\s\S]*?)<\/script>/.exec(html);
  if (!m) return null;
  try {
    const r = SceneSchema.safeParse(JSON.parse(m[1]));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- text → scene (built-in rules)

const COLORS: Record<string, string> = {
  white: '#ffffff', black: '#111111', red: '#e5484d', orange: '#f76b15', yellow: '#ffd60a', gold: '#d4a017', green: '#30a46c', teal: '#12a594',
  blue: '#3e63dd', navy: '#1b2a4a', purple: '#8e4ec6', pink: '#e93d82', grey: '#8b8d98', gray: '#8b8d98',
};
const ANIM_WORDS: [RegExp, Anim][] = [
  [/typewriter|typing|typed/, 'typewriter'],
  [/word by word|kinetic|words?\b.*one by one/, 'words'],
  [/letter by letter|letters/, 'letters'],
  [/\bpop|bounce|bouncy/, 'pop'],
  [/slide (?:in )?from (?:the )?left/, 'slide-right'],
  [/slide (?:in )?from (?:the )?right/, 'slide-left'],
  [/slide (?:in )?from (?:the )?top|drop/, 'slide-down'],
  [/slide|rise|up from/, 'slide-up'],
  [/blur/, 'blur'],
  [/spin|rotate|twist/, 'spin'],
  [/zoom|scale|grow/, 'scale'],
  [/fade/, 'fade'],
];

export interface RulesResult {
  scene: Scene;
  /** What the rules understood, shown to the person. */
  understood: string[];
}

/** Turn a sentence into a scene with no AI: quoted text, a style, colours, a length and a frame shape. */
export function sceneFromPrompt(prompt: string, frame: { width: number; height: number }): RulesResult {
  const p = prompt.trim();
  const low = p.toLowerCase();
  const understood: string[] = [];
  let { width, height } = frame;
  if (/vertical|9:16|portrait|reel|short|tiktok|story/.test(low)) [width, height] = [1080, 1920];
  else if (/square|1:1/.test(low)) [width, height] = [1080, 1080];
  else if (/landscape|16:9|youtube/.test(low)) [width, height] = [1920, 1080];
  if (width !== frame.width || height !== frame.height) understood.push(`${width}×${height}`);

  const quoted = [...p.matchAll(/["“”']([^"“”']{1,200})["“”']/g)].map((m) => m[1].trim()).filter(Boolean);
  const said = /(?:says?|saying|reads?|text|with the words?)\s*[:-]?\s*(.+)$/i.exec(p)?.[1];
  const texts = quoted.length ? quoted : [said ? said.replace(/[.!?]+$/, '').trim() : p.replace(/^(make|create|animate|add|show)\s+(an?\s+)?/i, '').slice(0, 60)];

  let anim: Anim = 'slide-up';
  for (const [re, a] of ANIM_WORDS)
    if (re.test(low)) {
      anim = a;
      break;
    }
  understood.push(`${anim} animation`);

  const colorWords = [...low.matchAll(/\b(white|black|red|orange|yellow|gold|green|teal|blue|navy|purple|pink|gr[ae]y)\b|#[0-9a-f]{6}\b/g)].map((m) => (m[0].startsWith('#') ? m[0] : COLORS[m[0]]));
  const bgMatch = /(?:on|over)\s+(?:an?\s+)?(white|black|red|orange|yellow|gold|green|teal|blue|navy|purple|pink|gr[ae]y|#[0-9a-f]{6})\b(?:\s+background)?|(white|black|red|orange|yellow|gold|green|teal|blue|navy|purple|pink|gr[ae]y|#[0-9a-f]{6})\s+background/.exec(low);
  const bgWord = bgMatch?.[1] ?? bgMatch?.[2];
  const background = bgWord ? (bgWord.startsWith('#') ? bgWord : COLORS[bgWord]) : '#0d0d0f';
  const ink = colorWords.find((c) => c !== background) ?? (lightness(background) > 0.6 ? '#111111' : '#ffffff');
  if (bgWord) understood.push(`${bgWord} background`);
  const inkName = Object.entries(COLORS).find(([, v]) => v === ink)?.[0] ?? ink;
  if (colorWords.length) understood.push(`${inkName} text`);

  const secs = /(\d+(?:\.\d+)?)\s*(?:s\b|sec|second)/.exec(low);
  const total = Math.min(60, Math.max(1, secs ? +secs[1] : Math.max(3, texts.length * 2.5)));
  if (secs) understood.push(`${total} seconds`);

  const layers: Layer[] = [];
  if (/lower third|name tag|nameplate/.test(low)) {
    understood.push('lower third');
    const [name, role] = [texts[0], texts[1]];
    layers.push(makeLayer({ kind: 'text', name: 'Name', text: name, start: 0.3, duration: total - 0.3, x: 0.08 + 0.15, y: 0.78, size: 0.05, color: '#111111', in: 'slide-right', out: 'fade' }));
    if (role) layers.push(makeLayer({ kind: 'text', name: 'Role', text: role, start: 0.5, duration: total - 0.5, x: 0.23, y: 0.85, size: 0.03, weight: 500, color: '#333333', in: 'fade', out: 'fade' }));
    layers.push(makeLayer({ kind: 'rect', name: 'Bar', start: 0, duration: total, x: 0.23, y: role ? 0.81 : 0.78, w: 0.34, h: role ? 0.16 : 0.1, fill: ink === '#111111' ? '#ffffff' : ink, radius: 0.12, in: 'slide-right', out: 'fade' }));
  } else if (/countdown/.test(low)) {
    understood.push('countdown');
    const from = Math.min(10, Math.max(2, +(/(\d+)\s*(?:to|-)\s*(?:1|one)/.exec(low)?.[1] ?? 3)));
    for (let i = from; i >= 1; i--)
      layers.push(makeLayer({ kind: 'text', name: String(i), text: String(i), start: (from - i) * 1, duration: 1, size: 0.4, color: ink, in: 'pop', out: 'fade', animDur: 0.3 }));
    if (texts[0] && quoted.length) layers.push(makeLayer({ kind: 'text', name: 'After', text: texts[0], start: from, duration: 2, size: 0.1, color: ink, in: anim, out: 'fade' }));
  } else {
    const each = total / texts.length;
    texts.forEach((text, i) => {
      layers.push(makeLayer({ kind: 'text', name: text.slice(0, 24) || 'Text', text, start: num(i * each), duration: num(each), size: text.length > 24 ? 0.065 : 0.1, color: ink, in: anim, out: 'fade', animDur: anim === 'typewriter' || anim === 'words' || anim === 'letters' ? Math.min(each * 0.6, 0.12 * text.length) : 0.6 }));
    });
    if (/underline|line under|bar under/.test(low)) layers.push(makeLayer({ kind: 'rect', name: 'Underline', start: 0.4, duration: total - 0.4, y: 0.62, w: 0.18, h: 0.01, fill: ink, radius: 0, in: 'scale', out: 'fade' }));
    if (/circle|dot|ball/.test(low)) layers.push(makeLayer({ kind: 'circle', name: 'Circle', start: 0, duration: total, y: 0.5, w: (0.5 * Math.min(width, height)) / width, h: (0.5 * Math.min(width, height)) / height, fill: colorWords[1] ?? '#3e63dd', in: 'pop', out: 'fade' }));
  }
  return { scene: SceneSchema.parse({ title: texts[0]?.slice(0, 60) || 'Animation', width, height, background, layers }), understood };
}

function lightness(hex: string): number {
  const v = parseInt(hex.slice(1), 16);
  return (0.299 * ((v >> 16) & 255) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) / 255;
}

/** What the AI is told: the scene schema, in words. */
export const SCENE_DOCS = `Reply with ONE JSON object: { "title": string, "width": int, "height": int, "background": "#rrggbb", "layers": Layer[] }.
Layer: { "id": short [A-Za-z0-9_-], "name": string, "kind": "text"|"rect"|"circle", "text": string (text layers),
 "start": seconds, "duration": seconds, "x","y": centre as a fraction of the frame (0..1), "w","h": shape size as a fraction of the frame,
 "scale": 1, "rotation": degrees, "opacity": 0..1, "size": font size as a fraction of the frame's short edge (0.03 small … 0.2 huge),
 "weight": 100..900, "color": "#rrggbb" (text), "fill": "#rrggbb" (shapes), "radius": 0..0.5,
 "in": entrance, "out": exit, one of ${ANIMS.join(', ')} (typewriter/words/letters only for text), "animDur": seconds,
 "keyframes": [{ "t": seconds from the layer's start, "prop": one of ${PROPS.join(', ')}, "value": number (x,y as frame fractions), "ease": one of ${EASES.join(', ')} }] }.
The first layer is in front. Keep text short and readable, inside the frame (x,y between 0.1 and 0.9). Hex colours only. No other keys, no comments, no prose.`;

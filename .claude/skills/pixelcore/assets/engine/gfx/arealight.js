// @ts-check
// Light helpers: area lights from point-light samples (a lit window, a backlit disc, a screen, a fire pit, a glowing
// doorway), baked emitters that switch on and off during play (createEmitterSwitch), an environment that blends
// over time (blendEnv: day → dusk → night) and the stops of an ordered spread laid out on the frame clock (spreadStops).
//
//   addAreaLight(r, { shape: 'disc', x, y, r: 94, offset: 2, color, intensity: 0.5, radius: 170 });
//   addAreaLight(r, { shape: 'rect', x, y, w: 60, h: 40, edges: 'lrb', offset: 2, color, intensity: 0.5, radius: 120 });
//
// The engine has no area light: one point light at the centre of a big emitter sits inside the emitter's own frame
// (bars, glazing, the object behind it), is soaked by those occluders and lights almost nothing. Spreading N
// `addLight` samples evenly round the emitter's outline, `offset` px OUTSIDE it, lights the room the way the emitter
// would: from its whole extent, with moving occluders throwing moving shadows. Put the samples ON the frame (offset
// 0–2, frame occ 0) and leave the count to autoSamples(): the wall then gets an even light, not a row of hotspots
// (light.md §7).
//
// - intensity / radius / kind / color are PER SAMPLE (each sample is a full addLight); start with intensity ≈ 0.55 ×
//   what a single central light would need, then tune by eye.
// - weights: optional per-sample multipliers (the top of a window brighter than its sill, …).
// - Point lights beyond env.lights.budget (default 12) per view are not shown in full: count the samples.
// - Bake the emitter's frame / bars with occ 0 where they must not soak their own light.
// - Samples are SOFT lights by default (renderer addLight `soft`): no core round each sample (a flat-topped bell), no
//   bloom.glow halo, a wide GI disc that fades to its rim — on a bare wall a core reads as a bright dot at every sample.
//   `soft: false` = plain point lights. Leave `samples` out: autoSamples() spaces them so their flat tops overlap.
// - `gi` (1) scales each sample's GI share like addLight's (lower it when the bounce under the opening is too hot).
// - Called per frame between begin() and end(); allocates nothing.
//
// THE OTHER HELPERS OF THIS FILE, every option (the doc comment at each function says the same at length):
//   createEmitterSwitch(r, layer, rects, { steps, off, start }) → { count, set(i, level), level(i), setAll(fn) }
//     layer: the baked layer the emitters are on (the same arrays given to setLayers) · rects: [{ x, y, w, h }, …] in
//     that layer's texels, one per emitter · steps: levels a rect is quantised to (4) · off: 0xRRGGBB the emitting px
//     show at level 0 (none: the baked albedo) · start: the level every rect starts at (0 = dark)
//   blendEnv(out, a, b, t) → out      two full LightEnvs mixed at t 0 … 1 (numbers and numeric arrays mix, the rest
//     switches at 0.5); `out` is reused: no allocation after the first call
//   spreadStops({ count, frames, swap, fps, every, loop, light, palette }) → the table of an ordered spread
//     count: stops · frames: frames per stop (8) · swap: frames of a palette-swap stop (frames) · fps: the clock the
//     frames are counted on (60) · every: frames per level step (1) · loop: the last stop is followed by the first
//     light / palette: the KEY each stop wants, an array or a function of the stop index. A key is any value compared
//     with ===: a number you hand to your own makeEnv(key, palette), a palette array (what env.palette takes), a name.
//     Default: every stop a new light (its index), one palette. → { period, total, start, light, palette, prev, kind,
//     held, at(t) → { stop, prev, level, frame } }. Lamps (addLight), emitters and fx are NOT part of a spread: they
//     change on every px at once, so step them in held levels on the same clock (createEmitterSwitch above).
//   areasFromEmitters(layer, { max, minPx, gain, shape, join, spread, minEmis, parallax, view, falloff, onMaterial,
//     unit }) → env.areas entries, one per cluster of emissive px of a baked buffer, the largest first
//     max: areas kept (8) · minPx: emissive px a cluster needs (6 at 640 × 360, by area) · gain: × the cluster's mean
//     emissive (1) · shape: 'pool' | 'column' ('pool') · join: px between emitters of one cluster (8, scaled) · spread:
//     pool size / the cluster's box (3) · minEmis: emissive byte that counts (24) · parallax: the buffer's, a number or
//     [x, y] (the layer's own, else 1) · view: [w, h] that parallax is taken about (the layer's own, else the frame's)
//     · falloff, onMaterial: handed to every entry as they are (0.75, 0.6) · unit: the frame the px defaults scale
//     with (the view)

const TAU = Math.PI * 2;
const SCRATCH = { x: 0, y: 0, color: /** @type {ArrayLike<number> | undefined} */ (undefined), intensity: 1, radius: 64, kind: /** @type {string | number} */ ('point'), soft: true, gi: 1, important: false, name: '' };

import { unitOf, scaleOf } from '../core/scale.js';

/**
 * @typedef {Object} AreaLight
 * @property {'disc' | 'rect'} [shape]   default 'disc'
 * @property {number} x                  disc: centre · rect: left (world px)
 * @property {number} y                  disc: centre · rect: top
 * @property {number} [r]                disc radius (x)
 * @property {number} [ry]               disc radius y (default r)
 * @property {[number, number]} [arc]    disc: only this arc [from, to] radians (0 = +x, y down), samples spread over it
 * @property {number} [angle]            disc: angle of the first sample (default: a quarter step, so 4 samples sit on
 *                                       the diagonals)
 * @property {number} [w]                rect width
 * @property {number} [h]                rect height
 * @property {string} [edges]            rect: which edges carry samples, any of 't' 'b' 'l' 'r' (default 'tblr')
 * @property {number} [samples]          number of point lights (default: autoSamples — one per radius × 0.3 px of lit outline, 3–12)
 * @property {number} [offset]           px outside the outline (default 4)
 * @property {ArrayLike<number>} [color] linear rgb
 * @property {number} [intensity]        per sample (default 1)
 * @property {number} [radius]           per sample (default 64)
 * @property {string | number} [kind]    addLight kind (default 'point')
 * @property {ArrayLike<number>} [weights] per-sample intensity multipliers
 * @property {boolean} [soft]            no hot core / bloom halo per sample (default true)
 * @property {number} [gi]               each sample's GI share (addLight `gi`, default 1)
 * @property {boolean} [important]       every sample ahead of the light budget (addLight `important`): a window that is
 *                                       the room's key must not be the light that fades when the budget fills
 * @property {string} [name]             label of the samples in the renderer's budget / occluder warnings
 */

/**
 * Place the sample positions (world px) into out (flat x, y pairs; at most out.length / 2). Returns the count written.
 * @param {AreaLight} a @param {Float32Array | number[]} out
 */
export function areaLightSamples(a, out) {
  const n = Math.max(1, Math.min(out.length >> 1, Math.round(a.samples ?? autoSamples(a)))), off = a.offset ?? 4;
  if ((a.shape ?? 'disc') === 'disc') {
    const rx = (a.r ?? 16) + off, ry = (a.ry ?? a.r ?? 16) + off;
    if (a.arc) {
      const a0 = a.arc[0], a1 = a.arc[1];
      for (let i = 0; i < n; i++) {
        const t = n === 1 ? 0.5 : i / (n - 1), ang = a0 + (a1 - a0) * t;
        out[i * 2] = a.x + Math.cos(ang) * rx; out[i * 2 + 1] = a.y + Math.sin(ang) * ry;
      }
    } else {
      const start = a.angle ?? (TAU / n) * 0.5;
      for (let i = 0; i < n; i++) {
        const ang = start + (TAU * i) / n;
        out[i * 2] = a.x + Math.cos(ang) * rx; out[i * 2 + 1] = a.y + Math.sin(ang) * ry;
      }
    }
    return n;
  }
  // rect: walk the chosen edges by arc length, samples at the centres of n equal stretches
  const w = a.w ?? 16, h = a.h ?? 16, edges = a.edges ?? 'tblr';
  const T = edges.includes('t'), B = edges.includes('b'), L = edges.includes('l'), R = edges.includes('r');
  const total = (T ? w : 0) + (B ? w : 0) + (L ? h : 0) + (R ? h : 0);
  if (total <= 0) { out[0] = a.x + w / 2; out[1] = a.y + h / 2; return 1; }
  for (let i = 0; i < n; i++) {
    let s = ((i + 0.5) / n) * total, x = a.x + w / 2, y = a.y + h / 2;
    if (T && s >= 0) { if (s < w) { x = a.x + s; y = a.y - off; s = -1; } else s -= w; }
    if (R && s >= 0) { if (s < h) { x = a.x + w + off; y = a.y + s; s = -1; } else s -= h; }
    if (B && s >= 0) { if (s < w) { x = a.x + w - s; y = a.y + h + off; s = -1; } else s -= w; }
    if (L && s >= 0) { if (s < h) { x = a.x - off; y = a.y + h - s; s = -1; } else s -= h; }
    out[i * 2] = x; out[i * 2 + 1] = y;
  }
  return n;
}

/**
 * The sample count an area light gets when `samples` is not given: one sample per `spacing` px of lit outline, where
 * spacing = radius × 0.3 for soft samples (their flat tops then overlap: one even light, no row of pools) and radius ×
 * 0.15 for plain ones; at least 3, at most 12 (every sample counts against env.lights.budget).
 * @param {AreaLight} a @returns {number}
 */
export function autoSamples(a) {
  let len;
  if ((a.shape ?? 'disc') === 'disc') {
    const rx = (a.r ?? 16) + (a.offset ?? 4), ry = (a.ry ?? a.r ?? 16) + (a.offset ?? 4);
    const full = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));   // ellipse perimeter (Ramanujan)
    len = a.arc ? full * Math.abs(a.arc[1] - a.arc[0]) / TAU : full;
  } else {
    const w = a.w ?? 16, h = a.h ?? 16, e = a.edges ?? 'tblr';
    len = (e.includes('t') ? w : 0) + (e.includes('b') ? w : 0) + (e.includes('l') ? h : 0) + (e.includes('r') ? h : 0);
  }
  const spacing = Math.max(4, (a.radius ?? 64 * unitOf()) * (a.soft === false ? 0.15 : 0.3));
  return Math.max(3, Math.min(12, Math.round(len / spacing)));
}

const POS = new Float32Array(128);

/**
 * Add an area light as point-light samples (between r.begin() and r.end()). Returns the number of lights added.
 * @param {{ addLight: (l: any) => void }} r renderer @param {AreaLight} a
 */
export function addAreaLight(r, a) {
  const n = areaLightSamples(a, POS);                        // (at most 64 samples)
  const k = a.intensity ?? 1, wts = a.weights;
  SCRATCH.color = a.color; SCRATCH.radius = a.radius ?? 64 * unitOf(); SCRATCH.kind = a.kind ?? 'point'; SCRATCH.soft = a.soft !== false; SCRATCH.gi = a.gi ?? 1;
  SCRATCH.important = !!a.important; SCRATCH.name = a.name ?? '';
  for (let i = 0; i < n; i++) {
    SCRATCH.x = POS[i * 2]; SCRATCH.y = POS[i * 2 + 1];
    SCRATCH.intensity = k * (wts && i < wts.length ? wts[i] : 1);
    r.addLight(SCRATCH);
  }
  return n;
}

// ---- emitters that switch on during play ------------------------------------------------------------------------

/**
 * @typedef {Object} EmitterSwitch
 * @property {number} count                          number of rects
 * @property {(i: number, level: number) => boolean} set   level 0..1 of rect i (quantised to `steps`); true when it re-uploaded
 * @property {(i: number) => number} level           the rect's current (quantised) level
 * @property {(fn: (i: number) => number) => number} setAll   level per rect from a function; returns rects re-uploaded
 */

/**
 * BAKED EMITTERS THAT SWITCH: lit windows coming on one by one at dusk, a sign that flickers on, a row of lamps lit in
 * turn, a screen that wakes up. Bake each emitter at its FULL emissive value as usual, then hand the rects (layer
 * texels) to this switch: it remembers every px's baked emissive byte, and `set(i, level)` rewrites that rect's
 * emissive bytes to baked × level and re-uploads just that rect (renderer.updateLayerRect — no re-freeze). The GI,
 * bloom and the emitter's own glow follow on the next frame. Optional `off` colour: while a rect is at level 0 its
 * emitting px show that albedo instead (a dark pane rather than pale glass lit by the fill).
 * Levels are quantised to `steps` (default 4) and a rect is re-uploaded only when its step changes, so a slow ramp
 * costs a few uploads per rect, not one per frame. Deterministic: drive it from scene time (core/period.js).
 *
 *   const sw = createEmitterSwitch(r, baked.layers.find((l) => l.name === 'bg1'), windows, { off: 0x1c1820 });
 *   // per frame (render): window i comes on at dusk time 2 + i × 0.7 s, over 0.4 s
 *   sw.setAll((i) => clamp01((t - 2 - i * 0.7) / 0.4));
 *
 * @param {{ updateLayerRect: (name: string, x: number, y: number, w: number, h: number) => boolean }} r renderer
 * @param {{ name: string, width: number, height: number, albedo: Uint8Array, aux: Uint8Array }} layer a baked layer
 *   (the SAME arrays handed to setLayers)
 * @param {ReadonlyArray<{ x: number, y: number, w: number, h: number }>} rects layer texels
 * @param {{ steps?: number, off?: number, start?: number }} [o] steps of a level (4) · off colour 0xRRGGBB for level 0
 *   (none: the baked albedo) · start level of every rect (0: the scene starts dark — call set/setAll before the
 *   first frame)
 * @returns {EmitterSwitch}
 */
export function createEmitterSwitch(r, layer, rects, o = {}) {
  const W = layer.width, H = layer.height, steps = Math.max(1, Math.round(o.steps ?? 4));
  const n = rects.length, box = new Int32Array(n * 4), cur = new Int16Array(n).fill(-1);
  /** @type {number[]} */ const offs = [];
  let total = 0;
  for (let i = 0; i < n; i++) {
    const q = rects[i], x0 = Math.max(0, Math.floor(q.x)), y0 = Math.max(0, Math.floor(q.y));
    const x1 = Math.min(W, Math.ceil(q.x + q.w)), y1 = Math.min(H, Math.ceil(q.y + q.h));
    box[i * 4] = x0; box[i * 4 + 1] = y0; box[i * 4 + 2] = Math.max(x0, x1); box[i * 4 + 3] = Math.max(y0, y1);
    offs.push(total); total += Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  }
  // baked emissive byte and albedo of every px of every rect (once)
  const emis = new Uint8Array(total), alb = new Uint8Array(total * 3);
  for (let i = 0; i < n; i++) {
    let k = offs[i];
    for (let y = box[i * 4 + 1]; y < box[i * 4 + 3]; y++) for (let x = box[i * 4]; x < box[i * 4 + 2]; x++, k++) {
      const p = (y * W + x) * 4;
      emis[k] = layer.aux[p + 1]; alb[k * 3] = layer.albedo[p]; alb[k * 3 + 1] = layer.albedo[p + 1]; alb[k * 3 + 2] = layer.albedo[p + 2];
    }
  }
  const offR = o.off === undefined ? -1 : (o.off >> 16) & 255, offG = (o.off ?? 0) >> 8 & 255, offB = (o.off ?? 0) & 255;
  /** @param {number} i @param {number} step */
  const write = (i, step) => {
    const lv = step / steps;
    let k = offs[i];
    const x0 = box[i * 4], y0 = box[i * 4 + 1], x1 = box[i * 4 + 2], y1 = box[i * 4 + 3];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++, k++) {
      if (!emis[k]) continue;
      const p = (y * W + x) * 4;
      layer.aux[p + 1] = Math.round(emis[k] * lv);
      if (offR >= 0) {
        const dark = step === 0;
        layer.albedo[p] = dark ? offR : alb[k * 3]; layer.albedo[p + 1] = dark ? offG : alb[k * 3 + 1]; layer.albedo[p + 2] = dark ? offB : alb[k * 3 + 2];
      }
    }
    cur[i] = step;
    return r.updateLayerRect(layer.name, x0, y0, x1 - x0, y1 - y0);
  };
  /** @param {number} i @param {number} level */
  const set = (i, level) => {
    if (i < 0 || i >= n) return false;
    const st = Math.max(0, Math.min(steps, Math.round((level > 0 ? level : 0) * steps)));
    if (st === cur[i]) return false;
    write(i, st);
    return true;
  };
  const start = o.start ?? 0;
  for (let i = 0; i < n; i++) set(i, start);
  return {
    count: n,
    set,
    level: (i) => (cur[i] < 0 ? 0 : cur[i] / steps),
    setAll(fn) { let c = 0; for (let i = 0; i < n; i++) if (set(i, fn(i))) c++; return c; },
  };
}

// ---- an environment that changes over time ---------------------------------------------------------------------

/**
 * BLEND TWO LIGHT ENVIRONMENTS into `out` (in place, no allocation after the first call): every number and every
 * numeric array of `a` and `b` mixes by `t` (0 = a, 1 = b), nested blocks too; anything else (strings, booleans, the
 * palette name) comes from `t < 0.5 ? a : b`. Keep `out` as the renderer's env (setEnvironment(out) once — the renderer
 * reads it every frame) and call this per frame from scene time: day → dusk → night, a storm rolling in, a room whose
 * lamps take over from the window.
 *
 *   const env = blendEnv({}, DAY, DUSK, 0); r.setEnvironment(env);
 *   // per frame: blendEnv(env, DAY, DUSK, smoothstep(10, 30, t));         // 20 s from day to dusk
 *
 * Cheap to blend: colours and intensities (sun, ambient, fog colours, sky top / bottom / gain, gi.sky, bloom, grade,
 * dark / darkFar). Give both envs the SAME `shafts` shape, `well`, `sky.glow` geometry and fog start / density
 * shape, or the frozen background light re-freezes while they move (a stall each frame; light.md §5). The palette
 * must hold both ends: build it from both envs' ramps (light.md §14), or cross-fade two palettes with env.paletteB /
 * paletteMix.
 * @template T
 * @param {T} out @param {any} a @param {any} b @param {number} t 0..1 (clamped)
 * @returns {T}
 */
export function blendEnv(out, a, b, t) {
  const k = t <= 0 ? 0 : t >= 1 ? 1 : t;
  blendInto(/** @type {any} */ (out), a, b, k);
  return out;
}

// ---- stops for an ordered spread, from time alone ------------------------------------------------------------------

/**
 * STOPS FOR AN ORDERED SPREAD (renderer.setEnvironmentSpread). A light that changes over time is best moved in whole
 * STOPS (one environment object per stop, held for a few frames) with each stop spread over its frames a few px at a
 * time. This lays the stops out on the frame clock and answers, for any time, which stop is on, which stop it is
 * crossing from, and how far:
 *
 *   const stops = spreadStops({ count: 24, frames: 8, loop: true, palette: (i) => (i < 12 ? 'day' : 'dusk') });
 *   const envOf = (i) => ENVS[i] || (ENVS[i] = makeEnv(stops.light[i], stops.palette[i]));   // ONE object per stop
 *   // per frame, from scene time t (seconds):
 *   const s = stops.at(t);
 *   r.setEnvironment(envOf(s.stop));
 *   r.setEnvironmentSpread(s.prev < 0 ? null : envOf(s.prev), s.level);
 *
 * `light` and `palette` give the key each stop WANTS (an array or a function of the stop index; any values compared
 * with ===; default: every stop a new light, one palette). The table it returns is the key each stop GETS:
 *   * a stop on which the palette changes keeps the light of the stop before it (`light[i]` is then the previous
 *     stop's key), so a light step and a palette swap never land on one frame; the light moves on at the next stop;
 *   * a stop equal to the one before it is a HOLD: `prev` is −1 and `level` 1 (no spread, one run of the passes).
 * Within a stop of `frames` frames the level rises by one step every `every` frames (default 1) and reaches 1 on
 * the stop's last step, so every stop ends on its own plain frame: with frames 8, an eighth of the px that differ
 * cross per frame. A pure function of its input and of t: the same time gives the same answer on any machine.
 * `swap` gives a PALETTE-SWAP stop its own length in frames (default: `frames`): a swap re-tones far more px than a
 * light stop, so `swap: 2 * frames` halves what it changes per frame; the table is then longer by (swap − frames)
 * per swap (`period` says how long). A frame is the time span [k / fps, (k + 1) / fps), and a time a HAIR under
 * k / fps counts as frame k, so a frame time that was rounded to six decimals or held in a float32 does not fall
 * into the frame before (which would cross two steps on one frame and none on the next). The hair is a thousandth of
 * a frame, and from frame 8,334 on 1.2e-7 of the frame count (twice what a float32 can be off by: 0.03 of a frame
 * after an hour at 60 fps, 0.05 at 120), a quarter of a frame at most (9.6 hours at 60 fps). Checked for float32
 * times to 3,600 s at 24, 30, 50, 60 and 120 fps. A time that is no finite number is time 0 on a loop.
 * FPS: `fps` is the clock the frames are counted on (default 60, the engine's tick). A clip captured at another rate
 * samples it: at 30 it shows every second step, at 25 two or three steps a frame in turn (an uneven beat). Give the
 * capture's rate (`fps: 30, frames: 5`) or record at this one.
 *
 * @param {{ count: number, frames?: number, swap?: number, fps?: number, every?: number, loop?: boolean,
 *           light?: ArrayLike<any> | ((i: number) => any), palette?: ArrayLike<any> | ((i: number) => any) }} o
 *   count: stops · frames: frames per stop (default 8) · swap: frames of a palette-swap stop (default: frames) · fps:
 *   frames per second (default 60) · every: frames per level step (default 1) · loop: the last stop is followed by
 *   the first (default false: time outside the table clamps) · light / palette: see above
 * @throws {Error} count, frames, swap or every not a whole number of 1 or more (2.7 is refused, not cut to 2; '8' is 8); fps not
 *   a number above 0; light or palette a string or anything else that is neither a list nor a function ('day' would
 *   be read letter by letter: write ['day']); more than a million stops or 2,147,483,647 frames; a loop whose
 *   palette changes on every stop
 * @returns {{ count: number, frames: number, swap: number, fps: number, every: number, loop: boolean, period: number,
 *            total: number, start: Int32Array, light: any[], palette: any[], prev: Int32Array, kind: Uint8Array, held: number,
 *            at: (t: number, out?: { stop: number, prev: number, level: number, frame: number }) => { stop: number, prev: number, level: number, frame: number } }}
 *   period: seconds the table lasts · total: its frames · start: the first frame of each stop · light / palette: the
 *   key each stop gets · prev: the stop each stop crosses from (−1 = a hold) · kind: 0 hold, 1 light stop, 2 palette
 *   swap · held: stops whose light waited for a palette swap · at(t, out): { stop, prev, level, frame (frame within
 *   the stop) }; without `out` it returns one shared object: read it, do not keep it. `start` and `prev` are copies:
 *   writing to them does not change what at() answers.
 */
export function spreadStops(o) {
  if (!o || typeof o !== 'object') throw new Error('spreadStops: give an object of options; count must be a whole number of stops, 1 or more');
  // (a number written as a string, '8' from a query string, is that number)
  const n = (/** @type {any} */ v, /** @type {any} */ d) => (v === undefined ? d : typeof v === 'string' && v.trim() !== '' ? Number(v) : v);
  const count = n(o.count, undefined), frames = n(o.frames, 8), every = n(o.every, 1), swap = n(o.swap, frames), fps = n(o.fps, 60), loop = !!o.loop;
  // (a whole number is asked for, not cut to one: swap: frames * 1.5 would lose half a frame a swap, and the period with it)
  const whole = (/** @type {any} */ v) => typeof v === 'number' && v >= 1 && v <= 0x7fffffff && Math.floor(v) === v;
  const got = (/** @type {any} */ v) => (typeof v === 'string' ? `the string '${v}'` : String(v));
  if (!whole(count)) throw new Error(`spreadStops: count must be a whole number of stops, 1 or more (got ${got(o.count)})`);
  if (!whole(frames) || !whole(every)) throw new Error(`spreadStops: frames and every must be whole numbers, 1 or more (got frames ${got(o.frames)}, every ${got(o.every)})`);
  if (!(typeof fps === 'number' && fps > 0 && fps < Infinity)) throw new Error(`spreadStops: fps must be a number above 0 (got ${got(o.fps)})`);
  if (!whole(swap)) throw new Error(`spreadStops: swap (the frames of a palette-swap stop) must be a whole number, 1 or more (got ${got(o.swap)})`);
  if (count > 1e6 || count * Math.max(frames, swap) > 0x7fffffff) throw new Error(`spreadStops: the table is too long (${count} stops of up to ${Math.max(frames, swap)} frames): at most 1,000,000 stops and 2,147,483,647 frames`);
  for (const name of ['light', 'palette']) {
    const v = /** @type {any} */ (o)[name];
    if (v === undefined || v === null || typeof v === 'function' || (typeof v === 'object' && typeof v.length === 'number')) continue;
    throw new Error(`spreadStops: ${name} must be a list with a key per stop or a function of the stop index (got ${got(v)}${typeof v === 'string' ? `: one key for every stop is ['${v}']` : ''})`);
  }
  const want = (/** @type {any} */ src, /** @type {number} */ i, /** @type {any} */ d) => (typeof src === 'function' ? src(i) : src && src.length ? src[i % src.length] : d);
  /** @type {any[]} */ const wl = [], /** @type {any[]} */ pal = [], /** @type {any[]} */ light = [];
  for (let i = 0; i < count; i++) { wl.push(want(o.light, i, i)); pal.push(want(o.palette, i, 0)); light.push(wl[i]); }
  // a stop on which the palette changes keeps the light of the stop before it. A loop starts the walk at a stop whose
  // palette does not change, so the rule closes round the seam.
  let start = 0, held = 0;
  if (loop && count > 1) {
    start = -1;
    for (let i = 0; i < count && start < 0; i++) if (pal[i] === pal[(i + count - 1) % count]) start = i;
    if (start < 0) throw new Error('spreadStops: the palette changes on every stop of the loop, so the light could never move: give at least one stop the palette of the stop before it');
  }
  for (let n = 1; n < count; n++) {
    const i = (start + n) % count, b = (i + count - 1) % count;
    if (pal[i] !== pal[b] && light[i] !== light[b]) { light[i] = light[b]; held++; }
  }
  const prev = new Int32Array(count).fill(-1), kind = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (i === 0 && !loop) continue;
    const b = (i + count - 1) % count;
    if (b === i) continue;
    if (pal[i] !== pal[b]) { prev[i] = b; kind[i] = 2; } else if (light[i] !== light[b]) { prev[i] = b; kind[i] = 1; }
  }
  // every stop lasts `frames`, a palette swap `swap`: start[i] = the first frame of stop i, start[count] = the total
  const first = new Int32Array(count + 1), even = swap === frames;
  for (let i = 0; i < count; i++) first[i + 1] = first[i] + (kind[i] === 2 ? swap : frames);
  const total = first[count];
  const scratch = { stop: 0, prev: -1, level: 1, frame: 0 };
  // (`first` and `prev` stay in here: at() reads them, so the table hands out copies)
  return Object.freeze({
    count, frames, swap, fps, every, loop, period: total / fps, total, start: first.slice(), light, palette: pal, prev: prev.slice(), kind, held,
    at(/** @type {number} */ t, out = scratch) {
      // the hair (see above): 1e-3 of a frame; 1.2e-7 of the frame count where that is more; 0.25 at most
      const x = (+t || 0) * fps, g = (x < 0 ? -x : x) * 1.2e-7;
      let k = Math.floor(x + (g > 1e-3 ? (g < 0.25 ? g : 0.25) : 1e-3));
      k = loop ? (Number.isFinite(k) ? ((k % total) + total) % total : 0) : k < 0 ? 0 : k >= total ? total - 1 : k;
      let e = (k / frames) | 0;
      if (!even) { let lo = 0, hi = count - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (first[m] <= k) lo = m; else hi = m - 1; } e = lo; }
      const j = k - first[e], len = first[e + 1] - first[e];
      out.stop = e; out.prev = prev[e]; out.frame = j;
      out.level = prev[e] < 0 ? 1 : Math.min(1, (((j / every) | 0) + 1) / Math.ceil(len / every));
      return out;
    },
  });
}

/** @param {any} out @param {any} a @param {any} b @param {number} k */
function blendInto(out, a, b, k) {
  if (!a || !b) return;
  for (const key in a) blendKey(out, a, b, key, k);                    // for…in: no key arrays per frame
  for (const key in b) if (!(key in a)) out[key] = b[key];
}

/** @param {any} out @param {any} a @param {any} b @param {string} key @param {number} k */
function blendKey(out, a, b, key, k) {
  const va = a[key], vb = b[key];
  if (typeof va === 'number' && typeof vb === 'number') { out[key] = va + (vb - va) * k; return; }
  if (isNumArray(va) && isNumArray(vb) && va.length === vb.length) {
    let o = out[key];
    if (!isNumArray(o) || o.length !== va.length || o === va || o === vb) o = out[key] = new Array(va.length);
    for (let i = 0; i < va.length; i++) o[i] = va[i] + (vb[i] - va[i]) * k;
    return;
  }
  if (va && vb && typeof va === 'object' && typeof vb === 'object' && !Array.isArray(va) && !Array.isArray(vb)) {
    let o = out[key];
    if (!o || typeof o !== 'object' || o === va || o === vb) o = out[key] = {};
    blendInto(o, va, vb, k);
    return;
  }
  out[key] = vb === undefined ? va : k < 0.5 ? va : vb;
}

/** @param {any} v */
const isNumArray = (v) => (Array.isArray(v) || ArrayBuffer.isView(v)) && v.length > 0 && typeof v[0] === 'number';

/**
 * SPILLS FROM WHAT GLOWS: the clusters of emissive px of a baked buffer → env.areas entries, so a lit opening, a
 * sign, a fire or a row of panes throws its pool on the planes behind without a hand-placed area. Each cluster of
 * emitters (px within `join` px of each other) becomes one spill at its centre, in its own mean colour, sized from its
 * box; the largest `max` are kept. Positions are WORLD px (what env.areas takes): a buffer with a parallax is mapped
 * back through its own view (layer px L = X · p + view / 2 · (1 − p)). The result is a constant of the bake: rigid.
 * @param {{ w?: number, h?: number, width?: number, height?: number, albedo: Uint8Array, aux: Uint8Array,
 *   parallax?: ArrayLike<number>, view?: ArrayLike<number> | null, x?: number, y?: number }} layer a PixelBuf or a BakedLayer
 * @param {{ max?: number, minPx?: number, gain?: number, shape?: 'pool' | 'column', join?: number, spread?: number,
 *   minEmis?: number, parallax?: ArrayLike<number> | number, view?: ArrayLike<number>, falloff?: number,
 *   onMaterial?: number, unit?: any }} [o]
 *   max areas (8) · minPx emissive px a cluster needs (6 at 640 × 360, by area) · gain (1) × the cluster's mean
 *   emissive · shape ('pool') · join px (8, scaled) · spread: pool size / the cluster's box (3) · minEmis byte (24)
 * @returns {Array<{ x: number, y: number, w: number, h: number, color: number[], gain: number, shape: string,
 *   falloff: number, onMaterial: number, px: number }>}
 */
export function areasFromEmitters(layer, o = {}) {
  const W = (layer.w ?? layer.width) | 0, H = (layer.h ?? layer.height) | 0, a = layer.albedo, u = layer.aux;
  const view = o.view || layer.view || null, S = scaleOf(o.unit ?? (view || undefined));
  const cell = Math.max(2, Math.round(o.join ?? S.px(8))), minPx = o.minPx ?? S.count(6), minE = o.minEmis ?? 24;
  const cols = Math.ceil(W / cell), rows = Math.ceil(H / cell);
  // per cell: emissive px, sums of x, y, linear-ish r, g, b (sRGB bytes weighted by emis) and emis
  const n = new Float64Array(cols * rows * 7);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, e = u[i + 1];
    if (u[i] === 0 || e < minE) continue;
    const c = (Math.floor(y / cell) * cols + Math.floor(x / cell)) * 7;
    n[c]++; n[c + 1] += x; n[c + 2] += y; n[c + 3] += a[i] * e; n[c + 4] += a[i + 1] * e; n[c + 5] += a[i + 2] * e; n[c + 6] += e;
  }
  // clusters: 8-connected cells that hold emitters
  const seen = new Uint8Array(cols * rows), stack = new Int32Array(cols * rows);
  const lin = (/** @type {number} */ v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const par = o.parallax ?? layer.parallax ?? 1, px = typeof par === 'number' ? par : par[0], py = typeof par === 'number' ? par : par[1];
  const vw = view ? view[0] : S.w, vh = view ? view[1] : S.h, lx = layer.x || 0, ly = layer.y || 0;
  const out = [];
  for (let s = 0; s < cols * rows; s++) {
    if (seen[s] || n[s * 7] === 0) continue;
    let sp = 0, cnt = 0, sx = 0, sy = 0, r = 0, g = 0, b = 0, es = 0, c0 = cols, c1 = -1, r0 = rows, r1 = -1;
    stack[sp++] = s; seen[s] = 1;
    while (sp > 0) {
      const k = stack[--sp], cx = k % cols, cy = (k / cols) | 0, q = k * 7;
      cnt += n[q]; sx += n[q + 1]; sy += n[q + 2]; r += n[q + 3]; g += n[q + 4]; b += n[q + 5]; es += n[q + 6];
      if (cx < c0) c0 = cx; if (cx > c1) c1 = cx; if (cy < r0) r0 = cy; if (cy > r1) r1 = cy;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const j = ny * cols + nx;
        if (!seen[j] && n[j * 7] > 0) { seen[j] = 1; stack[sp++] = j; }
      }
    }
    if (cnt < minPx) continue;
    const mx = sx / cnt + lx, my = sy / cnt + ly, spread = o.spread ?? 3;
    out.push({
      // layer px → world px at the point's own home (the inverse of world/bake.js worldToLayer1)
      x: Math.round(px !== 1 && px > 0 ? (mx - (vw / 2) * (1 - px)) / px : mx), y: Math.round(py !== 1 && py > 0 ? (my - (vh / 2) * (1 - py)) / py : my),
      w: Math.round((c1 - c0 + 1) * cell * spread), h: Math.round((r1 - r0 + 1) * cell * spread),
      color: [lin(r / es), lin(g / es), lin(b / es)], gain: Math.round((o.gain ?? 1) * (es / cnt / 255) * 1000) / 1000,
      shape: o.shape ?? 'pool', falloff: o.falloff ?? 0.75, onMaterial: o.onMaterial ?? 0.6, px: cnt,
    });
  }
  out.sort((p, q) => q.px - p.px || p.x - q.x || p.y - q.y);
  out.length = Math.min(out.length, Math.max(0, o.max ?? 8));
  return out;
}

// the key light in one call (lightenv.js), reachable from the barrel through this file
export { keyLight, keyFace } from './lightenv.js';
export { shadeBuffer, glossLevel } from './shade.js';

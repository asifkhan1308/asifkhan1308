// @ts-check
// How much of the frame changes at each frame step of a recording, as numbers: the mean, the median, the 95th
// percentile, the largest steps with their frames and times, and a comb detector that names a beat every N frames
// (a stepped light, a palette swap, an animation on held frames). Pure functions over the changed-px counts that
// record.mjs's motion map makes; no browser, no files.
//
//   import { changeReport, changeLines } from './lib/change.mjs';
//   const r = changeReport(counts, { fps: 30, px: 640 * 360, seam });
//   for (const l of changeLines(r)) console.log(l);

/**
 * Limits of the report.
 *   top       how many of the largest steps are listed
 *   ratio     a beat is a step that changes this many times the mean of the steps between it and its neighbours
 *   floor     and at least this share of the frame (0.0005 = 0.05 %), 16 px at the least
 *   beats     a comb is this many beats in a row, N frames apart, or more
 *   maxEvery  the longest spacing looked for, in frames (never over a third of the clip)
 *   pulse     a comb whose beats change this share of the frame or more is a PULSE: a large part of the picture
 *             re-tones on one frame (a light or palette step), which the eye reads as a flash
 *   spike     a single step this many times the median of the clip (and over `pulse` of the frame) is named too;
 *             one that falls on a beat of the comb is still named when it is this many times the comb's median beat
 */
export const CHANGE = Object.freeze({ top: 5, ratio: 2.5, floor: 0.0005, beats: 4, maxEvery: 120, pulse: 0.08, spike: 6 });

/**
 * @typedef {{ frame: number, t: number, px: number, share: number }} ChangeStep  frame: the LATER frame of the step
 *   (step i -> i + 1 is frame i + 1; the seam, last -> first, is no step of the list: it is kept apart as `seam`); t: its
 *   scene time, seconds (the clip's start time added); share: % of the frame
 * @typedef {{ every: number, phase: number, beats: number, from: number, to: number, runs: number, on: number, off: number,
 *   ratio: number, share: number, pulse: boolean }} ChangeComb  every: frames between beats; phase: the first beat's frame
 *   mod every; beats: how many, over `runs` unbroken runs; from, to: the frames of the first and last beat; on / off:
 *   mean px of a beat and of a step between beats; share: % of the frame a beat changes. A lone large step that falls on
 *   a beat frame (a cut on a held frame) is counted in `beats` and left out of `on`, `share` and `pulse`: it is a spike
 */

/**
 * The per-frame change report of a clip.
 * @param {ArrayLike<number>} counts changed px per frame step: counts[i] is the change from frame i to frame i + 1
 * @param {{ fps?: number, px?: number, from?: number, seam?: number | null }} [o] px: px in a frame (shares need it);
 *   from: the clip's start time, seconds (every time of the report is scene time: from + frame / fps); seam: the change
 *   from the last frame back to the first (a loop), in px. It is returned as `seam` and is not one of the steps: no
 *   entry of `largest` or `spikes` stands for it
 * @returns {{ steps: number, px: number, fps: number, from: number, mean: number, median: number, p95: number, max: number,
 *   largest: ChangeStep[], comb: ChangeComb | null, spikes: ChangeStep[], seam: number | null, counts: number[] }}
 */
export function changeReport(counts, o = {}) {
  const c = Array.from(counts, Number), n = c.length, fps = o.fps && o.fps > 0 ? o.fps : 30, px = o.px && o.px > 0 ? o.px : 0, from = o.from || 0;
  const sorted = c.slice().sort((a, b) => a - b);
  const at = (/** @type {number} */ q) => (n ? sorted[Math.min(n - 1, Math.floor(q * (n - 1)))] : 0);
  const mean = n ? c.reduce((a, b) => a + b, 0) / n : 0, median = at(0.5), p95 = at(0.95), max = n ? sorted[n - 1] : 0;
  const share = (/** @type {number} */ v) => (px ? +((100 * v) / px).toFixed(2) : 0);
  const step = (/** @type {number} */ i) => ({ frame: i + 1, t: +(from + (i + 1) / fps).toFixed(3), px: c[i], share: share(c[i]) });
  const order = c.map((_, i) => i).sort((a, b) => c[b] - c[a] || a - b);
  const largest = order.slice(0, CHANGE.top).filter((i) => c[i] > 0).map(step);
  const seam = o.seam === null || o.seam === undefined ? null : Number(o.seam);
  // the comb: for every spacing, the beats that stand out of the steps on both sides of them
  const floor = Math.max(16, px * CHANGE.floor);
  /** @type {ChangeComb | null} */ let comb = null;
  /** the steps (indices into counts) that are beats of `comb`: the ones found, not every step on its phase */
  /** @type {Set<number>} */ let combBeats = new Set();
  // a lone large step: far over the clip's median and a large share of the frame
  const large = (/** @type {number} */ i) => px > 0 && c[i] >= CHANGE.pulse * px && c[i] >= CHANGE.spike * Math.max(median, 1);
  const maxEvery = Math.min(CHANGE.maxEvery, Math.floor(n / 3));
  let best = 0;
  for (let every = 2; every <= maxEvery; every++) {
    for (let phase = 0; phase < every; phase++) {
      // runs of beats: steps `every` apart that each stand out of the steps on both sides
      let beats = 0, runs = 0, first = -1, last = -1, off = 0, offN = 0;
      /** @type {number[]} */ let run = [];
      /** @type {number[]} */ const found = [];
      const close = () => {
        if (run.length >= CHANGE.beats) {
          beats += run.length; runs++;
          if (first < 0) first = run[0];
          last = run[run.length - 1];
          for (const i of run) found.push(i);
          // the steps between the beats of this run, and the ones just outside its two ends
          for (let k = Math.max(0, run[0] - every + 1); k < Math.min(n, last + every); k++) if ((k - phase) % every !== 0) { off += c[k]; offN++; }
        }
        run = [];
      };
      for (let i = phase; i < n; i += every) {
        let before = 0, bn = 0, after = 0, an = 0;
        for (let k = Math.max(0, i - every + 1); k < i; k++) { before += c[k]; bn++; }
        for (let k = i + 1; k < Math.min(n, i + every); k++) { after += c[k]; an++; }
        const stands = bn + an > 0 && c[i] >= floor && (!bn || c[i] >= CHANGE.ratio * Math.max(before / bn, 1)) && (!an || c[i] >= CHANGE.ratio * Math.max(after / an, 1));
        if (stands) run.push(i); else close();
      }
      close();
      if (!beats) continue;
      // the px of a beat: the mean of the beats found, without a lone large step that fell on a beat frame (a cut on a
      // held frame is `spike` times the comb's median beat or more: averaged in, it would be told as the beat's size, and a
      // spacing that strings one cut with three small beats would outscore the real comb)
      const byPx = found.map((i) => c[i]).sort((a, b) => a - b), mid = byPx[(byPx.length - 1) >> 1];
      const lone = (/** @type {number} */ i) => large(i) && c[i] >= CHANGE.spike * Math.max(mid, 1);
      let on = 0, onN = 0;
      for (const i of found) if (!lone(i)) { on += c[i]; onN++; }
      const mOn = on / onN, mOff = offN ? off / offN : 0, ratio = mOn / Math.max(mOff, 1);
      // the comb that explains the most change: the px its beats add over the steps between them. Twice the true
      // spacing finds half the beats and counts the others as "between"; half of it finds no run at all
      const score = beats * (mOn - mOff);
      if (ratio < CHANGE.ratio || score <= best) continue;
      best = score;
      combBeats = new Set(found.filter((i) => !lone(i)));
      comb = { every, phase: (phase + 1) % every, beats, from: first + 1, to: last + 1, runs, on: Math.round(mOn), off: Math.round(mOff), ratio: +Math.min(ratio, 9999).toFixed(2), share: share(mOn), pulse: px > 0 && mOn >= CHANGE.pulse * px };
    }
  }
  // lone large steps: far over the clip's median and a large share of the frame, and not one of the beats the comb
  // found. (Membership, not "on the comb's phase between its first and last beat": a step in the gap between two runs
  // of beats is no beat, wherever it falls.)
  const spikes = order.filter((i) => large(i) && !combBeats.has(i)).slice(0, 3).map(step);
  return { steps: n, px, fps, from, mean: +mean.toFixed(1), median, p95, max, largest, comb, spikes, seam, counts: c };
}

/**
 * The report as lines to print (no prefix): the summary, the largest steps, the comb and the lone large steps.
 * @param {ReturnType<typeof changeReport>} r @returns {string[]}
 */
export function changeLines(r) {
  if (!r.steps) return ['change per frame: one frame, nothing to compare'];
  const pc = (/** @type {number} */ v) => (r.px ? ` (${((100 * v) / r.px).toFixed(2)} %)` : '');
  // scene time, as on the lines beside it: the clip's start time added
  const tm = (/** @type {number} */ f) => ((r.from || 0) + f / r.fps).toFixed(2);
  const lines = [`change per frame over ${r.steps} steps: mean ${Math.round(r.mean)} px${pc(r.mean)}, median ${r.median}${pc(r.median)}, p95 ${r.p95}${pc(r.p95)}, max ${r.max}${pc(r.max)}`];
  if (r.largest.length) lines.push(`largest steps: ${r.largest.map((s) => `frame ${s.frame} (t ${s.t.toFixed(2)} s) ${s.px} px${r.px ? ` = ${s.share} %` : ''}`).join(', ')}`);
  const k = r.comb;
  if (k) {
    const where = `frames ${k.from} to ${k.to} (t ${tm(k.from)} to ${tm(k.to)} s${k.runs > 1 ? `, in ${k.runs} runs` : ''})`;
    const what = `a beat every ${k.every} frames (${(k.every / r.fps).toFixed(3).replace(/\.?0+$/, '')} s): ${k.beats} beats, ${where}, each ${k.on} px${r.px ? ` = ${k.share} % of the frame` : ''} against ${k.off} px on the steps between (${k.ratio >= 9999 ? 'nothing moves between' : `${k.ratio} x`})`;
    lines.push(k.pulse
      ? `PULSE - ${what}. A step that re-tones this much of the frame on one frame reads as a flash: a light or palette that changes in held stops. Spread each stop over its frames or make the stops smaller; --strip ${k.from} shows the frames round the first beat`
      : `comb: ${what}${k.share < 2 ? ' (a part that moves in held steps)' : ''}`);
  } else lines.push('comb: no beat (no step stands out of its neighbours at a steady spacing)');
  for (const s of r.spikes) lines.push(`LARGE STEP - frame ${s.frame} (t ${s.t.toFixed(2)} s) changes ${s.px} px = ${s.share} % of the frame, ${r.median > 0 ? `${(s.px / r.median).toFixed(1)} x the median step` : 'in a clip whose median step is 0'}: a cut, a light switch or a palette swap on one frame; --strip ${s.frame} shows it`);
  return lines;
}

/**
 * Which frames a strip of consecutive frames shows: `n` frames round `at` (two before it where there are any), held
 * inside the clip. @param {number} at @param {number} count frames in the clip @param {number} [n]
 * @returns {number[]}
 */
export function stripFrames(at, count, n = 6) {
  const len = Math.max(1, Math.min(n, count)), start = Math.max(0, Math.min(count - len, Math.round(at) - 2));
  return Array.from({ length: len }, (_, i) => start + i);
}

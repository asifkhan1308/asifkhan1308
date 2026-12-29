// Pure command executor: (document, index, command) -> new document.
// No side effects, so a plan can be dry-run for "Preview changes" and then
// applied for real inside one undo step.

import type { AudioClip, Clip, EditView, MediaAsset, Overlay, ProjectIndex, TimeRange } from '../types';
import { ASPECTS } from '../types';
import type { Command, EditPlan } from './schema';
import {
  clampOverlays,
  clipLength,
  followClips,
  keepTimelineRanges,
  locate,
  moveClip,
  normalizeRanges,
  removeSourceRanges,
  removeTimelineRanges,
  sequenceDuration,
  splitAt,
  timelineToSource,
  trimClip,
} from '../timeline';
import { snapCutsToBeats, timelineBeats } from '../beats';
import { LOOKS } from '../motion';
import { applyBrand } from '../brand';
import { audioOffset } from '../multicam';
import { placeAt, textOverlay } from '../overlays';
import { insertClip, musicItem } from '../project';
import { detectSilences, rangeFocus, rangeLevelDb, rangeMeanDb, SILENCE_PRESETS, SILENT_DB } from '../dsp';

export class CommandError extends Error {}

export interface ExecContext {
  index: ProjectIndex;
  newId: () => string;
}

export interface ExecResult {
  doc: EditView;
  notes: string[];
}

const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'er', 'ah', 'hmm', 'mm', 'mhm']);

export const normalizeWord = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

function requireClip(doc: EditView, clipId: string): Clip {
  const c = doc.clips.find((x) => x.id === clipId);
  if (!c) throw new CommandError(`No clip with id "${clipId}".`);
  return c;
}

function requireAsset(doc: EditView, assetId: string): MediaAsset {
  const a = doc.assets[assetId];
  if (!a) throw new CommandError(`No media with id "${assetId}".`);
  return a;
}

function requireMusic(doc: EditView, musicId: string): AudioClip {
  const a = doc.audio.find((x) => x.id === musicId);
  if (!a) throw new CommandError(`No music with id "${musicId}".`);
  return a;
}

function requireLayer(doc: EditView, layerId: string): Overlay {
  const o = doc.overlays.find((x) => x.id === layerId);
  if (!o) throw new CommandError(`No title or graphic with id "${layerId}".`);
  return o;
}

/** The part of a file to use. Throws when it lies outside the file or is empty. */
function sourceRange(asset: MediaAsset, from: number, to: number) {
  const out = Math.min(to, asset.duration);
  if (out - from < 0.05) throw new CommandError(`“${asset.name}” is ${asset.duration.toFixed(1)}s long, so ${from.toFixed(1)}s to ${to.toFixed(1)}s holds nothing to use.`);
  return { in: from, out };
}

type MusicChange = Partial<Pick<AudioClip, 'start' | 'in' | 'out' | 'gainDb' | 'fadeIn' | 'fadeOut' | 'duck'>>;

/** One music item with its changes checked against the file and the edit. */
function changedMusic(doc: EditView, item: AudioClip, c: MusicChange): AudioClip {
  const asset = requireAsset(doc, item.assetId);
  const start = c.start ?? item.start;
  const total = sequenceDuration(doc.clips);
  if (total > 0 && start >= total) throw new CommandError(`The edit is ${total.toFixed(1)}s long, so music starting at ${start.toFixed(1)}s would not be heard.`);
  return {
    ...item,
    start,
    ...sourceRange(asset, c.in ?? item.in, c.out ?? item.out),
    gainDb: c.gainDb ?? item.gainDb,
    fadeIn: c.fadeIn ?? item.fadeIn,
    fadeOut: c.fadeOut ?? item.fadeOut,
    duck: c.duck ?? item.duck,
  };
}

function withClips(doc: EditView, clips: Clip[]): EditView {
  return { ...doc, clips };
}

/** Commands that keep every cut where it is, or (Brand Kit) move the layers themselves. */
const LAYERS_STAY = new Set<Command['type']>(['apply_brand', 'switch_angle']);

/** Runs one command. Titles and graphics stay on the footage they were placed on. */
export function applyCommand(doc: EditView, cmd: Command, ctx: ExecContext): ExecResult {
  const r = execute(doc, cmd, ctx);
  if (r.doc.clips === doc.clips || !doc.overlays.length || LAYERS_STAY.has(cmd.type)) return r;
  const f = followClips(r.doc.overlays, doc.clips, r.doc.clips);
  if (f.overlays === r.doc.overlays && !f.orphaned) return r;
  const notes = f.orphaned ? [...r.notes, `${f.orphaned} title(s) or graphic(s) sat on footage that was cut; kept at the cut, so check them`] : r.notes;
  return { doc: { ...r.doc, overlays: f.overlays }, notes };
}

/** Throws unless every id is a clip in the edit, so a wrong id is never reported as done. */
function requireClips(doc: EditView, ids: readonly string[] | undefined) {
  for (const i of ids ?? []) requireClip(doc, i);
}

/** Seconds of the edit these ranges cover. Throws when they all lie outside it. */
function coveredSeconds(doc: EditView, ranges: readonly TimeRange[]): number {
  const total = sequenceDuration(doc.clips);
  const s = normalizeRanges(ranges).reduce((a, r) => a + Math.max(0, Math.min(r.end, total) - r.start), 0);
  if (s <= 0) throw new CommandError(`That range is outside the edit, which is ${total.toFixed(1)}s long.`);
  return s;
}

function execute(doc: EditView, cmd: Command, ctx: ExecContext): ExecResult {
  const { index, newId } = ctx;
  switch (cmd.type) {
    case 'split_clip': {
      const before = doc.clips.length;
      const clips = splitAt(doc.clips, cmd.at, newId);
      return { doc: withClips(doc, clips), notes: clips.length > before ? ['Split 1 clip'] : ['Nothing to split there'] };
    }
    case 'trim_clip': {
      const c = requireClip(doc, cmd.clipId);
      const asset = doc.assets[c.assetId];
      return {
        doc: withClips(doc, trimClip(doc.clips, c.id, asset.duration, { in: cmd.in, out: cmd.out })),
        notes: ['Trimmed 1 clip'],
      };
    }
    case 'delete_clip': {
      requireClip(doc, cmd.clipId);
      return { doc: withClips(doc, doc.clips.filter((c) => c.id !== cmd.clipId)), notes: ['Deleted 1 clip'] };
    }
    case 'move_clip': {
      requireClip(doc, cmd.clipId);
      return { doc: withClips(doc, moveClip(doc.clips, cmd.clipId, cmd.toIndex)), notes: ['Moved 1 clip'] };
    }
    case 'remove_ranges': {
      const total = coveredSeconds(doc, cmd.ranges);
      return {
        doc: withClips(doc, removeTimelineRanges(doc.clips, cmd.ranges, newId)),
        notes: [`Cut ${cmd.ranges.length} range(s), ${total.toFixed(1)}s`],
      };
    }
    case 'keep_ranges': {
      coveredSeconds(doc, cmd.ranges);
      return {
        doc: withClips(doc, keepTimelineRanges(doc.clips, cmd.ranges, newId)),
        notes: [`Kept ${cmd.ranges.length} range(s)`],
      };
    }
    case 'prepend_range': {
      if (cmd.end <= cmd.start) throw new CommandError('The hook range must end after it starts.');
      const pieces = timelineToSource(doc.clips, { start: cmd.start, end: cmd.end });
      if (pieces.length === 0) throw new CommandError('That range is outside the edit.');
      const hook = pieces.map((p) => ({ ...doc.clips[p.clipIndex], id: newId(), in: p.start, out: p.end }));
      const rest = cmd.removeOriginal ? removeTimelineRanges(doc.clips, [{ start: cmd.start, end: cmd.end }], newId) : doc.clips;
      const len = hook.reduce((a, c) => a + clipLength(c), 0);
      return { doc: withClips(doc, [...hook, ...rest]), notes: [`Opened with ${len.toFixed(1)}s from ${cmd.start.toFixed(1)}s${cmd.removeOriginal ? ' (moved)' : ' (copied)'}`] };
    }
    case 'remove_silence':
    case 'smart_cuts': {
      const preset = SILENCE_PRESETS[cmd.preset];
      let clips = doc.clips;
      let count = 0;
      let removed = 0;
      let unmeasured = 0;
      for (const c of doc.clips) {
        const audio = index[c.assetId]?.audio;
        if (!audio) {
          if (doc.assets[c.assetId]?.hasAudio) unmeasured++;
          continue;
        }
        let ranges = detectSilences(audio, preset, c.in, c.out);
        if (cmd.type === 'smart_cuts') {
          // Only dead air touching the head or the tail of the clip.
          ranges = ranges.filter((r) => r.start <= c.in + 0.001 || r.end >= c.out - 0.001);
        }
        if (ranges.length === 0) continue;
        // A clip that is entirely silent is left alone rather than erased.
        const silent = ranges.reduce((a, r) => a + r.end - r.start, 0);
        if (silent >= clipLength(c) - 0.05) continue;
        const next = removeSourceRangesForClip(clips, c.id, ranges, newId);
        count += ranges.length;
        removed += silent;
        clips = next;
      }
      const notes = [
        count
          ? `${cmd.type === 'smart_cuts' ? 'Trimmed' : 'Removed'} ${count} quiet stretch${count === 1 ? '' : 'es'} (${removed.toFixed(1)}s)`
          : 'No quiet stretches found at this threshold',
      ];
      if (unmeasured) notes.push(`${unmeasured} clip(s) skipped — audio not measured yet`);
      return { doc: withClips(doc, clips), notes };
    }
    case 'match_levels': {
      let n = 0;
      const clips = doc.clips.map((c) => {
        const audio = index[c.assetId]?.audio;
        if (!audio) return c;
        const level = rangeLevelDb(audio, c.in, c.out);
        if (level <= SILENT_DB + 1) return c;
        n++;
        const gainDb = Math.max(-24, Math.min(24, cmd.targetDb - level));
        return { ...c, gainDb: Math.round(gainDb * 10) / 10 };
      });
      return { doc: withClips(doc, clips), notes: [`Levelled ${n} clip(s) to ${cmd.targetDb} dBFS`] };
    }
    case 'set_aspect': {
      return { doc: { ...doc, aspect: cmd.aspect }, notes: [`Aspect ${cmd.aspect} (${ASPECTS[cmd.aspect].name})`] };
    }
    case 'reframe': {
      let measured = 0;
      const clips = doc.clips.map((c) => {
        if (cmd.mode === 'fit') return { ...c, fit: 'fit' as const };
        if (cmd.mode === 'center') return { ...c, fit: 'fill' as const, focusX: 0.5, focusY: 0.5 };
        const framing = index[c.assetId]?.framing;
        if (framing) measured++;
        const f = rangeFocus(framing, c.in, c.out);
        return { ...c, fit: 'fill' as const, focusX: round3(f.x), focusY: round3(f.y) };
      });
      const notes =
        cmd.mode === 'content'
          ? [`Content-aware crop on ${measured} of ${clips.length} clip(s)`]
          : [cmd.mode === 'fit' ? 'Fit whole frame' : 'Centre crop'];
      return { doc: withClips(doc, clips), notes };
    }
    case 'remove_fillers': {
      let clips = doc.clips;
      let n = 0;
      let hadTranscript = false;
      for (const assetId of new Set(doc.clips.map((c) => c.assetId))) {
        const tr = index[assetId]?.transcript;
        if (!tr) continue;
        hadTranscript = true;
        const ranges: TimeRange[] = [];
        for (const seg of tr.segments)
          for (const w of seg.words) if (FILLERS.has(normalizeWord(w.text))) ranges.push({ start: w.t0, end: w.t1 });
        n += ranges.length;
        clips = removeSourceRanges(clips, assetId, ranges, newId);
      }
      if (!hadTranscript) throw new CommandError('Removing fillers needs a transcript. Transcribe the footage first.');
      return { doc: withClips(doc, clips), notes: [`Removed ${n} filler word(s)`] };
    }
    case 'remove_words': {
      if (!doc.assets[cmd.assetId]) throw new CommandError(`No media with id "${cmd.assetId}".`);
      return {
        doc: withClips(doc, removeSourceRanges(doc.clips, cmd.assetId, cmd.ranges, newId)),
        notes: [`Cut ${cmd.ranges.length} transcript selection(s)`],
      };
    }
    case 'set_captions': {
      const captions = {
        ...doc.captions,
        enabled: cmd.enabled,
        style: cmd.style ?? doc.captions.style,
        maxWords: cmd.maxWords ?? doc.captions.maxWords,
      };
      const hasAny = doc.clips.some((c) => index[c.assetId]?.transcript);
      const notes = [cmd.enabled ? `Captions on (${captions.style})` : 'Captions off'];
      if (cmd.enabled && !hasAny) notes.push('No transcript yet — captions appear once footage is transcribed');
      return { doc: { ...doc, captions }, notes };
    }
    case 'set_clip_gain': {
      requireClip(doc, cmd.clipId);
      return {
        doc: withClips(doc, doc.clips.map((c) => (c.id === cmd.clipId ? { ...c, gainDb: cmd.gainDb } : c))),
        notes: [`Clip gain ${cmd.gainDb} dB`],
      };
    }
    case 'select_highlights': {
      const ranges = pickHighlights(doc, index, cmd.targetDuration);
      if (ranges.length === 0) throw new CommandError('Nothing measured to choose highlights from yet.');
      const total = ranges.reduce((a, r) => a + r.end - r.start, 0);
      return {
        doc: withClips(doc, keepTimelineRanges(doc.clips, ranges, newId)),
        notes: [`Kept ${ranges.length} loudness-ranked moment(s), ${total.toFixed(1)}s`],
      };
    }
    case 'add_text': {
      const o = textOverlay(newId(), cmd.text, cmd.start, cmd.duration, { position: cmd.position, anim: cmd.animation });
      // Past the end of the edit it is moved back inside; say where it really went.
      const total = sequenceDuration(doc.clips);
      const [placed] = clampOverlays([o], total);
      const notes = [`Added “${cmd.text.slice(0, 40)}” at ${placed.start.toFixed(1)}s (${cmd.animation})`];
      if (placed.start < cmd.start - 0.001) notes.push(`The edit ends at ${total.toFixed(1)}s, so it was moved back from ${cmd.start.toFixed(1)}s`);
      return { doc: { ...doc, overlays: [...doc.overlays, placed] }, notes };
    }
    case 'set_look': {
      requireClips(doc, cmd.clipIds);
      const look = LOOKS[cmd.look];
      const only = cmd.clipIds ? new Set(cmd.clipIds) : null;
      let n = 0;
      const clips = doc.clips.map((c) => {
        if (only && !only.has(c.id)) return c;
        n++;
        return { ...c, effects: cmd.look === 'none' ? undefined : { ...look.effects } };
      });
      return { doc: withClips(doc, clips), notes: [`${look.label} look on ${n} clip(s)`] };
    }
    case 'set_transitions': {
      if (doc.clips.length < 2 && cmd.kind !== 'cut') return { doc, notes: ['No transition added: there are no cuts yet'] };
      const clips = doc.clips.map((c, i) => (i === 0 ? c : { ...c, transition: cmd.kind === 'cut' ? undefined : { kind: cmd.kind, duration: cmd.duration } }));
      return { doc: withClips(doc, clips), notes: [cmd.kind === 'cut' ? 'Plain cuts' : `${cmd.kind} (${cmd.duration}s) on ${Math.max(0, clips.length - 1)} cut(s)`] };
    }
    case 'punch_in': {
      const clips = doc.clips.map((c, i) => ({ ...c, scale: cmd.pattern === 'none' ? 1 : cmd.pattern === 'all' || i % 2 === 1 ? cmd.amount : 1 }));
      const n = clips.filter((c) => (c.scale ?? 1) > 1).length;
      return { doc: withClips(doc, clips), notes: [cmd.pattern === 'none' ? 'Punch-ins removed' : `Punched in ${Math.round((cmd.amount - 1) * 100)}% on ${n} clip(s)`] };
    }
    case 'apply_brand': {
      if (!doc.brand) throw new CommandError('There is no Brand Kit for this project yet. Set one up in AI Studio → Brand.');
      const r = applyBrand(doc, doc.brand, newId);
      return { doc: r.view, notes: r.notes };
    }
    case 'switch_angle': {
      const c = requireClip(doc, cmd.clipId);
      const target = doc.assets[cmd.assetId];
      if (!target || target.kind !== 'video') throw new CommandError('That angle is not a video in this project.');
      if (target.id === c.assetId) return { doc, notes: ['Already on that angle'] };
      const a = index[c.assetId]?.audio;
      const b = index[target.id]?.audio;
      const m = a && b ? audioOffset(a, b) : null;
      if (!m) throw new CommandError('Could not line up the two recordings by their sound. Both need measured audio of the same moment.');
      const tin = c.in + m.offset;
      const tout = c.out + m.offset;
      if (tin < 0 || tout > target.duration + 0.05) throw new CommandError('The other camera did not record this part.');
      return {
        doc: withClips(doc, doc.clips.map((x) => (x.id === c.id ? { ...x, assetId: target.id, in: tin, out: Math.min(tout, target.duration) } : x))),
        notes: [`Switched to “${target.name}” (offset ${m.offset.toFixed(2)}s, match ${Math.round(m.confidence * 100)}%)`],
      };
    }
    case 'sync_to_beat': {
      const beats = timelineBeats(doc.audio, (id) => index[id]?.beats);
      if (beats.length === 0) throw new CommandError('Syncing to the beat needs a music track with a detected beat. Import music first.');
      const r = snapCutsToBeats(doc.clips, beats, cmd.window, (id) => doc.assets[id]?.duration ?? Infinity);
      return { doc: withClips(doc, r.clips), notes: [r.moved ? `Moved ${r.moved} cut(s) onto the beat` : 'No cuts were close enough to a beat to move'] };
    }
    case 'set_fades':
      return {
        doc: withClips(doc, doc.clips.map((c) => ({ ...c, fadeIn: cmd.fadeIn, fadeOut: cmd.fadeOut }))),
        notes: [`Audio fades ${cmd.fadeIn}s in / ${cmd.fadeOut}s out on ${doc.clips.length} clip(s)`],
      };
    case 'duck_music': {
      if (doc.audio.length === 0) throw new CommandError('There is no music track to duck.');
      return {
        doc: { ...doc, audio: doc.audio.map((a) => ({ ...a, duck: cmd.enabled })), mix: { ...doc.mix, duckDb: cmd.duckDb } },
        notes: [cmd.enabled ? `Music ducks ${cmd.duckDb} dB under speech` : 'Ducking off'],
      };
    }
    case 'reduce_noise': {
      requireClips(doc, cmd.clipIds);
      const target = (c: Clip) => (!cmd.clipIds || cmd.clipIds.includes(c.id)) && !!doc.assets[c.assetId]?.hasAudio;
      const hit = doc.clips.filter(target);
      if (!hit.length) throw new CommandError('There are no clips with sound to clean up.');
      const strength = Math.round(cmd.strength * 100) / 100;
      const voice = cmd.mode === 'voice';
      const n = `${hit.length} clip${hit.length === 1 ? '' : 's'}`;
      const notes = [strength > 0 ? `${voice ? 'Voice isolation' : 'Noise reduction'} ${Math.round(strength * 100)}% on ${n}` : `Noise reduction off on ${n}`];
      // Voice isolation needs no measurement; the steady-noise filter uses each file's measured noise.
      const unmeasured = voice ? 0 : hit.filter((c) => !index[c.assetId]?.noise).length;
      if (strength > 0 && unmeasured) notes.push(`${unmeasured} clip${unmeasured === 1 ? '' : 's'} will be cleaned once the background noise is measured`);
      const apply = (c: Clip): Clip => {
        const next: Clip = { ...c, denoise: strength > 0 ? strength : undefined, denoiseMode: strength > 0 && voice ? 'voice' : undefined };
        if (next.denoise === undefined) delete next.denoise;
        if (next.denoiseMode === undefined) delete next.denoiseMode;
        return next;
      };
      return { doc: withClips(doc, doc.clips.map((c) => (target(c) ? apply(c) : c))), notes };
    }
    case 'add_clip': {
      const asset = requireAsset(doc, cmd.assetId);
      if (asset.kind === 'audio') throw new CommandError(`“${asset.name}” is a sound file. Use add_music for it.`);
      // A still has no footage of its own: any length is fine.
      const range = asset.kind === 'image' ? { in: 0, out: (cmd.out ?? asset.duration) - (cmd.in ?? 0) } : sourceRange(asset, cmd.in ?? 0, cmd.out ?? asset.duration);
      if (range.out - range.in < 0.05) throw new CommandError('A clip must end after it starts.');
      const at = Math.min(cmd.toIndex ?? doc.clips.length, doc.clips.length);
      return { doc: insertClip(doc, asset, newId(), range, at), notes: [`Added ${(range.out - range.in).toFixed(1)}s of “${asset.name}” as clip ${at + 1}`] };
    }
    case 'edit_layer': {
      const o = requireLayer(doc, cmd.layerId);
      const words = cmd.text !== undefined || cmd.size !== undefined || cmd.color !== undefined;
      if (words && o.kind !== 'text') throw new CommandError(`“${o.name}” is not a title, so it has no text, size or colour to change.`);
      const total = sequenceDuration(doc.clips);
      if (cmd.start !== undefined && cmd.start >= total) throw new CommandError(`The edit is ${total.toFixed(1)}s long, so nothing can start at ${cmd.start.toFixed(1)}s.`);
      const next: Overlay = {
        ...o,
        ...(cmd.text !== undefined ? { text: cmd.text, name: cmd.text.split('\n')[0].slice(0, 32) || o.name } : {}),
        ...(cmd.size !== undefined ? { size: cmd.size } : {}),
        ...(cmd.color !== undefined ? { color: cmd.color } : {}),
        ...(cmd.position !== undefined ? placeAt(cmd.position) : {}),
        ...(cmd.animation !== undefined ? { animIn: cmd.animation, animOut: cmd.animation === 'kinetic' || cmd.animation === 'typewriter' ? ('fade' as const) : cmd.animation } : {}),
        start: cmd.start ?? o.start,
        duration: cmd.duration ?? o.duration,
      };
      const [placed] = clampOverlays([next], total);
      const notes = [`Changed “${placed.name}”`];
      if (cmd.duration !== undefined && placed.duration < cmd.duration - 0.001) notes.push(`Shortened to ${placed.duration.toFixed(1)}s, where the edit ends`);
      return { doc: { ...doc, overlays: doc.overlays.map((x) => (x.id === o.id ? placed : x)) }, notes };
    }
    case 'delete_layer': {
      const o = requireLayer(doc, cmd.layerId);
      return { doc: { ...doc, overlays: doc.overlays.filter((x) => x.id !== o.id) }, notes: [`Removed “${o.name}”`] };
    }
    case 'add_music': {
      const asset = requireAsset(doc, cmd.assetId);
      if (asset.kind !== 'audio') throw new CommandError(`“${asset.name}” is not a sound file, so it cannot go on the music track.`);
      const item = changedMusic(doc, musicItem(asset, newId()), cmd);
      return { doc: { ...doc, audio: [...doc.audio, item] }, notes: [`Added “${asset.name}” at ${item.start.toFixed(1)}s (${item.gainDb} dB)`] };
    }
    case 'edit_music': {
      const a = requireMusic(doc, cmd.musicId);
      const next = changedMusic(doc, a, cmd);
      return { doc: { ...doc, audio: doc.audio.map((x) => (x.id === a.id ? next : x)) }, notes: [`Changed “${doc.assets[a.assetId]?.name ?? 'music'}” (${next.gainDb} dB, from ${next.start.toFixed(1)}s)`] };
    }
    case 'delete_music': {
      const a = requireMusic(doc, cmd.musicId);
      return { doc: { ...doc, audio: doc.audio.filter((x) => x.id !== a.id) }, notes: [`Removed “${doc.assets[a.assetId]?.name ?? 'music'}” from the music track`] };
    }
    case 'rename_project':
      return { doc: { ...doc, projectName: cmd.name }, notes: [`Renamed to "${cmd.name}"`] };
  }
}

function removeSourceRangesForClip(clips: Clip[], clipId: string, ranges: TimeRange[], newId: () => string): Clip[] {
  const out: Clip[] = [];
  for (const c of clips) {
    if (c.id !== clipId) out.push(c);
    else out.push(...removeSourceRanges([c], c.assetId, ranges, newId));
  }
  return out;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Deterministic highlight picker: candidate windows (transcript sentences when
 * available, else 4s windows) ranked by measured loudness, kept in time order.
 */
export function pickHighlights(doc: EditView, index: ProjectIndex, target: number): TimeRange[] {
  type Cand = { start: number; end: number; score: number };
  const cands: Cand[] = [];
  let t = 0;
  for (const c of doc.clips) {
    const len = clipLength(c);
    const idx = index[c.assetId];
    const audio = idx?.audio;
    const segs = idx?.transcript?.segments.filter((s) => s.t1 > c.in && s.t0 < c.out);
    if (segs && segs.length) {
      for (const s of segs) {
        const a = Math.max(c.in, s.t0);
        const b = Math.min(c.out, s.t1);
        if (b - a < 0.8) continue;
        const score = audio ? rangeMeanDb(audio, a, b) : 0;
        cands.push({ start: t + (a - c.in), end: t + (b - c.in), score });
      }
    } else if (audio) {
      for (let o = 0; o < len; o += 4) {
        const b = Math.min(len, o + 4);
        if (b - o < 1) continue;
        cands.push({ start: t + o, end: t + b, score: rangeMeanDb(audio, c.in + o, c.in + b) });
      }
    }
    t += len;
  }
  if (cands.length === 0) return [];
  const chosen: Cand[] = [];
  let total = 0;
  for (const cand of cands.slice().sort((a, b) => b.score - a.score)) {
    if (total >= target - 0.05) break;
    const room = target - total;
    const len = cand.end - cand.start;
    chosen.push(len > room ? { ...cand, end: cand.start + room } : cand);
    total += Math.min(len, room);
  }
  return normalizeRanges(chosen);
}

export interface PlanPreview {
  doc: EditView;
  steps: { command: Command; notes: string[]; error?: string }[];
  ok: boolean;
  /** Every step ran, but the edit would be exactly as it was. */
  unchanged: boolean;
  before: { duration: number; clips: number; aspect: string };
  after: { duration: number; clips: number; aspect: string };
}

/** Dry-run a plan. The whole plan fails if any step fails (atomic apply). */
export function previewPlan(doc: EditView, plan: EditPlan, ctx: ExecContext): PlanPreview {
  let cur = doc;
  let ok = true;
  const steps: PlanPreview['steps'] = [];
  for (const command of plan.commands) {
    if (!ok) {
      steps.push({ command, notes: [], error: 'Skipped — an earlier step failed' });
      continue;
    }
    try {
      const r = applyCommand(cur, command, ctx);
      cur = r.doc;
      steps.push({ command, notes: r.notes });
    } catch (e) {
      ok = false;
      steps.push({ command, notes: [], error: e instanceof Error ? e.message : String(e) });
    }
  }
  if (ok && cur.clips.length === 0 && doc.clips.length > 0) {
    ok = false;
    steps.push({ command: plan.commands[plan.commands.length - 1], notes: [], error: 'This plan would remove every clip.' });
  }
  const stat = (d: EditView) => ({ duration: sequenceDuration(d.clips), clips: d.clips.length, aspect: d.aspect });
  const unchanged = ok && (cur === doc || JSON.stringify(cur) === JSON.stringify(doc));
  return { doc: cur, steps, ok, unchanged, before: stat(doc), after: stat(cur) };
}

/** Timeline time under the playhead, for commands that need "here". */
export function clipAt(doc: EditView, t: number): Clip | null {
  return locate(doc.clips, t)?.clip ?? null;
}

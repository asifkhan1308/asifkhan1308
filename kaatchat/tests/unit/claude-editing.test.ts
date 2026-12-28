// Bugs found by driving the editor the way Claude does (28 December 2026).
import { describe, expect, it, vi } from 'vitest';
import { applyCommand, previewPlan } from '../../src/engine/commands/execute';
import { CommandSchema, extractJson, type CommandInput } from '../../src/engine/commands/schema';
import { textOverlay } from '../../src/engine/overlays';
import { sequenceDuration } from '../../src/engine/timeline';
import type { EditView } from '../../src/engine/types';
import { createProvider } from '../../src/ai/providers';
import { asset, clip, doc, seqId } from './helpers';

const ctx = { index: {}, newId: seqId };
const run = (d: EditView, ...cmds: CommandInput[]) => cmds.reduce((v, c) => applyCommand(v, CommandSchema.parse(c), ctx).doc, d);
const notes = (d: EditView, c: CommandInput) => applyCommand(d, CommandSchema.parse(c), ctx).notes.join(' · ');
const ten = (...titles: [string, number, number][]): EditView => ({
  ...doc([clip('c', 'A', 0, 10)], [asset('A', 10), asset('B', 10)]),
  overlays: titles.map(([id, start, len]) => textOverlay(id, id, start, len)),
});
const at = (d: EditView, id: string) => {
  const o = d.overlays.find((x) => x.id === id)!;
  return [Math.round(o.start * 100) / 100, Math.round(o.duration * 100) / 100];
};

describe('titles stay on their footage', () => {
  it('moves with a cut before it, and stays put for a cut after it', () => {
    const d = ten(['t', 5, 2]);
    expect(at(run(d, { type: 'remove_ranges', ranges: [{ start: 0, end: 3 }] }), 't')).toEqual([2, 2]);
    expect(at(run(d, { type: 'remove_ranges', ranges: [{ start: 8, end: 9 }] }), 't')).toEqual([5, 2]);
  });
  it('a cut inside a title shortens it, so the next title does not overlap it', () => {
    const r = run(ten(['a', 0, 4], ['b', 4, 4]), { type: 'remove_ranges', ranges: [{ start: 1, end: 2 }] });
    expect(at(r, 'a')).toEqual([0, 3]);
    expect(at(r, 'b')).toEqual([3, 4]);
  });
  it('a title keeps up to a second when only a sliver of its footage is left', () => {
    expect(at(run(ten(['t', 2, 3]), { type: 'remove_ranges', ranges: [{ start: 2.2, end: 6 }] }), 't')).toEqual([2, 1]);
  });
  it('a title whose footage is all gone is kept at the cut, and the plan says so', () => {
    const d = ten(['t', 5, 1]);
    const cut: CommandInput = { type: 'remove_ranges', ranges: [{ start: 4, end: 7 }] };
    expect(at(run(d, cut), 't')).toEqual([4, 1]);
    expect(notes(d, cut)).toContain('1 title(s) or graphic(s) sat on footage that was cut');
  });
  it('follows clips that are moved or deleted, even when two clips use the same file', () => {
    const d = { ...ten(['t', 6, 1]), clips: [clip('x', 'A', 0, 4), clip('y', 'A', 0, 4), clip('z', 'B', 0, 4)] };
    expect(at(run(d, { type: 'move_clip', clipId: 'y', toIndex: 0 }), 't')).toEqual([2, 1]);
    expect(at(run(d, { type: 'delete_clip', clipId: 'x' }), 't')).toEqual([2, 1]);
    expect(at(run(d, { type: 'keep_ranges', ranges: [{ start: 1, end: 2 }, { start: 5, end: 8 }] }), 't')).toEqual([2, 1]);
  });
  it('a copied hook leaves titles on the original; a moved hook takes them along', () => {
    const d = ten(['t', 6, 1]);
    expect(at(run(d, { type: 'prepend_range', start: 5, end: 8, removeOriginal: false }), 't')).toEqual([9, 1]);
    expect(at(run(d, { type: 'prepend_range', start: 5, end: 8, removeOriginal: true }), 't')).toEqual([1, 1]);
  });
  it('a split changes no title, and a watermark always covers the whole edit', () => {
    const d = ten(['t', 4, 3]);
    expect(run(d, { type: 'split_clip', at: 5 }).overlays).toBe(d.overlays);
    const w = { ...d, overlays: [{ ...textOverlay('w', 'w', 0, 10), role: 'watermark' as const }] };
    expect(at(run(w, { type: 'prepend_range', start: 5, end: 8, removeOriginal: false }), 'w')).toEqual([0, 13]);
    expect(at(run(w, { type: 'remove_ranges', ranges: [{ start: 0, end: 3 }] }), 'w')).toEqual([0, 7]);
  });
  it('every surviving title still starts on the same footage after many random cuts', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const source = (d: EditView, t: number) => {
      let s = 0;
      for (const c of d.clips) {
        if (t < s + c.out - c.in - 1e-4) return c.in + t - s;
        s += c.out - c.in;
      }
      return NaN;
    };
    for (let k = 0; k < 200; k++) {
      const start = rnd() * 8;
      const d = ten(['t', start, 1]);
      const ranges = Array.from({ length: 3 }, () => ({ start: rnd() * 9, end: 0 })).map((r) => ({ start: r.start, end: r.start + 0.1 + rnd() }));
      if (ranges.some((r) => r.start < start + 0.04 && r.end > start - 0.04)) continue;
      const r = run(d, { type: 'remove_ranges', ranges });
      expect(source(r, r.overlays[0].start + 1e-3)).toBeCloseTo(start + 1e-3, 2);
    }
  });
});

describe('a step that does nothing is not reported as done', () => {
  const d = ten();
  const plan = (...commands: CommandInput[]) => previewPlan(d, { summary: '', commands: commands.map((c) => CommandSchema.parse(c)) }, ctx);
  it('refuses ranges outside the edit and unknown clips', () => {
    for (const c of [
      { type: 'remove_ranges', ranges: [{ start: 50, end: 60 }] },
      { type: 'keep_ranges', ranges: [{ start: 50, end: 60 }] },
      { type: 'set_look', look: 'bw', clipIds: ['nope'] },
      { type: 'reduce_noise', strength: 0.5, clipIds: ['c', 'nope'] },
    ] as CommandInput[])
      expect(plan(c).ok, JSON.stringify(c)).toBe(false);
    expect(plan({ type: 'remove_ranges', ranges: [{ start: 50, end: 60 }] }).steps[0].error).toContain('10.0s long');
  });
  it('reports the length really cut, and where a late title really went', () => {
    expect(notes(d, { type: 'remove_ranges', ranges: [{ start: 9, end: 60 }] })).toContain('1.0s');
    const late = applyCommand(d, CommandSchema.parse({ type: 'add_text', text: 'LATE', start: 500 }), ctx);
    expect(late.doc.overlays[0]).toMatchObject({ start: 7, duration: 3 });
    expect(late.notes.join(' ')).toMatch(/at 7\.0s.*ends at 10\.0s/);
  });
  it('flags a plan that would leave the edit as it was', () => {
    expect(plan({ type: 'set_transitions', kind: 'dissolve' })).toMatchObject({ ok: true, unchanged: true });
    expect(plan({ type: 'set_aspect', aspect: d.aspect })).toMatchObject({ ok: true, unchanged: true });
    expect(plan({ type: 'split_clip', at: 5 })).toMatchObject({ ok: true, unchanged: false });
    expect(sequenceDuration(plan({ type: 'split_clip', at: 5 }).doc.clips)).toBe(10);
  });
});

describe('model replies', () => {
  const p = '{"summary":"ok","commands":[{"type":"split_clip","at":2}]}';
  const want = JSON.parse(p);
  it('finds the plan among prose that has braces of its own', () => {
    expect(extractJson(`I looked at {this} edit. ${p}`)).toEqual(want);
    expect(extractJson(`Use {} or { here: ${p} — done {ok}`)).toEqual(want);
    expect(extractJson(`Text \`\`\`js\nfoo\n\`\`\` then\n${p}`)).toEqual(want);
  });
  it('never passes off part of a cut-off or broken reply as the plan', () => {
    expect(() => extractJson('{"summary":"x","commands":[{"type":"split_clip","at":2},{"ty')).toThrow(/unterminated/);
    expect(() => extractJson('{"summary":"x",,"commands":[{"type":"split_clip","at":2}]}')).toThrow();
  });
  const reply = async (status: number, body: unknown) => {
    const calls = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'retry-after-ms': '1' } }));
    vi.stubGlobal('fetch', calls);
    vi.stubGlobal('sessionStorage', { getItem: () => 'sk-ant-test-key' });
    try {
      return await createProvider('claude', { enabled: true, model: 'claude-opus-5-5' }).generateText({ system: 's', user: 'u', json: true }).then(String, (e: Error) => e.message);
    } finally {
      vi.unstubAllGlobals();
    }
  };
  it('explains an overloaded, failing or cut-off Claude in plain words', async () => {
    expect(await reply(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })).toMatch(/^Claude is overloaded right now/);
    expect(await reply(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low.' } })).toBe('Anthropic returned 400: Your credit balance is too low.');
    expect(await reply(200, { type: 'message', stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"summ' }] })).toMatch(/^Claude ran out of room/);
  });
});

// What the Claude connection added to the editor itself: commands for clips,
// titles and music, a fuller context, memory between requests, long transcripts
// and the tools Claude is given.
import { beforeEach, describe, expect, it } from 'vitest';
import { buildContext, requestPlan, transcriptText } from '../../src/ai/planner';
import type { AIProvider, ChatRequest } from '../../src/ai/types';
import { createProvider } from '../../src/ai/providers';
import { runTool, toolList, TOOLS, transcriptPart } from '../../src/connect/tools';
import { setOpenEditor } from '../../src/connect/open';
import { CommandError, applyCommand } from '../../src/engine/commands/execute';
import { COMMAND_DOCS, CommandSchema, type CommandInput } from '../../src/engine/commands/schema';
import { newSequence } from '../../src/engine/project';
import { EditorStore } from '../../src/engine/store';
import type { EditView, ProjectIndex, Transcript } from '../../src/engine/types';
import type { ConnectBridge } from '../../src/platform/desktop';
import type { EditorSession } from '../../src/app/session';
import { asset, clip, doc, projectOf, seqId } from './helpers';

const song = asset('S', 90, { kind: 'audio', name: 'song.mp3', width: 0, height: 0 });
const still = asset('I', 5, { kind: 'image', name: 'logo.png', hasAudio: false });
const base = () => doc([clip('c1', 'A', 0, 10), clip('c2', 'A', 20, 30)], [asset('A', 60), asset('B', 8), song, still]);
const run = (d: EditView, c: CommandInput, index: ProjectIndex = {}) => applyCommand(d, CommandSchema.parse(c), { index, newId: seqId });

describe('new commands', () => {
  it('puts media from the bin on the timeline, and titles stay on their footage', () => {
    const titled = run(base(), { type: 'add_text', text: 'Hi', start: 12, duration: 2 }).doc;
    const d = run(titled, { type: 'add_clip', assetId: 'B', in: 2, out: 5, toIndex: 1 }).doc;
    expect(d.clips.map((c) => [c.assetId, c.in, c.out])).toEqual([['A', 0, 10], ['B', 2, 5], ['A', 20, 30]]);
    expect(d.overlays[0].start).toBeCloseTo(15);
    expect(run(base(), { type: 'add_clip', assetId: 'I', out: 12 }).doc.clips[2]).toMatchObject({ assetId: 'I', in: 0, out: 12 });
  });

  it('sets the shape from the first clip on an empty timeline', () => {
    const d = run(doc([], [asset('V', 5, { width: 1080, height: 1920 })]), { type: 'add_clip', assetId: 'V' }).doc;
    expect(d.aspect).toBe('9:16');
  });

  it('refuses clips that cannot be, in words', () => {
    expect(() => run(base(), { type: 'add_clip', assetId: 'S' })).toThrow(/Use add_music/);
    expect(() => run(base(), { type: 'add_clip', assetId: 'B', in: 9 })).toThrow(/8\.0s long/);
    expect(() => run(base(), { type: 'add_clip', assetId: 'nope' })).toThrow(CommandError);
  });

  it('changes and removes a title', () => {
    let d = run(base(), { type: 'add_text', text: 'Old', start: 1, duration: 2 }).doc;
    const layerId = d.overlays[0].id;
    d = run(d, { type: 'edit_layer', layerId, text: 'New', position: 'top', size: 0.1, color: '#ff0000', start: 18, duration: 9 }).doc;
    expect(d.overlays[0]).toMatchObject({ id: layerId, text: 'New', name: 'New', y: 0.14, size: 0.1, color: '#ff0000', start: 18, duration: 2 });
    expect(() => run(d, { type: 'edit_layer', layerId, start: 25 })).toThrow(/20\.0s long/);
    expect(run(d, { type: 'delete_layer', layerId }).doc.overlays).toEqual([]);
    expect(() => run(d, { type: 'delete_layer', layerId: 'x' })).toThrow(/No title/);
  });

  it('adds, changes and removes music', () => {
    let d = run(base(), { type: 'add_music', assetId: 'S', start: 2, gainDb: -12 }).doc;
    const musicId = d.audio[0].id;
    expect(d.audio[0]).toMatchObject({ start: 2, in: 0, out: 90, gainDb: -12, duck: true });
    d = run(d, { type: 'edit_music', musicId, gainDb: -20, out: 15, duck: false }).doc;
    expect(d.audio[0]).toMatchObject({ start: 2, in: 0, out: 15, gainDb: -20, duck: false });
    expect(() => run(d, { type: 'edit_music', musicId, start: 50 })).toThrow(/would not be heard/);
    expect(() => run(d, { type: 'edit_music', musicId, in: 14.99 })).toThrow(/nothing to use/);
    expect(() => run(d, { type: 'add_music', assetId: 'A' })).toThrow(/not a sound file/);
    expect(run(d, { type: 'delete_music', musicId }).doc.audio).toEqual([]);
  });
});

const say = (n: number, len = 60): Transcript => ({
  model: 't',
  language: 'en',
  createdAt: 0,
  segments: Array.from({ length: n }, (_, i) => ({ t0: i * 5, t1: i * 5 + 4, text: `${i} ${'word '.repeat(len / 5)}`.trim(), words: [{ t0: i * 5, t1: i * 5 + 1, text: `${i}` }] })),
});

function provider(network: 'internet' | 'localhost', replies: string[]): AIProvider & { calls: ChatRequest[] } {
  const calls: ChatRequest[] = [];
  return {
    calls,
    info: { ...createProvider('claude', { enabled: true, model: 'x' }).info, network },
    async generateText(req) {
      calls.push(req);
      return replies.shift() ?? '{"summary":"ok","commands":[]}';
    },
    testConnection: async () => 'ok',
  };
}

describe('what the AI is told', () => {
  it('names titles, music, the media bin and captions', () => {
    let d = run(base(), { type: 'add_text', text: 'Hello', start: 1 }).doc;
    d = run(d, { type: 'add_music', assetId: 'S' }).doc;
    const ctx = buildContext(d, {}, 0);
    expect(ctx.layers).toEqual([{ id: d.overlays[0].id, kind: 'text', text: 'Hello', name: 'Hello', start: 1, end: 4 }]);
    expect(ctx.music[0]).toMatchObject({ id: d.audio[0].id, media: 'song.mp3', gainDb: -6 });
    expect(ctx.mediaBin.map((m) => [m.assetId, m.onTimeline])).toEqual([['A', true], ['B', false], ['S', true], ['I', false]]);
  });

  it('sends earlier requests along, with what became of them', async () => {
    const p = provider('internet', []);
    await requestPlan(p, base(), {}, 'a bit shorter', 0, undefined, [{ request: 'add a title', summary: 'Added a title', outcome: 'undone' }]);
    expect(p.calls[0].user).toContain('"request":"add a title"');
    expect(p.calls[0].user).toContain('"outcome":"undone"');
    expect(p.calls[0].user.trimEnd().endsWith('Request: a bit shorter')).toBe(true);
  });

  it('sends a two-hour transcript whole to a cloud model', async () => {
    const d = doc([clip('c', 'L', 0, 7200)], [asset('L', 7200)]);
    const p = provider('internet', []);
    const r = await requestPlan(p, d, { L: { transcript: say(1440) } }, 'x', 0);
    expect(r.note).toBeUndefined();
    expect(p.calls[0].user).toContain('[7195,7199,"1439 ');
  });

  it('says what was left out when a local model cannot take it all', async () => {
    const d = doc([clip('c', 'L', 0, 7200)], [asset('L', 7200)]);
    const p = provider('localhost', []);
    const r = await requestPlan(p, d, { L: { transcript: say(1440) } }, 'x', 0);
    expect(r.note).toMatch(/only up to \d+:\d\d/);
    expect(p.calls[0].user).toContain(r.note!);
    expect(p.calls[0].user.length).toBeLessThan(62_000);
  });

  it('never cuts a sentence in half', () => {
    const d = doc([clip('c', 'L', 0, 100)], [asset('L', 100)]);
    const { text } = transcriptText(buildContext(d, { L: { transcript: say(20) } }, 0), 300);
    for (const line of text.split('\n').filter((l) => l.startsWith('['))) expect(() => JSON.parse(line)).not.toThrow();
  });
});

describe('tools for a connected Claude', () => {
  let store: EditorStore;
  let told: string[];
  let undo: (() => void) | undefined;
  let frames: boolean;
  const bridge = { status: async () => ({ frames }) } as unknown as ConnectBridge;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await runTool(name, args, { callId: '1', bridge, tell: (t, u) => (told.push(t), (undo = u)) });
    const c = r.content[0];
    const text = c.type === 'text' ? c.text : '';
    return { error: r.isError ? text : undefined, value: r.isError ? undefined : JSON.parse(text) };
  };
  const session = (s: EditorStore) => ({ store: s, jobs: { getSnapshot: () => [], whenSettled: async () => [] } }) as unknown as EditorSession;

  beforeEach(() => {
    store = new EditorStore(projectOf(base()), { A: { transcript: say(12) } });
    told = [];
    undo = undefined;
    frames = false;
    setOpenEditor({ projectId: store.project.id, session: session(store), time: () => 3 });
    // Start as if Claude last read another project.
    const other = new EditorStore(projectOf(base()));
    setOpenEditor({ projectId: 'other', session: session(other), time: () => 0 });
    return call('get_project').then(() => setOpenEditor({ projectId: store.project.id, session: session(store), time: () => 3 }));
  });

  it('describes every command and gives each tool a usable schema', () => {
    const list = toolList();
    expect(new Set(list.map((t) => t.name)).size).toBe(list.length);
    for (const t of list) {
      expect(t.name).toMatch(/^[a-z_]{1,64}$/);
      expect(t).not.toHaveProperty('run');
      for (const k of t.inputSchema.required ?? []) expect(t.inputSchema.properties).toHaveProperty(k);
    }
    const edit = TOOLS.find((t) => t.name === 'edit')!;
    for (const type of Object.keys(COMMAND_DOCS)) expect(edit.description).toContain(`"type":"${type}"`);
  });

  it('will not change a project Claude has not read', async () => {
    expect((await call('edit', { summary: 's', commands: [{ type: 'delete_clip', clipId: 'c1' }] })).error).toMatch(/not what you last read/);
    expect(store.doc.clips).toHaveLength(2);
    await call('get_project');
    expect((await call('edit', { summary: 'Cut one', commands: [{ type: 'delete_clip', clipId: 'c1' }] })).value.changed).toBe(true);
  });

  it('notices when the person switches sequence', async () => {
    await call('get_project');
    store.createSequence(newSequence('Reel'));
    expect((await call('edit', { summary: 's', commands: [{ type: 'set_aspect', aspect: '1:1' }] })).error).toMatch(/“Reel” open/);
  });

  it('edits as one undo step, tells the person, and dry runs change nothing', async () => {
    await call('get_project');
    const commands = [{ type: 'set_aspect', aspect: '9:16' }, { type: 'add_text', text: 'Hi' }];
    const dry = await call('edit', { summary: 'Vertical with a title', commands, dryRun: true });
    expect(dry.value).toMatchObject({ changed: false, dryRun: true, after: { aspect: '9:16' } });
    expect(store.canUndo).toBe(false);
    await call('edit', { summary: 'Vertical with a title', commands });
    expect(told).toEqual(['Claude: Vertical with a title']);
    expect(store.history).toHaveLength(1);
    expect(store.history[0]).toMatchObject({ source: 'ai', label: 'Vertical with a title' });
    undo!();
    expect(store.doc.aspect).toBe('16:9');
  });

  it('the Undo button never undoes something newer', async () => {
    await call('get_project');
    await call('edit', { summary: 'x', commands: [{ type: 'set_aspect', aspect: '1:1' }] });
    store.run([{ type: 'rename_project', name: 'Mine' }], 'Rename');
    undo!();
    expect(store.doc.projectName).toBe('Mine');
  });

  it('changes nothing when one command fails or is made up', async () => {
    await call('get_project');
    const before = store.project;
    expect((await call('edit', { summary: 's', commands: [{ type: 'set_aspect', aspect: '1:1' }, { type: 'delete_clip', clipId: 'zz' }] })).error).toMatch(/Nothing was changed.*No clip with id/s);
    expect((await call('edit', { summary: 's', commands: [{ type: 'run_shell', cmd: 'ls' }] })).error).toMatch(/not valid/);
    expect((await call('edit', { summary: 's', commands: [{ type: 'remove_ranges', ranges: [{ start: 0, end: 20 }] }] })).error).toBeTruthy();
    expect((await call('edit', { summary: 's', commands: [{ type: 'set_aspect', aspect: '1:1' }], force: true })).error).toMatch(/“force” is not something/);
    expect(store.project).toBe(before);
  });

  it('undoes its own steps but leaves the person’s alone', async () => {
    await call('get_project');
    await call('edit', { summary: 'square', commands: [{ type: 'set_aspect', aspect: '1:1' }] });
    expect((await call('undo')).value.undid).toBe('square');
    expect((await call('redo')).value.redid).toBe('square');
    store.run([{ type: 'rename_project', name: 'Mine' }], 'Rename');
    expect((await call('undo')).error).toMatch(/the person’s own/);
    expect(store.doc.projectName).toBe('Mine');
  });

  it('works with sequences', async () => {
    const id = (await call('get_project')).value.sequences[0].id;
    const made = (await call('sequences', { action: 'create', name: 'Teaser', ranges: [{ start: 1, end: 4 }] })).value;
    expect(made.sequences.map((s: { name: string }) => s.name)).toEqual(['Main edit', 'Teaser']);
    expect(made.project.duration).toBe(3);
    expect((await call('sequences', { action: 'delete', sequenceId: made.sequences[1].id })).value.sequences).toHaveLength(1);
    expect((await call('sequences', { action: 'delete', sequenceId: id })).error).toMatch(/at least one/);
    expect((await call('sequences', { action: 'switch', sequenceId: 'x' })).error).toMatch(/No sequence/);
  });

  it('keeps the picture private unless frames are allowed', async () => {
    expect((await call('view_frames', { times: [1] })).error).toMatch(/not allowed still frames/);
  });

  it('says what is in the way when nothing usable is open', async () => {
    setOpenEditor(null);
    expect((await call('get_project')).error).toMatch(/No project is open/);
    setOpenEditor({ projectId: 'p', waiting: 'Kaatchat is asking the person whether to restore unsaved changes.' });
    expect((await call('get_project')).error).toMatch(/restore unsaved/);
  });

  it('gives a long transcript in parts that join with nothing lost or repeated', () => {
    const d = doc([clip('c', 'L', 0, 7200)], [asset('L', 7200)]);
    const index = { L: { transcript: say(1440) } };
    const seen: string[] = [];
    let from: number | undefined = 0;
    let parts = 0;
    while (from !== undefined) {
      const p = transcriptPart(d, index, from, Infinity, false);
      expect(JSON.stringify(p).length).toBeLessThan(35_000);
      seen.push(...p.transcript.map((r) => r[2].split(' ')[0]));
      from = p.nextStart;
      parts++;
    }
    expect(parts).toBeGreaterThan(2);
    expect(seen).toEqual(Array.from({ length: 1440 }, (_, i) => String(i)));
    expect(transcriptPart(d, index, 10, 20, true).transcript).toEqual([[10, 11, '2'], [15, 16, '3']]);
  });
});

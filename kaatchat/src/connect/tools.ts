// The tools Claude gets when it is connected from outside the app. They use the
// same typed commands, validation, dry run and undo steps as the Ask box; there
// is no other way in. Nothing here can delete a project or a file.

import { buildContext } from '../ai/planner';
import type { EditorSession } from '../app/session';
import { COMMAND_DOCS, validatePlan } from '../engine/commands/schema';
import { DEFAULT_OUTPUT } from '../engine/encode';
import { EXPORT_PRESETS, exportProject, projectExportSize, type ExportOptions } from '../engine/export';
import { media } from '../engine/media';
import { listProjects, saveProject } from '../engine/persist';
import { insertClip, newProject, newSequence } from '../engine/project';
import { clipLength, clipStarts, sequenceDuration } from '../engine/timeline';
import type { EditView, MediaAsset } from '../engine/types';
import type { ConnectBridge, ToolResult } from '../platform/desktop';
import { openEditor, whenOpen } from './open';

type Args = Record<string, unknown>;
export interface ToolContext {
  callId: string;
  bridge: ConnectBridge;
  /** Tells the person what Claude just did. */
  tell(text: string, undo?: () => void): void;
}
interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: false };
  run(args: Args, ctx: ToolContext): Promise<ToolResult>;
}

/** Something Claude can act on; its message is the whole answer. */
export class ToolError extends Error {}

const r2 = (v: number) => Math.round(v * 100) / 100;
const json = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

// ---------------------------------------------------------------- arguments

const str = (a: Args, k: string): string => {
  const v = a[k];
  if (typeof v !== 'string' || !v.trim()) throw new ToolError(`“${k}” is needed and must be text.`);
  return v;
};
const optStr = (a: Args, k: string) => (a[k] === undefined || a[k] === null ? undefined : str(a, k));
const optNum = (a: Args, k: string, min: number, max: number): number | undefined => {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new ToolError(`“${k}” must be a number from ${min} to ${max}.`);
  return v;
};
const list = (a: Args, k: string, max: number): unknown[] => {
  const v = a[k];
  if (!Array.isArray(v) || !v.length) throw new ToolError(`“${k}” is needed and must be a list.`);
  if (v.length > max) throw new ToolError(`“${k}” can hold at most ${max}.`);
  return v;
};

// ---------------------------------------------------------------- the open project

function current() {
  const e = openEditor();
  if (!e) throw new ToolError('No project is open in the video editor. Use list_projects and open_project, or create_project.');
  if (!e.session) throw new ToolError(e.waiting);
  return e;
}

/**
 * The project and sequence Claude last read. If the person has moved to another
 * one since, a change is refused rather than made in the wrong place.
 */
let seen = '';
const where = (s: EditorSession) => `${s.store.project.id}/${s.store.project.activeSequenceId}`;
function currentToChange(): EditorSession {
  const { session } = current();
  if (seen !== where(session)) {
    const first = !seen;
    throw new ToolError(
      first
        ? 'Read the project with get_project before changing it.'
        : `The person now has “${session.store.project.name}” › “${session.store.doc.name}” open, which is not what you last read. Nothing was changed. Call get_project first.`,
    );
  }
  return session;
}

const summary = (s: EditorSession) => ({
  project: s.store.project.name,
  sequence: s.store.doc.name,
  duration: r2(sequenceDuration(s.store.doc.clips)),
  clips: s.store.doc.clips.length,
});

const CLIPS_PER_PAGE = 150;

function describeProject(clipsFrom: number) {
  const { session, time } = current();
  const { store, jobs } = session;
  seen = where(session);
  const { transcript, clips, project, ...ctx } = buildContext(store.doc, store.index, time());
  const next = clipsFrom + CLIPS_PER_PAGE;
  return {
    projectId: store.project.id,
    project: { ...project, name: store.project.name },
    sequences: store.sequences.map((q) => ({ id: q.id, name: q.name, aspect: q.aspect, duration: r2(sequenceDuration(q.clips)), active: q.id === store.project.activeSequenceId })),
    clips: clips.slice(clipsFrom, next),
    ...(clips.length > next ? { moreClips: `${clips.length} clips in all; call again with clipsFrom ${next}` } : {}),
    ...ctx,
    mediaBin: ctx.mediaBin.map((m) => {
      const i = store.index[m.assetId];
      return { ...m, transcribed: !!i?.transcript, measured: !!(i?.audio || i?.framing), ...(i?.beats ? { bpm: Math.round(i.beats.bpm) } : {}) };
    }),
    transcript: transcript.length ? `${transcript.length} sentences; read them with get_transcript` : 'none yet; use transcribe or import_subtitles',
    brandKit: !!store.project.brand,
    working: jobs.getSnapshot().filter((j) => j.state === 'queued' || j.state === 'running').map((j) => ({ jobId: j.id, what: j.label })),
    lastSteps: store.history.slice(-5).map((h) => ({ step: h.label, by: h.source === 'you' ? 'the person' : 'AI' })),
  };
}

// ---------------------------------------------------------------- pictures

const jpeg = (view: EditView, session: EditorSession, at: number, longest: number, captions: boolean) => {
  const full = projectExportSize(view);
  const k = Math.min(1, longest / Math.max(full.width, full.height));
  return exportProject(
    view,
    session.store.index,
    { width: full.width * k, height: full.height * k, fps: view.fps, output: { ...DEFAULT_OUTPUT, container: 'jpg', audio: false, jpgQuality: 0.8 }, framing: 'project', captions, stillAt: at },
    { signal: new AbortController().signal, progress: () => undefined },
  );
};

async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// ---------------------------------------------------------------- jobs

/** Finished exports by job id. */
const exported = new Map<string, Record<string, unknown>>();

async function jobStates(session: EditorSession, ids: string[], waitSeconds: number) {
  if (waitSeconds > 0) await Promise.race([session.jobs.whenSettled(ids), new Promise((r) => setTimeout(r, waitSeconds * 1000))]);
  const all = session.jobs.getSnapshot();
  return ids.map((jobId) => {
    const j = all.find((x) => x.id === jobId);
    if (!j) return { jobId, state: 'unknown', note: 'No such job in this project since it was opened.' };
    return { jobId, what: j.label, state: j.state, ...(j.state === 'running' && j.progress !== null ? { percent: Math.round(j.progress * 100) } : {}), ...(j.error ? { error: j.error } : {}), ...exported.get(jobId) };
  });
}

const exporting = () => openEditor()?.session?.jobs.getSnapshot().some((j) => j.group === 'export' && (j.state === 'queued' || j.state === 'running')) ?? false;

/** Opening another project closes this one, which would stop its export. */
async function openProject(id: string) {
  if (openEditor()?.projectId !== id) {
    if (exporting()) throw new ToolError('An export is still running in the open project, and opening another would stop it. Wait for it with check_job.');
    location.hash = `#/p/${id}`;
  }
  const e = await whenOpen(id);
  if (!e) throw new ToolError('The project did not open in time. Try again.');
  if (!e.session) throw new ToolError(e.waiting);
}

/** Reads a file named in the call into the page. */
async function openFile(ctx: ToolContext, path: string): Promise<File> {
  const f = await ctx.bridge.open(ctx.callId, path);
  const res = await fetch(f.url);
  if (!res.ok) throw new ToolError(`Could not read ${path}.`);
  const blob = await res.blob();
  if (blob.size !== f.size) throw new ToolError(`Could not read all of ${path}.`);
  return new File([blob], f.name, { type: blob.type });
}

const plain = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');

// ---------------------------------------------------------------- tools

const obj = (properties: Record<string, unknown> = {}, required?: string[]): Tool['inputSchema'] => ({ type: 'object', properties, ...(required ? { required } : {}), additionalProperties: false });
const look: Tool['annotations'] = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const change: Tool['annotations'] = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

export const TOOLS: Tool[] = [
  {
    name: 'list_projects',
    title: 'List projects',
    description: 'Every project saved in Kaatchat, newest first, and which one is open.',
    inputSchema: obj(),
    annotations: look,
    async run() {
      const open = openEditor()?.projectId;
      const all = await listProjects();
      return json({ projects: all.map((p) => ({ projectId: p.id, name: p.name, duration: r2(p.duration), clips: p.clips, sequences: p.sequences, saved: new Date(p.savedAt).toISOString(), ...(p.id === open ? { open: true } : {}) })) });
    },
  },
  {
    name: 'open_project',
    title: 'Open a project',
    description: 'Opens a project in the editor, where the person can see it, and returns the same as get_project.',
    inputSchema: obj({ projectId: { type: 'string' } }, ['projectId']),
    annotations: change,
    async run(a) {
      const id = str(a, 'projectId');
      if (!(await listProjects()).some((p) => p.id === id)) throw new ToolError(`No project with id "${id}".`);
      await openProject(id);
      return json(describeProject(0));
    },
  },
  {
    name: 'create_project',
    title: 'Create a project',
    description: 'Creates an empty project and opens it.',
    inputSchema: obj({ name: { type: 'string' } }, ['name']),
    annotations: change,
    async run(a) {
      if (exporting()) throw new ToolError('An export is still running in the open project, and opening another would stop it. Wait for it with check_job.');
      const doc = newProject(str(a, 'name').trim().slice(0, 120));
      await saveProject(doc);
      await openProject(doc.id);
      return json(describeProject(0));
    },
  },
  {
    name: 'get_project',
    title: 'Read the open project',
    description:
      'Everything in the open project: sequences, clips with their ids and times, titles and graphics (layers), music, the media bin, captions, the playhead, background work and the last steps. Read it before editing, and again after an edit that cuts, since clip ids and times change.',
    inputSchema: obj({ clipsFrom: { type: 'integer', minimum: 0, description: `For long edits: the first clip to list (${CLIPS_PER_PAGE} per call).` } }),
    annotations: look,
    async run(a) {
      return json(describeProject(optNum(a, 'clipsFrom', 0, 1e6) ?? 0));
    },
  },
  {
    name: 'get_transcript',
    title: 'Read the transcript',
    description:
      'What is said in the current edit, as [start, end, "text"] in timeline seconds. Long recordings come in parts: when nextStart is present, call again with start set to it. words: true gives every word its own time, for exact cuts.',
    inputSchema: obj({ start: { type: 'number', minimum: 0 }, end: { type: 'number', minimum: 0 }, words: { type: 'boolean' } }),
    annotations: look,
    async run(a) {
      const { session } = current();
      const { doc, index } = session.store;
      const from = optNum(a, 'start', 0, 1e6) ?? 0;
      const to = optNum(a, 'end', 0, 1e6) ?? Infinity;
      return json({ ...summary(session), ...transcriptPart(doc, index, from, to, a.words === true) });
    },
  },
  {
    name: 'edit',
    title: 'Edit the open sequence',
    description: `Applies a list of commands to the open sequence, all or nothing, as one undo step the person sees happen. dryRun: true checks the commands and reports the result without changing anything.

Commands (exactly these shapes; any other field is rejected). TIMELINE seconds are positions in the edit, SOURCE seconds are positions inside one media file:
${Object.values(COMMAND_DOCS)
  .map((d) => `- ${d}`)
  .join('\n')}

Ids come from get_project. Kaatchat cannot generate pictures, video or music, and cannot change a clip's speed.`,
    inputSchema: obj(
      {
        summary: { type: 'string', maxLength: 600, description: 'What this does, in a few plain words. The person sees it, and it names the undo step.' },
        commands: { type: 'array', minItems: 1, maxItems: 40, items: { type: 'object', properties: { type: { type: 'string', enum: Object.keys(COMMAND_DOCS) } }, required: ['type'] } },
        dryRun: { type: 'boolean' },
      },
      ['summary', 'commands'],
    ),
    annotations: change,
    async run(a, ctx) {
      const session = currentToChange();
      const { store } = session;
      const v = validatePlan({ summary: str(a, 'summary').slice(0, 600), commands: a.commands });
      if (!v.ok || !v.plan) throw new ToolError(`Nothing was changed. The commands are not valid:\n${v.errors.join('\n')}`);
      if (!v.plan.commands.length) throw new ToolError('There were no commands, so nothing was changed.');
      const p = store.preview(v.plan);
      const steps = p.steps.map((s) => ({ command: s.command.type, ...(s.error ? { error: s.error } : { result: s.notes.join('; ') }) }));
      if (!p.ok) throw new ToolError(`Nothing was changed, because a step failed:\n${JSON.stringify(steps)}`);
      if (p.unchanged) return json({ changed: false, note: 'These commands change nothing in the edit as it is now.', steps });
      if (a.dryRun === true) return json({ changed: false, dryRun: true, before: p.before, after: p.after, steps });
      const label = v.plan.summary.length > 60 ? `${v.plan.summary.slice(0, 58)}…` : v.plan.summary;
      store.applyPlan(v.plan, label, 'ai');
      const entry = store.history[store.history.length - 1]?.id;
      // The button undoes this edit only while it is still the last one.
      ctx.tell(`Claude: ${label}`, () => store.history[store.history.length - 1]?.id === entry && store.undo());
      return json({ changed: true, before: p.before, after: p.after, steps });
    },
  },
  {
    name: 'undo',
    title: 'Undo your last edit',
    description: 'Undoes the last step if an AI made it. The person’s own steps are left alone.',
    inputSchema: obj(),
    annotations: change,
    async run(_a, ctx) {
      const session = currentToChange();
      const last = session.store.history[session.store.history.length - 1];
      if (!last) throw new ToolError('There is nothing to undo.');
      if (last.source === 'you') throw new ToolError(`The last step, “${last.label}”, is the person’s own, so it was left alone. They can undo it themselves.`);
      session.store.undo();
      seen = where(session);
      ctx.tell(`Claude undid: ${last.label}`);
      return json({ undid: last.label, ...summary(session) });
    },
  },
  {
    name: 'redo',
    title: 'Redo',
    description: 'Brings back the step you just undid.',
    inputSchema: obj(),
    annotations: change,
    async run(_a, ctx) {
      const session = currentToChange();
      const next = session.store.nextRedo;
      if (!next) throw new ToolError('There is nothing to redo.');
      if (next.source === 'you') throw new ToolError(`“${next.label}” was undone by the person, so it was left alone.`);
      session.store.redo();
      seen = where(session);
      ctx.tell(`Claude redid: ${next.label}`);
      return json({ redid: next.label, ...summary(session) });
    },
  },
  {
    name: 'sequences',
    title: 'Work with sequences',
    description:
      'A project can hold several edits (sequences), such as one per Reel. switch: show another one. create: a new one, empty or holding only the given timeline ranges of the open one. duplicate: copy the open one, to try something without touching it. rename. delete: undoable. Edits always go to the open sequence.',
    inputSchema: obj(
      {
        action: { type: 'string', enum: ['switch', 'create', 'duplicate', 'rename', 'delete'] },
        sequenceId: { type: 'string', description: 'For switch, rename and delete.' },
        name: { type: 'string', description: 'For create and rename.' },
        ranges: { type: 'array', maxItems: 200, items: { type: 'object', properties: { start: { type: 'number' }, end: { type: 'number' } }, required: ['start', 'end'] } },
      },
      ['action'],
    ),
    annotations: change,
    async run(a, ctx) {
      const session = currentToChange();
      const { store } = session;
      const action = str(a, 'action');
      const target = () => {
        const id = str(a, 'sequenceId');
        const q = store.sequences.find((x) => x.id === id);
        if (!q) throw new ToolError(`No sequence with id "${id}".`);
        return q;
      };
      if (action === 'switch') store.setActiveSequence(target().id);
      else if (action === 'create') {
        const name = str(a, 'name').trim().slice(0, 80);
        if (a.ranges === undefined) store.createSequence(newSequence(name, store.doc.aspect), undefined, true, 'ai');
        else {
          const v = validatePlan({ summary: '', commands: [{ type: 'keep_ranges', ranges: a.ranges }] });
          const c = v.plan?.commands[0];
          if (c?.type !== 'keep_ranges') throw new ToolError(`The ranges are not valid: ${v.errors.join('; ')}`);
          store.sequenceFromRanges(name, c.ranges, true, 'ai');
        }
      } else if (action === 'duplicate') store.duplicateSequence(undefined, 'ai');
      else if (action === 'rename') store.renameSequence(target().id, str(a, 'name'), 'ai');
      else if (action === 'delete') store.deleteSequence(target().id, 'ai');
      else throw new ToolError(`Unknown action “${action}”.`);
      if (action !== 'switch') ctx.tell(`Claude: ${store.undoLabel}`);
      return json(describeProject(0));
    },
  },
  {
    name: 'import_media',
    title: 'Import files',
    description:
      'Brings video, sound or picture files from this computer into the open project, by full path. The originals are not changed. By default they also go on the timeline (sound on the music track); addToTimeline: false puts them only in the media bin. Loudness and framing are then measured in the background: wait with check_job before remove_silence, match_levels, reframe or sync_to_beat.',
    inputSchema: obj({ paths: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string' } }, addToTimeline: { type: 'boolean' } }, ['paths']),
    annotations: change,
    async run(a, ctx) {
      const session = currentToChange();
      const files: File[] = [];
      const errors: string[] = [];
      for (const p of list(a, 'paths', 20)) {
        try {
          files.push(await openFile(ctx, String(p)));
        } catch (e) {
          errors.push(plain(e));
        }
      }
      // Reading big files takes a while; the person may have moved on.
      if (currentToChange() !== session) throw new ToolError('The project was closed while the files were being read. Nothing was imported.');
      const r = await session.importFiles(files, a.addToTimeline !== false, 'ai');
      errors.push(...r.errors);
      if (!r.imported.length) throw new ToolError(`Nothing was imported. ${errors.join(' ')}`);
      ctx.tell(`Claude imported ${r.imported.map((x) => x.name).join(', ').slice(0, 120)}`);
      return json({
        imported: r.imported.map((x) => ({ assetId: x.id, name: x.name, kind: x.kind, duration: r2(x.duration) })),
        ...(errors.length ? { problems: errors } : {}),
        measuring: r.jobIds,
        ...summary(session),
      });
    },
  },
  {
    name: 'import_subtitles',
    title: 'Use a subtitle file as the transcript',
    description: 'Reads an .srt or .vtt file from this computer as the transcript of one media file, in place of transcribing it.',
    inputSchema: obj({ assetId: { type: 'string' }, path: { type: 'string' } }, ['assetId', 'path']),
    annotations: change,
    async run(a, ctx) {
      const session = currentToChange();
      const asset = assetById(session, str(a, 'assetId'));
      const file = await openFile(ctx, str(a, 'path'));
      if (!/\.(srt|vtt)$/i.test(file.name)) throw new ToolError(`“${file.name}” is not an .srt or .vtt file.`);
      const n = await session.importSubtitles(asset, file);
      ctx.tell(`Claude added subtitles to ${asset.name}`);
      return json({ sentences: n, media: asset.name });
    },
  },
  {
    name: 'transcribe',
    title: 'Transcribe speech',
    description:
      'Turns speech into text on this computer, for everything on the timeline that has sound and no transcript yet, or for one file. It can take minutes, and the first time it downloads the speech model. Follow it with check_job.',
    inputSchema: obj({ assetId: { type: 'string' } }),
    annotations: change,
    async run(a) {
      const session = currentToChange();
      const { store } = session;
      const one = optStr(a, 'assetId');
      const assets = one ? [assetById(session, one)] : [...new Set(store.doc.clips.map((c) => c.assetId))].map((id) => store.doc.assets[id]).filter((x) => x?.hasAudio && !store.index[x.id]?.transcript);
      if (!assets.length) return json({ jobs: [], note: 'Everything on the timeline with sound already has a transcript.' });
      const jobs = assets.map((x) => {
        const jobId = session.transcribe(x);
        return jobId ? { jobId, media: x.name } : { media: x.name, error: 'This file needs relinking first; the person can do that in the media panel.' };
      });
      return json({ jobs });
    },
  },
  {
    name: 'view_frames',
    title: 'See the picture',
    description:
      'Still pictures of the edit at the given timeline seconds, exactly as they would be exported, with titles and captions. With assetId, pictures of that media file at SOURCE seconds instead. Works only if the person allows still frames in Settings.',
    inputSchema: obj({ times: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'number', minimum: 0 } }, assetId: { type: 'string' } }, ['times']),
    annotations: look,
    async run(a, ctx) {
      const { session } = current();
      if (!(await ctx.bridge.status()).frames) throw new ToolError('The person has not allowed still frames, so you cannot see the picture. They can allow it in Kaatchat → Settings → Connect Claude.');
      const times = list(a, 'times', 6).map((t) => {
        if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) throw new ToolError('“times” must be seconds, 0 or more.');
        return t;
      });
      const id = optStr(a, 'assetId');
      let view = session.store.doc;
      if (id) {
        const asset = assetById(session, id);
        if (asset.kind === 'audio') throw new ToolError(`“${asset.name}” is a sound file and has no picture.`);
        view = { ...insertClip({ ...newSequence(), assets: { [id]: asset }, projectName: '', brand: null }, asset, 'frame') };
      }
      if (!view.clips.length) throw new ToolError('The timeline is empty, so there is no picture yet.');
      const total = sequenceDuration(view.clips);
      const late = times.find((t) => t > total + 0.05);
      if (late !== undefined) throw new ToolError(`${late}s is past the end, which is ${total.toFixed(1)}s.`);
      const content: ToolResult['content'] = [];
      for (const t of times) {
        const { blob } = await jpeg(view, session, t, 960, !id && view.captions.enabled);
        content.push({ type: 'text', text: `${t}s` }, { type: 'image', data: await base64(blob), mimeType: 'image/jpeg' });
      }
      return { content };
    },
  },
  {
    name: 'export_video',
    title: 'Export a file',
    description: `Renders the open sequence to a new file in the Kaatchat folder inside the person’s Videos (Movies on a Mac) folder. Nothing is overwritten. Rendering takes a while: it returns a jobId at once, and check_job gives the finished file’s path. size: "project" (default) or ${EXPORT_PRESETS.map((p) => `"${p.id}"`).join(', ')}.`,
    inputSchema: obj({
      size: { type: 'string', enum: ['project', ...EXPORT_PRESETS.map((p) => p.id)] },
      format: { type: 'string', enum: ['mp4', 'mov', 'webm', 'gif'] },
      quality: { type: 'string', enum: ['standard', 'high', 'max'] },
    }),
    annotations: change,
    async run(a, ctx) {
      const session = currentToChange();
      const { doc, index } = session.store;
      if (!doc.clips.length) throw new ToolError('The timeline is empty, so there is nothing to export.');
      const missing = [...doc.clips, ...doc.audio].find((c) => !media.get(c.assetId));
      if (missing) throw new ToolError(`“${doc.assets[missing.assetId]?.name}” needs relinking before export; the person can do that in the media panel.`);
      const sizeId = optStr(a, 'size') ?? 'project';
      const preset = EXPORT_PRESETS.find((p) => p.id === sizeId);
      if (!preset && sizeId !== 'project') throw new ToolError(`Unknown size “${sizeId}”.`);
      const container = (optStr(a, 'format') ?? 'mp4') as 'mp4' | 'mov' | 'webm' | 'gif';
      if (!['mp4', 'mov', 'webm', 'gif'].includes(container)) throw new ToolError(`Unknown format “${container}”.`);
      const quality = (optStr(a, 'quality') ?? 'high') as 'standard' | 'high' | 'max';
      if (!['standard', 'high', 'max'].includes(quality)) throw new ToolError(`Unknown quality “${quality}”.`);
      const size = preset ?? projectExportSize(doc);
      const opts: ExportOptions = { width: size.width, height: size.height, fps: container === 'gif' ? 15 : doc.fps, output: { ...DEFAULT_OUTPUT, container, rate: { mode: 'quality', quality } }, framing: 'project', captions: doc.captions.enabled };
      const { id } = session.jobs.add(`Export “${doc.name}” ${size.width}×${size.height} ${container.toUpperCase()} for Claude`, 'export', async (ctl) => {
        const r = await exportProject(doc, index, opts, ctl);
        const url = URL.createObjectURL(r.blob);
        try {
          const saved = ctx.bridge.save(url, r.fileName);
          const link = document.createElement('a');
          link.href = url;
          link.download = r.fileName;
          // Main has to know the address before the download starts.
          await new Promise((done) => setTimeout(done, 100));
          link.click();
          const file = await saved.catch((e) => {
            throw new Error(plain(e), { cause: e });
          });
          exported.set(id, { file, width: r.width, height: r.height, duration: r2(r.durationSec || r.seconds), megabytes: r2(r.blob.size / 1e6), codecs: [r.videoCodec, r.audioCodec].filter(Boolean).join(' + ') });
          ctx.tell(`Claude exported ${file.split(/[\\/]/).pop()}`);
        } finally {
          URL.revokeObjectURL(url);
        }
      });
      ctx.tell(`Claude is exporting “${doc.name}”`);
      return json({ jobId: id, note: 'Started. Follow it with check_job.' });
    },
  },
  {
    name: 'check_job',
    title: 'Check background work',
    description: 'The state of exports, transcriptions and measurements. waitSeconds waits for them to finish, up to 45 seconds a call; call again if one is still running.',
    inputSchema: obj({ jobIds: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string' } }, waitSeconds: { type: 'number', minimum: 0, maximum: 45 } }, ['jobIds']),
    annotations: look,
    async run(a) {
      const { session } = current();
      return json({ jobs: await jobStates(session, list(a, 'jobIds', 50).map(String), optNum(a, 'waitSeconds', 0, 45) ?? 0) });
    },
  },
];

function assetById(session: EditorSession, id: string): MediaAsset {
  const asset = session.store.doc.assets[id];
  if (!asset) throw new ToolError(`No media with id "${id}".`);
  return asset;
}

const TRANSCRIPT_PART = 30_000;

/** One readable part of the transcript, by sentence or by word, in timeline time. */
export function transcriptPart(doc: EditView, index: EditorSession['store']['index'], from: number, to: number, words: boolean) {
  const starts = clipStarts(doc.clips);
  const rows: [number, number, string][] = [];
  let size = 0;
  let nextStart: number | undefined;
  let any = false;
  doc.clips.forEach((c, i) => {
    const tr = index[c.assetId]?.transcript;
    if (!tr) return;
    any = true;
    if (nextStart !== undefined || starts[i] >= to || starts[i] + clipLength(c) <= from) return;
    for (const seg of tr.segments) {
      if (seg.t1 <= c.in || seg.t0 >= c.out) continue;
      for (const s of words && seg.words.length ? seg.words : [seg]) {
        if (s.t1 <= c.in || s.t0 >= c.out) continue;
        const start = r2(starts[i] + Math.max(s.t0, c.in) - c.in);
        const end = r2(starts[i] + Math.min(s.t1, c.out) - c.in);
        // Parts are joined by start time, so nothing is given twice.
        if (start < from || start >= to) continue;
        const row: [number, number, string] = [start, end, s.text.trim()];
        const len = JSON.stringify(row).length + 1;
        if (size + len > TRANSCRIPT_PART && rows.length) {
          nextStart = start;
          return;
        }
        rows.push(row);
        size += len;
      }
    }
  });
  return { transcript: rows, ...(nextStart !== undefined ? { nextStart } : {}), ...(any ? {} : { note: 'Nothing on the timeline has a transcript yet. Use transcribe or import_subtitles.' }) };
}

/** What the app tells Claude about its tools. */
export const toolList = () => TOOLS.map(({ run: _, ...t }) => t);

export async function runTool(name: string, args: Args, ctx: ToolContext): Promise<ToolResult> {
  const tool = TOOLS.find((t) => t.name === name);
  try {
    if (!tool) throw new ToolError(`Unknown tool: ${name}`);
    const extra = Object.keys(args).find((k) => !(k in tool.inputSchema.properties));
    if (extra) throw new ToolError(`“${extra}” is not something ${name} takes.`);
    return await tool.run(args, ctx);
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: plain(e) }] };
  }
}

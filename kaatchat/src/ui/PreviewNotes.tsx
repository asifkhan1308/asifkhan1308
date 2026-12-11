import { useEffect, useRef, useState, type RefObject } from 'react';
import { Icon, fmtTime } from './bits';

/* Point at the frame: in "Comment" mode a click on the preview pins a note at
 * that spot and moment. A pin can be sent to Ask ("make this brighter" +
 * where and when), jumped to, or removed. Notes are kept per project in this
 * browser. */

export interface PreviewNote {
  id: string;
  t: number; // seconds on the timeline
  x: number; // 0..1 across the frame
  y: number; // 0..1 down the frame
  text: string;
  /** Set on notes that came back from a reviewer's feedback link. */
  author?: string;
  /** The reviewer did not point at a spot: the note is about the whole frame. */
  noSpot?: boolean;
}

const key = (projectId: string) => `kaatchat.notes.${projectId}`;
export function loadNotes(projectId: string): PreviewNote[] {
  return load(projectId);
}
/** Add notes (e.g. from a feedback link), skipping ones already here. Returns how many were new. */
export function addNotes(projectId: string, incoming: PreviewNote[]): number {
  const cur = load(projectId);
  const have = new Set(cur.map((n) => n.id));
  const fresh = incoming.filter((n) => !have.has(n.id));
  try {
    localStorage.setItem(key(projectId), JSON.stringify([...cur, ...fresh]));
  } catch {
    return 0;
  }
  return fresh.length;
}
/**
 * Notes were first kept under the active sequence's id; they belong to the
 * project (kaatchat.notes.<projectId>). Move any old ones across, once.
 */
export function migrateNotes(projectId: string, sequenceIds: string[]) {
  for (const id of sequenceIds) {
    if (id === projectId) continue;
    let old: PreviewNote[];
    try {
      if (localStorage.getItem(key(id)) === null) continue;
      old = load(id);
      localStorage.removeItem(key(id));
    } catch {
      continue;
    }
    if (old.length) addNotes(projectId, old);
  }
}
function load(projectId: string): PreviewNote[] {
  try {
    const v = JSON.parse(localStorage.getItem(key(projectId)) ?? '[]') as PreviewNote[];
    return Array.isArray(v) ? v.filter((n) => typeof n.text === 'string') : [];
  } catch {
    return [];
  }
}

/** "the top left of the frame", "the centre of the frame"… */
export function regionName(x: number, y: number): string {
  const col = x < 1 / 3 ? 'left' : x < 2 / 3 ? 'centre' : 'right';
  const row = y < 1 / 3 ? 'top' : y < 2 / 3 ? 'middle' : 'bottom';
  if (row === 'middle' && col === 'centre') return 'the centre of the frame';
  if (row === 'middle') return `the ${col} of the frame`;
  if (col === 'centre') return `the ${row} of the frame`;
  return `the ${row} ${col} of the frame`;
}

/** The request Ask receives for a note: the note first, then where and when. */
export function noteRequest(n: PreviewNote, fps: number): string {
  return n.noSpot ? `${n.text.trim()} (at ${fmtTime(n.t, true, fps)})` : `${n.text.trim()} (at ${fmtTime(n.t, true, fps)}, ${regionName(n.x, n.y)})`;
}

export function PreviewNotes(p: {
  projectId: string;
  viewer: RefObject<HTMLDivElement | null>;
  time: number;
  fps: number;
  active: boolean;
  onPause: () => void;
  onSeek: (t: number) => void;
  onAsk: (text: string) => void;
}) {
  const [notes, setNotes] = useState<PreviewNote[]>(() => load(p.projectId));
  const [draft, setDraft] = useState<{ x: number; y: number; t: number; text: string } | null>(null);
  const [, setTick] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(key(p.projectId), JSON.stringify(notes));
    } catch {
      /* storage blocked: notes last for this session */
    }
  }, [notes, p.projectId]);
  useEffect(() => {
    const r = () => setTick((n) => n + 1);
    window.addEventListener('resize', r);
    return () => window.removeEventListener('resize', r);
  }, []);
  useEffect(() => {
    if (draft) inputRef.current?.focus();
  }, [draft]);

  // Where the picture sits inside the viewer (the canvas keeps its aspect).
  const frame = () => {
    const v = p.viewer.current;
    const c = v?.querySelector('canvas');
    if (!v || !c) return null;
    const vr = v.getBoundingClientRect();
    const cr = c.getBoundingClientRect();
    return { left: cr.left - vr.left, top: cr.top - vr.top, w: cr.width, h: cr.height, cr };
  };
  const f = frame();
  if (!f) return null;

  const near = notes.filter((n) => Math.abs(n.t - p.time) < 0.75);
  const save = () => {
    if (!draft?.text.trim()) return setDraft(null);
    setNotes((ns) => [...ns, { id: Math.random().toString(36).slice(2, 10), t: draft.t, x: draft.x, y: draft.y, text: draft.text.trim() }]);
    setDraft(null);
  };

  return (
    <>
      {p.active && (
        <div
          className="note-catcher"
          style={{ left: f.left, top: f.top, width: f.w, height: f.h }}
          role="button"
          aria-label="Click the preview to pin a comment"
          onClick={(e) => {
            const x = (e.clientX - f.cr.left) / f.cr.width;
            const y = (e.clientY - f.cr.top) / f.cr.height;
            p.onPause();
            setDraft({ x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), t: p.time, text: '' });
          }}
        />
      )}
      {near.map((n, i) => (
        <div key={n.id} className="note-pin" style={{ left: f.left + n.x * f.w, top: f.top + n.y * f.h }}>
          <span className="note-dot mono" aria-hidden>{i + 1}</span>
          <div className="note-card" role="group" aria-label={`Comment ${i + 1}`}>
            <p>{n.author && <b>{n.author}: </b>}{n.text}</p>
            <span className="faint tiny mono">{fmtTime(n.t, true, p.fps)} · {n.noSpot ? 'whole frame' : regionName(n.x, n.y)}</span>
            <div className="row" style={{ gap: 4 }}>
              <button type="button" className="btn sm primary" onClick={() => p.onAsk(noteRequest(n, p.fps))}>
                <Icon name="spark" size={12} /> Ask AI to do this
              </button>
              <button type="button" className="btn sm ghost" onClick={() => setNotes((ns) => ns.filter((x) => x.id !== n.id))} aria-label="Remove comment">
                Remove
              </button>
            </div>
          </div>
        </div>
      ))}
      {draft && (
        <form
          className="note-draft"
          style={{ left: f.left + draft.x * f.w, top: f.top + draft.y * f.h }}
          onSubmit={(e) => { e.preventDefault(); save(); }}
        >
          <input
            ref={inputRef}
            className="input"
            placeholder="What should change here?"
            aria-label="Comment"
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Escape') setDraft(null); }}
          />
          <button type="submit" className="btn sm primary">Pin</button>
        </form>
      )}
      {p.active && notes.length > 0 && (
        <ol className="note-list" aria-label="Comments on this video">
          {notes.slice().sort((a, b) => a.t - b.t).map((n) => (
            <li key={n.id}>
              <button type="button" className="btn sm ghost mono" onClick={() => p.onSeek(n.t)}>{fmtTime(n.t, false, p.fps)}</button>
              <span className="ellipsis small">{n.author && <b>{n.author}: </b>}{n.text}</span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

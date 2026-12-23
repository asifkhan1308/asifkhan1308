import { useState } from 'react';
import type { EditorSession } from '../app/session';
import { useStoreVersion } from '../app/hooks';
import { newSequence } from '../engine/project';
import { sequenceDuration } from '../engine/timeline';
import { Icon, fmtTime, toast } from './bits';

/** One tab per sequence (edit). A project can hold many — e.g. one per Reel. */
export function SequenceTabs({ session }: { session: EditorSession }) {
  useStoreVersion(session);
  const { store } = session;
  const seqs = store.sequences;
  const activeId = store.project.activeSequenceId;
  const [editing, setEditing] = useState<string | null>(null);

  const move = (from: number, to: number) => {
    const target = seqs[(to + seqs.length) % seqs.length];
    if (!target || target.id === seqs[from]?.id) return;
    store.setActiveSequence(target.id);
    // Roving tabindex: focus follows the newly selected tab. At once, not next frame:
    // a second key pressed before then would act on the old tab and be lost.
    document.getElementById(`seqtab-${target.id}`)?.focus();
  };
  const active = seqs.find((s) => s.id === activeId);

  return (
    <div className="seqbar">
      {/* Only tabs belong in the tablist (WAI-ARIA): a tab is one button, and Delete,
          New and Duplicate sit beside the list instead of inside a tab. */}
      <div role="tablist" aria-label="Sequences" style={{ display: 'contents' }}>
        {seqs.map((s, i) => (
          <div key={s.id} className="seqtab" role="presentation" data-active={s.id === activeId}>
            {editing === s.id ? (
              <input
                className="input"
                autoFocus
                defaultValue={s.name}
                aria-label="Sequence name"
                onBlur={(e) => {
                  store.renameSequence(s.id, e.target.value);
                  setEditing(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') setEditing(null);
                }}
              />
            ) : (
              <button
                id={`seqtab-${s.id}`}
                role="tab"
                aria-selected={s.id === activeId}
                tabIndex={s.id === activeId ? 0 : -1}
                className="seqname"
                onClick={() => store.setActiveSequence(s.id)}
                onDoubleClick={() => setEditing(s.id)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight') { e.preventDefault(); move(i, i + 1); }
                  else if (e.key === 'ArrowLeft') { e.preventDefault(); move(i, i - 1); }
                  else if (e.key === 'Home') { e.preventDefault(); move(i, 0); }
                  else if (e.key === 'End') { e.preventDefault(); move(i, seqs.length - 1); }
                  else if (e.key === 'F2') { e.preventDefault(); setEditing(s.id); }
                }}
                title="Double-click or press F2 to rename"
              >
                <span className="ellipsis">{s.name}</span>
                <span className="mono faint tiny">
                  {s.aspect} · {fmtTime(sequenceDuration(s.clips))}
                </span>
              </button>
            )}
          </div>
        ))}
      </div>
      {active && seqs.length > 1 && (
        <button
          className="btn ghost sm icon"
          aria-label={`Delete sequence ${active.name}`}
          onClick={() => {
            if (!confirm(`Delete the sequence “${active.name}”? You can undo this.`)) return;
            try {
              store.deleteSequence(active.id);
            } catch (e) {
              toast(e instanceof Error ? e.message : String(e), 'err');
            }
          }}
        >
          <Icon name="x" size={12} />
        </button>
      )}
      <button
        className="btn ghost sm"
        title="New empty sequence"
        onClick={() => store.createSequence(newSequence(`Sequence ${seqs.length + 1}`, store.doc.aspect))}
      >
        <Icon name="plus" size={13} /> <span className="label">New</span>
      </button>
      <button className="btn ghost sm" title="Duplicate this sequence" onClick={() => store.duplicateSequence()}>
        <Icon name="layers" size={13} /> <span className="label">Duplicate</span>
      </button>
    </div>
  );
}

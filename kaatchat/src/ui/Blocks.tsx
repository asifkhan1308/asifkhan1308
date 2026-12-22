import { useMemo, useState } from 'react';

/* Blocks: a searchable catalog of ready-made edits. Each block is a request
 * the built-in command engine understands, so it works without an AI key;
 * using one goes through Ask, so you still preview the plan and it is one
 * undo step. Titles ask for their text first. */

export interface Block {
  name: string;
  group: 'Transitions' | 'Looks' | 'Titles' | 'Captions' | 'Audio' | 'Clean-up' | 'Format';
  request: string;
  /** Titles: the request uses {text}, asked for when the block is used. */
  needsText?: string;
}

export const BLOCKS: Block[] = [
  { group: 'Transitions', name: 'Dissolve', request: 'Add dissolve transitions' },
  { group: 'Transitions', name: 'Whip pan', request: 'Add whip transitions' },
  { group: 'Transitions', name: 'Fade to black', request: 'Add fade to black transitions' },
  { group: 'Transitions', name: 'Slide', request: 'Add slide transitions' },
  { group: 'Transitions', name: 'Zoom', request: 'Add zoom transitions' },
  { group: 'Transitions', name: 'Blur', request: 'Add blur transitions' },
  { group: 'Transitions', name: 'Hard cuts (none)', request: 'Use hard cuts, no transitions' },
  { group: 'Looks', name: 'Cinematic', request: 'Make it cinematic' },
  { group: 'Looks', name: 'Black & white', request: 'Make it black and white' },
  { group: 'Looks', name: 'Vintage', request: 'Give it a vintage look' },
  { group: 'Looks', name: 'Warm', request: 'Make it warmer' },
  { group: 'Looks', name: 'Cool', request: 'Give it a cool look' },
  { group: 'Looks', name: 'Remove look', request: 'Remove the look' },
  { group: 'Titles', name: 'Title card', request: 'Add a title saying "{text}"', needsText: 'Title text' },
  { group: 'Titles', name: 'Kinetic title', request: 'Add a kinetic title saying "{text}"', needsText: 'Title text' },
  { group: 'Titles', name: 'Typewriter title', request: 'Add a typewriter title saying "{text}"', needsText: 'Title text' },
  { group: 'Titles', name: 'Lower third', request: 'Add a lower third title saying "{text}"', needsText: 'Name or line' },
  { group: 'Captions', name: 'Captions on', request: 'Add captions' },
  { group: 'Captions', name: 'Captions off', request: 'Remove the captions' },
  { group: 'Audio', name: 'Match levels', request: 'Match the audio levels' },
  { group: 'Audio', name: 'Remove background noise', request: 'Remove the background noise' },
  { group: 'Audio', name: 'Duck music under speech', request: 'Duck the music under speech' },
  { group: 'Audio', name: 'Fade in and out', request: 'Fade in and fade out' },
  { group: 'Clean-up', name: 'Remove silences', request: 'Remove all boring pauses' },
  { group: 'Clean-up', name: 'Remove filler words', request: 'Remove um and uh' },
  { group: 'Clean-up', name: 'Talking-head clean-up', request: 'Clean up this talking head' },
  { group: 'Clean-up', name: 'Punch-ins', request: 'Punch in on alternate clips' },
  { group: 'Clean-up', name: 'Sync cuts to the beat', request: 'Sync the cuts to the beat' },
  { group: 'Format', name: 'Vertical 9:16', request: 'Make it vertical' },
  { group: 'Format', name: '30-second Reel', request: 'Turn this into a 30 second Reel' },
  { group: 'Format', name: 'Best 60 seconds', request: 'Keep the best 60 seconds' },
];

export function Blocks({ onUse, disabled }: { onUse: (request: string) => void; disabled: boolean }) {
  const [q, setQ] = useState('');
  const [pending, setPending] = useState<{ block: Block; text: string } | null>(null);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? BLOCKS.filter((b) => `${b.name} ${b.group}`.toLowerCase().includes(s)) : BLOCKS;
  }, [q]);
  const groups = [...new Set(list.map((b) => b.group))];
  const use = (b: Block) => (b.needsText ? setPending({ block: b, text: '' }) : onUse(b.request));

  return (
    <div className="col blocks" style={{ gap: 10 }}>
      <input className="input" type="search" placeholder="Search blocks — transitions, titles, looks…" aria-label="Search blocks" value={q} onChange={(e) => setQ(e.target.value)} />
      {disabled && <p className="faint small">Import a video to use blocks.</p>}
      {pending && (
        <form
          className="card col"
          style={{ padding: 10, gap: 6 }}
          onSubmit={(e) => {
            e.preventDefault();
            const text = pending.text.trim().replace(/["“”]/g, ''); // apostrophes are kept
            if (!text) return;
            onUse(pending.block.request.replace('{text}', text));
            setPending(null);
          }}
        >
          <label className="field">
            {pending.block.needsText}
            <input className="input" autoFocus value={pending.text} onChange={(e) => setPending({ ...pending, text: e.target.value })} maxLength={120} />
          </label>
          <div className="row" style={{ gap: 6 }}>
            <button type="submit" className="btn sm primary" disabled={!pending.text.trim()}>Add {pending.block.name.toLowerCase()}</button>
            <button type="button" className="btn sm ghost" onClick={() => setPending(null)}>Cancel</button>
          </div>
        </form>
      )}
      {groups.map((g) => (
        <section key={g} aria-label={g}>
          <h3 className="small muted" style={{ margin: '6px 0' }}>{g}</h3>
          <div className="suggest">
            {list.filter((b) => b.group === g).map((b) => (
              <button key={b.name} className="chip" disabled={disabled} onClick={() => use(b)}>{b.name}</button>
            ))}
          </div>
        </section>
      ))}
      {list.length === 0 && <p className="faint small">No block matches “{q}”.</p>}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { desktop, isDesktop, type ConnectStatus } from '../platform/desktop';
import { toast } from './bits';

/** Settings: let Claude Code, Claude Desktop or another MCP app edit in Kaatchat. */
export function ConnectSection() {
  const bridge = desktop?.connect;
  const [s, setS] = useState<ConnectStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!bridge) return;
    const read = () => void bridge.status().then(setS);
    read();
    const timer = setInterval(read, 5000);
    return () => clearInterval(timer);
  }, [bridge]);

  const set = async (enabled: boolean, frames: boolean) => {
    setBusy(true);
    // The box answers the click at once; the app confirms.
    setS((v) => v && { ...v, enabled, frames });
    try {
      setS(await bridge!.set(enabled, frames));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
      setS(await bridge!.status());
    } finally {
      setBusy(false);
    }
  };
  const copy = async (which: keyof ConnectStatus['setup']) => {
    await bridge!.copy(which);
    toast('Copied');
  };

  return (
    <section className="section" aria-labelledby="claude-h">
      <h2 id="claude-h">Connect Claude</h2>
      <p className="muted small" style={{ maxWidth: 720 }}>
        Let Claude work in this editor from Claude Code or the Claude desktop app. It can open projects, read the timeline and transcript, import files, edit and export. Every edit shows here as it happens and can be undone. It
        cannot delete projects or your original files.
      </p>
      {!isDesktop ? (
        <p className="muted small">This needs the Kaatchat desktop app. A web page cannot accept connections from other apps.</p>
      ) : !bridge ? (
        <p className="muted small">This build does not have it. Update Kaatchat to use it.</p>
      ) : (
        s && (
          <div className="col" style={{ gap: 12, maxWidth: 720 }}>
            <label className="row small">
              <input type="checkbox" className="check" checked={s.enabled} disabled={busy} onChange={(e) => void set(e.target.checked, s.frames)} />
              Let Claude connect
            </label>
            <label className="row small">
              <input type="checkbox" className="check" checked={s.frames} disabled={busy || !s.enabled} onChange={(e) => void set(s.enabled, e.target.checked)} />
              Let Claude see still frames of my footage
            </label>
            <p className="muted small">
              What Claude reads (names, timings, titles, transcripts, and frames if allowed) goes to Anthropic, or to whichever AI app you connect. Whole video and audio files are never sent. Only apps you run on this computer can
              connect, while Kaatchat is open.
            </p>
            {s.error && <p className="note err">{s.error}</p>}
            {s.enabled && s.running && (
              <>
                <p className="small" role="status">
                  {s.lastCallAt ? `Connected. Claude last used it at ${new Date(s.lastCallAt).toLocaleTimeString()}.` : 'On. Set up Claude once with one of these:'}
                </p>
                <Setup title="Claude Code" how="Run this in a terminal, then start a new Claude Code session." text={s.setup.claudeCode} onCopy={() => void copy('claudeCode')} />
                <Setup
                  title="Claude desktop app"
                  how="In Claude: Settings → Developer → Edit Config. Add this (inside “mcpServers” if you already have some), then restart Claude."
                  text={s.setup.desktopJson}
                  onCopy={() => void copy('desktopJson')}
                />
                <p className="faint small">Exports Claude makes are saved in {s.exportDir}.</p>
              </>
            )}
          </div>
        )
      )}
    </section>
  );
}

function Setup({ title, how, text, onCopy }: { title: string; how: string; text: string; onCopy(): void }) {
  return (
    <div className="card col" style={{ gap: 8, padding: 16 }}>
      <div className="row">
        <h3 className="grow">{title}</h3>
        <button className="btn sm" onClick={onCopy} aria-label={`Copy the ${title} setup`}>
          Copy
        </button>
      </div>
      <p className="muted small">{how}</p>
      <pre className="small" style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}>
        {text}
      </pre>
    </div>
  );
}

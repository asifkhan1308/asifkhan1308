import { useState } from 'react';
import { setAISettings, getAISettings } from '../app/aiState';
import { keyStore } from '../ai/keys';
import { PROVIDERS, createProvider } from '../ai/providers';
import { AIError, type ProviderId } from '../ai/types';
import { isDesktop } from '../platform/desktop';
import { Icon, toast } from './bits';

/* One-minute AI setup: pick a provider → "Get my key" opens its key page
 * (sign in with Google / your account) → paste → we save it, switch Ask to
 * it and test the connection. Pasting any key works: the provider is
 * recognised from the key's prefix. */

type Cloud = Extract<ProviderId, 'gemini' | 'openai' | 'claude'>;

const GUIDE: Record<Cloud, { label: string; tag: string; url: string; steps: string[] }> = {
  gemini: {
    label: 'Google Gemini',
    tag: 'Free · no card · sign in with Google',
    url: 'https://aistudio.google.com/apikey',
    steps: ['Sign in with your Google account', 'Click “Create API key”', 'Copy the key and come back here'],
  },
  openai: {
    label: 'OpenAI',
    tag: 'Paid · pay as you go',
    url: 'https://platform.openai.com/api-keys',
    steps: ['Sign in to OpenAI', 'Click “Create new secret key”', 'Copy the key and come back here'],
  },
  claude: {
    label: 'Anthropic Claude',
    tag: 'Paid · pay as you go',
    url: 'https://platform.claude.com/settings/keys',
    steps: ['Sign in to the Claude Console', 'Click “Create Key”', 'Copy the key and come back here'],
  },
};

/** Which provider a pasted key belongs to, from its well-known prefix. */
export function providerForKey(key: string): Cloud | null {
  const k = key.trim();
  if (/^AIza[0-9A-Za-z_-]{20,}$/.test(k)) return 'gemini';
  if (/^sk-ant-[0-9A-Za-z_-]{10,}$/.test(k)) return 'claude';
  if (/^sk-[0-9A-Za-z_-]{10,}$/.test(k)) return 'openai';
  return null;
}

export function ConnectAI({ onDone, compact = false }: { onDone?: () => void; compact?: boolean }) {
  const [pick, setPick] = useState<Cloud>('gemini');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState(!compact);
  const g = GUIDE[pick];

  const connect = async (raw: string) => {
    const k = raw.trim();
    if (!k) return;
    const id = providerForKey(k) ?? pick;
    setBusy(true);
    setMsg(null);
    // A key already saved for this provider is put back if the new one fails
    // (the browser can read it back; the desktop keychain never exposes it).
    const previous = keyStore.webKey(id);
    const previousRemembered = keyStore.webRemembered(id);
    const hadKey = await keyStore.has(id).catch(() => false);
    if (isDesktop && hadKey) {
      // The keychain can't hand the old key back, so never overwrite it with an untested one.
      setBusy(false);
      setMsg({ ok: false, text: `A ${PROVIDERS[id].name} key is already saved on this computer. To replace it, remove it in Settings → AI first.` });
      return;
    }
    try {
      await keyStore.set(id, k, true);
      const s = getAISettings();
      const ps = { ...s.providers[id], enabled: true };
      await createProvider(id, ps).testConnection(AbortSignal.timeout(20000));
      setAISettings({ active: id, providers: { ...s.providers, [id]: ps } });
      setKey('');
      setMsg({ ok: true, text: `Connected to ${PROVIDERS[id].name}. Ask now understands plain language — try “remove the boring pauses and add captions”.` });
      toast(`${PROVIDERS[id].name} connected — Ask now understands plain language.`);
      onDone?.();
    } catch (e) {
      if (previous) await keyStore.set(id, previous, previousRemembered).catch(() => undefined);
      else if (!hadKey) await keyStore.clear(id).catch(() => undefined);
      const text = e instanceof AIError ? e.message : e instanceof DOMException && e.name === 'TimeoutError' ? 'No answer within 20 seconds — check your internet and try again.' : e instanceof Error ? e.message : String(e);
      setMsg({ ok: false, text: `That key didn’t work: ${text}` });
    } finally {
      setBusy(false);
    }
  };

  const pasteFromClipboard = async () => {
    try {
      const t = await navigator.clipboard.readText();
      setKey(t.trim());
      if (providerForKey(t)) await connect(t);
    } catch {
      setMsg({ ok: false, text: 'Your browser blocked reading the clipboard — paste the key into the box instead (Ctrl/⌘ V).' });
    }
  };

  if (!open) {
    return (
      <button type="button" className="btn connect-ai-open" onClick={() => setOpen(true)}>
        <Icon name="spark" /> Make Ask smarter — connect a free AI (1 min)
      </button>
    );
  }

  return (
    <section className={`card connect-ai${compact ? ' compact' : ''}`} aria-labelledby="cai-h">
      <h3 id="cai-h"><Icon name="spark" /> Give Ask a real AI brain</h3>
      {!compact && (
        <p className="muted small">
          Without a key, Ask only knows a fixed list of commands. With one, it understands anything you type, in English, Hindi or Hinglish. Your videos never leave this device — only your requests, timings, titles, file names and transcript text are sent.
        </p>
      )}
      <div className="row connect-ai-pick" role="radiogroup" aria-label="AI provider">
        {(Object.keys(GUIDE) as Cloud[]).map((id) => (
          <button key={id} type="button" role="radio" aria-checked={pick === id} className={`btn sm${pick === id ? ' primary' : ''}`} onClick={() => setPick(id)}>
            {GUIDE[id].label}
          </button>
        ))}
      </div>
      <span className="faint tiny">{g.tag}</span>
      <ol className="connect-ai-steps small">
        <li>
          <a className="btn primary sm" href={g.url} target="_blank" rel="noreferrer noopener">
            Get my {g.label} key ↗
          </a>{' '}
          <span className="muted">{g.steps.join(' → ')}</span>
        </li>
        <li>
          <form className="row" onSubmit={(e) => { e.preventDefault(); void connect(key); }}>
            <input
              className="input grow mono"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="Paste your key here"
              aria-label="API key"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onPaste={(e) => { const t = e.clipboardData.getData('text'); if (providerForKey(t)) { e.preventDefault(); setKey(t.trim()); void connect(t); } }}
            />
            <button type="button" className="btn sm" onClick={() => void pasteFromClipboard()} disabled={busy}>Paste</button>
            <button type="submit" className="btn primary sm" disabled={busy || !key.trim()}>{busy ? <span className="spin" /> : null} Connect</button>
          </form>
        </li>
      </ol>
      {msg && <p className={`note ${msg.ok ? 'ok' : 'warn'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
      <span className="faint tiny">
        {isDesktop ? 'The key is stored in your computer’s secure keychain.' : 'The key is stored in this browser only and sent only to the provider you chose.'} Change or remove it any time in Settings → AI.
      </span>
    </section>
  );
}

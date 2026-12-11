import { useEffect, useMemo, useRef, useState } from 'react';
import '@hyperframes/player';
import gsapUrl from 'gsap/dist/gsap.min.js?url';
import runtimeUrl from '../../node_modules/@hyperframes/player/dist/hyperframe.runtime.iife.js?url';
import type { EditorSession } from '../app/session';
import { ASPECTS } from '../engine/types';
import { HF_TEMPLATES, compositionSize, externalResources, prepareComposition } from '../engine/hyperframes';
import { renderComposition, unsupportedContent, type HfPlayer } from '../engine/hfRender';
import { Dialog, Icon, toast } from './bits';
import { t } from '../i18n';

/* HyperFrames in the editor: write or pick an HTML composition (HTML + CSS +
 * a GSAP timeline), watch it in the official HyperFrames player, and render it
 * on this device into a clip on the timeline. Nothing is uploaded. */

const abs = (u: string) => new URL(u, location.href).href;
/** The preview page (public/hyperframes/frame.html) reads compositions from here, by key. */
const handoff = ((window as unknown as { __kaatchatHyperframes?: Record<string, string> }).__kaatchatHyperframes ??= {});
let handoffN = 0;
const DRAFT = (projectId: string) => `kaatchat.hyperframes.${projectId}`;

export function HyperFramesDialog({ session, onClose }: { session: EditorSession; onClose: () => void }) {
  const doc = session.store.doc;
  const projectId = session.store.project.id;
  const a = ASPECTS[doc.aspect];
  const [text, setText] = useState(doc.projectName);
  const [html, setHtml] = useState(() => {
    try {
      const saved = localStorage.getItem(DRAFT(projectId));
      if (saved) return saved;
    } catch {
      /* storage blocked */
    }
    return HF_TEMPLATES[0].html({ width: a.width, height: a.height, text: doc.projectName });
  });
  const [shown, setShown] = useState(html);
  const [info, setInfo] = useState<{ duration: number } | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [limits, setLimits] = useState<string[]>([]);
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<HfPlayer | null>(null);
  const abort = useRef<AbortController | null>(null);

  // Typing settles before the preview reloads.
  useEffect(() => {
    const id = setTimeout(() => setShown(html), 600);
    try {
      localStorage.setItem(DRAFT(projectId), html);
    } catch {
      /* storage blocked: the draft lasts this session */
    }
    return () => clearTimeout(id);
  }, [html, projectId]);

  const size = useMemo(() => compositionSize(shown), [shown]);
  // HyperFrames' rule #1: without a timeline registered in window.__timelines nothing plays or renders.
  const noTimeline = !/__timelines\s*\[/.test(shown);
  const external = useMemo(() => externalResources(prepareComposition(shown, { gsap: abs(gsapUrl) }), location.origin), [shown]);

  useEffect(() => {
    const el = document.createElement('hyperframes-player') as HfPlayer;
    el.setAttribute('controls', '');
    el.setAttribute('width', String(size.width));
    el.setAttribute('height', String(size.height));
    el.setAttribute('assets-loading-ui', 'none');
    // The player adds the HyperFrames runtime itself: from Kaatchat, not its CDN default.
    el.setAttribute('runtime-src', abs(runtimeUrl));
    el.setAttribute('aria-label', 'HyperFrames preview');
    el.style.width = '100%';
    el.style.aspectRatio = `${size.width} / ${size.height}`;
    el.addEventListener('ready', (e) => {
      setErr('');
      setInfo({ duration: (e as CustomEvent<{ duration: number }>).detail.duration });
      const d = el.iframeElement?.contentDocument;
      setLimits(d ? unsupportedContent(d) : []);
    });
    el.addEventListener('error', (e) => setErr((e as unknown as CustomEvent<{ message: string }>).detail?.message ?? 'This composition did not load.'));
    setInfo(null);
    // Not srcdoc: that would inherit the editor's policy, which blocks the
    // composition's inline timeline script. The frame page has its own.
    const key = String(++handoffN);
    handoff[key] = prepareComposition(shown, { gsap: abs(gsapUrl), runtime: abs(runtimeUrl) });
    el.setAttribute('src', abs(`hyperframes/frame.html?k=${key}`));
    host.current?.replaceChildren(el);
    player.current = el;
    return () => {
      el.remove();
      delete handoff[key];
      if (player.current === el) player.current = null;
    };
  }, [shown, size.width, size.height]);

  useEffect(() => () => abort.current?.abort(), []);

  const pickTemplate = (id: string) => {
    const tp = HF_TEMPLATES.find((x) => x.id === id);
    if (tp) setHtml(tp.html({ width: a.width, height: a.height, text: text.trim() || doc.projectName }));
  };

  const add = async () => {
    const el = player.current;
    if (!el || !info) return;
    abort.current = new AbortController();
    setBusy({ done: 0, total: 1 });
    setErr('');
    try {
      const blob = await renderComposition(el, { ...size, fps: doc.fps, signal: abort.current.signal, onProgress: (done, total) => setBusy({ done, total }) });
      const name = (/<title>([^<]{1,60})<\/title>/i.exec(html)?.[1] ?? 'HyperFrames').trim().replace(/[^\p{L}\p{N} _-]+/gu, '') || 'HyperFrames';
      const { imported, errors } = await session.importFiles([new File([blob], `${name}.webm`, { type: 'video/webm' })]);
      for (const e of errors) toast(e, 'err');
      if (imported.length) {
        toast(t('hf.added'));
        onClose();
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      wide
      title="HyperFrames"
      onClose={() => {
        abort.current?.abort();
        onClose();
      }}
      footer={
        <>
          {busy && (
            <button className="btn" onClick={() => abort.current?.abort()}>
              {t('hf.cancel')}
            </button>
          )}
          <button className="btn primary" onClick={() => void add()} disabled={noTimeline || !info || !(info.duration > 0) || !!busy}>
            {busy ? (
              <>
                <span className="spin" /> {t('hf.rendering', { done: busy.done, total: busy.total })}
              </>
            ) : (
              <>
                <Icon name="plus" size={14} /> {t('hf.add')}
              </>
            )}
          </button>
        </>
      }
    >
      <p className="small">{t('hf.lead')}</p>
      <div className="hf-grid">
        <div className="col">
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <input className="input" aria-label={t('hf.text')} placeholder={t('hf.text')} value={text} onChange={(e) => setText(e.target.value)} style={{ flex: 1, minWidth: 140 }} />
          </div>
          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }} role="group" aria-label={t('hf.templates')}>
            {HF_TEMPLATES.map((tp) => (
              <button key={tp.id} className="chip" onClick={() => pickTemplate(tp.id)}>
                {tp.name}
              </button>
            ))}
          </div>
          <textarea className="textarea mono tiny hf-code" aria-label={t('hf.code')} spellCheck={false} value={html} onChange={(e) => setHtml(e.target.value)} />
          <p className="faint tiny">{t('hf.trust')}</p>
        </div>
        <div className="col">
          <div ref={host} className="hf-preview" />
          <p className="faint tiny mono" data-testid="hf-meta">
            {size.width}×{size.height}
            {info ? ` · ${info.duration.toFixed(2)} s` : ` · ${t('hf.loading')}`}
          </p>
          {noTimeline && (
            <p className="note err" role="alert">
              {t('hf.noTimeline')}
            </p>
          )}
          {err && !noTimeline && (
            <p className="note err" role="alert">
              {err}
            </p>
          )}
          {limits.length > 0 && <p className="note warn">{t('hf.limits', { what: limits.join(', ') })}</p>}
          {external.length > 0 && <p className="note warn">{t('hf.external', { n: external.length })}</p>}
        </div>
      </div>
    </Dialog>
  );
}

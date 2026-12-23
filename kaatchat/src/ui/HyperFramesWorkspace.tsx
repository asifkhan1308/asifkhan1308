import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import '@hyperframes/player';
import gsapUrl from 'gsap/dist/gsap.min.js?url';
import runtimeUrl from '../../node_modules/@hyperframes/player/dist/hyperframe.runtime.iife.js?url';
import { loadProject } from '../engine/persist';
import { ASPECTS, type ProjectDoc } from '../engine/types';
import { EditorSession } from '../app/session';
import { prepareComposition, compositionSize } from '../engine/hyperframes';
import { renderComposition, type HfPlayer } from '../engine/hfRender';
import {
  ANIMS,
  EASES,
  PROPS,
  SceneSchema,
  compileScene,
  makeLayer,
  sceneDuration,
  sceneFromHtml,
  sceneFromPrompt,
  setValue,
  toggleStopwatch,
  valueAt,
  type Layer,
  type Prop,
  type Scene,
} from '../engine/hfScene';
import { generateScene } from '../ai/hfScene';
import { activeProvider, loadAISettings } from '../ai/settings';
import { Brand, Icon, toast } from './bits';
import { WorkspaceSwitch } from './Workspace';
import { t, useLang } from '../i18n';

/* Text to animation, After Effects style (#/p/<id>/hyperframes).
 *   prompt bar  → a sentence becomes a scene (built-in rules or your AI)
 *   Layers      → the scene's layers, front first
 *   Viewer      → the composition in the official HyperFrames player
 *   Effect Controls → transform, text, timing and animation of one layer,
 *                     with a stopwatch per property for keyframes
 *   Timeline    → layer bars (drag to move, edges to trim), keyframe diamonds
 * The scene compiles to HTML + CSS + a GSAP timeline (HyperFrames); "Code"
 * shows it, and "Add to video" renders it on this device into a clip. */

const abs = (u: string) => new URL(u, location.href).href;
const handoff = ((window as unknown as { __kaatchatHyperframes?: Record<string, string> }).__kaatchatHyperframes ??= {});
let handoffN = 0;
const KEY = (id: string) => `kaatchat.hfscene.${id}`;
const CODE_KEY = (id: string) => `kaatchat.hfcode.${id}`;
const fmt = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;
const PROP_LABEL: Record<Prop, string> = { x: 'Position X', y: 'Position Y', scale: 'Scale', rotation: 'Rotation', opacity: 'Opacity' };

function starter(name: string, w: number, h: number): Scene {
  return sceneFromPrompt(`"${name || 'Hello'}" slides up`, { width: w, height: h }).scene;
}

export default function HyperFramesWorkspace({ projectId }: { projectId: string }) {
  useLang();
  const [doc, setDoc] = useState<ProjectDoc | null | 'missing'>(null);
  useEffect(() => {
    let live = true;
    loadProject(projectId)
      .then(({ saved, autosave }) => {
        const d = (autosave && (!saved || autosave.savedAt > saved.savedAt) ? autosave : saved)?.doc;
        if (live) setDoc(d ?? 'missing');
      })
      .catch(() => live && setDoc('missing'));
    return () => {
      live = false;
    };
  }, [projectId]);
  if (doc === null) return <div className="page" aria-busy="true" />;
  if (doc === 'missing')
    return (
      <div className="page">
        <div className="page-inner col">
          <Brand />
          <p className="note err">This project does not exist in this browser.</p>
          <a className="btn" href="#/">
            Back to projects
          </a>
        </div>
      </div>
    );
  return <Workspace doc={doc} />;
}

function Workspace({ doc }: { doc: ProjectDoc }) {
  const projectId = doc.id;
  const seq = doc.sequences.find((q) => q.id === doc.activeSequenceId) ?? doc.sequences[0];
  const frame = ASPECTS[seq?.aspect ?? '16:9'];
  const fps = seq?.fps ?? 30;

  // ---------------------------------------------------------------- scene + history
  const [scene, setSceneRaw] = useState<Scene>(() => {
    try {
      const r = SceneSchema.safeParse(JSON.parse(localStorage.getItem(KEY(projectId)) ?? 'null'));
      if (r.success) return r.data;
    } catch {
      /* fresh start */
    }
    return starter(doc.name, frame.width, frame.height);
  });
  const past = useRef<Scene[]>([]);
  const future = useRef<Scene[]>([]);
  const setScene = useCallback((next: Scene | ((s: Scene) => Scene)) => {
    setSceneRaw((cur) => {
      const v = typeof next === 'function' ? next(cur) : next;
      if (v !== cur) {
        past.current = [...past.current.slice(-99), cur];
        future.current = [];
      }
      return v;
    });
  }, []);
  const undo = useCallback(() => {
    setSceneRaw((cur) => {
      const prev = past.current.pop();
      if (!prev) return cur;
      future.current.push(cur);
      return prev;
    });
  }, []);
  const redo = useCallback(() => {
    setSceneRaw((cur) => {
      const nx = future.current.pop();
      if (!nx) return cur;
      past.current.push(cur);
      return nx;
    });
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(KEY(projectId), JSON.stringify(scene));
    } catch {
      /* storage blocked: the scene lasts this session */
    }
  }, [scene, projectId]);

  // Hand-edited code replaces the layers until reset.
  const [code, setCode] = useState<string | null>(() => {
    try {
      return localStorage.getItem(CODE_KEY(projectId));
    } catch {
      return null;
    }
  });
  useEffect(() => {
    try {
      if (code === null) localStorage.removeItem(CODE_KEY(projectId));
      else localStorage.setItem(CODE_KEY(projectId), code);
    } catch {
      /* storage blocked */
    }
  }, [code, projectId]);

  const compiled = useMemo(() => compileScene(scene), [scene]);
  const html = code ?? compiled;
  const size = code ? compositionSize(code) : { width: scene.width, height: scene.height };
  const duration = code ? 0 : sceneDuration(scene);

  const [selected, setSelected] = useState<string | null>(scene.layers[0]?.id ?? null);
  const layer = scene.layers.find((l) => l.id === selected) ?? null;
  const patch = (id: string, f: (l: Layer) => Layer) => setScene((s) => ({ ...s, layers: s.layers.map((l) => (l.id === id ? f(l) : l)) }));

  // ---------------------------------------------------------------- player
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<HfPlayer | null>(null);
  // Open a moment in, so the first frame shows the animation rather than its empty start.
  const [time, setTime] = useState(1);
  const timeRef = useRef(1);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState<{ duration: number } | null>(null);
  const [shown, setShown] = useState(html);
  useEffect(() => {
    const id = setTimeout(() => setShown(html), 250);
    return () => clearTimeout(id);
  }, [html]);

  useEffect(() => {
    const el = document.createElement('hyperframes-player') as HfPlayer & { play(): void; readonly currentTime: number; readonly paused: boolean };
    el.setAttribute('width', String(size.width));
    el.setAttribute('height', String(size.height));
    el.setAttribute('assets-loading-ui', 'none');
    el.setAttribute('runtime-src', abs(runtimeUrl));
    el.setAttribute('aria-label', 'Viewer');
    el.className = 'hfw-player';
    el.addEventListener('ready', (e) => {
      setReady({ duration: (e as CustomEvent<{ duration: number }>).detail.duration });
      el.seek(Math.min(timeRef.current, (e as CustomEvent<{ duration: number }>).detail.duration));
    });
    el.addEventListener('play', () => setPlaying(true));
    el.addEventListener('pause', () => setPlaying(false));
    el.addEventListener('ended', () => setPlaying(false));
    el.addEventListener('timeupdate', (e) => {
      const ct = (e as CustomEvent<{ currentTime: number }>).detail.currentTime;
      timeRef.current = ct;
      setTime(ct);
    });
    setReady(null);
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

  // A smooth playhead while playing (timeupdate is ~10 fps).
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const p = player.current as (HfPlayer & { currentTime: number }) | null;
      if (p) {
        timeRef.current = p.currentTime;
        setTime(p.currentTime);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const total = ready?.duration || duration || 1;
  const seek = useCallback((s: number) => {
    const v = Math.max(0, s);
    timeRef.current = v;
    setTime(v);
    player.current?.seek(v);
  }, []);
  const toggle = () => {
    const p = player.current as (HfPlayer & { play(): void; paused: boolean }) | null;
    if (!p) return;
    if (p.paused) p.play();
    else p.pause();
  };

  // Keyboard: Space plays, Ctrl+Z / Ctrl+Shift+Z, Delete removes the layer.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement;
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName) || tg.isContentEditable;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z' && !typing) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (typing) return;
      else if (e.key === ' ') {
        e.preventDefault();
        toggle();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected && !code) {
        setScene((s) => ({ ...s, layers: s.layers.filter((l) => l.id !== selected) }));
        setSelected(null);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  // ---------------------------------------------------------------- text → animation
  const [prompt, setPrompt] = useState('');
  const [thinking, setThinking] = useState(false);
  const [note, setNote] = useState('');
  const provider = useMemo(() => activeProvider(loadAISettings()), []);
  const generate = async () => {
    const p = prompt.trim();
    if (!p) return;
    setThinking(true);
    setNote('');
    try {
      const r = await generateScene(provider, p, { width: scene.width, height: scene.height });
      setCode(null);
      setScene(r.scene);
      setSelected(r.scene.layers[0]?.id ?? null);
      seek(0);
      setNote(r.via === 'rules' ? t('hfw.viaRules', { what: (r.understood ?? []).join(', ') }) : t('hfw.viaModel', { name: provider.info.name }));
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setThinking(false);
    }
  };

  // ---------------------------------------------------------------- add to video
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const addToVideo = async () => {
    const p = player.current;
    if (!p || !ready) return;
    setBusy({ done: 0, total: 1 });
    try {
      p.pause();
      const blob = await renderComposition(p, { ...size, fps, onProgress: (done, tt) => setBusy({ done, total: tt }) });
      const { saved, autosave } = await loadProject(projectId);
      const d = (autosave && (!saved || autosave.savedAt > saved.savedAt) ? autosave : saved)?.doc;
      if (!d) throw new Error('This project does not exist in this browser.');
      const session = await EditorSession.open(d);
      const name = (scene.title || 'Animation').replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'Animation';
      const { imported, errors } = await session.importFiles([new File([blob], `${name}.webm`, { type: 'video/webm' })]);
      await session.save();
      session.dispose();
      for (const e of errors) toast(e, 'err');
      if (imported.length) {
        toast(t('hf.added'));
        location.hash = `#/p/${projectId}`;
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'err');
    } finally {
      setBusy(null);
    }
  };

  const [tab, setTab] = useState<'controls' | 'code'>('controls');

  return (
    <div className="hfw">
      <header className="hfw-top">
        <Brand />
        <WorkspaceSwitch current="hyperframes" projectId={projectId} />
        <input
          className="name"
          aria-label="Animation name"
          value={scene.title}
          onChange={(e) => setScene((s) => ({ ...s, title: e.target.value.slice(0, 80) }))}
        />
        <span className="spacer" />
        <button className="btn ghost icon" onClick={undo} aria-label={t('editor.undo')} title={`${t('editor.undo')} (Ctrl+Z)`}>
          <Icon name="undo" />
        </button>
        <button className="btn ghost icon" onClick={redo} aria-label={t('editor.redo')} title={`${t('editor.redo')} (Ctrl+Shift+Z)`}>
          <Icon name="redo" />
        </button>
        <button className="btn primary" onClick={() => void addToVideo()} disabled={!ready || !!busy}>
          {busy ? (
            <>
              <span className="spin" /> {t('hf.rendering', { done: busy.done, total: busy.total })}
            </>
          ) : (
            <>
              <Icon name="plus" /> <span className="label">{t('hfw.addToVideo')}</span>
            </>
          )}
        </button>
      </header>

      <form
        className="hfw-prompt"
        onSubmit={(e) => {
          e.preventDefault();
          void generate();
        }}
      >
        <span className="spark">
          <Icon name="spark" size={15} />
        </span>
        <input className="input" aria-label={t('hfw.prompt')} placeholder={t('hfw.promptHint')} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        <button className="btn primary" type="submit" disabled={thinking || !prompt.trim()}>
          {thinking ? <span className="spin" /> : <Icon name="spark" size={14} />} {t('hfw.animate')}
        </button>
        <span className="faint tiny hfw-via" title={provider.info.privacy}>
          {provider.info.id === 'builtin' ? t('hfw.builtin') : provider.info.name}
        </span>
      </form>
      {note && (
        <p className="hfw-note small" role="status">
          {note}
        </p>
      )}

      <aside className="hfw-panel hfw-layers" aria-label={t('hfw.layers')}>
        <div className="hfw-panel-head">
          <span>{t('hfw.layers')}</span>
          <span className="spacer" />
          <button className="btn ghost sm icon" disabled={!!code} title={t('hfw.addText')} aria-label={t('hfw.addText')} onClick={() => addLayer('text')}>
            <Icon name="text" size={13} />
          </button>
          <button className="btn ghost sm icon" disabled={!!code} title={t('hfw.addShape')} aria-label={t('hfw.addShape')} onClick={() => addLayer('rect')}>
            <span aria-hidden>▭</span>
          </button>
          <button className="btn ghost sm icon" disabled={!!code} title={t('hfw.addCircle')} aria-label={t('hfw.addCircle')} onClick={() => addLayer('circle')}>
            <span aria-hidden>◯</span>
          </button>
        </div>
        {code ? (
          <p className="faint small hfw-pad">{t('hfw.codeMode')}</p>
        ) : (
          <ol className="hfw-layer-list">
            {scene.layers.map((l, i) => (
              <li key={l.id} aria-selected={l.id === selected} onClick={() => setSelected(l.id)}>
                <span className="mono faint tiny">{i + 1}</span>
                <span aria-hidden className="hfw-kind">{l.kind === 'text' ? 'T' : l.kind === 'rect' ? '▭' : '◯'}</span>
                <span className="ellipsis small">{l.name}</span>
                <span className="spacer" />
                <button className="btn ghost sm icon" aria-label={`Move ${l.name} up`} disabled={i === 0} onClick={(e) => (e.stopPropagation(), move(l.id, -1))}>
                  ↑
                </button>
                <button className="btn ghost sm icon" aria-label={`Move ${l.name} down`} disabled={i === scene.layers.length - 1} onClick={(e) => (e.stopPropagation(), move(l.id, 1))}>
                  ↓
                </button>
                <button
                  className="btn ghost sm icon"
                  aria-label={`Delete ${l.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setScene((s) => ({ ...s, layers: s.layers.filter((x) => x.id !== l.id) }));
                  }}
                >
                  <Icon name="x" size={11} />
                </button>
              </li>
            ))}
            {scene.layers.length === 0 && <li className="faint small">{t('hfw.noLayers')}</li>}
          </ol>
        )}
        <div className="hfw-pad col">
          <label className="row small muted">
            {t('hfw.background')}
            <input type="color" aria-label={t('hfw.background')} value={scene.background} disabled={!!code} onChange={(e) => setScene((s) => ({ ...s, background: e.target.value }))} />
          </label>
          <label className="row small muted">
            {t('hfw.frame')}
            <select
              className="select"
              aria-label={t('hfw.frame')}
              disabled={!!code}
              value={`${scene.width}x${scene.height}`}
              onChange={(e) => {
                const [w, h] = e.target.value.split('x').map(Number);
                setScene((s) => ({ ...s, width: w, height: h }));
              }}
            >
              {Object.values(ASPECTS).map((a) => (
                <option key={a.id} value={`${a.width}x${a.height}`}>
                  {a.id} · {a.width}×{a.height}
                </option>
              ))}
            </select>
          </label>
        </div>
      </aside>

      <main className="hfw-viewer" aria-label="Viewer">
        <div className="hfw-stage">
          <div ref={host} className="hfw-host" style={{ aspectRatio: `${size.width} / ${size.height}`, ['--ar' as string]: size.width / size.height }} />
        </div>
        <div className="hfw-transport">
          <button className="btn icon" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'} disabled={!ready}>
            <Icon name={playing ? 'pause' : 'play'} />
          </button>
          <span className="timecode mono small" data-testid="hfw-time">
            {fmt(time)} / {fmt(total)}
          </span>
          <span className="faint tiny mono">
            {size.width}×{size.height} · {fps} fps
          </span>
        </div>
      </main>

      <aside className="hfw-panel hfw-controls" aria-label={t('hfw.effectControls')}>
        <div className="hfw-panel-head" role="tablist">
          <button role="tab" aria-selected={tab === 'controls'} className="hfw-tab" onClick={() => setTab('controls')}>
            {t('hfw.effectControls')}
          </button>
          <button role="tab" aria-selected={tab === 'code'} className="hfw-tab" onClick={() => setTab('code')}>
            {t('hfw.code')}
          </button>
        </div>
        {tab === 'code' ? (
          <div className="hfw-pad col">
            <textarea
              className="textarea mono tiny hfw-code"
              aria-label={t('hf.code')}
              spellCheck={false}
              value={html}
              onChange={(e) => setCode(e.target.value)}
            />
            {code ? (
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <button
                  className="btn sm"
                  onClick={() => {
                    const back = sceneFromHtml(code);
                    if (back) setScene(back);
                    setCode(null);
                  }}
                >
                  {t('hfw.backToLayers')}
                </button>
              </div>
            ) : null}
            <p className="faint tiny">{t('hf.trust')}</p>
          </div>
        ) : code ? (
          <p className="faint small hfw-pad">{t('hfw.codeMode')}</p>
        ) : layer ? (
          <Controls layer={layer} time={time} onChange={(f) => patch(layer.id, f)} />
        ) : (
          <p className="faint small hfw-pad">{t('hfw.selectLayer')}</p>
        )}
      </aside>

      <section className="hfw-timeline" aria-label={t('hfw.timeline')}>
        <TimelinePanel
          scene={scene}
          disabled={!!code}
          total={Math.max(total, duration)}
          time={time}
          selected={selected}
          onSelect={setSelected}
          onSeek={seek}
          onChange={(id, f) => patch(id, f)}
        />
      </section>
    </div>
  );

  function addLayer(kind: Layer['kind']) {
    const start = Math.round(Math.min(time, Math.max(0, total - 1)) * 10) / 10;
    const l =
      kind === 'text'
        ? makeLayer({ kind, name: 'Text', text: 'New text', start, duration: 3, in: 'fade', out: 'fade' })
        : makeLayer({ kind, start, duration: 3, w: kind === 'circle' ? 0.2 * (scene.height / scene.width) : 0.3, h: 0.2, fill: '#3e63dd', in: 'pop', out: 'fade' });
    setScene((s) => ({ ...s, layers: [l, ...s.layers] }));
    setSelected(l.id);
  }
  function move(id: string, by: number) {
    setScene((s) => {
      const i = s.layers.findIndex((l) => l.id === id);
      const j = i + by;
      if (i < 0 || j < 0 || j >= s.layers.length) return s;
      const layers = [...s.layers];
      [layers[i], layers[j]] = [layers[j], layers[i]];
      return { ...s, layers };
    });
  }
}

// ---------------------------------------------------------------- Effect Controls

function Num(p: { label: string; value: number; step?: number; min?: number; max?: number; onChange: (v: number) => void; suffix?: string }) {
  return (
    <label className="hfw-field">
      <span>{p.label}</span>
      <input
        className="input mono"
        type="number"
        aria-label={p.label}
        value={Number.isFinite(p.value) ? +p.value.toFixed((p.step ?? 0.1) >= 1 ? 1 : 2) : 0}
        step={p.step ?? 0.1}
        min={p.min}
        max={p.max}
        onChange={(e) => {
          const v = parseFloat(e.target.value);
          if (Number.isFinite(v)) p.onChange(v);
        }}
      />
      {p.suffix && <span className="faint tiny">{p.suffix}</span>}
    </label>
  );
}

function Controls({ layer: l, time, onChange }: { layer: Layer; time: number; onChange: (f: (l: Layer) => Layer) => void }) {
  const local = Math.max(0, Math.min(l.duration, time - l.start));
  const shown: Record<Prop, { scale: number; step: number; suffix: string; min?: number; max?: number }> = {
    x: { scale: 100, step: 1, suffix: '%' },
    y: { scale: 100, step: 1, suffix: '%' },
    scale: { scale: 100, step: 1, suffix: '%', min: 0 },
    rotation: { scale: 1, step: 1, suffix: '°' },
    opacity: { scale: 100, step: 1, suffix: '%', min: 0, max: 100 },
  };
  return (
    <div className="hfw-pad col hfw-scroll">
      <label className="hfw-field">
        <span>Name</span>
        <input className="input" aria-label="Layer name" value={l.name} onChange={(e) => onChange((x) => ({ ...x, name: e.target.value.slice(0, 60) }))} />
      </label>
      {l.kind === 'text' && (
        <label className="hfw-field col">
          <span>Text</span>
          <textarea className="textarea" rows={2} aria-label="Layer text" value={l.text} onChange={(e) => onChange((x) => ({ ...x, text: e.target.value.slice(0, 400) }))} />
        </label>
      )}

      <h3 className="hfw-group">Transform</h3>
      {PROPS.map((prop) => {
        const animated = l.keyframes.some((k) => k.prop === prop);
        const m = shown[prop];
        return (
          <div key={prop} className="hfw-prop">
            <button
              className={`hfw-watch${animated ? ' on' : ''}`}
              aria-pressed={animated}
              aria-label={`Stopwatch for ${PROP_LABEL[prop]}`}
              title={animated ? 'Stop animating (removes its keyframes)' : 'Animate: add a keyframe at the playhead'}
              onClick={() => onChange((x) => toggleStopwatch(x, prop, local))}
            >
              ◷
            </button>
            <Num
              label={PROP_LABEL[prop]}
              value={valueAt(l, prop, local) * m.scale}
              step={m.step}
              min={m.min}
              max={m.max}
              suffix={m.suffix}
              onChange={(v) => onChange((x) => setValue(x, prop, v / m.scale, local))}
            />
          </div>
        );
      })}

      <h3 className="hfw-group">{l.kind === 'text' ? 'Text' : 'Shape'}</h3>
      {l.kind === 'text' ? (
        <>
          <Num label="Font size" value={l.size * 100} step={0.5} min={1} max={50} suffix="% of frame" onChange={(v) => onChange((x) => ({ ...x, size: Math.min(0.5, Math.max(0.01, v / 100)) }))} />
          <Num label="Weight" value={l.weight} step={100} min={100} max={900} onChange={(v) => onChange((x) => ({ ...x, weight: Math.round(Math.min(900, Math.max(100, v)) / 100) * 100 }))} />
          <label className="hfw-field">
            <span>Colour</span>
            <input type="color" aria-label="Text colour" value={l.color} onChange={(e) => onChange((x) => ({ ...x, color: e.target.value }))} />
          </label>
        </>
      ) : (
        <>
          <Num label="Width" value={l.w * 100} step={1} min={1} suffix="%" onChange={(v) => onChange((x) => ({ ...x, w: Math.max(0.01, v / 100) }))} />
          <Num label="Height" value={l.h * 100} step={1} min={1} suffix="%" onChange={(v) => onChange((x) => ({ ...x, h: Math.max(0.01, v / 100) }))} />
          <label className="hfw-field">
            <span>Fill</span>
            <input type="color" aria-label="Fill colour" value={l.fill} onChange={(e) => onChange((x) => ({ ...x, fill: e.target.value }))} />
          </label>
          {l.kind === 'rect' && <Num label="Roundness" value={l.radius * 100} step={1} min={0} max={50} suffix="%" onChange={(v) => onChange((x) => ({ ...x, radius: Math.min(0.5, Math.max(0, v / 100)) }))} />}
        </>
      )}

      <h3 className="hfw-group">Timing & animation</h3>
      <Num label="Start" value={l.start} step={0.1} min={0} suffix="s" onChange={(v) => onChange((x) => ({ ...x, start: Math.max(0, v) }))} />
      <Num label="Duration" value={l.duration} step={0.1} min={0.1} suffix="s" onChange={(v) => onChange((x) => ({ ...x, duration: Math.max(0.1, v) }))} />
      {(['in', 'out'] as const).map((k) => (
        <label key={k} className="hfw-field">
          <span>{k === 'in' ? 'Animate in' : 'Animate out'}</span>
          <select className="select" aria-label={k === 'in' ? 'Animate in' : 'Animate out'} value={l[k]} onChange={(e) => onChange((x) => ({ ...x, [k]: e.target.value as Layer['in'] }))}>
            {ANIMS.filter((a) => l.kind === 'text' || !['typewriter', 'words', 'letters'].includes(a)).map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
      ))}
      <Num label="Animation length" value={l.animDur} step={0.05} min={0.05} suffix="s" onChange={(v) => onChange((x) => ({ ...x, animDur: Math.max(0.05, v) }))} />

      {l.keyframes.length > 0 && (
        <>
          <h3 className="hfw-group">Keyframes</h3>
          <ol className="hfw-keys">
            {[...l.keyframes]
              .sort((a, b) => a.t - b.t || a.prop.localeCompare(b.prop))
              .map((k) => (
                <li key={`${k.prop}${k.t}`}>
                  <span className="mono tiny">{(l.start + k.t).toFixed(2)}s</span>
                  <span className="small">{PROP_LABEL[k.prop]}</span>
                  <span className="mono tiny">{+(k.value * shown[k.prop].scale).toFixed(1)}</span>
                  <select
                    className="select"
                    aria-label="Ease"
                    value={k.ease}
                    onChange={(e) => onChange((x) => ({ ...x, keyframes: x.keyframes.map((y) => (y === k || (y.prop === k.prop && y.t === k.t) ? { ...y, ease: e.target.value as typeof k.ease } : y)) }))}
                  >
                    {EASES.map((ez) => (
                      <option key={ez} value={ez}>
                        {ez}
                      </option>
                    ))}
                  </select>
                  <button className="btn ghost sm icon" aria-label="Delete keyframe" onClick={() => onChange((x) => ({ ...x, keyframes: x.keyframes.filter((y) => !(y.prop === k.prop && y.t === k.t)) }))}>
                    <Icon name="x" size={11} />
                  </button>
                </li>
              ))}
          </ol>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Timeline

function TimelinePanel(p: {
  scene: Scene;
  disabled: boolean;
  total: number;
  time: number;
  selected: string | null;
  onSelect: (id: string) => void;
  onSeek: (t: number) => void;
  onChange: (id: string, f: (l: Layer) => Layer) => void;
}) {
  const lane = useRef<HTMLDivElement>(null);
  const span = Math.max(1, Math.ceil(p.total + 0.5));
  const pct = (s: number) => `${(s / span) * 100}%`;
  const toTime = (clientX: number) => {
    const r = lane.current!.getBoundingClientRect();
    return Math.max(0, Math.min(span, ((clientX - r.left) / r.width) * span));
  };
  const drag = (e: RPointerEvent, l: Layer, mode: 'move' | 'start' | 'end') => {
    if (p.disabled) return;
    e.preventDefault();
    e.stopPropagation();
    p.onSelect(l.id);
    const t0 = toTime(e.clientX);
    const { start, duration } = l;
    const onMove = (ev: PointerEvent) => {
      const dt = Math.round((toTime(ev.clientX) - t0) * 20) / 20;
      p.onChange(l.id, (x) =>
        mode === 'move'
          ? { ...x, start: Math.max(0, start + dt) }
          : mode === 'start'
            ? { ...x, start: Math.max(0, Math.min(start + duration - 0.1, start + dt)), duration: Math.max(0.1, duration - Math.max(-start, dt)) }
            : { ...x, duration: Math.max(0.1, duration + dt) },
      );
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const ticks = Array.from({ length: span + 1 }, (_, i) => i);
  return (
    <div className="hfw-tl">
      <div className="hfw-tl-row hfw-tl-ruler">
        <div className="hfw-tl-name tiny faint">{p.disabled ? 'Code' : 'Layers'}</div>
        <div
          className="hfw-tl-lane"
          ref={lane}
          role="slider"
          aria-label="Playhead"
          aria-valuemin={0}
          aria-valuemax={span}
          aria-valuenow={+p.time.toFixed(2)}
          tabIndex={0}
          onPointerDown={(e) => {
            p.onSeek(toTime(e.clientX));
            const mv = (ev: PointerEvent) => p.onSeek(toTime(ev.clientX));
            const up = () => (window.removeEventListener('pointermove', mv), window.removeEventListener('pointerup', up));
            window.addEventListener('pointermove', mv);
            window.addEventListener('pointerup', up);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') p.onSeek(p.time + (e.shiftKey ? 1 : 1 / 30));
            if (e.key === 'ArrowLeft') p.onSeek(Math.max(0, p.time - (e.shiftKey ? 1 : 1 / 30)));
          }}
        >
          {ticks.map((i) => (
            <span key={i} className="hfw-tick mono" style={{ left: pct(i) }}>
              {i}s
            </span>
          ))}
          <span className="hfw-playhead" style={{ left: pct(p.time) }} aria-hidden />
        </div>
      </div>
      <div className="hfw-tl-body">
        {p.scene.layers.map((l) => (
          <div key={l.id} className={`hfw-tl-row${l.id === p.selected ? ' sel' : ''}`} onClick={() => p.onSelect(l.id)}>
            <div className="hfw-tl-name small ellipsis">{l.name}</div>
            <div className="hfw-tl-lane">
              <div className="hfw-bar" style={{ left: pct(l.start), width: pct(l.duration) }} onPointerDown={(e) => drag(e, l, 'move')} aria-label={`${l.name}: ${l.start.toFixed(2)}s for ${l.duration.toFixed(2)}s`}>
                <span className="hfw-trim l" onPointerDown={(e) => drag(e, l, 'start')} aria-hidden />
                <span className="hfw-anim" style={{ width: `${Math.min(50, (Math.min(l.animDur, l.duration / 2) / l.duration) * 100)}%` }} aria-hidden />
                <span className="hfw-anim r" style={{ width: `${Math.min(50, (Math.min(l.animDur, l.duration / 2) / l.duration) * 100)}%` }} aria-hidden />
                <span className="hfw-trim r" onPointerDown={(e) => drag(e, l, 'end')} aria-hidden />
              </div>
              {l.keyframes.map((k) => (
                <button
                  key={`${k.prop}${k.t}`}
                  className="hfw-key"
                  style={{ left: pct(l.start + k.t) }}
                  title={`${PROP_LABEL[k.prop]} · ${(l.start + k.t).toFixed(2)}s`}
                  aria-label={`Keyframe ${PROP_LABEL[k.prop]} at ${(l.start + k.t).toFixed(2)} seconds`}
                  onClick={(e) => {
                    e.stopPropagation();
                    p.onSelect(l.id);
                    p.onSeek(l.start + k.t);
                  }}
                />
              ))}
            </div>
          </div>
        ))}
        <span className="hfw-playhead body" style={{ left: `calc(var(--hfw-name) + (100% - var(--hfw-name)) * ${p.time / span})` }} aria-hidden />
      </div>
    </div>
  );
}

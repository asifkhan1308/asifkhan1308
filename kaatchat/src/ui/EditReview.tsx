import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { appLink, decodeReview, encodeFeedback, shareHistory, staleness, type ReviewComment, type ReviewPackage, type Staleness } from '../engine/review';
import { loadProject } from '../engine/persist';
import { ASPECTS } from '../engine/types';
import { Brand, Icon, fmtTime } from './bits';
import { regionName } from './PreviewNotes';
import { t, useLang } from '../i18n';

/* Reviewer page for a video edit (#/review/k1.<code>). The link carries the
 * edit but not the footage (videos stay on the creator's device), so the frame
 * is a placeholder that shows which clip plays, the titles and the caption
 * line. Reviewers pin comments to moments — and optionally a spot on the
 * frame — and send them back as a link that opens in the creator's editor. */

const NAME_KEY = 'kaatchat.reviewer';
const draftKey = (p: ReviewPackage) => `kaatchat.review.${p.projectId}.${p.n}`;
const ls = {
  get(k: string) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode: keep in memory */
    }
  },
};
const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const pct = (v: number, d: number) => `${d > 0 ? Math.min(100, Math.max(0, (v / d) * 100)) : 0}%`;

export default function EditReview({ code }: { code: string }) {
  useLang();
  const [pkg, setPkg] = useState<ReviewPackage | null>(null);
  const [err, setErr] = useState('');
  const [stale, setStale] = useState<Staleness>({ stale: false });
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [name, setName] = useState(() => ls.get(NAME_KEY) ?? '');
  const [draft, setDraft] = useState('');
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const [reply, setReply] = useState('');
  const [sendErr, setSendErr] = useState('');
  const [copied, setCopied] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    decodeReview(code)
      .then(async (p) => {
        if (!live) return;
        setPkg(p);
        document.title = `Review · ${p.projectName}`;
        try {
          const v = JSON.parse(ls.get(draftKey(p)) ?? '[]') as ReviewComment[];
          if (Array.isArray(v)) setComments(v);
        } catch {
          /* fresh start */
        }
        // Whether this link is out of date is known only where the edit lives
        // (the creator's own browser): newer links, or edits since.
        let rev: number | null = null;
        try {
          const { saved, autosave } = await loadProject(p.projectId);
          rev = Math.max(saved?.doc.updatedAt ?? 0, autosave?.doc.updatedAt ?? 0) || null;
        } catch {
          /* storage unavailable: no local copy to compare */
        }
        if (live) setStale(staleness(p, rev, shareHistory(p.projectId)));
      })
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [code]);

  const duration = pkg?.duration ?? 0;

  // Playback clock (there is no footage; the edit's structure plays in time).
  useEffect(() => {
    if (!playing || !duration) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setTime((x) => {
        if (x + dt >= duration) {
          setPlaying(false);
          return duration;
        }
        return x + dt;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, duration]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el.tagName)) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  const save = useCallback(
    (list: ReviewComment[]) => {
      setComments(list);
      setReply('');
      if (pkg) ls.set(draftKey(pkg), JSON.stringify(list));
    },
    [pkg],
  );

  const seek = (s: number) => {
    setPlaying(false);
    setTime(Math.min(duration, Math.max(0, s)));
  };

  const add = () => {
    if (!draft.trim()) return;
    setPlaying(false);
    ls.set(NAME_KEY, name.trim());
    const c: ReviewComment = { id: uid(), t: +time.toFixed(2), ...(spot ?? {}), text: draft.trim(), author: name.trim() || 'Reviewer', at: Date.now() };
    save([...comments, c].sort((a, b) => a.t - b.t));
    setDraft('');
    setSpot(null);
  };

  const send = async () => {
    if (!pkg || !comments.length) return;
    setSendErr('');
    try {
      const fb = await encodeFeedback({ projectId: pkg.projectId, projectName: pkg.projectName, rev: pkg.rev, n: pkg.n, comments });
      setReply(appLink(`/p/${pkg.projectId}/feedback/${fb}`));
    } catch (e) {
      setSendErr(e instanceof Error ? e.message : String(e));
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reply);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      (document.querySelector('.review-reply') as HTMLTextAreaElement | null)?.select();
    }
  };

  const now = useMemo(() => {
    if (!pkg) return null;
    const ci = pkg.clips.findIndex((c) => time >= c.start && time < c.start + c.dur);
    const clipIdx = ci >= 0 ? ci : time >= duration && pkg.clips.length ? pkg.clips.length - 1 : -1;
    return {
      clipIdx,
      titles: pkg.titles.filter((o) => time >= o.start && time < o.start + o.dur),
      line: pkg.transcript.find((l) => time >= l.start && time < l.end) ?? null,
    };
  }, [pkg, time, duration]);

  if (err)
    return (
      <div className="page">
        <div className="page-inner col">
          <Brand />
          <h1 className="review-error-title">{t('review.cantOpen')}</h1>
          <p className="note err" role="alert">
            {err}
          </p>
          <a className="btn" href="#/">
            Go to Kaatchat
          </a>
        </div>
      </div>
    );
  if (!pkg || !now) return <div className="page" aria-busy="true" />;

  const asp = ASPECTS[pkg.aspect];
  const clip = now.clipIdx >= 0 ? pkg.clips[now.clipIdx] : null;
  const fps = pkg.fps;
  const tc = fmtTime(time, true, fps);

  return (
    <div className="page review">
      <header className="review-head">
        <Brand />
        <h1 className="review-title ellipsis">{pkg.projectName}</h1>
        <span className="chip">{t('review.tag')}</span>
        <span className="faint tiny mono" data-testid="review-version">
          {t('share.version', { n: pkg.n, date: pkg.sharedAt ? new Date(pkg.sharedAt).toLocaleString() : '—' })}
        </span>
      </header>

      {stale.stale && (
        <p className="note warn review-stale" role="alert">
          <Icon name="alert" size={13} />{' '}
          {stale.reason === 'newer-link' ? t('review.newer', { latest: stale.latestN }) : t('review.stale', { n: pkg.n })}
        </p>
      )}

      <div className="review-main">
        <section className="review-stage" aria-label="Edit preview">
          <div
            ref={frameRef}
            className="review-frame"
            style={{ aspectRatio: `${asp.width} / ${asp.height}` }}
            role="button"
            tabIndex={0}
            aria-label={t('review.spot')}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setPlaying(false);
              setSpot({ x: +Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)).toFixed(3), y: +Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)).toFixed(3) });
            }}
          >
            <div className="review-placeholder">
              <Icon name="shield" size={18} />
              <b>{t('review.placeholder')}</b>
              {clip && (
                <span className="mono tiny" data-testid="review-clip">
                  Clip {now.clipIdx + 1} of {pkg.clips.length} · {clip.name} · from {fmtTime(clip.in, false, fps)}
                </span>
              )}
            </div>
            {now.titles.map((o, i) => (
              <span key={i} className="review-title-ov" style={{ left: `${o.x * 100}%`, top: `${o.y * 100}%` }}>
                {o.text}
              </span>
            ))}
            {pkg.captions.enabled && now.line && <span className="review-caption">{now.line.text}</span>}
            {comments
              .filter((c) => c.x !== undefined && Math.abs(c.t - time) < 0.75)
              .map((c) => (
                <span key={c.id} className="note-dot review-pin" style={{ left: `${c.x! * 100}%`, top: `${c.y! * 100}%` }} title={`${c.author}: ${c.text}`} aria-hidden />
              ))}
            {spot && <span className="note-dot review-pin review-spot" style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%` }} aria-hidden>+</span>}
          </div>
          <p className="faint tiny">{t('review.why')}</p>

          <div className="review-controls">
            <button className="btn icon" onClick={() => (time >= duration ? (setTime(0), setPlaying(true)) : setPlaying((p) => !p))} aria-label={playing ? 'Pause' : 'Play'}>
              <Icon name={playing ? 'pause' : 'play'} />
            </button>
            <input type="range" className="review-scrub" min={0} max={duration} step={1 / fps} value={time} aria-label="Playhead" onChange={(e) => seek(Number(e.target.value))} />
            <span className="timecode mono small">
              {tc} / {fmtTime(duration, true, fps)}
            </span>
          </div>

          <div className="review-tl" aria-label="Timeline">
            <Track label="Video" d={duration} items={pkg.clips.map((c, i) => ({ key: i, start: c.start, dur: c.dur, label: c.name, active: i === now.clipIdx, title: `${c.name} · ${fmtTime(c.dur)}${c.transition ? ` · ${c.transition}` : ''}` }))} onSeek={seek} />
            {pkg.titles.length > 0 && <Track label="Titles" d={duration} items={pkg.titles.map((o, i) => ({ key: i, start: o.start, dur: o.dur, label: o.text, title: o.text }))} onSeek={seek} />}
            {pkg.music.length > 0 && <Track label="Music" d={duration} items={pkg.music.map((m, i) => ({ key: i, start: m.start, dur: m.dur, label: m.name, title: m.name }))} onSeek={seek} />}
            <div className="review-track">
              <span className="review-track-label tiny faint">Notes</span>
              <div className="review-lane">
                {comments.map((c) => (
                  <button key={c.id} className="review-marker" style={{ left: pct(c.t, duration) }} title={`${fmtTime(c.t, true, fps)} · ${c.text}`} aria-label={`Comment at ${fmtTime(c.t, true, fps)}`} onClick={() => seek(c.t)} />
                ))}
              </div>
            </div>
            <span className="review-playhead" style={{ left: `calc(64px + (100% - 64px) * ${duration ? time / duration : 0})` }} aria-hidden />
          </div>

          {pkg.transcript.length > 0 && (
            <section className="review-transcript" aria-label={t('review.transcript')}>
              <h2 className="small">{t('review.transcript')}</h2>
              <ol>
                {pkg.transcript.map((l, i) => (
                  <li key={i} className={now.line === l ? 'on' : undefined}>
                    <button className="btn sm ghost mono" onClick={() => seek(l.start)}>
                      {fmtTime(l.start, false, fps)}
                    </button>
                    <span className="small">{l.text}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </section>

        <aside className="review-side card" aria-label="Comments">
          <h2 className="small">Comments</h2>
          <input className="input" placeholder={t('review.name')} aria-label={t('review.name')} value={name} onChange={(e) => setName(e.target.value)} />
          <textarea
            className="textarea"
            rows={3}
            aria-label="Comment"
            placeholder={t('review.comment', { time: tc })}
            value={draft}
            onFocus={() => setPlaying(false)}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                add();
              }
            }}
          />
          <p className="faint tiny">
            {spot ? (
              <>
                Pointing at {regionName(spot.x, spot.y)}.{' '}
                <button className="linkish" onClick={() => setSpot(null)}>
                  Clear
                </button>
              </>
            ) : (
              t('review.spot')
            )}
          </p>
          <button className="btn primary" onClick={add} disabled={!draft.trim()}>
            {t('review.add', { time: tc })}
          </button>

          <ol className="review-list" aria-label="Your comments">
            {comments.length === 0 && <li className="faint small">{t('review.none')}</li>}
            {comments.map((c) => (
              <li key={c.id}>
                <button className="btn sm ghost mono" onClick={() => seek(c.t)}>
                  {fmtTime(c.t, false, fps)}
                </button>
                <span className="small">
                  <b>{c.author}</b> {c.text}
                  {c.x !== undefined && <span className="faint"> · {regionName(c.x, c.y!)}</span>}
                </span>
                <button className="btn sm ghost icon" aria-label="Delete comment" onClick={() => save(comments.filter((x) => x.id !== c.id))}>
                  <Icon name="x" size={12} />
                </button>
              </li>
            ))}
          </ol>

          <button className="btn primary" onClick={() => void send()} disabled={!comments.length}>
            {t('review.send')} ({comments.length})
          </button>
          {sendErr && (
            <p className="note err" role="alert">
              {sendErr}
            </p>
          )}
          {reply && (
            <>
              <p className="small">{t('review.sendHelp')}</p>
              <textarea className="textarea mono tiny review-reply" aria-label="Feedback link" readOnly rows={3} value={reply} onFocus={(e) => e.currentTarget.select()} />
              <button className="btn" onClick={() => void copy()}>
                <Icon name="link" size={14} /> {copied ? t('share.copied') : t('share.copy')}
              </button>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

function Track(p: { label: string; d: number; items: { key: number; start: number; dur: number; label: string; title: string; active?: boolean }[]; onSeek: (t: number) => void }) {
  return (
    <div className="review-track">
      <span className="review-track-label tiny faint">{p.label}</span>
      <div className="review-lane">
        {p.items.map((it) => (
          <button
            key={it.key}
            className={`review-block${it.active ? ' on' : ''}`}
            style={{ left: pct(it.start, p.d), width: pct(it.dur, p.d) }}
            title={it.title}
            onClick={() => p.onSeek(it.start)}
          >
            <span className="ellipsis tiny">{it.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

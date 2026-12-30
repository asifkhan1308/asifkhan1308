import { useEffect, useState } from 'react';
import type { EditorSession } from '../app/session';
import { appLink, buildPackage, encodeReview, LONG_LINK, nextVersion, recordShare, shareHistory } from '../engine/review';
import { Dialog, Icon, fmtTime } from './bits';
import { t } from '../i18n';
import { PasteReviewLink } from './PasteReviewLink';
import type { PreviewNote } from './PreviewNotes';

/* "Share for review": a link that opens a read-only page with the edit's
 * structure (cuts, titles, captions, transcript) where a reviewer pins comments
 * to moments and sends them back as a link. Footage never leaves this device. */
export function ShareDialog({ session, onClose }: { session: EditorSession; onClose: () => void }) {
  const [link, setLink] = useState('');
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  const project = session.store.project;
  const doc = session.store.doc;
  const [meta] = useState(() => {
    const rev = project.updatedAt;
    return { rev, n: nextVersion(shareHistory(project.id), rev), at: Date.now() };
  });

  useEffect(() => {
    let live = true;
    encodeReview(buildPackage(doc, session.store.index, { projectId: project.id, rev: meta.rev, n: meta.n, sharedAt: meta.at }))
      .then((code) => {
        if (!live) return;
        recordShare(project.id, { n: meta.n, rev: meta.rev, at: meta.at });
        setLink(appLink(`/review/${code}`));
      })
      .catch((e) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [doc, session, project.id, meta]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked (permissions / insecure context): select it instead.
      (document.querySelector('.share-link') as HTMLTextAreaElement | null)?.select();
    }
  };

  return (
    <Dialog
      title={t('share.title')}
      onClose={onClose}
      footer={
        <>
          <button className="btn primary" onClick={() => void copy()} disabled={!link}>
            <Icon name="link" size={14} /> {copied ? t('share.copied') : t('share.copy')}
          </button>
        </>
      }
    >
      <p className="small">{t('share.lead', { name: doc.projectName })}</p>
      <p className="note">
        <Icon name="shield" size={13} /> {t('share.local')}
      </p>
      {err ? (
        <p className="note err" role="alert">
          {err}
        </p>
      ) : (
        <textarea
          className="textarea mono tiny share-link"
          aria-label="Review link"
          readOnly
          rows={4}
          value={link || t('share.preparing')}
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
      <p className="faint tiny mono" data-testid="share-meta">
        {t('share.version', { n: meta.n, date: new Date(meta.at).toLocaleString() })}
        {link && ` · ${(link.length / 1000).toFixed(1)} K characters`}
      </p>
      {link.length > LONG_LINK && <p className="note warn">{t('share.long')}</p>}
      <PasteReviewLink onOpen={onClose} />
    </Dialog>
  );
}

export interface ImportedFeedback {
  who: string;
  added: number;
  notes: PreviewNote[];
  /** Version the reviewer saw, when the edit has changed since. */
  staleN?: number;
}

/** Lists comments that just came back from a reviewer. */
export function FeedbackDialog({ fb, fps, onSeek, onShow, onClose }: { fb: ImportedFeedback; fps: number; onSeek: (t: number) => void; onShow: () => void; onClose: () => void }) {
  return (
    <Dialog
      title={t('share.feedbackTitle', { who: fb.who })}
      onClose={onClose}
      footer={
        <>
          <button className="btn primary" onClick={onShow}>
            {t('share.showOnPreview')}
          </button>
        </>
      }
    >
      <p className="small">{t('share.feedbackAdded', { n: fb.added })}</p>
      {fb.staleN !== undefined && (
        <p className="note warn" role="status">
          {t('share.feedbackStale', { n: fb.staleN })}
        </p>
      )}
      <ol className="feedback-list" aria-label="Reviewer comments">
        {fb.notes.map((n) => (
          <li key={n.id}>
            <button type="button" className="btn sm ghost mono" onClick={() => onSeek(n.t)}>
              {fmtTime(n.t, true, fps)}
            </button>
            <span className="small">
              <b>{n.author}</b> {n.text}
            </span>
          </li>
        ))}
      </ol>
    </Dialog>
  );
}

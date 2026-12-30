import { useState } from 'react';
import { isDesktop } from '../platform/desktop';
import { reviewRoute } from '../platform/links';
import { t } from '../i18n';

/** Desktop only: a reviewer's reply is a web link, which cannot open this app by itself. */
export function PasteReviewLink({ onOpen }: { onOpen: () => void }) {
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  if (!isDesktop) return null;
  return (
    <form
      className="col"
      style={{ gap: 6, marginTop: 12 }}
      onSubmit={(e) => {
        e.preventDefault();
        const route = reviewRoute(text);
        if (!route) return setBad(true);
        onOpen();
        location.hash = route;
      }}
    >
      <label className="small" htmlFor="paste-review">
        {t('share.paste')}
      </label>
      <div className="row" style={{ gap: 8 }}>
        <input id="paste-review" className="input" style={{ flex: 1, minWidth: 0 }} value={text} onChange={(e) => (setText(e.target.value), setBad(false))} />
        <button className="btn" type="submit" disabled={!text.trim()}>
          {t('share.pasteOpen')}
        </button>
      </div>
      {bad && (
        <p className="note err" role="alert">
          {t('share.pasteBad')}
        </p>
      )}
    </form>
  );
}

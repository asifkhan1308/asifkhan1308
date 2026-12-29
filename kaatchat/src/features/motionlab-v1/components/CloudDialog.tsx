import { useCallback, useEffect, useState } from 'react';
import { t, useLang } from '../../../i18n';
import { say } from '../say';
import { isDesktop } from '../../../platform/desktop';
import { WEB_EDITOR } from '../../../platform/links';
import { useShallow } from 'zustand/react/shallow';
import { useV1 } from '../store';
import { useCloud } from '../cloud/useCloud';
import { cloudConfig, setCloudConfig, validConfig, type CloudMember, type CloudRow } from '../cloud/backend';

/* V2 Cloud: sign in, save the open project to the cloud, open cloud
 * projects (yours and shared with you), share by email. Media files stay on
 * each device — the cloud holds layers, keyframes and settings. */
export default function CloudDialog({ onClose }: { onClose: () => void }) {
  useLang();
  const c = useCloud(useShallow((s) => ({ configured: s.configured, kind: s.kind, user: s.user, busy: s.busy, error: s.error, link: s.link })));
  const projectName = useV1((s) => s.project.name);
  const [rows, setRows] = useState<CloudRow[]>([]);
  const [members, setMembers] = useState<CloudMember[]>([]);

  const refresh = useCallback(async () => {
    const cl = useCloud.getState();
    if (!cl.user) return;
    setRows(await cl.list());
    setMembers(cl.link?.role === 'owner' ? await cl.members() : []);
  }, []);

  useEffect(() => { void useCloud.getState().init(); }, []);
  useEffect(() => { void refresh(); }, [c.user, c.link?.cloudId, c.link?.updatedAt, refresh]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal v1-cloud" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Cloud">
        <div className="modal-header">
          <h2>{say('Cloud', 'क्लाउड', 'Cloud')}</h2>
          <button className="btn-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="modal-content">
          {c.error && <div className="v1-gen-err" role="alert">{c.error}</div>}
          {!c.configured ? <Setup /> : !c.user ? <SignIn kind={c.kind} /> : (
            <>
              <div className="v1-cloud-who">
                <span>{say('Signed in as', 'साइन इन:', 'Signed in as')} <b>{c.user.email}</b>{c.kind === 'memory' && <span className="v1-cloud-badge">{say('demo · this browser only', 'डेमो · सिर्फ़ इस ब्राउज़र में', 'demo · sirf is browser mein')}</span>}</span>
                <button type="button" className="btn-ghost" onClick={() => void useCloud.getState().signOut()}>{t('studio.cloud.signOut')}</button>
              </div>

              <section className="v1-cloud-section" aria-label="This project">
                <h3>{say('This project', 'यह प्रोजेक्ट', 'Yeh project')} · {projectName}</h3>
                <p className="v1-cloud-note">
                  {!c.link ? say('Only on this device.', 'सिर्फ़ इस डिवाइस पर।', 'Sirf is device par.')
                    : c.link.role === 'viewer' ? say('Shared with you to view — you can open it, not save it.', 'आपके साथ देखने के लिए शेयर किया गया — आप इसे खोल सकते हैं, सेव नहीं कर सकते।', 'Aapke saath dekhne ke liye share kiya gaya — aap ise khol sakte hain, save nahi kar sakte.')
                    : `${say('In the cloud · last saved', 'क्लाउड में · आख़िरी बार सेव', 'Cloud mein · last saved')} ${new Date(c.link.updatedAt).toLocaleString()}.`}
                </p>
                {c.link?.role !== 'viewer' && (
                  <button type="button" className="btn-primary" disabled={c.busy} onClick={() => void useCloud.getState().save()}>
                    {c.link ? t('studio.cloud.saveNow') : t('studio.cloud.save')}
                  </button>
                )}
                {c.link?.role === 'owner' && <Share members={members} onChange={refresh} />}
              </section>

              <section className="v1-cloud-section" aria-label="Cloud projects">
                <h3>{t('studio.cloud.projects')}</h3>
                {rows.length === 0 ? <p className="v1-cloud-note">{say('Nothing yet. Projects you save, or that people share with you, show up here.', 'अभी कुछ नहीं। आप जो प्रोजेक्ट सेव करेंगे, या लोग आपके साथ शेयर करेंगे, वे यहाँ दिखेंगे।', 'Abhi kuch nahi. Aap jo projects save karoge, ya log aapke saath share karenge, woh yahan dikhenge.')}</p> : (
                  <ul className="v1-cloud-list">
                    {rows.map((r) => (
                      <li key={r.id} className={c.link?.cloudId === r.id ? 'current' : ''}>
                        <div className="v1-cloud-row-main">
                          <b>{r.name}</b>
                          <span className="v1-cloud-note">
                            {r.owner ? say('Yours', 'आपका', 'Aapka') : `${say('Shared by', 'शेयर करने वाले:', 'Shared by')} ${r.ownerEmail} · ${r.role}`} · {say('saved', 'सेव', 'saved')} {new Date(r.updatedAt).toLocaleString()} {say('by', '·', 'by')} {r.updatedBy}
                          </span>
                        </div>
                        <button type="button" className="btn-ghost" disabled={c.busy} onClick={async () => { if (await useCloud.getState().open(r.id)) onClose(); }}>{t('studio.cloud.open')}</button>
                        {r.owner && (
                          <button type="button" className="btn-ghost" disabled={c.busy}
                            onClick={async () => { if (confirm(say(`Delete “${r.name}” from the cloud for everyone? Copies on devices stay.`, `“${r.name}” को सबके लिए क्लाउड से मिटाएँ? डिवाइस पर रखी कॉपियाँ बनी रहेंगी।`, `“${r.name}” ko sabke liye cloud se delete karein? Devices par rakhi copies rahengi.`)) && await useCloud.getState().remove(r.id)) void refresh(); }}>
                            {t('studio.cloud.delete')}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <p className="v1-cloud-note">{say('Imported video, audio and images stay on each device; a collaborator sees a placeholder until they add the same file.', 'इम्पोर्ट किए गए वीडियो, ऑडियो और इमेज हर डिवाइस पर ही रहते हैं; साथी को तब तक खाली जगह दिखती है जब तक वह वही फ़ाइल न जोड़े।', 'Import kiye gaye video, audio aur images har device par hi rehte hain; collaborator ko placeholder dikhta hai jab tak woh wahi file na jode.')}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function SignIn({ kind }: { kind: string | null }) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const busy = useCloud((s) => s.busy);
  // Sign-in links and Google come back to a web address, which cannot reach the desktop app.
  if (isDesktop && kind !== 'memory')
    return (
      <section className="v1-cloud-section">
        <p className="v1-cloud-note">{say('Cloud projects work in the web editor for now; signing in is not available in the desktop app yet. Everything else here works without an account.', 'क्लाउड प्रोजेक्ट अभी वेब एडिटर में चलते हैं; डेस्कटॉप ऐप में साइन इन अभी उपलब्ध नहीं है। बाकी सब कुछ बिना खाते के चलता है।', 'Cloud projects abhi web editor mein chalte hain; desktop app mein sign in abhi available nahi hai. Baaki sab bina account ke chalta hai.')}</p>
        <a className="btn-primary" href={`${WEB_EDITOR}#/studio`} target="_blank" rel="noreferrer">{say('Open the web editor', 'वेब एडिटर खोलें', 'Web editor kholo')}</a>
      </section>
    );
  return (
    <form className="v1-cloud-section" onSubmit={async (e) => {
      e.preventDefault();
      const r = await useCloud.getState().signInWithEmail(email);
      if (r === 'link-sent') setSent(true);
    }}>
      <h3>{say('Sign in to save projects to the cloud and work together', 'प्रोजेक्ट क्लाउड में सेव करने और साथ काम करने के लिए साइन इन करें', 'Projects cloud mein save karne aur saath kaam karne ke liye sign in karo')}</h3>
      {sent ? (
        <p className="v1-cloud-note" role="status">{say(`Check ${email} — click the link in the email to finish signing in. You can close this tab’s dialog meanwhile.`, `${email} देखें — साइन इन पूरा करने के लिए ईमेल में दिए लिंक पर क्लिक करें। तब तक यह डायलॉग बंद कर सकते हैं।`, `${email} check karo — sign in poora karne ke liye email mein diye link par click karo. Tab tak yeh dialog band kar sakte ho.`)}</p>
      ) : (
        <>
          <input className="text-input" type="email" required placeholder="you@example.com" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <button type="submit" className="btn-primary" disabled={busy}>{kind === 'memory' ? t('studio.cloud.signIn') : t('studio.cloud.emailLink')}</button>
          {kind !== 'memory' && (
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => void useCloud.getState().signInWithGoogle()}>{t('studio.cloud.google')}</button>
          )}
        </>
      )}
      <ResetLink />
    </form>
  );
}

function Share({ members, onChange }: { members: CloudMember[]; onChange: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<CloudMember['role']>('editor');
  const busy = useCloud((s) => s.busy);
  return (
    <div className="v1-cloud-share">
      <form onSubmit={async (e) => {
        e.preventDefault();
        if (await useCloud.getState().share(email, role)) { setEmail(''); onChange(); }
      }}>
        <input className="text-input" type="email" required placeholder="collaborator@example.com" aria-label="Share with email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <select aria-label="Access" value={role} onChange={(e) => setRole(e.target.value as CloudMember['role'])}>
          <option value="editor">{say('Can edit', 'बदल सकते हैं', 'Edit kar sakte hain')}</option>
          <option value="viewer">{say('Can view', 'देख सकते हैं', 'Dekh sakte hain')}</option>
        </select>
        <button type="submit" className="btn-ghost" disabled={busy}>{t('studio.cloud.share')}</button>
      </form>
      {members.length > 0 && (
        <ul className="v1-cloud-members" aria-label="People with access">
          {members.map((m) => (
            <li key={m.email}>
              <span>{m.email} · {m.role === 'editor' ? say('can edit', 'बदल सकते हैं', 'edit kar sakte hain') : say('can view', 'देख सकते हैं', 'dekh sakte hain')}</span>
              <button type="button" className="btn-ghost" aria-label={`Remove ${m.email}`} disabled={busy}
                onClick={async () => { if (await useCloud.getState().unshare(m.email)) onChange(); }}>{say('Remove', 'हटाएँ', 'Hatao')}</button>
            </li>
          ))}
        </ul>
      )}
      <p className="v1-cloud-note">{say('They sign in with that email and find it under Cloud projects. Saves show up for everyone live.', 'वे उसी ईमेल से साइन इन करके इसे क्लाउड प्रोजेक्ट में पाएँगे। हर सेव सबको तुरंत दिखता है।', 'Woh usi email se sign in karke ise Cloud projects mein paayenge. Har save sabko turant dikhta hai.')}</p>
    </div>
  );
}

function Setup() {
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const connect = (cfg: { url: string; key: string }) => {
    const bad = validConfig(cfg);
    if (bad) { setErr(bad); return; }
    setCloudConfig(cfg);
    void useCloud.getState().init();
  };
  return (
    <form className="v1-cloud-section" onSubmit={(e) => { e.preventDefault(); connect({ url: url.trim(), key: key.trim() }); }}>
      <h3>{say('Connect Studio Cloud', 'Studio Cloud जोड़ें', 'Studio Cloud connect karo')}</h3>
      <p className="v1-cloud-note">
        {say('Studio Cloud runs on a free Supabase project. Paste its Project URL and publishable key (Supabase → Project Settings → API). See docs/CLOUD.md for the one-time setup.',
          'Studio Cloud एक मुफ़्त Supabase प्रोजेक्ट पर चलता है। उसका Project URL और publishable key चिपकाएँ (Supabase → Project Settings → API)। एक बार के सेटअप के लिए docs/CLOUD.md देखें।',
          'Studio Cloud ek free Supabase project par chalta hai. Uska Project URL aur publishable key paste karo (Supabase → Project Settings → API). Ek baar ke setup ke liye docs/CLOUD.md dekho.')}
      </p>
      {err && <div className="v1-gen-err" role="alert">{err}</div>}
      <input className="text-input" placeholder="https://xxxx.supabase.co" aria-label="Project URL" value={url} onChange={(e) => setUrl(e.target.value)} />
      <input className="text-input" placeholder="sb_publishable_… or anon key" aria-label="Publishable key" value={key} onChange={(e) => setKey(e.target.value)} />
      <button type="submit" className="btn-primary">{say('Connect', 'जोड़ें', 'Connect')}</button>
      <button type="button" className="btn-ghost" onClick={() => connect({ url: 'memory:', key: '' })}>{say('Try the demo (this browser only)', 'डेमो आज़माएँ (सिर्फ़ इस ब्राउज़र में)', 'Demo try karo (sirf is browser mein)')}</button>
    </form>
  );
}

function ResetLink() {
  if (!cloudConfig()) return null;
  return (
    <button type="button" className="btn-link v1-cloud-reset" onClick={() => { setCloudConfig(null); void useCloud.getState().init(); }}>
      {say('Change cloud connection', 'क्लाउड कनेक्शन बदलें', 'Cloud connection badlo')}
    </button>
  );
}

import { useEffect } from 'react';
import { t, useLang, type Lang, type StringKey } from '../../../i18n';

/* Every shortcut and gesture in one place (press ? in the editor). Keep in
 * sync with the handlers in MotionLabV1.tsx, Timeline.tsx and CanvasHandles. */
const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
const GROUPS: Array<{ title: string; rows: Array<[string, string]> }> = [
  {
    title: 'Playback',
    rows: [
      ['Space', 'Play / pause'],
      ['Home / End', 'Jump to start / end'],
      ['← / →', 'Previous / next frame'],
      ['⇧ ← / ⇧ →', 'Back / forward 10 frames'],
      ['M', 'Add a marker at the playhead (double-click to rename)'],
      ['B / N', 'Work area start / end at the playhead (loops playback; export can use it)'],
    ],
  },
  {
    title: 'Layers',
    rows: [
      ['Shift / ' + mod + '-click', 'Add or remove from the selection'],
      [mod + ' A', 'Select all'],
      ['Esc', 'Clear the selection'],
      ['Delete', 'Delete selected'],
      [mod + ' D', 'Duplicate selected'],
      [mod + ' C / ' + mod + ' V', 'Copy / paste (keyframes at the playhead, else layers)'],
      ['K', 'Split the selected clip at the playhead'],
      ['Double-click name', 'Rename'],
      ['Drag name', 'Restack'],
    ],
  },
  {
    title: 'Canvas',
    rows: [
      ['Drag', 'Move (snaps to the frame and other layers)'],
      ['Alt + drag', 'Move without snapping'],
      ['Alt + arrows', 'Nudge the selection 1 px (add Shift for 10 px)'],
      ['Corner / edge handles', 'Scale · top knob rotates'],
    ],
  },
  {
    title: 'Timeline',
    rows: [
      [mod + ' + scroll', 'Zoom around the cursor'],
      ['Drag clip / edges', 'Move / trim (snaps; Alt to bypass)'],
      ['Drag a diamond', 'Move keyframes'],
    ],
  },
  {
    title: 'Project',
    rows: [
      [mod + ' Z / ' + mod + ' ⇧ Z', 'Undo / redo'],
      [mod + ' S', 'Save'],
      [mod + ' N', 'New project'],
      ['?', 'This sheet'],
    ],
  },
];

/* Descriptions in Hindi and Hinglish (English is the key). Missing → English. */
const DESC: Record<string, { hi: string; hinglish: string }> = {
  'Play / pause': { hi: 'चलाएँ / रोकें', hinglish: 'Play / pause karo' },
  'Jump to start / end': { hi: 'शुरुआत / अंत पर जाएँ', hinglish: 'Shuru / end par jao' },
  'Previous / next frame': { hi: 'पिछला / अगला फ़्रेम', hinglish: 'Pichhla / agla frame' },
  'Back / forward 10 frames': { hi: '10 फ़्रेम पीछे / आगे', hinglish: '10 frame peeche / aage' },
  'Add a marker at the playhead (double-click to rename)': { hi: 'प्लेहेड पर मार्कर जोड़ें (नाम बदलने के लिए डबल-क्लिक)', hinglish: 'Playhead par marker jodo (naam badalne ke liye double-click)' },
  'Work area start / end at the playhead (loops playback; export can use it)': { hi: 'प्लेहेड पर वर्क एरिया की शुरुआत / अंत (प्लेबैक इसी में दोहराता है; एक्सपोर्ट भी इसे ले सकता है)', hinglish: 'Playhead par work area ka start / end (playback isi mein loop hota hai; export bhi ise le sakta hai)' },
  'Add or remove from the selection': { hi: 'चयन में जोड़ें या हटाएँ', hinglish: 'Selection mein jodo ya hatao' },
  'Select all': { hi: 'सब चुनें', hinglish: 'Sab select karo' },
  'Clear the selection': { hi: 'चयन हटाएँ', hinglish: 'Selection hatao' },
  'Delete selected': { hi: 'चुने हुए मिटाएँ', hinglish: 'Selected ko delete karo' },
  'Duplicate selected': { hi: 'चुने हुए की कॉपी बनाएँ', hinglish: 'Selected ki copy banao' },
  'Copy / paste (keyframes at the playhead, else layers)': { hi: 'कॉपी / पेस्ट (प्लेहेड पर कीफ़्रेम, वरना लेयर)', hinglish: 'Copy / paste (playhead par keyframes, warna layers)' },
  'Split the selected clip at the playhead': { hi: 'चुनी हुई क्लिप को प्लेहेड पर काटें', hinglish: 'Selected clip ko playhead par kaato' },
  'Rename': { hi: 'नाम बदलें', hinglish: 'Naam badlo' },
  'Restack': { hi: 'क्रम बदलें', hinglish: 'Order badlo' },
  'Move (snaps to the frame and other layers)': { hi: 'खिसकाएँ (फ़्रेम और दूसरी लेयर से चिपकता है)', hinglish: 'Move karo (frame aur doosri layers se snap hota hai)' },
  'Move without snapping': { hi: 'बिना चिपके खिसकाएँ', hinglish: 'Bina snap ke move karo' },
  'Nudge the selection 1 px (add Shift for 10 px)': { hi: 'चयन को 1 px खिसकाएँ (10 px के लिए Shift भी दबाएँ)', hinglish: 'Selection ko 1 px khiskao (10 px ke liye Shift bhi dabao)' },
  'Scale · top knob rotates': { hi: 'आकार बदलें · ऊपर का नॉब घुमाता है', hinglish: 'Size badlo · upar wala knob ghumata hai' },
  'Zoom around the cursor': { hi: 'कर्सर के आसपास ज़ूम', hinglish: 'Cursor ke aas-paas zoom' },
  'Move / trim (snaps; Alt to bypass)': { hi: 'खिसकाएँ / ट्रिम करें (चिपकता है; रोकने के लिए Alt)', hinglish: 'Move / trim karo (snap hota hai; rokne ke liye Alt)' },
  'Move keyframes': { hi: 'कीफ़्रेम खिसकाएँ', hinglish: 'Keyframes move karo' },
  'Undo / redo': { hi: 'पूर्ववत / फिर से करें', hinglish: 'Undo / redo' },
  'Save': { hi: 'सेव करें', hinglish: 'Save karo' },
  'New project': { hi: 'नया प्रोजेक्ट', hinglish: 'Naya project' },
  'This sheet': { hi: 'यह सूची', hinglish: 'Yeh list' },
};
const KEYS: Record<string, { hi: string; hinglish: string }> = {
  'Double-click name': { hi: 'नाम पर डबल-क्लिक', hinglish: 'Naam par double-click' },
  'Drag name': { hi: 'नाम खींचें', hinglish: 'Naam drag karo' },
  'Drag': { hi: 'खींचें', hinglish: 'Drag' },
  'Alt + drag': { hi: 'Alt + खींचें', hinglish: 'Alt + drag' },
  'Alt + arrows': { hi: 'Alt + तीर', hinglish: 'Alt + arrows' },
  'Corner / edge handles': { hi: 'कोने / किनारे के हैंडल', hinglish: 'Corner / edge handles' },
  'Drag clip / edges': { hi: 'क्लिप / किनारे खींचें', hinglish: 'Clip / edges drag karo' },
  'Drag a diamond': { hi: 'डायमंड खींचें', hinglish: 'Diamond drag karo' },
};
const say = (map: typeof DESC, text: string, lang: Lang) => (lang === 'en' ? text : map[text]?.[lang] ?? text);

export default function ShortcutsSheet({ onClose }: { onClose: () => void }) {
  const lang = useLang();
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal v1-keys" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Keyboard shortcuts">
        <div className="modal-header">
          <h2>{t('studio.label.shortcuts-gestures')}</h2>
          <button className="btn-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="modal-content v1-keys-grid">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <h3>{t(`studio.label.${g.title.toLowerCase()}` as StringKey)}</h3>
              <dl>
                {g.rows.map(([k, v]) => (
                  <div key={k} className="v1-keys-row"><dt><kbd>{say(KEYS, k, lang)}</kbd></dt><dd>{say(DESC, v, lang)}</dd></div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

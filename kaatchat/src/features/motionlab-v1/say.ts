import { getLang } from '../../i18n';

/** Inline translation for longer Studio sentences: English, Hindi, Hinglish.
 *  Components still call useLang() so they re-render when the language changes. */
export function say(en: string, hi: string, hinglish: string): string {
  const l = getLang();
  return l === 'hi' ? hi : l === 'hinglish' ? hinglish : en;
}

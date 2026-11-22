import '../i18n/ns/accueil';
import { i18n } from '../i18n';
import fr from '../i18n/fr/accueil.json';

/** Plan §3.4, verbatim: shown in the switch dialog and once per device before the first conversation. */
export const NOTICE_TITLE = fr.voice.noticeTitle;
export const NOTICE_BODY = fr.voice.noticeBody;
export const MIC_REFUSED = fr.voice.error.refused;
export const MIC_MISSING = fr.voice.error.missing;

export function startErrorMessage(code: string): string {
  const key = code as keyof typeof fr.voice.start;
  return Object.hasOwn(fr.voice.start, key) ? i18n.t(`accueil:voice.start.${key}`) : i18n.t('accueil:voice.error.unavailable');
}

export function endReasonMessage(reason: string): string | null {
  if (reason === 'user_stop') return null;
  const key = reason as keyof typeof fr.voice.end;
  return Object.hasOwn(fr.voice.end, key) ? i18n.t(`accueil:voice.end.${key}`) : i18n.t('accueil:voice.error.unavailable');
}

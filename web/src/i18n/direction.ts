// Text direction and UI language ('fr' LTR, 'ar' RTL). ?rtl=1 still forces RTL for checks.
import { readPref, writePref } from '../lib/prefs';

export type Dir = 'ltr' | 'rtl';
export type AppLanguage = 'fr' | 'ar';

export const LANG_PREF_KEY = 'lang';

const isAppLanguage = (v: unknown): v is AppLanguage => v === 'ar' || v === 'fr';

export function directionFromSearch(search: string): Dir {
  const params = new URLSearchParams(search);
  return params.get('rtl') === '1' || params.get('lang') === 'ar' ? 'rtl' : 'ltr';
}

export function languageFromSearch(search: string): AppLanguage | null {
  const v = new URLSearchParams(search).get('lang');
  return isAppLanguage(v) ? v : null;
}

export function storedLanguage(): AppLanguage | null {
  return readPref<AppLanguage | null>(`ui.lang`, null, (v): v is AppLanguage | null => v === null || isAppLanguage(v));
}

export function saveLanguage(lng: AppLanguage): void {
  writePref(`ui.lang`, lng);
}

export function initialLanguage(search: string, languages: readonly string[] = typeof navigator === 'undefined' ? [] : navigator.languages): AppLanguage {
  const browserLanguage = languages.map((tag) => tag.toLowerCase().split('-')[0]).find(isAppLanguage);
  return languageFromSearch(search) ?? storedLanguage() ?? browserLanguage ?? 'fr';
}

export function directionFor(lng: AppLanguage, search = ''): Dir {
  return lng === 'ar' || new URLSearchParams(search).get('rtl') === '1' ? 'rtl' : 'ltr';
}

export function applyDirection(doc: Document, search: string, lng?: AppLanguage): Dir {
  const dir = lng ? directionFor(lng, search) : directionFromSearch(search);
  doc.documentElement.dir = dir;
  if (lng) doc.documentElement.lang = lng;
  return dir;
}

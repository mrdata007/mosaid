// Light / dark theme preference (default: light, so shared shop and office screens stay consistent).
// Persisted via lib/prefs.ts; sets data-theme="dark" on <html> when dark mode is active.
import { readPref, writePref } from './prefs';

export type Theme = 'light' | 'dark';

const isTheme = (v: unknown): v is Theme => v === 'light' || v === 'dark';

export function readTheme(): Theme {
  return readPref<Theme>(`mosaid.theme`, 'light', isTheme);
}

export function applyTheme(doc: Document, theme: Theme = readTheme()): Theme {
  if (theme === 'dark') doc.documentElement.setAttribute('data-theme', 'dark');
  else doc.documentElement.removeAttribute('data-theme');
  return theme;
}

export function setTheme(doc: Document, theme: Theme): Theme {
  writePref(`mosaid.theme`, theme);
  return applyTheme(doc, theme);
}

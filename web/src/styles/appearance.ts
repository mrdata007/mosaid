import { readPref, writePref } from '../lib/prefs';

type Theme = 'light' | 'dark';
const media = '(prefers-color-scheme: dark)';
const savedTheme = () => readPref<Theme | null>(`ui.theme`, null, (v): v is Theme | null => v === null || v === 'light' || v === 'dark');
export const currentTheme = (): Theme => savedTheme() ?? (window.matchMedia?.(media).matches ? 'dark' : 'light');
export function applyAppearance() {
  document.documentElement.dataset.theme = currentTheme();
}
export function selectTheme(theme: Theme) {
  writePref(`ui.theme`, theme);
  document.documentElement.dataset.theme = theme;
}
export function startAppearance() {
  applyAppearance();
  window.matchMedia?.(media).addEventListener('change', applyAppearance);
}

// Mosaid's own app tile icons (plan W10c-5; drawn by the designer in design/icons/apps/, copied here).
// Odoo's icons are never used. An app gets its icon by its id (file name); apps without one keep the
// generic glyph, and stub tiles of the replica build keep the neutral placeholder (W10c ruling).
const files = import.meta.glob<string>('./icons/*.svg', { eager: true, query: '?url', import: 'default' });

export const APP_ICON_URLS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(files).map(([path, url]) => [path.replace(/^.*\/(.+)\.svg$/, '$1'), url]),
);

/** The drawn icon of an app (by app id), or null when it has none yet. */
export const appIconUrl = (appId: string): string | null => APP_ICON_URLS[appId] ?? null;

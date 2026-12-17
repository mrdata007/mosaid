// Global search, "Pages" group: typing a page name opens that page. No API call: the pages are the menu entries the
// person can open (the SAME rule as the navbar: visibleApps + visibleMenu, so permissions, the plan lock and the
// hidden finance-agent entries behave exactly as in the menu). Matched on the translated menu label, accent- and
// case-insensitive, plus a few alias words per page (what people call it, not what the menu says).
import { visibleApps, visibleMenu, type AppDef, type LabelKey, type MenuNode } from '../apps/registry';

// A blank search offers common destinations, in this order, from the same filtered menu.
const SHORTCUTS = ['verification/attente', 'parametres/utilisateurs', 'ventes/devis', 'achats/demandes', 'contacts/contacts', 'documents/documents'];

/** Pages shown at most. */
export const PAGE_LIMIT = 8;

/** Extra words per page, keyed by "<app>/<action>" (registry ids). Short on purpose. */
export const PAGE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  'contacts/classement': [
    'étiquettes de contact', 'civilités', "secteurs d'activité", 'pays', 'états', 'régions', 'groupes de pays', 'banques', 'BIC', 'SWIFT',
    'وسوم جهات الاتصال', 'الألقاب', 'قطاعات النشاط', 'البلدان', 'الجهات', 'الولايات', 'الدول', 'مجموعات الدول', 'مجموعات البلدان', 'البنوك',
  ],
  'inventaire/ajustements': ['compter', 'compter le stock', 'compter une zone', 'عدّ المخزون', 'جرد المخزون'],
  'comptabilite/cheques-emis': ['chèque', 'cheque', 'chq', 'LCN', 'effet', 'شيك'],
  'comptabilite/carnets': ['chèques', 'chèque', 'cheque', 'chq', 'LCN', 'effet', 'carnet', 'شيك'],
};

export interface PageHit {
  /** "<app>/<action>" */
  id: string;
  title: string;
  /** The app's name, next to the title. */
  detail: string;
  to: string;
}

/** Lower case, accents and Arabic marks removed: "Chèque" and "cheque" compare equal. */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ًͯ-ٰٟـ]/g, '').toLowerCase();
}

function leaves(nodes: readonly MenuNode[]): MenuNode[] {
  return nodes.flatMap((n) => (n.action ? [n] : leaves(n.children ?? [])));
}

/**
 * Pages matching `text` (null for shortcuts, otherwise at least SEARCH_MIN characters). `hiddenFor` gives the menu's extra hidden
 * actions per app (the finance-agent switch); `label` translates a registry key in the current language.
 */
export function findPages(
  apps: readonly AppDef[],
  granted: ReadonlySet<string>,
  text: string | null,
  label: (key: LabelKey) => string,
  hiddenFor: (appId: string) => ReadonlySet<string>,
  stubs = false,
): PageHit[] {
  const q = text === null ? null : fold(text.trim());
  if (q === '') return [];
  const scored: { hit: PageHit; rank: number }[] = [];
  const seen = new Set<string>();
  for (const app of visibleApps(apps, granted)) {
    for (const n of leaves(visibleMenu(app, granted, stubs, hiddenFor(app.id)))) {
      const action = n.action as string;
      const id = `${app.id}/${action}`;
      if (seen.has(id)) continue;
      const title = label(n.labelKey);
      let rank = -1;
      if (q === null) {
        rank = SHORTCUTS.indexOf(id);
      } else {
        for (const w of [title, ...(PAGE_ALIASES[id] ?? [])].map(fold)) {
          const at = w.indexOf(q);
          if (at < 0) continue;
          const r = at === 0 ? 0 : w[at - 1] === ' ' || w[at - 1] === '-' ? 1 : 2;
          rank = rank < 0 ? r : Math.min(rank, r);
        }
      }
      if (rank < 0) continue;
      seen.add(id);
      scored.push({ hit: { id, title, detail: label(app.nameKey), to: `/a/${app.id}/${action}` }, rank });
    }
  }
  return scored.sort((a, b) => a.rank - b.rank).slice(0, PAGE_LIMIT).map((s) => s.hit);
}

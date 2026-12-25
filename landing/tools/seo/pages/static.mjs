// The hand-written pages that belong in sitemap.xml (noindex pages stay out: legal.html, demande-recue.html, and since
// 2026-12-15 demo.html / ar-demo.html: "Créer mon compte" replaced "Demander une démo", only the home page button links to them).
// Change `updated` when the page's text changes.
const home = { fr: 'index.html', ar: 'ar.html' };
const prices = { fr: 'tarifs.html', ar: 'ar-tarifs.html' };

export const STATIC_PAGES = [
  { file: 'index.html', lang: 'fr', alternates: home, updated: '2026-12-25' },
  { file: 'ar.html', lang: 'ar', alternates: home, updated: '2026-12-25' },
  { file: 'tarifs.html', lang: 'fr', alternates: prices, updated: '2026-12-15' },
  { file: 'ar-tarifs.html', lang: 'ar', alternates: prices, updated: '2026-12-15' },
  { file: 'bot/', lang: 'fr', updated: '2026-11-19' },
];

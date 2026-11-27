// The hand-written pages that belong in sitemap.xml (noindex pages stay out: legal.html, demande-recue.html).
// Change `updated` when the page's text changes.
const home = { fr: 'index.html', ar: 'ar.html' };
const prices = { fr: 'tarifs.html', ar: 'ar-tarifs.html' };

export const STATIC_PAGES = [
  { file: 'index.html', lang: 'fr', alternates: home, updated: '2026-11-27' },
  { file: 'ar.html', lang: 'ar', alternates: home, updated: '2026-11-27' },
  { file: 'tarifs.html', lang: 'fr', alternates: prices, updated: '2026-11-27' },
  { file: 'ar-tarifs.html', lang: 'ar', alternates: prices, updated: '2026-11-27' },
  { file: 'demo.html', lang: 'fr', updated: '2026-11-27' },
  { file: 'bot/', lang: 'fr', updated: '2026-11-19' },
];

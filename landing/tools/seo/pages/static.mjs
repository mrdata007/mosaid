// The hand-written pages that belong in sitemap.xml (noindex pages stay out: legal.html, demande-recue.html).
// Change `updated` when the page's text changes.
const home = { fr: 'index.html', ar: 'ar.html' };
const prices = { fr: 'tarifs.html', ar: 'ar-tarifs.html' };
const demo = { fr: 'demo.html', ar: 'ar-demo.html' };

export const STATIC_PAGES = [
  { file: 'index.html', lang: 'fr', alternates: home, updated: '2026-12-02' },
  { file: 'ar.html', lang: 'ar', alternates: home, updated: '2026-12-02' },
  { file: 'tarifs.html', lang: 'fr', alternates: prices, updated: '2026-12-02' },
  { file: 'ar-tarifs.html', lang: 'ar', alternates: prices, updated: '2026-12-02' },
  { file: 'demo.html', lang: 'fr', alternates: demo, updated: '2026-12-02' },
  { file: 'ar-demo.html', lang: 'ar', alternates: demo, updated: '2026-12-02' },
  { file: 'bot/', lang: 'fr', updated: '2026-11-19' },
];

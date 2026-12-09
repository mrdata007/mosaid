// UX-10: Preload the Arabic IBM Plex Sans Arabic woff2 subsets when booting in or switching to Arabic,
// so the font downloads in parallel with the lazy Arabic i18n chunks instead of waiting for React to
// render Arabic text. French users never trigger this and download 0 Arabic woff2 files (Audit #7).
import arabic400Url from '@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-400-normal.woff2?url';
import arabic600Url from '@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-600-normal.woff2?url';

export const ARABIC_FONT_PRELOAD_URLS: readonly string[] = [arabic400Url, arabic600Url];

export function preloadArabicFonts(doc: Document = document): void {
  if (!doc.head) return;
  const existing = new Set(
    Array.from(doc.head.querySelectorAll('link[rel="preload"][as="font"]'))
      .map((el) => el.getAttribute('href'))
      .filter((href): href is string => Boolean(href)),
  );
  for (const href of ARABIC_FONT_PRELOAD_URLS) {
    if (!href || existing.has(href)) continue;
    const link = doc.createElement('link');
    link.rel = 'preload';
    link.setAttribute('as', 'font');
    link.setAttribute('type', 'font/woff2');
    link.setAttribute('crossorigin', 'anonymous');
    link.href = href;
    doc.head.appendChild(link);
    existing.add(href);
  }
}

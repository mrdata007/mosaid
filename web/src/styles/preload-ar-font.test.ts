import { afterEach, describe, expect, it } from 'vitest';
import { ARABIC_FONT_PRELOAD_URLS, preloadArabicFonts } from './preload-ar-font';

describe('preloadArabicFonts (UX-10)', () => {
  afterEach(() => {
    for (const el of Array.from(document.head.querySelectorAll('link[rel="preload"][as="font"]'))) {
      el.remove();
    }
  });

  it('appends deduplicated font preload links for Arabic 400 and 600 woff2 subsets', () => {
    expect(ARABIC_FONT_PRELOAD_URLS).toHaveLength(2);
    expect(ARABIC_FONT_PRELOAD_URLS[0]).toContain('ibm-plex-sans-arabic-arabic-400-normal');
    expect(ARABIC_FONT_PRELOAD_URLS[1]).toContain('ibm-plex-sans-arabic-arabic-600-normal');

    preloadArabicFonts(document);
    preloadArabicFonts(document);

    const links = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="preload"][as="font"]'));
    expect(links).toHaveLength(2);
    for (const [idx, link] of links.entries()) {
      expect(link.getAttribute('href')).toBe(ARABIC_FONT_PRELOAD_URLS[idx]);
      expect(link.getAttribute('type')).toBe('font/woff2');
      expect(link.getAttribute('crossorigin')).toBe('anonymous');
    }
  });
});

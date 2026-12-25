// F8 front-end audit regressions (#1, #2, #7, #8, #10) verified in the built app under SECURITY_HEADERS CSP.
import { expect, test, type Page } from './settled';
import { fullForm } from './full-form';
import { ledgerInvoiceId } from '../src/apps/comptabilite/fixtures';
import { mockApi } from './mock-api';

const ACCOUNTANT = [
  'sales.view',
  'sales.manage',
  'sales.post',
  'partners.view',
  'partners.edit',
  'payments.view',
  'payments.record',
  'purchases.view',
  'purchases.draft',
  'purchases.manage',
  'purchases.post',
  'supplier_payments.view',
  'supplier_payments.record',
  'cash.view',
];

const SIGNED_OUT_ROUTES = {
  'GET /v1/web/session': { status: 200, body: { state: 'signed_out', displayName: 'Samir Démo' } },
};

interface CspViolation {
  violatedDirective: string;
  effectiveDirective: string;
  blockedURI: string;
}

async function trackCsp(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const list: { violatedDirective: string; effectiveDirective: string; blockedURI: string }[] = [];
    (window as unknown as { __cspViolations: typeof list }).__cspViolations = list;
    document.addEventListener('securitypolicyviolation', (e) => {
      list.push({
        violatedDirective: e.violatedDirective,
        effectiveDirective: e.effectiveDirective,
        blockedURI: e.blockedURI,
      });
    });
  });
}

async function readCspViolations(page: Page): Promise<CspViolation[]> {
  return page.evaluate(() => (window as unknown as { __cspViolations?: CspViolation[] }).__cspViolations ?? []);
}

test.describe('F8 Web Front-End Audit', () => {
  test('Audit #1 & #2: root-absolute manifest/favicons and zero CSP violations on deep links', async ({ page }) => {
    const consoleErrors: string[] = [];
    const badStaticResponses: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('response', (res) => {
      const u = new URL(res.url());
      if (!u.pathname.startsWith('/v1/') && res.status() >= 400) {
        badStaticResponses.push(`${res.status()} ${u.pathname}`);
      }
    });
    await trackCsp(page);
    await mockApi(page, { permissions: ACCOUNTANT, invoicing: { paymentsView: true } });

    for (const path of ['/a/comptabilite/factures', `/a/comptabilite/factures/${ledgerInvoiceId(4)}`]) {
      await page.goto(path);
      await expect(page.locator('.o-state--loading')).toHaveCount(0);
      const hrefs = await page.evaluate(() => ({
        manifest: document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
        icons: Array.from(document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')).map((el) => el.getAttribute('href')),
      }));
      expect(hrefs.manifest).toBe('/manifest.webmanifest');
      expect(hrefs.icons.length).toBeGreaterThanOrEqual(4);
      for (const icon of hrefs.icons) {
        expect(icon).toMatch(/^\/[^/]/);
        const iconRes = await page.request.get(icon!);
        expect(iconRes.status()).toBe(200);
        expect(iconRes.headers()['content-type'] ?? '').not.toContain('text/html');
      }
      const manifestRes = await page.request.get('/manifest.webmanifest');
      expect(manifestRes.status()).toBe(200);
      expect(manifestRes.headers()['content-type'] ?? '').not.toContain('text/html');
      const manifestJson = (await manifestRes.json()) as { name?: string };
      expect(manifestJson.name).toBeTruthy();
      expect(await readCspViolations(page)).toEqual([]);
    }
    expect(badStaticResponses).toEqual([]);
    expect(consoleErrors.filter((m) => /manifest|syntax|csp|security|eval/i.test(m))).toEqual([]);
  });

  test('Audit #2 & #7: FR login preloads Archivo, skips Arabic webfont, and emits zero CSP violations', async ({ page }) => {
    const fontRequests: { url: string; status: number }[] = [];
    page.on('response', (res) => {
      if (res.url().endsWith('.woff2') || res.url().endsWith('.woff')) {
        fontRequests.push({ url: res.url(), status: res.status() });
      }
    });
    await trackCsp(page);
    await mockApi(page, { routes: SIGNED_OUT_ROUTES });
    await page.goto('/');
    await expect(page.locator('button.mo-lang__link[lang="ar"]')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    // Preload link points ONLY to hashed Archivo woff2 (0 Arabic font preloads on FR boot)
    const preloadHrefs = await page
      .locator('link[rel="preload"][as="font"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('href') ?? ''));
    expect(preloadHrefs).toHaveLength(1);
    expect(preloadHrefs[0]).toMatch(/^\/assets\/archivo-latin-var-[^/]+\.woff2$/);
    expect(preloadHrefs.some((h) => h.includes('ibm-plex-sans-arabic'))).toBe(false);
    const preloadRes = await page.request.get(preloadHrefs[0]!);
    expect(preloadRes.status()).toBe(200);

    // Archivo loaded, IBM Plex Sans Arabic NOT requested on FR login
    const loadedFamilies = await page.evaluate(() =>
      Array.from(document.fonts)
        .filter((f) => f.status === 'loaded')
        .map((f) => f.family.replace(/^['"]|['"]$/g, '')),
    );
    expect(loadedFamilies).toContain('Archivo');
    expect(fontRequests.some((r) => r.url.includes('ibm-plex-sans-arabic'))).toBe(false);

    // FR->AR switcher uses system-ui so the single Arabic word does not pull the Arabic webfont
    const switchFont = await page.locator('button.mo-lang__link[lang="ar"]').evaluate((el) => getComputedStyle(el).fontFamily);
    expect(switchFont).toMatch(/^system-ui/i);
    expect(switchFont).not.toContain('IBM Plex Sans Arabic');

    expect(await readCspViolations(page)).toEqual([]);

    // UX-10: Switching FR -> AR dynamically injects the Arabic font preloads and loads IBM Plex Sans Arabic
    await page.locator('button.mo-lang__link[lang="ar"]').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await page.evaluate(() => document.fonts.ready);
    const arPreloadsAfterSwitch = await page
      .locator('link[rel="preload"][as="font"][type="font/woff2"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('href') ?? '').filter((h) => h.includes('ibm-plex-sans-arabic')));
    expect(arPreloadsAfterSwitch).toHaveLength(2);
    expect(arPreloadsAfterSwitch.some((h) => /^\/assets\/ibm-plex-sans-arabic-arabic-400-normal-[^/]+\.woff2$/.test(h))).toBe(true);
    expect(arPreloadsAfterSwitch.some((h) => /^\/assets\/ibm-plex-sans-arabic-arabic-600-normal-[^/]+\.woff2$/.test(h))).toBe(true);
  });

  test('Audit #2, #7 & UX-10: AR boot preloads Arabic font subsets and loads IBM Plex Sans Arabic with zero CSP violations', async ({ page }) => {
    const fontRequests: { url: string; status: number }[] = [];
    page.on('response', (res) => {
      if (res.url().endsWith('.woff2')) {
        fontRequests.push({ url: res.url(), status: res.status() });
      }
    });
    await trackCsp(page);
    await mockApi(page, { routes: SIGNED_OUT_ROUTES });
    await page.goto('/?lang=ar');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('button.mo-lang__link[lang="fr"]')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    // UX-10: Arabic 400 and 600 woff2 subsets are preloaded with exact hashed /assets/ URLs (no duplicates)
    const arPreloads = await page
      .locator('link[rel="preload"][as="font"][type="font/woff2"]')
      .evaluateAll((els) =>
        els
          .map((el) => ({ href: el.getAttribute('href') ?? '', crossOrigin: el.getAttribute('crossorigin') }))
          .filter((x) => x.href.includes('ibm-plex-sans-arabic')),
      );
    expect(arPreloads).toHaveLength(2);
    expect(arPreloads.some((x) => /^\/assets\/ibm-plex-sans-arabic-arabic-400-normal-[^/]+\.woff2$/.test(x.href))).toBe(true);
    expect(arPreloads.some((x) => /^\/assets\/ibm-plex-sans-arabic-arabic-600-normal-[^/]+\.woff2$/.test(x.href))).toBe(true);
    for (const p of arPreloads) {
      expect(p.crossOrigin).not.toBeNull();
      const res = await page.request.get(p.href);
      expect(res.status()).toBe(200);
    }

    const loadedFamilies = await page.evaluate(() =>
      Array.from(document.fonts)
        .filter((f) => f.status === 'loaded')
        .map((f) => f.family.replace(/^['"]|['"]$/g, '')),
    );
    expect(loadedFamilies).toContain('IBM Plex Sans Arabic');
    expect(fontRequests.some((r) => r.url.includes('ibm-plex-sans-arabic-arabic-') && r.status === 200)).toBe(true);
    expect(await readCspViolations(page)).toEqual([]);
  });

  test('Audit #8: .o-lines scrollable region is keyboard-focusable with localized aria-label (FR & AR)', async ({ page, isMobile }) => {
    await trackCsp(page);
    await mockApi(page, { permissions: ACCOUNTANT, invoicing: { paymentsView: true } });

    for (const [lang, expectedLabel] of [
      ['fr', 'Lignes du document'],
      ['ar', 'سطور الوثيقة'],
    ] as const) {
      const q = lang === 'ar' ? '?lang=ar' : '';
      await page.goto(`/a/comptabilite/factures/${ledgerInvoiceId(4)}${q}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await fullForm(page, isMobile, lang);
      // visual audit T2: the scrolling box inside .o-lines (.mo-tfit) is the one focusable region
      const region = page.locator('.o-lines .mo-tfit');
      await expect(region).toBeVisible();
      await expect(region).toHaveAttribute('tabindex', '0');
      await expect(region).toHaveAttribute('role', 'region');
      await expect(region).toHaveAttribute('aria-label', expectedLabel);
      await region.focus();
      const isFocused = await region.evaluate((el) => document.activeElement === el);
      expect(isFocused).toBe(true);
      expect(await readCspViolations(page)).toEqual([]);
    }
  });

  test('Audit #10: 44 px tap targets on phones for pager buttons and sticky form CTA (FR & AR)', async ({ page }, info) => {
    await mockApi(page, { permissions: ACCOUNTANT, invoicing: { paymentsView: true } });
    const isPhone = info.project.name === 'phone';

    for (const lang of ['fr', 'ar'] as const) {
      const q = lang === 'ar' ? '?lang=ar' : '';
      await page.goto(`/a/comptabilite/factures${q}`);
      await expect(page.locator('.o-pager__btn').first()).toBeVisible();
      const pagerBoxes = await page.locator('.o-pager__btn').evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { width: Math.round(r.width), height: Math.round(r.height) };
        }),
      );
      expect(pagerBoxes.length).toBe(2);
      if (isPhone) {
        for (const b of pagerBoxes) {
          expect(b.width).toBeGreaterThanOrEqual(44);
          expect(b.height).toBeGreaterThanOrEqual(44);
        }
      } else {
        // Bureau uses a full desktop touch target on both axes, in both languages.
        for (const b of pagerBoxes) {
          expect(b.width).toBe(44);
          expect(b.height).toBe(44);
        }
      }

      if (isPhone) {
        await page.goto(`/a/comptabilite/factures/${ledgerInvoiceId(4)}${q}`);
        const cta = page.locator('.o-statusbar__buttons > .o-btn--primary').first();
        await expect(cta).toBeVisible();
        const box = (await cta.boundingBox())!;
        expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
      }
    }

    // Also explicitly verify 360x800 small phone viewport
    if (isPhone) {
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto('/a/comptabilite/factures');
      await expect(page.locator('.o-pager__btn').first()).toBeVisible();
      for (const b of await page.locator('.o-pager__btn').all()) {
        const r = (await b.boundingBox())!;
        expect(Math.round(r.width)).toBeGreaterThanOrEqual(44);
        expect(Math.round(r.height)).toBeGreaterThanOrEqual(44);
      }
      await page.goto(`/a/comptabilite/factures/${ledgerInvoiceId(4)}`);
      const cta = page.locator('.o-statusbar__buttons > .o-btn--primary').first();
      await expect(cta).toBeVisible();
      const box = (await cta.boundingBox())!;
      expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
    }
  });
});

import { termsOverview, termsText, type TermsLangValue } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { mockApi } from './mock-api';
import { expect, test, type Page } from './settled';

async function open(page: Page, lang: TermsLangValue, isOwner = true, empty = false, acceptedLang = lang) {
  const doc = {
    kind: 'ai_data', version: 2, lang, title: 'TEST', requiredFor: 'owner',
    draft: false, publishedAt: '2026-12-10T10:00:00Z',
  } as const;
  await mockApi(page, {
    permissions: ['users.manage', 'company.edit'],
    first: [
      fixture(termsOverview, {
        isOwner, aiDataOn: !empty,
        documents: [{ ...doc, latest: true }],
        acceptances: empty ? [] : [{
          userId: '00000000-0000-4000-8000-000000000001', name: 'Salma El Amrani',
          kind: doc.kind, version: doc.version, lang: acceptedLang, acceptedAt: '2026-12-14T10:12:00Z',
        }],
      }),
      fixture(termsText, { ...doc, summary: 'TEST', checkbox: 'TEST', popup: null, body: 'TEST', sha256: 'a'.repeat(64) }),
    ],
  });
  await page.goto('/a/parametres/documents-acceptes?lang=' + lang);
  await expect(page.locator('.mo-docs__list button')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const lang of ['fr', 'ar'] as const) {
  test('accepted documents align with the title and reflow without losing fields · ' + lang, async ({ page, isMobile }) => {
    const rtl = lang === 'ar';
    await page.emulateMedia({ colorScheme: rtl ? 'dark' : 'light' });
    await open(page, lang);
    const table = page.getByRole('table', { name: rtl ? 'من وافق على ماذا' : 'Qui a accepté quoi' });
    await expect(table.getByRole('columnheader')).toHaveCount(5);
    await expect(table.locator('td').last()).toHaveText(/14\/12\/2026 10:12/);
    const layout = await page.locator('.mo-docs').evaluate((el) => {
      const start = (node: Element) => node.getBoundingClientRect()[getComputedStyle(el).direction === 'rtl' ? 'right' : 'left'];
      return {
        title: start(el.querySelector('h1')!),
        edges: [...el.querySelectorAll('.mo-docs__ai, section')].map(start),
        overflow: [...el.querySelectorAll('.o-content, section, td')].some(n => n.scrollWidth > n.clientWidth + 1),
      };
    });
    expect(layout.edges).toHaveLength(3);
    for (const edge of layout.edges) expect(Math.abs(edge - layout.title)).toBeLessThan(2);
    expect(layout.overflow).toBe(false);
    if (isMobile) {
      await expect(table.locator('tbody tr')).toHaveCSS('display', 'grid');
      await expect(table.locator('td[data-rank="2"]')).toHaveAttribute('data-caption', rtl ? 'الشخص' : 'Personne');
      await expect(table.locator('td[data-rank="1"]')).toHaveCSS('order', '1');
    } else {
      for (const selector of ['th', 'td']) {
        const cells = table.locator(selector);
        // a name cell is cut at its own end, so it says the page's side by name; the headings say "start"
        const edge = selector === 'th' ? 'start' : rtl ? 'right' : 'left';
        expect(await cells.evaluateAll(nodes => nodes.map(n => getComputedStyle(n).textAlign)))
          .toEqual([edge, edge, 'end', edge, 'end']);
        for (const i of [2, 4]) await expect(cells.nth(i)).toHaveCSS('font-variant-numeric', 'tabular-nums');
      }
      expect(await table.locator('tbody tr').evaluate(n => n.getBoundingClientRect().height)).toBeGreaterThanOrEqual(36);
    }
    const read = page.getByRole('button', { name: rtl ? 'قراءة' : 'Lire', exact: true });
    expect(await read.evaluate(n => n.getBoundingClientRect().height)).toBeGreaterThanOrEqual(isMobile ? 48 : 36);
    await read.click();
    await expect(page.locator('.mo-docs__doc')).toHaveAttribute('lang', lang);
    await expect(page.locator('.mo-terms__accept')).toHaveCount(0);
  });
}

test('Arabic history and reader name the French language in Arabic, with the date first', async ({ page }) => {
  await open(page, 'ar', true, false, 'fr');
  await expect(page.locator('.mo-docs__table td[data-rank="4"]')).toHaveText('الفرنسية');
  const date = page.locator('.mo-docs__table td[data-rank="5"] bdi');
  await expect(date).toHaveAttribute('dir', 'ltr');
  await expect(date).toHaveText('14/12/2026 10:12');
  await page.getByRole('button', { name: 'قراءة', exact: true }).click();
  const french = page.locator('.mo-docs__langs').getByRole('button', { name: 'الفرنسية', exact: true });
  await expect(french).toBeVisible();
  await expect(french).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.mo-docs__doc')).toHaveAttribute('lang', 'ar');
});

test('empty owner history keeps the consent action available', async ({ page }) => {
  await open(page, 'fr', true, true);
  await expect(page.getByText("Aucun accord enregistré pour l'instant.")).toBeVisible();
  await expect(page.locator('.mo-docs table')).toHaveCount(0);
  await page.getByRole('button', { name: 'Lire et accepter' }).click();
  await expect(page.getByRole('button', { name: "J'accepte" })).toBeVisible();
});

test('member history omits the person column', async ({ page }) => {
  await open(page, 'fr', false);
  const table = page.getByRole('table', { name: 'Vos accords' });
  await expect(table.getByRole('columnheader')).toHaveCount(4);
  await expect(table.getByText('Salma El Amrani')).toHaveCount(0);
  await expect(table.getByText('Personne')).toHaveCount(0);
});

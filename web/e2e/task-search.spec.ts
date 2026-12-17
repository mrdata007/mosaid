import { textChatStatus } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { demoQuotes, quotesFixture } from '../src/apps/ventes/fixtures';
import { expect, test } from './settled';
import { PERMISSION_CODES } from '../src/apps/permissions';
import { defaultOps, mockApi } from './mock-api';

const customerName = 'Résidences Atlas et Aménagement du Littoral SARL';
const rows = demoQuotes(3).map(row => ({ ...row, customerName, htCentimes: 10_500_000_000, vatCentimes: 2_100_000_000, ttcCentimes: 12_600_000_000 }));

for (const lang of ['fr', 'ar'] as const) {
  test('Quote filters, rows and Contacts cards stay clear of Mosaid IA · ' + lang, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await mockApi(page, { permissions: [...PERMISSION_CODES] });
    await page.goto(`/a/ventes/devis?lang=${lang}`);
    const launcher = page.locator('.mo-asst-fab');
    const filters = page.locator('.o-bureau-filters');
    const closed = filters.locator('[data-tab="closed"]');
    await expect(launcher).toBeInViewport({ ratio: 1 });
    await expect(closed).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const choices = filters.locator('.o-status-tabs__chip');
    await expect(choices).toHaveCount(5);
    // The first and last choices fit together without scrolling the filter panel.
    await expect(choices.first()).toBeInViewport({ ratio: 1 });
    await expect(closed).toBeInViewport({ ratio: 1 });
    expect(await choices.evaluateAll(items => items.every(item => item.getBoundingClientRect().height >= 44))).toBe(true);
    // All filter choices must pass above the launcher, including during a scroll.
    expect(await filters.evaluate(el => el.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(await launcher.evaluate(el => el.getBoundingClientRect().top));
    await closed.click();
    await expect(closed).toHaveAttribute('aria-pressed', 'true');

    await page.setViewportSize({ width: 1093, height: 520 });
    await expect(filters).toHaveCount(0);
    const strip = page.locator('.o-list-view > .o-status-tabs');
    const all = strip.locator('[data-tab="all"]');
    await all.click();
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    const table = page.locator('.o-list__scroll .o-list').first();
    await expect(table.locator('tr.o-list__row').first()).toBeVisible();
    await expect(strip.locator('[data-tab="closed"]')).toBeInViewport({ ratio: 1 });
    expect(await strip.evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(44);
    await expect(launcher).toBeInViewport({ ratio: 1 });
    const edge = await launcher.boundingBox();
    const grid = await table.boundingBox();
    expect(lang === 'ar' ? grid!.x - edge!.x - edge!.width : edge!.x - grid!.x - grid!.width).toBeGreaterThanOrEqual(0);

    await page.goto(`/a/contacts/contacts?lang=${lang}`);
    const cards = page.locator('.o-kanban-view .o-kanban__card');
    const checkCards = async () => {
      await expect(launcher).toBeInViewport({ ratio: 1 });
      await expect(cards.first()).toBeVisible();
      const button = await launcher.boundingBox();
      const boundaries = await cards.evaluateAll(items => items.map(item => {
        const { left, right } = item.getBoundingClientRect();
        return { left, right };
      }));
      for (const { left, right } of boundaries) {
        if (lang === 'ar') expect(left).toBeGreaterThanOrEqual(button!.x + button!.width);
        else expect(right).toBeLessThanOrEqual(button!.x);
      }
    };
    await checkCards();
    await page.setViewportSize({ width: 844, height: 390 });
    await cards.last().scrollIntoViewIfNeeded();
    await checkCards();
  });

  test('Mosaid IA leaves the rail footer and launcher clear after a drag · ' + lang, async ({ page }) => {
    await mockApi(page, { permissions: [...PERMISSION_CODES] });
    await page.goto(`/apps?lang=${lang}`);
    const button = page.locator('.mo-asst-fab');
    const root = page.locator('.mo-asst-root');
    await expect(button).toBeVisible();
    await expect(root).toHaveAttribute('data-side', 'end');
    await page.evaluate(() => document.fonts.ready);
    const clear = async () => {
      await expect(button).toBeInViewport({ ratio: 1 });
      const hidden = await button.evaluate(el => {
        const fab = el.getBoundingClientRect();
        const footer = document.querySelector('.design-rail-foot')!.getBoundingClientRect();
        if (footer.width) return footer.right > fab.left && footer.left < fab.right && footer.bottom > fab.top;
        return document.querySelector('main')!.getBoundingClientRect().bottom > fab.top;
      });
      expect(hidden).toBe(false);
    };
    await clear();
    const box = (await button.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + (lang === 'ar' ? 96 : -96), y, { steps: 6 });
    await page.mouse.up();
    await expect(root).toHaveAttribute('data-side', 'start');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await clear();
    const fold = page.locator('.design-rail .design-brand button');
    if (await fold.isVisible()) {
      await fold.click();
      await expect(fold).toHaveAttribute('aria-expanded', 'false');
      await clear();
    }
  });

  for (const viewport of [{ width: 667, height: 375 }, { width: 640, height: 360 }, { width: 568, height: 320 }]) {
    test(`Landscape quote rows open below the sticky header · ${viewport.width} · ${lang}`, async ({ page, isMobile }) => {
      await page.setViewportSize(viewport);
      await mockApi(page, { permissions: [...PERMISSION_CODES] });
      await page.goto(`/a/ventes/devis?lang=${lang}`);
      await expect(page.locator('tr.o-list__row').first()).toBeVisible();
      const shortcut = page.locator('.design-header .o-assistant-shortcut');
      await expect(shortcut).toBeInViewport({ ratio: 1 });
      await page.evaluate(() => document.fonts.ready);
      // On short screens the toolbar can scroll away with the list. Measure and move the
      // surface the user can scroll, not the full height of the expanded table inside it.
      const view = page.locator('.o-list-view');
      const outerScrolls = await view.evaluate(el =>
        ['auto', 'scroll'].includes(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight);
      const list = outerScrolls ? view : view.locator(':scope > .o-content');
      const height = await list.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return Math.min(el.clientHeight, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
      });
      const header = await list.locator('thead').evaluate(el => el.getBoundingClientRect().height);
      expect(height - header).toBeGreaterThanOrEqual(48);
      await page.locator('.o-searchview__toggle').click();
      const menu = page.locator('.o-search-menu');
      await expect(menu).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('End');
      await expect(menu.locator(':focus')).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await shortcut.click();
      await expect(page.locator('.mo-asst-panel')).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Escape');
      await expect(page.locator('.mo-asst-panel')).toHaveCount(0);
      await expect(shortcut).toBeFocused();
      await list.evaluate(el => { el.scrollTop = 170; });
      await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(170);
      const x = lang === 'ar' ? viewport.width - 177 : 175;
      const y = viewport.height - 30;
      // A locator click would scroll the row into view and mask a clipped touch target.
      expect(await page.evaluate(([left, top]) =>
        Boolean(document.elementFromPoint(left, top)?.closest('tr.o-list__row')), [x, y] as const)).toBe(true);
      if (isMobile) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await expect(page).toHaveURL(/\/a\/ventes\/devis\/[a-f0-9-]+$/);
    });
  }

  for (const theme of ['light', 'dark'] as const) {
    test('Bureau shortcuts open a permitted page in one click · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      const quotes = quotesFixture(rows);
      const ops = defaultOps({ permissions: [...PERMISSION_CODES] }).filter(f => f.op !== quotes.op);
      await mockApi(page, { ops: [...ops, quotes] });
      await page.goto(`/apps?lang=${lang}`);
      const entry = page.locator('.mo-launch a[href="/a/ventes/devis"]');
      await expect(entry).toBeInViewport({ ratio: 1 });
      await page.evaluate(() => document.fonts.ready);
      expect(await page.locator('.o-apps .o-app__caption').evaluateAll(labels =>
        labels.every(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1),
      )).toBe(true);
      await entry.click();
      await expect(page.locator('tr.o-list__row').first()).toContainText(customerName);
    });

    test('Mosaid IA clears the list and its button at 375 px · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.emulateMedia({ colorScheme: theme });
      const quotes = quotesFixture(rows);
      const chat = fixture(textChatStatus, {
        available: true, on: true, allowed: true, budgetBlocked: false, inboxReaderAvailable: false,
      });
      const ops = defaultOps({ permissions: [...PERMISSION_CODES] }).filter(f => f.op !== quotes.op && f.op !== textChatStatus);
      await mockApi(page, { ops: [...ops, quotes, chat] });
      await page.goto(`/a/ventes/devis?lang=${lang}`);
      await expect(page.locator('tr.o-list__row').first()).toContainText(customerName);
      await page.evaluate(() => document.fonts.ready);
      const amount = page.locator('tr.o-list__row [data-col="total"] .mo-money').first();
      await expect(amount).toBeVisible();
      expect(await amount.evaluate(el => {
        const money = el.getBoundingClientRect();
        const card = el.closest('tr')!.getBoundingClientRect();
        return money.left >= card.left && money.right <= card.right && el.scrollWidth <= el.clientWidth + 1;
      })).toBe(true);
      const content = page.locator('.o-action-manager');
      const bottom = () => content.evaluate(el => el.getBoundingClientRect().bottom);
      const closed = await bottom();
      const button = page.locator('.mo-asst-fab');
      const box = (await button.boundingBox())!;
      expect(812 - closed).toBeGreaterThanOrEqual(84);
      expect(box.y - closed).toBeGreaterThanOrEqual(12);
      expect(812 - box.y - box.height).toBeGreaterThanOrEqual(16);
      await button.click();
      const panel = page.locator('.mo-asst-panel');
      await expect(panel).toBeInViewport({ ratio: 1 });
      await expect(panel.locator('.mo-asst-suggestion')).toHaveCount(4);
      await page.evaluate(() => document.fonts.ready);
      const top = await button.evaluate(el => el.getBoundingClientRect().top);
      expect(await bottom()).toBeLessThanOrEqual(top - 8);
      await expect.poll(() => panel.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(top - 8);
      for (const suggestion of await panel.locator('.mo-asst-suggestion').all()) {
        await expect(suggestion).toBeInViewport({ ratio: 1 });
      }
      await button.click();
      await expect(panel).toHaveCount(0);
      expect(await bottom()).toBe(closed);
    });

    test('Search by task and open the same Mosaid IA panel · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      const quotes = quotesFixture(rows);
      const ops = defaultOps({ permissions: [...PERMISSION_CODES] }).filter(f => f.op !== quotes.op);
      await mockApi(page, { ops: [...ops, quotes] });
      await page.goto(`/a/ventes/devis?lang=${lang}`);
      await expect(page.locator('tr.o-list__row').first()).toContainText(customerName);
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      const header = page.locator('.design-header');
      const shortcut = header.getByRole('button', { name: 'Mosaid IA', exact: true });
      await expect(shortcut).toBeInViewport({ ratio: 1 });
      expect(await header.evaluate(h => h.scrollWidth - h.clientWidth)).toBeLessThanOrEqual(1);
      await shortcut.click();
      await expect(page.locator('.mo-asst-root [role="dialog"]')).toBeVisible();
      await expect(page.locator('.mo-asst-fab')).toHaveAttribute('aria-expanded', 'true');
      if (await page.evaluate(() => matchMedia('(width < 48em)').matches)) {
        const bottom = await page.locator('.o-action-manager').evaluate(el => el.getBoundingClientRect().bottom);
        const buttonTop = await page.locator('.mo-asst-fab').evaluate(el => el.getBoundingClientRect().top);
        expect(bottom).toBeLessThanOrEqual(buttonTop);
      }
      await shortcut.click();
      await expect(shortcut).toBeFocused();
      const floating = page.locator('.mo-asst-fab');
      await floating.click();
      await expect(shortcut).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('.mo-asst-root [role="dialog"]')).toHaveCount(1);
      await floating.click();
      await expect(page.locator('.mo-asst-root [role="dialog"]')).toHaveCount(0);
      await header.locator('.design-search').click();
      await page.getByRole('searchbox').fill(lang === 'ar' ? 'عدّ المخزون' : 'compter');
      const counts = page.locator('.o-gsearch__hit[href="/a/inventaire/ajustements"]');
      await expect(counts).toBeVisible();
      await counts.click();
      await expect(page).toHaveURL(/\/a\/inventaire\/ajustements$/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}

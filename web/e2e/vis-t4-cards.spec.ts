// Visual audit 2026-12-18, track T4 (phone cards and content): geometry checks in the built app, French and Arabic.
// D07 Documents list cards: the same padding on both sides, the check inside the card, one left edge for the text.
// D08 Vérification cards: no table rule through a card, the check inside the card and clear of the title.
// C04 tender cards: buyer, estimate and time left said once each, on labelled lines.
// B03 product form: "par Unité" and "Coût moyen du stock : …" are two lines, not one glued text.
import { expect, test, type Page } from './settled';
import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, demoFixtures, planFixtures } from '../src/apps/fixtures';
import { marchesServer, ROLE_CODES } from '../src/apps/marches/fixtures';
import { recoServer } from '../src/apps/marches/reco-fixtures';
import { VERIF_NOW, verificationServer } from '../src/apps/verification/fixtures';
import { demoProducts, productsServer } from '../src/apps/ventes/produits.fixtures';
import { formServer, mockApi, signedIn, withoutItems } from './mock-api';

type Box = { left: number; right: number; top: number; bottom: number };

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const LANGS = ['fr', 'ar'] as const;

test.describe('phone cards (375 px)', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  for (const lang of LANGS) {
    test(`D07 Documents list cards keep their padding and one text edge (${lang})`, async ({ page }) => {
      await mockApi(page, { permissions: ['drive.view', 'drive.upload', 'drive.manage', 'employees.view', 'audit.view', 'sales.view'] });
      await page.goto(`/a/documents/documents?view=list&lang=${lang}`);
      await expect(page.locator('tbody tr.o-list__row').first()).toBeVisible();
      await settle(page);
      const cards = await page.locator('tbody tr.o-list__row').evaluateAll((rows) => rows.map((tr) => {
        const box = (el: Element): Box => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
        const card = box(tr);
        const rtl = getComputedStyle(tr).direction === 'rtl';
        const check = tr.querySelector('input[type=checkbox]');
        const name = tr.querySelector('[data-col="name"]');
        const labelled = Array.from(tr.querySelectorAll('[data-phone-label]')).filter((td) => td.getBoundingClientRect().height > 0);
        // the start edge (left in French, right in Arabic) of each piece, measured from the card's own start edge
        const start = (b: Box) => (rtl ? card.right - b.right : b.left - card.left);
        const end = (b: Box) => (rtl ? b.left - card.left : card.right - b.right);
        return {
          check: check ? { start: start(box(check)), end: end(box(check)), top: box(check).top - card.top } : null,
          name: name ? start(box(name)) : null,
          labelled: labelled.map((td) => ({ start: start(box(td)), end: end(box(td)) })),
        };
      }));
      expect(cards.length).toBeGreaterThan(0);
      for (const c of cards) {
        expect(c.check, 'the row check').not.toBeNull();
        // the check box is inside the card, at least 8 px from its edge
        expect(c.check!.start).toBeGreaterThanOrEqual(8);
        expect(c.check!.top).toBeGreaterThanOrEqual(8);
        // no text touches the card's start or end edge (it was 0 px at the start)
        for (const l of c.labelled) {
          expect(l.start).toBeGreaterThanOrEqual(8);
          expect(l.end).toBeGreaterThanOrEqual(8);
          // one start edge for the text of a card: every labelled line starts under the title
          expect(Math.abs(l.start - c.name!)).toBeLessThanOrEqual(1);
        }
      }
    });

    test(`D08 Vérification cards: no stray rule, the check inside the card (${lang})`, async ({ page }) => {
      await page.clock.setFixedTime(new Date(VERIF_NOW));
      const ops = [fixture(mePermissions, ['text.check', 'partners.view', 'sales.view', 'employees.view']), ...demoFixtures().filter((f) => f.op !== mePermissions), ...verificationServer({}).entries];
      await mockApi(page, { ops });
      await page.goto(`/a/verification/attente?lang=${lang}`);
      await expect(page.locator('.o-verif__list tbody [data-check]').nth(1)).toBeVisible();
      await settle(page);
      const cards = await page.locator('.o-verif__list tbody tr').evaluateAll((rows) => rows.map((tr) => {
        const card = tr.getBoundingClientRect();
        const rtl = getComputedStyle(tr).direction === 'rtl';
        const cells = Array.from(tr.querySelectorAll('td'));
        const ruled = cells.filter((td) => {
          const s = getComputedStyle(td);
          return s.boxShadow !== 'none' || ['Top', 'Bottom', 'Left', 'Right'].some((side) => s.getPropertyValue(`border-${side.toLowerCase()}-style`) !== 'none' && parseFloat(s.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0);
        }).length;
        const check = tr.querySelector('.o-verif__check input')?.getBoundingClientRect() ?? null;
        const title = tr.querySelector('.o-verif__open')?.getBoundingClientRect() ?? null;
        return {
          ruled,
          check: check && {
            start: rtl ? card.right - check.right : check.left - card.left,
            top: check.top - card.top,
            inside: check.left >= card.left && check.right <= card.right && check.top >= card.top && check.bottom <= card.bottom,
            gapToTitle: title ? (rtl ? check.left - title.right : title.left - check.right) : null,
          },
        };
      }));
      expect(cards.length).toBeGreaterThan(1);
      for (const c of cards) {
        expect(c.ruled, 'cells drawing a rule inside a card').toBe(0);
        expect(c.check).not.toBeNull();
        expect(c.check!.inside).toBe(true);
        expect(c.check!.start).toBeGreaterThanOrEqual(8);
        expect(c.check!.top).toBeGreaterThanOrEqual(8);
        expect(c.check!.gapToTitle).toBeGreaterThanOrEqual(8);
      }
    });
  }

  for (const lang of LANGS) {
    test(`C04 tender cards say the buyer, the estimate, the deadline and the time left once, labelled (${lang})`, async ({ page }) => {
      // the same invented Marchés server and day as marches.spec.ts (deadlines are relative to it)
      await page.clock.setFixedTime(new Date('2026-11-18T10:00:00Z'));
      const codes = ROLE_CODES.owner;
      await mockApi(page, {
        routes: signedIn,
        ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...marchesServer({ codes }).entries, ...recoServer({ codes }).entries, ...chatterServer().entries],
      });
      await page.goto(`/a/marches/appels-offres?view=list&lang=${lang}`);
      await expect(page.locator('.o-list__row').filter({ hasText: 'AO 14/2026' })).toBeVisible();
      await settle(page);
      const card = page.locator('.o-list__row').filter({ hasText: 'AO 14/2026' });
      // everything the removed phone summary showed is still on the row: buyer, estimate, deadline, time left
      await expect(card.locator('[data-col="buyer"]')).toContainText('Office Démo de Formation');
      await expect(card.locator('[data-col="estimate"]')).toContainText(/90\s?000,00\s?DH/);
      await expect(card.locator('[data-col="deadline"]')).toContainText('20/11/2026 10:00');
      if (lang === 'fr') await expect(card.locator('[data-col="chip"]')).toContainText('Dans 2 jours');
      const text = (await card.innerText()).replace(/\s+/g, ' ');
      for (const col of ['buyer', 'estimate', 'deadline', 'chip']) {
        const cell = card.locator(`[data-col="${col}"]`);
        await expect(cell, col).toHaveCount(1);
        // each one carries its label (the card's term before the value)...
        const { term, value } = await cell.evaluate((el) => {
          const termEl = el.querySelector('.o-list__under-label, .o-list__term');
          const term = el.getAttribute('data-phone-label') ?? termEl?.textContent ?? '';
          const all = (el as HTMLElement).innerText;
          const value = (termEl ? all.replace(termEl.textContent ?? '', '') : all).replace(/\s+/g, ' ').trim();
          return { term: term.trim(), value };
        });
        expect(term, col).not.toBe('');
        expect(value, col).not.toBe('');
        // ...and its value is said once on the row
        expect(text.split(value), `${col}: ${value}`).toHaveLength(2);
      }
    });
  }
});

test.describe('B03 product form, Coût (1280 px)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  const FIRST = demoProducts()[0]!;
  const ops = (permissions: string[]) => [
    ...demoFixtures().filter((f) => f.op !== mePermissions),
    fixture(mePermissions, permissions),
    ...withoutItems(formServer().entries),
    ...productsServer().entries,
    ...chatterServer().entries,
  ];

  for (const edit of [false, true]) {
    test(`the average cost is its own line under "par Unité"${edit ? ' (editable cost)' : ''}`, async ({ page }) => {
      await mockApi(page, { ops: ops(['sales.view', 'catalog.edit', 'costs.view', 'stock_value.view', ...(edit ? ['costs.edit'] : [])]) });
      await page.goto(`/a/ventes/produits/${FIRST.id}`);
      await expect(page.getByRole('textbox', { name: 'Nom du produit' })).toHaveValue(FIRST.name);
      await settle(page);
      const field = page.locator('.o-field[data-field="cost"]');
      const hint = field.locator('.o-field__hint');
      await expect(hint).toContainText('Coût moyen du stock');
      const suffix = await field.locator('.o-field__suffix').boundingBox();
      const value = await field.locator('.o-field__value > :first-child').boundingBox();
      const below = await hint.boundingBox();
      // the hint starts under the value line, at the field's start (it was glued after "par Unité")
      expect(below!.y).toBeGreaterThanOrEqual(suffix!.y + suffix!.height - 1);
      expect(Math.abs(below!.x - value!.x)).toBeLessThanOrEqual(1);
      // the value and its suffix stay on one line
      expect(Math.abs((suffix!.y + suffix!.height / 2) - (value!.y + value!.height / 2))).toBeLessThanOrEqual(value!.height / 2);
      expect(suffix!.x).toBeGreaterThan(value!.x + value!.width - 1);
    });
  }
});

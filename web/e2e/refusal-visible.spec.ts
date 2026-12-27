// The reason of a refusal is where the person is looking (midscene test, 2026-12-22). jsdom has no layout, so the built app is asked, on
// the computer and the phone, in French and Arabic. No screenshot: the whole sentence must be inside the window with nothing over it.
import { customersCreate, quotesConfirm } from '@erp/contract';
import { failure } from '../src/api/transport';
import { demoQuote, demoQuotes, quotesFixture, salesServer } from '../src/apps/ventes/fixtures';
import { defaultOps, mockApi, signedIn } from './mock-api';
import { expect, test, type Locator } from './settled';

const quote = demoQuote('draft');
const empty = { ...quote, htCentimes: 0, vatCentimes: 0, ttcCentimes: 0, lines: [] };
const long = { ...quote, lines: Array.from({ length: 16 }, (_, i) => ({ ...quote.lines[i % 2]!, position: i + 1 })) };
const prepared = {
  kind: 'quote', id: quote.id, status: 'draft', displayNumber: null, companyName: 'Atelier Démo', companyEmail: 'contact@atelier-demo.ma',
  customerId: quote.customerId, customerName: quote.customerName, customerEmail: 'client@exemple.ma', language: 'fr', lastSentAt: null,
};
const WORDS = {
  fr: {
    name: 'Nom', ice: 'ICE', save: 'Enregistrer', confirm: 'Confirmer', actions: 'Actions', email: 'Envoyer par e-mail', send: 'Envoyer',
    duplicate: /Un autre client a déjà cet ICE/, noLine: /Ce devis n'a aucune ligne/, closed: /clôturé ou annulé/,
  },
  ar: {
    name: 'الاسم', ice: 'التعريف الموحد للمقاولة (ICE)', save: 'حفظ', confirm: 'تأكيد', actions: 'إجراءات', email: 'إرسال عبر البريد الإلكتروني', send: 'إرسال',
    duplicate: /يوجد زبون آخر/, noLine: /لا يحتوي عرض الأثمان هذا على أي سطر/, closed: /مغلق أو ملغى/,
  },
} as const;

/** Whole inside the window, and nothing drawn over it (a bar that stays on top, the buttons of a window). */
async function inSight(alert: Locator, text: RegExp) {
  await expect(alert).toContainText(text);
  // not 1: the scroll is rounded to whole pixels, so a quarter of a pixel may stay out; the points below ask for the first and last lines
  await expect(alert).toBeInViewport({ ratio: 0.98 });
  await expect.poll(() => alert.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [r.top + 2, r.top + r.height / 2, r.bottom - 2].every((y) => el.contains(document.elementFromPoint(r.left + r.width / 2, y)));
  })).toBe(true);
}

for (const lang of ['fr', 'ar'] as const) {
  const w = WORDS[lang];

  test(`a new customer with an ICE already used · ${lang}`, async ({ page }) => {
    await mockApi(page, { first: [failure(customersCreate, 409, 'duplicate_partner')] });
    await page.goto(`/a/ventes/clients/new?lang=${lang}`);
    await page.getByRole('textbox', { name: w.name, exact: true }).fill('Menuiserie Test');
    await page.getByRole('textbox', { name: w.ice, exact: true }).fill('001122334000055');
    // the last field of the form: the person is at the end of the page
    await page.locator('.o-sheet input:visible').last().scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: w.save, exact: true }).click();
    await inSight(page.getByRole('alert'), w.duplicate);
  });

  test(`« Envoyer par e-mail » on a quote with no line · ${lang}`, async ({ page }) => {
    await mockApi(page, {
      sales: salesServer([empty]),
      routes: { ...signedIn, 'POST /v1/sales/send-document/prepare': { status: 200, body: prepared }, 'POST /v1/sales/send-document': { status: 400, body: { code: 'empty_document' } } },
    });
    await page.goto(`/a/ventes/devis/${quote.id}?lang=${lang}`);
    await page.getByRole('button', { name: w.email, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: w.send, exact: true }).click();
    await inSight(dialog.getByRole('alert'), w.noLine);
  });

  test(`Confirmer on a quote with no line · ${lang}`, async ({ page }) => {
    await mockApi(page, { sales: salesServer([empty]), first: [failure(quotesConfirm, 400, 'empty_document')] });
    await page.goto(`/a/ventes/devis/${quote.id}?lang=${lang}`);
    await page.getByRole('button', { name: w.confirm, exact: true }).click();
    await inSight(page.getByRole('alert'), w.noLine);
  });

  test(`Confirmer refused from the end of a long quote on its own page: the reason and the status steps · ${lang}`, async ({ page }) => {
    await mockApi(page, { sales: salesServer([long]), first: [failure(quotesConfirm, 409, 'project_closed')] });
    await page.goto(`/a/ventes/devis/${quote.id}?lang=${lang}`);
    const steps = page.locator('.o-statusbar__steps');
    await expect(steps).toBeVisible();
    // the end of the document, then the button wherever the screen keeps it (the page scrolls back to the answer by itself)
    await page.locator('.o-totals').last().evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await expect(steps).not.toBeInViewport({ ratio: 1 });
    await page.getByRole('button', { name: w.confirm, exact: true }).evaluate((el: HTMLElement) => el.click());
    await inSight(page.getByRole('alert'), w.closed);
    // no word of the steps is left cut in two behind the bar that stays on top
    await expect.poll(() => steps.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return [r.top + 2, r.bottom - 2].every((y) => el.contains(document.elementFromPoint(r.left + r.width / 2, y)));
    })).toBe(true);
  });

  test(`Confirmer refused from the end of a long quote opened from its list · ${lang}`, async ({ page, isMobile }) => {
    // the list holds this one quote (the default list has its own, which this server could not open)
    // a computer: a sent quote opens on the reading page (a draft opens in the form, the test above); phone: any quote
    const doc = isMobile ? long : { ...long, status: 'sent' as const };
    const row = { ...demoQuotes(1)[0]!, id: doc.id, status: doc.status };
    const list = quotesFixture([row]);
    await mockApi(page, { ops: [failure(quotesConfirm, 409, 'project_closed'), list, ...defaultOps({ sales: salesServer([doc]) }).filter((e) => e.op !== list.op)] });
    await page.goto(`/a/ventes/devis?lang=${lang}`);
    await page.locator('tr, .o-kanban__card').filter({ hasText: row.customerName }).first().click();
    const desk = page.locator('.o-desk');
    await expect(desk).toBeVisible();
    // the end of the document, then the menu of the bar that stays on top
    await desk.locator('.o-desk-lines > :last-child').evaluate((el) => el.scrollIntoView({ block: 'end' }));
    if (isMobile) {
      await desk.getByRole('button', { name: w.actions, exact: true }).click();
      await desk.getByRole('menuitem', { name: w.confirm, exact: true }).click();
      await inSight(desk.getByRole('alert'), w.closed);
    } else {
      // inside the app frame the buttons are the form's status bar, above the document
      await page.getByRole('button', { name: w.confirm, exact: true }).evaluate((el: HTMLElement) => el.click());
      await inSight(page.getByRole('alert'), w.closed);
    }
  });
}

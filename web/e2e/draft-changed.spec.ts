// 1608 in a real browser: the box « Ce brouillon a changé » and its four ways out. Where scrollIntoView answers a Promise (recent
// Chrome), a box that returned it from its effect broke the page as it went away, and the typed text with it; jsdom does not show it.
import { expect, test, type Page } from '@playwright/test';
import { invoicesGet, invoicesPost, invoicesUpdate, quotesConfirm, quotesGet, quotesUpdate } from '@erp/contract';
import type { FixtureEntry } from '../src/api/transport';
import { ordersState } from '../src/apps/ventes/commandes.fixtures';
import { FORM_INVOICES, invoicingServer } from '../src/apps/ventes/factures.fixtures';
import { demoQuote } from '../src/apps/ventes/fixtures';
import ar from '../src/i18n/ar/ventes.json' with { type: 'json' };
import arViews from '../src/i18n/ar/views.json' with { type: 'json' };
import fr from '../src/i18n/fr/ventes.json' with { type: 'json' };
import frViews from '../src/i18n/fr/views.json' with { type: 'json' };
import { FORM_QUOTES, mockApi } from './mock-api';

const PATH = `/a/ventes/devis/${FORM_QUOTES.draft}`;
const hex = (n: number) => String(n).repeat(64);
const WORDS = {
  fr: {
    changed: "Ce brouillon a changé depuis que vous l'avez ouvert : vérifiez la dernière version avant de recommencer.",
    save: 'Enregistrer', confirm: 'Confirmer', back: 'Devis et commandes', qty: 'Quantité 1', saved: 'Enregistré',
    see: 'Voir la dernière version', reload: 'Abandonner ma saisie et recharger',
  },
  ar: {
    changed: 'تغيّرت هذه المسودة منذ أن فتحتها: تحقّق من آخر نسخة قبل إعادة المحاولة.',
    save: 'حفظ', confirm: 'تأكيد', back: 'عروض الأثمان والطلبيات', qty: 'الكمية 1', saved: 'تم الحفظ',
    see: 'عرض آخر نسخة', reload: 'التخلي عما كتبته وإعادة التحميل',
  },
} as const;

/** The server's rule: a colleague has saved 5 since the page read the quote; a write from the old copy is refused. */
async function open(page: Page, lang: 'fr' | 'ar') {
  let at = 1;
  const quote = demoQuote('draft', FORM_QUOTES.draft);
  const theirs = { ...quote, lines: quote.lines.map((l, i) => (i === 0 ? { ...l, qty: '5' } : l)) };
  const refusesOld = (ok: object) => (raw: unknown) =>
    ((raw as { expectedRevision?: string }).expectedRevision === hex(at) ? { status: 200, body: { data: ok } } : { status: 409, body: { code: 'draft_changed' } });
  const entries: FixtureEntry[] = [
    { op: quotesGet, answer: () => ({ status: 200, body: { data: { ...(at === 1 ? quote : theirs), revision: hex(at) } } }) },
    { op: quotesUpdate, answer: refusesOld({ ok: true, revision: hex(2) }) },
    { op: quotesConfirm, answer: refusesOld({ orderId: '00000000-0000-4000-8000-000000000901' }) },
  ];
  // answered each time by the entries above, never by the demo server behind them
  const seen = await mockApi(page, { first: entries.flatMap((e) => Array.from({ length: 40 }, () => e)) });
  const broken: string[] = [];
  page.on('pageerror', (e) => broken.push(e.message));
  await page.goto(`${PATH}?lang=${lang}`);
  const w = WORDS[lang];
  const qty = page.getByRole('textbox', { name: w.qty, exact: true });
  await expect(qty).toBeVisible();
  return {
    w, qty, broken,
    box: page.getByRole('alert').filter({ hasText: w.changed }),
    colleagueSaves: () => { at = 2; },
    sent: (name: string) => seen.filter((r) => r.path === `/v1/op/${name}`),
    save: () => page.getByRole('button', { name: w.save, exact: true }).first().click(),
  };
}
type Opened = Awaited<ReturnType<typeof open>>;
async function refused(page: Page, lang: 'fr' | 'ar'): Promise<Opened> {
  const o = await open(page, lang);
  await o.qty.fill('7');
  await o.qty.press('Tab');
  o.colleagueSaves();
  await o.save();
  await expect(o.box).toBeVisible();
  await expect(o.qty).toHaveValue('7');
  return o;
}

/** French on the phone, Arabic on the desktop. */
const langOf = (project: string) => (project === 'phone' ? 'fr' as const : 'ar' as const);

test('give up what was typed: the latest version is there, and it can be saved', async ({ page }, info) => {
  const o = await refused(page, langOf(info.project.name));
  await o.box.getByRole('button', { name: o.w.reload }).click();
  await expect(o.box).toHaveCount(0);
  await expect(o.qty).toHaveValue('5');
  await o.qty.fill('8');
  await o.qty.press('Tab');
  await o.save();
  await expect(page.getByText(o.w.saved, { exact: true })).toBeVisible();
  expect(o.sent('quotes.update').at(-1)!.body).toMatchObject({ expectedRevision: hex(2) });
  expect(o.broken).toEqual([]);
});

test('save again: refused again, the typed text stays', async ({ page }, info) => {
  const o = await refused(page, langOf(info.project.name));
  await o.save();
  await expect.poll(() => o.sent('quotes.update').length).toBe(2);
  await expect(o.box).toBeVisible();
  await expect(o.qty).toHaveValue('7');
  expect(o.broken).toEqual([]);
});

test('leave the page and save on the way: refused, the page and the typed text stay', async ({ page }, info) => {
  const o = await refused(page, langOf(info.project.name));
  await page.getByRole('link', { name: o.w.back }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: o.w.save, exact: true }).click();
  await expect.poll(() => o.sent('quotes.update').length).toBe(2);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(o.box).toBeVisible();
  await expect(o.qty).toHaveValue('7');
  expect(new URL(page.url()).pathname).toBe(PATH);
  expect(o.broken).toEqual([]);
});

test('Confirmer refused, then the latest version: shown here, and confirmed from it', async ({ page }, info) => {
  const o = await open(page, langOf(info.project.name));
  o.colleagueSaves();
  const confirm = page.getByRole('button', { name: o.w.confirm, exact: true }).first();
  await confirm.click();
  await expect(o.box).toBeVisible();
  await o.box.getByRole('button', { name: o.w.see }).click();
  await expect(o.box).toHaveCount(0);
  await expect(o.qty).toHaveValue('5');
  await confirm.click();
  await expect.poll(() => o.sent('quotes.confirm').map((r) => (r.body as { expectedRevision: string }).expectedRevision)).toEqual([hex(1), hex(2)]);
  expect(o.broken).toEqual([]);
});

/** A draft invoice whose first save gets no answer, both tries: `written` or not. */
async function invoiceAfterLostSave(page: Page, lang: 'fr' | 'ar', written: boolean) {
  const demo = invoicingServer(ordersState(), { live: true }).entries;
  const ask = (op: FixtureEntry['op'], raw: unknown) => demo.find((e) => e.op.name === op.name)!.answer(raw);
  let at = 1;
  let losing = 2;
  const left = new Map<string, string>();
  const old = (raw: unknown) => (raw as { expectedRevision?: string }).expectedRevision !== hex(at);
  const changed = { status: 409, body: { code: 'draft_changed' } };
  const doc = () => (ask(invoicesGet, { invoiceId: FORM_INVOICES.draft }).body as { data: { status: string; ttcCentimes: number; dueDate: string | null; lines: { qty: string }[] } }).data;
  const entries: FixtureEntry[] = [
    { op: invoicesGet, answer: () => ({ status: 200, body: { data: { ...doc(), revision: hex(at) } } }) },
    { op: invoicesUpdate, answer: (raw) => {
      const event = (raw as { clientEventId: string }).clientEventId;
      const lose = losing-- > 0;
      if (lose && !written) throw new Error('dropped');
      if (!left.has(event)) {
        if (old(raw)) return changed;
        const a = ask(invoicesUpdate, raw);
        if (a.status !== 200) return a;
        at += 1;
        left.set(event, hex(at));
      }
      if (lose) throw new Error('dropped');
      return { status: 200, body: { data: { ok: true, revision: left.get(event) } } };
    } },
    { op: invoicesPost, answer: (raw) => (old(raw) ? changed : ask(invoicesPost, raw)) },
  ];
  const seen = await mockApi(page, { invoicingLive: true, first: entries.flatMap((e) => Array.from({ length: 40 }, () => e)) });
  await page.goto(`/a/ventes/factures/${FORM_INVOICES.draft}?lang=${lang}`);
  const w = WORDS[lang];
  const words = lang === 'fr' ? fr : ar;
  const qty = page.getByRole('textbox', { name: w.qty, exact: true });
  await expect(qty).toHaveValue('2');
  const save = page.getByRole('button', { name: w.save, exact: true }).first();
  await qty.fill('7');
  await qty.press('Tab');
  await save.click();
  await expect.poll(() => seen.filter((r) => r.path === '/v1/op/invoices.update').length).toBe(2);
  await expect(page.getByRole('alert').first()).toBeVisible();
  return { w, words, qty, save, doc, discard: (lang === 'fr' ? frViews : arViews).form.discard };
}
/** 1704000 -> the figures of "17 040,00 DH", whatever stands between them. */
const figures = (text: string) => text.replace(/[^\d,]/g, '');
const amount = (centimes: number) => (centimes / 100).toFixed(2).replace('.', ',');

for (const [how, written] of [['written', true], ['never written', false]] as const) {
  test(`a lost save (${how}), typed back, then Confirmer: the amount of the window is the amount posted`, async ({ page }, info) => {
    const { w, words, qty, doc } = await invoiceAfterLostSave(page, langOf(info.project.name), written);
    await qty.fill('2');
    await qty.press('Tab');
    await page.getByRole('button', { name: w.confirm, exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    const row = dialog.locator('dl > div').filter({ hasText: words.postConfirm.ttc }).locator('dd');
    await expect(row).toBeVisible();
    const shown = figures(await row.innerText());
    await dialog.getByRole('button', { name: words.postConfirm.confirm }).click();
    await expect.poll(() => doc().status).toBe('posted');
    expect(shown).toBe(amount(doc().ttcCentimes));
    expect(doc()).toMatchObject({ ttcCentimes: 1704000, lines: [{ qty: '2.000' }, {}] });
  });

  test(`a lost save (${how}), given up, then the date: what is saved is what the screen shows`, async ({ page }, info) => {
    const { w, words, qty, save, doc, discard } = await invoiceAfterLostSave(page, langOf(info.project.name), written);
    await page.getByRole('button', { name: discard, exact: true }).first().click();
    // read again: the draft as the server holds it
    await expect(qty).toHaveValue(written ? '7' : '2');
    const due = page.getByRole('textbox', { name: words.factureForm.dueDate, exact: true });
    await due.fill('28/12/2026');
    await due.press('Tab');
    const shown = `${await qty.inputValue()}.000`;
    await save.click();
    await expect(page.getByText(w.saved, { exact: true })).toBeVisible();
    expect(doc()).toMatchObject({ dueDate: '2026-12-28', ttcCentimes: written ? 4404000 : 1704000, lines: [{ qty: shown }, {}] });
    await expect(page.locator('.o-form-view')).toContainText(new RegExp(amount(doc().ttcCentimes).replace(/\B(?=(\d{3})+,)/g, '\\s')));
  });
}

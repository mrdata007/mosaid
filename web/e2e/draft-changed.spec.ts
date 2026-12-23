// 1608 in a real browser: the box « Ce brouillon a changé » and its four ways out. Where scrollIntoView answers a Promise (recent
// Chrome), a box that returned it from its effect broke the page as it went away, and the typed text with it; jsdom does not show it.
import { expect, test, type Page } from '@playwright/test';
import { quotesConfirm, quotesGet, quotesUpdate } from '@erp/contract';
import type { FixtureEntry } from '../src/api/transport';
import { demoQuote } from '../src/apps/ventes/fixtures';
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

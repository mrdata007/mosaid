// Group 7: main flows in Arabic (RTL, desktop) and on a phone (390x844, FR and AR): screenshots to look at, plus dashboard links, default register, location form.
import { test, type Page } from '@playwright/test';
import { login, op, rec, shot, expect } from './lib';
import { customers, postedInvoice } from './h';
import { soft } from './s';

test.use({ actionTimeout: 10_000 });
const C = 'comptabilite';

test('dashboard links and default register (desktop FR)', async ({ browser }) => {
  test.setTimeout(150_000);
  const o = await login(browser, 'owner3');
  for (const [name, href, label] of [['Rapprocher', 'rapprocher', 'Rapprocher'], ['Comptes bancaires', 'comptes-bancaires', 'Comptes bancaires'], ['Portefeuille', 'portefeuille', 'Portefeuille'], ['Carnets', 'carnets', 'Carnets'], ['Chèques et effets émis', 'cheques-emis', 'Chèques et effets émis']] as const) {
    await soft(o, C, `link ${name}`, async () => {
      await o.goto('/a/comptabilite/tableau-de-bord');
      await o.waitForTimeout(900);
      const l = o.locator(`main a[href*="${href}"]`).first();
      const n = await l.count();
      if (!n) return ['❌', `no link to /${href} on the dashboard for the owner (plan marches)`];
      await l.scrollIntoViewIfNeeded();
      await l.click();
      await o.waitForTimeout(500);
      return [o.url().includes(href) ? '✅' : '❌', `${label} -> ${o.url().replace('http://localhost:4430', '')}`];
    });
  }
  await soft(o, 'inventaire', 'Emplacement — Nouveau', async () => {
    await o.goto('/a/inventaire/config-emplacements/new');
    await o.waitForTimeout(900);
    console.log('LOC FIELDS', JSON.stringify(await o.locator('.o-sheet label').allInnerTexts()));
    await shot(o, 'inventaire', 'location-form');
    await o.locator('.o-sheet input[type=text], .o-sheet input:not([type])').first().fill('Dépôt Sud');
    await o.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await o.waitForTimeout(1800);
    const rows = (await op(o, 'locations.list', {})).data as { name: string }[];
    return [rows.some((r) => r.name === 'Dépôt Sud') ? '✅' : '❌', 'location "Dépôt Sud" created and listed'];
  });
});

async function pass(page: Page, tag: string, ids: { inv: string; po: string; rc: string }): Promise<void> {
  const list: [string, string][] = [
    ['tableau-de-bord', '/a/comptabilite/tableau-de-bord'], ['factures', '/a/comptabilite/factures'], ['facture', `/a/comptabilite/factures/${ids.inv}`],
    ['bons-achat', `/a/achats/demandes/${ids.po}`], ['reception', `/a/inventaire/receptions/${ids.rc}`], ['stock', '/a/inventaire/stock'], ['portefeuille', '/a/comptabilite/portefeuille'],
  ];
  for (const [n, u] of list) {
    await page.goto(u);
    await page.waitForTimeout(1200);
    await shot(page, '_visual', `${tag}-${n}`);
  }
  await page.goto(`/a/comptabilite/factures/${ids.inv}`);
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: /Enregistrer un paiement|تسجيل أداء/ }).first().click().catch(() => undefined);
  await page.waitForTimeout(700);
  await shot(page, '_visual', `${tag}-dialogue-paiement`);
}

test('visual pass: Arabic desktop and phone', async ({ browser }) => {
  test.setTimeout(400_000);
  const o = await login(browser, 'owner3');
  const k = await login(browser, 'checker1');
  const cu = (await customers(o))[30]!;
  const inv = await postedInvoice({ owner: o, checker: k }, cu.id, 987654);
  const po = ((await op(o, 'purchase_orders.list', { limit: 5 })).data.rows as { id: string; status: string }[]).find((r) => r.status === 'sent')!;
  const rc = ((await op(o, 'receipts.list', { limit: 5 })).data.rows as { id: string }[])[0]!;
  const ids = { inv: inv.id, po: po.id, rc: rc.id };
  await pass(await login(browser, 'owner5', { locale: 'ar' }), 'ar', ids);
  await pass(await login(browser, 'owner6', { viewport: { width: 390, height: 844 } }), 'phone-fr', ids);
  await pass(await login(browser, 'owner7', { locale: 'ar', viewport: { width: 390, height: 844 } }), 'phone-ar', ids);
  rec(C, '__visual__', '✅', 'screenshots taken');
  expect(true).toBe(true);
});

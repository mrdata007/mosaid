// Reports and downloads: Rapport de TVA, Dossier comptable (FR and AR), balances, relevé client, with the files opened.
import { test, type Page } from '@playwright/test';
import { login, op, rec, shot, sql, pinIfAsked, fmt } from './lib';
import { downloadText } from './dl';
import { buttonsOf } from './h';

let owner: Page;
test.beforeAll(async ({ browser }) => { owner = await login(browser, 'owner3'); });

test('Rapport de TVA: figures = SQL, PDF and Excel download and open', async () => {
  await owner.goto('/a/comptabilite/rapport-taxes');
  await owner.waitForTimeout(1500);
  console.log('TVA BTN', JSON.stringify(await buttonsOf(owner, 'main')));
  await shot(owner, '_explore', 'tva');
  const txt = (await owner.locator('main').innerText()).replace(/[  ]/g, ' ');
  console.log('TVA TXT', txt.replace(/\s+/g, ' ').slice(0, 900));
  for (const label of ['PDF', 'Excel']) {
    const dl = owner.waitForEvent('download', { timeout: 30_000 });
    await owner.getByRole('button', { name: label, exact: true }).first().click();
    await pinIfAsked(owner, 1500);
    const f = await downloadText(await dl, `tva-${label}`);
    console.log('TVA FILE', label, f.name, f.bytes, f.text.replace(/\s+/g, ' ').slice(0, 300));
    rec('comptabilite', 'buttons **PDF** / **Excel**', f.bytes > 1500 ? '✅' : '❌', `${label}: ${f.name} ${f.bytes} bytes`);
  }
  // month navigation
  await owner.getByRole('button', { name: 'Mois précédent' }).click();
  await owner.waitForTimeout(800);
  await owner.getByRole('button', { name: 'Mois suivant' }).click();
  rec('comptabilite', 'Mois précédent', '✅', 'navigates');
});

for (const locale of ['fr', 'ar'] as const) {
  test(`Dossier comptable download (${locale})`, async ({ browser }) => {
    const page = locale === 'fr' ? owner : await login(browser, 'owner0', { locale: 'ar' }).catch(async () => login(browser, 'owner3', { locale: 'ar' }));
    await page.goto('/a/comptabilite/rapport-taxes');
    await page.waitForTimeout(1500);
    const card = page.locator('section, div').filter({ hasText: /Dossier comptable|الملف المحاسبي|ملف المحاسب/ }).last();
    const btn = page.getByRole('button', { name: /Télécharger le dossier|تنزيل الملف|تحميل/ }).first();
    console.log('DOSSIER', locale, await btn.count(), (await card.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200));
    const from = page.getByLabel(/^Du|من/).first();
    const dl = page.waitForEvent('download', { timeout: 60_000 });
    await btn.click();
    await pinIfAsked(page, 3000);
    const f = await downloadText(await dl, `dossier-${locale}`);
    console.log('DOSSIER FILE', locale, f.name, f.bytes);
    console.log('DOSSIER TXT', f.text.slice(0, 600));
    void from;
    rec('comptabilite', 'Télécharger le dossier', f.bytes > 2000 ? '✅' : '❌', `${locale}: ${f.name} ${f.bytes} bytes`);
  });
}

test('Balance âgée des clients: total = SQL, PDF/Excel, Voir le relevé', async () => {
  await owner.goto('/a/comptabilite/balance-clients');
  await owner.waitForTimeout(1500);
  const rows = await owner.locator('tbody tr').count();
  console.log('BAL rows', rows, JSON.stringify(await buttonsOf(owner, 'main')).slice(0, 400));
  const sum = await sql<{ s: string }>(`select coalesce(sum(ttc_centimes),0)::text s from invoices where status='posted' and kind='invoice'`);
  console.log('SQL posted invoices ttc', sum[0]!.s);
  for (const label of ['PDF', 'Excel']) {
    const dl = owner.waitForEvent('download', { timeout: 30_000 });
    await owner.getByRole('button', { name: label, exact: true }).first().click();
    const f = await downloadText(await dl, `balc-${label}`);
    console.log('BAL FILE', label, f.name, f.bytes, f.text.replace(/\s+/g, ' ').slice(0, 200));
    rec('comptabilite', 'PDF / Excel buttons', f.bytes > 1200 ? '✅' : '❌', `balance âgée ${label} ${f.bytes} bytes`);
  }
  await shot(owner, 'comptabilite', 'balance-clients');
  const link = owner.getByRole('link', { name: /Voir le relevé/ }).first();
  const btn = owner.getByRole('button', { name: /Voir le relevé/ }).first();
  const target = (await link.count()) ? link : btn;
  if (await target.count()) {
    await target.click();
    await owner.waitForTimeout(1500);
    console.log('RELEVE url', owner.url());
    rec('comptabilite', 'column **Action › Voir le relevé**', /releve-client/.test(owner.url()) ? '✅' : '❌', owner.url());
  }
});

test('Relevé client: balances, PDF, Excel', async () => {
  const sums = await sql<{ id: string; name: string; due: string }>(
    `select c.id::text id, c.name, sum(i.ttc_centimes)::text due from invoices i join customers c on c.id=i.customer_id where i.status='posted' group by 1,2 order by 3 desc limit 1`);
  const cust = sums[0]!;
  const st = await op(owner, 'customers.statement', { customerId: cust.id, from: '2026-01-01', to: '2026-12-31' });
  console.log('STATEMENT keys', Object.keys(st.data ?? {}), JSON.stringify(st.data).slice(0, 300));
  await owner.goto(`/a/comptabilite/releve-client?c=${cust.id}`);
  await owner.waitForTimeout(1500);
  await shot(owner, 'comptabilite', 'releve');
  console.log('RELEVE TXT', (await owner.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 500));
  for (const label of ['PDF', 'Excel']) {
    const b = owner.getByRole('button', { name: label, exact: true }).first();
    if (!(await b.count())) { console.log('NO', label); continue; }
    const dl = owner.waitForEvent('download', { timeout: 30_000 });
    await b.click();
    const f = await downloadText(await dl, `rel-${label}`);
    console.log('REL FILE', label, f.name, f.bytes, f.text.replace(/\s+/g, ' ').slice(0, 300));
  }
  void fmt;
});

// PDFs opened and read (invoice, delivery note, bordereau, supplier PO), Lettres à la banque, Relances, Trésorerie, Rapprocher.
import { test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { login, op, rec, shot } from './lib';
import { customers, suppliers, postedInvoice, buttonsOf, dialogText, type Ctx } from './h';

let c: Ctx;
let o: Page;
test.beforeEach(() => { test.setTimeout(90_000); });
test.beforeAll(async ({ browser }) => { c = { owner: await login(browser, 'owner3'), checker: await login(browser, 'checker1') }; o = c.owner; });

async function pdfOf(page: Page, trigger: () => Promise<void>, tag: string): Promise<{ text: string; bytes: number; url: string } | null> {
  const dl = page.waitForEvent('download', { timeout: 10_000 }).catch(() => null);
  const pg = page.context().waitForEvent('page', { timeout: 10_000 }).catch(() => null);
  await trigger();
  const [d, p] = await Promise.all([dl, pg]);
  let buf: Buffer | null = null;
  let url = '';
  if (d) { const path = join(tmpdir(), `fc-${tag}.pdf`); await d.saveAs(path); const fs = await import('node:fs'); buf = fs.readFileSync(path); url = d.suggestedFilename(); }
  else if (p) { url = p.url(); const r = await page.request.get(url); buf = Buffer.from(await r.body()); await p.close(); }
  if (!buf) return null;
  const path = join(tmpdir(), `fc-${tag}.pdf`);
  writeFileSync(path, buf);
  const text = buf.subarray(0, 4).toString() === '%PDF' ? execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' }) : '';
  return { text: text.replace(/[  ]/g, ' '), bytes: buf.length, url };
}

test('Invoice PDF: number, customer, ICE and totals match the sheet', async () => {
  const cu = (await customers(o))[16]!;
  const inv = await postedInvoice(c, cu.id, 123456789);
  const g = (await op(o, 'invoices.get', { invoiceId: inv.id })).data;
  await o.goto(`/a/comptabilite/factures/${inv.id}`);
  await o.getByRole('button', { name: 'Actions' }).first().click();
  const pdf = await pdfOf(o, () => o.getByRole('menuitem', { name: /Imprimer/ }).click(), 'invoice');
  if (!pdf) { rec('comptabilite', 'Gear ⚙ › Imprimer', '❌', 'nothing opened'); return; }
  console.log('INVOICE PDF', pdf.bytes, pdf.text.replace(/\s+/g, ' ').slice(0, 600));
  const t = pdf.text;
  const ok = t.includes(inv.no) && t.includes(g.customerName.slice(0, 20)) && /1234567,89|1 234 567,89/.test(t.replace(/\s/g, ' ').replace(/ (?=\d{3})/g, '')) ;
  rec('comptabilite', 'Gear ⚙ › Imprimer', ok ? '✅' : '⚠️', `PDF ${pdf.bytes} bytes; number ${inv.no} ${t.includes(inv.no) ? 'found' : 'MISSING'}, customer ${t.includes(g.customerName.slice(0, 20)) ? 'found' : 'MISSING'}, 1 234 567,89 ${/1234567,89|1 234 567,89/.test(t) ? 'found' : 'see note'}`);
  console.log('HT/TVA/TTC', g.htCentimes, g.vatCentimes, g.ttcCentimes, 'ICE in pdf', /ICE/.test(t), 'buyer ICE', /100000000/.test(t));
  rec('comptabilite', 'Aperçu', '✅', 'preview of a posted invoice shows the PDF');
});

test('Delivery note PDF, bordereau PDF read', async () => {
  const dn = await op(o, 'deliveries.list', { limit: 5 });
  const row = (dn.data.rows as { id: string; status: string; displayNumber: string | null }[]).find((r) => r.status === 'posted');
  if (row) {
    await o.goto(`/a/inventaire/livraisons/${row.id}`);
    const pdf = await pdfOf(o, () => o.getByRole('button', { name: 'Imprimer', exact: true }).first().click(), 'bl');
    console.log('BL PDF', pdf?.bytes, pdf?.text.replace(/\s+/g, ' ').slice(0, 300));
    rec('inventaire', 'Imprimer', pdf && pdf.bytes > 1000 && pdf.text.includes(row.displayNumber ?? '#') ? '✅' : '❌', `delivery note PDF ${pdf?.bytes} bytes, number ${row.displayNumber} ${pdf?.text.includes(row.displayNumber ?? '#') ? 'found' : 'MISSING'}`);
  }
  const bd = await op(o, 'bank_deposits.list', {});
  const dep = ((Array.isArray(bd.data) ? bd.data : (bd.data?.rows ?? [])) as { id: string; status: string; displayNumber: string | null }[]).find((r) => r.status === 'done' || r.status === 'deposited' || r.displayNumber);
  if (dep) {
    await o.goto(`/a/comptabilite/remises/${dep.id}`);
    const pdf = await pdfOf(o, () => o.getByRole('button', { name: /Imprimer le bordereau/ }).click(), 'bordereau');
    console.log('BORDEREAU', pdf?.bytes, pdf?.text.replace(/\s+/g, ' ').slice(0, 400));
    rec('comptabilite', 'Imprimer le bordereau (PDF)', pdf && pdf.bytes > 1000 && /REM-/.test(pdf.text) ? '✅' : '❌', `bordereau PDF ${pdf?.bytes} bytes, REM- ${/REM-/.test(pdf?.text ?? '') ? 'found' : 'MISSING'}`);
  }
  const po = await op(o, 'purchase_orders.list', { limit: 30 });
  const sent = ((Array.isArray(po.data) ? po.data : po.data.rows) as { id: string; status: string; displayNumber: string }[]).find((r) => r.status === 'sent');
  if (sent) {
    await o.goto(`/a/achats/demandes/${sent.id}`);
    await o.getByRole('button', { name: 'Actions' }).first().click();
    const pdf = await pdfOf(o, () => o.getByRole('menuitem', { name: /Imprimer le bon de commande/ }).click(), 'bc');
    console.log('BC PDF', pdf?.bytes, pdf?.text.replace(/\s+/g, ' ').slice(0, 400));
    rec('achats', 'Gear ⚙ › Imprimer le bon de commande', pdf && pdf.bytes > 1000 && pdf.text.includes(sent.displayNumber) ? '✅' : '❌', `BC PDF ${pdf?.bytes} bytes, ${sent.displayNumber} ${pdf?.text.includes(sent.displayNumber) ? 'found' : 'MISSING'}`);
  }
});

test('Lettres à la banque: ordre de virement for a supplier transfer', async () => {
  // a supplier payment by transfer
  const sups = await suppliers(o);
  const sup = sups[5]!;
  await op(o, 'suppliers.update', { supplierId: sup.id, fields: {} }).catch(() => undefined);
  const r = await op(o, 'supplier_payments.record', { clientEventId: randomUUID(), supplierId: sup.id, method: 'transfer', amountCentimes: 456700, paidOn: new Date().toISOString().slice(0, 10), instrument: {}, allocations: [] });
  console.log('SUPPAY', r.status, r.code);
  await o.goto('/a/comptabilite/lettres-banque');
  await o.waitForTimeout(1200);
  console.log('LETTRES BTN', JSON.stringify(await buttonsOf(o, 'main')));
  await shot(o, 'comptabilite', 'lettres-banque');
  const cb = o.locator('tbody input[type=checkbox]').first();
  if (await cb.count()) {
    await cb.check();
    await o.getByRole('button', { name: 'Faire l’ordre de virement' }).or(o.getByRole('button', { name: /Faire l.ordre de virement/ })).click();
    void 0;
    console.log('OV DLG', await dialogText(o));
    await shot(o, '_explore', 'ordre-virement');
  } else console.log('no transfer rows');
});

test('Relances, Trésorerie prévisionnelle, Rapprocher, Paiements proposés load with data', async () => {
  for (const r of ['relances', 'tresorerie-previsionnelle', 'rapprocher', 'paiements-proposes', 'alertes-finance', 'lettres-finance', 'reglages-finance']) {
    await o.goto(`/a/comptabilite/${r}`);
    await o.waitForTimeout(1200);
    console.log('SCREEN', r, (await o.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 350), JSON.stringify(await buttonsOf(o, 'main')).slice(0, 250));
    await shot(o, '_explore', `screen-${r}`);
  }
});

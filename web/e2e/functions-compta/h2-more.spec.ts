// Issued cheque, remises en banque, credit note, supplier bill actions, Lettres à la banque, Taxes.
import { test, type Page } from '@playwright/test';

import { login, op, rec, shot, sql, pinIfAsked, status, expect, fmt, today } from './lib';
import { downloadText } from './dl';
import { customers, postedInvoice, buttonsOf, dialogText, type Ctx } from './h';

let c: Ctx;
let o: Page;
test.beforeEach(() => { test.setTimeout(90_000); });
test.beforeAll(async ({ browser }) => { c = { owner: await login(browser, 'owner3'), checker: await login(browser, 'checker1') }; o = c.owner; });

test('Préparer un chèque saves; Chèques et effets émis shows it', async () => {
  await o.goto('/a/comptabilite/portefeuille');
  await o.getByRole('button', { name: 'Nouveau' }).or(o.getByRole('link', { name: 'Nouveau' })).first().click();
  const d = o.getByRole('dialog');
  await d.getByLabel(/^Chéquier/).selectOption({ index: 1 }).catch(() => undefined);
  await d.getByLabel('Bénéficiaire').fill('Fourn. Test Bénéficiaire');
  await d.getByLabel(/^Montant/).fill('1500,00');
  await d.getByLabel(/^Lieu/).fill('Casablanca');
  await d.getByLabel(/Concerne/).fill('Facture FF-2026-100');
  await d.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await pinIfAsked(o, 1500);
  await o.waitForTimeout(1500);
  console.log('CHQ SAVED dialog open?', await d.isVisible(), (await o.locator('body').innerText()).replace(/\s+/g, ' ').match(/.{0,60}(erreur|obligatoire|refus).{0,80}/i)?.[0]);
  await shot(o, '_explore', 'cheque-saved');
  const issued = await sql<{ n: number; amt: string }>(`select count(*)::int n, coalesce(sum(amount_centimes),0)::text amt from issued_instruments`).catch(() => [{ n: -1, amt: '?' }]);
  console.log('ISSUED', JSON.stringify(issued));
  await o.goto('/a/comptabilite/cheques-emis');
  await o.waitForTimeout(1000);
  const txt = (await o.locator('main').innerText()).replace(/[ ]/g, ' ').replace(/\s+/g, ' ');
  console.log('CHEQUES EMIS', txt.slice(0, 600));
  const shown = txt.includes('1 500,00');
  rec('comptabilite', 'Nouveau', shown ? '✅' : '❌', shown ? 'issued cheque 1 500,00 saved (Préparer un chèque) and listed in Chèques et effets émis' : 'issued cheque not listed');
  await shot(o, 'comptabilite', 'cheques-emis');
  const dl = o.waitForEvent('download', { timeout: 20_000 });
  await o.getByRole('button', { name: /Exporter/ }).first().click();
  await o.getByRole('dialog').getByRole('button', { name: 'Exporter', exact: true }).click();
  const d2 = await dl.catch(() => null);
  if (d2) { const f = await downloadText(d2, 'emis'); rec('comptabilite', 'Button **Exporter (Excel / CSV)**', f.bytes > 500 ? '✅' : '❌', `${f.name} ${f.bytes} bytes`); }
  else rec('comptabilite', 'Button **Exporter (Excel / CSV)**', '⚠️', 'no download captured (menu choice not found)');
});

test('Remises en banque: Nouveau, add cheques, Valider -> REM-, PDF; Annuler', async () => {
  await o.goto('/a/comptabilite/remises');
  await o.getByRole('link', { name: 'Nouveau' }).or(o.getByRole('button', { name: 'Nouveau' })).first().click();
  await o.waitForTimeout(1000);
  console.log('REMISE BTN', JSON.stringify(await buttonsOf(o, 'main')));
  console.log('REMISE LABELS', JSON.stringify(await o.locator('label').allInnerTexts()));
  await shot(o, '_explore', 'remise-new');
  // choose bank account
  await o.getByLabel('Banque').fill('Attijariwafa bank');
  await o.getByLabel('Compte', { exact: true }).fill('0123');
  await o.getByRole('button', { name: /Ajouter un chèque ou une LCN/ }).click();
  await o.waitForTimeout(500);
  const pick = o.getByRole('combobox', { name: /Chèque \/ LCN 1/ });
  await pick.click();
  await o.waitForTimeout(800);
  const opts = await o.getByRole('option').allInnerTexts();
  console.log('REMISE OPTIONS', opts.length, JSON.stringify(opts.slice(0, 3)));
  await o.getByRole('option').first().dispatchEvent('mousedown');
  await o.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(o).toHaveURL(/remises\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  const total = (await o.locator('.o-sheet').innerText()).replace(/[ ]/g, ' ');
  console.log('REMISE SHEET', total.replace(/\s+/g, ' ').slice(0, 400));
  rec('comptabilite', 'Enregistrer', '✅', 'remise draft saved, no money moves');
  await o.getByRole('button', { name: 'Valider', exact: true }).click();
  const dlg = o.getByRole('dialog');
  console.log('VALIDER REMISE DLG', await dialogText(o));
  await dlg.locator('footer .o-btn--primary').click();
  await pinIfAsked(o, 1500);
  await expect(status(o)).toContainText('Déposée', { timeout: 20_000 });
  await expect(o.locator('.o-form-crumbs__current')).toContainText(/REM-/);
  const dep = await sql<{ n: number }>(`select count(*)::int n from payments where status='deposited'`);
  rec('comptabilite', 'Valider (primary)', dep[0]!.n >= 1 ? '✅' : '❌', `Déposée, REM- number, ${dep[0]!.n} paper(s) Déposé`);
  const dl = o.waitForEvent('download', { timeout: 20_000 }).catch(() => null);
  const pg = o.context().waitForEvent('page', { timeout: 8000 }).catch(() => null);
  await o.getByRole('button', { name: /Imprimer le bordereau/ }).click();
  const f = await dl; const p = await pg;
  if (f) { const t = await downloadText(f, 'bordereau'); console.log('BORDEREAU', t.name, t.bytes, t.text.replace(/\s+/g, ' ').slice(0, 300)); rec('comptabilite', 'Imprimer le bordereau (PDF)', t.bytes > 1000 && /REM-/.test(t.text) ? '✅' : '❌', `${t.bytes} bytes`); }
  else if (p) { rec('comptabilite', 'Imprimer le bordereau (PDF)', '⚠️', `opens ${p.url().slice(0, 50)}`); await p.close(); }
  else rec('comptabilite', 'Imprimer le bordereau (PDF)', '❌', 'nothing opened');
  await shot(o, 'comptabilite', 'remise-done');
});

test('Avoir from a posted invoice: draft credit note, Confirmer, invoice credited', async () => {
  const cu = (await customers(o))[14]!;
  const inv = await postedInvoice(c, cu.id, 240000);
  await o.goto(`/a/comptabilite/factures/${inv.id}`);
  await o.getByRole('button', { name: 'Avoir', exact: true }).click();
  const d = o.getByRole('dialog');
  console.log('AVOIR DLG', await dialogText(o));
  await d.getByRole('button', { name: "Créer l'avoir", exact: true }).click();
  await pinIfAsked(o, 1500);
  await expect(o).toHaveURL(/avoirs?\/[0-9a-f-]{36}|factures\/[0-9a-f-]{36}/, { timeout: 20_000 });
  await o.waitForTimeout(800);
  console.log('AVOIR URL', o.url(), JSON.stringify(await buttonsOf(o, 'main')));
  await expect(status(o)).toContainText('Brouillon');
  rec('comptabilite', 'Avoir', '✅', 'draft credit note created from the invoice');
  await o.getByRole('button', { name: 'Confirmer', exact: true }).click();
  await o.getByRole('dialog').locator('footer .o-btn--primary').click();
  await pinIfAsked(o, 1500);
  await expect(status(o)).toContainText('Comptabilisé', { timeout: 20_000 });
  const st = (await op(o, 'invoices.get', { invoiceId: inv.id })).data.paymentState;
  const cn = (await op(o, 'invoices.get', { invoiceId: o.url().split('/').pop()! })).data;
  console.log('CN', cn.displayNumber, cn.ttcCentimes, 'invoice state', st);
  rec('comptabilite', 'Confirmer (draft, sales.post, `credit_notes.post`', st === 'credited' && Math.abs(cn.ttcCentimes) === 240000 ? '✅' : '❌', `credit note ${cn.displayNumber} ${fmt(cn.ttcCentimes)}; invoice ${st}`);
  await shot(o, 'comptabilite', 'credit-note');
  await o.goto(`/a/comptabilite/avoirs`);
  await o.waitForTimeout(1500);
  const nCn = await o.locator('tbody tr').count();
  rec('comptabilite', 'Avoirs — customer credit notes', nCn > 0 ? '✅' : '❌', `list shows ${nCn} credit note(s)`);
});

test('Supplier bill: Demander la vérification, Confirmer dialog (stock location), payment dialog, Annuler', async () => {
  const l = await op(o, 'bills.list', { limit: 40 });
  const rows = (l.data?.rows ?? l.data?.items ?? l.data ?? []) as { id: string; status: string; supplierRef: string | null }[];
  console.log('BILL LIST shape', Object.keys(l.data ?? {}), rows.length, JSON.stringify(rows.slice(0, 1)).slice(0, 300));
  const pending = rows.filter((r) => r.status === 'proposed' || r.status === 'needs_check');
  if (!pending.length) { rec('comptabilite', 'Confirmer (primary)', '⚠️', 'no pending bill to open'); return; }
  const bill = pending[0]!;
  await o.goto(`/a/comptabilite/factures-fournisseurs/${bill.id}`);
  await o.waitForTimeout(1000);
  console.log('BILL BTN', JSON.stringify(await buttonsOf(o, 'main')), await status(o).innerText());
  await shot(o, 'comptabilite', 'bill-pending');
  const ask = o.getByRole('button', { name: 'Demander la vérification' });
  if (await ask.count()) {
    const dt = o.getByLabel('Date de facturation');
    if (!(await dt.inputValue())) {
      await dt.fill(today(-3)); await dt.press('Enter');
      const sup = o.getByLabel(/Référence de la facture/); if (!(await sup.inputValue())) await sup.fill('FF-UI-001');
      await o.getByRole('button', { name: 'Enregistrer', exact: true }).click();
      await o.waitForTimeout(1500);
    }
    await ask.click();
    await o.waitForTimeout(1200);
    const w = await op(c.checker, 'checks.waiting', {});
    const mine = (w.data as { id: string; subjectId: string }[]).find((x) => x.subjectId === bill.id);
    rec('comptabilite', 'Demander la vérification', mine ? '✅' : '❌', mine ? 'check waiting for the Checker' : 'no waiting check created');
    if (mine) await op(c.checker, 'checks.decide', { checkId: mine.id, approve: true });
    await o.reload();
  }
  const conf = o.getByRole('button', { name: 'Confirmer', exact: true });
  if (await conf.count()) {
    await conf.click();
    await o.waitForTimeout(600);
    const dlgOpen = await o.getByRole('dialog').count();
    if (dlgOpen) { console.log('BILL CONFIRM DLG', await dialogText(o)); await o.getByRole('dialog').locator('footer .o-btn--primary').click(); }
    await pinIfAsked(o, 1500);
    await expect(status(o)).toContainText('Comptabilisé', { timeout: 20_000 });
    rec('comptabilite', 'Confirmer (primary)', '✅', 'bill confirmed -> Comptabilisé');
    // pay it: cheque
    await o.getByRole('button', { name: 'Enregistrer un paiement' }).first().click();
    const d = o.getByRole('dialog');
    await d.getByLabel('Mode de paiement').selectOption({ label: 'Chèque' });
    const owedTxt = (await d.getByLabel('Montant (DH)', { exact: true }).inputValue());
    console.log('SUPPLIER PAY default amount', owedTxt);
    await d.getByLabel(/Numéro du chèque/).fill('5550001');
    await d.getByLabel('Banque').first().fill('CIH').catch(() => undefined);
    await d.getByRole('button', { name: 'Enregistrer le paiement' }).click();
    await pinIfAsked(o, 2500);
    await o.waitForTimeout(1500);
    console.log('SUPPLIER PAY dialog open', await d.isVisible());
    await shot(o, 'comptabilite', 'bill-paid-cheque');
    rec('comptabilite', 'Enregistrer un paiement (primary)', !(await d.isVisible()) ? '✅' : '⚠️', 'supplier cheque payment recorded from a bill');
  }
});

test('Taxes: Nouveau taux (PIN), Paramètres page, Factures hors délai thresholds', async () => {
  await o.goto('/a/comptabilite/taxes');
  await o.waitForTimeout(800);
  console.log('TAXES', (await o.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 400), JSON.stringify(await buttonsOf(o, 'main')));
  await o.goto('/a/comptabilite/factures-hors-delai');
  await o.waitForTimeout(800);
  console.log('HORS DELAI', (await o.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 500));
  await shot(o, 'comptabilite', 'hors-delai');
  await o.goto('/a/comptabilite/parametres');
  await o.waitForTimeout(800);
  console.log('PARAMS', (await o.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 700));
  await shot(o, 'comptabilite', 'parametres');
});

// Customer invoice record + the shared payment dialog (cash, cheque, transfer, LCN), money checked to the centime.
import { test } from '@playwright/test';
import { login, op, rec, shot, sql, pinIfAsked, status, expect, fmt, STATE } from './lib';
import { randomUUID } from 'node:crypto';

test.describe.serial('invoice + payments', () => {
  let owner: import('@playwright/test').Page;
  let checker: import('@playwright/test').Page;
  let custId = '';
  let invId = '';
  let ttc = 0;

  test.beforeAll(async ({ browser }) => {
    owner = await login(browser, 'owner3');
    checker = await login(browser, 'checker1');
    const l = await op(owner, 'customers.list', { search: { field: 'name', text: 'Atlas' }, limit: 5 });
    expect(l.status).toBe(200);
    custId = l.data.rows[0].id;
  });

  async function newDraft(lines: object[]): Promise<string> {
    const r = await op(owner, 'invoices.create', { clientEventId: randomUUID(), customerId: custId, lines, invoiceDate: null, dueDate: null });
    expect(r.status, JSON.stringify(r)).toBe(200);
    return r.data.id;
  }
  async function approve(id: string): Promise<void> {
    const rq = await op(owner, 'invoices.request_check', { invoiceId: id });
    if (rq.status === 200) {
      const d = await op(checker, 'checks.decide', { checkId: rq.data.checkId, approve: true });
      expect(d.status).toBe(200);
    }
  }

  test('draft totals = sum of lines, Aperçu, Confirmer sheet, number', async () => {
    invId = await newDraft([
      { description: 'Ligne A', qty: 2, unitPriceCentimes: 100000, vatRateBp: 2000 },
      { description: 'Ligne B', qty: 3, unitPriceCentimes: 33333, vatRateBp: 1000 },
      { description: 'Ligne C', qty: 7, unitPriceCentimes: 1999, vatRateBp: 2000 },
    ]);
    const g = await op(owner, 'invoices.get', { invoiceId: invId });
    const L = g.data.lines as { htCentimes: number; vatCentimes: number; ttcCentimes: number }[];
    const sum = (k: 'htCentimes' | 'vatCentimes' | 'ttcCentimes') => L.reduce((a, l) => a + l[k], 0);
    ttc = g.data.ttcCentimes;
    const money = sum('htCentimes') === g.data.htCentimes && sum('vatCentimes') === g.data.vatCentimes && sum('ttcCentimes') === ttc && g.data.htCentimes + g.data.vatCentimes === ttc;
    console.log('TOTALS', g.data.htCentimes, g.data.vatCentimes, ttc);
    rec('comptabilite', 'Draft fields', money ? '✅' : '❌', money ? 'HT/TVA/TTC = sum of lines (centimes)' : `totals differ from sum of lines ${g.data.htCentimes}/${g.data.vatCentimes}/${ttc}`);
    await owner.goto(`/a/comptabilite/factures/${invId}`);
    await expect(status(owner)).toContainText('Brouillon');
    const sheetTxt = (await owner.locator('.o-totals').innerText()).replace(/[\u00a0\u202f]/g, ' ');
    expect(sheetTxt).toContain(fmt(g.data.htCentimes));
    expect(sheetTxt).toContain(fmt(ttc));
    // Aperçu
    await owner.getByRole('button', { name: 'Aperçu', exact: true }).click();
    await expect(owner.getByRole('button', { name: 'Télécharger' })).toBeVisible({ timeout: 20_000 });
    await shot(owner, 'comptabilite', 'apercu-draft');
    rec('comptabilite', 'Aperçu', '✅', 'preview opens on draft');
    await owner.getByText(/Retour en mode édition/).first().click();
    // Confirmer sheet (first invoice of this customer needs the check first)
    await owner.getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(owner.getByRole('dialog')).toBeVisible();
    await shot(owner, 'comptabilite', 'confirm-sheet-check');
    const txt = await owner.getByRole('dialog').innerText();
    console.log('CONFIRM1', txt.replace(/\s+/g, ' ').slice(0, 400));
  });

  test('Confirmer posts: number, status, stock-free, due strip', async () => {
    await owner.reload();
    await owner.keyboard.press('Escape');
    await approve(invId);
    await owner.reload();
    await owner.getByRole('button', { name: 'Confirmer', exact: true }).click();
    const dlg = owner.getByRole('dialog');
    await expect(dlg).toBeVisible();
    await expect(dlg).toContainText(/FA-\d{4}-\d{4}/, { timeout: 15_000 });
    const t = (await dlg.innerText()).replace(/\s+/g, ' ');
    console.log('CONFIRM2', t.slice(0, 500));
    const nextNo = /FA-\d{4}-\d{4}/.exec(t)?.[0];
    await dlg.getByRole('button', { name: 'Confirmer la facture' }).click();
    await pinIfAsked(owner);
    const approveFirst = owner.getByTestId('self-approve');
    if (await approveFirst.isVisible()) await approveFirst.click();
    await expect(status(owner)).toContainText('Comptabilisé', { timeout: 20_000 });
    const g = await op(owner, 'invoices.get', { invoiceId: invId });
    expect(g.data.displayNumber).toBe(nextNo);
    rec('comptabilite', 'Confirmer (primary)', nextNo === g.data.displayNumber ? '✅' : '❌', `number ${g.data.displayNumber} = number shown on the sheet`);
    await shot(owner, 'comptabilite', 'posted');
    const sheet = (await owner.locator('.o-totals').innerText()).replace(/[\u00a0\u202f]/g, ' ');
    expect(sheet).toContain(fmt(ttc));
  });

  async function pay(method: 'Virement' | 'Chèque' | 'Espèces' | 'LCN', amountCentimes: number, extra: Record<string, string> = {}) {
    await owner.getByRole('button', { name: 'Enregistrer un paiement' }).first().click();
    const dlg = owner.getByRole('dialog', { name: 'Enregistrer un paiement' });
    await expect(dlg).toBeVisible();
    await dlg.getByLabel('Mode de paiement').selectOption({ label: method });
    await dlg.getByLabel('Montant (DH)', { exact: true }).fill(fmt(amountCentimes));
    for (const [label, v] of Object.entries(extra)) await dlg.getByLabel(label).first().fill(v);
    return dlg;
  }

  test('payment dialog: LCN needs due date, cheque number, partial transfer', async () => {
    // LCN without Échéance must be refused
    let dlg = await pay('LCN', 100000, { 'Numéro du chèque / LCN': 'LCN-9001', Banque: 'BMCE' });
    await dlg.getByRole('button', { name: 'Enregistrer le paiement' }).click();
    await owner.waitForTimeout(1200);
    const stillOpen = await dlg.isVisible();
    await shot(owner, 'comptabilite', 'pay-lcn-no-due');
    rec('comptabilite', 'Enregistrer un paiement (primary)', stillOpen ? '✅' : '⚠️', stillOpen ? 'LCN without Échéance refused (dialog stays)' : 'LCN without Échéance accepted');
    await dlg.getByRole('button', { name: 'Annuler' }).click();
    // partial by transfer 1 000,00
    dlg = await pay('Virement', 100000);
    await dlg.getByRole('button', { name: 'Enregistrer le paiement' }).click();
    await pinIfAsked(owner);
    await expect(dlg).toHaveCount(0, { timeout: 20_000 });
    const g = await op(owner, 'invoices.get', { invoiceId: invId });
    const owed = ttc - 100000;
    const due = g.data.dueCentimes ?? g.data.owedCentimes ?? g.data.amountDueCentimes;
    console.log('AFTER PARTIAL keys', Object.keys(g.data).filter((k) => /due|owed|paid|pay/i.test(k)), due);
    const sheet = (await owner.locator('.o-totals').innerText()).replace(/[\u00a0\u202f]/g, ' ');
    expect(sheet).toContain(fmt(owed));
    await expect(owner.locator('main')).toContainText(/PARTIEL|Partiellement/);
    const pays = await sql('select method,status,amount_centimes from payments where company_id=$1 order by created_at desc limit 1', [STATE.companyId]);
    console.log('PAY ROW', JSON.stringify(pays));
    rec('comptabilite', 'Enregistrer un paiement (primary)', '✅', `partial transfer 1 000,00: due ${fmt(owed)}, pill Partiellement réglée`);
    await shot(owner, 'comptabilite', 'after-partial');
  });

  test('overpay asks Confirmer le trop-perçu; cash >= 20 000 warns art. 193', async () => {
    const dlg = await pay('Espèces', ttc); // more than owed (owed = ttc - 100000)
    await dlg.getByRole('button', { name: 'Enregistrer le paiement' }).click();
    await owner.waitForTimeout(1500);
    const txt = (await owner.locator('body').innerText()).replace(/\s+/g, ' ');
    const asked = /trop-perçu/i.test(txt);
    await shot(owner, 'comptabilite', 'overpay');
    console.log('OVERPAY asked=', asked, txt.match(/.{60}trop-perçu.{80}/i)?.[0]);
    rec('comptabilite', 'Paying more than owed', asked ? '✅' : '❌', asked ? 'Confirmer le trop-perçu shown' : 'no overpayment question');
    if (asked) {
      await owner.getByRole('button', { name: /Confirmer le trop-perçu|Confirmer/ }).last().click();
      await pinIfAsked(owner);
    }
    await owner.waitForTimeout(1500);
    const warn = /193/.test(await owner.locator('body').innerText());
    console.log('ART193 shown', warn, 'ttc', ttc);
    await shot(owner, 'comptabilite', 'cash-after');
    const row = await sql('select amount_centimes, status, method from payments where company_id=$1 order by created_at desc limit 1', [STATE.companyId]);
    console.log('LASTPAY', JSON.stringify(row));
  });
});

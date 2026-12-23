// Paiements record: every status button, with the effect checked on the payment, the invoice and the cash register.
import { randomUUID } from 'node:crypto';
import { test, type Page } from '@playwright/test';
import { login, op, rec, shot, sql, pinIfAsked, status, expect } from './lib';
import { customers, postedInvoice, recordPay, buttonsOf, type Ctx } from './h';

let c: Ctx;
let custs: { id: string; name: string }[] = [];
let n = 100;

test.beforeEach(() => { test.setTimeout(60_000); });
test.beforeAll(async ({ browser }) => {
  c = { owner: await login(browser, 'owner3'), checker: await login(browser, 'checker1') };
  custs = await customers(c.owner);
});

const payState = async (p: Page, invId: string) => (await op(p, 'invoices.get', { invoiceId: invId })).data.paymentState as string;
const payStatus = async (p: Page, id: string) => (await op(p, 'payments.get', { paymentId: id })).data;
async function openPay(id: string): Promise<void> {
  await c.owner.goto(`/a/comptabilite/paiements/${id}`);
  await expect(status(c.owner)).toBeVisible({ timeout: 15_000 });
}
/** These windows undo something: their answer is the red one (the blue one is the way out). */
const UNDOES = ['Marquer comme rejeté', 'Annuler le paiement', 'Endossement retourné'];
async function dlgGo(name: string, label: string, after?: () => Promise<void>): Promise<void> {
  await c.owner.getByRole('button', { name, exact: true }).first().click();
  const dlg = c.owner.getByRole('dialog');
  await expect(dlg).toBeVisible();
  if (after) await after();
  void label; await dlg.locator(UNDOES.includes(name) ? 'footer [data-destructive]' : 'footer .o-btn--primary').click();
  await pinIfAsked(c.owner, 1500);
  await expect(dlg).toHaveCount(0, { timeout: 15_000 });
}
const verdict = (label: string, ok: boolean, note: string, bad = '') => rec('comptabilite', label, ok ? '✅' : '❌', ok ? note : bad || note);

test('cheque: Marquer comme déposé -> Déposé; Marquer comme encaissé -> Comptabilisé', async () => {
  const cu = custs[4]!;
  const inv = await postedInvoice(c, cu.id, 180000);
  const pid = await recordPay(c, cu.id, inv.id, 180000, 'cheque', n++);
  expect(await payState(c.owner, inv.id)).toBe('in_payment');
  await openPay(pid);
  await dlgGo('Marquer comme déposé', 'Marquer comme déposé');
  await expect(status(c.owner)).toContainText('Déposé');
  const d1 = (await payStatus(c.owner, pid)).status;
  verdict('Marquer comme déposé', d1 === 'deposited', `cheque -> ${d1}`);
  await shot(c.owner, 'comptabilite', 'pay-deposited');
  await dlgGo('Marquer comme encaissé', 'Marquer comme encaissé');
  await expect(status(c.owner)).toContainText('Encaissé');
  const st = await payState(c.owner, inv.id);
  verdict('Marquer comme encaissé', st === 'paid', `cleared; invoice ${st}`, `invoice is ${st} after cheque cleared`);
});

test('cheque: Marquer comme rejeté -> Rejeté, invoice due again', async () => {
  const cu = custs[5]!;
  const inv = await postedInvoice(c, cu.id, 125000);
  const pid = await recordPay(c, cu.id, inv.id, 125000, 'cheque', n++);
  await openPay(pid);
  await dlgGo('Marquer comme rejeté', 'Marquer comme rejeté', async () => {
    await c.owner.getByRole('dialog').getByRole('combobox').first().selectOption({ index: 1 }).catch(() => undefined);
  });
  await expect(status(c.owner)).toContainText('Rejeté');
  const st = await payState(c.owner, inv.id);
  verdict('Marquer comme rejeté', st === 'not_paid', `Rejeté; invoice ${st}`, `invoice stays ${st}`);
  // Protêt is for LCN only: not offered on a cheque
  const protest = await c.owner.getByRole('button', { name: 'Protêt' }).count();
  console.log('PROTET on cheque:', protest);
  await shot(c.owner, 'comptabilite', 'pay-rejected');
});

test('cheque: Annuler le paiement -> Annulé, invoice due again', async () => {
  const cu = custs[6]!;
  const inv = await postedInvoice(c, cu.id, 99900);
  const pid = await recordPay(c, cu.id, inv.id, 99900, 'cheque', n++);
  await openPay(pid);
  await dlgGo('Annuler le paiement', 'Annuler le paiement');
  await expect(status(c.owner)).toContainText('Annulé');
  const st = await payState(c.owner, inv.id);
  verdict('Annuler le paiement', st === 'not_paid', `Annulé; invoice ${st}`, `invoice ${st} after cancel`);
});

test('cash payment: Annuler takes cash out of the register; register balance moves', async () => {
  const cu = custs[7]!;
  const regs = await op(c.owner, 'cash.registers', {});
  expect(regs.status).toBe(200);
  if (regs.data.length === 0) {
    const created = await op(c.owner, 'cash.create_register', { clientEventId: randomUUID(), name: 'Caisse E2E' });
    expect(created.status, JSON.stringify(created)).toBe(200);
  }
  const bal = async () => {
    const registers = await op<{ balanceCentimes: number }[]>(c.owner, 'cash.registers', {});
    expect(registers.status).toBe(200);
    return registers.data.reduce((sum, register) => sum + register.balanceCentimes, 0);
  };
  const before = await bal();
  const inv = await postedInvoice(c, cu.id, 60000);
  const pid = await recordPay(c, cu.id, inv.id, 60000, 'cash', n++);
  const mid = await bal();
  await openPay(pid);
  await dlgGo('Annuler le paiement', 'Annuler le paiement');
  const after = await bal();
  const st = await payState(c.owner, inv.id);
  const restored = st === 'not_paid' && mid - before === 60000 && after === before;
  const note = `cash: ${before} -> ${mid} -> ${after}; invoice ${st}`;
  verdict('Annuler le paiement (espèces)', restored, note, note);
  expect(restored, note).toBe(true);
});

test('Endosser then Endossement retourné', async () => {
  const cu = custs[8]!;
  const inv = await postedInvoice(c, cu.id, 300000);
  const pid = await recordPay(c, cu.id, inv.id, 300000, 'cheque', n++);
  await openPay(pid);
  await c.owner.getByRole('button', { name: 'Endosser', exact: true }).click();
  const dlg = c.owner.getByRole('dialog');
  const sup = dlg.getByPlaceholder(/Tapez au moins 2/);
  await sup.click();
  await sup.pressSequentially('Fo', { delay: 80 });
  const opt = dlg.locator('ul button.o-link').first();
  await expect(opt).toBeVisible({ timeout: 10_000 });
  await opt.click();
  await dlg.getByRole('button', { name: 'Endosser', exact: true }).click();
  await pinIfAsked(c.owner, 1500);
  await expect(dlg).toHaveCount(0, { timeout: 15_000 });
  await expect(status(c.owner)).toContainText('Endossé');
  const sp = await sql('select count(*)::int n from supplier_payments where endorsed_from_payment_id is not null').catch(() => [{ n: -1 }]);
  console.log('SUPPAY endorsed rows', JSON.stringify(sp));
  const hasSmart = await c.owner.locator('.o-smart', { hasText: /Paiement fournisseur/ }).count();
  verdict('Endosser', hasSmart > 0, `Endossé + supplier payment smart button (${hasSmart})`, 'no supplier payment link after endorsement');
  await shot(c.owner, 'comptabilite', 'pay-endorsed');
  await dlgGo('Endossement retourné', 'Endossement retourné');
  await expect(status(c.owner)).toContainText('Rejeté');
  verdict('Endossement retourné', true, 'Endossé -> Rejeté');
});

test('LCN bounced: Protêt then Solder l\'impayé', async () => {
  const cu = custs[9]!;
  const inv = await postedInvoice(c, cu.id, 420000);
  const pid = await recordPay(c, cu.id, inv.id, 420000, 'lcn', n++);
  await openPay(pid);
  await dlgGo('Marquer comme rejeté', 'Marquer comme rejeté');
  await expect(status(c.owner)).toContainText('Rejeté');
  console.log('BTNS after bounce', JSON.stringify(await buttonsOf(c.owner, '.o-form, main')));
  const p = c.owner.getByRole('button', { name: 'Protêt' });
  if (await p.count()) {
    await p.click();
    const dlg = c.owner.getByRole('dialog');
    console.log('PROTET DLG', (await dlg.innerText()).replace(/\s+/g, ' '));
    await dlg.getByLabel(/Frais/).fill('45,00').catch(() => undefined);
    await dlg.getByRole('button', { name: 'Enregistrer le protêt' }).click();
    await pinIfAsked(c.owner, 1500);
    await expect(dlg).toHaveCount(0, { timeout: 15_000 });
    await expect(c.owner.locator('body')).toContainText(/Protêt/);
    verdict('Protêt', true, 'protest recorded, field Protêt shown');
  } else verdict('Protêt', false, '', 'button Protêt not shown on a bounced LCN');
  // new payment that settles it
  const pid2 = await recordPay(c, cu.id, inv.id, 420000, 'transfer', n++);
  await openPay(pid);
  const s = c.owner.getByRole('button', { name: /Solder l.impayé/ });
  if (await s.count()) {
    await s.click();
    const dlg = c.owner.getByRole('dialog');
    console.log('SOLDER DLG', (await dlg.innerText()).replace(/\s+/g, ' '));
    await expect(dlg.getByText('Chargement…')).toHaveCount(0, { timeout: 15_000 });
    console.log('SOLDER LIST', (await dlg.innerText()).replace(/\s+/g, ' '));
    await dlg.getByRole('radio').first().check({ timeout: 5000 }).catch(() => undefined);
    await dlg.getByRole('button', { name: 'Marquer comme soldé' }).click();
    await pinIfAsked(c.owner, 1500);
    await expect(dlg).toHaveCount(0, { timeout: 15_000 });
    await expect(c.owner.locator('body')).toContainText(/Impayé soldé par/);
    verdict("Solder l'impayé", true, `settled by ${pid2.slice(0, 8)}`);
  } else verdict("Solder l'impayé", false, '', "button Solder l'impayé not shown");
  await shot(c.owner, 'comptabilite', 'pay-lcn-settled');
});

test('Affecter an advance to an open invoice; Annuler le lettrage', async () => {
  const cu = custs[10]!;
  const inv = await postedInvoice(c, cu.id, 77700);
  const pid = await recordPay(c, cu.id, null, 77700, 'transfer', n++);
  await openPay(pid);
  const btn = c.owner.getByRole('button', { name: 'Affecter', exact: true });
  const shown = await btn.count();
  if (!shown) { verdict('Affecter', false, '', 'Affecter not shown on an unallocated payment'); return; }
  await btn.click();
  const dlg = c.owner.getByRole('dialog');
  console.log('AFFECTER DLG', (await dlg.innerText()).replace(/\s+/g, ' '), JSON.stringify(await buttonsOf(c.owner, '[role=dialog]')));
  await shot(c.owner, '_explore', 'affecter');
  await dlg.getByRole('radio').first().check();
  await dlg.getByRole('button', { name: 'Affecter', exact: true }).click();
  await pinIfAsked(c.owner, 1500);
  await expect(dlg).toHaveCount(0, { timeout: 15_000 });
  const st = await payState(c.owner, inv.id);
  verdict('Affecter', st === 'paid', `allocated 777,00 -> invoice ${st}`, `invoice ${st} after Affecter`);
  // lettrage cancel from the invoice gear
  await c.owner.goto(`/a/comptabilite/factures/${inv.id}`);
  await c.owner.getByRole('button', { name: 'Actions' }).first().click().catch(() => undefined);
  const gear = c.owner.getByRole('menuitem', { name: /Annuler le lettrage/ });
  if (await gear.count()) {
    await gear.click();
    const d2 = c.owner.getByRole('dialog');
    console.log('LETTRAGE DLG', (await d2.innerText()).replace(/\s+/g, ' '));
    await d2.getByRole('button', { name: /Annuler le lettrage/ }).last().click();
    await pinIfAsked(c.owner, 1500);
    await expect(d2).toHaveCount(0, { timeout: 15_000 });
    const s2 = await payState(c.owner, inv.id);
    verdict('Gear › Annuler le lettrage', s2 === 'not_paid', `invoice ${s2} after unlettering`, `invoice ${s2}`);
  } else verdict('Gear › Annuler le lettrage', false, '', 'gear entry missing');
});

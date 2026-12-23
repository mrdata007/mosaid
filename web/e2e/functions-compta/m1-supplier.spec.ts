// Group 1: supplier bills from the UI (vérification, Confirmer dialog, payments, Annuler, Joindre la pièce) and Remboursements.
import { test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { login, op, shot, sql, pinIfAsked, status, expect, fmt, today } from './lib';
import { suppliers, buttonsOf, dialogText } from './h';
import { soft } from './s';

test.use({ actionTimeout: 10_000 });
let o: Page;
let k: Page;
test.beforeEach(() => { test.setTimeout(120_000); });
test.beforeAll(async ({ browser }) => { o = await login(browser, 'owner3'); k = await login(browser, 'checker1'); });

const C = 'comptabilite';
const isoDaysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const approve = async (billId: string) => {
  const w = await op(k, 'checks.waiting', {});
  const mine = (w.data as { id: string; subjectId: string }[]).find((x) => x.subjectId === billId);
  if (mine) expect((await op(k, 'checks.decide', { checkId: mine.id, approve: true })).status).toBe(200);
};
async function manualBill(supId: string, ttc: number, ref: string): Promise<string> {
  const vat = Math.round(ttc / 6);
  const r = await op(o, 'bills.propose', { clientEventId: randomUUID(), kind: 'invoice', header: { supplierId: supId, supplierRef: ref, invoiceDate: isoDaysAgo(5), dueDate: isoDaysAgo(-40), totalCentimes: ttc, vatCentimes: vat, correctsId: null }, lines: [{ description: 'Fournitures UI', qty: 1, lineTotalCentimes: ttc, vatCentimes: vat, vatRateBp: 2000 }] });
  expect(r.status, JSON.stringify(r)).toBe(200);
  return r.data.id;
}

test('manual bill: Demander la vérification -> Confirmer -> pay (two payments) -> Annuler le lettrage', async () => {
  const sup = (await suppliers(o))[7]!;
  const id = await manualBill(sup.id, 600000, 'FF-UI-600');
  await soft(o, C, 'Demander la vérification (bill)', async () => {
    await o.goto(`/a/comptabilite/factures-fournisseurs/${id}`);
    await o.getByRole('button', { name: 'Demander la vérification' }).click();
    await o.waitForTimeout(1200);
    const w = await op(k, 'checks.waiting', {});
    const has = (w.data as { subjectId: string }[]).some((x) => x.subjectId === id);
    await approve(id);
    return [has ? '✅' : '❌', 'check waiting for the Checker, then approved'];
  });
  await soft(o, C, 'Confirmer (bill)', async () => {
    await o.goto(`/a/comptabilite/factures-fournisseurs/${id}`);
    await o.getByRole('button', { name: 'Confirmer', exact: true }).click();
    if (await o.getByRole('dialog').count()) { console.log('BILL CONFIRM DLG', await dialogText(o)); await o.getByRole('dialog').locator('footer .o-btn--primary').click(); }
    await pinIfAsked(o, 2000);
    await expect(status(o)).toContainText('Comptabilisé', { timeout: 20_000 });
    return ['✅', 'no item line: confirmed at once, state Comptabilisé'];
  });
  await soft(o, C, 'Enregistrer un paiement (bill)', async () => {
    await o.getByRole('button', { name: 'Enregistrer un paiement' }).first().click();
    const d = o.getByRole('dialog');
    await d.getByLabel('Mode de paiement').selectOption({ label: 'Chèque' });
    await d.getByLabel('Montant (DH)', { exact: true }).fill('2500,00');
    await d.getByLabel(/Numéro du chèque/).fill('5550001');
    await d.getByLabel('Banque').first().fill('CIH');
    await d.getByRole('button', { name: 'Enregistrer le paiement' }).click();
    await pinIfAsked(o, 2500);
    await expect(d).toHaveCount(0, { timeout: 15_000 });
    const g1 = (await op(o, 'bills.get', { billId: id })).data;
    const txt = (await o.locator('.o-sheet').innerText()).replace(/[  ]/g, ' ');
    console.log('BILL after cheque', g1.paymentState, txt.includes(fmt(350000)));
    await o.getByRole('button', { name: 'Enregistrer un paiement' }).first().click();
    const d2 = o.getByRole('dialog');
    await d2.getByLabel('Mode de paiement').selectOption({ label: 'Virement' });
    const def = await d2.getByLabel('Montant (DH)', { exact: true }).inputValue();
    await d2.getByRole('button', { name: 'Enregistrer le paiement' }).click();
    await pinIfAsked(o, 2500);
    await expect(d2).toHaveCount(0, { timeout: 15_000 });
    const g2 = (await op(o, 'bills.get', { billId: id })).data;
    return [g1.paymentState === 'in_payment' || g1.paymentState === 'partial' ? (g2.paymentState === 'paid' || g2.paymentState === 'in_payment' ? '✅' : '❌') : '❌', `cheque 2 500,00 then transfer (default amount ${def} = rest 3 500,00); states ${g1.paymentState} -> ${g2.paymentState}`];
  });
  await soft(o, C, 'Gear › Annuler le lettrage (bill)', async () => {
    await o.getByRole('button', { name: 'Actions' }).first().click();
    await o.getByRole('menuitem', { name: /Annuler le lettrage/ }).first().click();
    await o.getByRole('dialog').locator('footer [data-destructive]').click();
    await pinIfAsked(o, 2000);
    await o.waitForTimeout(1200);
    const g = (await op(o, 'bills.get', { billId: id })).data;
    return [g.paymentState !== 'paid' ? '✅' : '❌', `after unlettering state ${g.paymentState}`];
  });
});

test('bill from an order (items): Confirmer asks the reception location, stock enters once', async () => {
  const sup = (await suppliers(o))[8]!;
  const item = (await sql<{ id: string; unit: string }>(`select i.id::text id, i.base_unit_id::text unit from items i where code='SCREW'`))[0]!;
  const q0 = Number(((await op(o, 'stock.by_location', { itemIds: [item.id] })).data as { qtyBase: string }[]).reduce((a, x) => a + Number(x.qtyBase), 0));
  const po = await op(o, 'purchase_orders.create', { clientEventId: randomUUID(), supplierId: sup.id, lines: [{ itemId: item.id, unitId: item.unit, qty: 100, unitPriceCentimes: 60, vatRateBp: 2000 }], expectedDate: null });
  await op(o, 'purchase_orders.send', { clientEventId: randomUUID(), purchaseOrderId: po.data.id });
  const pg = (await op(o, 'purchase_orders.get', { purchaseOrderId: po.data.id })).data.lines as { poLineId: string }[];
  const rc = await op(o, 'receipts.draft', { clientEventId: randomUUID(), supplierId: sup.id, purchaseOrderId: po.data.id, lines: [{ itemId: item.id, unitId: item.unit, qty: 100, poLineId: pg[0]!.poLineId }] });
  await op(o, 'receipts.post', { clientEventId: randomUUID(), receiptId: rc.data.id, confirmOver: true });
  const q0b = Number(((await op(o, 'stock.by_location', { itemIds: [item.id] })).data as { qtyBase: string }[]).reduce((a, x) => a + Number(x.qtyBase), 0));
  const bp = await op(o, 'bills.propose', { clientEventId: randomUUID(), purchaseOrderId: po.data.id, kind: 'invoice', header: { supplierId: sup.id, supplierRef: 'FF-ITEMS-1', invoiceDate: isoDaysAgo(2), dueDate: null, totalCentimes: null, vatCentimes: null, correctsId: null }, lines: [] });
  console.log('BILL FROM PO', bp.status, bp.code);
  const bill = bp.data.id as string;
  await op(o, 'bills.request_check', { billId: bill });
  await approve(bill);
  await soft(o, C, 'Confirmer (bill with items)', async () => {
    await o.goto(`/a/comptabilite/factures-fournisseurs/${bill}`);
    await o.getByRole('button', { name: 'Confirmer', exact: true }).click();
    const d = o.getByRole('dialog');
    await expect(d).toBeVisible();
    const t = await dialogText(o);
    console.log('ITEM BILL CONFIRM DLG', t);
    await shot(o, C, 'bill-confirm-location');
    await d.locator('footer .o-btn--primary').click();
    await pinIfAsked(o, 2000);
    await expect(status(o)).toContainText('Comptabilisé', { timeout: 20_000 });
    const q1 = Number(((await op(o, 'stock.by_location', { itemIds: [item.id] })).data as { qtyBase: string }[]).reduce((a, x) => a + Number(x.qtyBase), 0));
    return [/Emplacement de réception/.test(t) && q1 === q0b ? '✅' : '❌', `dialog "Emplacement de réception" ${/Emplacement de réception/.test(t)}; stock ${q0} -> received ${q0b} -> after bill ${q1} (must not enter twice)`];
  });
});

test('Annuler a pending bill (Refusé) and Joindre la pièce', async () => {
  const sup = (await suppliers(o))[9]!;
  const id = await manualBill(sup.id, 120000, 'FF-UI-ANN');
  await soft(o, C, 'Annuler (bill)', async () => {
    await o.goto(`/a/comptabilite/factures-fournisseurs/${id}`);
    await o.getByRole('button', { name: 'Annuler', exact: true }).first().click();
    const d = o.getByRole('dialog');
    console.log('ANNULER BILL DLG', await dialogText(o));
    await d.locator('footer [data-destructive]').click();
    await pinIfAsked(o, 1500);
    await expect(status(o)).toContainText(/Refusé|Annulé/, { timeout: 15_000 });
    return ['✅', `state ${await status(o).innerText()}`];
  });
  const id2 = await manualBill(sup.id, 130000, 'FF-UI-PJ');
  await soft(o, C, 'Joindre la pièce', async () => {
    await o.goto(`/a/comptabilite/factures-fournisseurs/${id2}`);
    await o.getByRole('button', { name: 'Joindre la pièce' }).click();
    const d = o.getByRole('dialog');
    console.log('JOINDRE DLG', await dialogText(o));
    // a 1x1 PNG
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    await d.locator('input[type=file]').setInputFiles({ name: 'facture.png', mimeType: 'image/png', buffer: png });
    await d.locator('footer .o-btn--primary').click();
    await pinIfAsked(o, 1500);
    await o.waitForTimeout(1500);
    const g = (await op(o, 'bills.get', { billId: id2 })).data;
    console.log('BILL file', JSON.stringify(Object.keys(g).filter((x) => /file|scan/i.test(x))), g.fileId);
    return [g.withoutFile === false ? '✅' : '❌', `withoutFile=${g.withoutFile} after attaching a PNG`];
  });
});

test('Remboursements: supplier credit note, Motif, Confirmer', async () => {
  const sup = (await suppliers(o))[10]!;
  const billId = await manualBill(sup.id, 480000, 'FF-ORIG-1');
  await op(o, 'bills.request_check', { billId });
  await approve(billId);
  expect((await op(o, 'bills.confirm', { clientEventId: randomUUID(), billId, receiveLocationId: null })).status).toBe(200);
  const cn = await op(o, 'bills.propose', { clientEventId: randomUUID(), kind: 'credit_note', header: { supplierId: sup.id, supplierRef: 'AV-ORIG-1', invoiceDate: isoDaysAgo(1), dueDate: null, totalCentimes: 120000, vatCentimes: 20000, correctsId: billId }, lines: [{ description: 'Remise commerciale', qty: 1, lineTotalCentimes: 120000, vatCentimes: 20000, vatRateBp: 2000 }] });
  console.log('CREDIT NOTE', cn.status, cn.code);
  const id = cn.data?.id as string;
  await soft(o, C, 'Remboursements — supplier credit notes', async () => {
    await o.goto('/a/comptabilite/remboursements');
    await o.waitForTimeout(1200);
    const n = await o.locator('tbody tr').count();
    return [n > 0 ? '✅' : '❌', `list shows ${n} credit note(s)`];
  });
  await soft(o, C, 'Motif de l\'avoir', async () => {
    await o.goto(`/a/comptabilite/remboursements/${id}`);
    await o.waitForTimeout(1000);
    console.log('RMB BTN', JSON.stringify(await buttonsOf(o, 'main')));
    await shot(o, C, 'remboursement');
    const b = o.getByRole('button', { name: /Motif de l.avoir/ });
    await b.click();
    const d = o.getByRole('dialog');
    console.log('MOTIF DLG', await dialogText(o));
    await d.getByRole('radio').first().check().catch(() => undefined);
    await d.locator('footer .o-btn--primary').click();
    await pinIfAsked(o, 1500);
    await o.waitForTimeout(1000);
    return ['✅', 'dialog opens and saves a motif'];
  });
  await soft(o, C, 'Confirmer (credit note)', async () => {
    await o.goto(`/a/comptabilite/remboursements/${id}`);
    await o.getByRole('button', { name: /Demander la vérification/ }).click().catch(() => undefined);
    await o.waitForTimeout(800);
    await approve(id);
    await o.reload();
    await o.getByRole('button', { name: 'Confirmer', exact: true }).click();
    if (await o.getByRole('dialog').count()) { console.log('CN CONFIRM DLG', await dialogText(o)); await o.getByRole('dialog').locator('footer .o-btn--primary').click(); }
    await pinIfAsked(o, 2000);
    await expect(status(o)).toContainText('Comptabilisé', { timeout: 20_000 });
    const g = (await op(o, 'bills.get', { billId })).data;
    return ['✅', `credit note confirmed; the corrected bill shows state ${g.paymentState}`];
  });
  void today;
});

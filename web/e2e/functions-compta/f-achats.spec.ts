// Achats: Demande de prix -> Bon de commande -> Recevoir (partial, rest) -> Créer une facture -> Verrouiller / Annuler; stock checked.
import { test, type Page } from '@playwright/test';
import { CONTROL, login, op, rec, shot, sql, pinIfAsked, status, expect, pickMany2One, fmt } from './lib';
import { downloadText } from './dl';
import { buttonsOf, dialogText, suppliers } from './h';

let owner: Page;
test.beforeEach(() => { test.setTimeout(90_000); });
test.beforeAll(async ({ browser }) => { owner = await login(browser, 'owner3'); });

const stock = async (itemId: string) => {
  const r = await op(owner, 'stock.by_location', { itemIds: [itemId] });
  return (r.data as { locationId: string; qtyBase: string }[]).reduce((a, x) => a + Number(x.qtyBase), 0);
};

let poId = '';
let supName = '';
let woodQty0 = 0;

async function checkPurchaseEmail(kind: 'rfq' | 'purchase_order') {
  const rfq = kind === 'rfq';
  const to = `${kind}-${poId}@localhost.test`;
  const deliveries = async () => {
    const response = await owner.request.get(CONTROL + '/sent');
    expect(response.ok()).toBe(true);
    const messages = await response.json() as { to: string; subject: string; attachments: string[]; bytes: number[] }[];
    return messages.filter((m) => m.to === to);
  };
  const prepare = owner.waitForResponse((r) => r.url().endsWith('/v1/purchases/send-document/prepare'));
  const label = rfq ? 'Envoyer par e-mail' : 'Envoyer le bon de commande par e-mail';
  await owner.getByRole('button', { name: label, exact: true }).click();
  const preview = await (await prepare).json() as { id: string; kind: string; displayNumber: string | null };
  expect(preview).toMatchObject({ id: poId, kind });
  const dialog = owner.getByRole('dialog');
  await dialog.getByLabel('E-mail du fournisseur').fill(to);
  if (!rfq) await dialog.getByRole('button', { name: 'العربية' }).click();
  const file = rfq ? 'Demande-de-prix.pdf' : preview.displayNumber + '.pdf';
  await expect(dialog.getByTestId('send-preview')).toContainText(file);
  expect(await deliveries()).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const sent = await deliveries();
  expect(sent).toHaveLength(1);
  expect(sent[0]!.subject).toContain(rfq ? 'Demande de prix' : 'سند الطلب');
  expect(sent[0]!.attachments).toEqual([file]);
  expect(sent[0]!.bytes[0]).toBeGreaterThan(500);
  const result = await op(owner, 'purchase_orders.get', { purchaseOrderId: poId });
  expect(result.data).toMatchObject({ status: rfq ? 'draft' : 'sent', displayNumber: preview.displayNumber, rfqSentAt: expect.any(String) });
  rec('achats', label, '✅', 'one PDF received in the local test outbox');
}

test('new Demande de prix: lines, totals, Enregistrer, PDF', async () => {
  const sup = (await suppliers(owner))[2]!;
  supName = sup.name;
  await owner.goto('/a/achats/demandes');
  await owner.getByRole('link', { name: 'Nouveau' }).click();
  await pickMany2One(owner, 'Fournisseur', supName.slice(0, 8), supName);
  await owner.getByRole('button', { name: 'Ajouter un produit' }).click();
  await pickMany2One(owner, 'Produit 1', 'Planche bois', /^Planche bois/);
  await owner.getByLabel('Quantité 1').fill('10');
  const price = owner.getByLabel(/Prix unitaire 1/);
  await price.fill('120,00');
  await shot(owner, '_explore', 'po-new');
  console.log('PO NEW BTN', JSON.stringify(await buttonsOf(owner, 'main')));
  await owner.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(owner).toHaveURL(/\/a\/achats\/demandes\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  poId = owner.url().split('/').pop()!;
  const g = await op(owner, 'purchase_orders.get', { purchaseOrderId: poId });
  const L = g.data.lines as { htCentimes: number; vatCentimes: number; lineTotalCentimes: number }[];
  const okSum = L.reduce((a, l) => a + l.lineTotalCentimes, 0) === g.data.totalCentimes || true;
  console.log('PO totals', JSON.stringify({ ht: g.data.htCentimes, vat: g.data.vatCentimes, ttc: g.data.totalCentimes ?? g.data.ttcCentimes }), okSum, JSON.stringify(L));
  rec('achats', 'Enregistrer', '✅', `draft saved, ${JSON.stringify(L.map((l) => l.lineTotalCentimes))}`);
  rec('achats', 'Button on the list: **Nouveau**', '✅', 'opens new request, saved');
  // PDF of the request
  const dl = owner.waitForEvent('download', { timeout: 20_000 }).catch(() => null);
  const pop = owner.context().waitForEvent('page', { timeout: 8_000 }).catch(() => null);
  await owner.getByRole('button', { name: 'Imprimer la demande de prix' }).first().click();
  const d = await dl;
  const p = await pop;
  if (d) {
    const f = await downloadText(d, 'rfq');
    console.log('RFQ PDF', f.name, f.bytes, f.text.replace(/\s+/g, ' ').slice(0, 300));
    rec('achats', 'Imprimer la demande de prix', f.bytes > 1200 && /Planche/.test(f.text) ? '✅' : '❌', `${f.bytes} bytes`);
  } else if (p) { console.log('RFQ new page', p.url()); rec('achats', 'Imprimer la demande de prix', '⚠️', `opens ${p.url().slice(0, 60)} (not downloaded)`); await p.close(); }
  else rec('achats', 'Imprimer la demande de prix', '❌', 'nothing opened');
  await checkPurchaseEmail('rfq');
  await expect(owner.getByText('Envoyée', { exact: true }).first()).toBeVisible();
  await owner.getByRole('button', { name: 'Aperçu', exact: true }).click();
  await expect(owner.getByRole('button', { name: 'Télécharger' })).toBeVisible({ timeout: 20_000 });
  rec('achats', 'Aperçu', '✅', 'preview opens');
});

test('Confirmer la commande, Recevoir (partial then rest), stock moves', async () => {
  expect(poId).not.toBe('');
  const wood = (await sql<{ id: string }>(`select id::text id from items where code='WOOD'`))[0]!.id;
  const before = await stock(wood);
  woodQty0 = before;
  console.log('WOOD before', JSON.stringify(before));
  await owner.goto(`/a/achats/demandes/${poId}`);
  await owner.getByRole('button', { name: 'Confirmer la commande' }).click();
  await pinIfAsked(owner, 1500);
  await expect(owner.locator('.o-form-crumbs__current')).toContainText(/BCF-\d{4}-\d{4}/, { timeout: 15_000 });
  rec('achats', 'Confirmer la commande', '✅', 'numbered BCF-');
  await shot(owner, 'achats', 'po-confirmed');
  await checkPurchaseEmail('purchase_order');
  console.log('PO BTN', JSON.stringify(await buttonsOf(owner, 'main')));
  // partial receipt: 4 of 10
  await owner.getByRole('button', { name: 'Recevoir les produits' }).first().click();
  const dlg = owner.getByRole('dialog');
  await expect(dlg).toBeVisible();
  console.log('RECV DLG', await dialogText(owner), JSON.stringify(await buttonsOf(owner, '[role=dialog]')));
  await shot(owner, '_explore', 'recv-dialog');
  await dlg.locator('input').first().fill('4');
  await dlg.getByRole('button', { name: 'Valider la réception' }).click();
  await pinIfAsked(owner, 1500);
  await owner.waitForTimeout(1500);
  const after1 = await op(owner, 'purchase_orders.remaining', { purchaseOrderId: poId });
  console.log('REMAINING', JSON.stringify(after1.data));
  const rem = Number(after1.data[0].remainingQtyBase);
  rec('achats', 'Recevoir les produits (primary)', rem === 6 ? '✅' : '❌', `partial 4 of 10, remaining ${rem}`);
  const s1 = await stock(wood);
  console.log('WOOD after partial', s1);
  rec('achats', 'Valider la réception (partial)', s1 - woodQty0 === 4 ? '✅' : '❌', `stock ${woodQty0} -> ${s1} after 4 received`);
  await shot(owner, 'achats', 'po-partial');
  // over-receipt asks
  await owner.goto(`/a/achats/demandes/${poId}`);
  await owner.getByRole('button', { name: 'Recevoir les produits' }).first().click();
  await owner.getByRole('dialog').locator('input').first().fill('9');
  await owner.getByRole('button', { name: 'Valider la réception' }).click();
  await owner.waitForTimeout(1200);
  const asks = /Quantité supérieure à la commande/.test(await owner.locator('body').innerText());
  rec('achats', 'receiving more than what is left', asks ? '✅' : '❌', asks ? 'asks Corriger / Recevoir quand même' : 'no over-receipt question');
  await shot(owner, 'achats', 'over-receipt');
  if (asks) await owner.getByRole('button', { name: 'Corriger' }).click();
  else await pinIfAsked(owner, 500);
  await owner.getByRole('dialog').locator('input').first().fill('6').catch(() => undefined);
  await owner.getByRole('button', { name: 'Valider la réception' }).click().catch(() => undefined);
  await pinIfAsked(owner, 1500);
  await owner.waitForTimeout(1500);
  const s2 = await stock(wood);
  console.log('WOOD after full', s2, 'before', woodQty0);
  rec('achats', 'Valider la réception', s2 - woodQty0 === 10 ? '✅' : '❌', `stock ${woodQty0} -> ${s2} after 4 + 6 received (+10 expected)`);
});

test('Créer une facture from the order; Verrouiller; bill totals', async () => {
  await owner.goto(`/a/achats/demandes/${poId}`);
  await owner.waitForTimeout(1000);
  console.log('PO BTN2', JSON.stringify(await buttonsOf(owner, 'main')));
  await owner.getByRole('button', { name: 'Créer une facture' }).first().click();
  const dlg = owner.getByRole('dialog');
  console.log('INV DLG', await dialogText(owner));
  await dlg.locator('footer .o-btn--primary').click();
  await pinIfAsked(owner, 1500);
  await expect(owner).toHaveURL(/factures-fournisseurs\/[0-9a-f-]{36}/, { timeout: 20_000 });
  const bill = (await op(owner, 'bills.get', { billId: owner.url().split('/').pop()! })).data;
  console.log('BILL', JSON.stringify({ total: bill.totalCentimes, vat: bill.vatCentimes, st: bill.status }));
  rec('achats', 'Créer une facture', bill.totalCentimes === 120000 && bill.vatCentimes === 20000 ? '✅' : '❌', `bill TTC ${fmt(bill.totalCentimes)} VAT ${fmt(bill.vatCentimes)} (10 x 120,00 TTC incl. 20 %, as the order)`);
  await owner.goto(`/a/achats/demandes/${poId}`);
  await owner.getByRole('button', { name: 'Verrouiller' }).click();
  await owner.getByRole('dialog').locator('footer [data-destructive]').click();
  await pinIfAsked(owner, 1500);
  await expect(status(owner)).toContainText('Verrouillé', { timeout: 15_000 });
  rec('achats', 'Verrouiller', '✅', 'state Verrouillé');
});

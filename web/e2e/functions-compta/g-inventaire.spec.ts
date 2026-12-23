// Inventaire: receipts, delivery + return, supplier return, internal transfer, scrap, count sheet, reorder, locations; stock read back from the API.
import { test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { login, op, rec, shot, sql, pinIfAsked, status, expect, pickMany2One, STATE } from './lib';
import { customers, suppliers, buttonsOf, dialogText } from './h';

let owner: Page;
test.beforeEach(() => { test.setTimeout(90_000); });
test.beforeAll(async ({ browser }) => { owner = await login(browser, 'owner3'); });

const woodId = async () => (await sql<{ id: string }>(`select id::text id from items where code='WOOD'`))[0]!.id;
async function qtyAt(itemId: string, loc: string): Promise<number> {
  const r = await op(owner, 'stock.by_location', { itemIds: [itemId] });
  const rows = (r.data ?? []) as { locationId: string; qtyBase: string }[];
  return Number(rows.find((x) => x.locationId === loc)?.qtyBase ?? 0);
}
const crumb = () => owner.locator('.o-form-crumbs__current');

test('Réception: Nouveau, Enregistrer, Valider -> Fait, stock in; Retourner au fournisseur -> Valider; Annuler', async () => {
  const wood = await woodId();
  const q0 = await qtyAt(wood, STATE.warehouse);
  const sup = (await suppliers(owner))[3]!;
  await owner.goto('/a/inventaire/receptions');
  await owner.getByRole('link', { name: 'Nouveau' }).click();
  await pickMany2One(owner, 'Réception de', sup.name.slice(0, 8), sup.name);
  await owner.getByRole('button', { name: 'Ajouter un produit' }).click();
  await pickMany2One(owner, 'Produit 1', 'Planche bois', /^Planche bois/);
  await owner.getByLabel('Quantité 1').fill('25');
  await owner.getByLabel('Montant TTC 1').fill('3600,00');
  await owner.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(owner).toHaveURL(/receptions\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(status(owner)).toContainText('Brouillon');
  rec('inventaire', 'Enregistrer', '✅', 'draft receipt saved');
  console.log('REC BTN', JSON.stringify(await buttonsOf(owner, 'main')));
  await owner.getByRole('button', { name: 'Valider', exact: true }).click();
  await pinIfAsked(owner, 1500);
  await expect(status(owner)).toContainText(/Validé|Fait/, { timeout: 20_000 });
  const q1 = await qtyAt(wood, STATE.warehouse);
  rec('inventaire', 'Valider (primary)', q1 - q0 === 25 ? '✅' : '❌', `stock ${q0} -> ${q1} (+25 expected)`);
  const hist = await sql<{ n: number }>(`select count(*)::int n from stock_movements where item_id=$1 and company_id=$2`, [wood, STATE.companyId]).catch(() => [{ n: -1 }]);
  console.log('HIST', JSON.stringify(hist));
  await shot(owner, 'inventaire', 'receipt-done');
  // Retourner au fournisseur (10)
  await owner.getByRole('button', { name: 'Retourner au fournisseur' }).click();
  const dlg = owner.getByRole('dialog');
  console.log('RET DLG', await dialogText(owner));
  await shot(owner, '_explore', 'supplier-return-dialog');
  const qtyInput = dlg.locator('input[type=text], input:not([type])').last();
  await qtyInput.fill('10');
  await dlg.getByRole('button', { name: 'Créer le retour' }).click();
  await pinIfAsked(owner, 1500);
  await expect(owner).toHaveURL(/retours-fournisseurs\/[0-9a-f-]{36}/, { timeout: 20_000 });
  rec('inventaire', 'Retourner au fournisseur', '✅', 'supplier return draft created, opened');
  console.log('RETF BTN', JSON.stringify(await buttonsOf(owner, 'main')));
  await owner.getByRole('button', { name: 'Valider', exact: true }).click();
  await pinIfAsked(owner, 1500);
  await expect(status(owner)).toContainText(/Validé|Fait/, { timeout: 20_000 });
  const q2 = await qtyAt(wood, STATE.warehouse);
  rec('inventaire', 'Valider (primary) — Retour fournisseur', q2 - q1 === -10 ? '✅' : '❌', `stock ${q1} -> ${q2} (-10 expected)`);
  const ab = owner.getByRole('button', { name: 'Annuler le retour' });
  if (!(await ab.count())) {
    await owner.getByRole('button', { name: 'Actions' }).first().click();
    console.log('GEAR ITEMS', JSON.stringify(await owner.getByRole('menuitem').allInnerTexts()));
    await shot(owner, '_explore', 'supplier-return-gear');
  }
  console.log('RETF BTN after post', JSON.stringify(await buttonsOf(owner, 'main')));
  await (await ab.count() ? ab : owner.getByRole('menuitem', { name: /Annuler/ })).first().click();
  const d2 = owner.getByRole('dialog');
  await d2.locator('textarea, input').first().fill('Erreur de saisie test');
  await d2.locator('footer [data-destructive]').click();
  await pinIfAsked(owner, 1500);
  await expect(status(owner)).toContainText('Annulé', { timeout: 20_000 });
  const q3 = await qtyAt(wood, STATE.warehouse);
  rec('inventaire', 'Annuler le retour', q3 === q1 ? '✅' : '❌', `stock back to ${q3} (expected ${q1})`);
});

test('Livraison: Valider -> stock out, Créer une facture, Retourner -> Bon de retour Valider', async () => {
  const wood = await woodId();
  const cust = (await customers(owner))[12]!;
  const q = await op(owner, 'quotes.create', { customerId: cust.id, lines: [{ itemId: wood, qty: 3, unitPriceCentimes: 24000, vatRateBp: 2000 }] });
  expect(q.status, JSON.stringify(q)).toBe(200);
  const conf = await op(owner, 'quotes.confirm', { quoteId: q.data.id });
  expect(conf.status, JSON.stringify(conf)).toBe(200);
  const order = await op(owner, 'orders.get', { orderId: conf.data.orderId });
  const dn = await op(owner, 'deliveries.create', {
    clientEventId: randomUUID(), customerId: cust.id, salesOrderId: conf.data.orderId,
    lines: order.data.lines.map((l: { id: string; itemId: string; unitId: string; qty: string }) => ({ itemId: l.itemId, unitId: l.unitId, qty: Number(l.qty), salesOrderLineId: l.id })),
  });
  expect(dn.status, JSON.stringify(dn)).toBe(200);
  const q0 = await qtyAt(wood, STATE.warehouse);
  await owner.goto(`/a/inventaire/livraisons/${dn.data.id}`);
  console.log('BL BTN', JSON.stringify(await buttonsOf(owner, 'main')));
  await owner.getByRole('button', { name: 'Valider', exact: true }).click();
  await pinIfAsked(owner, 1500);
  await expect(status(owner)).toContainText(/Validé|Fait/, { timeout: 20_000 });
  const q1 = await qtyAt(wood, STATE.warehouse);
  rec('inventaire', 'Valider (primary) — Livraison', q0 - q1 === 3 ? '✅' : '❌', `stock ${q0} -> ${q1} (-3 expected)`);
  await shot(owner, 'inventaire', 'delivery-done');
  // print
  const dl = owner.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
  const pg = owner.context().waitForEvent('page', { timeout: 8_000 }).catch(() => null);
  await owner.getByRole('button', { name: 'Imprimer', exact: true }).first().click().catch(() => undefined);
  const d = await dl; const p = await pg;
  rec('inventaire', 'Imprimer', d || p ? '✅' : '❌', d ? `download ${d.suggestedFilename()}` : p ? `opens ${p.url().slice(0, 50)}` : 'nothing');
  if (p) await p.close();
  // return 1 piece
  await owner.getByRole('button', { name: 'Retourner', exact: true }).click();
  const dlg = owner.getByRole('dialog');
  console.log('RETURN DLG', await dialogText(owner));
  await shot(owner, '_explore', 'return-dialog');
  await dlg.locator('tbody input').first().fill('1');
  await dlg.getByRole('button', { name: 'Créer le retour' }).click();
  await pinIfAsked(owner, 1500);
  await expect(owner).toHaveURL(/inventaire\/retours\/[0-9a-f-]{36}/, { timeout: 20_000 });
  rec('inventaire', 'Retourner', '✅', 'return slip draft created');
  await owner.getByRole('button', { name: 'Valider', exact: true }).click();
  await pinIfAsked(owner, 1500);
  await expect(status(owner)).toContainText(/Validé|Fait/, { timeout: 20_000 });
  const q2 = await qtyAt(wood, STATE.warehouse);
  rec('inventaire', 'Valider (primary) — Bon de retour', q2 - q1 === 1 ? '✅' : '❌', `stock ${q1} -> ${q2} (+1 expected)`);
  await expect(crumb()).toContainText(/BR-/);
});

test('Interne: Nouveau transfer moves stock between warehouses', async () => {
  const wood = await woodId();
  const a0 = await qtyAt(wood, STATE.warehouse);
  const b0 = await qtyAt(wood, STATE.warehouse2);
  await owner.goto('/a/inventaire/interne');
  await owner.getByRole('link', { name: 'Nouveau' }).click();
  await owner.getByLabel("Emplacement d'origine").selectOption(STATE.warehouse);
  await owner.getByLabel('Emplacement de destination').selectOption(STATE.warehouse2);
  await owner.getByRole('button', { name: 'Ajouter un produit' }).click();
  await pickMany2One(owner, 'Produit 1', 'Planche bois', /^Planche bois/);
  await owner.getByLabel('Quantité 1').fill('7');
  await owner.getByRole('button', { name: 'Transférer le stock', exact: true }).click();
  await pinIfAsked(owner, 1500);
  await expect(owner).toHaveURL(/interne\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  const a1 = await qtyAt(wood, STATE.warehouse);
  const b1 = await qtyAt(wood, STATE.warehouse2);
  rec('inventaire', 'Enregistrer (`stock.transfer`', a0 - a1 === 7 && b1 - b0 === 7 ? '✅' : '❌', `A ${a0}->${a1}, B ${b0}->${b1}`);
  // refusal: more than available
  await owner.goto('/a/inventaire/interne/new');
  await owner.getByLabel("Emplacement d'origine").selectOption(STATE.warehouse2);
  await owner.getByLabel('Emplacement de destination').selectOption(STATE.warehouse);
  await owner.getByRole('button', { name: 'Ajouter un produit' }).click();
  await pickMany2One(owner, 'Produit 1', 'Planche bois', /^Planche bois/);
  await owner.getByLabel('Quantité 1').fill('99999');
  await owner.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await pinIfAsked(owner, 1500);
  await owner.waitForTimeout(1200);
  const refused = !/interne\/[0-9a-f-]{36}$/.test(owner.url());
  rec('inventaire', 'Refusals in words', refused ? '✅' : '❌', refused ? 'transfer of 99 999 refused, stays on form' : 'oversized transfer accepted');
  await shot(owner, 'inventaire', 'transfer-refused');
});

test('Rebut: Nouveau scrap leaves usable stock; Réglages de stock; Réassort Commander', async () => {
  const wood = await woodId();
  const a0 = await qtyAt(wood, STATE.warehouse);
  await owner.goto('/a/inventaire/rebut');
  await owner.getByRole('link', { name: 'Nouveau' }).click();
  await pickMany2One(owner, /Produit/, 'Planche bois', /^Planche bois/);
  await owner.getByLabel('Quantité', { exact: true }).fill('2');
  await owner.getByLabel("Emplacement d'origine").selectOption(STATE.warehouse);
  await owner.getByLabel('Emplacement de rebut').selectOption({ index: 1 }).catch(() => undefined);
  await owner.getByLabel('Type de rebut').selectOption({ index: 0 }).catch(() => undefined);
  await owner.getByLabel('Motif').fill('Casse en atelier').catch(() => undefined);
  console.log('SCRAP LABELS', JSON.stringify(await owner.locator('label').allInnerTexts()), 'SCRAP', (await owner.locator('.o-sheet').innerText()).replace(/\s+/g, ' ').slice(0, 300));
  await owner.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await pinIfAsked(owner, 1500);
  await owner.waitForTimeout(1500);
  console.log('SCRAP after save url', owner.url(), (await owner.locator('body').innerText()).replace(/\s+/g, ' ').match(/.{0,80}(refus|erreur|obligatoire|requis).{0,80}/i)?.[0]);
  const a1 = await qtyAt(wood, STATE.warehouse);
  rec('inventaire', 'Enregistrer = `stock.scrap`', a0 - a1 === 2 ? '✅' : '❌', `usable stock ${a0} -> ${a1} (-2 expected)`);
  await shot(owner, 'inventaire', 'scrap');
});

test('Réassort and product stock settings', async () => {
  await owner.goto('/a/inventaire/reassort');
  await owner.waitForTimeout(1200);
  console.log('REASSORT', (await owner.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 400), JSON.stringify(await buttonsOf(owner, 'main')));
  await shot(owner, 'inventaire', 'reassort');
  const cmd = owner.getByRole('button', { name: /Commander/ }).first();
  if (await cmd.count()) {
    await cmd.click();
    const dlg = owner.getByRole('dialog');
    console.log('CMD DLG', await dialogText(owner));
    const sup = dlg.getByPlaceholder(/Tapez|lettres/).first();
    await sup.click();
    await sup.pressSequentially('Fo', { delay: 80 });
    await dlg.locator('ul button.o-link').first().click();
    await dlg.getByRole('button', { name: 'Ouvrir la demande de prix' }).click();
    await expect(owner).toHaveURL(/achats\/demandes\/new/, { timeout: 20_000 });
    await owner.waitForTimeout(1000);
    const lines = await owner.locator('.o-sheet').innerText();
    console.log('PREFILLED', lines.replace(/\s+/g, ' ').slice(0, 300));
    rec('inventaire', 'Commander (bar', '✅', 'opens Achats › Demandes de prix / nouveau, pre-filled');
  } else rec('inventaire', 'Commander (bar', '❌', 'no Commander button although items are under minimum');
});

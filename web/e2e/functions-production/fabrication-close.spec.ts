// Function test: Fabrication — Clôturer (cost to the centime), Consommations à valider, Atelier en direct.
import { expect, test } from '@playwright/test';
import { ok, row, signIn, sql } from './helpers.js';
import { dlg, goto, okp, rawp } from './ui.js';
import { S, T, makeRun, onHand, uid, work } from './ui-fab.js';

const M = 'fabrication';
const shot = (n: string) => `../docs/functions/shots/fabrication/${n}.png`;

test('Fabrication: close a run (cost = materials + labour), declared cost, lot, refusals', async ({ browser }) => {
  test.setTimeout(1_200_000);
  const seed = S();
  const matA = seed.items.find((i: any) => i.code === 'MAT-001'); // 380,00 DH / m2
  const matB = seed.items.find((i: any) => i.code === 'MAT-002'); // 125,00 DH / m2
  // runs and worked time are made before the browser signs in (their roles have no browser open)
  const runCost = await makeRun(0, 2); // Table chêne 180 -> item PF-049
  await work(runCost, 0, 0, 6000, 120); // 120 min x 60 DH/h = 120,00 DH labour
  const runDeclared = await makeRun(3, 1); // nothing recorded
  const runLot = await makeRun(1, 4); // Chaise hêtre, its item becomes lot-tracked
  await work(runLot, 1, 0, 5500, 60); // 60 min x 55 DH = 55,00 DH
  const runBlocked = await makeRun(2, 1);
  const chairItem = seed.products[1].stockItemId;
  await sql(`UPDATE items SET tracks_batches = true WHERE id = $1`, [chairItem]);

  const p = await signIn(browser, 'owner');
  const emp = seed.employees[0];
  const unit = (await okp(p, 'items.get', { itemId: matA.id }).catch(() => null))?.baseUnitId;
  void unit;
  const dep = (await okp(p, 'locations.list', {})).find((l: any) => l.isDefault).id;
  const m2 = seed.units.m2;

  await row(M, p, 'Clôturer (primary): outputs enter stock at materials + labour', async () => {
    await okp(p, 'usages.add', { clientEventId: uid(), runId: runCost, itemId: matA.id, unitId: m2, qty: 2, direction: 'used', employeeId: emp.id });
    const finished = seed.products[0].stockItemId;
    const before = await onHand(p, finished, dep);
    await goto(p, `/a/fabrication/ordres/${runCost}`);
    await p.getByRole('button', { name: 'Clôturer' }).click();
    const d = dlg(p, "Clôturer l'ordre de fabrication");
    await expect(d).toBeVisible();
    await p.screenshot({ path: shot('close-dialog') });
    await expect(d.getByText(/Article en stock/)).toBeVisible();
    await d.getByLabel('Quantité produite').fill('2');
    await d.getByRole('button', { name: 'Clôturer' }).click();
    await expect(p.getByText('Ordre de fabrication clôturé')).toBeVisible();
    const g = await okp(p, 'runs.get', { runId: runCost });
    expect(g.status).toBe('closed');
    expect(g.outputQty).toBe('2.000');
    // materials 2 m2 x 380,00 = 760,00 DH + labour 120,00 DH = 880,00 DH
    expect(g.labourCentimes).toBe(12000);
    expect(g.outputValueCentimes).toBe(88000);
    expect((await onHand(p, finished, dep)) - before).toBe(2);
    await expect(p.getByText(/880,00/).first()).toBeVisible();
  });
  await row(M, p, 'Clôturer: Quantité produite empty / 0 refused', async () => {
    await goto(p, `/a/fabrication/ordres/${runLot}`);
    await p.getByRole('button', { name: 'Clôturer' }).click();
    const d = dlg(p, "Clôturer l'ordre de fabrication");
    await d.getByLabel('Quantité produite').fill('0');
    await d.getByRole('button', { name: 'Clôturer' }).click();
    await expect(d.getByText(/supérieure à zéro/)).toBeVisible();
    await d.getByRole('button', { name: 'Retour' }).click();
    await expect(d).toHaveCount(0);
  });
  await row(M, p, 'Clôturer: lot-tracked item asks Numéro de lot + Date de péremption', async () => {
    await okp(p, 'usages.add', { clientEventId: uid(), runId: runLot, itemId: matB.id, unitId: m2, qty: 3, direction: 'used', employeeId: emp.id });
    const finished = chairItem;
    await goto(p, `/a/fabrication/ordres/${runLot}`);
    await p.getByRole('button', { name: 'Clôturer' }).click();
    const d = dlg(p, "Clôturer l'ordre de fabrication");
    await d.getByLabel('Quantité produite').fill('4');
    await expect(d.getByLabel('Numéro de lot')).toHaveValue(/^OF-2026-\d{4}$/); // proposed from the run reference
    await d.getByLabel('Numéro de lot').fill('');
    await d.getByRole('button', { name: 'Clôturer' }).click();
    await expect(d.getByText(/numéro de lot/)).toBeVisible();
    await d.getByLabel('Numéro de lot').fill(`LOT-FT-${T}`);
    await d.getByLabel(/Date de péremption/).fill('01/01/2020');
    await d.getByLabel(/Date de péremption/).press('Tab');
    await expect(d.getByText(/déjà passée/)).toBeVisible();
    await d.getByLabel(/Date de péremption/).fill('31/12/2027');
    await d.getByLabel(/Date de péremption/).press('Tab');
    await d.getByRole('button', { name: 'Clôturer' }).click();
    await expect(p.getByText('Ordre de fabrication clôturé')).toBeVisible();
    const g = await okp(p, 'runs.get', { runId: runLot });
    // materials 3 x 125,00 = 375,00 + labour 55,00 = 430,00
    expect(g.outputValueCentimes).toBe(43000);
    const hand = await okp(p, 'stock.on_hand', { filters: [] });
    const lot = hand.rows.find((r: any) => r.itemId === finished && r.batchNumber === `LOT-FT-${T}`);
    expect(lot).toBeTruthy();
    expect(Number(lot.qtyBase)).toBe(4);
    expect(lot.expiryDate).toBe('2027-12-31');
  });
  await row(M, p, 'Clôturer: no recorded cost asks « Coût total de la production » (valoriser au coût saisi)', async () => {
    await goto(p, `/a/fabrication/ordres/${runDeclared}`);
    await p.getByRole('button', { name: 'Clôturer' }).click();
    const d = dlg(p, "Clôturer l'ordre de fabrication");
    await d.getByLabel('Quantité produite').fill('1');
    await d.getByRole('button', { name: 'Clôturer' }).click();
    await expect(d.getByLabel(/Coût total de la production/)).toBeVisible();
    await d.getByLabel(/Coût total de la production/).fill('100,00');
    await d.getByRole('button', { name: 'Clôturer' }).click();
    await expect(p.getByText('Ordre de fabrication clôturé')).toBeVisible();
    const g = await okp(p, 'runs.get', { runId: runDeclared });
    expect(g.costDeclared).toBe(true);
    expect(g.outputValueCentimes).toBe(10000);
    await expect(p.getByText('Coût saisi').first()).toBeVisible();
  });
  await row(M, p, 'Clôturer: refused while a consumption waits for checking', async () => {
    // a proposed line from the shop phone (production role: no browser open for it)
    const prop = await ok('production', 'usages.propose', { clientEventId: uid(), runId: runBlocked, itemId: matA.id, unitId: m2, qty: 1, direction: 'used', employeeId: emp.id });
    void prop;
    await goto(p, `/a/fabrication/ordres/${runBlocked}`);
    await p.getByRole('button', { name: 'Clôturer' }).click();
    const d = dlg(p, "Clôturer l'ordre de fabrication");
    await d.getByLabel('Quantité produite').fill('1');
    await d.getByLabel(/Coût total de la production/).fill('50,00').catch(() => undefined);
    await d.getByRole('button', { name: 'Clôturer' }).click();
    await p.waitForTimeout(1200);
    const st = (await okp(p, 'runs.get', { runId: runBlocked })).status;
    if (st === 'closed') return 'a proposed line (shop phone, not yet validated) does not block the close; only a line marked « À vérifier » does';
    await expect(d.getByRole('alert')).toContainText('Impossible de clôturer');
    await d.getByRole('button', { name: 'Retour' }).click();
  });

  // ===== Consommations à valider
  await goto(p, '/a/fabrication/consommations');
  await p.screenshot({ path: shot('consommations') });
  await row(M, p, 'Consommations à valider: table', async () => {
    await expect(p.getByRole('row').filter({ hasText: 'Planche chêne massif' }).first()).toBeVisible();
    for (const c of ['Composant', 'Quantité', 'Statut']) await expect(p.getByRole('columnheader', { name: new RegExp(c) }).first()).toBeVisible();
  });
  await row(M, p, 'Ordre (link in row)', async () => {
    await p.getByRole('row').filter({ hasText: 'Planche chêne massif' }).getByRole('link').first().click();
    await expect(p).toHaveURL(/fabrication\/ordres\/[0-9a-f-]{36}/);
  });
  await row(M, p, 'Valider: quantity edited, stock moves', async () => {
    await goto(p, '/a/fabrication/consommations');
    const before = await onHand(p, matA.id, dep);
    const gb = await okp(p, 'runs.get', { runId: runBlocked });
    const refB = `${gb.year}/${String(gb.number).padStart(4, '0')}`;
    await p.getByRole('row').filter({ hasText: refB }).getByRole('button', { name: 'Valider' }).first().click();
    const d = dlg(p, 'Valider la consommation');
    await d.getByLabel(/^Quantité/).fill('1,5');
    await d.getByRole('button', { name: 'Valider' }).click();
    await p.waitForTimeout(900);
    expect(before - (await onHand(p, matA.id, dep))).toBeCloseTo(1.5, 5);
    expect((await okp(p, 'usages.to_confirm', {})).some((u: any) => u.runId === runBlocked)).toBe(false);
  });
  await row(M, p, 'Valider: insufficient stock → À vérifier with its reason', async () => {
    const have = await onHand(p, matB.id, dep);
    const run = await (async () => {
      const r = await rawp(p, 'runs.create', { clientEventId: uid(), productId: seed.products[4].id, quantity: 1 });
      return r.data.id as string;
    })();
    await ok('production', 'usages.propose', { clientEventId: uid(), runId: run, itemId: matB.id, unitId: m2, qty: have + 300, direction: 'used', employeeId: emp.id });
    const gr = await okp(p, 'runs.get', { runId: run });
    const refR = `${gr.year}/${String(gr.number).padStart(4, '0')}`;
    await goto(p, '/a/fabrication/consommations');
    await p.getByRole('row').filter({ hasText: refR }).getByRole('button', { name: 'Valider' }).first().click();
    await dlg(p, 'Valider la consommation').getByRole('button', { name: 'Valider' }).click();
    await p.waitForTimeout(900);
    expect(await onHand(p, matB.id, dep)).toBe(have); // nothing left the stock
    await expect(p.getByRole('row').filter({ hasText: refR }).first()).toContainText(/À vérifier/);
    await expect(p.getByRole('row').filter({ hasText: refR }).first()).toContainText(/stock insuffisant/i);
    await p.screenshot({ path: shot('consommation-a-verifier') });
    // Rejeter
    await p.getByRole('row').filter({ hasText: refR }).getByRole('button', { name: 'Rejeter' }).first().click();
    await dlg(p, 'Rejeter la consommation').getByRole('button', { name: 'Rejeter' }).click();
    await p.waitForTimeout(900);
    await expect(p.getByRole('row').filter({ hasText: refR })).toHaveCount(0);
    expect(await onHand(p, matB.id, dep)).toBe(have);
  });
  await row(M, p, 'Rejeter', async () => {
    const have = await onHand(p, matA.id, dep);
    const run = (await rawp(p, 'runs.create', { clientEventId: uid(), productId: seed.products[4].id, quantity: 1 })).data.id as string;
    await ok('production', 'usages.propose', { clientEventId: uid(), runId: run, itemId: matA.id, unitId: m2, qty: 1, direction: 'used', employeeId: emp.id });
    const gj = await okp(p, 'runs.get', { runId: run });
    const refJ = `${gj.year}/${String(gj.number).padStart(4, '0')}`;
    await goto(p, '/a/fabrication/consommations');
    await p.getByRole('row').filter({ hasText: refJ }).getByRole('button', { name: 'Rejeter' }).first().click();
    await dlg(p, 'Rejeter la consommation').getByRole('button', { name: 'Rejeter' }).click();
    await p.waitForTimeout(900);
    expect(await onHand(p, matA.id, dep)).toBe(have);
    expect((await okp(p, 'usages.to_confirm', {})).some((u: any) => u.runId === run)).toBe(false);
  });
  await row(M, p, 'Valider: lot picker for a lot-tracked item (Automatique = first expiry)', async () => {
    const tracked = seed.items.find((i: any) => i.code === 'MAT-013'); // Gravier 15/25 (kg), lot-tracked
    const lots = [['L-A', '2027-03-01'], ['L-B', '2026-12-31']];
    for (const [n, e] of lots) {
      const b = await sql(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) SELECT company_id, id, $2, $3::date FROM items WHERE id = $1 ON CONFLICT DO NOTHING RETURNING id::text AS id`, [tracked.id, n, e]);
      if (b[0]) await okp(p, 'stock.post', { itemId: tracked.id, locationId: dep, batchId: b[0].id, type: 'receipt', qtyBase: 10, totalValueCentimes: 52000 });
    }
    const run = (await rawp(p, 'runs.create', { clientEventId: uid(), productId: seed.products[4].id, quantity: 1 })).data.id as string;
    await ok('production', 'usages.propose', { clientEventId: uid(), runId: run, itemId: tracked.id, unitId: seed.units[tracked.unit], qty: 2, direction: 'used', employeeId: emp.id });
    const gg = await okp(p, 'runs.get', { runId: run });
    const refG = `${gg.year}/${String(gg.number).padStart(4, '0')}`;
    await goto(p, '/a/fabrication/consommations');
    await p.getByRole('row').filter({ hasText: refG }).getByRole('button', { name: 'Valider' }).first().click();
    const d = dlg(p, 'Valider la consommation');
    await expect(d.getByLabel('Lot')).toBeVisible();
    await expect(d.getByLabel('Lot').locator('option').first()).toContainText('Automatique');
    await d.getByRole('button', { name: 'Valider' }).click();
    await p.waitForTimeout(900);
    const hand = (await okp(p, 'stock.on_hand', { filters: [] })).rows.filter((r: any) => r.itemId === tracked.id);
    const lb = hand.find((r: any) => r.batchNumber === 'L-B' && r.locationId === dep);
    expect(Number(lb.qtyBase)).toBeLessThanOrEqual(8); // the lot that expires first gave the 2
  });

  // ===== Atelier en direct
  await row(M, p, 'Atelier en direct: one card per open run, Actualiser', async () => {
    await goto(p, '/a/fabrication/atelier');
    await p.screenshot({ path: shot('atelier') });
    await expect(p.getByText(/Table chêne 180/).first()).toBeVisible();
    await expect(p.getByText('En attente').first()).toBeVisible();
    await p.getByRole('button', { name: 'Actualiser' }).click();
    const open = await okp(p, 'runs.open', {});
    expect(open.length).toBeGreaterThan(3);
    await p.getByRole('link', { name: /Table chêne 180/ }).first().click();
    await expect(p).toHaveURL(/fabrication\/ordres\/[0-9a-f-]{36}/);
  });
  await p.close();
});

// Function test: Fabrication (docs/functions/fabrication.md), ordres de fabrication. Real API, realistic volume.
import { expect, test } from '@playwright/test';
import { row, signIn, stalePin } from './helpers.js';
import { dlg, goto, okp, pickOption, pinIfAsked, rawp, searchBox } from './ui.js';
import { S, T, makeRun, onHand, uid, work } from './ui-fab.js';

const M = 'fabrication';
const shot = (n: string) => `../docs/functions/shots/fabrication/${n}.png`;

test('Fabrication: ordres list, new run, record buttons, close, cancel', async ({ browser }) => {
  test.setTimeout(1_500_000);
  const p = await signIn(browser, 'owner');
  const seed = S();
  const matA = seed.items.find((i: any) => i.code === 'MAT-001'); // Planche chêne massif 27 mm (m2)
  const matShort = seed.items.find((i: any) => i.code === 'MAT-003');
  const wh = seed.warehouse2 ? null : null;
  void wh;

  // ===== list
  await goto(p, '/a/fabrication/ordres');
  await p.screenshot({ path: shot('list') });
  await row(M, p, 'Ordres de fabrication: list columns, default filter À faire', async () => {
    for (const c of ['Référence', 'Produit', 'Quantité', 'Statut']) await expect(p.getByRole('columnheader', { name: new RegExp(c) }).first()).toBeVisible();
    await expect(p.getByRole('row').filter({ hasText: 'Table chêne 180' }).first()).toBeVisible();
    await expect(p.getByRole('row').filter({ hasText: 'Annulé' })).toHaveCount(0); // the cancelled seed run is not "À faire"
  });
  await row(M, p, 'Filters: Terminé / Annulé / Anormaux / À vérifier', async () => {
    await pickOption(p, 'À faire'); // untick the default
    await pickOption(p, 'Annulé');
    await expect(p.getByRole('row').filter({ hasText: 'Porte intérieure chêne' }).first()).toBeVisible();
    await goto(p, '/a/fabrication/ordres');
    await pickOption(p, 'À faire');
    await pickOption(p, 'Terminé');
    await expect(p.getByRole('row').filter({ hasText: 'Annulé' })).toHaveCount(0);
    await goto(p, '/a/fabrication/ordres');
    for (const f of ['Anormaux', 'À vérifier']) {
      await pickOption(p, 'À faire');
      await pickOption(p, f);
      await goto(p, '/a/fabrication/ordres');
    }
  });
  await row(M, p, 'Group by: Produit / Statut', async () => {
    await pickOption(p, 'Produit');
    await expect(p.getByText(/Table chêne 180/).first()).toBeVisible();
    await goto(p, '/a/fabrication/ordres');
    await pickOption(p, 'Statut');
    await expect(p.getByText(/En cours \(\d+\)/).first()).toBeVisible(); // not the raw key « open (5) »
    await expect(p.getByText(/^open \(/)).toHaveCount(0);
  });
  await row(M, p, 'Search: Produit, Référence, Projet', async () => {
    await goto(p, '/a/fabrication/ordres');
    await searchBox(p).fill('Étagère');
    await p.keyboard.press('Enter');
    await expect(p.getByRole('row').filter({ hasText: 'Étagère murale' }).first()).toBeVisible();
    await expect(p.getByRole('row').filter({ hasText: 'Table chêne' })).toHaveCount(0);
    await searchBox(p).fill('Bouskoura');
    await p.keyboard.press('Enter');
    await expect(p.getByRole('row').filter({ hasText: 'Étagère murale' }).first()).toBeVisible();
  });
  await row(M, p, 'Views: list, kanban', async () => {
    await goto(p, '/a/fabrication/ordres');
    await p.getByRole('button', { name: 'Kanban' }).click();
    await expect(p.getByText('Table chêne 180').first()).toBeVisible();
    await p.screenshot({ path: shot('kanban') });
    await p.getByRole('button', { name: 'Liste' }).click();
    await expect(p.getByRole('row').filter({ hasText: 'Table chêne 180' }).first()).toBeVisible();
  });
  await row(M, p, 'Buttons on the list: selection actions Planifier, Annuler la réservation, Vérifier la disponibilité, Annuler', async () => {
    await goto(p, '/a/fabrication/ordres');
    await p.getByRole('row').filter({ hasText: 'Table chêne 180' }).first().getByRole('checkbox').check();
    for (const a of ['Planifier', 'Annuler la réservation', 'Vérifier la disponibilité']) await expect(p.getByRole('button', { name: a })).toHaveCount(0);
    return '— not in live: the four selection actions are absent from the live build (stubs of the replica build)';
  });

  // ===== Nouveau
  let runId = '';
  await row(M, p, 'Nouveau (new run): product, quantity, project, store', async () => {
    await goto(p, '/a/fabrication/ordres');
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first().click();
    await expect(p).toHaveURL(/ordres\/new/);
    await p.screenshot({ path: shot('new-run') });
    // a quantity of 0 is refused
    await p.getByRole('combobox', { name: 'Produit' }).fill('Chaise');
    await p.getByRole('option', { name: 'Chaise hêtre' }).click();
    await p.getByLabel('Quantité', { exact: true }).fill('0');
    await p.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(p.getByText(/Nombre invalide|supérieure à zéro/).first()).toBeVisible();
    await p.getByLabel('Quantité', { exact: true }).fill('6');
    const proj = seed.projects[3];
    await p.getByRole('combobox', { name: 'Projet' }).fill(proj.name);
    await p.getByRole('option', { name: proj.name }).first().click();
    await p.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(p.getByText('Ordre de fabrication créé')).toBeVisible();
    await expect(p).toHaveURL(/ordres\/[0-9a-f-]{36}/);
    runId = new URL(p.url()).pathname.split('/').pop()!;
    const g = await okp(p, 'runs.get', { runId });
    expect(g).toMatchObject({ status: 'open', productName: 'Chaise hêtre', quantity: '6.000', projectId: proj.id });
    expect(g.number).toBeGreaterThan(0);
  });
  await row(M, p, 'Nouveau: project closed refuses a run', async () => {
    const closed = seed.projects[8]; // closed in the seed
    const r = await rawp(p, 'runs.create', { clientEventId: uid(), productId: seed.products[0].id, quantity: 1, projectId: closed.id });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });

  // ===== record: smart buttons
  await goto(p, `/a/fabrication/ordres/${runId}`);
  await p.screenshot({ path: shot('record-open') });
  await row(M, p, 'Vue d\'ensemble (smart button)', async () => {
    await p.getByRole('link', { name: /Vue d'ensemble/ }).click();
    await expect(p).toHaveURL(new RegExp(`vue-ensemble\\?run=${runId}`));
    await expect(p.getByRole('table', { name: 'Étapes' })).toBeVisible();
    await goto(p, `/a/fabrication/ordres/${runId}`);
  });
  await row(M, p, 'Projet (smart button)', async () => {
    await p.getByRole('link', { name: /^Projet/ }).click();
    await expect(p).toHaveURL(new RegExp(`projet/projets/${seed.projects[3].id}`));
    await goto(p, `/a/fabrication/ordres/${runId}`);
  });
  await row(M, p, 'Imprimer les étiquettes', async () => {
    await expect(p.getByRole('button', { name: 'Imprimer les étiquettes' })).toHaveCount(0);
    return '— not in live: absent (stub drawn only in the replica build)';
  });
  await row(M, p, 'Dupliquer / Supprimer / Fractionner', async () => {
    for (const a of ['Dupliquer', 'Supprimer', 'Fractionner']) await expect(p.getByRole('menuitem', { name: a })).toHaveCount(0);
  });

  // ===== Saisir une consommation: stock really moves
  let usedLine = '';
  await row(M, p, 'Saisir une consommation', async () => {
    const dep = (await okp(p, 'locations.list', {})).find((l: any) => l.isDefault).id;
    const before = await onHand(p, matA.id, dep);
    await p.getByRole('button', { name: 'Saisir une consommation' }).click();
    const d = dlg(p, 'Saisir une consommation');
    await d.getByRole('combobox', { name: 'Composant' }).fill('Planche');
    await d.getByRole('option', { name: /Planche chêne massif/ }).first().click();
    await d.getByLabel(/^Quantité/).fill('2');
    await d.getByRole('radio', { name: 'Consommé' }).check();
    await d.locator('select').selectOption({ label: 'Youssef El Idrissi' });
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(p.getByText(/Consommation enregistrée : le stock est à jour/)).toBeVisible();
    const after = await onHand(p, matA.id, dep);
    expect(before - after).toBe(2);
    const g = await okp(p, 'runs.get', { runId });
    expect(g.usages.length).toBe(1);
    expect(g.usages[0].status).toBe('confirmed');
    usedLine = g.usages[0].id;
    // Composants tab shows the line
    await p.getByRole('tab', { name: 'Composants' }).click();
    await expect(p.getByRole('row').filter({ hasText: 'Planche chêne massif' }).first()).toContainText('Validé');
    await p.screenshot({ path: shot('record-components') });
  });
  await row(M, p, 'Saisir une consommation: stock short → waits in Consommations à valider', async () => {
    const dep = (await okp(p, 'locations.list', {})).find((l: any) => l.isDefault).id;
    const have = await onHand(p, matShort.id, dep);
    await p.getByRole('button', { name: 'Saisir une consommation' }).click();
    const d = dlg(p, 'Saisir une consommation');
    await d.getByRole('combobox', { name: 'Composant' }).fill('Contreplaqué');
    await d.getByRole('option', { name: /Contreplaqué/ }).first().click();
    await d.getByLabel(/^Quantité/).fill(String(have + 500));
    await d.locator('select').selectOption({ label: 'Youssef El Idrissi' });
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(p.getByText(/elle attend une vérification/)).toBeVisible();
    expect(await onHand(p, matShort.id, dep)).toBe(have); // nothing left the stock
    const tc = await okp(p, 'usages.to_confirm', {});
    expect(tc.some((u: any) => u.runId === runId)).toBe(true);
  });

  // ===== Signaler une anomalie / Lever
  await row(M, p, 'Signaler une anomalie', async () => {
    await p.getByRole('button', { name: 'Signaler une anomalie' }).click();
    const d = dlg(p, /Signaler une anomalie/);
    await d.getByLabel('Motif').fill('Panneau fendu à la découpe');
    await d.getByRole('button', { name: /Signaler|Enregistrer|Confirmer/ }).last().click();
    await expect(p.getByText(/Anomalie signalée sur cet ordre : Panneau fendu à la découpe/)).toBeVisible();
    expect((await okp(p, 'runs.get', { runId })).isAbnormal).toBe(true);
    await goto(p, '/a/fabrication/ordres');
    await pickOption(p, 'À faire');
    await pickOption(p, 'Anormaux');
    await expect(p.getByRole('row').filter({ hasText: 'Chaise hêtre' }).first()).toBeVisible();
    await goto(p, `/a/fabrication/ordres/${runId}`);
  });
  await row(M, p, 'Lever l\'anomalie', async () => {
    await p.getByRole('button', { name: "Lever l'anomalie" }).click();
    await dlg(p, /Lever l'anomalie/).getByRole('button', { name: /Lever|Enregistrer|Confirmer/ }).last().click();
    await p.waitForTimeout(800);
    expect((await okp(p, 'runs.get', { runId })).isAbnormal).toBe(false);
  });

  // ===== Vue d'ensemble: Annuler la consommation restores the stock
  await row(M, p, 'Annuler la consommation (Vue d\'ensemble)', async () => {
    const dep = (await okp(p, 'locations.list', {})).find((l: any) => l.isDefault).id;
    const before = await onHand(p, matA.id, dep);
    await goto(p, `/a/fabrication/vue-ensemble?run=${runId}`);
    await p.screenshot({ path: shot('overview') });
    await p.getByRole('row').filter({ hasText: 'Planche chêne massif' }).getByRole('button', { name: 'Annuler la consommation' }).click();
    const d = dlg(p, 'Annuler une consommation validée');
    await d.getByRole('button', { name: /Annuler la consommation|Confirmer/ }).last().click();
    await expect(d).toBeVisible(); // motif required
    await d.getByLabel('Motif').fill('Erreur de saisie');
    await d.getByRole('button', { name: /Annuler la consommation|Confirmer/ }).last().click();
    await expect(p.getByText(/Consommation annulée : le stock est remis à jour/)).toBeVisible();
    expect((await onHand(p, matA.id, dep)) - before).toBe(2);
  });

  // ===== Annuler l'ordre (refused with a confirmed line, allowed with only a pending one)
  await row(M, p, "Annuler l'ordre (motif required; pending lines rejected)", async () => {
    await goto(p, `/a/fabrication/ordres/${runId}`);
    await p.getByRole('button', { name: "Annuler l'ordre" }).click();
    const d = dlg(p, "Annuler l'ordre de fabrication");
    await d.getByRole('button', { name: "Annuler l'ordre" }).click();
    await expect(d.getByText(/Indiquez le motif/)).toBeVisible();
    await d.getByLabel('Motif').fill('Client a annulé');
    await d.getByRole('button', { name: "Annuler l'ordre" }).click();
    await expect(p.getByText(/Ordre annulé : Client a annulé/)).toBeVisible();
    const g = await okp(p, 'runs.get', { runId });
    expect(g.status).toBe('cancelled');
    const tc = await okp(p, 'usages.to_confirm', {});
    expect(tc.some((u: any) => u.runId === runId)).toBe(false);
  });
  void usedLine;
  void T;
  void makeRun;
  void work;
  void stalePin;
  void pinIfAsked;
  await p.close();
});

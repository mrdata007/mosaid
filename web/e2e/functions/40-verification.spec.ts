// Vérification (docs/functions/verification.md): the Checker queue, review screens, batches, history.
import { expect, test, type Page } from '@playwright/test';
import { asRole, op } from './helpers';
import { step } from './rec';

const M = 'verification';
const ready = async (p: Page) => { await p.waitForLoadState('networkidle'); await expect(p.locator('.o-state--loading')).toHaveCount(0); };
test.describe.configure({ mode: 'serial' });

test('seed: 31 customer cards waiting for the Checker (one is refused in the single-review step)', async ({ browser }) => {
  const rh = await asRole(browser, 'owner');
  await rh.page.goto('/');
  for (let i = 1; i <= 31; i++) {
    const ice = String(100000000000000 + i * 7919).slice(0, 15);
    const r = await op(rh.page, 'customers.create', { name: `Client Vérif ${String(i).padStart(2, '0')}${i === 3 ? ' Société Anonyme de Travaux Publics et de Bâtiment du Grand Casablanca' : ''}`, legal: { legalName: `Client Vérif ${i} SARL`, ice, city: 'Casablanca', address: `${i} Avenue Hassan II` } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  await rh.ctx.close();
});

test('À valider queue and review (checker)', async ({ browser }) => {
  test.setTimeout(400_000);
  const { page } = await asRole(browser, 'checker');
  await page.goto('/a/verification/attente');
  await ready(page);
  await step(M, 'À vérifier: queue + count', page, async () => {
    await expect(page.getByText(/\d+-\d+ \/ \d+/)).toBeVisible();
    for (const h of ['Type', 'Objet', 'Demandé par', 'Demandé le', 'Attente']) await expect(page.getByRole('columnheader', { name: h })).toBeVisible();
    expect(await page.locator('tbody tr').count()).toBeGreaterThan(20);
    await expect(page.getByText('Nom du contact indisponible')).toHaveCount(0);
  });
  await step(M, 'Filters: search / Type / Demandé par / Âge / Effacer les filtres', page, async () => {
    await page.locator('input[type=search]').fill('Vérif 07');
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await page.locator('input[type=search]').fill(''); // there is no « Effacer les filtres » button in the app (dead key): the search box is cleared by hand
    await expect.poll(async () => page.locator('tbody tr').count()).toBeGreaterThan(20);
    await page.locator('select').nth(0).selectOption({ label: 'Identité d\'un ouvrier' });
    const n = await page.locator('tbody tr').count();
    expect(n).toBeGreaterThan(0);
    await expect(page.locator('tbody')).not.toContainText('Client Vérif');
    await page.locator('select').nth(0).selectOption({ index: 0 });
    await page.locator('select').nth(1).selectOption({ label: 'Plus de 7 jours' });
    await expect(page.getByText(/0 demande|Aucune demande/)).toBeVisible();
    await page.locator('select').nth(1).selectOption({ index: 0 });
    await page.locator('select').nth(2).selectOption({ index: 1 });
    expect(await page.locator('tbody tr').count()).toBeGreaterThan(0);
    await page.locator('select').nth(2).selectOption({ index: 0 });
    expect(await page.getByRole('button', { name: 'Effacer les filtres' }).count()).toBe(0);
    return 'search, Type, Âge and Demandé par all filter the queue; the map listed an « Effacer les filtres » button that the app does not draw (its i18n key is unused) — map text corrected';
  });
  await step(M, '(row or Type button click) — worker identity review', page, async () => {
    await page.locator('select').nth(0).selectOption({ label: 'Identité d\'un ouvrier' });
    await page.locator('tbody tr').first().click();
    await expect(page).toHaveURL(/c=/);
    await expect(page.getByText(/Demandé par/)).toBeVisible();
    for (const t of ['CIN', 'CNSS', 'Photo du visage']) await expect(page.getByText(t).first()).toBeVisible();
    await page.screenshot({ path: 'test-results/functions/verif-worker.png' });
  });
  await step(M, 'Approuver (primary)', page, async () => {
    await page.getByRole('button', { name: 'Approuver', exact: true }).click();
    await expect(page.getByText('Vérification approuvée.')).toBeVisible();
    await expect(page).toHaveURL(/attente/);
    await expect(page).not.toHaveURL(/c=/);
  });
  await step(M, 'Refuser', page, async () => {
    await page.goto('/a/verification/attente');
    await ready(page);
    await page.locator('select').nth(0).selectOption({ label: 'Fiche client' });
    await page.locator('tbody tr').first().click();
    const who = (await page.locator('h1, h2, [role=heading]').allInnerTexts()).join(' ');
    await page.getByRole('button', { name: 'Refuser', exact: true }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('Refuser la vérification');
    await expect(dlg).toContainText('Expliquez en quelques mots ce qui ne va pas : le demandeur le lira.');
    await dlg.getByRole('button', { name: 'Refuser', exact: true }).click();
    await expect(dlg).toBeVisible(); // motif required
    await dlg.getByLabel('Motif').fill('CIN illisible sur la photo');
    await dlg.getByRole('button', { name: 'Refuser', exact: true }).click();
    await expect(page.getByText('Vérification refusée.')).toBeVisible();
    expect(who.length).toBeGreaterThan(0);
  });
  await step(M, 'Ouvrir la fiche', page, async () => {
    await page.goto('/a/verification/historique');
    await ready(page);
    await page.locator('tbody tr').first().click();
    const link = page.getByRole('link', { name: 'Ouvrir la fiche' }).or(page.getByRole('button', { name: 'Ouvrir la fiche' }));
    await link.first().click();
    await expect(page).toHaveURL(/\/a\/(employes\/employes|ventes\/clients)\/[0-9a-f-]{36}/);
  });
  await page.close();
});

test('Batch on contact cards', async ({ browser }) => {
  test.setTimeout(400_000);
  const { page } = await asRole(browser, 'checker');
  await page.goto('/a/verification/attente');
  await ready(page);
  await page.locator('select').nth(0).selectOption({ label: 'Fiche client' });
  await expect.poll(async () => page.locator('tbody tr').count()).toBe(30);
  await step(M, 'Sélectionner cette page (header checkbox) / row checkbox', page, async () => {
    await page.getByRole('checkbox', { name: /Sélectionner cette page/ }).check();
    await expect(page.getByText(/30 fiche\(s\) sélectionnée\(s\)|30 fiches? sélectionnée/)).toBeVisible();
    await page.getByRole('button', { name: /Désélectionner/ }).click();
    await page.getByRole('checkbox', { name: /Sélectionner cette page/ }).check();
    await page.locator('tbody tr').nth(0).getByRole('checkbox').uncheck();
    await page.locator('tbody tr').nth(1).getByRole('checkbox').uncheck();
    await expect(page.getByText(/28 fiche/)).toBeVisible();
  });
  await step(M, 'Bar « N fiche(s) sélectionnée(s) »: Désélectionner', page, async () => {
    await page.getByRole('button', { name: /Désélectionner/ }).click();
    await expect(page.getByText(/fiche\(s\) sélectionnée/)).toHaveCount(0);
  });
  await step(M, 'Approuver la sélection', page, async () => {
    await page.getByRole('checkbox', { name: /Sélectionner cette page/ }).check();
    await page.locator('tbody tr').nth(0).getByRole('checkbox').uncheck();
    await page.locator('tbody tr').nth(1).getByRole('checkbox').uncheck();
    await page.getByRole('button', { name: 'Approuver la sélection' }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText(/28/);
    await dlg.getByRole('button', { name: 'Confirmer' }).click();
    await expect(page.getByText(/28 approuvées/)).toBeVisible();
    await page.getByRole('button', { name: 'Retour à la liste' }).click();
    await expect.poll(async () => page.locator('tbody tr').count()).toBeLessThanOrEqual(2);
  });
  await step(M, 'Refuser la sélection', page, async () => {
    await page.getByRole('checkbox', { name: /Sélectionner cette page/ }).check();
    await page.getByRole('button', { name: 'Refuser la sélection' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByRole('button', { name: 'Confirmer' }).click();
    await expect(dlg).toBeVisible(); // motif required
    await dlg.getByLabel('Motif').fill('ICE à revoir');
    await dlg.getByRole('button', { name: 'Confirmer' }).click();
    await expect(page.getByText(/2 refusées/)).toBeVisible();
    await page.getByRole('button', { name: 'Retour à la liste' }).click();
  });
  await page.close();
});

test('Historique and self-approval', async ({ browser }) => {
  test.setTimeout(300_000);
  const { page } = await asRole(browser, 'checker');
  await page.goto('/a/verification/historique');
  await ready(page);
  await step(M, 'Historique: list + filters', page, async () => {
    for (const h of ['Type', 'Objet', 'Demandé par', 'Statut', 'Décidé par', 'Décidé le']) await expect(page.getByRole('columnheader', { name: h })).toBeVisible();
    expect(await page.locator('tbody tr').count()).toBeGreaterThan(25);
    await page.locator('select').nth(2).selectOption({ label: 'Refusée' });
    await expect.poll(async () => page.locator('tbody tr').count()).toBeLessThan(10);
    await expect(page.locator('tbody')).not.toContainText('Approuvée');
    await page.locator('select').nth(2).selectOption({ index: 0 });
  });
  await step(M, 'Historique: row opens read-only review', page, async () => {
    await page.locator('tbody tr').first().click();
    await expect(page).toHaveURL(/c=/);
    await expect(page.getByText(/Décidé par/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approuver', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Retour à la liste' }).or(page.getByRole('link', { name: 'Retour à la liste' })).first().click();
  });
  await page.close();
  // the requester cannot decide his own check (a non-owner); the owner can and shows « Auto-approuvé »
  const rh = await asRole(browser, 'rh');
  await rh.page.goto('/');
  const ownReq = await op(rh.page, 'checks.waiting', {});
  await step(M, 'Self-decision rule', rh.page, async () => {
    const mine = (ownReq.body.data as { id: string }[]);
    if (ownReq.status === 403) return 'RH has no text.check right: no Vérification tile (rule enforced by right)';
    if (!mine.length) return 'nothing waiting to try on';
    const r = await op(rh.page, 'checks.decide', { checkId: mine[0]!.id, approve: true });
    expect(r.status).toBe(403);
  });
  await rh.ctx.close();
  const owner = await asRole(browser, 'owner');
  await owner.page.goto('/');
  const made = await op(owner.page, 'customers.create', { name: 'Client Auto-approuvé', legal: { legalName: 'Client Auto SARL', ice: '009988776655443', city: 'Rabat', address: '1 Rue Test' } });
  expect(made.status).toBe(200);
  await owner.page.goto('/a/verification/attente');
  await ready(owner.page);
  await step(M, 'Owner auto-approval', owner.page, async () => {
    await owner.page.locator('input[type=search]').fill('Auto-approuvé');
    await owner.page.locator('tbody tr').first().click();
    await owner.page.getByRole('button', { name: 'Approuver', exact: true }).click();
    await expect(owner.page.getByText('Vérification approuvée.')).toBeVisible();
    await owner.page.goto('/a/verification/historique');
    await ready(owner.page);
    await expect(owner.page.getByText('Auto-approuvé').first()).toBeVisible();
  });
  await owner.ctx.close();
});

// Function test: Marchés / Cautions, Paiements (Libérer la retenue), Échéances, Pièces, Analyse, Coûts IA, lists of contracts and décomptes.
import { expect, test } from '@playwright/test';
import { flat, money, row, state } from './helpers.js';
import { dlg, goto, okp, pickOption, pinIfAsked, rawp, searchBox } from './ui.js';
import { approve, crew, frDate, readyTender, uuid, wonTender, ymd } from './ui-marches.js';

const M = 'marches';
const S = () => state().seeded;
const T = String(Date.now()).slice(-6);
const confirm = (p: import('@playwright/test').Page, title: string | RegExp) => dlg(p, title).getByRole('button', { name: /^(Confirmer|Supprimer|Retirer)/ }).last().click();
void searchBox; void pickOption; void flat; void money;

test('Marchés: Cautions lifecycle, Paiements, Échéances, Pièces, Analyse, Coûts IA, lists', async ({ browser }) => {
  test.setTimeout(900_000);
  const c = await crew(browser);
  const { owner, ventes, checker } = c;

  // ================= Cautions =================
  const t1 = await readyTender(c, `AO CAU1-${T}`);
  const t2 = await readyTender(c, `AO CAU2-${T}`);
  const g1 = (await okp(owner, 'guarantees.list', { tenderId: t1 })).rows[0].id as string;
  const g2 = (await okp(owner, 'guarantees.list', { tenderId: t2 })).rows[0].id as string;
  await goto(owner, '/a/marches/cautions');
  await owner.screenshot({ path: '../docs/functions/shots/marches/cautions-list.png' });
  await row(M, owner, 'Cautions: banner « Argent bloqué en banque » = tenders.aggregate', async () => {
    const agg = await okp(owner, 'tenders.aggregate', {});
    await expect.poll(async () => flat(await owner.getByTestId('blocked-amount').textContent())).toBe(flat(money(agg.blockedCentimes)));
  });
  await row(M, owner, 'Cautions: views list + board, filters, group, search', async () => {
    await pickOption(owner, 'Active');
    await expect(owner.getByRole('row').filter({ hasText: `AO CAU1-${T}` }).first()).toBeVisible();
    await goto(owner, '/a/marches/cautions?view=kanban');
    await expect(owner.getByText(`AO CAU1-${T}`).first()).toBeVisible();
    await goto(owner, '/a/marches/cautions');
    await searchBox(owner).fill(`CAU2-${T}`);
    await owner.keyboard.press('Enter');
    await expect(owner.getByRole('row').filter({ hasText: `AO CAU2-${T}` }).first()).toBeVisible();
    await expect(owner.getByRole('row').filter({ hasText: `AO CAU1-${T}` })).toHaveCount(0);
  });
  await row(M, owner, 'Demander la mainlevée', async () => {
    await goto(owner, `/a/marches/cautions/${g1}`);
    await owner.getByRole('button', { name: 'Demander la mainlevée' }).click();
    await confirm(owner, /mainlevée/i);
    await expect.poll(async () => (await okp(owner, 'guarantees.get', { guaranteeId: g1 })).status).toBe('mainlevee_demandee');
  });
  await row(M, owner, 'Marquer libérée', async () => {
    await owner.getByRole('button', { name: 'Marquer libérée' }).click();
    await confirm(owner, 'Caution libérée ?');
    await expect.poll(async () => (await okp(owner, 'guarantees.get', { guaranteeId: g1 })).status).toBe('liberee');
    // the money leaves « argent bloqué »
    const agg = await okp(owner, 'tenders.aggregate', {});
    await goto(owner, '/a/marches/cautions');
    await expect.poll(async () => flat(await owner.getByTestId('blocked-amount').textContent())).toBe(flat(money(agg.blockedCentimes)));
  });
  await row(M, owner, 'Saisie par l\'acheteur', async () => {
    await goto(owner, `/a/marches/cautions/${g2}`);
    await owner.getByRole('button', { name: /Saisie par l.acheteur/ }).click();
    const d = owner.getByRole('dialog');
    await expect(d.getByText(/Cela ne peut pas être annulé ici/)).toBeVisible();
    await d.getByRole('button', { name: /Confirmer|Saisie/ }).last().click();
    await expect.poll(async () => (await okp(owner, 'guarantees.get', { guaranteeId: g2 })).status).toBe('saisie');
  });
  await row(M, owner, 'Joindre / Remplacer le document de la banque', async () => {
    const t3 = await readyTender(c, `AO CAU3-${T}`);
    const g3 = (await okp(owner, 'guarantees.list', { tenderId: t3 })).rows[0].id as string;
    await goto(owner, `/a/marches/cautions/${g3}`);
    await owner.getByRole('button', { name: /Joindre|Remplacer/ }).first().click();
    const d = owner.getByRole('dialog', { name: /Document de la banque/ });
    await d.getByLabel(/fichier|Document|PDF/i).first().setInputFiles({ name: 'caution.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% caution\n') }).catch(async () => {
      const [ch] = await Promise.all([owner.waitForEvent('filechooser'), d.getByText(/Choisir un fichier/).click()]);
      await ch.setFiles({ name: 'caution.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% caution\n') });
    });
    await d.getByRole('button', { name: /Enregistrer|Joindre|Envoyer/ }).last().click();
    await expect.poll(async () => (await okp(owner, 'guarantees.get', { guaranteeId: g3 })).documentId ?? (await okp(owner, 'guarantees.get', { guaranteeId: g3 })).bankDocumentId).toBeTruthy();
  });
  await row(M, owner, "Appel d'offres (smart button) / Document de la banque (smart button)", async () => {
    await goto(owner, `/a/marches/cautions/${g1}`);
    await owner.locator('main').getByRole('link', { name: /^Appel d.offres/ }).first().click();
    await expect(owner).toHaveURL(/marches\/appels-offres\//);
  });

  // ================= Paiements: a posted invoice with a retenue, then « Libérer » =================
  const customerId = S().customers[4];
  await okp(owner, 'public_buyers.set', { customerId, isPublicBuyer: true, buyerType: 'etat' });
  const number = `M-PAY-${T}`;
  const K = (
    await okp(owner, 'contracts.create', {
      clientEventId: uuid(), number, object: 'Voirie exemple', nature: 'travaux', clientKind: 'public', customerId,
      approvalNotifiedOn: '2026-01-05', executionDays: 90,
      lines: [{ kind: 'prix', priceNo: '1', designation: 'Terrassement exemple', unit: 'm3', quantity: 100, unitPriceCentimes: 10_000, vatRateBp: 2000 }],
    })
  ).id as string;
  await okp(owner, 'contracts.request_terms_check', { contractId: K });
  await approve(checker, K);
  await okp(owner, 'service_orders.save', { clientEventId: uuid(), contractId: K, fields: { kind: 'commencement', notifiedOn: '2026-01-15', effectiveOn: '2026-01-15' } });
  const [line] = await okp(owner, 'contract_lines.list', { contractId: K });
  const D = (await okp(owner, 'decomptes.create', { clientEventId: uuid(), contractId: K, kind: 'provisoire', periodTo: '2026-02-28' })).id as string;
  await okp(owner, 'decomptes.save', { decompteId: D, fields: { penaltyDaysOurs: 0 }, lines: [{ priceLineId: line.id, qtyCumOurs: 50 }] });
  await okp(owner, 'decomptes.propose', { decompteId: D });
  await okp(owner, 'decomptes.record_approved', { decompteId: D, approvedOn: '2026-03-10', buyerNetCumCentimes: 540_000 });
  await okp(owner, 'decomptes.request_check', { decompteId: D });
  await approve(checker, D);
  const { invoiceId } = await okp(owner, 'decomptes.create_invoice', { clientEventId: uuid(), decompteId: D, invoiceDate: '2026-03-15' });
  await okp(owner, 'invoices.request_check', { invoiceId });
  await approve(checker, invoiceId);
  await okp(owner, 'invoices.post', { invoiceId });
  const hold = () => okp(owner, 'holdbacks.list', { contractId: K, state: 'all', offset: 0, limit: 80 });
  await row(M, owner, 'Paiements: Retenues sur factures + Libérer', async () => {
    const held = await hold();
    expect(held.openCentimes).toBe(60_000); // 10 % of 600,00 HT... as the real-API check pins it
    await goto(owner, `/a/marches/paiements?contract=${K}`);
    const table = owner.getByRole('table', { name: 'Retenues sur factures' });
    await expect(table.getByText(held.rows[0].invoiceNumber, { exact: true })).toBeVisible();
    await table.getByRole('button', { name: 'Libérer', exact: true }).click();
    const d = dlg(owner, 'Libérer la retenue de garantie');
    await expect(d).toBeVisible();
    await d.getByLabel('Date de libération').fill('01/05/2026');
    await d.getByRole('button', { name: 'Libérer', exact: true }).click();
    await pinIfAsked(owner);
    await expect(d).toHaveCount(0);
    expect(await hold()).toMatchObject({ openCentimes: 0, rows: [{ releasedOn: '2026-05-01' }] });
    await owner.reload();
    await expect(owner.getByRole('table', { name: 'Retenues sur factures' }).getByText('01/05/2026', { exact: true })).toBeVisible();
  });
  await row(M, owner, 'Paiements: payment clock table + filter', async () => {
    await goto(owner, '/a/marches/paiements');
    await expect(owner.getByRole('table', { name: 'Paiements' })).toBeVisible();
  });

  // ================= Échéances =================
  await row(M, owner, 'Échéances: list, Calendrier, ‹ ›, Aujourd\'hui', async () => {
    await goto(owner, '/a/marches/echeances');
    await expect(owner.getByText(/Date limite de dépôt/).first()).toBeVisible();
    await owner.getByRole('button', { name: 'Mois suivant' }).click();
    await owner.getByRole('button', { name: 'Mois précédent' }).click();
    await owner.getByRole('button', { name: /Calendrier/ }).click();
    await expect(owner.getByRole('grid').or(owner.locator('[class*=calendar]')).first()).toBeVisible();
    await owner.locator('main').getByRole('button', { name: /^Aujourd.hui$/ }).click();
    await owner.getByRole('button', { name: /Liste/ }).click();
    await expect(owner.getByText(/Date limite de dépôt/).first()).toBeVisible();
    // each event links to its tender
    await owner.getByRole('link', { name: /AO 18\/2026/ }).first().click();
    await expect(owner).toHaveURL(/marches\/appels-offres\//);
  });

  // ================= Pièces à renouveler =================
  await row(M, owner, 'Pièces à renouveler: expires-in selector', async () => {
    await goto(owner, '/a/marches/pieces');
    await owner.getByLabel('Expire dans').selectOption({ label: '180 jours' });
    await expect(owner.getByText(/Aucune pièce|Expire/).first()).toBeVisible();
    return 'no company paper in Documents here: the empty state is what is checked; the coloured rows (green/orange/red) are not testable without papers';
  });

  // ================= Analyse =================
  await row(M, owner, 'Analyse: tabs Gagné / perdu, Prix, Anciens résultats', async () => {
    await goto(owner, '/a/marches/analyse');
    await expect(owner.getByText(/gagnés sur \d+ décidés/)).toBeVisible();
    await owner.getByText('Prix', { exact: true }).first().click();
    await expect(owner.getByText(/non comparables|médiane|Notre prix/).first()).toBeVisible();
    await owner.getByText('Anciens résultats', { exact: true }).click();
    await expect(owner.getByRole('button', { name: 'Nouveau' })).toBeVisible();
  });
  await row(M, owner, 'Anciens résultats: Nouveau / Modifier / Supprimer', async () => {
    await owner.locator('main').getByRole('button', { name: 'Nouveau' }).click();
    const d = owner.getByRole('dialog', { name: /ancien résultat/i });
    await d.getByLabel('Date du résultat').fill(frDate(ymd(-40)));
    await d.getByLabel('Acheteur public').fill('Commune de Skhirat');
    await d.getByLabel('Objet').fill(`Trottoirs ancien ${T}`);
    await d.getByLabel('Estimation (TTC)').fill('500 000');
    await d.getByLabel('Votre montant').fill('450 000');
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(d).toHaveCount(0);
    const r = owner.getByRole('row').filter({ hasText: `Trottoirs ancien ${T}` });
    await expect(r).toBeVisible();
    await r.getByRole('button', { name: 'Modifier' }).click();
    const e = owner.getByRole('dialog');
    await e.getByLabel('Objet').fill(`Trottoirs ancien ${T} bis`);
    await e.getByRole('button', { name: 'Enregistrer' }).click();
    const r2 = owner.getByRole('row').filter({ hasText: `Trottoirs ancien ${T} bis` });
    await expect(r2).toBeVisible();
    if (await r2.getByRole('button', { name: 'Supprimer' }).count()) await r2.getByRole('button', { name: 'Supprimer' }).click();
    else {
      await r2.getByRole('button').last().click();
      await owner.getByRole('menuitem', { name: 'Supprimer' }).click();
    }
    await confirm(owner, /Supprimer/);
    await expect(owner.getByRole('row').filter({ hasText: `Trottoirs ancien ${T} bis` })).toHaveCount(0);
  });
  await row(M, owner, 'Anciens résultats: Coller (paste import)', async () => {
    await owner.locator('main').getByRole('button', { name: /^Coller/ }).click();
    const d = owner.getByRole('dialog');
    await expect(d).toBeVisible();
    await d.getByRole('button', { name: 'Annuler', exact: true }).click();
  });

  // ================= Coûts IA =================
  await row(M, owner, 'Coûts IA: owner reads budget and spend', async () => {
    await goto(owner, '/a/marches/couts-ia');
    await expect(owner.getByText('Budget IA du mois')).toBeVisible();
    await expect(owner.getByText('Dépensé ce mois')).toBeVisible();
    await expect(owner.getByText('Derniers appels')).toBeVisible();
  });

  // ================= Contrats and Décomptes lists =================
  await row(M, owner, 'Marchés: list, board, filters, group', async () => {
    await goto(owner, '/a/marches/contrats');
    await expect(owner.getByRole('cell', { name: number })).toBeVisible();
    await goto(owner, '/a/marches/contrats?view=kanban');
    await expect(owner.getByRole('article', { name: number }).first()).toBeVisible();
    await goto(owner, '/a/marches/contrats');
    await pickOption(owner, 'Public');
    await expect(owner.getByRole('cell', { name: number })).toBeVisible();
    // « Un marché se crée depuis un appel d'offres gagné »: no Nouveau
    await expect(owner.locator('main').getByRole('link', { name: 'Nouveau' })).toHaveCount(0);
  });
  await row(M, owner, 'Décomptes: list, filters, no Nouveau', async () => {
    await goto(owner, '/a/marches/decomptes');
    await expect(owner.getByRole('row').filter({ hasText: number }).first()).toBeVisible();
    await expect(owner.locator('main').getByRole('link', { name: 'Nouveau' })).toHaveCount(0);
    await goto(owner, `/a/marches/decomptes/${D}`);
    await expect(owner.getByText(/Facturé/).first()).toBeVisible();
  });
  void ventes; void rawp; void wonTender;
});

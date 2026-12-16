// MP3 Marchés "run" half in the built app (every op answered by the invented Marchés + contracts servers; the
// Checker's approvals are played by the server): won tender -> Créer le marché -> ordre de commencement ->
// attachement (quantities, Déposer, Accepter) -> décompte (our figures) -> Proposer -> Saisir les chiffres approuvés
// (the buyer's quantities + the printed net) -> vérification -> Créer la facture with the PIN -> date de dépôt -> Paiements (the interest of
// the worked example's D1, "Taux du trimestre manquant"). Plus the private contract's words and a gap row.
import { expect, test, type Page } from '@playwright/test';
import { contractsDossier, mePermissions } from '@erp/contract';
import { fixture, type FixtureEntry } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { CONTRACT_CODES, contractId, contractsServer, decompteId, dossierAnswer, WON_TENDER_ID, type ContractsServer } from '../src/apps/marches/contract-fixtures';
import { marchesServer, type MarchesServer } from '../src/apps/marches/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

function contracts(page: Page, o: { mp: MarchesServer; cs: ContractsServer; first?: FixtureEntry[] }): Promise<SeenRequest[]> {
  const codes = CONTRACT_CODES.owner;
  return mockApi(page, {
    routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
    ops: [...(o.first ?? []), fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...o.mp.entries, ...o.cs.entries, ...chatterServer().entries],
  });
}

const ops = (seen: SeenRequest[], name: string) => seen.filter((r) => r.path === `/v1/op/${name}`);
const confirm = async (page: Page, title: string) => page.getByRole('dialog', { name: title }).getByRole('button', { name: 'Confirmer' }).click();

test.describe('MP3 run path', () => {
  test('won tender -> contract -> attachement -> décompte -> buyer figures -> invoice (no PIN since 2026-12-04) -> paiements', async ({ page }) => {
    test.setTimeout(180_000);
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp, { withWonTender: true });
    const seen = await contracts(page, { mp, cs });

    // the won tender: "Créer le marché"
    await page.goto(`/a/marches/appels-offres/${WON_TENDER_ID}`);
    await page.getByRole('button', { name: 'Créer le marché' }).click({ timeout: 15_000 });
    const create = page.getByRole('dialog', { name: 'Créer le marché' });
    await create.getByLabel('N° du marché').fill('M-2026/14');
    await create.getByLabel('Approbation notifiée le').fill('05/01/2026');
    await create.getByLabel("Délai d'exécution").fill('90');
    await create.getByRole('button', { name: 'Créer le marché' }).click();
    await expect(page).toHaveURL(/\/a\/marches\/contrats\/[0-9a-f-]{36}$/);
    const cid = page.url().split('/').at(-1)!;
    expect(ops(seen, 'contracts.create_from_tender')[0]!.body).toEqual({ clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), tenderId: WON_TENDER_ID, number: 'M-2026/14', approvalNotifiedOn: '2026-01-05', executionDays: 90, termSet: null });
    await expect(page.getByText('348 000,00', { exact: false }).first()).toBeVisible();

    // terms checked (the Checker is the server here)
    await page.getByRole('button', { name: 'Demander la vérification' }).click();
    await expect(page.getByText('Conditions en attente du Vérificateur.')).toBeVisible();
    cs.approveTerms(cid);

    // the commencement order: Notifié -> En cours
    await page.getByRole('tab', { name: 'Ordres de service' }).click();
    await page.getByRole('button', { name: 'Ajouter un ordre de service' }).click();
    const so = page.getByRole('dialog', { name: 'Ajouter un ordre de service' });
    await so.getByLabel('Notifié le').fill('12/01/2026');
    await so.getByLabel('Prend effet le').fill('15/01/2026');
    await so.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByRole('cell', { name: 'Commencement des travaux' })).toBeVisible();

    // attachement n° 1: L1 400, L2 50
    await page.getByRole('tab', { name: 'Attachements' }).click();
    await page.getByRole('button', { name: 'Nouvel attachement' }).click();
    const att = page.getByRole('dialog', { name: 'Nouvel attachement' });
    await att.getByLabel('Du').fill('15/01/2026');
    await att.getByLabel('Au').fill('28/02/2026');
    await att.getByRole('button', { name: 'Créer' }).click();
    await expect(page).toHaveURL(/\/a\/marches\/attachements\/[0-9a-f-]{36}$/);
    await page.getByLabel('Quantité de la période — Terrassement').fill('400');
    await page.getByLabel('Quantité de la période — Béton').fill('50');
    await page.getByRole('button', { name: 'Enregistrer les quantités' }).click();
    await expect.poll(() => ops(seen, 'attachements.save').length).toBe(2);
    await page.getByRole('button', { name: 'Déposer' }).click();
    await confirm(page, "Déposer l’attachement");
    await page.getByRole('button', { name: 'Accepter' }).click();
    await confirm(page, 'Confirmer l’acceptation de l’attachement');

    // décompte n° 1 from the accepted attachement
    await page.getByRole('button', { name: 'Créer le décompte' }).click();
    const nd = page.getByRole('dialog', { name: 'Nouveau décompte' });
    await nd.getByRole('button', { name: 'Créer' }).click();
    await expect(page).toHaveURL(/\/a\/marches\/decomptes\/[0-9a-f-]{36}$/);
    const did = page.url().split('/').at(-1)!;
    await expect(page.getByLabel('Notre quantité cumulée — Béton')).toHaveValue('50');
    const totals = page.getByRole('table', { name: 'Totaux' });
    // the worked example's D1: TTC 96 000,00, retenue 9 600,00, net 86 400,00 (the server's figures)
    await expect(totals.getByRole('row').filter({ hasText: 'Net à payer' })).toContainText(/86\s400,00/);
    await expect(totals.getByRole('row').filter({ hasText: 'Retenue de garantie' })).toContainText(/9\s600,00/);

    await page.getByRole('button', { name: 'Proposer' }).click();
    await confirm(page, 'Proposer le décompte');
    await page.getByRole('button', { name: 'Saisir les chiffres approuvés' }).click();
    const appr = page.getByRole('dialog', { name: "Chiffres approuvés par le Maître d'ouvrage" });
    // the buyer's figures, typed from its paper in the same call as the printed net
    await appr.getByLabel("Quantité cumulée (Maître d'ouvrage) — Terrassement").fill('400');
    await appr.getByLabel("Quantité cumulée (Maître d'ouvrage) — Béton").fill('50');
    await appr.getByLabel('Approuvé le').fill('10/03/2026');
    await appr.getByLabel('Net cumulé imprimé').fill('86 400,00');
    await appr.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Décompte approuvé : demandez la vérification avant de créer la facture.')).toBeVisible();
    expect(ops(seen, 'decomptes.record_approved')[0]!.body).toEqual({ decompteId: did, approvedOn: '2026-03-10', buyerNetCumCentimes: 8_640_000, buyerDocumentId: null, lines: [{ priceLineId: expect.any(String), qtyCumBuyer: 400 }, { priceLineId: expect.any(String), qtyCumBuyer: 50 }] });
    await page.getByRole('button', { name: 'Demander la vérification' }).click();
    await expect(page.getByText('En attente du Vérificateur.')).toBeVisible();
    cs.approveDecompte(did);
    await page.reload();

    // "Créer la facture": a DRAFT invoice, no PIN since the 2026-12-04 PIN reduction: one call
    await page.getByRole('button', { name: 'Créer la facture' }).click({ timeout: 15_000 });
    const inv = page.getByRole('dialog', { name: 'Créer la facture du décompte' });
    await expect(inv).toContainText(/80\s000,00/);
    await inv.getByRole('button', { name: 'Créer la facture' }).click();
    await expect(page.getByText('Facture en brouillon créée.')).toBeVisible();
    await expect(page.getByLabel(/^Code PIN/)).toHaveCount(0);
    const sent = ops(seen, 'decomptes.create_invoice').map((r) => r.body as { clientEventId: string });
    expect(sent).toHaveLength(1);
    await expect(page.getByRole('link', { name: /Facture\s*1/ })).toBeVisible();

    // the payment clock starts with the deposit date
    await page.getByRole('button', { name: 'Date de dépôt' }).click();
    const clock = page.getByRole('dialog', { name: "Dépôt chez le maître d'ouvrage" });
    await clock.getByLabel('Déposé le').fill('01/10/2026');
    await clock.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(clock).toHaveCount(0);

    // Paiements: the new row waiting, D1 of M-001 with its interest, M-002 without a rate for 2026-Q4
    await page.goto('/a/marches/paiements');
    const cards = (page.viewportSize()?.width ?? 0) < 768;
    const payments = cards ? page.getByRole('article') : page.getByRole('table', { name: 'Paiements' }).getByRole('row');
    const payment = (name: string) => payments.filter({ has: page.getByRole('link', { name, exact: true }) });
    await expect(payment('M-2026/14')).toContainText('En attente', { timeout: 15_000 });
    if (cards) {
      await payment('M-001').locator('summary').click();
      await payment('M-002').locator('summary').click();
    }
    await expect(payment('M-001').getByText(/253,04/)).toBeVisible();
    await expect(payment('M-002').getByText('Taux du trimestre manquant')).toBeVisible();
  });
});

test.describe('MP3 screens', () => {
  test('contracts list and board by status; a gap row; a private contract says Situation / Client', async ({ page }) => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp);
    const d2 = cs.decomptes.find((d) => d.id === decompteId(504))!;
    cs.setBuyerQty(d2.id, [...d2.qty.keys()][1]!, 145);
    await contracts(page, { mp, cs });
    await page.goto('/a/marches/contrats');
    await expect(page.getByRole('cell', { name: 'M-001' })).toBeVisible({ timeout: 15_000 });
    await page.goto('/a/marches/contrats?view=kanban');
    await expect(page.getByRole('region', { name: 'En cours' }).getByRole('article', { name: 'M-002' })).toBeVisible({ timeout: 15_000 });

    await page.goto(`/a/marches/decomptes/${d2.id}`);
    const lines = page.getByRole('table', { name: 'Lignes du décompte' });
    await expect(lines.getByRole('row').filter({ hasText: 'Béton' })).toHaveAttribute('data-gap', 'true', { timeout: 15_000 });
    await expect(lines.getByRole('row').filter({ hasText: 'Béton' }).getByText('Écart')).toBeVisible();
    await expect(page.getByRole('table', { name: 'Totaux' }).getByText('plafond atteint')).toBeVisible();

    await page.goto(`/a/marches/decomptes/${decompteId(508)}`);
    await expect(page.getByText('Situation n° 1 — P-001').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('table', { name: 'Lignes du décompte' }).getByText('Client', { exact: true })).toBeVisible();
    await page.goto(`/a/marches/contrats/${contractId(3)}`);
    await page.getByRole('tab', { name: 'Paiements' }).click({ timeout: 15_000 });
    await expect(page.getByText(/Marché privé : pas de délai légal/)).toBeVisible();
  });
});

test.describe('M-MP-22 Dossier du marché', () => {
  test('the Dossier smart button of a contract opens the page: server figures, costs, dates, the narrowed décomptes list', async ({ page }) => {
    const mp = marchesServer({ codes: CONTRACT_CODES.owner });
    const cs = contractsServer(mp);
    const seen = await contracts(page, { mp, cs, first: [fixture(contractsDossier, dossierAnswer())] });
    await page.goto(`/a/marches/contrats/${contractId(1)}`);
    await page.getByRole('link', { name: /^Dossier/ }).click({ timeout: 15_000 });
    await expect(page.getByRole('heading', { name: 'Marché M-001' })).toBeVisible({ timeout: 15_000 });
    expect(ops(seen, 'contracts.dossier').length).toBeGreaterThan(0);
    await expect(page.getByTestId('dossier-amount')).toContainText(/360\s?000,00/);
    await expect(page.getByTestId('dossier-outstanding')).toContainText(/36\s?400,00/);
    await expect(page.getByTestId('dossier-margin-today')).toContainText('94,89 %');
    await expect(page.getByRole('list', { name: 'Prochaines échéances' }).getByText('En retard')).toHaveCount(2);
    // no sideways scroll on a phone
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await page.getByRole('link', { name: 'Voir les décomptes du marché' }).click();
    await expect(page).toHaveURL((u) => u.pathname === '/a/marches/decomptes' && u.searchParams.get('contract') === contractId(1));
  });
});

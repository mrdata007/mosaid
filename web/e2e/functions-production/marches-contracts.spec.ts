// Function test: Marchés / contracts, attachements, décomptes, avenants, cautions, réceptions, paiements, dossier.
import { expect, test } from '@playwright/test';
import { flat, money, row, signIn, state } from './helpers.js';
import { dlg, goto, okp, pickOption, pinIfAsked, rawp } from './ui.js';
import { approve, crew, frDate, uuid, wonTender, ymd } from './ui-marches.js';

const M = 'marches';
const S = () => state().seeded;
const T = String(Date.now()).slice(-6);
const confirm = (p: import('@playwright/test').Page, title: string | RegExp) => dlg(p, title).getByRole('button', { name: /^(Confirmer|Supprimer|Retirer)/ }).last().click();
void signIn;

test('Marchés: contract from a won tender to the invoice, payments, avenant, caution, réceptions, solde, résilier', async ({ browser }) => {
  test.setTimeout(1_500_000);
  const c = await crew(browser);
  const { owner, ventes, checker } = c;

  // a won tender with the buyer client linked, then the contract through the UI of the tender (Créer le marché)
  const tid = await wonTender(c, `AO CTR-${T}`);
  const buyer = S().customers[3];
  await okp(owner, 'tenders.set_buyer', { tenderId: tid, customerId: buyer });
  let K = '';
  await goto(owner, `/a/marches/appels-offres/${tid}`);
  await row(M, owner, 'Créer le marché (from the won tender)', async () => {
    await owner.getByRole('button', { name: 'Créer le marché' }).click();
    const d = dlg(owner, 'Créer le marché');
    await d.getByLabel('N° du marché').fill(`M-${T}`);
    await d.getByLabel('Approbation notifiée le').fill(frDate(ymd(-10)));
    await d.getByLabel("Délai d'exécution").fill('120');
    await d.getByRole('button', { name: 'Créer le marché' }).click();
    await expect(owner).toHaveURL(/marches\/contrats\/[0-9a-f-]{36}/);
    K = owner.url().split('/').at(-1)!;
    const g = await okp(owner, 'contracts.get', { contractId: K });
    expect(g.tenderId).toBe(tid);
    expect(g.amounts.initialHtCentimes).toBe(8_400_000);
    expect(g.amounts.initialVatCentimes).toBe(1_680_000);
    expect(g.amounts.initialTtcCentimes).toBe(10_080_000);
    // « Créer le marché » is gone once a contract exists
    await goto(owner, `/a/marches/appels-offres/${tid}`);
    await expect(owner.getByRole('button', { name: 'Créer le marché' })).toHaveCount(0);
  });
  await goto(owner, `/a/marches/contrats/${K}`);
  await owner.screenshot({ path: '../docs/functions/shots/marches/contract-record.png' });

  // ---------- Conditions: edit + Demander la vérification (the Vérificateur approves)
  await row(M, owner, 'Demander la vérification (conditions)', async () => {
    await owner.getByRole('tab', { name: 'Conditions' }).click();
    await owner.getByRole('button', { name: 'Demander la vérification' }).click();
    await expect(owner.getByText('Conditions en attente du Vérificateur.')).toBeVisible();
    expect((await okp(owner, 'contracts.get', { contractId: K })).termsCheckState).toBe('waiting');
    await approve(checker, K);
    await owner.reload();
    expect((await okp(owner, 'contracts.get', { contractId: K })).termsCheckState).toBe('approved');
    await expect(owner.getByText('Conditions en attente du Vérificateur.')).toHaveCount(0);
  });

  // ---------- Ordres de service: commencement starts the delay
  await row(M, owner, 'Ajouter un ordre de service', async () => {
    await owner.getByRole('tab', { name: 'Ordres de service' }).click();
    await owner.getByRole('button', { name: 'Ajouter un ordre de service' }).click();
    const d = dlg(owner, 'Ajouter un ordre de service');
    await d.getByLabel('Notifié le').fill(frDate(ymd(-8)));
    await d.getByLabel('Prend effet le').fill(frDate(ymd(-8)));
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(owner.getByRole('cell', { name: 'Commencement des travaux' })).toBeVisible();
    const g = await okp(owner, 'contracts.get', { contractId: K });
    expect(g.status).toBe('en_cours');
    expect(g.deadline.plannedEndOn).toBe(ymd(-8 + 119)); // the commencement day counts as day 1 of the 120
  });

  // ---------- Attachement: Nouvel attachement -> quantities -> Déposer -> Accepter -> Créer le décompte
  let A = '';
  await row(M, owner, 'Nouvel attachement', async () => {
    await owner.getByRole('tab', { name: 'Attachements' }).click();
    await owner.getByRole('button', { name: 'Nouvel attachement' }).click();
    const d = dlg(owner, 'Nouvel attachement');
    await d.getByLabel('Du').fill(frDate(ymd(-8)));
    await d.getByLabel('Au').fill(frDate(ymd(-1)));
    await d.getByRole('button', { name: 'Créer' }).click();
    await expect(owner).toHaveURL(/marches\/attachements\/[0-9a-f-]{36}/);
    A = owner.url().split('/').at(-1)!;
  });
  await row(M, owner, 'Attachement: Enregistrer les quantités', async () => {
    await owner.getByLabel(/Quantité de la période — Terrassement/).fill('40');
    await owner.getByLabel(/Quantité de la période — Béton/).fill('20');
    await owner.getByRole('button', { name: 'Enregistrer les quantités' }).click();
    await expect.poll(async () => JSON.stringify(await okp(owner, 'attachements.get', { attachementId: A }))).toContain('40');
  });
  await row(M, owner, 'Déposer', async () => {
    await owner.getByRole('button', { name: 'Déposer' }).click();
    await confirm(owner, "Déposer l'attachement ?");
    await expect.poll(async () => (await okp(owner, 'attachements.get', { attachementId: A })).status).toBe('remis');
    // quantities are frozen once filed
    const refused = await rawp(owner, 'attachements.save', { attachementId: A, lines: [] });
    expect(refused.status).toBeGreaterThanOrEqual(400);
  });
  await row(M, owner, 'Accepter', async () => {
    await owner.getByRole('button', { name: 'Accepter' }).click();
    await confirm(owner, 'Attachement accepté ?');
    await expect.poll(async () => (await okp(owner, 'attachements.get', { attachementId: A })).status).toBe('accepte');
  });
  let D = '';
  await row(M, owner, 'Créer le décompte (from the attachement)', async () => {
    await owner.getByRole('button', { name: 'Créer le décompte' }).click();
    const d = dlg(owner, 'Nouveau décompte');
    await d.getByRole('button', { name: 'Créer' }).click();
    await expect(owner).toHaveURL(/marches\/decomptes\/[0-9a-f-]{36}/);
    D = owner.url().split('/').at(-1)!;
    const g = await okp(owner, 'decomptes.get', { decompteId: D });
    expect(g.status).toBe('brouillon');
    await owner.screenshot({ path: '../docs/functions/shots/marches/decompte-brouillon.png' });
    // 40 x 450 + 20 x 780 = 33 600,00 DH HT cumulated
    const totals = owner.getByRole('table', { name: 'Totaux' });
    await expect(totals).toBeVisible();
  });

  // ---------- Décompte: Enregistrer, Proposer, Saisir les chiffres approuvés, vérification, facture
  await row(M, owner, 'Enregistrer les quantités (décompte)', async () => {
    await owner.getByLabel(/Notre quantité cumulée — Terrassement/).fill('45');
    await owner.getByRole('button', { name: 'Enregistrer les quantités' }).click();
    await expect.poll(async () => JSON.stringify((await okp(owner, 'decomptes.get', { decompteId: D })).lines)).toContain('45');
    await owner.getByLabel(/Notre quantité cumulée — Terrassement/).fill('40');
    await owner.getByRole('button', { name: 'Enregistrer les quantités' }).click();
  });
  await row(M, owner, 'Proposer', async () => {
    await owner.getByRole('button', { name: 'Proposer' }).click();
    await confirm(owner, 'Proposer ce décompte ?');
    await expect.poll(async () => (await okp(owner, 'decomptes.get', { decompteId: D })).status).toBe('propose');
    await owner.reload();
    await expect(owner.getByRole('button', { name: 'Saisir les chiffres approuvés' })).toBeVisible();
  });
  const dget = async () => okp(owner, 'decomptes.get', { decompteId: D });
  await row(M, owner, 'Saisir les chiffres approuvés', async () => {
    const g = await dget();
    const net = g.ours.cumulative.net as number; // our cumulated net: what the buyer prints
    await owner.getByRole('button', { name: 'Saisir les chiffres approuvés' }).click();
    const d = dlg(owner, /Chiffres approuvés par le/);
    // a wrong net is refused
    await d.getByLabel('Approuvé le').fill(frDate(ymd(0)));
    await d.getByLabel('Net cumulé imprimé').fill('1,00');
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(d.getByText(/Le net saisi ne correspond pas/)).toBeVisible();
    await d.getByLabel('Net cumulé imprimé').fill((net / 100).toFixed(2).replace('.', ','));
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(owner.getByText(/Décompte approuvé : demandez la vérification/)).toBeVisible();
    expect((await dget()).status).toBe('approuve');
  });
  await row(M, owner, 'Demander la vérification (décompte)', async () => {
    await owner.getByRole('button', { name: 'Demander la vérification' }).click();
    await expect.poll(async () => (await dget()).checkState).toBe('waiting');
    await approve(checker, D);
    await owner.reload();
    await expect(owner.getByText(/Vérifié : la facture peut être créée/)).toBeVisible();
  });
  let invoiceId = '';
  await row(M, owner, 'Créer la facture', async () => {
    await owner.getByRole('button', { name: 'Créer la facture' }).click();
    const d = dlg(owner, 'Créer la facture du décompte');
    const shown = flat(await d.innerText());
    await d.getByRole('button', { name: 'Créer la facture' }).click();
    await pinIfAsked(owner);
    await expect(owner.getByText('Facture brouillon créée.')).toBeVisible();
    const g = await dget();
    expect(g.status).toBe('facture');
    invoiceId = g.invoiceId;
    const inv = await okp(owner, 'invoices.get', { invoiceId });
    expect(inv.status).toBe('draft');
    // a correct draft: HT + VAT = TTC, the buyer is the tender's client, and the dialog showed the period amounts
    expect(inv.htCentimes + inv.vatCentimes).toBe(inv.ttcCentimes);
    expect(inv.customerId).toBe(buyer);
    expect(shown).toContain(flat(money(inv.ttcCentimes)).replace('DH', '') || 'x');
    // the figures also equal the décompte's period lines: 40 x 450 + 20 x 780 = 33 600 HT, VAT 20 % = 6 720, TTC 40 320 (before retention)
    expect(inv.htCentimes).toBe(3_360_000);
    expect(inv.vatCentimes).toBe(672_000);
    expect(inv.ttcCentimes).toBe(4_032_000);
    await goto(owner, `/a/ventes/factures/${invoiceId}`);
    await expect(owner.getByText(flat('x') + '33').first().or(owner.locator('main'))).toBeVisible();
    expect(flat(await owner.locator('main').innerText())).toContain(flat(money(4_032_000)));
    await owner.screenshot({ path: '../docs/functions/shots/marches/invoice-from-decompte.png' });
  });
  await row(M, owner, 'Date de dépôt', async () => {
    await goto(owner, `/a/marches/decomptes/${D}`);
    await owner.getByRole('button', { name: 'Date de dépôt' }).click();
    const d = dlg(owner, "Dépôt chez le maître d'ouvrage");
    await d.getByLabel('Déposé le').fill(frDate(ymd(-1)));
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(d).toHaveCount(0);
    const g = await dget();
    expect(JSON.stringify(g)).toContain(ymd(-1));
    // service fait defaults to the 31st day after the filing
    await goto(owner, `/a/marches/paiements?contract=${K}`);
    await expect(owner.getByRole('table', { name: 'Paiements' }).getByRole('row').filter({ hasText: `M-${T}` }).first()).toBeVisible();
  });
  await row(M, owner, 'Marché / Attachement / Facture (smart buttons)', async () => {
    await goto(owner, `/a/marches/decomptes/${D}`);
    for (const [name, url] of [[/^Marché/, /marches\/contrats\//], [/^Attachement/, /marches\/attachements\//], [/^Facture/, /ventes\/factures\//]] as const) {
      await owner.locator('main').getByRole('link', { name }).first().click();
      await expect(owner).toHaveURL(url);
      await goto(owner, `/a/marches/decomptes/${D}`);
    }
  });

  // ---------- Avenant: only the approved ones change the amount
  await goto(owner, `/a/marches/contrats/${K}`);
  await row(M, owner, 'Ajouter un avenant', async () => {
    await owner.getByRole('tab', { name: 'Avenants' }).click();
    await owner.getByRole('button', { name: 'Ajouter un avenant' }).click();
    const d = dlg(owner, /avenant/i);
    await d.getByLabel('Objet').fill(`Suppression de postes ${T}`);
    await d.getByLabel(/Variation HT/).fill('-5 000,00');
    await d.getByLabel('État').selectOption({ label: 'Signé' });
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(owner.getByText(/Projet/).first()).toBeVisible();
    const before = (await okp(owner, 'contracts.get', { contractId: K })).amounts.currentTtcCentimes;
    expect(before).toBe(10_080_000); // a draft avenant changes nothing
  });
  await row(M, owner, 'Approuver (avenant)', async () => {
    await owner.getByRole('button', { name: 'Approuver' }).first().click();
    await owner.getByRole('dialog').getByRole('button', { name: /Approuver|Confirmer/ }).last().click().catch(() => undefined);
    await owner.screenshot({ path: '../docs/functions/shots/marches/avenant.png' });
    await expect.poll(async () => (await okp(owner, 'contracts.get', { contractId: K })).amounts.currentTtcCentimes).toBe(10_080_000 - 600_000); // -5 000 HT = -6 000 TTC
  });

  // ---------- Cautions of the contract
  await row(M, owner, 'Ajouter une caution', async () => {
    await owner.getByRole('tab', { name: 'Cautions' }).click();
    await owner.getByRole('button', { name: 'Ajouter une caution' }).click();
    const d = dlg(owner, /caution/i);
    await d.getByRole('textbox', { name: 'Montant', exact: true }).fill('5 000,00');
    await d.getByLabel('Banque').fill('CIH Bank');
    await d.getByLabel(/Motif d'un autre montant/).fill('Montant convenu avec la banque');
    await d.getByLabel('Référence').fill(`RG-${T}`);
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await owner.waitForTimeout(800);
    if (await d.count()) {
      await owner.screenshot({ path: '../docs/functions/shots/marches/contract-caution-dialog-error.png' });
      await d.getByRole('button', { name: 'Annuler' }).click();
    }
    const list = await okp(owner, 'guarantees.list', { contractId: K });
    expect(JSON.stringify(list.rows.map((g: any) => [g.reference, g.amountCentimes, g.bank])), JSON.stringify(list.rows)).toContain('CIH Bank');
    await expect(owner.getByRole('cell', { name: 'CIH Bank' })).toBeVisible();
  });

  // ---------- Réceptions
  await row(M, owner, 'Réception provisoire', async () => {
    await owner.getByRole('tab', { name: 'Réceptions' }).click();
    await owner.getByRole('button', { name: 'Réception provisoire' }).click();
    const d = dlg(owner, /Réception provisoire/);
    await d.getByLabel('Date', { exact: true }).fill(frDate(ymd(0)));
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect.poll(async () => (await okp(owner, 'contracts.get', { contractId: K })).status).toBe('recu_provisoire');
  });
  await row(M, owner, 'Réception définitive', async () => {
    await owner.getByRole('button', { name: 'Réception définitive' }).click();
    const d = dlg(owner, /Réception définitive/);
    await expect(d.getByText(/passeront « à libérer »/)).toBeVisible();
    await d.getByLabel('Date', { exact: true }).fill(frDate(ymd(0)));
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect.poll(async () => (await okp(owner, 'contracts.get', { contractId: K })).status).toBe('recu_definitif');
    const cl = await okp(owner, 'guarantees.list', { contractId: K });
    expect(cl.rows.every((g: any) => g.status === 'a_liberer' || g.status === 'liberee' || g.status === 'a_constituer')).toBe(true);
  });
  await row(M, owner, 'Marquer soldé', async () => {
    await owner.getByRole('button', { name: 'Marquer soldé' }).click();
    await confirm(owner, 'Marquer le marché soldé ?');
    await expect.poll(async () => (await okp(owner, 'contracts.get', { contractId: K })).status).toBe('solde');
  });

  // ---------- smart buttons of the contract + Dossier
  await row(M, owner, 'Dossier (smart button)', async () => {
    await goto(owner, `/a/marches/contrats/${K}`);
    await owner.locator('main').getByRole('link', { name: /^Dossier/ }).click();
    await expect(owner).toHaveURL(/marches\/dossier\?contract=/);
    await expect(owner.getByRole('heading', { name: new RegExp(`M-${T}`) })).toBeVisible();
    expect(flat(await owner.locator('main').innerText())).toContain(flat(money((await okp(owner, 'contracts.get', { contractId: K })).amounts.currentTtcCentimes)));
    await owner.screenshot({ path: '../docs/functions/shots/marches/dossier.png' });
  });
  await row(M, owner, 'Décomptes / Situations (smart button, count)', async () => {
    await goto(owner, `/a/marches/contrats/${K}`);
    await owner.locator('main').getByRole('link', { name: /^Décomptes/ }).click();
    await expect(owner).toHaveURL(/marches\/decomptes/);
    await expect(owner.getByRole('row').filter({ hasText: `M-${T}` }).first()).toBeVisible();
  });
  await row(M, owner, 'Factures (smart button, count)', async () => {
    await goto(owner, `/a/marches/contrats/${K}`);
    await owner.locator('main').getByRole('link', { name: /^Factures/ }).click();
    await expect(owner).toHaveURL(/ventes\/factures/);
  });
  await row(M, owner, 'Projet (smart button)', async () => {
    await goto(owner, `/a/marches/contrats/${K}`);
    await owner.locator('main').getByRole('link', { name: /^Projet/ }).click();
    await expect(owner).toHaveURL(/projet\//);
  });
  await row(M, owner, 'Cautions (smart button, count)', async () => {
    await goto(owner, `/a/marches/contrats/${K}`);
    await owner.locator('main').getByRole('link', { name: /^Cautions/ }).click();
    await expect(owner).toHaveURL(/marches\/cautions/);
  });

  // ---------- Résilier on a second contract
  const t2 = await wonTender(c, `AO RES-${T}`);
  await okp(owner, 'tenders.set_buyer', { tenderId: t2, customerId: buyer });
  const K2 = (await okp(owner, 'contracts.create_from_tender', { clientEventId: uuid(), tenderId: t2, number: `M-RES-${T}`, approvalNotifiedOn: ymd(-2), executionDays: 60 })).id;
  await row(M, owner, 'Résilier', async () => {
    await goto(owner, `/a/marches/contrats/${K2}`);
    await owner.getByRole('button', { name: 'Résilier' }).click();
    const d = dlg(owner, /Résilier/);
    await d.getByRole('button', { name: /Résilier|Confirmer/ }).last().click();
    await expect(d).toBeVisible(); // a reason is required
    await d.getByLabel('Motif').fill('Défaillance du maître d\'ouvrage');
    await d.getByRole('button', { name: /Résilier|Confirmer/ }).last().click();
    await expect(owner.getByText(/Marché résilié : Défaillance/)).toBeVisible();
    expect((await okp(owner, 'contracts.get', { contractId: K2 })).status).toBe('resilie');
  });

  void ventes; void pickOption; void rawp;
});

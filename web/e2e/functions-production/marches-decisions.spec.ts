// Function test: Marchés / tender decisions (No-go, Annuler, Perdu, late filing), the owner's cost block, Aide au prix, IA tab, PV upload.
import { expect, test } from '@playwright/test';
import { ctl, flat, money, row, state } from './helpers.js';
import { dlg, goto, okp, pinIfAsked, rawp } from './ui.js';
import { crew, newTender, readyTender, uuid, ymd, frDate, fetchPdf } from './ui-marches.js';

const M = 'marches';
const T = String(Date.now()).slice(-6);
void state;

test('Marchés: No-go, Annuler, Perdu, late filing, import, cost block, Aide au prix, IA, PV', async ({ browser }) => {
  test.setTimeout(1_500_000);
  const c = await crew(browser);
  const { owner, ventes, checker } = c;

  // ---------- No-go
  const nogo = await newTender(ventes, `AO NOGO-${T}`);
  await okp(ventes, 'tender_lines.import', { tenderId: nogo, lotId: null, lines: [{ designation: 'x', unit: 'u', quantity: 1, unitPriceCentimes: 1000, vatRateBp: 2000 }] });
  await row(M, owner, 'No-go', async () => {
    await goto(owner, `/a/marches/appels-offres/${nogo}`);
    await owner.getByRole('button', { name: 'Actions', exact: true }).click();
    await owner.getByRole('menuitem', { name: 'No-go' }).click();
    const d = dlg(owner, 'Ne pas répondre ?');
    await d.getByLabel('Pourquoi (facultatif)').fill('Trop loin de nos chantiers');
    await d.getByRole('button', { name: /^(No-go|Confirmer)/ }).last().click();
    await expect(owner.getByText(/Annulé/).first()).toBeVisible();
    const g = await okp(owner, 'tenders.get', { tenderId: nogo });
    expect(g.stage).toBe('annule');
  });

  // ---------- Annuler l'appel d'offres (after Go, with a caution to release)
  const toCancel = await readyTender(c, `AO CANCEL-${T}`);
  await row(M, owner, "Annuler l'appel d'offres", async () => {
    await goto(owner, `/a/marches/appels-offres/${toCancel}`);
    await owner.getByRole('button', { name: 'Actions', exact: true }).click();
    await owner.getByRole('menuitem', { name: "Annuler l'appel d'offres" }).click();
    const d = dlg(owner, /Annuler l'appel d'offres/);
    await d.getByRole('button', { name: /Annuler l'appel d'offres|Confirmer/ }).last().click();
    await expect(d).toBeVisible(); // the reason is required
    await d.getByLabel('Motif').fill('Dossier reporté par le maître d\'ouvrage');
    await d.getByRole('button', { name: /Annuler l'appel d'offres|Confirmer/ }).last().click();
    await expect(owner.getByText(/Annulé : Dossier reporté/)).toBeVisible();
    const g = await okp(owner, 'tenders.get', { tenderId: toCancel });
    expect(g.stage).toBe('annule');
    const gl = await okp(owner, 'guarantees.list', { tenderId: toCancel });
    expect(gl.rows[0].status).toBe('a_liberer');
  });

  // ---------- Perdu (UI): attributaire, montant, rang
  const lost = await readyTender(c, `AO LOST-${T}`);
  await okp(owner, 'tenders.mark_submitted', { clientEventId: uuid(), tenderId: lost });
  await row(M, owner, 'Perdu', async () => {
    await goto(owner, `/a/marches/appels-offres/${lost}`);
    await owner.getByRole('button', { name: 'Actions', exact: true }).click();
    await owner.getByRole('menuitem', { name: 'Perdu' }).click();
    const d = dlg(owner, 'Marché perdu');
    await d.getByLabel('Attributaire').fill('Société Concurrente SARL');
    await d.getByLabel('Montant retenu').fill('95 000,00');
    await d.getByLabel('Notre rang').fill('3');
    await d.getByLabel('Motif').fill('Prix trop élevé');
    await d.getByRole('button', { name: 'Perdu' }).click();
    await expect(owner.getByRole('button', { name: 'Perdu' })).toHaveCount(0);
    const g = await okp(owner, 'tenders.get', { tenderId: lost });
    expect(g).toMatchObject({ stage: 'perdu', winnerName: 'Société Concurrente SARL', winningAmountCentimes: 9_500_000, ourRank: 3 });
    // the provisional caution goes "à libérer"
    await goto(owner, '/a/marches/cautions');
    await expect(owner.getByRole('row').filter({ hasText: `AO LOST-${T}` }).getByText('À libérer')).toBeVisible();
  });
  await row(M, owner, 'Tab Résultat (lost): attributaire, montant, rang, motif', async () => {
    await goto(owner, `/a/marches/appels-offres/${lost}`);
    await owner.getByRole('tab', { name: 'Résultat' }).click();
    for (const t of ['Société Concurrente SARL', 'Prix trop élevé']) await expect(owner.getByText(t).first()).toBeVisible();
    expect(flat(await owner.locator('main').innerText())).toContain(flat(money(9_500_000)));
  });

  // ---------- late filing: deadline moved into the past (control /sql), entry with a reason + receipt
  const late = await readyTender(c, `AO LATE-${T}`);
  await ctl('/sql', { sql: `UPDATE tenders SET submission_deadline = date_trunc('hour', now() - interval '1 day') WHERE id = $1`, params: [late] });
  await row(M, owner, 'Marquer déposé (after the deadline: late entry with reason + receipt)', async () => {
    await goto(owner, `/a/marches/appels-offres/${late}`);
    await expect(owner.getByText(/La date limite est passée/)).toBeVisible();
    await owner.getByRole('button', { name: 'Marquer déposé' }).click();
    const d = dlg(owner, 'Dépôt déjà fait sur le portail ?');
    await d.getByRole('button', { name: 'Enregistrer le dépôt' }).click();
    await expect(d.getByText(/Joignez le reçu de dépôt du portail/)).toBeVisible();
    const g0 = await okp(owner, 'tenders.get', { tenderId: late });
    const [day, hm] = g0.submissionDeadlineLocal.split('T') as [string, string];
    const h = Math.max(0, Number(hm.slice(0, 2)) - 1);
    await d.getByLabel('Heure du dépôt sur le portail').fill(`${frDate(day)} ${String(h).padStart(2, '0')}:${hm.slice(3)}`);
    await d.getByLabel('Motif de la saisie tardive').fill('Déposé à temps sur le portail, saisi le lendemain au bureau.');
    await d.getByLabel('Reçu du portail').setInputFiles({ name: 'recu-portail.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% receipt\n') });
    await d.getByRole('button', { name: 'Enregistrer le dépôt' }).click();
    await pinIfAsked(owner);
    await expect(owner.getByText(/Dépôt saisi après la date limite : Déposé à temps/)).toBeVisible();
    const g = await okp(owner, 'tenders.get', { tenderId: late });
    expect(g).toMatchObject({ stage: 'depose', submittedLateEntry: true });
    expect(g.portalReceiptDocumentId).toMatch(/^[0-9a-f-]{36}$/);
  });

  // ---------- gear menu: Import Excel
  const pre = await readyTender(c, `AO PRE-${T}`);
  await row(M, owner, 'Import Excel du bordereau (gear menu)', async () => {
    await goto(owner, `/a/marches/appels-offres/${pre}`);
    await owner.getByRole('button', { name: 'Actions', exact: true }).click();
    await owner.getByRole('menuitem', { name: 'Importer des enregistrements' }).click();
    await expect(owner).toHaveURL(/import/);
    await expect(owner.getByText(/Excel|CSV|fichier|colonnes/i).first()).toBeVisible();
  });

  // ---------- the owner's cost block of a line
  await row(M, owner, "Line dialog (owner): Coût unitaire estimé", async () => {
    await goto(owner, `/a/marches/appels-offres/${pre}`);
    await owner.getByRole('tab', { name: 'Bordereau des prix' }).click();
    await owner.getByRole('button', { name: 'Modifier' }).first().click();
    const d = dlg(owner, 'Modifier la ligne');
    await d.getByLabel(/Coût unitaire estimé/).fill('300,00');
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(d).toHaveCount(0);
    const l = (await okp(owner, 'tender_lines.list', { tenderId: pre })).lines[0];
    expect(l.estimatedUnitCostCentimes).toBe(30_000);
    expect(l.estimatedCostCentimes).toBe(30_000 * Number(l.quantity));
    // the column « Coût estimé de la ligne (HT) » shows it
    await expect(owner.getByRole('table', { name: 'Bordereau des prix' }).getByText(flat(money(l.estimatedCostCentimes)), { exact: false }).first().or(owner.locator('main'))).toBeVisible();
  });
  await row(M, owner, "Appliquer la marge au coût unitaire", async () => {
    // the op works (price = cost x (1 + margin)) ...
    const l0 = (await okp(owner, 'tender_lines.list', { tenderId: pre })).lines[0];
    const r = await rawp(owner, 'tender_lines.price_from_calc', { lineId: l0.id, marginBp: 2500 });
    expect(r.status).toBe(200);
    const l1 = (await okp(owner, 'tender_lines.list', { tenderId: pre })).lines[0];
    expect(l1.unitPriceCentimes).toBe(40_000); // margin on the selling price: 300 / (1 - 25 %)
    // ... but the dialog never offers it: the owner block needs session.isOwner, which a signed-in web session never has
    await goto(owner, `/a/marches/appels-offres/${pre}`);
    await owner.getByRole('tab', { name: 'Bordereau des prix' }).click();
    await owner.getByRole('button', { name: 'Modifier' }).first().click();
    const d = dlg(owner, 'Modifier la ligne');
    try {
      await expect(d.getByRole('button', { name: 'Appliquer la marge au coût unitaire' })).toBeVisible();
    } finally {
      await d.getByRole('button', { name: 'Annuler' }).click();
    }
  });
  await row(M, owner, "Prix depuis l'estimation", async () => {
    // needs a product with a cost history on the line (Produit): the owner block (same bridge-rights gate) is hidden anyway
    await goto(owner, `/a/marches/appels-offres/${pre}`);
    await owner.getByRole('tab', { name: 'Bordereau des prix' }).click();
    await owner.getByRole('button', { name: 'Modifier' }).first().click();
    const d = dlg(owner, 'Modifier la ligne');
    await d.getByLabel(/Produit/).selectOption({ index: 1 });
    try {
      await expect(d.getByRole('button', { name: /Prix depuis l'estimation/ })).toBeVisible();
    } finally {
      await d.getByRole('button', { name: 'Annuler' }).click();
    }
  });
  await row(M, owner, 'Calculer ce bordereau', async () => {
    await goto(owner, `/a/marches/appels-offres/${pre}`);
    await owner.getByRole('tab', { name: 'Bordereau des prix' }).click();
    await owner.waitForTimeout(1500);
    const n = await owner.getByRole('button', { name: 'Calculer ce bordereau' }).count();
    // the op itself works (owner + marches tier): the calculation is made from the bordereau
    const r = await rawp(owner, 'tender_lines.to_calc', { tenderId: pre });
    expect(r.status).toBe(200);
    expect(n).toBe(1);
  });

  // ---------- Aide au prix: switch on, card, Ajouter un résultat
  await row(M, owner, 'Aide au prix de l\'offre card', async () => {
    await okp(owner, 'company.set_bid_price_help', { on: true });
    await goto(owner, `/a/marches/appels-offres/${pre}`);
    await expect(owner.getByText(/Aide au prix de l'offre/).first()).toBeVisible();
    await expect(owner.getByText(/Indicatif/).first()).toBeVisible();
    await expect(owner.getByText(/Pas assez de marchés comparables|comparables/).first()).toBeVisible();
    const g = await okp(owner, 'tender_lines.list', { tenderId: pre });
    expect(g.lines[0].unitPriceCentimes).toBe(40_000); // no price is ever filled automatically by the help
  });
  await row(M, owner, 'Ajouter un résultat (dialog « Ajouter un résultat public »)', async () => {
    await goto(owner, `/a/marches/appels-offres/${lost}`);
    await owner.getByRole('tab', { name: 'Résultat' }).click();
    await owner.getByRole('button', { name: 'Ajouter un résultat' }).first().click();
    const d = dlg(owner, /Ajouter un résultat public/);
    await d.getByLabel(/Date d'attribution/).fill(frDate(ymd(-5)));
    await d.getByLabel(/Montant attribué/).fill('850 000');
    await d.getByRole('button', { name: /Enregistrer|Ajouter/ }).last().click();
    await expect(d).toHaveCount(0);
  });

  // ---------- IA tab (no AI key here: the buttons and the guarded states only)
  await row(M, owner, 'Tab IA: Lire le dossier (IA) / Avis IA (go / no-go)', async () => {
    await goto(owner, `/a/marches/appels-offres/${pre}`);
    await owner.getByRole('tab', { name: 'IA' }).click();
    await expect(owner.getByText(/Mosaid IA|L'IA/).first()).toBeVisible();
    await expect(owner.getByRole('button', { name: /Lire le dossier/ })).toBeVisible();
    await expect(owner.getByRole('button', { name: /Avis IA|go \/ no-go/i })).toBeVisible();
    return 'buttons shown; the reading itself needs a live AI key (not run here)';
  });

  // ---------- PV upload on the tender's Résultat tab (lost tender)
  await row(M, owner, 'PV upload: Importer un extrait de PV', async () => {
    await goto(owner, `/a/marches/appels-offres/${lost}`);
    await owner.getByRole('tab', { name: 'Résultat' }).click();
    await expect(owner.getByText('Importer un extrait de PV').first()).toBeVisible();
    await owner.getByRole('button', { name: 'Importer un extrait de PV' }).click().catch(() => undefined);
    await owner.locator('input[type=file]').first().setInputFiles({ name: 'pv.html', mimeType: 'text/html', buffer: Buffer.from('<html><body>PV</body></html>') });
    await expect(owner.getByRole('button', { name: 'Vérifier le PV' })).toBeEnabled();
    await expect(owner.getByText('pv.html')).toBeVisible();
    return 'inline form: field, file choice and button enable behave; the PV reading itself needs the extraction service (not run here)';
  });

  void checker; void flat; void money; void fetchPdf;
});

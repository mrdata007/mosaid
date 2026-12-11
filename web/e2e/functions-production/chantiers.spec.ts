// Function test: Chantiers (docs/functions/chantiers.md). Real API, realistic volume.
import { expect, test } from '@playwright/test';
import { PIN, row, signIn, stalePin, state } from './helpers.js';
import { dlg, goto, okp, pickOption, pinIfAsked, searchBox } from './ui.js';

const M = 'chantiers';
const S = () => state().seeded;
const T = String(Date.now()).slice(-6);

test('Chantiers: list, new dialog, record, tabs, field page, requests', async ({ browser }) => {
  test.setTimeout(1_200_000);
  const p = await signIn(browser, 'owner');
  const site = S().chantiers[1]; // « Immeuble Agadir R+3 », mode suivi
  const direct = S().chantiers[0];

  // ===== list
  await goto(p, '/a/chantiers/chantiers');
  await p.screenshot({ path: '../docs/functions/shots/chantiers/list.png' });
  await row(M, p, 'Views: kanban + list', async () => {
    await expect(p.getByText(site.name).first()).toBeVisible();
    await p.getByRole('button', { name: 'Liste' }).click();
    for (const c of ['Chantier', 'Ville', 'Statut']) await expect(p.getByRole('columnheader', { name: new RegExp(c) }).first()).toBeVisible();
  });
  await row(M, p, 'Filters: En cours / Archivés / Mes chantiers', async () => {
    await goto(p, '/a/chantiers/chantiers');
    await pickOption(p, 'En cours'); // untick the default
    await pickOption(p, 'Archivés');
    await expect(p.getByText(site.name)).toHaveCount(0);
    await expect(p.getByText(/Aucun chantier|Aucun enregistrement|Aucun/).first()).toBeVisible();
  });
  await row(M, p, 'Search', async () => {
    await goto(p, '/a/chantiers/chantiers');
    await searchBox(p).fill('Tiznit');
    await p.keyboard.press('Enter');
    await expect(p.getByText('Villa Tiznit').first()).toBeVisible();
    await expect(p.getByText(site.name)).toHaveCount(0);
  });

  // ===== Nouveau dialog
  let newId = '';
  await goto(p, '/a/chantiers/chantiers');
  await row(M, p, 'Nouveau → dialog « Nouveau chantier » (Créer le chantier)', async () => {
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first().click();
    const d = dlg(p, 'Nouveau chantier');
    await expect(d).toBeVisible();
    await p.screenshot({ path: '../docs/functions/shots/chantiers/new-dialog.png' });
    // neither a project nor a name: refused
    await d.getByRole('button', { name: 'Créer le chantier' }).click();
    await expect(d.getByText(/Choisissez un projet ou saisissez un nom/)).toBeVisible();
    await d.getByLabel('Nom du chantier').fill(`Villa Test ${T}`);
    await d.getByLabel('Ville').fill('Bouskoura');
    await d.getByLabel('Adresse').fill('12 rue des Orangers');
    await d.getByRole('button', { name: 'Créer le chantier' }).click();
    await expect(p.getByText(/Fait — et ensuite/)).toBeVisible();
    await p.screenshot({ path: '../docs/functions/shots/chantiers/new-result.png' });
    const list = await okp(p, 'chantiers.list', {});
    const mine = list.rows.find((r: any) => r.name === `Villa Test ${T}`);
    expect(mine).toBeTruthy();
    newId = mine.projectId;
    const g = await okp(p, 'chantiers.get', { projectId: newId });
    expect(g.lots.map((l: any) => l.name)).toEqual(['Terrassement', 'Gros œuvre', 'Étanchéité', 'Menuiserie', 'Électricité', 'Plomberie', 'Revêtements', 'Peinture', 'VRD']);
    expect(g.siteLocationId).toBeTruthy();
    expect(g.city).toBe('Bouskoura');
  });
  for (const [name, url] of [[/Fixer le budget/, /a\/projet\/projets\//], [/Ajouter l'équipe/, /chantiers\/chantiers\//], [/Démarrer le pointage/, /pointage/]] as [RegExp, RegExp][]) {
    await row(M, p, `Fait — et ensuite: ${name.source}`, async () => {
      await goto(p, '/a/chantiers/chantiers?new=1');
      const d = dlg(p, 'Nouveau chantier');
      await d.getByLabel('Nom du chantier').fill(`Chantier ${name.source.slice(0, 6)} ${T}`);
      await d.getByRole('button', { name: 'Créer le chantier' }).click();
      await expect(p.getByRole('button', { name })).toBeVisible();
      await p.getByRole('button', { name }).click();
      await expect(p).toHaveURL(url);
    });
  }
  await row(M, p, 'Ouvrir le chantier', async () => {
    await goto(p, '/a/chantiers/chantiers?new=1');
    const d = dlg(p, 'Nouveau chantier');
    await d.getByLabel('Nom du chantier').fill(`Chantier ouvrir ${T}`);
    await d.getByRole('button', { name: 'Créer le chantier' }).click();
    await p.getByRole('button', { name: 'Ouvrir le chantier' }).click();
    await expect(p).toHaveURL(/chantiers\/chantiers\/[0-9a-f-]{36}/);
    await expect(p.getByText(`Chantier ouvrir ${T}`).first()).toBeVisible();
  });
  await row(M, p, 'Annuler (dialog Nouveau chantier)', async () => {
    await goto(p, '/a/chantiers/chantiers?new=1');
    const d = dlg(p, 'Nouveau chantier');
    await d.getByRole('button', { name: 'Annuler' }).click();
    await expect(d).toHaveCount(0);
  });
  await row(M, p, 'Nouveau chantier from an existing project (Projet select)', async () => {
    await goto(p, '/a/chantiers/chantiers?new=1');
    const d = dlg(p, 'Nouveau chantier');
    await d.getByLabel('Projet').click();
    const opts = await d.getByRole('option').allInnerTexts();
    expect(opts.length).toBeGreaterThan(1);
    expect(opts.join('|')).toContain('Nouveau projet');
    await d.getByRole('button', { name: 'Annuler' }).click();
  });

  // ===== record
  await goto(p, `/a/chantiers/chantiers/${site.id}`);
  await p.screenshot({ path: '../docs/functions/shots/chantiers/record.png' });
  await row(M, p, 'Projet (smart button)', async () => {
    await p.locator('main').getByRole('button', { name: /^Projet/ }).or(p.locator('main').getByRole('link', { name: /^Projet/ })).first().click();
    await expect(p).toHaveURL(new RegExp(`projet/projets/${site.id}`));
  });
  await goto(p, `/a/chantiers/chantiers/${site.id}`);
  await row(M, p, 'Demandes (smart button, count of open requests)', async () => {
    const g = await okp(p, 'chantiers.get', { projectId: site.id });
    expect(g.openRequests).toBeGreaterThanOrEqual(3);
    await expect(p.locator('main').getByText(String(g.openRequests)).first()).toBeVisible();
    await expect(p.locator('main').getByText(/Demandes/).first()).toBeVisible();
  });
  await row(M, p, 'Équipe (smart button, member count)', async () => {
    await expect(p.locator('main').getByText(/Équipe/).first()).toBeVisible();
  });
  await row(M, p, 'Archiver (gear menu)', async () => {
    await goto(p, `/a/chantiers/chantiers/${newId}`);
    await p.locator('main').getByRole('button', { name: /Actions|Plus|Engrenage/ }).first().click();
    await p.getByRole('menuitem', { name: 'Archiver' }).click();
    await expect(p.getByText(/Archiver ce chantier/)).toBeVisible();
    await p.getByRole('dialog').getByRole('button', { name: /Archiver|Confirmer/ }).last().click();
    await expect(p.getByText(/Chantier archivé/)).toBeVisible();
    expect((await okp(p, 'chantiers.get', { projectId: newId })).archived).toBe(true);
  });
  await row(M, p, 'Désarchiver (gear menu)', async () => {
    await p.locator('main').getByRole('button', { name: /Actions|Plus|Engrenage/ }).first().click();
    await p.getByRole('menuitem', { name: 'Désarchiver' }).click();
    await p.waitForTimeout(800);
    expect((await okp(p, 'chantiers.get', { projectId: newId })).archived).toBe(false);
  });
  await row(M, p, "Import of the site stores' opening stock (gear menu)", async () => {
    await p.reload();
    await p.locator('main').getByRole('button', { name: /Actions|Plus|Engrenage/ }).first().click();
    await expect(p.getByRole('menuitem', { name: /stock d'ouverture|Importer/ }).first()).toBeVisible();
  });

  // ===== tabs
  await goto(p, `/a/chantiers/chantiers/${site.id}`);
  await row(M, p, 'Tab Lots: Avancement (dialog) + Ajouter un lot', async () => {
    await p.getByRole('tab', { name: 'Lots' }).click();
    const lots = (await okp(p, 'project_lots.list', { projectId: site.id })) as any[];
    expect(lots.length).toBeGreaterThanOrEqual(9);
    await p.getByRole('row', { name: /Gros œuvre/ }).getByRole('button', { name: 'Avancement' }).click();
    const d = dlg(p, /Avancement du lot/);
    await d.getByLabel('Avancement (%)').fill('45');
    await d.getByRole('button', { name: /Enregistrer|Valider/ }).click();
    await p.waitForTimeout(800);
    const after = ((await okp(p, 'project_lots.list', { projectId: site.id })) as any[]).find((l) => l.name === 'Gros œuvre');
    expect(after.progressBp).toBe(4500);
    await p.getByRole('button', { name: 'Ajouter un lot' }).click();
    const n = dlg(p, 'Nouveau lot');
    await n.getByLabel('Lot').fill(`Charpente ${T}`);
    await n.getByLabel('Montant prévu').fill('250000,50');
    await n.getByRole('button', { name: /Enregistrer|Ajouter|Créer/ }).click();
    await expect(p.getByText(`Charpente ${T}`)).toBeVisible();
    const lot = ((await okp(p, 'project_lots.list', { projectId: site.id })) as any[]).find((l) => l.name === `Charpente ${T}`);
    expect(lot.plannedAmountCentimes).toBe(25000050);
  });
  await row(M, p, 'Tab Équipe: Ajouter / Retirer / Enregistrer l\'équipe', async () => {
    await p.getByRole('tab', { name: 'Équipe' }).click();
    await expect(p.getByText(/Seuls les membres de l'équipe voient ce chantier/)).toBeVisible();
    await p.screenshot({ path: '../docs/functions/shots/chantiers/tab-team.png' });
    await p.getByLabel('Personne', { exact: true }).selectOption({ label: 'Hicham Tazi' });
    await p.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await p.getByRole('button', { name: "Enregistrer l'équipe" }).click();
    await p.waitForTimeout(800);
    let g = await okp(p, 'chantiers.get', { projectId: site.id });
    expect(g.members.some((m: any) => m.userId === state().userIds.achats)).toBe(true);
    await p.getByRole('button', { name: 'Retirer Hicham Tazi' }).click();
    await p.getByRole('button', { name: "Enregistrer l'équipe" }).click();
    await p.waitForTimeout(800);
    g = await okp(p, 'chantiers.get', { projectId: site.id });
    expect(g.members.some((m: any) => m.userId === state().userIds.achats)).toBe(false);
  });
  await row(M, p, 'Tab Intervenants', async () => {
    await p.getByRole('tab', { name: 'Intervenants' }).click();
    await expect(p.getByText(/Architecte/)).toBeVisible();
    await expect(p.getByRole('textbox').first()).toBeVisible();
  });

  // ===== Avancement financier: a validated timesheet is a cost to assign to a lot
  await row(M, p, 'Tab Avancement financier: Affecter un lot', async () => {
    const emp = S().employees[1];
    const line = await okp(p, 'timesheets.log', { clientEventId: crypto.randomUUID(), employeeId: emp.id, projectId: site.id, workDate: '2026-12-09', minutes: 120, note: 'Pose chantier' });
    await okp(p, 'timesheets.validate', { lineIds: [line.id] });
    await goto(p, `/a/chantiers/chantiers/${site.id}`);
    await p.getByRole('tab', { name: 'Avancement financier' }).click();
    await expect(p.getByText('Coût total du chantier')).toBeVisible();
    await expect(p.getByText('Non affecté').first()).toBeVisible();
    await expect(p.getByText('Feuille de temps validée').first()).toBeVisible();
    const costsBefore = await okp(p, 'chantiers.costs_by_lot', { projectId: site.id });
    const goOf = (c: any) => c.lots.find((l: any) => l.name === 'Gros œuvre').actualCentimes as number;
    await p.evaluate(() => {
      for (const b of Array.from(document.querySelectorAll('button')))
        if ((b.textContent ?? '').trim() === 'Affecter un lot' && /Feuille de temps validée/.test(b.parentElement?.textContent ?? '') && /Non affecté/.test(b.parentElement?.textContent ?? '')) {
          b.setAttribute('data-ft', 'x');
          break;
        }
    });
    await p.locator('button[data-ft=x]').click();
    const d = p.getByRole('dialog');
    await d.getByRole('combobox').first().selectOption({ label: 'Gros œuvre' }).catch(async () => { await d.getByLabel(/Lot/).first().selectOption({ label: 'Gros œuvre' }); });
    await d.getByRole('button', { name: /Affecter|Enregistrer|Valider/ }).last().click();
    await p.waitForTimeout(900);
    const costs = await okp(p, 'chantiers.costs_by_lot', { projectId: site.id });
    expect(goOf(costs) - goOf(costsBefore)).toBe(12000); // 2 h x 60 DH = 120,00 DH moved onto the lot
    await p.getByRole('tab', { name: 'Avancement financier' }).click();
  });

  // ===== Demandes: request, transfer, order, refuse
  await goto(p, `/a/chantiers/chantiers/${site.id}`);
  await row(M, p, 'Tab Demandes: table + Demander du matériel', async () => {
    await p.getByRole('tab', { name: 'Demandes' }).click();
    await expect(p.getByRole('row').filter({ hasText: 'Demandée' }).first()).toBeVisible();
    await p.getByRole('button', { name: 'Demander du matériel' }).or(p.getByRole('link', { name: 'Demander du matériel' })).first().click();
    await expect(p).toHaveURL(new RegExp(`chantiers/demande\\?p=${site.id}`));
  });
  let reqId = '';
  await row(M, p, 'Nouvelle demande: Envoyer (lines, quantity, photo-less, Autre article, Enlever)', async () => {
    await p.screenshot({ path: '../docs/functions/shots/chantiers/new-request.png' });
    // empty submit is refused
    await p.getByRole('button', { name: 'Envoyer' }).click();
    await expect(p.getByText(/Écrivez ce qu'il faut/)).toBeVisible();
    await p.getByLabel('Quoi ?').first().fill(`ciment 50 kg ${T}`);
    await p.getByRole('button', { name: 'Plus' }).first().click();
    await p.getByRole('button', { name: 'Autre article' }).click();
    await p.getByLabel('Quoi ?').nth(1).fill('à enlever');
    await p.getByRole('button', { name: 'Enlever' }).nth(1).click();
    await p.getByRole('button', { name: 'Autre article' }).click();
    await p.getByLabel('Quoi ?').nth(1).fill(`sable ${T}`);
    await p.getByLabel('Note').fill('Livraison avant 8h');
    await p.getByRole('button', { name: 'Envoyer' }).click();
    await expect(p.getByText(/Demande envoyée/)).toBeVisible();
    await expect(p).toHaveURL(/chantiers\/demandes\//);
    reqId = new URL(p.url()).pathname.split('/').pop()!;
    const g = await okp(p, 'site_requests.get', { requestId: reqId });
    expect(g.lines.length).toBe(2);
    expect(g.note).toBe('Livraison avant 8h');
    expect(g.status).toBe('demande');
  });

  // fresh requests for the record buttons (a rerun starts from the same state)
  const fresh = async (note: string) =>
    (await okp(p, 'site_requests.draft', { clientEventId: crypto.randomUUID(), projectId: site.id, neededOn: '2026-12-20', note, lines: [{ itemId: S().items[0].id, text: '', qty: 4, unitId: S().units.m2, photoPath: null }, { itemId: null, text: 'vis spéciales', qty: 10, unitId: null, photoPath: null }] })).id as string;
  const reqCommander = await fresh(`Commander ${T}`);
  const reqRefuser = await fresh(`Refuser ${T}`);
  const reqTransfer = await fresh(`Transférer ${T}`);
  // record: Commander
  await row(M, p, 'Commander (primary)', async () => {
    await goto(p, `/a/chantiers/demandes/${reqCommander}`);
    await p.screenshot({ path: '../docs/functions/shots/chantiers/request-record.png' });
    await p.getByRole('button', { name: 'Commander' }).click();
    const d = dlg(p, 'Commander au fournisseur');
    await d.getByLabel('Fournisseur').selectOption({ index: 1 }).catch(async () => { await d.getByLabel('Fournisseur').click(); await d.getByRole('option').first().click(); });
    const n = await d.getByLabel('Prix unitaire').count();
    for (let i = 0; i < n; i++) await d.getByLabel('Prix unitaire').nth(i).fill('50,00');
    // the free-text line needs a catalogue article and a unit
    const arts = d.getByLabel('Article');
    for (let i = 0; i < (await arts.count()); i++) if (!(await arts.nth(i).inputValue())) await arts.nth(i).selectOption({ index: 5 });
    const unts = d.getByLabel('Unité');
    for (let i = 0; i < (await unts.count()); i++) if (!(await unts.nth(i).inputValue())) await unts.nth(i).selectOption({ index: 1 });
    await d.getByRole('button', { name: 'Créer la demande de prix' }).click();
    await p.waitForLoadState('networkidle');
    const g = await okp(p, 'site_requests.get', { requestId: reqCommander });
    expect(g.status).toBe('commande');
    expect(g.purchaseOrderId).toBeTruthy();
    await expect(p).toHaveURL(/achats\/bons\//); // opens the new draft purchase order
    await expect(p.getByText('Demande de prix').first()).toBeVisible();
  });
  await row(M, p, 'Refuser', async () => {
    await goto(p, `/a/chantiers/demandes/${reqRefuser}`);
    await p.getByRole('button', { name: 'Refuser' }).click();
    const d = dlg(p, 'Refuser la demande');
    await d.getByRole('button', { name: /Refuser/ }).last().click();
    await expect(d).toBeVisible(); // reason required
    await d.getByLabel('Pourquoi ?').fill('Déjà livré hier');
    await d.getByRole('button', { name: /Refuser/ }).last().click();
    await expect(p.getByText(/Refusée : Déjà livré hier/)).toBeVisible();
    expect((await okp(p, 'site_requests.get', { requestId: reqRefuser })).status).toBe('refuse');
  });
  await row(M, p, 'Transférer (primary, PIN)', async () => {
    await goto(p, `/a/chantiers/demandes/${reqTransfer}`);
    await p.getByRole('button', { name: 'Transférer' }).click();
    const d = dlg(p, /Transférer de l'entrepôt au chantier/);
    await expect(d).toBeVisible();
    await p.screenshot({ path: '../docs/functions/shots/chantiers/transfer-dialog.png' });
    // an incomplete line: the message is the transfer's own (no price, no supplier: those belong to « Commander »)
    await d.getByRole('button', { name: 'Transférer' }).click();
    const alert = d.getByRole('alert');
    await expect(alert).toBeVisible();
    expect(await alert.innerText()).not.toMatch(/prix|fournisseur/);
    const arts = d.getByLabel('Article');
    for (let i = 0; i < (await arts.count()); i++) if (!(await arts.nth(i).inputValue())) await arts.nth(i).selectOption({ index: 4 });
    const qty = d.getByLabel(/Quantité/);
    const n = await qty.count();
    for (let i = 0; i < n; i++) await qty.nth(i).fill('3');
    await d.getByRole('button', { name: 'Transférer' }).click();
    await pinIfAsked(p);
    await p.waitForLoadState('networkidle');
    const g = await okp(p, 'site_requests.get', { requestId: reqTransfer });
    expect(g.status).toBe('transfere');
  });
  await row(M, p, 'Chantier (smart button) on a request', async () => {
    await p.locator('main').getByRole('link', { name: /^Chantier/ }).first().click();
    await expect(p).toHaveURL(/chantiers\/chantiers\//);
  });

  // ===== Stock du chantier (site store): Utilisé / Compter (PIN) and the direct-mode « Annuler la réception »
  await row(M, p, 'Tab Stock du chantier: Utilisé (PIN) / Compter', async () => {
    await goto(p, `/a/chantiers/chantiers/${site.id}`);
    await p.getByRole('tab', { name: 'Stock du chantier' }).click();
    await expect(p.getByText(/Planche chêne massif 27 mm/).first()).toBeVisible();
    await p.screenshot({ path: '../docs/functions/shots/chantiers/tab-stock.png' });
    const before = await okp(p, 'stock.on_hand', { filters: ['site'] });
    void before;
    await stalePin('owner');
    const projBefore = await okp(p, 'projects.sheet', { projectId: site.id });
    await p.getByRole('row', { name: /Planche chêne massif 27 mm/ }).getByRole('button', { name: 'Utilisé' }).first().click();
    const d = dlg(p, /Utilisé : Planche chêne massif 27 mm/);
    await d.getByLabel('Quantité utilisée').fill('1');
    await d.getByRole('button', { name: 'Utilisé', exact: true }).click();
    // 1320 (PIN reduction): daily stock work no longer asks the PIN below the fixed amounts
    expect(await pinIfAsked(p, PIN, 1500)).toBe(false);
    await p.waitForLoadState('networkidle');
    await p.waitForTimeout(800);
    const projAfter = await okp(p, 'projects.sheet', { projectId: site.id });
    expect(projAfter.actual.materialsCentimes).toBeGreaterThan(projBefore.actual.materialsCentimes);
    await p.getByRole('row', { name: /Planche chêne massif 27 mm/ }).getByRole('button', { name: 'Compter' }).first().click();
    const c = dlg(p, /Compter : Planche chêne massif 27 mm/);
    await c.getByLabel('Quantité comptée').fill('50');
    await c.getByRole('button', { name: 'Compter', exact: true }).click();
    const asked = await pinIfAsked(p); // gap far above 5 000 DH and the window lapsed: PIN asked
    await p.waitForLoadState('networkidle');
    await p.waitForTimeout(800);
    await expect(p.getByRole('row', { name: /Planche chêne massif 27 mm/ }).getByText(/50/).first()).toBeVisible();
    return asked ? 'Utilisé: PIN not asked below the amount threshold (the map says PIN asked: stale since 1320). Compter asked it above 5 000 DH' : 'Utilisé and Compter did not ask the PIN (the map says PIN asked: stale since 1320)';
  });
  await row(M, p, 'Tab Stock du chantier: Reçu et utilisé / Annuler la réception (direct mode)', async () => {
    const store = (await okp(p, 'chantiers.get', { projectId: direct.id })).siteLocationId;
    const rid = (await okp(p, 'receipts.draft', { clientEventId: crypto.randomUUID(), supplierId: S().suppliers[1], lines: [{ itemId: S().items[3].id, qty: 10 }] })).id;
    await okp(p, 'receipts.update', { clientEventId: crypto.randomUUID(), receiptId: rid, header: { locationId: store }, lines: [{ itemId: S().items[3].id, unitId: S().units.box, qty: 10, lineTotalCentimes: 45000, vatCentimes: 0 }] });
    await okp(p, 'receipts.post', { clientEventId: crypto.randomUUID(), receiptId: rid });
    await goto(p, `/a/chantiers/chantiers/${direct.id}`);
    await p.getByRole('tab', { name: 'Stock du chantier' }).click();
    await expect(p.getByText('Reçu et utilisé')).toBeVisible();
    await p.screenshot({ path: '../docs/functions/shots/chantiers/tab-direct-received.png' });
    const m0 = (await okp(p, 'projects.sheet', { projectId: direct.id })).actual.materialsCentimes;
    expect(m0).toBeGreaterThanOrEqual(45000);
    await stalePin('owner');
    await p.getByRole('button', { name: 'Annuler la réception' }).first().click();
    const d = p.getByRole('dialog');
    await d.getByRole('button', { name: /Annuler la réception|Confirmer|Valider/ }).last().click();
    await expect(d).toBeVisible(); // a reason is required
    await d.getByLabel(/Motif|Pourquoi/).fill('Livraison refusée, mauvaise référence');
    await d.getByRole('button', { name: /Annuler la réception|Confirmer|Valider/ }).last().click();
    const askedCancel = await pinIfAsked(p);
    await p.waitForLoadState('networkidle');
    await p.waitForTimeout(800);
    const m1 = (await okp(p, 'projects.sheet', { projectId: direct.id })).actual.materialsCentimes;
    expect(m1).toBe(m0 - 45000);
    if (!askedCancel) return 'the cancel went through without a PIN dialog although the PIN window had lapsed (the map says PIN, stepUp op)';
  });
  await row(M, p, 'Tab Intervenants: edit + save', async () => {
    await goto(p, `/a/chantiers/chantiers/${site.id}`);
    await p.getByRole('tab', { name: 'Intervenants' }).click();
    await p.getByRole('textbox', { name: /Architecte/ }).fill(`Cabinet Nour ${T}`);
    await p.getByRole('button', { name: /Enregistrer/ }).first().click().catch(() => p.keyboard.press('Control+s'));
    await p.waitForTimeout(900);
    expect((await okp(p, 'chantiers.get', { projectId: site.id })).architect).toBe(`Cabinet Nour ${T}`);
  });

  // ===== Sur le chantier (phone page)
  await row(M, p, 'Sur le chantier: picker / Demander / Demandes / Stock', async () => {
    await goto(p, `/a/chantiers/terrain?p=${site.id}`);
    for (const b of ['Demander', 'Demandes', 'Stock']) await expect(p.getByRole('button', { name: b })).toBeVisible();
    await p.getByRole('button', { name: 'Demandes' }).click();
    await expect(p.getByText(/Demandée|Refusée|Commandée/).first()).toBeVisible();
    await p.getByRole('button', { name: 'Stock' }).click();
    await p.screenshot({ path: '../docs/functions/shots/chantiers/terrain-stock.png' });
    await p.getByRole('button', { name: 'Demander' }).click();
    await expect(p).toHaveURL(new RegExp(`chantiers/demande\\?p=${site.id}`));
  });
  await row(M, p, 'Sur le chantier: Chantier introuvable', async () => {
    await goto(p, `/a/chantiers/terrain?p=00000000-0000-4000-8000-000000000000`);
    await expect(p.getByText(/Ce chantier n'existe pas ou vous n'êtes pas dans son équipe/)).toBeVisible();
  });

  // ===== Demandes list
  await row(M, p, 'Demandes list: filters, group, search, Nouveau', async () => {
    await goto(p, '/a/chantiers/demandes');
    await expect(p.getByRole('row').filter({ hasText: 'Immeuble Agadir' }).first()).toBeVisible();
    await pickOption(p, 'Refusée');
    await expect(p.getByRole('row').filter({ hasText: 'Refusée' }).first()).toBeVisible();
    await goto(p, '/a/chantiers/demandes');
    await p.getByRole('link', { name: 'Nouveau' }).or(p.getByRole('button', { name: 'Nouveau' })).first().click();
    await expect(p).toHaveURL(/chantiers\/demande/);
  });
  await p.close();
});

test('Chantiers: the site chief (phone) sees his sites, no price, can ask for material', async ({ browser }) => {
  test.setTimeout(300_000);
  const p = await signIn(browser, 'chef_chantier', { viewport: { width: 390, height: 844 }, mobile: true });
  await goto(p, '/a/chantiers/terrain');
  await row(M, p, 'Sur le chantier: picker of my sites (chef)', async () => {
    await expect(p.getByText(/Mes chantiers|Choisissez le chantier/).first()).toBeVisible();
    await expect(p.getByText(S().chantiers[1].name).first()).toBeVisible();
    await p.screenshot({ path: '../docs/functions/shots/chantiers/terrain-phone-picker.png' });
  });
  await row(M, p, 'Sur le chantier: Demander (chef, phone)', async () => {
    await p.getByText(S().chantiers[1].name).first().click();
    await expect(p.getByRole('button', { name: 'Demander' })).toBeVisible();
    await p.getByRole('button', { name: 'Demander' }).click();
    await p.getByLabel('Quoi ?').first().fill(`gravier ${T}`);
    await p.getByRole('button', { name: 'Envoyer' }).click();
    await expect(p.getByText(/Demande envoyée/)).toBeVisible();
    await p.screenshot({ path: '../docs/functions/shots/chantiers/terrain-phone-sent.png' });
  });
  await row(M, p, 'Chef: no price (lots amount hidden)', async () => {
    await goto(p, `/a/chantiers/chantiers/${S().chantiers[1].id}`);
    await p.getByRole('tab', { name: 'Lots' }).click();
    await expect(p.getByText(/250\s?000,50/)).toHaveCount(0);
    await expect(p.getByRole('tab', { name: 'Avancement financier' })).toHaveCount(0);
  });
  await p.close();
});

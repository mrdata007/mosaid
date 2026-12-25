// W10a Marchés publics in the built app (every op answered by the invented Marchés server; the Checker's approvals
// and the caution's bank paper are played by the server, as W10b's check view and caution form are not built yet):
// create (pasted portal link) -> a lot -> lines pasted into it -> papers (one expiring before the deadline = orange,
// filing refused) -> check asked -> approved -> go -> caution active and approved -> "prêt à déposer ?" all green ->
// filed with the PIN; a filing typed after the deadline (time + note + receipt) is marked; a lost tender sends its
// caution to "à libérer". Role run: ventes has no Go / Déposé and no cost column. Gate 3 baselines (our own M- ids:
// no Odoo reference) of M-MP-01 board, M-MP-02 list, M-MP-10 form at both sizes. W10b: M-MP-40 cautions ("Argent
// bloqué en banque" from the server, the caution set up and sent to the Checker), M-MP-03 Échéances, Pièces à
// renouveler, M-MP-90 Configuration, with their baselines (the Checker's side is in verification.spec.ts).
import { expect, test, type Page } from './settled';
import { mePermissions } from '@erp/contract';
import { fixture, type FixtureEntry } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { lotId, marchesServer, ROLE_CODES, tenderId, type MarchesServer } from '../src/apps/marches/fixtures';
import { recoServer } from '../src/apps/marches/reco-fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

type Role = keyof typeof ROLE_CODES;

// Deadlines and relative labels refer to the same day as the fixture data.
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-18T10:00:00Z'));
});

function marches(page: Page, o: { role?: Role; mp?: MarchesServer; first?: FixtureEntry[] } = {}): Promise<SeenRequest[]> {
  const codes = ROLE_CODES[o.role ?? 'owner'];
  const mp = o.mp ?? marchesServer({ codes });
  return mockApi(page, {
    routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
    // Configuration opens with the Profil de recherche (marches_reco.profile_get, reco-fixtures.ts)
    ops: [...(o.first ?? []), fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...mp.entries, ...recoServer({ codes }).entries, ...chatterServer().entries],
  });
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const size = () => test.info().project.name;
const ops = (seen: SeenRequest[], name: string) => seen.filter((r) => r.path === `/v1/op/${name}`);

test.describe('M-MP-01 / 02 / 10 screens', () => {
  test('the tile opens the board by stage; list; form of a tender in preparation (baselines)', async ({ page }) => {
    await marches(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'Marchés publics', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/marches\/appels-offres$/);
    const card = page.getByRole('region', { name: 'Repéré' }).getByRole('article', { name: 'AO 21/2026' });
    await expect(card.getByText('Dans 28 jours')).toBeVisible();
    await settle(page);
    // the pointer off the board: the grid tap (Accueil is the first tile now) must not leave a hover on a card
    await page.mouse.move(1, (page.viewportSize()?.height ?? 600) - 1);
    await expect(page).toHaveScreenshot(`mp-01-board-${size()}.png`);
    await page.goto('/a/marches/appels-offres?view=list');
    await expect(page.getByRole('cell', { name: 'AO 14/2026' })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-02-list-${size()}.png`);
    if (size() === 'phone') {
      // C04 (visual audit 2026-12-18): the phone card says the buyer, the estimate and the time left once each,
      // every one on its labelled line (the unlabelled summary that repeated them is gone)
      const card = page.locator('.o-list__row').filter({ hasText: 'AO 14/2026' });
      await expect(card.locator('[data-col="buyer"]')).toContainText('Office Démo de Formation');
      await expect(card.locator('[data-col="estimate"]')).toContainText(/90\s?000,00\s?DH/);
      await expect(card.locator('[data-col="chip"]')).toContainText('Dans 2 jours');
      const text = (await card.innerText()).replace(/\s+/g, ' ');
      expect(text.split('Office Démo de Formation')).toHaveLength(2);
      expect(text.split(/90 ?000,00/)).toHaveLength(2);
      expect(text.split('Dans 2 jours')).toHaveLength(2);
      // each one carries its label (the card's term before the value)
      for (const col of ['buyer', 'estimate', 'chip']) {
        const said = await card.locator(`[data-col="${col}"]`).evaluate((el) => el.getAttribute('data-phone-label') ?? el.querySelector('.o-list__under-label, .o-list__term')?.textContent ?? '');
        expect(said.trim(), col).not.toBe('');
      }
    }
    const overview = page.locator('.tender-overview');
    if (size() === 'phone') await overview.getByRole('button', { name: 'Raccourcis' }).click();
    await overview.getByRole(size() === 'phone' ? 'menuitem' : 'link', { name: 'Échéances' }).click();
    await expect(page).toHaveURL(/\/marches\/echeances$/);
    await page.locator('.design-back').click();
    await expect(page).toHaveURL(/\/appels-offres\?view=list$/);
    await page.goto(`/a/marches/appels-offres/${tenderId(3)}`);
    await expect(page.getByRole('list', { name: 'Prêt à déposer ?' }).getByText('Caution provisoire active')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-10-form-${size()}.png`);
  });

  test('a drop on Déposé goes back with its sentence (no request sent)', async ({ page }) => {
    test.skip(size() !== 'desktop', 'pointer drag on the desktop frame');
    const seen = await marches(page);
    await page.goto('/a/marches/appels-offres');
    const card = page.getByRole('region', { name: 'Étude' }).getByRole('article', { name: 'AO 18/2026' });
    await expect(card).toBeVisible();
    const from = (await card.boundingBox())!;
    const to = (await page.getByRole('region', { name: 'Déposé' }).boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 5 });
    await page.mouse.move(to.x + to.width / 2, to.y + 60, { steps: 15 });
    await page.mouse.up();
    await expect(page.getByText('Les étapes Déposé, Gagné et Perdu se règlent avec les boutons de la fiche, pas par glisser-déposer.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Étude' }).getByRole('article', { name: 'AO 18/2026' })).toBeVisible();
    expect(ops(seen, 'tenders.set_stage')).toHaveLength(0);
    // a drop between open stages is sent, then the columns are read again
    const card2 = page.getByRole('region', { name: 'Repéré' }).getByRole('article', { name: 'AO 21/2026' });
    // The first drag can scroll the board sideways. Start the next gesture on its visible card.
    await card2.scrollIntoViewIfNeeded();
    const a = (await card2.boundingBox())!;
    const b = (await page.getByRole('region', { name: 'Étude' }).boundingBox())!;
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 10, { steps: 5 });
    await page.mouse.move(b.x + b.width / 2, Math.min(b.y + b.height, page.viewportSize()!.height) - 10, { steps: 15 });
    await page.mouse.up();
    await expect(page.getByRole('region', { name: 'Étude' }).getByRole('article', { name: 'AO 21/2026' })).toBeVisible();
    expect(ops(seen, 'tenders.set_stage')[0]!.body).toEqual({ tenderId: tenderId(1), stage: 'etude' });
  });
});

test.describe('win path', () => {
  test('create -> lot -> lines pasted -> papers (orange refused) -> check -> go -> caution -> ready -> filed (no PIN since 2026-12-04)', async ({ page }) => {
    test.setTimeout(120_000);
    const mp = marchesServer();
    const seen = await marches(page, { mp });
    await page.goto('/a/marches/appels-offres');
    await page.getByRole('link', { name: 'Nouveau' }).click();
    const create = page.getByRole('dialog', { name: "Nouvel appel d'offres" });
    await create.getByRole('textbox', { name: "Lien de l'avis" }).fill('https://www.marchespublics.gov.ma/index.php?refConsultation=E2E1');
    await create.getByLabel('Référence').fill('AO 40/2026');
    await create.getByLabel("Maître d'ouvrage", { exact: true }).fill('Commune Démo');
    await create.getByLabel('Objet').fill('Réhabilitation du marché municipal');
    await create.getByLabel('Date limite de dépôt').fill('15/12/2026 10:00');
    await create.getByLabel('Estimation').fill('180 000');
    await create.getByLabel('Caution provisoire').fill('2 000');
    await create.getByRole('button', { name: 'Créer' }).click();
    await expect(page).toHaveURL(/\/a\/marches\/appels-offres\/[0-9a-f-]{36}$/);
    const id = page.url().split('/').at(-1)!;
    expect((ops(seen, 'tenders.create')[0]!.body as { submissionDeadline: string }).submissionDeadline).toBe('2026-12-15T10:00');

    // a lot
    await page.getByRole('tab', { name: 'Lots' }).click();
    await page.getByRole('button', { name: 'Ajouter un lot' }).click();
    const lot = page.getByRole('dialog', { name: 'Ajouter un lot' });
    await lot.getByLabel('Objet du lot').fill('Gros œuvre');
    await lot.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByRole('cell', { name: 'Gros œuvre', exact: true })).toBeVisible();

    // lines pasted into it (preview, all or nothing)
    await page.getByRole('tab', { name: 'Bordereau des prix' }).click();
    await page.getByRole('button', { name: 'Coller depuis un tableur' }).click();
    const paste = page.getByRole('dialog', { name: 'Coller des lignes' });
    await paste.getByRole('textbox', { name: 'Lignes collées' }).fill(['N°\tDésignation\tUnité\tQuantité\tPrix unitaire HT', '\tSérie 100 — Terrassement', ...Array.from({ length: 7 }, (_, i) => `10${i + 1}\tFouille ${i + 1}\tm³\t1\t10,12`)].join('\n'));
    await expect(paste.getByRole('table', { name: 'Aperçu' })).toBeVisible();
    await paste.getByRole('button', { name: 'Ajouter 8 lignes' }).click();
    const bpu = page.getByRole('table', { name: 'Bordereau des prix' });
    await expect(bpu.getByRole('cell', { name: 'Fouille 7', exact: true })).toBeVisible();
    // the foot is the server's: TVA on the lot's HT total (14,17), not the sum of the lines (14,14)
    const lines = mp.entries.find((e) => e.op.name === 'tender_lines.list')!.answer({ tenderId: id }).body as { data: { totals: { isTotal: boolean; htCentimes: number; vatCentimes: number; ttcCentimes: number }[] } };
    const total = lines.data.totals.find((t) => t.isTotal)!;
    expect([total.htCentimes, total.vatCentimes, total.ttcCentimes]).toEqual([7084, 1417, 8501]);
    await expect(bpu.getByText('TVA 20 %').first()).toBeVisible();
    await expect(bpu).toContainText(/14,17\sDH/);
    await expect(bpu).toContainText(/85,01\sDH/);

    // papers: one expiring before the deadline = orange, the gate stays red
    const first = mp.reqs.find((r) => r.tenderId === id && r.docType !== null)!;
    mp.attachExpiring(first.id);
    await page.reload();
    await page.getByRole('tab', { name: 'Dossier' }).click();
    await expect(page.getByText('Expire avant le dépôt', { exact: true })).toBeVisible();
    for (const r of mp.reqs.filter((x) => x.tenderId === id)) {
      const row = page.getByRole('row').filter({ hasText: r.label });
      if (r.id === first.id) {
        await row.getByRole('button', { name: `Options pour ${r.label}` }).click();
        await row.getByRole('menuitem', { name: 'Retirer' }).click();
        await page.getByRole('dialog', { name: 'Retirer' }).getByRole('button', { name: 'Retirer' }).click();
      }
      await expect(row.getByRole('checkbox', { name: 'Sans objet' })).toBeVisible();
      const box = row.getByRole('checkbox', { name: r.docType === null ? 'Prête' : 'Sans objet' });
      // the box shows the server's answer (ticked once tender_requirements.save is done and read again)
      await box.click();
      await expect(box).toBeChecked();
    }
    await expect(page.getByText('Manquante', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Expire avant le dépôt', { exact: true })).toHaveCount(0);

    // check asked by the owner, approved by the Checker (server), go, caution set up and checked (server)
    await page.getByRole('tab', { name: 'Résumé' }).click();
    await page.getByRole('button', { name: 'Demander la vérification' }).click();
    await expect(page.getByText('En attente du Vérificateur')).toBeVisible();
    mp.approveBid(id);
    await page.getByRole('button', { name: "Répondre à l'appel d'offres", exact: true }).click();
    await page.getByRole('dialog', { name: "Répondre à cet appel d'offres ?" }).getByRole('button', { name: 'Confirmer' }).click();
    const gate = page.getByRole('list', { name: 'Prêt à déposer ?' });
    await expect(gate.getByText('Décision de répondre prise')).toBeVisible();
    await expect(gate.getByText('1 caution provisoire pas encore active')).toBeVisible();
    const g = mp.guarantees.find((x) => x.tenderId === id)!;
    mp.activateCaution(g.id);
    await page.reload();
    await expect(page.getByRole('list', { name: 'Prêt à déposer ?' }).getByText(/1 caution pas encore vérifiée/)).toBeVisible();
    mp.approveCaution(g.id);
    await page.reload();
    await expect(page.getByText("Tout est prêt pour marquer l'offre déposée.")).toBeVisible();

    // filed: no PIN since the 2026-12-04 PIN reduction, one call
    await page.getByRole('button', { name: 'Marquer comme déposé' }).click();
    const file = page.getByRole('dialog', { name: "Marquer l'offre déposée" });
    await expect(file.getByText('Caution vérifiée par le Vérificateur')).toBeVisible();
    await file.getByRole('button', { name: 'Marquer comme déposé' }).click();
    await expect(page.getByText('Offre déposée : elle ne peut plus être modifiée.')).toBeVisible();
    await expect(page.getByLabel(/^Code PIN/)).toHaveCount(0);
    expect(ops(seen, 'tenders.mark_submitted')).toHaveLength(1);
    expect(ops(seen, 'tenders.mark_submitted')[0]!.body).toEqual({ clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/), tenderId: id, submittedAtLocal: null, note: null, receiptDocumentId: null });
    await expect(page.getByRole('button', { name: 'Gagné' })).toBeVisible();
  });

  test('after the deadline: time + note + receipt, then the tender is marked "saisi après la date limite"', async ({ page }) => {
    const mp = marchesServer({ now: '2026-11-20T15:00' });
    mp.approveBid(tenderId(3));
    mp.approveCaution(mp.guarantees.find((x) => x.lotId === lotId(1))!.id);
    const seen = await marches(page, { mp });
    await page.goto(`/a/marches/appels-offres/${tenderId(3)}`);
    await expect(page.getByText(/Date limite passée. Offre déposée à temps/)).toBeVisible();
    await page.getByRole('button', { name: 'Marquer comme déposé' }).click();
    const d = page.getByRole('dialog', { name: 'Dépôt déjà fait sur le portail ?' });
    await expect(d.getByText('Offre vérifiée par le Vérificateur')).toBeVisible();
    await d.getByRole('button', { name: 'Enregistrer le dépôt' }).click();
    await expect(d.getByText('Joignez le reçu de dépôt du portail.')).toBeVisible();
    expect(ops(seen, 'tenders.mark_submitted')).toHaveLength(0);
    await d.getByLabel('Heure du dépôt sur le portail').fill('20/11/2026 09:50');
    await d.getByLabel('Motif de la saisie tardive').fill('Déposé à 9 h 50 sur le portail, saisi au retour au bureau.');
    await d.getByLabel('Reçu du portail').setInputFiles({ name: 'recu-portail.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 e2e') });
    await d.getByRole('button', { name: 'Enregistrer le dépôt' }).click();
    await expect(page.getByText(/Dépôt saisi après la date limite : Déposé à 9 h 50/)).toBeVisible();
    const sent = ops(seen, 'tenders.mark_submitted').at(-1)!.body as { submittedAtLocal: string; receiptDocumentId: string };
    expect(sent.submittedAtLocal).toBe('2026-11-20T09:50');
    expect(sent.receiptDocumentId).toMatch(/^[0-9a-f-]{36}$/);
    expect(ops(seen, 'drive_documents.create')).toHaveLength(1);
  });

  test('lost: winner and amount; the caution goes "à libérer" in Cautions', async ({ page }) => {
    await marches(page);
    await page.goto(`/a/marches/appels-offres/${tenderId(4)}`);
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Perdu' }).click();
    const d = page.getByRole('dialog', { name: 'Marché perdu' });
    await d.getByLabel('Attributaire').fill('Société Démo SARL');
    await d.getByLabel('Montant retenu').fill('280 000,00');
    await d.getByRole('button', { name: 'Perdu' }).click();
    await expect(page.getByRole('button', { name: 'Perdu' })).toHaveCount(0);
    await page.goto('/a/marches/cautions');
    await expect(page.getByRole('row').filter({ hasText: 'AO 09/2026' }).getByText('À libérer')).toBeVisible();
  });
});

test.describe('role run', () => {
  test('ventes prepares: no Go, no Marquer déposé, no cost column, no estimate request; achats has no tile', async ({ page }) => {
    const seen = await marches(page, { role: 'ventes' });
    await page.goto(`/a/marches/appels-offres/${tenderId(3)}`);
    await expect(page.getByRole('button', { name: 'Demander la vérification' })).toBeVisible();
    await expect(page.getByRole('button', { name: "Répondre à l'appel d'offres", exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Marquer comme déposé' })).toHaveCount(0);
    await page.getByRole('tab', { name: 'Bordereau des prix' }).click();
    await expect(page.getByRole('table', { name: 'Bordereau des prix' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: /Coût estimé/ })).toHaveCount(0);
    expect(ops(seen, 'tender_lines.price_from_estimate')).toHaveLength(0);
  });

  test('achats: no Marchés tile', async ({ page }) => {
    await marches(page, { role: 'achats' });
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Marchés publics', exact: true })).toHaveCount(0);
  });
});

test.describe('W10b cautions, Échéances, Pièces à renouveler, Configuration', () => {
  test('M-MP-40: "Argent bloqué en banque" from the server, board, then a caution set up, activated and sent to the Checker', async ({ page }) => {
    const mp = marchesServer();
    const seen = await marches(page, { mp });
    await page.goto('/a/marches/cautions');
    const box = page.getByRole('region', { name: 'Argent bloqué en banque' });
    const agg = (mp.entries.find((e) => e.op.name === 'tenders.aggregate')!.answer({}).body as { data: { blockedCentimes: number } }).data;
    expect(agg.blockedCentimes).toBe(690_000);
    await expect(box.getByTestId('blocked-amount')).toHaveText(/6\s900,00\sDH/);
    await expect(box).toContainText('2 cautions');
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-40-list-${size()}.png`);
    await page.goto('/a/marches/cautions?view=kanban');
    await expect(page.getByRole('region', { name: 'Argent bloqué en banque' })).toBeVisible();
    await expect(page.getByText('AO 21/2026').first()).toBeVisible();

    const g = mp.guarantees.find((x) => x.status === 'a_constituer')!;
    await page.goto(`/a/marches/cautions/${g.id}`);
    await page.getByLabel('Banque', { exact: true }).fill('Banque Démo');
    await page.getByLabel('Référence', { exact: true }).fill('CP-2026-0077');
    await page.getByLabel("Date d'émission").fill('15/11/2026');
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect.poll(() => ops(seen, 'guarantees.save').length).toBe(1);
    await page.getByRole('button', { name: 'Activer' }).click();
    await page.getByRole('dialog', { name: 'La banque a remis la caution ?' }).getByRole('button', { name: 'Confirmer' }).click();
    await expect(page.getByText(/Caution pas encore vérifiée/)).toBeVisible();
    await page.getByRole('button', { name: 'Demander la vérification' }).click();
    await expect(page.getByText('En attente du Vérificateur.')).toBeVisible();
    expect(ops(seen, 'guarantees.request_check')[0]!.body).toEqual({ guaranteeId: g.id });
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-40-form-${size()}.png`);
  });

  test('M-MP-03 Échéances: December by the server day, hours as written; Pièces à renouveler red / orange / green', async ({ page }) => {
    const seen = await marches(page);
    await page.goto('/a/marches/echeances?m=2026-12');
    const day = page.getByRole('region', { name: '16/12/2026' });
    await expect(day.getByText('Date limite de dépôt')).toBeVisible();
    await expect(day).toContainText('10:00');
    expect(ops(seen, 'tenders.calendar')[0]!.body).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-03-echeances-${size()}.png`);
    await page.goto('/a/marches/pieces');
    await expect(page.getByRole('row').filter({ hasText: 'Attestation CNSS octobre.pdf' })).toHaveAttribute('data-tone', 'red');
    await expect(page.getByRole('row').filter({ hasText: 'Attestation fiscale 2026.pdf' })).toHaveAttribute('data-tone', 'orange');
    await expect(page.getByRole('row').filter({ hasText: 'Assurance chantier 2026.pdf' })).toHaveAttribute('data-tone', 'green');
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-pieces-${size()}.png`);
  });

  test('M-MP-90 Configuration: qualifications and paper templates with "à vérifier"', async ({ page }) => {
    await marches(page);
    await page.goto('/a/marches/configuration');
    await expect(page.getByText('QC-2025-1183')).toBeVisible();
    await expect(page.getByRole('table', { name: 'Modèles de pièces' }).getByText('À vérifier').first()).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-90-config-${size()}.png`);
  });
});

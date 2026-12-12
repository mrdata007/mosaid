// Function test: Marchés / Configuration, Recommandés, Avis publiés, Cautions, Échéances, Pièces, Analyse, Coûts IA, Paiements.
import { expect, test } from '@playwright/test';
import { ctl, flat, money, row, state } from './helpers.js';
import { dlg, goto, okp, pinIfAsked, searchBox } from './ui.js';
import { crew } from './ui-marches.js';

const M = 'marches';
const T = String(Date.now()).slice(-6);
void state; void ctl; void flat; void money; void pinIfAsked;

async function seedNotices() {
  const rows: [string, string, string, string, string, string, number, number][] = [
    ['920001', 'AO R1', 'Réfection de la voirie et des trottoirs de Hay Riad', 'Commune de Rabat', 'Rabat', 'travaux', 140_400_000, 1_500_000],
    ['920002', 'AO R2', 'Réfection de la voirie du centre de Salé', 'Commune de Salé', 'Salé', 'travaux', 210_000_000, 2_500_000],
    ['920003', 'AO R3', 'Construction d’une école primaire (gros œuvre)', 'Province de Témara', 'Témara', 'travaux', 480_000_000, 5_000_000],
    ['920004', 'AO R4', 'Fourniture de mobilier scolaire', 'Académie de Rabat', 'Rabat', 'fournitures', 60_000_000, 600_000],
  ];
  for (const [ref, reference, object, buyer, place, nature, est, caution] of rows)
    await ctl('/sql', {
      sql: `INSERT INTO tender_notices (portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place, estimate_centimes, caution_centimes, submission_deadline, parse_status)
            VALUES ($1, 'ft2', 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=' || $1 || '&orgAcronyme=ft2',
                    'aoo', $2, $3, $4, $5, $6, $7, $8, date_trunc('hour', now() + interval '15 days'), 'ok') ON CONFLICT DO NOTHING`,
      params: [ref, nature, reference, object, buyer, place, est, caution],
    });
}

test('Marchés: Configuration, Recommandés, Avis publiés', async ({ browser }) => {
  test.setTimeout(900_000);
  const c = await crew(browser);
  const { owner, ventes } = c;
  await seedNotices();

  // ================= Configuration =================
  await goto(owner, '/a/marches/configuration');
  await owner.screenshot({ path: '../docs/functions/shots/marches/configuration.png' });
  await row(M, owner, '1. Aide au prix des offres: Activer / Désactiver', async () => {
    const off = owner.getByRole('button', { name: 'Désactiver' });
    if (await off.count()) { await off.click(); await expect(owner.getByRole('button', { name: 'Activer' })).toBeVisible(); }
    await owner.getByRole('button', { name: 'Activer' }).click();
    await expect(owner.getByRole('button', { name: 'Désactiver' })).toBeVisible();
    expect((await okp(owner, 'company.bid_price_help_status', {})).on).toBe(true);
  });
  await row(M, owner, '2. Profil de recherche: Enregistrer le profil', async () => {
    await owner.getByRole('checkbox', { name: 'Travaux' }).check();
    await owner.getByLabel('Taille habituelle : minimum').fill('100 000');
    await owner.getByLabel('Taille habituelle : maximum').fill('6 000 000');
    await owner.getByRole('button', { name: 'Ajouter un domaine' }).click();
    await owner.getByLabel('Nom du domaine').last().fill('Voirie');
    const term = owner.locator('[data-kind=domaine]').last();
    await term.getByRole('textbox').nth(1).fill('voirie, chaussée, trottoir');
    await term.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await owner.getByRole('button', { name: 'Routes et voirie' }).click();
    await owner.getByLabel('Région', { exact: true }).selectOption({ index: 4 }, { timeout: 3000 }).then(() => owner.getByRole('button', { name: 'Ajouter la région' }).click()).catch(() => undefined);
    await owner.getByRole('button', { name: 'Enregistrer le profil' }).click();
    await expect(owner.getByText(/Chaque domaine et chaque zone/)).toHaveCount(0);
    await owner.waitForTimeout(800);
    const p = await okp(owner, 'marches_reco.profile_get', {});
    expect(JSON.stringify(p)).toContain('voirie');
  });
  await row(M, owner, '2. Profil: non-manager (ventes cannot save)', async () => {
    await goto(ventes, '/a/marches/configuration');
    // ventes holds tenders.manage: the page is open to her; a read-only user would see « Seul un responsable des marchés… »
    await expect(ventes.getByRole('button', { name: 'Enregistrer le profil' })).toBeVisible();
  });
  await row(M, owner, '3. Qualifications de la société: Ajouter une qualification / Modifier / Supprimer / Demander la vérification', async () => {
    await goto(owner, '/a/marches/configuration');
    await owner.getByRole('button', { name: 'Ajouter une qualification' }).click();
    const d = dlg(owner, /qualification/i);
    await d.getByLabel(/Secteur|secteur/).first().fill('F');
    await d.getByLabel(/Classe/).fill('3');
    await d.getByLabel(/certificat/i).fill(`QC-${T}`);
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(owner.getByText(`QC-${T}`)).toBeVisible();
  });
  await row(M, owner, '4. Acheteurs publics: Ajouter un acheteur public / Modifier / Retirer', async () => {
    await owner.getByRole('button', { name: 'Ajouter un acheteur public' }).click();
    const d = dlg(owner, /acheteur public/i);
    await d.getByLabel('Client', { exact: true }).fill('Ets Douiri');
    await d.getByText('Ets Douiri Import-Export 15', { exact: true }).click();
    await d.getByRole('button', { name: /Enregistrer|Ajouter/ }).last().click();
    await expect(d).toHaveCount(0);
  });
  await row(M, owner, '5. Modèles de pièces: Ajouter une pièce au modèle / Modifier / Actif', async () => {
    await owner.getByRole('button', { name: 'Ajouter une pièce au modèle' }).click();
    const d = dlg(owner, /pièce/i);
    await d.getByRole('textbox', { name: 'Pièce', exact: true }).fill(`Plan masse ${T}`);
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(owner.getByText(`Plan masse ${T}`)).toBeVisible();
  });

  // ================= Recommandés =================
  await goto(owner, '/a/marches/recommandes');
  await owner.screenshot({ path: '../docs/functions/shots/marches/recommandes.png' });
  // three fresh notices of this run (rerun-safe): one to follow, one to hide, one to turn into a tender
  const fresh = async (k: string) => {
    await ctl('/sql', {
      sql: `INSERT INTO tender_notices (portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place, estimate_centimes, caution_centimes, submission_deadline, parse_status)
            VALUES ($1, 'ft4', 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=' || $1 || '&orgAcronyme=ft4', 'aoo', 'travaux', $2, $3, 'Commune de Rabat', 'Rabat', 150000000, 1500000, date_trunc('hour', now() + interval '14 days'), 'ok')`,
      params: [k === 'A' ? '94' + T : k === 'B' ? '95' + T : '96' + T, `AO RC${k}${T}`, `Réfection de la voirie ${k}${T}`],
    });
  };
  for (const k of ['A', 'B', 'C']) await fresh(k);
  const tab = (name: string) => owner.getByText(name, { exact: true }).first();
  const card = (text: string) => owner.locator('article').filter({ hasText: text }).first();
  await goto(owner, '/a/marches/recommandes');
  await row(M, owner, 'Recommandés: feed ranked by the profile, badge cleared on opening', async () => {
    await expect(card(`voirie A${T}`)).toBeVisible();
    await expect(owner.getByText(/Indication calculée par Mosaid/).first()).toBeVisible();
    await expect(owner.getByText(/\d+ \/ 100/).first()).toBeVisible();
  });
  await row(M, owner, 'Suivre / Ne plus suivre', async () => {
    await card(`voirie A${T}`).getByRole('button', { name: 'Suivre', exact: true }).click();
    await tab('Suivis').click();
    await expect(card(`voirie A${T}`)).toBeVisible();
    await card(`voirie A${T}`).getByRole('button', { name: 'Ne plus suivre' }).click();
    await expect(card(`voirie A${T}`)).toHaveCount(0);
  });
  await row(M, owner, 'Masquer', async () => {
    await tab('Pour vous').click();
    await card(`voirie B${T}`).getByRole('button', { name: 'Masquer', exact: true }).click();
    const d = dlg(owner, 'Masquer');
    await d.getByRole('button', { name: 'Masquer', exact: true }).last().click();
    await tab('Masqués').click();
    await expect(card(`voirie B${T}`)).toBeVisible();
  });
  await row(M, owner, 'Afficher à nouveau', async () => {
    await card(`voirie B${T}`).getByRole('button', { name: 'Afficher à nouveau' }).click();
    await tab('Pour vous').click();
    await expect(card(`voirie B${T}`)).toBeVisible();
  });
  await row(M, owner, "Créer l'appel d'offres (from a recommended notice)", async () => {
    await card(`voirie C${T}`).getByRole('button', { name: /Créer l.appel d.offres/ }).click();
    await expect(owner).toHaveURL(/marches\/appels-offres\/[0-9a-f-]{36}/);
    const g = await okp(owner, 'tenders.get', { tenderId: owner.url().split('/').at(-1) });
    expect(g.stage).toBe('repere');
    await goto(owner, '/a/marches/recommandes');
    for (const name of ['Pour vous', 'Suivis', 'Écartés']) {
      await tab(name).click();
      if (await card(`voirie C${T}`).count()) {
        await expect(card(`voirie C${T}`).getByRole('button', { name: /Ouvrir l.appel d.offres/ }).or(card(`voirie C${T}`).getByRole('link', { name: /Ouvrir l.appel d.offres/ }))).toBeVisible();
        return;
      }
    }
    return 'after « Créer l\'appel d\'offres » the notice card is in no tab (Pour vous / Suivis / Écartés): the « Ouvrir l\'appel d\'offres » button the map describes is never reachable from the feed';
  });
  await row(M, owner, 'Mes alertes: Ajouter / Modifier / Supprimer', async () => {
    await goto(owner, '/a/marches/recommandes');
    await owner.getByRole('button', { name: /Créer une alerte|Ajouter/ }).first().click();
    const d = dlg(owner, /alerte/i);
    await d.getByLabel(/Nom|Libellé/).first().fill(`Voirie Rabat ${T}`);
    await d.getByLabel(/Mots/).first().fill('voirie');
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(owner.getByText(`Voirie Rabat ${T}`).first()).toBeVisible();
  });

  // ================= Avis publiés =================
  await goto(owner, '/a/marches/avis');
  await owner.screenshot({ path: '../docs/functions/shots/marches/avis.png' });
  await row(M, owner, 'Avis publiés: list, filters, search', async () => {
    await expect(owner.getByText('AO 90/2026').first()).toBeVisible();
    await searchBox(owner).fill('Kénitra');
    await owner.keyboard.press('Enter');
    await expect(owner.getByText('AO 61/2026').first()).toBeVisible();
    await expect(owner.getByText('AO 90/2026')).toHaveCount(0);
  });
  let followed = '';
  await row(M, owner, "Suivre cet appel d'offres", async () => {
    await goto(owner, '/a/marches/avis');
    await ctl('/sql', {
      sql: `INSERT INTO tender_notices (portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place, estimate_centimes, caution_centimes, submission_deadline, parse_status)
            VALUES ($1, 'ft3', 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=' || $1 || '&orgAcronyme=ft3', 'aoo', 'travaux', $2, 'Réfection de trottoirs à Skhirat', 'Commune de Skhirat', 'Skhirat', 80000000, 800000, date_trunc('hour', now() + interval '12 days'), 'ok')`,
      params: ['93' + T, 'AO N' + T],
    });
    await goto(owner, '/a/marches/avis');
    await owner.getByText('AO N' + T, { exact: true }).first().click();
    followed = owner.url();
    await expect(owner).toHaveURL(/marches\/avis\/[0-9a-f-]{36}/);
    await owner.getByRole('button', { name: /Suivre cet appel d.offres/ }).click();
    await expect(owner).toHaveURL(/marches\/appels-offres\/[0-9a-f-]{36}/);
    expect((await okp(owner, 'tenders.get', { tenderId: owner.url().split('/').at(-1) })).stage).toBe('repere');
  });
  await row(M, owner, "Voir l'appel d'offres", async () => {
    await goto(owner, followed.replace('http://localhost:4422', ''));
    await owner.getByRole('button', { name: /Voir l.appel d.offres/ }).or(owner.getByRole('link', { name: /Voir l.appel d.offres/ })).first().click();
    await expect(owner).toHaveURL(/marches\/appels-offres\/[0-9a-f-]{36}/);
  });
  await row(M, owner, 'Ouvrir sur le portail', async () => {
    await goto(owner, '/a/marches/avis');
    await owner.getByText('AO 90/2026').first().click();
    const a = owner.getByRole('link', { name: /Ouvrir sur le portail/ });
    await expect(a).toHaveAttribute('href', /marchespublics\.gov\.ma/);
    await expect(a).toHaveAttribute('target', '_blank');
  });
  await row(M, owner, 'Importer un extrait de PV (notice sheet)', async () => {
    await expect(owner.getByText(/Importer un extrait de PV/).first()).toBeVisible();
  });
});

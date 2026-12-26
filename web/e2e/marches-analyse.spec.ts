// Marchés › Analyse (plan 2026-11-19 marches-recommendations §3.5 M-MP-60, slice R4) in the built app, every op
// answered by invented fixtures (analyse-fixtures.ts; R3 ops not registered in the API yet): the three tabs, an old
// result added, two pasted from a spreadsheet (all or nothing). Gate 3 baselines (our own M- id, no Odoo reference)
// of the three tabs at both sizes. Own port: playwright.reco.config.ts (127.0.0.1:4191).
import { expect, test, type Page } from './settled';
import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { analyseServer } from '../src/apps/marches/analyse-fixtures';
import { ROLE_CODES } from '../src/apps/marches/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

function analyse(page: Page): Promise<SeenRequest[]> {
  const codes = ROLE_CODES.owner;
  return mockApi(page, { routes: signedIn, ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...analyseServer({ codes }).entries] });
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const size = () => test.info().project.name;
const ops = (seen: SeenRequest[], name: string) => seen.filter((r) => r.path === `/v1/op/${name}`);

test.describe('M-MP-60 Analyse', () => {
  test('three tabs (baselines); an old result added; two pasted', async ({ page }) => {
    test.setTimeout(120_000);
    const seen = await analyse(page);
    await page.goto('/a/marches/analyse?tab=resultats');
    await expect(page.getByText('En tout : 4 gagnés sur 12 décidés.')).toBeVisible();
    await expect(page.getByRole('table', { name: 'Nature et taille' }).getByText('trop peu pour un taux').first()).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-60-resultats-${size()}.png`);

    await page.getByRole('tab', { name: 'Prix' }).click();
    await expect(page.getByText('Voirie : votre prix est en médiane 9,7 % au-dessus du moins-disant (6 dossiers)')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-60-prix-${size()}.png`);

    await page.getByRole('tab', { name: 'Anciens résultats' }).click();
    await expect(page.getByText('Réfection de la voirie du quartier Bettana')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-60-anciens-${size()}.png`);

    // one added by hand
    await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Saisir un de mes anciens résultats' }).click();
    const d = page.getByRole('dialog', { name: 'Nouvel ancien résultat' });
    await d.getByLabel('Date du résultat').fill('15/10/2026');
    await d.getByLabel('Résultat', { exact: true }).selectOption('gagne');
    await d.getByLabel("Maître d'ouvrage", { exact: true }).fill('Commune Démo');
    await d.getByLabel('Objet', { exact: true }).fill('Trottoirs du centre');
    await d.getByLabel('Votre montant').fill('450 000');
    await expect(d.getByLabel('Base des montants')).toHaveValue('ttc');
    await d.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByRole('cell', { name: 'Trottoirs du centre', exact: true })).toBeVisible();
    expect((ops(seen, 'marches_reco.history_save')[0]!.body as { fields: { amountsBasis: string } }).fields.amountsBasis).toBe('ttc');

    // two pasted from a spreadsheet
    await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Coller depuis un tableur' }).click();
    const p = page.getByRole('dialog', { name: 'Coller des anciens résultats' });
    await p.getByRole('textbox', { name: 'Lignes collées' }).fill('01/09/2026\tperdu\ttravaux\tCommune A\tObjet A\t\t100 000\t90 000\n02/09/2026\tgagné\tservices\tCommune B\tObjet B\t\t50 000\t50 000\tHT');
    await expect(p.getByRole('table', { name: 'Aperçu' }).getByRole('row')).toHaveCount(3);
    await p.getByRole('button', { name: 'Ajouter 2 résultats' }).click();
    await expect(p).toBeHidden();
    await expect(page.getByRole('table', { name: 'Anciens résultats' }).getByRole('cell', { name: 'Objet B', exact: true })).toBeVisible();
    expect((ops(seen, 'marches_reco.history_import')[0]!.body as { rows: unknown[] }).rows).toHaveLength(2);
  });
});

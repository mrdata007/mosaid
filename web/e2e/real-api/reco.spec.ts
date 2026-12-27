// Marchés › Recommandés and Analyse against the REAL API (api/src on PGlite, migrations 0180–0182; invented company,
// three invented notices put in by the harness): the owner sets the search profile from the set-up card, the feed
// ranks the notices, Masquer (with a reason) moves one under Masqués, Suivre moves one under Suivis; Analyse: an old
// result typed by hand appears in the list and Gagné / perdu and Prix load from the database's own figures.
// Runs with npm run e2e:api, or alone on its own ports: playwright.reco-api.config.ts.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';

const PIN = '482913';
const STATE = join(tmpdir(), process.env.MOSAID_E2E_STATE ?? 'mosaid-real-api-e2e.json');
const CONTROL = `http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? 8081}`;
const code = () => (JSON.parse(readFileSync(STATE, 'utf8')) as { recoCodes: { owner: string } }).recoCodes.owner;

async function signIn(browser: Browser, c: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 631 }, deviceScaleFactor: 1.5 });
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${c}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  return page;
}

const tab = (page: Page, name: string) => page.getByRole('group', { name: 'Listes d’avis' }).getByRole('button', { name });

test('Recommandés: profile -> ranked feed -> Masquer -> Masqués -> Suivre -> Suivis; Analyse: an old result, the tabs load', async ({ browser, request }) => {
  test.setTimeout(240_000);
  expect((await request.post(`${CONTROL}/sql/reco-notices`)).ok()).toBe(true);
  const page = await signIn(browser, code());

  // no profile yet: the set-up card, then the profile saved whole
  await page.goto('/a/marches/recommandes');
  const setup = page.getByRole('region', { name: 'Configurez votre profil de recherche' });
  await expect(setup).toBeVisible();
  await setup.getByRole('link', { name: 'Configurer mon profil' }).click();
  const profile = page.getByRole('region', { name: 'Profil de recherche' });
  const travaux = profile.getByRole('checkbox', { name: 'Travaux' });
  if (!(await travaux.isChecked())) await travaux.check();
  await profile.getByRole('button', { name: 'Ajouter un domaine' }).click();
  await profile.getByLabel('Nom du domaine').fill('Voirie');
  const words = profile.getByLabel('Ajouter des mots à Voirie (séparés par des virgules)');
  await words.fill('voirie, trottoir, chaussée');
  await words.press('Enter');
  await profile.getByLabel('Région').selectOption('rabat_sale_kenitra');
  await profile.getByRole('button', { name: 'Ajouter la région' }).click();
  await profile.getByLabel('Minimum (DH)').fill('500 000');
  await profile.getByLabel('Maximum (DH)').fill('3 000 000');
  await profile.getByRole('button', { name: 'Enregistrer le profil' }).click();
  await expect(page.getByText('Profil enregistré.')).toBeVisible();

  // the ranked feed, from the database's scores
  await page.goto('/a/marches/recommandes');
  const top = page.getByRole('article', { name: 'AO 52/2026' });
  const other = page.getByRole('article', { name: 'AO 90/2026' });
  await expect(top).toBeVisible();
  await expect(other).toBeVisible();
  await expect(top.getByText(/correspondance/i).first()).toBeVisible();
  await expect(top.getByText(/critères sur \d+ correspondent/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Pourquoi cet avis vous est recommandé' }).getByText(/^Score \d+ \/ 100/)).toBeVisible();

  // Masquer with a reason -> Masqués
  await other.getByRole('button', { name: 'Masquer' }).click();
  const hide = page.getByRole('dialog', { name: 'Masquer cet avis ?' });
  await hide.getByRole('combobox', { name: 'Motif (facultatif)' }).selectOption('trop_loin');
  await hide.getByRole('button', { name: 'Masquer' }).click();
  await expect(page.getByRole('article', { name: 'AO 90/2026' })).toHaveCount(0);
  await tab(page, 'Masqués').click();
  await expect(page.getByRole('article', { name: 'AO 90/2026' })).toContainText('Trop loin');

  // Suivre -> Suivis
  await tab(page, 'Pour vous').click();
  await page.getByRole('article', { name: 'AO 52/2026' }).getByRole('button', { name: 'Suivre' }).click();
  await expect(page.getByRole('article', { name: 'AO 52/2026' })).toHaveCount(0);
  await tab(page, 'Suivis').click();
  await expect(page.getByRole('article', { name: 'AO 52/2026' }).getByRole('button', { name: 'Ne plus suivre' })).toBeVisible();

  // Analyse: an old result typed by hand, then the figures
  // The full suite can already have decided tenders in this company.
  const before = page.waitForResponse((r) => new URL(r.url()).pathname === '/v1/op/marches_reco.patterns' && r.ok());
  await page.goto('/a/marches/analyse?tab=resultats');
  const { data: totals } = (await (await before).json()) as { data: { won: number; total: number } };
  await page.goto('/a/marches/analyse?tab=anciens');
  await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Saisir un de mes anciens résultats' }).click();
  const d = page.getByRole('dialog', { name: 'Nouvel ancien résultat' });
  await d.getByLabel('Date du résultat').fill('15/10/2026');
  await d.getByLabel('Résultat', { exact: true }).selectOption('perdu');
  await d.getByLabel("Maître d'ouvrage", { exact: true }).fill('Commune de Salé');
  await d.getByLabel('Objet', { exact: true }).fill('Réfection de trottoirs E2E');
  await d.getByLabel('Votre montant').fill('1 180 000');
  await d.getByLabel('Montant de l’attributaire').fill('1 040 000');
  await d.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByRole('cell', { name: 'Réfection de trottoirs E2E', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Gagné / perdu' }).click();
  const wonLabel = totals.won > 1 ? 'gagnés' : 'gagné';
  await expect(page.getByText(`En tout : ${totals.won} ${wonLabel} sur ${totals.total + 1} décidés.`, { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Prix' }).click();
  await page.getByText(/^Trop peu de dossiers/).first().click();
  await expect(page.getByText(/trop peu pour une médiane/).first()).toBeVisible();

  // the full picture (1626): the real answers fill the four tabs
  await page.getByRole('tab', { name: 'Vue d’ensemble' }).click();
  await expect(page.getByRole('list', { name: 'Résultats de la période' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Derniers résultats' }).getByText('Réfection de trottoirs E2E')).toBeVisible();
  await page.getByRole('tab', { name: 'Marché public' }).click();
  await expect(page.getByRole('list', { name: 'Par région' }).getByText('Rabat-Salé-Kénitra')).toBeVisible();
  await page.getByRole('tab', { name: "Maîtres d'ouvrage et concurrents" }).click();
  await expect(page.getByRole('table', { name: 'Vos résultats par maître d\'ouvrage' }).getByText('Commune de Salé')).toBeVisible();
  await page.getByRole('tab', { name: 'Marchés' }).click();
  await expect(page.getByText('Aucun marché pour le moment.').or(page.getByRole('list', { name: 'Vos marchés' }))).toBeVisible();
});

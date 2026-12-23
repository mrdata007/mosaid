// The app's screens, shared by the overflow sweep and the chaos test (fuzz/).
import type { Page } from '@playwright/test';

/** Every screen, found from the rail and the section menus of the live shell. The page is signed in and on /apps. */
export async function discover(page: Page): Promise<string[]> {
  const apps = await page.locator('.design-destinations a[href^="/a/"], .design-rail-foot a[href^="/a/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')!));
  const urls = new Set<string>(apps);
  for (const app of apps) {
    await page.goto(app);
    await settleScreen(page);
    const bar = page.locator('.design-path');
    const buttons = bar.locator('button.o-navbar__item');
    const count = await buttons.count();
    for (let i = 0; i < count; i++) {
      if (!(await buttons.nth(i).isVisible())) continue;
      await buttons.nth(i).click({ timeout: 3000 });
      for (const h of await page.locator('[role="menuitem"][href^="/a/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')!))) urls.add(h);
      await page.keyboard.press('Escape');
    }
    for (const h of await bar.locator('a.o-navbar__item[href^="/a/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')!))) urls.add(h);
  }
  for (const extra of ['/apps', '/profil', '/abonnement', '/installer', '/premiers-pas']) urls.add(extra);
  return [...urls];
}

/** Loaded enough to measure: the shell is up and no loading state is left (never waits for network idle: some screens poll). */
export async function settleScreen(page: Page) {
  await page.locator('.o-content, .design-header').first().waitFor({ timeout: 8000 }).catch(() => undefined);
  await page.getByText(/^(Chargement|جارٍ التحميل|جار التحميل)/).first().waitFor({ state: 'detached', timeout: 4000 }).catch(() => undefined);
  await page.locator('.o-state--loading').first().waitFor({ state: 'detached', timeout: 4000 }).catch(() => undefined);
  await page.waitForTimeout(200);
}

/** One or two screens per app. */
export const KEY_SCREENS = [
  '/apps', '/profil', '/abonnement', '/installer', '/premiers-pas',
  '/a/accueil/accueil', '/a/ventes/devis', '/a/ventes/clients', '/a/crm/pipeline', '/a/comptabilite/tableau-de-bord',
  '/a/comptabilite/carnets', '/a/comptabilite/comptes-bancaires', '/a/comptabilite/factures', '/a/achats/demandes', '/a/inventaire/apercu',
  '/a/fabrication/ordres', '/a/documents/documents', '/a/projet/projets', '/a/marches/appels-offres', '/a/marches/echeances',
  '/a/verification/attente', '/a/chantiers/chantiers', '/a/contacts/contacts', '/a/employes/employes', '/a/pointage/appel',
  '/a/inbox/boite', '/a/poste/travail', '/a/paie/mois', '/a/parametres/general',
];

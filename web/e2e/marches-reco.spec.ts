// Marchés › Recommandés (plan 2026-11-19 marches-recommendations §3.5, §4 Web; reshaped "like LinkedIn jobs") in the
// built app, every op answered by invented fixtures (reco-fixtures.ts on top of the Avis publiés and Marchés fixture
// servers): set the search profile from the set-up card -> the ranked feed -> the detail ("Pourquoi cet avis vous est
// recommandé" + "Avis similaires") -> Masquer with a reason -> under Masqués -> Suivre -> under Suivis -> Créer
// l'appel d'offres opens the tender; an alert created shows its count. Gate 3 baselines (our own M- ids, no Odoo or
// LinkedIn reference) at both sizes: M-MP-07 feed (split view on the desktop), M-MP-08 detail, Mes alertes, M-MP-91
// Profil de recherche. Run on its own port: playwright.reco.config.ts (127.0.0.1:4191).
import { expect, test, type Page } from './settled';
import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { marchesServer, ROLE_CODES } from '../src/apps/marches/fixtures';
import { noticesServer } from '../src/apps/marches/notice-fixtures';
import { RECO_REFS, recoServer, type RecoOptions } from '../src/apps/marches/reco-fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

type Role = keyof typeof ROLE_CODES;

// Deadlines and relative labels refer to the same day as the fixture data.
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-19T10:00:00Z'));
});

function reco(page: Page, o: { role?: Role; reco?: Omit<RecoOptions, 'codes' | 'ns'> } = {}): Promise<SeenRequest[]> {
  const codes = ROLE_CODES[o.role ?? 'owner'];
  const mp = marchesServer({ codes });
  const ns = noticesServer({ codes, mp });
  const rs = recoServer({ codes, ns, ...o.reco });
  return mockApi(page, {
    routes: signedIn,
    ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...rs.entries, ...ns.entries, ...mp.entries, ...chatterServer().entries],
  });
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const size = () => test.info().project.name;
const phone = () => size() === 'phone';
const ops = (seen: SeenRequest[], name: string) => seen.filter((r) => r.path === `/v1/op/${name}`);
const tab = (page: Page, name: string) => page.getByRole('group', { name: 'Listes d’avis' }).getByRole('button', { name });
const cards = (page: Page) => page.getByRole('article');
const why = (page: Page) => page.getByRole('region', { name: 'Pourquoi cet avis vous est recommandé' });

test.describe('M-MP-07 / 08 / 91 Recommandés pour vous', () => {
  test('profile -> ranked feed -> detail -> Masquer -> Masqués -> Suivre -> Suivis -> Créer l’appel d’offres; an alert shows its count', async ({ page }) => {
    test.setTimeout(150_000);
    const seen = await reco(page, { reco: { noProfile: true, noAlerts: true } });
    await page.goto('/a/marches/recommandes');
    const setup = page.getByRole('region', { name: 'Configurez votre profil de recherche' });
    await expect(setup.getByText('Proposé : Travaux')).toBeVisible();
    await setup.getByRole('link', { name: 'Configurer mon profil' }).click();
    await expect(page).toHaveURL(/\/a\/marches\/configuration$/);

    // the profile: suggestions in, one trade family, one region, saved whole
    const profile = page.getByRole('region', { name: 'Profil de recherche' });
    await expect(profile.getByRole('checkbox', { name: 'Travaux' })).toBeChecked();
    await profile.getByRole('button', { name: 'Ajouter un domaine' }).click();
    await profile.getByLabel('Nom du domaine').fill('Voirie');
    const words = profile.getByLabel('Ajouter des mots à Voirie (séparés par des virgules)');
    await words.fill('voirie, chaussée, trottoir');
    await words.press('Enter');
    await profile.getByLabel('Région').selectOption('rabat_sale_kenitra');
    await profile.getByRole('button', { name: 'Ajouter la région' }).click();
    await expect(profile.getByRole('list', { name: 'Rabat-Salé-Kénitra' }).getByText('Kénitra')).toBeVisible();
    await profile.getByRole('button', { name: 'Enregistrer le profil' }).click();
    await expect(page.getByText('Profil enregistré.')).toBeVisible();
    expect((ops(seen, 'marches_reco.profile_save')[0]!.body as { expectedRev: number }).expectedRev).toBe(0);

    // the ranked feed
    await page.goto('/a/marches/recommandes');
    // 0505: Pour vous = très bon and à étudier only (the weak notice stays in Avis publiés)
    await expect(cards(page)).toHaveCount(4);
    expect(await cards(page).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))).toEqual([RECO_REFS.top, RECO_REFS.second, RECO_REFS.third, RECO_REFS.fourth]);
    await expect(page.getByRole('article', { name: RECO_REFS.top }).getByText('Très bonne correspondance')).toBeVisible();
    expect(ops(seen, 'marches_reco.seen').length).toBeGreaterThan(0);

    // the detail: why + similar (desktop: beside the list; phone: a tap opens it, Retour goes back)
    if (phone()) await page.getByRole('button', { name: `Voir le détail de ${RECO_REFS.top}` }).click();
    await expect(why(page).getByText('Score 92 / 100 · confiance élevée · 1 critère inconnu')).toBeVisible();
    await expect(why(page).locator('.o-mp-reco__row')).toHaveCount(9);
    await expect(page.getByRole('region', { name: 'Avis similaires' }).getByRole('button', { name: `Voir le détail de ${RECO_REFS.fourth}` })).toBeVisible();
    if (phone()) await page.getByRole('button', { name: 'Retour à la liste' }).click();

    // Masquer, with a reason
    await page.getByRole('article', { name: RECO_REFS.second }).getByRole('button', { name: 'Masquer' }).click();
    const dialog = page.getByRole('dialog', { name: 'Masquer cet avis ?' });
    await dialog.getByRole('combobox', { name: 'Motif (facultatif)' }).selectOption('trop_loin');
    await dialog.getByRole('button', { name: 'Masquer' }).click();
    await expect(page.getByRole('article', { name: RECO_REFS.second })).toHaveCount(0);
    expect(ops(seen, 'marches_reco.mark')[0]!.body).toMatchObject({ mark: 'masque', reason: 'trop_loin' });
    await tab(page, 'Masqués').click();
    await expect(page.getByRole('article', { name: RECO_REFS.second })).toContainText('Masqué le 19/11/2026 10:05 · Trop loin');

    // Suivre -> Suivis
    await tab(page, 'Pour vous').click();
    await page.getByRole('article', { name: RECO_REFS.third }).getByRole('button', { name: 'Suivre' }).click();
    await expect(page.getByRole('article', { name: RECO_REFS.third })).toHaveCount(0);
    await tab(page, 'Suivis').click();
    await expect(page.getByRole('article', { name: RECO_REFS.third }).getByRole('button', { name: 'Ne plus suivre' })).toBeVisible();

    // an alert: created, its count shown
    await tab(page, 'Pour vous').click();
    await page.locator('.o-mp-reco-options > summary').click();
    const alerts = page.getByRole('region', { name: 'Mes alertes' });
    await alerts.getByRole('button', { name: 'Créer une alerte' }).click();
    const ad = page.getByRole('dialog', { name: 'Nouvelle alerte' });
    await ad.getByLabel('Nom de l’alerte').fill('Voirie RSK');
    await ad.getByLabel('Mots (séparés par des virgules)').fill('voirie');
    await ad.getByLabel('Région').selectOption('rabat_sale_kenitra');
    await ad.getByRole('button', { name: 'Enregistrer l’alerte' }).click();
    const alert = alerts.getByRole('button', { name: 'Ouvrir l’alerte Voirie RSK' });
    await expect(alert).toContainText('2 avis');
    await expect(alert).toContainText('1 nouveau');

    // Créer l'appel d'offres opens the tender
    await page.getByRole('article', { name: RECO_REFS.top }).getByRole('button', { name: 'Créer l’appel d’offres' }).click();
    await expect(page).toHaveURL(/\/a\/marches\/appels-offres\/[0-9a-f-]{36}$/);
    await expect(page.getByText(RECO_REFS.top).first()).toBeVisible();
  });

  test('baselines: M-MP-07 feed, M-MP-08 detail, Mes alertes, M-MP-91 profile', async ({ page }) => {
    await reco(page);
    await page.goto('/a/marches/recommandes');
    await expect(page.getByRole('article', { name: RECO_REFS.top }).getByText('Très bonne correspondance')).toBeVisible();
    if (!phone()) await expect(why(page).getByText('Indication calculée par Mosaid. La décision reste la vôtre.')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-07-reco-${size()}.png`);
    // the detail of a notice with similar ones
    await page.getByRole('button', { name: `Voir le détail de ${RECO_REFS.top}` }).click();
    await expect(page.getByRole('region', { name: 'Avis similaires' }).getByText('Mots en commun : refection, voirie')).toBeVisible();
    await page.getByRole('region', { name: 'Avis similaires' }).scrollIntoViewIfNeeded();
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-08-why-${size()}.png`);
    // Mes alertes: the dialog of an alert
    await page.goto('/a/marches/recommandes');
    await page.locator('.o-mp-reco-options > summary').click();
    await page.getByRole('region', { name: 'Mes alertes' }).getByRole('button', { name: 'Modifier l’alerte Voirie Rabat-Salé' }).click();
    await expect(page.getByRole('dialog', { name: 'Modifier l’alerte' }).getByLabel('Nom de l’alerte')).toHaveValue('Voirie Rabat-Salé');
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-07-alerts-${size()}.png`);
    await page.goto('/a/marches/configuration');
    await expect(page.getByRole('region', { name: 'Profil de recherche' }).getByRole('list', { name: 'Voirie' })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`mp-91-profile-${size()}.png`);
  });

  test('test report §5: Recommandés and Avis publiés in the top menu; Écartés cards say why; trade words and readable buyer on the cards', async ({ page }) => {
    await reco(page);
    await page.goto('/a/marches/recommandes');
    await expect(page.getByRole('article', { name: RECO_REFS.top })).toBeVisible();
    // R7: top-level entries (desktop: the bar; phone: the sections menu)
    const nav = page.getByRole('navigation', { name: 'Applications' });
    if (phone()) {
      await nav.getByRole('button', { name: "Menus de l'application" }).click();
      await expect(page.getByRole('menuitem', { name: /^Recommandés/ })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: 'Avis publiés' })).toBeVisible();
      await expect(page.getByRole('group', { name: "Appels d'offres" })).toHaveCount(0);
      await page.keyboard.press('Escape');
    } else {
      await expect(nav.getByRole('link', { name: /^Recommandés/ })).toHaveAttribute('href', '/a/marches/recommandes');
      await expect(nav.getByRole('link', { name: 'Avis publiés' })).toHaveAttribute('href', '/a/marches/avis');
      await expect(nav.getByRole('link', { name: /^Recommandés/ }).getByRole('status')).toHaveText('1');
    }
    // R2: the trade words that matched
    await expect(page.getByRole('article', { name: RECO_REFS.top })).toContainText('✓ Voirie : voirie, trottoirs');
    // R4: Écartés, the rule on each card
    await tab(page, 'Écartés').click();
    await expect(page.getByRole('article', { name: 'AO 77/2026' })).toContainText('✗ Nature hors profil : Services');
    await expect(page.getByRole('article', { name: 'AO 81/2026' })).toContainText('✗ Délai trop court : 3 jours (vous voulez 5)');
    // R5: the readable buyer, not the portal code
    const onee = page.getByRole('article', { name: 'AO 80/2026' });
    await expect(onee).toContainText('ONEE Branche Eau');
    await expect(onee).not.toContainText('ONEE / ONEE-BE');
  });

  test('without tenders.manage: no Suivre, Masquer or Créer', async ({ page }) => {
    await reco(page, { role: 'checker' });
    await page.goto('/a/marches/recommandes');
    await expect(page.getByRole('article', { name: RECO_REFS.top })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Masquer' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Suivre' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Créer l’appel d’offres' })).toHaveCount(0);
  });
});

test('Marchés configuration shortcuts preserve the draft and keep the save action in reach', async ({ page }) => {
  const mobile = phone();
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: mobile ? 'dark' : 'light' });
  const seen = await reco(page);
  await page.goto(`/a/marches/configuration?lang=${mobile ? 'ar' : 'fr'}`);
  const settings = page.locator('[data-mp-settings]');
  const links = settings.locator('.o-cp .o-mp-sections');
  const days = settings.getByLabel(mobile ? 'التحضير (أيام)' : 'Préparation (jours)', { exact: true });
  const save = settings.locator('.o-mp-profile__actions .o-btn--primary');
  await expect(page.locator('html')).toHaveAttribute('dir', mobile ? 'rtl' : 'ltr');
  await expect(days).toHaveValue('5');
  await settle(page);
  await days.fill('7');
  await expect(save).toBeInViewport({ ratio: 1 });

  async function jump(id: string, label: string) {
    if (mobile) {
      await links.getByRole('combobox').selectOption(id);
    } else {
      const nav = id === 'mp-importance' ? settings.locator('.o-mp-profile__dock .o-mp-sections') : links;
      await nav.getByRole('button', { name: label, exact: true }).click();
    }
    await expect(settings.locator('#' + id)).toBeFocused();
    await expect(settings.locator('#' + id).getByRole('heading').first()).toBeInViewport({ ratio: 1 });
    await expect(links).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  }

  await jump('mp-importance', 'Critères');
  await expect(save).toBeInViewport({ ratio: 1 });
  await jump('mp-qualifications', 'Qualifications');
  await jump('mp-templates', 'Modèles');
  const filters = settings.locator('.o-mp-config__nature');
  const works = filters.getByRole('button', { name: mobile ? 'أشغال' : 'Travaux', exact: true });
  await works.click();
  await expect(works).toHaveAttribute('aria-pressed', 'true');
  await jump('mp-profile', 'Profil');
  await expect(days).toHaveValue('7');
  await expect(save).toBeInViewport({ ratio: 1 });
  expect(ops(seen, 'marches_reco.profile_save')).toHaveLength(0);

  await days.fill('61');
  await save.click();
  await expect(days).toHaveAttribute('aria-invalid', 'true');
  await expect(days).toHaveAccessibleDescription(/0.*60/);
  await expect(settings.locator('.o-mp-profile__dock [role="alert"]')).toBeInViewport();
  expect(ops(seen, 'marches_reco.profile_save')).toHaveLength(0);
  await days.fill('7');
  await expect(days).not.toHaveAttribute('aria-invalid', 'true');
  await save.click();
  await expect.poll(() => ops(seen, 'marches_reco.profile_save').length).toBe(1);
  await expect(page.getByText(mobile ? 'تم حفظ الملف.' : 'Profil enregistré.', { exact: true })).toBeVisible();
  await settle(page);
  expect(ops(seen, 'marches_reco.profile_save')).toHaveLength(1);
});

test('#122: Marchés search profile fields fit in a 375 px viewport', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await reco(page);
  await page.goto('/a/marches/configuration');

  const profile = page.getByRole('region', { name: 'Profil de recherche' });
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await expect(profile.getByRole('checkbox', { name: 'Travaux' })).toBeChecked();
  const grid = profile.locator('.o-mp-profile__grid');
  await expect(grid).toBeVisible();
  await settle(page);

  const geometry = await grid.evaluate((el) => {
    const bounds = [el, ...el.children].map((child) => child.getBoundingClientRect());
    return {
      viewportWidth: document.documentElement.clientWidth,
      fields: el.children.length,
      left: Math.min(...bounds.map((rect) => rect.left)),
      right: Math.max(...bounds.map((rect) => rect.right)),
      internalOverflow: el.scrollWidth - el.clientWidth,
    };
  });
  await test.info().attach('grid bounds', { body: JSON.stringify(geometry), contentType: 'application/json' });
  expect(geometry.viewportWidth).toBe(375);
  expect(geometry.fields).toBeGreaterThan(0);
  expect(Math.max(-geometry.left, geometry.right - geometry.viewportWidth, geometry.internalOverflow)).toBeLessThanOrEqual(1);
});

test('#122: Marchés search profile chips and weight table mirror logical padding in Arabic RTL', async ({ page }) => {
  await reco(page);

  async function readProfilePadding(lang: 'fr' | 'ar') {
    await page.goto(`/a/marches/configuration?lang=${lang}`);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('html')).toHaveAttribute('dir', lang === 'fr' ? 'ltr' : 'rtl');
    const chip = page.locator('.o-mp-profile__word').first();
    await expect(chip).toBeVisible();
    const cell = page.locator('.o-mp-profile__weights td, .o-mp-profile__weights th').first();
    await expect(cell).toBeVisible();
    return page.evaluate(() => {
      const chipCss = getComputedStyle(document.querySelector('.o-mp-profile__word')!);
      const cellCss = getComputedStyle(document.querySelector('.o-mp-profile__weights td, .o-mp-profile__weights th')!);
      return {
        chip: { start: chipCss.paddingInlineStart, end: chipCss.paddingInlineEnd },
        cell: { start: cellCss.paddingInlineStart, end: cellCss.paddingInlineEnd },
      };
    });
  }

  const french = await readProfilePadding('fr');
  const arabic = await readProfilePadding('ar');
  expect(arabic).toEqual(french);
});

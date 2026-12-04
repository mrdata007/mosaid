// Launch smoke (release gate "E2E smoke", launch check R1-R6). Runs ONLY against the throwaway AWS release copy
// (ops/ci/mosaid-release-gates-aws.sh), right after it starts and before ZAP / k6. Never against the live site:
// playwright.launch.config.ts refuses a live host.
//   LAUNCH_SMOKE_CODES  one single-use enrolment code per attempt (comma-separated; attempt n uses code n), made
//                       on the copy by the server CLIs for the owner of a SYNTHETIC seeded company
//                       (deploy/mosaid.sh seed-trade construction + reset-owner). Never printed.
// 1. Real login the way Mosaid signs people in: the enrolment link, the person's own PIN, then sign out and
//    back in with the PIN only ("Bonjour <name>" + PIN). No e-mail / password.
// 2. The main apps open from the home grid: document status < 400, no API 401 / 5xx, never bounced to the
//    login screen, the app's screen drawn.
// 3. Three writes, each proven by a hard reload: a contact (customer), a quote draft for it, a stock
//    receipt draft. Unique markers; the copy is thrown away, so nothing is cleaned up.
// Any uncaught page error or unhandled rejection fails the test that saw it (guard.ts).
import type { Page, Response, TestInfo } from '@playwright/test';
import { expect, expectNoPageErrors, guardContext, test, type ErrorLog } from './guard';

const PIN = '482916';
const RUN = `LS${Date.now().toString(36).toUpperCase()}`;
const CONTACT = `Client smoke ${RUN}`;
// Home-grid app ids (web/src/apps) and their French names, as the coordinator's list gives them.
const APPS: ReadonlyArray<readonly [id: string, name: string]> = [
  ['accueil', 'Accueil'],
  ['ventes', 'Ventes'],
  ['achats', 'Achats'],
  ['inventaire', 'Inventaire'],
  ['comptabilite', 'Comptabilité'],
  ['paie', 'Paie'],
  ['marches', 'Marchés'],
  ['chantiers', 'Chantiers'],
  ['documents', 'Documents'],
  ['inbox', 'Boîte de réception'],
];

let page: Page;
let errors: ErrorLog;
let quoteUrl = '';

/** Every same-origin answer >= 400 seen since the last call (the API's and the documents'). */
const bad: string[] = [];
function watchResponses(p: Page): void {
  p.on('response', (r: Response) => {
    const u = new URL(r.url());
    if (u.origin !== new URL(p.url() || r.url()).origin) return;
    if (r.status() >= 400) bad.push(`${r.status()} ${r.request().method()} ${u.pathname}`);
  });
}

async function signedIn(p: Page): Promise<void> {
  await expect(p.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/, { timeout: 20_000 });
  await expect(p.getByRole('heading', { name: /^Connexion/ })).toHaveCount(0);
  expect(p.url()).not.toMatch(/\/(enrol|login|connexion)\b/);
}

async function skipWelcome(p: Page): Promise<void> {
  const welcome = p.getByRole('dialog', { name: /Bienvenue/ });
  if (await welcome.waitFor({ state: 'visible', timeout: 4000 }).then(() => true, () => false)) {
    await welcome.getByRole('button', { name: /^(Passer|Continuer)$/ }).first().click();
    await expect(welcome).toHaveCount(0);
  }
}

async function pinIfAsked(p: Page): Promise<void> {
  const pin = p.getByLabel(/^Code PIN/);
  if (await pin.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) {
    await pin.fill(PIN);
    await p.getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(pin).toHaveCount(0, { timeout: 15_000 });
  }
}

async function pickMany2One(p: Page, label: string | RegExp, search: string, option: string | RegExp): Promise<void> {
  const box = p.getByRole('combobox', { name: label });
  await box.click();
  await box.fill(search);
  const opt = p.getByRole('option', { name: option }).first();
  await expect(opt).toBeVisible({ timeout: 10_000 });
  await opt.dispatchEvent('mousedown');
}

/** True when the page shows `text` as text or as the value of a form field. */
async function shows(p: Page, text: string): Promise<boolean> {
  return p.evaluate((t) => {
    if (document.body.innerText.includes(t)) return true;
    return Array.from(document.querySelectorAll('input, textarea')).some((e) => (e as HTMLInputElement).value.includes(t));
  }, text);
}

async function hardReload(p: Page): Promise<void> {
  const res = await p.reload({ waitUntil: 'load' });
  expect(res?.status() ?? 0, 'reload status').toBeLessThan(400);
  await signedIn(p);
}

test.describe.serial('Launch smoke on the release copy', () => {
  test.beforeAll(async ({ browser }, info) => {
    const codes = (process.env.LAUNCH_SMOKE_CODES ?? '').split(',').map((c) => c.trim()).filter(Boolean);
    const code = codes[info.retry];
    if (!code) throw new Error(`no enrolment code for attempt ${info.retry + 1} (LAUNCH_SMOKE_CODES)`);
    const context = await browser.newContext();
    errors = await guardContext(context);
    page = await context.newPage();
    watchResponses(page);
    // The code only ever travels in the URL fragment, as on a real phone / computer.
    await page.goto(`/enrol#c=${code}`);
    await page.getByLabel(/^Code PIN/).fill(PIN);
    await page.getByLabel(/encore une fois/).fill(PIN);
    await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
    await signedIn(page);
    await skipWelcome(page);
  });

  test.afterEach(async ({}, info: TestInfo) => {
    if (info.status !== 'passed' && page) {
      await info.attach('page.png', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' }).catch(() => {});
    }
    await expectNoPageErrors(errors, info);
  });

  test.afterAll(async () => {
    await page?.context().close();
  });

  test('sign out, then back in with the PIN only', async () => {
    await page.getByRole('button', { name: 'Menu utilisateur' }).click();
    await page.getByRole('menuitem', { name: 'Se déconnecter' }).click();
    await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
    await expect(page.getByText(/^Bonjour /)).toBeVisible();
    await page.getByLabel(/^Code PIN/).fill(PIN);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await signedIn(page);
    await skipWelcome(page);
  });

  test('the main apps open, signed in, without errors', async ({}, info) => {
    test.setTimeout(180_000);
    await page.goto('/apps');
    await signedIn(page);
    const tiles = await page.locator('a.o-app').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? ''));
    const problems: string[] = [];
    for (const [id, name] of APPS) {
      const href = tiles.find((h) => h.startsWith(`/a/${id}/`));
      if (!href) {
        problems.push(`${name}: not on the home grid of this user`);
        continue;
      }
      bad.length = 0;
      const res = await page.goto(href, { waitUntil: 'load' });
      const status = res?.status() ?? 0;
      if (status >= 400 || status === 0) problems.push(`${name}: document status ${status}`);
      try {
        await signedIn(page);
        await expect(page).toHaveURL(new RegExp(`/a/${id}/`));
        // Drawn: the app's own screen, not the error page and not an empty shell.
        await expect(page.locator('main, [role="main"], .o-action, .o-view').first()).toBeVisible({ timeout: 15_000 });
        await expect(page.getByRole('heading', { name: /Page introuvable|Une erreur est survenue/ })).toHaveCount(0);
        await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      } catch (e) {
        problems.push(`${name} (${href}): ${(e as Error).message.split('\n')[0]}`);
      }
      const hard = bad.filter((b) => /^(401|5\d\d) /.test(b));
      if (hard.length) problems.push(`${name}: ${hard.join(', ')}`);
      const soft = bad.filter((b) => !/^(401|5\d\d) /.test(b));
      if (soft.length) info.annotations.push({ type: 'warning', description: `${name}: ${soft.join(', ')}` });
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  test('create a contact (customer), kept after a reload', async () => {
    await page.goto('/a/ventes/clients/new');
    await signedIn(page);
    await page.getByLabel(/^Nom/).fill(CONTACT);
    await page.getByLabel('Ville', { exact: true }).fill('Casablanca');
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/ventes\/clients\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await hardReload(page);
    await expect(page.getByLabel(/^Nom/)).toHaveValue(CONTACT, { timeout: 15_000 });
  });

  test('create and save a quote draft, kept after a reload', async () => {
    await page.goto('/a/ventes/devis');
    await signedIn(page);
    await page.getByRole('link', { name: 'Nouveau' }).click();
    await pickMany2One(page, 'Client', RUN, CONTACT);
    await page.getByRole('button', { name: 'Ajouter un produit' }).click();
    await pickMany2One(page, 'Produit 1', 'Ciment', /Ciment/);
    await page.getByLabel('Quantité 1').fill('3');
    await page.getByLabel('Prix unitaire 1').fill('85,00');
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/ventes\/devis\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    quoteUrl = new URL(page.url()).pathname;
    await hardReload(page);
    expect(new URL(page.url()).pathname).toBe(quoteUrl);
    // A quote's draft step is labelled "Devis" (ventes.json status.draft), as in the reference app.
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Devis', { timeout: 15_000 });
    await expect.poll(() => shows(page, CONTACT), { timeout: 15_000 }).toBe(true);
  });

  test('record a stock receipt draft, kept after a reload', async () => {
    await page.goto('/a/inventaire/receptions');
    await signedIn(page);
    await page.getByRole('link', { name: 'Nouveau' }).click();
    await pickMany2One(page, 'Réception de', 'Fournitures', /Fournitures/);
    await page.getByRole('button', { name: 'Ajouter un produit' }).click();
    await pickMany2One(page, 'Produit 1', 'Ciment', /Ciment/);
    await page.getByLabel('Quantité 1').fill('7');
    await page.getByLabel('Montant TTC 1').fill('595,00');
    await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await pinIfAsked(page);
    await expect(page).toHaveURL(/\/a\/inventaire\/receptions\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    const receipt = new URL(page.url()).pathname;
    await hardReload(page);
    expect(new URL(page.url()).pathname).toBe(receipt);
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Brouillon', { timeout: 15_000 });
    await expect.poll(() => shows(page, '595'), { timeout: 15_000 }).toBe(true);
  });
});

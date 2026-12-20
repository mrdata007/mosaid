// AI connector consent page (MCP plan §3.1 steps 3-5) in the built app, the API answered by fixtures:
// the screen, Autoriser -> PIN again -> back to the assistant, Refuser, drafts switch off, expired request,
// a browser that is not enrolled. The assistant's site is answered here too: no real network.
import { expect, test, type Page } from './settled';
import { consentRoutes, DEMO_REDIRECT, DEMO_REQ, demoRequest, failAnswer, type ConsentRouteOptions } from '../src/connect/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

const PIN = '482913';
const URL_ = `/connecteurs/autoriser?req=${DEMO_REQ}`;

async function open(page: Page, opts: ConsentRouteOptions & { routes?: typeof signedIn } = {}, path = URL_): Promise<SeenRequest[]> {
  const seen = await mockApi(page, { routes: { ...signedIn, ...consentRoutes(opts), ...opts.routes } });
  // the assistant's callback page: answered locally (never leaves the PC)
  await page.route('https://claude.ai/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>assistant</title><p>retour assistant</p>' }));
  await page.goto(path);
  return seen;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
}

const bodies = (seen: SeenRequest[], path: string) => seen.filter((r) => r.path === path).map((r) => r.body);

test.describe('Connecteurs IA — autorisation', () => {
  test('the consent screen: assistant, company, person, ticks, warning', async ({ page }) => {
    const seen = await open(page);
    await expect(page.getByRole('heading', { name: 'Relier Claude à Mosaid' })).toBeVisible();
    await expect(page.getByText('Nom déclaré, non vérifié : Claude Desktop')).toBeVisible();
    await expect(page.getByText('Atlas Menuiserie SARL')).toBeVisible();
    await expect(page.getByText('Samir Démo — Directeur')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /Lire/ })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: /Lire/ })).toBeDisabled();
    await expect(page.getByRole('checkbox', { name: /Préparer des brouillons/ })).not.toBeChecked();
    await expect(page.getByText("N'acceptez que si vous venez vous-même de cliquer sur Connecter dans Claude / ChatGPT.")).toBeVisible();
    expect(bodies(seen, '/v1/connectors/request')).toEqual([{ req: DEMO_REQ }]);
    expect(seen.filter((r) => r.webHeader !== '1')).toEqual([]);
    await settle(page);
    await expect(page).toHaveScreenshot('connecteurs-consent.png', { fullPage: true });
  });

  test('Autoriser -> PIN again -> approve with drafts -> back to the assistant', async ({ page }) => {
    const seen = await open(page);
    await page.getByRole('checkbox', { name: /Préparer des brouillons/ }).check();
    await page.getByRole('button', { name: 'Autoriser' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirmez avec votre code PIN' });
    await expect(dialog).toBeVisible();
    expect(bodies(seen, '/v1/connectors/approve')).toEqual([]);
    await settle(page);
    await expect(page).toHaveScreenshot('connecteurs-stepup.png');
    await dialog.getByLabel('Code PIN (6 chiffres)').fill(PIN);
    await dialog.getByRole('button', { name: 'Valider' }).click();
    await page.waitForURL(DEMO_REDIRECT);
    await expect(page.getByText('retour assistant')).toBeVisible();
    expect(bodies(seen, '/v1/auth/step-up')).toEqual([{ pin: PIN }]);
    expect(bodies(seen, '/v1/connectors/approve')).toEqual([{ req: DEMO_REQ, drafts: true }]);
  });

  test('Refuser -> back to the assistant with access_denied, no PIN', async ({ page }) => {
    const seen = await open(page);
    await page.getByRole('button', { name: 'Refuser' }).click();
    await page.waitForURL(/error=access_denied/);
    expect(bodies(seen, '/v1/auth/step-up')).toEqual([]);
    expect(bodies(seen, '/v1/connectors/deny')).toEqual([{ req: DEMO_REQ }]);
  });

  test('a non-https redirect is refused on screen', async ({ page }) => {
    await open(page, { deny: { status: 200, body: { redirectTo: 'http://claude.ai/api/mcp/auth_callback?error=access_denied' } } });
    await page.getByRole('button', { name: 'Refuser' }).click();
    await expect(page.getByRole('alert')).toContainText("L'adresse de retour vers l'assistant n'est pas sûre.");
    await expect(page).toHaveURL(new RegExp('/connecteurs/autoriser'));
  });

  test("company's drafts switch off -> the tick is disabled with the reason", async ({ page }) => {
    await open(page, { request: { status: 200, body: demoRequest({ assistant: 'ChatGPT', vendor: 'chatgpt', clientNameUnverified: 'ChatGPT', draftsAllowed: false }) } });
    await expect(page.getByRole('heading', { name: 'Relier ChatGPT à Mosaid' })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /Préparer des brouillons/ })).toBeDisabled();
    await expect(page.getByText("Désactivé : le propriétaire de la société n'a pas autorisé les brouillons.")).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('connecteurs-drafts-off.png', { fullPage: true });
  });

  test('expired request -> the plain sentence', async ({ page }) => {
    await open(page, { request: failAnswer(404, 'not_found') });
    await expect(page.getByRole('alert')).toHaveText('Cette demande a expiré. Recommencez depuis Claude / ChatGPT.');
    // the only button on a dead end is the language switch
    await expect(page.getByRole('button')).toHaveText(['العربية']);
    await settle(page);
    await expect(page).toHaveScreenshot('connecteurs-expired.png');
  });

  test('a browser that is not enrolled cannot link', async ({ page }) => {
    const seen = await open(page, { routes: { 'GET /v1/web/session': { status: 200, body: { state: 'no_device' } } } });
    await expect(page.getByRole('heading', { name: 'Ce navigateur ne peut pas relier un assistant' })).toBeVisible();
    expect(bodies(seen, '/v1/connectors/request')).toEqual([]);
    await settle(page);
    await expect(page).toHaveScreenshot('connecteurs-no-device.png');
  });

  test('nothing stored in the browser', async ({ page }) => {
    await open(page);
    await expect(page.getByRole('heading', { name: 'Relier Claude à Mosaid' })).toBeVisible();
    const stored = await page.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage } }));
    expect(stored).toBe('{"l":{},"s":{}}');
  });
});

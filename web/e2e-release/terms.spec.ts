import { expect, test } from '@playwright/test';
import ar from '../src/i18n/ar/auth.json' with { type: 'json' };
import { control, op, post, signInFixture, webHeaders } from './browser';

test('the owner reads and accepts published terms and AI consent, and sees a new version during the grace period', async ({ page }) => {
  await control('/terms/1');
  await signInFixture(page, 'terms');
  const title = page.getByRole('heading', { name: 'Avant de démarrer' });
  await expect(title).toBeVisible();
  await page.getByRole('button', { name: /Lire.*Texte cgu/ }).click();
  await expect(page.getByText('Texte de test 1')).toBeVisible();
  await page.getByRole('button', { name: 'Fermer' }).click();
  await page.goto('/?lang=ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('button', { name: ar.terms.enterOwner })).toBeDisabled();
  await page.getByLabel('موافقة cgu').check();
  await page.getByLabel('موافقة ai_data').check();
  const saved = page.waitForResponse(async r => new URL(r.url()).pathname === '/v1/terms/accept' && r.request().postDataJSON().kind === 'cgu');
  await page.getByRole('button', { name: ar.terms.enterOwner }).click();
  const response = await saved;
  expect(await response.json()).toEqual({ created: true });
  const first = response.request().postDataJSON();
  expect(first).toMatchObject({ kind: 'cgu', version: 1, lang: 'ar' });
  expect(await post(page, '/v1/terms/accept', first)).toEqual({ created: false });
  const overview = () => op<{ aiDataOn: boolean; acceptances: { kind: string; version: number; lang: string }[] }>(page, 'terms.overview');
  await expect.poll(async () => (await overview()).aiDataOn).toBe(true);
  expect((await overview()).acceptances).toEqual(expect.arrayContaining(['cgu', 'ai_data'].map(kind => expect.objectContaining({ kind, version: 1, lang: 'ar' }))));
  expect(await control('/terms-evidence')).toEqual(['ai_data', 'cgu'].map(kind => ({
    kind, lang: 'ar', enrolledDevice: true, matchesKeyedIp: true,
  })));
  await page.reload();
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.getByRole('heading', { name: ar.terms.ownerTitle })).toHaveCount(0);

  await control('/terms/2');
  await control('/terms-access/expired');
  expect(await op(page, 'plan.status')).toMatchObject({ access: 'read_only' });
  await page.goto('/?lang=fr');
  await expect(title).toBeVisible();
  await page.getByRole('button', { name: /Lire.*Texte cgu/ }).click();
  await expect(page.getByText('Texte de test 2')).toBeVisible();
  await page.getByRole('button', { name: 'Fermer' }).click();
  await page.getByLabel('Accord cgu').check();
  const again = page.waitForResponse(r => new URL(r.url()).pathname === '/v1/terms/accept');
  await page.getByRole('button', { name: 'Accéder à mon espace' }).click();
  const v2 = await again;
  expect(await v2.json()).toEqual({ created: true });
  expect((await overview()).acceptances).toContainEqual(expect.objectContaining({ kind: 'cgu', version: 2, lang: 'fr' }));
  await control('/terms-access/blocked');
  const refused = await page.request.post('/v1/terms/accept', { headers: webHeaders, data: v2.request().postDataJSON() });
  expect([refused.status(), await refused.json()]).toEqual([403, { code: 'account_blocked' }]);
});

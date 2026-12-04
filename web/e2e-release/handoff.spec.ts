import { randomInt, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { activateOwner, convert, password, pin } from './hunt-company';

test('a hunter can open the owner guide from Accueil when the welcome cannot load', async ({ page }) => {
  const run = randomUUID();
  const name = 'R4 Services ' + run.slice(0, 8) + ' (test services)';
  const email = 'hunt-' + run + '@example.test';
  const ice = '000' + randomInt(100_000_000, 999_999_999) + '017';
  const { sheet } = await convert(name, email, ice, false);
  // Disconnect the optional welcome chunk. The real owner, session, guide and link still work.
  await page.route('**/assets/WelcomeDialog-*.js', route => route.abort('connectionreset'));
  const firstLogin = await activateOwner(page, 'fr', sheet, email, password(), pin(), true);
  expect(firstLogin).toEqual({ welcomeShown: false, openedVia: 'accueil' });
  await expect(page).toHaveURL(/\/premiers-pas/);
});

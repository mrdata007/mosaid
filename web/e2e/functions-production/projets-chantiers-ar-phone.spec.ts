// Function test: the main Projet and Chantiers screens in Arabic (desktop) and on a phone (390x844, French): no raw translation key,
// no Arabic-Indic digit, no sideways overflow of the page.
import { expect, test, type Page } from '@playwright/test';
import { row, state, signIn } from './helpers.js';
import { goto } from './ui.js';

const S = () => state().seeded;

async function sweep(p: Page, url: string) {
  await goto(p, url);
  const txt = await p.locator('main').innerText();
  expect(txt, `${url}: raw key`).not.toMatch(/\b[a-z][a-z]+\.[a-z][a-zA-Z_]+(\.[a-zA-Z_]+)*\b/);
  expect(txt, `${url}: Arabic-Indic digit`).not.toMatch(/[٠-٩۰-۹]/);
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `${url}: sideways overflow`).toBeLessThanOrEqual(1);
}

const urls = () => [
  ['projets', '/a/projet/projets'],
  ['projets', `/a/projet/projets/${S().projects[3].id}`],
  ['projets', `/a/projet/taches-projet?p=${S().projects[3].id}`],
  ['projets', '/a/projet/taches'],
  ['projets', '/a/projet/feuilles'],
  ['projets', '/a/projet/a-valider'],
  ['projets', '/a/projet/analyse'],
  ['projets', '/a/projet/etiquettes'],
  ['chantiers', '/a/chantiers/chantiers'],
  ['chantiers', `/a/chantiers/chantiers/${S().chantiers[1].id}`],
  ['chantiers', `/a/chantiers/terrain?p=${S().chantiers[1].id}`],
  ['chantiers', '/a/chantiers/demandes'],
  ['chantiers', `/a/chantiers/demandes/${S().requests[5]}`],
  ['chantiers', '/a/chantiers/demande'],
] as const;

for (const [label, opts] of [
  ['Arabic', { locale: 'ar-MA' }],
  ['phone', { viewport: { width: 390, height: 844 }, mobile: true }],
] as const) {
  test(`Projet and Chantiers screens: ${label}`, async ({ browser }) => {
    test.setTimeout(400_000);
    const p = await signIn(browser, 'owner', opts);
    for (const [module, url] of urls()) {
      await row(module, p, `${label === 'Arabic' ? 'Arabic' : 'Phone'}: ${url.replace(/[0-9a-f-]{36}/g, '<id>')}`, async () => sweep(p, url));
    }
    await p.screenshot({ path: `../docs/functions/shots/chantiers/${label}-last.png` });
    await p.close();
  });
}

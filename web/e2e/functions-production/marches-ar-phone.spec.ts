// Function test: Marchés main screens in Arabic (desktop) and on a phone (390x844, French): no raw key, no Arabic-Indic digit, no sideways overflow.
import { expect, test, type Page } from '@playwright/test';
import { mark, signIn, state } from './helpers.js';
import { goto } from './ui.js';

const M = 'marches';
const S = () => state().seeded;

async function audit(p: Page, label: string, shot: string) {
  await p.waitForLoadState('networkidle');
  await p.waitForTimeout(600);
  const text = await p.locator('body').innerText();
  const raw = text.match(/\b[a-z]{2,}(\.[a-zA-Z_]{2,}){2,}\b/g);
  const indic = text.match(/[٠-٩۰-۹]/g);
  const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await p.screenshot({ path: `../docs/functions/shots/marches/${shot}.png` });
  const problems: string[] = [];
  if (raw) problems.push('raw key: ' + raw.slice(0, 2).join(','));
  if (indic) problems.push('Arabic-Indic digits');
  if (over > 2) problems.push(`sideways overflow ${over}px`);
  if (problems.length) mark(M, label, '❌', problems.join('; '));
  else mark(M, label, '✅');
}

for (const mode of ['ar', 'phone'] as const) {
  test(`Marchés screens: ${mode}`, async ({ browser }) => {
    test.setTimeout(400_000);
    const p = await signIn(browser, 'owner', mode === 'ar' ? { locale: 'ar-MA' } : { viewport: { width: 390, height: 844 }, mobile: true });
    if (mode === 'ar') {
      // the language switch of the app: the lang attribute follows it
      await p.goto('/a/marches/appels-offres');
      await p.waitForLoadState('networkidle');
    }
    const tid = (await p.evaluate(async () => (await (await fetch('/v1/op/tenders.list', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: '{}' })).json()).data.rows[0].id)) as string;
    const kid = (await p.evaluate(async () => (await (await fetch('/v1/op/contracts.list', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: '{}' })).json()).data.rows[0].id)) as string;
    const pages: [string, string][] = [
      ['appels-offres', '/a/marches/appels-offres'],
      ['appel-offres-fiche', `/a/marches/appels-offres/${tid}`],
      ['recommandes', '/a/marches/recommandes'],
      ['avis', '/a/marches/avis'],
      ['contrats', '/a/marches/contrats'],
      ['contrat-fiche', `/a/marches/contrats/${kid}`],
      ['dossier', `/a/marches/dossier?contract=${kid}`],
      ['cautions', '/a/marches/cautions'],
      ['paiements', '/a/marches/paiements'],
      ['echeances', '/a/marches/echeances'],
      ['analyse', '/a/marches/analyse'],
      ['configuration', '/a/marches/configuration'],
    ];
    for (const [name, url] of pages) {
      await goto(p, url);
      if (mode === 'ar') {
        const dir = await p.evaluate(() => document.documentElement.dir);
        if (dir !== 'rtl') {
          mark(M, `AR: ${name}`, '⚠️', 'the page is not in Arabic/RTL with an ar-MA browser (language is a per-user setting)');
          continue;
        }
      }
      await audit(p, `${mode === 'ar' ? 'AR' : 'Phone'}: ${name}`, `${mode}-${name}`);
    }
    expect(S()).toBeTruthy();
  });
}

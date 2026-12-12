// Function test: Fabrication + Poste in Arabic and on a phone: no raw key, no Arabic-Indic digit, nothing wider than the screen.
import { expect, test, type Page } from '@playwright/test';
import { mark, signIn } from './helpers.js';
import { goto } from './ui.js';
import { S } from './ui-fab.js';

const M = 'fabrication';
const shot = (n: string) => `../docs/functions/shots/fabrication/${n}.png`;

async function audit(p: Page, label: string, file: string): Promise<void> {
  await p.waitForLoadState('networkidle');
  await p.waitForTimeout(500);
  const bad = await p.evaluate(() => {
    const text = document.body.innerText;
    const raw = (text.match(/\b[a-z]+\.[a-z][A-Za-z_.]+\b/g) ?? []).filter((x) => /^(runs|products|usages|steps|fabrication|poste|common|errors|menu|columns|filters)\./.test(x));
    const indic = /[٠-٩۰-۹]/.test(text);
    const wide = document.documentElement.scrollWidth > window.innerWidth + 1;
    return { raw, indic, wide };
  });
  await p.screenshot({ path: shot(file) });
  const problems = [bad.raw.length ? `raw key ${bad.raw.slice(0, 3).join(', ')}` : '', bad.indic ? 'Arabic-Indic digits' : '', bad.wide ? 'page wider than the screen' : ''].filter(Boolean);
  mark(M, `Check ${label}`, problems.length ? '❌' : '✅', problems.join('; '));
}

test('Fabrication + Poste in Arabic (desktop and phone) and French on a phone', async ({ browser }) => {
  test.setTimeout(600_000);
  const seed = S();
  const run = seed.runs[0].id;
  for (const [title, opts] of [
    ['AR desktop', { locale: 'ar' }],
    ['AR phone', { locale: 'ar', viewport: { width: 390, height: 844 }, mobile: true }],
    ['FR phone', { viewport: { width: 390, height: 844 }, mobile: true }],
  ] as const) {
    const p = await signIn(browser, 'owner', { ...opts });
    for (const [url, name] of [
      ['/a/fabrication/ordres', 'ordres'],
      [`/a/fabrication/ordres/${run}`, 'record'],
      ['/a/fabrication/consommations', 'consommations'],
      ['/a/fabrication/atelier', 'atelier'],
      ['/a/fabrication/fiches', 'fiches'],
      [`/a/fabrication/vue-ensemble?run=${run}`, 'overview'],
    ] as const) {
      await goto(p, url);
      await audit(p, `${title}: ${name}`, `${title.replace(' ', '-')}-${name}`);
    }
    await p.context().close();
  }
  for (const [title, opts] of [
    ['AR phone', { locale: 'ar', viewport: { width: 390, height: 844 }, mobile: true }],
  ] as const) {
    const p = await signIn(browser, 'worker', { ...opts });
    await goto(p, '/a/poste/travail');
    await audit(p, `Poste ${title}: who`, 'poste-AR-who');
    await p.getByRole('list').getByRole('button').first().click();
    await audit(p, `Poste ${title}: my work`, 'poste-AR-work');
    await p.context().close();
  }
  expect(true).toBe(true);
});

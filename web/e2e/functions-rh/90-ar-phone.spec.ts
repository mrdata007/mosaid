// Arabic and phone pass over the main screens of the group: RTL, Western digits only, no raw keys, no sideways scroll.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from '@playwright/test';
import { asRole } from './helpers';
import { setResult } from './rec';

const ROUTES: [string, string][] = [
  ['owner', '/a/employes/employes'], ['owner', '/a/employes/nouveau'], ['owner', '/a/pointage/a-valider'], ['owner', '/a/pointage/mois'],
  ['owner', '/a/paie/mois'], ['owner', '/a/paie/reglages'], ['owner', '/a/paie/reprise'], ['owner', '/a/paie/occasionnels'], ['owner', '/a/paie/cnss'], ['owner', '/a/paie/declaration'],
  ['owner', '/a/documents/documents'], ['owner', '/a/documents/pieces'], ['owner', '/a/inbox/boite'], ['owner', '/a/inbox/propositions-ia'],
  ['checker', '/a/verification/attente'], ['checker', '/a/verification/historique'], ['owner', '/a/parametres/general'], ['owner', '/a/parametres/utilisateurs'],
  ['owner', '/a/parametres/roles'], ['owner', '/apps'], ['owner', '/profil'], ['owner', '/abonnement'], ['owner', '/premiers-pas'], ['chef_chantier', '/a/pointage/appel'],
];
const VIEWPORTS = [{ name: 'ar-desktop', width: 1280, height: 631 }, { name: 'ar-phone', width: 390, height: 844 }];

test('Arabic desktop and phone pass', async ({ browser }) => {
  test.setTimeout(900_000);
  const out: string[] = [];
  for (const vp of VIEWPORTS) {
    for (const [role, route] of ROUTES) {
      const { ctx, page } = await asRole(browser, role, { locale: 'ar', viewport: { width: vp.width, height: vp.height } });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(route);
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await page.waitForTimeout(700);
      const info = await page.evaluate(() => {
        const text = document.body.innerText;
        const wide = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > window.innerWidth + 2 && getComputedStyle(e).position !== 'fixed'; }).length;
        return { signedIn: /^[1-9][0-9]*$/.test(document.querySelector('#app')?.getAttribute('data-permissions') ?? ''), dir: document.documentElement.dir, hasIndic: /[٠-٩۰-۹]/.test(text), raw: (text.match(/\b[a-z]{3,}\.[a-zA-Z]{2,}\.[a-zA-Z.]{2,}\b/g) ?? []).slice(0, 3), overflow: document.documentElement.scrollWidth - window.innerWidth, wide, len: text.length };
      });
      const problems: string[] = [];
      if (!info.signedIn) problems.push('not signed in (login screen shown)');
      if (info.dir !== 'rtl') problems.push(`dir=${info.dir}`);
      if (info.hasIndic) problems.push('Arabic-Indic digits');
      if (info.raw.length) problems.push(`raw keys ${info.raw.join(',')}`);
      if (info.overflow > 4) problems.push(`sideways scroll +${info.overflow}px`);
      if (errors.length) problems.push(`page error ${errors[0]!.slice(0, 80)}`);
      if (info.len < 40) problems.push('blank page');
      out.push(`${vp.name} ${route} (${role}): ${problems.length ? '❌ ' + problems.join('; ') : '✅'}`);
      if (problems.length) await page.screenshot({ path: join(process.cwd(), '..', 'docs', 'functions', 'shots', 'shell', `${vp.name}-${route.replace(/[^a-z0-9]+/gi, '-')}.png`) }).catch(() => undefined);
      mkdirSync(join(tmpdir(), 'ar'), { recursive: true });
      await page.screenshot({ path: join(tmpdir(), 'ar', `${vp.name}-${route.replace(/[^a-z0-9]+/gi, '-')}.jpg`), type: 'jpeg', quality: 55 }).catch(() => undefined);
      await ctx.close();
    }
  }
  writeFileSync(join(tmpdir(), 'mosaid-ft-arphone.txt'), out.join('\n'));
  setResult('shell', 'ARPHONE', out.filter((l) => l.includes('❌')).length ? `⚠️ ${out.filter((l) => l.includes('❌')).length} of ${out.length} screen/viewport checks have a problem (see Arabic / phone pass)` : '✅');
  expect(out.length).toBe(ROUTES.length * VIEWPORTS.length);
});

// Arabic (RTL) and phone (390x844) pass over every live route: overflow, Arabic-Indic digits, raw keys, NaN / undefined.
import { test, type Page } from '@playwright/test';
import { login, rec, shot } from './lib';

const COMPTA = ['tableau-de-bord', 'factures', 'avoirs', 'paiements', 'paiements-proposes', 'portefeuille', 'remises', 'releve-client', 'relances', 'clients', 'factures-fournisseurs', 'remboursements', 'paiements-fournisseurs', 'cheques-emis', 'lettres-banque', 'carnets', 'factures-hors-delai', 'comptes-bancaires', 'fournisseurs', 'rapprocher', 'tresorerie-previsionnelle', 'rapport-taxes', 'balance-clients', 'balance-fournisseurs', 'alertes-finance', 'parametres', 'taxes'].map((r) => `comptabilite/${r}`);
const ACHATS = ['demandes', 'bons', 'receptions', 'fournisseurs', 'produits', 'analyse', 'categories-udm'].map((r) => `achats/${r}`);
const INV = ['apercu', 'receptions', 'livraisons', 'retours', 'retours-fournisseurs', 'interne', 'ajustements', 'rebut', 'reassort', 'produits', 'stock', 'emplacements', 'lots', 'historique', 'entrepots', 'config-emplacements'].map((r) => `inventaire/${r}`);

async function scan(page: Page, routes: string[], tag: string): Promise<string[]> {
  const issues: string[] = [];
  for (const r of routes) {
    await page.goto(`/a/${r}`);
    await page.waitForTimeout(900);
    const info = await page.evaluate(() => {
      const txt = (document.querySelector('main') ?? document.body).innerText;
      return {
        over: document.documentElement.scrollWidth - window.innerWidth,
        indic: /[٠-٩۰-۹]/.test(txt),
        raw: (txt.match(/\b[a-z][a-zA-Z]+\.[a-z][a-zA-Z]+(\.[a-zA-Z]+)+\b/) ?? [])[0] ?? '',
        bad: /\bNaN\b|undefined|\[object/.test(txt),
        denied: /Rien à afficher|accès|غير مصرح|لا تملك/.test(txt),
        len: txt.length,
      };
    });
    const flags = [info.over > 2 ? `overflow ${info.over}px` : '', info.indic ? 'Arabic-Indic digits' : '', info.raw ? `raw key ${info.raw}` : '', info.bad ? 'NaN/undefined text' : ''].filter(Boolean);
    if (flags.length) { issues.push(`${tag} ${r}: ${flags.join(', ')}`); await shot(page, '_locale', `${tag}-${r.replace('/', '__')}`); }
    if (info.denied) console.log('DENIED', tag, r);
  }
  return issues;
}

test('Arabic desktop (finance, achats, magasin roles)', async ({ browser }) => {
  test.setTimeout(900_000);
  const fin = await login(browser, 'finance0', { locale: 'ar' });
  const all: string[] = [];
  all.push(...(await scan(fin, COMPTA, 'ar')));
  const ach = await login(browser, 'achats0', { locale: 'ar' });
  all.push(...(await scan(ach, ACHATS, 'ar')));
  const mag = await login(browser, 'magasin0', { locale: 'ar' });
  all.push(...(await scan(mag, INV, 'ar')));
  console.log('AR ISSUES', JSON.stringify(all, null, 1));
  rec('comptabilite', '__ar_scan__', all.length ? '⚠️' : '✅', `${all.length} issue(s): ${all.slice(0, 6).join(' | ')}`);
});

test('Phone 390x844 FR (finance, achats, magasin roles)', async ({ browser }) => {
  test.setTimeout(900_000);
  const vp = { width: 390, height: 844 };
  const all: string[] = [];
  all.push(...(await scan(await login(browser, 'finance1', { viewport: vp }), COMPTA, 'phone')));
  all.push(...(await scan(await login(browser, 'achats1', { viewport: vp }), ACHATS, 'phone')));
  all.push(...(await scan(await login(browser, 'magasin1', { viewport: vp }), INV, 'phone')));
  console.log('PHONE ISSUES', JSON.stringify(all, null, 1));
  rec('comptabilite', '__phone_scan__', all.length ? '⚠️' : '✅', `${all.length} issue(s): ${all.slice(0, 6).join(' | ')}`);
});

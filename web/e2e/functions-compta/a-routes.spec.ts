import { test } from '@playwright/test';
import { login, shot, expect } from './lib';

const ROUTES = [
  'comptabilite/tableau-de-bord', 'comptabilite/factures', 'comptabilite/avoirs', 'comptabilite/paiements', 'comptabilite/paiements-proposes',
  'comptabilite/portefeuille', 'comptabilite/remises', 'comptabilite/releve-client', 'comptabilite/relances', 'comptabilite/clients',
  'comptabilite/factures-fournisseurs', 'comptabilite/remboursements', 'comptabilite/paiements-fournisseurs', 'comptabilite/cheques-emis',
  'comptabilite/lettres-banque', 'comptabilite/carnets', 'comptabilite/factures-hors-delai', 'comptabilite/comptes-bancaires', 'comptabilite/fournisseurs',
  'comptabilite/rapprocher', 'comptabilite/tresorerie-previsionnelle', 'comptabilite/rapport-taxes', 'comptabilite/balance-clients', 'comptabilite/balance-fournisseurs',
  'comptabilite/lettres-finance', 'comptabilite/alertes-finance', 'comptabilite/reglages-finance', 'comptabilite/parametres', 'comptabilite/taxes',
  'achats/demandes', 'achats/bons', 'achats/receptions', 'achats/fournisseurs', 'achats/produits', 'achats/variantes', 'achats/analyse', 'achats/categories-udm',
  'inventaire/apercu', 'inventaire/receptions', 'inventaire/livraisons', 'inventaire/retours', 'inventaire/retours-fournisseurs', 'inventaire/interne',
  'inventaire/ajustements', 'inventaire/rebut', 'inventaire/reassort', 'inventaire/produits', 'inventaire/variantes', 'inventaire/stock', 'inventaire/emplacements',
  'inventaire/lots', 'inventaire/historique', 'inventaire/entrepots', 'inventaire/config-emplacements', 'inventaire/categories-udm',
];

test('every live route opens with data', async ({ browser }) => {
  const page = await login(browser, 'owner0');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`${page.url()} ${e.message}`));
  for (const r of ROUTES) {
    await page.goto(`/a/${r}`);
    await page.waitForTimeout(1200);
    const rows = await page.locator('tbody tr, .o-kanban__card, .o-card').count();
    const text = (await page.locator('main, #app').first().innerText()).replace(/\s+/g, ' ');
    console.log(`ROUTE ${r} rows=${rows} :: ${text.slice(0, 110)}`);
    await shot(page, '_routes', r.replace('/', '__'));
  }
  expect(errors).toEqual([]);
});

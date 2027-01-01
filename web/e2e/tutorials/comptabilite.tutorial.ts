// Comptabilité : factures, paiements, chèques émis et carnets, remises, relances, TVA, dossier comptable.
import { tutorial } from './lib';
import { ddmmyyyy, filterTabs, nouveau, pick, pinIfAsked, save, search, tour } from './helpers';

tutorial('06', 'comptabilite', 'Comptabilité : factures, chèques, relances, TVA', async (t) => {
  const p = t.page;
  await tour(t, [['/a/comptabilite/tableau-de-bord', '1. Tableau de bord comptable']]);
  await t.step('2. Factures clients : filtres et recherche', async () => {
    await t.goto('/a/comptabilite/factures');
    await filterTabs(t, [/Brouillon/, /Impayé/, /Retard/, /Tous/]);
    await search(t, 'FA');
  });
  await t.step('3. Facture fournisseur : créer manuellement', async () => {
    await t.goto('/a/comptabilite/factures-fournisseurs');
    await t.click(nouveau(t));
    await pick(t, /Fournisseur|Facture de/);
    await t.type(p.getByLabel('Référence de la facture'), `TUTO-${Date.now().toString().slice(-5)}`);
    for (const [label, days] of [['Date de facturation', 0], [/Date d.échéance/, 30]] as const) {
      const f = p.getByLabel(label);
      await t.type(f, ddmmyyyy(days));
      await f.press('Enter');
    }
    await t.click(p.getByRole('button', { name: 'Ajouter un produit' }));
    await t.type(p.getByLabel('Libellé 1'), 'Tuto fourniture atelier');
    await t.type(p.getByLabel('Quantité 1', { exact: true }), '1');
    await t.type(p.getByLabel('Hors taxes 1', { exact: true }), '3000,00');
    await p.getByLabel('Taxes 1', { exact: true }).selectOption('2000').catch(() => undefined);
    // the totals printed on the paper invoice, as the accountant would copy them
    await t.type(p.getByLabel('Total TTC (imprimé)'), '3600,00');
    await t.type(p.getByLabel('TVA (imprimée)'), '600,00');
    await t.click(save(t));
    await t.pause(1800);
  });
  await t.step('4. Demander la vérification puis confirmer la facture', async () => {
    const b = p.getByRole('button', { name: 'Demander la vérification' });
    if (await b.count()) { await t.click(b); await t.click(p.getByRole('button', { name: 'Confirmer', exact: true })); await pinIfAsked(t); }
  });
  await tour(t, [
    ['/a/comptabilite/paiements', '5. Paiements clients'],
    ['/a/comptabilite/paiements-fournisseurs', '6. Paiements fournisseurs'],
    ['/a/comptabilite/comptes-bancaires', '7. Comptes bancaires'],
    ['/a/comptabilite/carnets', '8. Carnets de chèques (menu Fournisseurs)'],
  ]);
  await t.step('9. Nouveau carnet de chèques', async () => {
    await t.click(nouveau(t));
    await t.pause(2000);
    await t.page.keyboard.press('Escape');
  });
  await tour(t, [
    ['/a/comptabilite/cheques-emis', '10. Chèques émis'],
    ['/a/comptabilite/remises', '11. Remise de chèques en banque'],
    ['/a/comptabilite/portefeuille', '12. Portefeuille de chèques et effets reçus'],
    ['/a/comptabilite/relances', '13. Relances clients'],
    ['/a/comptabilite/releve-client', '14. Relevé client'],
    ['/a/comptabilite/taxes', '15. Taxes (TVA)'],
    ['/a/comptabilite/rapport-taxes', '16. Rapport de TVA du mois'],
    ['/a/comptabilite/balance-clients', '17. Balance clients'],
    ['/a/comptabilite/tresorerie-previsionnelle', '18. Trésorerie prévisionnelle'],
    ['/a/comptabilite/rapprocher', '19. Rapprochement bancaire'],
  ]);
  await t.step('20. Dossier comptable (export pour le comptable)', async () => {
    await t.goto('/a/comptabilite/rapport-taxes');
    await p.getByRole('heading', { name: 'Dossier comptable' }).scrollIntoViewIfNeeded();
    await t.pause(2000);
    const dl = p.getByRole('button', { name: 'Télécharger le dossier' });
    const got = p.waitForEvent('download', { timeout: 20_000 }).catch(() => null);
    await t.click(dl);
    await pinIfAsked(t);
    await got;
    await t.pause(1500);
  });
});

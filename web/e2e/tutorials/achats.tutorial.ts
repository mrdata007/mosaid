// Achats : demande -> bon de commande -> réception, fournisseurs, analyse.
import { tutorial } from './lib';
import { filterTabs, nouveau, pick, pinIfAsked, save, search, tour } from './helpers';

tutorial('04', 'achats', 'Achats : du bon de commande à la réception', async (t) => {
  const p = t.page;
  await t.step('1. Nouvelle demande d’achat', async () => {
    await t.goto('/a/achats/demandes');
    await t.click(nouveau(t));
    await pick(t, /Fournisseur/);
    await t.click(p.getByRole('button', { name: 'Ajouter un produit' }));
    await pick(t, /Produit 1/);
    await t.type(p.getByLabel(/Quantité 1/), '3');
    await t.type(p.getByLabel(/Prix unitaire 1/), '120,00');
  });
  await t.step('2. Enregistrer la demande', async () => {
    await t.click(save(t));
    await p.waitForURL(/\/a\/achats\/demandes\/[0-9a-f-]{36}$/, { timeout: 15_000 });
    await t.pause(1800);
  });
  await t.step('3. Confirmer la commande : elle devient un bon de commande', async () => {
    await t.click(p.getByRole('button', { name: 'Confirmer la commande' }));
    await pinIfAsked(t);
    await t.pause(1800);
  });
  await t.step('4. Recevoir les produits', async () => {
    await t.click(p.getByRole('button', { name: 'Recevoir les produits' }));
    const d = p.getByRole('dialog', { name: 'Recevoir les produits' });
    await d.waitFor();
    await t.pause(1500);
    await t.click(d.getByRole('button', { name: 'Valider la réception' }));
    await pinIfAsked(t);
    await t.pause(1800);
  });
  await t.step('5. Liste des bons de commande : recherche et filtres', async () => {
    await t.goto('/a/achats/bons');
    await filterTabs(t, [/Tous/, /Brouillon/]);
    await search(t, 'BC');
  });
  await tour(t, [
    ['/a/achats/fournisseurs', '6. Les fournisseurs'],
    ['/a/achats/produits', '7. Les produits achetés'],
    ['/a/achats/analyse', '8. Analyse des achats'],
  ]);
});

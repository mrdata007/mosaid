// Inventaire / Stock : réception, transfert, inventaire (comptage), réapprovisionnement.
import { tutorial } from './lib';
import { nouveau, pick, pinIfAsked, receiveStock, save, tour } from './helpers';

tutorial('05', 'inventaire', 'Inventaire : réception, transfert, comptage, réapprovisionnement', async (t) => {
  const p = t.page;
  await tour(t, [['/a/inventaire/apercu', '1. Vue d’ensemble du stock']]);
  await t.step('2. Recevoir des produits (entrée de stock)', async () => { await receiveStock(t, '10', '1200,00'); });
  await t.step('3. Voir le stock par emplacement', async () => { await t.goto('/a/inventaire/emplacements'); await t.pause(1500); });
  await t.step('4. Transfert interne entre deux entrepôts', async () => {
    await t.goto('/a/inventaire/interne');
    await t.click(nouveau(t));
    const from = p.getByLabel("Emplacement d'origine");
    const to = p.getByLabel('Emplacement de destination');
    await t.click(from);
    if ((await from.locator('option').count()) > 1) await from.selectOption({ index: 1 });
    await t.click(to);
    const n = await to.locator('option').count();
    if (n > 2) await to.selectOption({ index: 2 }); else if (n > 1) await to.selectOption({ index: 1 });
    await t.click(p.getByRole('button', { name: 'Ajouter un produit' }));
    await pick(t, /Produit 1/);
    await t.type(p.getByLabel('Quantité 1'), '2');
    await t.click(save(t));
    await t.pause(1500);
    await t.click(p.getByRole('button', { name: 'Valider', exact: true }));
    await pinIfAsked(t);
  });
  await t.step('5. Compter une zone (inventaire)', async () => {
    await t.goto('/a/inventaire/ajustements');
    await t.click(nouveau(t));
    await t.pause(1500);
    const emp = p.getByLabel('Emplacement');
    if (await emp.count()) await emp.selectOption({ index: 1 });
    await t.click(save(t));
    await t.pause(2000);
  });
  await tour(t, [
    ['/a/inventaire/reassort', '6. Réapprovisionnement : ce qu’il faut racheter'],
    ['/a/inventaire/regles-reassort', '7. Règles de réapprovisionnement'],
    ['/a/inventaire/livraisons', '8. Les livraisons'],
    ['/a/inventaire/retours', '9. Les retours'],
    ['/a/inventaire/historique', '10. Historique des déplacements'],
    ['/a/inventaire/entrepots', '11. Entrepôts'],
  ]);
});

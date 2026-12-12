// Fabrication : ordres de fabrication, rebut, consommations, atelier.
import { tutorial } from './lib';
import { nouveau, pick, save, search, tour } from './helpers';

tutorial('08', 'fabrication', 'Fabrication', async (t) => {
  await tour(t, [['/a/fabrication/ordres', '1. Les ordres de fabrication']]);
  await t.step('2. Nouvel ordre de fabrication', async () => {
    await t.click(nouveau(t));
    await pick(t, /Produit/);
    await t.pause(1000);
    await t.click(save(t));
    await t.pause(2000);
  });
  await t.step('3. Rechercher un ordre', async () => { await t.goto('/a/fabrication/ordres'); await search(t, 'OF'); });
  await tour(t, [
    ['/a/fabrication/fiches', '4. Produits fabriqués (nomenclatures)'],
    ['/a/fabrication/consommations', '5. Consommations à valider'],
    ['/a/fabrication/rebut', '6. Rebut'],
    ['/a/fabrication/atelier', '7. Atelier en direct'],
  ]);
});

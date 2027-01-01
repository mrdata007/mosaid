// Calculateur de devis : calculs, tarifs, listes de prix, réglages.
import { tutorial } from './lib';
import { nouveau, tour } from './helpers';

tutorial('07', 'calculateur', 'Calculateur de devis', async (t) => {
  await tour(t, [['/a/calculateur/calculs', '1. Vos calculs en cours']]);
  await t.step('2. Nouveau calcul', async () => {
    const n = nouveau(t);
    if (!(await n.count())) throw new Error('Pas de bouton « Nouveau » sur la liste des calculs');
    await t.click(n);
    await t.pause(2500);
  });
  await tour(t, [
    ['/a/calculateur/tarifs', '3. Tarifs'],
    ['/a/calculateur/sans-valeur', '4. Articles sans valeur'],
    ['/a/calculateur/listes-prix', '5. Listes de prix'],
    ['/a/calculateur/reglages', '6. Réglages'],
  ]);
});

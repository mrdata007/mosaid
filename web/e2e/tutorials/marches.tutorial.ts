// Marchés publics : appels d'offres, recommandés, avis, marchés, cautions, décomptes, échéances, analyse.
import { tutorial } from './lib';
import { search, tour, STAMP } from './helpers';

tutorial('11', 'marches', 'Marchés publics', async (t) => {
  await tour(t, [['/a/marches/appels-offres', '1. Appels d’offres suivis']]);
  await t.step('2. Ajouter un appel d’offres « Tuto AO »', async () => {
    await t.goto('/a/marches/appels-offres?new=1');
    const d = t.page.getByRole('dialog');
    await t.type(d.getByLabel('Référence', { exact: true }), `Tuto AO ${STAMP}`);
    await t.type(d.getByLabel('Acheteur', { exact: true }), 'Tuto Commune');
    await t.type(d.getByLabel('Objet'), 'Tuto : travaux de démonstration');
    await t.click(d.getByRole('button', { name: 'Créer', exact: true }));
    await t.pause(1800);
  });
  await t.step('3. Rechercher', async () => { await t.goto('/a/marches/appels-offres'); await search(t, 'Tuto'); });
  await tour(t, [
    ['/a/marches/recommandes', '4. Recommandés pour vous'],
    ['/a/marches/avis', '5. Avis publiés'],
    ['/a/marches/contrats', '6. Marchés obtenus'],
    ['/a/marches/cautions', '7. Cautions'],
    ['/a/marches/decomptes', '8. Décomptes'],
    ['/a/marches/paiements', '9. Paiements'],
    ['/a/marches/echeances', '10. Échéances'],
    ['/a/marches/pieces', '11. Pièces administratives à renouveler'],
    ['/a/marches/analyse', '12. Analyse'],
  ]);
});
